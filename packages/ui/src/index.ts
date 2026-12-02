export { cn, type ClassValue } from "./lib/cn.ts";
export {
  createZodAntdRule,
  type CreateZodAntdRuleOptions,
  type ZodAntdRuleObject,
} from "./lib/zod-antd.ts";
export {
  PcrUiProvider,
  buildPcrAntdTheme,
  type PcrThemeMode,
  type PcrUiProviderProps,
} from "./providers/PcrUiProvider.tsx";
export {
  Badge,
  badgeVariants,
  type BadgeProps,
  type BadgeVariant,
  type BadgeVariantsOptions,
} from "./primitives/badge.tsx";
export {
  Button,
  buttonVariants,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
  type ButtonVariantsOptions,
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
  ConfigDiffViewer,
  classifyDiffLine,
  type ConfigDiffViewerProps,
  type DiffLineKind,
} from "./components/ConfigDiffViewer.tsx";
export {
  ConfirmAction,
  DEFAULT_MIN_REASON_LENGTH,
  canSubmitConfirmAction,
  evaluateConfirmAction,
  guardConfirmActionSubmit,
  type ConfirmActionBlockingCode,
  type ConfirmActionProps,
  type ConfirmActionValidationInput,
  type ConfirmActionValidationResult,
} from "./components/ConfirmAction.tsx";
export {
  CreditText,
  FINANCIAL_MASK_TEXT,
  FINANCIAL_MASK_TEXT_LOCALIZED,
  INVALID_NUMERIC_TEXT,
  formatMicroCurrency,
  formatMillicredits,
  type CreditTextProps,
} from "./components/CreditText.tsx";
export { DetailDrawer, type DetailDrawerProps } from "./components/DetailDrawer.tsx";
export {
  ErrorBoundary,
  type ErrorBoundaryFallbackParams,
  type ErrorBoundaryProps,
} from "./components/ErrorBoundary.tsx";
export {
  CIRCULAR_VALUE,
  JsonViewer,
  REDACTED_VALUE,
  isSensitiveJsonKey,
  redactSensitiveJson,
  scrubSecretStrings,
  type JsonViewerProps,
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
  LOCALE_LABELS,
  REGION_LABELS,
  SUITE_LABELS,
  SUPPORTED_LOCALES,
  TESTBENCH_ENV_LABELS,
  TESTBENCH_ROLE_LABELS,
  ZH_CN_GLOSSARY,
  type GlossaryKey,
  type SupportedLocale,
} from "./i18n/glossary.zh-CN.ts";
export {
  LanguageSwitcher,
  LocaleProvider,
  formatTranslationTemplate,
  useLocale,
  useT,
  type LanguageSwitcherProps,
  type LocaleContextValue,
  type LocaleProviderProps,
  type TranslationParams,
} from "./i18n/locale-context.tsx";
export {
  scanTsxFilesForAsciiViolations,
  scanTsxSourceForAsciiViolations,
  validateLocaleDictionary,
  type DictionaryViolation,
  type TsxLocalizationViolation,
  type TsxSourceFileInput,
  type ValidateDictionaryOptions,
} from "./i18n/lint-helpers.ts";
