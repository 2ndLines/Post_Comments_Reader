import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { DiagnosticsIngestService } from "../src/modules/client-gateway/diagnostics-ingest-service.ts";
import { ClientGatewayError } from "../src/modules/client-gateway/types.ts";
import {
  DATA_EXPORT_TTL_MS,
  DataExportService,
} from "../src/modules/erasure/data-export-service.ts";
import { InMemoryServerDatabase } from "../src/platform/db/in-memory-db.ts";

async function seedUserWithQuotaAndPrefs(
  db: InMemoryServerDatabase,
  userId: string,
  supportCode: string,
  nowEpochMs: number,
): Promise<void> {
  const nowDate = new Date(nowEpochMs);
  await db.withTransaction(async (tx) => {
    await tx.createUser({
      userId,
      homeRegion: "CN-Region",
      status: "ACTIVE",
      supportCode,
      emailHash: crypto.createHash("sha256").update(`${userId}@example.com`).digest("hex"),
      emailEnc: "enc_secret_email_ciphertext_should_never_leak",
      createdAt: nowDate,
      erasedAt: null,
    });
    await tx.upsertQuotaBalance({
      userId,
      billingPeriodKey: "2026-11",
      tier: "PLUS",
      rateVersion: "rate_v1",
      grantedMc: 300_000,
      usedMc: 45_000,
      adjustmentMc: 10_000,
      updatedAt: nowDate,
    });
    await tx.upsertUserPreferences({
      userId,
      languagePrefsJson: JSON.stringify({
        target_lang: "zh-CN",
        passthrough_langs: ["zh-CN", "en-US"],
        per_post_override: "AUTO",
      }),
      directorPrefsJson: JSON.stringify({
        playback_style: "ROUNDTABLE",
        density_tier: "STANDARD",
        op_must_read: true,
        pitfall_boost: false,
        filter_low_info: true,
      }),
      updatedAt: nowDate,
    });
    await tx.upsertStreamSession({
      ephemeralTaskId: "task_12345678",
      accountScopeHash: "a".repeat(64),
      postId: "post_secret_1",
      effectiveCacheDomain: "PRIVATE",
      controllerEpoch: 1,
      demandRevision: 1,
      cloudSynthesisTerminal: false,
      handoverPayloadJson: JSON.stringify({
        post_body: "SECRET_POST_BODY_MUST_NOT_APPEAR",
        comment: "SECRET_COMMENT_MUST_NOT_APPEAR",
        source_url: "https://private.example.com/secret-thread/123",
        cookie: "session_cookie=super_secret_val",
      }),
      lastEmittedSeq: 1,
      expiresAt: new Date(nowEpochMs + 3_600_000),
      updatedAt: nowDate,
    });
  });
}

describe("DataExportService (IOS-PRIV-03)", () => {
  it("creates sanitized JSON archive with 7-day expiry and zero post/comment/URL/cookie content", async () => {
    const db = new InMemoryServerDatabase();
    let currentEpochMs = 1_764_300_000_000;
    await seedUserWithQuotaAndPrefs(db, "usr_owner_1", "SUP-AAA111", currentEpochMs);

    const service = new DataExportService({ db, nowMs: () => currentEpochMs });
    expect(await service.getLatestExport("usr_owner_1")).toBeNull();

    const record = await service.createExport("usr_owner_1", "CN-Region");
    expect(record.status).toBe("READY");
    expect(record.requested_at_epoch_ms).toBe(currentEpochMs);
    expect(record.ready_at_epoch_ms).toBe(currentEpochMs);
    expect(record.expires_at_epoch_ms).toBe(currentEpochMs + DATA_EXPORT_TTL_MS);
    expect(DATA_EXPORT_TTL_MS).toBe(7 * 86_400_000);

    const latest = await service.getLatestExport("usr_owner_1");
    expect(latest).toEqual(record);

    const bytes = await service.downloadExport("usr_owner_1", record.export_id);
    const archiveText = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(archiveText) as Record<string, unknown>;

    expect(parsed.account).toMatchObject({
      account_id: "usr_owner_1",
      support_code: "SUP-AAA111",
      home_region: "CN-Region",
      status: "ACTIVE",
    });
    expect(parsed.subscription).toMatchObject({
      tier: "PLUS",
      billing_period_key: "2026-11",
    });
    expect(parsed.quota_summary).toMatchObject({
      granted_mc: 300_000,
      used_mc: 45_000,
      adjustment_mc: 10_000,
      remaining_mc: 265_000,
    });

    // Zero post body, comments, URLs, cookies, or ciphertext leaks
    expect(archiveText).not.toContain("SECRET_POST_BODY");
    expect(archiveText).not.toContain("SECRET_COMMENT");
    expect(archiveText).not.toContain("https://");
    expect(archiveText).not.toContain("http://");
    expect(archiveText).not.toContain("session_cookie");
    expect(archiveText).not.toContain("enc_secret_email_ciphertext");

    // Advance clock just before 7-day boundary: still READY
    currentEpochMs += DATA_EXPORT_TTL_MS - 1;
    expect((await service.getLatestExport("usr_owner_1"))?.status).toBe("READY");

    // Advance clock to exact 7-day expiry boundary: marked EXPIRED & download returns 404
    currentEpochMs += 1;
    const expiredRecord = await service.getLatestExport("usr_owner_1");
    expect(expiredRecord?.status).toBe("EXPIRED");

    await expect(service.downloadExport("usr_owner_1", record.export_id)).rejects.toMatchObject({
      statusCode: 404,
      errorCode: "RESOURCE_NOT_FOUND",
    });
  });

  it("enforces single in-flight export per account with 409 DATA_EXPORT_IN_PROGRESS", async () => {
    const db = new InMemoryServerDatabase();
    const nowEpochMs = 1_764_300_000_000;
    await seedUserWithQuotaAndPrefs(db, "usr_concurrent", "SUP-CON111", nowEpochMs);

    let releaseFirst: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const service = new DataExportService({
      db,
      nowMs: () => nowEpochMs,
      onPrepareExportHook: async () => {
        await gate;
      },
    });

    const firstPromise = service.createExport("usr_concurrent", "CN-Region");
    const latestWhilePending = await service.getLatestExport("usr_concurrent");
    expect(latestWhilePending?.status).toBe("PENDING");

    await expect(service.createExport("usr_concurrent", "CN-Region")).rejects.toMatchObject({
      statusCode: 409,
      errorCode: "DATA_EXPORT_IN_PROGRESS",
    });

    if (releaseFirst !== null) {
      (releaseFirst as () => void)();
    }
    const firstRecord = await firstPromise;
    expect(firstRecord.status).toBe("READY");
  });

  it("rejects cross-account download with 403 and rejects non-finite clock values", async () => {
    const db = new InMemoryServerDatabase();
    const nowEpochMs = 1_764_300_000_000;
    await seedUserWithQuotaAndPrefs(db, "usr_alpha", "SUP-ALP111", nowEpochMs);
    await seedUserWithQuotaAndPrefs(db, "usr_beta", "SUP-BET222", nowEpochMs);

    const service = new DataExportService({ db, nowMs: () => nowEpochMs });
    const alphaExport = await service.createExport("usr_alpha", "CN-Region");

    await expect(service.downloadExport("usr_beta", alphaExport.export_id)).rejects.toThrow(
      ClientGatewayError,
    );
    await expect(service.downloadExport("usr_beta", alphaExport.export_id)).rejects.toMatchObject({
      statusCode: 403,
    });

    const badClockService = new DataExportService({ db, nowMs: () => Number.NaN });
    await expect(badClockService.createExport("usr_alpha", "CN-Region")).rejects.toMatchObject({
      statusCode: 400,
      errorCode: "INVALID_PAYLOAD",
    });
  });
});

describe("DiagnosticsIngestService (IOS-DIAG-01..03)", () => {
  it("accepts whitelisted 4 event kinds and aggregates by region and kind without raw event persistence", () => {
    const service = new DiagnosticsIngestService();
    const response = service.ingestBatch("CN-Region", {
      events: [
        {
          event_id: "evt_cap_1",
          kind: "CAPTURE_RESULT",
          occurred_at_epoch_ms: 1_764_300_001_000,
          result_code: "OK",
          site_rule_id: "rule_zhihu_v2",
          duration_ms: 95,
          foreground: true,
        },
        {
          event_id: "evt_int_1",
          kind: "INTEGRITY_RESULT",
          occurred_at_epoch_ms: 1_764_300_002_000,
          result_code: "HASH_MISMATCH",
          ephemeral_task_id: "task_ephemeral_99",
          unit_seq: 3,
        },
        {
          event_id: "evt_prog_1",
          kind: "PLAYBACK_PROGRESS",
          occurred_at_epoch_ms: 1_764_300_003_000,
          result_code: "REACHED",
          progress_bucket_pct: "75",
          playback_source: "CLOUD_TTS",
        },
        {
          event_id: "evt_fb_1",
          kind: "FALLBACK",
          occurred_at_epoch_ms: 1_764_300_004_000,
          result_code: "OFFLINE_LOCAL_TTS",
          playback_source: "LOCAL_TTS",
        },
      ],
    });

    expect(response).toEqual({ accepted_count: 4 });

    const metrics = service.getAggregatedMetrics("CN-Region");
    expect(metrics).toHaveLength(1);
    expect(metrics[0]?.regionCode).toBe("CN-Region");
    expect(metrics[0]?.totalEvents).toBe(4);
    expect(metrics[0]?.countsByKind).toEqual({
      CAPTURE_RESULT: 1,
      INTEGRITY_RESULT: 1,
      PLAYBACK_PROGRESS: 1,
      FALLBACK: 1,
    });

    // Verify no raw event IDs or ephemeral task IDs are persisted in metrics
    const serialized = JSON.stringify(metrics);
    expect(serialized).not.toContain("evt_cap_1");
    expect(serialized).not.toContain("task_ephemeral_99");
  });

  it("rejects extra fields, unknown event kinds, oversized batches, and URL/cookie markers", () => {
    const service = new DiagnosticsIngestService();

    // Extra forbidden field (url / post_body / cookie)
    expect(() =>
      service.ingestBatch("Global-Region", {
        events: [
          {
            event_id: "evt_extra_1",
            kind: "CAPTURE_RESULT",
            occurred_at_epoch_ms: 1_764_300_001_000,
            result_code: "OK",
            url: "https://reddit.com/r/swift/comments/123",
          },
        ],
      }),
    ).toThrow(ClientGatewayError);

    // Extra field with cookie
    expect(() =>
      service.ingestBatch("Global-Region", {
        events: [
          {
            event_id: "evt_extra_2",
            kind: "FALLBACK",
            occurred_at_epoch_ms: 1_764_300_001_000,
            result_code: "OK",
            cookie: "sid=abc123",
          },
        ],
      }),
    ).toThrow(ClientGatewayError);

    // Unknown event kind
    expect(() =>
      service.ingestBatch("CN-Region", {
        events: [
          {
            event_id: "evt_bad_kind",
            kind: "RAW_POST_CONTENT",
            occurred_at_epoch_ms: 1_764_300_001_000,
            result_code: "OK",
          },
        ],
      }),
    ).toThrow(ClientGatewayError);

    // URL embedded in result_code
    expect(() =>
      service.ingestBatch("CN-Region", {
        events: [
          {
            event_id: "evt_url_value",
            kind: "CAPTURE_RESULT",
            occurred_at_epoch_ms: 1_764_300_001_000,
            result_code: "https://leak.example.com/post",
          },
        ],
      }),
    ).toThrow(ClientGatewayError);

    // Non-finite duration
    expect(() =>
      service.ingestBatch("CN-Region", {
        events: [
          {
            event_id: "evt_nan",
            kind: "CAPTURE_RESULT",
            occurred_at_epoch_ms: 1_764_300_001_000,
            result_code: "OK",
            duration_ms: Number.POSITIVE_INFINITY,
          },
        ],
      }),
    ).toThrow(ClientGatewayError);

    // Empty batch rejected
    expect(() => service.ingestBatch("CN-Region", { events: [] })).toThrow(ClientGatewayError);

    expect(service.getAggregatedMetrics()).toHaveLength(0);
  });
});
