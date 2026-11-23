import { IosPrefsEditor } from "@/components/accounts/ios-prefs-editor";
import { UserPostDetailOverlay } from "@/components/accounts/user-post-detail-overlay";
import {
  AddUserPostLinkDialog,
  ExtensionCaptureGuideDialog,
  PostRetentionPolicyDialog,
  UserPostItemCard,
  formatReadableQuotaShort,
  formatRetentionLabel,
  formatUserPostTitle,
} from "@/components/accounts/user-workspace-dialogs";
import { AppleSegmented } from "@/components/shared/apple-segmented";
import { WaveformPlayer } from "@/components/tts/waveform-player";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  apiListTtsVendors,
  apiParseUserPost,
  apiUpdateUserWorkspacePolicy,
  buildUserAudioSliceUrl,
} from "@/lib/api-client";
import { formatBytes, formatClientError } from "@/lib/formatters";
import { createQueuedPostFromUserPost } from "@/lib/sample-packs";
import {
  EMOTION_LABELS,
  REGION_LABELS,
  TIER_LABELS,
  UTTERANCE_KIND_LABELS,
  resolveCommentSpeakerLabel,
  resolveTtsProviderDisplayLabel,
} from "@/lib/ui-labels";
import type {
  CacheDomain,
  QueuedPostDraft,
  TtsVendorInstance,
  UserPostRecord,
  WorkbenchUserAccount,
} from "@/types/workbench";
import { ArrowRight, ListMusic, Plus, RefreshCw, Search, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type WorkspaceTabKey = "posts" | "settings" | "scripts" | "audio";

async function buildQueuedDraftFromUserPost(post: UserPostRecord): Promise<QueuedPostDraft> {
  const draft = await createQueuedPostFromUserPost(post, 0.85);
  return {
    ...draft,
    title: formatUserPostTitle(post),
  };
}

function filterUserPosts(posts: readonly UserPostRecord[], searchText: string): UserPostRecord[] {
  const needle = searchText.trim().toLowerCase();
  if (!needle) {
    return [...posts];
  }
  return posts.filter(
    (p) =>
      p.title.toLowerCase().includes(needle) ||
      p.source_domain.toLowerCase().includes(needle) ||
      p.source_url.toLowerCase().includes(needle) ||
      p.post_id.toLowerCase().includes(needle),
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
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const visiblePosts = filterUserPosts(props.posts, searchQuery);

  return (
    <div className="apple-card-surface space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-ink">账号贴文列表</span>
          <span className="measured text-xs text-ink-muted">
            {searchQuery.trim()
              ? `${visiblePosts.length}/${props.posts.length}`
              : `共 ${props.posts.length} 篇`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <ExtensionCaptureGuideDialog />
          <PostRetentionPolicyDialog
            retentionHours={props.retentionHours}
            busy={props.busy}
            onSavePolicy={props.onSavePolicy}
          />
          <Button type="button" size="xs" onClick={() => setAddDialogOpen(true)}>
            <Plus aria-hidden="true" className="mr-1 size-3.5" />
            添加贴文
          </Button>
        </div>
      </div>

      {props.posts.length > 0 && (
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted"
          />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="按标题、域名或链接筛选贴文…"
            aria-label="筛选账号贴文"
            className="h-8 pl-8 text-xs"
          />
        </div>
      )}

      {props.posts.length === 0 ? (
        <div className="space-y-3 rounded-[10px] bg-paper-2/70 py-10 text-center text-xs text-ink-muted">
          <div>
            当前账号暂无贴文记录。点击「添加贴文」填入链接、使用浏览器插件推送，或在「播客质量与声学调优」完成编导后同步至此。
          </div>
          <Button type="button" size="sm" onClick={() => setAddDialogOpen(true)}>
            <Plus aria-hidden="true" className="mr-1 size-3.5" />
            添加第一篇贴文
          </Button>
        </div>
      ) : visiblePosts.length === 0 ? (
        <div className="rounded-[10px] bg-paper-2/70 py-8 text-center text-xs text-ink-muted">
          未找到匹配「{searchQuery}」的贴文记录
        </div>
      ) : (
        <div className="space-y-3">
          {visiblePosts.map((post) => (
            <UserPostItemCard
              key={post.post_id}
              post={post}
              parsing={props.parsingPostId === post.post_id}
              onOpenParsedDetail={() => props.onOpenParsedDetail(post)}
              onParseAndOpen={() => props.onParseAndOpen(post)}
              onInspectScript={() => props.onInspectScript(post.post_id)}
              onInspectAudio={() => props.onInspectAudio(post.post_id)}
              onOpenInQualityLab={() => props.onOpenInQualityLab(post)}
              onDeletePost={() => props.onDeletePost(post.post_id)}
            />
          ))}
        </div>
      )}

      <AddUserPostLinkDialog
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        defaultCacheDomain={props.defaultCacheDomain}
        busy={props.busy}
        onAddLink={props.onAddLink}
      />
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
          {activePost.script_lines.map((line) => {
            const speakerLabel = resolveCommentSpeakerLabel({
              voiceSlot: line.voice_slot,
              utteranceKind: line.utterance_kind,
              utteranceId: line.utterance_id,
              unitId: line.unit_id,
              authorLabel: line.author_label,
              isOp: line.is_op,
              displayText: line.display_text,
              parsedUnits: activePost.parsed_units,
            });
            return (
              <div
                key={`${activePost.post_id}-${line.line_seq}-${line.utterance_id}`}
                className="rounded-[8px] border border-rule bg-surface p-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="measured font-semibold text-ink-muted">#{line.line_seq}</span>
                  <Badge variant="secondary">{speakerLabel}</Badge>
                  <Badge variant="outline">{UTTERANCE_KIND_LABELS[line.utterance_kind]}</Badge>
                  <Badge variant="outline">{EMOTION_LABELS[line.emotion]}</Badge>
                  <span className="measured text-[11px] text-ink-muted">
                    停顿 {line.pause_before_ms} ms
                  </span>
                </div>
                <p className="mt-2 leading-relaxed text-ink">{line.display_text}</p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function UserAudioPreviewTab(props: {
  account: WorkbenchUserAccount;
  posts: readonly UserPostRecord[];
  ttsVendors: readonly TtsVendorInstance[];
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
  const scriptLineBySeq = new Map(activePost.script_lines.map((l) => [l.line_seq, l]));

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

          <div className="max-h-[540px] space-y-2.5 overflow-y-auto pr-1">
            {slices.map((slice, idx) => {
              const isPlaying = seqPlayingIdx === idx;
              const matchedLine = scriptLineBySeq.get(slice.line_seq);
              const lineText = matchedLine?.display_text ?? "";
              const speakerLabel = resolveCommentSpeakerLabel({
                voiceSlot: slice.voice_slot,
                utteranceKind: matchedLine?.utterance_kind,
                utteranceId: slice.utterance_id,
                unitId: matchedLine?.unit_id,
                authorLabel: matchedLine?.author_label,
                isOp: matchedLine?.is_op,
                displayText: lineText,
                parsedUnits: activePost.parsed_units,
              });
              const modelLabel = resolveTtsProviderDisplayLabel(
                slice.provider_used,
                props.ttsVendors,
              );
              return (
                <div
                  key={`${slice.audio_file_key}`}
                  className={`min-w-0 space-y-2.5 overflow-hidden rounded-[10px] border p-3.5 text-xs transition-colors ${
                    isPlaying
                      ? "border-signal/45 bg-signal-soft/40"
                      : "border-rule bg-surface hover:border-rule-2"
                  }`}
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="measured font-semibold text-ink-muted">
                        #{slice.line_seq}
                      </span>
                      <Badge variant="secondary" className="text-[11px]">
                        {speakerLabel}
                      </Badge>
                      <Badge variant="outline" className="text-[11px]">
                        {modelLabel}
                      </Badge>
                      <Badge variant={slice.cache_hit ? "ok" : "outline"} className="text-[11px]">
                        {slice.cache_hit ? "缓存命中" : "新合成"}
                      </Badge>
                    </div>
                    <div className="measured flex shrink-0 items-center gap-1.5 text-[11px] text-ink-muted">
                      <span>音色 {slice.voice_used}</span>
                      <span aria-hidden="true" className="text-rule-2">
                        ·
                      </span>
                      <span>{formatBytes(slice.audio_bytes)}</span>
                    </div>
                  </div>
                  {lineText && <p className="leading-relaxed text-ink">{lineText}</p>}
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
  const [activeTab, setActiveTab] = useState<WorkspaceTabKey>("posts");
  const [posts, setPosts] = useState<UserPostRecord[]>([]);
  const [ttsVendors, setTtsVendors] = useState<TtsVendorInstance[]>([]);
  const [retentionHours, setRetentionHours] = useState<number>(168);
  const [selectedPostId, setSelectedPostId] = useState<string>("");
  const [detailPostId, setDetailPostId] = useState<string | null>(null);
  const [parsingPostId, setParsingPostId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    void apiListTtsVendors()
      .then((res) => setTtsVendors(res.vendors))
      .catch(() => undefined);
  }, []);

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
  const isLoggedIn = Boolean(activeAccount.session);

  const tabOptions: ReadonlyArray<{ value: WorkspaceTabKey; label: string }> = [
    { value: "posts", label: `贴文列表 (${posts.length})` },
    { value: "settings", label: "设置信息" },
    { value: "scripts", label: `朗读脚本 (${scriptReadyCount})` },
    { value: "audio", label: `合成语音 (${audioReadyCount})` },
  ];

  return (
    <div className="min-w-0 space-y-4">
      <div className="apple-card-surface flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${isLoggedIn ? "bg-ok" : "bg-rule-2"}`}
          />
          <span className="font-semibold text-ink">{activeAccount.username}</span>
          <span className="measured text-ink-muted">{activeAccount.email}</span>
          <Badge variant="outline" className="text-[11px]">
            {REGION_LABELS[activeAccount.homeRegion]} ·{" "}
            {TIER_LABELS[activeAccount.subscriptionTier]}
          </Badge>
        </div>

        <div className="measured flex flex-wrap items-center gap-3 text-[11px] text-ink-muted">
          <span>
            剩余时长{" "}
            <strong className={activeAccount.remainingQuotaMs <= 0 ? "text-bad" : "text-ink"}>
              {formatReadableQuotaShort(activeAccount.remainingQuotaMs)}
            </strong>
          </span>
          <span>
            今日调用{" "}
            <strong className="text-ink">
              {activeAccount.dailyCallsUsed}/{activeAccount.dailyLimit}
            </strong>
          </span>
        </div>
      </div>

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

      {activeTab === "settings" && <IosPrefsEditor />}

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
          ttsVendors={ttsVendors}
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
