'use client';

import { Button } from '@/components/ui/button';
import { websiteConfig } from '@/config/website';
import { useCreditBalance } from '@/hooks/use-credits';
import { CoinsIcon, Loader2Icon } from 'lucide-react';

/**
 * 积分余额按钮：点击手动刷新余额（值可能在其他页面变化过）。
 */
export function CreditsBalanceButton() {
  // If credits are not enabled, return null
  if (!websiteConfig.credits.enableCredits) {
    return null;
  }

  const {
    data: balance = 0,
    isLoading,
    isFetching,
    refetch,
  } = useCreditBalance();

  return (
    <Button
      variant="outline"
      size="sm"
      className="h-8 gap-2 px-2 text-sm font-medium cursor-pointer"
      onClick={() => refetch()}
      disabled={isFetching}
      aria-label="刷新积分"
      title="刷新积分"
    >
      <CoinsIcon className="h-4 w-4" />
      <span className="">
        {isLoading || isFetching ? (
          <Loader2Icon className="h-4 w-4 animate-spin" />
        ) : (
          balance.toLocaleString()
        )}
      </span>
    </Button>
  );
}
