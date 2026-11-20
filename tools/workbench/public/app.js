const TAB_META = {
  overview: {
    title: '项目全景与依赖监控',
    desc: '实时扫描代码仓与文档契约状态，可核验前后端依赖与架构红线。',
  },
  providers: {
    title: '云厂商密钥与原生声源路由',
    desc: '管理国内与海外多厂商大模型和语音合成配置，支持区域强隔离与宿主机免费试听。',
  },
  functional: {
    title: '后端全链路功能测试台架',
    desc: '通过闭集导播参数驱动真实 Python 编排与 TypeScript 语音网关，支持逐句波形试听。',
  },
  interface: {
    title: '接口协议与安全故障注入测试台',
    desc: '自动签发区域 JWT 与 6 行原串 HMAC，验证越权拦截、Nonce 防重放与断点续传。',
  },
  cases: {
    title: '黄金评测用例与工程门禁中心',
    desc: '回归 eval/fixtures/golden_suite.json 全量用例，触发 Vitest / Pytest / FFmpeg 声学门禁。',
  },
};

const PLAY_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
const PAUSE_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
const CHEVRON_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';

const state = {
  overview: null,
  providers: null,
  functionalPresets: [],
  currentUnits: [],
  lastFunctionalResult: null,
  interfacePresets: [],
  cases: [],
  caseResults: new Map(),
  moduleFilter: 'all',
  providerRegionFilter: 'ALL',
  expandedModules: new Set(),
  playerStopToken: { stopped: false, currentAudio: null, timer: null },
  activeTrackAudio: null,
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMs(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function showToast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

async function apiGet(url) {
  const resp = await fetch(url);
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

async function apiPost(url, body) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

// ---------------------------------------------------------------------------
// Theme & Navigation
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  document.getElementById('theme-label').textContent = isDark ? '浅色模式' : '深色模式';
  try {
    localStorage.setItem('pcr-workbench-theme', isDark ? 'dark' : 'light');
  } catch {
    // ignore storage errors
  }
}

function switchTab(tabId) {
  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  }
  for (const panel of document.querySelectorAll('.tab-panel')) {
    panel.classList.toggle('active', panel.id === `tab-${tabId}`);
  }
  const meta = TAB_META[tabId] || TAB_META.overview;
  document.getElementById('page-title').textContent = meta.title;
  document.getElementById('page-desc').textContent = meta.desc;
}

// ---------------------------------------------------------------------------
// Custom Waveform Track Player Helper (Synced to real <audio>)
// ---------------------------------------------------------------------------

function buildWaveformHeights(seedHex, barCount = 28) {
  const hex = (seedHex || 'abcdef0123456789').replace(/[^0-9a-f]/gi, '') || 'abcdef01';
  const out = [];
  for (let i = 0; i < barCount; i += 1) {
    const code = Number.parseInt(hex[i % hex.length], 16) || 4;
    const wave = 30 + ((code * 4 + (i % 5) * 7) % 66);
    out.push(wave);
  }
  return out;
}

function attachCustomAudioPlayer(containerEl, audioUrl, totalMs, seedHex) {
  const audio = new Audio(audioUrl);
  audio.preload = 'none';
  const playBtn = containerEl.querySelector('.player-play-btn');
  const barsWrap = containerEl.querySelector('.waveform-track');
  const timeEl = containerEl.querySelector('.player-time');
  const bars = Array.from(barsWrap.querySelectorAll('.wf-bar'));

  function syncUi() {
    const durationSec = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : totalMs / 1000;
    const ratio = durationSec > 0 ? Math.min(1, audio.currentTime / durationSec) : 0;
    const playedCount = Math.round(ratio * bars.length);
    bars.forEach((b, i) => b.classList.toggle('played', i < playedCount));
    const currentLabel = formatMs(audio.currentTime * 1000);
    const totalLabel = formatMs(durationSec * 1000);
    timeEl.textContent = `${currentLabel} / ${totalLabel}`;
  }

  playBtn.addEventListener('click', () => {
    if (audio.paused) {
      if (state.activeTrackAudio && state.activeTrackAudio !== audio) {
        state.activeTrackAudio.pause();
      }
      state.activeTrackAudio = audio;
      audio.play().catch(() => showToast('音频播放未能启动'));
    } else {
      audio.pause();
    }
  });

  audio.addEventListener('play', () => {
    playBtn.innerHTML = PAUSE_SVG;
    playBtn.classList.add('active');
    containerEl.closest('.slice-card')?.classList.add('playing');
  });

  const resetPaused = () => {
    playBtn.innerHTML = PLAY_SVG;
    playBtn.classList.remove('active');
    containerEl.closest('.slice-card')?.classList.remove('playing');
  };

  audio.addEventListener('pause', resetPaused);
  audio.addEventListener('ended', () => {
    resetPaused();
    audio.currentTime = 0;
    syncUi();
  });
  audio.addEventListener('timeupdate', syncUi);

  barsWrap.addEventListener('click', (ev) => {
    const rect = barsWrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const durationSec = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : totalMs / 1000;
    if (durationSec > 0) {
      audio.currentTime = ratio * durationSec;
      syncUi();
    }
  });

  return audio;
}

function renderCustomPlayerMarkup(totalMs, seedHex) {
  const heights = buildWaveformHeights(seedHex);
  const barsHtml = heights
    .map((h) => `<span class="wf-bar" style="height:${h}%;"></span>`)
    .join('');
  return `
    <div class="custom-player">
      <button type="button" class="player-play-btn" aria-label="播放或暂停当前语音切片">${PLAY_SVG}</button>
      <div class="waveform-track" title="点击任意位置跳转播放进度">${barsHtml}</div>
      <div class="player-time">00:00 / ${formatMs(totalMs)}</div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Tab 1: Overview & Dependency Monitor
// ---------------------------------------------------------------------------

function renderStatusPill(status) {
  if (status === 'COMPLETED' || status === 'COMPLETED_CORE') {
    return '<span class="pill pill-ok">核心已完结</span>';
  }
  if (status === 'PARTIAL') {
    return '<span class="pill pill-warn">部分已交付</span>';
  }
  return '<span class="pill pill-neutral">待开发 (规划阶段)</span>';
}

function renderOverview() {
  const ov = state.overview;
  if (!ov) return;

  const totalMods = ov.modules.length;
  const readyMods = ov.modules.filter((m) => m.status !== 'PENDING').length;
  document.getElementById('badge-modules').textContent = `${readyMods}/${totalMods}`;

  const mac = ov.hostCapabilities.macos;
  document.getElementById('host-say-status').textContent = mac.sayAvailable
    ? `就绪 (${mac.totalVoices})`
    : '不可用';
  document.getElementById('dot-say').className = `status-dot ${mac.sayAvailable ? 'dot-ok' : 'dot-err'}`;

  document.getElementById('host-ffmpeg-status').textContent = mac.ffmpegAvailable ? '-16 LUFS' : '未安装';
  document.getElementById('dot-ffmpeg').className = `status-dot ${mac.ffmpegAvailable ? 'dot-ok' : 'dot-err'}`;

  const installedTr = mac.translation?.installedPairs?.length || 0;
  document.getElementById('host-tr-status').textContent =
    installedTr > 0 ? `已装 ${installedTr} 组` : '需系统下载';
  document.getElementById('dot-tr').className = `status-dot ${installedTr > 0 ? 'dot-ok' : 'dot-warn'}`;

  const redlinePill = document.getElementById('redline-pill');
  redlinePill.className = `pill ${ov.redlineResult.passed ? 'pill-ok' : 'pill-err'}`;
  redlinePill.textContent = ov.redlineResult.passed ? '契约与红线门禁 PASSED' : '红线检查存在告警';
  document.getElementById('redline-log').textContent = ov.redlineResult.output;

  const totalFiles = ov.modules.reduce((acc, m) => acc + m.totalCount, 0);
  const presentFiles = ov.modules.reduce((acc, m) => acc + m.presentCount, 0);

  document.getElementById('overview-kpis').innerHTML = `
    <div class="ledger-cell">
      <div class="ledger-label">一级模块就绪度</div>
      <div class="ledger-val">${readyMods} / ${totalMods}</div>
      <div class="ledger-sub">仅 F4 (阶段 C 界面) 与部分 B3 分布式适配器待开发</div>
    </div>
    <div class="ledger-cell">
      <div class="ledger-label">关键核心源码核验</div>
      <div class="ledger-val">${presentFiles} / ${totalFiles}</div>
      <div class="ledger-sub">磁盘源码与单测实时存在性扫描</div>
    </div>
    <div class="ledger-cell">
      <div class="ledger-label">宿主机 macOS 声学底座</div>
      <div class="ledger-val">${mac.totalVoices} 音色</div>
      <div class="ledger-sub">FFmpeg 通道: ${mac.ffmpegAvailable ? '24kHz WAV / -16 LUFS' : '未检测到'}</div>
    </div>
    <div class="ledger-cell">
      <div class="ledger-label">Apple Translation 支持</div>
      <div class="ledger-val">${mac.translation?.supportedLanguageCount || 0} 语种</div>
      <div class="ledger-sub">本机已下载离线语言包: ${installedTr} 组</div>
    </div>
  `;

  renderModulesTable();

  const dep = ov.dependencies;
  document.getElementById('dependency-grid').innerHTML = [
    { title: '前端内部依赖 (iOS App Group)', edges: dep.frontend },
    { title: '后端内部依赖 (BFF 与 AI Orchestrator)', edges: dep.backend },
    { title: '跨端安全签名与流式契约依赖', edges: dep.crossEnd },
  ]
    .map(
      (col) => `
    <div class="dep-group">
      <h3 class="subhead">${esc(col.title)}</h3>
      ${col.edges
        .map(
          (e) => `
        <div class="dep-edge">
          <div class="dep-chain">
            <span class="dep-node">${esc(e.from)}</span>
            ${CHEVRON_SVG}
            <span class="dep-node">${esc(e.to)}</span>
          </div>
          <div class="dep-desc">${esc(e.label)}</div>
        </div>
      `,
        )
        .join('')}
    </div>
  `,
    )
    .join('');

  document.getElementById('commits-list').innerHTML = ov.recentCommits
    .map(
      (c) =>
        `<li><span class="mono">${esc(c.hash)}</span><span class="mono muted">${esc(c.date)}</span><span>${esc(c.subject)}</span></li>`,
    )
    .join('');
}

function renderModulesTable() {
  const ov = state.overview;
  if (!ov) return;
  const rows = ov.modules.filter((m) => {
    if (state.moduleFilter === 'all') return true;
    if (state.moduleFilter === 'frontend') return m.side === 'frontend';
    if (state.moduleFilter === 'backend') return m.side === 'backend';
    return m.side === 'workbench' || m.side === 'cross';
  });

  const tbody = document.getElementById('modules-tbody');
  tbody.innerHTML = rows
    .map((m) => {
      const sideLabel =
        m.side === 'frontend'
          ? '前端 iOS'
          : m.side === 'backend'
            ? '后端服务'
            : m.side === 'workbench'
              ? '测试台架'
              : '跨端门禁';
      const expanded = state.expandedModules.has(m.id);
      const detailRow = expanded
        ? `<tr class="module-files-row"><td colspan="5"><div class="file-check-grid">${m.fileChecks
            .map(
              (f) =>
                `<div class="file-check-item"><span class="pill ${f.exists ? 'pill-ok' : 'pill-err'}">${f.exists ? 'OK' : 'MISSING'}</span><span>${esc(f.path)}</span></div>`,
            )
            .join('')}</div></td></tr>`
        : '';
      return `
      <tr class="clickable-row" data-mod-id="${esc(m.id)}">
        <td class="mono"><strong>${esc(m.id)}</strong></td>
        <td>${esc(sideLabel)}</td>
        <td>
          <strong>${esc(m.name)}</strong>
          <div class="muted">${esc(m.statusLabel)}</div>
        </td>
        <td>${renderStatusPill(m.status)}</td>
        <td class="mono">${m.presentCount} / ${m.totalCount}</td>
      </tr>
      ${detailRow}
    `;
    })
    .join('');

  for (const row of tbody.querySelectorAll('.clickable-row')) {
    row.addEventListener('click', () => {
      const id = row.dataset.modId;
      if (state.expandedModules.has(id)) {
        state.expandedModules.delete(id);
      } else {
        state.expandedModules.add(id);
      }
      renderModulesTable();
    });
  }
}

// ---------------------------------------------------------------------------
// Tab 2: Providers & macOS Native Bridge
// ---------------------------------------------------------------------------

function renderProviders() {
  const p = state.providers;
  if (!p) return;

  const configuredLlm = p.llmVendors.filter((v) => v.has_api_key).length;
  const configuredTts = p.ttsVendors.filter((v) => v.hasApiKey).length;
  document.getElementById('badge-providers').textContent = `${configuredLlm + configuredTts}Key`;

  const mac = p.macosNative;
  const voiceSel = document.getElementById('audition-voice-select');
  voiceSel.innerHTML = (mac.featuredVoices || [])
    .map((v) => `<option value="${esc(v.name)}">${esc(v.bcp47)} / ${esc(v.name)}</option>`)
    .join('');

  // Structured Host Voice Slot & Translation Matrix (replaces raw <pre> dump)
  const zhSlots = mac.slotPresets?.['zh-CN'] || {};
  const pairs = mac.translation?.pairs || [];
  document.getElementById('macos-caps-detail').innerHTML = `
    <div class="matrix-grid">
      ${['HOST_PRIMARY', 'OP_DEDICATED', 'NETIZEN_SLOT_0', 'NETIZEN_SLOT_1']
        .map(
          (slot) => `
        <div class="matrix-card">
          <div class="matrix-card-title"><span>${esc(slot)}</span><span class="pill pill-neutral">zh-CN</span></div>
          <div class="matrix-card-val">${esc(zhSlots[slot] || '--')}</div>
        </div>
      `,
        )
        .join('')}
    </div>
    <div class="lang-pack-wrap">
      ${pairs
        .map(
          (item) =>
            `<span class="pill ${item.status === 'installed' ? 'pill-ok' : 'pill-neutral'}">${esc(item.pair)}: ${item.status === 'installed' ? '已装离线包' : '需系统下载'}</span>`,
        )
        .join('')}
    </div>
  `;

  const regionFilter = state.providerRegionFilter;

  document.getElementById('llm-vendors-grid').innerHTML = p.llmVendors
    .map(
      (v) => `
    <div class="vendor-card" data-llm-id="${esc(v.id)}" data-region="${esc(v.region)}" style="display:${regionFilter === 'ALL' || v.region === regionFilter ? '' : 'none'};">
      <div class="vendor-head">
        <div>
          <strong>${esc(v.display_name)}</strong>
          <div class="mono muted">${esc(v.region)} (${esc(v.protocol)})</div>
        </div>
        <span class="pill ${v.has_api_key ? 'pill-ok' : 'pill-neutral'}">${v.has_api_key ? `已配 (${esc(v.masked_key_preview)})` : '未配置密钥'}</span>
      </div>
      <div class="vendor-fields">
        <label class="full-span">API Key (安全脱敏，留空保留已存密钥)
          <input type="password" class="llm-key-input" placeholder="${v.has_api_key ? `已配置 ${esc(v.masked_key_preview)}（留空不改）` : '请输入 API Key'}" />
        </label>
        <label>Model ID
          <input type="text" class="llm-model-input" value="${esc(v.model_id)}" />
        </label>
        <label>优先级 (越小越先)
          <input type="number" min="1" class="llm-prio-input" value="${esc(v.priority)}" />
        </label>
        <label class="full-span">Base URL
          <input type="text" class="llm-url-input" value="${esc(v.base_url)}" />
        </label>
        <label class="checkbox-label"><input type="checkbox" class="llm-enable-input" ${v.enabled ? 'checked' : ''} /> 启用厂商</label>
        <div class="inline-controls" style="justify-content:flex-end;">
          <button type="button" class="btn btn-secondary btn-xs btn-probe-llm" data-id="${esc(v.id)}">连通测试</button>
          <label class="checkbox-label"><input type="checkbox" class="llm-clear-input" /> 清空密钥</label>
        </div>
      </div>
    </div>
  `,
    )
    .join('');

  document.getElementById('tts-vendors-grid').innerHTML = p.ttsVendors
    .map(
      (v) => `
    <div class="vendor-card" data-tts-id="${esc(v.id)}" data-region="${esc(v.region)}" style="display:${regionFilter === 'ALL' || v.region === regionFilter ? '' : 'none'};">
      <div class="vendor-head">
        <div>
          <strong>${esc(v.displayName)}</strong>
          <div class="mono muted">${esc(v.region)} (${esc(v.protocol)})</div>
        </div>
        <span class="pill ${v.hasApiKey ? 'pill-ok' : 'pill-neutral'}">${v.hasApiKey ? `已配 (${esc(v.maskedKeyPreview)})` : '未配置密钥'}</span>
      </div>
      <div class="vendor-fields">
        <label class="full-span">API Key / Access Token
          <input type="password" class="tts-key-input" placeholder="${v.hasApiKey ? `已配置 ${esc(v.maskedKeyPreview)}（留空不改）` : '请输入 TTS API Key'}" />
        </label>
        <label>Model ID
          <input type="text" class="tts-model-input" value="${esc(v.modelId)}" />
        </label>
        <label>优先级
          <input type="number" min="1" class="tts-prio-input" value="${esc(v.priority)}" />
        </label>
        <label class="full-span">Base URL
          <input type="text" class="tts-url-input" value="${esc(v.baseUrl)}" />
        </label>
        <label class="checkbox-label"><input type="checkbox" class="tts-enable-input" ${v.enabled ? 'checked' : ''} /> 启用厂商</label>
        <div class="inline-controls" style="justify-content:flex-end;">
          <button type="button" class="btn btn-secondary btn-xs btn-probe-tts" data-id="${esc(v.id)}">云端试听</button>
          <label class="checkbox-label"><input type="checkbox" class="tts-clear-input" /> 清空密钥</label>
        </div>
      </div>
    </div>
  `,
    )
    .join('');

  for (const btn of document.querySelectorAll('.btn-probe-llm')) {
    btn.addEventListener('click', async () => {
      try {
        showToast(`正在探测 ${btn.dataset.id}...`);
        const res = await apiPost('/api/providers/probe-llm', { vendor_id: btn.dataset.id });
        showToast(res.ok ? `连通成功: ${res.probe?.sample_reply || 'OK'}` : `未连通: ${res.probe?.error}`);
      } catch (err) {
        showToast(`探测失败: ${err.message}`);
      }
    });
  }

  for (const btn of document.querySelectorAll('.btn-probe-tts')) {
    btn.addEventListener('click', async () => {
      try {
        showToast(`正在调用云端 TTS 试听 ${btn.dataset.id}...`);
        const res = await apiPost('/api/providers/audition-tts', {
          mode: 'cloud',
          vendor_id: btn.dataset.id,
          text: document.getElementById('audition-text').value,
          target_lang: 'zh-CN',
        });
        renderAuditionResult(res);
      } catch (err) {
        showToast(`云端 TTS 试听失败: ${err.message}`);
      }
    });
  }
}

function renderAuditionResult(res) {
  const wrap = document.getElementById('audition-player-wrap');
  wrap.className = '';
  wrap.innerHTML = `
    <div style="margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
      <span><strong>${esc(res.providerName)}</strong> <span class="pill pill-ok">${esc(res.voiceUsed)}</span></span>
      <span class="mono muted">${res.durationMs} ms / SHA256 ${esc(res.audioSha256.slice(0, 12))}</span>
    </div>
    <div id="audition-custom-player">${renderCustomPlayerMarkup(res.durationMs, res.audioSha256)}</div>
  `;
  const audio = attachCustomAudioPlayer(
    document.getElementById('audition-custom-player'),
    res.audioUrl,
    res.durationMs,
    res.audioSha256,
  );
  audio.play().catch(() => {});
}

async function saveProvidersFromForm() {
  const llmVendors = Array.from(document.querySelectorAll('[data-llm-id]')).map((card) => ({
    id: card.dataset.llmId,
    api_key: card.querySelector('.llm-key-input').value,
    model_id: card.querySelector('.llm-model-input').value,
    priority: Number(card.querySelector('.llm-prio-input').value || 10),
    base_url: card.querySelector('.llm-url-input').value,
    enabled: card.querySelector('.llm-enable-input').checked,
    clearApiKey: card.querySelector('.llm-clear-input').checked,
  }));

  const ttsVendors = Array.from(document.querySelectorAll('[data-tts-id]')).map((card) => ({
    id: card.dataset.ttsId,
    apiKey: card.querySelector('.tts-key-input').value,
    modelId: card.querySelector('.tts-model-input').value,
    priority: Number(card.querySelector('.tts-prio-input').value || 10),
    baseUrl: card.querySelector('.tts-url-input').value,
    enabled: card.querySelector('.tts-enable-input').checked,
    clearApiKey: card.querySelector('.tts-clear-input').checked,
  }));

  state.providers = await apiPost('/api/providers/save', { llmVendors, ttsVendors });
  renderProviders();
  await simulateRoute();
  showToast('云厂商配置已安全脱敏写入 .workbench.secrets.json (0600)');
}

async function simulateRoute() {
  const sim = await apiPost('/api/providers/route-preview', {
    region_code: document.getElementById('sim-region').value,
    tier: document.getElementById('sim-tier').value,
    target_lang: document.getElementById('sim-lang').value,
  });

  const roles = sim.llmRoute?.roles || [];
  const tts = sim.ttsRoute || {};
  document.getElementById('route-sim-output').innerHTML = `
    <div style="margin-bottom:12px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
        <h3 class="subhead" style="margin:0;">LLM 四槽位智能分派 (${esc(sim.regionCode)})</h3>
        <span class="pill ${sim.llmRoute?.heterogeneous_verifier_active ? 'pill-ok' : 'pill-neutral'}">
          ${sim.llmRoute?.heterogeneous_verifier_active ? '异构独立复核已启用' : '离线或单厂商模式'}
        </span>
      </div>
      <div class="matrix-grid">
        ${roles
          .map(
            (r) => `
          <div class="matrix-card">
            <div class="matrix-card-title">
              <span>${esc(r.role)}</span>
              <span class="pill ${r.is_cloud ? 'pill-accent' : 'pill-neutral'}">${r.is_cloud ? '云端' : '离线'}</span>
            </div>
            <div class="matrix-card-val mono">${esc(r.vendor_id)}</div>
            <div class="muted" style="font-size:11px;">${esc(r.model_id)}</div>
          </div>
        `,
          )
          .join('')}
      </div>
    </div>

    <div>
      <h3 class="subhead">TTS 主备与宿主机路由 (${esc(sim.tier)})</h3>
      <div class="matrix-grid" style="grid-template-columns:1fr 1fr;">
        <div class="matrix-card">
          <div class="matrix-card-title"><span>主用声源 (Primary)</span><span class="pill pill-ok">Active</span></div>
          <div class="matrix-card-val mono">${esc(tts.selectedProviderId || '--')}</div>
          <div class="muted" style="font-size:11px;">原因: ${esc(tts.routeReason || '--')}</div>
        </div>
        <div class="matrix-card">
          <div class="matrix-card-title"><span>对冲备选 (Secondary)</span><span class="pill pill-neutral">Standby</span></div>
          <div class="matrix-card-val mono">${esc(tts.secondaryProviderId || '--')}</div>
          <div class="muted" style="font-size:11px;">强隔离区: ${esc(tts.strictRegion || sim.regionCode)}</div>
        </div>
      </div>
    </div>

    <details class="raw-drawer" style="margin-top:10px;">
      <summary>查看路由决策详细候选审核 JSON</summary>
      <pre class="code-box" style="margin-top:8px;">${esc(JSON.stringify(sim, null, 2))}</pre>
    </details>
  `;
}

// ---------------------------------------------------------------------------
// Tab 3: Functional Bench Split-Pane Inspector
// ---------------------------------------------------------------------------

function loadFunctionalPreset(presetId) {
  const preset = state.functionalPresets.find((p) => p.id === presetId) || state.functionalPresets[0];
  if (!preset) return;
  document.getElementById('fn-region').value = preset.region_code;
  document.getElementById('fn-tier').value = preset.subscription_tier;
  document.getElementById('fn-target-lang').value = preset.target_lang;
  document.getElementById('fn-cache-domain').value = preset.client_cache_domain;
  document.getElementById('fn-override').value = preset.per_post_override;
  document.getElementById('fn-director-mode').value = preset.director_prefs.mode;
  document.getElementById('fn-density').value = preset.director_prefs.density_tier;
  document.getElementById('fn-op-must-read').checked = preset.director_prefs.op_must_read;
  document.getElementById('fn-pitfall-boost').checked = preset.director_prefs.pitfall_boost;
  document.getElementById('fn-filter-low').checked = preset.director_prefs.filter_low_info;
  state.currentUnits = JSON.parse(JSON.stringify(preset.units));
  renderUnitsEditor();
}

function renderUnitsEditor() {
  const container = document.getElementById('units-editor');
  container.innerHTML = state.currentUnits
    .map(
      (u, idx) => `
    <div class="unit-row" data-idx="${idx}">
      <div class="unit-meta-bar">
        <label>Unit ID
          <input type="text" class="u-id" value="${esc(u.unit_id)}" />
        </label>
        <label>单元类型
          <select class="u-kind">
            <option value="POST_BODY" ${u.unit_kind === 'POST_BODY' ? 'selected' : ''}>POST_BODY</option>
            <option value="COMMENT" ${u.unit_kind === 'COMMENT' ? 'selected' : ''}>COMMENT</option>
          </select>
        </label>
        <label>Author ID
          <input type="text" class="u-author" value="${esc(u.author_id)}" />
        </label>
      </div>
      <label>正文内容
        <textarea rows="2" class="u-text">${esc(u.clean_text)}</textarea>
      </label>
      <div class="unit-footer-bar">
        <label style="flex-direction:row; align-items:center; gap:5px;">赞同数
          <input type="number" class="u-upvotes" style="width:74px;" value="${esc(u.upvotes)}" />
        </label>
        <label style="flex-direction:row; align-items:center; gap:5px;">时差(h)
          <input type="number" step="0.5" class="u-hours" style="width:62px;" value="${esc(u.published_offset_hours)}" />
        </label>
        <select class="u-media" aria-label="媒体类型">
          <option value="NONE" ${u.media_only_type === 'NONE' ? 'selected' : ''}>NONE</option>
          <option value="IMAGE" ${u.media_only_type === 'IMAGE' ? 'selected' : ''}>IMAGE</option>
          <option value="VIDEO" ${u.media_only_type === 'VIDEO' ? 'selected' : ''}>VIDEO</option>
        </select>
        <button type="button" class="btn btn-secondary btn-xs btn-del-unit" data-idx="${idx}">删除</button>
      </div>
    </div>
  `,
    )
    .join('');

  for (const btn of document.querySelectorAll('.btn-del-unit')) {
    btn.addEventListener('click', () => {
      syncUnitsFromDom();
      state.currentUnits.splice(Number(btn.dataset.idx), 1);
      renderUnitsEditor();
    });
  }
}

function syncUnitsFromDom() {
  state.currentUnits = Array.from(document.querySelectorAll('.unit-row')).map((row) => ({
    unit_id: row.querySelector('.u-id').value.trim(),
    unit_kind: row.querySelector('.u-kind').value,
    author_id: row.querySelector('.u-author').value.trim(),
    is_anonymous: false,
    parent_id: null,
    lineage_degraded: false,
    media_only_type: row.querySelector('.u-media').value,
    upvotes: Number(row.querySelector('.u-upvotes').value || 0),
    published_offset_hours: Number(row.querySelector('.u-hours').value || 0),
    clean_text: row.querySelector('.u-text').value,
  }));
}

async function runFunctionalBench() {
  syncUnitsFromDom();
  stopProgramPlayback();
  showToast('正在执行 Python 编排与 BFF 实时音色合成...');

  const res = await apiPost('/api/functional/run', {
    post_id: document.getElementById('func-preset-select').value || 'wb_custom_post',
    region_code: document.getElementById('fn-region').value,
    subscription_tier: document.getElementById('fn-tier').value,
    target_lang: document.getElementById('fn-target-lang').value,
    per_post_override: document.getElementById('fn-override').value,
    client_cache_domain: document.getElementById('fn-cache-domain').value,
    tts_engine_mode: document.getElementById('fn-tts-engine').value,
    use_macos_translate_on_free: document.getElementById('fn-macos-translate').checked,
    director_prefs: {
      mode: document.getElementById('fn-director-mode').value,
      density_tier: document.getElementById('fn-density').value,
      op_must_read: document.getElementById('fn-op-must-read').checked,
      pitfall_boost: document.getElementById('fn-pitfall-boost').checked,
      filter_low_info: document.getElementById('fn-filter-low').checked,
    },
    units: state.currentUnits,
  });

  state.lastFunctionalResult = res;
  document.getElementById('functional-empty-state').style.display = 'none';
  document.getElementById('functional-result-panel').style.display = 'block';

  if (!res.ok) {
    document.getElementById('func-exec-summary').textContent = `安全门禁拦截 HTTP ${res.httpStatus}`;
    document.getElementById('func-kpis').innerHTML = '';
    document.getElementById('func-route-strip').innerHTML = '';
    document.getElementById('func-timeline').innerHTML =
      `<div class="pill pill-err">HTTP ${res.httpStatus}: ${esc(JSON.stringify(res.errorBody))}</div>`;
    document.getElementById('func-routing-audit').textContent = JSON.stringify(res, null, 2);
    document.getElementById('func-translation-audit').innerHTML = '';
    document.getElementById('func-rerank-tbody').innerHTML = '';
    showToast(`门禁拦截 HTTP ${res.httpStatus}`);
    return;
  }

  document.getElementById('func-exec-summary').textContent =
    `HTTP 200 耗时 ${res.wallClockMs} ms 主力声源 ${res.ttsRouteExplanation.selectedProviderId}`;

  const gm = res.guardMetrics;
  document.getElementById('func-kpis').innerHTML = `
    <div class="ledger-cell">
      <div class="ledger-label">产出语音切片</div>
      <div class="ledger-val">${res.audioSlices.length} 段</div>
      <div class="ledger-sub">总时长 ${(res.billingLedger.totalSynthesizedDurationMs / 1000).toFixed(2)} 秒</div>
    </div>
    <div class="ledger-cell">
      <div class="ledger-label">1.0x 账本核销</div>
      <div class="ledger-val">${res.billingLedger.billedDurationMs} ms</div>
      <div class="ledger-sub">倍率 ${res.billingLedger.exactOneXRatio}x (${esc(res.sessionMeta?.effective_cache_domain)})</div>
    </div>
    <div class="ledger-cell">
      <div class="ledger-label">Gate C/D 拦截</div>
      <div class="ledger-val">${gm.dropped_translation_risk_count + gm.dropped_compliance_count} 次</div>
      <div class="ledger-sub">越界 ${gm.dropped_unknown_unit_count} / 清洗 ${gm.acoustic_sanitized_count}</div>
    </div>
    <div class="ledger-cell">
      <div class="ledger-label">SHA-256 核验</div>
      <div class="ledger-val">${res.audioSlices.filter((s) => s.shaVerified).length} / ${res.audioSlices.length}</div>
      <div class="ledger-sub">端云字节校验完整通过</div>
    </div>
  `;

  const lr = res.languageRouting || {};
  document.getElementById('func-route-strip').innerHTML = `
    <div class="route-strip-item">
      <span class="route-strip-label">语种识别与路由策略</span>
      <span class="route-strip-value">${esc(lr.detected_source_lang || '--')} ${lr.need_translation ? '需要译制输出' : '同语种免译直出'} (${esc(lr.effective_target_lang || '--')})</span>
    </div>
    <div class="route-strip-item">
      <span class="route-strip-label">TTS 主备路由决策</span>
      <span class="route-strip-value mono">${esc(res.ttsRouteExplanation.selectedProviderId)} (${esc(res.ttsRouteExplanation.routeReason)})</span>
    </div>
    <div class="route-strip-item">
      <span class="route-strip-label">LLM 编排与异构核验</span>
      <span class="route-strip-value mono">${res.llmRoutePlan?.heterogeneous_verifier_active ? '异构双模型在线' : '确定性离线或单厂商'}</span>
    </div>
  `;

  document.getElementById('transport-status').textContent = `已加载 ${res.audioSlices.length} 段节目音轨`;
  document.getElementById('transport-sub').textContent =
    `总时长 ${(res.billingLedger.totalSynthesizedDurationMs / 1000).toFixed(2)} 秒`;

  const timelineEl = document.getElementById('func-timeline');
  timelineEl.innerHTML = res.audioSlices
    .map(
      (s, idx) => `
    <div class="slice-card" id="slice-card-${idx}" data-role="${esc(s.voiceSlot)}">
      <div class="slice-head">
        <div class="slice-meta-badges">
          <span class="slice-seq">#${String(s.utteranceSeq).padStart(2, '0')}</span>
          <span class="pill pill-neutral">${esc(s.utteranceKind)}</span>
          <span class="pill pill-ok">${esc(s.voiceSlot)}: ${esc(s.voiceUsed)}</span>
          <span class="pill pill-accent">${esc(s.emotion)}</span>
        </div>
        <div class="slice-stats mono">
          <span>停顿 ${s.pauseBeforeMs}ms</span>
          <span>章节: ${esc(s.chapterTitle || s.chapterId)}</span>
          <span class="pill ${s.shaVerified ? 'pill-ok' : 'pill-err'}">SHA ${s.shaVerified ? '✓' : '✗'} ${esc(s.audioSha256.slice(0, 8))}</span>
        </div>
      </div>
      <div class="slice-text">${esc(s.text)}</div>
      ${
        s.playable
          ? `<div class="slice-player-mount" data-idx="${idx}">${renderCustomPlayerMarkup(s.durationMs, s.audioSha256)}</div>`
          : '<div class="pill pill-warn">模拟测试桩字节 (非 WAV 音频格式)</div>'
      }
    </div>
  `,
    )
    .join('');

  for (const mount of timelineEl.querySelectorAll('.slice-player-mount')) {
    const idx = Number(mount.dataset.idx);
    const slice = res.audioSlices[idx];
    if (slice) {
      attachCustomAudioPlayer(mount, slice.audioUrl, slice.durationMs, slice.audioSha256);
    }
  }

  document.getElementById('func-rerank-tbody').innerHTML = (res.rerank?.selected || [])
    .map(
      (r) => `
    <tr>
      <td class="mono">${esc(r.unit_id)}</td>
      <td class="mono">
        <div class="score-bar-wrap">
          <strong>${r.score}</strong>
          <div class="score-bar-track"><div class="score-bar-fill" style="width:${Math.min(100, Math.round(r.score * 50))}%"></div></div>
        </div>
      </td>
      <td class="mono">${r.u_score}</td>
      <td class="mono">${r.d_score}</td>
      <td class="mono">${r.v_score}</td>
      <td class="mono">${r.t_score}</td>
      <td class="mono">${r.gamma_i}</td>
      <td class="mono">${r.b_i}${r.is_op ? ' (OP)' : ''}</td>
      <td>${esc(r.preview)}</td>
    </tr>
  `,
    )
    .join('');

  const trList = res.nativeTranslationChecks || [];
  document.getElementById('func-translation-audit').innerHTML =
    trList.length > 0
      ? trList
          .map(
            (t) => `
        <div class="tr-card">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
            <span class="mono"><strong>${esc(t.unit_id)}</strong></span>
            <span class="pill ${t.ok ? 'pill-ok' : 'pill-warn'}">${t.ok ? 'Apple 系统直译成功' : esc(t.code || '未安装语言包')}</span>
          </div>
          <div class="muted">原文: ${esc(t.source_text)}</div>
          <div style="margin-top:4px; font-weight:500;">${esc(t.ok ? t.translatedText : t.hint)}</div>
        </div>
      `,
          )
          .join('')
      : '<div class="audition-box muted">未启用宿主机直译对比或当前为非 FREE 档：由服务端云路由器或确定性适配器处理语言。</div>';

  document.getElementById('func-routing-audit').textContent = JSON.stringify(
    {
      languageRouting: res.languageRouting,
      ttsRoute: res.ttsRouteExplanation,
      llmRoute: res.llmRoutePlan,
      nativeTranslationChecks: res.nativeTranslationChecks,
    },
    null,
    2,
  );

  showToast(`完成编排，共生成 ${res.audioSlices.length} 段切片`);
}

function stopProgramPlayback() {
  state.playerStopToken.stopped = true;
  if (state.playerStopToken.timer) {
    clearTimeout(state.playerStopToken.timer);
    state.playerStopToken.timer = null;
  }
  if (state.playerStopToken.currentAudio) {
    state.playerStopToken.currentAudio.pause();
    state.playerStopToken.currentAudio = null;
  }
  if (state.activeTrackAudio) {
    state.activeTrackAudio.pause();
    state.activeTrackAudio = null;
  }
  document.getElementById('transport-vu-dot')?.classList.remove('live');
  for (const card of document.querySelectorAll('.slice-card.playing')) {
    card.classList.remove('playing');
  }
}

async function playProgramSequentially() {
  const res = state.lastFunctionalResult;
  if (!res?.audioSlices?.length) {
    showToast('请先执行一次全链路测试生成音频切片');
    return;
  }
  stopProgramPlayback();
  const token = { stopped: false, currentAudio: null, timer: null };
  state.playerStopToken = token;
  const vuDot = document.getElementById('transport-vu-dot');
  const statusEl = document.getElementById('transport-status');
  const subEl = document.getElementById('transport-sub');

  vuDot.classList.add('live');

  for (let i = 0; i < res.audioSlices.length; i += 1) {
    if (token.stopped) break;
    const slice = res.audioSlices[i];
    if (!slice.playable) continue;

    if (slice.pauseBeforeMs > 0) {
      statusEl.textContent = `段间自然停顿 (${slice.pauseBeforeMs} ms)`;
      subEl.textContent = `即将切换至声道 ${slice.voiceSlot}`;
      await new Promise((resolve) => {
        token.timer = setTimeout(resolve, slice.pauseBeforeMs);
      });
    }
    if (token.stopped) break;

    const card = document.getElementById(`slice-card-${i}`);
    card?.classList.add('playing');
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    statusEl.textContent = `正在播报 #${String(slice.utteranceSeq).padStart(2, '0')} (${slice.voiceUsed})`;
    subEl.textContent = `${slice.voiceSlot} 进度 ${i + 1} / ${res.audioSlices.length}`;

    await new Promise((resolve) => {
      const audio = new Audio(slice.audioUrl);
      token.currentAudio = audio;
      audio.onended = () => resolve();
      audio.onerror = () => resolve();
      audio.play().catch(() => resolve());
    });

    card?.classList.remove('playing');
  }

  vuDot.classList.remove('live');
  if (!token.stopped) {
    statusEl.textContent = '整场节目联播完成';
    subEl.textContent = `共播放 ${res.audioSlices.length} 段切片`;
  } else {
    statusEl.textContent = '联播已停止';
  }
}

// ---------------------------------------------------------------------------
// Tab 4: Interface Protocol & Fault Injection
// ---------------------------------------------------------------------------

function renderInterfacePresets() {
  document.getElementById('iface-preset-list').innerHTML = state.interfacePresets
    .map(
      (p) => `
    <button type="button" class="iface-btn" data-preset-id="${esc(p.id)}">
      <span>${esc(p.label)}</span>
      <span class="pill pill-neutral" id="iface-pill-${esc(p.id)}">预期 ${p.expectedStatus}</span>
    </button>
  `,
    )
    .join('');

  for (const btn of document.querySelectorAll('.iface-btn')) {
    btn.addEventListener('click', () => runSingleInterface(btn.dataset.presetId));
  }
}

async function runSingleInterface(presetId) {
  const res = await apiPost('/api/interface-test/execute', { preset_id: presetId });
  const pill = document.getElementById(`iface-pill-${presetId}`);
  if (pill) {
    pill.className = `pill ${res.passed ? 'pill-ok' : 'pill-err'}`;
    pill.textContent = `${res.status} (${res.passed ? 'PASS' : 'FAIL'})`;
  }
  const banner = document.getElementById('iface-summary-banner');
  banner.className = 'audition-box';
  banner.innerHTML = `
    <div class="inline-controls" style="justify-content:space-between; width:100%;">
      <span><strong>${esc(res.target)}</strong> <span class="mono muted">${esc(res.presetId)}</span></span>
      <span class="pill ${res.passed ? 'pill-ok' : 'pill-err'}">HTTP ${res.status} (预期 ${res.expectedStatus}) 耗时 ${res.latencyMs}ms</span>
    </div>
  `;
  document.getElementById('iface-json-output').textContent = JSON.stringify(res, null, 2);
  return res;
}

async function runAllInterfaces() {
  let passCount = 0;
  for (const p of state.interfacePresets) {
    try {
      const r = await runSingleInterface(p.id);
      if (r.passed) passCount += 1;
    } catch {
      const pill = document.getElementById(`iface-pill-${p.id}`);
      if (pill) {
        pill.className = 'pill pill-err';
        pill.textContent = 'ERR';
      }
    }
  }
  showToast(`接口协议回归完成: ${passCount}/${state.interfacePresets.length} 通过`);
}

// ---------------------------------------------------------------------------
// Tab 5: Golden Cases & Engineering Gates
// ---------------------------------------------------------------------------

function renderCasesTable() {
  const cat = document.getElementById('case-category-filter').value || 'ALL';
  const rows = state.cases.filter((c) => cat === 'ALL' || c.category === cat);

  document.getElementById('badge-cases').textContent = `${state.cases.length}`;
  document.getElementById('cases-tbody').innerHTML = rows
    .map((c) => {
      const res = state.caseResults.get(c.case_id);
      let statusCell = '<span class="pill pill-neutral">待运行</span>';
      let checkBadges = '<span class="muted">等待执行</span>';
      if (res) {
        const label = res.passed ? 'PASS' : 'FAIL';
        const suffix = res.error ? res.error.slice(0, 48) : `${res.emittedUtterances ?? 0}句`;
        statusCell = `<span class="pill ${res.passed ? 'pill-ok' : 'pill-err'}">${label} ${res.durationMs}ms (${esc(suffix)})</span>`;
        checkBadges = (res.checks || [])
          .map(
            (ch) =>
              `<span class="pill ${ch.passed ? 'pill-ok' : 'pill-err'}" style="margin-right:4px;">${esc(ch.name)}</span>`,
          )
          .join('');
      }
      return `
      <tr>
        <td class="mono">${esc(c.case_id)}</td>
        <td><span class="pill pill-neutral">${esc(c.category)}</span></td>
        <td class="mono">${esc(c.region_code)}</td>
        <td class="mono">${esc(c.target_lang)} / ${esc(c.cache_domain)}</td>
        <td class="mono">${c.unit_count}</td>
        <td>${checkBadges}</td>
        <td>${statusCell}</td>
        <td><button type="button" class="btn btn-secondary btn-xs btn-run-case" data-case-id="${esc(c.case_id)}">执行</button></td>
      </tr>
    `;
    })
    .join('');

  for (const btn of document.querySelectorAll('.btn-run-case')) {
    btn.addEventListener('click', async () => {
      showToast(`正在执行用例 ${btn.dataset.caseId}...`);
      const out = await apiPost('/api/cases/run', { mode: 'single', case_id: btn.dataset.caseId });
      for (const r of out.results) {
        state.caseResults.set(r.case_id, r);
      }
      renderCasesTable();
      showToast(`${btn.dataset.caseId}: ${out.passed === out.total ? '通过' : '失败'}`);
    });
  }
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

async function loadAllData() {
  const [overview, providers, funcPresets, ifacePresets, casesData] = await Promise.all([
    apiGet('/api/overview'),
    apiGet('/api/providers/status'),
    apiGet('/api/functional/presets'),
    apiGet('/api/interface-test/presets'),
    apiGet('/api/cases/list'),
  ]);

  state.overview = overview;
  state.providers = providers;
  state.functionalPresets = funcPresets.presets;
  state.interfacePresets = ifacePresets.presets;
  state.cases = casesData.cases;

  renderOverview();
  renderProviders();
  await simulateRoute();

  const presetSelect = document.getElementById('func-preset-select');
  presetSelect.innerHTML = state.functionalPresets
    .map((p) => `<option value="${esc(p.id)}">${esc(p.title)}</option>`)
    .join('');
  loadFunctionalPreset(state.functionalPresets[0]?.id);

  renderInterfacePresets();

  const categories = Array.from(new Set(state.cases.map((c) => c.category)));
  const catFilter = document.getElementById('case-category-filter');
  catFilter.innerHTML =
    '<option value="ALL">全部分类</option>' +
    categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  renderCasesTable();
}

function bindEvents() {
  try {
    const savedTheme = localStorage.getItem('pcr-workbench-theme');
    if (savedTheme === 'dark') applyTheme('dark');
  } catch {
    // ignore storage errors
  }

  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  for (const seg of document.querySelectorAll('#module-filter .seg-btn')) {
    seg.addEventListener('click', () => {
      for (const b of document.querySelectorAll('#module-filter .seg-btn')) b.classList.remove('active');
      seg.classList.add('active');
      state.moduleFilter = seg.dataset.side;
      renderModulesTable();
    });
  }

  for (const seg of document.querySelectorAll('#provider-region-filter .seg-btn')) {
    seg.addEventListener('click', () => {
      for (const b of document.querySelectorAll('#provider-region-filter .seg-btn')) b.classList.remove('active');
      seg.classList.add('active');
      state.providerRegionFilter = seg.dataset.region;
      for (const card of document.querySelectorAll('.vendor-card[data-region]')) {
        const show = state.providerRegionFilter === 'ALL' || card.dataset.region === state.providerRegionFilter;
        card.style.display = show ? '' : 'none';
      }
    });
  }

  for (const seg of document.querySelectorAll('#func-subtab-bar .seg-btn')) {
    seg.addEventListener('click', () => {
      for (const b of document.querySelectorAll('#func-subtab-bar .seg-btn')) b.classList.remove('active');
      seg.classList.add('active');
      const target = seg.dataset.subtab;
      for (const pane of document.querySelectorAll('.subtab-pane')) {
        pane.classList.toggle('active', pane.id === `subtab-${target}`);
      }
    });
  }

  document.getElementById('btn-refresh-global').addEventListener('click', () => {
    loadAllData().then(() => showToast('已刷新项目实时状态'));
  });

  document.getElementById('btn-audition-macos').addEventListener('click', async () => {
    try {
      showToast('正在调用 macOS 原生语音与 FFmpeg 混音...');
      const res = await apiPost('/api/providers/audition-tts', {
        mode: 'macos',
        voice_name: document.getElementById('audition-voice-select').value,
        text: document.getElementById('audition-text').value,
        target_lang: 'zh-CN',
      });
      renderAuditionResult(res);
    } catch (err) {
      showToast(`试听失败: ${err.message}`);
    }
  });

  document.getElementById('btn-save-providers').addEventListener('click', () => {
    saveProvidersFromForm().catch((err) => showToast(`保存失败: ${err.message}`));
  });
  document.getElementById('btn-simulate-route').addEventListener('click', () => {
    simulateRoute().catch((err) => showToast(`预演失败: ${err.message}`));
  });

  document.getElementById('btn-load-preset').addEventListener('click', () => {
    loadFunctionalPreset(document.getElementById('func-preset-select').value);
    showToast('已载入测试场景');
  });

  document.getElementById('btn-add-unit').addEventListener('click', () => {
    syncUnitsFromDom();
    state.currentUnits.push({
      unit_id: `u_cmt_new_${state.currentUnits.length + 1}`,
      unit_kind: 'COMMENT',
      author_id: `uid_user_${state.currentUnits.length + 1}`,
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: 'NONE',
      upvotes: 120,
      published_offset_hours: 2.0,
      clean_text: '补充一条实测评论：更换备件后功耗降低且噪音明显改善。',
    });
    renderUnitsEditor();
  });

  const triggerRun = () => {
    runFunctionalBench().catch((err) => showToast(`执行失败: ${err.message}`));
  };
  document.getElementById('btn-run-functional').addEventListener('click', triggerRun);
  document.getElementById('btn-run-functional-empty').addEventListener('click', triggerRun);

  document.getElementById('btn-play-all').addEventListener('click', () => {
    playProgramSequentially();
  });
  document.getElementById('btn-stop-all').addEventListener('click', () => {
    stopProgramPlayback();
    showToast('已停止联播');
  });

  document.getElementById('btn-run-all-interfaces').addEventListener('click', () => {
    runAllInterfaces().catch((err) => showToast(`批量接口执行失败: ${err.message}`));
  });

  document.getElementById('case-category-filter').addEventListener('change', renderCasesTable);
  document.getElementById('btn-run-all-cases').addEventListener('click', async () => {
    const cat = document.getElementById('case-category-filter').value;
    showToast('正在批量运行黄金用例...');
    const out = await apiPost('/api/cases/run', { mode: 'batch', category: cat });
    for (const r of out.results) {
      state.caseResults.set(r.case_id, r);
    }
    renderCasesTable();
    showToast(`黄金用例批跑完成: ${out.passed}/${out.total} 通过`);
  });

  for (const gateBtn of document.querySelectorAll('.gate-btn')) {
    gateBtn.addEventListener('click', async () => {
      const gate = gateBtn.dataset.gate;
      const box = document.getElementById('gate-output-box');
      box.style.display = 'block';
      box.textContent = `正在执行工程门禁 ${gate}...`;
      const out = await apiPost('/api/cases/run', { mode: 'gate', gate });
      box.textContent = `[${out.passed ? 'PASSED' : 'FAILED'}] ${out.gate} (${out.durationMs} ms)\n\n${out.output}`;
      showToast(`${gate}: ${out.passed ? '通过' : '失败'}`);
    });
  }
}

bindEvents();
loadAllData().catch((err) => {
  showToast(`初始化失败: ${err.message}`);
});
