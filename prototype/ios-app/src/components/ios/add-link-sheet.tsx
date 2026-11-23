import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { PrototypeStore } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { LoaderCircle, ScanLine, X } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const TEXT_ACTION =
  'inline-flex min-h-[54px] flex-1 items-center justify-center rounded-[16px] text-[16px] font-semibold touch-manipulation cursor-pointer transition-[transform,background-color] duration-150 ease-out active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-ring';

/**
 * The field's trailing control. While checking it is a spinner; with text it is 添加; with an
 * empty field it is 粘贴, offered only when the clipboard holds a post link.
 */
function FieldAction({ state, store }: Props): ReactNode {
  if (state.linkCheck.source === 'INPUT' && state.linkCheck.status === 'CHECKING') {
    return (
      <output
        data-slot="link-check"
        data-state="checking"
        aria-label="正在检测链接"
        className="inline-flex h-9 w-14 items-center justify-center text-muted-foreground"
      >
        <LoaderCircle size={20} strokeWidth={2} className="animate-spin" aria-hidden="true" />
      </output>
    );
  }
  if (state.linkDraft.trim() !== '') {
    return (
      <Button size="sm" onClick={() => store.submitLinkDraft()}>
        添加
      </Button>
    );
  }
  if (!state.clipboardHasPostLink) return null;
  return (
    <Button variant="secondary" size="sm" onClick={() => store.pasteLinkFromClipboard()}>
      粘贴
    </Button>
  );
}

/** Bottom sheet from the add button: the link field on top, the scan button below. */
export function AddLinkSheet({ state, store }: Props): ReactNode {
  const check = state.linkCheck;
  const failed = check.source === 'INPUT' && check.status === 'FAILED';

  return (
    <Sheet
      open={state.addLinkMode === 'INPUT'}
      onOpenChange={(next) => {
        if (!next) store.setAddLinkMode('CLOSED');
      }}
      zIndexClass="z-50"
      aria-label="添加帖子"
    >
      <SheetContent className="min-h-[340px] bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle>添加帖子</SheetTitle>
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
        {/* The extra height goes between the two ways in: field on top, scan at the bottom. */}
        <div className="flex flex-1 flex-col justify-between gap-12 px-6 pt-9 pb-9">
          <div className="space-y-2">
            <div
              className={`flex items-center gap-2 rounded-[16px] bg-card py-2 pr-2 pl-4 ${
                failed ? 'ring-1 ring-destructive' : ''
              }`}
            >
              {/* Multi-line so a long link wraps inside the field; Return checks it instead of adding a line. */}
              <textarea
                rows={3}
                inputMode="url"
                enterKeyHint="go"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={state.linkDraft}
                onChange={(e) => store.setLinkDraft(e.target.value.replace(/\n/g, ''))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    store.submitLinkDraft();
                  }
                }}
                placeholder="输入或粘贴帖子链接"
                aria-label="帖子链接"
                aria-invalid={failed}
                className="h-[88px] min-w-0 flex-1 resize-none self-stretch bg-transparent py-1.5 text-[16px] leading-[22px] break-all text-foreground outline-none placeholder:text-muted-foreground"
              />
              <FieldAction state={state} store={store} />
            </div>
            {failed ? (
              <p
                data-slot="link-check"
                data-state="failed"
                role="alert"
                className="px-1 text-[13px] text-destructive"
              >
                这不是有效的帖子链接
              </p>
            ) : null}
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
      </SheetContent>
    </Sheet>
  );
}

/** Opens once a typed, pasted or scanned link passes its check. */
export function LinkConfirmSheet({ state, store }: Props): ReactNode {
  const check = state.linkCheck;
  return (
    <Sheet
      open={state.addLinkMode === 'CONFIRM'}
      onOpenChange={(next) => {
        if (!next) store.setAddLinkMode('CLOSED');
      }}
      zIndexClass="z-50"
      aria-label="确认添加"
    >
      <SheetContent className="min-h-[400px] bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle>确认添加</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭确认添加"
            className="absolute right-4"
            onClick={() => store.setAddLinkMode('CLOSED')}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>
        <div
          data-slot="link-confirm"
          className="flex flex-1 flex-col justify-between gap-10 px-4 pt-6 pb-10"
        >
          <div className="rounded-[24px] bg-card px-5 py-5">
            <div className="text-[13px] leading-[18px] font-medium text-muted-foreground">
              {check.previewPlatform}
            </div>
            <div className="mt-1.5 line-clamp-3 text-[20px] leading-[25px] font-semibold text-foreground">
              {check.previewTitle}
            </div>
            <div className="mt-3 truncate font-mono-metric text-[12px] text-muted-foreground">
              {check.url}
            </div>
          </div>
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => store.confirmCheckedLink(false)}
              className={`${TEXT_ACTION} bg-secondary text-foreground hover:bg-secondary/80`}
            >
              加入播放列表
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
      </SheetContent>
    </Sheet>
  );
}
