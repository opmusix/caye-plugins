import { formatDateTime } from "../datetime";
import { UiCheckbox, UiSelect, UiSwitch } from "./caye-controls";
import { manageCall, React, selectStyle } from "./shared";

const DEFAULT_PILL_STYLE: Record<string, string | number> = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "1px 6px",
  borderRadius: 999,
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: 0.3,
  lineHeight: 1.5,
  background: "rgba(59, 130, 246, 0.15)",
  color: "#60a5fa",
  border: "1px solid rgba(96, 165, 250, 0.35)",
  flexShrink: 0,
  whiteSpace: "nowrap",
};

const LANGUAGE_OPTIONS = [
  { value: "__global__", label: "Use global" },
  { value: "__any__", label: "Any language" },
  { value: "en", label: "English (en)" },
  { value: "ja", label: "Japanese (ja)" },
  { value: "ko", label: "Korean (ko)" },
  { value: "zh", label: "Chinese (zh)" },
  { value: "es", label: "Spanish (es)" },
  { value: "fr", label: "French (fr)" },
  { value: "id", label: "Indonesian (id)" },
  { value: "vi", label: "Vietnamese (vi)" },
  { value: "th", label: "Thai (th)" },
  { value: "pt-br", label: "Portuguese BR (pt-br)" },
  { value: "__custom__", label: "Custom code…" },
];

function stop(e: any) {
  e.stopPropagation();
}

interface Props {
  ui: Record<string, any>;
  bridge: any;
  itemId: string;
  onClose: () => void;
}

export function OverrideForm({ ui, bridge, itemId, onClose }: Props) {
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [data, setData] = React.useState(null as any);
  const [disabled, setDisabled] = React.useState(false);
  const [intervalHours, setIntervalHours] = React.useState("");
  const [useCustomSources, setUseCustomSources] = React.useState(false);
  const [selectedSources, setSelectedSources] = React.useState([] as string[]);
  const [language, setLanguage] = React.useState("__global__");
  const [customLang, setCustomLang] = React.useState("");
  const [scanlator, setScanlator] = React.useState("");
  const [useCustomScanlator, setUseCustomScanlator] = React.useState(false);
  const [decimals, setDecimals] = React.useState("__global__");
  const [unreadMode, setUnreadMode] = React.useState("__global__");
  const [muteNotices, setMuteNotices] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    setLoading(true);
    manageCall(bridge, "getItemOverride", { itemId })
      .then((res: any) => {
        if (!alive) return;
        setData(res);
        const ov = res?.override;
        // Reset ALL form state before applying the loaded override so stale values never leak across items.
        setDisabled(false);
        setIntervalHours("");
        setUseCustomSources(false);
        setSelectedSources((res?.matchedSources || []).map((s: any) => s.source));
        setLanguage("__global__");
        setCustomLang("");
        setScanlator("");
        setUseCustomScanlator(false);
        setDecimals("__global__");
        setUnreadMode("__global__");
        setMuteNotices(false);
        if (ov) {
          setDisabled(Boolean(ov.disabled));
          setIntervalHours(ov.intervalHours !== null && ov.intervalHours !== undefined ? String(ov.intervalHours) : "");
          if (Array.isArray(ov.sources)) {
            setUseCustomSources(true);
            setSelectedSources(ov.sources);
          }
          if (ov.language !== null && ov.language !== undefined) {
            if (ov.language === "") {
              setLanguage("__any__");
            } else if (["en", "ja", "ko", "zh", "es", "fr", "id", "vi", "th", "pt-br"].indexOf(ov.language) !== -1) {
              setLanguage(ov.language);
            } else {
              setLanguage("__custom__");
              setCustomLang(ov.language);
            }
          }
          if (ov.scanlator !== null && ov.scanlator !== undefined) {
            setUseCustomScanlator(true);
            setScanlator(ov.scanlator);
          }
          if (ov.decimals) setDecimals(ov.decimals);
          if (ov.unreadMode) setUnreadMode(ov.unreadMode);
          setMuteNotices(Boolean(ov.muteNotices));
        }
        setLoading(false);
      })
      .catch((err: any) => {
        if (!alive) return;
        setLoading(false);
        void bridge.toast({ message: String(err?.message || "Failed to load overrides."), tone: "error" });
      });
    return () => {
      alive = false;
    };
  }, [itemId]);

  function toggleSource(srcId: string) {
    setSelectedSources((prev: string[]) =>
      prev.indexOf(srcId) !== -1 ? prev.filter((x) => x !== srcId) : prev.concat([srcId])
    );
  }

  async function save() {
    setSaving(true);
    try {
      const rawTrim = intervalHours.trim();
      let parsedInterval: number | null = null;
      if (rawTrim !== "") {
        const num = Number(rawTrim);
        if (!isFinite(num)) {
          await bridge.toast({ message: "Enter a valid interval between 1 and 72 hours.", tone: "error" });
          setSaving(false);
          return;
        }
        parsedInterval = Math.max(1, Math.min(72, Math.round(num)));
      }
      const langVal =
        language === "__global__"
          ? null
          : language === "__any__"
            ? ""
            : language === "__custom__"
              ? customLang.trim().toLowerCase()
              : language;
      await manageCall(bridge, "saveItemOverride", {
        override: {
          itemId,
          disabled,
          intervalHours: parsedInterval,
          sources: useCustomSources ? selectedSources : null,
          language: langVal,
          scanlator: useCustomScanlator ? scanlator.trim() : null,
          decimals: decimals === "__global__" ? null : decimals,
          unreadMode: unreadMode === "__global__" ? null : unreadMode,
          muteNotices,
        },
      });
      await bridge.toast({ message: "Saved per-manga overrides.", tone: "success" });
      onClose();
    } catch (err: any) {
      await bridge.toast({ message: String(err?.message || "Save failed."), tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    setSaving(true);
    try {
      await manageCall(bridge, "resetItemOverride", { itemId });
      await bridge.toast({ message: "Reset to global settings.", tone: "info" });
      onClose();
    } catch (err: any) {
      await bridge.toast({ message: String(err?.message || "Failed to reset overrides."), tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function checkNow() {
    try {
      await bridge.action("op.update-watcher:check-item", { kind: "empty" }, [itemId]);
      await bridge.toast({ message: "Queued check for this manga.", tone: "success" });
      onClose();
    } catch (err: any) {
      await bridge.toast({ message: String(err?.message || "Failed to queue check."), tone: "error" });
    }
  }

  if (loading) {
    return (
      <div style={{ padding: 24, display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
        {ui.Spinner ? <ui.Spinner /> : null}
        <span>Loading overrides…</span>
      </div>
    );
  }

  const st = data?.settings || {};
  const itemState = data?.itemState;
  const matchedSources: any[] = data?.matchedSources || [];
  const lastCheckedText = itemState?.lastCheckedAt
    ? formatDateTime(itemState.lastCheckedAt, st.dateTimeFormat || "MMM DD, YYYY HH:MM AM/PM", Boolean(st.use24Hour))
    : "Never";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, fontSize: 13 }}>
      <div>
        <div style={{ fontSize: 16, fontWeight: 600 }}>{data?.title || "Manga overrides"}</div>
        <div style={{ color: "var(--muted-foreground, #a1a1aa)", fontSize: 12, marginTop: 4 }}>
          Last checked: {lastCheckedText}
          {itemState?.highestSeenNum !== null && itemState?.highestSeenNum !== undefined
            ? ` · Latest seen: Ch. ${itemState.highestSeenNum}`
            : ""}
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span onClick={() => setDisabled(!disabled)} style={{ cursor: "pointer" }}>
          Disable checking for this manga
        </span>
        <span onClick={stop} style={{ display: "inline-flex" }}>
          <UiSwitch ui={ui} checked={disabled} onChange={(checked: boolean) => setDisabled(checked)} ariaLabel="Disable checking for this manga" />
        </span>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span onClick={() => setMuteNotices(!muteNotices)} style={{ cursor: "pointer" }}>
          Mute notifications (still log in Updates)
        </span>
        <span onClick={stop} style={{ display: "inline-flex" }}>
          <UiSwitch ui={ui} checked={muteNotices} onChange={(checked: boolean) => setMuteNotices(checked)} ariaLabel="Mute notifications" />
        </span>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span>Custom check interval (hours, 1–72)</span>
        <input
          type="number"
          min={1}
          max={72}
          placeholder={`Global (${st.intervalHours ? st.intervalHours + "h" : "Manual"})`}
          value={intervalHours}
          onChange={(e: any) => setIntervalHours(e.target.value)}
          onBlur={() => {
            const rawTrim = intervalHours.trim();
            if (rawTrim === "") return;
            const num = Number(rawTrim);
            if (isFinite(num)) {
              setIntervalHours(String(Math.max(1, Math.min(72, Math.round(num)))));
            }
          }}
          style={{ ...selectStyle, width: 150 }}
        />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span onClick={stop} style={{ display: "inline-flex" }}>
            <UiCheckbox
              ui={ui}
              checked={useCustomSources}
              onChange={(checked: boolean) => setUseCustomSources(checked)}
              ariaLabel="Override sources to check for this manga"
            />
          </span>
          <span onClick={() => setUseCustomSources(!useCustomSources)} style={{ cursor: "pointer" }}>
            Override sources to check for this manga
          </span>
        </div>
        {useCustomSources ? (
          <div style={{ paddingLeft: 22, display: "flex", flexDirection: "column", gap: 5 }}>
            {matchedSources.length === 0 ? (
              <span style={{ color: "var(--muted-foreground, #a1a1aa)", fontSize: 12 }}>
                No matched online sources on this manga yet.
              </span>
            ) : (
              matchedSources.map((s: any) => {
                const checked = s.isDefault || selectedSources.indexOf(s.source) !== -1;
                return (
                  <div
                    key={s.source}
                    onClick={() => {
                      if (!s.isDefault) toggleSource(s.source);
                    }}
                    style={{ display: "flex", alignItems: "center", gap: 8, cursor: s.isDefault ? "default" : "pointer" }}
                  >
                    <span onClick={stop} style={{ display: "inline-flex" }}>
                      <UiCheckbox
                        ui={ui}
                        checked={checked}
                        disabled={Boolean(s.isDefault)}
                        onChange={() => toggleSource(s.source)}
                        ariaLabel={`Toggle source ${s.name}`}
                      />
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span>{s.name}</span>
                      {s.isDefault ? <span style={DEFAULT_PILL_STYLE}>Default</span> : null}
                      {s.isDefault ? (
                        <span style={{ color: "var(--muted-foreground, #a1a1aa)", fontSize: 11 }}>always checked</span>
                      ) : null}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        ) : null}
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span>Language override</span>
        <UiSelect
          ui={ui}
          ariaLabel="Language override"
          value={language}
          options={LANGUAGE_OPTIONS.map((opt) =>
            opt.value === "__global__" ? { value: opt.value, label: `Use global (${st.defaultLanguage || "Any"})` } : opt
          )}
          onChange={(value: string) => setLanguage(value)}
        />
      </div>
      {language === "__custom__" ? (
        <input
          type="text"
          placeholder="Language code (e.g. de, it, ru)"
          value={customLang}
          onChange={(e: any) => setCustomLang(e.target.value)}
          style={selectStyle}
        />
      ) : null}

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span onClick={stop} style={{ display: "inline-flex" }}>
            <UiCheckbox
              ui={ui}
              checked={useCustomScanlator}
              onChange={(checked: boolean) => setUseCustomScanlator(checked)}
              ariaLabel="Override scanlator or group filter"
            />
          </span>
          <span onClick={() => setUseCustomScanlator(!useCustomScanlator)} style={{ cursor: "pointer" }}>
            Override scanlator / group filter
          </span>
        </div>
        {useCustomScanlator ? (
          <input
            type="text"
            placeholder="Exact group name (leave empty for any)"
            value={scanlator}
            onChange={(e: any) => setScanlator(e.target.value)}
            style={selectStyle}
          />
        ) : null}
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span>Decimal / split chapters</span>
        <UiSelect
          ui={ui}
          ariaLabel="Decimal and split chapter handling"
          value={decimals}
          options={[
            { value: "__global__", label: `Use global (${st.decimalsMode === "ignore" ? "Ignore" : "Alert"})` },
            { value: "alert", label: "Alert on decimals" },
            { value: "ignore", label: "Ignore decimals" },
          ]}
          onChange={(value: string) => setDecimals(value)}
        />
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span>Unread chapters rule</span>
        <UiSelect
          ui={ui}
          ariaLabel="Unread chapters rule"
          value={unreadMode}
          options={[
            { value: "__global__", label: `Use global (${st.skipUnread ? "Skip if unread" : "Always check"})` },
            { value: "check", label: "Always check even if unread" },
            { value: "skip", label: "Skip when unread" },
          ]}
          onChange={(value: string) => setUnreadMode(value)}
        />
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, marginTop: 6 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <ui.Button size="sm" variant="outline" onClick={() => void checkNow()}>
            Check now
          </ui.Button>
          <ui.Button size="sm" variant="ghost" onClick={() => void reset()} disabled={saving}>
            Reset to global
          </ui.Button>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <ui.Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </ui.Button>
          <ui.Button size="sm" onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </ui.Button>
        </div>
      </div>
    </div>
  );
}
