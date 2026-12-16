'use client';
import { useState } from 'react';
import { Me, useApi } from '@/lib/hooks';
import { EmptyState, ErrorState, Field, Loading, PageHeader, Segmented } from '@/components/ui';
import { AGENT_NAME, Finding, FindingDialog, FindingItem, FindingStatus, STATUS } from '../_parts';

type Durum = 'open' | 'closed' | 'all';

/** Dijitai AI › Finansal bulgular: tüm denetçilerin bulguları, takip durumu ve geçmişi */
export default function FindingsPage() {
  const [durum, setDurum] = useState<Durum>('open');
  // Ajanlar ekranından gelen denetçi seçimi (?ajan=…); sayfa yalnız oturum doğrulandıktan sonra tarayıcıda çizilir
  const [ajan, setAjan] = useState(() => {
    const a = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('ajan');
    return a && AGENT_NAME[a] ? a : '';
  });
  const [onem, setOnem] = useState('');
  const [status, setStatus] = useState<FindingStatus | ''>('');
  const qs = new URLSearchParams({ durum: status || durum, ...(ajan ? { ajan } : {}), ...(onem ? { onem } : {}) }).toString();
  const { data, error, loading, reload } = useApi<{ items: Finding[]; total: number }>(`/ai/bulgular?${qs}`);
  const me = useApi<Me>('/auth/ben');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Finansal bulgular" description="Denetçilerin bulduğu konular: neden, etkisi, kaynak kayıtlar ve önerilen adım. Aynı konu ikinci kez listelenmez; durumu buradan takip edin." />
      <div className="dj-filters">
        <div className="stack" style={{ gap: 4 }}>
          <span className="dj-field-label">Göster</span>
          <div className="dj-seg-scroll"><Segmented label="Göster" value={durum} onChange={(v) => { setDurum(v); setStatus(''); }} options={[{ value: 'open', label: 'Açık' }, { value: 'closed', label: 'Kapanan' }, { value: 'all', label: 'Tümü' }]} /></div>
        </div>
        <Field label="Denetçi">{(id) => (
          <select id={id} value={ajan} onChange={(e) => setAjan(e.target.value)}>
            <option value="">Tümü</option>
            {Object.entries(AGENT_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        )}</Field>
        <Field label="Önem">{(id) => (
          <select id={id} value={onem} onChange={(e) => setOnem(e.target.value)}>
            <option value="">Tümü</option><option value="critical">Acil</option><option value="warning">Önemli</option><option value="info">Bilgi</option>
          </select>
        )}</Field>
        <Field label="Durum">{(id) => (
          <select id={id} value={status} onChange={(e) => setStatus(e.target.value as FindingStatus | '')}>
            <option value="">Seçime göre</option>
            {(Object.keys(STATUS) as FindingStatus[]).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}
          </select>
        )}</Field>
      </div>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        data.items.length ? (
          <div className="stack">
            <p className="dj-small muted" style={{ margin: 0 }}>{data.total} bulgu{data.total > data.items.length ? `, ilk ${data.items.length} gösteriliyor` : ''}. Önem ve parasal etkiye göre sıralı.</p>
            <ul className="dj-brief-list">{data.items.map((f) => <FindingItem key={f.id} f={f} onOpen={setOpen} />)}</ul>
          </div>
        ) : (
          <EmptyState title="Bu seçimde bulgu yok" reason={durum === 'open' && !ajan && !onem && !status ? 'Açık bulgu yok. Denetçiler her sabah kendiliğinden çalışır; Günlük yönetici özetinden hemen çalıştırabilirsiniz.' : 'Filtreleri değiştirerek diğer bulgulara bakabilirsiniz.'} />
        )
      ) : null}
      <FindingDialog id={open} onClose={() => setOpen(null)} onChanged={reload} canAssignOthers={!!me.data && (me.data.user.role === 'CENTER_ADMIN' || me.data.user.permissions.includes('approve'))} me={me.data?.user.id ?? null} />
    </>
  );
}
