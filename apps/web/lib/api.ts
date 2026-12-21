'use client';

/** Ortak şube cihazında sunucu ekranı kilitlediğinde (423) yayımlanan olay */
export const LOCKED_EVENT = 'dj:ekran-kilitlendi';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: { field?: string; message: string }[] | unknown,
  ) {
    super(message);
  }
}

/**
 * Mükerrer gönderim koruması (Dijitai ortak kalıbı): aynı yöntem + adres + içerik sürerken ikinci kez gönderilmez.
 * Bir yazma isteği sürerken <html data-saving> işaretlenir; CSS gönder düğmelerini soluklaştırıp tıklanamaz yapar.
 * Sunucu ayrıca idempotencyKey ile tekrar denemeye dayanıklıdır; bu katman yalnız arayüzdeki çift tıklamayı keser.
 */
const inflight = new Set<string>();
function markSaving() {
  if (typeof document !== 'undefined') {
    if (inflight.size) document.documentElement.dataset.saving = 'true';
    else delete document.documentElement.dataset.saving;
  }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method === 'GET') return request<T>(path, init);
  const key = `${method} ${path} ${init?.json !== undefined ? JSON.stringify(init.json) : typeof init?.body === 'string' ? init.body : ''}`;
  if (inflight.has(key)) throw new ApiError(0, 'DUPLICATE_SUBMIT', 'Aynı işlem zaten gönderiliyor. Sonucu bekleyin.');
  inflight.add(key);
  markSaving();
  try {
    return await request<T>(path, init);
  } finally {
    inflight.delete(key);
    markSaving();
  }
}

async function request<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body = init?.body;
  if (init?.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`/api${path}`, { ...init, body, headers: { ...headers, ...(init?.headers as Record<string, string>) }, credentials: 'same-origin', cache: 'no-store' });
  // /auth/ben oturum kontrolüdür: düşmüş oturumda (ör. uzun süre açılmayan ana ekran uygulaması) giriş ekranına gider.
  // Diğer /auth/ uçları (giriş, parola, geçiş anahtarı) hatayı kendi formunda gösterir.
  const sessionCheck = path === '/auth/ben';
  if (res.status === 401 && typeof window !== 'undefined' && (sessionCheck || !path.startsWith('/auth/')) && !path.startsWith('/terminal/')) {
    const data = await res.json().catch(() => ({}));
    const reason = data.code ? `?neden=${encodeURIComponent(data.code)}` : '';
    // Oturum düşünce tüm istemci durumu bilerek sıfırlanır (eski kapsamdaki veri bellekte kalmasın)
    // Şube personeli şube giriş ekranına döner (cihazdaki şube bağlantısıyla)
    const sube = path.startsWith('/sube/') || window.location.pathname.startsWith('/sube');
    window.location.href = sube ? `/sube/giris` : `/giris${sessionCheck ? '' : reason}`;
    throw new ApiError(401, data.code ?? 'UNAUTHORIZED', data.message ?? 'Oturum gerekli');
  }
  if (res.status === 423 && typeof window !== 'undefined') window.dispatchEvent(new Event(LOCKED_EVENT));
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const d = (typeof data === 'object' ? data : {}) as { code?: string; message?: string | string[]; details?: unknown };
    throw new ApiError(res.status, d.code ?? 'ERROR', Array.isArray(d.message) ? d.message.join(', ') : (d.message ?? 'İşlem tamamlanamadı'), d.details);
  }
  return data as T;
}

export function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
