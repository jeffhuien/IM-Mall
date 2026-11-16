'use client';

import { GoodsFormDialog } from '@/components/admin/goods-form-dialog';
import { GoodsTable } from '@/components/admin/goods-table';
import { useGoods } from '@/hooks/use-goods';
import type { SortingState } from '@tanstack/react-table';
import {
  parseAsIndex,
  parseAsInteger,
  parseAsString,
  useQueryStates,
} from 'nuqs';
import { useMemo, useState } from 'react';

export function GoodsPageClient() {
  const [{ page, pageSize, search, sortId, sortDesc }, setQueryStates] =
    useQueryStates({
      page: parseAsIndex.withDefault(0),
      pageSize: parseAsInteger.withDefault(10),
      search: parseAsString.withDefault(''),
      sortId: parseAsString.withDefault('createdAt'),
      sortDesc: parseAsInteger.withDefault(1),
    });

  const sorting: SortingState = useMemo(
    () => [{ id: sortId, desc: Boolean(sortDesc) }],
    [sortId, sortDesc]
  );

  const { data, isLoading } = useGoods(page, pageSize, search, sorting);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const openCreate = () => {
    setEditingId(null);
    setFormOpen(true);
  };

  const openEdit = (id: string) => {
    setEditingId(id);
    setFormOpen(true);
  };

  return (
    <>
      <GoodsTable
        data={data?.items || []}
        total={data?.total || 0}
        pageIndex={page}
        pageSize={pageSize}
        search={search}
        sorting={sorting}
        loading={isLoading}
        onSearch={(newSearch) => setQueryStates({ search: newSearch, page: 0 })}
        onPageChange={(newPageIndex) => setQueryStates({ page: newPageIndex })}
        onPageSizeChange={(newPageSize) =>
          setQueryStates({ pageSize: newPageSize, page: 0 })
        }
        onSortingChange={(newSorting) => {
          if (newSorting.length > 0) {
            setQueryStates({
              sortId: newSorting[0].id,
              sortDesc: newSorting[0].desc ? 1 : 0,
            });
          }
        }}
        onCreate={openCreate}
        onEdit={openEdit}
      />

      <GoodsFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        goodsId={editingId}
      />
    </>
  );
}
