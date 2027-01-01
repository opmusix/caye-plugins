import {
  discoverMangaMeta,
  fetchSourceInstallments,
  listAllCollections,
  listMatchedOnlineSources,
  loadSingleCandidate,
  withTimeout,
  type InstallmentRow,
  type TitleSourceEntry,
} from "./caye-api";
import type { ActionInput, API, Context, Value } from "./caye-types";
import {
  ACTION_CHECK,
  ACTION_CHECK_ITEM,
  ACTION_MANAGE,
  DEFAULT_SETTINGS,
  MAX_NOTICES_PER_HOUR,
  PROVIDER_ID,
} from "./constants";
import {
  clearAllCooldowns,
  clearDebugLogs,
  clearUpdateLogs,
  countNoticesSentLastHour,
  countUnseenUpdates,
  deleteItemOverride,
  getAnySampleItem,
  getItemOverride,
  getItemState,
  initDb,
  listDebugLogs,
  listUpdateLogs,
  loadCooldowns,
  loadSettings,
  loadState,
  markAllUpdatesSeen,
  markUpdateSeen,
  prepareRedetect,
  recordNoticeSent,
  recordUpdateLog,
  resetAllSnapshots,
  saveItemOverride,
  saveSettings,
} from "./db";
import { localDayKey } from "./datetime";
import { createLogger } from "./logger";
import { flushNotifications } from "./notifications";
import { formatChapterRanges } from "./ranges";
import { filterInstallments, runScan } from "./scanner";
import type { ChapterEntry, GlobalSettings, ItemOverride } from "./types";
import {
  clampStr,
  decodeValue,
  encodeValue,
  errorMessage,
  isUnsupportedError,
  normKey,
  roundChap,
  safeNum,
  safeStr,
} from "./value";

declare const caye: API;

async function handleManage(context: Context, input: ActionInput): Promise<Value> {
  await initDb(caye);
  const raw = (decodeValue(input.input) || {}) as Record<string, unknown>;
  const cmd = safeStr(raw.command) || "getDashboard";

  if (cmd === "getDashboard") {
    // Load meta first so opening Settings during a scan doesn't stack host calls past Caye's 8-slot cap.
    const meta = await discoverMangaMeta(caye);
    const [settings, state, collections, cooldowns, unseenCount] = await Promise.all([
      loadSettings(caye),
      loadState(caye),
      listAllCollections(caye),
      loadCooldowns(caye),
      countUnseenUpdates(caye),
    ]);
    return encodeValue({
      settings,
      state,
      installedSources: meta.installedSources,
      mangaKindIds: meta.mangaKindIds,
      collections: collections.map((c) => ({ id: c.id, name: c.name, count: c.count, isSmart: c.isSmart })),
      cooldowns,
      unseenCount,
    });
  }

  if (cmd === "saveSettings") {
    const patch = (raw.settings && typeof raw.settings === "object" ? raw.settings : {}) as Partial<GlobalSettings>;
    const saved = await saveSettings(caye, patch);
    return encodeValue({ ok: true, settings: saved });
  }

  if (cmd === "resetSettings") {
    const saved = await saveSettings(caye, DEFAULT_SETTINGS);
    return encodeValue({ ok: true, settings: saved });
  }

  if (cmd === "getUpdates") {
    const unseenOnly = Boolean(raw.unseenOnly);
    const [settings, rows, unseenCount] = await Promise.all([
      loadSettings(caye),
      listUpdateLogs(caye, unseenOnly, 200),
      countUnseenUpdates(caye),
    ]);
    return encodeValue({ settings, rows, unseenCount });
  }

  if (cmd === "markSeen") {
    const id = Number(raw.id);
    if (isFinite(id) && id > 0) await markUpdateSeen(caye, id);
    return encodeValue({ ok: true, unseenCount: await countUnseenUpdates(caye) });
  }

  if (cmd === "markAllSeen") {
    await markAllUpdatesSeen(caye);
    return encodeValue({ ok: true, unseenCount: 0 });
  }

  if (cmd === "clearUpdates") {
    await clearUpdateLogs(caye);
    return encodeValue({ ok: true, unseenCount: 0 });
  }

  if (cmd === "getItemOverride") {
    const itemId = safeStr(raw.itemId);
    if (!itemId) return encodeValue({ ok: false, error: "Missing itemId" });
    const [settings, override, st, ts, candidate] = await Promise.all([
      loadSettings(caye),
      getItemOverride(caye, itemId),
      getItemState(caye, itemId),
      listMatchedOnlineSources(caye, itemId).catch(() => ({
        defaultSourceId: "",
        recorded: false,
        matched: [],
      })),
      loadSingleCandidate(caye, itemId),
    ]);
    return encodeValue({
      ok: true,
      itemId,
      title: candidate?.title || st?.title || itemId,
      settings,
      override,
      itemState: st,
      defaultSourceId: ts.defaultSourceId,
      matchedSources: ts.matched,
    });
  }

  if (cmd === "saveItemOverride") {
    const ov = raw.override as ItemOverride | undefined;
    if (!ov || !ov.itemId) return encodeValue({ ok: false, error: "Missing override.itemId" });
    if (
      ov.intervalHours !== null &&
      ov.intervalHours !== undefined &&
      (typeof ov.intervalHours !== "number" || !isFinite(ov.intervalHours))
    ) {
      return encodeValue({ ok: false, error: "Invalid intervalHours" });
    }
    await saveItemOverride(caye, {
      itemId: ov.itemId,
      disabled: Boolean(ov.disabled),
      intervalHours:
        typeof ov.intervalHours === "number" && isFinite(ov.intervalHours) ? ov.intervalHours : null,
      sources: Array.isArray(ov.sources) ? ov.sources.filter((x) => typeof x === "string" && x.trim()) : null,
      language: typeof ov.language === "string" ? ov.language.trim().toLowerCase() : null,
      scanlator: typeof ov.scanlator === "string" ? ov.scanlator.trim() : null,
      decimals: ov.decimals === "alert" || ov.decimals === "ignore" ? ov.decimals : null,
      unreadMode: ov.unreadMode === "check" || ov.unreadMode === "skip" ? ov.unreadMode : null,
      muteNotices: Boolean(ov.muteNotices),
      updatedAt: Date.now(),
    });
    return encodeValue({ ok: true });
  }

  if (cmd === "resetItemOverride") {
    const itemId = safeStr(raw.itemId);
    if (!itemId) return encodeValue({ ok: false, error: "Missing itemId" });
    await deleteItemOverride(caye, itemId);
    return encodeValue({ ok: true });
  }

  if (cmd === "resetBaseline") {
    await resetAllSnapshots(caye);
    return encodeValue({ ok: true });
  }

  if (cmd === "clearCooldowns") {
    await clearAllCooldowns(caye);
    return encodeValue({ ok: true });
  }

  if (cmd === "flushNotices") {
    const settings = await loadSettings(caye);
    const sent = await flushNotifications(caye, settings, [], null, Boolean(context.actorId));
    return encodeValue({ ok: true, sent });
  }

  if (cmd === "getLogs") {
    const filter = safeStr(raw.filter).toLowerCase();
    const rawLimit = Number(raw.limit);
    const opts: { errorsOnly?: boolean; warningsAndErrors?: boolean; limit?: number } = {};
    if (filter === "error") opts.errorsOnly = true;
    else if (filter === "warn" || filter === "warning" || filter === "warnings") opts.warningsAndErrors = true;
    if (isFinite(rawLimit) && rawLimit > 0) opts.limit = rawLimit;
    const [settings, rows, sampleItem] = await Promise.all([
      loadSettings(caye),
      listDebugLogs(caye, opts),
      getAnySampleItem(caye),
    ]);
    return encodeValue({
      rows,
      debugLogging: Boolean(settings.debugLogging),
      sampleItem,
    });
  }

  if (cmd === "clearLogs") {
    await clearDebugLogs(caye);
    return encodeValue({ ok: true });
  }

  if (cmd === "simulateUpdate") {
    const sendNotice = Boolean(raw.sendNotice);
    const settings = await loadSettings(caye);
    const log = createLogger(caye, Boolean(settings.debugLogging));
    const sample = await getAnySampleItem(caye);
    const itemId = sample?.itemId || "demo-manga";
    const title = sample?.title || "Demo Manga";
    const artworkId = sample?.artworkId || "";
    const sourceNames = ["Atsumaru", "MangaBall"];
    const chapterNums = [21, 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 36, 37, 38, 39, 40];
    const chapters: ChapterEntry[] = chapterNums.map((n) => ({
      chapterId: "n:" + String(n),
      num: n,
      name: `Chapter ${n}`,
      sources: sourceNames,
    }));
    const now = Date.now();
    // Merge into today's updates_log row like a real scan instead of inserting duplicates.
    const merged = await recordUpdateLog(
      caye,
      itemId,
      title,
      artworkId,
      localDayKey(now),
      now,
      chapters,
      sourceNames
    );
    const rangeText = merged.rangeText;
    const mergedSources = merged.sources.length > 0 ? merged.sources : sourceNames;
    let noticeDelivered = false;
    if (sendNotice) {
      const sentLastHour = await countNoticesSentLastHour(caye).catch(() => 0);
      await log.info(
        "test",
        `Simulated update notice requested: remainingBudget=${Math.max(0, MAX_NOTICES_PER_HOUR - sentLastHour)}/${MAX_NOTICES_PER_HOUR} (sentLastHour=${sentLastHour}), item="${title}", range="${rangeText}"`,
        { itemId }
      );
      let notifyErr = "";
      const noticeTitle = clampStr(`Update Watcher test: ${title}`, 80);
      const noticeMessage = clampStr(`${rangeText} (${sourceNames.join(", ")})`, 300);
      try {
        const res = await caye.notify({
          title: noticeTitle,
          message: noticeMessage,
          tone: "success",
        });
        noticeDelivered = Boolean(res.delivered);
      } catch (err) {
        notifyErr = errorMessage(err);
      }
      if (noticeDelivered) {
        await recordNoticeSent(caye);
        await log.info("test", `Simulated test notice sent: delivered=true item="${title}"`, { itemId });
      } else {
        await log.warn(
          "test",
          `Simulated test notice rejected: delivered=false item="${title}"${notifyErr ? ` error=${notifyErr}` : ""}`,
          { itemId }
        );
      }
    }
    await log.info(
      "test",
      `simulateUpdate merged update card for "${title}" (${itemId}) today: chapters=${chapterNums.length}, range="${rangeText}", sources=[${sourceNames.join(", ")}]${sendNotice ? `, sendNotice=${sendNotice}, delivered=${noticeDelivered}` : ""}`,
      { itemId }
    );
    return encodeValue({
      ok: true,
      itemId,
      title,
      artworkId,
      rangeText,
      chapterCount: merged.totalCount,
      sources: mergedSources,
      noticeDelivered,
    });
  }

  if (cmd === "resolveContinueChapter") {
    const itemId = safeStr(raw.itemId);
    if (!itemId) return encodeValue({ ok: false, error: "Missing itemId" });

    const rawChapters = Array.isArray(raw.chapters) ? raw.chapters : [];
    const preferredSources = (Array.isArray(raw.preferredSources) ? raw.preferredSources : [])
      .map((s) => safeStr(s))
      .filter(Boolean);

    // Pick the nearest new chapter: lowest finite chapter number, else first unnumbered entry.
    let target: { chapterId: string; num: number | null; name: string; sources: string[] } | null = null;
    let firstUnnumbered: { chapterId: string; num: number | null; name: string; sources: string[] } | null = null;
    let bestNum = Infinity;
    for (const c of rawChapters) {
      if (!c || typeof c !== "object") continue;
      const obj = c as Record<string, unknown>;
      const numVal = safeNum(obj.num);
      const entry = {
        chapterId: safeStr(obj.chapterId),
        num: numVal,
        name: safeStr(obj.name),
        sources: Array.isArray(obj.sources)
          ? obj.sources.map((x) => safeStr(x)).filter(Boolean)
          : [],
      };
      if (numVal !== null) {
        if (!target || numVal < bestNum) {
          target = entry;
          bestNum = numVal;
        }
      } else if (!firstUnnumbered) {
        firstUnnumbered = entry;
      }
    }
    if (!target) target = firstUnnumbered;
    if (!target) return encodeValue({ ok: true, found: false, itemId });
    const targetChapter = target;

    try {
      const [settings, override, ts] = await Promise.all([
        loadSettings(caye),
        getItemOverride(caye, itemId),
        listMatchedOnlineSources(caye, itemId),
      ]);
      const matched: TitleSourceEntry[] = Array.isArray(ts?.matched) ? ts.matched : [];
      if (matched.length === 0) return encodeValue({ ok: true, found: false, itemId });

      const chapterSourceKeys = targetChapter.sources.map((s) => s.toLowerCase());
      const preferredKeys = preferredSources.map((s) => s.toLowerCase());
      const matchesList = (entry: TitleSourceEntry, keys: string[]): boolean => {
        const id = String(entry.source || "").toLowerCase();
        const name = String(entry.name || "").toLowerCase();
        return keys.some((k) => k === id || k === name);
      };
      const sourceTier = (entry: TitleSourceEntry): number => {
        if (entry.isDefault || entry.source === ts.defaultSourceId) return 0;
        if (matchesList(entry, chapterSourceKeys)) return 1;
        if (matchesList(entry, preferredKeys)) return 2;
        return 3;
      };
      const ordered = matched
        .map((entry, idx) => ({ entry, idx, tier: sourceTier(entry) }))
        .sort((a, b) => a.tier - b.tier || a.idx - b.idx)
        .map((x) => x.entry);

      const targetChapterId = targetChapter.chapterId;
      const targetNameKey = normKey(targetChapter.name);
      const matchesChapter = (inst: InstallmentRow): boolean => {
        if (!inst.key) return false;
        if (targetChapterId && (inst.key === targetChapterId || (inst.itemId && inst.itemId === targetChapterId))) {
          return true;
        }
        if (
          targetChapter.num !== null &&
          inst.number !== null &&
          roundChap(inst.number) === roundChap(targetChapter.num)
        ) {
          return true;
        }
        const instNameKey = normKey(inst.name);
        if (targetNameKey && instNameKey && targetNameKey === instNameKey) return true;
        if (targetChapterId.indexOf("k:") === 0) {
          const wanted = targetChapterId.slice(2);
          if (normKey(inst.name || inst.key).slice(0, 120) === wanted) return true;
        }
        return false;
      };

      const tryMatchedSource = async (
        entry: TitleSourceEntry
      ): Promise<Record<string, unknown> | null> => {
        let resp: Awaited<ReturnType<typeof fetchSourceInstallments>>;
        try {
          resp = await withTimeout(
            fetchSourceInstallments(caye, itemId, entry.source),
            7_000,
            `fetchSourceInstallments(${entry.source})`
          );
        } catch {
          return null;
        }
        const effLang =
          override && override.language !== null
            ? override.language
            : resp.savedLanguage || entry.savedLanguage || settings.defaultLanguage;
        const effScan =
          override && override.scanlator !== null
            ? override.scanlator
            : resp.savedScanlator || entry.savedScanlator;
        const filtered = filterInstallments(resp.items, effLang, effScan);
        const inst = filtered.find(matchesChapter);
        if (!inst) return null;
        const chapterLabel =
          inst.name ||
          targetChapter.name ||
          (inst.number !== null ? `Chapter ${inst.number}` : "Chapter");
        return {
          ok: true,
          found: true,
          targetItemId: inst.itemId || itemId,
          sourceId: entry.source,
          sourceName: entry.name || entry.source,
          installmentKey: inst.key,
          chapterLabel,
        };
      };

      // durable:false actions have a 30s hard limit; stop probing sources after ~20s.
      const probeDeadline = Date.now() + 20_000;
      for (const entry of ordered) {
        if (Date.now() >= probeDeadline) break;
        const result = await tryMatchedSource(entry);
        if (result) return encodeValue(result);
      }
      return encodeValue({ ok: true, found: false, itemId });
    } catch (err) {
      return encodeValue({
        ok: false,
        error: errorMessage(err) || "Failed to resolve the next chapter.",
      });
    }
  }

  if (cmd === "prepareRedetectTest") {
    const itemId = safeStr(raw.itemId);
    const readUpTo = Number(raw.readUpTo !== undefined ? raw.readUpTo : raw.fromNumber);
    if (!itemId) return encodeValue({ ok: false, error: "Missing itemId" });
    if (!isFinite(readUpTo)) return encodeValue({ ok: false, error: "Invalid readUpTo chapter number" });
    const removedCount = await prepareRedetect(caye, itemId, readUpTo);
    const settings = await loadSettings(caye);
    const log = createLogger(caye, Boolean(settings.debugLogging));
    await log.info(
      "test",
      `prepareRedetect removed ${removedCount} seen chapter row(s) for itemId=${itemId} strictly above simulated read position ${readUpTo} (chapter_num > ${readUpTo}); source_baselines kept intact; queueing single-item re-detect with testReadFloor=${readUpTo}`,
      { itemId }
    );
    return encodeValue({ ok: true, removedCount, readUpTo });
  }

  return encodeValue({ ok: false, error: `Unknown command: ${cmd}` });
}

caye.register(PROVIDER_ID, {
  action: {
    async run(context: Context, input: ActionInput) {
      const actionId = safeStr(input?.actionId);

      // Handle `caye package test` empty-input probe cleanly (no DB stub exists in offline test)
      if (!actionId && (!input || !input.input || input.input.kind === "empty")) {
        try {
          await initDb(caye);
          return { kind: "text", text: "Update Watcher ready." };
        } catch (err) {
          if (isUnsupportedError(err)) {
            return { kind: "text", text: "Update Watcher idle." };
          }
          throw err;
        }
      }

      if (actionId === ACTION_MANAGE) {
        return handleManage(context, input || {});
      }

      await initDb(caye);

      if (actionId === ACTION_CHECK_ITEM) {
        const decodedInput = (decodeValue(input.input) || {}) as Record<string, unknown>;
        const targetFromTargets =
          Array.isArray(input.targets)
            ? (input.targets.find((t) => t && t.itemId) || null)?.itemId
            : undefined;
        const targetId =
          (input.targetIds && input.targetIds[0]) ||
          targetFromTargets ||
          safeStr(decodedInput.itemId);
        if (!targetId) {
          return { notice: { message: "No manga selected.", tone: "warning" } };
        }
        const testReadFloorRaw = decodedInput.testReadFloor;
        const testReadFloor =
          typeof testReadFloorRaw === "number" && isFinite(testReadFloorRaw)
            ? testReadFloorRaw
            : undefined;
        const summary = await runScan(caye, context, {
          isScheduled: false,
          singleItemId: targetId,
          rawTrigger: safeStr(decodedInput.trigger),
          ...(testReadFloor !== undefined ? { testReadFloor } : {}),
        });
        return { kind: "text", text: summary.message };
      }

      if (actionId === ACTION_CHECK || !actionId) {
        const raw = (decodeValue(input?.input) || {}) as Record<string, unknown>;
        const rawTrigger = safeStr(raw.trigger);
        const isScheduled = rawTrigger === "schedule";
        const summary = await runScan(caye, context, { isScheduled, rawTrigger });
        return { kind: "text", text: summary.message };
      }

      return { kind: "text", text: `Unknown action: ${actionId}` };
    },
  },
});
