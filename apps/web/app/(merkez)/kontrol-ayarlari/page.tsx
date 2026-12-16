'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, ErrorState, Field, Loading, PageHeader, ProcedureNote } from '@/components/ui';
import { IntegrationSettingsCard } from '@/components/integrations';

interface Settings {
  unitPricePct: number;
  totalPct: number;
  estimatePct: number;
  minEffect: number;
  digestHour: number;
  reminderDays: number[];
  escalateDays: number;
  emailEnabled: boolean;
  pushEnabled: boolean;
  posTolerance: number;
  posUnknownMaxPct: number;
}
interface Data extends Settings {
  updatedAt: string | null;
  defaults: Settings;
  canEdit: boolean;
}
const DAY_OPTIONS = [14, 7, 3, 1, 0];
const dayLabel = (d: number) => (d === 0 ? 'Vade günü' : `${d} gün önce`);

export default function ControlSettingsPage() {
  const d = useApi<Data>('/kontrol-ayarlari');
  const [edit, setF] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  const f: Settings | null = edit ?? (d.data ? { unitPricePct: d.data.unitPricePct, totalPct: d.data.totalPct, estimatePct: d.data.estimatePct, minEffect: d.data.minEffect, digestHour: d.data.digestHour, reminderDays: d.data.reminderDays, escalateDays: d.data.escalateDays, emailEnabled: d.data.emailEnabled, pushEnabled: d.data.pushEnabled, posTolerance: d.data.posTolerance, posUnknownMaxPct: d.data.posUnknownMaxPct } : null);
  const save = useSubmit(async (s: Settings) => {
    await api('/kontrol-ayarlari', { method: 'PUT', json: s });
    setSaved(true);
    setF(null);
    await d.reload();
  });
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!d.data || !f) return <Loading />;
  const ro = !d.data.canEdit;
  const num = (k: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setSaved(false);
    setF({ ...f, [k]: e.target.value === '' ? ('' as unknown as number) : Number(e.target.value.replace(',', '.')) });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save.run(f);
  };
  const toggleDay = (day: number) => {
    setSaved(false);
    setF({ ...f, reminderDays: f.reminderDays.includes(day) ? f.reminderDays.filter((x) => x !== day) : [...f.reminderDays, day].sort((a, b) => b - a) });
  };
  const def = d.data.defaults;
  return (
    <>
      <PageHeader title="Kontrol ve bildirim ayarları" description="Fatura fiyat uyarılarının eşikleri ve vade hatırlatmalarının zamanı. Değişiklik bütün firmalar için geçerlidir." />
      <ProcedureNote>
        <ul>
          <li>Yeni gelen fatura, aynı tedarikçinin son üç faturasının ortanca (medyan) fiyatıyla karşılaştırılır. Gram/kilogram gibi birimler dönüştürülür, iskonto birim fiyata yansıtılır.</li>
          <li>Yalnız miktar arttığı için büyüyen fatura fiyat uyarısı vermez; ekranda “miktardan” diye ayrıca belirtilir.</li>
          <li>Fiyat farkının bu faturadaki etkisi “en küçük tutar”ın altındaysa uyarı üretilmez. Geçmiş fatura yoksa uyarı yerine “karşılaştırılacak fatura yok” yazılır.</li>
          <li>Ayarları yalnız merkez yöneticisi değiştirir. Her değişiklik eski ve yeni değerleriyle kayda geçer.</li>
        </ul>
      </ProcedureNote>
      {ro ? <Alert tone="info" title="Bu ayarları yalnız merkez yöneticisi değiştirebilir">Değerleri görebilirsiniz.</Alert> : null}
      {saved ? <Alert tone="good" title="Ayarlar kaydedildi">Yeni eşikler uyarı listelerine hemen yansır.</Alert> : null}
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <form onSubmit={submit} className="stack">
        <Card title="Fatura fiyat uyarıları" subtitle="Gelen e-Fatura aynı tedarikçinin son üç faturasının medyanıyla karşılaştırılır.">
          <div className="dj-form">
            <Field label="Kalem birim fiyatı değişimi" hint={`Varsayılan %${def.unitPricePct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={500} step="0.5" value={f.unitPricePct} onChange={num('unitPricePct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
            <Field label="Fatura toplamı değişimi" hint={`Varsayılan %${def.totalPct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={500} step="0.5" value={f.totalPct} onChange={num('totalPct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
            <Field label="Masraf kartında tahminden sapma" hint={`Varsayılan %${def.estimatePct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={500} step="0.5" value={f.estimatePct} onChange={num('estimatePct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
            <Field label="Uyarı için en küçük fiyat farkı etkisi" hint={`Varsayılan ${def.minEffect} ₺`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={0} step="1" value={f.minEffect} onChange={num('minEffect')} disabled={ro} required /><span aria-hidden>₺</span></div>}
            </Field>
          </div>
        </Card>
        <Card title="POS geçişi kontrolü" subtitle="Banka ekstresindeki POS girişleri bekleyen kart satışlarıyla eşleştirilir. Komisyon oranı her POS hesabında Banka ve kasa ekranından girilir.">
          <div className="dj-form">
            <Field label="Kabul edilen komisyon farkı" hint={`Beklenen net ile banka girişi arasındaki bu kadarlık fark uyarı üretmez. Varsayılan ${def.posTolerance} ₺`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={0} step="0.01" value={f.posTolerance} onChange={num('posTolerance')} disabled={ro} required /><span aria-hidden>₺</span></div>}
            </Field>
            <Field label="Oran bilinmezken en yüksek komisyon" hint={`Oranı girilmemiş POS için bundan yüksek kesinti POS geçişi olarak önerilmez. Varsayılan %${def.posUnknownMaxPct}`}>
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={0.1} max={20} step="0.1" value={f.posUnknownMaxPct} onChange={num('posUnknownMaxPct')} disabled={ro} required /><span aria-hidden>%</span></div>}
            </Field>
          </div>
        </Card>
        <Card title="Vade hatırlatmaları ve yönetici özeti" subtitle="Ödenecek borç ve masraf kartları için hatırlatma zamanı.">
            <Field label="Ödeme hatırlatması" hint="Kısmi ödenmiş borçta hatırlatma kalan tutar üzerinden yapılır; borç kapanınca hatırlatma biter.">
              {(id) => (
                <fieldset id={id} className="dj-checks" aria-label="Ödeme hatırlatması günleri" disabled={ro}>
                  {DAY_OPTIONS.map((day) => (
                    <label key={day}><input type="checkbox" checked={f.reminderDays.includes(day)} onChange={() => toggleDay(day)} /> {dayLabel(day)}</label>
                  ))}
                </fieldset>
              )}
            </Field>
          <div className="dj-form">
            <Field label="Gecikmede yöneticiye bildir" hint="Vadeden bu kadar gün sonra ödenmemişse">
              {(id) => <div className="dj-input-unit"><input id={id} type="number" min={1} max={30} value={f.escalateDays} onChange={num('escalateDays')} disabled={ro} required /><span aria-hidden>gün</span></div>}
            </Field>
            <Field label="Yönetici özeti saati" hint="Türkiye saati">
              {(id) => (
                <select id={id} value={f.digestHour} onChange={(e) => { setSaved(false); setF({ ...f, digestHour: Number(e.target.value) }); }} disabled={ro}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}.00</option>)}
                </select>
              )}
            </Field>
          </div>
            <Field label="Bildirim kanalları" hint="E-posta ve telefon bildirimi için aşağıdaki Bağlantılar bölümünde gönderim hizmeti tanımlanmalı. Tanımlı değilse bildirim yalnız uygulama içinde görünür.">
              {(id) => (
                <fieldset id={id} className="dj-checks" aria-label="Bildirim kanalları" disabled={ro}>
                  <label><input type="checkbox" checked disabled /> Uygulama içi (her zaman açık)</label>
                  <label><input type="checkbox" checked={f.pushEnabled} onChange={(e) => { setSaved(false); setF({ ...f, pushEnabled: e.target.checked }); }} /> Telefon bildirimi (kullanıcı izin verirse)</label>
                  <label><input type="checkbox" checked={f.emailEnabled} onChange={(e) => { setSaved(false); setF({ ...f, emailEnabled: e.target.checked }); }} /> E-posta</label>
                </fieldset>
              )}
            </Field>
        </Card>
        {ro ? null : <div className="dj-form-actions" style={{ marginTop: 16 }}><Button variant="primary" type="submit" busy={save.busy}>Ayarları kaydet</Button></div>}
      </form>
      <div className="stack" style={{ marginTop: 'var(--dj-space-4)' }}>
        <Card title="Bildirim merkezi" subtitle="Kendi bildirim tercihleriniz, bildirim geçmişiniz, bu cihazda telefon bildirimi, deneme ve teslim kayıtları.">
          <Link className="dj-btn" href="/bildirimler">Bildirim merkezini aç</Link>
        </Card>
        {d.data.canEdit ? <IntegrationSettingsCard /> : null}
      </div>
    </>
  );
}

