import {
  CheckCircle2,
  Eye,
  Flame,
  Lock,
  Play,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  AlertBanner,
  CopyableHash,
  EmptyStateBox,
  MetricCard,
  ReadOnlyRoleBadge,
  ScrollableTableWrap,
  SideSheet,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
} from "../components/ui-primitives";
import { formatBytes, formatEpochTimestamp, formatSec } from "../protocols/copy-dict";
import type {
  RecommendedFeedAdminSummary,
  RecommendedFeedImportRequest,
  RecommendedFeedListResponse,
  RecommendedFeedRecordDetail,
  RecommendedFeedStatus,
  RecommendedMediaKind,
  RecommendedWarmupSlice,
} from "../protocols/types";
import type { ViewCommonProps } from "./ops-views";

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "请求失败";
}

function renderStatusBadge(status: RecommendedFeedStatus): ReactNode {
  if (status === "PUBLISHED") {
    return <StatusBadge tone="healthy" label="已上架" />;
  }
  if (status === "DRAFT") {
    return <StatusBadge tone="pending" label="草稿" />;
  }
  return <StatusBadge tone="neutral" label="已下架" />;
}

function buildImportPayload(params: {
  readonly importMode: "url" | "structured";
  readonly sourceUrl: string;
  readonly title: string;
  readonly excerpt: string;
  readonly mediaKind: "AUTO" | RecommendedMediaKind;
  readonly lang: string;
  readonly autoSummarize: boolean;
  readonly summaryLang: string;
  readonly sortOrder: number;
  readonly bodyAuthor: string;
  readonly bodyText: string;
  readonly commentAuthor: string;
  readonly commentText: string;
}): RecommendedFeedImportRequest {
  const langPatch = params.lang !== "AUTO" ? { detected_source_lang: params.lang } : {};
  const mediaPatch = params.mediaKind !== "AUTO" ? { media_kind: params.mediaKind } : {};
  const summaryLangPatch =
    params.summaryLang !== "AUTO" ? { summary_lang: params.summaryLang } : {};
  const excerptPatch = params.excerpt.trim() ? { excerpt: params.excerpt.trim() } : {};
  if (params.importMode === "url") {
    return {
      mode: "url",
      region: "Global-Region",
      source_url: params.sourceUrl.trim(),
      ...(params.title.trim() ? { title: params.title.trim() } : {}),
      ...excerptPatch,
      ...mediaPatch,
      ...langPatch,
      auto_summarize: params.autoSummarize,
      ...summaryLangPatch,
      sort_order: params.sortOrder,
    };
  }
  const units: {
    readonly unit_kind: "POST_BODY" | "COMMENT";
    readonly author_id: string;
    readonly parent_id?: string | null;
    readonly clean_text: string;
  }[] = [
    {
      unit_kind: "POST_BODY",
      author_id: params.bodyAuthor.trim() || "author_op",
      parent_id: null,
      clean_text: params.bodyText.trim(),
    },
  ];
  if (params.commentText.trim().length > 0) {
    units.push({
      unit_kind: "COMMENT",
      author_id: params.commentAuthor.trim() || "author_reply_1",
      parent_id: null,
      clean_text: params.commentText.trim(),
    });
  }
  return {
    mode: "structured",
    region: "Global-Region",
    title: params.title.trim(),
    source_url: params.sourceUrl.trim(),
    ...excerptPatch,
    ...mediaPatch,
    ...langPatch,
    auto_summarize: params.autoSummarize,
    ...summaryLangPatch,
    sort_order: params.sortOrder,
    units,
  };
}

function formatSummaryMetaDescription(detail: RecommendedFeedRecordDetail): string {
  const meta = detail.summary_meta;
  if (meta?.source === "llm") {
    return `模型生成，供应商 ${meta.provider_id ?? "router"}，模型 ${meta.model_id ?? "default"}`;
  }
  if (meta?.source === "fallback_excerpt") {
    return `截取正文生成，原因 ${meta.route_reason ?? "无可用模型"}`;
  }
  return "手动填写或默认摘要";
}

function ImportFeedSideSheet(props: {
  readonly open: boolean;
  readonly regionCode: ViewCommonProps["regionCode"];
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (payload: RecommendedFeedImportRequest) => Promise<void>;
}): ReactNode {
  const [importMode, setImportMode] = useState<"url" | "structured">("url");
  const [sourceUrl, setSourceUrl] = useState("");
  const [title, setTitle] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [mediaKind, setMediaKind] = useState<"AUTO" | RecommendedMediaKind>("AUTO");
  const [lang, setLang] = useState("AUTO");
  const [autoSummarize, setAutoSummarize] = useState(true);
  const [summaryLang, setSummaryLang] = useState("AUTO");
  const [sortOrder, setSortOrder] = useState(100);
  const [bodyAuthor, setBodyAuthor] = useState("author_op");
  const [bodyText, setBodyText] = useState("");
  const [commentAuthor, setCommentAuthor] = useState("author_reply_1");
  const [commentText, setCommentText] = useState("");

  const canSubmit =
    importMode === "url"
      ? sourceUrl.trim().length >= 8
      : sourceUrl.trim().length >= 8 && title.trim().length >= 1 && bodyText.trim().length >= 4;

  const handleConfirm = async () => {
    await props.onSubmit(
      buildImportPayload({
        importMode,
        sourceUrl,
        title,
        excerpt,
        mediaKind,
        lang,
        autoSummarize,
        summaryLang,
        sortOrder,
        bodyAuthor,
        bodyText,
        commentAuthor,
        commentText,
      }),
    );
  };

  return (
    <SideSheet
      open={props.open}
      title="导入公开帖子"
      regionCode={props.regionCode}
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSubmit || props.busy}
            onClick={() => void handleConfirm()}
          >
            <PlusCircle size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{props.busy ? "导入中..." : "保存为草稿"}</span>
          </button>
        </>
      }
    >
      <AlertBanner
        tone="neutral"
        title="导入规则"
        description="新帖子默认进入 Global-Region 草稿列表。系统会拦截违规互动计数文案，原帖和评论入库后不可修改，并保存 SHA-256 校验值。"
      />

      <Tabs
        defaultValue="url"
        value={importMode}
        onValueChange={(v) => setImportMode(v as "url" | "structured")}
      >
        <TabsList ariaLabel="导入方式切换">
          <TabsTrigger value="url">公开链接抓取</TabsTrigger>
          <TabsTrigger value="structured">原文粘贴导入</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="form-field">
        <label htmlFor="feed-import-url" className="form-label">
          公开链接
        </label>
        <input
          id="feed-import-url"
          className="input-control mono-code"
          placeholder="https://news.ycombinator.com/item?id=..."
          value={sourceUrl}
          onChange={(ev) => setSourceUrl(ev.target.value)}
        />
      </div>

      <div className="form-field">
        <label htmlFor="feed-import-title" className="form-label">
          {importMode === "url" ? "标题，留空自动生成" : "标题"}
        </label>
        <input
          id="feed-import-title"
          className="input-control"
          value={title}
          onChange={(ev) => setTitle(ev.target.value)}
        />
      </div>

      <div className="form-field">
        <label htmlFor="feed-import-excerpt" className="form-label">
          摘要，留空自动生成
        </label>
        <textarea
          id="feed-import-excerpt"
          className="input-control"
          rows={2}
          value={excerpt}
          onChange={(ev) => setExcerpt(ev.target.value)}
        />
      </div>

      <div className="form-grid">
        <div className="form-field">
          <label htmlFor="feed-import-lang" className="form-label">
            原文语言
          </label>
          <select
            id="feed-import-lang"
            className="select-control mono-code"
            value={lang}
            onChange={(ev) => setLang(ev.target.value)}
          >
            <option value="AUTO">自动识别</option>
            <option value="en-US">英文 en-US</option>
            <option value="zh-CN">中文 zh-CN</option>
            <option value="ja-JP">日文 ja-JP</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="feed-import-media" className="form-label">
            内容形式
          </label>
          <select
            id="feed-import-media"
            className="select-control mono-code"
            value={mediaKind}
            onChange={(ev) => setMediaKind(ev.target.value as "AUTO" | RecommendedMediaKind)}
          >
            <option value="AUTO">自动识别</option>
            <option value="NONE">纯文本</option>
            <option value="IMAGE">图文</option>
            <option value="VIDEO">含视频</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="feed-import-order" className="form-label">
            排序值，越小越靠前
          </label>
          <input
            id="feed-import-order"
            type="number"
            min={1}
            max={10000}
            className="input-control mono-code"
            value={sortOrder}
            onChange={(ev) => setSortOrder(Number(ev.target.value) || 100)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="feed-import-summary-lang" className="form-label">
            摘要语言
          </label>
          <select
            id="feed-import-summary-lang"
            className="select-control mono-code"
            value={summaryLang}
            onChange={(ev) => setSummaryLang(ev.target.value)}
          >
            <option value="AUTO">跟随原文</option>
            <option value="zh-CN">中文 zh-CN</option>
            <option value="en-US">英文 en-US</option>
          </select>
        </div>
      </div>

      <label
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "8px",
          fontSize: "13px",
          marginBottom: "8px",
        }}
      >
        <input
          type="checkbox"
          checked={autoSummarize}
          onChange={(ev) => setAutoSummarize(ev.target.checked)}
        />
        <span>导入后用模型生成标题和摘要，原文保持只读</span>
      </label>

      {importMode === "structured" ? (
        <>
          <div className="form-field">
            <label htmlFor="feed-body-author" className="form-label">
              作者
            </label>
            <input
              id="feed-body-author"
              className="input-control mono-code"
              value={bodyAuthor}
              onChange={(ev) => setBodyAuthor(ev.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="feed-body-text" className="form-label">
              原帖正文，入库后不可修改
            </label>
            <textarea
              id="feed-body-text"
              className="input-control"
              rows={4}
              value={bodyText}
              onChange={(ev) => setBodyText(ev.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="feed-comment-author" className="form-label">
              评论作者，选填
            </label>
            <input
              id="feed-comment-author"
              className="input-control mono-code"
              value={commentAuthor}
              onChange={(ev) => setCommentAuthor(ev.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="feed-comment-text" className="form-label">
              评论正文，选填，入库后不可修改
            </label>
            <textarea
              id="feed-comment-text"
              className="input-control"
              rows={3}
              value={commentText}
              onChange={(ev) => setCommentText(ev.target.value)}
            />
          </div>
        </>
      ) : null}
    </SideSheet>
  );
}

function DetailAndAuditionSideSheet(props: {
  readonly detail: RecommendedFeedRecordDetail | null;
  readonly regionCode: ViewCommonProps["regionCode"];
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly audioUrl: string | null;
  readonly playingSliceKey: string | null;
  readonly onClose: () => void;
  readonly onSaveMetadata: (
    postId: string,
    payload: {
      readonly title: string;
      readonly excerpt: string;
      readonly media_kind: RecommendedMediaKind;
      readonly sort_order: number;
      readonly status: RecommendedFeedStatus;
    },
  ) => Promise<void>;
  readonly onWarmup: (postId: string) => Promise<void>;
  readonly onSummarize: (postId: string) => Promise<void>;
  readonly onAuditionSlice: (slice: RecommendedWarmupSlice) => Promise<void>;
}): ReactNode {
  const detail = props.detail;
  const [title, setTitle] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [mediaKind, setMediaKind] = useState<RecommendedMediaKind>("NONE");
  const [sortOrder, setSortOrder] = useState(100);
  const [status, setStatus] = useState<RecommendedFeedStatus>("DRAFT");

  useEffect(() => {
    if (!detail) return;
    setTitle(detail.card.title);
    setExcerpt(detail.card.excerpt);
    setMediaKind(detail.card.media_kind);
    setSortOrder(detail.sort_order);
    setStatus(detail.status);
  }, [detail]);

  if (!detail) {
    return null;
  }

  return (
    <SideSheet
      open={Boolean(detail)}
      title={`帖子详情 ${detail.post_id}`}
      regionCode={props.regionCode}
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onClose}>
            关闭
          </button>
          {props.isOperations ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={props.busy || title.trim().length === 0}
              onClick={() =>
                void props.onSaveMetadata(detail.post_id, {
                  title: title.trim(),
                  excerpt: excerpt.trim(),
                  media_kind: mediaKind,
                  sort_order: sortOrder,
                  status,
                })
              }
            >
              <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>保存修改</span>
            </button>
          ) : null}
        </>
      }
    >
      <div className="surface-card">
        <div className="page-header-row" style={{ marginBottom: "8px" }}>
          <span className="metric-card-title">公共音频预热</span>
          {props.isOperations ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={props.busy}
              onClick={() => void props.onWarmup(detail.post_id)}
            >
              <Flame size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {detail.audio_warmup.status === "WARMED" ? "重新生成音频" : "生成公共音频"}
              </span>
            </button>
          ) : null}
        </div>
        <div className="metric-card-sub">
          状态 {detail.audio_warmup.status === "WARMED" ? "已预热" : "未预热"}，共{" "}
          {detail.audio_warmup.slice_count} 段，总时长{" "}
          {formatSec(Math.round(detail.audio_warmup.total_duration_ms / 1000))}
        </div>
        {props.audioUrl ? (
          <div style={{ marginTop: "10px" }}>
            <div className="metric-card-sub" style={{ marginBottom: "4px" }}>
              当前试听切片 <span className="mono-code">{props.playingSliceKey}</span>
            </div>
            <audio controls autoPlay src={props.audioUrl} style={{ width: "100%" }}>
              <track kind="captions" />
            </audio>
          </div>
        ) : null}
        {detail.audio_warmup.preview_slices.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "10px" }}>
            {detail.audio_warmup.preview_slices.map((slice) => (
              <div
                key={slice.utterance_id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  padding: "6px 8px",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "6px",
                }}
              >
                <div className="mono-code" style={{ fontSize: "12px" }}>
                  {slice.unit_kind} · {slice.voice_slot} ·{" "}
                  {formatSec(Math.max(1, Math.round(slice.duration_ms / 1000)))}
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void props.onAuditionSlice(slice)}
                >
                  <Play size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>试听</span>
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="surface-card">
        <div className="page-header-row" style={{ marginBottom: "8px" }}>
          <span className="metric-card-title">标题与摘要</span>
          {props.isOperations ? (
            <button
              type="button"
              className="btn"
              disabled={props.busy}
              onClick={() => void props.onSummarize(detail.post_id)}
            >
              <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>重新生成摘要</span>
            </button>
          ) : null}
        </div>
        <div className="metric-card-sub">{formatSummaryMetaDescription(detail)}</div>
      </div>

      <div className="form-field">
        <label htmlFor="detail-title" className="form-label">
          标题
        </label>
        <input
          id="detail-title"
          className="input-control"
          disabled={!props.isOperations}
          value={title}
          onChange={(ev) => setTitle(ev.target.value)}
        />
      </div>

      <div className="form-field">
        <label htmlFor="detail-excerpt" className="form-label">
          摘要
        </label>
        <textarea
          id="detail-excerpt"
          className="input-control"
          rows={2}
          disabled={!props.isOperations}
          value={excerpt}
          onChange={(ev) => setExcerpt(ev.target.value)}
        />
      </div>

      <div className="form-grid">
        <div className="form-field">
          <label htmlFor="detail-status" className="form-label">
            状态
          </label>
          <select
            id="detail-status"
            className="select-control mono-code"
            disabled={!props.isOperations || detail.is_sample}
            value={status}
            onChange={(ev) => setStatus(ev.target.value as RecommendedFeedStatus)}
          >
            <option value="DRAFT">草稿</option>
            <option value="PUBLISHED">已上架</option>
            <option value="ARCHIVED">已下架</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="detail-media" className="form-label">
            内容形式
          </label>
          <select
            id="detail-media"
            className="select-control mono-code"
            disabled={!props.isOperations}
            value={mediaKind}
            onChange={(ev) => setMediaKind(ev.target.value as RecommendedMediaKind)}
          >
            <option value="NONE">纯文本</option>
            <option value="IMAGE">图文</option>
            <option value="VIDEO">含视频</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="detail-sort" className="form-label">
            排序值
          </label>
          <input
            id="detail-sort"
            type="number"
            className="input-control mono-code"
            disabled={!props.isOperations || detail.is_sample}
            value={sortOrder}
            onChange={(ev) => setSortOrder(Number(ev.target.value) || 0)}
          />
        </div>
      </div>

      <div className="surface-card">
        <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px" }}>
          <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="metric-card-title">只读原文快照</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {detail.canonical.units.map((unit) => (
            <div
              key={unit.unit_id}
              style={{
                padding: "8px",
                border: "1px solid var(--border-subtle)",
                borderRadius: "6px",
              }}
            >
              <div
                className="mono-code"
                style={{ fontSize: "12px", marginBottom: "4px", opacity: 0.8 }}
              >
                {unit.unit_kind} · {unit.author_id} · {unit.unit_id}
              </div>
              <div style={{ fontSize: "13px", lineHeight: 1.5, marginBottom: "6px" }}>
                {unit.clean_text}
              </div>
              <CopyableHash value={unit.text_sha256} ariaDescription="原文 SHA-256 校验值" />
            </div>
          ))}
        </div>
      </div>
    </SideSheet>
  );
}

function TakedownSideSheet(props: {
  readonly target: RecommendedFeedAdminSummary | null;
  readonly regionCode: ViewCommonProps["regionCode"];
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (postId: string, reason: string) => Promise<void>;
}): ReactNode {
  const [reason, setReason] = useState("版权或内容合规下架");
  const target = props.target;
  if (!target) {
    return null;
  }
  return (
    <SideSheet
      open={Boolean(target)}
      title={`紧急下架 ${target.post_id}`}
      regionCode={props.regionCode}
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={props.busy || reason.trim().length < 2}
            onClick={() => void props.onConfirm(target.post_id, reason.trim())}
          >
            <ShieldAlert size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>确认下架</span>
          </button>
        </>
      }
    >
      <AlertBanner
        tone="p0"
        title="确认下架"
        description={`下架后会立刻从 Global-Region 推荐流移除这篇帖子，删除关联的 ${target.audio_warmup.cache_keys.length} 个公共音频切片，并记录审计日志。`}
      />
      <div className="form-field">
        <label htmlFor="takedown-reason" className="form-label">
          下架原因
        </label>
        <textarea
          id="takedown-reason"
          className="input-control"
          rows={3}
          value={reason}
          onChange={(ev) => setReason(ev.target.value)}
        />
      </div>
    </SideSheet>
  );
}

function RecommendedFeedTableRow(props: {
  readonly item: RecommendedFeedAdminSummary;
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly onOpenDetail: (postId: string) => void;
  readonly onWarmup: (postId: string) => void;
  readonly onPublish: (postId: string) => void;
  readonly onRequestTakedown: (item: RecommendedFeedAdminSummary) => void;
  readonly onDelete: (postId: string) => void;
}): ReactNode {
  const { item } = props;
  return (
    <tr>
      <td>
        <div className="mono-code">{item.is_sample ? "置顶样帖" : `#${item.sort_order}`}</div>
        <div className="mono-code metric-card-sub">{item.post_id}</div>
      </td>
      <td>
        <div>{item.card.title}</div>
        <div className="mono-code metric-card-sub">{item.card.source_domain}</div>
      </td>
      <td className="mono-code">{item.card.detected_source_lang}</td>
      <td className="col-num mono-code">
        {item.post_body_count} / {item.comment_count}
      </td>
      <td>
        {item.audio_warmup.status === "WARMED" ? (
          <StatusBadge
            tone="healthy"
            label={`已预热 ${formatSec(Math.round(item.audio_warmup.total_duration_ms / 1000))}`}
          />
        ) : (
          <StatusBadge tone="neutral" label="未预热" />
        )}
      </td>
      <td>{renderStatusBadge(item.status)}</td>
      <td className="mono-code">{formatEpochTimestamp(item.updated_at_ms)}</td>
      <td>
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn"
            disabled={props.busy}
            onClick={() => props.onOpenDetail(item.post_id)}
          >
            <Eye size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>详情与试听</span>
          </button>
          {props.isOperations ? (
            <button
              type="button"
              className="btn"
              disabled={props.busy}
              onClick={() => props.onWarmup(item.post_id)}
            >
              <Flame size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>预热</span>
            </button>
          ) : null}
          {props.isOperations && item.status !== "PUBLISHED" ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={props.busy}
              onClick={() => props.onPublish(item.post_id)}
            >
              上架
            </button>
          ) : null}
          {props.isOperations && !item.is_sample && item.status !== "ARCHIVED" ? (
            <button
              type="button"
              className="btn btn-danger"
              disabled={props.busy}
              onClick={() => props.onRequestTakedown(item)}
            >
              下架
            </button>
          ) : null}
          {props.isOperations && !item.is_sample && item.status !== "PUBLISHED" ? (
            <button
              type="button"
              className="btn"
              disabled={props.busy}
              onClick={() => props.onDelete(item.post_id)}
            >
              <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>删除</span>
            </button>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

export function RecommendedFeedOpsPanel(props: ViewCommonProps): ReactNode {
  const isOperations = props.roles.includes("OPERATIONS");
  const [statusFilter, setStatusFilter] = useState<"ALL" | RecommendedFeedStatus>("ALL");
  const [data, setData] = useState<RecommendedFeedListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [detail, setDetail] = useState<RecommendedFeedRecordDetail | null>(null);
  const [takedownTarget, setTakedownTarget] = useState<RecommendedFeedAdminSummary | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playingSliceKey, setPlayingSliceKey] = useState<string | null>(null);

  const revokeAudioUrl = useCallback(() => {
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setPlayingSliceKey(null);
  }, []);

  useEffect(() => () => revokeAudioUrl(), [revokeAudioUrl]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setErrorMsg(null);
      const res = await props.client.listRecommendedFeedPosts({
        region: "Global-Region",
        ...(statusFilter !== "ALL" ? { status: statusFilter } : {}),
      });
      setData(res);
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [props.client, statusFilter]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const openDetail = async (postId: string) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      revokeAudioUrl();
      const res = await props.client.getRecommendedFeedPost(postId);
      setDetail(res.item);
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (payload: RecommendedFeedImportRequest) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      const res = await props.client.importRecommendedFeedPost(payload);
      setImportOpen(false);
      setFeedback(`已导入草稿 ${res.item.post_id}。可先预热并试听音频，再上架。`);
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleQuickPublish = async (postId: string) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      await props.client.updateRecommendedFeedPost(postId, { status: "PUBLISHED" });
      setFeedback(`已上架 ${postId}。客户端听读将按时长扣减配额。`);
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMetadata = async (
    postId: string,
    payload: {
      readonly title: string;
      readonly excerpt: string;
      readonly media_kind: RecommendedMediaKind;
      readonly sort_order: number;
      readonly status: RecommendedFeedStatus;
    },
  ) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      const res = await props.client.updateRecommendedFeedPost(postId, payload);
      setDetail(res.item);
      setFeedback(`已保存 ${postId} 的卡片信息。原文快照保持只读。`);
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleWarmup = async (postId: string) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      const res = await props.client.warmupRecommendedFeedPost(postId);
      if (detail?.post_id === postId) {
        setDetail(res.item);
      }
      setFeedback(
        `已完成 ${postId} 的公共音频预热，共 ${res.item.audio_warmup.slice_count} 段，总时长 ${formatSec(Math.round(res.item.audio_warmup.total_duration_ms / 1000))}。`,
      );
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSummarize = async (postId: string) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      const res = await props.client.summarizeRecommendedFeedPost(postId);
      if (detail?.post_id === postId) {
        setDetail(res.item);
      }
      setFeedback(
        `已重新生成 ${postId} 的标题和摘要，使用模型 ${res.item.summary_meta?.model_id ?? "routed"}。`,
      );
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (postId: string) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      await props.client.deleteRecommendedFeedPost(postId);
      if (detail?.post_id === postId) {
        setDetail(null);
        revokeAudioUrl();
      }
      setFeedback(`已删除 ${postId}。`);
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAuditionSlice = async (slice: RecommendedWarmupSlice) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      revokeAudioUrl();
      const blobUrl = await props.client.fetchRecommendedFeedAudioBlobUrl(slice.cache_key);
      setAudioUrl(blobUrl);
      setPlayingSliceKey(slice.cache_key);
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmTakedown = async (postId: string, reason: string) => {
    setBusy(true);
    try {
      setErrorMsg(null);
      const res = await props.client.takedownRecommendedFeedPost(postId, reason);
      setTakedownTarget(null);
      if (detail?.post_id === postId) {
        setDetail(null);
        revokeAudioUrl();
      }
      setFeedback(
        `已下架 ${postId}，清除 ${res.removed_cache_entries} 个公共音频切片，释放 ${formatBytes(res.freed_bytes)}。`,
      );
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const summary = data?.summary;
  const items = data?.items ?? [];

  return (
    <>
      <div className="page-header-row">
        <div>
          <p className="page-subtitle">
            管理 Global-Region
            推荐流公开帖子。导入后先生成并试听公共音频，再上架。置顶样帖不扣配额，其他公开帖按听读时长扣配额。
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          <button type="button" className="btn" disabled={loading} onClick={() => void reload()}>
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>刷新</span>
          </button>
          {isOperations ? (
            <button type="button" className="btn btn-primary" onClick={() => setImportOpen(true)}>
              <PlusCircle size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>导入公开帖子</span>
            </button>
          ) : (
            <ReadOnlyRoleBadge />
          )}
        </div>
      </div>

      <div className="metrics-grid">
        <MetricCard
          title="已上架"
          valueText={String(summary?.published_count ?? 0)}
          subtitle="客户端可见，含置顶样帖"
        />
        <MetricCard
          title="草稿"
          valueText={String(summary?.draft_count ?? 0)}
          subtitle="仅后台可见"
        />
        <MetricCard
          title="已预热音频"
          valueText={String(summary?.warmed_count ?? 0)}
          subtitle="公共缓存全员复用"
        />
        <MetricCard
          title="置顶样帖"
          valueText={summary?.sample_pinned_post_id ?? "sample_bifl_espresso_01"}
          subtitle="固定排首位，不扣配额，不可下架"
        />
      </div>

      {errorMsg ? <AlertBanner tone="p0" title="操作失败" description={errorMsg} /> : null}

      {feedback ? <AlertBanner tone="healthy" title="已完成" description={feedback} /> : null}

      <Tabs
        defaultValue="ALL"
        value={statusFilter}
        onValueChange={(v) => setStatusFilter(v as "ALL" | RecommendedFeedStatus)}
      >
        <TabsList ariaLabel="推荐帖状态筛选">
          <TabsTrigger value="ALL">全部</TabsTrigger>
          <TabsTrigger value="PUBLISHED">已上架</TabsTrigger>
          <TabsTrigger value="DRAFT">草稿</TabsTrigger>
          <TabsTrigger value="ARCHIVED">已下架</TabsTrigger>
        </TabsList>
      </Tabs>

      {items.length === 0 ? (
        <EmptyStateBox
          icon={<Volume2 size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={loading ? "正在加载列表..." : "当前没有帖子"}
          description="请确认 BFF 服务已运行，或点击右上角导入公开帖子。"
        />
      ) : (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>排序与编号</th>
                <th>标题与来源</th>
                <th>语言</th>
                <th className="col-num">正文与评论数</th>
                <th>音频预热</th>
                <th>状态</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <RecommendedFeedTableRow
                  key={item.post_id}
                  item={item}
                  isOperations={isOperations}
                  busy={busy}
                  onOpenDetail={(postId) => void openDetail(postId)}
                  onWarmup={(postId) => void handleWarmup(postId)}
                  onPublish={(postId) => void handleQuickPublish(postId)}
                  onRequestTakedown={(target) => setTakedownTarget(target)}
                  onDelete={(postId) => void handleDelete(postId)}
                />
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      )}

      <ImportFeedSideSheet
        open={importOpen}
        regionCode={props.regionCode}
        busy={busy}
        onClose={() => setImportOpen(false)}
        onSubmit={handleImport}
      />

      <DetailAndAuditionSideSheet
        detail={detail}
        regionCode={props.regionCode}
        isOperations={isOperations}
        busy={busy}
        audioUrl={audioUrl}
        playingSliceKey={playingSliceKey}
        onClose={() => {
          setDetail(null);
          revokeAudioUrl();
        }}
        onSaveMetadata={handleSaveMetadata}
        onWarmup={handleWarmup}
        onSummarize={handleSummarize}
        onAuditionSlice={handleAuditionSlice}
      />

      <TakedownSideSheet
        target={takedownTarget}
        regionCode={props.regionCode}
        busy={busy}
        onClose={() => setTakedownTarget(null)}
        onConfirm={handleConfirmTakedown}
      />
    </>
  );
}
