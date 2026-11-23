const ZERO_WIDTH_AND_BIDI_REGEX = /[\u200B-\u200F\uFEFF\u202A-\u202E\u2066-\u2069]/g;
const RAW_XML_TAG_REGEX = /<[^>]{1,256}>/g;
const ESCAPED_XML_TAG_REGEX = /&lt;[^&]{1,256}&gt;/g;
const REPEATED_CHAR_REGEX = /(.)\1{4,}/gu;
const WHITESPACE_RUN_REGEX = /\s+/g;

// Strip Emoji sequences only at TTS synthesis time so display_text / SHA-256 remain verbatim.
// Explicitly avoids bare `\p{Emoji}` which would wrongly strip ASCII digits `0-9`, `#`, and `*`.
const EMOJI_KEYCAP_REGEX = /[0-9#*]\uFE0F?\u20E3/gu;
const EMOJI_FLAG_REGEX = /\p{Regional_Indicator}{2}/gu;
const EMOJI_PICTOGRAPHIC_REGEX =
  /\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier}|(?:\u200D\p{Extended_Pictographic})|[\u{E0020}-\u{E007F}])*/gu;
const LONE_VARIATION_SELECTOR_REGEX = /\uFE0F/g;

export function stripEmojiForTts(text: string): string {
  return text
    .replace(EMOJI_KEYCAP_REGEX, " ")
    .replace(EMOJI_FLAG_REGEX, " ")
    .replace(EMOJI_PICTOGRAPHIC_REGEX, " ")
    .replace(LONE_VARIATION_SELECTOR_REGEX, "");
}

export function sanitizeTtsInputText(
  rawText: string,
  maxAllowedChars = 1200,
  maxSilenceMs = 1200,
): string {
  const withoutTagsAndEmoji = stripEmojiForTts(
    rawText
      .replace(RAW_XML_TAG_REGEX, " ")
      .replace(ESCAPED_XML_TAG_REGEX, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, " ")
      .replace(/&gt;/g, " "),
  ).replace(ZERO_WIDTH_AND_BIDI_REGEX, "");

  const collapsedRepeats = withoutTagsAndEmoji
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
