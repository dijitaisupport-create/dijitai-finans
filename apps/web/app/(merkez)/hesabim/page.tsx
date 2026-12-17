'use client';
import { PageHeader } from '@/components/ui';
import { PasskeyManager } from '@/components/quick-login';
import { useApi, type Me } from '@/lib/hooks';

/** Paket 09.23: kişisel hesap güvenliği (geçiş anahtarları). Parola girişi değişmez. */
export default function AccountPage() {
  const me = useApi<Me>('/auth/ben');
  return (
    <>
      <PageHeader title="Hesabım" description={me.data ? `${me.data.user.name} · giriş yöntemleri` : 'Giriş yöntemleri'} />
      <PasskeyManager sharedDevice={me.data?.user.sharedDevice} />
    </>
  );
}
