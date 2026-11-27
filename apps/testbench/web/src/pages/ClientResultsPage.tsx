import { CLIENT_RESULTS_ZH_CN } from "@/i18n/zh-CN/client-results.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function ClientResultsPage() {
  const t = useT(CLIENT_RESULTS_ZH_CN);
  return (
    <StubPageLayout
      pageId="client-results"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.source_label")}
    />
  );
}
