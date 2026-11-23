import { asBoolean, asNumber, asString, normalizeUserAccount } from "@/lib/api-normalizers";
import { requestJson, requestSignedJson } from "@/lib/api/core";
import type {
  CacheDomain,
  MountedTaskConfig,
  RegionCode,
  SubscriptionTier,
  UserIosPrefs,
  UserPostRecord,
  UserPostScriptLine,
  UserWorkspacePolicy,
  UserWorkspacePolicyUpdateResult,
  UserWorkspaceResponse,
  WorkbenchUserAccount,
} from "@/types/workbench";

export async function apiLoginAccount(
  email: string,
  password: string,
): Promise<WorkbenchUserAccount> {
  const raw = await requestJson<Record<string, unknown>>("/v2/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return normalizeUserAccount(raw.user ?? raw, raw.session);
}

export async function apiLogoutAccount(
  accountId: string,
): Promise<{ logged_out: boolean; account_id: string | null }> {
  const raw = await requestJson<Record<string, unknown>>("/v2/auth/logout", {
    method: "POST",
    body: JSON.stringify({ account_id: accountId }),
  });
  return {
    logged_out: asBoolean(raw.logged_out, true),
    account_id: typeof raw.account_id === "string" ? raw.account_id : accountId,
  };
}

export async function apiRegisterAccount(input: {
  email: string;
  username: string;
  password: string;
  home_region: RegionCode;
  subscription_tier: SubscriptionTier;
}): Promise<WorkbenchUserAccount> {
  const raw = await requestJson<Record<string, unknown>>("/v2/auth/register", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return normalizeUserAccount(raw.user ?? raw, raw.session);
}

export async function apiBatchSeedAccounts(
  users: Array<{
    email: string;
    username: string;
    home_region: RegionCode;
    subscription_tier: SubscriptionTier;
  }>,
): Promise<WorkbenchUserAccount[]> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users/batch-seed", {
    method: "POST",
    body: JSON.stringify({ users }),
  });
  const list = Array.isArray(raw.users) ? raw.users : [];
  return list.map((item) => normalizeUserAccount(item));
}

export async function apiListUsers(): Promise<WorkbenchUserAccount[]> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users");
  const list = Array.isArray(raw.users) ? raw.users : [];
  return list.map((item) => normalizeUserAccount(item));
}

export async function apiUpdateUser(
  accountId: string,
  patch: {
    home_region?: RegionCode;
    subscription_tier?: SubscriptionTier;
    ios_prefs?: UserIosPrefs;
    mounted_task?: MountedTaskConfig;
    set_remaining_quota_ms?: number;
    reset_daily_calls?: boolean;
  },
): Promise<WorkbenchUserAccount> {
  const raw = await requestJson<Record<string, unknown>>(
    `/v2/ops/users/${encodeURIComponent(accountId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
  return normalizeUserAccount(raw.user ?? raw, raw.session);
}

export async function apiDeleteUser(
  accountId: string,
): Promise<{ deleted: boolean; account_id: string }> {
  const raw = await requestJson<Record<string, unknown>>(
    `/v2/ops/users/${encodeURIComponent(accountId)}`,
    {
      method: "DELETE",
    },
  );
  return {
    deleted: asBoolean(raw.deleted, true),
    account_id: asString(raw.account_id, accountId),
  };
}

export async function apiEraseAccount(
  account: WorkbenchUserAccount,
): Promise<Record<string, unknown>> {
  const res = await requestSignedJson<Record<string, unknown>>({
    account,
    method: "DELETE",
    path: "/v2/account/erasure",
  });
  return res.data;
}

export async function apiFetchUserWorkspace(accountId: string): Promise<UserWorkspaceResponse> {
  const raw = await requestJson<Record<string, unknown>>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/workspace`,
  );
  const posts = Array.isArray(raw.posts) ? (raw.posts as UserPostRecord[]) : [];
  return {
    account_id: asString(raw.account_id, accountId),
    retention_hours: asNumber(raw.retention_hours, 168),
    posts,
  };
}

export async function apiFetchUserWorkspacePolicy(): Promise<UserWorkspacePolicy> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users/workspace-policy");
  return {
    retention_hours: asNumber(raw.retention_hours, 168),
    default_retention_hours: asNumber(raw.default_retention_hours, 168),
    updated_at_ms: asNumber(raw.updated_at_ms, Date.now()),
  };
}

export async function apiUpdateUserWorkspacePolicy(
  retentionHours: number,
): Promise<UserWorkspacePolicyUpdateResult> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users/workspace-policy", {
    method: "PUT",
    body: JSON.stringify({ retention_hours: retentionHours }),
  });
  return {
    retention_hours: asNumber(raw.retention_hours, retentionHours),
    default_retention_hours: asNumber(raw.default_retention_hours, 168),
    updated_at_ms: asNumber(raw.updated_at_ms, Date.now()),
    pruned_expired_posts: asNumber(raw.pruned_expired_posts, 0),
  };
}

export async function apiAddUserPostLink(
  accountId: string,
  payload: {
    source_url: string;
    title?: string;
    cache_domain?: CacheDomain;
  },
): Promise<UserPostRecord> {
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return raw.post;
}

export async function apiSaveUserPostScript(
  accountId: string,
  postId: string,
  payload: {
    title?: string;
    source_url?: string;
    source_domain?: string;
    cache_domain?: CacheDomain;
    lines: readonly UserPostScriptLine[];
  },
): Promise<UserPostRecord> {
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}/script`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
  return raw.post;
}

export async function apiDeleteUserPost(accountId: string, postId: string): Promise<void> {
  await requestJson(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}`,
    { method: "DELETE" },
  );
}

export async function apiParseUserPost(
  accountId: string,
  postId: string,
  options?: { rawContent?: string },
): Promise<UserPostRecord> {
  const body = options?.rawContent ? { raw_content: options.rawContent } : {};
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}/parse`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  return raw.post;
}

export async function apiClearUserPostParsed(
  accountId: string,
  postId: string,
): Promise<UserPostRecord> {
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}/parsed`,
    { method: "DELETE" },
  );
  return raw.post;
}

export function buildUserAudioSliceUrl(accountId: string, audioFileKey: string): string {
  return `/v2/ops/users/${encodeURIComponent(accountId)}/audio/${encodeURIComponent(audioFileKey)}`;
}
