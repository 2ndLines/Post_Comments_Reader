import { ATTESTATIONS_ZH_CN } from "./attestations.ts";
import { AUDIT_ZH_CN } from "./audit.ts";
import { BASELINES_ZH_CN } from "./baselines.ts";
import { CALIBRATION_ZH_CN } from "./calibration.ts";
import { CLIENT_RESULTS_ZH_CN } from "./client-results.ts";
import { COMMON_ZH_CN } from "./common.ts";
import { COMPARE_ZH_CN } from "./compare.ts";
import { COST_ZH_CN } from "./cost.ts";
import { FAILURES_ZH_CN } from "./failures.ts";
import { FIXTURES_ZH_CN } from "./fixtures.ts";
import { GATES_ZH_CN } from "./gates.ts";
import { QUAL_ZH_CN } from "./qual.ts";
import { RECONCILIATION_ZH_CN } from "./reconciliation.ts";
import { RECORDINGS_ZH_CN } from "./recordings.ts";
import { REVIEWS_ZH_CN } from "./reviews.ts";
import { RUN_DETAIL_ZH_CN } from "./run-detail.ts";
import { RUN_HISTORY_ZH_CN } from "./run-history.ts";
import { SAMPLE_PACKS_ZH_CN } from "./sample-packs.ts";
import { SINGLE_RUN_ZH_CN } from "./single-run.ts";
import { SUITES_ZH_CN } from "./suites.ts";
import { THRESHOLDS_ZH_CN } from "./thresholds.ts";
import { VENDORS_ZH_CN } from "./vendors.ts";
import { WAIVERS_ZH_CN } from "./waivers.ts";

export {
  ATTESTATIONS_ZH_CN,
  AUDIT_ZH_CN,
  BASELINES_ZH_CN,
  CALIBRATION_ZH_CN,
  CLIENT_RESULTS_ZH_CN,
  COMMON_ZH_CN,
  COMPARE_ZH_CN,
  COST_ZH_CN,
  FAILURES_ZH_CN,
  FIXTURES_ZH_CN,
  GATES_ZH_CN,
  QUAL_ZH_CN,
  RECONCILIATION_ZH_CN,
  RECORDINGS_ZH_CN,
  REVIEWS_ZH_CN,
  RUN_DETAIL_ZH_CN,
  RUN_HISTORY_ZH_CN,
  SAMPLE_PACKS_ZH_CN,
  SINGLE_RUN_ZH_CN,
  SUITES_ZH_CN,
  THRESHOLDS_ZH_CN,
  VENDORS_ZH_CN,
  WAIVERS_ZH_CN,
};

export const ALL_TESTBENCH_ZH_CN_DICTIONARIES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  common: COMMON_ZH_CN,
  "single-run": SINGLE_RUN_ZH_CN,
  "run-detail": RUN_DETAIL_ZH_CN,
  "run-history": RUN_HISTORY_ZH_CN,
  suites: SUITES_ZH_CN,
  compare: COMPARE_ZH_CN,
  fixtures: FIXTURES_ZH_CN,
  calibration: CALIBRATION_ZH_CN,
  gates: GATES_ZH_CN,
  attestations: ATTESTATIONS_ZH_CN,
  "client-results": CLIENT_RESULTS_ZH_CN,
  failures: FAILURES_ZH_CN,
  waivers: WAIVERS_ZH_CN,
  baselines: BASELINES_ZH_CN,
  recordings: RECORDINGS_ZH_CN,
  reviews: REVIEWS_ZH_CN,
  thresholds: THRESHOLDS_ZH_CN,
  vendors: VENDORS_ZH_CN,
  reconciliation: RECONCILIATION_ZH_CN,
  cost: COST_ZH_CN,
  "sample-packs": SAMPLE_PACKS_ZH_CN,
  qual: QUAL_ZH_CN,
  audit: AUDIT_ZH_CN,
};
