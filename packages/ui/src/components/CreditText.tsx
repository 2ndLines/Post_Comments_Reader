import type { CurrencyCode } from "@pcr/contracts";
import { cn } from "../lib/cn.ts";

export const FINANCIAL_MASK_TEXT = "••••（仅 owner 可见）";
export const FINANCIAL_MASK_TEXT_LOCALIZED = "••••（仅所有者可见）";
export const INVALID_NUMERIC_TEXT = "--";

const CURRENCY_SYMBOLS: Readonly<Record<CurrencyCode, string>> = {
  CNY: "¥",
  USD: "$",
};

function formatBigIntWithCommas(value: bigint): string {
  const digits = value.toString();
  let out = "";
  let count = 0;
  for (let idx = digits.length - 1; idx >= 0; idx -= 1) {
    if (count > 0 && count % 3 === 0) {
      out = `,${out}`;
    }
    out = `${digits.charAt(idx)}${out}`;
    count += 1;
  }
  return out;
}

export function formatMillicredits(
  amountMc: number,
  signed = false,
  localizedOnly = false,
): string {
  if (!Number.isFinite(amountMc)) {
    return INVALID_NUMERIC_TEXT;
  }
  const truncated = BigInt(Math.trunc(amountMc));
  const isNegative = truncated < 0n;
  const abs = isNegative ? -truncated : truncated;
  const sign = isNegative ? "-" : signed && truncated > 0n ? "+" : "";
  const wholeCredits = abs / 1000n;
  const fracMc = (abs % 1000n).toString().padStart(3, "0");
  const mcFormatted = formatBigIntWithCommas(abs);
  const creditsFormatted = `${formatBigIntWithCommas(wholeCredits)}.${fracMc}`;
  if (localizedOnly) {
    return `${sign}${mcFormatted} 毫点（${sign}${creditsFormatted} 额度）`;
  }
  return `${sign}${mcFormatted} mc (${sign}${creditsFormatted} cr)`;
}

function trimLosslessFraction(sixDigits: string): string {
  let end = sixDigits.length;
  while (end > 2 && sixDigits.charAt(end - 1) === "0") {
    end -= 1;
  }
  return sixDigits.slice(0, end);
}

export function formatMicroCurrency(amountMicros: number, currency: CurrencyCode): string {
  if (!Number.isFinite(amountMicros)) {
    return INVALID_NUMERIC_TEXT;
  }
  const truncated = BigInt(Math.trunc(amountMicros));
  const isNegative = truncated < 0n;
  const abs = isNegative ? -truncated : truncated;
  const sign = isNegative ? "-" : "";
  const whole = abs / 1_000_000n;
  const rawFrac = (abs % 1_000_000n).toString().padStart(6, "0");
  const losslessFrac = trimLosslessFraction(rawFrac);
  return `${sign}${CURRENCY_SYMBOLS[currency]}${formatBigIntWithCommas(whole)}.${losslessFrac}`;
}

export type CreditTextProps =
  | {
      readonly kind: "mc";
      readonly amountMc: number;
      readonly signed?: boolean;
      readonly localizedOnly?: boolean;
      readonly className?: string;
    }
  | {
      readonly kind: "currency";
      readonly amountMicros: number;
      readonly currency: CurrencyCode;
      readonly financialVisible: boolean;
      readonly localizedOnly?: boolean;
      readonly className?: string;
    };

export function CreditText(props: CreditTextProps) {
  const localizedOnly = props.localizedOnly ?? false;

  if (props.kind === "mc") {
    return (
      <span
        data-slot="credit-text"
        data-kind="mc"
        data-masked="false"
        className={cn("font-mono tabular-nums", props.className)}
      >
        {formatMillicredits(props.amountMc, props.signed ?? false, localizedOnly)}
      </span>
    );
  }

  if (!props.financialVisible) {
    return (
      <span
        data-slot="credit-text"
        data-kind="currency"
        data-masked="true"
        className={cn("font-mono text-ink-muted select-none", props.className)}
      >
        {localizedOnly ? FINANCIAL_MASK_TEXT_LOCALIZED : FINANCIAL_MASK_TEXT}
      </span>
    );
  }

  return (
    <span
      data-slot="credit-text"
      data-kind="currency"
      data-masked="false"
      className={cn("font-mono tabular-nums", props.className)}
    >
      {formatMicroCurrency(props.amountMicros, props.currency)}
    </span>
  );
}
