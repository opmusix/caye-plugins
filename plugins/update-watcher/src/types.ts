export type PersonalStatus =
  | "in-progress"
  | "paused"
  | "planning"
  | "completed"
  | "dropped"
  | "none";

export type CheckOrder = "rating" | "recent" | "name";
export type NotificationMode = "on" | "off";
export type CollectionFilterMode = "all" | "include" | "exclude";
export type DecimalsMode = "alert" | "ignore";
export type UnreadOverride = "check" | "skip";

export interface GlobalSettings {
  intervalHours: number; // 0 = manual only, else 1..72
  allSources: boolean; // true = all installed manga sources; false = use enabledSourceIds (empty = default source only)
  enabledSourceIds: string[];
  perSourceConcurrency: number; // 1..8, default 2
  perSourceDelayMs: number; // 250..15000, default 1200
  use24Hour: boolean;
  dateTimeFormat: string; // default "MMM DD, YYYY HH:MM AM/PM"
  statuses: PersonalStatus[]; // default ["in-progress"]
  skipFinishedOrCancelled: boolean;
  skipUpcoming: boolean;
  skipUnread: boolean;
  defaultLanguage: string; // e.g. "en", or "" for Any
  decimalsMode: DecimalsMode;
  checkOrder: CheckOrder;
  notificationMode: NotificationMode;
  historyRetentionDays: number; // 0 = forever
  collectionFilterMode: CollectionFilterMode;
  collectionIds: string[];
  debugLogging: boolean;
}

export interface ItemOverride {
  itemId: string;
  disabled: boolean;
  intervalHours: number | null; // null = global, 1..72
  sources: string[] | null; // null = global
  language: string | null; // null = global, "" = any
  scanlator: string | null; // null = use Caye saved filter, "" = any
  decimals: DecimalsMode | null; // null = global
  unreadMode: UnreadOverride | null; // null = global
  muteNotices: boolean;
  updatedAt: number;
}

export interface PluginState {
  baselineCompleted: boolean;
  lastScanAt: number;
  lastAutoRunAt: number;
  lastSummary: ScanSummary | null;
}

export interface SourceInfo {
  id: string;
  name: string;
  orderIndex: number;
}

export interface CollectionInfo {
  id: string;
  name: string;
  count: number;
  isSmart: boolean;
  itemIds: string[];
}

export interface ChapterEntry {
  chapterId: string; // "n:<num>" or "k:<key>"
  num: number | null;
  name: string;
  sources: string[];
}

export interface UpdateLogRow {
  id: number;
  itemId: string;
  title: string;
  artworkId: string;
  detectedAt: number;
  chapters: ChapterEntry[];
  chapterCount: number;
  rangeText: string;
  sources: string[];
  seen: boolean;
  notified: boolean;
}

export interface ScanSummary {
  startedAt: number;
  finishedAt: number;
  status: "completed" | "cancelled" | "partial" | "failed" | "skipped_interval";
  isBaseline: boolean;
  totalLibrary: number;
  eligibleCount: number;
  checkedItems: number;
  checkedSources: number;
  skippedCount: number;
  updatedItems: number;
  newChaptersTotal: number;
  failedChecks: number;
  rateLimitedSources: string[];
  noticesSent: number;
  message: string;
}

export interface SourceCooldown {
  sourceId: string;
  sourceName: string;
  untilMs: number;
  consecutive429: number;
  delayMs: number;
  lastReason: string;
}

export interface LibraryCandidate {
  id: string;
  title: string;
  artworkId: string;
  kindId: string;
  releaseStatus: string;
  personalStatus: string;
  rating: number | null;
  lastPlayedAt: string;
  releasedNumber: number | null;
  completedThrough: number | null;
  completedChildren: number | null;
  unreadCount: number | null; // null = unknown
  collectionIds: string[];
}
