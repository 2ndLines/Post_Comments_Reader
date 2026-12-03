export {
  ConfigDiffViewer,
  type ConfigDiffViewerProps,
  classifyDiffLine,
  type DiffLineKind,
} from "./components/ConfigDiffViewer.tsx";
export {
  ConfirmAction,
  type ConfirmActionBlockingCode,
  type ConfirmActionProps,
  type ConfirmActionValidationInput,
  type ConfirmActionValidationResult,
  canSubmitConfirmAction,
  DEFAULT_MIN_REASON_LENGTH,
  evaluateConfirmAction,
  guardConfirmActionSubmit,
} from "./components/ConfirmAction.tsx";
export {
  CreditText,
  type CreditTextProps,
  FINANCIAL_MASK_TEXT,
  FINANCIAL_MASK_TEXT_LOCALIZED,
  formatMicroCurrency,
  formatMillicredits,
  INVALID_NUMERIC_TEXT,
} from "./components/CreditText.tsx";
export { DetailDrawer, type DetailDrawerProps } from "./components/DetailDrawer.tsx";
export {
  ErrorBoundary,
  type ErrorBoundaryFallbackParams,
  type ErrorBoundaryProps,
} from "./components/ErrorBoundary.tsx";
export {
  CIRCULAR_VALUE,
  isSensitiveJsonKey,
  JsonViewer,
  type JsonViewerProps,
  REDACTED_VALUE,
  redactSensitiveJson,
  scrubSecretStrings,
} from "./components/JsonViewer.tsx";
export { RegionBadge, type RegionBadgeProps } from "./components/RegionBadge.tsx";
export {
  ResourceTable,
  type ResourceTableProps,
  type ResourceTableSize,
} from "./components/ResourceTable.tsx";
export { RoleSwitcher, type RoleSwitcherProps } from "./components/RoleSwitcher.tsx";
export { UsageBreakdown, type UsageBreakdownProps } from "./components/UsageBreakdown.tsx";
export {
  ADMIN_ROLE_LABELS,
  EVIDENCE_MODE_LABELS,
  GATE_FULL_NAMES,
  type GlossaryKey,
  LOCALE_LABELS,
  REGION_LABELS,
  SUITE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  TESTBENCH_ENV_LABELS,
  TESTBENCH_ROLE_LABELS,
  ZH_CN_GLOSSARY,
} from "./i18n/glossary.zh-CN.ts";
export {
  type DictionaryViolation,
  scanTsxFilesForAsciiViolations,
  scanTsxSourceForAsciiViolations,
  type TsxLocalizationViolation,
  type TsxSourceFileInput,
  type ValidateDictionaryOptions,
  validateLocaleDictionary,
} from "./i18n/lint-helpers.ts";
export {
  formatTranslationTemplate,
  LanguageSwitcher,
  type LanguageSwitcherProps,
  type LocaleContextValue,
  LocaleProvider,
  type LocaleProviderProps,
  type TranslationParams,
  useLocale,
  useT,
} from "./i18n/locale-context.tsx";
export { type ClassValue, cn } from "./lib/cn.ts";
export {
  type CreateZodAntdRuleOptions,
  createZodAntdRule,
  type ZodAntdRuleObject,
} from "./lib/zod-antd.ts";
export {
  Badge,
  type BadgeProps,
  type BadgeVariant,
  type BadgeVariantsOptions,
  badgeVariants,
} from "./primitives/badge.tsx";
export {
  Button,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
  type ButtonVariantsOptions,
  buttonVariants,
} from "./primitives/button.tsx";
export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./primitives/card.tsx";
export {
  buildPcrAntdTheme,
  type PcrThemeMode,
  PcrUiProvider,
  type PcrUiProviderProps,
} from "./providers/PcrUiProvider.tsx";
