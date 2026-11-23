import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { buildCanonicalUnitsLocally, detectSourceLangFromText } from "@/lib/sample-packs";
import { formatPostHumanTitle } from "@/lib/ui-labels";
import type { QueuedPostDraft, RawInputUnitItem, UnitKind } from "@/types/workbench";
import { FileUp, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";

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
    upvotes: asNumber(rec.upvotes, 0),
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
    refreshAccountRealPosts,
    upsertQueuedPost,
    removeQueuedPost,
    resetPostQueueToDefaults,
  } = useWorkbench();
  const [importMode, setImportMode] = useState<"append_batch" | "new_post">("append_batch");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tauLineage = activeAccount.iosPrefs.tau_lineage;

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
        text: `已向「${humanTitle}」追加 ${allRawBatches.length} 批数据，当前累计 ${updated.cleanedUnits.length} 条。`,
      });
      return;
    }

    const postId = `imp_post_${Date.now().toString().slice(-6)}`;
    const humanTitle = formatPostHumanTitle(postId);
    const cleanedUnits = await buildCanonicalUnitsLocally(allRawBatches.flat(), tauLineage);
    const detectedSourceLang = detectSourceLangFromText(
      cleanedUnits
        .slice(0, 5)
        .map((u) => u.clean_text)
        .join(" "),
    );
    const createdPost = await syncPostToBackendSession({
      postId,
      title: humanTitle,
      sourceDomain: "www.reddit.com",
      detectedSourceLang,
      cacheDomain: activeAccount.iosPrefs.default_cache_domain,
      videoChapter: { ...activeAccount.iosPrefs.video_chapter },
      rawBatches: allRawBatches,
      cleanedUnits,
      sessionId: null,
    });
    upsertQueuedPost(createdPost);
    setNotice({
      kind: "ok",
      text: `已新建本地样本「${humanTitle}」（共 ${allRawBatches.length} 批，${cleanedUnits.length} 条）。`,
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
      setNotice({
        kind: "ok",
        text: `已撤销最后一批数据，剩余 ${updated.rawBatches.length} 批（${updated.cleanedUnits.length} 条）。`,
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
      text: `已从调试队列中移除「${humanTitle}」。`,
    });
  };

  const handleResetQueue = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await resetPostQueueToDefaults();
      const realPosts = await refreshAccountRealPosts();
      setNotice({
        kind: "ok",
        text:
          realPosts.length > 0
            ? `已重置调试队列并重新同步账号「${activeAccount.username}」的 ${realPosts.length} 篇真实贴文。`
            : "已重置调试队列，当前保留唯一兜底测试样本。",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {notice && (
        <Alert variant={notice.kind === "err" ? "destructive" : "default"}>
          <AlertTitle>{notice.kind === "err" ? "导入失败" : "操作已生效"}</AlertTitle>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={importMode}
            onValueChange={(v) => setImportMode(v as "append_batch" | "new_post")}
          >
            <SelectTrigger size="sm" className="w-48 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="append_batch">追加到当前调试贴文</SelectItem>
              <SelectItem value="new_post">作为新样本加入队列</SelectItem>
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
            <FileUp aria-hidden="true" className="mr-1.5 size-3.5" />
            导入本地 JSON / JSONL 文件
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !activePost || activePost.rawBatches.length <= 1}
            onClick={() => {
              void handleUndoLastBatch();
            }}
          >
            <Undo2 aria-hidden="true" className="mr-1.5 size-3.5" />
            撤销最后一批
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !activePost}
            onClick={handleDeleteCurrentPost}
          >
            <Trash2 aria-hidden="true" className="mr-1.5 size-3.5" />
            从队列移除当前贴文
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void handleResetQueue();
            }}
          >
            <RotateCcw aria-hidden="true" className="mr-1.5 size-3.5" />
            重置并同步账号贴文
          </Button>
        </div>
      </div>
    </div>
  );
}
