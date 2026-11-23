import { GroupedSection, ListRow } from '@/components/ios/grouped-list';
import { SettingsPage } from '@/components/ios/settings-frame';
import { SubscriptionPage } from '@/components/ios/subscription-page';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  HELP_FAQ,
  PLAYBACK_RATES,
  RUNTIME_PARAMS,
  SETTINGS_DOCUMENTS,
  TARGET_LANG_OPTIONS,
  formatPlaybackRate
} from '@/data/fixtures';
import { cn } from '@/lib/utils';
import type { PrototypeStore } from '@/state/store';
import type {
  AppPreferences,
  AppearanceMode,
  PrototypeAppState,
  SettingsPageId,
  TargetLanguageCode
} from '@/types/contracts';
import {
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  CircleHelp,
  CreditCard,
  FileText,
  Globe,
  HardDrive,
  Headphones,
  Info,
  Lock,
  Palette,
  Scale,
  ShieldCheck,
  UserRound
} from 'lucide-react';
import { type ReactNode, useState } from 'react';

const APPEARANCE_LABELS: Readonly<Record<AppearanceMode, string>> = {
  SYSTEM: '跟随系统',
  LIGHT: '浅色',
  DARK: '深色'
};

const APP_VERSION_LABEL = '2.6.0 (1)';

function langLabel(code: TargetLanguageCode): string {
  return TARGET_LANG_OPTIONS.find((o) => o.code === code)?.label ?? code;
}

/** Single-colour row icon: no tile, no per-row colour. */
function RowIcon({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-foreground"
    >
      {children}
    </span>
  );
}

function ToggleRow({
  label,
  checked,
  disabled,
  onChange
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (next: boolean) => void;
}): ReactNode {
  return (
    <ListRow
      label={label}
      trailing={
        <Switch
          checked={checked}
          aria-label={label}
          {...(disabled ? { disabled } : {})}
          onCheckedChange={onChange}
        />
      }
    />
  );
}

function CheckRow({
  label,
  caption,
  checked,
  onClick
}: {
  readonly label: string;
  readonly caption?: string;
  readonly checked: boolean;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <ListRow
      label={label}
      {...(caption ? { value: caption } : {})}
      onClick={onClick}
      trailing={
        <span className="inline-flex h-[17px] w-[17px] items-center justify-center text-primary">
          {checked ? <Check size={17} strokeWidth={2.2} aria-label="已选择" role="img" /> : null}
        </span>
      }
    />
  );
}

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

function AccountSummary({ state, store }: Props): ReactNode {
  const method = state.signInMethod === 'APPLE' ? 'Apple 账号' : '邮箱账号';
  return (
    <button
      type="button"
      data-slot="account-summary"
      onClick={() => store.setSettingsPage('ACCOUNT')}
      className="flex min-h-[72px] w-full items-center gap-3.5 rounded-[24px] bg-card px-4 py-3 text-left touch-manipulation transition-colors cursor-pointer hover:bg-card/90 active:bg-secondary/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary"
      >
        <UserRound size={24} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[17px] leading-[22px] font-semibold text-foreground">
          {method}
        </span>
        <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-muted-foreground">
          {state.subscriptionTier}
        </span>
      </span>
      <ChevronLeft
        size={17}
        strokeWidth={1.75}
        className="shrink-0 rotate-180 text-muted-foreground/75"
        aria-hidden="true"
      />
    </button>
  );
}

function RootPage({ state, store }: Props): ReactNode {
  const go = (page: SettingsPageId) => () => store.setSettingsPage(page);
  const openDoc = (doc: { title: string; url: string }) => () =>
    store.openDocumentInAppBrowser(doc);

  return (
    <ScrollArea className="min-h-0 flex-1 px-4 pt-[58px] pb-[176px] space-y-5">
      <div className="pt-1">
        <h1 className="text-large-title text-foreground">设置</h1>
      </div>

      <AccountSummary state={state} store={store} />

      <GroupedSection footer="App 语言在系统设置中为每个 App 单独指定。">
        <ListRow
          label="播报设置"
          value={langLabel(state.targetLang)}
          onClick={go('PLAYBACK')}
          leading={
            <RowIcon>
              <Headphones size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="App 通知"
          onClick={go('NOTIFICATIONS')}
          leading={
            <RowIcon>
              <Bell size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="App 语言"
          value="简体中文"
          onClick={() => store.openSystemHandoffForDemo('系统设置')}
          leading={
            <RowIcon>
              <Globe size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="外观"
          value={APPEARANCE_LABELS[state.appearance]}
          onClick={go('APPEARANCE')}
          leading={
            <RowIcon>
              <Palette size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
      </GroupedSection>

      <GroupedSection>
        <ListRow
          label="App 存储管理"
          value={`${state.audioCacheUsedMb} MB`}
          onClick={go('STORAGE')}
          leading={
            <RowIcon>
              <HardDrive size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="安全与访问"
          onClick={go('SECURITY')}
          leading={
            <RowIcon>
              <ShieldCheck size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="订阅管理"
          value={state.subscriptionTier}
          onClick={go('SUBSCRIPTION')}
          leading={
            <RowIcon>
              <CreditCard size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
      </GroupedSection>

      <GroupedSection>
        <ListRow
          label="帮助中心"
          onClick={go('HELP')}
          leading={
            <RowIcon>
              <CircleHelp size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="服务条款"
          onClick={openDoc(SETTINGS_DOCUMENTS.terms)}
          leading={
            <RowIcon>
              <FileText size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="隐私政策"
          onClick={openDoc(SETTINGS_DOCUMENTS.privacy)}
          leading={
            <RowIcon>
              <Lock size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
        <ListRow
          label="法律声明"
          onClick={openDoc(SETTINGS_DOCUMENTS.legal)}
          leading={
            <RowIcon>
              <Scale size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
      </GroupedSection>

      <GroupedSection>
        <ListRow
          label="关于"
          value={APP_VERSION_LABEL}
          leading={
            <RowIcon>
              <Info size={20} strokeWidth={1.75} />
            </RowIcon>
          }
        />
      </GroupedSection>
    </ScrollArea>
  );
}

function AccountPage({ state, store }: Props): ReactNode {
  return (
    <SettingsPage
      title="账号"
      store={store}
      bottom={
        <GroupedSection>
          <ListRow label="退出登录" onClick={() => store.openHighRiskDialog('SIGN_OUT')} />
          <ListRow
            label="注销账号"
            destructive
            onClick={() => store.openHighRiskDialog('ACCOUNT_ERASURE')}
          />
        </GroupedSection>
      }
    >
      <GroupedSection>
        <ListRow
          label="登录方式"
          value={state.signInMethod === 'APPLE' ? '通过 Apple 登录' : '邮箱验证码'}
        />
        <ListRow
          label="订阅方案"
          value={state.subscriptionTier}
          onClick={() => store.setSettingsPage('SUBSCRIPTION')}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

/**
 * Expandable language list shared by "播报语言" (pick one, collapses after picking)
 * and "免译语言" (pick several, stays open), so both look and behave the same way.
 */
function LanguageDisclosure({
  label,
  value,
  footer,
  isChecked,
  onPick,
  closeOnPick
}: {
  readonly label: string;
  readonly value: string;
  readonly footer: string;
  readonly isChecked: (code: TargetLanguageCode) => boolean;
  readonly onPick: (code: TargetLanguageCode) => void;
  readonly closeOnPick: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <GroupedSection footer={footer}>
      <ListRow
        label={label}
        value={value}
        onClick={() => setOpen((v) => !v)}
        ariaLabel={label}
        trailing={
          <ChevronDown
            size={17}
            strokeWidth={1.75}
            aria-hidden="true"
            className={cn(
              'text-muted-foreground/75 transition-transform duration-200 ease-out',
              open && 'rotate-180'
            )}
          />
        }
      />
      {open
        ? TARGET_LANG_OPTIONS.map((opt) => (
            <CheckRow
              key={opt.code}
              label={opt.label}
              {...(opt.tierLabel === 'TIER_2' ? { caption: '标准音色' } : {})}
              checked={isChecked(opt.code)}
              onClick={() => {
                onPick(opt.code);
                if (closeOnPick) setOpen(false);
              }}
            />
          ))
        : null}
    </GroupedSection>
  );
}

function PlaybackPage({ state, store }: Props): ReactNode {
  const setPref =
    <K extends keyof AppPreferences>(key: K) =>
    (value: AppPreferences[K]) =>
      store.setAppPreference(key, value);

  return (
    <SettingsPage title="播报设置" store={store}>
      <LanguageDisclosure
        label="播报语言"
        value={langLabel(state.targetLang)}
        footer="外语帖子会译成这个语言播报。"
        isChecked={(code) => state.targetLang === code}
        onPick={(code) => store.setTargetLanguage(code)}
        closeOnPick
      />

      <LanguageDisclosure
        label="免译语言"
        value={`已选 ${state.passthroughLangs.length} 种`}
        footer="命中的帖子直接朗读原文，不翻译。"
        isChecked={(code) => state.passthroughLangs.includes(code)}
        onPick={(code) => store.togglePassthroughLanguage(code)}
        closeOnPick={false}
      />

      <GroupedSection title="播放" footer="倍速播放不额外计时。">
        <ListRow label="默认播放倍速">
          <Tabs
            value={String(state.playbackRate)}
            onValueChange={(val) =>
              store.setPlaybackRate(Number(val) as PrototypeAppState['playbackRate'])
            }
          >
            <TabsList className="mt-2 grid-cols-4">
              {PLAYBACK_RATES.map((rate) => (
                <TabsTrigger key={rate} value={String(rate)}>
                  {formatPlaybackRate(rate)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </ListRow>
        <ToggleRow
          label="连续播放"
          checked={state.appPrefs.isAutoPlayNextEnabled}
          onChange={setPref('isAutoPlayNextEnabled')}
        />
      </GroupedSection>

      <GroupedSection footer="降级提示音和额度到期提示音始终保留。">
        <ToggleRow
          label="操作提示音"
          checked={state.appPrefs.isEarconEnabled}
          onChange={setPref('isEarconEnabled')}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

function NotificationsPage({ state, store }: Props): ReactNode {
  const prefs = state.appPrefs;
  const setPref =
    <K extends keyof AppPreferences>(key: K) =>
    (value: AppPreferences[K]) =>
      store.setAppPreference(key, value);

  return (
    <SettingsPage title="App 通知" store={store}>
      <GroupedSection footer="系统通知权限在系统设置中管理。">
        <ListRow
          label="系统通知权限"
          value="已允许"
          onClick={() => store.openSystemHandoffForDemo('系统设置')}
        />
      </GroupedSection>

      <GroupedSection title="提醒" footer="通知内容遵循锁屏隐私模式，开启后不会显示帖子标题。">
        <ToggleRow
          label="帖子准备完成"
          checked={prefs.notifyFetchReady}
          onChange={setPref('notifyFetchReady')}
        />
        <ToggleRow
          label="站点登录失效"
          checked={prefs.notifySiteLoginExpired}
          onChange={setPref('notifySiteLoginExpired')}
        />
        <ToggleRow
          label="订阅到期与续费"
          checked={prefs.notifySubscriptionReminder}
          onChange={setPref('notifySubscriptionReminder')}
        />
        <ToggleRow
          label="产品公告"
          checked={prefs.notifyAnnouncements}
          onChange={setPref('notifyAnnouncements')}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

function AppearancePage({ state, store }: Props): ReactNode {
  const modes: readonly AppearanceMode[] = ['SYSTEM', 'LIGHT', 'DARK'];
  return (
    <SettingsPage title="外观" store={store}>
      <GroupedSection title="主题" footer="选择“跟随系统”时，会随系统的浅色与深色模式切换。">
        {modes.map((mode) => (
          <CheckRow
            key={mode}
            label={APPEARANCE_LABELS[mode]}
            checked={state.appearance === mode}
            onClick={() => store.setAppearance(mode)}
          />
        ))}
      </GroupedSection>
    </SettingsPage>
  );
}

function StoragePage({ state, store }: Props): ReactNode {
  const cachePct = Math.min(
    100,
    Math.round((state.audioCacheUsedMb / Math.max(1, RUNTIME_PARAMS.audioCacheMaxMb)) * 100)
  );
  const diskPct = Math.min(
    100,
    Math.round((state.totalDiskUsedMb / Math.max(1, RUNTIME_PARAMS.dTotalMaxMb)) * 100)
  );

  return (
    <SettingsPage title="App 存储管理" store={store}>
      <GroupedSection footer="听过的音频缓存在本机，复听不额外计时。超出上限时，先清理最久没听的。">
        <ListRow
          label="音频缓存"
          value={`${state.audioCacheUsedMb} / ${RUNTIME_PARAMS.audioCacheMaxMb} MB`}
        >
          <Progress value={cachePct} aria-label="音频缓存用量" className="mt-2 h-1" />
        </ListRow>
        <ListRow
          label="本机总占用"
          value={`${state.totalDiskUsedMb} / ${RUNTIME_PARAMS.dTotalMaxMb} MB`}
        >
          <Progress value={diskPct} aria-label="本机总占用" className="mt-2 h-1" />
        </ListRow>
        <ListRow label="未收藏帖子保留" value={`${RUNTIME_PARAMS.retentionUnstarredDays} 天`} />
      </GroupedSection>

      <GroupedSection footer="亮屏时会预取队列里后续的帖子。开启后只在 Wi-Fi 下预取。">
        <ToggleRow
          label="仅 Wi-Fi 下预取"
          checked={state.appPrefs.isPrefetchWifiOnly}
          onChange={(v) => store.setAppPreference('isPrefetchWifiOnly', v)}
        />
      </GroupedSection>

      <GroupedSection>
        <ListRow
          label="清除音频缓存"
          disabled={state.audioCacheUsedMb === 0}
          onClick={() => store.clearAudioCache()}
        />
        <ListRow
          label="清除本机数据"
          destructive
          onClick={() => store.openHighRiskDialog('CRYPTO_WIPE_LOCAL')}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

function SiteLoginAction({
  domain,
  isAuthorized,
  store
}: {
  readonly domain: string;
  readonly isAuthorized: boolean;
  readonly store: PrototypeStore;
}): ReactNode {
  const base =
    'inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg px-2 font-medium text-primary touch-manipulation transition-opacity cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring';
  if (!isAuthorized) {
    return (
      <button
        type="button"
        onClick={() => store.openSiteAuthorizationSheet(domain)}
        className={cn(base, 'text-[14px]')}
      >
        登录
      </button>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[13px] text-muted-foreground">已登录</span>
      <button
        type="button"
        onClick={() => store.revokeSiteCredential(domain)}
        className={cn(base, 'text-[13px]')}
      >
        退出
      </button>
    </div>
  );
}

function SecurityPage({ state, store }: Props): ReactNode {
  const hasAnySite = state.siteCredentials.some((c) => c.isAuthorizedInKeychain);
  return (
    <SettingsPage title="安全与访问" store={store}>
      <GroupedSection
        title="站点登录"
        footer="内置浏览器只用于登录站点和查看原帖。登录信息只保存在本机钥匙串，不会上传。"
      >
        {state.siteCredentials.map((cred) => (
          <ListRow
            key={cred.domain}
            label={cred.domain}
            trailing={
              <SiteLoginAction
                domain={cred.domain}
                isAuthorized={cred.isAuthorizedInKeychain}
                store={store}
              />
            }
          />
        ))}
        <ListRow
          label="清除全部站点登录信息"
          destructive
          disabled={!hasAnySite}
          onClick={() => store.openHighRiskDialog('REVOKE_ALL_SITES')}
        />
      </GroupedSection>

      <GroupedSection title="锁屏" footer="开启后锁屏与车载屏幕不显示帖子标题和内容。">
        <ToggleRow
          label="锁屏隐私模式"
          checked={state.isLockScreenPrivacyEnabled}
          onChange={(v) => store.setLockScreenPrivacyEnabled(v)}
        />
        <ListRow label="预览锁屏效果" onClick={() => store.setLockScreenPreviewOpen(true)} />
      </GroupedSection>
    </SettingsPage>
  );
}

function FaqItem({
  question,
  answer
}: {
  readonly question: string;
  readonly answer: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left touch-manipulation transition-colors cursor-pointer hover:bg-secondary/45 active:bg-secondary/65 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        <span className="min-w-0 flex-1 text-[15px] leading-[21px] font-medium text-foreground">
          {question}
        </span>
        <ChevronDown
          size={17}
          strokeWidth={1.75}
          aria-hidden="true"
          className={cn(
            'shrink-0 text-muted-foreground/75 transition-transform duration-200 ease-out',
            open && 'rotate-180'
          )}
        />
      </button>
      {open ? (
        <p className="px-4 pb-3 text-[14px] leading-[21px] text-muted-foreground">{answer}</p>
      ) : null}
    </div>
  );
}

function HelpPage({ store }: Pick<Props, 'store'>): ReactNode {
  return (
    <SettingsPage title="帮助中心" store={store}>
      <GroupedSection title="常见问题">
        {HELP_FAQ.map((item) => (
          <FaqItem key={item.question} question={item.question} answer={item.answer} />
        ))}
      </GroupedSection>
      <GroupedSection>
        <ListRow
          label="意见反馈"
          onClick={() => store.openDocumentInAppBrowser(SETTINGS_DOCUMENTS.feedback)}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

export function SettingsScreen({ state, store }: Props): ReactNode {
  switch (state.settingsPage) {
    case 'ACCOUNT':
      return <AccountPage state={state} store={store} />;
    case 'PLAYBACK':
      return <PlaybackPage state={state} store={store} />;
    case 'NOTIFICATIONS':
      return <NotificationsPage state={state} store={store} />;
    case 'APPEARANCE':
      return <AppearancePage state={state} store={store} />;
    case 'STORAGE':
      return <StoragePage state={state} store={store} />;
    case 'SECURITY':
      return <SecurityPage state={state} store={store} />;
    case 'SUBSCRIPTION':
      return <SubscriptionPage state={state} store={store} />;
    case 'HELP':
      return <HelpPage store={store} />;
    default:
      return <RootPage state={state} store={store} />;
  }
}
