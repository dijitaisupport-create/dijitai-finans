'use client';
/**
 * Paket 09.23 — Personel › Giriş kartları: kişisel QR kart üretme ve yazdırma, kayıp/iptal, PIN sıfırlama, kilit açma,
 * yetkili şube cihazları ve giriş istatistikleri. Belirteç ve etkinleştirme kodları yalnız üretim anında gösterilir.
 */
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date, dateTime, todayTr } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, Segmented, StatusBadge, trMatch, useConfirm, type Tone } from '@/components/ui';
import { CardPrintSheet, type PrintableCard } from '@/components/staff-card-print';

interface CardInfo { id: string; cardNo: string; status: string; statusLabel: string; needsActivation: boolean; activationExpired: boolean; lockedUntil: string | null; lastUsedAt: string | null; useCount: number; issuedAt: string; revokedAt: string | null }
interface Person { employeeId: string; name: string; branchId: string | null; branchName: string | null; jobRole: string | null; eligible: 'OK' | 'NEEDS_ACCOUNT' | 'NO_BRANCH' | 'NOT_BRANCH_STAFF' | 'ACCOUNT_DISABLED'; card: CardInfo | null; previousCards: number }
interface Device { id: string; branchId: string; branchName: string; label: string; platform: string | null; status: 'ACTIVE' | 'PAIRING' | 'PAIR_EXPIRED' | 'REVOKED'; pairExpiresAt: string | null; pairedAt: string | null; lastSeenAt: string | null; revokedAt: string | null }
interface ListResp { people: Person[]; branches: { id: string; name: string; cardShiftOnly: boolean; devices: number }[]; devices: Device[]; canManage: boolean; summary: { active: number; awaitingActivation: number; locked: number; withoutCard: number; needsAccount: number } }
interface IssueResp { issued: (PrintableCard & { employeeId: string; replaced: boolean })[]; skipped: { employeeId: string; name: string | null; reason: string }[] }

type View = 'kartlar' | 'cihazlar' | 'istatistik';
const ELIGIBLE: Record<Person['eligible'], string> = { OK: '', NEEDS_ACCOUNT: 'Sistem hesabı yok', NO_BRANCH: 'Ana şube yok', NOT_BRANCH_STAFF: 'Merkez hesabı (kart verilmez)', ACCOUNT_DISABLED: 'Hesap kapalı' };

function cardState(c: CardInfo | null): { tone: Tone; label: string } {
  if (!c) return { tone: 'neutral', label: 'Kart yok' };
  if (c.status !== 'ACTIVE') return { tone: c.status === 'LOST' ? 'critical' : 'neutral', label: c.statusLabel };
  if (c.lockedUntil) return { tone: 'critical', label: 'Kilitli' };
  if (c.needsActivation) return { tone: 'warning', label: c.activationExpired ? 'Kodun süresi doldu' : 'Etkinleştirilmedi' };
  return { tone: 'good', label: 'Etkin' };
}

export default function LoginCardsPage() {
  const params = useSearchParams();
  const [view, setView] = useState<View>((params.get('g') as View) || 'kartlar');
  const list = useApi<ListResp>('/giris-kartlari');
  return (
    <>
      <PageHeader title="Giriş kartları" description="Şube personeli kişisel QR kartını şubedeki yetkili cihazda okutup kısa PIN’iyle giriş yapar. Kart, kullanıcı adı ve uzun parola gerektirmez." />
      <div className="dj-seg-scroll" style={{ marginBottom: 'var(--dj-space-4)' }}>
        <Segmented label="Bölüm" value={view} onChange={setView} options={[{ value: 'kartlar', label: 'Kartlar' }, { value: 'cihazlar', label: 'Şube cihazları' }, { value: 'istatistik', label: 'Giriş istatistikleri' }]} />
      </div>
      {list.loading && !list.data ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : list.data ? (
        view === 'kartlar' ? <CardsView data={list.data} reload={list.reload} focus={params.get('p')} /> : view === 'cihazlar' ? <DevicesView data={list.data} reload={list.reload} /> : <StatsView branches={list.data.branches} />
      ) : null}
    </>
  );
}

// ------------------------------------------------------------ kartlar

function CardsView({ data, reload, focus }: { data: ListResp; reload: () => void; focus: string | null }) {
  const [q, setQ] = useState('');
  const [branch, setBranch] = useState('');
  const [status, setStatus] = useState('');
  const [sel, setSel] = useState<string[]>(focus ? [focus] : []);
  const [createAccount, setCreateAccount] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const [result, setResult] = useState<IssueResp | null>(null);
  const [printing, setPrinting] = useState<{ cards: PrintableCard[]; mode: 'cards' | 'slips' } | null>(null);
  const [reset, setReset] = useState<PrintableCard | null>(null);
  const [confirmUi, confirm] = useConfirm();

  const rows = useMemo(
    () =>
      data.people.filter((p) => {
        if (q && !trMatch(`${p.name} ${p.jobRole ?? ''} ${p.card?.cardNo ?? ''}`, q)) return false;
        if (branch && p.branchId !== branch) return false;
        const st = cardState(p.card).label;
        if (status === 'none' && p.card?.status === 'ACTIVE') return false;
        if (status === 'active' && st !== 'Etkin') return false;
        if (status === 'waiting' && !p.card?.needsActivation) return false;
        if (status === 'locked' && !p.card?.lockedUntil) return false;
        return true;
      }),
    [data.people, q, branch, status],
  );
  const selectable = (p: Person) => data.canManage && (p.eligible === 'OK' || p.eligible === 'NEEDS_ACCOUNT');
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const allVisible = rows.filter(selectable).map((p) => p.employeeId);
  const needsAccountSelected = sel.some((id) => data.people.find((p) => p.employeeId === id)?.eligible === 'NEEDS_ACCOUNT');
  const replacing = sel.filter((id) => data.people.find((p) => p.employeeId === id)?.card?.status === 'ACTIVE').length;

  async function issue() {
    if (busy || !sel.length) return;
    if (replacing && !(await confirm({ title: 'Kartlar yenilensin mi?', message: `${replacing} kişinin etkin kartı “yenisiyle değiştirildi” olacak ve o kartlarla açık oturumlar hemen kapanacak.`, undo: 'Eski kart geri açılmaz; gerekirse yeni kart üretilir.', confirmLabel: 'Yeni kart üret' }))) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<IssueResp>('/giris-kartlari/uret', { method: 'POST', json: { employeeIds: sel, createAccount } });
      setResult(r);
      setSel([]);
      reload();
    } catch (e) {
      setMsg({ tone: 'critical', title: 'Kart üretilemedi', text: e instanceof ApiError ? e.message : 'Tekrar deneyin' });
    } finally {
      setBusy(false);
    }
  }

  async function act(p: Person, kind: 'lost' | 'revoke' | 'unlock' | 'reset') {
    const c = p.card!;
    if (kind === 'lost' || kind === 'revoke') {
      if (!(await confirm({ title: kind === 'lost' ? 'Kart kayıp bildirilsin mi?' : 'Kart iptal edilsin mi?', message: `${p.name} (${c.cardNo}) kartıyla artık giriş yapılamaz; bu kartla açık oturumlar hemen kapanır.`, undo: 'İptal geri alınmaz. Gerekirse yeni kart üretin.', confirmLabel: kind === 'lost' ? 'Kayıp bildir' : 'Kartı iptal et', danger: true }))) return;
    }
    if (kind === 'reset' && !(await confirm({ title: 'PIN sıfırlansın mı?', message: `${p.name} mevcut PIN’iyle giremez; yeni etkinleştirme koduyla kendi PIN’ini yeniden belirler.`, undo: 'Yeni kodu personele ayrı kâğıtla verin.', confirmLabel: 'PIN’i sıfırla' }))) return;
    try {
      if (kind === 'lost' || kind === 'revoke') await api(`/giris-kartlari/${c.id}/iptal`, { method: 'POST', json: { status: kind === 'lost' ? 'LOST' : 'REVOKED' } });
      if (kind === 'unlock') await api(`/giris-kartlari/${c.id}/kilidi-ac`, { method: 'POST' });
      if (kind === 'reset') {
        const r = await api<{ cardNo: string; name: string; activationCode: string; activationExpiresAt: string }>(`/giris-kartlari/${c.id}/pin-sifirla`, { method: 'POST' });
        setReset({ cardId: c.id, name: r.name, cardNo: r.cardNo, branchName: p.branchName, jobRole: p.jobRole, url: '', path: '', activationCode: r.activationCode, activationExpiresAt: r.activationExpiresAt });
      }
      setMsg({ tone: 'good', title: kind === 'lost' ? 'Kart kayıp bildirildi' : kind === 'revoke' ? 'Kart iptal edildi' : kind === 'unlock' ? 'Kilit açıldı' : 'PIN sıfırlandı' });
      reload();
    } catch (e) {
      setMsg({ tone: 'critical', title: 'Yapılamadı', text: e instanceof ApiError ? e.message : 'Tekrar deneyin' });
    }
  }

  const done = useCallback(() => setPrinting(null), []);

  return (
    <div className="stack">
      {confirmUi}
      <div className="dj-plan-grid" data-compact="">
        <div className="dj-plan-cell"><span className="dj-plan-label">Etkin kart</span><span className="dj-plan-value">{data.summary.active}</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Etkinleştirme bekleyen</span><span className="dj-plan-value">{data.summary.awaitingActivation}</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Kilitli</span><span className="dj-plan-value">{data.summary.locked}</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Kartı olmayan personel</span><span className="dj-plan-value">{data.summary.withoutCard}</span></div>
      </div>
      <ProcedureNote title="Kart nasıl çalışır?">
        <ol className="dj-steps">
          <li>Personeli seçip “Kart üret” deyin. Kartları ve etkinleştirme kâğıtlarını <b>ayrı ayrı</b> yazdırın.</li>
          <li>Şubede bir tableti veya telefonu “Şube cihazları” bölümünden yetkili cihaz yapın.</li>
          <li>Personel kartını o cihazda okutur, ilk girişte kâğıttaki kodu girip kendi PIN’ini belirler. Sonraki girişler kart + PIN’dir.</li>
          <li>Kart başka cihazda veya PIN olmadan işe yaramaz. 5 hatalı PIN’de kart 15 dakika kilitlenir.</li>
        </ol>
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      {!data.canManage ? <Alert tone="info" title="Yalnız görüntüleme">Kart üretmek ve yönetmek için kullanıcı yönetimi izni gerekir.</Alert> : null}
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Personel ara">{(id) => <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ad, görev veya kart no" />}</Field>
        <Field label="Şube">{(id) => (
          <select id={id} value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">Tüm şubeler</option>
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}</Field>
        <Field label="Kart durumu">{(id) => (
          <select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tümü</option>
            <option value="none">Etkin kartı yok</option>
            <option value="active">Etkin</option>
            <option value="waiting">Etkinleştirme bekleyen</option>
            <option value="locked">Kilitli</option>
          </select>
        )}</Field>
      </form>
      {data.canManage ? (
        <div className="dj-bulkbar" role="region" aria-label="Seçilenler">
          <span><b>{sel.length}</b> personel seçildi</span>
          {needsAccountSelected ? (
            <label className="dj-check"><input type="checkbox" checked={createAccount} onChange={(e) => setCreateAccount(e.target.checked)} /> Hesabı olmayanlara yalnız kartla giriş yapabilen şube personeli hesabı aç</label>
          ) : null}
          <Button variant="primary" onClick={issue} busy={busy} disabled={!sel.length}>Seçilenler için kart üret</Button>
          {sel.length ? <Button variant="ghost" onClick={() => setSel([])}>Seçimi temizle</Button> : null}
        </div>
      ) : null}
      {rows.length ? (
        <div className="dj-table-wrap">
          <table className="dj-table dj-cards-table">
            <thead>
              <tr>
                <th scope="col" className="dj-col-check">
                  {data.canManage ? <input type="checkbox" aria-label="Görünen tüm uygun personeli seç" checked={allVisible.length > 0 && allVisible.every((id) => sel.includes(id))} onChange={(e) => setSel(e.target.checked ? [...new Set([...sel, ...allVisible])] : sel.filter((id) => !allVisible.includes(id)))} /> : null}
                </th>
                <th scope="col">Personel</th>
                <th scope="col">Şube</th>
                <th scope="col">Kart</th>
                <th scope="col">Durum</th>
                <th scope="col">Son giriş</th>
                <th scope="col"><span className="visually-hidden">Eylemler</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const st = cardState(p.card);
                const active = p.card?.status === 'ACTIVE';
                return (
                  <tr key={p.employeeId} data-focus={focus === p.employeeId ? 'true' : undefined}>
                    <td className="dj-col-check">{selectable(p) ? <input type="checkbox" aria-label={`${p.name} seç`} checked={sel.includes(p.employeeId)} onChange={() => toggle(p.employeeId)} /> : null}</td>
                    <td><strong>{p.name}</strong>{p.jobRole ? <div className="dj-small muted">{p.jobRole}</div> : null}{p.eligible !== 'OK' ? <div className="dj-small muted">{ELIGIBLE[p.eligible]}</div> : null}</td>
                    <td>{p.branchName ?? '—'}</td>
                    <td className="dj-nowrap">{p.card ? p.card.cardNo : '—'}{p.previousCards ? <div className="dj-small muted">{p.previousCards} eski kart</div> : null}</td>
                    <td><StatusBadge tone={st.tone}>{st.label}</StatusBadge></td>
                    <td className="dj-nowrap">{p.card?.lastUsedAt ? dateTime(p.card.lastUsedAt) : '—'}</td>
                    <td>
                      {data.canManage && active ? (
                        <div className="dj-row-actions">
                          {p.card!.lockedUntil ? <Button size="sm" onClick={() => act(p, 'unlock')}>Kilidi aç</Button> : null}
                          <Button size="sm" onClick={() => act(p, 'reset')}>PIN’i sıfırla</Button>
                          <Button size="sm" onClick={() => act(p, 'lost')}>Kayıp bildir</Button>
                          <Button size="sm" variant="ghost" onClick={() => act(p, 'revoke')}>İptal et</Button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState title={data.people.length ? 'Filtreye uyan personel yok' : 'Personel kaydı yok'} reason={data.people.length ? 'Aramayı veya filtreleri değiştirin.' : 'Önce Personel ve maaş ekranından personel kartlarını oluşturun.'} />
      )}

      <Dialog open={!!result} onClose={() => setResult(null)} title="Kartlar üretildi">
        {result ? (
          <div className="stack">
            {result.issued.length ? (
              <Alert tone="warning" title="Kartları ve kodları şimdi yazdırın">Güvenlik için QR kodlar ve etkinleştirme kodları <b>yalnız şimdi</b> gösterilir. Bu pencere kapanınca yeniden yazdırmak için yeni kart üretmek gerekir.</Alert>
            ) : null}
            <p style={{ margin: 0 }}><b>{result.issued.length}</b> kart üretildi{result.issued.some((x) => x.replaced) ? ` (${result.issued.filter((x) => x.replaced).length} eski kart değiştirildi)` : ''}.</p>
            {result.skipped.length ? (
              <Alert tone="info" title={`${result.skipped.length} kişiye kart üretilmedi`}>
                <ul className="dj-plain-list">{result.skipped.map((s) => <li key={s.employeeId}>{s.name ?? 'Bilinmeyen'}: {s.reason}</li>)}</ul>
              </Alert>
            ) : null}
            {result.issued.length ? (
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <Button variant="primary" onClick={() => setPrinting({ cards: result.issued, mode: 'cards' })}>Kartları yazdır</Button>
                <Button onClick={() => setPrinting({ cards: result.issued, mode: 'slips' })}>Etkinleştirme kâğıtlarını yazdır</Button>
              </div>
            ) : null}
            <Button variant="ghost" onClick={() => setResult(null)}>Kapat</Button>
          </div>
        ) : null}
      </Dialog>
      <Dialog open={!!reset} onClose={() => setReset(null)} title="Yeni etkinleştirme kodu">
        {reset ? (
          <div className="stack">
            <p style={{ margin: 0 }}>{reset.name} · {reset.cardNo}</p>
            <p className="dj-slip-code" aria-label={`Kod ${reset.activationCode!.split('').join(' ')}`}>{reset.activationCode!.slice(0, 3)} {reset.activationCode!.slice(3)}</p>
            <p className="dj-small muted">Son kullanma {date(reset.activationExpiresAt!)}. Kod yalnız şimdi gösterilir; personele ayrı kâğıtla verin.</p>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Button variant="primary" onClick={() => setPrinting({ cards: [reset], mode: 'slips' })}>Kâğıdı yazdır</Button>
              <Button onClick={() => setReset(null)}>Kapat</Button>
            </div>
          </div>
        ) : null}
      </Dialog>
      {printing ? <CardPrintSheet cards={printing.cards} mode={printing.mode} onDone={done} /> : null}
    </div>
  );
}

// ------------------------------------------------------------ cihazlar

const DEVICE_STATE: Record<Device['status'], { tone: Tone; label: string }> = {
  ACTIVE: { tone: 'good', label: 'Yetkili' },
  PAIRING: { tone: 'warning', label: 'Eşleştirme bekliyor' },
  PAIR_EXPIRED: { tone: 'neutral', label: 'Eşleştirme süresi doldu' },
  REVOKED: { tone: 'critical', label: 'Yetkisi kaldırıldı' },
};

function DevicesView({ data, reload }: { data: ListResp; reload: () => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  const [pair, setPair] = useState<{ branchName: string; label: string; url: string; path: string; expiresAt: string } | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const [confirmUi, confirm] = useConfirm();
  async function revoke(d: Device) {
    if (!(await confirm({ title: 'Cihaz yetkisi kaldırılsın mı?', message: `${d.branchName} · ${d.label} cihazında kartla giriş kapanır ve bu cihazda açık oturumlar hemen sonlanır.`, undo: 'Gerekirse yeni cihaz olarak yeniden eklenir.', confirmLabel: 'Yetkiyi kaldır', danger: true }))) return;
    try { await api(`/sube-cihazlari/${d.id}/iptal`, { method: 'POST' }); setMsg({ tone: 'good', title: 'Cihaz yetkisi kaldırıldı' }); reload(); }
    catch (e) { setMsg({ tone: 'critical', title: 'Yapılamadı', text: e instanceof ApiError ? e.message : undefined }); }
  }
  async function repair(d: Device) {
    if (d.status === 'ACTIVE' && !(await confirm({ title: 'Yeniden eşleştirilsin mi?', message: 'Cihazın mevcut yetkisi hemen düşer; yeni bağlantı 15 dakika geçerlidir.', undo: 'Yeni bağlantıyı cihazda açarak yetkiyi geri verirsiniz.', confirmLabel: 'Yeni bağlantı üret' }))) return;
    try { setPair(await api(`/sube-cihazlari/${d.id}/yeniden-eslestir`, { method: 'POST' })); reload(); }
    catch (e) { setMsg({ tone: 'critical', title: 'Yapılamadı', text: e instanceof ApiError ? e.message : undefined }); }
  }
  async function policy(branchId: string, v: boolean) {
    try { await api(`/sube-ayarlari/${branchId}/kart-politikasi`, { method: 'PUT', json: { cardShiftOnly: v } }); reload(); }
    catch (e) { setMsg({ tone: 'critical', title: 'Kaydedilemedi', text: e instanceof ApiError ? e.message : undefined }); }
  }
  return (
    <div className="stack">
      {confirmUi}
      <ProcedureNote title="Yetkili şube cihazı nedir?">
        Şubede ortak kullanılan tablet veya telefondur. Kişisel kartlar yalnız bu cihazlarda çalışır. Cihazı eklemek için “Cihaz ekle” deyin ve çıkan QR kodu <b>15 dakika içinde</b> o cihazın kamerasıyla okutun. Cihazda ayrıca parola ile ve geçiş anahtarıyla giriş yapılabilir; şube QR bağlantısı gerekmez.
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      {data.branches.length ? data.branches.map((b) => {
        const ds = data.devices.filter((d) => d.branchId === b.id);
        return (
          <Card key={b.id} title={b.name} subtitle={`${ds.filter((d) => d.status === 'ACTIVE').length} yetkili cihaz`} actions={data.canManage ? <Button size="sm" variant="primary" onClick={() => setAdding(b.id)}>Cihaz ekle</Button> : null}>
            <div className="stack">
              <label className="dj-check">
                <input type="checkbox" checked={b.cardShiftOnly} disabled={!data.canManage} onChange={(e) => void policy(b.id, e.target.checked)} />
                Kartla giriş yalnız yayımlanmış vardiya saatinde açık olsun (60 dk önce – 60 dk sonra)
              </label>
              {ds.length ? (
                <ul className="dj-list" aria-label={`${b.name} cihazları`}>
                  {ds.map((d) => (
                    <li key={d.id} className="dj-list-row">
                      <div>
                        <strong>{d.label}</strong> <StatusBadge tone={DEVICE_STATE[d.status].tone}>{DEVICE_STATE[d.status].label}</StatusBadge>
                        <div className="dj-small muted">{d.platform ? `${d.platform} · ` : ''}{d.pairedAt ? `eşleşti ${dateTime(d.pairedAt)}` : 'henüz eşleşmedi'}{d.lastSeenAt ? ` · son kullanım ${dateTime(d.lastSeenAt)}` : ''}</div>
                      </div>
                      {data.canManage && d.status !== 'REVOKED' ? (
                        <div className="dj-row-actions">
                          <Button size="sm" onClick={() => repair(d)}>{d.status === 'ACTIVE' ? 'Yeniden eşleştir' : 'Yeni bağlantı'}</Button>
                          <Button size="sm" variant="ghost" onClick={() => revoke(d)}>Yetkiyi kaldır</Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : <p className="muted dj-small">Bu şubede yetkili cihaz yok. Kartla giriş için en az bir cihaz ekleyin.</p>}
            </div>
          </Card>
        );
      }) : <EmptyState title="Şube yok" reason="Kapsamınızda etkin şube bulunmuyor." />}
      <Dialog open={!!adding} onClose={() => setAdding(null)} title="Cihaz ekle">
        {adding ? <AddDevice branchId={adding} onDone={(r) => { setAdding(null); setPair(r); reload(); }} /> : null}
      </Dialog>
      <Dialog open={!!pair} onClose={() => setPair(null)} title="Cihazı eşleştir">
        {pair ? <PairQr pair={pair} onClose={() => { setPair(null); reload(); }} /> : null}
      </Dialog>
    </div>
  );
}

function AddDevice({ branchId, onDone }: { branchId: string; onDone: (r: { branchName: string; label: string; url: string; path: string; expiresAt: string }) => void }) {
  const [label, setLabel] = useState('Kasa tableti');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try { onDone(await api('/sube-cihazlari', { method: 'POST', json: { branchId, label } })); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'Tekrar deneyin'); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="stack" noValidate>
      <Field label="Cihazın adı" required hint="Örn. Kasa tableti, Bar telefonu">{(id) => <input id={id} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />}</Field>
      {err ? <Alert tone="critical" title="Eklenemedi">{err}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={busy} disabled={label.trim().length < 2}>Eşleştirme bağlantısı üret</Button></div>
    </form>
  );
}

function PairQr({ pair, onClose }: { pair: { branchName: string; label: string; url: string; path: string; expiresAt: string }; onClose: () => void }) {
  const [img, setImg] = useState<string | null>(null);
  const [left, setLeft] = useState(() => Math.max(0, Math.round((new Date(pair.expiresAt).getTime() - Date.now()) / 1000)));
  const full = pair.url.startsWith('http') ? pair.url : typeof window !== 'undefined' ? `${window.location.origin}${pair.path}` : pair.path;
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(full, { margin: 1, width: 360, errorCorrectionLevel: 'M' }).then((d) => alive && setImg(d), () => alive && setImg(null));
    const t = window.setInterval(() => setLeft(Math.max(0, Math.round((new Date(pair.expiresAt).getTime() - Date.now()) / 1000))), 1000);
    return () => { alive = false; window.clearInterval(t); };
  }, [full, pair.expiresAt]);
  return (
    <div className="stack">
      <p style={{ margin: 0 }}><b>{pair.label}</b> · {pair.branchName}</p>
      {left > 0 ? (
        <>
          <div className="dj-qr">
            {/* eslint-disable-next-line @next/next/no-img-element -- tarayıcıda üretilen data: QR */}
            {img ? <img src={img} alt="Cihaz eşleştirme QR kodu" /> : <Loading label="QR kod hazırlanıyor…" />}
          </div>
          <p className="dj-small muted" role="timer" aria-live="off">Bu kodu şube cihazının kamerasıyla okutun. Kalan süre {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}. Bağlantı bir kez kullanılır.</p>
          <Button size="sm" onClick={() => void navigator.clipboard?.writeText(full)}>Bağlantıyı kopyala</Button>
        </>
      ) : <Alert tone="warning" title="Süre doldu">Bu bağlantı artık kullanılamaz. Cihaz listesinden “Yeni bağlantı” ile tekrar üretin.</Alert>}
      <Button variant="ghost" onClick={onClose}>Kapat</Button>
    </div>
  );
}

// ------------------------------------------------------------ istatistikler

interface Stats {
  from: string; to: string;
  total: { ok: number; fail: number };
  quickShare: number | null;
  lockouts: number;
  byMethod: { method: string; label: string; ok: number; fail: number; failRate: number | null; medianMs: number | null; timed: number }[];
  failReasons: { reason: string; label: string; count: number }[];
  byBranch: { branchId: string; branchName: string; ok: number; fail: number; card: number; passkey: number; password: number; outsideShift: number }[];
  byDay: { day: string; CARD: number; PASSKEY: number; PASSWORD: number }[];
  cards: Record<string, number>;
  recent: { at: string; methodLabel: string; result: 'OK' | 'FAIL'; reason: string | null; name: string | null; branchName: string | null; device: string | null; withinShift: boolean | null }[];
}
const pctTr = (v: number | null) => (v == null ? '—' : `%${(v * 100).toLocaleString('tr-TR', { maximumFractionDigits: 0 })}`);
const secTr = (ms: number | null) => (ms == null ? '—' : `${(ms / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sn`);

function StatsView({ branches }: { branches: { id: string; name: string }[] }) {
  const today = todayTr();
  const [from, setFrom] = useState(() => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 29); return d.toISOString().slice(0, 10); });
  const [to, setTo] = useState(today);
  const [branch, setBranch] = useState('');
  const qs = new URLSearchParams({ from, to, ...(branch ? { branchId: branch } : {}) });
  const s = useApi<Stats>(from && to ? `/giris-istatistikleri?${qs}` : null);
  const d = s.data;
  return (
    <div className="stack">
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="Bitiş">{(id) => <input id={id} type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />}</Field>
        <Field label="Şube">{(id) => (
          <select id={id} value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">Tüm şubeler</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}</Field>
      </form>
      {s.loading && !d ? <Loading /> : s.error ? <ErrorState error={s.error} onRetry={s.reload} /> : d ? (
        <>
          <div className="dj-plan-grid" data-compact="" aria-label="Giriş özeti">
            <div className="dj-plan-cell"><span className="dj-plan-label">Başarılı giriş</span><span className="dj-plan-value">{d.total.ok.toLocaleString('tr-TR')}</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Parolasız giriş payı</span><span className="dj-plan-value">{pctTr(d.quickShare)}</span><span className="dj-small muted">Kart + geçiş anahtarı</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Kartla giriş süresi (ortanca)</span><span className="dj-plan-value">{secTr(d.byMethod.find((m) => m.method === 'CARD')?.medianMs ?? null)}</span><span className="dj-small muted">Kart okutma ekranından girişe</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Başarısız deneme</span><span className="dj-plan-value">{d.total.fail.toLocaleString('tr-TR')}</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Kart kilitlenmesi</span><span className="dj-plan-value">{d.lockouts}</span></div>
          </div>
          {d.total.ok + d.total.fail === 0 ? <EmptyState title="Bu aralıkta giriş kaydı yok" reason="Giriş istatistikleri bu sürümden itibaren tutulur. Önceki girişler sayılmaz." /> : (
            <>
              <Card title="Giriş yöntemine göre">
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th scope="col">Yöntem</th><th scope="col" className="num">Başarılı</th><th scope="col" className="num">Başarısız</th><th scope="col" className="num">Hata oranı</th><th scope="col" className="num">Ortanca süre</th></tr></thead>
                    <tbody>{d.byMethod.map((m) => <tr key={m.method}><td>{m.label}</td><td className="num">{m.ok}</td><td className="num">{m.fail}</td><td className="num">{pctTr(m.failRate)}</td><td className="num">{secTr(m.medianMs)}{m.timed ? <span className="dj-small muted"> ({m.timed} ölçüm)</span> : null}</td></tr>)}</tbody>
                  </table>
                </div>
              </Card>
              <Card title="Şubeye göre" subtitle="Vardiya dışı: yayımlanmış vardiyası olan günde pencere dışında kartla giriş">
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th scope="col">Şube</th><th scope="col" className="num">Kart</th><th scope="col" className="num">Geçiş anahtarı</th><th scope="col" className="num">Parola</th><th scope="col" className="num">Başarısız</th><th scope="col" className="num">Vardiya dışı</th></tr></thead>
                    <tbody>{d.byBranch.length ? d.byBranch.map((b) => <tr key={b.branchId}><td>{b.branchName}</td><td className="num">{b.card}</td><td className="num">{b.passkey}</td><td className="num">{b.password}</td><td className="num">{b.fail}</td><td className="num">{b.outsideShift}</td></tr>) : <tr><td colSpan={6} className="muted">Şubeye bağlı giriş yok</td></tr>}</tbody>
                  </table>
                </div>
              </Card>
              {d.failReasons.length ? (
                <Card title="Başarısız denemelerin nedeni">
                  <ul className="dj-list">{d.failReasons.map((r) => <li key={r.reason} className="dj-list-row"><span>{r.label}</span><b>{r.count}</b></li>)}</ul>
                </Card>
              ) : null}
              <Card title="Son girişler" subtitle="En yeni 50 kayıt. IP adresi, PIN ve kart bilgisi tutulmaz.">
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th scope="col">Zaman</th><th scope="col">Kişi</th><th scope="col">Yöntem</th><th scope="col">Şube / cihaz</th><th scope="col">Sonuç</th></tr></thead>
                    <tbody>{d.recent.map((r, i) => (
                      <tr key={i}>
                        <td className="dj-nowrap">{dateTime(r.at)}</td>
                        <td>{r.name ?? '—'}</td>
                        <td>{r.methodLabel}</td>
                        <td>{r.branchName ?? 'Merkez'}{r.device ? <div className="dj-small muted">{r.device}</div> : null}</td>
                        <td>{r.result === 'OK' ? <StatusBadge tone="good">Başarılı{r.withinShift === false ? ' · vardiya dışı' : ''}</StatusBadge> : <StatusBadge tone="critical">{r.reason ?? 'Başarısız'}</StatusBadge>}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
