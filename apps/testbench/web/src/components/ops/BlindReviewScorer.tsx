import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@pcr/ui";
import { useState } from "react";
import type { ReviewScoreRecord, ReviewTaskRecord } from "@/lib/api/ops.ts";

export interface BlindReviewScorerProps {
  readonly task: ReviewTaskRecord;
  readonly scores: readonly ReviewScoreRecord[];
  readonly reviewerId: string;
  readonly canSubmit: boolean;
  readonly submitting: boolean;
  readonly onSubmitScore: (input: {
    readonly fixture_id: string;
    readonly blind_slot: "A" | "B";
    readonly score: number;
    readonly note: string;
  }) => void;
}

const RUBRIC_ITEMS: readonly { readonly score: number; readonly label: string }[] = [
  { score: 1, label: "一分：严重失真、机械断句或语义错误" },
  { score: 2, label: "二分：生硬不自然、停顿错位或存在漏译" },
  { score: 3, label: "三分：基本清晰可懂，但情绪平淡" },
  { score: 4, label: "四分：自然流畅，符合播报语境" },
  { score: 5, label: "五分：高度拟真、衔接与节奏俱佳" },
];

function computeDisplayOrder(seed: string): readonly ("A" | "B")[] {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 997;
  }
  return hash % 2 === 0 ? ["A", "B"] : ["B", "A"];
}

function hasScoreVarianceEscalation(
  task: ReviewTaskRecord,
  scores: readonly ReviewScoreRecord[],
): boolean {
  if (task.status === "tiebreaker_required") {
    return true;
  }
  const byFixture = new Map<string, number[]>();
  for (const item of scores) {
    const bucket = byFixture.get(item.fixture_id) ?? [];
    bucket.push(item.score);
    byFixture.set(item.fixture_id, bucket);
  }
  for (const vals of byFixture.values()) {
    if (vals.length >= 2) {
      const diff = Math.max(...vals) - Math.min(...vals);
      if (diff > 1) {
        return true;
      }
    }
  }
  return false;
}

export function BlindReviewScorer({
  task,
  scores,
  reviewerId,
  canSubmit,
  submitting,
  onSubmitScore,
}: BlindReviewScorerProps) {
  const [selectedFixtureId, setSelectedFixtureId] = useState<string>(task.fixture_ids[0] ?? "");
  const [selectedSlot, setSelectedSlot] = useState<"A" | "B">("A");
  const [selectedScore, setSelectedScore] = useState<number>(4);
  const [note, setNote] = useState<string>("");

  const slotOrder = computeDisplayOrder(task.blind_pair_seed);
  const escalated = hasScoreVarianceEscalation(task, scores);

  return (
    <Card className="min-w-0" data-blind-review="true">
      <CardHeader>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-sm">盲评打分台</CardTitle>
            <Badge variant="cool">已隐藏厂商与版本信息</Badge>
            {escalated ? <Badge variant="warn">分差超过一级，已触发加派第三位评审人</Badge> : null}
          </div>
          <CardDescription>
            系统已按随机种子打乱候选项先后顺序，请依据五分制量表独立完成评分。
          </CardDescription>
        </div>
        <span className="font-mono text-xs text-ink-muted">{task.task_id}</span>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {slotOrder.map((slot, index) => {
            const labelText = index === 0 ? "候选方案甲" : "候选方案乙";
            const isSelected = selectedSlot === slot;
            return (
              <button
                key={slot}
                type="button"
                onClick={() => setSelectedSlot(slot)}
                className={`rounded-lg border p-3 text-left text-xs transition-colors ${
                  isSelected
                    ? "border-signal bg-signal-soft"
                    : "border-rule bg-paper hover:bg-paper-2"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink">{labelText}</span>
                  <Badge variant={isSelected ? "ok" : "secondary"}>
                    {isSelected ? "当前评分对象" : "点击切换"}
                  </Badge>
                </div>
                <p className="mt-1 text-ink-muted">
                  匿名编号：{task.blind_pair_seed.slice(0, 6)}-{index + 1}
                  （厂商、模型及代码版本已全量盲化）
                </p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            <span>待评样本编号</span>
            <select
              value={selectedFixtureId}
              onChange={(e) => setSelectedFixtureId(e.target.value)}
              className="h-9 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink"
            >
              {task.fixture_ids.map((fid) => (
                <option key={fid} value={fid}>
                  {fid}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            <span>固定五分制评分量表</span>
            <select
              value={selectedScore}
              onChange={(e) => setSelectedScore(Number(e.target.value))}
              className="h-9 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink"
            >
              {RUBRIC_ITEMS.map((item) => (
                <option key={item.score} value={item.score}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
          <span>评审备注（可选）</span>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="记录停顿、重音或译文抽检观察..."
            className="h-9 rounded-lg border border-rule-2 bg-paper px-3 text-xs text-ink"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-ink-muted">
            当前评审人标识：<span className="font-mono">{reviewerId}</span> · 已收齐评分{" "}
            {scores.length} 条
          </span>
          <Button
            size="sm"
            disabled={!canSubmit || submitting || selectedFixtureId.length === 0}
            onClick={() =>
              onSubmitScore({
                fixture_id: selectedFixtureId,
                blind_slot: selectedSlot,
                score: selectedScore,
                note,
              })
            }
          >
            {submitting ? "提交评分中..." : "提交盲评评分"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
