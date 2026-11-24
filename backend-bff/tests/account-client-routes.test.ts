import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeUnitSha256 } from "../src/domain/sha256";
import { createBffApp } from "../src/index";

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr-bff-account-posts-"));
  return run(dir).finally(() => {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

describe("Authenticated client /v2/account/posts and /v2/account/preferences", () => {
  it("lists own workspace posts, returns verified canonical post, and blocks cross-account access", async () => {
    await withTempDir(async (dataDir) => {
      const app = createBffApp({
        deployRegion: "Global-Region",
        dynamicRegionRouting: true,
        dataDir,
        enableOpsRoutes: true,
      });

      const unauthRes = await app.request("/v2/account/posts", { method: "GET" });
      expect(unauthRes.status).toBe(401);

      const loginRes = await app.request("/v2/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "test_bench@gmail.com", password: "test123456" }),
      });
      expect(loginRes.status).toBe(200);
      const loginBody = (await loginRes.json()) as {
        user: { account_id: string };
        session: { access_token: string; home_region: string };
      };

      const addRes = await app.request(`/v2/ops/users/${loginBody.user.account_id}/posts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_url: "https://news.ycombinator.com/item?id=424242",
          title: "SQLite Client Sync Post",
        }),
      });
      expect(addRes.status).toBe(201);
      const addedBody = (await addRes.json()) as { post: { post_id: string } };

      const fallbackCanonicalRes = await app.request(
        `/v2/account/posts/${addedBody.post.post_id}/canonical`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${loginBody.session.access_token}`,
            "X-Region-Code": loginBody.session.home_region,
          },
        },
      );
      expect(fallbackCanonicalRes.status).toBe(200);

      const ingestRes = await app.request(
        `/v2/ops/users/${loginBody.user.account_id}/posts/ingest-extracted`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source_url: "https://news.ycombinator.com/item?id=424242",
            title: "SQLite Client Sync Post",
            units: [
              {
                unit_id: "u_body",
                unit_kind: "POST_BODY",
                author_label: "op_author",
                is_op: true,
                raw_text: "Main body text for workspace post.",
              },
              {
                unit_id: "u_c1",
                unit_kind: "COMMENT",
                author_label: "commenter_a",
                is_op: false,
                parent_id: "u_body",
                raw_text: "First insightful comment.",
              },
            ],
          }),
        },
      );
      expect(ingestRes.status).toBe(201);

      const listRes = await app.request("/v2/account/posts", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${loginBody.session.access_token}`,
          "X-Region-Code": loginBody.session.home_region,
        },
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        items: Array<{ post_id: string; title: string; estimated_duration_sec: number }>;
      };
      expect(listBody.items.some((item) => item.post_id === addedBody.post.post_id)).toBe(true);
      expect(listBody.items[0]?.estimated_duration_sec).toBeGreaterThan(0);

      const canonicalRes = await app.request(
        `/v2/account/posts/${addedBody.post.post_id}/canonical`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${loginBody.session.access_token}`,
            "X-Region-Code": loginBody.session.home_region,
          },
        },
      );
      expect(canonicalRes.status).toBe(200);
      const canonical = (await canonicalRes.json()) as {
        post_id: string;
        units: Array<{
          unit_id: string;
          author_id: string;
          clean_text: string;
          text_sha256: string;
        }>;
      };
      expect(canonical.units.length).toBeGreaterThanOrEqual(2);
      for (const unit of canonical.units) {
        expect(unit.text_sha256).toBe(
          computeUnitSha256(unit.unit_id, unit.author_id, unit.clean_text),
        );
      }

      const otherRegRes = await app.request("/v2/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "other_isolated@example.com",
          username: "Other",
          password: "test123456",
          home_region: "Global-Region",
        }),
      });
      expect(otherRegRes.status).toBe(201);
      const otherBody = (await otherRegRes.json()) as {
        session: { access_token: string; home_region: string };
      };

      const crossCanonicalRes = await app.request(
        `/v2/account/posts/${addedBody.post.post_id}/canonical`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${otherBody.session.access_token}`,
            "X-Region-Code": otherBody.session.home_region,
          },
        },
      );
      expect(crossCanonicalRes.status).toBe(404);
    });
  });

  it("syncs preferences via PATCH /v2/account/preferences and exposes workbench edits on /v2/account/me", async () => {
    await withTempDir(async (dataDir) => {
      const app = createBffApp({
        deployRegion: "Global-Region",
        dynamicRegionRouting: true,
        dataDir,
        enableOpsRoutes: true,
      });

      const loginRes = await app.request("/v2/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "test_bench@gmail.com", password: "test123456" }),
      });
      const loginBody = (await loginRes.json()) as {
        user: { account_id: string };
        session: { access_token: string; home_region: string };
      };

      const opsPatchRes = await app.request(`/v2/ops/users/${loginBody.user.account_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "Workbench Renamed",
          subscription_tier: "PLUS",
          ios_prefs: {
            language_prefs: {
              target_lang: "en-US",
              passthrough_langs: ["en-US", "ja-JP"],
              per_post_override: "TRANSLATED_ONLY",
            },
            director_prefs: {
              mode: "FIRESIDE",
              density_tier: "DEEP",
              op_must_read: false,
              pitfall_boost: true,
              filter_low_info: false,
            },
          },
        }),
      });
      expect(opsPatchRes.status).toBe(200);

      const meRes = await app.request("/v2/account/me", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${loginBody.session.access_token}`,
          "X-Region-Code": loginBody.session.home_region,
        },
      });
      expect(meRes.status).toBe(200);
      const meBody = (await meRes.json()) as {
        account: { display_name: string; tier: string };
        ios_prefs: {
          language_prefs: { target_lang: string; passthrough_langs: string[] };
          director_prefs: { mode: string; density_tier: string; op_must_read: boolean };
        };
      };
      expect(meBody.account.display_name).toBe("Workbench Renamed");
      expect(meBody.account.tier).toBe("PLUS");
      expect(meBody.ios_prefs.language_prefs.target_lang).toBe("en-US");
      expect(meBody.ios_prefs.director_prefs.mode).toBe("FIRESIDE");

      const invalidPatchRes = await app.request("/v2/account/preferences", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${loginBody.session.access_token}`,
          "X-Region-Code": loginBody.session.home_region,
          "Content-Type": "application/json",
        },
        body: "not-json",
      });
      expect(invalidPatchRes.status).toBe(400);

      const clientPatchRes = await app.request("/v2/account/preferences", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${loginBody.session.access_token}`,
          "X-Region-Code": loginBody.session.home_region,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          language_prefs: {
            target_lang: "ja-JP",
            passthrough_langs: ["ja-JP"],
            per_post_override: "AUTO",
          },
        }),
      });
      expect(clientPatchRes.status).toBe(200);
      const patchedBody = (await clientPatchRes.json()) as {
        ios_prefs: { language_prefs: { target_lang: string } };
      };
      expect(patchedBody.ios_prefs.language_prefs.target_lang).toBe("ja-JP");
    });
  });
});
