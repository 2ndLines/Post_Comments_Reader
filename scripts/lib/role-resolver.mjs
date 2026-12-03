/**
 * Role Base Loader, Controlled `extends` Merger, and Deterministic Task-to-Role Router.
 *
 * Implements `tsconfig.base.json`-style forward inheritance (`*.base.json` -> `<role>.json`)
 * with monotonic safety enforcement:
 * - Child `allowed_write_paths` must fall within base `domain_allowed_prefixes`;
 * - `min_effort_tier` can only stay equal or increase (never downgrade);
 * - `max_concurrency` can only stay equal or tighten;
 * - `out_of_scope`, `required_docs`, `canonical_entrypoints`, and `verify_commands` are additive.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { listModuleAgentDocs } from "./agent-docs.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ROLES_REL_DIR = ".agents/harness/roles";
const SPECIALIST_ROLE_IDS = ["ios", "web", "server", "verifier"];
export const EFFORT_TIERS = ["low", "medium", "high", "xhigh", "max"];

function normalizeRelPath(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

export function pathMatchesPrefix(relPath, rawPrefix) {
  const target = normalizeRelPath(relPath);
  const prefix = normalizeRelPath(rawPrefix);
  if (!target || !prefix) return false;
  if (prefix === "*") return true;
  if (prefix.endsWith("/")) {
    const bare = prefix.slice(0, -1);
    return target === bare || target.startsWith(prefix);
  }
  return target === prefix || target.startsWith(`${prefix}/`);
}

function uniqueStrings(items) {
  const out = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

export function compareEffortTier(tierA, tierB) {
  const idxA = EFFORT_TIERS.indexOf(
    String(tierA ?? "")
      .trim()
      .toLowerCase(),
  );
  const idxB = EFFORT_TIERS.indexOf(
    String(tierB ?? "")
      .trim()
      .toLowerCase(),
  );
  if (idxA < 0 || idxB < 0) {
    throw new Error(
      `ROLE_EFFORT_INVALID: expected one of [${EFFORT_TIERS.join(", ")}], got "${tierA}" vs "${tierB}"`,
    );
  }
  return idxA - idxB;
}

function requireNonEmptyArrayField(arr, code, errors) {
  if (!Array.isArray(arr) || arr.length === 0) {
    errors.push(code);
  }
}

function validateExecutionPolicy(policy, errors) {
  if (!policy || !EFFORT_TIERS.includes(policy.min_effort_tier)) {
    errors.push("ROLE_EFFORT_FLOOR_INVALID: execution_policy.min_effort_tier is invalid");
  }
  if (!Number.isSafeInteger(policy?.max_concurrency) || policy.max_concurrency <= 0) {
    errors.push("ROLE_CONCURRENCY_INVALID: execution_policy.max_concurrency must be >= 1");
  }
}

export function validateRoleConfigStructure(role) {
  if (!role || typeof role !== "object" || Array.isArray(role)) {
    return { ok: false, errors: ["ROLE_INVALID: payload must be an object"] };
  }
  const errors = [];
  if (typeof role.role_id !== "string" || !role.role_id.trim()) {
    errors.push("ROLE_ID_MISSING: role_id must be a non-empty string");
  }
  if (typeof role.title !== "string" || !role.title.trim()) {
    errors.push("ROLE_TITLE_MISSING: title must be a non-empty string");
  }
  requireNonEmptyArrayField(
    role.out_of_scope,
    "ROLE_OUT_OF_SCOPE_MISSING: out_of_scope must be a non-empty array",
    errors,
  );
  validateExecutionPolicy(role.execution_policy, errors);
  if (!Array.isArray(role.boundaries?.domain_allowed_prefixes)) {
    errors.push(
      "ROLE_DOMAIN_PREFIXES_MISSING: boundaries.domain_allowed_prefixes must be an array",
    );
  }
  requireNonEmptyArrayField(
    role.playbook?.required_docs,
    "ROLE_REQUIRED_DOCS_MISSING: playbook.required_docs must be non-empty",
    errors,
  );
  requireNonEmptyArrayField(
    role.acceptance?.verify_commands,
    "ROLE_VERIFY_COMMANDS_MISSING: acceptance.verify_commands must be non-empty",
    errors,
  );
  return { ok: errors.length === 0, errors };
}

export function loadBaseRoles(repoDir = DEFAULT_ROOT) {
  const absDir = path.join(path.resolve(repoDir), ROLES_REL_DIR);
  const map = new Map();
  if (!fs.existsSync(absDir)) return map;
  const files = fs
    .readdirSync(absDir)
    .filter((f) => f.endsWith(".base.json"))
    .sort();
  for (const fileName of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(absDir, fileName), "utf8"));
    const check = validateRoleConfigStructure(parsed);
    if (!check.ok) {
      throw new Error(`INVALID_BASE_ROLE (${fileName}): ${check.errors.join("; ")}`);
    }
    map.set(parsed.role_id, parsed);
  }
  return map;
}

function resolveBaseRoleRef(extendsRef, baseRoles) {
  const cleaned = String(extendsRef ?? "")
    .trim()
    .replace(/^\.\//, "")
    .replace(/\.base\.json$/, "");
  const hit = baseRoles.get(cleaned);
  if (!hit) {
    throw new Error(
      `ROLE_BASE_NOT_FOUND: "${String(extendsRef)}" (available: ${[...baseRoles.keys()].join(", ")})`,
    );
  }
  return hit;
}

function assertWritePathsWithinBase(writePaths, domainPrefixes, roleId) {
  for (const wp of writePaths) {
    const allowed = domainPrefixes.some((dp) => pathMatchesPrefix(wp, dp));
    if (!allowed) {
      throw new Error(
        `ROLE_WRITE_SCOPE_EXCEEDS_BASE: path "${wp}" is outside base "${roleId}" domain prefixes [${domainPrefixes.join(", ")}]`,
      );
    }
  }
}

function resolveMergedEffortFloor(baseTier, childTier) {
  if (childTier === undefined || childTier === null || String(childTier).trim() === "") {
    return baseTier;
  }
  if (compareEffortTier(childTier, baseTier) < 0) {
    throw new Error(
      `ROLE_EFFORT_DOWNGRADE_FORBIDDEN: child min_effort_tier "${childTier}" cannot be lower than base "${baseTier}"`,
    );
  }
  return String(childTier).trim().toLowerCase();
}

function resolveMergedConcurrency(baseMax, childMax) {
  if (childMax === undefined || childMax === null) return baseMax;
  if (!Number.isSafeInteger(childMax) || childMax <= 0) {
    throw new Error(`ROLE_CONCURRENCY_INVALID: max_concurrency must be >= 1 (got "${childMax}")`);
  }
  return Math.min(baseMax, childMax);
}

function mergeBoundariesBlock(base, childBoundaries, childWritePaths) {
  return {
    domain_allowed_prefixes: [...base.boundaries.domain_allowed_prefixes],
    allowed_write_paths:
      childWritePaths.length > 0 ? childWritePaths : [...base.boundaries.domain_allowed_prefixes],
    readonly_inputs: uniqueStrings([
      ...(base.boundaries.readonly_inputs ?? []),
      ...(childBoundaries?.readonly_inputs ?? []),
    ]),
    canonical_entrypoints: uniqueStrings([
      ...(base.boundaries.canonical_entrypoints ?? []),
      ...(childBoundaries?.canonical_entrypoints ?? []),
    ]),
  };
}

function mergePlaybookBlock(base, childPlaybook) {
  const childSteps = childPlaybook?.workflow_steps;
  const workflowSteps =
    Array.isArray(childSteps) && childSteps.length > 0
      ? uniqueStrings(childSteps)
      : [...base.playbook.workflow_steps];
  return {
    required_docs: uniqueStrings([
      ...base.playbook.required_docs,
      ...(childPlaybook?.required_docs ?? []),
    ]),
    playbook_doc: childPlaybook?.playbook_doc ?? base.playbook.playbook_doc ?? null,
    workflow_steps: workflowSteps,
  };
}

export function resolveExtendedRole(
  childConfig,
  { repoDir = DEFAULT_ROOT, baseRoles = null } = {},
) {
  const rolesMap = baseRoles ?? loadBaseRoles(repoDir);
  const base = resolveBaseRoleRef(childConfig?.extends, rolesMap);
  const childWritePaths = uniqueStrings(
    (childConfig?.boundaries?.allowed_write_paths ?? []).map(normalizeRelPath),
  );
  assertWritePathsWithinBase(
    childWritePaths,
    base.boundaries.domain_allowed_prefixes,
    base.role_id,
  );

  const childPolicy = childConfig?.execution_policy;
  return {
    version: 1,
    extends: `${base.role_id}.base.json`,
    role_id: childConfig?.role_id?.trim() || base.role_id,
    title: childConfig?.title?.trim() || base.title,
    in_scope: uniqueStrings([...(base.in_scope ?? []), ...(childConfig?.in_scope ?? [])]),
    out_of_scope: uniqueStrings([...base.out_of_scope, ...(childConfig?.out_of_scope ?? [])]),
    execution_policy: {
      workspace_mode: childPolicy?.workspace_mode ?? base.execution_policy.workspace_mode,
      max_concurrency: resolveMergedConcurrency(
        base.execution_policy.max_concurrency,
        childPolicy?.max_concurrency,
      ),
      min_effort_tier: resolveMergedEffortFloor(
        base.execution_policy.min_effort_tier,
        childPolicy?.min_effort_tier,
      ),
    },
    boundaries: mergeBoundariesBlock(base, childConfig?.boundaries, childWritePaths),
    playbook: mergePlaybookBlock(base, childConfig?.playbook),
    escalation_rules: { ...base.escalation_rules, ...(childConfig?.escalation_rules ?? {}) },
    acceptance: {
      verify_commands: uniqueStrings([
        ...base.acceptance.verify_commands,
        ...(childConfig?.acceptance?.verify_commands ?? []),
      ]),
      handoff_template:
        childConfig?.acceptance?.handoff_template ?? base.acceptance.handoff_template,
    },
  };
}

function matchSpecialistRolesForPath(relPath, rolesMap) {
  const matched = [];
  for (const roleId of SPECIALIST_ROLE_IDS) {
    const base = rolesMap.get(roleId);
    if (!base) continue;
    if (base.boundaries.domain_allowed_prefixes.some((dp) => pathMatchesPrefix(relPath, dp))) {
      matched.push(roleId);
    }
  }
  return matched;
}

function classifyPathsAcrossRoles(paths, rolesMap) {
  const specialistHits = new Set();
  let hasArchitectOnlyPath = false;
  for (const p of paths) {
    const hits = matchSpecialistRolesForPath(p, rolesMap);
    if (hits.length === 0) {
      hasArchitectOnlyPath = true;
    } else {
      for (const h of hits) specialistHits.add(h);
    }
  }
  return { specialistHits, hasArchitectOnlyPath };
}

export function inferRoleForPaths(writePaths, { repoDir = DEFAULT_ROOT, baseRoles = null } = {}) {
  const rolesMap = baseRoles ?? loadBaseRoles(repoDir);
  const paths = uniqueStrings((writePaths ?? []).map(normalizeRelPath));
  if (paths.length === 0) {
    throw new Error("ROLE_ROUTE_EMPTY_PATHS: allowed_write_paths cannot be empty");
  }

  const { specialistHits, hasArchitectOnlyPath } = classifyPathsAcrossRoles(paths, rolesMap);
  if (specialistHits.size > 1) {
    throw new Error(
      `ROLE_CROSS_DOMAIN_PATHS: single task spans multiple specialist roles [${[...specialistHits].join(", ")}]; split into sequential single-role cards or assign role="architect" explicitly`,
    );
  }
  if (hasArchitectOnlyPath) {
    const arch = rolesMap.get("architect");
    if (!arch) throw new Error("ROLE_BASE_NOT_FOUND: architect");
    assertWritePathsWithinBase(paths, arch.boundaries.domain_allowed_prefixes, "architect");
    return "architect";
  }
  return [...specialistHits][0];
}

function isModuleDocRelevantToWritePath(docDir, writePath) {
  const normDocDir = `${normalizeRelPath(docDir).replace(/\/$/, "")}/`;
  const normWrite = normalizeRelPath(writePath);
  return (
    normWrite === normDocDir.slice(0, -1) ||
    normWrite.startsWith(normDocDir) ||
    normDocDir.startsWith(normWrite.endsWith("/") ? normWrite : `${normWrite}/`)
  );
}

export function discoverMatchedModuleDocs(repoDir, writePaths) {
  const allDocs = listModuleAgentDocs(repoDir);
  const matched = [];
  for (const docRel of allDocs) {
    const docDir = path.posix.dirname(docRel);
    if (writePaths.some((wp) => isModuleDocRelevantToWritePath(docDir, wp))) {
      matched.push(docRel);
    }
  }
  return matched;
}

function deriveSpecialistSuiteCommands(roleId, writePaths) {
  if (roleId !== "web") return [];
  const cmds = [];
  if (writePaths.some((p) => pathMatchesPrefix(p, "packages/ui/"))) {
    cmds.push("node scripts/harness/run-gate.mjs --suite packages");
  }
  if (writePaths.some((p) => pathMatchesPrefix(p, "apps/admin-web/"))) {
    cmds.push("node scripts/harness/run-gate.mjs --suite admin-web-v2");
  }
  if (writePaths.some((p) => pathMatchesPrefix(p, "apps/testbench/web/"))) {
    cmds.push("node scripts/harness/run-gate.mjs --suite testbench");
  }
  return cmds;
}

export function assertEffortMeetsRoleFloor(requestedEffort, effectiveRole) {
  if (!requestedEffort || String(requestedEffort).trim() === "") return;
  const floor = effectiveRole.execution_policy.min_effort_tier;
  if (compareEffortTier(requestedEffort, floor) < 0) {
    throw new Error(
      `EFFORT_BELOW_ROLE_FLOOR: effort "${requestedEffort}" is below role "${effectiveRole.role_id}" minimum "${floor}"`,
    );
  }
}

export function synthesizeTaskRole({
  card,
  repoDir = DEFAULT_ROOT,
  baseRoles = null,
  requestedEffort = "",
} = {}) {
  const rolesMap = baseRoles ?? loadBaseRoles(repoDir);
  const writePaths = uniqueStrings((card?.allowed_write_paths ?? []).map(normalizeRelPath));
  const explicitRole = typeof card?.role === "string" ? card.role.trim().toLowerCase() : "";
  const roleId = explicitRole || inferRoleForPaths(writePaths, { repoDir, baseRoles: rolesMap });

  const matchedDocs = discoverMatchedModuleDocs(repoDir, writePaths);
  const cardCmds = (card?.acceptance_commands ?? [])
    .map((entry) => (typeof entry === "string" ? entry : entry?.cmd))
    .filter((cmd) => typeof cmd === "string" && cmd.trim().length > 0);
  const suiteCmds = deriveSpecialistSuiteCommands(roleId, writePaths);

  const effective = resolveExtendedRole(
    {
      extends: roleId,
      role_id: roleId,
      in_scope: card?.goal ? [`当前任务目标：${card.goal}`] : [],
      boundaries: {
        allowed_write_paths: writePaths,
        readonly_inputs: card?.locked_contracts ?? [],
      },
      playbook: {
        required_docs: [...matchedDocs, ...(card?.locked_contracts ?? [])],
      },
      acceptance: {
        verify_commands: [...suiteCmds, ...cardCmds],
      },
    },
    { repoDir, baseRoles: rolesMap },
  );

  assertEffortMeetsRoleFloor(requestedEffort, effective);
  return effective;
}
