import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { PrototypeStore } from '@/state/store';
import type { LinkCheckState, PrototypeAppState } from '@/types/contracts';
import { CameraOff, ChevronLeft, ClipboardPaste, LoaderCircle, ScanLine, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

type OpenMode = Exclude<PrototypeAppState['addLinkMode'], 'CLOSED'>;

/** Pause after typing stops before the link is checked. */
const DRAFT_CHECK_DELAY_MS = 500;

const TEXT_ACTION =
  'inline-flex min-h-[44px] flex-1 items-center justify-center rounded-[14px] text-[16px] font-semibold touch-manipulation cursor-pointer transition-[transform,background-color] duration-150 ease-out active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-ring';

function CheckingLine(): ReactNode {
  return (
    <output
      data-slot="link-check"
      data-state="checking"
      className="flex items-center gap-2 px-1 text-[13px] text-muted-foreground"
    >
      <LoaderCircle size={15} strokeWidth={2} className="animate-spin" aria-hidden="true" />
      <span>正在检测链接</span>
    </output>
  );
}

function ErrorLine({ text }: { readonly text: string }): ReactNode {
  return (
    <p
      data-slot="link-check"
      data-state="failed"
      role="alert"
      className="px-1 text-[13px] text-destructive"
    >
      {text}
    </p>
  );
}

/** A passed check: what the link points to, then the two text actions. */
function PassedResult({
  check,
  store
}: {
  readonly check: LinkCheckState;
  readonly store: PrototypeStore;
}): ReactNode {
  return (
    <div data-slot="link-check" data-state="passed" className="space-y-2">
      <div className="rounded-[16px] bg-card px-4 py-3">
        <div className="text-[12px] leading-[16px] font-medium text-muted-foreground">
          {check.previewPlatform}
        </div>
        <div className="mt-0.5 line-clamp-2 text-[15px] leading-[21px] font-semibold text-foreground">
          {check.previewTitle}
        </div>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => store.confirmCheckedLink(false)}
          className={`${TEXT_ACTION} bg-secondary text-foreground hover:bg-secondary/80`}
        >
          加入播放
        </button>
        <button
          type="button"
          onClick={() => store.confirmCheckedLink(true)}
          className={`${TEXT_ACTION} bg-primary text-primary-foreground hover:bg-primary/90`}
        >
          立即播放
        </button>
      </div>
    </div>
  );
}

function InputCheckArea({ state, store }: Props): ReactNode {
  if (state.addLinkIssue === 'EMPTY_CLIPBOARD') return <ErrorLine text="剪贴板里没有链接" />;
  const check = state.linkCheck;
  if (check.source !== 'INPUT') return null;
  if (check.status === 'CHECKING') return <CheckingLine />;
  if (check.status === 'FAILED') return <ErrorLine text="这不是有效的帖子链接" />;
  if (check.status === 'PASSED') return <PassedResult check={check} store={store} />;
  return null;
}

function InputPage({ state, store }: Props): ReactNode {
  const draft = state.linkDraft;
  const checkedUrl = state.linkCheck.url;

  // Check the link once typing pauses. Paste checks immediately in the store.
  useEffect(() => {
    const trimmed = draft.trim();
    if (trimmed === '' || trimmed === checkedUrl) return;
    const timerId = window.setTimeout(
      () => store.checkLink(trimmed, 'INPUT'),
      DRAFT_CHECK_DELAY_MS
    );
    return () => window.clearTimeout(timerId);
  }, [draft, checkedUrl, store]);

  return (
    <div className="space-y-4">
      <div className="space-y-2.5">
        <div className="flex items-center gap-2 rounded-[16px] bg-card pr-1.5 pl-3.5">
          <input
            type="url"
            inputMode="url"
            value={draft}
            onChange={(e) => store.setLinkDraft(e.target.value)}
            placeholder="输入或粘贴帖子链接"
            aria-label="帖子链接"
            className="h-[48px] min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          <Button variant="secondary" size="sm" onClick={() => store.pasteLinkFromClipboard()}>
            <ClipboardPaste size={16} strokeWidth={1.75} />
            <span>粘贴</span>
          </Button>
        </div>
        <InputCheckArea state={state} store={store} />
      </div>
      <Button
        variant="outline"
        size="lg"
        className="w-full"
        onClick={() => store.setAddLinkMode('SCAN')}
      >
        <ScanLine size={18} strokeWidth={1.85} />
        <span>扫描二维码</span>
      </Button>
    </div>
  );
}

function ScanPage({ state, store }: Props): ReactNode {
  if (state.addLinkIssue === 'CAMERA_DENIED') {
    return (
      <div
        data-slot="empty-state"
        data-state="scan-camera-denied"
        className="flex flex-col items-center gap-3 py-8 text-center"
      >
        <span
          aria-hidden="true"
          className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-secondary text-muted-foreground"
        >
          <CameraOff size={24} strokeWidth={1.75} />
        </span>
        <p className="text-[15px] text-muted-foreground">没有相机权限</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => store.openSystemHandoffForDemo('系统设置')}
        >
          去系统设置开启
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 pb-2">
      <button
        type="button"
        data-slot="qr-viewfinder"
        aria-label="相机取景框，对准二维码"
        onClick={() => store.completeQrScanForDemo()}
        className="relative h-[240px] w-[240px] overflow-hidden rounded-[28px] bg-[#0b0c0f] touch-manipulation cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span className="absolute top-5 left-5 h-7 w-7 rounded-tl-[10px] border-t-[3px] border-l-[3px] border-white/90" />
        <span className="absolute top-5 right-5 h-7 w-7 rounded-tr-[10px] border-t-[3px] border-r-[3px] border-white/90" />
        <span className="absolute bottom-5 left-5 h-7 w-7 rounded-bl-[10px] border-b-[3px] border-l-[3px] border-white/90" />
        <span className="absolute right-5 bottom-5 h-7 w-7 rounded-br-[10px] border-r-[3px] border-b-[3px] border-white/90" />
      </button>
      <p className="text-[13px] text-muted-foreground">对准帖子页面的二维码</p>
    </div>
  );
}

function ScanResultPage({ state, store }: Props): ReactNode {
  const check = state.linkCheck;
  return (
    <div className="space-y-3">
      <div className="px-1">
        <div className="text-[12px] font-medium text-muted-foreground">识别到的内容</div>
        <div className="mt-0.5 truncate font-mono-metric text-[13px] text-foreground">
          {check.url}
        </div>
      </div>
      {check.status === 'CHECKING' ? <CheckingLine /> : null}
      {check.status === 'PASSED' ? <PassedResult check={check} store={store} /> : null}
      {check.status === 'FAILED' ? (
        <>
          <ErrorLine
            text={
              check.failure === 'NOT_POST_QR' ? '这个二维码不是帖子链接' : '这不是有效的帖子链接'
            }
          />
          <Button
            variant="secondary"
            size="lg"
            className="w-full"
            onClick={() => store.setAddLinkMode('SCAN')}
          >
            重新扫描
          </Button>
        </>
      ) : null}
    </div>
  );
}

const TITLES: Readonly<Record<OpenMode, string>> = {
  INPUT: '添加帖子',
  SCAN: '扫描二维码',
  SCAN_RESULT: '扫描结果'
};

/**
 * Bottom sheet from the add button. The first page has the link field and a scan button;
 * scanning opens the camera page, then a result page. Every link is checked before it can be
 * added, and a passed check offers 加入播放 and 立即播放.
 */
export function AddLinkSheet({ state, store }: Props): ReactNode {
  const open = state.addLinkMode !== 'CLOSED';
  // Keep the last open page so the content does not flip while the sheet animates out.
  const [shownMode, setShownMode] = useState<OpenMode>('INPUT');
  useEffect(() => {
    if (state.addLinkMode !== 'CLOSED') setShownMode(state.addLinkMode);
  }, [state.addLinkMode]);
  const mode: OpenMode = state.addLinkMode === 'CLOSED' ? shownMode : state.addLinkMode;
  const backTarget = mode === 'SCAN' ? 'INPUT' : mode === 'SCAN_RESULT' ? 'SCAN' : null;

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) store.setAddLinkMode('CLOSED');
      }}
      zIndexClass="z-50"
      aria-label="添加帖子"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          {backTarget ? (
            <Button
              variant="glass"
              size="icon"
              aria-label="返回上一步"
              className="absolute left-4"
              onClick={() => {
                if (open) store.setAddLinkMode(backTarget);
              }}
            >
              <ChevronLeft size={20} strokeWidth={1.85} />
            </Button>
          ) : null}
          <SheetTitle>{TITLES[mode]}</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭添加帖子"
            className="absolute right-4"
            onClick={() => store.setAddLinkMode('CLOSED')}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>
        <div className="px-4 pt-3 pb-9">
          {mode === 'INPUT' ? <InputPage state={state} store={store} /> : null}
          {mode === 'SCAN' ? <ScanPage state={state} store={store} /> : null}
          {mode === 'SCAN_RESULT' ? <ScanResultPage state={state} store={store} /> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
