import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scrubSecrets } from "@pcr/server/llm-substrate";
import {
  type GateSuiteName,
  type RegionAlias,
  runGateSuite,
} from "./analyzers/promptfoo-bridge.ts";

export interface ParsedGatesCliArgs {
  readonly command: "gates";
  readonly region: RegionAlias;
  readonly suite: GateSuiteName;
  readonly gitSha?: string;
  readonly configVersion?: string;
  readonly evalsDir?: string;
  readonly configDir?: string;
}

const VALID_REGIONS: ReadonlySet<string> = new Set(["cn", "intl"]);
const VALID_SUITES: ReadonlySet<string> = new Set(["smoke", "nightly", "release"]);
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
  gitSha?: string;
  configVersion?: string;
  evalsDir?: string;
  configDir?: string;
}

const FLAG_HANDLERS: Readonly<Record<string, (opts: MutableCliOptions, value: string) => void>> = {
  "--region": (opts, value) => {
    opts.regionRaw = value.toLowerCase();
  },
  "--suite": (opts, value) => {
    opts.suiteRaw = value.toLowerCase();
  },
  "--git-sha": (opts, value) => {
    opts.gitSha = value;
  },
  "--config-version": (opts, value) => {
    opts.configVersion = value;
  },
  "--evals-dir": (opts, value) => {
    opts.evalsDir = value;
  },
  "--config-dir": (opts, value) => {
    opts.configDir = value;
  },
};

function applyCliFlags(argv: readonly string[], opts: MutableCliOptions): void {
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--" || token === undefined) {
      continue;
    }
    const handler = FLAG_HANDLERS[token];
    if (handler === undefined) {
      throw new Error(`Unknown CLI argument: ${token}`);
    }
    handler(opts, readFlagValue(argv, i, token));
    i += 1;
  }
}

export function parseCliArgs(argv: readonly string[]): ParsedGatesCliArgs {
  const command = argv[0];
  if (command !== "gates") {
    throw new Error(`Unsupported command "${String(command ?? "")}". Expected "gates".`);
  }

  const opts: MutableCliOptions = { regionRaw: "cn", suiteRaw: "smoke" };
  applyCliFlags(argv, opts);

  if (!VALID_REGIONS.has(opts.regionRaw)) {
    throw new Error(`Invalid --region "${opts.regionRaw}". Expected cn or intl.`);
  }
  if (!VALID_SUITES.has(opts.suiteRaw)) {
    throw new Error(`Invalid --suite "${opts.suiteRaw}". Expected smoke, nightly, or release.`);
  }

  return {
    command: "gates",
    region: opts.regionRaw as RegionAlias,
    suite: opts.suiteRaw as GateSuiteName,
    ...(opts.gitSha !== undefined ? { gitSha: opts.gitSha } : {}),
    ...(opts.configVersion !== undefined ? { configVersion: opts.configVersion } : {}),
    ...(opts.evalsDir !== undefined ? { evalsDir: opts.evalsDir } : {}),
    ...(opts.configDir !== undefined ? { configDir: opts.configDir } : {}),
  };
}

function buildGateSummaryOutput(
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

function resolveEnvOptional(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw && raw.length > 0 ? raw : undefined;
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

    io.writeOut(JSON.stringify(buildGateSummaryOutput(report)));
    const passed =
      report.allRequiredGatesPassed && !report.budgetExceeded && report.mustFailCatchRate === 1;
    return passed ? 0 : 1;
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
