import type { ChapterEntry } from "./types";
import { roundChap } from "./value";

function fmtNum(n: number): string {
  return String(roundChap(n));
}

function isInt(n: number): boolean {
  return Math.floor(n) === n;
}

/**
 * Formats new chapters into compact human-readable ranges:
 *   [21]                              -> "New: Chapter 21"
 *   [21, 22]                          -> "New: Chapter 21~22"
 *   [21..30]                          -> "New: Chapter 21~30"
 *   [21, 21.1]                        -> "New: Chapter 21, 21.1"
 *   [21, 21.1..21.6]                  -> "New: Chapter 21, 21.1~21.6"
 *   [21, 21.1..21.6, 36..40]          -> "New: Chapter 21, 21.1~21.6, 36~40"
 */
export function formatChapterRanges(entries: ChapterEntry[], maxChars = 0): string {
  if (!entries || entries.length === 0) return "";

  const numSeen: Record<string, boolean> = {};
  const nums: number[] = [];
  const labelSeen: Record<string, boolean> = {};
  const labels: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (typeof e.num === "number" && isFinite(e.num)) {
      const r = roundChap(e.num);
      const k = String(r);
      if (!numSeen[k]) {
        numSeen[k] = true;
        nums.push(r);
      }
    } else {
      const lbl = (e.name || "").trim();
      const k = lbl.toLowerCase();
      if (lbl && !labelSeen[k]) {
        labelSeen[k] = true;
        labels.push(lbl);
      }
    }
  }

  nums.sort((a, b) => a - b);

  const tokens: string[] = [];
  let i = 0;
  while (i < nums.length) {
    const start = nums[i];
    if (isInt(start)) {
      let end = start;
      let j = i + 1;
      while (j < nums.length && isInt(nums[j]) && nums[j] === end + 1) {
        end = nums[j];
        j++;
      }
      tokens.push(end > start ? `${fmtNum(start)}~${fmtNum(end)}` : fmtNum(start));
      i = j;
    } else {
      // Group consecutive decimals sharing the same integer part, locking the run's step
      // to the first value's precision (0.1 -> 100 milli, 0.01 -> 10 milli). This keeps
      // runs like 21.1, 21.2 from chaining into 21.11/21.21.
      const baseInt = Math.floor(start);
      const startMilli = Math.round(start * 1000);
      const stepMilli =
        startMilli % 100 === 0 ? 100 : startMilli % 10 === 0 ? 10 : 0;
      let end = start;
      let j = i + 1;
      while (stepMilli > 0 && j < nums.length) {
        const next = nums[j];
        if (isInt(next) || Math.floor(next) !== baseInt) break;
        const diffMilli = Math.round((next - end) * 1000);
        if (diffMilli === stepMilli) {
          end = next;
          j++;
        } else {
          break;
        }
      }
      tokens.push(end > start ? `${fmtNum(start)}~${fmtNum(end)}` : fmtNum(start));
      i = j;
    }
  }

  for (let k = 0; k < labels.length; k++) {
    tokens.push(labels[k]);
  }

  const prefix = nums.length > 0 ? "New: Chapter " : "New: ";
  const full = prefix + tokens.join(", ");
  if (!maxChars || full.length <= maxChars) return full;

  let out = prefix;
  let added = 0;
  for (let t = 0; t < tokens.length; t++) {
    const sep = added === 0 ? "" : ", ";
    const piece = sep + tokens[t];
    if (out.length + piece.length + 5 > maxChars && added > 0) {
      return out + ", ...";
    }
    out += piece;
    added++;
  }
  return out.length > maxChars ? out.slice(0, Math.max(0, maxChars - 3)) + "..." : out;
}
