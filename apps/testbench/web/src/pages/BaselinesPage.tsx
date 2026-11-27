import { BASELINES_ZH_CN } from "@/i18n/zh-CN/baselines.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function BaselinesPage() {
  const t = useT(BASELINES_ZH_CN);
  return (
    <StubPageLayout
      pageId="baselines"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.regress_rule")}
    />
  );
}
