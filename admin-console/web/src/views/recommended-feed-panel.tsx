import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Flame,
  Image as ImageIcon,
  Link2,
  Lock,
  Play,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Video,
  Volume2,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertBanner,
  CopyableHash,
  EmptyStateBox,
  ReadOnlyRoleBadge,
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
  RegionCode,
} from "../protocols/types";
import type { ViewCommonProps } from "./ops-views";

export interface RecommendedFeedOpsPanelProps extends ViewCommonProps {
  readonly staticSamplesCount?: number;
  readonly staticSamplesSection?: ReactNode;
}

interface FeedCardActionHandlers {
  readonly onOpenDetail: (postId: string) => void;
  readonly onWarmup: (postId: string) => void;
  readonly onPublish: (postId: string) => void;
  readonly onRequestTakedown: (item: RecommendedFeedAdminSummary) => void;
  readonly onDelete: (postId: string) => void;
}

interface ImportFormState {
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
}

type PipelineStage = "unwarmed" | "ready" | "live";

const INITIAL_IMPORT_STATE: ImportFormState = {
  importMode: "url",
  sourceUrl: "",
  title: "",
  excerpt: "",
  mediaKind: "AUTO",
  lang: "AUTO",
  autoSummarize: true,
  summaryLang: "AUTO",
  sortOrder: 100,
  bodyAuthor: "author_op",
  bodyText: "",
  commentAuthor: "author_reply_1",
  commentText: "",
};

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "请求失败";
}

function hasNonWhitespaceText(value: string): boolean {
  return value.replace(/(?:\s|\u200B|\u200C|\u200D|\uFEFF)+/g, "").length > 0;
}

const LANGUAGE_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  "zh-cn": "普通话",
  "zh-tw": "繁体中文",
  "yue-hk": "粤语",
  yue: "粤语",
  "en-us": "英语",
  "en-gb": "英语",
  "ja-jp": "日语",
  "ko-kr": "韩语",
  "ms-my": "马来语",
  "id-id": "印尼语",
  "ar-sa": "阿拉伯语",
  "th-th": "泰语",
  "vi-vn": "越南语",
  "fr-fr": "法语",
  "de-de": "德语",
  "es-es": "西班牙语",
  "pt-br": "葡萄牙语",
  "it-it": "意大利语",
  "ru-ru": "俄语",
  "uk-ua": "乌克兰语",
  "tr-tr": "土耳其语",
  "pl-pl": "波兰语",
  "hi-in": "印地语",
  "fa-ir": "波斯语",
  und: "未识别",
};

function formatLanguageDisplayLabel(langCode: string | undefined): string {
  const code = (langCode ?? "").trim();
  if (!code) return "未识别";
  const label = LANGUAGE_DISPLAY_LABELS[code.toLowerCase()];
  return label ? `${code} · ${label}` : code;
}

function formatMediaKindLabel(kind: RecommendedMediaKind): string {
  if (kind === "IMAGE") return "图文";
  if (kind === "VIDEO") return "含视频";
  return "纯文本";
}

function renderMediaChip(kind: RecommendedMediaKind): ReactNode {
  return (
    <span className="feed-chip">
      {kind === "VIDEO" ? (
        <Video size={11} strokeWidth={1.75} aria-hidden="true" />
      ) : kind === "IMAGE" ? (
        <ImageIcon size={11} strokeWidth={1.75} aria-hidden="true" />
      ) : null}
      <span>{formatMediaKindLabel(kind)}</span>
    </span>
  );
}

function buildImportPayload(
  params: ImportFormState,
  regionCode: RegionCode,
): RecommendedFeedImportRequest {
  const langPatch = params.lang !== "AUTO" ? { detected_source_lang: params.lang } : {};
  const mediaPatch = params.mediaKind !== "AUTO" ? { media_kind: params.mediaKind } : {};
  const summaryLangPatch =
    params.summaryLang !== "AUTO" ? { summary_lang: params.summaryLang } : {};
  const excerptPatch = params.excerpt.trim() ? { excerpt: params.excerpt.trim() } : {};
  if (params.importMode === "url") {
    return {
      mode: "url",
      region: regionCode,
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
    region: regionCode,
    title: params.title.trim(),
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

function QuickImportStructuredFields(props: {
  readonly form: ImportFormState;
  readonly onPatch: (patch: Partial<ImportFormState>) => void;
}): ReactNode {
  return (
    <div className="dual-col-grid">
      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div className="form-field">
          <label htmlFor="feed-body-author" className="form-label">
            作者
          </label>
          <input
            id="feed-body-author"
            className="input-control mono-code"
            value={props.form.bodyAuthor}
            onChange={(ev) => props.onPatch({ bodyAuthor: ev.target.value })}
          />
        </div>
        <div className="form-field">
          <label htmlFor="feed-body-text" className="form-label">
            原帖正文，入库后不可修改
          </label>
          <textarea
            id="feed-body-text"
            className="input-control textarea-tall"
            rows={5}
            value={props.form.bodyText}
            onChange={(ev) => props.onPatch({ bodyText: ev.target.value })}
          />
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div className="form-field">
          <label htmlFor="feed-comment-author" className="form-label">
            评论作者，选填
          </label>
          <input
            id="feed-comment-author"
            className="input-control mono-code"
            value={props.form.commentAuthor}
            onChange={(ev) => props.onPatch({ commentAuthor: ev.target.value })}
          />
        </div>
        <div className="form-field">
          <label htmlFor="feed-comment-text" className="form-label">
            评论正文，选填，入库后不可修改
          </label>
          <textarea
            id="feed-comment-text"
            className="input-control textarea-tall"
            rows={5}
            value={props.form.commentText}
            onChange={(ev) => props.onPatch({ commentText: ev.target.value })}
          />
        </div>
      </div>
    </div>
  );
}

function QuickImportAdvancedFields(props: {
  readonly form: ImportFormState;
  readonly regionCode: RegionCode;
  readonly onPatch: (patch: Partial<ImportFormState>) => void;
}): ReactNode {
  const { form } = props;
  return (
    <div className="feed-quick-import-advanced">
      <div className="form-field">
        <label htmlFor="feed-import-title" className="form-label">
          {form.importMode === "url" ? "标题，留空自动生成" : "标题"}
        </label>
        <input
          id="feed-import-title"
          className="input-control"
          value={form.title}
          onChange={(ev) => props.onPatch({ title: ev.target.value })}
        />
      </div>

      <div className="form-field">
        <label htmlFor="feed-import-excerpt" className="form-label">
          <span>摘要，留空自动生成</span>
          <span className="field-hint">{form.excerpt.length} 字</span>
        </label>
        <textarea
          id="feed-import-excerpt"
          className="input-control textarea-tall"
          rows={5}
          placeholder="可手动填写客户端卡片展示摘要；留空时导入后由后端模型自动提炼。"
          value={form.excerpt}
          onChange={(ev) => props.onPatch({ excerpt: ev.target.value })}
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
            value={form.lang}
            onChange={(ev) => props.onPatch({ lang: ev.target.value })}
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
            className="select-control"
            value={form.mediaKind}
            onChange={(ev) =>
              props.onPatch({ mediaKind: ev.target.value as "AUTO" | RecommendedMediaKind })
            }
          >
            <option value="AUTO">自动识别</option>
            <option value="NONE">纯文本</option>
            <option value="IMAGE">图文</option>
            <option value="VIDEO">含视频</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="feed-import-summary-lang" className="form-label">
            摘要语言
          </label>
          <select
            id="feed-import-summary-lang"
            className="select-control mono-code"
            value={form.summaryLang}
            onChange={(ev) => props.onPatch({ summaryLang: ev.target.value })}
          >
            <option value="AUTO">跟随原文</option>
            <option value="zh-CN">中文 zh-CN</option>
            <option value="en-US">英文 en-US</option>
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
            value={form.sortOrder}
            onChange={(ev) => props.onPatch({ sortOrder: Number(ev.target.value) || 100 })}
          />
        </div>
      </div>

      {form.importMode === "structured" ? (
        <QuickImportStructuredFields form={form} onPatch={props.onPatch} />
      ) : null}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap",
        }}
      >
        <label
          style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "13px" }}
        >
          <input
            type="checkbox"
            checked={form.autoSummarize}
            onChange={(ev) => props.onPatch({ autoSummarize: ev.target.checked })}
          />
          <span>导入后用模型生成标题和摘要，原文保持只读</span>
        </label>
        <span className="field-hint">
          新帖子进入 {props.regionCode} 草稿列，系统自动拦截违规互动计数并写入 SHA-256 校验值。
        </span>
      </div>
    </div>
  );
}

function QuickImportUrlBar(props: {
  readonly sourceUrl: string;
  readonly canSubmit: boolean;
  readonly busy: boolean;
  readonly onChangeUrl: (nextUrl: string) => void;
  readonly onSubmit: () => void;
}): ReactNode {
  return (
    <div className="feed-quick-import-bar">
      <Link2
        size={16}
        strokeWidth={1.75}
        aria-hidden="true"
        style={{ color: "var(--text-muted)", flexShrink: 0 }}
      />
      <input
        id="feed-import-url"
        aria-label="公开链接"
        className="input-control mono-code"
        style={{ flex: 1, minWidth: "260px" }}
        placeholder="粘贴公开原帖链接（X、Hacker News、博客文章等），回车或点击导入草稿..."
        value={props.sourceUrl}
        onChange={(ev) => props.onChangeUrl(ev.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === "Enter" && props.canSubmit && !props.busy) {
            ev.preventDefault();
            props.onSubmit();
          }
        }}
      />
      <button
        type="button"
        className="btn btn-primary"
        disabled={!props.canSubmit || props.busy}
        onClick={props.onSubmit}
      >
        <PlusCircle size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{props.busy ? "导入中..." : "导入草稿"}</span>
      </button>
    </div>
  );
}

function QuickImportStrip(props: {
  readonly regionCode: RegionCode;
  readonly busy: boolean;
  readonly onSubmit: (payload: RecommendedFeedImportRequest) => Promise<boolean>;
}): ReactNode {
  const [form, setForm] = useState<ImportFormState>(INITIAL_IMPORT_STATE);
  const [expanded, setExpanded] = useState(false);

  const patchForm = useCallback((patch: Partial<ImportFormState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
  }, []);

  const isUrlMode = form.importMode === "url";
  const canSubmit = isUrlMode
    ? form.sourceUrl.trim().length >= 8
    : form.title.trim().length >= 1 && form.bodyText.trim().length >= 4;

  const handleSubmit = async () => {
    if (!canSubmit || props.busy) return;
    const ok = await props.onSubmit(buildImportPayload(form, props.regionCode));
    if (ok) {
      setForm(INITIAL_IMPORT_STATE);
      setExpanded(false);
    }
  };

  return (
    <section className="feed-quick-import" aria-label="快捷导入公开帖子">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          flexWrap: "wrap",
        }}
      >
        <Tabs
          defaultValue="url"
          value={form.importMode}
          onValueChange={(v) => {
            const nextMode = v as "url" | "structured";
            patchForm({ importMode: nextMode });
            if (nextMode === "structured") {
              setExpanded(true);
            }
          }}
        >
          <TabsList ariaLabel="导入方式切换">
            <TabsTrigger value="url">公开链接抓取</TabsTrigger>
            <TabsTrigger value="structured">原文粘贴导入</TabsTrigger>
          </TabsList>
        </Tabs>

        {isUrlMode ? (
          <button type="button" className="btn" onClick={() => setExpanded((v) => !v)}>
            {expanded ? (
              <ChevronUp size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{expanded ? "收起摘要与参数" : "填写摘要或高级参数"}</span>
          </button>
        ) : null}
      </div>

      {isUrlMode ? (
        <QuickImportUrlBar
          sourceUrl={form.sourceUrl}
          canSubmit={canSubmit}
          busy={props.busy}
          onChangeUrl={(nextUrl) => patchForm({ sourceUrl: nextUrl })}
          onSubmit={() => void handleSubmit()}
        />
      ) : null}

      {expanded || !isUrlMode ? (
        <QuickImportAdvancedFields form={form} regionCode={props.regionCode} onPatch={patchForm} />
      ) : null}

      {!isUrlMode ? (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSubmit || props.busy}
            onClick={() => void handleSubmit()}
          >
            <PlusCircle size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{props.busy ? "导入中..." : "导入草稿"}</span>
          </button>
        </div>
      ) : null}
    </section>
  );
}

function PipelineCardPrimaryAction(props: {
  readonly item: RecommendedFeedAdminSummary;
  readonly stage: PipelineStage;
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly actions: FeedCardActionHandlers;
}): ReactNode {
  const { item, stage, isOperations, busy, actions } = props;
  if (!isOperations) {
    return item.is_sample ? <span className="metric-card-sub">固定置顶</span> : null;
  }
  if (stage === "unwarmed") {
    return (
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={() => actions.onWarmup(item.post_id)}
      >
        <Flame size={13} strokeWidth={1.75} aria-hidden="true" />
        <span>生成音频</span>
      </button>
    );
  }
  if (stage === "ready") {
    return (
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={() => actions.onPublish(item.post_id)}
      >
        <CheckCircle2 size={13} strokeWidth={1.75} aria-hidden="true" />
        <span>上架帖子</span>
      </button>
    );
  }
  if (item.is_sample) {
    return <span className="metric-card-sub">固定置顶</span>;
  }
  return (
    <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
      {item.audio_warmup.status !== "WARMED" ? (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => actions.onWarmup(item.post_id)}
        >
          <Flame size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>预热音频</span>
        </button>
      ) : null}
      <button
        type="button"
        className="btn btn-danger"
        disabled={busy}
        onClick={() => actions.onRequestTakedown(item)}
      >
        <ShieldAlert size={13} strokeWidth={1.75} aria-hidden="true" />
        <span>下架帖子</span>
      </button>
    </div>
  );
}

function PipelineCard(props: {
  readonly item: RecommendedFeedAdminSummary;
  readonly stage: PipelineStage;
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly actions: FeedCardActionHandlers;
}): ReactNode {
  const { item, stage, actions } = props;
  const canDelete = props.isOperations && !item.is_sample && item.status !== "PUBLISHED";
  return (
    <article className="feed-pipeline-card">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
        }}
      >
        <span className="mono-code metric-card-sub">
          {item.is_sample ? "置顶样帖" : `#${item.sort_order}`} · {item.card.source_domain}
        </span>
        {renderMediaChip(item.card.media_kind)}
      </div>

      <div className="feed-pipeline-card-title">{item.card.title}</div>

      <div className="feed-pipeline-card-excerpt">{item.card.excerpt || "尚未生成摘要"}</div>

      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
        <span className="feed-chip mono-code">{item.card.detected_source_lang}</span>
        <span className="feed-chip">
          正文 {item.post_body_count} / 评论 {item.comment_count}
        </span>
        {item.audio_warmup.status === "WARMED" ? (
          <span className="feed-chip feed-chip--healthy">
            音频 {formatSec(Math.round(item.audio_warmup.total_duration_ms / 1000))}
          </span>
        ) : (
          <span className="feed-chip">未预热</span>
        )}
      </div>

      <div className="mono-code metric-card-sub">
        {item.post_id} · {formatEpochTimestamp(item.updated_at_ms)}
      </div>

      <div className="feed-card-actions">
        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <button
            type="button"
            className="btn"
            disabled={props.busy}
            onClick={() => actions.onOpenDetail(item.post_id)}
          >
            <Eye size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{stage === "unwarmed" ? "查看与编辑" : "查看与试听"}</span>
          </button>
          {canDelete ? (
            <button
              type="button"
              className="icon-btn"
              aria-label={`删除草稿 ${item.post_id}`}
              disabled={props.busy}
              onClick={() => actions.onDelete(item.post_id)}
            >
              <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <PipelineCardPrimaryAction
          item={item}
          stage={stage}
          isOperations={props.isOperations}
          busy={props.busy}
          actions={actions}
        />
      </div>
    </article>
  );
}

function PipelineColumn(props: {
  readonly title: string;
  readonly emptyHint: string;
  readonly stage: PipelineStage;
  readonly accentCount?: boolean;
  readonly gridCards?: boolean;
  readonly items: readonly RecommendedFeedAdminSummary[];
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly actions: FeedCardActionHandlers;
}): ReactNode {
  return (
    <section className="feed-pipeline-col" aria-label={props.title}>
      <div className="feed-pipeline-head">
        <span className="section-title">{props.title}</span>
        <span
          className={
            props.accentCount ? "feed-chip feed-chip--accent mono-code" : "feed-chip mono-code"
          }
        >
          {props.items.length}
        </span>
      </div>
      {props.items.length === 0 ? (
        <div className="metric-card-sub" style={{ padding: "14px 4px" }}>
          {props.emptyHint}
        </div>
      ) : (
        <div className={props.gridCards ? "feed-pipeline-cards--grid" : "feed-pipeline-cards"}>
          {props.items.map((item) => (
            <PipelineCard
              key={item.post_id}
              item={item}
              stage={props.stage}
              isOperations={props.isOperations}
              busy={props.busy}
              actions={props.actions}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ArchivedPostsSection(props: {
  readonly items: readonly RecommendedFeedAdminSummary[];
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly onOpenDetail: (postId: string) => void;
  readonly onPublish: (postId: string) => void;
  readonly onDelete: (postId: string) => void;
}): ReactNode {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <h2 className="section-title">已下架帖子 ({props.items.length})</h2>
      {props.items.length === 0 ? (
        <div className="metric-card-sub">当前没有已下架帖子。</div>
      ) : (
        props.items.map((item) => (
          <div key={item.post_id} className="feed-archived-row">
            <div>
              <div style={{ fontWeight: 600 }}>{item.card.title}</div>
              <div className="mono-code metric-card-sub">
                {item.post_id} · {item.card.source_domain} · {item.card.detected_source_lang}
                {item.takedown_reason ? ` · 原因 ${item.takedown_reason}` : ""}
              </div>
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
              <StatusBadge tone="neutral" label="已下架" />
              <button
                type="button"
                className="btn"
                disabled={props.busy}
                onClick={() => props.onOpenDetail(item.post_id)}
              >
                <Eye size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>查看详情</span>
              </button>
              {props.isOperations ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={props.busy}
                    onClick={() => props.onPublish(item.post_id)}
                  >
                    重新上架
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={props.busy}
                    onClick={() => props.onDelete(item.post_id)}
                  >
                    <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>删除帖子</span>
                  </button>
                </>
              ) : null}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

const DEFAULT_WARMUP_MAX_CHARS = 200;
const MIN_WARMUP_MAX_CHARS = 20;
const MAX_WARMUP_MAX_CHARS = 2000;

function clampWarmupMaxChars(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_WARMUP_MAX_CHARS;
  return Math.min(MAX_WARMUP_MAX_CHARS, Math.max(MIN_WARMUP_MAX_CHARS, Math.round(raw)));
}

function DetailAudioSection(props: {
  readonly detail: RecommendedFeedRecordDetail;
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly warmupMaxChars: number;
  readonly onChangeWarmupMaxChars: (nextMaxChars: number) => void;
  readonly audioUrl: string | null;
  readonly playingSliceKey: string | null;
  readonly onWarmup: (postId: string, maxChars: number) => Promise<void>;
  readonly onAuditionSlice: (slice: RecommendedWarmupSlice) => Promise<void>;
}): ReactNode {
  const { detail } = props;
  const charMetaText =
    detail.audio_warmup.char_count !== undefined
      ? `，正文 ${detail.audio_warmup.char_count} 字${detail.audio_warmup.truncated ? "（已截断）" : "（完整正文）"}${detail.audio_warmup.max_chars !== undefined ? ` / 上限 ${detail.audio_warmup.max_chars} 字` : ""}`
      : "";
  return (
    <div className="surface-card">
      <div
        className="page-header-row"
        style={{ marginBottom: "8px", gap: "8px", flexWrap: "wrap" }}
      >
        <span className="metric-card-title">公共音频预热</span>
        {props.isOperations ? (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <label
              htmlFor="detail-warmup-max-chars"
              className="metric-card-sub"
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              <span>正文上限</span>
              <input
                id="detail-warmup-max-chars"
                type="number"
                min={MIN_WARMUP_MAX_CHARS}
                max={MAX_WARMUP_MAX_CHARS}
                step={10}
                className="input-control mono-code"
                style={{ width: "84px", padding: "4px 8px" }}
                value={props.warmupMaxChars}
                onChange={(ev) =>
                  props.onChangeWarmupMaxChars(clampWarmupMaxChars(Number(ev.target.value)))
                }
              />
              <span>字</span>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={props.busy}
              onClick={() => void props.onWarmup(detail.post_id, props.warmupMaxChars)}
            >
              <Flame size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {detail.audio_warmup.status === "WARMED" ? "重新生成音频" : "生成公共音频"}
              </span>
            </button>
          </div>
        ) : null}
      </div>
      <div className="metric-card-sub">
        状态 {detail.audio_warmup.status === "WARMED" ? "已预热" : "未预热"}，共{" "}
        {detail.audio_warmup.slice_count} 段{charMetaText}，总时长{" "}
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
                {slice.unit_kind} · {slice.voice_slot}
                {slice.detected_lang ? ` · ${formatLanguageDisplayLabel(slice.detected_lang)}` : ""}
                {slice.char_count !== undefined ? ` · ${slice.char_count} 字` : ""}
                {slice.provider_used ? ` · ${slice.provider_used}` : ""} ·{" "}
                {formatSec(Math.max(1, Math.round(slice.duration_ms / 1000)))}
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => void props.onAuditionSlice(slice)}
              >
                <Play size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>试听音频</span>
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function DetailAndAuditionSideSheet(props: {
  readonly detail: RecommendedFeedRecordDetail | null;
  readonly regionCode: ViewCommonProps["regionCode"];
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly warmupMaxChars: number;
  readonly onChangeWarmupMaxChars: (nextMaxChars: number) => void;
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
  readonly onWarmup: (postId: string, maxChars?: number) => Promise<void>;
  readonly onSummarize: (postId: string) => Promise<void>;
  readonly onAuditionSlice: (slice: RecommendedWarmupSlice) => Promise<void>;
}): ReactNode {
  const detail = props.detail;
  const lastPostIdRef = useRef<string | null>(null);
  const [title, setTitle] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [mediaKind, setMediaKind] = useState<RecommendedMediaKind>("NONE");
  const [sortOrder, setSortOrder] = useState(100);
  const [status, setStatus] = useState<RecommendedFeedStatus>("DRAFT");

  useEffect(() => {
    if (!detail) {
      lastPostIdRef.current = null;
      return;
    }
    const isNewPost = lastPostIdRef.current !== detail.post_id;
    lastPostIdRef.current = detail.post_id;
    setTitle((prev) => {
      if (isNewPost || !hasNonWhitespaceText(prev) || prev.trim() === detail.card.title) {
        return detail.card.title;
      }
      return prev;
    });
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
            关闭详情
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
              <span>保存推荐帖修改</span>
            </button>
          ) : null}
        </>
      }
    >
      <DetailAudioSection
        detail={detail}
        isOperations={props.isOperations}
        busy={props.busy}
        warmupMaxChars={props.warmupMaxChars}
        onChangeWarmupMaxChars={props.onChangeWarmupMaxChars}
        audioUrl={props.audioUrl}
        playingSliceKey={props.playingSliceKey}
        onWarmup={props.onWarmup}
        onAuditionSlice={props.onAuditionSlice}
      />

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
          <span>摘要</span>
          <span className="field-hint">{excerpt.length} 字</span>
        </label>
        <textarea
          id="detail-excerpt"
          className="input-control textarea-tall"
          rows={5}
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
            className="select-control"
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
            className="select-control"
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
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap",
            marginBottom: "8px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
            <span className="metric-card-title">只读原文快照</span>
          </div>
          <span className="feed-chip feed-chip--accent mono-code">
            第一语种 {formatLanguageDisplayLabel(detail.card.detected_source_lang)}
          </span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {detail.canonical.units.map((unit) => {
            const unitLang =
              detail.unit_languages?.[unit.unit_id] ?? detail.card.detected_source_lang;
            return (
              <div
                key={unit.unit_id}
                style={{
                  padding: "8px",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "6px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    flexWrap: "wrap",
                    marginBottom: "4px",
                  }}
                >
                  <div className="mono-code" style={{ fontSize: "12px", opacity: 0.8 }}>
                    {unit.unit_kind} · {unit.author_id} · {unit.unit_id}
                  </div>
                  <span
                    className={
                      unit.unit_kind === "POST_BODY"
                        ? "feed-chip feed-chip--accent mono-code"
                        : "feed-chip mono-code"
                    }
                  >
                    {unit.unit_kind === "POST_BODY" ? "第一语种 · " : "语种 · "}
                    {formatLanguageDisplayLabel(unitLang)}
                  </span>
                </div>
                <div style={{ fontSize: "13px", lineHeight: 1.5, marginBottom: "6px" }}>
                  {unit.clean_text}
                </div>
                <CopyableHash value={unit.text_sha256} ariaDescription="原文 SHA-256 校验值" />
              </div>
            );
          })}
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
            取消操作
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={props.busy || reason.trim().length < 2}
            onClick={() => void props.onConfirm(target.post_id, reason.trim())}
          >
            <ShieldAlert size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>确认下架帖子</span>
          </button>
        </>
      }
    >
      <AlertBanner
        tone="p0"
        title="确认下架"
        description={`下架后会立刻从 ${props.regionCode} 推荐流移除这篇帖子，删除关联的 ${target.audio_warmup.cache_keys.length} 个公共音频切片，并记录审计日志。`}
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

function PipelineBoard(props: {
  readonly stageUnwarmed: readonly RecommendedFeedAdminSummary[];
  readonly stageReady: readonly RecommendedFeedAdminSummary[];
  readonly stageLive: readonly RecommendedFeedAdminSummary[];
  readonly isOperations: boolean;
  readonly busy: boolean;
  readonly actions: FeedCardActionHandlers;
}): ReactNode {
  const showUnwarmed = props.stageUnwarmed.length > 0;
  const showReady = props.stageReady.length > 0;
  const visibleColCount = (showUnwarmed ? 1 : 0) + (showReady ? 1 : 0) + 1;
  const gridClass =
    visibleColCount === 1
      ? "feed-pipeline-grid feed-pipeline-grid--cols-1"
      : visibleColCount === 2
        ? "feed-pipeline-grid feed-pipeline-grid--cols-2"
        : "feed-pipeline-grid";

  return (
    <div className={gridClass}>
      {showUnwarmed ? (
        <PipelineColumn
          title="草稿 · 待预热"
          emptyHint="在上方导入新草稿。"
          stage="unwarmed"
          items={props.stageUnwarmed}
          isOperations={props.isOperations}
          busy={props.busy}
          actions={props.actions}
        />
      ) : null}
      {showReady ? (
        <PipelineColumn
          title="已预热 · 待上架"
          emptyHint="生成公共音频后的草稿会流转到此列，试听后即可上架。"
          stage="ready"
          items={props.stageReady}
          isOperations={props.isOperations}
          busy={props.busy}
          actions={props.actions}
        />
      ) : null}
      <PipelineColumn
        title="已上架 · 推荐流"
        emptyHint="当前没有已上架帖子。"
        stage="live"
        accentCount
        gridCards={visibleColCount === 1}
        items={props.stageLive}
        isOperations={props.isOperations}
        busy={props.busy}
        actions={props.actions}
      />
    </div>
  );
}

export function RecommendedFeedOpsPanel(props: RecommendedFeedOpsPanelProps): ReactNode {
  const isOperations = props.roles.includes("OPERATIONS");
  const [data, setData] = useState<RecommendedFeedListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showSecondaryPanel, setShowSecondaryPanel] = useState(false);
  const [detail, setDetail] = useState<RecommendedFeedRecordDetail | null>(null);
  const [takedownTarget, setTakedownTarget] = useState<RecommendedFeedAdminSummary | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playingSliceKey, setPlayingSliceKey] = useState<string | null>(null);
  const [warmupMaxChars, setWarmupMaxChars] = useState<number>(DEFAULT_WARMUP_MAX_CHARS);

  const revokeAudioUrl = useCallback(() => {
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setPlayingSliceKey(null);
  }, []);

  useEffect(() => () => revokeAudioUrl(), [revokeAudioUrl]);

  const busyRef = useRef(false);
  busyRef.current = busy;
  const warmupMaxCharsDirtyRef = useRef(false);

  const handleChangeWarmupMaxChars = useCallback((nextMaxChars: number) => {
    warmupMaxCharsDirtyRef.current = true;
    setWarmupMaxChars(clampWarmupMaxChars(nextMaxChars));
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setErrorMsg(null);
      const res = await props.client.listRecommendedFeedPosts({ region: props.regionCode });
      setData(res);
      if (
        !warmupMaxCharsDirtyRef.current &&
        typeof res.summary.default_warmup_max_chars === "number"
      ) {
        setWarmupMaxChars(clampWarmupMaxChars(res.summary.default_warmup_max_chars));
      }
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [props.client, props.regionCode]);

  const reloadSilently = useCallback(async () => {
    if (busyRef.current || document.visibilityState === "hidden") {
      return;
    }
    try {
      const res = await props.client.listRecommendedFeedPosts({ region: props.regionCode });
      setData(res);
    } catch {
      // Keep current list on transient background poll failure
    }
  }, [props.client, props.regionCode]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const AUTO_REFRESH_INTERVAL_MS = 8_000;
    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        void reloadSilently();
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    const timerId = window.setInterval(() => {
      void reloadSilently();
    }, AUTO_REFRESH_INTERVAL_MS);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.clearInterval(timerId);
    };
  }, [reloadSilently]);

  const runAction = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    try {
      setErrorMsg(null);
      await fn();
      return true;
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openDetail = (postId: string) =>
    void runAction(async () => {
      revokeAudioUrl();
      const res = await props.client.getRecommendedFeedPost(postId);
      setDetail(res.item);
    });

  const handleImport = (payload: RecommendedFeedImportRequest) =>
    runAction(async () => {
      const res = await props.client.importRecommendedFeedPost(payload);
      setFeedback(`已导入草稿 ${res.item.post_id}。可先预热并试听音频，再上架。`);
      await reload();
    });

  const handleQuickPublish = (postId: string) =>
    void runAction(async () => {
      await props.client.updateRecommendedFeedPost(postId, { status: "PUBLISHED" });
      setFeedback(`已上架 ${postId}。客户端听读将按时长扣减配额。`);
      await reload();
    });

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
    await runAction(async () => {
      const res = await props.client.updateRecommendedFeedPost(postId, payload);
      setDetail(res.item);
      setFeedback(`已保存 ${postId} 的卡片信息。原文快照保持只读。`);
      await reload();
    });
  };

  const handleWarmup = async (postId: string, maxCharsOverride?: number) => {
    const effectiveMaxChars = clampWarmupMaxChars(maxCharsOverride ?? warmupMaxChars);
    await runAction(async () => {
      const res = await props.client.warmupRecommendedFeedPost(postId, {
        maxChars: effectiveMaxChars,
      });
      warmupMaxCharsDirtyRef.current = false;
      if (detail?.post_id === postId) {
        setDetail(res.item);
      }
      const usedChars = res.item.audio_warmup.char_count;
      const charInfo =
        usedChars !== undefined
          ? `正文 ${usedChars} 字${res.item.audio_warmup.truncated ? "（已截断）" : "（完整正文）"}，`
          : "";
      setFeedback(
        `已完成 ${postId} 的公共音频预热，${charInfo}总时长 ${formatSec(Math.round(res.item.audio_warmup.total_duration_ms / 1000))}。`,
      );
      await reload();
    });
  };

  const handleSummarize = async (postId: string) => {
    await runAction(async () => {
      const previousTitle = detail?.post_id === postId ? detail.card.title : "";
      const res = await props.client.summarizeRecommendedFeedPost(postId);
      if (detail?.post_id === postId) {
        setDetail(res.item);
      }
      const keptOriginalTitle =
        hasNonWhitespaceText(previousTitle) && res.item.card.title === previousTitle;
      setFeedback(
        keptOriginalTitle
          ? `已重新生成 ${postId} 的摘要（保留原标题），使用模型 ${res.item.summary_meta?.model_id ?? "routed"}。`
          : `已重新生成 ${postId} 的标题和摘要，使用模型 ${res.item.summary_meta?.model_id ?? "routed"}。`,
      );
      await reload();
    });
  };

  const handleDelete = (postId: string) =>
    void runAction(async () => {
      await props.client.deleteRecommendedFeedPost(postId);
      if (detail?.post_id === postId) {
        setDetail(null);
        revokeAudioUrl();
      }
      setFeedback(`已删除 ${postId}。`);
      await reload();
    });

  const handleAuditionSlice = async (slice: RecommendedWarmupSlice) => {
    await runAction(async () => {
      revokeAudioUrl();
      const blobUrl = await props.client.fetchRecommendedFeedAudioBlobUrl(slice.cache_key);
      setAudioUrl(blobUrl);
      setPlayingSliceKey(slice.cache_key);
    });
  };

  const handleConfirmTakedown = async (postId: string, reason: string) => {
    await runAction(async () => {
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
    });
  };

  const items = data?.items ?? [];
  const stageUnwarmed = useMemo(
    () => items.filter((i) => i.status === "DRAFT" && i.audio_warmup.status !== "WARMED"),
    [items],
  );
  const stageReady = useMemo(
    () => items.filter((i) => i.status === "DRAFT" && i.audio_warmup.status === "WARMED"),
    [items],
  );
  const stageLive = useMemo(() => items.filter((i) => i.status === "PUBLISHED"), [items]);
  const archivedItems = useMemo(() => items.filter((i) => i.status === "ARCHIVED"), [items]);

  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          {stageUnwarmed.length > 0 ? (
            <span className="feed-chip">草稿待预热 {stageUnwarmed.length}</span>
          ) : null}
          {stageReady.length > 0 ? (
            <span className="feed-chip">已预热待上架 {stageReady.length}</span>
          ) : null}
          <span className="feed-chip feed-chip--accent">已上架 {stageLive.length}</span>
          {!isOperations ? <ReadOnlyRoleBadge /> : null}
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          {isOperations ? (
            <label
              htmlFor="toolbar-warmup-max-chars"
              className="metric-card-sub"
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              <span>预热正文上限</span>
              <input
                id="toolbar-warmup-max-chars"
                type="number"
                min={MIN_WARMUP_MAX_CHARS}
                max={MAX_WARMUP_MAX_CHARS}
                step={10}
                className="input-control mono-code"
                style={{ width: "80px", padding: "4px 8px" }}
                value={warmupMaxChars}
                onChange={(ev) => handleChangeWarmupMaxChars(Number(ev.target.value))}
              />
              <span>字</span>
            </label>
          ) : null}
          <button type="button" className="btn" onClick={() => setShowSecondaryPanel((v) => !v)}>
            {showSecondaryPanel ? (
              <ChevronUp size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              已下架 ({archivedItems.length})
              {props.staticSamplesCount !== undefined
                ? ` 与样帖审批 (${props.staticSamplesCount})`
                : ""}
            </span>
          </button>
          <button type="button" className="btn" disabled={loading} onClick={() => void reload()}>
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>刷新列表</span>
          </button>
        </div>
      </div>

      {isOperations ? (
        <QuickImportStrip regionCode={props.regionCode} busy={busy} onSubmit={handleImport} />
      ) : null}

      {errorMsg ? <AlertBanner tone="p0" title="操作失败" description={errorMsg} /> : null}

      {feedback ? <AlertBanner tone="healthy" title="已完成" description={feedback} /> : null}

      {items.length === 0 && loading ? (
        <EmptyStateBox
          icon={<Volume2 size={20} strokeWidth={1.75} aria-hidden="true" />}
          title="正在加载推荐流..."
          description={`正在从 ${props.regionCode} 服务同步帖子状态。`}
        />
      ) : (
        <PipelineBoard
          stageUnwarmed={stageUnwarmed}
          stageReady={stageReady}
          stageLive={stageLive}
          isOperations={isOperations}
          busy={busy}
          actions={{
            onOpenDetail: openDetail,
            onWarmup: (id) => void handleWarmup(id),
            onPublish: handleQuickPublish,
            onRequestTakedown: (target) => setTakedownTarget(target),
            onDelete: handleDelete,
          }}
        />
      )}

      {showSecondaryPanel ? (
        <section className="surface-card" aria-label="已下架帖子与预置样帖审批">
          <ArchivedPostsSection
            items={archivedItems}
            isOperations={isOperations}
            busy={busy}
            onOpenDetail={openDetail}
            onPublish={handleQuickPublish}
            onDelete={handleDelete}
          />
          {props.staticSamplesSection ? (
            <div style={{ paddingTop: "12px", borderTop: "1px solid var(--border-subtle)" }}>
              {props.staticSamplesSection}
            </div>
          ) : null}
        </section>
      ) : null}

      <DetailAndAuditionSideSheet
        detail={detail}
        regionCode={props.regionCode}
        isOperations={isOperations}
        busy={busy}
        warmupMaxChars={warmupMaxChars}
        onChangeWarmupMaxChars={handleChangeWarmupMaxChars}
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
