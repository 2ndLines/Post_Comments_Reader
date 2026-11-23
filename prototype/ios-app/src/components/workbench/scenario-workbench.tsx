import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyStatesBench } from '@/components/workbench/empty-states-bench';
import { RUNTIME_PARAMS } from '@/data/fixtures';
import { cn } from '@/lib/utils';
import { type PrototypeStore, isQuotaExhausted } from '@/state/store';
import type { PrototypeAppState, RegionCode, SubscriptionTier } from '@/types/contracts';
import { Moon, Sun } from 'lucide-react';
import { type ReactNode, useState } from 'react';

type BenchTab = 'AUTH_SHARE' | 'STREAM_STATES' | 'TIERS_CONTROLS' | 'EMPTY_STATES';

export function ScenarioWorkbench({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const [benchTab, setBenchTab] = useState<BenchTab>('AUTH_SHARE');
  const isDark = state.theme === 'dark';

  return (
    <aside
      data-theme={state.theme}
      aria-label="原型场景切换"
      className={cn('w-full max-w-[460px]', isDark && 'dark')}
    >
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardTitle className="text-[17px]">原型场景切换</CardTitle>
              <CardDescription className="mt-0.5">仅用于评审，不属于 App 界面</CardDescription>
            </div>

            <Button variant="outline" size="sm" onClick={() => store.toggleTheme()}>
              {isDark ? (
                <Sun size={15} strokeWidth={1.75} />
              ) : (
                <Moon size={15} strokeWidth={1.75} />
              )}
              <span>{isDark ? '亮色' : '暗色'}</span>
            </Button>
          </div>
        </CardHeader>

        <CardContent>
          <Tabs value={benchTab} onValueChange={(v) => setBenchTab(v as BenchTab)}>
            <TabsList className="grid-cols-4">
              <TabsTrigger value="AUTH_SHARE">认证与分享</TabsTrigger>
              <TabsTrigger value="STREAM_STATES">流式与回退</TabsTrigger>
              <TabsTrigger value="TIERS_CONTROLS">档位与盲操</TabsTrigger>
              <TabsTrigger value="EMPTY_STATES">缺省与异常</TabsTrigger>
            </TabsList>

            <TabsContent value="EMPTY_STATES" className="pt-2">
              <EmptyStatesBench state={state} store={store} />
            </TabsContent>

            <TabsContent value="AUTH_SHARE" className="pt-2">
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant={!state.isAuthenticated ? 'default' : 'outline'}
                  size="sm"
                  className="justify-start"
                  onClick={() => store.enterUnauthenticatedGate()}
                >
                  切回首屏登录
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-start"
                  onClick={() => store.triggerShareSheetScenario('PUBLIC_DIRECT_OK')}
                >
                  分享公开帖子
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-start"
                  onClick={() => store.triggerShareSheetScenario('AUTH_SITE_DEFERRED')}
                >
                  分享需登录站点
                </Button>
                <Button
                  variant={state.isAuthenticated ? 'default' : 'outline'}
                  size="sm"
                  className="justify-start"
                  onClick={() => store.completeSignIn()}
                >
                  完成 Apple 登录
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="STREAM_STATES" className="space-y-2.5 pt-2">
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant={state.playbackKind === 'PLAYING_CLOUD_PRIMARY' ? 'default' : 'outline'}
                  size="sm"
                  className="justify-start"
                  onClick={() => store.setPlaybackSimulationState('PLAYING_CLOUD_PRIMARY')}
                >
                  正常播放
                </Button>
                <Button
                  variant={state.playbackKind === 'BUFFERING_TUNING_WAIT' ? 'default' : 'outline'}
                  size="sm"
                  className="justify-start"
                  onClick={() => store.setPlaybackSimulationState('BUFFERING_TUNING_WAIT')}
                >
                  首包等待
                </Button>
                <Button
                  variant={
                    state.playbackKind === 'PLAYING_LOCAL_OFFLINE_FALLBACK' &&
                    state.offlineFallbackReason === 'MID_POST_QUOTA_EXHAUSTED_HANDOVER'
                      ? 'default'
                      : 'outline'
                  }
                  size="sm"
                  className="justify-start"
                  onClick={() =>
                    store.setPlaybackSimulationState(
                      'PLAYING_LOCAL_OFFLINE_FALLBACK',
                      'MID_POST_QUOTA_EXHAUSTED_HANDOVER'
                    )
                  }
                >
                  配额用尽
                </Button>
                <Button
                  variant={
                    state.playbackKind === 'PLAYING_LOCAL_OFFLINE_FALLBACK' &&
                    state.offlineFallbackReason === 'CLIENT_NETWORK_DISCONNECTED'
                      ? 'default'
                      : 'outline'
                  }
                  size="sm"
                  className="justify-start"
                  onClick={() =>
                    store.setPlaybackSimulationState(
                      'PLAYING_LOCAL_OFFLINE_FALLBACK',
                      'CLIENT_NETWORK_DISCONNECTED'
                    )
                  }
                >
                  无网络
                </Button>
                <Button
                  variant={
                    state.playbackKind === 'HALTED_INTEGRITY_VIOLATION' ? 'destructive' : 'outline'
                  }
                  size="sm"
                  className="justify-start"
                  onClick={() => store.setPlaybackSimulationState('HALTED_INTEGRITY_VIOLATION')}
                >
                  内容校验失败
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant={
                    state.activePostId === 'post-tier3-georgian-archive' ? 'default' : 'outline'
                  }
                  size="sm"
                  className="justify-start"
                  onClick={() => store.selectPostForPlayback('post-tier3-georgian-archive', true)}
                >
                  小语种帖子
                </Button>
                <Button
                  variant={state.generationReadyCount !== null ? 'default' : 'outline'}
                  size="sm"
                  className="justify-start"
                  onClick={() => store.startStreamingDemo()}
                >
                  边生成边播
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-start"
                  onClick={() => store.finishStreamingDemo()}
                >
                  生成完成
                </Button>
                <Button
                  variant={state.isLockScreenPreviewOpen ? 'default' : 'outline'}
                  size="sm"
                  className="justify-start"
                  onClick={() => store.setLockScreenPreviewOpen(true)}
                >
                  锁屏预览
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="TIERS_CONTROLS" className="space-y-3 pt-2">
              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-muted-foreground">订阅方案</div>
                <div className="grid grid-cols-3 gap-2">
                  {(['FREE', 'PLUS', 'PRO'] as const).map((tier: SubscriptionTier) => (
                    <Button
                      key={tier}
                      variant={state.subscriptionTier === tier ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => store.setSubscriptionTierForDemo(tier)}
                    >
                      {tier}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-muted-foreground">本月合成时长</div>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant={isQuotaExhausted(state) ? 'outline' : 'default'}
                    size="sm"
                    onClick={() => store.setQuotaExhaustedForDemo(false)}
                  >
                    还有余量
                  </Button>
                  <Button
                    variant={isQuotaExhausted(state) ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => store.setQuotaExhaustedForDemo(true)}
                  >
                    已用完
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-muted-foreground">账户区域</div>
                <div className="grid grid-cols-2 gap-2">
                  {(['CN-Region', 'Global-Region'] as const).map((region: RegionCode) => (
                    <Button
                      key={region}
                      variant={state.homeRegion === region ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => store.setHomeRegionForDemo(region)}
                    >
                      {region}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-muted-foreground">
                  耳机三击已播时长测试
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant={
                      state.chapterElapsedSec <= RUNTIME_PARAMS.tPrevGuardSec
                        ? 'default'
                        : 'outline'
                    }
                    size="sm"
                    className="tabular-nums"
                    onClick={() => store.setChapterElapsedSecForTest(2)}
                  >
                    已播 2 秒 · 切上段
                  </Button>
                  <Button
                    variant={
                      state.chapterElapsedSec > RUNTIME_PARAMS.tPrevGuardSec ? 'default' : 'outline'
                    }
                    size="sm"
                    className="tabular-nums"
                    onClick={() => store.setChapterElapsedSecForTest(24)}
                  >
                    已播 24 秒 · 退 15 秒
                  </Button>
                </div>
              </div>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </aside>
  );
}
