<p align="center">
  <img src="assets/icon.svg" alt="Update Watcher" width="96" height="96" />
</p>

# Update Watcher

Checks all your matched manga sources for new chapters and sends one clean notification—without changing your reading source.

> Uses trusted UI surfaces, so Caye will ask you to trust the plugin on install.

## Quick Start

1. Add this repo in Caye:
   ```text
   https://raw.githubusercontent.com/opmusix/caye-plugins/main/index.json
   ```
2. Install **Update Watcher**.
3. Open **Settings → Plugins → Update Watcher** and tweak anything you want.
4. Click **Check now**. Your first scan quietly records what's already out; future scans only alert on new chapters.

## Everyday Usage

* **Updates:** Click **Updates** in plugin settings to see new chapters grouped by day.
  * Cover/title opens the manga page.
  * **Continue** jumps straight into the reader on the nearest new chapter.
  * Click a card to expand chapter ranges, sources, and **Mark seen / Check now / Overrides**.
* **Per-Manga Overrides:** Open any manga's `...` menu → **Update Watcher** to mute, pause, or customize just that title.
* **Notifications:** One summary notice per scan (e.g. `Found 3 chapters` / `for 2 manga.`). Nothing sent if there's nothing new.
* **Command Palette:** `/update-check` (scan now) or `/update-watcher` (open settings).

## Features

* **All matched sources** — checks every linked source without overwriting your active one.
* **No duplicate spam** — tracks chapter numbers across scanlators and sources.
* **Decimal support** — alerts on chapters like `21.1` / `21.5`, or lets you ignore them.
* **No backfill spam** — ignores old missing chapters uploaded later.
* **Smart skipping** — filters by list status, skips finished/upcoming titles, optional unread skip, never skips hiatus.
* **Rate-limit safe** — pauses only the site that rate-limits while other sites keep scanning.

<details>
<summary><strong>Advanced Settings & Technical Details</strong></summary>

### Settings & Overrides
* **Schedule & Pacing:** Check interval (`0` = manual only, `1–72h`, default `6h`), concurrency per source (`1–8`, default `2`; global cap `4` fetches to stay safely under Caye's 8-slot plugin limit), per-source delay (`250–15000ms`, default `1200ms`), and check order (rating / recent / name).
* **Sources:** Check **All sources**, **Default only**, or pick specific ones. Your default source for a manga is always checked. Active HTTP 429 cooldowns show a **Cooling down** pill and a **Clear cooldowns** button.
* **Filters:** Personal status, finished/cancelled, upcoming, unread (unknown counts are never skipped), default language fallback (tagless sources are kept), decimal toggle, and collection include/exclude.
* **Per-Manga Overrides:** Disable checking, mute notices (still logs in **Updates**), custom interval (`1–72h`), custom source list, language, exact scanlator group, decimal rule, and unread rule.
* **Display:** Custom date/time format (default `MMM DD, YYYY HH:MM AM/PM`), 12h/24h toggle, and history retention (`30 / 90 / 180` days or Forever).

### Logs & Testing Tools
* Turn on **Debug logging** under **Diagnostics** to record detailed scan steps and timings (warnings and errors are always logged).
* **Logs** includes search, level filters, auto-scroll, copy (works on HTTP LAN URLs too), and `.log` download.
* Debug mode unlocks **Testing Tools**:
  * **Simulate update card** — adds a sample card for today (optional test notice).
  * **Real live re-detect test** — clears local `seen_chapters` above your entered chapter number and runs a live single-manga check. Detections log in **Updates** (and notify if enabled); your Caye read progress is untouched.

### Permissions & Privacy
* `api.read` — read library, matched sources, and chapter lists.
* `db` — private per-person SQLite database (`64 MiB` quota).
* `task` — background scan progress and cancellation.
* No direct internet permission (`http:*`)—all checks go through Caye's source API. Never edits metadata, active sources, or read progress.

### Caye `Actions >` Menu Note
* Caye automatically adds **Actions → Update Watcher → Check this manga for updates** (and a *"Run ... from a webhook"* shortcut) for item-targeted actions.
* **`UI settings & history backend (internal)`** is used by the plugin UI and isn't meant for webhooks.

### Troubleshooting
* **No alerts on first scan:** Expected—it records your baseline first.
* **`Cooling down` badge:** Site returned HTTP 429. It recovers automatically, or click **Clear cooldowns**.
* **Manga skipped:** Turn on **Debug logging**, run **Check now**, and search **Logs** for the title.
* **Start over:** **Reset baseline** re-indexes chapters quietly without clearing Updates history or overrides.

### Local Build & Test
```sh
cd plugins/update-watcher
npm install
npm run typecheck
npm run build
caye package test --dir . --verbose
```

</details>

---

[![Discord](https://img.shields.io/badge/Discord-op.boyz-5865F2?logo=discord&logoColor=white)](https://discord.com)

Bug reports or suggestions? Open an Issue or reach me on Discord: `op.boyz`