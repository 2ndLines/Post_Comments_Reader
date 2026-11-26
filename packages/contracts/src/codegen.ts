import {
  AdminComputeCostReportSchema,
  AdminIncidentSchema,
  AdminPasskeyAuthRequestSchema,
  AdminPasskeyReauthRequestSchema,
  AdminPasskeyReauthResponseSchema,
  AdminRoleSchema,
  AdminRoleSwitchRequestSchema,
  AdminRoleSwitchResponseSchema,
  AdminSessionProfileSchema,
  BatchCompensationRequestSchema,
  BatchCompensationResponseSchema,
  ConfigCanaryPublishRequestSchema,
  ConfigReleaseStateSchema,
  ConfigRollbackRequestSchema,
  IncidentSeveritySchema,
  IncidentStatusSchema,
  PasskeyAssertionSchema,
  PublicCacheDenylistAddRequestSchema,
  PublicCacheDenylistEntrySchema,
  PublicCacheDenylistReasonSchema,
  QuotaLedgerEntrySchema,
  QuotaLedgerQueryResponseSchema,
  QuotaLedgerStageSchema,
  RecommendedFeedCurateRequestSchema,
  RecommendedFeedItemSchema,
  RuntimeEmergencyFlagKeySchema,
  RuntimeFlagStateSchema,
  SetRuntimeFlagRequestSchema,
  SupportAccountSummarySchema,
  SupportCodeLookupBaseSchema,
  TtsHedgedExtraCostSchema,
} from "./admin.ts";
import {
  ApiErrorSchema,
  CacheDomainSchema,
  CallerSourceSchema,
  CurrencyCodeSchema,
  DensityTierSchema,
  EarconCueSchema,
  EmotionTagSchema,
  ErrorCodeSchema,
  EvidenceModeSchema,
  MediaOnlyTypeSchema,
  PerPostOverrideSchema,
  PlaybackStyleSchema,
  RegionCodeSchema,
  Sha256HexSchema,
  TargetLanguageCodeSchema,
  TierCodeSchema,
  UnitKindSchema,
  UtteranceKindSchema,
  VideoChapterModeSchema,
} from "./common.ts";
import {
  AudioDescriptorSchema,
  CanonicalUnitSchema,
  ChapterOpenEventSchema,
  DirectorPrefsSchema,
  HandoverUnitSchema,
  LanguagePrefsSchema,
  MeteringCheckpointEventSchema,
  MeteringStageSchema,
  OnboardingSampleItemSchema,
  OnboardingSamplesResponseSchema,
  OrchestrateStreamRequestSchema,
  OverrideRejectedReasonSchema,
  QuotaExhaustedHandoverEventSchema,
  ResumeCursorSchema,
  SessionMetaEventSchema,
  StreamEventUnionSchema,
  UtteranceReadyEventSchema,
  VideoChapterDescriptorSchema,
  WindowPausedEventSchema,
} from "./streams.ts";
import { generateSwiftContractsSource } from "./swift-emitter.ts";
import {
  GateAttestationPayloadSchema,
  PipelineStepNameSchema,
  SignedGateAttestationSchema,
  TestbenchBudgetLimitsBaseSchema,
  TestbenchEnvModeSchema,
  TestbenchRunKindSchema,
  TestbenchRunReportSchema,
  TestbenchRunRequestBaseSchema,
  TestbenchStepTraceSchema,
  TestbenchSuiteNameSchema,
} from "./testbench.ts";
import {
  type AnyZodSchema,
  type OpenApiSchemaObject,
  convertSchemaNode,
} from "./zod-to-openapi.ts";

export interface GeneratedContractArtifacts {
  readonly openApiJson: string;
  readonly swiftSource: string;
}

const COMPONENT_SCHEMA_ENTRIES: readonly (readonly [string, AnyZodSchema])[] = [
  ["RegionCode", RegionCodeSchema],
  ["TierCode", TierCodeSchema],
  ["CacheDomain", CacheDomainSchema],
  ["EmotionTag", EmotionTagSchema],
  ["DensityTier", DensityTierSchema],
  ["PlaybackStyle", PlaybackStyleSchema],
  ["CallerSource", CallerSourceSchema],
  ["ErrorCode", ErrorCodeSchema],
  ["EvidenceMode", EvidenceModeSchema],
  ["CurrencyCode", CurrencyCodeSchema],
  ["TargetLanguageCode", TargetLanguageCodeSchema],
  ["PerPostOverride", PerPostOverrideSchema],
  ["UnitKind", UnitKindSchema],
  ["MediaOnlyType", MediaOnlyTypeSchema],
  ["VideoChapterMode", VideoChapterModeSchema],
  ["UtteranceKind", UtteranceKindSchema],
  ["EarconCue", EarconCueSchema],
  ["Sha256Hex", Sha256HexSchema],
  ["ApiError", ApiErrorSchema],
  ["VideoChapterDescriptor", VideoChapterDescriptorSchema],
  ["CanonicalUnit", CanonicalUnitSchema],
  ["LanguagePrefs", LanguagePrefsSchema],
  ["DirectorPrefs", DirectorPrefsSchema],
  ["ResumeCursor", ResumeCursorSchema],
  ["OrchestrateStreamRequest", OrchestrateStreamRequestSchema],
  ["AudioDescriptor", AudioDescriptorSchema],
  ["OverrideRejectedReason", OverrideRejectedReasonSchema],
  ["SessionMetaEvent", SessionMetaEventSchema],
  ["ChapterOpenEvent", ChapterOpenEventSchema],
  ["UtteranceReadyEvent", UtteranceReadyEventSchema],
  ["WindowPausedEvent", WindowPausedEventSchema],
  ["MeteringStage", MeteringStageSchema],
  ["MeteringCheckpointEvent", MeteringCheckpointEventSchema],
  ["HandoverUnit", HandoverUnitSchema],
  ["QuotaExhaustedHandoverEvent", QuotaExhaustedHandoverEventSchema],
  ["StreamEvent", StreamEventUnionSchema],
  ["OnboardingSampleItem", OnboardingSampleItemSchema],
  ["OnboardingSamplesResponse", OnboardingSamplesResponseSchema],
  ["AdminRole", AdminRoleSchema],
  ["PasskeyAssertion", PasskeyAssertionSchema],
  ["AdminPasskeyAuthRequest", AdminPasskeyAuthRequestSchema],
  ["AdminPasskeyReauthRequest", AdminPasskeyReauthRequestSchema],
  ["AdminPasskeyReauthResponse", AdminPasskeyReauthResponseSchema],
  ["AdminSessionProfile", AdminSessionProfileSchema],
  ["AdminRoleSwitchRequest", AdminRoleSwitchRequestSchema],
  ["AdminRoleSwitchResponse", AdminRoleSwitchResponseSchema],
  ["SupportCodeLookupRequest", SupportCodeLookupBaseSchema],
  ["SupportAccountSummary", SupportAccountSummarySchema],
  ["QuotaLedgerStage", QuotaLedgerStageSchema],
  ["QuotaLedgerEntry", QuotaLedgerEntrySchema],
  ["QuotaLedgerQueryResponse", QuotaLedgerQueryResponseSchema],
  ["ConfigCanaryPublishRequest", ConfigCanaryPublishRequestSchema],
  ["ConfigRollbackRequest", ConfigRollbackRequestSchema],
  ["ConfigReleaseState", ConfigReleaseStateSchema],
  ["RuntimeEmergencyFlagKey", RuntimeEmergencyFlagKeySchema],
  ["SetRuntimeFlagRequest", SetRuntimeFlagRequestSchema],
  ["RuntimeFlagState", RuntimeFlagStateSchema],
  ["IncidentSeverity", IncidentSeveritySchema],
  ["IncidentStatus", IncidentStatusSchema],
  ["AdminIncident", AdminIncidentSchema],
  ["BatchCompensationRequest", BatchCompensationRequestSchema],
  ["BatchCompensationResponse", BatchCompensationResponseSchema],
  ["PublicCacheDenylistReason", PublicCacheDenylistReasonSchema],
  ["PublicCacheDenylistAddRequest", PublicCacheDenylistAddRequestSchema],
  ["PublicCacheDenylistEntry", PublicCacheDenylistEntrySchema],
  ["RecommendedFeedItem", RecommendedFeedItemSchema],
  ["RecommendedFeedCurateRequest", RecommendedFeedCurateRequestSchema],
  ["TtsHedgedExtraCost", TtsHedgedExtraCostSchema],
  ["AdminComputeCostReport", AdminComputeCostReportSchema],
  ["TestbenchEnvMode", TestbenchEnvModeSchema],
  ["TestbenchRunKind", TestbenchRunKindSchema],
  ["PipelineStepName", PipelineStepNameSchema],
  ["TestbenchSuiteName", TestbenchSuiteNameSchema],
  ["TestbenchBudgetLimits", TestbenchBudgetLimitsBaseSchema],
  ["TestbenchRunRequest", TestbenchRunRequestBaseSchema],
  ["TestbenchStepTrace", TestbenchStepTraceSchema],
  ["TestbenchRunReport", TestbenchRunReportSchema],
  ["GateAttestationPayload", GateAttestationPayloadSchema],
  ["SignedGateAttestation", SignedGateAttestationSchema],
];

function schemaRef(name: string): OpenApiSchemaObject {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonContent(schemaName: string): OpenApiSchemaObject {
  return { "application/json": { schema: schemaRef(schemaName) } };
}

function buildPostEndpoint(
  summary: string,
  reqSchema: string,
  resSchema: string,
): OpenApiSchemaObject {
  return {
    post: {
      summary,
      requestBody: { required: true, content: jsonContent(reqSchema) },
      responses: {
        "200": { description: "Success", content: jsonContent(resSchema) },
        "400": { description: "Invalid payload", content: jsonContent("ApiError") },
        "403": { description: "Forbidden", content: jsonContent("ApiError") },
      },
    },
  };
}

function buildOpenApiPaths(): Record<string, OpenApiSchemaObject> {
  return {
    "/v3/onboarding/samples": {
      get: {
        summary: "Fetch static public onboarding sample posts",
        responses: {
          "200": {
            description: "Static sample manifests",
            content: jsonContent("OnboardingSamplesResponse"),
          },
        },
      },
    },
    "/v3/streams/orchestrate": {
      post: {
        summary: "Initiate or resume versioned sliding-window SSE audio orchestration",
        requestBody: { required: true, content: jsonContent("OrchestrateStreamRequest") },
        responses: {
          "200": {
            description: "Converged SSE event stream",
            content: { "text/event-stream": { schema: schemaRef("StreamEvent") } },
          },
          "402": { description: "Quota exhausted", content: jsonContent("ApiError") },
          "403": { description: "Tier or region forbidden", content: jsonContent("ApiError") },
          "409": {
            description: "Controller epoch or demand revision conflict",
            content: jsonContent("ApiError"),
          },
          "429": {
            description: "Daily fair-use policy exceeded",
            content: jsonContent("ApiError"),
          },
        },
      },
    },
    "/admin/v2/auth/passkey": buildPostEndpoint(
      "Authenticate admin session via Passkey",
      "AdminPasskeyAuthRequest",
      "AdminSessionProfile",
    ),
    "/admin/v2/auth/reauth": buildPostEndpoint(
      "Verify hardware Passkey re-authentication window",
      "AdminPasskeyReauthRequest",
      "AdminPasskeyReauthResponse",
    ),
    "/admin/v2/auth/role-switch": buildPostEndpoint(
      "Switch active single-operator multi-role session",
      "AdminRoleSwitchRequest",
      "AdminRoleSwitchResponse",
    ),
    "/admin/v2/support/lookup": buildPostEndpoint(
      "Exact support-code or masked-account lookup",
      "SupportCodeLookupRequest",
      "SupportAccountSummary",
    ),
    "/admin/v2/quota/ledger": {
      get: {
        summary: "Query unified millicredit quota ledger including cache_hit debits",
        responses: {
          "200": { description: "Quota ledger", content: jsonContent("QuotaLedgerQueryResponse") },
          "403": { description: "Forbidden", content: jsonContent("ApiError") },
        },
      },
    },
    "/admin/v2/config/canary": buildPostEndpoint(
      "Publish Ed25519-signed config bundle with JWS gate attestation",
      "ConfigCanaryPublishRequest",
      "ConfigReleaseState",
    ),
    "/admin/v2/config/rollback": buildPostEndpoint(
      "Atomically roll back active regional config bundle",
      "ConfigRollbackRequest",
      "ConfigReleaseState",
    ),
    "/admin/v2/flags": buildPostEndpoint(
      "Toggle time-bounded runtime emergency flag",
      "SetRuntimeFlagRequest",
      "RuntimeFlagState",
    ),
    "/admin/v2/incidents/compensations": buildPostEndpoint(
      "Issue incident-linked batch millicredit compensation",
      "BatchCompensationRequest",
      "BatchCompensationResponse",
    ),
    "/admin/v2/cache/denylist": buildPostEndpoint(
      "Add content digest to regional public cache denylist",
      "PublicCacheDenylistAddRequest",
      "PublicCacheDenylistEntry",
    ),
    "/admin/v2/recommended-feed": buildPostEndpoint(
      "Curate public recommended feed entry and trigger audio warmup",
      "RecommendedFeedCurateRequest",
      "RecommendedFeedItem",
    ),
    "/admin/v2/costs/compute": {
      get: {
        summary: "Query regional compute costs including tts_hedged_extra_cost",
        responses: {
          "200": {
            description: "Compute cost report",
            content: jsonContent("AdminComputeCostReport"),
          },
          "403": { description: "Forbidden", content: jsonContent("ApiError") },
        },
      },
    },
    "/testbench/v1/runs": buildPostEndpoint(
      "Trigger local or staging testbench pipeline run",
      "TestbenchRunRequest",
      "TestbenchRunReport",
    ),
    "/testbench/v1/attestations": {
      get: {
        summary: "Retrieve signed JWS gate attestation for staging release suite",
        responses: {
          "200": {
            description: "Signed gate attestation",
            content: jsonContent("SignedGateAttestation"),
          },
          "403": { description: "Forbidden", content: jsonContent("ApiError") },
        },
      },
    },
  };
}

export function generateOpenApiDocument(): Record<string, unknown> {
  const componentNames = new Map<AnyZodSchema, string>();
  for (const [name, schema] of COMPONENT_SCHEMA_ENTRIES) {
    componentNames.set(schema, name);
  }
  const schemas: Record<string, OpenApiSchemaObject> = {};
  for (const [name, schema] of COMPONENT_SCHEMA_ENTRIES) {
    schemas[name] = convertSchemaNode(schema, { componentNames }, false);
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Post&Comments Reader Converged Full-Stack Contracts",
      version: "3.0.0",
      description:
        "Generated deterministically from @pcr/contracts Zod schemas. Prohibits free-text prompts in client contracts and enforces physical unit suffixes.",
    },
    paths: buildOpenApiPaths(),
    components: {
      schemas,
    },
  };
}

export function generateAllContractArtifacts(): GeneratedContractArtifacts {
  const openApiDoc = generateOpenApiDocument();
  return {
    openApiJson: `${JSON.stringify(openApiDoc, null, 2)}\n`,
    swiftSource: generateSwiftContractsSource(),
  };
}
