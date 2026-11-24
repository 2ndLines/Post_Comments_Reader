import type { CanonicalUnit } from "../../domain/contracts";
import { computeUnitSha256 } from "../../domain/sha256";
import type {
  UserParsedUnit,
  UserPostRecord,
  UserPostScriptLine,
} from "./persistent-user-workspace-store";
import type { CanonicalRecommendedPost, RecommendedFeedItem } from "./recommended-feed";

const FALLBACK_CHARS_PER_SECOND = 6;
const MIN_DURATION_SEC = 15;

export interface AccountClientPostItem extends RecommendedFeedItem {
  readonly estimated_duration_sec: number;
}

function estimateDurationSec(post: UserPostRecord): number {
  const sliceMs = post.audio_slices.reduce((sum, slice) => sum + slice.duration_ms, 0);
  if (sliceMs > 0) {
    return Math.max(1, Math.round(sliceMs / 1000));
  }
  const unitChars = post.parsed_units.reduce((sum, u) => sum + u.clean_text.length, 0);
  const scriptChars = post.script_lines.reduce((sum, line) => sum + line.display_text.length, 0);
  const chars = Math.max(unitChars, scriptChars, post.title.length);
  return Math.max(MIN_DURATION_SEC, Math.round(chars / FALLBACK_CHARS_PER_SECOND));
}

function resolveExcerpt(post: UserPostRecord): string {
  const body = post.parsed_units.find((u) => u.unit_kind === "POST_BODY")?.clean_text.trim();
  if (body) {
    return body.slice(0, 180);
  }
  const summaryExcerpt = post.parsed_summary?.raw_excerpt.trim();
  if (summaryExcerpt) {
    return summaryExcerpt.slice(0, 180);
  }
  const firstScript = post.script_lines[0]?.display_text.trim();
  if (firstScript) {
    return firstScript.slice(0, 180);
  }
  return post.title;
}

function detectSimpleLanguage(text: string): string {
  return /[\u4e00-\u9fff]/.test(text) ? "zh-CN" : "en-US";
}

export function mapWorkspacePostToClientCard(post: UserPostRecord): AccountClientPostItem {
  const excerpt = resolveExcerpt(post);
  const hasImage = post.parsed_units.some((u) => u.has_image);
  return {
    post_id: post.post_id,
    title: post.title,
    source_domain: post.source_domain,
    source_url: post.source_url,
    excerpt,
    media_kind: hasImage ? "IMAGE" : "NONE",
    is_sample: false,
    is_favorite: false,
    detected_source_lang: detectSimpleLanguage(`${post.title} ${excerpt}`),
    estimated_duration_sec: estimateDurationSec(post),
  };
}

function mapParsedUnitToCanonical(unit: UserParsedUnit): CanonicalUnit {
  const cleanText = unit.clean_text.trim() || unit.raw_text.trim() || " ";
  const authorId = unit.author_label.trim() || (unit.is_op ? "author_op" : "commenter");
  return {
    unit_id: unit.unit_id,
    unit_kind: unit.unit_kind,
    author_id: authorId,
    is_anonymous: false,
    parent_id: unit.parent_id,
    lineage_degraded: false,
    media_only_type: unit.has_image && cleanText.length === 0 ? "IMAGE" : "NONE",
    upvotes: 0,
    published_offset_hours: Math.max(0, unit.published_offset_hours),
    clean_text: cleanText,
    text_sha256: computeUnitSha256(unit.unit_id, authorId, cleanText),
  };
}

function mapScriptLineToCanonical(line: UserPostScriptLine, index: number): CanonicalUnit {
  const unitId = line.unit_id?.trim() || `u_line_${line.line_seq}`;
  const authorId = line.author_label?.trim() || (line.is_op ? "author_op" : line.voice_slot);
  const cleanText = line.display_text.trim() || " ";
  const unitKind = index === 0 || line.is_op ? "POST_BODY" : "COMMENT";
  return {
    unit_id: unitId,
    unit_kind: unitKind,
    author_id: authorId,
    is_anonymous: false,
    parent_id: null,
    lineage_degraded: false,
    media_only_type: "NONE",
    upvotes: 0,
    published_offset_hours: 0,
    clean_text: cleanText,
    text_sha256: computeUnitSha256(unitId, authorId, cleanText),
  };
}

function buildFallbackCanonicalUnits(post: UserPostRecord): readonly CanonicalUnit[] {
  const excerpt = resolveExcerpt(post);
  const cleanText = excerpt === post.title ? post.title : `${post.title}\n${excerpt}`;
  const authorId = "author_op";
  return [
    {
      unit_id: "u_body",
      unit_kind: "POST_BODY",
      author_id: authorId,
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE",
      upvotes: 0,
      published_offset_hours: 0,
      clean_text: cleanText,
      text_sha256: computeUnitSha256("u_body", authorId, cleanText),
    },
  ];
}

export function mapWorkspacePostToCanonical(post: UserPostRecord): CanonicalRecommendedPost {
  let units: readonly CanonicalUnit[];
  if (post.parsed_units.length > 0) {
    units = post.parsed_units.map(mapParsedUnitToCanonical);
  } else if (post.script_lines.length > 0) {
    units = post.script_lines.map(mapScriptLineToCanonical);
  } else {
    units = buildFallbackCanonicalUnits(post);
  }
  const combinedText = `${post.title} ${units[0]?.clean_text ?? ""}`;
  return {
    post_id: post.post_id,
    source_url: post.source_url,
    source_domain: post.source_domain,
    client_cache_domain: post.cache_domain,
    detected_source_lang: detectSimpleLanguage(combinedText),
    video_chapter: {
      has_video: false,
      video_chapter_mode: "NONE",
      detected_audio_lang: null,
    },
    units,
  };
}
