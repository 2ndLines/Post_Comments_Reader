import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntdApp, Empty } from "antd";
import dayjs from "dayjs";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, TestbenchRootProvider } from "../src/App.tsx";
import { VoiceCalibrationView } from "../src/components/VoiceCalibrationView.tsx";
import { SAMPLE_CALIBRATION_REPORT, SAMPLE_FIXTURES } from "../src/lib/sample-data.ts";

const TESTBENCH_WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function AntdContextProbe() {
  const { message, modal, notification } = AntdApp.useApp();
  const ready =
    typeof message.info === "function" &&
    typeof modal.confirm === "function" &&
    typeof notification.open === "function";
  return <div data-testid="testbench-antd-context">{ready ? "上下文就绪" : "未就绪"}</div>;
}

function UnstableTestbenchView({ shouldThrow }: { readonly shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error("INTERNAL_TESTBENCH_STACK_SHOULD_NOT_LEAK");
  }
  return <div data-testid="recovered-testbench-view">台架视图已恢复</div>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Testbench Web antd@6 root provider, ErrorBoundary, and jsdom interaction adoption", () => {
  it("mounts @pcr/ui PcrUiProvider (StyleProvider layer, ConfigProvider zhCN, AntdApp) and dayjs zh-cn locale", () => {
    expect(typeof window.matchMedia).toBe("function");
    expect(typeof globalThis.ResizeObserver).toBe("function");
    expect(dayjs.locale()).toBe("zh-cn");

    render(
      <TestbenchRootProvider>
        <AntdContextProbe />
        <Empty />
      </TestbenchRootProvider>,
    );

    expect(screen.getByTestId("testbench-antd-context").textContent).toBe("上下文就绪");
    expect(screen.getAllByText("暂无数据").length).toBeGreaterThanOrEqual(1);

    const indexCss = fs.readFileSync(path.join(TESTBENCH_WEB_ROOT, "src/index.css"), "utf8");
    const firstLine = indexCss
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    expect(firstLine).toBe("@layer theme, base, antd, components, utilities;");

    const appSource = fs.readFileSync(path.join(TESTBENCH_WEB_ROOT, "src/App.tsx"), "utf8");
    expect(appSource).toContain("PcrUiProvider");
    expect(appSource).toContain("ErrorBoundary");
    expect(appSource).toContain("<Suspense");
    expect(appSource).not.toMatch(/from\s+["'](?:antd|@ant-design\/cssinjs)["']/);

    const registrySource = fs.readFileSync(
      path.join(TESTBENCH_WEB_ROOT, "src/pages/registry.tsx"),
      "utf8",
    );
    expect(registrySource).toContain("lazy(");

    const viteConfigSource = fs.readFileSync(
      path.join(TESTBENCH_WEB_ROOT, "vite.config.ts"),
      "utf8",
    );
    expect(viteConfigSource).toContain("resolveWebVendorChunk");
    expect(viteConfigSource).toContain("manualChunks");
  });

  it("isolates render errors via TestbenchRootProvider ErrorBoundary with pure Chinese fallback and reset recovery", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onError = vi.fn();
    const onReset = vi.fn();

    function RecoveryHarness() {
      const [broken, setBroken] = useState(true);
      return (
        <TestbenchRootProvider
          onError={onError}
          onReset={() => {
            onReset();
            setBroken(false);
          }}
        >
          <UnstableTestbenchView shouldThrow={broken} />
        </TestbenchRootProvider>
      );
    }

    try {
      const { container } = render(<RecoveryHarness />);
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(screen.getByText("视图加载异常")).toBeTruthy();
      expect(container.textContent).not.toContain("INTERNAL_TESTBENCH_STACK_SHOULD_NOT_LEAK");
      expect(/[A-Za-z]/.test(container.textContent ?? "")).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: "重新加载视图" }));
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("recovered-testbench-view").textContent).toBe("台架视图已恢复");
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("supports topbar session switching, sidebar hash navigation, and antd DetailDrawer Esc dismissal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 404 })),
    );

    const { container } = render(<App initialPageId="gates" />);

    const shell = container.querySelector("#pcr-tb-shell");
    expect(shell?.getAttribute("data-tb-region")).toBe("CN-Region");
    expect(shell?.getAttribute("data-tb-role")).toBe("tb-dev");
    expect(shell?.getAttribute("data-tb-env")).toBe("staging");
    expect(shell?.getAttribute("data-tb-evidence")).toBe("MOCK");

    const regionSelect = screen.getByLabelText("切换隔离运营区域");
    fireEvent.change(regionSelect, { target: { value: "Global-Region" } });
    expect(shell?.getAttribute("data-tb-region")).toBe("Global-Region");

    const evidenceSelect = screen.getByLabelText("切换证据模式");
    fireEvent.change(evidenceSelect, { target: { value: "REPLAY" } });
    expect(shell?.getAttribute("data-tb-evidence")).toBe("REPLAY");

    fireEvent.click(screen.getByRole("button", { name: "审批" }));
    expect(shell?.getAttribute("data-tb-role")).toBe("tb-approver");

    const fixturesLink = container.querySelector('a[data-page-id="fixtures"]');
    expect(fixturesLink).not.toBeNull();
    if (fixturesLink) {
      fireEvent.click(fixturesLink);
    }
    await waitFor(() => {
      expect(container.querySelector('[data-stub-page="fixtures"]')).not.toBeNull();
    });
    expect(window.location.hash).toBe("#/fixtures");

    const firstVisibleFixture = SAMPLE_FIXTURES.find((f) => f.category !== "cn_violation");
    expect(firstVisibleFixture).toBeDefined();
    if (firstVisibleFixture) {
      fireEvent.click(screen.getByText(firstVisibleFixture.fixture_id));
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toBeTruthy();
      expect(dialog.textContent).toContain(firstVisibleFixture.fixture_id);

      fireEvent.keyDown(dialog, { key: "Escape", code: "Escape", keyCode: 27 });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    }
  });

  it("enforces disabled export button in staging mode and invokes export callback in local mode", () => {
    const onExportLocalYaml = vi.fn();

    const { rerender } = render(
      <TestbenchRootProvider>
        <VoiceCalibrationView
          appEnv="staging"
          report={SAMPLE_CALIBRATION_REPORT}
          running={false}
          exporting={false}
          exportStatus={null}
          onRunCalibration={() => undefined}
          onExportLocalYaml={onExportLocalYaml}
        />
      </TestbenchRootProvider>,
    );

    const disabledBtn = screen.getByRole("button", { name: "导出至本机配置目录" });
    expect(disabledBtn.hasAttribute("disabled")).toBe(true);
    fireEvent.click(disabledBtn);
    expect(onExportLocalYaml).not.toHaveBeenCalled();

    rerender(
      <TestbenchRootProvider>
        <VoiceCalibrationView
          appEnv="local"
          report={{ ...SAMPLE_CALIBRATION_REPORT, can_export_local: true }}
          running={false}
          exporting={false}
          exportStatus={null}
          onRunCalibration={() => undefined}
          onExportLocalYaml={onExportLocalYaml}
        />
      </TestbenchRootProvider>,
    );

    const enabledBtn = screen.getByRole("button", { name: "导出至本机配置目录" });
    expect(enabledBtn.hasAttribute("disabled")).toBe(false);
    fireEvent.click(enabledBtn);
    expect(onExportLocalYaml).toHaveBeenCalledTimes(1);
  });
});
