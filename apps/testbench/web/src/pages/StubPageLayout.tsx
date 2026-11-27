import { Badge } from "@/components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import type { TestbenchPageId } from "@/lib/testbench-types.ts";
import { useT } from "@pcr/ui";

export interface StubPageLayoutProps {
  readonly pageId: TestbenchPageId;
  readonly title: string;
  readonly subtitle: string;
  readonly badgeText?: string;
  readonly children?: React.ReactNode;
}

export function StubPageLayout({
  pageId,
  title,
  subtitle,
  badgeText,
  children,
}: StubPageLayoutProps) {
  const t = useT(COMMON_ZH_CN);
  return (
    <section data-stub-page={pageId} className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{title}</CardTitle>
            <CardDescription>{subtitle}</CardDescription>
          </div>
          {badgeText ? <Badge variant="secondary">{badgeText}</Badge> : null}
        </CardHeader>
        <CardContent>
          {children ?? <p className="text-xs text-ink-muted">{t("stub.mode_readonly")}</p>}
        </CardContent>
      </Card>
    </section>
  );
}
