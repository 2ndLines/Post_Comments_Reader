/** Shown when a non-sample post is started after the monthly synthesis time is used up (PRD 11.2). */
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { type PrototypeStore, canReadWithLocalVoice, getNextTier } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { AudioLines, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

export function UpgradeButton({
  state,
  store,
  size = 'sm'
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
  readonly size?: 'sm' | 'lg';
}): ReactNode {
  const next = getNextTier(state.subscriptionTier);
  if (!next) return null;
  return (
    <Button
      size={size}
      className={size === 'lg' ? 'w-full' : undefined}
      onClick={() => store.upgradeTierForDemo()}
    >
      升级为 {next}
    </Button>
  );
}

export function QuotaGateSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const post = state.posts.find((p) => p.postId === state.quotaGatePostId);
  const canRead = post ? canReadWithLocalVoice(state, post) : false;
  const isTopTier = getNextTier(state.subscriptionTier) === null;

  return (
    <Sheet
      open={state.quotaGatePostId !== null}
      onOpenChange={(open) => {
        if (!open) store.dismissQuotaGate();
      }}
      zIndexClass="z-50"
      aria-label="本月时长已用完"
    >
      <SheetContent className="px-5 pb-[42px] pt-2 space-y-4">
        <div className="flex flex-col items-center space-y-2 pt-2 text-center">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]">
            <TriangleAlert size={20} strokeWidth={1.75} aria-hidden="true" />
          </div>
          <h3 className="text-[17px] leading-[24px] font-semibold text-foreground">
            本月合成时长已用完
          </h3>
          <p className="text-[14px] leading-[20px] text-muted-foreground">
            {canRead
              ? '这篇可以用本机语音朗读，音色和断句会比云端合成简单。'
              : '这篇是外语内容，本机暂无对应语言包，无法用本机语音朗读。'}
          </p>
        </div>

        <div className="space-y-2">
          <UpgradeButton state={state} store={store} size="lg" />
          {isTopTier ? (
            <p className="text-center text-[13px] text-muted-foreground">下个月恢复云端合成</p>
          ) : null}
          <Button
            variant={isTopTier ? 'default' : 'secondary'}
            size="lg"
            className="w-full"
            disabled={!canRead}
            onClick={() => store.resolveQuotaGateWithLocalVoice()}
          >
            <AudioLines size={17} strokeWidth={1.75} />
            <span>用本机语音朗读</span>
          </Button>
          <Button variant="ghost" className="w-full" onClick={() => store.dismissQuotaGate()}>
            取消
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
