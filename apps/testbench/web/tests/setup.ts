import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

function installJsdomBrowserStubs(): void {
  if (typeof window === "undefined") {
    return;
  }

  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string): MediaQueryList => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }

  if (typeof globalThis.ResizeObserver !== "function") {
    class ResizeObserverStub implements ResizeObserver {
      public observe(): void {
        // jsdom does not implement ResizeObserver layout measurements
      }
      public unobserve(): void {
        // no-op stub
      }
      public disconnect(): void {
        // no-op stub
      }
    }
    globalThis.ResizeObserver = ResizeObserverStub;
  }

  const nativeGetComputedStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = (elt: Element, _pseudoElt?: string | null): CSSStyleDeclaration =>
    nativeGetComputedStyle(elt);

  window.scrollTo = () => undefined;

  if (typeof HTMLCanvasElement !== "undefined") {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      writable: true,
      configurable: true,
      value: () => null,
    });
  }
}

installJsdomBrowserStubs();

const ANTD_DEPRECATION_MARKER = "[antd:";

function formatConsoleArgs(args: readonly unknown[]): string {
  return args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" ");
}

let capturedAntdWarnings: string[] = [];
let errorSpy: ReturnType<typeof vi.spyOn> | null = null;
let warnSpy: ReturnType<typeof vi.spyOn> | null = null;

beforeEach(() => {
  capturedAntdWarnings = [];
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);

  errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    const formatted = formatConsoleArgs(args);
    if (formatted.includes(ANTD_DEPRECATION_MARKER)) {
      capturedAntdWarnings.push(formatted);
      return;
    }
    origError(...args);
  });

  warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    const formatted = formatConsoleArgs(args);
    if (formatted.includes(ANTD_DEPRECATION_MARKER)) {
      capturedAntdWarnings.push(formatted);
      return;
    }
    origWarn(...args);
  });
});

afterEach(() => {
  cleanup();
  if (typeof window !== "undefined" && window.location.hash !== "") {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  errorSpy?.mockRestore();
  warnSpy?.mockRestore();
  errorSpy = null;
  warnSpy = null;

  if (capturedAntdWarnings.length > 0) {
    const messages = capturedAntdWarnings.join("\n");
    capturedAntdWarnings = [];
    throw new Error(`Detected forbidden Ant Design console deprecation warning(s):\n${messages}`);
  }
});
