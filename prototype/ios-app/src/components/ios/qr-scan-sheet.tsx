import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import type { PrototypeStore } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { CameraOff, ChevronLeft, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const CORNER = 'absolute h-8 w-8 border-white/90';

/** Under the viewfinder: the aim hint, the check in progress, or why the code was rejected. */
function ScanStatus({ state, store }: Props): ReactNode {
  const check = state.linkCheck;
  if (check.source === 'SCAN' && check.status === 'CHECKING') {
    return (
      <output
        data-slot="link-check"
        data-state="checking"
        className="flex items-center gap-2 text-[15px] text-white/85"
      >
        <LoaderCircle size={17} strokeWidth={2} className="animate-spin" aria-hidden="true" />
        <span>正在检测链接</span>
      </output>
    );
  }
  if (check.source === 'SCAN' && check.status === 'FAILED') {
    return (
      <div className="flex flex-col items-center gap-3">
        <p
          data-slot="link-check"
          data-state="failed"
          role="alert"
          className="text-[15px] font-medium text-[#ff6961]"
        >
          {check.failure === 'NOT_POST_QR' ? '这个二维码不是帖子链接' : '这不是有效的帖子链接'}
        </p>
        <Button variant="secondary" size="lg" onClick={() => store.rescanQr()}>
          重新扫描
        </Button>
      </div>
    );
  }
  return <p className="text-[15px] text-white/75">对准帖子页面的二维码</p>;
}

function CameraDenied({ store }: { readonly store: PrototypeStore }): ReactNode {
  return (
    <div
      data-slot="empty-state"
      data-state="scan-camera-denied"
      className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-white/80"
      >
        <CameraOff size={28} strokeWidth={1.75} />
      </span>
      <p className="text-[16px] text-white/85">没有相机权限</p>
      <Button variant="secondary" onClick={() => store.openSystemHandoffForDemo('系统设置')}>
        去系统设置开启
      </Button>
    </div>
  );
}

/**
 * Full-screen camera opened from the add sheet. A recognised code is checked here; a pass
 * closes the scanner and opens the confirm sheet, a failure stays with 重新扫描.
 */
export function QrScanSheet({ state, store }: Props): ReactNode {
  const isChecking = state.linkCheck.source === 'SCAN' && state.linkCheck.status !== 'IDLE';
  return (
    <Sheet
      open={state.addLinkMode === 'SCAN'}
      onOpenChange={(next) => {
        if (!next) store.setAddLinkMode('INPUT');
      }}
      variant="full"
      zIndexClass="z-50"
      aria-label="扫描二维码"
    >
      <div data-slot="qr-scanner" className="flex flex-1 flex-col bg-[#0b0c0f] text-white">
        <div className="relative flex items-center justify-center px-4 pt-[58px] pb-3">
          <button
            type="button"
            aria-label="返回添加帖子"
            className="absolute bottom-2 left-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white touch-manipulation cursor-pointer transition-[transform,background-color] duration-150 ease-out hover:bg-white/25 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-white"
            onClick={() => store.setAddLinkMode('INPUT')}
          >
            <ChevronLeft size={22} strokeWidth={2} />
          </button>
          <h3 className="text-[17px] font-semibold">扫描二维码</h3>
        </div>
        {state.addLinkIssue === 'CAMERA_DENIED' ? (
          <CameraDenied store={store} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-7 pb-24">
            <button
              type="button"
              data-slot="qr-viewfinder"
              aria-label="相机取景框，对准二维码"
              disabled={isChecking}
              onClick={() => store.completeQrScanForDemo()}
              className="relative h-[264px] w-[264px] rounded-[30px] touch-manipulation cursor-pointer disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            >
              <span
                className={`${CORNER} top-0 left-0 rounded-tl-[22px] border-t-[3px] border-l-[3px]`}
              />
              <span
                className={`${CORNER} top-0 right-0 rounded-tr-[22px] border-t-[3px] border-r-[3px]`}
              />
              <span
                className={`${CORNER} bottom-0 left-0 rounded-bl-[22px] border-b-[3px] border-l-[3px]`}
              />
              <span
                className={`${CORNER} right-0 bottom-0 rounded-br-[22px] border-r-[3px] border-b-[3px]`}
              />
            </button>
            <div className="flex min-h-[96px] items-start justify-center">
              <ScanStatus state={state} store={store} />
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
