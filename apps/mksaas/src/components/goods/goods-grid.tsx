import { LocaleLink } from '@/i18n/navigation';
import { formatCNY } from '@/lib/money';
import { PackageOpenIcon } from 'lucide-react';
import { getTranslations } from 'next-intl/server';

interface GoodsItem {
  id: string;
  name: string;
  price: number;
  image: string | null;
  description: string | null;
}

export async function GoodsGrid({ goods }: { goods: GoodsItem[] }) {
  const t = await getTranslations('GoodsPage');

  if (goods.length === 0) {
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-4 py-20">
        <PackageOpenIcon className="size-12" />
        <p>{t('empty')}</p>
      </div>
    );
  }

  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
      {goods.map((item) => (
        <LocaleLink
          key={item.id}
          href={`/goods/${item.id}`}
          className="group block"
        >
          <article className="bg-card overflow-hidden rounded-xl border transition-shadow group-hover:shadow-md">
            <div className="bg-muted aspect-square">
              {item.image ? (
                <img
                  src={item.image}
                  alt={item.name}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="text-muted-foreground flex h-full items-center justify-center">
                  <PackageOpenIcon className="size-8" />
                </div>
              )}
            </div>
            <div className="space-y-1 p-4">
              <h3 className="truncate font-medium group-hover:text-primary">
                {item.name}
              </h3>
              {item.description && (
                <p className="text-muted-foreground line-clamp-2 text-sm">
                  {item.description}
                </p>
              )}
              <p className="pt-1 text-lg font-semibold">
                {formatCNY(item.price)}
              </p>
            </div>
          </article>
        </LocaleLink>
      ))}
    </div>
  );
}
