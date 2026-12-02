import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FINANCIAL_MASK_TEXT_LOCALIZED,
  type TsxSourceFileInput,
  scanTsxFilesForAsciiViolations,
  validateLocaleDictionary,
} from "@pcr/ui";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { AdminRootProvider, App } from "../src/App.tsx";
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

function renderWrappedText(node: ReactElement): string {
  const { container, unmount } = render(<AdminRootProvider>{node}</AdminRootProvider>);
  const text = container.textContent ?? "";
  unmount();
  return text;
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
    const { container } = render(<App />);
    const langSelect = container.querySelector(
      'select[data-slot="language-switcher"]',
    ) as HTMLSelectElement | null;
    expect(langSelect).not.toBeNull();
    const langOptions = langSelect ? Array.from(langSelect.options) : [];
    expect(langOptions).toHaveLength(1);
    expect(langOptions[0]?.textContent).toContain("简体中文");

    const visibleText = container.textContent ?? "";
    expect(visibleText).toContain("简体中文");
    expect(visibleText).toContain("中国大陆区");
    expect(visibleText).toContain("海外区");
    expect(visibleText).toContain("只读");
    expect(visibleText).toContain("运维");
    expect(visibleText).toContain("合规");
    expect(visibleText).toContain("所有者");
    expect(visibleText).toContain("管理后台");
    expect(visibleText).toContain("需通行密钥重验");

    for (const forbidden of ["PCR", "SLO", "TTFA", "P95", "Passkey", "Viewer", "Ops", "Owner"]) {
      expect(visibleText).not.toContain(forbidden);
    }
  });

  it("renders all domain views with full Chinese labels and zero English abbreviations", () => {
    const dashboardText = renderWrappedText(
      <DashboardView
        activeRole="owner"
        regionCode="CN-Region"
        costReport={SAMPLE_COMPUTE_COST_BY_REGION["CN-Region"]}
      />,
    );
    expect(dashboardText).toContain("服务水平目标");
    expect(dashboardText).toContain("首段音频就绪耗时 95 分位");
    expect(dashboardText).toContain("双人复核");
    expect(dashboardText).toContain("大语言模型输入词元");
    expect(dashboardText).toContain("语音对冲冗余费用");
    expect(dashboardText).toContain("毫秒");
    expect(dashboardText).not.toContain("TTFA");
    expect(dashboardText).not.toContain("Maker-Checker");
    expect(dashboardText).not.toContain("LLM Input Tokens");
    expect(dashboardText).not.toContain("tts_hedged_extra");

    const maskedDashboardText = renderWrappedText(
      <DashboardView
        activeRole="viewer"
        regionCode="CN-Region"
        costReport={SAMPLE_COMPUTE_COST_BY_REGION["CN-Region"]}
      />,
    );
    expect(maskedDashboardText).toContain(FINANCIAL_MASK_TEXT_LOCALIZED);
    expect(maskedDashboardText).not.toContain("owner");

    const accountsText = renderWrappedText(
      <AccountsView
        activeRole="ops"
        regionCode="CN-Region"
        accounts={SAMPLE_ACCOUNTS}
        onLookup={() => undefined}
      />,
    );
    expect(accountsText).toContain("剩余配额（毫点）");
    expect(accountsText).toContain("毫点（");
    expect(accountsText).toContain("进阶版");
    expect(accountsText).not.toContain("NONE");
    expect(accountsText).not.toContain(" mc (");

    const quotaText = renderWrappedText(
      <QuotaView
        activeRole="owner"
        regionCode="CN-Region"
        entries={SAMPLE_QUOTA_LEDGER}
        compMaxMc={50_000}
        reauthValidUntilEpochMs={NOW_MS + 120_000}
        nowMs={NOW_MS}
        onSubmitCompensation={() => undefined}
      />,
    );
    expect(quotaText).toContain("变动量（毫点）");
    expect(quotaText).toContain("语音合成");
    expect(quotaText).toContain("双人复核");
    expect(quotaText).toContain("通行密钥重验状态");
    expect(quotaText).not.toContain("Maker-Checker");
    expect(quotaText).not.toContain("Passkey");

    const feedText = renderWrappedText(
      <RecommendedFeedView
        activeRole="ops"
        regionCode="CN-Region"
        items={SAMPLE_RECOMMENDED_FEED}
        reauthValidUntilEpochMs={NOW_MS + 120_000}
        nowMs={NOW_MS}
        onCurate={() => undefined}
      />,
    );
    expect(feedText).toContain("预估时长（秒）");
    expect(feedText).toContain("公开共享隔离域");
    expect(feedText).not.toContain("CacheDomain");

    const releasesText = renderWrappedText(
      <ConfigReleasesView
        activeRole="ops"
        regionCode="CN-Region"
        release={SAMPLE_CONFIG_RELEASE_BY_REGION["CN-Region"]}
        reauthValidUntilEpochMs={NOW_MS + 120_000}
        nowMs={NOW_MS}
        onPublishCanary={() => undefined}
        onRollback={() => undefined}
      />,
    );
    expect(releasesText).toContain("制品签名有效");
    expect(releasesText).toContain("签名门禁证明有效");
    expect(releasesText).toContain("最短观察期（秒）");
    expect(releasesText).not.toContain("Ed25519");
    expect(releasesText).not.toContain("JWS");

    const flagsText = renderWrappedText(
      <RuntimeFlagsView
        activeRole="ops"
        regionCode="CN-Region"
        flags={SAMPLE_RUNTIME_FLAGS}
        flagMaxHours={24}
        reauthValidUntilEpochMs={NOW_MS + 120_000}
        nowMs={NOW_MS}
        onUpdateFlag={() => undefined}
      />,
    );
    expect(flagsText).toContain("禁用对冲语音合成");
    expect(flagsText).toContain("已关闭");
    expect(flagsText).not.toContain("DISABLED");
    expect(flagsText).not.toContain("ttl_hours");

    const alertsText = renderWrappedText(
      <AlertsView regionCode="CN-Region" alerts={SAMPLE_ALERTS} />,
    );
    expect(alertsText).toContain("响应服务水平目标（秒）");
    expect(alertsText).toContain("已送达");
    expect(alertsText).not.toContain("SLA");

    const incidentsText = renderWrappedText(
      <IncidentsView regionCode="CN-Region" incidents={SAMPLE_INCIDENTS} />,
    );
    expect(incidentsText).toContain("已缓解");
    expect(incidentsText).toContain("中国大陆区");

    const denylistText = renderWrappedText(
      <CacheDenylistView
        activeRole="ops"
        regionCode="CN-Region"
        entries={SAMPLE_CACHE_DENYLIST}
        reauthValidUntilEpochMs={NOW_MS + 120_000}
        nowMs={NOW_MS}
        onAddDenylist={() => undefined}
      />,
    );
    expect(denylistText).toContain("公共缓存下架禁读名单");
    expect(denylistText).toContain("响度超标");
    expect(denylistText).not.toContain("Denylist");

    const complianceText = renderWrappedText(
      <ComplianceView
        activeRole="compliance"
        regionCode="CN-Region"
        interceptions={SAMPLE_COMPLIANCE_INTERCEPTIONS}
        complaints={SAMPLE_COMPLIANCE_COMPLAINTS}
      />,
    );
    expect(complianceText).toContain("中国大陆区合规拦截记录");
    expect(complianceText).toContain("合成前已拦截");
    expect(complianceText).not.toContain("CN-Region 合规");

    const auditText = renderWrappedText(<AuditLogsView logs={SAMPLE_AUDIT_LOGS} />);
    expect(auditText).toContain("只追加不可变审计日志");
    expect(auditText).toContain("灰度发布配置");
    expect(auditText).not.toContain("Append-Only");
    expect(auditText).not.toContain("Before Summary");
  });
});
