import { Button } from '@/components/ui/button';
import { LocaleLink } from '@/i18n/navigation';
import { getTranslations } from 'next-intl/server';

interface GoodsPaginationProps {
  page: number;
  totalPages: number;
}

export async function GoodsPagination({
  page,
  totalPages,
}: GoodsPaginationProps) {
  const t = await getTranslations('GoodsPage');

  if (totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-center gap-4">
      {page > 1 ? (
        <Button asChild variant="outline">
          <LocaleLink href={`/goods?page=${page - 1}`}>
            {t('pagination.previous')}
          </LocaleLink>
        </Button>
      ) : (
        <Button variant="outline" disabled>
          {t('pagination.previous')}
        </Button>
      )}

      <span className="text-muted-foreground text-sm">
        {t('pagination.status', { page, total: totalPages })}
      </span>

      {page < totalPages ? (
        <Button asChild variant="outline">
          <LocaleLink href={`/goods?page=${page + 1}`}>
            {t('pagination.next')}
          </LocaleLink>
        </Button>
      ) : (
        <Button variant="outline" disabled>
          {t('pagination.next')}
        </Button>
      )}
    </div>
  );
}
