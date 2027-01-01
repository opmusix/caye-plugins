const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

/**
 * Formats a timestamp using the user's custom pattern (default "MMM DD, YYYY HH:MM AM/PM")
 * and 12h/24h toggle. Handles `:MM` as minutes safely even alongside `MM` month tokens.
 */
export function formatDateTime(tsMs: number, pattern: string, use24Hour: boolean): string {
  const d = new Date(tsMs);
  const yearFull = String(d.getFullYear());
  const yearShort = yearFull.slice(-2);
  const monthShort = MONTHS_SHORT[d.getMonth()];
  const monthNum = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  const hours24 = d.getHours();
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const mins = pad2(d.getMinutes());
  const secs = pad2(d.getSeconds());
  const ampm = hours24 >= 12 ? "PM" : "AM";

  let out = (pattern || "MMM DD, YYYY HH:MM AM/PM").trim();

  // Protect minute/second tokens after colon (e.g. HH:MM or hh:mm) before replacing month MM.
  // Use ASCII placeholders (no control bytes) so compiled bundles stay clean.
  out = out.replace(/(:)\s*(?:MM|mm)\b/g, "$1__UW_MIN__");
  out = out.replace(/(:)\s*(?:SS|ss)\b/g, "$1__UW_SEC__");

  const hasHourToken = /\b(?:HH|hh|H|h)\b/.test(out);

  if (use24Hour) {
    out = out.replace(/\b(?:HH|hh|H|h)\b/g, pad2(hours24));
    out = out.replace(/\s*\b(?:AM\/PM|am\/pm|A|a)\b/g, "");
  } else {
    out = out.replace(/\b(?:HH|hh|H|h)\b/g, pad2(hours12));
    if (/\b(?:AM\/PM|am\/pm)\b/.test(out)) {
      out = out.replace(/\b(?:AM\/PM|am\/pm)\b/g, ampm);
    } else if (/\b(?:A|a)\b/.test(out)) {
      out = out.replace(/\b(?:A|a)\b/g, ampm);
    } else if (hasHourToken) {
      // Only append AM/PM when the pattern actually contains an hour token.
      out = `${out} ${ampm}`;
    }
  }

  out = out
    .replace(/YYYY/g, yearFull)
    .replace(/YY/g, yearShort)
    .replace(/MMM/g, monthShort)
    .replace(/MM/g, monthNum)
    .replace(/DD/g, day)
    .replace(/__UW_MIN__/g, mins)
    .replace(/__UW_SEC__/g, secs)
    .replace(/\s+/g, " ")
    .trim();

  return out;
}

export function localDayKey(tsMs: number): string {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatDayHeading(dayKey: string, pattern: string): string {
  const now = new Date();
  const todayKey = localDayKey(now.getTime());
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yestKey = localDayKey(yest.getTime());
  if (dayKey === todayKey) return "Today";
  if (dayKey === yestKey) return "Yesterday";

  const parts = dayKey.split("-");
  const ts = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).getTime();
  // Strip time portion from the user's pattern for clean day headings
  const dateOnly = (pattern || "MMM DD, YYYY")
    .replace(/\b(?:HH|hh|H|h)\s*:\s*(?:MM|mm)(?:\s*:\s*(?:SS|ss))?(?:\s*(?:AM\/PM|am\/pm|A|a))?/g, "")
    .replace(/\s*(?:AM\/PM|am\/pm)\s*/g, "")
    .replace(/[\s,\-–—]+$/, "")
    .trim();
  return formatDateTime(ts, dateOnly || "MMM DD, YYYY", true);
}
