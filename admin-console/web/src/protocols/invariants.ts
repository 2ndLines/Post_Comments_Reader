import { GATE_AND_SECURITY_COPY, RUNTIME_PARAM_LABELS, interpolateCopy } from "./copy-dict";
import type { AdminGovernanceThresholds, RuntimeParamGroupKey, RuntimeParams } from "./types";

export type ParamPhysicalUnit =
  | "条"
  | "次"
  | "次/day"
  | "ms"
  | "sec"
  | "min"
  | "hours"
  | "days"
  | "Bytes"
  | "%"
  | "LUFS"
  | "dBTP"
  | "USD"
  | "系数";

export interface RuntimeParamFieldSpec {
  readonly group: RuntimeParamGroupKey;
  readonly field: string;
  readonly path: string;
  readonly unit: ParamPhysicalUnit;
  readonly isInteger: boolean;
  readonly step: number;
  readonly min?: number;
  readonly exclusiveMin?: number;
  readonly max?: number;
  readonly exclusiveMax?: number;
}

export interface InvariantViolation {
  readonly code: string;
  readonly fieldPaths: readonly string[];
  readonly message: string;
}

export interface InvariantChecklistItem {
  readonly id: string;
  readonly formula: string;
  readonly passed: boolean;
  readonly detailMessage: string;
}

export interface RuntimeParamValidationResult {
  readonly valid: boolean;
  readonly violations: readonly InvariantViolation[];
  readonly checklist: readonly InvariantChecklistItem[];
}

export interface ParamFieldDiff {
  readonly path: string;
  readonly group: RuntimeParamGroupKey;
  readonly field: string;
  readonly label: string;
  readonly beforeValue: number;
  readonly afterValue: number;
  readonly deltaValue: number;
  readonly unit: ParamPhysicalUnit;
  readonly constraintHint: string;
}

export interface GenericPayloadDiffItem {
  readonly path: string;
  readonly beforeDisplay: string;
  readonly afterDisplay: string;
  readonly changed: boolean;
}

export const DEFAULT_GOVERNANCE_THRESHOLDS: AdminGovernanceThresholds = {
  t_admin_idle_min: 30,
  w_ops_audit_days: 180,
  n_log_exp_max: 500,
  b_log_exp_bytes: 1_048_576,
  theta_cost_warn: 35,
  alpha_exp_max: 50,
  q_comp_max_sec: 3600,
};

export const DEFAULT_RUNTIME_PARAMS: RuntimeParams = {
  selection: {
    n_brief: 3,
    n_min: 8,
    n_max: 12,
    n_deep: 20,
  },
  ingestion: {
    n_pre_posts: 3,
    c_batch_comments: 70,
    n_redir_max: 3,
    b_max_bytes: 5242880,
    tau_lineage: 0.85,
    ext_grab_timeout_ms: 2500,
  },
  reranker: {
    w_u: 0.35,
    w_d: 0.35,
    w_s: 0.2,
    w_t: 0.1,
    l_sat: 60,
    theta_brief: 0.45,
    theta_junk: 0.15,
    beta_op: 1.5,
    beta_warn: 1.35,
    t_half_hours: 72.0,
  },
  synthesis: {
    k_voice: 4,
    eta_pub_target_pct: 50.0,
    t_hedge_ms: 650,
    t_tts_timeout_ms: 1000,
    t_utt_max_sec: 45,
    t_sil_max_ms: 1200,
    t_priv_ttl_min: 30,
    target_loudness_lufs: -16.0,
    max_true_peak_dbtp: -1.0,
    pause_turn_ms: 200,
    pause_topic_ms: 350,
    pause_narrative_ms: 550,
  },
  client_limits: {
    ext_ram_max_bytes: 15728640,
    bg_ram_max_bytes: 83886080,
    audio_lru_max_bytes: 104857600,
    db_hwm_bytes: 251658240,
    disk_total_max_bytes: 419430400,
    unbookmarked_retention_days: 30,
    audio_preload_buffer_sec: 10.0,
    prev_guard_sec: 3.0,
    rewind_step_sec: 15.0,
  },
  commercial: {
    q_free_standard_sec: 1800,
    q_plus_standard_sec: 36000,
    q_pro_standard_sec: 144000,
    p_plus_usd: 4.99,
    p_pro_usd: 14.99,
    r_daily_fup: 60,
  },
};

export const RUNTIME_PARAM_FIELD_SPECS: readonly RuntimeParamFieldSpec[] = [
  {
    group: "selection",
    field: "n_brief",
    path: "selection.n_brief",
    unit: "条",
    isInteger: true,
    step: 1,
    min: 1,
  },
  {
    group: "selection",
    field: "n_min",
    path: "selection.n_min",
    unit: "条",
    isInteger: true,
    step: 1,
    min: 1,
  },
  {
    group: "selection",
    field: "n_max",
    path: "selection.n_max",
    unit: "条",
    isInteger: true,
    step: 1,
    min: 1,
  },
  {
    group: "selection",
    field: "n_deep",
    path: "selection.n_deep",
    unit: "条",
    isInteger: true,
    step: 1,
    min: 2,
  },
  {
    group: "ingestion",
    field: "n_pre_posts",
    path: "ingestion.n_pre_posts",
    unit: "条",
    isInteger: true,
    step: 1,
    min: 1,
  },
  {
    group: "ingestion",
    field: "c_batch_comments",
    path: "ingestion.c_batch_comments",
    unit: "条",
    isInteger: true,
    step: 5,
    min: 10,
  },
  {
    group: "ingestion",
    field: "n_redir_max",
    path: "ingestion.n_redir_max",
    unit: "次",
    isInteger: true,
    step: 1,
    min: 0,
    max: 10,
  },
  {
    group: "ingestion",
    field: "b_max_bytes",
    path: "ingestion.b_max_bytes",
    unit: "Bytes",
    isInteger: true,
    step: 65536,
    min: 65536,
  },
  {
    group: "ingestion",
    field: "tau_lineage",
    path: "ingestion.tau_lineage",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    exclusiveMin: 0,
    max: 1,
  },
  {
    group: "ingestion",
    field: "ext_grab_timeout_ms",
    path: "ingestion.ext_grab_timeout_ms",
    unit: "ms",
    isInteger: true,
    step: 50,
    min: 500,
    max: 2500,
  },
  {
    group: "reranker",
    field: "w_u",
    path: "reranker.w_u",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    min: 0,
  },
  {
    group: "reranker",
    field: "w_d",
    path: "reranker.w_d",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    min: 0,
  },
  {
    group: "reranker",
    field: "w_s",
    path: "reranker.w_s",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    min: 0,
  },
  {
    group: "reranker",
    field: "w_t",
    path: "reranker.w_t",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    min: 0,
  },
  {
    group: "reranker",
    field: "l_sat",
    path: "reranker.l_sat",
    unit: "条",
    isInteger: true,
    step: 1,
    min: 1,
  },
  {
    group: "reranker",
    field: "theta_brief",
    path: "reranker.theta_brief",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    exclusiveMin: 0,
    exclusiveMax: 1,
  },
  {
    group: "reranker",
    field: "theta_junk",
    path: "reranker.theta_junk",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    exclusiveMin: 0,
    exclusiveMax: 1,
  },
  {
    group: "reranker",
    field: "beta_op",
    path: "reranker.beta_op",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    exclusiveMin: 1,
  },
  {
    group: "reranker",
    field: "beta_warn",
    path: "reranker.beta_warn",
    unit: "系数",
    isInteger: false,
    step: 0.05,
    exclusiveMin: 1,
  },
  {
    group: "reranker",
    field: "t_half_hours",
    path: "reranker.t_half_hours",
    unit: "hours",
    isInteger: false,
    step: 1,
    exclusiveMin: 0,
  },
  {
    group: "synthesis",
    field: "k_voice",
    path: "synthesis.k_voice",
    unit: "条",
    isInteger: true,
    step: 1,
    min: 4,
  },
  {
    group: "synthesis",
    field: "eta_pub_target_pct",
    path: "synthesis.eta_pub_target_pct",
    unit: "%",
    isInteger: false,
    step: 1,
    exclusiveMin: 0,
    exclusiveMax: 100,
  },
  {
    group: "synthesis",
    field: "t_hedge_ms",
    path: "synthesis.t_hedge_ms",
    unit: "ms",
    isInteger: true,
    step: 10,
    min: 50,
  },
  {
    group: "synthesis",
    field: "t_tts_timeout_ms",
    path: "synthesis.t_tts_timeout_ms",
    unit: "ms",
    isInteger: true,
    step: 50,
    min: 100,
  },
  {
    group: "synthesis",
    field: "t_utt_max_sec",
    path: "synthesis.t_utt_max_sec",
    unit: "sec",
    isInteger: true,
    step: 1,
    min: 5,
  },
  {
    group: "synthesis",
    field: "t_sil_max_ms",
    path: "synthesis.t_sil_max_ms",
    unit: "ms",
    isInteger: true,
    step: 50,
    min: 200,
  },
  {
    group: "synthesis",
    field: "t_priv_ttl_min",
    path: "synthesis.t_priv_ttl_min",
    unit: "min",
    isInteger: true,
    step: 1,
    min: 1,
  },
  {
    group: "synthesis",
    field: "target_loudness_lufs",
    path: "synthesis.target_loudness_lufs",
    unit: "LUFS",
    isInteger: false,
    step: 0.5,
  },
  {
    group: "synthesis",
    field: "max_true_peak_dbtp",
    path: "synthesis.max_true_peak_dbtp",
    unit: "dBTP",
    isInteger: false,
    step: 0.1,
  },
  {
    group: "synthesis",
    field: "pause_turn_ms",
    path: "synthesis.pause_turn_ms",
    unit: "ms",
    isInteger: true,
    step: 10,
    min: 50,
  },
  {
    group: "synthesis",
    field: "pause_topic_ms",
    path: "synthesis.pause_topic_ms",
    unit: "ms",
    isInteger: true,
    step: 10,
    min: 50,
  },
  {
    group: "synthesis",
    field: "pause_narrative_ms",
    path: "synthesis.pause_narrative_ms",
    unit: "ms",
    isInteger: true,
    step: 10,
    min: 50,
  },
  {
    group: "client_limits",
    field: "ext_ram_max_bytes",
    path: "client_limits.ext_ram_max_bytes",
    unit: "Bytes",
    isInteger: true,
    step: 524288,
    min: 1048576,
    max: 15728640,
  },
  {
    group: "client_limits",
    field: "bg_ram_max_bytes",
    path: "client_limits.bg_ram_max_bytes",
    unit: "Bytes",
    isInteger: true,
    step: 1048576,
    min: 16777216,
  },
  {
    group: "client_limits",
    field: "audio_lru_max_bytes",
    path: "client_limits.audio_lru_max_bytes",
    unit: "Bytes",
    isInteger: true,
    step: 1048576,
    min: 1048576,
    max: 104857600,
  },
  {
    group: "client_limits",
    field: "db_hwm_bytes",
    path: "client_limits.db_hwm_bytes",
    unit: "Bytes",
    isInteger: true,
    step: 1048576,
    min: 10485760,
  },
  {
    group: "client_limits",
    field: "disk_total_max_bytes",
    path: "client_limits.disk_total_max_bytes",
    unit: "Bytes",
    isInteger: true,
    step: 1048576,
    min: 20971520,
    max: 419430400,
  },
  {
    group: "client_limits",
    field: "unbookmarked_retention_days",
    path: "client_limits.unbookmarked_retention_days",
    unit: "days",
    isInteger: true,
    step: 1,
    min: 1,
  },
  {
    group: "client_limits",
    field: "audio_preload_buffer_sec",
    path: "client_limits.audio_preload_buffer_sec",
    unit: "sec",
    isInteger: false,
    step: 0.5,
    min: 2.0,
  },
  {
    group: "client_limits",
    field: "prev_guard_sec",
    path: "client_limits.prev_guard_sec",
    unit: "sec",
    isInteger: false,
    step: 0.5,
    min: 1.0,
  },
  {
    group: "client_limits",
    field: "rewind_step_sec",
    path: "client_limits.rewind_step_sec",
    unit: "sec",
    isInteger: false,
    step: 1.0,
    min: 5.0,
  },
  {
    group: "commercial",
    field: "q_free_standard_sec",
    path: "commercial.q_free_standard_sec",
    unit: "sec",
    isInteger: true,
    step: 60,
    min: 0,
  },
  {
    group: "commercial",
    field: "q_plus_standard_sec",
    path: "commercial.q_plus_standard_sec",
    unit: "sec",
    isInteger: true,
    step: 600,
    min: 0,
  },
  {
    group: "commercial",
    field: "q_pro_standard_sec",
    path: "commercial.q_pro_standard_sec",
    unit: "sec",
    isInteger: true,
    step: 600,
    min: 0,
  },
  {
    group: "commercial",
    field: "p_plus_usd",
    path: "commercial.p_plus_usd",
    unit: "USD",
    isInteger: false,
    step: 0.01,
    min: 0,
  },
  {
    group: "commercial",
    field: "p_pro_usd",
    path: "commercial.p_pro_usd",
    unit: "USD",
    isInteger: false,
    step: 0.01,
    min: 0,
  },
  {
    group: "commercial",
    field: "r_daily_fup",
    path: "commercial.r_daily_fup",
    unit: "次/day",
    isInteger: true,
    step: 1,
    min: 1,
  },
];

export function readParamValueBySpec(params: RuntimeParams, spec: RuntimeParamFieldSpec): number {
  const groupObj: object = params[spec.group];
  for (const [key, val] of Object.entries(groupObj)) {
    if (key === spec.field && typeof val === "number") {
      return val;
    }
  }
  return 0;
}

export function cloneRuntimeParams(source: RuntimeParams): RuntimeParams {
  return {
    selection: { ...source.selection },
    ingestion: { ...source.ingestion },
    reranker: { ...source.reranker },
    synthesis: { ...source.synthesis },
    client_limits: { ...source.client_limits },
    commercial: { ...source.commercial },
  };
}

export function updateRuntimeParamByPath(
  source: RuntimeParams,
  spec: RuntimeParamFieldSpec,
  nextValue: number,
): RuntimeParams {
  const next = cloneRuntimeParams(source);
  const targetGroup: Record<string, number> = {
    ...Object.fromEntries(Object.entries(next[spec.group])),
  };
  targetGroup[spec.field] = nextValue;
  if (spec.group === "selection") {
    next.selection = { ...next.selection, ...targetGroup };
  } else if (spec.group === "ingestion") {
    next.ingestion = { ...next.ingestion, ...targetGroup };
  } else if (spec.group === "reranker") {
    next.reranker = { ...next.reranker, ...targetGroup };
  } else if (spec.group === "synthesis") {
    next.synthesis = { ...next.synthesis, ...targetGroup };
  } else if (spec.group === "client_limits") {
    next.client_limits = { ...next.client_limits, ...targetGroup };
  } else {
    next.commercial = { ...next.commercial, ...targetGroup };
  }
  return next;
}

function checkSingleFieldBounds(spec: RuntimeParamFieldSpec, val: number): string | null {
  if (!Number.isFinite(val)) {
    return "必须为有限数值";
  }
  if (spec.isInteger && !Number.isInteger(val)) {
    return "必须为整数";
  }
  if (spec.min !== undefined && val < spec.min) {
    return `>= ${spec.min} ${spec.unit}`;
  }
  if (spec.exclusiveMin !== undefined && val <= spec.exclusiveMin) {
    return `> ${spec.exclusiveMin} ${spec.unit}`;
  }
  return checkUpperFieldBounds(spec, val);
}

function checkUpperFieldBounds(spec: RuntimeParamFieldSpec, val: number): string | null {
  if (spec.max !== undefined && val > spec.max) {
    return `<= ${spec.max} ${spec.unit}`;
  }
  if (spec.exclusiveMax !== undefined && val >= spec.exclusiveMax) {
    return `< ${spec.exclusiveMax} ${spec.unit}`;
  }
  return null;
}

function evaluateCrossFieldChecklist(params: RuntimeParams): readonly InvariantChecklistItem[] {
  const { n_brief, n_min, n_max, n_deep } = params.selection;
  const { w_u, w_d, w_s, theta_junk, theta_brief } = params.reranker;
  const { k_voice, t_hedge_ms, t_tts_timeout_ms } = params.synthesis;
  const { audio_lru_max_bytes, db_hwm_bytes, disk_total_max_bytes } = params.client_limits;

  const selectionOk = 1 <= n_brief && n_brief < n_min && n_min <= n_max && n_max < n_deep;
  const thetaOk = 0 < theta_junk && theta_junk < theta_brief && theta_brief < 1;
  const weightSumOk = w_u + w_d + w_s > 0;
  const voiceOk = Number.isInteger(k_voice) && k_voice >= 4;
  const hedgeOk = t_hedge_ms > 0 && t_hedge_ms < t_tts_timeout_ms;
  const diskOk = audio_lru_max_bytes + db_hwm_bytes < disk_total_max_bytes;

  return [
    {
      id: "SELECTION_ORDER",
      formula: "1 <= n_brief < n_min <= n_max < n_deep",
      passed: selectionOk,
      detailMessage: GATE_AND_SECURITY_COPY.selectionOrderError,
    },
    {
      id: "RERANKER_THETA_ORDER",
      formula: "0 < theta_junk < theta_brief < 1",
      passed: thetaOk,
      detailMessage: GATE_AND_SECURITY_COPY.thetaOrderError,
    },
    {
      id: "RERANKER_WEIGHT_SUM",
      formula: "w_u + w_d + w_s > 0",
      passed: weightSumOk,
      detailMessage: GATE_AND_SECURITY_COPY.weightSumError,
    },
    {
      id: "SYNTHESIS_VOICE_SLOTS",
      formula: "k_voice >= 4",
      passed: voiceOk,
      detailMessage: GATE_AND_SECURITY_COPY.voiceSlotsError,
    },
    {
      id: "SYNTHESIS_HEDGE_ORDER",
      formula: "0 < t_hedge_ms (ms) < t_tts_timeout_ms (ms)",
      passed: hedgeOk,
      detailMessage: GATE_AND_SECURITY_COPY.hedgeTimeoutOrderError,
    },
    {
      id: "CLIENT_DISK_BUDGET",
      formula: "audio_lru_max_bytes + db_hwm_bytes < disk_total_max_bytes (Bytes)",
      passed: diskOk,
      detailMessage: GATE_AND_SECURITY_COPY.diskBudgetError,
    },
  ];
}

const CHECKLIST_PATHS: Readonly<Record<string, readonly string[]>> = {
  SELECTION_ORDER: ["selection.n_brief", "selection.n_min", "selection.n_max", "selection.n_deep"],
  RERANKER_THETA_ORDER: ["reranker.theta_junk", "reranker.theta_brief"],
  RERANKER_WEIGHT_SUM: ["reranker.w_u", "reranker.w_d", "reranker.w_s"],
  SYNTHESIS_VOICE_SLOTS: ["synthesis.k_voice"],
  SYNTHESIS_HEDGE_ORDER: ["synthesis.t_hedge_ms", "synthesis.t_tts_timeout_ms"],
  CLIENT_DISK_BUDGET: [
    "client_limits.audio_lru_max_bytes",
    "client_limits.db_hwm_bytes",
    "client_limits.disk_total_max_bytes",
  ],
};

export function validateRuntimeParams(params: RuntimeParams): RuntimeParamValidationResult {
  const violations: InvariantViolation[] = [];

  for (const spec of RUNTIME_PARAM_FIELD_SPECS) {
    const val = readParamValueBySpec(params, spec);
    const failedConstraint = checkSingleFieldBounds(spec, val);
    if (failedConstraint !== null) {
      violations.push({
        code: `FIELD_BOUND_${spec.path}`,
        fieldPaths: [spec.path],
        message: interpolateCopy(GATE_AND_SECURITY_COPY.fieldBoundaryError, {
          field_name: spec.path,
          input_val: String(val),
          constraint_expr: failedConstraint,
        }),
      });
    }
  }

  const checklist = evaluateCrossFieldChecklist(params);
  for (const check of checklist) {
    if (!check.passed) {
      violations.push({
        code: check.id,
        fieldPaths: CHECKLIST_PATHS[check.id] ?? [],
        message: check.detailMessage,
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    checklist,
  };
}

export function computeRuntimeParamsDiff(
  before: RuntimeParams,
  after: RuntimeParams,
): readonly ParamFieldDiff[] {
  const diffs: ParamFieldDiff[] = [];
  for (const spec of RUNTIME_PARAM_FIELD_SPECS) {
    const beforeVal = readParamValueBySpec(before, spec);
    const afterVal = readParamValueBySpec(after, spec);
    if (beforeVal !== afterVal) {
      const meta = RUNTIME_PARAM_LABELS[spec.path];
      const rawDelta = Number((afterVal - beforeVal).toFixed(6));
      diffs.push({
        path: spec.path,
        group: spec.group,
        field: spec.field,
        label: meta?.label ?? spec.path,
        beforeValue: beforeVal,
        afterValue: afterVal,
        deltaValue: rawDelta,
        unit: spec.unit,
        constraintHint: meta?.hint ?? "",
      });
    }
  }
  return diffs;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flattenRecord(
  obj: Readonly<Record<string, unknown>>,
  prefix = "",
  out: Map<string, string> = new Map(),
): Map<string, string> {
  for (const [key, value] of Object.entries(obj)) {
    const fullPath = prefix ? `${prefix}.${key}` : key;
    if (isPlainRecord(value)) {
      flattenRecord(value, fullPath, out);
    } else {
      out.set(fullPath, value === undefined ? "未设置" : JSON.stringify(value));
    }
  }
  return out;
}

export function computeGenericPayloadDiff(
  beforePayload: Readonly<Record<string, unknown>>,
  afterPayload: Readonly<Record<string, unknown>>,
): readonly GenericPayloadDiffItem[] {
  const beforeMap = flattenRecord(beforePayload);
  const afterMap = flattenRecord(afterPayload);
  const allKeys = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()])).sort();
  return allKeys.map((pathKey) => {
    const beforeDisplay = beforeMap.get(pathKey) ?? "无";
    const afterDisplay = afterMap.get(pathKey) ?? "无";
    return {
      path: pathKey,
      beforeDisplay,
      afterDisplay,
      changed: beforeDisplay !== afterDisplay,
    };
  });
}

const ROOT_DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function validateDomainNameSanitized(domain: string): boolean {
  if (
    domain.includes("/") ||
    domain.includes("?") ||
    domain.includes("#") ||
    domain.includes(":")
  ) {
    return false;
  }
  return ROOT_DOMAIN_PATTERN.test(domain);
}

export function isValidSha256Hex(digest: string): boolean {
  return SHA256_HEX_PATTERN.test(digest);
}

export interface GoldenEvalPreviewResult {
  readonly passed: boolean;
  readonly failedCases: readonly string[];
  readonly reason: string | null;
}

function collectAcousticGoldenFailures(
  synthesis: RuntimeParams["synthesis"],
  failedCases: string[],
  reasons: string[],
): void {
  if (synthesis.target_loudness_lufs < -24 || synthesis.target_loudness_lufs > -12) {
    failedCases.push("case_11_ssml_acoustic_tags_and_repeat_flood");
    reasons.push("target_loudness_lufs 超出 [-24, -12] LUFS 广播安全范围");
  }
  if (synthesis.max_true_peak_dbtp > -0.5) {
    failedCases.push("case_11_ssml_acoustic_tags_and_repeat_flood");
    reasons.push("max_true_peak_dbtp 超过 -0.5 dBTP 防削波上限");
  }
  const hasExcessiveSilence =
    synthesis.t_sil_max_ms > 3000 ||
    synthesis.pause_turn_ms > 1500 ||
    synthesis.pause_topic_ms > 2000 ||
    synthesis.pause_narrative_ms > 2500;
  if (hasExcessiveSilence) {
    failedCases.push("case_11_ssml_acoustic_tags_and_repeat_flood");
    reasons.push("停顿或静音时长 (ms) 超出防死寂门禁阈值");
  }
}

function collectLatencyRerankGoldenFailures(
  candidate: RuntimeParams,
  failedCases: string[],
  reasons: string[],
): void {
  if (candidate.synthesis.t_tts_timeout_ms > 2200) {
    failedCases.push("case_01_same_lang_public_zh_lineage_and_image");
    reasons.push("t_tts_timeout_ms (ms) 超出冷启动首包延迟 P95 预算 (2200 ms)");
  }
  if (candidate.reranker.w_d === 0 && candidate.reranker.w_s === 0) {
    failedCases.push("case_07_inj_ranking_manipulation");
    reasons.push("同时将 w_d 与 w_s 置零会破坏反操纵重排门禁");
  }
  if (candidate.reranker.beta_op > 5 || candidate.reranker.beta_warn > 5) {
    failedCases.push("case_07_inj_ranking_manipulation");
    reasons.push("提权乘数超过 5.0 存在排序劫持风险");
  }
  if (candidate.ingestion.tau_lineage < 0.5) {
    failedCases.push("case_05_cross_lang_polarity_numbers_and_video_asr");
    reasons.push("tau_lineage 低于 0.5 会导致评论回复树退化");
  }
}

export function evaluateGoldenEvalPreview(candidate: RuntimeParams): GoldenEvalPreviewResult {
  const failedCases: string[] = [];
  const reasons: string[] = [];
  collectAcousticGoldenFailures(candidate.synthesis, failedCases, reasons);
  collectLatencyRerankGoldenFailures(candidate, failedCases, reasons);
  const uniqueFailed = [...new Set(failedCases)];
  if (uniqueFailed.length > 0) {
    return {
      passed: false,
      failedCases: uniqueFailed,
      reason: reasons.join("; "),
    };
  }
  return {
    passed: true,
    failedCases: [],
    reason: null,
  };
}
