import { useT } from "@pcr/ui";
import { Badge } from "@/components/ui/badge.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { evaluateLoudnessThresholds } from "@/lib/testbench-helpers.ts";

export interface LoudnessBadgeProps {
  readonly lufs: number;
  readonly truePeakDbtp: number;
}

export function LoudnessBadge({ lufs, truePeakDbtp }: LoudnessBadgeProps) {
  const t = useT(COMMON_ZH_CN);
  const evalResult = evaluateLoudnessThresholds(lufs, truePeakDbtp);
  const lufsText = Number.isFinite(lufs) ? lufs.toFixed(1) : t("loudness.invalid");
  const peakText = Number.isFinite(truePeakDbtp) ? truePeakDbtp.toFixed(1) : t("loudness.invalid");

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant={evalResult.lufsOk ? "ok" : "destructive"} className="measured">
        {lufsText} {t("term.lufs")} · {evalResult.lufsOk ? t("loudness.ok") : t("loudness.warn")}
      </Badge>
      <Badge variant={evalResult.truePeakOk ? "ok" : "destructive"} className="measured">
        {peakText} {t("term.dbtp")} ·{" "}
        {evalResult.truePeakOk ? t("loudness.peak_ok") : t("loudness.peak_bad")}
      </Badge>
    </div>
  );
}
