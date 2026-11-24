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
  return err instanceof Error ? err.message : "推荐流操作请求失败";
}

function renderStatusBadge(status: RecommendedFeedStatus): ReactNode {
  if (status === "PUBLISHED") {
    return <StatusBadge tone="healthy" label="已上架生效" />;
  }
  if (status === "DRAFT") {
    return <StatusBadge tone="pending" label="草稿待审" />;
  }
  return <StatusBadge tone="neutral" label="已下架归档" />;
}

function buildImportPayload(params: {
  readonly importMode: "url" | "structured";
  readonly sourceUrl: string;
  readonly title: string;
  readonly excerpt: string;
  readonly mediaKind: RecommendedMediaKind;
  readonly lang: string;
  readonly autoSummarize: boolean;
  readonly summaryLang: string;
  readonly sortOrder: number;
  readonly bodyAuthor: string;
  readonly bodyText: string;
  readonly commentAuthor: string;
  readonly commentText: string;
}): RecommendedFeedImportRequest {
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
      media_kind: params.mediaKind,
      detected_source_lang: params.lang,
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
    media_kind: params.mediaKind,
    detected_source_lang: params.lang,
    auto_summarize: params.autoSummarize,
    ...summaryLangPatch,
    sort_order: params.sortOrder,
    units,
  };
}

function formatSummaryMetaDescription(detail: RecommendedFeedRecordDetail): string {
  const meta = detail.summary_meta;
  if (meta?.source === "llm") {
    return `已由统一模型路由器生成 · ${meta.provider_id ?? "router"} / ${meta.model_id ?? "default"}`;
  }
  if (meta?.source === "fallback_excerpt") {
    return `当前为兜底截断摘要（路由原因: ${meta.route_reason ?? "无可用模型"}）`;
  }
  return "当前为手工录入或默认摘要";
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
  const [mediaKind, setMediaKind] = useState<RecommendedMediaKind>("NONE");
  const [lang, setLang] = useState("en-US");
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
      title="导入公开帖子到推荐流草稿"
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
            <span>{props.busy ? "导入中..." : "导入为草稿 (DRAFT)"}</span>
          </button>
        </>
      }
    >
      <AlertBanner
        tone="neutral"
        title="公开内容红线与原文只读约束"
        description="初期统一写入 Global-Region 推荐池，导入后默认处于草稿状态。系统自动拦截平台虚荣指标文案，原帖与评论入库后锁定只读并写入 SHA-256 指纹。"
      />

      <Tabs
        defaultValue="url"
        value={importMode}
        onValueChange={(v) => setImportMode(v as "url" | "structured")}
      >
        <TabsList ariaLabel="导入方式切换">
          <TabsTrigger value="url">公开链接自动抓取</TabsTrigger>
          <TabsTrigger value="structured">结构化原文粘贴导入</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="form-field">
        <label htmlFor="feed-import-url" className="form-label">
          公开原帖链接 (http/https)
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
          卡片展示标题 {importMode === "url" ? "（可选，留空自动提取）" : "（必填）"}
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
          卡片摘要（可选，留空按正文前段自动生成）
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
            源语言代码
          </label>
          <select
            id="feed-import-lang"
            className="select-control mono-code"
            value={lang}
            onChange={(ev) => setLang(ev.target.value)}
          >
            <option value="en-US">en-US</option>
            <option value="zh-CN">zh-CN</option>
            <option value="ja-JP">ja-JP</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="feed-import-media" className="form-label">
            卡片媒体标记
          </label>
          <select
            id="feed-import-media"
            className="select-control mono-code"
            value={mediaKind}
            onChange={(ev) => setMediaKind(ev.target.value as RecommendedMediaKind)}
          >
            <option value="NONE">NONE</option>
            <option value="IMAGE">IMAGE</option>
            <option value="VIDEO">VIDEO</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="feed-import-order" className="form-label">
            内部排序权重（数值越小越靠前）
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
            摘要生成语种
          </label>
          <select
            id="feed-import-summary-lang"
            className="select-control mono-code"
            value={summaryLang}
            onChange={(ev) => setSummaryLang(ev.target.value)}
          >
            <option value="AUTO">自动跟随原帖语种</option>
            <option value="zh-CN">统一生成中文 (zh-CN)</option>
            <option value="en-US">统一生成英文 (en-US)</option>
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
        <span>导入后通过统一大模型路由器自动提炼卡片标题与摘要（正文保持只读）</span>
      </label>

      {importMode === "structured" ? (
        <>
          <div className="form-field">
            <label htmlFor="feed-body-author" className="form-label">
              原帖作者标识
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
              原帖正文（入库后只读锁定）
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
              精选评论作者标识（可选）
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
              精选评论正文（可选，入库后只读锁定）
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
      title={`推荐帖详情与公共音频试听 · ${detail.post_id}`}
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
              <span>保存卡片元数据与状态</span>
            </button>
          ) : null}
        </>
      }
    >
      <div className="surface-card">
        <div className="page-header-row" style={{ marginBottom: "8px" }}>
          <span className="metric-card-title">公共缓存音频预热与试听</span>
          {props.isOperations ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={props.busy}
              onClick={() => void props.onWarmup(detail.post_id)}
            >
              <Flame size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {detail.audio_warmup.status === "WARMED" ? "重新校验/预热" : "一键预热 PUBLIC 缓存"}
              </span>
            </button>
          ) : null}
        </div>
        <div className="metric-card-sub">
          预热状态: {detail.audio_warmup.status === "WARMED" ? "已就绪" : "未预热"} · 切片数:{" "}
          {detail.audio_warmup.slice_count} · 总时长:{" "}
          {formatSec(Math.round(detail.audio_warmup.total_duration_ms / 1000))}
        </div>
        {props.audioUrl ? (
          <div style={{ marginTop: "10px" }}>
            <div className="metric-card-sub" style={{ marginBottom: "4px" }}>
              当前试听缓存切片: <span className="mono-code">{props.playingSliceKey}</span>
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
          <span className="metric-card-title">卡片标题与摘要（统一大模型路由）</span>
          {props.isOperations ? (
            <button
              type="button"
              className="btn"
              disabled={props.busy}
              onClick={() => void props.onSummarize(detail.post_id)}
            >
              <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>大模型重新生成摘要</span>
            </button>
          ) : null}
        </div>
        <div className="metric-card-sub">{formatSummaryMetaDescription(detail)}</div>
      </div>

      <div className="form-field">
        <label htmlFor="detail-title" className="form-label">
          卡片展示标题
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
          卡片摘要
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
            发布状态
          </label>
          <select
            id="detail-status"
            className="select-control mono-code"
            disabled={!props.isOperations || detail.is_sample}
            value={status}
            onChange={(ev) => setStatus(ev.target.value as RecommendedFeedStatus)}
          >
            <option value="DRAFT">DRAFT（草稿）</option>
            <option value="PUBLISHED">PUBLISHED（已上架）</option>
            <option value="ARCHIVED">ARCHIVED（已下架）</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="detail-media" className="form-label">
            媒体标记
          </label>
          <select
            id="detail-media"
            className="select-control mono-code"
            disabled={!props.isOperations}
            value={mediaKind}
            onChange={(ev) => setMediaKind(ev.target.value as RecommendedMediaKind)}
          >
            <option value="NONE">NONE</option>
            <option value="IMAGE">IMAGE</option>
            <option value="VIDEO">VIDEO</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="detail-sort" className="form-label">
            内部排序权重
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
          <span className="metric-card-title">只读原文与评论快照（禁止篡改，端侧核验指纹）</span>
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
              <CopyableHash value={unit.text_sha256} ariaDescription="单元原文 SHA-256 指纹" />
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
  const [reason, setReason] = useState("版权或内容合规风控紧急下架");
  const target = props.target;
  if (!target) {
    return null;
  }
  return (
    <SideSheet
      open={Boolean(target)}
      title={`一键紧急下架 · ${target.post_id}`}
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
            <span>确认下架并清理 PUBLIC 缓存</span>
          </button>
        </>
      }
    >
      <AlertBanner
        tone="p0"
        title="高危紧急下架确认"
        description={`执行后将立即把《${target.card.title}》从 Global-Region 推荐流移出，并物理清除关联的 ${target.audio_warmup.cache_keys.length} 个公共音频缓存切片，同步写入脱敏审计日志。`}
      />
      <div className="form-field">
        <label htmlFor="takedown-reason" className="form-label">
          下架原因说明（必填）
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
            label={`已预热 · ${formatSec(Math.round(item.audio_warmup.total_duration_ms / 1000))}`}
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
            <span>快照与试听</span>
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
              紧急下架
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
      setFeedback(`公开帖子 ${res.item.post_id} 已导入为草稿，请预热音频试听后再上架。`);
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
      setFeedback(`帖子 ${postId} 已上架至 Global-Region 推荐流，普通听读将按规则扣减用户配额。`);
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
      setFeedback(`帖子 ${postId} 元数据与发布状态已保存（原文快照保持只读锁定）。`);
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
        `帖子 ${postId} 公共音频缓存预热完成（共 ${res.item.audio_warmup.slice_count} 段，总时长 ${formatSec(Math.round(res.item.audio_warmup.total_duration_ms / 1000))}）。`,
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
        `帖子 ${postId} 已通过统一模型路由器生成新标题与摘要（模型: ${res.item.summary_meta?.model_id ?? "routed"}）。`,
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
      setFeedback(`草稿/归档帖子 ${postId} 已删除。`);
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
        `帖子 ${postId} 已紧急下架，清理 ${res.removed_cache_entries} 个公共音频缓存切片（释放 ${formatBytes(res.freed_bytes)}）。`,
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
            维护 Global-Region 公开推荐池：人工精选导入 → 公共音频缓存预热试听 → 上架发布 /
            一键紧急下架。预置样帖强制置顶不扣配额，其余公开帖按正常听读扣减用户配额。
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
          title="已上架推荐帖"
          valueText={String(summary?.published_count ?? 0)}
          subtitle="当前对客户端生效（含置顶样帖）"
        />
        <MetricCard
          title="待审核草稿"
          valueText={String(summary?.draft_count ?? 0)}
          subtitle="仅运营后台可见，客户端不可见"
        />
        <MetricCard
          title="已预热公共音频"
          valueText={String(summary?.warmed_count ?? 0)}
          subtitle="PUBLIC 域全员复用，降低合成成本"
        />
        <MetricCard
          title="置顶预置样帖"
          valueText={summary?.sample_pinned_post_id ?? "sample_bifl_espresso_01"}
          subtitle="强制首位且不扣配额，禁止下架"
        />
      </div>

      {errorMsg ? <AlertBanner tone="p0" title="推荐流操作失败" description={errorMsg} /> : null}

      {feedback ? <AlertBanner tone="healthy" title="操作已生效" description={feedback} /> : null}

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
          title={loading ? "正在加载推荐流列表..." : "当前筛选状态下暂无推荐帖"}
          description="请确认区域 BFF 服务已运行，或点击右上角“导入公开帖子”新增精选草稿。"
        />
      ) : (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>排序 / 标识</th>
                <th>标题与公开来源域</th>
                <th>语种</th>
                <th className="col-num">正文/评论单元</th>
                <th>PUBLIC 音频预热</th>
                <th>发布状态</th>
                <th>最近更新</th>
                <th>运营操作</th>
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
