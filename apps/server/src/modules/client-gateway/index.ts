export {
  ClientAccountService,
  type ClientAccountServiceDeps,
} from "./account-service.ts";
export {
  type ClientContentPort,
  InMemoryClientContentPort,
  type SyntheticPostEntry,
} from "./content-ports.ts";
export {
  type DebugPasswordAccountRecord,
  DebugPasswordLoginService,
  DebugPasswordStore,
} from "./debug-password-login.ts";
export {
  buildSyntheticSampleCatalog,
  LOCAL_DEV_SEED_ACCOUNTS,
  type SeedAccountSpec,
  seedLocalDevAccounts,
} from "./dev-seed.ts";
export {
  DEFAULT_EMAIL_CODE_MAX_ATTEMPTS,
  DEFAULT_EMAIL_CODE_TTL_SEC,
  type EmailCodeDeliveryPort,
  EmailCodeService,
  type EmailCodeServiceDeps,
} from "./email-code-service.ts";
export {
  createLocalDevGatewayAssembly,
  type LocalDevAssemblyOverrides,
  type LocalDevAssemblyResult,
} from "./local-dev-assembly.ts";
export {
  buildToneWavBuffer,
  LocalDevTtsSynthesizer,
  type LocalDevTtsSynthesizerOptions,
  type LocalTtsMode,
  resolveLocalTtsMode,
} from "./local-tts-synthesizer.ts";
export {
  authenticateSameRegion,
  type ClientGatewayRouteDeps,
  createBearerAndHmacMiddleware,
  createBearerAuthMiddleware,
  createHeaderRegionGuardMiddleware,
  extractBearerToken,
  jsonGatewayError,
  registerClientGatewayRoutes,
} from "./routes.ts";
export {
  type AppleIdentityVerifierPort,
  computeEmailHash,
  computeSessionIdFromToken,
  DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER,
  DEFAULT_DEV_EMAIL_HASH_PEPPER,
  DEFAULT_SESSION_TTL_HOURS,
  generateSupportCode,
  maskEmailDisplayName,
  normalizeAndValidateEmail,
  resolveAccountScopePepper,
  resolveEmailHashPepper,
  resolvePositiveIntEnv,
  SessionAuthService,
  type SessionAuthServiceDeps,
  type VerifiedAppleIdentity,
} from "./session-auth.ts";
export {
  type AuthenticatedClient,
  type AuthVerifier,
  ClientGatewayError,
  type ClientGatewayHttpStatus,
  isProductionEnv,
} from "./types.ts";
