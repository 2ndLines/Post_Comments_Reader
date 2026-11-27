import { COMPARE_ZH_CN } from "@/i18n/zh-CN/compare.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function ComparePage() {
  const t = useT(COMPARE_ZH_CN);
  return (
    <StubPageLayout
      pageId="compare"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.export_markdown")}
    />
  );
}
