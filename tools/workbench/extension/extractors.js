(() => {
  if (window.__PCR_CAPTURE_CONTROLLER__) {
    return;
  }

  const ZERO_WIDTH_RE = /\u200B|\u200C|\u200D|\uFEFF/g;
  const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
  const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

  const RANDOM_COMMENTS_MODE = "RANDOM_10_30";
  const RANDOM_COMMENTS_MIN = 10;
  const RANDOM_COMMENTS_MAX = 30;
  const INCREMENTAL_FLUSH_SIZE = 8;

  // Conservative pacing parameters (all time fields carry explicit _MS suffix)
  const SCROLL_WAIT_MIN_MS = 3500;
  const SCROLL_WAIT_MAX_MS = 7500;
  const EXPAND_EXTRA_MIN_MS = 1200;
  const EXPAND_EXTRA_MAX_MS = 2600;
  const INITIAL_READ_MIN_MS = 3000;
  const INITIAL_READ_MAX_MS = 14000;
  const STEP_READING_DWELL_MIN_MS = 1800;
  const STEP_READING_DWELL_MAX_MS = 18000;
  const COMMENT_SCAN_OVERHEAD_MIN_MS = 550;
  const COMMENT_SCAN_OVERHEAD_MAX_MS = 950;
  const READING_PAUSE_MIN_MS = 6500;
  const READING_PAUSE_MAX_MS = 13500;
  const READING_PAUSE_EVERY_MIN_STEPS = 3;
  const READING_PAUSE_EVERY_MAX_STEPS = 5;
  const CJK_READ_CHARS_PER_SEC = 7.0; // ~420 CJK chars/min
  const LATIN_READ_WORDS_PER_SEC = 3.8; // ~228 English words/min
  const SCROLL_RATIO_MIN = 0.5;
  const SCROLL_RATIO_MAX = 0.8;
  const MAX_STAGNANT_STEPS = 4;
  const MAX_TOTAL_SCROLL_STEPS_HARD = 45;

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

  function resolveTargetCommentLimit(rawValue) {
    if (
      rawValue === undefined ||
      rawValue === null ||
      rawValue === "" ||
      rawValue === RANDOM_COMMENTS_MODE
    ) {
      return {
        maxComments: randomInt(RANDOM_COMMENTS_MIN, RANDOM_COMMENTS_MAX),
        isRandomLimit: true,
      };
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return {
        maxComments: randomInt(RANDOM_COMMENTS_MIN, RANDOM_COMMENTS_MAX),
        isRandomLimit: true,
      };
    }
    return {
      maxComments: Math.max(5, Math.min(200, Math.round(parsed))),
      isRandomLimit: false,
    };
  }

  function estimateReadingDwellMs(units, minMs = STEP_READING_DWELL_MIN_MS, maxMs = STEP_READING_DWELL_MAX_MS) {
    if (!Array.isArray(units) || units.length === 0) {
      return 0;
    }
    let totalCjkChars = 0;
    let totalLatinWords = 0;
    for (const unit of units) {
      const text = cleanText(unit?.clean_text || unit?.raw_text || "");
      if (!text) {
        continue;
      }
      const cjkMatches = text.match(CJK_CHAR_RE);
      if (cjkMatches) {
        totalCjkChars += cjkMatches.length;
      }
      const latinMatches = text.match(LATIN_WORD_RE);
      if (latinMatches) {
        totalLatinWords += latinMatches.length;
      }
    }
    const cjkReadMs = (totalCjkChars / CJK_READ_CHARS_PER_SEC) * 1000;
    const latinReadMs = (totalLatinWords / LATIN_READ_WORDS_PER_SEC) * 1000;
    const scanOverheadMs =
      units.length * randomInt(COMMENT_SCAN_OVERHEAD_MIN_MS, COMMENT_SCAN_OVERHEAD_MAX_MS);
    const speedJitter = 0.85 + Math.random() * 0.35;
    const estimatedMs = Math.round((cjkReadMs + latinReadMs + scanOverheadMs) * speedJitter);
    return Math.max(minMs, Math.min(maxMs, estimatedMs));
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

  function isDiscoursePage() {
    const host = window.location.hostname.toLowerCase();
    if (host === "linux.do" || host.endsWith(".linux.do")) {
      return true;
    }
    const generator =
      document.querySelector('meta[name="generator"]')?.getAttribute("content") || "";
    if (/discourse/i.test(generator)) {
      return true;
    }
    return Boolean(
      document.querySelector(
        ".post-stream article[data-post-id], .topic-post article[data-post-id]",
      ),
    );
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
    const p0Key = window.__PCR_P0_EXTRACTORS__?.detectPlatformKey?.();
    if (p0Key) {
      return p0Key;
    }
    if (isDiscoursePage()) {
      return "DISCOURSE";
    }
    return "GENERIC";
  }

  function platformLabel(key) {
    if (key === "X") return "X / Twitter";
    if (key === "REDDIT") return "Reddit";
    if (key === "XHS") return "小红书";
    if (key === "ZHIHU") return "知乎";
    const p0Label = window.__PCR_P0_EXTRACTORS__?.platformLabel?.(key);
    if (p0Label) {
      return p0Label;
    }
    if (key === "DISCOURSE") {
      const host = window.location.hostname.toLowerCase();
      return host === "linux.do" || host.endsWith(".linux.do") ? "Linux.do" : "Discourse";
    }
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
    const ownVideoEls = Array.from(
      article.querySelectorAll('[data-testid="videoPlayer"], video'),
    ).filter((el) => !isInsideQuotedTweet(el, article));
    const ownPhotoEls = Array.from(article.querySelectorAll('[data-testid="tweetPhoto"]')).filter(
      (el) => !isInsideQuotedTweet(el, article),
    );
    const hasVideo = ownVideoEls.length > 0;
    const hasImage = ownPhotoEls.length > 0;
    if (!cleaned && !hasImage && !hasVideo) {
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
      hasVideo,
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
          has_video: r.hasVideo,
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
        has_image: hasSubstantiveImage(
          postEl.querySelector('[slot="post-media-container"], [slot="text-body"]') || postEl,
        ),
        has_video: Boolean(postEl.querySelector("shreddit-player, video")),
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
          has_image: hasSubstantiveImage(richEl),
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

  function parseDiscoursePostNumber(article) {
    const idMatch = /^post_(\d+)$/.exec(article.id || "");
    if (idMatch) {
      return Number.parseInt(idMatch[1], 10);
    }
    const attrNum =
      article.getAttribute("data-post-number") ||
      article.closest(".topic-post")?.getAttribute("data-post-number") ||
      "";
    const parsedAttr = Number.parseInt(attrNum, 10);
    if (Number.isFinite(parsedAttr) && parsedAttr > 0) {
      return parsedAttr;
    }
    const postDateHref = article.querySelector("a.post-date")?.getAttribute("href") || "";
    const hrefMatch = /\/t\/[^/]+\/\d+\/(\d+)/.exec(postDateHref);
    if (hrefMatch) {
      return Number.parseInt(hrefMatch[1], 10);
    }
    return 0;
  }

  function parseDiscourseTimestampMs(article) {
    const relEl = article.querySelector(".post-date .relative-date[data-time], .relative-date[data-time]");
    if (relEl) {
      const rawMs = Number(relEl.getAttribute("data-time"));
      if (Number.isFinite(rawMs) && rawMs > 0) {
        return rawMs;
      }
    }
    const timeEl = article.querySelector("time[datetime]");
    if (timeEl) {
      const ms = parseIsoMs(timeEl.getAttribute("datetime"));
      if (ms > 0) {
        return ms;
      }
    }
    const titleEl = article.querySelector("a.post-date span[title], a.post-date[title]");
    if (titleEl) {
      return parseIsoMs(titleEl.getAttribute("title"));
    }
    return 0;
  }

  function parseDiscourseArticle(article, idx) {
    if (article.closest("#suggested-topics, .more-topics__container")) {
      return null;
    }
    const cookedEl = article.querySelector(".cooked");
    if (!cookedEl) {
      return null;
    }
    const rawText = (cookedEl.innerText || "").trim();
    const cleaned = cleanText(rawText);
    const hasVideo = Boolean(
      cookedEl.querySelector(
        "video, .video-container, iframe[src*='youtube'], iframe[src*='vimeo'], iframe[src*='bilibili']",
      ),
    );
    const hasImage =
      Boolean(cookedEl.querySelector(".lightbox-wrapper")) || hasSubstantiveImage(cookedEl);
    if (!cleaned && !hasImage && !hasVideo) {
      return null;
    }

    const postNumber = parseDiscoursePostNumber(article);
    const rawPostId = (article.getAttribute("data-post-id") || "").trim();
    const postId = rawPostId || (postNumber > 0 ? `num_${postNumber}` : `dom_${idx + 1}`);
    const userId = (article.getAttribute("data-user-id") || "").trim();

    const metaEl = article.querySelector(".topic-meta-data");
    const username =
      cleanText(metaEl?.querySelector(".username a, .username")?.textContent || "") ||
      cleanText(article.querySelector("a[data-user-card]")?.getAttribute("data-user-card") || "");
    const fullName = cleanText(metaEl?.querySelector(".full-name a, .full-name")?.textContent || "");
    const authorLabel =
      fullName && username && fullName.toLowerCase() !== username.toLowerCase()
        ? `${fullName} (@${username})`
        : username || fullName || "Discourse 用户";

    return {
      postId,
      postNumber,
      userId,
      username,
      authorLabel,
      rawText: rawText || "[仅图片/媒体内容]",
      cleanText: cleaned || "[仅图片/媒体内容]",
      timeMs: parseDiscourseTimestampMs(article),
      hasImage,
      hasVideo,
    };
  }

  function scanDiscourseDom(lockedRootMeta) {
    const articles = Array.from(
      document.querySelectorAll(
        ".post-stream article[data-post-id], .topic-post article[data-post-id], .post-stream article[id^='post_']",
      ),
    );

    const parsed = [];
    for (let i = 0; i < articles.length; i += 1) {
      const item = parseDiscourseArticle(articles[i], i);
      if (item) {
        parsed.push(item);
      }
    }

    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta && parsed.length > 0) {
      let rootItem = parsed.find((p) => p.postNumber === 1) || null;
      if (!rootItem && parsed.every((p) => p.postNumber === 0) && window.scrollY < 100) {
        rootItem = parsed[0];
      }

      if (rootItem) {
        const title =
          cleanText(
            document.querySelector(
              "#topic-title h1 .fancy-title, #topic-title .fancy-title, h1.topic-title, #topic-title h1, h1",
            )?.innerText || "",
          ) ||
          document.title ||
          "Discourse 主题";
        const rootUnitId = `dc_${rootItem.postId}`;
        const rawBody =
          rootItem.rawText && rootItem.rawText !== title
            ? `${title}\n\n${rootItem.rawText}`
            : title;
        const cleanBody =
          rootItem.cleanText && rootItem.cleanText !== title
            ? `${title}\n\n${rootItem.cleanText}`
            : title;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: rootItem.authorLabel,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: rawBody.slice(0, 16_000),
          clean_text: cleanBody.slice(0, 16_000),
          has_image: rootItem.hasImage,
          has_video: rootItem.hasVideo,
        };
        rootMeta = {
          rootUnitId,
          rootPostId: rootItem.postId,
          rootUserId: rootItem.userId,
          rootUsername: rootItem.username.toLowerCase(),
          rootAuthor: rootItem.authorLabel,
          rootTimeMs: rootItem.timeMs,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      for (const item of parsed) {
        if (item.postNumber === 1 || item.postId === rootMeta.rootPostId) {
          continue;
        }
        const isSameOp = Boolean(
          (rootMeta.rootUserId && item.userId && rootMeta.rootUserId === item.userId) ||
            (rootMeta.rootUsername &&
              item.username &&
              rootMeta.rootUsername === item.username.toLowerCase()) ||
            (rootMeta.rootAuthor && item.authorLabel === rootMeta.rootAuthor),
        );
        comments.push({
          unit_id: `dc_${item.postId}`,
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

    const footerEl = document.querySelector(
      "#suggested-topics, .more-topics__container, .topic-footer-main-buttons",
    );
    const hasSpinner = Boolean(document.querySelector(".post-stream .spinner"));
    const atDocBottom =
      window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 160;
    const footerVisible = Boolean(
      footerEl && footerEl.getBoundingClientRect().top <= window.innerHeight + 160,
    );
    const hitEndBoundary = Boolean(rootMeta && !hasSpinner && atDocBottom && footerVisible);

    return { root, rootMeta, comments, hitEndBoundary };
  }

  function hasSubstantiveImage(container) {
    if (!container || typeof container.querySelectorAll !== "function") {
      return false;
    }
    const imgs = Array.from(container.querySelectorAll("img"));
    for (const img of imgs) {
      if (
        img.closest &&
        img.closest(
          "header, nav, footer, aside.onebox, .avatar, .author, .user-info, .emoji, .site-icon, .onebox-avatar, .flair, .badge",
        )
      ) {
        continue;
      }
      const cls = String(img.className || "");
      const alt = String(img.getAttribute?.("alt") || "");
      const src = String(img.getAttribute?.("src") || "");
      if (/(?:avatar|emoji|icon|logo|badge|favicon|site-icon|onebox-avatar)/i.test(`${cls} ${alt} ${src}`)) {
        continue;
      }
      if (/^(?:data:image\/svg\+xml|\.svg(?:\?|$))/i.test(src) || /\.svg(?:\?|$)/i.test(src)) {
        continue;
      }
      const rect = typeof img.getBoundingClientRect === "function" ? img.getBoundingClientRect() : null;
      const w = Math.max(Number(img.naturalWidth || 0), Number(rect?.width || 0));
      const h = Math.max(Number(img.naturalHeight || 0), Number(rect?.height || 0));
      if (w >= 160 && h >= 120) {
        return true;
      }
    }
    return false;
  }

  function scanGenericDom(lockedRootMeta) {
    if (lockedRootMeta) {
      return { root: null, rootMeta: lockedRootMeta, comments: [], hitEndBoundary: true };
    }
    const title =
      cleanText(document.querySelector("h1")?.innerText || "") || document.title || "网页贴文";
    const articleNodes = document.querySelectorAll("article");
    const scope =
      (articleNodes.length === 1 ? articleNodes[0] : null) ||
      document.querySelector("main") ||
      document.body;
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
      has_image: hasSubstantiveImage(scope),
    };
    const comments = [];
    for (let i = 10; i < Math.min(rawParas.length, 10 + RANDOM_COMMENTS_MAX); i += 1) {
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
    if (platformKey === "DISCOURSE") return scanDiscourseDom(lockedRootMeta);
    const p0Scanned = window.__PCR_P0_EXTRACTORS__?.scanPlatformDom?.(platformKey, lockedRootMeta);
    if (p0Scanned) {
      return p0Scanned;
    }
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
    if (
      platformKey !== "X" &&
      platformKey !== "REDDIT" &&
      platformKey !== "SUBSTACK" &&
      platformKey !== "BLUESKY" &&
      platformKey !== "PRODUCTHUNT"
    ) {
      return false;
    }
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (btn.tagName === "A" || btn.closest("a")) {
        continue;
      }
      const txt = cleanText(btn.textContent || "");
      if (
        txt === "Show more replies" ||
        txt === "显示更多回复" ||
        txt === "More replies" ||
        txt === "Load more comments" ||
        txt === "Show more comments" ||
        txt === "View more replies"
      ) {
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
      const defaultCacheDomain =
        platformKey === "GENERIC"
          ? "PUBLIC"
          : window.__PCR_P0_EXTRACTORS__?.defaultCacheDomain?.(platformKey) || "PRIVATE";
      return {
        platformKey,
        platform: platformLabel(platformKey),
        source_url: curUrl,
        default_cache_domain: defaultCacheDomain,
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
      const { maxComments, isRandomLimit } = resolveTargetCommentLimit(config.maxComments);
      const maxScrollSteps = Math.min(
        MAX_TOTAL_SCROLL_STEPS_HARD,
        Math.max(18, Math.ceil(maxComments * 1.2)),
      );
      const targetMode =
        config.targetMode === "ADMIN_SAMPLE_DRAFT" ? "ADMIN_SAMPLE_DRAFT" : "WORKBENCH_USER";
      const pushMode =
        targetMode === "ADMIN_SAMPLE_DRAFT"
          ? "ONE_SHOT"
          : config.pushMode === "ONE_SHOT"
            ? "ONE_SHOT"
            : "INCREMENTAL";
      const cacheDomain = config.cacheDomain === "PUBLIC" ? "PUBLIC" : "PRIVATE";
      const accountId = String(config.accountId || "");
      const bffUrl = String(config.bffUrl || "http://127.0.0.1:8787");
      const adminUrl = String(config.adminUrl || "http://127.0.0.1:8791");
      const autoSummarize = config.autoSummarize !== false;
      const scrollTarget = resolveScrollTarget(platformKey);
      const startedAtMs = Date.now();

      const baseStatus = {
        platform,
        sourceUrl,
        targetMode,
        pushMode,
        maxComments,
        isRandomLimit,
        phase: "LOCATING_ROOT",
        message: isRandomLimit
          ? `本次随机设定上限 ${maxComments} 条评论，正在定位并锁定主帖正文…`
          : "正在定位并锁定主帖正文（如已下滑将自动回到顶部）…",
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
        const addedUnits = [];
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
          addedUnits.push(c);
        }
        return addedUnits;
      };

      const initialAddedUnits = collectComments(initialComments);

      let pushedBatches = 0;
      let pushedCommentCount = 0;

      const buildPreview = () => {
        const allComments = Array.from(commentsById.values());
        return [lockedRoot, ...allComments.slice(0, 5)];
      };

      let createdDraftId = "";

      const pushAdminDraft = async (units) => {
        const res = await sendRuntimeMessage({
          type: "PCR_PUSH_ADMIN_DRAFT",
          adminUrl,
          payload: {
            source_url: sourceUrl,
            title: lockedRootMeta.title,
            auto_summarize: autoSummarize,
            units,
          },
        });
        if (!res || !res.ok) {
          throw new Error(res?.error || "推送管理后台预置样帖草稿失败");
        }
        pushedBatches += 1;
        pushedCommentCount = Math.max(0, units.length - 1);
        createdDraftId = String(res.data?.item?.post_id || "");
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

        // Step 3: Auto-scroll with larger randomized intervals, reading-speed dwell, and rate-limit circuit breaker
        let stagnantSteps = 0;
        let hitEndBoundary = firstScan.hitEndBoundary;
        let stoppedReason = "";
        let nextReadingPauseStep = randomInt(
          READING_PAUSE_EVERY_MIN_STEPS,
          READING_PAUSE_EVERY_MAX_STEPS,
        );
        const isCancelled = () => this.runToken !== myToken || this.stopRequested;

        if (!hitEndBoundary && commentsById.size < maxComments) {
          // Initial reading dwell proportional to locked main post + visible initial comments
          const initialDwellMs = estimateReadingDwellMs(
            [lockedRoot, ...initialAddedUnits],
            INITIAL_READ_MIN_MS,
            INITIAL_READ_MAX_MS,
          );
          if (initialDwellMs > 0) {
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
              message: `按首屏内容阅读速度停顿 ${(initialDwellMs / 1000).toFixed(1)} 秒后开始下滑（目标 ${maxComments} 条）…`,
            });
            await interruptibleSleep(initialDwellMs, isCancelled);
          }

          for (let step = 0; step < maxScrollSteps; step += 1) {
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
              message: `正在降频平滑下滑抓取评论（${commentsById.size} / ${maxComments} 条，基础随机间隔 ${(waitMs / 1000).toFixed(1)} 秒）…`,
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
            const addedUnits = collectComments(stepScan.comments);
            const addedCount = addedUnits.length;
            if (stepScan.hitEndBoundary) {
              hitEndBoundary = true;
            }

            if (addedCount === 0 && !clickedExpand) {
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
            if (commentsById.size >= maxComments) {
              stoppedReason = `已达目标上限（${maxComments} 条评论）`;
              break;
            }

            // Reading-speed dwell proportional to newly captured comments & their text length
            if (addedCount > 0) {
              const readingDwellMs = estimateReadingDwellMs(addedUnits);
              if (readingDwellMs > 0) {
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
                  message: `本屏新增 ${addedCount} 条评论，按阅读速度停顿 ${(readingDwellMs / 1000).toFixed(1)} 秒（${commentsById.size} / ${maxComments} 条）…`,
                });
                await interruptibleSleep(readingDwellMs, isCancelled);
                if (this.runToken !== myToken) {
                  return;
                }
                if (this.stopRequested) {
                  stoppedReason = "已按用户指令停止采集";
                  break;
                }
              }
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
                message: `阶段性较长停顿 ${(pauseMs / 1000).toFixed(1)} 秒（已采集 ${commentsById.size} / ${maxComments} 条）…`,
              });
              await interruptibleSleep(pauseMs, isCancelled);
            }
          }
        } else if (commentsById.size >= maxComments) {
          stoppedReason = `已达目标上限（${maxComments} 条评论）`;
        } else {
          stoppedReason = "当前页全部内容已采集完毕";
        }

        // Step 4: Final flush (do not auto-scroll back to top to avoid unnecessary scripted scrolling)
        if (targetMode === "ADMIN_SAMPLE_DRAFT") {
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
            message: `正在推送至管理后台「预置静态样帖管理」草稿（主帖 + ${commentsById.size} 条评论）…`,
          });
          await pushAdminDraft([lockedRoot, ...Array.from(commentsById.values())]);
        } else if (pushMode === "INCREMENTAL" && pendingDelta.length > 0) {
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

        const elapsedSec = Math.max(1, Math.round((Date.now() - startedAtMs) / 1000));
        this.running = false;
        const doneMessage =
          targetMode === "ADMIN_SAMPLE_DRAFT"
            ? `已导入管理后台预置样帖草稿${createdDraftId ? `（${createdDraftId}）` : ""}（${stoppedReason || "已同步"}）：主帖 1 段、评论 ${commentsById.size} 条（耗时 ${elapsedSec} 秒）。`
            : `采集并推送完成（${stoppedReason || "已同步"}）：主帖 1 段、评论 ${commentsById.size} 条（共 ${pushedBatches} 批，耗时 ${elapsedSec} 秒）。`;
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
          message: doneMessage,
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
