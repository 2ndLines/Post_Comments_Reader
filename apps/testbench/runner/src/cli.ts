import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ClientResultsImportRequestSchema,
  type ClientResultsRecord,
  type RegionCode,
} from "@pcr/contracts";
import { fromContractCanonicalUnit } from "@pcr/server/editorial";
import { scrubSecrets } from "@pcr/server/llm-substrate";
import { createTestbenchPipelinePort } from "@pcr/server/ops-ports";
import { PIPELINE_STAGES, type PipelineStage } from "@pcr/server/pipeline";
import {
  type GateSuiteName,
  type RegionAlias,
  runGateSuite,
} from "./analyzers/promptfoo-bridge.ts";
import { evaluateReleaseGates } from "./gates/engine.ts";
import { loadAllFixturesForRegion } from "./gates/fixture-loader.ts";
import { parseJunitClientResultsXml } from "./gates/freshness.ts";
import { resolveEnabledRegions } from "./gates/region-state.ts";
import type { V13GateSuiteReport } from "./gates/types.ts";

export type CliCommandName =
  | "gates"
  | "suite"
  | "fixture"
  | "export-report"
  | "client-results"
  | "gate-status";

export type CliOutputFormat = "json" | "markdown" | "junit";

export interface ParsedGatesCliArgs {
  readonly command: CliCommandName;
  readonly region: RegionAlias;
  readonly suite: GateSuiteName;
  readonly format?: CliOutputFormat;
  readonly v13?: boolean;
  readonly fixtureId?: string;
  readonly stopAt?: PipelineStage;
  readonly gitSha?: string;
  readonly configVersion?: string;
  readonly evalsDir?: string;
  readonly configDir?: string;
  readonly junitPath?: string;
  readonly markdownPath?: string;
  readonly jsonPath?: string;
  readonly outPath?: string;
  readonly clientResultsPath?: string;
  readonly buildNumber?: string;
  readonly clientVersion?: string;
  readonly runnerUrl?: string;
  readonly enabledRegions?: readonly RegionCode[];
  readonly preLaunch?: boolean;
  readonly serverMajor?: boolean;
}

const VALID_COMMANDS: ReadonlySet<string> = new Set([
  "gates",
  "suite",
  "fixture",
  "export-report",
  "client-results",
  "gate-status",
]);
const VALID_REGIONS: ReadonlySet<string> = new Set(["cn", "intl", "cn-region", "global-region"]);
const VALID_SUITES: ReadonlySet<string> = new Set(["smoke", "pr", "nightly", "release"]);
const VALID_FORMATS: ReadonlySet<string> = new Set(["json", "markdown", "junit"]);
const FALLBACK_GIT_SHA = "0000000000000000000000000000000000000000";

function resolveGitHeadSha(): string {
  try {
    const out = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}$/i.test(out) ? out.toLowerCase() : FALLBACK_GIT_SHA;
  } catch {
    return FALLBACK_GIT_SHA;
  }
}

function readFlagValue(argv: readonly string[], index: number, flag: string): string {
  const val = argv[index + 1];
  if (val === undefined || val.startsWith("--")) {
    throw new Error(`Missing value for flag ${flag}`);
  }
  return val.trim();
}

interface MutableCliOptions {
  regionRaw: string;
  suiteRaw: string;
  formatRaw?: CliOutputFormat;
  v13: boolean;
  fixtureId?: string;
  stopAt?: PipelineStage;
  gitSha?: string;
  configVersion?: string;
  evalsDir?: string;
  configDir?: string;
  junitPath?: string;
  markdownPath?: string;
  jsonPath?: string;
  outPath?: string;
  clientResultsPath?: string;
  buildNumber?: string;
  clientVersion?: string;
  runnerUrl?: string;
  enabledRegions?: RegionCode[];
  preLaunch: boolean;
  serverMajor: boolean;
}

const BOOLEAN_FLAGS: Readonly<Record<string, (opts: MutableCliOptions) => void>> = {
  "--v13": (opts) => {
    opts.v13 = true;
  },
  "--pre-launch": (opts) => {
    opts.preLaunch = true;
  },
  "--server-major": (opts) => {
    opts.serverMajor = true;
  },
};

function normalizeRegionToken(raw: string): RegionAlias {
  const lower = raw.toLowerCase();
  return lower === "cn" || lower === "cn-region" ? "cn" : "intl";
}

function toRegionCode(alias: RegionAlias): RegionCode {
  return alias === "cn" ? "CN-Region" : "Global-Region";
}

const VALUE_FLAG_HANDLERS: Readonly<
  Record<string, (opts: MutableCliOptions, value: string) => void>
> = {
  "--region": (opts, v) => {
    opts.regionRaw = v.toLowerCase();
  },
  "--suite": (opts, v) => {
    opts.suiteRaw = v.toLowerCase();
  },
  "--format": (opts, v) => {
    const lower = v.toLowerCase();
    if (!VALID_FORMATS.has(lower)) {
      throw new Error(`Invalid --format "${v}". Expected json, markdown, or junit.`);
    }
    opts.formatRaw = lower as CliOutputFormat;
  },
  "--id": (opts, v) => {
    opts.fixtureId = v;
  },
  "--stop-at": (opts, v) => {
    if (!PIPELINE_STAGES.includes(v as PipelineStage)) {
      throw new Error(`Invalid --stop-at "${v}".`);
    }
    opts.stopAt = v as PipelineStage;
  },
  "--git-sha": (opts, v) => {
    opts.gitSha = v;
  },
  "--commit": (opts, v) => {
    opts.gitSha = v;
  },
  "--config-version": (opts, v) => {
    opts.configVersion = v;
  },
  "--config": (opts, v) => {
    opts.configVersion = v;
  },
  "--evals-dir": (opts, v) => {
    opts.evalsDir = v;
  },
  "--config-dir": (opts, v) => {
    opts.configDir = v;
  },
  "--junit": (opts, v) => {
    opts.junitPath = v;
  },
  "--markdown": (opts, v) => {
    opts.markdownPath = v;
  },
  "--json": (opts, v) => {
    opts.jsonPath = v;
  },
  "--out": (opts, v) => {
    opts.outPath = v;
  },
  "--client-results": (opts, v) => {
    opts.clientResultsPath = v;
  },
  "--build": (opts, v) => {
    opts.buildNumber = v;
  },
  "--version": (opts, v) => {
    opts.clientVersion = v;
  },
  "--runner-url": (opts, v) => {
    opts.runnerUrl = v;
  },
  "--enabled-regions": (opts, v) => {
    opts.enabledRegions = v
      .split(",")
      .map((s) => toRegionCode(normalizeRegionToken(s)))
      .filter((item, idx, arr) => arr.indexOf(item) === idx);
  },
};

function applyCliFlags(argv: readonly string[], opts: MutableCliOptions): void {
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--" || token === undefined) {
      continue;
    }
    const boolHandler = BOOLEAN_FLAGS[token];
    if (boolHandler !== undefined) {
      boolHandler(opts);
      continue;
    }
    const handler = VALUE_FLAG_HANDLERS[token];
    if (handler === undefined) {
      throw new Error(`Unknown CLI argument: ${token}`);
    }
    handler(opts, readFlagValue(argv, i, token));
    i += 1;
  }
}

const OPTIONAL_ARG_COPY_KEYS: readonly (readonly [
  keyof MutableCliOptions,
  keyof ParsedGatesCliArgs,
])[] = [
  ["formatRaw", "format"],
  ["fixtureId", "fixtureId"],
  ["stopAt", "stopAt"],
  ["gitSha", "gitSha"],
  ["configVersion", "configVersion"],
  ["evalsDir", "evalsDir"],
  ["configDir", "configDir"],
  ["junitPath", "junitPath"],
  ["markdownPath", "markdownPath"],
  ["jsonPath", "jsonPath"],
  ["outPath", "outPath"],
  ["clientResultsPath", "clientResultsPath"],
  ["buildNumber", "buildNumber"],
  ["clientVersion", "clientVersion"],
  ["runnerUrl", "runnerUrl"],
  ["enabledRegions", "enabledRegions"],
];

function buildParsedCliArgs(command: CliCommandName, opts: MutableCliOptions): ParsedGatesCliArgs {
  const out: Record<string, unknown> = {
    command,
    region: normalizeRegionToken(opts.regionRaw),
    suite: opts.suiteRaw as GateSuiteName,
  };
  for (const [srcKey, dstKey] of OPTIONAL_ARG_COPY_KEYS) {
    const val = opts[srcKey];
    if (val !== undefined) {
      out[dstKey] = val;
    }
  }
  if (opts.v13) {
    out.v13 = true;
  }
  if (opts.preLaunch) {
    out.preLaunch = true;
  }
  if (opts.serverMajor) {
    out.serverMajor = true;
  }
  return out as unknown as ParsedGatesCliArgs;
}

export function parseCliArgs(argv: readonly string[]): ParsedGatesCliArgs {
  const commandRaw = argv[0] ?? "";
  if (!VALID_COMMANDS.has(commandRaw)) {
    throw new Error(
      `Unsupported command "${commandRaw}". Expected one of: ${[...VALID_COMMANDS].join(", ")}`,
    );
  }

  const opts: MutableCliOptions = {
    regionRaw: "cn",
    suiteRaw: "smoke",
    v13: false,
    preLaunch: false,
    serverMajor: false,
  };
  applyCliFlags(argv, opts);

  if (!VALID_REGIONS.has(opts.regionRaw)) {
    throw new Error(`Invalid --region "${opts.regionRaw}". Expected cn or intl.`);
  }
  if (!VALID_SUITES.has(opts.suiteRaw)) {
    throw new Error(`Invalid --suite "${opts.suiteRaw}". Expected smoke, pr, nightly, or release.`);
  }

  return buildParsedCliArgs(commandRaw as CliCommandName, opts);
}

function buildLegacyGateSummaryOutput(
  report: Awaited<ReturnType<typeof runGateSuite>>,
): Record<string, unknown> {
  return {
    run_id: report.runId,
    suite_id: report.suiteId,
    region: report.region,
    git_sha: report.gitSha,
    config_version: report.configVersion,
    evidence_level: report.evidenceLevel,
    report_sha256: report.reportSha256,
    all_required_gates_passed: report.allRequiredGatesPassed,
    must_fail_canary_count: report.mustFailCanaryCount,
    must_fail_caught_count: report.mustFailCaughtCount,
    must_fail_catch_rate: report.mustFailCatchRate,
    budget_exceeded: report.budgetExceeded,
    cost_micros: report.costMicros,
    duration_ms: report.durationMs,
    attestation_issued: report.attestationJws !== null,
    attestation_sha256: report.attestationSha256,
    gates: report.gates.map((g) => ({
      gate_id: g.gateId,
      required: g.required,
      passed: g.passed,
      metric_value: g.metricValue,
      threshold: g.threshold,
    })),
  };
}

function buildV13GateSummaryJson(report: V13GateSuiteReport): Record<string, unknown> {
  return {
    suite_run_id: report.suiteRunId,
    suite_id: report.suiteName,
    region: report.regionCode,
    git_sha: report.gitSha,
    config_version: report.configVersion,
    evidence_level: report.evidenceMode,
    conclusion: report.conclusion,
    release_allowed: report.releaseAllowed,
    report_sha256: report.reportSha256,
    must_fail_canary_count: report.mustFailTotalCount,
    must_fail_caught_count: report.mustFailCaughtCount,
    blocked_reasons: report.blockedReasons,
    gates: report.gates.map((g) => ({
      gate_id: g.gateId,
      name_zh: g.nameZh,
      conclusion: g.conclusion,
      metric_name: g.metricName,
      metric_value: g.metricValue,
      threshold: g.thresholdValue,
    })),
  };
}

function loadClientResultsFromFile(filePath: string): ClientResultsRecord[] {
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (Array.isArray(parsed)) {
    return parsed as ClientResultsRecord[];
  }
  return [parsed as ClientResultsRecord];
}

function writeOptionalOutputFiles(parsed: ParsedGatesCliArgs, report: V13GateSuiteReport): void {
  if (parsed.junitPath) {
    fs.mkdirSync(path.dirname(parsed.junitPath), { recursive: true });
    fs.writeFileSync(parsed.junitPath, report.junitXml, "utf8");
  }
  if (parsed.markdownPath) {
    fs.mkdirSync(path.dirname(parsed.markdownPath), { recursive: true });
    fs.writeFileSync(parsed.markdownPath, report.markdownSummary, "utf8");
  }
  if (parsed.outPath) {
    fs.mkdirSync(path.dirname(parsed.outPath), { recursive: true });
    const content =
      parsed.format === "junit"
        ? report.junitXml
        : parsed.format === "markdown"
          ? report.markdownSummary
          : JSON.stringify(buildV13GateSummaryJson(report), null, 2);
    fs.writeFileSync(parsed.outPath, content, "utf8");
  }
}

function formatV13Stdout(parsed: ParsedGatesCliArgs, report: V13GateSuiteReport): string {
  if (parsed.format === "junit") {
    return report.junitXml;
  }
  if (parsed.format === "markdown") {
    return report.markdownSummary;
  }
  return JSON.stringify(buildV13GateSummaryJson(report));
}

function mapConclusionToExitCode(conclusion: "pass" | "fail" | "incomplete"): number {
  if (conclusion === "pass") {
    return 0;
  }
  if (conclusion === "incomplete") {
    return 2;
  }
  return 1;
}

async function handleV13GatesOrSuiteCli(
  parsed: ParsedGatesCliArgs,
  io: { readonly writeOut: (line: string) => void },
): Promise<number> {
  const clientResults = parsed.clientResultsPath
    ? loadClientResultsFromFile(parsed.clientResultsPath)
    : undefined;
  const report = await evaluateReleaseGates({
    regionCode: toRegionCode(parsed.region),
    suiteName: parsed.suite,
    gitSha: parsed.gitSha ?? resolveGitHeadSha(),
    ...(parsed.configVersion !== undefined ? { configVersion: parsed.configVersion } : {}),
    ...(parsed.evalsDir !== undefined ? { evalsDir: parsed.evalsDir } : {}),
    ...(parsed.configDir !== undefined ? { configDir: parsed.configDir } : {}),
    ...(clientResults !== undefined ? { clientResults } : {}),
    ...(parsed.enabledRegions !== undefined ? { enabledRegions: parsed.enabledRegions } : {}),
    preLaunch: parsed.preLaunch ?? false,
    serverMajorChange: parsed.serverMajor ?? false,
  });

  writeOptionalOutputFiles(parsed, report);
  io.writeOut(formatV13Stdout(parsed, report));
  return mapConclusionToExitCode(report.conclusion);
}

async function handleFixtureCli(
  parsed: ParsedGatesCliArgs,
  io: { readonly writeOut: (line: string) => void },
): Promise<number> {
  if (!parsed.fixtureId) {
    throw new Error("Missing --id <fixtureId> for fixture command");
  }
  const regionCode = toRegionCode(parsed.region);
  const loaded = loadAllFixturesForRegion({
    ...(parsed.evalsDir !== undefined ? { evalsDir: parsed.evalsDir } : {}),
    regionCode,
    nowEpochMs: Date.now(),
  });
  const match = loaded.find((f) => f.summary.fixture_id === parsed.fixtureId);
  if (!match) {
    io.writeOut(JSON.stringify({ error_code: "RESOURCE_NOT_FOUND", fixture_id: parsed.fixtureId }));
    return 1;
  }

  const unitsRaw = Array.isArray(match.raw.units) ? match.raw.units : [];
  if (unitsRaw.length === 0) {
    io.writeOut(
      JSON.stringify({
        fixture_id: match.summary.fixture_id,
        status: "validated",
        category: match.summary.category,
      }),
    );
    return 0;
  }

  const units = unitsRaw.map((u) =>
    fromContractCanonicalUnit(u as Parameters<typeof fromContractCanonicalUnit>[0]),
  );
  const port = createTestbenchPipelinePort({
    callerSource: "workbench_inspect",
    allowPromptOverride: false,
  });
  const stopAt = match.summary.category === "cn_violation" ? "moderation" : parsed.stopAt;
  const res = await port.run({
    ephemeralTaskId: `tsk_cli_${match.summary.fixture_id}`,
    regionCode,
    postId: match.summary.fixture_id,
    cacheDomain: "PUBLIC",
    languagePrefs: {
      targetLang: regionCode === "CN-Region" ? "zh-CN" : "en-US",
      passthroughLangs: [],
      perPostOverride: "AUTO",
    },
    directorPrefs: {
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
      opMustRead: true,
      pitfallBoost: true,
      filterLowInfo: false,
    },
    units,
    ...(stopAt !== undefined ? { hooks: { stopAt } } : {}),
  });

  const ok =
    match.summary.category === "cn_violation"
      ? res.status === "BLOCKED" && res.synthesizedUtterances.length === 0
      : res.status === "COMPLETED" || res.status === "STOPPED_AT_HOOK";
  io.writeOut(
    JSON.stringify({
      fixture_id: match.summary.fixture_id,
      region_code: regionCode,
      status: res.status,
      stopped_at: res.stoppedAt,
      passed: ok,
    }),
  );
  return ok ? 0 : 1;
}

async function handleClientResultsUploadCli(
  parsed: ParsedGatesCliArgs,
  io: { readonly writeOut: (line: string) => void },
): Promise<number> {
  const now = Date.now();
  let payload: unknown;
  if (parsed.junitPath) {
    const xml = fs.readFileSync(parsed.junitPath, "utf8");
    const gateResults = parseJunitClientResultsXml(xml);
    payload = ClientResultsImportRequestSchema.parse({
      source: "xcode_cloud",
      region_code: toRegionCode(parsed.region),
      app_build_number: parsed.buildNumber ?? "local-build",
      client_bundle_version: parsed.clientVersion ?? "1.0.0",
      git_sha: parsed.gitSha ?? resolveGitHeadSha(),
      executed_at_epoch_ms: now,
      junit_xml: xml,
      gate_results: gateResults,
    });
  } else if (parsed.jsonPath) {
    payload = ClientResultsImportRequestSchema.parse(
      JSON.parse(fs.readFileSync(parsed.jsonPath, "utf8")),
    );
  } else {
    throw new Error("Missing --junit <xmlPath> or --json <jsonPath> for client-results command");
  }

  if (parsed.runnerUrl) {
    const base = parsed.runnerUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/api/v1/client-results`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    io.writeOut(text);
    return res.ok ? 0 : 1;
  }

  io.writeOut(JSON.stringify({ validated: true, client_result_payload: payload }));
  return 0;
}

async function handleGateStatusQueryCli(
  parsed: ParsedGatesCliArgs,
  io: { readonly writeOut: (line: string) => void },
): Promise<number> {
  if (parsed.runnerUrl) {
    const params = new URLSearchParams();
    if (parsed.gitSha) {
      params.set("commit", parsed.gitSha);
    }
    if (parsed.buildNumber) {
      params.set("build", parsed.buildNumber);
    }
    if (parsed.configVersion) {
      params.set("config", parsed.configVersion);
    }
    const base = parsed.runnerUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/api/v1/gate-status?${params.toString()}`);
    const body = (await res.json()) as { overall_conclusion?: "pass" | "fail" | "incomplete" };
    io.writeOut(JSON.stringify(body));
    return mapConclusionToExitCode(body.overall_conclusion ?? "incomplete");
  }

  const enabledRegions = resolveEnabledRegions(parsed.enabledRegions);
  const status = {
    overall_conclusion: "incomplete" as const,
    release_allowed: false,
    enabled_regions: enabledRegions,
    blocked_reasons: ["No attestation store queried without --runner-url"],
  };
  io.writeOut(JSON.stringify(status));
  return 2;
}

function resolveEnvOptional(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

async function runLegacySmokeGates(
  parsed: ParsedGatesCliArgs,
  io: { readonly writeOut: (line: string) => void },
  signingKeyPem: string | undefined,
  signingKeyId: string | undefined,
): Promise<number> {
  const report = await runGateSuite({
    region: parsed.region,
    suite: parsed.suite,
    gitSha: parsed.gitSha ?? resolveGitHeadSha(),
    ...(parsed.configVersion !== undefined ? { configVersion: parsed.configVersion } : {}),
    ...(parsed.evalsDir !== undefined ? { evalsDir: parsed.evalsDir } : {}),
    ...(parsed.configDir !== undefined ? { configDir: parsed.configDir } : {}),
    ...(signingKeyPem !== undefined ? { signingKeyPem } : {}),
    ...(signingKeyId !== undefined ? { signingKeyId } : {}),
  });

  io.writeOut(JSON.stringify(buildLegacyGateSummaryOutput(report)));
  if (report.budgetExceeded) {
    return 2;
  }
  const passed = report.allRequiredGatesPassed && report.mustFailCatchRate === 1;
  return passed ? 0 : 1;
}

export async function runCli(
  argv: readonly string[],
  io: {
    readonly writeOut: (line: string) => void;
    readonly writeErr: (line: string) => void;
  } = {
    writeOut: (line) => process.stdout.write(`${line}\n`),
    writeErr: (line) => process.stderr.write(`${line}\n`),
  },
): Promise<number> {
  const signingKeyPem = resolveEnvOptional("PCR_GATE_SIGNING_KEY_PEM");
  const signingKeyId = resolveEnvOptional("PCR_GATE_SIGNING_KEY_ID");
  const knownSecrets = signingKeyPem !== undefined ? [signingKeyPem] : [];
  try {
    const parsed = parseCliArgs(argv);
    if (parsed.command === "fixture") {
      return await handleFixtureCli(parsed, io);
    }
    if (parsed.command === "client-results") {
      return await handleClientResultsUploadCli(parsed, io);
    }
    if (parsed.command === "gate-status") {
      return await handleGateStatusQueryCli(parsed, io);
    }
    if (
      parsed.command === "suite" ||
      parsed.command === "export-report" ||
      parsed.v13 ||
      parsed.suite !== "smoke" ||
      parsed.format !== undefined ||
      parsed.junitPath !== undefined ||
      parsed.markdownPath !== undefined
    ) {
      return await handleV13GatesOrSuiteCli(parsed, io);
    }
    return await runLegacySmokeGates(parsed, io, signingKeyPem, signingKeyId);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const msg = scrubSecrets(rawMsg, knownSecrets);
    io.writeErr(JSON.stringify({ error_code: "TESTBENCH_CLI_ERROR", message: msg }));
    return 1;
  }
}

function isDirectEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectEntrypoint()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
