'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Dialog, ErrorState, Field, Loading, SelectOptions, StatusBadge } from '@/components/ui';

interface Terminal {
  id: string; name: string; bankName: string | null; terminalNo: string | null; last4: string | null; posAccountId: string; posAccount: string;
  settlementAccountId: string | null; settlementAccount: string | null; commissionRate: string | null; settlementDays: number | null;
  activeFrom: string; activeTo: string | null; active: boolean;
}
interface View { items: Terminal[]; posAccounts: { id: string; name: string }[]; bankAccounts: { id: string; name: string }[]; canEdit: boolean }

const todayTr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());

/**
 * Şubenin POS cihazları (Paket 08). Gün sonu formunda her etkin cihaz için ayrı tutar alanı açılır.
 * Geçmiş günler o günkü cihaz tanımına göre kalır: cihaz silinmez, bitiş tarihiyle kullanımdan kaldırılır.
 */
export function PosTerminals({ branchId, branchName }: { branchId: string; branchName: string }) {
  const { data, error, loading, reload } = useApi<View>(`/sube-ayarlari/${branchId}/pos-cihazlari`);
  const [edit, setEdit] = useState<null | { mode: 'add' } | { mode: 'edit' | 'end'; t: Terminal }>(null);
  const done = async () => { setEdit(null); await reload(); };
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;
  const active = data.items.filter((t) => t.active);
  const past = data.items.filter((t) => !t.active);
  return (
    <section aria-label={`${branchName} POS cihazları`} className="dj-pos-admin">
      <h3 className="dj-subhead">POS cihazları</h3>
      {!data.items.length ? <p className="dj-small muted">Tanımlı POS cihazı yok. Gün sonunda yalnız nakit (ve varsa diğer tahsilatlar) istenir.</p> : (
        <ul className="dj-plain-list">
          {[...active, ...past].map((t) => (
            <li key={t.id}>
              <div className="dj-doc-need-head">
                <span><strong>{t.name}</strong>{t.last4 ? <span className="muted"> · terminal …{t.last4}</span> : null}{t.bankName ? <span className="muted"> · {t.bankName}</span> : null}</span>
                <StatusBadge tone={t.active ? 'good' : 'neutral'}>{t.active ? (t.activeTo ? `${date(t.activeTo)} tarihine kadar` : 'Etkin') : `Kaldırıldı (${date(t.activeTo)})`}</StatusBadge>
              </div>
              <span className="muted">Kart satışı: {t.posAccount}{t.settlementAccount ? ` → banka: ${t.settlementAccount}` : ''}{t.commissionRate ? ` · komisyon %${Number(t.commissionRate).toLocaleString('tr-TR')}` : ''}{t.settlementDays !== null ? ` · ${t.settlementDays} gün vade` : ''} · {date(t.activeFrom)} itibarıyla</span>
              {data.canEdit && t.active ? <div className="row" style={{ gap: 8, marginTop: 4 }}><button type="button" className="dj-linklike" onClick={() => setEdit({ mode: 'edit', t })}>Düzenle</button><button type="button" className="dj-linklike" onClick={() => setEdit({ mode: 'end', t })}>Kullanımdan kaldır</button></div> : null}
            </li>
          ))}
        </ul>
      )}
      {data.canEdit ? (
        !data.posAccounts.length ? <Alert tone="warning" title="Bekleyen POS hesabı yok">Cihaz eklemek için önce <Link href="/hesaplar">Banka ve kasa</Link> sayfasından bu işletmeye bekleyen POS hesabı açın.</Alert>
          : <div style={{ marginTop: 'var(--dj-space-2)' }}><Button size="sm" onClick={() => setEdit({ mode: 'add' })}>POS cihazı ekle</Button></div>
      ) : null}
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit?.mode === 'add' ? `POS cihazı ekle · ${branchName}` : edit?.mode === 'end' ? 'Cihazı kullanımdan kaldır' : 'POS cihazını düzenle'}>
        {edit?.mode === 'add' ? <TerminalForm branchId={branchId} view={data} onDone={done} /> : edit?.mode === 'edit' ? <TerminalForm branchId={branchId} view={data} t={edit.t} onDone={done} /> : edit?.mode === 'end' ? <EndForm t={edit.t} onDone={done} /> : null}
      </Dialog>
    </section>
  );
}

function TerminalForm({ branchId, view, t, onDone }: { branchId: string; view: View; t?: Terminal; onDone: () => Promise<void> }) {
  const [name, setName] = useState(t?.name ?? '');
  const [bank, setBank] = useState(t?.bankName ?? '');
  const [no, setNo] = useState(t?.terminalNo ?? '');
  const [pos, setPos] = useState(t?.posAccountId ?? (view.posAccounts.length === 1 ? view.posAccounts[0].id : ''));
  const [settle, setSettle] = useState(t?.settlementAccountId ?? '');
  const [rate, setRate] = useState(t?.commissionRate ? Number(t.commissionRate).toLocaleString('tr-TR') : '');
  const [days, setDays] = useState(t?.settlementDays !== null && t?.settlementDays !== undefined ? String(t.settlementDays) : '');
  const [from, setFrom] = useState(t?.activeFrom ?? todayTr());
  const save = useSubmit(async () => {
    const common = { name: name.trim(), bankName: bank.trim() || null, settlementAccountId: settle || null, commissionRate: rate.trim() ? rate.trim() : null, settlementDays: days.trim() ? Number(days) : null };
    if (t) await api(`/pos-cihazlari/${t.id}`, { method: 'PATCH', json: common });
    else await api(`/sube-ayarlari/${branchId}/pos-cihazlari`, { method: 'POST', json: { ...common, terminalNo: no.trim() || null, posAccountId: pos, activeFrom: from } });
    await onDone();
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Cihaz adı" hint="Personelin tanıyacağı ad, ör. Kasa POS, Paket servis POS">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required minLength={2} />}</Field>
      <Field label="Banka" optional>{(id) => <input id={id} value={bank} onChange={(e) => setBank(e.target.value)} maxLength={60} />}</Field>
      {!t ? <Field label="Terminal numarası" optional hint="Cihaz kapanış raporunda yazar; personele yalnız son 4 hanesi gösterilir">{(id) => <input id={id} value={no} onChange={(e) => setNo(e.target.value)} maxLength={20} pattern="[A-Za-z0-9-]{4,20}" />}</Field> : null}
      {!t ? <Field label="Kart satışlarının biriktiği hesap" hint="Bekleyen POS hesabı; bankaya geçince bu hesap kapanır">{(id) => <select id={id} value={pos} onChange={(e) => setPos(e.target.value)} required><SelectOptions items={view.posAccounts} placeholder="Hesap seçin" /></select>}</Field> : null}
      <Field label="Paranın geçeceği banka hesabı" optional>{(id) => <select id={id} value={settle} onChange={(e) => setSettle(e.target.value)}><SelectOptions items={view.bankAccounts} placeholder="Seçilmedi" /></select>}</Field>
      <Field label="Komisyon oranı" optional hint="Yüzde, ör. 2,5. Komisyon bankaya geçişte bir kez gider yazılır">{(id) => <div className="dj-input-unit"><input id={id} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} maxLength={6} /><span>%</span></div>}</Field>
      <Field label="Bankaya geçiş süresi" optional>{(id) => <div className="dj-input-unit"><input id={id} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} maxLength={2} /><span>gün</span></div>}</Field>
      {!t ? <Field label="Kullanım başlangıcı" hint="Bu tarihten önceki gün sonlarında cihaz istenmez">{(id) => <input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field> : <p className="dj-small muted">Terminal numarası, satış hesabı ve başlangıç tarihi geçmiş gün sonlarını etkilediği için değiştirilemez. Gerekirse bu cihazı kaldırıp yenisini ekleyin.</p>}
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={name.trim().length < 2 || (!t && !pos)}>{t ? 'Cihazı kaydet' : 'Cihazı ekle'}</Button></div>
    </form>
  );
}

function EndForm({ t, onDone }: { t: Terminal; onDone: () => Promise<void> }) {
  const [to, setTo] = useState(todayTr());
  const save = useSubmit(async () => {
    await api(`/pos-cihazlari/${t.id}/kaldir`, { method: 'POST', json: { activeTo: to } });
    await onDone();
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p style={{ margin: 0 }}><strong>{t.name}</strong>{t.last4 ? ` · terminal …${t.last4}` : ''}</p>
      <Field label="Son kullanım günü" hint="Bu günden sonraki gün sonlarında cihaz istenmez. Geçmiş gün sonları değişmez.">{(id) => <input id={id} type="date" value={to} min={t.activeFrom} onChange={(e) => setTo(e.target.value)} required />}</Field>
      {save.error ? <Alert tone="critical" title="Kaldırılamadı">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy}>Kullanımdan kaldır</Button></div>
    </form>
  );
}
