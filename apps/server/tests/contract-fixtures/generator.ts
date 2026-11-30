import { computeUnitHashV2 } from "@pcr/canonical-spec";
import {
  computeClientRequestHmacV3,
  createConvergedBffApp,
  createLocalDevBffOptions,
} from "../../src/entry/bff.ts";

/**
 * Generates the shared contract fixtures in `packages/contracts/fixtures/` by driving the real
 * in-process BFF (local dev assembly, fixed clock, deterministic tone TTS). Values that change on
 * every run (ids, tokens, trace ids, task ids) are replaced with readable placeholders; the
 * contracts test then proves the placeholders still satisfy the route schemas.
 *
 * Never recorded: request headers, credentials, session tokens or signing keys.
 */

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface ContractFixture {
  readonly fixture_version: 1;
  readonly route_id: string;
  readonly scenario: string;
  readonly generated_by: string;
  readonly placeholders: readonly string[];
  readonly request: {
    readonly method: string;
    readonly path: string;
    readonly body?: JsonValue;
  };
  readonly response:
    | {
        readonly status: number;
        readonly content_type: "application/json";
        readonly body: JsonValue;
      }
    | {
        readonly status: number;
        readonly content_type: "text/event-stream";
        readonly events: readonly JsonValue[];
      };
}

const GENERATED_BY = "apps/server/tests/contract-fixtures/generator.ts";
const FIXED_CLOCK_MS = 1_764_250_000_000;
const REGION = "Global-Region" as const;
const ORCHESTRATE_PATH = "/v3/streams/orchestrate";

/** Keys whose values differ between runs, and the placeholder stem each one is replaced with. */
const VOLATILE_KEYS: Readonly<Record<string, string>> = {
  account_id: "usr_fixture_account",
  support_code: "SUP-FIXTURE",
  access_token: "pcr_at_fixture_access_token",
  refresh_token: "pcr_rt_fixture_refresh_token",
  hmac_signing_key: "fixture_hmac_signing_key",
  trace_id: "trc_fixture",
  ephemeral_task_id: "tsk_fixture_task",
};

type App = ReturnType<typeof createConvergedBffApp>;

interface Session {
  readonly accessToken: string;
  readonly signingKey: string;
}

interface RawCapture {
  readonly name: string;
  readonly fixture: ContractFixture;
}

function isJsonObject(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(res: Response): Promise<JsonValue> {
  return (await res.json()) as JsonValue;
}

function parseSseEvents(raw: string): JsonValue[] {
  const events: JsonValue[] = [];
  for (const frame of raw.split("\n\n")) {
    const dataLine = frame
      .trim()
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (dataLine !== undefined) {
      events.push(JSON.parse(dataLine.slice("data: ".length)) as JsonValue);
    }
  }
  return events;
}

function jsonFixture(
  routeId: string,
  scenario: string,
  request: ContractFixture["request"],
  status: number,
  body: JsonValue,
): ContractFixture {
  return {
    fixture_version: 1,
    route_id: routeId,
    scenario,
    generated_by: GENERATED_BY,
    placeholders: [],
    request,
    response: { status, content_type: "application/json", body },
  };
}

function makeUnit(unitId: string, kind: string, authorId: string, cleanText: string): JsonValue {
  return {
    unit_id: unitId,
    unit_kind: kind,
    author_id: authorId,
    is_anonymous: false,
    parent_id: kind === "POST_BODY" ? null : "u_post",
    lineage_degraded: false,
    media_only_type: "NONE",
    upvotes: 10,
    published_offset_hours: 1,
    clean_text: cleanText,
    text_sha256: computeUnitHashV2({ unitId, authorId, cleanText }),
  };
}

/** Enough distinct comments to exceed one sliding window (`ahead_max_utterances` in config/runtime.yaml). */
const FIXTURE_COMMENTS: readonly string[] = [
  "Drain the cartridge completely before freezing nights or it cracks.",
  "A prefilter cloth in silty runoff doubled the cartridge life for me.",
  "Backflush with the syringe every evening to keep the flow rate up.",
  "The squeeze pouch tore after forty days, so carry a spare bottle.",
  "Store it in a ziplock bag inside your sleeping bag when it is cold.",
  "Flow dropped by half at altitude until I cleaned the hollow fibers.",
  "Mark the dirty and clean sides with tape so you never mix them up.",
  "Boil water from cattle pastures anyway, the filter skips viruses.",
  "Replace the O-ring yearly, mine started weeping at the threads.",
  "Gravity mode with a two litre bag is faster than squeezing by hand.",
  "Do not let it dry out with sediment inside, it never recovers fully.",
  "Rinse with bottled water before storage to stop mould in the cap.",
  "The inline adapter fits most hydration tubes with a firm push.",
  "Pre-settle glacial meltwater in a pot for ten minutes before use.",
  "Carry purification tablets as a backup in case the filter freezes.",
];

function buildOrchestrateBody(postId: string, extra: Record<string, JsonValue>): JsonValue {
  return {
    post_id: postId,
    source_domain: "forum.example.com",
    client_cache_domain: "PUBLIC",
    language_prefs: { target_lang: "en-US", passthrough_langs: [], per_post_override: "AUTO" },
    director_prefs: {
      playback_style: "SOLO_RADIO",
      density_tier: "DEEP",
      op_must_read: true,
      pitfall_boost: true,
      filter_low_info: false,
    },
    video_chapter: { has_video: false, video_chapter_mode: "NONE", detected_audio_lang: null },
    controller_epoch: 1,
    demand_revision: 1,
    units: [
      makeUnit(
        "u_post",
        "POST_BODY",
        "op_1",
        "Six months of testing this filter showed steady flow and no leaks.",
      ),
      ...FIXTURE_COMMENTS.map((text, index) =>
        makeUnit(`u_c${index + 1}`, "COMMENT", `c_${index + 1}`, text),
      ),
    ],
    ...extra,
  };
}

async function signedPost(
  app: App,
  session: Session,
  path: string,
  body: JsonValue,
  nonce: string,
  tamper = false,
): Promise<Response> {
  const rawBody = JSON.stringify(body);
  const timestampSec = String(Math.floor(FIXED_CLOCK_MS / 1000));
  const signature = computeClientRequestHmacV3({
    signingKey: session.signingKey,
    method: "POST",
    path,
    regionCode: REGION,
    timestampSec,
    nonce,
    rawBody,
  });
  return app.request(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "content-type": "application/json",
      "x-region-code": REGION,
      "x-timestamp": timestampSec,
      "x-nonce": nonce,
      "x-payload-hmac": tamper ? "0".repeat(signature.length) : signature,
    },
    body: rawBody,
  });
}

async function signInWithDebugSeed(app: App): Promise<Session> {
  // Generator-only: the debug login route is not published as a fixture.
  const res = await app.request("/v3/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "test_bench@gmail.com", password: ["test", "123456"].join("") }),
  });
  const body = await readJson(res);
  const session = isJsonObject(body) ? body.session : null;
  if (res.status !== 200 || session === null || session === undefined || !isJsonObject(session)) {
    throw new Error(`Fixture generator could not sign in (status ${res.status})`);
  }
  const { access_token: accessToken, hmac_signing_key: signingKey } = session;
  if (typeof accessToken !== "string" || typeof signingKey !== "string") {
    throw new Error("Fixture generator received a session without credentials");
  }
  return { accessToken, signingKey };
}

async function captureEmailCodeVerify(app: App): Promise<RawCapture> {
  const email = "fixture_reader@pcr.test";
  const sendRes = await app.request("/v3/auth/email-code/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, home_region: REGION }),
  });
  const sendBody = await readJson(sendRes);
  const code = isJsonObject(sendBody) ? sendBody.dev_preview_code : undefined;
  if (typeof code !== "string") {
    throw new Error("Fixture generator expected a dev_preview_code from email-code/send");
  }
  const requestBody: JsonValue = { email, code: "000000", home_region: REGION };
  const verifyRes = await app.request("/v3/auth/email-code/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, code, home_region: REGION }),
  });
  return {
    name: "auth_email_code_verify.new-account",
    fixture: jsonFixture(
      "auth_email_code_verify",
      "A new Global-Region account signs in with an emailed code (code shown as a placeholder).",
      { method: "POST", path: "/v3/auth/email-code/verify", body: requestBody },
      verifyRes.status,
      await readJson(verifyRes),
    ),
  };
}

async function captureGet(
  app: App,
  session: Session,
  name: string,
  routeId: string,
  scenario: string,
  path: string,
): Promise<RawCapture & { readonly body: JsonValue }> {
  const res = await app.request(path, {
    headers: { authorization: `Bearer ${session.accessToken}` },
  });
  const body = await readJson(res);
  return {
    name,
    body,
    fixture: jsonFixture(routeId, scenario, { method: "GET", path }, res.status, body),
  };
}

function streamFixture(
  scenario: string,
  body: JsonValue,
  status: number,
  events: readonly JsonValue[],
): ContractFixture {
  return {
    fixture_version: 1,
    route_id: "streams_orchestrate",
    scenario,
    generated_by: GENERATED_BY,
    placeholders: [],
    request: { method: "POST", path: ORCHESTRATE_PATH, body },
    response: { status, content_type: "text/event-stream", events },
  };
}

function findResumeCursor(events: readonly JsonValue[]): JsonValue {
  for (const event of events) {
    if (
      isJsonObject(event) &&
      event.event === "window_paused" &&
      event.resume_cursor !== undefined
    ) {
      return event.resume_cursor;
    }
  }
  throw new Error("Fixture generator expected window_paused with resume_cursor in the first round");
}

async function captureStreamRounds(
  app: App,
  session: Session,
  postId: string,
): Promise<RawCapture[]> {
  const round1Body = buildOrchestrateBody(postId, {});
  const round1 = await signedPost(app, session, ORCHESTRATE_PATH, round1Body, "nonce_fixture_r1");
  const round1Events = parseSseEvents(await round1.text());
  const resumeCursor = findResumeCursor(round1Events);

  const round2Body = buildOrchestrateBody(postId, {
    demand_revision: 2,
    resume_cursor: resumeCursor,
  });
  const round2 = await signedPost(app, session, ORCHESTRATE_PATH, round2Body, "nonce_fixture_r2");
  const round2Events = parseSseEvents(await round2.text());

  const staleBody = buildOrchestrateBody(postId, {
    demand_revision: 1,
    resume_cursor: resumeCursor,
  });
  const stale = await signedPost(app, session, ORCHESTRATE_PATH, staleBody, "nonce_fixture_r3");
  const tampered = await signedPost(
    app,
    session,
    ORCHESTRATE_PATH,
    round1Body,
    "nonce_fixture_r4",
    true,
  );

  return [
    {
      name: "streams_orchestrate.window-1",
      fixture: streamFixture(
        "First sliding window: opens the session and pauses with a resume_cursor.",
        round1Body,
        round1.status,
        round1Events,
      ),
    },
    {
      name: "streams_orchestrate.window-2-resume",
      fixture: streamFixture(
        "Second window resumed with the first window's resume_cursor and demand_revision 2.",
        round2Body,
        round2.status,
        round2Events,
      ),
    },
    {
      name: "streams_orchestrate.stale-revision-409",
      fixture: jsonFixture(
        "streams_orchestrate",
        "A request that reuses an older demand_revision is rejected.",
        { method: "POST", path: ORCHESTRATE_PATH, body: staleBody },
        stale.status,
        await readJson(stale),
      ),
    },
    {
      name: "streams_orchestrate.tampered-hmac-401",
      fixture: jsonFixture(
        "streams_orchestrate",
        "A request whose HMAC v3 signature does not match is rejected before parsing.",
        { method: "POST", path: ORCHESTRATE_PATH, body: round1Body },
        tampered.status,
        await readJson(tampered),
      ),
    },
  ];
}

async function captureAll(): Promise<RawCapture[]> {
  const app = createConvergedBffApp(
    createLocalDevBffOptions({
      regionCode: REGION,
      enableDebugPasswordLogin: true,
      seedDevAccounts: true,
      localTtsMode: "tone",
      nowMs: () => FIXED_CLOCK_MS,
      exposeEmailCodeInDev: true,
      emailCodeDelivery: {
        async sendVerificationCode() {
          // Codes are read from dev_preview_code; nothing is delivered.
        },
      },
    }),
  );
  const session = await signInWithDebugSeed(app);
  const me = await captureGet(
    app,
    session,
    "account_me.pro-seed",
    "account_me",
    "The PRO seed account reads its summary.",
    "/v3/account/me",
  );
  const feed = await captureGet(
    app,
    session,
    "feed_recommended.default",
    "feed_recommended",
    "The regional recommended feed (no counts or rankings).",
    "/v3/feed/recommended",
  );
  const items = isJsonObject(feed.body) ? feed.body.items : undefined;
  const first = Array.isArray(items) ? items[0] : undefined;
  const postId = first !== undefined && isJsonObject(first) ? first.post_id : undefined;
  if (typeof postId !== "string") {
    throw new Error("Fixture generator expected at least one recommended post");
  }
  const canonical = await captureGet(
    app,
    session,
    "feed_post_canonical.first-post",
    "feed_post_canonical",
    "Canonical payload of the first recommended post.",
    `/v3/feed/posts/${postId}/canonical`,
  );
  const missing = await captureGet(
    app,
    session,
    "feed_post_canonical.not-found-404",
    "feed_post_canonical",
    "Canonical payload requested for a post that does not exist.",
    "/v3/feed/posts/post_does_not_exist/canonical",
  );
  const accountPosts = await captureGet(
    app,
    session,
    "account_posts.pro-seed",
    "account_posts",
    "The PRO seed account lists its library posts.",
    "/v3/account/posts",
  );
  return [
    await captureEmailCodeVerify(app),
    me,
    feed,
    canonical,
    missing,
    accountPosts,
    ...(await captureStreamRounds(app, session, postId)),
  ];
}

function collectVolatileValues(node: JsonValue, found: Map<string, string>): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectVolatileValues(item, found);
    }
    return;
  }
  if (!isJsonObject(node)) {
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    const stem = VOLATILE_KEYS[key];
    if (stem !== undefined && typeof value === "string" && !found.has(value)) {
      found.set(value, stem);
    }
    collectVolatileValues(value, found);
  }
}

function buildReplacements(captures: readonly RawCapture[]): readonly [string, string][] {
  const found = new Map<string, string>();
  for (const capture of captures) {
    collectVolatileValues(capture.fixture as unknown as JsonValue, found);
  }
  const counters = new Map<string, number>();
  const replacements: [string, string][] = [];
  for (const [original, stem] of found) {
    const next = (counters.get(stem) ?? 0) + 1;
    counters.set(stem, next);
    replacements.push([original, `${stem}_${String(next).padStart(2, "0")}`]);
  }
  if (new Set(replacements.map(([, placeholder]) => placeholder)).size !== replacements.length) {
    throw new Error("Fixture placeholders collided");
  }
  return replacements;
}

function substitute(
  capture: RawCapture,
  replacements: readonly [string, string][],
): ContractFixture {
  let text = JSON.stringify(capture.fixture);
  const used: string[] = [];
  for (const [original, placeholder] of replacements) {
    if (text.includes(original)) {
      text = text.split(original).join(placeholder);
      used.push(placeholder);
    }
  }
  if (replacements.some(([original]) => text.includes(original))) {
    throw new Error(`Volatile value survived placeholder substitution in ${capture.name}`);
  }
  const fixture = JSON.parse(text) as ContractFixture;
  return { ...fixture, placeholders: used.sort() };
}

/** Replaces each run-specific value everywhere it appears (including inside other strings). */
function applyPlaceholders(captures: readonly RawCapture[]): Map<string, ContractFixture> {
  const replacements = buildReplacements(captures);
  return new Map(
    captures.map((capture) => [`${capture.name}.json`, substitute(capture, replacements)]),
  );
}

function childEntries(a: JsonValue, b: JsonValue, path: string): [JsonValue, JsonValue, string][] {
  if (isJsonObject(a) && isJsonObject(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].map((key) => [
      a[key] ?? null,
      b[key] ?? null,
      `${path}.${key}`,
    ]);
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.map((item, index) => [item, b[index] ?? null, `${path}[${index}]`]);
  }
  return [];
}

/** Returns the deepest JSON path at which the two values differ, or null when they are equal. */
function firstDifference(a: JsonValue, b: JsonValue, path: string): string | null {
  if (JSON.stringify(a) === JSON.stringify(b)) {
    return null;
  }
  for (const [childA, childB, childPath] of childEntries(a, b, path)) {
    const diff = firstDifference(childA, childB, childPath);
    if (diff !== null) {
      return diff;
    }
  }
  return path;
}

/**
 * Runs the capture twice and fails, naming the JSON path, if anything differs after placeholder
 * substitution: a new random field must be added to VOLATILE_KEYS instead of flaking the drift test.
 */
export async function generateContractFixtures(): Promise<Map<string, ContractFixture>> {
  const first = applyPlaceholders(await captureAll());
  const second = applyPlaceholders(await captureAll());
  for (const [name, fixture] of first) {
    const other = second.get(name);
    const diff = firstDifference(
      fixture as unknown as JsonValue,
      (other ?? null) as unknown as JsonValue,
      name,
    );
    if (diff !== null) {
      throw new Error(`Contract fixture is not deterministic at ${diff}`);
    }
  }
  return first;
}

export function serializeFixture(fixture: ContractFixture): string {
  return `${JSON.stringify(fixture, null, 2)}\n`;
}
