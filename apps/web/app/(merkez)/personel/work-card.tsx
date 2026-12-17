'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Field, Loading, ErrorState, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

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
  return <Form key={c.data.id} card={c.data} roles={roles} people={people.filter((p) => p.id !== id)} users={userList} canEdit={canEdit} onDone={onDone} branches={meta.branches.filter((b) => b.businessId === c.data!.businessId)} />;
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
            <Field label="Bağlı kullanıcı hesabı" optional hint="Kart hesap açmaz. Hesap Kullanıcılar ekranında açılır; burada personel kartına bağlanır (Vardiyam ve bildirim için).">{(id) => <select id={id} value={userId} onChange={(e) => setUser(e.target.value)}><SelectOptions items={users.filter((u) => u.role !== 'OWNER').map((u) => ({ id: u.id, name: `${u.name} · ${u.email}` }))} placeholder="Erişimi yok" /></select>}</Field>
          ) : <p className="dj-small muted" style={{ margin: 0 }}>{card.access ? `${card.access.name} hesabına bağlı.` : 'Kullanıcı hesabına bağlı değil.'} Bağlantıyı kullanıcı yönetimi izni olan yönetici yapar.</p>}
          {card.access ? <p className="dj-small" style={{ margin: 0 }}><StatusBadge tone={card.access.status === 'ACTIVE' ? 'good' : 'neutral'}>{card.access.status === 'ACTIVE' ? 'Etkin' : 'Kapalı'}</StatusBadge> {ROLE_LABEL[card.access.role] ?? card.access.role}{card.access.permissions.includes('branch_manager') ? ' · Şube yöneticisi' : ''}. Yetkiler Kullanıcılar ekranından değiştirilir.</p> : null}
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
