'use client';
import Link from 'next/link';
import { FormEvent, useMemo, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, tl } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, SearchSelect, SelectOptions, StatusBadge, Tone, useConfirm } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

export type ReadyState = 'done' | 'todo' | 'check' | 'optional' | 'na';
export interface Readiness {
  startDate: string | null;
  suggestedStart: string;
  ready: boolean;
  missing: number;
  group: { syntheticRecords: number };
  businesses: { businessId: string; name: string; standalone: boolean; missing: number; toCheck: number; items: { key: string; title: string; state: ReadyState; detail: string; href: string }[] }[];
}
const STATE: Record<ReadyState, { tone: Tone; label: string }> = {
  done: { tone: 'good', label: 'Tamam' },
  todo: { tone: 'critical', label: 'Eksik' },
  check: { tone: 'warning', label: 'Kontrol edin' },
  optional: { tone: 'neutral', label: 'İsteğe bağlı' },
  na: { tone: 'neutral', label: 'Gerekmez' },
};

/** Gerçek kullanıma hazırlık: başlangıç tarihi ve işletme bazında kontrol listesi */
export function GoLiveChecklist({ r, onChanged }: { r: Readiness; onChanged: () => void }) {
  const meta = useMeta();
  const admin = meta.role === 'CENTER_ADMIN';
  const [start, setStart] = useState(r.startDate ?? r.suggestedStart);
  const [confirmEl, confirm] = useConfirm();
  const save = useSubmit(async () => {
    await api('/kurulum/baslangic-tarihi', { method: 'PUT', json: { startDate: start } });
    onChanged();
  });
  return (
    <Card id="baslangic" title="Başlangıç kontrol listesi" subtitle="Sisteme geçiş günü her işletmede neyin hazır, neyin eksik olduğu. Durumlar girdiğiniz gerçek kayıtlardan hesaplanır." actions={r.ready ? <StatusBadge tone="good">Hazır</StatusBadge> : <StatusBadge tone="warning">{r.missing} eksik</StatusBadge>}>
      <div className="stack">
        <div>
          {r.startDate ? (
            <p style={{ margin: 0 }}>Sisteme başlangıç tarihi: <strong>{date(r.startDate)}</strong>. Açılış bakiyeleri ve devreden açık borç/alacaklar bu tarihte girilir. Bu tarihten önceki hareketler açılışa dahil sayılır; açılışı girilmiş hesaba veya cariye önceki tarihli kayıt girilemez.</p>
          ) : (
            <Alert tone="warning" title="Başlangıç tarihi belirlenmedi">Önerilen: {date(r.suggestedStart)}. Tarih belirlenince açılış kayıtları bu güne önerilir ve çift sayım kontrolü bu güne göre yapılır.</Alert>
          )}
          {admin ? (
            <form className="dj-form" style={{ marginTop: 'var(--dj-space-3)' }} onSubmit={async (e: FormEvent) => {
              e.preventDefault();
              if (await confirm({ title: 'Başlangıç tarihini kaydet', confirmLabel: 'Tarihi kaydet', message: <p style={{ margin: 0 }}>Sisteme başlangıç tarihi <strong>{date(start)}</strong> olarak kaydedilecek. Mevcut kayıtlar değişmez.</p>, undo: 'Tarihi daha sonra değiştirebilirsiniz; değişiklik denetim kaydına yazılır.' })) void save.run();
            }}>
              <Field label="Başlangıç tarihi" hint="Bir ayın ilk günü">{(id) => <input id={id} type="date" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
              {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button type="submit" variant={r.startDate ? undefined : 'primary'} busy={save.busy} disabled={!start || start === r.startDate}>{r.startDate ? 'Tarihi değiştir' : 'Başlangıç tarihini kaydet'}</Button></div>
            </form>
          ) : null}
        </div>
        {r.group.syntheticRecords > 0 ? <Alert tone="warning" title="Örnek (sentetik) kayıtlar var">Adında “(sentetik)” geçen {r.group.syntheticRecords} işletme veya cari bulundu. Bunlar deneme verisidir; gerçek kullanıma geçmeden önce pasife alın. Canlı ortama örnek veri yüklenmez.</Alert> : null}
        {!r.businesses.length ? <EmptyState title="İşletme yok" reason="Kontrol listesi işletme bazında hazırlanır. Önce aşağıdaki 1. adımda işletme ekleyin." /> : (
          <div className="dj-ready-grid">
            {[...r.businesses].sort((x, y) => y.missing - x.missing || y.toCheck - x.toCheck).map((b) => (
              <section key={b.businessId} className="dj-ready" aria-labelledby={`rd-${b.businessId}`}>
                <h3 id={`rd-${b.businessId}`}>{b.name} {b.missing ? <StatusBadge tone="critical">{b.missing} eksik</StatusBadge> : b.toCheck ? <StatusBadge tone="warning">{b.toCheck} kontrol</StatusBadge> : <StatusBadge tone="good">Hazır</StatusBadge>}</h3>
                {b.items.some((i) => i.state === 'todo' || i.state === 'check') ? (
                  <ul>
                    {b.items.filter((i) => i.state === 'todo' || i.state === 'check').map((i) => (
                      <li key={i.key}>
                        <StatusBadge tone={STATE[i.state].tone}>{STATE[i.state].label}</StatusBadge>
                        <div><Link href={i.href}>{i.title}</Link><div className="muted">{i.detail}</div></div>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="muted dj-ready-rest">
                  {b.items.some((i) => i.state === 'done') ? <>Tamam: {b.items.filter((i) => i.state === 'done').map((i) => i.title).join(', ')}.</> : null}
                  {b.items.some((i) => i.state === 'optional') ? <> İsteğe bağlı: {b.items.filter((i) => i.state === 'optional').map((i) => i.title).join(', ')}.</> : null}
                </p>
              </section>
            ))}
          </div>
        )}
      </div>
      {confirmEl}
    </Card>
  );
}

interface OpenItem { journalId: string; businessId: string; side: 'PAYABLE' | 'RECEIVABLE'; date: string; dueDate: string | null; documentNo: string | null; note: string | null; counterpartyId: string; counterparty: string; amount: string }

/** Açılıştaki açık borç ve alacaklar: başlangıç gününde ödenmemiş tedarikçi borçları ve tahsil edilmemiş alacaklar */
export function OpeningItemsCard({ startDate, onChanged }: { startDate: string | null; onChanged: () => void }) {
  const meta = useMeta();
  const list = useApi<{ items: OpenItem[] }>('/kurulum/acik-kalemler');
  const cps = useApi<{ items: { id: string; name: string; kind: string; active: boolean }[] }>('/cariler');
  const businesses = meta.businesses.filter((b) => !b.standalone);
  const canOpen = meta.permissions.includes('approve');
  const [businessId, setBusiness] = useState(businesses.length === 1 ? businesses[0].id : '');
  const [side, setSide] = useState<'PAYABLE' | 'RECEIVABLE'>('PAYABLE');
  const [counterpartyId, setCp] = useState('');
  const [amount, setAmount] = useState('');
  const [dueDate, setDue] = useState('');
  const [documentNo, setDoc] = useState('');
  const [k, setK] = useState(newKey());
  const [confirmEl, confirm] = useConfirm();
  const options = useMemo(() => (cps.data?.items ?? []).filter((c) => c.active && (side === 'PAYABLE' ? c.kind !== 'CUSTOMER' : c.kind !== 'SUPPLIER')).map((c) => ({ id: c.id, name: c.name })), [cps.data, side]);
  const save = useSubmit(async () => {
    await api('/kurulum/acik-kalem', { method: 'POST', json: { businessId, counterpartyId, side, amount: normalizeAmount(amount), dueDate: dueDate || null, documentNo: documentNo.trim() || undefined, idempotencyKey: k } });
    setAmount(''); setDue(''); setDoc(''); setCp(''); setK(newKey());
    await list.reload();
    onChanged();
  });
  const items = list.data?.items ?? [];
  const total = (s: OpenItem['side']) => items.filter((i) => i.side === s).reduce((t, i) => t + Math.round(Number(i.amount) * 100), 0) / 100;
  return (
    <Card id="acik-kalemler" title="Açık borç ve alacaklar (devreden)" subtitle="Başlangıç gününde ödenmemiş tedarikçi borçları ve tahsil edilmemiş alacaklar. Gider veya gelir oluşturmaz; o dönemin gideri önceki sistemde yazıldı. Ödemesi ve tahsilatı sonra normal akıştan girilir.">
      <div className="stack">
        {!startDate ? <Alert tone="info" title="Önce başlangıç tarihini belirleyin">Açık kalemler başlangıç tarihinde açılır.</Alert> : canOpen ? (
          <form className="dj-form" onSubmit={async (e: FormEvent) => {
            e.preventDefault();
            const cp = options.find((o) => o.id === counterpartyId)?.name;
            if (await confirm({ title: side === 'PAYABLE' ? 'Açılış borcunu kaydet' : 'Açılış alacağını kaydet', confirmLabel: 'Kaydet', message: <p style={{ margin: 0 }}><strong>{cp}</strong> için {bizName(meta, businessId)} işletmesinde <strong>{date(startDate)}</strong> tarihli <strong>{tl(normalizeAmount(amount))}</strong> {side === 'PAYABLE' ? 'borç' : 'alacak'} açılacak. Gider veya gelir oluşmaz. Bu cariye {date(startDate)} öncesine fatura veya ödeme girilemez (açılışa dahildir).</p>, undo: 'Kesinleşen kayıt silinmez. Yanlışsa hareket ayrıntısından ters kayıtla düzeltip doğrusunu girin.' })) void save.run();
          }}>
            <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)} required><SelectOptions items={businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="İşletme seçin" /></select>}</Field>
            <Field label="Tür">{(id) => <select id={id} value={side} onChange={(e) => { setSide(e.target.value as 'PAYABLE' | 'RECEIVABLE'); setCp(''); }}><option value="PAYABLE">Borç (tedarikçiye ödenecek)</option><option value="RECEIVABLE">Alacak (müşteriden tahsil edilecek)</option></select>}</Field>
            <Field label="Cari" hint={cps.data && !options.length ? 'Önce Cari hesaplar ekranında cari açın' : undefined}>{(id) => <SearchSelect id={id} label="Cari" value={counterpartyId} onChange={setCp} placeholder="Cari seçin" options={options} />}</Field>
            <Field label="Tutar" hint="KDV dahil, kalan tutar">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
            <Field label="Vade" optional hint="Ödenecekler ve hatırlatmalar için">{(id) => <input id={id} type="date" value={dueDate} min={startDate} onChange={(e) => setDue(e.target.value)} />}</Field>
            <Field label="Fatura no" optional>{(id) => <input id={id} value={documentNo} onChange={(e) => setDoc(e.target.value)} maxLength={40} />}</Field>
            {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
            <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!businessId || !counterpartyId || !amount}>{side === 'PAYABLE' ? 'Açılış borcunu kaydet' : 'Açılış alacağını kaydet'}</Button></div>
          </form>
        ) : <p className="muted" style={{ margin: 0 }}>Açılış kayıtları onay izni gerektirir. Merkez yöneticisinden isteyin.</p>}
        {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Loading /> : !items.length ? (
          <EmptyState title="Devreden açık kalem girilmedi" reason="Başlangıç gününde ödenmemiş borç veya tahsil edilmemiş alacak yoksa bu liste boş kalır." />
        ) : (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <caption className="sr-only">Açılıştaki açık borç ve alacaklar</caption>
              <thead><tr><th>Cari</th><th>İşletme</th><th>Tür</th><th>Vade</th><th className="num">Tutar</th></tr></thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.journalId}>
                    <td><Link href={`/cariler/${i.counterpartyId}?businessId=${i.businessId}`}>{i.counterparty}</Link>{i.documentNo ? <div className="muted" style={{ fontSize: 12 }}>Fatura {i.documentNo}</div> : null}</td>
                    <td>{bizName(meta, i.businessId)}</td>
                    <td>{i.side === 'PAYABLE' ? 'Borç' : 'Alacak'}</td>
                    <td>{i.dueDate ? date(i.dueDate) : <span className="muted">Belirtilmedi</span>}</td>
                    <td className="num"><Money value={i.amount} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="dj-row-total"><td colSpan={4}>Toplam borç</td><td className="num"><Money value={total('PAYABLE').toFixed(2)} /></td></tr>
                {total('RECEIVABLE') ? <tr className="dj-row-total"><td colSpan={4}>Toplam alacak</td><td className="num"><Money value={total('RECEIVABLE').toFixed(2)} /></td></tr> : null}
              </tfoot>
            </table>
          </div>
        )}
      </div>
      {confirmEl}
    </Card>
  );
}
