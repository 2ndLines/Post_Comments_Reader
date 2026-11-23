const DEFAULT_BFF_URL = "http://127.0.0.1:8787";
const STORAGE_KEY_BFF_URL = "pcr_workbench_bff_url";
const STORAGE_KEY_ACCOUNT_ID = "pcr_workbench_account_id";
const STORAGE_KEY_PUSH_MODE = "pcr_workbench_push_mode";
const STORAGE_KEY_MAX_COMMENTS = "pcr_workbench_max_comments";

const platformBadge = document.getElementById("platform-badge");
const phasePill = document.getElementById("phase-pill");
const alertBox = document.getElementById("alert-box");
const postTitleEl = document.getElementById("post-title");
const postStatsEl = document.getElementById("post-stats");
const progressWrap = document.getElementById("progress-wrap");
const progressFill = document.getElementById("progress-fill");
const previewListEl = document.getElementById("preview-list");
const accountSelect = document.getElementById("account-select");
const pushModeSelect = document.getElementById("push-mode-select");
const maxCommentsSelect = document.getElementById("max-comments-select");
const cacheDomainSelect = document.getElementById("cache-domain-select");
const bffUrlInput = document.getElementById("bff-url-input");
const captureBtn = document.getElementById("capture-btn");

let activeTabId = null;
let canCapturePage = false;
let isRunning = false;
let pollTimerId = null;

function showAlert(kind, text) {
  alertBox.textContent = text;
  alertBox.className = `alert ${kind}`;
}

function clearAlert() {
  alertBox.textContent = "";
  alertBox.className = "alert hidden";
}

function getBffBaseUrl() {
  return (bffUrlInput.value || DEFAULT_BFF_URL).trim().replace(/\/+$/, "");
}

function setPhasePill(phase) {
  if (phase === "LOCATING_ROOT") {
    phasePill.textContent = "定位主帖";
    phasePill.className = "phase-pill running";
  } else if (phase === "SCROLLING") {
    phasePill.textContent = "自动抓取中";
    phasePill.className = "phase-pill running";
  } else if (phase === "PUSHING") {
    phasePill.textContent = "推送中";
    phasePill.className = "phase-pill running";
  } else if (phase === "DONE") {
    phasePill.textContent = "已完成";
    phasePill.className = "phase-pill done";
  } else if (phase === "ERROR") {
    phasePill.textContent = "异常中断";
    phasePill.className = "phase-pill error";
  } else {
    phasePill.textContent = "待采集";
    phasePill.className = "phase-pill idle";
  }
}

function renderPreviewUnits(units) {
  previewListEl.innerHTML = "";
  if (!Array.isArray(units) || units.length === 0) {
    return;
  }
  for (const unit of units.slice(0, 6)) {
    const item = document.createElement("div");
    item.className = "preview-item";
    const meta = document.createElement("div");
    meta.className = "preview-meta";
    const roleTag = unit.unit_kind === "POST_BODY" ? "已锁定主帖" : unit.is_op ? "帖主回复" : "评论";
    meta.textContent = `[${roleTag}] ${unit.author_label}`;
    const text = document.createElement("div");
    text.className = "preview-text";
    text.textContent = unit.clean_text || unit.raw_text || "";
    item.appendChild(meta);
    item.appendChild(text);
    previewListEl.appendChild(item);
  }
}

function updateCaptureButtonState() {
  if (isRunning) {
    captureBtn.disabled = false;
    captureBtn.textContent = "停止自动采集";
    captureBtn.className = "btn-primary stop";
    return;
  }
  captureBtn.className = "btn-primary";
  captureBtn.textContent = "一键自动采集并推送";
  captureBtn.disabled = !canCapturePage || !accountSelect.value;
}

function renderLiveState(state) {
  if (!state) {
    return;
  }
  const phase = state.phase || "IDLE";
  isRunning = phase === "LOCATING_ROOT" || phase === "SCROLLING" || phase === "PUSHING";
  setPhasePill(phase);
  if (state.platform) {
    platformBadge.textContent = state.platform;
  }
  if (state.title) {
    postTitleEl.textContent = state.title;
  }

  const maxC = Math.max(1, Number(state.maxComments || 60));
  const curC = Number(state.commentCount || 0);
  const pushedBatches = Number(state.pushedBatches || 0);
  const bodyLabel = state.rootLocked ? "主帖已锁定" : "定位主帖中";
  const modeLabel = state.pushMode === "ONE_SHOT" ? "一次性推送" : "增量流式推送";
  postStatsEl.textContent = `${bodyLabel} · 已采集评论 ${curC} / ${maxC} 条 · ${modeLabel}（已推送 ${pushedBatches} 批）`;

  if (isRunning || phase === "DONE") {
    progressWrap.className = "progress-wrap";
    const pct =
      phase === "DONE" ? 100 : Math.min(95, Math.max(10, Math.round((curC / maxC) * 100)));
    progressFill.style.width = `${pct}%`;
  } else {
    progressWrap.className = "progress-wrap hidden";
  }

  renderPreviewUnits(state.previewUnits);

  if (phase === "DONE") {
    showAlert("ok", state.message || "自动采集与推送完成。");
  } else if (phase === "ERROR") {
    showAlert("err", state.message || state.error || "自动采集失败。");
  } else if (isRunning) {
    showAlert("info", state.message || "正在自动采集，可关闭本弹窗后台继续执行…");
  }

  updateCaptureButtonState();
}

async function ensureContentScriptInjected(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["extractors.js"],
  });
}

async function probeActiveTab() {
  clearAlert();
  platformBadge.textContent = "检测中…";
  canCapturePage = false;
  updateCaptureButtonState();

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== "number") {
      showAlert("err", "未找到当前活动标签页。");
      return;
    }
    activeTabId = tab.id;
    const tabUrl = tab.url || "";
    if (!tabUrl.startsWith("http://") && !tabUrl.startsWith("https://")) {
      platformBadge.textContent = "不支持页面";
      postTitleEl.textContent = "请在已打开的社媒帖子网页中点击插件";
      showAlert("err", "仅支持在 http:// 或 https:// 社媒帖子页面采集。");
      return;
    }

    await ensureContentScriptInjected(activeTabId);

    // First check if a capture session is already running or finished on this tab for the same URL
    const bgStateResp = await chrome.runtime.sendMessage({
      type: "PCR_GET_TAB_STATE",
      tabId: activeTabId,
    });
    if (bgStateResp?.state && bgStateResp.state.sourceUrl === tabUrl) {
      canCapturePage = true;
      renderLiveState(bgStateResp.state);
      return;
    }

    const probeResults = await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: () => window.__PCR_CAPTURE_CONTROLLER__?.probe() ?? null,
    });
    const probe = probeResults?.[0]?.result ?? null;
    if (!probe) {
      showAlert("err", "当前页面暂无法注入采集器。");
      return;
    }

    canCapturePage = true;
    platformBadge.textContent = probe.platform || "网页";
    postTitleEl.textContent = probe.titlePreview || tab.title || tabUrl;
    cacheDomainSelect.value = probe.default_cache_domain === "PUBLIC" ? "PUBLIC" : "PRIVATE";

    if (probe.lastState) {
      renderLiveState(probe.lastState);
      return;
    }

    setPhasePill("IDLE");
    postStatsEl.textContent = probe.rootCurrentlyVisible
      ? `主帖在视口内（首屏可见 ${probe.visibleCommentCount} 条评论）· 点击开始后将自动下滑抓取后续评论`
      : "当前视口位于评论区 · 点击开始后将自动回顶锁定主帖，再下滑抓取完整评论";
    updateCaptureButtonState();
  } catch (err) {
    showAlert("err", `页面检测失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function loadAccountsAndPrefs() {
  const saved = await chrome.storage.local.get([
    STORAGE_KEY_BFF_URL,
    STORAGE_KEY_ACCOUNT_ID,
    STORAGE_KEY_PUSH_MODE,
    STORAGE_KEY_MAX_COMMENTS,
  ]);
  if (typeof saved[STORAGE_KEY_BFF_URL] === "string" && saved[STORAGE_KEY_BFF_URL].trim()) {
    bffUrlInput.value = saved[STORAGE_KEY_BFF_URL].trim();
  }
  if (saved[STORAGE_KEY_PUSH_MODE] === "ONE_SHOT" || saved[STORAGE_KEY_PUSH_MODE] === "INCREMENTAL") {
    pushModeSelect.value = saved[STORAGE_KEY_PUSH_MODE];
  }
  if (saved[STORAGE_KEY_MAX_COMMENTS]) {
    maxCommentsSelect.value = String(saved[STORAGE_KEY_MAX_COMMENTS]);
  }

  const preferredAccountId = saved[STORAGE_KEY_ACCOUNT_ID] || "usr_test_bench";
  const baseUrl = getBffBaseUrl();

  try {
    const resp = await fetch(`${baseUrl}/v2/ops/users`);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const payload = await resp.json();
    const users = Array.isArray(payload.users) ? payload.users : [];
    accountSelect.innerHTML = "";
    for (const user of users) {
      const opt = document.createElement("option");
      opt.value = user.account_id;
      opt.textContent = `${user.username} (${user.email})`;
      if (user.account_id === preferredAccountId) {
        opt.selected = true;
      }
      accountSelect.appendChild(opt);
    }
    if (users.length === 0) {
      showAlert("err", "测试台架暂无注册账号，请先在测试台架中创建账号。");
    }
    updateCaptureButtonState();
  } catch {
    accountSelect.innerHTML = "";
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "未连接到测试台架网关";
    accountSelect.appendChild(opt);
    showAlert("err", `无法连接本机测试台架网关 ${baseUrl}，请确认已运行 make workbench。`);
    updateCaptureButtonState();
  }
}

async function handleCaptureClick() {
  if (typeof activeTabId !== "number") {
    return;
  }

  if (isRunning) {
    await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: () => window.__PCR_CAPTURE_CONTROLLER__?.stop(),
    });
    return;
  }

  const baseUrl = getBffBaseUrl();
  const accountId = accountSelect.value;
  if (!accountId) {
    showAlert("err", "请先选择推送的目标测试账号。");
    return;
  }

  const pushMode = pushModeSelect.value === "ONE_SHOT" ? "ONE_SHOT" : "INCREMENTAL";
  const maxComments = Number.parseInt(maxCommentsSelect.value, 10) || 60;
  const cacheDomain = cacheDomainSelect.value === "PUBLIC" ? "PUBLIC" : "PRIVATE";

  await chrome.storage.local.set({
    [STORAGE_KEY_BFF_URL]: baseUrl,
    [STORAGE_KEY_ACCOUNT_ID]: accountId,
    [STORAGE_KEY_PUSH_MODE]: pushMode,
    [STORAGE_KEY_MAX_COMMENTS]: maxComments,
  });

  clearAlert();
  await ensureContentScriptInjected(activeTabId);

  await chrome.scripting.executeScript({
    target: { tabId: activeTabId },
    func: (cfg) => {
      void window.__PCR_CAPTURE_CONTROLLER__?.start(cfg);
    },
    args: [{ bffUrl: baseUrl, accountId, pushMode, maxComments, cacheDomain }],
  });

  startPollingState();
}

function startPollingState() {
  if (pollTimerId !== null) {
    return;
  }
  pollTimerId = window.setInterval(async () => {
    if (typeof activeTabId !== "number") {
      return;
    }
    try {
      const resp = await chrome.runtime.sendMessage({
        type: "PCR_GET_TAB_STATE",
        tabId: activeTabId,
      });
      if (resp?.state) {
        renderLiveState(resp.state);
        if (resp.state.phase === "DONE" || resp.state.phase === "ERROR") {
          window.clearInterval(pollTimerId);
          pollTimerId = null;
        }
      }
    } catch {
      // ignore transient runtime disconnect
    }
  }, 450);
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "PCR_STATUS_UPDATE" && msg.state) {
    const fromTabId = typeof msg.tabId === "number" ? msg.tabId : sender?.tab?.id;
    if (typeof activeTabId === "number" && typeof fromTabId === "number" && fromTabId !== activeTabId) {
      return;
    }
    renderLiveState(msg.state);
  }
});

bffUrlInput.addEventListener("change", () => {
  void loadAccountsAndPrefs();
});

captureBtn.addEventListener("click", () => {
  void handleCaptureClick();
});

void Promise.all([loadAccountsAndPrefs(), probeActiveTab()]).then(() => {
  if (isRunning) {
    startPollingState();
  }
});
