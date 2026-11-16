'use client';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  useCreateGoods,
  useGoodsDetail,
  useUpdateGoods,
} from '@/hooks/use-goods';
import { yuanToCents } from '@/lib/money';
import type { GoodsStatus } from '@/types/goods';
import { PlusIcon, TrashIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

interface SkuRowState {
  id?: string;
  sku: string;
  attributes: Record<string, string>;
  price: string;
  stock: string;
  enabled: boolean;
}

interface GoodsFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  goodsId: string | null;
}

function parseList(input: string) {
  return input
    .split(/[,，]/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function buildCombinations(colors: string[], sizes: string[]) {
  const dimensions: Record<string, string[]> = {};
  if (colors.length > 0) dimensions.color = colors;
  if (sizes.length > 0) dimensions.size = sizes;

  const keys = Object.keys(dimensions);
  if (keys.length === 0) return [{}];

  return keys.reduce<Record<string, string>[]>(
    (acc, key) =>
      acc.flatMap((combo) =>
        dimensions[key].map((value) => ({ ...combo, [key]: value }))
      ),
    [{}]
  );
}

function sameAttributes(a: Record<string, string>, b: Record<string, string>) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if ((a[key] ?? '') !== (b[key] ?? '')) return false;
  }
  return true;
}

function toCents(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  try {
    return Math.max(0, yuanToCents(trimmed));
  } catch {
    return 0;
  }
}

/**
 * 商品新建/编辑弹窗
 */
export function GoodsFormDialog({
  open,
  onOpenChange,
  goodsId,
}: GoodsFormDialogProps) {
  const t = useTranslations('Dashboard.admin.goods');
  const isEditing = Boolean(goodsId);

  const { data: detail, isLoading } = useGoodsDetail(open ? goodsId : null);
  const createMutation = useCreateGoods();
  const updateMutation = useUpdateGoods();
  const isSubmitting = createMutation.isPending || updateMutation.isPending;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [image, setImage] = useState('');
  const [price, setPrice] = useState('0');
  const [status, setStatus] = useState<GoodsStatus>('draft');
  const [colorInput, setColorInput] = useState('');
  const [sizeInput, setSizeInput] = useState('');
  const [rows, setRows] = useState<SkuRowState[]>([]);

  useEffect(() => {
    if (!open) return;
    if (!goodsId) {
      setName('');
      setDescription('');
      setImage('');
      setPrice('0');
      setStatus('draft');
      setColorInput('');
      setSizeInput('');
      setRows([]);
      return;
    }
    if (detail) {
      setName(detail.name);
      setDescription(detail.description || '');
      setImage(detail.image || '');
      setPrice(String(detail.price / 100));
      setStatus(detail.status as GoodsStatus);
      setColorInput(
        [
          ...new Set(
            detail.skus
              .map((sku) => sku.attributes.color)
              .filter((value): value is string => Boolean(value))
          ),
        ].join(',')
      );
      setSizeInput(
        [
          ...new Set(
            detail.skus
              .map((sku) => sku.attributes.size)
              .filter((value): value is string => Boolean(value))
          ),
        ].join(',')
      );
      setRows(
        detail.skus.map((sku) => ({
          id: sku.id,
          sku: sku.sku,
          attributes: sku.attributes,
          price: sku.price !== null ? String(sku.price / 100) : '',
          stock: String(sku.stock),
          enabled: sku.enabled,
        }))
      );
    }
  }, [open, goodsId, detail]);

  const handleGenerate = () => {
    const combinations = buildCombinations(
      parseList(colorInput),
      parseList(sizeInput)
    );

    setRows((previous) =>
      combinations.map((attributes, index) => {
        const existing = previous.find((row) =>
          sameAttributes(row.attributes, attributes)
        );
        if (existing) return existing;
        return {
          sku: Object.values(attributes).join('-') || `SKU-${index + 1}`,
          attributes,
          price: '',
          stock: '0',
          enabled: true,
        };
      })
    );
  };

  const handleAddRow = () => {
    setRows((previous) => [
      ...previous,
      {
        sku: `SKU-${previous.length + 1}`,
        attributes: {},
        price: '',
        stock: '0',
        enabled: true,
      },
    ]);
  };

  const updateRow = (index: number, patch: Partial<SkuRowState>) => {
    setRows((previous) =>
      previous.map((row, i) => (i === index ? { ...row, ...patch } : row))
    );
  };

  const removeRow = (index: number) => {
    setRows((previous) => previous.filter((_, i) => i !== index));
  };

  const handleSubmit = () => {
    if (!name.trim()) {
      toast.error(t('form.nameRequired'));
      return;
    }
    if (rows.length === 0) {
      toast.error(t('form.skuRequired'));
      return;
    }
    if (rows.some((row) => !row.sku.trim())) {
      toast.error(t('form.skuCodeRequired'));
      return;
    }

    const payload = {
      name: name.trim(),
      description: description.trim(),
      image: image.trim(),
      price: toCents(price),
      status,
      skus: rows.map((row) => ({
        ...(row.id ? { id: row.id } : {}),
        sku: row.sku.trim(),
        attributes: row.attributes,
        price: row.price.trim() === '' ? null : toCents(row.price),
        stock: Math.max(0, Math.round(Number(row.stock) || 0)),
        enabled: row.enabled,
      })),
    };

    const callbacks = {
      onSuccess: () => {
        toast.success(
          isEditing ? t('form.updateSuccess') : t('form.createSuccess')
        );
        onOpenChange(false);
      },
      onError: (error: Error) => {
        toast.error(error.message || t('form.saveError'));
      },
    };

    if (goodsId) {
      updateMutation.mutate({ id: goodsId, ...payload }, callbacks);
    } else {
      createMutation.mutate(payload, callbacks);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? t('form.editTitle') : t('form.createTitle')}
          </DialogTitle>
          <DialogDescription>{t('form.description')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <Label htmlFor="goods-name">{t('form.name')}</Label>
            <Input
              id="goods-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('form.namePlaceholder')}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="goods-price">{t('form.price')}</Label>
              <Input
                id="goods-price"
                type="number"
                min="0"
                step="0.01"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                {t('form.priceHint')}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Label>{t('form.status')}</Label>
              <Select
                value={status}
                onValueChange={(value) => setStatus(value as GoodsStatus)}
              >
                <SelectTrigger className="w-full cursor-pointer">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">{t('status.draft')}</SelectItem>
                  <SelectItem value="active">{t('status.active')}</SelectItem>
                  <SelectItem value="archived">
                    {t('status.archived')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="goods-description">
              {t('form.descriptionLabel')}
            </Label>
            <Textarea
              id="goods-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('form.descriptionPlaceholder')}
              rows={3}
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="goods-image">{t('form.image')}</Label>
            <Input
              id="goods-image"
              value={image}
              onChange={(event) => setImage(event.target.value)}
              placeholder={t('form.imagePlaceholder')}
            />
            {image.trim() && (
              <img
                src={image}
                alt=""
                className="h-24 w-24 rounded-md border object-cover"
              />
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-lg border p-4">
            <div>
              <p className="font-medium">{t('form.specTitle')}</p>
              <p className="text-muted-foreground text-xs">
                {t('form.specHint')}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor="goods-colors">{t('form.colors')}</Label>
                <Input
                  id="goods-colors"
                  value={colorInput}
                  onChange={(event) => setColorInput(event.target.value)}
                  placeholder={t('form.colorsPlaceholder')}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="goods-sizes">{t('form.sizes')}</Label>
                <Input
                  id="goods-sizes"
                  value={sizeInput}
                  onChange={(event) => setSizeInput(event.target.value)}
                  placeholder={t('form.sizesPlaceholder')}
                />
              </div>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={handleGenerate}
              >
                {t('form.generate')}
              </Button>
              {rows.length > 0 && (
                <span className="text-muted-foreground self-center text-xs">
                  {t('form.generatedCount', { count: rows.length })}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <p className="font-medium">{t('form.skuTitle')}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddRow}
              >
                <PlusIcon />
                {t('form.addSku')}
              </Button>
            </div>

            {isEditing && isLoading ? (
              <p className="text-muted-foreground text-sm">
                {t('form.loading')}
              </p>
            ) : rows.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t('form.emptySkus')}
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">
                        {t('form.skuCode')}
                      </th>
                      <th className="px-3 py-2 text-left font-medium">
                        {t('form.spec')}
                      </th>
                      <th className="px-3 py-2 text-right font-medium">
                        {t('form.skuPrice')}
                      </th>
                      <th className="px-3 py-2 text-right font-medium">
                        {t('form.stock')}
                      </th>
                      <th className="px-3 py-2 text-center font-medium">
                        {t('form.enabled')}
                      </th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={`${row.sku}-${index}`} className="border-t">
                        <td className="px-3 py-2">
                          <Input
                            value={row.sku}
                            onChange={(event) =>
                              updateRow(index, { sku: event.target.value })
                            }
                            className="h-8 min-w-32"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <span className="text-muted-foreground">
                            {Object.values(row.attributes).join(' / ') || '-'}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.price}
                            onChange={(event) =>
                              updateRow(index, { price: event.target.value })
                            }
                            placeholder={t('form.useBasePrice')}
                            className="h-8 w-24 text-right"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <Input
                            type="number"
                            min="0"
                            step="1"
                            value={row.stock}
                            onChange={(event) =>
                              updateRow(index, { stock: event.target.value })
                            }
                            className="h-8 w-20 text-right"
                          />
                        </td>
                        <td className="px-3 py-2 text-center">
                          <Switch
                            checked={row.enabled}
                            onCheckedChange={(checked) =>
                              updateRow(index, { enabled: checked })
                            }
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="text-muted-foreground"
                            onClick={() => removeRow(index)}
                          >
                            <TrashIcon className="size-4" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            {t('form.cancel')}
          </Button>
          <Button onClick={handleSubmit} disabled={isSubmitting}>
            {isSubmitting ? t('form.saving') : t('form.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
