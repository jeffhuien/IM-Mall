import { createGoodsAction } from '@/actions/create-goods';
import { deleteGoodsAction } from '@/actions/delete-goods';
import { getGoodsAction } from '@/actions/get-goods';
import { getGoodsDetailAction } from '@/actions/get-goods-detail';
import { updateGoodsAction } from '@/actions/update-goods';
import { updateGoodsStatusAction } from '@/actions/update-goods-status';
import type { GoodsStatus, GoodsSkuInput } from '@/types/goods';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { SortingState } from '@tanstack/react-table';

export const goodsKeys = {
  all: ['goods'] as const,
  lists: () => [...goodsKeys.all, 'lists'] as const,
  list: (filters: {
    pageIndex: number;
    pageSize: number;
    search: string;
    sorting: SortingState;
  }) => [...goodsKeys.lists(), filters] as const,
  detail: (id: string) => [...goodsKeys.all, 'detail', id] as const,
};

export function useGoods(
  pageIndex: number,
  pageSize: number,
  search: string,
  sorting: SortingState
) {
  return useQuery({
    queryKey: goodsKeys.list({ pageIndex, pageSize, search, sorting }),
    queryFn: async () => {
      const result = await getGoodsAction({
        pageIndex,
        pageSize,
        search,
        sorting,
      });

      if (!result?.data?.success) {
        throw new Error(result?.data?.error || 'Failed to fetch goods');
      }

      return {
        items: result.data.data?.items || [],
        total: result.data.data?.total || 0,
      };
    },
    placeholderData: keepPreviousData,
  });
}

export function useGoodsDetail(id: string | null) {
  return useQuery({
    queryKey: goodsKeys.detail(id || ''),
    queryFn: async () => {
      const result = await getGoodsDetailAction({ id: id! });

      if (!result?.data?.success) {
        throw new Error(result?.data?.error || 'Failed to fetch goods');
      }

      return result.data.data;
    },
    enabled: Boolean(id),
  });
}

export interface GoodsInput {
  name: string;
  description?: string;
  image?: string;
  price: number;
  status: GoodsStatus;
  skus: (GoodsSkuInput & { id?: string })[];
}

export function useCreateGoods() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: GoodsInput) => {
      const result = await createGoodsAction(input);
      if (!result?.data?.success) {
        throw new Error(result?.data?.error || '创建商品失败');
      }
      return result.data.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goodsKeys.all });
    },
  });
}

export function useUpdateGoods() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: GoodsInput & { id: string }) => {
      const result = await updateGoodsAction(input);
      if (!result?.data?.success) {
        throw new Error(result?.data?.error || '更新商品失败');
      }
      return result.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goodsKeys.all });
    },
  });
}

export function useDeleteGoods() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id }: { id: string }) => {
      const result = await deleteGoodsAction({ id });
      if (!result?.data?.success) {
        throw new Error(result?.data?.error || '删除商品失败');
      }
      return result.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goodsKeys.all });
    },
  });
}

export function useUpdateGoodsStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, status }: { id: string; status: GoodsStatus }) => {
      const result = await updateGoodsStatusAction({ id, status });
      if (!result?.data?.success) {
        throw new Error(result?.data?.error || '更新状态失败');
      }
      return result.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goodsKeys.all });
    },
  });
}
