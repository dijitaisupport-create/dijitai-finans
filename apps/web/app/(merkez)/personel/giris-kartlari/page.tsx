'use client';
/**
 * Paket 09.23 — Personel › Hızlı giriş: kişisel QR kart (üret, yazdır, askıya al, iptal, yenile, PIN sıfırla, kilit aç,
 * oturumları kapat), yetkili şube cihazları, şube ayarları (özellik anahtarı, vardiya kısıtı, kilit süreleri) ve
 * Giriş hareketleri. Kart içeriği ve etkinleştirme kodu yalnız üretim anında bu ekranın belleğindedir.
 * Yalnız merkez yöneticisi; şube yöneticisi bu ekranı görmez, patron hiç görmez. Dışa aktarım yoktur.
 */
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, Segmented, StatusBadge, trMatch, useConfirm, type Tone } from '@/components/ui';
import { CardStateBadge } from '@/components/quick-login';
import { CardPrintSheet, type PrintableCard } from '@/components/staff-card-print';
import { PassBack, PassFront, PassPrintSheet, type PassPrint } from '@/components/pass-card';

type CardState = 'AWAITING_ACTIVATION' | 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';
interface CardInfo { id: string; card: string; state: CardState; stateLabel: string; activationExpiresAt: string | null; lockedUntil: string | null; lastUsedAt: string | null; useCount: number; issuedAt: string; suspendedAt: string | null; revokedAt: string | null; revokeReason: string | null }
type Eligible = 'OK' | 'NEEDS_ACCOUNT' | 'NOT_BRANCH_STAFF' | 'ACCOUNT_DISABLED' | 'EMPLOYEE_INACTIVE';
interface Person { employeeId: string; name: string; branchId: string | null; branchName: string | null; jobRole: string | null; eligible: Eligible; card: CardInfo | null; hasLiveCard: boolean; previousCards: number }
interface Device { id: string; branchId: string; branchName: string; label: string; platform: string | null; status: 'ACTIVE' | 'PAIRING' | 'PAIR_EXPIRED' | 'REVOKED'; pairExpiresAt: string | null; pairedAt: string | null; lastSeenAt: string | null; lockedUntil: string | null; revokedAt: string | null; nfcReader?: boolean; nfcReaderLabel?: string | null }
interface Branch { id: string; name: string; businessId: string; quickLoginEnabled: boolean; cardShiftOnly: boolean; terminalLockMinutes: number; terminalCloseMinutes: number; devices: number }
interface ListResp { people: Person[]; branches: Branch[]; devices: Device[]; canManage: boolean; summary: { active: number; awaitingActivation: number; suspended: number; expired: number; locked: number; withoutCard: number; needsAccount: number } }
type Issued = { cardId: string; employeeId: string; name: string; displayName: string; card: string; cardNo: string; qr: string; activationCode: string; activationExpiresAt: string };
interface IssueResp { issued: Issued[]; skipped: { employeeId: string; name: string | null; reason: string }[] }

type View = 'kartlar' | 'pass' | 'cihazlar' | 'ayarlar' | 'hareketler';
const ELIGIBLE: Record<Eligible, string> = { OK: '', NEEDS_ACCOUNT: 'Giriş hesabı yok', NOT_BRANCH_STAFF: 'Merkez hesabı (kart verilmez)', ACCOUNT_DISABLED: 'Hesap kapalı', EMPLOYEE_INACTIVE: 'Pasif personel' };
const REVOKE_LABEL: Record<string, string> = { LOST: 'kayıp', REPLACED: 'yenilendi', LEFT: 'işten ayrıldı', MANUAL: 'merkez iptal etti' };
const msgOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Sunucuya ulaşılamadı. Tekrar deneyin.');
const toPrintable = (x: Issued, p?: Person): PrintableCard => ({ cardId: x.cardId, displayName: x.displayName, name: x.name, jobRole: p?.jobRole ?? null, cardNo: x.cardNo, qr: x.qr, activationCode: x.activationCode, activationExpiresAt: x.activationExpiresAt });

export default function QuickLoginPage() {
  const params = useSearchParams();
  const [view, setView] = useState<View>((params.get('g') as View) || 'kartlar');
  const list = useApi<ListResp>('/giris-kartlari');
  return (
    <>
      <PageHeader title="Hızlı giriş" description="Şube personeli Dijitai Pass kartını (QR veya NFC) şubedeki yetkili cihazda okutup 6 haneli PIN’iyle doğrular. Personelde parmak izi veya yüz doğrulaması kullanılmaz. Merkez, finans ve patron hesapları kartla açılmaz." />
      <div className="dj-seg-scroll" style={{ marginBottom: 'var(--dj-space-4)' }}>
        <Segmented label="Bölüm" value={view} onChange={setView} options={[{ value: 'kartlar', label: 'Kartlar' }, { value: 'pass', label: 'Dijitai Pass' }, { value: 'cihazlar', label: 'Yetkili cihazlar' }, { value: 'ayarlar', label: 'Şube ayarları' }, { value: 'hareketler', label: 'Giriş hareketleri' }]} />
      </div>
      {list.loading && !list.data ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : list.data ? (
        view === 'kartlar' ? <CardsView data={list.data} reload={list.reload} focus={params.get('p')} /> : view === 'pass' ? <PassView people={list.data.people} reload={list.reload} /> : view === 'cihazlar' ? <DevicesView data={list.data} reload={list.reload} /> : view === 'ayarlar' ? <SettingsView data={list.data} reload={list.reload} /> : <MovesView data={list.data} />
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
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const [result, setResult] = useState<{ issued: PrintableCard[]; skipped: IssueResp['skipped']; title: string } | null>(null);
  const [printing, setPrinting] = useState<{ cards: PrintableCard[]; mode: 'cards' | 'slips' } | null>(null);
  const [revoking, setRevoking] = useState<Person | null>(null);
  const [confirmUi, confirm] = useConfirm();

  const rows = useMemo(
    () =>
      data.people.filter((p) => {
        if (q && !trMatch(`${p.name} ${p.jobRole ?? ''} ${p.card?.card ?? ''}`, q)) return false;
        if (branch && p.branchId !== branch) return false;
        if (status === 'none' && p.hasLiveCard) return false;
        if (status && status !== 'none' && status !== 'LOCKED' && (!p.hasLiveCard || p.card?.state !== status)) return false;
        if (status === 'LOCKED' && !p.card?.lockedUntil) return false;
        return true;
      }),
    [data.people, q, branch, status],
  );
  const selectable = (p: Person) => data.canManage && p.eligible === 'OK' && !p.hasLiveCard;
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const allVisible = rows.filter(selectable).map((p) => p.employeeId);
  const person = (id: string) => data.people.find((p) => p.employeeId === id);

  async function issue() {
    if (busy || !sel.length) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<IssueResp>('/giris-kartlari/uret', { method: 'POST', json: { employeeIds: sel } });
      setResult({ issued: r.issued.map((x) => toPrintable(x, person(x.employeeId))), skipped: r.skipped, title: 'Kartlar üretildi' });
      setSel([]);
      reload();
    } catch (e) {
      setMsg({ tone: 'critical', title: 'Kart üretilemedi', text: msgOf(e) });
    } finally {
      setBusy(false);
    }
  }

  async function act(p: Person, kind: 'suspend' | 'resume' | 'renew' | 'unlock' | 'reset' | 'sessions') {
    const c = p.card!;
    const ask: Record<typeof kind, Parameters<typeof confirm>[0] | null> = {
      suspend: { title: 'Kart askıya alınsın mı?', message: `${p.name} (${c.card}) kartıyla giriş hemen durur ve bu kartla açık oturumlar kapanır.`, undo: '“Devam ettir” ile geri açılır.', confirmLabel: 'Askıya al' },
      resume: null,
      renew: { title: 'Kart yenilensin mi?', message: `${p.name} için eski kart kalıcı olarak iptal edilir (yenilendi), açık oturumları kapanır ve yeni kart ile etkinleştirme kodu üretilir.`, undo: 'Eski kart geri açılmaz. Yeni kartı yazdırıp personele verin.', confirmLabel: 'Yeni kart üret' },
      unlock: null,
      reset: { title: 'PIN sıfırlansın mı?', message: `${p.name} mevcut PIN’iyle giremez, açık kart oturumları kapanır. Yeni etkinleştirme koduyla kendi PIN’ini yeniden belirler.`, undo: 'Yeni kodu personele ayrı kâğıtla verin.', confirmLabel: 'PIN’i sıfırla' },
      sessions: { title: 'Kart oturumları kapatılsın mı?', message: `${p.name} kartla açılmış tüm oturumlardan çıkarılır.`, undo: 'Kart geçerli kalır; kişi yeniden okutup girebilir.', confirmLabel: 'Oturumları kapat' },
    };
    const a = ask[kind];
    if (a && !(await confirm(a))) return;
    try {
      const path = { suspend: 'askiya-al', resume: 'devam-ettir', renew: 'yenile', unlock: 'kilidi-ac', reset: 'pin-sifirla', sessions: 'oturumlari-kapat' }[kind];
      const r = await api<IssueResp & Issued & { endedSessions?: number }>(`/giris-kartlari/${c.id}/${path}`, { method: 'POST' });
      if (kind === 'renew') setResult({ issued: r.issued.map((x) => toPrintable(x, p)), skipped: [], title: 'Kart yenilendi' });
      if (kind === 'reset') setResult({ issued: [{ cardId: c.id, displayName: r.displayName, name: r.name, jobRole: p.jobRole, cardNo: c.card, qr: null, activationCode: r.activationCode, activationExpiresAt: r.activationExpiresAt }], skipped: [], title: 'PIN sıfırlandı' });
      const ended = typeof r.endedSessions === 'number' && r.endedSessions > 0 ? ` ${r.endedSessions} açık oturum kapatıldı.` : '';
      setMsg({ tone: 'good', title: { suspend: 'Kart askıya alındı', resume: 'Kart yeniden kullanılabilir', renew: 'Kart yenilendi', unlock: 'Kilit açıldı', reset: 'PIN sıfırlandı', sessions: 'Oturumlar kapatıldı' }[kind], text: ended || undefined });
      reload();
    } catch (e) {
      setMsg({ tone: 'critical', title: 'Yapılamadı', text: msgOf(e) });
    }
  }

  const done = useCallback(() => setPrinting(null), []);

  return (
    <div className="stack">
      {confirmUi}
      <div className="dj-plan-grid" data-compact="">
        <div className="dj-plan-cell"><span className="dj-plan-label">Aktif kart</span><span className="dj-plan-value">{data.summary.active}</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Etkinleştirme bekliyor</span><span className="dj-plan-value">{data.summary.awaitingActivation}</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Askıda</span><span className="dj-plan-value">{data.summary.suspended}</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Geçici kilitli</span><span className="dj-plan-value">{data.summary.locked}</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Kartı olmayan</span><span className="dj-plan-value">{data.summary.withoutCard}</span><span className="dj-small muted">Hesabı olan personel</span></div>
      </div>
      <ProcedureNote title="Kart nasıl çalışır?">
        <ol className="dj-steps">
          <li>Kart yalnız <b>etkin şube personeli giriş hesabı</b> olan personele verilir; kart hesap veya yetki açmaz. Hesabı yoksa önce personel kartından “Sisteme giriş yetkisi ver”i kullanın.</li>
          <li>Kartları ve etkinleştirme kâğıtlarını <b>ayrı</b> yazdırıp ayrı verin. QR yalnız üretim anında gösterilir; yeniden basım için “Kartı yenile” (eski kart iptal edilir).</li>
          <li>Personel kartını şubedeki yetkili cihazda okutur; ilk girişte kâğıttaki kodla kendi 6 haneli PIN’ini belirler.</li>
          <li>10 dakikada 5 hatalı denemede kart 15 dakika bekler. Kart kaybolursa hemen “Askıya al”.</li>
        </ol>
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      {!data.canManage ? <Alert tone="info" title="Yalnız görüntüleme">Kart üretmek ve yönetmek için kullanıcı yönetimi izni gerekir. Kayıp kartı yine de askıya alabilirsiniz.</Alert> : null}
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Personel ara">{(id) => <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ad, görev veya kartın son 4 hanesi" />}</Field>
        <Field label="Şube">{(id) => (
          <select id={id} value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">Tüm şubeler</option>
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}</Field>
        <Field label="Kart durumu">{(id) => (
          <select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tümü</option>
            <option value="none">Kartı yok</option>
            <option value="AWAITING_ACTIVATION">Etkinleştirme bekliyor</option>
            <option value="ACTIVE">Aktif</option>
            <option value="SUSPENDED">Askıda</option>
            <option value="EXPIRED">Süresi doldu</option>
            <option value="LOCKED">Geçici kilitli</option>
          </select>
        )}</Field>
      </form>
      {data.canManage ? (
        <div className="dj-bulkbar" role="region" aria-label="Seçilenler">
          <span><b>{sel.length}</b> personel seçildi</span>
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
                <th scope="col">Son kullanım</th>
                <th scope="col"><span className="visually-hidden">Eylemler</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const c = p.card;
                const live = p.hasLiveCard && c;
                return (
                  <tr key={p.employeeId} data-focus={focus === p.employeeId ? 'true' : undefined}>
                    <td className="dj-col-check">{selectable(p) ? <input type="checkbox" aria-label={`${p.name} seç`} checked={sel.includes(p.employeeId)} onChange={() => toggle(p.employeeId)} /> : null}</td>
                    <td><strong>{p.name}</strong>{p.jobRole ? <div className="dj-small muted">{p.jobRole}</div> : null}{p.eligible !== 'OK' ? <div className="dj-small muted">{ELIGIBLE[p.eligible]}</div> : null}</td>
                    <td>{p.branchName ?? '—'}</td>
                    <td className="dj-nowrap">{c ? c.card : '—'}{p.previousCards ? <div className="dj-small muted">{p.previousCards} eski kart</div> : null}</td>
                    <td>
                      {c ? <CardStateBadge state={c.state} label={c.stateLabel + (c.state === 'REVOKED' && c.revokeReason ? ` (${REVOKE_LABEL[c.revokeReason] ?? ''})` : '')} /> : <StatusBadge tone="neutral">Kart yok</StatusBadge>}
                      {live && c.lockedUntil ? <div className="dj-small muted">Bekleme {dateTime(c.lockedUntil)}’e kadar</div> : null}
                      {live && c.state === 'AWAITING_ACTIVATION' && c.activationExpiresAt ? <div className="dj-small muted">Kod son gün {date(c.activationExpiresAt)}</div> : null}
                    </td>
                    <td className="dj-nowrap">{c?.lastUsedAt ? dateTime(c.lastUsedAt) : '—'}</td>
                    <td>
                      {live ? (
                        <div className="dj-row-actions">
                          {c.state === 'SUSPENDED' ? (data.canManage ? <Button size="sm" onClick={() => act(p, 'resume')}>Devam ettir</Button> : null) : <Button size="sm" onClick={() => act(p, 'suspend')}>Askıya al</Button>}
                          {data.canManage && c.lockedUntil ? <Button size="sm" onClick={() => act(p, 'unlock')}>Kilidi aç</Button> : null}
                          {data.canManage && (c.state === 'ACTIVE' || c.state === 'EXPIRED' || c.state === 'AWAITING_ACTIVATION') ? <Button size="sm" onClick={() => act(p, 'reset')}>{c.state === 'ACTIVE' ? 'PIN’i sıfırla' : 'Yeni kod üret'}</Button> : null}
                          {data.canManage ? <Button size="sm" onClick={() => act(p, 'renew')}>Kartı yenile</Button> : null}
                          {data.canManage && c.state === 'ACTIVE' ? <Button size="sm" variant="ghost" onClick={() => act(p, 'sessions')}>Oturumları kapat</Button> : null}
                          {data.canManage ? <Button size="sm" variant="ghost" onClick={() => setRevoking(p)}>İptal et</Button> : null}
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

      <Dialog open={!!result} onClose={() => setResult(null)} title={result?.title ?? ''}>
        {result ? (
          <div className="stack">
            {result.issued.length ? (
              <Alert tone="warning" title="Şimdi yazdırın">QR kodlar ve etkinleştirme kodları <b>yalnız şimdi</b> gösterilir. Pencere kapanınca yeniden basım için kartı yenilemek gerekir.</Alert>
            ) : null}
            {result.issued.length ? <p style={{ margin: 0 }}><b>{result.issued.length}</b> {result.issued.some((x) => x.qr) ? 'kart hazır' : 'etkinleştirme kodu hazır'}.</p> : null}
            {result.skipped.length ? (
              <Alert tone="info" title={`${result.skipped.length} kişiye kart üretilmedi`}>
                <ul className="dj-plain-list">{result.skipped.map((s) => <li key={s.employeeId}>{s.name ?? 'Bilinmeyen'}: {s.reason}</li>)}</ul>
              </Alert>
            ) : null}
            {result.issued.length ? (
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                {result.issued.some((x) => x.qr) ? <Button variant="primary" onClick={() => setPrinting({ cards: result.issued.filter((x) => x.qr), mode: 'cards' })}>Kartları yazdır</Button> : null}
                <Button variant={result.issued.some((x) => x.qr) ? undefined : 'primary'} onClick={() => setPrinting({ cards: result.issued, mode: 'slips' })}>Etkinleştirme kâğıtlarını yazdır</Button>
              </div>
            ) : null}
            <Button variant="ghost" onClick={() => setResult(null)}>Kapat</Button>
          </div>
        ) : null}
      </Dialog>
      <Dialog open={!!revoking} onClose={() => setRevoking(null)} title="Kartı kalıcı iptal et">
        {revoking ? <RevokeForm p={revoking} onDone={(t) => { setRevoking(null); setMsg({ tone: 'good', title: 'Kart iptal edildi', text: t }); reload(); }} /> : null}
      </Dialog>
      {printing ? <CardPrintSheet cards={printing.cards} mode={printing.mode} onDone={done} /> : null}
    </div>
  );
}

function RevokeForm({ p, onDone }: { p: Person; onDone: (t?: string) => void }) {
  const [reason, setReason] = useState<'LOST' | 'MANUAL'>('LOST');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ endedSessions: number }>(`/giris-kartlari/${p.card!.id}/iptal`, { method: 'POST', json: { reason, note: note.trim() || undefined } });
      onDone(r.endedSessions ? `${r.endedSessions} açık oturum kapatıldı.` : undefined);
    } catch (x) {
      setErr(msgOf(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="stack" noValidate>
      <p style={{ margin: 0 }}>{p.name} · {p.card!.card}</p>
      <Alert tone="warning" title="Geri alınamaz">İptal edilen kart bir daha açılmaz; geçmişi korunur. Geçici durdurmak için “Askıya al”ı kullanın.</Alert>
      <Field label="Neden">{(id) => (
        <select id={id} value={reason} onChange={(e) => setReason(e.target.value as 'LOST' | 'MANUAL')}>
          <option value="LOST">Kayıp veya çalıntı</option>
          <option value="MANUAL">Diğer</option>
        </select>
      )}</Field>
      <Field label="Not" optional>{(id) => <input id={id} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />}</Field>
      {err ? <Alert tone="critical" title="İptal edilemedi">{err}</Alert> : null}
      <div className="dj-form-actions"><Button variant="danger" type="submit" busy={busy}>Kartı kalıcı iptal et</Button></div>
    </form>
  );
}

// ------------------------------------------------------------ cihazlar

const DEVICE_STATE: Record<Device['status'], { tone: Tone; label: string }> = {
  ACTIVE: { tone: 'good', label: 'Yetkili' },
  PAIRING: { tone: 'warning', label: 'Eşleştirme bekliyor' },
  PAIR_EXPIRED: { tone: 'neutral', label: 'Eşleştirme süresi doldu' },
  REVOKED: { tone: 'critical', label: 'Yetkisi kaldırıldı' },
};
type Pair = { branchName: string; label: string; url: string; path: string; expiresAt: string };

function DevicesView({ data, reload }: { data: ListResp; reload: () => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  const [pair, setPair] = useState<Pair | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const [confirmUi, confirm] = useConfirm();
  async function run(d: Device, kind: 'revoke' | 'repair' | 'unlock') {
    if (kind === 'revoke' && !(await confirm({ title: 'Cihaz yetkisi kaldırılsın mı?', message: `${d.branchName} · ${d.label} cihazında kartla giriş kapanır ve bu cihazda açık oturumlar hemen sonlanır.`, undo: 'Gerekirse yeni cihaz olarak yeniden eklenir.', confirmLabel: 'Yetkiyi kaldır', danger: true }))) return;
    if (kind === 'repair' && d.status === 'ACTIVE' && !(await confirm({ title: 'Yeniden eşleştirilsin mi?', message: 'Cihazın mevcut anahtarı hemen geçersiz olur ve açık oturumları kapanır; yeni bağlantı 15 dakika geçerlidir.', undo: 'Yeni bağlantıyı cihazda açarak yetkiyi geri verirsiniz.', confirmLabel: 'Yeni bağlantı üret' }))) return;
    try {
      const path = { revoke: 'iptal', repair: 'yeniden-eslestir', unlock: 'kilidi-ac' }[kind];
      const r = await api<Pair & { endedSessions?: number }>(`/sube-cihazlari/${d.id}/${path}`, { method: 'POST' });
      if (kind === 'repair') setPair(r);
      else setMsg({ tone: 'good', title: kind === 'revoke' ? 'Cihaz yetkisi kaldırıldı' : 'Cihaz kilidi açıldı', text: r.endedSessions ? `${r.endedSessions} açık oturum kapatıldı.` : undefined });
      reload();
    } catch (e) {
      setMsg({ tone: 'critical', title: 'Yapılamadı', text: msgOf(e) });
    }
  }
  async function toggleNfc(d: Device) {
    const on = !d.nfcReader;
    if (!on && !(await confirm({ title: 'NFC okuyucu yetkisi kaldırılsın mı?', message: `${d.label} cihazında NFC kart okutma ve teslimat doğrulaması kapanır.`, undo: 'Yeniden işaretleyebilirsiniz.', confirmLabel: 'NFC yetkisini kaldır' }))) return;
    try {
      await api(`/sube-cihazlari/${d.id}/nfc`, { method: 'PUT', json: { reader: on, label: on ? d.label : null } });
      setMsg({ tone: 'good', title: on ? `${d.label} NFC okuyucu olarak işaretlendi` : `${d.label} NFC okuyucu yetkisi kaldırıldı` });
      reload();
    } catch (e) {
      setMsg({ tone: 'critical', title: 'Yapılamadı', text: msgOf(e) });
    }
  }
  return (
    <div className="stack">
      {confirmUi}
      <ProcedureNote title="Yetkili şube cihazı nedir?">
        Şubede ortak kullanılan tablet veya telefondur. Kişisel kartlar yalnız kendi şubesinin yetkili cihazında çalışır. “Cihaz ekle” deyin ve çıkan QR kodu <b>15 dakika içinde</b> o cihazda açın; cihaz kendi güvenlik anahtarını üretir ve sunucu her okutmada bu anahtarı doğrular. Ortak cihaza kişisel geçiş anahtarı eklenmez.
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      {data.branches.length ? data.branches.map((b) => {
        const ds = data.devices.filter((d) => d.branchId === b.id);
        return (
          <Card key={b.id} title={b.name} subtitle={`${ds.filter((d) => d.status === 'ACTIVE').length} yetkili cihaz · kartla giriş ${b.quickLoginEnabled ? 'açık' : 'kapalı'}`} actions={data.canManage ? <Button size="sm" variant="primary" onClick={() => setAdding(b.id)}>Cihaz ekle</Button> : null}>
            {ds.length ? (
              <ul className="dj-list" aria-label={`${b.name} cihazları`}>
                {ds.map((d) => (
                  <li key={d.id} className="dj-list-row">
                    <div>
                      <strong>{d.label}</strong> <StatusBadge tone={DEVICE_STATE[d.status].tone}>{DEVICE_STATE[d.status].label}</StatusBadge>
                      {d.lockedUntil ? <> <StatusBadge tone="warning">Çok hatalı deneme · bekliyor</StatusBadge></> : null}
                      {d.nfcReader ? <> <StatusBadge tone="info">NFC okuyucu</StatusBadge></> : null}
                      <div className="dj-small muted">{d.platform ? `${d.platform} · ` : ''}{d.pairedAt ? `eşleşti ${dateTime(d.pairedAt)}` : 'henüz eşleşmedi'}{d.lastSeenAt ? ` · son kullanım ${dateTime(d.lastSeenAt)}` : ''}</div>
                    </div>
                    {data.canManage && d.status !== 'REVOKED' ? (
                      <div className="dj-row-actions">
                        {d.lockedUntil ? <Button size="sm" onClick={() => run(d, 'unlock')}>Kilidi aç</Button> : null}
                        <Button size="sm" onClick={() => run(d, 'repair')}>{d.status === 'ACTIVE' ? 'Yeniden eşleştir' : 'Yeni bağlantı'}</Button>
                        {d.status === 'ACTIVE' ? <Button size="sm" variant="ghost" onClick={() => void toggleNfc(d)}>{d.nfcReader ? 'NFC yetkisini kaldır' : 'NFC okuyucu yap'}</Button> : null}
                        <Button size="sm" variant="ghost" onClick={() => run(d, 'revoke')}>Yetkiyi kaldır</Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : <p className="muted dj-small">Bu şubede yetkili cihaz yok. Kartla giriş için en az bir cihaz ekleyin.</p>}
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

function AddDevice({ branchId, onDone }: { branchId: string; onDone: (r: Pair) => void }) {
  const [label, setLabel] = useState('Kasa tableti');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try { onDone(await api('/sube-cihazlari', { method: 'POST', json: { branchId, label } })); }
    catch (x) { setErr(msgOf(x)); }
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

function PairQr({ pair, onClose }: { pair: Pair; onClose: () => void }) {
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

// ------------------------------------------------------------ şube ayarları

function SettingsView({ data, reload }: { data: ListResp; reload: () => void }) {
  return (
    <div className="stack">
      <ProcedureNote title="Şube bazında açılır">
        Hızlı giriş her şubede <b>varsayılan olarak kapalıdır</b>. Kapalı şubede kart okutulamaz ve şube personeli geçiş anahtarıyla giremez; kullanıcı adı ve parola ile şube QR girişi her zaman çalışır. Önce bir pilot şubede açın.
      </ProcedureNote>
      {data.branches.length ? data.branches.map((b) => <BranchSettings key={b.id} b={b} canManage={data.canManage} reload={reload} />) : <EmptyState title="Şube yok" reason="Kapsamınızda etkin şube bulunmuyor." />}
    </div>
  );
}

function BranchSettings({ b, canManage, reload }: { b: Branch; canManage: boolean; reload: () => void }) {
  const [f, setF] = useState({ quickLoginEnabled: b.quickLoginEnabled, cardShiftOnly: b.cardShiftOnly, terminalLockMinutes: b.terminalLockMinutes, terminalCloseMinutes: b.terminalCloseMinutes });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const dirty = f.quickLoginEnabled !== b.quickLoginEnabled || f.cardShiftOnly !== b.cardShiftOnly || f.terminalLockMinutes !== b.terminalLockMinutes || f.terminalCloseMinutes !== b.terminalCloseMinutes;
  const invalid = f.terminalCloseMinutes <= f.terminalLockMinutes;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || invalid) return;
    setBusy(true);
    setMsg(null);
    try {
      await api(`/sube-ayarlari/${b.id}/hizli-giris`, { method: 'PUT', json: f });
      setMsg({ tone: 'good', text: 'Kaydedildi.' });
      reload();
    } catch (x) {
      setMsg({ tone: 'critical', text: msgOf(x) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title={b.name} subtitle={`${b.devices} yetkili cihaz`}>
      <form onSubmit={save} className="stack" noValidate>
        <label className="dj-check"><input type="checkbox" checked={f.quickLoginEnabled} disabled={!canManage} onChange={(e) => setF({ ...f, quickLoginEnabled: e.target.checked })} /> Bu şubede hızlı giriş açık (kart + PIN ve geçiş anahtarı)</label>
        <label className="dj-check"><input type="checkbox" checked={f.cardShiftOnly} disabled={!canManage || !f.quickLoginEnabled} onChange={(e) => setF({ ...f, cardShiftOnly: e.target.checked })} /> Kartla giriş yalnız yayımlanmış vardiya saatinde (60 dk önce – 60 dk sonra)</label>
        <div className="dj-filters">
          <Field label="Ekran kilidi (dakika)" hint="Ortak cihazda işlem yapılmazsa, 1–30">{(id) => <input id={id} type="number" inputMode="numeric" min={1} max={30} value={f.terminalLockMinutes} disabled={!canManage} onChange={(e) => setF({ ...f, terminalLockMinutes: Number(e.target.value) })} />}</Field>
          <Field label="Oturumun kapanması (dakika)" hint="Sunucu oturumu kapatır, 5–240">{(id) => <input id={id} type="number" inputMode="numeric" min={5} max={240} value={f.terminalCloseMinutes} disabled={!canManage} onChange={(e) => setF({ ...f, terminalCloseMinutes: Number(e.target.value) })} />}</Field>
        </div>
        {invalid ? <Alert tone="warning" title="Süreleri kontrol edin">Oturumun kapanma süresi ekran kilidinden uzun olmalı.</Alert> : null}
        {msg ? <Alert tone={msg.tone} title={msg.tone === 'good' ? 'Tamam' : 'Kaydedilemedi'}>{msg.text}</Alert> : null}
        {canManage ? <div className="dj-form-actions"><Button variant="primary" type="submit" busy={busy} disabled={!dirty || invalid}>Ayarları kaydet</Button></div> : null}
      </form>
    </Card>
  );
}

// ------------------------------------------------------------ giriş hareketleri

interface MoveEvent { at: string; kind: string; kindLabel: string; methodLabel: string | null; reason: string | null; name: string | null; actor: string | null; branchName: string | null; device: string | null; card: string | null; withinShift: boolean | null }
interface Moves {
  from: string; to: string;
  counters: { scans: number; cardLogins: number; failedVerifications: number; abandoned: number; rejectedCards: number; allLogins: number };
  counterNotes: Record<string, string>;
  byMethod: { method: string; label: string; count: number }[];
  passwordlessShare: number | null;
  cardMedianMs: number | null;
  cardTimed: number;
  lockouts: number;
  failReasons: { reason: string; label: string; count: number }[];
  people: { userId: string; employeeId: string | null; name: string; branchName: string | null; scans: number; cardLogins: number; failed: number; wrongPin: number; abandoned: number; rejected: number; otherLogins: number; lockouts: number; lastLoginAt: string | null; lastBranchName: string | null; lastDevice: string | null; devicesUsed: string[] }[];
  cards: MoveCard[];
  suspicious: (MoveEvent & { rule: string; ruleLabel: string })[];
  suspiciousRules: Record<string, string>;
  adminActions: MoveEvent[];
  events: MoveEvent[];
  filters: { businesses: { id: string; name: string }[]; branches: { id: string; name: string; businessId: string }[] };
}
interface MoveCard {
  id: string; card: string; state: string; stateLabel: string; name: string; employeeId: string;
  issuedAt: string; revokedAt: string | null; revokeReasonLabel: string | null;
  scans: number; cardLogins: number; failed: number; wrongPin: number; rejected: number;
  lastLoginAt: string | null; lastBranchName: string | null; lastDevice: string | null;
  history: { at: string; label: string; actor: string | null }[];
}
const COUNTERS: { key: keyof Moves['counters']; label: string }[] = [
  { key: 'scans', label: 'Kart okutma' },
  { key: 'cardLogins', label: 'Başarılı kart girişi' },
  { key: 'failedVerifications', label: 'Başarısız doğrulama' },
  { key: 'abandoned', label: 'Yarım kalan' },
  { key: 'rejectedCards', label: 'Reddedilen kart' },
  { key: 'allLogins', label: 'Tüm başarılı girişler' },
];
const pctTr = (v: number | null) => (v == null ? '—' : `%${(v * 100).toLocaleString('tr-TR', { maximumFractionDigits: 0 })}`);
const secTr = (ms: number | null) => (ms == null ? '—' : `${(ms / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sn`);

function MovesView({ data }: { data: ListResp }) {
  const [period, setPeriod] = useState<'today' | 'week' | 'month' | 'custom'>('today');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [f, setF] = useState({ businessId: '', branchId: '', employeeId: '', cardId: '', deviceId: '', method: '', result: '' });
  const qs = new URLSearchParams({ period, ...(period === 'custom' && from ? { from } : {}), ...(period === 'custom' && to ? { to } : {}), ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) });
  const m = useApi<Moves>(period === 'custom' && (!from || !to) ? null : `/giris-hareketleri?${qs}`);
  const d = m.data;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value, ...(k === 'businessId' ? { branchId: '' } : {}) });
  const branches = data.branches.filter((b) => !f.businessId || b.businessId === f.businessId);
  const people = data.people.filter((p) => !f.branchId || p.branchId === f.branchId);
  const cards = data.people.filter((p) => p.card && (!f.employeeId || p.employeeId === f.employeeId));
  const devices = data.devices.filter((x) => !f.branchId || x.branchId === f.branchId);
  const [showAllPeople, setShowAllPeople] = useState(false);
  const [showAllCards, setShowAllCards] = useState(false);
  return (
    <div className="stack">
      <div className="dj-seg-scroll">
        <Segmented label="Dönem" value={period} onChange={setPeriod} options={[{ value: 'today', label: 'Bugün' }, { value: 'week', label: 'Bu hafta' }, { value: 'month', label: 'Bu ay' }, { value: 'custom', label: 'Özel aralık' }]} />
      </div>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        {period === 'custom' ? (
          <>
            <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />}</Field>
            <Field label="Bitiş">{(id) => <input id={id} type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />}</Field>
          </>
        ) : null}
        {d?.filters.businesses.length && d.filters.businesses.length > 1 ? (
          <Field label="İşletme">{(id) => <select id={id} value={f.businessId} onChange={set('businessId')}><option value="">Tümü</option>{d.filters.businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
        ) : null}
        <Field label="Şube">{(id) => <select id={id} value={f.branchId} onChange={set('branchId')}><option value="">Tümü</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
        <Field label="Personel">{(id) => <select id={id} value={f.employeeId} onChange={set('employeeId')}><option value="">Tümü</option>{people.map((p) => <option key={p.employeeId} value={p.employeeId}>{p.name}</option>)}</select>}</Field>
        <Field label="Kart">{(id) => <select id={id} value={f.cardId} onChange={set('cardId')}><option value="">Tümü</option>{cards.map((p) => <option key={p.card!.id} value={p.card!.id}>{p.card!.card} · {p.name}</option>)}</select>}</Field>
        <Field label="Cihaz">{(id) => <select id={id} value={f.deviceId} onChange={set('deviceId')}><option value="">Tümü</option>{devices.map((x) => <option key={x.id} value={x.id}>{x.label} · {x.branchName}</option>)}</select>}</Field>
        <Field label="Yöntem">{(id) => <select id={id} value={f.method} onChange={set('method')}><option value="">Tümü</option><option value="CARD">Kart</option><option value="PASSKEY">Geçiş anahtarı</option><option value="PASSWORD">Parola</option></select>}</Field>
        <Field label="Sonuç">{(id) => <select id={id} value={f.result} onChange={set('result')}><option value="">Tümü</option><option value="OK">Başarılı</option><option value="FAIL">Başarısız</option></select>}</Field>
      </form>
      {m.loading && !d ? <Loading /> : m.error ? <ErrorState error={m.error} onRetry={m.reload} /> : d ? (
        <>
          <div className="dj-plan-grid" data-compact="" aria-label="Giriş sayaçları">
            {COUNTERS.map((c) => (
              <div key={c.key} className="dj-plan-cell" title={d.counterNotes[c.key]}>
                <span className="dj-plan-label">{c.label}</span>
                <span className="dj-plan-value">{d.counters[c.key].toLocaleString('tr-TR')}</span>
              </div>
            ))}
          </div>
          <details className="dj-small muted">
            <summary>Sayaçlar nasıl sayılır?</summary>
            <ul className="dj-plain-list">{COUNTERS.map((c) => <li key={c.key}><b>{c.label}:</b> {d.counterNotes[c.key]}</li>)}</ul>
          </details>
          <div className="dj-plan-grid" data-compact="">
            <div className="dj-plan-cell"><span className="dj-plan-label">Parolasız giriş payı</span><span className="dj-plan-value">{pctTr(d.passwordlessShare)}</span><span className="dj-small muted">Kart + geçiş anahtarı</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Kartla giriş süresi (ortanca)</span><span className="dj-plan-value">{secTr(d.cardMedianMs)}</span><span className="dj-small muted">{d.cardTimed ? `${d.cardTimed} ölçüm` : 'Ölçüm yok'}</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Kart bekletme</span><span className="dj-plan-value">{d.lockouts}</span></div>
            {d.byMethod.map((x) => <div key={x.method} className="dj-plan-cell"><span className="dj-plan-label">{x.label} ile giriş</span><span className="dj-plan-value">{x.count}</span></div>)}
          </div>
          {d.counters.scans + d.counters.allLogins + d.counters.failedVerifications + d.counters.rejectedCards === 0 ? (
            <EmptyState title="Bu dönemde giriş hareketi yok" reason="Hareketler bu sürümden itibaren tutulur. Dönemi veya filtreleri değiştirin." />
          ) : (
            <>
              <SuspiciousCard rows={d.suspicious} rules={d.suspiciousRules} />
              <Card title="Kişi özeti" subtitle="Yalnız kapsamınızdaki kişiler">
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th scope="col">Personel</th><th scope="col" className="num">QR okutma</th><th scope="col" className="num">Başarılı giriş</th><th scope="col" className="num">Başarısız</th><th scope="col" className="num">Hatalı PIN</th><th scope="col" className="num">Yarım</th><th scope="col">Son giriş</th><th scope="col">Şube / cihaz</th></tr></thead>
                    <tbody>{limit(d.people, showAllPeople).map((p) => (
                      <tr key={p.userId}>
                        <td><strong>{p.name}</strong>{p.branchName ? <div className="dj-small muted">{p.branchName}</div> : null}{p.lockouts ? <div className="dj-small muted">{p.lockouts} bekletme</div> : null}</td>
                        <td className="num">{p.scans}</td>
                        <td className="num">{p.cardLogins + p.otherLogins}{p.otherLogins ? <div className="dj-small muted">{p.cardLogins} kartla</div> : null}</td>
                        <td className="num">{p.failed}</td><td className="num">{p.wrongPin}</td><td className="num">{p.abandoned}</td>
                        <td className="dj-nowrap">{p.lastLoginAt ? dateTime(p.lastLoginAt) : '—'}</td>
                        <td>{p.lastBranchName ?? '—'}{p.lastDevice ? <div className="dj-small muted">{p.lastDevice}</div> : null}{p.devicesUsed.length > 1 ? <div className="dj-small muted">{p.devicesUsed.length} cihaz kullanıldı</div> : null}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <ShowMore total={d.people.length} shown={showAllPeople} onToggle={() => setShowAllPeople((v) => !v)} noun="kişi" />
              </Card>
              <Card title="Kart özeti" subtitle="Seçili dönemdeki hareketler kart bazında. Kart geçmişi tüm zamanları gösterir.">
                {d.cards.length ? (
                  <>
                    <div className="dj-table-wrap">
                      <table className="dj-table">
                        <thead><tr><th scope="col">Kart</th><th scope="col" className="num">QR okutma</th><th scope="col" className="num">Başarılı</th><th scope="col" className="num">Başarısız</th><th scope="col" className="num">Hatalı PIN</th><th scope="col" className="num">Reddedilen</th><th scope="col">Son giriş</th><th scope="col">Şube / cihaz</th><th scope="col">Kart geçmişi</th></tr></thead>
                        <tbody>{limit(d.cards, showAllCards).map((c) => (
                          <tr key={c.id}>
                            <td><strong>{c.name}</strong><div className="dj-small muted">Kart {c.card}</div><CardStateBadge state={c.state} label={c.stateLabel + (c.revokeReasonLabel ? ` (${c.revokeReasonLabel})` : '')} /></td>
                            <td className="num">{c.scans}</td><td className="num">{c.cardLogins}</td><td className="num">{c.failed}</td><td className="num">{c.wrongPin}</td><td className="num">{c.rejected}</td>
                            <td className="dj-nowrap">{c.lastLoginAt ? dateTime(c.lastLoginAt) : '—'}</td>
                            <td>{c.lastBranchName ?? '—'}{c.lastDevice ? <div className="dj-small muted">{c.lastDevice}</div> : null}</td>
                            <td>
                              <details className="dj-small">
                                <summary>Oluşturma {date(c.issuedAt)}{c.revokedAt ? ` · iptal ${date(c.revokedAt)}` : ''}</summary>
                                {c.history.length ? (
                                  <ul className="dj-plain-list">{c.history.map((h, i) => <li key={i}>{dateTime(h.at)} · {h.label}{h.actor ? ` · ${h.actor}` : ''}</li>)}</ul>
                                ) : <p className="muted">Kayıtlı yönetici işlemi yok.</p>}
                              </details>
                            </td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                    <ShowMore total={d.cards.length} shown={showAllCards} onToggle={() => setShowAllCards((v) => !v)} noun="kart" />
                  </>
                ) : <p className="muted">Bu kapsamda kart yok.</p>}
              </Card>
              {d.failReasons.length ? (
                <Card title="Başarısızlık nedenleri">
                  <ul className="dj-list">{d.failReasons.map((r) => <li key={r.reason} className="dj-list-row"><span>{r.label}</span><b>{r.count}</b></li>)}</ul>
                </Card>
              ) : null}
              <EventTable title="Son hareketler" subtitle="En yeni 100 kayıt. IP adresi, PIN, kart içeriği, görüntü ve biyometrik veri tutulmaz." rows={d.events} />
            </>
          )}
          {d.adminActions.length ? <EventTable title="Yönetici işlemleri ve oturum olayları" rows={d.adminActions} /> : null}
        </>
      ) : null}
    </div>
  );
}

function SuspiciousCard({ rows, rules }: { rows: (MoveEvent & { rule: string; ruleLabel: string })[]; rules: Record<string, string> }) {
  const [all, setAll] = useState(false);
  return (
    <Card title={`Şüpheli giriş hareketleri (${rows.length})`} subtitle="Sabit kurallarla işaretlenir. Kişiyi suçlamaz; incelemek için başlangıçtır.">
      {rows.length ? (
        <>
          <ul className="dj-list">
            {limit(rows, all).map((r, i) => (
              <li key={i} className="dj-list-row">
                <span>
                  <StatusBadge tone="warning">İncele</StatusBadge>
                  <div><strong>{r.ruleLabel}</strong></div>
                  <div className="dj-small">{r.name ?? 'Kişi bilinmiyor'}{r.card ? ` · Kart ${r.card}` : ''}</div>
                  <div className="dj-small muted">{[r.branchName, r.device, r.reason].filter(Boolean).join(' · ') || '—'}</div>
                </span>
                <span className="dj-small dj-nowrap">{dateTime(r.at)}</span>
              </li>
            ))}
          </ul>
          <ShowMore total={rows.length} shown={all} onToggle={() => setAll((v) => !v)} noun="hareket" />
        </>
      ) : <p className="muted">Bu dönemde şüpheli hareket yok.</p>}
      <details className="dj-small muted">
        <summary>Hangi hareketler şüpheli sayılır?</summary>
        <ul className="dj-plain-list">{Object.values(rules).map((x) => <li key={x}>{x}</li>)}</ul>
      </details>
    </Card>
  );
}

const PAGE_ROWS = 10;
function limit<T>(rows: T[], all: boolean): T[] {
  return all ? rows : rows.slice(0, PAGE_ROWS);
}

function ShowMore({ total, shown, onToggle, noun }: { total: number; shown: boolean; onToggle: () => void; noun: string }) {
  if (total <= PAGE_ROWS) return null;
  return (
    <p className="dj-small muted" style={{ marginTop: 'var(--dj-space-3)' }}>
      {shown ? `${total} ${noun} gösteriliyor. ` : `İlk ${PAGE_ROWS} / ${total} ${noun} gösteriliyor. `}
      <button type="button" className="dj-btn" data-variant="ghost" data-size="sm" onClick={onToggle}>{shown ? 'Daha az göster' : `Tümünü göster (${total})`}</button>
    </p>
  );
}

function EventTable({ title, subtitle, rows }: { title: string; subtitle?: string; rows: MoveEvent[] }) {
  const [all, setAll] = useState(false);
  return (
    <Card title={title} subtitle={subtitle}>
      <div className="dj-table-wrap">
        <table className="dj-table">
          <thead><tr><th scope="col">Zaman</th><th scope="col">Olay</th><th scope="col">Kişi</th><th scope="col">Şube / cihaz</th><th scope="col">Ayrıntı</th></tr></thead>
          <tbody>{limit(rows, all).map((r, i) => (
            <tr key={i}>
              <td className="dj-nowrap">{dateTime(r.at)}</td>
              <td>{r.kindLabel}{r.methodLabel ? <div className="dj-small muted">{r.methodLabel}</div> : null}</td>
              <td>{r.name ?? '—'}{r.actor ? <div className="dj-small muted">İşlemi yapan: {r.actor}</div> : null}</td>
              <td>{r.branchName ?? '—'}{r.device ? <div className="dj-small muted">{r.device}</div> : null}</td>
              <td>{[r.reason, r.card, r.withinShift === false ? 'vardiya dışı' : null].filter(Boolean).join(' · ') || '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <ShowMore total={rows.length} shown={all} onToggle={() => setAll((v) => !v)} noun="kayıt" />
    </Card>
  );
}

// ------------------------------------------------------------------ Ara paket 09.26 + 09.30: Dijitai Pass (QR ve NFC)

interface Chip { enrolled: boolean; mode: string | null; modeLabel: string; enrolledAt: string | null }
interface PassRow { id: string; serialNo: string; businessId: string; kind: 'QR' | 'NFC'; kindLabel: string; chip: Chip | null; status: 'IN_STOCK' | 'ASSIGNED' | 'LOST' | 'RETIRED'; statusLabel: string; holder: { employeeId: string; name: string; branchName: string | null; card: { state: string; stateLabel: string } } | null; history: { employeeName: string; from: string; to: string | null; endLabel: string | null }[] }
interface PassBiz { id: string; name: string; passColor: string | null; passTextColor: string | null; logo: string | null }
interface PassResp { canManage: boolean; businesses: PassBiz[]; nfcSimulator: boolean; readers: { id: string; label: string; branchName: string }[]; passes: PassRow[] }
interface NfcRead { at: string; purposeLabel: string; resultLabel: string; ok: boolean; device: string; branch: string; user: string | null }
const PASS_TONE: Record<PassRow['status'], Tone> = { IN_STOCK: 'neutral', ASSIGNED: 'good', LOST: 'critical', RETIRED: 'neutral' };

/**
 * Fiziksel kart envanteri: envanter numarası sabittir, kişi bağlantısı zaman aralıklıdır. Devir: "Kartı teslim al" → yeni
 * kişiye ata. Teslim alınca o kartın oturumları ve bekleyen etkinleştirmeleri kapanır, eski QR reddedilir.
 * NFC kartta numara ve QR basılmaz; kart yetkili okuyucuda tanımlanır (gerçek donanım yoksa yalnız simülasyon).
 */
function PassView({ people, reload }: { people: Person[]; reload: () => void }) {
  const r = useApi<PassResp>('/dijitai-pass');
  const [biz, setBiz] = useState('');
  const [kind, setKind] = useState<'all' | 'QR' | 'NFC'>('all');
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const [assign, setAssign] = useState<PassRow | null>(null);
  const [hist, setHist] = useState<PassRow | null>(null);
  const [enroll, setEnroll] = useState<PassRow | null>(null);
  const [print, setPrint] = useState<PassPrint | null>(null);
  const [confirmEl, confirm] = useConfirm();
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const bizId = biz || d.businesses[0]?.id || '';
  const b = d.businesses.find((x) => x.id === bizId);
  const rows = d.passes.filter((p) => p.businessId === bizId && (kind === 'all' || p.kind === kind) && (!q || trMatch(`${p.serialNo} ${p.holder?.name ?? ''}`, q)));
  const counts = { stock: rows.filter((p) => p.status === 'IN_STOCK').length, assigned: rows.filter((p) => p.status === 'ASSIGNED').length, lost: rows.filter((p) => p.status === 'LOST').length };
  const run = async (fn: () => Promise<string>) => { try { setMsg({ tone: 'good', text: await fn() }); await r.reload(); reload(); } catch (e) { setMsg({ tone: 'critical', text: msgOf(e) }); } };
  const giveBack = async (p: PassRow, reason: 'RETURNED' | 'LOST' | 'RETIRED') => {
    const t = { RETURNED: { title: `${p.serialNo} teslim alınsın mı?`, message: `${p.holder?.name ?? 'Kişi'} bu kartla artık giriş yapamaz; kartın açık oturumları kapanır. Kart boşa düşer ve başka kişiye atanabilir.`, label: 'Kartı teslim al' }, LOST: { title: `${p.serialNo} kayıp olarak işaretlensin mi?`, message: 'Kart hemen kapanır ve yeniden atanamaz. Okutulursa reddedilir ve hareketlerde görünür.', label: 'Kayıp bildir' }, RETIRED: { title: `${p.serialNo} kullanımdan kaldırılsın mı?`, message: 'Hasarlı veya iade edilmeyecek kartlar için. Yeniden atanamaz.', label: 'Kullanımdan kaldır' } }[reason];
    if (!(await confirm({ title: t.title, message: t.message, undo: reason === 'RETURNED' ? 'Kartı aynı kişiye yeniden atayabilirsiniz (yeni PIN gerekir).' : 'Geri alınmaz.', confirmLabel: t.label, danger: reason !== 'RETURNED' }))) return;
    await run(async () => { const x = await api<{ endedSessions: number }>(`/dijitai-pass/${p.id}/iade`, { method: 'POST', json: { reason } }); return `${p.serialNo}: ${reason === 'RETURNED' ? 'teslim alındı' : reason === 'LOST' ? 'kayıp bildirildi' : 'kullanımdan kaldırıldı'}${x.endedSessions ? ` · ${x.endedSessions} oturum kapatıldı` : ''}`; });
  };
  const eligible = people.filter((p) => p.eligible === 'OK');
  return (
    <div className="stack">
      {confirmEl}
      <ProcedureNote>Dijitai Pass, işletmenin elindeki fiziksel karttır ve iki türü vardır. QR kartın arka yüzüne atamada QR basılır. NFC kartta numara, ad veya QR yoktur; kart şubedeki yetkili okuyucuda tanımlanır ve her okutmada PIN istenir. Personel ayrılınca “Kartı teslim al” deyin; kart boşa düşer ve başka kişiye atanabilir.</ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card title="Kart envanteri" subtitle={b ? `${b.name}: ${counts.stock} boşta · ${counts.assigned} kişide${counts.lost ? ` · ${counts.lost} kayıp` : ''}` : undefined}>
        <div className="dj-form-row">
          <Field label="İşletme">{(id) => <select id={id} value={bizId} onChange={(e) => setBiz(e.target.value)}>{d.businesses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>
          <Field label="Kart türü">{(id) => <select id={id} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="all">Tümü</option><option value="NFC">NFC kart</option><option value="QR">QR kart</option></select>}</Field>
          <Field label="Envanter no veya kişi ara">{(id) => <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} />}</Field>
        </div>
        {rows.length ? (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Envanter no</th><th>Tür</th><th>Durum</th><th>Kişi</th><th><span className="sr-only">İşlemler</span></th></tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="dj-pass-serial">{p.serialNo}</td>
                    <td>{p.kindLabel}{p.chip ? <><br /><span className="dj-small muted">{p.chip.enrolled ? p.chip.modeLabel : 'Okuyucuda tanımlanmadı'}</span></> : null}</td>
                    <td><StatusBadge tone={PASS_TONE[p.status]}>{p.statusLabel}</StatusBadge></td>
                    <td>{p.holder ? <>{p.holder.name}<br /><span className="dj-small muted">{p.holder.branchName ?? ''}{p.holder.card ? ` · ${p.holder.card.stateLabel}` : ''}</span></> : <span className="muted">—</span>}</td>
                    <td>
                      <span className="dj-row-actions">
                        {p.status === 'IN_STOCK' && d.canManage ? <Button size="sm" variant="primary" onClick={() => setAssign(p)}>Kişiye ata</Button> : null}
                        {p.kind === 'NFC' && d.canManage && (p.status === 'IN_STOCK' || p.status === 'ASSIGNED') ? <Button size="sm" onClick={() => setEnroll(p)}>{p.chip?.enrolled ? 'Okuyucu ve okumalar' : 'Okuyucuda tanımla'}</Button> : null}
                        {p.status === 'ASSIGNED' && d.canManage ? <Button size="sm" onClick={() => void giveBack(p, 'RETURNED')}>Kartı teslim al</Button> : null}
                        {p.status === 'ASSIGNED' || p.status === 'IN_STOCK' ? <Button size="sm" variant="ghost" onClick={() => void giveBack(p, 'LOST')}>Kayıp</Button> : null}
                        {p.status === 'IN_STOCK' && d.canManage ? <Button size="sm" variant="ghost" onClick={() => void giveBack(p, 'RETIRED')}>Kullanımdan kaldır</Button> : null}
                        {p.history.length ? <Button size="sm" variant="ghost" onClick={() => setHist(p)}>Geçmiş</Button> : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState title="Bu seçimde kart yok" reason="Aşağıdan kart ekleyin. Kartlar fiziksel olarak basıldıktan sonra kişiye atanır." />}
      </Card>
      {d.canManage && b ? <PassDesign key={b.id} b={b} run={run} /> : null}
      <Dialog open={!!assign} onClose={() => setAssign(null)} title={assign ? `${assign.serialNo}: kişiye ata` : ''}>
        {assign ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); const emp = new FormData(e.currentTarget).get('emp') as string; if (!emp) return; const pass = assign; const person = eligible.find((x) => x.employeeId === emp); setAssign(null); void run(async () => { const x = await api<Issued & { serialNo: string; replaced: string | null }>(`/dijitai-pass/${pass.id}/ata`, { method: 'POST', json: { employeeId: emp } }); setPrint({ serial: x.serialNo, business: b?.name ?? '', color: b?.passColor ?? null, textColor: b?.passTextColor ?? null, logo: b?.logo ?? null, kind: pass.kind, card: toPrintable(x, person) }); return `${pass.serialNo} ${x.name} kişisine atandı${x.replaced ? `; önceki kartı (${x.replaced}) kapatıldı` : ''}`; }); }}>
            <p className="dj-small muted" style={{ margin: 0 }}>Yalnız etkin şube personeli hesabı olan kişiler listelenir. Kişinin elindeki önceki kart kapanır.{assign.kind === 'NFC' ? ' NFC kartta kişi ilk PIN’ini kendi hesabından belirler.' : ''}</p>
            <Field label="Personel" required>{(id) => <select id={id} name="emp" required defaultValue=""><option value="" disabled>Personel seçin</option>{eligible.map((p) => <option key={p.employeeId} value={p.employeeId}>{p.name}{p.branchName ? ` · ${p.branchName}` : ''}{p.hasLiveCard ? ' (kartı var)' : ''}</option>)}</select>}</Field>
            <Button variant="primary" type="submit">{assign.kind === 'NFC' ? 'Kartı ata' : 'Kartı ata ve bas'}</Button>
          </form>
        ) : null}
      </Dialog>
      <Dialog open={!!hist} onClose={() => setHist(null)} title={hist ? `${hist.serialNo}: kart geçmişi` : ''}>
        {hist ? <ul className="dj-task-list">{hist.history.map((h, i) => <li key={i}><span>{h.employeeName}<br /><span className="dj-small muted">{dateTime(h.from)} – {h.to ? dateTime(h.to) : 'devam ediyor'}{h.endLabel ? ` · ${h.endLabel}` : ''}</span></span></li>)}</ul> : null}
      </Dialog>
      <Dialog open={!!enroll} onClose={() => setEnroll(null)} title={enroll ? `${enroll.serialNo}: NFC okuyucu` : ''}>
        {enroll ? <NfcPanel p={enroll} d={d} onDone={(t) => { setEnroll(null); void run(async () => t); }} /> : null}
      </Dialog>
      {print ? <PassPrintSheet p={print} onDone={() => setPrint(null)} /> : null}
    </div>
  );
}

/** İşletme kart tasarımı: logo, arka plan ve yazı rengi, ön/arka yüz önizlemesi; kart ekleme (tür seçerek). */
function PassDesign({ b, run }: { b: PassBiz; run: (fn: () => Promise<string>) => Promise<void> }) {
  const [count, setCount] = useState('10');
  const [kind, setKind] = useState<'NFC' | 'QR'>('NFC');
  const [color, setColor] = useState(b.passColor ?? '#1b2a4a');
  const [text, setText] = useState(b.passTextColor ?? '#ffffff');
  const [preview, setPreview] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const dirty = color !== (b.passColor ?? '#1b2a4a') || text !== (b.passTextColor ?? '#ffffff');
  const ratio = contrast(color, text);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  return (
    <Card title="Kart tasarımı ve kart ekleme" subtitle={`${b.name} · ön yüz işletmenin logosu ve renkleri, arka yüz Dijitai Pass`}>
      <div className="dj-pass-preview" aria-label="Kart önizlemesi">
        <PassFront business={b.name} color={color} textColor={text} logo={preview ?? b.logo} />
        <PassBack serial="" kind={kind} />
      </div>
      <div className="dj-form-row">
        <Field label="Logo (PNG, JPEG veya WEBP, en çok 256 KB)">{(id) => <input id={id} type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setPreview(f ? URL.createObjectURL(f) : null); }} />}</Field>
        <Field label="Kart rengi">{(id) => <input id={id} type="color" value={color} onChange={(e) => setColor(e.target.value)} />}</Field>
        <Field label="Yazı rengi">{(id) => <input id={id} type="color" value={text} onChange={(e) => setText(e.target.value)} />}</Field>
      </div>
      <p className={`dj-small ${ratio < 4.5 ? '' : 'muted'}`} style={{ margin: 0 }} role="status">Okunabilirlik oranı {ratio.toFixed(1).replace('.', ',')} : 1 {ratio < 4.5 ? '· Yetersiz. En az 4,5 olmalı; yazı rengini değiştirin.' : '· Yeterli'}</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {file ? <Button variant="primary" onClick={() => void run(async () => { const fd = new FormData(); fd.append('logo', file); await api(`/dijitai-pass/isletme/${b.id}/logo`, { method: 'PUT', body: fd }); setFile(null); setPreview(null); return 'Logo kaydedildi'; })}>Logoyu kaydet</Button> : null}
        {b.logo && !file ? <Button variant="ghost" onClick={() => void run(async () => { await api(`/dijitai-pass/isletme/${b.id}/logo`, { method: 'DELETE' }); return 'Logo kaldırıldı'; })}>Logoyu kaldır</Button> : null}
        {dirty ? <Button disabled={ratio < 4.5} onClick={() => void run(async () => { await api(`/dijitai-pass/isletme/${b.id}/renk`, { method: 'PUT', json: { color, textColor: text } }); return 'Kart renkleri kaydedildi'; })}>Renkleri kaydet</Button> : null}
      </div>
      <div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', borderTop: '1px solid var(--dj-border)', paddingTop: 12 }}>
        <Field label="Kart türü">{(id) => <select id={id} value={kind} onChange={(e) => setKind(e.target.value as 'NFC' | 'QR')}><option value="NFC">NFC kart (numarasız, QR’sız)</option><option value="QR">QR kart (09.23)</option></select>}</Field>
        <Field label="Kart sayısı">{(id) => <input id={id} type="number" min={1} max={200} value={count} onChange={(e) => setCount(e.target.value)} style={{ width: 100 }} />}</Field>
        <Button onClick={() => void run(async () => { const x = await api<{ serials: string[] }>('/dijitai-pass/uret', { method: 'POST', json: { businessId: b.id, count: Number(count), kind } }); return `${x.serials.length} ${kind === 'NFC' ? 'NFC' : 'QR'} kart envantere eklendi (${x.serials[0]} – ${x.serials[x.serials.length - 1]}). Envanter numarası kartta basılı değildir.`; })}>Kartları envantere ekle</Button>
      </div>
    </Card>
  );
}

/** NFC kartı yetkili okuyucuda tanımlama, simülasyon okutması (yalnız geliştirme) ve okuma geçmişi */
function NfcPanel({ p, d, onDone }: { p: PassRow; d: PassResp; onDone: (t: string) => void }) {
  const h = useApi<NfcRead[]>(`/dijitai-pass/${p.id}/okumalar`);
  const [dev, setDev] = useState(d.readers[0]?.id ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function enrollNow() {
    if (busy || !dev) return;
    setBusy(true); setErr(null);
    try { await api(`/dijitai-pass/${p.id}/nfc-tanimla`, { method: 'POST', json: { deviceId: dev } }); onDone(`${p.serialNo} okuyucuda tanımlandı (simülasyon, gerçek kart değil)`); }
    catch (e) { setErr(msgOf(e)); } finally { setBusy(false); }
  }
  return (
    <div className="stack">
      {!d.nfcSimulator ? <Alert tone="warning" title="Gerçek NFC okuyucu entegrasyonu henüz doğrulanmadı">Bu ortamda kart tanımlama kapalıdır. Güvenli kart (NTAG 424 DNA) ve okuyucu ile saha doğrulaması yapılmadan NFC kullanıma açılmaz.</Alert> : <Alert tone="info" title="Simülasyon kipi">Gerçek donanım yok; tanımlama ve okutmalar yazılım benzetimiyle yapılır. Canlı kullanım için hazır değildir.</Alert>}
      {err ? <Alert tone="critical" title={err} /> : null}
      {d.readers.length ? (
        <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <Field label="Yetkili okuyucu">{(id) => <select id={id} value={dev} onChange={(e) => setDev(e.target.value)}>{d.readers.map((r) => <option key={r.id} value={r.id}>{r.label} · {r.branchName}</option>)}</select>}</Field>
          <Button variant="primary" busy={busy} disabled={!d.nfcSimulator} onClick={() => void enrollNow()}>{p.chip?.enrolled ? 'Yeniden tanımla' : 'Okuyucuda tanımla'}</Button>
        </div>
      ) : <EmptyState title="NFC okuyucu yok" reason="Yetkili cihazlar bölümünde bir şube cihazını NFC okuyucu olarak işaretleyin." />}
      <h3 className="dj-small" style={{ margin: 0 }}>Okuma geçmişi</h3>
      {h.data ? (h.data.length ? (
        <ul className="dj-task-list">{h.data.map((x, i) => <li key={i}><span><StatusBadge tone={x.ok ? 'good' : 'critical'}>{x.resultLabel}</StatusBadge> {x.purposeLabel}<br /><span className="dj-small muted">{dateTime(x.at)} · {x.device} · {x.branch}{x.user ? ` · ${x.user}` : ''}</span></span></li>)}</ul>
      ) : <p className="muted dj-small" style={{ margin: 0 }}>Henüz okuma yok.</p>) : <Loading />}
    </div>
  );
}

function hexRgb(h: string): [number, number, number] {
  const n = parseInt(h.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** WCAG kontrast oranı (sunucu da aynı kuralla 4,5 altını reddeder) */
function contrast(a: string, b: string): number {
  const lum = (h: string) => hexRgb(h).map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
