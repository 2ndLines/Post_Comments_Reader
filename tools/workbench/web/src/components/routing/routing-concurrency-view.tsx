import { MultiUserConcurrencyPanel } from "@/components/routing/multi-user-concurrency-panel";
import { RoutingSimulatorPanel } from "@/components/routing/routing-simulator-panel";

export function RoutingConcurrencyView() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-medium tracking-tight text-ink">
          路由成本测算与多用户并发压测
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          设置语音线路切换策略并测算单帖成本，或选择多个测试账号同时发起压测
        </p>
      </div>

      <RoutingSimulatorPanel />
      <MultiUserConcurrencyPanel />
    </div>
  );
}
