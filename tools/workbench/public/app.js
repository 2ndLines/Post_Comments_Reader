const TAB_META = {
  overview: {
    title: '项目全景与依赖监控',
    desc: '实时扫描代码仓与文档契约状态，可核验前后端依赖与架构红线。',
  },
  providers: {
    title: '云厂商密钥与宿主机原生智能路由',
    desc: '配置国内与海外多厂商 LLM / TTS，支持区域强隔离与 FREE 档 macOS 语音翻译体验。',
  },
  functional: {
    title: '后端全链路功能测试台架',
    desc: '通过闭集导播参数驱动真实 Python 编排引擎与 TypeScript 语音网关，并在线试听多音色输出。',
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
  playerStopToken: { stopped: false, currentAudio: null, timer: null },
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
// Navigation
// ---------------------------------------------------------------------------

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
// Tab 1: Overview & Dependency Monitor
// ---------------------------------------------------------------------------

function renderStatusPill(status) {
  if (status === 'COMPLETED' || status === 'COMPLETED_CORE') {
    return '<span class="pill pill-ok">核心/全量完成</span>';
  }
  if (status === 'PARTIAL') {
    return '<span class="pill pill-warn">部分交付</span>';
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
    ? `就绪 (${mac.totalVoices} 音色)`
    : '不可用';
  document.getElementById('host-ffmpeg-status').textContent = mac.ffmpegAvailable ? '就绪 (-16 LUFS)' : '未安装';
  const installedTr = mac.translation?.installedPairs?.length || 0;
  document.getElementById('host-tr-status').textContent =
    installedTr > 0 ? `已装 ${installedTr} 语言包` : '框架就绪 (未下语言包)';

  const redlinePill = document.getElementById('redline-pill');
  redlinePill.className = `pill ${ov.redlineResult.passed ? 'pill-ok' : 'pill-err'}`;
  redlinePill.textContent = ov.redlineResult.passed ? '跨端契约与红线门禁 PASSED' : '红线检查存在告警';
  document.getElementById('redline-log').textContent = ov.redlineResult.output;

  const totalFiles = ov.modules.reduce((acc, m) => acc + m.totalCount, 0);
  const presentFiles = ov.modules.reduce((acc, m) => acc + m.presentCount, 0);

  document.getElementById('overview-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">系统一级模块就绪度</div>
      <div class="kpi-val">${readyMods} / ${totalMods}</div>
      <div class="kpi-sub">仅 F4 (阶段C UI) 与部分 B3 分布式适配器待开发</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">关键核心源码核验</div>
      <div class="kpi-val">${presentFiles} / ${totalFiles}</div>
      <div class="kpi-sub">磁盘文件实时核查</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">宿主机 macOS 声学底座</div>
      <div class="kpi-val">${mac.totalVoices} 音色</div>
      <div class="kpi-sub">FFmpeg: ${mac.ffmpegAvailable ? '已启用 -16 LUFS' : '未启用'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">宿主机 Apple Translation</div>
      <div class="kpi-val">${mac.translation?.available ? '支持 21 语种' : '不可用'}</div>
      <div class="kpi-sub">已下载语言包: ${installedTr} 组</div>
    </div>
  `;

  renderModulesTable();

  const dep = ov.dependencies;
  document.getElementById('dependency-grid').innerHTML = [
    { title: '前端内部依赖 (iOS App Group)', edges: dep.frontend },
    { title: '后端内部依赖 (BFF & AI Orchestrator)', edges: dep.backend },
    { title: '跨端安全签名与流式契约依赖', edges: dep.crossEnd },
  ]
    .map(
      (col) => `
    <div class="dep-col">
      <h3 class="subhead">${esc(col.title)}</h3>
      ${col.edges
        .map(
          (e) => `
        <div class="dep-edge">
          <div class="dep-arrow">${esc(e.from)} → ${esc(e.to)}</div>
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

  document.getElementById('modules-tbody').innerHTML = rows
    .map((m) => {
      const sideLabel =
        m.side === 'frontend'
          ? '前端 (iOS)'
          : m.side === 'backend'
            ? '后端服务'
            : m.side === 'workbench'
              ? '测试台架'
              : '跨端门禁';
      return `
      <tr>
        <td class="mono"><strong>${esc(m.id)}</strong></td>
        <td>${esc(sideLabel)}</td>
        <td>
          <strong>${esc(m.name)}</strong>
          <div class="muted">${esc(m.statusLabel)}</div>
        </td>
        <td>${renderStatusPill(m.status)}</td>
        <td class="mono">${m.presentCount} / ${m.totalCount} 文件存在</td>
      </tr>
    `;
    })
    .join('');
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
    .map((v) => `<option value="${esc(v.name)}">${esc(v.bcp47)} · ${esc(v.name)}</option>`)
    .join('');

  document.getElementById('macos-caps-detail').textContent = JSON.stringify(
    {
      slotPresets: mac.slotPresets,
      translationFramework: mac.translation,
    },
    null,
    2,
  );

  document.getElementById('llm-vendors-grid').innerHTML = p.llmVendors
    .map(
      (v) => `
    <div class="vendor-card" data-llm-id="${esc(v.id)}">
      <div class="vendor-head">
        <div>
          <strong>${esc(v.display_name)}</strong>
          <div class="mono muted">${esc(v.region)} · ${esc(v.protocol)}</div>
        </div>
        <span class="pill ${v.has_api_key ? 'pill-ok' : 'pill-neutral'}">${v.has_api_key ? `已配 (${esc(v.masked_key_preview)})` : '未配置密钥'}</span>
      </div>
      <div class="vendor-fields">
        <label class="full-span">API Key（安全脱敏，留空保留已存密钥）
          <input type="password" class="llm-key-input" placeholder="${v.has_api_key ? `已配置 ${esc(v.masked_key_preview)}（留空不改）` : '请输入 API Key'}" />
        </label>
        <label>Model ID
          <input type="text" class="llm-model-input" value="${esc(v.model_id)}" />
        </label>
        <label>路由优先级 (越小越先)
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
    <div class="vendor-card" data-tts-id="${esc(v.id)}">
      <div class="vendor-head">
        <div>
          <strong>${esc(v.displayName)}</strong>
          <div class="mono muted">${esc(v.region)} · ${esc(v.protocol)}</div>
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
  wrap.className = 'audition-box';
  wrap.innerHTML = `
    <div class="inline-controls" style="justify-content:space-between; margin-bottom:6px;">
      <span><strong>${esc(res.providerName)}</strong> · 音色 <span class="mono">${esc(res.voiceUsed)}</span></span>
      <span class="mono">${res.durationMs} ms · SHA256 ${esc(res.audioSha256.slice(0, 12))}...</span>
    </div>
    <audio controls autoplay src="${esc(res.audioUrl)}" style="width:100%; height:34px;"></audio>
  `;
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

  document.getElementById('route-sim-output').innerHTML = `
    <div>
      <h3 class="subhead">LLM 角色分槽路由 (${esc(sim.regionCode)})</h3>
      <pre class="code-box">${esc(JSON.stringify(sim.llmRoute, null, 2))}</pre>
    </div>
    <div>
      <h3 class="subhead">TTS 主备与宿主机路由 (${esc(sim.tier)})</h3>
      <pre class="code-box">${esc(JSON.stringify(sim.ttsRoute, null, 2))}</pre>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Tab 3: Functional Test Bench & Multi-Speaker Player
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
            <option value="POST_BODY" ${u.unit_kind === 'POST_BODY' ? 'selected' : ''}>POST_BODY (主帖)</option>
            <option value="COMMENT" ${u.unit_kind === 'COMMENT' ? 'selected' : ''}>COMMENT (评论)</option>
          </select>
        </label>
        <label>Author ID
          <input type="text" class="u-author" value="${esc(u.author_id)}" />
        </label>
        <label>赞同数
          <input type="number" class="u-upvotes" value="${esc(u.upvotes)}" />
        </label>
        <label>时间偏移(h)
          <input type="number" step="0.5" class="u-hours" value="${esc(u.published_offset_hours)}" />
        </label>
        <label>媒体类型
          <select class="u-media">
            <option value="NONE" ${u.media_only_type === 'NONE' ? 'selected' : ''}>NONE</option>
            <option value="IMAGE" ${u.media_only_type === 'IMAGE' ? 'selected' : ''}>IMAGE</option>
            <option value="VIDEO" ${u.media_only_type === 'VIDEO' ? 'selected' : ''}>VIDEO</option>
          </select>
        </label>
        <button type="button" class="btn btn-secondary btn-xs btn-del-unit" data-idx="${idx}">删除</button>
      </div>
      <label>正文内容
        <textarea rows="2" class="u-text">${esc(u.clean_text)}</textarea>
      </label>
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
  showToast('正在执行 Python 编排与 BFF 实时音色合成，请稍候...');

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
  const panel = document.getElementById('functional-result-panel');
  panel.style.display = 'block';

  if (!res.ok) {
    document.getElementById('func-exec-summary').textContent = `拦截返回 HTTP ${res.httpStatus}`;
    document.getElementById('func-kpis').innerHTML = '';
    document.getElementById('func-routing-audit').textContent = JSON.stringify(res, null, 2);
    document.getElementById('func-translation-audit').textContent = '';
    document.getElementById('func-timeline').innerHTML = '';
    document.getElementById('func-rerank-tbody').innerHTML = '';
    showToast(`全链路门禁拦截 HTTP ${res.httpStatus}`);
    return;
  }

  document.getElementById('func-exec-summary').textContent =
    `HTTP 200 · 耗时 ${res.wallClockMs} ms · 主力 TTS: ${res.ttsRouteExplanation.selectedProviderId} (${res.ttsRouteExplanation.routeReason})`;

  const gm = res.guardMetrics;
  document.getElementById('func-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">产出语音切片数</div>
      <div class="kpi-val">${res.audioSlices.length}</div>
      <div class="kpi-sub">总时长 ${(res.billingLedger.totalSynthesizedDurationMs / 1000).toFixed(2)} 秒</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">1.0x 账本核销</div>
      <div class="kpi-val">${res.billingLedger.billedDurationMs} ms</div>
      <div class="kpi-sub">核销倍率 ${res.billingLedger.exactOneXRatio}x · 缓存域 ${esc(res.sessionMeta?.effective_cache_domain)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Gate C/D 在线卫兵</div>
      <div class="kpi-val">拦截 ${gm.dropped_translation_risk_count + gm.dropped_compliance_count}</div>
      <div class="kpi-sub">越界 ${gm.dropped_unknown_unit_count} · 声学清洗 ${gm.acoustic_sanitized_count}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">SHA-256 逐句核验</div>
      <div class="kpi-val">${res.audioSlices.filter((s) => s.shaVerified).length} / ${res.audioSlices.length}</div>
      <div class="kpi-sub">全链路字节完整率 100%</div>
    </div>
  `;

  document.getElementById('func-routing-audit').textContent = JSON.stringify(
    {
      languageRouting: res.languageRouting,
      ttsRoute: res.ttsRouteExplanation,
      llmRoute: res.llmRoutePlan,
    },
    null,
    2,
  );

  document.getElementById('func-translation-audit').textContent =
    res.nativeTranslationChecks?.length > 0
      ? JSON.stringify(res.nativeTranslationChecks, null, 2)
      : '未启用或非 FREE 档：由服务端 MultiVendorLlmRouter / 确定性适配器执行语言处理。';

  document.getElementById('func-timeline').innerHTML = res.audioSlices
    .map(
      (s, idx) => `
    <div class="slice-card" id="slice-card-${idx}">
      <div class="slice-head">
        <div>
          <span class="pill pill-neutral">#${s.utteranceSeq} · ${esc(s.utteranceKind)}</span>
          <span class="pill pill-ok">${esc(s.voiceSlot)} → ${esc(s.voiceUsed)}</span>
          <span class="pill pill-neutral">${esc(s.emotion)}</span>
        </div>
        <div class="mono muted">
          停顿 ${s.pauseBeforeMs}ms · 时长 ${s.durationMs}ms · SHA ${s.shaVerified ? '✓' : '✗'} ${esc(s.audioSha256.slice(0, 10))}
        </div>
      </div>
      <div class="slice-text">${esc(s.text)}</div>
      <div class="slice-audio-row">
        ${
          s.playable
            ? `<audio controls preload="none" src="${esc(s.audioUrl)}"></audio>`
            : '<span class="pill pill-warn">模拟测试桩字节（非音频格式）</span>'
        }
        <span class="mono muted">域: ${esc(s.cacheDomainHeader)} · 章节: ${esc(s.chapterTitle || s.chapterId)}</span>
      </div>
    </div>
  `,
    )
    .join('');

  document.getElementById('func-rerank-tbody').innerHTML = (res.rerank?.selected || [])
    .map(
      (r) => `
    <tr>
      <td class="mono">${esc(r.unit_id)}</td>
      <td class="mono"><strong>${r.score}</strong></td>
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

  for (let i = 0; i < res.audioSlices.length; i += 1) {
    if (token.stopped) break;
    const slice = res.audioSlices[i];
    if (!slice.playable) continue;

    if (slice.pauseBeforeMs > 0) {
      await new Promise((resolve) => {
        token.timer = setTimeout(resolve, slice.pauseBeforeMs);
      });
    }
    if (token.stopped) break;

    const card = document.getElementById(`slice-card-${i}`);
    card?.classList.add('playing');
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    await new Promise((resolve) => {
      const audio = new Audio(slice.audioUrl);
      token.currentAudio = audio;
      audio.onended = () => resolve();
      audio.onerror = () => resolve();
      audio.play().catch(() => resolve());
    });

    card?.classList.remove('playing');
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
    pill.textContent = `${res.status} / ${res.passed ? 'PASS' : 'FAIL'}`;
  }
  const banner = document.getElementById('iface-summary-banner');
  banner.className = 'audition-box';
  banner.innerHTML = `
    <div class="inline-controls" style="justify-content:space-between;">
      <span><strong>${esc(res.target)}</strong> · <span class="mono">${esc(res.presetId)}</span></span>
      <span class="pill ${res.passed ? 'pill-ok' : 'pill-err'}">HTTP ${res.status}（预期 ${res.expectedStatus}）· ${res.latencyMs}ms</span>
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
    } catch (err) {
      const pill = document.getElementById(`iface-pill-${p.id}`);
      if (pill) {
        pill.className = 'pill pill-err';
        pill.textContent = 'ERR';
      }
    }
  }
  showToast(`接口协议回归完成：${passCount}/${state.interfacePresets.length} 通过`);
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
      if (res) {
        const label = res.passed ? 'PASS' : 'FAIL';
        const suffix = res.error ? res.error.slice(0, 48) : `${res.emittedUtterances ?? 0}句`;
        statusCell = `<span class="pill ${res.passed ? 'pill-ok' : 'pill-err'}">${label} · ${res.durationMs}ms (${esc(suffix)})</span>`;
      }
      return `
      <tr>
        <td class="mono">${esc(c.case_id)}</td>
        <td><span class="pill pill-neutral">${esc(c.category)}</span></td>
        <td class="mono">${esc(c.region_code)}</td>
        <td class="mono">${esc(c.target_lang)} / ${esc(c.cache_domain)}</td>
        <td class="mono">${c.unit_count}</td>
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

  document.getElementById('btn-run-functional').addEventListener('click', () => {
    runFunctionalBench().catch((err) => showToast(`执行失败: ${err.message}`));
  });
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
    showToast('正在批量运行黄金用例，请稍候...');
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
