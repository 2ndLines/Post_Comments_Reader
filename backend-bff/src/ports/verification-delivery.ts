import type { BffError, RegionCode, Result } from "../domain/contracts";

export type VerificationChannel = "email" | "sms";

export type EmailVerificationProviderId = "dev_mock" | "resend" | "aws_ses" | "http_webhook";

export type SmsVerificationProviderId =
  | "dev_mock"
  | "aliyun_sms"
  | "tencent_sms"
  | "twilio_sms"
  | "http_webhook";

export type VerificationProviderId = EmailVerificationProviderId | SmsVerificationProviderId;

export interface VerificationDispatchRequest {
  readonly channel: VerificationChannel;
  readonly regionCode: RegionCode;
  readonly destination: string;
  readonly code: string;
  readonly ttlSec: number;
  readonly locale?: string;
  readonly traceId: string;
}

export interface VerificationDispatchReceipt {
  readonly providerId: VerificationProviderId;
  readonly channel: VerificationChannel;
  readonly regionCode: RegionCode;
  readonly messageId: string;
  readonly acceptedAtEpochMs: number;
  readonly isDryRunMock: boolean;
}

export interface VerificationProviderPort {
  readonly providerId: VerificationProviderId;
  readonly channel: VerificationChannel;
  readonly supportedRegions: readonly RegionCode[];
  sendCode(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>>;
}

export interface RegionalVerificationProviderSnapshot {
  readonly region_code: RegionCode;
  readonly email_primary: EmailVerificationProviderId;
  readonly email_fallback: EmailVerificationProviderId | null;
  readonly sms_primary: SmsVerificationProviderId;
  readonly sms_fallback: SmsVerificationProviderId | null;
  readonly disallow_dev_mock_in_production: boolean;
}

export interface VerificationDeliveryRouterPort {
  dispatch(
    request: VerificationDispatchRequest,
  ): Promise<Result<VerificationDispatchReceipt, BffError>>;
  getActiveProvidersSnapshot(): readonly RegionalVerificationProviderSnapshot[];
}
