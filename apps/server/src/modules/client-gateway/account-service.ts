import type { QuotasConfig } from "@pcr/config-schema";
import {
  type AccountMeResponse,
  AccountMeResponseSchema,
  type ClientIosPrefs,
  DirectorPrefsSchema,
  LanguagePrefsSchema,
  UpdateAccountPreferencesRequestSchema,
  type UpdateAccountPreferencesResponse,
  UpdateAccountPreferencesResponseSchema,
} from "@pcr/contracts";
import type { ServerDatabasePort, UserPreferencesRecord } from "../../platform/db/uow.ts";
import { computeRemainingMc } from "../quota/ledger-service.ts";
import { ensureCurrentBillingPeriod } from "../quota/period-scheduler.ts";
import {
  buildQuotaReferenceRatesForTier,
  computeNextQuotaResetEpochMs,
  computeRemainingQuotaPct,
} from "./quota-display.ts";
import type { SessionAuthService } from "./session-auth.ts";
import { type AuthenticatedClient, ClientGatewayError } from "./types.ts";

function parseJsonOrNull(raw: string | null): unknown | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseIosPrefsRecord(record: UserPreferencesRecord | null): ClientIosPrefs | null {
  if (record === null) {
    return null;
  }
  const rawLang = parseJsonOrNull(record.languagePrefsJson);
  const rawDirector = parseJsonOrNull(record.directorPrefsJson);
  const langParsed = rawLang !== null ? LanguagePrefsSchema.safeParse(rawLang) : null;
  const dirParsed = rawDirector !== null ? DirectorPrefsSchema.safeParse(rawDirector) : null;
  const language_prefs = langParsed?.success ? langParsed.data : null;
  const director_prefs = dirParsed?.success ? dirParsed.data : null;
  if (language_prefs === null && director_prefs === null) {
    return null;
  }
  return { language_prefs, director_prefs };
}

export interface ClientAccountServiceDeps {
  readonly db: ServerDatabasePort;
  readonly sessionAuth: SessionAuthService;
  readonly quotasConfig: QuotasConfig;
  readonly rateVersion: string;
  readonly nowMs?: () => number;
}

export class ClientAccountService {
  readonly #db: ServerDatabasePort;
  readonly #sessionAuth: SessionAuthService;
  readonly #quotasConfig: QuotasConfig;
  readonly #rateVersion: string;
  readonly #nowMs: () => number;

  constructor(deps: ClientAccountServiceDeps) {
    this.#db = deps.db;
    this.#sessionAuth = deps.sessionAuth;
    this.#quotasConfig = deps.quotasConfig;
    this.#rateVersion = deps.rateVersion;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
  }

  async getAccountMe(client: AuthenticatedClient): Promise<AccountMeResponse> {
    const nowEpochMs = this.#nowMs();
    const loaded = await this.#db.withTransaction(async (tx) => {
      const user = await tx.findUserById(client.userId);
      const prefs = await tx.findUserPreferences(client.userId);
      return { user, prefs };
    });
    if (!loaded.user || loaded.user.status !== "ACTIVE") {
      throw new ClientGatewayError(401, "AUTH_REVOKED", "Account is suspended or erased");
    }
    const { balance } = await ensureCurrentBillingPeriod(this.#db, {
      userId: client.userId,
      tier: client.tier,
      rateVersion: this.#rateVersion,
      quotasConfig: this.#quotasConfig,
      nowEpochMs,
    });
    const displayName = await this.#sessionAuth.resolveMaskedDisplayName(loaded.user);
    const grantedMc = Math.max(0, balance.grantedMc + balance.adjustmentMc);
    const remainingMc = Math.max(0, computeRemainingMc(balance));

    return AccountMeResponseSchema.parse({
      account: {
        account_id: loaded.user.userId,
        support_code: loaded.user.supportCode,
        display_name: displayName,
        home_region: loaded.user.homeRegion,
        tier: balance.tier,
        remaining_mc: remainingMc,
        granted_mc: grantedMc,
        remaining_quota_pct: computeRemainingQuotaPct(remainingMc, grantedMc),
        quota_reset_at_epoch_ms: computeNextQuotaResetEpochMs(nowEpochMs),
      },
      ios_prefs: parseIosPrefsRecord(loaded.prefs),
      quota_reference_rates: buildQuotaReferenceRatesForTier(balance.tier),
    });
  }

  async updatePreferences(
    client: AuthenticatedClient,
    rawBody: unknown,
  ): Promise<UpdateAccountPreferencesResponse> {
    const parsed = UpdateAccountPreferencesRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid preferences payload");
    }
    const req = parsed.data;
    if (req.language_prefs === undefined && req.director_prefs === undefined) {
      throw new ClientGatewayError(
        400,
        "INVALID_PAYLOAD",
        "At least one of language_prefs or director_prefs is required",
      );
    }

    const updatedAt = new Date(this.#nowMs());
    const saved = await this.#db.withTransaction(async (tx) => {
      const existing = await tx.findUserPreferences(client.userId);
      const languagePrefsJson =
        req.language_prefs !== undefined
          ? JSON.stringify(req.language_prefs)
          : (existing?.languagePrefsJson ?? null);
      const directorPrefsJson =
        req.director_prefs !== undefined
          ? JSON.stringify(req.director_prefs)
          : (existing?.directorPrefsJson ?? null);
      return tx.upsertUserPreferences({
        userId: client.userId,
        languagePrefsJson,
        directorPrefsJson,
        updatedAt,
      });
    });

    const iosPrefs = parseIosPrefsRecord(saved) ?? {
      language_prefs: null,
      director_prefs: null,
    };
    return UpdateAccountPreferencesResponseSchema.parse({ ios_prefs: iosPrefs });
  }
}
