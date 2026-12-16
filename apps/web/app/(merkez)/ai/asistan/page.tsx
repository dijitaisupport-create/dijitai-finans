'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, Field, PageHeader, ProcedureNote } from '@/components/ui';

interface Answer {
  intent: string; answered: boolean; title: string; text: string[];
  table: { columns: string[]; align: ('left' | 'right')[]; rows: string[][] } | null;
  period: { from: string; to: string; label: string } | null;
  scope: string; freshness: string; sources: { label: string; href: string }[]; method: string; caveats: string[];
  note: string | null; noteReason: string | null;
}

/** Dijitai AI › Finans asistanı: Türkçe soru, yalnız izinli salt okunur hesaplardan yanıt */
export default function AssistantPage() {
  const ex = useApi<{ examples: string[] }>('/ai/sor');
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState<{ q: string; a: Answer }[]>([]);
  const ask = useSubmit(async (text: string) => {
    const a = await api<Answer>('/ai/sor', { method: 'POST', json: { soru: text } });
    setAsked((x) => [{ q: text, a }, ...x].slice(0, 10));
    setQ('');
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (q.trim().length >= 3) void ask.run(q.trim()); };
  return (
    <>
      <PageHeader title="Finans asistanı" description="Sorunuzu günlük dille yazın. Yanıt, yetkili olduğunuz kayıtlardan paneldeki hesaplamayla hazırlanır; kaynağı ve güncelliği yanında yazar." />
      <Card>
        <form className="dj-form dj-form-one" onSubmit={submit}>
          <Field label="Sorunuz">{(id) => <input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Örn. Bu hafta hangi ödemeler var?" maxLength={300} autoComplete="off" />}</Field>
          {ask.error ? <Alert tone="critical" title="Yanıtlanamadı">{ask.error.message}</Alert> : null}
          <div className="dj-form-actions"><Button variant="primary" type="submit" busy={ask.busy} disabled={q.trim().length < 3}>Sor</Button></div>
        </form>
        {ex.data ? (
          <div className="stack" style={{ gap: 6, marginTop: 12 }}>
            <span className="dj-small muted">Örnek sorular</span>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {ex.data.examples.map((e) => <Button key={e} size="sm" variant="ghost" disabled={ask.busy} onClick={() => void ask.run(e)}>{e}</Button>)}
            </div>
          </div>
        ) : null}
      </Card>
      <div className="stack">
        {asked.map(({ q: question, a }, i) => (
          <Card key={`${i}-${question}`} title={a.title} subtitle={`Soru: “${question}”`}>
            <div className="stack" style={{ gap: 8 }}>
              {!a.answered ? <Alert tone="info" title={a.intent === 'UNKNOWN' ? 'Bu soruyu henüz yanıtlayamıyorum' : 'Yanıt verilemedi'}>{a.text.join(' ')}</Alert> : <div className="dj-brief-text">{a.text.map((t, j) => <p key={j}>{t}</p>)}</div>}
              {a.table ? (
                <div className="dj-table-wrap"><table className="dj-table">
                  <thead><tr>{a.table.columns.map((c, j) => <th key={j} scope="col" className={a.table!.align[j] === 'right' ? 'num' : undefined}>{c}</th>)}</tr></thead>
                  <tbody>{a.table.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className={a.table!.align[k] === 'right' ? 'num' : undefined}>{c}</td>)}</tr>)}</tbody>
                </table></div>
              ) : null}
              {a.caveats.length ? <ul className="dj-small" style={{ margin: 0, paddingLeft: 18 }}>{a.caveats.map((c, j) => <li key={j}>{c}</li>)}</ul> : null}
              {a.note ? <p className="dj-small" style={{ margin: 0 }}><span className="muted">Yorum: </span>{a.note}</p> : null}
              <dl className="dj-dl dj-small">
                {a.period ? <><dt>Dönem</dt><dd>{a.period.label}</dd></> : null}
                <dt>Kapsam</dt><dd>{a.scope}</dd>
                <dt>Güncellik</dt><dd>{a.freshness}</dd>
                {a.answered ? <><dt>Hesap</dt><dd>{a.method}</dd></> : null}
              </dl>
              {a.sources.length ? <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{a.sources.map((s, j) => <Link key={j} className="dj-btn" data-size="sm" href={s.href}>{s.label}</Link>)}</div> : null}
            </div>
          </Card>
        ))}
      </div>
      <ProcedureNote>
        <ul>
          <li>Asistan yalnız okur: kayıt oluşturmaz, ödeme yapmaz, hiçbir şeyi değiştirmez.</li>
          <li>Rakamlar paneldeki, nakit tahminindeki ve borç/alacak ekranlarındaki hesaplamanın aynısıdır; asistan kendi hesabını yapmaz.</li>
          <li>Maaş içeren sorular bordro izni ister. Veri eksikse yanıt bunu açıkça yazar; eksik veri sıfır sayılmaz.</li>
          <li>Yapay zekâ yorumu kapalıyken yanıtlar kurallara göre hazırlanır; açık olsa da dışarıya kişi, firma adı veya hesap numarası gönderilmez.</li>
        </ul>
      </ProcedureNote>
    </>
  );
}
