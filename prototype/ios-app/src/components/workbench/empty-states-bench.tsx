import { Button } from '@/components/ui/button';
import type { PrototypeStore } from '@/state/store';
import type { FeedStatus, PrototypeAppState } from '@/types/contracts';
import type { ReactNode } from 'react';

const FEED_STATES: ReadonlyArray<{ status: FeedStatus; label: string }> = [
  { status: 'READY', label: '推荐正常' },
  { status: 'LOADING', label: '推荐加载中' },
  { status: 'EMPTY', label: '暂无推荐' },
  { status: 'ERROR', label: '推荐加载失败' },
  { status: 'OFFLINE', label: '无网络' }
];

function BenchButton({
  label,
  isActive = false,
  onClick
}: {
  readonly label: string;
  readonly isActive?: boolean;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <Button
      variant={isActive ? 'default' : 'outline'}
      size="sm"
      className="justify-start"
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

/** Opens every empty and error state so reviewers can see them without staging data by hand. */
export function EmptyStatesBench({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <div className="text-[12px] font-medium text-muted-foreground">推荐</div>
        <div className="grid grid-cols-2 gap-2">
          {FEED_STATES.map((item) => (
            <BenchButton
              key={item.status}
              label={item.label}
              isActive={state.feedStatus === item.status}
              onClick={() => {
                store.goHome();
                store.selectHomeTab('FEED');
                store.setFeedStatusForDemo(item.status);
              }}
            />
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-[12px] font-medium text-muted-foreground">列表与页面</div>
        <div className="grid grid-cols-2 gap-2">
          <BenchButton
            label="收藏页"
            onClick={() => {
              store.goHome();
              store.selectHomeTab('STARRED');
            }}
          />
          <BenchButton
            label="播放列表为空"
            onClick={() => {
              store.clearPlaylistForDemo();
              store.setNowPlayingExpanded(true);
              store.setPlaylistSheetOpen(true);
            }}
          />
          <BenchButton label="搜索" onClick={() => store.setSearchSheetOpen(true)} />
          <BenchButton
            label="通知为空"
            onClick={() => {
              store.clearNotificationsForDemo();
              store.setNotificationsSheetOpen(true);
            }}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-[12px] font-medium text-muted-foreground">添加帖子</div>
        <div className="grid grid-cols-2 gap-2">
          <BenchButton
            label="链接无效"
            onClick={() => {
              store.openAddLinkSheet();
              store.setLinkDraft('lwn.net 文章');
              store.submitLinkDraft();
            }}
          />
          <BenchButton
            label={state.clipboardHasPostLink ? '剪贴板无链接' : '剪贴板有链接'}
            onClick={() => {
              store.setClipboardHasPostLinkForDemo(!state.clipboardHasPostLink);
              store.openAddLinkSheet();
            }}
          />
          <BenchButton
            label="无相机权限"
            onClick={() => store.setAddLinkIssueForDemo('CAMERA_DENIED')}
          />
          <BenchButton
            label="非帖子二维码"
            onClick={() => {
              store.setAddLinkIssueForDemo('NOT_POST_QR');
              store.completeQrScanForDemo();
            }}
          />
        </div>
      </div>
    </div>
  );
}
