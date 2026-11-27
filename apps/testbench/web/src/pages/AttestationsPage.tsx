import { ATTESTATIONS_ZH_CN } from "@/i18n/zh-CN/attestations.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function AttestationsPage() {
  const t = useT(ATTESTATIONS_ZH_CN);
  return (
    <StubPageLayout pageId="attestations" title={t("page.title")} subtitle={t("page.subtitle")} />
  );
}
