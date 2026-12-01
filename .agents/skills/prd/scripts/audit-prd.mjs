#!/usr/bin/env node
/**
 * Deterministic PRD Quality & Closure Auditor
 * Checks:
 *  1. Explicit In-Scope and Out-of-Scope boundary declarations in Section 1
 *  2. Bidirectional LaTeX symbol closure between Section 1.3 symbol tables and body
 *  3. Executable defaults in Open Questions / 待确认项 table (no bare TBD / 待定)
 *  4. Absence of vague unmeasurable words and leaked source paths / code identifiers
 */
import fs from "node:fs";
import path from "node:path";

const VAGUE_PATTERNS = [
  { label: "若干", regex: /若干/g },
  { label: "小样本", regex: /小样本/g },
  { label: "安全余量（未参数化）", regex: /加安全余量/g },
  { label: "工作时间可用", regex: /工作时间可用/g },
  { label: "显著标出/显著提示", regex: /显著(?:标出|提示)/g },
  { label: "尽量", regex: /尽量/g },
  { label: "as fast as possible", regex: /\bas fast as possible\b/gi },
  { label: "easy to use", regex: /\beasy to use\b/gi },
];

const LEAKED_IMPL_PATTERNS = [
  { label: "monorepo path (packages/ or apps/)", regex: /\b(?:packages|apps)\/[A-Za-z0-9_./-]+/g },
  {
    label: "source file extension (.ts/.tsx/.swift)",
    regex: /\b[A-Za-z0-9_-]+\.(?:ts|tsx|swift)\b/g,
  },
];

const NON_EXECUTABLE_DEFAULT_REGEX = /^(?:tbd|todo|n\/a|待定|待确认|暂定|-|—)$/i;

function extractMathSymbols(text) {
  const matches = text.match(/\\?[A-Za-z]+_\{(?:[^{}]|\{[^{}]*\})+\}/g) ?? [];
  return new Set(matches.map((m) => m.trim()));
}

function splitSections(markdown) {
  const lines = markdown.split(/\r?\n/);
  const sec2Idx = lines.findIndex((line) => /^##\s+2[\.\s、]/.test(line));
  if (sec2Idx === -1) {
    return { sec1: markdown, symbolSubsec: markdown, body: "" };
  }
  const sec1Lines = lines.slice(0, sec2Idx);
  const symIdx = sec1Lines.findIndex((line) => /^###\s+1\.3\b|符号/.test(line));
  const symbolSubsec = symIdx >= 0 ? sec1Lines.slice(symIdx).join("\n") : sec1Lines.join("\n");
  return {
    sec1: sec1Lines.join("\n"),
    symbolSubsec,
    body: lines.slice(sec2Idx).join("\n"),
  };
}

function checkScopeBoundaries(sec1) {
  const issues = [];
  const hasInScope = /范围内|主管收录范围|In-Scope/i.test(sec1);
  const hasOutScope = /范围外|排他范围|Out-of-Scope|Non-Goals/i.test(sec1);
  if (!hasInScope) {
    issues.push("Missing explicit In-Scope (范围内) declaration in Section 1.");
  }
  if (!hasOutScope) {
    issues.push("Missing explicit Out-of-Scope (范围外) declaration in Section 1.");
  }
  return issues;
}

function checkSymbolClosure(symbolSubsec, body) {
  if (!body) {
    return { undefinedInTable: [], unusedInBody: [] };
  }
  const defined = extractMathSymbols(symbolSubsec);
  const used = extractMathSymbols(body);
  const undefinedInTable = [...used].filter((s) => !defined.has(s)).sort();
  const unusedInBody = [...defined].filter((s) => !used.has(s)).sort();
  return {
    definedCount: defined.size,
    usedCount: used.size,
    undefinedInTable,
    unusedInBody,
  };
}

function parseMarkdownRowCells(rawLine) {
  const line = rawLine.trim();
  if (!line.startsWith("|") || /^\|[\s:-]+\|/.test(line)) {
    return null;
  }
  const cells = line
    .split("|")
    .slice(1, -1)
    .map((c) => c.trim());
  if (cells.length < 4 || /^(?:编号|ID)$/i.test(cells[0] ?? "")) {
    return null;
  }
  return cells;
}

function isMissingExecutableDefault(defaultCol) {
  if (defaultCol.length === 0 || NON_EXECUTABLE_DEFAULT_REGEX.test(defaultCol)) {
    return true;
  }
  return /由.*确定/.test(defaultCol) && !/\d/.test(defaultCol);
}

function checkOpenQuestionDefaults(markdown) {
  const issues = [];
  const openSecMatch = markdown.split(/^##\s+\d+[\.\s、]*(?:待确认|Open Questions)/m)[1];
  if (!openSecMatch) {
    return issues;
  }
  const sectionText = openSecMatch.split(/^##\s+/m)[0] ?? "";
  for (const rawLine of sectionText.split(/\r?\n/)) {
    const cells = parseMarkdownRowCells(rawLine);
    if (!cells) {
      continue;
    }
    const qId = cells[0] ?? "?";
    const defaultCol = cells[cells.length - 1] ?? "";
    if (isMissingExecutableDefault(defaultCol)) {
      issues.push(`Open question ${qId} lacks a concrete executable default: "${defaultCol}"`);
    }
  }
  return issues;
}

function scanPatterns(text, patterns, category) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^\|\s*\*\*v\d+\.\d+/.test(line)) {
      continue;
    }
    for (const pat of patterns) {
      pat.regex.lastIndex = 0;
      if (pat.regex.test(line)) {
        hits.push({ category, line: i + 1, label: pat.label, excerpt: line.trim().slice(0, 120) });
      }
    }
  }
  return hits;
}

function auditPrdFile(filePath) {
  const absPath = path.resolve(filePath);
  const content = fs.readFileSync(absPath, "utf8");
  const { sec1, symbolSubsec, body } = splitSections(content);

  const scopeIssues = checkScopeBoundaries(sec1);
  const symbols = checkSymbolClosure(symbolSubsec, body);
  const openDefaultIssues = checkOpenQuestionDefaults(content);
  const vagueHits = scanPatterns(body || content, VAGUE_PATTERNS, "vague_phrase");
  const leakedImplHits = scanPatterns(content, LEAKED_IMPL_PATTERNS, "implementation_leak");

  const ok =
    scopeIssues.length === 0 &&
    symbols.undefinedInTable.length === 0 &&
    symbols.unusedInBody.length === 0 &&
    openDefaultIssues.length === 0 &&
    vagueHits.length === 0 &&
    leakedImplHits.length === 0;

  return {
    file: filePath,
    ok,
    symbols: {
      defined_count: symbols.definedCount ?? 0,
      used_count: symbols.usedCount ?? 0,
      undefined_in_table: symbols.undefinedInTable,
      unused_in_body: symbols.unusedInBody,
    },
    scope_issues: scopeIssues,
    open_default_issues: openDefaultIssues,
    vague_hits: vagueHits,
    implementation_leaks: leakedImplHits,
  };
}

function main() {
  const targets = process.argv.slice(2);
  if (targets.length === 0) {
    console.error("Usage: node .agents/skills/prd/scripts/audit-prd.mjs <prd-file.md> [...]");
    process.exit(2);
  }
  const reports = targets.map((t) => auditPrdFile(t));
  console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
  if (reports.some((r) => !r.ok)) {
    process.exit(1);
  }
}

main();
