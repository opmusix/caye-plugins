import { formatDateTime } from "../datetime";
import { manageCall, OPEN_OVERRIDE_EVENT, type Host } from "./shared";

const LANGUAGE_OPTIONS: Array<[string, string]> = [
  ["__global__", "Use global"],
  ["__any__", "Any language"],
  ["en", "English (en)"],
  ["ja", "Japanese (ja)"],
  ["ko", "Korean (ko)"],
  ["zh", "Chinese (zh)"],
  ["es", "Spanish (es)"],
  ["fr", "French (fr)"],
  ["id", "Indonesian (id)"],
  ["vi", "Vietnamese (vi)"],
  ["th", "Thai (th)"],
  ["pt-br", "Portuguese BR (pt-br)"],
  ["__custom__", "Custom code…"],
];

type StyleMap = Record<string, string | number>;

const UNITLESS_PROPS: Record<string, boolean> = {
  opacity: true,
  zIndex: true,
  fontWeight: true,
  lineHeight: true,
  flex: true,
  flexGrow: true,
  flexShrink: true,
  order: true,
  gridRow: true,
  gridColumn: true,
};

function applyStyles(node: HTMLElement, style: StyleMap): void {
  const s = node.style as unknown as Record<string, string>;
  const keys = Object.keys(style);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const val = style[key];
    s[key] = typeof val === "number" ? (UNITLESS_PROPS[key] ? String(val) : `${val}px`) : val;
  }
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  style: StyleMap = {}
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  applyStyles(node, style);
  return node;
}

function text(value: unknown, style: StyleMap = {}): HTMLSpanElement {
  const node = element("span", style);
  node.textContent = String(value === null || value === undefined ? "" : value);
  return node;
}

function clampToast(value: unknown, maxLen = 500): string {
  const clean = String(value === null || value === undefined ? "" : value).trim();
  return clean.length <= maxLen ? clean : clean.slice(0, Math.max(0, maxLen - 1)) + "…";
}

function fieldStyle(): StyleMap {
  return {
    boxSizing: "border-box",
    minWidth: 0,
    fontFamily: "inherit",
    background: "var(--card, #18181b)",
    color: "var(--foreground, #f4f4f5)",
    border: "1px solid var(--border, #27272a)",
    borderRadius: "var(--radius-md, 8px)",
    padding: "6px 10px",
    fontSize: 13,
    lineHeight: "20px",
    outline: "none",
  };
}

function rowStyle(): StyleMap {
  return {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 12,
  };
}

function button(
  label: string,
  variant: "primary" | "outline" | "ghost",
  onClick: () => void
): HTMLButtonElement {
  const node = element("button", {
    fontFamily: "inherit",
    border: variant === "outline" ? "1px solid var(--border, #3f3f46)" : "1px solid transparent",
    borderRadius: "var(--radius-md, 8px)",
    padding: "6px 12px",
    background: variant === "primary" ? "var(--primary, #3b82f6)" : "transparent",
    color: variant === "primary" ? "var(--primary-foreground, #ffffff)" : "var(--foreground, #f4f4f5)",
    fontSize: 13,
    fontWeight: 500,
    lineHeight: "20px",
    cursor: "pointer",
  });
  node.type = "button";
  node.textContent = label;
  node.addEventListener("click", onClick);
  return node;
}

export default function surface(host: Host): () => void {
  const { bridge } = host;
  let overlay: HTMLDivElement | null = null;
  let requestId = 0;

  function closeModal(): void {
    requestId++;
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
  }

  async function openModal(itemId: string): Promise<void> {
    closeModal();
    const currentRequestId = requestId;

    const root = element("div", {
      position: "fixed",
      inset: 0,
      zIndex: 9999,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: 16,
      boxSizing: "border-box",
      background: "rgba(0, 0, 0, 0.65)",
      backdropFilter: "blur(3px)",
    });
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Manga overrides");

    const panel = element("div", {
      width: "100%",
      maxWidth: 460,
      maxHeight: "90vh",
      overflowY: "auto",
      boxSizing: "border-box",
      background: "var(--popover, var(--card, #18181b))",
      color: "var(--foreground, #f4f4f5)",
      border: "1px solid var(--border, #27272a)",
      borderRadius: "var(--radius-lg, 12px)",
      padding: 20,
      boxShadow: "0 20px 50px rgba(0, 0, 0, 0.55)",
    });

    const header = element("div", {
      display: "flex",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: 12,
      marginBottom: 14,
    });
    const heading = element("h2", {
      margin: 0,
      minWidth: 0,
      flex: 1,
      overflowWrap: "anywhere",
      fontSize: 16,
      fontWeight: 600,
      lineHeight: "24px",
    });
    heading.textContent = "Manga overrides";
    const closeButton = button("×", "ghost", closeModal);
    closeButton.setAttribute("aria-label", "Close overrides");
    applyStyles(closeButton, { fontSize: 20, lineHeight: "20px", padding: "2px 8px", flexShrink: 0 });
    header.append(heading, closeButton);

    const content = element("div", {
      display: "flex",
      flexDirection: "column",
      gap: 14,
      fontSize: 13,
    });
    content.append(
      text("Loading overrides…", { padding: 12, color: "var(--muted-foreground, #a1a1aa)" })
    );

    panel.append(header, content);
    root.appendChild(panel);
    root.addEventListener("click", (ev) => {
      if (ev.target === root) closeModal();
    });
    overlay = root;
    document.body.appendChild(root);

    const isStillActive = () => requestId === currentRequestId && overlay === root;

    try {
      const data = await manageCall(bridge, "getItemOverride", { itemId });
      if (!isStillActive()) return;
      while (content.firstChild) content.removeChild(content.firstChild);

      const settings = data?.settings || {};
      const itemState = data?.itemState;
      const matchedSources: Array<{ source: string; name: string; isDefault: boolean }> =
        Array.isArray(data?.matchedSources) ? data.matchedSources : [];
      const override = data?.override;
      const knownLanguages = LANGUAGE_OPTIONS.map((option) => option[0]);
      let language = "__global__";
      let customLanguage = "";
      if (override?.language !== null && override?.language !== undefined) {
        if (override.language === "") language = "__any__";
        else if (knownLanguages.indexOf(override.language) !== -1) language = override.language;
        else {
          language = "__custom__";
          customLanguage = override.language;
        }
      }

      const state = {
        disabled: Boolean(override?.disabled),
        intervalHours:
          override?.intervalHours !== null && override?.intervalHours !== undefined
            ? String(override.intervalHours)
            : "",
        useCustomSources: Array.isArray(override?.sources),
        selectedSources: new Set<string>(
          Array.isArray(override?.sources)
            ? override.sources
            : matchedSources.map((source) => source.source)
        ),
        language,
        customLanguage,
        scanlator: override?.scanlator || "",
        useCustomScanlator: override?.scanlator !== null && override?.scanlator !== undefined,
        decimals: override?.decimals || "__global__",
        unreadMode: override?.unreadMode || "__global__",
        muteNotices: Boolean(override?.muteNotices),
        busy: false,
      };

      heading.textContent = data?.title || "Manga overrides";
      root.setAttribute("aria-label", `Overrides for ${data?.title || "manga"}`);
      const lastChecked = itemState?.lastCheckedAt
        ? formatDateTime(
            itemState.lastCheckedAt,
            settings.dateTimeFormat || "MMM DD, YYYY HH:MM AM/PM",
            Boolean(settings.use24Hour)
          )
        : "Never";
      const metadata = text(`Last checked: ${lastChecked}`, {
        color: "var(--muted-foreground, #a1a1aa)",
        fontSize: 12,
      });
      if (itemState?.highestSeenNum !== null && itemState?.highestSeenNum !== undefined) {
        metadata.textContent += ` · Latest seen: Ch. ${itemState.highestSeenNum}`;
      }
      content.appendChild(metadata);

      function addToggle(
        labelText: string,
        checked: boolean,
        onChange: (value: boolean) => void
      ): HTMLInputElement {
        const label = element("label", { ...rowStyle(), cursor: "pointer" });
        const caption = text(labelText, { cursor: "pointer", flex: 1, minWidth: 0 });
        const input = element("input", {
          width: 18,
          height: 18,
          flexShrink: 0,
          margin: 0,
          accentColor: "var(--primary, #3b82f6)",
          cursor: "pointer",
        });
        input.type = "checkbox";
        input.checked = checked;
        input.setAttribute("aria-label", labelText);
        input.addEventListener("change", () => onChange(input.checked));
        label.append(caption, input);
        content.appendChild(label);
        return input;
      }

      addToggle("Disable checking for this manga", state.disabled, (value) => {
        state.disabled = value;
      });
      addToggle("Mute notifications (still log in Updates)", state.muteNotices, (value) => {
        state.muteNotices = value;
      });

      const intervalRow = element("div", rowStyle());
      intervalRow.appendChild(text("Custom check interval (hours, 1–72)"));
      const interval = element("input", { ...fieldStyle(), width: 150 });
      interval.type = "number";
      interval.min = "1";
      interval.max = "72";
      interval.placeholder = `Global (${settings.intervalHours ? settings.intervalHours + "h" : "Manual"})`;
      interval.value = state.intervalHours;
      interval.addEventListener("input", () => {
        state.intervalHours = interval.value;
      });
      interval.addEventListener("blur", () => {
        const raw = interval.value.trim();
        if (!raw) return;
        const value = Number(raw);
        if (isFinite(value)) {
          state.intervalHours = String(Math.max(1, Math.min(72, Math.round(value))));
          interval.value = state.intervalHours;
        }
      });
      intervalRow.appendChild(interval);
      content.appendChild(intervalRow);

      const sourcesBlock = element("div", { display: "flex", flexDirection: "column", gap: 6 });
      const sourcesToggleRow = element("label", {
        display: "flex",
        alignItems: "center",
        gap: 8,
        cursor: "pointer",
      });
      const sourcesToggle = element("input", {
        width: 16,
        height: 16,
        flexShrink: 0,
        margin: 0,
        accentColor: "var(--primary, #3b82f6)",
        cursor: "pointer",
      });
      sourcesToggle.type = "checkbox";
      sourcesToggle.checked = state.useCustomSources;
      sourcesToggle.setAttribute("aria-label", "Override sources to check for this manga");
      sourcesToggleRow.append(sourcesToggle, text("Override sources to check for this manga"));

      const sourceList = element("div", {
        paddingLeft: 24,
        display: state.useCustomSources ? "flex" : "none",
        flexDirection: "column",
        gap: 6,
      });
      if (matchedSources.length === 0) {
        sourceList.appendChild(
          text("No matched online sources on this manga yet.", {
            color: "var(--muted-foreground, #a1a1aa)",
            fontSize: 12,
          })
        );
      } else {
        for (const source of matchedSources) {
          const sourceRow = element("label", {
            display: "flex",
            alignItems: "center",
            gap: 8,
            cursor: source.isDefault ? "default" : "pointer",
          });
          const sourceInput = element("input", {
            width: 16,
            height: 16,
            flexShrink: 0,
            margin: 0,
            accentColor: "var(--primary, #3b82f6)",
            cursor: source.isDefault ? "default" : "pointer",
          });
          sourceInput.type = "checkbox";
          sourceInput.checked = source.isDefault || state.selectedSources.has(source.source);
          sourceInput.disabled = Boolean(source.isDefault);
          sourceInput.setAttribute("aria-label", `Toggle source ${source.name}`);
          sourceInput.addEventListener("change", () => {
            if (sourceInput.checked) state.selectedSources.add(source.source);
            else state.selectedSources.delete(source.source);
          });
          const sourceInfo = element("span", {
            display: "inline-flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
            minWidth: 0,
          });
          sourceInfo.appendChild(text(source.name));
          if (source.isDefault) {
            sourceInfo.append(
              text("Default", {
                display: "inline-flex",
                alignItems: "center",
                padding: "1px 6px",
                borderRadius: 999,
                background: "rgba(59, 130, 246, 0.15)",
                color: "#60a5fa",
                border: "1px solid rgba(96, 165, 250, 0.35)",
                fontSize: 10,
                fontWeight: 700,
                lineHeight: "15px",
                whiteSpace: "nowrap",
              }),
              text("always checked", {
                color: "var(--muted-foreground, #a1a1aa)",
                fontSize: 11,
              })
            );
          }
          sourceRow.append(sourceInput, sourceInfo);
          sourceList.appendChild(sourceRow);
        }
      }
      sourcesToggle.addEventListener("change", () => {
        state.useCustomSources = sourcesToggle.checked;
        sourceList.style.display = state.useCustomSources ? "flex" : "none";
      });
      sourcesBlock.append(sourcesToggleRow, sourceList);
      content.appendChild(sourcesBlock);

      function makeSelect(
        labelText: string,
        value: string,
        options: Array<[string, string]>,
        onChange: (value: string) => void
      ): void {
        const row = element("div", rowStyle());
        row.appendChild(text(labelText));
        const select = element("select", { ...fieldStyle(), maxWidth: 220 });
        select.setAttribute("aria-label", labelText);
        for (const [optionValue, optionLabel] of options) {
          const option = element("option", {
            background: "var(--card, #18181b)",
            color: "var(--foreground, #f4f4f5)",
          });
          option.value = optionValue;
          option.textContent = optionLabel;
          select.appendChild(option);
        }
        select.value = value;
        select.addEventListener("change", () => onChange(select.value));
        row.appendChild(select);
        content.appendChild(row);
      }

      const languageOptions = LANGUAGE_OPTIONS.map(
        ([value, label]) =>
          [
            value,
            value === "__global__" ? `Use global (${settings.defaultLanguage || "Any"})` : label,
          ] as [string, string]
      );
      const customLanguageInput = element("input", {
        ...fieldStyle(),
        width: "100%",
        display: state.language === "__custom__" ? "block" : "none",
      });
      customLanguageInput.type = "text";
      customLanguageInput.placeholder = "Language code (e.g. de, it, ru)";
      customLanguageInput.value = state.customLanguage;
      customLanguageInput.addEventListener("input", () => {
        state.customLanguage = customLanguageInput.value;
      });
      makeSelect("Language override", state.language, languageOptions, (value) => {
        state.language = value;
        customLanguageInput.style.display = value === "__custom__" ? "block" : "none";
      });
      content.appendChild(customLanguageInput);

      const scanlatorBlock = element("div", { display: "flex", flexDirection: "column", gap: 6 });
      const scanlatorToggleRow = element("label", {
        display: "flex",
        alignItems: "center",
        gap: 8,
        cursor: "pointer",
      });
      const scanlatorToggle = element("input", {
        width: 16,
        height: 16,
        flexShrink: 0,
        margin: 0,
        accentColor: "var(--primary, #3b82f6)",
        cursor: "pointer",
      });
      scanlatorToggle.type = "checkbox";
      scanlatorToggle.checked = state.useCustomScanlator;
      scanlatorToggle.setAttribute("aria-label", "Override scanlator or group filter");
      scanlatorToggleRow.append(scanlatorToggle, text("Override scanlator / group filter"));

      const scanlatorInput = element("input", {
        ...fieldStyle(),
        width: "100%",
        display: state.useCustomScanlator ? "block" : "none",
      });
      scanlatorInput.type = "text";
      scanlatorInput.placeholder = "Exact group name (leave empty for any)";
      scanlatorInput.value = state.scanlator;
      scanlatorInput.addEventListener("input", () => {
        state.scanlator = scanlatorInput.value;
      });
      scanlatorToggle.addEventListener("change", () => {
        state.useCustomScanlator = scanlatorToggle.checked;
        scanlatorInput.style.display = state.useCustomScanlator ? "block" : "none";
      });
      scanlatorBlock.append(scanlatorToggleRow, scanlatorInput);
      content.appendChild(scanlatorBlock);

      makeSelect(
        "Decimal / split chapters",
        state.decimals,
        [
          ["__global__", `Use global (${settings.decimalsMode === "ignore" ? "Ignore" : "Alert"})`],
          ["alert", "Alert on decimals"],
          ["ignore", "Ignore decimals"],
        ],
        (value) => {
          state.decimals = value;
        }
      );

      makeSelect(
        "Unread chapters rule",
        state.unreadMode,
        [
          ["__global__", `Use global (${settings.skipUnread ? "Skip if unread" : "Always check"})`],
          ["check", "Always check even if unread"],
          ["skip", "Skip when unread"],
        ],
        (value) => {
          state.unreadMode = value;
        }
      );

      const footer = element("div", {
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "space-between",
        gap: 8,
        marginTop: 6,
      });
      const leftActions = element("div", { display: "flex", gap: 8 });
      const rightActions = element("div", { display: "flex", gap: 8 });

      function setBusy(busy: boolean, saveLabel = "Save"): void {
        state.busy = busy;
        checkButton.disabled = busy;
        resetButton.disabled = busy;
        saveButton.disabled = busy;
        saveButton.textContent = saveLabel;
      }

      const checkButton = button("Check now", "outline", () => {
        if (state.busy) return;
        void (async () => {
          setBusy(true);
          try {
            await bridge.action("op.update-watcher:check-item", { kind: "empty" }, [itemId]);
            await bridge.toast({ message: "Queued check for this manga.", tone: "success" });
            if (isStillActive()) closeModal();
          } catch (err) {
            await bridge.toast({
              message: clampToast((err as any)?.message || "Failed to queue check."),
              tone: "error",
            });
          } finally {
            setBusy(false);
          }
        })();
      });

      const resetButton = button("Reset to global", "ghost", () => {
        if (state.busy) return;
        void (async () => {
          setBusy(true);
          try {
            await manageCall(bridge, "resetItemOverride", { itemId });
            await bridge.toast({ message: "Reset to global settings.", tone: "info" });
            if (isStillActive()) closeModal();
          } catch (err) {
            await bridge.toast({
              message: clampToast((err as any)?.message || "Failed to reset overrides."),
              tone: "error",
            });
          } finally {
            setBusy(false);
          }
        })();
      });

      const cancelButton = button("Cancel", "ghost", closeModal);

      const saveButton = button("Save", "primary", () => {
        if (state.busy) return;
        void (async () => {
          const rawInterval = state.intervalHours.trim();
          let intervalHours: number | null = null;
          if (rawInterval !== "") {
            const parsed = Number(rawInterval);
            if (!isFinite(parsed)) {
              await bridge.toast({
                message: "Enter a valid interval between 1 and 72 hours.",
                tone: "error",
              });
              return;
            }
            intervalHours = Math.max(1, Math.min(72, Math.round(parsed)));
          }
          const languageValue =
            state.language === "__global__"
              ? null
              : state.language === "__any__"
                ? ""
                : state.language === "__custom__"
                  ? state.customLanguage.trim().toLowerCase()
                  : state.language;

          setBusy(true, "Saving…");
          try {
            await manageCall(bridge, "saveItemOverride", {
              override: {
                itemId,
                disabled: state.disabled,
                intervalHours,
                sources: state.useCustomSources ? Array.from(state.selectedSources) : null,
                language: languageValue,
                scanlator: state.useCustomScanlator ? state.scanlator.trim() : null,
                decimals: state.decimals === "__global__" ? null : state.decimals,
                unreadMode: state.unreadMode === "__global__" ? null : state.unreadMode,
                muteNotices: state.muteNotices,
              },
            });
            await bridge.toast({ message: "Saved per-manga overrides.", tone: "success" });
            if (isStillActive()) closeModal();
          } catch (err) {
            await bridge.toast({
              message: clampToast((err as any)?.message || "Save failed."),
              tone: "error",
            });
          } finally {
            setBusy(false, "Save");
          }
        })();
      });

      leftActions.append(checkButton, resetButton);
      rightActions.append(cancelButton, saveButton);
      footer.append(leftActions, rightActions);
      content.appendChild(footer);
    } catch (err) {
      if (!isStillActive()) return;
      while (content.firstChild) content.removeChild(content.firstChild);
      content.appendChild(
        text("Failed to load overrides.", { color: "var(--destructive, #ef4444)" })
      );
      await bridge.toast({
        message: clampToast((err as any)?.message || "Failed to load overrides."),
        tone: "error",
      });
    }
  }

  function onOpen(event: Event): void {
    const customEvent = event as CustomEvent<{ itemId?: string }>;
    const itemId = customEvent.detail?.itemId;
    if (!itemId) return;
    event.preventDefault();
    void openModal(String(itemId));
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && overlay) closeModal();
  }

  window.addEventListener(OPEN_OVERRIDE_EVENT, onOpen);
  window.addEventListener("keydown", onKeyDown);

  return () => {
    window.removeEventListener(OPEN_OVERRIDE_EVENT, onOpen);
    window.removeEventListener("keydown", onKeyDown);
    closeModal();
  };
}