(() => {
  if (window.__PCR_CAPTURE_CONTROLLER__) {
    return;
  }

  const ZERO_WIDTH_RE = /\u200B|\u200C|\u200D|\uFEFF/g;
  const DEFAULT_MAX_COMMENTS = 60;
  const INCREMENTAL_FLUSH_SIZE = 8;
  const SCROLL_WAIT_MIN_MS = 1200;
  const SCROLL_WAIT_MAX_MS = 2800;
  const EXPAND_EXTRA_MIN_MS = 400;
  const EXPAND_EXTRA_MAX_MS = 850;
  const READING_PAUSE_MIN_MS = 3500;
  const READING_PAUSE_MAX_MS = 6000;
  const READING_PAUSE_EVERY_MIN_STEPS = 4;
  const READING_PAUSE_EVERY_MAX_STEPS = 7;
  const SCROLL_RATIO_MIN = 0.55;
  const SCROLL_RATIO_MAX = 0.85;
  const MAX_STAGNANT_STEPS = 4;
  const MAX_TOTAL_SCROLL_STEPS = 45;

  const RATE_LIMIT_PATTERNS = [
    /rate\s*limit\s*exceeded/i,
    /something\s+went\s+wrong\.\s*try\s+reloading/i,
    /suspicious\s+activity/i,
    /verify\s+your\s+identity/i,
    /please\s+verify\s+you\s+are\s+human/i,
    /too\s+many\s+requests/i,
    /you['’]ve\s+been\s+blocked/i,
    /超过速率限制/,
    /出错了[。.]\s*请尝试重新加载/,
    /验证您的身份/,
    /安全验证/,
    /滑块验证/,
    /访问过于频繁/,
    /操作过于频繁/,
    /请完成验证/,
    /系统检测到异常/,
  ];

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function randomInt(min, max) {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    return Math.floor(Math.random() * (hi - lo + 1)) + lo;
  }

  async function interruptibleSleep(totalMs, shouldCancel) {
    let remaining = Math.max(0, totalMs);
    while (remaining > 0) {
      if (shouldCancel()) {
        return false;
      }
      const slice = Math.min(180, remaining);
      await sleep(slice);
      remaining -= slice;
    }
    return !shouldCancel();
  }

  function cleanText(raw) {
    if (!raw || typeof raw !== "string") {
      return "";
    }
    return raw
      .replace(ZERO_WIDTH_RE, "")
      .replace(/^\s*(?:Show translation|Translate post|显示翻译|翻译帖子)\s*$/gim, "")
      .replace(/[ \t\r\f\v]+/g, " ")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function parseIsoMs(raw) {
    if (!raw) {
      return 0;
    }
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  }

  function offsetHours(itemMs, rootMs) {
    if (!itemMs || !rootMs || itemMs <= rootMs) {
      return 0;
    }
    return Number(((itemMs - rootMs) / 3_600_000).toFixed(2));
  }

  function detectPlatformKey() {
    const host = window.location.hostname.toLowerCase();
    if (
      host === "x.com" ||
      host.endsWith(".x.com") ||
      host === "twitter.com" ||
      host.endsWith(".twitter.com")
    ) {
      return "X";
    }
    if (host === "reddit.com" || host.endsWith(".reddit.com")) {
      return "REDDIT";
    }
    if (host.includes("xiaohongshu.com")) {
      return "XHS";
    }
    if (host.includes("zhihu.com")) {
      return "ZHIHU";
    }
    return "GENERIC";
  }

  function platformLabel(key) {
    if (key === "X") return "X / Twitter";
    if (key === "REDDIT") return "Reddit";
    if (key === "XHS") return "小红书";
    if (key === "ZHIHU") return "知乎";
    return "通用网页";
  }

  // ---------- X (Twitter) Virtualized DOM Helpers ----------

  function getXTargetStatusId() {
    const m = /\/status\/(\d+)/.exec(window.location.pathname);
    return m ? m[1] : "";
  }

  function isInsideQuotedTweet(el, article) {
    let cur = el ? el.parentElement : null;
    while (cur && cur !== article) {
      if (
        cur.getAttribute("role") === "link" &&
        cur.querySelector('[data-testid="User-Name"]')
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isXAdArticle(article) {
    const spans = article.querySelectorAll("span");
    for (const sp of spans) {
      if (sp.closest('[data-testid="tweetText"]')) {
        continue;
      }
      const txt = (sp.textContent || "").trim();
      if (txt === "Ad" || txt === "Promoted" || txt === "广告") {
        return true;
      }
    }
    return false;
  }

  function findXDiscoverMoreTop() {
    const cells = document.querySelectorAll('[data-testid="cellInnerDiv"]');
    for (const cell of cells) {
      if (cell.querySelector('article[data-testid="tweet"]')) {
        continue;
      }
      const txt = cleanText(cell.innerText || "");
      if (
        txt === "Discover more" ||
        txt === "发现更多" ||
        txt.startsWith("Discover more\n") ||
        txt.startsWith("发现更多\n")
      ) {
        return cell.getBoundingClientRect().top;
      }
    }
    return null;
  }

  function extractOwnXTweetId(article, targetStatusId, fallbackIdx) {
    const times = Array.from(article.querySelectorAll("time[datetime]"));
    for (const timeEl of times) {
      if (isInsideQuotedTweet(timeEl, article)) {
        continue;
      }
      const link = timeEl.closest("a[href*='/status/']");
      if (link) {
        const href = link.getAttribute("href") || "";
        const m = /\/status\/(\d+)/.exec(href);
        if (m) {
          return { tweetId: m[1], timeMs: parseIsoMs(timeEl.getAttribute("datetime")) };
        }
      }
    }

    const links = Array.from(article.querySelectorAll("a[href*='/status/']"));
    let firstId = "";
    for (const link of links) {
      if (isInsideQuotedTweet(link, article)) {
        continue;
      }
      const href = link.getAttribute("href") || "";
      const m = /\/status\/(\d+)/.exec(href);
      if (!m) {
        continue;
      }
      if (targetStatusId && m[1] === targetStatusId) {
        const timeEl = times.find((t) => !isInsideQuotedTweet(t, article));
        return {
          tweetId: targetStatusId,
          timeMs: parseIsoMs(timeEl ? timeEl.getAttribute("datetime") : ""),
        };
      }
      if (!firstId) {
        firstId = m[1];
      }
    }

    const ownTimeEl = times.find((t) => !isInsideQuotedTweet(t, article));
    return {
      tweetId: firstId || `dom_${fallbackIdx}`,
      timeMs: parseIsoMs(ownTimeEl ? ownTimeEl.getAttribute("datetime") : ""),
    };
  }

  function parseXArticle(article, targetStatusId, idx) {
    if (isXAdArticle(article)) {
      return null;
    }
    const textEls = Array.from(article.querySelectorAll('[data-testid="tweetText"]'));
    const ownTextEl = textEls.find((el) => !isInsideQuotedTweet(el, article)) || textEls[0] || null;
    const rawText = (ownTextEl ? ownTextEl.innerText : "").trim();
    const cleaned = cleanText(rawText);
    const hasImage = Boolean(
      article.querySelector('[data-testid="tweetPhoto"], [data-testid="videoPlayer"], video'),
    );
    if (!cleaned && !hasImage) {
      return null;
    }

    const userNameEls = Array.from(article.querySelectorAll('[data-testid="User-Name"]'));
    const ownUserEl = userNameEls.find((el) => !isInsideQuotedTweet(el, article)) || userNameEls[0];
    const userLines = (ownUserEl ? ownUserEl.innerText : "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const handleLine = userLines.find((line) => line.startsWith("@")) || "";
    const displayName = userLines.find((line) => !line.startsWith("@") && line !== "·") || "";
    const authorLabel =
      displayName && handleLine
        ? `${displayName} (${handleLine})`
        : handleLine || displayName || "X 用户";

    const { tweetId, timeMs } = extractOwnXTweetId(article, targetStatusId, idx);
    return {
      tweetId,
      handle: handleLine.toLowerCase(),
      authorLabel,
      rawText: rawText || "[仅图片/视频动态]",
      cleanText: cleaned || "[仅图片/视频动态]",
      timeMs,
      hasImage,
    };
  }

  function scanXDom(lockedRootMeta) {
    const targetStatusId = getXTargetStatusId();
    const discoverTop = findXDiscoverMoreTop();
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));

    const parsed = [];
    for (let i = 0; i < articles.length; i += 1) {
      const article = articles[i];
      if (discoverTop !== null && article.getBoundingClientRect().top > discoverTop) {
        continue;
      }
      const item = parseXArticle(article, targetStatusId, i);
      if (item) {
        parsed.push(item);
      }
    }

    let root = null;
    let rootMeta = lockedRootMeta || null;
    let commentSource = [];

    if (!rootMeta) {
      // Strictly match targetStatusId when on a /status/{id} URL — NEVER promote a reply!
      let rootIdx = -1;
      if (targetStatusId) {
        rootIdx = parsed.findIndex((t) => t.tweetId === targetStatusId);
      } else if (parsed.length > 0) {
        rootIdx = 0;
      }

      if (rootIdx >= 0) {
        const r = parsed[rootIdx];
        const rootUnitId = `x_${r.tweetId}`;
        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: r.authorLabel,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: r.rawText.slice(0, 16_000),
          clean_text: r.cleanText.slice(0, 16_000),
          has_image: r.hasImage,
        };
        const firstLine = r.cleanText.split("\n")[0] || document.title || "X 贴文";
        rootMeta = {
          rootUnitId,
          rootTweetId: r.tweetId,
          rootHandle: r.handle,
          rootTimeMs: r.timeMs,
          title: `${r.authorLabel.slice(0, 40)}：${firstLine.slice(0, 60)}`,
        };
        // Only collect replies AFTER the focal tweet (skip parent thread tweets above it)
        commentSource = parsed.slice(rootIdx + 1);
      }
    } else {
      // Root is already locked! Only collect non-root tweets below root (if root still mounted)
      const mountedRootIdx = parsed.findIndex((t) => t.tweetId === rootMeta.rootTweetId);
      commentSource =
        mountedRootIdx >= 0
          ? parsed.slice(mountedRootIdx + 1)
          : parsed.filter((t) => t.tweetId !== rootMeta.rootTweetId);
    }

    const comments = [];
    if (rootMeta) {
      for (const item of commentSource) {
        if (item.tweetId === rootMeta.rootTweetId) {
          continue;
        }
        const isSameOp = Boolean(
          rootMeta.rootHandle && item.handle && rootMeta.rootHandle === item.handle,
        );
        comments.push({
          unit_id: `x_${item.tweetId}`,
          unit_kind: "COMMENT",
          author_label: item.authorLabel,
          is_op: isSameOp,
          parent_id: rootMeta.rootUnitId,
          depth: 1,
          published_offset_hours: offsetHours(item.timeMs, rootMeta.rootTimeMs),
          raw_text: item.rawText.slice(0, 16_000),
          clean_text: item.cleanText.slice(0, 16_000),
          has_image: item.hasImage,
        });
      }
    }

    return {
      root,
      rootMeta,
      comments,
      hitEndBoundary: discoverTop !== null,
    };
  }

  // ---------- Reddit / Xiaohongshu / Zhihu / Generic Scanners ----------

  function scanRedditDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;
    const postEl = document.querySelector("shreddit-post");

    if (!rootMeta && postEl) {
      const title =
        cleanText(postEl.getAttribute("post-title") || "") ||
        cleanText(document.querySelector("h1")?.innerText || "") ||
        document.title;
      const author = cleanText(postEl.getAttribute("author") || "") || "帖主";
      const postId = (postEl.getAttribute("id") || "rd_root").slice(0, 96);
      const bodyEl =
        postEl.querySelector('[slot="text-body"]') ||
        postEl.querySelector('[id$="-post-rtjson-content"]');
      const bodyRaw = (bodyEl ? bodyEl.innerText : "").trim();
      const bodyClean = cleanText(bodyRaw) || title;
      const rootTimeMs = parseIsoMs(postEl.getAttribute("created-timestamp") || "");

      root = {
        unit_id: postId,
        unit_kind: "POST_BODY",
        author_label: author,
        is_op: true,
        parent_id: null,
        depth: 0,
        published_offset_hours: 0,
        raw_text: (bodyRaw ? `${title}\n\n${bodyRaw}` : title).slice(0, 16_000),
        clean_text: (bodyClean !== title ? `${title}\n\n${bodyClean}` : title).slice(0, 16_000),
        has_image: Boolean(postEl.querySelector("img, shreddit-player")),
      };
      rootMeta = {
        rootUnitId: postId,
        rootAuthor: author,
        rootTimeMs,
        title: title.slice(0, 200),
      };
    }

    const comments = [];
    if (rootMeta) {
      const commentEls = Array.from(document.querySelectorAll("shreddit-comment"));
      for (let i = 0; i < commentEls.length; i += 1) {
        const cEl = commentEls[i];
        const contentEl = cEl.querySelector('[slot="comment"]');
        const raw = (contentEl ? contentEl.innerText : "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const cAuthor = cleanText(cEl.getAttribute("author") || "") || "Reddit 用户";
        const depthNum = Number.parseInt(cEl.getAttribute("depth") || "0", 10);
        const depth = Number.isFinite(depthNum) ? Math.min(Math.max(1, depthNum + 1), 4) : 1;
        const cId = (cEl.getAttribute("thingid") || `rd_c_${i + 1}`).slice(0, 96);
        const parentAttr = (cEl.getAttribute("parentid") || rootMeta.rootUnitId).slice(0, 96);
        const timeEl = cEl.querySelector("time[datetime]");
        const cTimeMs = parseIsoMs(timeEl ? timeEl.getAttribute("datetime") : "");

        comments.push({
          unit_id: cId,
          unit_kind: "COMMENT",
          author_label: cAuthor,
          is_op: cAuthor === rootMeta.rootAuthor,
          parent_id: parentAttr,
          depth,
          published_offset_hours: offsetHours(cTimeMs, rootMeta.rootTimeMs),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(contentEl?.querySelector("img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  function scanXiaohongshuDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;
    if (!rootMeta) {
      const titleEl = document.querySelector("#detail-title, .title");
      const descEl = document.querySelector("#detail-desc, .desc");
      if (titleEl || descEl) {
        const title = cleanText(titleEl?.innerText || "") || document.title || "小红书笔记";
        const descRaw = (descEl?.innerText || "").trim();
        const descClean = cleanText(descRaw);
        const author =
          cleanText(
            document.querySelector(".author-wrapper .username, .user-name")?.innerText || "",
          ) || "笔记作者";
        root = {
          unit_id: "xhs_post_0",
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: (descRaw ? `${title}\n\n${descRaw}` : title).slice(0, 16_000),
          clean_text: (descClean ? `${title}\n\n${descClean}` : title).slice(0, 16_000),
          has_image: Boolean(document.querySelector(".swiper-slide img, .note-slider-img")),
        };
        rootMeta = { rootUnitId: "xhs_post_0", rootAuthor: author, title: title.slice(0, 200) };
      }
    }

    const comments = [];
    if (rootMeta) {
      const commentNodes = Array.from(
        document.querySelectorAll(".comment-item, .parent-comment .comment-inner-container"),
      );
      for (let i = 0; i < commentNodes.length; i += 1) {
        const node = commentNodes[i];
        const textNode = node.querySelector(".content .note-text, .content");
        const raw = (textNode ? textNode.innerText : "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const cAuthor =
          cleanText(node.querySelector(".author .name, .user-name")?.innerText || "") || "评论用户";
        const isReply = Boolean(node.closest(".reply-container, .comment-item-sub"));
        const dataId = node.getAttribute("id") || node.getAttribute("data-id") || "";
        const stableId = dataId
          ? `xhs_${dataId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40)}`
          : `xhs_c_${simpleHash(`${cAuthor}:${cleaned.slice(0, 80)}`)}`;
        comments.push({
          unit_id: stableId,
          unit_kind: "COMMENT",
          author_label: cAuthor,
          is_op: cAuthor === rootMeta.rootAuthor,
          parent_id: rootMeta.rootUnitId,
          depth: isReply ? 2 : 1,
          published_offset_hours: Number(((i + 1) * 0.1).toFixed(2)),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(node.querySelector(".comment-picture img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  function scanZhihuDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;
    if (!rootMeta) {
      const titleEl = document.querySelector("h1.QuestionHeader-title, h1.Post-Title, h1");
      const richEl = document.querySelector(".RichContent-inner, .Post-RichTextContainer");
      if (titleEl || richEl) {
        const title = cleanText(titleEl?.innerText || "") || document.title || "知乎讨论";
        const rawBody = (richEl?.innerText || "").trim();
        const cleanBody = cleanText(rawBody) || title;
        const author =
          cleanText(document.querySelector(".AuthorInfo-name")?.innerText || "") || "答主";
        root = {
          unit_id: "zhihu_post_0",
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: rawBody.slice(0, 16_000) || title,
          clean_text: cleanBody.slice(0, 16_000),
          has_image: Boolean(richEl?.querySelector("img")),
        };
        rootMeta = { rootUnitId: "zhihu_post_0", rootAuthor: author, title: title.slice(0, 200) };
      }
    }

    const comments = [];
    if (rootMeta) {
      const commentEls = Array.from(
        document.querySelectorAll('[data-id] .CommentContent, .Comments-container [role="listitem"]'),
      );
      for (let i = 0; i < commentEls.length; i += 1) {
        const node = commentEls[i];
        const raw = (node.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned || cleaned.length < 2) {
          continue;
        }
        const hostId = node.closest("[data-id]")?.getAttribute("data-id") || "";
        const stableId = hostId
          ? `zhihu_${hostId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40)}`
          : `zhihu_c_${simpleHash(cleaned.slice(0, 80))}`;
        comments.push({
          unit_id: stableId,
          unit_kind: "COMMENT",
          author_label: `知乎评论 ${i + 1}`,
          is_op: false,
          parent_id: rootMeta.rootUnitId,
          depth: 1,
          published_offset_hours: Number(((i + 1) * 0.1).toFixed(2)),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(node.querySelector("img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  function scanGenericDom(lockedRootMeta) {
    if (lockedRootMeta) {
      return { root: null, rootMeta: lockedRootMeta, comments: [], hitEndBoundary: true };
    }
    const title =
      cleanText(document.querySelector("h1")?.innerText || "") || document.title || "网页贴文";
    const scope =
      document.querySelector("article") || document.querySelector("main") || document.body;
    const rawParas = Array.from(scope.querySelectorAll("p, blockquote"))
      .map((el) => cleanText(el.innerText || ""))
      .filter((t) => t.length >= 12);
    const bodyText =
      rawParas.slice(0, 10).join("\n\n") || cleanText(scope.innerText || "").slice(0, 4000) || title;

    const root = {
      unit_id: "web_post_0",
      unit_kind: "POST_BODY",
      author_label: "页面作者",
      is_op: true,
      parent_id: null,
      depth: 0,
      published_offset_hours: 0,
      raw_text: bodyText.slice(0, 16_000),
      clean_text: bodyText.slice(0, 16_000),
      has_image: Boolean(scope.querySelector("img")),
    };
    const comments = [];
    for (let i = 10; i < Math.min(rawParas.length, 10 + DEFAULT_MAX_COMMENTS); i += 1) {
      comments.push({
        unit_id: `web_seg_${i - 9}`,
        unit_kind: "COMMENT",
        author_label: `评论段落 ${i - 9}`,
        is_op: false,
        parent_id: "web_post_0",
        depth: 1,
        published_offset_hours: Number(((i - 9) * 0.1).toFixed(2)),
        raw_text: rawParas[i].slice(0, 16_000),
        clean_text: rawParas[i].slice(0, 16_000),
        has_image: false,
      });
    }
    return {
      root,
      rootMeta: { rootUnitId: "web_post_0", title: title.slice(0, 200) },
      comments,
      hitEndBoundary: true,
    };
  }

  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function scanPlatformDom(platformKey, lockedRootMeta) {
    if (platformKey === "X") return scanXDom(lockedRootMeta);
    if (platformKey === "REDDIT") return scanRedditDom(lockedRootMeta);
    if (platformKey === "XHS") return scanXiaohongshuDom(lockedRootMeta);
    if (platformKey === "ZHIHU") return scanZhihuDom(lockedRootMeta);
    return scanGenericDom(lockedRootMeta);
  }

  function resolveScrollTarget(platformKey) {
    if (platformKey === "XHS") {
      const scroller = document.querySelector(".note-scroller");
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 40) {
        return scroller;
      }
    }
    return null; // window
  }

  function getScrollTop(scrollTarget) {
    return scrollTarget ? scrollTarget.scrollTop : window.scrollY;
  }

  function scrollToTop(scrollTarget) {
    if (scrollTarget) {
      scrollTarget.scrollTo({ top: 0, behavior: "smooth" });
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function triggerSmoothScrollStep(scrollTarget) {
    const ratio = SCROLL_RATIO_MIN + Math.random() * (SCROLL_RATIO_MAX - SCROLL_RATIO_MIN);
    if (scrollTarget) {
      const step = Math.max(280, Math.round(scrollTarget.clientHeight * ratio));
      scrollTarget.scrollBy({ top: step, behavior: "smooth" });
      return;
    }
    const step = Math.max(340, Math.round(window.innerHeight * ratio));
    window.scrollBy({ top: step, behavior: "smooth" });
  }

  function detectRateLimitOrChallenge() {
    const challengeIframe = document.querySelector(
      'iframe[src*="captcha"], iframe[src*="turnstile"], iframe[src*="recaptcha"], iframe[src*="arkoselabs"]',
    );
    if (challengeIframe) {
      const rect = challengeIframe.getBoundingClientRect();
      if (rect.width > 20 && rect.height > 20) {
        return "检测到人机验证组件";
      }
    }

    const candidates = document.querySelectorAll(
      '[role="alert"], [role="dialog"], [data-testid="toast"], [data-testid="error-detail"], [data-testid="emptyState"]',
    );
    for (const el of candidates) {
      if (el.closest('article[data-testid="tweet"]')) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        continue;
      }
      const txt = cleanText(el.innerText || "");
      if (!txt || txt.length > 600) {
        continue;
      }
      for (const re of RATE_LIMIT_PATTERNS) {
        if (re.test(txt)) {
          return txt.slice(0, 80);
        }
      }
    }
    return null;
  }

  function clickSafeExpandButtons(platformKey) {
    if (platformKey !== "X" && platformKey !== "REDDIT") {
      return false;
    }
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (btn.tagName === "A" || btn.closest("a")) {
        continue;
      }
      const txt = cleanText(btn.textContent || "");
      if (txt === "Show more replies" || txt === "显示更多回复" || txt === "More replies") {
        const rect = btn.getBoundingClientRect();
        if (rect.top >= 0 && rect.top <= window.innerHeight + 200) {
          btn.click();
          return true;
        }
      }
    }
    return false;
  }

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: true });
        });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  // ---------- Auto Capture State Machine (Simulates iOS OnDemandWebKitExtractor) ----------

  const controller = {
    runToken: 0,
    running: false,
    stopRequested: false,
    lastState: null,

    probe() {
      const platformKey = detectPlatformKey();
      const scanned = scanPlatformDom(platformKey, null);
      const curUrl = window.location.href;
      const matchingLastState =
        this.lastState && this.lastState.sourceUrl === curUrl ? this.lastState : null;
      return {
        platformKey,
        platform: platformLabel(platformKey),
        source_url: curUrl,
        default_cache_domain: platformKey === "GENERIC" ? "PUBLIC" : "PRIVATE",
        rootCurrentlyVisible: Boolean(scanned.root),
        titlePreview: scanned.rootMeta?.title || document.title || curUrl,
        visibleCommentCount: scanned.comments.length,
        running: this.running && matchingLastState !== null,
        lastState: matchingLastState,
      };
    },

    stop() {
      this.stopRequested = true;
      return { ok: true };
    },

    async emitStatus(state) {
      this.lastState = state;
      await sendRuntimeMessage({ type: "PCR_STATUS_UPDATE", state });
    },

    async start(config) {
      const myToken = this.runToken + 1;
      this.runToken = myToken;
      this.running = true;
      this.stopRequested = false;

      const platformKey = detectPlatformKey();
      const platform = platformLabel(platformKey);
      const sourceUrl = window.location.href;
      const maxComments = Math.max(
        5,
        Math.min(200, Number(config.maxComments) || DEFAULT_MAX_COMMENTS),
      );
      const pushMode = config.pushMode === "ONE_SHOT" ? "ONE_SHOT" : "INCREMENTAL";
      const cacheDomain = config.cacheDomain === "PUBLIC" ? "PUBLIC" : "PRIVATE";
      const accountId = String(config.accountId || "");
      const bffUrl = String(config.bffUrl || "http://127.0.0.1:8787");
      const scrollTarget = resolveScrollTarget(platformKey);

      const baseStatus = {
        platform,
        sourceUrl,
        pushMode,
        maxComments,
        phase: "LOCATING_ROOT",
        message: "正在定位并锁定主帖正文（如已下滑将自动回到顶部）…",
        title: document.title || sourceUrl,
        rootLocked: false,
        postBodyCount: 0,
        commentCount: 0,
        pushedBatches: 0,
        pushedCommentCount: 0,
        previewUnits: [],
        error: "",
      };
      await this.emitStatus(baseStatus);

      // Step 1: Locate & lock the genuine main post (POST_BODY)
      let lockedRoot = null;
      let lockedRootMeta = null;
      let initialComments = [];

      let firstScan = scanPlatformDom(platformKey, null);
      if (firstScan.root && firstScan.rootMeta) {
        lockedRoot = firstScan.root;
        lockedRootMeta = firstScan.rootMeta;
        initialComments = firstScan.comments;
      } else {
        scrollToTop(scrollTarget);
        for (let attempt = 0; attempt < 16; attempt += 1) {
          if (this.runToken !== myToken || this.stopRequested) {
            break;
          }
          await sleep(250);
          firstScan = scanPlatformDom(platformKey, null);
          if (firstScan.root && firstScan.rootMeta) {
            lockedRoot = firstScan.root;
            lockedRootMeta = firstScan.rootMeta;
            initialComments = firstScan.comments;
            break;
          }
        }
      }

      if (this.runToken !== myToken) {
        return;
      }

      if (!lockedRoot || !lockedRootMeta) {
        this.running = false;
        await this.emitStatus({
          ...baseStatus,
          phase: "ERROR",
          message: "未能定位到主帖正文，已阻止将评论误判为正文。请确认已打开完整贴文详情页。",
          error: "MAIN_POST_NOT_FOUND",
        });
        return;
      }

      const commentsById = new Map();
      const seenFingerprints = new Set();
      let pendingDelta = [];

      const collectComments = (list) => {
        let added = 0;
        for (const c of list) {
          if (commentsById.size >= maxComments) {
            break;
          }
          if (c.unit_id === lockedRoot.unit_id) {
            continue;
          }
          const fp = `${c.author_label}::${c.clean_text.slice(0, 80)}`;
          if (commentsById.has(c.unit_id) || seenFingerprints.has(fp)) {
            continue;
          }
          commentsById.set(c.unit_id, c);
          seenFingerprints.add(fp);
          pendingDelta.push(c);
          added += 1;
        }
        return added;
      };

      collectComments(initialComments);

      let pushedBatches = 0;
      let pushedCommentCount = 0;

      const buildPreview = () => {
        const allComments = Array.from(commentsById.values());
        return [lockedRoot, ...allComments.slice(0, 5)];
      };

      const pushBatchToBff = async (mergeMode, units) => {
        const res = await sendRuntimeMessage({
          type: "PCR_PUSH_BATCH",
          bffUrl,
          accountId,
          payload: {
            source_url: sourceUrl,
            title: lockedRootMeta.title,
            cache_domain: cacheDomain,
            merge_mode: mergeMode,
            units,
          },
        });
        if (!res || !res.ok) {
          throw new Error(res?.error || "推送测试台架失败");
        }
        pushedBatches += 1;
        const postSummary = res.data?.post?.parsed_summary;
        if (postSummary && typeof postSummary.comment_count === "number") {
          pushedCommentCount = postSummary.comment_count;
        }
      };

      try {
        // Step 2: In INCREMENTAL mode, immediately send Batch #1 (locked POST_BODY + initial comments)
        if (pushMode === "INCREMENTAL") {
          const batch1 = [lockedRoot, ...pendingDelta];
          pendingDelta = [];
          await this.emitStatus({
            ...baseStatus,
            phase: "PUSHING",
            title: lockedRootMeta.title,
            rootLocked: true,
            postBodyCount: 1,
            commentCount: commentsById.size,
            pushedBatches,
            pushedCommentCount,
            previewUnits: buildPreview(),
            message: `已锁定主帖正文，正在推送首包（主帖 + ${commentsById.size} 条首屏评论）…`,
          });
          await pushBatchToBff("REPLACE", batch1);
        }

        // Step 3: Auto-scroll with randomized pauses, smooth variable steps, and rate-limit circuit breaker
        let stagnantSteps = 0;
        let hitEndBoundary = firstScan.hitEndBoundary;
        let stoppedReason = "";
        let nextReadingPauseStep = randomInt(
          READING_PAUSE_EVERY_MIN_STEPS,
          READING_PAUSE_EVERY_MAX_STEPS,
        );
        const isCancelled = () => this.runToken !== myToken || this.stopRequested;

        if (!hitEndBoundary && commentsById.size < maxComments) {
          for (let step = 0; step < MAX_TOTAL_SCROLL_STEPS; step += 1) {
            if (this.runToken !== myToken) {
              return;
            }
            if (this.stopRequested) {
              stoppedReason = "已按用户指令停止采集";
              break;
            }
            if (commentsById.size >= maxComments) {
              stoppedReason = `已达目标上限（${maxComments} 条评论）`;
              break;
            }

            const riskSignalBefore = detectRateLimitOrChallenge();
            if (riskSignalBefore) {
              stoppedReason = `已触发防风控熔断（${riskSignalBefore}），已保护账号并保存已采集内容`;
              break;
            }

            const waitMs = randomInt(SCROLL_WAIT_MIN_MS, SCROLL_WAIT_MAX_MS);
            await this.emitStatus({
              ...baseStatus,
              phase: "SCROLLING",
              title: lockedRootMeta.title,
              rootLocked: true,
              postBodyCount: 1,
              commentCount: commentsById.size,
              pushedBatches,
              pushedCommentCount,
              previewUnits: buildPreview(),
              message: `正在模拟人工平滑下滑抓取评论（${commentsById.size} / ${maxComments} 条，随机间隔 ${(waitMs / 1000).toFixed(1)} 秒）…`,
            });

            const clickedExpand = clickSafeExpandButtons(platformKey);
            const beforeY = getScrollTop(scrollTarget);
            triggerSmoothScrollStep(scrollTarget);
            const totalStepWaitMs = clickedExpand
              ? waitMs + randomInt(EXPAND_EXTRA_MIN_MS, EXPAND_EXTRA_MAX_MS)
              : waitMs;
            await interruptibleSleep(totalStepWaitMs, isCancelled);

            if (this.runToken !== myToken) {
              return;
            }
            if (this.stopRequested) {
              stoppedReason = "已按用户指令停止采集";
              break;
            }

            const riskSignalAfter = detectRateLimitOrChallenge();
            if (riskSignalAfter) {
              stoppedReason = `已触发防风控熔断（${riskSignalAfter}），已保护账号并保存已采集内容`;
              break;
            }

            const afterY = getScrollTop(scrollTarget);
            const scrolled = afterY > beforeY + 2;

            const stepScan = scanPlatformDom(platformKey, lockedRootMeta);
            const added = collectComments(stepScan.comments);
            if (stepScan.hitEndBoundary) {
              hitEndBoundary = true;
            }

            if (added === 0 && !clickedExpand) {
              stagnantSteps += scrolled ? 1 : 2;
            } else {
              stagnantSteps = 0;
            }

            if (
              pushMode === "INCREMENTAL" &&
              (pendingDelta.length >= INCREMENTAL_FLUSH_SIZE ||
                (pendingDelta.length > 0 && stagnantSteps >= 2))
            ) {
              const delta = pendingDelta;
              pendingDelta = [];
              await pushBatchToBff("INCREMENTAL", delta);
            }

            if (hitEndBoundary) {
              stoppedReason = "已到达评论区底部（已过滤平台推荐流）";
              break;
            }
            if (stagnantSteps >= MAX_STAGNANT_STEPS) {
              stoppedReason = "已到达当前可加载评论底部";
              break;
            }

            // Periodic longer reading pause to avoid mechanical scroll rhythm
            if (step + 1 === nextReadingPauseStep && commentsById.size < maxComments) {
              const pauseMs = randomInt(READING_PAUSE_MIN_MS, READING_PAUSE_MAX_MS);
              nextReadingPauseStep += randomInt(
                READING_PAUSE_EVERY_MIN_STEPS,
                READING_PAUSE_EVERY_MAX_STEPS,
              );
              await this.emitStatus({
                ...baseStatus,
                phase: "SCROLLING",
                title: lockedRootMeta.title,
                rootLocked: true,
                postBodyCount: 1,
                commentCount: commentsById.size,
                pushedBatches,
                pushedCommentCount,
                previewUnits: buildPreview(),
                message: `防风控阶段性停顿 ${(pauseMs / 1000).toFixed(1)} 秒（已采集 ${commentsById.size} / ${maxComments} 条）…`,
              });
              await interruptibleSleep(pauseMs, isCancelled);
            }
          }
        } else if (commentsById.size >= maxComments) {
          stoppedReason = `已达目标上限（${maxComments} 条评论）`;
        } else {
          stoppedReason = "当前页全部内容已采集完毕";
        }

        // Step 4: Final flush
        if (pushMode === "INCREMENTAL" && pendingDelta.length > 0) {
          const remaining = pendingDelta;
          pendingDelta = [];
          await pushBatchToBff("INCREMENTAL", remaining);
        } else if (pushMode === "ONE_SHOT") {
          await this.emitStatus({
            ...baseStatus,
            phase: "PUSHING",
            title: lockedRootMeta.title,
            rootLocked: true,
            postBodyCount: 1,
            commentCount: commentsById.size,
            pushedBatches,
            pushedCommentCount,
            previewUnits: buildPreview(),
            message: `正在一次性推送主帖与 ${commentsById.size} 条评论至测试台架…`,
          });
          await pushBatchToBff("REPLACE", [lockedRoot, ...Array.from(commentsById.values())]);
        }

        scrollToTop(scrollTarget);
        this.running = false;
        await this.emitStatus({
          ...baseStatus,
          phase: "DONE",
          title: lockedRootMeta.title,
          rootLocked: true,
          postBodyCount: 1,
          commentCount: commentsById.size,
          pushedBatches,
          pushedCommentCount: commentsById.size,
          previewUnits: buildPreview(),
          message: `采集并推送完成（${stoppedReason || "已同步"}）：主帖 1 段、评论 ${commentsById.size} 条（共 ${pushedBatches} 批）。`,
        });
      } catch (err) {
        this.running = false;
        await this.emitStatus({
          ...baseStatus,
          phase: "ERROR",
          title: lockedRootMeta.title,
          rootLocked: true,
          postBodyCount: 1,
          commentCount: commentsById.size,
          pushedBatches,
          pushedCommentCount,
          previewUnits: buildPreview(),
          message: `推送中断：${err instanceof Error ? err.message : String(err)}`,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };

  window.__PCR_CAPTURE_CONTROLLER__ = controller;
})();
