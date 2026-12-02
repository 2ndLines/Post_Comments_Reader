import { Alert, Form, Input } from "antd";
import { KeyRound, ShieldAlert, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "../lib/cn.ts";
import { Badge } from "../primitives/badge.tsx";
import { Button } from "../primitives/button.tsx";

export const DEFAULT_MIN_REASON_LENGTH = 4;
const CLOCK_TICK_INTERVAL_MS = 1_000;

export interface ConfirmActionValidationInput {
  readonly reason: string;
  readonly minReasonLength?: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs: number;
}

export type ConfirmActionBlockingCode = "REASON_REQUIRED" | "REAUTH_REQUIRED" | null;

export interface ConfirmActionValidationResult {
  readonly canSubmit: boolean;
  readonly reasonValid: boolean;
  readonly reauthValid: boolean;
  readonly remainingReauthSec: number;
  readonly blockingCode: ConfirmActionBlockingCode;
}

function clampMinReasonLength(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_MIN_REASON_LENGTH;
  }
  const truncated = Math.trunc(raw);
  return truncated >= 1 ? truncated : DEFAULT_MIN_REASON_LENGTH;
}

export function evaluateConfirmAction(
  input: ConfirmActionValidationInput,
): ConfirmActionValidationResult {
  const minLen = clampMinReasonLength(input.minReasonLength);
  const reasonValid = input.reason.trim().length >= minLen;

  const validUntil = input.reauthValidUntilEpochMs;
  const hasFiniteWindow =
    validUntil !== null && Number.isFinite(validUntil) && Number.isFinite(input.nowMs);
  const remainingMs = hasFiniteWindow ? validUntil - input.nowMs : 0;
  const reauthValid = hasFiniteWindow && remainingMs > 0;
  const remainingReauthSec = reauthValid ? Math.ceil(remainingMs / 1000) : 0;

  let blockingCode: ConfirmActionBlockingCode = null;
  if (!reauthValid) {
    blockingCode = "REAUTH_REQUIRED";
  } else if (!reasonValid) {
    blockingCode = "REASON_REQUIRED";
  }

  return {
    canSubmit: reasonValid && reauthValid,
    reasonValid,
    reauthValid,
    remainingReauthSec,
    blockingCode,
  };
}

export function canSubmitConfirmAction(input: ConfirmActionValidationInput): boolean {
  return evaluateConfirmAction(input).canSubmit;
}

export function guardConfirmActionSubmit(
  input: ConfirmActionValidationInput,
  onConfirm: (payload: { readonly reason: string }) => void | Promise<void>,
): boolean {
  const result = evaluateConfirmAction(input);
  if (!result.canSubmit) {
    return false;
  }
  void onConfirm({ reason: input.reason.trim() });
  return true;
}

export interface ConfirmActionProps {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel?: string;
  readonly variant?: "default" | "destructive";
  readonly minReasonLength?: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly requireMakerChecker?: boolean;
  readonly makerCheckerNotice?: string;
  readonly localizedOnly?: boolean;
  readonly initialReason?: string;
  readonly reason?: string;
  readonly onReasonChange?: (value: string) => void;
  readonly submitting?: boolean;
  readonly onRequestReauth?: () => void;
  readonly onConfirm: (payload: { readonly reason: string }) => void | Promise<void>;
  readonly onCancel?: () => void;
  readonly className?: string;
}

const DEFAULT_MAKER_CHECKER_NOTICE =
  "该高危操作启用双人审批（Maker-Checker）：提交后需另一名具备审批权限的管理员复核生效。";
const DEFAULT_MAKER_CHECKER_NOTICE_LOCALIZED =
  "该高危操作启用双人审批：提交后需另一名具备审批权限的管理员复核生效。";

function useLiveClockMs(controlledNowMs: number | undefined): number {
  const [clockMs, setClockMs] = useState<number>(Number.NaN);

  useEffect(() => {
    if (controlledNowMs !== undefined) {
      return undefined;
    }
    setClockMs(Date.now());
    const timerId = setInterval(() => {
      setClockMs(Date.now());
    }, CLOCK_TICK_INTERVAL_MS);
    return () => {
      clearInterval(timerId);
    };
  }, [controlledNowMs]);

  return controlledNowMs ?? clockMs;
}

function formatReauthBadgeText(
  reauthValid: boolean,
  remainingReauthSec: number,
  localizedOnly: boolean,
): string {
  if (!reauthValid) {
    return "未重验或已过期";
  }
  const unit = localizedOnly ? "秒" : "sec";
  return `有效（剩余 ${remainingReauthSec} ${unit}）`;
}

function ReauthStatusRow({
  reauthValid,
  remainingReauthSec,
  localizedOnly,
  onRequestReauth,
}: {
  readonly reauthValid: boolean;
  readonly remainingReauthSec: number;
  readonly localizedOnly: boolean;
  readonly onRequestReauth?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rule bg-paper px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <KeyRound className="size-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
        <span className="text-ink-2">
          {localizedOnly ? "通行密钥重验状态" : "Passkey 重验状态"}
        </span>
        <Badge variant={reauthValid ? "ok" : "destructive"}>
          {formatReauthBadgeText(reauthValid, remainingReauthSec, localizedOnly)}
        </Badge>
      </div>
      {!reauthValid && onRequestReauth ? (
        <Button size="sm" variant="outline" onClick={onRequestReauth}>
          {localizedOnly ? "执行通行密钥重验" : "执行 Passkey 重验"}
        </Button>
      ) : null}
    </div>
  );
}

function blockingMessage(
  code: ConfirmActionBlockingCode,
  minLen: number,
  localizedOnly: boolean,
): string {
  if (code === "REAUTH_REQUIRED") {
    return localizedOnly ? "需完成有效通行密钥重验后方可提交" : "需完成有效 Passkey 重验后方可提交";
  }
  if (code === "REASON_REQUIRED") {
    return `还需补充操作原因（至少 ${minLen} 字）`;
  }
  return "校验通过，可执行受控提交";
}

export function ConfirmAction({
  title,
  description,
  confirmLabel = "确认执行",
  variant = "destructive",
  minReasonLength = DEFAULT_MIN_REASON_LENGTH,
  reauthValidUntilEpochMs,
  nowMs,
  requireMakerChecker = false,
  makerCheckerNotice,
  localizedOnly = false,
  initialReason = "",
  reason: controlledReason,
  onReasonChange,
  submitting = false,
  onRequestReauth,
  onConfirm,
  onCancel,
  className,
}: ConfirmActionProps) {
  const [uncontrolledReason, setUncontrolledReason] = useState<string>(initialReason);
  const currentReason = controlledReason ?? uncontrolledReason;
  const effectiveMinLen = clampMinReasonLength(minReasonLength);
  const renderNowMs = useLiveClockMs(nowMs);
  const effectiveMakerCheckerNotice =
    makerCheckerNotice ??
    (localizedOnly ? DEFAULT_MAKER_CHECKER_NOTICE_LOCALIZED : DEFAULT_MAKER_CHECKER_NOTICE);
  const reasonPlaceholder = localizedOnly
    ? "请输入操作原因说明..."
    : "例如：INC-2026-0412 应急故障隔离与恢复";

  const validation = evaluateConfirmAction({
    reason: currentReason,
    minReasonLength: effectiveMinLen,
    reauthValidUntilEpochMs,
    nowMs: renderNowMs,
  });

  function handleReasonUpdate(nextValue: string) {
    if (controlledReason === undefined) {
      setUncontrolledReason(nextValue);
    }
    onReasonChange?.(nextValue);
  }

  function handleFinish() {
    if (submitting) {
      return;
    }
    const submitNowMs = nowMs ?? Date.now();
    guardConfirmActionSubmit(
      {
        reason: currentReason,
        minReasonLength: effectiveMinLen,
        reauthValidUntilEpochMs,
        nowMs: submitNowMs,
      },
      onConfirm,
    );
  }

  return (
    <Form
      layout="vertical"
      data-slot="confirm-action"
      data-confirm-disabled={validation.canSubmit ? "false" : "true"}
      data-blocking-code={validation.blockingCode ?? "NONE"}
      onFinish={handleFinish}
      className={cn(
        "min-w-0 space-y-3 rounded-[var(--radius-card)] border border-rule-2 bg-surface p-4",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <h3 className="m-0 text-sm font-semibold text-ink">{title}</h3>
          <p className="m-0 text-xs text-ink-muted">{description}</p>
        </div>
      </div>

      {requireMakerChecker ? (
        <div data-maker-checker="required">
          <Alert
            type="info"
            showIcon
            icon={<Users className="size-3.5 shrink-0" aria-hidden="true" />}
            title={effectiveMakerCheckerNotice}
            className="text-xs"
          />
        </div>
      ) : null}

      <ReauthStatusRow
        reauthValid={validation.reauthValid}
        remainingReauthSec={validation.remainingReauthSec}
        localizedOnly={localizedOnly}
        {...(onRequestReauth ? { onRequestReauth } : {})}
      />

      <Form.Item
        label={
          <span className="text-xs font-medium text-ink-2">
            操作原因（必填，至少 {effectiveMinLen} 个非空白字符，记入只追加审计日志）
          </span>
        }
        className="mb-0"
      >
        <Input.TextArea
          rows={2}
          aria-required="true"
          aria-label="操作原因"
          value={currentReason}
          onChange={(event) => handleReasonUpdate(event.target.value)}
          placeholder={reasonPlaceholder}
          className="w-full text-xs"
        />
      </Form.Item>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-[11px] text-ink-muted">
          {blockingMessage(validation.blockingCode, effectiveMinLen, localizedOnly)}
        </span>
        <div className="flex items-center gap-2">
          {onCancel ? (
            <Button size="sm" variant="outline" onClick={onCancel}>
              取消
            </Button>
          ) : null}
          <Button
            type="submit"
            size="sm"
            variant={variant}
            disabled={!validation.canSubmit || submitting}
          >
            {submitting ? "提交中..." : confirmLabel}
          </Button>
        </div>
      </div>
    </Form>
  );
}
