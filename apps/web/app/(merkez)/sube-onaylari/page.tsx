'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime, DOC_TYPE_LABEL, sentences } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SearchSelect, Segmented, SelectOptions, StatusBadge, type Tone } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';
import { ReadDetails, type ReceiptRead } from '@/components/receipt-read';

import { PAID_FROM_SHORT, type PaidFrom } from '@/components/paid-from';
const APPROVE_EFFECT: Record<PaidFrom, string> = {
  CASH: 'Şube kasasından gider olarak yazılır (kasa azalır).',
  COMPANY_CARD: 'Gider ve şirket kartı borcu olarak yazılır; şube kasası değişmez.',
  EMPLOYEE: 'Gider olarak yazılır ve personele geri ödenecek borç oluşur; şube kasası değişmez.',
  CREDIT: 'Gider ve seçtiğiniz tedarikçiye borç olarak yazılır; şube kasası değişmez.',
};
interface Doc { id: string; fileName: string; docType: string | null; source: string | null; confidence: number | null; extracted: null | { date?: string | null; total?: string | null; documentNo?: string | null; taxId?: string | null; reviewed?: boolean; rejected?: boolean }; duplicateOfId: string | null; ocr: string | null }
interface Item {
  id: string; date: string; createdAt: string; branchId: string; businessId: string; branch: string | null; amount: string; categoryId: string; category: string | null; description: string;
  paidFrom: PaidFrom; employee: string | null; createdBy: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'; statusLabel: string; autoApproved: boolean; reasons: string[];
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null; journalId: string | null; reimbursed: string; remaining: string | null; documents: Doc[];
  source: 'MANUAL' | 'DOCUMENT'; documentNo: string | null; counterpartyId: string | null; counterparty: string | null; read: ReceiptRead | null;
  lines?: { name: string; quantity: string | null; unit: string | null; total: string; category: string | null }[];
  card?: { id: string; name: string | null; period: string | null } | null;
}
interface Cp { id: string; name: string; taxId: string | null }
interface View { items: Item[]; pending: number; reimbursements: Item[]; categories: { id: string; name: string }[]; counterparties: Cp[]; canDecide: boolean; approvalLimit?: string | null }
type St = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';
const TONE: Record<Item['status'], Tone> = { PENDING: 'warning', APPROVED: 'good', REJECTED: 'critical', CANCELLED: 'neutral' };
const OCR_LABEL: Record<string, string> = { QUEUED: 'Okuma sırada', RUNNING: 'Okunuyor', DONE: 'Okundu', FAILED: 'Okunamadı', SKIPPED: 'Okunmadı' };

/** Merkez: şubeden gelen masrafların onayı ve personelin cebinden ödediği masrafların geri ödemesi */
export default function BranchApprovalsPage() {
  const meta = useMeta();
  const [status, setStatus] = useState<St>('PENDING');
  const [branchId, setBranch] = useState('');
  const qs = new URLSearchParams({ durum: status, ...(branchId ? { branchId } : {}) }).toString();
  const { data, error, loading, reload } = useApi<View>(`/sube-onaylari?${qs}`);
  const [deciding, setDeciding] = useState<{ item: Item; kind: 'approve' | 'reject' } | null>(null);
  const [paying, setPaying] = useState<Item | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; title: string } | null>(null);
  const done = async (m: { tone: Tone; title: string }) => { setDeciding(null); setPaying(null); setMsg(m); await reload(); };

  return (
    <>
      <PageHeader title="Şube masraf onayları" description="Şubelerin girdiği masraflar. Limit içindekiler kendiliğinden deftere yazılır; limit üstü, belgesiz veya personelin cebinden ödenenler burada onay bekler." />
      <ProcedureNote>
        <ul>
          <li>Onaylanan masraf gider olarak bir kez deftere yazılır (kasadan ödendiyse şube kasasından, personel ödediyse personele borç olarak).</li>
          <li>Personelin cebinden ödediği masraf onaylanınca aşağıdaki <strong>Geri ödenecekler</strong> listesine düşer. Geri ödeme yeni gider oluşturmaz, yalnız borcu kapatır. Kısmi ödeme yapılabilir.</li>
          <li>Tutar yanlışsa masrafı gerekçeyle reddedin; şube doğru tutarla yeniden girer. Gider başlığını onaylarken düzeltebilirsiniz.</li>
          <li>Limitler ve belge sınırı <Link href="/sube-ayarlari">Şube ayarları</Link> sayfasındadır.</li>
        </ul>
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()} aria-label="Filtreler">
        <div className="dj-field" style={{ maxWidth: '100%', flex: '0 1 auto', minWidth: 0 }}>
          <span className="dj-field-label">Durum</span>
          <div className="dj-seg-scroll"><Segmented label="Durum" value={status} onChange={setStatus} options={[{ value: 'PENDING', label: `Bekleyen${data ? ` (${data.pending})` : ''}` }, { value: 'APPROVED', label: 'Onaylanan' }, { value: 'REJECTED', label: 'Reddedilen' }, { value: 'ALL', label: 'Tümü' }]} /></div>
        </div>
        <Field label="Şube">{(id) => <select id={id} value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={meta.branches.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm şubeler" /></select>}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {!data.canDecide && data.pending ? <Alert tone="info" title="Onay izniniz yok">Listeyi görebilirsiniz; onay ve geri ödeme “Onay” izni gerektirir.</Alert> : null}
          <Card title={status === 'PENDING' ? 'Onay bekleyen masraflar' : 'Masraflar'} subtitle="En yeni üstte. Belgeyi açarak tutarı ve türü kontrol edin.">
            {!data.items.length ? <EmptyState title={status === 'PENDING' ? 'Onay bekleyen masraf yok' : 'Bu filtrede masraf yok'} reason="Şubeler masraf girdikçe burada görünür." /> : (
              <ul className="dj-interco-list">
                {data.items.map((i) => (
                  <li key={i.id}>
                    <div className="dj-interco-head">
                      <span><strong>{i.description}</strong> · {i.branch}</span>
                      <span className="row" style={{ gap: 6 }}><strong><Money value={i.amount} /></strong><StatusBadge tone={TONE[i.status]}>{i.statusLabel}{i.autoApproved ? ' (limit içi)' : ''}</StatusBadge></span>
                    </div>
                    <p className="dj-dayend-note">{date(i.date)} · {i.category} · {i.paidFrom === 'EMPLOYEE' ? `Personel ödedi: ${i.employee}` : i.paidFrom === 'CASH' ? 'Şube kasasından' : PAID_FROM_SHORT[i.paidFrom]} · Giren: {i.createdBy} ({dateTime(i.createdAt)})</p>
                    {i.source === 'DOCUMENT' || i.counterparty || i.documentNo ? (
                      <p className="dj-dayend-note">{i.source === 'DOCUMENT' ? <StatusBadge tone="info">Belgeden okundu</StatusBadge> : null}{i.counterparty ? ` Cari: ${i.counterparty}` : ''}{i.documentNo ? ` · Belge no: ${i.documentNo}` : ''}</p>
                    ) : null}
                    {i.card ? <p className="dj-dayend-note"><StatusBadge tone="info">Masraf kartı</StatusBadge> {i.card.name} · {i.card.period} (onayda kartın bu ayki kaydı olur)</p> : null}
                    {i.lines?.length ? (
                      <details className="dj-branch-more">
                        <summary>{i.lines.length} ürün satırı{new Set(i.lines.map((l) => l.category)).size > 1 ? ` · ${new Set(i.lines.map((l) => l.category)).size} gider başlığına dağıtılmış` : ''}</summary>
                        <table className="dj-table">
                          <thead><tr><th scope="col">Ürün</th><th scope="col">Başlık</th><th scope="col" className="num">Tutar</th></tr></thead>
                          <tbody>{i.lines.map((l, k) => <tr key={k}><td>{l.name}{l.quantity ? <span className="muted dj-small"> · {Number(l.quantity).toLocaleString('tr-TR')} {l.unit ?? ''}</span> : null}</td><td>{l.category}</td><td className="num"><Money value={l.total} /></td></tr>)}</tbody>
                        </table>
                      </details>
                    ) : null}
                    {i.read ? (
                      <details className="dj-branch-more">
                        <summary>Belgeden okunan bilgiler{i.read.total.value && Number(i.read.total.value) !== Number(i.amount) ? ' (okunan toplam girilen tutardan farklı)' : ''}</summary>
                        <div style={{ marginTop: 8 }}><ReadDetails read={i.read} /></div>
                      </details>
                    ) : null}
                    {i.reasons.length && i.status === 'PENDING' ? <p className="dj-dayend-note">Onaya düşme nedeni: {sentences(...i.reasons)}</p> : null}
                    {i.decisionNote && i.status !== 'PENDING' ? <p className="dj-dayend-note">Karar notu: {i.decisionNote} {i.decidedBy ? `(${i.decidedBy})` : ''}</p> : null}
                    <DocList docs={i.documents} amount={i.amount} />
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      {i.status === 'PENDING' && data.canDecide ? (
                        <>
                          {data.approvalLimit && Number(i.amount) > Number(data.approvalLimit)
                            ? <StatusBadge tone="warning">Onay limitinizin ({Number(data.approvalLimit).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺) üzerinde: daha yüksek limitli onaylayıcı bekleniyor</StatusBadge>
                            : <Button size="sm" variant="primary" onClick={() => setDeciding({ item: i, kind: 'approve' })}>Masrafı onayla</Button>}
                          <Button size="sm" onClick={() => setDeciding({ item: i, kind: 'reject' })}>Reddet</Button>
                        </>
                      ) : null}
                      {i.journalId ? <Link href={`/hareketler/${i.journalId}`}>Defter kaydını aç</Link> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Geri ödenecekler" subtitle="Personelin kendi cebinden yaptığı, onaylanmış ve tamamı ödenmemiş masraflar">
            {!data.reimbursements.length ? <EmptyState title="Geri ödenecek masraf yok" reason="Personelin cebinden ödediği masraflar onaylandıkça burada görünür." /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Personel</th><th>Şube</th><th>Masraf</th><th className="num">Tutar</th><th className="num">Ödenen</th><th className="num">Kalan</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                  <tbody>
                    {data.reimbursements.map((r) => (
                      <tr key={r.id}>
                        <td>{r.employee}</td><td>{r.branch}</td><td>{date(r.date)} · {r.description}</td>
                        <td className="num"><Money value={r.amount} /></td><td className="num"><Money value={r.reimbursed} /></td><td className="num"><strong><Money value={r.remaining} /></strong></td>
                        <td>{data.canDecide ? <Button size="sm" onClick={() => setPaying(r)}>Geri öde</Button> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
      <Dialog open={!!deciding} onClose={() => setDeciding(null)} title={deciding?.kind === 'approve' ? 'Masrafı onayla' : 'Masrafı reddet'}>
        {deciding && data ? <DecideForm item={deciding.item} kind={deciding.kind} categories={data.categories} counterparties={data.counterparties} onDone={done} /> : null}
      </Dialog>
      <Dialog open={!!paying} onClose={() => setPaying(null)} title="Personele geri öde">
        {paying ? <PayForm item={paying} onDone={done} /> : null}
      </Dialog>
    </>
  );
}

function DocList({ docs, amount }: { docs: Doc[]; amount: string }) {
  if (!docs.length) return <p className="dj-dayend-note"><StatusBadge tone="warning">Belge yok</StatusBadge></p>;
  return (
    <ul className="dj-branch-list">
      {docs.map((d) => {
        const total = d.extracted?.total;
        const mismatch = total && Number(total) !== Number(amount);
        return (
          <li key={d.id} style={{ flexWrap: 'wrap' }}>
            <StatusBadge tone="info">{DOC_TYPE_LABEL[d.docType ?? 'DIGER']}{d.source === 'AUTO' ? (d.confidence !== null && d.confidence >= 80 ? ' (sistem tanıdı)' : ' (sistem tahmini, kontrol edin)') : ''}</StatusBadge>
            <a className="dj-branch-file" href={`/api/belgeler/${d.id}/indir`} download>{d.fileName}</a>
            {d.ocr ? <span className="dj-small muted">{OCR_LABEL[d.ocr] ?? d.ocr}</span> : null}
            {total && !d.extracted?.rejected ? <span className="dj-small">Okunan toplam{d.extracted?.reviewed ? '' : ' (öneri, kontrol edilmedi)'}: <Money value={total} />{mismatch ? <> <StatusBadge tone="warning">Girilen tutarla farklı</StatusBadge></> : null}</span> : null}
            {d.extracted?.documentNo ? <span className="dj-small muted">No: {d.extracted.documentNo}</span> : null}
            {d.duplicateOfId ? <StatusBadge tone="critical">Benzer belge daha önce yüklenmiş</StatusBadge> : null}
          </li>
        );
      })}
    </ul>
  );
}

function DecideForm({ item, kind, categories, counterparties, onDone }: { item: Item; kind: 'approve' | 'reject'; categories: { id: string; name: string }[]; counterparties: Cp[]; onDone: (m: { tone: Tone; title: string }) => Promise<void> }) {
  const [note, setNote] = useState('');
  const [cat, setCat] = useState(item.categoryId);
  const [cp, setCp] = useState(item.counterpartyId ?? '');
  const [docNo, setDocNo] = useState(item.documentNo ?? '');
  const save = useSubmit(async () => {
    const corrections = { ...(cat !== item.categoryId ? { categoryId: cat } : {}), ...((cp || null) !== item.counterpartyId ? { counterpartyId: cp || null } : {}), ...((docNo.trim() || null) !== item.documentNo ? { documentNo: docNo.trim() || null } : {}) };
    if (kind === 'approve') await api(`/sube-onaylari/${item.id}/onayla`, { method: 'POST', json: { ...(note.trim() ? { note: note.trim() } : {}), ...corrections } });
    else await api(`/sube-onaylari/${item.id}/reddet`, { method: 'POST', json: { note: note.trim() } });
    await onDone({ tone: kind === 'approve' ? 'good' : 'info', title: kind === 'approve' ? 'Masraf onaylandı ve deftere yazıldı' : 'Masraf reddedildi' });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p style={{ margin: 0 }}><strong>{item.description}</strong> · {item.branch} · <Money value={item.amount} /></p>
      {kind === 'approve' ? <Field label="Gider başlığı" hint="Şubenin seçtiği başlık yanlışsa düzeltin">{(id) => <SearchSelect id={id} value={cat} onChange={setCat} options={categories} />}</Field> : null}
      {kind === 'approve' ? (
        <>
          <Field label="Cari (tedarikçi)" optional={item.paidFrom !== 'CREDIT'} hint={`${item.paidFrom === 'CREDIT' ? 'Veresiye alım: borcun yazılacağı tedarikçiyi seçin. ' : ''}${item.read?.taxId.value ? `Belgedeki VKN: ${item.read.taxId.value}` : 'Belgede VKN okunmadı'}`}>{(id) => <SearchSelect id={id} value={cp} onChange={setCp} options={[{ id: '', name: 'Cari yok' }, ...counterparties.map((c) => ({ id: c.id, name: c.taxId ? `${c.name} (${c.taxId})` : c.name }))]} placeholder="Cari seçin" />}</Field>
          <Field label="Belge no" optional hint="Cari seçiliyse aynı belge ikinci kez gider olmaz">{(id) => <input id={id} value={docNo} onChange={(e) => setDocNo(e.target.value)} maxLength={40} />}</Field>
        </>
      ) : null}
      <Field label={kind === 'approve' ? 'Not' : 'Red gerekçesi'} optional={kind === 'approve'} hint={kind === 'reject' ? 'Şube personeli bu gerekçeyi görür' : undefined}>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} required={kind === 'reject'} />}</Field>
      {kind === 'approve' ? <p className="muted" style={{ margin: 0 }}>{APPROVE_EFFECT[item.paidFrom] ?? 'Gider olarak yazılır.'}</p> : null}
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant={kind === 'approve' ? 'primary' : 'danger'} type="submit" busy={save.busy} disabled={(kind === 'reject' && note.trim().length < 5) || (kind === 'approve' && item.paidFrom === 'CREDIT' && !cp)}>{kind === 'approve' ? 'Masrafı onayla' : 'Masrafı reddet'}</Button></div>
    </form>
  );
}

function PayForm({ item, onDone }: { item: Item; onDone: (m: { tone: Tone; title: string }) => Promise<void> }) {
  const meta = useMeta();
  const [key] = useState(newKey);
  const accounts = meta.accounts.filter((a) => a.businessId === item.businessId && (a.kind === 'CASH' || a.kind === 'BANK'));
  const [accountId, setAcc] = useState(accounts.length === 1 ? accounts[0].id : '');
  const [amount, setAmount] = useState(item.remaining ? Number(item.remaining).toLocaleString('tr-TR', { minimumFractionDigits: 2 }) : '');
  const [day, setDay] = useState(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }));
  const save = useSubmit(async () => {
    await api(`/sube-onaylari/${item.id}/iade-ode`, { method: 'POST', json: { accountId, amount: normalizeAmount(amount), date: day, idempotencyKey: key } });
    await onDone({ tone: 'good', title: 'Geri ödeme kaydedildi' });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p style={{ margin: 0 }}><strong>{item.employee}</strong> · {item.description} · Kalan <Money value={item.remaining} /></p>
      <Field label="Ödeme hesabı">{(id) => <select id={id} value={accountId} onChange={(e) => setAcc(e.target.value)} required><SelectOptions items={accounts.map((a) => ({ id: a.id, name: a.name }))} placeholder="Hesap seçin" /></select>}</Field>
      <Field label="Tutar" hint="Kalandan az girilirse kısmi ödeme olur">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Ödeme tarihi">{(id) => <input id={id} type="date" value={day} onChange={(e) => setDay(e.target.value)} required />}</Field>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!accountId || !amount.trim() || !day}>Geri ödemeyi kaydet</Button></div>
    </form>
  );
}
