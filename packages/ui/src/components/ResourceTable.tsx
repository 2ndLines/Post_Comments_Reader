import {
  type ColumnDef,
  type Header,
  type Row,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import {
  Input,
  Table,
  type TableColumnsType,
  type TablePaginationConfig,
  type TableProps,
} from "antd";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import { cn } from "../lib/cn.ts";

export type ResourceTableSize = "small" | "medium" | "large";

export interface ResourceTableProps<TData> {
  readonly data: readonly TData[];
  readonly columns: readonly ColumnDef<TData, unknown>[];
  readonly searchPlaceholder?: string;
  readonly emptyMessage?: string;
  readonly pageSize?: number;
  readonly initialSearch?: string;
  readonly minTableWidthClass?: string;
  readonly rowKey?: string | ((row: TData) => React.Key);
  readonly size?: ResourceTableSize;
  readonly loading?: boolean;
  readonly onRowClick?: (row: TData) => void;
  readonly className?: string;
}

const DEFAULT_PAGE_SIZE = 10;
const CANDIDATE_ROW_ID_FIELDS: readonly string[] = [
  "id",
  "audit_id",
  "run_id",
  "account_id",
  "masked_account_id",
  "record_id",
  "flag_key",
  "alert_id",
  "incident_id",
  "entry_id",
  "item_id",
  "release_id",
  "waiver_id",
  "task_id",
  "fixture_id",
  "suite_id",
  "feedback_id",
  "key",
];

const FALLBACK_OBJECT_KEYS = new WeakMap<object, string>();
let syntheticRowKeySeq = 0;

function clampPageSize(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_PAGE_SIZE;
  }
  const truncated = Math.trunc(raw);
  return truncated >= 1 ? truncated : DEFAULT_PAGE_SIZE;
}

function readCandidateKey(record: Record<string, unknown>, field: string): React.Key | undefined {
  const value = record[field];
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

function getSyntheticObjectKey(record: object): string {
  const existing = FALLBACK_OBJECT_KEYS.get(record);
  if (existing !== undefined) {
    return existing;
  }
  syntheticRowKeySeq += 1;
  const created = `row-${syntheticRowKeySeq}`;
  FALLBACK_OBJECT_KEYS.set(record, created);
  return created;
}

function resolveObjectRowKey(record: object, explicitField?: string): React.Key {
  const map = record as Record<string, unknown>;
  if (explicitField !== undefined) {
    const explicit = readCandidateKey(map, explicitField);
    if (explicit !== undefined) {
      return explicit;
    }
  }
  for (const field of CANDIDATE_ROW_ID_FIELDS) {
    const candidate = readCandidateKey(map, field);
    if (candidate !== undefined) {
      return candidate;
    }
  }
  return getSyntheticObjectKey(record);
}

function resolveStableRowKey<TData>(
  record: TData,
  fallbackId: string,
  explicitRowKey?: string | ((row: TData) => React.Key),
): React.Key {
  if (typeof explicitRowKey === "function") {
    return explicitRowKey(record);
  }
  if (record !== null && typeof record === "object") {
    return resolveObjectRowKey(record, explicitRowKey);
  }
  return fallbackId;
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

function ColumnHeaderLabel<TData>({ header }: { readonly header: Header<TData, unknown> }) {
  const canSort = header.column.getCanSort();
  const label = flexRender(header.column.columnDef.header, header.getContext());
  if (!canSort) {
    return <span className="text-[11px] font-medium text-ink-muted">{label}</span>;
  }
  return (
    <button
      type="button"
      onClick={header.column.getToggleSortingHandler()}
      className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-left text-[11px] font-medium text-ink-muted hover:text-ink"
    >
      <span>{label}</span>
      <SortIndicator direction={header.column.getIsSorted()} />
    </button>
  );
}

const ZH_PAGINATION_LOCALE = {
  items_per_page: "条/页",
  jump_to: "跳至",
  jump_to_confirm: "确定",
  page: "页",
  prev_page: "上一页",
  next_page: "下一页",
  prev_5: "向前 5 页",
  next_5: "向后 5 页",
  prev_3: "向前 3 页",
  next_3: "向后 3 页",
};

function renderZhPaginationItem(
  _page: number,
  type: "page" | "prev" | "next" | "jump-prev" | "jump-next",
  originalElement: React.ReactNode,
): React.ReactNode {
  if (type === "prev") {
    return <span className="px-2 text-xs">上一页</span>;
  }
  if (type === "next") {
    return <span className="px-2 text-xs">下一页</span>;
  }
  return originalElement;
}

function buildAntdColumns<TData>(
  leafHeaders: readonly Header<TData, unknown>[],
): TableColumnsType<Row<TData>> {
  return leafHeaders.map((header) => ({
    key: header.id,
    title: <ColumnHeaderLabel header={header} />,
    render: (_value: unknown, row: Row<TData>) => {
      const cell = row.getVisibleCells().find((item) => item.column.id === header.column.id);
      if (cell === undefined) {
        return null;
      }
      return flexRender(cell.column.columnDef.cell, cell.getContext());
    },
  }));
}

export function ResourceTable<TData>({
  data,
  columns,
  searchPlaceholder = "按关键词筛选记录...",
  emptyMessage = "当前条件下暂无记录。",
  pageSize = DEFAULT_PAGE_SIZE,
  initialSearch = "",
  minTableWidthClass,
  rowKey,
  size = "small",
  loading = false,
  onRowClick,
  className,
}: ResourceTableProps<TData>) {
  const effectivePageSize = clampPageSize(pageSize);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState<string>(initialSearch);
  const [pageState, setPageState] = useState<{
    readonly page: number;
    readonly pageSize: number;
  }>({
    page: 1,
    pageSize: effectivePageSize,
  });

  const activePage = pageState.pageSize === effectivePageSize ? pageState.page : 1;

  const mutableData = useMemo(() => [...data], [data]);
  const mutableColumns = useMemo(() => [...columns], [columns]);

  const table = useReactTable({
    data: mutableData,
    columns: mutableColumns,
    state: {
      sorting,
      globalFilter,
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  const filteredRows = table.getRowModel().rows;
  const filteredTotal = filteredRows.length;
  const pageCount = Math.max(1, Math.ceil(filteredTotal / effectivePageSize));
  const safePage = Math.min(activePage, pageCount);

  const leafHeaders = table.getLeafHeaders();
  const antdColumns = useMemo(() => buildAntdColumns(leafHeaders), [leafHeaders]);

  const paginationConfig: false | TablePaginationConfig =
    pageCount > 1
      ? {
          current: safePage,
          pageSize: effectivePageSize,
          total: filteredTotal,
          showSizeChanger: false,
          locale: ZH_PAGINATION_LOCALE,
          itemRender: renderZhPaginationItem,
          onChange: (nextPage) => setPageState({ page: nextPage, pageSize: effectivePageSize }),
        }
      : false;

  const RowTable = Table as React.ComponentType<TableProps<Row<TData>>>;

  return (
    <div data-slot="resource-table" className={cn("min-w-0 space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 sm:max-w-xs">
          <Input
            type="search"
            size="small"
            prefix={<Search className="size-3.5 text-ink-muted" aria-hidden="true" />}
            aria-label={searchPlaceholder}
            placeholder={searchPlaceholder}
            value={globalFilter}
            onChange={(event) => {
              setGlobalFilter(event.target.value);
              setPageState({ page: 1, pageSize: effectivePageSize });
            }}
            className="w-full text-xs"
          />
        </div>
        <div className="font-mono text-[11px] tabular-nums text-ink-muted">
          共 {filteredTotal} 条记录 · 第 {safePage} / {pageCount} 页
        </div>
      </div>

      <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
        <RowTable
          dataSource={filteredRows}
          columns={antdColumns}
          rowKey={(row) => resolveStableRowKey(row.original, row.id, rowKey)}
          size={size}
          loading={loading}
          scroll={{ x: "max-content" }}
          pagination={paginationConfig}
          locale={{
            emptyText: <span className="text-xs text-ink-muted">{emptyMessage}</span>,
            triggerAsc: "点击升序",
            triggerDesc: "点击降序",
            cancelSort: "取消排序",
          }}
          className={cn("w-full text-xs", minTableWidthClass)}
          {...(onRowClick !== undefined
            ? {
                onRow: (row) => ({
                  tabIndex: 0,
                  className: "cursor-pointer",
                  onClick: () => onRowClick(row.original),
                  onKeyDown: (event: React.KeyboardEvent<HTMLTableRowElement>) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onRowClick(row.original);
                    }
                  },
                }),
              }
            : {})}
        />
      </div>
    </div>
  );
}
