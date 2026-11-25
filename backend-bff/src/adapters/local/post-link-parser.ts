import net from "node:net";
import type { BffError, Result } from "../../domain/contracts";
import type {
  UserParsedSummary,
  UserParsedUnit,
  UserPostRecord,
} from "./persistent-user-workspace-store";

const PARSE_TIMEOUT_MS = 10_000;
const MAX_HTML_BYTES = 1_500_000;
const MAX_JSON_BYTES = 2_000_000;
const MAX_REDIRECT_HOPS = 3;
const MAX_COMMENTS = 30;
const DEFAULT_USER_AGENT = "PostCommentsReaderWorkbench/4.0 (+https://localhost/workbench)";
const ZERO_WIDTH_RE = /\u200B|\u200C|\u200D|\uFEFF/g;

export interface ParsedPostPayload {
  readonly title: string;
  readonly source_domain: string;
  readonly units: readonly UserParsedUnit[];
  readonly summary: UserParsedSummary;
  readonly detected_media_kind?: "NONE" | "IMAGE" | "VIDEO";
}

function safeFromCodePoint(codePoint: number): string {
  if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return "";
  }
  return String.fromCodePoint(codePoint);
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => safeFromCodePoint(Number.parseInt(code, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeFromCodePoint(Number.parseInt(hex, 16)));
}

function cleanTextPreserveSemantics(raw: string): string {
  const withoutScripts = raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  const withBreaks = withoutScripts
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/blockquote)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(withBreaks)
    .replace(ZERO_WIDTH_RE, "")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isPrivateIpv4(lower: string): boolean {
  const parts = lower.split(".").map((p) => Number.parseInt(p, 10));
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  if (a === 10 || a === 127 || a === 0) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  return a === 192 && b === 168;
}

function extractMappedIpv4FromIpv6(lower: string): string | null {
  if (!lower.startsWith("::ffff:")) {
    return null;
  }
  const rest = lower.slice("::ffff:".length);
  if (net.isIP(rest) === 4) {
    return rest;
  }
  const hexParts = rest.split(":");
  if (hexParts.length !== 2) {
    return null;
  }
  const hi = Number.parseInt(hexParts[0] ?? "", 16);
  const lo = Number.parseInt(hexParts[1] ?? "", 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) {
    return null;
  }
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "::"
  ) {
    return true;
  }
  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    return isPrivateIpv4(lower);
  }
  if (ipVersion === 6) {
    const mappedV4 = extractMappedIpv4FromIpv6(lower);
    if (mappedV4) {
      return isPrivateIpv4(mappedV4);
    }
    return lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80");
  }
  return false;
}

function computeOffsetHours(itemSec: number, rootSec: number): number {
  if (!Number.isFinite(itemSec) || !Number.isFinite(rootSec) || itemSec <= rootSec) {
    return 0;
  }
  return Number(((itemSec - rootSec) / 3600).toFixed(2));
}

function parseIsoSecOrFallback(isoStr: string | undefined, fallbackSec: number): number {
  if (!isoStr) {
    return fallbackSec;
  }
  const parsed = Date.parse(isoStr);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : fallbackSec;
}

function buildParsedPayload(params: {
  readonly title: string;
  readonly sourceDomain: string;
  readonly sourceUrl: string;
  readonly parserKind: UserParsedSummary["parser_kind"];
  readonly units: readonly UserParsedUnit[];
  readonly rawExcerpt: string;
  readonly nowMs: number;
  readonly detectedMediaKind?: "NONE" | "IMAGE" | "VIDEO";
}): ParsedPostPayload {
  const postBodyCount = params.units.filter((u) => u.unit_kind === "POST_BODY").length;
  const commentCount = params.units.filter((u) => u.unit_kind === "COMMENT").length;
  const inferredMediaKind: "NONE" | "IMAGE" | "VIDEO" =
    params.detectedMediaKind ??
    (params.units.some((u) => u.unit_kind === "POST_BODY" && u.has_image) ? "IMAGE" : "NONE");
  return {
    title: params.title.slice(0, 240),
    source_domain: params.sourceDomain,
    units: params.units,
    detected_media_kind: inferredMediaKind,
    summary: {
      parser_kind: params.parserKind,
      parsed_at_ms: params.nowMs,
      source_url: params.sourceUrl,
      raw_excerpt: params.rawExcerpt.slice(0, 12_000),
      post_body_count: postBodyCount,
      comment_count: commentCount,
    },
  };
}

interface HnItemJson {
  readonly id?: number;
  readonly by?: string;
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
  readonly time?: number;
  readonly kids?: readonly number[];
  readonly deleted?: boolean;
  readonly dead?: boolean;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function resolveNextRedirectUrl(currentUrl: string, location: string): URL | null {
  try {
    const nextUrl = new URL(location, currentUrl);
    if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
      return null;
    }
    return nextUrl;
  } catch {
    return null;
  }
}

async function fetchWithSafeRedirects(params: {
  readonly url: string;
  readonly acceptHeader: string;
  readonly fetchImpl: typeof fetch;
  readonly allowPrivateHosts: boolean;
  readonly traceId: string;
}): Promise<Result<Response, BffError>> {
  let currentUrl = params.url;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const resp = await params.fetchImpl(currentUrl, {
      headers: { "User-Agent": DEFAULT_USER_AGENT, Accept: params.acceptHeader },
      redirect: "manual",
      signal: AbortSignal.timeout(PARSE_TIMEOUT_MS),
    });
    if (!isRedirectStatus(resp.status)) {
      return { ok: true, value: resp };
    }
    const location = resp.headers.get("location");
    if (!location || hop === MAX_REDIRECT_HOPS) {
      break;
    }
    const nextUrl = resolveNextRedirectUrl(currentUrl, location);
    if (!nextUrl || (!params.allowPrivateHosts && isPrivateOrBlockedHost(nextUrl.hostname))) {
      return {
        ok: false,
        error: {
          status: 403,
          error_code: "BLOCKED_PRIVATE_HOST",
          message: "出于安全隔离限制，禁止重定向到内网、本机或非法协议目标。",
          trace_id: params.traceId,
        },
      };
    }
    currentUrl = nextUrl.toString();
  }
  return {
    ok: false,
    error: {
      status: 502,
      error_code: "UPSTREAM_FETCH_FAILED",
      message: "目标网页重定向次数过多或无效。",
      trace_id: params.traceId,
    },
  };
}

async function readResponseTextWithLimit(resp: Response, maxBytes: number): Promise<string> {
  if (!resp.body) {
    return (await resp.text()).slice(0, maxBytes);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let collectedBytes = 0;
  try {
    while (collectedBytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }
      const remainingBytes = maxBytes - collectedBytes;
      const slice = value.byteLength > remainingBytes ? value.subarray(0, remainingBytes) : value;
      chunks.push(slice);
      collectedBytes += slice.byteLength;
      if (collectedBytes >= maxBytes) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(collectedBytes);
  let offsetBytes = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offsetBytes);
    offsetBytes += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

async function fetchJsonSafe<T>(
  url: string,
  fetchImpl: typeof fetch,
  allowPrivateHosts = false,
): Promise<T | null> {
  try {
    const fetchRes = await fetchWithSafeRedirects({
      url,
      acceptHeader: "application/json",
      fetchImpl,
      allowPrivateHosts,
      traceId: "trc_json_fetch",
    });
    if (!fetchRes.ok || !fetchRes.value.ok) {
      return null;
    }
    const rawText = await readResponseTextWithLimit(fetchRes.value, MAX_JSON_BYTES);
    return JSON.parse(rawText) as T;
  } catch {
    return null;
  }
}

function toHnCommentUnit(
  kid: HnItemJson | null,
  rootId: number,
  rootAuthor: string,
  rootTimeSec: number,
): UserParsedUnit | null {
  if (!kid?.id || kid.deleted || kid.dead || !kid.text) {
    return null;
  }
  const cleaned = cleanTextPreserveSemantics(kid.text);
  if (!cleaned) {
    return null;
  }
  const author = kid.by?.trim() || "匿名评论者";
  return {
    unit_id: `hn_${kid.id}`,
    unit_kind: "COMMENT",
    author_label: author,
    is_op: author === rootAuthor,
    parent_id: `hn_${rootId}`,
    depth: 1,
    published_offset_hours: computeOffsetHours(kid.time ?? rootTimeSec, rootTimeSec),
    raw_text: kid.text.slice(0, 16_000),
    clean_text: cleaned.slice(0, 16_000),
    has_image: /<img\b/i.test(kid.text),
  };
}

async function parseHackerNewsPost(
  url: URL,
  fetchImpl: typeof fetch,
  nowMs: number,
  traceId: string,
): Promise<Result<ParsedPostPayload, BffError>> {
  const itemId = url.searchParams.get("id")?.trim() ?? "";
  if (!/^\d+$/.test(itemId)) {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "INVALID_HN_ITEM_URL",
        message: "Hacker News 链接缺少有效的帖子编号参数。",
        trace_id: traceId,
      },
    };
  }
  const root = await fetchJsonSafe<HnItemJson>(
    `https://hacker-news.firebaseio.com/v0/item/${itemId}.json`,
    fetchImpl,
  );
  if (!root?.id) {
    return {
      ok: false,
      error: {
        status: 502,
        error_code: "UPSTREAM_PARSE_FAILED",
        message: "无法从 Hacker News 接口获取该贴文内容。",
        trace_id: traceId,
      },
    };
  }

  const rootTitle = (root.title ?? `Hacker News #${itemId}`).trim();
  const rootRaw = root.text ? `${rootTitle}\n\n${root.text}` : rootTitle;
  const rootAuthor = root.by?.trim() || "帖主";
  const rootTimeSec = root.time ?? Math.floor(nowMs / 1000);
  const units: UserParsedUnit[] = [
    {
      unit_id: `hn_${root.id}`,
      unit_kind: "POST_BODY",
      author_label: rootAuthor,
      is_op: true,
      parent_id: null,
      depth: 0,
      published_offset_hours: 0,
      raw_text: rootRaw.slice(0, 16_000),
      clean_text: (cleanTextPreserveSemantics(rootRaw) || rootTitle).slice(0, 16_000),
      has_image: false,
    },
  ];

  const fetchedKids = await Promise.all(
    (root.kids ?? [])
      .slice(0, MAX_COMMENTS)
      .map((kidId) =>
        fetchJsonSafe<HnItemJson>(
          `https://hacker-news.firebaseio.com/v0/item/${kidId}.json`,
          fetchImpl,
        ),
      ),
  );
  for (const kid of fetchedKids) {
    const mapped = toHnCommentUnit(kid, root.id, rootAuthor, rootTimeSec);
    if (mapped) {
      units.push(mapped);
    }
  }

  return {
    ok: true,
    value: buildParsedPayload({
      title: rootTitle,
      sourceDomain: url.hostname.toLowerCase(),
      sourceUrl: url.toString(),
      parserKind: "HACKER_NEWS",
      units,
      rawExcerpt: rootRaw,
      nowMs,
    }),
  };
}

interface RedditThingData {
  readonly id?: string;
  readonly title?: string;
  readonly selftext?: string;
  readonly body?: string;
  readonly author?: string;
  readonly created_utc?: number;
  readonly replies?: { readonly data?: { readonly children?: readonly RedditThing[] } } | "";
}

interface RedditThing {
  readonly kind?: string;
  readonly data?: RedditThingData;
}

function toRedditCommentUnit(
  item: RedditThing,
  rootAuthor: string,
  rootTimeSec: number,
  parentUnitId: string,
  depth: number,
): { readonly unit: UserParsedUnit; readonly nested: readonly RedditThing[] } | null {
  if (item.kind !== "t1" || !item.data?.id || !item.data.body) {
    return null;
  }
  const cleanBody = cleanTextPreserveSemantics(item.data.body);
  if (!cleanBody || cleanBody === "[deleted]" || cleanBody === "[removed]") {
    return null;
  }
  const author = item.data.author?.trim() || "匿名评论者";
  const unit: UserParsedUnit = {
    unit_id: `rd_${item.data.id}`,
    unit_kind: "COMMENT",
    author_label: author,
    is_op: author === rootAuthor,
    parent_id: parentUnitId,
    depth: Math.min(depth, 4),
    published_offset_hours: computeOffsetHours(item.data.created_utc ?? rootTimeSec, rootTimeSec),
    raw_text: item.data.body.slice(0, 16_000),
    clean_text: cleanBody.slice(0, 16_000),
    has_image: /https?:\/\/\S+\.(?:png|jpe?g|gif|webp)/i.test(item.data.body),
  };
  const nested =
    typeof item.data.replies === "object" && item.data.replies?.data?.children
      ? item.data.replies.data.children
      : [];
  return { unit, nested };
}

function collectRedditComments(params: {
  readonly children: readonly RedditThing[];
  readonly rootAuthor: string;
  readonly rootTimeSec: number;
  readonly parentUnitId: string;
  readonly depth: number;
  readonly out: UserParsedUnit[];
}): void {
  for (const item of params.children) {
    if (params.out.length >= MAX_COMMENTS + 1) {
      return;
    }
    const mapped = toRedditCommentUnit(
      item,
      params.rootAuthor,
      params.rootTimeSec,
      params.parentUnitId,
      params.depth,
    );
    if (!mapped) {
      continue;
    }
    params.out.push(mapped.unit);
    if (mapped.nested.length > 0 && params.depth < 3) {
      collectRedditComments({
        children: mapped.nested,
        rootAuthor: params.rootAuthor,
        rootTimeSec: params.rootTimeSec,
        parentUnitId: mapped.unit.unit_id,
        depth: params.depth + 1,
        out: params.out,
      });
    }
  }
}

async function parseRedditPost(
  url: URL,
  fetchImpl: typeof fetch,
  nowMs: number,
  traceId: string,
): Promise<Result<ParsedPostPayload, BffError>> {
  const cleanPath = url.pathname.replace(/\/+$/, "");
  const jsonUrl = `${url.origin}${cleanPath}.json?limit=${MAX_COMMENTS}&raw_json=1`;
  const listings = await fetchJsonSafe<
    Array<{ readonly data?: { readonly children?: readonly RedditThing[] } }>
  >(jsonUrl, fetchImpl);
  const postData = listings?.[0]?.data?.children?.[0]?.data;
  if (!postData?.id) {
    return {
      ok: false,
      error: {
        status: 502,
        error_code: "UPSTREAM_PARSE_BLOCKED",
        message: "目标站点限制了直接抓取，可使用「手动粘贴原文解析」导入贴文与评论。",
        trace_id: traceId,
      },
    };
  }

  const title = (postData.title ?? "Reddit 贴文").trim();
  const selftext = (postData.selftext ?? "").trim();
  const rootRaw = selftext ? `${title}\n\n${selftext}` : title;
  const rootAuthor = postData.author?.trim() || "帖主";
  const rootTimeSec = postData.created_utc ?? Math.floor(nowMs / 1000);
  const rootUnitId = `rd_${postData.id}`;

  const units: UserParsedUnit[] = [
    {
      unit_id: rootUnitId,
      unit_kind: "POST_BODY",
      author_label: rootAuthor,
      is_op: true,
      parent_id: null,
      depth: 0,
      published_offset_hours: 0,
      raw_text: rootRaw.slice(0, 16_000),
      clean_text: cleanTextPreserveSemantics(rootRaw).slice(0, 16_000) || title,
      has_image: /https?:\/\/\S+\.(?:png|jpe?g|gif|webp)/i.test(selftext),
    },
  ];
  collectRedditComments({
    children: listings?.[1]?.data?.children ?? [],
    rootAuthor,
    rootTimeSec,
    parentUnitId: rootUnitId,
    depth: 1,
    out: units,
  });

  return {
    ok: true,
    value: buildParsedPayload({
      title,
      sourceDomain: url.hostname.toLowerCase(),
      sourceUrl: url.toString(),
      parserKind: "REDDIT",
      units,
      rawExcerpt: rootRaw,
      nowMs,
    }),
  };
}

interface GithubIssueJson {
  readonly number?: number;
  readonly title?: string;
  readonly body?: string | null;
  readonly user?: { readonly login?: string } | null;
  readonly created_at?: string;
}

interface GithubCommentJson {
  readonly id?: number;
  readonly body?: string | null;
  readonly user?: { readonly login?: string } | null;
  readonly created_at?: string;
}

function toGithubCommentUnit(
  comment: GithubCommentJson,
  rootUnitId: string,
  rootAuthor: string,
  rootTimeSec: number,
): UserParsedUnit | null {
  const rawBody = (comment.body ?? "").trim();
  const cleanBody = cleanTextPreserveSemantics(rawBody);
  if (!comment.id || !cleanBody) {
    return null;
  }
  const author = comment.user?.login?.trim() || "评论者";
  const commentSec = parseIsoSecOrFallback(comment.created_at, rootTimeSec);
  return {
    unit_id: `gh_c_${comment.id}`,
    unit_kind: "COMMENT",
    author_label: author,
    is_op: author === rootAuthor,
    parent_id: rootUnitId,
    depth: 1,
    published_offset_hours: computeOffsetHours(commentSec, rootTimeSec),
    raw_text: rawBody.slice(0, 16_000),
    clean_text: cleanBody.slice(0, 16_000),
    has_image: /!\[[^\]]*\]\(|<img\b/i.test(rawBody),
  };
}

async function parseGithubIssuePost(
  url: URL,
  fetchImpl: typeof fetch,
  nowMs: number,
  traceId: string,
): Promise<Result<ParsedPostPayload, BffError>> {
  const match = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)/.exec(url.pathname);
  if (!match) {
    return parseGenericHtmlPost(url, fetchImpl, nowMs, traceId);
  }
  const [, owner, repo, num] = match;
  const issue = await fetchJsonSafe<GithubIssueJson>(
    `https://api.github.com/repos/${owner}/${repo}/issues/${num}`,
    fetchImpl,
  );
  if (!issue?.title) {
    return parseGenericHtmlPost(url, fetchImpl, nowMs, traceId);
  }

  const rootAuthor = issue.user?.login?.trim() || "帖主";
  const rootTimeSec = parseIsoSecOrFallback(issue.created_at, Math.floor(nowMs / 1000));
  const body = (issue.body ?? "").trim();
  const rootRaw = body ? `${issue.title}\n\n${body}` : issue.title;
  const rootUnitId = `gh_${num}`;

  const units: UserParsedUnit[] = [
    {
      unit_id: rootUnitId,
      unit_kind: "POST_BODY",
      author_label: rootAuthor,
      is_op: true,
      parent_id: null,
      depth: 0,
      published_offset_hours: 0,
      raw_text: rootRaw.slice(0, 16_000),
      clean_text: cleanTextPreserveSemantics(rootRaw).slice(0, 16_000) || issue.title,
      has_image: /!\[[^\]]*\]\(|<img\b/i.test(body),
    },
  ];

  const comments =
    (await fetchJsonSafe<GithubCommentJson[]>(
      `https://api.github.com/repos/${owner}/${repo}/issues/${num}/comments?per_page=${MAX_COMMENTS}`,
      fetchImpl,
    )) ?? [];
  for (const comment of comments) {
    const mapped = toGithubCommentUnit(comment, rootUnitId, rootAuthor, rootTimeSec);
    if (mapped) {
      units.push(mapped);
    }
  }

  return {
    ok: true,
    value: buildParsedPayload({
      title: issue.title,
      sourceDomain: url.hostname.toLowerCase(),
      sourceUrl: url.toString(),
      parserKind: "GITHUB_ISSUE",
      units,
      rawExcerpt: rootRaw,
      nowMs,
    }),
  };
}

function extractHtmlTitle(html: string, fallback: string): string {
  const ogMatch = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  if (ogMatch?.[1]) {
    return decodeHtmlEntities(ogMatch[1]).trim() || fallback;
  }
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch?.[1]) {
    return decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim() || fallback;
  }
  return fallback;
}

const DECORATIVE_IMG_MARKER_RE =
  /(?:avatar|emoji|icon|logo|badge|favicon|spinner|placeholder|sprite|tracking|pixel|shields\.io|site-icon|onebox-avatar)/i;
const SVG_IMG_SRC_RE = /src\s*=\s*["'](?:data:image\/svg\+xml|[^"']*\.svg(?:[?#][^"']*)?)["']/i;
const TINY_DIMENSION_MIN_PX = 120;

function extractMainBodyHtmlScope(html: string): string {
  const withoutChrome = html.replace(
    /<(?:head|script|style|nav|header|footer|aside|noscript|template|svg)[\s\S]*?<\/(?:head|script|style|nav|header|footer|aside|noscript|template|svg)>/gi,
    " ",
  );
  const articleMatch = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(withoutChrome);
  if (articleMatch?.[1]) {
    return articleMatch[1];
  }
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(withoutChrome);
  if (mainMatch?.[1]) {
    return mainMatch[1];
  }
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(withoutChrome);
  return bodyMatch?.[1] ?? withoutChrome;
}

function readImgNumericAttr(tag: string, attrName: "width" | "height"): number | null {
  const match = new RegExp(`\\b${attrName}\\s*=\\s*["']?(\\d+)(?:px)?["']?`, "i").exec(tag);
  if (!match?.[1]) {
    return null;
  }
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) ? value : null;
}

function isDecorativeHtmlImgTag(tag: string): boolean {
  if (DECORATIVE_IMG_MARKER_RE.test(tag) || SVG_IMG_SRC_RE.test(tag)) {
    return true;
  }
  const width = readImgNumericAttr(tag, "width");
  const height = readImgNumericAttr(tag, "height");
  if (width !== null && width < TINY_DIMENSION_MIN_PX) {
    return true;
  }
  return height !== null && height < TINY_DIMENSION_MIN_PX;
}

function hasSubstantiveHtmlImage(scopeHtml: string): boolean {
  const imgTags = scopeHtml.match(/<img\b[^>]*>/gi) ?? [];
  return imgTags.some((tag) => !isDecorativeHtmlImgTag(tag));
}

function detectBodyMediaKindFromHtmlScope(scopeHtml: string): "NONE" | "IMAGE" | "VIDEO" {
  if (/<video\b|youtube\.com\/embed|player\.vimeo\.com/i.test(scopeHtml)) {
    return "VIDEO";
  }
  return hasSubstantiveHtmlImage(scopeHtml) ? "IMAGE" : "NONE";
}

function extractParagraphsFromScope(scope: string): string[] {
  const paras: string[] = [];
  const pRe = /<(?:p|li|blockquote)[^>]*>([\s\S]*?)<\/(?:p|li|blockquote)>/gi;
  let match: RegExpExecArray | null = pRe.exec(scope);
  while (match !== null && paras.length < 40) {
    const cleaned = cleanTextPreserveSemantics(match[1] ?? "");
    if (cleaned.length >= 12) {
      paras.push(cleaned);
    }
    match = pRe.exec(scope);
  }
  if (paras.length === 0) {
    const fallbackText = cleanTextPreserveSemantics(scope);
    if (fallbackText.length > 0) {
      paras.push(fallbackText.slice(0, 6000));
    }
  }
  return paras;
}

async function parseGenericHtmlPost(
  url: URL,
  fetchImpl: typeof fetch,
  nowMs: number,
  traceId: string,
  allowPrivateHosts = false,
): Promise<Result<ParsedPostPayload, BffError>> {
  let html = "";
  try {
    const fetchRes = await fetchWithSafeRedirects({
      url: url.toString(),
      acceptHeader: "text/html,application/xhtml+xml,*/*",
      fetchImpl,
      allowPrivateHosts,
      traceId,
    });
    if (!fetchRes.ok) {
      return fetchRes;
    }
    const resp = fetchRes.value;
    if (!resp.ok) {
      return {
        ok: false,
        error: {
          status: 502,
          error_code: "UPSTREAM_HTTP_ERROR",
          message: `目标网页返回 HTTP ${resp.status}，可使用「手动粘贴原文解析」导入内容。`,
          trace_id: traceId,
        },
      };
    }
    html = await readResponseTextWithLimit(resp, MAX_HTML_BYTES);
  } catch {
    return {
      ok: false,
      error: {
        status: 502,
        error_code: "UPSTREAM_FETCH_FAILED",
        message: "无法连接到目标贴文网页，请检查网络或使用「手动粘贴原文解析」。",
        trace_id: traceId,
      },
    };
  }

  const title = extractHtmlTitle(html, `来自 ${url.hostname} 的贴文`);
  const bodyScopeHtml = extractMainBodyHtmlScope(html);
  const paragraphs = extractParagraphsFromScope(bodyScopeHtml);
  const bodyText = paragraphs.slice(0, 8).join("\n\n") || title;
  const detectedMediaKind = detectBodyMediaKindFromHtmlScope(bodyScopeHtml);
  const units: UserParsedUnit[] = [
    {
      unit_id: "html_post_0",
      unit_kind: "POST_BODY",
      author_label: "帖主",
      is_op: true,
      parent_id: null,
      depth: 0,
      published_offset_hours: 0,
      raw_text: bodyText.slice(0, 16_000),
      clean_text: bodyText.slice(0, 16_000),
      has_image: detectedMediaKind === "IMAGE",
    },
  ];
  for (let i = 8; i < Math.min(paragraphs.length, 8 + MAX_COMMENTS); i += 1) {
    const segment = paragraphs[i];
    if (!segment) {
      continue;
    }
    units.push({
      unit_id: `html_seg_${i - 7}`,
      unit_kind: "COMMENT",
      author_label: `读者评论 ${i - 7}`,
      is_op: false,
      parent_id: "html_post_0",
      depth: 1,
      published_offset_hours: Number(((i - 7) * 0.25).toFixed(2)),
      raw_text: segment.slice(0, 16_000),
      clean_text: segment.slice(0, 16_000),
      has_image: false,
    });
  }

  return {
    ok: true,
    value: buildParsedPayload({
      title,
      sourceDomain: url.hostname.toLowerCase(),
      sourceUrl: url.toString(),
      parserKind: "HTML_ARTICLE",
      units,
      rawExcerpt: paragraphs.join("\n\n") || title,
      nowMs,
      detectedMediaKind,
    }),
  };
}

export function parsePastedRawContent(params: {
  readonly post: UserPostRecord;
  readonly rawContent: string;
  readonly nowMs: number;
}): ParsedPostPayload {
  const blocks = params.rawContent
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
  const firstRaw = blocks[0] ?? params.post.title;
  const firstClean = cleanTextPreserveSemantics(firstRaw) || params.post.title;
  const units: UserParsedUnit[] = [
    {
      unit_id: "paste_post_0",
      unit_kind: "POST_BODY",
      author_label: "帖主",
      is_op: true,
      parent_id: null,
      depth: 0,
      published_offset_hours: 0,
      raw_text: firstRaw.slice(0, 16_000),
      clean_text: firstClean.slice(0, 16_000),
      has_image: /<img\b|!\[[^\]]*\]\(/i.test(firstRaw),
    },
  ];
  for (let i = 1; i < Math.min(blocks.length, 1 + MAX_COMMENTS); i += 1) {
    const blockRaw = blocks[i];
    if (!blockRaw) {
      continue;
    }
    const blockClean = cleanTextPreserveSemantics(blockRaw);
    if (!blockClean) {
      continue;
    }
    units.push({
      unit_id: `paste_c_${i}`,
      unit_kind: "COMMENT",
      author_label: `读者评论 ${i}`,
      is_op: false,
      parent_id: "paste_post_0",
      depth: 1,
      published_offset_hours: Number((i * 0.25).toFixed(2)),
      raw_text: blockRaw.slice(0, 16_000),
      clean_text: blockClean.slice(0, 16_000),
      has_image: /<img\b|!\[[^\]]*\]\(/i.test(blockRaw),
    });
  }
  return buildParsedPayload({
    title: params.post.title,
    sourceDomain: params.post.source_domain,
    sourceUrl: params.post.source_url,
    parserKind: "PASTED_TEXT",
    units,
    rawExcerpt: params.rawContent,
    nowMs: params.nowMs,
  });
}

export function deriveParsedFromExistingScript(
  post: UserPostRecord,
  nowMs: number,
): ParsedPostPayload | null {
  const contentLines = post.script_lines.filter((l) => l.utterance_kind !== "HOST_TRANSITION");
  if (contentLines.length === 0) {
    return null;
  }
  const rootUnitId =
    `scr_${contentLines[0]?.line_seq ?? 1}_${contentLines[0]?.utterance_id ?? "root"}`.slice(0, 96);
  const units: UserParsedUnit[] = contentLines.map((line, idx) => {
    const isRoot = idx === 0;
    const isOp = isRoot || Boolean(line.is_op || line.voice_slot === "OP_DEDICATED");
    return {
      unit_id: isRoot ? rootUnitId : `scr_${line.line_seq}_${line.utterance_id}`.slice(0, 96),
      unit_kind: isRoot ? "POST_BODY" : "COMMENT",
      author_label: isOp ? "帖主" : `读者评论 (${line.voice_slot})`,
      is_op: isOp,
      parent_id: isRoot ? null : rootUnitId,
      depth: isRoot ? 0 : 1,
      published_offset_hours: Number((idx * 0.2).toFixed(2)),
      raw_text: line.display_text,
      clean_text: line.display_text,
      has_image: line.utterance_kind === "MEDIA_NOTICE",
    };
  });
  return buildParsedPayload({
    title: post.title,
    sourceDomain: post.source_domain,
    sourceUrl: post.source_url,
    parserKind: "SCRIPT_DERIVED",
    units,
    rawExcerpt: units.map((u) => u.raw_text).join("\n\n"),
    nowMs,
  });
}

const X_SHELL_NOISE_PATTERNS: readonly RegExp[] = [
  /javascript is not available/i,
  /something went wrong,\s*but don't fret/i,
  /advertisers are using \(and loving\) the new x ads manager/i,
  /don't miss what's happening/i,
  /log in to x/i,
];

function isXHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "x.com" ||
    lower === "www.x.com" ||
    lower === "twitter.com" ||
    lower === "www.twitter.com" ||
    lower === "mobile.twitter.com"
  );
}

function extractXTweetId(parsedUrl: URL): string | null {
  const match = parsedUrl.pathname.match(/\/status\/(\d{6,24})/i);
  return match?.[1] ?? null;
}

function computeXSyndicationToken(tweetId: string): string {
  const numeric = Number(tweetId);
  if (!Number.isFinite(numeric)) {
    return "0";
  }
  return ((numeric / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "") || "0";
}

function isXShellPlaceholderText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return X_SHELL_NOISE_PATTERNS.some((re) => re.test(trimmed));
}

interface XSyndicationTweet {
  readonly id_str?: string;
  readonly text?: string;
  readonly created_at?: string;
  readonly user?: {
    readonly name?: string;
    readonly screen_name?: string;
  };
  readonly quoted_tweet?: XSyndicationTweet;
  readonly parent?: XSyndicationTweet;
}

function cleanXTweetText(raw: string): string {
  return cleanTextPreserveSemantics(raw)
    .replace(/\s*https?:\/\/t\.co\/[a-zA-Z0-9]+/g, "")
    .trim();
}

function buildExtraXContextUnit(
  extra: XSyndicationTweet | undefined,
  tweetId: string,
  parentUnitId: string,
  rootSec: number,
): UserParsedUnit | null {
  if (!extra) {
    return null;
  }
  const extraText = cleanXTweetText(extra.text ?? "");
  if (isXShellPlaceholderText(extraText)) {
    return null;
  }
  const extraScreen = extra.user?.screen_name?.trim() || "x_quoted";
  const extraSec = parseIsoSecOrFallback(extra.created_at, rootSec);
  return {
    unit_id: `x_${extra.id_str ?? `${tweetId}_ctx`}`,
    unit_kind: "COMMENT",
    author_label: `@${extraScreen}`,
    is_op: false,
    parent_id: parentUnitId,
    depth: 1,
    published_offset_hours: computeOffsetHours(extraSec, rootSec),
    raw_text: extra.text ?? extraText,
    clean_text: extraText,
    has_image: false,
  };
}

function buildUnitsFromXSyndication(
  tweet: XSyndicationTweet,
  tweetId: string,
): { readonly title: string; readonly units: readonly UserParsedUnit[] } | null {
  const mainText = cleanXTweetText(tweet.text ?? "");
  if (isXShellPlaceholderText(mainText)) {
    return null;
  }
  const screenName = tweet.user?.screen_name?.trim() || "x_author";
  const displayName = tweet.user?.name?.trim() || screenName;
  const authorLabel = `@${screenName}`;
  const rootSec = parseIsoSecOrFallback(tweet.created_at, Math.floor(Date.now() / 1000));
  const rootUnitId = `x_${tweet.id_str ?? tweetId}`;
  const units: UserParsedUnit[] = [
    {
      unit_id: rootUnitId,
      unit_kind: "POST_BODY",
      author_label: authorLabel,
      is_op: true,
      parent_id: null,
      depth: 0,
      published_offset_hours: 0,
      raw_text: tweet.text ?? mainText,
      clean_text: mainText,
      has_image: false,
    },
  ];

  const extraUnit = buildExtraXContextUnit(
    tweet.quoted_tweet ?? tweet.parent,
    tweetId,
    rootUnitId,
    rootSec,
  );
  if (extraUnit) {
    units.push(extraUnit);
  }

  const snippet = mainText.length > 88 ? `${mainText.slice(0, 85)}...` : mainText;
  return { title: `${displayName} (${authorLabel}): ${snippet}`, units };
}

async function fetchXViaSyndication(
  tweetId: string,
  fetchImpl: typeof fetch,
): Promise<{ readonly title: string; readonly units: readonly UserParsedUnit[] } | null> {
  const token = computeXSyndicationToken(tweetId);
  const apiUrl = `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en&token=${encodeURIComponent(token)}`;
  try {
    const resp = await fetchImpl(apiUrl, {
      method: "GET",
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(PARSE_TIMEOUT_MS),
    });
    if (!resp.ok) {
      return null;
    }
    const raw = (await resp.json()) as XSyndicationTweet;
    return buildUnitsFromXSyndication(raw, tweetId);
  } catch {
    return null;
  }
}

async function fetchXViaOembed(
  canonicalUrl: string,
  tweetId: string,
  fetchImpl: typeof fetch,
): Promise<{ readonly title: string; readonly units: readonly UserParsedUnit[] } | null> {
  const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(canonicalUrl)}&omit_script=true`;
  try {
    const resp = await fetchImpl(oembedUrl, {
      method: "GET",
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(PARSE_TIMEOUT_MS),
    });
    if (!resp.ok) {
      return null;
    }
    const payload = (await resp.json()) as {
      readonly html?: string;
      readonly author_name?: string;
      readonly author_url?: string;
    };
    const html = payload.html ?? "";
    const paragraphMatch = html.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const tweetText = cleanXTweetText(paragraphMatch?.[1] ?? html);
    if (isXShellPlaceholderText(tweetText)) {
      return null;
    }
    const handleMatch = payload.author_url?.match(/\/([^/]+)\/?$/);
    const authorLabel = handleMatch?.[1]
      ? `@${handleMatch[1]}`
      : payload.author_name?.trim() || "x_author";
    const displayName = payload.author_name?.trim() || authorLabel;
    const snippet = tweetText.length > 88 ? `${tweetText.slice(0, 85)}...` : tweetText;
    return {
      title: `${displayName} (${authorLabel}): ${snippet}`,
      units: [
        {
          unit_id: `x_${tweetId}`,
          unit_kind: "POST_BODY",
          author_label: authorLabel,
          is_op: true,
          parent_id: null,
          depth: 0,
          published_offset_hours: 0,
          raw_text: tweetText,
          clean_text: tweetText,
          has_image: false,
        },
      ],
    };
  } catch {
    return null;
  }
}

async function parseXStatusPost(
  parsedUrl: URL,
  fetchImpl: typeof fetch,
  nowMs: number,
  traceId: string,
): Promise<Result<ParsedPostPayload, BffError>> {
  const tweetId = extractXTweetId(parsedUrl);
  if (!tweetId) {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "INVALID_X_STATUS_URL",
        message: "X 推文链接格式无效，请提供包含 /status/<id> 的具体推文地址。",
        trace_id: traceId,
      },
    };
  }

  const canonicalUrl = `https://x.com/i/status/${tweetId}`;
  const extracted =
    (await fetchXViaSyndication(tweetId, fetchImpl)) ??
    (await fetchXViaOembed(canonicalUrl, tweetId, fetchImpl));

  if (!extracted) {
    return {
      ok: false,
      error: {
        status: 422,
        error_code: "X_TWEET_FETCH_BLOCKED",
        message:
          "无法通过公开接口获取该 X 推文正文（可能受登录墙、地区限制或反爬拦截）。请改用“结构化原文粘贴导入”。",
        trace_id: traceId,
      },
    };
  }

  return {
    ok: true,
    value: buildParsedPayload({
      title: extracted.title,
      sourceDomain: parsedUrl.hostname.toLowerCase(),
      sourceUrl: parsedUrl.toString(),
      parserKind: "X_STATUS",
      units: extracted.units,
      rawExcerpt: extracted.units.map((u) => u.clean_text).join("\n\n"),
      nowMs,
    }),
  };
}

function validateParseTargetUrl(
  rawUrl: string,
  allowPrivateHostsForTest: boolean,
  traceId: string,
): Result<URL, BffError> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "INVALID_POST_LINK_URL",
        message: "贴文链接格式无效，仅支持 http:// 或 https:// 链接。",
        trace_id: traceId,
      },
    };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "INVALID_POST_LINK_URL",
        message: "仅支持解析 http:// 或 https:// 网页链接。",
        trace_id: traceId,
      },
    };
  }
  if (!allowPrivateHostsForTest && isPrivateOrBlockedHost(parsedUrl.hostname)) {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "BLOCKED_PRIVATE_HOST",
        message: "出于安全隔离限制，禁止抓取内网或本机地址链接。",
        trace_id: traceId,
      },
    };
  }
  return { ok: true, value: parsedUrl };
}

export async function parseUserPostSource(params: {
  readonly post: UserPostRecord;
  readonly rawContent?: string;
  readonly fetchImpl: typeof fetch;
  readonly allowPrivateHostsForTest?: boolean;
  readonly nowMs: number;
  readonly traceId: string;
}): Promise<Result<ParsedPostPayload, BffError>> {
  const pasted = params.rawContent?.trim() ?? "";
  if (pasted.length > 0) {
    return {
      ok: true,
      value: parsePastedRawContent({ post: params.post, rawContent: pasted, nowMs: params.nowMs }),
    };
  }

  const rawUrl = params.post.source_url.trim();
  if (!rawUrl) {
    const derived = deriveParsedFromExistingScript(params.post, params.nowMs);
    if (derived) {
      return { ok: true, value: derived };
    }
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "POST_SOURCE_MISSING",
        message: "该贴文暂无原始外链或脚本内容，请在解析界面粘贴贴文原文进行解析。",
        trace_id: params.traceId,
      },
    };
  }

  const urlCheck = validateParseTargetUrl(
    rawUrl,
    Boolean(params.allowPrivateHostsForTest),
    params.traceId,
  );
  if (!urlCheck.ok) {
    return urlCheck;
  }
  const parsedUrl = urlCheck.value;
  const allowPrivate = Boolean(params.allowPrivateHostsForTest);
  const host = parsedUrl.hostname.toLowerCase();
  if (host === "news.ycombinator.com") {
    return parseHackerNewsPost(parsedUrl, params.fetchImpl, params.nowMs, params.traceId);
  }
  if (host === "reddit.com" || host.endsWith(".reddit.com")) {
    return parseRedditPost(parsedUrl, params.fetchImpl, params.nowMs, params.traceId);
  }
  if (host === "github.com" || host === "www.github.com") {
    return parseGithubIssuePost(parsedUrl, params.fetchImpl, params.nowMs, params.traceId);
  }
  if (isXHost(host)) {
    return parseXStatusPost(parsedUrl, params.fetchImpl, params.nowMs, params.traceId);
  }
  return parseGenericHtmlPost(
    parsedUrl,
    params.fetchImpl,
    params.nowMs,
    params.traceId,
    allowPrivate,
  );
}
