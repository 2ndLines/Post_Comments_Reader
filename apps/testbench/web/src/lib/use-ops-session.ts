import type {
  EvidenceLevel,
  RegionCode,
  RunnerHealthInfo,
  TestbenchAppEnv,
  TestbenchRole,
} from "@/lib/testbench-types.ts";
import { useEffect, useState } from "react";

export interface OpsSessionState {
  readonly regionCode: RegionCode;
  readonly activeRole: TestbenchRole;
  readonly appEnv: TestbenchAppEnv;
  readonly evidenceMode: EvidenceLevel;
}

const DEFAULT_SESSION: OpsSessionState = {
  regionCode: "CN-Region",
  activeRole: "tb-dev",
  appEnv: "staging",
  evidenceMode: "REPLAY",
};

function parseRegionCode(raw: string | null | undefined): RegionCode | null {
  if (raw === "CN-Region" || raw === "Global-Region") {
    return raw;
  }
  return null;
}

function parseTestbenchRole(raw: string | null | undefined): TestbenchRole | null {
  if (raw === "tb-viewer" || raw === "tb-dev" || raw === "tb-reviewer" || raw === "tb-approver") {
    return raw;
  }
  return null;
}

function parseAppEnv(raw: string | null | undefined): TestbenchAppEnv | null {
  if (raw === "local" || raw === "staging") {
    return raw;
  }
  return null;
}

function parseEvidenceMode(raw: string | null | undefined): EvidenceLevel | null {
  if (raw === "MOCK" || raw === "REPLAY" || raw === "LIVE" || raw === "DEVICE") {
    return raw;
  }
  return null;
}

function normalizePartialSession(
  partial: Partial<OpsSessionState> | undefined,
  fallback: OpsSessionState,
): OpsSessionState {
  if (!partial) {
    return fallback;
  }
  return {
    regionCode: parseRegionCode(partial.regionCode) ?? fallback.regionCode,
    activeRole: parseTestbenchRole(partial.activeRole) ?? fallback.activeRole,
    appEnv: parseAppEnv(partial.appEnv) ?? fallback.appEnv,
    evidenceMode: parseEvidenceMode(partial.evidenceMode) ?? fallback.evidenceMode,
  };
}

export function readOpsSessionSnapshot(): OpsSessionState {
  if (typeof document === "undefined") {
    return DEFAULT_SESSION;
  }
  const shell = document.getElementById("pcr-tb-shell");
  if (shell === null) {
    return DEFAULT_SESSION;
  }
  return {
    regionCode: parseRegionCode(shell.getAttribute("data-tb-region")) ?? DEFAULT_SESSION.regionCode,
    activeRole:
      parseTestbenchRole(shell.getAttribute("data-tb-role")) ?? DEFAULT_SESSION.activeRole,
    appEnv: parseAppEnv(shell.getAttribute("data-tb-env")) ?? DEFAULT_SESSION.appEnv,
    evidenceMode:
      parseEvidenceMode(shell.getAttribute("data-tb-evidence")) ?? DEFAULT_SESSION.evidenceMode,
  };
}

function hasShellSessionElement(): boolean {
  return typeof document !== "undefined" && document.getElementById("pcr-tb-shell") !== null;
}

export function useOpsSession(): OpsSessionState {
  const [session, setSession] = useState<OpsSessionState>(() => readOpsSessionSnapshot());

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }

    let mounted = true;
    const handleSessionChange = (event: Event) => {
      const custom = event as CustomEvent<Partial<OpsSessionState> | undefined>;
      const base = hasShellSessionElement() ? readOpsSessionSnapshot() : DEFAULT_SESSION;
      setSession((prev) =>
        normalizePartialSession(custom.detail, hasShellSessionElement() ? base : prev),
      );
    };

    window.addEventListener("pcr-tb-session-change", handleSessionChange);

    if (!hasShellSessionElement()) {
      void fetch("/healthz")
        .then((res) => (res.ok ? (res.json() as Promise<RunnerHealthInfo>) : null))
        .then((health) => {
          if (!mounted || health === null) {
            return;
          }
          setSession((prev) => ({
            ...prev,
            appEnv: parseAppEnv(health.app_env) ?? prev.appEnv,
            regionCode: parseRegionCode(health.region_code) ?? prev.regionCode,
          }));
        })
        .catch(() => undefined);
    }

    return () => {
      mounted = false;
      window.removeEventListener("pcr-tb-session-change", handleSessionChange);
    };
  }, []);

  return session;
}
