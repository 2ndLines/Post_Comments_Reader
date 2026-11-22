import { cn } from '@/lib/utils';
import { type HTMLAttributes, type ReactNode, createContext, useContext } from 'react';

interface TabsContextValue {
  readonly value: string;
  readonly onValueChange: (val: string) => void;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext(): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) {
    throw new Error('Tabs subcomponents must be rendered within <Tabs>');
  }
  return ctx;
}

export interface TabsProps extends HTMLAttributes<HTMLDivElement> {
  readonly value: string;
  readonly onValueChange: (val: string) => void;
  readonly children: ReactNode;
}

export function Tabs({
  value,
  onValueChange,
  className,
  children,
  ...props
}: TabsProps): ReactNode {
  return (
    <TabsContext.Provider value={{ value, onValueChange }}>
      <div data-slot="tabs" className={cn('flex flex-col gap-2', className)} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

export function TabsList({ className, ...props }: HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div
      role="tablist"
      data-slot="tabs-list"
      className={cn(
        'inline-grid w-full items-center gap-1 rounded-full bg-[var(--segment-track)] p-1 text-muted-foreground',
        className
      )}
      {...props}
    />
  );
}

export interface TabsTriggerProps {
  readonly value: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

export function TabsTrigger({
  value,
  disabled = false,
  className,
  children
}: TabsTriggerProps): ReactNode {
  const ctx = useTabsContext();
  const isSelected = ctx.value === value;

  return (
    <button
      type="button"
      role="tab"
      data-slot="tabs-trigger"
      aria-selected={isSelected}
      aria-disabled={disabled ? 'true' : undefined}
      disabled={disabled}
      onClick={() => {
        if (!disabled) {
          ctx.onValueChange(value);
        }
      }}
      className={cn(
        'inline-flex min-h-[44px] items-center justify-center rounded-full px-3 text-[13px] font-semibold whitespace-nowrap touch-manipulation transition-[transform,background-color,color,box-shadow] duration-150 ease-out active:scale-[0.97] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45',
        isSelected
          ? 'bg-card text-foreground shadow-sm'
          : 'text-muted-foreground hover:text-foreground',
        className
      )}
    >
      {children}
    </button>
  );
}

export interface TabsContentProps extends HTMLAttributes<HTMLDivElement> {
  readonly value: string;
  readonly children: ReactNode;
}

export function TabsContent({ value, className, children, ...props }: TabsContentProps): ReactNode {
  const ctx = useTabsContext();
  if (ctx.value !== value) return null;
  return (
    <div
      role="tabpanel"
      data-slot="tabs-content"
      className={cn('outline-none', className)}
      {...props}
    >
      {children}
    </div>
  );
}
