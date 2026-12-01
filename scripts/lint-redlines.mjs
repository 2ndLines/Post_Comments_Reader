#!/usr/bin/env node
/**
 * Deterministic Contract & Architecture Redline Scanner (Converged Monorepo v2.9+).
 * Zero external npm dependencies required — runs directly on Node.js.
 * Supports full repository scan, `--contracts-only`, and fast incremental `--files <rel1,rel2>`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contractsOnly = process.argv.includes('--contracts-only');
const filesArgIdx = process.argv.indexOf('--files');
const explicitFiles =
  filesArgIdx >= 0 && process.argv[filesArgIdx + 1] && !process.argv[filesArgIdx + 1].startsWith('--')
    ? process.argv[filesArgIdx + 1]
        .split(',')
        .map((s) => s.trim().replace(/\\/g, '/'))
        .filter(Boolean)
    : null;

const errors = [];

function checkExists(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`[MISSING_CONTRACT] Required contract file missing: ${relPath}`);
    return null;
  }
  return fs.readFileSync(full, 'utf8');
}

function loadGatesConfig() {
  const full = path.join(ROOT, 'contracts/slo_gates_config.json');
  if (!fs.existsSync(full)) return null;
  try {
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (e) {
    errors.push(`[INVALID_JSON] contracts/slo_gates_config.json: ${e.message}`);
    return null;
  }
}

function validateAllContracts() {
  const jsonContracts = [
    'contracts/domain_enums.schema.json',
    'contracts/canonical_unit.schema.json',
    'contracts/runtime_params.schema.json',
    'contracts/runtime_params.default.json',
    'contracts/inbox_envelope.schema.json',
    'contracts/golden_eval_suite.schema.json',
    'contracts/slo_gates_config.json',
    'contracts/admin/admin_enums.schema.json'
  ];

  let gatesConfig = null;
  for (const rel of jsonContracts) {
    const raw = checkExists(rel);
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw);
        if (rel === 'contracts/slo_gates_config.json') gatesConfig = parsed;
      } catch (e) {
        errors.push(`[INVALID_JSON] ${rel}: ${e.message}`);
      }
    }
  }

  // SQL redlines run against what actually builds the database: the Drizzle migrations and the
  // schema they are generated from (D-J). The former contracts/*.sql copies were never executed.
  const sqlSources = [
    ...fs
      .readdirSync(path.join(ROOT, 'apps/server/drizzle'))
      .filter((name) => name.endsWith('.sql'))
      .map((name) => `apps/server/drizzle/${name}`),
    'apps/server/src/platform/db/schema.ts',
  ];
  for (const rel of sqlSources) {
    const raw = checkExists(rel);
    if (!raw) continue;
    const stripped = raw.replace(/--.*$/gm, '').replace(/\/\/.*$/gm, '');
    if (/cookie/i.test(stripped)) {
      errors.push(`[SQL_REDLINE] ${rel} MUST NOT define any cookie storage column/table.`);
    }
    if (/screenshot|\bocr\b/i.test(stripped)) {
      errors.push(`[SQL_REDLINE] ${rel} MUST NOT define any screenshot/OCR table.`);
    }
    if (/\bclean_text\b|\bsource_url\b/i.test(stripped)) {
      errors.push(`[SQL_REDLINE] ${rel} MUST NOT persist raw post/comment text or full external URLs.`);
    }
  }

  const grantsRaw = checkExists('apps/server/drizzle/0002_roles_and_grants.sql');
  if (grantsRaw && !/REVOKE UPDATE, DELETE, TRUNCATE ON TABLE admin_audit_log FROM admin_limited/.test(grantsRaw)) {
    errors.push('[ADMIN_SQL_INVARIANT] admin_audit_log MUST stay append-only for admin_limited (REVOKE UPDATE, DELETE, TRUNCATE).');
  }

  const openapiRaw = checkExists('packages/contracts/generated/converged-v3.openapi.json');
  if (openapiRaw) {
    if (/custom_prompt|free_prompt|system_prompt/i.test(openapiRaw)) {
      errors.push('[OPENAPI_REDLINE] Free-text prompt fields are strictly prohibited in the generated OpenAPI.');
    }
    for (const token of ['quota_exhausted_handover', 'resume_cursor', 'MAKER_CHECKER_VIOLATION', 'ADMIN_REGION_MISMATCH']) {
      if (!openapiRaw.includes(token)) {
        errors.push(`[OPENAPI_MISSING] Generated OpenAPI must include ${token}.`);
      }
    }
  }

  return gatesConfig;
}

const ESCAPE_HATCH_MATCHERS = [
  /@ts-ignore\b/,
  /@ts-expect-error\b/,
  /@ts-nocheck\b/,
  /\bbiome-ignore\b/,
  /\beslint-disable\b/,
  /#\s*type:\s*ignore\b/,
  /#\s*noqa\b/,
  /\bpragma:\s*no\s+cover\b/,
  /\bswiftlint:disable\b/
];

const TEST_ESCAPE_HATCH_MATCHERS = [
  /(?:\/\/|\/\*|\*)\s*@ts-(?:ignore|expect-error|nocheck)\b/,
  /(?:\/\/|\/\*|\*)\s*biome-ignore\b/,
  /(?:\/\/|\/\*|\*)\s*eslint-disable\b/,
  /(?:\/\/|\/\*|\*)\s*swiftlint:disable\b/,
  /#\s*(?:type:\s*ignore|noqa|pragma:\s*no\s+cover)\b/
];

const BARE_EMPTY_CATCH_RE = /\bcatch\b(?:\s*\([^)]*\))?\s*\{\s*\}/g;

function hasAdjacentComment(lines, lineIdx) {
  for (let i = lineIdx - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.endsWith('*/');
  }
  return false;
}

function scanBareEmptyCatch(rel, content, lines) {
  if (!/\.(swift|ts|tsx|js|mjs)$/.test(rel)) return;
  for (const match of content.matchAll(BARE_EMPTY_CATCH_RE)) {
    const lineIdx = content.slice(0, match.index).split('\n').length - 1;
    const lineText = lines[lineIdx] ?? '';
    const trimmed = lineText.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
    if (hasAdjacentComment(lines, lineIdx)) continue;
    errors.push(
      `[EMPTY_CATCH_REDLINE] ${rel}:${lineIdx + 1} bare empty catch {} without error handling or explanatory comment is prohibited`
    );
  }
}

const SKIP_FOCUS_MATCHERS = [
  /\.\s*(skip|only|todo)\s*\(/,
  /\b(xit|xdescribe|fit|fdescribe)\s*\(/,
  /\bpytest\.mark\.(skip|skipif|xfail)\b/,
  /\bpytest\.skip\s*\(/,
  /\bXCTSkip\b/
];

function isTestPath(rel) {
  return (
    rel.startsWith('ios/Tests/') ||
    /(?:^|\/)tests\//.test(rel) ||
    rel.startsWith('eval/') ||
    rel.startsWith('evals/') ||
    /\.(?:test|spec)\.(?:ts|tsx|js|mjs)$/.test(rel) ||
    /(?:^|\/)test_[^/]+\.py$/.test(rel) ||
    /Tests\.swift$/.test(rel)
  );
}

function isUnitTestFile(rel) {
  return (
    /\.(test|spec)\.(ts|tsx|js|mjs)$/.test(rel) ||
    /(?:^|\/)test_[^/]+\.py$/.test(rel) ||
    /Tests\.swift$/.test(rel)
  );
}

function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

// Operations served by the generated Swift client (D-I) must not be called through hand-built
// `ConvergedApiRoute` requests (ios/AGENTS.md). Source of truth: the iOS OpenAPI subset.
let iosGeneratedRouteCases = null;
function generatedIosRouteCases() {
  if (iosGeneratedRouteCases !== null) return iosGeneratedRouteCases;
  iosGeneratedRouteCases = new Set();
  const raw = checkExists('ios/ConvergedAPI/openapi.json');
  if (!raw) return iosGeneratedRouteCases;
  for (const item of Object.values(JSON.parse(raw).paths ?? {})) {
    for (const operation of Object.values(item)) {
      const parts = String(operation.operationId ?? '').split('_');
      const camel = parts[0] + parts.slice(1).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
      iosGeneratedRouteCases.add(camel);
    }
  }
  return iosGeneratedRouteCases;
}

function checkIosGeneratedRoutes(rel, lines) {
  if (!rel.startsWith('ios/App/') || !rel.endsWith('.swift')) return;
  const cases = generatedIosRouteCases();
  lines.forEach((line, index) => {
    if (line.trim().startsWith('//')) return;
    for (const match of line.matchAll(/ConvergedApiRoute\.([A-Za-z0-9]+)/g)) {
      if (cases.has(match[1])) {
        errors.push(
          `[IOS_GENERATED_ROUTE] ${rel}:${index + 1} ConvergedApiRoute.${match[1]} is served by the generated client; call it through makeConvergedAPIClient instead.`
        );
      }
    }
  });
}

function scanProductionSourceFile(rel, gatesConfig) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return;
  const content = fs.readFileSync(full, 'utf8');
  const lines = content.split('\n');
  const isProd = !isTestPath(rel);
  checkIosGeneratedRoutes(rel, lines);
  scanBareEmptyCatch(rel, content, lines);

  const bannedUiWords = gatesConfig?.architecture_forbidden_patterns?.banned_ui_platform_jargon ?? [];
  const extBannedImports = gatesConfig?.architecture_forbidden_patterns?.share_extension_banned_imports ?? [];
  const outOfScopeIds = gatesConfig?.architecture_forbidden_patterns?.out_of_scope_banned_identifiers ?? [];

  if (rel === 'apps/server/src/entry/bff.ts') {
    const stripped = stripJsComments(content);
    if (/\/v2\/ops\b/.test(stripped)) {
      errors.push(`[BFF_OPS_ROUTE_LEAK] ${rel} MUST NOT register or reference /v2/ops routes in production BFF entrypoint.`);
    }
  }

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    for (const bannedId of outOfScopeIds) {
      if (line.includes(bannedId)) {
        errors.push(`[OUT_OF_SCOPE_OCR] ${rel}:${lineNo} contains prohibited identifier "${bannedId}"`);
      }
    }

    if (rel.startsWith('ios/ShareExtension/')) {
      for (const badImp of extBannedImports) {
        if (line.trim().startsWith(badImp)) {
          errors.push(`[SHARE_EXT_SANDBOX] ${rel}:${lineNo} prohibited import "${badImp}" (risks >15MB or 0xdead10cc)`);
        }
      }
    }

    if (
      (rel.startsWith('apps/server/src/modules/editorial/') ||
        rel.startsWith('apps/server/src/modules/llm-substrate/') ||
        rel.startsWith('apps/server/src/modules/tts-substrate/')) &&
      !line.trim().startsWith('//') &&
      /\b(?:userId|user_id)\b/.test(line)
    ) {
      errors.push(`[ZDR_UID_LEAK] ${rel}:${lineNo} Editorial/LLM/TTS substrate must never reference real "userId" or "user_id"`);
    }

    if (isProd) {
      for (const word of bannedUiWords) {
        if (line.includes(word)) {
          errors.push(`[UI_JARGON_REDLINE] ${rel}:${lineNo} contains prohibited platform metric/floor term "${word}"`);
        }
      }
      for (const matcher of ESCAPE_HATCH_MATCHERS) {
        if (matcher.test(line)) {
          errors.push(`[ESCAPE_HATCH_BAN] ${rel}:${lineNo} contains prohibited suppression marker "${matcher.source}"`);
        }
      }
    }
  });
}

function scanTestOrEvalFile(rel) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return;
  const content = fs.readFileSync(full, 'utf8');
  const lines = content.split('\n');

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    for (const matcher of SKIP_FOCUS_MATCHERS) {
      if (matcher.test(line)) {
        errors.push(`[TEST_SKIP_OR_FOCUS_REDLINE] ${rel}:${lineNo} contains prohibited test skip/focus marker (${matcher.source})`);
      }
    }
    for (const matcher of TEST_ESCAPE_HATCH_MATCHERS) {
      if (matcher.test(line)) {
        errors.push(`[TEST_ESCAPE_HATCH_BAN] ${rel}:${lineNo} contains prohibited suppression comment (${matcher.source})`);
      }
    }
  });
  scanBareEmptyCatch(rel, content, lines);

  if (isUnitTestFile(rel)) {
    const hasAssertion =
      /(\bexpect\s*\(|#expect\s*\(|#require\s*\(|\bassert\b|\bassertCondition\s*\(|\bpytest\.raises\s*\(|\bXCTAssert)/.test(
        content
      );
    if (!hasAssertion) {
      errors.push(`[VACUOUS_TEST_REDLINE] ${rel} contains zero assertions (empty/rubber-stamp test prohibited)`);
    }
  }
}

function walkFiles(dirRel, extRegex = /\.(swift|ts|tsx|py)$/) {
  const dirFull = path.join(ROOT, dirRel);
  if (!fs.existsSync(dirFull)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirFull, { withFileTypes: true })) {
    if (['node_modules', '.venv', 'DerivedData', 'build', '.build', '.wrangler', 'dist', '.turbo'].includes(entry.name)) {
      continue;
    }
    const subRel = path.join(dirRel, entry.name).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      results.push(...walkFiles(subRel, extRegex));
    } else if (extRegex.test(entry.name)) {
      results.push(subRel);
    }
  }
  return results;
}

function validateDockerAndExtensionInvariants() {
  // Production image: the runtime stage (after the last FROM) must default to production and must
  // never bake in debug / ops / local switches. (Previously pointed at the removed backend-bff/
  // Dockerfile, so it silently checked nothing.)
  const serverDockerfilePath = path.join(ROOT, 'apps/server/Dockerfile');
  if (!fs.existsSync(serverDockerfilePath)) {
    errors.push('[DOCKER_PROD_ISOLATION] apps/server/Dockerfile is missing.');
  } else {
    const dockerRaw = fs.readFileSync(serverDockerfilePath, 'utf8');
    const runtimeStage = dockerRaw.slice(dockerRaw.lastIndexOf('\nFROM '));
    if (!/\bNODE_ENV=production\b/.test(runtimeStage)) {
      errors.push('[DOCKER_PROD_ISOLATION] apps/server/Dockerfile runtime stage MUST set NODE_ENV=production.');
    }
    for (const banned of [
      /\bPCR_ENABLE_OPS_ROUTES=1\b/,
      /\bPCR_ENABLE_DEBUG_PASSWORD_LOGIN=1\b/,
      /\bPCR_DEV_SEED_ACCOUNTS=1\b/,
      /\bPCR_DEV_EXPOSE_EMAIL_CODE=1\b/,
      /\bAPP_ENV=local\b/
    ]) {
      if (banned.test(dockerRaw)) {
        errors.push(`[DOCKER_PROD_ISOLATION] apps/server/Dockerfile must not set ${banned.source.replace(/\\b/g, '')}.`);
      }
    }
  }

  const composePath = path.join(ROOT, 'docker-compose.yml');
  if (fs.existsSync(composePath)) {
    const composeLines = fs.readFileSync(composePath, 'utf8').split(/\r?\n/);
    for (const devOnlySvc of ['workbench-web', 'testbench-runner', 'testbench-web']) {
      const svcIdx = composeLines.findIndex((line) => new RegExp(`^  ${devOnlySvc}:\\s*$`).test(line));
      if (svcIdx >= 0) {
        let endIdx = composeLines.length;
        for (let i = svcIdx + 1; i < composeLines.length; i += 1) {
          if (/^(?:  [a-zA-Z0-9_-]+:|\S)/.test(composeLines[i])) {
            endIdx = i;
            break;
          }
        }
        const svcBlock = composeLines.slice(svcIdx, endIdx).join('\n');
        if (!/profiles:\s*(?:\[\s*["']?dev["']?\s*\]|\n\s+-\s+["']?dev["']?)/.test(svcBlock)) {
          errors.push(`[DOCKER_PROD_ISOLATION] docker-compose.yml ${devOnlySvc} MUST be restricted to profiles: ["dev"].`);
        }
      }
    }
  }

  const extManifestPath = path.join(ROOT, 'tools/workbench/extension/manifest.json');
  if (fs.existsSync(extManifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(extManifestPath, 'utf8'));
      if (!parsed.manifest_version || !parsed.name) {
        errors.push('[EXTENSION_MANIFEST] tools/workbench/extension/manifest.json missing manifest_version or name.');
      }
    } catch (e) {
      errors.push(`[EXTENSION_MANIFEST] tools/workbench/extension/manifest.json invalid JSON: ${e.message}`);
    }
  }
}

// Single source for what the redline gate scans, shared by the full scan and `--files` mode.
const PRODUCTION_SOURCE_ROOTS = [
  'ios',
  'packages/canonical-spec/src',
  'packages/contracts/src',
  'packages/config-schema/src',
  'packages/ui/src',
  'apps/server/src',
  'apps/admin-web/src',
  'apps/testbench/runner/src',
  'apps/testbench/web/src'
];
const TEST_AND_EVAL_ROOTS = [
  ['ios/Tests', /\.swift$/],
  ['packages/canonical-spec/tests', /\.(ts|tsx|js|mjs)$/],
  ['packages/contracts/tests', /\.(ts|tsx|js|mjs)$/],
  ['packages/config-schema/tests', /\.(ts|tsx|js|mjs)$/],
  ['packages/tooling/tests', /\.(ts|tsx|js|mjs)$/],
  ['packages/ui/tests', /\.(ts|tsx|js|mjs)$/],
  ['apps/server/tests', /\.(ts|tsx|js|mjs)$/],
  ['apps/admin-web/tests', /\.(ts|tsx|js|mjs)$/],
  ['apps/testbench/runner/tests', /\.(ts|tsx|js|mjs)$/],
  ['apps/testbench/web/tests', /\.(ts|tsx|js|mjs)$/],
  ['eval', /\.(mjs|ts)$/],
  ['evals', /\.(mjs|ts)$/]
];
const SCAN_ROOTS = [...PRODUCTION_SOURCE_ROOTS, ...TEST_AND_EVAL_ROOTS.map(([root]) => root)];

if (explicitFiles !== null) {
  const gatesConfig = loadGatesConfig();
  const touchedContracts = explicitFiles.some((f) => f.startsWith('contracts/'));
  if (touchedContracts) {
    validateAllContracts();
  }
  const touchedInfra = explicitFiles.some(
    (f) => f === 'docker-compose.yml' || f.endsWith('Dockerfile') || f === 'tools/workbench/extension/manifest.json'
  );
  if (touchedInfra) {
    validateDockerAndExtensionInvariants();
  }
  for (const rel of explicitFiles) {
    // Same scope as the full scan: files outside the scanned roots (e.g. scripts/, which must
    // spell out banned identifiers in order to block them) are not redline subjects.
    const inScope = SCAN_ROOTS.some((root) => rel === root || rel.startsWith(`${root}/`));
    if (inScope && /\.(swift|ts|tsx|py|js|mjs)$/.test(rel)) {
      if (isTestPath(rel)) {
        scanTestOrEvalFile(rel);
      } else {
        scanProductionSourceFile(rel, gatesConfig);
      }
    }
  }
} else {
  const gatesConfig = validateAllContracts();
  if (!contractsOnly && gatesConfig) {
    const sourceFiles = PRODUCTION_SOURCE_ROOTS.flatMap((root) => walkFiles(root));

    for (const rel of sourceFiles) {
      scanProductionSourceFile(rel, gatesConfig);
    }

    const testAndEvalFiles = TEST_AND_EVAL_ROOTS.flatMap(([root, extRegex]) => walkFiles(root, extRegex));

    validateDockerAndExtensionInvariants();

    for (const rel of testAndEvalFiles) {
      scanTestOrEvalFile(rel);
    }
  }
}

if (errors.length > 0) {
  console.error('Redline & Contract Gate FAILED:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
} else {
  console.log(
    contractsOnly
      ? 'Contracts validation PASSED.'
      : explicitFiles !== null
        ? `Incremental Redline scan PASSED (${explicitFiles.length} file(s)).`
        : 'Contracts & Architecture Redline scan PASSED.'
  );
}
