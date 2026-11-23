import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useWorkbench } from "@/context/workbench-context";
import { apiRunCleaningTest } from "@/lib/api-client";
import { computeUnitSha256Hex } from "@/lib/crypto-signer";
import { formatClientError } from "@/lib/formatters";
import { UNIT_KIND_LABELS, formatUnitHumanLabel } from "@/lib/ui-labels";
import type { CanonicalUnit, CleaningReportEntry } from "@/types/workbench";
import { CheckCircle2, Play, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

async function verifyCleanedShaMap(
  units: readonly CanonicalUnit[],
): Promise<Record<string, boolean>> {
  const shaMap: Record<string, boolean> = {};
  for (const unit of units) {
    const localHex = await computeUnitSha256Hex(unit.unit_id, unit.author_id, unit.clean_text);
    shaMap[unit.unit_id] = localHex === unit.text_sha256;
  }
  return shaMap;
}

function indexCleaningReports(
  reports: readonly CleaningReportEntry[],
): Record<string, CleaningReportEntry> {
  const reportMap: Record<string, CleaningReportEntry> = {};
  for (const rep of reports) {
    reportMap[rep.unit_id] = rep;
  }
  return reportMap;
}

export function CleaningTab() {
  const { draft, updateDraft, activeAccount, activePost, upsertQueuedPost } = useWorkbench();
  const [tauLineage, setTauLineage] = useState<number>(activeAccount.iosPrefs.tau_lineage);
  const [reportsByUnitId, setReportsByUnitId] = useState<Record<string, CleaningReportEntry>>({});
  const [shaVerifiedByUnitId, setShaVerifiedByUnitId] = useState<Record<string, boolean>>({});
  const [running, setRunning] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const lastCleanedKeyRef = useRef<string>("");
  const activePostRef = useRef(activePost);
  activePostRef.current = activePost;

  const rawItems = activePost ? activePost.rawBatches.flat() : [];
  const rawContentSignature = rawItems
    .slice(0, 3)
    .map((item) => item.unit_id)
    .join("|");
  const autoCleanKey = activePost
    ? `${activePost.postId}:${activePost.rawBatches.length}:${rawItems.length}:${tauLineage}:${rawContentSignature}`
    : "";

  const runCleanForActivePost = useCallback(async () => {
    const currentPost = activePostRef.current;
    const currentRawItems = currentPost ? currentPost.rawBatches.flat() : [];
    if (!currentPost || currentRawItems.length === 0) {
      return;
    }
    setRunning(true);
    setErrMsg(null);
    try {
      const res = await apiRunCleaningTest({
        raw_items: currentRawItems,
        tau_lineage: tauLineage,
      });
      setReportsByUnitId(indexCleaningReports(res.cleaning_report));
      setShaVerifiedByUnitId(await verifyCleanedShaMap(res.cleaned_units));
      upsertQueuedPost({ ...currentPost, cleanedUnits: res.cleaned_units });
    } catch (err) {
      setErrMsg(formatClientError(err, "正文清洗核验请求失败"));
    } finally {
      setRunning(false);
    }
  }, [tauLineage, upsertQueuedPost]);

  useEffect(() => {
    if (!autoCleanKey) {
      setReportsByUnitId({});
      setShaVerifiedByUnitId({});
      lastCleanedKeyRef.current = "";
      return;
    }
    if (lastCleanedKeyRef.current === autoCleanKey) {
      return;
    }
    lastCleanedKeyRef.current = autoCleanKey;
    void runCleanForActivePost();
  }, [autoCleanKey, runCleanForActivePost]);

  const handleRunClean = () => {
    lastCleanedKeyRef.current = autoCleanKey;
    void runCleanForActivePost();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">正文清洗与内容完整性核验</CardTitle>
            <div className="flex items-center gap-2">
              <Label htmlFor="clean-tau" className="text-xs">
                回复关系识别阈值
              </Label>
              <Input
                id="clean-tau"
                type="number"
                step="0.05"
                min={0}
                max={1}
                className="h-8 w-20 font-mono text-xs"
                value={tauLineage}
                onChange={(e) => setTauLineage(Number(e.target.value) || 0.85)}
              />
              <Button
                type="button"
                size="sm"
                disabled={running || rawItems.length === 0}
                onClick={() => {
                  void handleRunClean();
                }}
              >
                <Play className="mr-1.5 size-3.5" />
                {running ? "自动清洗核验中…" : `重新清洗核验（${rawItems.length} 条）`}
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {errMsg && (
            <Alert variant="destructive">
              <ShieldAlert className="size-4" />
              <AlertTitle>清洗核验异常</AlertTitle>
              <AlertDescription>{errMsg}</AlertDescription>
            </Alert>
          )}

          <div className="max-h-[420px] overflow-auto border-t border-rule">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-32">内容位置</TableHead>
                  <TableHead>抓取原文</TableHead>
                  <TableHead>清洗后文本</TableHead>
                  <TableHead className="w-44">清洗处理</TableHead>
                  <TableHead className="w-36">内容一致性校验</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(activePost?.cleanedUnits ?? []).slice(0, 60).map((unit, idx) => {
                  const rawItem = rawItems[idx];
                  const rep = reportsByUnitId[unit.unit_id];
                  const shaMatch = shaVerifiedByUnitId[unit.unit_id];
                  return (
                    <TableRow key={unit.unit_id}>
                      <TableCell className="align-top text-xs">
                        <div className="font-semibold text-ink">
                          {formatUnitHumanLabel(unit.unit_id, unit.unit_kind, idx)}
                        </div>
                        <Badge variant="outline" className="mt-1 text-[10px]">
                          {UNIT_KIND_LABELS[unit.unit_kind]}
                        </Badge>
                        <div className="mt-1 text-[11px] text-ink-muted">
                          互动分: <span className="measured">{unit.upvotes}</span>
                        </div>
                      </TableCell>
                      <TableCell className="max-w-[260px] align-top text-xs whitespace-pre-wrap text-ink-2">
                        {rawItem?.raw_text ?? unit.clean_text}
                      </TableCell>
                      <TableCell className="max-w-[280px] align-top text-xs whitespace-pre-wrap">
                        {unit.media_only_type === "IMAGE" ? (
                          <Badge variant="secondary">纯图片评论</Badge>
                        ) : (
                          unit.clean_text
                        )}
                      </TableCell>
                      <TableCell className="align-top text-xs">
                        <div className="flex flex-wrap gap-1">
                          {rep?.stripped_html_or_ctrl && (
                            <Badge variant="default" className="text-[10px]">
                              已清理网页标签与特殊字符
                            </Badge>
                          )}
                          {unit.lineage_degraded && (
                            <Badge variant="secondary" className="text-[10px]">
                              回复关系降为独立评论
                            </Badge>
                          )}
                          {!rep?.stripped_html_or_ctrl && !unit.lineage_degraded && (
                            <span className="text-[11px] text-ink-muted">原文无冗余标记</span>
                          )}
                        </div>
                        {rep && (
                          <div className="mt-1 text-[11px] text-ink-muted">
                            <span className="measured">
                              {rep.char_count_before} / {rep.char_count_after}
                            </span>{" "}
                            字
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="align-top text-xs">
                        {shaMatch === undefined ? (
                          <span className="text-[11px] text-ink-muted">
                            {running ? "自动校验中…" : "等待校验"}
                          </span>
                        ) : shaMatch ? (
                          <span className="inline-flex items-center gap-1 text-ok">
                            <CheckCircle2 aria-hidden="true" className="size-3.5" />
                            校验一致
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-bad">
                            <ShieldAlert aria-hidden="true" className="size-3.5" />
                            校验不一致
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          <div className="grid gap-3 rounded-md bg-paper-2 p-3.5 sm:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="clean-score">人工清洗质量评分（1 至 5 分）</Label>
              <Input
                id="clean-score"
                type="number"
                min={1}
                max={5}
                value={draft.cleaningHumanScore}
                onChange={(e) =>
                  updateDraft((prev) => ({
                    ...prev,
                    cleaningHumanScore: Math.min(5, Math.max(1, Number(e.target.value) || 5)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="clean-notes">清洗抽检备注</Label>
              <Textarea
                id="clean-notes"
                rows={2}
                value={draft.cleaningNotes}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, cleaningNotes: e.target.value }))
                }
                placeholder="记录网页标签残留、回复关系识别或特殊字符处理情况…"
              />
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
