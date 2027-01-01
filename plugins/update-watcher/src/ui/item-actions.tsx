import { bindReact, OPEN_OVERRIDE_EVENT, React, type Host } from "./shared";

export default function surface(host: Host) {
  bindReact(host.React);
  const { bridge } = host;

  return function UpdateWatcherMenuItem({ context }: { context?: { itemId?: string } }) {
    const itemId = context?.itemId;
    if (!itemId) return null;
    const id: string = itemId;

    function openOverride(e: any) {
      e.preventDefault?.();
      e.stopPropagation?.();
      // Dispatch to root-mounted page modal so closing the dropdown never unmounts the dialog
      const ev = new CustomEvent(OPEN_OVERRIDE_EVENT, { detail: { itemId: id }, cancelable: true });
      const handled = !window.dispatchEvent(ev);
      if (!handled) {
        // Fallback (e.g., mobile where `page` surfaces don't load)
        void bridge.navigate(`/plugins/op.update-watcher?item=${encodeURIComponent(id)}`);
      }
    }

    return (
      <button
        type="button"
        role="menuitem"
        onClick={openOverride}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          width: "100%",
          padding: "6px 12px",
          border: "none",
          borderRadius: 6,
          background: "transparent",
          color: "var(--popover-foreground, var(--foreground, #f4f4f5))",
          fontSize: 14,
          fontWeight: 500,
          lineHeight: "20px",
          textAlign: "left",
          cursor: "pointer",
        }}
        onMouseEnter={(e: any) => {
          e.currentTarget.style.background = "var(--accent, rgba(255,255,255,0.08))";
        }}
        onMouseLeave={(e: any) => {
          e.currentTarget.style.background = "transparent";
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ width: 16, height: 16, flexShrink: 0 }}
        >
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
        <span>Update Watcher</span>
      </button>
    );
  };
}
