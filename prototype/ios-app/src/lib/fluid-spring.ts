/**
 * Apple Fluid Interfaces physics primitives for the web:
 * - Exponential momentum projection (WWDC 2018 Designing Fluid Interfaces)
 * - Progressive boundary rubber-banding
 * - Interruptible, velocity-preserving spring solver using (dampingRatio, responseSec)
 */

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function projectMomentum(velocityPxPerSec: number, decelerationRate = 0.998): number {
  const clampedRate = Math.max(0.01, Math.min(0.9999, decelerationRate));
  return ((velocityPxPerSec / 1000) * clampedRate) / (1 - clampedRate);
}

export function rubberband(overshootPx: number, dimensionPx: number, constant = 0.55): number {
  const safeDim = Math.max(1, dimensionPx);
  return (overshootPx * safeDim * constant) / (safeDim + constant * Math.abs(overshootPx));
}

export interface VelocitySample {
  readonly positionPx: number;
  readonly timeMs: number;
}

export class VelocityTracker {
  private samples: VelocitySample[] = [];
  private readonly windowMs: number;

  constructor(windowMs = 100) {
    this.windowMs = windowMs;
  }

  reset(positionPx: number, timeMs: number): void {
    this.samples = [{ positionPx, timeMs }];
  }

  addSample(positionPx: number, timeMs: number): void {
    this.samples.push({ positionPx, timeMs });
    const cutoffMs = timeMs - this.windowMs;
    while (this.samples.length > 2 && (this.samples[0]?.timeMs ?? timeMs) < cutoffMs) {
      this.samples.shift();
    }
  }

  getVelocityPxPerSec(): number {
    if (this.samples.length < 2) return 0;
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (!first || !last) return 0;
    const dtMs = last.timeMs - first.timeMs;
    if (dtMs <= 1) return 0;
    return ((last.positionPx - first.positionPx) / dtMs) * 1000;
  }
}

export interface SpringAnimateOptions {
  readonly dampingRatio: number;
  readonly responseSec: number;
  readonly velocityPerSec?: number;
  readonly onUpdate: (value: number) => void;
  readonly onComplete?: () => void;
}

export class FluidSpring {
  private currentValue: number;
  private currentVelocity = 0;
  private rafId: number | null = null;

  constructor(initialValue = 0) {
    this.currentValue = initialValue;
  }

  getValue(): number {
    return this.currentValue;
  }

  getVelocity(): number {
    return this.currentVelocity;
  }

  stop(): { readonly value: number; readonly velocity: number } {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    return { value: this.currentValue, velocity: this.currentVelocity };
  }

  jumpTo(value: number): void {
    this.stop();
    this.currentValue = value;
    this.currentVelocity = 0;
  }

  animateTo(targetValue: number, options: SpringAnimateOptions): void {
    this.stop();

    if (options.velocityPerSec !== undefined) {
      this.currentVelocity = options.velocityPerSec;
    }

    if (typeof requestAnimationFrame !== 'function' || prefersReducedMotion()) {
      this.currentValue = targetValue;
      this.currentVelocity = 0;
      options.onUpdate(targetValue);
      options.onComplete?.();
      return;
    }

    const safeResponseSec = Math.max(0.05, options.responseSec);
    const omega = (2 * Math.PI) / safeResponseSec;
    const stiffness = omega * omega;
    const damping = 2 * Math.max(0.1, options.dampingRatio) * omega;

    let lastTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const stepFrame = (nowMs: number): void => {
      const rawDtSec = Math.max(0, Math.min(0.05, (nowMs - lastTimeMs) / 1000));
      lastTimeMs = nowMs;

      const subSteps = Math.max(1, Math.ceil(rawDtSec / 0.004));
      const dtSec = rawDtSec / subSteps;

      for (let i = 0; i < subSteps; i += 1) {
        const displacement = this.currentValue - targetValue;
        const accel = -stiffness * displacement - damping * this.currentVelocity;
        this.currentVelocity += accel * dtSec;
        this.currentValue += this.currentVelocity * dtSec;
      }

      const settled =
        Math.abs(targetValue - this.currentValue) < 0.35 && Math.abs(this.currentVelocity) < 1.5;

      if (settled) {
        this.currentValue = targetValue;
        this.currentVelocity = 0;
        this.rafId = null;
        options.onUpdate(targetValue);
        options.onComplete?.();
        return;
      }

      options.onUpdate(this.currentValue);
      this.rafId = requestAnimationFrame(stepFrame);
    };

    this.rafId = requestAnimationFrame(stepFrame);
  }
}
