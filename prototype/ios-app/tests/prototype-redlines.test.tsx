import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IosDeviceViewport } from '../src/components/ios/ios-device-viewport';
import {
  DirectorPreferencesSheet,
  NowPlayingSheet,
  PlaybackOptionsSheet
} from '../src/components/ios/now-playing-sheets';
import { DENSITY_TIER_LABELS, DIRECTOR_MODE_LABELS, EMOTION_LABELS } from '../src/data/fixtures';
import { FluidSpring, VelocityTracker, projectMomentum, rubberband } from '../src/lib/fluid-spring';
import { PrototypeStore, getAdjacentPostId } from '../src/state/store';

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

    expect(html).toContain('导播偏好');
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
    expect(authHtml).toContain('通过 Apple 登录');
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
    const html = renderToStaticMarkup(<IosDeviceViewport state={store.getState()} store={store} />);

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

    const scenarios: ReadonlyArray<{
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
        name: 'bookmarks screen',
        build: () => {
          const s = new PrototypeStore();
          s.selectTab('BOOKMARKS');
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

  it('omits playback status on queue cards, places platform name and duration in card footer, hides mini player on empty queue, and survives worst-case long-string stress states', () => {
    const store = new PrototypeStore();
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
    expect(emptyQueueHtml).toContain('暂无待播帖子');
    expect(emptyQueueHtml).toContain('粘贴帖子链接');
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
