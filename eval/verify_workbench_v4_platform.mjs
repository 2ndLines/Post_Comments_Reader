#!/usr/bin/env node
/**
 * Mainline Cross-Process Black-Box Acceptance Suite for R&D Test Management Platform (Workbench v4.0).
 *
 * Covers Master TODO items:
 *   - M-BFF-04 (`backend-bff` persistent `runs.json` 0600 store, honest Dashboard aggregator,
 *     live cross-process Security Redlines suite, and full-stack Baseline regression suite)
 *   - M-WEB-05, M-WEB-06, M-WEB-07 (`tools/workbench/web` v4 API client, `report-recorder.ts`
 *     round-trip, legacy `?tab=` normalization, grouped 6-nav IA, SVG Dashboard charts,
 *     RD/FinOps dual-perspective report center + Diff + MD/JSON export, 3-step Quality Lab,
 *     3-tab Concurrency/Redlines/Routing, Master-Detail Accounts, and 4-segment Infra)
 *   - M-INT-02 (end-to-end cross-process persistence, kill/restart recovery, zero sandbox residue)
 *
 * Port & Isolation Discipline:
 *   - Strictly binds ephemeral ports (`127.0.0.1:0` / dynamically probed free ports); NEVER touches 8787, 8788, 5179.
 *   - Uses isolated `fs.mkdtempSync` directories for `PCR_ORCHESTRATOR_DATA_DIR` and `PCR_BFF_DATA_DIR`.
 *   - Terminates all spawned OS child processes, restores `globalThis.fetch`, and deletes temp dirs in `finally`.
 */
import { spawn } from 'node:child_process';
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
    throw new Error(`[V4_PLATFORM_VERIFY_FAIL] ${message}`);
  }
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

function buildDeterministicPcmWavBytes(targetDurationMs = 1000, sampleRateHz = 16000) {
  const sampleCount = Math.round((targetDurationMs / 1000) * sampleRateHz);
  const dataBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRateHz, 24);
  buf.writeUInt32LE(sampleRateHz * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < sampleCount; i += 1) {
    const sampleVal = Math.round(Math.sin((2 * Math.PI * 260 * i) / sampleRateHz) * 5500);
    buf.writeInt16LE(sampleVal, 44 + i * 2);
  }
  return buf;
}

function extractUnitIdsFromCorpus(promptText) {
  const ids = [];
  const bracketRe = /\[unit_id=([^\s\]]+)/g;
  let match = bracketRe.exec(promptText);
  while (match !== null) {
    if (match[1] && !ids.includes(match[1])) {
      ids.push(match[1]);
    }
    match = bracketRe.exec(promptText);
  }
  const jsonRe = /"unit_id"\s*:\s*"([^"]+)"/g;
  match = jsonRe.exec(promptText);
  while (match !== null) {
    if (match[1] && !ids.includes(match[1])) {
      ids.push(match[1]);
    }
    match = jsonRe.exec(promptText);
  }
  return ids;
}

async function startLocalMockUpstream() {
  const state = {
    llmHits: 0,
    ttsHits: 0
  };

  const readReqBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const rawBody = await readReqBody(req);
    let parsedBody = {};
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      parsedBody = {};
    }

    if (req.method === 'POST' && urlPath.endsWith('/chat/completions')) {
      state.llmHits += 1;
      const messages = Array.isArray(parsedBody.messages) ? parsedBody.messages : [];
      const sysText = String(messages[0]?.content || '');
      const usrText = String(messages[1]?.content || '');

      let replyContent = 'OK_V4_MOCK_LLM';
      if (sysText.includes('selections') && usrText.includes('unit_id')) {
        const ids = extractUnitIdsFromCorpus(usrText);
        const picked = ids.slice(0, 5).map((uid, idx) => ({
          unit_id: uid,
          emotion: idx % 2 === 0 ? 'EMPHATIC' : 'NEUTRAL',
          chapter_title: idx === 0 ? '核心主帖导读' : '社区实测要点',
          host_transition_before: idx === 1 ? '下面听听高赞工程评论的实操经验。' : null
        }));
        replyContent = JSON.stringify({ selections: picked });
      } else if (/Translate/i.test(usrText)) {
        const srcLines = usrText.split('\n').slice(1).join(' ').trim();
        replyContent = `精准中文译制（保留全部否定词与技术参数）：${srcLines}`;
      } else if (sysText.includes('"equivalent"')) {
        replyContent = JSON.stringify({ equivalent: true });
      } else if (sysText.includes('"compliant"')) {
        replyContent = JSON.stringify({ compliant: true });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl_v4_mock',
          choices: [{ index: 0, message: { role: 'assistant', content: replyContent } }],
          usage: {
            prompt_tokens: 96,
            prompt_tokens_details: { cached_tokens: 16 },
            completion_tokens: 28
          }
        })
      );
      return;
    }

    if (req.method === 'POST' && urlPath.endsWith('/audio/speech')) {
      state.ttsHits += 1;
      await delayMs(20);
      const wavBuf = buildDeterministicPcmWavBytes(1000, 16000);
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
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      })
  };
}

async function waitForHttpHealth(rawFetch, url, label, stderrGetter, timeoutMs = 18_000) {
  const deadlineMs = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadlineMs) {
    try {
      const resp = await rawFetch(url);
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

async function spawnOrchestratorProcess({ rawFetch, dataDir, legacySecretsPath }) {
  const port = await allocateEphemeralPort();
  assertCondition(
    port !== 8787 && port !== 8788 && port !== 5179 && port > 0,
    `Allocated orchestrator port collided with standard port: ${port}`
  );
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
  await waitForHttpHealth(rawFetch, `${baseUrl}/healthz`, 'orchestrator.server', () => stderrLog);
  return {
    port,
    baseUrl,
    child,
    stop: () => terminateChildProcess(child)
  };
}

async function spawnBffProcess({ rawFetch, dataDir, orchestratorUrl }) {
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

  assertCondition(
    boundPort !== 8787 && boundPort !== 8788 && boundPort !== 5179 && boundPort > 0,
    `BFF bound standard port unexpectedly: ${boundPort}`
  );
  const baseUrl = `http://127.0.0.1:${boundPort}`;
  await waitForHttpHealth(rawFetch, `${baseUrl}/healthz`, 'backend-bff', () => stderrLog);
  return {
    port: boundPort,
    baseUrl,
    child,
    stop: () => terminateChildProcess(child)
  };
}

async function sendRawJson(rawFetch, baseUrl, reqPath, { method = 'GET', headers = {}, body } = {}) {
  const reqHeaders = { Accept: 'application/json', ...headers };
  let rawBody;
  if (body !== undefined) {
    rawBody = typeof body === 'string' ? body : JSON.stringify(body);
    if (!reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
  }
  const resp = await rawFetch(`${baseUrl}${reqPath}`, {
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

function walkTsFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

function verifyStaticPlatformIaAndContracts(webClientStorage) {
  // 1. Default nav `"dashboard"` & legacy `?tab=` mapping in `client-storage.ts` & `workbench-context.tsx`
  const defaultDraft = webClientStorage.createDefaultWorkspaceDraft();
  assertCondition(
    defaultDraft.activeNav === 'dashboard',
    `Expected default activeNav === 'dashboard', got ${defaultDraft.activeNav}`
  );
  assertCondition(
    webClientStorage.normalizeLegacyOrCurrentNav('director').activeNav === 'quality' &&
      webClientStorage.normalizeLegacyOrCurrentNav('tts').activeNav === 'quality' &&
      webClientStorage.normalizeLegacyOrCurrentNav('tts').qualityStep === 'tts' &&
      webClientStorage.normalizeLegacyOrCurrentNav('routing').activeNav === 'concurrency',
    'client-storage.ts legacy nav normalization mismatch'
  );

  const contextSrc = fs.readFileSync(path.join(WEB_SRC_DIR, 'context/workbench-context.tsx'), 'utf8');
  assertCondition(
    contextSrc.includes('raw === "director"') &&
      contextSrc.includes('raw === "tts"') &&
      contextSrc.includes('raw === "routing"'),
    'workbench-context.tsx must normalize legacy ?tab=director/tts/routing query parameters'
  );

  // 2. Grouped 3-section / 6-key AppShell + single sticky toolbar with `同步账本` + no duplicate `ExecutionAccountBar` in subpages
  const appShellSrc = fs.readFileSync(path.join(WEB_SRC_DIR, 'components/shell/app-shell.tsx'), 'utf8');
  const appRouterSrc = fs.readFileSync(path.join(WEB_SRC_DIR, 'App.tsx'), 'utf8');
  for (const requiredSection of ['概览与决策', '核心测试执行', '测试资源管理', '研发测试管理平台', '同步账本']) {
    assertCondition(
      appShellSrc.includes(requiredSection),
      `app-shell.tsx missing required grouped shell element: ${requiredSection}`
    );
  }
  for (const navKey of ['dashboard', 'reports', 'quality', 'concurrency', 'accounts', 'infra']) {
    assertCondition(
      appShellSrc.includes(`key: "${navKey}"`) && appRouterSrc.includes(`activeNav === "${navKey}"`),
      `Missing nav key "${navKey}" in app-shell.tsx or App.tsx`
    );
  }

  for (const file of walkTsFiles(path.join(WEB_SRC_DIR, 'components'))) {
    const rel = path.relative(WEB_SRC_DIR, file).replace(/\\/g, '/');
    if (rel === 'shared/execution-account-bar.tsx') {
      continue;
    }
    const src = fs.readFileSync(file, 'utf8');
    assertCondition(
      !src.includes('<ExecutionAccountBar'),
      `Subpage component ${rel} still renders duplicate <ExecutionAccountBar>`
    );
  }

  // 3. Real SVG charts & honest empty state in `dashboard/`
  const dashChartsSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/dashboard/dashboard-charts.tsx'),
    'utf8'
  );
  const dashViewSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/dashboard/dashboard-view.tsx'),
    'utf8'
  );
  assertCondition(
    dashChartsSrc.includes('<svg') &&
      dashChartsSrc.includes('<polyline') &&
      dashChartsSrc.includes('300 ms') &&
      dashChartsSrc.includes('1500 ms') &&
      dashChartsSrc.includes('textAnchor="start"') &&
      dashChartsSrc.includes('textAnchor="end"') &&
      dashChartsSrc.includes('LatencyPercentileTrendChart') &&
      dashChartsSrc.includes('CostVsSavingsBarChart') &&
      dashChartsSrc.includes('DimensionGateHealthChart') &&
      dashChartsSrc.includes('VendorPerformanceComparisonTable'),
    'dashboard-charts.tsx missing required SVG chart components or 300ms/1500ms SLO lines'
  );
  assertCondition(
    dashViewSrc.includes('!analytics.has_real_runs') &&
      dashViewSrc.includes('立即运行全栈基线回归套件'),
    'dashboard-view.tsx missing honest `!analytics.has_real_runs` empty state or baseline CTA'
  );

  // 4. Dual Engineering/FinOps report tabs + 25% gross-margin calculator + Diff + Markdown/JSON export in `reports/`
  const reportsViewSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/reports/test-reports-view.tsx'),
    'utf8'
  );
  const finopsSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/reports/finops-budget-panel.tsx'),
    'utf8'
  );
  const diffSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/reports/report-diff-panel.tsx'),
    'utf8'
  );
  assertCondition(
    reportsViewSrc.includes('lg:grid-cols-[340px_minmax(0,1fr)]') &&
      reportsViewSrc.includes('min-w-0') &&
      reportsViewSrc.includes('研发验收报告') &&
      reportsViewSrc.includes('经营预算报告') &&
      reportsViewSrc.includes('跨次对比') &&
      !reportsViewSrc.includes('跨次对比 (Diff)') &&
      reportsViewSrc.includes('导出 Markdown') &&
      reportsViewSrc.includes('导出 JSON') &&
      reportsViewSrc.includes('new Blob(') &&
      reportsViewSrc.includes('window.setTimeout(') &&
      reportsViewSrc.includes('URL.revokeObjectURL(url)'),
    'test-reports-view.tsx missing overflow-safe Master-Detail split, dual RD/FinOps/Diff tabs, or deferred Blob MD/JSON export'
  );
  assertCondition(
    finopsSrc.includes('"FREE"') &&
      finopsSrc.includes('"PLUS"') &&
      finopsSrc.includes('"PRO"') &&
      finopsSrc.includes('25%'),
    'finops-budget-panel.tsx missing FREE/PLUS/PRO tier projections or 25% gross-margin guard'
  );
  assertCondition(
    diffSrc.includes('基准批次') &&
      diffSrc.includes('对比批次') &&
      diffSrc.includes('Δ P95') &&
      !diffSrc.includes('Run A') &&
      !diffSrc.includes('Run B'),
    'report-diff-panel.tsx missing side-by-side 基准批次 / 对比批次 diff comparison'
  );

  // 5. 3-step `quality-lab-view.tsx` + collapsible secondary panels + auto-report recorder
  const qualityLabSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/quality/quality-lab-view.tsx'),
    'utf8'
  );
  const ttsStudioSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/tts/tts-studio-view.tsx'),
    'utf8'
  );
  assertCondition(
    qualityLabSrc.includes('1. 样本与清洗译制') &&
      qualityLabSrc.includes('2. 脚本编导与进化') &&
      qualityLabSrc.includes('3. 语音合成与声学波形') &&
      qualityLabSrc.includes('<Collapsible'),
    'quality-lab-view.tsx missing 3-step segmented workflow or Collapsible secondary drawers'
  );
  assertCondition(
    ttsStudioSrc.includes('recordQualitySynthesisReport') && ttsStudioSrc.includes('<Collapsible'),
    'tts-studio-view.tsx missing auto-report recording or Collapsible secondary panels'
  );

  // 6. 3-tab `concurrency-redlines-view.tsx` + auto-recording in concurrency & routing panels
  const concRedlinesSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/testing/concurrency-redlines-view.tsx'),
    'utf8'
  );
  const concPanelSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/routing/multi-user-concurrency-panel.tsx'),
    'utf8'
  );
  const routingSimSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/routing/routing-simulator-panel.tsx'),
    'utf8'
  );
  assertCondition(
    concRedlinesSrc.includes('多用户并发压测') &&
      concRedlinesSrc.includes('安全与合规红线套件') &&
      concRedlinesSrc.includes('路由策略与降本仿真') &&
      concRedlinesSrc.includes('apiRunSecurityRedlinesSuite'),
    'concurrency-redlines-view.tsx missing 3-tab segmented switch or live redlines runner'
  );
  assertCondition(
    concPanelSrc.includes('recordConcurrencyLoadReport') &&
      routingSimSrc.includes('recordCostSimulationReport'),
    'Concurrency or Routing panel missing automatic report recording'
  );

  // 7. Master-Detail + Dialog `accounts/` & 4-segment `infra-config-view.tsx`
  const accountsViewSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/accounts/accounts-ios-view.tsx'),
    'utf8'
  );
  const accountRegSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/accounts/account-register-panel.tsx'),
    'utf8'
  );
  const iosPrefsSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/accounts/ios-prefs-editor.tsx'),
    'utf8'
  );
  const infraViewSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/infra/infra-config-view.tsx'),
    'utf8'
  );

  assertCondition(
    accountsViewSrc.includes('lg:grid-cols-[380px_minmax(0,1fr)]') &&
      accountRegSrc.includes('<Dialog ') &&
      accountRegSrc.includes('+ 注册新账号') &&
      accountRegSrc.includes('test123456') &&
      accountRegSrc.includes('批量造号') &&
      accountRegSrc.includes('登录核验'),
    'accounts/ missing Master-Detail layout or modal Dialog triggers for register/batch/login'
  );
  assertCondition(
    iosPrefsSrc.includes('配额与档位') &&
      iosPrefsSrc.includes('语言与导播偏好') &&
      iosPrefsSrc.includes('视频与断点游标') &&
      iosPrefsSrc.includes('合规擦除'),
    'ios-prefs-editor.tsx missing 4-segment user inspector tabs'
  );
  assertCondition(
    infraViewSrc.includes('大模型') &&
      infraViewSrc.includes('神经语音合成') &&
      infraViewSrc.includes('大模型原生语音') &&
      infraViewSrc.includes('本机语音与缓存池') &&
      !infraViewSrc.includes('大模型 LLM') &&
      !infraViewSrc.includes('神经语音 NEURAL_TTS') &&
      !infraViewSrc.includes('原生语音 LLM_TTS') &&
      !infraViewSrc.includes('本机底座与缓存池'),
    'infra-config-view.tsx missing 4-segment resource category switch'
  );

  // 8. Static PM/QA readability guard across `tools/workbench/web/src/components/**/*.tsx`
  const cleaningTabSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/director/cleaning-tab.tsx'),
    'utf8'
  );
  const scriptLineEditorSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, 'components/director/script-line-editor.tsx'),
    'utf8'
  );
  assertCondition(
    cleaningTabSrc.includes('formatUnitHumanLabel(') &&
      cleaningTabSrc.includes('UNIT_KIND_LABELS[') &&
      scriptLineEditorSrc.includes('formatUtteranceKindLabel(') &&
      scriptLineEditorSrc.includes('formatUnitHumanLabel(') &&
      scriptLineEditorSrc.includes('原文只读保护'),
    'cleaning-tab.tsx or script-line-editor.tsx missing human-readable PM/QA label formatters'
  );

  const forbiddenDevDocSubstrings = [
    'POST /v2/',
    'DELETE /v2/',
    'runs.json',
    'tts_vendors.json',
    'llm_vendors.json',
    'prompts_store.json',
    '0600 脱敏落盘',
    '>tau_lineage<',
    '(tau_lineage)',
    '(t_hedge_ms)',
    '(observed)'
  ];
  const forbiddenJsxRawIdPatterns = [
    { token: '{unit.unit_id}', re: /(?<!key=)(?<!\$)\{unit\.unit_id\}/ },
    { token: '{row.unit_id}', re: /(?<!key=)(?<!\$)\{row\.unit_id\}/ }
  ];

  const componentTsxFiles = walkTsFiles(path.join(WEB_SRC_DIR, 'components')).filter((f) =>
    f.endsWith('.tsx')
  );
  assertCondition(
    componentTsxFiles.length >= 26,
    `Expected >=26 component .tsx files, got ${componentTsxFiles.length}`
  );
  for (const tsxFile of componentTsxFiles) {
    const rel = path.relative(REPO_ROOT, tsxFile).replace(/\\/g, '/');
    const lines = fs.readFileSync(tsxFile, 'utf8').split('\n');
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const badSub of forbiddenDevDocSubstrings) {
        assertCondition(
          !line.includes(badSub),
          `[PM_QA_UX_GUARD] Developer-doc anti-pattern '${badSub}' leaked in ${rel}:${idx + 1}`
        );
      }
      for (const { token, re } of forbiddenJsxRawIdPatterns) {
        assertCondition(
          !re.test(line),
          `[PM_QA_UX_GUARD] Raw unit ID '${token}' rendered in ${rel}:${idx + 1}`
        );
      }
    }
  }
  return componentTsxFiles.length;
}

export async function verifyWorkbenchV4Platform() {
  registerWebAliasHooks();

  const webApiClient = await import(pathToFileURL(path.join(WEB_SRC_DIR, 'lib/api-client.ts')).href);
  const webReportRecorder = await import(
    pathToFileURL(path.join(WEB_SRC_DIR, 'lib/report-recorder.ts')).href
  );
  const webClientStorage = await import(
    pathToFileURL(path.join(WEB_SRC_DIR, 'lib/client-storage.ts')).href
  );
  const webSamplePacks = await import(
    pathToFileURL(path.join(WEB_SRC_DIR, 'lib/sample-packs.ts')).href
  );
  const webConcurrencyRunner = await import(
    pathToFileURL(path.join(WEB_SRC_DIR, 'lib/concurrency-runner.ts')).href
  );

  // Step 6 (Static Platform IA & Legacy Route Normalization Verification)
  const scannedComponentTsxCount = verifyStaticPlatformIaAndContracts(webClientStorage);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-v4-platform-'));
  const orchDataDir = path.join(tempRoot, 'orch-data');
  const bffDataDir = path.join(tempRoot, 'bff-data');
  const emptyLegacySecretsPath = path.join(tempRoot, 'empty-legacy-secrets.json');
  fs.writeFileSync(emptyLegacySecretsPath, JSON.stringify({ llmVendors: [] }), { mode: 0o600 });

  const originalFetch = globalThis.fetch;
  const mockUpstream = await startLocalMockUpstream();
  let orchProc = null;
  let bffProc = null;
  let activeBffOrigin = '';

  globalThis.fetch = (input, init) => {
    if (typeof input === 'string' && input.startsWith('/')) {
      return originalFetch(`${activeBffOrigin}${input}`, init);
    }
    return originalFetch(input, init);
  };

  try {
    orchProc = await spawnOrchestratorProcess({
      rawFetch: originalFetch,
      dataDir: orchDataDir,
      legacySecretsPath: emptyLegacySecretsPath
    });
    bffProc = await spawnBffProcess({
      rawFetch: originalFetch,
      dataDir: bffDataDir,
      orchestratorUrl: orchProc.baseUrl
    });
    activeBffOrigin = bffProc.baseUrl;

    // =========================================================================
    // 1) Empty Dashboard Honesty on Fresh Boot
    // =========================================================================
    const health = await webApiClient.probeServicesHealth();
    assertCondition(
      health.bffOk === true && health.orchestratorOk === true,
      `Expected both BFF & Orchestrator healthy, got ${JSON.stringify(health)}`
    );

    const rawFreshDash = await sendRawJson(originalFetch, bffProc.baseUrl, '/v2/ops/reports/dashboard');
    assertCondition(
      rawFreshDash.status === 200 &&
        rawFreshDash.json?.has_real_runs === false &&
        rawFreshDash.json?.kpis?.total_runs === 0 &&
        rawFreshDash.json?.kpis?.latest_redline_status === null,
      `Raw empty dashboard wire contract mismatch: ${rawFreshDash.text}`
    );

    const emptyDash = await webApiClient.apiFetchDashboardAnalytics();
    assertCondition(emptyDash.has_real_runs === false, 'Empty dashboard must report has_real_runs === false');
    assertCondition(
      emptyDash.kpis.total_runs === 0 &&
        emptyDash.kpis.pass_runs === 0 &&
        emptyDash.kpis.warn_runs === 0 &&
        emptyDash.kpis.fail_runs === 0 &&
        emptyDash.kpis.gate_pass_rate_pct === 0 &&
        emptyDash.kpis.latest_redline_status === 'UNVERIFIED' &&
        emptyDash.kpis.registered_users_count === 1,
      `Empty dashboard KPIs mismatch: ${JSON.stringify(emptyDash.kpis)}`
    );
    assertCondition(
      Array.isArray(emptyDash.latency_trend_series) &&
        emptyDash.latency_trend_series.length === 0 &&
        Array.isArray(emptyDash.cost_breakdown_series) &&
        emptyDash.cost_breakdown_series.length === 0 &&
        Array.isArray(emptyDash.dimension_health_series) &&
        emptyDash.dimension_health_series.length === 0 &&
        Array.isArray(emptyDash.vendor_comparison_rows) &&
        emptyDash.vendor_comparison_rows.length === 0,
      'Empty dashboard chart series must all be strictly empty arrays []'
    );
    const initialRuns = await webApiClient.apiListReportRuns();
    assertCondition(initialRuns.length === 0, `Expected 0 initial runs, got ${initialRuns.length}`);

    // Provision local mock Global-Region LLM & TTS vendors so live suites and recorders exercise full routing
    await webApiClient.apiSaveLlmVendor({
      id: 'llm_v4_mock_global',
      preset_vendor_key: 'custom',
      display_name: 'Mock OpenAI Global V4',
      region: 'Global-Region',
      protocol: 'openai_compatible',
      base_url: mockUpstream.baseUrl,
      api_key: 'sk-v4-mock-llm-key-7788',
      model_id: 'gpt-4o-mini-mock',
      enabled: true,
      priority: 1,
      roles: ['selector', 'translator', 'verifier', 'moderator'],
      timeout_ms: 15000,
      billing: {
        currency: 'CNY',
        billing_mode: 'PER_1M_TOKENS',
        input_price_per_1m_tokens: 1.0,
        cached_input_price_per_1m_tokens: 0.25,
        output_price_per_1m_tokens: 2.0,
        price_per_call: 0
      },
      inference_params: {
        temperature: 0.2,
        top_p: 0.9,
        max_tokens: 2048,
        thinking_mode: 'disabled',
        thinking_budget_tokens: 0,
        seed: 42
      }
    });

    await webApiClient.apiSaveTtsVendor({
      id: 'tts_v4_mock_global',
      preset_vendor_key: 'custom',
      vendor_category: 'NEURAL_TTS',
      display_name: 'Mock Neural Speech V4',
      region: 'Global-Region',
      protocol: 'openai_speech',
      base_url: mockUpstream.baseUrl,
      api_key: 'sk-v4-mock-tts-key-9900',
      model_id: 'tts-1-mock',
      enabled: true,
      priority: 1,
      timeout_ms: 15000,
      billing: {
        currency: 'CNY',
        billing_mode: 'PER_10K_CHARS',
        price_rate: 1.2
      },
      linked_llm_vendor_id: null,
      voice_map: {
        HOST_PRIMARY: 'alloy',
        OP_DEDICATED: 'echo',
        NETIZEN_SLOT_0: 'fable',
        NETIZEN_SLOT_1: 'onyx'
      }
    });

    // =========================================================================
    // 2) Live Cross-Process Security Redlines Suite & Zero Sandbox Residue
    // =========================================================================
    const usersBeforeRedlines = await webApiClient.apiListUsers();
    assertCondition(
      usersBeforeRedlines.length === 1 && usersBeforeRedlines[0].accountId === 'usr_test_bench',
      `Expected only pre-seeded usr_test_bench before redlines, got ${JSON.stringify(usersBeforeRedlines)}`
    );

    const redlinesRun = await webApiClient.apiRunSecurityRedlinesSuite();
    assertCondition(
      redlinesRun.run_kind === 'SECURITY_REDLINES' && redlinesRun.gate_status === 'PASS',
      `Security redlines suite failed: ${JSON.stringify(redlinesRun)}`
    );

    const expectedCheckIds = [
      'private_cache_cross_account_403',
      'region_token_isolation_403',
      'same_lang_verbatim_tamper_422',
      'low_quota_handover_guard',
      'gdpr_account_erasure_zero_residue'
    ];
    assertCondition(
      redlinesRun.gate_checks.length === expectedCheckIds.length,
      `Expected 5 security redline gate_checks, got ${redlinesRun.gate_checks.length}`
    );
    const checkMap = new Map(redlinesRun.gate_checks.map((c) => [c.check_id, c]));
    for (const checkId of expectedCheckIds) {
      const item = checkMap.get(checkId);
      assertCondition(
        Boolean(item) && item.status === 'PASS' && item.dimension === 'SECURITY_REDLINES',
        `Redline check '${checkId}' did not PASS: ${JSON.stringify(item)}`
      );
    }
    const verbatimCheck = checkMap.get('same_lang_verbatim_tamper_422');
    assertCondition(
      verbatimCheck.observed.includes('422') &&
        verbatimCheck.observed.includes('Orchestrator + BFF'),
      `same_lang_verbatim_tamper_422 must hit live Orchestrator 422, got observed="${verbatimCheck.observed}"`
    );

    const usersAfterRedlines = await webApiClient.apiListUsers();
    assertCondition(
      usersAfterRedlines.length === 1 &&
        usersAfterRedlines[0].accountId === 'usr_test_bench' &&
        !usersAfterRedlines.some((u) => u.email.includes('sandbox')),
      `Sandbox temporary user leaked into user list after redlines: ${JSON.stringify(usersAfterRedlines)}`
    );
    const rawUsersDiskText = fs.readFileSync(path.join(bffDataDir, 'users.json'), 'utf8');
    const rawLedgerDiskText = fs.readFileSync(path.join(bffDataDir, 'quota_ledger.json'), 'utf8');
    assertCondition(
      !rawUsersDiskText.includes('sandbox_') && !rawLedgerDiskText.includes('sandbox_'),
      'Temporary sandbox user or quota entry leaked onto disk JSON files'
    );

    // =========================================================================
    // 3) Live Full-Stack Baseline Suite
    // =========================================================================
    const baselineRes = await webApiClient.apiRunBaselineSuite();
    assertCondition(
      baselineRes.primary_run.run_kind === 'BASELINE_SUITE' &&
        baselineRes.primary_run.gate_status === 'PASS',
      `Baseline primary_run did not PASS: ${JSON.stringify(baselineRes.primary_run)}`
    );
    assertCondition(
      baselineRes.suite_runs.length >= 3 &&
        baselineRes.suite_runs.every((r) => r.gate_status === 'PASS'),
      `Baseline suite_runs expected >=3 PASS runs, got ${JSON.stringify(baselineRes.suite_runs)}`
    );
    assertCondition(
      baselineRes.primary_run.metrics.cache_hit_rate_pct > 0 &&
        baselineRes.primary_run.metrics.singleflight_saved_requests > 0,
      `Baseline metrics expected positive cache hit & singleflight savings, got ${JSON.stringify(baselineRes.primary_run.metrics)}`
    );

    const usersAfterBaseline = await webApiClient.apiListUsers();
    assertCondition(
      usersAfterBaseline.length === 1 && usersAfterBaseline[0].accountId === 'usr_test_bench',
      'Baseline suite left sandbox user residue'
    );

    // =========================================================================
    // 4) Frontend `report-recorder.ts` Round-Trip & Secret/Prose Strip Guard
    // =========================================================================
    const benchAccount = await webApiClient.apiLoginAccount('test_bench@gmail.com', 'test123456');
    const samplePack0 = webSamplePacks.BENCHMARK_SAMPLE_PACKS[0];

    // 4a. Real Quality Pipeline execution -> `recordQualitySynthesisReport`
    const dirSession = await webApiClient.apiCreateDirectorSession({
      post_id: samplePack0.postId,
      source_domain: samplePack0.sourceDomain,
      detected_source_lang: samplePack0.detectedSourceLang,
      initial_units: samplePack0.rawBatches[0],
      tau_lineage: 0.85
    });
    const generatedScript = await webApiClient.apiGenerateReadingScript(dirSession.session_id, {
      region_code: 'Global-Region',
      target_lang: 'zh-CN',
      passthrough_langs: ['zh-CN', 'en-US'],
      per_post_override: 'AUTO',
      director_prefs: benchAccount.iosPrefs.director_prefs
    });
    const synthOut = await webApiClient.apiSynthesizeScript(benchAccount, {
      post_id: samplePack0.postId,
      source_domain: 'www.reddit.com',
      client_cache_domain: 'PUBLIC',
      target_lang: 'zh-CN',
      tts_mode: 'auto_route',
      lines: generatedScript.lines
    });
    const recordedQuality = await webReportRecorder.recordQualitySynthesisReport({
      account: benchAccount,
      postId: samplePack0.postId,
      script: generatedScript,
      synthResult: synthOut.data,
      totalRequestLatencyMs: synthOut.latencyMs,
      scriptHumanScore: 4.8,
      acousticEval: {
        loudnessScore: 5,
        prosodyScore: 5,
        pauseScore: 4.5,
        voiceSeparationScore: 5,
        notes: 'v4 recorder roundtrip'
      }
    });
    assertCondition(
      Boolean(recordedQuality) &&
        recordedQuality.run_kind === 'QUALITY_PIPELINE' &&
        recordedQuality.gate_status === 'PASS',
      `recordQualitySynthesisReport failed: ${JSON.stringify(recordedQuality)}`
    );

    // 4b. Real Multi-User Concurrency execution -> `recordConcurrencyLoadReport`
    const concOutcomes = [];
    const concSummary = await webConcurrencyRunner.executeMultiUserConcurrencyRun({
      selectedUsers: [
        {
          ...benchAccount,
          mountedTask: {
            workflow_kind: 'TTS_SYNTHESIZE_PUBLIC',
            sample_pack_id: 'pack_zh_espresso',
            target_cache_domain: 'PUBLIC'
          }
        }
      ],
      roundsPerUser: 2,
      mode: 'BURST',
      rampIntervalMs: 30,
      maxBudgetCny: 10.0,
      abortController: new AbortController(),
      onOutcome: (o) => concOutcomes.push(o)
    });
    const recordedConcurrency = await webReportRecorder.recordConcurrencyLoadReport({
      actorAccount: benchAccount,
      mode: 'BURST',
      outcomes: concOutcomes,
      elapsedMs: concSummary.elapsedMs,
      circuitTripped: concSummary.circuitTripped,
      maxBudgetCny: 10.0
    });
    assertCondition(
      Boolean(recordedConcurrency) &&
        recordedConcurrency.run_kind === 'CONCURRENCY_LOAD' &&
        recordedConcurrency.metrics.total_requests === 2 &&
        recordedConcurrency.gate_status === 'PASS',
      `recordConcurrencyLoadReport failed: ${JSON.stringify(recordedConcurrency)}`
    );

    // 4c. Real Routing Cost Simulation -> `recordCostSimulationReport`
    const simResult = await webApiClient.apiSimulateRouting({
      region_code: 'Global-Region',
      subscription_tier: 'PRO',
      char_count: 1500,
      slice_count: 10,
      expected_cache_hit_rate_pct: 55
    });
    const recordedCostSim = await webReportRecorder.recordCostSimulationReport({
      actorAccount: benchAccount,
      charCount: 1500,
      sliceCount: 10,
      simulation: simResult
    });
    assertCondition(
      Boolean(recordedCostSim) &&
        recordedCostSim.run_kind === 'COST_SIMULATION' &&
        recordedCostSim.gate_status === 'PASS',
      `recordCostSimulationReport failed: ${JSON.stringify(recordedCostSim)}`
    );

    // 4d. Raw `POST /v2/ops/reports/runs` whitelist prose-stripping & plaintext secret HTTP 400 rejection
    const proseInjectionRes = await sendRawJson(originalFetch, bffProc.baseUrl, '/v2/ops/reports/runs', {
      method: 'POST',
      body: {
        run_kind: 'QUALITY_PIPELINE',
        title: '白名单未知原文剥离核验',
        gate_status: 'PASS',
        raw_text: 'PROSE_LEAK_RAW_TEXT_SHOULD_NEVER_PERSIST',
        clean_text: 'PROSE_LEAK_CLEAN_TEXT_SHOULD_NEVER_PERSIST',
        display_text: 'PROSE_LEAK_DISPLAY_TEXT_SHOULD_NEVER_PERSIST',
        vendor_summary: {
          llm_vendor_id: 'llm_v4_mock_global',
          tts_vendor_id: 'tts_v4_mock_global',
          prompt_version_id: 'v_seed_01',
          raw_text: 'NESTED_PROSE_LEAK_01'
        },
        metrics: {
          total_requests: 3,
          p95_latency_ms: 95,
          display_text: 'NESTED_PROSE_LEAK_02'
        }
      }
    });
    assertCondition(
      proseInjectionRes.status === 201 &&
        Boolean(proseInjectionRes.json?.run?.run_id) &&
        proseInjectionRes.json.run.raw_text === undefined &&
        proseInjectionRes.json.run.clean_text === undefined &&
        proseInjectionRes.json.run.display_text === undefined &&
        !proseInjectionRes.text.includes('PROSE_LEAK_') &&
        !proseInjectionRes.text.includes('NESTED_PROSE_LEAK_'),
      `POST /v2/ops/reports/runs failed to strip unknown prose keys: ${proseInjectionRes.text}`
    );

    const skSecretRejectRes = await sendRawJson(originalFetch, bffProc.baseUrl, '/v2/ops/reports/runs', {
      method: 'POST',
      body: {
        run_kind: 'QUALITY_PIPELINE',
        title: 'Leaked sk-live-secret-999 in title',
        gate_status: 'PASS'
      }
    });
    assertCondition(
      skSecretRejectRes.status === 400 &&
        skSecretRejectRes.json?.error_code === 'INVALID_REPORT_RUN_PAYLOAD',
      `Expected 400 INVALID_REPORT_RUN_PAYLOAD for sk-live-secret-999, got ${skSecretRejectRes.status}: ${skSecretRejectRes.text}`
    );

    const passwordRejectRes = await sendRawJson(originalFetch, bffProc.baseUrl, '/v2/ops/reports/runs', {
      method: 'POST',
      body: {
        run_kind: 'SECURITY_REDLINES',
        title: 'Password leak check',
        summary_note: 'Contains default password test123456 in note',
        gate_status: 'PASS'
      }
    });
    assertCondition(
      passwordRejectRes.status === 400 &&
        passwordRejectRes.json?.error_code === 'INVALID_REPORT_RUN_PAYLOAD',
      `Expected 400 INVALID_REPORT_RUN_PAYLOAD for test123456, got ${passwordRejectRes.status}: ${passwordRejectRes.text}`
    );

    // =========================================================================
    // 5) Disk `0600` Mode, Zero Leak Scan & Process Kill/Restart Persistence
    // =========================================================================
    const runsFilePath = path.join(bffDataDir, 'test-reports', 'runs.json');
    assertFileMode0600(runsFilePath, 'test-reports/runs.json');
    const runsDiskRawText = fs.readFileSync(runsFilePath, 'utf8');
    for (const forbiddenSubstring of [
      'sk-live-secret-999',
      'sk-v4-mock',
      'test123456',
      'PROSE_LEAK_',
      'NESTED_PROSE_LEAK_',
      '"raw_text"',
      '"clean_text"',
      '"display_text"',
      '"access_token"',
      '"hmac_signing_key"'
    ]) {
      assertCondition(
        !runsDiskRawText.includes(forbiddenSubstring),
        `[REDLINE] Forbidden secret/prose marker ${forbiddenSubstring} leaked into runs.json`
      );
    }

    const preRestartRuns = await webApiClient.apiListReportRuns();
    assertCondition(
      preRestartRuns.length >= 9,
      `Expected >=9 persisted runs prior to BFF restart, got ${preRestartRuns.length}`
    );
    const filteredQualityRuns = await webApiClient.apiListReportRuns({
      kind: 'QUALITY_PIPELINE',
      limit: 2
    });
    assertCondition(
      filteredQualityRuns.length === 2 &&
        filteredQualityRuns.every((r) => r.run_kind === 'QUALITY_PIPELINE'),
      'GET /v2/ops/reports/runs?kind=QUALITY_PIPELINE&limit=2 filtering mismatch'
    );

    // Kill BFF OS child process and respawn a brand new BFF OS process on the same `bffDataDir`
    await bffProc.stop();
    bffProc = await spawnBffProcess({
      rawFetch: originalFetch,
      dataDir: bffDataDir,
      orchestratorUrl: orchProc.baseUrl
    });
    activeBffOrigin = bffProc.baseUrl;

    const postRestartRuns = await webApiClient.apiListReportRuns();
    assertCondition(
      postRestartRuns.length === preRestartRuns.length &&
        postRestartRuns[0].run_id === preRestartRuns[0].run_id,
      `Post-restart run list mismatch (${postRestartRuns.length} vs ${preRestartRuns.length})`
    );

    const populatedDash = await webApiClient.apiFetchDashboardAnalytics();
    assertCondition(
      populatedDash.has_real_runs === true &&
        populatedDash.kpis.total_runs === postRestartRuns.length &&
        populatedDash.kpis.latest_redline_status === 'PASS' &&
        populatedDash.latency_trend_series.length === postRestartRuns.length &&
        populatedDash.cost_breakdown_series.length === postRestartRuns.length &&
        populatedDash.dimension_health_series.length === 5 &&
        populatedDash.vendor_comparison_rows.length >= 2,
      `Post-restart populated dashboard analytics mismatch: ${JSON.stringify(populatedDash)}`
    );

    // Verify chronological ordering of trend series (`created_at_ms` ascending)
    for (let i = 1; i < populatedDash.latency_trend_series.length; i += 1) {
      assertCondition(
        populatedDash.latency_trend_series[i].created_at_ms >=
          populatedDash.latency_trend_series[i - 1].created_at_ms,
        'latency_trend_series must be sorted chronologically ascending'
      );
    }

    // Verify single-run delete (`apiDeleteReportRun`) + 404 on repeat delete + clear (`apiClearReportRuns`)
    const targetDeleteId = postRestartRuns[0].run_id;
    await webApiClient.apiDeleteReportRun(targetDeleteId);
    const afterSingleDelete = await webApiClient.apiListReportRuns();
    assertCondition(
      afterSingleDelete.length === postRestartRuns.length - 1 &&
        !afterSingleDelete.some((r) => r.run_id === targetDeleteId),
      'apiDeleteReportRun did not remove target run'
    );

    const repeatDeleteRes = await sendRawJson(
      originalFetch,
      bffProc.baseUrl,
      `/v2/ops/reports/runs/${encodeURIComponent(targetDeleteId)}`,
      { method: 'DELETE' }
    );
    assertCondition(
      repeatDeleteRes.status === 404 && repeatDeleteRes.json?.error_code === 'REPORT_RUN_NOT_FOUND',
      `Deleting non-existent runId expected 404 REPORT_RUN_NOT_FOUND, got ${repeatDeleteRes.status}`
    );

    const clearRes = await webApiClient.apiClearReportRuns();
    assertCondition(
      clearRes.cleared_count === afterSingleDelete.length,
      `apiClearReportRuns expected cleared_count=${afterSingleDelete.length}, got ${clearRes.cleared_count}`
    );

    const dashAfterClear = await webApiClient.apiFetchDashboardAnalytics();
    assertCondition(
      dashAfterClear.has_real_runs === false &&
        dashAfterClear.kpis.total_runs === 0 &&
        dashAfterClear.latency_trend_series.length === 0 &&
        dashAfterClear.cost_breakdown_series.length === 0 &&
        dashAfterClear.dimension_health_series.length === 0 &&
        dashAfterClear.vendor_comparison_rows.length === 0,
      'Dashboard after apiClearReportRuns must return to honest empty state'
    );

    // Verify 400 error guards on invalid filter kind & invalid suite options, plus 200-run retention cap
    const badKindQueryRes = await sendRawJson(
      originalFetch,
      bffProc.baseUrl,
      '/v2/ops/reports/runs?kind=UNKNOWN_KIND'
    );
    assertCondition(
      badKindQueryRes.status === 400,
      `Expected 400 for invalid report kind filter, got ${badKindQueryRes.status}`
    );

    const badSuiteOptsRes = await sendRawJson(
      originalFetch,
      bffProc.baseUrl,
      '/v2/ops/testing/redlines-run',
      {
        method: 'POST',
        body: { region_code: 'Mars-Region' }
      }
    );
    assertCondition(
      badSuiteOptsRes.status === 400 &&
        badSuiteOptsRes.json?.error_code === 'INVALID_TESTING_OPTIONS',
      `Expected 400 INVALID_TESTING_OPTIONS for invalid region_code, got ${badSuiteOptsRes.status}`
    );

    const baseEpochMs = 1_760_000_000_000;
    for (let idx = 1; idx <= 205; idx += 1) {
      const capRes = await sendRawJson(originalFetch, bffProc.baseUrl, '/v2/ops/reports/runs', {
        method: 'POST',
        body: {
          run_id: `run_cap_probe_${String(idx).padStart(3, '0')}`,
          created_at_ms: baseEpochMs + idx * 1000,
          run_kind: 'COST_SIMULATION',
          title: `Cap Probe #${idx}`,
          gate_status: 'PASS'
        }
      });
      assertCondition(capRes.status === 201, `Cap probe #${idx} expected 201, got ${capRes.status}`);
    }
    const cappedRuns = await webApiClient.apiListReportRuns({ limit: 500 });
    assertCondition(
      cappedRuns.length === 200 &&
        cappedRuns[0].run_id === 'run_cap_probe_205' &&
        cappedRuns[199].run_id === 'run_cap_probe_006',
      `200-run newest-first retention cap failed: len=${cappedRuns.length}, first=${cappedRuns[0]?.run_id}, last=${cappedRuns[199]?.run_id}`
    );
    await webApiClient.apiClearReportRuns();

    return {
      status: 'PASSED',
      metrics: {
        empty_dashboard_honest: true,
        security_redlines_checks_passed: redlinesRun.gate_checks.length,
        live_orchestrator_verbatim_422_verified: true,
        sandbox_user_residue_count: 0,
        baseline_suite_runs_count: baselineRes.suite_runs.length,
        baseline_cache_hit_rate_pct: baselineRes.primary_run.metrics.cache_hit_rate_pct,
        baseline_singleflight_saved_requests:
          baselineRes.primary_run.metrics.singleflight_saved_requests,
        recorder_roundtrip_runs: 3,
        persisted_runs_verified_across_restart: postRestartRuns.length,
        dashboard_dimension_health_count: populatedDash.dimension_health_series.length,
        dashboard_vendor_rows_count: populatedDash.vendor_comparison_rows.length,
        ux_readability_tsx_files_scanned: scannedComponentTsxCount,
        runs_json_mode_octal: '0600'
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
  verifyWorkbenchV4Platform()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack || err.message : String(err));
      process.exit(1);
    });
}
