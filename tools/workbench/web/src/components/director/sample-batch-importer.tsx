import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import { apiAppendDirectorBatch, apiCreateDirectorSession } from "@/lib/api-client";
import { asBoolean, asNumber, asRecord, asString } from "@/lib/api-normalizers";
import {
  DEFAULT_FALLBACK_PACK,
  buildCanonicalUnitsLocally,
  buildMultiBatchStressPack,
  createQueuedPostFromPack,
  createQueuedPostFromUserPost,
  isBuiltinMockPostId,
} from "@/lib/sample-packs";
import { CACHE_DOMAIN_LABELS, formatPostHumanTitle } from "@/lib/ui-labels";
import type { QueuedPostDraft, RawInputUnitItem, UnitKind } from "@/types/workbench";
import {
  FileUp,
  Layers,
  ListPlus,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Trash2,
  Undo2,
} from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";

function parseRawUnitItem(obj: unknown, fallbackIdx: number): RawInputUnitItem {
  const rec = asRecord(obj);
  const kindStr = asString(rec.unit_kind, fallbackIdx === 0 ? "POST_BODY" : "COMMENT");
  const validKind: UnitKind =
    kindStr === "POST_BODY" || kindStr === "VIDEO_TRANSCRIPT" ? kindStr : "COMMENT";
  return {
    unit_id: asString(rec.unit_id, `u_imp_${fallbackIdx + 1}`),
    unit_kind: validKind,
    author_id: asString(rec.author_id, `user_${fallbackIdx + 1}`),
    is_anonymous: asBoolean(rec.is_anonymous, false),
    parent_id: typeof rec.parent_id === "string" ? rec.parent_id : null,
    dom_confidence: asNumber(rec.dom_confidence, 0.95),
    has_image: asBoolean(rec.has_image, rec.media_only_type === "IMAGE"),
    upvotes: asNumber(rec.upvotes, 10),
    published_offset_hours: asNumber(rec.published_offset_hours, fallbackIdx * 0.5),
    raw_text: asString(rec.raw_text || rec.clean_text || rec.text, ""),
  };
}

function parseJsonOrJsonlText(fileText: string): unknown[] {
  const trimmed = fileText.trim();
  if (!trimmed) {
    return [];
  }
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      // fall through to line-by-line JSONL
    }
  }
  const rows: unknown[] = [];
  for (const line of trimmed.split("\n")) {
    const cleanLine = line.trim();
    if (cleanLine) {
      rows.push(JSON.parse(cleanLine));
    }
  }
  return rows;
}

function extractRawItemsFromParsedDocs(docs: readonly unknown[]): RawInputUnitItem[] {
  const rawItems: RawInputUnitItem[] = [];
  for (const doc of docs) {
    const rec = asRecord(doc);
    const nested = rec.raw_items ?? rec.units ?? asRecord(rec.request_payload).units;
    if (Array.isArray(nested)) {
      for (const item of nested) {
        rawItems.push(parseRawUnitItem(item, rawItems.length));
      }
    } else {
      rawItems.push(parseRawUnitItem(doc, rawItems.length));
    }
  }
  return rawItems;
}

async function readFilesIntoBatches(files: readonly File[]): Promise<RawInputUnitItem[][]> {
  const allRawBatches: RawInputUnitItem[][] = [];
  for (const file of files) {
    const text = await file.text();
    const docs = parseJsonOrJsonlText(text);
    const extracted = extractRawItemsFromParsedDocs(docs);
    if (extracted.length > 0) {
      allRawBatches.push(extracted);
    }
  }
  return allRawBatches;
}

export function SampleBatchImporter() {
  const {
    draft,
    activeAccount,
    activePost,
    accountRealPosts,
    loadingAccountRealPosts,
    refreshAccountRealPosts,
    upsertQueuedPost,
    removeQueuedPost,
    resetPostQueueToDefaults,
    updateDraft,
    setActiveNav,
  } = useWorkbench();
  const [selectedRealPostId, setSelectedRealPostId] = useState<string>("");
  const [importMode, setImportMode] = useState<"append_batch" | "new_post">("append_batch");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tauLineage = activeAccount.iosPrefs.tau_lineage;
  const realPostIdSet = new Set(accountRealPosts.map((p) => p.post_id));

  useEffect(() => {
    if (
      accountRealPosts.length > 0 &&
      !accountRealPosts.some((p) => p.post_id === selectedRealPostId)
    ) {
      setSelectedRealPostId(accountRealPosts[0]?.post_id ?? "");
    } else if (accountRealPosts.length === 0 && selectedRealPostId) {
      setSelectedRealPostId("");
    }
  }, [accountRealPosts, selectedRealPostId]);

  const syncPostToBackendSession = async (post: QueuedPostDraft): Promise<QueuedPostDraft> => {
    try {
      const firstBatch = post.rawBatches[0] ?? [];
      const created = await apiCreateDirectorSession({
        post_id: post.postId,
        source_domain: post.sourceDomain,
        detected_source_lang: post.detectedSourceLang,
        initial_units: firstBatch,
        tau_lineage: tauLineage,
      });
      let latestSession = created;
      for (let i = 1; i < post.rawBatches.length; i++) {
        const batch = post.rawBatches[i];
        if (batch && batch.length > 0) {
          const appended = await apiAppendDirectorBatch(created.session_id, {
            raw_items: batch,
            tau_lineage: tauLineage,
          });
          latestSession = appended.session;
        }
      }
      return {
        ...post,
        sessionId: latestSession.session_id,
        cleanedUnits:
          Array.isArray(latestSession.units) && latestSession.units.length > 0
            ? latestSession.units
            : post.cleanedUnits,
      };
    } catch {
      return post;
    }
  };

  const handleLoadRealUserPost = async () => {
    const target = accountRealPosts.find((p) => p.post_id === selectedRealPostId);
    if (!target) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const localDraft = await createQueuedPostFromUserPost(target, tauLineage);
      const synced = await syncPostToBackendSession(localDraft);
      upsertQueuedPost(synced);
      setNotice({
        kind: "ok",
        text: `已载入账号真实贴文「${target.title}」（共 ${synced.cleanedUnits.length} 条），已自动执行正文清洗与一致性校验。`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadFallbackSample = async () => {
    if (!DEFAULT_FALLBACK_PACK) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const localDraft = await createQueuedPostFromPack(DEFAULT_FALLBACK_PACK, tauLineage);
      const synced = await syncPostToBackendSession(localDraft);
      upsertQueuedPost(synced);
      setNotice({
        kind: "ok",
        text: `已载入兜底测试样本「${DEFAULT_FALLBACK_PACK.title}」，共 ${synced.cleanedUnits.length} 条内容。`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLoad240StressPack = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const stressPack = buildMultiBatchStressPack(3, 80);
      const localDraft = await createQueuedPostFromPack(stressPack, tauLineage);
      const synced = await syncPostToBackendSession(localDraft);
      upsertQueuedPost(synced);
      const humanTitle = formatPostHumanTitle(synced.postId, [synced, ...draft.postQueue]);
      setNotice({
        kind: "ok",
        text: `已分 ${synced.rawBatches.length} 批载入「${humanTitle}」，累计 ${synced.cleanedUnits.length} 条内容。`,
      });
    } finally {
      setBusy(false);
    }
  };

  const applyImportedBatches = async (allRawBatches: RawInputUnitItem[][]) => {
    if (importMode === "append_batch" && activePost) {
      const mergedBatches = [...activePost.rawBatches, ...allRawBatches];
      const cleanedUnits = await buildCanonicalUnitsLocally(mergedBatches.flat(), tauLineage);
      const updated = await syncPostToBackendSession({
        ...activePost,
        rawBatches: mergedBatches,
        cleanedUnits,
      });
      upsertQueuedPost(updated);
      const humanTitle = formatPostHumanTitle(updated.postId, draft.postQueue);
      setNotice({
        kind: "ok",
        text: `已向「${humanTitle}」追加 ${allRawBatches.length} 批文件数据，当前累计 ${updated.cleanedUnits.length} 条内容（共 ${updated.rawBatches.length} 批）。`,
      });
      return;
    }

    const postId = `imp_post_${Date.now().toString().slice(-6)}`;
    const humanTitle = formatPostHumanTitle(postId);
    const cleanedUnits = await buildCanonicalUnitsLocally(allRawBatches.flat(), tauLineage);
    const createdPost = await syncPostToBackendSession({
      postId,
      title: humanTitle,
      sourceDomain: "www.reddit.com",
      detectedSourceLang: "zh-CN",
      cacheDomain: activeAccount.iosPrefs.default_cache_domain,
      videoChapter: { ...activeAccount.iosPrefs.video_chapter },
      rawBatches: allRawBatches,
      cleanedUnits,
      sessionId: null,
    });
    upsertQueuedPost(createdPost);
    setNotice({
      kind: "ok",
      text: `已新建「${humanTitle}」并加入多帖测试队列（共 ${allRawBatches.length} 批，${cleanedUnits.length} 条内容）。`,
    });
  };

  const handleFilesSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const allRawBatches = await readFilesIntoBatches(Array.from(fileList));
      if (allRawBatches.length === 0) {
        setNotice({ kind: "err", text: "未从所选文件中解析到有效的帖子或评论条目。" });
        return;
      }
      await applyImportedBatches(allRawBatches);
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? `文件解析失败：${err.message}` : "评论文件解析失败",
      });
    } finally {
      e.target.value = "";
      setBusy(false);
    }
  };

  const handleUndoLastBatch = async () => {
    if (!activePost || activePost.rawBatches.length <= 1) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const trimmedBatches = activePost.rawBatches.slice(0, -1);
      const cleanedUnits = await buildCanonicalUnitsLocally(trimmedBatches.flat(), tauLineage);
      const updated = await syncPostToBackendSession({
        ...activePost,
        rawBatches: trimmedBatches,
        cleanedUnits,
      });
      upsertQueuedPost(updated);
      const humanTitle = formatPostHumanTitle(updated.postId, draft.postQueue);
      setNotice({
        kind: "ok",
        text: `已撤销「${humanTitle}」最后一批数据，当前剩余 ${updated.rawBatches.length} 批，共 ${updated.cleanedUnits.length} 条内容。`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCurrentPost = () => {
    if (!activePost) {
      return;
    }
    const humanTitle = formatPostHumanTitle(activePost.postId, draft.postQueue);
    removeQueuedPost(activePost.postId);
    setNotice({
      kind: "ok",
      text: `已从队列中移除样本「${humanTitle}」。`,
    });
  };

  const handleResetDefaultSamples = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await resetPostQueueToDefaults();
      const realPosts = await refreshAccountRealPosts();
      setNotice({
        kind: "ok",
        text:
          realPosts.length > 0
            ? `已同步账号「${activeAccount.username}」的 ${realPosts.length} 篇真实贴文（并保留 1 条兜底样本）。`
            : "当前账号暂无真实贴文，已恢复唯一兜底测试样本。",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Layers className="size-4 text-primary" />
              用户真实贴文载入与分批评论导入
            </CardTitle>
            <CardDescription>
              优先载入当前注册账号（{activeAccount.username}
              ）采集或解析的真实贴文，同时支持兜底测试样本、超长帖分批压测及本地文件导入。
            </CardDescription>
          </div>
          {activePost && (
            <div className="flex items-center gap-1.5">
              <Badge
                variant={realPostIdSet.has(activePost.postId) ? "ok" : "secondary"}
                className="text-xs"
              >
                {realPostIdSet.has(activePost.postId)
                  ? "账号真实贴文"
                  : isBuiltinMockPostId(activePost.postId)
                    ? "兜底测试样本"
                    : "自定义样本"}
              </Badge>
              <Badge variant="outline" className="text-xs">
                分批数: {activePost.rawBatches.length}
              </Badge>
              <Badge variant="default" className="text-xs tabular-nums">
                累计条数: {activePost.cleanedUnits.length}
              </Badge>
              <Badge variant="secondary" className="text-xs">
                {CACHE_DOMAIN_LABELS[activePost.cacheDomain]}
              </Badge>
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {notice && (
          <Alert variant={notice.kind === "err" ? "destructive" : "default"}>
            <AlertTitle>{notice.kind === "err" ? "导入失败" : "贴文已载入"}</AlertTitle>
            <AlertDescription>{notice.text}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {accountRealPosts.length > 0 ? (
            <>
              <Select value={selectedRealPostId} onValueChange={setSelectedRealPostId}>
                <SelectTrigger className="min-w-[300px] flex-1">
                  <SelectValue placeholder="选择当前账号的真实贴文" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {accountRealPosts.map((post) => (
                    <SelectItem key={post.post_id} value={post.post_id}>
                      [真实贴文] {post.title}（{(post.parsed_units ?? []).length} 条 ·{" "}
                      {CACHE_DOMAIN_LABELS[post.cache_domain]}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy || !selectedRealPostId}
                onClick={() => {
                  void handleLoadRealUserPost();
                }}
              >
                <PackageCheck className="mr-1.5 size-3.5" />
                载入选中真实贴文
              </Button>
            </>
          ) : (
            <div className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-rule bg-paper-2 px-3 py-2 text-xs text-ink-muted">
              <span>
                账号「{activeAccount.username}
                」暂无真实贴文，请前往「用户与端侧管理」添加链接或使用浏览器插件采集。
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setActiveNav("accounts")}
              >
                去采集真实贴文
              </Button>
            </div>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || loadingAccountRealPosts}
            onClick={() => {
              void refreshAccountRealPosts();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={`mr-1.5 size-3.5 ${loadingAccountRealPosts ? "animate-spin" : ""}`}
            />
            刷新真实贴文
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void handleLoadFallbackSample();
            }}
          >
            载入兜底样本
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void handleLoad240StressPack();
            }}
          >
            <ListPlus className="mr-1.5 size-3.5" />分 3 批载入 240 条长帖压测样本
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-paper-2 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-ink-2">
              多帖调优队列 (<span className="measured">{draft.postQueue.length}</span>)：
            </span>
            <Select
              value={activePost?.postId ?? ""}
              onValueChange={(postId) => {
                updateDraft((prev) => ({ ...prev, activePostId: postId }));
              }}
            >
              <SelectTrigger size="sm" className="min-w-[280px]">
                <SelectValue placeholder="切换当前测试帖" />
              </SelectTrigger>
              <SelectContent position="popper">
                {draft.postQueue.map((post) => {
                  const prefix = realPostIdSet.has(post.postId)
                    ? "真实贴文 · "
                    : isBuiltinMockPostId(post.postId)
                      ? "兜底样本 · "
                      : "";
                  return (
                    <SelectItem key={post.postId} value={post.postId}>
                      {prefix}
                      {formatPostHumanTitle(post.postId, draft.postQueue)}（
                      {post.cleanedUnits.length} 条 · {post.rawBatches.length} 批 ·{" "}
                      {CACHE_DOMAIN_LABELS[post.cacheDomain]}）
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={importMode}
              onValueChange={(v) => setImportMode(v as "append_batch" | "new_post")}
            >
              <SelectTrigger size="sm" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="append_batch">追加到当前帖子</SelectItem>
                <SelectItem value="new_post">作为新帖子加入队列</SelectItem>
              </SelectContent>
            </Select>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".json,.jsonl,application/json"
              className="hidden"
              onChange={(e) => {
                void handleFilesSelected(e);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <FileUp className="mr-1.5 size-3.5" />
              导入本地样本文件
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !activePost || activePost.rawBatches.length <= 1}
              onClick={() => {
                void handleUndoLastBatch();
              }}
            >
              <Undo2 className="mr-1.5 size-3.5" />
              撤销最后一批
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !activePost}
              onClick={handleDeleteCurrentPost}
            >
              <Trash2 className="mr-1.5 size-3.5" />
              删除当前样本
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                void handleResetDefaultSamples();
              }}
            >
              <RotateCcw className="mr-1.5 size-3.5" />
              恢复默认样本
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
