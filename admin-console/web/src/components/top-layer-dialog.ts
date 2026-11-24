import { type RefObject, useEffect, useRef } from "react";

const EXIT_ANIMATION_TIMEOUT_MS = 2000;

let cachedCanTransitionDisplay: boolean | null = null;

function canTransitionDisplay(): boolean {
  if (cachedCanTransitionDisplay !== null) {
    return cachedCanTransitionDisplay;
  }
  if (typeof document === "undefined" || !document.body) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.position = "fixed";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.display = "block";
  probe.style.transition = "display 100ms allow-discrete";
  document.body.appendChild(probe);
  void probe.offsetWidth;
  probe.style.display = "none";
  cachedCanTransitionDisplay = window.getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedCanTransitionDisplay;
}

function supportsTopLayerExit(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("overlay", "auto") &&
    canTransitionDisplay()
  );
}

function supportsNativeClosedBy(): boolean {
  return typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;
}

export async function closeTopLayerDialog(el: HTMLDialogElement): Promise<void> {
  if (!el.open) {
    return;
  }
  if (supportsTopLayerExit()) {
    el.close();
    return;
  }
  if (el.hasAttribute("data-closing")) {
    return;
  }
  el.setAttribute("data-closing", "");
  const animations =
    typeof el.getAnimations === "function" ? el.getAnimations({ subtree: true }) : [];
  if (animations.length > 0) {
    await Promise.race([
      Promise.allSettled(animations.map((anim) => anim.finished)),
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, EXIT_ANIMATION_TIMEOUT_MS);
      }),
    ]);
  }
  el.removeAttribute("data-closing");
  if (el.open) {
    el.close();
  }
}

function isOutsideDialogBounds(el: HTMLDialogElement, clientX: number, clientY: number): boolean {
  const rect = el.getBoundingClientRect();
  return (
    clientY < rect.top ||
    clientY > rect.top + rect.height ||
    clientX < rect.left ||
    clientX > rect.left + rect.width
  );
}

export function useTopLayerDialog(options: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly allowLightDismiss?: boolean;
}): void {
  const allowLightDismiss = options.allowLightDismiss ?? true;
  const openRef = useRef(options.open);
  const onCloseRef = useRef(options.onClose);
  openRef.current = options.open;
  onCloseRef.current = options.onClose;

  useEffect(() => {
    const el = options.dialogRef.current;
    if (!el) {
      return;
    }
    el.setAttribute("closedby", allowLightDismiss ? "any" : "none");
  }, [options.dialogRef, allowLightDismiss]);

  useEffect(() => {
    const el = options.dialogRef.current;
    if (!el) {
      return;
    }
    if (options.open) {
      el.removeAttribute("data-closing");
      if (!el.open) {
        el.showModal();
      }
    } else if (el.open) {
      void closeTopLayerDialog(el);
    }
  }, [options.dialogRef, options.open]);

  useEffect(() => {
    const el = options.dialogRef.current;
    if (!el) {
      return;
    }

    const handleCancel = (ev: Event) => {
      if (!allowLightDismiss) {
        ev.preventDefault();
        return;
      }
      if (!supportsTopLayerExit()) {
        ev.preventDefault();
        void closeTopLayerDialog(el);
      }
    };

    const handleClose = () => {
      if (openRef.current) {
        onCloseRef.current();
      }
    };

    const handleBackdropClick = (ev: MouseEvent) => {
      if (!allowLightDismiss || supportsNativeClosedBy()) {
        return;
      }
      if (ev.target === el && isOutsideDialogBounds(el, ev.clientX, ev.clientY)) {
        void closeTopLayerDialog(el);
      }
    };

    el.addEventListener("cancel", handleCancel);
    el.addEventListener("close", handleClose);
    el.addEventListener("click", handleBackdropClick);
    return () => {
      el.removeEventListener("cancel", handleCancel);
      el.removeEventListener("close", handleClose);
      el.removeEventListener("click", handleBackdropClick);
    };
  }, [options.dialogRef, allowLightDismiss]);
}
