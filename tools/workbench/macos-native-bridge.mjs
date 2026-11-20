import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(THIS_DIR, '.cache');
const SWIFT_SRC = path.join(THIS_DIR, 'macos_translate.swift');
const SWIFT_BIN = path.join(CACHE_DIR, 'macos_translate_bin');

const NOVELTY_VOICE_PREFIXES = new Set([
  'Albert',
  'Bad News',
  'Bahh',
  'Bells',
  'Boing',
  'Bubbles',
  'Cellos',
  'Good News',
  'Jester',
  'Organ',
  'Superstar',
  'Trinoids',
  'Whisper',
  'Wobble',
  'Zarvox',
]);

const PREFERRED_PREFIXES_BY_LANG = {
  'zh-CN': ['Tingting', 'Eddy', 'Flo', 'Reed', 'Sandy', 'Shelley', 'Rocko', 'Grandma', 'Grandpa'],
  'zh-TW': ['Meijia', 'Eddy', 'Flo', 'Reed', 'Sandy', 'Shelley'],
  'en-US': ['Samantha', 'Daniel', 'Karen', 'Reed', 'Flo', 'Shelley', 'Eddy', 'Sandy', 'Rocko', 'Fred'],
  'en-GB': ['Daniel', 'Kate', 'Serena', 'Oliver', 'Flo', 'Reed', 'Eddy'],
  'ja-JP': ['Kyoko', 'O-Ren', 'Hattori', 'Eddy', 'Flo', 'Reed', 'Sandy', 'Shelley'],
  'ko-KR': ['Yuna', 'Eddy', 'Flo', 'Reed', 'Sandy'],
  'de-DE': ['Anna', 'Eddy', 'Flo', 'Reed', 'Sandy'],
  'fr-FR': ['Thomas', 'Amélie', 'Amelie', 'Eddy', 'Flo', 'Reed'],
  'es-ES': ['Mónica', 'Monica', 'Paulina', 'Eddy', 'Flo', 'Reed'],
};

const SLOT_ORDER = [
  'HOST_PRIMARY',
  'OP_DEDICATED',
  'NETIZEN_SLOT_0',
  'NETIZEN_SLOT_1',
  'NETIZEN_SLOT_2',
  'NETIZEN_SLOT_3',
];

const EMOTION_RATE_MAP = {
  NEUTRAL: 184,
  EMPHATIC: 190,
  SARCASTIC: 176,
  LAUGHING: 194,
  DOUBTFUL: 174,
  SOLEMN: 166,
  EXCITED: 198,
  WHISPER: 164,
};

let cachedVoices = null;

function ensureCacheDir() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

export async function ensureTranslateBinary() {
  ensureCacheDir();
  let needCompile = !fs.existsSync(SWIFT_BIN);
  if (!needCompile && fs.existsSync(SWIFT_SRC)) {
    const srcMtime = fs.statSync(SWIFT_SRC).mtimeMs;
    const binMtime = fs.statSync(SWIFT_BIN).mtimeMs;
    if (srcMtime > binMtime) {
      needCompile = true;
    }
  }
  if (needCompile) {
    await execFileAsync('swiftc', ['-parse-as-library', '-O', SWIFT_SRC, '-o', SWIFT_BIN], {
      timeout: 30_000,
    });
  }
  return SWIFT_BIN;
}

export async function listMacOsVoices(forceRefresh = false) {
  if (cachedVoices && !forceRefresh) {
    return cachedVoices;
  }
  const { stdout } = await execFileAsync('say', ['-v', '?'], { timeout: 10_000 });
  const parsed = [];
  const seenNames = new Set();
  for (const rawLine of stdout.split('\n')) {
    const match = rawLine.match(/^(.*?)\s+([a-zA-Z]{2,3}_[a-zA-Z0-9_]+)\s+#\s*(.*)$/);
    if (!match) continue;
    const name = match[1].trim();
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    const locale = match[2].trim();
    const bcp47 = locale.replace('_', '-');
    const prefix = name.split(' (')[0].trim();
    const isNovelty = NOVELTY_VOICE_PREFIXES.has(prefix);
    parsed.push({
      name,
      prefix,
      locale,
      bcp47,
      sample: match[3].trim(),
      isNovelty,
    });
  }
  cachedVoices = parsed;
  return parsed;
}

export async function buildSlotVoiceMapForLang(targetLang) {
  const allVoices = await listMacOsVoices();
  const normalizedLang = targetLang || 'zh-CN';
  const langPrefix = normalizedLang.split('-')[0].toLowerCase();

  let pool = allVoices.filter(
    (v) => v.bcp47.toLowerCase() === normalizedLang.toLowerCase() && !v.isNovelty,
  );
  if (pool.length === 0) {
    pool = allVoices.filter(
      (v) => v.bcp47.toLowerCase().startsWith(langPrefix) && !v.isNovelty,
    );
  }
  if (pool.length === 0) {
    pool = allVoices.filter((v) => v.bcp47 === 'en-US' && !v.isNovelty);
  }

  const preferredOrder = PREFERRED_PREFIXES_BY_LANG[normalizedLang] ?? PREFERRED_PREFIXES_BY_LANG['en-US'];
  const sortedPool = [...pool].sort((a, b) => {
    const idxA = preferredOrder.indexOf(a.prefix);
    const idxB = preferredOrder.indexOf(b.prefix);
    const rankA = idxA === -1 ? 999 : idxA;
    const rankB = idxB === -1 ? 999 : idxB;
    return rankA - rankB || a.name.localeCompare(b.name);
  });

  const mapping = {};
  for (let i = 0; i < SLOT_ORDER.length; i += 1) {
    const slot = SLOT_ORDER[i];
    const picked = sortedPool[i % Math.max(1, sortedPool.length)];
    mapping[slot] = picked ? picked.name : 'Tingting (中文（中国大陆）)';
  }
  mapping.HOST = mapping.HOST_PRIMARY;
  mapping.COMMENT_SLOT_0 = mapping.NETIZEN_SLOT_0;
  mapping.COMMENT_SLOT_1 = mapping.NETIZEN_SLOT_1;
  mapping.COMMENT_SLOT_2 = mapping.NETIZEN_SLOT_2;
  mapping.COMMENT_SLOT_3 = mapping.NETIZEN_SLOT_3;
  return mapping;
}

export async function getTranslationStatus() {
  try {
    const bin = await ensureTranslateBinary();
    const { stdout } = await execFileAsync(bin, ['status'], { timeout: 15_000 });
    return JSON.parse(stdout.trim());
  } catch (err) {
    return {
      available: false,
      error: err instanceof Error ? err.message : String(err),
      pairs: [],
      installedPairs: [],
    };
  }
}

export async function translateWithMacOsNative({ sourceText, sourceLang, targetLang }) {
  const clean = String(sourceText || '').trim();
  if (!clean) {
    return {
      ok: false,
      code: 'EMPTY_INPUT',
      engine: 'apple_translation_on_device',
      hint: '输入文本为空。',
    };
  }
  try {
    const bin = await ensureTranslateBinary();
    return await new Promise((resolve) => {
      const child = spawn(bin, ['translate', sourceLang || 'en-US', targetLang || 'zh-CN'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve({
          ok: false,
          code: 'TIMEOUT',
          engine: 'apple_translation_on_device',
          hint: 'macOS Translation 子进程超时。',
        });
      }, 15_000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch {
          resolve({
            ok: false,
            code: 'PARSE_ERROR',
            engine: 'apple_translation_on_device',
            hint: stderr.trim() || stdout.trim() || 'macOS Translation 返回异常。',
          });
        }
      });
      child.stdin.write(clean, 'utf8');
      child.stdin.end();
    });
  } catch (err) {
    return {
      ok: false,
      code: 'BRIDGE_ERROR',
      engine: 'apple_translation_on_device',
      hint: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function inspectMacOsCapabilities() {
  const voices = await listMacOsVoices();
  const translation = await getTranslationStatus();
  let ffmpegAvailable = false;
  let ffmpegVersion = '';
  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version'], { timeout: 5_000 });
    ffmpegAvailable = true;
    ffmpegVersion = stdout.split('\n')[0]?.trim() ?? 'ffmpeg';
  } catch {
    ffmpegAvailable = false;
  }

  const slotPresets = {
    'zh-CN': await buildSlotVoiceMapForLang('zh-CN'),
    'en-US': await buildSlotVoiceMapForLang('en-US'),
    'ja-JP': await buildSlotVoiceMapForLang('ja-JP'),
  };

  const preferredLangOrder = ['zh-CN', 'en-US', 'en-GB', 'ja-JP', 'ko-KR', 'de-DE', 'fr-FR'];
  const featuredVoices = voices
    .filter((v) => !v.isNovelty && preferredLangOrder.includes(v.bcp47))
    .sort((a, b) => {
      const langDiff = preferredLangOrder.indexOf(a.bcp47) - preferredLangOrder.indexOf(b.bcp47);
      if (langDiff !== 0) return langDiff;
      const prefA = (PREFERRED_PREFIXES_BY_LANG[a.bcp47] || []).indexOf(a.prefix);
      const prefB = (PREFERRED_PREFIXES_BY_LANG[b.bcp47] || []).indexOf(b.prefix);
      return (prefA === -1 ? 999 : prefA) - (prefB === -1 ? 999 : prefB) || a.name.localeCompare(b.name);
    });

  return {
    platform: process.platform,
    arch: process.arch,
    sayAvailable: voices.length > 0,
    totalVoices: voices.length,
    featuredVoices,
    slotPresets,
    ffmpegAvailable,
    ffmpegVersion,
    translation,
  };
}

function parseWavDurationMs(wavBytes) {
  if (wavBytes.byteLength < 44) return 1000;
  const tag0 = wavBytes.subarray(0, 4).toString('ascii');
  const tag8 = wavBytes.subarray(8, 12).toString('ascii');
  if (tag0 !== 'RIFF' || tag8 !== 'WAVE') return 1000;

  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= wavBytes.byteLength) {
    const chunkTag = wavBytes.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = wavBytes.readUInt32LE(offset + 4);
    if (chunkTag === 'fmt ' && offset + 20 <= wavBytes.byteLength) {
      byteRate = wavBytes.readUInt32LE(offset + 16);
    } else if (chunkTag === 'data') {
      dataSize = chunkSize;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (byteRate <= 0 || dataSize <= 0) return 1000;
  return Math.max(150, Math.round((dataSize / byteRate) * 1000));
}

function pruneCacheIfNeeded() {
  try {
    const files = fs
      .readdirSync(CACHE_DIR)
      .filter((f) => f.endsWith('.wav') || f.endsWith('.aiff'))
      .map((f) => {
        const full = path.join(CACHE_DIR, f);
        return { full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    if (files.length > 160) {
      for (const old of files.slice(0, files.length - 120)) {
        fs.unlinkSync(old.full);
      }
    }
  } catch {
    // non-fatal cache cleanup
  }
}

export class MacOsSayTtsAdapter {
  constructor(options = {}) {
    this.providerName = options.name ?? 'macos-native-say';
    this.voiceOverride = options.voiceOverride ?? null;
    this.lastVoiceUsed = null;
  }

  async synthesizeUtterance({ ephemeralTaskId, text, targetLang, voiceSlot, emotion, signal }) {
    if (signal?.aborted) {
      throw new Error('macOS native TTS aborted');
    }
    ensureCacheDir();
    const slotMap = await buildSlotVoiceMapForLang(targetLang || 'zh-CN');
    const voiceName = this.voiceOverride || slotMap[voiceSlot] || slotMap.HOST_PRIMARY || 'Tingting (中文（中国大陆）)';
    this.lastVoiceUsed = voiceName;
    const rate = EMOTION_RATE_MAP[emotion] ?? 184;

    const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
    const keyHash = crypto
      .createHash('sha256')
      .update(`${voiceName}|${rate}|${cleanText}`)
      .digest('hex')
      .slice(0, 16);

    const aiffPath = path.join(CACHE_DIR, `tmp_${ephemeralTaskId}_${keyHash}.aiff`);
    const wavPath = path.join(CACHE_DIR, `slice_${keyHash}.wav`);

    try {
      await execFileAsync('say', ['-v', voiceName, '-r', String(rate), '-o', aiffPath, cleanText], {
        timeout: 25_000,
        signal,
      });

      await execFileAsync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          aiffPath,
          '-af',
          'loudnorm=I=-16:TP=-1.0:LRA=11',
          '-ar',
          '24000',
          '-ac',
          '1',
          wavPath,
        ],
        { timeout: 25_000, signal },
      );

      const audioBuffer = fs.readFileSync(wavPath);
      const audioSha256 = crypto.createHash('sha256').update(audioBuffer).digest('hex');
      const durationMs = parseWavDurationMs(audioBuffer);
      pruneCacheIfNeeded();

      return {
        audioBytes: new Uint8Array(audioBuffer),
        durationMs,
        audioSha256,
      };
    } finally {
      try {
        if (fs.existsSync(aiffPath)) fs.unlinkSync(aiffPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
