import { useT } from "@pcr/ui";
import { Badge } from "@/components/ui/badge.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { formatMicrosRatio, requiresBudgetConfirmation } from "@/lib/testbench-helpers.ts";

export interface CostMeterProps {
  readonly spentMicros: number;
  readonly budgetMicros: number;
  readonly title?: string;
}

export function CostMeter({ spentMicros, budgetMicros, title }: CostMeterProps) {
  const t = useT(COMMON_ZH_CN);
  const ratio = formatMicrosRatio(spentMicros, budgetMicros);
  const overCap = requiresBudgetConfirmation(spentMicros, budgetMicros);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title ?? t("cost.title")}</CardTitle>
        <Badge variant={overCap ? "destructive" : "ok"} className="measured">
          {ratio.usedLabel} / {ratio.capLabel}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-2.5">
        <div className="h-2.5 overflow-hidden rounded-full bg-paper-2">
          <div
            className={`h-full rounded-full transition-all ${overCap ? "bg-bad" : "bg-signal"}`}
            style={{ width: `${ratio.percent}%` }}
          />
        </div>
        <div className="measured flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
          <span>
            {t("cost.used_label")}: {ratio.usedLabel}
          </span>
          <span>
            {t("cost.cap_label")}: {ratio.capLabel}
          </span>
          <span>
            {t("cost.remaining_label")}: {ratio.remainingLabel}
          </span>
        </div>
        {overCap ? (
          <div className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
            {t("cost.over_budget_warning")}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
