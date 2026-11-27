import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FINANCIAL_MASK_TEXT_LOCALIZED,
  LocaleProvider,
  type TsxSourceFileInput,
  scanTsxFilesForAsciiViolations,
  validateLocaleDictionary,
} from "@pcr/ui";
import { type ReactElement, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { jsx } from "react/jsx-runtime";
import { describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { ADMIN_DOMAIN_DICTIONARIES, ADMIN_ZH_CN_MESSAGES } from "../src/i18n/zh-CN/index.ts";
import {
  SAMPLE_ACCOUNTS,
  SAMPLE_ALERTS,
  SAMPLE_AUDIT_LOGS,
  SAMPLE_CACHE_DENYLIST,
  SAMPLE_COMPLIANCE_COMPLAINTS,
  SAMPLE_COMPLIANCE_INTERCEPTIONS,
  SAMPLE_COMPUTE_COST_BY_REGION,
  SAMPLE_CONFIG_RELEASE_BY_REGION,
  SAMPLE_INCIDENTS,
  SAMPLE_QUOTA_LEDGER,
  SAMPLE_RECOMMENDED_FEED,
  SAMPLE_RUNTIME_FLAGS,
} from "../src/lib/sample-admin-state.ts";
import { AccountsView } from "../src/views/accounts/AccountsView.tsx";
import { AlertsView } from "../src/views/alerts/AlertsView.tsx";
import { AuditLogsView } from "../src/views/audit/AuditLogsView.tsx";
import { CacheDenylistView } from "../src/views/cache-denylist/CacheDenylistView.tsx";
import { ComplianceView } from "../src/views/compliance/ComplianceView.tsx";
import { ConfigReleasesView } from "../src/views/config-releases/ConfigReleasesView.tsx";
import { DashboardView } from "../src/views/dashboard/DashboardView.tsx";
import { RuntimeFlagsView } from "../src/views/flags/RuntimeFlagsView.tsx";
import { IncidentsView } from "../src/views/incidents/IncidentsView.tsx";
import { QuotaView } from "../src/views/quota/QuotaView.tsx";
import { RecommendedFeedView } from "../src/views/recommended-feed/RecommendedFeedView.tsx";

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const NOW_MS = 1_760_000_000_000;

function collectTsxFiles(dirPath: string): TsxSourceFileInput[] {
  const collected: TsxSourceFileInput[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collected.push(...collectTsxFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      collected.push({
        filePath: path.relative(SRC_DIR, fullPath),
        content: fs.readFileSync(fullPath, "utf8"),
      });
    }
  }
  return collected;
}

function stripTagsToVisibleText(html: string): string {
  return html.replace(/<[^>]+>/g, " ");
}

describe("Admin Web Chinese localization & zero-ASCII source checks", () => {
  it("validates every domain dictionary and merged ADMIN_ZH_CN_MESSAGES with zero ASCII letters", () => {
    for (const [domain, dict] of Object.entries(ADMIN_DOMAIN_DICTIONARIES)) {
      const domainViolations = validateLocaleDictionary(dict);
      expect(domainViolations, `ASCII violation in ${domain} dictionary`).toEqual([]);
    }
    expect(validateLocaleDictionary(ADMIN_ZH_CN_MESSAGES)).toEqual([]);
  });

  it("scans all src/**/*.tsx files via scanTsxFilesForAsciiViolations with zero violations", () => {
    const tsxFiles = collectTsxFiles(SRC_DIR);
    expect(tsxFiles.length).toBeGreaterThanOrEqual(12);
    const violations = scanTsxFilesForAsciiViolations(tsxFiles);
    expect(violations).toEqual([]);
  });

  it("renders App topbar with LanguageSwitcher (only 简体中文), localized RegionBadge/RoleSwitcher, and zero abbreviations", () => {
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('data-slot="language-switcher"');
    expect(html).toContain("简体中文");
    expect(html).toContain("中国大陆区");
    expect(html).toContain("海外区");
    expect(html).toContain("只读");
    expect(html).toContain("运维");
    expect(html).toContain("合规");
    expect(html).toContain("所有者");
    expect(html).toContain("管理后台");
    expect(html).toContain("需通行密钥重验");

    const langSelectMatch =
      /<select[^>]*data-slot="language-switcher"[^>]*>([\s\S]*?)<\/select>/.exec(html);
    expect(langSelectMatch).not.toBeNull();
    const langOptions = langSelectMatch?.[1]?.match(/<option[^>]*>[^<]*<\/option>/g) ?? [];
    expect(langOptions).toHaveLength(1);
    expect(langOptions[0]).toContain("简体中文");

    const visibleText = stripTagsToVisibleText(html);
    for (const forbidden of ["PCR", "SLO", "TTFA", "P95", "Passkey", "Viewer", "Ops", "Owner"]) {
      expect(visibleText).not.toContain(forbidden);
    }
  });

  it("renders all domain views with full Chinese labels and zero English abbreviations", () => {
    const wrap = (node: ReactElement) =>
      renderToStaticMarkup(jsx(LocaleProvider, { messages: ADMIN_ZH_CN_MESSAGES, children: node }));

    const dashboardHtml = wrap(
      createElement(DashboardView, {
        activeRole: "owner",
        regionCode: "CN-Region",
        costReport: SAMPLE_COMPUTE_COST_BY_REGION["CN-Region"],
      }),
    );
    expect(dashboardHtml).toContain("服务水平目标");
    expect(dashboardHtml).toContain("首段音频就绪耗时 95 分位");
    expect(dashboardHtml).toContain("双人复核");
    expect(dashboardHtml).toContain("大语言模型输入词元");
    expect(dashboardHtml).toContain("语音对冲冗余费用");
    expect(dashboardHtml).toContain("毫秒");
    expect(dashboardHtml).not.toContain("TTFA");
    expect(dashboardHtml).not.toContain("Maker-Checker");
    expect(dashboardHtml).not.toContain("LLM Input Tokens");
    expect(dashboardHtml).not.toContain("tts_hedged_extra");

    const maskedDashboardHtml = wrap(
      createElement(DashboardView, {
        activeRole: "viewer",
        regionCode: "CN-Region",
        costReport: SAMPLE_COMPUTE_COST_BY_REGION["CN-Region"],
      }),
    );
    expect(maskedDashboardHtml).toContain(FINANCIAL_MASK_TEXT_LOCALIZED);
    expect(maskedDashboardHtml).not.toContain("owner");

    const accountsHtml = wrap(
      createElement(AccountsView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        accounts: SAMPLE_ACCOUNTS,
        onLookup: () => undefined,
      }),
    );
    expect(accountsHtml).toContain("剩余配额（毫点）");
    expect(accountsHtml).toContain("毫点（");
    expect(accountsHtml).toContain("进阶版");
    expect(accountsHtml).not.toContain("NONE");
    expect(accountsHtml).not.toContain(" mc (");

    const quotaHtml = wrap(
      createElement(QuotaView, {
        activeRole: "owner",
        regionCode: "CN-Region",
        entries: SAMPLE_QUOTA_LEDGER,
        compMaxMc: 50_000,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onSubmitCompensation: () => undefined,
      }),
    );
    expect(quotaHtml).toContain("变动量（毫点）");
    expect(quotaHtml).toContain("语音合成");
    expect(quotaHtml).toContain("双人复核");
    expect(quotaHtml).toContain("通行密钥重验状态");
    expect(quotaHtml).not.toContain("Maker-Checker");
    expect(quotaHtml).not.toContain("Passkey");

    const feedHtml = wrap(
      createElement(RecommendedFeedView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        items: SAMPLE_RECOMMENDED_FEED,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onCurate: () => undefined,
      }),
    );
    expect(feedHtml).toContain("预估时长（秒）");
    expect(feedHtml).toContain("公开共享隔离域");
    expect(feedHtml).not.toContain("CacheDomain");

    const releasesHtml = wrap(
      createElement(ConfigReleasesView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        release: SAMPLE_CONFIG_RELEASE_BY_REGION["CN-Region"],
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onPublishCanary: () => undefined,
        onRollback: () => undefined,
      }),
    );
    expect(releasesHtml).toContain("制品签名有效");
    expect(releasesHtml).toContain("签名门禁证明有效");
    expect(releasesHtml).toContain("最短观察期（秒）");
    expect(releasesHtml).not.toContain("Ed25519");
    expect(releasesHtml).not.toContain("JWS");

    const flagsHtml = wrap(
      createElement(RuntimeFlagsView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        flags: SAMPLE_RUNTIME_FLAGS,
        flagMaxHours: 24,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onUpdateFlag: () => undefined,
      }),
    );
    expect(flagsHtml).toContain("禁用对冲语音合成");
    expect(flagsHtml).toContain("已关闭");
    expect(flagsHtml).not.toContain("DISABLED");
    expect(flagsHtml).not.toContain("ttl_hours");

    const alertsHtml = wrap(
      createElement(AlertsView, { regionCode: "CN-Region", alerts: SAMPLE_ALERTS }),
    );
    expect(alertsHtml).toContain("响应服务水平目标（秒）");
    expect(alertsHtml).toContain("已送达");
    expect(alertsHtml).not.toContain("SLA");

    const incidentsHtml = wrap(
      createElement(IncidentsView, { regionCode: "CN-Region", incidents: SAMPLE_INCIDENTS }),
    );
    expect(incidentsHtml).toContain("已缓解");
    expect(incidentsHtml).toContain("中国大陆区");

    const denylistHtml = wrap(
      createElement(CacheDenylistView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        entries: SAMPLE_CACHE_DENYLIST,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onAddDenylist: () => undefined,
      }),
    );
    expect(denylistHtml).toContain("公共缓存下架禁读名单");
    expect(denylistHtml).toContain("响度超标");
    expect(denylistHtml).not.toContain("Denylist");

    const complianceHtml = wrap(
      createElement(ComplianceView, {
        activeRole: "compliance",
        regionCode: "CN-Region",
        interceptions: SAMPLE_COMPLIANCE_INTERCEPTIONS,
        complaints: SAMPLE_COMPLIANCE_COMPLAINTS,
      }),
    );
    expect(complianceHtml).toContain("中国大陆区合规拦截记录");
    expect(complianceHtml).toContain("合成前已拦截");
    expect(complianceHtml).not.toContain("CN-Region 合规");

    const auditHtml = wrap(createElement(AuditLogsView, { logs: SAMPLE_AUDIT_LOGS }));
    expect(auditHtml).toContain("只追加不可变审计日志");
    expect(auditHtml).toContain("灰度发布配置");
    expect(auditHtml).not.toContain("Append-Only");
    expect(auditHtml).not.toContain("Before Summary");
  });
});
