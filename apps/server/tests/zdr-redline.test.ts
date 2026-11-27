import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createConvergedBffApp, startConvergedBffServer } from "../src/entry/bff.ts";
import { EditorialContextSchema } from "../src/modules/editorial/index.ts";

const SERVER_SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

function collectTsFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const collected: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collected.push(...collectTsFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      collected.push(full);
    }
  }
  return collected;
}

describe("ZDR identity isolation redlines and pure production BFF route boundary", () => {
  it("contains ZERO userId or user_id identifiers inside editorial/ and llm-substrate/", () => {
    const editorialFiles = collectTsFiles(path.join(SERVER_SRC_DIR, "modules", "editorial"));
    const substrateFiles = collectTsFiles(path.join(SERVER_SRC_DIR, "modules", "llm-substrate"));
    const allFiles = [...editorialFiles, ...substrateFiles];

    expect(allFiles.length).toBeGreaterThan(0);

    const forbiddenPattern = new RegExp(`\\b(?:user${"Id"}|user_${"id"})\\b`);
    const offenders: string[] = [];
    for (const filePath of allFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      if (forbiddenPattern.test(content)) {
        offenders.push(path.relative(SERVER_SRC_DIR, filePath));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("rejects real user identity keys on EditorialContextSchema", () => {
    const payload: Record<string, unknown> = {
      ephemeralTaskId: "tsk_zdr_check_01",
      regionCode: "Global-Region",
      postId: "post_zdr",
      callerSource: "client_stream_plan",
      languagePrefs: { targetLang: "en-US", passthroughLangs: [], perPostOverride: "AUTO" },
      directorPrefs: {
        playbackStyle: "SOLO_RADIO",
        densityTier: "STANDARD",
        opMustRead: true,
        pitfallBoost: true,
        filterLowInfo: true,
      },
      units: [
        {
          unitId: "u1",
          unitKind: "POST_BODY",
          authorId: "op",
          isAnonymous: false,
          parentId: null,
          lineageDegraded: false,
          mediaOnlyType: "NONE",
          upvotes: 1,
          publishedOffsetHours: 0,
          cleanText: "Hello world",
          textSha256: "a".repeat(64),
        },
      ],
    };
    payload[`user${"Id"}`] = "real_user_123";
    expect(EditorialContextSchema.safeParse(payload).success).toBe(false);
  });

  it("returns 200 on /healthz and /readyz and 404 on /v2/ops/* even in development mode", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevOpsFlag = process.env.PCR_ENABLE_OPS_ROUTES;
    process.env.NODE_ENV = "development";
    process.env.PCR_ENABLE_OPS_ROUTES = "1";

    try {
      const app = createConvergedBffApp({ regionCode: "Global-Region" });

      const healthz = await app.request("/healthz");
      expect(healthz.status).toBe(200);
      const readyz = await app.request("/readyz");
      expect(readyz.status).toBe(200);

      for (const opsPath of [
        "/v2/ops/users",
        "/v2/ops/status",
        "/v2/ops/llm/probe",
        "/v2/ops/prompts",
      ]) {
        const res = await app.request(opsPath);
        expect(res.status).toBe(404);
      }
    } finally {
      if (prevNodeEnv === undefined) {
        Reflect.deleteProperty(process.env, "NODE_ENV");
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      if (prevOpsFlag === undefined) {
        Reflect.deleteProperty(process.env, "PCR_ENABLE_OPS_ROUTES");
      } else {
        process.env.PCR_ENABLE_OPS_ROUTES = prevOpsFlag;
      }
    }
  });

  it("reads and validates PCR_DEPLOY_REGION env for /healthz and /readyz", async () => {
    const prevRegion = process.env.PCR_DEPLOY_REGION;
    try {
      process.env.PCR_DEPLOY_REGION = "CN-Region";
      const app = createConvergedBffApp();
      const healthBody = (await (await app.request("/healthz")).json()) as {
        region_code: string;
      };
      const readyBody = (await (await app.request("/readyz")).json()) as {
        region_code: string;
      };
      expect(healthBody.region_code).toBe("CN-Region");
      expect(readyBody.region_code).toBe("CN-Region");

      process.env.PCR_DEPLOY_REGION = "Invalid-Region";
      expect(() => createConvergedBffApp()).toThrow();
    } finally {
      if (prevRegion === undefined) {
        Reflect.deleteProperty(process.env, "PCR_DEPLOY_REGION");
      } else {
        process.env.PCR_DEPLOY_REGION = prevRegion;
      }
    }
  });

  it("starts and gracefully closes converged BFF server on ephemeral port :0", async () => {
    const server = startConvergedBffServer({
      host: "127.0.0.1",
      port: 0,
      regionCode: "CN-Region",
    });
    try {
      await new Promise<void>((resolve, reject) => {
        if (server.listening) {
          resolve();
          return;
        }
        server.once("listening", () => resolve());
        server.once("error", reject);
      });
      const addr = server.address() as AddressInfo;
      expect(addr.port).toBeGreaterThan(0);
      expect(addr.port).not.toBe(8787);

      const healthRes = await fetch(`http://127.0.0.1:${addr.port}/healthz`);
      expect(healthRes.status).toBe(200);
      const body = (await healthRes.json()) as { region_code: string };
      expect(body.region_code).toBe("CN-Region");

      const opsRes = await fetch(`http://127.0.0.1:${addr.port}/v2/ops/status`);
      expect(opsRes.status).toBe(404);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
