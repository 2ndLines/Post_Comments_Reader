(() => {
  if (window.__PCR_P0_EXTRACTORS__) {
    return;
  }

  const ZERO_WIDTH_RE = /\u200B|\u200C|\u200D|\uFEFF/g;

  function cleanText(raw) {
    if (!raw || typeof raw !== "string") {
      return "";
    }
    return raw
      .replace(ZERO_WIDTH_RE, "")
      .replace(/[ \t\r\f\v]+/g, " ")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function parseIsoMs(raw) {
    if (!raw) {
      return 0;
    }
    const token = String(raw).trim().split(/\s+/)[0] || "";
    const direct = Date.parse(String(raw).trim());
    if (Number.isFinite(direct)) {
      return direct;
    }
    const fallback = Date.parse(token);
    return Number.isFinite(fallback) ? fallback : 0;
  }

  function offsetHours(itemMs, rootMs) {
    if (!itemMs || !rootMs || itemMs <= rootMs) {
      return 0;
    }
    return Number(((itemMs - rootMs) / 3_600_000).toFixed(2));
  }

  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function hasSubstantiveImage(container) {
    if (!container || typeof container.querySelectorAll !== "function") {
      return false;
    }
    const imgs = Array.from(container.querySelectorAll("img"));
    for (const img of imgs) {
      if (img.closest && img.closest("header, nav, footer, .avatar, .author, .user-info, .emoji")) {
        continue;
      }
      const cls = String(img.className || "");
      const alt = String(img.getAttribute?.("alt") || "");
      const src = String(img.getAttribute?.("src") || "");
      if (/(?:avatar|emoji|icon|logo|badge|favicon)/i.test(`${cls} ${alt} ${src}`)) {
        continue;
      }
      if (/^data:image\/svg\+xml/i.test(src) || /\.svg(?:\?|$)/i.test(src)) {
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

  function isSubstackPage() {
    const host = window.location.hostname.toLowerCase();
    if (host === "substack.com" || host.endsWith(".substack.com")) {
      return true;
    }
    if (document.querySelector('link[href*="substackcdn.com"], script[src*="substackcdn.com"]')) {
      return true;
    }
    const ogSite =
      document.querySelector('meta[property="og:site_name"]')?.getAttribute("content") || "";
    if (/substack/i.test(ogSite)) {
      return true;
    }
    return Boolean(document.querySelector(".available-content .body.markup"));
  }

  function detectP0PlatformKey() {
    const host = window.location.hostname.toLowerCase();
    if (host === "v2ex.com" || host.endsWith(".v2ex.com")) {
      return "V2EX";
    }
    if (host === "news.ycombinator.com") {
      return "HACKERNEWS";
    }
    if (host === "lobste.rs" || host.endsWith(".lobste.rs")) {
      return "LOBSTERS";
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      return "YOUTUBE";
    }
    if (host === "douban.com" || host.endsWith(".douban.com")) {
      return "DOUBAN";
    }
    if (host === "mp.weixin.qq.com") {
      return "WECHAT";
    }
    if (host === "weibo.com" || host.endsWith(".weibo.com") || host === "m.weibo.cn") {
      return "WEIBO";
    }
    if (host === "bsky.app" || host.endsWith(".bsky.app")) {
      return "BLUESKY";
    }
    if (host === "producthunt.com" || host.endsWith(".producthunt.com")) {
      return "PRODUCTHUNT";
    }
    if (isSubstackPage()) {
      return "SUBSTACK";
    }
    return null;
  }

  function getP0PlatformLabel(key) {
    if (key === "V2EX") return "V2EX";
    if (key === "HACKERNEWS") return "Hacker News";
    if (key === "LOBSTERS") return "Lobsters";
    if (key === "SUBSTACK") return "Substack";
    if (key === "YOUTUBE") return "YouTube";
    if (key === "DOUBAN") return "豆瓣";
    if (key === "WECHAT") return "微信公众号";
    if (key === "WEIBO") return "微博";
    if (key === "BLUESKY") return "Bluesky";
    if (key === "PRODUCTHUNT") return "Product Hunt";
    return null;
  }

  function getP0DefaultCacheDomain(key) {
    if (
      key === "V2EX" ||
      key === "HACKERNEWS" ||
      key === "LOBSTERS" ||
      key === "YOUTUBE" ||
      key === "WECHAT" ||
      key === "BLUESKY" ||
      key === "PRODUCTHUNT"
    ) {
      return "PUBLIC";
    }
    if (key === "SUBSTACK") {
      return document.querySelector(".paywall, [data-testid='paywall']") ? "PRIVATE" : "PUBLIC";
    }
    return "PRIVATE";
  }

  // ---------- 1. V2EX ----------

  function scanV2exDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const titleEl = document.querySelector(".header h1, h1");
      const contentEls = Array.from(document.querySelectorAll(".topic_content, .subtle .topic_content"));
      if (titleEl || contentEls.length > 0) {
        const title = cleanText(titleEl?.innerText || "") || document.title || "V2EX 主题";
        const bodyParts = contentEls
          .map((el) => cleanText(el.innerText || ""))
          .filter(Boolean);
        const uniqueBody = [...new Set(bodyParts)].join("\n\n");
        const author =
          cleanText(
            document.querySelector('.header .gray a[href^="/member/"], .header a[href^="/member/"]')
              ?.textContent || "",
          ) || "V2EX 帖主";
        const timeTitle =
          document.querySelector(".header .gray span[title]")?.getAttribute("title") || "";
        const rootTimeMs = parseIsoMs(timeTitle);
        const topicId = /\/t\/(\d+)/.exec(window.location.pathname)?.[1] || "0";
        const rootUnitId = `v2ex_${topicId}`;
        const fullText = uniqueBody ? `${title}\n\n${uniqueBody}` : title;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: fullText.slice(0, 16_000),
          clean_text: fullText.slice(0, 16_000),
          has_image: Boolean(document.querySelector(".topic_content img")),
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const replyCells = Array.from(document.querySelectorAll('#Main .box .cell[id^="r_"], .cell[id^="r_"]'));
      for (let i = 0; i < replyCells.length; i += 1) {
        const cell = replyCells[i];
        const contentEl = cell.querySelector(".reply_content");
        const raw = (contentEl?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author =
          cleanText(cell.querySelector('strong a.dark, a[href^="/member/"]')?.textContent || "") ||
          "V2EX 用户";
        const rawId = (cell.getAttribute("id") || "").replace(/[^a-zA-Z0-9_-]/g, "");
        const timeMs = parseIsoMs(cell.querySelector(".ago[title]")?.getAttribute("title") || "");
        comments.push({
          unit_id: rawId ? `v2ex_${rawId}` : `v2ex_c_${i + 1}`,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: author === rootMeta.rootAuthor,
          parent_id: rootMeta.rootUnitId,
          depth: 1,
          published_offset_hours: offsetHours(timeMs, rootMeta.rootTimeMs),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(contentEl?.querySelector("img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: true };
  }

  // ---------- 2. Hacker News ----------

  function scanHackerNewsDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const fatItem = document.querySelector(".fatitem");
      const titleLink = document.querySelector(".fatitem .titleline > a, .titleline > a");
      if (fatItem || titleLink) {
        const title = cleanText(titleLink?.textContent || "") || document.title || "Hacker News";
        const topTextEl = document.querySelector(".fatitem .toptext");
        const topText = cleanText(topTextEl?.innerText || "");
        const author = cleanText(document.querySelector(".fatitem .hnuser")?.textContent || "") || "HN OP";
        const ageTitle = document.querySelector(".fatitem .age")?.getAttribute("title") || "";
        const rootTimeMs = parseIsoMs(ageTitle);
        const itemId = new URLSearchParams(window.location.search).get("id") || "root";
        const rootUnitId = `hn_${itemId}`;
        const bodyText = topText ? `${title}\n\n${topText}` : title;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: bodyText.slice(0, 16_000),
          clean_text: bodyText.slice(0, 16_000),
          has_image: false,
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const rows = Array.from(document.querySelectorAll("tr.athing.comtr"));
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const commEl = row.querySelector(".commtext");
        const raw = (commEl?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author = cleanText(row.querySelector(".hnuser")?.textContent || "") || "HN User";
        const indentRaw = Number.parseInt(row.querySelector("td.ind")?.getAttribute("indent") || "0", 10);
        const depth = Number.isFinite(indentRaw) ? Math.min(4, Math.max(1, indentRaw + 1)) : 1;
        const cId = (row.getAttribute("id") || String(i + 1)).replace(/[^a-zA-Z0-9_-]/g, "");
        const cTimeMs = parseIsoMs(row.querySelector(".age")?.getAttribute("title") || "");
        comments.push({
          unit_id: `hn_${cId}`,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: author === rootMeta.rootAuthor,
          parent_id: rootMeta.rootUnitId,
          depth,
          published_offset_hours: offsetHours(cTimeMs, rootMeta.rootTimeMs),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: false,
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: true };
  }

  // ---------- 3. Lobsters ----------

  function countAncestorSelector(el, selector) {
    let count = 0;
    let cur = el?.parentElement || null;
    while (cur) {
      if (typeof cur.matches === "function" && cur.matches(selector)) {
        count += 1;
      }
      cur = cur.parentElement;
    }
    return count;
  }

  function scanLobstersDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const storyEl = document.querySelector(".story, li.story");
      const titleEl = document.querySelector(".story .u-url, .story a.u-url, .story h1, h1");
      if (storyEl || titleEl) {
        const title = cleanText(titleEl?.textContent || "") || document.title || "Lobsters";
        const storyTextEl = document.querySelector(".story_text");
        const storyText = cleanText(storyTextEl?.innerText || "");
        const author =
          cleanText(
            document.querySelector('.story .byline .u-author, .story .byline a[href^="/~"]')
              ?.textContent || "",
          ) || "Lobsters OP";
        const timeEl = document.querySelector(".story time[datetime], .story span[title]");
        const rootTimeMs = parseIsoMs(
          timeEl?.getAttribute("datetime") || timeEl?.getAttribute("title") || "",
        );
        const shortId =
          storyEl?.getAttribute("data-shortid") ||
          /\/s\/([a-zA-Z0-9]+)/.exec(window.location.pathname)?.[1] ||
          "root";
        const rootUnitId = `lob_${shortId}`;
        const bodyText = storyText ? `${title}\n\n${storyText}` : title;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: bodyText.slice(0, 16_000),
          clean_text: bodyText.slice(0, 16_000),
          has_image: Boolean(storyTextEl?.querySelector("img")),
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const commentEls = Array.from(
        document.querySelectorAll("div.comment[data-shortid], .comments .comment"),
      );
      for (let i = 0; i < commentEls.length; i += 1) {
        const cEl = commentEls[i];
        const textEl = cEl.querySelector(".comment_text");
        const raw = (textEl?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author =
          cleanText(cEl.querySelector('.byline a[href^="/~"], .byline .u-author')?.textContent || "") ||
          "Lobsters User";
        const cId = (cEl.getAttribute("data-shortid") || cEl.id || `c_${i + 1}`).replace(
          /[^a-zA-Z0-9_-]/g,
          "",
        );
        const depth = Math.min(4, Math.max(1, countAncestorSelector(cEl, "ol.comments")));
        const tEl = cEl.querySelector(".byline time[datetime], .byline span[title]");
        const cTimeMs = parseIsoMs(tEl?.getAttribute("datetime") || tEl?.getAttribute("title") || "");
        comments.push({
          unit_id: `lob_${cId}`,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: author === rootMeta.rootAuthor,
          parent_id: rootMeta.rootUnitId,
          depth,
          published_offset_hours: offsetHours(cTimeMs, rootMeta.rootTimeMs),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(textEl?.querySelector("img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: true };
  }

  // ---------- 4. Substack ----------

  function scanSubstackDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const titleEl = document.querySelector("h1.post-title, article h1, h1");
      const bodyEl = document.querySelector(
        ".available-content .body.markup, .body.markup, article .available-content",
      );
      if (titleEl || bodyEl) {
        const title = cleanText(titleEl?.innerText || "") || document.title || "Substack Post";
        const subtitle = cleanText(document.querySelector("h3.subtitle, .subtitle")?.innerText || "");
        const bodyRaw = (bodyEl?.innerText || "").trim();
        const bodyClean = cleanText(bodyRaw);
        const author =
          cleanText(
            document.querySelector(
              '[data-testid="post-author-link"], .byline-wrapper a[href*="/@"], .profile-hover-card-target a',
            )?.textContent ||
              document.querySelector('meta[name="author"]')?.getAttribute("content") ||
              "",
          ) || "Substack Author";
        const timeStr =
          document.querySelector("time[datetime]")?.getAttribute("datetime") ||
          document.querySelector('meta[property="article:published_time"]')?.getAttribute("content") ||
          "";
        const rootTimeMs = parseIsoMs(timeStr);
        const slug = window.location.pathname.replace(/[^a-zA-Z0-9_-]/g, "").slice(-40) || "post";
        const rootUnitId = `sub_${slug}`;
        const parts = [title, subtitle, bodyClean].filter(Boolean);
        const fullClean = parts.join("\n\n");

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: fullClean.slice(0, 16_000),
          clean_text: fullClean.slice(0, 16_000),
          has_image: hasSubstantiveImage(bodyEl),
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const commentNodes = Array.from(
        document.querySelectorAll(
          '[data-testid="comment-item"], .comment-list .comment, .comment-item, div[id^="comment-"]',
        ),
      );
      for (let i = 0; i < commentNodes.length; i += 1) {
        const node = commentNodes[i];
        const bodyNode = node.querySelector(
          '[data-testid="comment-body"], .comment-body, .comment-body-text, .body-text',
        );
        const raw = (bodyNode?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author =
          cleanText(
            node.querySelector(
              '[data-testid="comment-author"], .comment-author-name, .comment-meta a, a[href*="/@"]',
            )?.textContent || "",
          ) || "Substack Reader";
        const isNested = Boolean(node.closest(".comment-children, .replies, .comment-replies"));
        const rawId = (node.getAttribute("id") || node.getAttribute("data-comment-id") || "").replace(
          /[^a-zA-Z0-9_-]/g,
          "",
        );
        const stableId = rawId
          ? `sub_${rawId.slice(0, 48)}`
          : `sub_c_${simpleHash(`${author}:${cleaned.slice(0, 80)}`)}`;
        const cTimeMs = parseIsoMs(node.querySelector("time[datetime]")?.getAttribute("datetime") || "");
        comments.push({
          unit_id: stableId,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: author.toLowerCase() === rootMeta.rootAuthor.toLowerCase(),
          parent_id: rootMeta.rootUnitId,
          depth: isNested ? 2 : 1,
          published_offset_hours: offsetHours(cTimeMs, rootMeta.rootTimeMs),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(bodyNode?.querySelector("img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  // ---------- 5. YouTube ----------

  function scanYouTubeDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const titleEl = document.querySelector(
        "h1.ytd-watch-metadata yt-formatted-string, #title h1 yt-formatted-string, h1.title",
      );
      const title =
        cleanText(titleEl?.innerText || "") ||
        cleanText(document.querySelector('meta[name="title"]')?.getAttribute("content") || "") ||
        document.title.replace(/\s*-\s*YouTube\s*$/i, "").trim();
      if (title) {
        const channel =
          cleanText(
            document.querySelector("#owner #channel-name a, #upload-info #channel-name a, ytd-channel-name a")
              ?.textContent || "",
          ) || "YouTube 频道";
        const descEl = document.querySelector(
          "#description-inline-expander #expanded yt-formatted-string, #description-inline-expander yt-formatted-string, #description yt-formatted-string",
        );
        const desc = cleanText(descEl?.innerText || "");
        const videoId =
          new URLSearchParams(window.location.search).get("v") ||
          /\/shorts\/([^/?]+)/.exec(window.location.pathname)?.[1] ||
          "video";
        const rootUnitId = `yt_${videoId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`;
        const bodyText = desc ? `${title}\n\n${desc}` : title;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: channel,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: bodyText.slice(0, 16_000),
          clean_text: bodyText.slice(0, 16_000),
          has_image: false,
          has_video: true,
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: channel,
          rootTimeMs: 0,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const commentModels = Array.from(
        document.querySelectorAll("ytd-comment-view-model, ytd-comment-renderer"),
      );
      for (let i = 0; i < commentModels.length; i += 1) {
        const el = commentModels[i];
        const contentEl = el.querySelector("#content-text");
        const raw = (contentEl?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author = cleanText(el.querySelector("#author-text")?.textContent || "") || "YouTube 用户";
        const isReply = Boolean(el.closest("ytd-comment-replies-renderer"));
        const lcHref = el.querySelector('a[href*="lc="]')?.getAttribute("href") || "";
        const lcMatch = /[?&]lc=([^&]+)/.exec(lcHref);
        const stableId = lcMatch
          ? `yt_${lcMatch[1].replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)}`
          : `yt_c_${simpleHash(`${author}:${cleaned.slice(0, 80)}`)}`;
        const isOp =
          Boolean(el.querySelector("ytd-author-comment-badge-renderer")) ||
          author.toLowerCase() === rootMeta.rootAuthor.toLowerCase();

        comments.push({
          unit_id: stableId,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: isOp,
          parent_id: rootMeta.rootUnitId,
          depth: isReply ? 2 : 1,
          published_offset_hours: Number(((i + 1) * 0.1).toFixed(2)),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: false,
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  // ---------- 6. 豆瓣 (Douban) ----------

  function scanDoubanDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const titleEl = document.querySelector("#content h1, .article h1, h1");
      const bodyEl = document.querySelector(
        ".topic-richtext, #link-report .topic-content, #link-report .review-content, .review-content, #link-report .note, .note-container .note",
      );
      if (titleEl || bodyEl) {
        const title = cleanText(titleEl?.innerText || "") || document.title || "豆瓣讨论";
        const bodyRaw = (bodyEl?.innerText || "").trim();
        const bodyClean = cleanText(bodyRaw);
        const author =
          cleanText(
            document.querySelector(
              '.topic-doc .from a, .main-hd a[property="v:reviewer"], header.main-hd a, .note-header .note-author',
            )?.textContent || "",
          ) || "豆瓣作者";
        const timeText = cleanText(
          document.querySelector(".topic-doc .create-time, .main-meta, .pub-date")?.textContent || "",
        );
        const rootTimeMs = parseIsoMs(timeText);
        const idMatch = /\/(?:topic|review|note)\/(\d+)/.exec(window.location.pathname);
        const rootUnitId = `db_${idMatch ? idMatch[1] : "post"}`;
        const fullText = bodyClean ? `${title}\n\n${bodyClean}` : title;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: fullText.slice(0, 16_000),
          clean_text: fullText.slice(0, 16_000),
          has_image: Boolean(bodyEl?.querySelector("img")),
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const commentNodes = Array.from(
        document.querySelectorAll("#comments li.comment-item, ul.topic-reply li.comment-item, #comments .comment-item"),
      );
      for (let i = 0; i < commentNodes.length; i += 1) {
        const node = commentNodes[i];
        const textNode = node.querySelector(".reply-content, .comment-content, p");
        const raw = (textNode?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author =
          cleanText(
            node.querySelector(".bg-img-green h4 a, .reply-doc h4 a, .author a, .comment-info a")
              ?.textContent || "",
          ) || "豆瓣用户";
        const cid = (node.getAttribute("data-cid") || node.getAttribute("id") || "").replace(
          /[^a-zA-Z0-9_-]/g,
          "",
        );
        const cTimeMs = parseIsoMs(
          cleanText(node.querySelector(".pubtime, .comment-time")?.textContent || ""),
        );
        comments.push({
          unit_id: cid ? `db_${cid}` : `db_c_${simpleHash(`${author}:${cleaned.slice(0, 80)}`)}`,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: author === rootMeta.rootAuthor,
          parent_id: rootMeta.rootUnitId,
          depth: 1,
          published_offset_hours: offsetHours(cTimeMs, rootMeta.rootTimeMs),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(node.querySelector(".cmt-img img, .reply-content img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: true };
  }

  // ---------- 7. 微信公众号 (WeChat MP) ----------

  function scanWeChatDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const titleEl = document.querySelector("#activity-name, h1.rich_media_title");
      const contentEl = document.querySelector("#js_content");
      if (titleEl || contentEl) {
        const title = cleanText(titleEl?.innerText || "") || document.title || "微信公众号文章";
        const bodyRaw = (contentEl?.innerText || "").trim();
        const bodyClean = cleanText(bodyRaw);
        const author =
          cleanText(
            document.querySelector("#js_name, .rich_media_meta_nickname a, #js_author_name")
              ?.textContent || "",
          ) || "公众号作者";
        const pubTimeText = cleanText(document.querySelector("#publish_time")?.textContent || "");
        const rootTimeMs = parseIsoMs(pubTimeText);
        const rootUnitId = `wx_${simpleHash(window.location.href).slice(0, 24)}`;
        const fullText = bodyClean ? `${title}\n\n${bodyClean}` : title;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: fullText.slice(0, 16_000),
          clean_text: fullText.slice(0, 16_000),
          has_image: Boolean(contentEl?.querySelector("img")),
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const discussItems = Array.from(
        document.querySelectorAll(".discuss_list .discuss_item, .comment_list .comment_item"),
      );
      for (let i = 0; i < discussItems.length; i += 1) {
        const item = discussItems[i];
        const msgEl = item.querySelector(".discuss_message_content, .discuss_message, .comment_content");
        const raw = (msgEl?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author =
          cleanText(item.querySelector(".nickname, .user_info .nickname")?.textContent || "") ||
          `读者 ${i + 1}`;
        const cid = `wx_c_${simpleHash(`${author}:${cleaned.slice(0, 80)}`)}`;
        comments.push({
          unit_id: cid,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: false,
          parent_id: rootMeta.rootUnitId,
          depth: 1,
          published_offset_hours: Number(((i + 1) * 0.1).toFixed(2)),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: false,
        });

        const replyEl = item.querySelector(".discuss_extra_info .discuss_message_content, .reply_content");
        const replyClean = cleanText(replyEl?.innerText || "");
        if (replyClean) {
          comments.push({
            unit_id: `${cid}_op`,
            unit_kind: "COMMENT",
            author_label: rootMeta.rootAuthor,
            is_op: true,
            parent_id: cid,
            depth: 2,
            published_offset_hours: Number(((i + 1) * 0.1 + 0.05).toFixed(2)),
            raw_text: replyClean.slice(0, 16_000),
            clean_text: replyClean.slice(0, 16_000),
            has_image: false,
          });
        }
      }
    }

    const hasCommentsContainer = Boolean(document.querySelector(".discuss_list, .comment_list"));
    const atBottom =
      window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 160;
    return {
      root,
      rootMeta,
      comments,
      hitEndBoundary: !hasCommentsContainer || atBottom,
    };
  }

  // ---------- 8. 微博 (Weibo) ----------

  function scanWeiboDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const bodyEl = document.querySelector(
        'article [class*="detail_wbtext"], [class*="detail_wbtext"], .wbpro-feed-content [class*="wbtext"], .weibo-text',
      );
      if (bodyEl) {
        const rawBody = (bodyEl.innerText || "").trim();
        const cleanBody = cleanText(rawBody);
        const author =
          cleanText(
            document.querySelector(
              'article header a[class*="head_name"], [class*="head_name"], .m-text-box h3',
            )?.textContent || "",
          ) || "微博博主";
        const firstLine = cleanBody.split("\n")[0] || document.title || "微博帖子";
        const mid =
          /\/\d+\/([a-zA-Z0-9]+)/.exec(window.location.pathname)?.[1] ||
          simpleHash(cleanBody.slice(0, 80));
        const rootUnitId = `wb_${mid}`;

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: rawBody.slice(0, 16_000) || firstLine,
          clean_text: cleanBody.slice(0, 16_000) || firstLine,
          has_image: Boolean(document.querySelector('article img[src*="sinaimg"], .weibo-media img')),
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs: 0,
          title: `${author.slice(0, 30)}：${firstLine.slice(0, 70)}`,
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const nodes = Array.from(
        document.querySelectorAll(".wbpro-list .item1, .wbpro-list .item2, .comment-content .card-main"),
      );
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const textBox = node.querySelector(".text, .comment-con");
        const fullRaw = (textBox?.innerText || "").trim();
        if (!fullRaw) {
          continue;
        }
        const authorEl = textBox?.querySelector("a");
        const author = cleanText(authorEl?.textContent || "") || "微博用户";
        let bodyText = fullRaw;
        if (author && bodyText.startsWith(author)) {
          bodyText = bodyText.slice(author.length).replace(/^[:：\s]+/, "");
        }
        const cleaned = cleanText(bodyText);
        if (!cleaned) {
          continue;
        }
        const isSub =
          node.classList?.contains("item2") || Boolean(node.closest(".list2, .item2"));
        const stableId = `wb_c_${simpleHash(`${author}:${cleaned.slice(0, 80)}`)}`;
        comments.push({
          unit_id: stableId,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: author === rootMeta.rootAuthor,
          parent_id: rootMeta.rootUnitId,
          depth: isSub ? 2 : 1,
          published_offset_hours: Number(((i + 1) * 0.1).toFixed(2)),
          raw_text: bodyText.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(node.querySelector('img[src*="sinaimg"]:not([class*="face"])')),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  // ---------- 9. Bluesky ----------

  function parseBlueskyThreadItem(el, idx) {
    const textEl = el.querySelector('[data-testid="postText"]');
    const rawText = (textEl?.innerText || "").trim();
    const cleaned = cleanText(rawText);
    const hasImage = Boolean(
      el.querySelector('img[src*="cdn.bsky.app/img/feed_"], [data-testid="contentMedia"] img, video'),
    );
    if (!cleaned && !hasImage) {
      return null;
    }

    const testId = el.getAttribute("data-testid") || "";
    const byMatch = /^postThreadItem-by-(.+)$/.exec(testId);
    const profileLink = el.querySelector('a[href^="/profile/"]');
    const profileHref = profileLink?.getAttribute("href") || "";
    const hrefHandleMatch = /^\/profile\/([^/?#]+)/.exec(profileHref);
    const handle = cleanText(byMatch?.[1] || hrefHandleMatch?.[1] || "").toLowerCase();

    const displayName = cleanText(profileLink?.textContent || "");
    const authorLabel =
      displayName && handle && displayName.toLowerCase() !== `@${handle}` && displayName.toLowerCase() !== handle
        ? `${displayName} (@${handle})`
        : handle
          ? `@${handle}`
          : displayName || "Bluesky 用户";

    const postLink = el.querySelector('a[href*="/post/"]');
    const postHref = postLink?.getAttribute("href") || "";
    const rkeyMatch = /\/post\/([^/?#]+)/.exec(postHref);
    const rkey = rkeyMatch ? rkeyMatch[1] : "";
    const timeEl = el.querySelector("time[datetime]");
    const timeMs = parseIsoMs(timeEl?.getAttribute("datetime") || "");

    return {
      rkey,
      handle,
      authorLabel,
      rawText: rawText || "[仅图片/视频动态]",
      cleanText: cleaned || "[仅图片/视频动态]",
      timeMs,
      hasImage,
      fallbackId: `bsky_${rkey || simpleHash(`${handle}:${cleaned.slice(0, 80)}:${idx}`)}`,
    };
  }

  function scanBlueskyDom(lockedRootMeta) {
    const pathMatch = /\/profile\/([^/]+)\/post\/([^/?#]+)/.exec(window.location.pathname);
    const targetHandle = (pathMatch?.[1] || "").toLowerCase();
    const targetRkey = pathMatch?.[2] || "";

    const itemNodes = Array.from(
      document.querySelectorAll('[data-testid^="postThreadItem"], [data-testid^="feedItem"]'),
    );
    const parsed = [];
    for (let i = 0; i < itemNodes.length; i += 1) {
      const item = parseBlueskyThreadItem(itemNodes[i], i);
      if (item) {
        parsed.push(item);
      }
    }

    let root = null;
    let rootMeta = lockedRootMeta || null;
    let commentSource = [];

    if (!rootMeta && parsed.length > 0) {
      let rootIdx = -1;
      if (targetRkey) {
        rootIdx = parsed.findIndex((p) => p.rkey === targetRkey);
      }
      if (rootIdx < 0 && targetHandle) {
        rootIdx = parsed.findIndex((p) => p.handle === targetHandle && !p.rkey);
      }
      if (rootIdx < 0 && targetHandle) {
        rootIdx = parsed.findIndex((p) => p.handle === targetHandle);
      }
      if (rootIdx < 0 && window.scrollY < 100) {
        rootIdx = 0;
      }

      if (rootIdx >= 0) {
        const r = parsed[rootIdx];
        const rootUnitId = targetRkey ? `bsky_${targetRkey}` : r.fallbackId;
        const firstLine = r.cleanText.split("\n")[0] || document.title || "Bluesky 贴文";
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
        rootMeta = {
          rootUnitId,
          rootRkey: targetRkey || r.rkey,
          rootHandle: r.handle,
          rootAuthor: r.authorLabel,
          rootTimeMs: r.timeMs,
          title: `${r.authorLabel.slice(0, 36)}：${firstLine.slice(0, 64)}`,
        };
        commentSource = parsed.slice(rootIdx + 1);
      }
    } else if (rootMeta) {
      const mountedRootIdx = parsed.findIndex(
        (p) =>
          (rootMeta.rootRkey && p.rkey === rootMeta.rootRkey) ||
          p.fallbackId === rootMeta.rootUnitId,
      );
      commentSource =
        mountedRootIdx >= 0
          ? parsed.slice(mountedRootIdx + 1)
          : parsed.filter((p) => p.fallbackId !== rootMeta.rootUnitId);
    }

    const comments = [];
    if (rootMeta) {
      for (const item of commentSource) {
        if (
          (rootMeta.rootRkey && item.rkey === rootMeta.rootRkey) ||
          item.fallbackId === rootMeta.rootUnitId
        ) {
          continue;
        }
        const isOp = Boolean(
          rootMeta.rootHandle && item.handle && rootMeta.rootHandle === item.handle,
        );
        comments.push({
          unit_id: item.fallbackId,
          unit_kind: "COMMENT",
          author_label: item.authorLabel,
          is_op: isOp,
          parent_id: rootMeta.rootUnitId,
          depth: 1,
          published_offset_hours: offsetHours(item.timeMs, rootMeta.rootTimeMs),
          raw_text: item.rawText.slice(0, 16_000),
          clean_text: item.cleanText.slice(0, 16_000),
          has_image: item.hasImage,
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  // ---------- 10. Product Hunt ----------

  function scanProductHuntDom(lockedRootMeta) {
    let root = null;
    let rootMeta = lockedRootMeta || null;

    if (!rootMeta) {
      const titleEl = document.querySelector("h1");
      const title = cleanText(titleEl?.innerText || "") || document.title || "Product Hunt";
      const tagline = cleanText(
        document.querySelector('[data-test="post-tagline"], main h2, header h2')?.innerText || "",
      );
      const desc = cleanText(
        document.querySelector('[data-test="post-description"], [data-test="product-description"]')
          ?.innerText ||
          document.querySelector('meta[name="description"]')?.getAttribute("content") ||
          "",
      );
      if (titleEl || desc) {
        const author =
          cleanText(
            document.querySelector('[data-test="maker-name"], [data-test="hunter-name"], main a[href^="/@"]')
              ?.textContent || "",
          ) || "Product Hunt Maker";
        const slug =
          /\/(?:posts|products)\/([^/?#]+)/.exec(window.location.pathname)?.[1] ||
          simpleHash(title);
        const rootUnitId = `ph_${slug.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)}`;
        const bodyParts = [...new Set([title, tagline, desc].filter(Boolean))];
        const fullText = bodyParts.join("\n\n");

        root = {
          unit_id: rootUnitId,
          unit_kind: "POST_BODY",
          author_label: author,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: fullText.slice(0, 16_000),
          clean_text: fullText.slice(0, 16_000),
          has_image: Boolean(document.querySelector('[data-test="gallery-image"]')),
        };
        rootMeta = {
          rootUnitId,
          rootAuthor: author,
          rootTimeMs: 0,
          title: title.slice(0, 200),
        };
      }
    }

    const comments = [];
    if (rootMeta) {
      const commentNodes = Array.from(
        document.querySelectorAll(
          '[data-test="comment-item"], [data-test="comment"], div[id^="comment-"]',
        ),
      );
      for (let i = 0; i < commentNodes.length; i += 1) {
        const node = commentNodes[i];
        const bodyEl = node.querySelector('[data-test="comment-body"], .styles_htmlText__, p');
        const raw = (bodyEl?.innerText || "").trim();
        const cleaned = cleanText(raw);
        if (!cleaned) {
          continue;
        }
        const author =
          cleanText(node.querySelector('[data-test="comment-author"], a[href^="/@"]')?.textContent || "") ||
          "PH User";
        const hasMakerBadge = Boolean(node.querySelector('[data-test="maker-badge"]'));
        const isNested = Boolean(node.closest('[data-test="comment-replies"], .comment-replies'));
        const rawId = (node.getAttribute("id") || node.getAttribute("data-comment-id") || "").replace(
          /[^a-zA-Z0-9_-]/g,
          "",
        );
        const stableId = rawId
          ? `ph_${rawId.slice(0, 48)}`
          : `ph_c_${simpleHash(`${author}:${cleaned.slice(0, 80)}`)}`;
        const cTimeMs = parseIsoMs(node.querySelector("time[datetime]")?.getAttribute("datetime") || "");

        comments.push({
          unit_id: stableId,
          unit_kind: "COMMENT",
          author_label: author,
          is_op: hasMakerBadge || author.toLowerCase() === rootMeta.rootAuthor.toLowerCase(),
          parent_id: rootMeta.rootUnitId,
          depth: isNested ? 2 : 1,
          published_offset_hours: offsetHours(cTimeMs, rootMeta.rootTimeMs),
          raw_text: raw.slice(0, 16_000),
          clean_text: cleaned.slice(0, 16_000),
          has_image: Boolean(bodyEl?.querySelector("img")),
        });
      }
    }

    return { root, rootMeta, comments, hitEndBoundary: false };
  }

  function scanP0PlatformDom(platformKey, lockedRootMeta) {
    if (platformKey === "V2EX") return scanV2exDom(lockedRootMeta);
    if (platformKey === "HACKERNEWS") return scanHackerNewsDom(lockedRootMeta);
    if (platformKey === "LOBSTERS") return scanLobstersDom(lockedRootMeta);
    if (platformKey === "SUBSTACK") return scanSubstackDom(lockedRootMeta);
    if (platformKey === "YOUTUBE") return scanYouTubeDom(lockedRootMeta);
    if (platformKey === "DOUBAN") return scanDoubanDom(lockedRootMeta);
    if (platformKey === "WECHAT") return scanWeChatDom(lockedRootMeta);
    if (platformKey === "WEIBO") return scanWeiboDom(lockedRootMeta);
    if (platformKey === "BLUESKY") return scanBlueskyDom(lockedRootMeta);
    if (platformKey === "PRODUCTHUNT") return scanProductHuntDom(lockedRootMeta);
    return null;
  }

  window.__PCR_P0_EXTRACTORS__ = {
    detectPlatformKey: detectP0PlatformKey,
    platformLabel: getP0PlatformLabel,
    defaultCacheDomain: getP0DefaultCacheDomain,
    scanPlatformDom: scanP0PlatformDom,
  };
})();
