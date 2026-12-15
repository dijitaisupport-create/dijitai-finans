'use client';
import { createContext, useContext } from 'react';

export interface Meta {
  group: { id: string; name: string } | null;
  businesses: { id: string; name: string; shortName: string; currency: string; standalone?: boolean }[];
  branches: { id: string; name: string; code: string; city: string | null; businessId: string | null }[];
  activities: { id: string; code: string; name: string }[];
  accounts: { id: string; name: string; kind: string; businessId: string; branchId: string | null; currency: string; isAvailable: boolean; informal?: boolean; ibanLast4: string | null }[];
  permissions: string[];
  role: 'CENTER_ADMIN' | 'FINANCE_STAFF';
}

export const MetaContext = createContext<Meta | null>(null);
/** Tanım ekranları yeni işletme/hesap ekleyince menü verisini tazeler */
export const MetaReloadContext = createContext<() => void>(() => {});
export const useMetaReload = () => useContext(MetaReloadContext);
export function useMeta(): Meta {
  const m = useContext(MetaContext);
  if (!m) throw new Error('MetaContext yok');
  return m;
}
export const bizName = (m: Meta, id: string | null | undefined) => m.businesses.find((b) => b.id === id)?.shortName ?? '—';
export const branchName = (m: Meta, id: string | null | undefined) => (id ? (m.branches.find((b) => b.id === id)?.name ?? '—') : 'Şubesiz');
export const actName = (m: Meta, id: string | null | undefined) => (id ? (m.activities.find((a) => a.id === id)?.name ?? '—') : 'Faaliyete atanmamış');
export const accName = (m: Meta, id: string | null | undefined) => m.accounts.find((a) => a.id === id)?.name ?? '—';
