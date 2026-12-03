import crypto from "node:crypto";
import type { ClientAuthOutcome, RegionCode, TierCode } from "@pcr/contracts";
import { normalizeAndValidateEmail, type SessionAuthService } from "./session-auth.ts";
import { ClientGatewayError, isProductionEnv } from "./types.ts";

export interface DebugPasswordAccountRecord {
  readonly email: string;
  readonly homeRegion: RegionCode;
  readonly tier: TierCode;
  readonly saltHex: string;
  readonly passwordHash: Buffer;
}

export class DebugPasswordStore {
  readonly #recordsByEmail = new Map<string, DebugPasswordAccountRecord>();

  registerAccount(input: {
    readonly email: string;
    readonly password: string;
    readonly homeRegion: RegionCode;
    readonly tier: TierCode;
  }): void {
    const normalizedEmail = normalizeAndValidateEmail(input.email);
    const saltHex = crypto.randomBytes(16).toString("hex");
    const passwordHash = crypto.scryptSync(input.password, saltHex, 64);
    this.#recordsByEmail.set(normalizedEmail, {
      email: normalizedEmail,
      homeRegion: input.homeRegion,
      tier: input.tier,
      saltHex,
      passwordHash,
    });
  }

  findByEmail(normalizedEmail: string): DebugPasswordAccountRecord | null {
    return this.#recordsByEmail.get(normalizedEmail) ?? null;
  }

  verifyPassword(record: DebugPasswordAccountRecord, candidatePassword: string): boolean {
    const candidateHash = crypto.scryptSync(candidatePassword, record.saltHex, 64);
    if (candidateHash.byteLength !== record.passwordHash.byteLength) {
      return false;
    }
    return crypto.timingSafeEqual(record.passwordHash, candidateHash);
  }
}

export class DebugPasswordLoginService {
  readonly #store: DebugPasswordStore;
  readonly #sessionAuth: SessionAuthService;

  constructor(store: DebugPasswordStore, sessionAuth: SessionAuthService) {
    if (isProductionEnv()) {
      throw new Error("DEBUG_PASSWORD_LOGIN_FORBIDDEN_IN_PRODUCTION");
    }
    this.#store = store;
    this.#sessionAuth = sessionAuth;
  }

  async login(rawEmail: string, password: string): Promise<ClientAuthOutcome> {
    if (isProductionEnv()) {
      throw new ClientGatewayError(404, "RESOURCE_NOT_FOUND", "Route not available");
    }
    const normalizedEmail = normalizeAndValidateEmail(rawEmail);
    const seed = this.#store.findByEmail(normalizedEmail);
    if (seed === null || !this.#store.verifyPassword(seed, password)) {
      throw new ClientGatewayError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }
    if (seed.homeRegion !== this.#sessionAuth.regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Account region ${seed.homeRegion} does not match deployed region ${this.#sessionAuth.regionCode}`,
      );
    }
    const user = await this.#sessionAuth.findOrCreateUserByEmail(
      normalizedEmail,
      seed.homeRegion,
      seed.tier,
    );
    return this.#sessionAuth.issueSessionForUser(user);
  }
}
