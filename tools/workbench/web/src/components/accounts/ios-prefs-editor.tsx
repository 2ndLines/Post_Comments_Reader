import { AppleSegmented } from "@/components/shared/apple-segmented";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useWorkbench } from "@/context/workbench-context";
import { WorkbenchApiError, apiDeleteUser, apiEraseAccount, apiUpdateUser } from "@/lib/api-client";
import { formatQuotaMs } from "@/lib/formatters";
import {
  CACHE_DOMAIN_LABELS,
  DENSITY_TIER_LABELS,
  DIRECTOR_MODE_LABELS,
  LANGUAGE_LABELS,
  PER_POST_OVERRIDE_LABELS,
  REGION_LABELS,
  TIER_LABELS,
  VIDEO_MODE_LABELS,
} from "@/lib/ui-labels";
import {
  CACHE_DOMAINS,
  type CacheDomain,
  DENSITY_TIERS,
  DIRECTOR_MODES,
  type DensityTier,
  type DirectorMode,
  PER_POST_OVERRIDES,
  type PerPostOverride,
  REGION_CODES,
  type RegionCode,
  SUBSCRIPTION_TIERS,
  type SubscriptionTier,
  TARGET_LANGUAGES,
  type TargetLanguageCode,
  type UserIosPrefs,
  VIDEO_CHAPTER_MODES,
  type VideoChapterMode,
} from "@/types/workbench";
import { ChevronDown, LogOut, RotateCcw, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

type PrefsSectionKey = "quota" | "lang_director" | "video_cursor" | "erasure";

const PREFS_SECTION_OPTIONS: ReadonlyArray<{ value: PrefsSectionKey; label: string }> = [
  { value: "quota", label: "配额与档位" },
  { value: "lang_director", label: "语言与导播偏好" },
  { value: "video_cursor", label: "视频与断点游标" },
  { value: "erasure", label: "合规擦除" },
];

const QUOTA_QUICK_PRESETS: ReadonlyArray<{ label: string; quotaMs: number }> = [
  { label: "0 秒（测耗尽拦截）", quotaMs: 0 },
  { label: "5 秒（测中途转离线）", quotaMs: 5_000 },
  { label: "30 分钟（免费版）", quotaMs: 1_800_000 },
  { label: "10 小时（进阶版）", quotaMs: 36_000_000 },
  { label: "40 小时（专业版）", quotaMs: 144_000_000 },
];

function formatUserPatchError(err: unknown, fallback: string): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : fallback;
}

function DeleteCurrentAccountDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  username: string;
  email: string;
  saving: boolean;
  disabled: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>确认永久删除测试账号</DialogTitle>
          <DialogDescription>
            将永久移除账号 {props.username}（{props.email}
            ）及其配额记录与私有隔离数据，默认预置测试账号不受影响。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={props.saving}
            onClick={() => props.onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={props.saving || props.disabled}
            onClick={props.onConfirm}
          >
            {props.saving ? "正在删除…" : "确认永久删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PassthroughLangCollapsible(props: {
  selectedLangs: readonly TargetLanguageCode[];
  onToggle: (lang: TargetLanguageCode, checked: boolean) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="overflow-hidden rounded-[8px] border border-rule bg-paper-2/50"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-paper-2"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-ink-2">同语种免译直读白名单</span>
            {props.selectedLangs.length === 0 ? (
              <span className="text-[11px] text-ink-muted">未选择额外语种</span>
            ) : (
              props.selectedLangs.map((lang) => (
                <Badge key={lang} variant="secondary" className="text-[10px]">
                  {LANGUAGE_LABELS[lang]}
                </Badge>
              ))
            )}
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
            {open ? "收起" : "展开编辑"}
            <ChevronDown
              aria-hidden="true"
              className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </span>
        </button>
      </CollapsibleTrigger>

      <CollapsibleContent className="border-t border-rule p-3">
        <div className="flex flex-wrap gap-3">
          {TARGET_LANGUAGES.map((lang) => {
            const isChecked = props.selectedLangs.includes(lang);
            const checkboxId = `pt-lang-${lang}`;
            return (
              <div key={lang} className="flex items-center gap-1.5 text-xs">
                <Checkbox
                  id={checkboxId}
                  checked={isChecked}
                  onCheckedChange={(checked) => {
                    props.onToggle(lang, checked === true);
                  }}
                />
                <Label htmlFor={checkboxId} className="cursor-pointer text-xs">
                  {LANGUAGE_LABELS[lang]}
                </Label>
              </div>
            );
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function IosPrefsEditor() {
  const { activeAccount, upsertUserInState, refreshUsers, logoutUserSession, removeUserFromState } =
    useWorkbench();
  const [activeTab, setActiveTab] = useState<PrefsSectionKey>("quota");
  const [region, setRegion] = useState<RegionCode>(activeAccount.homeRegion);
  const [tier, setTier] = useState<SubscriptionTier>(activeAccount.subscriptionTier);
  const [prefs, setPrefs] = useState<UserIosPrefs>(activeAccount.iosPrefs);
  const [customQuotaMs, setCustomQuotaMs] = useState<string>(
    String(activeAccount.remainingQuotaMs),
  );
  const [saving, setSaving] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const isLoggedIn = Boolean(activeAccount.session);
  const isDefaultBench = activeAccount.accountId === "usr_test_bench";

  useEffect(() => {
    setRegion(activeAccount.homeRegion);
    setTier(activeAccount.subscriptionTier);
    setPrefs(activeAccount.iosPrefs);
    setCustomQuotaMs(String(activeAccount.remainingQuotaMs));
    setStatusMsg(null);
  }, [activeAccount]);

  const applyPatch = async (patch: Parameters<typeof apiUpdateUser>[1], successSummary: string) => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const updated = await apiUpdateUser(activeAccount.accountId, patch);
      upsertUserInState(updated);
      setStatusMsg({ kind: "ok", text: successSummary });
    } catch (err) {
      setStatusMsg({ kind: "err", text: formatUserPatchError(err, "保存失败") });
    } finally {
      setSaving(false);
    }
  };

  const togglePassthroughLang = (lang: TargetLanguageCode, checked: boolean) => {
    setPrefs((prev) => {
      const set = new Set(prev.language_prefs.passthrough_langs);
      if (checked) {
        set.add(lang);
      } else {
        set.delete(lang);
      }
      return {
        ...prev,
        language_prefs: {
          ...prev.language_prefs,
          passthrough_langs: Array.from(set),
        },
      };
    });
  };

  const handleLogout = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      await logoutUserSession(activeAccount.accountId);
      setStatusMsg({
        kind: "ok",
        text: `已退出账号 ${activeAccount.username} 的登录状态。`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (isDefaultBench) {
      return;
    }
    setSaving(true);
    setStatusMsg(null);
    try {
      const deletedEmail = activeAccount.email;
      await apiDeleteUser(activeAccount.accountId);
      removeUserFromState(activeAccount.accountId);
      setDeleteDialogOpen(false);
      setStatusMsg({
        kind: "ok",
        text: `已永久删除测试账号 ${deletedEmail}。`,
      });
    } catch (err) {
      setStatusMsg({ kind: "err", text: formatUserPatchError(err, "删除账号失败") });
    } finally {
      setSaving(false);
    }
  };

  const handleErase = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      await apiEraseAccount(activeAccount);
      await refreshUsers();
      setStatusMsg({
        kind: "ok",
        text: `已完成账号 ${activeAccount.email} 的注销清理，配额记录、登录状态与私有隔离音频缓存均已清空。`,
      });
    } catch (err) {
      setStatusMsg({ kind: "err", text: formatUserPatchError(err, "注销擦除请求失败") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="apple-card-surface min-w-0 space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-3.5">
        <AppleSegmented
          layoutId="accounts-inspector-tab"
          ariaLabel="选中用户属性与偏好分段切换"
          value={activeTab}
          options={PREFS_SECTION_OPTIONS}
          onValueChange={setActiveTab}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving || !isLoggedIn}
            title={isLoggedIn ? "退出当前账号登录状态" : "当前账号处于未登录状态"}
            onClick={() => {
              void handleLogout();
            }}
          >
            <LogOut aria-hidden="true" className="size-3.5" />
            退出登录
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={saving}
            onClick={() => {
              void applyPatch(
                {
                  home_region: region,
                  subscription_tier: tier,
                  ios_prefs: prefs,
                },
                `已保存账号 ${activeAccount.username} 的区域、会员档位与客户端偏好设置。`,
              );
            }}
          >
            <Save aria-hidden="true" className="size-3.5" />
            保存设置
          </Button>
        </div>
      </div>

      {statusMsg && (
        <Alert variant={statusMsg.kind === "err" ? "destructive" : "default"}>
          <AlertTitle>{statusMsg.kind === "err" ? "设置更新异常" : "设置已生效"}</AlertTitle>
          <AlertDescription className="break-all">{statusMsg.text}</AlertDescription>
        </Alert>
      )}

      {activeTab === "quota" && (
        <div className="space-y-4">
          <div className="grid items-end gap-3 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label>所属区域</Label>
              <Select value={region} onValueChange={(v) => setRegion(v as RegionCode)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {REGION_CODES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {REGION_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>会员档位</Label>
              <Select value={tier} onValueChange={(v) => setTier(v as SubscriptionTier)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {SUBSCRIPTION_TIERS.map((t) => (
                    <SelectItem key={t} value={t}>
                      {TIER_LABELS[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="custom-quota-ms">自定义剩余配额（毫秒）</Label>
              <div className="flex gap-2">
                <Input
                  id="custom-quota-ms"
                  type="number"
                  min={0}
                  value={customQuotaMs}
                  onChange={(e) => setCustomQuotaMs(e.target.value)}
                  className="measured"
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => {
                    const parsedMs = Math.max(0, Number.parseInt(customQuotaMs, 10) || 0);
                    void applyPatch(
                      { set_remaining_quota_ms: parsedMs },
                      `已将剩余配额设为 ${formatQuotaMs(parsedMs)}。`,
                    );
                  }}
                >
                  设定
                </Button>
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-[8px] border border-rule bg-paper-2/60 p-3.5">
            <div className="text-xs font-medium text-ink-2">快捷配额与调用上限调试预设</div>
            <div className="flex flex-wrap items-center gap-2">
              {QUOTA_QUICK_PRESETS.map((preset) => (
                <Button
                  key={preset.quotaMs}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => {
                    setCustomQuotaMs(String(preset.quotaMs));
                    void applyPatch(
                      { set_remaining_quota_ms: preset.quotaMs },
                      `已切换配额预设：${preset.label}`,
                    );
                  }}
                >
                  {preset.label}
                </Button>
              ))}

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => {
                  void applyPatch({ reset_daily_calls: true }, "已重置该账号今日调用次数。");
                }}
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
                重置今日调用（{activeAccount.dailyCallsUsed}/{activeAccount.dailyLimit}）
              </Button>
            </div>
          </div>
        </div>
      )}

      {activeTab === "lang_director" && (
        <div className="space-y-5">
          <div className="space-y-3">
            <div className="text-xs font-semibold text-ink">播客导播偏好（高频）</div>
            <div className="grid items-end gap-3 md:grid-cols-3">
              <div className="space-y-1.5">
                <Label>节目播讲模式</Label>
                <Select
                  value={prefs.director_prefs.mode}
                  onValueChange={(v) =>
                    setPrefs((p) => ({
                      ...p,
                      director_prefs: { ...p.director_prefs, mode: v as DirectorMode },
                    }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {DIRECTOR_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {DIRECTOR_MODE_LABELS[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label title="深度详读仅专业版可用">内容详略程度</Label>
                <Select
                  value={prefs.director_prefs.density_tier}
                  onValueChange={(v) =>
                    setPrefs((p) => ({
                      ...p,
                      director_prefs: { ...p.director_prefs, density_tier: v as DensityTier },
                    }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {DENSITY_TIERS.map((d) => (
                      <SelectItem key={d} value={d}>
                        {DENSITY_TIER_LABELS[d]}
                        {d === "DEEP" ? "（专业版）" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>默认音频缓存方式</Label>
                <Select
                  value={prefs.default_cache_domain}
                  onValueChange={(v) =>
                    setPrefs((p) => ({ ...p, default_cache_domain: v as CacheDomain }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {CACHE_DOMAINS.map((c) => (
                      <SelectItem key={c} value={c}>
                        {CACHE_DOMAIN_LABELS[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex items-center justify-between gap-2 rounded-[8px] bg-paper-2 px-3 py-2.5">
                <Label htmlFor="sw-op" className="text-xs leading-snug">
                  帖主正文必读
                </Label>
                <Switch
                  id="sw-op"
                  checked={prefs.director_prefs.op_must_read}
                  onCheckedChange={(v) =>
                    setPrefs((p) => ({
                      ...p,
                      director_prefs: { ...p.director_prefs, op_must_read: v },
                    }))
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-[8px] bg-paper-2 px-3 py-2.5">
                <Label htmlFor="sw-pitfall" className="text-xs leading-snug">
                  避坑提醒优先播报
                </Label>
                <Switch
                  id="sw-pitfall"
                  checked={prefs.director_prefs.pitfall_boost}
                  onCheckedChange={(v) =>
                    setPrefs((p) => ({
                      ...p,
                      director_prefs: { ...p.director_prefs, pitfall_boost: v },
                    }))
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-[8px] bg-paper-2 px-3 py-2.5">
                <Label htmlFor="sw-lowinfo" className="text-xs leading-snug">
                  过滤低信息量评论
                </Label>
                <Switch
                  id="sw-lowinfo"
                  checked={prefs.director_prefs.filter_low_info}
                  onCheckedChange={(v) =>
                    setPrefs((p) => ({
                      ...p,
                      director_prefs: { ...p.director_prefs, filter_low_info: v },
                    }))
                  }
                />
              </div>
            </div>
          </div>

          <Separator />

          <div className="space-y-3">
            <div className="text-xs font-semibold text-ink">语言与译制偏好</div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label>目标播报语种</Label>
                <Select
                  value={prefs.language_prefs.target_lang}
                  onValueChange={(v) =>
                    setPrefs((p) => ({
                      ...p,
                      language_prefs: {
                        ...p.language_prefs,
                        target_lang: v as TargetLanguageCode,
                      },
                    }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {TARGET_LANGUAGES.map((lang) => (
                      <SelectItem key={lang} value={lang}>
                        {LANGUAGE_LABELS[lang]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>单帖播报方式</Label>
                <Select
                  value={prefs.language_prefs.per_post_override}
                  onValueChange={(v) =>
                    setPrefs((p) => ({
                      ...p,
                      language_prefs: {
                        ...p.language_prefs,
                        per_post_override: v as PerPostOverride,
                      },
                    }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {PER_POST_OVERRIDES.map((ov) => (
                      <SelectItem key={ov} value={ov}>
                        {PER_POST_OVERRIDE_LABELS[ov]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <PassthroughLangCollapsible
              selectedLangs={prefs.language_prefs.passthrough_langs}
              onToggle={togglePassthroughLang}
            />
          </div>
        </div>
      )}

      {activeTab === "video_cursor" && (
        <div className="space-y-4">
          <div className="grid items-end gap-3 md:grid-cols-4">
            <div className="flex h-9 items-center justify-between gap-2 rounded-[8px] bg-paper-2 px-3">
              <Label htmlFor="sw-has-video" className="text-xs">
                包含视频内容
              </Label>
              <Switch
                id="sw-has-video"
                checked={prefs.video_chapter.has_video}
                onCheckedChange={(v) =>
                  setPrefs((p) => ({
                    ...p,
                    video_chapter: { ...p.video_chapter, has_video: v },
                  }))
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label>视频声音处理方式</Label>
              <Select
                value={prefs.video_chapter.video_chapter_mode}
                onValueChange={(v) =>
                  setPrefs((p) => ({
                    ...p,
                    video_chapter: {
                      ...p.video_chapter,
                      video_chapter_mode: v as VideoChapterMode,
                    },
                  }))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {VIDEO_CHAPTER_MODES.map((m) => (
                    <SelectItem key={m} value={m}>
                      {VIDEO_MODE_LABELS[m]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="inp-tau">回复关系识别阈值</Label>
              <Input
                id="inp-tau"
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={prefs.tau_lineage}
                onChange={(e) =>
                  setPrefs((p) => ({
                    ...p,
                    tau_lineage: Math.min(
                      1,
                      Math.max(0, Number.parseFloat(e.target.value) || 0.85),
                    ),
                  }))
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="inp-cbatch">单批抓取评论条数</Label>
              <Input
                id="inp-cbatch"
                type="number"
                min={10}
                max={200}
                value={prefs.c_batch_comments}
                onChange={(e) =>
                  setPrefs((p) => ({
                    ...p,
                    c_batch_comments: Math.min(
                      200,
                      Math.max(1, Number.parseInt(e.target.value, 10) || 70),
                    ),
                  }))
                }
              />
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="inp-audio-lang">视频原声音轨语种</Label>
              <Input
                id="inp-audio-lang"
                placeholder="留空表示未识别"
                value={prefs.video_chapter.detected_audio_lang ?? ""}
                onChange={(e) =>
                  setPrefs((p) => ({
                    ...p,
                    video_chapter: {
                      ...p.video_chapter,
                      detected_audio_lang: e.target.value.trim() || null,
                    },
                  }))
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="inp-resume-task">断点续播任务编号</Label>
              <Input
                id="inp-resume-task"
                placeholder="留空表示新开播报任务"
                value={prefs.resume_cursor.ephemeral_task_id ?? ""}
                onChange={(e) =>
                  setPrefs((p) => ({
                    ...p,
                    resume_cursor: {
                      ...p.resume_cursor,
                      ephemeral_task_id: e.target.value.trim() || null,
                    },
                  }))
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="inp-resume-seq">已播完语句序号</Label>
              <Input
                id="inp-resume-seq"
                type="number"
                min={0}
                value={prefs.resume_cursor.last_ack_utterance_seq}
                onChange={(e) =>
                  setPrefs((p) => ({
                    ...p,
                    resume_cursor: {
                      ...p.resume_cursor,
                      last_ack_utterance_seq: Math.max(0, Number.parseInt(e.target.value, 10) || 0),
                    },
                  }))
                }
              />
            </div>
          </div>
        </div>
      )}

      {activeTab === "erasure" && (
        <div className="space-y-3">
          <div className="rounded-[10px] border border-bad/25 bg-bad-soft/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-sm font-medium text-bad">
                  合规擦除：注销并清空配额与私密数据
                </div>
                <p className="text-xs leading-relaxed text-ink-2">
                  模拟终端用户发起合规注销，立即清空账号（{activeAccount.email}
                  ）的配额记录、登录态与全部私有隔离音频缓存（账号标记为已注销）。
                </p>
              </div>

              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={saving}
                onClick={() => {
                  void handleErase();
                }}
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
                执行合规注销擦除
              </Button>
            </div>
          </div>

          <div className="rounded-[10px] border border-rule bg-paper-2/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-sm font-medium text-ink">永久移除测试账号</div>
                <p className="text-xs leading-relaxed text-ink-muted">
                  {isDefaultBench
                    ? "默认预置测试账号受系统保护，不支持永久移除。"
                    : `从本地测试台架彻底删除账号 ${activeAccount.email} 及其全部关联记录。`}
                </p>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || isDefaultBench}
                onClick={() => setDeleteDialogOpen(true)}
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
                永久删除账号
              </Button>
            </div>
          </div>
        </div>
      )}

      <DeleteCurrentAccountDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        username={activeAccount.username}
        email={activeAccount.email}
        saving={saving}
        disabled={isDefaultBench}
        onConfirm={() => {
          void handleConfirmDeleteAccount();
        }}
      />
    </section>
  );
}
