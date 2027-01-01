import type { SurfaceBridge, TrustedSurfaceHost, Value } from "../caye-types";

export let React: any = undefined;

export function bindReact(runtime: any): void {
  React = runtime;
}

export const OPEN_OVERRIDE_EVENT = "update-watcher:open-override";

export function encodeValue(raw: unknown): Value {
  if (raw === null || raw === undefined) return { kind: "empty" };
  if (typeof raw === "string") return { kind: "text", text: raw };
  if (typeof raw === "number") return isFinite(raw) ? { kind: "number", number: raw } : { kind: "empty" };
  if (typeof raw === "boolean") return { kind: "boolean", boolean: raw };
  if (Array.isArray(raw)) return { kind: "list", list: raw.map(encodeValue) };
  if (typeof raw === "object") {
    const src = raw as Record<string, unknown>;
    const object: Record<string, Value> = {};
    for (const k of Object.keys(src)) {
      if (src[k] !== undefined) object[k] = encodeValue(src[k]);
    }
    return { kind: "object", object };
  }
  return { kind: "text", text: String(raw) };
}

export function decodeValue(value: unknown): any {
  if (!value || typeof value !== "object") return value;
  const v = value as Record<string, unknown>;
  if (typeof v.kind !== "string") return value;
  switch (v.kind) {
    case "empty":
      return undefined;
    case "text":
      return v.text;
    case "number":
      return v.number;
    case "boolean":
      return Boolean(v.boolean);
    case "list":
      return Array.isArray(v.list) ? v.list.map(decodeValue) : [];
    case "object": {
      const out: Record<string, any> = {};
      const obj = (v.object || {}) as Record<string, unknown>;
      for (const k of Object.keys(obj)) out[k] = decodeValue(obj[k]);
      return out;
    }
    default:
      return value;
  }
}

export async function manageCall(bridge: SurfaceBridge, command: string, payload: Record<string, unknown> = {}) {
  const res = await bridge.action("op.update-watcher:manage", encodeValue({ command, ...payload }));
  return decodeValue(res?.value ?? res);
}

export const selectStyle: Record<string, string | number> = {
  background: "var(--card, #18181b)",
  color: "var(--foreground, #f4f4f5)",
  border: "1px solid var(--border, #27272a)",
  borderRadius: "var(--radius-md, 8px)",
  padding: "6px 10px",
  fontSize: 13,
  outline: "none",
};

export const cardBoxStyle: Record<string, string | number> = {
  background: "var(--card, #18181b)",
  border: "1px solid var(--border, #27272a)",
  borderRadius: "var(--radius-lg, 12px)",
  padding: 16,
};

export type Host = TrustedSurfaceHost;
