import {
  Check,
  CheckCircle2,
  Copy,
  Globe,
  Info,
  Lock,
  OctagonAlert,
  ShieldCheck,
  TriangleAlert,
  UserCheck,
  X,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { SHELL_COPY, interpolateCopy, truncateIdentifier } from "../protocols/copy-dict";
import type { RegionCode } from "../protocols/types";
import { useTopLayerDialog } from "./top-layer-dialog";

export type SemanticTone = "healthy" | "warning" | "p0" | "pending" | "primary" | "neutral";

export function RegionLockBadge(props: { readonly regionCode: RegionCode }): ReactNode {
  const isCn = props.regionCode === "CN-Region";
  return (
    <span
      className={`region-lock-pill ${isCn ? "region-lock-pill--cn" : "region-lock-pill--global"}`}
    >
      {isCn ? (
        <ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Globe size={16} strokeWidth={1.75} aria-hidden="true" />
      )}
      <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className="mono-code">{props.regionCode}</span>
      <span>{SHELL_COPY.regionIsolationLockedBadge}</span>
    </span>
  );
}

export function DialogRegionLockNotice(props: { readonly regionCode: RegionCode }): ReactNode {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        flexWrap: "wrap",
        padding: "10px 12px",
        borderRadius: "8px",
        backgroundColor: "var(--bg-muted)",
        border: "1px solid var(--border-strong)",
      }}
    >
      <RegionLockBadge regionCode={props.regionCode} />
      <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-secondary)" }}>
        {interpolateCopy(SHELL_COPY.dialogSecondaryRegionLock, {
          region_code: props.regionCode,
        })}
      </span>
    </div>
  );
}

function renderToneIcon(tone: SemanticTone, size = 16): ReactNode {
  if (tone === "p0") return <OctagonAlert size={size} strokeWidth={1.75} aria-hidden="true" />;
  if (tone === "warning")
    return <TriangleAlert size={size} strokeWidth={1.75} aria-hidden="true" />;
  if (tone === "pending") return <UserCheck size={size} strokeWidth={1.75} aria-hidden="true" />;
  if (tone === "healthy") return <CheckCircle2 size={size} strokeWidth={1.75} aria-hidden="true" />;
  if (tone === "neutral") return <Lock size={size} strokeWidth={1.75} aria-hidden="true" />;
  return <Info size={size} strokeWidth={1.75} aria-hidden="true" />;
}

export function StatusBadge(props: {
  readonly tone: SemanticTone;
  readonly code?: string;
  readonly label: string;
}): ReactNode {
  const toneClass =
    props.tone === "neutral" ? "status-badge" : `status-badge status-badge--${props.tone}`;
  return (
    <span className={toneClass}>
      {renderToneIcon(props.tone, 14)}
      {props.code ? <span className="mono-code">{props.code}</span> : null}
      <span>{props.label}</span>
    </span>
  );
}

export function ReadOnlyRoleBadge(): ReactNode {
  return <StatusBadge tone="neutral" label={SHELL_COPY.readOnlyPageBadge} />;
}

export function AlertBanner(props: {
  readonly tone: "p0" | "warning" | "pending" | "healthy" | "neutral";
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}): ReactNode {
  const isAssertive = props.tone === "p0";
  const bannerClass =
    props.tone === "neutral" ? "alert-banner" : `alert-banner alert-banner--${props.tone}`;
  return (
    <div
      className={bannerClass}
      role={isAssertive ? "alert" : "status"}
      aria-live={isAssertive ? "assertive" : "polite"}
    >
      <div style={{ marginTop: "2px", flexShrink: 0 }}>{renderToneIcon(props.tone, 20)}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <p className="alert-title">{props.title}</p>
        <p className="alert-desc">{props.description}</p>
      </div>
      {props.action ? <div style={{ flexShrink: 0 }}>{props.action}</div> : null}
    </div>
  );
}

export function MetricCard(props: {
  readonly title: string;
  readonly valueText: string;
  readonly unit?: string;
  readonly subtitle?: string;
  readonly badge?: ReactNode;
  readonly critical?: boolean;
  readonly footer?: ReactNode;
}): ReactNode {
  return (
    <div className={props.critical ? "surface-card surface-card--p0" : "surface-card"}>
      <div className="metric-card-header">
        <span className="metric-card-title">{props.title}</span>
        {props.badge}
      </div>
      <div>
        <span className="metric-card-reading">{props.valueText}</span>
        {props.unit ? <span className="metric-card-unit">{props.unit}</span> : null}
      </div>
      {props.subtitle ? <div className="metric-card-sub">{props.subtitle}</div> : null}
      {props.footer}
    </div>
  );
}

interface TabsContextValue {
  readonly activeTab: string;
  readonly setActiveTab: (val: string) => void;
}

const TabsContext = createContext<TabsContextValue | null>(null);

export function Tabs(props: {
  readonly defaultValue: string;
  readonly value?: string;
  readonly onValueChange?: (val: string) => void;
  readonly children: ReactNode;
}): ReactNode {
  const [internalVal, setInternalVal] = useState(props.defaultValue);
  const current = props.value ?? internalVal;
  const handleSelect = (next: string) => {
    setInternalVal(next);
    props.onValueChange?.(next);
  };
  return (
    <TabsContext.Provider value={{ activeTab: current, setActiveTab: handleSelect }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>{props.children}</div>
    </TabsContext.Provider>
  );
}

function resolveNextTabIndex(key: string, currentIdx: number, count: number): number | null {
  if (key === "ArrowRight") return (currentIdx + 1) % count;
  if (key === "ArrowLeft") return (currentIdx - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export function TabsList(props: {
  readonly ariaLabel: string;
  readonly children: ReactNode;
}): ReactNode {
  const handleKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(ev.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const currentIdx = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (tabs.length === 0 || currentIdx === -1) return;

    const nextIdx = resolveNextTabIndex(ev.key, currentIdx, tabs.length);
    const targetTab = nextIdx === null ? undefined : tabs[nextIdx];
    if (targetTab) {
      ev.preventDefault();
      targetTab.focus();
      targetTab.click();
    }
  };

  return (
    <div
      className="tabs-list"
      role="tablist"
      aria-label={props.ariaLabel}
      onKeyDown={handleKeyDown}
    >
      {props.children}
    </div>
  );
}

export function TabsTrigger(props: {
  readonly value: string;
  readonly children: ReactNode;
}): ReactNode {
  const ctx = useContext(TabsContext);
  const isActive = ctx?.activeTab === props.value;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={isActive}
      tabIndex={isActive ? 0 : -1}
      className={isActive ? "tabs-trigger tabs-trigger--active" : "tabs-trigger"}
      onClick={() => ctx?.setActiveTab(props.value)}
    >
      {props.children}
    </button>
  );
}

export function TabsContent(props: {
  readonly value: string;
  readonly children: ReactNode;
}): ReactNode {
  const ctx = useContext(TabsContext);
  if (ctx?.activeTab !== props.value) {
    return null;
  }
  return <div role="tabpanel">{props.children}</div>;
}

export function ModalDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly regionCode: RegionCode;
  readonly onClose: () => void;
  readonly allowLightDismiss?: boolean;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}): ReactNode {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useTopLayerDialog({
    dialogRef,
    open: props.open,
    onClose: props.onClose,
    allowLightDismiss: props.allowLightDismiss ?? true,
  });

  return (
    <dialog ref={dialogRef} className="modal-dialog" aria-labelledby={titleId}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <h2 id={titleId} className="section-title">
          {props.title}
        </h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭确认弹窗"
          onClick={props.onClose}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <DialogRegionLockNotice regionCode={props.regionCode} />
      <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>{props.children}</div>
      {props.footer ? <div className="dialog-footer">{props.footer}</div> : null}
    </dialog>
  );
}

export function SideSheet(props: {
  readonly open: boolean;
  readonly title: string;
  readonly regionCode?: RegionCode;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}): ReactNode {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useTopLayerDialog({
    dialogRef,
    open: props.open,
    onClose: props.onClose,
    allowLightDismiss: true,
  });

  return (
    <dialog ref={dialogRef} className="side-sheet" aria-labelledby={titleId}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <h2 id={titleId} className="section-title">
          {props.title}
        </h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭详情抽屉"
          onClick={props.onClose}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      {props.regionCode ? <DialogRegionLockNotice regionCode={props.regionCode} /> : null}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "16px" }}>
        {props.children}
      </div>
      {props.footer ? <div className="dialog-footer">{props.footer}</div> : null}
    </dialog>
  );
}

export function InspectorDrawer(props: {
  readonly open: boolean;
  readonly title: string;
  readonly regionCode?: RegionCode;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}): ReactNode {
  const titleId = useId();
  const asideRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(props.onClose);
  onCloseRef.current = props.onClose;

  useEffect(() => {
    const el = asideRef.current;
    if (el) {
      el.inert = !props.open;
    }
  }, [props.open]);

  useEffect(() => {
    if (!props.open) {
      return;
    }
    const handleEsc = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== "Escape") {
        return;
      }
      if (document.querySelector("dialog[open]")) {
        return;
      }
      onCloseRef.current();
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [props.open]);

  return (
    <aside
      ref={asideRef}
      className={
        props.open ? "inspector-slideover" : "inspector-slideover inspector-slideover--closed"
      }
      aria-labelledby={titleId}
      aria-hidden={!props.open}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <h2 id={titleId} className="section-title">
          {props.title}
        </h2>
        <button
          type="button"
          className="btn btn-pill"
          aria-label="收起检视检查器"
          onClick={props.onClose}
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Esc</span>
        </button>
      </div>
      {props.regionCode ? <DialogRegionLockNotice regionCode={props.regionCode} /> : null}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "14px" }}>
        {props.children}
      </div>
      {props.footer ? <div className="dialog-footer">{props.footer}</div> : null}
    </aside>
  );
}

export function UnitNumberInput(props: {
  readonly label: string;
  readonly codeName?: string;
  readonly value: number;
  readonly unit: string;
  readonly step?: number;
  readonly min?: number;
  readonly max?: number;
  readonly readOnly?: boolean;
  readonly hint?: string;
  readonly errorMessage?: string;
  readonly onChange: (nextVal: number) => void;
  readonly onBlur?: () => void;
}): ReactNode {
  const inputId = useId();
  const groupClass = [
    "unit-input-group",
    props.errorMessage ? "unit-input-group--error" : "",
    props.readOnly ? "unit-input-group--readonly" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="form-field">
      <label htmlFor={inputId} className="form-label">
        <span>{props.label}</span>
        {props.codeName ? <span className="mono-code">{props.codeName}</span> : null}
      </label>
      <div className={groupClass}>
        <input
          id={inputId}
          type="number"
          className="unit-input-field"
          value={Number.isNaN(props.value) ? "" : props.value}
          step={props.step ?? 1}
          min={props.min}
          max={props.max}
          readOnly={props.readOnly}
          onChange={(ev) => {
            if (props.readOnly) return;
            const parsed = Number(ev.target.value);
            props.onChange(parsed);
          }}
          onBlur={props.onBlur}
        />
        <span className="unit-input-suffix">{props.unit}</span>
      </div>
      {props.errorMessage ? (
        <span className="field-error" role="alert">
          {props.errorMessage}
        </span>
      ) : props.hint ? (
        <span className="field-hint">{props.hint}</span>
      ) : null}
    </div>
  );
}

export function CopyableHash(props: {
  readonly value: string;
  readonly ariaDescription: string;
}): ReactNode {
  const [copied, setCopied] = useState(false);

  const handleCopy = (
    ev: React.MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>,
  ) => {
    ev.stopPropagation();
    void navigator.clipboard?.writeText(props.value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
      <code className="mono-code" title={props.value}>
        {truncateIdentifier(props.value)}
      </code>
      <button
        type="button"
        className={copied ? "icon-btn icon-btn--copied" : "icon-btn"}
        aria-label={`复制完整${props.ariaDescription}`}
        onClick={handleCopy}
      >
        {copied ? (
          <Check size={14} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>
    </span>
  );
}

export function ScrollableTableWrap(props: {
  readonly label?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      ref={(el) => {
        if (el) {
          el.tabIndex = 0;
        }
      }}
      className="table-scroll-wrap"
      aria-label={props.label ?? "可横向滚动数据表"}
    >
      {props.children}
    </section>
  );
}

export function EmptyStateBox(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}): ReactNode {
  return (
    <div className="empty-state-box">
      <div style={{ color: "var(--text-muted)" }}>{props.icon}</div>
      <div style={{ fontSize: "15px", fontWeight: 600, color: "var(--text-primary)" }}>
        {props.title}
      </div>
      <div style={{ maxWidth: "560px", fontSize: "13px", color: "var(--text-secondary)" }}>
        {props.description}
      </div>
      {props.action ? <div style={{ marginTop: "6px" }}>{props.action}</div> : null}
    </div>
  );
}
