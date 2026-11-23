# Specialist Skill Discovery & Conflict-Safe Installation

Read and follow this protocol **only** when a task requires specialized domain capabilities (e.g., an unfamiliar rendering engine, chart/shader framework, cross-platform toolkit, or specialized audit tool) that no currently installed skill in `<skills>` covers.

## 1. Search & Vet Candidates

1. Use `find-skills` to search the open registry:
   ```bash
   npx skills find "<domain_keyword>"
   ```
2. **Trust Filter**: Select only reputable packages (official vendor/framework orgs or well-established repositories with strong install counts). Reject obscure or unverified packages.
3. **Unattended Guard**: If running in an unattended background subagent without write access to `.agents/skills/`, do **not** attempt installation; complete the stage using built-in capabilities and list the recommended skill in your report.

## 2. Project-Local Installation & Collision-Safe Renaming

Install new skills strictly at the **project level** under `.agents/skills/` (never pass `-g`). Always check for directory collisions *before* running `npx skills add` so existing project skills are never overwritten:

### Case A — No Name Collision (`.agents/skills/<skill>` does not exist)

```bash
npx skills add "<owner>/<repo>" --skill "<skill>" -y
```

### Case B — Name Collision Exists (`.agents/skills/<skill>` already exists)

Preserve the existing skill untouched and namespace the newly installed skill as `<author>-<skill>` (using a short lowercase author handle, e.g., `mattpocock`'s `prototype` → `matt-prototype`):

```bash
BACKUP_DIR="$(mktemp -d)"
mv ".agents/skills/<skill>" "$BACKUP_DIR/<skill>"
npx skills add "<owner>/<repo>" --skill "<skill>" -y
mv ".agents/skills/<skill>" ".agents/skills/<author>-<skill>"
mv "$BACKUP_DIR/<skill>" ".agents/skills/<skill>"
rmdir "$BACKUP_DIR"
```

Immediately update the `name:` field in `.agents/skills/<author>-<skill>/SKILL.md` YAML frontmatter to `<author>-<skill>` so the agent registry indexes both skills distinctly.

### Post-Install Safety Check

Before following the newly installed skill, read its `SKILL.md` (and any bundled scripts) to confirm it contains no unexpected network exfiltration, credential reads, or destructive commands.

## 3. Mandatory Work Report Disclosure

Whenever one or more skills are installed during a run, include the exact table structure below in the delivery work report document (and final user summary), adapting column headers to the user's language if appropriate:

```markdown
### Newly Installed Skills / 新增技能记录

| Active Skill Name | Original Skill & Source Repo | Local Path | Specialized Task Addressed |
| :--- | :--- | :--- | :--- |
| `<active-name>` | `<skill>` (`<owner>/<repo>`) | `.agents/skills/<active-name>/SKILL.md` | <concise reason it was needed> |
```
