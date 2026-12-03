import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntdApp, Empty } from "antd";
import dayjs from "dayjs";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { AdminRootProvider, App } from "../src/App.tsx";

const ADMIN_WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function AntdContextProbe() {
  const { message, modal, notification } = AntdApp.useApp();
  const ready =
    typeof message.info === "function" &&
    typeof modal.confirm === "function" &&
    typeof notification.open === "function";
  return <div data-testid="admin-antd-context">{ready ? "上下文就绪" : "未就绪"}</div>;
}

function UnstableDomainView({ shouldThrow }: { readonly shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error("INTERNAL_TRACE_SHOULD_NOT_LEAK");
  }
  return <div data-testid="recovered-view">业务视图已恢复</div>;
}

describe("Admin Web antd@6 root provider, ErrorBoundary, and jsdom interaction adoption", () => {
  it("mounts @pcr/ui PcrUiProvider (StyleProvider layer, ConfigProvider zhCN, AntdApp) and dayjs zh-cn locale", () => {
    expect(typeof window.matchMedia).toBe("function");
    expect(typeof globalThis.ResizeObserver).toBe("function");
    expect(dayjs.locale()).toBe("zh-cn");

    render(
      <AdminRootProvider>
        <AntdContextProbe />
        <Empty />
      </AdminRootProvider>,
    );

    expect(screen.getByTestId("admin-antd-context").textContent).toBe("上下文就绪");
    expect(screen.getAllByText("暂无数据").length).toBeGreaterThanOrEqual(1);

    const indexCss = fs.readFileSync(path.join(ADMIN_WEB_ROOT, "src/index.css"), "utf8");
    const firstLine = indexCss
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    expect(firstLine).toBe("@layer theme, base, antd, components, utilities;");

    const appSource = fs.readFileSync(path.join(ADMIN_WEB_ROOT, "src/App.tsx"), "utf8");
    expect(appSource).toContain("PcrUiProvider");
    expect(appSource).toContain("ErrorBoundary");
    expect(appSource).toContain("lazy(");
    expect(appSource).toContain("<Suspense");
    expect(appSource).not.toMatch(/from\s+["'](?:antd|@ant-design\/cssinjs)["']/);

    const viteConfigSource = fs.readFileSync(path.join(ADMIN_WEB_ROOT, "vite.config.ts"), "utf8");
    expect(viteConfigSource).toContain("resolveWebVendorChunk");
    expect(viteConfigSource).toContain("manualChunks");
  });

  it("isolates render errors via AdminRootProvider ErrorBoundary with pure Chinese fallback and reset recovery", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onError = vi.fn();
    const onReset = vi.fn();

    function RecoveryHarness() {
      const [broken, setBroken] = useState(true);
      return (
        <AdminRootProvider
          onError={onError}
          onReset={() => {
            onReset();
            setBroken(false);
          }}
        >
          <UnstableDomainView shouldThrow={broken} />
        </AdminRootProvider>
      );
    }

    try {
      const { container } = render(<RecoveryHarness />);
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(screen.getByText("视图加载异常")).toBeTruthy();
      expect(container.textContent).not.toContain("INTERNAL_TRACE_SHOULD_NOT_LEAK");
      expect(/[A-Za-z]/.test(container.textContent ?? "")).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: "重新加载视图" }));
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("recovered-view").textContent).toBe("业务视图已恢复");
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("supports dark/light theme sync, Passkey reauth role elevation, domain navigation, and feedback drawer lifecycle", async () => {
    const { container } = render(<App />);

    await waitFor(() => {
      expect(container.querySelector('[data-view="dashboard"]')).not.toBeNull();
    });

    const shellRoot = container.querySelector("[data-mode]");
    expect(shellRoot?.getAttribute("data-mode")).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "切换至深色模式" }));
    expect(shellRoot?.getAttribute("data-mode")).toBe("dark");
    expect(screen.getByRole("button", { name: "切换至浅色模式" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "切换至浅色模式" }));
    expect(shellRoot?.getAttribute("data-mode")).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "运维" }));
    expect(container.textContent).toContain("切换高权限角色前请先完成通行密钥重验");
    expect(container.querySelector('[data-nav-domain="feedback"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /重\s*验/ }));
    expect(container.textContent).toContain("通行密钥重验已刷新");

    fireEvent.click(screen.getByRole("button", { name: "运维" }));
    expect(container.textContent).toContain("已切换活跃角色至 运维");
    const feedbackNav = container.querySelector('[data-nav-domain="feedback"]');
    expect(feedbackNav).not.toBeNull();

    if (feedbackNav) {
      fireEvent.click(feedbackNav);
    }
    await waitFor(() => {
      expect(container.querySelector('[data-view="feedback"]')).not.toBeNull();
    });

    fireEvent.click(await screen.findByText("fbk_cn_20261128_01"));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeTruthy();
    expect(screen.getByText("意见详情 · fbk_cn_20261128_01")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape", code: "Escape", keyCode: 27 });
    await waitFor(() => {
      expect(screen.queryByText("意见详情 · fbk_cn_20261128_01")).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "只读" }));
    await waitFor(() => {
      expect(container.querySelector('[data-view="dashboard"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-nav-domain="feedback"]')).toBeNull();
  });
});
