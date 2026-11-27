export interface OpsNoticeBannerProps {
  readonly kind: "error" | "success" | "warn";
  readonly message: string | null;
}

const STYLE_BY_KIND: Readonly<Record<OpsNoticeBannerProps["kind"], string>> = {
  error: "border-bad/30 bg-bad-soft text-bad",
  success: "border-ok/30 bg-ok-soft text-ok",
  warn: "border-warn/30 bg-warn-soft text-warn",
};

export function OpsNoticeBanner({ kind, message }: OpsNoticeBannerProps) {
  if (message === null || message.trim().length === 0) {
    return null;
  }
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={`rounded-lg border px-4 py-2.5 text-xs ${STYLE_BY_KIND[kind]}`}
    >
      {message}
    </div>
  );
}
