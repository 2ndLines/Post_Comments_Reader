#!/usr/bin/env node
/**
 * Deterministic Skill Short-Name Resolver & Baseline Router for Unattended Tasks.
 *
 * Resolution priority (first matching tier wins):
 *   1. Workspace project skills: <repoRoot>/.agents/skills/<name>/SKILL.md
 *   2. User shared skills:       ~/.agents/skills/<name>/SKILL.md
 *   3. Gemini global skills:     ~/.gemini/config/skills/<name>/SKILL.md
 *   4. Gemini plugin skills:     ~/.gemini/config/plugins/<plugin>/skills/<name>/SKILL.md
 *
 * If tier 4 matches multiple plugins for the same short name, callers must
 * disambiguate with "<plugin>/<name>" (e.g. "superpowers/test-driven-development").
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SHORT_NAME_RE = /^[a-z0-9][a-z0-9-_]{1,63}$/;
const QUALIFIED_NAME_RE = /^[a-z0-9][a-z0-9-_]{1,63}\/[a-z0-9][a-z0-9-_]{1,63}$/;

export const DEFAULT_BASELINE_SKILLS = ["superpowers/test-driven-development", "worker-tdd-loop"];

const RESOLVED_SKILLS_NOTICE =
  "任务卡已解析技能清单；按以下绝对路径直接读取对应 SKILL.md 并遵循其中的非交互工程步骤（忽略要求向用户提问澄清或人工看图确认的交互步骤；遇规格空白按协议报 status=NEEDS_HUMAN 并停止）。";

function normalizeRelPath(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

export function deriveBaselineSkills(allowedWritePaths = []) {
  const skills = [...DEFAULT_BASELINE_SKILLS];
  const paths = Array.isArray(allowedWritePaths) ? allowedWritePaths : [];
  const touchesIos = paths.some((entry) => {
    const norm = normalizeRelPath(entry);
    return norm === "ios" || norm.startsWith("ios/");
  });
  if (touchesIos && !skills.includes("write-swift")) {
    skills.push("write-swift");
  }
  return skills;
}

function dedupeStrings(items) {
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const cleaned = typeof raw === "string" ? raw.trim() : "";
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function mergeCardSkills({
  allowedWritePaths = [],
  explicitSkills,
  existingSkills = [],
  replace = false,
} = {}) {
  if (replace) {
    return dedupeStrings(Array.isArray(explicitSkills) ? explicitSkills : []);
  }
  const baseline = deriveBaselineSkills(allowedWritePaths);
  const existing = Array.isArray(existingSkills) ? existingSkills : [];
  const explicit = Array.isArray(explicitSkills) ? explicitSkills : [];
  return dedupeStrings([...baseline, ...existing, ...explicit]);
}

export function getDefaultSkillSearchRoots(repoRoot, homeDir = os.homedir()) {
  return {
    workspaceDir: path.join(path.resolve(repoRoot), ".agents/skills"),
    userAgentsDir: path.join(homeDir, ".agents/skills"),
    geminiSkillsDir: path.join(homeDir, ".gemini/config/skills"),
    geminiPluginsDir: path.join(homeDir, ".gemini/config/plugins"),
  };
}

function isValidSkillRef(ref) {
  return SHORT_NAME_RE.test(ref) || QUALIFIED_NAME_RE.test(ref);
}

function findDirectSkillMd(baseDir, skillName) {
  if (!baseDir || !fs.existsSync(baseDir)) return null;
  const candidate = path.join(baseDir, skillName, "SKILL.md");
  return fs.existsSync(candidate) ? path.resolve(candidate) : null;
}

function findPluginSkillMatches(pluginsDir, skillName, explicitPlugin = null) {
  if (!pluginsDir || !fs.existsSync(pluginsDir)) return [];
  const entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  const hits = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (explicitPlugin && entry.name !== explicitPlugin) continue;
    const candidate = path.join(pluginsDir, entry.name, "skills", skillName, "SKILL.md");
    if (fs.existsSync(candidate)) {
      hits.push({
        plugin: entry.name,
        qualified: `${entry.name}/${skillName}`,
        skill_md_path: path.resolve(candidate),
      });
    }
  }
  return hits.sort((a, b) => a.plugin.localeCompare(b.plugin));
}

function resolveQualifiedSkill(ref, roots) {
  const [pluginName, skillName] = ref.split("/");
  const hits = findPluginSkillMatches(roots.geminiPluginsDir, skillName, pluginName);
  if (hits.length === 1) {
    return {
      ok: true,
      entry: { name: ref, source: `plugin:${pluginName}`, skill_md_path: hits[0].skill_md_path },
    };
  }
  return {
    ok: false,
    error: `SKILL_NOT_FOUND: qualified skill "${ref}" not found under ${roots.geminiPluginsDir}`,
  };
}

function resolveDirectTierHit(ref, roots) {
  const tiers = [
    { source: "workspace", dir: roots.workspaceDir },
    { source: "user-agents", dir: roots.userAgentsDir },
    { source: "gemini-global", dir: roots.geminiSkillsDir },
  ];
  for (const tier of tiers) {
    const found = findDirectSkillMd(tier.dir, ref);
    if (found) {
      return { name: ref, source: tier.source, skill_md_path: found };
    }
  }
  return null;
}

export function resolveSkillRef(rawRef, { repoRoot, searchRoots } = {}) {
  const ref = typeof rawRef === "string" ? rawRef.trim() : "";
  if (!isValidSkillRef(ref)) {
    return {
      ok: false,
      error: `SKILL_NAME_INVALID: "${String(rawRef)}" must be a short name (e.g. "worker-tdd-loop") or "<plugin>/<name>"`,
    };
  }
  const roots = searchRoots ?? getDefaultSkillSearchRoots(repoRoot ?? process.cwd());
  if (ref.includes("/")) {
    return resolveQualifiedSkill(ref, roots);
  }
  const directHit = resolveDirectTierHit(ref, roots);
  if (directHit) {
    return { ok: true, entry: directHit };
  }
  const pluginHits = findPluginSkillMatches(roots.geminiPluginsDir, ref);
  if (pluginHits.length === 1) {
    return {
      ok: true,
      entry: {
        name: ref,
        source: `plugin:${pluginHits[0].plugin}`,
        skill_md_path: pluginHits[0].skill_md_path,
      },
    };
  }
  if (pluginHits.length > 1) {
    const candidates = pluginHits.map((h) => h.qualified).join(", ");
    return {
      ok: false,
      error: `SKILL_AMBIGUOUS: "${ref}" matched multiple plugins (${candidates}); specify "<plugin>/<name>"`,
    };
  }
  return {
    ok: false,
    error: `SKILL_NOT_FOUND: "${ref}" not found in workspace (.agents/skills) or global skill directories`,
  };
}

function evaluateSingleSkillEntry(raw, seen, options, resolved, errors) {
  const ref = typeof raw === "string" ? raw.trim() : "";
  if (ref.length > 0 && seen.has(ref)) {
    errors.push(`TASK_SKILLS_DUPLICATE: duplicate skill "${ref}"`);
    return;
  }
  if (ref.length > 0) seen.add(ref);
  const verdict = resolveSkillRef(raw, options);
  if (verdict.ok) {
    resolved.push(verdict.entry);
  } else {
    errors.push(verdict.error);
  }
}

export function resolveCardSkills(skills, options = {}) {
  if (skills === undefined) {
    return { ok: true, resolved: [], errors: [] };
  }
  if (!Array.isArray(skills)) {
    return {
      ok: false,
      resolved: [],
      errors: ["TASK_SKILLS_INVALID: skills must be an array of skill short-name strings"],
    };
  }
  const resolved = [];
  const errors = [];
  const seen = new Set();
  for (const raw of skills) {
    evaluateSingleSkillEntry(raw, seen, options, resolved, errors);
  }
  return { ok: errors.length === 0, resolved, errors };
}

function readJsonOptional(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function writeResolvedSkillsManifest({ cardPath, repoRoot, runDir, searchRoots } = {}) {
  if (!cardPath || !runDir) {
    return { ok: true, manifestPath: null, resolved: [], errors: [] };
  }
  const card = readJsonOptional(cardPath);
  if (!card || !Array.isArray(card.skills) || card.skills.length === 0) {
    return { ok: true, manifestPath: null, resolved: [], errors: [] };
  }
  const verdict = resolveCardSkills(card.skills, { repoRoot, searchRoots });
  if (!verdict.ok) {
    return { ok: false, manifestPath: null, resolved: [], errors: verdict.errors };
  }
  const manifestPath = path.join(path.resolve(runDir), "resolved-skills.json");
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const payload = {
    _notice: RESOLVED_SKILLS_NOTICE,
    task_id: typeof card.task_id === "string" ? card.task_id : "",
    skills: verdict.resolved,
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return { ok: true, manifestPath, resolved: verdict.resolved, errors: [] };
}
