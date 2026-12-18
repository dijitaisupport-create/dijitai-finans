'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, Dialog, ErrorState, Field, Loading, PageHeader, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Role { id: string; name: string; active: boolean; sortOrder: number; employees: number }
interface Template { id: string; name: string; kindLabel: string; startTime: string | null; endTime: string | null; breakMinutes: number }

/** Paket 09.8: görev tanımları merkezden yönetilir. Görev, vardiya görevi, kasa sorumluluğu ve sistem yetkisi birbirinden bağımsızdır. */
export default function JobRolesPage() {
  const meta = useMeta();
  const r = useApi<{ items: Role[]; templates: Template[] }>('/personel/gorevler');
  const [edit, setEdit] = useState<Role | 'new' | null>(null);
  const admin = meta.role === 'CENTER_ADMIN';
  const toggle = useSubmit(async (x: Role) => {
    await api(`/personel/gorevler/${x.id}`, { method: 'PUT', json: { active: !x.active } });
    await r.reload();
  });
  return (
    <>
      <PageHeader title="Görev tanımları" description="Personel kartında ve vardiyada seçilen görevler. Görev sistem yetkisi vermez; şube yöneticisi yetkisi Kullanıcılar ekranında ayrıca verilir." actions={admin ? <Button variant="primary" onClick={() => setEdit('new')}>Görev ekle</Button> : undefined} />
      <ErrorState error={r.error ?? toggle.error} onRetry={r.reload} />
      {!r.data && !r.error ? <Loading /> : null}
      {r.data ? (
        <div className="stack">
          <Card title="Görevler">
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Görev</th><th className="num">Etkin personel</th><th>Durum</th>{admin ? <th><span className="sr-only">İşlem</span></th> : null}</tr></thead>
                <tbody>
                  {r.data.items.map((x) => (
                    <tr key={x.id}>
                      <th scope="row"><strong>{x.name}</strong></th>
                      <td className="num">{x.employees}</td>
                      <td><StatusBadge tone={x.active ? 'good' : 'neutral'}>{x.active ? 'Kullanımda' : 'Kullanım dışı'}</StatusBadge></td>
                      {admin ? <td><div className="row" style={{ gap: 6 }}><Button size="sm" onClick={() => setEdit(x)}>Adını değiştir</Button><Button size="sm" variant="ghost" busy={toggle.busy} onClick={() => toggle.run(x)}>{x.active ? 'Kullanımdan kaldır' : 'Yeniden kullan'}</Button></div></td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="dj-small muted" style={{ margin: '8px 0 0' }}>Kullanımdan kaldırılan görev yeni kartta ve vardiyada seçilemez; geçmiş kayıtlar korunur.</p>
          </Card>
          <DepartmentsCard admin={admin} />
          <Card title="Varsayılan vardiya şablonları" subtitle="Şube yöneticisi kendi şubesi için saatleri değiştirebilir; buradaki varsayılanlar değişmez.">
            <ul className="dj-branch-list">{r.data.templates.map((t) => <li key={t.id}><strong>{t.name}</strong> <span className="muted">{t.startTime ? `${t.startTime}–${t.endTime}${t.breakMinutes ? ` · mola ${t.breakMinutes} dk` : ''}` : t.kindLabel}</span></li>)}</ul>
          </Card>
        </div>
      ) : null}
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit === 'new' ? 'Görev ekle' : 'Görevin adını değiştir'}>
        {edit ? <RoleForm role={edit === 'new' ? null : edit} onDone={async () => { setEdit(null); await r.reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function RoleForm({ role, onDone }: { role: Role | null; onDone: () => Promise<void> }) {
  const [name, setName] = useState(role?.name ?? '');
  const s = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    if (role) await api(`/personel/gorevler/${role.id}`, { method: 'PUT', json: { name: name.trim() } });
    else await api('/personel/gorevler', { method: 'POST', json: { name: name.trim() } });
    await onDone();
  });
  return (
    <form className="stack" onSubmit={s.run}>
      <Field label="Görev adı" required hint="Örn. Vale, Komi, Bulaşıkçı">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} />}</Field>
      {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
      <Button type="submit" variant="primary" busy={s.busy} disabled={name.trim().length < 2}>{role ? 'Adı kaydet' : 'Görevi ekle'}</Button>
    </form>
  );
}

interface Dept { id: string; name: string; active: boolean; sortOrder: number; employees: number }

/** Paket 09.32: departman kataloğu. Departman organizasyonel bir başlıktır; sistem yetkisi vermez. */
function DepartmentsCard({ admin }: { admin: boolean }) {
  const r = useApi<{ items: Dept[] }>('/personel/departmanlar');
  const [edit, setEdit] = useState<Dept | 'new' | null>(null);
  const [name, setName] = useState('');
  const toggle = useSubmit(async (x: Dept) => {
    await api(`/personel/departmanlar/${x.id}`, { method: 'PUT', json: { active: !x.active } });
    await r.reload();
  });
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    if (edit && edit !== 'new') await api(`/personel/departmanlar/${edit.id}`, { method: 'PUT', json: { name: name.trim() } });
    else await api('/personel/departmanlar', { method: 'POST', json: { name: name.trim() } });
    setEdit(null);
    await r.reload();
  });
  const open = (x: Dept | 'new') => { setName(x === 'new' ? '' : x.name); setEdit(x); };
  return (
    <Card title="Departmanlar" subtitle="Personel kartında, vardiyada ve asgari personel ihtiyacında kullanılır. Departman sistem yetkisi vermez." actions={admin ? <Button size="sm" onClick={() => open('new')}>Departman ekle</Button> : undefined}>
      <ErrorState error={r.error ?? toggle.error} onRetry={r.reload} />
      {!r.data && !r.error ? <Loading /> : null}
      {r.data ? (
        r.data.items.length ? (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Departman</th><th className="num">Etkin personel</th><th>Durum</th>{admin ? <th><span className="sr-only">İşlem</span></th> : null}</tr></thead>
              <tbody>
                {r.data.items.map((x) => (
                  <tr key={x.id}>
                    <th scope="row"><strong>{x.name}</strong></th>
                    <td className="num">{x.employees}</td>
                    <td><StatusBadge tone={x.active ? 'good' : 'neutral'}>{x.active ? 'Kullanımda' : 'Kullanım dışı'}</StatusBadge></td>
                    {admin ? <td><div className="row" style={{ gap: 6 }}><Button size="sm" onClick={() => open(x)}>Adını değiştir</Button><Button size="sm" variant="ghost" busy={toggle.busy} onClick={() => toggle.run(x)}>{x.active ? 'Kullanımdan kaldır' : 'Yeniden kullan'}</Button></div></td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="dj-small muted" style={{ margin: 0 }}>Henüz departman yok. Personel kartında yazılan departman buraya otomatik eklenir.</p>
      ) : null}
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit === 'new' ? 'Departman ekle' : 'Departmanın adını değiştir'}>
        <form className="stack" onSubmit={save.run}>
          <Field label="Departman adı" required hint="Örn. Bar, Salon, Mutfak, Kasa">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} />}</Field>
          {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
          <Button type="submit" variant="primary" busy={save.busy} disabled={name.trim().length < 2}>{edit === 'new' ? 'Departmanı ekle' : 'Adı kaydet'}</Button>
        </form>
      </Dialog>
    </Card>
  );
}
