import { type CurrencyCode, OpsApiError } from "@/lib/api/ops.ts";
import { formatMicroCurrency, scrubSecretStrings } from "@pcr/ui";

const CURRENCY_ZH_LABELS: Readonly<Record<CurrencyCode, string>> = {
  CNY: "人民币",
  USD: "美元",
};

const ERROR_CODE_ZH_MAP: Readonly<Record<string, string>> = {
  WAIVER_FORBIDDEN_GATE:
    "禁止豁免：该门禁涉及安全、合规或计费底线，仅限门禁六、门禁八、门禁十一与门禁十五允许申请豁免。",
  ADMIN_RBAC_FORBIDDEN: "权限不足：当前台架角色无权执行此操作。",
  STAGING_READONLY_POLICY: "预发门禁策略拦截：当前环境下禁止此写入或覆盖操作。",
  TESTBENCH_BUDGET_EXCEEDED: "预算超限拦截：已超出单次、套件或单区单日预算上限。",
  INVALID_PAYLOAD: "参数校验未通过：请检查必填字段、有效期或格式约束。",
  RESOURCE_NOT_FOUND: "未找到对应记录，请刷新列表后重试。",
  RUNNER_EXECUTION_ERROR: "台架执行异常，请检查运行日志。",
};

const DEFAULT_BLOB_REVOKE_DELAY_MS = 1500;

export function formatEpochMsZh(epochMs: number | null | undefined): string {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs) || epochMs < 0) {
    return "--";
  }
  const d = new Date(Math.trunc(epochMs));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

export function formatDurationZh(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return "--";
  }
  const wholeMs = Math.trunc(durationMs);
  if (wholeMs < 1000) {
    return `${wholeMs} 毫秒`;
  }
  if (wholeMs < 60_000) {
    return `${(wholeMs / 1000).toFixed(2)} 秒`;
  }
  return `${(wholeMs / 60_000).toFixed(2)} 分钟`;
}

export function formatCurrencyZh(amountMicros: number, currency: CurrencyCode = "USD"): string {
  if (!Number.isFinite(amountMicros)) {
    return "--";
  }
  const formatted = formatMicroCurrency(amountMicros, currency);
  return `${formatted} ${CURRENCY_ZH_LABELS[currency]}`;
}

export function formatUsdZh(amountMicros: number): string {
  return formatCurrencyZh(amountMicros, "USD");
}

export function formatMcZh(amountMc: number): string {
  if (!Number.isFinite(amountMc)) {
    return "--";
  }
  const safeVal = Math.trunc(amountMc);
  return `${safeVal.toLocaleString("zh-CN")} 毫点`;
}

export function formatRatioPercentZh(ratio: number): string {
  if (!Number.isFinite(ratio)) {
    return "--";
  }
  const sign = ratio > 0 ? "+" : "";
  return `${sign}${(ratio * 100).toFixed(1)}%`;
}

export function formatCountdownZh(expiresAtEpochMs: number, nowMs: number): string {
  if (!Number.isFinite(expiresAtEpochMs) || !Number.isFinite(nowMs)) {
    return "--";
  }
  const deltaMs = expiresAtEpochMs - nowMs;
  if (deltaMs <= 0) {
    return "已过期";
  }
  const totalHours = Math.floor(deltaMs / 3_600_000);
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return `剩余 ${days} 天 ${remHours} 小时`;
  }
  const mins = Math.max(1, Math.floor((deltaMs % 3_600_000) / 60_000));
  return `剩余 ${totalHours} 小时 ${mins} 分钟`;
}

export function mapOpsErrorToZh(err: unknown): string {
  if (err instanceof OpsApiError) {
    const mapped = ERROR_CODE_ZH_MAP[err.errorCode];
    if (mapped !== undefined) {
      return mapped;
    }
    if (err.status === 401) {
      return "未通过身份校验：预发门禁模式下需先完成通行密钥认证。";
    }
    if (err.status === 403) {
      return "操作被权限或环境策略拒绝。";
    }
    return scrubSecretStrings(err.message);
  }
  const raw = err instanceof Error ? err.message : String(err);
  return scrubSecretStrings(raw);
}

const TARGET_LANG_ZH_MAP: Readonly<Record<string, string>> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁体中文",
  "en-US": "英语",
  "en-GB": "英语（英国）",
  "ja-JP": "日语",
  "ko-KR": "韩语",
  "es-ES": "西班牙语",
  "fr-FR": "法语",
  "de-DE": "德语",
  "pt-BR": "葡萄牙语",
  "it-IT": "意大利语",
  "ru-RU": "俄语",
  "id-ID": "印尼语",
  "th-TH": "泰语",
  "vi-VN": "越南语",
  "ar-SA": "阿拉伯语",
};

const TIER_CODE_ZH_MAP: Readonly<Record<string, string>> = {
  FREE: "免费版",
  PLUS: "进阶版",
  PRO: "专业版",
};

const UNIT_LABEL_ZH_MAP: Readonly<Record<string, string>> = {
  ms: "毫秒",
  s: "秒",
  sec: "秒",
  min: "分钟",
  h: "小时",
  hours: "小时",
  lufs: "满刻度响度单位",
  lu: "响度单位",
  dbtp: "真峰值分贝",
  db: "分贝",
  mc: "毫点",
  cr: "额度",
  ratio: "比例",
  cer: "字错率",
  mb: "兆字节",
  bytes: "字节",
  qps: "每秒请求数",
  usd: "美元",
  cny: "人民币",
  percent: "百分比",
  count: "次",
};

const METRIC_NAME_ZH_MAP: Readonly<Record<string, string>> = {
  ttfa_p95_ms: "首段音频就绪耗时 95 分位",
  ttfa_p95: "首段音频就绪耗时 95 分位",
  ttfa_p50_ms: "首段音频就绪耗时 50 分位",
  cost_per_min_micros: "每分钟合成成本",
  cost_per_min: "每分钟合成成本",
  cer_p95: "语音识别字错率 95 分位",
  asr_cer: "语音识别字错率",
  e_cer: "字错率阈值上限",
  e_lufs: "响度允许偏差",
  e_bill: "计费允许偏差",
  loudness_lufs: "切片整合响度",
  true_peak_dbtp: "真峰值上限",
  naturalness_score: "听觉自然度评分均值",
  failover_latency_ms: "主备容错切换耗时",
  error_rate: "请求错误率",
  mismatch_count: "原文摘要失配数",
};

export function formatTargetLangZh(lang: string): string {
  return TARGET_LANG_ZH_MAP[lang] ?? "其他语种";
}

export function formatTierCodeZh(tierCode: string): string {
  return TIER_CODE_ZH_MAP[tierCode] ?? tierCode;
}

export function formatUnitLabelZh(unitLabel: string): string {
  const key = unitLabel.trim().toLowerCase();
  return UNIT_LABEL_ZH_MAP[key] ?? "标准单位";
}

export function formatMetricNameZh(metricName: string): string {
  const key = metricName.trim().toLowerCase();
  return METRIC_NAME_ZH_MAP[key] ?? "核心门禁指标";
}

export function triggerBlobDownload(
  filename: string,
  content: BlobPart,
  mimeType: string,
  revokeDelayMs = DEFAULT_BLOB_REVOKE_DELAY_MS,
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, revokeDelayMs);
}
