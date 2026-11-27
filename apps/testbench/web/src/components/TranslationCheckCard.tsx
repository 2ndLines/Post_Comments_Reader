import { Badge, type BadgeVariant } from "@/components/ui/badge.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import type { TranslationCheckItemDto } from "@/lib/api/run.ts";
import { useT } from "@pcr/ui";

export interface TranslationCheckCardProps {
  readonly checks: readonly TranslationCheckItemDto[];
}

function verdictMeta(
  verdict: TranslationCheckItemDto["verdict"],
  t: (k: keyof typeof RUN_DETAIL_ZH_CN) => string,
): { readonly label: string; readonly variant: BadgeVariant; readonly highlightRed: boolean } {
  if (verdict === "passed") {
    return { label: t("translation.status_passed"), variant: "ok", highlightRed: false };
  }
  if (verdict === "retried") {
    return { label: t("translation.status_retried"), variant: "warn", highlightRed: true };
  }
  if (verdict === "dropped") {
    return { label: t("translation.status_dropped"), variant: "destructive", highlightRed: true };
  }
  return { label: t("translation.status_rejected"), variant: "destructive", highlightRed: true };
}

function CheckFlagBadge({ ok, label }: { readonly ok: boolean; readonly label: string }) {
  return <Badge variant={ok ? "ok" : "destructive"}>{label}</Badge>;
}

export function TranslationCheckCard({ checks }: TranslationCheckCardProps) {
  const t = useT(RUN_DETAIL_ZH_CN);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("page.section_translation")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {checks.length === 0 ? (
          <p className="text-xs text-ink-muted">{t("translation.empty")}</p>
        ) : (
          checks.map((item) => {
            const meta = verdictMeta(item.verdict, t);
            return (
              <div
                key={item.unit_id}
                data-verdict-status={item.verdict}
                className={`space-y-2.5 rounded-lg border p-3 ${
                  meta.highlightRed ? "border-bad/40 bg-bad-soft/40" : "border-rule bg-paper"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium text-ink">{item.unit_id}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CheckFlagBadge
                      ok={item.entities_preserved}
                      label={t("translation.check_entities")}
                    />
                    <CheckFlagBadge
                      ok={item.numbers_preserved}
                      label={t("translation.check_numbers")}
                    />
                    <CheckFlagBadge
                      ok={item.polarity_preserved}
                      label={t("translation.check_polarity")}
                    />
                    <CheckFlagBadge
                      ok={!item.contact_leak_detected}
                      label={t("translation.check_contact")}
                    />
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  <div className="min-w-0 rounded border border-rule bg-surface p-2.5 text-xs">
                    <div className="mb-1 text-[11px] font-medium text-ink-muted">
                      {t("translation.original")}
                    </div>
                    <div className="text-ink">{item.original_text}</div>
                  </div>
                  <div className="min-w-0 rounded border border-rule bg-surface p-2.5 text-xs">
                    <div className="mb-1 text-[11px] font-medium text-ink-muted">
                      {t("translation.translated")}
                    </div>
                    <div className={meta.highlightRed ? "text-bad" : "text-ink"}>
                      {item.translated_text}
                    </div>
                  </div>
                </div>

                <div className="text-xs text-ink-2">{item.action_note}</div>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
