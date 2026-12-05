// Offline build step: publish only snapshots matching the committed translation.
import {
  isNewsSnapshotBody,
  isPlainRecord,
  UUID,
} from "../src/lib/translation/newsSnapshot.js";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { loadEnv } from "vite";

/** @param {string} text */
const hash = (text) => createHash("sha256").update(text).digest("hex");

// Match Vite's .env loading, with real deployment variables taking precedence.
const modeIndex = process.argv.indexOf("--mode");
const mode =
  modeIndex >= 0 ? process.argv[modeIndex + 1] || "production" : "production";
const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
const translationsDir = env.TRANSLATIONS_DIR?.trim() || "data/translations";

const out = "static/news";
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });
/** @type {Record<string, string>} */
const manifest = {};
let skippedStale = 0;
if (env.TRANSLATIONS_ENABLED !== "false") {
  const entries = (
    await fs.readdir("data/news-snapshots").catch(() => [])
  ).sort();
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const parts = name.slice(0, -5).split("_");
    if (parts.length !== 2 || !UUID.test(parts[0]) || !UUID.test(parts[1]))
      continue;
    const [batch, category] = parts;
    /** @type {unknown} */
    let snapshot;
    try {
      snapshot = JSON.parse(
        await fs.readFile(`data/news-snapshots/${name}`, "utf8"),
      );
    } catch {
      console.warn(`[static-news] skipping unreadable snapshot ${name}`);
      continue;
    }
    if (
      !isPlainRecord(snapshot) ||
      typeof snapshot.sourceHash !== "string" ||
      !isNewsSnapshotBody(snapshot.body, batch, category)
    ) {
      console.warn(`[static-news] skipping invalid snapshot ${name}`);
      continue;
    }
    const sidecar = await fs
      .readFile(path.join(translationsDir, batch, `${category}.json`), "utf8")
      .catch(() => null);
    if (!sidecar || hash(sidecar) !== snapshot.sourceHash) {
      skippedStale++;
      continue;
    }
    const body = JSON.stringify(snapshot.body);
    const asset = `${hash(body)}.json`;
    await fs.writeFile(`${out}/${asset}`, body);
    manifest[`${batch}/${category}`] = `/news/${asset}`;
  }
}
await fs.writeFile(`${out}/manifest.json`, JSON.stringify(manifest));
console.log(
  `[static-news] published ${Object.keys(manifest).length} snapshots` +
    (skippedStale > 0 ? ` (skipped ${skippedStale} stale/missing)` : ""),
);
