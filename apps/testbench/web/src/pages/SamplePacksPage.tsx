import { SAMPLE_PACKS_ZH_CN } from "@/i18n/zh-CN/sample-packs.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function SamplePacksPage() {
  const t = useT(SAMPLE_PACKS_ZH_CN);
  return (
    <StubPageLayout
      pageId="sample-packs"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.precheck_notice")}
    />
  );
}
