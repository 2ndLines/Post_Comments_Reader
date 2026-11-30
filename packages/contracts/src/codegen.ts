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
import {
  ALL_CONTRACT_ROUTES,
  AccountErasureResponseSchema,
  AccountMeResponseSchema,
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
import {
  type AnyZodSchema,
  type OpenApiSchemaObject,
  convertSchemaNode,
} from "./zod-to-openapi.ts";

export interface GeneratedContractArtifacts {
  readonly openApiJson: string;
  readonly swiftSource: string;
  readonly swiftRoutesSource: string;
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

function schemaRef(name: string): OpenApiSchemaObject {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonContent(schemaName: string): OpenApiSchemaObject {
  return { "application/json": { schema: schemaRef(schemaName) } };
}

function toOpenApiPath(routePath: string): string {
  return routePath.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function resolveResponseMediaType(route: ApiRouteSpec, schemaName: string): OpenApiSchemaObject {
  if (route.responseContentType === "text/event-stream") {
    return { "text/event-stream": { schema: schemaRef(schemaName) } };
  }
  if (route.responseContentType === "application/octet-stream") {
    return { "application/octet-stream": { schema: { type: "string", format: "binary" } } };
  }
  return jsonContent(schemaName);
}

function buildOperationForRoute(
  route: ApiRouteSpec,
  componentNames: ReadonlyMap<AnyZodSchema, string>,
): OpenApiSchemaObject {
  const resName = componentNames.get(route.responseSchema) ?? "GenericJsonPayload";
  const responses: Record<string, OpenApiSchemaObject> = {
    "200": {
      description: "Success",
      content: resolveResponseMediaType(route, resName),
    },
    "400": { description: "Invalid payload", content: jsonContent("ApiError") },
    "401": { description: "Unauthenticated", content: jsonContent("ApiError") },
    "403": { description: "Forbidden", content: jsonContent("ApiError") },
  };
  const operation: OpenApiSchemaObject = {
    operationId: route.id,
    summary: route.summary,
    responses,
  };
  if (route.requestSchema !== undefined) {
    const reqName = componentNames.get(route.requestSchema) ?? "GenericJsonPayload";
    operation.requestBody = {
      required: true,
      content: jsonContent(reqName),
    };
  }
  return operation;
}

function buildOpenApiPaths(
  componentNames: ReadonlyMap<AnyZodSchema, string>,
): Record<string, OpenApiSchemaObject> {
  const paths: Record<string, OpenApiSchemaObject> = {};
  for (const route of ALL_CONTRACT_ROUTES) {
    const openApiPath = toOpenApiPath(route.path);
    const methodKey = route.method.toLowerCase();
    const existing = paths[openApiPath] ?? {};
    existing[methodKey] = buildOperationForRoute(route, componentNames);
    paths[openApiPath] = existing;
  }
  return paths;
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
    paths: buildOpenApiPaths(componentNames),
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
    swiftRoutesSource: generateSwiftApiRoutesSource(),
  };
}
