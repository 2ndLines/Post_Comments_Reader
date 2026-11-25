const DEFAULT_BFF_URL = "http://127.0.0.1:8787";
const DEFAULT_ADMIN_URL = "http://127.0.0.1:8791";
const WORKBENCH_WEB_URL = "http://127.0.0.1:5179/?tab=accounts";
const ADMIN_PRESET_DEMOS_URL = "http://127.0.0.1:5178/business/preset-demos";
const RANDOM_COMMENTS_MODE = "RANDOM_10_30";

const STORAGE_KEY_BFF_URL = "pcr_workbench_bff_url";
const STORAGE_KEY_ACCOUNT_ID = "pcr_workbench_account_id";
const STORAGE_KEY_PUSH_MODE = "pcr_workbench_push_mode";
const STORAGE_KEY_MAX_COMMENTS = "pcr_workbench_max_comments_v2";
const STORAGE_KEY_TARGET_MODE = "pcr_capture_target_mode_v1";
const STORAGE_KEY_ADMIN_URL = "pcr_admin_console_url_v1";
const STORAGE_KEY_ADMIN_ID = "pcr_admin_console_id_v1";
const STORAGE_KEY_ADMIN_AUTO_SUMMARIZE = "pcr_admin_auto_summarize_v1";

const platformBadge = document.getElementById("platform-badge");
const phasePill = document.getElementById("phase-pill");
const alertBox = document.getElementById("alert-box");
const postTitleEl = document.getElementById("post-title");
const postStatsEl = document.getElementById("post-stats");
const progressWrap = document.getElementById("progress-wrap");
const progressFill = document.getElementById("progress-fill");
const previewListEl = document.getElementById("preview-list");

const targetModeSelect = document.getElementById("target-mode-select");
const workbenchTargetSection = document.getElementById("workbench-target-section");
const adminTargetSection = document.getElementById("admin-target-section");

const accountSelect = document.getElementById("account-select");
const pushModeSelect = document.getElementById("push-mode-select");
const maxCommentsSelect = document.getElementById("max-comments-select");
const cacheDomainSelect = document.getElementById("cache-domain-select");
const bffUrlInput = document.getElementById("bff-url-input");

const adminUrlInput = document.getElementById("admin-url-input");
const adminSessionBar = document.getElementById("admin-session-bar");
const adminSessionLabel = document.getElementById("admin-session-label");
const adminLogoutBtn = document.getElementById("admin-logout-btn");
const adminLoginBox = document.getElementById("admin-login-box");
const adminIdInput = document.getElementById("admin-id-input");
const adminPasswordInput = document.getElementById("admin-password-input");
const adminMfaInput = document.getElementById("admin-mfa-input");
const adminLoginBtn = document.getElementById("admin-login-btn");
const adminAutoSummarizeCheckbox = document.getElementById("admin-auto-summarize-checkbox");
const adminPublicConfirmCheckbox = document.getElementById("admin-public-confirm-checkbox");

const captureBtn = document.getElementById("capture-btn");
const openWorkbenchLink = document.getElementById("open-workbench-link");

let activeTabId = null;
let canCapturePage = false;
let isRunning = false;
let pollTimerId = null;
let adminSession = null;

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

function getAdminBaseUrl() {
  return (adminUrlInput.value || DEFAULT_ADMIN_URL).trim().replace(/\/+$/, "");
}

function getTargetMode() {
  return targetModeSelect.value === "ADMIN_SAMPLE_DRAFT" ? "ADMIN_SAMPLE_DRAFT" : "WORKBENCH_USER";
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

function renderAdminSessionUI() {
  if (adminSession && adminSession.profile) {
    const p = adminSession.profile;
    adminSessionLabel.textContent = `${p.display_name || p.admin_id} · ${p.bound_region} · OPERATIONS`;
    adminSessionBar.classList.remove("hidden");
    adminLoginBox.classList.add("hidden");
  } else {
    adminSessionBar.classList.add("hidden");
    adminLoginBox.classList.remove("hidden");
  }
  updateCaptureButtonState();
}

function renderTargetModeUI() {
  const isAdminDraft = getTargetMode() === "ADMIN_SAMPLE_DRAFT";
  if (isAdminDraft) {
    workbenchTargetSection.classList.add("hidden");
    adminTargetSection.classList.remove("hidden");
    openWorkbenchLink.href = ADMIN_PRESET_DEMOS_URL;
    openWorkbenchLink.textContent = "打开管理后台";
  } else {
    workbenchTargetSection.classList.remove("hidden");
    adminTargetSection.classList.add("hidden");
    openWorkbenchLink.href = WORKBENCH_WEB_URL;
    openWorkbenchLink.textContent = "打开测试台架";
  }
  updateCaptureButtonState();
}

function updateCaptureButtonState() {
  if (isRunning) {
    captureBtn.disabled = false;
    captureBtn.textContent = "停止自动采集";
    captureBtn.className = "btn-primary stop";
    return;
  }
  captureBtn.className = "btn-primary";
  if (getTargetMode() === "ADMIN_SAMPLE_DRAFT") {
    captureBtn.textContent = "采集并推送样帖草稿";
    captureBtn.disabled =
      !canCapturePage || !adminSession || !adminPublicConfirmCheckbox.checked;
    return;
  }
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

  const maxC = Math.max(1, Number(state.maxComments || 30));
  const curC = Number(state.commentCount || 0);
  const pushedBatches = Number(state.pushedBatches || 0);
  const bodyLabel = state.rootLocked ? "主帖已锁定" : "定位主帖中";
  const limitLabel = state.isRandomLimit ? `随机目标 ${maxC} 条` : `上限 ${maxC} 条`;
  const modeLabel =
    state.targetMode === "ADMIN_SAMPLE_DRAFT"
      ? "管理后台样帖草稿"
      : state.pushMode === "ONE_SHOT"
        ? "一次性推送"
        : "增量流式推送";
  postStatsEl.textContent = `${bodyLabel} · 已采集评论 ${curC} / ${limitLabel} · ${modeLabel}（已推送 ${pushedBatches} 批）`;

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
    files: ["site_extractors_p0.js", "extractors.js"],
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
    if (probe.platformKey === "X") {
      showAlert(
        "warn",
        "风险提示：X 平台对登录态自动采集风控严格，请低频使用且勿用主力账号。当前默认启用随机 10–30 条与按阅读速度降频停顿。",
      );
    }
    postStatsEl.textContent = probe.rootCurrentlyVisible
      ? `主帖在视口内（首屏可见 ${probe.visibleCommentCount} 条评论）· 点击开始后将按阅读速度降频下滑采集`
      : "当前视口位于评论区 · 点击开始后将先回顶锁定主帖，再按阅读速度降频下滑采集";
    updateCaptureButtonState();
  } catch (err) {
    showAlert("err", `页面检测失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function refreshAdminSession() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: "PCR_ADMIN_GET_SESSION" });
    adminSession = resp?.session || null;
  } catch {
    adminSession = null;
  }
  renderAdminSessionUI();
}

async function loadAccountsAndPrefs() {
  const saved = await chrome.storage.local.get([
    STORAGE_KEY_BFF_URL,
    STORAGE_KEY_ACCOUNT_ID,
    STORAGE_KEY_PUSH_MODE,
    STORAGE_KEY_MAX_COMMENTS,
    STORAGE_KEY_TARGET_MODE,
    STORAGE_KEY_ADMIN_URL,
    STORAGE_KEY_ADMIN_ID,
    STORAGE_KEY_ADMIN_AUTO_SUMMARIZE,
  ]);
  if (typeof saved[STORAGE_KEY_BFF_URL] === "string" && saved[STORAGE_KEY_BFF_URL].trim()) {
    bffUrlInput.value = saved[STORAGE_KEY_BFF_URL].trim();
  }
  if (typeof saved[STORAGE_KEY_ADMIN_URL] === "string" && saved[STORAGE_KEY_ADMIN_URL].trim()) {
    adminUrlInput.value = saved[STORAGE_KEY_ADMIN_URL].trim();
  }
  if (typeof saved[STORAGE_KEY_ADMIN_ID] === "string" && saved[STORAGE_KEY_ADMIN_ID].trim()) {
    adminIdInput.value = saved[STORAGE_KEY_ADMIN_ID].trim();
  }
  if (typeof saved[STORAGE_KEY_ADMIN_AUTO_SUMMARIZE] === "boolean") {
    adminAutoSummarizeCheckbox.checked = saved[STORAGE_KEY_ADMIN_AUTO_SUMMARIZE];
  }
  if (saved[STORAGE_KEY_TARGET_MODE] === "ADMIN_SAMPLE_DRAFT") {
    targetModeSelect.value = "ADMIN_SAMPLE_DRAFT";
  } else {
    targetModeSelect.value = "WORKBENCH_USER";
  }
  if (saved[STORAGE_KEY_PUSH_MODE] === "ONE_SHOT" || saved[STORAGE_KEY_PUSH_MODE] === "INCREMENTAL") {
    pushModeSelect.value = saved[STORAGE_KEY_PUSH_MODE];
  }
  if (saved[STORAGE_KEY_MAX_COMMENTS]) {
    const savedLimit = String(saved[STORAGE_KEY_MAX_COMMENTS]);
    const hasOption = Array.from(maxCommentsSelect.options).some((opt) => opt.value === savedLimit);
    maxCommentsSelect.value = hasOption ? savedLimit : RANDOM_COMMENTS_MODE;
  } else {
    maxCommentsSelect.value = RANDOM_COMMENTS_MODE;
  }

  renderTargetModeUI();
  await refreshAdminSession();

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
    if (users.length === 0 && getTargetMode() === "WORKBENCH_USER") {
      showAlert("err", "测试台架暂无注册账号，请先在测试台架中创建账号。");
    }
    updateCaptureButtonState();
  } catch {
    accountSelect.innerHTML = "";
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "未连接到测试台架网关";
    accountSelect.appendChild(opt);
    if (getTargetMode() === "WORKBENCH_USER") {
      showAlert("err", `无法连接本机测试台架网关 ${baseUrl}，请确认已运行 make workbench。`);
    }
    updateCaptureButtonState();
  }
}

async function handleAdminLoginClick() {
  const adminUrl = getAdminBaseUrl();
  const adminId = adminIdInput.value.trim();
  const password = adminPasswordInput.value;
  const mfaCode = adminMfaInput.value.trim();

  adminLoginBtn.disabled = true;
  adminLoginBtn.textContent = "登录中…";
  clearAlert();

  try {
    const resp = await chrome.runtime.sendMessage({
      type: "PCR_ADMIN_LOGIN",
      adminUrl,
      adminId,
      password,
      mfaCode,
    });
    if (!resp || !resp.ok) {
      showAlert("err", resp?.error || "管理后台登录失败。");
      return;
    }
    adminSession = resp.session;
    adminPasswordInput.value = "";
    adminMfaInput.value = "";
    await chrome.storage.local.set({
      [STORAGE_KEY_ADMIN_URL]: adminUrl,
      [STORAGE_KEY_ADMIN_ID]: adminId,
    });
    renderAdminSessionUI();
    showAlert("ok", `已登录管理后台运营账号（${adminSession.profile.display_name} · ${adminSession.profile.bound_region}）。`);
  } catch (err) {
    showAlert("err", `管理后台登录异常：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    adminLoginBtn.disabled = false;
    adminLoginBtn.textContent = "登录";
  }
}

async function handleAdminLogoutClick() {
  adminLogoutBtn.disabled = true;
  try {
    await chrome.runtime.sendMessage({
      type: "PCR_ADMIN_LOGOUT",
      adminUrl: getAdminBaseUrl(),
    });
    adminSession = null;
    renderAdminSessionUI();
    showAlert("info", "已退出管理后台会话。");
  } finally {
    adminLogoutBtn.disabled = false;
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

  const targetMode = getTargetMode();
  const rawMaxSelection = maxCommentsSelect.value || RANDOM_COMMENTS_MODE;
  const maxComments =
    rawMaxSelection === RANDOM_COMMENTS_MODE
      ? RANDOM_COMMENTS_MODE
      : Number.parseInt(rawMaxSelection, 10) || RANDOM_COMMENTS_MODE;

  if (targetMode === "ADMIN_SAMPLE_DRAFT") {
    if (!adminSession) {
      showAlert("err", "请先登录具有 OPERATIONS 角色的管理后台账号。");
      return;
    }
    if (!adminPublicConfirmCheckbox.checked) {
      showAlert("err", "请先勾选确认当前页面为公开可分发内容。");
      return;
    }
    const adminUrl = getAdminBaseUrl();
    const autoSummarize = adminAutoSummarizeCheckbox.checked;
    await chrome.storage.local.set({
      [STORAGE_KEY_TARGET_MODE]: targetMode,
      [STORAGE_KEY_ADMIN_URL]: adminUrl,
      [STORAGE_KEY_MAX_COMMENTS]: maxComments,
      [STORAGE_KEY_ADMIN_AUTO_SUMMARIZE]: autoSummarize,
    });

    clearAlert();
    await ensureContentScriptInjected(activeTabId);
    await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: (cfg) => {
        void window.__PCR_CAPTURE_CONTROLLER__?.start(cfg);
      },
      args: [{ targetMode, adminUrl, maxComments, autoSummarize }],
    });
    startPollingState();
    return;
  }

  const baseUrl = getBffBaseUrl();
  const accountId = accountSelect.value;
  if (!accountId) {
    showAlert("err", "请先选择推送的目标测试账号。");
    return;
  }

  const pushMode = pushModeSelect.value === "ONE_SHOT" ? "ONE_SHOT" : "INCREMENTAL";
  const cacheDomain = cacheDomainSelect.value === "PUBLIC" ? "PUBLIC" : "PRIVATE";

  await chrome.storage.local.set({
    [STORAGE_KEY_TARGET_MODE]: targetMode,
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
    args: [{ targetMode, bffUrl: baseUrl, accountId, pushMode, maxComments, cacheDomain }],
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

targetModeSelect.addEventListener("change", () => {
  void chrome.storage.local.set({ [STORAGE_KEY_TARGET_MODE]: getTargetMode() });
  clearAlert();
  renderTargetModeUI();
});

bffUrlInput.addEventListener("change", () => {
  void loadAccountsAndPrefs();
});

adminPublicConfirmCheckbox.addEventListener("change", () => {
  updateCaptureButtonState();
});

adminLoginBtn.addEventListener("click", () => {
  void handleAdminLoginClick();
});

adminLogoutBtn.addEventListener("click", () => {
  void handleAdminLogoutClick();
});

captureBtn.addEventListener("click", () => {
  void handleCaptureClick();
});

void Promise.all([loadAccountsAndPrefs(), probeActiveTab()]).then(() => {
  if (isRunning) {
    startPollingState();
  }
});
