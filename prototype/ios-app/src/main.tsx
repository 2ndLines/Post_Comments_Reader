import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/globals.css';
import { App } from '@/App';
import { PrototypeStore, createInitialPrototypeState } from '@/state/store';

function createStressPrototypeStore(): PrototypeStore {
  const initial = createInitialPrototypeState();
  const basePost = initial.posts[0];
  const longUrl =
    'https://sub.internal-engineering-archive.example.org/threads/0xdead10cc_super_long_unbreakable_segment_2026';
  if (!basePost) return new PrototypeStore(initial);

  return new PrototypeStore({
    ...initial,
    posts: [
      {
        ...basePost,
        postId: 'post-stress-review',
        platformName: 'sub.internal-engineering-archive.example.org',
        sourceDomain: 'sub.internal-engineering-archive.example.org',
        postTitle: `${longUrl} 跨进程文件锁与共享容器极端长标题折行压力验证`,
        highlightTranslated: `${longUrl} 无空格连续技术标识符与超长链接混排摘要截断压力测试`,
        images: []
      },
      ...initial.posts.slice(1)
    ],
    activePostId: 'post-stress-review'
  });
}

function createConfiguredStore(): PrototypeStore {
  const params = new URLSearchParams(window.location.search);
  const preset = params.get('preset');
  if (preset === 'stress') {
    return createStressPrototypeStore();
  }
  const store = new PrototypeStore();

  switch (preset) {
    case 'player-dark':
      store.toggleTheme();
      store.setNowPlayingExpanded(true);
      break;
    case 'options':
      store.setNowPlayingExpanded(true);
      store.setPlaybackOptionsOpen(true);
      break;
    case 'auth':
      store.enterUnauthenticatedGate();
      break;
    case 'auth-share':
      store.enterUnauthenticatedGate();
      store.triggerShareSheetScenario('PUBLIC_DIRECT_OK');
      break;
    case 'director':
      store.setNowPlayingExpanded(true);
      store.setDirectorSheetOpen(true);
      store.setDensityTier('DEEP');
      break;
    case 'tier3':
      store.selectPostForPlayback('post-tier3-georgian-archive', true);
      break;
    case 'tier3-queue':
      store.selectPostForPlayback('post-tier3-georgian-archive', false);
      break;
    case 'site-login':
      store.openSiteAuthorizationSheet('sub.internal-engineering-archive.example.org');
      break;
    case 'settings':
      store.selectTab('SETTINGS');
      break;
    case 'sites':
      // PROTOTYPE: site management variants (?variant=A|B|C).
      store.selectTab('SETTINGS');
      store.setSettingsPage('SECURITY');
      store.setDemoSitesForDemo(true);
      break;
    case 'starred':
      store.selectHomeTab('STARRED');
      break;
    case 'halted':
      store.setPlaybackSimulationState('HALTED_INTEGRITY_VIOLATION');
      break;
    case 'buffering':
      store.setPlaybackSimulationState('BUFFERING_TUNING_WAIT');
      store.setNowPlayingExpanded(false);
      break;
    case 'lockscreen':
      store.setLockScreenPrivacyEnabled(true);
      store.setLockScreenPreviewOpen(true);
      break;
  }

  return store;
}

const rootEl = document.getElementById('app');
if (rootEl) {
  const store = createConfiguredStore();
  createRoot(rootEl).render(
    <StrictMode>
      <App store={store} />
    </StrictMode>
  );
}
