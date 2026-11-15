'use client';

import { buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from '@/components/ui/card';
import { LocaleLink } from '@/i18n/navigation';
import { cn } from '@/lib/utils';
import { Routes } from '@/routes';
import { TriangleAlertIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

export const ErrorCard = () => {
  const t = useTranslations('AuthPage.error');

  return (
    <Card className="shadow-xs border border-border">
      <CardHeader className="flex flex-col items-center">
        <CardDescription>{t('title')}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="w-full flex justify-center items-center py-4 gap-2">
          <TriangleAlertIcon className="text-destructive size-4" />
          <p className="font-medium text-destructive">{t('tryAgain')}</p>
        </div>
      </CardContent>
      <CardFooter>
        <LocaleLink
          href={Routes.Sso}
          className={cn(
            buttonVariants({ variant: 'link', size: 'sm' }),
            'font-normal w-full text-muted-foreground hover:underline underline-offset-4 hover:text-primary'
          )}
        >
          {t('backToLogin')}
        </LocaleLink>
      </CardFooter>
    </Card>
  );
};
