import type { FormRule } from "antd";
import type { ZodType } from "zod";

export type ZodAntdRuleObject = Exclude<FormRule, (...args: never[]) => unknown>;

export interface CreateZodAntdRuleOptions {
  readonly message?: string;
  readonly fallbackMessage?: string;
}

const DEFAULT_FALLBACK_MESSAGE = "输入内容不符合校验要求";
const HAS_CJK_RE = /[\u4e00-\u9fff]/;

function normalizeRuleOptions(
  options?: string | CreateZodAntdRuleOptions,
): CreateZodAntdRuleOptions {
  if (typeof options === "string") {
    return { message: options };
  }
  return options ?? {};
}

function resolveZhErrorMessage(
  issueMessage: string | undefined,
  options: CreateZodAntdRuleOptions,
): string {
  if (options.message !== undefined && options.message.trim().length > 0) {
    return options.message;
  }
  if (issueMessage !== undefined && HAS_CJK_RE.test(issueMessage)) {
    return issueMessage;
  }
  return options.fallbackMessage ?? DEFAULT_FALLBACK_MESSAGE;
}

export function createZodAntdRule<TSchema extends ZodType>(
  schema: TSchema,
  options?: string | CreateZodAntdRuleOptions,
): ZodAntdRuleObject {
  const resolvedOptions = normalizeRuleOptions(options);
  return {
    validator: async (_rule, value: unknown) => {
      const parsed = schema.safeParse(value);
      if (parsed.success) {
        return;
      }
      const firstIssueMessage = parsed.error.issues[0]?.message;
      throw new Error(resolveZhErrorMessage(firstIssueMessage, resolvedOptions));
    },
  };
}
