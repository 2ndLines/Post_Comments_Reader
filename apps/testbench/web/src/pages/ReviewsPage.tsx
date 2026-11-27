import { REVIEWS_ZH_CN } from "@/i18n/zh-CN/reviews.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export function ReviewsPage() {
  const t = useT(REVIEWS_ZH_CN);
  return (
    <StubPageLayout
      pageId="reviews"
      title={t("page.title")}
      subtitle={t("page.subtitle")}
      badgeText={t("page.blind_mode")}
    />
  );
}
