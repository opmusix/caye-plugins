import { React, selectStyle } from "./shared";

type Ui = Record<string, any>;

export interface SelectOption {
  value: string;
  label: string;
}

export function UiSelect(props: {
  ui: Ui;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  style?: Record<string, any>;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const { ui, value, onChange, options, style, ariaLabel, disabled } = props;
  const mergedStyle = { ...selectStyle, ...(style || {}) };
  const canUseCayeSelect = Boolean(
    ui &&
      ui.Select &&
      ui.SelectTrigger &&
      ui.SelectValue &&
      ui.SelectContent &&
      ui.SelectItem
  );
  if (canUseCayeSelect) {
    const current = options.find((opt) => opt.value === value);
    return (
      <ui.Select value={value} onValueChange={(v: any) => onChange(String(v))} disabled={disabled}>
        <ui.SelectTrigger aria-label={ariaLabel} style={mergedStyle} disabled={disabled}>
          <ui.SelectValue>{current ? current.label : value}</ui.SelectValue>
        </ui.SelectTrigger>
        <ui.SelectContent>
          {options.map((opt) => (
            <ui.SelectItem key={opt.value} value={opt.value}>
              {opt.label}
            </ui.SelectItem>
          ))}
        </ui.SelectContent>
      </ui.Select>
    );
  }
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(e: any) => onChange(String(e.target.value))}
      style={mergedStyle}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

export function UiSwitch(props: {
  ui: Ui;
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const { ui, checked, onChange, ariaLabel, disabled } = props;
  if (ui && ui.Switch) {
    return (
      <ui.Switch
        checked={Boolean(checked)}
        onCheckedChange={(v: any) => onChange(Boolean(v))}
        aria-label={ariaLabel}
        disabled={disabled}
      />
    );
  }
  if (ui && ui.Checkbox) {
    return (
      <ui.Checkbox
        checked={Boolean(checked)}
        onCheckedChange={(v: any) => onChange(Boolean(v))}
        aria-label={ariaLabel}
        disabled={disabled}
      />
    );
  }
  return (
    <input
      type="checkbox"
      aria-label={ariaLabel}
      checked={Boolean(checked)}
      disabled={disabled}
      onChange={(e: any) => onChange(Boolean(e.target.checked))}
    />
  );
}

export function UiCheckbox(props: {
  ui: Ui;
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const { ui, checked, onChange, ariaLabel, disabled } = props;
  if (ui && ui.Checkbox) {
    return (
      <ui.Checkbox
        checked={Boolean(checked)}
        onCheckedChange={(v: any) => onChange(Boolean(v))}
        aria-label={ariaLabel}
        disabled={disabled}
      />
    );
  }
  return (
    <input
      type="checkbox"
      aria-label={ariaLabel}
      checked={Boolean(checked)}
      disabled={disabled}
      onChange={(e: any) => onChange(Boolean(e.target.checked))}
    />
  );
}

export function ConfirmDialog(props: {
  ui: Ui;
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const {
    ui,
    open,
    title,
    message,
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    destructive = true,
    busy = false,
    onCancel,
    onConfirm,
  } = props;

  const onCancelRef = React.useRef(onCancel);
  onCancelRef.current = onCancel;
  const busyRef = React.useRef(busy);
  busyRef.current = busy;

  React.useEffect(() => {
    if (!open) return undefined;
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape" && !busyRef.current) {
        ev.preventDefault();
        onCancelRef.current();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const red = destructive ? "#dc2626" : "var(--primary, #3b82f6)";

  return (
    <div
      role="presentation"
      onClick={(e: any) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        background: "rgba(0, 0, 0, 0.65)",
        backdropFilter: "blur(3px)",
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        style={{
          width: "100%",
          maxWidth: 420,
          background: "var(--popover, var(--card, #18181b))",
          color: "var(--foreground, #f4f4f5)",
          border: "1px solid var(--border, #27272a)",
          borderRadius: "var(--radius-lg, 12px)",
          padding: 20,
          boxShadow: "0 20px 50px rgba(0, 0, 0, 0.55)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          fontSize: 13,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>{title}</div>
        <div style={{ color: "var(--muted-foreground, #a1a1aa)", lineHeight: 1.45 }}>{message}</div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          {ui && ui.Button ? (
            <ui.Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>
              {cancelLabel}
            </ui.Button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              style={{
                padding: "6px 12px",
                borderRadius: "var(--radius-md, 8px)",
                border: "1px solid var(--border, #27272a)",
                background: "transparent",
                color: "var(--foreground, #f4f4f5)",
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              {cancelLabel}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            style={{
              padding: "6px 12px",
              borderRadius: "var(--radius-md, 8px)",
              border: `1px solid ${red}`,
              background: red,
              color: "#ffffff",
              fontWeight: 600,
              cursor: busy ? "default" : "pointer",
              opacity: busy ? 0.65 : 1,
              fontSize: 13,
            }}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
