import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "opmusix/caye-plugins";
const BRANCH = "main";
const PUBLISHER = "op";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS_DIR = path.join(ROOT, "plugins");
const ICONS_DIR = path.join(ROOT, "icons");
const ZIPS_DIR = path.join(ROOT, "zips");
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}`;

mkdirSync(ICONS_DIR, { recursive: true });
mkdirSync(ZIPS_DIR, { recursive: true });

const slugs = readdirSync(PLUGINS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const releases = [];

for (const slug of slugs) {
  const dir = path.join(PLUGINS_DIR, slug);
  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) continue;

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (existsSync(path.join(dir, "build.mjs"))) {
    execFileSync("node", ["build.mjs"], { cwd: dir, stdio: "inherit" });
  }

  // Copy icon to icons/<pluginId>.<ext>
  let iconUrl;
  if (manifest.icon) {
    const srcIcon = path.join(dir, manifest.icon);
    if (existsSync(srcIcon)) {
      const ext = path.extname(srcIcon);
      const destName = `${manifest.id}${ext}`;
      copyFileSync(srcIcon, path.join(ICONS_DIR, destName));
      iconUrl = `${RAW_BASE}/icons/${destName}`;
    }
  }

  // Remove older zip versions for this same pluginId, then pack new zip
  const zipName = `${manifest.id}-${manifest.version}.zip`;
  const zipPath = path.join(ZIPS_DIR, zipName);
  for (const existing of readdirSync(ZIPS_DIR)) {
    if (existing.startsWith(`${manifest.id}-`) && existing.endsWith(".zip") && existing !== zipName) {
      unlinkSync(path.join(ZIPS_DIR, existing));
    }
  }

  execFileSync("caye", ["package", "pack", "--dir", dir, "--out", zipPath], { stdio: "inherit" });

  const digest = "sha256:" + createHash("sha256").update(readFileSync(zipPath)).digest("hex");
  // "source" is reserved for playback source providers; this plugin is a watcher tool.
  const allowedCapabilities = ["metadata", "live", "player", "integration", "tool"];
  const capabilities = Array.isArray(manifest.tags)
    ? manifest.tags.filter((t) => allowedCapabilities.includes(t))
    : [];

  releases.push({
    pluginId: manifest.id,
    name: manifest.name,
    ...(iconUrl ? { icon: iconUrl } : {}),
    version: manifest.version,
    url: `${RAW_BASE}/zips/${zipName}`,
    digest,
    sdk: manifest.sdk,
    description: manifest.description || "",
    notes: manifest.releaseNotes || "",
    capabilities: capabilities.length > 0 ? capabilities : ["tool"],
  });
}

releases.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
writeFileSync(
  path.join(ROOT, "index.json"),
  JSON.stringify({ publisher: PUBLISHER, releases }, null, 2) + "\n",
  "utf8"
);
console.log(`Updated index.json with ${releases.length} plugin(s).`);
