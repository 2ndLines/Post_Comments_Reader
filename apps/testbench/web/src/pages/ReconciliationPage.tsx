import { RECONCILIATION_ZH_CN } from "@/i18n/zh-CN/reconciliation.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function ReconciliationPage() {
  const t = useT(RECONCILIATION_ZH_CN);
  return (
    <StubPageLayout
      pageId="reconciliation"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.drift_threshold")}
    />
  );
}
