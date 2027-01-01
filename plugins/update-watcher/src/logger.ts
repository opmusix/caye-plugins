import type { API } from "./caye-types";
import { appendDebugLog, type DebugLogStage } from "./db";

export interface LogMeta {
  itemId?: string;
  sourceId?: string;
  durationMs?: number | null;
}

export interface Logger {
  readonly enabled: boolean;
  info(stage: DebugLogStage, message: string, meta?: LogMeta): Promise<void>;
  warn(stage: DebugLogStage, message: string, meta?: LogMeta): Promise<void>;
  error(stage: DebugLogStage, message: string, meta?: LogMeta): Promise<void>;
  milestone(stage: DebugLogStage, message: string, meta?: LogMeta): Promise<void>;
}

// Keep well under Caye's 32-call log+notify budget per action (notifications use up to ~11).
const MAX_CAYE_LOG_MIRRORS = 10;
const MAX_ERROR_MIRRORS = 7;
const MAX_CAYE_LOG_CHARS = 980; // Caye caps a single log message at 1024 bytes

function utf8ByteLength(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
        continue;
      }
    }
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : 3;
  }
  return bytes;
}

function truncateUtf8(input: string, maxBytes: number): string {
  if (!input || utf8ByteLength(input) <= maxBytes) return input;
  let bytes = 0;
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    let step = 1;
    let charBytes = 1;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        step = 2;
        charBytes = 4;
      } else if (code > 0x7ff) {
        charBytes = 3;
      }
    } else if (code > 0x7ff) {
      charBytes = 3;
    } else if (code > 0x7f) {
      charBytes = 2;
    }
    if (bytes + charBytes > maxBytes - 3) return out + "...";
    bytes += charBytes;
    out += input.substr(i, step);
    i += step - 1;
  }
  return out;
}

export function createLogger(caye: API, enabled: boolean): Logger {
  let mirrored = 0;
  let errorMirrors = 0;
  let initMilestoneMirrors = 0;

  async function mirror(line: string, kind: "error" | "milestone" | "initMilestone"): Promise<void> {
    // Reserve the final three slots for init milestones.
    if (kind === "error") {
      if (errorMirrors >= MAX_ERROR_MIRRORS || mirrored >= MAX_CAYE_LOG_MIRRORS - 3) return;
    } else if (kind === "milestone" && mirrored >= MAX_CAYE_LOG_MIRRORS - 3) {
      return;
    } else if (kind === "initMilestone") {
      if (initMilestoneMirrors >= 3 || mirrored >= MAX_CAYE_LOG_MIRRORS) return;
      initMilestoneMirrors++;
    }
    if (kind === "error") errorMirrors++;
    mirrored++;
    const lineOut = truncateUtf8(`[update-watcher] ${line}`, MAX_CAYE_LOG_CHARS);
    await caye.log(lineOut).catch(() => {});
  }

  function formatForCayeLog(stage: DebugLogStage, level: string, message: string, meta?: LogMeta): string {
    const dur =
      meta && typeof meta.durationMs === "number" && isFinite(meta.durationMs)
        ? ` (${Math.round(meta.durationMs)}ms)`
        : "";
    const ids: string[] = [];
    if (meta?.itemId) ids.push(`item=${meta.itemId}`);
    if (meta?.sourceId) ids.push(`source=${meta.sourceId}`);
    return `[${stage}] ${level.toUpperCase()}${dur}: ${message}${ids.length > 0 ? ` [${ids.join(" ")}]` : ""}`;
  }

  return {
    enabled,
    async info(stage, message, meta) {
      if (!enabled) return;
      await appendDebugLog(caye, {
        level: "info",
        stage,
        itemId: meta?.itemId,
        sourceId: meta?.sourceId,
        durationMs: meta?.durationMs,
        message,
      });
    },
    async warn(stage, message, meta) {
      // Warnings are always persisted, even when debug logging is off.
      await appendDebugLog(caye, {
        level: "warn",
        stage,
        itemId: meta?.itemId,
        sourceId: meta?.sourceId,
        durationMs: meta?.durationMs,
        message,
      });
    },
    async error(stage, message, meta) {
      // Errors are always persisted and mirrored to caye.log (subject to the mirror budget).
      await appendDebugLog(caye, {
        level: "error",
        stage,
        itemId: meta?.itemId,
        sourceId: meta?.sourceId,
        durationMs: meta?.durationMs,
        message,
      });
      await mirror(formatForCayeLog(stage, "error", message, meta), "error");
    },
    async milestone(stage, message, meta) {
      // Key milestones always mirror to caye.log; DB info rows only when debug is on.
      if (enabled) {
        await appendDebugLog(caye, {
          level: "info",
          stage,
          itemId: meta?.itemId,
          sourceId: meta?.sourceId,
          durationMs: meta?.durationMs,
          message,
        });
      }
      await mirror(
        formatForCayeLog(stage, "info", message, meta),
        stage === "init" ? "initMilestone" : "milestone"
      );
    },
  };
}
