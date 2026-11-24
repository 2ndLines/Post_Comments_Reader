import path from "node:path";
import { z } from "zod";
import { type RegionCode, RegionCodeSchema } from "../../domain/contracts";
import type {
  EmailVerificationProviderId,
  RegionalVerificationProviderSnapshot,
  SmsVerificationProviderId,
  VerificationDeliveryRouterPort,
} from "../../ports";
import {
  type RegionalChannelSelection,
  RegionalVerificationDeliveryRouter,
  type ResendEmailAdapterConfig,
  type VerificationDeliveryRuntimeConfig,
  resolveVerificationDeliveryConfig,
} from "../cloud/verification-delivery";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";

export const EmailVerificationProviderSchema = z.enum([
  "dev_mock",
  "resend",
  "aws_ses",
  "http_webhook",
]);

export const SmsVerificationProviderSchema = z.enum([
  "dev_mock",
  "aliyun_sms",
  "tencent_sms",
  "twilio_sms",
  "http_webhook",
]);

const RegionalChannelPatchSchema = z
  .object({
    email_primary: EmailVerificationProviderSchema.optional(),
    email_fallback: EmailVerificationProviderSchema.nullable().optional(),
    sms_primary: SmsVerificationProviderSchema.optional(),
    sms_fallback: SmsVerificationProviderSchema.nullable().optional(),
  })
  .strict();

export const ResendCredentialsPatchSchema = z
  .object({
    api_key: z.string().trim().min(1).max(256).optional(),
    from_address: z.string().trim().min(3).max(160).optional(),
    reply_to: z.string().trim().max(160).nullable().optional(),
    api_url: z.string().trim().url().max(256).optional(),
  })
  .strict();

export const UpdateVerificationProvidersRequestSchema = z
  .object({
    allow_global_sms: z.boolean().optional(),
    request_timeout_ms: z.number().int().min(500).max(60_000).optional(),
    regions: z
      .object({
        "Global-Region": RegionalChannelPatchSchema.optional(),
        "CN-Region": RegionalChannelPatchSchema.optional(),
      })
      .strict()
      .optional(),
    resend: ResendCredentialsPatchSchema.optional(),
  })
  .strict();

export const TestVerificationSendRequestSchema = z
  .object({
    channel: z.enum(["email", "sms"]),
    region_code: RegionCodeSchema.default("Global-Region"),
    destination: z.string().trim().min(3).max(160),
    locale: z.string().trim().min(2).max(16).optional(),
    draft_resend: ResendCredentialsPatchSchema.optional(),
  })
  .strict();

export type UpdateVerificationProvidersInput = z.infer<
  typeof UpdateVerificationProvidersRequestSchema
>;
export type TestVerificationSendInput = z.infer<typeof TestVerificationSendRequestSchema>;

interface PersistedRegionChannelOverride {
  email_primary?: EmailVerificationProviderId;
  email_fallback?: EmailVerificationProviderId | null;
  sms_primary?: SmsVerificationProviderId;
  sms_fallback?: SmsVerificationProviderId | null;
}

interface PersistedResendOverride {
  api_key?: string;
  from_address?: string;
  reply_to?: string | null;
  api_url?: string;
}

interface PersistedVerificationFileShape {
  readonly version: 1;
  allow_global_sms: boolean | null;
  request_timeout_ms: number | null;
  readonly regions: Partial<Record<RegionCode, PersistedRegionChannelOverride>>;
  resend: PersistedResendOverride | null;
  updated_at_ms: number;
}

export interface RedactedVerificationCredentialsView {
  readonly resend: {
    readonly configured: boolean;
    readonly api_key_masked: string | null;
    readonly from_address: string | null;
    readonly reply_to: string | null;
    readonly api_url: string;
  };
  readonly aws_ses_configured: boolean;
  readonly aliyun_sms_configured: boolean;
  readonly tencent_sms_configured: boolean;
  readonly twilio_sms_configured: boolean;
  readonly http_webhook_email_configured: boolean;
  readonly http_webhook_sms_configured: boolean;
  readonly allow_global_sms: boolean;
  readonly request_timeout_ms: number;
  readonly updated_at_ms: number;
}

export interface VerificationProvidersOpsView {
  readonly providers: readonly RegionalVerificationProviderSnapshot[];
  readonly credentials: RedactedVerificationCredentialsView;
}

function maskSecretValue(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length <= 8) {
    return "****";
  }
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}

function isMaskedPlaceholder(raw: string | undefined): boolean {
  return raw !== undefined && (raw.includes("***") || raw === "****");
}

function mergeChannelSelection(
  base: RegionalChannelSelection,
  override: PersistedRegionChannelOverride | undefined,
): RegionalChannelSelection {
  if (!override) {
    return base;
  }
  return {
    emailPrimary: override.email_primary ?? base.emailPrimary,
    emailFallback:
      override.email_fallback !== undefined ? override.email_fallback : base.emailFallback,
    smsPrimary: override.sms_primary ?? base.smsPrimary,
    smsFallback: override.sms_fallback !== undefined ? override.sms_fallback : base.smsFallback,
  };
}

function mergeResendConfig(
  base: ResendEmailAdapterConfig | undefined,
  override: PersistedResendOverride | null,
  timeoutMs: number,
): ResendEmailAdapterConfig | undefined {
  const apiKey = override?.api_key?.trim() || base?.apiKey?.trim() || "";
  if (!apiKey) {
    return undefined;
  }
  const fromAddress =
    override?.from_address?.trim() ||
    base?.fromAddress ||
    "Post&Comments Reader <onboarding@resend.dev>";
  const apiUrl = override?.api_url?.trim() || base?.apiUrl || "https://api.resend.com/emails";
  const replyTo =
    override?.reply_to === null
      ? undefined
      : override?.reply_to?.trim() || base?.replyTo || undefined;
  return {
    apiKey,
    fromAddress,
    ...(replyTo ? { replyTo } : {}),
    apiUrl,
    timeoutMs,
  };
}

function mergeRegionPatchInto(
  target: PersistedRegionChannelOverride,
  patch: z.infer<typeof RegionalChannelPatchSchema>,
): void {
  if (patch.email_primary !== undefined) {
    target.email_primary = patch.email_primary;
  }
  if (patch.email_fallback !== undefined) {
    target.email_fallback = patch.email_fallback;
  }
  if (patch.sms_primary !== undefined) {
    target.sms_primary = patch.sms_primary;
  }
  if (patch.sms_fallback !== undefined) {
    target.sms_fallback = patch.sms_fallback;
  }
}

function mergeResendPatchInto(
  current: PersistedResendOverride | null,
  patch: z.infer<typeof ResendCredentialsPatchSchema>,
): PersistedResendOverride {
  const next: PersistedResendOverride = current ? { ...current } : {};
  if (patch.api_key !== undefined && !isMaskedPlaceholder(patch.api_key)) {
    next.api_key = patch.api_key;
  }
  if (patch.from_address !== undefined) {
    next.from_address = patch.from_address;
  }
  if (patch.reply_to !== undefined) {
    next.reply_to = patch.reply_to;
  }
  if (patch.api_url !== undefined) {
    next.api_url = patch.api_url;
  }
  return next;
}

export class PersistentVerificationConfigStore {
  private readonly filePath: string;
  private state: PersistedVerificationFileShape;

  constructor(
    dataDir: string,
    private readonly baseOverrides?: Partial<VerificationDeliveryRuntimeConfig>,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.filePath = path.join(dataDir, "verification_delivery.json");
    this.state = this.loadOrInitializeState();
  }

  private loadOrInitializeState(): PersistedVerificationFileShape {
    const parsed = readJsonFileOrNullSync(
      this.filePath,
    ) as Partial<PersistedVerificationFileShape> | null;
    if (parsed && typeof parsed.regions === "object" && parsed.regions !== null) {
      return {
        version: 1,
        allow_global_sms:
          typeof parsed.allow_global_sms === "boolean" ? parsed.allow_global_sms : null,
        request_timeout_ms:
          typeof parsed.request_timeout_ms === "number" ? parsed.request_timeout_ms : null,
        regions: parsed.regions,
        resend: parsed.resend ?? null,
        updated_at_ms:
          typeof parsed.updated_at_ms === "number" ? parsed.updated_at_ms : this.nowEpochMs(),
      };
    }
    const emptyState: PersistedVerificationFileShape = {
      version: 1,
      allow_global_sms: null,
      request_timeout_ms: null,
      regions: {},
      resend: null,
      updated_at_ms: this.nowEpochMs(),
    };
    writeSecureJsonFileSync(this.filePath, emptyState);
    return emptyState;
  }

  private flushToDisk(): void {
    writeSecureJsonFileSync(this.filePath, this.state);
  }

  public getEffectiveRuntimeConfig(
    draftResend?: z.infer<typeof ResendCredentialsPatchSchema>,
  ): VerificationDeliveryRuntimeConfig {
    const envBase = resolveVerificationDeliveryConfig(this.baseOverrides);
    const timeoutMs = this.state.request_timeout_ms ?? envBase.requestTimeoutMs;
    const resendOverride = draftResend
      ? mergeResendPatchInto(this.state.resend, draftResend)
      : this.state.resend;
    const mergedResend = mergeResendConfig(envBase.resend, resendOverride, timeoutMs);
    const globalBase = envBase.regions["Global-Region"];
    const cnBase = envBase.regions["CN-Region"];
    const globalMerged = mergeChannelSelection(globalBase, this.state.regions["Global-Region"]);
    const cnMerged = mergeChannelSelection(cnBase, this.state.regions["CN-Region"]);
    const { resend: _dropResend, ...restBase } = envBase;
    return {
      ...restBase,
      allowGlobalSms:
        this.state.allow_global_sms !== null ? this.state.allow_global_sms : envBase.allowGlobalSms,
      requestTimeoutMs: timeoutMs,
      regions: {
        "Global-Region": draftResend ? { ...globalMerged, emailPrimary: "resend" } : globalMerged,
        "CN-Region": cnMerged,
      },
      ...(mergedResend ? { resend: mergedResend } : {}),
    };
  }

  public buildRouter(
    fetchImpl: typeof fetch = fetch,
    nowEpochMs: () => number = this.nowEpochMs,
    draftResend?: z.infer<typeof ResendCredentialsPatchSchema>,
  ): VerificationDeliveryRouterPort {
    return new RegionalVerificationDeliveryRouter(
      this.getEffectiveRuntimeConfig(draftResend),
      fetchImpl,
      nowEpochMs,
    );
  }

  public applyUpdate(input: UpdateVerificationProvidersInput): VerificationProvidersOpsView {
    if (input.allow_global_sms !== undefined) {
      this.state.allow_global_sms = input.allow_global_sms;
    }
    if (input.request_timeout_ms !== undefined) {
      this.state.request_timeout_ms = input.request_timeout_ms;
    }
    if (input.regions?.["Global-Region"]) {
      const target = this.state.regions["Global-Region"] ?? {};
      mergeRegionPatchInto(target, input.regions["Global-Region"]);
      this.state.regions["Global-Region"] = target;
    }
    if (input.regions?.["CN-Region"]) {
      const target = this.state.regions["CN-Region"] ?? {};
      mergeRegionPatchInto(target, input.regions["CN-Region"]);
      this.state.regions["CN-Region"] = target;
    }
    if (input.resend) {
      this.state.resend = mergeResendPatchInto(this.state.resend, input.resend);
    }
    this.state.updated_at_ms = this.nowEpochMs();
    this.flushToDisk();
    return this.getOpsView();
  }

  public getOpsView(fetchImpl: typeof fetch = fetch): VerificationProvidersOpsView {
    const cfg = this.getEffectiveRuntimeConfig();
    const router = new RegionalVerificationDeliveryRouter(cfg, fetchImpl, this.nowEpochMs);
    return {
      providers: router.getActiveProvidersSnapshot(),
      credentials: {
        resend: {
          configured: Boolean(cfg.resend?.apiKey),
          api_key_masked: maskSecretValue(cfg.resend?.apiKey),
          from_address: cfg.resend?.fromAddress ?? null,
          reply_to: cfg.resend?.replyTo ?? null,
          api_url: cfg.resend?.apiUrl ?? "https://api.resend.com/emails",
        },
        aws_ses_configured: Boolean(cfg.awsSes),
        aliyun_sms_configured: Boolean(cfg.aliyunSms),
        tencent_sms_configured: Boolean(cfg.tencentSms),
        twilio_sms_configured: Boolean(cfg.twilioSms),
        http_webhook_email_configured: Boolean(cfg.httpWebhookEmail),
        http_webhook_sms_configured: Boolean(cfg.httpWebhookSms),
        allow_global_sms: cfg.allowGlobalSms,
        request_timeout_ms: cfg.requestTimeoutMs,
        updated_at_ms: this.state.updated_at_ms,
      },
    };
  }
}
