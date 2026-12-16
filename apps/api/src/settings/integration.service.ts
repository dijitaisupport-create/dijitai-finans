import { Inject, Injectable } from '@nestjs/common';
import { PrismaService, Tx } from '../common/prisma.service';
import { SecretBox } from '../common/secrets';
import { AppConfig, CONFIG } from '../config';

export interface ChannelConfig {
  /** live: dışarı gönderim açık; capture: yalnız bellekte (geliştirme/test); off: üretimde kapalı */
  transport: 'live' | 'capture' | 'off';
  email: boolean;
  push: boolean;
  vapidPublicKey: string | null;
  /** Neden kapalı (ekranda sade Türkçe) */
  reasons: { email: string | null; push: string | null };
  smtp: { host: string; port: number; secure: boolean; user: string | null; pass: string | null; url: string | null; from: string } | null;
  vapid: { publicKey: string; privateKey: string; subject: string } | null;
  source: { email: 'env' | 'settings' | null; push: 'env' | 'settings' | null };
}

/**
 * E-posta (SMTP), telefon bildirimi (VAPID) ve belge okuma bağlantıları. Önce sunucu ortamı (env), yoksa yönetim
 * ekranında şifreli kaydedilen değerler kullanılır. Eksik bağlantı yalnız ilgili kanalı kapatır; uygulama çalışmaya devam eder.
 */
@Injectable()
export class IntegrationService {
  readonly box: SecretBox;

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    this.box = new SecretBox(config);
  }

  async row(tx: Tx) {
    return tx.integrationSetting.findFirst();
  }

  /** Gizli değer çözülemezse (anahtar değişti) kanal kapalı sayılır, hata dışarı taşmaz */
  private openSafe(tenantId: string, v: string | null | undefined): string | null {
    if (!v) return null;
    try {
      return this.box.open(tenantId, v);
    } catch {
      return null;
    }
  }

  async channels(tenantId: string, tx?: Tx): Promise<ChannelConfig> {
    const r = tx ? await this.row(tx) : await this.db.tx({ tenantId }, (t) => this.row(t));
    const c = this.config;
    const prod = c.NODE_ENV === 'production';
    const envLive = prod && c.NOTIFY_TRANSPORT === 'live';
    const capture = !prod && c.NOTIFY_TRANSPORT === 'capture';

    let smtp: ChannelConfig['smtp'] = null;
    let emailSrc: ChannelConfig['source']['email'] = null;
    let emailReason: string | null = null;
    if (c.SMTP_URL && c.MAIL_FROM) {
      smtp = { host: '', port: 0, secure: true, user: null, pass: null, url: c.SMTP_URL, from: c.MAIL_FROM };
      emailSrc = 'env';
    } else if (r?.smtpHost && r.smtpPort && r.mailFrom) {
      const pass = this.openSafe(tenantId, r.smtpPasswordEnc);
      if (r.smtpPasswordEnc && !pass) emailReason = 'SMTP parolası çözülemedi; yeniden girin';
      else {
        smtp = { host: r.smtpHost, port: r.smtpPort, secure: r.smtpSecure, user: r.smtpUser, pass, url: null, from: r.mailFrom };
        emailSrc = 'settings';
      }
    } else emailReason = 'E-posta sunucusu (SMTP) tanımlı değil';

    let vapid: ChannelConfig['vapid'] = null;
    let pushSrc: ChannelConfig['source']['push'] = null;
    let pushReason: string | null = null;
    if (c.VAPID_PUBLIC_KEY && c.VAPID_PRIVATE_KEY) {
      vapid = { publicKey: c.VAPID_PUBLIC_KEY, privateKey: c.VAPID_PRIVATE_KEY, subject: c.VAPID_SUBJECT ?? 'mailto:destek@dijitai.tr' };
      pushSrc = 'env';
    } else if (r?.vapidPublicKey && r.vapidPrivateKeyEnc) {
      const priv = this.openSafe(tenantId, r.vapidPrivateKeyEnc);
      if (!priv) pushReason = 'Telefon bildirimi anahtarı çözülemedi; yeniden üretin';
      else {
        vapid = { publicKey: r.vapidPublicKey, privateKey: priv, subject: r.vapidSubject || 'mailto:destek@dijitai.tr' };
        pushSrc = 'settings';
      }
    } else pushReason = 'Telefon bildirimi anahtarı (VAPID) tanımlı değil';

    const delivery = !!r?.deliveryEnabled;
    const live = envLive && delivery;
    const transport: ChannelConfig['transport'] = live ? 'live' : capture ? 'capture' : 'off';
    const offReason = !prod ? null : !envLive ? 'Sunucuda dışarı gönderim kapalı (NOTIFY_TRANSPORT)' : !delivery ? 'Dışarı gönderim bu ekrandan kapalı' : null;
    return {
      transport,
      email: capture || (live && !!smtp),
      push: capture || (live && !!vapid),
      vapidPublicKey: vapid?.publicKey ?? null,
      reasons: { email: emailReason ?? (capture ? null : offReason), push: pushReason ?? (capture ? null : offReason) },
      smtp,
      vapid,
      source: { email: emailSrc, push: pushSrc },
    };
  }
}
