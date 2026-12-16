'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, ErrorState, Loading, Segmented, StatusBadge } from '@/components/ui';
import { dateTime } from '@/lib/format';

interface Channels { email: boolean; push: boolean; transport: 'capture' | 'live' | 'off'; vapidPublicKey: string | null; pushSubscribed: boolean }
const b64ToBytes = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Bu cihaz için telefon bildirimi izni. Servis çalışanı yalnız bildirimi gösterir, veri önbelleğe almaz. */
export function DeviceNotifications() {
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
interface Log { counts: Record<Delivery['status'], number>; channels: { transport: string; email: boolean; push: boolean }; runs: { job: string; runDate: string; finishedAt: string | null; created: number; error: string | null }[]; items: Delivery[] }
const STATUS = { PENDING: { tone: 'info', label: 'Kuyrukta' }, SENT: { tone: 'good', label: 'Gönderildi' }, FAILED: { tone: 'critical', label: 'Başarısız' }, SKIPPED: { tone: 'neutral', label: 'Gönderilmedi' } } as const;
const CH = { EMAIL: 'E-posta', PUSH: 'Telefon' } as const;

/** Yönetici: kontrolü şimdi çalıştırma, teslim kayıtları ve başarısız teslimi yeniden deneme */
export function DeliveryLog() {
  const [filter, setFilter] = useState<'' | Delivery['status']>('');
  const log = useApi<Log>(`/bildirimler/teslimler${filter ? `?durum=${filter}` : ''}`);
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
          <div className="dj-seg-scroll" style={{ marginBottom: 12 }}>
            <Segmented label="Teslim durumu" value={filter} onChange={setFilter} options={[{ value: '', label: 'Tümü' }, { value: 'FAILED', label: `Başarısız (${log.data.counts.FAILED})` }, { value: 'PENDING', label: `Kuyrukta (${log.data.counts.PENDING})` }, { value: 'SENT', label: `Gönderildi (${log.data.counts.SENT})` }, { value: 'SKIPPED', label: `Gönderilmedi (${log.data.counts.SKIPPED})` }]} />
          </div>
          {!log.data.items.length ? <p className="muted" style={{ fontSize: 13 }}>{filter ? 'Bu durumda teslim yok.' : 'E-posta veya telefon teslimi yok.'} Kanallar kapalıysa bildirimler yalnız uygulama içinde görünür.</p> : (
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

export const NOTIFICATION_KIND_LABEL: Record<string, string> = {
  DUE_REMINDER: 'Vadesi yaklaşan ödeme',
  OVERDUE: 'Vadesi geçmiş ödemeler',
  ESCALATION: 'Gecikmenin yöneticiye bildirimi',
  EXPECTED_INVOICE: 'Gelmeyen beklenen fatura',
  DIGEST: 'Günlük yönetici özeti',
  TEST: 'Deneme bildirimi',
};
const MUTABLE = ['DUE_REMINDER', 'ESCALATION', 'EXPECTED_INVOICE', 'DIGEST'] as const;

interface Prefs { email: boolean; push: boolean; mutedKinds: string[]; updatedAt: string | null }

/** Kendi bildirim tercihlerim. Uygulama içi bildirim her zaman açıktır; tercih yalnız e-posta ve telefonu sınırlar. */
export function NotificationPreferences() {
  const d = useApi<Prefs>('/bildirimler/tercihler');
  const [f, setF] = useState<Prefs | null>(null);
  const [saved, setSaved] = useState(false);
  const v = f ?? d.data;
  const save = useSubmit(async () => {
    if (!v) return;
    await api('/bildirimler/tercihler', { method: 'PUT', json: { email: v.email, push: v.push, mutedKinds: v.mutedKinds } });
    setSaved(true);
    setF(null);
    await d.reload();
  });
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!v) return <Loading />;
  const set = (x: Partial<Prefs>) => { setSaved(false); setF({ ...v, ...x }); };
  const toggleKind = (k: string, on: boolean) => set({ mutedKinds: on ? v.mutedKinds.filter((m) => m !== k) : [...v.mutedKinds, k] });
  return (
    <Card title="Bildirim tercihlerim" subtitle="Uygulama içi bildirimler her zaman açıktır. Burada e-posta ve telefona nelerin gönderileceğini seçersiniz. Dış mesajlarda tutar ve isim yer almaz.">
      <form className="dj-form dj-form-one" onSubmit={(e) => { e.preventDefault(); void save.run(); }}>
        <fieldset className="dj-fieldset">
          <legend>Kanallar</legend>
          <label className="dj-check-inline"><input type="checkbox" checked disabled /> Uygulama içi (her zaman açık)</label>
          <label className="dj-check-inline"><input type="checkbox" checked={v.push} onChange={(e) => set({ push: e.target.checked })} /> Telefon bildirimi</label>
          <label className="dj-check-inline"><input type="checkbox" checked={v.email} onChange={(e) => set({ email: e.target.checked })} /> E-posta</label>
        </fieldset>
        <fieldset className="dj-fieldset">
          <legend>Dışarı gönderilecek bildirimler</legend>
          {MUTABLE.map((k) => (
            <label key={k} className="dj-check-inline"><input type="checkbox" checked={!v.mutedKinds.includes(k)} onChange={(e) => toggleKind(k, e.target.checked)} /> {NOTIFICATION_KIND_LABEL[k]}</label>
          ))}
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>Vadesi geçmiş ödemelerin günlük listesi yalnız uygulama içinde görünür. Kapattığınız türler uygulama içinde görünmeye devam eder.</p>
        </fieldset>
        {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
        {saved ? <Alert tone="good" title="Tercihleriniz kaydedildi" /> : null}
        <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!f}>Tercihleri kaydet</Button></div>
      </form>
    </Card>
  );
}

interface HistItem { id: string; kind: string; severity: string; title: string; href: string | null; createdAt: string; read: boolean; resolved: boolean; deliveries: { channel: 'EMAIL' | 'PUSH'; status: Delivery['status']; lastError: string | null; sentAt: string | null }[] }

/** Bildirim geçmişim (90 gün), kanal teslim durumlarıyla */
export function NotificationHistory() {
  const d = useApi<HistItem[]>('/bildirimler/gecmis');
  return (
    <Card title="Bildirim geçmişim" subtitle="Son 90 gün. Her bildirimin e-posta ve telefon teslim durumu.">
      {d.error ? <ErrorState error={d.error} onRetry={d.reload} /> : !d.data ? <Loading /> : !d.data.length ? (
        <p className="muted" style={{ margin: 0 }}>Son 90 günde bildirim yok.</p>
      ) : (
        <ul className="dj-notif-list">
          {d.data.map((n) => (
            <li key={n.id} data-resolved={n.resolved || undefined}>
              <div className="dj-notif-head">
                <StatusBadge tone={n.resolved ? 'neutral' : n.severity === 'critical' ? 'critical' : n.severity === 'warning' ? 'warning' : 'info'}>{n.resolved ? 'Kapandı' : NOTIFICATION_KIND_LABEL[n.kind] ?? n.kind}</StatusBadge>
                <span className="muted" style={{ fontSize: 12 }}>{dateTime(n.createdAt)}</span>
              </div>
              <strong className="dj-notif-title">{n.href ? <a href={n.href}>{n.title}</a> : n.title}</strong>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Uygulama içi{n.read ? ' (okundu)' : ''}
                {n.deliveries.map((x) => ` · ${CH[x.channel]}: ${STATUS[x.status].label.toLocaleLowerCase('tr')}${x.status !== 'SENT' && x.lastError ? ` (${x.lastError})` : ''}`).join('')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
