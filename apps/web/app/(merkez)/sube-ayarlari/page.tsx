'use client';
import { FormEvent, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { PosTerminals } from './pos';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, StatusBadge, useConfirm } from '@/components/ui';

interface Hours { weekday: number; closed: boolean; opensAt: string | null; closesAt: string | null }
interface Link { id: string; label: string; createdAt: string; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; useCount: number; active: boolean }
interface Branch {
  id: string; name: string; code: string; businessId: string;
  setting: { cashAccountId: string | null; autoApproveLimit: string; dailyAutoLimit: string | null; documentRequiredAbove: string; requireQr: boolean };
  hours: Hours[]; cashAccounts: { id: string; name: string; informal: boolean }[]; staff: number; links: Link[];
}
interface View { canEdit: boolean; autoApproveEnabled: boolean; branches: Branch[] }
const DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const tl = (v: string | null) => (v === null ? '—' : `${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ₺`);
const trIn = (v: string) => (Number(v) ? Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 2 }) : '0');

/** Şube ayarları: kasa, masraf onay limitleri, belge sınırı, çalışma saatleri ve şubeye özel QR giriş bağlantıları */
export default function BranchSettingsPage() {
  const { data, error, loading, reload } = useApi<View>('/sube-ayarlari');
  const [edit, setEdit] = useState<{ b: Branch; what: 'limits' | 'hours' | 'link' } | null>(null);
  const [created, setCreated] = useState<{ branch: string; url: string } | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const close = async () => { setEdit(null); await reload(); };
  const revoke = async (l: Link) => {
    if (!(await confirm({ title: 'Bağlantı iptal edilsin mi?', message: `“${l.label}” bağlantısıyla artık giriş yapılamaz. Açık oturumlar etkilenmez.`, undo: 'Geri alınamaz; gerekirse yeni bağlantı oluşturun.', confirmLabel: 'Bağlantıyı iptal et', danger: true }))) return;
    await api(`/sube-baglantilari/${l.id}/iptal`, { method: 'POST' });
    await reload();
  };
  const toggleAuto = useSubmit(async (enabled: boolean) => {
    await api('/sube-ayarlari/kendiliginden-onay', { method: 'PUT', json: { enabled } });
    await reload();
  });
  const askAuto = async (enabled: boolean) => {
    const ok = await confirm(enabled
      ? { title: 'Kendiliğinden onay açılsın mı?', message: 'Şube kasasından ödenen ve şubenin sınırını aşmayan masraflar merkez onayı beklemeden deftere yazılır. Sınırı 0 olan şubelerde her masraf yine onaya gider.', undo: 'Bu sayfadan istediğiniz an yeniden kapatabilirsiniz. Önceden onaylanan masraflar değişmez.', confirmLabel: 'Kendiliğinden onayı aç' }
      : { title: 'Kendiliğinden onay kapatılsın mı?', message: 'Bundan sonra girilen her şube masrafı merkez onayına gider. Şube sınırları silinmez, yalnız uygulanmaz.', undo: 'Bu sayfadan yeniden açabilirsiniz. Önceden onaylanan masraflar değişmez.', confirmLabel: 'Kendiliğinden onayı kapat' });
    if (ok) void toggleAuto.run(enabled);
  };
  return (
    <>
      <PageHeader title="Şube ayarları ve QR giriş" description="Her şubenin kasası, masraf onay limitleri, belge sınırı, çalışma saatleri ve şube personelinin giriş bağlantısı." />
      <ProcedureNote>
        <ul>
          <li><strong>Kendiliğinden onay</strong> ana ayarı kapalıyken (pilot başlangıcı) her şube masrafı merkez onayına gider. Açıkken <strong>kendiliğinden onay sınırı</strong> geçerlidir: şube kasasından ödenen ve bu tutarı aşmayan masraf merkez onayı beklemeden deftere yazılır. 0 ise tüm masraflar onaya gider. Personelin cebinden ödediği masraf her zaman onaya gider.</li>
          <li><strong>Günlük toplam sınırı</strong>: bir günde kendiliğinden onaylanan masrafların toplamı bu tutarı geçince sonrakiler onaya gider.</li>
          <li><strong>Belge sınırı</strong>: bu tutarın üstündeki belgesiz masraf onaya gider ve eksik belge listesine düşer.</li>
          <li><strong>Çalışma saatleri</strong>: geç açılış (30 dk) ve geç gün sonu (60 dk) bu saatlere göre işaretlenir. Gece yarısını geçen kapanışta iş günü açılış günüdür.</li>
          <li><strong>POS cihazları</strong>: şube gün sonunda her etkin cihazın tutarı ayrı girilir ve cihazın bekleyen POS hesabına yazılır. Cihaz silinmez; kullanımdan kaldırılınca geçmiş günler eski tanımla kalır.</li>
          <li><strong>QR giriş</strong>: bağlantı yalnız şubeyi belirler; personel kendi e-posta ve parolasıyla girer. “QR zorunlu” açıksa şube personeli yalnız bu bağlantıyla girebilir. Bağlantı yalnız oluşturulduğunda gösterilir.</li>
        </ul>
      </ProcedureNote>
      {created ? <QrResult branch={created.branch} url={created.url} onClose={() => setCreated(null)} /> : null}
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        !data.branches.length ? <EmptyState title="Şube yok" reason="Önce İşletme ve şubeler sayfasından şube ekleyin." /> : (
          <div className="stack">
            {!data.canEdit ? <Alert tone="info" title="Yalnız görüntüleme">Şube ayarlarını merkez yöneticisi değiştirebilir.</Alert> : null}
            <Card title="Şube masraflarında kendiliğinden onay" subtitle="Tüm işletme ve şubeler için ana ayar">
              <p style={{ margin: 0 }}>
                <StatusBadge tone={data.autoApproveEnabled ? 'warning' : 'good'}>{data.autoApproveEnabled ? 'Açık' : 'Kapalı'}</StatusBadge>{' '}
                {data.autoApproveEnabled ? 'Şube sınırı içindeki kasa masrafları merkez onayı beklemeden deftere yazılır.' : 'Her şube masrafı merkez onayına gider. Şubelerin sınırları saklanır ama uygulanmaz.'}
              </p>
              {toggleAuto.error ? <Alert tone="critical" title="Ayar kaydedilemedi">{toggleAuto.error.message}</Alert> : null}
              {data.canEdit ? <div className="row" style={{ marginTop: 12 }}><Button busy={toggleAuto.busy} onClick={() => void askAuto(!data.autoApproveEnabled)}>{data.autoApproveEnabled ? 'Kendiliğinden onayı kapat' : 'Kendiliğinden onayı aç'}</Button></div> : null}
            </Card>
            {data.branches.map((b) => {
              const cash = b.cashAccounts.find((a) => a.id === b.setting.cashAccountId) ?? (b.cashAccounts.length === 1 ? b.cashAccounts[0] : null);
              return (
                <Card key={b.id} title={b.name} subtitle={`${b.code} · ${b.staff} şube personeli hesabı`}>
                  <dl className="dj-dl">
                    <dt>Şube kasası</dt><dd>{cash ? cash.name : <StatusBadge tone="warning">Seçilmedi</StatusBadge>}{!b.setting.cashAccountId && cash ? <span className="dj-small muted"> (tek kasa)</span> : null}</dd>
                    <dt>Kendiliğinden onay</dt><dd>{!data.autoApproveEnabled ? <>Ana ayar kapalı: hepsi onaya{Number(b.setting.autoApproveLimit) > 0 ? <span className="dj-small muted"> (saklanan sınır {tl(b.setting.autoApproveLimit)})</span> : null}</> : Number(b.setting.autoApproveLimit) > 0 ? `${tl(b.setting.autoApproveLimit)}'ye kadar` : 'Kapalı (hepsi onaya)'}{data.autoApproveEnabled && b.setting.dailyAutoLimit ? ` · günde en çok ${tl(b.setting.dailyAutoLimit)}` : ''}</dd>
                    <dt>Belge sınırı</dt><dd>{Number(b.setting.documentRequiredAbove) > 0 ? `${tl(b.setting.documentRequiredAbove)} üstü` : 'Her masrafa belge'}</dd>
                    <dt>Çalışma saatleri</dt><dd>{b.hours.length ? hoursText(b.hours) : <span className="muted">Tanımlı değil (geç açılış izlenmez)</span>}</dd>
                    <dt>Giriş</dt><dd>{b.setting.requireQr ? 'Yalnız QR bağlantısıyla' : 'QR veya genel giriş'}</dd>
                  </dl>
                  <PosTerminals branchId={b.id} branchName={b.name} />
                  {b.links.length ? (
                    <ul className="dj-branch-list" aria-label="Giriş bağlantıları">
                      {b.links.map((l) => (
                        <li key={l.id} style={{ flexWrap: 'wrap' }}>
                          <StatusBadge tone={l.active ? 'good' : 'neutral'}>{l.active ? 'Etkin' : l.revokedAt ? 'İptal' : 'Süresi doldu'}</StatusBadge>
                          <strong>{l.label}</strong>
                          <span className="dj-small muted">{l.useCount} giriş{l.lastUsedAt ? ` · son ${dateTime(l.lastUsedAt)}` : ''}{l.expiresAt ? ` · bitiş ${dateTime(l.expiresAt)}` : ''}</span>
                          {l.active && data.canEdit ? <button className="dj-linklike" onClick={() => void revoke(l)}>İptal et</button> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {data.canEdit ? (
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 'var(--dj-space-3)' }}>
                      <Button size="sm" onClick={() => setEdit({ b, what: 'limits' })}>Kasa ve limitleri düzenle</Button>
                      <Button size="sm" onClick={() => setEdit({ b, what: 'hours' })}>Çalışma saatlerini düzenle</Button>
                      <Button size="sm" variant="primary" onClick={() => setEdit({ b, what: 'link' })}>QR giriş bağlantısı oluştur</Button>
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>
        )
      ) : null}
      <Dialog open={edit?.what === 'limits'} onClose={() => setEdit(null)} title={`Kasa ve limitler · ${edit?.b.name ?? ''}`}>
        {edit?.what === 'limits' ? <LimitsForm b={edit.b} onDone={close} /> : null}
      </Dialog>
      <Dialog open={edit?.what === 'hours'} onClose={() => setEdit(null)} title={`Çalışma saatleri · ${edit?.b.name ?? ''}`}>
        {edit?.what === 'hours' ? <HoursForm b={edit.b} onDone={close} /> : null}
      </Dialog>
      <Dialog open={edit?.what === 'link'} onClose={() => setEdit(null)} title={`QR giriş bağlantısı · ${edit?.b.name ?? ''}`}>
        {edit?.what === 'link' ? <LinkForm b={edit.b} onDone={async (r) => { setCreated(r); await close(); }} /> : null}
      </Dialog>
      {confirmEl}
    </>
  );
}

function hoursText(h: Hours[]) {
  const open = h.filter((d) => !d.closed);
  const same = open.length && open.every((d) => d.opensAt === open[0].opensAt && d.closesAt === open[0].closesAt);
  const closed = h.filter((d) => d.closed).map((d) => DAYS[d.weekday - 1]);
  if (same) return `${open[0].opensAt}–${open[0].closesAt}${closed.length ? ` · kapalı: ${closed.join(', ')}` : ' · her gün'}`;
  return h.map((d) => `${DAYS[d.weekday - 1].slice(0, 3)} ${d.closed ? 'kapalı' : `${d.opensAt}–${d.closesAt}`}`).join(' · ');
}

function LimitsForm({ b, onDone }: { b: Branch; onDone: () => Promise<void> }) {
  const [cash, setCash] = useState(b.setting.cashAccountId ?? '');
  const [auto, setAuto] = useState(trIn(b.setting.autoApproveLimit));
  const [daily, setDaily] = useState(b.setting.dailyAutoLimit ? trIn(b.setting.dailyAutoLimit) : '');
  const [doc, setDoc] = useState(trIn(b.setting.documentRequiredAbove));
  const [qr, setQr] = useState(b.setting.requireQr);
  const save = useSubmit(async () => {
    await api(`/sube-ayarlari/${b.id}`, { method: 'PUT', json: { cashAccountId: cash || null, autoApproveLimit: normalizeAmount(auto) || '0', dailyAutoLimit: daily.trim() ? normalizeAmount(daily) : null, documentRequiredAbove: normalizeAmount(doc) || '0', requireQr: qr } });
    await onDone();
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Şube kasası" hint="Vardiya sayımı ve kasadan masraf bu kasaya yazılır">{(id) => (
        <select id={id} value={cash} onChange={(e) => setCash(e.target.value)}>
          <option value="">{b.cashAccounts.length === 1 ? `Otomatik (${b.cashAccounts[0].name})` : 'Seçin'}</option>
          {b.cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.informal ? ' (belgesiz)' : ''}</option>)}
        </select>
      )}</Field>
      {!b.cashAccounts.length ? <Alert tone="warning" title="Bu şubeye bağlı kasa yok">Banka ve kasa sayfasından şubeye bağlı bir kasa açın.</Alert> : null}
      <Field label="Kendiliğinden onay sınırı (tek masraf)" hint="0 = hepsi merkez onayına gider">{(id) => <MoneyInput id={id} value={auto} onChange={setAuto} />}</Field>
      <Field label="Günlük kendiliğinden onay toplamı" optional hint="Boş = günlük sınır yok">{(id) => <MoneyInput id={id} value={daily} onChange={setDaily} />}</Field>
      <Field label="Belge sınırı" hint="Bu tutarın üstündeki masrafta belge fotoğrafı gerekir; 0 = her masrafta">{(id) => <MoneyInput id={id} value={doc} onChange={setDoc} />}</Field>
      <label className="dj-check-inline"><input type="checkbox" checked={qr} onChange={(e) => setQr(e.target.checked)} /> Şube personeli yalnız QR bağlantısıyla giriş yapabilsin</label>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy}>Ayarları kaydet</Button></div>
    </form>
  );
}

function HoursForm({ b, onDone }: { b: Branch; onDone: () => Promise<void> }) {
  const [days, setDays] = useState<Hours[]>(() => DAYS.map((_, i) => b.hours.find((h) => h.weekday === i + 1) ?? { weekday: i + 1, closed: false, opensAt: '09:00', closesAt: '22:00' }));
  const set = (i: number, p: Partial<Hours>) => setDays((d) => d.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const save = useSubmit(async () => {
    await api(`/sube-ayarlari/${b.id}/saatler`, { method: 'PUT', json: { days: days.map((d) => ({ weekday: d.weekday, closed: d.closed, opensAt: d.closed ? null : d.opensAt, closesAt: d.closed ? null : d.closesAt })) } });
    await onDone();
  });
  const copyFirst = () => setDays((d) => d.map((x) => ({ ...x, closed: d[0].closed, opensAt: d[0].opensAt, closesAt: d[0].closesAt })));
  return (
    <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ margin: 0 }}>Kapanış açılıştan önceyse (ör. 10:00–02:00) gece yarısını geçen kapanış kabul edilir.</p>
      <div className="dj-hours" role="group" aria-label="Günler">
        {days.map((d, i) => (
          <div key={d.weekday} style={{ display: 'contents' }}>
            <strong className="dj-hours-day">{DAYS[i]}</strong>
            <label className="dj-check-inline"><input type="checkbox" checked={d.closed} onChange={(e) => set(i, { closed: e.target.checked })} /> Kapalı</label>
            <input type="time" aria-label={`${DAYS[i]} açılış`} value={d.opensAt ?? ''} disabled={d.closed} onChange={(e) => set(i, { opensAt: e.target.value })} />
            <input type="time" aria-label={`${DAYS[i]} kapanış`} value={d.closesAt ?? ''} disabled={d.closed} onChange={(e) => set(i, { closesAt: e.target.value })} />
          </div>
        ))}
      </div>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions">
        <Button variant="primary" type="submit" busy={save.busy}>Saatleri kaydet</Button>
        <Button type="button" onClick={copyFirst}>Pazartesiyi tüm günlere uygula</Button>
      </div>
    </form>
  );
}

function LinkForm({ b, onDone }: { b: Branch; onDone: (r: { branch: string; url: string }) => Promise<void> }) {
  const [label, setLabel] = useState('Kasa önü');
  const [days, setDays] = useState('365');
  const save = useSubmit(async () => {
    const r = await api<{ branch: string; path: string }>(`/sube-ayarlari/${b.id}/baglanti`, { method: 'POST', json: { label: label.trim(), expiresInDays: days ? Number(days) : null } });
    await onDone({ branch: r.branch, url: `${window.location.origin}${r.path}` });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Bağlantı adı" hint="Nereye asılacağını yazın; ör. Kasa önü, Mutfak">{(id) => <input id={id} value={label} onChange={(e) => setLabel(e.target.value)} required minLength={2} maxLength={60} />}</Field>
      <Field label="Geçerlilik">{(id) => (
        <select id={id} value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="30">30 gün</option><option value="90">90 gün</option><option value="365">1 yıl</option><option value="">Süresiz (iptal edilene kadar)</option>
        </select>
      )}</Field>
      <p className="muted" style={{ margin: 0 }}>Bağlantı yalnız şimdi gösterilir; sonra yalnız iptal edilebilir. QR kodu yazdırıp şubeye asın.</p>
      {save.error ? <Alert tone="critical" title="Oluşturulamadı">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={label.trim().length < 2}>Bağlantıyı oluştur</Button></div>
    </form>
  );
}

function QrResult({ branch, url, onClose }: { branch: string; url: string; onClose: () => void }) {
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { margin: 1, width: 400, errorCorrectionLevel: 'M' }).then((d) => alive && setImg(d), () => alive && setImg(null));
    return () => { alive = false; };
  }, [url]);
  const print = () => {
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w || !img) return;
    w.document.title = `${branch} · Şube girişi`;
    const h = w.document.createElement('h1'); h.textContent = `${branch} · Şube girişi`; h.style.font = '600 22px sans-serif';
    const p = w.document.createElement('p'); p.textContent = 'Telefon kamerasıyla okutun, kendi hesabınızla giriş yapın.'; p.style.font = '15px sans-serif';
    const i = w.document.createElement('img'); i.src = img; i.width = 320; i.height = 320; i.alt = 'Şube giriş QR kodu';
    w.document.body.append(h, p, i);
    i.onload = () => w.print();
  };
  return (
    <Card title={`${branch}: QR giriş bağlantısı oluşturuldu`} subtitle="Bu bağlantı bir daha gösterilmez. QR kodu şimdi yazdırın veya indirin.">
      <div className="dj-qr">
        {/* eslint-disable-next-line @next/next/no-img-element -- yerel üretilmiş data: QR görüntüsü */}
        {img ? <img src={img} alt={`${branch} şube giriş QR kodu`} /> : <Loading label="QR kod hazırlanıyor…" />}
        <div className="stack" style={{ minWidth: 0, flex: '1 1 240px' }}>
          <p className="dj-qr-url"><code>{url}</code></p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button size="sm" variant="primary" onClick={print} disabled={!img}>QR kodu yazdır</Button>
            {img ? <a className="dj-btn" data-size="sm" href={img} download={`${branch}-sube-girisi.png`}>QR kodu indir</a> : null}
            <Button size="sm" onClick={() => void navigator.clipboard?.writeText(url)}>Bağlantıyı kopyala</Button>
            <Button size="sm" variant="ghost" onClick={onClose}>Kapat</Button>
          </div>
        </div>
      </div>
    </Card>
  );
}
