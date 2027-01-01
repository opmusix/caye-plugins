export type Value =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | { kind: "number"; number: number }
  | { kind: "boolean"; boolean: boolean }
  | { kind: "list"; list: Value[] }
  | { kind: "object"; object: Record<string, Value> };

export interface Context {
  pluginId: string;
  version: string;
  actorId: string;
  connectionId?: string;
  taskId?: string;
  invocationId: string;
  abilities: string[];
  deadline: string;
  config: Record<string, string>;
  shared?: Record<string, string>;
  background?: boolean;
}

export interface ActionInput {
  actionId?: string;
  targetIds?: string[];
  targets?: Array<{ targetId: string; itemId?: string; kindId?: string }>;
  connectionId?: string;
  input?: Value;
  checkpoint?: Value;
}

export interface ActionNotice {
  title?: string;
  message: string;
  tone?: "info" | "success" | "warning" | "error";
}

export interface ActionResult {
  value?: Value;
  notice?: ActionNotice;
  open?: string;
}

export type SQLiteCell = string | number | boolean | null;

export interface SQLiteResult {
  columns: string[];
  rows: SQLiteCell[][];
  truncated: boolean;
}

export interface PluginDBStatement {
  sql: string;
  params?: SQLiteCell[];
}

export interface API {
  register(id: string, provider: { action: { run(context: Context, input: ActionInput): Promise<Value | ActionResult> | Value | ActionResult } }): void;
  log(message: string): Promise<void>;
  sleep(milliseconds: number): Promise<void>;
  notify(notice: ActionNotice): Promise<{ delivered: boolean }>;
  request(operationId: string, input?: { path?: Record<string, string>; query?: Record<string, string | number | boolean>; body?: unknown; ifMatch?: string; idempotencyKey?: string }): Promise<any>;
  task: {
    progress(input: { progress: number; message?: string }): Promise<void>;
    checkpoint(input: { name?: string; phase?: "before" | "after"; effect?: string; data?: Value; progress?: number; message?: string }): Promise<void>;
  };
  channel: {
    publish(input: { channel: string; message: Value }): Promise<void>;
  };
  db: {
    query(input: { sql: string; params?: SQLiteCell[]; scope?: "server" | "person"; limit?: number }): Promise<SQLiteResult>;
    exec(input: { sql: string; params?: SQLiteCell[]; scope?: "server" | "person" }): Promise<{ rowsAffected: number; lastInsertRowId?: number }>;
    transaction(input: { scope?: "server" | "person"; statements: PluginDBStatement[] }): Promise<{ results: Array<{ rowsAffected: number; lastInsertRowId?: number }> }>;
  };
}

export interface SurfaceBridge {
  query(path: string, params?: Record<string, unknown>): Promise<any>;
  action(actionId: string, input?: Value, targetIds?: string[]): Promise<any>;
  navigate(path: string): Promise<void>;
  toast(notice: ActionNotice): Promise<void>;
  channel: {
    subscribe(channel: string): Promise<void>;
  };
  subscribe(listener: (event: { name: string; payload?: any }) => void): () => void;
}

export interface TrustedSurfaceHost<C = any> {
  React: any;
  ui: Record<string, any>;
  bridge: SurfaceBridge;
  context?: C;
  page?: {
    route: string;
    onRoute(cb: (route: string) => void): () => void;
    watch(selector: string, cb: (el: Element) => (() => void) | void): () => void;
  };
}
