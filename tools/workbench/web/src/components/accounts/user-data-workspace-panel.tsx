import { IosPrefsEditor } from "@/components/accounts/ios-prefs-editor";
import { UserPostDetailOverlay } from "@/components/accounts/user-post-detail-overlay";
import { AppleSegmented } from "@/components/shared/apple-segmented";
import { WaveformPlayer } from "@/components/tts/waveform-player";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import {
  apiAddUserPostLink,
  apiDeleteUserPost,
  apiFetchUserWorkspace,
  apiParseUserPost,
  apiUpdateUserWorkspacePolicy,
  buildUserAudioSliceUrl,
} from "@/lib/api-client";
import { formatBytes, formatClientError } from "@/lib/formatters";
import { createQueuedPostFromUserPost } from "@/lib/sample-packs";
import {
  CACHE_DOMAIN_LABELS,
  EMOTION_LABELS,
  UTTERANCE_KIND_LABELS,
  VOICE_SLOT_LABELS,
  formatPostHumanTitle,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import {
  CACHE_DOMAINS,
  type CacheDomain,
  type QueuedPostDraft,
  type UserPostRecord,
  type UserPostStatus,
  type VoiceSlot,
  type WorkbenchUserAccount,
} from "@/types/workbench";
import {
  ArrowRight,
  Check,
  Clock,
  Copy,
  ExternalLink,
  FileAudio,
  FileSearch,
  FileText,
  Link2,
  ListMusic,
  Plus,
  Puzzle,
  RefreshCw,
  Save,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type WorkspaceTabKey = "settings" | "posts" | "scripts" | "audio";

const POST_STATUS_LABELS: Readonly<Record<UserPostStatus, string>> = {
  LINK_ADDED: "仅贴文链接",
  PARSED: "已解析",
  SCRIPT_READY: "脚本已就绪",
  AUDIO_READY: "语音已合成",
};

const POST_STATUS_VARIANT: Readonly<Record<UserPostStatus, "secondary" | "outline" | "ok">> = {
  LINK_ADDED: "secondary",
  PARSED: "outline",
  SCRIPT_READY: "outline",
  AUDIO_READY: "ok",
};

function formatTimeShort(tsMs: number): string {
  return new Date(tsMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatVoiceSlotText(slot: string): string {
  return VOICE_SLOT_LABELS[slot as VoiceSlot] ?? slot;
}

function formatUserPostTitle(post: UserPostRecord): string {
  if (post.title === post.post_id) {
    return formatPostHumanTitle(post.post_id);
  }
  return post.title;
}

async function buildQueuedDraftFromUserPost(post: UserPostRecord): Promise<QueuedPostDraft> {
  const draft = await createQueuedPostFromUserPost(post, 0.85);
  return {
    ...draft,
    title: formatUserPostTitle(post),
  };
}

const RETENTION_PRESETS: ReadonlyArray<{ label: string; hours: number }> = [
  { label: "1 天", hours: 24 },
  { label: "3 天", hours: 72 },
  { label: "7 天（默认）", hours: 168 },
  { label: "30 天", hours: 720 },
];

function formatRetentionLabel(hours: number): string {
  if (hours % 24 === 0) {
    return `${hours / 24} 天（${hours} 小时）`;
  }
  return `${hours} 小时`;
}

function PostRetentionPolicyBar(props: {
  retentionHours: number;
  busy: boolean;
  onSavePolicy: (nextHours: number) => Promise<void>;
}) {
  const [hoursInput, setHoursInput] = useState(String(props.retentionHours));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setHoursInput(String(props.retentionHours));
  }, [props.retentionHours]);

  const handleSave = async (targetHours: number) => {
    if (!Number.isInteger(targetHours) || targetHours < 1 || targetHours > 8760) {
      return;
    }
    setSaving(true);
    try {
      await props.onSavePolicy(targetHours);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="apple-card-surface flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Clock aria-hidden="true" className="size-3.5 text-primary" />
        <span className="font-medium text-ink">贴文数据有效期策略</span>
        <Badge variant="secondary" className="measured">
          当前 {formatRetentionLabel(props.retentionHours)}
        </Badge>
        <span className="text-[11px] text-ink-muted">到期后自动清理贴文、脚本与合成语音</span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {RETENTION_PRESETS.map((preset) => (
          <Button
            key={preset.hours}
            type="button"
            variant={props.retentionHours === preset.hours ? "secondary" : "outline"}
            size="xs"
            disabled={props.busy || saving}
            onClick={() => {
              setHoursInput(String(preset.hours));
              void handleSave(preset.hours);
            }}
          >
            {preset.label}
          </Button>
        ))}

        <div className="flex items-center gap-1.5 pl-1">
          <Input
            type="number"
            min={1}
            max={8760}
            aria-label="自定义有效期小时数"
            value={hoursInput}
            onChange={(e) => setHoursInput(e.target.value)}
            className="measured h-7 w-20 text-xs"
          />
          <span className="text-[11px] text-ink-muted">小时</span>
          <Button
            type="button"
            size="xs"
            disabled={props.busy || saving}
            onClick={() => {
              void handleSave(Number.parseInt(hoursInput, 10));
            }}
          >
            <Save aria-hidden="true" className="mr-1 size-3" />
            保存
          </Button>
        </div>
      </div>
    </div>
  );
}

const EXTENSION_REL_PATH = "tools/workbench/extension";

function ExtensionCaptureGuideDialog() {
  const [copied, setCopied] = useState(false);

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(EXTENSION_REL_PATH);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="xs">
          <Puzzle aria-hidden="true" className="mr-1 size-3" />
          浏览器插件采集指南
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Puzzle aria-hidden="true" className="size-4 text-primary" />
            端侧浏览器插件采集（支持 X / Reddit / 小红书 / 知乎）
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            对于需要登录后才可见评论的社媒平台，请使用配套 Chrome / Edge
            插件在您已登录的浏览器页面中直接提取正文与评论，Cookie 全程保留在浏览器本地不上传。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs leading-relaxed text-ink-2">
          <div className="rounded-[10px] border border-rule bg-paper-2 p-3">
            <div className="mb-1.5 text-[11px] font-medium text-ink">插件目录位置</div>
            <div className="flex items-center justify-between gap-2">
              <code className="truncate rounded bg-surface px-2 py-1 text-[11px] text-ink">
                {EXTENSION_REL_PATH}
              </code>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  void handleCopyPath();
                }}
              >
                {copied ? (
                  <>
                    <Check aria-hidden="true" className="mr-1 size-3 text-ok" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" className="mr-1 size-3" />
                    复制路径
                  </>
                )}
              </Button>
            </div>
          </div>

          <ol className="list-decimal space-y-2 pl-4">
            <li>
              在 Chrome 地址栏打开{" "}
              <code className="rounded bg-paper-2 px-1 py-0.5 text-[11px]">
                chrome://extensions
              </code>
              （Edge 打开{" "}
              <code className="rounded bg-paper-2 px-1 py-0.5 text-[11px]">edge://extensions</code>
              ），开启右上角「开发者模式」。
            </li>
            <li>
              点击「加载已解压的扩展程序」，选择仓库内的{" "}
              <code className="rounded bg-paper-2 px-1 py-0.5 text-[11px]">
                {EXTENSION_REL_PATH}
              </code>{" "}
              文件夹。
            </li>
            <li>
              在浏览器中打开已登录的 X / Reddit / 小红书 /
              知乎贴文详情页，点击浏览器右上角插件图标，选择目标测试账号与评论采集上限后点击「一键自动采集并推送」，插件将模拟
              iOS 自动锁定主帖正文并下滑抓取后续评论，增量或一次性同步至测试台架。
            </li>
          </ol>

          <p className="rounded-[8px] border border-rule bg-surface px-3 py-2 text-[11px] text-ink-muted">
            安全与合规说明：插件仅读取当前标签页可见的正文与评论文本，不申请 Cookie
            权限、不截取屏幕、不采集互动热度等无关指标，推送后默认归入「个人私有缓存」。
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function UserPostLinksTab(props: {
  posts: readonly UserPostRecord[];
  retentionHours: number;
  defaultCacheDomain: CacheDomain;
  busy: boolean;
  parsingPostId: string | null;
  onSavePolicy: (nextHours: number) => Promise<void>;
  onAddLink: (payload: {
    source_url: string;
    title?: string;
    cache_domain: CacheDomain;
  }) => Promise<boolean>;
  onDeletePost: (postId: string) => void;
  onOpenParsedDetail: (post: UserPostRecord) => void;
  onParseAndOpen: (post: UserPostRecord) => void;
  onInspectScript: (postId: string) => void;
  onInspectAudio: (postId: string) => void;
  onOpenInQualityLab: (post: UserPostRecord) => void;
}) {
  const [sourceUrl, setSourceUrl] = useState("");
  const [title, setTitle] = useState("");
  const [cacheDomain, setCacheDomain] = useState<CacheDomain>(props.defaultCacheDomain);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setCacheDomain(props.defaultCacheDomain);
  }, [props.defaultCacheDomain]);

  const handleSubmit = async () => {
    if (!sourceUrl.trim()) {
      return;
    }
    setSubmitting(true);
    try {
      const ok = await props.onAddLink({
        source_url: sourceUrl.trim(),
        ...(title.trim() ? { title: title.trim() } : {}),
        cache_domain: cacheDomain,
      });
      if (ok) {
        setSourceUrl("");
        setTitle("");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <PostRetentionPolicyBar
        retentionHours={props.retentionHours}
        busy={props.busy}
        onSavePolicy={props.onSavePolicy}
      />

      <div className="apple-card-surface space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink">
            <Link2 aria-hidden="true" className="size-3.5 text-primary" />
            添加贴文链接至当前账号
          </div>
          <ExtensionCaptureGuideDialog />
        </div>
        <div className="grid gap-2.5 sm:grid-cols-12">
          <div className="space-y-1 sm:col-span-5">
            <Label htmlFor="user-post-url" className="text-[11px]">
              贴文链接（必填）
            </Label>
            <Input
              id="user-post-url"
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://www.reddit.com/r/..."
              className="text-xs"
            />
          </div>
          <div className="space-y-1 sm:col-span-4">
            <Label htmlFor="user-post-title" className="text-[11px]">
              贴文标题（可选，留空自动识别）
            </Label>
            <Input
              id="user-post-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="如：意式咖啡机长期维护讨论"
              className="text-xs"
            />
          </div>
          <div className="space-y-1 sm:col-span-3">
            <Label className="text-[11px]">缓存域</Label>
            <Select value={cacheDomain} onValueChange={(v) => setCacheDomain(v as CacheDomain)}>
              <SelectTrigger className="w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {CACHE_DOMAINS.map((d) => (
                  <SelectItem key={d} value={d}>
                    {CACHE_DOMAIN_LABELS[d]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={props.busy || submitting || !sourceUrl.trim()}
            onClick={() => {
              void handleSubmit();
            }}
          >
            <Plus aria-hidden="true" className="mr-1.5 size-3.5" />
            {submitting ? "正在添加…" : "添加贴文链接"}
          </Button>
        </div>
      </div>

      <div className="apple-card-surface space-y-3 p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-ink">账号贴文列表</span>
          <span className="measured text-[11px] text-ink-muted">共 {props.posts.length} 篇</span>
        </div>

        {props.posts.length === 0 ? (
          <div className="rounded-[8px] bg-paper-2 py-8 text-center text-xs text-ink-muted">
            当前账号暂无贴文记录。可在上方添加贴文链接，或在「播客质量与声学调优」完成编导与合成后自动同步至此。
          </div>
        ) : (
          <div className="space-y-2.5">
            {props.posts.map((post) => (
              <div
                key={post.post_id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-[10px] border border-rule bg-surface p-3.5"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={POST_STATUS_VARIANT[post.status]}>
                      {POST_STATUS_LABELS[post.status]}
                    </Badge>
                    <Badge variant="outline">{CACHE_DOMAIN_LABELS[post.cache_domain]}</Badge>
                    <span className="text-[11px] text-ink-muted">{post.source_domain}</span>
                  </div>
                  <div className="truncate text-sm font-medium text-ink">
                    {formatUserPostTitle(post)}
                  </div>
                  {post.source_url && (
                    <a
                      href={post.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-full items-center gap-1 truncate text-[11px] text-primary hover:underline"
                    >
                      <span className="truncate">{post.source_url}</span>
                      <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
                    </a>
                  )}
                  <div className="measured flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-muted">
                    <span>已解析 {(post.parsed_units ?? []).length} 条</span>
                    <span>朗读脚本 {post.script_lines.length} 句</span>
                    <span>合成语音 {post.audio_slices.length} 段</span>
                    <span>更新于 {formatTimeShort(post.updated_at_ms)}</span>
                    {post.expires_at_ms > 0 && (
                      <span>有效期至 {formatTimeShort(post.expires_at_ms)}</span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(post.parsed_units ?? []).length > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => props.onOpenParsedDetail(post)}
                    >
                      <FileSearch aria-hidden="true" className="mr-1 size-3" />
                      查看解析
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={props.parsingPostId === post.post_id}
                      onClick={() => props.onParseAndOpen(post)}
                    >
                      <FileSearch aria-hidden="true" className="mr-1 size-3" />
                      {props.parsingPostId === post.post_id ? "正在解析…" : "解析贴文"}
                    </Button>
                  )}
                  {post.source_url && (
                    <Button type="button" variant="outline" size="xs" asChild>
                      <a href={post.source_url} target="_blank" rel="noopener noreferrer">
                        <ExternalLink aria-hidden="true" className="mr-1 size-3" />
                        查看原文
                      </a>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={post.script_lines.length === 0}
                    onClick={() => props.onInspectScript(post.post_id)}
                  >
                    <FileText aria-hidden="true" className="mr-1 size-3" />
                    查看脚本
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={post.audio_slices.length === 0}
                    onClick={() => props.onInspectAudio(post.post_id)}
                  >
                    <FileAudio aria-hidden="true" className="mr-1 size-3" />
                    试听语音
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => props.onOpenInQualityLab(post)}
                  >
                    去调优台架
                    <ArrowRight aria-hidden="true" className="ml-1 size-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`删除贴文 ${post.title}`}
                    title="删除贴文"
                    className="text-ink-muted hover:text-bad"
                    onClick={() => props.onDeletePost(post.post_id)}
                  >
                    <Trash2 aria-hidden="true" className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function UserScriptsPreviewTab(props: {
  posts: readonly UserPostRecord[];
  selectedPostId: string;
  onSelectPostId: (postId: string) => void;
  onOpenInQualityLab: (post: UserPostRecord) => void;
}) {
  const activePost =
    props.posts.find((p) => p.post_id === props.selectedPostId) ?? props.posts[0] ?? null;

  if (!activePost) {
    return (
      <div className="apple-card-surface py-12 text-center text-xs text-ink-muted">
        当前账号暂无贴文与朗读脚本。请先在「贴文列表」添加贴文链接，或在「播客质量与声学调优」生成脚本。
      </div>
    );
  }

  return (
    <div className="apple-card-surface space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs font-medium text-ink-2">选择贴文</Label>
          <Select value={activePost.post_id} onValueChange={props.onSelectPostId}>
            <SelectTrigger size="sm" className="min-w-[220px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {props.posts.map((p) => (
                <SelectItem key={p.post_id} value={p.post_id}>
                  {formatUserPostTitle(p)}（{p.script_lines.length} 句）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => props.onOpenInQualityLab(activePost)}
        >
          在调优台架编辑脚本
          <ArrowRight aria-hidden="true" className="ml-1 size-3" />
        </Button>
      </div>

      {activePost.script_lines.length === 0 ? (
        <div className="rounded-[8px] bg-paper-2 py-8 text-center text-xs text-ink-muted">
          该贴文尚未生成朗读脚本，可点击右上角「在调优台架编辑脚本」前往生成。
        </div>
      ) : (
        <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
          {activePost.script_lines.map((line) => (
            <div
              key={`${activePost.post_id}-${line.line_seq}-${line.utterance_id}`}
              className="rounded-[8px] border border-rule bg-surface p-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="measured font-semibold text-ink-muted">#{line.line_seq}</span>
                <Badge variant="secondary">{formatVoiceSlotText(line.voice_slot)}</Badge>
                <Badge variant="outline">{UTTERANCE_KIND_LABELS[line.utterance_kind]}</Badge>
                <Badge variant="outline">{EMOTION_LABELS[line.emotion]}</Badge>
                <span className="measured text-[11px] text-ink-muted">
                  停顿 {line.pause_before_ms} ms
                </span>
              </div>
              <p className="mt-2 leading-relaxed text-ink">{line.display_text}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function UserAudioPreviewTab(props: {
  account: WorkbenchUserAccount;
  posts: readonly UserPostRecord[];
  selectedPostId: string;
  onSelectPostId: (postId: string) => void;
}) {
  const activePost =
    props.posts.find((p) => p.post_id === props.selectedPostId) ?? props.posts[0] ?? null;
  const [seqPlayingIdx, setSeqPlayingIdx] = useState<number | null>(null);
  const [playNonce, setPlayNonce] = useState(0);
  const [stopNonce, setStopNonce] = useState(0);

  const stopSequential = useCallback(() => {
    setSeqPlayingIdx(null);
    setStopNonce((n) => n + 1);
  }, []);

  if (!activePost) {
    return (
      <div className="apple-card-surface py-12 text-center text-xs text-ink-muted">
        当前账号暂无合成语音记录。请先在「播客质量与声学调优」完成语音合成后即可在此试听预览。
      </div>
    );
  }

  const slices = activePost.audio_slices;
  const totalDurationMs = slices.reduce((acc, s) => acc + s.duration_ms, 0);
  const totalBytes = slices.reduce((acc, s) => acc + s.audio_bytes, 0);
  const cacheHits = slices.filter((s) => s.cache_hit).length;
  const lineTextBySeq = new Map(activePost.script_lines.map((l) => [l.line_seq, l.display_text]));

  const handleStartSequential = () => {
    setSeqPlayingIdx(0);
    setPlayNonce((n) => n + 1);
  };

  const handleSliceEnded = (idx: number) => {
    if (seqPlayingIdx !== idx) {
      return;
    }
    if (idx + 1 < slices.length) {
      setSeqPlayingIdx(idx + 1);
      setPlayNonce((n) => n + 1);
    } else {
      setSeqPlayingIdx(null);
    }
  };

  return (
    <div className="apple-card-surface space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs font-medium text-ink-2">选择贴文</Label>
          <Select value={activePost.post_id} onValueChange={props.onSelectPostId}>
            <SelectTrigger size="sm" className="min-w-[220px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {props.posts.map((p) => (
                <SelectItem key={p.post_id} value={p.post_id}>
                  {formatUserPostTitle(p)}（{p.audio_slices.length} 段语音）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {slices.length > 0 &&
          (seqPlayingIdx !== null ? (
            <Button type="button" variant="destructive" size="xs" onClick={stopSequential}>
              <Square aria-hidden="true" className="mr-1 size-3" />
              停止顺序联播
            </Button>
          ) : (
            <Button type="button" variant="secondary" size="xs" onClick={handleStartSequential}>
              <ListMusic aria-hidden="true" className="mr-1 size-3" />
              整篇顺序联播（{slices.length} 段）
            </Button>
          ))}
      </div>

      {slices.length === 0 ? (
        <div className="rounded-[8px] bg-paper-2 py-8 text-center text-xs text-ink-muted">
          该贴文尚未完成云端或本机语音合成。
        </div>
      ) : (
        <>
          <div className="measured flex flex-wrap gap-x-4 gap-y-1 rounded-[8px] bg-paper-2 px-3 py-2 text-[11px] text-ink-2">
            <span>共 {slices.length} 段</span>
            <span>总时长 {(totalDurationMs / 1000).toFixed(1)} 秒</span>
            <span>总体积 {formatBytes(totalBytes)}</span>
            <span>缓存命中 {cacheHits} 段</span>
          </div>

          <div className="max-h-[520px] space-y-2.5 overflow-y-auto pr-1">
            {slices.map((slice, idx) => {
              const isPlaying = seqPlayingIdx === idx;
              const lineText = lineTextBySeq.get(slice.line_seq) ?? "";
              return (
                <div
                  key={`${slice.audio_file_key}`}
                  className={`space-y-2 rounded-[8px] border p-3 text-xs ${
                    isPlaying ? "border-signal/50 bg-signal-soft/60" : "border-rule bg-surface"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="measured font-semibold text-ink-muted">
                        #{slice.line_seq}
                      </span>
                      <Badge variant="secondary">{formatVoiceSlotText(slice.voice_slot)}</Badge>
                      <Badge variant="outline">{formatVendorHumanName(slice.provider_used)}</Badge>
                      <Badge variant={slice.cache_hit ? "ok" : "outline"}>
                        {slice.cache_hit ? "缓存命中" : "新合成"}
                      </Badge>
                    </div>
                    <div className="measured flex items-center gap-2 text-[11px] text-ink-muted">
                      <span>音色 {slice.voice_used}</span>
                      <span>{(slice.duration_ms / 1000).toFixed(1)}s</span>
                      <span>{formatBytes(slice.audio_bytes)}</span>
                    </div>
                  </div>
                  {lineText && <p className="text-ink-2 leading-relaxed">{lineText}</p>}
                  <WaveformPlayer
                    audioUrl={buildUserAudioSliceUrl(props.account.accountId, slice.audio_file_key)}
                    fallbackDurationMs={slice.duration_ms}
                    account={props.account}
                    autoPlayTrigger={seqPlayingIdx === idx ? playNonce : 0}
                    stopTrigger={stopNonce}
                    onPlaybackEnded={() => handleSliceEnded(idx)}
                  />
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function UserDataWorkspacePanel() {
  const { activeAccount, upsertQueuedPost, setQualityStep } = useWorkbench();
  const [activeTab, setActiveTab] = useState<WorkspaceTabKey>("settings");
  const [posts, setPosts] = useState<UserPostRecord[]>([]);
  const [retentionHours, setRetentionHours] = useState<number>(168);
  const [selectedPostId, setSelectedPostId] = useState<string>("");
  const [detailPostId, setDetailPostId] = useState<string | null>(null);
  const [parsingPostId, setParsingPostId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadWorkspace = useCallback(async () => {
    setBusy(true);
    try {
      const ws = await apiFetchUserWorkspace(activeAccount.accountId);
      setPosts(ws.posts);
      setRetentionHours(ws.retention_hours);
      setSelectedPostId((prev) =>
        prev && ws.posts.some((p) => p.post_id === prev) ? prev : (ws.posts[0]?.post_id ?? ""),
      );
    } catch (err) {
      setFeedback({ kind: "err", text: formatClientError(err, "加载账号业务数据失败") });
    } finally {
      setBusy(false);
    }
  }, [activeAccount.accountId]);

  useEffect(() => {
    setFeedback(null);
    void loadWorkspace();
  }, [loadWorkspace]);

  const handleAddPostLink = async (payload: {
    source_url: string;
    title?: string;
    cache_domain: CacheDomain;
  }): Promise<boolean> => {
    setFeedback(null);
    try {
      const created = await apiAddUserPostLink(activeAccount.accountId, payload);
      await loadWorkspace();
      setSelectedPostId(created.post_id);
      setFeedback({ kind: "ok", text: `已将贴文「${created.title}」添加到当前账号列表。` });
      return true;
    } catch (err) {
      setFeedback({ kind: "err", text: formatClientError(err, "添加贴文链接失败") });
      return false;
    }
  };

  const handleDeletePost = async (postId: string) => {
    setFeedback(null);
    try {
      await apiDeleteUserPost(activeAccount.accountId, postId);
      await loadWorkspace();
      setFeedback({ kind: "ok", text: "已删除该贴文及其关联合成语音。" });
    } catch (err) {
      setFeedback({ kind: "err", text: formatClientError(err, "删除贴文失败") });
    }
  };

  const handleSavePolicy = async (nextHours: number) => {
    setFeedback(null);
    try {
      const res = await apiUpdateUserWorkspacePolicy(nextHours);
      setRetentionHours(res.retention_hours);
      await loadWorkspace();
      const pruneHint =
        res.pruned_expired_posts > 0 ? `，已同步清理 ${res.pruned_expired_posts} 篇到期贴文` : "";
      setFeedback({
        kind: "ok",
        text: `已将贴文数据有效期更新为 ${formatRetentionLabel(res.retention_hours)}${pruneHint}。`,
      });
    } catch (err) {
      setFeedback({ kind: "err", text: formatClientError(err, "更新贴文数据有效期失败") });
    }
  };

  const handleParseAndOpen = async (post: UserPostRecord) => {
    setParsingPostId(post.post_id);
    setFeedback(null);
    try {
      const updated = await apiParseUserPost(activeAccount.accountId, post.post_id);
      setPosts((prev) => prev.map((p) => (p.post_id === updated.post_id ? updated : p)));
      setDetailPostId(updated.post_id);
    } catch (err) {
      setDetailPostId(post.post_id);
      setFeedback({
        kind: "err",
        text: formatClientError(err, "自动解析受限，可在详情页粘贴原文解析"),
      });
    } finally {
      setParsingPostId(null);
    }
  };

  const handleOpenInQualityLab = async (post: UserPostRecord) => {
    const draftPost = await buildQueuedDraftFromUserPost(post);
    upsertQueuedPost(draftPost);
    setQualityStep(post.script_lines.length > 0 ? "script" : "ingest");
  };

  const scriptReadyCount = posts.filter((p) => p.script_lines.length > 0).length;
  const audioReadyCount = posts.filter((p) => p.audio_slices.length > 0).length;

  const tabOptions: ReadonlyArray<{ value: WorkspaceTabKey; label: string }> = [
    { value: "settings", label: "设置信息" },
    { value: "posts", label: `贴文列表 (${posts.length})` },
    { value: "scripts", label: `朗读脚本 (${scriptReadyCount})` },
    { value: "audio", label: `合成语音 (${audioReadyCount})` },
  ];

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AppleSegmented
          layoutId="user-ios-workspace-tab"
          ariaLabel="注册用户 iOS 业务数据视角切换"
          value={activeTab}
          options={tabOptions}
          onValueChange={setActiveTab}
        />

        {activeTab !== "settings" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void loadWorkspace();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={`mr-1.5 size-3.5 ${busy ? "motion-safe:animate-spin" : ""}`}
            />
            刷新用户数据
          </Button>
        )}
      </div>

      {feedback && activeTab !== "settings" && (
        <Alert variant={feedback.kind === "err" ? "destructive" : "default"}>
          <AlertTitle>{feedback.kind === "err" ? "操作提示" : "数据已更新"}</AlertTitle>
          <AlertDescription>{feedback.text}</AlertDescription>
        </Alert>
      )}

      {activeTab === "settings" && <IosPrefsEditor />}

      {activeTab === "posts" && (
        <UserPostLinksTab
          posts={posts}
          retentionHours={retentionHours}
          defaultCacheDomain={activeAccount.iosPrefs.default_cache_domain}
          busy={busy}
          parsingPostId={parsingPostId}
          onSavePolicy={handleSavePolicy}
          onAddLink={handleAddPostLink}
          onDeletePost={(postId) => {
            void handleDeletePost(postId);
          }}
          onOpenParsedDetail={(post) => {
            setDetailPostId(post.post_id);
          }}
          onParseAndOpen={(post) => {
            void handleParseAndOpen(post);
          }}
          onInspectScript={(postId) => {
            setSelectedPostId(postId);
            setActiveTab("scripts");
          }}
          onInspectAudio={(postId) => {
            setSelectedPostId(postId);
            setActiveTab("audio");
          }}
          onOpenInQualityLab={handleOpenInQualityLab}
        />
      )}

      {activeTab === "scripts" && (
        <UserScriptsPreviewTab
          posts={posts}
          selectedPostId={selectedPostId}
          onSelectPostId={setSelectedPostId}
          onOpenInQualityLab={handleOpenInQualityLab}
        />
      )}

      {activeTab === "audio" && (
        <UserAudioPreviewTab
          key={`${activeAccount.accountId}:${selectedPostId}`}
          account={activeAccount}
          posts={posts}
          selectedPostId={selectedPostId}
          onSelectPostId={setSelectedPostId}
        />
      )}

      <UserPostDetailOverlay
        open={detailPostId !== null}
        accountId={activeAccount.accountId}
        post={posts.find((p) => p.post_id === detailPostId) ?? null}
        onClose={() => setDetailPostId(null)}
        onPostUpdated={(updated) => {
          setPosts((prev) => prev.map((p) => (p.post_id === updated.post_id ? updated : p)));
        }}
        onOpenInQualityLab={(post) => {
          void handleOpenInQualityLab(post);
        }}
      />
    </div>
  );
}
