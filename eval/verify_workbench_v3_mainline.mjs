#!/usr/bin/env node
/**
 * Mainline Cross-Process Black-Box Integration & Wire-Contract Verification Suite (Workbench v3.0).
 *
 * Covers Master TODO items:
 *   - M-AI-01, M-AI-02, M-AI-03 (real `uv run python -m orchestrator.server` OS child process)
 *   - M-BFF-01, M-BFF-02, M-BFF-03 (real `node backend-bff/run-server.mjs` OS child process)
 *   - M-WEB-01..04 (live execution of `tools/workbench/web/src/lib/api-client.ts` against real BFF + Orchestrator
 *     plus static React component contract & invariant verification)
 *
 * Port & Isolation Discipline:
 *   - Strictly binds ephemeral ports (`127.0.0.1:0` / dynamically probed free ports); NEVER touches 8787, 8788, 5179.
 *   - Uses isolated `mkdtempSync` directories for `PCR_ORCHESTRATOR_DATA_DIR` and `PCR_BFF_DATA_DIR`.
 *   - Always terminates all spawned child processes and cleans temp directories inside `finally`.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { registerHooks } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(EVAL_DIR, '..');
const WEB_SRC_DIR = path.join(REPO_ROOT, 'tools/workbench/web/src');

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(`[MAINLINE_VERIFY_FAIL] ${message}`);
  }
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function computeUnitSha256(unitId, authorId, cleanText) {
  return sha256Hex(`${unitId}||${authorId}||${cleanText}`);
}

function delayMs(waitMs) {
  return new Promise((resolve) => setTimeout(resolve, waitMs));
}

function registerWebAliasHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@/')) {
        const subPath = specifier.slice(2);
        const tsCandidate = path.resolve(WEB_SRC_DIR, `${subPath}.ts`);
        if (fs.existsSync(tsCandidate)) {
          return nextResolve(pathToFileURL(tsCandidate).href, context);
        }
      }
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        !path.extname(specifier) &&
        context.parentURL?.startsWith('file:')
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
        if (fs.existsSync(tsCandidate)) {
          return nextResolve(pathToFileURL(tsCandidate).href, context);
        }
        const idxCandidate = path.resolve(parentDir, specifier, 'index.ts');
        if (fs.existsSync(idxCandidate)) {
          return nextResolve(pathToFileURL(idxCandidate).href, context);
        }
      }
      return nextResolve(specifier, context);
    }
  });
}

async function allocateEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

/**
 * Generates a 16-bit mono 16kHz PCM WAV with intentional streaming `0xFFFFFFFF` chunk sizes
 * in both the RIFF header (offset 4) and `data` subchunk (offset 40) to verify `WAV_STREAM_HEADER_OVERFLOW` defense.
 */
function buildStreamingOverflowWavBytes(targetDurationMs = 1500, sampleRateHz = 16000) {
  const sampleCount = Math.round((targetDurationMs / 1000) * sampleRateHz);
  const dataBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(0xffffffff, 4); // Unbounded streaming RIFF length
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRateHz, 24);
  buf.writeUInt32LE(sampleRateHz * 2, 28); // byteRate = 32000 bytes/sec
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(0xffffffff, 40); // Unbounded streaming data length

  for (let i = 0; i < sampleCount; i += 1) {
    const sampleVal = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRateHz) * 6000);
    buf.writeInt16LE(sampleVal, 44 + i * 2);
  }
  return buf;
}

function extractUnitIdsFromWrappedCorpus(userPromptText) {
  const ids = [];
  const bracketRe = /\[unit_id=([^\s\]]+)/g;
  let m = bracketRe.exec(userPromptText);
  while (m !== null) {
    if (m[1] && !ids.includes(m[1])) {
      ids.push(m[1]);
    }
    m = bracketRe.exec(userPromptText);
  }
  const jsonRe = /"unit_id"\s*:\s*"([^"]+)"/g;
  m = jsonRe.exec(userPromptText);
  while (m !== null) {
    if (m[1] && !ids.includes(m[1])) {
      ids.push(m[1]);
    }
    m = jsonRe.exec(userPromptText);
  }
  return ids;
}

/**
 * Starts a local HTTP upstream server mocking both LLM (OpenAI-compatible & Gemini Interactions)
 * and TTS (`openai_speech`, `deepseek_tts`, `gemini_tts`) with exact request counting and streaming WAV overflow headers.
 */
async function startMockUpstreamServer() {
  const state = {
    llmCalls: [],
    ttsCalls: [],
    ttsHitsBySignature: new Map(),
    failNextLlmCall: false,
    ttsArtificialDelayMs: 65
  };

  const readRequestBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const rawBody = await readRequestBody(req);
    let parsedBody = {};
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      parsedBody = {};
    }

    // 1. OpenAI-compatible LLM endpoint (`/chat/completions`)
    if (req.method === 'POST' && urlPath.endsWith('/chat/completions')) {
      state.llmCalls.push({
        path: urlPath,
        authHeader: req.headers.authorization || '',
        body: parsedBody
      });

      if (state.failNextLlmCall) {
        state.failNextLlmCall = false;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Injected upstream LLM outage' } }));
        return;
      }

      const messages = Array.isArray(parsedBody.messages) ? parsedBody.messages : [];
      const sysText = String(messages[0]?.content || '');
      const usrText = String(messages[1]?.content || '');

      let replyContent = 'OK_FROM_MOCK_OPENAI_LLM';

      if (sysText.includes('selections') && usrText.includes('unit_id')) {
        const candidateIds = extractUnitIdsFromWrappedCorpus(usrText);
        const picked = candidateIds.slice(0, 8).map((uid, idx) => ({
          unit_id: uid,
          emotion: idx % 2 === 0 ? 'EMPHATIC' : 'NEUTRAL',
          chapter_title: idx < 4 ? '工程实测要点' : '避坑经验补充',
          host_transition_before: idx === 0 ? '接下来听听高价值工程跟帖讨论。' : null
        }));
        // Inject 1 hallucinated unit_id with host_transition_before to verify Gate A blocks both
        picked.push({
          unit_id: 'u_hallucinated_ghost_999',
          emotion: 'EXCITED',
          chapter_title: '幻觉测试章节',
          host_transition_before: '这条幻觉串场词绝不应该泄露到最终脚本中。'
        });
        replyContent = JSON.stringify({ selections: picked });
      } else if (sysText.includes('candidate_system_prompt')) {
        replyContent = JSON.stringify({
          analysis_summary: '已根据人工修订稿收敛开场串场长度，并将踩坑警示评论前置。',
          detected_deltas: [
            '前置了高优先级工程避坑单元',
            '精简了主持人过渡衔接句式',
            '校准了重点结论语句的情绪标签'
          ],
          candidate_system_prompt:
            '你是升级版播客总编导：1. 开场直奔主帖核心结论；2. 优先编排实测数据与踩坑提醒；3. 串场词控制在单句自然口语内。',
          recommended_inference_params: {
            temperature: 0.15,
            top_p: 0.9,
            max_tokens: 2048,
            thinking_mode: 'disabled',
            thinking_budget_tokens: 0,
            seed: 42
          }
        });
      } else if (/Translate/i.test(usrText)) {
        const srcLines = usrText.split('\n').slice(1).join(' ').trim();
        replyContent = `忠实口语译文（千万不要遗漏关键数值与 NOT 否定警告）：${srcLines}`;
      } else if (sysText.includes('"equivalent"')) {
        replyContent = JSON.stringify({ equivalent: true });
      } else if (sysText.includes('"compliant"')) {
        replyContent = JSON.stringify({ compliant: true });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl_mock_v3',
          choices: [{ index: 0, message: { role: 'assistant', content: replyContent } }],
          usage: {
            prompt_tokens: 120,
            prompt_tokens_details: { cached_tokens: 20 },
            completion_tokens: 30
          }
        })
      );
      return;
    }

    // 2. Gemini Interactions endpoint (`/v1/interactions` for LLM, `/v1beta/interactions` for Gemini TTS)
    if (req.method === 'POST' && urlPath.endsWith('/interactions')) {
      const isAudioFormat = parsedBody?.response_format?.type === 'audio';
      if (!isAudioFormat) {
        state.llmCalls.push({
          path: urlPath,
          authHeader: req.headers['x-goog-api-key'] || '',
          body: parsedBody
        });
        if (state.failNextLlmCall) {
          state.failNextLlmCall = false;
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Injected Gemini outage' } }));
          return;
        }
        const inText = String(parsedBody.input || '');
        const sysText = String(parsedBody.system_instruction || '');
        let outText = 'OK_FROM_MOCK_GEMINI_LLM';
        if (sysText.includes('"equivalent"')) {
          outText = JSON.stringify({ equivalent: true });
        } else if (sysText.includes('"compliant"')) {
          outText = JSON.stringify({ compliant: true });
        } else if (sysText.includes('candidate_system_prompt')) {
          outText = JSON.stringify({
            analysis_summary: '已按人工评价收敛章节过渡并提升技术细节权重。',
            detected_deltas: ['精简开场串场词', '优先高信息密度实测评论'],
            candidate_system_prompt: '你是升级版跨语种播客总编导，优先呈现关键实测数据与避坑经验。',
            recommended_inference_params: {
              temperature: 0.15,
              top_p: 0.9,
              max_tokens: 2048,
              thinking_mode: 'disabled',
              thinking_budget_tokens: 0,
              seed: null
            }
          });
        } else if (/Translate/i.test(inText) || /Translate/i.test(sysText)) {
          const rawSrc = inText.includes('\n') ? inText.split('\n').slice(1).join(' ').trim() : inText;
          outText = `中文口语忠实译制（千万不要遗漏否定警告）：${rawSrc}`;
        } else if (sysText.includes('selections') && inText.includes('unit_id')) {
          const ids = extractUnitIdsFromWrappedCorpus(inText);
          outText = JSON.stringify({
            selections: ids.slice(0, 6).map((uid) => ({
              unit_id: uid,
              emotion: 'NEUTRAL',
              chapter_title: '技术焦点讨论',
              host_transition_before: null
            }))
          });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            steps: [{ type: 'model_output', content: [{ type: 'text', text: outText }] }],
            usage: { input_tokens: 100, cached_tokens: 25, output_tokens: 20 }
          })
        );
        return;
      }

      // Gemini Native TTS (`gemini_tts`)
      const ttsText = String(parsedBody?.input?.[0]?.content?.[0]?.text || '');
      const voiceId = String(parsedBody?.generation_config?.speech_config?.[0]?.voice || 'Kore');
      const sigKey = `gemini_tts|${voiceId}|${ttsText}`;
      state.ttsCalls.push({
        protocol: 'gemini_tts',
        path: urlPath,
        apiKey: String(req.headers['x-goog-api-key'] || ''),
        voiceId,
        text: ttsText
      });
      state.ttsHitsBySignature.set(sigKey, (state.ttsHitsBySignature.get(sigKey) || 0) + 1);
      if (state.ttsArtificialDelayMs > 0) {
        await delayMs(state.ttsArtificialDelayMs);
      }
      const wavBuf = buildStreamingOverflowWavBytes(1500, 16000);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          steps: [
            {
              type: 'model_output',
              content: [{ type: 'audio', data: wavBuf.toString('base64') }]
            }
          ]
        })
      );
      return;
    }

    // 3. Binary HTTP TTS endpoints (`/audio/speech` for `openai_speech`, `/v1/tools/tts` for `deepseek_tts`)
    if (req.method === 'POST' && (urlPath.endsWith('/audio/speech') || urlPath.endsWith('/v1/tools/tts'))) {
      const isDeepseek = urlPath.endsWith('/v1/tools/tts');
      const ttsText = String(parsedBody.input || parsedBody.text || '');
      const voiceId = String(parsedBody.voice || parsedBody.voice_id || 'alloy');
      const sigKey = `${isDeepseek ? 'deepseek_tts' : 'openai_speech'}|${voiceId}|${ttsText}`;
      state.ttsCalls.push({
        protocol: isDeepseek ? 'deepseek_tts' : 'openai_speech',
        path: urlPath,
        apiKey: String(req.headers.authorization || ''),
        voiceId,
        text: ttsText
      });
      state.ttsHitsBySignature.set(sigKey, (state.ttsHitsBySignature.get(sigKey) || 0) + 1);
      if (state.ttsArtificialDelayMs > 0) {
        await delayMs(state.ttsArtificialDelayMs);
      }
      const wavBuf = buildStreamingOverflowWavBytes(1500, 16000);
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end(wavBuf);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Unhandled mock route ${req.method} ${urlPath}` }));
  });

  const port = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : 0);
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    state,
    resetTtsCounters() {
      state.ttsCalls.length = 0;
      state.ttsHitsBySignature.clear();
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      })
  };
}

async function waitForHttpHealth(url, label, stderrGetter, timeoutMs = 18_000) {
  const deadlineMs = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadlineMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        return;
      }
      lastErr = `HTTP ${resp.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await delayMs(80);
  }
  throw new Error(`${label} failed to become healthy at ${url} (${lastErr}). Stderr: ${stderrGetter()}`);
}

async function terminateChildProcess(child) {
  if (!child || child.exitCode !== null || child.killed) {
    return;
  }
  await new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(killTimer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(killTimer);
      resolve();
    }
  });
}

async function spawnOrchestratorProcess({ dataDir, legacySecretsPath }) {
  const port = await allocateEphemeralPort();
  let stderrLog = '';
  const child = spawn('uv', ['run', 'python', '-m', 'orchestrator.server'], {
    cwd: path.join(REPO_ROOT, 'backend-orchestrator'),
    env: {
      ...process.env,
      PCR_ORCHESTRATOR_HOST: '127.0.0.1',
      PCR_ORCHESTRATOR_PORT: String(port),
      PCR_ORCHESTRATOR_DATA_DIR: dataDir,
      PCR_LEGACY_SECRETS_PATH: legacySecretsPath
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', (chunk) => {
    stderrLog += chunk.toString('utf8');
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHttpHealth(`${baseUrl}/healthz`, 'orchestrator.server', () => stderrLog);
  return {
    port,
    baseUrl,
    child,
    stop: () => terminateChildProcess(child)
  };
}

async function spawnBffProcess({ dataDir, orchestratorUrl }) {
  let stdoutLog = '';
  let stderrLog = '';
  const child = spawn(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', path.join(REPO_ROOT, 'backend-bff/run-server.mjs')],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PCR_BFF_HOST: '127.0.0.1',
        PCR_BFF_PORT: '0',
        PCR_BFF_DATA_DIR: dataDir,
        PCR_ORCHESTRATOR_URL: orchestratorUrl
      },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  child.stderr.on('data', (chunk) => {
    stderrLog += chunk.toString('utf8');
  });

  const boundPort = await new Promise((resolve, reject) => {
    const bootTimer = setTimeout(() => {
      reject(new Error(`Timed out waiting for BFF port0 startup banner. Stderr: ${stderrLog}`));
    }, 15_000);
    child.stdout.on('data', (chunk) => {
      stdoutLog += chunk.toString('utf8');
      const match = stdoutLog.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (match && match[1]) {
        clearTimeout(bootTimer);
        resolve(Number.parseInt(match[1], 10));
      }
    });
    child.once('exit', (code) => {
      clearTimeout(bootTimer);
      reject(new Error(`BFF exited prematurely with code=${code}. Stderr: ${stderrLog}`));
    });
  });

  const baseUrl = `http://127.0.0.1:${boundPort}`;
  await waitForHttpHealth(`${baseUrl}/healthz`, 'backend-bff', () => stderrLog);
  return {
    port: boundPort,
    baseUrl,
    child,
    stop: () => terminateChildProcess(child)
  };
}

async function sendJson(baseUrl, reqPath, { method = 'GET', headers = {}, body } = {}) {
  const reqHeaders = { Accept: 'application/json', ...headers };
  let rawBody;
  if (body !== undefined) {
    rawBody = typeof body === 'string' ? body : JSON.stringify(body);
    if (!reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
  }
  const resp = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: reqHeaders,
    ...(rawBody !== undefined ? { body: rawBody } : {})
  });
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: resp.status, headers: resp.headers, json, text };
}

function assertFileMode0600(filePath, label) {
  assertCondition(fs.existsSync(filePath), `${label} missing on disk: ${filePath}`);
  const mode = fs.statSync(filePath).mode & 0o777;
  assertCondition(
    mode === 0o600,
    `${label} expected file mode 0600, got 0${mode.toString(8)} (${filePath})`
  );
}

function verifyStaticFrontendRedlinesAndInvariants() {
  const ttsStudioSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/tts/tts-studio-view.tsx'),
    'utf8'
  );
  const ttsPanelsSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/tts/tts-panels.tsx'),
    'utf8'
  );
  const ttsCombinedSrc = `${ttsStudioSrc}\n${ttsPanelsSrc}`;
  const ttsDialogSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/infra/tts-vendor-dialog.tsx'),
    'utf8'
  );
  const macosPanelSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/infra/macos-and-cache-panel.tsx'),
    'utf8'
  );
  const infraViewSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/infra/infra-config-view.tsx'),
    'utf8'
  );
  const scriptEditorSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/director/script-line-editor.tsx'),
    'utf8'
  );
  const waveformSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/tts/waveform-player.tsx'),
    'utf8'
  );

  // 1. Strict `cache_hit === true` badge rule across all TTS views
  assertCondition(
    ttsCombinedSrc.includes('slice.cache_hit === true && <Badge variant="default">缓存命中</Badge>'),
    'tts-studio-view.tsx must guard slice "缓存命中" badge strictly behind `slice.cache_hit === true`'
  );
  assertCondition(
    ttsCombinedSrc.includes('r.cache_hit === true && <Badge variant="default">缓存命中</Badge>'),
    'tts-studio-view.tsx must guard audition "缓存命中" badge strictly behind `r.cache_hit === true`'
  );
  assertCondition(
    ttsDialogSrc.includes('props.auditionResult.cache_hit === true && <Badge variant="default">缓存命中</Badge>'),
    'tts-vendor-dialog.tsx must guard "缓存命中" badge strictly behind `cache_hit === true`'
  );
  assertCondition(
    (macosPanelSrc.includes('auditionRes.cache_hit === true && <Badge variant="default">缓存命中</Badge>') || macosPanelSrc.includes('auditionRes.cache_hit === true && <Badge variant="ok">缓存命中</Badge>')),
    'macos-and-cache-panel.tsx must guard "缓存命中" badge strictly behind `cache_hit === true`'
  );
  assertCondition(
    infraViewSrc.includes('cacheHit: res.cache_hit === true') &&
      (infraViewSrc.includes('{auditionAudioUrl.cacheHit && <Badge variant="default">缓存命中</Badge>}') || infraViewSrc.includes('{auditionAudioUrl.cacheHit && <Badge variant="ok">缓存命中</Badge>}')),
    'infra-config-view.tsx must guard "缓存命中" badge strictly behind `res.cache_hit === true`'
  );

  // Ensure no "缓存未命中" / "未命中" / "新合成" badge anti-patterns exist anywhere in web src
  const walkAllWebFiles = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkAllWebFiles(full));
      else if (/\.(ts|tsx)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  for (const file of walkAllWebFiles(WEB_SRC_DIR)) {
    const content = fs.readFileSync(file, 'utf8');
    assertCondition(
      !content.includes('缓存未命中') && !content.includes('>未命中<') && !content.includes('>新合成<'),
      `Prohibited cache-miss badge label found in ${path.relative(REPO_ROOT, file)}`
    );
  }

  // 2. Strict `SAME_LANG_VERBATIM` read-only lock in React ScriptLineEditor
  assertCondition(
    scriptEditorSrc.includes('current.utterance_kind === "SAME_LANG_VERBATIM" && patch.display_text !== undefined'),
    'script-line-editor.tsx must block state mutation of display_text on SAME_LANG_VERBATIM lines'
  );
  assertCondition(
    scriptEditorSrc.includes('line.utterance_kind === "SAME_LANG_VERBATIM" || line.editable_text === false') &&
      scriptEditorSrc.includes('readOnly'),
    'script-line-editor.tsx must render readOnly Textarea for SAME_LANG_VERBATIM lines'
  );

  // 3. Real Web Audio decodeAudioData + 0xFFFFFFFF header normalizer in WaveformPlayer
  assertCondition(
    waveformSrc.includes('.decodeAudioData(') &&
      waveformSrc.includes('0xffffffff') &&
      waveformSrc.includes('normalizeStreamingWavHeaderBytes'),
    'waveform-player.tsx must decode real amplitude peaks via Web Audio decodeAudioData and normalize 0xFFFFFFFF headers'
  );
}

export async function verifyWorkbenchV3Mainline() {
  registerWebAliasHooks();
  verifyStaticFrontendRedlinesAndInvariants();

  const webCryptoSigner = await import(pathToFileURL(path.join(WEB_SRC_DIR, 'lib/crypto-signer.ts')).href);
  const webApiClient = await import(pathToFileURL(path.join(WEB_SRC_DIR, 'lib/api-client.ts')).href);
  const webSamplePacks = await import(pathToFileURL(path.join(WEB_SRC_DIR, 'lib/sample-packs.ts')).href);
  const webConcurrencyRunner = await import(
    pathToFileURL(path.join(WEB_SRC_DIR, 'lib/concurrency-runner.ts')).href
  );

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-v3-mainline-'));
  const orchDataDir = path.join(tempRoot, 'orch-data');
  const bffDataDir = path.join(tempRoot, 'bff-data');
  const legacySecretsPath = path.join(tempRoot, '.workbench.secrets.json');

  // Seed legacy `.workbench.secrets.json` with 1 populated legacy DeepSeek entry and 1 empty-key entry
  fs.writeFileSync(
    legacySecretsPath,
    JSON.stringify(
      {
        llmVendors: [
          {
            id: 'legacy_ds_cn',
            display_name: 'DeepSeek V3 Legacy',
            region: 'CN-Region',
            protocol: 'openai_compatible',
            base_url: 'https://api.deepseek.com/v1',
            api_key: 'sk-legacy-deepseek-key-0e2f',
            model_id: 'deepseek-chat',
            enabled: true,
            priority: 5
          },
          {
            id: 'legacy_empty_openai',
            display_name: 'Empty OpenAI',
            region: 'Global-Region',
            protocol: 'openai_compatible',
            base_url: 'https://api.openai.com/v1',
            api_key: '   ',
            model_id: 'gpt-4o-mini',
            enabled: true,
            priority: 6
          }
        ]
      },
      null,
      2
    ),
    { mode: 0o600 }
  );

  const mockUpstream = await startMockUpstreamServer();
  let orchProc = null;
  let bffProc = null;
  const originalFetch = globalThis.fetch;

  try {
    // =========================================================================
    // PHASE 1: M-AI-01 & M-BFF-01 (Proxy, Migration, Billing, Auth & Restart)
    // =========================================================================
    orchProc = await spawnOrchestratorProcess({ dataDir: orchDataDir, legacySecretsPath });
    bffProc = await spawnBffProcess({ dataDir: bffDataDir, orchestratorUrl: orchProc.baseUrl });

    // Verify BFF health & `/v2/ops/orchestrator/healthz` proxy
    const bffHealth = await sendJson(bffProc.baseUrl, '/healthz');
    assertCondition(bffHealth.status === 200 && bffHealth.json?.status === 'ok', 'BFF /healthz failed');
    const orchProxyHealth = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/healthz');
    assertCondition(
      orchProxyHealth.status === 200 && orchProxyHealth.json?.service === 'pcr-orchestrator',
      'BFF -> Orchestrator /healthz proxy failed'
    );

    // Verify legacy `.workbench.secrets.json` migration & 0600 permissions
    assertFileMode0600(path.join(orchDataDir, 'llm_vendors.json'), 'llm_vendors.json');
    const migratedVendorsRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm');
    assertCondition(migratedVendorsRes.status === 200, 'GET /v2/ops/orchestrator/vendors/llm failed');
    const migratedList = migratedVendorsRes.json?.vendors || [];
    assertCondition(
      migratedList.length === 1 && migratedList[0].id === 'legacy_ds_cn',
      `Expected exactly 1 non-empty legacy vendor migrated, got ${JSON.stringify(migratedList)}`
    );
    assertCondition(
      migratedList[0].model_id === 'deepseek-flash' &&
        migratedList[0].base_url === 'https://api.deepseek.com' &&
        migratedList[0].has_api_key === true &&
        migratedList[0].masked_key_preview === '***0e2f' &&
        migratedList[0].api_key === undefined &&
        migratedList[0].billing?.currency === 'CNY',
      `Legacy DeepSeek upgrade/redaction mismatch: ${JSON.stringify(migratedList[0])}`
    );

    // Disable legacy external URL vendor so live tests route strictly to local mock upstream
    const { has_api_key: _hasKey, masked_key_preview: _maskPreview, ...legacyEditableFields } =
      migratedList[0];
    const disableLegacyRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm', {
      method: 'POST',
      body: {
        ...legacyEditableFields,
        enabled: false,
        priority: 99
      }
    });
    assertCondition(
      disableLegacyRes.status === 200 && disableLegacyRes.json?.vendor?.has_api_key === true,
      'Updating existing LLM vendor with blank api_key must preserve original secret'
    );

    // Missing `billing` MUST be rejected with HTTP 422
    const missingBillingRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm', {
      method: 'POST',
      body: {
        preset_vendor_key: 'custom',
        display_name: 'Missing Billing LLM',
        region: 'Global-Region',
        protocol: 'openai_compatible',
        base_url: mockUpstream.baseUrl,
        api_key: 'sk-test-missing-billing',
        model_id: 'mock-gpt-v1',
        enabled: true,
        priority: 1
      }
    });
    assertCondition(
      missingBillingRes.status === 422,
      `Missing LLM billing expected 422, got ${missingBillingRes.status}`
    );

    // Save custom CN-Region & Global-Region LLM vendors pointing to local mock upstream
    const saveCnLlmRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm', {
      method: 'POST',
      body: {
        id: 'llm_mock_cn',
        preset_vendor_key: 'custom',
        display_name: 'Mock DeepSeek CN',
        region: 'CN-Region',
        protocol: 'openai_compatible',
        base_url: mockUpstream.baseUrl,
        api_key: 'sk-mock-cn-secret-1111',
        model_id: 'deepseek-flash',
        enabled: true,
        priority: 1,
        roles: ['selector', 'translator', 'verifier', 'moderator'],
        timeout_ms: 15000,
        billing: {
          currency: 'CNY',
          billing_mode: 'PER_1M_TOKENS',
          input_price_per_1m_tokens: 2.0,
          cached_input_price_per_1m_tokens: 0.5,
          output_price_per_1m_tokens: 8.0,
          price_per_call: 0
        },
        inference_params: {
          temperature: 0.25,
          top_p: 0.9,
          max_tokens: 2048,
          thinking_mode: 'disabled',
          thinking_budget_tokens: 0,
          seed: 7
        }
      }
    });
    assertCondition(saveCnLlmRes.status === 200, `Save CN LLM failed: ${saveCnLlmRes.text}`);

    const saveGlobalLlmRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm', {
      method: 'POST',
      body: {
        id: 'llm_mock_global',
        preset_vendor_key: 'gemini',
        display_name: 'Mock Gemini Global',
        region: 'Global-Region',
        protocol: 'gemini_native',
        base_url: mockUpstream.baseUrl,
        api_key: 'AIzaMockGlobalSecret2222',
        model_id: 'gemini-3.5-flash-lite',
        enabled: true,
        priority: 1,
        roles: ['selector', 'translator', 'verifier', 'moderator'],
        timeout_ms: 15000,
        billing: {
          currency: 'USD',
          billing_mode: 'PER_1M_TOKENS',
          input_price_per_1m_tokens: 0.1,
          cached_input_price_per_1m_tokens: 0.025,
          output_price_per_1m_tokens: 0.4,
          price_per_call: 0
        },
        inference_params: {
          temperature: 0.2,
          top_p: 0.95,
          max_tokens: 2048,
          thinking_mode: 'disabled',
          thinking_budget_tokens: 0,
          seed: null
        }
      }
    });
    assertCondition(saveGlobalLlmRes.status === 200, `Save Global LLM failed: ${saveGlobalLlmRes.text}`);

    // Probe unsaved draft & saved vendor instance; verify usage & exact estimated_cost
    const draftProbeRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm/probe', {
      method: 'POST',
      body: {
        protocol: 'openai_compatible',
        base_url: mockUpstream.baseUrl,
        api_key: 'sk-draft-probe-9999',
        model_id: 'draft-model-v1',
        billing: {
          currency: 'CNY',
          billing_mode: 'PER_1M_TOKENS',
          input_price_per_1m_tokens: 2.0,
          cached_input_price_per_1m_tokens: 0.5,
          output_price_per_1m_tokens: 8.0,
          price_per_call: 0
        },
        inference_params: {
          temperature: 0.3,
          top_p: 0.85,
          max_tokens: 512,
          thinking_mode: 'disabled',
          thinking_budget_tokens: 0,
          seed: 99
        }
      }
    });
    assertCondition(
      draftProbeRes.status === 200 &&
        draftProbeRes.json?.ok === true &&
        draftProbeRes.json?.usage?.input_tokens === 120 &&
        draftProbeRes.json?.usage?.cached_input_tokens === 20 &&
        draftProbeRes.json?.usage?.output_tokens === 30 &&
        draftProbeRes.json?.usage?.is_estimated === false &&
        draftProbeRes.json?.estimated_cost?.currency === 'CNY' &&
        draftProbeRes.json?.estimated_cost?.amount > 0,
      `Draft LLM probe failed: ${JSON.stringify(draftProbeRes.json)}`
    );
    const lastRecordedLlmReq = mockUpstream.state.llmCalls.at(-1);
    assertCondition(
      lastRecordedLlmReq?.body?.temperature === 0.3 &&
        lastRecordedLlmReq?.body?.top_p === 0.85 &&
        lastRecordedLlmReq?.body?.seed === 99,
      'LlmInferenceParams were not forwarded to upstream LLM HTTP body'
    );

    const savedProbeRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm/probe', {
      method: 'POST',
      body: { vendor_id: 'llm_mock_global' }
    });
    assertCondition(
      savedProbeRes.status === 200 &&
        savedProbeRes.json?.ok === true &&
        savedProbeRes.json?.estimated_cost?.currency === 'USD' &&
        savedProbeRes.json?.estimated_cost?.amount > 0,
      `Saved Gemini LLM probe failed: ${JSON.stringify(savedProbeRes.json)}`
    );

    // Verify `resolve-linked-key` same-region 200 vs cross-region `403 REGION_ISOLATION_MISMATCH`
    const sameRegionResolve = await sendJson(
      orchProc.baseUrl,
      '/internal/v2/vendors/resolve-linked-key',
      {
        method: 'POST',
        body: { llm_vendor_id: 'llm_mock_cn', expected_region: 'CN-Region' }
      }
    );
    assertCondition(
      sameRegionResolve.status === 200 && sameRegionResolve.json?.api_key === 'sk-mock-cn-secret-1111',
      'Same-region resolve-linked-key failed'
    );

    const crossRegionResolve = await sendJson(
      orchProc.baseUrl,
      '/internal/v2/vendors/resolve-linked-key',
      {
        method: 'POST',
        body: { llm_vendor_id: 'llm_mock_cn', expected_region: 'Global-Region' }
      }
    );
    assertCondition(
      crossRegionResolve.status === 403 &&
        String(crossRegionResolve.json?.code || crossRegionResolve.text).includes('REGION_ISOLATION_MISMATCH'),
      `Cross-region resolve-linked-key expected 403 REGION_ISOLATION_MISMATCH, got ${crossRegionResolve.status}: ${crossRegionResolve.text}`
    );

    // Verify default `Test Bench` login (`200`), bad password (`401`), duplicate email (`409`), `0600` & zero plaintext password
    assertFileMode0600(path.join(bffDataDir, 'users.json'), 'users.json');
    assertFileMode0600(path.join(bffDataDir, 'quota_ledger.json'), 'quota_ledger.json');
    const rawUsersDiskText = fs.readFileSync(path.join(bffDataDir, 'users.json'), 'utf8');
    assertCondition(
      !rawUsersDiskText.includes('test123456'),
      '[SECURITY_REDLINE] Plaintext password "test123456" found inside users.json!'
    );

    const benchLogin = await sendJson(bffProc.baseUrl, '/v2/auth/login', {
      method: 'POST',
      body: { email: 'test_bench@gmail.com', password: 'test123456' }
    });
    assertCondition(
      benchLogin.status === 200 &&
        benchLogin.json?.user?.username === 'Test Bench' &&
        benchLogin.json?.user?.account_id === 'usr_test_bench' &&
        benchLogin.json?.session?.access_token,
      `Default Test Bench login failed: ${benchLogin.text}`
    );

    const badPassLogin = await sendJson(bffProc.baseUrl, '/v2/auth/login', {
      method: 'POST',
      body: { email: 'test_bench@gmail.com', password: 'wrong_password_999' }
    });
    assertCondition(badPassLogin.status === 401, `Bad password expected 401, got ${badPassLogin.status}`);

    const dupBenchReg = await sendJson(bffProc.baseUrl, '/v2/auth/register', {
      method: 'POST',
      body: {
        email: 'TEST_BENCH@GMAIL.COM',
        username: 'Dup Bench',
        password: 'test123456',
        home_region: 'Global-Region',
        subscription_tier: 'PRO'
      }
    });
    assertCondition(
      dupBenchReg.status === 409 && dupBenchReg.json?.error_code === 'EMAIL_ALREADY_REGISTERED',
      `Duplicate email registration expected 409 EMAIL_ALREADY_REGISTERED, got ${dupBenchReg.status}`
    );

    // Batch user seed + PATCH `/v2/ops/users/:id` (`ios_prefs`, `mounted_task`, quota override)
    const batchSeedRes = await sendJson(bffProc.baseUrl, '/v2/ops/users/batch-seed', {
      method: 'POST',
      body: {
        users: [
          { email: 'user_a_global@pcr.test', username: 'User A', home_region: 'Global-Region', subscription_tier: 'PRO' },
          { email: 'user_b_global@pcr.test', username: 'User B', home_region: 'Global-Region', subscription_tier: 'PLUS' },
          { email: 'user_c_lowquota@pcr.test', username: 'User C', home_region: 'Global-Region', subscription_tier: 'FREE' },
          { email: 'user_d_erase@pcr.test', username: 'User D', home_region: 'Global-Region', subscription_tier: 'PRO' },
          { email: 'user_e_cn@pcr.test', username: 'User E CN', home_region: 'CN-Region', subscription_tier: 'PRO' }
        ]
      }
    });
    assertCondition(
      batchSeedRes.status === 201 && batchSeedRes.json?.created?.length === 5,
      `Batch seed failed: ${batchSeedRes.text}`
    );

    const userA = batchSeedRes.json.users.find((u) => u.email === 'user_a_global@pcr.test');
    const patchUserARes = await sendJson(bffProc.baseUrl, `/v2/ops/users/${userA.account_id}`, {
      method: 'PATCH',
      body: {
        set_remaining_quota_ms: 777000,
        ios_prefs: {
          director_prefs: {
            mode: 'FIRESIDE',
            density_tier: 'DEEP',
            op_must_read: true,
            pitfall_boost: true,
            filter_low_info: true
          },
          default_cache_domain: 'PRIVATE',
          tau_lineage: 0.79,
          c_batch_comments: 90
        },
        mounted_task: {
          workflow_kind: 'TTS_SYNTHESIZE_PRIVATE',
          sample_pack_id: 'pack_private_medical',
          target_cache_domain: 'PRIVATE'
        }
      }
    });
    assertCondition(
      patchUserARes.status === 200 &&
        patchUserARes.json?.user?.remaining_quota_ms === 777000 &&
        patchUserARes.json?.user?.ios_prefs?.director_prefs?.mode === 'FIRESIDE' &&
        patchUserARes.json?.user?.ios_prefs?.tau_lineage === 0.79,
      `PATCH user failed: ${patchUserARes.text}`
    );

    // KILL & RESTART BOTH `orchestrator` and `bff` child processes on the same temp data dirs!
    await bffProc.stop();
    await orchProc.stop();
    orchProc = await spawnOrchestratorProcess({ dataDir: orchDataDir, legacySecretsPath });
    bffProc = await spawnBffProcess({ dataDir: bffDataDir, orchestratorUrl: orchProc.baseUrl });

    // Assert full state survival across dual-daemon restart
    const loginUserAAfterRestart = await sendJson(bffProc.baseUrl, '/v2/auth/login', {
      method: 'POST',
      body: { email: 'user_a_global@pcr.test', password: 'test123456' }
    });
    assertCondition(
      loginUserAAfterRestart.status === 200 &&
        loginUserAAfterRestart.json?.user?.remaining_quota_ms === 777000 &&
        loginUserAAfterRestart.json?.user?.ios_prefs?.director_prefs?.mode === 'FIRESIDE' &&
        loginUserAAfterRestart.json?.user?.mounted_task?.workflow_kind === 'TTS_SYNTHESIZE_PRIVATE',
      `User A quota/ios_prefs/mounted_task lost after BFF restart: ${loginUserAAfterRestart.text}`
    );

    const llmAfterRestart = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/vendors/llm');
    assertCondition(
      llmAfterRestart.status === 200 &&
        llmAfterRestart.json?.vendors?.length === 3 &&
        llmAfterRestart.json.vendors.every((v) => v.has_api_key === true && Boolean(v.billing)),
      `LLM vendors/keys/billing lost after Orchestrator restart: ${llmAfterRestart.text}`
    );

    // =========================================================================
    // PHASE 2: M-AI-02 & M-AI-03 (Clean, Translate, >240 Multi-Batch, Verbatim Lock & Prompt Evolution)
    // =========================================================================
    const cleanRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/testing/clean', {
      method: 'POST',
      body: {
        tau_lineage: 0.85,
        raw_items: [
          {
            unit_id: 'u_clean_main',
            unit_kind: 'POST_BODY',
            author_id: 'op_clean',
            is_anonymous: false,
            parent_id: null,
            dom_confidence: 0.99,
            has_image: false,
            upvotes: 300,
            published_offset_hours: 0,
            raw_text: '<script>alert(1)</script><p>分布式网关调优复盘\u200b\u202e：超时与重试边界</p>&lt;speak&gt;'
          },
          {
            unit_id: 'u_clean_low_conf',
            unit_kind: 'COMMENT',
            author_id: 'replier_1',
            is_anonymous: false,
            parent_id: 'u_clean_main',
            dom_confidence: 0.65,
            has_image: false,
            upvotes: 45,
            published_offset_hours: 1.5,
            raw_text: '<div>低置信父子引用测试样本</div>'
          },
          {
            unit_id: 'u_clean_img_only',
            unit_kind: 'COMMENT',
            author_id: 'img_poster',
            is_anonymous: false,
            parent_id: 'u_clean_main',
            dom_confidence: 0.95,
            has_image: true,
            upvotes: 20,
            published_offset_hours: 2.0,
            raw_text: '<img src="diagram.png" />'
          }
        ]
      }
    });
    assertCondition(cleanRes.status === 200, `/testing/clean failed: ${cleanRes.text}`);
    const cleanedUnits = cleanRes.json.cleaned_units;
    assertCondition(
      cleanedUnits[0].clean_text === '分布式网关调优复盘：超时与重试边界' &&
        cleanRes.json.cleaning_report[0].stripped_html_or_ctrl === true,
      `HTML/zero-width/bidi/SSML strip failed: ${JSON.stringify(cleanedUnits[0])}`
    );
    assertCondition(
      cleanedUnits[1].lineage_degraded === true && cleanedUnits[1].parent_id === null,
      'tau_lineage degradation failed to null out low-confidence parent_id'
    );
    assertCondition(
      cleanedUnits[2].media_only_type === 'IMAGE' && cleanedUnits[2].clean_text === '',
      'Image-only unit failed to classify as IMAGE with empty clean_text'
    );
    for (const u of cleanedUnits) {
      const expectedHex = computeUnitSha256(u.unit_id, u.author_id, u.clean_text);
      assertCondition(
        u.text_sha256 === expectedHex,
        `Cleaned unit ${u.unit_id} SHA-256 mismatch: expected ${expectedHex}, got ${u.text_sha256}`
      );
    }

    // Verify `/testing/translate`
    const transRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/testing/translate', {
      method: 'POST',
      body: {
        region_code: 'Global-Region',
        source_lang: 'en-US',
        target_lang: 'zh-CN',
        items: [
          {
            unit_id: 'u_tr_01',
            clean_text: 'Running SQLite WAL handled 14,500 QPS; do NOT omit busy_timeout=5000ms.'
          }
        ]
      }
    });
    assertCondition(
      transRes.status === 200 &&
        transRes.json?.vendor_used === 'llm_mock_global' &&
        transRes.json?.results?.[0]?.sanity_passed === true &&
        transRes.json?.results?.[0]?.translated_text.includes('14,500'),
      `/testing/translate failed: ${transRes.text}`
    );

    // Multi-Batch Director Session with 3 batches totaling >= 245 comments (>200 single-request cap)
    const buildBatchItems = (startSeq, count) => {
      const arr = [];
      for (let i = 0; i < count; i += 1) {
        const seq = startSeq + i;
        arr.push({
          unit_id: `u_mb_cmt_${String(seq).padStart(3, '0')}`,
          unit_kind: 'COMMENT',
          author_id: `author_${(seq % 9) + 1}`,
          is_anonymous: seq % 13 === 0,
          parent_id: seq % 4 === 0 ? 'u_mb_post' : null,
          dom_confidence: seq % 8 === 0 ? 0.7 : 0.96,
          has_image: false,
          upvotes: Math.max(3, 500 - seq),
          published_offset_hours: Number((seq * 0.1).toFixed(2)),
          raw_text: `第 ${seq} 条分布式存储压测记录：开启批量提交与连接池隔离后，长尾响应时间稳定控制在合理区间。`
        });
      }
      return arr;
    };

    const batch1Items = [
      {
        unit_id: 'u_mb_post',
        unit_kind: 'POST_BODY',
        author_id: 'op_storage',
        is_anonymous: false,
        parent_id: null,
        dom_confidence: 0.99,
        has_image: false,
        upvotes: 1800,
        published_offset_hours: 0,
        raw_text: '大规模对象存储网关演进总结：如何在高并发读写下兼顾缓存命中率与跨租户严格隔离。'
      },
      {
        unit_id: 'u_mb_img_only',
        unit_kind: 'COMMENT',
        author_id: 'op_storage',
        is_anonymous: false,
        parent_id: 'u_mb_post',
        dom_confidence: 0.98,
        has_image: true,
        upvotes: 320,
        published_offset_hours: 0.2,
        raw_text: '[图片]'
      },
      ...buildBatchItems(1, 82)
    ];

    const createSessRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/director/sessions', {
      method: 'POST',
      body: {
        post_id: 'post_multibatch_250',
        source_domain: 'www.reddit.com',
        detected_source_lang: 'zh-CN',
        tau_lineage: 0.85,
        initial_units: batch1Items
      }
    });
    assertCondition(createSessRes.status === 200, `Create director session failed: ${createSessRes.text}`);
    const sessionId = createSessRes.json.session.session_id;

    // Append Batch 2 (85 comments, overlapping 3 IDs to verify deduplication) & Batch 3 (85 comments) -> total > 250 units
    const append2Res = await sendJson(
      bffProc.baseUrl,
      `/v2/ops/orchestrator/director/sessions/${sessionId}/batches`,
      {
        method: 'POST',
        body: { raw_items: buildBatchItems(80, 85), tau_lineage: 0.85 }
      }
    );
    assertCondition(append2Res.status === 200 && append2Res.json.deduplicated_count === 3, 'Batch 2 append/dedup failed');

    const append3Res = await sendJson(
      bffProc.baseUrl,
      `/v2/ops/orchestrator/director/sessions/${sessionId}/batches`,
      {
        method: 'POST',
        body: { raw_items: buildBatchItems(165, 85), tau_lineage: 0.85 }
      }
    );
    assertCondition(
      append3Res.status === 200 &&
        append3Res.json.session.batch_count === 3 &&
        append3Res.json.total_units >= 250,
      `Expected >=250 merged units across 3 batches, got ${append3Res.json?.total_units}`
    );

    const sessionUnitsById = new Map(append3Res.json.session.units.map((u) => [u.unit_id, u]));

    // Generate structured Reading Script over >250-unit session
    const genScriptRes = await sendJson(
      bffProc.baseUrl,
      `/v2/ops/orchestrator/director/sessions/${sessionId}/generate-script`,
      {
        method: 'POST',
        body: {
          region_code: 'CN-Region',
          target_lang: 'zh-CN',
          passthrough_langs: ['zh-CN'],
          per_post_override: 'AUTO',
          director_prefs: {
            mode: 'ROUNDTABLE',
            density_tier: 'STANDARD',
            op_must_read: true,
            pitfall_boost: true,
            filter_low_info: true
          }
        }
      }
    );
    assertCondition(
      genScriptRes.status === 200 &&
        genScriptRes.json?.fallback_to_offline === false &&
        genScriptRes.json?.llm_vendor_used === 'llm_mock_cn' &&
        genScriptRes.json?.guard_metrics?.dropped_unknown_unit_count >= 1,
      `generate-script failed or missed hallucination guard: ${genScriptRes.text}`
    );

    const scriptLines = genScriptRes.json.lines;
    assertCondition(Array.isArray(scriptLines) && scriptLines.length >= 4, 'Expected >=4 script lines');
    assertCondition(
      !scriptLines.some((ln) => ln.unit_id === 'u_hallucinated_ghost_999' || ln.display_text.includes('幻觉串场词')),
      'Hallucinated unit_id or its orphaned host_transition_before leaked into script lines!'
    );

    const verbatimLines = scriptLines.filter((ln) => ln.utterance_kind === 'SAME_LANG_VERBATIM');
    assertCondition(verbatimLines.length >= 3, 'Expected >=3 SAME_LANG_VERBATIM lines');
    let prevSpeakerKey = null;
    let prevVoiceSlot = null;
    for (const ln of scriptLines) {
      if (ln.utterance_kind === 'SAME_LANG_VERBATIM') {
        const origUnit = sessionUnitsById.get(ln.unit_id);
        assertCondition(Boolean(origUnit), `Unknown unit_id in script line: ${ln.unit_id}`);
        const expectedSha = computeUnitSha256(origUnit.unit_id, origUnit.author_id, origUnit.clean_text);
        assertCondition(
          ln.editable_text === false &&
            ln.display_text === origUnit.clean_text &&
            ln.source_clean_text === origUnit.clean_text &&
            ln.text_sha256 === expectedSha,
          `SAME_LANG_VERBATIM immutability invariant violated on ${ln.unit_id}: ${JSON.stringify(ln)}`
        );
        const speakerKey = origUnit.is_anonymous ? `anon:${origUnit.unit_id}` : `auth:${origUnit.author_id}`;
        if (!ln.is_op && prevSpeakerKey !== null && prevSpeakerKey !== speakerKey) {
          assertCondition(
            ln.voice_slot !== prevVoiceSlot,
            `Adjacent netizen voice collision detected: ${ln.voice_slot} on ${ln.unit_id}`
          );
        }
        prevSpeakerKey = ln.is_op ? null : speakerKey;
        prevVoiceSlot = ln.is_op ? null : ln.voice_slot;
      }
    }

    // Verify explicit `fallback_to_offline: true` when cloud LLM fails (zero silent degradation)
    mockUpstream.state.failNextLlmCall = true;
    const fallbackScriptRes = await sendJson(
      bffProc.baseUrl,
      `/v2/ops/orchestrator/director/sessions/${sessionId}/generate-script`,
      {
        method: 'POST',
        body: {
          region_code: 'CN-Region',
          target_lang: 'zh-CN',
          passthrough_langs: ['zh-CN'],
          per_post_override: 'AUTO'
        }
      }
    );
    assertCondition(
      fallbackScriptRes.status === 200 &&
        fallbackScriptRes.json?.fallback_to_offline === true &&
        Boolean(fallbackScriptRes.json?.fallback_reason),
      `Expected explicit fallback_to_offline=true on upstream LLM failure: ${fallbackScriptRes.text}`
    );

    // Tampered `SAME_LANG_VERBATIM` submitted to `evolve-prompt` MUST return 422 `VERBATIM_TEXT_IMMUTABLE`
    const tamperedRevised = scriptLines.map((ln) =>
      ln.utterance_kind === 'SAME_LANG_VERBATIM' && ln.unit_id === verbatimLines[0].unit_id
        ? { ...ln, display_text: `${ln.display_text}（被篡改字样）` }
        : ln
    );
    const tamperedEvolveRes = await sendJson(
      bffProc.baseUrl,
      '/v2/ops/orchestrator/director/evolve-prompt',
      {
        method: 'POST',
        body: {
          region_code: 'CN-Region',
          current_system_prompt: '初始编导提示词正文',
          original_lines: scriptLines,
          revised_lines: tamperedRevised,
          human_score: 2,
          critique_notes: '试图篡改同语种原文测试'
        }
      }
    );
    assertCondition(
      tamperedEvolveRes.status === 422 &&
        String(tamperedEvolveRes.json?.code || tamperedEvolveRes.text).includes('VERBATIM_TEXT_IMMUTABLE'),
      `Tampered SAME_LANG_VERBATIM expected 422 VERBATIM_TEXT_IMMUTABLE, got ${tamperedEvolveRes.status}: ${tamperedEvolveRes.text}`
    );

    // Valid human edits (reorder, edit HOST_TRANSITION, adjust emotion/pause) -> evolve-prompt -> create/activate/rollback prompt versions
    const validRevised = scriptLines
      .slice(0, Math.max(3, scriptLines.length - 1))
      .map((ln, idx) => ({
        ...ln,
        line_seq: idx + 1,
        ...(ln.utterance_kind === 'HOST_TRANSITION'
          ? { display_text: '先看原帖提炼的关键架构背景与压测指标。' }
          : { emotion: 'EMPHATIC', pause_before_ms: 400 })
      }));

    const validEvolveRes = await sendJson(
      bffProc.baseUrl,
      '/v2/ops/orchestrator/director/evolve-prompt',
      {
        method: 'POST',
        body: {
          region_code: 'CN-Region',
          current_system_prompt: '初始编导提示词正文',
          original_lines: scriptLines,
          revised_lines: validRevised,
          human_score: 3,
          critique_notes: '开场串场词需更凝练，优先播报实测指标'
        }
      }
    );
    assertCondition(
      validEvolveRes.status === 200 &&
        Boolean(validEvolveRes.json?.candidate_system_prompt) &&
        Array.isArray(validEvolveRes.json?.detected_deltas) &&
        validEvolveRes.json.detected_deltas.length >= 1,
      `Valid evolve-prompt failed: ${validEvolveRes.text}`
    );

    const createPromptRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/prompts', {
      method: 'POST',
      body: {
        target: 'director',
        action: 'create',
        version_id: 'v_director_evolved_02',
        label: 'v2.0 对比进化版',
        system_prompt_body: validEvolveRes.json.candidate_system_prompt,
        source: 'evolved',
        activate: true
      }
    });
    assertCondition(
      createPromptRes.status === 200 &&
        createPromptRes.json?.director?.active_version_id === 'v_director_evolved_02',
      'Prompt version create/activate failed'
    );

    const rollbackPromptRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/prompts', {
      method: 'POST',
      body: {
        target: 'director',
        action: 'rollback'
      }
    });
    assertCondition(
      rollbackPromptRes.status === 200 &&
        rollbackPromptRes.json?.director?.active_version_id === 'v_director_seed_01',
      `Prompt rollback failed: ${rollbackPromptRes.text}`
    );

    const reactivatePromptRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/prompts', {
      method: 'POST',
      body: {
        target: 'director',
        action: 'activate',
        version_id: 'v_director_evolved_02'
      }
    });
    assertCondition(
      reactivatePromptRes.status === 200 &&
        reactivatePromptRes.json?.director?.active_version_id === 'v_director_evolved_02',
      'Prompt re-activate failed'
    );

    const saveBenchPhase2 = await sendJson(
      bffProc.baseUrl,
      '/v2/ops/orchestrator/prompts/benchmarks',
      {
        method: 'POST',
        body: {
          case_id: 'bench_multibatch_01',
          title: '250条超长帖标杆回归样本',
          post_id: 'post_multibatch_250',
          units: batch1Items.slice(0, 5),
          reference_script: validRevised,
          human_score: 5,
          notes: '跨进程重启持久化校验样本'
        }
      }
    );
    assertCondition(saveBenchPhase2.status === 200, `Save benchmark failed: ${saveBenchPhase2.text}`);

    // Kill & restart orchestrator + bff to prove prompt versions, active_version_id, benchmarks & batch_sessions persist!
    await bffProc.stop();
    await orchProc.stop();
    orchProc = await spawnOrchestratorProcess({ dataDir: orchDataDir, legacySecretsPath });
    bffProc = await spawnBffProcess({ dataDir: bffDataDir, orchestratorUrl: orchProc.baseUrl });

    const persistedPromptsRes = await sendJson(bffProc.baseUrl, '/v2/ops/orchestrator/prompts');
    assertCondition(
      persistedPromptsRes.status === 200 &&
        persistedPromptsRes.json?.director?.active_version_id === 'v_director_evolved_02' &&
        persistedPromptsRes.json?.director?.versions?.some((v) => v.version_id === 'v_director_evolved_02') &&
        persistedPromptsRes.json?.benchmark_cases?.some((b) => b.case_id === 'bench_multibatch_01'),
      `Prompts store / benchmark persistence across restart failed: ${persistedPromptsRes.text}`
    );
    const persistedSessRes = await sendJson(
      bffProc.baseUrl,
      `/v2/ops/orchestrator/director/sessions/${sessionId}`
    );
    assertCondition(
      persistedSessRes.status === 200 && persistedSessRes.json?.session?.total_units >= 250,
      'Director multi-batch session failed to persist across Orchestrator restart'
    );

    // =========================================================================
    // PHASE 3: M-BFF-02 & M-BFF-03 (Disk PUBLIC Cache, 10-Way Singleflight,
    //          0xFFFFFFFF WAV Normalization, Restart Hit, PRIVATE 403, Handover & Concurrency)
    // =========================================================================

    // Cross-region linked LLM key for TTS MUST return 403 REGION_ISOLATION_MISMATCH
    const crossRegionTtsRes = await sendJson(bffProc.baseUrl, '/v2/ops/vendors/tts', {
      method: 'POST',
      body: {
        preset_vendor_key: 'gemini_tts',
        vendor_category: 'LLM_TTS',
        display_name: 'Illegal Cross-Region TTS',
        region: 'Global-Region',
        protocol: 'gemini_tts',
        base_url: mockUpstream.baseUrl,
        model_id: 'gemini-3.8-flash-lite-tts',
        linked_llm_vendor_id: 'llm_mock_cn',
        billing: { currency: 'USD', billing_mode: 'PER_1M_TOKENS', price_rate: 0.8 },
        voice_map: { HOST_PRIMARY: 'Kore' }
      }
    });
    assertCondition(
      crossRegionTtsRes.status === 403 && crossRegionTtsRes.json?.error_code === 'REGION_ISOLATION_MISMATCH',
      `Cross-region TTS linked_llm_vendor_id expected 403 REGION_ISOLATION_MISMATCH, got ${crossRegionTtsRes.status}`
    );

    // Register `NEURAL_TTS` (CNY) in CN-Region & `LLM_TTS` (USD + same-region linked_llm_vendor_id) in Global-Region
    const saveNeuralCnTts = await sendJson(bffProc.baseUrl, '/v2/ops/vendors/tts', {
      method: 'POST',
      body: {
        id: 'tts_neural_cn_01',
        preset_vendor_key: 'custom',
        vendor_category: 'NEURAL_TTS',
        display_name: 'Mock Neural TTS CN',
        region: 'CN-Region',
        protocol: 'openai_speech',
        base_url: mockUpstream.baseUrl,
        api_key: 'sk-tts-cn-neural-8888',
        model_id: 'neural-cn-v1',
        enabled: true,
        priority: 1,
        billing: { currency: 'CNY', billing_mode: 'PER_10K_CHARS', price_rate: 4.5 },
        voice_map: {
          HOST_PRIMARY: 'alloy',
          OP_DEDICATED: 'echo',
          NETIZEN_SLOT_0: 'fable',
          NETIZEN_SLOT_1: 'onyx'
        }
      }
    });
    assertCondition(saveNeuralCnTts.status === 200, `Save NEURAL_TTS failed: ${saveNeuralCnTts.text}`);

    const saveLlmGlobalTts = await sendJson(bffProc.baseUrl, '/v2/ops/vendors/tts', {
      method: 'POST',
      body: {
        id: 'tts_llm_global_01',
        preset_vendor_key: 'gemini_tts',
        vendor_category: 'LLM_TTS',
        display_name: 'Mock Gemini 3.8 Native TTS',
        region: 'Global-Region',
        protocol: 'gemini_tts',
        base_url: mockUpstream.baseUrl,
        model_id: 'gemini-3.8-flash-lite-tts',
        enabled: true,
        priority: 1,
        linked_llm_vendor_id: 'llm_mock_global',
        billing: { currency: 'USD', billing_mode: 'PER_1M_TOKENS', price_rate: 0.8 },
        voice_map: {
          HOST_PRIMARY: 'Kore',
          OP_DEDICATED: 'Puck',
          NETIZEN_SLOT_0: 'Charon',
          NETIZEN_SLOT_1: 'Aoede'
        }
      }
    });
    assertCondition(
      saveLlmGlobalTts.status === 200 && saveLlmGlobalTts.json?.vendor?.has_api_key === true,
      `Save LLM_TTS with same-region linked_llm_vendor_id failed: ${saveLlmGlobalTts.text}`
    );
    assertFileMode0600(path.join(bffDataDir, 'tts_vendors.json'), 'tts_vendors.json');

    // Clear public cache & reset upstream TTS counter before 10-way Singleflight burst test
    await sendJson(bffProc.baseUrl, '/v2/ops/cache/public', { method: 'DELETE' });
    mockUpstream.resetTtsCounters();

    const allUsersRes = await sendJson(bffProc.baseUrl, '/v2/ops/users');
    const globalUsers = allUsersRes.json.users.filter(
      (u) => u.home_region === 'Global-Region' && u.email !== 'user_c_lowquota@pcr.test'
    );
    assertCondition(globalUsers.length >= 4, 'Expected >=4 Global-Region users for Singleflight burst');

    const sharedPublicLines = [
      {
        line_seq: 1,
        utterance_id: 'utt_sf_01',
        chapter_id: 'ch_sf_01',
        chapter_title: '开场导语',
        utterance_kind: 'HOST_TRANSITION',
        unit_id: '',
        author_id: 'host_primary',
        is_op: false,
        voice_slot: 'HOST_PRIMARY',
        emotion: 'NEUTRAL',
        pause_before_ms: 250,
        display_text: '欢迎收听生产同构公开域音频缓存并发防击穿压测节目。',
        source_clean_text: '',
        text_sha256: '',
        editable_text: true
      },
      {
        line_seq: 2,
        utterance_id: 'utt_sf_02',
        chapter_id: 'ch_sf_01',
        chapter_title: '主帖观点',
        utterance_kind: 'SAME_LANG_VERBATIM',
        unit_id: 'u_sf_post',
        author_id: 'op_sf',
        is_op: true,
        voice_slot: 'OP_DEDICATED',
        emotion: 'EMPHATIC',
        pause_before_ms: 500,
        display_text: '公开白名单域名的相同朗读切片在多用户瞬时并发请求下只允许触发一次上游合成。',
        source_clean_text: '公开白名单域名的相同朗读切片在多用户瞬时并发请求下只允许触发一次上游合成。',
        text_sha256: computeUnitSha256(
          'u_sf_post',
          'op_sf',
          '公开白名单域名的相同朗读切片在多用户瞬时并发请求下只允许触发一次上游合成。'
        ),
        editable_text: false
      },
      {
        line_seq: 3,
        utterance_id: 'utt_sf_03',
        chapter_id: 'ch_sf_02',
        chapter_title: '社区共识',
        utterance_kind: 'SAME_LANG_VERBATIM',
        unit_id: 'u_sf_cmt1',
        author_id: 'eng_sf_1',
        is_op: false,
        voice_slot: 'NETIZEN_SLOT_0',
        emotion: 'NEUTRAL',
        pause_before_ms: 350,
        display_text: '等待合并锁返回的其余并发请求必须直接获得缓存命中标识且新增合成费用为零。',
        source_clean_text: '等待合并锁返回的其余并发请求必须直接获得缓存命中标识且新增合成费用为零。',
        text_sha256: computeUnitSha256(
          'u_sf_cmt1',
          'eng_sf_1',
          '等待合并锁返回的其余并发请求必须直接获得缓存命中标识且新增合成费用为零。'
        ),
        editable_text: false
      }
    ];

    const buildSignedSynthCall = async (userRecord, payloadObj, regionOverride) => {
      const rawBodyText = JSON.stringify(payloadObj);
      const signedHeaders = await webCryptoSigner.buildSignedBffHeaders({
        method: 'POST',
        pathWithQuery: '/v2/ops/tts/synthesize-script',
        regionCode: regionOverride || userRecord.home_region,
        rawBodyText,
        accessToken: userRecord.session.access_token,
        hmacSigningKey: userRecord.session.hmac_signing_key
      });
      return sendJson(bffProc.baseUrl, '/v2/ops/tts/synthesize-script', {
        method: 'POST',
        headers: signedHeaders,
        body: rawBodyText
      });
    };

    const publicScriptPayload = {
      post_id: 'pub_singleflight_post_01',
      source_domain: 'www.reddit.com',
      client_cache_domain: 'PUBLIC',
      target_lang: 'zh-CN',
      tts_mode: 'vendor',
      vendor_id: 'tts_llm_global_01',
      lines: sharedPublicLines
    };

    // Fire 10 simultaneous concurrent signed requests across multiple users for the same 3-line PUBLIC script!
    const concurrentCount = 10;
    const burstPromises = Array.from({ length: concurrentCount }, (_, i) => {
      const chosenUser = globalUsers[i % globalUsers.length];
      return buildSignedSynthCall(chosenUser, publicScriptPayload);
    });
    const burstResponses = await Promise.all(burstPromises);

    for (const r of burstResponses) {
      assertCondition(r.status === 200, `Concurrent PUBLIC synthesis expected 200, got ${r.status}: ${r.text}`);
      assertCondition(r.json?.effective_cache_domain === 'PUBLIC', 'Expected effective_cache_domain=PUBLIC');
    }

    // Assert Singleflight: 3 unique utterances -> upstream HTTP TTS server hit EXACTLY 3 times total (1 per unique utterance, NOT 30)!
    assertCondition(
      mockUpstream.state.ttsCalls.length === 3,
      `[SINGLEFLIGHT_BROKEN] Expected exactly 3 upstream TTS calls (1 per unique line across 10 concurrent users), got ${mockUpstream.state.ttsCalls.length}`
    );
    for (const [sigKey, hitCnt] of mockUpstream.state.ttsHitsBySignature.entries()) {
      assertCondition(
        hitCnt === 1,
        `[SINGLEFLIGHT_BROKEN] Utterance "${sigKey}" hit upstream ${hitCnt} times instead of 1`
      );
    }

    const allBurstSlices = burstResponses.flatMap((r) => r.json.slices);
    const missSlices = allBurstSlices.filter((s) => s.cache_hit === false);
    const hitSlices = allBurstSlices.filter((s) => s.cache_hit === true);
    assertCondition(
      missSlices.length === 3 && hitSlices.length === (concurrentCount - 1) * 3,
      `Expected 3 leader misses and ${(concurrentCount - 1) * 3} coalesced hits, got misses=${missSlices.length}, hits=${hitSlices.length}`
    );
    for (const waiterSlice of hitSlices) {
      assertCondition(
        waiterSlice.cost_cny === 0 && waiterSlice.saved_cost_cny > 0,
        `Coalesced waiter slice must have cost_cny===0 and saved_cost_cny>0: ${JSON.stringify(waiterSlice)}`
      );
    }

    // Verify `0xFFFFFFFF` streaming WAV header normalization & `/v2/streams/audio/public/:cacheKey` binary serving
    const samplePublicSlice = allBurstSlices[0];
    assertCondition(
      samplePublicSlice.duration_ms >= 1400 && samplePublicSlice.duration_ms <= 1600,
      `WAV duration_ms overflow or mismatch (expected ~1500ms, NOT 89478485): got ${samplePublicSlice.duration_ms}`
    );
    const pubAudioFetch = await fetch(`${bffProc.baseUrl}${samplePublicSlice.audio_url}`);
    assertCondition(
      pubAudioFetch.status === 200 && pubAudioFetch.headers.get('content-type') === 'audio/wav',
      `Public audio stream expected 200 audio/wav, got ${pubAudioFetch.status} ${pubAudioFetch.headers.get('content-type')}`
    );
    const pubWavBuf = Buffer.from(await pubAudioFetch.arrayBuffer());
    assertCondition(
      sha256Hex(pubWavBuf) === samplePublicSlice.audio_sha256 &&
        pubAudioFetch.headers.get('x-audio-sha256') === samplePublicSlice.audio_sha256,
      'Public audio stream SHA-256 mismatch'
    );
    const riffLenHeader = pubWavBuf.readUInt32LE(4);
    const dataLenHeader = pubWavBuf.readUInt32LE(40);
    assertCondition(
      riffLenHeader === pubWavBuf.byteLength - 8 && dataLenHeader === pubWavBuf.byteLength - 44,
      `Streaming WAV 0xFFFFFFFF header was NOT normalized: riff=${riffLenHeader}, data=${dataLenHeader}, total=${pubWavBuf.byteLength}`
    );

    // KILL & RESTART `bff` process -> synthesize same PUBLIC script -> assert `cache_hit: true` & `0` upstream TTS hits!
    await bffProc.stop();
    bffProc = await spawnBffProcess({ dataDir: bffDataDir, orchestratorUrl: orchProc.baseUrl });
    mockUpstream.resetTtsCounters();

    const refreshedUsersRes = await sendJson(bffProc.baseUrl, '/v2/ops/users');
    const byEmail = new Map(refreshedUsersRes.json.users.map((u) => [u.email, u]));
    const userA2 = byEmail.get('user_a_global@pcr.test');
    const userB2 = byEmail.get('user_b_global@pcr.test');
    const userC2 = byEmail.get('user_c_lowquota@pcr.test');
    const userD2 = byEmail.get('user_d_erase@pcr.test');
    const userE2Cn = byEmail.get('user_e_cn@pcr.test');

    const postRestartPubRes = await buildSignedSynthCall(userA2, publicScriptPayload);
    assertCondition(
      postRestartPubRes.status === 200 &&
        mockUpstream.state.ttsCalls.length === 0 &&
        postRestartPubRes.json.slices.every((s) => s.cache_hit === true && s.cost_cny === 0) &&
        postRestartPubRes.json.billing_summary.synthesized_cost_cny === 0 &&
        postRestartPubRes.json.billing_summary.cache_saved_cost_cny > 0,
      `Post-restart PUBLIC disk cache hit failed: upstreamHits=${mockUpstream.state.ttsCalls.length}, body=${postRestartPubRes.text}`
    );

    // Synthesize `PRIVATE` domain script as User A -> User A gets 200, User B gets `403 PRIVATE_CACHE_FORBIDDEN`, PUBLIC index unchanged
    const pubStatsBeforePriv = (await sendJson(bffProc.baseUrl, '/v2/ops/cache/public')).json.public_cache_stats;
    const privateScriptRes = await buildSignedSynthCall(userA2, {
      post_id: 'priv_post_isolation_01',
      source_domain: 'internal.private.corp',
      client_cache_domain: 'PRIVATE',
      target_lang: 'zh-CN',
      tts_mode: 'vendor',
      vendor_id: 'tts_llm_global_01',
      lines: [
        {
          line_seq: 1,
          utterance_id: 'utt_priv_secret_01',
          chapter_id: 'ch_priv',
          chapter_title: '私有内测纪要',
          utterance_kind: 'HOST_TRANSITION',
          unit_id: '',
          author_id: 'host_primary',
          is_op: false,
          voice_slot: 'HOST_PRIMARY',
          emotion: 'NEUTRAL',
          pause_before_ms: 200,
          display_text: '这是仅供账户本人访问的内存加密私有音频切片。',
          source_clean_text: '',
          text_sha256: '',
          editable_text: true
        }
      ]
    });
    assertCondition(
      privateScriptRes.status === 200 && privateScriptRes.json?.effective_cache_domain === 'PRIVATE',
      `PRIVATE synthesis failed: ${privateScriptRes.text}`
    );
    const pubStatsAfterPriv = (await sendJson(bffProc.baseUrl, '/v2/ops/cache/public')).json.public_cache_stats;
    assertCondition(
      pubStatsAfterPriv.entry_count === pubStatsBeforePriv.entry_count,
      `[REDLINE] PRIVATE synthesis polluted PUBLIC disk cache index (${pubStatsBeforePriv.entry_count} -> ${pubStatsAfterPriv.entry_count})`
    );

    const privAudioUrl = privateScriptRes.json.slices[0].audio_url;
    const ownerPrivFetch = await fetch(`${bffProc.baseUrl}${privAudioUrl}`, {
      headers: {
        Authorization: `Bearer ${userA2.session.access_token}`,
        'X-Region-Code': userA2.home_region,
        'X-Trace-ID': 'trc_owner_priv_ok_01'
      }
    });
    assertCondition(ownerPrivFetch.status === 200, `Owner User A PRIVATE fetch expected 200, got ${ownerPrivFetch.status}`);

    const intruderPrivFetch = await sendJson(bffProc.baseUrl, privAudioUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${userB2.session.access_token}`,
        'X-Region-Code': userB2.home_region,
        'X-Trace-ID': 'trc_intruder_priv_403'
      }
    });
    assertCondition(
      intruderPrivFetch.status === 403 && intruderPrivFetch.json?.error_code === 'PRIVATE_CACHE_FORBIDDEN',
      `User B cross-account PRIVATE slice access expected 403 PRIVATE_CACHE_FORBIDDEN, got ${intruderPrivFetch.status}: ${intruderPrivFetch.text}`
    );

    // Low quota on User C -> mid-script `handover` emitted & `remaining_quota_ms === 0` (never < 0), next request returns `402`
    await sendJson(bffProc.baseUrl, `/v2/ops/users/${userC2.account_id}`, {
      method: 'PATCH',
      body: { set_remaining_quota_ms: 2000, reset_daily_calls: true }
    });
    const handoverSynthRes = await buildSignedSynthCall(userC2, publicScriptPayload);
    assertCondition(
      handoverSynthRes.status === 200 &&
        handoverSynthRes.json?.slices?.length === 2 &&
        handoverSynthRes.json?.handover !== null &&
        handoverSynthRes.json?.handover?.completed_utterance_seq === 2 &&
        handoverSynthRes.json?.handover?.remaining_quota_ms === 0 &&
        handoverSynthRes.json?.handover?.handover_units?.length === 1 &&
        handoverSynthRes.json?.billing_summary?.remaining_quota_ms === 0,
      `Mid-script quota handover assertion failed: ${handoverSynthRes.text}`
    );

    const exhausted402Res = await buildSignedSynthCall(userC2, publicScriptPayload);
    assertCondition(
      exhausted402Res.status === 402 && exhausted402Res.json?.error_code === 'QUOTA_EXHAUSTED',
      `Exhausted quota follow-up request expected 402 QUOTA_EXHAUSTED, got ${exhausted402Res.status}: ${exhausted402Res.text}`
    );

    // Cross-region token vs X-Region-Code header mismatch MUST return 403 `REGION_TOKEN_MISMATCH`
    const crossRegionGatewayRes = await buildSignedSynthCall(userA2, publicScriptPayload, 'CN-Region');
    assertCondition(
      crossRegionGatewayRes.status === 403 &&
        crossRegionGatewayRes.json?.error_code === 'REGION_TOKEN_MISMATCH',
      `Cross-region gateway token expected 403 REGION_TOKEN_MISMATCH, got ${crossRegionGatewayRes.status}`
    );

    // Multi-user concurrent mixed tasks across 5 users (CN + Global, PUBLIC + PRIVATE + SSE orchestrate + Clean/Script)
    const benchUser = byEmail.get('test_bench@gmail.com');
    const mixedFiveTasks = [
      buildSignedSynthCall(benchUser, publicScriptPayload),
      buildSignedSynthCall(userA2, {
        ...publicScriptPayload,
        post_id: 'priv_mixed_a',
        source_domain: 'internal.corp',
        client_cache_domain: 'PRIVATE'
      }),
      buildSignedSynthCall(userB2, publicScriptPayload),
      buildSignedSynthCall(userD2, {
        ...publicScriptPayload,
        post_id: 'priv_erase_target_d',
        source_domain: 'internal.erase.corp',
        client_cache_domain: 'PRIVATE'
      }),
      buildSignedSynthCall(userE2Cn, {
        post_id: 'pub_cn_mixed_e',
        source_domain: 'v2ex.com',
        client_cache_domain: 'PUBLIC',
        target_lang: 'zh-CN',
        tts_mode: 'vendor',
        vendor_id: 'tts_neural_cn_01',
        lines: sharedPublicLines
      })
    ];
    const mixedOutcomes = await Promise.all(mixedFiveTasks);
    for (const out of mixedOutcomes) {
      assertCondition(
        out.status === 200 && out.json?.billing_summary?.remaining_quota_ms >= 0,
        `5-user concurrent mixed task failed (${out.status}): ${out.text}`
      );
    }

    // Verify `/v2/ops/routing/simulate` cross-currency & cache-savings math
    const simRes = await sendJson(bffProc.baseUrl, '/v2/ops/routing/simulate', {
      method: 'POST',
      body: {
        region_code: 'Global-Region',
        subscription_tier: 'PRO',
        char_count: 1800,
        slice_count: 12,
        expected_cache_hit_rate_pct: 60
      }
    });
    assertCondition(
      simRes.status === 200 &&
        simRes.json?.primary_vendor_id === 'tts_llm_global_01' &&
        Array.isArray(simRes.json?.candidates) &&
        simRes.json.candidates.some((c) => c.vendor_id === 'tts_llm_global_01' && c.eligible === true),
      `Routing simulation failed: ${simRes.text}`
    );

    // Verify signed `DELETE /v2/account/erasure` on User D shreds ledger & private slices
    const userDPrivSliceUrl = mixedOutcomes[3].json.slices[0].audio_url;
    const preEraseFetch = await fetch(`${bffProc.baseUrl}${userDPrivSliceUrl}`, {
      headers: {
        Authorization: `Bearer ${userD2.session.access_token}`,
        'X-Region-Code': userD2.home_region,
        'X-Trace-ID': 'trc_pre_erase_200'
      }
    });
    assertCondition(preEraseFetch.status === 200, 'User D private slice should be accessible prior to erasure');

    const eraseHeaders = await webCryptoSigner.buildSignedBffHeaders({
      method: 'DELETE',
      pathWithQuery: '/v2/account/erasure',
      regionCode: userD2.home_region,
      rawBodyText: '',
      accessToken: userD2.session.access_token,
      hmacSigningKey: userD2.session.hmac_signing_key
    });
    const eraseRes = await sendJson(bffProc.baseUrl, '/v2/account/erasure', {
      method: 'DELETE',
      headers: eraseHeaders
    });
    assertCondition(
      eraseRes.status === 200 && eraseRes.json?.user_erased === true,
      `DELETE /v2/account/erasure failed: ${eraseRes.text}`
    );

    const postEraseSliceFetch = await sendJson(bffProc.baseUrl, userDPrivSliceUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${userD2.session.access_token}`,
        'X-Region-Code': userD2.home_region,
        'X-Trace-ID': 'trc_post_erase_404'
      }
    });
    assertCondition(
      postEraseSliceFetch.status === 404 && postEraseSliceFetch.json?.error_code === 'PRIVATE_SLICE_GONE',
      `Erased User D private slice expected 404 PRIVATE_SLICE_GONE, got ${postEraseSliceFetch.status}`
    );

    const postEraseLogin = await sendJson(bffProc.baseUrl, '/v2/auth/login', {
      method: 'POST',
      body: { email: 'user_d_erase@pcr.test', password: 'test123456' }
    });
    assertCondition(postEraseLogin.status === 401, 'Erased user must not be able to log in again');

    // =========================================================================
    // PHASE 4: M-WEB-01..04 Live Wire-Contract Cross-Audit Using Real Frontend `api-client.ts`
    // =========================================================================
    const activeBffOrigin = bffProc.baseUrl;
    globalThis.fetch = (input, init) => {
      if (typeof input === 'string' && input.startsWith('/')) {
        return originalFetch(`${activeBffOrigin}${input}`, init);
      }
      return originalFetch(input, init);
    };

    const webHealth = await webApiClient.probeServicesHealth();
    assertCondition(webHealth.bffOk === true && webHealth.orchestratorOk === true, 'web probeServicesHealth mismatch');

    const webLoggedAccount = await webApiClient.apiLoginAccount('test_bench@gmail.com', 'test123456');
    assertCondition(
      webLoggedAccount.accountId === 'usr_test_bench' && Boolean(webLoggedAccount.session?.accessToken),
      'web apiLoginAccount normalization mismatch'
    );

    const webRegAccount = await webApiClient.apiRegisterAccount({
      email: 'web_wire_audit@pcr.test',
      username: 'Web Wire Auditor',
      password: 'test123456',
      home_region: 'Global-Region',
      subscription_tier: 'PRO'
    });
    assertCondition(webRegAccount.email === 'web_wire_audit@pcr.test', 'web apiRegisterAccount mismatch');

    const webPatchedAccount = await webApiClient.apiUpdateUser(webRegAccount.accountId, {
      set_remaining_quota_ms: 500000,
      ios_prefs: webRegAccount.iosPrefs,
      mounted_task: webRegAccount.mountedTask
    });
    assertCondition(webPatchedAccount.remainingQuotaMs === 500000, 'web apiUpdateUser mismatch');

    const webUsersList = await webApiClient.apiListUsers();
    assertCondition(webUsersList.some((u) => u.accountId === webRegAccount.accountId), 'web apiListUsers mismatch');

    const [webLlmCat, webLlmList, webTtsCat, webTtsList] = await Promise.all([
      webApiClient.apiFetchLlmCatalog(),
      webApiClient.apiListLlmVendors(),
      webApiClient.apiFetchTtsCatalog(),
      webApiClient.apiListTtsVendors()
    ]);
    assertCondition(webLlmCat.length >= 6 && webLlmList.length === 3, 'web LLM catalog/list mismatch');
    assertCondition(webTtsCat.presets.length >= 6 && webTtsList.vendors.length === 2, 'web TTS catalog/list mismatch');

    const webAudition = await webApiClient.apiAuditionTtsVoice({
      vendor_id: 'tts_llm_global_01',
      mode: 'vendor',
      voice_id: 'Kore',
      text: '前后端实时试听协议对齐测试。',
      cache_domain: 'PUBLIC'
    });
    assertCondition(webAudition.ok === true && webAudition.duration_ms > 0, 'web apiAuditionTtsVoice mismatch');

    const samplePack0 = webSamplePacks.BENCHMARK_SAMPLE_PACKS[0];
    const webCleanOut = await webApiClient.apiRunCleaningTest({
      raw_items: samplePack0.rawBatches[0],
      tau_lineage: 0.85
    });
    assertCondition(webCleanOut.cleaned_units.length === samplePack0.rawBatches[0].length, 'web apiRunCleaningTest mismatch');

    const webDirSess = await webApiClient.apiCreateDirectorSession({
      post_id: samplePack0.postId,
      source_domain: samplePack0.sourceDomain,
      detected_source_lang: samplePack0.detectedSourceLang,
      initial_units: samplePack0.rawBatches[0],
      tau_lineage: 0.85
    });
    const webGenScript = await webApiClient.apiGenerateReadingScript(webDirSess.session_id, {
      region_code: 'Global-Region',
      target_lang: 'zh-CN',
      passthrough_langs: ['zh-CN', 'en-US'],
      per_post_override: 'AUTO',
      director_prefs: webPatchedAccount.iosPrefs.director_prefs
    });
    assertCondition(webGenScript.lines.length >= 2, 'web apiGenerateReadingScript mismatch');

    const webPrompts = await webApiClient.apiFetchPromptsStore();
    assertCondition(Boolean(webPrompts.director.active_version_id), 'web apiFetchPromptsStore mismatch');

    const webBenchSaved = await webApiClient.apiSavePromptBenchmark({
      title: 'Wire Audit Benchmark',
      post_id: samplePack0.postId,
      units: webCleanOut.cleaned_units,
      reference_script: webGenScript.lines,
      human_score: 5,
      notes: 'Verified via real frontend api-client.ts'
    });
    assertCondition(webBenchSaved.benchmark_cases.length >= 1, 'web apiSavePromptBenchmark mismatch');

    const webSynthOut = await webApiClient.apiSynthesizeScript(webPatchedAccount, {
      post_id: samplePack0.postId,
      source_domain: 'www.reddit.com',
      client_cache_domain: 'PUBLIC',
      target_lang: 'zh-CN',
      tts_mode: 'auto_route',
      lines: webGenScript.lines
    });
    assertCondition(
      webSynthOut.data.slices.length === webGenScript.lines.length,
      'web apiSynthesizeScript mismatch'
    );

    // Live signed `/v2/streams/orchestrate` SSE roundtrip through real `api-client.ts` + `sample-packs.ts`
    const localBuiltUnits = await webSamplePacks.buildCanonicalUnitsLocally(samplePack0.rawBatches[0], 0.85);
    const webSseSummary = await webApiClient.apiExecuteSignedOrchestrateSse({
      account: webPatchedAccount,
      postId: samplePack0.postId,
      sourceDomain: 'www.reddit.com',
      clientCacheDomain: 'PUBLIC',
      languagePrefs: webPatchedAccount.iosPrefs.language_prefs,
      directorPrefs: webPatchedAccount.iosPrefs.director_prefs,
      videoChapter: webPatchedAccount.iosPrefs.video_chapter,
      units: localBuiltUnits
    });
    assertCondition(
      webSseSummary.httpStatus === 200 && webSseSummary.utteranceCount >= 2,
      `web apiExecuteSignedOrchestrateSse failed: ${JSON.stringify(webSseSummary)}`
    );

    const webRouteCfg = await webApiClient.apiFetchRoutingConfig();
    const webUpdatedCfg = await webApiClient.apiUpdateRoutingConfig({
      ...webRouteCfg,
      usd_to_cny_rate: 7.25
    });
    assertCondition(webUpdatedCfg.usd_to_cny_rate === 7.25, 'web apiUpdateRoutingConfig mismatch');

    const webRouteSim = await webApiClient.apiSimulateRouting({
      region_code: 'Global-Region',
      subscription_tier: 'PRO',
      char_count: 1500,
      slice_count: 10,
      expected_cache_hit_rate_pct: 50
    });
    assertCondition(webRouteSim.candidates.length >= 1, 'web apiSimulateRouting mismatch');

    // Execute all 5 frontend MountedWorkflowKind paths concurrently via real `concurrency-runner.ts`!
    const allFiveWorkflows = [
      'TTS_SYNTHESIZE_PUBLIC',
      'TTS_SYNTHESIZE_PRIVATE',
      'SSE_ORCHESTRATE_SAME_LANG',
      'SSE_ORCHESTRATE_CROSS_LANG',
      'CLEAN_AND_SCRIPT_GEN'
    ];
    const activeWebUsers = (await webApiClient.apiListUsers()).filter(
      (u) => !u.erased && u.remainingQuotaMs > 50000
    );
    assertCondition(activeWebUsers.length >= 5, `Expected >=5 active users for web concurrency runner, got ${activeWebUsers.length}`);
    const mountedUsersForRunner = activeWebUsers.slice(0, 5).map((u, idx) => ({
      ...u,
      mountedTask: {
        workflow_kind: allFiveWorkflows[idx],
        sample_pack_id: idx === 3 ? 'pack_en_sqlite_wal' : 'pack_zh_espresso',
        target_cache_domain: idx === 1 ? 'PRIVATE' : 'PUBLIC'
      }
    }));
    const runnerOutcomes = [];
    const runnerAbort = new AbortController();
    const runnerSummary = await webConcurrencyRunner.executeMultiUserConcurrencyRun({
      selectedUsers: mountedUsersForRunner,
      roundsPerUser: 1,
      mode: 'BURST',
      rampIntervalMs: 50,
      maxBudgetCny: 50.0,
      abortController: runnerAbort,
      onOutcome: (outcome) => {
        runnerOutcomes.push(outcome);
      }
    });
    assertCondition(
      runnerSummary.circuitTripped === false &&
        runnerOutcomes.length === 5 &&
        runnerOutcomes.every((o) => o.httpStatus === 200 && o.errorCode === null),
      `web concurrency-runner 5-workflow burst failed: ${JSON.stringify(runnerOutcomes)}`
    );

    const webErased = await webApiClient.apiEraseAccount(webPatchedAccount);
    assertCondition(webErased.user_erased === true, 'web apiEraseAccount mismatch');

    return {
      status: 'PASSED',
      metrics: {
        migrated_legacy_vendors: 1,
        multi_batch_merged_units: append3Res.json.total_units,
        singleflight_concurrent_requests: concurrentCount,
        singleflight_unique_utterances: 3,
        singleflight_upstream_tts_hits: 3,
        post_restart_upstream_tts_hits: 0,
        private_intruder_http_status: intruderPrivFetch.status,
        verbatim_tamper_http_status: tamperedEvolveRes.status,
        handover_remaining_quota_ms: handoverSynthRes.json.billing_summary.remaining_quota_ms,
        web_sse_utterances_streamed: webSseSummary.utteranceCount
      }
    };
  } finally {
    globalThis.fetch = originalFetch;
    if (bffProc) await bffProc.stop();
    if (orchProc) await orchProc.stop();
    await mockUpstream.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  verifyWorkbenchV3Mainline()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack || err.message : String(err));
      process.exit(1);
    });
}
