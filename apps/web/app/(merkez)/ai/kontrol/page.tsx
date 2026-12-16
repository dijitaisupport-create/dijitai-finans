'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, StatusBadge } from '@/components/ui';

interface Usage { requests: number; external: number; ruleOnly: number; cached: number; blocked: number; errors: number; inputTokens: number; outputTokens: number; estimatedCost: string; actualCost: string; savedCost: string }
interface Control {
  settings: {
    provider: string; model: string | null; hasKey: boolean; keyHint: string | null; externalEnabled: boolean; testMode: boolean; killSwitch: boolean; killedAt: string | null;
    inputPricePer1M: string | null; outputPricePer1M: string | null; dailyBudget: string | null; monthlyBudget: string | null; userDailyLimit: number | null;
    businessMonthlyBudget: Record<string, string>; cacheHours: number; lastTest: { at: string; ok: boolean | null; message: string | null } | null;
  };
  providers: { id: string; label: string; clientAvailable: boolean; external: boolean }[];
  businesses: { id: string; name: string }[];
  usage: { today: Usage; month: Usage; byAgent: (Usage & { key: string; label: string })[]; byUser: (Usage & { key: string; label: string })[]; byBusiness: (Usage & { key: string; label: string })[]; currency: string };
  errors: { at: string; provider: string; agent: string | null; code: string; message: string }[];
}
const ERR: Record<string, string> = {
  KILL_SWITCH: 'Acil kapatma açık', PRICE_MISSING: 'Fiyat eksik', DAILY_BUDGET: 'Günlük bütçe doldu', MONTHLY_BUDGET: 'Aylık bütçe doldu', BUSINESS_BUDGET: 'İşletme kotası doldu',
  USER_LIMIT: 'Kullanıcı sınırı doldu', KEY_UNREADABLE: 'Anahtar okunamadı', CLIENT_UNAVAILABLE: 'Bağlantı yok', PROVIDER_ERROR: 'Sağlayıcı hatası', CONNECTION_TEST: 'Bağlantı testi', AGENT_FAILED: 'Denetçi çalışamadı',
};
const usd = (v: string) => `${Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} $`;

/** Dijitai AI › Kontrol merkezi (yalnız merkez yöneticisi): sağlayıcı, anahtar, bütçe, kota, kullanım, acil kapatma, hatalar */
export default function AiControlPage() {
  const { data, error, loading, reload } = useApi<Control>('/ai/kontrol');
  return (
    <>
      <PageHeader title="AI kontrol merkezi" description="Yapay zekâ yorumunun açık olup olmadığı, harcama sınırları ve kullanım. Kurala dayalı denetim ve asistan bu ayarlardan bağımsız olarak her zaman çalışır." />
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? <ControlBody c={data} reload={reload} /> : null}
    </>
  );
}

function ControlBody({ c, reload }: { c: Control; reload: () => Promise<void> }) {
  const s = c.settings;
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'info'; title: string; text?: string } | null>(null);
  const kill = useSubmit(async (on: boolean) => {
    await api('/ai/kontrol/acil-kapat', { method: 'POST', json: { on } });
    setMsg({ tone: on ? 'info' : 'good', title: on ? 'Yapay zekâ yorumu durduruldu' : 'Acil kapatma kaldırıldı' });
    await reload();
  });
  const test = useSubmit(async () => {
    const r = await api<{ ok: boolean; message: string }>('/ai/kontrol/baglanti-testi', { method: 'POST' });
    setMsg({ tone: r.ok ? 'good' : 'info', title: r.ok ? 'Bağlantı testi başarılı' : 'Bağlantı doğrulanmadı', text: r.message });
    await reload();
  });
  const state = s.killSwitch ? { tone: 'critical' as const, label: 'Acil kapatma açık' } : !s.externalEnabled ? { tone: 'neutral' as const, label: 'Kapalı (yalnız kurala dayalı)' } : s.testMode ? { tone: 'info' as const, label: 'Test modu (yerel, ücretsiz)' } : { tone: 'warning' as const, label: 'Açık (gerçek sağlayıcı)' };
  return (
    <div className="stack">
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      <Card title="Durum" actions={<StatusBadge tone={state.tone}>{state.label}</StatusBadge>}>
        <dl className="dj-dl">
          <dt>Sağlayıcı</dt><dd>{c.providers.find((p) => p.id === s.provider)?.label ?? s.provider}{s.model ? ` · ${s.model}` : ''}</dd>
          <dt>Anahtar</dt><dd>{s.hasKey ? `Şifreli saklanıyor (${s.keyHint})` : 'Girilmedi'}</dd>
          <dt>Son bağlantı testi</dt><dd>{s.lastTest ? `${dateTime(s.lastTest.at)} · ${s.lastTest.ok ? 'başarılı' : 'doğrulanmadı'}${s.lastTest.message ? ` · ${s.lastTest.message}` : ''}` : 'Yapılmadı'}</dd>
          {s.killedAt ? <><dt>Durdurulma</dt><dd>{dateTime(s.killedAt)}</dd></> : null}
        </dl>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          {s.killSwitch
            ? <Button busy={kill.busy} onClick={() => void kill.run(false)}>Acil kapatmayı kaldır</Button>
            : <Button variant="danger" busy={kill.busy} onClick={() => void kill.run(true)}>Yapay zekâ yorumunu hemen durdur</Button>}
          <Button busy={test.busy} onClick={() => void test.run()} disabled={s.provider === 'NONE'}>Bağlantıyı test et</Button>
        </div>
        {kill.error ? <Alert tone="critical" title="Yapılamadı">{kill.error.message}</Alert> : null}
        {test.error ? <Alert tone="critical" title="Test yapılamadı">{test.error.message}</Alert> : null}
      </Card>

      <SettingsForm c={c} onSaved={async () => { setMsg({ tone: 'good', title: 'Ayarlar kaydedildi' }); await reload(); }} />

      <Card title="Kullanım" subtitle={`Maliyetler ${c.usage.currency} cinsinden; gerçek ücret yalnız gerçek sağlayıcıda oluşur, test modunda tutar benzetimdir`}>
        <div className="dj-table-wrap"><table className="dj-table">
          <thead><tr><th scope="col">Dönem</th><th scope="col" className="num">İstek</th><th scope="col" className="num">Kurala dayalı</th><th scope="col" className="num">Dışarı giden</th><th scope="col" className="num">Önbellekten</th><th scope="col" className="num">Engellenen</th><th scope="col" className="num">Kullanım birimi (giriş/çıkış)</th><th scope="col" className="num">Tahmini</th><th scope="col" className="num">Gerçekleşen</th><th scope="col" className="num">Önbellek tasarrufu</th></tr></thead>
          <tbody>
            {([['Bugün', c.usage.today], ['Bu ay', c.usage.month]] as const).map(([l, u]) => (
              <tr key={l}><td>{l}</td><td className="num">{u.requests}</td><td className="num">{u.ruleOnly}</td><td className="num">{u.external}</td><td className="num">{u.cached}</td><td className="num">{u.blocked}</td><td className="num">{u.inputTokens.toLocaleString('tr-TR')} / {u.outputTokens.toLocaleString('tr-TR')}</td><td className="num">{usd(u.estimatedCost)}</td><td className="num">{usd(u.actualCost)}</td><td className="num">{usd(u.savedCost)}</td></tr>
            ))}
          </tbody>
        </table></div>
        <div className="dj-ai-usage">
          <UsageList title="Denetçi ve özelliğe göre (bu ay)" rows={c.usage.byAgent} />
          <UsageList title="Kullanıcıya göre (bu ay)" rows={c.usage.byUser} />
          <UsageList title="İşletmeye göre (bu ay)" rows={c.usage.byBusiness} />
        </div>
      </Card>

      <Card title="Hata geçmişi" subtitle="Son 50 kayıt; engellenen çağrılar da burada görünür">
        {!c.errors.length ? <EmptyState title="Hata yok" reason="Yapay zekâ çağrısı veya denetçi çalışması sırasında hata kaydedilmedi." /> : (
          <div className="dj-table-wrap"><table className="dj-table">
            <thead><tr><th scope="col">Zaman</th><th scope="col">Tür</th><th scope="col">Açıklama</th></tr></thead>
            <tbody>{c.errors.map((e, i) => <tr key={i}><td>{dateTime(e.at)}</td><td>{ERR[e.code] ?? e.code}</td><td style={{ minWidth: 220 }}>{e.message}</td></tr>)}</tbody>
          </table></div>
        )}
      </Card>
      <ProcedureNote>
        <ul>
          <li>Başlangıçta yapay zekâ yorumu kapalıdır. Kapalıyken denetçiler, günlük özet ve asistan kurallara göre aynen çalışır.</li>
          <li>Test modu bilgisayar dışına çıkmaz ve ücretsizdir; bütçe ve kota ayarlarını denemek için girilen fiyatla benzetim yapar.</li>
          <li>Bu sürümde gerçek sağlayıcı bağlantısı yoktur; gerçek mod açılamaz. Anahtar girilirse şifreli saklanır ve ekranda yalnız son 4 karakteri görünür.</li>
          <li>Açık olsa bile dışarıya yalnız rakamlar ve dönem gider; kişi, firma, açıklama, hesap numarası gönderilmez. Yapay zekâ ödeme, kayıt, silme, maaş veya yetki işlemi yapamaz.</li>
        </ul>
      </ProcedureNote>
    </div>
  );
}

function UsageList({ title, rows }: { title: string; rows: (Usage & { key: string; label: string })[] }) {
  return (
    <div>
      <h3 className="dj-brief-title" style={{ fontSize: 'var(--dj-text-sm)' }}>{title}</h3>
      {!rows.length ? <p className="dj-small muted" style={{ margin: 0 }}>Kayıt yok.</p> : (
        <ul className="dj-doc-list dj-small">{rows.slice(0, 8).map((r) => <li key={r.key}><span>{r.label}</span><span className="muted">{r.requests} istek · {usd(r.actualCost === '0.0000' ? r.estimatedCost : r.actualCost)}</span></li>)}</ul>
      )}
    </div>
  );
}

function SettingsForm({ c, onSaved }: { c: Control; onSaved: () => Promise<void> }) {
  const s = c.settings;
  const [provider, setProvider] = useState(s.provider);
  const [model, setModel] = useState(s.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(s.externalEnabled);
  const [testMode, setTestMode] = useState(s.testMode);
  const [inP, setInP] = useState(s.inputPricePer1M ?? '');
  const [outP, setOutP] = useState(s.outputPricePer1M ?? '');
  const [daily, setDaily] = useState(s.dailyBudget ?? '');
  const [monthly, setMonthly] = useState(s.monthlyBudget ?? '');
  const [userLimit, setUserLimit] = useState(s.userDailyLimit === null ? '' : String(s.userDailyLimit));
  const [cache, setCache] = useState(String(s.cacheHours));
  const [perBiz, setPerBiz] = useState<Record<string, string>>(s.businessMonthlyBudget);
  const num = (v: string) => (v.trim() === '' ? null : v.trim().replace(',', '.'));
  const save = useSubmit(async () => {
    await api('/ai/kontrol', {
      method: 'PUT',
      json: {
        provider, model: model.trim() || null, externalEnabled: enabled, testMode,
        inputPricePer1M: num(inP), outputPricePer1M: num(outP), dailyBudget: num(daily), monthlyBudget: num(monthly),
        userDailyLimit: userLimit.trim() === '' ? null : Number(userLimit), cacheHours: Number(cache || 0),
        businessMonthlyBudget: Object.fromEntries(Object.entries(perBiz).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, v.trim().replace(',', '.')])),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      },
    });
    setApiKey('');
    await onSaved();
  });
  const clearKey = useSubmit(async () => { await api('/ai/kontrol', { method: 'PUT', json: { clearKey: true } }); await onSaved(); });
  const p = c.providers.find((x) => x.id === provider);
  return (
    <Card title="Ayarlar">
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
        <fieldset className="dj-fieldset">
          <legend>Sağlayıcı</legend>
          <div className="dj-form">
            <Field label="Sağlayıcı">{(id) => <select id={id} value={provider} onChange={(e) => setProvider(e.target.value)}>{c.providers.map((x) => <option key={x.id} value={x.id}>{x.label}{x.external && !x.clientAvailable ? ' (bu sürümde bağlantı yok)' : ''}</option>)}</select>}</Field>
            <Field label="Model" optional>{(id) => <input id={id} value={model} onChange={(e) => setModel(e.target.value)} maxLength={80} />}</Field>
            {p?.external ? (
              <Field label="Erişim anahtarı" optional hint={s.hasKey ? `Kayıtlı anahtar: ${s.keyHint}. Değiştirmek için yenisini yazın.` : 'Şifreli saklanır; bir daha görüntülenmez.'}>{(id) => <input id={id} type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" maxLength={400} />}</Field>
            ) : null}
          </div>
          <label className="dj-check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Yapay zekâ yorumunu aç</label>
          <label className="dj-check"><input type="checkbox" checked={testMode} onChange={(e) => setTestMode(e.target.checked)} /> Test modu (dışarı çıkmaz, ücretsiz)</label>
          {enabled && !testMode && p?.external && !p.clientAvailable ? <Alert tone="warning" title="Bu sağlayıcı bu sürümde gerçek modda açılamaz">Önce test modunda deneyin. Gerçek bağlantı ayrı bir sürümde ve sizin onayınızla eklenecek.</Alert> : null}
        </fieldset>
        <fieldset className="dj-fieldset">
          <legend>Fiyat, bütçe ve kota</legend>
          <div className="dj-form">
            <Field label="Giriş fiyatı ($, 1 milyon birim)" optional>{(id) => <input id={id} inputMode="decimal" value={inP} onChange={(e) => setInP(e.target.value)} />}</Field>
            <Field label="Çıkış fiyatı ($, 1 milyon birim)" optional>{(id) => <input id={id} inputMode="decimal" value={outP} onChange={(e) => setOutP(e.target.value)} />}</Field>
            <Field label="Günlük bütçe ($)" optional hint="Boşsa sınır yok.">{(id) => <input id={id} inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} />}</Field>
            <Field label="Aylık bütçe ($)" optional hint="Boşsa sınır yok.">{(id) => <input id={id} inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} />}</Field>
            <Field label="Kişi başı günlük istek" optional>{(id) => <input id={id} inputMode="numeric" value={userLimit} onChange={(e) => setUserLimit(e.target.value.replace(/\D/g, ''))} />}</Field>
            <Field label="Önbellek süresi (saat)" hint="Aynı soru bu sürede yeniden gönderilmez.">{(id) => <input id={id} inputMode="numeric" value={cache} onChange={(e) => setCache(e.target.value.replace(/\D/g, ''))} />}</Field>
          </div>
          {c.businesses.length ? (
            <details className="dj-advanced">
              <summary>İşletme bazında aylık kota ($){Object.values(perBiz).some((v) => v.trim()) ? ` · ${Object.values(perBiz).filter((v) => v.trim()).length} işletmede tanımlı` : ''}</summary>
              <div className="dj-form" style={{ marginTop: 8 }}>
                {c.businesses.map((b) => <Field key={b.id} label={b.name} optional>{(id) => <input id={id} inputMode="decimal" value={perBiz[b.id] ?? ''} onChange={(e) => setPerBiz((x) => ({ ...x, [b.id]: e.target.value }))} />}</Field>)}
              </div>
            </details>
          ) : null}
        </fieldset>
        {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
        {clearKey.error ? <Alert tone="critical" title="Anahtar silinemedi">{clearKey.error.message}</Alert> : null}
        <div className="dj-form-actions">
          <Button variant="primary" type="submit" busy={save.busy}>Ayarları kaydet</Button>
          {s.hasKey ? <Button type="button" busy={clearKey.busy} onClick={() => void clearKey.run()}>Kayıtlı anahtarı sil</Button> : null}
        </div>
      </form>
    </Card>
  );
}
