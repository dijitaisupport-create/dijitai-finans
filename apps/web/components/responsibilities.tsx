'use client';
/**
 * Ara paket 09.27: sorumluluk ve zimmet düzenleyicisi. Şube yöneticisi (kendi ekibi) ve merkez (personel kartı)
 * aynı bileşeni kullanır; yalnız adres kökü farklıdır. Zimmet yalnız ad listesidir (tek alan + Ekle).
 * Sorumluluk ataması yetki vermez; eksik yetki notu yalnız merkeze gösterilir.
 */
import { FormEvent, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { Alert, Button, EmptyState, ErrorState, Field, Loading, StatusBadge, useConfirm } from '@/components/ui';

interface Data {
  name: string;
  responsibilities: { id: string; name: string; kind: string; kindLabel: string; branchName: string; fromTemplate: boolean }[];
  custody: { id: string; name: string }[];
  missingRights: string[];
  suggestions: { templateId: string | null; name: string; kind: string; kindLabel: string; source: string }[];
  kinds: { value: string; label: string }[];
}

export function ResponsibilityEditor({ base, showMissing }: { base: string; showMissing?: boolean }) {
  const r = useApi<Data>(`${base}/sorumluluklar`);
  const [err, setErr] = useState<string | null>(null);
  const [custody, setCustody] = useState('');
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null);
  const [own, setOwn] = useState({ name: '', kind: 'GENERAL' });
  const [confirmEl, confirm] = useConfirm();
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try { await fn(); await r.reload(); return true; } catch (e) { setErr(e instanceof ApiError ? e.message : 'Kaydedilemedi, tekrar deneyin'); return false; }
  };
  const assigned = new Set(d.responsibilities.map((x) => x.name.toLocaleLowerCase('tr')));
  const open = d.suggestions.filter((s) => !assigned.has(s.name.toLocaleLowerCase('tr')));
  const addCustody = async (e: FormEvent) => {
    e.preventDefault();
    if (!custody.trim()) return setErr('Zimmet adını yazın');
    if (await run(() => api(`${base}/zimmet`, { method: 'POST', json: { name: custody } }))) setCustody('');
  };
  return (
    <div className="stack">
      {confirmEl}
      {err ? <Alert tone="critical" title={err} /> : null}
      {showMissing && d.missingRights.length ? <Alert tone="warning" title="Eksik yetki">{d.missingRights.join(' ')} Sorumluluk ataması yetki vermez; gerekirse kullanıcı yetkisini ayrıca düzenleyin.</Alert> : null}
      <section aria-labelledby="sorum-h">
        <h3 id="sorum-h" style={{ fontSize: 'var(--dj-text-md)', margin: '0 0 var(--dj-space-2)' }}>Sorumluluklar</h3>
        {d.responsibilities.length ? (
          <ul className="dj-task-list">
            {d.responsibilities.map((x) => (
              <li key={x.id}><span>{x.name} <StatusBadge tone="info">{x.kindLabel}</StatusBadge></span>
                <Button size="sm" onClick={async () => { if (await confirm({ title: `“${x.name}” sorumluluğu kaldırılsın mı?`, message: 'Kayıt geçmişte kalır; bu kişiye bu sorumluluktan yeni görev gelmez.', undo: 'Gerekirse yeniden ekleyebilirsiniz.', confirmLabel: 'Sorumluluğu kaldır' })) void run(() => api(`${base}/sorumluluklar/${x.id}`, { method: 'DELETE' })); }}>Kaldır</Button>
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Sorumluluk yok" reason="Görev tanımına göre önerilenlerden ekleyin veya kendiniz yazın." />}
        {open.length ? (
          <div className="stack" style={{ marginTop: 'var(--dj-space-3)' }}>
            <p className="dj-small muted" style={{ margin: 0 }}>Görev tanımına göre öneriler</p>
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {open.map((s) => <Button key={s.name} size="sm" onClick={() => void run(() => api(`${base}/sorumluluklar`, { method: 'POST', json: { name: s.name, kind: s.kind, templateId: s.templateId } }))}>+ {s.name}</Button>)}
            </div>
          </div>
        ) : null}
        <details className="dj-more" style={{ marginTop: 'var(--dj-space-2)' }}>
          <summary>Başka sorumluluk ekle</summary>
          <form className="stack" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`${base}/sorumluluklar`, { method: 'POST', json: { name: own.name, kind: own.kind } }))) setOwn({ name: '', kind: 'GENERAL' }); }}>
            <div className="dj-form-row">
              <Field label="Sorumluluk adı" required>{(id) => <input id={id} value={own.name} onChange={(e) => setOwn({ ...own, name: e.target.value })} maxLength={80} required />}</Field>
              <Field label="Türü" required>{(id) => <select id={id} value={own.kind} onChange={(e) => setOwn({ ...own, kind: e.target.value })}>{d.kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select>}</Field>
            </div>
            <Button type="submit">Sorumluluğu ekle</Button>
          </form>
        </details>
      </section>
      <section aria-labelledby="zimmet-h">
        <h3 id="zimmet-h" style={{ fontSize: 'var(--dj-text-md)', margin: '0 0 var(--dj-space-2)' }}>Zimmetler</h3>
        {d.custody.length ? (
          <ul className="dj-task-list">
            {d.custody.map((c) => (
              <li key={c.id}>
                {edit?.id === c.id ? (
                  <form className="row" style={{ gap: 8, flex: 1, flexWrap: 'wrap' }} onSubmit={async (e) => { e.preventDefault(); if (!edit.name.trim()) return setErr('Zimmet adını yazın'); if (await run(() => api(`${base}/zimmet/${c.id}`, { method: 'PUT', json: { name: edit.name } }))) setEdit(null); }}>
                    <input aria-label="Zimmet adı" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={80} style={{ flex: 1, minWidth: 160 }} />
                    <Button size="sm" variant="primary" type="submit">Kaydet</Button>
                    <Button size="sm" onClick={() => setEdit(null)}>Vazgeç</Button>
                  </form>
                ) : (
                  <>
                    <span>{c.name}</span>
                    <span className="dj-task-act">
                      <Button size="sm" onClick={() => setEdit({ id: c.id, name: c.name })}>Düzenle</Button>
                      <Button size="sm" onClick={async () => { if (await confirm({ title: `“${c.name}” zimmetten çıkarılsın mı?`, message: 'Eşya teslim alındıysa çıkarın. Değişiklik geçmişe kaydedilir.', undo: 'Gerekirse yeniden ekleyebilirsiniz.', confirmLabel: 'Zimmetten çıkar' })) void run(() => api(`${base}/zimmet/${c.id}`, { method: 'DELETE' })); }}>Çıkar</Button>
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="dj-small muted" style={{ margin: '0 0 var(--dj-space-2)' }}>Zimmet kaydı yok.</p>}
        <form className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 'var(--dj-space-2)' }} onSubmit={addCustody}>
          <Field label="Zimmet adı">{(id) => <input id={id} value={custody} onChange={(e) => setCustody(e.target.value)} maxLength={80} placeholder="Örnek: Kasa anahtarı" />}</Field>
          <Button type="submit">Ekle</Button>
        </form>
      </section>
    </div>
  );
}
