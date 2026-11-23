import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { PrototypeStore } from '@/state/store';
import type { AddLinkSheetMode, PrototypeAppState } from '@/types/contracts';
import { CameraOff, ClipboardPaste, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const PASTE_ERRORS: Partial<Record<PrototypeAppState['addLinkIssue'], string>> = {
  INVALID_LINK: '这不是有效的帖子链接',
  EMPTY_CLIPBOARD: '剪贴板里没有链接'
};

function PastePanel({ state, store }: Props): ReactNode {
  const [url, setUrl] = useState('');
  const error = PASTE_ERRORS[state.addLinkIssue];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 rounded-[16px] bg-card pr-1.5 pl-3.5">
        <input
          type="url"
          inputMode="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="粘贴帖子链接"
          aria-label="帖子链接"
          aria-invalid={error ? true : undefined}
          className="h-[48px] min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted-foreground"
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            const pasted = store.readClipboardForAddLink();
            if (pasted) setUrl(pasted);
          }}
        >
          <ClipboardPaste size={16} strokeWidth={1.75} />
          <span>粘贴</span>
        </Button>
      </div>
      {error ? (
        <p data-slot="add-link-error" role="alert" className="px-1 text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
      <Button size="lg" className="w-full" onClick={() => store.submitAddLink(url)}>
        加入播放列表
      </Button>
    </div>
  );
}

function ScanPanel({ state, store }: Props): ReactNode {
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
    <div className="flex flex-col items-center gap-3">
      <button
        type="button"
        data-slot="qr-viewfinder"
        aria-label="相机取景框，对准二维码"
        onClick={() => store.completeQrScanForDemo()}
        className="relative h-[220px] w-[220px] overflow-hidden rounded-[28px] bg-[#0b0c0f] touch-manipulation cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span className="absolute top-5 left-5 h-7 w-7 rounded-tl-[10px] border-t-[3px] border-l-[3px] border-white/90" />
        <span className="absolute top-5 right-5 h-7 w-7 rounded-tr-[10px] border-t-[3px] border-r-[3px] border-white/90" />
        <span className="absolute bottom-5 left-5 h-7 w-7 rounded-bl-[10px] border-b-[3px] border-l-[3px] border-white/90" />
        <span className="absolute right-5 bottom-5 h-7 w-7 rounded-br-[10px] border-r-[3px] border-b-[3px] border-white/90" />
      </button>
      {state.addLinkIssue === 'NOT_POST_QR' ? (
        <p data-slot="add-link-error" role="alert" className="text-[13px] text-destructive">
          这个二维码不是帖子链接
        </p>
      ) : (
        <p className="text-[13px] text-muted-foreground">对准帖子页面的二维码</p>
      )}
    </div>
  );
}

/** Bottom sheet from the add button: paste a link, or scan a page's QR code with the live camera. */
export function AddLinkSheet({ state, store }: Props): ReactNode {
  const open = state.addLinkMode !== 'CLOSED';
  // Keep the last open mode so the content does not flip while the sheet animates out.
  const [shownMode, setShownMode] = useState<'PASTE' | 'SCAN'>('PASTE');
  useEffect(() => {
    if (state.addLinkMode !== 'CLOSED') setShownMode(state.addLinkMode);
  }, [state.addLinkMode]);
  const mode = open ? state.addLinkMode : shownMode;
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
        <SheetHeader className="flex items-center justify-between bg-background">
          <SheetTitle>添加帖子</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭添加帖子"
            onClick={() => store.setAddLinkMode('CLOSED')}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>
        <div className="space-y-4 px-4 pt-3 pb-9">
          <Tabs
            value={mode}
            onValueChange={(val) => {
              if (open) store.setAddLinkMode(val as AddLinkSheetMode);
            }}
          >
            <TabsList className="grid-cols-2">
              <TabsTrigger value="PASTE">粘贴链接</TabsTrigger>
              <TabsTrigger value="SCAN">扫描二维码</TabsTrigger>
            </TabsList>
          </Tabs>
          {mode === 'SCAN' ? (
            <ScanPanel state={state} store={store} />
          ) : (
            <PastePanel state={state} store={store} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
