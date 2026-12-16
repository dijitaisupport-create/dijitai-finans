import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { AppConfig } from '../config';

/**
 * Bağlantı ayarlarındaki gizli değerler için AES-256-GCM. Biçim: v1:<iv>:<etiket>:<veri> (base64).
 * Anahtar SECRETS_KEY'den; yoksa JWT_SECRET'tan HKDF ile türetilir (ekranda uyarı gösterilir).
 * Müşteri kimliği ek doğrulama verisi (AAD) olarak bağlanır: bir müşterinin şifreli değeri başka müşteride açılamaz.
 */
export class SecretBox {
  private readonly key: Buffer;
  readonly derived: boolean;

  constructor(config: Pick<AppConfig, 'SECRETS_KEY' | 'JWT_SECRET'>) {
    if (config.SECRETS_KEY) {
      this.key = Buffer.from(config.SECRETS_KEY, 'base64');
      if (this.key.length !== 32) throw new Error('SECRETS_KEY 32 bayt olmalı');
      this.derived = false;
    } else {
      this.key = Buffer.from(hkdfSync('sha256', config.JWT_SECRET, 'dijitai-finans', 'integration-secrets-v1', 32));
      this.derived = true;
    }
  }

  seal(tenantId: string, plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(tenantId));
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
  }

  open(tenantId: string, sealed: string): string {
    const [v, iv, tag, data] = sealed.split(':');
    if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Şifreli değer biçimi tanınmadı');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
    d.setAAD(Buffer.from(tenantId));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  }
}
