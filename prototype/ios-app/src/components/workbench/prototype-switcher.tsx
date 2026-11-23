/// <reference types="vite/client" />
/**
 * PROTOTYPE — throwaway. Floating bar that cycles UI variants via `?variant=`. Dev builds only.
 */
import {
  SITE_VARIANTS,
  type SiteVariantKey,
  setSiteVariant,
  useSiteVariant
} from '@/components/ios/site-management.prototype';
import type { PrototypeStore } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';

function step(current: SiteVariantKey, delta: 1 | -1): SiteVariantKey {
  const idx = SITE_VARIANTS.findIndex((v) => v.key === current);
  const next = SITE_VARIANTS[(idx + delta + SITE_VARIANTS.length) % SITE_VARIANTS.length];
  return next?.key ?? 'A';
}

export function PrototypeSwitcher({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const current = useSiteVariant();
  const isVisible =
    import.meta.env.DEV && state.activeTab === 'SETTINGS' && state.settingsPage === 'SECURITY';

  useEffect(() => {
    if (!isVisible) return;
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.closest('input, textarea, [contenteditable]') || t.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') setSiteVariant(step(current, -1));
      if (e.key === 'ArrowRight') setSiteVariant(step(current, 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isVisible, current]);

  if (!isVisible) return null;
  const meta = SITE_VARIANTS.find((v) => v.key === current);
  const hasSites = state.siteCredentials.length > 0;
  const btn =
    'inline-flex h-9 items-center justify-center rounded-full px-2.5 text-white/90 hover:bg-white/15 cursor-pointer';
  return (
    <div className="fixed bottom-5 left-1/2 z-[100] flex -translate-x-1/2 items-center gap-1 rounded-full bg-[#111214] px-1.5 py-1.5 text-[13px] font-semibold text-white shadow-2xl ring-1 ring-white/10">
      <button
        type="button"
        aria-label="上一个方案"
        className={btn}
        onClick={() => setSiteVariant(step(current, -1))}
      >
        <ChevronLeft size={16} />
      </button>
      <span className="min-w-[132px] text-center tabular-nums">
        站点管理 {current} · {meta?.name}
      </span>
      <button
        type="button"
        aria-label="下一个方案"
        className={btn}
        onClick={() => setSiteVariant(step(current, 1))}
      >
        <ChevronRight size={16} />
      </button>
      <span className="mx-1 h-5 w-px bg-white/20" aria-hidden="true" />
      <button type="button" className={btn} onClick={() => store.setDemoSitesForDemo(!hasSites)}>
        {hasSites ? '清空站点' : '示例站点'}
      </button>
    </div>
  );
}
