import { RECORDINGS_ZH_CN } from "@/i18n/zh-CN/recordings.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function RecordingsPage() {
  const t = useT(RECORDINGS_ZH_CN);
  return (
    <StubPageLayout
      pageId="recordings"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.rerecord_btn")}
    />
  );
}
