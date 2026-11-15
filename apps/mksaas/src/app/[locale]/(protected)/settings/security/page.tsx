import { DeleteAccountCard } from '@/components/settings/security/delete-account-card';

/**
 * 商城账号由 IM 平台管理，没有密码登录/找回密码，因此这里只保留删除账号。
 */
export default function SecurityPage() {
  return (
    <div className="flex flex-col gap-8">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        <DeleteAccountCard />
      </div>
    </div>
  );
}
