#!/usr/bin/env node
/**
 * Deterministic Contract & Architecture Redline Scanner (PRD v2.5 / SDD v2.6).
 * Zero external npm dependencies required — runs directly on Node.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contractsOnly = process.argv.includes('--contracts-only');
const errors = [];

function checkExists(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`[MISSING_CONTRACT] Required contract file missing: ${relPath}`);
    return null;
  }
  return fs.readFileSync(full, 'utf8');
}

// 1. Validate required layered contract files
const jsonContracts = [
  'contracts/domain_enums.schema.json',
  'contracts/canonical_unit.schema.json',
  'contracts/runtime_params.schema.json',
  'contracts/runtime_params.default.json',
  'contracts/inbox_envelope.schema.json',
  'contracts/golden_eval_suite.schema.json',
  'contracts/slo_gates_config.json'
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
  if (/cookie/i.test(sqlRaw.replace(/--.*$/gm, ''))) {
    errors.push('[SQL_REDLINE] encrypted_db_schema.sql MUST NOT define any cookie storage column/table.');
  }
  if (/screenshot|ocr/i.test(sqlRaw.replace(/--.*$/gm, ''))) {
    errors.push('[SQL_REDLINE] encrypted_db_schema.sql MUST NOT define any screenshot/OCR table.');
  }
}

const openapiRaw = checkExists('contracts/bff_streams_v2.openapi.yaml');
if (openapiRaw) {
  if (/custom_prompt|free_prompt|system_prompt/i.test(openapiRaw)) {
    errors.push('[OPENAPI_REDLINE] Free-text prompt fields are strictly prohibited in BFF OpenAPI.');
  }
  if (!openapiRaw.includes('quota_exhausted_handover') || !openapiRaw.includes('resume_cursor')) {
    errors.push('[OPENAPI_MISSING] Must include SDD v2.6 resume_cursor and quota_exhausted_handover.');
  }
}

const protoRaw = checkExists('contracts/internal_orchestrator.proto');
if (protoRaw) {
  const stripped = protoRaw.replace(/\/\/.*$/gm, '');
  if (/\buser_id\b|\baccount_id\b|\bdevice_id\b/i.test(stripped)) {
    errors.push('[ZDR_REDLINE] internal_orchestrator.proto MUST NOT contain user_id/account_id/device_id.');
  }
}

if (!contractsOnly && gatesConfig) {
  const walkFiles = (dirRel) => {
    const dirFull = path.join(ROOT, dirRel);
    if (!fs.existsSync(dirFull)) return [];
    const results = [];
    for (const entry of fs.readdirSync(dirFull, { withFileTypes: true })) {
      if (['node_modules', '.venv', 'DerivedData', 'build', '.build', '.wrangler', 'dist'].includes(entry.name)) {
        continue;
      }
      const subRel = path.join(dirRel, entry.name);
      if (entry.isDirectory()) {
        results.push(...walkFiles(subRel));
      } else if (/\.(swift|ts|tsx|py)$/.test(entry.name)) {
        results.push(subRel);
      }
    }
    return results;
  };

  const sourceFiles = [
    ...walkFiles('ios'),
    ...walkFiles('backend-bff/src'),
    ...walkFiles('backend-orchestrator/src')
  ];

  const bannedUiWords = gatesConfig.architecture_forbidden_patterns?.banned_ui_platform_jargon ?? [];
  const extBannedImports = gatesConfig.architecture_forbidden_patterns?.share_extension_banned_imports ?? [];
  const outOfScopeIds = gatesConfig.architecture_forbidden_patterns?.out_of_scope_banned_identifiers ?? [];

  for (const rel of sourceFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = content.split('\n');

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      // Check out-of-scope OCR identifiers across all production source files
      for (const bannedId of outOfScopeIds) {
        if (line.includes(bannedId)) {
          errors.push(`[OUT_OF_SCOPE_OCR] ${rel}:${lineNo} contains prohibited identifier "${bannedId}"`);
        }
      }

      // Check ShareExtension sandbox bans
      if (rel.startsWith('ios/ShareExtension/')) {
        for (const badImp of extBannedImports) {
          if (line.trim().startsWith(badImp)) {
            errors.push(`[SHARE_EXT_SANDBOX] ${rel}:${lineNo} prohibited import "${badImp}" (risks >15MB or 0xdead10cc)`);
          }
        }
      }

      // Check ZDR identity isolation inside AI orchestrator
      if (rel.startsWith('backend-orchestrator/src/') && !line.trim().startsWith('#')) {
        if (/\buser_id\b/.test(line)) {
          errors.push(`[ZDR_UID_LEAK] ${rel}:${lineNo} AI Orchestrator must never reference real "user_id"`);
        }
      }

      // Check UI platform vanity jargon in non-test source files
      if (!rel.includes('Test') && !rel.includes('test_')) {
        for (const word of bannedUiWords) {
          if (line.includes(word)) {
            errors.push(`[UI_JARGON_REDLINE] ${rel}:${lineNo} contains prohibited platform metric/floor term "${word}"`);
          }
        }
      }
    });
  }
}

if (errors.length > 0) {
  console.error('Redline & Contract Gate FAILED:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
} else {
  console.log(contractsOnly ? 'Contracts validation PASSED.' : 'Contracts & Architecture Redline scan PASSED.');
}
