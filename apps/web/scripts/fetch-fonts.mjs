/**
 * fetch-fonts — download the self-hosted woff2 files into public/fonts.
 *
 * Why this exists (2026-12-19): the woff2 binaries live in the local
 * repo, but the GitHub snapshot-push flow is text-only, so the fonts
 * never reached production and every /fonts/*.woff2 request 404'd
 * live (Bangla UI fell back to system fonts). Running this at build
 * time (prebuild) makes every deploy self-contained: Vercel/Docker
 * builds fetch the exact subsets src/styles/fonts.css declares.
 *
 * Fail-soft: files already on disk are kept; a network failure with
 * missing files logs a loud warning but does not fail the build
 * (fallback fonts beat a failed deploy).
 */
import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

// family -> css2 query + filename builder(subset, weight) or null to skip
const FAMILIES = [
  {
    css: "family=Plus+Jakarta+Sans:wght@200..800",
    file: (subset) =>
      subset === "latin"
        ? "plus-jakarta-sans/plus-jakarta-sans-variable-latin.woff2"
        : null,
  },
  {
    css: "family=Hind+Siliguri:wght@400;500;600;700",
    file: (subset, weight) =>
      subset === "bengali" || subset === "latin"
        ? `hind-siliguri/hind-siliguri-${weight}-${subset}.woff2`
        : null,
  },
  {
    css: "family=Noto+Sans+Bengali:wght@100..900",
    file: (subset) =>
      subset === "bengali"
        ? "noto-sans-bengali/noto-sans-bengali-variable-bengali.woff2"
        : null,
  },
  {
    css: "family=JetBrains+Mono:wght@400..800",
    file: (subset) =>
      subset === "latin"
        ? "jetbrains-mono/jetbrains-mono-variable-latin.woff2"
        : null,
  },
];

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

let downloaded = 0;
let kept = 0;
let failed = 0;

for (const fam of FAMILIES) {
  let css;
  try {
    css = await fetchText(
      `https://fonts.googleapis.com/css2?${fam.css}&display=swap`,
    );
  } catch (err) {
    console.warn(`[fetch-fonts] css2 failed for ${fam.css}: ${err.message}`);
    failed += 1;
    continue;
  }
  // Blocks look like: /* bengali */ @font-face { ... font-weight: 400;
  // src: url(https://fonts.gstatic.com/....woff2) format('woff2'); }
  const blockRe =
    /\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*{([^}]*)}/g;
  for (const match of css.matchAll(blockRe)) {
    const subset = match[1];
    const body = match[2];
    const weight = (body.match(/font-weight:\s*([\d ]+);/)?.[1] ?? "")
      .trim()
      .split(/\s+/)[0];
    const url = body.match(/url\((https:[^)]+\.woff2)\)/)?.[1];
    const rel = fam.file(subset, weight);
    if (!rel || !url) continue;
    const dest = path.join(ROOT, "public", "fonts", rel);
    if (await exists(dest)) {
      kept += 1;
      continue;
    }
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.subarray(0, 4).toString("latin1") !== "wOF2") {
        throw new Error("not a woff2 file");
      }
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, buf);
      downloaded += 1;
      console.log(`[fetch-fonts] downloaded ${rel} (${buf.length} bytes)`);
    } catch (err) {
      failed += 1;
      console.warn(`[fetch-fonts] FAILED ${rel}: ${err.message}`);
    }
  }
}

console.log(
  `[fetch-fonts] done: ${downloaded} downloaded, ${kept} already present, ${failed} failed`,
);
if (failed > 0) {
  console.warn(
    "[fetch-fonts] WARNING: some fonts missing — UI will fall back to system fonts",
  );
}
