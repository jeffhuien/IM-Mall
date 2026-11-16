'use client';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useDeleteGoods, useUpdateGoodsStatus } from '@/hooks/use-goods';
import { formatDate } from '@/lib/formatter';
import { formatCNY } from '@/lib/money';
import type { GoodsListItem, GoodsStatus } from '@/types/goods';
import {
  type ColumnDef,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

interface GoodsTableProps {
  data: GoodsListItem[];
  total: number;
  pageIndex: number;
  pageSize: number;
  search: string;
  sorting: SortingState;
  loading?: boolean;
  onSearch: (search: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onSortingChange: (sorting: SortingState) => void;
  onCreate: () => void;
  onEdit: (id: string) => void;
}

function SortHeader({ column, title }: { column: any; title: string }) {
  const sorted = column.getIsSorted();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-2 h-8 gap-1"
      onClick={() => column.toggleSorting(sorted === 'asc')}
    >
      {title}
      {sorted === 'asc' ? (
        <ArrowUpIcon className="size-4" />
      ) : sorted === 'desc' ? (
        <ArrowDownIcon className="size-4" />
      ) : null}
    </Button>
  );
}

function StatusBadge({ status }: { status: string }) {
  const t = useTranslations('Dashboard.admin.goods');
  const variant =
    status === 'active'
      ? 'default'
      : status === 'archived'
        ? 'outline'
        : 'secondary';
  const label =
    status === 'active'
      ? t('status.active')
      : status === 'archived'
        ? t('status.archived')
        : t('status.draft');
  return (
    <Badge variant={variant} className="px-1.5">
      {label}
    </Badge>
  );
}

export function GoodsTable({
  data,
  total,
  pageIndex,
  pageSize,
  search,
  sorting,
  loading,
  onSearch,
  onPageChange,
  onPageSizeChange,
  onSortingChange,
  onCreate,
  onEdit,
}: GoodsTableProps) {
  const t = useTranslations('Dashboard.admin.goods');
  const tTable = useTranslations('Common.table');
  const deleteMutation = useDeleteGoods();
  const statusMutation = useUpdateGoodsStatus();
  const [deleteTarget, setDeleteTarget] = useState<GoodsListItem | null>(null);

  const columns: ColumnDef<GoodsListItem>[] = [
    {
      accessorKey: 'name',
      header: ({ column }) => (
        <SortHeader column={column} title={t('columns.name')} />
      ),
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="flex items-center gap-3 pl-3">
            {item.image ? (
              <img
                src={item.image}
                alt={item.name}
                className="size-10 shrink-0 rounded-md border object-cover"
              />
            ) : (
              <div className="size-10 shrink-0 rounded-md border bg-muted" />
            )}
            <span className="font-medium">{item.name}</span>
          </div>
        );
      },
    },
    {
      accessorKey: 'price',
      header: ({ column }) => (
        <SortHeader column={column} title={t('columns.price')} />
      ),
      cell: ({ row }) => (
        <div className="pl-3">{formatCNY(row.original.price)}</div>
      ),
    },
    {
      accessorKey: 'status',
      header: ({ column }) => (
        <SortHeader column={column} title={t('columns.status')} />
      ),
      cell: ({ row }) => (
        <div className="pl-3">
          <StatusBadge status={row.original.status} />
        </div>
      ),
    },
    {
      accessorKey: 'skuCount',
      header: () => <div className="pl-3">{t('columns.skuCount')}</div>,
      cell: ({ row }) => <div className="pl-3">{row.original.skuCount}</div>,
    },
    {
      accessorKey: 'totalStock',
      header: () => <div className="pl-3">{t('columns.stock')}</div>,
      cell: ({ row }) => <div className="pl-3">{row.original.totalStock}</div>,
    },
    {
      accessorKey: 'createdAt',
      header: ({ column }) => (
        <SortHeader column={column} title={t('columns.createdAt')} />
      ),
      cell: ({ row }) => (
        <div className="pl-3">{formatDate(row.original.createdAt)}</div>
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const item = row.original;
        const nextStatus: GoodsStatus =
          item.status === 'active' ? 'draft' : 'active';
        return (
          <div className="flex justify-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-8">
                  <MoreHorizontalIcon className="size-4" />
                  <span className="sr-only">{t('actions.openMenu')}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-36">
                <DropdownMenuItem
                  className="cursor-pointer"
                  onClick={() => onEdit(item.id)}
                >
                  {t('actions.edit')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer"
                  disabled={statusMutation.isPending}
                  onClick={() =>
                    statusMutation.mutate(
                      { id: item.id, status: nextStatus },
                      {
                        onSuccess: () =>
                          toast.success(t('actions.statusSuccess')),
                        onError: (error) => toast.error(error.message),
                      }
                    )
                  }
                >
                  {item.status === 'active'
                    ? t('actions.unpublish')
                    : t('actions.publish')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  className="cursor-pointer"
                  onClick={() => setDeleteTarget(item)}
                >
                  {t('actions.delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    },
  ];

  const table = useReactTable({
    data,
    columns,
    pageCount: Math.ceil(total / pageSize),
    state: {
      sorting,
      pagination: { pageIndex, pageSize },
    },
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      onSortingChange(next);
    },
    onPaginationChange: (updater) => {
      const next =
        typeof updater === 'function'
          ? updater({ pageIndex, pageSize })
          : updater;
      if (next.pageIndex !== pageIndex) onPageChange(next.pageIndex);
      if (next.pageSize !== pageSize) onPageSizeChange(next.pageSize);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    manualPagination: true,
    manualSorting: true,
  });

  const confirmDelete = () => {
    if (!deleteTarget) return;
    deleteMutation.mutate(
      { id: deleteTarget.id },
      {
        onSuccess: () => {
          toast.success(t('actions.deleteSuccess'));
          setDeleteTarget(null);
        },
        onError: (error) => toast.error(error.message),
      }
    );
  };

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex items-center justify-between gap-4 px-4 lg:px-6">
        <Input
          placeholder={t('search')}
          value={search}
          onChange={(event) => {
            onSearch(event.target.value);
            onPageChange(0);
          }}
          className="max-w-sm"
        />
        <Button className="cursor-pointer" onClick={onCreate}>
          <PlusIcon />
          {t('create')}
        </Button>
      </div>

      <div className="relative flex flex-col gap-4 overflow-auto px-4 lg:px-6">
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader className="bg-muted sticky top-0 z-10">
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead key={header.id}>
                      {header.isPlaceholder
                        ? null
                        : flexRender(
                            header.column.columnDef.header,
                            header.getContext()
                          )}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell
                    colSpan={columns.length}
                    className="h-24 text-center"
                  >
                    {tTable('loading')}
                  </TableCell>
                </TableRow>
              ) : table.getRowModel().rows.length > 0 ? (
                table.getRowModel().rows.map((row) => (
                  <TableRow key={row.id} className="h-14">
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id} className="py-3">
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext()
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={columns.length}
                    className="h-24 text-center"
                  >
                    {tTable('noResults')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <div className="flex items-center justify-between px-4">
          <div className="flex w-full items-center gap-8 lg:w-fit">
            <div className="hidden items-center gap-2 lg:flex">
              <span className="text-sm font-medium">
                {tTable('rowsPerPage')}
              </span>
              <Select
                value={`${pageSize}`}
                onValueChange={(value) => {
                  onPageSizeChange(Number(value));
                  onPageChange(0);
                }}
              >
                <SelectTrigger size="sm" className="w-20 cursor-pointer">
                  <SelectValue placeholder={pageSize} />
                </SelectTrigger>
                <SelectContent side="top">
                  {[10, 20, 30, 40, 50].map((size) => (
                    <SelectItem key={size} value={`${size}`}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex w-fit items-center justify-center text-sm font-medium">
              {tTable('page')} {pageIndex + 1} /{' '}
              {Math.max(1, Math.ceil(total / pageSize))}
            </div>
            <div className="ml-auto flex items-center gap-2 lg:ml-0">
              <Button
                variant="outline"
                className="hidden size-8 p-0 lg:flex"
                onClick={() => onPageChange(0)}
                disabled={pageIndex === 0}
              >
                <ChevronsLeftIcon />
              </Button>
              <Button
                variant="outline"
                className="size-8"
                size="icon"
                onClick={() => onPageChange(pageIndex - 1)}
                disabled={pageIndex === 0}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                variant="outline"
                className="size-8"
                size="icon"
                onClick={() => onPageChange(pageIndex + 1)}
                disabled={pageIndex + 1 >= Math.ceil(total / pageSize)}
              >
                <ChevronRightIcon />
              </Button>
              <Button
                variant="outline"
                className="hidden size-8 p-0 lg:flex"
                onClick={() =>
                  onPageChange(Math.max(0, Math.ceil(total / pageSize) - 1))
                }
                disabled={pageIndex + 1 >= Math.ceil(total / pageSize)}
              >
                <ChevronsRightIcon />
              </Button>
            </div>
          </div>
        </div>
      </div>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('delete.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('delete.description', { name: deleteTarget?.name || '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('delete.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              disabled={deleteMutation.isPending}
            >
              {t('delete.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
