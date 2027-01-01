import type { API } from "./caye-types";
import { DEFAULT_COOLDOWN_SECONDS } from "./constants";
import { appendDebugLog } from "./db";
import type { CollectionInfo, LibraryCandidate, SourceInfo } from "./types";
import { errorCode, errorMessage, safeNum, safeStr } from "./value";

export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject({ code: "timeout", message: `${label} timed out after ${ms}ms` });
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isMangaParentKind(k: any): boolean {
  if (!k || !k.id) return false;
  if (Array.isArray(k.parents) && k.parents.length > 0) return false;
  const hay = `${k.id} ${k.name || ""}`.toLowerCase();
  if (/(?:light[- ]?novel|novel|audiobook|magazine|books:|video|movie|show|music|album|track|artist|channel)/.test(hay)) {
    return false;
  }
  return /(?:manga|manhwa|manhua|comic|webtoon)/.test(hay) || String(k.id).toLowerCase() === "caye:pages";
}

function isMangaSourceProvider(p: any, mangaChildKindIds: Record<string, boolean>): boolean {
  const methods: string[] = Array.isArray(p.methods) ? p.methods : [];
  if (methods.indexOf("source.list") === -1 && methods.indexOf("source.search") === -1) return false;
  const idLow = String(p.id || "").toLowerCase();
  if (idLow === "stored" || idLow === "stream") return false;
  const kinds: string[] = Array.isArray(p.kinds) ? p.kinds : [];
  return kinds.some((k) => mangaChildKindIds[k] || /(?:manga|manhwa|manhua|comic|webtoon|caye:pages)/i.test(k));
}

export async function discoverMangaMeta(caye: API): Promise<{
  mangaKindIds: string[];
  installedSources: SourceInfo[];
  sourceOrder: string[];
}> {
  const [kindsRes, providersRes, prefsRes] = await Promise.all([
    withTimeout(caye.request("listKinds", { query: { limit: 200 } }), 15_000, "listKinds"),
    withTimeout(caye.request("listProviders", { query: { limit: 200 } }), 15_000, "listProviders"),
    withTimeout(caye.request("getPreferences"), 15_000, "getPreferences").catch(() => null),
  ]);

  const allKinds: any[] = Array.isArray(kindsRes?.items) ? kindsRes.items.slice() : [];
  let kindsCursor = safeStr(kindsRes?.page?.nextCursor);
  for (let page = 0; page < 20 && kindsCursor; page++) {
    const nextRes = await withTimeout(
      caye.request("listKinds", { query: { limit: 200, cursor: kindsCursor } }),
      15_000,
      "listKinds(next page)"
    ).catch(() => null);
    const nextItems: any[] = Array.isArray(nextRes?.items) ? nextRes.items : [];
    for (const k of nextItems) allKinds.push(k);
    const nextCursor = safeStr(nextRes?.page?.nextCursor);
    if (!nextCursor || nextCursor === kindsCursor || nextItems.length === 0) break;
    kindsCursor = nextCursor;
  }
  const mangaKindIds: string[] = [];
  const childKindIds: Record<string, boolean> = {};

  for (const k of allKinds) {
    if (isMangaParentKind(k)) {
      mangaKindIds.push(k.id);
      if (Array.isArray(k.children)) {
        for (const ch of k.children) childKindIds[ch] = true;
      }
    }
  }
  if (mangaKindIds.length === 0) mangaKindIds.push("caye.manga:manga");

  // Extract Caye's built-in source ranking for manga kinds
  const sourceOrder: string[] = [];
  const seenOrder: Record<string, boolean> = {};
  const byKind: any[] = Array.isArray(prefsRes?.playbackSourcesByKind) ? prefsRes.playbackSourcesByKind : [];
  for (const kindId of mangaKindIds) {
    const entry = byKind.find((e) => e && e.kindId === kindId);
    if (entry && Array.isArray(entry.sources)) {
      for (const s of entry.sources) {
        if (s && s !== "stored" && s !== "stream" && !seenOrder[s]) {
          seenOrder[s] = true;
          sourceOrder.push(s);
        }
      }
    }
  }

  const orderPos: Record<string, number> = {};
  sourceOrder.forEach((id, idx) => {
    orderPos[id] = idx;
  });

  const allProviders: any[] = Array.isArray(providersRes?.items) ? providersRes.items : [];
  const installedSources: SourceInfo[] = [];
  for (const p of allProviders) {
    if (!isMangaSourceProvider(p, childKindIds)) continue;
    installedSources.push({
      id: p.id,
      name: safeStr(p.name) || p.id,
      orderIndex: orderPos[p.id] !== undefined ? orderPos[p.id] : 999,
    });
  }
  installedSources.sort((a, b) => a.orderIndex - b.orderIndex || a.name.localeCompare(b.name));

  return { mangaKindIds, installedSources, sourceOrder };
}

export async function listAllCollections(caye: API): Promise<CollectionInfo[]> {
  const out: CollectionInfo[] = [];
  let cursor = "";
  for (let page = 0; page < 10; page++) {
    const query: Record<string, string | number> = { limit: 200 };
    if (cursor) query.cursor = cursor;
    const res = await withTimeout(
      caye.request("listCollections", { query }),
      15_000,
      "listCollections"
    ).catch(() => null);
    const items: any[] = Array.isArray(res?.items) ? res.items : [];
    for (const c of items) {
      if (!c || !c.id) continue;
      const itemIds: string[] = Array.isArray(c.itemIds) ? c.itemIds : [];
      out.push({
        id: c.id,
        name: safeStr(c.name) || c.id,
        count: typeof c.itemCount === "number" ? c.itemCount : itemIds.length,
        isSmart: Boolean(c.query),
        itemIds,
      });
    }
    const next = safeStr(res?.page?.nextCursor);
    if (!next || next === cursor || items.length === 0) break;
    cursor = next;
  }
  return out;
}

function readItemFieldText(fields: unknown, fieldId: string): string {
  if (!Array.isArray(fields)) return "";
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f && f.field === fieldId && f.value?.kind === "text") {
      return safeStr(f.value.text);
    }
  }
  return "";
}

/**
 * Loads all top-level manga from both library and private scopes by joining:
 * - queryLibrary (preferred display title in user's titleLanguage, rating, releaseStatus, collections)
 * - listItems    (artworkId, releasedNumber, completedThrough, completedChildren)
 * - remainingCounts (accurate unread count; honors `unknown: true`!)
 */
export interface LibraryLoadStats {
  queryLibraryCalls: number;
  queryLibraryRows: number;
  queryLibraryErrors: number;
  listItemsCalls: number;
  listItemsRows: number;
  listItemsErrors: number;
  remainingCountsCalls: number;
  remainingCountsRows: number;
  remainingCountsUnknown: number;
  remainingCountsErrors: number;
}

export function createLibraryLoadStats(): LibraryLoadStats {
  return {
    queryLibraryCalls: 0,
    queryLibraryRows: 0,
    queryLibraryErrors: 0,
    listItemsCalls: 0,
    listItemsRows: 0,
    listItemsErrors: 0,
    remainingCountsCalls: 0,
    remainingCountsRows: 0,
    remainingCountsUnknown: 0,
    remainingCountsErrors: 0,
  };
}

export async function loadLibraryCandidates(
  caye: API,
  mangaKindIds: string[],
  scopes: Array<"library" | "private"> = ["library", "private"],
  stats?: LibraryLoadStats
): Promise<LibraryCandidate[]> {
  const byId: Record<string, LibraryCandidate> = {};
  let queryLibraryErrored = false;

  // 1. queryLibrary -> preferred title, artworkId, rating, releaseStatus, progress, collectionIds, lastPlayedAt
  for (const scope of scopes) {
    let cursor = "";
    for (let page = 0; page < 20; page++) {
      const body: Record<string, unknown> = {
        scope,
        kindIds: mangaKindIds,
        topLevel: true,
        fields: ["name", "kindId", "artworkId", "releaseStatus", "personal", "collectionIds"],
        sort: "rating",
        direction: "desc",
        limit: 500,
      };
      if (cursor) body.cursor = cursor;
      if (stats) stats.queryLibraryCalls++;
      const res = await withTimeout(
        caye.request("queryLibrary", { body }),
        25_000,
        `queryLibrary(${scope}${cursor ? ", next page" : ""})`
      ).catch((err) => {
        queryLibraryErrored = true;
        if (stats) stats.queryLibraryErrors++;
        void appendDebugLog(caye, {
          level: "warn",
          stage: "library",
          message: `queryLibrary(${scope}) failed: ${errorMessage(err) || "unknown error"}; falling back to listItems.`,
        }).catch(() => {});
        return null;
      });
      const rows: any[] = Array.isArray(res?.items) ? res.items : [];
      if (stats) stats.queryLibraryRows += rows.length;
      for (const r of rows) {
        if (!r || !r.id || byId[r.id]) continue;
        const p = r.personal || {};
        byId[r.id] = {
          id: r.id,
          title: safeStr(r.name) || r.id,
          artworkId: safeStr(r.artworkId),
          kindId: safeStr(r.kindId),
          releaseStatus: safeStr(r.releaseStatus).toLowerCase(),
          personalStatus: safeStr(p.status).toLowerCase() || "none",
          rating: safeNum(p.rating),
          lastPlayedAt: safeStr(p.lastPlayedAt),
          releasedNumber: safeNum(r.releasedNumber),
          completedThrough: safeNum(p.completedThrough),
          completedChildren: safeNum(p.completedChildren),
          unreadCount: null,
          collectionIds: Array.isArray(r.collectionIds) ? r.collectionIds : [],
        };
      }
      const next = safeStr(res?.nextCursor);
      if (!next || next === cursor || rows.length === 0) break;
      cursor = next;
    }
  }

  // 2. listItems fallback (only when queryLibrary actually errored) -> artworkId, releasedNumber, progress
  if (queryLibraryErrored) {
  for (const scope of scopes) {
    for (const kindId of mangaKindIds) {
      let cursor = "";
      for (let page = 0; page < 50; page++) {
        const query: Record<string, string | number | boolean> = {
          kindId,
          scope,
          topLevel: true,
          limit: 200,
        };
        if (cursor) query.cursor = cursor;
        if (stats) stats.listItemsCalls++;
        const res = await withTimeout(
          caye.request("listItems", { query }),
          25_000,
          `listItems(${kindId})`
        ).catch(() => {
          if (stats) stats.listItemsErrors++;
          return null;
        });
        const rows: any[] = Array.isArray(res?.items) ? res.items : [];
        if (stats) stats.listItemsRows += rows.length;
        for (const r of rows) {
          if (!r || !r.id) continue;
          const p = r.personal || {};
          if (!byId[r.id]) {
            const relFromField = readItemFieldText(r.fields, "caye.manga:status").toLowerCase();
            byId[r.id] = {
              id: r.id,
              title: readItemFieldText(r.fields, "caye.manga:english") || safeStr(r.name) || r.id,
              artworkId: safeStr(r.artworkId),
              kindId: safeStr(r.kindId),
              releaseStatus: relFromField,
              personalStatus: safeStr(p.status).toLowerCase() || "none",
              rating: safeNum(p.rating),
              lastPlayedAt: safeStr(p.lastPlayedAt),
              releasedNumber: safeNum(r.releasedNumber),
              completedThrough: safeNum(p.completedThrough),
              completedChildren: safeNum(p.completedChildren),
              unreadCount: null,
              collectionIds: [],
            };
          } else {
            const c = byId[r.id];
            if (!c.artworkId) c.artworkId = safeStr(r.artworkId);
            if (!c.releaseStatus) c.releaseStatus = readItemFieldText(r.fields, "caye.manga:status").toLowerCase();
            if (c.releasedNumber === null) c.releasedNumber = safeNum(r.releasedNumber);
            if (c.completedThrough === null) c.completedThrough = safeNum(p.completedThrough);
            if (c.completedChildren === null) c.completedChildren = safeNum(p.completedChildren);
            if (c.rating === null) c.rating = safeNum(p.rating);
            if (!c.personalStatus || c.personalStatus === "none") {
              c.personalStatus = safeStr(p.status).toLowerCase() || "none";
            }
          }
        }
        const next = safeStr(res?.page?.nextCursor);
        if (!next || next === cursor || rows.length === 0) break;
        cursor = next;
      }
    }
  }
  }

  const items = Object.keys(byId).map((id) => byId[id]);

  // 3. remainingCounts (batched 200/call; unknown: true stays null!)
  for (let start = 0; start < items.length; start += 200) {
    const chunk = items.slice(start, start + 200);
    if (stats) stats.remainingCountsCalls++;
    const res = await withTimeout(
      caye.request("remainingCounts", { body: { itemIds: chunk.map((it) => it.id) } }),
      25_000,
      "remainingCounts"
    ).catch(() => {
      if (stats) stats.remainingCountsErrors++;
      return null;
    });
    const counts: any[] = Array.isArray(res?.items) ? res.items : [];
    if (stats) stats.remainingCountsRows += counts.length;
    const map: Record<string, number> = {};
    for (const row of counts) {
      if (!row || !row.itemId) continue;
      if (row.unknown === true) {
        if (stats) stats.remainingCountsUnknown++;
        continue;
      }
      if (typeof row.count === "number" && isFinite(row.count)) {
        map[row.itemId] = row.count;
      }
    }
    for (const it of chunk) {
      if (map[it.id] !== undefined) it.unreadCount = map[it.id];
    }
  }

  return items;
}

export async function loadSingleCandidate(caye: API, itemId: string): Promise<LibraryCandidate | null> {
  const r = await withTimeout(
    caye.request("getItem", { path: { itemId } }),
    15_000,
    "getItem"
  ).catch(() => null);
  if (!r || !r.id) return null;
  const p = r.personal || {};
  const prefs = await withTimeout(caye.request("getPreferences"), 15_000, "getPreferences").catch(() => null);
  const titleLang = safeStr(prefs?.titleLanguage).toLowerCase() || "english";
  const prefTitle =
    titleLang === "english"
      ? readItemFieldText(r.fields, "caye.manga:english")
      : titleLang === "native"
        ? readItemFieldText(r.fields, "caye.manga:native")
        : readItemFieldText(r.fields, "caye.manga:romaji");

  const remRes = await withTimeout(
    caye.request("remainingCounts", { body: { itemIds: [itemId] } }),
    15_000,
    "remainingCounts"
  ).catch(() => null);
  let unreadCount: number | null = null;
  const remRow = Array.isArray(remRes?.items) ? remRes.items[0] : null;
  if (remRow && remRow.unknown !== true && typeof remRow.count === "number") {
    unreadCount = remRow.count;
  }

  return {
    id: r.id,
    title: prefTitle || readItemFieldText(r.fields, "caye.manga:english") || safeStr(r.name) || r.id,
    artworkId: safeStr(r.artworkId),
    kindId: safeStr(r.kindId),
    releaseStatus: readItemFieldText(r.fields, "caye.manga:status").toLowerCase(),
    personalStatus: safeStr(p.status).toLowerCase() || "none",
    rating: safeNum(p.rating),
    lastPlayedAt: safeStr(p.lastPlayedAt),
    releasedNumber: safeNum(r.releasedNumber),
    completedThrough: safeNum(p.completedThrough),
    completedChildren: safeNum(p.completedChildren),
    unreadCount,
    collectionIds: [],
  };
}

export interface TitleSourceEntry {
  source: string;
  name: string;
  state: string;
  matchId: string;
  isDefault: boolean;
  savedLanguage: string;
  savedScanlator: string;
}

export interface SkippedTitleSourceEntry {
  source: string;
  name: string;
  state: string;
  reason: string;
}

export async function listMatchedOnlineSources(
  caye: API,
  itemId: string
): Promise<{
  defaultSourceId: string;
  recorded: boolean;
  matched: TitleSourceEntry[];
  unmatched: SkippedTitleSourceEntry[];
}> {
  const res = await withTimeout(
    caye.request("listTitleSources", { path: { itemId } }),
    15_000,
    "listTitleSources"
  );
  const current = safeStr(res?.current);
  const recorded = Boolean(res?.recorded);
  const topFilters = res?.filters || {};
  const entries: any[] = Array.isArray(res?.entries) ? res.entries : [];
  const matched: TitleSourceEntry[] = [];
  const unmatched: SkippedTitleSourceEntry[] = [];

  for (const e of entries) {
    if (!e || !e.source || e.source === "stored" || e.source === "stream") continue;
    const matchId = safeStr(e.match?.id);
    if (!matchId || e.state !== "available") {
      const state = safeStr(e.state) || "unknown";
      unmatched.push({
        source: safeStr(e.source),
        name: safeStr(e.name) || safeStr(e.source),
        state,
        reason: !matchId ? "unmatched" : `state:${state}`,
      });
      continue;
    }
    const filters = e.filters || topFilters || {};
    matched.push({
      source: e.source,
      name: safeStr(e.name) || e.source,
      state: e.state,
      matchId,
      isDefault: e.source === current,
      savedLanguage: safeStr(filters.language).toLowerCase(),
      savedScanlator: safeStr(filters.scanlator),
    });
  }

  return { defaultSourceId: current, recorded, matched, unmatched };
}

export interface InstallmentRow {
  key: string;
  itemId: string;
  number: number | null;
  name: string;
  language: string;
  scanlator: string;
}

export async function fetchSourceInstallments(
  caye: API,
  itemId: string,
  sourceId: string
): Promise<{
  items: InstallmentRow[];
  savedLanguage: string;
  savedScanlator: string;
}> {
  const res = await withTimeout(
    caye.request("listSourceInstallments", {
      path: { itemId, source: sourceId },
    }),
    30_000,
    `listSourceInstallments(${sourceId})`
  );
  const filters = res?.filters || {};
  const rawItems: any[] = Array.isArray(res?.items) ? res.items : [];
  const items: InstallmentRow[] = rawItems.map((r) => ({
    key: safeStr(r.key),
    itemId: safeStr(r.itemId),
    number: typeof r.number === "number" && isFinite(r.number) ? r.number : null,
    name: safeStr(r.name),
    language: safeStr(r.language).toLowerCase(),
    scanlator: safeStr(r.scanlator),
  }));
  return {
    items,
    savedLanguage: safeStr(filters.language).toLowerCase(),
    savedScanlator: safeStr(filters.scanlator),
  };
}

export function parseRateLimit(err: unknown): {
  limited: boolean;
  local: boolean;
  retryAfterSec: number;
  reason: string;
} {
  const code = errorCode(err);
  const msg = errorMessage(err);
  const low = msg.toLowerCase();
  const status = safeNum((err as any)?.status);

  // Upstream provider rate limit (HTTP 429 / ProviderError "rate-limited").
  // Never match a bare "429" anywhere: UUIDs and chapter numbers contain that sequence.
  const upstreamLimited =
    code === "rate-limited" ||
    status === 429 ||
    low.indexOf("too many requests") !== -1 ||
    low.indexOf("rate-limited") !== -1 ||
    /(?:http|status|code|error)\D{0,10}\b429\b/i.test(msg);

  if (upstreamLimited) {
    let secs = safeNum((err as any)?.retryAfter ?? (err as any)?.retry_after);
    if (secs === null || secs <= 0) {
      const m = msg.match(/retry[_ -]?after["']?\s*[:=]\s*(\d+)/i);
      if (m && m[1]) secs = safeNum(m[1]);
    }
    const retryAfterSec =
      secs !== null && secs > 0 ? Math.max(10, Math.min(3600, Math.round(secs))) : DEFAULT_COOLDOWN_SECONDS;
    return {
      limited: true,
      local: false,
      retryAfterSec,
      reason: msg.slice(0, 120) || "rate-limited",
    };
  }

  // Caye host-slot saturation ("rate_limited" with an underscore) is not an upstream 429.
  if (code === "rate_limited") {
    return {
      limited: false,
      local: true,
      retryAfterSec: 2,
      reason: msg.slice(0, 120) || "host-slot rate limited",
    };
  }

  return { limited: false, local: false, retryAfterSec: 0, reason: "" };
}
