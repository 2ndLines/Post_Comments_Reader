import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ColumnDef } from "@tanstack/react-table";
import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfigDiffViewer,
  ConfirmAction,
  CreditText,
  canSubmitConfirmAction,
  DetailDrawer,
  evaluateConfirmAction,
  FINANCIAL_MASK_TEXT,
  formatMicroCurrency,
  formatMillicredits,
  guardConfirmActionSubmit,
  JsonViewer,
  PcrUiProvider,
  RegionBadge,
  ResourceTable,
  RoleSwitcher,
  redactSensitiveJson,
  UsageBreakdown,
} from "../src/index.ts";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function srgbChannelToLinear(byteValue: number): number {
  const s = byteValue / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function hexToRelativeLuminance(hex: string): number {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = hexToRelativeLuminance(fgHex);
  const l2 = hexToRelativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssBlockHexTokens(cssText: string, selectorRegex: RegExp): Record<string, string> {
  const match = selectorRegex.exec(cssText);
  if (match === null || match[1] === undefined) {
    throw new Error(`Could not find CSS block matching ${selectorRegex.source}`);
  }
  const tokens: Record<string, string> = {};
  const varRegex = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g;
  let varMatch = varRegex.exec(match[1]);
  while (varMatch !== null) {
    const key = varMatch[1];
    const value = varMatch[2];
    if (key !== undefined && value !== undefined) {
      tokens[key] = value;
    }
    varMatch = varRegex.exec(match[1]);
  }
  return tokens;
}

describe("@pcr/ui JsonViewer & redactSensitiveJson", () => {
  it("recursively redacts all sensitive nested keys and prevents secret leakage into HTML", () => {
    const rawSecrets = [
      "ENC_EMAIL_999",
      "ENC_SESS_KEY_888",
      "sk-live-secret-api-key-777",
      "BEGIN_PRIVATE_PEM_666",
      "sid=raw-cookie-555",
      "Bearer raw-auth-header-444",
      "RC-9999-8888-7777",
      "dek-raw-bytes-333",
      "hmac-secret-222",
      "salt-value-111",
    ];

    const payload = {
      region_code: "CN-Region",
      canary_percent: 10,
      nested: {
        email_enc: rawSecrets[0],
        session_key_enc: rawSecrets[1],
        api_key: rawSecrets[2],
        deep: {
          private_key_pem: rawSecrets[3],
          cookie: rawSecrets[4],
          authorization: rawSecrets[5],
          recovery_code: rawSecrets[6],
          dek: rawSecrets[7],
          audit_hmac: rawSecrets[8],
          password_salt: rawSecrets[9],
        },
      },
      items: [{ token: "raw-nested-token-000", safe_label: "ok" }],
    };

    const redacted = redactSensitiveJson(payload) as Record<string, unknown>;
    expect(redacted.region_code).toBe("CN-Region");
    expect(redacted.canary_percent).toBe(10);

    const html = renderToStaticMarkup(
      createElement(JsonViewer, { data: payload, title: "Audit Payload" }),
    );
    expect(html).toContain("[REDACTED]");
    expect(html).toContain("CN-Region");
    expect(html).toContain("ok");
    for (const secret of rawSecrets) {
      expect(html).not.toContain(secret);
    }
    expect(html).not.toContain("raw-nested-token-000");
  });

  it("handles circular object references without throwing", () => {
    const circular: Record<string, unknown> = {
      status: "ok",
      api_key: "must-hide-circular-secret",
    };
    circular.self = circular;

    const redacted = redactSensitiveJson(circular) as Record<string, unknown>;
    expect(redacted.status).toBe("ok");
    expect(redacted.api_key).toBe("[REDACTED]");
    expect(redacted.self).toBe("[CIRCULAR]");

    const html = renderToStaticMarkup(createElement(JsonViewer, { data: circular }));
    expect(html).toContain("[CIRCULAR]");
    expect(html).not.toContain("must-hide-circular-secret");
  });

  it("redacts *_enc, uppercase DEK/PEM key variants, value-level PEM/Bearer/sk secrets, and BigInt safely", () => {
    const pemBlock =
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ\n-----END PRIVATE KEY-----";
    const bearerSecret = "Bearer eyJhbGciOiJFZERTQSJ9.superSecretTokenPayload123456";
    const skSecret = "sk-proj-secretKeyValue987654321";

    const payload = {
      DEKB64: "raw-dekb64-val",
      WRAPPEDDEK: "raw-wrappeddek-val",
      privateKeyPem: "raw-pkpem-val",
      "email-enc": "raw-email-enc-val",
      sessionKeyEnc: "raw-sess-enc-val",
      "x-api-key": "raw-x-api-key-val",
      bearerToken: "raw-bearer-tok-val",
      refreshToken: "raw-refresh-tok-val",
      dekB64: "raw-dekb64-camel-val",
      wrappedDek: "raw-wrappeddek-camel-val",
      phone_enc: "raw-phone-enc-val",
      raw_content_enc: "raw-content-enc-val",
      note: `Embedded key:\n${pemBlock}\nAuth: ${bearerSecret}\nVendor: ${skSecret}`,
      safe_encoding: "utf-8",
      ledger_sequence_bigint: 9_007_199_254_740_993n,
    };

    const redacted = redactSensitiveJson(payload) as Record<string, unknown>;
    for (const key of [
      "DEKB64",
      "WRAPPEDDEK",
      "privateKeyPem",
      "email-enc",
      "sessionKeyEnc",
      "x-api-key",
      "bearerToken",
      "refreshToken",
      "dekB64",
      "wrappedDek",
      "phone_enc",
      "raw_content_enc",
    ]) {
      expect(redacted[key], `Expected key ${key} to be redacted`).toBe("[REDACTED]");
    }
    expect(redacted.safe_encoding).toBe("utf-8");
    expect(redacted.ledger_sequence_bigint).toBe("9007199254740993");
    expect(String(redacted.note)).not.toContain("MIIEvQIBADAN");
    expect(String(redacted.note)).not.toContain("superSecretTokenPayload123456");
    expect(String(redacted.note)).not.toContain(skSecret);
    expect(String(redacted.note)).toContain("[REDACTED]");

    const html = renderToStaticMarkup(createElement(JsonViewer, { data: payload }));
    expect(html).toContain("9007199254740993");
    expect(html).not.toContain("raw-dekb64-val");
    expect(html).not.toContain("raw-phone-enc-val");
    expect(html).not.toContain("MIIEvQIBADAN");
    expect(html).not.toContain("superSecretTokenPayload123456");
    expect(html).not.toContain(skSecret);
  });
});

describe("@pcr/ui ConfirmAction guardrails", () => {
  const nowMs = 1_760_000_000_000;

  it("blocks submit when reason is empty/<4 chars or reauth is missing/expired", () => {
    expect(
      canSubmitConfirmAction({
        reason: "",
        reauthValidUntilEpochMs: nowMs + 60_000,
        nowMs,
      }),
    ).toBe(false);

    expect(
      canSubmitConfirmAction({
        reason: "   ab ",
        reauthValidUntilEpochMs: nowMs + 60_000,
        nowMs,
      }),
    ).toBe(false);

    expect(
      canSubmitConfirmAction({
        reason: "emergency failover rollback",
        reauthValidUntilEpochMs: null,
        nowMs,
      }),
    ).toBe(false);

    expect(
      canSubmitConfirmAction({
        reason: "emergency failover rollback",
        reauthValidUntilEpochMs: nowMs,
        nowMs,
      }),
    ).toBe(false);

    const validEval = evaluateConfirmAction({
      reason: "incident-42 rollback",
      reauthValidUntilEpochMs: nowMs + 120_000,
      nowMs,
    });
    expect(validEval.canSubmit).toBe(true);
    expect(validEval.blockingCode).toBeNull();
    expect(validEval.remainingReauthSec).toBe(120);
  });

  it("refuses to fire onConfirm when blocked and fires with trimmed reason when valid", () => {
    const onConfirmBlocked = vi.fn();
    const blockedResult = guardConfirmActionSubmit(
      {
        reason: "no",
        reauthValidUntilEpochMs: nowMs + 60_000,
        nowMs,
      },
      onConfirmBlocked,
    );
    expect(blockedResult).toBe(false);
    expect(onConfirmBlocked).not.toHaveBeenCalled();

    const expiredResult = guardConfirmActionSubmit(
      {
        reason: "valid incident reason",
        reauthValidUntilEpochMs: nowMs - 1_000,
        nowMs,
      },
      onConfirmBlocked,
    );
    expect(expiredResult).toBe(false);
    expect(onConfirmBlocked).not.toHaveBeenCalled();

    const onConfirmValid = vi.fn();
    const validResult = guardConfirmActionSubmit(
      {
        reason: "  valid incident reason  ",
        reauthValidUntilEpochMs: nowMs + 90_000,
        nowMs,
      },
      onConfirmValid,
    );
    expect(validResult).toBe(true);
    expect(onConfirmValid).toHaveBeenCalledWith({ reason: "valid incident reason" });
  });

  it("renders disabled submit state, blocking code, and Maker-Checker banner accurately", () => {
    const blockedHtml = renderToStaticMarkup(
      createElement(ConfirmAction, {
        title: "批量补偿配额",
        description: "仅 owner 可执行批量补偿",
        reauthValidUntilEpochMs: null,
        nowMs,
        initialReason: "短",
        requireMakerChecker: true,
        onConfirm: () => undefined,
      }),
    );
    expect(blockedHtml).toContain('data-confirm-disabled="true"');
    expect(blockedHtml).toContain('data-maker-checker="required"');
    expect(blockedHtml).toContain("disabled");

    const readyHtml = renderToStaticMarkup(
      createElement(ConfirmAction, {
        title: "批量补偿配额",
        description: "仅 owner 可执行批量补偿",
        reauthValidUntilEpochMs: nowMs + 180_000,
        nowMs,
        initialReason: "INC-2026-01 故障补偿",
        onConfirm: () => undefined,
      }),
    );
    expect(readyHtml).toContain('data-confirm-disabled="false"');
  });

  it("blocks Infinity, -Infinity, NaN reauth timestamps and clamps minReasonLength <= 0", () => {
    const onConfirm = vi.fn();
    for (const badReauth of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]) {
      const evaluation = evaluateConfirmAction({
        reason: "valid incident reason",
        reauthValidUntilEpochMs: badReauth,
        nowMs,
      });
      expect(evaluation.reauthValid).toBe(false);
      expect(evaluation.remainingReauthSec).toBe(0);
      expect(evaluation.canSubmit).toBe(false);
      expect(
        guardConfirmActionSubmit(
          { reason: "valid incident reason", reauthValidUntilEpochMs: badReauth, nowMs },
          onConfirm,
        ),
      ).toBe(false);
    }

    const nanNowEval = evaluateConfirmAction({
      reason: "valid incident reason",
      reauthValidUntilEpochMs: nowMs + 60_000,
      nowMs: Number.NaN,
    });
    expect(nanNowEval.canSubmit).toBe(false);

    for (const badMinLen of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const evalWhitespace = evaluateConfirmAction({
        reason: "   ",
        minReasonLength: badMinLen,
        reauthValidUntilEpochMs: nowMs + 60_000,
        nowMs,
      });
      expect(evalWhitespace.canSubmit).toBe(false);
      expect(
        guardConfirmActionSubmit(
          {
            reason: "   ",
            minReasonLength: badMinLen,
            reauthValidUntilEpochMs: nowMs + 60_000,
            nowMs,
          },
          onConfirm,
        ),
      ).toBe(false);
    }
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("@pcr/ui CreditText & UsageBreakdown lossless formatting and masking", () => {
  it("formats millicredits and micro-currency losslessly without float drift", () => {
    expect(formatMillicredits(12_500)).toBe("12,500 mc (12.500 cr)");
    expect(formatMillicredits(-450)).toBe("-450 mc (-0.450 cr)");
    expect(formatMicroCurrency(1_000_001, "USD")).toBe("$1.000001");
    expect(formatMicroCurrency(2_500_000, "CNY")).toBe("¥2.50");
    expect(formatMicroCurrency(300_000, "USD")).toBe("$0.30");
  });

  it("hides currency when financialVisible is false and displays exact split hedged cost for owner", () => {
    const maskedCredit = renderToStaticMarkup(
      createElement(CreditText, {
        kind: "currency",
        amountMicros: 845_120,
        currency: "CNY",
        financialVisible: false,
      }),
    );
    expect(maskedCredit).toContain(FINANCIAL_MASK_TEXT);
    expect(maskedCredit).not.toContain("0.84512");
    expect(maskedCredit).not.toContain("¥");

    const visibleCredit = renderToStaticMarkup(
      createElement(CreditText, {
        kind: "currency",
        amountMicros: 845_120,
        currency: "CNY",
        financialVisible: true,
      }),
    );
    expect(visibleCredit).toContain("¥0.84512");
    expect(visibleCredit).not.toContain(FINANCIAL_MASK_TEXT);

    const hiddenUsage = renderToStaticMarkup(
      createElement(UsageBreakdown, {
        regionCode: "CN-Region",
        windowHours: 24,
        financialVisible: false,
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
    expect(hiddenUsage).toContain("42,500");
    expect(hiddenUsage).toContain(FINANCIAL_MASK_TEXT);
    expect(hiddenUsage).not.toContain("1.925");

    const ownerUsage = renderToStaticMarkup(
      createElement(UsageBreakdown, {
        regionCode: "CN-Region",
        windowHours: 24,
        financialVisible: true,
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
    expect(ownerUsage).toContain("¥1.925");
    expect(ownerUsage).toContain("42,500");
  });

  it("handles non-finite/negative/float values safely and distinguishes owner null cost from masked cost", () => {
    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatMillicredits(badNum)).toBe("--");
      expect(formatMicroCurrency(badNum, "USD")).toBe("--");
    }

    expect(formatMillicredits(-500)).toBe("-500 mc (-0.500 cr)");
    expect(formatMillicredits(-1_500)).toBe("-1,500 mc (-1.500 cr)");
    expect(formatMillicredits(12_500.9)).toBe("12,500 mc (12.500 cr)");
    expect(formatMicroCurrency(-50_000, "USD")).toBe("-$0.05");

    const invalidUsageHtml = renderToStaticMarkup(
      createElement(UsageBreakdown, {
        regionCode: "Global-Region",
        windowHours: 24,
        financialVisible: true,
        llmInputTokensTotal: Number.NaN,
        llmOutputTokensTotal: -200,
        ttsPrimaryCharsTotal: 1_000,
        ttsHedgedExtraCharsTotal: -60,
        ttsHedgedExtraCost: null,
      }),
    );
    expect(invalidUsageHtml).not.toContain("NaN");
    expect(invalidUsageHtml).not.toContain("-6.");
    expect(invalidUsageHtml).toContain("0.00%");
    expect(invalidUsageHtml).toContain('data-masked="false"');
    expect(invalidUsageHtml).toContain("--");
    expect(invalidUsageHtml).not.toContain(FINANCIAL_MASK_TEXT);
  });
});

describe("@pcr/ui operational components & primitives", () => {
  it("renders RegionBadge, RoleSwitcher, ResourceTable, DetailDrawer, ConfigDiffViewer, and primitives", () => {
    const cnBadge = renderToStaticMarkup(createElement(RegionBadge, { regionCode: "CN-Region" }));
    const globalBadge = renderToStaticMarkup(
      createElement(RegionBadge, { regionCode: "Global-Region" }),
    );
    expect(cnBadge).toContain('data-region-code="CN-Region"');
    expect(cnBadge).toContain('data-non-hideable="true"');
    expect(globalBadge).toContain('data-region-code="Global-Region"');

    const switcherHtml = renderToStaticMarkup(
      createElement(RoleSwitcher, {
        activeRole: "viewer",
        assignedRoles: ["viewer", "ops"],
        onSelectRole: () => undefined,
      }),
    );
    expect(switcherHtml).toContain('data-role="viewer"');
    expect(switcherHtml).toContain('data-active="true"');
    expect(switcherHtml).toContain('data-assigned="false"');
    expect(switcherHtml).toContain('data-requires-reauth="true"');

    interface RowItem {
      readonly id: string;
      readonly label: string;
    }
    const columns: readonly ColumnDef<RowItem, unknown>[] = [
      { accessorKey: "id", header: "ID" },
      { accessorKey: "label", header: "Label" },
    ];
    const tableHtml = renderToStaticMarkup(
      createElement(ResourceTable<RowItem>, {
        data: [{ id: "r1", label: "Row One" }],
        columns,
      }),
    );
    expect(tableHtml).toContain("min-w-0");
    expect(tableHtml).toContain("overflow-x-auto");
    expect(tableHtml).toContain("Row One");

    const closedRender = render(
      createElement(
        PcrUiProvider,
        null,
        createElement(
          DetailDrawer,
          { open: false, title: "Drawer", onClose: () => undefined },
          createElement("div", null, "Hidden Body"),
        ),
      ),
    );
    expect(screen.queryByText("Hidden Body")).toBeNull();
    closedRender.unmount();

    const openRender = render(
      createElement(
        PcrUiProvider,
        null,
        createElement(
          DetailDrawer,
          { open: true, title: "Account Detail", onClose: () => undefined },
          createElement("div", null, "Visible Body"),
        ),
      ),
    );
    const dialogEl = screen.getByRole("dialog");
    expect(dialogEl.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByText("Visible Body")).toBeTruthy();
    openRender.unmount();

    const diffHtml = renderToStaticMarkup(
      createElement(ConfigDiffViewer, {
        diffText: "@@ -1,2 +1,2 @@\n-gain_db: 0.0\n+gain_db: -1.4\n unchanged: true",
        checksumSha256: "a".repeat(64),
        title: "voices/cn.yaml",
      }),
    );
    expect(diffHtml).toContain('data-diff-line="add"');
    expect(diffHtml).toContain('data-diff-line="remove"');
    expect(diffHtml).toContain("aaaaaaaaaaaa");

    const cardHtml = renderToStaticMarkup(
      createElement(
        Card,
        null,
        createElement(CardHeader, null, createElement(CardTitle, null, "Primitives")),
        createElement(
          CardContent,
          null,
          createElement(Button, null, "Action"),
          createElement(Badge, { variant: "ok" }, "OK"),
        ),
      ),
    );
    expect(cardHtml).toContain('data-slot="button"');
    expect(cardHtml).toContain('data-slot="badge"');
    expect(cardHtml).toContain('data-slot="card"');
  });
});

describe("@pcr/ui WCAG 2.1 AA contrast & data-slot collision redlines", () => {
  it("achieves >= 4.5:1 contrast for primary text, buttons, and region badges in both light and dark themes", () => {
    const tokensCss = fs.readFileSync(path.join(PKG_DIR, "src/styles/tokens.css"), "utf8");
    const light = extractCssBlockHexTokens(tokensCss, /:root\s*\{([\s\S]*?)\}/);
    const dark = extractCssBlockHexTokens(tokensCss, /\[data-mode="dark"\][\s\S]*?\{([\s\S]*?)\}/);

    const pairsToVerify: readonly (readonly [string, string])[] = [
      ["--color-ink", "--color-paper"],
      ["--color-ink", "--color-surface-elevated"],
      ["--color-muted", "--color-paper"],
      ["--color-accent-ink", "--color-accent"],
      ["--color-region-cn-fg", "--color-region-cn-bg"],
      ["--color-region-global-fg", "--color-region-global-bg"],
    ];

    for (const [fgKey, bgKey] of pairsToVerify) {
      const lightFg = light[fgKey];
      const lightBg = light[bgKey];
      expect(lightFg, `Missing light token ${fgKey}`).toBeDefined();
      expect(lightBg, `Missing light token ${bgKey}`).toBeDefined();
      if (lightFg !== undefined && lightBg !== undefined) {
        expect(
          wcagContrastRatio(lightFg, lightBg),
          `Light contrast ${fgKey}/${bgKey} must be >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      const darkFg = dark[fgKey];
      const darkBg = dark[bgKey];
      expect(darkFg, `Missing dark token ${fgKey}`).toBeDefined();
      expect(darkBg, `Missing dark token ${bgKey}`).toBeDefined();
      if (darkFg !== undefined && darkBg !== undefined) {
        expect(
          wcagContrastRatio(darkFg, darkBg),
          `Dark contrast ${fgKey}/${bgKey} must be >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("scopes slot styling strictly to figure[data-slot] with zero bare [data-slot] selectors", () => {
    const baseCss = fs.readFileSync(path.join(PKG_DIR, "src/styles/base.css"), "utf8");
    const strippedCss = baseCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(strippedCss).toContain("figure[data-slot]");
    const bareDataSlotRegex = /(?:^|[\s,{])\[data-slot(?:[=\]]|\s)/m;
    expect(bareDataSlotRegex.test(strippedCss)).toBe(false);
  });
});
