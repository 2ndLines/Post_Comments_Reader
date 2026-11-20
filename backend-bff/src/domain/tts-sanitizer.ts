const ZERO_WIDTH_AND_BIDI_REGEX = /[\u200B-\u200F\uFEFF\u202A-\u202E\u2066-\u2069]/g;
const RAW_XML_TAG_REGEX = /<[^>]{1,256}>/g;
const ESCAPED_XML_TAG_REGEX = /&lt;[^&]{1,256}&gt;/g;
const REPEATED_CHAR_REGEX = /(.)\1{4,}/gu;
const WHITESPACE_RUN_REGEX = /\s+/g;

export function sanitizeTtsInputText(
  rawText: string,
  maxAllowedChars = 1200,
  maxSilenceMs = 1200,
): string {
  const withoutTags = rawText
    .replace(ZERO_WIDTH_AND_BIDI_REGEX, "")
    .replace(RAW_XML_TAG_REGEX, " ")
    .replace(ESCAPED_XML_TAG_REGEX, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, " ")
    .replace(/&gt;/g, " ");

  const collapsedRepeats = withoutTags
    .replace(REPEATED_CHAR_REGEX, "$1$1$1")
    .replace(WHITESPACE_RUN_REGEX, " ")
    .trim();

  if (maxSilenceMs <= 0 || collapsedRepeats.length === 0) {
    return collapsedRepeats;
  }
  return collapsedRepeats.slice(0, maxAllowedChars);
}

export function clampPauseMs(pauseBeforeMs: number, maxSilenceMs: number): number {
  if (!Number.isFinite(pauseBeforeMs) || pauseBeforeMs < 0) {
    return 0;
  }
  return Math.min(Math.round(pauseBeforeMs), maxSilenceMs);
}
