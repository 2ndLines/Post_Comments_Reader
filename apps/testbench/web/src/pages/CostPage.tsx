import { COST_ZH_CN } from "@/i18n/zh-CN/cost.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function CostPage() {
  const t = useT(COST_ZH_CN);
  return (
    <StubPageLayout
      pageId="cost"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.tier_notice")}
    />
  );
}
