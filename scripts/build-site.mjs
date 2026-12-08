import { execFileSync } from "node:child_process";
import { cp, mkdir, rm } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(root, "dist");

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(resolve(root, "index.html"), resolve(output, "index.html"));
await cp(resolve(root, "favicon.svg"), resolve(output, "favicon.svg"));
await cp(resolve(root, "scripts"), resolve(output, "scripts"), {
  recursive: true,
  filter: (source) => !["supabase-config.js", "supabase-config.local.js", "write-supabase-config.mjs", "build-site.mjs"].includes(basename(source)),
});
await cp(resolve(root, "styles"), resolve(output, "styles"), { recursive: true });

execFileSync(process.execPath, [
  resolve(root, "scripts/write-supabase-config.mjs"),
  resolve(output, "scripts/supabase-config.js"),
], { stdio: "inherit" });
