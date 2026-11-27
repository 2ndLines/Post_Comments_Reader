import type { RegionCode, TtsHedgedExtraCost } from "@pcr/contracts";
import { cn } from "../lib/cn.ts";
import { Badge } from "../primitives/badge.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../primitives/card.tsx";
import { CreditText, FINANCIAL_MASK_TEXT, INVALID_NUMERIC_TEXT } from "./CreditText.tsx";

export interface UsageBreakdownProps {
  readonly regionCode: RegionCode;
  readonly windowHours: number;
  readonly financialVisible: boolean;
  readonly llmInputTokensTotal: number;
  readonly llmOutputTokensTotal: number;
  readonly ttsPrimaryCharsTotal: number;
  readonly ttsHedgedExtraCharsTotal: number;
  readonly ttsHedgedExtraCost: TtsHedgedExtraCost | null;
  readonly className?: string;
}

function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    return "0";
  }
  return Math.trunc(value).toLocaleString("en-US");
}

function computeHedgedRatioPercent(primaryChars: number, extraChars: number): string {
  if (
    !Number.isFinite(primaryChars) ||
    !Number.isFinite(extraChars) ||
    primaryChars < 0 ||
    extraChars <= 0
  ) {
    return "0.00%";
  }
  const denom = primaryChars + extraChars;
  if (!Number.isFinite(denom) || denom <= 0) {
    return "0.00%";
  }
  const basisPoints = Math.min(10_000, Math.max(0, Math.round((extraChars / denom) * 10_000)));
  const whole = Math.floor(basisPoints / 100);
  const frac = String(basisPoints % 100).padStart(2, "0");
  return `${whole}.${frac}%`;
}

function HedgedCostValue({
  financialVisible,
  ttsHedgedExtraCost,
}: {
  readonly financialVisible: boolean;
  readonly ttsHedgedExtraCost: TtsHedgedExtraCost | null;
}) {
  if (!financialVisible) {
    return (
      <span
        data-slot="credit-text"
        data-masked="true"
        className="font-mono text-xs text-ink-muted select-none"
      >
        {FINANCIAL_MASK_TEXT}
      </span>
    );
  }
  if (ttsHedgedExtraCost === null) {
    return (
      <span
        data-slot="credit-text"
        data-masked="false"
        className="font-mono tabular-nums text-ink-muted"
      >
        {INVALID_NUMERIC_TEXT}
      </span>
    );
  }
  return (
    <CreditText
      kind="currency"
      amountMicros={ttsHedgedExtraCost.amount_micros}
      currency={ttsHedgedExtraCost.currency}
      financialVisible={true}
    />
  );
}

export function UsageBreakdown({
  regionCode,
  windowHours,
  financialVisible,
  llmInputTokensTotal,
  llmOutputTokensTotal,
  ttsPrimaryCharsTotal,
  ttsHedgedExtraCharsTotal,
  ttsHedgedExtraCost,
  className,
}: UsageBreakdownProps) {
  const hedgedRatio = computeHedgedRatioPercent(ttsPrimaryCharsTotal, ttsHedgedExtraCharsTotal);

  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>算力用量与语音对冲冗余成本拆分</CardTitle>
          <CardDescription>
            区域 <span className="font-mono">{regionCode}</span> · 统计窗口{" "}
            <span className="font-mono">{windowHours} hours</span> · 单独计量主路与对冲冗余字符
          </CardDescription>
        </div>
        <Badge variant={financialVisible ? "ok" : "secondary"}>
          {financialVisible ? "owner 财务视图" : "非财务视图（金额脱敏）"}
        </Badge>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] text-ink-muted">LLM Input Tokens</div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums text-ink">
              {formatCount(llmInputTokensTotal)}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] text-ink-muted">LLM Output Tokens</div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums text-ink">
              {formatCount(llmOutputTokensTotal)}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] text-ink-muted">TTS Primary Chars</div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums text-ink">
              {formatCount(ttsPrimaryCharsTotal)}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-warn/30 bg-warn-soft p-3">
            <div className="text-[11px] font-medium text-warn">tts_hedged_extra_chars</div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums text-ink">
              {formatCount(ttsHedgedExtraCharsTotal)}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-ink-muted">
              对冲占比 {hedgedRatio}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] font-medium text-ink-muted">tts_hedged_extra_cost</div>
            <div className="mt-1 text-base font-semibold text-ink">
              <HedgedCostValue
                financialVisible={financialVisible}
                ttsHedgedExtraCost={ttsHedgedExtraCost}
              />
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
