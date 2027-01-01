import { formatDateTime, formatDayHeading, localDayKey } from "../datetime";
import { ConfirmDialog, UiCheckbox, UiSelect, UiSwitch } from "./caye-controls";
import { OverrideForm } from "./override-form";
import { bindReact, cardBoxStyle, decodeValue, encodeValue, manageCall, React, selectStyle, type Host } from "./shared";

const LOG_STAGE_COLORS: Record<string, { bg: string; fg: string }> = {
  INIT: { bg: "rgba(96, 165, 250, 0.14)", fg: "#60a5fa" },
  LIBRARY: { bg: "rgba(167, 139, 250, 0.14)", fg: "#a78bfa" },
  SOURCES: { bg: "rgba(34, 211, 238, 0.14)", fg: "#22d3ee" },
  FETCH: { bg: "rgba(52, 211, 153, 0.14)", fg: "#34d399" },
  DB: { bg: "rgba(251, 191, 36, 0.14)", fg: "#fbbf24" },
  NOTIFY: { bg: "rgba(244, 114, 182, 0.14)", fg: "#f472b6" },
  TEST: { bg: "rgba(251, 146, 60, 0.14)", fg: "#fb923c" },
};

function pillStyle(bg: string, fg: string): Record<string, string | number> {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "1px 6px",
    borderRadius: 999,
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: 0.3,
    lineHeight: 1.5,
    background: bg,
    color: fg,
    border: `1px solid ${fg}33`,
    flexShrink: 0,
    whiteSpace: "nowrap",
  };
}

const GREEN_PILL = pillStyle("rgba(34, 197, 94, 0.14)", "#4ade80");
const AMBER_PILL = pillStyle("rgba(245, 158, 11, 0.15)", "#fbbf24");
const SLATE_PILL = pillStyle("rgba(148, 163, 184, 0.14)", "#94a3b8");
const RED_PILL = pillStyle("rgba(239, 68, 68, 0.16)", "#f87171");
const ORANGE_PILL = pillStyle("rgba(249, 115, 22, 0.16)", "#fb923c");

// Caye app item/title route (verified against live Caye URLs: /items/<itemId>).
function itemRoute(itemId: string): string {
  return `/items/${encodeURIComponent(itemId)}`;
}

// Case-insensitive log search across message, stage, level, item ID, and source ID.
function filterLogs(rows: any[], query: string): any[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r: any) =>
    [r?.message, r?.stage, r?.level, r?.itemId, r?.sourceId]
      .map((v: any) => (v === undefined || v === null ? "" : String(v)))
      .join(" ")
      .toLowerCase()
      .includes(q)
  );
}

function errorDetail(err: any): string {
  const msg = String(err?.message || err || "").trim();
  return msg ? ` (${msg})` : "";
}

function clampText(input: any, maxLen: number): string {
  const clean = String(input === null || input === undefined ? "" : input).trim();
  return clean.length <= maxLen ? clean : clean.slice(0, Math.max(0, maxLen - 1)) + "…";
}

function sanitizeBounded(raw: string, min: number, max: number, fallback: number): number {
  const t = String(raw === null || raw === undefined ? "" : raw).trim();
  if (t === "") return fallback;
  const n = Number(t);
  if (!isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isSettingsDirty(
  candidate: any,
  saved: any,
  drafts: { interval: string; concurrency: string; delay: string }
): boolean {
  if (!candidate || !saved) return false;

  function normalize(value: any, useDrafts: boolean): Record<string, any> {
    const result: Record<string, any> = { ...value };
    if (useDrafts) {
      result.intervalHours = sanitizeBounded(drafts.interval, 0, 72, result.intervalHours);
      result.perSourceConcurrency = sanitizeBounded(
        drafts.concurrency,
        1,
        8,
        result.perSourceConcurrency
      );
      result.perSourceDelayMs = sanitizeBounded(drafts.delay, 250, 15000, result.perSourceDelayMs);
    }
    ["statuses", "enabledSourceIds", "collectionIds"].forEach((key) => {
      if (Array.isArray(result[key])) result[key] = result[key].slice().sort();
    });
    result.defaultLanguage = String(result.defaultLanguage === null || result.defaultLanguage === undefined ? "" : result.defaultLanguage).trim();
    result.dateTimeFormat = String(result.dateTimeFormat === null || result.dateTimeFormat === undefined ? "" : result.dateTimeFormat).trim();
    return result;
  }

  const current = normalize(candidate, true);
  const baseline = normalize(saved, false);
  const keys = Array.from(new Set(Object.keys(current).concat(Object.keys(baseline))));
  return keys.some((key) => JSON.stringify(current[key]) !== JSON.stringify(baseline[key]));
}

function newIdempotencyKey(): string {
  try {
    const c = (globalThis as any).crypto;
    if (c && typeof c.randomUUID === "function") return String(c.randomUUID());
  } catch {
    // fall through to timestamp/random key
  }
  return `uw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function resolveActiveDeviceId(bridge: any): Promise<string> {
  // Bootstrap returns the caller's top-level `deviceId` (documented in Get application bootstrap).
  let boot: any = null;
  try {
    boot = await bridge.query("/bootstrap");
  } catch {
    // probe same-origin endpoint below
  }
  if (!boot) {
    try {
      const res = await fetch("/api/bootstrap", { credentials: "same-origin" });
      if (res.ok) boot = await res.json();
    } catch {
      // fall through to devices lookup
    }
  }
  const bootId = typeof boot?.deviceId === "string" ? boot.deviceId.trim() : "";
  if (bootId) return bootId;

  // Fallback: /devices lists the person's registered devices (no explicit current marker in docs).
  let devices: any = null;
  try {
    const res = await fetch("/api/devices?limit=50", { credentials: "same-origin" });
    if (res.ok) devices = await res.json();
  } catch {
    // try bridge query below
  }
  if (!devices) {
    try {
      devices = await bridge.query("/devices", { limit: 50 });
    } catch {
      // no devices response
    }
  }
  const items: any[] = Array.isArray(devices?.items) ? devices.items : [];
  const usable = items.filter((d) => d && typeof d.id === "string" && d.id.trim() && !d.revoked);
  const active =
    usable.find((d) => d.current === true || d.active === true || d.isCurrent === true) ||
    usable.find((d) => (d.platform === "browser" || d.platform === "desktop") && d.available !== false) ||
    usable.find((d) => d.available !== false) ||
    usable[0];
  if (active) return String(active.id).trim();
  throw new Error(
    "Could not determine the active Caye device (bootstrap returned no deviceId and /devices has no usable device)."
  );
}

async function startCayeSession(payload: {
  itemId: string;
  deviceId: string;
  sourceId: string;
  installmentKey: string;
}): Promise<any> {
  const res = await fetch("/api/sessions", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Caye-Request": "1",
      "Idempotency-Key": newIdempotencyKey(),
    },
    body: JSON.stringify({
      itemId: payload.itemId,
      deviceId: payload.deviceId,
      resume: true,
      extra: { source: payload.sourceId, key: payload.installmentKey },
    }),
  });
  if (!res.ok) {
    let detail = "";
    try {
      const text = await res.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          detail = String(
            parsed?.message || parsed?.error?.message || parsed?.error || parsed?.title || ""
          ).trim();
        } catch {
          detail = text.trim();
        }
      }
    } catch {
      // ignore body read error
    }
    throw new Error(
      `Session start failed (HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}).`
    );
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  const sessionId = data && typeof data.id === "string" ? data.id.trim() : "";
  if (!sessionId) throw new Error("Session start failed (response did not include a session id).");
  return data;
}

function stop(e: any) {
  e.stopPropagation();
}

const STATUS_OPTIONS = [
  { id: "in-progress", label: "Reading" },
  { id: "paused", label: "Paused" },
  { id: "planning", label: "Planning" },
  { id: "completed", label: "Completed" },
  { id: "dropped", label: "Dropped" },
  { id: "none", label: "Untouched" },
];

export default function surface(host: Host) {
  bindReact(host.React);
  const { ui, bridge } = host;

  return function UpdateWatcherSettings() {
    const [view, setView] = React.useState("settings" as "settings" | "updates" | "logs");
    const viewRef = React.useRef(view);
    viewRef.current = view;
    const [loading, setLoading] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [settings, setSettings] = React.useState(null as any);
    const dirtyRef = React.useRef(false);
    const savedSettingsRef = React.useRef(null as any);
    const [hasUnsaved, setHasUnsaved] = React.useState(false);
    const [state, setState] = React.useState(null as any);
    const [sources, setSources] = React.useState([] as any[]);
    const [collections, setCollections] = React.useState([] as any[]);
    const [cooldowns, setCooldowns] = React.useState({} as Record<string, any>);
    const [unseenCount, setUnseenCount] = React.useState(0);
    const [liveProgress, setLiveProgress] = React.useState(null as any);

    // Updates history view state
    const [updates, setUpdates] = React.useState([] as any[]);
    const [updatesLoading, setUpdatesLoading] = React.useState(false);
    const [expandedIds, setExpandedIds] = React.useState({} as Record<number, boolean>);
    const [searchQuery, setSearchQuery] = React.useState("");
    const [unseenOnly, setUnseenOnly] = React.useState(false);
    const [overrideItemId, setOverrideItemId] = React.useState(null as string | null);

    // Logs / diagnostics view state
    const [logs, setLogs] = React.useState([] as any[]);
    const [logsLoading, setLogsLoading] = React.useState(false);
    const [logFilter, setLogFilter] = React.useState("all" as "all" | "warn" | "error");
    const [logSearch, setLogSearch] = React.useState("");
    const [autoScroll, setAutoScroll] = React.useState(true);
    const logFilterRef = React.useRef(logFilter);
    logFilterRef.current = logFilter;
    const logScrollRef = React.useRef(null as any);
    const logRefreshTimerRef = React.useRef(null as any);
    const logRefreshLastRef = React.useRef(0);
    const logPollTimerRef = React.useRef(null as any);
    const [sampleItem, setSampleItem] = React.useState(null as any);
    const [simulateNotice, setSimulateNotice] = React.useState(false);
    const [simBusy, setSimBusy] = React.useState(false);
    const [testItemId, setTestItemId] = React.useState("");
    const [testFromNumber, setTestFromNumber] = React.useState("");
    const [testBusy, setTestBusy] = React.useState(false);
    const [continueBusyId, setContinueBusyId] = React.useState(null as string | null);
    const logReqIdRef = React.useRef(0);

    function closeOverride() {
      setOverrideItemId(null);
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("item");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      } catch {}
    }

    React.useEffect(() => {
      if (!overrideItemId) return;
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") closeOverride();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [overrideItemId]);

    // Draft strings for number inputs so partial typing (e.g. "" or "2" en route to "2000") isn't clamped per keystroke.
    const [intervalDraft, setIntervalDraft] = React.useState("");
    const [concurrencyDraft, setConcurrencyDraft] = React.useState("");
    const [delayDraft, setDelayDraft] = React.useState("");

    React.useEffect(() => {
      if (!settings) return;
      setIntervalDraft(String(settings.intervalHours !== undefined && settings.intervalHours !== null ? settings.intervalHours : ""));
      setConcurrencyDraft(String(settings.perSourceConcurrency !== undefined && settings.perSourceConcurrency !== null ? settings.perSourceConcurrency : ""));
      setDelayDraft(String(settings.perSourceDelayMs !== undefined && settings.perSourceDelayMs !== null ? settings.perSourceDelayMs : ""));
    }, [
      settings && settings.intervalHours,
      settings && settings.perSourceConcurrency,
      settings && settings.perSourceDelayMs,
    ]);

    // Caye-styled confirm dialog state (replaces window.confirm)
    const [confirmState, setConfirmState] = React.useState(
      null as null | {
        title: string;
        message: string;
        confirmLabel?: string;
        destructive?: boolean;
      }
    );
    const confirmResolveRef = React.useRef(null as null | ((result: boolean) => void));

    function askConfirm(opts: {
      title: string;
      message: string;
      confirmLabel?: string;
      destructive?: boolean;
    }): Promise<boolean> {
      return new Promise((resolve) => {
        confirmResolveRef.current = resolve;
        setConfirmState(opts);
      });
    }

    function settleConfirm(result: boolean) {
      const resolve = confirmResolveRef.current;
      confirmResolveRef.current = null;
      setConfirmState(null);
      if (resolve) resolve(result);
    }

    async function loadDashboard(opts?: { preserveSettings?: boolean; silent?: boolean }) {
      const silent = Boolean(opts?.silent);
      if (!silent) setLoading(true);
      try {
        const d = await manageCall(bridge, "getDashboard");
        if (!opts?.preserveSettings && !dirtyRef.current) {
          savedSettingsRef.current = { ...d.settings };
          setSettings(d.settings);
        }
        setState(d.state);
        setSources(d.installedSources || []);
        setCollections(d.collections || []);
        setCooldowns(d.cooldowns || {});
        setUnseenCount(d.unseenCount || 0);
      } catch (err: any) {
        if (!silent) {
          await bridge.toast({ message: String(err?.message || "Failed to load Update Watcher."), tone: "error" });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    }

    async function loadUpdates(onlyUnseen = unseenOnly) {
      setUpdatesLoading(true);
      try {
        const d = await manageCall(bridge, "getUpdates", { unseenOnly: onlyUnseen });
        setUpdates(d.rows || []);
        setUnseenCount(d.unseenCount || 0);
      } catch (err: any) {
        await bridge.toast({ message: String(err?.message || "Failed to load updates."), tone: "error" });
      } finally {
        setUpdatesLoading(false);
      }
    }

    async function loadLogs(filter = logFilter, opts?: { silent?: boolean }) {
      const silent = Boolean(opts?.silent);
      const reqId = ++logReqIdRef.current;
      if (!silent) setLogsLoading(true);
      try {
        const d = await manageCall(bridge, "getLogs", { filter, limit: 300 });
        if (reqId !== logReqIdRef.current) return;
        setLogs(d.rows || []);
        if (d.sampleItem) {
          setSampleItem(d.sampleItem);
          setTestItemId((prev: string) => prev || (d.sampleItem?.itemId || ""));
        } else {
          setSampleItem(null);
        }
      } catch (err: any) {
        if (reqId !== logReqIdRef.current) return;
        if (!silent) {
          await bridge.toast({ message: String(err?.message || "Failed to load logs."), tone: "error" });
        }
      } finally {
        if (!silent && reqId === logReqIdRef.current) setLogsLoading(false);
      }
    }

    function scheduleLogRefresh() {
      if (viewRef.current !== "logs") return;
      const now = Date.now();
      const elapsed = now - logRefreshLastRef.current;
      if (elapsed >= 1000) {
        logRefreshLastRef.current = now;
        void loadLogs(logFilterRef.current, { silent: true });
        return;
      }
      if (logRefreshTimerRef.current) return;
      logRefreshTimerRef.current = setTimeout(() => {
        logRefreshTimerRef.current = null;
        if (viewRef.current !== "logs") return;
        logRefreshLastRef.current = Date.now();
        void loadLogs(logFilterRef.current, { silent: true });
      }, 1000 - elapsed);
    }

    React.useEffect(() => {
      void loadDashboard();
      // Open override dialog directly if navigated from mobile fallback `?item=<id>`
      const params = new URLSearchParams(window.location.search || "");
      const itemParam = params.get("item");
      if (itemParam) setOverrideItemId(itemParam);

      let unsub: (() => void) | null = null;
      bridge.channel.subscribe("status").catch(() => {});
      unsub = bridge.subscribe((ev: any) => {
        if (ev?.name !== "channel" || ev?.payload?.channel !== "status") return;
        const msg = decodeValue(ev.payload.message);
        const evt = msg?.event || msg?.object?.event?.text;
        const text = msg?.message || msg?.object?.message?.text;
        if (evt === "start" || evt === "progress") {
          setLiveProgress(text || "Scanning…");
          if (viewRef.current === "logs") scheduleLogRefresh();
        } else if (evt === "finished") {
          setLiveProgress(null);
          if (logPollTimerRef.current) {
            clearInterval(logPollTimerRef.current);
            logPollTimerRef.current = null;
          }
          if (logRefreshTimerRef.current) {
            clearTimeout(logRefreshTimerRef.current);
            logRefreshTimerRef.current = null;
          }
          void loadDashboard({ preserveSettings: true, silent: true });
          if (viewRef.current === "updates") void loadUpdates();
          else if (viewRef.current === "logs") scheduleLogRefresh();
        }
      });
      return () => {
        if (unsub) unsub();
        if (logRefreshTimerRef.current) {
          clearTimeout(logRefreshTimerRef.current);
          logRefreshTimerRef.current = null;
        }
        const channelApi = bridge.channel as any;
        if (typeof channelApi.unsubscribe === "function") {
          void channelApi.unsubscribe("status");
        }
        if (logPollTimerRef.current) {
          clearInterval(logPollTimerRef.current);
          logPollTimerRef.current = null;
        }
      };
    }, []);

    // Poll Logs every 1500ms only while Logs is visible and a scan is live.
    React.useEffect(() => {
      if (view !== "logs" || !liveProgress) {
        if (logPollTimerRef.current) {
          clearInterval(logPollTimerRef.current);
          logPollTimerRef.current = null;
        }
        return undefined;
      }
      const timer = setInterval(() => {
        if (viewRef.current === "logs") void loadLogs(logFilterRef.current, { silent: true });
      }, 1500);
      logPollTimerRef.current = timer;
      return () => {
        clearInterval(timer);
        if (logPollTimerRef.current === timer) logPollTimerRef.current = null;
      };
    }, [view, Boolean(liveProgress), logFilter]);

    // Clear any pending throttled live refresh when leaving Logs.
    React.useEffect(() => {
      if (view === "logs") return undefined;
      if (logRefreshTimerRef.current) {
        clearTimeout(logRefreshTimerRef.current);
        logRefreshTimerRef.current = null;
      }
      return undefined;
    }, [view]);

    // Auto-scroll Logs to the bottom whenever logs update or Auto-scroll is enabled.
    React.useEffect(() => {
      if (!autoScroll) return;
      const el = logScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, [logs, autoScroll]);

    function recomputeDirty(
      candidate: any,
      draftOverrides?: Partial<{ interval: string; concurrency: string; delay: string }>
    ) {
      const isDirty = isSettingsDirty(candidate, savedSettingsRef.current, {
        interval: draftOverrides?.interval !== undefined ? draftOverrides.interval : intervalDraft,
        concurrency:
          draftOverrides?.concurrency !== undefined ? draftOverrides.concurrency : concurrencyDraft,
        delay: draftOverrides?.delay !== undefined ? draftOverrides.delay : delayDraft,
      });
      dirtyRef.current = isDirty;
      setHasUnsaved(isDirty);
    }

    function patch(
      p: Record<string, unknown>,
      draftOverrides?: Partial<{ interval: string; concurrency: string; delay: string }>
    ) {
      const nextSettings = { ...settings, ...p };
      setSettings(nextSettings);
      recomputeDirty(nextSettings, draftOverrides);
    }

    async function save() {
      setSaving(true);
      try {
        const nextSettings = {
          ...settings,
          intervalHours: sanitizeBounded(intervalDraft, 0, 72, settings.intervalHours),
          perSourceConcurrency: sanitizeBounded(
            concurrencyDraft,
            1,
            8,
            settings.perSourceConcurrency
          ),
          perSourceDelayMs: sanitizeBounded(delayDraft, 250, 15000, settings.perSourceDelayMs),
        };
        const res = await manageCall(bridge, "saveSettings", { settings: nextSettings });
        savedSettingsRef.current = { ...res.settings };
        setSettings(res.settings);
        setIntervalDraft(String(res.settings.intervalHours));
        setConcurrencyDraft(String(res.settings.perSourceConcurrency));
        setDelayDraft(String(res.settings.perSourceDelayMs));
        dirtyRef.current = false;
        setHasUnsaved(false);
        await bridge.toast({ message: "Settings saved.", tone: "success" });
      } catch (err: any) {
        await bridge.toast({ message: String(err?.message || "Failed to save settings."), tone: "error" });
      } finally {
        setSaving(false);
      }
    }

    async function runCheckNow() {
      try {
        await bridge.action("op.update-watcher:check", { kind: "empty" });
        await bridge.toast({ message: "Started manga update check in Tasks.", tone: "success" });
      } catch (err: any) {
        await bridge.toast({ message: String(err?.message || "Failed to start scan."), tone: "error" });
      }
    }

    async function toggleDebugLogging(next: boolean) {
      const prev = Boolean(settings?.debugLogging);
      // Optimistic update without marking other settings dirty.
      setSettings((p: any) => ({ ...p, debugLogging: next }));
      try {
        const res = await manageCall(bridge, "saveSettings", { settings: { debugLogging: next } });
        setSettings((p: any) => ({ ...p, debugLogging: Boolean(res.settings?.debugLogging) }));
        await bridge.toast({
          message: next ? "Debug logging enabled." : "Debug logging disabled.",
          tone: "success",
        });
      } catch (err: any) {
        setSettings((p: any) => ({ ...p, debugLogging: prev }));
        await bridge.toast({
          message: String(err?.message || "Failed to update debug logging."),
          tone: "error",
        });
      }
    }

    function openUpdatesView() {
      setView("updates");
      void loadUpdates(unseenOnly);
    }

    function openLogsView() {
      setView("logs");
      void loadLogs(logFilter);
    }

    function formatLogLine(r: any): string {
      const ts = formatDateTime(Number(r.at) || 0, "YYYY-MM-DD HH:MM:SS", true);
      const stage = String(r.stage || "").toUpperCase();
      const level = String(r.level || "info").toUpperCase();
      const dur =
        typeof r.durationMs === "number" && r.durationMs !== null ? ` (${r.durationMs}ms)` : "";
      const ids = [
        r.itemId ? `item=${r.itemId}` : "",
        r.sourceId ? `source=${r.sourceId}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `[${ts}] [${stage}] [${level}]${dur} ${r.message || ""}${ids ? ` ${ids}` : ""}`;
    }

    function currentLogs(): any[] {
      return filterLogs(logs, logSearch);
    }

    function logsAsText(rows: any[] = currentLogs()): string {
      return rows.map(formatLogLine).join("\n");
    }

    async function copyLogs() {
      const rows = currentLogs();
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(logsAsText(rows));
        } else {
          const textarea = document.createElement("textarea");
          textarea.value = logsAsText(rows);
          textarea.style.position = "fixed";
          textarea.style.opacity = "0";
          document.body.appendChild(textarea);
          textarea.select();
          const copied = document.execCommand("copy");
          document.body.removeChild(textarea);
          if (!copied) throw new Error("Clipboard copy was rejected.");
        }
        await bridge.toast({ message: `Copied ${rows.length} log line(s).`, tone: "success" });
      } catch (err: any) {
        await bridge.toast({ message: String(err?.message || "Failed to copy logs."), tone: "error" });
      }
    }

    function downloadLogs() {
      const rows = currentLogs();
      const text = logsAsText(rows) + (rows.length > 0 ? "\n" : "");
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `update-watcher-${localDayKey(Date.now())}.log`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function clearLogs() {
      const ok = await askConfirm({
        title: "Clear debug logs?",
        message: "Clear all stored debug log entries? This cannot be undone.",
        confirmLabel: "Clear logs",
        destructive: true,
      });
      if (!ok) return;
      try {
        await manageCall(bridge, "clearLogs");
        await loadLogs(logFilter);
        await bridge.toast({ message: "Debug logs cleared.", tone: "info" });
      } catch (err: any) {
        await bridge.toast({ message: String(err?.message || "Failed to clear logs."), tone: "error" });
      }
    }

    async function runSimulateUpdate() {
      setSimBusy(true);
      try {
        const res = await manageCall(bridge, "simulateUpdate", { sendNotice: simulateNotice });
        if (res?.ok) {
          const noticeMsg = simulateNotice
            ? res.noticeDelivered
              ? " and test notice sent"
              : " (test notice was not delivered)"
            : "";
          await bridge.toast({ message: `Simulated update card added${noticeMsg}.`, tone: "success" });
          openUpdatesView();
        } else {
          await bridge.toast({ message: String(res?.error || "Simulation failed."), tone: "error" });
        }
      } catch (err: any) {
        await bridge.toast({ message: String(err?.message || "Simulation failed."), tone: "error" });
      } finally {
        setSimBusy(false);
      }
    }

    async function runRedetectTest() {
      const itemId = testItemId.trim();
      const readUpTo = Number(testFromNumber);
      if (!itemId) {
        await bridge.toast({ message: "Enter an item UUID.", tone: "error" });
        return;
      }
      if (!testFromNumber.trim() || !isFinite(readUpTo) || readUpTo < 0) {
        await bridge.toast({ message: "Enter a chapter number of 0 or greater.", tone: "error" });
        return;
      }
      setTestBusy(true);
      try {
        // Deletes seen chapters strictly above readUpTo and runs a single-item check with testReadFloor=readUpTo,
        // so simulating "read up to chapter 70" detects chapters 71+.
        const res = await manageCall(bridge, "prepareRedetectTest", { itemId, readUpTo });
        if (!res?.ok) {
          await bridge.toast({ message: String(res?.error || "Re-detect preparation failed."), tone: "error" });
          return;
        }
        await bridge.action(
          "op.update-watcher:check-item",
          encodeValue({ testReadFloor: readUpTo }),
          [itemId]
        );
        await bridge.toast({
          message: `Simulated read up to chapter ${readUpTo}: cleared ${Number(res.removedCount || 0)} seen chapter row(s) above it; live re-detect check queued.`,
          tone: "success",
        });
        void loadLogs(logFilterRef.current);
      } catch (err: any) {
        await bridge.toast({ message: String(err?.message || "Re-detect test failed."), tone: "error" });
      } finally {
        setTestBusy(false);
      }
    }

    async function continueReading(row: any) {
      const itemId = String(row?.itemId || "");
      if (!itemId) return;
      const title = row?.title || "Continue";
      const safeTitle = clampText(title, 80);
      setContinueBusyId(itemId);
      let navigated = false;
      const fallback = async (errorMsg?: string) => {
        if (!navigated) {
          try {
            await Promise.resolve(bridge.navigate(itemRoute(itemId)));
          } catch {}
          navigated = true;
        }
        if (errorMsg) {
          await bridge.toast({ title: safeTitle, message: clampText(errorMsg, 500), tone: "error" });
        } else {
          await bridge.toast({ title: safeTitle, message: clampText("Opened manga page.", 500), tone: "info" });
        }
      };
      try {
        let res: any;
        try {
          res = await manageCall(bridge, "resolveContinueChapter", {
            itemId,
            chapters: Array.isArray(row?.chapters) ? row.chapters : [],
            preferredSources: Array.isArray(row?.sources) ? row.sources : [],
          });
        } catch (err: any) {
          await fallback(`Could not resolve the next chapter — opened manga page.${errorDetail(err)}`);
          return;
        }
        if (!res?.ok) {
          await fallback(
            `Could not resolve the next chapter — opened manga page.${
              res?.error ? ` (${String(res.error)})` : ""
            }`
          );
          return;
        }
        if (!res.found || !res.installmentKey || !res.sourceId) {
          await fallback();
          return;
        }
        try {
          const deviceId = await resolveActiveDeviceId(bridge);
          const session = await startCayeSession({
            itemId: String(res.targetItemId || itemId),
            deviceId,
            sourceId: String(res.sourceId),
            installmentKey: String(res.installmentKey),
          });
          await bridge.navigate(`/read/${encodeURIComponent(String(session.id))}`);
          navigated = true;
          await bridge.toast({
            title: safeTitle,
            message: clampText(`Opening ${String(res.chapterLabel || "chapter")} (${String(
              res.sourceName || res.sourceId
            )})`, 500),
            tone: "info",
          });
        } catch (err: any) {
          await fallback(`Could not start the reading session — opened manga page.${errorDetail(err)}`);
        }
      } finally {
        setContinueBusyId(null);
      }
    }

    if (loading || !settings) {
      return (
        <div style={{ padding: 24, display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
          {ui.Spinner ? <ui.Spinner /> : null}
          <span>Loading Update Watcher…</span>
        </div>
      );
    }

    const activePattern = settings.dateTimeFormat || "MMM DD, YYYY HH:MM AM/PM";
    const previewDate = formatDateTime(Date.now(), activePattern, Boolean(settings.use24Hour));
    const showConcurrencyWarning = Number(settings.perSourceConcurrency) > 3;

    const confirmDialog = (
      <ConfirmDialog
        ui={ui}
        open={Boolean(confirmState)}
        title={confirmState?.title || ""}
        message={confirmState?.message || ""}
        confirmLabel={confirmState?.confirmLabel}
        destructive={confirmState?.destructive !== false}
        onCancel={() => settleConfirm(false)}
        onConfirm={() => settleConfirm(true)}
      />
    );

    // ── Logs View ───────────────────────────────────────────────────────────
    if (view === "logs") {
      const debugOn = Boolean(settings.debugLogging);
      const searchActive = logSearch.trim().length > 0;
      const filteredLogs = filterLogs(logs, logSearch);
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 920 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <ui.Button size="sm" variant="outline" onClick={() => setView("settings")}>
                ← Settings
              </ui.Button>
              <div style={{ fontSize: 18, fontWeight: 600 }}>Logs</div>
              <span
                style={
                  debugOn
                    ? { ...GREEN_PILL, fontSize: 11, padding: "2px 8px" }
                    : { ...SLATE_PILL, fontSize: 11, padding: "2px 8px" }
                }
              >
                {debugOn ? "Debug ON" : "Debug OFF"}
              </span>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                <span>Auto-scroll</span>
                <UiSwitch
                  ui={ui}
                  checked={autoScroll}
                  onChange={(checked: boolean) => setAutoScroll(checked)}
                  ariaLabel="Auto-scroll logs"
                />
              </span>
              <UiSelect
                ui={ui}
                ariaLabel="Log filter"
                value={logFilter}
                options={[
                  { value: "all", label: "All" },
                  { value: "warn", label: "Warnings & Errors" },
                  { value: "error", label: "Errors only" },
                ]}
                onChange={(f: string) => {
                  const next = f as "all" | "warn" | "error";
                  setLogFilter(next);
                  void loadLogs(next);
                }}
              />
              <ui.Button size="sm" variant="outline" onClick={() => void loadLogs(logFilter)} disabled={logsLoading}>
                {logsLoading ? "Refreshing…" : "Refresh"}
              </ui.Button>
              <ui.Button size="sm" variant="outline" onClick={() => void copyLogs()}>
                Copy logs
              </ui.Button>
              <ui.Button size="sm" variant="outline" onClick={downloadLogs}>
                Download .log
              </ui.Button>
              <ui.Button size="sm" variant="ghost" onClick={() => void clearLogs()}>
                Clear logs
              </ui.Button>
            </div>
          </div>

          {liveProgress ? (
            <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>Scan status: {liveProgress}</div>
          ) : null}

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <input
              type="text"
              placeholder="Search logs by message, stage, item ID, or source…"
              value={logSearch}
              onChange={(e: any) => setLogSearch(e.target.value)}
              style={selectStyle}
            />
            {searchActive ? (
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                Showing {filteredLogs.length} of {logs.length}
              </div>
            ) : null}
          </div>

          <div style={{ ...cardBoxStyle, padding: 0, overflow: "hidden" }}>
            <div
              ref={logScrollRef}
              style={{
                maxHeight: 460,
                overflowY: "auto",
                padding: "8px 10px",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                fontSize: 12,
                lineHeight: 1.45,
                background: "var(--background, #09090b)",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              {logsLoading && logs.length === 0 ? (
                <div style={{ color: "var(--muted-foreground, #a1a1aa)", padding: 4 }}>Loading logs…</div>
              ) : logs.length === 0 ? (
                <div style={{ color: "var(--muted-foreground, #a1a1aa)", padding: 4 }}>
                  No log entries yet. Enable Debug logging and run a scan, or errors will still appear here.
                </div>
              ) : filteredLogs.length === 0 ? (
                <div style={{ color: "var(--muted-foreground, #a1a1aa)", padding: 4 }}>
                  No log entries match your search.
                </div>
              ) : (
                filteredLogs.map((r: any) => {
                  const level = String(r.level || "info").toLowerCase();
                  const levelPill = level === "error" ? RED_PILL : level === "warn" ? ORANGE_PILL : SLATE_PILL;
                  const stageKey = String(r.stage || "").toUpperCase() || "LOG";
                  const stageColor = LOG_STAGE_COLORS[stageKey] || {
                    bg: "rgba(148, 163, 184, 0.12)",
                    fg: "#94a3b8",
                  };
                  const rowTint =
                    level === "error"
                      ? "rgba(239, 68, 68, 0.09)"
                      : level === "warn"
                        ? "rgba(249, 115, 22, 0.09)"
                        : "transparent";
                  const accent =
                    level === "error"
                      ? "rgba(239, 68, 68, 0.65)"
                      : level === "warn"
                        ? "rgba(249, 115, 22, 0.6)"
                        : "transparent";
                  const ts = formatDateTime(Number(r.at) || 0, "YYYY-MM-DD HH:MM:SS", true);
                  const hasDur = typeof r.durationMs === "number" && r.durationMs !== null;
                  const ids = [
                    r.itemId ? `item=${r.itemId}` : "",
                    r.sourceId ? `source=${r.sourceId}` : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <div
                      key={r.id}
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        flexWrap: "wrap",
                        gap: 6,
                        padding: "4px 8px",
                        borderRadius: 6,
                        background: rowTint,
                        borderLeft: `2px solid ${accent}`,
                      }}
                    >
                      <span style={{ color: "#71717a", fontSize: 11, flexShrink: 0, paddingTop: 1 }}>{ts}</span>
                      <span style={{ ...pillStyle(stageColor.bg, stageColor.fg), marginTop: 1 }}>{stageKey}</span>
                      <span style={{ ...levelPill, marginTop: 1 }}>{level.toUpperCase()}</span>
                      {hasDur ? (
                        <span style={{ color: "#71717a", fontSize: 11, flexShrink: 0, paddingTop: 1 }}>
                          {Number(r.durationMs)}ms
                        </span>
                      ) : null}
                      <span
                        style={{
                          flex: "1 1 240px",
                          minWidth: 0,
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          color:
                            level === "error"
                              ? "#fca5a5"
                              : level === "warn"
                                ? "#fdba74"
                                : "var(--foreground, #e4e4e7)",
                        }}
                      >
                        {r.message || ""}
                        {ids ? (
                          <span style={{ color: "var(--muted-foreground, #a1a1aa)", marginLeft: 6 }}>{ids}</span>
                        ) : null}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {debugOn ? (
            <div style={{ ...cardBoxStyle, display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Testing Tools</div>
                <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)", marginTop: 2 }}>
                  Safe test helpers unlocked because Debug logging is enabled.
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingBottom: 14, borderBottom: "1px solid var(--border, #27272a)" }}>
                <div style={{ fontWeight: 600 }}>Simulate update card</div>
                <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                  Adds a realistic Updates card for today with sample chapters and sources.
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                  <UiCheckbox
                    ui={ui}
                    checked={simulateNotice}
                    onChange={(checked: boolean) => setSimulateNotice(checked)}
                    ariaLabel="Also send test notice"
                  />
                  <span onClick={() => setSimulateNotice(!simulateNotice)} style={{ cursor: "pointer" }}>
                    Also send test notice
                  </span>
                </div>
                <div>
                  <ui.Button size="sm" variant="outline" disabled={simBusy} onClick={() => void runSimulateUpdate()}>
                    {simBusy ? "Simulating…" : "Simulate update card"}
                  </ui.Button>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontWeight: 600 }}>Real live re-detect test</div>
                <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                  Simulates having read up to a chapter: clears locally stored seen chapters strictly above that number, then runs a real single-manga check. Detections are logged in Updates and a real notice is sent if notifications are enabled. For example, entering 70 checks chapters 71 and above. It does NOT modify your Caye read progress.
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 280px", fontSize: 12 }}>
                    <span>
                      Item UUID{sampleItem?.title ? ` (sample: ${sampleItem.title})` : ""}
                    </span>
                    <input
                      type="text"
                      value={testItemId}
                      onChange={(e: any) => setTestItemId(e.target.value)}
                      placeholder="Manga item UUID"
                      style={{ ...selectStyle, width: "100%" }}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, width: 190, fontSize: 12 }}>
                    <span>Simulate read up to chapter #</span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={testFromNumber}
                      onChange={(e: any) => setTestFromNumber(e.target.value)}
                      placeholder="e.g. 70"
                      style={{ ...selectStyle, width: "100%" }}
                    />
                  </label>
                  <ui.Button
                    size="sm"
                    variant="outline"
                    disabled={testBusy}
                    onClick={() => void runRedetectTest()}
                  >
                    {testBusy ? "Running…" : "Clear & Check Now"}
                  </ui.Button>
                </div>
              </div>
            </div>
          ) : null}
          {confirmDialog}
        </div>
      );
    }

    // ── Updates History View ────────────────────────────────────────────────
    if (view === "updates") {
      const q = searchQuery.trim().toLowerCase();
      const filtered = q ? updates.filter((r: any) => String(r.title || "").toLowerCase().indexOf(q) !== -1) : updates;

      const groups: Array<{ dayKey: string; heading: string; rows: any[] }> = [];
      const groupMap: Record<string, { dayKey: string; heading: string; rows: any[] }> = {};
      for (const row of filtered) {
        const dk = localDayKey(row.detectedAt);
        if (!groupMap[dk]) {
          groupMap[dk] = { dayKey: dk, heading: formatDayHeading(dk, activePattern), rows: [] };
          groups.push(groupMap[dk]);
        }
        groupMap[dk].rows.push(row);
      }

      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 820 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <ui.Button size="sm" variant="outline" onClick={() => setView("settings")}>
                ← Settings
              </ui.Button>
              <div style={{ fontSize: 18, fontWeight: 600 }}>Updates</div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <ui.Button
                size="sm"
                variant={unseenOnly ? "secondary" : "outline"}
                onClick={() => {
                  const next = !unseenOnly;
                  setUnseenOnly(next);
                  void loadUpdates(next);
                }}
              >
                {unseenOnly ? "Showing: Unread" : "Showing: All"}
              </ui.Button>
              <ui.Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    await manageCall(bridge, "markAllSeen");
                    void loadUpdates(unseenOnly);
                  } catch (err: any) {
                    await bridge.toast({ message: String(err?.message || "Failed to mark updates seen."), tone: "error" });
                  }
                }}
              >
                Mark all seen
              </ui.Button>
              <ui.Button size="sm" variant="outline" disabled={Boolean(liveProgress)} onClick={() => void runCheckNow()}>
                Check now
              </ui.Button>
              <ui.Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const ok = await askConfirm({
                    title: "Clear Updates history?",
                    message: "Clear all saved Updates history? This cannot be undone.",
                    confirmLabel: "Clear history",
                    destructive: true,
                  });
                  if (!ok) return;
                  try {
                    await manageCall(bridge, "clearUpdates");
                    await loadUpdates(unseenOnly);
                  } catch (err: any) {
                    await bridge.toast({
                      message: String(err?.message || "Failed to clear Updates history."),
                      tone: "error",
                    });
                  }
                }}
              >
                Clear history
              </ui.Button>
            </div>
          </div>

          <input
            type="text"
            placeholder="Filter updates by manga title…"
            value={searchQuery}
            onChange={(e: any) => setSearchQuery(e.target.value)}
            style={selectStyle}
          />

          {updatesLoading ? (
            <div style={{ padding: 20, fontSize: 13, color: "var(--muted-foreground, #a1a1aa)" }}>Loading updates…</div>
          ) : groups.length === 0 ? (
            <div style={{ ...cardBoxStyle, color: "var(--muted-foreground, #a1a1aa)", fontSize: 13 }}>
              No updates recorded yet.
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.dayKey} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "var(--muted-foreground, #a1a1aa)", marginTop: 4 }}>
                  {g.heading}
                </div>
                {g.rows.map((row: any) => {
                  const isOpen = Boolean(expandedIds[row.id]);
                  const coverHref = itemRoute(row.itemId);
                  const chLabel = row.chapterCount === 1 ? "1 chapter found" : `${row.chapterCount} chapters found`;
                  const toggle = () =>
                    setExpandedIds((prev: Record<number, boolean>) => ({ ...prev, [row.id]: !prev[row.id] }));

                  return (
                    <div
                      key={row.id}
                      onClick={toggle}
                      style={{
                        ...cardBoxStyle,
                        padding: 0,
                        overflow: "hidden",
                        cursor: "pointer",
                      }}
                    >
                      <div
                        onClick={(e: any) => {
                          e.stopPropagation();
                          toggle();
                        }}
                        style={{ display: "flex", alignItems: "center", gap: 14, padding: "10px 14px 12px 12px" }}
                      >
                        <a
                          href={coverHref}
                          aria-label={`Open ${row.title || "title"}`}
                          title={row.title || undefined}
                          onClick={(e: any) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void bridge.navigate(coverHref);
                          }}
                          style={{
                            flexShrink: 0,
                            display: "block",
                            borderRadius: 6,
                            overflow: "hidden",
                            lineHeight: 0,
                            textDecoration: "none",
                          }}
                        >
                          {row.artworkId ? (
                            <img
                              src={`/api/artifacts/${encodeURIComponent(row.artworkId)}`}
                              alt=""
                              style={{ width: 46, height: 66, objectFit: "cover", display: "block" }}
                              onError={(e: any) => {
                                e.currentTarget.style.display = "none";
                              }}
                            />
                          ) : (
                            <div
                              style={{
                                width: 46,
                                height: 66,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                background: "var(--muted, #27272a)",
                                fontWeight: 600,
                                fontSize: 18,
                              }}
                            >
                              {String(row.title || "?").slice(0, 1).toUpperCase()}
                            </div>
                          )}
                        </a>

                        <div style={{ flex: 1, minWidth: 0, marginRight: 12, display: "flex", flexDirection: "column" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, paddingTop: 2, paddingBottom: 8 }}>
                            <a
                              href={coverHref}
                              onClick={(e: any) => {
                                e.preventDefault();
                                e.stopPropagation();
                                void bridge.navigate(coverHref);
                              }}
                              style={{
                                color: "var(--foreground, #f4f4f5)",
                                fontWeight: 600,
                                fontSize: 14,
                                textDecoration: "none",
                                flex: "0 1 auto",
                                minWidth: 0,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                display: "inline-block",
                                maxWidth: "100%",
                              }}
                            >
                              {row.title}
                            </a>
                            {!row.seen ? (
                              <span style={{ ...GREEN_PILL, fontSize: 10, padding: "1px 7px" }}>NEW</span>
                            ) : null}
                          </div>

                          <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                            {chLabel}
                          </div>
                        </div>

                        <div style={{ flexShrink: 0, marginRight: 8 }}>
                          <ui.Button
                            size="sm"
                            disabled={continueBusyId === row.itemId}
                            onClick={(e: any) => {
                              e.stopPropagation();
                              void continueReading(row);
                            }}
                          >
                            {continueBusyId === row.itemId ? "Opening…" : "Continue"}
                          </ui.Button>
                        </div>

                        <ui.Button
                          type="button"
                          aria-expanded={isOpen}
                          aria-label={isOpen ? "Collapse details" : "Expand details"}
                          size="sm"
                          variant="ghost"
                          onClick={(e: any) => {
                            e.stopPropagation();
                            toggle();
                          }}
                          style={{ flexShrink: 0, fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}
                        >
                          {isOpen ? "▲" : "▼"}
                        </ui.Button>
                      </div>

                      {isOpen ? (
                        <div
                          style={{
                            borderTop: "1px solid var(--border, #27272a)",
                            padding: "10px 14px 12px 14px",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                            fontSize: 13,
                          }}
                        >
                          {String(row.rangeText || "").trim().toLowerCase().startsWith("new:") ? (
                            <div style={{ fontWeight: 500, color: "#4ade80" }}>{row.rangeText}</div>
                          ) : (
                            <div style={{ fontWeight: 500 }}>{row.rangeText}</div>
                          )}
                          <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                            {Array.isArray(row.sources) && row.sources.length === 1 ? "Source:" : "Sources:"} {Array.isArray(row.sources) && row.sources.length > 0 ? row.sources.join(", ") : "—"}
                            {" · "}
                            First spotted: {formatDateTime(row.detectedAt, activePattern, Boolean(settings.use24Hour))}
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 2 }}>
                            {!row.seen ? (
                              <ui.Button
                                size="sm"
                                variant="outline"
                                onClick={async (e: any) => {
                                  e.stopPropagation();
                                  try {
                                    await manageCall(bridge, "markSeen", { id: row.id });
                                    void loadUpdates(unseenOnly);
                                  } catch (err: any) {
                                    await bridge.toast({ message: String(err?.message || "Failed to mark update seen."), tone: "error" });
                                  }
                                }}
                              >
                                Mark seen
                              </ui.Button>
                            ) : null}
                            <ui.Button
                              size="sm"
                              variant="outline"
                              disabled={Boolean(liveProgress)}
                              onClick={async (e: any) => {
                                e.stopPropagation();
                                try {
                                  await bridge.action("op.update-watcher:check-item", { kind: "empty" }, [row.itemId]);
                                  await bridge.toast({ message: `Queued check for ${row.title}.`, tone: "success" });
                                } catch (err: any) {
                                  await bridge.toast({ message: String(err?.message || "Failed to start check."), tone: "error" });
                                }
                              }}
                            >
                              Check now
                            </ui.Button>
                            <ui.Button
                              size="sm"
                              variant="ghost"
                              onClick={(e: any) => {
                                e.stopPropagation();
                                setOverrideItemId(row.itemId);
                              }}
                            >
                              Overrides
                            </ui.Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ))
          )}

          {overrideItemId ? (
            <div
              role="dialog"
              aria-modal="true"
              onClick={(e: any) => {
                if (e.target === e.currentTarget) closeOverride();
              }}
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 9999,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
                background: "rgba(0, 0, 0, 0.65)",
              }}
            >
              <div
                style={{
                  width: "100%",
                  maxWidth: 460,
                  maxHeight: "90vh",
                  overflowY: "auto",
                  background: "var(--popover, var(--card, #18181b))",
                  border: "1px solid var(--border, #27272a)",
                  borderRadius: "var(--radius-lg, 12px)",
                  padding: 20,
                }}
              >
                <OverrideForm ui={ui} bridge={bridge} itemId={overrideItemId} onClose={closeOverride} />
              </div>
            </div>
          ) : null}
          {confirmDialog}
        </div>
      );
    }

    // ── Global Settings View ────────────────────────────────────────────────
    const allSourcesSelected = Boolean(settings.allSources);
    const enabledSourceIds: string[] = Array.isArray(settings.enabledSourceIds) ? settings.enabledSourceIds : [];
    const isSourceChecked = (id: string) =>
      allSourcesSelected || enabledSourceIds.indexOf(id) !== -1;

    function toggleSource(id: string) {
      if (allSourcesSelected) {
        // Unchecking while "all sources" is active converts to an explicit list.
        patch({
          allSources: false,
          enabledSourceIds: sources.map((s: any) => s.id).filter((x: any) => x !== id),
        });
      } else if (enabledSourceIds.indexOf(id) !== -1) {
        // Unchecking the last box leaves an explicit empty list (default source only).
        patch({ allSources: false, enabledSourceIds: enabledSourceIds.filter((x: string) => x !== id) });
      } else {
        patch({ allSources: false, enabledSourceIds: enabledSourceIds.concat([id]) });
      }
    }

    function selectAllSources() {
      patch({ allSources: true, enabledSourceIds: [] });
    }

    function selectDefaultSourceOnly() {
      patch({ allSources: false, enabledSourceIds: [] });
    }

    function toggleStatus(stId: string) {
      const cur: string[] = settings.statuses || [];
      if (cur.indexOf(stId) !== -1) {
        if (cur.length <= 1) return; // keep at least one status active
        patch({ statuses: cur.filter((x) => x !== stId) });
      } else {
        patch({ statuses: cur.concat([stId]) });
      }
    }

    function toggleCollection(colId: string) {
      const cur: string[] = settings.collectionIds || [];
      patch({
        collectionIds: cur.indexOf(colId) !== -1 ? cur.filter((x) => x !== colId) : cur.concat([colId]),
      });
    }

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 820, fontSize: 13 }}>
        {/* Header bar */}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ flex: "1 1 260px", minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div style={{ fontSize: 18, fontWeight: 600 }}>Update Watcher</div>
              {hasUnsaved ? (
                <span style={{ ...AMBER_PILL, fontSize: 11, padding: "2px 8px" }}>
                  Unsaved changes
                </span>
              ) : null}
            </div>
            <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)", marginTop: 2, overflowWrap: "anywhere" }}>
              {liveProgress
                ? liveProgress
                : state?.lastSummary?.message
                  ? `${state.lastSummary.message} (${formatDateTime(state.lastSummary.finishedAt, activePattern, Boolean(settings.use24Hour))})`
                  : state?.baselineCompleted
                    ? "Ready for update checks."
                    : "First run silently records your current chapters (baseline) before alerting."}
            </div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
            <ui.Button size="sm" variant="outline" onClick={openUpdatesView}>
              {unseenCount > 0 ? `Updates (${unseenCount})` : "Updates"}
            </ui.Button>
            <ui.Button size="sm" variant="outline" onClick={openLogsView}>
              {settings.debugLogging ? "Logs (Debug ON)" : "Logs"}
            </ui.Button>
            <ui.Button size="sm" variant="outline" disabled={Boolean(liveProgress)} onClick={() => void runCheckNow()}>
              Check now
            </ui.Button>
            <ui.Button size="sm" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </ui.Button>
          </div>
        </div>

        {/* Schedule & Concurrency */}
        <div style={{ ...cardBoxStyle, display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Schedule & Pacing</div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, userSelect: "none" }}>
            <div>
              <div>Check interval (hours)</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                0 = Manual only, or 1–72 hours (default 6h)
              </div>
            </div>
            <input
              type="number"
              min={0}
              max={72}
              value={intervalDraft}
              onChange={(e: any) => {
                const value = e.target.value;
                setIntervalDraft(value);
                recomputeDirty(settings, { interval: value });
              }}
              onBlur={() => {
                const val = sanitizeBounded(intervalDraft, 0, 72, settings.intervalHours);
                const draft = String(val);
                setIntervalDraft(draft);
                const drafts = { interval: draft, concurrency: concurrencyDraft, delay: delayDraft };
                if (val !== settings.intervalHours) patch({ intervalHours: val }, drafts);
                else recomputeDirty(settings, drafts);
              }}
              style={{ ...selectStyle, width: 110, userSelect: "text" }}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, userSelect: "none" }}>
              <div>
                <div>Concurrent items per source</div>
                <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                  Default 2 · Hard cap 8
                </div>
              </div>
              <input
                type="number"
                min={1}
                max={8}
                value={concurrencyDraft}
                onChange={(e: any) => {
                  const value = e.target.value;
                  setConcurrencyDraft(value);
                  recomputeDirty(settings, { concurrency: value });
                }}
                onBlur={() => {
                  const val = sanitizeBounded(
                    concurrencyDraft,
                    1,
                    8,
                    settings.perSourceConcurrency
                  );
                  const draft = String(val);
                  setConcurrencyDraft(draft);
                  const drafts = { interval: intervalDraft, concurrency: draft, delay: delayDraft };
                  if (val !== settings.perSourceConcurrency) patch({ perSourceConcurrency: val }, drafts);
                  else recomputeDirty(settings, drafts);
                }}
                style={{ ...selectStyle, width: 110, userSelect: "text" }}
              />
            </div>
            {showConcurrencyWarning ? (
              <div style={{ fontSize: 12, color: "#f97316", lineHeight: 1.4 }}>
                Warning: Update Watcher caps total simultaneous fetches at 4 to stay below Caye's 8-slot host limit. Higher values also increase upstream website rate-limit risk.
              </div>
            ) : null}
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, userSelect: "none" }}>
            <div>
              <div>Delay between requests per source (ms)</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                Automatically slows down temporarily if a site rate-limits you
              </div>
            </div>
            <input
              type="number"
              min={250}
              max={15000}
              step={250}
              value={delayDraft}
              onChange={(e: any) => {
                const value = e.target.value;
                setDelayDraft(value);
                recomputeDirty(settings, { delay: value });
              }}
              onBlur={() => {
                const val = sanitizeBounded(delayDraft, 250, 15000, settings.perSourceDelayMs);
                const draft = String(val);
                setDelayDraft(draft);
                const drafts = { interval: intervalDraft, concurrency: concurrencyDraft, delay: draft };
                if (val !== settings.perSourceDelayMs) patch({ perSourceDelayMs: val }, drafts);
                else recomputeDirty(settings, drafts);
              }}
              style={{ ...selectStyle, width: 110, userSelect: "text" }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span>Check order</span>
            <UiSelect
              ui={ui}
              ariaLabel="Check order"
              value={settings.checkOrder}
              options={[
                { value: "rating", label: "Highest rated first" },
                { value: "recent", label: "Recently read first" },
                { value: "name", label: "Alphabetical" },
              ]}
              onChange={(value: string) => patch({ checkOrder: value })}
            />
          </div>
        </div>

        {/* Sources */}
        <div style={{ ...cardBoxStyle, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Sources to check</div>
            {Object.keys(cooldowns).some((id) => Number(cooldowns[id]?.untilMs || 0) > Date.now()) ? (
              <ui.Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    await manageCall(bridge, "clearCooldowns");
                    await bridge.toast({ message: "Source cooldowns cleared.", tone: "success" });
                    void loadDashboard({ preserveSettings: true, silent: true });
                  } catch (err: any) {
                    await bridge.toast({ message: String(err?.message || "Failed to clear cooldowns."), tone: "error" });
                  }
                }}
              >
                Clear cooldowns
              </ui.Button>
            ) : null}
          </div>
          <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
            Only sources actually matched to a manga are checked — unmatched sources are skipped. Each manga's default/active source is always checked even if unchecked here.
          </div>
          {sources.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>No manga source plugins detected.</div>
          ) : (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <ui.Button
                  size="sm"
                  variant={allSourcesSelected ? "secondary" : "outline"}
                  onClick={selectAllSources}
                >
                  All sources
                </ui.Button>
                <ui.Button
                  size="sm"
                  variant={!allSourcesSelected && enabledSourceIds.length === 0 ? "secondary" : "outline"}
                  onClick={selectDefaultSourceOnly}
                >
                  Default only
                </ui.Button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 8 }}>
                {sources.map((s: any) => {
                  const cd = cooldowns[s.id];
                  const cooling = cd && cd.untilMs > Date.now();
                  const reasonParts: string[] = [];
                  if (cooling) {
                    if (cd.lastReason) reasonParts.push(String(cd.lastReason));
                    if (Number(cd.consecutive429) > 0) reasonParts.push(`${Number(cd.consecutive429)} consecutive rate limit(s)`);
                  }
                  const cooldownTitle = cooling
                    ? `Cooling down${reasonParts.length > 0 ? `: ${reasonParts.join(" · ")}` : ""}`
                    : undefined;
                  return (
                    <div
                      key={s.id}
                      title={cooldownTitle}
                      onClick={() => toggleSource(s.id)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "6px 8px",
                        borderRadius: 6,
                        border: "1px solid var(--border, #27272a)",
                        cursor: "pointer",
                        minWidth: 0,
                      }}
                    >
                      <span onClick={stop} style={{ display: "inline-flex", flexShrink: 0 }}>
                        <UiCheckbox
                          ui={ui}
                          checked={isSourceChecked(s.id)}
                          onChange={() => toggleSource(s.id)}
                          ariaLabel={`Toggle ${s.name}`}
                        />
                      </span>
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {s.name}
                      </span>
                      {cooling ? (
                        <span
                          style={AMBER_PILL}
                          title={`Cooling down${reasonParts.length > 0 ? `: ${reasonParts.join(" · ")}` : ""}`}
                        >
                          Cooling down
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Filtering & Chapter Rules */}
        <div style={{ ...cardBoxStyle, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Statuses & Filters</div>

          <div>
            <div style={{ marginBottom: 6 }}>Personal statuses to check</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {STATUS_OPTIONS.map((opt) => {
                const active = (settings.statuses || []).indexOf(opt.id) !== -1;
                return (
                  <div
                    key={opt.id}
                    onClick={() => toggleStatus(opt.id)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "5px 10px",
                      borderRadius: 999,
                      border: active
                        ? "1px solid var(--primary, #3b82f6)"
                        : "1px solid var(--border, #27272a)",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    <span onClick={stop} style={{ display: "inline-flex" }}>
                      <UiCheckbox
                        ui={ui}
                        checked={active}
                        onChange={() => toggleStatus(opt.id)}
                        ariaLabel={`Toggle status ${opt.label}`}
                      />
                    </span>
                    <span>{opt.label}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span
              onClick={() => patch({ skipFinishedOrCancelled: !settings.skipFinishedOrCancelled })}
              style={{ cursor: "pointer" }}
            >
              Skip finished &amp; cancelled publications
            </span>
            <span onClick={stop} style={{ display: "inline-flex" }}>
              <UiSwitch
                ui={ui}
                checked={Boolean(settings.skipFinishedOrCancelled)}
                onChange={(checked: boolean) => patch({ skipFinishedOrCancelled: checked })}
                ariaLabel="Skip finished and cancelled publications"
              />
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span
              onClick={() => patch({ skipUpcoming: !settings.skipUpcoming })}
              style={{ cursor: "pointer" }}
            >
              Skip upcoming / unreleased titles
            </span>
            <span onClick={stop} style={{ display: "inline-flex" }}>
              <UiSwitch
                ui={ui}
                checked={Boolean(settings.skipUpcoming)}
                onChange={(checked: boolean) => patch({ skipUpcoming: checked })}
                ariaLabel="Skip upcoming or unreleased titles"
              />
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div
              onClick={() => patch({ skipUnread: !settings.skipUnread })}
              style={{ cursor: "pointer" }}
            >
              <div>Skip manga with unread chapters</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                Unknown unread counts are never skipped
              </div>
            </div>
            <span onClick={stop} style={{ display: "inline-flex" }}>
              <UiSwitch
                ui={ui}
                checked={Boolean(settings.skipUnread)}
                onChange={(checked: boolean) => patch({ skipUnread: checked })}
                ariaLabel="Skip manga with unread chapters"
              />
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div>
              <div>Default language fallback</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                Used when a manga has no saved language filter in Caye (tagless sources are always kept)
              </div>
            </div>
            <input
              type="text"
              placeholder="en (blank = Any)"
              value={settings.defaultLanguage}
              onChange={(e: any) => patch({ defaultLanguage: e.target.value })}
              style={{ ...selectStyle, width: 120 }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span>Decimal / split chapters (e.g. 23.1, 23.5)</span>
            <UiSelect
              ui={ui}
              ariaLabel="Decimal and split chapter handling"
              value={settings.decimalsMode}
              options={[
                { value: "alert", label: "Alert on decimals" },
                { value: "ignore", label: "Ignore decimals" },
              ]}
              onChange={(value: string) => patch({ decimalsMode: value })}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span>Collection filter</span>
            <UiSelect
              ui={ui}
              ariaLabel="Collection filter"
              value={settings.collectionFilterMode}
              options={[
                { value: "all", label: "Check all collections" },
                { value: "include", label: "Only selected collections" },
                { value: "exclude", label: "Exclude selected collections" },
              ]}
              onChange={(value: string) => patch({ collectionFilterMode: value })}
            />
          </div>
          {settings.collectionFilterMode !== "all" && collections.length > 0 ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {collections.map((c: any) => {
                const active = (settings.collectionIds || []).indexOf(c.id) !== -1;
                return (
                  <div
                    key={c.id}
                    onClick={() => toggleCollection(c.id)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 9px",
                      borderRadius: 6,
                      border: active
                        ? "1px solid var(--primary, #3b82f6)"
                        : "1px solid var(--border, #27272a)",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    <span onClick={stop} style={{ display: "inline-flex" }}>
                      <UiCheckbox
                        ui={ui}
                        checked={active}
                        onChange={() => toggleCollection(c.id)}
                        ariaLabel={`Toggle collection ${c.name}`}
                      />
                    </span>
                    <span>
                      {c.name} ({c.count})
                    </span>
                  </div>
                );
              })}
            </div>
          ) : settings.collectionFilterMode !== "all" ? (
            <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>No collections found.</div>
          ) : null}
        </div>

        {/* Notifications & Display */}
        <div style={{ ...cardBoxStyle, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Notifications & Date Format</div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div>
              <div>Notifications: {settings.notificationMode === "off" ? "Off" : "On"}</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                Sends a single summary notice when new chapters are found.
              </div>
            </div>
            <span onClick={stop} style={{ display: "inline-flex", flexShrink: 0 }}>
              <UiSwitch
                ui={ui}
                checked={settings.notificationMode !== "off"}
                onChange={(checked: boolean) => patch({ notificationMode: checked ? "on" : "off" })}
                ariaLabel="Notifications"
              />
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div>
              <div>Date / time format</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                Preview: {previewDate}
              </div>
            </div>
            <input
              type="text"
              value={settings.dateTimeFormat}
              onChange={(e: any) => patch({ dateTimeFormat: e.target.value })}
              style={{ ...selectStyle, width: 220 }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span onClick={() => patch({ use24Hour: !settings.use24Hour })} style={{ cursor: "pointer" }}>
              Use 24-hour clock
            </span>
            <span onClick={stop} style={{ display: "inline-flex" }}>
              <UiSwitch
                ui={ui}
                checked={Boolean(settings.use24Hour)}
                onChange={(checked: boolean) => patch({ use24Hour: checked })}
                ariaLabel="Use 24-hour clock"
              />
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span>Keep Updates history for</span>
            <UiSelect
              ui={ui}
              ariaLabel="Updates history retention"
              value={String(settings.historyRetentionDays)}
              options={[
                { value: "30", label: "30 days" },
                { value: "90", label: "90 days" },
                { value: "180", label: "180 days" },
                { value: "0", label: "Forever" },
              ]}
              onChange={(value: string) => patch({ historyRetentionDays: Number(value) })}
            />
          </div>
        </div>

        {/* Diagnostics */}
        <div style={{ ...cardBoxStyle, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Diagnostics</span>
            {settings.debugLogging ? (
              <span style={{ ...GREEN_PILL, fontSize: 11, padding: "2px 8px" }}>Debug ON</span>
            ) : null}
          </div>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
            <div
              onClick={() => void toggleDebugLogging(!settings.debugLogging)}
              style={{ cursor: "pointer" }}
            >
              <div>Debug logging</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground, #a1a1aa)" }}>
                Records detailed step-by-step scan logs and timings in the plugin database. Also unlocks safe test tools inside Logs.
              </div>
            </div>
            <span onClick={stop} style={{ display: "inline-flex", flexShrink: 0, paddingTop: 2 }}>
              <UiSwitch
                ui={ui}
                checked={Boolean(settings.debugLogging)}
                onChange={(checked: boolean) => void toggleDebugLogging(checked)}
                ariaLabel="Debug logging"
              />
            </span>
          </div>
        </div>

        {/* Maintenance */}
        <div style={{ ...cardBoxStyle, display: "flex", flexWrap: "wrap", gap: 8 }}>
          <ui.Button
            size="sm"
            variant="outline"
            onClick={async () => {
              const ok = await askConfirm({
                title: "Reset baseline?",
                message: "Next check will silently re-record all current chapters without alerting.",
                confirmLabel: "Reset baseline",
                destructive: true,
              });
              if (!ok) return;
              try {
                await manageCall(bridge, "resetBaseline");
                await bridge.toast({ message: "Baseline reset.", tone: "info" });
                void loadDashboard();
              } catch (err: any) {
                await bridge.toast({
                  message: String(err?.message || "Failed to reset baseline."),
                  tone: "error",
                });
              }
            }}
          >
            Reset baseline
          </ui.Button>
          <ui.Button
            size="sm"
            variant="outline"
            onClick={async () => {
              const ok = await askConfirm({
                title: "Clear Updates history?",
                message: "Clear all saved Updates history? This cannot be undone.",
                confirmLabel: "Clear history",
                destructive: true,
              });
              if (!ok) return;
              try {
                await manageCall(bridge, "clearUpdates");
                await bridge.toast({ message: "Updates history cleared.", tone: "info" });
                void loadDashboard();
              } catch (err: any) {
                await bridge.toast({
                  message: String(err?.message || "Failed to clear Updates history."),
                  tone: "error",
                });
              }
            }}
          >
            Clear Updates history
          </ui.Button>
          <ui.Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              const ok = await askConfirm({
                title: "Reset settings?",
                message: "Reset all global settings to defaults? This does not clear your Updates history or per-manga overrides.",
                confirmLabel: "Reset settings",
                destructive: true,
              });
              if (!ok) return;
              try {
                const res = await manageCall(bridge, "resetSettings");
                savedSettingsRef.current = { ...res.settings };
                setSettings(res.settings);
                setIntervalDraft(String(res.settings.intervalHours));
                setConcurrencyDraft(String(res.settings.perSourceConcurrency));
                setDelayDraft(String(res.settings.perSourceDelayMs));
                dirtyRef.current = false;
                setHasUnsaved(false);
                await bridge.toast({ message: "Settings reset to defaults.", tone: "info" });
              } catch (err: any) {
                await bridge.toast({
                  message: String(err?.message || "Failed to reset settings."),
                  tone: "error",
                });
              }
            }}
          >
            Reset settings
          </ui.Button>
        </div>

        {overrideItemId ? (
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e: any) => {
              if (e.target === e.currentTarget) closeOverride();
            }}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 9999,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
              background: "rgba(0, 0, 0, 0.65)",
            }}
          >
            <div
              style={{
                width: "100%",
                maxWidth: 460,
                maxHeight: "90vh",
                overflowY: "auto",
                background: "var(--popover, var(--card, #18181b))",
                border: "1px solid var(--border, #27272a)",
                borderRadius: "var(--radius-lg, 12px)",
                padding: 20,
              }}
            >
              <OverrideForm ui={ui} bridge={bridge} itemId={overrideItemId} onClose={closeOverride} />
            </div>
          </div>
        ) : null}
        {confirmDialog}
      </div>
    );
  };
}
