'use client';
import { FormEvent, useState, type ReactNode } from 'react';
import { Brandmark, ThemeSelect } from '@/components/brand';
import { api, ApiError, newKey } from '@/lib/api';
import { useApi, useSubmit, type Me } from '@/lib/hooks';
import { DOC_TYPE_LABEL, DOC_TYPES, date, sentences } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, SearchSelect, Segmented, StatusBadge, type Tone, useConfirm } from '@/components/ui';
import { DraftReview, PhotoStart, type Draft } from './draft';
import { InstallHint } from '@/components/install-hint';
import { PaidFromPicker, PAID_FROM_SHORT, type PaidFrom } from '@/components/paid-from';
import { DocPicker } from '@/components/doc-picker';
import { DayEndWizard } from './day-end';
import { MyShiftCard, RecordsView, RequestsView, ScheduleView, TasksView, TeamView, type StaffView } from './staff';
import { GroupsView, LeaveView, ResponsibilityView, TeamHome, type TeamView as TeamSubView } from './team-center';
import { MobileHome, useMobilePanel } from './mobile';
import { BranchAccount, StepUpCard, switchUser, TerminalGuard } from './account';

interface Expense { id: string; date: string; amount: string; category: string; description: string; paidFrom: PaidFrom; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'; statusLabel: string; autoApproved: boolean; reason: string | null; documents: (string | null)[]; reimbursed: string | null }
interface Durum {
  /** Paket 09.30: kasa vardiyası, gün sonu, kasa devri, nakit teslimi ve kasadan masraf yetkisi */
  canCash?: boolean;
  branch: { id: string; name: string };
  business: { id: string; name: string };
  today: string;
  hours: { opensAt: string | null; closesAt: string | null; closedDay: boolean; defined: boolean };
  cash: { id: string; name: string } | null;
  shift: null | { id: string; mine: boolean; openedBy: string; openedAt: string; businessDate: string; lateOpen: boolean; documents: { id: string; docType: string | null; fileName: string }[] };
  handoverToMe: null | { id: string; from: string; createdAt: string };
  handoverFromMe: null | { id: string; to: string; createdAt: string };
  colleagues: { id: string; name: string }[];
  categories: { id: string; name: string; parentId: string | null }[];
  employees: { id: string; name: string }[];
  limits: { autoApproveLimit: string; documentRequiredAbove: string };
  expenses: Expense[];
  todayClose: null | { closedAt: string; by: string; salesStatus: string; salesLabel: string };
  remittances: { id: string; amount: string; createdAt: string; carrier: string | null; status: string; statusLabel: string; canCancel: boolean }[];
  dayEnds: DayEndItem[];
  terminalCount: number;
  ocrOn?: boolean;
  recentCategoryIds?: string[];
}
interface DayEndItem { id: string; date: string; status: 'SUBMITTED' | 'CORRECTION' | 'DONE'; statusLabel: string; correctionReason: string | null; version: number; totals: { cash: string; pos: string; other: string; total: string } }
type Panel = 'open' | 'close' | 'dayend' | 'fix' | 'handover' | 'receive' | 'expense' | 'doc' | 'photo' | 'remit' | null;
type Tab = 'dayend' | 'expense' | 'remit';
const STATUS_TONE: Record<Expense['status'], Tone> = { PENDING: 'warning', APPROVED: 'good', REJECTED: 'critical', CANCELLED: 'neutral' };
const time = (iso: string) => new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' });

/**
 * Şube paneli: yalnız şube personeli. Telefonda tek elle kullanım için tasarlandı. Kasa sayımları "kör"dür:
 * sistemin beklediği tutar gösterilmez, fark merkezde incelenir. Bakiye, defter ve başka şube verisi yoktur.
 */
export default function BranchPanel() {
  const me = useApi<Me>('/auth/ben');
  const d = useApi<Durum>(me.data?.user.role === 'BRANCH_STAFF' ? '/sube/durum' : null);
  const drafts = useApi<Draft[]>(me.data?.user.role === 'BRANCH_STAFF' ? '/sube/taslaklar' : null);
  const [panel, setPanel] = useState<Panel>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [fixId, setFixId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('dayend');
  const [done, setDone] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const [confirmEl, confirm] = useConfirm();
  // Paket 09.13: şube yöneticisi ek bölümleri (ekip, haftalık vardiya, çalışma). Bildirim bağlantısı ?b= ile açar.
  // Paket 09.32: ekip merkezi alt görünümleri (vardiya grupları, sorumluluk dağılımı, izin talepleri)
  const [view, setView] = useState<'home' | StaffView | TeamSubView>(() => {
    if (typeof window === 'undefined') return 'home';
    const b = new URLSearchParams(window.location.search).get('b');
    return b === 'vardiya' ? 'schedule' : b === 'ekip' ? 'team' : b === 'calisma' ? 'records' : b === 'gorevler' ? 'tasks' : b === 'mesai-talepleri' ? 'requests' : b === 'gruplar' ? 'groups' : b === 'sorumluluk' ? 'resp' : b === 'izin' ? 'leaves' : 'home';
  });
  const isManager = !!me.data?.user.permissions.includes('branch_manager');
  const shared = !!me.data?.user.sharedDevice;
  const terminal = me.data?.terminal ?? null;
  const [accountOpen, setAccountOpen] = useState(false);
  // Ara paket 09.24: şubede telefonla personel paneli açıksa üstte kişisel günlük ekran; kapalıysa eski düzen
  const mobile = useMobilePanel(me.data?.user.role === 'BRANCH_STAFF');
  const mobileOn = !!mobile.data?.enabled;
  if (me.data && me.data.user.role !== 'BRANCH_STAFF') {
    if (typeof window !== 'undefined') window.location.replace(me.data.home);
    return <Loading label="Yönlendiriliyor…" />;
  }
  // Paket 09.23: çıkış sunucu oturumunu kapatır, önbelleği temizler; ortak cihazda giriş ekranı yeniden yüklenir
  const logout = () => switchUser(shared ? '/sube/giris' : '/sube/giris?parola=1');
  const finish = async (msg: { tone: Tone; title: string; text?: string }) => { setPanel(null); setDraftId(null); setFixId(null); setDone(msg); await Promise.all([d.reload(), drafts.reload()]); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const openDraft = (id: string) => { setDraftId(id); setPanel('photo'); };
  const closePhoto = () => { setPanel(null); setDraftId(null); void drafts.reload(); };
  const raw = d.data;
  // Kasa yetkisi yoksa kasa işlemleri hiç gösterilmez (sunucu da reddeder); kasadan masraf seçeneği kalkar
  const canCash = raw?.canCash !== false;
  const data = raw ? (canCash ? raw : { ...raw, cash: null }) : raw;
  const s = data?.shift;
  const myShift = !!s?.mine;
  const branchRequired = d.error?.code === 'BRANCH_REQUIRED';
  const fixes = data?.dayEnds.filter((x) => x.status === 'CORRECTION') ?? [];
  const pendingCount = { dayend: data?.dayEnds.filter((x) => x.status !== 'DONE').length ?? 0, expense: data?.expenses.filter((x) => x.status === 'PENDING').length ?? 0, remit: data?.remittances.filter((x) => x.status === 'PENDING').length ?? 0 };

  const cancelHandover = async () => {
    if (!data?.handoverFromMe) return;
    if (!(await confirm({ title: 'Kasa devri geri alınsın mı?', message: `${data.handoverFromMe.to} henüz teslim almadı. Geri alırsanız vardiyanız yeniden açılır.`, undo: 'Gerekirse kasayı yeniden devredebilirsiniz.', confirmLabel: 'Devri geri al' }))) return;
    try { await api(`/sube/devir/${data.handoverFromMe.id}/iptal`, { method: 'POST' }); await finish({ tone: 'info', title: 'Kasa devri geri alındı', text: 'Vardiyanız yeniden açık.' }); }
    catch (e) { setDone({ tone: 'critical', title: 'Geri alınamadı', text: e instanceof ApiError ? e.message : 'Tekrar deneyin' }); }
  };

  const cancelRemit = async (id: string) => {
    if (!(await confirm({ title: 'Nakit gönderimi geri alınsın mı?', message: 'Merkez henüz teslim almadı. Para kasada kalıyorsa geri alın.', undo: 'Gerekirse yeniden bildirebilirsiniz.', confirmLabel: 'Gönderimi geri al' }))) return;
    try { await api(`/sube/merkeze-nakit/${id}/iptal`, { method: 'POST' }); await finish({ tone: 'info', title: 'Nakit gönderimi geri alındı' }); }
    catch (e) { setDone({ tone: 'critical', title: 'Geri alınamadı', text: e instanceof ApiError ? e.message : 'Tekrar deneyin' }); }
  };

  return (
    <>
      <header className="apptop">
        <span className="row" style={{ alignItems: 'center', gap: 10 }}>
          <Brandmark width={88} />
          <span className="apptop-sub">{data?.branch.name ?? 'Şube paneli'}</span>
        </span>
        <div className="row" style={{ alignItems: 'center' }}>
          <span className="dj-branch-who">{me.data?.user.name}{shared ? <span className="dj-small muted"> · ortak cihaz</span> : null}</span>
          <button className="dj-btn" data-size="sm" data-variant={shared ? 'primary' : undefined} onClick={() => void logout()} data-testid="cikis">{shared ? 'Çıkış / Personel değiştir' : 'Çıkış yap'}</button>
        </div>
      </header>
      {shared && terminal ? <TerminalGuard terminal={terminal} locked={me.data?.user.locked} /> : null}
      <main className={`main dj-branch${view === 'schedule' ? ' dj-branch-wide' : ''}`}>
        <ErrorState error={me.error ?? (branchRequired ? null : d.error)} onRetry={d.reload} />
        {branchRequired ? <Alert tone="warning" title="Şube seçilemedi">Birden çok şubede yetkiniz var. Çalıştığınız şubedeki QR kodu okutarak yeniden giriş yapın. <button className="dj-linklike" onClick={() => void logout()}>Çıkış yap</button></Alert> : null}
        {me.data?.user.stepUpAvailable ? <StepUpCard onDone={() => window.location.reload()} /> : null}
        {(me.loading || (d.loading && !data)) && !d.error ? <Loading /> : null}
        {data && view !== 'home' && isManager ? (
          <div className="stack">
            <div className="row dj-noprint" style={{ alignItems: 'center', gap: 8 }}>
              <Button size="sm" onClick={() => { setView('home'); window.history.replaceState(null, '', '/sube'); }}>‹ Ana ekran</Button>
              <div className="dj-seg-scroll"><Segmented label="Şube yönetimi" value={view} onChange={setView} options={[{ value: 'groups', label: 'Vardiya grupları' }, { value: 'schedule', label: 'Haftalık vardiya' }, { value: 'records', label: 'Çalışma' }, { value: 'resp', label: 'Sorumluluklar' }, { value: 'team', label: 'Ekibim' }, { value: 'tasks', label: 'Görevler' }, { value: 'leaves', label: 'İzin talepleri' }, { value: 'requests', label: 'Mesai talepleri' }]} /></div>
            </div>
            {view === 'schedule' ? <ScheduleView /> : view === 'records' ? <RecordsView /> : view === 'tasks' ? <TasksView /> : view === 'requests' ? <RequestsView /> : view === 'groups' ? <GroupsView /> : view === 'resp' ? <ResponsibilityView /> : view === 'leaves' ? <LeaveView /> : <TeamView />}
          </div>
        ) : null}
        {data && (view === 'home' || !isManager) ? (
          <div className="stack">
            <section className="dj-branch-head" aria-label="Bugün">
              <div>
                <h1>{data.branch.name}</h1>
                <p className="muted">{data.business.name} · {date(data.today)}{data.hours.defined ? (data.hours.closedDay ? ' · Bugün kapalı gün' : ` · ${data.hours.opensAt}–${data.hours.closesAt}`) : ''}</p>
              </div>
              {canCash ? <ShiftBadge d={data} /> : null}
            </section>
            {shared ? <p className="dj-small muted" role="note" style={{ margin: 0 }}>Ortak şube cihazındasınız. İşiniz bitince “Çıkış / Personel değiştir”e dokunun. {terminal?.lockMinutes ?? 2} dakika işlem yapılmazsa ekran kilitlenir, {terminal?.closeMinutes ?? 15} dakikada oturum kapanır.</p> : (
<InstallHint who="Şube paneli" />
            )}
            {done ? <Alert tone={done.tone} title={done.title} action={<button className="dj-linklike" onClick={() => setDone(null)}>Kapat</button>}>{done.text}</Alert> : null}
            {canCash && !data.cash ? <Alert tone="warning" title="Şube kasası tanımlı değil">Vardiya ve kasadan masraf girişi için merkez yöneticisi şubenin kasasını seçmeli. Kendi cebinizden yaptığınız masrafı yine de girebilirsiniz.</Alert> : null}

            {/* Sabah: önce vardiyam ve ekip (açılış); gün içi: masraf/belge; akşam: gün sonu */}
            <MobileHome p={mobile} shared={shared} />
            {phase(data) === 'morning' && !mobileOn ? <MyShiftCard /> : null}
            {phase(data) === 'morning' && isManager ? <TeamHome onOpen={setView} onTeam={setView} onDayEnd={canCash ? () => setPanel('dayend') : undefined} /> : null}
            {/* Ana eylem: telefonla personel paneli açıksa mesai (yukarıda). Kasa ve masraf işlemleri ikincil, tek bölümde. */}
            <SecondaryActions collapsed={mobileOn && !myShift && !data.handoverToMe} canCash={canCash}>
            {/* Sıradaki iş: duruma göre tek kasa eylemi (yalnız kasa yetkilisi) */}
            {canCash ? <NextAction d={data} myShift={myShift} onPanel={(p) => { if (p === 'photo') setDraftId(null); setPanel(p); }} onCancelHandover={cancelHandover} /> : null}
            {fixes.length ? (
              <Card title="Düzeltme istenen gönderiler">
                <ul className="dj-draft-list">
                  {fixes.map((x) => (
                    <li key={x.id}>
                      <span><strong>Gün sonu {date(x.date)}</strong><br /><span className="dj-small">Merkez: {x.correctionReason}</span></span>
                      <Button size="sm" variant="primary" onClick={() => { setFixId(x.id); setPanel('fix'); }}>Gün sonunu düzelt</Button>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            <section className="dj-branch-actions" aria-label="İşlemler">
              <Button variant={myShift && !closingTime(data) ? 'primary' : 'secondary'} onClick={() => { setDraftId(null); setPanel('photo'); }}>Fiş çek</Button>
              <Button onClick={() => setPanel('expense')}>Fişsiz masraf gir</Button>
              {myShift && canCash ? <Button onClick={() => setPanel('remit')}>Nakit teslim et</Button> : null}
              {myShift ? <Button onClick={() => setPanel('handover')} disabled={!data.colleagues.length} title={!data.colleagues.length ? 'Şubede başka personel hesabı yok' : undefined}>Kasayı devret</Button> : null}
              {myShift ? <Button onClick={() => setPanel('doc')}>Belge ekle</Button> : null}
              {/* Kapanış saatinde "Gün sonu gir" üstteki Sıradaki iş kartında; burada tekrar edilmez */}
              {myShift && !closingTime(data) ? <Button onClick={() => setPanel('dayend')}>Gün sonu gir</Button> : null}
            </section>
            </SecondaryActions>

            {phase(data) === 'evening' && isManager ? <TeamHome onOpen={setView} onTeam={setView} onDayEnd={canCash ? () => setPanel('dayend') : undefined} /> : null}

            {myShift && s.documents.length ? (
              <Card title="Bu vardiyanın belgeleri">
                <ul className="dj-branch-list">{s.documents.map((x) => <li key={x.id}><StatusBadge tone="info">{DOC_TYPE_LABEL[x.docType ?? 'DIGER']}</StatusBadge> <span className="dj-branch-file">{x.fileName}</span></li>)}</ul>
              </Card>
            ) : null}

            {drafts.data?.length ? (
              <Card title="Tamamlanmamış masraflar" subtitle="Fotoğrafı çekilmiş ama henüz gönderilmemiş">
                <ul className="dj-draft-list">
                  {drafts.data.map((x) => (
                    <li key={x.id}>
                      <span>{x.read?.vendorName.value ?? x.suggestion?.description ?? 'Belge'}{x.suggestion?.amount ? <> · <Money value={x.suggestion.amount} /></> : null} <StatusBadge tone={x.status === 'READING' ? 'info' : 'warning'}>{x.statusLabel}</StatusBadge></span>
                      <Button size="sm" onClick={() => openDraft(x.id)}>Kontrol et ve gönder</Button>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            {phase(data) === 'day' && !mobileOn ? <MyShiftCard /> : null}
            {phase(data) === 'day' && isManager ? <TeamHome onOpen={setView} onTeam={setView} onDayEnd={canCash ? () => setPanel('dayend') : undefined} /> : null}

            <Card id="gonderilerim" title="Gönderilerim" subtitle="Merkeze gönderdiğiniz gün sonu, masraf ve nakit teslimleri. Bekleyenler merkez kararıyla sonuçlanır.">
              {canCash ? <Segmented label="Gönderi türü" value={tab} onChange={setTab} options={[
                { value: 'dayend', label: `Gün sonu${pendingCount.dayend ? ` (${pendingCount.dayend})` : ''}` },
                { value: 'expense', label: `Masraf${pendingCount.expense ? ` (${pendingCount.expense})` : ''}` },
                { value: 'remit', label: `Nakit${pendingCount.remit ? ` (${pendingCount.remit})` : ''}` },
              ]} /> : null}
              {tab === 'dayend' && canCash ? (
                data.dayEnds.length ? (
                  <ul className="dj-draft-list">
                    {data.dayEnds.map((x) => (
                      <li key={x.id}>
                        <span>{date(x.date)} · <Money value={x.totals.total} /> <StatusBadge tone={x.status === 'CORRECTION' ? 'critical' : x.status === 'SUBMITTED' ? 'warning' : 'good'}>{x.statusLabel}</StatusBadge>{x.correctionReason ? <><br /><span className="dj-small">Merkez: {x.correctionReason}</span></> : null}</span>
                        {x.status === 'CORRECTION' ? <Button size="sm" onClick={() => { setFixId(x.id); setPanel('fix'); }}>Düzelt</Button> : null}
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Henüz gün sonu göndermediniz" reason="Vardiya sonunda “Gün sonu gir” ile nakit ve POS tutarlarını girip kasayı sayın." />
              ) : null}
              {tab === 'expense' || !canCash ? (data.expenses.length ? <ExpenseList items={data.expenses} onDone={finish} /> : <EmptyState title="Henüz masraf girmediniz" reason="Şube için yaptığınız harcamada “Fiş çek” ile fişin fotoğrafını çekin veya “Fişsiz masraf gir” ile tutarı yazın." />) : null}
              {tab === 'remit' && canCash ? (
                data.remittances.length ? (
                  <ul className="dj-draft-list">
                    {data.remittances.map((r) => (
                      <li key={r.id}>
                        <span><Money value={r.amount} /> · {time(r.createdAt)}{r.carrier ? ` · ${r.carrier}` : ''} <StatusBadge tone={r.status === 'PENDING' ? 'warning' : r.status === 'RECEIVED' ? 'good' : r.status === 'DISPUTED' ? 'critical' : 'neutral'}>{r.statusLabel}</StatusBadge></span>
                        {r.canCancel && myShift ? <Button size="sm" onClick={() => cancelRemit(r.id)}>Geri al</Button> : null}
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Nakit teslimi yok" reason="Kasadan merkeze para gönderdiğinizde “Nakit teslim et” ile bildirin; merkez sayıp teslim alır." />
              ) : null}
              <p className="dj-small muted" style={{ margin: 0 }}>{Number(data.limits.autoApproveLimit) > 0 ? `${fmt(data.limits.autoApproveLimit)} ₺'ye kadar kasa masrafları kendiliğinden onaylanır; üstü merkez onayına gider.` : 'Tüm masraflar merkez onayına gider.'}</p>
            </Card>

            {phase(data) === 'evening' && !mobileOn ? <MyShiftCard /> : null}

            <details className="dj-branch-more" id="hesabim" open={accountOpen || undefined} onToggle={(e) => setAccountOpen((e.target as HTMLDetailsElement).open)}>
              <summary>Hesabım ve görünüm</summary>
              <div className="stack">
                <BranchAccount />
                <ThemeSelect />
              </div>
            </details>
          </div>
        ) : null}

        <Dialog open={panel === 'open'} onClose={() => setPanel(null)} title="Kasa vardiyasını aç">
          {panel === 'open' ? (
          <CountForm label="Kasada saydığınız para" hint="Kasadaki tüm nakdi sayın. Sistemdeki tutar size gösterilmez; fark varsa merkez inceler." submit="Kasa vardiyasını aç"
            onSubmit={async (v) => { const r = await api<{ late: boolean }>('/sube/vardiya-ac', { method: 'POST', json: v }); await finish({ tone: 'good', title: 'Vardiya açıldı', text: r.late ? 'Açılış saatinden geç açıldığı merkeze bildirildi.' : undefined }); }} />
          ) : null}
        </Dialog>
        <Dialog open={panel === 'receive'} onClose={() => setPanel(null)} title="Kasayı teslim al">
          {panel === 'receive' ? (
          <CountForm label="Kasada saydığınız para" hint="Devreden kişinin söylediği tutar size gösterilmez. Kendi saydığınızı girin." submit="Teslim al"
            onSubmit={async (v) => { const r = await api<{ matched: boolean }>(`/sube/devir/${data!.handoverToMe!.id}/teslim-al`, { method: 'POST', json: v }); await finish(r.matched ? { tone: 'good', title: 'Kasa teslim alındı', text: 'Sayımlar tutuyor. Vardiyanız açıldı.' } : { tone: 'warning', title: 'Kasa teslim alındı, sayımlar farklı', text: 'Fark merkeze bildirildi. Vardiyanız açıldı.' }); }} />
          ) : null}
        </Dialog>
        <Dialog open={panel === 'handover'} onClose={() => setPanel(null)} title="Kasayı devret">
          {panel === 'handover' && data ? <HandoverForm colleagues={data.colleagues} onSubmit={async (v) => { const r = await api<{ to: string }>('/sube/kasa-devret', { method: 'POST', json: v }); await finish({ tone: 'info', title: 'Kasa devredildi', text: `${r.to} kasayı sayıp teslim alınca devir tamamlanır.` }); }} /> : null}
        </Dialog>
        <Dialog open={panel === 'dayend'} onClose={() => setPanel(null)} title="Gün sonu">
          {panel === 'dayend' ? <DayEndWizard onDone={finish} /> : null}
        </Dialog>
        <Dialog open={panel === 'fix'} onClose={() => { setPanel(null); setFixId(null); }} title="Gün sonunu düzelt">
          {panel === 'fix' && fixId ? <DayEndWizard correctionId={fixId} onDone={finish} /> : null}
        </Dialog>
        <Dialog open={panel === 'remit'} onClose={() => setPanel(null)} title="Nakit teslim et">
          {panel === 'remit' ? <RemitForm onSubmit={async (v) => { await api('/sube/merkeze-nakit', { method: 'POST', json: v }); await finish({ tone: 'info', title: 'Nakit gönderimi bildirildi', text: 'Merkez sayıp teslim alınca tamamlanır. Gün sonunda kasada kalan parayı sayın.' }); }} /> : null}
        </Dialog>
        <Dialog open={panel === 'photo'} onClose={closePhoto} title={draftId ? 'Masrafı kontrol et' : 'Fiş çek'}>
          {panel === 'photo' && data ? (draftId ? <DraftReview id={draftId} ctx={data} onDone={finish} onDiscard={finish} /> : <PhotoStart ocrOn={!!data.ocrOn} onCreated={(x) => { setDraftId(x.id); void drafts.reload(); }} />) : null}
        </Dialog>
        <Dialog open={panel === 'expense'} onClose={() => setPanel(null)} title="Fişsiz masraf gir">
          {panel === 'expense' && data ? <ExpenseForm d={data} onDone={finish} /> : null}
        </Dialog>
        <Dialog open={panel === 'doc'} onClose={() => setPanel(null)} title="Belge ekle">
          {panel === 'doc' ? (
          <DocForm path="/sube/belge" hint="Z raporu, POS gün sonu slipi, irsaliye gibi vardiya belgeleri." onDone={(m) => finish(m)} />
          ) : null}
        </Dialog>
        {confirmEl}
      </main>
    </>
  );
}

const fmt = (v: string) => Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/**
 * Paket 09.30: kasa, masraf ve belge işlemleri. Telefonla personel paneli açıkken ana eylem mesai olduğundan bu bölüm
 * kapalı başlar (kasa kişide açıksa veya devir bekliyorsa açık).
 */
function SecondaryActions({ collapsed, canCash, children }: { collapsed: boolean; canCash: boolean; children: ReactNode }) {
  if (!collapsed) return <>{children}</>;
  return (
    <details className="dj-branch-more" data-testid="diger-islemler">
      <summary>{canCash ? 'Kasa, masraf ve belge işlemleri' : 'Masraf işlemleri'}</summary>
      <div className="stack">{children}</div>
    </details>
  );
}

function ShiftBadge({ d }: { d: Durum }) {
  if (d.handoverToMe) return <StatusBadge tone="warning">Teslim almanız bekleniyor</StatusBadge>;
  if (d.handoverFromMe) return <StatusBadge tone="info">Devir onayı bekleniyor</StatusBadge>;
  if (!d.shift) return <StatusBadge tone="neutral">Kasa vardiyası kapalı</StatusBadge>;
  if (d.shift.mine) return <StatusBadge tone="good">Kasa sizde · {time(d.shift.openedAt)}</StatusBadge>;
  return <StatusBadge tone="info">Kasa: {d.shift.openedBy}</StatusBadge>;
}

/** Kapanışa 30 dakika kala (veya kapanış saati tanımlı değilse 20:00'den sonra) "Gün sonu gir" öne çıkar */
/** Günün evresi: sabah (vardiya açılışı), gün içi (masraf/belge), akşam (gün sonu). İstanbul saatine göre. */
function phase(d: Durum): 'morning' | 'day' | 'evening' {
  if (closingTime(d)) return 'evening';
  const h = Number(new Date().toLocaleTimeString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Istanbul' }).slice(0, 2));
  return h < 11 && !d.shift ? 'morning' : 'day';
}

function closingTime(d: Durum): boolean {
  if (!d.shift?.mine) return false;
  const now = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul', hour12: false });
  const m = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  const close = d.hours.defined && d.hours.closesAt ? m(d.hours.closesAt) : 20 * 60;
  const nowM = m(now);
  // Gece yarısını geçen kapanış (ör. 02:00): kapanış öncesi gece saatleri de kapanış zamanı sayılır
  if (d.shift.businessDate !== d.today) return true;
  return close < 6 * 60 ? nowM >= 20 * 60 || nowM < close : nowM >= close - 30;
}

/** Sıradaki iş: duruma göre tek ana eylem (vardiya yoksa aç, açıkken fiş çek, kapanışta gün sonu) */
function NextAction({ d, myShift, onPanel, onCancelHandover }: { d: Durum; myShift: boolean; onPanel: (p: Panel) => void; onCancelHandover: () => void }) {
  const s = d.shift;
  if (d.handoverToMe) return <Card title="Size kasa devredildi" subtitle={`${d.handoverToMe.from} kasayı ${time(d.handoverToMe.createdAt)} saatinde size devretti. Kasadaki parayı sayın ve girin.`}><Button variant="primary" onClick={() => onPanel('receive')}>Kasayı sayıp teslim al</Button></Card>;
  if (d.handoverFromMe) return <Card title="Kasa devri onay bekliyor" subtitle={`${d.handoverFromMe.to} kasayı sayıp teslim alınca devir tamamlanır.`}><Button onClick={onCancelHandover}>Devri geri al</Button></Card>;
  if (!d.cash) return null;
  if (!s && d.todayClose) return <Card title="Bugünün gün sonu yapıldı" subtitle={`${d.todayClose.by} ${time(d.todayClose.closedAt)} saatinde günü kapattı. Satışlar: ${d.todayClose.salesLabel.toLocaleLowerCase('tr')}.`}><Button variant="primary" onClick={() => onPanel('open')}>Kasa vardiyasını aç</Button></Card>;
  if (!s) return <Card title="Kasa: vardiya kapalı" subtitle="Kasayı kullanmadan önce kasadaki parayı sayıp kasa vardiyasını açın. Mesai başlatmaktan ayrı bir işlemdir."><Button variant="primary" onClick={() => onPanel('open')}>Kasa vardiyasını aç</Button></Card>;
  if (!myShift) return <Card title="Kasa başka personelde" subtitle={`Açık kasa vardiyası ${s.openedBy} üzerinde (${time(s.openedAt)}). Kasayı devralmak için ondan kasa devri isteyin.`}><span /></Card>;
  if (closingTime(d)) return <Card title="Sıradaki iş: gün sonu" subtitle={`Nakit ve ${d.terminalCount ? `${d.terminalCount} POS cihazının` : 'kartlı'} tutarlarını girin, belgeleri ekleyin, kasayı sayın.`}><Button variant="primary" onClick={() => onPanel('dayend')}>Gün sonu gir</Button></Card>;
  // Olağan vardiya: ayrı kart yok; aşağıdaki işlemlerde "Fiş çek" zaten birincil (aynı düğme iki kez gösterilmez)
  return null;
}

function CountForm({ label, hint, submit, onSubmit }: { label: string; hint: string; submit: string; onSubmit: (v: { counted: string; note?: string }) => Promise<void> }) {
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const save = useSubmit(async () => onSubmit({ counted: normalizeAmount(counted), ...(note.trim() ? { note: note.trim() } : {}) }));
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label={label} hint={hint}>{(id) => <MoneyInput id={id} value={counted} onChange={setCounted} required />}</Field>
      <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />}</Field>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!counted.trim()}>{submit}</Button></div>
    </form>
  );
}

function HandoverForm({ colleagues, onSubmit }: { colleagues: { id: string; name: string }[]; onSubmit: (v: { toUserId: string; counted: string; note?: string }) => Promise<void> }) {
  const [to, setTo] = useState(colleagues.length === 1 ? colleagues[0].id : '');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const save = useSubmit(async () => onSubmit({ toUserId: to, counted: normalizeAmount(counted), ...(note.trim() ? { note: note.trim() } : {}) }));
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Teslim alacak kişi">{(id) => <select id={id} value={to} onChange={(e) => setTo(e.target.value)} required><option value="">Seçin</option>{colleagues.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>
      <Field label="Kasada saydığınız para" hint="Teslim alan kişi de kendisi sayacak. İki sayım farklıysa merkez inceler.">{(id) => <MoneyInput id={id} value={counted} onChange={setCounted} required />}</Field>
      <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />}</Field>
      {save.error ? <Alert tone="critical" title="Devredilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!to || !counted.trim()}>Kasayı devret</Button></div>
    </form>
  );
}

function RemitForm({ onSubmit }: { onSubmit: (v: { idempotencyKey: string; amount: string; carrier?: string; note?: string }) => Promise<void> }) {
  const [key] = useState(newKey);
  const [amount, setAmount] = useState('');
  const [carrier, setCarrier] = useState('');
  const [note, setNote] = useState('');
  const save = useSubmit(async () => onSubmit({ idempotencyKey: key, amount: normalizeAmount(amount), ...(carrier.trim() ? { carrier: carrier.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) }));
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Gönderdiğiniz tutar" hint="Kasadan çıkarıp merkeze gönderdiğiniz nakit. Merkez ayrıca sayar.">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Parayı götüren kişi" optional>{(id) => <input id={id} value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={80} autoComplete="off" />}</Field>
      <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />}</Field>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!amount.trim() || !Number(normalizeAmount(amount))}>Gönderimi bildir</Button></div>
    </form>
  );
}

function FilePick({ file, setFile, docType, setDocType }: { file: File | null; setFile: (f: File | null) => void; docType: string; setDocType: (v: string) => void }) {
  return (
    <>
      <div className="dj-field">
        <span className="dj-field-label">Belge fotoğrafı <span className="muted">(isteğe bağlı)</span></span>
        {file ? (
          <div className="dj-file-pick"><span className="dj-branch-file">{file.name}</span><button type="button" className="dj-linklike" onClick={() => setFile(null)}>Kaldır</button></div>
        ) : <DocPicker compact onPick={setFile} />}
        <span className="dj-field-hint">Fiş, fatura, dekont. Kamera izni yoksa galeriden veya PDF seçin (en çok 10 MB).</span>
      </div>
      {file ? (
        <Field label="Belge türü" hint="Boş bırakırsanız sistem türünü önerir">{(id) => (
          <select id={id} value={docType} onChange={(e) => setDocType(e.target.value)}>
            <option value="">Otomatik tanı</option>
            {DOC_TYPES.map((t) => <option key={t} value={t}>{DOC_TYPE_LABEL[t]}</option>)}
          </select>
        )}</Field>
      ) : null}
    </>
  );
}

function ExpenseForm({ d, onDone }: { d: Durum; onDone: (m: { tone: Tone; title: string; text?: string }) => Promise<void> }) {
  const [key] = useState(newKey);
  const [amount, setAmount] = useState('');
  const [categoryId, setCat] = useState('');
  const [description, setDesc] = useState('');
  const [paidFrom, setPaidFrom] = useState<PaidFrom>(d.cash ? 'CASH' : 'EMPLOYEE');
  const [employeeId, setEmp] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [docType, setDocType] = useState('');
  const save = useSubmit(async () => {
    const f = new FormData();
    f.set('idempotencyKey', key);
    f.set('amount', normalizeAmount(amount));
    f.set('categoryId', categoryId);
    f.set('description', description.trim());
    f.set('paidFrom', paidFrom);
    if (paidFrom === 'EMPLOYEE') f.set('employeeId', employeeId);
    if (file) { f.set('file', file); if (docType) f.set('docType', docType); }
    const r = await api<{ status: string; autoApproved: boolean; reasons: string[]; document: null | { docType: string; duplicateOf: unknown }; documentMissing?: null | { label: string } }>('/sube/masraf', { method: 'POST', body: f });
    const docNote = r.document ? `Belge: ${DOC_TYPE_LABEL[r.document.docType] ?? 'Diğer'}` : '';
    // Paket 10.2: belge alanı doluysa masraf kaydedilir, belge eksik işaretlenir; personel açıkça bilgilendirilir
    if (r.documentMissing) {
      await onDone({ tone: 'warning', title: 'Masraf kaydedildi, belge eklenemedi', text: sentences(r.autoApproved ? 'Limit içinde olduğu için onaylandı' : 'Merkez onayına gönderildi', 'Belge alanı dolu olduğu için fotoğraf saklanamadı ve masraf “belgesi eksik” olarak işaretlendi', 'Belgeyi saklayın; alan açıldığında Masraflarım listesinden aynı masrafa ekleyin') });
      return;
    }
    await onDone(r.autoApproved ? { tone: 'good', title: 'Masraf kaydedildi', text: sentences('Limit içinde olduğu için onaylandı', docNote) } : { tone: 'info', title: 'Masraf merkez onayına gönderildi', text: sentences(...r.reasons, docNote) });
  });
  const cats = d.categories.map((c) => ({ id: c.id, name: c.parentId ? `${d.categories.find((p) => p.id === c.parentId)?.name ?? ''} › ${c.name}` : c.name }));
  const needDoc = Number(normalizeAmount(amount) || 0) > Number(d.limits.documentRequiredAbove) && !file;
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Tutar">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Gider başlığı">{(id) => <SearchSelect combobox id={id} value={categoryId} onChange={setCat} options={cats} recent={d.recentCategoryIds} placeholder="Yazın veya listeden seçin" />}</Field>
      <Field label="Ne için harcandı?">{(id) => <input id={id} value={description} onChange={(e) => setDesc(e.target.value)} required minLength={2} maxLength={300} placeholder="Örn. temizlik malzemesi" />}</Field>
      <PaidFromPicker value={paidFrom} onChange={setPaidFrom} hasCash={!!d.cash} />
      {paidFrom === 'EMPLOYEE' ? (
        <Field label="Ödeyen personel" hint="Merkez onaylayınca kişiye geri ödenecek tutar olarak izlenir">{(id) => <select id={id} value={employeeId} onChange={(e) => setEmp(e.target.value)} required><option value="">Seçin</option>{d.employees.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>
      ) : null}
      <FilePick file={file} setFile={setFile} docType={docType} setDocType={setDocType} />
      {needDoc ? <Alert tone="warning" title="Belge fotoğrafı eklenmedi">Bu tutarda belge gerekir. Belgesiz gönderirseniz masraf merkez onayına düşer.</Alert> : null}
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-sticky-footer"><div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!amount.trim() || !categoryId || description.trim().length < 2 || (paidFrom === 'EMPLOYEE' && !employeeId)}>Masrafı gönder</Button></div></div>
    </form>
  );
}

function DocForm({ path, hint, onDone }: { path: string; hint: string; onDone: (m: { tone: Tone; title: string; text?: string }) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [docType, setDocType] = useState('');
  const save = useSubmit(async () => {
    const f = new FormData();
    f.set('file', file!);
    if (docType) f.set('docType', docType);
    const r = await api<{ docType: string; source: string; duplicateOf: null | { createdAt: string } }>(path, { method: 'POST', body: f });
    await onDone({ tone: 'good', title: 'Belge eklendi', text: `Tür: ${DOC_TYPE_LABEL[r.docType] ?? 'Diğer'}${r.source === 'AUTO' ? ' (otomatik tanındı, merkez düzeltebilir)' : ''}.` });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ margin: 0 }}>{hint}</p>
      <FilePick file={file} setFile={setFile} docType={docType} setDocType={setDocType} />
      {save.error ? <Alert tone="critical" title={save.error.code === 'DUPLICATE_DOCUMENT' ? 'Bu belge daha önce yüklenmiş' : 'Yüklenemedi'}>{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!file}>Belgeyi yükle</Button></div>
    </form>
  );
}

function ExpenseList({ items, onDone }: { items: Expense[]; onDone: (m: { tone: Tone; title: string; text?: string }) => Promise<void> }) {
  const [docFor, setDocFor] = useState<Expense | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const cancel = async (e: Expense) => {
    if (!(await confirm({ title: 'Masraf iptal edilsin mi?', message: `${e.description} (${fmt(e.amount)} ₺) merkez onayına gitmeyecek.`, undo: 'İptal geri alınmaz; gerekirse masrafı yeniden girin.', confirmLabel: 'Masrafı iptal et', danger: true }))) return;
    try { await api(`/sube/masraf/${e.id}/iptal`, { method: 'POST' }); await onDone({ tone: 'info', title: 'Masraf iptal edildi' }); }
    catch (err) { await onDone({ tone: 'critical', title: 'İptal edilemedi', text: err instanceof ApiError ? err.message : undefined }); }
  };
  return (
    <>
      <ul className="dj-branch-expenses">
        {items.map((e) => (
          <li key={e.id}>
            <div className="dj-branch-exp-main">
              <strong>{e.description}</strong>
              <span className="muted">{date(e.date)} · {e.category} · {PAID_FROM_SHORT[e.paidFrom] ?? 'Kasadan'}</span>
              {e.reason && e.status !== 'APPROVED' ? <span className="dj-small">{e.status === 'REJECTED' ? `Red gerekçesi: ${e.reason}` : e.reason}</span> : null}
              {e.paidFrom === 'EMPLOYEE' && e.status === 'APPROVED' ? <span className="dj-small">Geri ödenen: <Money value={e.reimbursed} /> / <Money value={e.amount} /></span> : null}
            </div>
            <div className="dj-branch-exp-side">
              <span className="num"><Money value={e.amount} /></span>
              <StatusBadge tone={STATUS_TONE[e.status]}>{e.statusLabel}</StatusBadge>
              <span className="dj-small muted">{e.documents.length ? `${e.documents.length} belge` : 'Belge yok'}</span>
              <span className="row" style={{ gap: 8 }}>
                {e.status === 'PENDING' || e.status === 'APPROVED' ? <button className="dj-linklike" onClick={() => setDocFor(e)}>Belge ekle</button> : null}
                {e.status === 'PENDING' ? <button className="dj-linklike" onClick={() => void cancel(e)}>İptal et</button> : null}
              </span>
            </div>
          </li>
        ))}
      </ul>
      <Dialog open={!!docFor} onClose={() => setDocFor(null)} title="Masrafa belge ekle">
        {docFor ? <DocForm path={`/sube/masraf/${docFor.id}/belge`} hint={`${docFor.description} · ${fmt(docFor.amount)} ₺`} onDone={async (m) => { setDocFor(null); await onDone(m); }} /> : null}
      </Dialog>
      {confirmEl}
    </>
  );
}
