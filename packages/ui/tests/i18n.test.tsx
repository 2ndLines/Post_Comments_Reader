import type { ColumnDef } from "@tanstack/react-table";
import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ConfigDiffViewer,
  ConfirmAction,
  CreditText,
  DetailDrawer,
  FINANCIAL_MASK_TEXT,
  FINANCIAL_MASK_TEXT_LOCALIZED,
  formatMillicredits,
  LanguageSwitcher,
  LocaleProvider,
  PcrUiProvider,
  RegionBadge,
  ResourceTable,
  RoleSwitcher,
  SUPPORTED_LOCALES,
  scanTsxFilesForAsciiViolations,
  scanTsxSourceForAsciiViolations,
  UsageBreakdown,
  useT,
  validateLocaleDictionary,
  ZH_CN_GLOSSARY,
} from "../src/index.ts";

function assertZeroAsciiRenderedText(html: string): void {
  const visibleText = html.replace(/<[^>]+>/g, "");
  expect(visibleText.match(/[A-Za-z]+/g)).toBeNull();

  const attrRegex = /\b(?:aria-label|title|placeholder)="([^"]*)"/g;
  let match = attrRegex.exec(html);
  while (match !== null) {
    const attrVal = match[1] ?? "";
    expect(attrVal.match(/[A-Za-z]+/g), `Unexpected ASCII in attribute: ${attrVal}`).toBeNull();
    match = attrRegex.exec(html);
  }
}

function TranslatedSampleView() {
  const t = useT({
    "sample.heading": "门禁摘要（共 {数量} 项）",
  });
  return createElement(
    "div",
    { "aria-label": t("term.asr") },
    t("sample.heading", { 数量: 16 }),
    " · ",
    t("gate.G1"),
  );
}

describe("@pcr/ui i18n, glossary, LanguageSwitcher & localization lint helpers", () => {
  it("exposes SUPPORTED_LOCALES strictly as ['zh-CN'] and LanguageSwitcher renders only 简体中文", () => {
    expect(SUPPORTED_LOCALES).toEqual(["zh-CN"]);
    const html = renderToStaticMarkup(
      createElement(LocaleProvider, null, createElement(LanguageSwitcher)),
    );
    expect(html).toContain("简体中文");
    expect(html).toContain('aria-label="界面语言"');
    const optionMatches = html.match(/<option[^>]*>([^<]*)<\/option>/g) ?? [];
    expect(optionMatches).toHaveLength(1);
    expect(optionMatches[0]).toContain("简体中文");
    // Ensure visible text and aria-label contain zero ASCII letters
    const visibleText = html.replace(/<[^>]+>/g, "");
    expect(/[A-Za-z]/.test(visibleText)).toBe(false);
  });

  it("provides type-safe useT() lookup and template interpolation inside LocaleProvider", () => {
    const html = renderToStaticMarkup(
      createElement(LocaleProvider, null, createElement(TranslatedSampleView)),
    );
    expect(html).toContain("门禁摘要（共 16 项）");
    expect(html).toContain("门禁一：原文防篡改");
    expect(html).toContain('aria-label="语音识别"');
  });

  it("ensures ZH_CN_GLOSSARY covers G1-G16 and canonical terms with zero ASCII letters", () => {
    const violations = validateLocaleDictionary(ZH_CN_GLOSSARY);
    expect(violations).toEqual([]);

    for (let idx = 1; idx <= 16; idx += 1) {
      const key = `gate.G${idx}` as keyof typeof ZH_CN_GLOSSARY;
      expect(ZH_CN_GLOSSARY[key]).toBeTruthy();
    }
    expect(ZH_CN_GLOSSARY["term.asr"]).toBe("语音识别");
    expect(ZH_CN_GLOSSARY["term.cer"]).toBe("字错率");
    expect(ZH_CN_GLOSSARY["term.ttfa"]).toBe("首段音频就绪耗时");
    expect(ZH_CN_GLOSSARY["term.micros"]).toBe("美元换算展示");
    expect(ZH_CN_GLOSSARY["term.mc"]).toBe("毫点");
  });

  it("validateLocaleDictionary catches ASCII letters and supports explicit allowlist", () => {
    const sample = {
      good_key: "纯中文标签",
      bad_key: "包含 English 缩写",
      allowed_key: "Legacy ASCII",
    };
    expect(validateLocaleDictionary(sample)).toHaveLength(2);
    const filtered = validateLocaleDictionary(sample, { allowlist: ["allowed_key"] });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.key).toBe("bad_key");
  });

  it("scanTsxSourceForAsciiViolations detects JSX text and aria-label/title/placeholder literals while allowing t() and TS generics", () => {
    const dirtyTsx = [
      'import type { ReactNode } from "react";',
      "export function Demo<T extends string>(items: Array<T>): ReactNode {",
      "  const ok = items.length > 0 && items.length < 10;",
      "  return (",
      '    <section aria-label="English Aria">',
      '      <input placeholder="Enter URL" title="Hover Tip" />',
      "      <span>Hello World</span>",
      "      <span>{ok ? t('good.key') : null}</span>",
      "    </section>",
      "  );",
      "}",
    ].join("\n");

    const violations = scanTsxSourceForAsciiViolations(dirtyTsx, "Demo.tsx");
    expect(violations.map((v) => v.kind)).toEqual([
      "attribute",
      "attribute",
      "attribute",
      "jsx-text",
    ]);
    expect(violations.map((v) => v.attributeName)).toEqual([
      "aria-label",
      "placeholder",
      "title",
      undefined,
    ]);

    const cleanTsx = [
      'import { useT } from "@pcr/ui";',
      "export function CleanDemo<T extends string>(items: Array<T>) {",
      "  const t = useT();",
      "  const hasItems = items.length > 0 && items.length < 5;",
      "  return (",
      "    <section aria-label={t('term.asr')}>",
      "      <input placeholder={t('term.url')} title={t('term.id')} />",
      "      <span>{hasItems ? t('term.tts') : t('term.llm')}</span>",
      "      <p>纯中文静态说明</p>",
      "    </section>",
      "  );",
      "}",
    ].join("\n");

    expect(
      scanTsxFilesForAsciiViolations([{ filePath: "CleanDemo.tsx", content: cleanTsx }]),
    ).toEqual([]);
  });

  it("supports zero-ASCII localizedOnly mode on RegionBadge, RoleSwitcher, and ConfigDiffViewer", () => {
    const regionHtml = renderToStaticMarkup(
      createElement(RegionBadge, { regionCode: "CN-Region", localizedOnly: true }),
    );
    expect(regionHtml).toContain("中国大陆区");
    expect(/[A-Za-z]/.test(regionHtml.replace(/<[^>]+>/g, ""))).toBe(false);

    const roleHtml = renderToStaticMarkup(
      createElement(RoleSwitcher, {
        activeRole: "viewer",
        assignedRoles: ["viewer", "ops"],
        localizedOnly: true,
        onSelectRole: () => undefined,
      }),
    );
    expect(roleHtml).toContain("只读");
    expect(roleHtml).toContain("运维");
    expect(/[A-Za-z]/.test(roleHtml.replace(/<[^>]+>/g, ""))).toBe(false);

    const diffHtml = renderToStaticMarkup(
      createElement(ConfigDiffViewer, {
        diffText: "",
        checksumSha256: "a".repeat(64),
        localizedOnly: true,
      }),
    );
    expect(diffHtml).toContain("统一配置差异预览");
    expect(diffHtml).toContain("摘要哈希");
  });

  it("supports zero-ASCII localizedOnly mode on CreditText and formatMillicredits", () => {
    expect(FINANCIAL_MASK_TEXT_LOCALIZED).toBe("••••（仅所有者可见）");
    expect(FINANCIAL_MASK_TEXT).toBe("••••（仅 owner 可见）");

    expect(formatMillicredits(12_500)).toBe("12,500 mc (12.500 cr)");
    expect(formatMillicredits(12_500, false, true)).toBe("12,500 毫点（12.500 额度）");
    expect(formatMillicredits(12_500, true, true)).toBe("+12,500 毫点（+12.500 额度）");
    expect(formatMillicredits(-450, false, true)).toBe("-450 毫点（-0.450 额度）");
    expect(formatMillicredits(Number.NaN, false, true)).toBe("--");

    const mcHtml = renderToStaticMarkup(
      createElement(CreditText, {
        kind: "mc",
        amountMc: 12_500,
        signed: true,
        localizedOnly: true,
      }),
    );
    expect(mcHtml).toContain("+12,500 毫点（+12.500 额度）");
    assertZeroAsciiRenderedText(mcHtml);

    const maskedCurrencyHtml = renderToStaticMarkup(
      createElement(CreditText, {
        kind: "currency",
        amountMicros: 845_120,
        currency: "CNY",
        financialVisible: false,
        localizedOnly: true,
      }),
    );
    expect(maskedCurrencyHtml).toContain(FINANCIAL_MASK_TEXT_LOCALIZED);
    assertZeroAsciiRenderedText(maskedCurrencyHtml);

    const visibleCurrencyHtml = renderToStaticMarkup(
      createElement(CreditText, {
        kind: "currency",
        amountMicros: 1_250_000,
        currency: "USD",
        financialVisible: true,
        localizedOnly: true,
      }),
    );
    expect(visibleCurrencyHtml).toContain("$1.25");
    assertZeroAsciiRenderedText(visibleCurrencyHtml);
  });

  it("supports zero-ASCII localizedOnly mode on UsageBreakdown across owner and non-owner views", () => {
    const maskedCnHtml = renderToStaticMarkup(
      createElement(UsageBreakdown, {
        regionCode: "CN-Region",
        windowHours: 24,
        financialVisible: false,
        localizedOnly: true,
        llmInputTokensTotal: 1_200_000,
        llmOutputTokensTotal: 340_000,
        ttsPrimaryCharsTotal: 920_000,
        ttsHedgedExtraCharsTotal: 42_500,
        ttsHedgedExtraCost: {
          amount_micros: 1_925_000,
          currency: "CNY",
          extra_chars: 42_500,
        },
      }),
    );
    expect(maskedCnHtml).toContain("中国大陆区");
    expect(maskedCnHtml).toContain("24 小时");
    expect(maskedCnHtml).toContain("非财务视图（金额脱敏）");
    expect(maskedCnHtml).toContain("大语言模型输入词元");
    expect(maskedCnHtml).toContain("大语言模型输出词元");
    expect(maskedCnHtml).toContain("语音合成主线字符数");
    expect(maskedCnHtml).toContain("语音对冲冗余字符数");
    expect(maskedCnHtml).toContain("语音对冲冗余费用");
    expect(maskedCnHtml).toContain(FINANCIAL_MASK_TEXT_LOCALIZED);
    assertZeroAsciiRenderedText(maskedCnHtml);

    const ownerGlobalHtml = renderToStaticMarkup(
      createElement(UsageBreakdown, {
        regionCode: "Global-Region",
        windowHours: 12,
        financialVisible: true,
        localizedOnly: true,
        llmInputTokensTotal: 500,
        llmOutputTokensTotal: 120,
        ttsPrimaryCharsTotal: 300,
        ttsHedgedExtraCharsTotal: 30,
        ttsHedgedExtraCost: {
          amount_micros: 500_000,
          currency: "USD",
          extra_chars: 30,
        },
      }),
    );
    expect(ownerGlobalHtml).toContain("海外区");
    expect(ownerGlobalHtml).toContain("12 小时");
    expect(ownerGlobalHtml).toContain("所有者财务视图");
    expect(ownerGlobalHtml).toContain("$0.50");
    assertZeroAsciiRenderedText(ownerGlobalHtml);

    const nullCostHtml = renderToStaticMarkup(
      createElement(UsageBreakdown, {
        regionCode: "CN-Region",
        windowHours: 6,
        financialVisible: true,
        localizedOnly: true,
        llmInputTokensTotal: 0,
        llmOutputTokensTotal: 0,
        ttsPrimaryCharsTotal: 0,
        ttsHedgedExtraCharsTotal: 0,
        ttsHedgedExtraCost: null,
      }),
    );
    expect(nullCostHtml).toContain("--");
    assertZeroAsciiRenderedText(nullCostHtml);
  });

  it("supports zero-ASCII localizedOnly mode on ConfirmAction across all states", () => {
    const nowMs = 1_760_000_000_000;

    const blockedReauthHtml = renderToStaticMarkup(
      createElement(ConfirmAction, {
        title: "批量补偿配额",
        description: "仅所有者可执行批量补偿",
        localizedOnly: true,
        reauthValidUntilEpochMs: null,
        nowMs,
        initialReason: "短",
        requireMakerChecker: true,
        onRequestReauth: () => undefined,
        onConfirm: () => undefined,
      }),
    );
    expect(blockedReauthHtml).toContain("通行密钥重验状态");
    expect(blockedReauthHtml).toContain("执行通行密钥重验");
    expect(blockedReauthHtml).toContain("未重验或已过期");
    expect(blockedReauthHtml).toContain("需完成有效通行密钥重验后方可提交");
    expect(blockedReauthHtml).toContain(
      "该高危操作启用双人审批：提交后需另一名具备审批权限的管理员复核生效。",
    );
    expect(blockedReauthHtml).toContain('placeholder="请输入操作原因说明..."');
    assertZeroAsciiRenderedText(blockedReauthHtml);

    const blockedReasonHtml = renderToStaticMarkup(
      createElement(ConfirmAction, {
        title: "强制回滚配置",
        description: "回滚至上一稳定版本",
        localizedOnly: true,
        reauthValidUntilEpochMs: nowMs + 60_000,
        nowMs,
        initialReason: "短",
        onConfirm: () => undefined,
      }),
    );
    expect(blockedReasonHtml).toContain("有效（剩余 60 秒）");
    expect(blockedReasonHtml).toContain("还需补充操作原因（至少 4 字）");
    assertZeroAsciiRenderedText(blockedReasonHtml);

    const readyHtml = renderToStaticMarkup(
      createElement(ConfirmAction, {
        title: "强制回滚配置",
        description: "回滚至上一稳定版本",
        localizedOnly: true,
        reauthValidUntilEpochMs: nowMs + 90_000,
        nowMs,
        initialReason: "应急故障隔离与恢复处理",
        onCancel: () => undefined,
        onConfirm: () => undefined,
      }),
    );
    expect(readyHtml).toContain("校验通过，可执行受控提交");
    assertZeroAsciiRenderedText(readyHtml);
  });

  it("verifies DetailDrawer and ResourceTable emit zero ASCII UI text with Chinese props", () => {
    const drawerRender = render(
      createElement(
        PcrUiProvider,
        null,
        createElement(
          DetailDrawer,
          { open: true, title: "操作详情", subtitle: "只读审计记录", onClose: () => undefined },
          createElement("div", null, "详情正文"),
        ),
      ),
    );
    const dialogEl = screen.getByRole("dialog");
    expect(dialogEl.textContent).toContain("操作详情");
    expect(dialogEl.textContent).toContain("详情正文");
    assertZeroAsciiRenderedText(dialogEl.outerHTML);
    drawerRender.unmount();

    interface RowItem {
      readonly id: string;
      readonly name: string;
    }
    const columns: readonly ColumnDef<RowItem, unknown>[] = [
      { accessorKey: "id", header: "编号" },
      { accessorKey: "name", header: "名称" },
    ];
    const tableHtml = renderToStaticMarkup(
      createElement(ResourceTable<RowItem>, {
        data: [{ id: "1001", name: "测试条目" }],
        columns,
      }),
    );
    assertZeroAsciiRenderedText(tableHtml);
  });
});
