import type { OpsSessionState } from "@/lib/use-ops-session.ts";
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  EVIDENCE_MODE_LABELS,
  RegionBadge,
  TESTBENCH_ENV_LABELS,
  TESTBENCH_ROLE_LABELS,
} from "@pcr/ui";

export interface OpsPageHeaderProps {
  readonly title: string;
  readonly subtitle: string;
  readonly session: OpsSessionState;
  readonly extraBadge?: {
    readonly text: string;
    readonly variant?: "ok" | "warn" | "destructive" | "secondary" | "cool";
  };
  readonly refreshLabel?: string;
  readonly refreshing?: boolean;
  readonly onRefresh?: () => void;
  readonly actions?: React.ReactNode;
}

export function OpsPageHeader({
  title,
  subtitle,
  session,
  extraBadge,
  refreshLabel = "刷新列表",
  refreshing = false,
  onRefresh,
  actions,
}: OpsPageHeaderProps) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>{title}</CardTitle>
            <RegionBadge regionCode={session.regionCode} localizedOnly />
            <Badge variant={session.appEnv === "local" ? "ok" : "warn"}>
              {TESTBENCH_ENV_LABELS[session.appEnv]}
            </Badge>
            <Badge variant="secondary">{EVIDENCE_MODE_LABELS[session.evidenceMode]}</Badge>
            <Badge variant="secondary">{TESTBENCH_ROLE_LABELS[session.activeRole]}</Badge>
            {extraBadge ? (
              <Badge variant={extraBadge.variant ?? "secondary"}>{extraBadge.text}</Badge>
            ) : null}
          </div>
          <CardDescription>{subtitle}</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {onRefresh ? (
            <Button size="sm" variant="outline" disabled={refreshing} onClick={onRefresh}>
              {refreshing ? "加载中..." : refreshLabel}
            </Button>
          ) : null}
        </div>
      </CardHeader>
    </Card>
  );
}
