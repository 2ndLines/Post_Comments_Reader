import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CACHE_DOMAIN_LABELS, formatPostHumanTitle } from "@/lib/ui-labels";
import {
  CACHE_DOMAINS,
  type CacheDomain,
  type UserPostRecord,
  type UserPostStatus,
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
  MoreHorizontal,
  Plus,
  Puzzle,
  Save,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";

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

const RETENTION_PRESETS: ReadonlyArray<{ label: string; hours: number }> = [
  { label: "1 天", hours: 24 },
  { label: "3 天", hours: 72 },
  { label: "7 天（默认）", hours: 168 },
  { label: "30 天", hours: 720 },
];

const EXTENSION_REL_PATH = "tools/workbench/extension";

function formatTimeShort(tsMs: number): string {
  return new Date(tsMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatReadableQuotaShort(quotaMs: number): string {
  if (quotaMs <= 0) {
    return "0 秒（已耗尽）";
  }
  if (quotaMs >= 3_600_000) {
    return `${(quotaMs / 3_600_000).toFixed(1)} 小时`;
  }
  if (quotaMs >= 60_000) {
    return `${(quotaMs / 60_000).toFixed(1)} 分钟`;
  }
  return `${(quotaMs / 1000).toFixed(1)} 秒`;
}

export function formatUserPostTitle(post: UserPostRecord): string {
  if (post.title === post.post_id) {
    return formatPostHumanTitle(post.post_id);
  }
  return post.title;
}

export function formatRetentionLabel(hours: number): string {
  if (hours % 24 === 0) {
    return `${hours / 24} 天`;
  }
  return `${hours} 小时`;
}

export function PostRetentionPolicyDialog(props: {
  retentionHours: number;
  busy: boolean;
  onSavePolicy: (nextHours: number) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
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
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="xs" className="text-ink-2">
          <Clock aria-hidden="true" className="mr-1 size-3" />
          保留期：{formatRetentionLabel(props.retentionHours)}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>贴文数据有效期策略</DialogTitle>
          <DialogDescription>
            全局配置账号工作区贴文、朗读脚本与合成语音的自动保留时长，到期后自动清理。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {RETENTION_PRESETS.map((preset) => (
              <Button
                key={preset.hours}
                type="button"
                variant={props.retentionHours === preset.hours ? "secondary" : "outline"}
                size="sm"
                disabled={props.busy || saving}
                onClick={() => {
                  setHoursInput(String(preset.hours));
                  void handleSave(preset.hours);
                }}
              >
                {preset.label}
              </Button>
            ))}
          </div>

          <div className="flex items-center gap-2 border-t border-rule pt-3">
            <Label htmlFor="retention-hours-input" className="shrink-0 text-xs">
              自定义时长（小时）
            </Label>
            <Input
              id="retention-hours-input"
              type="number"
              min={1}
              max={8760}
              value={hoursInput}
              onChange={(e) => setHoursInput(e.target.value)}
              className="measured h-8 w-24 text-xs"
            />
            <Button
              type="button"
              size="sm"
              disabled={props.busy || saving}
              onClick={() => {
                void handleSave(Number.parseInt(hoursInput, 10));
              }}
            >
              <Save aria-hidden="true" className="mr-1 size-3.5" />
              保存策略
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ExtensionCaptureGuideDialog() {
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

export function UserPostItemCard(props: {
  post: UserPostRecord;
  parsing: boolean;
  onOpenParsedDetail: () => void;
  onParseAndOpen: () => void;
  onInspectScript: () => void;
  onInspectAudio: () => void;
  onOpenInQualityLab: () => void;
  onDeletePost: () => void;
}) {
  const { post, parsing } = props;
  const parsedCount = (post.parsed_units ?? []).length;

  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-[10px] border border-rule bg-surface p-3.5 transition-colors hover:border-rule-2">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={POST_STATUS_VARIANT[post.status]}>
            {POST_STATUS_LABELS[post.status]}
          </Badge>
          <Badge variant="outline">{CACHE_DOMAIN_LABELS[post.cache_domain]}</Badge>
          <span className="text-[11px] text-ink-muted">{post.source_domain}</span>
        </div>

        <div className="truncate text-sm font-medium text-ink">{formatUserPostTitle(post)}</div>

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
          <span>正文与评论 {parsedCount} 条</span>
          <span>脚本 {post.script_lines.length} 句</span>
          <span>语音 {post.audio_slices.length} 段</span>
          <span>更新 {formatTimeShort(post.updated_at_ms)}</span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" size="xs" onClick={props.onOpenInQualityLab}>
          去调优台架
          <ArrowRight aria-hidden="true" className="ml-1 size-3" />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label={`更多操作 ${post.title}`}
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {parsedCount > 0 ? (
              <DropdownMenuItem onSelect={props.onOpenParsedDetail}>
                <FileSearch aria-hidden="true" />
                查看解析正文与评论
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem disabled={parsing} onSelect={props.onParseAndOpen}>
                <FileSearch aria-hidden="true" />
                {parsing ? "正在解析贴文…" : "立即解析贴文"}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={post.script_lines.length === 0}
              onSelect={props.onInspectScript}
            >
              <FileText aria-hidden="true" />
              查看朗读脚本
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={post.audio_slices.length === 0}
              onSelect={props.onInspectAudio}
            >
              <FileAudio aria-hidden="true" />
              试听合成语音
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={props.onDeletePost}>
              <Trash2 aria-hidden="true" />
              删除贴文
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function AddUserPostLinkDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultCacheDomain: CacheDomain;
  busy: boolean;
  onAddLink: (payload: {
    source_url: string;
    title?: string;
    cache_domain: CacheDomain;
  }) => Promise<boolean>;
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
        props.onOpenChange(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Link2 aria-hidden="true" className="size-4 text-primary" />
            添加真实贴文链接
          </DialogTitle>
          <DialogDescription>
            将公开或已授权链接加入当前测试账号队列；登录态评论页也可直接用浏览器插件一键抓取同步。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          <div className="space-y-1.5">
            <Label htmlFor="user-post-url">贴文链接（必填）</Label>
            <Input
              id="user-post-url"
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://www.reddit.com/r/..."
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="user-post-title">自定义标题（留空自动识别）</Label>
            <Input
              id="user-post-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="可选自定义标题"
            />
          </div>
          <div className="space-y-1.5">
            <Label>缓存作用域</Label>
            <Select value={cacheDomain} onValueChange={(v) => setCacheDomain(v as CacheDomain)}>
              <SelectTrigger className="w-full">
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

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={props.busy || submitting || !sourceUrl.trim()}
            onClick={() => {
              void handleSubmit();
            }}
          >
            <Plus aria-hidden="true" className="mr-1 size-3.5" />
            {submitting ? "添加中…" : "确认添加"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
