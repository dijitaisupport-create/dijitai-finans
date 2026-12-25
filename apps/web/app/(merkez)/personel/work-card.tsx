'use client';
import { CardStateBadge } from '@/components/quick-login';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Field, Loading, ErrorState, SelectOptions, StatusBadge, useConfirm } from '@/components/ui';
import { PERMS, type Perm } from '@/lib/permissions';
import { useMeta } from '@/components/shell/meta';
import { ResponsibilityEditor } from '@/components/responsibilities';

interface Card {
  id: string; fullName: string; businessId: string; branchId: string | null; jobRoleId: string | null; extraRoleIds: string[]; department: string | null; managerId: string | null;
  startDate: string | null; endDate: string | null; active: boolean; weeklyTargetMinutes: number | null; defaultTemplateId: string | null; offDayPrefs: number[];
  access: { userId: string; name: string; role: string; status: string; permissions: string[] } | null;
  history: { effectiveFrom: string; branch: string; jobRole: string | null; department: string | null; reason: string | null }[];
}
export interface RolesData { items: { id: string; name: string; active: boolean }[]; templates: { id: string; name: string; startTime: string | null; endTime: string | null }[]; departments: string[] }
const DAYS = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
const ROLE_LABEL: Record<string, string> = { CENTER_ADMIN: 'Merkez yöneticisi', FINANCE_STAFF: 'Finans çalışanı', BRANCH_STAFF: 'Şube personeli' };

/**
 * Paket 09.8: personel kartının operasyon alanları (maaş yok). Kart kullanıcı hesabı açmaz; sistem erişimi var olan
 * hesaba bağlanır. Görev, vardiya görevi, kasa sorumluluğu ve sistem yetkisi birbirinden bağımsızdır.
 */
export function WorkCardForm({ id, roles, people, canEdit, onDone }: { id: string; roles: RolesData; people: { id: string; name: string }[]; canEdit: boolean; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const c = useApi<Card>(`/personel/${id}/kart`);
  const users = useApi<{ id: string; name: string; email: string; role: string }[] | { items: { id: string; name: string; email: string; role: string }[] }>(canEdit && meta.permissions.includes('manage_users') ? '/kullanicilar' : null);
  if (c.error) return <ErrorState error={c.error} onRetry={c.reload} />;
  if (!c.data) return <Loading />;
  const userList = users.data ? (Array.isArray(users.data) ? users.data : users.data.items) : null;
  const branches = meta.branches.filter((b) => b.businessId === c.data!.businessId);
  const canCreate = canEdit && meta.role === 'CENTER_ADMIN' && meta.permissions.includes('manage_users');
  return (
    <>
      <Form key={c.data.id} card={c.data} roles={roles} people={people.filter((p) => p.id !== id)} users={userList} canEdit={canEdit} onDone={onDone} branches={branches} />
      {canCreate ? <AccessSection key={c.data.id} card={c.data} branches={branches} onChanged={async () => { await c.reload(); users.reload(); }} /> : null}
      {meta.role === 'CENTER_ADMIN' ? (
        <details className="dj-more" id="sorumluluklar">
          <summary>Sorumluluklar ve zimmet</summary>
          <ResponsibilityEditor base={`/personel/mobil/kisi/${id}`} showMissing />
        </details>
      ) : null}
      {meta.role === 'CENTER_ADMIN' ? <LoginCardSection employeeId={id} /> : null}
      {meta.role === 'CENTER_ADMIN' ? <AdisyonRoleSection employeeId={id} active={c.data.active} /> : null}
    </>
  );
}

function Form({ card, roles, people, users, canEdit, onDone, branches }: { card: Card; roles: RolesData; people: { id: string; name: string }[]; users: { id: string; name: string; email: string; role: string }[] | null; canEdit: boolean; onDone: () => Promise<void>; branches: { id: string; name: string }[] }) {
  const [branchId, setBranch] = useState(card.branchId ?? '');
  const [jobRoleId, setRole] = useState(card.jobRoleId ?? '');
  const [extra, setExtra] = useState<string[]>(card.extraRoleIds);
  const [department, setDept] = useState(card.department ?? '');
  const [managerId, setMgr] = useState(card.managerId ?? '');
  const [startDate, setStart] = useState(card.startDate ?? '');
  const [endDate, setEnd] = useState(card.endDate ?? '');
  const [target, setTarget] = useState(card.weeklyTargetMinutes != null ? String(card.weeklyTargetMinutes / 60).replace('.', ',') : '');
  const [tpl, setTpl] = useState(card.defaultTemplateId ?? '');
  const [off, setOff] = useState<number[]>(card.offDayPrefs);
  const [userId, setUser] = useState(card.access?.userId ?? '');
  const [eff, setEff] = useState('');
  const [reason, setReason] = useState('');
  const moved = branchId !== (card.branchId ?? '') || jobRoleId !== (card.jobRoleId ?? '') || department.trim() !== (card.department ?? '');
  const s = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    const hours = target.trim() ? Number(target.replace(',', '.')) : null;
    await api(`/personel/${card.id}/kart`, {
      method: 'PUT',
      json: {
        branchId: branchId || null, jobRoleId: jobRoleId || null, extraRoleIds: extra, department: department.trim() || null, managerId: managerId || null,
        startDate: startDate || null, endDate: endDate || null, weeklyTargetMinutes: hours === null || Number.isNaN(hours) ? null : Math.round(hours * 60), defaultTemplateId: tpl || null, offDayPrefs: off,
        ...(users ? { userId: userId || null } : {}),
        ...(moved && eff ? { effectiveFrom: eff } : {}), ...(moved && reason.trim() ? { reason: reason.trim() } : {}),
      },
    });
    await onDone();
  });
  const activeRoles = roles.items.filter((r) => r.active || r.id === card.jobRoleId || card.extraRoleIds.includes(r.id));
  const toggle = <T,>(list: T[], set: (v: T[]) => void, v: T) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <form className="stack" onSubmit={s.run}>
      <fieldset disabled={!canEdit} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="dj-form-row">
          <Field label="Ana şube" hint="İşveren şirket değişmez; işveren değişikliğinde çıkış verip yeni kart açın">{(id) => <select id={id} value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={branches} placeholder="Merkez / şubesiz" /></select>}</Field>
          <Field label="Görev">{(id) => <select id={id} value={jobRoleId} onChange={(e) => setRole(e.target.value)}><SelectOptions items={activeRoles} placeholder="Seçilmedi" /></select>}</Field>
          <Field label="Departman" optional>{(id) => <><input id={id} list={`${id}-l`} value={department} maxLength={60} onChange={(e) => setDept(e.target.value)} /><datalist id={`${id}-l`}>{roles.departments.map((d) => <option key={d} value={d} />)}</datalist></>}</Field>
        </div>
        <details className="dj-more" open={extra.length > 0}>
          <summary>Ek görevler ({extra.length ? `${extra.length} seçili` : 'isteğe bağlı'})</summary>
          <fieldset className="dj-checks"><legend className="sr-only">Ek görevler</legend>
            {activeRoles.filter((r) => r.id !== jobRoleId).map((r) => <label key={r.id} className="dj-check-inline"><input type="checkbox" checked={extra.includes(r.id)} onChange={() => toggle(extra, setExtra, r.id)} /> {r.name}</label>)}
          </fieldset>
        </details>
        {moved ? (
          <div className="dj-form-row">
            <Field label="Değişikliğin geçerli olduğu tarih" optional hint="Boşsa bugün">{(id) => <input id={id} type="date" value={eff} onChange={(e) => setEff(e.target.value)} />}</Field>
            <Field label="Gerekçe" optional>{(id) => <input id={id} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />}</Field>
          </div>
        ) : null}
        <div className="dj-form-row">
          <Field label="Bağlı olduğu yönetici" optional>{(id) => <select id={id} value={managerId} onChange={(e) => setMgr(e.target.value)}><SelectOptions items={people} placeholder="Yok" /></select>}</Field>
          <Field label="İşe giriş" optional>{(id) => <input id={id} type="date" value={startDate} onChange={(e) => setStart(e.target.value)} />}</Field>
          <Field label="İşten çıkış" optional hint="Girilirse kart pasife alınır">{(id) => <input id={id} type="date" value={endDate} onChange={(e) => setEnd(e.target.value)} />}</Field>
        </div>
        <div className="dj-form-row">
          <Field label="Haftalık hedef çalışma (saat)" optional hint="Yalnız planlama içindir; ücret hesabına girmez">{(id) => <input id={id} inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value.replace(/[^\d,]/g, '').slice(0, 5))} placeholder="45" />}</Field>
          <Field label="Varsayılan vardiya" optional>{(id) => <select id={id} value={tpl} onChange={(e) => setTpl(e.target.value)}><SelectOptions items={roles.templates.filter((t) => t.startTime).map((t) => ({ id: t.id, name: `${t.name} (${t.startTime}–${t.endTime})` }))} placeholder="Yok" /></select>}</Field>
        </div>
        <fieldset className="dj-checks"><legend>İzin günü tercihleri <span className="muted">(isteğe bağlı)</span></legend>
          {DAYS.map((d, i) => <label key={d} className="dj-check-inline"><input type="checkbox" checked={off.includes(i + 1)} onChange={() => toggle(off, setOff, i + 1)} /> {d}</label>)}
        </fieldset>
        <section className="stack" aria-label="Sistem erişimi" style={{ gap: 6 }}>
          <strong>Sistem erişimi</strong>
          {users ? (
            <Field label="Bağlı kullanıcı hesabı" optional hint={card.access ? "Kartın bağlı olduğu hesap (Vardiyam ve bildirim için)." : "Var olan bir hesabı bu karta bağlar. Yeni hesap için aşağıdaki “Sisteme giriş yetkisi ver” seçeneğini kullanın."}>{(id) => <select id={id} value={userId} onChange={(e) => setUser(e.target.value)}><SelectOptions items={users.filter((u) => u.role !== 'OWNER').map((u) => ({ id: u.id, name: `${u.name} · ${u.email}` }))} placeholder="Erişimi yok" /></select>}</Field>
          ) : <p className="dj-small muted" style={{ margin: 0 }}>{card.access ? `${card.access.name} hesabına bağlı.` : 'Kullanıcı hesabına bağlı değil.'} Bağlantıyı kullanıcı yönetimi izni olan yönetici yapar.</p>}
          {card.access ? <p className="dj-small" style={{ margin: 0 }}><StatusBadge tone={card.access.status === 'ACTIVE' ? 'good' : 'neutral'}>{card.access.status === 'ACTIVE' ? 'Etkin' : 'Kapalı'}</StatusBadge> {ROLE_LABEL[card.access.role] ?? card.access.role}{card.access.permissions.includes('branch_manager') ? ' · Şube yöneticisi' : ''}{card.access.permissions.includes('branch_cash') ? ' · Kasa işlemleri' : ''}. Yetkiler Kullanıcılar ekranından değiştirilir.</p> : null}
        </section>
      </fieldset>
      {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
      {canEdit ? <Button type="submit" variant="primary" busy={s.busy}>Kartı kaydet</Button> : <p className="dj-small muted" style={{ margin: 0 }}>Kartı düzenlemek için bordro izni veya merkez yöneticisi rolü gerekir.</p>}
      <details className="dj-more">
        <summary>Şube ve görev tarihçesi ({card.history.length})</summary>
        {card.history.length ? <ul className="dj-branch-list">{card.history.map((h, i) => <li key={i}><span className="dj-sched-date">{date(h.effectiveFrom)}</span> {h.branch}{h.jobRole ? ` · ${h.jobRole}` : ''}{h.department ? ` · ${h.department}` : ''}{h.reason ? <span className="muted"> · {h.reason}</span> : null}</li>)}</ul> : <p className="dj-small muted">Henüz değişiklik yok.</p>}
        <p className="dj-small muted">Ücret değişiklikleri “Maaş geçmişi”nde, yalnız bordro izniyle görünür.</p>
      </details>
    </form>
  );
}

/**
 * Paket 09.19: personel kartından kullanıcı hesabı (yalnız kullanıcı yönetimi izni olan merkez yöneticisi). Hesap ve kart
 * bağlantısı sunucuda tek işlemde oluşur; aynı karta ikinci hesap ve aynı e-postayla ikinci hesap açılmaz. Varsayılan
 * güvenli ilk giriş tek kullanımlık davet bağlantısıdır (72 saat); bağlantı yalnız bir kez gösterilir.
 */
function AccessSection({ card, branches, onChanged }: { card: Card; branches: { id: string; name: string }[]; onChanged: () => Promise<void> }) {
  const meta = useMeta();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'BRANCH_STAFF' | 'FINANCE_STAFF' | 'CENTER_ADMIN'>(card.branchId ? 'BRANCH_STAFF' : 'FINANCE_STAFF');
  const [manager, setManager] = useState(false);
  const [cash, setCash] = useState(false);
  const [branchId, setBranch] = useState(card.branchId ?? '');
  const [scopeBranch, setScopeBranch] = useState('');
  const [perms, setPerms] = useState<Perm[]>(['import']);
  const [mode, setMode] = useState<'INVITE' | 'PASSWORD'>('INVITE');
  const [password, setPassword] = useState('');
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const showInvite = (inv: { path: string; expiresAt: string } | null) => setLink(inv ? { url: `${window.location.origin}${inv.path}`, expiresAt: inv.expiresAt } : null);
  const create = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    const scopes = role === 'BRANCH_STAFF' ? (branchId ? [{ branchId }] : []) : role === 'FINANCE_STAFF' ? [scopeBranch ? { branchId: scopeBranch } : { businessId: card.businessId }] : [];
    const r = await api<{ email: string; invite: { path: string; expiresAt: string } | null }>(`/personel/${card.id}/kullanici`, {
      method: 'POST',
      json: { email: email.trim(), role, ...(role === 'BRANCH_STAFF' ? { branchManager: manager, cashAccess: cash } : {}), permissions: role === 'FINANCE_STAFF' ? perms : [], scopes, mode, ...(mode === 'PASSWORD' ? { password } : {}) },
    });
    setCreated(r.email); setPassword(''); showInvite(r.invite);
    await onChanged();
  });
  const reinvite = useSubmit(async () => {
    if (!(await confirm({ title: 'Yeni davet bağlantısı oluşturulsun mu?', message: 'Önceki bağlantılar geçersiz olur. Kişi yeni bağlantıyla kendi parolasını belirler; mevcut parolası bu bağlantı kullanıldığında değişir.', undo: 'Bağlantı kullanılmazsa hesap değişmez; yeniden bağlantı oluşturabilirsiniz.', confirmLabel: 'Bağlantı oluştur' }))) return;
    const r = await api<{ invite: { path: string; expiresAt: string } }>(`/personel/${card.id}/davet`, { method: 'POST' });
    showInvite(r.invite);
  });
  const toggle = (p: Perm) => setPerms(perms.includes(p) ? perms.filter((x) => x !== p) : [...perms, p]);
  const linkBox = link ? (
    <Alert tone="good" title={created ? `${created} hesabı açıldı` : 'Davet bağlantısı hazır'}>
      <p style={{ margin: '0 0 6px' }}>Bağlantıyı kişiye kendiniz iletin; yalnız bir kez kullanılabilir ve {new Date(link.expiresAt).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'short', timeStyle: 'short' })} tarihine kadar geçerlidir. Bu ekrandan çıkınca bağlantı yeniden gösterilmez.</p>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <input aria-label="Davet bağlantısı" readOnly value={link.url} onFocus={(e) => e.target.select()} style={{ flex: '1 1 240px', minWidth: 0 }} />
        <Button size="sm" type="button" onClick={() => void navigator.clipboard?.writeText(link.url)}>Bağlantıyı kopyala</Button>
      </div>
    </Alert>
  ) : created ? <Alert tone="good" title={`${created} hesabı açıldı`}>Geçici parolayı kişiye güvenli bir yoldan iletin.</Alert> : null;
  if (card.access) {
    return (
      <section className="stack" aria-label="Giriş bağlantısı" style={{ gap: 6 }}>
        {linkBox}
        {card.access.status === 'ACTIVE' ? <div><Button size="sm" type="button" busy={reinvite.busy} onClick={() => reinvite.run()}>Yeni davet bağlantısı oluştur</Button></div> : null}
        {reinvite.error ? <Alert tone="critical" title="Bağlantı oluşturulamadı">{reinvite.error.message}</Alert> : null}
        {confirmEl}
      </section>
    );
  }
  if (!card.active) return null;
  return (
    <section className="stack" aria-label="Sisteme giriş yetkisi" style={{ gap: 8 }}>
      <label className="dj-check-inline"><input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} /> Sisteme giriş yetkisi ver (yeni kullanıcı hesabı)</label>
      {open ? (
        <form className="stack" onSubmit={create.run}>
          <Field label="E-posta" required hint="Giriş adı olur">{(id) => <input id={id} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <div className="dj-form-row">
            <Field label="Yetki profili" required>{(id) => (
              <select id={id} value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
                <option value="BRANCH_STAFF">Şube personeli</option>
                <option value="FINANCE_STAFF">Finans çalışanı (merkez)</option>
                <option value="CENTER_ADMIN">Merkez yöneticisi</option>
              </select>
            )}</Field>
            {role === 'BRANCH_STAFF' ? <Field label="Şube kapsamı" required>{(id) => <select id={id} required value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={branches} placeholder="Şube seçin" /></select>}</Field> : null}
            {role === 'FINANCE_STAFF' ? <Field label="Kapsam" required hint="Boşsa kartın işletmesinin tamamı">{(id) => <select id={id} value={scopeBranch} onChange={(e) => setScopeBranch(e.target.value)}><SelectOptions items={branches} placeholder={`${meta.businesses.find((b) => b.id === card.businessId)?.name ?? 'İşletme'} (tümü)`} /></select>}</Field> : null}
          </div>
          {role === 'BRANCH_STAFF' ? <label className="dj-check-inline"><input type="checkbox" checked={manager} onChange={(e) => setManager(e.target.checked)} /> Şube yöneticisi (ekip, vardiya ve gün sonu yönetimi; maaş ve merkez onayı yok)</label> : null}
          {role === 'BRANCH_STAFF' ? <label className="dj-check-inline"><input type="checkbox" checked={cash} onChange={(e) => setCash(e.target.checked)} /> Kasa işlemleri (kasa vardiyası, gün sonu sayımı, kasadan masraf)</label> : null}
          {role === 'FINANCE_STAFF' ? (
            <fieldset className="dj-checks"><legend>İşlem izinleri</legend>
              {PERMS.map((p) => <label key={p.id} className="dj-check-inline" title={p.hint}><input type="checkbox" checked={perms.includes(p.id)} onChange={() => toggle(p.id)} /> {p.label}</label>)}
            </fieldset>
          ) : null}
          {role === 'CENTER_ADMIN' ? <Alert tone="warning" title="Tam yetki">Merkez yöneticisi tüm işletmeleri ve izinleri görür. Yalnız gerçekten gerekiyorsa seçin.</Alert> : null}
          <fieldset className="dj-checks"><legend>İlk giriş</legend>
            <label className="dj-check-inline"><input type="radio" name={`mode-${card.id}`} checked={mode === 'INVITE'} onChange={() => setMode('INVITE')} /> Davet bağlantısı (önerilen; kişi kendi parolasını belirler)</label>
            <label className="dj-check-inline"><input type="radio" name={`mode-${card.id}`} checked={mode === 'PASSWORD'} onChange={() => setMode('PASSWORD')} /> Geçici parola</label>
          </fieldset>
          {mode === 'PASSWORD' ? <Field label="Geçici parola" required hint="En az 10 karakter; kişiye güvenli bir yoldan iletin">{(id) => <input id={id} type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field> : null}
          {create.error ? <Alert tone="critical" title="Hesap açılamadı">{create.error.message}</Alert> : null}
          <Button type="submit" variant="primary" busy={create.busy} disabled={!email.trim() || (role === 'BRANCH_STAFF' && !branchId) || (mode === 'PASSWORD' && password.length < 10)}>Hesabı oluştur</Button>
        </form>
      ) : null}
      {linkBox}
      {confirmEl}
    </section>
  );
}

// ------------------------------------------------------------------ Paket 09.23: giriş kartı

interface LoginCardInfo {
  eligible: string;
  canManage: boolean;
  cards: { id: string; card: string; state: string; stateLabel: string; lockedUntil: string | null; issuedAt: string; lastUsedAt: string | null; useCount: number; revokedAt: string | null; revokeReason: string | null }[];
  recent: { at: string; kindLabel: string; methodLabel: string | null; reason: string | null; withinShift: boolean | null }[];
}

function LoginCardSection({ employeeId }: { employeeId: string }) {
  const r = useApi<LoginCardInfo>(`/giris-kartlari/personel/${employeeId}`);
  if (r.error || !r.data) return null;
  const live = r.data.cards.find((c) => c.state !== 'REVOKED');
  const old = r.data.cards.filter((c) => c.state === 'REVOKED');
  return (
    <section className="stack" aria-labelledby={`giris-karti-${employeeId}`} style={{ gap: 6, marginTop: "var(--dj-space-4)" }}>
      <h3 id={`giris-karti-${employeeId}`} style={{ fontSize: "var(--dj-text-md)", margin: 0 }}>Hızlı giriş</h3>
      <p className="dj-small" style={{ margin: 0 }}>
        {live ? <CardStateBadge state={live.state} label={live.lockedUntil ? 'Geçici kilitli' : live.stateLabel} /> : <StatusBadge tone="neutral">Kart yok</StatusBadge>}
        {live ? ` Kart ${live.card} · ${live.useCount} giriş${live.lastUsedAt ? ` · son ${dateTime(live.lastUsedAt)}` : ''}` : ''}
      </p>
      {r.data.eligible === 'NEEDS_ACCOUNT' ? <p className="dj-small muted">Giriş hesabı yok. Kart yalnız etkin şube personeli hesabına verilir; önce yukarıdan “Sisteme giriş yetkisi ver”i kullanın.</p> : r.data.eligible === 'NOT_BRANCH_STAFF' ? <p className="dj-small muted">Merkez, finans ve patron hesaplarına kart verilmez; geçiş anahtarı kullanılabilir.</p> : null}
      {old.length ? <p className="dj-small muted">{old.length} iptal edilmiş kart: {old.map((c) => `${c.card} (${date(c.revokedAt ?? c.issuedAt)})`).join(', ')}</p> : null}
      {r.data.recent.length ? (
        <details>
          <summary className="dj-small">Son giriş hareketleri</summary>
          <ul className="dj-plain-list dj-small">{r.data.recent.map((e, i) => <li key={i}>{dateTime(e.at)} · {e.kindLabel}{e.methodLabel ? ` · ${e.methodLabel}` : ''}{e.reason ? ` · ${e.reason}` : ''}{e.withinShift === false ? ' · vardiya dışı' : ''}</li>)}</ul>
        </details>
      ) : null}
      {r.data.canManage ? <a className="dj-btn" data-size="sm" href={`/personel/giris-kartlari?p=${employeeId}`}>Hızlı girişi yönet</a> : null}
    </section>
  );
}

type AdisyonRole = 'mudur' | 'kasiyer' | 'garson';
interface AdisyonRoleRow { branchId: string; branch: string; home: boolean; role: AdisyonRole | null }
const ADISYON_ROLES = [{ id: 'mudur', name: 'Müdür' }, { id: 'kasiyer', name: 'Kasiyer' }, { id: 'garson', name: 'Garson' }];

/** Dijitai Pass sözleşmesi v2: kişinin şube başına Adisyon rolü. Rol seçilmemişse kişi o şubede Adisyon'a giremez. */
function AdisyonRoleSection({ employeeId, active }: { employeeId: string; active: boolean }) {
  const r = useApi<{ items: AdisyonRoleRow[]; canManage: boolean }>(`/personel/${employeeId}/adisyon-rol`);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const main = r.data.items.filter((x) => x.home || x.role);
  const rest = r.data.items.filter((x) => !x.home && !x.role);
  const rows = (list: AdisyonRoleRow[]) => list.map((x) => <AdisyonRoleField key={`${x.branchId}-${x.role ?? ''}`} employeeId={employeeId} row={x} canManage={r.data!.canManage} active={active} onSaved={r.reload} />);
  return (
    <section className="stack" aria-labelledby={`adisyon-rol-${employeeId}`} style={{ gap: 6, marginTop: 'var(--dj-space-4)' }}>
      <h3 id={`adisyon-rol-${employeeId}`} style={{ fontSize: 'var(--dj-text-md)', margin: 0 }}>Adisyon rolü</h3>
      <p className="dj-small muted" style={{ margin: 0 }}>Kişinin Adisyon kasasındaki yetkisi. Rol seçilmezse o şubede Adisyon’a giremez. Değişiklik Adisyon’a birkaç dakika içinde yansır.</p>
      {rows(main)}
      {rest.length ? (
        <details className="dj-more">
          <summary>{main.length ? 'Diğer şubeler' : 'Şubeler'} ({rest.length})</summary>
          <div className="stack" style={{ gap: 6 }}>{rows(rest)}</div>
        </details>
      ) : null}
      {!r.data.items.length ? <p className="dj-small muted" style={{ margin: 0 }}>Personelin işvereni olan işletmeye bağlı etkin şube yok.</p> : null}
      {!r.data.canManage ? <p className="dj-small muted" style={{ margin: 0 }}>Rolü, kullanıcı yönetimi izni olan yönetici değiştirir.</p> : null}
    </section>
  );
}

function AdisyonRoleField({ employeeId, row, canManage, active, onSaved }: { employeeId: string; row: AdisyonRoleRow; canManage: boolean; active: boolean; onSaved: () => Promise<void> | void }) {
  const [role, setRole] = useState<string>(row.role ?? '');
  const s = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api(`/personel/${employeeId}/adisyon-rol`, { method: 'PUT', json: { branchId: row.branchId, role: role || null } });
    await onSaved();
  });
  const changed = role !== (row.role ?? '');
  return (
    <form onSubmit={s.run} className="stack" style={{ gap: 6 }}>
      <Field label={`${row.branch}${row.home ? ' (ana şube)' : ''}`}>
        {(id) => <select id={id} value={role} disabled={!canManage || s.busy || (!active && !row.role)} onChange={(e) => setRole(e.target.value)}><SelectOptions items={ADISYON_ROLES} placeholder="Yok, Adisyon’a giremez" /></select>}
      </Field>
      {s.error ? <Alert tone="critical" title="Rol kaydedilemedi">{s.error.message}</Alert> : null}
      {changed ? <div><Button type="submit" size="sm" busy={s.busy}>Rolü kaydet</Button></div> : null}
    </form>
  );
}
