import { SUITES_ZH_CN } from "@/i18n/zh-CN/suites.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function SuitesPage() {
  const t = useT(SUITES_ZH_CN);
  return (
    <StubPageLayout
      pageId="suites"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.suite_release")}
    />
  );
}
