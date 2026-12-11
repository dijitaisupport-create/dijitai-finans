'use client';
import { useEffect } from 'react';
import { api } from '@/lib/api';
import type { Me } from '@/lib/hooks';
import { Loading } from '@/components/ui';

/** Rol bazlı yönlendirme: Patron → /ozet, merkez ekibi → /panel */
export default function Home() {
  useEffect(() => {
    api<Me>('/auth/ben')
      .then((m) => window.location.replace(m.home))
      .catch(() => window.location.replace('/giris'));
  }, []);
  return <Loading label="Yönlendiriliyor…" />;
}
