'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, ErrorState, Field, Loading, PageHeader, ProcedureNote, StatusBadge } from '@/components/ui';
import { dateTime } from '@/lib/format';
import { IntegrationSettingsCard } from '@/components/integrations';

interface Settings {
  unitPricePct: number;
  totalPct: number;
  estimatePct: number;
  minEffect: number;
  digestHour: number;
  reminderDays: number[];
  escalateDays: number;
  emailEnabled: boolean;
  pushEnabled: boolean;
  posTolerance: number;
  posUnknownMaxPct: number;
}
interface Data extends Settings {
  updatedAt: string | null;
  defaults: Settings;
  canEdit: boolean;
}
const DAY_OPTIONS = [14, 7, 3, 1, 0];
const dayLabel = (d: number) => (d === 0 ? 'Vade günü' : `${d} gün önce`);

export default function ControlSettingsPage() {
  const d = useApi<Data>('/kontrol-ayarlari');
  const [edit, setF] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  const f: Settings | null = edit ?? (d.data ? { unitPricePct: d.data.unitPricePct, totalPct: d.data.totalPct, estimatePct: d.data.estimatePct, minEffect: d.data.minEffect, digestHour: d.data.digestHour, reminderDays: d.data.reminderDays, escalateDays: d.data.escalateDays, emailEnabled: d.data.emailEnabled, pushEnabled: d.data.pushEnabled, posTolerance: d.data.posTolerance, posUnknownMaxPct: d.data.posUnknownMaxPct } : null);
  const save = useSubmit(async (s: Settings) => {
    await api('/kontrol-ayarlari', { method: 'PUT', json: s });
    setSaved(true);
    setF(null);
    await d.reload();
  });
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!d.data || !f) return <Loading />;
  const ro = !d.data.canEdit;
  const num = (k: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setSaved(false);
    setF({ ...f, [k]: e.target.value === '' ? ('' as unknown as number) : Number(e.target.value.replace(',', '.')) });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save.run(f);
  };
  const toggleDay = (day: number) => {
    setSaved(false);
    setF({ ...f, reminderDays: f.reminderDays.includes(day) ? f.reminderDays.filter((x) => x !== day) : [...f.reminderDays, day].sort((a, b) => b - a) });
  };
  const def = d.data.defaults;
  return (
    <>
      <PageHeader title="Kontrol ve bildirim ayarları" description="Fatura fiyat uyarılarının eşikleri ve vade hatırlatmalarının zamanı. Değişiklik bütün firmalar için geçerlidir." />
      <ProcedureNote>
        <ul>
          <li>Yeni gelen fatura, aynı tedarikçinin son üç faturasının ortanca (medyan) fiyatıyla karşılaştırılır. Gram/kilogram gibi birimler dönüştürülür, iskonto birim fiyata yansıtılır.</li>
          <li>Yalnız miktar arttığı için büyüyen fatura fiyat uyarısı vermez; ekranda “miktardan” diye ayrıca belirtilir.</li>
          <li>Fiyat farkının bu faturadaki etkisi “en küçük tutar”ın altındaysa uyarı üretilmez. Geçmiş fatura yoksa uyarı yerine “karşılaştırılacak fatura yok” yazılır.</li>
          <li>Ayarları yalnız merkez yöneticisi değiştirir. Her değişiklik eski ve yeni değerleriyle kayda geçer.</li>
        </ul>
      </ProcedureNote>
      {ro ? <Alert tone="info" title="Bu ayarları yalnız merkez yöneticisi değiştirebilir">Değerleri görebilirsiniz.</Alert> : null}
      {saved ? <Alert tone="good" title="Ayarlar kaydedildi">Yeni eşikler uyarı listelerine hemen yansır.</Alert> : null}
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <form onSubmit={submit} className="stack">
        <Card title="Fatura fiyat uyarıları" subtitle="Gelen e-Fatura aynı tedarikçinin son üç faturasının medyanıyla karşılaştırılır.">
          <div className="dj-form">
            <Field label="Kalem birim fiyatı değişimi" hint={`Varsayılan %${def.unitPricePct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={500} step="0.5" value={f.unitPricePct} onChange={num('unitPricePct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
            <Field label="Fatura toplamı değişimi" hint={`Varsayılan %${def.totalPct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={500} step="0.5" value={f.totalPct} onChange={num('totalPct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
            <Field label="Masraf kartında tahminden sapma" hint={`Varsayılan %${def.estimatePct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={500} step="0.5" value={f.estimatePct} onChange={num('estimatePct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
            <Field label="Uyarı için en küçük fiyat farkı etkisi" hint={`Varsayılan ${def.minEffect} ₺`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={0} step="1" value={f.minEffect} onChange={num('minEffect')} disabled={ro} required /><span aria-hidden>₺</span></div>}
            </Field>
          </div>
        </Card>
        <Card title="POS geçişi kontrolü" subtitle="Banka ekstresindeki POS girişleri bekleyen kart satışlarıyla eşleştirilir. Komisyon oranı her POS hesabında Banka ve kasa ekranından girilir.">
          <div className="dj-form">
            <Field label="Kabul edilen komisyon farkı" hint={`Beklenen net ile banka girişi arasındaki bu kadarlık fark uyarı üretmez. Varsayılan ${def.posTolerance} ₺`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={0} step="0.01" value={f.posTolerance} onChange={num('posTolerance')} disabled={ro} required /><span aria-hidden>₺</span></div>}
            </Field>
            <Field label="Oran bilinmezken en yüksek komisyon" hint={`Oranı girilmemiş POS için bundan yüksek kesinti POS geçişi olarak önerilmez. Varsayılan %${def.posUnknownMaxPct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={0.1} max={20} step="0.1" value={f.posUnknownMaxPct} onChange={num('posUnknownMaxPct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
          </div>
        </Card>
        <Card title="Vade hatırlatmaları ve yönetici özeti" subtitle="Ödenecek borç ve masraf kartları için hatırlatma zamanı.">
            <Field label="Ödeme hatırlatması" hint="Kısmi ödenmiş borçta hatırlatma kalan tutar üzerinden yapılır; borç kapanınca hatırlatma biter.">
              {(id) => (
                <fieldset id={id} className="dj-checks" aria-label="Ödeme hatırlatması günleri" disabled={ro}>
                  {DAY_OPTIONS.map((day) => (
                    <label key={day}><input type="checkbox" checked={f.reminderDays.includes(day)} onChange={() => toggleDay(day)} /> {dayLabel(day)}</label>
                  ))}
                </fieldset>
              )}
            </Field>
          <div className="dj-form">
            <Field label="Gecikmede yöneticiye bildir" hint="Vadeden bu kadar gün sonra ödenmemişse">
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={30} value={f.escalateDays} onChange={num('escalateDays')} disabled={ro} required /><span aria-hidden>gün</span></div>}
            </Field>
            <Field label="Yönetici özeti saati" hint="Türkiye saati">
              {(id) => (
                <select id={id} value={f.digestHour} onChange={(e) => { setSaved(false); setF({ ...f, digestHour: Number(e.target.value) }); }} disabled={ro}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}.00</option>)}
                </select>
              )}
            </Field>
          </div>
            <Field label="Bildirim kanalları" hint="E-posta ve telefon bildirimi için aşağıdaki Bağlantılar bölümünde gönderim hizmeti tanımlanmalı. Tanımlı değilse bildirim yalnız uygulama içinde görünür.">
              {(id) => (
                <fieldset id={id} className="dj-checks" aria-label="Bildirim kanalları" disabled={ro}>
                  <label><input type="checkbox" checked disabled /> Uygulama içi (her zaman açık)</label>
                  <label><input type="checkbox" checked={f.pushEnabled} onChange={(e) => { setSaved(false); setF({ ...f, pushEnabled: e.target.checked }); }} /> Telefon bildirimi (kullanıcı izin verirse)</label>
                  <label><input type="checkbox" checked={f.emailEnabled} onChange={(e) => { setSaved(false); setF({ ...f, emailEnabled: e.target.checked }); }} /> E-posta</label>
                </fieldset>
              )}
            </Field>
        </Card>
        {ro ? null : <div className="dj-form-actions" style={{ marginTop: 16 }}><Button variant="primary" type="submit" busy={save.busy}>Ayarları kaydet</Button></div>}
      </form>
      <div className="stack" style={{ marginTop: 'var(--dj-space-4)' }}>
        <DeviceNotifications />
        {d.data.canEdit ? <IntegrationSettingsCard /> : null}
        {d.data.canEdit ? <DeliveryLog /> : null}
      </div>
    </>
  );
}

interface Channels { email: boolean; push: boolean; transport: 'capture' | 'live' | 'off'; vapidPublicKey: string | null; pushSubscribed: boolean }
const b64ToBytes = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Bu cihaz için telefon bildirimi izni. Servis çalışanı yalnız bildirimi gösterir, veri önbelleğe almaz. */
function DeviceNotifications() {
  const ch = useApi<Channels>('/bildirimler/kanallar');
  const [msg, setMsg] = useState<string | null>(null);
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const enable = useSubmit(async () => {
    setMsg(null);
    if (!ch.data?.vapidPublicKey) throw new Error('Telefon bildirimi sunucuda tanımlı değil');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      setMsg('Bildirim izni verilmedi. Tarayıcı ayarlarından izin verebilirsiniz.');
      return;
    }
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(ch.data.vapidPublicKey) }));
    await api('/bildirimler/telefon-abonelik', { method: 'POST', json: sub.toJSON() });
    setMsg('Bu cihazda bildirimler açıldı.');
    await ch.reload();
  });
  const disable = useSubmit(async () => {
    const reg = await navigator.serviceWorker?.getRegistration('/');
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
    await api('/bildirimler/telefon-abonelik', { method: 'DELETE' });
    setMsg('Bu hesap için telefon bildirimleri kapatıldı.');
    await ch.reload();
  });
  const test = useSubmit(async () => {
    const r = await api<{ sent: number; retry: number; failed: number }>('/bildirimler/deneme', { method: 'POST' });
    setMsg(`Deneme bildirimi oluşturuldu. Uygulama içinde görünür${r.sent ? `; ${r.sent} dış kanala gönderildi` : ''}.`);
  });
  if (!ch.data) return null;
  const pushReady = ch.data.push && !!ch.data.vapidPublicKey;
  return (
    <Card title="Bu cihazda bildirimler" subtitle="Telefon bildirimi yalnız siz izin verirseniz gelir. Bildirimde tutar ve isim yer almaz; ayrıntıyı uygulamada görürsünüz.">
      {msg ? <Alert tone="info" title={msg} /> : null}
      {enable.error ? <Alert tone="critical" title="Bildirim açılamadı">{enable.error.message}</Alert> : null}
      <div className="dj-form-actions" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {ch.data.pushSubscribed ? (
          <Button onClick={() => void disable.run()} busy={disable.busy}>Telefon bildirimini kapat</Button>
        ) : (
          <Button variant="primary" onClick={() => void enable.run()} busy={enable.busy} disabled={!supported || !pushReady}>Bu cihazda bildirimleri aç</Button>
        )}
        <Button onClick={() => void test.run()} busy={test.busy}>Deneme bildirimi gönder</Button>
      </div>
      {!supported ? <p className="muted" style={{ fontSize: 13 }}>Bu tarayıcı telefon bildirimini desteklemiyor. iPhone&apos;da önce uygulamayı ana ekrana ekleyin.</p> : !pushReady ? <p className="muted" style={{ fontSize: 13 }}>Telefon bildirimi sunucuda henüz tanımlı değil; bildirimler uygulama içinde görünür.</p> : null}
    </Card>
  );
}

interface Delivery { id: string; channel: 'EMAIL' | 'PUSH'; status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED'; attempts: number; lastError: string | null; sentAt: string | null; nextAttemptAt: string; createdAt: string; kind: string; title: string; user: string }
interface Log { channels: { transport: string; email: boolean; push: boolean }; runs: { job: string; runDate: string; finishedAt: string | null; created: number; error: string | null }[]; items: Delivery[] }
const STATUS = { PENDING: { tone: 'info', label: 'Kuyrukta' }, SENT: { tone: 'good', label: 'Gönderildi' }, FAILED: { tone: 'critical', label: 'Başarısız' }, SKIPPED: { tone: 'neutral', label: 'Gönderilmedi' } } as const;
const CH = { EMAIL: 'E-posta', PUSH: 'Telefon' } as const;

/** Yönetici: kontrolü şimdi çalıştırma, teslim kayıtları ve başarısız teslimi yeniden deneme */
function DeliveryLog() {
  const log = useApi<Log>('/bildirimler/teslimler');
  const [res, setRes] = useState<string | null>(null);
  const run = useSubmit(async (digest: boolean) => {
    const r = await api<{ created: number; resolved: number; digest: boolean }>('/bildirimler/calistir', { method: 'POST', json: { digest } });
    setRes(`${r.created} yeni bildirim oluştu, ${r.resolved} bildirim ödeme kapandığı için sonlandı${r.digest ? '; yönetici özeti hazırlandı' : ''}.`);
    await log.reload();
  });
  const retry = useSubmit(async (id: string) => {
    await api(`/bildirimler/teslimler/${id}/yeniden`, { method: 'POST' });
    await log.reload();
  });
  return (
    <Card title="Bildirim kontrolü ve teslim kayıtları" subtitle="Kontrol her gün kendiliğinden çalışır. Aynı bildirim ikinci kez oluşmaz.">
      {res ? <Alert tone="good" title={res} /> : null}
      {run.error ? <Alert tone="critical" title="Çalıştırılamadı">{run.error.message}</Alert> : null}
      {retry.error ? <Alert tone="critical" title="Yeniden denenemedi">{retry.error.message}</Alert> : null}
      <div className="dj-form-actions" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <Button variant="primary" onClick={() => void run.run(false)} busy={run.busy}>Kontrolü şimdi çalıştır</Button>
        <Button onClick={() => void run.run(true)} disabled={run.busy}>Yönetici özetini şimdi hazırla</Button>
      </div>
      {log.error ? <ErrorState error={log.error} onRetry={log.reload} /> : !log.data ? <Loading /> : (
        <>
          <p className="muted" style={{ fontSize: 13 }}>
            Son kontrol: {log.data.runs.find((r) => r.job === 'DAILY')?.finishedAt ? dateTime(log.data.runs.find((r) => r.job === 'DAILY')!.finishedAt!) : 'henüz çalışmadı'}.
            {log.data.channels.transport === 'capture' ? ' Geliştirme ortamı: dış kanallara hiçbir şey gönderilmez.' : null}
          </p>
          {!log.data.items.length ? <p className="muted" style={{ fontSize: 13 }}>E-posta veya telefon teslimi yok. Kanallar kapalıysa bildirimler yalnız uygulama içinde görünür.</p> : (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <caption className="sr-only">Teslim kayıtları</caption>
                <thead><tr><th>Bildirim</th><th>Kanal</th><th>Durum</th><th className="num">Deneme</th><th>Zaman</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                <tbody>
                  {log.data.items.map((r) => (
                    <tr key={r.id}>
                      <td>{r.title}<div className="muted" style={{ fontSize: 12 }}>{r.user}</div></td>
                      <td>{CH[r.channel]}</td>
                      <td><StatusBadge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</StatusBadge>{r.lastError ? <div className="muted" style={{ fontSize: 12 }}>{r.lastError}</div> : null}</td>
                      <td className="num">{r.attempts}</td>
                      <td>{dateTime(r.sentAt ?? r.createdAt)}</td>
                      <td>{r.status === 'FAILED' ? <Button size="sm" onClick={() => void retry.run(r.id)} disabled={retry.busy}>Yeniden dene</Button> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
