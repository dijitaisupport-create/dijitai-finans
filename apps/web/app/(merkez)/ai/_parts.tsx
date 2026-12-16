'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Dialog, ErrorState, Field, Loading, Money, StatusBadge, type Tone } from '@/components/ui';

export type Severity = 'critical' | 'warning' | 'info';
export type FindingStatus = 'NEW' | 'REVIEWING' | 'ASSIGNED' | 'DEFERRED' | 'RESOLVED' | 'FALSE_POSITIVE';
export interface Finding {
  id: string; agent: string; rule: string; title: string; severity: Severity;
  businessId: string | null; business: string | null; branchId: string | null; branch: string | null;
  periodFrom: string | null; periodTo: string | null; reason: string; impact: string | null; impactLabel: string | null;
  method: string; sources: { label: string; href: string }[]; details: Record<string, unknown> | null; action: string;
  status: FindingStatus; statusLabel: string; assignedToId: string | null; assignedTo: string | null; deferredUntil: string | null;
  active: boolean; firstSeenAt: string; lastSeenAt: string;
}
export interface FindingDetail extends Finding {
  history: { at: string; action: string; fromStatus: string | null; toStatus: string | null; note: string | null; user: string | null }[];
  assignable: { id: string; name: string }[];
}

export const SEV: Record<Severity, { tone: Tone; label: string }> = {
  critical: { tone: 'critical', label: 'Acil' },
  warning: { tone: 'warning', label: 'Önemli' },
  info: { tone: 'info', label: 'Bilgi' },
};
export const STATUS: Record<FindingStatus, { label: string; tone: Tone }> = {
  NEW: { label: 'Yeni', tone: 'info' },
  REVIEWING: { label: 'İnceleniyor', tone: 'neutral' },
  ASSIGNED: { label: 'Görev atandı', tone: 'neutral' },
  DEFERRED: { label: 'Ertelendi', tone: 'neutral' },
  RESOLVED: { label: 'Çözüldü', tone: 'good' },
  FALSE_POSITIVE: { label: 'Hatalı tespit', tone: 'neutral' },
};
export const AGENT_NAME: Record<string, string> = {
  DIRECTOR: 'Finans Direktörü', EXPENSE: 'Gider Denetçisi', PURCHASE: 'Satın Alma Denetçisi', PERSONNEL: 'Personel Analizi',
  CASHFLOW: 'Nakit Akışı', RECONCILIATION: 'Mutabakat Denetçisi', DOCUMENT: 'Belge Denetçisi', PROFITABILITY: 'Kârlılık Analizi',
};
const ACTION: Record<string, string> = {
  CREATED: 'Bulundu', UPDATED: 'Güncellendi', STATUS: 'Durum değişti', ASSIGNED: 'Sorumlu', NOTE: 'Not', CLEARED: 'Koşul artık görülmüyor', RECURRED: 'Yeniden görüldü', DEFER_ENDED: 'Erteleme bitti',
};

const period = (f: Pick<Finding, 'periodFrom' | 'periodTo'>) => (f.periodFrom ? (f.periodTo && f.periodTo !== f.periodFrom ? `${date(f.periodFrom)} – ${date(f.periodTo)}` : date(f.periodFrom)) : null);
export const where = (f: Pick<Finding, 'business' | 'branch'>) => (f.business ? `${f.business}${f.branch ? ` › ${f.branch}` : ''}` : 'Grup geneli');

/** Bulgu kartı: başlık, önem, yer, neden, etki ve önerilen adım; ayrıntı düğmesi */
export function FindingItem({ f, onOpen }: { f: Finding; onOpen: (id: string) => void }) {
  return (
    <li data-severity={f.severity}>
      <div className="dj-interco-head">
        <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <StatusBadge tone={SEV[f.severity].tone}>{SEV[f.severity].label}</StatusBadge>
          <span className="muted dj-small">{AGENT_NAME[f.agent] ?? f.agent} · {where(f)}</span>
          {f.status !== 'NEW' ? <StatusBadge tone={STATUS[f.status].tone}>{STATUS[f.status].label}</StatusBadge> : null}
        </span>
        {f.impact ? <strong title={f.impactLabel ?? undefined}><Money value={f.impact} /></strong> : null}
      </div>
      <h3 className="dj-brief-title">{f.title}</h3>
      <p className="dj-dayend-note"><span className="muted">Neden: </span>{f.reason}</p>
      <p className="dj-dayend-note"><span className="muted">Önerilen adım: </span>{f.action}</p>
      <div className="dj-interco-head">
        <span className="muted dj-dayend-note">{period(f) ? `Dönem: ${period(f)}` : ''}{f.assignedTo ? ` · Sorumlu: ${f.assignedTo}` : ''}</span>
        <Button size="sm" onClick={() => onOpen(f.id)} aria-label={`Ayrıntı ve işlem: ${f.title}`}>Ayrıntı ve işlem</Button>
      </div>
    </li>
  );
}

/** Bulgu ayrıntısı: yöntem, kaynak kayıtlar, nakit açığı nedenleri, durum/sorumlu/erteleme/not ve çözüm geçmişi */
export function FindingDialog({ id, onClose, onChanged, canAssignOthers, me }: { id: string | null; onClose: () => void; onChanged: () => void; canAssignOthers: boolean; me: string | null }) {
  const { data, error, loading, reload } = useApi<FindingDetail>(id ? `/ai/bulgular/${id}` : null);
  return (
    <Dialog open={!!id} onClose={onClose} title={data?.title ?? 'Bulgu'}>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <FindingBody f={data} onChanged={async () => { await reload(); onChanged(); }} canAssignOthers={canAssignOthers} me={me} />
      ) : null}
    </Dialog>
  );
}

function FindingBody({ f, onChanged, canAssignOthers, me }: { f: FindingDetail; onChanged: () => Promise<void>; canAssignOthers: boolean; me: string | null }) {
  const [status, setStatus] = useState<FindingStatus>(f.status);
  const [assignee, setAssignee] = useState(f.assignedToId ?? '');
  const [until, setUntil] = useState(f.deferredUntil ?? '');
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);
  const [explain, setExplain] = useState<{ text: string; external: boolean; reason: string | null } | null>(null);
  const save = useSubmit(async () => {
    const body: Record<string, unknown> = {};
    if (status !== f.status) body.status = status;
    if ((assignee || null) !== f.assignedToId) body.assignedToId = assignee || null;
    if (status === 'DEFERRED') body.deferredUntil = until || null;
    if (note.trim()) body.note = note.trim();
    await api(`/ai/bulgular/${f.id}`, { method: 'PUT', json: body });
    setNote('');
    setDone(true);
    await onChanged();
  });
  const ask = useSubmit(async () => setExplain(await api(`/ai/bulgular/${f.id}/acikla`, { method: 'POST' })));
  const causes = (f.details?.causes ?? null) as { date: string; amount: string; label: string; certainty: string }[] | null;
  const firstGap = (f.details?.firstGap ?? null) as { date: string; amount: string } | null;
  const net = (f.details?.net ?? null) as { kesin: string; planlı: string; tahmini: string } | null;
  const people = canAssignOthers ? f.assignable : f.assignable.filter((u) => u.id === me);
  return (
    <div className="stack">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <StatusBadge tone={SEV[f.severity].tone}>{SEV[f.severity].label}</StatusBadge>
        <StatusBadge tone={STATUS[f.status].tone}>{STATUS[f.status].label}</StatusBadge>
        {!f.active ? <span className="dj-small muted">Son analizde koşul görülmedi</span> : null}
      </div>
      <dl className="dj-dl">
        <dt>Denetçi</dt><dd>{AGENT_NAME[f.agent] ?? f.agent}</dd>
        <dt>Şirket / şube</dt><dd>{where(f)}</dd>
        {period(f) ? <><dt>Dönem</dt><dd>{period(f)}</dd></> : null}
        <dt>Neden</dt><dd>{f.reason}</dd>
        {f.impact ? <><dt>{f.impactLabel ?? 'Etkisi'}</dt><dd><Money value={f.impact} /></dd></> : null}
        <dt>Nasıl bulundu</dt><dd className="dj-small">{f.method}</dd>
        <dt>Önerilen adım</dt><dd>{f.action}</dd>
        <dt>İlk / son görülme</dt><dd className="dj-small">{dateTime(f.firstSeenAt)} / {dateTime(f.lastSeenAt)}</dd>
      </dl>
      {firstGap ? (
        <div className="stack" style={{ gap: 6 }}>
          <h3 className="dj-brief-title">Nakit açığı</h3>
          <p className="dj-small" style={{ margin: 0 }}>İlk açık: <strong>{date(firstGap.date)}</strong>, <Money value={firstGap.amount} />.{net ? <> 90 gün net etki: kesin <Money value={net.kesin} />, planlı <Money value={net.planlı} />, tahmini <Money value={net.tahmini} />.</> : null}</p>
          {causes?.length ? (
            <div className="dj-table-wrap"><table className="dj-table"><caption className="visually-hidden">Açığa yol açan en büyük ödemeler</caption>
              <thead><tr><th scope="col">Tarih</th><th scope="col">Ödeme</th><th scope="col">Kesinlik</th><th scope="col" className="num">Tutar</th></tr></thead>
              <tbody>{causes.map((c, i) => <tr key={i}><td>{date(c.date)}</td><td>{c.label}</td><td>{c.certainty}</td><td className="num"><Money value={c.amount} /></td></tr>)}</tbody>
            </table></div>
          ) : null}
        </div>
      ) : null}
      {f.sources.length ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }} aria-label="Kaynak kayıtlar ve ekranlar">
          {f.sources.map((s, i) => <Link key={i} className="dj-btn" data-size="sm" href={s.href}>{s.label}</Link>)}
        </div>
      ) : null}
      <div>
        <Button size="sm" variant="ghost" busy={ask.busy} onClick={() => void ask.run()}>Sade açıklama iste</Button>
        {explain ? <p className="dj-small" style={{ margin: '6px 0 0' }}>{explain.text}{!explain.external && explain.reason ? <span className="muted"> ({explain.reason})</span> : null}</p> : null}
      </div>

      <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); setDone(false); void save.run(); }}>
        <h3 className="dj-brief-title">Takip</h3>
        <Field label="Durum">{(id) => (
          <select id={id} value={status} onChange={(e) => setStatus(e.target.value as FindingStatus)}>
            {(Object.keys(STATUS) as FindingStatus[]).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}
          </select>
        )}</Field>
        <Field label="Sorumlu" optional={status !== 'ASSIGNED'} hint={canAssignOthers ? undefined : 'Başkasına atamak onay izni ister; kendinizi atayabilirsiniz.'}>{(id) => (
          <select id={id} value={assignee} onChange={(e) => setAssignee(e.target.value)} required={status === 'ASSIGNED'}>
            <option value="">Seçilmedi</option>
            {people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            {f.assignedToId && !people.some((u) => u.id === f.assignedToId) ? <option value={f.assignedToId}>{f.assignedTo ?? 'Mevcut sorumlu'}</option> : null}
          </select>
        )}</Field>
        {status === 'DEFERRED' ? <Field label="Şu tarihe kadar ertele" hint="Bu tarihte bulgu yeniden “Yeni” olur.">{(id) => <input id={id} type="date" value={until} onChange={(e) => setUntil(e.target.value)} required />}</Field> : null}
        <Field label="Not" optional={status !== 'FALSE_POSITIVE'} hint={status === 'FALSE_POSITIVE' ? 'Neden hatalı olduğunu kısaca yazın.' : undefined}>{(id) => <textarea id={id} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required={status === 'FALSE_POSITIVE' && f.status !== 'FALSE_POSITIVE'} />}</Field>
        {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
        {done && !save.error ? <Alert tone="good" title="Kaydedildi" /> : null}
        <p className="dj-small muted" style={{ margin: 0 }}>Bu işlem yalnız bulgunun takibini değiştirir; hiçbir finansal kayıt oluşturulmaz veya düzeltilmez.</p>
        <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy}>Takibi kaydet</Button></div>
      </form>

      <div className="stack" style={{ gap: 6 }}>
        <h3 className="dj-brief-title">Çözüm geçmişi</h3>
        <ol className="dj-small" style={{ margin: 0, paddingLeft: 18 }}>
          {f.history.map((h, i) => (
            <li key={i}>
              <span className="muted">{dateTime(h.at)}</span> · {ACTION[h.action] ?? h.action}
              {h.toStatus ? `: ${STATUS[h.toStatus as FindingStatus]?.label ?? h.toStatus}` : ''}
              {h.user ? ` · ${h.user}` : ''}{h.note ? ` · “${h.note}”` : ''}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
