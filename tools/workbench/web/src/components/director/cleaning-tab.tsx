import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { useEffect, useState } from "react";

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

  const activePostId = activePost?.postId ?? "";
  useEffect(() => {
    if (!activePostId) {
      return;
    }
    setReportsByUnitId({});
    setShaVerifiedByUnitId({});
    setErrMsg(null);
  }, [activePostId]);

  const rawItems = activePost ? activePost.rawBatches.flat() : [];
  const verifiedEntries = Object.values(shaVerifiedByUnitId);
  const verifiedCount = verifiedEntries.length;
  const mismatchCount = verifiedEntries.filter((ok) => !ok).length;
  const strippedCount = Object.values(reportsByUnitId).filter(
    (r) => r.stripped_html_or_ctrl,
  ).length;

  const handleRunClean = async () => {
    if (!activePost || rawItems.length === 0) {
      return;
    }
    setRunning(true);
    setErrMsg(null);
    try {
      const res = await apiRunCleaningTest({ raw_items: rawItems, tau_lineage: tauLineage });
      setReportsByUnitId(indexCleaningReports(res.cleaning_report));
      setShaVerifiedByUnitId(await verifyCleanedShaMap(res.cleaned_units));
      upsertQueuedPost({ ...activePost, cleanedUnits: res.cleaned_units });
    } catch (err) {
      setErrMsg(formatClientError(err, "正文清洗核验请求失败"));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">正文清洗与内容完整性核验</CardTitle>
            <CardDescription>
              按确定性规则剥离网页标签与隐藏控制符，并核验端云原文指纹一致性（语音合成前再单独剔除表情符号）。
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="clean-tau" className="text-xs text-ink-2">
              回复关系阈值
            </Label>
            <Input
              id="clean-tau"
              type="number"
              step="0.05"
              min={0}
              max={1}
              className="measured h-8 w-20 text-xs"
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
              <Play aria-hidden="true" className="mr-1.5 size-3.5" />
              {running ? "清洗核验中…" : `开始清洗核验（${rawItems.length} 条）`}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {errMsg && (
          <Alert variant="destructive">
            <ShieldAlert className="size-4" />
            <AlertTitle>清洗核验异常</AlertTitle>
            <AlertDescription>{errMsg}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-rule bg-paper-2/60 px-3.5 py-2 text-xs">
          {verifiedCount > 0 ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={mismatchCount === 0 ? "ok" : "destructive"}>
                  {mismatchCount === 0 ? "指纹校验全部一致" : `发现 ${mismatchCount} 条不一致`}
                </Badge>
                <span className="measured text-ink-2">
                  已核验 {verifiedCount} 条 · 清理网页标签/控制符 {strippedCount} 条
                </span>
              </div>
              <span className="text-[11px] text-ink-muted">可进入步骤 2 生成朗读脚本</span>
            </>
          ) : (
            <span className="text-ink-2">
              当前展示端侧预处理结果；点击右上角「开始清洗核验」可向后端拉取逐条清洗报告并校验原文指纹。
            </span>
          )}
        </div>

        <div className="max-h-[420px] overflow-auto border-t border-rule">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-32">内容位置</TableHead>
                <TableHead>抓取原文</TableHead>
                <TableHead>清洗后文本</TableHead>
                <TableHead className="w-40">清洗处理</TableHead>
                <TableHead className="w-32 text-right">一致性校验</TableHead>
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
                            已清理冗余标记
                          </Badge>
                        )}
                        {unit.lineage_degraded && (
                          <Badge variant="secondary" className="text-[10px]">
                            回复降为独立评论
                          </Badge>
                        )}
                        {!rep?.stripped_html_or_ctrl && !unit.lineage_degraded && (
                          <span className="text-[11px] text-ink-muted">原文无冗余标记</span>
                        )}
                      </div>
                      {rep && (
                        <div className="measured mt-1 text-[11px] text-ink-muted">
                          {rep.char_count_before} → {rep.char_count_after} 字
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="align-top text-right text-xs">
                      {shaMatch === undefined ? (
                        <span className="text-[11px] text-ink-muted">待核验</span>
                      ) : shaMatch ? (
                        <span className="inline-flex items-center justify-end gap-1 font-medium text-ok">
                          <CheckCircle2 aria-hidden="true" className="size-3.5" />
                          一致
                        </span>
                      ) : (
                        <span className="inline-flex items-center justify-end gap-1 font-medium text-bad">
                          <ShieldAlert aria-hidden="true" className="size-3.5" />
                          不一致
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <div className="grid gap-3 rounded-[8px] bg-paper-2/60 p-3 sm:grid-cols-4">
          <div className="space-y-1">
            <Label htmlFor="clean-score" className="text-[11px] text-ink-2">
              清洗抽检评分（1-5）
            </Label>
            <Input
              id="clean-score"
              type="number"
              min={1}
              max={5}
              className="measured h-8 bg-surface text-xs"
              value={draft.cleaningHumanScore}
              onChange={(e) =>
                updateDraft((prev) => ({
                  ...prev,
                  cleaningHumanScore: Math.min(5, Math.max(1, Number(e.target.value) || 5)),
                }))
              }
            />
          </div>
          <div className="space-y-1 sm:col-span-3">
            <Label htmlFor="clean-notes" className="text-[11px] text-ink-2">
              抽检备注（可选）
            </Label>
            <Textarea
              id="clean-notes"
              rows={1}
              className="min-h-8 bg-surface text-xs"
              value={draft.cleaningNotes}
              onChange={(e) => updateDraft((prev) => ({ ...prev, cleaningNotes: e.target.value }))}
              placeholder="记录网页标签残留、回复关系识别或特殊字符处理情况…"
            />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
