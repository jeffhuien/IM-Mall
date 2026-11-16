import { GoodsGrid } from '@/components/goods/goods-grid';
import { GoodsPagination } from '@/components/goods/goods-pagination';
import Container from '@/components/layout/container';
import { PUBLIC_GOODS_PAGE_SIZE, getActiveGoods } from '@/lib/goods-query';
import { getTranslations } from 'next-intl/server';

interface GoodsListPageProps {
  searchParams: Promise<{ page?: string }>;
}

/**
 * 商品列表页（公开），展示所有在售商品
 */
export default async function GoodsListPage({
  searchParams,
}: GoodsListPageProps) {
  const t = await getTranslations('GoodsPage');
  const { page: pageParam } = await searchParams;
  const requestedPage = Number(pageParam);
  const page =
    Number.isFinite(requestedPage) && requestedPage >= 1
      ? Math.floor(requestedPage)
      : 1;

  const { items, total } = await getActiveGoods(page);
  const totalPages = Math.max(1, Math.ceil(total / PUBLIC_GOODS_PAGE_SIZE));

  return (
    <Container className="mt-8 flex max-w-6xl flex-col gap-10 px-4 pb-2">
      <div className="space-y-3">
        <h1 className="text-center text-3xl font-bold tracking-tight">
          {t('title')}
        </h1>
        <p className="text-muted-foreground text-center text-lg">
          {t('subtitle')}
        </p>
      </div>
      <GoodsGrid goods={items} />
      <GoodsPagination
        page={Math.min(page, totalPages)}
        totalPages={totalPages}
      />
    </Container>
  );
}
