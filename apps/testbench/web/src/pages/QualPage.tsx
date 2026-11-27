import { QUAL_ZH_CN } from "@/i18n/zh-CN/qual.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function QualPage() {
  const t = useT(QUAL_ZH_CN);
  return (
    <StubPageLayout
      pageId="qual"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.non_gating_badge")}
    />
  );
}
