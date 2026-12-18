'use client';
/**
 * Paket 09.23: yetkili şube cihazının kriptografik anahtarı. Anahtar çifti tarayıcıda WebCrypto ile üretilir; gizli
 * anahtar dışa aktarılamaz (extractable: false) ve yalnız bu tarayıcının IndexedDB'sinde CryptoKey nesnesi olarak
 * saklanır. Sunucuya yalnız açık anahtar (SPKI) gider. Her kart okutmada sunucunun tek kullanımlık sınaması imzalanır;
 * böylece cihaz çerezi kopyalansa bile anahtar olmadan kart okutulamaz.
 */
const DB = 'dijitai-finans-cihaz';
const STORE = 'anahtar';
const ID = 'cihaz';
/** 09.24: kişisel telefon kaydı ortak şube cihazı anahtarından ayrı yuvada tutulur */
export type KeySlot = 'cihaz' | 'telefon';

const b64u = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function deviceKeySupported(): boolean {
  return typeof window !== 'undefined' && !!window.crypto?.subtle && typeof indexedDB !== 'undefined' && window.isSecureContext;
}

/** Yeni anahtar çifti üretir, öncekinin yerine saklar ve açık anahtarı (SPKI, base64url) döndürür */
export async function createDeviceKey(slot: KeySlot = ID): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  await withStore('readwrite', (s) => s.put({ privateKey: pair.privateKey, publicKey: pair.publicKey }, slot));
  return b64u(await crypto.subtle.exportKey('spki', pair.publicKey));
}

async function privateKey(slot: KeySlot): Promise<CryptoKey | null> {
  const v = await withStore<{ privateKey: CryptoKey } | undefined>('readonly', (s) => s.get(slot));
  return v?.privateKey ?? null;
}

export async function hasDeviceKey(slot: KeySlot = ID): Promise<boolean> {
  try {
    return !!(await privateKey(slot));
  } catch {
    return false;
  }
}

/** Sunucu sınamasını imzalar (ECDSA P-256 / SHA-256, ham r||s biçimi) */
export async function signNonce(nonce: string, slot: KeySlot = ID): Promise<string | null> {
  const key = await privateKey(slot).catch(() => null);
  if (!key) return null;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(nonce));
  return b64u(sig);
}

export async function clearDeviceKey(slot: KeySlot = ID): Promise<void> {
  await withStore('readwrite', (s) => s.delete(slot)).catch(() => undefined);
}

/** Tekrar denemeye dayanıklı istek anahtarı (okutma ve doğrulama için) */
export function requestKey(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return b64u(a.buffer);
}
