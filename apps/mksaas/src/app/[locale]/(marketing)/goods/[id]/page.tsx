import { GoodsDetailView } from '@/components/goods/goods-detail-view';
import Container from '@/components/layout/container';
import { getActiveGoodsDetail } from '@/lib/goods-query';
import { constructMetadata } from '@/lib/metadata';
import type { Metadata } from 'next';
import type { Locale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';

interface GoodsDetailPageProps {
  params: Promise<{ locale: Locale; id: string }>;
}

export async function generateMetadata({
  params,
}: GoodsDetailPageProps): Promise<Metadata | undefined> {
  const { locale, id } = await params;
  const detail = await getActiveGoodsDetail(id);
  if (!detail) return undefined;

  const t = await getTranslations({ locale, namespace: 'Metadata' });
  const gt = await getTranslations({ locale, namespace: 'GoodsPage' });

  return constructMetadata({
    title: `${detail.name} | ${t('title')}`,
    description: detail.description || gt('description'),
    locale,
    pathname: `/goods/${id}`,
  });
}

export default async function GoodsDetailPage({
  params,
}: GoodsDetailPageProps) {
  const { id } = await params;
  const detail = await getActiveGoodsDetail(id);
  if (!detail) {
    notFound();
  }

  return (
    <Container className="mt-8 max-w-6xl px-4">
      <GoodsDetailView goods={detail} />
    </Container>
  );
}
