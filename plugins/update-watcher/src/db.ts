import type { API, PluginDBStatement, SQLiteCell, SQLiteResult } from "./caye-types";
import { DEFAULT_SETTINGS, defaultState, sanitizeSettings } from "./constants";
import { formatChapterRanges } from "./ranges";
import type {
  ChapterEntry,
  GlobalSettings,
  ItemOverride,
  PluginState,
  SourceCooldown,
  UpdateLogRow,
} from "./types";

const SCOPE = "person" as const;

export async function initDb(caye: API): Promise<void> {
  // Fast path: schema is already at the current version, skip the full DDL transaction.
  try {
    const res = await caye.db.query({
      scope: SCOPE,
      sql: "SELECT value FROM kv WHERE key = ?",
      params: ["db_schema_version"],
      limit: 1,
    });
    if (res.rows.length > 0 && Number(parseJson<number>(res.rows[0][0], 0)) >= 3) return;
  } catch {
    // Fresh database or older schema: fall through and create/upgrade tables.
  }

  await caye.db.transaction({
    scope: SCOPE,
    statements: [
      {
        sql: `CREATE TABLE IF NOT EXISTS kv (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS item_overrides (
          item_id TEXT PRIMARY KEY,
          disabled INTEGER NOT NULL DEFAULT 0,
          interval_hours INTEGER,
          sources_json TEXT,
          language TEXT,
          scanlator TEXT,
          decimals TEXT,
          unread_mode TEXT,
          mute_notices INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS item_state (
          item_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          artwork_id TEXT NOT NULL DEFAULT '',
          scan_status TEXT NOT NULL DEFAULT 'idle',
          last_checked_at INTEGER NOT NULL DEFAULT 0,
          last_baseline_num REAL,
          highest_seen_num REAL,
          rating REAL,
          personal_status TEXT NOT NULL DEFAULT '',
          last_error TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS seen_chapters (
          item_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          chapter_num REAL,
          chapter_name TEXT NOT NULL DEFAULT '',
          sources_json TEXT NOT NULL,
          first_seen_at INTEGER NOT NULL,
          is_baseline INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (item_id, chapter_id)
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS updates_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_id TEXT NOT NULL,
          title TEXT NOT NULL,
          artwork_id TEXT NOT NULL DEFAULT '',
          day_key TEXT NOT NULL,
          detected_at INTEGER NOT NULL,
          chapters_json TEXT NOT NULL,
          chapter_count INTEGER NOT NULL,
          range_text TEXT NOT NULL,
          sources_json TEXT NOT NULL,
          seen INTEGER NOT NULL DEFAULT 0,
          notified INTEGER NOT NULL DEFAULT 0
        )`,
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_updates_day ON updates_log(detected_at DESC)`,
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_updates_item_day ON updates_log(item_id, day_key)`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS source_cooldowns (
          source_id TEXT PRIMARY KEY,
          source_name TEXT NOT NULL DEFAULT '',
          until_ms INTEGER NOT NULL DEFAULT 0,
          consecutive_429 INTEGER NOT NULL DEFAULT 0,
          delay_ms INTEGER NOT NULL DEFAULT 0,
          last_reason TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL DEFAULT 0
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS pending_notices (
          item_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          range_text TEXT NOT NULL,
          chapter_count INTEGER NOT NULL,
          rating REAL,
          sources_json TEXT NOT NULL,
          detected_at INTEGER NOT NULL
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS notice_sent_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sent_at INTEGER NOT NULL
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS source_baselines (
          item_id TEXT NOT NULL,
          source_id TEXT NOT NULL,
          baselined_at INTEGER NOT NULL,
          PRIMARY KEY (item_id, source_id)
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS debug_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          level TEXT NOT NULL,
          stage TEXT NOT NULL,
          item_id TEXT NOT NULL DEFAULT '',
          source_id TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER,
          message TEXT NOT NULL
        )`,
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_debug_logs_at ON debug_logs(id DESC)`,
      },
    ],
  });
  await kvSet(caye, "db_schema_version", 3);
}

function parseJson<T>(raw: SQLiteCell, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function warnIfTruncated(caye: API, queryName: string, res: SQLiteResult): Promise<void> {
  if (!res.truncated) return;
  await appendDebugLog(caye, {
    level: "warn",
    stage: "db",
    message: `${queryName} returned truncated results; some rows may be missing.`,
  });
}

async function kvGet<T>(caye: API, key: string, fallback: T): Promise<T> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: "SELECT value FROM kv WHERE key = ?",
    params: [key],
    limit: 1,
  });
  if (res.rows.length === 0) return fallback;
  return parseJson<T>(res.rows[0][0], fallback);
}

async function kvSet(caye: API, key: string, value: unknown): Promise<void> {
  await caye.db.exec({
    scope: SCOPE,
    sql: `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    params: [key, JSON.stringify(value), Date.now()],
  });
}

export async function loadSettings(caye: API): Promise<GlobalSettings> {
  const raw = await kvGet<Partial<GlobalSettings>>(caye, "settings", DEFAULT_SETTINGS);
  return sanitizeSettings(raw);
}

export async function saveSettings(caye: API, patch: Partial<GlobalSettings>): Promise<GlobalSettings> {
  const current = await loadSettings(caye);
  const next = sanitizeSettings({ ...current, ...patch });
  await kvSet(caye, "settings", next);
  return next;
}

export async function loadState(caye: API): Promise<PluginState> {
  const raw = await kvGet<Partial<PluginState>>(caye, "state", defaultState());
  return { ...defaultState(), ...raw };
}

export async function saveState(caye: API, next: PluginState): Promise<void> {
  await kvSet(caye, "state", next);
}

// ── Per-item overrides ────────────────────────────────────────────────────────

function rowToOverride(r: SQLiteCell[]): ItemOverride {
  return {
    itemId: String(r[0] || ""),
    disabled: Boolean(r[1]),
    intervalHours: typeof r[2] === "number" ? r[2] : null,
    sources: r[3] === null || r[3] === undefined ? null : parseJson<string[]>(r[3], []),
    language: typeof r[4] === "string" ? r[4] : null,
    scanlator: typeof r[5] === "string" ? r[5] : null,
    decimals: r[6] === "alert" || r[6] === "ignore" ? r[6] : null,
    unreadMode: r[7] === "check" || r[7] === "skip" ? r[7] : null,
    muteNotices: Boolean(r[8]),
    updatedAt: typeof r[9] === "number" ? r[9] : 0,
  };
}

export async function getItemOverride(caye: API, itemId: string): Promise<ItemOverride | null> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT item_id, disabled, interval_hours, sources_json, language, scanlator, decimals, unread_mode, mute_notices, updated_at
          FROM item_overrides WHERE item_id = ?`,
    params: [itemId],
    limit: 1,
  });
  return res.rows.length > 0 ? rowToOverride(res.rows[0]) : null;
}

export async function loadAllOverrides(caye: API): Promise<Record<string, ItemOverride>> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT item_id, disabled, interval_hours, sources_json, language, scanlator, decimals, unread_mode, mute_notices, updated_at
          FROM item_overrides`,
    limit: 5000,
  });
  await warnIfTruncated(caye, "loadAllOverrides", res);
  const map: Record<string, ItemOverride> = {};
  for (let i = 0; i < res.rows.length; i++) {
    const ov = rowToOverride(res.rows[i]);
    if (ov.itemId) map[ov.itemId] = ov;
  }
  return map;
}

export async function saveItemOverride(caye: API, ov: ItemOverride): Promise<void> {
  const interval =
    ov.intervalHours === null ? null : Math.max(1, Math.min(72, Math.round(ov.intervalHours)));
  await caye.db.exec({
    scope: SCOPE,
    sql: `INSERT INTO item_overrides
          (item_id, disabled, interval_hours, sources_json, language, scanlator, decimals, unread_mode, mute_notices, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(item_id) DO UPDATE SET
            disabled = excluded.disabled,
            interval_hours = excluded.interval_hours,
            sources_json = excluded.sources_json,
            language = excluded.language,
            scanlator = excluded.scanlator,
            decimals = excluded.decimals,
            unread_mode = excluded.unread_mode,
            mute_notices = excluded.mute_notices,
            updated_at = excluded.updated_at`,
    params: [
      ov.itemId,
      ov.disabled ? 1 : 0,
      interval,
      ov.sources === null ? null : JSON.stringify(ov.sources),
      ov.language,
      ov.scanlator,
      ov.decimals,
      ov.unreadMode,
      ov.muteNotices ? 1 : 0,
      Date.now(),
    ],
  });
}

export async function deleteItemOverride(caye: API, itemId: string): Promise<void> {
  await caye.db.exec({
    scope: SCOPE,
    sql: "DELETE FROM item_overrides WHERE item_id = ?",
    params: [itemId],
  });
}

// ── Per-item scan state ───────────────────────────────────────────────────────

export interface ItemStateRow {
  itemId: string;
  title: string;
  artworkId: string;
  scanStatus: string;
  lastCheckedAt: number;
  lastBaselineNum: number | null;
  highestSeenNum: number | null;
  rating: number | null;
  personalStatus: string;
  lastError: string;
}

const ITEM_STATE_COLUMNS = `item_id, title, artwork_id, scan_status, last_checked_at, last_baseline_num, highest_seen_num, rating, personal_status, last_error`;

function rowToItemState(r: SQLiteCell[]): ItemStateRow | null {
  const id = String(r[0] || "");
  if (!id) return null;
  return {
    itemId: id,
    title: String(r[1] || ""),
    artworkId: String(r[2] || ""),
    scanStatus: String(r[3] || "idle"),
    lastCheckedAt: typeof r[4] === "number" ? r[4] : 0,
    lastBaselineNum: typeof r[5] === "number" ? r[5] : null,
    highestSeenNum: typeof r[6] === "number" ? r[6] : null,
    rating: typeof r[7] === "number" ? r[7] : null,
    personalStatus: String(r[8] || ""),
    lastError: String(r[9] || ""),
  };
}

export async function getItemState(caye: API, itemId: string): Promise<ItemStateRow | null> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT ${ITEM_STATE_COLUMNS} FROM item_state WHERE item_id = ?`,
    params: [itemId],
    limit: 1,
  });
  if (res.rows.length === 0) return null;
  return rowToItemState(res.rows[0]);
}

export async function loadAllItemStates(caye: API): Promise<Record<string, ItemStateRow>> {
  const map: Record<string, ItemStateRow> = {};
  let lastItemId = "";
  while (true) {
    const res = await caye.db.query({
      scope: SCOPE,
      sql: lastItemId
        ? `SELECT ${ITEM_STATE_COLUMNS} FROM item_state WHERE item_id > ? ORDER BY item_id ASC`
        : `SELECT ${ITEM_STATE_COLUMNS} FROM item_state ORDER BY item_id ASC`,
      params: lastItemId ? [lastItemId] : [],
      limit: 1000,
    });
    await warnIfTruncated(caye, "loadAllItemStates", res);
    if (res.rows.length === 0) break;
    for (let i = 0; i < res.rows.length; i++) {
      const row = rowToItemState(res.rows[i]);
      if (row) map[row.itemId] = row;
    }
    const nextItemId = String(res.rows[res.rows.length - 1][0] || "");
    if (!nextItemId || nextItemId === lastItemId || res.rows.length < 1000) break;
    lastItemId = nextItemId;
  }
  return map;
}

export async function commitItemSnapshot(
  caye: API,
  itemId: string,
  seenEntries: Array<{
    chapterId: string;
    num: number | null;
    name: string;
    sources: string[];
    firstSeenAt: number;
    isBaseline: boolean;
  }>,
  baselinedSourceIds: string[],
  itemState: ItemStateRow
): Promise<void> {
  const statements: PluginDBStatement[] = [];
  // 120 rows * 7 params = 840 params, safely under SQLite's 999-variable limit.
  const chunkSize = 120;
  for (let start = 0; start < seenEntries.length; start += chunkSize) {
    const chunk = seenEntries.slice(start, start + chunkSize);
    const placeholders: string[] = [];
    const params: SQLiteCell[] = [];
    for (let i = 0; i < chunk.length; i++) {
      const e = chunk[i];
      placeholders.push("(?, ?, ?, ?, ?, ?, ?)");
      params.push(
        itemId,
        e.chapterId,
        e.num,
        e.name,
        JSON.stringify(e.sources),
        e.firstSeenAt,
        e.isBaseline ? 1 : 0
      );
    }
    statements.push({
      sql: `INSERT INTO seen_chapters (item_id, chapter_id, chapter_num, chapter_name, sources_json, first_seen_at, is_baseline)
            VALUES ${placeholders.join(",")}
            ON CONFLICT(item_id, chapter_id) DO UPDATE SET
              sources_json = excluded.sources_json`,
      params,
    });
  }
  const now = Date.now();
  for (let i = 0; i < baselinedSourceIds.length; i++) {
    statements.push({
      sql: `INSERT INTO source_baselines (item_id, source_id, baselined_at) VALUES (?, ?, ?)
            ON CONFLICT(item_id, source_id) DO UPDATE SET baselined_at = excluded.baselined_at`,
      params: [itemId, baselinedSourceIds[i], now],
    });
  }
  statements.push({
    sql: `INSERT INTO item_state
          (item_id, title, artwork_id, scan_status, last_checked_at, last_baseline_num, highest_seen_num, rating, personal_status, last_error, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(item_id) DO UPDATE SET
            title = excluded.title,
            artwork_id = excluded.artwork_id,
            scan_status = excluded.scan_status,
            last_checked_at = excluded.last_checked_at,
            last_baseline_num = excluded.last_baseline_num,
            highest_seen_num = excluded.highest_seen_num,
            rating = excluded.rating,
            personal_status = excluded.personal_status,
            last_error = excluded.last_error,
            updated_at = excluded.updated_at`,
    params: [
      itemState.itemId,
      itemState.title,
      itemState.artworkId,
      itemState.scanStatus,
      itemState.lastCheckedAt,
      itemState.lastBaselineNum,
      itemState.highestSeenNum,
      itemState.rating,
      itemState.personalStatus,
      itemState.lastError,
      now,
    ],
  });
  if (statements.length > 100) {
    const seenStatementCount = statements.length - baselinedSourceIds.length - 1;
    const finalSeenCapacity = Math.max(0, 100 - baselinedSourceIds.length - 1);
    let earlySeenCount = Math.max(0, seenStatementCount - finalSeenCapacity);
    let seenOffset = 0;
    while (earlySeenCount > 0) {
      const batchCount = Math.min(100, earlySeenCount);
      await caye.db.transaction({
        scope: SCOPE,
        statements: statements.slice(seenOffset, seenOffset + batchCount),
      });
      seenOffset += batchCount;
      earlySeenCount -= batchCount;
    }
    await caye.db.transaction({
      scope: SCOPE,
      statements: statements.slice(seenOffset),
    });
  } else {
    await caye.db.transaction({ scope: SCOPE, statements });
  }
}

export async function upsertItemState(caye: API, row: ItemStateRow): Promise<void> {
  await caye.db.exec({
    scope: SCOPE,
    sql: `INSERT INTO item_state
          (item_id, title, artwork_id, scan_status, last_checked_at, last_baseline_num, highest_seen_num, rating, personal_status, last_error, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(item_id) DO UPDATE SET
            title = excluded.title,
            artwork_id = excluded.artwork_id,
            scan_status = excluded.scan_status,
            last_checked_at = excluded.last_checked_at,
            last_baseline_num = excluded.last_baseline_num,
            highest_seen_num = excluded.highest_seen_num,
            rating = excluded.rating,
            personal_status = excluded.personal_status,
            last_error = excluded.last_error,
            updated_at = excluded.updated_at`,
    params: [
      row.itemId,
      row.title,
      row.artworkId,
      row.scanStatus,
      row.lastCheckedAt,
      row.lastBaselineNum,
      row.highestSeenNum,
      row.rating,
      row.personalStatus,
      row.lastError,
      Date.now(),
    ],
  });
}

// ── Seen chapters ─────────────────────────────────────────────────────────────

export interface SeenChapterRow {
  chapterId: string;
  num: number | null;
  name: string;
  sources: string[];
  firstSeenAt: number;
}

export async function loadSeenChapters(caye: API, itemId: string): Promise<Record<string, SeenChapterRow>> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT chapter_id, chapter_num, chapter_name, sources_json, first_seen_at
          FROM seen_chapters WHERE item_id = ?`,
    params: [itemId],
    limit: 5000,
  });
  await warnIfTruncated(caye, "loadSeenChapters", res);
  const map: Record<string, SeenChapterRow> = {};
  for (let i = 0; i < res.rows.length; i++) {
    const r = res.rows[i];
    const cid = String(r[0] || "");
    if (!cid) continue;
    map[cid] = {
      chapterId: cid,
      num: typeof r[1] === "number" ? r[1] : null,
      name: String(r[2] || ""),
      sources: parseJson<string[]>(r[3], []),
      firstSeenAt: typeof r[4] === "number" ? r[4] : 0,
    };
  }
  return map;
}

// ── Per-(item, source) baselines ──────────────────────────────────────────────

export async function loadSourceBaselines(caye: API, itemId: string): Promise<Record<string, boolean>> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: "SELECT source_id FROM source_baselines WHERE item_id = ?",
    params: [itemId],
    limit: 5000,
  });
  await warnIfTruncated(caye, "loadSourceBaselines", res);
  const map: Record<string, boolean> = {};
  for (let i = 0; i < res.rows.length; i++) {
    const sid = String(res.rows[i][0] || "");
    if (sid) map[sid] = true;
  }
  return map;
}

export async function markSourceBaselined(caye: API, itemId: string, sourceId: string): Promise<void> {
  await caye.db.exec({
    scope: SCOPE,
    sql: `INSERT INTO source_baselines (item_id, source_id, baselined_at) VALUES (?, ?, ?)
          ON CONFLICT(item_id, source_id) DO UPDATE SET baselined_at = excluded.baselined_at`,
    params: [itemId, sourceId, Date.now()],
  });
}

export async function upsertSeenChapters(
  caye: API,
  itemId: string,
  entries: Array<{ chapterId: string; num: number | null; name: string; sources: string[]; firstSeenAt: number; isBaseline: boolean }>
): Promise<void> {
  if (entries.length === 0) return;
  // Multi-row inserts are grouped into one transaction, 100 rows (700 params) per statement.
  const chunkSize = 100;
  const statements: PluginDBStatement[] = [];
  for (let start = 0; start < entries.length; start += chunkSize) {
    const chunk = entries.slice(start, start + chunkSize);
    const placeholders: string[] = [];
    const params: SQLiteCell[] = [];
    for (let i = 0; i < chunk.length; i++) {
      const e = chunk[i];
      placeholders.push("(?, ?, ?, ?, ?, ?, ?)");
      params.push(
        itemId,
        e.chapterId,
        e.num,
        e.name,
        JSON.stringify(e.sources),
        e.firstSeenAt,
        e.isBaseline ? 1 : 0
      );
    }
    statements.push({
      sql: `INSERT INTO seen_chapters (item_id, chapter_id, chapter_num, chapter_name, sources_json, first_seen_at, is_baseline)
            VALUES ${placeholders.join(",")}
            ON CONFLICT(item_id, chapter_id) DO UPDATE SET
              sources_json = excluded.sources_json`,
      params,
    });
  }
  await caye.db.transaction({ scope: SCOPE, statements });
}

// ── Updates log (merged per manga per local day) ──────────────────────────────

function mergeUniqueStrings(a: string[], b: string[]): string[] {
  const seen: Record<string, boolean> = {};
  const out: string[] = [];
  for (const x of a.concat(b)) {
    if (x && !seen[x]) {
      seen[x] = true;
      out.push(x);
    }
  }
  return out;
}

export async function recordUpdateLog(
  caye: API,
  itemId: string,
  title: string,
  artworkId: string,
  dayKey: string,
  detectedAt: number,
  newChapters: ChapterEntry[],
  allSources: string[]
): Promise<{ rangeText: string; totalCount: number; sources: string[] }> {
  const existing = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT id, chapters_json, sources_json FROM updates_log WHERE item_id = ? AND day_key = ? LIMIT 1`,
    params: [itemId, dayKey],
    limit: 1,
  });

  if (existing.rows.length > 0) {
    const rowId = Number(existing.rows[0][0]);
    const prevChapters = parseJson<ChapterEntry[]>(existing.rows[0][1], []);
    const prevSources = parseJson<string[]>(existing.rows[0][2], []);
    const byId: Record<string, ChapterEntry> = {};
    const merged: ChapterEntry[] = [];
    for (const c of prevChapters) {
      byId[c.chapterId] = { ...c };
      merged.push(byId[c.chapterId]);
    }
    for (const c of newChapters) {
      if (byId[c.chapterId]) {
        byId[c.chapterId].sources = mergeUniqueStrings(byId[c.chapterId].sources, c.sources);
      } else {
        byId[c.chapterId] = { ...c };
        merged.push(byId[c.chapterId]);
      }
    }
    const mergedSources = mergeUniqueStrings(prevSources, allSources);
    const rangeText = formatChapterRanges(merged);
    await caye.db.exec({
      scope: SCOPE,
      sql: `UPDATE updates_log
            SET title = ?, artwork_id = ?, detected_at = ?, chapters_json = ?, chapter_count = ?, range_text = ?, sources_json = ?, seen = 0, notified = 0
            WHERE id = ?`,
      params: [
        title,
        artworkId,
        detectedAt,
        JSON.stringify(merged),
        merged.length,
        rangeText,
        JSON.stringify(mergedSources),
        rowId,
      ],
    });
    return { rangeText, totalCount: merged.length, sources: mergedSources };
  }

  const rangeText = formatChapterRanges(newChapters);
  const sources = mergeUniqueStrings([], allSources);
  await caye.db.exec({
    scope: SCOPE,
    sql: `INSERT INTO updates_log
          (item_id, title, artwork_id, day_key, detected_at, chapters_json, chapter_count, range_text, sources_json, seen, notified)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
    params: [
      itemId,
      title,
      artworkId,
      dayKey,
      detectedAt,
      JSON.stringify(newChapters),
      newChapters.length,
      rangeText,
      JSON.stringify(sources),
    ],
  });
  return { rangeText, totalCount: newChapters.length, sources };
}

export async function listUpdateLogs(caye: API, unseenOnly = false, limit = 200): Promise<UpdateLogRow[]> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: unseenOnly
      ? `SELECT id, item_id, title, artwork_id, detected_at, chapters_json, chapter_count, range_text, sources_json, seen, notified
         FROM updates_log WHERE seen = 0 ORDER BY detected_at DESC`
      : `SELECT id, item_id, title, artwork_id, detected_at, chapters_json, chapter_count, range_text, sources_json, seen, notified
         FROM updates_log ORDER BY detected_at DESC`,
    limit,
  });
  await warnIfTruncated(caye, "listUpdateLogs", res);
  return res.rows.map((r) => ({
    id: Number(r[0]),
    itemId: String(r[1] || ""),
    title: String(r[2] || ""),
    artworkId: String(r[3] || ""),
    detectedAt: Number(r[4] || 0),
    chapters: parseJson<ChapterEntry[]>(r[5], []),
    chapterCount: Number(r[6] || 0),
    rangeText: String(r[7] || ""),
    sources: parseJson<string[]>(r[8], []),
    seen: Boolean(r[9]),
    notified: Boolean(r[10]),
  }));
}

export async function countUnseenUpdates(caye: API): Promise<number> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: "SELECT COUNT(*) FROM updates_log WHERE seen = 0",
    limit: 1,
  });
  return res.rows.length > 0 ? Number(res.rows[0][0] || 0) : 0;
}

export async function markUpdateSeen(caye: API, id: number): Promise<void> {
  await caye.db.exec({ scope: SCOPE, sql: "UPDATE updates_log SET seen = 1 WHERE id = ?", params: [id] });
}

export async function markAllUpdatesSeen(caye: API): Promise<void> {
  await caye.db.exec({ scope: SCOPE, sql: "UPDATE updates_log SET seen = 1 WHERE seen = 0" });
}

export async function clearUpdateLogs(caye: API): Promise<void> {
  await caye.db.exec({ scope: SCOPE, sql: "DELETE FROM updates_log" });
}

export async function pruneOldUpdateLogs(caye: API, retentionDays: number): Promise<void> {
  if (retentionDays <= 0) return;
  const cutoff = Date.now() - retentionDays * 86_400_000;
  await caye.db.exec({
    scope: SCOPE,
    sql: "DELETE FROM updates_log WHERE detected_at < ?",
    params: [cutoff],
  });
}

// ── Source cooldowns ──────────────────────────────────────────────────────────

export async function loadCooldowns(caye: API): Promise<Record<string, SourceCooldown>> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: "SELECT source_id, source_name, until_ms, consecutive_429, delay_ms, last_reason FROM source_cooldowns",
    limit: 200,
  });
  const map: Record<string, SourceCooldown> = {};
  for (let i = 0; i < res.rows.length; i++) {
    const r = res.rows[i];
    const sid = String(r[0] || "");
    if (!sid) continue;
    map[sid] = {
      sourceId: sid,
      sourceName: String(r[1] || sid),
      untilMs: Number(r[2] || 0),
      consecutive429: Number(r[3] || 0),
      delayMs: Number(r[4] || 0),
      lastReason: String(r[5] || ""),
    };
  }
  return map;
}

export async function saveCooldown(caye: API, cd: SourceCooldown): Promise<void> {
  await caye.db.exec({
    scope: SCOPE,
    sql: `INSERT INTO source_cooldowns (source_id, source_name, until_ms, consecutive_429, delay_ms, last_reason, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(source_id) DO UPDATE SET
            source_name = excluded.source_name,
            until_ms = excluded.until_ms,
            consecutive_429 = excluded.consecutive_429,
            delay_ms = excluded.delay_ms,
            last_reason = excluded.last_reason,
            updated_at = excluded.updated_at`,
    params: [cd.sourceId, cd.sourceName, cd.untilMs, cd.consecutive429, cd.delayMs, cd.lastReason, Date.now()],
  });
}

export async function clearAllCooldowns(caye: API): Promise<void> {
  await caye.db.exec({ scope: SCOPE, sql: "DELETE FROM source_cooldowns" });
}

// ── Pending notices & hourly rate tracker ─────────────────────────────────────

export interface PendingNoticeRow {
  itemId: string;
  title: string;
  rangeText: string;
  chapterCount: number;
  rating: number | null;
  sources: string[];
  detectedAt: number;
}

export async function enqueuePendingNotice(caye: API, row: PendingNoticeRow): Promise<void> {
  await caye.db.exec({
    scope: SCOPE,
    sql: `INSERT INTO pending_notices (item_id, title, range_text, chapter_count, rating, sources_json, detected_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(item_id) DO UPDATE SET
            title = excluded.title,
            range_text = excluded.range_text,
            chapter_count = excluded.chapter_count,
            rating = excluded.rating,
            sources_json = excluded.sources_json,
            detected_at = excluded.detected_at`,
    params: [
      row.itemId,
      row.title,
      row.rangeText,
      row.chapterCount,
      row.rating,
      JSON.stringify(row.sources),
      row.detectedAt,
    ],
  });
}

export async function loadPendingNotices(caye: API): Promise<PendingNoticeRow[]> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT item_id, title, range_text, chapter_count, rating, sources_json, detected_at
          FROM pending_notices ORDER BY COALESCE(rating, -1) DESC, detected_at DESC`,
    limit: 500,
  });
  return res.rows.map((r) => ({
    itemId: String(r[0] || ""),
    title: String(r[1] || ""),
    rangeText: String(r[2] || ""),
    chapterCount: Number(r[3] || 0),
    rating: typeof r[4] === "number" ? r[4] : null,
    sources: parseJson<string[]>(r[5], []),
    detectedAt: Number(r[6] || 0),
  }));
}

export async function deletePendingNotices(caye: API, itemIds: string[]): Promise<void> {
  if (itemIds.length === 0) return;
  const placeholders = itemIds.map(() => "?").join(",");
  await caye.db.exec({
    scope: SCOPE,
    sql: `DELETE FROM pending_notices WHERE item_id IN (${placeholders})`,
    params: itemIds,
  });
}

export async function markUpdatesNotified(caye: API, itemIds: string[]): Promise<void> {
  if (itemIds.length === 0) return;
  const placeholders = itemIds.map(() => "?").join(",");
  await caye.db.exec({
    scope: SCOPE,
    sql: `UPDATE updates_log SET notified = 1 WHERE notified = 0 AND item_id IN (${placeholders})`,
    params: itemIds,
  });
}

export async function countNoticesSentLastHour(caye: API): Promise<number> {
  const cutoff = Date.now() - 3_600_000;
  await caye.db.exec({ scope: SCOPE, sql: "DELETE FROM notice_sent_log WHERE sent_at < ?", params: [cutoff] });
  const res = await caye.db.query({
    scope: SCOPE,
    sql: "SELECT COUNT(*) FROM notice_sent_log WHERE sent_at >= ?",
    params: [cutoff],
    limit: 1,
  });
  return res.rows.length > 0 ? Number(res.rows[0][0] || 0) : 0;
}

export async function recordNoticeSent(caye: API): Promise<void> {
  await caye.db.exec({
    scope: SCOPE,
    sql: "INSERT INTO notice_sent_log (sent_at) VALUES (?)",
    params: [Date.now()],
  });
}

// ── Debug logs ────────────────────────────────────────────────────────────────

export type DebugLogLevel = "info" | "warn" | "error";
export type DebugLogStage = "init" | "library" | "sources" | "fetch" | "db" | "notify" | "test";

export interface DebugLogEntry {
  level: DebugLogLevel;
  stage: DebugLogStage;
  itemId?: string;
  sourceId?: string;
  durationMs?: number | null;
  message: string;
}

export interface DebugLogRow {
  id: number;
  at: number;
  level: string;
  stage: string;
  itemId: string;
  sourceId: string;
  durationMs: number | null;
  message: string;
}

let debugLogApproxCount: number | null = null;
let debugLogWritesSincePrune = 0;

export async function appendDebugLog(caye: API, entry: DebugLogEntry): Promise<void> {
  try {
    const level: DebugLogLevel = entry.level === "error" ? "error" : entry.level === "warn" ? "warn" : "info";
    const stage = entry.stage || "init";
    const durationMs =
      typeof entry.durationMs === "number" && isFinite(entry.durationMs)
        ? Math.round(entry.durationMs)
        : null;
    const message = String(entry.message || "").slice(0, 4000);
    await caye.db.exec({
      scope: SCOPE,
      sql: `INSERT INTO debug_logs (at, level, stage, item_id, source_id, duration_ms, message)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        Date.now(),
        level,
        stage,
        String(entry.itemId || ""),
        String(entry.sourceId || ""),
        durationMs,
        message,
      ],
    });

    if (debugLogApproxCount === null) {
      try {
        const res = await caye.db.query({
          scope: SCOPE,
          sql: "SELECT COUNT(*) FROM debug_logs",
          limit: 1,
        });
        const counted = res.rows.length > 0 ? Number(res.rows[0][0] || 0) : 0;
        debugLogApproxCount = isFinite(counted) ? Math.max(0, Math.round(counted)) : 0;
      } catch {
        debugLogApproxCount = 1;
      }
    } else {
      debugLogApproxCount = Math.max(0, debugLogApproxCount) + 1;
    }
    debugLogWritesSincePrune++;

    if (debugLogApproxCount > 2100 || debugLogWritesSincePrune >= 50) {
      debugLogWritesSincePrune = 0;
      await caye.db.exec({
        scope: SCOPE,
        sql: `DELETE FROM debug_logs
              WHERE id <= COALESCE(
                (SELECT id FROM debug_logs ORDER BY id DESC LIMIT 1 OFFSET 2000),
                -1
              )`,
      });
      debugLogApproxCount = Math.max(0, Math.min(debugLogApproxCount, 2000));
    }
  } catch {
    // Logging must never break a scan.
  }
}

export async function listDebugLogs(
  caye: API,
  opts: { errorsOnly?: boolean; warningsAndErrors?: boolean; limit?: number } = {}
): Promise<DebugLogRow[]> {
  const rawLimit = typeof opts.limit === "number" && isFinite(opts.limit) ? Math.floor(opts.limit) : 300;
  const limit = Math.max(1, Math.min(400, rawLimit));
  let where = "";
  if (opts.errorsOnly) where = "WHERE level = 'error'";
  else if (opts.warningsAndErrors) where = "WHERE level IN ('warn', 'error')";

  const res = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT id, at, level, stage, item_id, source_id, duration_ms, message
          FROM debug_logs ${where} ORDER BY id DESC LIMIT ?`,
    params: [limit],
    limit,
  });
  const rows: DebugLogRow[] = res.rows.map((r) => ({
    id: Number(r[0] || 0),
    at: Number(r[1] || 0),
    level: String(r[2] || "info"),
    stage: String(r[3] || "init"),
    itemId: String(r[4] || ""),
    sourceId: String(r[5] || ""),
    durationMs: typeof r[6] === "number" ? r[6] : null,
    message: String(r[7] || ""),
  }));
  // Query newest rows first, then present them in chronological order.
  rows.reverse();
  return rows;
}

export async function clearDebugLogs(caye: API): Promise<void> {
  await caye.db.exec({ scope: SCOPE, sql: "DELETE FROM debug_logs" });
  debugLogApproxCount = 0;
  debugLogWritesSincePrune = 0;
}

export async function prepareRedetect(
  caye: API,
  itemId: string,
  readUpTo: number
): Promise<number> {
  if (!itemId || typeof readUpTo !== "number" || !isFinite(readUpTo)) return 0;
  // Delete only chapters strictly after the simulated read position.
  // Deliberately keep source_baselines intact so the item does NOT silently re-baseline.
  const res = await caye.db.exec({
    scope: SCOPE,
    sql: `DELETE FROM seen_chapters
          WHERE item_id = ? AND chapter_num IS NOT NULL AND chapter_num > ?`,
    params: [itemId, readUpTo],
  });
  return Number(res.rowsAffected || 0);
}

export interface SampleItemRow {
  itemId: string;
  title: string;
  artworkId: string;
}

export async function getAnySampleItem(caye: API): Promise<SampleItemRow | null> {
  const res = await caye.db.query({
    scope: SCOPE,
    sql: `SELECT item_id, title, artwork_id FROM item_state
          WHERE item_id <> '' ORDER BY updated_at DESC, last_checked_at DESC LIMIT 1`,
    limit: 1,
  });
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  const itemId = String(r[0] || "");
  if (!itemId) return null;
  return {
    itemId,
    title: String(r[1] || ""),
    artworkId: String(r[2] || ""),
  };
}

export async function resetAllSnapshots(caye: API): Promise<void> {
  await caye.db.transaction({
    scope: SCOPE,
    statements: [
      { sql: "DELETE FROM seen_chapters" },
      { sql: "DELETE FROM source_baselines" },
      { sql: "DELETE FROM item_state" },
      { sql: "DELETE FROM pending_notices" },
    ],
  });
  const st = await loadState(caye);
  st.baselineCompleted = false;
  await saveState(caye, st);
}
