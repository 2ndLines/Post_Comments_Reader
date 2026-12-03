import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  type RouteConfig,
  zodToOpenAPIRegistry,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import {
  AdminComputeCostReportSchema,
  AdminFeedbackItemSchema,
  AdminFeedbackListResponseSchema,
  AdminFeedbackUpdateRequestSchema,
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
  FeedbackStatusSchema,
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
import { generateIosDeclaredErrorsSwift } from "./ios-declared-errors.ts";
import { generateIosOpenApiDocument } from "./ios-openapi.ts";
import { generateContractJsonSchemas } from "./json-schema.ts";
import {
  AccountErasureResponseSchema,
  AccountMeResponseSchema,
  ALL_CONTRACT_ROUTES,
  type ApiRouteSpec,
  AppleIapWebhookRequestSchema,
  AppleIapWebhookResponseSchema,
  AppleSignInRequestSchema,
  ClientAccountSummarySchema,
  ClientAuthOutcomeSchema,
  ClientCanonicalPostSchema,
  ClientComplaintItemSchema,
  ClientComplaintSubmitRequestSchema,
  ClientComplaintsListResponseSchema,
  ClientConfigBundleResponseSchema,
  ClientDiagnosticEventItemSchema,
  ClientDiagnosticsBatchRequestSchema,
  ClientDiagnosticsBatchResponseSchema,
  ClientFeedbackSubmitRequestSchema,
  ClientFeedbackSubmitResponseSchema,
  ClientIosPrefsSchema,
  ClientLogoutResponseSchema,
  ClientSessionCredentialsSchema,
  ClientSubscriptionSyncRequestSchema,
  ClientSubscriptionSyncResponseSchema,
  ClientUpgradePolicySchema,
  ComplianceComplaintCategorySchema,
  ComplianceComplaintStatusSchema,
  DataExportRecordSchema,
  DataExportStatusSchema,
  DebugPasswordLoginRequestSchema,
  DiagnosticEventKindSchema,
  FeedMediaKindSchema,
  FeedPostCardSchema,
  FeedPostsListResponseSchema,
  GenericJsonPayloadSchema,
  ProbeResponseSchema,
  QuotaReferenceRateItemSchema,
  type RouteErrorStatus,
  SendEmailCodeRequestSchema,
  SendEmailCodeResponseSchema,
  StorefrontCountryCodeSchema,
  UpdateAccountPreferencesRequestSchema,
  UpdateAccountPreferencesResponseSchema,
  VerifyEmailCodeRequestSchema,
} from "./routes.ts";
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
  SessionOpenedEventSchema,
  StreamCompleteEventSchema,
  StreamErrorEventSchema,
  StreamEventUnionSchema,
  UtteranceReadyEventSchema,
  VideoChapterDescriptorSchema,
  WindowPausedEventSchema,
} from "./streams.ts";
import { generateSwiftApiRoutesSource, generateSwiftContractsSource } from "./swift-emitter.ts";
import {
  GateAttestationPayloadSchema,
  PipelineStepNameSchema,
  SignedGateAttestationSchema,
  TestbenchBudgetLimitsSchema,
  TestbenchEnvModeSchema,
  TestbenchRunKindSchema,
  TestbenchRunReportSchema,
  TestbenchRunRequestBaseSchema,
  TestbenchStepTraceSchema,
  TestbenchSuiteNameSchema,
} from "./testbench.ts";
import type { AnyZodSchema } from "./zod-introspection.ts";

export interface GeneratedContractArtifacts {
  readonly openApiJson: string;
  readonly swiftSource: string;
  readonly swiftRoutesSource: string;
  /** `contracts/*.schema.json` files keyed by repository-relative path (D-J). */
  readonly jsonSchemas: ReadonlyMap<string, string>;
  /** OpenAPI subset consumed by the iOS client generator (D-I). */
  readonly iosOpenApiJson: string;
  /** Declared error statuses and `Output` conformances for the iOS generated client (D-I). */
  readonly iosDeclaredErrorsSwift: ReadonlyMap<string, string>;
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
  ["SessionOpenedEvent", SessionOpenedEventSchema],
  ["SessionMetaEvent", SessionMetaEventSchema],
  ["ChapterOpenEvent", ChapterOpenEventSchema],
  ["UtteranceReadyEvent", UtteranceReadyEventSchema],
  ["WindowPausedEvent", WindowPausedEventSchema],
  ["MeteringStage", MeteringStageSchema],
  ["MeteringCheckpointEvent", MeteringCheckpointEventSchema],
  ["HandoverUnit", HandoverUnitSchema],
  ["QuotaExhaustedHandoverEvent", QuotaExhaustedHandoverEventSchema],
  ["StreamCompleteEvent", StreamCompleteEventSchema],
  ["StreamErrorEvent", StreamErrorEventSchema],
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
  // The refined schema, not its base: zod 4 refinements are clones, and fields reference the refined one.
  ["TestbenchBudgetLimits", TestbenchBudgetLimitsSchema],
  ["TestbenchRunRequest", TestbenchRunRequestBaseSchema],
  ["TestbenchStepTrace", TestbenchStepTraceSchema],
  ["TestbenchRunReport", TestbenchRunReportSchema],
  ["GateAttestationPayload", GateAttestationPayloadSchema],
  ["SignedGateAttestation", SignedGateAttestationSchema],
  ["GenericJsonPayload", GenericJsonPayloadSchema],
  ["ProbeResponse", ProbeResponseSchema],
  ["SendEmailCodeRequest", SendEmailCodeRequestSchema],
  ["SendEmailCodeResponse", SendEmailCodeResponseSchema],
  ["VerifyEmailCodeRequest", VerifyEmailCodeRequestSchema],
  ["AppleSignInRequest", AppleSignInRequestSchema],
  ["DebugPasswordLoginRequest", DebugPasswordLoginRequestSchema],
  ["ClientAccountSummary", ClientAccountSummarySchema],
  ["ClientSessionCredentials", ClientSessionCredentialsSchema],
  ["ClientAuthOutcome", ClientAuthOutcomeSchema],
  ["ClientLogoutResponse", ClientLogoutResponseSchema],
  ["ClientIosPrefs", ClientIosPrefsSchema],
  ["AccountMeResponse", AccountMeResponseSchema],
  ["UpdateAccountPreferencesRequest", UpdateAccountPreferencesRequestSchema],
  ["UpdateAccountPreferencesResponse", UpdateAccountPreferencesResponseSchema],
  ["AccountErasureResponse", AccountErasureResponseSchema],
  ["FeedMediaKind", FeedMediaKindSchema],
  ["FeedPostCard", FeedPostCardSchema],
  ["FeedPostsListResponse", FeedPostsListResponseSchema],
  ["ClientCanonicalPost", ClientCanonicalPostSchema],
  ["AppleIapWebhookRequest", AppleIapWebhookRequestSchema],
  ["AppleIapWebhookResponse", AppleIapWebhookResponseSchema],
  ["StorefrontCountryCode", StorefrontCountryCodeSchema],
  ["QuotaReferenceRateItem", QuotaReferenceRateItemSchema],
  ["ClientSubscriptionSyncRequest", ClientSubscriptionSyncRequestSchema],
  ["ClientSubscriptionSyncResponse", ClientSubscriptionSyncResponseSchema],
  ["ClientFeedbackSubmitRequest", ClientFeedbackSubmitRequestSchema],
  ["ClientFeedbackSubmitResponse", ClientFeedbackSubmitResponseSchema],
  ["FeedbackStatus", FeedbackStatusSchema],
  ["AdminFeedbackItem", AdminFeedbackItemSchema],
  ["AdminFeedbackListResponse", AdminFeedbackListResponseSchema],
  ["AdminFeedbackUpdateRequest", AdminFeedbackUpdateRequestSchema],
  ["ComplianceComplaintCategory", ComplianceComplaintCategorySchema],
  ["ComplianceComplaintStatus", ComplianceComplaintStatusSchema],
  ["ClientComplaintSubmitRequest", ClientComplaintSubmitRequestSchema],
  ["ClientComplaintItem", ClientComplaintItemSchema],
  ["ClientComplaintsListResponse", ClientComplaintsListResponseSchema],
  ["DataExportStatus", DataExportStatusSchema],
  ["DataExportRecord", DataExportRecordSchema],
  ["ClientUpgradePolicy", ClientUpgradePolicySchema],
  ["ClientConfigBundleResponse", ClientConfigBundleResponseSchema],
  ["DiagnosticEventKind", DiagnosticEventKindSchema],
  ["ClientDiagnosticEventItem", ClientDiagnosticEventItemSchema],
  ["ClientDiagnosticsBatchRequest", ClientDiagnosticsBatchRequestSchema],
  ["ClientDiagnosticsBatchResponse", ClientDiagnosticsBatchResponseSchema],
];

const OPENAPI_DOCUMENT_INFO = {
  title: "Post&Comments Reader Converged Full-Stack Contracts",
  version: "3.0.0",
  description:
    "Generated deterministically from @pcr/contracts Zod schemas. Prohibits free-text prompts in client contracts and enforces physical unit suffixes.",
} as const;

const ROUTE_ERROR_RESPONSES = {
  "400": "Invalid payload",
  "401": "Unauthenticated",
  "403": "Forbidden",
} as const;

function toOpenApiPath(routePath: string): string {
  return routePath.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function pathParameterNames(routePath: string): readonly string[] {
  return Array.from(routePath.matchAll(/:([A-Za-z0-9_]+)/g), (match) => match[1] ?? "");
}

function buildPathParamsSchema(routePath: string): z.ZodObject | undefined {
  const names = pathParameterNames(routePath);
  if (names.length === 0) {
    return undefined;
  }
  return z.object(Object.fromEntries(names.map((name) => [name, z.string().min(1)])));
}

function buildSuccessContent(route: ApiRouteSpec): RouteConfig["responses"][string] {
  if (route.responseContentType === "application/octet-stream") {
    return {
      description: "Success",
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    };
  }
  const mediaType = route.responseContentType ?? "application/json";
  return { description: "Success", content: { [mediaType]: { schema: route.responseSchema } } };
}

const ROUTE_SPECIFIC_ERROR_DESCRIPTIONS: Readonly<Record<RouteErrorStatus, string>> = {
  402: "Quota exhausted",
  404: "Not found",
  409: "Conflict",
  429: "Too many requests",
};

function buildErrorResponses(route: ApiRouteSpec): RouteConfig["responses"] {
  const entries: [string, string][] = [
    ...Object.entries(ROUTE_ERROR_RESPONSES),
    ...(route.errorStatuses ?? []).map((status): [string, string] => [
      String(status),
      ROUTE_SPECIFIC_ERROR_DESCRIPTIONS[status],
    ]),
  ];
  return Object.fromEntries(
    entries.map(([status, description]) => [
      status,
      { description, content: { "application/json": { schema: ApiErrorSchema } } },
    ]),
  );
}

/**
 * Converts a registry route into the library's route config. `@hono/zod-openapi` (D-H) takes the
 * same shape, so the published document and the served routes can share this one mapping.
 */
export function toRouteConfig(route: ApiRouteSpec): RouteConfig {
  const params = buildPathParamsSchema(route.path);
  const request: NonNullable<RouteConfig["request"]> = {};
  if (params !== undefined) {
    request.params = params;
  }
  if (route.requestSchema !== undefined) {
    request.body = {
      required: true,
      content: { "application/json": { schema: route.requestSchema } },
    };
  }
  return {
    method: routeMethodKey(route.method),
    path: toOpenApiPath(route.path),
    operationId: route.id,
    summary: route.summary,
    "x-pcr-hmac-required": route.hmacRequired,
    ...(Object.keys(request).length > 0 ? { request } : {}),
    responses: { "200": buildSuccessContent(route), ...buildErrorResponses(route) },
  };
}

function routeMethodKey(method: ApiRouteSpec["method"]): RouteConfig["method"] {
  const keys = { GET: "get", POST: "post", PUT: "put", PATCH: "patch", DELETE: "delete" } as const;
  return keys[method];
}

/**
 * Tags each component schema with its name in the library's own metadata registry. This keeps the
 * schema instances the routes reference (no `.openapi()` clone, no prototype patching via
 * `extendZodWithOpenApi`, no ids in zod's global registry). The library marks this registry
 * "use with caution", so the dependency is pinned to ~9.1 and `contracts:check` catches drift.
 */
function tagComponentSchemas(): void {
  for (const [name, schema] of COMPONENT_SCHEMA_ENTRIES) {
    zodToOpenAPIRegistry.add(schema, { _internal: { refId: name } });
  }
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

function isJsonObject(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeIncludesNull(schema: JsonValue): boolean {
  return isJsonObject(schema) && Array.isArray(schema.type) && schema.type.includes("null");
}

/**
 * The library renders a nullable `$ref` as `allOf: [$ref, { type: [T, "null"] }]`, which rejects
 * `null` (the `$ref` branch cannot match it). Rewrite that exact shape to the correct
 * `anyOf: [$ref, { type: "null" }]`; any other `allOf` carrying `null` fails generation loudly.
 */
function fixNullableRefs(node: JsonValue): JsonValue {
  if (Array.isArray(node)) {
    return node.map(fixNullableRefs);
  }
  if (!isJsonObject(node)) {
    return node;
  }
  const allOf = node.allOf;
  if (Array.isArray(allOf) && allOf.some(typeIncludesNull)) {
    const [ref, nullable, ...rest] = allOf;
    const isExactShape =
      rest.length === 0 &&
      ref !== undefined &&
      isJsonObject(ref) &&
      typeof ref.$ref === "string" &&
      nullable !== undefined &&
      isJsonObject(nullable) &&
      Object.keys(nullable).length === 1;
    if (!isExactShape) {
      throw new Error(
        `Unsupported nullable allOf shape in OpenAPI output: ${JSON.stringify(node)}`,
      );
    }
    return { anyOf: [ref, { type: "null" }] };
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, fixNullableRefs(value)]),
  );
}

export function generateOpenApiDocument(): Record<string, unknown> {
  tagComponentSchemas();
  const registry = new OpenAPIRegistry();
  for (const route of ALL_CONTRACT_ROUTES) {
    registry.registerPath(toRouteConfig(route));
  }
  const definitions = [
    ...COMPONENT_SCHEMA_ENTRIES.map(([, schema]) => ({ type: "schema" as const, schema })),
    ...registry.definitions,
  ];
  const generated = new OpenApiGeneratorV31(definitions).generateDocument({
    openapi: "3.1.0",
    info: OPENAPI_DOCUMENT_INFO,
  });
  const document = {
    openapi: generated.openapi,
    info: generated.info,
    paths: generated.paths,
    components: { schemas: generated.components?.schemas ?? {} },
  };
  return fixNullableRefs(JSON.parse(JSON.stringify(document)) as JsonValue) as Record<
    string,
    unknown
  >;
}

export function generateAllContractArtifacts(): GeneratedContractArtifacts {
  const openApiDoc = generateOpenApiDocument();
  const iosOpenApiJson = generateIosOpenApiDocument(openApiDoc);
  return {
    openApiJson: `${JSON.stringify(openApiDoc, null, 2)}\n`,
    swiftSource: generateSwiftContractsSource(),
    swiftRoutesSource: generateSwiftApiRoutesSource(),
    jsonSchemas: generateContractJsonSchemas(),
    iosOpenApiJson,
    iosDeclaredErrorsSwift: generateIosDeclaredErrorsSwift(iosOpenApiJson),
  };
}
