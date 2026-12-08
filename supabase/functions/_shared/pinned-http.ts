import { Buffer } from "node:buffer";
import { HTTPParser } from "npm:http-parser-js@0.5.10";

// Native TCP + TLS keeps the checked IP separate from the certificate hostname.
// Supabase's Node HTTP compatibility layer does not support custom DNS lookup.
export async function requestPinnedPage(
  destination: { url: URL; addresses: string[] },
  signal: AbortSignal,
  maxBytes: number,
): Promise<{ status: number; headers: Headers; body: Uint8Array }> {
  const { url, addresses } = destination;
  let connection: Deno.TcpConn | Deno.TlsConn | undefined;
  const close = () => { try { connection?.close(); } catch { /* Already closed. */ } };
  signal.throwIfAborted();
  signal.addEventListener("abort", close, { once: true });
  try {
    connection = await Deno.connect({ hostname: addresses[0], port: url.protocol === "https:" ? 443 : 80 });
    signal.throwIfAborted();
    if (url.protocol === "https:") {
      connection = await Deno.startTls(connection as Deno.TcpConn, {
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        alpnProtocols: ["http/1.1"],
      });
      signal.throwIfAborted();
    }
    const request = new TextEncoder().encode(
      `GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\n` +
      "Accept: text/html, text/plain;q=0.9\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n",
    );
    for (let offset = 0; offset < request.length;) offset += await connection.write(request.subarray(offset));

    const parser = new HTTPParser(HTTPParser.RESPONSE);
    parser.maxHeaderSize = 32 * 1024;
    let status = 0, size = 0, wireSize = 0, complete = false;
    const headers = new Headers();
    const chunks: Uint8Array[] = [];
    parser[HTTPParser.kOnHeadersComplete] = (info) => {
      status = info.statusCode;
      if (status < 200 || info.upgrade) throw new Error("Unsupported HTTP response.");
      for (let i = 0; i < info.headers.length; i += 2) headers.append(info.headers[i], info.headers[i + 1]);
      if (Number(headers.get("content-length")) > maxBytes) throw new Error("The page is larger than the 512 KiB retrieval limit.");
      if (status >= 300 && status < 400) return 2;
    };
    parser[HTTPParser.kOnBody] = (chunk, offset, length) => {
      size += length;
      if (size > maxBytes) throw new Error("The page is larger than the 512 KiB retrieval limit.");
      chunks.push(Uint8Array.from(chunk.subarray(offset, offset + length)));
    };
    parser[HTTPParser.kOnMessageComplete] = () => { complete = true; };
    const buffer = Buffer.alloc(16 * 1024);
    while (!complete) {
      const count = await connection.read(buffer);
      if (count === null) {
        const error = parser.finish();
        if (error) throw error;
        break;
      }
      wireSize += count;
      if (wireSize > maxBytes * 2) throw new Error("The HTTP response exceeds the retrieval limit.");
      const parsed = parser.execute(buffer.subarray(0, count));
      if (parsed instanceof Error) throw parsed;
    }
    if (!complete || !status) throw new Error("The page response ended before it was complete.");
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    return { status, headers, body };
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}
