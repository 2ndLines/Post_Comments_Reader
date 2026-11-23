import type {
  AiGuardMetricsResponse,
  IngestionDomainHealthItem,
  IngestionHealthResponse,
  ProductBehaviorInsightsResponse,
  ProviderAndCacheStatusResponse,
  RegionCode,
  SanitizedAccountSupportView,
  SloSummaryResponse,
} from "../../domain/contracts.ts";
import type {
  ExactAccountLookupFilter,
  ExceptionLogFilter,
  RawExceptionLogSource,
  RegionalTelemetryPort,
} from "../../ports/index.ts";

const SAFE_ROOT_DOMAIN_REGEX = /^[a-z0-9.-]+$/;

export function extractGeneralizedRootDomain(rawUrlOrDomain: string): string {
  const trimmed = rawUrlOrDomain.trim();
  let candidateHost = trimmed;
  if (trimmed.includes("://")) {
    try {
      candidateHost = new URL(trimmed).hostname;
    } catch {
      candidateHost = trimmed.split("://")[1] ?? trimmed;
    }
  }
  const slashIdx = candidateHost.indexOf("/");
  const withoutPath = slashIdx >= 0 ? candidateHost.slice(0, slashIdx) : candidateHost;
  const queryIdx = withoutPath.indexOf("?");
  const withoutQuery = queryIdx >= 0 ? withoutPath.slice(0, queryIdx) : withoutPath;
  const hashIdx = withoutQuery.indexOf("#");
  const withoutHash = hashIdx >= 0 ? withoutQuery.slice(0, hashIdx) : withoutQuery;
  const colonIdx = withoutHash.indexOf(":");
  const withoutPort = colonIdx >= 0 ? withoutHash.slice(0, colonIdx) : withoutHash;

  const normalized = withoutPort.toLowerCase().replace(/^www\./, "");
  if (normalized.length > 0 && SAFE_ROOT_DOMAIN_REGEX.test(normalized)) {
    return normalized;
  }
  return "unknown.invalid";
}

interface RawIngestionSample {
  rawOriginUrl: string;
  grabSuccessRate: number;
  timeoutRate: number;
  lineageDegradedRate: number;
}

interface RegionalRuntimeState {
  cloudDegradeActive: boolean;
  primaryTtsCircuitOpen: boolean;
  purgedCacheSha256Set: Set<string>;
}

interface StoredMockAccount {
  storeTransactionId: string;
  view: SanitizedAccountSupportView;
}

function createInitialMockAccounts(): Map<string, StoredMockAccount> {
  const baseEpochMs = Date.parse("2026-11-20T12:00:00.000Z");
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  const entries: Array<[string, StoredMockAccount]> = [
    [
      "acc_cn_masked_8801",
      {
        storeTransactionId: "txn_apple_cn_90001",
        view: {
          masked_account_id: "acc_cn_masked_8801",
          home_region: "CN-Region",
          subscription_tier: "PLUS",
          subscription_expires_epoch_ms: baseEpochMs + thirtyDaysMs,
          remaining_monthly_standard_sec: 24_600,
          daily_fup_used_count: 14,
          daily_fup_limit_count: 60,
          recent_ledger_events: [
            {
              occurred_at_epoch_ms: baseEpochMs - 3_600_000,
              delta_standard_sec: -185,
              event_code: "STREAM_SEGMENT_DEBIT",
              cache_hit_exempt: false,
            },
            {
              occurred_at_epoch_ms: baseEpochMs - 7_200_000,
              delta_standard_sec: 0,
              event_code: "CACHE_REPLAY_EXEMPT",
              cache_hit_exempt: true,
            },
          ],
        },
      },
    ],
    [
      "acc_cn_masked_8802",
      {
        storeTransactionId: "txn_apple_cn_90002",
        view: {
          masked_account_id: "acc_cn_masked_8802",
          home_region: "CN-Region",
          subscription_tier: "FREE",
          subscription_expires_epoch_ms: null,
          remaining_monthly_standard_sec: 0,
          daily_fup_used_count: 8,
          daily_fup_limit_count: 60,
          recent_ledger_events: [
            {
              occurred_at_epoch_ms: baseEpochMs - 1_800_000,
              delta_standard_sec: -120,
              event_code: "QUOTA_EXHAUSTED_HANDOVER",
              cache_hit_exempt: false,
            },
          ],
        },
      },
    ],
    [
      "acc_gl_masked_7701",
      {
        storeTransactionId: "txn_stripe_gl_80001",
        view: {
          masked_account_id: "acc_gl_masked_7701",
          home_region: "Global-Region",
          subscription_tier: "PRO",
          subscription_expires_epoch_ms: baseEpochMs + thirtyDaysMs,
          remaining_monthly_standard_sec: 118_400,
          daily_fup_used_count: 21,
          daily_fup_limit_count: 60,
          recent_ledger_events: [
            {
              occurred_at_epoch_ms: baseEpochMs - 2_400_000,
              delta_standard_sec: -310,
              event_code: "STREAM_SEGMENT_DEBIT",
              cache_hit_exempt: false,
            },
          ],
        },
      },
    ],
  ];
  return new Map(entries);
}

function createSeededDirtyExceptionLogs(): RawExceptionLogSource[] {
  const baseEpochMs = Date.parse("2026-11-20T10:00:00.000Z");
  return [
    {
      event_id: "evt_cn_tts_timeout_0001",
      occurred_at_epoch_ms: baseEpochMs - 600_000,
      region_code: "CN-Region",
      service_name: "backend-orchestrator",
      service_version: "2.6.0",
      ephemeral_task_id: "tsk_ephem_cn_9901",
      error_code: "TTS_PRIMARY_FIRST_BYTE_TIMEOUT",
      status_code: 504,
      elapsed_ms: 1018,
      stack_frames: [
        {
          module_file:
            "src/synthesis/hedged_tts_client.ts?raw_url=https://www.zhihu.com/question/123&cookie=sid_secret",
          line_number: 142,
          symbol_name: "HedgedTtsClient.synthesizeSegment",
          local_vars_dump: "SENSITIVE_LOCAL_POST_TEXT_DO_NOT_LEAK",
        },
        {
          module_file: "src/pipeline/stream_coordinator.ts",
          line_number: 88,
          symbol_name: "StreamCoordinator.dispatchUtterance",
        },
      ],
      raw_post_body: "SENSITIVE_RAW_POST_BODY_CN_NEVER_EXPORT_001",
      raw_comment_body: "SENSITIVE_RAW_COMMENT_BODY_CN_NEVER_EXPORT_002",
      raw_source_url: "https://www.zhihu.com/question/99887766/answer/11223344?utm_token=secret",
      raw_cookie_header: "z_c0=SECRET_THIRD_PARTY_COOKIE_TOKEN_CN_8877; session=priv_abc",
      raw_request_headers: {
        authorization: "Bearer raw_user_access_jwt_secret",
        cookie: "z_c0=SECRET_THIRD_PARTY_COOKIE_TOKEN_CN_8877",
      },
      real_uid_internal: "real_user_uid_cn_554433",
    },
    {
      event_id: "evt_cn_polarity_retry_0002",
      occurred_at_epoch_ms: baseEpochMs - 300_000,
      region_code: "CN-Region",
      service_name: "backend-bff",
      service_version: "2.6.0",
      ephemeral_task_id: "tsk_ephem_cn_9902",
      error_code: "SANITY_POLARITY_GUARD_ABORT",
      status_code: 422,
      elapsed_ms: 640,
      stack_frames: [
        {
          module_file: "src/guards/polarity_verifier.ts",
          line_number: 57,
          symbol_name: "PolarityVerifier.verifyNumbersAndNegation",
        },
      ],
      raw_post_body: "SENSITIVE_RAW_POST_BODY_POLARITY_TEST",
      raw_cookie_header: "sid=SECRET_COOKIE_SECOND_RECORD",
    },
    {
      event_id: "evt_gl_tts_timeout_0003",
      occurred_at_epoch_ms: baseEpochMs - 450_000,
      region_code: "Global-Region",
      service_name: "backend-orchestrator",
      service_version: "2.6.0",
      ephemeral_task_id: "tsk_ephem_gl_7701",
      error_code: "TTS_PRIMARY_FIRST_BYTE_TIMEOUT",
      status_code: 504,
      elapsed_ms: 1045,
      stack_frames: [
        {
          module_file:
            "src/synthesis/hedged_tts_client.ts?source=https://reddit.com/r/coffee/secret",
          line_number: 142,
          symbol_name: "HedgedTtsClient.synthesizeSegment",
        },
      ],
      raw_post_body: "SENSITIVE_GLOBAL_POST_BODY_NEVER_EXPORT",
      raw_source_url: "https://www.reddit.com/r/coffee/comments/secret123/private_thread?ref=share",
      raw_cookie_header: "reddit_session=SECRET_GLOBAL_COOKIE_999",
    },
  ];
}

function cloneAccountView(view: SanitizedAccountSupportView): SanitizedAccountSupportView {
  return {
    ...view,
    recent_ledger_events: view.recent_ledger_events.map((evt) => ({ ...evt })),
  };
}

export class LocalTelemetryAdapter implements RegionalTelemetryPort {
  private readonly regionalState: Record<RegionCode, RegionalRuntimeState> = {
    "CN-Region": {
      cloudDegradeActive: false,
      primaryTtsCircuitOpen: false,
      purgedCacheSha256Set: new Set<string>(),
    },
    "Global-Region": {
      cloudDegradeActive: false,
      primaryTtsCircuitOpen: false,
      purgedCacheSha256Set: new Set<string>(),
    },
  };

  private readonly accounts: Map<string, StoredMockAccount> = createInitialMockAccounts();
  private readonly rawLogs: RawExceptionLogSource[] = createSeededDirtyExceptionLogs();

  public injectRawExceptionLogsForTesting(extraLogs: readonly RawExceptionLogSource[]): void {
    this.rawLogs.push(...extraLogs);
  }

  public getSloSummary(regionCode: RegionCode, windowMin: number): SloSummaryResponse {
    const isCn = regionCode === "CN-Region";
    return {
      region_code: regionCode,
      window_min: windowMin,
      current_qps: isCn ? 48.6 : 62.4,
      active_sse_streams: isCn ? 312 : 428,
      ttfa_same_lang_cold_p95_ms: isCn ? 1180 : 1240,
      ttfa_cross_lang_cold_p95_ms: isCn ? 2310 : 2390,
      ttfa_cache_hit_p95_ms: isCn ? 185 : 192,
      audio_playback_stall_ratio: 0.0004,
      hedged_failover_switch_p95_ms: 34,
      p0_counters: {
        client_sha256_verify_fail_total: 0,
        private_cache_cross_access_total: 0,
        third_party_cookie_egress_total: 0,
        zdr_real_uid_leak_total: 0,
        adjacent_speaker_voice_collision_total: 0,
      },
    };
  }

  public getAiGuardMetrics(_regionCode: RegionCode, windowMin: number): AiGuardMetricsResponse {
    return {
      window_min: windowMin,
      tier_1_share_pct: 84.5,
      tier_2_share_pct: 14.2,
      tier_3_share_pct: 1.3,
      tier_3_original_audio_block_rate: 1.0,
      hallucinated_unit_drop_rate: 0.0012,
      lineage_degraded_flatten_rate: 0.048,
      polarity_check_retry_rate: 0.014,
      polarity_check_block_rate: 0.0018,
      transition_template_fallback_rate: 0.0065,
      compliance_audit_abort_rate: 0.0009,
    };
  }

  public getIngestionHealth(regionCode: RegionCode, windowMin: number): IngestionHealthResponse {
    const rawSamples: RawIngestionSample[] =
      regionCode === "CN-Region"
        ? [
            {
              rawOriginUrl:
                "https://www.zhihu.com/question/65432198/answer/998877?utm_source=share#head",
              grabSuccessRate: 0.986,
              timeoutRate: 0.008,
              lineageDegradedRate: 0.032,
            },
            {
              rawOriginUrl: "https://www.v2ex.com/t/1088991?p=2#reply40",
              grabSuccessRate: 0.992,
              timeoutRate: 0.004,
              lineageDegradedRate: 0.019,
            },
            {
              rawOriginUrl: "https://sspai.com/post/89123?client=ios",
              grabSuccessRate: 0.941,
              timeoutRate: 0.031,
              lineageDegradedRate: 0.164,
            },
          ]
        : [
            {
              rawOriginUrl:
                "https://www.reddit.com/r/espresso/comments/1abc99/boiler_review/?context=3",
              grabSuccessRate: 0.989,
              timeoutRate: 0.006,
              lineageDegradedRate: 0.027,
            },
            {
              rawOriginUrl: "https://news.ycombinator.com/item?id=40112233",
              grabSuccessRate: 0.995,
              timeoutRate: 0.002,
              lineageDegradedRate: 0.011,
            },
          ];

    const domains: IngestionDomainHealthItem[] = rawSamples.map((sample) => ({
      source_domain: extractGeneralizedRootDomain(sample.rawOriginUrl),
      grab_success_rate: sample.grabSuccessRate,
      timeout_rate: sample.timeoutRate,
      lineage_degraded_rate: sample.lineageDegradedRate,
      anomaly_alert: sample.lineageDegradedRate > 0.15 || sample.grabSuccessRate < 0.95,
    }));

    return {
      window_min: windowMin,
      domains,
    };
  }

  public getProviderAndCacheStatus(
    regionCode: RegionCode,
    targetHitRatePct: number,
  ): ProviderAndCacheStatusResponse {
    const state = this.regionalState[regionCode];
    const primaryProvider = regionCode === "CN-Region" ? "aliyun-cosyvoice-v2" : "azure-neural-hd";
    const backupProvider =
      regionCode === "CN-Region" ? "volcengine-tts-pro" : "elevenlabs-turbo-v2_5";

    return {
      cloud_degrade_active: state.cloudDegradeActive,
      tts_routes: [
        {
          provider_name: primaryProvider,
          route_role: "PRIMARY",
          circuit_open: state.primaryTtsCircuitOpen,
          first_byte_p95_ms: 410,
          error_rate: state.primaryTtsCircuitOpen ? 0.18 : 0.003,
          hedge_trigger_rate: 0.042,
        },
        {
          provider_name: backupProvider,
          route_role: "BACKUP_HEDGED",
          circuit_open: false,
          first_byte_p95_ms: 465,
          error_rate: 0.002,
          hedge_trigger_rate: 0.0,
        },
      ],
      public_cache: {
        hit_rate_pct: 54.8,
        target_hit_rate_pct: targetHitRatePct,
        storage_used_bytes: 18_790_481_920,
        lufs_archive_backlog_count: 14,
      },
      private_cache: {
        active_encrypted_objects: 1290,
        ttl_destruction_compliance_pct: 100.0,
      },
    };
  }

  public applyEmergencyCircuitBreak(
    regionCode: RegionCode,
    actionTarget: "PRIMARY_TTS_CIRCUIT_OPEN" | "CLOUD_FULL_DEGRADE_MODE",
    enableFlag: boolean,
  ): void {
    const state = this.regionalState[regionCode];
    if (actionTarget === "PRIMARY_TTS_CIRCUIT_OPEN") {
      state.primaryTtsCircuitOpen = enableFlag;
    } else {
      state.cloudDegradeActive = enableFlag;
    }
  }

  public purgePublicCacheSegment(
    regionCode: RegionCode,
    contentSha256: string,
    _reasonCode: "LOUDNESS_OUT_OF_SPEC" | "CORRUPTED_FRAME" | "COMPLIANCE_TAKEDOWN",
  ): void {
    this.regionalState[regionCode].purgedCacheSha256Set.add(contentSha256);
  }

  public getProductBehaviorInsights(
    _regionCode: RegionCode,
    _startDate: string,
    _endDate: string,
    targetCompletionRatePct: number,
  ): ProductBehaviorInsightsResponse {
    return {
      overall_completion_rate_pct: 68.4,
      target_completion_rate_pct: targetCompletionRatePct,
      post_body_early_skip_pct: 11.2,
      comment_mid_skip_pct: 16.5,
      rewind_trigger_rate_pct: 9.8,
      offline_fallback_play_pct: 3.4,
      density_distribution: {
        brief_pct: 26.0,
        standard_pct: 58.5,
        deep_pct: 15.5,
      },
      director_mode_distribution: [
        { director_mode: "ROUNDTABLE", share_pct: 42.0, completion_rate_pct: 71.2 },
        { director_mode: "SOLO_RADIO", share_pct: 24.5, completion_rate_pct: 66.8 },
        { director_mode: "FIRESIDE", share_pct: 16.0, completion_rate_pct: 69.5 },
        { director_mode: "RAPID_FIRE", share_pct: 11.5, completion_rate_pct: 63.1 },
        { director_mode: "CROWDSOURCED_LIST", share_pct: 6.0, completion_rate_pct: 67.0 },
      ],
    };
  }

  public queryRawExceptionLogs(
    regionCode: RegionCode,
    filter: ExceptionLogFilter,
  ): RawExceptionLogSource[] {
    return this.rawLogs.filter((item) => {
      if (item.region_code !== regionCode) {
        return false;
      }
      if (
        item.occurred_at_epoch_ms < filter.startEpochMs ||
        item.occurred_at_epoch_ms > filter.endEpochMs
      ) {
        return false;
      }
      if (filter.serviceName !== undefined && item.service_name !== filter.serviceName) {
        return false;
      }
      if (filter.errorCode !== undefined && item.error_code !== filter.errorCode) {
        return false;
      }
      if (
        filter.ephemeralTaskId !== undefined &&
        item.ephemeral_task_id !== filter.ephemeralTaskId
      ) {
        return false;
      }
      return true;
    });
  }

  public lookupSanitizedAccount(
    regionCode: RegionCode,
    credential: ExactAccountLookupFilter,
  ): SanitizedAccountSupportView | null {
    for (const stored of this.accounts.values()) {
      if (stored.view.home_region !== regionCode) {
        continue;
      }
      const matchesAccount =
        credential.exactMaskedAccountId === undefined ||
        stored.view.masked_account_id === credential.exactMaskedAccountId;
      const matchesTxn =
        credential.storeTransactionId === undefined ||
        stored.storeTransactionId === credential.storeTransactionId;
      if (matchesAccount && matchesTxn) {
        return cloneAccountView(stored.view);
      }
    }
    return null;
  }

  public creditAccountCompensation(
    regionCode: RegionCode,
    maskedAccountId: string,
    deltaStandardSec: number,
    occurredAtEpochMs: number,
  ): boolean {
    const stored = this.accounts.get(maskedAccountId);
    if (stored === undefined || stored.view.home_region !== regionCode) {
      return false;
    }
    stored.view.remaining_monthly_standard_sec += deltaStandardSec;
    stored.view.recent_ledger_events.unshift({
      occurred_at_epoch_ms: occurredAtEpochMs,
      delta_standard_sec: deltaStandardSec,
      event_code: "ADMIN_COMPENSATION_CREDIT",
      cache_hit_exempt: false,
    });
    return true;
  }
}
