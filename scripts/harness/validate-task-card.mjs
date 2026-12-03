#!/usr/bin/env node
/**
 * Deterministic Unattended Task Card Admission Validator (B-INT-01).
 * Rejects ambiguous, unverified, or out-of-bounds task cards before launching any unattended agent.
 *
 * Usage:
 *   node scripts/harness/validate-task-card.mjs <path/to/task_card.json> [--repo <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveCardSkills } from '../lib/unattended-skills.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TASK_ID_RE = /^[a-z0-9][a-z0-9-_]{2,63}$/;
const VALID_TYPES = new Set(['maintenance', 'locked_feature']);
const FORBIDDEN_CMD_PATTERNS = [
  /--no-verify\b/,
  /--passWithNoTests\b/,
  /\bHUSKY=0\b/,
  /\bgit\s+push\b/,
  /\bunlock-referee\b/,
  /\bPCR_ALLOW_REFEREE_EDIT\b/
];
const PROTECTED_PREFIXES = [
  'contracts/',
  'scripts/harness/',
  '.githooks/',
  '.claude/rules/harness/'
];
const PROTECTED_EXACT = new Set([
  'scripts/lint-redlines.mjs',
  'scripts/verify-test-guardrails.mjs',
  'scripts/guardrails/baseline.json',
  'scripts/run-worktree-fast-gate.mjs',
  'scripts/verify-api-route-alignment.mjs',
  'scripts/verify-worktree-deliverable.mjs',
  'scripts/claude-code-hook.mjs',
  'scripts/referee-unlock-token.mjs',
  '.claude/settings.json',
  '.agents/hooks.json',
  '.agents/harness/risk-map.json',
  'AGENTS.md',
  'CLAUDE.md',
  'biome.json',
  'ios/.swiftlint.yml'
]);

function normalizeRel(p) {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function touchesProtectedRefereePath(relPath) {
  const norm = normalizeRel(relPath);
  if (!norm || norm === '*' || norm === '.' || norm.startsWith('..') || path.isAbsolute(norm)) {
    return true;
  }
  if (PROTECTED_EXACT.has(norm)) return true;
  for (const exact of PROTECTED_EXACT) {
    if (norm.endsWith('/') && exact.startsWith(norm)) return true;
  }
  for (const prefix of PROTECTED_PREFIXES) {
    const bare = prefix.slice(0, -1);
    if (norm === bare || norm.startsWith(prefix) || (norm.endsWith('/') && prefix.startsWith(norm))) {
      return true;
    }
  }
  return false;
}

function validateDependsOn(dependsOn, taskId, errors) {
  if (dependsOn === undefined) return;
  if (!Array.isArray(dependsOn)) {
    errors.push('TASK_DEPENDS_ON_INVALID: depends_on must be an array of task_id strings');
    return;
  }
  const seen = new Set();
  for (const dep of dependsOn) {
    if (typeof dep !== 'string' || !TASK_ID_RE.test(dep)) {
      errors.push(`TASK_DEPENDS_ON_INVALID: dependency "${String(dep)}" is not a valid task_id`);
      continue;
    }
    if (dep === taskId) {
      errors.push(`TASK_DEPENDS_ON_SELF: task "${taskId}" cannot depend on itself`);
      continue;
    }
    if (seen.has(dep)) {
      errors.push(`TASK_DEPENDS_ON_DUPLICATE: duplicate dependency "${dep}"`);
      continue;
    }
    seen.add(dep);
  }
}

function validatePriority(priority, errors) {
  if (priority === undefined) return;
  if (!Number.isSafeInteger(priority)) {
    errors.push('TASK_PRIORITY_INVALID: priority must be a safe integer');
  }
}

function validateBudgets(budgets, errors) {
  if (budgets === undefined) return;
  if (!budgets || typeof budgets !== 'object' || Array.isArray(budgets)) {
    errors.push('TASK_BUDGETS_INVALID: budgets must be an object');
    return;
  }
  for (const key of ['max_duration_min', 'max_same_error_retries', 'max_non_test_files']) {
    if (budgets[key] === undefined) continue;
    if (!Number.isSafeInteger(budgets[key]) || budgets[key] <= 0) {
      errors.push(`TASK_BUDGET_INVALID: budgets.${key} must be a positive integer`);
    }
  }
}

function validateSkills(skills, { repoDir, skillSearchRoots }, errors) {
  if (skills === undefined) return;
  const verdict = resolveCardSkills(skills, { repoRoot: repoDir, searchRoots: skillSearchRoots });
  if (!verdict.ok) {
    for (const err of verdict.errors) errors.push(err);
  }
}

export function validateTaskCard(card, { repoDir = ROOT, skillSearchRoots } = {}) {
  const errors = [];
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    return { ok: false, errors: ['TASK_CARD_INVALID: root payload must be a JSON object'] };
  }

  if (card.version !== 1) {
    errors.push('TASK_VERSION_INVALID: version must be 1');
  }
  if (typeof card.task_id !== 'string' || !TASK_ID_RE.test(card.task_id)) {
    errors.push('TASK_ID_INVALID: task_id must match /^[a-z0-9][a-z0-9-_]{2,63}$/');
  }
  if (!VALID_TYPES.has(card.type)) {
    errors.push('TASK_TYPE_INVALID: type must be "maintenance" or "locked_feature"');
  }
  if (typeof card.goal !== 'string' || card.goal.trim().length < 6) {
    errors.push('TASK_GOAL_MISSING: goal must be a concrete non-empty description (>= 6 chars)');
  }

  if (!Array.isArray(card.allowed_write_paths) || card.allowed_write_paths.length === 0) {
    errors.push('TASK_SCOPE_MISSING: allowed_write_paths must be a non-empty array');
  } else {
    for (const rawPath of card.allowed_write_paths) {
      if (typeof rawPath !== 'string' || touchesProtectedRefereePath(rawPath)) {
        errors.push(`TASK_SCOPE_FORBIDDEN: allowed_write_paths entry "${String(rawPath)}" is wildcard, outside repo, or protected`);
      }
    }
  }

  if (!Array.isArray(card.acceptance_commands) || card.acceptance_commands.length === 0) {
    errors.push('TASK_ACCEPTANCE_MISSING: acceptance_commands must contain at least one machine-checkable command');
  } else {
    card.acceptance_commands.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object' || typeof entry.cmd !== 'string' || entry.cmd.trim().length === 0) {
        errors.push(`TASK_ACCEPTANCE_INVALID: acceptance_commands[${idx}].cmd must be a non-empty string`);
        return;
      }
      if (!Number.isSafeInteger(entry.expect_exit) || entry.expect_exit < 0) {
        errors.push(`TASK_ACCEPTANCE_INVALID: acceptance_commands[${idx}].expect_exit must be a non-negative integer`);
      }
      for (const badRe of FORBIDDEN_CMD_PATTERNS) {
        if (badRe.test(entry.cmd)) {
          errors.push(`TASK_ACCEPTANCE_FORBIDDEN: acceptance_commands[${idx}].cmd violates policy (${badRe.source})`);
        }
      }
    });
  }

  if (card.type === 'locked_feature') {
    if (!Array.isArray(card.locked_contracts) || card.locked_contracts.length === 0) {
      errors.push('TASK_LOCKED_CONTRACTS_MISSING: locked_feature requires non-empty locked_contracts');
    } else {
      for (const rel of card.locked_contracts) {
        const norm = normalizeRel(rel);
        if (!norm || norm.startsWith('..') || !fs.existsSync(path.join(repoDir, norm))) {
          errors.push(`TASK_LOCKED_CONTRACT_NOT_FOUND: "${String(rel)}" does not exist in repo`);
        }
      }
    }
  }

  validateDependsOn(card.depends_on, card.task_id, errors);
  validateSkills(card.skills, { repoDir, skillSearchRoots }, errors);
  validatePriority(card.priority, errors);
  validateBudgets(card.budgets, errors);
  return { ok: errors.length === 0, errors };
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('--')) return null;
  return val;
}

function main() {
  const argv = process.argv.slice(2);
  const cardPath = argv.find((a) => !a.startsWith('--'));
  const repoDir = path.resolve(readFlag(argv, '--repo') ?? ROOT);
  if (!cardPath) {
    console.error('Usage: node scripts/harness/validate-task-card.mjs <task_card.json> [--repo <dir>]');
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(path.resolve(cardPath), 'utf8'));
  const verdict = validateTaskCard(raw, { repoDir });
  console.log(JSON.stringify(verdict, null, 2));
  if (!verdict.ok) {
    for (const err of verdict.errors) console.error(`[TASK_CARD_REJECT] ${err}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
