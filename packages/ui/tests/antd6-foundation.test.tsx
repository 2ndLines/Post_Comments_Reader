import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ColumnDef } from "@tanstack/react-table";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntdApp, Empty, Form, Input } from "antd";
import dayjs from "dayjs";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  Button,
  buildPcrAntdTheme,
  ConfirmAction,
  createZodAntdRule,
  DetailDrawer,
  ErrorBoundary,
  PcrUiProvider,
  ResourceTable,
  scanTsxFilesForAsciiViolations,
  validateLocaleDictionary,
} from "../src/index.ts";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(PKG_DIR, "../..");

function collectTsxFiles(
  dirPath: string,
): { readonly filePath: string; readonly content: string }[] {
  const results: { readonly filePath: string; readonly content: string }[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      results.push({
        filePath: path.relative(PKG_DIR, full),
        content: fs.readFileSync(full, "utf8"),
      });
    }
  }
  return results;
}

function renderWithProvider(node: React.ReactElement) {
  return render(<PcrUiProvider>{node}</PcrUiProvider>);
}

describe("AC-1 & AC-6: @pcr/ui dependency hygiene and web app @layer CSS entries", () => {
  it("declares react/react-dom/antd/@ant-design/* in peerDependencies and removes shadcn/cn/radix-ui/tw-animate-css", () => {
    const uiPkg = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const adminPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "apps/admin-web/package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    const tbPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "apps/testbench/web/package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };

    for (const peerName of [
      "react",
      "react-dom",
      "antd",
      "@ant-design/cssinjs",
      "@ant-design/icons",
      "dayjs",
    ]) {
      expect(uiPkg.peerDependencies?.[peerName]).toBeDefined();
      expect(uiPkg.dependencies?.[peerName]).toBeUndefined();
    }

    for (const forbidden of [
      "shadcn",
      "cn",
      "radix-ui",
      "tw-animate-css",
      "class-variance-authority",
    ]) {
      expect(uiPkg.dependencies?.[forbidden]).toBeUndefined();
      expect(tbPkg.dependencies?.[forbidden]).toBeUndefined();
    }
    expect(adminPkg.dependencies?.["tw-animate-css"]).toBeUndefined();
  });

  it("declares Tailwind v4 + antd @layer order without shadcn/tailwind.css or self-referential CSS variables", () => {
    const cssPaths = [
      path.join(REPO_ROOT, "apps/admin-web/src/index.css"),
      path.join(REPO_ROOT, "apps/testbench/web/src/index.css"),
    ];
    const selfRefVarRe = /(--[a-z0-9-]+)\s*:\s*var\(\s*\1\s*\)/i;

    for (const cssPath of cssPaths) {
      const content = fs.readFileSync(cssPath, "utf8");
      const firstNonEmptyLine = content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      expect(firstNonEmptyLine).toBe("@layer theme, base, antd, components, utilities;");
      expect(content).not.toContain("shadcn/tailwind.css");
      expect(content).not.toContain("tw-animate-css");
      expect(selfRefVarRe.test(content)).toBe(false);
    }
  });
});

describe("AC-2: PcrUiProvider, ErrorBoundary, and createZodAntdRule", () => {
  function AppContextProbe() {
    const { message, modal, notification } = AntdApp.useApp();
    return (
      <div data-testid="app-context-probe">
        {typeof message.info === "function" &&
        typeof modal.confirm === "function" &&
        typeof notification.open === "function"
          ? "已接入"
          : "未接入"}
      </div>
    );
  }

  it("configures zhCN locale, AntdApp context, dayjs zh-cn locale, and light/dark theme tokens", () => {
    expect(dayjs.locale()).toBe("zh-cn");

    renderWithProvider(
      <>
        <AppContextProbe />
        <Empty />
      </>,
    );

    expect(screen.getByTestId("app-context-probe").textContent).toBe("已接入");
    expect(screen.getAllByText("暂无数据").length).toBeGreaterThanOrEqual(1);

    const lightTheme = buildPcrAntdTheme("light");
    const darkTheme = buildPcrAntdTheme("dark", { borderRadius: 12 });
    expect(lightTheme.token?.colorPrimary).toBe("#0F6B4E");
    expect(darkTheme.token?.colorPrimary).toBe("#34D399");
    expect(darkTheme.token?.borderRadius).toBe(12);
  });

  it("captures subtree render errors in ErrorBoundary with pure Chinese fallback and supports reset recovery", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onError = vi.fn();
    const onReset = vi.fn();

    function UnstableChild({ shouldThrow }: { readonly shouldThrow: boolean }) {
      if (shouldThrow) {
        throw new Error("INTERNAL_SECRET_STACK_DETAIL");
      }
      return <div>视图已恢复正常</div>;
    }

    function Harness() {
      const [broken, setBroken] = useState(true);
      return (
        <ErrorBoundary
          onError={onError}
          onReset={() => {
            onReset();
            setBroken(false);
          }}
        >
          <UnstableChild shouldThrow={broken} />
        </ErrorBoundary>
      );
    }

    try {
      const { container } = renderWithProvider(<Harness />);
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(screen.getByText("视图加载异常")).toBeTruthy();
      expect(container.textContent).not.toContain("INTERNAL_SECRET_STACK_DETAIL");
      expect(/[A-Za-z]/.test(container.textContent ?? "")).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: "重新加载视图" }));
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(screen.getByText("视图已恢复正常")).toBeTruthy();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("validates Form inputs with createZodAntdRule (direct validator and real antd Form integration)", async () => {
    const reasonSchema = z.string().trim().min(4, "操作原因至少输入 4 个字符");
    const rule = createZodAntdRule(reasonSchema);
    const validator = rule.validator;
    expect(typeof validator).toBe("function");

    if (validator) {
      await expect(validator(rule, "应急回滚处理", () => undefined)).resolves.toBeUndefined();
      await expect(validator(rule, "短", () => undefined)).rejects.toThrow(
        "操作原因至少输入 4 个字符",
      );
    }

    const fallbackRule = createZodAntdRule(z.number().int().positive());
    if (fallbackRule.validator) {
      await expect(fallbackRule.validator(fallbackRule, -1, () => undefined)).rejects.toThrow(
        "输入内容不符合校验要求",
      );
    }

    const overrideRule = createZodAntdRule(z.string().email(), "请输入有效的电子邮箱地址");
    if (overrideRule.validator) {
      await expect(
        overrideRule.validator(overrideRule, "not-an-email", () => undefined),
      ).rejects.toThrow("请输入有效的电子邮箱地址");
    }

    const onFinish = vi.fn();
    function ZodFormDemo() {
      return (
        <Form<{ readonly reason: string }> onFinish={onFinish}>
          <Form.Item name="reason" label="原因" rules={[createZodAntdRule(reasonSchema)]}>
            <Input aria-label="原因输入" />
          </Form.Item>
          <Button type="submit">提交校验</Button>
        </Form>
      );
    }

    renderWithProvider(<ZodFormDemo />);
    const input = screen.getByLabelText("原因输入");
    fireEvent.change(input, { target: { value: "短" } });
    fireEvent.click(screen.getByRole("button", { name: "提交校验" }));

    await waitFor(() => {
      expect(screen.getByText("操作原因至少输入 4 个字符")).toBeTruthy();
    });
    expect(onFinish).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "完整有效的审计原因" } });
    fireEvent.click(screen.getByRole("button", { name: "提交校验" }));

    await waitFor(() => {
      expect(onFinish).toHaveBeenCalledWith({ reason: "完整有效的审计原因" });
    });
  });
});

describe("AC-3: DetailDrawer antd Drawer modal interactions & destroyOnHidden", () => {
  it("renders open content, triggers onClose via close button and Escape key, and destroys hidden children", () => {
    const onClose = vi.fn();

    function StatefulDrawerBody() {
      const [draft, setDraft] = useState("初始草稿");
      return (
        <div>
          <span data-testid="drawer-body-text">抽屉正文内容</span>
          <input
            aria-label="草稿输入"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
      );
    }

    const { rerender } = renderWithProvider(
      <DetailDrawer
        open={true}
        title="账号详情"
        subtitle="只读审计视图"
        onClose={onClose}
        footer={<Button variant="outline">底部操作</Button>}
      >
        <StatefulDrawerBody />
      </DetailDrawer>,
    );

    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("账号详情")).toBeTruthy();
    expect(screen.getByText("只读审计视图")).toBeTruthy();
    expect(screen.getByTestId("drawer-body-text")).toBeTruthy();
    expect(screen.getByRole("button", { name: "底部操作" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("草稿输入"), { target: { value: "已修改内容" } });
    expect((screen.getByLabelText("草稿输入") as HTMLInputElement).value).toBe("已修改内容");

    fireEvent.click(screen.getByRole("button", { name: "关闭详情抽屉" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", code: "Escape", keyCode: 27 });
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <PcrUiProvider>
        <DetailDrawer open={false} title="账号详情" onClose={onClose}>
          <StatefulDrawerBody />
        </DetailDrawer>
      </PcrUiProvider>,
    );
    expect(screen.queryByTestId("drawer-body-text")).toBeNull();

    rerender(
      <PcrUiProvider>
        <DetailDrawer open={true} title="账号详情" onClose={onClose}>
          <StatefulDrawerBody />
        </DetailDrawer>
      </PcrUiProvider>,
    );
    expect((screen.getByLabelText("草稿输入") as HTMLInputElement).value).toBe("初始草稿");
  });
});

describe("AC-4: ConfirmAction render purity & jsdom form interaction", () => {
  const FIXED_NOW_MS = 1_760_000_000_000;

  it("does not directly call Date.now() in ConfirmAction render body and blocks/allows submit interactively", async () => {
    const confirmSource = fs.readFileSync(
      path.join(PKG_DIR, "src/components/ConfirmAction.tsx"),
      "utf8",
    );
    expect(confirmSource).not.toMatch(/renderNowMs\s*=\s*nowMs\s*\?\?\s*Date\.now\(\)/);

    const onConfirm = vi.fn();

    const { rerender } = renderWithProvider(
      <ConfirmAction
        title="强制回滚配置"
        description="回滚至上一稳定版本"
        localizedOnly
        requireMakerChecker
        reauthValidUntilEpochMs={null}
        nowMs={FIXED_NOW_MS}
        onConfirm={onConfirm}
      />,
    );

    const submitBtn = screen.getByRole("button", { name: "确认执行" }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.click(submitBtn);
    expect(onConfirm).not.toHaveBeenCalled();

    rerender(
      <PcrUiProvider>
        <ConfirmAction
          title="强制回滚配置"
          description="回滚至上一稳定版本"
          localizedOnly
          requireMakerChecker
          reauthValidUntilEpochMs={FIXED_NOW_MS + 120_000}
          nowMs={FIXED_NOW_MS}
          onConfirm={onConfirm}
        />
      </PcrUiProvider>,
    );

    const textarea = screen.getByLabelText("操作原因");
    fireEvent.change(textarea, { target: { value: "  短  " } });
    expect((screen.getByRole("button", { name: "确认执行" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: "  应急故障回滚与恢复处理  " } });
    const enabledSubmit = screen.getByRole("button", { name: "确认执行" }) as HTMLButtonElement;
    expect(enabledSubmit.disabled).toBe(false);

    fireEvent.click(enabledSubmit);
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith({ reason: "应急故障回滚与恢复处理" });
    });
  });

  it("expires reauth window cleanly via interval timer when nowMs is omitted", () => {
    vi.useFakeTimers();
    const baseMs = 1_760_000_000_000;
    vi.setSystemTime(baseMs);

    try {
      renderWithProvider(
        <ConfirmAction
          title="临时禁用开关"
          description="验证受控定时器刷新"
          localizedOnly
          reauthValidUntilEpochMs={baseMs + 2_000}
          initialReason="完整的操作原因说明"
          onConfirm={() => undefined}
        />,
      );

      expect((screen.getByRole("button", { name: "确认执行" }) as HTMLButtonElement).disabled).toBe(
        false,
      );

      act(() => {
        vi.advanceTimersByTime(3_000);
      });

      expect((screen.getByRole("button", { name: "确认执行" }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(screen.getByText("未重验或已过期")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ResourceTable antd Table interactions & AC-5/AC-7 checks", () => {
  interface SampleRow {
    readonly id: string;
    readonly name: string;
  }

  const columns: readonly ColumnDef<SampleRow, unknown>[] = [
    { accessorKey: "id", header: "编号" },
    { accessorKey: "name", header: "名称" },
  ];

  const rows: readonly SampleRow[] = [
    { id: "r-1", name: "甲条目" },
    { id: "r-2", name: "乙条目" },
    { id: "r-3", name: "丙条目" },
  ];

  it("responds to external pageSize changes, keyword filtering, and row click/keyboard triggers", () => {
    const onRowClick = vi.fn();
    const { rerender } = renderWithProvider(
      <ResourceTable<SampleRow>
        data={rows}
        columns={columns}
        pageSize={2}
        onRowClick={onRowClick}
      />,
    );

    expect(screen.getByText("共 3 条记录 · 第 1 / 2 页")).toBeTruthy();
    expect(screen.getByText("甲条目")).toBeTruthy();
    expect(screen.queryByText("丙条目")).toBeNull();

    fireEvent.click(screen.getByText("甲条目"));
    expect(onRowClick).toHaveBeenCalledWith({ id: "r-1", name: "甲条目" });

    rerender(
      <PcrUiProvider>
        <ResourceTable<SampleRow>
          data={rows}
          columns={columns}
          pageSize={5}
          onRowClick={onRowClick}
        />
      </PcrUiProvider>,
    );
    expect(screen.getByText("共 3 条记录 · 第 1 / 1 页")).toBeTruthy();
    expect(screen.getByText("丙条目")).toBeTruthy();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "乙条目" } });
    expect(screen.getByText("共 1 条记录 · 第 1 / 1 页")).toBeTruthy();
    expect(screen.queryByText("甲条目")).toBeNull();
  });

  it("verifies jsdom environment stubs and zero ASCII violations across all @pcr/ui TSX sources (AC-5 & AC-7)", () => {
    expect(typeof window.matchMedia).toBe("function");
    expect(typeof globalThis.ResizeObserver).toBe("function");

    const tsxFiles = collectTsxFiles(path.join(PKG_DIR, "src"));
    expect(tsxFiles.length).toBeGreaterThanOrEqual(12);
    expect(scanTsxFilesForAsciiViolations(tsxFiles)).toEqual([]);
    expect(validateLocaleDictionary({ "test.label": "全简体中文校验通过" })).toEqual([]);
  });
});
