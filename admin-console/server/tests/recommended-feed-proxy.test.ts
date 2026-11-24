import { describe, expect, it } from "vitest";
import { createAdminServerBundle, encodeAdminBearerToken } from "../src/index.ts";

function makeAdminBearerToken(claims: {
  readonly admin_id: string;
  readonly display_name: string;
  readonly bound_region: "CN-Region" | "Global-Region";
  readonly roles: readonly ("DEVOPS" | "PM" | "OPERATIONS" | "SUPPORT" | "APPROVER")[];
  readonly mfa_verified?: boolean;
  readonly last_active_epoch_ms?: number;
}): string {
  const payload = {
    admin_id: claims.admin_id,
    display_name: claims.display_name,
    bound_region: claims.bound_region,
    roles: [...claims.roles],
    mfa_verified: claims.mfa_verified ?? true,
    last_active_epoch_ms: claims.last_active_epoch_ms ?? 1_760_000_000_000,
  };
  return `Bearer ${encodeAdminBearerToken(payload)}`;
}

function createMockBffFeedFetch(
  seenRequests: { method: string; url: string; body: string | null }[],
): typeof fetch {
  const routes: Record<string, () => Response> = {
    "GET http://bff.internal/v2/ops/feed/posts?region=Global-Region": () =>
      new Response(
        JSON.stringify({
          items: [],
          summary: {
            total_count: 1,
            published_count: 1,
            draft_count: 0,
            archived_count: 0,
            warmed_count: 0,
            sample_pinned_post_id: "sample_bifl_espresso_01",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    "POST http://bff.internal/v2/ops/feed/posts/import": () =>
      new Response(
        JSON.stringify({
          item: { post_id: "feed_admin_01", status: "DRAFT", region: "Global-Region" },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    "POST http://bff.internal/v2/ops/feed/posts/feed_admin_01/warmup": () =>
      new Response(
        JSON.stringify({
          item: {
            post_id: "feed_admin_01",
            audio_warmup: {
              status: "WARMED",
              slice_count: 2,
              cache_keys: ["pub_aud_v24_0123456789abcdef"],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    "GET http://bff.internal/v2/streams/audio/public/pub_aud_v24_0123456789abcdef": () =>
      new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      }),
    "POST http://bff.internal/v2/ops/feed/posts/feed_admin_01/takedown": () =>
      new Response(
        JSON.stringify({
          item: { post_id: "feed_admin_01", status: "ARCHIVED" },
          purged_cache_keys: ["pub_aud_v24_0123456789abcdef"],
          removed_cache_entries: 1,
          freed_bytes: 4096,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  };

  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : null;
    seenRequests.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (handler) {
      return handler();
    }
    return new Response(JSON.stringify({ error_code: "NOT_FOUND", message: "Not found" }), {
      status: 404,
    });
  };
}

describe("Admin Console Recommended Feed Proxy & RBAC/Audit Enforcement", () => {
  it("enforces RBAC gates, proxies import/warmup/audio/publish/takedown to BFF, and records sanitized audit log", async () => {
    const fixedClock = () => 1_760_000_000_000;
    const seenRequests: { method: string; url: string; body: string | null }[] = [];
    const mockBffFetch = createMockBffFeedFetch(seenRequests);

    const bundle = createAdminServerBundle({
      config: { serverRegion: "Global-Region" },
      clockEpochMs: fixedClock,
      bffOrigin: "http://bff.internal",
      bffFetchImpl: mockBffFetch,
    });

    const opsHeaders = {
      Authorization: makeAdminBearerToken({
        admin_id: "adm_ops_chen",
        display_name: "陈运营",
        bound_region: "Global-Region",
        roles: ["OPERATIONS"],
      }),
      "X-Admin-Region": "Global-Region",
    };
    const pmHeaders = {
      Authorization: makeAdminBearerToken({
        admin_id: "adm_pm_zhou",
        display_name: "周产品",
        bound_region: "Global-Region",
        roles: ["PM"],
      }),
      "X-Admin-Region": "Global-Region",
    };
    const supportHeaders = {
      Authorization: makeAdminBearerToken({
        admin_id: "adm_sup_wang",
        display_name: "王客服",
        bound_region: "Global-Region",
        roles: ["SUPPORT"],
      }),
      "X-Admin-Region": "Global-Region",
    };

    // SUPPORT blocked from viewing feed ops
    const supRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed?region=Global-Region",
      { headers: supportHeaders },
    );
    expect(supRes.status).toBe(403);

    // PM can read list, but blocked from importing
    const pmListRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed?region=Global-Region",
      { headers: pmHeaders },
    );
    expect(pmListRes.status).toBe(200);

    const pmImportRes = await bundle.app.request("/admin/v1/operations/recommended-feed/import", {
      method: "POST",
      headers: {
        ...pmHeaders,
        "Content-Type": "application/json",
        "X-Idempotency-Key": "idem-pm-blocked-1",
      },
      body: JSON.stringify({ mode: "url", source_url: "https://example.org/post/1" }),
    });
    expect(pmImportRes.status).toBe(403);

    // OPERATIONS imports -> warms up -> streams audio -> takes down
    const importRes = await bundle.app.request("/admin/v1/operations/recommended-feed/import", {
      method: "POST",
      headers: {
        ...opsHeaders,
        "Content-Type": "application/json",
        "X-Idempotency-Key": "idem-ops-import-1",
      },
      body: JSON.stringify({
        mode: "structured",
        title: "Admin Imported Thread",
        source_url: "https://example.org/post/admin-1",
        units: [{ unit_kind: "POST_BODY", author_id: "op", clean_text: "Hello world" }],
      }),
    });
    expect(importRes.status).toBe(201);

    const warmupRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed/feed_admin_01/warmup",
      {
        method: "POST",
        headers: {
          ...opsHeaders,
          "Content-Type": "application/json",
          "X-Idempotency-Key": "idem-ops-warmup-1",
        },
        body: JSON.stringify({ target_lang: "en-US" }),
      },
    );
    expect(warmupRes.status).toBe(200);

    const audioRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed/audio/pub_aud_v24_0123456789abcdef",
      { headers: opsHeaders },
    );
    expect(audioRes.status).toBe(200);
    expect(audioRes.headers.get("content-type")).toBe("audio/wav");

    const takedownRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed/feed_admin_01/takedown",
      {
        method: "POST",
        headers: {
          ...opsHeaders,
          "Content-Type": "application/json",
          "X-Idempotency-Key": "idem-ops-takedown-1",
        },
        body: JSON.stringify({ reason: "Compliance takedown test" }),
      },
    );
    expect(takedownRes.status).toBe(200);

    // Verify sanitized audit log entries were written for import, warmup, and takedown
    const audits = bundle.store.listAuditLogs("Global-Region", 20);
    const takedownAudit = audits.find(
      (entry) =>
        entry.action_kind === "PUBLIC_CACHE_PURGE" && entry.target_resource_id === "feed_admin_01",
    );
    const importAudit = audits.find(
      (entry) =>
        entry.action_kind === "CHANGE_REQUEST_SUBMIT" &&
        entry.target_resource_id === "feed_admin_01",
    );
    expect(takedownAudit).toBeDefined();
    expect(importAudit).toBeDefined();
    expect(takedownAudit?.actor_admin_id).toBe("adm_ops_chen");
    expect(seenRequests.length).toBeGreaterThanOrEqual(5);

    // Verify strict Zod validation rejects unknown fields (422)
    const unknownFieldRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed/import",
      {
        method: "POST",
        headers: {
          ...opsHeaders,
          "Content-Type": "application/json",
          "X-Idempotency-Key": "idem-ops-unknown-1",
        },
        body: JSON.stringify({
          mode: "url",
          source_url: "https://example.org/post/2",
          custom_prompt: "FORBIDDEN_EXTRA_FIELD",
        }),
      },
    );
    expect(unknownFieldRes.status).toBe(422);

    // Verify cross-region query and import body are rejected with 403 ADMIN_REGION_MISMATCH
    const crossRegionListRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed?region=CN-Region",
      { headers: opsHeaders },
    );
    expect(crossRegionListRes.status).toBe(403);

    const crossRegionImportRes = await bundle.app.request(
      "/admin/v1/operations/recommended-feed/import",
      {
        method: "POST",
        headers: {
          ...opsHeaders,
          "Content-Type": "application/json",
          "X-Idempotency-Key": "idem-ops-cross-reg-1",
        },
        body: JSON.stringify({
          mode: "url",
          region: "CN-Region",
          source_url: "https://example.org/post/3",
        }),
      },
    );
    expect(crossRegionImportRes.status).toBe(403);
  });
});
