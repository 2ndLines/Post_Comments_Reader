import { FAILURES_ZH_CN } from "@/i18n/zh-CN/failures.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function FailuresPage() {
  const t = useT(FAILURES_ZH_CN);
  return <StubPageLayout pageId="failures" title={t("page.title")} subtitle={t("page.subtitle")} />;
}
