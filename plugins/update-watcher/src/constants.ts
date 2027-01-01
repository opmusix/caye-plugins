import type { GlobalSettings, PluginState } from "./types";

export const PLUGIN_ID = "op.update-watcher";
export const PROVIDER_ID = "op.update-watcher:watcher";
export const ACTION_CHECK = "op.update-watcher:check";
export const ACTION_CHECK_ITEM = "op.update-watcher:check-item";
export const ACTION_MANAGE = "op.update-watcher:manage";
export const CHANNEL_STATUS = "status";

export const MAX_GLOBAL_IN_FLIGHT = 4; // Leaves 4 headroom slots under Caye's 8-in-flight host cap
export const MAX_NOTICES_PER_HOUR = 10; // Caye hard cap per plugin per user per hour
export const SOFT_DEADLINE_BUFFER_MS = 60_000;
export const DEFAULT_COOLDOWN_SECONDS = 60;
export const MAX_INLINE_WAIT_MS = 90_000;
export const DEFAULT_DATE_FORMAT = "MMM DD, YYYY HH:MM AM/PM";

export const DEFAULT_SETTINGS: GlobalSettings = {
  intervalHours: 6,
  allSources: true,
  enabledSourceIds: [],
  perSourceConcurrency: 2,
  perSourceDelayMs: 1200,
  use24Hour: false,
  dateTimeFormat: DEFAULT_DATE_FORMAT,
  statuses: ["in-progress"],
  skipFinishedOrCancelled: true,
  skipUpcoming: true,
  skipUnread: true,
  defaultLanguage: "en",
  decimalsMode: "alert",
  checkOrder: "rating",
  notificationMode: "on",
  historyRetentionDays: 90,
  collectionFilterMode: "all",
  collectionIds: [],
  debugLogging: false,
};

export function defaultState(): PluginState {
  return {
    baselineCompleted: false,
    lastScanAt: 0,
    lastAutoRunAt: 0,
    lastSummary: null,
  };
}

export function sanitizeSettings(raw: unknown): GlobalSettings {
  const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const bool = (k: string, fb: boolean) => (typeof s[k] === "boolean" ? (s[k] as boolean) : fb);
  const int = (k: string, fb: number, min: number, max: number) => {
    const v = s[k];
    if (typeof v !== "number" || !isFinite(v)) return fb;
    return Math.max(min, Math.min(max, Math.round(v)));
  };
  const strList = (k: string, maxLen = 200): string[] => {
    const v = s[k];
    if (!Array.isArray(v)) return [];
    const seen: Record<string, boolean> = {};
    const out: string[] = [];
    for (let i = 0; i < v.length && out.length < maxLen; i++) {
      const item = typeof v[i] === "string" ? v[i].trim() : "";
      if (item && !seen[item]) {
        seen[item] = true;
        out.push(item);
      }
    }
    return out;
  };

  const validStatuses = ["in-progress", "paused", "planning", "completed", "dropped", "none"];
  const rawStatuses = strList("statuses", 10).filter((st) => validStatuses.indexOf(st) !== -1);
  const rawInterval = int("intervalHours", DEFAULT_SETTINGS.intervalHours, 0, 72);
  const intervalHours = rawInterval === 0 ? 0 : Math.max(1, Math.min(72, rawInterval));

  const checkOrder = s.checkOrder === "recent" || s.checkOrder === "name" ? s.checkOrder : "rating";
  const notificationMode = s.notificationMode === "off" ? "off" : "on";
  const collectionFilterMode =
    s.collectionFilterMode === "include" || s.collectionFilterMode === "exclude"
      ? s.collectionFilterMode
      : "all";
  const decimalsMode = s.decimalsMode === "ignore" ? "ignore" : "alert";

  const retention = int("historyRetentionDays", DEFAULT_SETTINGS.historyRetentionDays, 0, 3650);
  const dateTimeFormat =
    typeof s.dateTimeFormat === "string" && s.dateTimeFormat.trim()
      ? s.dateTimeFormat.trim().slice(0, 64)
      : DEFAULT_DATE_FORMAT;
  const defaultLanguage =
    typeof s.defaultLanguage === "string" ? s.defaultLanguage.trim().toLowerCase().slice(0, 35) : "en";
  const enabledSourceIds = strList("enabledSourceIds", 100);
  // Preserve explicit allSources; older saved configs used an empty enabledSourceIds list as "all".
  const allSources =
    typeof s.allSources === "boolean" ? s.allSources : enabledSourceIds.length === 0;

  return {
    intervalHours,
    allSources,
    enabledSourceIds,
    perSourceConcurrency: int("perSourceConcurrency", DEFAULT_SETTINGS.perSourceConcurrency, 1, 8),
    perSourceDelayMs: int("perSourceDelayMs", DEFAULT_SETTINGS.perSourceDelayMs, 250, 15000),
    use24Hour: bool("use24Hour", DEFAULT_SETTINGS.use24Hour),
    dateTimeFormat,
    statuses: (rawStatuses.length > 0 ? rawStatuses : ["in-progress"]) as GlobalSettings["statuses"],
    skipFinishedOrCancelled: bool("skipFinishedOrCancelled", DEFAULT_SETTINGS.skipFinishedOrCancelled),
    skipUpcoming: bool("skipUpcoming", DEFAULT_SETTINGS.skipUpcoming),
    skipUnread: bool("skipUnread", DEFAULT_SETTINGS.skipUnread),
    defaultLanguage,
    decimalsMode,
    checkOrder,
    notificationMode,
    historyRetentionDays: retention,
    collectionFilterMode,
    collectionIds: strList("collectionIds", 200),
    debugLogging: bool("debugLogging", DEFAULT_SETTINGS.debugLogging),
  };
}
