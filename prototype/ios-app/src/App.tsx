import { IosDeviceViewport } from '@/components/ios/ios-device-viewport';
import { PrototypeSwitcher } from '@/components/workbench/prototype-switcher';
import { ScenarioWorkbench } from '@/components/workbench/scenario-workbench';
import type { PrototypeStore } from '@/state/store';
import { type ReactNode, useEffect, useLayoutEffect, useSyncExternalStore } from 'react';

export function App({ store }: { readonly store: PrototypeStore }): ReactNode {
  const state = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => store.getState(),
    () => store.getState()
  );

  useLayoutEffect(() => {
    const isDark = state.theme === 'dark';
    const flag = isDark ? 'true' : 'false';
    document.documentElement.setAttribute('data-workbench-dark', flag);
    document.body.setAttribute('data-workbench-dark', flag);
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', isDark ? '#0b0d10' : '#e8eaef');
    }
  }, [state.theme]);

  useEffect(() => {
    const timerId = window.setInterval(() => {
      store.advancePlaybackTickSec(store.getState().playbackRate);
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [store]);

  const followsSystem = state.appearance === 'SYSTEM';
  useEffect(() => {
    if (!followsSystem || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => store.syncSystemTheme();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [followsSystem, store]);

  const isStreaming = state.generationReadyCount !== null;
  useEffect(() => {
    if (!isStreaming) return;
    const timerId = window.setInterval(() => {
      store.markNextUtteranceReady();
    }, 4000);
    return () => window.clearInterval(timerId);
  }, [isStreaming, store]);

  useEffect(() => {
    if (!state.lastEarconBanner) return;
    const timeoutId = window.setTimeout(() => {
      store.clearEarconBanner();
    }, 2500);
    return () => window.clearTimeout(timeoutId);
  }, [state.lastEarconBanner, store]);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[1140px] flex-col items-center justify-start gap-6 px-0 pt-0 pb-6 min-[440px]:justify-center min-[440px]:gap-8 min-[440px]:px-4 min-[440px]:py-6 lg:flex-row lg:items-start">
      <section
        aria-label="iOS 客户端交互视口"
        className="w-full min-[440px]:w-auto min-[440px]:shrink-0"
      >
        <IosDeviceViewport state={state} store={store} />
      </section>
      <div className="flex w-full justify-center px-4 min-[440px]:w-auto min-[440px]:px-0">
        <ScenarioWorkbench state={state} store={store} />
        <PrototypeSwitcher state={state} store={store} />
      </div>
    </main>
  );
}
