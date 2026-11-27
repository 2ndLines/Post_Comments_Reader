import { THRESHOLDS_ZH_CN } from "@/i18n/zh-CN/thresholds.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function ThresholdsPage() {
  const t = useT(THRESHOLDS_ZH_CN);
  return (
    <StubPageLayout
      pageId="thresholds"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.pending_badge")}
    />
  );
}
