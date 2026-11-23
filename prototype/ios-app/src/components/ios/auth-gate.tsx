import { SpeakingWave } from '@/components/ios/now-playing-sheets';
import { Button } from '@/components/ui/button';
import { SETTINGS_DOCUMENTS } from '@/data/fixtures';
import { cn } from '@/lib/utils';
import type { PrototypeStore } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { ChevronLeft, Headphones, Languages, Link2, Mail } from 'lucide-react';
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

function AppleMark(): ReactNode {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  );
}

function LegalLine({ store }: Pick<Props, 'store'>): ReactNode {
  const link =
    'font-medium text-foreground cursor-pointer focus-visible:outline-2 focus-visible:outline-ring';
  return (
    <p className="text-center text-[12px] leading-[16px] text-muted-foreground">
      继续即表示同意
      <button
        type="button"
        className={link}
        onClick={() => store.openDocumentInAppBrowser(SETTINGS_DOCUMENTS.terms)}
      >
        服务条款
      </button>
      和
      <button
        type="button"
        className={link}
        onClick={() => store.openDocumentInAppBrowser(SETTINGS_DOCUMENTS.privacy)}
      >
        隐私政策
      </button>
    </p>
  );
}

/** The shared link that will be added once sign-in completes. */
function PendingShare({ state, store }: Props): ReactNode {
  if (!state.pendingShareIntent) return null;
  return (
    <div data-slot="pending-share" className="rounded-[24px] bg-card px-4 pt-3.5 pb-1.5">
      <div className="text-[13px] leading-[18px] text-muted-foreground">登录后加入播放列表</div>
      <div className="mt-0.5 line-clamp-2 text-[15px] leading-[20px] font-semibold text-foreground">
        {state.pendingShareIntent.postTitle}
      </div>
      <button
        type="button"
        onClick={() => store.discardPendingShareIntent()}
        className="-ml-1 inline-flex min-h-[44px] items-center px-1 text-[13px] font-medium text-primary cursor-pointer active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring"
      >
        放弃这个链接
      </button>
    </div>
  );
}

const CODE_LENGTH = 6;
/** How long a sent code stays valid. */
const CODE_VALID_SEC = 120;

function formatMmSs(totalSec: number): string {
  const sec = Math.max(0, totalSec);
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

/** te***@example.com: shows where the code went without printing the whole address. */
function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  const keep = local.length > 2 ? 2 : 1;
  return `${local.slice(0, keep)}***@${domain}`;
}

/** Seconds left until `expiresAtMs`, ticking once a second; null when nothing was sent. */
function useSecondsLeft(expiresAtMs: number | null): number | null {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (expiresAtMs === null) return;
    setNowMs(Date.now());
    const timerId = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timerId);
  }, [expiresAtMs]);
  if (expiresAtMs === null) return null;
  return Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
}

/**
 * Six digit slots drawn over one real input, so the numeric keyboard, one-time-code autofill and
 * pasting all keep working (six separate inputs break autofill and pasting).
 */
function CodeSlots({
  value,
  onChange,
  isDisabled
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly isDisabled: boolean;
}): ReactNode {
  const [isFocused, setIsFocused] = useState(false);
  const activeIndex = Math.min(value.length, CODE_LENGTH - 1);
  return (
    <div className="relative" data-slot="code-slots">
      <div className="grid grid-cols-6 gap-2" aria-hidden="true">
        {Array.from({ length: CODE_LENGTH }, (_, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length digit slots
            key={i}
            data-slot="code-slot"
            className={cn(
              'flex h-[56px] items-center justify-center rounded-[14px] bg-card text-[24px] leading-[30px] font-semibold tabular-nums text-foreground ring-1 ring-transparent transition-shadow duration-100',
              isFocused && !isDisabled && i === activeIndex && 'ring-2 ring-primary',
              isDisabled && 'opacity-60'
            )}
          >
            {value[i] ?? ''}
          </span>
        ))}
      </div>
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={CODE_LENGTH}
        value={value}
        disabled={isDisabled}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        aria-label="验证码"
        className="absolute inset-0 h-full w-full cursor-text opacity-0 disabled:cursor-default"
      />
    </div>
  );
}

const SECTION_LABEL = 'px-1 text-[13px] leading-[18px] font-medium text-muted-foreground';

/**
 * Email step. Address and code share this screen: 获取验证码 sends a code valid for 2 minutes and
 * the button turns into the countdown; when it runs out 重新获取 takes its place. Changing the
 * email drops the sent code. An unregistered email gets an account once its code is verified.
 */
export function EmailSignInScreen({
  store,
  onBack
}: Pick<Props, 'store'> & { readonly onBack: () => void }): ReactNode {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const secondsLeft = useSecondsLeft(expiresAtMs);
  const isEmailValid = /^\S+@\S+\.\S+$/.test(email);
  const isSent = secondsLeft !== null;
  const isLive = isSent && secondsLeft > 0;
  const isExpired = isSent && secondsLeft === 0;

  return (
    <div data-slot="email-sign-in" className="flex flex-1 flex-col px-5 pt-[54px] pb-[38px]">
      <div className="flex min-h-[44px] items-center">
        <Button variant="glass" size="icon" aria-label="返回登录方式" onClick={onBack}>
          <ChevronLeft size={20} strokeWidth={1.85} />
        </Button>
      </div>
      <div className="mt-4 space-y-1.5 px-1">
        <h1 className="text-[28px] leading-[34px] font-bold tracking-tight text-foreground">
          邮箱登录或注册
        </h1>
        <p className="text-[15px] leading-[20px] text-muted-foreground">
          未注册的邮箱将自动创建账号
        </p>
      </div>
      <div className="mt-8 space-y-6" data-slot="email-code-form">
        <div className="space-y-2">
          <div className={SECTION_LABEL}>邮箱</div>
          <div className="flex h-[56px] items-center gap-2 rounded-[16px] bg-card pr-2 pl-4 ring-1 ring-transparent focus-within:ring-2 focus-within:ring-primary">
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="off"
              spellCheck={false}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setExpiresAtMs(null);
                setCode('');
              }}
              placeholder="你的邮箱"
              aria-label="邮箱地址"
              className="min-w-0 flex-1 bg-transparent text-[16px] leading-[22px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            {isLive ? (
              <span
                data-slot="code-countdown"
                role="timer"
                aria-label="验证码剩余有效时间"
                className="shrink-0 px-3 text-[14px] leading-[20px] tabular-nums text-muted-foreground"
              >
                {formatMmSs(secondsLeft)}
              </span>
            ) : (
              <button
                type="button"
                data-slot="send-code"
                disabled={!isEmailValid}
                onClick={() => {
                  setCode('');
                  setExpiresAtMs(Date.now() + CODE_VALID_SEC * 1000);
                }}
                className="inline-flex h-9 shrink-0 items-center rounded-full bg-secondary px-3.5 text-[13px] leading-[18px] font-semibold text-primary touch-manipulation cursor-pointer transition-opacity active:opacity-65 disabled:cursor-default disabled:bg-transparent disabled:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {isSent ? '重新获取' : '获取验证码'}
              </button>
            )}
          </div>
        </div>
        <div className="space-y-2">
          <div className={SECTION_LABEL}>验证码</div>
          <CodeSlots value={code} onChange={setCode} isDisabled={!isLive} />
          {isSent ? (
            <p
              data-slot="code-status"
              aria-live="polite"
              className={cn(
                'px-1 text-[13px] leading-[18px] break-all',
                isExpired ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {isExpired ? '验证码已过期，请重新获取' : `验证码已发送至 ${maskEmail(email)}`}
            </p>
          ) : null}
        </div>
      </div>
      <div className="mt-auto pt-6">
        <Button
          size="lg"
          className="w-full"
          disabled={!isLive || code.length < CODE_LENGTH}
          onClick={() => store.completeSignIn('EMAIL')}
        >
          继续
        </Button>
      </div>
    </div>
  );
}

/** Welcome: the product first, then the ways in, Apple on top. */
function WelcomeScreen({
  state,
  store,
  onBack,
  onEmail
}: Props & {
  readonly onBack?: (() => void) | undefined;
  readonly onEmail: () => void;
}): ReactNode {
  return (
    <div data-slot="sign-in-or-up" className="flex flex-1 flex-col px-5 pt-[54px] pb-[38px]">
      <div className="flex min-h-[44px] items-center">
        {onBack ? (
          <Button variant="glass" size="icon" aria-label="返回引导" onClick={onBack}>
            <ChevronLeft size={20} strokeWidth={1.85} />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-6 text-center">
        <div
          className="relative inline-flex h-32 w-32 items-center justify-center"
          aria-hidden="true"
        >
          <span className="absolute inset-0 rounded-full bg-primary/10" />
          <span className="absolute inset-4 rounded-full bg-primary/15" />
          <span className="relative inline-flex h-16 w-16 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[0_8px_20px_rgba(0,122,255,0.3)]">
            <Headphones size={30} strokeWidth={1.85} />
          </span>
        </div>
        <div className="space-y-2">
          <h1 className="text-[28px] leading-[34px] font-bold tracking-tight text-foreground">
            Post&amp;Comments Reader
          </h1>
          <p className="text-[15px] leading-[20px] text-muted-foreground">
            把帖子和评论变成可以收听的音频
          </p>
        </div>
      </div>
      <div className="space-y-3">
        <PendingShare state={state} store={store} />
        <Button
          size="lg"
          onClick={() => store.completeSignIn('APPLE')}
          className="w-full bg-[#141517] text-white hover:opacity-92 dark:bg-white dark:text-[#141517]"
        >
          <AppleMark />
          <span>通过 Apple 继续</span>
        </Button>
        <Button
          variant="secondary"
          size="lg"
          className="w-full"
          data-slot="email-entry"
          onClick={onEmail}
        >
          <Mail size={18} strokeWidth={1.85} aria-hidden="true" />
          <span>用邮箱继续</span>
        </Button>
        <div className="space-y-1 pt-2">
          <p className="text-center text-[12px] leading-[16px] text-muted-foreground">
            登录后同步你的收听队列与时长额度。
          </p>
          <LegalLine store={store} />
        </div>
      </div>
    </div>
  );
}

/* Intro illustrations, built from app pieces rather than images. */

function ShareArt(): ReactNode {
  return (
    <div className="relative mx-auto w-[248px]">
      <div className="rounded-[24px] bg-card p-4 shadow-[0_8px_24px_rgba(0,0,0,0.06)]">
        <div className="text-[12px] leading-[16px] text-muted-foreground">V2EX</div>
        <div className="mt-1 text-[15px] leading-[20px] font-semibold text-foreground">
          降噪耳机通透模式下听长内容，大家怎么避免漏听站名
        </div>
      </div>
      <div className="absolute -right-3 -bottom-5 inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-2 text-[13px] font-semibold text-primary-foreground shadow-lg">
        <Link2 size={15} strokeWidth={2} aria-hidden="true" />
        分享到 App
      </div>
    </div>
  );
}

function VoicesArt(): ReactNode {
  const rows = [
    { who: '原帖作者', isSpeaking: false },
    { who: '评论者 A', isSpeaking: true },
    { who: '评论者 B', isSpeaking: false }
  ];
  return (
    <div className="mx-auto w-[248px] space-y-2">
      {rows.map((r) => (
        <div
          key={r.who}
          className={cn(
            'flex items-center gap-2.5 rounded-[16px] bg-card px-3.5 py-2.5',
            r.isSpeaking && 'ring-[1.5px] ring-inset ring-primary/45'
          )}
        >
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-secondary text-[12px] font-semibold text-foreground">
            {r.who.slice(-1)}
          </span>
          <span
            className={cn(
              'flex-1 text-[14px] font-medium',
              r.isSpeaking ? 'text-primary' : 'text-muted-foreground'
            )}
          >
            {r.who}
          </span>
          {r.isSpeaking ? <SpeakingWave /> : null}
        </div>
      ))}
    </div>
  );
}

function TranslateArt(): ReactNode {
  return (
    <div className="mx-auto w-[248px] space-y-2">
      <div className="rounded-[16px] bg-card px-3.5 py-2.5 text-[13px] leading-[18px] text-muted-foreground">
        Preallocate everything and pass buffers through a lock-free queue.
      </div>
      <div className="flex justify-center text-primary" aria-hidden="true">
        <Languages size={20} strokeWidth={1.85} />
      </div>
      <div className="rounded-[16px] bg-card px-3.5 py-2.5 text-[14px] leading-[20px] text-foreground ring-[1.5px] ring-inset ring-primary/45">
        所有内存都预先分配，通过无锁队列传递缓冲区。
      </div>
    </div>
  );
}

const INTRO_PAGES = [
  {
    title: '分享一个链接就能听',
    body: '在论坛里点分享，或在 App 里粘贴帖子链接',
    art: <ShareArt />
  },
  { title: '每条评论，一个声音', body: '原帖和评论由不同的声音读出', art: <VoicesArt /> },
  { title: '外语帖子，译成中文听', body: '同语种原文一字不改', art: <TranslateArt /> }
] as const;

const SWIPE_THRESHOLD_PX = 40;

/** Horizontal swipe on the intro: left goes forward, right goes back. */
function useSwipe(onPrev: () => void, onNext: () => void) {
  const startXRef = useRef<number | null>(null);
  return {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      startXRef.current = e.clientX;
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      if (startXRef.current === null) return;
      const dxPx = e.clientX - startXRef.current;
      startXRef.current = null;
      if (dxPx < -SWIPE_THRESHOLD_PX) onNext();
      if (dxPx > SWIPE_THRESHOLD_PX) onPrev();
    }
  };
}

/**
 * First run: three intro pages (swipe or 继续, 跳过 at any point), then 登录或注册.
 * Someone arriving from a shared link skips the intro.
 */
export function AuthGate({ state, store }: Props): ReactNode {
  const welcomePage = INTRO_PAGES.length;
  const emailPage = welcomePage + 1;
  const [page, setPage] = useState(state.pendingShareIntent ? welcomePage : 0);
  const next = () => setPage((p) => Math.min(welcomePage, p + 1));
  const prev = () => setPage((p) => Math.max(0, p - 1));
  const swipe = useSwipe(prev, next);

  if (page === emailPage) {
    return <EmailSignInScreen store={store} onBack={() => setPage(welcomePage)} />;
  }
  if (page >= welcomePage || state.pendingShareIntent) {
    return (
      <WelcomeScreen
        state={state}
        store={store}
        onBack={state.pendingShareIntent ? undefined : () => setPage(welcomePage - 1)}
        onEmail={() => setPage(emailPage)}
      />
    );
  }

  const current = INTRO_PAGES[page];
  return (
    <div
      data-slot="intro"
      data-page={page}
      className="flex flex-1 touch-pan-y flex-col px-6 pt-[54px] pb-[38px]"
      {...swipe}
    >
      <div className="flex min-h-[44px] items-center justify-end">
        <button
          type="button"
          onClick={() => setPage(welcomePage)}
          className="min-h-[44px] px-2 text-[15px] font-medium text-muted-foreground cursor-pointer focus-visible:outline-2 focus-visible:outline-ring"
        >
          跳过
        </button>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center">{current?.art}</div>
      <div className="space-y-2 text-center">
        <h1 className="text-[28px] leading-[34px] font-bold tracking-tight text-foreground">
          {current?.title}
        </h1>
        <p className="text-[15px] leading-[20px] text-muted-foreground">{current?.body}</p>
      </div>
      <div className="mt-8 space-y-5">
        <div className="flex justify-center gap-1.5" aria-hidden="true">
          {INTRO_PAGES.map((p, i) => (
            <span
              key={p.title}
              className={cn(
                'h-1.5 rounded-full transition-[width,background-color] duration-200 ease-out',
                i === page ? 'w-5 bg-foreground' : 'w-1.5 bg-border'
              )}
            />
          ))}
        </div>
        <Button size="lg" className="w-full" onClick={next}>
          {page === welcomePage - 1 ? '开始使用' : '继续'}
        </Button>
      </div>
    </div>
  );
}
