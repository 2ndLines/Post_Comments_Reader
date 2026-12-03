import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ResourceTable,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BlindReviewScorer } from "@/components/ops/BlindReviewScorer.tsx";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { formatEpochMsZh, mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { REVIEWS_ZH_CN } from "@/i18n/zh-CN/reviews.ts";
import {
  createReviewTask,
  listReviewTasks,
  type OpsTableColumns,
  type ReviewScoreRecord,
  type ReviewTaskKind,
  type ReviewTaskRecord,
  submitReviewScore,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";

const REVIEW_KINDS: readonly ReviewTaskKind[] = [
  "naturalness_g6",
  "translation_spot_g1",
  "key_info_qual",
];

function getReviewStatusVariant(
  status: ReviewTaskRecord["status"],
): "ok" | "destructive" | "warn" | "secondary" {
  if (status === "completed") {
    return "ok";
  }
  if (status === "tiebreaker_required" || status === "expired") {
    return "destructive";
  }
  return "warn";
}

export function ReviewsPage() {
  const t = useT(REVIEWS_ZH_CN);
  const session = useOpsSession();
  const [tasks, setTasks] = useState<readonly ReviewTaskRecord[]>([]);
  const [scoresByTask, setScoresByTask] = useState<
    Readonly<Record<string, readonly ReviewScoreRecord[]>>
  >({});
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [kind, setKind] = useState<ReviewTaskKind>("naturalness_g6");
  const [fixturesInput, setFixturesInput] = useState("fix_pub_zh_01, fix_cross_zh_en_01");
  const [reviewersCount, setReviewersCount] = useState(2);
  const [deadlineHours, setDeadlineHours] = useState(48);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await listReviewTasks(ctx);
      setTasks(res.items);
      setScoresByTask(res.scores_by_task ?? {});
      if (res.items.length > 0 && selectedTaskId === null) {
        setSelectedTaskId(res.items[0]?.task_id ?? null);
      }
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx, selectedTaskId]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  async function handleCreateTask(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fixtureIds = fixturesInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (fixtureIds.length === 0) {
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const created = await createReviewTask(
        {
          kind,
          region_code: session.regionCode,
          fixture_ids: fixtureIds,
          required_reviewers_count: Math.min(5, Math.max(1, Math.trunc(reviewersCount))),
          deadline_epoch_ms: Date.now() + Math.max(1, Math.trunc(deadlineHours)) * 3_600_000,
          created_by: session.activeRole,
        },
        ctx,
      );
      setNoticeMsg(`${t("msg.created")}${created.task_id}`);
      setSelectedTaskId(created.task_id);
      await loadTasks();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitScore(
    taskId: string,
    input: {
      readonly fixture_id: string;
      readonly blind_slot: "A" | "B";
      readonly score: number;
      readonly note: string;
    },
  ) {
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await submitReviewScore(
        taskId,
        {
          fixture_id: input.fixture_id,
          reviewer_id: session.activeRole,
          blind_slot: input.blind_slot,
          score: input.score,
          rubric_version: "rubric-v1",
          ...(input.note.trim().length > 0 ? { note: input.note.trim() } : {}),
        },
        ctx,
      );
      setScoresByTask((prev) => ({
        ...prev,
        [taskId]: [...(prev[taskId] ?? []), res.score],
      }));
      setNoticeMsg(t("msg.scored"));
      await loadTasks();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  const columns = useMemo<OpsTableColumns<ReviewTaskRecord>>(
    () => [
      {
        accessorKey: "task_id",
        header: t("col.task_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.task_id}</span>,
      },
      {
        accessorKey: "kind",
        header: t("col.kind"),
        cell: ({ row }) => <span>{t(`kind.${row.original.kind}`)}</span>,
      },
      {
        id: "fixtures_count",
        header: t("col.fixtures_count"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.fixture_ids.length}</span>
        ),
      },
      {
        accessorKey: "required_reviewers_count",
        header: t("col.reviewers"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.required_reviewers_count}</span>
        ),
      },
      {
        accessorKey: "status",
        header: t("col.status"),
        cell: ({ row }) => (
          <Badge variant={getReviewStatusVariant(row.original.status)}>
            {t(`status.${row.original.status}`)}
          </Badge>
        ),
      },
      {
        accessorKey: "deadline_epoch_ms",
        header: t("col.deadline"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.deadline_epoch_ms)}
          </span>
        ),
      },
    ],
    [t],
  );

  const selectedTask = useMemo(
    () => tasks.find((item) => item.task_id === selectedTaskId) ?? null,
    [selectedTaskId, tasks],
  );
  const canCreate = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";
  const canReview = session.activeRole === "tb-reviewer" || session.activeRole === "tb-approver";

  return (
    <section data-stub-page="reviews" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.blind_mode"), variant: "cool" }}
        refreshing={loading}
        onRefresh={() => void loadTasks()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("form.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void handleCreateTask(e)} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.kind")}</span>
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as ReviewTaskKind)}
                  className="h-9 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                >
                  {REVIEW_KINDS.map((item) => (
                    <option key={item} value={item}>
                      {t(`kind.${item}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 md:col-span-2">
                <span className="text-ink-2">{t("form.fixtures")}</span>
                <input
                  type="text"
                  required
                  value={fixturesInput}
                  onChange={(e) => setFixturesInput(e.target.value)}
                  placeholder={t("form.fixtures_placeholder")}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("form.reviewers_count")}</span>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={reviewersCount}
                    onChange={(e) => setReviewersCount(Number(e.target.value))}
                    className="h-9 rounded-lg border border-rule-2 bg-paper px-2 font-mono text-xs tabular-nums"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("form.deadline_hours")}</span>
                  <input
                    type="number"
                    min={1}
                    max={336}
                    value={deadlineHours}
                    onChange={(e) => setDeadlineHours(Number(e.target.value))}
                    className="h-9 rounded-lg border border-rule-2 bg-paper px-2 font-mono text-xs tabular-nums"
                  />
                </label>
              </div>
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={!canCreate || submitting}>
                {t("form.btn_create")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {selectedTask ? (
        <BlindReviewScorer
          task={selectedTask}
          scores={scoresByTask[selectedTask.task_id] ?? []}
          reviewerId={session.activeRole}
          canSubmit={canReview}
          submitting={submitting}
          onSubmitScore={(input) => void handleSubmitScore(selectedTask.task_id, input)}
        />
      ) : null}

      <Card className="min-w-0">
        <CardContent className="pt-5">
          <ResourceTable
            data={tasks}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
            onRowClick={(row) => setSelectedTaskId(row.task_id)}
          />
        </CardContent>
      </Card>
    </section>
  );
}
