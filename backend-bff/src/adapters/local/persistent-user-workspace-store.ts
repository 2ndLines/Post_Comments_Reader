import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  type BffError,
  type CacheDomain,
  CacheDomainSchema,
  type EmotionTag,
  EmotionTagSchema,
  type Result,
  type UtteranceKind,
  UtteranceKindSchema,
} from "../../domain/contracts";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";
import type { ScriptLineInput } from "./script-synthesis";

export interface SynthesizedAudioSliceInput {
  readonly line_seq: number;
  readonly utterance_id: string;
  readonly voice_slot: string;
  readonly voice_used: string;
  readonly provider_used: string;
  readonly mime_type: string;
  readonly duration_ms: number;
  readonly audio_bytes: Uint8Array;
  readonly cache_hit: boolean;
  readonly cost_cny: number;
}

const MAX_POSTS_PER_USER = 100;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]{2,128}$/;
const MS_PER_HOUR = 3_600_000;
export const DEFAULT_USER_POST_RETENTION_HOURS = 168;
export const MIN_USER_POST_RETENTION_HOURS = 1;
export const MAX_USER_POST_RETENTION_HOURS = 8760;

export const UpdateUserWorkspacePolicyRequestSchema = z
  .object({
    retention_hours: z
      .number()
      .int()
      .min(MIN_USER_POST_RETENTION_HOURS)
      .max(MAX_USER_POST_RETENTION_HOURS),
  })
  .strip();
export type UpdateUserWorkspacePolicyRequest = z.infer<
  typeof UpdateUserWorkspacePolicyRequestSchema
>;

export interface UserWorkspacePolicy {
  readonly retention_hours: number;
  readonly default_retention_hours: number;
  readonly updated_at_ms: number;
}

export interface UserWorkspacePolicyUpdateResult extends UserWorkspacePolicy {
  readonly pruned_expired_posts: number;
}

export const UserPostStatusSchema = z.enum(["LINK_ADDED", "PARSED", "SCRIPT_READY", "AUDIO_READY"]);
export type UserPostStatus = z.infer<typeof UserPostStatusSchema>;

export const UserParsedUnitSchema = z
  .object({
    unit_id: z.string().trim().min(1).max(128),
    unit_kind: z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]),
    author_label: z.string().trim().min(1).max(120),
    is_op: z.boolean(),
    parent_id: z.string().trim().max(128).nullable(),
    depth: z.number().int().min(0).max(8),
    published_offset_hours: z.number().min(0),
    raw_text: z.string().max(16_384),
    clean_text: z.string().max(16_384),
    has_image: z.boolean(),
    detected_lang: z.string().trim().min(2).max(16).optional(),
  })
  .strip();
export type UserParsedUnit = z.infer<typeof UserParsedUnitSchema>;

export const UserParsedSummarySchema = z
  .object({
    parser_kind: z.enum([
      "HACKER_NEWS",
      "REDDIT",
      "GITHUB_ISSUE",
      "X_STATUS",
      "HTML_ARTICLE",
      "SCRIPT_DERIVED",
      "PASTED_TEXT",
      "CLIENT_DOM_EXTRACT",
    ]),
    parsed_at_ms: z.number().int().positive(),
    source_url: z.string().max(2048),
    raw_excerpt: z.string().max(16_384),
    post_body_count: z.number().int().min(0),
    comment_count: z.number().int().min(0),
    detected_source_lang: z.string().trim().min(2).max(16).optional(),
  })
  .strip();
export type UserParsedSummary = z.infer<typeof UserParsedSummarySchema>;

export const ParseUserPostRequestSchema = z
  .object({
    raw_content: z.string().max(200_000).optional(),
  })
  .strip();
export type ParseUserPostRequest = z.infer<typeof ParseUserPostRequestSchema>;

export const IngestExtractedUnitSchema = z
  .object({
    unit_id: z.string().trim().min(1).max(128),
    unit_kind: z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]),
    author_label: z.string().trim().min(1).max(120),
    is_op: z.boolean().default(false),
    parent_id: z.string().trim().max(128).nullable().default(null),
    depth: z.number().int().min(0).max(8).default(0),
    published_offset_hours: z.number().min(0).default(0),
    raw_text: z.string().max(16_384),
    clean_text: z.string().max(16_384).optional(),
    has_image: z.boolean().default(false),
  })
  .strip();

export const IngestExtractedPostRequestSchema = z
  .object({
    source_url: z.string().trim().min(1).max(2048),
    title: z.string().trim().min(1).max(240).optional(),
    cache_domain: CacheDomainSchema.optional(),
    merge_mode: z.enum(["REPLACE", "INCREMENTAL"]).default("REPLACE"),
    raw_excerpt: z.string().max(16_384).optional(),
    units: z.array(IngestExtractedUnitSchema).min(1).max(500),
  })
  .strip();
export type IngestExtractedPostRequest = z.infer<typeof IngestExtractedPostRequestSchema>;

export const UserPostScriptLineSchema = z
  .object({
    line_seq: z.number().int().min(1),
    utterance_id: z.string().trim().min(1).max(128),
    utterance_kind: UtteranceKindSchema,
    voice_slot: z.string().trim().min(1).max(64),
    emotion: EmotionTagSchema,
    pause_before_ms: z.number().int().min(0).max(10_000),
    display_text: z.string().min(1).max(16_384),
    unit_id: z.string().max(128).optional(),
    author_label: z.string().max(128).optional(),
    is_op: z.boolean().optional(),
    chapter_title: z.string().max(200).optional(),
  })
  .strip();
export type UserPostScriptLine = z.infer<typeof UserPostScriptLineSchema>;

export const UserPostAudioSliceSchema = z
  .object({
    line_seq: z.number().int().min(1),
    utterance_id: z.string().trim().min(1).max(128),
    voice_slot: z.string().trim().min(1).max(64),
    voice_used: z.string().trim().max(128),
    provider_used: z.string().trim().max(128),
    mime_type: z.string().trim().min(1).max(64),
    duration_ms: z.number().min(0),
    audio_bytes: z.number().int().min(0),
    cache_hit: z.boolean(),
    cost_cny: z.number().min(0),
    audio_file_key: z.string().regex(SAFE_SEGMENT_RE),
    synthesized_at_ms: z.number().int().positive(),
  })
  .strip();
export type UserPostAudioSlice = z.infer<typeof UserPostAudioSliceSchema>;

export const UserPostRecordSchema = z
  .object({
    post_id: z.string().trim().min(1).max(128),
    source_url: z.string().max(2048),
    source_domain: z.string().trim().min(1).max(255),
    title: z.string().trim().min(1).max(240),
    cache_domain: CacheDomainSchema,
    status: UserPostStatusSchema,
    detected_source_lang: z.string().trim().min(2).max(16).optional(),
    created_at_ms: z.number().int().positive(),
    updated_at_ms: z.number().int().positive(),
    expires_at_ms: z.number().int().positive(),
    parsed_units: z.array(UserParsedUnitSchema).max(500).default([]),
    parsed_summary: UserParsedSummarySchema.nullable().default(null),
    script_lines: z.array(UserPostScriptLineSchema).max(500),
    audio_slices: z.array(UserPostAudioSliceSchema).max(500),
  })
  .strip();
export type UserPostRecord = z.infer<typeof UserPostRecordSchema>;

export const AddUserPostLinkRequestSchema = z
  .object({
    source_url: z.string().trim().min(1).max(2048),
    title: z.string().trim().max(240).optional(),
    cache_domain: CacheDomainSchema.optional(),
  })
  .strip();
export type AddUserPostLinkRequest = z.infer<typeof AddUserPostLinkRequestSchema>;

export const UpsertUserPostScriptRequestSchema = z
  .object({
    title: z.string().trim().max(240).optional(),
    source_url: z.string().trim().max(2048).optional(),
    source_domain: z.string().trim().max(255).optional(),
    cache_domain: CacheDomainSchema.optional(),
    lines: z.array(UserPostScriptLineSchema).min(1).max(500),
  })
  .strip();
export type UpsertUserPostScriptRequest = z.infer<typeof UpsertUserPostScriptRequestSchema>;

export interface UserWorkspaceSnapshot {
  readonly account_id: string;
  readonly retention_hours: number;
  readonly posts: readonly UserPostRecord[];
}

function clampRetentionHours(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw)) {
    return DEFAULT_USER_POST_RETENTION_HOURS;
  }
  if (raw < MIN_USER_POST_RETENTION_HOURS || raw > MAX_USER_POST_RETENTION_HOURS) {
    return DEFAULT_USER_POST_RETENTION_HOURS;
  }
  return raw;
}

function computePostExpiresAtMs(updatedAtMs: number, retentionHours: number): number {
  return updatedAtMs + retentionHours * MS_PER_HOUR;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function parseHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function safeDecodeUriComponent(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function deriveTitleFromUrl(url: URL): string {
  const segments = url.pathname
    .split("/")
    .map((s) => safeDecodeUriComponent(s).trim())
    .filter((s) => s.length > 0);
  const lastSeg = segments.at(-1);
  if (lastSeg && lastSeg.length >= 3 && !/^[0-9a-f]{16,}$/i.test(lastSeg)) {
    const cleaned = lastSeg.replace(/[-_]+/g, " ").slice(0, 80);
    return `${url.hostname} · ${cleaned}`;
  }
  return `来自 ${url.hostname} 的贴文`;
}

function deriveStatusForPost(
  parsedUnitsCount: number,
  scriptLinesCount: number,
  audioSlicesCount: number,
): UserPostStatus {
  if (audioSlicesCount > 0) {
    return "AUDIO_READY";
  }
  if (scriptLinesCount > 0) {
    return "SCRIPT_READY";
  }
  if (parsedUnitsCount > 0) {
    return "PARSED";
  }
  return "LINK_ADDED";
}

function sanitizeKeySegment(raw: string, fallbackPrefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  if (cleaned.length >= 2) {
    return cleaned;
  }
  return `${fallbackPrefix}_${crypto.randomBytes(3).toString("hex")}`;
}

function buildAudioFileKey(postId: string, lineSeq: number, nowMs: number): string {
  const safePost = sanitizeKeySegment(postId, "post").slice(0, 40);
  const randHex = crypto.randomBytes(3).toString("hex");
  return `aud_${safePost}_s${lineSeq}_${nowMs}_${randHex}`.slice(0, 120);
}

function toScriptLineRecord(line: ScriptLineInput): UserPostScriptLine {
  return {
    line_seq: line.line_seq,
    utterance_id: line.utterance_id,
    utterance_kind: line.utterance_kind as UtteranceKind,
    voice_slot: line.voice_slot,
    emotion: line.emotion as EmotionTag,
    pause_before_ms: line.pause_before_ms,
    display_text: line.display_text,
    ...(line.unit_id ? { unit_id: line.unit_id } : {}),
    ...(line.author_id ? { author_label: line.author_id } : {}),
    ...(line.is_op !== undefined ? { is_op: line.is_op } : {}),
    ...(line.chapter_title ? { chapter_title: line.chapter_title } : {}),
  };
}

function unlinkQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup failure
  }
}

function normalizeExtractedUnits(units: IngestExtractedPostRequest["units"]): UserParsedUnit[] {
  return units.map((u) => ({
    unit_id: u.unit_id,
    unit_kind: u.unit_kind,
    author_label: u.author_label,
    is_op: u.is_op,
    parent_id: u.parent_id,
    depth: u.depth,
    published_offset_hours: u.published_offset_hours,
    raw_text: u.raw_text,
    clean_text: u.clean_text?.trim() || u.raw_text,
    has_image: u.has_image,
  }));
}

function upsertBodyUnit(
  bodies: UserParsedUnit[],
  bodyIds: Set<string>,
  unit: UserParsedUnit,
): void {
  if (bodies.length === 0) {
    bodies.push(unit);
    bodyIds.add(unit.unit_id);
    return;
  }
  const idx = bodies.findIndex((b) => b.unit_id === unit.unit_id);
  if (idx >= 0) {
    bodies[idx] = unit;
  }
}

function upsertCommentUnit(
  commentsById: Map<string, UserParsedUnit>,
  bodyIds: ReadonlySet<string>,
  unit: UserParsedUnit,
): void {
  if (bodyIds.has(unit.unit_id)) {
    return;
  }
  const prev = commentsById.get(unit.unit_id);
  if (!prev || unit.clean_text.length > prev.clean_text.length) {
    commentsById.set(unit.unit_id, unit);
  }
}

function mergeIncrementalUnits(
  existingUnits: readonly UserParsedUnit[],
  incomingUnits: readonly UserParsedUnit[],
): UserParsedUnit[] {
  const bodies = existingUnits.filter((u) => u.unit_kind === "POST_BODY");
  const bodyIds = new Set(bodies.map((b) => b.unit_id));
  const commentsById = new Map<string, UserParsedUnit>(
    existingUnits.filter((u) => u.unit_kind !== "POST_BODY").map((u) => [u.unit_id, u]),
  );

  for (const unit of incomingUnits) {
    if (unit.unit_kind === "POST_BODY") {
      upsertBodyUnit(bodies, bodyIds, unit);
    } else {
      upsertCommentUnit(commentsById, bodyIds, unit);
    }
  }
  return [...bodies, ...commentsById.values()].slice(0, 500);
}

function mergeExtractedUnits(
  existingUnits: readonly UserParsedUnit[],
  incomingUnits: readonly UserParsedUnit[],
  mergeMode: "REPLACE" | "INCREMENTAL",
): UserParsedUnit[] {
  if (mergeMode === "INCREMENTAL") {
    return mergeIncrementalUnits(existingUnits, incomingUnits);
  }
  const incomingHasBody = incomingUnits.some((u) => u.unit_kind === "POST_BODY");
  if (!incomingHasBody && existingUnits.some((u) => u.unit_kind === "POST_BODY")) {
    return mergeIncrementalUnits(existingUnits, incomingUnits);
  }
  return [...incomingUnits].slice(0, 500);
}

function resolveIngestedTitle(
  input: IngestExtractedPostRequest,
  duplicate: UserPostRecord | undefined,
  parsedUrl: URL,
): string {
  if (input.merge_mode === "INCREMENTAL" && duplicate?.title?.trim()) {
    return duplicate.title;
  }
  return input.title?.trim() || duplicate?.title || deriveTitleFromUrl(parsedUrl);
}

export class PersistentUserWorkspaceStore {
  private readonly filePath: string;
  private readonly audioRootDir: string;
  private readonly postsByAccount = new Map<string, UserPostRecord[]>();
  private retentionHours: number = DEFAULT_USER_POST_RETENTION_HOURS;
  private policyUpdatedAtMs: number;

  constructor(
    dataDir: string,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.filePath = path.join(dataDir, "user_workspaces.json");
    this.audioRootDir = path.join(dataDir, "user-audio");
    this.policyUpdatedAtMs = this.nowEpochMs();
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFileOrNullSync(this.filePath);
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed.workspaces)) {
      this.flushToDisk();
      return;
    }
    this.retentionHours = clampRetentionHours(parsed.retention_hours);
    if (typeof parsed.policy_updated_at_ms === "number" && parsed.policy_updated_at_ms > 0) {
      this.policyUpdatedAtMs = parsed.policy_updated_at_ms;
    }
    const nowMs = this.nowEpochMs();
    for (const [accountId, rawPosts] of Object.entries(parsed.workspaces)) {
      if (!Array.isArray(rawPosts)) {
        continue;
      }
      this.loadAccountPostsFromDisk(accountId, rawPosts, nowMs);
    }
    this.flushToDisk();
  }

  private sanitizePrivatePostRecordOnLoad(accountId: string, post: UserPostRecord): UserPostRecord {
    if (post.cache_domain !== "PRIVATE" || post.audio_slices.length === 0) {
      return post;
    }
    this.removeAudioSlicesFromDisk(accountId, post.audio_slices);
    return {
      ...post,
      audio_slices: [],
      status: deriveStatusForPost(post.parsed_units.length, post.script_lines.length, 0),
    };
  }

  private loadAccountPostsFromDisk(
    accountId: string,
    rawPosts: readonly unknown[],
    nowMs: number,
  ): void {
    const validPosts: UserPostRecord[] = [];
    for (const rawItem of rawPosts) {
      const normalized = this.backfillExpiresAtMs(rawItem);
      const checked = UserPostRecordSchema.safeParse(normalized);
      if (!checked.success) {
        continue;
      }
      if (checked.data.expires_at_ms <= nowMs) {
        this.removeAudioSlicesFromDisk(accountId, checked.data.audio_slices);
        continue;
      }
      validPosts.push(this.sanitizePrivatePostRecordOnLoad(accountId, checked.data));
    }
    validPosts.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
    this.postsByAccount.set(accountId, validPosts.slice(0, MAX_POSTS_PER_USER));
  }

  private purgeDiskLegacyPrivateSlicesForAccount(
    accountId: string,
    rawPosts: readonly unknown[],
  ): { readonly purgedPosts: number; readonly removedAudioFiles: number } {
    let purgedPosts = 0;
    let removedAudioFiles = 0;
    for (const rawItem of rawPosts) {
      const checked = UserPostRecordSchema.safeParse(this.backfillExpiresAtMs(rawItem));
      if (!checked.success || checked.data.cache_domain !== "PRIVATE") {
        continue;
      }
      if (checked.data.audio_slices.length === 0) {
        continue;
      }
      this.removeAudioSlicesFromDisk(accountId, checked.data.audio_slices);
      purgedPosts += 1;
      removedAudioFiles += checked.data.audio_slices.length;
    }
    return { purgedPosts, removedAudioFiles };
  }

  private purgeDiskLegacyPrivateSlices(): {
    readonly purgedPosts: number;
    readonly removedAudioFiles: number;
  } {
    const parsed = readJsonFileOrNullSync(this.filePath);
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed.workspaces)) {
      return { purgedPosts: 0, removedAudioFiles: 0 };
    }
    let purgedPosts = 0;
    let removedAudioFiles = 0;
    for (const [accountId, rawPosts] of Object.entries(parsed.workspaces)) {
      if (!Array.isArray(rawPosts)) {
        continue;
      }
      const res = this.purgeDiskLegacyPrivateSlicesForAccount(accountId, rawPosts);
      purgedPosts += res.purgedPosts;
      removedAudioFiles += res.removedAudioFiles;
    }
    return { purgedPosts, removedAudioFiles };
  }

  public purgeLegacyPrivateAudioSlices(): {
    readonly purged_posts: number;
    readonly removed_audio_files: number;
  } {
    let purgedPosts = 0;
    let removedAudioFiles = 0;
    for (const [accountId, posts] of this.postsByAccount.entries()) {
      const updatedPosts = posts.map((post) => {
        if (post.cache_domain !== "PRIVATE" || post.audio_slices.length === 0) {
          return post;
        }
        purgedPosts += 1;
        removedAudioFiles += post.audio_slices.length;
        return this.sanitizePrivatePostRecordOnLoad(accountId, post);
      });
      this.postsByAccount.set(accountId, updatedPosts);
    }
    const diskPurged = this.purgeDiskLegacyPrivateSlices();
    purgedPosts += diskPurged.purgedPosts;
    removedAudioFiles += diskPurged.removedAudioFiles;
    if (purgedPosts > 0) {
      this.flushToDisk();
    }
    return { purged_posts: purgedPosts, removed_audio_files: removedAudioFiles };
  }

  private retainOrPurgeSlicesForDomain(
    accountId: string,
    cacheDomain: CacheDomain,
    existingSlices: readonly UserPostAudioSlice[],
  ): UserPostAudioSlice[] {
    if (cacheDomain === "PRIVATE") {
      if (existingSlices.length > 0) {
        this.removeAudioSlicesFromDisk(accountId, existingSlices);
      }
      return [];
    }
    return [...existingSlices];
  }

  private backfillExpiresAtMs(rawItem: unknown): unknown {
    if (!isPlainRecord(rawItem) || typeof rawItem.expires_at_ms === "number") {
      return rawItem;
    }
    const baseMs =
      typeof rawItem.updated_at_ms === "number" && rawItem.updated_at_ms > 0
        ? rawItem.updated_at_ms
        : this.nowEpochMs();
    return {
      ...rawItem,
      expires_at_ms: computePostExpiresAtMs(baseMs, this.retentionHours),
    };
  }

  private flushToDisk(): void {
    const workspaces: Record<string, readonly UserPostRecord[]> = {};
    for (const [accountId, posts] of this.postsByAccount.entries()) {
      workspaces[accountId] = posts;
    }
    writeSecureJsonFileSync(this.filePath, {
      version: 2,
      retention_hours: this.retentionHours,
      policy_updated_at_ms: this.policyUpdatedAtMs,
      workspaces,
    });
  }

  private pruneExpiredPostsForAccount(accountId: string, nowMs: number): number {
    const existing = this.postsByAccount.get(accountId);
    if (!existing || existing.length === 0) {
      return 0;
    }
    const kept: UserPostRecord[] = [];
    let pruned = 0;
    for (const post of existing) {
      if (post.expires_at_ms <= nowMs) {
        this.removeAudioSlicesFromDisk(accountId, post.audio_slices);
        pruned += 1;
      } else {
        kept.push(post);
      }
    }
    if (pruned > 0) {
      this.postsByAccount.set(accountId, kept);
    }
    return pruned;
  }

  private pruneAllExpiredPosts(nowMs: number): number {
    let totalPruned = 0;
    for (const accountId of this.postsByAccount.keys()) {
      totalPruned += this.pruneExpiredPostsForAccount(accountId, nowMs);
    }
    if (totalPruned > 0) {
      this.flushToDisk();
    }
    return totalPruned;
  }

  public getPolicy(): UserWorkspacePolicy {
    return {
      retention_hours: this.retentionHours,
      default_retention_hours: DEFAULT_USER_POST_RETENTION_HOURS,
      updated_at_ms: this.policyUpdatedAtMs,
    };
  }

  public updatePolicy(retentionHours: number): UserWorkspacePolicyUpdateResult {
    const nowMs = this.nowEpochMs();
    this.retentionHours = clampRetentionHours(retentionHours);
    this.policyUpdatedAtMs = nowMs;

    for (const [accountId, posts] of this.postsByAccount.entries()) {
      const recalculated = posts.map((post) => ({
        ...post,
        expires_at_ms: computePostExpiresAtMs(post.updated_at_ms, this.retentionHours),
      }));
      this.postsByAccount.set(accountId, recalculated);
    }
    const pruned = this.pruneAllExpiredPosts(nowMs);
    this.flushToDisk();
    return {
      retention_hours: this.retentionHours,
      default_retention_hours: DEFAULT_USER_POST_RETENTION_HOURS,
      updated_at_ms: this.policyUpdatedAtMs,
      pruned_expired_posts: pruned,
    };
  }

  private accountAudioDir(accountId: string): string {
    return path.join(this.audioRootDir, sanitizeKeySegment(accountId, "usr"));
  }

  private audioFilePath(accountId: string, audioFileKey: string): string {
    return path.join(this.accountAudioDir(accountId), `${audioFileKey}.bin`);
  }

  private writeAudioFile(accountId: string, audioFileKey: string, bytes: Uint8Array): void {
    const dir = this.accountAudioDir(accountId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.audioFilePath(accountId, audioFileKey), bytes, { mode: 0o600 });
  }

  private removeAudioSlicesFromDisk(
    accountId: string,
    slices: readonly UserPostAudioSlice[],
  ): void {
    for (const slice of slices) {
      unlinkQuietly(this.audioFilePath(accountId, slice.audio_file_key));
    }
  }

  private saveAccountPost(accountId: string, record: UserPostRecord): UserPostRecord {
    const existing = this.postsByAccount.get(accountId) ?? [];
    const next = [record, ...existing.filter((p) => p.post_id !== record.post_id)];
    next.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
    const evicted = next.slice(MAX_POSTS_PER_USER);
    for (const oldPost of evicted) {
      if (oldPost.audio_slices.length > 0) {
        this.removeAudioSlicesFromDisk(accountId, oldPost.audio_slices);
      }
    }
    this.postsByAccount.set(accountId, next.slice(0, MAX_POSTS_PER_USER));
    this.flushToDisk();
    return record;
  }

  public getUserWorkspace(accountId: string): UserWorkspaceSnapshot {
    const pruned = this.pruneExpiredPostsForAccount(accountId, this.nowEpochMs());
    if (pruned > 0) {
      this.flushToDisk();
    }
    const posts = this.postsByAccount.get(accountId) ?? [];
    return {
      account_id: accountId,
      retention_hours: this.retentionHours,
      posts: [...posts],
    };
  }

  public addPostLink(
    accountId: string,
    input: AddUserPostLinkRequest,
    fallbackCacheDomain: CacheDomain,
    traceId: string,
  ): Result<UserPostRecord, BffError> {
    const parsedUrl = parseHttpUrl(input.source_url);
    if (!parsedUrl) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_POST_LINK_URL",
          message: "Post link must be a valid http:// or https:// URL.",
          trace_id: traceId,
        },
      };
    }

    const normalizedUrl = parsedUrl.toString();
    const nowMs = this.nowEpochMs();
    const existingList = this.postsByAccount.get(accountId) ?? [];
    const duplicate = existingList.find((p) => p.source_url === normalizedUrl);
    const title = input.title?.trim() || duplicate?.title || deriveTitleFromUrl(parsedUrl);
    const cacheDomain = input.cache_domain ?? duplicate?.cache_domain ?? fallbackCacheDomain;

    if (duplicate) {
      const audioSlices = this.retainOrPurgeSlicesForDomain(
        accountId,
        cacheDomain,
        duplicate.audio_slices,
      );
      const updated: UserPostRecord = {
        ...duplicate,
        title,
        cache_domain: cacheDomain,
        status: deriveStatusForPost(
          duplicate.parsed_units.length,
          duplicate.script_lines.length,
          audioSlices.length,
        ),
        audio_slices: audioSlices,
        updated_at_ms: nowMs,
        expires_at_ms: computePostExpiresAtMs(nowMs, this.retentionHours),
      };
      return { ok: true, value: this.saveAccountPost(accountId, updated) };
    }

    const postId = `upost_${nowMs}_${crypto.randomBytes(3).toString("hex")}`;
    const created: UserPostRecord = {
      post_id: postId,
      source_url: normalizedUrl,
      source_domain: parsedUrl.hostname.toLowerCase(),
      title,
      cache_domain: cacheDomain,
      status: "LINK_ADDED",
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
      expires_at_ms: computePostExpiresAtMs(nowMs, this.retentionHours),
      parsed_units: [],
      parsed_summary: null,
      script_lines: [],
      audio_slices: [],
    };
    return { ok: true, value: this.saveAccountPost(accountId, created) };
  }

  public getPost(accountId: string, postId: string): UserPostRecord | null {
    const pruned = this.pruneExpiredPostsForAccount(accountId, this.nowEpochMs());
    if (pruned > 0) {
      this.flushToDisk();
    }
    const existingList = this.postsByAccount.get(accountId) ?? [];
    return existingList.find((p) => p.post_id === postId) ?? null;
  }

  public saveParsedPost(
    accountId: string,
    postId: string,
    payload: {
      readonly title: string;
      readonly source_domain: string;
      readonly units: readonly UserParsedUnit[];
      readonly summary: UserParsedSummary;
    },
  ): UserPostRecord | null {
    const existing = this.getPost(accountId, postId);
    if (!existing) {
      return null;
    }
    const nowMs = this.nowEpochMs();
    const shouldKeepCustomTitle =
      existing.title.trim().length > 0 &&
      existing.title !== existing.post_id &&
      !existing.title.startsWith(`来自 ${existing.source_domain}`) &&
      !existing.title.startsWith(`${existing.source_domain} ·`);
    const nextTitle = shouldKeepCustomTitle ? existing.title : payload.title || existing.title;
    const updated: UserPostRecord = {
      ...existing,
      title: nextTitle,
      source_domain: payload.source_domain || existing.source_domain,
      status: deriveStatusForPost(
        payload.units.length,
        existing.script_lines.length,
        existing.audio_slices.length,
      ),
      updated_at_ms: nowMs,
      expires_at_ms: computePostExpiresAtMs(nowMs, this.retentionHours),
      parsed_units: [...payload.units],
      parsed_summary: payload.summary,
    };
    return this.saveAccountPost(accountId, updated);
  }

  public ingestExtractedPost(
    accountId: string,
    input: IngestExtractedPostRequest,
    fallbackCacheDomain: CacheDomain,
    traceId: string,
    detectedLanguages?: {
      readonly primaryLang: string;
      readonly unitLanguages: Readonly<Record<string, string>>;
    },
  ): Result<UserPostRecord, BffError> {
    const parsedUrl = parseHttpUrl(input.source_url);
    if (!parsedUrl) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_POST_LINK_URL",
          message: "Post link must be a valid http:// or https:// URL.",
          trace_id: traceId,
        },
      };
    }

    const normalizedUrl = parsedUrl.toString();
    const nowMs = this.nowEpochMs();
    const existingList = this.postsByAccount.get(accountId) ?? [];
    const duplicate = existingList.find((p) => p.source_url === normalizedUrl);
    const incomingUnits = normalizeExtractedUnits(input.units);
    const mergedUnits = mergeExtractedUnits(
      duplicate?.parsed_units ?? [],
      incomingUnits,
      input.merge_mode,
    );
    const finalUnits: UserParsedUnit[] = mergedUnits.map((unit) => {
      const detectedLang = detectedLanguages?.unitLanguages[unit.unit_id] ?? unit.detected_lang;
      return detectedLang ? { ...unit, detected_lang: detectedLang } : unit;
    });
    const title = resolveIngestedTitle(input, duplicate, parsedUrl);
    const cacheDomain = input.cache_domain ?? duplicate?.cache_domain ?? fallbackCacheDomain;
    const postBodyCount = finalUnits.filter((u) => u.unit_kind === "POST_BODY").length;
    const commentCount = finalUnits.filter((u) => u.unit_kind === "COMMENT").length;
    const rawExcerpt = (
      input.raw_excerpt?.trim() || finalUnits.map((u) => u.raw_text).join("\n\n")
    ).slice(0, 12_000);
    const primaryLang = detectedLanguages?.primaryLang ?? duplicate?.detected_source_lang;
    const summary: UserParsedSummary = {
      parser_kind: "CLIENT_DOM_EXTRACT",
      parsed_at_ms: nowMs,
      source_url: normalizedUrl,
      raw_excerpt: rawExcerpt,
      post_body_count: postBodyCount,
      comment_count: commentCount,
      ...(primaryLang ? { detected_source_lang: primaryLang } : {}),
    };

    const scriptLines = duplicate?.script_lines ?? [];
    const audioSlices = this.retainOrPurgeSlicesForDomain(
      accountId,
      cacheDomain,
      duplicate?.audio_slices ?? [],
    );
    const record: UserPostRecord = {
      post_id: duplicate?.post_id ?? `upost_${nowMs}_${crypto.randomBytes(3).toString("hex")}`,
      source_url: normalizedUrl,
      source_domain: parsedUrl.hostname.toLowerCase(),
      title,
      cache_domain: cacheDomain,
      status: deriveStatusForPost(finalUnits.length, scriptLines.length, audioSlices.length),
      ...(primaryLang ? { detected_source_lang: primaryLang } : {}),
      created_at_ms: duplicate?.created_at_ms ?? nowMs,
      updated_at_ms: nowMs,
      expires_at_ms: computePostExpiresAtMs(nowMs, this.retentionHours),
      parsed_units: finalUnits,
      parsed_summary: summary,
      script_lines: scriptLines,
      audio_slices: audioSlices,
    };
    return { ok: true, value: this.saveAccountPost(accountId, record) };
  }

  public clearParsedPost(accountId: string, postId: string): UserPostRecord | null {
    const existing = this.getPost(accountId, postId);
    if (!existing) {
      return null;
    }
    const nowMs = this.nowEpochMs();
    const updated: UserPostRecord = {
      ...existing,
      status: deriveStatusForPost(0, existing.script_lines.length, existing.audio_slices.length),
      updated_at_ms: nowMs,
      parsed_units: [],
      parsed_summary: null,
    };
    return this.saveAccountPost(accountId, updated);
  }

  public upsertPostScript(
    accountId: string,
    postId: string,
    input: UpsertUserPostScriptRequest,
    fallbackCacheDomain: CacheDomain,
  ): UserPostRecord {
    const nowMs = this.nowEpochMs();
    const existingList = this.postsByAccount.get(accountId) ?? [];
    const existing = existingList.find((p) => p.post_id === postId);
    const sourceUrl = input.source_url?.trim() || existing?.source_url || "";
    const parsedUrl = sourceUrl ? parseHttpUrl(sourceUrl) : null;
    const sourceDomain =
      input.source_domain?.trim() ||
      existing?.source_domain ||
      parsedUrl?.hostname.toLowerCase() ||
      "workbench.local";
    const title = input.title?.trim() || existing?.title || postId;
    const cacheDomain = input.cache_domain ?? existing?.cache_domain ?? fallbackCacheDomain;
    const audioSlices = this.retainOrPurgeSlicesForDomain(
      accountId,
      cacheDomain,
      existing?.audio_slices ?? [],
    );
    const parsedUnits = existing?.parsed_units ?? [];
    const parsedSummary = existing?.parsed_summary ?? null;

    const updated: UserPostRecord = {
      post_id: postId,
      source_url: sourceUrl,
      source_domain: sourceDomain,
      title,
      cache_domain: cacheDomain,
      status: deriveStatusForPost(parsedUnits.length, input.lines.length, audioSlices.length),
      created_at_ms: existing?.created_at_ms ?? nowMs,
      updated_at_ms: nowMs,
      expires_at_ms: computePostExpiresAtMs(nowMs, this.retentionHours),
      parsed_units: parsedUnits,
      parsed_summary: parsedSummary,
      script_lines: [...input.lines],
      audio_slices: audioSlices,
    };
    return this.saveAccountPost(accountId, updated);
  }

  private writePersistedAudioSlices(
    accountId: string,
    postId: string,
    nowMs: number,
    slices: readonly SynthesizedAudioSliceInput[],
  ): { readonly persistedSlices: UserPostAudioSlice[]; readonly writtenKeys: ReadonlySet<string> } {
    const persistedSlices: UserPostAudioSlice[] = [];
    const writtenKeys = new Set<string>();
    try {
      for (const slice of slices) {
        const audioFileKey = buildAudioFileKey(postId, slice.line_seq, nowMs);
        this.writeAudioFile(accountId, audioFileKey, slice.audio_bytes);
        writtenKeys.add(audioFileKey);
        persistedSlices.push({
          line_seq: slice.line_seq,
          utterance_id: slice.utterance_id,
          voice_slot: slice.voice_slot,
          voice_used: slice.voice_used,
          provider_used: slice.provider_used,
          mime_type: slice.mime_type,
          duration_ms: slice.duration_ms,
          audio_bytes: slice.audio_bytes.byteLength,
          cache_hit: slice.cache_hit,
          cost_cny: slice.cost_cny,
          audio_file_key: audioFileKey,
          synthesized_at_ms: nowMs,
        });
      }
      return { persistedSlices, writtenKeys };
    } catch (err) {
      for (const writtenKey of writtenKeys) {
        unlinkQuietly(this.audioFilePath(accountId, writtenKey));
      }
      throw err;
    }
  }

  public recordSynthesizedPost(params: {
    readonly accountId: string;
    readonly postId: string;
    readonly sourceDomain: string;
    readonly cacheDomain: CacheDomain;
    readonly lines: readonly ScriptLineInput[];
    readonly slices: readonly SynthesizedAudioSliceInput[];
    readonly title?: string;
    readonly sourceUrl?: string;
  }): UserPostRecord {
    const nowMs = this.nowEpochMs();
    const existingList = this.postsByAccount.get(params.accountId) ?? [];
    const existing = existingList.find((p) => p.post_id === params.postId);

    const { persistedSlices, writtenKeys } =
      params.cacheDomain === "PRIVATE"
        ? { persistedSlices: [] as UserPostAudioSlice[], writtenKeys: new Set<string>() }
        : this.writePersistedAudioSlices(params.accountId, params.postId, nowMs, params.slices);

    if (existing && existing.audio_slices.length > 0) {
      const obsoleteSlices = existing.audio_slices.filter(
        (slice) => !writtenKeys.has(slice.audio_file_key),
      );
      this.removeAudioSlicesFromDisk(params.accountId, obsoleteSlices);
    }

    const scriptLines = params.lines.map(toScriptLineRecord);
    const existingParsedUnits = existing?.parsed_units ?? [];
    const updated: UserPostRecord = {
      post_id: params.postId,
      source_url: params.sourceUrl ?? existing?.source_url ?? "",
      source_domain: params.sourceDomain || existing?.source_domain || "workbench.local",
      title: params.title ?? existing?.title ?? params.postId,
      cache_domain: params.cacheDomain,
      status: deriveStatusForPost(
        existingParsedUnits.length,
        scriptLines.length,
        persistedSlices.length,
      ),
      created_at_ms: existing?.created_at_ms ?? nowMs,
      updated_at_ms: nowMs,
      expires_at_ms: computePostExpiresAtMs(nowMs, this.retentionHours),
      parsed_units: existingParsedUnits,
      parsed_summary: existing?.parsed_summary ?? null,
      script_lines: scriptLines,
      audio_slices: persistedSlices,
    };
    return this.saveAccountPost(params.accountId, updated);
  }

  public deletePost(accountId: string, postId: string): boolean {
    const existingList = this.postsByAccount.get(accountId);
    if (!existingList) {
      return false;
    }
    const target = existingList.find((p) => p.post_id === postId);
    if (!target) {
      return false;
    }
    this.removeAudioSlicesFromDisk(accountId, target.audio_slices);
    this.postsByAccount.set(
      accountId,
      existingList.filter((p) => p.post_id !== postId),
    );
    this.flushToDisk();
    return true;
  }

  public readAudioSliceBytes(
    accountId: string,
    audioFileKey: string,
  ): { readonly bytes: Uint8Array; readonly mimeType: string } | null {
    if (!SAFE_SEGMENT_RE.test(accountId) || !SAFE_SEGMENT_RE.test(audioFileKey)) {
      return null;
    }
    const pruned = this.pruneExpiredPostsForAccount(accountId, this.nowEpochMs());
    if (pruned > 0) {
      this.flushToDisk();
    }
    const posts = this.postsByAccount.get(accountId) ?? [];
    let matchedMime: string | null = null;
    for (const post of posts) {
      if (post.cache_domain === "PRIVATE") {
        continue;
      }
      const hit = post.audio_slices.find((s) => s.audio_file_key === audioFileKey);
      if (hit) {
        matchedMime = hit.mime_type;
        break;
      }
    }
    if (!matchedMime) {
      return null;
    }
    const targetPath = this.audioFilePath(accountId, audioFileKey);
    if (!fs.existsSync(targetPath)) {
      return null;
    }
    const buf = fs.readFileSync(targetPath);
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      mimeType: matchedMime,
    };
  }

  public deleteAccountWorkspace(accountId: string): void {
    const existing = this.postsByAccount.get(accountId);
    if (existing) {
      this.postsByAccount.delete(accountId);
      this.flushToDisk();
    }
    const dir = this.accountAudioDir(accountId);
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup failure
    }
  }
}
