'use client';
import { Fragment, useState } from 'react';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Dialog, Field } from '@/components/ui';

export interface Legal {
  status: string; legalName: string | null; taxId: string | null; taxOffice: string | null; address: string | null; email: string | null;
  validFrom: string | null; note: string | null;
}
interface Props {
  business: { id: string; name: string; legal: Legal; legalHistory: { legalName: string | null; validFrom: string | null; validTo: string | null }[] };
  admin: boolean;
  onSaved: () => Promise<unknown> | void;
}
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const vkn = (v: string) => v.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');

/** Firma kartının resmî bilgileri: unvan, vergi numarası, vergi dairesi, adres ve e-posta */
export function LegalInfo({ business: b, admin, onSaved }: Props) {
  const l = b.legal;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ legalName: '', taxId: '', taxOffice: '', address: '', email: '', validFrom: '', verified: false });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const start = () => {
    setF({
      legalName: l.legalName ?? b.name, taxId: l.taxId ?? '', taxOffice: l.taxOffice ?? '', address: l.address ?? '', email: l.email ?? '',
      validFrom: l.validFrom ?? today(), verified: l.status === 'VERIFIED',
    });
    save.setError(null);
    setOpen(true);
  };
  const save = useSubmit(async () => {
    const { verified, ...rest } = f;
    await api(`/isletmeler/${b.id}/hukuki-eslesme`, { method: 'POST', json: { ...rest, note: l.legalName ? l.note ?? undefined : undefined, verificationStatus: verified && canVerify ? 'VERIFIED' : 'UNVERIFIED' } });
    setOpen(false);
    await onSaved();
  });
  const rows: [string, string | null][] = [
    ['Resmî unvan', l.legalName], ['Vergi numarası', l.taxId ? vkn(l.taxId) : null], ['Vergi dairesi', l.taxOffice], ['Adres', l.address], ['E-posta', l.email],
  ];
  const filled = rows.some(([, v]) => v);
  const canVerify = f.taxId.replace(/\s/g, '').length === 10 && !!f.taxOffice.trim();
  const past = b.legalHistory.filter((h) => h.validTo && h.legalName);
  return (
    <section aria-label={`${b.name} resmî bilgileri`} style={{ marginBottom: 'var(--dj-space-4)' }}>
      {filled ? (
        <dl className="dj-dl">
          {rows.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v ?? <span className="muted">Girilmedi</span>}</dd></Fragment>)}
        </dl>
      ) : <p className="muted" style={{ marginTop: 0 }}>Vergi numarası, vergi dairesi ve adres henüz girilmedi.</p>}
      {l.status !== 'VERIFIED' ? <p className="muted">Doğrulanmamış kayıttan resmî çıktı üretilmez.</p> : null}
      {past.length ? <p className="muted">Önceki kayıtlar: {past.map((h) => `${h.legalName} (${date(h.validFrom)} – ${date(h.validTo)})`).join(', ')}</p> : null}
      {admin ? <Button size="sm" onClick={start}>{filled ? 'Resmî bilgileri düzenle' : 'Resmî bilgileri gir'}</Button> : null}
      <Dialog open={open} onClose={() => setOpen(false)} title="Resmî bilgiler">
        <Field label="Resmî unvan" required>{(id) => <input id={id} value={f.legalName} onChange={set('legalName')} maxLength={200} />}</Field>
        <Field label="Vergi numarası" optional hint="10 hane, vergi levhasındaki gibi.">{(id) => <input id={id} inputMode="numeric" value={f.taxId} onChange={set('taxId')} maxLength={14} />}</Field>
        <Field label="Vergi dairesi" optional>{(id) => <input id={id} value={f.taxOffice} onChange={set('taxOffice')} maxLength={80} />}</Field>
        <Field label="Adres" optional>{(id) => <textarea id={id} rows={3} value={f.address} onChange={set('address')} maxLength={300} />}</Field>
        <Field label="E-posta" optional>{(id) => <input id={id} type="email" value={f.email} onChange={set('email')} maxLength={160} />}</Field>
        <Field label="Geçerlilik başlangıcı" hint={l.validFrom ? 'Yazım düzeltmesi için tarihi değiştirmeyin. Unvan veya adres sonradan değiştiyse değişiklik tarihini yazın; eski bilgi geçmişte kalır.' : 'Bu bilgilerin geçerli olduğu ilk gün.'}>{(id) => <input id={id} type="date" value={f.validFrom} onChange={set('validFrom')} />}</Field>
        <label className="dj-check">
          <input type="checkbox" checked={f.verified && canVerify} disabled={!canVerify} onChange={(e) => setF((x) => ({ ...x, verified: e.target.checked }))} />
          Vergi levhasıyla karşılaştırdım, bilgiler doğru
        </label>
        {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" busy={save.busy} disabled={f.legalName.trim().length < 2 || !f.validFrom} onClick={() => void save.run()}>Resmî bilgileri kaydet</Button><Button onClick={() => setOpen(false)}>Vazgeç</Button></div>
      </Dialog>
    </section>
  );
}
