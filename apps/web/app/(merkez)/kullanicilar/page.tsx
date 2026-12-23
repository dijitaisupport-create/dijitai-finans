'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit, type Me } from '@/lib/hooks';
import { ROLE_LABEL } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, StatusBadge, useConfirm } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';
import { type Perm, PERMS, PERM_LABEL } from '@/lib/permissions';

type Role = 'CENTER_ADMIN' | 'FINANCE_STAFF' | 'OWNER' | 'BRANCH_STAFF';
interface User { id: string; name: string; email: string; role: Role; status: 'ACTIVE' | 'DISABLED'; permissions: Perm[]; approvalLimit?: string | null; scopes: { businessId: string | null; branchId: string | null }[] }

export default function UsersPage() {
  const meta = useMeta();
  const me = useApi<Me>('/auth/ben');
  const canManage = meta.role === 'CENTER_ADMIN' && meta.permissions.includes('manage_users');
  const users = useApi<User[]>(canManage ? '/kullanicilar' : null);
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);
  const [limiting, setLimiting] = useState<User | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const toggle = useSubmit(async (u: User) => {
    await api(`/kullanicilar/${u.id}`, { method: 'PUT', json: { status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' } });
    await users.reload();
  });
  const scopeText = (u: User) => {
    if (!u.scopes.length) return u.role === 'CENTER_ADMIN' ? 'Tüm grup' : 'Kapsam yok (hesap kapalı)';
    return u.scopes.map((s) => (s.branchId ? branchName(meta, s.branchId) : bizName(meta, s.businessId))).join(', ');
  };
  if (!canManage) {
    return (
      <>
        <PageHeader title="Kullanıcılar" description="Hesaplar, roller ve yetkiler." />
        <Alert tone="warning" title="Bu sayfa için yetkiniz yok">Kullanıcı yönetimi merkez yöneticisinin “Kullanıcı yönetimi” iznini gerektirir.</Alert>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Kullanıcılar" description="Merkez ekibi ve patron hesapları, görebilecekleri işletmeler ve ek izinler. Ortak parola kullanmayın; herkesin kendi hesabı olsun." actions={<Button variant="primary" onClick={() => setEditing('new')}>Kullanıcı ekle</Button>} />
      <ProcedureNote>
        <ul>
          <li><strong>Merkez yöneticisi</strong> tüm grubu (ya da seçilen işletmeleri) görür, tanım ve onay yapar. <strong>Finans çalışanı</strong> yalnız atandığı işletme/şubelerde giriş ve aktarım yapar. <strong>Patron</strong> yalnız izin verilen işletmelerin toplu özetini görür.</li>
          <li><strong>Şube personeli</strong> yalnız şube panelini kullanır: vardiya açma, gün sonu, kasa devri, masraf ve belge girişi. Bakiye, defter ve başka şube göremez. Kapsamına yalnız şube seçilir.</li>
          <li>Kapsamı seçilmemiş finans çalışanı ve patron hesabı kapalı kalır. Patrona işlem izni verilemez.</li>
          <li>Rol, kapsam veya izin değişince kişinin açık oturumu kapanır; yeniden giriş yapınca yeni yetkiyle devam eder. Hesap silinmez, kapatılır.</li>
        </ul>
      </ProcedureNote>
      <Card title="Hesaplar">
        <ErrorState error={users.error ?? toggle.error} onRetry={users.reload} />
        {users.loading && !users.data ? <Loading /> : null}
        {users.data && !users.data.length ? <EmptyState title="Henüz kullanıcı yok" reason="Finans çalışanları ve patron için hesap açın." /> : null}
        {users.data?.length ? (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Kişi</th><th>Rol</th><th>Kapsam</th><th>Ek izinler</th><th className="num">Onay limiti</th><th><span className="sr-only">İşlem</span></th></tr></thead>
              <tbody>
                {users.data.map((u) => {
                  const self = u.id === me.data?.user.id;
                  return (
                    <tr key={u.id}>
                      <td><strong>{u.name}</strong>{self ? <span className="muted"> (siz)</span> : null} {u.status === 'DISABLED' ? <StatusBadge tone="neutral">Kapalı</StatusBadge> : null}<div className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{u.email}</div></td>
                      <td>{ROLE_LABEL[u.role]}</td>
                      <td style={{ maxWidth: 260 }}>{!u.scopes.length && u.role !== 'CENTER_ADMIN' ? <StatusBadge tone="warning">Kapsam yok, hesap kapalı</StatusBadge> : scopeText(u)}</td>
                      <td>{u.role === 'OWNER' ? <span className="muted">Yalnız özet</span> : u.role === 'BRANCH_STAFF' ? <span className="muted">{[u.permissions.includes('branch_manager') ? 'Şube paneli · Şube yöneticisi' : 'Yalnız şube paneli', u.permissions.includes('branch_cash') ? 'Kasa işlemleri' : null].filter(Boolean).join(' · ')}</span> : u.role === 'CENTER_ADMIN' ? 'Tüm izinler' : ['İçe aktarma', ...u.permissions.filter((p) => p !== 'import' && PERM_LABEL[p]).map((p) => PERM_LABEL[p])].join(', ')}</td>
                      <td className="num">{u.role === 'OWNER' || u.role === 'BRANCH_STAFF' ? <span className="muted">Onaylamaz</span> : u.approvalLimit ? `${Number(u.approvalLimit).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺` : <span className="muted">Sınırsız</span>}</td>
                      <td><div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <Button size="sm" onClick={() => setEditing(u)}>Düzenle</Button>
                        {u.role === 'CENTER_ADMIN' || u.role === 'FINANCE_STAFF' ? <Button size="sm" variant="ghost" onClick={() => setLimiting(u)}>Onay limiti</Button> : null}
                        <Button size="sm" variant="ghost" onClick={() => setResetting(u)}>Parola belirle</Button>
                        {!self ? <Button size="sm" variant="ghost" busy={toggle.busy} onClick={async () => {
                          if (u.status === 'DISABLED' || await confirm({ title: 'Hesabı kapat', confirmLabel: 'Hesabı kapat', message: <p style={{ margin: 0 }}><strong>{u.name}</strong> artık giriş yapamaz, açık oturumu kapanır. Geçmiş kayıtları değişmez.</p>, undo: 'Aynı satırdan “Hesabı aç” ile geri alabilirsiniz.' })) void toggle.run(u);
                        }}>{u.status === 'ACTIVE' ? 'Hesabı kapat' : 'Hesabı aç'}</Button> : null}
                      </div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'Kullanıcı ekle' : 'Kullanıcıyı düzenle'}>
        {editing ? <UserForm user={editing === 'new' ? null : editing} self={editing !== 'new' && editing.id === me.data?.user.id} onDone={async () => { setEditing(null); await users.reload(); }} /> : null}
      </Dialog>
      <Dialog open={!!resetting} onClose={() => setResetting(null)} title={resetting ? `Parola belirle · ${resetting.name}` : ''}>
        {resetting ? <PasswordForm user={resetting} onDone={() => setResetting(null)} /> : null}
      </Dialog>
      <Dialog open={!!limiting} onClose={() => setLimiting(null)} title={limiting ? `Onay limiti · ${limiting.name}` : ''}>
        {limiting ? <LimitForm user={limiting} onDone={async () => { setLimiting(null); await users.reload(); }} /> : null}
      </Dialog>
      {confirmEl}
    </>
  );
}

function UserForm({ user, self, onDone }: { user: User | null; self: boolean; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>(user?.role ?? 'FINANCE_STAFF');
  const [perms, setPerms] = useState<Perm[]>(user?.permissions ?? []);
  const [biz, setBiz] = useState<string[]>(user ? (user.scopes.map((s) => s.businessId).filter(Boolean) as string[]) : []);
  const branchScopes = user?.scopes.filter((s) => s.branchId) ?? [];
  const [branches, setBranches] = useState<string[]>(branchScopes.map((s) => s.branchId!));
  const owner = role === 'OWNER';
  const staff = role === 'BRANCH_STAFF';
  const save = useSubmit(async () => {
    const scopes = staff ? branches.map((branchId) => ({ branchId })) : [...biz.map((businessId) => ({ businessId })), ...branchScopes.map((s) => ({ branchId: s.branchId! }))];
    const permissions = role === 'FINANCE_STAFF' ? perms.filter((p) => p !== 'manage_users' && p !== 'branch_manager' && p !== 'branch_cash') : staff ? perms.filter((p) => p === 'branch_manager' || p === 'branch_cash') : [];
    if (user) await api(`/kullanicilar/${user.id}`, { method: 'PUT', json: { name, ...(user.role !== 'OWNER' && role !== user.role ? { role } : {}), permissions, scopes } });
    else await api('/kullanicilar', { method: 'POST', json: { name, email, password, role, permissions, scopes } });
    await onDone();
  });
  const togglePerm = (p: Perm) => setPerms((x) => (x.includes(p) ? x.filter((y) => y !== p) : [...x, p]));
  const toggleBiz = (id: string) => setBiz((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const toggleBranch = (id: string) => setBranches((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Ad soyad">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} />}</Field>
      {!user ? <Field label="E-posta" hint="Giriş adı olarak kullanılır">{(id) => <input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" />}</Field> : null}
      <Field label="Rol" hint={user?.role === 'OWNER' ? 'Patron hesabının rolü değiştirilemez' : user?.role === 'BRANCH_STAFF' ? 'Şube personelinin rolü değiştirilemez; gerekirse yeni hesap açın' : undefined}>{(id) => (
        <select id={id} value={role} disabled={user?.role === 'OWNER' || user?.role === 'BRANCH_STAFF' || self} onChange={(e) => { const r = e.target.value as Role; setRole(r); setPerms([]); }}>
          <option value="FINANCE_STAFF">Finans çalışanı</option>
          <option value="CENTER_ADMIN">Merkez yöneticisi</option>
          {!user || user.role === 'OWNER' ? <option value="OWNER">Patron (yalnız özet)</option> : null}
          {!user || user.role === 'BRANCH_STAFF' ? <option value="BRANCH_STAFF">Şube personeli (şube paneli)</option> : null}
        </select>
      )}</Field>
      {!user ? <Field label="Geçici parola" hint="En az 10 karakter. Kişiye güvenli yoldan iletin, ilk girişte değiştirsin.">{(id) => <input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoComplete="new-password" />}</Field> : null}
      {staff ? (
        <fieldset style={{ gridColumn: '1 / -1', border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 600, marginBottom: 6 }}>Çalıştığı şubeler</legend>
          <p className="muted" style={{ margin: '0 0 6px', fontSize: 13 }}>En az birini seçin. Birden çok şube seçilirse girişte QR bağlantısı hangi şubeyi gösteriyorsa orada çalışır.</p>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            {meta.branches.map((b) => <label key={b.id} style={{ display: 'flex', gap: 6, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={branches.includes(b.id)} onChange={() => toggleBranch(b.id)} /> {b.name}</label>)}
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', minHeight: 44, marginTop: 8 }}>
            <input type="checkbox" checked={perms.includes('branch_manager')} onChange={() => togglePerm('branch_manager')} />
            <span><strong>Şube yöneticisi</strong> <span className="muted" style={{ fontSize: 13 }}>· Kendi şubesinin ekibini görür, haftalık vardiyayı hazırlar ve yayımlar, gerçekleşen çalışmayı girer. Maaşları, başka şubeleri ve merkez onayını göremez; kendi masrafını kesinleştiremez.</span></span>
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', minHeight: 44, marginTop: 4 }}>
            <input type="checkbox" checked={perms.includes('branch_cash')} onChange={() => togglePerm('branch_cash')} />
            <span><strong>Kasa işlemleri</strong> <span className="muted" style={{ fontSize: 13 }}>· Kasa vardiyasını açar ve kapatır, kasayı devreder, gün sonu sayımını yapar, kasadan masraf öder. İşaretli değilse personel yalnız mesaisini ve görevlerini görür.</span></span>
          </label>
        </fieldset>
      ) : (
      <fieldset style={{ gridColumn: '1 / -1', border: 0, padding: 0, margin: 0 }}>
        <legend style={{ fontWeight: 600, marginBottom: 6 }}>Görebileceği işletmeler</legend>
        <p className="muted" style={{ margin: '0 0 6px', fontSize: 13 }}>{role === 'CENTER_ADMIN' ? 'Hiçbiri seçilmezse tüm grubu görür.' : 'En az birini seçin; seçilmezse hesap kapalı kalır.'}</p>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          {meta.businesses.map((b) => <label key={b.id} style={{ display: 'flex', gap: 6, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={biz.includes(b.id)} onChange={() => toggleBiz(b.id)} /> {b.name}</label>)}
        </div>
        {branchScopes.length ? <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>Ayrıca şube kapsamı: {branchScopes.map((s) => branchName(meta, s.branchId)).join(', ')}</p> : null}
      </fieldset>
      )}
      {role === 'FINANCE_STAFF' ? (
        <fieldset style={{ gridColumn: '1 / -1', border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 600, marginBottom: 6 }}>Ek izinler</legend>
          <div className="stack" style={{ gap: 4 }}>
            {PERMS.map((p) => (
              <label key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', minHeight: 32 }}>
                <input type="checkbox" checked={p.id === 'import' || perms.includes(p.id)} disabled={p.id === 'import'} onChange={() => togglePerm(p.id)} />
                <span><strong>{p.label}</strong> <span className="muted" style={{ fontSize: 13 }}>· {p.hint}{p.id === 'import' ? ' (finans çalışanında her zaman açık)' : ''}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>{owner ? 'Patron yalnız Patron Özeti’ni görür; işlem izni verilemez.' : staff ? 'Şube personeline merkez izni verilmez. Masrafları limit üstündeyse merkez onayına düşer.' : 'Merkez yöneticisi rol gereği tüm izinlere sahiptir (onay, belgeler, bordro, dönem kapanışı, kullanıcı yönetimi).'}</p>}
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={name.trim().length < 2 || (!user && (!email || password.length < 10)) || (staff && !branches.length)}>{user ? 'Değişiklikleri kaydet' : 'Hesabı aç'}</Button></div>
    </form>
  );
}

function PasswordForm({ user, onDone }: { user: User; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const save = useSubmit(async () => {
    await api(`/kullanicilar/${user.id}/parola`, { method: 'PUT', json: { password } });
    setDone(true);
  });
  if (done) return <div className="stack"><Alert tone="good" title="Parola değiştirildi">{user.name} kişisinin açık oturumları kapandı. Yeni parolayı kişiye güvenli yoldan iletin.</Alert><div><Button onClick={onDone}>Kapat</Button></div></div>;
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Yeni geçici parola" hint="En az 10 karakter">{(id) => <input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoComplete="new-password" />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Değiştirilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={password.length < 10}>Parolayı kaydet</Button></div>
    </form>
  );
}

function LimitForm({ user, onDone }: { user: User; onDone: () => void }) {
  const [unlimited, setUnlimited] = useState(!user.approvalLimit);
  const [limit, setLimit] = useState(user.approvalLimit ? Number(user.approvalLimit).toLocaleString('tr-TR', { maximumFractionDigits: 2 }) : '');
  const norm = limit.trim().replace(/\./g, '').replace(',', '.');
  const valid = unlimited || /^\d{1,15}(\.\d{1,2})?$/.test(norm);
  const save = useSubmit(async () => {
    await api(`/kullanicilar/${user.id}/onay-limiti`, { method: 'PUT', json: { limit: unlimited ? null : norm } });
    onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p style={{ gridColumn: '1 / -1', margin: 0 }}>Kişi bu tutara kadar olan şube masraflarını, masraf iadelerini ve gelen faturaları onaylar; bu tutara kadar gider, ödeme ve elden çıkış kaydı girer. Üstündeki işlem beklemede kalır ve daha yüksek limitli bir onaylayıcı kesinleştirir. Satış ve tahsilat limite tabi değildir.</p>
      <label style={{ gridColumn: '1 / -1' }} className="row"><input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} /> Sınırsız (limit yok)</label>
      {!unlimited ? <Field label="Onay limiti (TL)" hint="İşlem başına üst tutar, ör. 25.000">{(id) => <input id={id} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} required />}</Field> : null}
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!valid}>Limiti kaydet</Button></div>
    </form>
  );
}
