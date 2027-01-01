import type { Value } from "./caye-types";

export function encodeValue(raw: unknown): Value {
  if (raw === null || raw === undefined) return { kind: "empty" };
  if (typeof raw === "string") return { kind: "text", text: raw };
  if (typeof raw === "number") return isFinite(raw) ? { kind: "number", number: raw } : { kind: "empty" };
  if (typeof raw === "boolean") return { kind: "boolean", boolean: raw };
  if (Array.isArray(raw)) return { kind: "list", list: raw.map(encodeValue) };
  if (typeof raw === "object") {
    const src = raw as Record<string, unknown>;
    const object: Record<string, Value> = {};
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (src[k] !== undefined) object[k] = encodeValue(src[k]);
    }
    return { kind: "object", object };
  }
  return { kind: "text", text: String(raw) };
}

export function decodeValue(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const v = value as Record<string, unknown>;
  if (typeof v.kind !== "string") return value;
  switch (v.kind) {
    case "empty":
      return undefined;
    case "text":
      return typeof v.text === "string" ? v.text : "";
    case "number":
      return typeof v.number === "number" ? v.number : 0;
    case "boolean":
      return Boolean(v.boolean);
    case "list":
      return Array.isArray(v.list) ? v.list.map(decodeValue) : [];
    case "object": {
      const src = v.object && typeof v.object === "object" ? (v.object as Record<string, unknown>) : {};
      const out: Record<string, unknown> = {};
      const keys = Object.keys(src);
      for (let i = 0; i < keys.length; i++) out[keys[i]] = decodeValue(src[keys[i]]);
      return out;
    }
    default:
      return value;
  }
}

export function safeStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function safeNum(v: unknown): number | null {
  if (typeof v === "number" && isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.trim());
    if (isFinite(n)) return n;
  }
  return null;
}

export function roundChap(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function errorCode(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  const code = (err as Record<string, unknown>).code;
  return typeof code === "string" ? code.trim().toLowerCase() : "";
}

export function errorMessage(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err.trim();
  if (typeof err === "object") {
    const e = err as Record<string, unknown>;
    if (typeof e.message === "string" && e.message.trim()) return e.message.trim();
    if (typeof e.error === "string" && e.error.trim()) return e.error.trim();
  }
  return String(err);
}

export function isUnsupportedError(err: unknown): boolean {
  const c = errorCode(err);
  if (c === "unsupported" || c === "capability_unsupported") return true;
  const m = errorMessage(err).toLowerCase();
  return m.indexOf("unsupported") !== -1 || m.indexOf("not supported") !== -1;
}

export function isCancelledError(err: unknown): boolean {
  const c = errorCode(err);
  if (c === "cancelled" || c === "canceled" || c === "deadline") return true;
  const m = errorMessage(err).toLowerCase();
  return m.indexOf("cancelled") !== -1 || m.indexOf("canceled") !== -1 || m.indexOf("deadline exceeded") !== -1;
}

export function clampStr(s: string, maxLen: number): string {
  const clean = String(s || "").trim();
  return clean.length <= maxLen ? clean : clean.slice(0, Math.max(0, maxLen - 1)) + "…";
}

export function normKey(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
