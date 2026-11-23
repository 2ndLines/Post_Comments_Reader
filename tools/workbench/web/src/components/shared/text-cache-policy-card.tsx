import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetchTextCachePolicy, apiUpdateTextCachePolicy } from "@/lib/api-client";
import { formatClientError } from "@/lib/formatters";
import type { TextCachePolicyResponse } from "@/types/workbench";
import { Clock, Save } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export function formatCacheTtlShortLabel(ttlHours: number): string {
  if (ttlHours % 24 === 0) {
    return `${ttlHours / 24} 天（${ttlHours} 小时）`;
  }
  return `${ttlHours} 小时`;
}

export function formatCacheExpiryTimestamp(expiresAtMs?: number | null): string {
  if (!expiresAtMs) {
    return "";
  }
  return new Date(expiresAtMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function TextCachePolicyCard(props: {
  compact?: boolean;
  onPolicySaved?: (policy: TextCachePolicyResponse) => void;
}) {
  const [policy, setPolicy] = useState<TextCachePolicyResponse | null>(null);
  const [translationHoursInput, setTranslationHoursInput] = useState("168");
  const [scriptHoursInput, setScriptHoursInput] = useState("168");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadPolicy = useCallback(async () => {
    try {
      const next = await apiFetchTextCachePolicy();
      setPolicy(next);
      setTranslationHoursInput(String(next.translation_ttl_hours));
      setScriptHoursInput(String(next.script_ttl_hours));
    } catch {
      // ignore initial offline load
    }
  }, []);

  useEffect(() => {
    void loadPolicy();
  }, [loadPolicy]);

  const handleSave = async () => {
    const transHours = Math.min(
      8760,
      Math.max(1, Math.round(Number(translationHoursInput) || 168)),
    );
    const scriptHours = Math.min(8760, Math.max(1, Math.round(Number(scriptHoursInput) || 168)));
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiUpdateTextCachePolicy({
        translation_ttl_hours: transHours,
        script_ttl_hours: scriptHours,
      });
      setPolicy(res.policy);
      setTranslationHoursInput(String(res.policy.translation_ttl_hours));
      setScriptHoursInput(String(res.policy.script_ttl_hours));
      props.onPolicySaved?.(res.policy);
      setFeedback({
        kind: "ok",
        text: `已更新缓存有效期：译文 ${formatCacheTtlShortLabel(res.policy.translation_ttl_hours)}，脚本 ${formatCacheTtlShortLabel(res.policy.script_ttl_hours)}。`,
      });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: formatClientError(err, "保存缓存有效期失败"),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className={props.compact ? "border-rule bg-paper-2/40 shadow-none" : undefined}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Clock aria-hidden="true" className="size-4 text-cool" />
              译文与朗读脚本服务端缓存有效期
            </CardTitle>
            <CardDescription>
              服务端按「原文贴文 + 目标语言 + 提示词版本」自动持久化译文与脚本缓存，默认有效期 7
              天（168 小时）。
            </CardDescription>
          </div>
          {policy && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <Badge variant="outline" className="measured">
                已缓存译文 {policy.translation_entry_count} 组
              </Badge>
              <Badge variant="outline" className="measured">
                已缓存脚本 {policy.script_entry_count} 份
              </Badge>
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {feedback && (
          <Alert variant={feedback.kind === "err" ? "destructive" : "default"}>
            <AlertTitle>{feedback.kind === "err" ? "设置失败" : "有效期已更新"}</AlertTitle>
            <AlertDescription>{feedback.text}</AlertDescription>
          </Alert>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="trans-ttl-hours">译文缓存有效期（小时）</Label>
            <Input
              id="trans-ttl-hours"
              type="number"
              min={1}
              max={8760}
              value={translationHoursInput}
              onChange={(e) => setTranslationHoursInput(e.target.value)}
              className="measured text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="script-ttl-hours">朗读脚本缓存有效期（小时）</Label>
            <Input
              id="script-ttl-hours"
              type="number"
              min={1}
              max={8760}
              value={scriptHoursInput}
              onChange={(e) => setScriptHoursInput(e.target.value)}
              className="measured text-xs"
            />
          </div>
          <div className="flex items-end gap-2">
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
              <Save aria-hidden="true" className="mr-1.5 size-3.5" />
              {saving ? "保存中…" : "保存有效期"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => {
                setTranslationHoursInput("168");
                setScriptHoursInput("168");
              }}
            >
              恢复 7 天
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
