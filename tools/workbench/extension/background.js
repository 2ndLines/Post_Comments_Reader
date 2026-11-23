const tabStates = new Map();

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
  const bffUrl = String(msg.bffUrl || "http://127.0.0.1:8787")
    .trim()
    .replace(/\/+$/, "");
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") {
    return false;
  }

  if (msg.type === "PCR_PUSH_BATCH") {
    void handlePushBatch(msg).then((res) => sendResponse(res));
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
