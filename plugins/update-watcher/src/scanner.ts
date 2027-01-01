import type { API, Context } from "./caye-types";
import {
  CHANNEL_STATUS,
  MAX_GLOBAL_IN_FLIGHT,
  MAX_INLINE_WAIT_MS,
  MAX_NOTICES_PER_HOUR,
  SOFT_DEADLINE_BUFFER_MS,
} from "./constants";
import {
  createLibraryLoadStats,
  discoverMangaMeta,
  fetchSourceInstallments,
  listAllCollections,
  listMatchedOnlineSources,
  loadLibraryCandidates,
  loadSingleCandidate,
  parseRateLimit,
  type InstallmentRow,
  type TitleSourceEntry,
} from "./caye-api";
import { localDayKey } from "./datetime";
import {
  commitItemSnapshot,
  countNoticesSentLastHour,
  getItemOverride,
  getItemState,
  loadAllItemStates,
  loadAllOverrides,
  loadCooldowns,
  loadSeenChapters,
  loadSettings,
  loadSourceBaselines,
  loadState,
  pruneOldUpdateLogs,
  recordNoticeSent,
  recordUpdateLog,
  saveCooldown,
  saveState,
  upsertItemState,
  type ItemStateRow,
  type PendingNoticeRow,
} from "./db";
import { createLogger } from "./logger";
import { formatChapterRanges } from "./ranges";
import type {
  ChapterEntry,
  GlobalSettings,
  ItemOverride,
  LibraryCandidate,
  ScanSummary,
  SourceCooldown,
} from "./types";
import { encodeValue, errorCode, errorMessage, isCancelledError, normKey, roundChap } from "./value";
import { flushNotifications } from "./notifications";

interface SourceJob {
  item: LibraryCandidate;
  source: TitleSourceEntry;
  override: ItemOverride | null;
  localRetries?: number;
}

interface StagedSeen {
  chapterId: string;
  num: number | null;
  name: string;
  sources: string[];
  firstSeenAt: number;
  isBaseline: boolean;
}

interface ItemCheckAccumulator {
  item: LibraryCandidate;
  override: ItemOverride | null;
  expectedSources: number;
  completedSources: number;
  succeededSources: number;
  failedSources: number;
  finalized: boolean;
  readFloor: number | null;
  persistedSeenMap: Record<string, { chapterId: string; num: number | null; name: string; sources: string[]; firstSeenAt: number }>;
  sourceBaselines: Record<string, boolean>;
  loadPromise: Promise<void> | null;
  pendingExistingSeen: Record<string, StagedSeen>;
  pendingBaselineById: Record<string, StagedSeen>;
  pendingUpdateById: Record<string, StagedSeen>;
  pendingBaselinedSourceIds: Record<string, boolean>;
  newChaptersById: Record<string, ChapterEntry>;
  sourcesWithNew: Record<string, boolean>;
  highestNum: number | null;
}

function mergeSources(a: string[], name: string): string[] {
  if (!name) return a;
  if (a.indexOf(name) !== -1) return a;
  return a.concat([name]);
}

function mergeSourceLists(a: string[], b: string[]): string[] {
  let out = a;
  for (let i = 0; i < b.length; i++) out = mergeSources(out, b[i]);
  return out;
}

function stageSeen(
  map: Record<string, StagedSeen>,
  chapterId: string,
  num: number | null,
  name: string,
  sourceName: string,
  firstSeenAt: number,
  isBaseline: boolean
): StagedSeen {
  const prev = map[chapterId];
  if (prev) {
    prev.sources = mergeSources(prev.sources, sourceName);
    if (!isBaseline) prev.isBaseline = false;
    if (prev.num === null && num !== null) prev.num = num;
    if (!prev.name && name) prev.name = name;
    return prev;
  }
  const rec: StagedSeen = {
    chapterId,
    num,
    name,
    sources: sourceName ? [sourceName] : [],
    firstSeenAt,
    isBaseline,
  };
  map[chapterId] = rec;
  return rec;
}

function languageMatches(rowLang: string, wantedLang: string): boolean {
  if (!wantedLang) return true; // Any language
  if (!rowLang) return true; // Keep sources like Atsumaru / WeebCentral that omit language tags
  const r = rowLang.toLowerCase().replace(/_/g, "-");
  const w = wantedLang.toLowerCase().replace(/_/g, "-");
  return r === w || r.indexOf(w + "-") === 0 || w.indexOf(r + "-") === 0;
}

function scanlatorMatches(rowScan: string, wantedScan: string): boolean {
  if (!wantedScan) return true;
  if (!rowScan) return false;
  return rowScan.toLowerCase() === wantedScan.toLowerCase();
}

function isDecimalChapter(n: number | null): boolean {
  return n !== null && Math.floor(n) !== n;
}

export function filterInstallments(
  rows: InstallmentRow[],
  effectiveLang: string,
  effectiveScanlator: string
): InstallmentRow[] {
  // Language/scanlator filtering only. Decimal chapters are kept here so they are always
  // recorded in seen_chapters; decimalsMode only suppresses alerting/logging for them.
  const out: InstallmentRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!languageMatches(r.language, effectiveLang)) continue;
    if (!scanlatorMatches(r.scanlator, effectiveScanlator)) continue;
    out.push(r);
  }
  return out;
}

function chapterKeyFor(row: InstallmentRow): { chapterId: string; num: number | null; name: string } {
  if (row.number !== null && isFinite(row.number)) {
    const num = roundChap(row.number);
    return { chapterId: "n:" + String(num), num, name: row.name || `Chapter ${num}` };
  }
  const nm = normKey(row.name || row.key);
  return { chapterId: "k:" + nm.slice(0, 120), num: null, name: row.name || "Extra" };
}

function sortBySourceOrder(names: string[], rankByLowerName: Record<string, number>): string[] {
  return names.slice().sort((a, b) => {
    const ra = rankByLowerName[String(a || "").toLowerCase()];
    const rb = rankByLowerName[String(b || "").toLowerCase()];
    const ka = ra === undefined ? Number.MAX_SAFE_INTEGER : ra;
    const kb = rb === undefined ? Number.MAX_SAFE_INTEGER : rb;
    if (ka !== kb) return ka - kb;
    return String(a || "").localeCompare(String(b || ""));
  });
}

function sortCandidates(items: LibraryCandidate[], order: GlobalSettings["checkOrder"]): LibraryCandidate[] {
  const copy = items.slice();
  if (order === "name") {
    copy.sort((a, b) => a.title.localeCompare(b.title));
  } else if (order === "recent") {
    copy.sort((a, b) => (b.lastPlayedAt || "").localeCompare(a.lastPlayedAt || "") || a.title.localeCompare(b.title));
  } else {
    // Highest rated first (default), unrated last
    copy.sort((a, b) => {
      const ra = a.rating !== null ? a.rating : -1;
      const rb = b.rating !== null ? b.rating : -1;
      if (rb !== ra) return rb - ra;
      return a.title.localeCompare(b.title);
    });
  }
  return copy;
}

function getSkipReason(
  item: LibraryCandidate,
  settings: GlobalSettings,
  override: ItemOverride | null,
  lastCheckedAt: number,
  now: number,
  ignoreInterval: boolean,
  ignoreSkipRules: boolean
): string {
  if (override && override.disabled && !ignoreSkipRules) return "disabled";

  if (!ignoreInterval) {
    const effHours = override && override.intervalHours !== null ? override.intervalHours : settings.intervalHours;
    if (effHours <= 0) return "interval";
    const dueMs = effHours * 3_600_000 - 120_000; // 2m jitter tolerance
    if (lastCheckedAt > 0 && now - lastCheckedAt < dueMs) return "interval";
  }

  if (ignoreSkipRules) return "";

  // Collection filter
  if (settings.collectionFilterMode !== "all" && settings.collectionIds.length > 0) {
    const match = item.collectionIds.some((cid) => settings.collectionIds.indexOf(cid) !== -1);
    if (settings.collectionFilterMode === "include" && !match) return "collection";
    if (settings.collectionFilterMode === "exclude" && match) return "collection";
  }

  // Personal status filter (no hiatus skip — deliberately excluded per spec)
  if (settings.statuses.indexOf(item.personalStatus as GlobalSettings["statuses"][number]) === -1) {
    return "status";
  }

  // Publication status skip rules (hiatus / paused intentionally NOT skipped)
  if (settings.skipFinishedOrCancelled && (item.releaseStatus === "finished" || item.releaseStatus === "cancelled")) {
    return "finished/cancelled";
  }
  if (settings.skipUpcoming && item.releaseStatus === "upcoming") {
    return "upcoming";
  }

  // Unread skip rule (per-item override takes precedence; unknown null is NEVER skipped!)
  const skipUnread =
    override && override.unreadMode !== null ? override.unreadMode === "skip" : settings.skipUnread;
  if (skipUnread && item.unreadCount !== null && item.unreadCount > 0) {
    return "unread";
  }

  return "";
}

function selectSourcesToCheck(
  matched: TitleSourceEntry[],
  settings: GlobalSettings,
  override: ItemOverride | null,
  installedIds: Record<string, boolean>
): TitleSourceEntry[] {
  const hasOverrideSources = Boolean(override && override.sources !== null);
  const allowedList = hasOverrideSources ? override!.sources! : settings.enabledSourceIds;
  // When not checking all sources, an empty list means "default source only".
  const checkAll = hasOverrideSources ? false : settings.allSources;
  const allowedMap: Record<string, boolean> = {};
  for (const id of allowedList) allowedMap[id] = true;

  const out: TitleSourceEntry[] = [];
  for (const s of matched) {
    if (!installedIds[s.source]) continue;
    // Always include the manga's default/active source even if all others are unchecked
    if (s.isDefault || checkAll || allowedMap[s.source]) {
      out.push(s);
    }
  }
  return out;
}

function formatIdSample(ids: string[], max = 12): string {
  if (ids.length === 0) return "";
  const head = ids.slice(0, max).join(", ");
  return ids.length > max ? ` [${head}, ... +${ids.length - max} more]` : ` [${head}]`;
}

async function publishStatus(caye: API, payload: Record<string, unknown>): Promise<void> {
  await caye.channel
    .publish({ channel: CHANNEL_STATUS, message: encodeValue(payload) })
    .catch(() => {});
}

export async function runScan(
  caye: API,
  context: Context,
  opts: { isScheduled: boolean; singleItemId?: string; testReadFloor?: number; rawTrigger?: string }
): Promise<ScanSummary> {
  const now = Date.now();
  const settings = await loadSettings(caye);
  const log = createLogger(caye, Boolean(settings.debugLogging));
  const state = await loadState(caye);
  const isBaseline = !state.baselineCompleted && !opts.singleItemId;
  const hasTestReadFloor =
    Boolean(opts.singleItemId) &&
    typeof opts.testReadFloor === "number" &&
    isFinite(opts.testReadFloor);

  await log.milestone(
    "init",
    `Scan started: mode=${isBaseline ? "baseline" : "update"}, trigger=${
      opts.singleItemId ? `single-item(${opts.singleItemId})` : opts.isScheduled ? "scheduled" : "manual"
    }, rawTrigger="${opts.rawTrigger || ""}", background=${Boolean(context.background)}, debugLogging=${Boolean(settings.debugLogging)}, allSources=${Boolean(settings.allSources)}, intervalHours=${settings.intervalHours}`
  );
  if (hasTestReadFloor) {
    await log.info(
      "test",
      `Using testReadFloor=${opts.testReadFloor} for single-item re-detect (Caye read progress is NOT modified)`,
      { itemId: opts.singleItemId }
    );
  }

  // Prune old Updates history per retention setting
  if (!opts.singleItemId) {
    await pruneOldUpdateLogs(caye, settings.historyRetentionDays);
  }

  // Scheduled trigger checks whether global manual-only is set without per-item overrides
  if (opts.isScheduled && settings.intervalHours <= 0) {
    const allOv = await loadAllOverrides(caye);
    const hasCustomInterval = Object.keys(allOv).some((id) => !allOv[id].disabled && allOv[id].intervalHours !== null);
    if (!hasCustomInterval) {
      await log.info("init", "Scheduled run skipped: manual-only schedule with no per-item interval overrides");
      await flushNotifications(caye, settings, [], null, Boolean(context.actorId), log);
      return {
        startedAt: now,
        finishedAt: Date.now(),
        status: "skipped_interval",
        isBaseline: false,
        totalLibrary: 0,
        eligibleCount: 0,
        checkedItems: 0,
        checkedSources: 0,
        skippedCount: 0,
        updatedItems: 0,
        newChaptersTotal: 0,
        failedChecks: 0,
        rateLimitedSources: [],
        noticesSent: 0,
        message: "Manual-only schedule; skipped.",
      };
    }
  }

  const parsedDeadline = context.deadline ? Date.parse(context.deadline) : 0;
  const softDeadline =
    parsedDeadline > now + 20_000
      ? parsedDeadline - Math.min(SOFT_DEADLINE_BUFFER_MS, Math.round((parsedDeadline - now) * 0.15))
      : now + 9 * 60_000;

  const libraryStart = Date.now();
  const libraryStats = createLibraryLoadStats();
  const { mangaKindIds, installedSources } = await discoverMangaMeta(caye);
  const installedIds: Record<string, boolean> = {};
  const sourceRankByLowerName: Record<string, number> = {};
  for (let i = 0; i < installedSources.length; i++) {
    const s = installedSources[i];
    installedIds[s.id] = true;
    const key = String(s.name || "").toLowerCase();
    if (key && sourceRankByLowerName[key] === undefined) sourceRankByLowerName[key] = i;
  }

  let allItems: LibraryCandidate[] = [];
  let collectionCount = 0;
  if (opts.singleItemId) {
    const single = await loadSingleCandidate(caye, opts.singleItemId);
    if (single) allItems = [single];
    await log.info(
      "library",
      `Single item load in ${Date.now() - libraryStart}ms: itemId=${opts.singleItemId}, found=${allItems.length}, kinds=${mangaKindIds.length}, installedSources=${installedSources.length}`
    );
  } else {
    allItems = await loadLibraryCandidates(caye, mangaKindIds, ["library", "private"], libraryStats);
    // Merge smart/manual collections only when needed
    if (settings.collectionFilterMode !== "all" && settings.collectionIds.length > 0) {
      const cols = await listAllCollections(caye);
      collectionCount = cols.length;
      const byCol: Record<string, string[]> = {};
      for (const c of cols) {
        for (const iid of c.itemIds) {
          if (!byCol[iid]) byCol[iid] = [];
          byCol[iid].push(c.id);
        }
      }
      for (const it of allItems) {
        if (it.collectionIds.length === 0 && byCol[it.id]) it.collectionIds = byCol[it.id];
      }
    }
    await log.info(
      "library",
      `Library loaded in ${Date.now() - libraryStart}ms: candidates=${allItems.length}, kinds=${mangaKindIds.length}, installedSources=${installedSources.length}, collections=${collectionCount}; queryLibrary(calls=${libraryStats.queryLibraryCalls}, rows=${libraryStats.queryLibraryRows}, errors=${libraryStats.queryLibraryErrors}), listItems(calls=${libraryStats.listItemsCalls}, rows=${libraryStats.listItemsRows}, errors=${libraryStats.listItemsErrors}), remainingCounts(calls=${libraryStats.remainingCountsCalls}, rows=${libraryStats.remainingCountsRows}, unknown=${libraryStats.remainingCountsUnknown}, errors=${libraryStats.remainingCountsErrors})`
    );
  }

  const overrides = opts.singleItemId
    ? await (async () => {
        const one = await getItemOverride(caye, opts.singleItemId!);
        return one ? { [opts.singleItemId!]: one } : {};
      })()
    : await loadAllOverrides(caye);

  let prevStates: Record<string, ItemStateRow>;
  if (opts.singleItemId) {
    const one = await getItemState(caye, opts.singleItemId);
    prevStates = {};
    if (one) prevStates[opts.singleItemId] = one;
  } else {
    prevStates = await loadAllItemStates(caye);
  }
  const eligibleRaw: LibraryCandidate[] = [];
  let skippedCount = 0;
  const skipReasons: Record<string, number> = {
    disabled: 0,
    interval: 0,
    collection: 0,
    status: 0,
    "finished/cancelled": 0,
    upcoming: 0,
    unread: 0,
  };

  for (const item of allItems) {
    const ov = overrides[item.id] || null;
    const prev = prevStates[item.id];
    const reason = getSkipReason(
      item,
      settings,
      ov,
      prev ? prev.lastCheckedAt : 0,
      now,
      Boolean(opts.singleItemId) || !opts.isScheduled,
      Boolean(opts.singleItemId)
    );
    if (!reason) {
      eligibleRaw.push(item);
    } else {
      skippedCount++;
      skipReasons[reason] = (skipReasons[reason] || 0) + 1;
    }
  }

  const eligible = sortCandidates(eligibleRaw, settings.checkOrder);
  await log.info(
    "init",
    `Eligibility: eligible=${eligible.length}, skipped=${skippedCount}, totalLibrary=${allItems.length}; skipReasonCounts: disabled=${skipReasons.disabled}, interval=${skipReasons.interval}, collection=${skipReasons.collection}, status=${skipReasons.status}, finished/cancelled=${skipReasons["finished/cancelled"]}, upcoming=${skipReasons.upcoming}, unread=${skipReasons.unread}`
  );

  if (eligible.length === 0) {
    const noticesSent = await flushNotifications(caye, settings, [], null, Boolean(context.actorId), log);
    const finishedAt = Date.now();
    const message = opts.singleItemId ? "Manga not found." : "No manga due for checking right now.";
    await log.milestone(
      "init",
      `Scan finished early: status=${opts.isScheduled ? "skipped_interval" : "completed"}, eligible=0, skipped=${skippedCount}, durationMs=${finishedAt - now}, message="${message}"`
    );
    return {
      startedAt: now,
      finishedAt,
      status: opts.isScheduled ? "skipped_interval" : "completed",
      isBaseline,
      totalLibrary: allItems.length,
      eligibleCount: 0,
      checkedItems: 0,
      checkedSources: 0,
      skippedCount,
      updatedItems: 0,
      newChaptersTotal: 0,
      failedChecks: 0,
      rateLimitedSources: [],
      noticesSent,
      message,
    };
  }

  await log.milestone(
    "init",
    `Checking ${eligible.length} eligible manga (mode=${isBaseline ? "baseline" : "update"}, skipped=${skippedCount})`
  );

  await publishStatus(caye, {
    event: "start",
    total: eligible.length,
    done: 0,
    message: isBaseline ? `Baseline scan: 0/${eligible.length}` : `Checking 0/${eligible.length}`,
  });
  await caye.task.progress({
    progress: 0.02,
    message: isBaseline
      ? `Baseline scan (0/${eligible.length})`
      : `Checked 0/${eligible.length}`,
  });

  // Load cooldowns & build per-source queues for all matched sources
  const cooldowns = await loadCooldowns(caye);
  const queuesBySource: Record<string, { id: string; name: string; jobs: SourceJob[]; active: number; nextAt: number }> = {};
  const queueIds: string[] = [];
  const accumulators: Record<string, ItemCheckAccumulator> = {};

  let checkedItems = 0;
  let succeededItems = 0;
  let checkedSources = 0;
  let failedChecks = 0;
  let updatedItems = 0;
  let newChaptersTotal = 0;
  let notifiedItemsCount = 0;
  let notifiedChaptersTotal = 0;
  let status: ScanSummary["status"] = "completed";
  const rateLimitedNames: Record<string, boolean> = {};
  const newPendingNotices: PendingNoticeRow[] = [];
  const dayKey = localDayKey(Date.now());
  let totalInlineWaitMs = 0;

  // ── Prologue: read matched sources in parallel batches of 2 (was serial and froze at 2%) ──
  let prologueDone = 0;
  let lastPrologueReportAt = 0;
  let prologueChain: Promise<void> = Promise.resolve();

  const prologueStartMsg = isBaseline
    ? `Baseline sources 0/${eligible.length}`
    : `Reading sources 0/${eligible.length}`;
  await caye.task.progress({ progress: 0.05, message: prologueStartMsg });
  await publishStatus(caye, {
    event: "progress",
    done: 0,
    total: eligible.length,
    message: prologueStartMsg,
  });

  function reportPrologueProgress(title: string, force: boolean): Promise<void> {
    const t = Date.now();
    if (!force && t - lastPrologueReportAt < 1500) return Promise.resolve();
    lastPrologueReportAt = t;
    const doneSnapshot = prologueDone;
    const frac = 0.05 + 0.25 * (doneSnapshot / Math.max(1, eligible.length));
    const msg = isBaseline
      ? `Baseline sources ${doneSnapshot}/${eligible.length} — ${title}`
      : `Reading sources ${doneSnapshot}/${eligible.length} — ${title}`;
    prologueChain = prologueChain
      .then(async () => {
        await caye.task.progress({ progress: Math.min(0.3, frac), message: msg });
        await publishStatus(caye, {
          event: "progress",
          done: doneSnapshot,
          total: eligible.length,
          message: msg,
        });
      })
      .catch(() => {});
    return prologueChain;
  }

  async function prepareEligibleItem(item: LibraryCandidate): Promise<void> {
    const ov = overrides[item.id] || null;
    const prev = prevStates[item.id];
    const prevLastCheckedAt = prev?.lastCheckedAt || 0;
    const prevBaseNum = prev?.lastBaselineNum ?? null;
    const prevHighest = prev?.highestSeenNum ?? null;
    const baseState = {
      itemId: item.id,
      title: item.title,
      artworkId: item.artworkId,
      rating: item.rating,
      personalStatus: item.personalStatus,
    };

    try {
      await upsertItemState(caye, {
        ...baseState,
        scanStatus: "queued",
        lastCheckedAt: prevLastCheckedAt,
        lastBaselineNum: prevBaseNum,
        highestSeenNum: prevHighest,
        lastError: "",
      });

      const srcStart = Date.now();
      let ts: Awaited<ReturnType<typeof listMatchedOnlineSources>>;
      try {
        ts = await listMatchedOnlineSources(caye, item.id);
      } catch (err) {
        failedChecks++;
        const em = errorMessage(err);
        const code = errorCode(err);
        await log.error(
          "sources",
          `Source lookup failed for "${item.title}": code=${code || "none"} message="${em}"`,
          { itemId: item.id, durationMs: Date.now() - srcStart }
        );
        await upsertItemState(caye, {
          ...baseState,
          scanStatus: "failed",
          lastCheckedAt: prevLastCheckedAt, // keep unchanged on failure so next pass retries
          lastBaselineNum: prevBaseNum,
          highestSeenNum: prevHighest,
          lastError: `Source lookup failed: ${em}`.slice(0, 300),
        });
        return;
      }

      const chosen = selectSourcesToCheck(ts.matched, settings, ov, installedIds);

      const hasOverrideSources = Boolean(ov && ov.sources !== null);
      const checkAll = hasOverrideSources ? false : settings.allSources;
      const allowedList = hasOverrideSources ? ov!.sources! : settings.enabledSourceIds;
      const allowedMap: Record<string, boolean> = {};
      for (const id of allowedList) allowedMap[id] = true;
      const skippedMatched: string[] = [];
      for (let i = 0; i < ts.matched.length; i++) {
        const s = ts.matched[i];
        if (chosen.indexOf(s) !== -1) continue;
        let why = "not selected";
        if (!installedIds[s.source]) why = "disabled/not installed";
        else if (!s.isDefault && !checkAll && !allowedMap[s.source]) why = "disabled by source settings";
        skippedMatched.push(`${s.name} (${why})`);
      }
      const unmatched = (ts.unmatched || []).map((u) => `${u.name || u.source} (${u.reason})`);
      const selectedNames =
        chosen.length > 0
          ? chosen.map((s) => `${s.name}${s.isDefault ? " (default)" : ""}`).join(", ")
          : "none";
      await log.info(
        "sources",
        `"${item.title}": selected=${chosen.length}/${ts.matched.length} [${selectedNames}]; skippedMatched=[${
          skippedMatched.join(", ") || "none"
        }]; unmatched=[${unmatched.join(", ") || "none"}]${ts.recorded ? "" : " (no recorded source)"}`,
        { itemId: item.id, durationMs: Date.now() - srcStart }
      );

      if (chosen.length === 0) {
        skippedCount++;
        await upsertItemState(caye, {
          ...baseState,
          scanStatus: "skipped",
          lastCheckedAt: now,
          lastBaselineNum: item.completedThrough !== null ? item.completedThrough : prevBaseNum,
          highestSeenNum: prevHighest,
          lastError: "No matched enabled sources",
        });
        return;
      }

      const prevBase = prevStates[item.id]?.lastBaselineNum ?? null;
      const readFloor = hasTestReadFloor
        ? (opts.testReadFloor as number)
        : item.completedThrough !== null
          ? item.completedThrough
          : prevBase;

      accumulators[item.id] = {
        item,
        override: ov,
        expectedSources: chosen.length,
        completedSources: 0,
        succeededSources: 0,
        failedSources: 0,
        finalized: false,
        readFloor,
        // Loaded lazily on the item's first source job (shared across parallel jobs).
        persistedSeenMap: {},
        sourceBaselines: {},
        loadPromise: null,
        pendingExistingSeen: {},
        pendingBaselineById: {},
        pendingUpdateById: {},
        pendingBaselinedSourceIds: {},
        newChaptersById: {},
        sourcesWithNew: {},
        highestNum: prevStates[item.id]?.highestSeenNum ?? null,
      };

      for (const s of chosen) {
        if (!queuesBySource[s.source]) {
          queuesBySource[s.source] = { id: s.source, name: s.name, jobs: [], active: 0, nextAt: 0 };
          queueIds.push(s.source);
        }
        queuesBySource[s.source].jobs.push({ item, source: s, override: ov });
      }
    } catch (err) {
      failedChecks++;
      const em = errorMessage(err);
      const code = errorCode(err);
      await log.error(
        "sources",
        `Failed preparing "${item.title}" for source check: code=${code || "none"} message="${em}"`,
        { itemId: item.id }
      );
      try {
        await upsertItemState(caye, {
          ...baseState,
          scanStatus: "failed",
          lastCheckedAt: prevLastCheckedAt,
          lastBaselineNum: prevBaseNum,
          highestSeenNum: prevHighest,
          lastError: `Preparation failed: ${em}`.slice(0, 300),
        });
      } catch (dbErr) {
        await log.error(
          "db",
          `Failed to mark "${item.title}" as failed: code=${errorCode(dbErr) || "none"} message="${errorMessage(dbErr)}"`,
          { itemId: item.id }
        );
      }
    } finally {
      prologueDone++;
      await reportPrologueProgress(item.title, prologueDone === eligible.length);
    }
  }

  for (let start = 0; start < eligible.length; start += 2) {
    const batch = eligible.slice(start, start + 2);
    await Promise.all(batch.map((item) => prepareEligibleItem(item)));
  }
  await prologueChain;

  const totalToCheck = Object.keys(accumulators).length;
  const totalSourceJobs = Object.keys(accumulators).reduce(
    (sum, id) => sum + accumulators[id].expectedSources,
    0
  );
  let finishedSourceJobs = 0;
  let lastReportedProgress = 0.3;
  let lastProgressAt = 0;
  let lastSourceProgressAt = 0;

  async function emitProgress(frac: number, message: string): Promise<void> {
    const clamped = Math.max(lastReportedProgress, Math.min(0.97, frac));
    lastReportedProgress = clamped;
    await caye.task.progress({ progress: clamped, message });
    await publishStatus(caye, {
      event: "progress",
      done: checkedItems,
      total: totalToCheck,
      sourcesDone: finishedSourceJobs,
      sourcesTotal: totalSourceJobs,
      updatedItems,
      newChaptersTotal,
      message,
    });
  }

  await log.info(
    "init",
    `Source prologue complete: ${totalToCheck} manga queued, ${totalSourceJobs} source job(s) across ${queueIds.length} source(s), failedDuringPrologue=${failedChecks}, skippedTotal=${skippedCount}, durationMs=${Date.now() - now}`
  );

  async function finalizeItem(acc: ItemCheckAccumulator, isPartialItem = false): Promise<void> {
    if (acc.finalized) return;
    acc.finalized = true;
    const finalizeStart = Date.now();
    const dirtyList: StagedSeen[] = [];
    const dirtyById: Record<string, StagedSeen> = {};
    const addDirty = (map: Record<string, StagedSeen>, isUpdate: boolean): void => {
      const keys = Object.keys(map);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const src = map[k];
        const prev = dirtyById[k];
        if (prev) {
          prev.sources = mergeSourceLists(prev.sources, src.sources);
          if (!src.isBaseline || isUpdate) prev.isBaseline = false;
        } else {
          dirtyById[k] = {
            chapterId: src.chapterId,
            num: src.num,
            name: src.name,
            sources: src.sources.slice(),
            firstSeenAt: src.firstSeenAt,
            isBaseline: isUpdate ? false : src.isBaseline,
          };
          dirtyList.push(dirtyById[k]);
        }
      }
    };
    addDirty(acc.pendingExistingSeen, false);
    addDirty(acc.pendingBaselineById, false);
    addDirty(acc.pendingUpdateById, true);

    const newChapList = Object.keys(acc.newChaptersById).map((k) => {
      const ch = acc.newChaptersById[k];
      return {
        ...ch,
        sources: sortBySourceOrder(ch.sources || [], sourceRankByLowerName),
      };
    });
    await log.info(
      "db",
      `finalizeItem start: "${acc.item.title}" (dirtySeen=${dirtyList.length}, newChapters=${newChapList.length}, completedSources=${acc.completedSources}/${acc.expectedSources}, partial=${isPartialItem})`,
      { itemId: acc.item.id }
    );

    try {
      const finalItemStatus = isPartialItem
        ? "partial"
        : acc.failedSources === acc.expectedSources
          ? "failed"
          : "done";
      // Keep the previous timestamp on total failure / partial so the next pass retries unfinished work.
      const prevLastCheckedAt = prevStates[acc.item.id]?.lastCheckedAt || 0;
      const prevBaseline = prevStates[acc.item.id]?.lastBaselineNum ?? null;
      const itemState = {
        itemId: acc.item.id,
        title: acc.item.title,
        artworkId: acc.item.artworkId,
        scanStatus: finalItemStatus,
        lastCheckedAt:
          finalItemStatus === "failed" || finalItemStatus === "partial" ? prevLastCheckedAt : Date.now(),
        lastBaselineNum: acc.item.completedThrough !== null ? acc.item.completedThrough : prevBaseline,
        highestSeenNum: acc.highestNum,
        rating: acc.item.rating,
        personalStatus: acc.item.personalStatus,
        lastError: finalItemStatus === "failed" ? "All matched sources failed" : "",
      };

      const seenStart = Date.now();
      await commitItemSnapshot(
        caye,
        acc.item.id,
        dirtyList,
        Object.keys(acc.pendingBaselinedSourceIds),
        itemState
      );
      checkedItems++;
      if (finalItemStatus !== "failed") succeededItems++;

      const srcNames = sortBySourceOrder(Object.keys(acc.sourcesWithNew), sourceRankByLowerName);
      if (newChapList.length > 0) {
        const mergedLog = await recordUpdateLog(
          caye,
          acc.item.id,
          acc.item.title,
          acc.item.artworkId,
          dayKey,
          Date.now(),
          newChapList,
          srcNames
        );
        updatedItems++;
        newChaptersTotal += newChapList.length;
        if (!acc.override?.muteNotices) {
          notifiedItemsCount++;
          notifiedChaptersTotal += newChapList.length;
          newPendingNotices.push({
            itemId: acc.item.id,
            title: acc.item.title,
            rangeText: mergedLog.rangeText || formatChapterRanges(newChapList),
            chapterCount: mergedLog.totalCount,
            rating: acc.item.rating,
            sources: mergedLog.sources,
            detectedAt: Date.now(),
          });
        }
      }
      await log.info(
        "db",
        `commitItemSnapshot seen=${dirtyList.length} baselinedSources=${Object.keys(acc.pendingBaselinedSourceIds).length} item="${acc.item.title}"`,
        { itemId: acc.item.id, durationMs: Date.now() - seenStart }
      );

      await log.info(
        "db",
        `finalizeItem done: "${acc.item.title}" status=${finalItemStatus} checked=${checkedItems}/${totalToCheck} newChapters=${newChapList.length} failedSources=${acc.failedSources}/${acc.expectedSources}`,
        { itemId: acc.item.id, durationMs: Date.now() - finalizeStart }
      );

      const t = Date.now();
      if (t - lastProgressAt >= 1500 || checkedItems === totalToCheck) {
        lastProgressAt = t;
        const frac = 0.3 + 0.67 * (checkedItems / Math.max(1, totalToCheck));
        const msg = isBaseline
          ? `Baseline ${checkedItems}/${totalToCheck}`
          : `Checked ${checkedItems}/${totalToCheck}`;
        await emitProgress(frac, msg);
      }
    } catch (err) {
      await log.error(
        "db",
        `finalizeItem failed for "${acc.item.title}": code=${errorCode(err) || "none"} message="${errorMessage(err)}"`,
        { itemId: acc.item.id, durationMs: Date.now() - finalizeStart }
      );
      throw err;
    }
  }

  async function runSourceJob(
    q: { id: string; name: string; jobs: SourceJob[]; active: number; nextAt: number },
    job: SourceJob
  ): Promise<void> {
    const acc = accumulators[job.item.id];
    const fetchStart = Date.now();
    const cd = cooldowns[q.id] || {
      sourceId: q.id,
      sourceName: q.name,
      untilMs: 0,
      consecutive429: 0,
      delayMs: settings.perSourceDelayMs,
      lastReason: "",
    };
    const delayMs = Math.max(settings.perSourceDelayMs, cd.delayMs || settings.perSourceDelayMs);
    q.nextAt = Math.max(q.nextAt, Date.now() + delayMs);

    try {
      await log.info(
        "fetch",
        `Fetch start: "${job.item.title}" <- ${q.name} (${q.id})`,
        { itemId: job.item.id, sourceId: q.id }
      );
      const resp = await fetchSourceInstallments(caye, job.item.id, q.id);
      checkedSources++;

      // Reset adaptive delay gradually on clean success
      if (cd.consecutive429 > 0 || cd.delayMs > settings.perSourceDelayMs) {
        cd.consecutive429 = 0;
        cd.delayMs = Math.max(settings.perSourceDelayMs, Math.round(cd.delayMs * 0.85));
        cooldowns[q.id] = cd;
        await saveCooldown(caye, cd);
      }

      // Lazy-load seen chapters and per-source baselines once per item; parallel jobs share the promise.
      if (!acc.loadPromise) {
        acc.loadPromise = (async () => {
          const loaded = await Promise.all([
            loadSeenChapters(caye, job.item.id),
            loadSourceBaselines(caye, job.item.id),
          ]);
          acc.persistedSeenMap = loaded[0];
          acc.sourceBaselines = loaded[1];
        })().catch((err) => {
          acc.loadPromise = null;
          throw err;
        });
      }
      try {
        await acc.loadPromise;
      } catch (err) {
        await log.error(
          "db",
          `Failed loading seen chapters/baselines for "${job.item.title}": code=${errorCode(err) || "none"} message="${errorMessage(err)}"`,
          { itemId: job.item.id, sourceId: q.id }
        );
        throw err;
      }

      const isSourceFirstRun = isBaseline || !acc.sourceBaselines[q.id];

      const effLang =
        job.override && job.override.language !== null
          ? job.override.language
          : resp.savedLanguage || job.source.savedLanguage || settings.defaultLanguage;
      const effScan =
        job.override && job.override.scanlator !== null
          ? job.override.scanlator
          : resp.savedScanlator || job.source.savedScanlator;
      const effDecimals =
        job.override && job.override.decimals !== null ? job.override.decimals : settings.decimalsMode;

      const filtered = filterInstallments(resp.items, effLang, effScan);
      const tNow = Date.now();
      let baselineIdsCount = 0;
      const baselineIdsSample: string[] = [];
      let newIdsCount = 0;
      const newIdsSample: string[] = [];
      let suppressedAlreadySeen = 0;
      let suppressedBelowFloor = 0;
      let suppressedDecimal = 0;
      const belowFloorSamples: string[] = [];
      const decimalSamples: string[] = [];

      for (let i = 0; i < filtered.length; i++) {
        const chInfo = chapterKeyFor(filtered[i]);
        if (chInfo.num !== null && (acc.highestNum === null || chInfo.num > acc.highestNum)) {
          acc.highestNum = chInfo.num;
        }

        const existingSeen = acc.persistedSeenMap[chInfo.chapterId];
        if (existingSeen) {
          suppressedAlreadySeen++;
          const nextSources = mergeSources(existingSeen.sources, q.name);
          if (nextSources.length !== existingSeen.sources.length) {
            const staged = stageSeen(
              acc.pendingExistingSeen,
              chInfo.chapterId,
              chInfo.num,
              chInfo.name,
              q.name,
              existingSeen.firstSeenAt,
              false
            );
            staged.sources = mergeSourceLists(staged.sources, nextSources);
          }
          // Never touch newChaptersById / sourcesWithNew for persisted chapters.
          continue;
        }

        if (isSourceFirstRun) {
          const existed = Boolean(acc.pendingBaselineById[chInfo.chapterId]);
          stageSeen(acc.pendingBaselineById, chInfo.chapterId, chInfo.num, chInfo.name, q.name, tNow, true);
          acc.pendingBaselinedSourceIds[q.id] = true;
          if (!existed) {
            baselineIdsCount++;
            if (baselineIdsSample.length < 12) baselineIdsSample.push(chInfo.chapterId);
          }
          continue;
        }

        // Update-mode source for a chapter not yet persisted: stage it as seen and alert if eligible.
        stageSeen(acc.pendingUpdateById, chInfo.chapterId, chInfo.num, chInfo.name, q.name, tNow, false);
        // Numeric chapters only alert if strictly ahead of readFloor (prevents old backfill spam!)
        const aheadOfRead = chInfo.num === null || acc.readFloor === null || chInfo.num > acc.readFloor;
        // Ignored decimals are still recorded as seen, but never alerted/logged.
        const suppressedDec = effDecimals === "ignore" && isDecimalChapter(chInfo.num);
        if (!aheadOfRead) {
          suppressedBelowFloor++;
          if (belowFloorSamples.length < 6) belowFloorSamples.push(String(chInfo.num));
        }
        if (suppressedDec) {
          suppressedDecimal++;
          if (decimalSamples.length < 6) decimalSamples.push(String(chInfo.num));
        }
        if (aheadOfRead && !suppressedDec) {
          const existingNew = acc.newChaptersById[chInfo.chapterId];
          if (existingNew) {
            existingNew.sources = mergeSources(existingNew.sources, q.name);
          } else {
            acc.newChaptersById[chInfo.chapterId] = {
              chapterId: chInfo.chapterId,
              num: chInfo.num,
              name: chInfo.name,
              sources: [q.name],
            };
            newIdsCount++;
            if (newIdsSample.length < 12) newIdsSample.push(chInfo.chapterId);
          }
          acc.sourcesWithNew[q.name] = true;
        }
      }

      const overrideLangText =
        job.override && job.override.language !== null ? `override("${job.override.language}")` : "no-override";
      const overrideScanText =
        job.override && job.override.scanlator !== null ? `override("${job.override.scanlator}")` : "no-override";
      const foundText = isSourceFirstRun
        ? `baselineIds=${baselineIdsCount}${formatIdSample(baselineIdsSample)}`
        : `newIds=${newIdsCount}${formatIdSample(newIdsSample)}`;
      await log.info(
        "fetch",
        `Fetch done: "${job.item.title}" <- ${q.name} in ${Date.now() - fetchStart}ms; raw=${resp.items.length}, filtered=${filtered.length}; language saved="${resp.savedLanguage}" effective="${effLang}" (${overrideLangText}); scanlator saved="${resp.savedScanlator}" effective="${effScan}" (${overrideScanText}); mode=${
          isSourceFirstRun ? "baseline" : "update"
        }; ${foundText}; suppressed: alreadySeen=${suppressedAlreadySeen}, belowReadFloor=${suppressedBelowFloor}${
          belowFloorSamples.length > 0 ? ` [${belowFloorSamples.join(", ")}]` : ""
        }, decimalsIgnored=${suppressedDecimal}${
          decimalSamples.length > 0 ? ` [${decimalSamples.join(", ")}]` : ""
        }`,
        { itemId: job.item.id, sourceId: q.id, durationMs: Date.now() - fetchStart }
      );

      if (isSourceFirstRun) {
        // Baseline is persisted atomically with seen_chapters in finalizeItem via commitItemSnapshot.
        acc.sourceBaselines[q.id] = true;
      }
      acc.succeededSources++;
    } catch (err) {
      if (isCancelledError(err)) throw err;
      const em = errorMessage(err);
      const code = errorCode(err);
      const rl = parseRateLimit(err);
      if (rl.local) {
        // Local Caye host-slot saturation: short re-queue, never persist a source cooldown.
        job.localRetries = (job.localRetries || 0) + 1;
        if (job.localRetries <= 2) {
          q.nextAt = Math.max(q.nextAt, Date.now() + 2000);
          q.jobs.unshift(job);
          await log.warn(
            "fetch",
            `Host slot rate_limited on ${q.name} for "${job.item.title}" (local retry ${job.localRetries}/2): message="${em}"`,
            { itemId: job.item.id, sourceId: q.id, durationMs: Date.now() - fetchStart }
          );
          return;
        }
        // Retries exhausted: fall through to normal failure handling.
      } else if (rl.limited) {
        const nowMs = Date.now();
        const alreadyCooling = cd.untilMs > nowMs;
        if (!alreadyCooling) {
          cd.consecutive429 += 1;
          cd.delayMs = Math.min(15_000, Math.round(cd.delayMs * 1.5 + 300));
        }
        cd.untilMs = Math.max(cd.untilMs, nowMs + rl.retryAfterSec * 1000);
        cd.lastReason = rl.reason;
        cooldowns[q.id] = cd;
        rateLimitedNames[q.name] = true;
        await saveCooldown(caye, cd);
        await log.warn(
          "fetch",
          `Rate limited on ${q.name} for "${job.item.title}": code=${code || "none"} message="${em}"; retryAfterSec=${rl.retryAfterSec}; adaptiveDelayMs=${cd.delayMs}; consecutive429=${cd.consecutive429}; cooldownUntil=${cd.untilMs}`,
          { itemId: job.item.id, sourceId: q.id, durationMs: Date.now() - fetchStart }
        );
        q.jobs.unshift(job); // retry once cooldown clears
        return;
      }
      failedChecks++;
      acc.failedSources++;
      await log.error(
        "fetch",
        `Fetch failed for ${q.name} on "${job.item.title}": code=${code || "none"} message="${em}"`,
        { itemId: job.item.id, sourceId: q.id, durationMs: Date.now() - fetchStart }
      );
    }

    finishedSourceJobs++;
    const jobFrac = 0.3 + 0.67 * (finishedSourceJobs / Math.max(1, totalSourceJobs));
    const jobMsg = isBaseline
      ? `Baseline ${checkedItems}/${totalToCheck} — ${finishedSourceJobs}/${totalSourceJobs} source checks`
      : `Checked ${checkedItems}/${totalToCheck} — ${finishedSourceJobs}/${totalSourceJobs} source checks`;
    const progressNow = Date.now();
    if (progressNow - lastSourceProgressAt >= 1500 || finishedSourceJobs === totalSourceJobs) {
      lastSourceProgressAt = progressNow;
      await emitProgress(jobFrac, jobMsg);
    }

    acc.completedSources++;
    if (acc.completedSources >= acc.expectedSources) {
      try {
        await finalizeItem(acc);
      } catch (err) {
        if (isCancelledError(err)) throw err;
        failedChecks++;
      }
    }
  }

  // Parallel per-source dispatcher bounded by BOTH perSourceConcurrency and MAX_GLOBAL_IN_FLIGHT (4)
  const inFlightPromises: Promise<void>[] = [];
  let inFlight = 0;
  let fatalErr: unknown = null;

  try {
    while (true) {
      if (fatalErr !== null) throw fatalErr;
      if (Date.now() >= softDeadline) {
        status = "partial";
        await log.info("init", "Soft deadline reached; marking scan partial.");
        break;
      }

      const loopNow = Date.now();
      let dispatched = false;
      let remainingJobs = 0;
      let earliestReady = Infinity;

      for (let i = 0; i < queueIds.length; i++) {
        const q = queuesBySource[queueIds[i]];
        if (q.jobs.length === 0) continue;
        remainingJobs += q.jobs.length;

        const cdUntil = cooldowns[q.id]?.untilMs || 0;
        const readyAt = Math.max(cdUntil, q.nextAt);
        if (q.active >= settings.perSourceConcurrency || inFlight >= MAX_GLOBAL_IN_FLIGHT) {
          continue;
        }
        if (readyAt > loopNow) {
          if (readyAt < earliestReady) earliestReady = readyAt;
          continue;
        }

        const job = q.jobs.shift()!;
        q.active++;
        inFlight++;
        dispatched = true;

        let p!: Promise<void>;
        p = runSourceJob(q, job).then(
          () => {
            q.active--;
            inFlight--;
            const idx = inFlightPromises.indexOf(p);
            if (idx !== -1) inFlightPromises.splice(idx, 1);
          },
          (err) => {
            q.active--;
            inFlight--;
            const idx = inFlightPromises.indexOf(p);
            if (idx !== -1) inFlightPromises.splice(idx, 1);
            if (fatalErr === null) fatalErr = err;
          }
        );
        inFlightPromises.push(p);
      }

      if (remainingJobs === 0 && inFlight === 0) break;

      if (inFlightPromises.length > 0 && (!dispatched || inFlight >= MAX_GLOBAL_IN_FLIGHT)) {
        await Promise.race(inFlightPromises.slice());
        continue;
      }

      if (!dispatched && inFlight === 0 && remainingJobs > 0) {
        const waitMs = Math.max(0, earliestReady - Date.now());
        if (waitMs > MAX_INLINE_WAIT_MS || totalInlineWaitMs + waitMs > MAX_INLINE_WAIT_MS * 2 || Date.now() + waitMs >= softDeadline) {
          status = "partial";
          break;
        }
        if (waitMs > 0) {
          await caye.sleep(Math.min(waitMs, 5000));
          totalInlineWaitMs += Math.min(waitMs, 5000);
        }
      }
    }
  } catch (err) {
    if (isCancelledError(err)) status = "cancelled";
    else {
      status = "failed";
      await log.error(
        "init",
        `Scan error: code=${errorCode(err) || "none"} message="${errorMessage(err)}"`
      );
    }
  }

  if (inFlightPromises.length > 0) {
    await Promise.all(inFlightPromises.slice());
  }

  // Finalize partially-checked items so discoveries/baselines from sources that succeeded are kept.
  const accKeys = Object.keys(accumulators);
  for (let i = 0; i < accKeys.length; i++) {
    const acc = accumulators[accKeys[i]];
    if (acc.finalized || acc.succeededSources <= 0) continue;
    try {
      await finalizeItem(acc, true);
    } catch (err) {
      if (isCancelledError(err)) status = "cancelled";
      else failedChecks++;
    }
  }

  const rlList = Object.keys(rateLimitedNames);
  let noticesSent = 0;

  if (isBaseline && succeededItems > 0 && (status === "completed" || status === "partial")) {
    if (context.actorId && settings.notificationMode !== "off") {
      const sentLastHour = await countNoticesSentLastHour(caye).catch(() => 0);
      const budget = Math.max(0, MAX_NOTICES_PER_HOUR - sentLastHour);
      await log.info(
        "notify",
        `Baseline notice budget remaining=${budget}/${MAX_NOTICES_PER_HOUR} (sentLastHour=${sentLastHour})`
      );
      const noticeTitle = "Update Watcher baseline complete";
      const noticeMsg = `Indexed ${succeededItems} manga across matched sources. Future checks will alert on new chapters.`;
      let delivered = false;
      let notifyErr = "";
      try {
        const res = await caye.notify({
          title: noticeTitle,
          message: noticeMsg,
          tone: "info",
        });
        delivered = Boolean(res.delivered);
      } catch (err) {
        notifyErr = errorMessage(err);
      }
      if (delivered) {
        await recordNoticeSent(caye);
        await log.info("notify", `Baseline notice sent: delivered=true title="${noticeTitle}"`);
      } else {
        await log.warn(
          "notify",
          `Baseline notice rejected: delivered=false title="${noticeTitle}"${notifyErr ? ` error=${notifyErr}` : ""}`
        );
      }
    } else {
      await log.info(
        "notify",
        `Baseline notice skipped: hasActor=${Boolean(context.actorId)}, mode=${settings.notificationMode}`
      );
    }
  } else if (!isBaseline && (newPendingNotices.length > 0 || notifiedItemsCount > 0)) {
    noticesSent = await flushNotifications(
      caye,
      settings,
      newPendingNotices,
      {
        totalReadingEligible: totalToCheck,
        updatedReadingCount: notifiedItemsCount,
        totalNewChapters: notifiedChaptersTotal,
      },
      Boolean(context.actorId),
      log
    );
  } else {
    await log.info(
      "notify",
      `No notifications needed: isBaseline=${isBaseline}, newPendingNotices=${newPendingNotices.length}, updatedItems=${updatedItems}, notifiedItems=${notifiedItemsCount}`
    );
  }

  const finishedAt = Date.now();
  const message = isBaseline
    ? `Baseline ${status}: indexed ${succeededItems}/${totalToCheck} manga (${checkedSources} source checks).`
    : updatedItems > 0
      ? `Found ${newChaptersTotal} new chapter(s) across ${updatedItems}/${totalToCheck} manga.`
      : `Checked ${checkedItems}/${totalToCheck} manga (${checkedSources} source checks) — no new chapters.`;

  const summary: ScanSummary = {
    startedAt: now,
    finishedAt,
    status,
    isBaseline,
    totalLibrary: allItems.length,
    eligibleCount: totalToCheck,
    checkedItems,
    checkedSources,
    skippedCount,
    updatedItems,
    newChaptersTotal,
    failedChecks,
    rateLimitedSources: rlList,
    noticesSent,
    message,
  };

  if (!opts.singleItemId) {
    await saveState(caye, {
      baselineCompleted:
        state.baselineCompleted ||
        (isBaseline && succeededItems > 0 && (status === "completed" || status === "partial")),
      lastScanAt: finishedAt,
      lastAutoRunAt: opts.isScheduled ? finishedAt : state.lastAutoRunAt,
      lastSummary: summary,
    });
  }

  await log.milestone(
    "init",
    `Scan finished: status=${status}, mode=${isBaseline ? "baseline" : "update"}, checked=${checkedItems}/${totalToCheck}, sources=${checkedSources}/${totalSourceJobs}, failed=${failedChecks}, updated=${updatedItems}, newChapters=${newChaptersTotal}, rateLimited=[${rlList.join(", ")}], noticesSent=${noticesSent}, durationMs=${finishedAt - now}, message="${message}"`
  );

  await caye.task.progress({ progress: 1, message });
  await publishStatus(caye, { event: "finished", summary });
  return summary;
}
