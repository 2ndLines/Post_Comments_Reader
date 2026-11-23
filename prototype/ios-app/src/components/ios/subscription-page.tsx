import { SpeakingWave } from '@/components/ios/now-playing-sheets';
import { SettingsPage } from '@/components/ios/settings-frame';
import { Button } from '@/components/ui/button';
import { SETTINGS_DOCUMENTS } from '@/data/fixtures';
import { cn } from '@/lib/utils';
import {
  type PrototypeStore,
  TIER_RANK,
  getMonthlyQuotaTotalMin,
  getNextTier
} from '@/state/store';
import type { PrototypeAppState, SubscriptionTier } from '@/types/contracts';
import { type ReactNode, useState } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const TIERS: readonly SubscriptionTier[] = ['FREE', 'PLUS', 'PRO'];

const SLOGAN = '好讨论，值得被听见';

/** The supporting line under the slogan changes with the plan; the slogan never does. */
const HERO_BODY: Readonly<Record<SubscriptionTier, string>> = {
  FREE: '把帖子和评论读给你听。通勤、做饭、散步，都能跟上讨论。',
  PLUS: '想听得更细？PRO 解锁深度详略、全部播报风格和高保真音色。',
  PRO: '你已解锁全部能力。时长用完后，仍可用本机语音继续收听。'
};

const EYEBROW: Readonly<Record<SubscriptionTier, string>> = {
  FREE: '升级订阅',
  PLUS: 'PLUS 会员',
  PRO: 'PRO 会员'
};

/** Plan differences from PRD 11.1: short, concrete values that fit a three-column table. */
const ROWS: ReadonlyArray<{
  readonly label: string;
  readonly value: (tier: SubscriptionTier) => string;
}> = [
  { label: '每月合成', value: (t) => `${getMonthlyQuotaTotalMin(t)} 分钟` },
  { label: '内容详略', value: (t) => (t === 'PRO' ? '含深度' : '精简、标准') },
  {
    label: '偏好控制',
    value: (t) => (t === 'FREE' ? '基础过滤' : t === 'PLUS' ? '加权开关' : '全部风格')
  },
  {
    label: '跨语种翻译',
    value: (t) => (t === 'FREE' ? '基础翻译' : t === 'PLUS' ? '口语翻译' : '精译')
  },
  {
    label: '声音',
    value: (t) => (t === 'FREE' ? '基础音色' : t === 'PLUS' ? '自然音色' : '高保真多情绪')
  }
];

/** The real player's body block, shown as proof of what the plan plays. Sample text only. */
function PlayerPreview(): ReactNode {
  return (
    <div
      data-slot="player-preview"
      className="rounded-[20px] border-l-[3px] border-primary bg-card px-4 py-3.5"
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary/10 text-[12px] leading-none font-bold text-primary"
        >
          M
        </span>
        <span className="text-[14px] leading-[18px] font-semibold text-foreground">Mia</span>
        <SpeakingWave />
      </div>
      <p className="mt-2 text-[16px] leading-[24px] text-foreground">
        这个观点我不太同意，不过样本量确实值得再看一眼。
      </p>
    </div>
  );
}

function Hero({ tier }: { readonly tier: SubscriptionTier }): ReactNode {
  return (
    <section data-slot="subscription-hero" className="space-y-3 px-0.5 pt-1">
      <div>
        <div className="text-[12px] leading-[16px] font-semibold text-primary">{EYEBROW[tier]}</div>
        <h2 className="mt-1 text-[28px] leading-[34px] font-bold tracking-tight text-foreground">
          {SLOGAN}
        </h2>
        <p className="mt-1.5 text-[14px] leading-[21px] text-muted-foreground">{HERO_BODY[tier]}</p>
      </div>
      <PlayerPreview />
    </section>
  );
}

function planTag(tier: SubscriptionTier, current: SubscriptionTier): string | null {
  if (tier === current) return '当前方案';
  if (TIER_RANK[tier] < TIER_RANK[current]) return null;
  return tier === 'PLUS' ? '推荐' : '全部解锁';
}

function PlanHead({
  tier,
  current,
  isSelected,
  onSelect
}: {
  readonly tier: SubscriptionTier;
  readonly current: SubscriptionTier;
  readonly isSelected: boolean;
  readonly onSelect: (tier: SubscriptionTier) => void;
}): ReactNode {
  const isBelow = TIER_RANK[tier] <= TIER_RANK[current];
  const tag = planTag(tier, current);
  return (
    <button
      type="button"
      data-slot="plan-card"
      aria-pressed={isSelected}
      disabled={isBelow}
      onClick={() => onSelect(tier)}
      className={cn(
        'flex min-h-[60px] flex-col items-center justify-center gap-0.5 rounded-t-[16px] px-1 py-2 touch-manipulation cursor-pointer transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:active:scale-100',
        isSelected ? 'bg-primary text-primary-foreground' : 'bg-transparent text-foreground'
      )}
    >
      <span className="text-[16px] leading-[20px] font-bold">{tier}</span>
      {tag ? (
        <span
          className={cn(
            'text-[11px] leading-[14px] font-medium',
            isSelected ? 'text-primary-foreground/85' : 'text-muted-foreground'
          )}
        >
          {tag}
        </span>
      ) : null}
    </button>
  );
}

function RowCells({
  label,
  value,
  current,
  selected
}: {
  readonly label: string;
  readonly value: (tier: SubscriptionTier) => string;
  readonly current: SubscriptionTier;
  readonly selected: SubscriptionTier | null;
}): ReactNode {
  return (
    <>
      <div className="flex min-h-[48px] items-center border-t border-border pl-3.5 text-[12px] leading-[16px] text-muted-foreground">
        {label}
      </div>
      {TIERS.map((tier) => {
        const isCol = tier === selected;
        const isGain = isCol && value(tier) !== value(current);
        return (
          <div
            key={tier}
            className={cn(
              'flex min-h-[48px] items-center justify-center border-t border-border px-1 text-center text-[13px] leading-[17px] transition-colors duration-150 ease-out',
              isCol && 'bg-primary/[0.07]',
              isGain ? 'font-semibold text-primary' : 'text-foreground'
            )}
          >
            {value(tier)}
          </div>
        );
      })}
    </>
  );
}

function PlanTable({
  current,
  selected,
  onSelect
}: {
  readonly current: SubscriptionTier;
  readonly selected: SubscriptionTier;
  readonly onSelect: (tier: SubscriptionTier) => void;
}): ReactNode {
  const hasPick = TIER_RANK[selected] > TIER_RANK[current];
  return (
    <fieldset className="mx-0 min-w-0 border-0 p-0">
      <legend className="sr-only">选择方案</legend>
      <div
        data-slot="plan-table"
        className="grid grid-cols-[76px_repeat(3,minmax(0,1fr))] overflow-hidden rounded-[22px] bg-card"
      >
        <div aria-hidden="true" />
        {TIERS.map((tier) => (
          <PlanHead
            key={tier}
            tier={tier}
            current={current}
            isSelected={hasPick && tier === selected}
            onSelect={onSelect}
          />
        ))}
        {ROWS.map((row) => (
          <RowCells
            key={row.label}
            label={row.label}
            current={current}
            selected={hasPick ? selected : null}
            value={row.value}
          />
        ))}
      </div>
    </fieldset>
  );
}

/** One sentence on what changes, so the choice does not rely on reading the table. */
function UpgradeSummary({
  current,
  selected
}: {
  readonly current: SubscriptionTier;
  readonly selected: SubscriptionTier;
}): ReactNode {
  if (TIER_RANK[selected] <= TIER_RANK[current]) return null;
  const gains = ROWS.filter((r) => r.value(selected) !== r.value(current)).map((r) => r.label);
  return (
    <p
      data-slot="upgrade-summary"
      className="px-1 text-[13px] leading-[20px] text-muted-foreground"
    >
      升级到 {selected} 后提升：{gains.join('、')}。
    </p>
  );
}

function UpgradeBar({
  store,
  target
}: {
  readonly store: PrototypeStore;
  readonly target: SubscriptionTier | null;
}): ReactNode {
  const linkClass =
    'inline-flex min-h-[40px] items-center text-[13px] font-medium text-primary touch-manipulation cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring';
  return (
    <div className="space-y-1.5">
      {target ? (
        <>
          <Button
            size="lg"
            data-slot="upgrade-cta"
            className="h-[52px] w-full text-[16px]"
            onClick={() => store.upgradeTierForDemo(target)}
          >
            升级为 {target}
          </Button>
          <p className="text-center text-[12px] leading-[17px] text-muted-foreground">
            价格以 App Store 显示为准
          </p>
        </>
      ) : null}
      <div className="flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={() => store.openSystemHandoffForDemo('App Store')}
          className={linkClass}
        >
          恢复购买
        </button>
        <button
          type="button"
          onClick={() => store.openSystemHandoffForDemo('App Store 订阅管理')}
          className={linkClass}
        >
          管理订阅
        </button>
        <button
          type="button"
          onClick={() => store.openDocumentInAppBrowser(SETTINGS_DOCUMENTS.terms)}
          className={linkClass}
        >
          服务条款
        </button>
        <button
          type="button"
          onClick={() => store.openDocumentInAppBrowser(SETTINGS_DOCUMENTS.privacy)}
          className={linkClass}
        >
          隐私政策
        </button>
      </div>
    </div>
  );
}

export function SubscriptionPage({ state, store }: Props): ReactNode {
  const current = state.subscriptionTier;
  const next = getNextTier(current);
  const [picked, setPicked] = useState<SubscriptionTier>(next ?? current);
  // A pick at or below the current plan no longer counts once the plan changes.
  const target = TIER_RANK[picked] > TIER_RANK[current] ? picked : next;
  const selected = target ?? current;

  return (
    <SettingsPage
      title="订阅管理"
      store={store}
      bottom={<UpgradeBar store={store} target={target} />}
    >
      <Hero tier={current} />
      <PlanTable current={current} selected={selected} onSelect={setPicked} />
      <UpgradeSummary current={current} selected={selected} />
    </SettingsPage>
  );
}
