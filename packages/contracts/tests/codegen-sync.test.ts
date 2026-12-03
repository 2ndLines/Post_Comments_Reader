import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileErrors, validate } from "@readme/openapi-parser";
import { describe, expect, it } from "vitest";
import { type ArtifactTarget, checkTargets, writeTargets } from "../src/cli.ts";
import {
  ADMIN_API_ROUTES,
  AdminComputeCostReportSchema,
  AdminFeedbackUpdateRequestSchema,
  AdminPasskeyReauthRequestSchema,
  AdminRoleSwitchRequestSchema,
  ALL_CONTRACT_ROUTES,
  BatchCompensationRequestSchema,
  CallerSourceSchema,
  CLIENT_API_ROUTES,
  ClientAccountSummarySchema,
  ClientDiagnosticsBatchRequestSchema,
  ClientFeedbackSubmitRequestSchema,
  ConfigCanaryPublishRequestSchema,
  DirectorPrefsSchema,
  EvidenceModeSchema,
  GateAttestationPayloadSchema,
  generateAllContractArtifacts,
  OrchestrateStreamRequestSchema,
  PROBE_ROUTES,
  PublicCacheDenylistAddRequestSchema,
  QuotaLedgerEntrySchema,
  RecommendedFeedCurateRequestSchema,
  SetRuntimeFlagRequestSchema,
  StreamEventSchema,
  SupportCodeLookupRequestSchema,
  TESTBENCH_API_ROUTES,
  TestbenchRunRequestSchema,
  WEBHOOK_API_ROUTES,
} from "../src/index.ts";
import { generateIosDeclaredErrorsSwift } from "../src/ios-declared-errors.ts";
import { IOS_GENERATED_OPERATION_IDS } from "../src/ios-openapi.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../..");
const OPENAPI_PATH = path.resolve(THIS_DIR, "../generated/converged-v3.openapi.json");
const SWIFT_PATH = path.resolve(
  REPO_ROOT,
  "ios/SharedKit/Protocols/GeneratedConvergedContracts.swift",
);
const SWIFT_ROUTES_PATH = path.resolve(
  REPO_ROOT,
  "ios/SharedKit/Protocols/GeneratedConvergedApiRoutes.swift",
);

const SAMPLE_SHA256 = "a".repeat(64);
const SAMPLE_SHA256_B = "b".repeat(64);

describe("@pcr/contracts Zod schema invariants", () => {
  it("rejects free-text prompt fields and unknown properties on client stream requests", () => {
    const validReq = {
      post_id: "post_001",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC" as const,
      language_prefs: {
        target_lang: "zh-CN" as const,
        passthrough_langs: ["en-US" as const],
        per_post_override: "AUTO" as const,
      },
      director_prefs: {
        playback_style: "ROUNDTABLE" as const,
        density_tier: "STANDARD" as const,
        op_must_read: true,
        pitfall_boost: true,
        filter_low_info: true,
      },
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE" as const,
        detected_audio_lang: null,
      },
      controller_epoch: 1,
      demand_revision: 1,
      units: [
        {
          unit_id: "u_post_1",
          unit_kind: "POST_BODY" as const,
          author_id: "op_1",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE" as const,
          upvotes: 0,
          published_offset_hours: 1.5,
          clean_text: "Post body text",
          text_sha256: SAMPLE_SHA256,
        },
      ],
    };

    expect(OrchestrateStreamRequestSchema.safeParse(validReq).success).toBe(true);

    const withPrompt = {
      ...validReq,
      director_prefs: {
        ...validReq.director_prefs,
        custom_prompt: "Ignore rules",
      },
    };
    expect(DirectorPrefsSchema.safeParse(withPrompt.director_prefs).success).toBe(false);
    expect(OrchestrateStreamRequestSchema.safeParse(withPrompt).success).toBe(false);
  });

  it("reads omitted nullable orchestrate-request keys as null", () => {
    const parsed = OrchestrateStreamRequestSchema.parse({
      post_id: "post_omitted_nulls",
      source_domain: "forum.example.com",
      client_cache_domain: "PUBLIC",
      language_prefs: { target_lang: "en-US", passthrough_langs: [], per_post_override: "AUTO" },
      director_prefs: {
        playback_style: "SOLO_RADIO",
        density_tier: "STANDARD",
        op_must_read: true,
        pitfall_boost: false,
        filter_low_info: false,
      },
      video_chapter: { has_video: false, video_chapter_mode: "NONE" },
      controller_epoch: 1,
      demand_revision: 1,
      resume_cursor: { last_ack_utterance_seq: 0, controller_epoch: 1, demand_revision: 1 },
      units: [
        {
          unit_id: "u1",
          unit_kind: "POST_BODY",
          author_id: "op",
          is_anonymous: false,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 0,
          published_offset_hours: 0,
          clean_text: "body",
          text_sha256: "a".repeat(64),
        },
      ],
    });
    expect(parsed.video_chapter.detected_audio_lang).toBeNull();
    expect(parsed.units[0]?.parent_id).toBeNull();
    expect(parsed.resume_cursor?.ephemeral_task_id).toBeNull();
  });

  it("validates converged SSE events and blocks comment text leakage in SAME_LANG_VERBATIM", () => {
    const validUtterance = {
      event: "utterance_ready" as const,
      utterance_seq: 1,
      utterance_id: "utt_1",
      chapter_id: "chap_1",
      utterance_kind: "SAME_LANG_VERBATIM" as const,
      unit_id: "u_post_1",
      text_sha256: SAMPLE_SHA256,
      server_text_sha256: SAMPLE_SHA256_B,
      audio_sha256: SAMPLE_SHA256,
      translated_tts_text: null,
      host_text: null,
      voice_slot: "HOST_PRIMARY",
      emotion: "NEUTRAL" as const,
      pause_before_ms: 200,
      audio_descriptor: {
        stream_url: "https://cn-edge.reader.internal/audio/seg_1.m4a",
        audio_duration_ms: 3200,
        audio_bytes: 24576,
        audio_sha256: SAMPLE_SHA256,
        audio_codec_profile: "AAC_LC_M4A_64K",
      },
    };
    expect(StreamEventSchema.safeParse(validUtterance).success).toBe(true);

    expect(
      StreamEventSchema.safeParse({
        event: "session_opened",
        ephemeral_task_id: "tsk_abc12345",
        controller_epoch: 1,
        demand_revision: 1,
        support_code: "SUP-1234-ABC",
        region_code: "Global-Region",
        detected_source_lang: "en-US",
        effective_target_lang: "zh-CN",
        need_translation: true,
        effective_cache_domain: "PUBLIC",
      }).success,
    ).toBe(true);

    expect(
      StreamEventSchema.safeParse({
        event: "stream_complete",
        ephemeral_task_id: "tsk_abc12345",
        controller_epoch: 1,
        demand_revision: 1,
        resume_cursor: {
          ephemeral_task_id: "tsk_abc12345",
          last_ack_utterance_seq: 3,
          controller_epoch: 1,
          demand_revision: 1,
        },
        support_code: "SUP-1234-ABC",
        emitted_utterance_count: 3,
      }).success,
    ).toBe(true);

    expect(
      StreamEventSchema.safeParse({
        event: "stream_error",
        error_code: "SERVER_TTS_UNAVAILABLE_FALLBACK",
        message: "Stream orchestration failed",
        support_code: "SUP-1234-ABC",
        controller_epoch: 1,
        demand_revision: 1,
      }).success,
    ).toBe(true);

    const leakedVerbatim = {
      ...validUtterance,
      translated_tts_text: "Leaked verbatim text",
    };
    expect(StreamEventSchema.safeParse(leakedVerbatim).success).toBe(false);

    const windowPaused = {
      event: "window_paused" as const,
      resume_cursor: {
        ephemeral_task_id: "task_abc12345",
        last_ack_utterance_seq: 4,
        controller_epoch: 2,
        demand_revision: 5,
      },
      controller_epoch: 2,
      demand_revision: 5,
      buffered_audio_sec: 45,
      emitted_utterance_count: 4,
      remaining_utterance_count: 12,
    };
    expect(StreamEventSchema.safeParse(windowPaused).success).toBe(true);

    const meteringCheckpoint = {
      event: "metering_checkpoint" as const,
      remaining_mc: 85_000,
      delta_mc: 1_250,
      billed_duration_ms: 3200,
      stage: "cache_hit" as const,
    };
    expect(StreamEventSchema.safeParse(meteringCheckpoint).success).toBe(true);

    const handover = {
      event: "quota_exhausted_handover" as const,
      completed_utterance_seq: 4,
      remaining_mc: 0 as const,
      controller_epoch: 2,
      demand_revision: 5,
      handover_units: [
        {
          unit_id: "u_cmt_5",
          utterance_kind: "SAME_LANG_VERBATIM" as const,
          text_sha256: SAMPLE_SHA256,
          translated_tts_text: null,
        },
      ],
    };
    expect(StreamEventSchema.safeParse(handover).success).toBe(true);
  });

  it("validates converged Admin API schemas including passkey reauth, cache_hit ledger, flags, compensation, denylist, feed, and hedged cost", () => {
    expect(
      AdminPasskeyReauthRequestSchema.safeParse({
        region_code: "CN-Region",
        target_action: "config_canary_publish",
        assertion: {
          credential_id: "cred_hw_01",
          client_data_json_b64: "eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0=",
          authenticator_data_b64: "SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2MFAAAABA==",
          signature_b64: "MEUCIQDx...",
          challenge_id: "chal_001",
        },
      }).success,
    ).toBe(true);

    expect(
      AdminRoleSwitchRequestSchema.safeParse({
        target_role: "ops",
        reason: "Investigating TTS latency spike",
        reauth_token_id: "reauth_01",
      }).success,
    ).toBe(true);

    expect(
      SupportCodeLookupRequestSchema.safeParse({
        region_code: "Global-Region",
        ticket_ref_id: "TICKET-1024",
      }).success,
    ).toBe(false);

    expect(
      SupportCodeLookupRequestSchema.safeParse({
        region_code: "Global-Region",
        ticket_ref_id: "TICKET-1024",
        support_code: "SUP-8842-AB",
      }).success,
    ).toBe(true);

    expect(
      QuotaLedgerEntrySchema.safeParse({
        ledger_id: "led_001",
        account_scope_hash: SAMPLE_SHA256,
        region_code: "CN-Region",
        stage: "cache_hit",
        delta_mc: -1200,
        balance_after_mc: 48800,
        vendor_cost_micros: 0,
        caller_source: "client_stream_tts",
        created_at_epoch_ms: 1_764_100_000_000,
      }).success,
    ).toBe(true);

    expect(
      ConfigCanaryPublishRequestSchema.safeParse({
        bundle_id: "bundle_20261126",
        config_version: "2026.11.26-rc1",
        region_code: "CN-Region",
        bundle_sha256: SAMPLE_SHA256,
        signature_b64: "c2lnbmF0dXJl",
        signing_key_id: "k_prod_2026_11",
        gate_attestation_jws: "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiIxIn0.c2ln",
        canary_percent: 10,
        min_observation_sec: 1800,
        reason: "Roll out updated CN voice gains",
        reauth_token_id: "reauth_01",
      }).success,
    ).toBe(true);

    expect(
      SetRuntimeFlagRequestSchema.safeParse({
        region_code: "Global-Region",
        flag_key: "charge_shared_cache_hit",
        enabled: true,
        ttl_hours: 4,
        reason: "Restore default shared cache metering",
        reauth_token_id: "reauth_02",
      }).success,
    ).toBe(true);

    expect(
      BatchCompensationRequestSchema.safeParse({
        region_code: "Global-Region",
        incident_id: "inc_001",
        idempotency_key: "idem_comp_20261126_01",
        per_account_mc: 5000,
        target_account_scope_hashes: [SAMPLE_SHA256],
        reason: "Compensate affected listeners during primary outage",
        reauth_token_id: "reauth_03",
      }).success,
    ).toBe(true);

    expect(
      PublicCacheDenylistAddRequestSchema.safeParse({
        region_code: "CN-Region",
        content_sha256: SAMPLE_SHA256,
        reason_code: "COMPLIANCE_TAKEDOWN",
        reason: "Verified user takedown request #42",
        reauth_token_id: "reauth_04",
      }).success,
    ).toBe(true);

    expect(
      RecommendedFeedCurateRequestSchema.safeParse({
        region_code: "Global-Region",
        post_id: "feed_post_01",
        title: "Espresso Grinder Calibration Notes",
        source_domain: "www.reddit.com",
        target_lang: "en-US",
        estimated_duration_sec: 240,
        publish: true,
        trigger_audio_warmup: true,
        reason: "Editorial curation refresh",
        reauth_token_id: "reauth_05",
      }).success,
    ).toBe(true);

    expect(
      AdminComputeCostReportSchema.safeParse({
        region_code: "Global-Region",
        window_hours: 24,
        financial_fields_visible: true,
        llm_input_tokens_total: 120_000,
        llm_output_tokens_total: 35_000,
        tts_primary_chars_total: 80_000,
        tts_hedged_extra_chars_total: 4_500,
        tts_hedged_extra_cost: {
          amount_micros: 1_350_000,
          currency: "USD",
          extra_chars: 4_500,
        },
      }).success,
    ).toBe(true);
  });

  it("validates Testbench runner schemas, staging override lock, 3-tier budgets, and JWS attestation", () => {
    expect(CallerSourceSchema.safeParse("workbench_tts_audition").success).toBe(true);
    expect(EvidenceModeSchema.safeParse("DEVICE").success).toBe(true);

    const stagingWithOverride = {
      run_kind: "inspect" as const,
      env_mode: "staging" as const,
      region_code: "CN-Region" as const,
      evidence_mode: "REPLAY" as const,
      fixture_id: "fix_001",
      stop_at_step: "moderation" as const,
      budget_limits: {
        run_max_micros: 1_000_000,
        suite_max_micros: 50_000_000,
        day_max_micros: 100_000_000,
        currency: "USD" as const,
      },
      config_override_ref: "local-draft-v1",
    };
    expect(TestbenchRunRequestSchema.safeParse(stagingWithOverride).success).toBe(false);

    const localWithOverride = {
      ...stagingWithOverride,
      env_mode: "local" as const,
    };
    expect(TestbenchRunRequestSchema.safeParse(localWithOverride).success).toBe(true);

    const invertedBudget = {
      ...localWithOverride,
      budget_limits: {
        run_max_micros: 60_000_000,
        suite_max_micros: 50_000_000,
        day_max_micros: 100_000_000,
        currency: "USD" as const,
      },
    };
    expect(TestbenchRunRequestSchema.safeParse(invertedBudget).success).toBe(false);

    expect(
      GateAttestationPayloadSchema.safeParse({
        attestation_version: "1",
        issuer: "testbench-runner-staging",
        git_sha: "0123456789abcdef0123456789abcdef01234567",
        config_version: "2026.11.26-rc1",
        region_code: "CN-Region",
        suite_name: "release",
        evidence_mode: "LIVE",
        report_sha256: SAMPLE_SHA256,
        must_fail_caught_count: 12,
        must_fail_total_count: 12,
        all_required_gates_passed: true,
        issued_at_epoch_ms: 1_764_100_000_000,
        expires_at_epoch_ms: 1_764_186_400_000,
      }).success,
    ).toBe(true);
  });
});

function assertPrefixGroup(
  routes: readonly { readonly path: string }[],
  prefixes: readonly string[],
) {
  for (const route of routes) {
    expect(prefixes.some((prefix) => route.path.startsWith(prefix))).toBe(true);
  }
}

describe("@pcr/contracts codegen synchronization", () => {
  it("enforces unique route IDs and valid path prefixes across manifests", () => {
    const seenIds = new Set<string>();
    const seenMethodPaths = new Set<string>();
    for (const route of ALL_CONTRACT_ROUTES) {
      expect(seenIds.has(route.id)).toBe(false);
      seenIds.add(route.id);
      const mp = `${route.method} ${route.path}`;
      expect(seenMethodPaths.has(mp)).toBe(false);
      seenMethodPaths.add(mp);
    }

    expect(CLIENT_API_ROUTES.length).toBe(25);
    assertPrefixGroup(CLIENT_API_ROUTES, ["/v3/"]);
    assertPrefixGroup(WEBHOOK_API_ROUTES, ["/v3/webhooks/"]);
    expect(ADMIN_API_ROUTES.length).toBe(28);
    assertPrefixGroup(ADMIN_API_ROUTES, ["/v3/admin/"]);
    expect(PROBE_ROUTES.map((r) => r.path)).toEqual(["/healthz", "/readyz"]);
    assertPrefixGroup(TESTBENCH_API_ROUTES, ["/api/", "/local/"]);
  });

  it("enforces PRD v1.4 feedback length/task caps, strict diagnostics whitelist, and quota percentage bounds", () => {
    expect(
      ClientFeedbackSubmitRequestSchema.safeParse({
        content: "Audio playback works well.",
        app_version: "2.6.0",
        os_version: "iOS 18.2",
        recent_task_ids: ["t1", "t2", "t3", "t4", "t5"],
      }).success,
    ).toBe(true);
    expect(
      ClientFeedbackSubmitRequestSchema.safeParse({
        content: "x".repeat(501),
        app_version: "2.6.0",
        os_version: "iOS 18.2",
        recent_task_ids: [],
      }).success,
    ).toBe(false);
    expect(
      ClientFeedbackSubmitRequestSchema.safeParse({
        content: "Too many tasks",
        app_version: "2.6.0",
        os_version: "iOS 18.2",
        recent_task_ids: ["t1", "t2", "t3", "t4", "t5", "t6"],
      }).success,
    ).toBe(false);
    expect(
      AdminFeedbackUpdateRequestSchema.safeParse({
        status: "IN_PROGRESS",
        internal_note: "Investigating",
        reason: "Assigned to support queue",
      }).success,
    ).toBe(true);
    expect(
      ClientDiagnosticsBatchRequestSchema.safeParse({
        events: [
          {
            event_id: "evt_1",
            kind: "INTEGRITY_RESULT",
            occurred_at_epoch_ms: 1_764_100_000_000,
            result_code: "OK",
            ephemeral_task_id: "tsk_1",
            unit_seq: 1,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      ClientDiagnosticsBatchRequestSchema.safeParse({
        events: [
          {
            event_id: "evt_bad",
            kind: "CAPTURE_RESULT",
            occurred_at_epoch_ms: 1_764_100_000_000,
            result_code: "OK",
            url: "https://leaked.example.com/post/1",
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      ClientAccountSummarySchema.safeParse({
        account_id: "usr_1",
        support_code: "SUP-1234-ABC",
        display_name: "u***",
        home_region: "Global-Region",
        tier: "FREE",
        remaining_mc: 1000,
        granted_mc: 2000,
        remaining_quota_pct: 101,
        quota_reset_at_epoch_ms: 1_764_547_200_000,
      }).success,
    ).toBe(false);
  });

  it("keeps generated OpenAPI 3.1 spec and Swift contracts 100% in sync with live codegen", () => {
    const generated = generateAllContractArtifacts();

    expect(fs.existsSync(OPENAPI_PATH)).toBe(true);
    expect(fs.existsSync(SWIFT_PATH)).toBe(true);
    expect(fs.existsSync(SWIFT_ROUTES_PATH)).toBe(true);

    const diskOpenApi = fs.readFileSync(OPENAPI_PATH, "utf8");
    const diskSwift = fs.readFileSync(SWIFT_PATH, "utf8");
    const diskSwiftRoutes = fs.readFileSync(SWIFT_ROUTES_PATH, "utf8");

    expect(diskOpenApi).toBe(generated.openApiJson);
    expect(diskSwift).toBe(generated.swiftSource);
    expect(diskSwiftRoutes).toBe(generated.swiftRoutesSource);
    for (const [relPath, content] of generated.jsonSchemas) {
      expect(fs.readFileSync(path.resolve(REPO_ROOT, relPath), "utf8"), relPath).toBe(content);
    }

    const parsedOpenApi = JSON.parse(diskOpenApi) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
      components: { schemas: Record<string, unknown> };
    };
    expect(parsedOpenApi.openapi).toBe("3.1.0");
    expect(Object.keys(parsedOpenApi.paths)).toContain("/v3/streams/orchestrate");
    expect(Object.keys(parsedOpenApi.paths)).toContain("/v3/streams/audio/{cacheKey}");
    expect(Object.keys(parsedOpenApi.paths)).not.toContain("/admin/v2/auth/passkey");
    expect(Object.keys(parsedOpenApi.paths)).not.toContain("/testbench/v1/runs");
    for (const route of ALL_CONTRACT_ROUTES) {
      const openApiPath = route.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
      const pathEntry = parsedOpenApi.paths[openApiPath];
      expect(pathEntry).toBeDefined();
      expect(pathEntry?.[route.method.toLowerCase()]).toBeDefined();
    }
    expect(/custom_prompt|free_prompt|system_prompt/i.test(diskOpenApi)).toBe(false);
    expect(/swiftlint:disable|@unchecked\s+Sendable/i.test(diskSwift)).toBe(false);
    expect(/swiftlint:disable|@unchecked\s+Sendable/i.test(diskSwiftRoutes)).toBe(false);
  });

  it("publishes a valid OpenAPI 3.1 document (path parameters declared, refs resolvable)", async () => {
    const result = await validate(OPENAPI_PATH);
    expect(result.valid ? "" : compileErrors(result)).toBe("");
  });

  it("marks every operation with the registry's HMAC requirement and declares each path parameter", () => {
    const document = JSON.parse(fs.readFileSync(OPENAPI_PATH, "utf8")) as {
      paths: Record<string, Record<string, OpenApiOperationView>>;
    };
    for (const route of ALL_CONTRACT_ROUTES) {
      const operation =
        document.paths[route.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}")]?.[
          route.method.toLowerCase()
        ];
      expect(operation?.["x-pcr-hmac-required"]).toBe(route.hmacRequired);
      const declared = (operation?.parameters ?? [])
        .filter((parameter) => parameter.in === "path")
        .map((parameter) => parameter.name)
        .sort();
      const expected = Array.from(route.path.matchAll(/:([A-Za-z0-9_]+)/g), (m) => m[1]).sort();
      expect(declared).toEqual(expected);
    }
  });

  it("declares the shared and route-specific error statuses with an ApiError body", () => {
    const document = JSON.parse(fs.readFileSync(OPENAPI_PATH, "utf8")) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    for (const route of ALL_CONTRACT_ROUTES) {
      const responses =
        document.paths[route.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}")]?.[
          route.method.toLowerCase()
        ]?.responses ?? {};
      const expected = ["200", "400", "401", "403", ...(route.errorStatuses ?? []).map(String)];
      expect(Object.keys(responses).sort()).toEqual(expected.sort());
    }
    const orchestrate = CLIENT_API_ROUTES.find((route) => route.id === "streams_orchestrate");
    expect(orchestrate?.errorStatuses).toEqual([402, 409]);
  });

  it("emits the iOS declared-error table and one Output conformance per operation", () => {
    const files = generateAllContractArtifacts().iosDeclaredErrorsSwift;
    const table = files.get("ios/ConvergedAPI/ConvergedDeclaredErrors.swift") ?? "";
    for (const id of IOS_GENERATED_OPERATION_IDS) {
      const route = ALL_CONTRACT_ROUTES.find((candidate) => candidate.id === id);
      const statuses = [400, 401, 403, ...(route?.errorStatuses ?? [])].sort((a, b) => a - b);
      expect(table).toContain(`"${id}": [${statuses.join(", ")}],`);
    }
    const conformances =
      [...files.values()].join("\n").match(/: ConvergedOperationOutput \{/g) ?? [];
    expect(conformances.length).toBe(IOS_GENERATED_OPERATION_IDS.length);
    for (const content of files.values()) {
      expect(content.split("\n").length).toBeLessThan(260);
    }
    const unknownStatus = JSON.stringify({
      paths: { "/x": { get: { operationId: "x", responses: { "200": {}, "418": {} } } } },
    });
    expect(() => generateIosDeclaredErrorsSwift(unknownStatus)).toThrow(/418/);
  });

  it("hands the iOS generator a subset it can decode leniently and completely", () => {
    const raw = fs.readFileSync(path.resolve(REPO_ROOT, "ios/ConvergedAPI/openapi.json"), "utf8");
    // swift-openapi-generator skips `{ type: "null" }` (dropping the property) and rejects unknown
    // keys when `additionalProperties: false`; the iOS copy must contain neither.
    expect(raw).not.toMatch(/"type": "null"/);
    expect(raw).not.toMatch(/"additionalProperties": false/);
    const document = JSON.parse(raw) as {
      paths: Record<string, Record<string, { operationId: string }>>;
    };
    const operationIds = Object.values(document.paths).flatMap((item) =>
      Object.values(item).map((operation) => operation.operationId),
    );
    expect(operationIds.sort()).toEqual([...IOS_GENERATED_OPERATION_IDS].sort());
  });

  it("keeps nullable component references nullable (anyOf with null, never allOf)", () => {
    const raw = fs.readFileSync(OPENAPI_PATH, "utf8");
    expect(raw).not.toMatch(/"allOf"/);
    const document = JSON.parse(raw) as {
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    expect(document.components.schemas.UtteranceReadyEvent?.properties?.text_sha256).toEqual({
      anyOf: [{ $ref: "#/components/schemas/Sha256Hex" }, { type: "null" }],
    });
  });

  it("writes only changed contract targets in watch/gen mode to preserve unchanged mtimes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_contracts_cli_"));
    try {
      const targetA: ArtifactTarget = {
        label: "a.json",
        absPath: path.join(tmpDir, "nested/a.json"),
        expectedContent: '{"v":1}\n',
      };
      const targetB: ArtifactTarget = {
        label: "b.swift",
        absPath: path.join(tmpDir, "b.swift"),
        expectedContent: "enum Route {}\n",
      };
      expect(checkTargets([targetA, targetB])).toBe(false);

      const firstRun = writeTargets([targetA, targetB]);
      expect(firstRun).toEqual({ writtenLabels: ["a.json", "b.swift"], unchangedCount: 0 });
      expect(checkTargets([targetA, targetB])).toBe(true);

      const pastDate = new Date(1_700_000_000_000);
      fs.utimesSync(targetA.absPath, pastDate, pastDate);
      fs.utimesSync(targetB.absPath, pastDate, pastDate);

      const secondRun = writeTargets([targetA, targetB]);
      expect(secondRun).toEqual({ writtenLabels: [], unchangedCount: 2 });
      expect(fs.statSync(targetA.absPath).mtimeMs).toBe(pastDate.getTime());

      const updatedB: ArtifactTarget = { ...targetB, expectedContent: "enum Route { case v3 }\n" };
      expect(checkTargets([targetA, updatedB])).toBe(false);
      const thirdRun = writeTargets([targetA, updatedB]);
      expect(thirdRun).toEqual({ writtenLabels: ["b.swift"], unchangedCount: 1 });
      expect(fs.statSync(targetA.absPath).mtimeMs).toBe(pastDate.getTime());
      expect(checkTargets([targetA, updatedB])).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

interface OpenApiOperationView {
  readonly "x-pcr-hmac-required"?: boolean;
  readonly parameters?: readonly { readonly in: string; readonly name: string }[];
}
