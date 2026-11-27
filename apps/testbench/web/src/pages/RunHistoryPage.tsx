import { RUN_HISTORY_ZH_CN } from "@/i18n/zh-CN/run-history.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function RunHistoryPage() {
  const t = useT(RUN_HISTORY_ZH_CN);
  return (
    <StubPageLayout pageId="run-history" title={t("page.title")} subtitle={t("page.subtitle")}>
      <p className="text-xs text-ink-muted">{t("page.empty")}</p>
    </StubPageLayout>
  );
}
