import { createContext, useContext, useMemo, useState } from "react";
import { cn } from "../lib/cn.ts";
import {
  type GlossaryKey,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  ZH_CN_GLOSSARY,
} from "./glossary.zh-CN.ts";

export type TranslationParams = Readonly<Record<string, string | number>>;

export interface LocaleContextValue {
  readonly locale: SupportedLocale;
  readonly setLocale: (next: SupportedLocale) => void;
  readonly messages: Readonly<Record<string, string>>;
}

const DEFAULT_LOCALE_CONTEXT: LocaleContextValue = {
  locale: "zh-CN",
  setLocale: () => undefined,
  messages: ZH_CN_GLOSSARY,
};

const LocaleContext = createContext<LocaleContextValue>(DEFAULT_LOCALE_CONTEXT);

export interface LocaleProviderProps {
  readonly locale?: SupportedLocale;
  readonly messages?: Readonly<Record<string, string>>;
  readonly children: React.ReactNode;
}

export function formatTranslationTemplate(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }
  let output = template;
  for (const [paramKey, paramValue] of Object.entries(params)) {
    output = output.replaceAll(`{${paramKey}}`, String(paramValue));
  }
  return output;
}

export function LocaleProvider({
  locale: initialLocale = "zh-CN",
  messages,
  children,
}: LocaleProviderProps) {
  const [locale, setLocale] = useState<SupportedLocale>(initialLocale);
  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      setLocale,
      messages: messages ? { ...ZH_CN_GLOSSARY, ...messages } : ZH_CN_GLOSSARY,
    }),
    [locale, messages],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}

export function useT<TDict extends Readonly<Record<string, string>> = typeof ZH_CN_GLOSSARY>(
  localMessages?: TDict,
): (key: Extract<keyof TDict, string> | GlossaryKey, params?: TranslationParams) => string {
  const ctx = useLocale();
  return useMemo(() => {
    const merged: Readonly<Record<string, string>> = localMessages
      ? { ...ctx.messages, ...localMessages }
      : ctx.messages;
    return (key, params) => {
      const template = merged[key] ?? key;
      return formatTranslationTemplate(template, params);
    };
  }, [ctx.messages, localMessages]);
}

export interface LanguageSwitcherProps {
  readonly className?: string;
}

export function LanguageSwitcher({ className }: LanguageSwitcherProps) {
  const { locale, setLocale } = useLocale();
  const t = useT();

  return (
    <select
      data-slot="language-switcher"
      aria-label={t("language.switcher_label")}
      value={locale}
      onChange={(event) => {
        const next = event.target.value;
        if (SUPPORTED_LOCALES.includes(next as SupportedLocale)) {
          setLocale(next as SupportedLocale);
        }
      }}
      className={cn(
        "h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink",
        className,
      )}
    >
      {SUPPORTED_LOCALES.map((loc) => (
        <option key={loc} value={loc}>
          {LOCALE_LABELS[loc]}
        </option>
      ))}
    </select>
  );
}
