import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RegionCode, SamplePackRecord, TargetLanguageCode } from "@pcr/contracts";
import { DeterministicRegionalModerator } from "@pcr/server/editorial";
import { z } from "zod";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const SAMPLE_PACK_TARGET_LUFS = -16.0;
export const SAMPLE_PACK_LUFS_TOLERANCE = 1.0;
export const SAMPLE_PACK_MAX_TRUE_PEAK_DBTP = -1.0;

export class SamplePackPrecheckError extends Error {
  readonly statusCode: 400 | 403 | 500;
  readonly errorCode: string;
  readonly failures: readonly string[];

  constructor(
    statusCode: 400 | 403 | 500,
    errorCode: string,
    message: string,
    failures: readonly string[] = [],
  ) {
    super(message);
    this.name = "SamplePackPrecheckError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.failures = failures;
  }
}

export interface SamplePackPrecheckInput {
  readonly fixture_id: string;
  readonly region_code: RegionCode;
  readonly target_lang: TargetLanguageCode;
  readonly git_sha: string;
  readonly config_version: string;
  readonly actor_id: string;
  readonly source_declaration?: "owned" | "licensed_public" | "user_repro" | "unlicensed";
  readonly script_text?: string;
  readonly g10_explicit_marked?: boolean;
  readonly g10_implicit_marked?: boolean;
  readonly integrated_lufs?: number;
  readonly true_peak_dbtp?: number;
  readonly audio_bytes?: Uint8Array;
}

export const SamplePackSignedClaimsSchema = z
  .object({
    iss: z.literal("pcr-testbench-runner"),
    typ: z.literal("pcr-sample-pack+jwt"),
    pack_id: z.string().min(1),
    fixture_id: z.string().min(1),
    region_code: z.string().min(1),
    target_lang: z.string().min(1),
    generated_at_epoch_ms: z.number().int().min(0),
    git_sha: z.string().min(7),
    config_version: z.string().min(1),
    pack_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    source_declaration: z.enum(["owned", "licensed_public"]),
    g10_explicit_marked: z.literal(true),
    g10_implicit_marked: z.literal(true),
    moderation_passed: z.literal(true),
    integrated_lufs: z.number().finite(),
    true_peak_dbtp: z.number().finite(),
  })
  .strict();

export type SamplePackSignedClaims = z.infer<typeof SamplePackSignedClaimsSchema>;

function isLicensedSampleFixture(
  evalsDir: string | undefined,
  fixtureId: string,
  declaredSource?: string,
): { readonly ok: boolean; readonly sourceDeclaration: "owned" | "licensed_public" | null } {
  if (
    declaredSource === "user_repro" ||
    declaredSource === "unlicensed" ||
    fixtureId.includes("repro") ||
    fixtureId.includes("unlicensed")
  ) {
    return { ok: false, sourceDeclaration: null };
  }
  if (evalsDir !== undefined) {
    const samplesDir = path.join(evalsDir, "fixtures", "samples");
    if (fs.existsSync(samplesDir)) {
      const files = fs.readdirSync(samplesDir);
      const found = files.some((name) => name.includes(fixtureId));
      if (!found && !fixtureId.startsWith("smp_") && !fixtureId.startsWith("sample-")) {
        return { ok: false, sourceDeclaration: null };
      }
    }
  }
  if (declaredSource === "owned" || declaredSource === "licensed_public") {
    return { ok: true, sourceDeclaration: declaredSource };
  }
  return { ok: true, sourceDeclaration: "owned" };
}

function checkLoudnessValid(lufs: number, truePeakDbtp: number): boolean {
  if (!Number.isFinite(lufs) || !Number.isFinite(truePeakDbtp)) {
    return false;
  }
  const lufsDelta = Math.abs(lufs - SAMPLE_PACK_TARGET_LUFS);
  return lufsDelta <= SAMPLE_PACK_LUFS_TOLERANCE && truePeakDbtp <= SAMPLE_PACK_MAX_TRUE_PEAK_DBTP;
}

async function runCnModerationPrecheck(
  regionCode: RegionCode,
  scriptText: string,
): Promise<boolean> {
  if (regionCode !== "CN-Region") {
    return true;
  }
  const moderator = new DeterministicRegionalModerator();
  const verdict = await moderator.checkPreTtsCompliance("CN-Region", scriptText);
  return verdict.compliant;
}

function resolveEd25519KeyPair(
  appEnv: "local" | "staging",
  signingKeyPem: string | undefined,
): { readonly privateKey: crypto.KeyObject; readonly keyId: string } {
  const trimmed = signingKeyPem?.trim() ?? "";
  if (trimmed.length > 0) {
    const privateKey = crypto.createPrivateKey(trimmed);
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw new SamplePackPrecheckError(
        500,
        "SAMPLE_PACK_SIGNING_KEY_INVALID",
        "Sample pack signing key must be Ed25519",
      );
    }
    return { privateKey, keyId: "testbench-kms-ed25519" };
  }
  if (appEnv === "staging") {
    throw new SamplePackPrecheckError(
      500,
      "SAMPLE_PACK_SIGNING_KEY_REQUIRED",
      "Staging sample pack signing requires configured KMS/Ed25519 signing key",
    );
  }
  const ephemeral = crypto.generateKeyPairSync("ed25519");
  return { privateKey: ephemeral.privateKey, keyId: "local-dev-ephemeral-ed25519" };
}

function signClaimsAsJws(
  claims: SamplePackSignedClaims,
  privateKey: crypto.KeyObject,
  keyId: string,
): string {
  const headerSeg = Buffer.from(
    JSON.stringify({ alg: "EdDSA", typ: "pcr-sample-pack+jwt", kid: keyId }),
    "utf8",
  ).toString("base64url");
  const payloadSeg = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const signingInput = `${headerSeg}.${payloadSeg}`;
  const sigSeg = crypto
    .sign(null, Buffer.from(signingInput, "ascii"), privateKey)
    .toString("base64url");
  return `${signingInput}.${sigSeg}`;
}

export function verifySamplePackSignature(
  jwsCompact: string,
  publicKeyPem: string,
): SamplePackSignedClaims {
  const parts = jwsCompact.trim().split(".");
  if (parts.length !== 3) {
    throw new SamplePackPrecheckError(400, "INVALID_SIGNATURE", "Invalid sample pack JWS format");
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) {
    throw new SamplePackPrecheckError(400, "INVALID_SIGNATURE", "Empty sample pack JWS segments");
  }
  const sigBytes = Buffer.from(sigSeg, "base64url");
  const verified = crypto.verify(
    null,
    Buffer.from(`${headerSeg}.${payloadSeg}`, "ascii"),
    publicKeyPem,
    sigBytes,
  );
  if (!verified) {
    throw new SamplePackPrecheckError(
      400,
      "INVALID_SIGNATURE",
      "Sample pack Ed25519 signature verification failed",
    );
  }
  const decoded = JSON.parse(Buffer.from(payloadSeg, "base64url").toString("utf8"));
  return SamplePackSignedClaimsSchema.parse(decoded);
}

function collectPrecheckFailures(params: {
  readonly licenseOk: boolean;
  readonly moderationPassed: boolean;
  readonly g10Passed: boolean;
  readonly g11Passed: boolean;
}): string[] {
  const failures: string[] = [];
  if (!params.licenseOk) {
    failures.push("样本缺少自有或已获授权来源声明");
  }
  if (!params.moderationPassed) {
    failures.push("国内内容机审未通过");
  }
  if (!params.g10Passed) {
    failures.push("G10 合成显式或隐式标识检查未通过");
  }
  if (!params.g11Passed) {
    failures.push("G11 响度或真峰值指标未达标");
  }
  return failures;
}

async function runSamplePackPrechecks(params: {
  readonly evalsDir?: string;
  readonly input: SamplePackPrecheckInput;
}): Promise<{
  readonly sourceDeclaration: "owned" | "licensed_public";
  readonly scriptText: string;
  readonly integratedLufs: number;
  readonly truePeakDbtp: number;
}> {
  const { input } = params;
  const licenseCheck = isLicensedSampleFixture(
    params.evalsDir,
    input.fixture_id,
    input.source_declaration,
  );
  const scriptText =
    input.script_text?.trim() || "本节目为人工智能语音合成样帖，介绍户外便携净水体验。";
  const moderationPassed = await runCnModerationPrecheck(input.region_code, scriptText);
  const g10Passed = (input.g10_explicit_marked ?? true) && (input.g10_implicit_marked ?? true);
  const integratedLufs = input.integrated_lufs ?? SAMPLE_PACK_TARGET_LUFS;
  const truePeakDbtp = input.true_peak_dbtp ?? -1.5;
  const g11Passed = checkLoudnessValid(integratedLufs, truePeakDbtp);

  const failures = collectPrecheckFailures({
    licenseOk: licenseCheck.ok && licenseCheck.sourceDeclaration !== null,
    moderationPassed,
    g10Passed,
    g11Passed,
  });
  if (failures.length > 0 || licenseCheck.sourceDeclaration === null) {
    throw new SamplePackPrecheckError(
      400,
      "SAMPLE_PACK_PRECHECK_FAILED",
      `Sample pack rejected before generation: ${failures.join("; ")}`,
      failures,
    );
  }
  return {
    sourceDeclaration: licenseCheck.sourceDeclaration,
    scriptText,
    integratedLufs,
    truePeakDbtp,
  };
}

export async function generateAndSignSamplePack(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly appEnv: "local" | "staging";
  readonly evalsDir?: string;
  readonly signingKeyPem?: string;
  readonly input: SamplePackPrecheckInput;
}): Promise<SamplePackRecord> {
  const { input } = params;
  const precheck = await runSamplePackPrechecks({
    ...(params.evalsDir !== undefined ? { evalsDir: params.evalsDir } : {}),
    input,
  });

  const nowEpochMs = params.nowMs();
  const packId = `smp_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  const payloadBytes = input.audio_bytes
    ? Buffer.from(input.audio_bytes)
    : Buffer.from(
        JSON.stringify({
          pack_id: packId,
          fixture_id: input.fixture_id,
          region_code: input.region_code,
          target_lang: input.target_lang,
          script_text: precheck.scriptText,
          integrated_lufs: precheck.integratedLufs,
          true_peak_dbtp: precheck.truePeakDbtp,
          git_sha: input.git_sha,
          config_version: input.config_version,
        }),
        "utf8",
      );
  const packSha256 = crypto.createHash("sha256").update(payloadBytes).digest("hex");
  const keyInfo = resolveEd25519KeyPair(params.appEnv, params.signingKeyPem);
  const claims = SamplePackSignedClaimsSchema.parse({
    iss: "pcr-testbench-runner",
    typ: "pcr-sample-pack+jwt",
    pack_id: packId,
    fixture_id: input.fixture_id,
    region_code: input.region_code,
    target_lang: input.target_lang,
    generated_at_epoch_ms: nowEpochMs,
    git_sha: input.git_sha,
    config_version: input.config_version,
    pack_sha256: packSha256,
    source_declaration: precheck.sourceDeclaration,
    g10_explicit_marked: true,
    g10_implicit_marked: true,
    moderation_passed: true,
    integrated_lufs: precheck.integratedLufs,
    true_peak_dbtp: precheck.truePeakDbtp,
  });
  const signatureJws = signClaimsAsJws(claims, keyInfo.privateKey, keyInfo.keyId);

  return params.store.sample_packs.save({
    pack_id: packId,
    fixture_id: input.fixture_id,
    region_code: input.region_code,
    target_lang: input.target_lang,
    status: "ready",
    moderation_passed: true,
    g10_label_passed: true,
    g11_loudness_passed: true,
    integrated_lufs: precheck.integratedLufs,
    true_peak_dbtp: precheck.truePeakDbtp,
    signature_jws: signatureJws,
    pack_sha256: packSha256,
    size_bytes: payloadBytes.byteLength,
    git_sha: input.git_sha,
    config_version: input.config_version,
    created_at_epoch_ms: nowEpochMs,
  });
}
