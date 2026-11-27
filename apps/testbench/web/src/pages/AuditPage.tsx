import { AUDIT_ZH_CN } from "@/i18n/zh-CN/audit.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function AuditPage() {
  const t = useT(AUDIT_ZH_CN);
  return (
    <StubPageLayout
      pageId="audit"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.retention_badge")}
    />
  );
}
