import type {
  AdminRole,
  RecommendedFeedItem,
  RegionCode,
  TargetLanguageCode,
} from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmAction,
  ResourceTable,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

export interface RecommendedFeedCuratePayload {
  readonly postId: string;
  readonly title: string;
  readonly sourceDomain: string;
  readonly targetLang: TargetLanguageCode;
  readonly estimatedDurationSec: number;
  readonly publish: boolean;
  readonly triggerAudioWarmup: boolean;
  readonly reason: string;
}

export interface RecommendedFeedViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly items: readonly RecommendedFeedItem[];
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onCurate: (payload: RecommendedFeedCuratePayload) => void;
}

function buildFeedColumns(): readonly ColumnDef<RecommendedFeedItem, unknown>[] {
  return [
    { accessorKey: "post_id", header: "公开内容 ID" },
    { accessorKey: "title", header: "内容标题" },
    { accessorKey: "source_domain", header: "来源域名" },
    {
      accessorKey: "target_lang",
      header: "目标语种",
      cell: ({ row }) => <Badge variant="outline">{row.original.target_lang}</Badge>,
    },
    {
      accessorKey: "estimated_duration_sec",
      header: "预估时长（sec）",
      cell: ({ row }) => (
        <span className="font-mono tabular-nums">{row.original.estimated_duration_sec} sec</span>
      ),
    },
    {
      accessorKey: "warmed_audio_ready",
      header: "音频预热状态",
      cell: ({ row }) => (
        <Badge variant={row.original.warmed_audio_ready ? "ok" : "warn"}>
          {row.original.warmed_audio_ready ? "音频预热就绪" : "待预热"}
        </Badge>
      ),
    },
    {
      accessorKey: "published",
      header: "分发状态",
      cell: ({ row }) => (
        <Badge variant={row.original.published ? "cool" : "secondary"}>
          {row.original.published ? "已上架" : "草稿"}
        </Badge>
      ),
    },
  ];
}

export function RecommendedFeedView({
  activeRole,
  regionCode,
  items,
  reauthValidUntilEpochMs,
  nowMs = Date.now(),
  onRequestReauth,
  onCurate,
}: RecommendedFeedViewProps) {
  const [postId, setPostId] = useState("pub_post_2026_004");
  const [title, setTitle] = useState("居家声学吸音棉实测与房间混响时间对比");
  const [sourceDomain, setSourceDomain] = useState("community.example.cn");
  const [targetLang, setTargetLang] = useState<TargetLanguageCode>(
    regionCode === "CN-Region" ? "zh-CN" : "en-US",
  );
  const [estimatedDurationSec, setEstimatedDurationSec] = useState(210);
  const [publish, setPublish] = useState(true);
  const [triggerAudioWarmup, setTriggerAudioWarmup] = useState(true);

  const canOperate = activeRole === "ops" || activeRole === "owner";
  const columns = useMemo(() => buildFeedColumns(), []);
  const regionalItems = useMemo(
    () => items.filter((item) => item.region_code === regionCode),
    [items, regionCode],
  );

  return (
    <div data-view="recommended-feed" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>公开推荐流策展与音频预热</CardTitle>
            <CardDescription>
              严格限定于非登录公开内容（CacheDomain:{" "}
              <span className="font-mono font-semibold">PUBLIC</span>
              ），与私有用户数据物理隔离；卡片仅展示标题、来源域名、语种与时长。
            </CardDescription>
          </div>
          <Badge variant="cool">PUBLIC 隔离域</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalItems}
            columns={columns}
            searchPlaceholder="按内容标题或来源域名筛选..."
            emptyMessage="当前区域暂无公开策展内容。"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>新增公开策展条目并触发音频预热</CardTitle>
          <CardDescription>仅写入 PUBLIC 共享缓存域，全流程只追加审计留痕。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!canOperate ? (
            <div className="rounded-lg border border-warn/30 bg-warn-soft px-3.5 py-3 text-xs text-warn">
              当前角色 <span className="font-mono font-semibold">{activeRole}</span>{" "}
              仅可查看公开策展队列；切换至 ops 或 owner 角色后可执行上架与音频预热。
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  公开内容 ID
                  <input
                    type="text"
                    value={postId}
                    onChange={(e) => setPostId(e.target.value)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2 lg:col-span-2">
                  内容标题
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  来源域名
                  <input
                    type="text"
                    value={sourceDomain}
                    onChange={(e) => setSourceDomain(e.target.value)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  目标语种
                  <select
                    value={targetLang}
                    onChange={(e) => setTargetLang(e.target.value as TargetLanguageCode)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
                  >
                    <option value="zh-CN">zh-CN</option>
                    <option value="en-US">en-US</option>
                    <option value="ja-JP">ja-JP</option>
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  预估音频时长（sec）
                  <input
                    type="number"
                    min={15}
                    value={estimatedDurationSec}
                    onChange={(e) =>
                      setEstimatedDurationSec(Number.parseInt(e.target.value || "60", 10))
                    }
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
                  />
                </label>
                <label className="flex items-center gap-2 self-end pb-1.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={triggerAudioWarmup}
                    onChange={(e) => setTriggerAudioWarmup(e.target.checked)}
                  />
                  <span>同步触发 PUBLIC 音频预热</span>
                </label>
                <label className="flex items-center gap-2 self-end pb-1.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={publish}
                    onChange={(e) => setPublish(e.target.checked)}
                  />
                  <span>立即上架至公开列表</span>
                </label>
              </div>
              <ConfirmAction
                title="确认提交公开策展与音频预热"
                description={`区域 ${regionCode} · 条目 ${postId} · 仅写入 PUBLIC 共享域。`}
                confirmLabel="提交策展"
                variant="default"
                reauthValidUntilEpochMs={reauthValidUntilEpochMs}
                nowMs={nowMs}
                {...(onRequestReauth ? { onRequestReauth } : {})}
                onConfirm={({ reason }) =>
                  onCurate({
                    postId: postId.trim(),
                    title: title.trim(),
                    sourceDomain: sourceDomain.trim().toLowerCase(),
                    targetLang,
                    estimatedDurationSec,
                    publish,
                    triggerAudioWarmup,
                    reason,
                  })
                }
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
