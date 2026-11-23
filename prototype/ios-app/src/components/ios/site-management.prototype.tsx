/**
 * PROTOTYPE — throwaway. Three variants of the 隐私与安全 page's site management, switchable via
 * `?variant=A|B|C` on the existing settings route (open with `?preset=sites`).
 *
 * Settled (in the store, not part of the question): the list starts empty; signing in to a site on
 * its own page adds it; 退出 removes it; an expired session stays listed with that status.
 * The question: what should one site's block look like?
 */
import { platformNameForDomain } from '@/data/fixtures';
import { cn } from '@/lib/utils';
import type { PrototypeStore } from '@/state/store';
import type { PrototypeAppState, SiteCredentialRecord } from '@/types/contracts';
import { LogOut } from 'lucide-react';
import { type ReactNode, useSyncExternalStore } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

export const SITE_VARIANTS = [
  { key: 'A', name: '分组块' },
  { key: 'B', name: '两列磁贴' },
  { key: 'C', name: '状态优先' }
] as const;

export type SiteVariantKey = (typeof SITE_VARIANTS)[number]['key'];

const VARIANT_EVENT = 'prototype-variant-change';

function readVariant(): SiteVariantKey {
  const raw = new URLSearchParams(window.location.search).get('variant');
  return SITE_VARIANTS.some((v) => v.key === raw) ? (raw as SiteVariantKey) : 'A';
}

export function useSiteVariant(): SiteVariantKey {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener(VARIANT_EVENT, cb);
      window.addEventListener('popstate', cb);
      return () => {
        window.removeEventListener(VARIANT_EVENT, cb);
        window.removeEventListener('popstate', cb);
      };
    },
    readVariant,
    () => 'A'
  );
}

export function setSiteVariant(key: SiteVariantKey): void {
  const url = new URL(window.location.href);
  url.searchParams.set('variant', key);
  window.history.replaceState(null, '', url);
  window.dispatchEvent(new Event(VARIANT_EVENT));
}

function initialOf(domain: string): string {
  return Array.from(platformNameForDomain(domain).trim())[0]?.toUpperCase() ?? '#';
}

function statusText(cred: SiteCredentialRecord): string {
  return cred.isAuthorizedInKeychain ? '已登录' : '登录已失效';
}

const KEYCHAIN_NOTE = '登录信息只保存在本机钥匙串，不会上传。';

function ClearAllRow({ store }: Pick<Props, 'store'>): ReactNode {
  return (
    <button
      type="button"
      onClick={() => store.openHighRiskDialog('REVOKE_ALL_SITES')}
      className="flex min-h-[52px] w-full items-center justify-center rounded-[24px] bg-card text-[15px] leading-[20px] font-medium text-destructive touch-manipulation cursor-pointer active:bg-secondary/70"
    >
      清除全部站点登录信息
    </button>
  );
}

/** A: one grouped card per site — identity row with status, then a full-width 退出登录 row. */
function VariantA({ state, store }: Props): ReactNode {
  return (
    <section className="space-y-3">
      <h2 className="px-4 text-[13px] leading-[18px] font-medium text-muted-foreground">
        已登录的网站
      </h2>
      {state.siteCredentials.map((cred) => (
        <div
          key={cred.domain}
          data-slot="site-block"
          className="overflow-hidden rounded-[24px] bg-card"
        >
          <div className="flex items-center gap-3 px-4 py-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary text-[15px] font-semibold text-foreground">
              {initialOf(cred.domain)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] leading-[20px] font-semibold text-foreground">
                {platformNameForDomain(cred.domain)}
              </span>
              <span className="block truncate text-[12px] leading-[16px] text-muted-foreground">
                {cred.domain}
              </span>
            </span>
            <span
              className={cn(
                'shrink-0 text-[14px] leading-[20px]',
                cred.isAuthorizedInKeychain ? 'text-muted-foreground' : 'text-destructive'
              )}
            >
              {statusText(cred)}
            </span>
          </div>
          <div className="ml-4 h-px bg-border" aria-hidden="true" />
          <button
            type="button"
            onClick={() => store.revokeSiteCredential(cred.domain)}
            className="flex min-h-[48px] w-full items-center px-4 text-[15px] leading-[20px] text-destructive touch-manipulation cursor-pointer active:bg-secondary/70"
          >
            退出登录
          </button>
        </div>
      ))}
      <ClearAllRow store={store} />
      <p className="px-4 text-[12px] leading-[16px] text-muted-foreground">{KEYCHAIN_NOTE}</p>
    </section>
  );
}

/** B: two-column tiles — large initial, name, status pill, 退出 pill at the bottom of each tile. */
function VariantB({ state, store }: Props): ReactNode {
  return (
    <section className="space-y-2">
      <h2 className="px-4 text-[13px] leading-[18px] font-medium text-muted-foreground">
        已登录的网站
      </h2>
      <div className="grid grid-cols-2 gap-3">
        {state.siteCredentials.map((cred) => (
          <div
            key={cred.domain}
            data-slot="site-block"
            className="flex flex-col items-start gap-3 rounded-[24px] bg-card p-4"
          >
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-[12px] bg-secondary text-[20px] font-bold text-foreground">
              {initialOf(cred.domain)}
            </span>
            <span className="w-full min-w-0">
              <span className="block truncate text-[15px] leading-[20px] font-semibold text-foreground">
                {platformNameForDomain(cred.domain)}
              </span>
              <span className="mt-1 inline-flex items-center gap-1.5 text-[12px] leading-[16px] text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    cred.isAuthorizedInKeychain ? 'bg-[#34c759]' : 'bg-destructive'
                  )}
                />
                {statusText(cred)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => store.revokeSiteCredential(cred.domain)}
              className="mt-auto inline-flex h-9 w-full items-center justify-center rounded-full bg-secondary text-[13px] font-semibold text-destructive touch-manipulation cursor-pointer active:scale-[0.97]"
            >
              退出
            </button>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between px-4 pt-1">
        <p className="text-[12px] leading-[16px] text-muted-foreground">{KEYCHAIN_NOTE}</p>
      </div>
      <button
        type="button"
        onClick={() => store.openHighRiskDialog('REVOKE_ALL_SITES')}
        className="ml-2 inline-flex min-h-[44px] items-center px-2 text-[14px] font-medium text-destructive touch-manipulation cursor-pointer active:opacity-65"
      >
        全部退出
      </button>
    </section>
  );
}

/** C: status first — a status chip heads each block, name large, 退出 as a round icon button. */
function VariantC({ state, store }: Props): ReactNode {
  return (
    <section className="space-y-2.5">
      <h2 className="px-4 text-[13px] leading-[18px] font-medium text-muted-foreground">
        网站登录
      </h2>
      {state.siteCredentials.map((cred) => (
        <div
          key={cred.domain}
          data-slot="site-block"
          className="flex items-center gap-3 rounded-[24px] bg-card py-3.5 pr-3 pl-4"
        >
          <span className="min-w-0 flex-1">
            <span
              className={cn(
                'inline-flex h-6 items-center rounded-full px-2.5 text-[12px] leading-[16px] font-semibold',
                cred.isAuthorizedInKeychain
                  ? 'bg-secondary text-foreground'
                  : 'bg-destructive/10 text-destructive'
              )}
            >
              {statusText(cred)}
            </span>
            <span className="mt-1.5 block truncate text-[20px] leading-[25px] font-semibold text-foreground">
              {platformNameForDomain(cred.domain)}
            </span>
            <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">
              {cred.domain}
            </span>
          </span>
          <button
            type="button"
            aria-label={`退出 ${cred.domain} 登录`}
            onClick={() => store.revokeSiteCredential(cred.domain)}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground touch-manipulation cursor-pointer active:scale-[0.94]"
          >
            <LogOut size={18} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>
      ))}
      <p className="px-4 pt-0.5 text-[12px] leading-[16px] text-muted-foreground">
        {KEYCHAIN_NOTE}
      </p>
      <ClearAllRow store={store} />
    </section>
  );
}

/** Renders nothing until the user has signed in to at least one site. */
export function SiteManagementPrototype({ state, store }: Props): ReactNode {
  const variant = useSiteVariant();
  if (state.siteCredentials.length === 0) return null;
  switch (variant) {
    case 'B':
      return <VariantB state={state} store={store} />;
    case 'C':
      return <VariantC state={state} store={store} />;
    default:
      return <VariantA state={state} store={store} />;
  }
}
