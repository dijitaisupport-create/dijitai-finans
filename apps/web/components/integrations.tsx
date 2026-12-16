'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, Field, Money, StatusBadge, useConfirm } from '@/components/ui';
import { dateTime } from '@/lib/format';

interface Integration {
  email: { host: string | null; port: number | null; secure: boolean; user: string | null; hasPassword: boolean; mailFrom: string | null; source: 'env' | 'settings' | null; ready: boolean; reason: string | null };
  push: { publicKey: string | null; hasPrivateKey: boolean; subject: string | null; source: 'env' | 'settings' | null; ready: boolean; reason: string | null };
  delivery: { enabled: boolean; transport: 'live' | 'capture' | 'off' };
  ocr: {
    serverEnabled: boolean; provider: 'none' | 'local'; unitCost: string; monthlyLimit: number | null; monthJobs: number; monthPages: number; monthCost: string;
    queue?: { queued: number; running: number; done: number; failed: number; skipped: number; lastProblem: null | { status: string; reason: string; at: string }; limits: { concurrency: number; timeoutSec: number; maxMemoryMb: number; minFreeMb: number; maxMegapixels: number }; process: { lastMs: number | null; peakMemoryMb: number | null } };
  };
  keyDerived: boolean;
  updatedAt: string | null;
}
interface Form {
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  mailFrom: string;
  vapidSubject: string;
  deliveryEnabled: boolean;
  ocrProvider: 'none' | 'local';
  ocrUnitCost: string;
  ocrMonthlyLimit: string;
}

const toForm = (d: Integration): Form => ({
  smtpHost: d.email.host ?? '',
  smtpPort: d.email.port ? String(d.email.port) : '465',
  smtpSecure: d.email.secure,
  smtpUser: d.email.user ?? '',
  smtpPassword: '',
  mailFrom: d.email.mailFrom ?? '',
  vapidSubject: d.push.subject ?? '',
  deliveryEnabled: d.delivery.enabled,
  ocrProvider: d.ocr.provider,
  ocrUnitCost: d.ocr.unitCost,
  ocrMonthlyLimit: d.ocr.monthlyLimit === null ? '' : String(d.ocr.monthlyLimit),
});

function ChannelState({ ready, reason, source, transport }: { ready: boolean; reason: string | null; source: 'env' | 'settings' | null; transport: Integration['delivery']['transport'] }) {
  const defined = source !== null;
  const note = !defined
    ? reason
    : source === 'env'
      ? 'Sunucu ortamından tanımlı; bu ekrandaki değerler kullanılmaz.'
      : transport === 'capture'
        ? 'Tanımlı. Bu ortamda dışarı gönderim yapılmaz.'
        : ready
          ? 'Tanımlı ve gönderime hazır.'
          : reason;
  return (
    <p className="dj-channel-state">
      {defined ? <StatusBadge tone={ready ? 'good' : 'warning'}>Tanımlı</StatusBadge> : <StatusBadge tone="neutral">Tanımlı değil</StatusBadge>}
      {note ? <span className="muted">{note}</span> : null}
    </p>
  );
}

/**
 * Yönetim ekranı: e-posta (SMTP), telefon bildirimi (VAPID), dışarı gönderim anahtarı ve belge okuma.
 * Gizli değerler sunucuda şifrelenir; ekrana yalnız "tanımlı" bilgisi gelir. Yalnız merkez yöneticisi görür.
 */
export function IntegrationSettingsCard() {
  const d = useApi<Integration>('/baglanti-ayarlari');
  const [edit, setEdit] = useState<Form | null>(null);
  const [msg, setMsg] = useState<{ tone: 'good' | 'info'; text: string } | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const save = useSubmit(async (f: Form) => {
    await api('/baglanti-ayarlari', {
      method: 'PUT',
      json: {
        smtpHost: f.smtpHost.trim() || null,
        smtpPort: f.smtpPort ? Number(f.smtpPort) : null,
        smtpSecure: f.smtpSecure,
        smtpUser: f.smtpUser.trim() || null,
        ...(f.smtpPassword ? { smtpPassword: f.smtpPassword } : {}),
        mailFrom: f.mailFrom.trim() || null,
        vapidSubject: f.vapidSubject.trim() || null,
        deliveryEnabled: f.deliveryEnabled,
        ocrProvider: f.ocrProvider,
        ocrUnitCost: Number(f.ocrUnitCost.replace(',', '.') || 0),
        ocrMonthlyLimit: f.ocrMonthlyLimit === '' ? null : Number(f.ocrMonthlyLimit),
      },
    });
    setEdit(null);
    setMsg({ tone: 'good', text: 'Bağlantı ayarları kaydedildi.' });
    await d.reload();
  });
  const clearPassword = useSubmit(async () => {
    await api('/baglanti-ayarlari', { method: 'PUT', json: { smtpPassword: '' } });
    setMsg({ tone: 'info', text: 'SMTP parolası silindi.' });
    await d.reload();
  });
  const gen = useSubmit(async () => {
    const ok = await confirm({
      title: 'Telefon bildirimi anahtarını üret',
      message: d.data?.push.publicKey ? 'Yeni anahtar üretilince bu müşteride telefon bildirimini açmış bütün cihazların izni sıfırlanır; kullanıcılar bildirimi yeniden açmalıdır.' : 'Telefon bildirimi için sunucuda yeni bir anahtar çifti üretilir. Gizli anahtar şifrelenerek saklanır, ekranda gösterilmez.',
      undo: 'Anahtar geri alınamaz; gerekirse yeniden üretilir.',
      confirmLabel: 'Anahtarı üret',
    });
    if (!ok) return;
    const r = await api<{ removedSubscriptions: number }>('/baglanti-ayarlari/vapid-uret', { method: 'POST' });
    setMsg({ tone: 'good', text: `Telefon bildirimi anahtarı üretildi.${r.removedSubscriptions ? ` ${r.removedSubscriptions} cihazın izni sıfırlandı.` : ''}` });
    await d.reload();
  });
  const test = useSubmit(async () => {
    const r = await api<{ transport: string }>('/baglanti-ayarlari/eposta-dene', { method: 'POST' });
    setMsg({ tone: 'good', text: r.transport === 'live' ? 'Deneme e-postası kendi adresinize gönderildi.' : 'Deneme e-postası hazırlandı. Bu ortamda dışarı gönderim yapılmaz.' });
  });

  if (d.error?.status === 403) return null;
  if (!d.data) return null;
  const f = edit ?? toForm(d.data);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setMsg(null);
    setEdit({ ...f, [k]: v });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save.run(f);
  };
  const x = d.data;
  const serverOff = x.delivery.transport === 'off' && !x.delivery.enabled ? null : x.delivery.transport === 'off' ? 'Sunucuda dışarı gönderim kapalı. Açmak için sunucu ayarı gerekir; bu ekrandaki anahtar tek başına yetmez.' : null;
  const err = save.error ?? gen.error ?? test.error ?? clearPassword.error;
  return (
    <Card id="baglantilar" title="E-posta, telefon bildirimi ve belge okuma bağlantıları" subtitle="Eksik bağlantı yalnız o kanalı kapatır; uygulamanın geri kalanı çalışmaya devam eder. Parola ve gizli anahtarlar şifreli saklanır, ekranda gösterilmez.">
      {confirmEl}
      {msg ? <Alert tone={msg.tone} title={msg.text} /> : null}
      {err ? <Alert tone="critical" title="İşlem yapılamadı">{err.message}</Alert> : null}
      {x.keyDerived ? <Alert tone="info" title="Şifreleme anahtarı sunucu oturum anahtarından türetiliyor">Sunucuya ayrı bir SECRETS_KEY tanımlanması önerilir. Tanımlandığında kayıtlı parola ve anahtarları yeniden girmeniz gerekir.</Alert> : null}
      <form onSubmit={submit} className="stack">
        <fieldset className="dj-fieldset">
          <legend>E-posta (SMTP)</legend>
          <ChannelState ready={x.email.ready} reason={x.email.reason} source={x.email.source} transport={x.delivery.transport} />
          <div className="dj-form">
            <Field label="Sunucu adı" optional hint="Ör. smtp.alanadi.tr">
              {(id) => <input id={id} value={f.smtpHost} onChange={(e) => set('smtpHost', e.target.value)} autoComplete="off" inputMode="url" />}
            </Field>
            <Field label="Bağlantı noktası" optional hint="Genellikle 465 (güvenli) veya 587">
              {(id) => <input id={id} type="number" min={1} max={65535} value={f.smtpPort} onChange={(e) => set('smtpPort', e.target.value)} />}
            </Field>
            <Field label="Kullanıcı adı" optional>
              {(id) => <input id={id} value={f.smtpUser} onChange={(e) => set('smtpUser', e.target.value)} autoComplete="off" />}
            </Field>
            <Field label="Parola" optional hint={x.email.hasPassword ? 'Tanımlı. Değiştirmek için yenisini yazın; boş bırakırsanız korunur.' : 'Şifrelenerek saklanır.'}>
              {(id) => <input id={id} type="password" value={f.smtpPassword} onChange={(e) => set('smtpPassword', e.target.value)} autoComplete="new-password" placeholder={x.email.hasPassword ? '••••••••' : ''} />}
            </Field>
            <Field label="Gönderen" optional hint="Ör. Dijitai Finans <bildirim@alanadi.tr>">
              {(id) => <input id={id} value={f.mailFrom} onChange={(e) => set('mailFrom', e.target.value)} autoComplete="off" />}
            </Field>
          </div>
          <label className="dj-check-inline"><input type="checkbox" checked={f.smtpSecure} onChange={(e) => set('smtpSecure', e.target.checked)} /> Güvenli bağlantı (TLS) kullan</label>
          <div className="dj-form-actions">
            <Button type="button" onClick={() => void test.run()} busy={test.busy} disabled={!x.email.source || !!edit}>Deneme e-postası gönder</Button>
            {x.email.hasPassword ? <Button type="button" variant="ghost" onClick={() => void clearPassword.run()} busy={clearPassword.busy}>Parolayı sil</Button> : null}
          </div>
          {edit ? <p className="muted dj-small">Denemeden önce değişiklikleri kaydedin.</p> : null}
        </fieldset>

        <fieldset className="dj-fieldset">
          <legend>Telefon bildirimi (Web Push)</legend>
          <ChannelState ready={x.push.ready} reason={x.push.reason} source={x.push.source} transport={x.delivery.transport} />
          <p className="muted dj-small">{x.push.publicKey ? 'Anahtar çifti tanımlı. Kullanıcılar bildirimi kendi cihazlarında izin vererek açar.' : 'Anahtar henüz yok. Tek tıkla sunucuda üretilir; dışarıya bilgi gönderilmez.'}</p>
          <div className="dj-form">
            <Field label="İletişim adresi" optional hint="Bildirim hizmetlerinin size ulaşacağı adres: mailto:destek@alanadi.tr">
              {(id) => <input id={id} value={f.vapidSubject} onChange={(e) => set('vapidSubject', e.target.value)} autoComplete="off" />}
            </Field>
          </div>
          <div className="dj-form-actions">
            <Button type="button" onClick={() => void gen.run()} busy={gen.busy} disabled={x.push.source === 'env'}>{x.push.publicKey ? 'Anahtarı yeniden üret' : 'Anahtar üret'}</Button>
          </div>
        </fieldset>

        <fieldset className="dj-fieldset">
          <legend>Dışarı gönderim</legend>
          <label className="dj-check-inline"><input type="checkbox" checked={f.deliveryEnabled} onChange={(e) => set('deliveryEnabled', e.target.checked)} /> E-posta ve telefon bildirimlerini gönder</label>
          <p className="muted dj-small">Kapalıyken bildirimler yalnız uygulama içinde görünür. Dış mesajlarda tutar ve isim yer almaz.{x.delivery.transport === 'capture' ? ' Bu ortam geliştirme ortamıdır: hiçbir mesaj dışarı gönderilmez.' : ''}</p>
          {serverOff ? <Alert tone="info" title={serverOff} /> : null}
        </fieldset>

        <fieldset className="dj-fieldset">
          <legend>Belge okuma (fiş, fatura, Z raporu)</legend>
          <div className="dj-form">
            <Field label="Okuma yöntemi" hint="Kapalıyken belge türü dosya adından ve sizin seçiminizden belirlenir. Sunucuda okumada belge dışarı gönderilmez.">
              {(id) => (
                <select id={id} value={f.ocrProvider} onChange={(e) => set('ocrProvider', e.target.value as Form['ocrProvider'])}>
                  <option value="none">Kapalı</option>
                  <option value="local" disabled={!x.ocr.serverEnabled}>Sunucuda oku{x.ocr.serverEnabled ? '' : ' (sunucuda kapalı)'}</option>
                </select>
              )}
            </Field>
            <Field label="Sayfa başına maliyet" optional hint="Kullanım raporunda gösterilir. Sunucuda okumada sunucu kaynağı için iç maliyet girebilirsiniz.">
              {(id) => <div className="dj-input-unit"><input id={id} inputMode="decimal" value={f.ocrUnitCost} onChange={(e) => set('ocrUnitCost', e.target.value)} /><span aria-hidden>₺</span></div>}
            </Field>
            <Field label="Aylık en çok sayfa" optional hint="Boşsa sınır yok. Sınır dolunca belge okunmadan kaydedilir.">
              {(id) => <input id={id} type="number" min={0} value={f.ocrMonthlyLimit} onChange={(e) => set('ocrMonthlyLimit', e.target.value)} />}
            </Field>
          </div>
          {!x.ocr.serverEnabled ? <p className="dj-small"><StatusBadge tone="warning">Sunucuda kapalı</StatusBadge> Belge okuma özellik bayrağıyla kapalı. Sunucu belleği ölçüldükten sonra sistem yöneticisi açar.</p> : <p className="dj-small">Okunan tür ve tutarlar yalnız öneridir; Şube belgeleri ekranında kontrol edilip onaylanmadan uygulanmaz.</p>}
          <p className="muted dj-small">Bu ay: {x.ocr.monthJobs} belge, {x.ocr.monthPages} sayfa, maliyet <Money value={x.ocr.monthCost} />.</p>
          {x.ocr.queue ? (
            <p className="muted dj-small">
              Okuma kuyruğu (son 30 gün): {x.ocr.queue.queued} bekleyen, {x.ocr.queue.running} okunan, {x.ocr.queue.done} tamamlanan, {x.ocr.queue.failed} okunamayan.
              {' '}Sınırlar: aynı anda {x.ocr.queue.limits.concurrency} belge, belge başına en çok {x.ocr.queue.limits.timeoutSec} sn ve {x.ocr.queue.limits.maxMemoryMb} MB; sunucuda {x.ocr.queue.limits.minFreeMb} MB boş bellek yoksa okuma ertelenir.
              {x.ocr.queue.lastProblem ? <> Son sorun: {x.ocr.queue.lastProblem.reason}</> : null}
            </p>
          ) : null}
        </fieldset>
        <div className="dj-form-actions">
          <Button variant="primary" type="submit" busy={save.busy} disabled={!edit}>Bağlantı ayarlarını kaydet</Button>
          {edit ? <Button type="button" onClick={() => setEdit(null)}>Değişiklikleri geri al</Button> : null}
        </div>
        {x.updatedAt ? <p className="muted dj-small">Son değişiklik: {dateTime(x.updatedAt)}</p> : null}
      </form>
    </Card>
  );
}

