import { cn } from "@/lib/utils";
import type * as React from "react";

export function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("motion-safe:animate-pulse rounded-md bg-paper-3/70", className)}
      {...props}
    />
  );
}

export function DashboardOverviewSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="正在加载界面内容">
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="apple-card-surface space-y-3 p-5 lg:col-span-4">
          <Skeleton className="h-4 w-24 rounded-full" />
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:col-span-8">
          <div className="apple-card-surface space-y-2.5 p-4">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-3 w-40" />
          </div>
          <div className="apple-card-surface space-y-2.5 p-4">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-3 w-40" />
          </div>
          <div className="apple-card-surface space-y-2.5 p-4">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-3 w-40" />
          </div>
          <div className="apple-card-surface space-y-2.5 p-4">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-3 w-40" />
          </div>
        </div>
      </div>
      <div className="apple-card-surface space-y-3 p-5">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-44 w-full rounded-xl" />
      </div>
    </div>
  );
}

export function SidebarListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-label="正在加载列表">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton placeholders
          key={`sidebar-skeleton-${index}`}
          className="space-y-2 rounded-[9px] border border-rule bg-surface p-3"
        >
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-12 rounded-full" />
            <Skeleton className="h-3.5 w-20" />
          </div>
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-3 w-3/5" />
        </div>
      ))}
    </div>
  );
}

export function TableRowsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2 py-2" aria-busy="true" aria-label="正在加载表格数据">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
          key={`table-skeleton-${index}`}
          className="flex items-center justify-between gap-3 rounded-lg border border-rule/70 bg-paper-2/40 px-3 py-2.5"
        >
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}
