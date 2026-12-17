'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';

/** GET isteği: yükleme, hata ve yeniden deneme durumlarıyla. Eski yanıt yeni filtrenin üstüne yazılmaz. */
export function useApi<T>(path: string | null) {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ key: string | null; data: T | null; error: ApiError | null }>({ key: null, data: null, error: null });
  const key = path === null ? null : `${path}#${nonce}`;
  useEffect(() => {
    if (!path || !key) return;
    let alive = true;
    api<T>(path).then(
      (d) => alive && setState({ key, data: d, error: null }),
      (e) => alive && setState((s) => ({ key, data: s.data, error: e instanceof ApiError ? e : new ApiError(0, 'NETWORK', 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.') })),
    );
    return () => {
      alive = false;
    };
  }, [path, key]);
  const reload = useCallback(async () => {
    setNonce((n) => n + 1);
  }, []);
  const loading = key !== null && state.key !== key;
  return { data: state.data, error: loading ? null : state.error, loading, reload };
}

/** Form gönderimi: mükerrer gönderimi engeller */
export function useSubmit<A extends unknown[], R>(fn: (...a: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useCallback(
    async (...a: A): Promise<R | undefined> => {
      if (busy) return undefined;
      setBusy(true);
      setError(null);
      try {
        return await fn(...a);
      } catch (e) {
        setError(e instanceof ApiError ? e : new ApiError(0, 'NETWORK', 'Sunucuya ulaşılamadı. Tekrar deneyin.'));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [busy, fn],
  );
  return { run, busy, error, setError };
}

export interface Me {
  user: { id: string; name: string; role: 'CENTER_ADMIN' | 'FINANCE_STAFF' | 'OWNER' | 'BRANCH_STAFF'; permissions: string[]; branchId?: string | null; via?: 'PASSWORD' | 'CARD' | 'PASSKEY'; sharedDevice?: boolean; locked?: boolean; stepUpAvailable?: boolean };
  home: string;
  terminal?: { lockMinutes: number; closeMinutes: number; canResume: boolean } | null;
}
