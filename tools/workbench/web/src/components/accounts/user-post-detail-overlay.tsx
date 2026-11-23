import { AppleSegmented } from "@/components/shared/apple-segmented";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { apiClearUserPostParsed, apiParseUserPost } from "@/lib/api-client";
import { formatClientError } from "@/lib/formatters";
import { CACHE_DOMAIN_LABELS, formatPostHumanTitle } from "@/lib/ui-labels";
import type { UserParsedUnit, UserPostParserKind, UserPostRecord } from "@/types/workbench";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  FileSearch,
  Image as ImageIcon,
  MessageSquareText,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

type DetailViewMode = "parsed" | "original";

const PARSER_KIND_LABELS: Readonly<Record<UserPostParserKind, string>> = {
  HACKER_NEWS: "Hacker News 公开接口解析",
  REDDIT: "Reddit 公开结构解析",
  GITHUB_ISSUE: "GitHub 讨论接口解析",
  HTML_ARTICLE: "网页正文结构提取",
  CLIENT_DOM_EXTRACT: "端侧 DOM 采集（浏览器插件）",
  SCRIPT_DERIVED: "从已有朗读脚本还原",
  PASTED_TEXT: "手动粘贴原文解析",
};

const DETAIL_VIEW_OPTIONS: ReadonlyArray<{ value: DetailViewMode; label: string }> = [
  { value: "parsed", label: "解析后的贴文与评论" },
  { value: "original", label: "贴文原文" },
];

function formatDateTimeShort(tsMs: number): string {
  return new Date(tsMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatOffsetHoursText(hours: number): string {
  if (hours <= 0) {
    return "发布当时";
  }
  if (hours < 1) {
    return `主帖后 ${Math.max(1, Math.round(hours * 60))} 分钟`;
  }
  return `主帖后 ${hours.toFixed(1)} 小时`;
}

function resolveDisplayTitle(post: UserPostRecord): string {
  return post.title === post.post_id ? formatPostHumanTitle(post.post_id) : post.title;
}

function CommentListSection(props: {
  comments: readonly UserParsedUnit[];
  showRawText: boolean;
}) {
  const [keyword, setKeyword] = useState("");
  const [onlyOp, setOnlyOp] = useState(false);

  const normalizedQuery = keyword.trim().toLowerCase();
  const visibleComments = props.comments.filter((item) => {
    if (onlyOp && !item.is_op) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const text = (props.showRawText ? item.raw_text : item.clean_text).toLowerCase();
    return (
      text.includes(normalizedQuery) || item.author_label.toLowerCase().includes(normalizedQuery)
    );
  });

  return (
    <section className="apple-card-surface space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-3">
        <div className="flex items-center gap-2">
          <MessageSquareText aria-hidden="true" className="size-4 text-primary" />
          <h3 className="text-sm font-semibold text-ink">评论列表</h3>
          <Badge variant="secondary" className="measured">
            共 {visibleComments.length} / {props.comments.length} 条
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-52">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted"
            />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索评论内容或作者…"
              className="h-7 pl-8 text-xs"
            />
          </div>

          <div className="flex items-center gap-1.5 text-xs text-ink-2">
            <Switch id="filter-only-op" checked={onlyOp} onCheckedChange={setOnlyOp} />
            <Label htmlFor="filter-only-op" className="cursor-pointer text-xs font-normal">
              仅看帖主回复
            </Label>
          </div>
        </div>
      </div>

      {visibleComments.length === 0 ? (
        <div className="rounded-[8px] bg-paper-2 py-8 text-center text-xs text-ink-muted">
          {props.comments.length === 0
            ? "当前贴文未提取到读者评论，可通过下方「手动粘贴原文解析」补充评论内容。"
            : "当前筛选条件下没有匹配的评论。"}
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleComments.map((comment, idx) => {
            const indentPx = Math.min(Math.max(0, comment.depth - 1), 3) * 20;
            const body = props.showRawText ? comment.raw_text : comment.clean_text;
            return (
              <div
                key={comment.unit_id}
                style={{ marginLeft: `${indentPx}px` }}
                className="rounded-[10px] border border-rule bg-surface p-3.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="measured text-[11px] text-ink-muted">#{idx + 1}</span>
                    <Badge variant={comment.is_op ? "default" : "secondary"}>
                      {comment.is_op ? "帖主回复" : "读者评论"}
                    </Badge>
                    <span className="font-medium text-ink">{comment.author_label}</span>
                    {comment.depth > 1 && (
                      <Badge variant="outline" className="text-[10px]">
                        嵌套回复 · 第 {comment.depth} 层
                      </Badge>
                    )}
                    {comment.has_image && (
                      <Badge variant="outline" className="gap-1 text-[10px]">
                        <ImageIcon aria-hidden="true" className="size-3" />
                        含附图
                      </Badge>
                    )}
                  </div>
                  <span className="measured text-[11px] text-ink-muted">
                    {formatOffsetHoursText(comment.published_offset_hours)}
                  </span>
                </div>
                <p className="mt-2 whitespace-pre-wrap leading-relaxed text-ink">{body}</p>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function OriginalSourceView(props: { post: UserPostRecord }) {
  const { post } = props;
  const units = post.parsed_units ?? [];
  const summary = post.parsed_summary ?? null;

  return (
    <div className="space-y-4">
      <section className="apple-card-surface flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0 space-y-1">
          <div className="text-xs font-semibold text-ink">贴文原始出处</div>
          {post.source_url ? (
            <div className="truncate text-xs text-ink-2">{post.source_url}</div>
          ) : (
            <div className="text-xs text-ink-muted">
              当前贴文来源于本地测试样本（无外部网页链接），以下展示系统保留的完整原始文本。
            </div>
          )}
        </div>

        {post.source_url && (
          <Button type="button" size="sm" asChild>
            <a href={post.source_url} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" className="mr-1.5 size-3.5" />
              在新标签页打开原网页
            </a>
          </Button>
        )}
      </section>

      <section className="apple-card-surface space-y-3 p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-ink">原始文本快照</h3>
          {summary && (
            <Badge variant="outline">
              {PARSER_KIND_LABELS[summary.parser_kind]} ·{" "}
              {formatDateTimeShort(summary.parsed_at_ms)}
            </Badge>
          )}
        </div>

        {units.length === 0 && !summary?.raw_excerpt ? (
          <div className="rounded-[8px] bg-paper-2 py-8 text-center text-xs text-ink-muted">
            尚未抓取原文快照，请点击右上角「解析贴文」或粘贴原文内容。
          </div>
        ) : (
          <div className="space-y-3">
            {units.length > 0 ? (
              units.map((unit, idx) => (
                <div
                  key={`raw-${unit.unit_id}`}
                  className="rounded-[8px] border border-rule bg-paper-2 p-3 text-xs"
                >
                  <div className="mb-1.5 flex items-center gap-2 text-[11px] text-ink-muted">
                    <Badge variant={unit.unit_kind === "POST_BODY" ? "default" : "secondary"}>
                      {unit.unit_kind === "POST_BODY" ? "主帖原文" : `评论原文 #${idx}`}
                    </Badge>
                    <span>{unit.author_label}</span>
                  </div>
                  <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-ink">
                    {unit.raw_text}
                  </pre>
                </div>
              ))
            ) : (
              <pre className="whitespace-pre-wrap break-words rounded-[8px] bg-paper-2 p-4 font-sans text-xs leading-relaxed text-ink">
                {summary?.raw_excerpt}
              </pre>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function ManualPasteParseCard(props: {
  busy: boolean;
  onParsePasted: (rawContent: string) => Promise<void>;
}) {
  const [pasteDraft, setPasteDraft] = useState("");

  const handleSubmit = async () => {
    if (!pasteDraft.trim()) {
      return;
    }
    await props.onParsePasted(pasteDraft.trim());
    setPasteDraft("");
  };

  return (
    <section className="apple-card-surface space-y-3 p-4">
      <div className="space-y-0.5">
        <Label htmlFor="manual-parse-input" className="text-xs font-semibold text-ink">
          手动粘贴原文解析（目标站点需登录或受限时的备选入口）
        </Label>
        <p className="text-[11px] text-ink-muted">
          将主帖正文与各条评论按空行分段粘贴至下方，第一段识别为主帖正文，后续各段自动拆分为评论列表。
        </p>
      </div>
      <Textarea
        id="manual-parse-input"
        rows={5}
        value={pasteDraft}
        onChange={(e) => setPasteDraft(e.target.value)}
        placeholder={"第一段：主帖正文内容…\n\n第二段：读者评论一…\n\n第三段：读者评论二…"}
        className="text-xs leading-relaxed"
      />
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={props.busy || !pasteDraft.trim()}
          onClick={() => {
            void handleSubmit();
          }}
        >
          <FileSearch aria-hidden="true" className="mr-1.5 size-3.5" />
          解析粘贴内容
        </Button>
      </div>
    </section>
  );
}

function ParsedBodyAndCommentsView(props: {
  displayTitle: string;
  postBodies: readonly UserParsedUnit[];
  comments: readonly UserParsedUnit[];
  showRawText: boolean;
}) {
  if (props.postBodies.length === 0 && props.comments.length === 0) {
    return (
      <div className="apple-card-surface py-12 text-center text-xs text-ink-muted">
        当前贴文尚未解析。点击右上角「立即解析贴文」自动抓取原网页结构，或在上方粘贴贴文与评论原文进行本地解析。
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <section className="apple-card-surface space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-2.5">
          <div className="flex items-center gap-2">
            <Badge variant="default">主帖正文</Badge>
            <span className="text-sm font-semibold text-ink">{props.displayTitle}</span>
          </div>
          {props.postBodies[0] && (
            <span className="text-xs text-ink-muted">作者：{props.postBodies[0].author_label}</span>
          )}
        </div>

        {props.postBodies.map((bodyUnit) => (
          <div key={bodyUnit.unit_id} className="space-y-2 text-sm leading-relaxed text-ink">
            <p className="whitespace-pre-wrap">
              {props.showRawText ? bodyUnit.raw_text : bodyUnit.clean_text}
            </p>
            {bodyUnit.has_image && (
              <Badge variant="outline" className="gap-1 text-[11px]">
                <ImageIcon aria-hidden="true" className="size-3" />
                主帖包含配图
              </Badge>
            )}
          </div>
        ))}
      </section>

      <CommentListSection comments={props.comments} showRawText={props.showRawText} />
    </div>
  );
}

function PostDetailHeaderBar(props: {
  displayTitle: string;
  post: UserPostRecord;
  postBodyCount: number;
  commentCount: number;
  hasParsedUnits: boolean;
  busy: boolean;
  onClose: () => void;
  onRunParse: () => void;
  onShowOriginalTab: () => void;
  onClearParsed: () => void;
  onOpenInQualityLab: () => void;
}) {
  const summary = props.post.parsed_summary ?? null;
  return (
    <header className="shrink-0 border-b border-rule bg-surface/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-6 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <Button type="button" variant="outline" size="sm" onClick={props.onClose}>
            <ArrowLeft aria-hidden="true" className="mr-1.5 size-3.5" />
            返回贴文列表
          </Button>
          <div className="h-5 w-px shrink-0 bg-rule" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-medium tracking-tight text-ink">
                {props.displayTitle}
              </h2>
              <Badge variant="outline">{CACHE_DOMAIN_LABELS[props.post.cache_domain]}</Badge>
              <span className="text-xs text-ink-muted">{props.post.source_domain}</span>
            </div>
            <div className="measured mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-ink-muted">
              <span>
                主帖 {props.postBodyCount} 段 · 评论 {props.commentCount} 条
              </span>
              {summary && <span>{PARSER_KIND_LABELS[summary.parser_kind]}</span>}
              {props.post.expires_at_ms > 0 && (
                <span>有效期至 {formatDateTimeShort(props.post.expires_at_ms)}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={props.busy} onClick={props.onRunParse}>
            <RefreshCw
              aria-hidden="true"
              className={`mr-1.5 size-3.5 ${props.busy ? "motion-safe:animate-spin" : ""}`}
            />
            {props.hasParsedUnits ? "重新解析贴文" : "立即解析贴文"}
          </Button>

          {props.post.source_url ? (
            <Button type="button" variant="outline" size="sm" asChild>
              <a href={props.post.source_url} target="_blank" rel="noopener noreferrer">
                <ExternalLink aria-hidden="true" className="mr-1.5 size-3.5" />
                跳转查看贴文原文
              </a>
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={props.onShowOriginalTab}>
              <FileSearch aria-hidden="true" className="mr-1.5 size-3.5" />
              查看贴文原文
            </Button>
          )}

          {props.hasParsedUnits && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={props.busy}
              onClick={props.onClearParsed}
            >
              <Trash2 aria-hidden="true" className="mr-1.5 size-3.5 text-bad" />
              清空解析
            </Button>
          )}

          <Button type="button" variant="secondary" size="sm" onClick={props.onOpenInQualityLab}>
            去调优台架
            <ArrowRight aria-hidden="true" className="ml-1 size-3.5" />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭贴文解析详情"
            onClick={props.onClose}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </div>
    </header>
  );
}

export interface UserPostDetailOverlayProps {
  open: boolean;
  accountId: string;
  post: UserPostRecord | null;
  onClose: () => void;
  onPostUpdated: (updated: UserPostRecord) => void;
  onOpenInQualityLab: (post: UserPostRecord) => void;
}

export function UserPostDetailOverlay({
  open,
  accountId,
  post,
  onClose,
  onPostUpdated,
  onOpenInQualityLab,
}: UserPostDetailOverlayProps) {
  const [viewMode, setViewMode] = useState<DetailViewMode>("parsed");
  const [showRawText, setShowRawText] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setNotice(null);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open || !post) {
    return null;
  }

  const units = post.parsed_units ?? [];
  const postBodies = units.filter((u) => u.unit_kind === "POST_BODY");
  const comments = units.filter((u) => u.unit_kind !== "POST_BODY");
  const displayTitle = resolveDisplayTitle(post);

  const handleRunParse = async (rawContent?: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const updated = await apiParseUserPost(
        accountId,
        post.post_id,
        rawContent ? { rawContent } : undefined,
      );
      onPostUpdated(updated);
      setShowPasteBox(false);
      setViewMode("parsed");
      setNotice({
        kind: "ok",
        text: `解析完成：共提取 ${updated.parsed_summary?.post_body_count ?? 0} 段主帖正文与 ${updated.parsed_summary?.comment_count ?? 0} 条评论。`,
      });
    } catch (err) {
      setShowPasteBox(true);
      setNotice({ kind: "err", text: formatClientError(err, "贴文解析失败") });
    } finally {
      setBusy(false);
    }
  };

  const handleClearParsed = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const cleared = await apiClearUserPostParsed(accountId, post.post_id);
      onPostUpdated(cleared);
      setNotice({ kind: "ok", text: "已清空本篇贴文的解析结果。" });
    } catch (err) {
      setNotice({ kind: "err", text: formatClientError(err, "清空解析结果失败") });
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <dialog
      open
      aria-modal="true"
      aria-label={`贴文解析详情：${displayTitle}`}
      className="fixed inset-0 z-40 m-0 flex h-full max-h-none w-full max-w-none flex-col border-0 bg-paper p-0 text-ink"
    >
      <PostDetailHeaderBar
        displayTitle={displayTitle}
        post={post}
        postBodyCount={postBodies.length}
        commentCount={comments.length}
        hasParsedUnits={units.length > 0}
        busy={busy}
        onClose={onClose}
        onRunParse={() => {
          void handleRunParse();
        }}
        onShowOriginalTab={() => setViewMode("original")}
        onClearParsed={() => {
          void handleClearParsed();
        }}
        onOpenInQualityLab={() => {
          onClose();
          onOpenInQualityLab(post);
        }}
      />

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1440px] space-y-5 px-6 py-6">
          {notice && (
            <Alert variant={notice.kind === "err" ? "destructive" : "default"}>
              <AlertTitle>{notice.kind === "err" ? "解析提示" : "解析成功"}</AlertTitle>
              <AlertDescription>{notice.text}</AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <AppleSegmented
              layoutId="post-detail-view-mode"
              ariaLabel="贴文解析与原文视角切换"
              value={viewMode}
              options={DETAIL_VIEW_OPTIONS}
              onValueChange={setViewMode}
            />

            <div className="flex flex-wrap items-center gap-3">
              {viewMode === "parsed" && units.length > 0 && (
                <div className="flex items-center gap-1.5 text-xs text-ink-2">
                  <Switch
                    id="toggle-raw-text"
                    checked={showRawText}
                    onCheckedChange={setShowRawText}
                  />
                  <Label htmlFor="toggle-raw-text" className="cursor-pointer text-xs font-normal">
                    对照显示未清洗原文
                  </Label>
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setShowPasteBox((v) => !v)}
              >
                {showPasteBox ? "收起手动粘贴区" : "手动粘贴原文解析"}
              </Button>
            </div>
          </div>

          {(showPasteBox || units.length === 0) && (
            <ManualPasteParseCard
              busy={busy}
              onParsePasted={async (text) => {
                await handleRunParse(text);
              }}
            />
          )}

          {viewMode === "parsed" ? (
            <ParsedBodyAndCommentsView
              displayTitle={displayTitle}
              postBodies={postBodies}
              comments={comments}
              showRawText={showRawText}
            />
          ) : (
            <OriginalSourceView post={post} />
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
