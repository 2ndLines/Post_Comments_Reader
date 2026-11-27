import crypto from "node:crypto";
import type {
  GateConclusion,
  RegionCode,
  ReviewScoreRecord,
  ReviewTaskKind,
  ReviewTaskRecord,
  ReviewTaskStatus,
} from "@pcr/contracts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const G6_NATURALNESS_MIN_MEAN_SCORE = 4.5;
export const REVIEW_MAX_SCORE_VARIANCE = 1;

export const FIXED_FIVE_POINT_RUBRIC: readonly {
  readonly score: 1 | 2 | 3 | 4 | 5;
  readonly label: string;
}[] = [
  { score: 1, label: "1分 - 极差（严重不自然或核心事实错误）" },
  { score: 2, label: "2分 - 较差（明显生硬、节奏失调或存在偏差）" },
  { score: 3, label: "3分 - 一般（基本可理解，存在轻微瑕疵）" },
  { score: 4, label: "4分 - 良好（整体自然流畅，细节准确）" },
  { score: 5, label: "5分 - 优秀（高度自然且事实与情感完全契合）" },
];

export class ReviewWorkflowError extends Error {
  readonly statusCode: 400 | 403 | 404 | 409;
  readonly errorCode: string;

  constructor(statusCode: 400 | 403 | 404 | 409, errorCode: string, message: string) {
    super(message);
    this.name = "ReviewWorkflowError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface BlindReviewItemPresentation {
  readonly fixture_id: string;
  readonly slots: readonly ("A" | "B" | "SINGLE")[];
  readonly order_randomized: true;
  readonly vendor_hidden: true;
  readonly version_hidden: true;
}

export interface BlindReviewTaskView {
  readonly task_id: string;
  readonly kind: ReviewTaskKind;
  readonly region_code: RegionCode;
  readonly status: ReviewTaskStatus;
  readonly required_reviewers_count: number;
  readonly assigned_reviewers: readonly string[];
  readonly tiebreaker_dispatched: boolean;
  readonly deadline_epoch_ms: number;
  readonly created_at_epoch_ms: number;
  readonly items: readonly BlindReviewItemPresentation[];
  readonly rubric: typeof FIXED_FIVE_POINT_RUBRIC;
}

export interface ReviewReadinessReport {
  readonly region_code: RegionCode;
  readonly kind: ReviewTaskKind;
  readonly gate_conclusion: GateConclusion;
  readonly ready: boolean;
  readonly completed_tasks_count: number;
  readonly pending_tasks_count: number;
  readonly tiebreaker_tasks_count: number;
  readonly mean_score: number | null;
  readonly threshold_score: number;
}

export function resolveBlindOrderForFixture(
  blindPairSeed: string,
  fixtureId: string,
): { readonly A: "candidate" | "baseline"; readonly B: "candidate" | "baseline" } {
  const digest = crypto
    .createHash("sha256")
    .update(`${blindPairSeed}:${fixtureId}`, "utf8")
    .digest();
  const firstByte = digest[0] ?? 0;
  return (firstByte & 1) === 0
    ? { A: "candidate", B: "baseline" }
    : { A: "baseline", B: "candidate" };
}

export function toBlindReviewTaskView(task: ReviewTaskRecord): BlindReviewTaskView {
  const slots: readonly ("A" | "B" | "SINGLE")[] =
    task.kind === "key_info_qual" ? ["SINGLE"] : ["A", "B"];
  return {
    task_id: task.task_id,
    kind: task.kind,
    region_code: task.region_code,
    status: task.status,
    required_reviewers_count: task.required_reviewers_count,
    assigned_reviewers: task.assigned_reviewers,
    tiebreaker_dispatched:
      task.status === "tiebreaker_required" || task.required_reviewers_count >= 3,
    deadline_epoch_ms: task.deadline_epoch_ms,
    created_at_epoch_ms: task.created_at_epoch_ms,
    items: task.fixture_ids.map((fixtureId) => ({
      fixture_id: fixtureId,
      slots,
      order_randomized: true,
      vendor_hidden: true,
      version_hidden: true,
    })),
    rubric: FIXED_FIVE_POINT_RUBRIC,
  };
}

export async function createReviewTask(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly kind: ReviewTaskKind;
  readonly regionCode: RegionCode;
  readonly fixtureIds: readonly string[];
  readonly requiredReviewersCount: number;
  readonly deadlineEpochMs: number;
  readonly createdBy: string;
}): Promise<ReviewTaskRecord> {
  const nowEpochMs = params.nowMs();
  if (!Number.isSafeInteger(nowEpochMs) || !Number.isSafeInteger(params.deadlineEpochMs)) {
    throw new RangeError("Review timestamps must be safe integers");
  }
  if (params.deadlineEpochMs <= nowEpochMs) {
    throw new ReviewWorkflowError(
      400,
      "INVALID_PAYLOAD",
      "Review deadline_epoch_ms must be in the future",
    );
  }
  return params.store.review_tasks.create({
    task_id: `rev_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    kind: params.kind,
    region_code: params.regionCode,
    fixture_ids: [...params.fixtureIds],
    required_reviewers_count: params.requiredReviewersCount,
    assigned_reviewers: [],
    blind_pair_seed: crypto.randomBytes(8).toString("hex"),
    status: "open",
    created_by: params.createdBy,
    created_at_epoch_ms: nowEpochMs,
    deadline_epoch_ms: params.deadlineEpochMs,
  });
}

function summarizeBucketVariance(scores: readonly ReviewScoreRecord[]): {
  readonly distinctReviewers: number;
  readonly varianceExceeded: boolean;
} {
  const byReviewer = new Map<string, number>();
  for (const item of scores) {
    byReviewer.set(item.reviewer_id, item.score);
  }
  const values = [...byReviewer.values()];
  if (values.length < 2) {
    return { distinctReviewers: values.length, varianceExceeded: false };
  }
  const minScore = Math.min(...values);
  const maxScore = Math.max(...values);
  return {
    distinctReviewers: values.length,
    varianceExceeded: maxScore - minScore > REVIEW_MAX_SCORE_VARIANCE,
  };
}

function groupScoresByBucket(
  task: ReviewTaskRecord,
  scores: readonly ReviewScoreRecord[],
): {
  readonly buckets: ReadonlyMap<string, ReviewScoreRecord[]>;
  readonly reviewerSet: Set<string>;
} {
  const buckets = new Map<string, ReviewScoreRecord[]>();
  const reviewerSet = new Set<string>(task.assigned_reviewers);
  for (const score of scores) {
    reviewerSet.add(score.reviewer_id);
    const key = `${score.fixture_id}:${score.blind_slot}`;
    const list = buckets.get(key) ?? [];
    list.push(score);
    buckets.set(key, list);
  }
  return { buckets, reviewerSet };
}

function inspectBucketsStatus(
  task: ReviewTaskRecord,
  buckets: ReadonlyMap<string, ReviewScoreRecord[]>,
): { readonly anyTiebreakerNeeded: boolean; readonly allBucketsSatisfied: boolean } {
  let anyTiebreakerNeeded = false;
  let allBucketsSatisfied = buckets.size >= task.fixture_ids.length;
  for (const bucketScores of buckets.values()) {
    const summary = summarizeBucketVariance(bucketScores);
    const neededForBucket = summary.varianceExceeded
      ? Math.max(task.required_reviewers_count, 3)
      : task.required_reviewers_count;
    if (summary.varianceExceeded && summary.distinctReviewers < 3) {
      anyTiebreakerNeeded = true;
    }
    if (summary.distinctReviewers < neededForBucket) {
      allBucketsSatisfied = false;
    }
  }
  return { anyTiebreakerNeeded, allBucketsSatisfied };
}

function evaluateTaskProgress(
  task: ReviewTaskRecord,
  scores: readonly ReviewScoreRecord[],
): {
  readonly nextStatus: ReviewTaskStatus;
  readonly tiebreakerDispatched: boolean;
  readonly nextRequiredCount: number;
  readonly assignedReviewers: readonly string[];
} {
  const { buckets, reviewerSet } = groupScoresByBucket(task, scores);
  const { anyTiebreakerNeeded, allBucketsSatisfied } = inspectBucketsStatus(task, buckets);

  if (anyTiebreakerNeeded) {
    reviewerSet.add("auto_tiebreaker_reviewer_3");
    return {
      nextStatus: "tiebreaker_required",
      tiebreakerDispatched: true,
      nextRequiredCount: Math.max(task.required_reviewers_count, 3),
      assignedReviewers: [...reviewerSet],
    };
  }

  return {
    nextStatus: allBucketsSatisfied ? "completed" : "in_progress",
    tiebreakerDispatched: task.required_reviewers_count >= 3,
    nextRequiredCount: task.required_reviewers_count,
    assignedReviewers: [...reviewerSet],
  };
}

export async function submitBlindReviewScore(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly taskId: string;
  readonly fixtureId: string;
  readonly reviewerId: string;
  readonly blindSlot: "A" | "B" | "SINGLE";
  readonly score: number;
  readonly rubricVersion: string;
}): Promise<{
  readonly score: ReviewScoreRecord;
  readonly task: ReviewTaskRecord;
  readonly tiebreaker_dispatched: boolean;
}> {
  if (!Number.isSafeInteger(params.score) || params.score < 1 || params.score > 5) {
    throw new ReviewWorkflowError(400, "INVALID_PAYLOAD", "Score must be an integer from 1 to 5");
  }
  const task = await params.store.review_tasks.getById(params.taskId);
  if (task === null) {
    throw new ReviewWorkflowError(404, "RESOURCE_NOT_FOUND", "Review task not found");
  }
  const nowEpochMs = params.nowMs();
  if (nowEpochMs > task.deadline_epoch_ms) {
    await params.store.review_tasks.update(task.task_id, { status: "expired" });
    throw new ReviewWorkflowError(409, "REVIEW_TASK_EXPIRED", "Review task deadline has passed");
  }
  if (!task.fixture_ids.includes(params.fixtureId)) {
    throw new ReviewWorkflowError(
      400,
      "INVALID_PAYLOAD",
      `Fixture ${params.fixtureId} is not part of review task ${task.task_id}`,
    );
  }

  const scoreRecord = await params.store.review_scores.append({
    score_id: `rsc_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    task_id: task.task_id,
    fixture_id: params.fixtureId,
    reviewer_id: params.reviewerId,
    blind_slot: params.blindSlot,
    score: params.score,
    rubric_version: params.rubricVersion,
    submitted_at_epoch_ms: nowEpochMs,
  });

  const allScores = await params.store.review_scores.listByTaskId(task.task_id);
  const progress = evaluateTaskProgress(task, allScores);
  const updatedTask = await params.store.review_tasks.update(task.task_id, {
    status: progress.nextStatus,
    required_reviewers_count: progress.nextRequiredCount,
    assigned_reviewers: [...progress.assignedReviewers],
  });

  return {
    score: scoreRecord,
    task: updatedTask ?? task,
    tiebreaker_dispatched: progress.tiebreakerDispatched,
  };
}

function resolveReviewGateConclusion(
  kind: ReviewTaskKind,
  ready: boolean,
  meanScore: number | null,
): GateConclusion {
  if (!ready || meanScore === null) {
    return "incomplete";
  }
  if (kind === "naturalness_g6") {
    return meanScore >= G6_NATURALNESS_MIN_MEAN_SCORE ? "pass" : "fail";
  }
  return "pass";
}

async function aggregateTasksReadiness(
  store: TestbenchStorePorts,
  tasks: readonly ReviewTaskRecord[],
): Promise<{
  readonly completedCount: number;
  readonly pendingCount: number;
  readonly tiebreakerCount: number;
  readonly scoreValues: number[];
}> {
  let completedCount = 0;
  let pendingCount = 0;
  let tiebreakerCount = 0;
  const scoreValues: number[] = [];

  for (const task of tasks) {
    if (task.status === "completed") {
      completedCount += 1;
      const scores = await store.review_scores.listByTaskId(task.task_id);
      for (const s of scores) {
        scoreValues.push(s.score);
      }
      continue;
    }
    if (task.status === "tiebreaker_required") {
      tiebreakerCount += 1;
      pendingCount += 1;
      continue;
    }
    if (task.status !== "expired") {
      pendingCount += 1;
    }
  }
  return { completedCount, pendingCount, tiebreakerCount, scoreValues };
}

export async function computeReviewReadiness(params: {
  readonly store: TestbenchStorePorts;
  readonly regionCode: RegionCode;
  readonly kind: ReviewTaskKind;
}): Promise<ReviewReadinessReport> {
  const tasks = (await params.store.review_tasks.list(params.regionCode)).filter(
    (t) => t.kind === params.kind,
  );
  if (tasks.length === 0) {
    return {
      region_code: params.regionCode,
      kind: params.kind,
      gate_conclusion: "incomplete",
      ready: false,
      completed_tasks_count: 0,
      pending_tasks_count: 0,
      tiebreaker_tasks_count: 0,
      mean_score: null,
      threshold_score: G6_NATURALNESS_MIN_MEAN_SCORE,
    };
  }

  const agg = await aggregateTasksReadiness(params.store, tasks);
  const ready = agg.pendingCount === 0 && agg.completedCount > 0;
  const meanScore =
    agg.scoreValues.length > 0
      ? agg.scoreValues.reduce((sum, val) => sum + val, 0) / agg.scoreValues.length
      : null;

  return {
    region_code: params.regionCode,
    kind: params.kind,
    gate_conclusion: resolveReviewGateConclusion(params.kind, ready, meanScore),
    ready,
    completed_tasks_count: agg.completedCount,
    pending_tasks_count: agg.pendingCount,
    tiebreaker_tasks_count: agg.tiebreakerCount,
    mean_score: meanScore,
    threshold_score: G6_NATURALNESS_MIN_MEAN_SCORE,
  };
}
