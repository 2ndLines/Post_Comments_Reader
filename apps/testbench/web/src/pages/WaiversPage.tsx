import { WAIVERS_ZH_CN } from "@/i18n/zh-CN/waivers.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function WaiversPage() {
  const t = useT(WAIVERS_ZH_CN);
  return (
    <StubPageLayout
      pageId="waivers"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.allowed_gates")}
    />
  );
}
