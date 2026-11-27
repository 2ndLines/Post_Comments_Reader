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
  LOCAL_DEV_SEED_ACCOUNTS,
  type SeedAccountSpec,
  buildSyntheticSampleCatalog,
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
  type LocalDevAssemblyOverrides,
  type LocalDevAssemblyResult,
  createLocalDevGatewayAssembly,
} from "./local-dev-assembly.ts";
export {
  LocalDevTtsSynthesizer,
  type LocalDevTtsSynthesizerOptions,
  type LocalTtsMode,
  buildToneWavBuffer,
  resolveLocalTtsMode,
} from "./local-tts-synthesizer.ts";
export {
  type ClientGatewayRouteDeps,
  authenticateSameRegion,
  extractBearerToken,
  jsonGatewayError,
  registerClientGatewayRoutes,
} from "./routes.ts";
export {
  type AppleIdentityVerifierPort,
  DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER,
  DEFAULT_DEV_EMAIL_HASH_PEPPER,
  DEFAULT_SESSION_TTL_HOURS,
  SessionAuthService,
  type SessionAuthServiceDeps,
  type VerifiedAppleIdentity,
  computeEmailHash,
  computeSessionIdFromToken,
  generateSupportCode,
  maskEmailDisplayName,
  normalizeAndValidateEmail,
  resolveAccountScopePepper,
  resolveEmailHashPepper,
  resolvePositiveIntEnv,
} from "./session-auth.ts";
export {
  type AuthVerifier,
  type AuthenticatedClient,
  ClientGatewayError,
  type ClientGatewayHttpStatus,
  isProductionEnv,
} from "./types.ts";
