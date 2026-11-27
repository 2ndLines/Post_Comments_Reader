import crypto from "node:crypto";
import type {
  AdminRole,
  AdminSessionProfile,
  ErrorCode,
  PasskeyAssertion,
  RegionCode,
} from "@pcr/contracts";

export type PasskeyAlgorithm = "Ed25519" | "ES256";
export type PasskeyChallengePurpose = "login" | "reauth";

export interface AdminAccountRecord {
  readonly adminId: string;
  readonly displayName: string;
  readonly boundRegion: RegionCode;
  readonly assignedRoles: readonly AdminRole[];
  readonly active: boolean;
}

export interface AdminPasskeyCredential {
  readonly credentialId: string;
  readonly adminId: string;
  readonly algorithm: PasskeyAlgorithm;
  readonly publicKeyPem: string;
  signCount: number;
  readonly createdAtEpochMs: number;
  revokedAtEpochMs: number | null;
}

export interface IssuedPasskeyChallenge {
  readonly challengeId: string;
  readonly challengeB64Url: string;
  readonly regionCode: RegionCode;
  readonly purpose: PasskeyChallengePurpose;
  readonly expiresAtEpochMs: number;
}

export interface AdminSessionRecord {
  readonly sessionId: string;
  readonly tokenHash: string;
  readonly adminId: string;
  readonly displayName: string;
  readonly boundRegion: RegionCode;
  readonly assignedRoles: readonly AdminRole[];
  activeRole: AdminRole;
  readonly createdAtEpochMs: number;
  lastActivityAtEpochMs: number;
  reauthValidUntilEpochMs: number | null;
}

export interface IssuedReauthToken {
  readonly reauthTokenId: string;
  readonly adminId: string;
  readonly sessionId: string;
  readonly regionCode: RegionCode;
  readonly targetAction: string;
  readonly verifiedAtEpochMs: number;
  readonly expiresAtEpochMs: number;
  consumed: boolean;
}

export type ApprovalStatus = "PENDING_APPROVAL" | "APPROVED" | "REJECTED";

export interface PendingApprovalTicket<TPayload = Record<string, unknown>> {
  readonly approvalId: string;
  readonly action: string;
  readonly regionCode: RegionCode;
  readonly requesterAdminId: string;
  readonly requesterRole: AdminRole;
  readonly requiredApproverRoles: readonly AdminRole[];
  readonly payload: TPayload;
  readonly reason: string;
  readonly createdAtEpochMs: number;
  readonly expiresAtEpochMs: number;
  status: ApprovalStatus;
  approverAdminId: string | null;
  approvedAtEpochMs: number | null;
}

export class AdminAuthError extends Error {
  readonly statusCode: 400 | 401 | 403 | 404 | 409;
  readonly errorCode: ErrorCode;

  constructor(statusCode: 400 | 401 | 403 | 404 | 409, errorCode: ErrorCode, message: string) {
    super(message);
    this.name = "AdminAuthError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface PasskeyAuthServiceOptions {
  readonly deployedRegion: RegionCode;
  readonly rpId: string;
  readonly origin: string;
  readonly reauthSec: number;
  readonly idleTimeoutSec: number;
  readonly challengeTtlSec?: number;
  readonly approvalTtlSec?: number;
  readonly nowMs?: () => number;
  readonly initialAdmins?: readonly AdminAccountRecord[];
  readonly initialCredentials?: readonly AdminPasskeyCredential[];
}

const DEFAULT_CHALLENGE_TTL_SEC = 120;
const DEFAULT_APPROVAL_TTL_SEC = 1800;
const MIN_AUTH_DATA_BYTES = 37;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

function sha256Buffer(input: string | Uint8Array): Buffer {
  return crypto.createHash("sha256").update(input).digest();
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function decodeBase64Any(input: string): Buffer | null {
  const cleaned = input.trim();
  if (cleaned.length === 0) {
    return null;
  }
  const normalized = cleaned.replaceAll("-", "+").replaceAll("_", "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const buf = Buffer.from(`${normalized}${"=".repeat(padLen)}`, "base64");
  return buf.byteLength > 0 ? buf : null;
}

function timingSafeStringEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

interface ParsedClientData {
  readonly rawBytes: Buffer;
  readonly type: string;
  readonly challenge: string;
  readonly origin: string;
}

function parseClientDataJson(clientDataB64: string): ParsedClientData | null {
  const rawBytes = decodeBase64Any(clientDataB64);
  if (rawBytes === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBytes.toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const rec = parsed as Record<string, unknown>;
  if (
    typeof rec.type !== "string" ||
    typeof rec.challenge !== "string" ||
    typeof rec.origin !== "string"
  ) {
    return null;
  }
  return { rawBytes, type: rec.type, challenge: rec.challenge, origin: rec.origin };
}

interface ParsedAuthData {
  readonly rawBytes: Buffer;
  readonly rpIdHash: Buffer;
  readonly flagsByte: number;
  readonly signCount: number;
}

function parseAuthenticatorData(authDataB64: string): ParsedAuthData | null {
  const rawBytes = decodeBase64Any(authDataB64);
  if (rawBytes === null || rawBytes.byteLength < MIN_AUTH_DATA_BYTES) {
    return null;
  }
  return {
    rawBytes,
    rpIdHash: rawBytes.subarray(0, 32),
    flagsByte: rawBytes.readUInt8(32),
    signCount: rawBytes.readUInt32BE(33),
  };
}

function assertValidPasskeyPublicKey(algorithm: PasskeyAlgorithm, publicKeyPem: string): void {
  let publicKey: crypto.KeyObject;
  try {
    publicKey = crypto.createPublicKey(publicKeyPem);
  } catch {
    throw new AdminAuthError(400, "INVALID_PAYLOAD", "Invalid Passkey public key PEM");
  }
  if (algorithm === "Ed25519") {
    if (publicKey.asymmetricKeyType !== "ed25519") {
      throw new AdminAuthError(400, "INVALID_PAYLOAD", "Public key type must be Ed25519");
    }
    return;
  }
  const curve = publicKey.asymmetricKeyDetails?.namedCurve;
  if (publicKey.asymmetricKeyType !== "ec" || curve !== "prime256v1") {
    throw new AdminAuthError(
      400,
      "INVALID_PAYLOAD",
      "Public key must be EC P-256 (prime256v1) for ES256",
    );
  }
}

function verifyPasskeySignature(params: {
  readonly algorithm: PasskeyAlgorithm;
  readonly publicKeyPem: string;
  readonly signedPayload: Buffer;
  readonly signatureBytes: Buffer;
}): boolean {
  try {
    const publicKey = crypto.createPublicKey(params.publicKeyPem);
    if (params.algorithm === "Ed25519") {
      return crypto.verify(null, params.signedPayload, publicKey, params.signatureBytes);
    }
    return crypto.verify("sha256", params.signedPayload, publicKey, params.signatureBytes);
  } catch {
    return false;
  }
}

function assertMonotonicSignCount(storedSignCount: number, incomingSignCount: number): void {
  if (incomingSignCount < storedSignCount) {
    throw new AdminAuthError(
      401,
      "ADMIN_UNAUTHENTICATED",
      "Passkey signCount regression detected (possible cloned authenticator)",
    );
  }
  if (storedSignCount > 0 && incomingSignCount <= storedSignCount) {
    throw new AdminAuthError(
      401,
      "ADMIN_UNAUTHENTICATED",
      "Passkey signCount did not advance monotonically",
    );
  }
}

function validateClientAndAuthData(params: {
  readonly clientData: ParsedClientData;
  readonly authData: ParsedAuthData;
  readonly expectedChallenge: string;
  readonly expectedOrigin: string;
  readonly expectedRpIdHash: Buffer;
}): void {
  if (params.clientData.type !== "webauthn.get") {
    throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "Invalid WebAuthn ceremony type");
  }
  if (!timingSafeStringEqual(params.expectedChallenge, params.clientData.challenge)) {
    throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "WebAuthn challenge mismatch");
  }
  if (!timingSafeStringEqual(params.expectedOrigin, params.clientData.origin)) {
    throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "WebAuthn origin mismatch");
  }
  if (!crypto.timingSafeEqual(params.authData.rpIdHash, params.expectedRpIdHash)) {
    throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "WebAuthn rpIdHash mismatch");
  }
  const hasUp = (params.authData.flagsByte & FLAG_USER_PRESENT) !== 0;
  const hasUv = (params.authData.flagsByte & FLAG_USER_VERIFIED) !== 0;
  if (!hasUp || !hasUv) {
    throw new AdminAuthError(
      401,
      "ADMIN_UNAUTHENTICATED",
      "Hardware Passkey user presence (UP) and user verification (UV) are required",
    );
  }
}

export class PasskeyAuthService {
  readonly #deployedRegion: RegionCode;
  readonly #rpIdHash: Buffer;
  readonly #origin: string;
  readonly #reauthSec: number;
  readonly #idleTimeoutSec: number;
  readonly #challengeTtlSec: number;
  readonly #approvalTtlSec: number;
  readonly #nowMs: () => number;

  readonly #admins = new Map<string, AdminAccountRecord>();
  readonly #credentials = new Map<string, AdminPasskeyCredential>();
  readonly #challenges = new Map<string, IssuedPasskeyChallenge>();
  readonly #sessionsByTokenHash = new Map<string, AdminSessionRecord>();
  readonly #reauthTokens = new Map<string, IssuedReauthToken>();
  readonly #approvals = new Map<string, PendingApprovalTicket>();

  constructor(options: PasskeyAuthServiceOptions) {
    this.#deployedRegion = options.deployedRegion;
    this.#rpIdHash = sha256Buffer(options.rpId);
    this.#origin = options.origin;
    this.#reauthSec = options.reauthSec;
    this.#idleTimeoutSec = options.idleTimeoutSec;
    this.#challengeTtlSec = options.challengeTtlSec ?? DEFAULT_CHALLENGE_TTL_SEC;
    this.#approvalTtlSec = options.approvalTtlSec ?? DEFAULT_APPROVAL_TTL_SEC;
    this.#nowMs = options.nowMs ?? (() => Date.now());

    for (const admin of options.initialAdmins ?? []) {
      this.#admins.set(admin.adminId, admin);
    }
    for (const cred of options.initialCredentials ?? []) {
      this.#credentials.set(cred.credentialId, { ...cred });
    }
  }

  get reauthSec(): number {
    return this.#reauthSec;
  }

  get idleTimeoutSec(): number {
    return this.#idleTimeoutSec;
  }

  findAdminById(adminId: string): AdminAccountRecord | null {
    return this.#admins.get(adminId) ?? null;
  }

  validateNewCredentialForRegistration(input: {
    readonly credentialId: string;
    readonly adminId: string;
    readonly algorithm: PasskeyAlgorithm;
    readonly publicKeyPem: string;
  }): void {
    const admin = this.#admins.get(input.adminId);
    if (!admin || !admin.active) {
      throw new AdminAuthError(404, "RESOURCE_NOT_FOUND", "Admin account not found or inactive");
    }
    if (admin.boundRegion !== this.#deployedRegion) {
      throw new AdminAuthError(403, "ADMIN_REGION_MISMATCH", "Admin region mismatch");
    }
    if (this.#credentials.has(input.credentialId)) {
      throw new AdminAuthError(
        409,
        "REVISION_CONFLICT",
        "Passkey credential_id is already registered",
      );
    }
    assertValidPasskeyPublicKey(input.algorithm, input.publicKeyPem);
  }

  registerCredential(input: {
    readonly credentialId: string;
    readonly adminId: string;
    readonly algorithm: PasskeyAlgorithm;
    readonly publicKeyPem: string;
  }): AdminPasskeyCredential {
    this.validateNewCredentialForRegistration(input);
    const credential: AdminPasskeyCredential = {
      credentialId: input.credentialId,
      adminId: input.adminId,
      algorithm: input.algorithm,
      publicKeyPem: input.publicKeyPem,
      signCount: 0,
      createdAtEpochMs: this.#nowMs(),
      revokedAtEpochMs: null,
    };
    this.#credentials.set(credential.credentialId, credential);
    return credential;
  }

  issueChallenge(regionCode: RegionCode, purpose: PasskeyChallengePurpose): IssuedPasskeyChallenge {
    if (regionCode !== this.#deployedRegion) {
      throw new AdminAuthError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Challenge region ${regionCode} does not match deployed region ${this.#deployedRegion}`,
      );
    }
    const challenge: IssuedPasskeyChallenge = {
      challengeId: `chg_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      challengeB64Url: crypto.randomBytes(32).toString("base64url"),
      regionCode,
      purpose,
      expiresAtEpochMs: this.#nowMs() + this.#challengeTtlSec * 1000,
    };
    this.#challenges.set(challenge.challengeId, challenge);
    return challenge;
  }

  #consumeChallenge(
    challengeId: string,
    expectedPurpose: PasskeyChallengePurpose,
  ): IssuedPasskeyChallenge {
    const challenge = this.#challenges.get(challengeId);
    // Burn immediately on lookup to guarantee single-use and prevent oracle replay.
    this.#challenges.delete(challengeId);
    if (!challenge) {
      throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "Passkey challenge missing or used");
    }
    if (challenge.purpose !== expectedPurpose || challenge.expiresAtEpochMs <= this.#nowMs()) {
      throw new AdminAuthError(
        401,
        "ADMIN_UNAUTHENTICATED",
        "Passkey challenge expired or invalid",
      );
    }
    return challenge;
  }

  #verifyAssertion(
    assertion: PasskeyAssertion,
    expectedPurpose: PasskeyChallengePurpose,
  ): { readonly admin: AdminAccountRecord; readonly credential: AdminPasskeyCredential } {
    const challenge = this.#consumeChallenge(assertion.challenge_id, expectedPurpose);
    const credential = this.#credentials.get(assertion.credential_id);
    if (!credential || credential.revokedAtEpochMs !== null) {
      throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "Unknown or revoked Passkey");
    }
    const admin = this.#admins.get(credential.adminId);
    if (!admin || !admin.active) {
      throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "Admin account inactive");
    }
    if (admin.boundRegion !== this.#deployedRegion) {
      throw new AdminAuthError(403, "ADMIN_REGION_MISMATCH", "Admin region mismatch");
    }

    const clientData = parseClientDataJson(assertion.client_data_json_b64);
    const authData = parseAuthenticatorData(assertion.authenticator_data_b64);
    const signatureBytes = decodeBase64Any(assertion.signature_b64);
    if (clientData === null || authData === null || signatureBytes === null) {
      throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "Malformed Passkey assertion payload");
    }

    validateClientAndAuthData({
      clientData,
      authData,
      expectedChallenge: challenge.challengeB64Url,
      expectedOrigin: this.#origin,
      expectedRpIdHash: this.#rpIdHash,
    });
    assertMonotonicSignCount(credential.signCount, authData.signCount);

    const signedPayload = Buffer.concat([authData.rawBytes, sha256Buffer(clientData.rawBytes)]);
    const validSig = verifyPasskeySignature({
      algorithm: credential.algorithm,
      publicKeyPem: credential.publicKeyPem,
      signedPayload,
      signatureBytes,
    });
    if (!validSig) {
      throw new AdminAuthError(
        401,
        "ADMIN_UNAUTHENTICATED",
        "Passkey signature verification failed",
      );
    }

    credential.signCount = authData.signCount;
    return { admin, credential };
  }

  loginWithPasskey(
    regionCode: RegionCode,
    assertion: PasskeyAssertion,
  ): { readonly sessionToken: string; readonly session: AdminSessionRecord } {
    if (regionCode !== this.#deployedRegion) {
      throw new AdminAuthError(403, "ADMIN_REGION_MISMATCH", "Login region mismatch");
    }
    const { admin } = this.#verifyAssertion(assertion, "login");
    const nowEpochMs = this.#nowMs();
    const sessionToken = `adm_sess_${crypto.randomBytes(24).toString("base64url")}`;
    const tokenHash = sha256Hex(sessionToken);
    const session: AdminSessionRecord = {
      sessionId: `asess_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      tokenHash,
      adminId: admin.adminId,
      displayName: admin.displayName,
      boundRegion: admin.boundRegion,
      assignedRoles: [...admin.assignedRoles],
      activeRole: "viewer", // Always start in least-privilege read-only role.
      createdAtEpochMs: nowEpochMs,
      lastActivityAtEpochMs: nowEpochMs,
      reauthValidUntilEpochMs: null,
    };
    this.#sessionsByTokenHash.set(tokenHash, session);
    return { sessionToken, session };
  }

  authenticateSession(bearerToken: string): AdminSessionRecord {
    const tokenHash = sha256Hex(bearerToken);
    const session = this.#sessionsByTokenHash.get(tokenHash);
    if (!session) {
      throw new AdminAuthError(401, "ADMIN_UNAUTHENTICATED", "Invalid admin session token");
    }
    if (session.boundRegion !== this.#deployedRegion) {
      throw new AdminAuthError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Session bound region ${session.boundRegion} mismatches ${this.#deployedRegion}`,
      );
    }
    const nowEpochMs = this.#nowMs();
    if (nowEpochMs - session.lastActivityAtEpochMs > this.#idleTimeoutSec * 1000) {
      this.#sessionsByTokenHash.delete(tokenHash);
      throw new AdminAuthError(
        401,
        "ADMIN_SESSION_IDLE_EXPIRED",
        "Admin session expired due to inactivity",
      );
    }
    session.lastActivityAtEpochMs = nowEpochMs;
    return session;
  }

  toSessionProfile(session: AdminSessionRecord): AdminSessionProfile {
    const nowEpochMs = this.#nowMs();
    const validUntil =
      session.reauthValidUntilEpochMs !== null && session.reauthValidUntilEpochMs > nowEpochMs
        ? session.reauthValidUntilEpochMs
        : null;
    return {
      admin_id: session.adminId,
      display_name: session.displayName,
      bound_region: session.boundRegion,
      assigned_roles: [...session.assignedRoles],
      active_role: session.activeRole,
      reauth_valid_until_epoch_ms: validUntil,
      idle_timeout_sec: this.#idleTimeoutSec,
    };
  }

  issueReauthToken(params: {
    readonly session: AdminSessionRecord;
    readonly regionCode: RegionCode;
    readonly targetAction: string;
    readonly assertion: PasskeyAssertion;
  }): IssuedReauthToken {
    if (params.regionCode !== this.#deployedRegion) {
      throw new AdminAuthError(403, "ADMIN_REGION_MISMATCH", "Reauth region mismatch");
    }
    const { admin } = this.#verifyAssertion(params.assertion, "reauth");
    if (admin.adminId !== params.session.adminId) {
      throw new AdminAuthError(
        401,
        "ADMIN_UNAUTHENTICATED",
        "Passkey credential does not belong to active admin session",
      );
    }
    const nowEpochMs = this.#nowMs();
    const token: IssuedReauthToken = {
      reauthTokenId: `reauth_${crypto.randomBytes(20).toString("base64url")}`,
      adminId: params.session.adminId,
      sessionId: params.session.sessionId,
      regionCode: this.#deployedRegion,
      targetAction: params.targetAction,
      verifiedAtEpochMs: nowEpochMs,
      expiresAtEpochMs: nowEpochMs + this.#reauthSec * 1000,
      consumed: false,
    };
    this.#reauthTokens.set(token.reauthTokenId, token);
    params.session.reauthValidUntilEpochMs = token.expiresAtEpochMs;
    return token;
  }

  consumeReauthToken(params: {
    readonly reauthTokenId: string;
    readonly session: AdminSessionRecord;
    readonly expectedAction: string;
  }): IssuedReauthToken {
    const token = this.#reauthTokens.get(params.reauthTokenId);
    if (!token || token.consumed) {
      throw new AdminAuthError(
        401,
        "ADMIN_REAUTH_REQUIRED",
        "Fresh Passkey re-authentication token is required",
      );
    }
    if (
      token.adminId !== params.session.adminId ||
      token.sessionId !== params.session.sessionId ||
      token.regionCode !== this.#deployedRegion ||
      token.targetAction !== params.expectedAction
    ) {
      throw new AdminAuthError(
        401,
        "ADMIN_REAUTH_REQUIRED",
        "Passkey reauth token scope mismatch for target action",
      );
    }
    if (this.#nowMs() > token.expiresAtEpochMs) {
      token.consumed = true;
      throw new AdminAuthError(
        401,
        "ADMIN_REAUTH_REQUIRED",
        "Passkey re-authentication window expired",
      );
    }
    token.consumed = true;
    return token;
  }

  switchActiveRole(params: {
    readonly session: AdminSessionRecord;
    readonly targetRole: AdminRole;
    readonly reauthTokenId: string;
  }): {
    readonly previousRole: AdminRole;
    readonly activeRole: AdminRole;
    readonly switchedAtEpochMs: number;
  } {
    if (!params.session.assignedRoles.includes(params.targetRole)) {
      const detail =
        params.targetRole === "compliance"
          ? "ROLE_SEPARATION_VIOLATION: admin is not assigned compliance role"
          : `Role ${params.targetRole} is not assigned to admin`;
      throw new AdminAuthError(403, "ADMIN_RBAC_FORBIDDEN", detail);
    }
    if (params.targetRole !== "viewer") {
      this.consumeReauthToken({
        reauthTokenId: params.reauthTokenId,
        session: params.session,
        expectedAction: "admin.role.switch",
      });
    }
    const previousRole = params.session.activeRole;
    params.session.activeRole = params.targetRole;
    return {
      previousRole,
      activeRole: params.targetRole,
      switchedAtEpochMs: this.#nowMs(),
    };
  }

  createApprovalTicket<TPayload extends Record<string, unknown>>(params: {
    readonly action: string;
    readonly requesterSession: AdminSessionRecord;
    readonly requiredApproverRoles: readonly AdminRole[];
    readonly payload: TPayload;
    readonly reason: string;
  }): PendingApprovalTicket<TPayload> {
    const nowEpochMs = this.#nowMs();
    const ticket: PendingApprovalTicket<TPayload> = {
      approvalId: `apr_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      action: params.action,
      regionCode: this.#deployedRegion,
      requesterAdminId: params.requesterSession.adminId,
      requesterRole: params.requesterSession.activeRole,
      requiredApproverRoles: [...params.requiredApproverRoles],
      payload: params.payload,
      reason: params.reason,
      createdAtEpochMs: nowEpochMs,
      expiresAtEpochMs: nowEpochMs + this.#approvalTtlSec * 1000,
      status: "PENDING_APPROVAL",
      approverAdminId: null,
      approvedAtEpochMs: null,
    };
    this.#approvals.set(ticket.approvalId, ticket);
    return ticket;
  }

  findApprovalTicket(approvalId: string): PendingApprovalTicket | null {
    return this.#approvals.get(approvalId) ?? null;
  }

  validateApprovalEligibility(params: {
    readonly approvalId: string;
    readonly approverSession: AdminSessionRecord;
  }): PendingApprovalTicket {
    const ticket = this.#approvals.get(params.approvalId);
    if (!ticket) {
      throw new AdminAuthError(404, "RESOURCE_NOT_FOUND", "Approval ticket not found");
    }
    if (ticket.status !== "PENDING_APPROVAL") {
      throw new AdminAuthError(409, "REVISION_CONFLICT", "Approval ticket already finalized");
    }
    if (this.#nowMs() > ticket.expiresAtEpochMs) {
      ticket.status = "REJECTED";
      throw new AdminAuthError(409, "REVISION_CONFLICT", "Approval ticket expired");
    }
    if (ticket.requesterAdminId === params.approverSession.adminId) {
      throw new AdminAuthError(
        403,
        "MAKER_CHECKER_VIOLATION",
        "MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN: approver must be distinct from requester",
      );
    }
    if (!ticket.requiredApproverRoles.includes(params.approverSession.activeRole)) {
      throw new AdminAuthError(
        403,
        "ADMIN_RBAC_FORBIDDEN",
        `Approver active role ${params.approverSession.activeRole} is insufficient for ${ticket.action}`,
      );
    }
    return ticket;
  }

  approveTicket(params: {
    readonly approvalId: string;
    readonly approverSession: AdminSessionRecord;
    readonly reauthTokenId: string;
  }): PendingApprovalTicket {
    const ticket = this.validateApprovalEligibility(params);
    this.consumeReauthToken({
      reauthTokenId: params.reauthTokenId,
      session: params.approverSession,
      expectedAction: "admin.approval.approve",
    });
    ticket.status = "APPROVED";
    ticket.approverAdminId = params.approverSession.adminId;
    ticket.approvedAtEpochMs = this.#nowMs();
    return ticket;
  }
}
