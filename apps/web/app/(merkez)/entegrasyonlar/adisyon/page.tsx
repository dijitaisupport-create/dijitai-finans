'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, StatusBadge, useConfirm } from '@/components/ui';
import { branchName, useMeta } from '@/components/shell/meta';

interface Client { id: string; kind: string; label: string; tokenHint: string; branchIds: string[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; active: boolean }

/** Dijitai Pass ↔ Adisyon: şube sınırlı entegrasyon anahtarı. Anahtar yalnız bir kez gösterilir. */
export default function AdisyonLinkPage() {
  const meta = useMeta();
  const list = useApi<{ items: Client[] }>('/entegrasyon-istemcileri');
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const revoke = useSubmit(async (c: Client) => {
    const yes = await confirm({ title: 'Anahtarı iptal et', confirmLabel: 'Anahtarı iptal et', message: <p style={{ margin: 0 }}><strong>{c.label}</strong> anahtarıyla Adisyon artık Dijitai Pass doğrulayamaz. Kasiyerler Adisyon’un kendi PIN’iyle girmeye devam eder.</p>, undo: 'Geri alınamaz; gerekirse yeni anahtar üretin.' });
    if (!yes) return;
    await api(`/entegrasyon-istemcileri/${c.id}/iptal`, { method: 'POST' });
    await list.reload();
  });
  return (
    <>
      <PageHeader title="Adisyon bağlantısı" description="Adisyon kasası, personelin Dijitai Pass kartı ve PIN'i ile kimliğini Finans'a doğrulatır." actions={<Button variant="primary" onClick={() => { setShown(null); setOpen(true); }}>Anahtar üret</Button>} />
      <ProcedureNote>
        <ul>
          <li>Finans yalnız kişinin personel kimliğini, adını, şubesini, Adisyon rolünü ve kasa yetkisini döner. Oturum açılmaz, finansal kayıt oluşmaz.</li>
          <li>Kimin Adisyon’a gireceğini ve rolünü (müdür, kasiyer, garson) personel kartındaki “Adisyon rolü” belirler. Rol seçilmemiş kişi giremez.</li>
          <li>Anahtar yalnız seçtiğiniz şubelerde geçerlidir ve bir kez gösterilir. Adisyon sunucusunun gizli ayarlarına kaydedin; sohbete, e-postaya veya koda yazmayın.</li>
          <li>Şu an kartın QR kodu okutulur. NFC kart doğrulaması hazır olduğunda aynı bağlantıya eklenecek.</li>
        </ul>
      </ProcedureNote>
      {list.loading && !list.data ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : list.data ? (
        <Card title="Anahtarlar">
          {!list.data.items.length ? <EmptyState title="Anahtar yok" reason="Adisyon henüz bağlanmadı. Bağlantı için anahtar üretin." /> : (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Ad</th><th>Şubeler</th><th>Son kullanım</th><th>Durum</th><th><span className="visually-hidden">İşlem</span></th></tr></thead>
                <tbody>
                  {list.data.items.map((c) => (
                    <tr key={c.id}>
                      <td><strong>{c.label}</strong><div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}>…{c.tokenHint} · {dateTime(c.createdAt)}</div></td>
                      <td>{c.branchIds.map((b) => branchName(meta, b)).join(', ')}</td>
                      <td>{c.lastUsedAt ? dateTime(c.lastUsedAt) : <span className="muted">Kullanılmadı</span>}</td>
                      <td>{c.active ? <StatusBadge tone="good">Etkin</StatusBadge> : <StatusBadge tone="neutral">İptal edildi</StatusBadge>}</td>
                      <td>{c.active ? <Button size="sm" variant="ghost" busy={revoke.busy} onClick={() => void revoke.run(c)}>Anahtarı iptal et</Button> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
      <Card title="Şube kimlikleri">
        <p className="dj-small muted" style={{ marginTop: 0 }}>Adisyon panelindeki “Finans şube kimliği” alanına bu değeri yazın. Gizli değildir.</p>
        {meta.branches.length ? (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Şube</th><th>Finans şube kimliği</th><th><span className="visually-hidden">İşlem</span></th></tr></thead>
              <tbody>
                {meta.branches.map((b) => (
                  <tr key={b.id}><td>{b.name}</td><td style={{ fontFamily: 'monospace' }}>{b.id}</td><td><Button size="sm" variant="ghost" aria-label={`${b.name} kimliğini kopyala`} onClick={() => { void navigator.clipboard?.writeText(b.id); }}>Kimliği kopyala</Button></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState title="Şube yok" reason="Önce işletme ve şube tanımlayın." />}
      </Card>
      <Dialog open={open} onClose={() => setOpen(false)} title={shown ? 'Anahtar üretildi' : 'Adisyon anahtarı üret'}>
        {open ? (shown ? (
          <div className="stack">
            <Alert tone="warning" title="Bu anahtar bir daha gösterilmeyecek">Şimdi kopyalayıp Adisyon sunucusunun gizli ayarına kaydedin.</Alert>
            <input aria-label="Entegrasyon anahtarı" readOnly value={shown} onFocus={(e) => e.target.select()} style={{ fontFamily: 'monospace', width: '100%' }} />
            <div className="row"><Button onClick={() => { void navigator.clipboard?.writeText(shown); }}>Anahtarı kopyala</Button><Button variant="primary" onClick={() => { setOpen(false); setShown(null); }}>Kaydettim, kapat</Button></div>
          </div>
        ) : <CreateForm onDone={async (t) => { setShown(t); await list.reload(); }} />) : null}
      </Dialog>
      {confirmEl}
    </>
  );
}

function CreateForm({ onDone }: { onDone: (token: string) => void }) {
  const meta = useMeta();
  const [label, setLabel] = useState('Adisyon');
  const [branches, setBranches] = useState<string[]>([]);
  const save = useSubmit(async () => {
    const r = await api<{ token: string }>('/entegrasyon-istemcileri', { method: 'POST', json: { label: label.trim(), branchIds: branches } });
    onDone(r.token);
  });
  return (
    <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Ad" hint="Ör. Adisyon kasa sunucusu">{(id) => <input id={id} value={label} onChange={(e) => setLabel(e.target.value)} required minLength={2} maxLength={80} />}</Field>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend>Geçerli şubeler</legend>
        {meta.branches.map((b) => (
          <label key={b.id} className="row"><input type="checkbox" checked={branches.includes(b.id)} onChange={(e) => setBranches(e.target.checked ? [...branches, b.id] : branches.filter((x) => x !== b.id))} /> {b.name}</label>
        ))}
      </fieldset>
      {save.error ? <Alert tone="critical" title="Üretilemedi">{save.error.message}</Alert> : null}
      <div className="row"><Button variant="primary" type="submit" busy={save.busy} disabled={!branches.length || label.trim().length < 2}>Anahtarı üret</Button></div>
    </form>
  );
}
