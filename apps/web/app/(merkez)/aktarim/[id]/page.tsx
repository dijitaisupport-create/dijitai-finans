'use client';
import Link from 'next/link';
import { use, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Card, ErrorState, Field, Loading, Money, PageHeader, StatusBadge, useConfirm } from '@/components/ui';
import { accName, useMeta } from '@/components/shell/meta';

interface Detail {
  id: string; fileName: string; fileSha256: string; sourceLabel: string; status: string; moneyAccountId: string; headers: string[]; mapping: Record<string, string>; fields: string[];
  counts: { rows: number; valid: number; errors: number; duplicates: number; posted: number };
  range: { from: string; to: string } | null;
  rows: { id: string; rowNumber: number; date: string | null; amount: string | null; description: string | null; reference: string | null; category: string | null; counterpartyName: string | null; counterpartyMatched: boolean; status: string; errors: string[]; journalId: string | null }[];
  mappingHistory: { at: string; mapping: Record<string, string> }[];
  sheetName: string | null; headerRow: number; templateId: string | null;
  counterparty: { named: number; matched: number; unmatched: number };
}
const FIELD_LABEL: Record<string, string> = { date: 'Tarih', amount: 'Tutar', direction: 'Yön (borç/alacak)', description: 'Açıklama', reference: 'Referans / dekont no', category: 'Kategori', counterparty: 'Cari (müşteri/tedarikçi) adı', branch: 'Şube', activity: 'Faaliyet' };
const REQUIRED = ['date', 'amount'];

export default function ImportDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const meta = useMeta();
  const [status, setStatus] = useState('');
  const d = useApi<Detail>(`/aktarim/${id}${status ? `?status=${status}` : ''}`);
  const [draft, setMapping] = useState<Record<string, string> | null>(null);
  const [inflowAs, setInflow] = useState<'COLLECTION' | 'SALE'>('COLLECTION');
  const [outflowAs, setOutflow] = useState<'PAYABLE_PAYMENT' | 'EXPENSE'>('PAYABLE_PAYMENT');
  const [result, setResult] = useState<{ posted: number; duplicates: number; errors: number } | null>(null);
  const prior = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('onceki') === '1';
  const [confirmEl, confirm] = useConfirm();
  const mapping = draft ?? d.data?.mapping ?? {};
  const remap = useSubmit(async () => {
    await api(`/aktarim/${id}/eslestirme`, { method: 'PUT', json: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)) });
    setMapping(null);
    await d.reload();
  });
  const commit = useSubmit(async () => {
    const r = await api<{ posted: number; duplicates: number; errors: number }>(`/aktarim/${id}/onayla`, { method: 'POST', json: { inflowAs, outflowAs } });
    setResult(r);
    await d.reload();
  });
  const templates = useApi<{ id: string; name: string }[]>('/aktarim/sablonlar');
  const [tplName, setTplName] = useState('');
  const [tplSaved, setTplSaved] = useState<{ name: string; updated: boolean } | null>(null);
  const autoTpl = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('sablon') === 'otomatik';
  const saveTpl = useSubmit(async () => {
    const r = await api<{ name: string; updated: boolean }>(`/aktarim/${id}/sablon`, { method: 'POST', json: { name: tplName } });
    setTplSaved(r);
    await Promise.all([templates.reload(), d.reload()]);
  });
  const cancel = useSubmit(async () => {
    await api(`/aktarim/${id}/iptal`, { method: 'POST' });
    await d.reload();
  });
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  const b = d.data!;
  const preview = b.status === 'PREVIEW';
  const dirty = JSON.stringify(mapping) !== JSON.stringify(b.mapping);
  const tplLabel = b.templateId ? templates.data?.find((t) => t.id === b.templateId)?.name : null;
  const hasCp = !!b.mapping.counterparty;
  return (
    <>
      <PageHeader title={b.fileName} description={`${b.sourceLabel} · ${accName(meta, b.moneyAccountId)}${b.range ? ` · ${date(b.range.from)} – ${date(b.range.to)}` : ''}${b.sheetName ? ` · Sayfa: ${b.sheetName}` : ''}${b.headerRow > 1 ? ` · Başlık ${b.headerRow}. satırda` : ''}`} actions={<Link className="dj-btn" href="/aktarim">← Aktarımlar</Link>} />
      <div className="stack">
        {prior ? <Alert tone="warning" title="Bu dosya bu hesaba daha önce aktarılmış">Daha önce işlenen satırlar “mükerrer” olarak işaretlenir ve tekrar kaydedilmez.</Alert> : null}
        {autoTpl && tplLabel && preview ? <Alert tone="info" title={`“${tplLabel}” şablonu uygulandı`}>Dosyanın başlıkları bu kayıtlı şablonla aynı olduğu için sütun eşlemesi şablondan alındı. Gerekirse aşağıdan değiştirebilirsiniz.</Alert> : null}
        {hasCp && b.counterparty.unmatched > 0 ? <Alert tone="warning" title={`${b.counterparty.unmatched} satırdaki cari adı Cariler listesinde yok`} action={<Link className="dj-btn" data-size="sm" href="/cariler">Carileri aç</Link>}>Bu satırlar aktarılır ama cari atanmamış borç/alacak olarak ayrı görünür. Önce cariyi aynı adla ekleyip eşlemeyi yeniden uygularsanız satırlar cariye bağlanır.</Alert> : null}
        {result ? <Alert tone="good" title={`${result.posted} hareket kaydedildi`}>{result.duplicates} mükerrer satır atlandı, {result.errors} hatalı satır aktarılmadı{result.errors ? ' ve inceleme kuyruğuna eklendi' : ''}.</Alert> : null}
        <div className="grid-kpi">
          {[['Toplam satır', b.counts.rows], ['Geçerli', b.counts.valid], ['Mükerrer', b.counts.duplicates], ['Hatalı', b.counts.errors], ['Kaydedilen', b.counts.posted]].map(([l, v]) => (
            <div className="dj-kpi" key={l as string}><div className="dj-kpi-label">{l}</div><div className="dj-kpi-value">{v}</div></div>
          ))}
        </div>
        {preview ? (
          <Card title="1. Sütun eşleme" subtitle="Başlıklara göre öneri yapıldı. Değiştirip “Eşlemeyi uygula” deyince satırlar yeniden doğrulanır. Tarih ve tutar zorunlu; yalnız tarih + tutarla eşleştirme yapılmaz, referans veya açıklama da gerekir.">
            <form className="dj-form" onSubmit={(e) => { e.preventDefault(); void remap.run(); }}>
              {b.fields.map((f) => (
                <Field key={f} label={FIELD_LABEL[f] ?? f} optional={!REQUIRED.includes(f)}>
                  {(fid) => (
                    <select id={fid} value={mapping[f] ?? ''} onChange={(e) => setMapping({ ...mapping, [f]: e.target.value })}>
                      <option value="">— eşleme yok —</option>
                      {b.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                    </select>
                  )}
                </Field>
              ))}
              {remap.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Eşleme uygulanamadı">{remap.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button type="submit" busy={remap.busy}>{dirty ? 'Eşlemeyi uygula' : 'Satırları yeniden doğrula'}</Button></div>
            </form>
            <form className="row" style={{ marginTop: 16, alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }} onSubmit={(e) => { e.preventDefault(); void saveTpl.run(); }}>
              <Field label="Şablon adı" hint="Aynı ad varsa şablon güncellenir">{(fid) => <input id={fid} value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder={`ör. ${b.sourceLabel} – ${accName(meta, b.moneyAccountId)}`} maxLength={80} list="dj-tpl-names" />}</Field>
              <datalist id="dj-tpl-names">{(templates.data ?? []).map((t) => <option key={t.id} value={t.name} />)}</datalist>
              <Button type="submit" busy={saveTpl.busy} disabled={dirty || tplName.trim().length < 2}>Şablon olarak kaydet</Button>
              {dirty ? <span className="muted">Önce eşlemeyi uygulayın.</span> : null}
            </form>
            {saveTpl.error ? <Alert tone="critical" title="Şablon kaydedilemedi">{saveTpl.error.message}</Alert> : null}
            {tplSaved ? <Alert tone="good" title={tplSaved.updated ? `“${tplSaved.name}” şablonu güncellendi` : `“${tplSaved.name}” şablonu kaydedildi`}>Başlıkları aynı olan sonraki dosyalarda bu eşleme kendiliğinden uygulanır.</Alert> : null}
          </Card>
        ) : null}
        <Card title={preview ? '2. Ön izleme' : 'Satırlar'} actions={<div className="row">
          <select aria-label="Satır durumu filtresi" className="dj-btn" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tüm satırlar</option><option value="VALID">Geçerli</option><option value="ERROR">Hatalı</option><option value="DUPLICATE">Mükerrer</option><option value="POSTED">Kaydedilen</option>
          </select>
          {b.counts.errors ? <a className="dj-btn" data-size="sm" href={`/api/aktarim/${id}/hata-raporu`}>Hatalı satır raporunu indir</a> : null}
        </div>}>
          <div className="dj-table-wrap" style={{ maxHeight: 460 }}>
            <table className="dj-table">
              <thead><tr><th>Satır</th><th>Durum</th><th>Tarih</th><th>Referans</th><th>Açıklama</th>{hasCp ? <th>Cari</th> : null}<th className="num">Tutar</th></tr></thead>
              <tbody>
                {b.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.rowNumber}</td>
                    <td>
                      {r.status === 'VALID' ? <StatusBadge tone="info">Geçerli</StatusBadge> : r.status === 'POSTED' ? <StatusBadge tone="good">Kaydedildi</StatusBadge> : r.status === 'DUPLICATE' ? <StatusBadge tone="neutral">Mükerrer</StatusBadge> : <StatusBadge tone="critical">Hatalı</StatusBadge>}
                      {r.errors.length ? <div className="dj-error" style={{ color: 'var(--dj-critical)', fontSize: 12 }}>{r.errors.join(' · ')}</div> : null}
                    </td>
                    <td>{date(r.date)}</td>
                    <td>{r.journalId ? <Link href={`/hareketler/${r.journalId}`}>{r.reference ?? 'kayıt'}</Link> : (r.reference ?? '—')}</td>
                    <td>{r.description ?? '—'}</td>
                    {hasCp ? <td>{r.counterpartyName ? <>{r.counterpartyName} {r.counterpartyMatched ? <StatusBadge tone="good">Eşleşti</StatusBadge> : <StatusBadge tone="warning">Listede yok</StatusBadge>}</> : '—'}</td> : null}
                    <td className="num"><Money value={r.amount} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12 }}>İlk 500 satır gösterilir. Dosya özeti (SHA-256): <code style={{ overflowWrap: 'anywhere' }}>{b.fileSha256}</code></p>
        </Card>
        {preview ? (
          <Card title="3. Onayla ve aktar" subtitle="Banka/kasa hareketi nakit tarafını kaydeder. Satış ve giderler genellikle kendi kaynağından (Luca/Genresman, kasa) gelir; ikinci kez gelir veya gider yaratmamak için varsayılan seçimleri koruyun.">
            <div className="dj-form">
              <Field label="Giriş (+) satırları">{(fid) => <select id={fid} value={inflowAs} onChange={(e) => setInflow(e.target.value as typeof inflowAs)}><option value="COLLECTION">Alacak tahsilatı (gelir yaratmaz)</option><option value="SALE">Satış geliri (başka kaynakta yoksa)</option></select>}</Field>
              <Field label="Çıkış (−) satırları">{(fid) => <select id={fid} value={outflowAs} onChange={(e) => setOutflow(e.target.value as typeof outflowAs)}><option value="PAYABLE_PAYMENT">Borç ödemesi (gider yaratmaz)</option><option value="EXPENSE">Gider (kategori sütunundan)</option></select>}</Field>
            </div>
            {commit.error ? <Alert tone="critical" title="Aktarım tamamlanamadı">{commit.error.message}</Alert> : null}
            <div className="row" style={{ marginTop: 12 }}>
              <Button variant="primary" busy={commit.busy} disabled={!b.counts.valid || dirty} onClick={async () => {
                if (await confirm({ title: `${b.counts.valid} satırı aktar`, confirmLabel: `${b.counts.valid} satırı aktar`, message: <p style={{ margin: 0 }}>{b.counts.valid} geçerli satır <strong>{accName(meta, b.moneyAccountId)}</strong> hesabına kesin hareket olarak işlenecek. {b.counts.errors ? `${b.counts.errors} hatalı satır aktarılmaz.` : ''} {b.counts.duplicates ? `${b.counts.duplicates} mükerrer satır atlanır.` : ''}</p>, undo: 'Kesinleşen hareket silinmez. Yanlış satır, hareket ayrıntısından gerekçeli ters kayıtla düzeltilir. Dosya tekrar yüklenirse mükerrer kayıt oluşmaz.' })) void commit.run();
              }}>{b.counts.valid} satırı aktar</Button>
              <Button variant="ghost" busy={cancel.busy} onClick={async () => {
                if (await confirm({ title: 'Aktarımı iptal et', confirmLabel: 'Aktarımı iptal et', danger: true, message: <p style={{ margin: 0 }}>Bu ön izleme kapatılır, hiçbir finansal hareket oluşmaz.</p>, undo: 'İptal edilen aktarım silinmez, geçmişte kalır. Aynı dosyayı yeniden yükleyerek baştan başlayabilirsiniz.' })) void cancel.run();
              }}>Aktarımı iptal et</Button>
              {dirty ? <span className="muted">Önce eşlemeyi uygulayın.</span> : null}
            </div>
          </Card>
        ) : null}
        {b.mappingHistory.length ? (
          <Card title="Eşleme geçmişi">
            <ul>{b.mappingHistory.map((h, i) => <li key={i}>{dateTime(h.at)}: {Object.entries(h.mapping).map(([k, v]) => `${FIELD_LABEL[k] ?? k} ← ${v}`).join(', ')}</li>)}</ul>
          </Card>
        ) : null}
      </div>
    {confirmEl}
    </>
  );
}
