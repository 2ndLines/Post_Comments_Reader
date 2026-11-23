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

export interface SheetProps {
  readonly open: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly variant?: 'bottom' | 'full';
  /** Bottom sheets only. 'fit' sizes to content; 'large' always fills 89% of the screen. */
  readonly detent?: 'fit' | 'large';
  readonly isRecessed?: boolean;
  readonly 'aria-label': string;
  readonly zIndexClass?: string;
  readonly children: ReactNode;
}

const DRAG_HYSTERESIS_PX = 10;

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
  const travelDistancePx = variant === 'full' || detent === 'large' ? 852 : 520;
  const dismissThresholdPx = variant === 'full' ? 160 : 120;

  const [isMounted, setIsMounted] = useState(open);
  const [offsetYPx, setOffsetYPx] = useState(0);
  const [opacity, setOpacity] = useState(open ? 1 : 0);
  const [isDragging, setIsDragging] = useState(false);

  const springRef = useRef<FluidSpring | null>(null);
  if (!springRef.current) {
    springRef.current = new FluidSpring(open ? 0 : travelDistancePx);
  }
  const prevOpenRef = useRef(open);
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

    if (open) {
      setIsMounted(true);
      if (reduced) {
        spring.jumpTo(0);
        setOffsetYPx(0);
        setOpacity(1);
        return;
      }
      if (!isMounted) {
        spring.jumpTo(travelDistancePx);
        setOffsetYPx(travelDistancePx);
        setOpacity(0);
      }
      spring.animateTo(0, {
        dampingRatio: 1.0,
        responseSec: 0.34,
        onUpdate: (val) => {
          setOffsetYPx(val);
          const progress = 1 - Math.max(0, Math.min(1, val / travelDistancePx));
          setOpacity(progress);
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
          const progress = 1 - Math.max(0, Math.min(1, val / travelDistancePx));
          setOpacity(progress);
        },
        onComplete: () => {
          setIsMounted(false);
        }
      });
    }
  }, [open, isMounted, travelDistancePx]);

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
      const progress = 1 - Math.max(0, Math.min(1, clampedY / travelDistancePx));
      setOpacity(progress);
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
      const shouldDismiss = projectedEndY > dismissThresholdPx;

      if (shouldDismiss && onOpenChange) {
        springRef.current?.animateTo(travelDistancePx, {
          dampingRatio: 1.0,
          responseSec: 0.28,
          velocityPerSec: Math.max(0, releaseVelocity),
          onUpdate: (val) => {
            setOffsetYPx(val);
            setOpacity(1 - Math.max(0, Math.min(1, val / travelDistancePx)));
          },
          onComplete: () => {
            setIsMounted(false);
          }
        });
        prevOpenRef.current = false;
        onOpenChange(false);
      } else {
        springRef.current?.animateTo(0, {
          dampingRatio: 0.85,
          responseSec: 0.32,
          velocityPerSec: releaseVelocity,
          onUpdate: (val) => {
            setOffsetYPx(val);
            setOpacity(1 - Math.max(0, Math.min(1, val / travelDistancePx)));
          }
        });
      }
    },
    onPointerCancel: (e) => {
      const ps = pointerStateRef.current;
      if (ps.pointerId !== e.pointerId) return;
      pointerStateRef.current.pointerId = null;
      pointerStateRef.current.committed = false;
      setIsDragging(false);
      springRef.current?.animateTo(0, {
        dampingRatio: 1.0,
        responseSec: 0.3,
        onUpdate: (val) => {
          setOffsetYPx(val);
          setOpacity(1 - Math.max(0, Math.min(1, val / travelDistancePx)));
        }
      });
    }
  };

  if (!isMounted && !open) return null;

  const recessedStyle = isRecessed
    ? {
        transform: `translateY(${offsetYPx + 8}px) scale(0.955)`,
        borderTopLeftRadius: '26px',
        borderTopRightRadius: '26px',
        transition: isDragging
          ? 'none'
          : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 320ms ease'
      }
    : {
        transform: offsetYPx !== 0 ? `translateY(${offsetYPx.toFixed(2)}px)` : undefined,
        transition:
          !isDragging && offsetYPx === 0
            ? 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)'
            : undefined
      };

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
      <section
        aria-label={ariaLabel}
        data-slot="sheet-overlay"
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
            detent === 'large' ? 'h-[89%] [&>[data-slot=sheet-content]]:h-full' : 'max-h-[89%]'
          )}
          style={{
            transform: offsetYPx !== 0 ? `translateY(${offsetYPx.toFixed(2)}px)` : undefined,
            opacity: prefersReducedMotion() ? opacity : 1
          }}
        >
          {children}
        </div>
      </section>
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
