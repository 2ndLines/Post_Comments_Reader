import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ConfigDiffViewer,
  LanguageSwitcher,
  LocaleProvider,
  RegionBadge,
  RoleSwitcher,
  SUPPORTED_LOCALES,
  ZH_CN_GLOSSARY,
  scanTsxFilesForAsciiViolations,
  scanTsxSourceForAsciiViolations,
  useT,
  validateLocaleDictionary,
} from "../src/index.ts";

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
});
