'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, StatusBadge, useConfirm } from '@/components/ui';

interface Leg { journalId: string; type: string; date: string; businessId: string; accountName: string; amount: string; memo: string | null }
interface Cand { out: Leg; in: Leg; reasons: string[]; confidence: 'HIGH' | 'REVIEW'; ambiguous: boolean }
interface Pair { aId: string; bId: string; aBalance: string | null; bBalance: string | null; difference: string | null }
interface Unverified { id: string; date: string; fromBusinessId: string; toBusinessId: string; amount: string; purpose: string | null }
interface View { from: string; to: string; maxDayGap: number; businesses: { id: string; name: string }[]; pairs: Pair[]; unverified: Unverified[]; candidates: Cand[]; canMatch: boolean }

const TYPE: Record<string, string> = { PAYMENT: 'Ödeme', EXPENSE: 'Gider', COLLECTION: 'Tahsilat', SALE: 'Satış' };

export default function IntercoPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
  const { data, error, loading, reload } = useApi<View>(`/grup-ici${qs ? `?${qs}` : ''}`);
  const [matching, setMatching] = useState<Cand | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const name = (id: string) => data?.businesses.find((b) => b.id === id)?.name ?? 'Kapsam dışı işletme';
  const dismiss = useSubmit(async (c: Cand) => {
    await api('/grup-ici/ayir', { method: 'POST', json: { outJournalId: c.out.journalId, inJournalId: c.in.journalId } });
    await reload();
  });
  const askDismiss = async (c: Cand) => {
    const ok = await confirm({
      title: 'Eşleşme değil olarak işaretle',
      confirmLabel: 'Eşleşme değil',
      message: <p style={{ margin: 0 }}>{name(c.out.businessId)} çıkışı ile {name(c.in.businessId)} girişi bir daha birlikte önerilmez. Kayıtlar değişmez.</p>,
      undo: 'Bu işaret ekrandan kaldırılamaz. Gerçekten grup içi transferse Para transferleri ekranından doğrulanmış transfer girip yanlış sınıflanan kayıtları gerekçeyle ters çevirin.',
    });
    if (ok) void dismiss.run(c);
  };

  return (
    <>
      <PageHeader title="Grup içi işlemler" description="İşletmeler arasında giden ve gelen paranın iki tarafta da aynı göründüğünü kontrol edin. Banka ekstresinde ayrı ayrı gelen virmanları eşleştirin." />
      <ProcedureNote>
        <ol>
          <li>Banka ekstreleri aktarıldığında, bir işletmeden çıkan para ödeme veya gider, diğerine giren para tahsilat veya satış olarak kaydedilir. Bu, grup toplamında sahte gelir ve gider yaratır.</li>
          <li>Sistem tutarı aynı, tarihleri en fazla {data?.maxDayGap ?? 3} gün arayla olan çiftleri önerir. Kendiliğinden birleştirmez; siz onaylarsınız.</li>
          <li><strong>Eşleştir</strong> iki kaydı gerekçeli ters kayıtla kaldırır ve grup içi transfer olarak yeniden yazar. Banka bakiyeleri değişmez, gelir ve gider düşer.</li>
          <li>Grup içi cari bakiyelerinde fark sıfır değilse para yolda veya bir taraf eksik girilmiş demektir. Fark gizlenmez.</li>
        </ol>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from || data?.from || ''} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="Bitiş">{(id) => <input id={id} type="date" value={to || data?.to || ''} onChange={(e) => setTo(e.target.value)} />}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {dismiss.error ? <Alert tone="critical" title="İşaretlenemedi">{dismiss.error.message}</Alert> : null}
          <Card title="Eşleştirme önerileri" subtitle={`${date(data.from)} – ${date(data.to)} arasındaki çıkışlar · ${data.candidates.length} öneri`}>
            {!data.candidates.length ? (
              <EmptyState title="Önerilecek çift yok" reason="Bu aralıkta iki işletmenin banka veya kasasında aynı tutarla karşılıklı görünen ödeme ve tahsilat bulunmadı." />
            ) : (
              <ul className="dj-interco-list">
                {data.candidates.map((c) => (
                  <li key={`${c.out.journalId}:${c.in.journalId}`}>
                    <div className="dj-interco-head">
                      <strong><Money value={c.out.amount} /></strong>
                      <span className="row" style={{ gap: 6 }}>
                        <StatusBadge tone={c.confidence === 'HIGH' ? 'good' : 'info'}>{c.confidence === 'HIGH' ? 'Güçlü öneri' : 'Kontrol edin'}</StatusBadge>
                        {c.ambiguous ? <StatusBadge tone="warning">Birden fazla aday</StatusBadge> : null}
                      </span>
                    </div>
                    <div className="dj-interco-legs">
                      {([['Gönderen', c.out], ['Alan', c.in]] as [string, Leg][]).map(([label, leg]) => {
                        return (
                          <div key={label}>
                            <span className="muted">{label}</span>
                            <span><strong>{name(leg.businessId)}</strong> · {leg.accountName}</span>
                            <span>{date(leg.date)} · {TYPE[leg.type] ?? leg.type} olarak kayıtlı · <Link href={`/hareketler/${leg.journalId}`}>Kaydı aç</Link></span>
                            {leg.memo ? <span className="muted dj-interco-memo">{leg.memo}</span> : null}
                          </div>
                        );
                      })}
                    </div>
                    <p className="dj-dayend-note muted">Neden: {c.reasons.join(' · ')}</p>
                    <div className="row" style={{ gap: 8 }}>
                      {data.canMatch ? <Button size="sm" variant="primary" onClick={() => setMatching(c)}>Eşleştir</Button> : <span className="muted dj-dayend-note">Eşleştirmek için onay izni gerekir.</span>}
                      <Button size="sm" busy={dismiss.busy} onClick={() => void askDismiss(c)}>Eşleşme değil</Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Grup içi cari bakiyeleri" subtitle={`${date(data.to)} itibarıyla anlık bakiye. İki tarafın toplamı sıfır olmalı.`}>
            {!data.pairs.length ? (
              <EmptyState title="Grup içi bakiye yok" reason="İşletmeler arasında kayıtlı transfer bulunmuyor." action={<Link className="dj-btn" href="/transferler">Para transferi yap</Link>} />
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>İşletme</th><th className="num">Grup içi cari bakiyesi</th><th className="num">Fark</th><th>Durum</th></tr></thead>
                  <tbody>
                    {data.pairs.map((p) => (
                      <tr key={`${p.aId}:${p.bId}`}>
                        <td><div className="dj-stack-cell"><span>{name(p.aId)}</span><span>{name(p.bId)}</span></div></td>
                        <td className="num"><div className="dj-stack-cell">{[p.aBalance, p.bBalance].map((v, i) => <span key={i}>{v === null ? <span className="muted">Kapsam dışı</span> : <Money value={v} />}</span>)}</div></td>
                        <td className="num">{p.difference === null ? '—' : <strong><Money value={p.difference} /></strong>}</td>
                        <td>{p.difference === null ? <StatusBadge tone="neutral">Karşılaştırılamaz</StatusBadge> : p.difference === '0.00' ? <StatusBadge tone="good">Tutarlı</StatusBadge> : <StatusBadge tone="warning">Fark var</StatusBadge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="dj-dayend-note muted" style={{ marginTop: 8 }}>Artı bakiye: işletmenin karşı taraftan alacağı. Eksi bakiye: karşı tarafa borcu. Fark, yolda olan para veya bir tarafta eksik kayıt anlamına gelir.</p>
          </Card>

          <Card title="Doğrulama bekleyen transferler" subtitle={data.unverified.length ? `${data.unverified.length} transfer` : 'Bekleyen yok'} actions={data.unverified.length ? <Link className="dj-btn" href="/transferler">Transferleri doğrula</Link> : null}>
            {data.unverified.length ? (
              <ul className="dj-check-list">
                {data.unverified.map((u) => (
                  <li key={u.id} data-open>
                    <span aria-hidden className="dj-check-icon">!</span>
                    <span className="dj-check-label">{date(u.date)} · {name(u.fromBusinessId)} → {name(u.toBusinessId)}{u.purpose ? <span className="muted"> · {u.purpose}</span> : null}</span>
                    <span className="num"><Money value={u.amount} /></span>
                  </li>
                ))}
              </ul>
            ) : <p className="muted" style={{ margin: 0 }}>Elle girilen işletmeler arası transferlerin hepsi doğrulanmış.</p>}
          </Card>
        </div>
      ) : null}
      {matching ? <MatchDialog c={matching} name={name} onClose={() => setMatching(null)} onDone={() => { setMatching(null); void reload(); }} /> : null}
      {confirmEl}
    </>
  );
}

function MatchDialog({ c, name, onClose, onDone }: { c: Cand; name: (id: string) => string; onClose: () => void; onDone: () => void }) {
  const [purpose, setPurpose] = useState('');
  const [key] = useState(newKey());
  const s = useSubmit(async () => {
    await api('/grup-ici/eslestir', { method: 'POST', json: { outJournalId: c.out.journalId, inJournalId: c.in.journalId, purpose, idempotencyKey: key } });
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title="Grup içi transfer olarak eşleştir">
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void s.run(); }}>
        <p style={{ margin: 0 }}>
          <strong>{name(c.out.businessId)}</strong> çıkışı ({date(c.out.date)}, {TYPE[c.out.type]}) ve <strong>{name(c.in.businessId)}</strong> girişi ({date(c.in.date)}, {TYPE[c.in.type]}) aynı para olarak birleştirilecek: <strong><Money value={c.out.amount} /></strong>.
        </p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          <li>İki kayıt kendi tarihinde gerekçeli ters kayıtla kaldırılır. {TYPE[c.out.type]} ve {TYPE[c.in.type]} rakamlardan düşer.</li>
          <li>Her taraf kendi gününde grup içi transfer olarak yazılır. Banka bakiyeleri değişmez.</li>
          <li>Kilitli bir aya düşüyorsa işlem yapılmaz.</li>
        </ul>
        <Field label="Açıklama" hint="Ör. Nisan fon aktarımı. Ters kayıtların gerekçesine yazılır.">{(id) => <input id={id} value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={200} required />}</Field>
        {s.error ? <Alert tone="critical" title="Eşleştirilemedi">{s.error.message}</Alert> : null}
        <p className="muted dj-dayend-note" style={{ margin: 0 }}>Geri alma: oluşan transfer kayıtları hareket ayrıntısından gerekçeyle ters çevrilebilir; ilk kayıtlar yeniden girilir.</p>
        <div className="row"><Button variant="primary" type="submit" busy={s.busy} disabled={purpose.trim().length < 3}>Transfer olarak eşleştir</Button><Button type="button" onClick={onClose}>Vazgeç</Button></div>
      </form>
    </Dialog>
  );
}
