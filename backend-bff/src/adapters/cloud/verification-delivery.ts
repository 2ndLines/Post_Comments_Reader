import crypto from "node:crypto";
import type { BffError, RegionCode, Result } from "../../domain/contracts";
import type {
  EmailVerificationProviderId,
  RegionalVerificationProviderSnapshot,
  SmsVerificationProviderId,
  VerificationChannel,
  VerificationDeliveryRouterPort,
  VerificationDispatchReceipt,
  VerificationDispatchRequest,
  VerificationProviderId,
  VerificationProviderPort,
} from "../../ports";

const DEFAULT_TIMEOUT_MS = 8_000;
const ALL_REGIONS: readonly RegionCode[] = ["Global-Region", "CN-Region"];

export interface ResendEmailAdapterConfig {
  readonly apiKey: string;
  readonly fromAddress: string;
  readonly replyTo?: string;
  readonly apiUrl: string;
  readonly timeoutMs: number;
}

export interface AwsSesEmailAdapterConfig {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly awsRegion: string;
  readonly fromAddress: string;
  readonly endpointUrl: string;
  readonly timeoutMs: number;
}

export interface AliyunSmsAdapterConfig {
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly signName: string;
  readonly templateCode: string;
  readonly endpointUrl: string;
  readonly timeoutMs: number;
}

export interface TencentSmsAdapterConfig {
  readonly secretId: string;
  readonly secretKey: string;
  readonly smsSdkAppId: string;
  readonly signName: string;
  readonly templateId: string;
  readonly tencentRegion: string;
  readonly endpointUrl: string;
  readonly timeoutMs: number;
}

export interface TwilioSmsAdapterConfig {
  readonly accountSid: string;
  readonly authToken: string;
  readonly fromNumber?: string;
  readonly messagingServiceSid?: string;
  readonly endpointUrl: string;
  readonly timeoutMs: number;
}

export interface HttpWebhookOtpAdapterConfig {
  readonly channel: VerificationChannel;
  readonly endpointUrl: string;
  readonly bearerToken?: string;
  readonly hmacSecret?: string;
  readonly timeoutMs: number;
}

export interface RegionalChannelSelection {
  readonly emailPrimary: EmailVerificationProviderId;
  readonly emailFallback: EmailVerificationProviderId | null;
  readonly smsPrimary: SmsVerificationProviderId;
  readonly smsFallback: SmsVerificationProviderId | null;
}

export interface VerificationDeliveryRuntimeConfig {
  readonly disallowDevMockInProduction: boolean;
  readonly allowGlobalSms: boolean;
  readonly requestTimeoutMs: number;
  readonly regions: Record<RegionCode, RegionalChannelSelection>;
  readonly resend?: ResendEmailAdapterConfig;
  readonly awsSes?: AwsSesEmailAdapterConfig;
  readonly aliyunSms?: AliyunSmsAdapterConfig;
  readonly tencentSms?: TencentSmsAdapterConfig;
  readonly twilioSms?: TwilioSmsAdapterConfig;
  readonly httpWebhookEmail?: HttpWebhookOtpAdapterConfig;
  readonly httpWebhookSms?: HttpWebhookOtpAdapterConfig;
}

function sha256HexNode(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function hmacSha256BytesNode(key: string | Uint8Array, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function makeDeliveryError(
  status: BffError["status"],
  errorCode: string,
  message: string,
  traceId: string,
): Result<never, BffError> {
  return {
    ok: false,
    error: {
      status,
      error_code: errorCode,
      message,
      trace_id: traceId,
    },
  };
}

function buildOtpSubject(locale?: string): string {
  return locale?.toLowerCase().startsWith("zh")
    ? "Post&Comments Reader 登录验证码"
    : "Your Post&Comments Reader verification code";
}

function buildOtpPlainTextBody(code: string, ttlSec: number, locale?: string): string {
  const ttlMinutes = Math.max(1, Math.round(ttlSec / 60));
  if (locale?.toLowerCase().startsWith("zh")) {
    return `您的登录验证码为：${code}，有效期 ${ttlMinutes} 分钟。如非本人操作请忽略。`;
  }
  return `Your verification code is ${code}. It expires in ${ttlMinutes} minutes.`;
}

function buildOtpHtmlBody(code: string, ttlSec: number, locale?: string): string {
  const ttlMinutes = Math.max(1, Math.round(ttlSec / 60));
  const isZh = locale?.toLowerCase().startsWith("zh") ?? false;
  const heading = isZh ? "登录验证码" : "Verification Code";
  const lead = isZh
    ? `请使用以下 6 位数字完成登录（${ttlMinutes} 分钟内有效）：`
    : `Enter the following 6-digit code to sign in (valid for ${ttlMinutes} minutes):`;
  const footer = isZh
    ? "如果这不是您的操作，请忽略此邮件。"
    : "If you did not request this code, you can safely ignore this email.";
  return [
    '<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#1d1d1f;">',
    '<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e5e5ea;">',
    `<h1 style="margin:0 0 12px;font-size:20px;font-weight:600;">${heading}</h1>`,
    `<p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#424245;">${lead}</p>`,
    `<div style="font-size:32px;font-weight:700;letter-spacing:6px;padding:16px 20px;background:#f5f5f7;border-radius:8px;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${code}</div>`,
    `<p style="margin:20px 0 0;font-size:13px;color:#6e6e73;">${footer}</p>`,
    "</div></body></html>",
  ].join("");
}

function readJsonRecordSafe(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function fetchTextWithTimeout(params: {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly fetchImpl: typeof fetch;
}): Promise<{ readonly status: number; readonly bodyText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const response = await params.fetchImpl(params.url, {
      method: params.method,
      headers: params.headers,
      ...(params.body !== undefined ? { body: params.body } : {}),
      signal: controller.signal,
    });
    const bodyText = await response.text();
    return { status: response.status, bodyText };
  } finally {
    clearTimeout(timer);
  }
}

function buildSuccessReceipt(
  providerId: VerificationProviderId,
  request: VerificationDispatchRequest,
  messageId: string,
  isDryRunMock: boolean,
  nowEpochMs: () => number,
): Result<VerificationDispatchReceipt, BffError> {
  return {
    ok: true,
    value: {
      providerId,
      channel: request.channel,
      regionCode: request.regionCode,
      messageId,
      acceptedAtEpochMs: nowEpochMs(),
      isDryRunMock,
    },
  };
}

export class DevMockVerificationAdapter implements VerificationProviderPort {
  public readonly providerId = "dev_mock" as const;
  public readonly supportedRegions = ALL_REGIONS;

  constructor(
    public readonly channel: VerificationChannel,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public async sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const msgId = `mock_${request.channel}_${this.nowEpochMs()}`;
    return buildSuccessReceipt("dev_mock", request, msgId, true, this.nowEpochMs);
  }
}

export class ResendEmailOtpAdapter implements VerificationProviderPort {
  public readonly providerId = "resend" as const;
  public readonly channel = "email" as const;
  public readonly supportedRegions = ALL_REGIONS;

  constructor(
    private readonly config: ResendEmailAdapterConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public async sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const payload = JSON.stringify({
      from: this.config.fromAddress,
      to: [request.destination],
      subject: buildOtpSubject(request.locale),
      html: buildOtpHtmlBody(request.code, request.ttlSec, request.locale),
      text: buildOtpPlainTextBody(request.code, request.ttlSec, request.locale),
      ...(this.config.replyTo ? { reply_to: [this.config.replyTo] } : {}),
      tags: [
        { name: "channel", value: "email_otp" },
        { name: "region", value: request.regionCode },
      ],
    });
    const dispatchNonce = crypto.randomBytes(6).toString("hex");
    const idempotencyKey = `pcr-otp/${request.traceId}/${dispatchNonce}`.slice(0, 128);
    try {
      const res = await fetchTextWithTimeout({
        url: this.config.apiUrl,
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
          "X-Trace-ID": request.traceId,
        },
        body: payload,
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
      if (res.status < 200 || res.status >= 300) {
        return makeDeliveryError(
          502,
          "VERIFICATION_DELIVERY_FAILED",
          `Resend email delivery failed with status ${res.status}.`,
          request.traceId,
        );
      }
      const parsed = readJsonRecordSafe(res.bodyText);
      const id = typeof parsed?.id === "string" ? parsed.id : `resend_${this.nowEpochMs()}`;
      return buildSuccessReceipt("resend", request, id, false, this.nowEpochMs);
    } catch {
      return makeDeliveryError(
        502,
        "VERIFICATION_DELIVERY_FAILED",
        "Resend email delivery request failed.",
        request.traceId,
      );
    }
  }
}

function buildAwsAmzDates(epochMs: number): {
  readonly amzDate: string;
  readonly dateStamp: string;
} {
  const iso = new Date(epochMs).toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function deriveAwsSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  awsRegion: string,
  service: string,
): Buffer {
  const kDate = hmacSha256BytesNode(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256BytesNode(kDate, awsRegion);
  const kService = hmacSha256BytesNode(kRegion, service);
  return hmacSha256BytesNode(kService, "aws4_request");
}

function signAwsSesV4Headers(params: {
  readonly url: URL;
  readonly payload: string;
  readonly epochMs: number;
  readonly config: AwsSesEmailAdapterConfig;
}): Record<string, string> {
  const { amzDate, dateStamp } = buildAwsAmzDates(params.epochMs);
  const payloadHash = sha256HexNode(params.payload);
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalHeaders = [
    "content-type:application/json",
    `host:${params.url.host}`,
    `x-amz-content-sha256:${payloadHash}`,
    `x-amz-date:${amzDate}`,
    "",
  ].join("\n");
  const canonicalRequest = [
    "POST",
    params.url.pathname || "/",
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${params.config.awsRegion}/ses/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256HexNode(canonicalRequest)].join(
    "\n",
  );
  const signingKey = deriveAwsSigningKey(
    params.config.secretAccessKey,
    dateStamp,
    params.config.awsRegion,
    "ses",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign, "utf8")
    .digest("hex");
  return {
    "Content-Type": "application/json",
    "X-Amz-Date": amzDate,
    "X-Amz-Content-Sha256": payloadHash,
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export class AwsSesEmailOtpAdapter implements VerificationProviderPort {
  public readonly providerId = "aws_ses" as const;
  public readonly channel = "email" as const;
  public readonly supportedRegions = ALL_REGIONS;

  constructor(
    private readonly config: AwsSesEmailAdapterConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public async sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const endpoint = `${this.config.endpointUrl.replace(/\/+$/, "")}/v2/email/outbound-emails`;
    const payload = JSON.stringify({
      FromEmailAddress: this.config.fromAddress,
      Destination: { ToAddresses: [request.destination] },
      Content: {
        Simple: {
          Subject: { Data: buildOtpSubject(request.locale), Charset: "UTF-8" },
          Body: {
            Text: {
              Data: buildOtpPlainTextBody(request.code, request.ttlSec, request.locale),
              Charset: "UTF-8",
            },
          },
        },
      },
    });
    try {
      const headers = signAwsSesV4Headers({
        url: new URL(endpoint),
        payload,
        epochMs: this.nowEpochMs(),
        config: this.config,
      });
      const res = await fetchTextWithTimeout({
        url: endpoint,
        method: "POST",
        headers,
        body: payload,
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
      if (res.status < 200 || res.status >= 300) {
        return makeDeliveryError(
          502,
          "VERIFICATION_DELIVERY_FAILED",
          `AWS SES email delivery failed with status ${res.status}.`,
          request.traceId,
        );
      }
      const parsed = readJsonRecordSafe(res.bodyText);
      const id =
        typeof parsed?.MessageId === "string" ? parsed.MessageId : `ses_${this.nowEpochMs()}`;
      return buildSuccessReceipt("aws_ses", request, id, false, this.nowEpochMs);
    } catch {
      return makeDeliveryError(
        502,
        "VERIFICATION_DELIVERY_FAILED",
        "AWS SES email delivery request failed.",
        request.traceId,
      );
    }
  }
}

function buildAliyunAcs3Headers(params: {
  readonly url: URL;
  readonly queryString: string;
  readonly epochMs: number;
  readonly config: AliyunSmsAdapterConfig;
}): Record<string, string> {
  const isoDate = new Date(params.epochMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  const nonce = crypto.randomBytes(12).toString("hex");
  const payloadHash = sha256HexNode("");
  const signedHeaders =
    "host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version";
  const canonicalHeaders = [
    `host:${params.url.host}`,
    "x-acs-action:SendSms",
    `x-acs-content-sha256:${payloadHash}`,
    `x-acs-date:${isoDate}`,
    `x-acs-signature-nonce:${nonce}`,
    "x-acs-version:2017-05-25",
    "",
  ].join("\n");
  const canonicalRequest = [
    "POST",
    params.url.pathname || "/",
    params.queryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const stringToSign = `ACS3-HMAC-SHA256\n${sha256HexNode(canonicalRequest)}`;
  const signature = crypto
    .createHmac("sha256", params.config.accessKeySecret)
    .update(stringToSign, "utf8")
    .digest("hex");
  return {
    "x-acs-action": "SendSms",
    "x-acs-version": "2017-05-25",
    "x-acs-date": isoDate,
    "x-acs-signature-nonce": nonce,
    "x-acs-content-sha256": payloadHash,
    Authorization: `ACS3-HMAC-SHA256 Credential=${params.config.accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`,
  };
}

export class AliyunSmsOtpAdapter implements VerificationProviderPort {
  public readonly providerId = "aliyun_sms" as const;
  public readonly channel = "sms" as const;
  public readonly supportedRegions = ALL_REGIONS;

  constructor(
    private readonly config: AliyunSmsAdapterConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public async sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const query = new URLSearchParams({
      PhoneNumbers: request.destination,
      SignName: this.config.signName,
      TemplateCode: this.config.templateCode,
      TemplateParam: JSON.stringify({ code: request.code }),
    });
    const baseUrl = this.config.endpointUrl.replace(/\/+$/, "");
    const targetUrl = `${baseUrl}/?${query.toString()}`;
    try {
      const headers = buildAliyunAcs3Headers({
        url: new URL(targetUrl),
        queryString: query.toString(),
        epochMs: this.nowEpochMs(),
        config: this.config,
      });
      const res = await fetchTextWithTimeout({
        url: targetUrl,
        method: "POST",
        headers,
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
      const parsed = readJsonRecordSafe(res.bodyText);
      const bizCode = typeof parsed?.Code === "string" ? parsed.Code : "";
      if (res.status < 200 || res.status >= 300 || bizCode !== "OK") {
        return makeDeliveryError(
          502,
          "VERIFICATION_DELIVERY_FAILED",
          `Aliyun SMS delivery failed with status ${res.status}.`,
          request.traceId,
        );
      }
      const id = typeof parsed?.BizId === "string" ? parsed.BizId : `aliyun_${this.nowEpochMs()}`;
      return buildSuccessReceipt("aliyun_sms", request, id, false, this.nowEpochMs);
    } catch {
      return makeDeliveryError(
        502,
        "VERIFICATION_DELIVERY_FAILED",
        "Aliyun SMS delivery request failed.",
        request.traceId,
      );
    }
  }
}

function buildTencentTc3Headers(params: {
  readonly url: URL;
  readonly payload: string;
  readonly epochMs: number;
  readonly config: TencentSmsAdapterConfig;
}): Record<string, string> {
  const timestampSec = Math.floor(params.epochMs / 1000);
  const dateStamp = new Date(timestampSec * 1000).toISOString().slice(0, 10);
  const signedHeaders = "content-type;host";
  const canonicalRequest = [
    "POST",
    params.url.pathname || "/",
    "",
    `content-type:application/json; charset=utf-8\nhost:${params.url.host}\n`,
    signedHeaders,
    sha256HexNode(params.payload),
  ].join("\n");
  const scope = `${dateStamp}/sms/tc3_request`;
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(timestampSec),
    scope,
    sha256HexNode(canonicalRequest),
  ].join("\n");
  const kDate = hmacSha256BytesNode(`TC3${params.config.secretKey}`, dateStamp);
  const kService = hmacSha256BytesNode(kDate, "sms");
  const kSigning = hmacSha256BytesNode(kService, "tc3_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");
  return {
    "Content-Type": "application/json; charset=utf-8",
    "X-TC-Action": "SendSms",
    "X-TC-Version": "2021-01-11",
    "X-TC-Region": params.config.tencentRegion,
    "X-TC-Timestamp": String(timestampSec),
    Authorization: `TC3-HMAC-SHA256 Credential=${params.config.secretId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export class TencentSmsOtpAdapter implements VerificationProviderPort {
  public readonly providerId = "tencent_sms" as const;
  public readonly channel = "sms" as const;
  public readonly supportedRegions = ALL_REGIONS;

  constructor(
    private readonly config: TencentSmsAdapterConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public async sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const ttlMinutes = Math.max(1, Math.round(request.ttlSec / 60));
    const payload = JSON.stringify({
      PhoneNumberSet: [request.destination],
      SmsSdkAppId: this.config.smsSdkAppId,
      SignName: this.config.signName,
      TemplateId: this.config.templateId,
      TemplateParamSet: [request.code, String(ttlMinutes)],
    });
    try {
      const headers = buildTencentTc3Headers({
        url: new URL(this.config.endpointUrl),
        payload,
        epochMs: this.nowEpochMs(),
        config: this.config,
      });
      const res = await fetchTextWithTimeout({
        url: this.config.endpointUrl,
        method: "POST",
        headers,
        body: payload,
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
      const parsed = readJsonRecordSafe(res.bodyText);
      const responseObj =
        parsed && typeof parsed.Response === "object" && parsed.Response !== null
          ? (parsed.Response as Record<string, unknown>)
          : null;
      if (
        res.status < 200 ||
        res.status >= 300 ||
        !responseObj ||
        responseObj.Error !== undefined
      ) {
        return makeDeliveryError(
          502,
          "VERIFICATION_DELIVERY_FAILED",
          `Tencent SMS delivery failed with status ${res.status}.`,
          request.traceId,
        );
      }
      const requestId =
        typeof responseObj.RequestId === "string"
          ? responseObj.RequestId
          : `tencent_${this.nowEpochMs()}`;
      return buildSuccessReceipt("tencent_sms", request, requestId, false, this.nowEpochMs);
    } catch {
      return makeDeliveryError(
        502,
        "VERIFICATION_DELIVERY_FAILED",
        "Tencent SMS delivery request failed.",
        request.traceId,
      );
    }
  }
}

export class TwilioSmsOtpAdapter implements VerificationProviderPort {
  public readonly providerId = "twilio_sms" as const;
  public readonly channel = "sms" as const;
  public readonly supportedRegions = ALL_REGIONS;

  constructor(
    private readonly config: TwilioSmsAdapterConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public async sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const baseUrl = this.config.endpointUrl.replace(/\/+$/, "");
    const targetUrl = `${baseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.config.accountSid)}/Messages.json`;
    const form = new URLSearchParams({
      To: request.destination,
      Body: buildOtpPlainTextBody(request.code, request.ttlSec, request.locale),
    });
    if (this.config.messagingServiceSid) {
      form.set("MessagingServiceSid", this.config.messagingServiceSid);
    } else if (this.config.fromNumber) {
      form.set("From", this.config.fromNumber);
    }
    const basicCred = Buffer.from(
      `${this.config.accountSid}:${this.config.authToken}`,
      "utf8",
    ).toString("base64");
    try {
      const res = await fetchTextWithTimeout({
        url: targetUrl,
        method: "POST",
        headers: {
          Authorization: `Basic ${basicCred}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
      if (res.status < 200 || res.status >= 300) {
        return makeDeliveryError(
          502,
          "VERIFICATION_DELIVERY_FAILED",
          `Twilio SMS delivery failed with status ${res.status}.`,
          request.traceId,
        );
      }
      const parsed = readJsonRecordSafe(res.bodyText);
      const sid = typeof parsed?.sid === "string" ? parsed.sid : `twilio_${this.nowEpochMs()}`;
      return buildSuccessReceipt("twilio_sms", request, sid, false, this.nowEpochMs);
    } catch {
      return makeDeliveryError(
        502,
        "VERIFICATION_DELIVERY_FAILED",
        "Twilio SMS delivery request failed.",
        request.traceId,
      );
    }
  }
}

export class HttpWebhookOtpAdapter implements VerificationProviderPort {
  public readonly providerId = "http_webhook" as const;
  public readonly supportedRegions = ALL_REGIONS;
  public readonly channel: VerificationChannel;

  constructor(
    private readonly config: HttpWebhookOtpAdapterConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.channel = config.channel;
  }

  public async sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const payload = JSON.stringify({
      channel: request.channel,
      region_code: request.regionCode,
      destination: request.destination,
      code: request.code,
      ttl_sec: request.ttlSec,
      ...(request.locale !== undefined ? { locale: request.locale } : {}),
      trace_id: request.traceId,
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Trace-ID": request.traceId,
    };
    if (this.config.bearerToken) {
      headers.Authorization = `Bearer ${this.config.bearerToken}`;
    }
    if (this.config.hmacSecret) {
      const sig = crypto
        .createHmac("sha256", this.config.hmacSecret)
        .update(payload, "utf8")
        .digest("hex");
      headers["X-Webhook-Signature"] = `sha256=${sig}`;
    }
    try {
      const res = await fetchTextWithTimeout({
        url: this.config.endpointUrl,
        method: "POST",
        headers,
        body: payload,
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
      if (res.status < 200 || res.status >= 300) {
        return makeDeliveryError(
          502,
          "VERIFICATION_DELIVERY_FAILED",
          `Webhook ${request.channel} delivery failed with status ${res.status}.`,
          request.traceId,
        );
      }
      const parsed = readJsonRecordSafe(res.bodyText);
      const id =
        typeof parsed?.message_id === "string" ? parsed.message_id : `webhook_${this.nowEpochMs()}`;
      return buildSuccessReceipt("http_webhook", request, id, false, this.nowEpochMs);
    } catch {
      return makeDeliveryError(
        502,
        "VERIFICATION_DELIVERY_FAILED",
        `Webhook ${request.channel} delivery request failed.`,
        request.traceId,
      );
    }
  }
}

function parseEmailProviderId(
  raw: string | undefined,
  fallback: EmailVerificationProviderId,
): EmailVerificationProviderId {
  if (raw === "dev_mock" || raw === "resend" || raw === "aws_ses" || raw === "http_webhook") {
    return raw;
  }
  return fallback;
}

function parseSmsProviderId(
  raw: string | undefined,
  fallback: SmsVerificationProviderId,
): SmsVerificationProviderId {
  if (
    raw === "dev_mock" ||
    raw === "aliyun_sms" ||
    raw === "tencent_sms" ||
    raw === "twilio_sms" ||
    raw === "http_webhook"
  ) {
    return raw;
  }
  return fallback;
}

function resolveOptionalResendConfig(
  env: Record<string, string | undefined>,
  timeoutMs: number,
): ResendEmailAdapterConfig | undefined {
  if (!env.PCR_RESEND_API_KEY?.trim()) {
    return undefined;
  }
  const replyTo = env.PCR_RESEND_REPLY_TO?.trim();
  return {
    apiKey: env.PCR_RESEND_API_KEY.trim(),
    fromAddress: env.PCR_RESEND_FROM?.trim() || "Post&Comments Reader <onboarding@resend.dev>",
    ...(replyTo ? { replyTo } : {}),
    apiUrl: env.PCR_RESEND_API_URL?.trim() || "https://api.resend.com/emails",
    timeoutMs,
  };
}

function resolveOptionalAwsSesConfig(
  env: Record<string, string | undefined>,
  timeoutMs: number,
): AwsSesEmailAdapterConfig | undefined {
  if (!env.PCR_AWS_SES_ACCESS_KEY_ID?.trim() || !env.PCR_AWS_SES_SECRET_ACCESS_KEY?.trim()) {
    return undefined;
  }
  const awsRegion = env.PCR_AWS_SES_REGION?.trim() || "us-east-1";
  return {
    accessKeyId: env.PCR_AWS_SES_ACCESS_KEY_ID.trim(),
    secretAccessKey: env.PCR_AWS_SES_SECRET_ACCESS_KEY.trim(),
    awsRegion,
    fromAddress: env.PCR_AWS_SES_FROM?.trim() || "no-reply@postcomments.app",
    endpointUrl: env.PCR_AWS_SES_ENDPOINT?.trim() || `https://email.${awsRegion}.amazonaws.com`,
    timeoutMs,
  };
}

function resolveOptionalAliyunSmsConfig(
  env: Record<string, string | undefined>,
  timeoutMs: number,
): AliyunSmsAdapterConfig | undefined {
  if (!env.PCR_ALIYUN_SMS_ACCESS_KEY_ID?.trim() || !env.PCR_ALIYUN_SMS_ACCESS_KEY_SECRET?.trim()) {
    return undefined;
  }
  return {
    accessKeyId: env.PCR_ALIYUN_SMS_ACCESS_KEY_ID.trim(),
    accessKeySecret: env.PCR_ALIYUN_SMS_ACCESS_KEY_SECRET.trim(),
    signName: env.PCR_ALIYUN_SMS_SIGN_NAME?.trim() || "PostCommentsReader",
    templateCode: env.PCR_ALIYUN_SMS_TEMPLATE_CODE?.trim() || "SMS_000001",
    endpointUrl: env.PCR_ALIYUN_SMS_ENDPOINT?.trim() || "https://dysmsapi.aliyuncs.com",
    timeoutMs,
  };
}

function resolveOptionalTencentSmsConfig(
  env: Record<string, string | undefined>,
  timeoutMs: number,
): TencentSmsAdapterConfig | undefined {
  if (!env.PCR_TENCENT_SMS_SECRET_ID?.trim() || !env.PCR_TENCENT_SMS_SECRET_KEY?.trim()) {
    return undefined;
  }
  return {
    secretId: env.PCR_TENCENT_SMS_SECRET_ID.trim(),
    secretKey: env.PCR_TENCENT_SMS_SECRET_KEY.trim(),
    smsSdkAppId: env.PCR_TENCENT_SMS_SDK_APP_ID?.trim() || "1400000000",
    signName: env.PCR_TENCENT_SMS_SIGN_NAME?.trim() || "PostCommentsReader",
    templateId: env.PCR_TENCENT_SMS_TEMPLATE_ID?.trim() || "100001",
    tencentRegion: env.PCR_TENCENT_SMS_REGION?.trim() || "ap-guangzhou",
    endpointUrl: env.PCR_TENCENT_SMS_ENDPOINT?.trim() || "https://sms.tencentcloudapi.com",
    timeoutMs,
  };
}

function resolveOptionalTwilioSmsConfig(
  env: Record<string, string | undefined>,
  timeoutMs: number,
): TwilioSmsAdapterConfig | undefined {
  if (!env.PCR_TWILIO_ACCOUNT_SID?.trim() || !env.PCR_TWILIO_AUTH_TOKEN?.trim()) {
    return undefined;
  }
  const fromNum = env.PCR_TWILIO_FROM_NUMBER?.trim();
  const svcSid = env.PCR_TWILIO_MESSAGING_SERVICE_SID?.trim();
  return {
    accountSid: env.PCR_TWILIO_ACCOUNT_SID.trim(),
    authToken: env.PCR_TWILIO_AUTH_TOKEN.trim(),
    ...(fromNum ? { fromNumber: fromNum } : {}),
    ...(svcSid ? { messagingServiceSid: svcSid } : {}),
    endpointUrl: env.PCR_TWILIO_ENDPOINT?.trim() || "https://api.twilio.com",
    timeoutMs,
  };
}

function resolveOptionalWebhookConfig(
  channel: VerificationChannel,
  endpointUrl: string | undefined,
  env: Record<string, string | undefined>,
  timeoutMs: number,
): HttpWebhookOtpAdapterConfig | undefined {
  const trimmed = endpointUrl?.trim();
  if (!trimmed) {
    return undefined;
  }
  const bearer = env.PCR_OTP_WEBHOOK_TOKEN?.trim();
  const hmacSecret = env.PCR_OTP_WEBHOOK_HMAC_SECRET?.trim();
  return {
    channel,
    endpointUrl: trimmed,
    ...(bearer ? { bearerToken: bearer } : {}),
    ...(hmacSecret ? { hmacSecret } : {}),
    timeoutMs,
  };
}

function resolveRegionalSelectionFromEnv(
  env: Record<string, string | undefined>,
  regionCode: RegionCode,
): RegionalChannelSelection {
  if (regionCode === "CN-Region") {
    return {
      emailPrimary: parseEmailProviderId(env.PCR_EMAIL_PROVIDER_CN, "dev_mock"),
      emailFallback: env.PCR_EMAIL_FALLBACK_PROVIDER_CN
        ? parseEmailProviderId(env.PCR_EMAIL_FALLBACK_PROVIDER_CN, "dev_mock")
        : null,
      smsPrimary: parseSmsProviderId(env.PCR_SMS_PROVIDER_CN, "dev_mock"),
      smsFallback: env.PCR_SMS_FALLBACK_PROVIDER_CN
        ? parseSmsProviderId(env.PCR_SMS_FALLBACK_PROVIDER_CN, "dev_mock")
        : null,
    };
  }
  const defaultGlobalEmail: EmailVerificationProviderId = env.PCR_RESEND_API_KEY?.trim()
    ? "resend"
    : "dev_mock";
  return {
    emailPrimary: parseEmailProviderId(env.PCR_EMAIL_PROVIDER_GLOBAL, defaultGlobalEmail),
    emailFallback: env.PCR_EMAIL_FALLBACK_PROVIDER_GLOBAL
      ? parseEmailProviderId(env.PCR_EMAIL_FALLBACK_PROVIDER_GLOBAL, "dev_mock")
      : null,
    smsPrimary: parseSmsProviderId(env.PCR_SMS_PROVIDER_GLOBAL, "dev_mock"),
    smsFallback: env.PCR_SMS_FALLBACK_PROVIDER_GLOBAL
      ? parseSmsProviderId(env.PCR_SMS_FALLBACK_PROVIDER_GLOBAL, "dev_mock")
      : null,
  };
}

function resolveRequestTimeoutMs(
  overrides: Partial<VerificationDeliveryRuntimeConfig> | undefined,
  env: Record<string, string | undefined>,
): number {
  if (overrides?.requestTimeoutMs !== undefined) {
    return overrides.requestTimeoutMs;
  }
  const parsed = Number.parseInt(env.PCR_VERIFICATION_TIMEOUT_MS ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

function compactDefinedProviderFields(fields: {
  readonly resend: ResendEmailAdapterConfig | undefined;
  readonly awsSes: AwsSesEmailAdapterConfig | undefined;
  readonly aliyunSms: AliyunSmsAdapterConfig | undefined;
  readonly tencentSms: TencentSmsAdapterConfig | undefined;
  readonly twilioSms: TwilioSmsAdapterConfig | undefined;
  readonly httpWebhookEmail: HttpWebhookOtpAdapterConfig | undefined;
  readonly httpWebhookSms: HttpWebhookOtpAdapterConfig | undefined;
}) {
  return {
    ...(fields.resend ? { resend: fields.resend } : {}),
    ...(fields.awsSes ? { awsSes: fields.awsSes } : {}),
    ...(fields.aliyunSms ? { aliyunSms: fields.aliyunSms } : {}),
    ...(fields.tencentSms ? { tencentSms: fields.tencentSms } : {}),
    ...(fields.twilioSms ? { twilioSms: fields.twilioSms } : {}),
    ...(fields.httpWebhookEmail ? { httpWebhookEmail: fields.httpWebhookEmail } : {}),
    ...(fields.httpWebhookSms ? { httpWebhookSms: fields.httpWebhookSms } : {}),
  };
}

export function resolveVerificationDeliveryConfig(
  overrides?: Partial<VerificationDeliveryRuntimeConfig>,
  env: Record<string, string | undefined> = process.env,
): VerificationDeliveryRuntimeConfig {
  const requestTimeoutMs = resolveRequestTimeoutMs(overrides, env);
  const providerFields = compactDefinedProviderFields({
    resend: overrides?.resend ?? resolveOptionalResendConfig(env, requestTimeoutMs),
    awsSes: overrides?.awsSes ?? resolveOptionalAwsSesConfig(env, requestTimeoutMs),
    aliyunSms: overrides?.aliyunSms ?? resolveOptionalAliyunSmsConfig(env, requestTimeoutMs),
    tencentSms: overrides?.tencentSms ?? resolveOptionalTencentSmsConfig(env, requestTimeoutMs),
    twilioSms: overrides?.twilioSms ?? resolveOptionalTwilioSmsConfig(env, requestTimeoutMs),
    httpWebhookEmail:
      overrides?.httpWebhookEmail ??
      resolveOptionalWebhookConfig("email", env.PCR_OTP_EMAIL_WEBHOOK_URL, env, requestTimeoutMs),
    httpWebhookSms:
      overrides?.httpWebhookSms ??
      resolveOptionalWebhookConfig("sms", env.PCR_OTP_SMS_WEBHOOK_URL, env, requestTimeoutMs),
  });

  return {
    disallowDevMockInProduction:
      overrides?.disallowDevMockInProduction ?? env.NODE_ENV === "production",
    allowGlobalSms: overrides?.allowGlobalSms ?? env.PCR_ALLOW_GLOBAL_SMS === "1",
    requestTimeoutMs,
    regions: {
      "Global-Region":
        overrides?.regions?.["Global-Region"] ??
        resolveRegionalSelectionFromEnv(env, "Global-Region"),
      "CN-Region":
        overrides?.regions?.["CN-Region"] ?? resolveRegionalSelectionFromEnv(env, "CN-Region"),
    },
    ...providerFields,
  };
}

export class RegionalVerificationDeliveryRouter implements VerificationDeliveryRouterPort {
  private readonly emailProviders = new Map<
    EmailVerificationProviderId,
    VerificationProviderPort
  >();
  private readonly smsProviders = new Map<SmsVerificationProviderId, VerificationProviderPort>();

  constructor(
    private readonly config: VerificationDeliveryRuntimeConfig,
    fetchImpl: typeof fetch = fetch,
    nowEpochMs: () => number = () => Date.now(),
  ) {
    this.registerConfiguredEmailProviders(fetchImpl, nowEpochMs);
    this.registerConfiguredSmsProviders(fetchImpl, nowEpochMs);
  }

  private registerConfiguredEmailProviders(
    fetchImpl: typeof fetch,
    nowEpochMs: () => number,
  ): void {
    this.emailProviders.set("dev_mock", new DevMockVerificationAdapter("email", nowEpochMs));
    if (this.config.resend) {
      this.emailProviders.set(
        "resend",
        new ResendEmailOtpAdapter(this.config.resend, fetchImpl, nowEpochMs),
      );
    }
    if (this.config.awsSes) {
      this.emailProviders.set(
        "aws_ses",
        new AwsSesEmailOtpAdapter(this.config.awsSes, fetchImpl, nowEpochMs),
      );
    }
    if (this.config.httpWebhookEmail) {
      this.emailProviders.set(
        "http_webhook",
        new HttpWebhookOtpAdapter(this.config.httpWebhookEmail, fetchImpl, nowEpochMs),
      );
    }
  }

  private registerConfiguredSmsProviders(fetchImpl: typeof fetch, nowEpochMs: () => number): void {
    this.smsProviders.set("dev_mock", new DevMockVerificationAdapter("sms", nowEpochMs));
    if (this.config.aliyunSms) {
      this.smsProviders.set(
        "aliyun_sms",
        new AliyunSmsOtpAdapter(this.config.aliyunSms, fetchImpl, nowEpochMs),
      );
    }
    if (this.config.tencentSms) {
      this.smsProviders.set(
        "tencent_sms",
        new TencentSmsOtpAdapter(this.config.tencentSms, fetchImpl, nowEpochMs),
      );
    }
    if (this.config.twilioSms) {
      this.smsProviders.set(
        "twilio_sms",
        new TwilioSmsOtpAdapter(this.config.twilioSms, fetchImpl, nowEpochMs),
      );
    }
    if (this.config.httpWebhookSms) {
      this.smsProviders.set(
        "http_webhook",
        new HttpWebhookOtpAdapter(this.config.httpWebhookSms, fetchImpl, nowEpochMs),
      );
    }
  }

  public getActiveProvidersSnapshot(): readonly RegionalVerificationProviderSnapshot[] {
    return ALL_REGIONS.map((regionCode) => {
      const sel = this.config.regions[regionCode];
      return {
        region_code: regionCode,
        email_primary: sel.emailPrimary,
        email_fallback: sel.emailFallback,
        sms_primary: sel.smsPrimary,
        sms_fallback: sel.smsFallback,
        disallow_dev_mock_in_production: this.config.disallowDevMockInProduction,
      };
    });
  }

  public async dispatch(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    const { primaryId, fallbackId } = this.selectRouteIds(request.regionCode, request.channel);
    const primaryRes = await this.tryDispatchWithProvider(request, primaryId);
    if (primaryRes.ok) {
      return primaryRes;
    }
    if (!fallbackId || fallbackId === primaryId) {
      return primaryRes;
    }
    if (this.config.disallowDevMockInProduction && fallbackId === "dev_mock") {
      return primaryRes;
    }
    return this.tryDispatchWithProvider(request, fallbackId);
  }

  private selectRouteIds(
    regionCode: RegionCode,
    channel: VerificationChannel,
  ): {
    readonly primaryId: VerificationProviderId;
    readonly fallbackId: VerificationProviderId | null;
  } {
    const sel = this.config.regions[regionCode];
    if (channel === "email") {
      return { primaryId: sel.emailPrimary, fallbackId: sel.emailFallback };
    }
    return { primaryId: sel.smsPrimary, fallbackId: sel.smsFallback };
  }

  private resolveAdapter(
    channel: VerificationChannel,
    providerId: VerificationProviderId,
  ): VerificationProviderPort | null {
    if (channel === "email") {
      return this.emailProviders.get(providerId as EmailVerificationProviderId) ?? null;
    }
    return this.smsProviders.get(providerId as SmsVerificationProviderId) ?? null;
  }

  private async tryDispatchWithProvider(
    request: VerificationDispatchRequest,
    providerId: VerificationProviderId,
  ): Promise<Result<VerificationDispatchReceipt, BffError>> {
    if (this.config.disallowDevMockInProduction && providerId === "dev_mock") {
      return makeDeliveryError(
        503,
        "VERIFICATION_PROVIDER_NOT_CONFIGURED",
        "Mock verification delivery is disabled in production.",
        request.traceId,
      );
    }
    const adapter = this.resolveAdapter(request.channel, providerId);
    if (!adapter) {
      return makeDeliveryError(
        503,
        "VERIFICATION_PROVIDER_NOT_CONFIGURED",
        `Verification provider ${providerId} for ${request.channel} is not configured.`,
        request.traceId,
      );
    }
    return adapter.sendCode(request);
  }
}
