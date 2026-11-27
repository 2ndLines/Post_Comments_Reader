import { buildTestbenchHeaders } from "./api/run.ts";
import type {
  AsrBackcheckReportDto,
  GateSuiteName,
  GatesReportDto,
  InspectRunReportDto,
  RegionCode,
  RunnerHealthInfo,
  VoiceCalibrationReportDto,
} from "./testbench-types.ts";

async function parseApiResponse<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { error_code?: string; message?: string };
  if (!response.ok) {
    const code = payload.error_code ?? `HTTP_${response.status}`;
    const msg = payload.message ?? "Testbench runner request failed";
    throw new Error(`${code}: ${msg}`);
  }
  return payload;
}

export async function fetchRunnerHealth(): Promise<RunnerHealthInfo> {
  const res = await fetch("/healthz", { headers: buildTestbenchHeaders() });
  return parseApiResponse<RunnerHealthInfo>(res);
}

export async function postAsrBackcheck(input: {
  readonly expected_text: string;
  readonly actual_text: string;
  readonly max_cer: number;
}): Promise<AsrBackcheckReportDto> {
  const res = await fetch("/api/asr/backcheck", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(input),
  });
  return parseApiResponse<AsrBackcheckReportDto>(res);
}

export async function postVoiceCalibration(input: {
  readonly region_code: RegionCode;
  readonly samples: readonly {
    readonly voice_id: string;
    readonly resolved_voice_id: string;
    readonly provider_id?: string;
    readonly measured_lufs: number;
    readonly measured_true_peak_dbtp: number;
  }[];
}): Promise<VoiceCalibrationReportDto> {
  const res = await fetch("/api/calibrator/voices", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(input),
  });
  return parseApiResponse<VoiceCalibrationReportDto>(res);
}

export async function postLocalExportVoicesYaml(input: {
  readonly relative_path: string;
  readonly yaml_content: string;
}): Promise<{
  readonly written_path: string;
  readonly sha256: string;
  readonly written_bytes: number;
}> {
  const res = await fetch("/local/export-to-config", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({
      domain: "voices",
      relative_path: input.relative_path,
      yaml_content: input.yaml_content,
    }),
  });
  return parseApiResponse<{
    readonly written_path: string;
    readonly sha256: string;
    readonly written_bytes: number;
  }>(res);
}

export async function postInspectSampleRun(regionCode: RegionCode): Promise<InspectRunReportDto> {
  const isCn = regionCode === "CN-Region";
  const units = isCn
    ? [
        {
          unit_id: "tb_cn_post",
          unit_kind: "POST_BODY",
          author_id: "op_tb_1",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 18,
          published_offset_hours: 1,
          clean_text: "这款便携滤水壶在高原实测半年流速稳定，未出现渗漏。",
          text_sha256: "aa4f5511ab71763c541cf52c1f0882c052f1a99e8e43508cd98b4fc592ac9475",
        },
        {
          unit_id: "tb_cn_c1",
          unit_kind: "COMMENT",
          author_id: "net_tb_1",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 12,
          published_offset_hours: 2,
          clean_text: "实测建议：零度以下过夜前务必排空滤芯内部余水。",
          text_sha256: "b2f296ca8854c7ff6ddd18a6c5f4d0a076e3bdc2ea278ee109c98e1606cafbd3",
        },
      ]
    : [
        {
          unit_id: "tb_intl_post",
          unit_kind: "POST_BODY",
          author_id: "op_tb_1",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 18,
          published_offset_hours: 1,
          clean_text:
            "Six months testing this alpine water filter showed steady flow and zero leaks.",
          text_sha256: "18018a4bb79000e4b2a933d20699601535887f5bd51ab6def3a5cd83f2e4cadd",
        },
        {
          unit_id: "tb_intl_c1",
          unit_kind: "COMMENT",
          author_id: "net_tb_1",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 12,
          published_offset_hours: 2,
          clean_text: "Drain the hollow fiber element completely before freezing nights.",
          text_sha256: "73ef077768414e220cde93f53078f029dd8d550746c4fdc22757d35a2d995891",
        },
      ];

  const res = await fetch("/api/inspect/run", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({
      post_id: isCn ? "post_tb_inspect_cn" : "post_tb_inspect_intl",
      region_code: regionCode,
      cache_domain: "PUBLIC",
      language_prefs: {
        target_lang: isCn ? "zh-CN" : "en-US",
        passthrough_langs: [],
        per_post_override: "AUTO",
      },
      director_prefs: {
        playback_style: "SOLO_RADIO",
        density_tier: "STANDARD",
        op_must_read: true,
        pitfall_boost: true,
        filter_low_info: false,
      },
      units,
    }),
  });
  return parseApiResponse<InspectRunReportDto>(res);
}

export async function postGatesRun(input: {
  readonly region: RegionCode;
  readonly suite: GateSuiteName;
}): Promise<GatesReportDto> {
  const res = await fetch("/api/gates/run", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(input),
  });
  return parseApiResponse<GatesReportDto>(res);
}
