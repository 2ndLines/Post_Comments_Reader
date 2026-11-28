import crypto from "node:crypto";
import {
  AdminFeedbackItemSchema,
  AdminFeedbackListResponseSchema,
  type AdminRole,
  type PasskeyAssertion,
  type RegionCode,
} from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import { createAdminApiApp } from "../src/entry/admin-api.ts";
import type { AdminAccountRecord } from "../src/modules/admin/index.ts";
import { AccountErasureService } from "../src/modules/erasure/index.ts";
import {
  CnComplianceComplaintsService,
  FeedbackService,
  OpsClosureError,
  PublicCacheDenylistService,
} from "../src/modules/ops-closure/index.ts";
import {
  DualDomainCacheRepository,
  EnvelopeEncryptionService,
  InMemoryObjectStorage,
  InMemoryRedisAdapter,
  InMemoryServerDatabase,
  LocalAesMasterKeyWrapper,
  SingleFlightCoordinator,
  computeAccountScopeHash,
} from "../src/platform/index.ts";

const TEST_RP_ID = "admin.pcr.local";
const TEST_ORIGIN = "https://admin.pcr.local";
const TEST_AUDIT_HMAC_SECRET = "test-feedback-audit-hmac-secret-32bytes";

interface TestClock {
  nowMs: () => number;
  advanceMs: (deltaMs: number) => void;
}

function createClock(startMs = Date.UTC(2026, 10, 28, 8, 0, 0)): TestClock {
  let current = startMs;
  return {
    nowMs: () => current,
    advanceMs: (deltaMs: number) => {
      current += deltaMs;
    },
  };
}

function createEd25519KeyPair() {
  const pair = crypto.generateKeyPairSync("ed25519");
  return {
    privateKey: pair.privateKey,
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function signAssertion(params: {
  readonly credentialId: string;
  readonly challengeId: string;
  readonly challengeB64Url: string;
  readonly privateKey: crypto.KeyObject;
  readonly signCount: number;
}): PasskeyAssertion {
  const clientDataBytes = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: params.challengeB64Url,
      origin: TEST_ORIGIN,
    }),
    "utf8",
  );
  const rpIdHash = crypto.createHash("sha256").update(TEST_RP_ID, "utf8").digest();
  const flagsAndCounter = Buffer.alloc(5);
  flagsAndCounter.writeUInt8(0x05, 0);
  flagsAndCounter.writeUInt32BE(params.signCount, 1);
  const authDataBytes = Buffer.concat([rpIdHash, flagsAndCounter]);
  const clientDataHash = crypto.createHash("sha256").update(clientDataBytes).digest();
  const signature = crypto.sign(
    null,
    Buffer.concat([authDataBytes, clientDataHash]),
    params.privateKey,
  );
  return {
    credential_id: params.credentialId,
    challenge_id: params.challengeId,
    client_data_json_b64: clientDataBytes.toString("base64url"),
    authenticator_data_b64: authDataBytes.toString("base64url"),
    signature_b64: signature.toString("base64url"),
  };
}

async function loginAndOptionallySwitchRole(params: {
  readonly app: ReturnType<typeof createAdminApiApp>;
  readonly regionCode: RegionCode;
  readonly credentialId: string;
  readonly privateKey: crypto.KeyObject;
  readonly targetRole: AdminRole;
  readonly startSignCount: number;
}): Promise<{ readonly token: string; readonly nextSignCount: number }> {
  let signCount = params.startSignCount;
  const challengeRes = await params.app.request("/v3/admin/auth/challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Region": params.regionCode },
    body: JSON.stringify({ region_code: params.regionCode, purpose: "login" }),
  });
  const challenge = (await challengeRes.json()) as {
    challenge_id: string;
    challenge_b64url: string;
  };
  signCount += 1;
  const loginRes = await params.app.request("/v3/admin/auth/passkey-login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Region": params.regionCode },
    body: JSON.stringify({
      region_code: params.regionCode,
      assertion: signAssertion({
        credentialId: params.credentialId,
        challengeId: challenge.challenge_id,
        challengeB64Url: challenge.challenge_b64url,
        privateKey: params.privateKey,
        signCount,
      }),
    }),
  });
  const loginBody = (await loginRes.json()) as { session_token: string };
  if (params.targetRole === "viewer") {
    return { token: loginBody.session_token, nextSignCount: signCount };
  }

  const reauthChallengeRes = await params.app.request("/v3/admin/auth/challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Region": params.regionCode },
    body: JSON.stringify({ region_code: params.regionCode, purpose: "reauth" }),
  });
  const reauthChallenge = (await reauthChallengeRes.json()) as {
    challenge_id: string;
    challenge_b64url: string;
  };
  signCount += 1;
  const reauthRes = await params.app.request("/v3/admin/auth/reauth", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Region": params.regionCode,
      Authorization: `Bearer ${loginBody.session_token}`,
    },
    body: JSON.stringify({
      region_code: params.regionCode,
      target_action: "admin.role.switch",
      assertion: signAssertion({
        credentialId: params.credentialId,
        challengeId: reauthChallenge.challenge_id,
        challengeB64Url: reauthChallenge.challenge_b64url,
        privateKey: params.privateKey,
        signCount,
      }),
    }),
  });
  const reauthBody = (await reauthRes.json()) as { reauth_token_id: string };
  await params.app.request("/v3/admin/session/switch-role", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Region": params.regionCode,
      Authorization: `Bearer ${loginBody.session_token}`,
    },
    body: JSON.stringify({
      target_role: params.targetRole,
      reason: `Elevate to ${params.targetRole} for feedback verification`,
      reauth_token_id: reauthBody.reauth_token_id,
    }),
  });
  return { token: loginBody.session_token, nextSignCount: signCount };
}

describe("FeedbackService unit behavior, URL redaction, and account erasure anonymization", () => {
  it("validates payload bounds, enforces region isolation, sorts newest first, and filters accurately", () => {
    const clock = createClock();
    const service = new FeedbackService({ regionCode: "CN-Region", nowMs: clock.nowMs });

    const first = service.submitFeedback({
      userId: "usr_cn_1",
      supportCode: "SUP-CN-100001",
      regionCode: "CN-Region",
      content: "音频停顿偏长，复现链接 https://example.com/post/42?secret=1 请排查",
      appVersion: "2.6.0",
      osVersion: "iOS 18.2",
      recentTaskIds: ["tsk_a1", "tsk_a2"],
    });
    clock.advanceMs(5_000);
    const second = service.submitFeedback({
      userId: "usr_cn_2",
      supportCode: "SUP-CN-200002",
      regionCode: "CN-Region",
      content: "倍速播放切换很流畅",
      appVersion: "2.6.0",
      osVersion: "iOS 18.3",
      recentTaskIds: ["tsk_b1"],
    });

    const all = service.listFeedback();
    expect(all.items.map((row) => row.feedback_id)).toEqual([
      second.feedback_id,
      first.feedback_id,
    ]);

    expect(service.listFeedback({ supportCode: "SUP-CN-100001" }).items).toHaveLength(1);
    expect(service.listFeedback({ taskId: "tsk_a2" }).items[0]?.feedback_id).toBe(
      first.feedback_id,
    );
    expect(service.listFeedback({ sinceEpochMs: second.submitted_at_epoch_ms }).items).toHaveLength(
      1,
    );

    // Rejects > 500 chars and > 5 task IDs and region mismatch
    expect(() =>
      service.submitFeedback({
        userId: "usr_cn_1",
        supportCode: "SUP-CN-100001",
        regionCode: "CN-Region",
        content: "超".repeat(501),
        appVersion: "2.6.0",
        osVersion: "iOS 18.2",
      }),
    ).toThrow(OpsClosureError);

    expect(() =>
      service.submitFeedback({
        userId: "usr_cn_1",
        supportCode: "SUP-CN-100001",
        regionCode: "CN-Region",
        content: "任务过多",
        appVersion: "2.6.0",
        osVersion: "iOS 18.2",
        recentTaskIds: ["t1", "t2", "t3", "t4", "t5", "t6"],
      }),
    ).toThrow(OpsClosureError);

    expect(() =>
      service.submitFeedback({
        userId: "usr_global_1",
        supportCode: "SUP-GL-900001",
        regionCode: "Global-Region",
        content: "跨区投递应当被阻断",
        appVersion: "2.6.0",
        osVersion: "iOS 18.2",
      }),
    ).toThrow(OpsClosureError);

    // Redacts HTTP/HTTPS URLs and updates status/note/external ticket
    clock.advanceMs(1_000);
    const updated = service.updateFeedback(
      first.feedback_id,
      {
        status: "IN_PROGRESS",
        internal_note: "已复现停顿问题，转音频团队排查",
        external_ticket_ref: "BUG-9021",
        redact_repro_url: true,
        reason: "复现完毕后清除复现外链",
      },
      { adminId: "adm_ops_1", activeRole: "ops" },
    );
    expect(updated.status).toBe("IN_PROGRESS");
    expect(updated.repro_url_redacted).toBe(true);
    expect(updated.content).not.toContain("https://example.com/post/42");
    expect(updated.content).toContain("[REDACTED_URL]");
    expect(updated.external_ticket_ref).toBe("BUG-9021");
  });

  it("anonymizes feedback records upon AccountErasureService.eraseAccount with zero plaintext user linkage", async () => {
    const clock = createClock();
    const db = new InMemoryServerDatabase();
    const feedbackService = new FeedbackService({ regionCode: "CN-Region", nowMs: clock.nowMs });
    const redis = new InMemoryRedisAdapter({ nowMs: clock.nowMs });
    const storage = new InMemoryObjectStorage();
    const kms = new EnvelopeEncryptionService({
      db,
      kms: new LocalAesMasterKeyWrapper({
        activeKmsKeyId: "test-kek",
        masterKeysById: new Map([["test-kek", crypto.randomBytes(32)]]),
      }),
      dekCacheTtlMs: 60_000,
      dekCacheMaxEntries: 128,
      nowMs: clock.nowMs,
    });
    const cacheRepo = new DualDomainCacheRepository({
      db,
      storage,
      kms,
      singleFlight: new SingleFlightCoordinator({
        redis,
        lockTtlMs: 5_000,
        pollIntervalMs: 10,
        waitTimeoutMs: 2_000,
      }),
      config: {
        publicBucket: "pub-cn",
        privateBucket: "priv-cn",
        pubTtlHours: 24,
        privTtlHours: 12,
        pubMaxBytes: 1_048_576,
        privMaxBytes: 1_048_576,
        nowMs: clock.nowMs,
      },
    });
    const accountScopeHash = computeAccountScopeHash("usr_erase_me", "test-scope-pepper");
    await db.withTransaction(async (tx) => {
      await tx.createUser({
        userId: "usr_erase_me",
        emailHash: crypto.createHash("sha256").update("erase@example.com").digest("hex"),
        emailEnc: "enc_email",
        supportCode: "SUP-CN-ERASE1",
        homeRegion: "CN-Region",
        status: "ACTIVE",
        createdAt: new Date(clock.nowMs()),
        erasedAt: null,
      });
    });

    const created = feedbackService.submitFeedback({
      userId: "usr_erase_me",
      supportCode: "SUP-CN-ERASE1",
      regionCode: "CN-Region",
      content: "注销前提交的一条意见",
      appVersion: "2.6.0",
      osVersion: "iOS 18.2",
      recentTaskIds: ["tsk_erase_1"],
    });
    expect(feedbackService.hasPlaintextUserLink("usr_erase_me")).toBe(true);

    const erasureService = new AccountErasureService({
      db,
      kms,
      cacheRepo,
      deriveAccountScopeHash: () => accountScopeHash,
      onAccountErased: async (userId) => {
        feedbackService.anonymizeForErasedAccount(userId);
      },
      nowMs: clock.nowMs,
    });

    const receipt = await erasureService.eraseAccount({
      userId: "usr_erase_me",
      regionCode: "CN-Region",
    });
    expect(receipt.status).toBe("COMPLETED");
    expect(feedbackService.hasPlaintextUserLink("usr_erase_me")).toBe(false);

    const after = feedbackService.getFeedback(created.feedback_id);
    expect(after).not.toBeNull();
    expect(after?.support_code).toBeNull();
  });
});

describe("Admin API feedback routes RBAC and zero-content-leak immutable audit", () => {
  it("allows ops/owner, blocks viewer/compliance with 403, redacts repro URLs, and never leaks content into audit logs", async () => {
    const clock = createClock();
    const db = new InMemoryServerDatabase();
    const feedbackService = new FeedbackService({ regionCode: "CN-Region", nowMs: clock.nowMs });
    const secretContent = "私密用户反馈正文含外链 https://private.example.org/t/998877 切勿入审计";
    const submitted = feedbackService.submitFeedback({
      userId: "usr_admin_fbk_1",
      supportCode: "SUP-CN-778899",
      regionCode: "CN-Region",
      content: secretContent,
      appVersion: "2.6.0",
      osVersion: "iOS 18.2",
      recentTaskIds: ["tsk_fbk_99"],
    });

    const keyPair = createEd25519KeyPair();
    const adminAccount: AdminAccountRecord = {
      adminId: "adm_multi_fbk",
      displayName: "Feedback Operator",
      boundRegion: "CN-Region",
      assignedRoles: ["viewer", "ops", "compliance", "owner"],
      active: true,
    };
    const app = createAdminApiApp({
      regionCode: "CN-Region",
      rpId: TEST_RP_ID,
      origin: TEST_ORIGIN,
      auditHmacSecret: TEST_AUDIT_HMAC_SECRET,
      db,
      feedbackService,
      nowMs: clock.nowMs,
      initialAdmins: [adminAccount],
      initialCredentials: [
        {
          credentialId: "cred_fbk_01",
          adminId: adminAccount.adminId,
          algorithm: "Ed25519",
          publicKeyPem: keyPair.publicKeyPem,
          signCount: 0,
          createdAtEpochMs: clock.nowMs(),
          revokedAtEpochMs: null,
        },
      ],
    });

    // 1. viewer is forbidden
    const viewerAuth = await loginAndOptionallySwitchRole({
      app,
      regionCode: "CN-Region",
      credentialId: "cred_fbk_01",
      privateKey: keyPair.privateKey,
      targetRole: "viewer",
      startSignCount: 0,
    });
    const viewerGetRes = await app.request("/v3/admin/feedback", {
      method: "GET",
      headers: { Authorization: `Bearer ${viewerAuth.token}`, "X-Admin-Region": "CN-Region" },
    });
    expect(viewerGetRes.status).toBe(403);
    expect(((await viewerGetRes.json()) as { error_code: string }).error_code).toBe(
      "ADMIN_RBAC_FORBIDDEN",
    );

    // 2. compliance is forbidden
    const complianceAuth = await loginAndOptionallySwitchRole({
      app,
      regionCode: "CN-Region",
      credentialId: "cred_fbk_01",
      privateKey: keyPair.privateKey,
      targetRole: "compliance",
      startSignCount: viewerAuth.nextSignCount,
    });
    const complianceGetRes = await app.request("/v3/admin/feedback", {
      method: "GET",
      headers: { Authorization: `Bearer ${complianceAuth.token}`, "X-Admin-Region": "CN-Region" },
    });
    expect(complianceGetRes.status).toBe(403);

    // 3. ops can list and patch + redact URL
    const opsAuth = await loginAndOptionallySwitchRole({
      app,
      regionCode: "CN-Region",
      credentialId: "cred_fbk_01",
      privateKey: keyPair.privateKey,
      targetRole: "ops",
      startSignCount: complianceAuth.nextSignCount,
    });
    const opsListRes = await app.request("/v3/admin/feedback?task_id=tsk_fbk_99", {
      method: "GET",
      headers: { Authorization: `Bearer ${opsAuth.token}`, "X-Admin-Region": "CN-Region" },
    });
    expect(opsListRes.status).toBe(200);
    const listBody = AdminFeedbackListResponseSchema.parse(await opsListRes.json());
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]?.feedback_id).toBe(submitted.feedback_id);

    const opsPatchRes = await app.request(`/v3/admin/feedback/${submitted.feedback_id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opsAuth.token}`,
        "X-Admin-Region": "CN-Region",
      },
      body: JSON.stringify({
        status: "CLOSED",
        internal_note: "已修复并验证关闭",
        external_ticket_ref: "ISSUE-404",
        redact_repro_url: true,
        reason: "复现链接清理并关闭意见工单",
      }),
    });
    expect(opsPatchRes.status).toBe(200);
    const patched = AdminFeedbackItemSchema.parse(await opsPatchRes.json());
    expect(patched.status).toBe("CLOSED");
    expect(patched.repro_url_redacted).toBe(true);
    expect(patched.content).toContain("[REDACTED_URL]");
    expect(patched.content).not.toContain("private.example.org");

    // 4. Verify immutable audit log exists and NEVER leaks feedback content or URL
    const auditRes = await app.request("/v3/admin/audit-logs", {
      method: "GET",
      headers: { Authorization: `Bearer ${opsAuth.token}`, "X-Admin-Region": "CN-Region" },
    });
    expect(auditRes.status).toBe(200);
    const auditRawText = await auditRes.text();
    expect(auditRawText).toContain("ADMIN_FEEDBACK_UPDATED");
    expect(auditRawText).not.toContain("私密用户反馈正文");
    expect(auditRawText).not.toContain("private.example.org");

    // 5. owner can also list feedback
    const ownerAuth = await loginAndOptionallySwitchRole({
      app,
      regionCode: "CN-Region",
      credentialId: "cred_fbk_01",
      privateKey: keyPair.privateKey,
      targetRole: "owner",
      startSignCount: opsAuth.nextSignCount,
    });
    const ownerListRes = await app.request("/v3/admin/feedback?status=CLOSED", {
      method: "GET",
      headers: { Authorization: `Bearer ${ownerAuth.token}`, "X-Admin-Region": "CN-Region" },
    });
    expect(ownerListRes.status).toBe(200);
    const ownerList = AdminFeedbackListResponseSchema.parse(await ownerListRes.json());
    expect(ownerList.items).toHaveLength(1);
  });
});

describe("CnComplianceComplaintsService client submission, lifecycle mapping, and regional isolation", () => {
  it("supports CN-Region client submission, IN_REVIEW, RESOLVED mapping, and rejects Global-Region", async () => {
    const clock = createClock();
    const redis = new InMemoryRedisAdapter({ nowMs: clock.nowMs });
    const cnDenylist = new PublicCacheDenylistService({
      regionCode: "CN-Region",
      purgeMaxSec: 300,
      redis,
      nowMs: clock.nowMs,
    });
    const cnComplaints = new CnComplianceComplaintsService({
      regionCode: "CN-Region",
      cacheDenylistService: cnDenylist,
      nowMs: clock.nowMs,
    });

    const submitted = cnComplaints.submitClientComplaint({
      userId: "usr_cn_cmp_1",
      category: "SYNTHESIS_LABEL",
      taskId: "tsk_play_123",
      description: "音频结尾标识提示不够清晰",
    });
    expect(submitted.status).toBe("RECEIVED");
    expect(submitted.task_id).toBe("tsk_play_123");
    expect(submitted.resolution_summary).toBeNull();

    // Isolated per user
    expect(cnComplaints.listClientComplaints("usr_other").items).toHaveLength(0);
    expect(cnComplaints.listClientComplaints("usr_cn_cmp_1").items).toHaveLength(1);

    clock.advanceMs(3_000);
    const reviewing = cnComplaints.markComplaintInReview(submitted.complaint_id);
    expect(reviewing.status).toBe("IN_REVIEW");

    clock.advanceMs(5_000);
    const resolved = await cnComplaints.resolveComplaint({
      complaintId: submitted.complaint_id,
      resolutionAction: "TAKEDOWN_PUBLIC_CACHE",
      resolvedByAdminId: "adm_comp_cn_01",
    });
    expect(resolved.complaint.status).toBe("RESOLVED");
    expect(resolved.denylistEntry).not.toBeNull();

    const afterList = cnComplaints.listClientComplaints("usr_cn_cmp_1");
    expect(afterList.items[0]?.status).toBe("RESOLVED");
    expect(afterList.items[0]?.resolution_summary).toContain("下架");

    // Global-Region strictly blocked with COMPLAINT_NOT_SUPPORTED_IN_REGION
    const globalDenylist = new PublicCacheDenylistService({
      regionCode: "Global-Region",
      purgeMaxSec: 300,
      redis,
      nowMs: clock.nowMs,
    });
    const globalComplaints = new CnComplianceComplaintsService({
      regionCode: "Global-Region",
      cacheDenylistService: globalDenylist,
      nowMs: clock.nowMs,
    });
    expect(() =>
      globalComplaints.submitClientComplaint({
        userId: "usr_gl_1",
        category: "OTHER",
        description: "global test",
      }),
    ).toThrow(
      expect.objectContaining({
        statusCode: 403,
        errorCode: "COMPLAINT_NOT_SUPPORTED_IN_REGION",
      }),
    );
    expect(() => globalComplaints.listClientComplaints("usr_gl_1")).toThrow(
      expect.objectContaining({
        statusCode: 403,
        errorCode: "COMPLAINT_NOT_SUPPORTED_IN_REGION",
      }),
    );
  });
});
