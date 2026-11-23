import rawDefaultParams from '../../../../contracts/runtime_params.default.json';
import type {
  AppNotification,
  CanonicalPostItem,
  DensityTier,
  DirectorMode,
  EmotionTag,
  RuntimeDisplayParams,
  SiteCredentialRecord,
  TargetLanguageCode
} from '../types/contracts';
import { makePostImage } from './post-images';

const DOMAIN_PLATFORM_MAP: Readonly<Record<string, string>> = {
  'news.ycombinator.com': 'Hacker News',
  'v2ex.com': 'V2EX',
  'forum.rust-ge.org': 'Rust 社区',
  'linux.do': 'LINUX DO',
  'reddit.com': 'Reddit',
  'discourse.llvm.org': 'LLVM 论坛',
  'lobste.rs': 'Lobsters',
  'news.local': '本地帖子'
};

export const SETTINGS_DOCUMENTS = {
  terms: { title: '服务条款', url: 'https://www.example.com/legal/terms' },
  privacy: { title: '隐私政策', url: 'https://www.example.com/legal/privacy' },
  legal: { title: '法律声明', url: 'https://www.example.com/legal/notices' },
  feedback: { title: '意见反馈', url: 'https://www.example.com/support/feedback' }
} as const;

export const HELP_FAQ: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: '为什么提示本月合成时长已用完？',
    answer:
      '云端合成按实际生成的音频时长计，倍速播放不额外计时，本地缓存里的复听也不计时。用完后可以升级方案，或者改用本机语音朗读。'
  },
  {
    question: '站点登录信息会上传吗？',
    answer: '不会。登录信息只保存在本机钥匙串里，只用于本机读取帖子，不会上传，也不会写入日志。'
  },
  {
    question: '为什么有的帖子需要登录？',
    answer:
      '部分站点的内容需要登录后才能读取。在设置的“安全与访问”里登录对应站点，就可以收听这些帖子。'
  },
  {
    question: '外语帖子怎么收听？',
    answer:
      '默认译成播报语言收听。在播放选项里可以改为朗读原文，个别语种暂不支持原文朗读。免译语言里的帖子会直接朗读原文。'
  },
  {
    question: '怎么删除我的数据？',
    answer:
      '在设置的“账号”里选择注销账号，会删除云端账号、时长记录和本机全部数据，无法恢复。只想清理本机内容，可以到“App 存储管理”。'
  }
];

export const PLAYBACK_RATES = [1.0, 1.25, 1.5, 2.0] as const;

export function formatPlaybackRate(rate: number): string {
  return `${Number.isInteger(rate) ? rate.toFixed(1) : String(rate)}x`;
}

export function platformNameForDomain(domain: string): string {
  const normalized = domain
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  return DOMAIN_PLATFORM_MAP[normalized] ?? normalized;
}

const BYTES_PER_MB = 1024 * 1024;

export const RUNTIME_PARAMS: RuntimeDisplayParams = {
  nBriefCount: rawDefaultParams.selection.n_brief,
  nMinCount: rawDefaultParams.selection.n_min,
  nMaxCount: rawDefaultParams.selection.n_max,
  nDeepCount: rawDefaultParams.selection.n_deep,
  nPrePostsCount: rawDefaultParams.ingestion.n_pre_posts,
  cBatchCommentsCount: rawDefaultParams.ingestion.c_batch_comments,
  tPrevGuardSec: rawDefaultParams.client_limits.prev_guard_sec,
  rewindStepSec: rawDefaultParams.client_limits.rewind_step_sec,
  tPrivTtlMin: rawDefaultParams.synthesis.t_priv_ttl_min,
  mBgRamMaxMb: Math.round(rawDefaultParams.client_limits.bg_ram_max_bytes / BYTES_PER_MB),
  audioCacheMaxMb: Math.round(rawDefaultParams.client_limits.audio_lru_max_bytes / BYTES_PER_MB),
  dTotalMaxMb: Math.round(rawDefaultParams.client_limits.disk_total_max_bytes / BYTES_PER_MB),
  retentionUnstarredDays: rawDefaultParams.client_limits.unbookmarked_retention_days,
  rDailyFupLimit: rawDefaultParams.commercial.r_daily_fup,
  loudnessTargetLufs: rawDefaultParams.synthesis.target_loudness_lufs,
  truePeakLimitDbtp: rawDefaultParams.synthesis.max_true_peak_dbtp,
  speakerSwitchPauseMs: rawDefaultParams.synthesis.pause_turn_ms,
  topicSwitchPauseMs: rawDefaultParams.synthesis.pause_topic_ms,
  narrativePauseMs: rawDefaultParams.synthesis.pause_narrative_ms,
  quotaFreeMin: Math.round(rawDefaultParams.commercial.q_free_standard_sec / 60),
  quotaPlusMin: Math.round(rawDefaultParams.commercial.q_plus_standard_sec / 60),
  quotaProMin: Math.round(rawDefaultParams.commercial.q_pro_standard_sec / 60)
};

export const DIRECTOR_MODE_LABELS: Record<DirectorMode, { title: string; summary: string }> = {
  SOLO_RADIO: {
    title: '深度单人电台',
    summary: '单主持串联脉络，保持原话完整'
  },
  ROUNDTABLE: {
    title: '双人圆桌讨论',
    summary: '正反论点衔接，多角色独立声线'
  },
  FIRESIDE: {
    title: '围炉夜话沉浸',
    summary: '舒缓语速与较长停顿，适合夜间收听'
  },
  RAPID_FIRE: {
    title: '观点快切',
    summary: '高密度连续播报核心事实与结论'
  },
  CROWDSOURCED_LIST: {
    title: '结构化众包清单',
    summary: '按实测经验与避坑提醒归类播报'
  }
};

export const DENSITY_TIER_LABELS: Record<
  DensityTier,
  { title: string; rangeText: string; proOnly: boolean }
> = {
  BRIEF: {
    title: '精简',
    rangeText: `约 ${RUNTIME_PARAMS.nBriefCount} 条评论`,
    proOnly: false
  },
  STANDARD: {
    title: '标准',
    rangeText: `约 ${RUNTIME_PARAMS.nMinCount} 至 ${RUNTIME_PARAMS.nMaxCount} 条评论`,
    proOnly: false
  },
  DEEP: {
    title: '深度',
    rangeText: `约 ${RUNTIME_PARAMS.nDeepCount} 条评论`,
    proOnly: true
  }
};

export const EMOTION_LABELS: Record<EmotionTag, string> = {
  NEUTRAL: '平实',
  EMPHATIC: '强调',
  SARCASTIC: '反讽',
  LAUGHING: '轻快',
  DOUBTFUL: '存疑',
  SOLEMN: '严肃',
  EXCITED: '激昂',
  WHISPER: '低语'
};

export const TARGET_LANG_OPTIONS: ReadonlyArray<{
  code: TargetLanguageCode;
  label: string;
  tierLabel: 'TIER_1' | 'TIER_2';
}> = [
  { code: 'zh-CN', label: '简体中文', tierLabel: 'TIER_1' },
  { code: 'zh-TW', label: '繁体中文', tierLabel: 'TIER_1' },
  { code: 'en-US', label: '英语 美国', tierLabel: 'TIER_1' },
  { code: 'en-GB', label: '英语 英国', tierLabel: 'TIER_1' },
  { code: 'ja-JP', label: '日语', tierLabel: 'TIER_1' },
  { code: 'ko-KR', label: '韩语', tierLabel: 'TIER_1' },
  { code: 'es-ES', label: '西班牙语', tierLabel: 'TIER_1' },
  { code: 'fr-FR', label: '法语', tierLabel: 'TIER_1' },
  { code: 'de-DE', label: '德语', tierLabel: 'TIER_1' },
  { code: 'pt-BR', label: '葡萄牙语', tierLabel: 'TIER_2' },
  { code: 'it-IT', label: '意大利语', tierLabel: 'TIER_2' },
  { code: 'ru-RU', label: '俄语', tierLabel: 'TIER_2' },
  { code: 'id-ID', label: '印尼语', tierLabel: 'TIER_2' },
  { code: 'th-TH', label: '泰语', tierLabel: 'TIER_2' },
  { code: 'vi-VN', label: '越南语', tierLabel: 'TIER_2' },
  { code: 'ar-SA', label: '阿拉伯语', tierLabel: 'TIER_2' }
];

export const INITIAL_POSTS: readonly CanonicalPostItem[] = [
  {
    postId: 'post-sample-en-sqlite',
    sourceUrl: 'https://news.ycombinator.com/item?id=38421007',
    sourceDomain: 'news.ycombinator.com',
    platformName: 'Hacker News',
    postTitle: 'SQLite WAL 并发写瓶颈与移动端跨进程文件锁崩溃实测',
    highlightOriginal:
      'Holding an open SQLite descriptor across suspension gets the app killed with 0xdead10cc.',
    highlightTranslated:
      'iOS 挂起期间持有未释放的 SQLite 文件描述符，扩展进程共享容器时会被系统直接终止；建议用不可变临时文件加原子重命名替代跨进程开库。',
    images: [
      makePostImage('img-hn-1', 'Hacker News 帖子配图 1', '#0f4c81', '#2563eb', 'bars'),
      makePostImage('img-hn-2', 'Hacker News 帖子配图 2', '#1e293b', '#0f766e', 'grid')
    ],
    isPresetSample: true,
    requiresSiteCredential: false,
    sourceLang: 'en-US',
    languageTier: 'TIER_1',
    cacheDomain: 'PUBLIC',
    videoChapterMode: 'LOCAL_ASR_TRANSLATE',
    // The sample is shown at the top of 推荐 with its 样帖试听 ribbon, not in 收藏.
    isStarred: false,
    utterances: [
      {
        utteranceId: 'utt-101',
        unitId: 'unit-vid-0',
        chapterId: 'chap-0',
        chapterTitle: '视频口播内容',
        utteranceKind: 'CROSS_LANG_TRANSLATED',
        unitKind: 'VIDEO_TRANSCRIPT',
        speakerSlotLabel: '原帖作者',
        authorRoleTag: 'OP',
        authorId: 'mkaplan_dev',
        isAnonymous: false,
        emotionTag: 'NEUTRAL',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 0,
        durationSec: 46,
        cleanSourceText:
          'Holding an open SQLite descriptor across iOS app suspension triggers system termination 0xdead10cc when an extension shares the container. We reproduced it on three devices: the share extension writes a row while the main app sits suspended with WAL mode on, and the next wake-up ends in a crash report with no stack in our code. Closing the database on willResignActive helped, but background audio keeps the app alive and the lock held. What finally worked was writing each shared item to an immutable temp file, renaming it atomically into an inbox folder, and letting the main app import the inbox on launch.',
        translatedText:
          '在 iOS 应用挂起期间持有未释放的 SQLite 文件描述符，一旦扩展进程共享同一容器，就会触发系统 0xdead10cc 强制终止。我们在三台设备上复现了这个问题：主应用开着 WAL 模式处于挂起状态，分享扩展此时写入一行数据，下次唤醒时就会崩溃，崩溃报告里看不到任何我们自己的调用栈。在 willResignActive 时关闭数据库有一定作用，但后台音频会让应用持续存活，锁也一直不释放。最终可行的做法是：把每条分享内容写成不可变的临时文件，原子重命名到收件箱目录，再由主应用启动时统一导入。',
        textSha256Preview: '8f4c2e91...d307a11b'
      },
      {
        utteranceId: 'utt-102',
        unitId: 'unit-host-1',
        chapterId: 'chap-1',
        chapterTitle: '跨进程文件锁的根因与替代方案',
        utteranceKind: 'HOST_TRANSITION',
        unitKind: 'POST_BODY',
        speakerSlotLabel: '主持人',
        authorRoleTag: 'HOST',
        authorId: null,
        isAnonymous: false,
        emotionTag: 'NEUTRAL',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 46,
        durationSec: 18,
        cleanSourceText: '接下来进入评论区围绕单向追加信封与主进程合并入库的实测讨论。',
        textSha256Preview: '3a90e712...51bc0498'
      },
      {
        utteranceId: 'utt-103',
        unitId: 'unit-c-201',
        chapterId: 'chap-1',
        chapterTitle: '跨进程文件锁的根因与替代方案',
        utteranceKind: 'CROSS_LANG_TRANSLATED',
        unitKind: 'COMMENT',
        speakerSlotLabel: '评论者 A',
        authorRoleTag: 'COMMENTER_A',
        authorId: 'ios_dev_lin',
        isAnonymous: false,
        emotionTag: 'EMPHATIC',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 64,
        durationSec: 52,
        cleanSourceText:
          'Never open SQLite inside a Share Extension. Write an immutable temp file, fsync it, and atomic-rename into an App Group inbox.',
        translatedText:
          '绝对不要在分享扩展进程内打开 SQLite。应当先写入不可变临时文件，执行 fsync 刷盘后原子重命名投递至共享收件箱。',
        textSha256Preview: 'c172ab04...98ef2301'
      },
      {
        utteranceId: 'utt-104',
        unitId: 'unit-c-202',
        chapterId: 'chap-1',
        chapterTitle: '跨进程文件锁的根因与替代方案',
        utteranceKind: 'CROSS_LANG_TRANSLATED',
        unitKind: 'COMMENT',
        speakerSlotLabel: '原帖作者',
        authorRoleTag: 'OP',
        authorId: 'mkaplan_dev',
        isAnonymous: false,
        emotionTag: 'SOLEMN',
        mediaOnlyType: 'NONE',
        isReplyIndented: true,
        lineageDegraded: false,
        startOffsetSec: 116,
        durationSec: 44,
        cleanSourceText:
          'Confirmed in production. Sealing each envelope with a Curve25519 public key also keeps the decryption key isolated inside the main app.',
        translatedText:
          '生产环境已验证这一做法。同时使用 Curve25519 公钥密封每封投递文件，还能把解密私钥严格隔离在主程序内部。',
        textSha256Preview: '6d5519ca...4410be77'
      },
      {
        utteranceId: 'utt-105',
        unitId: 'unit-c-203',
        chapterId: 'chap-2',
        chapterTitle: '后台常驻内存与图片补充',
        utteranceKind: 'MEDIA_NOTICE',
        unitKind: 'COMMENT',
        speakerSlotLabel: '评论者 B',
        authorRoleTag: 'COMMENTER_B',
        authorId: 'wal_whisperer',
        isAnonymous: false,
        emotionTag: 'NEUTRAL',
        mediaOnlyType: 'IMAGE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 160,
        durationSec: 14,
        cleanSourceText: '[IMAGE_ONLY_ATTACHMENT]',
        translatedText: '图片评论，未附文字',
        textSha256Preview: '09be41d2...77a8c013'
      },
      {
        utteranceId: 'utt-106',
        unitId: 'unit-c-204',
        chapterId: 'chap-2',
        chapterTitle: '后台常驻内存与图片补充',
        utteranceKind: 'CROSS_LANG_TRANSLATED',
        unitKind: 'COMMENT',
        speakerSlotLabel: '评论者 C',
        authorRoleTag: 'COMMENTER_C',
        authorId: 'anon-7',
        isAnonymous: true,
        emotionTag: 'DOUBTFUL',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: true,
        startOffsetSec: 174,
        durationSec: 48,
        cleanSourceText:
          'Keep an eye on resident browser memory too. Leaving a hidden web view alive in background audio sessions will still get Jetsam killed.',
        translatedText:
          '同样需要盯紧网页视图常驻内存。在后台音频播放期间保留隐藏网页，依然会被系统内存管理机制终止。',
        textSha256Preview: 'e4209b18...1120fa65'
      }
    ]
  },
  {
    postId: 'post-zh-commute-headphone',
    sourceUrl: 'https://www.v2ex.com/t/1042913',
    sourceDomain: 'v2ex.com',
    platformName: 'V2EX',
    postTitle: '通勤步行听长帖时，多角色声线区分与硬件盲操体验复盘',
    highlightOriginal:
      '把长帖转成多声线音频后，同语种必须零改写保留原话，耳机双击切章和盲操手感才是最决定通勤体验的关键。',
    images: [makePostImage('img-v2ex-1', 'V2EX 帖子配图 1', '#0f766e', '#14b8a6', 'wave')],
    isPresetSample: false,
    requiresSiteCredential: false,
    sourceLang: 'zh-CN',
    languageTier: 'TIER_1',
    cacheDomain: 'PUBLIC',
    videoChapterMode: 'SKIP_BGM',
    isStarred: true,
    utterances: [
      {
        utteranceId: 'utt-201',
        unitId: 'unit-zh-body',
        chapterId: 'chap-zh-1',
        chapterTitle: '原帖正文',
        utteranceKind: 'SAME_LANG_VERBATIM',
        unitKind: 'POST_BODY',
        speakerSlotLabel: '原帖作者',
        authorRoleTag: 'OP',
        authorId: 'tongqin_laowang',
        isAnonymous: false,
        emotionTag: 'NEUTRAL',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 0,
        durationSec: 58,
        cleanSourceText:
          '地铁通勤不方便一直盯屏幕，把技术讨论帖转成多声线音频后，最关键的是同语种绝不能改写原话，并且耳机双击切章要足够干脆。',
        textSha256Preview: '4b18e30f...92c401ad'
      },
      {
        utteranceId: 'utt-202',
        unitId: 'unit-zh-c1',
        chapterId: 'chap-zh-1',
        chapterTitle: '原帖正文',
        utteranceKind: 'SAME_LANG_VERBATIM',
        unitKind: 'COMMENT',
        speakerSlotLabel: '评论者 A',
        authorRoleTag: 'COMMENTER_A',
        authorId: 'erji_xiaoli',
        isAnonymous: false,
        emotionTag: 'EMPHATIC',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 58,
        durationSec: 42,
        cleanSourceText:
          '同意原文零改写这一点。很多摘要工具会把反讽语气总结反了，直接按筛选后的原始句子配合不同音色读出来反而最准确。',
        textSha256Preview: '71ca0944...ee183b20'
      }
    ]
  },
  {
    postId: 'post-tier3-georgian-archive',
    sourceUrl: 'https://forum.rust-ge.org/t/zero-copy-dma-ring-buffer/2284',
    sourceDomain: 'forum.rust-ge.org',
    platformName: 'Rust 社区',
    postTitle: '格鲁吉亚语编译器社区关于嵌入式零拷贝缓冲区的实测贴',
    highlightOriginal:
      'ნულოვანი ასლის ბუფერი ამცირებს დაყოვნებას მიკროკონტროლერზე DMA გადაცემის დროს.',
    highlightTranslated:
      '实测微控制器在 DMA 传输路径启用零拷贝环形缓冲区后，高并发串口采集的中断延迟显著降低。',
    images: [
      {
        ...makePostImage('vid-ka-1', 'Rust 社区 帖子视频封面', '#3f2b96', '#7c3aed', 'device'),
        videoDurationSec: 254
      }
    ],
    isPresetSample: false,
    requiresSiteCredential: false,
    sourceLang: 'ka-GE',
    languageTier: 'TIER_3',
    cacheDomain: 'PUBLIC',
    videoChapterMode: 'NONE',
    isStarred: true,
    utterances: [
      {
        utteranceId: 'utt-301',
        unitId: 'unit-ka-body',
        chapterId: 'chap-ka-1',
        chapterTitle: '原帖正文',
        utteranceKind: 'CROSS_LANG_TRANSLATED',
        unitKind: 'POST_BODY',
        speakerSlotLabel: '原帖作者',
        authorRoleTag: 'OP',
        authorId: 'embedded_tbilisi',
        isAnonymous: false,
        emotionTag: 'NEUTRAL',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 0,
        durationSec: 62,
        cleanSourceText:
          'ნულოვანი ასლის ბუფერი ამცირებს დაყოვნებას მიკროკონტროლერზე DMA გადაცემის დროს.',
        translatedText: '零拷贝环形缓冲区显著降低了微控制器在直接内存访问传输期间的中断延迟。',
        textSha256Preview: 'f03d812a...60bc19ef'
      }
    ]
  },
  {
    postId: 'post-private-member-thread',
    sourceUrl: 'https://linux.do/t/topic/812455',
    sourceDomain: 'linux.do',
    platformName: 'LINUX DO',
    postTitle: '需站点登录可见的自建家庭存储功耗与静音改造清单',
    highlightOriginal:
      '机柜移至书房角落并更换低转速风扇与固态缓存盘后，夜间待机整机功耗稳定在 18 瓦以内，近场几乎听不到风扇声。',
    images: [
      makePostImage('img-linuxdo-1', 'LINUX DO 帖子配图 1', '#312e81', '#4f46e5', 'device'),
      makePostImage('img-linuxdo-2', 'LINUX DO 帖子配图 2', '#334155', '#475569', 'bars'),
      makePostImage('img-linuxdo-3', 'LINUX DO 帖子配图 3', '#1e1b4b', '#6d28d9', 'grid')
    ],
    isPresetSample: false,
    requiresSiteCredential: true,
    sourceLang: 'zh-CN',
    languageTier: 'TIER_1',
    cacheDomain: 'PRIVATE',
    videoChapterMode: 'NATIVE_TRACK',
    isStarred: false,
    utterances: [
      {
        utteranceId: 'utt-401',
        unitId: 'unit-priv-body',
        chapterId: 'chap-priv-0',
        chapterTitle: '原视频人声',
        utteranceKind: 'SAME_LANG_VERBATIM',
        unitKind: 'POST_BODY',
        speakerSlotLabel: '原帖作者',
        authorRoleTag: 'OP',
        authorId: 'homelab_quiet',
        isAnonymous: false,
        emotionTag: 'NEUTRAL',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 0,
        durationSec: 65,
        cleanSourceText:
          '机柜放在书房角落，更换低转速风扇与固态缓存盘后，夜间待机整机功耗稳定在 18 瓦以内，近场噪声不再明显。',
        textSha256Preview: 'a92c4701...38fd02bc'
      }
    ]
  }
];

export const INITIAL_SITE_CREDENTIALS: readonly SiteCredentialRecord[] = [
  {
    domain: 'linux.do',
    displayLabel: 'linux.do 社区会话凭证',
    isAuthorizedInKeychain: false
  },
  {
    domain: 'reddit.com',
    displayLabel: 'reddit.com 站点会话凭证',
    isAuthorizedInKeychain: true
  }
];

export function formatTimeMmSs(totalSec: number): string {
  const clampedSec = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(clampedSec / 60);
  const secs = clampedSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface SeedUtterance {
  readonly speaker: string;
  readonly role: 'OP' | 'COMMENTER_A' | 'COMMENTER_B';
  readonly authorId: string;
  readonly durationSec: number;
  readonly text: string;
  readonly translated?: string;
}

/** Builds a short utterance list for prototype posts; offsets follow durations. */
function seedUtterances(
  postId: string,
  seeds: readonly SeedUtterance[]
): CanonicalPostItem['utterances'] {
  let offsetSec = 0;
  return seeds.map((seed, idx) => {
    const startOffsetSec = offsetSec;
    offsetSec += seed.durationSec;
    return {
      utteranceId: `${postId}-u${idx + 1}`,
      unitId: `${postId}-unit-${idx + 1}`,
      chapterId: `${postId}-chap-1`,
      chapterTitle: '原帖正文',
      utteranceKind: seed.translated ? 'CROSS_LANG_TRANSLATED' : 'SAME_LANG_VERBATIM',
      unitKind: idx === 0 ? 'POST_BODY' : 'COMMENT',
      speakerSlotLabel: seed.speaker,
      authorRoleTag: seed.role,
      authorId: seed.authorId,
      isAnonymous: false,
      emotionTag: 'NEUTRAL',
      mediaOnlyType: 'NONE',
      isReplyIndented: false,
      lineageDegraded: false,
      startOffsetSec,
      durationSec: seed.durationSec,
      cleanSourceText: seed.text,
      ...(seed.translated ? { translatedText: seed.translated } : {}),
      textSha256Preview: `${postId.slice(-8)}...${String(idx).padStart(8, '0')}`
    };
  });
}

/** Prototype recommendations: one with an image, one with a video, one text only. No counts or rank. */
export const RECOMMENDED_POSTS: readonly CanonicalPostItem[] = [
  {
    postId: 'post-rec-hn-sqlite-backup',
    sourceUrl: 'https://news.ycombinator.com/item?id=41200518',
    sourceDomain: 'news.ycombinator.com',
    platformName: 'Hacker News',
    postTitle: '在手机上做增量备份：Litestream 风格的 WAL 复制是否值得',
    highlightOriginal:
      'Streaming WAL frames to object storage gives point-in-time restore, but battery cost on mobile is the open question.',
    highlightTranslated:
      '把 WAL 帧流式写到对象存储可以按时间点恢复，但在手机上的耗电代价仍有争议。',
    images: [makePostImage('img-rec-hn-1', 'Hacker News 帖子配图', '#1e3a8a', '#0ea5e9', 'grid')],
    isPresetSample: false,
    requiresSiteCredential: false,
    sourceLang: 'en-US',
    languageTier: 'TIER_1',
    cacheDomain: 'PUBLIC',
    videoChapterMode: 'NONE',
    isStarred: false,
    utterances: seedUtterances('post-rec-hn-sqlite-backup', [
      {
        speaker: '原帖作者',
        role: 'OP',
        authorId: 'wal_shipper',
        durationSec: 46,
        text: 'Streaming WAL frames to object storage gives point-in-time restore, but battery cost on mobile is the open question.',
        translated: '把 WAL 帧流式写到对象存储可以按时间点恢复，但在手机上的耗电代价仍有争议。'
      },
      {
        speaker: '评论者 A',
        role: 'COMMENTER_A',
        authorId: 'radio_idle',
        durationSec: 38,
        text: 'Batch uploads while charging. Keeping the radio awake for every frame is what kills the battery.',
        translated: '改成充电时批量上传。每一帧都唤醒射频，才是耗电的元凶。'
      }
    ])
  },
  {
    postId: 'post-rec-v2ex-earbuds',
    sourceUrl: 'https://www.v2ex.com/t/1051877',
    sourceDomain: 'v2ex.com',
    platformName: 'V2EX',
    postTitle: '降噪耳机通透模式下听长内容，大家怎么避免漏听站名',
    highlightOriginal: '通透模式加人声增强能兼顾，但音量要压低一档，不然报站还是会被盖住。',
    images: [],
    isPresetSample: false,
    requiresSiteCredential: false,
    sourceLang: 'zh-CN',
    languageTier: 'TIER_1',
    cacheDomain: 'PUBLIC',
    videoChapterMode: 'NONE',
    isStarred: false,
    utterances: seedUtterances('post-rec-v2ex-earbuds', [
      {
        speaker: '原帖作者',
        role: 'OP',
        authorId: 'ditie_tingke',
        durationSec: 40,
        text: '每天地铁一小时，开降噪听长帖容易坐过站，开通透又嫌吵，大家怎么平衡？'
      },
      {
        speaker: '评论者 A',
        role: 'COMMENTER_A',
        authorId: 'tongtou_pai',
        durationSec: 34,
        text: '通透模式加人声增强能兼顾，但音量要压低一档，不然报站还是会被盖住。'
      }
    ])
  },
  {
    postId: 'post-rec-lobsters-rust-audio',
    sourceUrl: 'https://lobste.rs/s/k2x9qa',
    sourceDomain: 'lobste.rs',
    platformName: 'Lobsters',
    postTitle: '用 Rust 写实时音频回调：为什么不能在回调里分配内存',
    highlightOriginal:
      'Any allocation inside the audio callback can block on a lock, and one missed deadline is an audible click.',
    highlightTranslated: '音频回调里的任何内存分配都可能卡在锁上，错过一次截止时间就是一声爆音。',
    images: [
      {
        ...makePostImage(
          'vid-rec-lobsters-1',
          'Lobsters 帖子视频封面',
          '#7c2d12',
          '#ea580c',
          'wave'
        ),
        videoDurationSec: 312
      }
    ],
    isPresetSample: false,
    requiresSiteCredential: false,
    sourceLang: 'en-US',
    languageTier: 'TIER_1',
    cacheDomain: 'PUBLIC',
    videoChapterMode: 'NONE',
    isStarred: false,
    utterances: seedUtterances('post-rec-lobsters-rust-audio', [
      {
        speaker: '原帖作者',
        role: 'OP',
        authorId: 'ringbuf_dev',
        durationSec: 44,
        text: 'Any allocation inside the audio callback can block on a lock, and one missed deadline is an audible click.',
        translated: '音频回调里的任何内存分配都可能卡在锁上，错过一次截止时间就是一声爆音。'
      },
      {
        speaker: '评论者 A',
        role: 'COMMENTER_A',
        authorId: 'lockfree_fan',
        durationSec: 36,
        text: 'Preallocate everything and pass buffers through a lock-free queue. The callback should only copy.',
        translated: '所有内存都预先分配，通过无锁队列传递缓冲区，回调里只做拷贝。'
      }
    ])
  }
];

export const INITIAL_NOTIFICATIONS: readonly AppNotification[] = [
  {
    notificationId: 'ntf-fetch-ready-1',
    kind: 'FETCH_READY',
    title: '帖子已准备好，可以收听',
    timeLabel: '刚刚',
    isRead: false,
    postId: 'post-zh-commute-headphone'
  },
  {
    notificationId: 'ntf-site-expired-1',
    kind: 'SITE_LOGIN_EXPIRED',
    title: 'linux.do 的登录已失效，需要重新登录',
    timeLabel: '1 小时前',
    isRead: false,
    domain: 'linux.do'
  },
  {
    notificationId: 'ntf-subscription-1',
    kind: 'SUBSCRIPTION',
    title: 'PLUS 方案将在 7 天后续费',
    timeLabel: '昨天',
    isRead: true
  }
];

/** Demo link a successful paste or QR scan resolves to. */
export const DEMO_LINK_URL = 'https://lwn.net/Articles/972815/';
