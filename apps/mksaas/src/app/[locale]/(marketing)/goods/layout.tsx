import { constructMetadata } from '@/lib/metadata';
import type { Metadata } from 'next';
import type { Locale } from 'next-intl';
import { getTranslations } from 'next-intl/server';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: Locale }>;
}): Promise<Metadata | undefined> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  const gt = await getTranslations({ locale, namespace: 'GoodsPage' });
  return constructMetadata({
    title: gt('title') + ' | ' + t('title'),
    description: gt('description'),
    locale,
    pathname: '/goods',
  });
}

export default async function GoodsPageLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const t = await getTranslations('GoodsPage');
  return (
    <div className="mb-16">
      <div className="mt-8 w-full flex flex-col items-center justify-center gap-8">
        <div className="space-y-4">
          <h1 className="text-center text-3xl font-bold tracking-tight">
            {t('title')}
          </h1>
          <h2 className="text-center text-lg text-muted-foreground">
            {t('subtitle')}
          </h2>
        </div>
      </div>

      {children}
    </div>
  );
}
