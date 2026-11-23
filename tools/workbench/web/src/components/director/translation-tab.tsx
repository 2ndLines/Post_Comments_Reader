import { makePostTargetLangKey } from "@/components/director/script-slots-helpers";
import { formatCacheExpiryTimestamp } from "@/components/shared/text-cache-policy-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { apiRunTranslationTest } from "@/lib/api-client";
import { formatClientError } from "@/lib/formatters";
import {
  LANGUAGE_LABELS,
  REGION_LABELS,
  formatLanguageLabel,
  formatTranslationGuardReasonMessage,
  formatUnitHumanLabel,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import {
  type CanonicalUnit,
  type LlmVendorInstance,
  TARGET_LANGUAGES,
  type TargetLanguageCode,
  type TranslationTestResponse,
} from "@/types/workbench";
import { Languages, Play, SlidersHorizontal, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

export interface TranslationTabProps {
  llmVendors: readonly LlmVendorInstance[];
  activeTranslatorPrompt: string;
  onOpenPromptSheet: () => void;
  targetLang?: TargetLanguageCode;
  onTargetLangChange?: (next: TargetLanguageCode) => void;
  running?: boolean;
  externalErrMsg?: string | null;
  onExecuteTranslate?: (
    cacheKey: string,
    payload: Parameters<typeof apiRunTranslationTest>[0],
  ) => Promise<void>;
  onClearExternalError?: (cacheKey: string) => void;
}

function TranslationResultSummaryBar(props: {
  result: TranslationTestResponse;
  onClear: () => void;
}) {
  const { result } = props;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-paper-2 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="cool">使用模型 {formatVendorHumanName(result.vendor_used)}</Badge>
        <Badge variant="secondary">
          耗时 <span className="measured">{result.latency_ms} ms</span>
        </Badge>
        <Badge variant="outline">
          Token 用量{" "}
          <span className="measured">
            {result.usage.input_tokens} / {result.usage.output_tokens}
          </span>
        </Badge>
        <Badge variant="outline">
          成本{" "}
          <span className="measured">
            {result.cost.currency} {result.cost.amount.toFixed(5)}
          </span>
        </Badge>
        {result.cache_hit && (
          <Badge variant="ok">
            服务端缓存命中
            {result.expires_at_ms
              ? ` · 有效期至 ${formatCacheExpiryTimestamp(result.expires_at_ms)}`
              : ""}
          </Badge>
        )}
      </div>
      <Button type="button" variant="outline" size="xs" onClick={props.onClear}>
        <Trash2 aria-hidden="true" className="size-3" />
        清空译文
      </Button>
    </div>
  );
}

function TranslationResultTable(props: {
  result: TranslationTestResponse | null;
  activePostTitle?: string;
  cleanedUnits: readonly CanonicalUnit[];
}) {
  return (
    <div className="max-h-[420px] overflow-auto border-t border-rule">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-32">内容位置</TableHead>
            <TableHead>原文</TableHead>
            <TableHead>译制结果</TableHead>
            <TableHead className="w-56">译文质量校验</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(props.result?.results ?? []).map((row, idx) => {
            const matchedUnit = props.cleanedUnits.find((u) => u.unit_id === row.unit_id);
            const guardMessage = row.guard_reason
              ? formatTranslationGuardReasonMessage(row.guard_reason)
              : "";
            return (
              <TableRow key={row.unit_id}>
                <TableCell className="align-top text-xs font-medium text-ink">
                  {formatUnitHumanLabel(row.unit_id, matchedUnit?.unit_kind, idx)}
                </TableCell>
                <TableCell className="max-w-[300px] align-top text-xs whitespace-pre-wrap text-ink-2">
                  {row.source_text}
                </TableCell>
                <TableCell className="max-w-[360px] align-top text-xs whitespace-pre-wrap text-ink">
                  {row.translated_text}
                </TableCell>
                <TableCell className="align-top text-xs">
                  <Badge variant={row.sanity_passed ? "ok" : "destructive"}>
                    {row.sanity_passed ? "数字与语义正常" : "校验未通过"}
                  </Badge>
                  {guardMessage && <div className="mt-1 text-[11px] text-bad">{guardMessage}</div>}
                </TableCell>
              </TableRow>
            );
          })}
          {!props.result && (
            <TableRow>
              <TableCell colSpan={4} className="py-8 text-center text-xs text-ink-muted">
                {props.activePostTitle
                  ? `当前调试贴文「${props.activePostTitle}」，点击「开始译制」查看逐条对照与质量校验结果。`
                  : "请先在顶部选择一篇调试贴文。"}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

export function TranslationTab({
  llmVendors,
  activeTranslatorPrompt,
  onOpenPromptSheet,
  targetLang: controlledTargetLang,
  onTargetLangChange,
  running: externalRunning,
  externalErrMsg,
  onExecuteTranslate,
  onClearExternalError,
}: TranslationTabProps) {
  const { draft, updateDraft, activeAccount, activePost } = useWorkbench();
  const [selectedVendorId, setSelectedVendorId] = useState<string>("AUTO");
  const [sourceLang, setSourceLang] = useState<string>(activePost?.detectedSourceLang ?? "en-US");
  const [localTargetLang, setLocalTargetLang] = useState<TargetLanguageCode>(
    activeAccount.iosPrefs.language_prefs.target_lang,
  );
  const [localRunning, setLocalRunning] = useState(false);
  const [localErrMsg, setLocalErrMsg] = useState<string | null>(null);

  const targetLang = controlledTargetLang ?? localTargetLang;
  const setTargetLang = (next: TargetLanguageCode) => {
    setLocalTargetLang(next);
    onTargetLangChange?.(next);
  };

  const activePostId = activePost?.postId ?? "";
  const cacheKey = activePostId ? makePostTargetLangKey(activePostId, targetLang) : "";
  const detectedSourceLang = activePost?.detectedSourceLang;
  useEffect(() => {
    if (!activePostId) {
      return;
    }
    setLocalErrMsg(null);
    if (detectedSourceLang) {
      setSourceLang(detectedSourceLang);
    }
  }, [activePostId, detectedSourceLang]);

  const result = cacheKey ? (draft.translationResultsByPostId[cacheKey] ?? null) : null;
  const running = externalRunning ?? localRunning;
  const errMsg = externalErrMsg ?? localErrMsg;

  const sourceLangOptions: readonly string[] = TARGET_LANGUAGES.includes(
    sourceLang as TargetLanguageCode,
  )
    ? TARGET_LANGUAGES
    : [sourceLang, ...TARGET_LANGUAGES];

  const handleRunTranslate = async () => {
    if (!activePost || !cacheKey) {
      return;
    }
    const items = activePost.cleanedUnits
      .filter((u) => u.clean_text.trim().length > 0)
      .slice(0, 20)
      .map((u) => ({ unit_id: u.unit_id, clean_text: u.clean_text }));
    if (items.length === 0) {
      return;
    }
    const payload: Parameters<typeof apiRunTranslationTest>[0] = {
      post_id: activePost.postId,
      region_code: activeAccount.homeRegion,
      source_lang: sourceLang,
      target_lang: targetLang,
      items,
      use_cache: true,
      force_refresh: Boolean(result),
    };
    if (selectedVendorId !== "AUTO") {
      payload.vendor_id = selectedVendorId;
    }
    if (activeTranslatorPrompt.trim()) {
      payload.custom_system_prompt = activeTranslatorPrompt;
    }
    if (onExecuteTranslate) {
      await onExecuteTranslate(cacheKey, payload);
      return;
    }
    setLocalRunning(true);
    setLocalErrMsg(null);
    try {
      const res = await apiRunTranslationTest(payload);
      updateDraft((prev) => ({
        ...prev,
        translationResultsByPostId: {
          ...prev.translationResultsByPostId,
          [cacheKey]: res,
        },
      }));
    } catch (err) {
      setLocalErrMsg(formatClientError(err, "跨语种译制请求失败"));
    } finally {
      setLocalRunning(false);
    }
  };

  const handleClearTranslations = () => {
    setLocalErrMsg(null);
    if (cacheKey) {
      onClearExternalError?.(cacheKey);
    }
    updateDraft((prev) => {
      if (!cacheKey) {
        return prev;
      }
      const nextMap = { ...prev.translationResultsByPostId };
      delete nextMap[cacheKey];
      return { ...prev, translationResultsByPostId: nextMap };
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Languages className="size-4 text-primary" />
            跨语种口语译制
          </CardTitle>
          <Button type="button" variant="outline" size="sm" onClick={onOpenPromptSheet}>
            <SlidersHorizontal className="mr-1.5 size-3.5" />
            翻译提示词版本
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {errMsg && (
          <Alert variant="destructive">
            <AlertTitle>译制请求异常</AlertTitle>
            <AlertDescription>{errMsg}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-rule bg-paper-2/60 px-3.5 py-2 text-xs">
          {sourceLang === targetLang ? (
            <span className="text-ink-2">
              当前原文与目标语种均为{" "}
              <strong className="text-ink">{formatLanguageLabel(targetLang)}</strong>
              ，正式生成时将走同语种原样免译路径；如需测试跨语种翻译效果，请在下方切换不同的原文或目标语种。
            </span>
          ) : (
            <span className="text-ink-2">
              跨语种调试路径：
              <strong className="text-ink">
                {formatLanguageLabel(sourceLang)} → {formatLanguageLabel(targetLang)}
              </strong>
              （自动执行译制并核验语义极性与合规性）。
            </span>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-12">
          <div className="space-y-1.5 sm:col-span-5">
            <Label>选用大模型</Label>
            <Select value={selectedVendorId} onValueChange={setSelectedVendorId}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="AUTO">
                  按区域自动分配（{REGION_LABELS[activeAccount.homeRegion]}）
                </SelectItem>
                {llmVendors.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    {v.display_name}（{v.model_id}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label>原文语种</Label>
            <Select value={sourceLang} onValueChange={setSourceLang}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {sourceLangOptions.map((code) => (
                  <SelectItem key={code} value={code}>
                    {formatLanguageLabel(code)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label>目标语种</Label>
            <Select
              value={targetLang}
              onValueChange={(v) => setTargetLang(v as TargetLanguageCode)}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {TARGET_LANGUAGES.map((l) => (
                  <SelectItem key={l} value={l}>
                    {LANGUAGE_LABELS[l]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-end sm:col-span-3">
            <Button
              type="button"
              className="w-full"
              disabled={running || !activePost}
              onClick={() => {
                void handleRunTranslate();
              }}
            >
              <Play aria-hidden="true" className="size-3.5" />
              {running ? "译制中…" : "开始译制"}
            </Button>
          </div>
        </div>

        {result && (
          <TranslationResultSummaryBar result={result} onClear={handleClearTranslations} />
        )}

        <TranslationResultTable
          result={result}
          activePostTitle={activePost?.title}
          cleanedUnits={activePost?.cleanedUnits ?? []}
        />

        <div className="grid gap-3 rounded-md bg-paper-2 p-3.5 sm:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="trans-score">译制自然度与准确度评分（1 至 5 分）</Label>
            <Input
              id="trans-score"
              type="number"
              min={1}
              max={5}
              value={draft.translationHumanScore}
              onChange={(e) =>
                updateDraft((prev) => ({
                  ...prev,
                  translationHumanScore: Math.min(5, Math.max(1, Number(e.target.value) || 4)),
                }))
              }
            />
          </div>
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="trans-notes">译制质量评估备注</Label>
            <Textarea
              id="trans-notes"
              rows={2}
              value={draft.translationNotes}
              onChange={(e) =>
                updateDraft((prev) => ({ ...prev, translationNotes: e.target.value }))
              }
              placeholder="记录专业术语口语化表现、数字还原准确度或句式节奏观察…"
            />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
