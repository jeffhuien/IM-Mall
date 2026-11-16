'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LocaleLink } from '@/i18n/navigation';
import { formatCNY } from '@/lib/money';
import { cn } from '@/lib/utils';
import { ArrowLeftIcon, PackageOpenIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

interface GoodsSkuView {
  id: string;
  sku: string;
  attributes: Record<string, string>;
  price: number | null;
  stock: number;
  enabled: boolean;
}

interface GoodsDetailViewProps {
  goods: {
    id: string;
    name: string;
    price: number;
    description: string | null;
    image: string | null;
    skus: GoodsSkuView[];
  };
}

export function GoodsDetailView({ goods }: GoodsDetailViewProps) {
  const t = useTranslations('GoodsPage.detail');
  const [selected, setSelected] = useState<Record<string, string>>({});

  // 从 SKU 的 attributes 里提取可选的规格维度和值
  const dimensions = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const sku of goods.skus) {
      for (const [key, value] of Object.entries(sku.attributes)) {
        const values = map.get(key) ?? [];
        if (!values.includes(value)) values.push(value);
        map.set(key, values);
      }
    }
    return Array.from(map, ([key, values]) => ({ key, values }));
  }, [goods.skus]);

  const matchedSku = useMemo(() => {
    if (goods.skus.length === 0) return null;
    if (dimensions.length === 0) return goods.skus[0];
    if (dimensions.some(({ key }) => !selected[key])) return null;
    return (
      goods.skus.find((sku) =>
        dimensions.every(({ key }) => sku.attributes[key] === selected[key])
      ) ?? null
    );
  }, [goods.skus, dimensions, selected]);

  const totalStock = goods.skus.reduce((sum, sku) => sum + sku.stock, 0);
  const price = matchedSku?.price ?? goods.price;
  const stock = matchedSku ? matchedSku.stock : totalStock;
  const canBuy = Boolean(matchedSku) && stock > 0;

  const dimensionLabel = (key: string) => {
    if (key === 'color') return t('colors');
    if (key === 'size') return t('sizes');
    return key;
  };

  // 某个规格值是否还有货：考虑其他已选维度，只要存在一个库存 > 0 的匹配 SKU 就可选
  const isOptionAvailable = (key: string, value: string) =>
    goods.skus.some((sku) => {
      if (sku.attributes[key] !== value || sku.stock <= 0) return false;
      return dimensions.every(({ key: otherKey }) => {
        if (otherKey === key) return true;
        const selectedValue = selected[otherKey];
        return !selectedValue || sku.attributes[otherKey] === selectedValue;
      });
    });

  const handleBuy = () => {
    if (!matchedSku) {
      toast.error(t('selectSpec'));
      return;
    }
    if (matchedSku.stock <= 0) {
      toast.error(t('outOfStock'));
      return;
    }
    toast.info(t('buyComingSoon'));
  };

  return (
    <div className="flex flex-col gap-8">
      <LocaleLink
        href="/goods"
        className="text-muted-foreground hover:text-foreground flex w-fit items-center gap-1 text-sm"
      >
        <ArrowLeftIcon className="size-4" />
        {t('back')}
      </LocaleLink>

      <div className="grid gap-8 lg:grid-cols-2">
        <div className="bg-muted aspect-square overflow-hidden rounded-xl border">
          {goods.image ? (
            <img
              src={goods.image}
              alt={goods.name}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="text-muted-foreground flex h-full items-center justify-center">
              <PackageOpenIcon className="size-16" />
            </div>
          )}
        </div>

        <div className="flex flex-col gap-6">
          <div className="space-y-2">
            <h1 className="text-2xl font-bold">{goods.name}</h1>
            <p className="text-3xl font-bold text-primary">
              {formatCNY(price)}
            </p>
          </div>

          {dimensions.length > 0 && (
            <div className="space-y-4">
              {dimensions.map(({ key, values }) => (
                <div key={key} className="space-y-2">
                  <p className="text-sm font-medium">{dimensionLabel(key)}</p>
                  <div className="flex flex-wrap gap-2">
                    {values.map((value) => {
                      const available = isOptionAvailable(key, value);
                      return (
                        <Button
                          key={value}
                          type="button"
                          variant={
                            selected[key] === value ? 'default' : 'outline'
                          }
                          size="sm"
                          className={cn(
                            'cursor-pointer',
                            !available && 'opacity-50'
                          )}
                          disabled={!available}
                          onClick={() =>
                            setSelected((previous) => ({
                              ...previous,
                              [key]: value,
                            }))
                          }
                        >
                          {value}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="text-muted-foreground flex flex-wrap items-center gap-4 text-sm">
            <span>
              {t('stock')}: {stock}
            </span>
            {matchedSku && (
              <span>
                {t('skuCode')}: {matchedSku.sku}
              </span>
            )}
          </div>

          <Button
            size="lg"
            className={cn('w-full cursor-pointer', !canBuy && 'opacity-60')}
            onClick={handleBuy}
          >
            {t('buy')}
          </Button>
        </div>
      </div>

      <section className="space-y-3 border-t !p-8 flex justify-center flex-col items-center">
        <h2 className="text-lg font-semibold">{t('description')}</h2>
        <p className="text-muted-foreground text-sm whitespace-pre-line">
          {goods.description || t('noDescription')}
        </p>
      </section>
    </div>
  );
}
