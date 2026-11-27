import { FIXTURES_ZH_CN } from "@/i18n/zh-CN/fixtures.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function FixturesPage() {
  const t = useT(FIXTURES_ZH_CN);
  return (
    <StubPageLayout
      pageId="fixtures"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.readonly_badge")}
    />
  );
}
