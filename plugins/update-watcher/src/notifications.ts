import type { API } from "./caye-types";
import {
  deletePendingNotices,
  enqueuePendingNotice,
  loadPendingNotices,
  markUpdatesNotified,
  recordNoticeSent,
  type PendingNoticeRow,
} from "./db";
import { createLogger, type Logger } from "./logger";
import type { GlobalSettings } from "./types";
import { clampStr, errorMessage } from "./value";

export interface SummaryContext {
  totalReadingEligible: number;
  updatedReadingCount: number;
  totalNewChapters: number;
}

export async function flushNotifications(
  caye: API,
  settings: GlobalSettings,
  newEntries: PendingNoticeRow[],
  summaryCtx: SummaryContext | null,
  hasActor: boolean,
  logger?: Logger
): Promise<number> {
  const log = logger || createLogger(caye, Boolean(settings && settings.debugLogging));

  // Persist new entries so pending_notices reflects the updates being accounted for.
  for (const row of newEntries) {
    await enqueuePendingNotice(caye, row);
  }

  const pending = await loadPendingNotices(caye);
  const pendingIds = pending.map((p) => p.itemId);
  const clearAccountedPending = async (): Promise<void> => {
    if (pendingIds.length > 0) await deletePendingNotices(caye, pendingIds);
  };

  const totalNewChapters =
    summaryCtx && summaryCtx.totalNewChapters > 0 ? summaryCtx.totalNewChapters : 0;
  const updatedCount =
    summaryCtx && summaryCtx.updatedReadingCount > 0
      ? summaryCtx.updatedReadingCount
      : pending.length;

  if (
    !hasActor ||
    settings.notificationMode === "off" ||
    totalNewChapters <= 0 ||
    updatedCount <= 0
  ) {
    await clearAccountedPending();
    await log.info(
      "notify",
      `Notifications skipped: hasActor=${hasActor}, mode=${settings.notificationMode}, totalNewChapters=${totalNewChapters}, updatedCount=${updatedCount}, pendingCleared=${pendingIds.length}`
    );
    return 0;
  }

  const title = clampStr(
    `Found ${totalNewChapters} ${totalNewChapters === 1 ? "chapter" : "chapters"}`,
    80
  );
  const message = clampStr(`for ${updatedCount} manga.`, 300);
  let delivered = false;
  let notifyErr = "";
  try {
    const res = await caye.notify({
      title,
      message,
      tone: "success",
    });
    delivered = Boolean(res.delivered);
  } catch (err) {
    notifyErr = errorMessage(err);
  }

  await clearAccountedPending();

  if (delivered) {
    await recordNoticeSent(caye);
    await markUpdatesNotified(caye, pendingIds);
    await log.info(
      "notify",
      `Summary notice sent: delivered=true title="${title}" message="${message}" pendingCleared=${pendingIds.length}`
    );
    return 1;
  }

  await log.warn(
    "notify",
    `Summary notice rejected: delivered=false title="${title}" message="${message}"${notifyErr ? ` error=${notifyErr}` : ""}`
  );
  return 0;
}
