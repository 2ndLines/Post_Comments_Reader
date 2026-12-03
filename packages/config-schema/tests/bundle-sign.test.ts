import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type ConfigBundlePayload,
  ConfigBundlePayloadSchema,
  ConfigBundleVerificationError,
  canonicalizeJson,
  OpsConfigSchema,
  QuotasConfigSchema,
  RuntimeConfigSchema,
  signConfigBundle,
  VoicesConfigSchema,
  verifyConfigBundle,
} from "../src/index.ts";

function createTestEd25519KeyPair(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
  };
}

function buildValidPayload(): ConfigBundlePayload {
  return {
    bundle_version: "1",
    config_version: "2026.11.26-rc1",
    region_code: "CN-Region",
    git_sha: "0123456789abcdef0123456789abcdef01234567",
    created_at_epoch_ms: 1_764_100_000_000,
    credit_rates: {
      schema_version: "1",
      region_code: "CN-Region",
      effective_from_epoch_ms: 1_764_100_000_000,
      text_rates: [
        {
          provider_id: "deepseek",
          model_id: "deepseek-chat",
          input_mc_per_1m_tokens: 1500,
          cached_input_mc_per_1m_tokens: 400,
          output_mc_per_1m_tokens: 4500,
        },
      ],
      tts_rates: [
        {
          provider_id: "dashscope",
          model_id: "cosyvoice-v2",
          billing_mode: "PER_10K_CHARS",
          rate_mc_per_unit: 8000,
        },
      ],
    },
    vendor_pricing: {
      schema_version: "1",
      region_code: "CN-Region",
      usd_to_cny_rate: 7.25,
      llm_vendors: [
        {
          provider_id: "deepseek",
          model_id: "deepseek-chat",
          currency: "CNY",
          input_micros_per_1m_tokens: 2_000_000,
          cached_input_micros_per_1m_tokens: 500_000,
          output_micros_per_1m_tokens: 8_000_000,
        },
      ],
      tts_vendors: [
        {
          provider_id: "dashscope",
          model_id: "cosyvoice-v2",
          currency: "CNY",
          billing_mode: "PER_10K_CHARS",
          unit_price_micros: 2_000_000,
        },
      ],
    },
    voices: {
      schema_version: "1",
      region_code: "CN-Region",
      target_loudness_lufs: -16,
      voices: [
        {
          voice_id: "host_cn_primary",
          provider_id: "dashscope",
          resolved_voice_id: "longxiaochun_v2",
          target_lang: "zh-CN",
          gain_db: -1.5,
          peak_limit_dbtp: -1.0,
        },
      ],
    },
    quotas: {
      schema_version: "1",
      region_code: "CN-Region",
      charge_shared_cache_hit: true,
      comp_max_mc: 20_000,
      comp_daily_mc: 200_000,
      tiers: {
        FREE: { period_pool_mc: 30_000, daily_fup_calls: 20 },
        PLUS: { period_pool_mc: 300_000, daily_fup_calls: 120 },
        PRO: { period_pool_mc: 1_000_000, daily_fup_calls: 400 },
      },
    },
    ops: {
      schema_version: "1",
      region_code: "CN-Region",
      reauth_sec: 300,
      admin_idle_sec: 1800,
      flag_max_hours: 24,
      flag_apply_sec: 10,
      purge_max_sec: 300,
      require_maker_checker: false,
      log_export_max_records: 500,
      log_export_max_bytes: 1_048_576,
    },
    runtime: {
      schema_version: "1",
      region_code: "CN-Region",
      window_ahead_sec: 60,
      ahead_max_utterances: 12,
      low_water_sec: 20,
      pause_abort_sec: 45,
      resume_ttl_sec: 3600,
      hedge_ms: 850,
      tts_timeout_ms: 5000,
      llm_timeout_ms: 15000,
      voice_slot_count: 4,
      public_text_ttl_hours: 168,
      public_audio_ttl_hours: 72,
      private_ttl_hours: 24,
    },
  };
}

describe("@pcr/config-schema domain validation", () => {
  it("accepts a valid full config bundle payload", () => {
    const parsed = ConfigBundlePayloadSchema.safeParse(buildValidPayload());
    expect(parsed.success).toBe(true);
  });

  it("rejects invalid cross-field invariants in voices, quotas, ops, and runtime", () => {
    const valid = buildValidPayload();

    expect(
      VoicesConfigSchema.safeParse({
        ...valid.voices,
        voices: [{ ...valid.voices.voices[0], peak_limit_dbtp: -0.2 }],
      }).success,
    ).toBe(false);

    expect(
      QuotasConfigSchema.safeParse({
        ...valid.quotas,
        comp_max_mc: 300_000,
        comp_daily_mc: 200_000,
      }).success,
    ).toBe(false);

    expect(
      OpsConfigSchema.safeParse({
        ...valid.ops,
        flag_max_hours: 0,
      }).success,
    ).toBe(false);

    expect(
      RuntimeConfigSchema.safeParse({
        ...valid.runtime,
        low_water_sec: 60,
        window_ahead_sec: 60,
      }).success,
    ).toBe(false);

    expect(
      RuntimeConfigSchema.safeParse({
        ...valid.runtime,
        hedge_ms: 5000,
        tts_timeout_ms: 5000,
      }).success,
    ).toBe(false);

    expect(
      ConfigBundlePayloadSchema.safeParse({
        ...valid,
        ops: {
          ...valid.ops,
          region_code: "Global-Region",
        },
      }).success,
    ).toBe(false);
  });
});

describe("@pcr/config-schema canonical JSON and Ed25519 bundle signing", () => {
  it("produces identical canonical JSON regardless of object key insertion order and rejects non-finite numbers", () => {
    const a = { z: 1, a: { d: true, b: [3, { y: "2", x: "1" }] } };
    const b = { a: { b: [3, { x: "1", y: "2" }], d: true }, z: 1 };
    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(canonicalizeJson(a)).toBe('{"a":{"b":[3,{"x":"1","y":"2"}],"d":true},"z":1}');
    expect(() => canonicalizeJson({ bad: Number.NaN })).toThrow(TypeError);
    expect(() => canonicalizeJson({ bad: Number.POSITIVE_INFINITY })).toThrow(TypeError);
  });

  it("signs and verifies a bundle with Ed25519 and supports multi-key rotation", () => {
    const keyV1 = createTestEd25519KeyPair();
    const keyV2 = createTestEd25519KeyPair();
    const publicKeysById = {
      "cfg-key-2026-10": keyV1.publicKeyPem,
      "cfg-key-2026-11": keyV2.publicKeyPem,
    };

    const payload = buildValidPayload();
    const signedV1 = signConfigBundle(payload, keyV1.privateKeyPem, "cfg-key-2026-10");
    const signedV2 = signConfigBundle(payload, keyV2.privateKeyPem, "cfg-key-2026-11");

    expect(signedV1.algorithm).toBe("Ed25519");
    expect(signedV1.payload_sha256).toBe(signedV2.payload_sha256);
    expect(signedV1.signature_b64).not.toBe(signedV2.signature_b64);

    expect(verifyConfigBundle(signedV1, publicKeysById)).toEqual(payload);
    expect(verifyConfigBundle(signedV2, publicKeysById)).toEqual(payload);
  });

  it("rejects tampered payload, recomputed-hash forgery, corrupted signature, and unknown keyId", () => {
    const key = createTestEd25519KeyPair();
    const publicKeysById = { "cfg-key-1": key.publicKeyPem };
    const signed = signConfigBundle(buildValidPayload(), key.privateKeyPem, "cfg-key-1");

    const tamperedPayload = {
      ...signed,
      payload: {
        ...signed.payload,
        quotas: {
          ...signed.payload.quotas,
          charge_shared_cache_hit: false,
        },
      },
    };
    expect(() => verifyConfigBundle(tamperedPayload, publicKeysById)).toThrowError(
      ConfigBundleVerificationError,
    );

    const forgedSha = crypto
      .createHash("sha256")
      .update(Buffer.from(canonicalizeJson(tamperedPayload.payload), "utf8"))
      .digest("hex");
    const forgedWithMatchingHash = {
      ...tamperedPayload,
      payload_sha256: forgedSha,
    };
    expect(() => verifyConfigBundle(forgedWithMatchingHash, publicKeysById)).toThrowError(
      ConfigBundleVerificationError,
    );

    const corruptedSigBytes = Buffer.from(signed.signature_b64, "base64");
    corruptedSigBytes[0] = (corruptedSigBytes[0] ?? 0) ^ 0xff;
    const corruptedSigBundle = {
      ...signed,
      signature_b64: corruptedSigBytes.toString("base64"),
    };
    expect(() => verifyConfigBundle(corruptedSigBundle, publicKeysById)).toThrowError(
      ConfigBundleVerificationError,
    );

    const unknownKeyBundle = {
      ...signed,
      key_id: "cfg-key-unknown",
    };
    expect(() => verifyConfigBundle(unknownKeyBundle, publicKeysById)).toThrowError(
      ConfigBundleVerificationError,
    );
  });
});
