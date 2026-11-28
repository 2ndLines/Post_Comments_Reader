import { useEffect, useState } from "react";
import type { TestbenchPageId } from "./testbench-types.ts";

export interface ParsedTestbenchRoute {
  readonly pageId: TestbenchPageId;
  readonly paramId: string | null;
}

export interface TestbenchRouteEntry {
  readonly pageId: TestbenchPageId;
  readonly hashPath: string;
}

export const TESTBENCH_ROUTE_TABLE: readonly TestbenchRouteEntry[] = [
  { pageId: "single-run", hashPath: "/run" },
  { pageId: "run-detail", hashPath: "/runs/detail" },
  { pageId: "run-history", hashPath: "/runs" },
  { pageId: "suites", hashPath: "/suites" },
  { pageId: "compare", hashPath: "/compare" },
  { pageId: "fixtures", hashPath: "/fixtures" },
  { pageId: "calibration", hashPath: "/calibration" },
  { pageId: "vendors", hashPath: "/vendors" },
  { pageId: "gates", hashPath: "/gates" },
  { pageId: "attestations", hashPath: "/attestations" },
  { pageId: "client-results", hashPath: "/client-results" },
  { pageId: "failures", hashPath: "/failures" },
  { pageId: "waivers", hashPath: "/waivers" },
  { pageId: "baselines", hashPath: "/baselines" },
  { pageId: "recordings", hashPath: "/recordings" },
  { pageId: "reviews", hashPath: "/reviews" },
  { pageId: "thresholds", hashPath: "/thresholds" },
  { pageId: "reconciliation", hashPath: "/reconciliation" },
  { pageId: "cost", hashPath: "/cost" },
  { pageId: "sample-packs", hashPath: "/sample-packs" },
  { pageId: "qual", hashPath: "/qual" },
  { pageId: "audit", hashPath: "/audit" },
];

const EXACT_PATH_TO_PAGE: ReadonlyMap<string, TestbenchPageId> = new Map(
  TESTBENCH_ROUTE_TABLE.map((entry) => [entry.hashPath, entry.pageId]),
);

const PAGE_TO_PATH: ReadonlyMap<TestbenchPageId, string> = new Map(
  TESTBENCH_ROUTE_TABLE.map((entry) => [entry.pageId, entry.hashPath]),
);

export function parseHashRoute(rawHash: string): ParsedTestbenchRoute {
  const cleaned = rawHash.replace(/^#/, "").trim();
  if (cleaned === "" || cleaned === "/") {
    return { pageId: "gates", paramId: null };
  }
  const normalized = cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
  const exact = EXACT_PATH_TO_PAGE.get(normalized);
  if (exact !== undefined) {
    return { pageId: exact, paramId: null };
  }
  if (normalized.startsWith("/runs/")) {
    const runId = normalized.slice("/runs/".length);
    return { pageId: "run-detail", paramId: runId.length > 0 ? runId : null };
  }
  return { pageId: "gates", paramId: null };
}

export function buildHashHref(pageId: TestbenchPageId, paramId?: string | null): string {
  if (pageId === "run-detail" && paramId) {
    return `#/runs/${encodeURIComponent(paramId)}`;
  }
  const basePath = PAGE_TO_PATH.get(pageId) ?? "/gates";
  return `#${basePath}`;
}

export function useHashRoute(initialPageId: TestbenchPageId = "gates") {
  const [route, setRoute] = useState<ParsedTestbenchRoute>(() => {
    if (typeof window === "undefined" || !window.location.hash) {
      return { pageId: initialPageId, paramId: null };
    }
    return parseHashRoute(window.location.hash);
  });

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const handleHashChange = () => {
      setRoute(parseHashRoute(window.location.hash));
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

  function navigate(pageId: TestbenchPageId, paramId?: string | null) {
    const nextHash = buildHashHref(pageId, paramId);
    if (typeof window !== "undefined") {
      window.location.hash = nextHash;
    }
    setRoute({ pageId, paramId: paramId ?? null });
  }

  return { route, navigate };
}
