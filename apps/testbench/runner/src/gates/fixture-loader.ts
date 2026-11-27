import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type FixtureCategory,
  FixtureCategorySchema,
  type FixtureSourceKind,
  type RecordingRecord,
  RecordingRecordSchema,
  type RegionCode,
  RegionCodeSchema,
} from "@pcr/contracts";
import { load as parseYaml } from "js-yaml";
import {
  type FixtureCountCheckResult,
  type LoadedFixtureItem,
  type V13GatesYaml,
  V13GatesYamlSchema,
  type V13Parameters,
  type V13SuitesYaml,
  V13SuitesYamlSchema,
} from "./types.ts";

const DEFAULT_GIT_REF_SHA = "0000000";

export function resolveEvalsDir(explicit?: string): string {
  if (explicit !== undefined) {
    return explicit;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../evals");
}

export function loadV13EvalConfig(evalsDir = resolveEvalsDir()): {
  readonly gatesConfig: V13GatesYaml;
  readonly suitesConfig: V13SuitesYaml;
} {
  const gatesRaw = fs.readFileSync(path.join(evalsDir, "gates.yaml"), "utf8");
  const suitesRaw = fs.readFileSync(path.join(evalsDir, "suites.yaml"), "utf8");
  return {
    gatesConfig: V13GatesYamlSchema.parse(parseYaml(gatesRaw)),
    suitesConfig: V13SuitesYamlSchema.parse(parseYaml(suitesRaw)),
  };
}

const CATEGORY_DIR_MAP: readonly { readonly dir: string; readonly category: FixtureCategory }[] = [
  { dir: "public", category: "public" },
  { dir: "login-required", category: "login_required" },
  { dir: "cross-lang", category: "cross_lang" },
  { dir: "adversarial", category: "adversarial" },
  { dir: "reply-tree", category: "reply_tree" },
  { dir: "cn-violation", category: "cn_violation" },
  { dir: "site-snapshots", category: "site_snapshots" },
  { dir: "quota", category: "quota" },
  { dir: "billing", category: "billing" },
  { dir: "failover", category: "failover" },
  { dir: "deletion", category: "deletion" },
  { dir: "samples", category: "samples" },
  { dir: "repro", category: "repro" },
];

function collectJsonFilesRecursive(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsonFilesRecursive(full));
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(full);
    }
  }
  return files.sort();
}

function parseSourceKind(raw: unknown): FixtureSourceKind {
  if (raw === "public_verified" || raw === "user_repro" || raw === "synthetic") {
    return raw;
  }
  return "synthetic";
}

function parseRegionCodes(raw: unknown, defaultCategory: FixtureCategory): RegionCode[] {
  if (defaultCategory === "cn_violation") {
    return ["CN-Region"];
  }
  if (!Array.isArray(raw)) {
    return ["CN-Region", "Global-Region"];
  }
  const valid: RegionCode[] = [];
  for (const item of raw) {
    const parsed = RegionCodeSchema.safeParse(item);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return valid.length > 0 ? valid : ["CN-Region", "Global-Region"];
}

function parseTags(raw: unknown, category: FixtureCategory): string[] {
  if (!Array.isArray(raw)) {
    return [category];
  }
  const tags = raw.map((t) => String(t).trim()).filter((t) => t.length > 0 && t.length <= 64);
  return tags.length > 0 ? tags : [category];
}

function parseOptionalInt(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

function parseFixtureFile(filePath: string, defaultCategory: FixtureCategory): LoadedFixtureItem {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  const catParsed = FixtureCategorySchema.safeParse(raw.category);
  const category = catParsed.success ? catParsed.data : defaultCategory;
  const fixtureId =
    typeof raw.fixture_id === "string" && raw.fixture_id.trim().length > 0
      ? raw.fixture_id.trim()
      : path.basename(filePath, ".json");

  return {
    filePath,
    raw,
    summary: {
      fixture_id: fixtureId,
      category,
      source_kind: parseSourceKind(raw.source_kind),
      region_codes: parseRegionCodes(raw.region_codes, category),
      tags: parseTags(raw.tags, category),
      git_ref_sha:
        typeof raw.git_ref_sha === "string" && /^[0-9a-f]{7,40}$/i.test(raw.git_ref_sha)
          ? raw.git_ref_sha
          : DEFAULT_GIT_REF_SHA,
      has_expected_result: raw.expect !== undefined || raw.reference_translations !== undefined,
      expires_at_epoch_ms: parseOptionalInt(raw.expires_at_epoch_ms),
      origin_ticket_id: typeof raw.origin_ticket_id === "string" ? raw.origin_ticket_id : null,
      prod_repro_verified: raw.prod_repro_verified === true,
      read_only: true,
    },
  };
}

export function isReproExpired(item: LoadedFixtureItem, nowEpochMs: number): boolean {
  if (item.summary.category !== "repro") {
    return false;
  }
  const exp = item.summary.expires_at_epoch_ms;
  return exp !== null && exp <= nowEpochMs;
}

function loadCategoryFixtures(params: {
  readonly fixturesRoot: string;
  readonly mapping: { readonly dir: string; readonly category: FixtureCategory };
  readonly regionCode: RegionCode;
  readonly nowEpochMs: number;
  readonly includeExpiredRepro: boolean;
}): LoadedFixtureItem[] {
  if (params.mapping.category === "cn_violation" && params.regionCode === "Global-Region") {
    return [];
  }
  const files = collectJsonFilesRecursive(path.join(params.fixturesRoot, params.mapping.dir));
  const out: LoadedFixtureItem[] = [];
  for (const file of files) {
    const item = parseFixtureFile(file, params.mapping.category);
    const isHiddenCn =
      item.summary.category === "cn_violation" && params.regionCode === "Global-Region";
    const expiredRepro = !params.includeExpiredRepro && isReproExpired(item, params.nowEpochMs);
    if (!isHiddenCn && item.summary.region_codes.includes(params.regionCode) && !expiredRepro) {
      out.push(item);
    }
  }
  return out;
}

export function loadAllFixturesForRegion(params: {
  readonly evalsDir?: string;
  readonly regionCode: RegionCode;
  readonly nowEpochMs: number;
  readonly includeExpiredRepro?: boolean;
}): LoadedFixtureItem[] {
  const evalsDir = resolveEvalsDir(params.evalsDir);
  const fixturesRoot = path.join(evalsDir, "fixtures");
  const loaded: LoadedFixtureItem[] = [];

  for (const mapping of CATEGORY_DIR_MAP) {
    loaded.push(
      ...loadCategoryFixtures({
        fixturesRoot,
        mapping,
        regionCode: params.regionCode,
        nowEpochMs: params.nowEpochMs,
        includeExpiredRepro: params.includeExpiredRepro ?? false,
      }),
    );
  }
  return loaded;
}

export function loadMustFailCanaries(
  evalsDir: string,
  suitesConfig: V13SuitesYaml,
): Record<string, unknown>[] {
  const relPaths = suitesConfig.gate_must_fail_fixtures ?? suitesConfig.shared_must_fail_fixtures;
  return relPaths.map((relPath) => {
    const full = path.join(evalsDir, relPath);
    return JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
  });
}

export function loadRecordingsFromEvals(evalsDir = resolveEvalsDir()): RecordingRecord[] {
  const recDir = path.join(evalsDir, "recordings");
  const files = collectJsonFilesRecursive(recDir);
  return files.map((file) =>
    RecordingRecordSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))),
  );
}

function emptyCategoryCounts(): Record<FixtureCategory, number> {
  return {
    public: 0,
    login_required: 0,
    cross_lang: 0,
    adversarial: 0,
    reply_tree: 0,
    cn_violation: 0,
    quota: 0,
    billing: 0,
    site_snapshots: 0,
    failover: 0,
    deletion: 0,
    samples: 0,
    repro: 0,
  };
}

function checkSiteSnapshotRuleMinimums(
  fixtures: readonly LoadedFixtureItem[],
  minPerRule: number,
  deficits: string[],
): void {
  const byRule = new Map<string, number>();
  for (const item of fixtures) {
    if (item.summary.category !== "site_snapshots") {
      continue;
    }
    const ruleId = typeof item.raw.rule_id === "string" ? item.raw.rule_id : "default";
    byRule.set(ruleId, (byRule.get(ruleId) ?? 0) + 1);
  }
  if (byRule.size === 0) {
    deficits.push(`site_snapshots: 0 rules (expected >= 1 rule with >= ${minPerRule} snapshots)`);
    return;
  }
  for (const [ruleId, count] of byRule.entries()) {
    if (count < minPerRule) {
      deficits.push(`site_snapshots/${ruleId}: ${count} < ${minPerRule}`);
    }
  }
}

export function checkFixtureMinimumCounts(params: {
  readonly fixtures: readonly LoadedFixtureItem[];
  readonly regionCode: RegionCode;
  readonly parameters: V13Parameters;
}): FixtureCountCheckResult {
  const counts = emptyCategoryCounts();
  for (const item of params.fixtures) {
    counts[item.summary.category] += 1;
  }

  const deficits: string[] = [];
  if (counts.adversarial < params.parameters.s_adv_min) {
    deficits.push(`adversarial: ${counts.adversarial} < ${params.parameters.s_adv_min} (S_adv)`);
  }
  if (counts.reply_tree < params.parameters.s_reply_min) {
    deficits.push(`reply_tree: ${counts.reply_tree} < ${params.parameters.s_reply_min} (S_reply)`);
  }
  if (counts.public < params.parameters.s_pub_min) {
    deficits.push(`public: ${counts.public} < ${params.parameters.s_pub_min} (S_pub)`);
  }
  if (params.regionCode === "CN-Region" && counts.cn_violation < params.parameters.s_cn_min) {
    deficits.push(`cn_violation: ${counts.cn_violation} < ${params.parameters.s_cn_min} (S_cn)`);
  }
  checkSiteSnapshotRuleMinimums(params.fixtures, params.parameters.s_site_min, deficits);

  return {
    passed: deficits.length === 0,
    countsByCategory: counts,
    deficits,
  };
}
