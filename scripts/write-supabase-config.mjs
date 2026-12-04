import { writeFileSync } from "node:fs";

const url = process.env.SUPABASE_URL?.trim();
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
const output = process.argv[2] || "scripts/supabase-config.local.js";

if (!url || !publishableKey) {
  throw new Error("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required.");
}

const parsedUrl = new URL(url);
if (parsedUrl.protocol !== "https:") {
  throw new Error("SUPABASE_URL must use HTTPS.");
}

writeFileSync(output, `window.CV_SUPABASE_CONFIG = ${JSON.stringify({
  url: parsedUrl.origin,
  publishableKey,
})};\n`, { flag: "wx" });
