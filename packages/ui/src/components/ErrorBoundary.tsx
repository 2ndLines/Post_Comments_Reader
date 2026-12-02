import { Alert } from "antd";
import { ShieldAlert } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { cn } from "../lib/cn.ts";
import { Button } from "../primitives/button.tsx";

export interface ErrorBoundaryFallbackParams {
  readonly reset: () => void;
}

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly title?: string;
  readonly description?: string;
  readonly resetLabel?: string;
  readonly onError?: (error: Error, errorInfo: ErrorInfo) => void;
  readonly onReset?: () => void;
  readonly fallback?: ReactNode | ((params: ErrorBoundaryFallbackParams) => ReactNode);
  readonly className?: string;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
}

const DEFAULT_ERROR_TITLE = "视图加载异常";
const DEFAULT_ERROR_DESCRIPTION = "当前局部视图出现异常，已自动隔离故障，不影响其余功能区域。";
const DEFAULT_RESET_LABEL = "重新加载视图";

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override readonly state: ErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.props.onError?.(error, errorInfo);
  }

  private readonly handleReset = (): void => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { fallback, title, description, resetLabel, className } = this.props;
    if (typeof fallback === "function") {
      return fallback({ reset: this.handleReset });
    }
    if (fallback !== undefined) {
      return fallback;
    }

    return (
      <div
        data-slot="error-boundary"
        className={cn(
          "min-w-0 space-y-3 rounded-[var(--radius-card)] border border-rule bg-surface p-4",
          className,
        )}
      >
        <Alert
          type="error"
          showIcon
          icon={<ShieldAlert className="size-4 shrink-0" aria-hidden="true" />}
          title={title ?? DEFAULT_ERROR_TITLE}
          description={description ?? DEFAULT_ERROR_DESCRIPTION}
        />
        <div className="flex justify-end">
          <Button size="sm" variant="default" onClick={this.handleReset}>
            {resetLabel ?? DEFAULT_RESET_LABEL}
          </Button>
        </div>
      </div>
    );
  }
}
