const tabStates = new Map();
const ADMIN_SESSION_STORAGE_KEY = "pcr_admin_console_session_v1";
const DEFAULT_BFF_URL = "http://127.0.0.1:8787";
const DEFAULT_ADMIN_URL = "http://127.0.0.1:8791";

function getSessionStore() {
  return chrome.storage?.session || chrome.storage?.local;
}

async function loadAdminSession() {
  const store = getSessionStore();
  if (!store) {
    return null;
  }
  const data = await store.get([ADMIN_SESSION_STORAGE_KEY]);
  const session = data?.[ADMIN_SESSION_STORAGE_KEY] || null;
  if (!session || typeof session !== "object") {
    return null;
  }
  if (
    typeof session.expiresAtEpochMs === "number" &&
    session.expiresAtEpochMs <= Date.now() + 10_000
  ) {
    await store.remove([ADMIN_SESSION_STORAGE_KEY]);
    return null;
  }
  return session;
}

async function saveAdminSession(session) {
  const store = getSessionStore();
  if (!store) {
    return;
  }
  await store.set({ [ADMIN_SESSION_STORAGE_KEY]: session });
}

async function clearAdminSession() {
  const store = getSessionStore();
  if (!store) {
    return;
  }
  await store.remove([ADMIN_SESSION_STORAGE_KEY]);
}

function toPublicSessionSummary(session) {
  if (!session) {
    return null;
  }
  return {
    adminUrl: session.adminUrl,
    expiresAtEpochMs: session.expiresAtEpochMs,
    profile: session.profile,
  };
}

function normalizeBaseUrl(rawUrl, fallback) {
  return String(rawUrl || fallback)
    .trim()
    .replace(/\/+$/, "");
}

function generateIdempotencyKey() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `ext_draft_${Date.now()}_${hex}`.slice(0, 64);
}

function updateActionBadge(tabId, state) {
  if (typeof tabId !== "number" || !state) {
    return;
  }
  const phase = state.phase || "IDLE";
  if (phase === "LOCATING_ROOT" || phase === "SCROLLING" || phase === "PUSHING") {
    const count = Number(state.commentCount || 0);
    void chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : "…" });
    void chrome.action.setBadgeBackgroundColor({ tabId, color: "#0071e3" });
    return;
  }
  if (phase === "DONE") {
    void chrome.action.setBadgeText({ tabId, text: "OK" });
    void chrome.action.setBadgeBackgroundColor({ tabId, color: "#15803d" });
    return;
  }
  if (phase === "ERROR") {
    void chrome.action.setBadgeText({ tabId, text: "!" });
    void chrome.action.setBadgeBackgroundColor({ tabId, color: "#b91c1c" });
    return;
  }
  void chrome.action.setBadgeText({ tabId, text: "" });
}

async function handlePushBatch(msg) {
  const bffUrl = normalizeBaseUrl(msg.bffUrl, DEFAULT_BFF_URL);
  const accountId = String(msg.accountId || "").trim();
  if (!accountId) {
    return { ok: false, error: "未指定目标测试账号" };
  }
  try {
    const resp = await fetch(
      `${bffUrl}/v2/ops/users/${encodeURIComponent(accountId)}/posts/ingest-extracted`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(msg.payload),
      },
    );
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return { ok: false, error: data.message || `HTTP ${resp.status}` };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function handleAdminLogin(msg) {
  const adminUrl = normalizeBaseUrl(msg.adminUrl, DEFAULT_ADMIN_URL);
  const adminId = String(msg.adminId || "").trim();
  const password = String(msg.password || "");
  const mfaCode = String(msg.mfaCode || "").trim();

  if (adminId.length < 3) {
    return { ok: false, error: "请输入有效的运营管理员账号 ID。" };
  }
  if (password.length < 6) {
    return { ok: false, error: "请输入至少 6 位管理员密码。" };
  }
  if (!/^\d{6}$/.test(mfaCode) || mfaCode === "000000") {
    return { ok: false, error: "请输入有效的 6 位数字 MFA 验证码（非 000000）。" };
  }

  try {
    const resp = await fetch(`${adminUrl}/admin/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        admin_id: adminId,
        password,
        mfa_code: mfaCode,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        error: data.message || `管理后台登录失败（HTTP ${resp.status}）`,
      };
    }

    const roles = Array.isArray(data?.profile?.roles) ? data.profile.roles : [];
    if (!roles.includes("OPERATIONS")) {
      return {
        ok: false,
        error: `当前账号（${roles.join(", ") || "无角色"}）不具备 OPERATIONS 角色，无法导入预置样帖草稿。请使用运营角色账号（如 adm_ops_chen）。`,
      };
    }

    const session = {
      adminUrl,
      accessToken: String(data.access_token || ""),
      csrfToken: String(data.csrf_token || ""),
      expiresAtEpochMs: Number(data.expires_at_epoch_ms || Date.now() + 3600_000),
      profile: data.profile,
    };
    await saveAdminSession(session);
    return { ok: true, session: toPublicSessionSummary(session) };
  } catch (err) {
    return {
      ok: false,
      error: `无法连接管理后台服务 ${adminUrl}（请确认已运行 make dev-admin）：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function handleAdminLogout(msg) {
  const session = await loadAdminSession();
  await clearAdminSession();
  if (!session) {
    return { ok: true };
  }
  const adminUrl = normalizeBaseUrl(msg.adminUrl || session.adminUrl, DEFAULT_ADMIN_URL);
  try {
    await fetch(`${adminUrl}/admin/v1/auth/logout`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        "X-Admin-Region": session.profile.bound_region,
        "X-Admin-CSRF": session.csrfToken,
      },
    });
  } catch {
    // Best-effort server revocation; local session is already cleared.
  }
  return { ok: true };
}

function mapUnitsToAdminDraftSchema(rawUnits) {
  const mapped = [];
  for (const unit of Array.isArray(rawUnits) ? rawUnits : []) {
    const cleanText = String(unit?.clean_text || unit?.raw_text || "").trim().slice(0, 16_000);
    if (!cleanText) {
      continue;
    }
    const kind =
      unit?.unit_kind === "POST_BODY" || unit?.unit_kind === "VIDEO_TRANSCRIPT"
        ? unit.unit_kind
        : "COMMENT";
    const authorId = String(unit?.author_label || unit?.author_id || "匿名用户")
      .trim()
      .slice(0, 128) || "匿名用户";
    const parentId =
      typeof unit?.parent_id === "string" && unit.parent_id.trim().length > 0
        ? unit.parent_id.trim().slice(0, 128)
        : null;
    mapped.push({
      unit_kind: kind,
      author_id: authorId,
      parent_id: parentId,
      clean_text: cleanText,
    });
    if (mapped.length >= 200) {
      break;
    }
  }
  return mapped;
}

async function handlePushAdminDraft(msg) {
  const session = await loadAdminSession();
  if (!session || !session.accessToken || !session.csrfToken || !session.profile?.bound_region) {
    return {
      ok: false,
      error: "管理后台未登录或会话已过期，请在插件弹窗中重新登录运营账号（OPERATIONS）。",
    };
  }

  const adminUrl = normalizeBaseUrl(msg.adminUrl || session.adminUrl, DEFAULT_ADMIN_URL);
  const rawPayload = msg.payload || {};
  const units = mapUnitsToAdminDraftSchema(rawPayload.units);
  if (units.length === 0) {
    return { ok: false, error: "未提取到有效正文或评论内容，无法创建草稿。" };
  }

  const title = String(rawPayload.title || "未命名样帖草稿").trim().slice(0, 300) || "未命名样帖草稿";
  const postBodyUnits = Array.isArray(rawPayload.units)
    ? rawPayload.units.filter((u) => u?.unit_kind === "POST_BODY")
    : [];
  const hasVideo = postBodyUnits.some((u) => Boolean(u?.has_video));
  const hasImage = postBodyUnits.some((u) => Boolean(u?.has_image));
  const mediaKind = hasVideo ? "VIDEO" : hasImage ? "IMAGE" : "NONE";
  const body = {
    mode: "structured",
    region: session.profile.bound_region,
    title,
    media_kind: mediaKind,
    auto_summarize: Boolean(rawPayload.auto_summarize),
    units,
  };
  if (typeof rawPayload.source_url === "string" && /^https?:\/\//i.test(rawPayload.source_url)) {
    body.source_url = rawPayload.source_url.slice(0, 2048);
  }

  try {
    const resp = await fetch(`${adminUrl}/admin/v1/operations/recommended-feed/import`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.accessToken}`,
        "X-Admin-Region": session.profile.bound_region,
        "X-Admin-CSRF": session.csrfToken,
        "X-Idempotency-Key": generateIdempotencyKey(),
      },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) {
      await clearAdminSession();
      return {
        ok: false,
        error: `管理后台登录会话已失效（${data.error_code || "401"}），请重新登录后重试。`,
      };
    }
    if (!resp.ok) {
      return {
        ok: false,
        error: data.message || `导入预置样帖草稿失败（HTTP ${resp.status}）`,
      };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: `无法连接管理后台服务 ${adminUrl}：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") {
    return false;
  }

  if (msg.type === "PCR_PUSH_BATCH") {
    void handlePushBatch(msg).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === "PCR_ADMIN_LOGIN") {
    void handleAdminLogin(msg).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === "PCR_ADMIN_LOGOUT") {
    void handleAdminLogout(msg).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === "PCR_ADMIN_GET_SESSION") {
    void loadAdminSession().then((session) =>
      sendResponse({ ok: true, session: toPublicSessionSummary(session) }),
    );
    return true;
  }

  if (msg.type === "PCR_PUSH_ADMIN_DRAFT") {
    void handlePushAdminDraft(msg).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === "PCR_STATUS_UPDATE") {
    const tabId = typeof msg.tabId === "number" ? msg.tabId : sender.tab?.id;
    if (typeof tabId === "number" && msg.state) {
      const enriched = {
        ...msg.state,
        tabId,
        updatedAtMs: Date.now(),
      };
      tabStates.set(tabId, enriched);
      updateActionBadge(tabId, enriched);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "PCR_GET_TAB_STATE") {
    const tabId = typeof msg.tabId === "number" ? msg.tabId : sender.tab?.id;
    sendResponse({ ok: true, state: typeof tabId === "number" ? tabStates.get(tabId) || null : null });
    return false;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    tabStates.delete(tabId);
    void chrome.action.setBadgeText({ tabId, text: "" });
  }
});
