import { SettingsPage } from '@/components/ios/settings-frame';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';
import {
  type PrototypeStore,
  TIER_RANK,
  getMonthlyQuotaTotalMin,
  getNextTier
} from '@/state/store';
import type { PrototypeAppState, SubscriptionTier } from '@/types/contracts';
import { Check } from 'lucide-react';
import { type ReactNode, useState } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const TIERS: readonly SubscriptionTier[] = ['FREE', 'PLUS', 'PRO'];

const HERO_COPY: Readonly<
  Record<SubscriptionTier, { badge: string; title: string; body: string }>
> = {
  FREE: {
    badge: '升级体验',
    title: '把整个讨论区，听完',
    body: '更长的合成时长，更细的编导，更好听的声音，通勤路上不用再盯屏幕。'
  },
  PLUS: {
    badge: '再进一步',
    title: '听得更深，听得更久',
    body: 'PRO 解锁深度详略、全部播报风格、精译和高保真多情绪音色。'
  },
  PRO: {
    badge: 'PRO 会员',
    title: '你已解锁全部能力',
    body: '时长用完后，仍可以用本机语音朗读继续收听。'
  }
};

const MATRIX_ROWS: ReadonlyArray<{
  readonly label: string;
  readonly cells: readonly [string, string, string] | 'ALL_CHECK';
}> = [
  { label: '内容详略', cells: ['精简、标准', '精简、标准', '精简、标准、深度'] },
  { label: '偏好控制', cells: ['基础过滤', '加权开关', '全部风格'] },
  { label: '跨语种翻译', cells: ['基础翻译', '标准口语翻译', '精译'] },
  { label: '声音', cells: ['基础神经音色', '多语种自然音色', '高保真多情绪音色'] },
  { label: '多角色声线', cells: 'ALL_CHECK' }
];

function WaveBars(): ReactNode {
  return (
    <div className="flex h-9 items-center justify-between" aria-hidden="true">
      {Array.from({ length: 34 }, (_, i) => (
        <span
          // The bars are purely decorative and never reorder.
          // biome-ignore lint/suspicious/noArrayIndexKey: static decorative list
          key={i}
          className="hero-wave-bar"
          style={{
            animationDuration: `${0.7 + ((i * 7) % 5) * 0.13}s`,
            animationDelay: `${-((i * 0.17) % 1.3)}s`
          }}
        />
      ))}
    </div>
  );
}

function Hero({ state }: { readonly state: PrototypeAppState }): ReactNode {
  const copy = HERO_COPY[state.subscriptionTier];
  const total = getMonthlyQuotaTotalMin(state.subscriptionTier);
  const used = Math.round(state.quotaUsedSec / 60);
  const pct = Math.min(100, Math.round((used / Math.max(1, total)) * 100));

  return (
    <section
      data-slot="subscription-hero"
      className="overflow-hidden rounded-[28px] border border-white/10 bg-[#0f1115] px-5 pt-5 pb-5 text-white"
      style={{
        backgroundImage:
          'radial-gradient(120% 90% at 100% 0%, rgba(10, 132, 255, 0.42), transparent 62%)'
      }}
    >
      <span className="inline-flex rounded-full bg-white/14 px-2.5 py-1 text-[11px] leading-[14px] font-semibold tracking-wide">
        {copy.badge}
      </span>
      <h2 className="mt-3 text-[27px] leading-[33px] font-bold tracking-tight">{copy.title}</h2>
      <p className="mt-2 text-[14px] leading-[21px] text-white/72">{copy.body}</p>

      <div className="mt-5">
        <WaveBars />
      </div>

      <div className="mt-5">
        <div className="flex items-baseline justify-between text-[12px] leading-[16px] text-white/72">
          <span>本月合成时长</span>
          <span className="tabular-nums">
            {used} / {total} 分钟
          </span>
        </div>
        <Progress
          value={pct}
          aria-label="本月合成时长进度"
          className="mt-2 h-1 bg-white/16"
          indicatorClassName="bg-white"
        />
      </div>
    </section>
  );
}

function planTag(tier: SubscriptionTier, current: SubscriptionTier): string | null {
  if (tier === current) return '当前方案';
  if (TIER_RANK[tier] < TIER_RANK[current]) return null;
  return tier === 'PLUS' ? '推荐' : '全部解锁';
}

function PlanPicker({
  state,
  selected,
  onSelect
}: {
  readonly state: PrototypeAppState;
  readonly selected: SubscriptionTier;
  readonly onSelect: (tier: SubscriptionTier) => void;
}): ReactNode {
  const current = state.subscriptionTier;

  return (
    <div className="grid grid-cols-3 gap-2">
      {TIERS.map((tier) => {
        const isBelow = TIER_RANK[tier] <= TIER_RANK[current];
        const isSelected = !isBelow && tier === selected;
        const tag = planTag(tier, current);
        return (
          <button
            key={tier}
            type="button"
            data-slot="plan-card"
            aria-pressed={isSelected}
            disabled={isBelow}
            onClick={() => onSelect(tier)}
            className={cn(
              'relative flex min-h-[116px] flex-col items-start rounded-[20px] border-2 bg-card px-3 pt-4 pb-3 text-left touch-manipulation transition-[border-color,transform] duration-150 ease-out cursor-pointer active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:active:scale-100',
              isSelected ? 'border-primary' : 'border-transparent',
              isBelow && 'opacity-75'
            )}
          >
            {tag ? (
              <span
                className={cn(
                  'absolute -top-2.5 left-3 rounded-full px-2 py-0.5 text-[11px] leading-[14px] font-semibold',
                  tier === current
                    ? 'bg-secondary text-muted-foreground'
                    : 'bg-primary text-primary-foreground'
                )}
              >
                {tag}
              </span>
            ) : null}
            <span className="text-[13px] leading-[18px] font-semibold text-foreground">{tier}</span>
            <span className="mt-2 text-[26px] leading-[30px] font-bold tabular-nums tracking-tight text-foreground">
              {getMonthlyQuotaTotalMin(tier)}
            </span>
            <span className="text-[11px] leading-[15px] text-muted-foreground">分钟 / 月</span>
          </button>
        );
      })}
    </div>
  );
}

function MatrixCell({
  value,
  isSelected
}: {
  readonly value: string | 'CHECK';
  readonly isSelected: boolean;
}): ReactNode {
  return (
    <div
      className={cn(
        'flex justify-center px-0.5 text-center text-[12px] leading-[17px]',
        isSelected ? 'font-semibold text-foreground' : 'text-muted-foreground'
      )}
    >
      {value === 'CHECK' ? (
        <Check size={16} strokeWidth={2.2} className="text-primary" aria-label="包含" role="img" />
      ) : (
        value
      )}
    </div>
  );
}

function BenefitMatrix({
  state,
  selected
}: {
  readonly state: PrototypeAppState;
  readonly selected: SubscriptionTier;
}): ReactNode {
  const gridClass = 'grid grid-cols-[56px_repeat(3,minmax(0,1fr))] items-start gap-x-1.5';
  return (
    <section className="space-y-1.5">
      <h2 className="px-4 text-[13px] leading-[18px] font-medium text-muted-foreground">
        权益对比
      </h2>
      <div className="rounded-[24px] bg-card px-3 pt-3 pb-1">
        <div className={cn(gridClass, 'pb-2.5')}>
          <span />
          {TIERS.map((tier) => (
            <span
              key={tier}
              className={cn(
                'text-center text-[12px] leading-[16px] font-semibold',
                tier === selected ? 'text-primary' : 'text-foreground'
              )}
            >
              {tier}
              {tier === state.subscriptionTier ? (
                <span className="block text-[10px] leading-[13px] font-normal text-muted-foreground">
                  当前
                </span>
              ) : null}
            </span>
          ))}
        </div>

        <div className={cn(gridClass, 'border-t border-border py-2.5')}>
          <span className="text-[12px] leading-[17px] font-medium text-foreground">合成时长</span>
          {TIERS.map((tier) => (
            <MatrixCell
              key={tier}
              value={`${getMonthlyQuotaTotalMin(tier)} 分钟`}
              isSelected={tier === selected}
            />
          ))}
        </div>

        {MATRIX_ROWS.map((row) => (
          <div key={row.label} className={cn(gridClass, 'border-t border-border py-2.5')}>
            <span className="text-[12px] leading-[17px] font-medium text-foreground">
              {row.label}
            </span>
            {TIERS.map((tier, i) => (
              <MatrixCell
                key={tier}
                value={row.cells === 'ALL_CHECK' ? 'CHECK' : (row.cells[i] ?? '')}
                isSelected={tier === selected}
              />
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function UpgradeBar({
  store,
  target
}: {
  readonly store: PrototypeStore;
  readonly target: SubscriptionTier | null;
}): ReactNode {
  return (
    <div className="space-y-2.5">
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
      <div className="flex items-center justify-center gap-8">
        <button
          type="button"
          onClick={() => store.openSystemHandoffForDemo('App Store')}
          className="inline-flex min-h-[44px] items-center text-[14px] font-medium text-primary touch-manipulation cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring"
        >
          恢复购买
        </button>
        <button
          type="button"
          onClick={() => store.openSystemHandoffForDemo('App Store 订阅管理')}
          className="inline-flex min-h-[44px] items-center text-[14px] font-medium text-primary touch-manipulation cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring"
        >
          管理订阅
        </button>
      </div>
    </div>
  );
}

export function SubscriptionPage({ state, store }: Props): ReactNode {
  const next = getNextTier(state.subscriptionTier);
  const [picked, setPicked] = useState<SubscriptionTier>(next ?? state.subscriptionTier);
  const target = TIER_RANK[picked] > TIER_RANK[state.subscriptionTier] ? picked : next;

  return (
    <SettingsPage
      title="订阅管理"
      store={store}
      bottom={<UpgradeBar store={store} target={target} />}
    >
      <Hero state={state} />
      <PlanPicker state={state} selected={target ?? picked} onSelect={setPicked} />
      <BenefitMatrix state={state} selected={target ?? state.subscriptionTier} />
    </SettingsPage>
  );
}
