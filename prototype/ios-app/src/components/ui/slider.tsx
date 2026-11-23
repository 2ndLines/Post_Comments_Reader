import { rubberband } from '@/lib/fluid-spring';
import { cn } from '@/lib/utils';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react';

export interface SliderProps {
  readonly valueSec: number;
  readonly maxSec: number;
  readonly disabled?: boolean;
  /** True while more content is still arriving: the last stretch of the track is not seekable. */
  readonly isOpenEnded?: boolean;
  readonly 'aria-label': string;
  readonly onSeekSec: (nextSec: number) => void;
  readonly className?: string;
}

const OPEN_END_TAIL_RATIO = 0.1;

export function Slider({
  valueSec,
  maxSec,
  disabled = false,
  isOpenEnded = false,
  'aria-label': ariaLabel,
  onSeekSec,
  className
}: SliderProps): ReactNode {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [edgeStretchPx, setEdgeStretchPx] = useState(0);

  const safeMax = Math.max(1, maxSec);
  const readySpan = isOpenEnded ? 1 - OPEN_END_TAIL_RATIO : 1;
  const clampedVal = Math.max(0, Math.min(safeMax, valueSec));
  const pct = (clampedVal / safeMax) * readySpan * 100;

  const updateFromClientX = (clientX: number): void => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const widthPx = Math.max(1, rect.width);
    const rawOffsetPx = clientX - rect.left;

    if (rawOffsetPx < 0) {
      setEdgeStretchPx(Math.max(-5, rubberband(rawOffsetPx, 48, 0.35)));
    } else if (rawOffsetPx > widthPx) {
      setEdgeStretchPx(Math.min(5, rubberband(rawOffsetPx - widthPx, 48, 0.35)));
    } else if (edgeStretchPx !== 0) {
      setEdgeStretchPx(0);
    }

    const ratio = Math.max(0, Math.min(1, rawOffsetPx / (widthPx * readySpan)));
    onSeekSec(Math.round(ratio * safeMax));
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (disabled || event.button !== 0) return;
    activePointerIdRef.current = event.pointerId;
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setIsScrubbing(true);
    updateFromClientX(event.clientX);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!isScrubbing || activePointerIdRef.current !== event.pointerId) return;
    updateFromClientX(event.clientX);
  };

  const endScrubbing = (event: PointerEvent<HTMLDivElement>): void => {
    if (activePointerIdRef.current !== event.pointerId) return;
    activePointerIdRef.current = null;
    if (
      typeof event.currentTarget.hasPointerCapture === 'function' &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsScrubbing(false);
    setEdgeStretchPx(0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      onSeekSec(Math.min(safeMax, clampedVal + 5));
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      onSeekSec(Math.max(0, clampedVal - 5));
    }
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={clampedVal}
      aria-disabled={disabled ? 'true' : undefined}
      data-slot="slider"
      data-scrubbing={isScrubbing ? 'true' : 'false'}
      data-open-ended={isOpenEnded ? 'true' : 'false'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endScrubbing}
      onPointerCancel={endScrubbing}
      onKeyDown={handleKeyDown}
      className={cn(
        'group relative flex min-h-[44px] w-full items-center touch-none select-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring rounded-lg',
        disabled && 'cursor-not-allowed opacity-45',
        className
      )}
      style={
        edgeStretchPx !== 0
          ? { transform: `translateX(${edgeStretchPx.toFixed(2)}px)` }
          : { transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)' }
      }
    >
      <div
        className={cn(
          'relative h-[9px] w-full overflow-hidden rounded-full bg-secondary transition-transform duration-150 ease-out',
          isScrubbing ? 'scale-y-100' : 'scale-y-[0.56] group-hover:scale-y-[0.78]'
        )}
      >
        {isOpenEnded ? (
          <div
            aria-hidden="true"
            data-slot="slider-open-end"
            className="absolute inset-y-0 right-0 w-[10%] opacity-45 bg-[repeating-linear-gradient(90deg,var(--muted-foreground)_0_2px,transparent_2px_6px)]"
          />
        ) : null}
        <div
          className={cn(
            'h-full w-full rounded-full bg-primary',
            !isScrubbing && 'transition-transform duration-150 ease-out'
          )}
          style={{ transform: `translateX(${pct - 100}%)` }}
        />
      </div>
      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 left-0',
          !isScrubbing && 'transition-transform duration-150 ease-out'
        )}
        style={{ transform: `translateX(${pct}%)` }}
      >
        <div
          className={cn(
            'h-[18px] w-[18px] -translate-x-1/2 rounded-full border-2 border-primary bg-card shadow-sm transition-[transform,box-shadow] duration-150 ease-out',
            isScrubbing ? 'scale-100 shadow-md' : 'scale-[0.78] group-hover:scale-[0.89]'
          )}
        />
      </div>
    </div>
  );
}
