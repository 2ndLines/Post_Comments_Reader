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
    'contracts/admin/admin_enums.schema.json',
    'contracts/admin/sanitized_log_export.schema.json'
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

  const sqlRaw = checkExists('contracts/encrypted_db_schema.sql');
  if (sqlRaw) {
    const strippedSql = sqlRaw.replace(/--.*$/gm, '');
    if (/cookie/i.test(strippedSql)) {
      errors.push('[SQL_REDLINE] encrypted_db_schema.sql MUST NOT define any cookie storage column/table.');
    }
    if (/screenshot|ocr/i.test(strippedSql)) {
      errors.push('[SQL_REDLINE] encrypted_db_schema.sql MUST NOT define any screenshot/OCR table.');
    }
  }

  const openapiRaw = checkExists('contracts/bff_streams_v2.openapi.yaml');
  if (openapiRaw) {
    if (/custom_prompt|free_prompt|system_prompt/i.test(openapiRaw)) {
      errors.push('[OPENAPI_REDLINE] Free-text prompt fields are strictly prohibited in BFF OpenAPI.');
    }
    if (!openapiRaw.includes('quota_exhausted_handover') || !openapiRaw.includes('resume_cursor')) {
      errors.push('[OPENAPI_MISSING] Must include resume_cursor and quota_exhausted_handover.');
    }
  }

  const protoRaw = checkExists('contracts/internal_orchestrator.proto');
  if (protoRaw) {
    const stripped = protoRaw.replace(/\/\/.*$/gm, '');
    if (/\buser_id\b|\baccount_id\b|\bdevice_id\b/i.test(stripped)) {
      errors.push('[ZDR_REDLINE] internal_orchestrator.proto MUST NOT contain user_id/account_id/device_id.');
    }
  }

  const adminSqlRaw = checkExists('contracts/admin/admin_db_schema.sql');
  if (adminSqlRaw) {
    const strippedAdminSql = adminSqlRaw.replace(/--.*$/gm, '');
    if (/cookie|screenshot|ocr|clean_text|source_url\b/i.test(strippedAdminSql)) {
      errors.push('[ADMIN_SQL_REDLINE] admin_db_schema.sql MUST NOT store cookies, screenshots/OCR, raw post text, or full external URLs.');
    }
    if (
      !strippedAdminSql.includes('trg_admin_audit_no_update') ||
      !strippedAdminSql.includes('trg_admin_audit_no_delete') ||
      !strippedAdminSql.includes('approved_by_admin_id != proposed_by_admin_id')
    ) {
      errors.push('[ADMIN_SQL_INVARIANT] admin_db_schema.sql MUST enforce Append-Only audit triggers and Maker-Checker DDL check.');
    }
  }

  const adminOpenapiRaw = checkExists('contracts/admin/admin_api_v1.openapi.yaml');
  if (adminOpenapiRaw) {
    if (/custom_prompt|free_prompt|system_prompt/i.test(adminOpenapiRaw)) {
      errors.push('[ADMIN_OPENAPI_REDLINE] Free-text prompt fields are strictly prohibited in Admin Console OpenAPI.');
    }
    if (!adminOpenapiRaw.includes('MAKER_CHECKER_VIOLATION') || !adminOpenapiRaw.includes('ADMIN_REGION_MISMATCH')) {
      errors.push('[ADMIN_OPENAPI_MISSING] Must include MAKER_CHECKER_VIOLATION and ADMIN_REGION_MISMATCH error contracts.');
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

function scanProductionSourceFile(rel, gatesConfig) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return;
  const content = fs.readFileSync(full, 'utf8');
  const lines = content.split('\n');
  const isProd = !isTestPath(rel);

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

    if (rel.startsWith('backend-orchestrator/src/') && !line.trim().startsWith('#')) {
      if (/\buser_id\b/.test(line)) {
        errors.push(`[ZDR_UID_LEAK] ${rel}:${lineNo} AI Orchestrator must never reference real "user_id"`);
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
  });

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
  const bffDockerfilePath = path.join(ROOT, 'backend-bff/Dockerfile');
  if (fs.existsSync(bffDockerfilePath)) {
    const bffDockerRaw = fs.readFileSync(bffDockerfilePath, 'utf8');
    if (!/\bNODE_ENV=production\b/.test(bffDockerRaw)) {
      errors.push('[DOCKER_PROD_ISOLATION] backend-bff/Dockerfile MUST default to NODE_ENV=production.');
    }
    if (!/\bPCR_ENABLE_OPS_ROUTES=0\b/.test(bffDockerRaw)) {
      errors.push('[DOCKER_PROD_ISOLATION] backend-bff/Dockerfile MUST default to PCR_ENABLE_OPS_ROUTES=0.');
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
    if (/\.(swift|ts|tsx|py|js|mjs)$/.test(rel)) {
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
    const sourceFiles = [
      ...walkFiles('ios'),
      ...walkFiles('packages/canonical-spec/src'),
      ...walkFiles('packages/contracts/src'),
      ...walkFiles('packages/config-schema/src'),
      ...walkFiles('packages/ui/src'),
      ...walkFiles('apps/server/src'),
      ...walkFiles('apps/admin-web/src'),
      ...walkFiles('apps/testbench/runner/src'),
      ...walkFiles('apps/testbench/web/src'),
      ...walkFiles('backend-bff/src'),
      ...walkFiles('backend-orchestrator/src'),
      ...walkFiles('admin-console/server/src'),
      ...walkFiles('admin-console/web/src'),
      ...walkFiles('tools/workbench/web/src')
    ];

    for (const rel of sourceFiles) {
      scanProductionSourceFile(rel, gatesConfig);
    }

    const testAndEvalFiles = [
      ...walkFiles('ios/Tests', /\.swift$/),
      ...walkFiles('packages/canonical-spec/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('packages/contracts/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('packages/config-schema/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('packages/tooling/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('packages/ui/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('apps/server/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('apps/admin-web/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('apps/testbench/runner/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('apps/testbench/web/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('backend-bff/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('backend-orchestrator/tests', /\.py$/),
      ...walkFiles('admin-console/server/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('admin-console/web/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('tools/workbench/web/tests', /\.(ts|tsx|js|mjs)$/),
      ...walkFiles('eval', /\.(mjs|ts)$/),
      ...walkFiles('evals', /\.(mjs|ts)$/)
    ];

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
