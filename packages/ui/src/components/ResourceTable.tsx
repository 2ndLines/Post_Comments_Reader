import {
  type ColumnDef,
  type Header,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "../lib/cn.ts";
import { Button } from "../primitives/button.tsx";

export interface ResourceTableProps<TData> {
  readonly data: readonly TData[];
  readonly columns: readonly ColumnDef<TData, unknown>[];
  readonly searchPlaceholder?: string;
  readonly emptyMessage?: string;
  readonly pageSize?: number;
  readonly initialSearch?: string;
  readonly minTableWidthClass?: string;
  readonly onRowClick?: (row: TData) => void;
  readonly className?: string;
}

function SortIndicator({ direction }: { readonly direction: false | "asc" | "desc" }) {
  if (direction === "asc") {
    return <ArrowUp className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (direction === "desc") {
    return <ArrowDown className="size-3 shrink-0" aria-hidden="true" />;
  }
  return <ArrowUpDown className="size-3 shrink-0 opacity-50" aria-hidden="true" />;
}

function HeaderCell<TData>({ header }: { readonly header: Header<TData, unknown> }) {
  if (header.isPlaceholder) {
    return <th className="px-3 py-2 font-medium" />;
  }
  const canSort = header.column.getCanSort();
  const label = flexRender(header.column.columnDef.header, header.getContext());

  return (
    <th className="px-3 py-2 text-left font-medium whitespace-nowrap">
      {canSort ? (
        <button
          type="button"
          onClick={header.column.getToggleSortingHandler()}
          className="inline-flex items-center gap-1 text-left text-[11px] font-medium text-ink-muted hover:text-ink"
        >
          <span>{label}</span>
          <SortIndicator direction={header.column.getIsSorted()} />
        </button>
      ) : (
        <span className="text-[11px] font-medium text-ink-muted">{label}</span>
      )}
    </th>
  );
}

export function ResourceTable<TData>({
  data,
  columns,
  searchPlaceholder = "按关键词筛选记录...",
  emptyMessage = "当前条件下暂无记录。",
  pageSize = 10,
  initialSearch = "",
  minTableWidthClass = "min-w-[560px]",
  onRowClick,
  className,
}: ResourceTableProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState<string>(initialSearch);

  const mutableData = useMemo(() => [...data], [data]);
  const mutableColumns = useMemo(() => [...columns], [columns]);

  const table = useReactTable({
    data: mutableData,
    columns: mutableColumns,
    state: {
      sorting,
      globalFilter,
    },
    initialState: {
      pagination: {
        pageSize,
      },
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const rows = table.getRowModel().rows;
  const filteredTotal = table.getFilteredRowModel().rows.length;
  const pageCount = Math.max(1, table.getPageCount());
  const currentPageIndex = table.getState().pagination.pageIndex;

  return (
    <div data-slot="resource-table" className={cn("min-w-0 space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label={searchPlaceholder}
            placeholder={searchPlaceholder}
            value={globalFilter}
            onChange={(event) => setGlobalFilter(event.target.value)}
            className="h-8 w-full rounded-[8px] border border-rule-2 bg-paper pr-3 pl-8 text-xs text-ink placeholder:text-ink-muted"
          />
        </div>
        <div className="font-mono text-[11px] tabular-nums text-ink-muted">
          共 {filteredTotal} 条记录 · 第 {currentPageIndex + 1} / {pageCount} 页
        </div>
      </div>

      <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
        <table className={cn("w-full border-collapse text-left text-xs", minTableWidthClass)}>
          <thead className="bg-paper-2 text-[11px] text-ink-muted">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="border-b border-rule">
                {headerGroup.headers.map((header) => (
                  <HeaderCell key={header.id} header={header} />
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={Math.max(1, mutableColumns.length)}
                  className="px-4 py-8 text-center text-xs text-ink-muted"
                >
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  onKeyDown={
                    onRowClick
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onRowClick(row.original);
                          }
                        }
                      : undefined
                  }
                  className={cn(
                    "border-b border-rule last:border-b-0",
                    onRowClick ? "cursor-pointer hover:bg-paper-2/70" : undefined,
                  )}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-3 py-2.5 align-middle text-ink">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pageCount > 1 ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
          >
            上一页
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
          >
            下一页
          </Button>
        </div>
      ) : null}
    </div>
  );
}
