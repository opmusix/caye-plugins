# opmusix's Caye Plugins

Plugins for [Caye](https://usecaye.com).

## Install

Add this repository URL in Caye:

```text
https://raw.githubusercontent.com/opmusix/caye-plugins/main/index.json
```

## Plugins

| Plugin | Description |
| --- | --- |
| [Update Watcher](plugins/update-watcher) | Multi-source manga chapter update tracker with cross-scanlator deduplication, expandable Updates history, per-manga overrides, and clean summary notifications |

## Development

Each plugin lives under `plugins/<name>/` with `manifest.json`, `backend.js`, `LICENSE`, and optional `assets/`.

```sh
cd plugins/<name>
npm install
npm run typecheck
npm run build
caye package test --dir . --verbose
```

## Releasing

1. Bump `version` in `plugins/<name>/manifest.json` and `plugins/<name>/package.json` (and update the `pack` script zip name if used).
2. Run the release script from the repo root:

```sh
node scripts/release.mjs
git add index.json zips icons plugins scripts README.md .gitignore
git commit -m "Release <plugin> v<version>"
git push
```

`scripts/release.mjs` rebuilds any plugin with a `build.mjs`, copies its icon to `icons/`, packs the zip into `zips/` (removing older zips for the same plugin ID), and updates `index.json` with SHA-256 digests.

## Contact

[![Discord](https://img.shields.io/badge/Discord-op.boyz-5865F2?logo=discord&logoColor=white)](https://discord.com)

* **GitHub:** Open an Issue or Pull Request for bugs, improvements, or feature requests.
* **Discord:** `op.boyz`