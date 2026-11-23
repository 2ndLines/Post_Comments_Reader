import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EmailSignInScreen } from '../src/components/ios/auth-gate';
import { IosDeviceViewport } from '../src/components/ios/ios-device-viewport';
import {
  DirectorPreferencesSheet,
  InAppBrowserSheet,
  NowPlayingSheet,
  PlaybackOptionsSheet
} from '../src/components/ios/now-playing-sheets';
import { PostCard } from '../src/components/ios/post-card';
import { pickRestingOffset } from '../src/components/ui/sheet';
import {
  DENSITY_TIER_LABELS,
  DIRECTOR_MODE_LABELS,
  EMOTION_LABELS,
  TARGET_LANG_OPTIONS
} from '../src/data/fixtures';
import { FluidSpring, VelocityTracker, projectMomentum, rubberband } from '../src/lib/fluid-spring';
import { cn } from '../src/lib/utils';
import {
  LINK_CHECK_MS,
  PrototypeStore,
  getAdjacentPostId,
  getPlaylistPosts
} from '../src/state/store';

const SETTINGS_SUBPAGES = [
  'ACCOUNT',
  'PLAYBACK',
  'NOTIFICATIONS',
  'APPEARANCE',
  'STORAGE',
  'SECURITY',
  'SUBSCRIPTION',
  'HELP',
  'ABOUT'
] as const;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

function collectFiles(dirAbs: string, extPattern: RegExp): string[] {
  if (!fs.existsSync(dirAbs)) return [];
  const acc: string[] = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git'].includes(entry.name)) continue;
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      acc.push(...collectFiles(full, extPattern));
    } else if (extPattern.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

describe('iOS shadcn/ui Prototype Contract & Redline Gates (PRD v2.6 / SDD v2.7)', () => {
  it('aligns closed enum dictionaries exactly with contracts/domain_enums.schema.json', () => {
    const rawSchema = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'contracts/domain_enums.schema.json'), 'utf8')
    );
    const defs = rawSchema.$defs;

    expect(Object.keys(DIRECTOR_MODE_LABELS).sort()).toEqual([...defs.DirectorMode.enum].sort());
    expect(Object.keys(DENSITY_TIER_LABELS).sort()).toEqual([...defs.DensityTier.enum].sort());
    expect(Object.keys(EMOTION_LABELS).sort()).toEqual([...defs.EmotionTag.enum].sort());
  });

  it('enforces zero banned platform jargon, zero OCR identifiers, and zero decorative emojis across design docs and shadcn/ui sources', () => {
    const gates = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'contracts/slo_gates_config.json'), 'utf8')
    );
    const bannedWords: string[] = gates.architecture_forbidden_patterns.banned_ui_platform_jargon;
    const bannedIds: string[] =
      gates.architecture_forbidden_patterns.out_of_scope_banned_identifiers;
    const emojiPattern = /\p{Extended_Pictographic}/u;

    const targetFiles = [
      ...collectFiles(path.join(REPO_ROOT, 'design/design-system'), /\.md$/),
      ...collectFiles(path.join(REPO_ROOT, 'prototype/ios-app/src'), /\.(ts|tsx|css)$/)
    ];
    const standaloneHtml = path.join(REPO_ROOT, 'prototype/post_comments_reader_ios_v2_6.html');
    if (fs.existsSync(standaloneHtml)) {
      targetFiles.push(standaloneHtml);
    }

    expect(targetFiles.length).toBeGreaterThan(10);

    for (const fileAbs of targetFiles) {
      const content = fs.readFileSync(fileAbs, 'utf8');
      const rel = path.relative(REPO_ROOT, fileAbs);

      for (const word of bannedWords) {
        expect(content.includes(word), `${rel} contains banned term: ${word}`).toBe(false);
      }
      for (const badId of bannedIds) {
        expect(content.includes(badId), `${rel} contains banned OCR id: ${badId}`).toBe(false);
      }
      expect(emojiPattern.test(content), `${rel} contains decorative emoji`).toBe(false);
    }
  });

  it('enforces unslop prose rules across design/design-system markdown files', () => {
    const docFiles = collectFiles(path.join(REPO_ROOT, 'design/design-system'), /\.md$/);
    expect(docFiles.length).toBeGreaterThanOrEqual(5);

    for (const fileAbs of docFiles) {
      const rel = path.relative(REPO_ROOT, fileAbs);
      const lines = fs.readFileSync(fileAbs, 'utf8').split('\n');

      lines.forEach((line, idx) => {
        const lineNo = idx + 1;
        const strippedCodeAndMath = line.replace(/`[^`]*`/g, '').replace(/\$[^$]*\$/g, '');

        expect(
          /[—–（）]/.test(strippedCodeAndMath),
          `${rel}:${lineNo} contains dash or full-width parenthesis`
        ).toBe(false);

        expect(
          /\*\*[^*]+\*\*\s*[:：]/.test(line),
          `${rel}:${lineNo} contains bold-label-colon restatement pattern`
        ).toBe(false);

        const trimmed = strippedCodeAndMath.trim();
        if (trimmed.includes('：')) {
          expect(
            trimmed.endsWith('：'),
            `${rel}:${lineNo} uses mid-sentence full-width colon as connector`
          ).toBe(true);
        }
      });
    }
  });

  it('guarantees shadcn/ui Director Preferences sheet contains zero free-text prompt inputs', () => {
    const store = new PrototypeStore();
    store.setDirectorSheetOpen(true);
    const html = renderToStaticMarkup(
      <DirectorPreferencesSheet state={store.getState()} store={store} />
    );

    expect(html).toContain('编导偏好');
    expect(html.includes('<textarea')).toBe(false);
    expect(html.includes('<input')).toBe(false);
  });

  it('enforces mandatory authentication gate and blocks unauthenticated Share Extension queue insertion until sign-in completes', () => {
    const store = new PrototypeStore();
    const initialCount = store.getState().posts.length;

    store.enterUnauthenticatedGate();
    const authHtml = renderToStaticMarkup(
      <IosDeviceViewport state={store.getState()} store={store} />
    );
    // A first run starts on the intro; 跳过 and 开始使用 lead to 登录或注册.
    expect(authHtml).toContain('data-slot="intro"');
    expect(authHtml).toContain('跳过');
    expect(authHtml).not.toContain('通过 Apple 继续');
    expect(authHtml).not.toContain('主底部导航');
    expect(authHtml).not.toContain('CN-Region');
    expect(authHtml).not.toContain('Global-Region');

    store.triggerShareSheetScenario('PUBLIC_DIRECT_OK');
    expect(store.getState().posts.length).toBe(initialCount);
    expect(store.getState().pendingShareIntent).not.toBeNull();

    store.dismissShareOverlay();
    expect(store.getState().pendingShareIntent).toBeNull();
    store.completeSignIn();
    expect(store.getState().posts.length).toBe(initialCount);

    store.enterUnauthenticatedGate();
    store.triggerShareSheetScenario('PUBLIC_DIRECT_OK');
    store.openMainAppFromShareOverlay();
    // Arriving from a shared link skips the intro and shows the post that will be added.
    const shareGateHtml = renderToStaticMarkup(
      <IosDeviceViewport state={store.getState()} store={store} />
    );
    expect(shareGateHtml).toContain('data-slot="sign-in-or-up"');
    expect(shareGateHtml).toContain('data-slot="pending-share"');
    expect(shareGateHtml).toContain('通过 Apple 继续');
    // The welcome page offers Apple and email, and says why an account is needed.
    expect(shareGateHtml).toContain('用邮箱继续');
    expect(shareGateHtml).toContain('登录后同步你的收听队列与时长额度');
    expect(shareGateHtml).not.toContain('aria-label="邮箱地址"');

    // The email step keeps address and code on one screen; the code slots wait for 获取验证码.
    const emailHtml = renderToStaticMarkup(
      <EmailSignInScreen store={store} onBack={() => undefined} />
    );
    expect(emailHtml).toContain('aria-label="邮箱地址"');
    expect(emailHtml).toContain('aria-label="验证码"');
    expect(emailHtml).toContain('获取验证码');
    expect(emailHtml.match(/data-slot="code-slot"/g)).toHaveLength(6);
    expect(emailHtml).toContain('disabled=""');
    expect(emailHtml).not.toContain('data-slot="code-countdown"');
    expect(emailHtml).not.toContain('data-slot="code-status"');
    expect(shareGateHtml).toContain('服务条款');
    store.completeSignIn();
    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().posts.length).toBe(initialCount + 1);
  });

  it('disables ORIGINAL_AUDIO override on TIER_3 source posts, removes star and cache rows from options, and blocks DEEP density on non-PRO tiers', () => {
    const store = new PrototypeStore();
    store.selectPostForPlayback('post-tier3-georgian-archive', true);
    store.setPerPostOverride('ORIGINAL_AUDIO');
    expect(store.getState().perPostOverride).not.toBe('ORIGINAL_AUDIO');

    store.setPlaybackOptionsOpen(true);
    const rendered = renderToStaticMarkup(
      <IosDeviceViewport state={store.getState()} store={store} />
    );
    expect(rendered).toContain('该帖语种暂不支持原文朗读');
    expect(rendered).toContain('aria-disabled="true"');

    const optionsHtml = renderToStaticMarkup(
      <PlaybackOptionsSheet state={store.getState()} store={store} />
    );
    expect(optionsHtml).not.toContain('收藏这篇帖子');
    expect(optionsHtml).not.toContain('音频缓存');

    expect(store.getState().subscriptionTier).toBe('PLUS');
    store.setDensityTier('DEEP');
    expect(store.getState().directorPrefs.densityTier).toBe('STANDARD');
    expect(store.getState().deepTierUpgradeNoticeVisible).toBe(true);

    store.setSubscriptionTierForDemo('PRO');
    store.setDensityTier('DEEP');
    expect(store.getState().directorPrefs.densityTier).toBe('DEEP');
  });

  it('enforces Slider seeking, triple-click T_prev_guard branching, SHA-256 halt lock, and Lock-Screen privacy masking', () => {
    const store = new PrototypeStore();

    store.seekToAbsolutePostSec(120);
    expect(store.getState().activeUtteranceIndex).toBe(3);
    expect(store.getState().chapterElapsedSec).toBe(4);

    store.selectUtteranceIndex(2);
    store.setChapterElapsedSecForTest(24);
    store.previousOrRewindByGuard();
    expect(store.getState().activeUtteranceIndex).toBe(2);
    expect(store.getState().chapterElapsedSec).toBe(9);

    store.setChapterElapsedSecForTest(2);
    store.previousOrRewindByGuard();
    expect(store.getState().activeUtteranceIndex).toBe(1);

    const postTitle = store.getState().posts[0].postTitle;
    store.setLockScreenPreviewOpen(true);
    store.setLockScreenPrivacyEnabled(true);
    const maskedHtml = renderToStaticMarkup(
      <IosDeviceViewport state={store.getState()} store={store} />
    );
    expect(maskedHtml).toContain('音频内容播放中');
    expect(maskedHtml).not.toContain(postTitle);
    store.setLockScreenPreviewOpen(false);

    store.setPlaybackSimulationState('HALTED_INTEGRITY_VIOLATION');
    store.togglePlayPause();
    expect(store.getState().playbackKind).toBe('HALTED_INTEGRITY_VIOLATION');
  });

  it('renders queue cards with platform name, highlight slice, max 1 image, and collapsed +N badge', () => {
    const store = new PrototypeStore();
    const state = store.getState();
    const html = state.posts
      .map((post) =>
        renderToStaticMarkup(<PostCard post={post} state={state} onSelect={() => undefined} />)
      )
      .join('');

    expect(html).toContain('Hacker News');
    expect(html).toContain('V2EX');
    expect(html).toContain('Rust 社区');
    expect(html).toContain('LINUX DO');
    expect(html).toContain('需要登录');
    expect(html).toContain('+1');
    expect(html).toContain('+2');

    const imageSlots = html.match(/data-slot="post-card-image"/g) ?? [];
    expect(imageSlots.length).toBe(3);
  });

  it('supports previous/next post skipping in player and mini bar with site credential gating and halted recovery', () => {
    const store = new PrototypeStore();
    expect(store.getState().activePostId).toBe('post-sample-en-sqlite');
    expect(getAdjacentPostId(store.getState(), -1)).toBeNull();
    expect(getAdjacentPostId(store.getState(), 1)).toBe('post-zh-commute-headphone');

    store.skipToAdjacentPost(-1);
    expect(store.getState().activePostId).toBe('post-sample-en-sqlite');

    store.setNowPlayingExpanded(true);
    store.skipToAdjacentPost(1);
    expect(store.getState().activePostId).toBe('post-zh-commute-headphone');
    expect(store.getState().isNowPlayingExpanded).toBe(true);

    store.skipToAdjacentPost(1);
    expect(store.getState().activePostId).toBe('post-tier3-georgian-archive');

    store.setPlaybackSimulationState('HALTED_INTEGRITY_VIOLATION');
    const haltedHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(haltedHtml).toContain('aria-label="上一篇"');
    expect(haltedHtml).toContain('aria-label="下一篇"');

    store.skipToAdjacentPost(-1);
    expect(store.getState().activePostId).toBe('post-zh-commute-headphone');
    expect(store.getState().playbackKind).toBe('PLAYING_CLOUD_PRIMARY');

    store.selectPostForPlayback('post-tier3-georgian-archive', false);
    store.skipToAdjacentPost(1);
    expect(store.getState().activePostId).toBe('post-tier3-georgian-archive');
    expect(store.getState().isSiteLoginSheetOpen).toBe(true);
    expect(store.getState().siteLoginTargetDomain).toBe('linux.do');
  });

  it('uses a single global switch in the player to toggle original text on cross-language posts only', () => {
    const store = new PrototypeStore();
    store.setNowPlayingExpanded(true);

    const hiddenHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(hiddenHtml).toContain('aria-label="显示原文"');
    expect(hiddenHtml).not.toContain('Never open SQLite inside a Share Extension');
    expect(hiddenHtml).not.toContain('收起原文');

    store.setOriginalTextShown(true);
    const shownHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(shownHtml).toContain('Never open SQLite inside a Share Extension');

    const queueHtml = renderToStaticMarkup(
      <IosDeviceViewport
        state={{ ...store.getState(), isNowPlayingExpanded: false }}
        store={store}
      />
    );
    expect(queueHtml).not.toContain('Never open SQLite inside a Share Extension');

    store.setPerPostOverride('ORIGINAL_AUDIO');
    const lockedOriginalHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(lockedOriginalHtml).toContain('当前为原文朗读');

    store.setPerPostOverride('AUTO');
    store.selectPostForPlayback('post-zh-commute-headphone', true);
    const sameLangHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(sameLangHtml).not.toContain('aria-label="显示原文"');
    expect(store.getState().isOriginalTextShown).toBe(true);
  });

  it('never exposes internal engineering jargon or removed UI strings across any rendered user interface state', () => {
    const forbiddenUserUiTerms = [
      'SHA-256',
      'AES-256',
      'LUFS',
      'dBTP',
      'PUBLIC',
      'PRIVATE',
      'TIER_3',
      'Tier 3',
      'SOLO_RADIO',
      'ROUNDTABLE',
      'FIRESIDE',
      'RAPID_FIRE',
      'CROWDSOURCED_LIST',
      '声线槽',
      'Chapter 0',
      'TUNING_WAIT',
      'FALLBACK_ALERT',
      'BOOKMARK_CONFIRM',
      'TOPIC_SWITCH',
      'WebKit',
      '切换到备用语音线路',
      '翻译播报',
      '账户区域',
      'CN-Region',
      'Global-Region',
      '正在准备音频'
    ];

    const scenarios: Array<{
      readonly name: string;
      readonly build: () => PrototypeStore;
    }> = [
      {
        name: 'default queue',
        build: () => new PrototypeStore()
      },
      {
        name: 'now playing expanded',
        build: () => {
          const s = new PrototypeStore();
          s.setNowPlayingExpanded(true);
          return s;
        }
      },
      {
        name: 'now playing options open',
        build: () => {
          const s = new PrototypeStore();
          s.setNowPlayingExpanded(true);
          s.setPlaybackOptionsOpen(true);
          return s;
        }
      },
      {
        name: 'director preferences open',
        build: () => {
          const s = new PrototypeStore();
          s.setNowPlayingExpanded(true);
          s.setDirectorSheetOpen(true);
          return s;
        }
      },
      {
        name: 'tier 3 post playback',
        build: () => {
          const s = new PrototypeStore();
          s.selectPostForPlayback('post-tier3-georgian-archive', true);
          return s;
        }
      },
      {
        name: 'settings screen',
        build: () => {
          const s = new PrototypeStore();
          s.selectTab('SETTINGS');
          return s;
        }
      },
      {
        name: 'starred screen',
        build: () => {
          const s = new PrototypeStore();
          s.selectHomeTab('STARRED');
          return s;
        }
      },
      {
        name: 'buffering tuning wait',
        build: () => {
          const s = new PrototypeStore();
          s.setPlaybackSimulationState('BUFFERING_TUNING_WAIT');
          s.setNowPlayingExpanded(false);
          return s;
        }
      },
      {
        name: 'cloud hedged secondary',
        build: () => {
          const s = new PrototypeStore();
          s.setPlaybackSimulationState('PLAYING_CLOUD_HEDGED_SECONDARY');
          return s;
        }
      },
      {
        name: 'integrity halted state',
        build: () => {
          const s = new PrototypeStore();
          s.setPlaybackSimulationState('HALTED_INTEGRITY_VIOLATION');
          return s;
        }
      },
      {
        name: 'account erasure confirm dialog',
        build: () => {
          const s = new PrototypeStore();
          s.openHighRiskDialog('ACCOUNT_ERASURE');
          return s;
        }
      },
      {
        name: 'share public overlay',
        build: () => {
          const s = new PrototypeStore();
          s.triggerShareSheetScenario('PUBLIC_DIRECT_OK');
          return s;
        }
      },
      {
        name: 'share auth-site overlay',
        build: () => {
          const s = new PrototypeStore();
          s.triggerShareSheetScenario('AUTH_SITE_DEFERRED');
          return s;
        }
      },
      {
        name: 'share unauthenticated overlay',
        build: () => {
          const s = new PrototypeStore();
          s.enterUnauthenticatedGate();
          s.triggerShareSheetScenario('PUBLIC_DIRECT_OK');
          return s;
        }
      }
    ];
    const extraBuilds: Array<[string, (s: PrototypeStore) => void]> = [
      ['search', (s) => s.setSearchSheetOpen(true)],
      ['notifications', (s) => s.setNotificationsSheetOpen(true)],
      [
        'notifications empty',
        (s) => {
          s.clearNotificationsForDemo();
          s.setNotificationsSheetOpen(true);
        }
      ],
      ['post actions feed', (s) => s.openPostActions('post-rec-v2ex-earbuds', 'FEED')],
      [
        'post actions starred delete confirm',
        (s) => {
          s.selectHomeTab('STARRED');
          s.requestUnstar('post-zh-commute-headphone');
        }
      ],
      ['add link input', (s) => s.openAddLinkSheet()],
      [
        'add link checking',
        (s) => {
          s.openAddLinkSheet();
          s.pasteLinkFromClipboard();
        }
      ],
      [
        'add link invalid',
        (s) => {
          s.openAddLinkSheet();
          s.checkLink('not a link', 'INPUT');
        }
      ],
      [
        'add link no clipboard link',
        (s) => {
          s.setClipboardHasPostLinkForDemo(false);
          s.openAddLinkSheet();
          s.setLinkDraft('https://lwn.net/Articles/1/');
        }
      ],
      [
        'add link confirm',
        (s) => {
          vi.useFakeTimers();
          s.openAddLinkSheet();
          s.pasteLinkFromClipboard();
          vi.advanceTimersByTime(LINK_CHECK_MS);
          vi.useRealTimers();
        }
      ],
      [
        'add link scan',
        (s) => {
          s.openAddLinkSheet();
          s.setAddLinkMode('SCAN');
        }
      ],
      ['scan camera denied', (s) => s.setAddLinkIssueForDemo('CAMERA_DENIED')],
      [
        'scan not a post',
        (s) => {
          s.setAddLinkIssueForDemo('NOT_POST_QR');
          s.completeQrScanForDemo();
        }
      ],
      [
        'playlist sheet',
        (s) => {
          s.setNowPlayingExpanded(true);
          s.setPlaylistSheetOpen(true);
        }
      ],
      [
        'playlist empty',
        (s) => {
          s.clearPlaylistForDemo();
          s.setNowPlayingExpanded(true);
          s.setPlaylistSheetOpen(true);
        }
      ],
      ['feed loading', (s) => s.setFeedStatusForDemo('LOADING')],
      ['feed empty', (s) => s.setFeedStatusForDemo('EMPTY')],
      ['feed error', (s) => s.setFeedStatusForDemo('ERROR')],
      ['feed offline', (s) => s.setFeedStatusForDemo('OFFLINE')]
    ];
    for (const [name, apply] of extraBuilds) {
      scenarios.push({
        name,
        build: () => {
          const s = new PrototypeStore();
          apply(s);
          return s;
        }
      });
    }

    for (const page of SETTINGS_SUBPAGES) {
      scenarios.push({
        name: `settings page ${page}`,
        build: () => {
          const s = new PrototypeStore();
          s.selectTab('SETTINGS');
          s.setSettingsPage(page);
          return s;
        }
      });
    }

    for (const scenario of scenarios) {
      const store = scenario.build();
      const html = renderToStaticMarkup(
        <IosDeviceViewport state={store.getState()} store={store} />
      );
      for (const term of forbiddenUserUiTerms) {
        expect(html.includes(term), `${scenario.name} rendered forbidden term "${term}"`).toBe(
          false
        );
      }
      if (scenario.name === 'buffering tuning wait') {
        expect(
          html.includes('role="alert"'),
          `${scenario.name} rendered buffering alert banner`
        ).toBe(false);
      }
    }
  });

  it('implements Apple Fluid Interfaces momentum projection, rubber-banding, velocity tracking, and sheet grabber / slider scrubbing hooks', () => {
    expect(Math.round(projectMomentum(1000, 0.998))).toBe(499);
    expect(projectMomentum(0, 0.998)).toBe(0);

    const smallPull = rubberband(-40, 260, 0.55);
    const largePull = rubberband(-200, 260, 0.55);
    expect(smallPull).toBeLessThan(0);
    expect(Math.abs(smallPull)).toBeLessThan(40);
    expect(Math.abs(largePull)).toBeGreaterThan(Math.abs(smallPull));
    expect(Math.abs(largePull)).toBeLessThan(200);

    const tracker = new VelocityTracker(100);
    tracker.reset(0, 0);
    tracker.addSample(50, 50);
    tracker.addSample(120, 100);
    expect(Math.round(tracker.getVelocityPxPerSec())).toBe(1200);

    const spring = new FluidSpring(120);
    let latest = 120;
    let completed = false;
    spring.animateTo(0, {
      dampingRatio: 1.0,
      responseSec: 0.34,
      onUpdate: (v) => {
        latest = v;
      },
      onComplete: () => {
        completed = true;
      }
    });
    expect(latest).toBe(0);
    expect(completed).toBe(true);

    const store = new PrototypeStore();
    store.setNowPlayingExpanded(true);
    store.setPlaybackOptionsOpen(true);
    const html = renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    expect(html).toContain('data-slot="sheet-grabber-zone"');
    expect(html).toContain('data-scrubbing="false"');
  });

  it('holds non-sample posts at the quota gate once monthly synthesis time is used up, and keeps preset samples exempt', () => {
    const store = new PrototypeStore();
    store.setQuotaExhaustedForDemo(true);

    store.selectPostForPlayback('post-sample-en-sqlite', true);
    expect(store.getState().quotaGatePostId).toBeNull();
    expect(store.getState().activePostId).toBe('post-sample-en-sqlite');

    store.selectPostForPlayback('post-zh-commute-headphone', true);
    expect(store.getState().quotaGatePostId).toBe('post-zh-commute-headphone');
    expect(store.getState().activePostId).toBe('post-sample-en-sqlite');

    store.resolveQuotaGateWithLocalVoice();
    expect(store.getState().quotaGatePostId).toBeNull();
    expect(store.getState().activePostId).toBe('post-zh-commute-headphone');
    expect(store.getState().playbackKind).toBe('PLAYING_LOCAL_OFFLINE_FALLBACK');

    store.selectPostForPlayback('post-tier3-georgian-archive', true);
    const gateHtml = renderToStaticMarkup(
      <IosDeviceViewport state={store.getState()} store={store} />
    );
    expect(gateHtml).toContain('本月合成时长已用完');
    expect(gateHtml).toContain('本机暂无对应语言包');
    store.resolveQuotaGateWithLocalVoice();
    expect(store.getState().activePostId).toBe('post-zh-commute-headphone');

    store.dismissQuotaGate();
    store.upgradeTierForDemo();
    expect(store.getState().subscriptionTier).toBe('PRO');
    store.selectPostForPlayback('post-tier3-georgian-archive', true);
    expect(store.getState().quotaGatePostId).toBeNull();
    expect(store.getState().playbackKind).toBe('PLAYING_CLOUD_PRIMARY');
  });

  it('shows author names, a post body card with a view-original entry, in-app browser state, and playback rate in options without a security section', () => {
    const store = new PrototypeStore();
    store.setNowPlayingExpanded(true);
    const playerHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(playerHtml).toContain('>mkaplan_dev<');
    expect(playerHtml).toContain('>匿名用户<');
    expect(playerHtml.match(/data-slot="speaking-indicator"/g)?.length).toBe(1);
    store.togglePlayPause();
    expect(
      renderToStaticMarkup(<NowPlayingSheet state={store.getState()} store={store} />)
    ).not.toContain('speaking-indicator');
    store.togglePlayPause();
    expect(playerHtml).not.toContain('评论者 C');
    expect(playerHtml).toContain('data-slot="post-body"');
    expect(playerHtml).not.toContain('data-slot="post-body-card"');
    expect(playerHtml).not.toContain('在 Hacker News 打开');
    expect(playerHtml).toContain('查看原帖');

    store.openInAppBrowser();
    expect(store.getState().isInAppBrowserOpen).toBe(true);
    store.setNowPlayingExpanded(false);
    expect(store.getState().isInAppBrowserOpen).toBe(false);

    store.setNowPlayingExpanded(true);
    store.setPlaybackRate(1.5);
    expect(store.getState().playbackRate).toBe(1.5);
    store.setPlaybackOptionsOpen(true);
    const optionsHtml = renderToStaticMarkup(
      <PlaybackOptionsSheet state={store.getState()} store={store} />
    );
    expect(optionsHtml).toContain('播放倍速');
    expect(optionsHtml).toContain('1.25x');
    expect(optionsHtml).not.toContain('安全信息');
    expect(optionsHtml).not.toContain('原文校验');
  });

  it('drops the active-line highlight as soon as an utterance has finished playing, including the last one, and replays from the start', () => {
    const store = new PrototypeStore();
    store.setNowPlayingExpanded(true);
    const post = store.getState().posts[0];
    const lastIdx = (post?.utterances.length ?? 1) - 1;
    store.selectUtteranceIndex(lastIdx);
    expect(
      renderToStaticMarkup(<NowPlayingSheet state={store.getState()} store={store} />)
    ).toContain('data-active="true"');

    store.advancePlaybackTickSec(9999);
    expect(store.getState().playbackKind).toBe('PAUSED');
    const endedHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(endedHtml).not.toContain('data-active="true"');
    expect(endedHtml).not.toContain('speaking-indicator');

    store.togglePlayPause();
    expect(store.getState().activeUtteranceIndex).toBe(0);
    expect(store.getState().playbackKind).toBe('PLAYING_CLOUD_PRIMARY');
  });

  it('moves the highlight straight to the next line when a fractional-speed tick rounds up to the end', () => {
    const store = new PrototypeStore();
    store.selectUtteranceIndex(0);
    const dur = store.getState().posts[0]?.utterances[0]?.durationSec ?? 0;
    store.setChapterElapsedSecForTest(dur - 1);
    store.advancePlaybackTickSec(0.5);
    expect(store.getState().activeUtteranceIndex).toBe(1);
    expect(store.getState().chapterElapsedSec).toBe(0);
  });

  it('treats the total length as unknown while the script streams in: ready-only transcript, bounded seek, waits at the stream edge, then resumes', () => {
    const store = new PrototypeStore();
    store.startStreamingDemo();
    expect(store.getState().generationReadyCount).toBe(3);

    const html = renderToStaticMarkup(<NowPlayingSheet state={store.getState()} store={store} />);
    expect(html).toContain('已准备 3 段');
    expect(html).toContain('正在生成后续评论');
    expect(html).toContain('data-open-ended="true"');
    expect(html).toContain('data-slot="slider-open-end"');
    expect(html).not.toContain('评论者 B');

    const post = store.getState().posts[0];
    const third = post?.utterances[2];
    const readyEnd = (third?.startOffsetSec ?? 0) + (third?.durationSec ?? 0);
    store.seekToAbsolutePostSec(99999);
    expect(store.getState().activeUtteranceIndex).toBe(2);
    expect(store.getState().chapterElapsedSec).toBe(third?.durationSec);
    expect((third?.startOffsetSec ?? 0) + store.getState().chapterElapsedSec).toBe(readyEnd);

    store.selectUtteranceIndex(5);
    expect(store.getState().activeUtteranceIndex).toBe(2);

    store.selectUtteranceIndex(2);
    store.advancePlaybackTickSec(9999);
    expect(store.getState().playbackKind).toBe('BUFFERING_TUNING_WAIT');
    store.markNextUtteranceReady();
    expect(store.getState().generationReadyCount).toBe(4);
    expect(store.getState().activeUtteranceIndex).toBe(3);
    expect(store.getState().playbackKind).toBe('PLAYING_CLOUD_PRIMARY');

    store.markNextUtteranceReady();
    store.markNextUtteranceReady();
    expect(store.getState().generationReadyCount).toBeNull();
    const doneHtml = renderToStaticMarkup(
      <NowPlayingSheet state={store.getState()} store={store} />
    );
    expect(doneHtml).not.toContain('已准备');
    expect(doneHtml).toContain('data-open-ended="false"');
    expect(doneHtml).not.toContain('slider-open-end');
  });

  it('keeps every existing settings capability reachable and adds the new modules', () => {
    const render = (page: (typeof SETTINGS_SUBPAGES)[number] | 'ROOT') => {
      const store = new PrototypeStore();
      store.selectTab('SETTINGS');
      store.setSettingsPage(page);
      return renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    };

    const root = render('ROOT');
    for (const label of [
      '播报设置',
      'App 通知',
      'App 语言',
      '外观',
      '存储空间',
      '隐私与安全',
      '订阅管理',
      '帮助中心',
      '关于'
    ]) {
      expect(root, `root is missing ${label}`).toContain(label);
    }
    expect(root).not.toContain('安全与访问');
    expect(root).not.toContain('App 存储管理');

    const about = render('ABOUT');
    for (const label of ['服务条款', '隐私政策', '法律声明', '2.6.0']) {
      expect(about, `about is missing ${label}`).toContain(label);
    }

    const account = render('ACCOUNT');
    expect(account).toContain('退出登录');
    expect(account).toContain('注销账号');
    expect(account).not.toContain('归属地区');
    expect(account).not.toContain('中国大陆');

    const storage = render('STORAGE');
    expect(storage).toContain('清除本机数据');
    expect(storage).toContain('音频缓存');

    const security = render('SECURITY');
    expect(security).toContain('锁屏隐私模式');
    expect(security).not.toContain('预览锁屏效果');
    expect(security).not.toContain('linux.do');

    const subscription = render('SUBSCRIPTION');
    expect(subscription).not.toContain('本月合成时长');
    expect(subscription).not.toContain('role="progressbar"');
    expect(subscription).toContain('价格以 App Store 显示为准');
    expect(subscription).toContain('data-slot="subscription-hero"');
    expect(subscription).toContain('data-slot="plan-table"');
    expect(subscription).toContain('data-slot="player-preview"');
    expect(subscription).toContain('data-slot="upgrade-summary"');
    expect(subscription).toContain('服务条款');
    expect(subscription).toContain('隐私政策');
    expect(subscription).toContain('全部解锁');
    expect(subscription).toContain('data-slot="upgrade-cta"');
    expect(subscription).not.toMatch(/USD|\$\d/);

    const playback = render('PLAYBACK');
    expect(TARGET_LANG_OPTIONS.length).toBe(16);
    expect(playback).not.toContain('<select');
    expect(playback).toContain('播报语言');
    expect(playback).toContain('免译语言');
  });

  it('signs out by destroying local data, keeping the cloud account, and returning to the gate', () => {
    const store = new PrototypeStore();
    store.selectTab('SETTINGS');
    store.setSettingsPage('ACCOUNT');
    store.openSiteAuthorizationSheet('linux.do');
    store.completeSiteAuthorizationInKeychain();
    store.openHighRiskDialog('SIGN_OUT');
    store.confirmHighRiskAction();

    const s = store.getState();
    expect(s.isAuthenticated).toBe(false);
    expect(s.settingsPage).toBe('ROOT');
    expect(s.siteCredentials.every((c) => !c.isAuthorizedInKeychain)).toBe(true);
    expect(s.posts.every((p) => p.isPresetSample)).toBe(true);
    expect(s.audioCacheUsedMb).toBe(0);
    expect(s.subscriptionTier).toBe('PLUS');
    expect(s.highRiskDialog).toBe('NONE');
  });

  it('pops a settings subpage when the settings tab is tapped again, and resets it on the sign-in gate', () => {
    const store = new PrototypeStore();
    store.selectTab('SETTINGS');
    store.setSettingsPage('STORAGE');
    store.selectTab('SETTINGS');
    expect(store.getState().settingsPage).toBe('ROOT');

    store.setSettingsPage('SECURITY');
    store.enterUnauthenticatedGate();
    expect(store.getState().settingsPage).toBe('ROOT');
  });

  it('resolves appearance, edits passthrough languages, and honours the continuous play preference', () => {
    const store = new PrototypeStore();
    store.setAppearance('DARK');
    expect(store.getState().theme).toBe('dark');
    store.setAppearance('SYSTEM');
    expect(store.getState().appearance).toBe('SYSTEM');
    expect(['light', 'dark']).toContain(store.getState().theme);
    store.setAppearance('LIGHT');
    expect(store.getState().theme).toBe('light');

    store.togglePassthroughLanguage('ja-JP');
    expect(store.getState().passthroughLangs).toContain('ja-JP');
    store.togglePassthroughLanguage('ja-JP');
    expect(store.getState().passthroughLangs).not.toContain('ja-JP');

    const first = store.getState().activePostId;
    const lastIdx = (store.getState().posts[0]?.utterances.length ?? 1) - 1;
    store.selectUtteranceIndex(lastIdx);
    store.advancePlaybackTickSec(9999);
    expect(store.getState().activePostId).toBe(first);

    store.setAppPreference('isAutoPlayNextEnabled', true);
    store.selectUtteranceIndex(lastIdx);
    store.advancePlaybackTickSec(9999);
    expect(store.getState().activePostId).not.toBe(first);
  });

  it('opens legal documents in the in-app browser without post details, and a post link clears the document', () => {
    const store = new PrototypeStore();
    store.openDocumentInAppBrowser({
      title: '服务条款',
      url: 'https://www.example.com/legal/terms'
    });
    const docHtml = renderToStaticMarkup(
      <InAppBrowserSheet state={store.getState()} store={store} />
    );
    expect(docHtml).toContain('服务条款');
    expect(docHtml).toContain('www.example.com');
    expect(docHtml).toContain('占位页面');
    expect(docHtml).not.toContain('mkaplan_dev');

    store.openInAppBrowser();
    expect(store.getState().browserDocument).toBeNull();
    store.closeInAppBrowser();
    expect(store.getState().isInAppBrowserOpen).toBe(false);
  });

  it('has no bottom tab bar; only home shows the mini player and add button, and settings opens from 更多 at its root', () => {
    const renderStore = (s: PrototypeStore) =>
      renderToStaticMarkup(<IosDeviceViewport state={s.getState()} store={s} />);

    const home = new PrototypeStore();
    const homeHtml = renderStore(home);
    expect(homeHtml).not.toContain('主底部导航');
    expect(homeHtml).toContain('aria-label="下一篇"');
    expect(homeHtml).toContain('data-slot="add-link-fab"');
    expect(homeHtml).toContain('aria-label="搜索"');
    expect(homeHtml).toContain('aria-label="更多"');
    expect(homeHtml).toContain('通知');
    expect(homeHtml).toContain('>推荐<');
    expect(homeHtml).toContain('>收藏<');

    const pages: Array<[string, (s: PrototypeStore) => void]> = [
      ['settings root', (s) => s.selectTab('SETTINGS')],
      ...SETTINGS_SUBPAGES.map((page): [string, (s: PrototypeStore) => void] => [
        `settings ${page}`,
        (s) => {
          s.selectTab('SETTINGS');
          s.setSettingsPage(page);
        }
      ])
    ];
    for (const [name, apply] of pages) {
      const s = new PrototypeStore();
      apply(s);
      const html = renderStore(s);
      expect(html, `${name} shows the mini player`).not.toContain('aria-label="下一篇"');
      expect(html, `${name} shows the add button`).not.toContain('data-slot="add-link-fab"');
    }

    // Search and notifications are bottom sheets over the current screen, not pages.
    for (const open of [
      (s: PrototypeStore) => s.setSearchSheetOpen(true),
      (s: PrototypeStore) => s.setNotificationsSheetOpen(true)
    ]) {
      const s = new PrototypeStore();
      open(s);
      const html = renderStore(s);
      expect(s.getState().activeTab).toBe('HOME');
      expect(html).toContain('data-slot="sheet-overlay"');
      expect(html).toContain('>推荐<');
    }

    const nav = new PrototypeStore();
    nav.selectTab('SETTINGS');
    nav.setSettingsPage('STORAGE');
    nav.goHome();
    nav.selectTab('SETTINGS');
    expect(nav.getState().settingsPage).toBe('ROOT');
    nav.goHome();
    expect(nav.getState().activeTab).toBe('HOME');
  });

  it('moves a recommended post into the playlist through the playback gates, and walks next and previous within the playlist only', () => {
    const store = new PrototypeStore();
    const recId = store.getState().recommendedPosts[0]?.postId ?? '';
    store.addRecommendedToPlaylist(recId, false);
    expect(store.getState().recommendedPosts.some((p) => p.postId === recId)).toBe(false);
    expect(getPlaylistPosts(store.getState()).at(-1)?.postId).toBe(recId);
    expect(store.getState().activePostId).toBe('post-sample-en-sqlite');

    store.setQuotaExhaustedForDemo(true);
    const second = store.getState().recommendedPosts[0]?.postId ?? '';
    store.addRecommendedToPlaylist(second, true);
    expect(store.getState().quotaGatePostId).toBe(second);
    expect(store.getState().activePostId).toBe('post-sample-en-sqlite');

    const playlist = getPlaylistPosts(store.getState());
    expect(playlist.some((p) => p.isPresetSample)).toBe(false);
    expect(getAdjacentPostId(store.getState(), 1)).toBe(playlist[0]?.postId);
  });

  it('checks typed, pasted and scanned links, then opens the confirm sheet; shows 粘贴 only with a clipboard link and 添加 once typed', () => {
    vi.useFakeTimers();
    try {
      const store = new PrototypeStore();
      const before = getPlaylistPosts(store.getState()).length;
      const renderSheet = () =>
        renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);

      store.openAddLinkSheet();
      expect(store.getState().addLinkMode).toBe('INPUT');
      const emptyHtml = renderSheet();
      expect(emptyHtml).toContain('扫描二维码');
      expect(emptyHtml).toContain('粘贴');

      store.setClipboardHasPostLinkForDemo(false);
      expect(renderSheet()).not.toContain('>粘贴<');
      expect(store.pasteLinkFromClipboard()).toBe(false);
      store.setLinkDraft('not a link');
      expect(renderSheet()).toContain('>添加<');
      store.submitLinkDraft();
      expect(store.getState().linkCheck.status).toBe('FAILED');
      expect(store.getState().addLinkMode).toBe('INPUT');
      expect(renderSheet()).toContain('这不是有效的帖子链接');
      store.setLinkDraft('not a link!');
      expect(renderSheet()).not.toContain('这不是有效的帖子链接');
      store.setClipboardHasPostLinkForDemo(true);

      store.openAddLinkSheet();
      expect(store.pasteLinkFromClipboard()).toBe(true);
      expect(store.getState().linkCheck.status).toBe('CHECKING');
      const checkingHtml = renderSheet();
      expect(checkingHtml).toContain('正在检测链接');
      expect(checkingHtml).not.toContain('>粘贴<');
      expect(checkingHtml).not.toContain('立即播放');
      vi.advanceTimersByTime(LINK_CHECK_MS);
      expect(store.getState().linkCheck.status).toBe('PASSED');
      expect(store.getState().addLinkMode).toBe('CONFIRM');
      const passedHtml = renderSheet();
      expect(passedHtml).toContain('加入播放列表');
      expect(passedHtml).toContain('立即播放');

      store.confirmCheckedLink(false);
      expect(store.getState().addLinkMode).toBe('CLOSED');
      expect(getPlaylistPosts(store.getState()).length).toBe(before + 1);
      expect(store.getState().activePostId).toBe('post-sample-en-sqlite');

      store.setAddLinkIssueForDemo('CAMERA_DENIED');
      store.completeQrScanForDemo();
      expect(store.getState().addLinkMode).toBe('SCAN');
      expect(renderSheet()).toContain('没有相机权限');

      store.setAddLinkIssueForDemo('NOT_POST_QR');
      store.completeQrScanForDemo();
      expect(store.getState().addLinkMode).toBe('SCAN');
      expect(store.getState().linkCheck.failure).toBe('NOT_POST_QR');
      expect(renderSheet()).toContain('重新扫描');
      store.rescanQr();
      expect(store.getState().linkCheck.status).toBe('IDLE');

      store.openAddLinkSheet();
      store.setAddLinkMode('SCAN');
      store.completeQrScanForDemo();
      expect(store.getState().addLinkMode).toBe('SCAN');
      expect(renderSheet()).toContain('正在检测链接');
      vi.advanceTimersByTime(LINK_CHECK_MS);
      expect(store.getState().addLinkMode).toBe('CONFIRM');
      store.confirmCheckedLink(true);
      const playlist = getPlaylistPosts(store.getState());
      expect(playlist.length).toBe(before + 2);
      expect(store.getState().activePostId).toBe(playlist.at(-1)?.postId);

      store.setQuotaExhaustedForDemo(true);
      store.openAddLinkSheet();
      store.pasteLinkFromClipboard();
      vi.advanceTimersByTime(LINK_CHECK_MS);
      store.confirmCheckedLink(true);
      expect(store.getState().quotaGatePostId).toBe(
        getPlaylistPosts(store.getState()).at(-1)?.postId
      );
    } finally {
      vi.useRealTimers();
    }

    const store = new PrototypeStore();
    const sheetHtml = renderToStaticMarkup(
      <IosDeviceViewport
        state={{ ...store.getState(), addLinkMode: 'SCAN', addLinkIssue: 'NONE' }}
        store={store}
      />
    );
    expect(sheetHtml).not.toContain('相册');
  });

  it('marks notifications read on leaving, routes each kind, and clears notifications and recommendations on local wipe', () => {
    const store = new PrototypeStore();
    expect(store.getState().notifications.some((n) => !n.isRead)).toBe(true);
    store.setNotificationsSheetOpen(true);
    const sheetHtml = renderToStaticMarkup(
      <IosDeviceViewport state={store.getState()} store={store} />
    );
    expect(sheetHtml.indexOf('新通知')).toBeLessThan(sheetHtml.indexOf('更早'));
    expect(sheetHtml).toContain('去收听');
    expect(store.getState().notifications.some((n) => !n.isRead)).toBe(true);
    store.setNotificationsSheetOpen(false);
    expect(store.getState().notifications.every((n) => n.isRead)).toBe(true);

    store.setNotificationsSheetOpen(true);
    store.openNotification('ntf-fetch-ready-1');
    expect(store.getState().isNotificationsSheetOpen).toBe(false);
    expect(store.getState().isNowPlayingExpanded).toBe(true);

    store.setSearchSheetOpen(true);
    store.playPostNow('post-rec-v2ex-earbuds');
    expect(store.getState().isSearchSheetOpen).toBe(false);

    store.openNotification('ntf-subscription-1');
    expect(store.getState().activeTab).toBe('SETTINGS');
    expect(store.getState().settingsPage).toBe('SUBSCRIPTION');

    store.addRecommendedToPlaylist(store.getState().recommendedPosts[0]?.postId ?? '', false);
    store.openHighRiskDialog('CRYPTO_WIPE_LOCAL');
    store.confirmHighRiskAction();
    expect(store.getState().notifications).toHaveLength(0);
    expect(store.getState().recommendedPosts.length).toBe(3);
    expect(getPlaylistPosts(store.getState())).toHaveLength(0);
  });

  it('leads 推荐 with the ribbon sample, keeps it out of 收藏, and deletes from 收藏 only after confirming', () => {
    const store = new PrototypeStore();
    const render = () =>
      renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    expect(store.getState().activePostId).toBe('post-sample-en-sqlite');
    const feedHtml = render();
    expect(feedHtml).toContain('data-slot="sample-ribbon"');
    expect(feedHtml.indexOf('样帖试听')).toBeLessThan(feedHtml.indexOf('Lobsters'));
    expect(feedHtml).toContain('data-slot="post-card-video"');
    expect(feedHtml).not.toContain('体验样帖');

    store.selectHomeTab('STARRED');
    const starredHtml = render();
    expect(starredHtml).not.toContain('data-slot="sample-ribbon"');
    expect(starredHtml).not.toContain('data-state="starred-empty"');
    expect(starredHtml).toContain('data-slot="post-card-more"');

    const starredId = 'post-zh-commute-headphone';
    store.openPostActions(starredId, 'STARRED');
    const sheetHtml = render();
    const order = ['加入播放列表', '接下来播放', '查看原文', '立即播放', '删除'].map((label) =>
      sheetHtml.indexOf(label === '加入播放列表' ? '已在播放列表' : `<span>${label}</span>`)
    );
    expect(order.every((idx) => idx > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    store.requestUnstar(starredId);
    expect(store.getState().postActionTarget).toBeNull();
    expect(render()).toContain('从收藏中删除这篇帖子？');
    store.cancelUnstar();
    expect(store.getState().posts.find((p) => p.postId === starredId)?.isStarred).toBe(true);
    store.requestUnstar(starredId);
    store.confirmUnstar();
    expect(store.getState().posts.find((p) => p.postId === starredId)?.isStarred).toBe(false);
    expect(getPlaylistPosts(store.getState()).some((p) => p.postId === starredId)).toBe(true);

    store.openPostActions('post-rec-v2ex-earbuds', 'FEED');
    expect(render()).not.toContain('<span>删除</span>');

    store.setAddLinkMode('SCAN');
    store.setPlaylistSheetOpen(true);
    store.enterUnauthenticatedGate();
    expect(store.getState().addLinkMode).toBe('CLOSED');
    expect(store.getState().isPlaylistSheetOpen).toBe(false);
  });

  it('queues from 更多 at the end or next, lets a sample join the playlist, and opens that card in the browser', () => {
    const store = new PrototypeStore();
    const sampleId = 'post-sample-en-sqlite';
    const recId = 'post-rec-lobsters-rust-audio';

    store.queuePost(recId, 'NEXT');
    let playlist = getPlaylistPosts(store.getState());
    expect(playlist[0]?.postId).toBe(recId);
    expect(store.getState().recommendedPosts.some((p) => p.postId === recId)).toBe(false);

    store.queuePost(sampleId, 'END');
    playlist = getPlaylistPosts(store.getState());
    expect(playlist.at(-1)?.postId).toBe(sampleId);
    expect(store.getState().posts.find((p) => p.postId === sampleId)?.isPresetSample).toBe(true);
    const before = getPlaylistPosts(store.getState()).length;
    store.queuePost(sampleId, 'END');
    expect(getPlaylistPosts(store.getState()).length).toBe(before);
    expect(store.getState().lastEarconBanner).toBe('已在播放列表');

    store.selectPostForPlayback('post-zh-commute-headphone', false);
    store.queuePost('post-rec-hn-sqlite-backup', 'NEXT');
    playlist = getPlaylistPosts(store.getState());
    const activeIdx = playlist.findIndex((p) => p.postId === 'post-zh-commute-headphone');
    expect(playlist[activeIdx + 1]?.postId).toBe('post-rec-hn-sqlite-backup');

    store.openPostSource('post-rec-v2ex-earbuds');
    expect(store.getState().isInAppBrowserOpen).toBe(true);
    const html = renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    const browser = html.slice(html.indexOf('aria-label="内置浏览器"'));
    expect(browser).toContain('降噪耳机通透模式下听长内容');
    store.closeInAppBrowser();
    store.openInAppBrowser();
    expect(store.getState().browserPostId).toBeNull();

    store.playPostNow('post-rec-v2ex-earbuds');
    expect(store.getState().activePostId).toBe('post-rec-v2ex-earbuds');
    expect(getPlaylistPosts(store.getState()).at(-1)?.postId).toBe('post-rec-v2ex-earbuds');
  });

  it('settles a half-height sheet at large, medium or dismissed from the projected drag end', () => {
    const medium = 324;
    expect(pickRestingOffset(-40, medium, 120)).toBe(0);
    expect(pickRestingOffset(100, medium, 120)).toBe(0);
    expect(pickRestingOffset(200, medium, 120)).toBe(medium);
    expect(pickRestingOffset(medium + 100, medium, 120)).toBe(medium);
    expect(pickRestingOffset(medium + 130, medium, 120)).toBe('DISMISS');
    expect(pickRestingOffset(80, null, 120)).toBe(0);
    expect(pickRestingOffset(130, null, 120)).toBe('DISMISS');
  });

  it('shows the total length instead of -00:00 once a post has finished, and no AI label line in the player header', () => {
    const store = new PrototypeStore();
    store.setNowPlayingExpanded(true);
    const post = store.getState().posts[0];
    const last = post?.utterances.at(-1);
    const totalSec = (last?.startOffsetSec ?? 0) + (last?.durationSec ?? 0);
    const finished = {
      ...store.getState(),
      activeUtteranceIndex: (post?.utterances.length ?? 1) - 1,
      chapterElapsedSec: last?.durationSec ?? 0
    };
    const html = renderToStaticMarkup(<IosDeviceViewport state={finished} store={store} />);
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    expect(html).not.toContain('-00:00');
    expect(html).toContain(`<span>${mm}:${ss}</span>`);
    expect(html).not.toContain('人工智能生成合成内容');
    expect(html).not.toContain('AI 合成音频');
  });

  it('signs in to a site on its own page in the in-app browser and drops the removed settings and notes', () => {
    const store = new PrototypeStore();
    store.openSiteAuthorizationSheet('linux.do');
    const html = renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    const login = html.slice(html.indexOf('aria-label="站点登录"'));
    expect(login).toContain('data-slot="site-login-page"');
    expect(login).toContain('登录到 linux.do');
    expect(login).toContain('aria-label="关闭内置浏览器"');
    expect(login).not.toContain('完成登录');
    store.completeSiteAuthorizationInKeychain();
    expect(store.getState().isSiteLoginSheetOpen).toBe(false);
    expect(
      store.getState().siteCredentials.find((c) => c.domain === 'linux.do')?.isAuthorizedInKeychain
    ).toBe(true);

    const pages = (['PLAYBACK', 'STORAGE', 'SECURITY'] as const).map((page) => {
      const s = new PrototypeStore();
      s.selectTab('SETTINGS');
      s.setSettingsPage(page);
      return renderToStaticMarkup(<IosDeviceViewport state={s.getState()} store={s} />);
    });
    for (const removed of [
      '预览锁屏效果',
      '复听本机缓存的音频不额外计时',
      '未收藏帖子保留',
      '操作提示音',
      '倍速播放不额外计时'
    ]) {
      expect(pages.join(''), removed).not.toContain(removed);
    }
  });

  it('lists only sites the user signed in to: empty by default, added on sign-in, removed on 退出', () => {
    const store = new PrototypeStore();
    expect(store.getState().siteCredentials).toHaveLength(0);
    store.openSiteAuthorizationSheet('linux.do');
    store.completeSiteAuthorizationInKeychain();
    expect(store.getState().siteCredentials.map((c) => c.domain)).toEqual(['linux.do']);
    store.selectTab('SETTINGS');
    store.setSettingsPage('SECURITY');
    const render = () =>
      renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    const list = render();
    expect(list).toContain('站点登录');
    expect(list).toContain('linux.do');
    expect(list).toContain('已登录');

    store.openSiteDetail('linux.do');
    const page = render();
    expect(page).toContain('登录状态');
    expect(page).toContain('data-slot="site-sign-out"');
    store.revokeSiteCredential('linux.do');
    expect(store.getState().siteCredentials).toHaveLength(0);
    expect(store.getState().settingsPage).toBe('SECURITY');
    expect(render()).not.toContain('站点登录');
  });

  it('keeps the custom type styles when cn merges them with a colour', () => {
    expect(cn('text-section-title text-foreground')).toBe('text-section-title text-foreground');
    expect(cn('text-card-title', 'text-muted-foreground')).toContain('text-card-title');
    expect(cn('text-[13px]', 'text-meta-caption')).toBe('text-meta-caption');
  });

  it('uses text-only buttons in the player toolbar, including the playlist entry', () => {
    const store = new PrototypeStore();
    store.setNowPlayingExpanded(true);
    const html = renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    const toolbar = html.slice(html.indexOf('data-slot="player-toolbar"'));
    const toolbarEnd = toolbar.indexOf('</div>');
    const toolbarHtml = toolbar.slice(0, toolbarEnd);
    expect(toolbarHtml).toContain('播放列表');
    expect(toolbarHtml).toContain('收藏');
    expect(toolbarHtml).not.toContain('<svg');
  });

  it('upgrades straight to a chosen higher tier, never downward, and PRO sees no upgrade button', () => {
    const store = new PrototypeStore();
    store.setSubscriptionTierForDemo('FREE');
    store.upgradeTierForDemo('PRO');
    expect(store.getState().subscriptionTier).toBe('PRO');

    store.upgradeTierForDemo('PLUS');
    expect(store.getState().subscriptionTier).toBe('PRO');

    store.selectTab('SETTINGS');
    store.setSettingsPage('SUBSCRIPTION');
    const html = renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);
    expect(html).not.toContain('data-slot="upgrade-cta"');
    expect(html).toContain('你已解锁全部能力');
    expect(html).toContain('恢复购买');
    expect(html).toContain('管理订阅');

    const free = new PrototypeStore();
    free.setSubscriptionTierForDemo('FREE');
    free.selectTab('SETTINGS');
    free.setSettingsPage('SUBSCRIPTION');
    const freeHtml = renderToStaticMarkup(
      <IosDeviceViewport state={free.getState()} store={free} />
    );
    expect(freeHtml).toContain('data-slot="upgrade-cta"');
    expect(freeHtml).toContain('升级为 PLUS');
    expect(freeHtml).toContain('推荐');
    expect(freeHtml).toContain('好讨论，值得被听见');
  });

  it('omits playback status on queue cards, places platform name and duration in card footer, hides mini player on empty queue, and survives worst-case long-string stress states', () => {
    const store = new PrototypeStore();
    store.selectHomeTab('STARRED');
    const queueHtml = renderToStaticMarkup(
      <IosDeviceViewport state={store.getState()} store={store} />
    );
    expect(queueHtml).toContain('data-slot="post-card-footer"');
    expect(queueHtml).not.toContain('正在播放');
    expect(queueHtml).not.toContain('当前发言：');
    expect(queueHtml).not.toContain('还剩 ');

    const emptyState = {
      ...store.getState(),
      posts: []
    };
    const emptyQueueHtml = renderToStaticMarkup(
      <IosDeviceViewport state={emptyState} store={store} />
    );
    expect(emptyQueueHtml).toContain('aria-label="添加帖子链接"');
    expect(emptyQueueHtml).not.toContain('aria-label="下一篇"');

    const basePost = store.getState().posts[0];
    const longToken =
      'https://sub.internal-engineering-archive.example.org/threads/0xdead10cc_super_long_unbreakable_identifier_segment_v2026';
    const stressPost = {
      ...basePost,
      postId: 'post-stress-single',
      platformName: 'sub.internal-engineering-archive.example.org',
      sourceDomain: 'sub.internal-engineering-archive.example.org',
      postTitle: `${longToken} 跨进程文件锁极端超长标题压力测试`,
      highlightTranslated: `${longToken} 超长无空格连续字符串摘要压力验证`,
      images: [],
      utterances: basePost.utterances.map((u, idx) =>
        idx === 0
          ? {
              ...u,
              cleanSourceText: longToken,
              translatedText: `${longToken} 译文段落折行测试`
            }
          : u
      )
    };
    const singlePostState = {
      ...store.getState(),
      posts: [stressPost],
      activePostId: 'post-stress-single',
      isNowPlayingExpanded: true,
      isSiteLoginSheetOpen: true,
      siteLoginTargetDomain: 'sub.internal-engineering-archive.example.org'
    };
    expect(getAdjacentPostId(singlePostState, -1)).toBeNull();
    expect(getAdjacentPostId(singlePostState, 1)).toBeNull();

    const stressHtml = renderToStaticMarkup(
      <IosDeviceViewport state={singlePostState} store={store} />
    );
    expect(stressHtml).toContain('overflow-wrap:anywhere');
    expect(stressHtml).toContain('break-all');
    expect(stressHtml).not.toContain('backdrop-blur-[3px]');
  });
});
