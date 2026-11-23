import {
  FluidSpring,
  VelocityTracker,
  prefersReducedMotion,
  projectMomentum,
  rubberband
} from '@/lib/fluid-spring';
import { cn } from '@/lib/utils';
import {
  type HTMLAttributes,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react';

interface SheetDragHandlers {
  readonly onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
}

const SheetDragContext = createContext<SheetDragHandlers | null>(null);

export function useSheetDragHandle(): SheetDragHandlers | null {
  return useContext(SheetDragContext);
}

interface SheetDetentState {
  /** Expands a medium-large sheet to large; does nothing for other sheets or when already large. */
  readonly expand: () => void;
  /** How much of a medium-large sheet sits below the screen edge; 0 when large. */
  readonly hiddenBottomPx: number;
}

const SheetDetentContext = createContext<SheetDetentState>({
  expand: () => undefined,
  hiddenBottomPx: 0
});

export function useSheetDetent(): SheetDetentState {
  return useContext(SheetDetentContext);
}

/** Screen height used before the sheet has been measured (device screen inside the bezel). */
const FALLBACK_SCREEN_HEIGHT_PX = 832;

/**
 * A medium-large sheet is laid out at its large height (89% of the screen) and pushed down so
 * half the screen shows. This is that push.
 */
function mediumOffsetFor(screenHeightPx: number): number {
  return Math.round(screenHeightPx * 0.39);
}

/** Backdrop opacity: full at the resting detent, fading to zero as the sheet leaves. */
function opacityFor(valuePx: number, restPx: number, travelPx: number): number {
  return 1 - Math.max(0, Math.min(1, (valuePx - restPx) / (travelPx - restPx)));
}

/** Where a released drag settles, from the momentum-projected end position. */
export function pickRestingOffset(
  projectedEndY: number,
  mediumOffsetPx: number | null,
  dismissThresholdPx: number
): number | 'DISMISS' {
  if (mediumOffsetPx === null) return projectedEndY > dismissThresholdPx ? 'DISMISS' : 0;
  if (projectedEndY > mediumOffsetPx + dismissThresholdPx) return 'DISMISS';
  return projectedEndY < mediumOffsetPx / 2 ? 0 : mediumOffsetPx;
}

export interface SheetProps {
  readonly open: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly variant?: 'bottom' | 'full';
  /**
   * Bottom sheets only. 'fit' sizes to content; 'large' always fills 89% of the screen;
   * 'medium-large' opens at half the screen and drags up to large.
   */
  readonly detent?: 'fit' | 'large' | 'medium-large';
  readonly isRecessed?: boolean;
  readonly 'aria-label': string;
  readonly zIndexClass?: string;
  readonly children: ReactNode;
}

const DRAG_HYSTERESIS_PX = 10;

function sheetGeometry(
  variant: 'bottom' | 'full',
  detent: 'fit' | 'large' | 'medium-large'
): {
  isTall: boolean;
  isTwoStage: boolean;
  travelDistancePx: number;
  dismissThresholdPx: number;
} {
  const isTall = detent !== 'fit';
  // Tall sheets travel the full screen height so they leave the screen before unmounting.
  return {
    isTall,
    isTwoStage: variant === 'bottom' && detent === 'medium-large',
    travelDistancePx: variant === 'full' || isTall ? 852 : 520,
    dismissThresholdPx: variant === 'full' ? 160 : 120
  };
}

/** Transform for a full-screen sheet; a recessed one is pushed back and scaled down. */
function fullSheetStyle(offsetYPx: number, isRecessed: boolean, isDragging: boolean) {
  if (isRecessed) {
    return {
      transform: `translateY(${offsetYPx + 8}px) scale(0.955)`,
      borderTopLeftRadius: '26px',
      borderTopRightRadius: '26px',
      transition: isDragging
        ? 'none'
        : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 320ms ease'
    };
  }
  return {
    transform: offsetYPx !== 0 ? `translateY(${offsetYPx.toFixed(2)}px)` : undefined,
    transition:
      !isDragging && offsetYPx === 0 ? 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)' : undefined
  };
}

export function Sheet({
  open,
  onOpenChange,
  variant = 'bottom',
  detent = 'fit',
  isRecessed = false,
  'aria-label': ariaLabel,
  zIndexClass = 'z-40',
  children
}: SheetProps): ReactNode {
  // Tall sheets travel the full screen height so they leave the screen before unmounting.
  const { isTall, isTwoStage, travelDistancePx, dismissThresholdPx } = sheetGeometry(
    variant,
    detent
  );

  const [isMounted, setIsMounted] = useState(open);
  const [offsetYPx, setOffsetYPx] = useState(0);
  const [opacity, setOpacity] = useState(open ? 1 : 0);
  const [isDragging, setIsDragging] = useState(false);

  const springRef = useRef<FluidSpring | null>(null);
  if (!springRef.current) {
    springRef.current = new FluidSpring(open ? 0 : travelDistancePx);
  }
  const prevOpenRef = useRef(open);
  const sectionRef = useRef<HTMLElement | null>(null);
  /** Where the sheet rests while open: 0 is large (or the only detent), more is medium. */
  const restOffsetRef = useRef(0);
  const velocityRef = useRef(new VelocityTracker(100));
  const pointerStateRef = useRef<{
    pointerId: number | null;
    startClientY: number;
    startOffsetYPx: number;
    committed: boolean;
  }>({
    pointerId: null,
    startClientY: 0,
    startOffsetYPx: 0,
    committed: false
  });

  useEffect(() => {
    const spring = springRef.current;
    if (!spring) return;

    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen === open) return;

    const reduced = prefersReducedMotion();
    const restPx = isTwoStage
      ? mediumOffsetFor(sectionRef.current?.clientHeight ?? FALLBACK_SCREEN_HEIGHT_PX)
      : 0;

    if (open) {
      setIsMounted(true);
      restOffsetRef.current = restPx;
      if (reduced) {
        spring.jumpTo(restPx);
        setOffsetYPx(restPx);
        setOpacity(1);
        return;
      }
      if (!isMounted) {
        spring.jumpTo(travelDistancePx);
        setOffsetYPx(travelDistancePx);
        setOpacity(0);
      }
      spring.animateTo(restPx, {
        dampingRatio: 1.0,
        responseSec: 0.34,
        onUpdate: (val) => {
          setOffsetYPx(val);
          setOpacity(opacityFor(val, restPx, travelDistancePx));
        }
      });
    } else if (isMounted) {
      if (reduced) {
        setOpacity(0);
        const timerId = window.setTimeout(() => {
          spring.jumpTo(travelDistancePx);
          setIsMounted(false);
        }, 160);
        return () => window.clearTimeout(timerId);
      }
      spring.animateTo(travelDistancePx, {
        dampingRatio: 1.0,
        responseSec: 0.3,
        onUpdate: (val) => {
          setOffsetYPx(val);
          setOpacity(opacityFor(val, restPx, travelDistancePx));
        },
        onComplete: () => {
          setIsMounted(false);
        }
      });
    }
  }, [open, isMounted, travelDistancePx, isTwoStage]);

  useEffect(() => {
    return () => {
      springRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!open || !onOpenChange) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  const mediumOffsetPx = (): number | null =>
    isTwoStage
      ? mediumOffsetFor(sectionRef.current?.clientHeight ?? FALLBACK_SCREEN_HEIGHT_PX)
      : null;
  const settleTo = (targetPx: number, velocityPerSec: number, dampingRatio: number): void => {
    restOffsetRef.current = targetPx;
    const restPx = mediumOffsetPx() ?? 0;
    springRef.current?.animateTo(targetPx, {
      dampingRatio,
      responseSec: 0.32,
      velocityPerSec,
      onUpdate: (val) => {
        setOffsetYPx(val);
        setOpacity(opacityFor(val, restPx, travelDistancePx));
      }
    });
  };
  const expand = (): void => {
    if (!isTwoStage || restOffsetRef.current === 0) return;
    settleTo(0, 0, 1.0);
  };

  const isInteractiveTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest('button, a, input, select, textarea, [role="switch"], [role="slider"]')
    );
  };

  const dragHandlers: SheetDragHandlers = {
    onPointerDown: (e) => {
      if (e.button !== 0 || !onOpenChange || isInteractiveTarget(e.target)) return;
      const spring = springRef.current;
      const live = spring ? spring.stop() : { value: offsetYPx, velocity: 0 };
      pointerStateRef.current = {
        pointerId: e.pointerId,
        startClientY: e.clientY,
        startOffsetYPx: live.value,
        committed: false
      };
      velocityRef.current.reset(live.value, e.timeStamp);
    },
    onPointerMove: (e) => {
      const ps = pointerStateRef.current;
      if (ps.pointerId !== e.pointerId) return;
      const deltaY = e.clientY - ps.startClientY;

      if (!ps.committed) {
        if (Math.abs(deltaY) < DRAG_HYSTERESIS_PX) return;
        ps.committed = true;
        setIsDragging(true);
        if (typeof e.currentTarget.setPointerCapture === 'function') {
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      }

      const rawNextY = ps.startOffsetYPx + deltaY;
      const clampedY =
        rawNextY < 0 ? rubberband(rawNextY, 260, 0.55) : Math.min(travelDistancePx, rawNextY);

      springRef.current?.jumpTo(clampedY);
      setOffsetYPx(clampedY);
      setOpacity(opacityFor(clampedY, mediumOffsetPx() ?? 0, travelDistancePx));
      velocityRef.current.addSample(clampedY, e.timeStamp);
    },
    onPointerUp: (e) => {
      const ps = pointerStateRef.current;
      if (ps.pointerId !== e.pointerId) return;
      const wasCommitted = ps.committed;
      pointerStateRef.current = {
        pointerId: null,
        startClientY: 0,
        startOffsetYPx: 0,
        committed: false
      };
      if (
        typeof e.currentTarget.hasPointerCapture === 'function' &&
        e.currentTarget.hasPointerCapture(e.pointerId)
      ) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setIsDragging(false);
      if (!wasCommitted) return;

      const releaseVelocity = velocityRef.current.getVelocityPxPerSec();
      const currentY = springRef.current?.getValue() ?? offsetYPx;
      const projectedEndY = currentY + projectMomentum(releaseVelocity, 0.992);
      const resting = pickRestingOffset(projectedEndY, mediumOffsetPx(), dismissThresholdPx);
      const restPx = mediumOffsetPx() ?? 0;

      if (resting === 'DISMISS' && onOpenChange) {
        springRef.current?.animateTo(travelDistancePx, {
          dampingRatio: 1.0,
          responseSec: 0.28,
          velocityPerSec: Math.max(0, releaseVelocity),
          onUpdate: (val) => {
            setOffsetYPx(val);
            setOpacity(opacityFor(val, restPx, travelDistancePx));
          },
          onComplete: () => {
            setIsMounted(false);
          }
        });
        prevOpenRef.current = false;
        onOpenChange(false);
      } else {
        settleTo(resting === 'DISMISS' ? restOffsetRef.current : resting, releaseVelocity, 0.85);
      }
    },
    onPointerCancel: (e) => {
      const ps = pointerStateRef.current;
      if (ps.pointerId !== e.pointerId) return;
      pointerStateRef.current.pointerId = null;
      pointerStateRef.current.committed = false;
      setIsDragging(false);
      settleTo(restOffsetRef.current, 0, 1.0);
    }
  };

  if (!isMounted && !open) return null;

  const recessedStyle = fullSheetStyle(offsetYPx, isRecessed, isDragging);

  if (variant === 'full') {
    return (
      <SheetDragContext.Provider value={dragHandlers}>
        <section
          aria-label={ariaLabel}
          data-slot="sheet-full"
          className={cn(
            'absolute inset-0 flex flex-col overflow-hidden bg-background fluid-scale-bg',
            zIndexClass
          )}
          style={{
            ...recessedStyle,
            opacity: prefersReducedMotion() ? opacity : 1
          }}
        >
          {children}
        </section>
      </SheetDragContext.Provider>
    );
  }

  return (
    <SheetDragContext.Provider value={dragHandlers}>
      <SheetDetentContext.Provider
        value={{ expand, hiddenBottomPx: isTwoStage ? Math.max(0, offsetYPx) : 0 }}
      >
        <section
          ref={sectionRef}
          aria-label={ariaLabel}
          data-slot="sheet-overlay"
          data-detent={isTwoStage ? (offsetYPx < 1 ? 'large' : 'medium') : undefined}
          className={cn('absolute inset-0 flex flex-col justify-end', zIndexClass)}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label="点击遮罩收起面板"
            onClick={() => onOpenChange?.(false)}
            className="absolute inset-0 cursor-default"
            style={{
              backgroundColor: 'var(--sheet-backdrop)',
              opacity: Math.max(0, Math.min(1, opacity)),
              transition: isDragging ? 'none' : 'opacity 180ms ease'
            }}
          />
          <div
            className={cn(
              'relative z-10 flex flex-col justify-end',
              isTall ? 'h-[89%] [&>[data-slot=sheet-content]]:h-full' : 'max-h-[89%]'
            )}
            style={{
              transform: offsetYPx !== 0 ? `translateY(${offsetYPx.toFixed(2)}px)` : undefined,
              opacity: prefersReducedMotion() ? opacity : 1
            }}
          >
            {children}
          </div>
        </section>
      </SheetDetentContext.Provider>
    </SheetDragContext.Provider>
  );
}

export function SheetContent({
  className,
  showGrabber = true,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { readonly showGrabber?: boolean }): ReactNode {
  const dragHandlers = useSheetDragHandle();

  return (
    <div
      data-slot="sheet-content"
      className={cn(
        'flex max-h-full flex-col overflow-hidden rounded-t-[34px] border-t border-border/80 bg-background text-card-foreground shadow-xl',
        className
      )}
      {...props}
    >
      {showGrabber ? (
        <div
          data-slot="sheet-grabber-zone"
          className="flex shrink-0 cursor-grab touch-none items-center justify-center pt-2.5 pb-1 active:cursor-grabbing"
          {...(dragHandlers ?? {})}
        >
          <div className="h-1 w-9 rounded-full bg-border" />
        </div>
      ) : null}
      {children}
    </div>
  );
}

export function SheetHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>): ReactNode {
  const dragHandlers = useSheetDragHandle();

  return (
    <div
      data-slot="sheet-header"
      className={cn('border-b border-border/60 px-4 pt-1.5 pb-3 touch-none select-none', className)}
      {...(dragHandlers ?? {})}
      {...props}
    />
  );
}

export function SheetTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>): ReactNode {
  return (
    <h3
      data-slot="sheet-title"
      className={cn('text-section-title text-foreground', className)}
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: HTMLAttributes<HTMLParagraphElement>): ReactNode {
  return (
    <p
      data-slot="sheet-description"
      className={cn('mt-0.5 text-meta-caption text-muted-foreground', className)}
      {...props}
    />
  );
}

export function SheetFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        'border-t border-border/60 bg-card/90 backdrop-blur-md px-4 pt-2.5 pb-[34px]',
        className
      )}
      {...props}
    />
  );
}
