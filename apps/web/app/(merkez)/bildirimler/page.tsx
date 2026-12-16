'use client';
import { useApi } from '@/lib/hooks';
import { PageHeader, ProcedureNote } from '@/components/ui';
import { DeliveryLog, DeviceNotifications, NotificationHistory, NotificationPreferences } from '@/components/notification-center';
import { useMeta } from '@/components/shell/meta';

/** Bildirim merkezi: tercihler, geçmiş, bu cihaz ve deneme; yönetici için teslim kayıtları ve yeniden deneme */
export default function NotificationCenterPage() {
  const meta = useMeta();
  const ch = useApi<{ transport: string; email: boolean; push: boolean }>('/bildirimler/kanallar');
  return (
    <>
      <PageHeader title="Bildirim merkezi" description="Bildirim tercihleriniz ve geçmişiniz. E-posta ve telefon hizmeti tanımlanınca aynı ekrandan deneme yapılır." />
      <ProcedureNote>
        <ul>
          <li>Deneme bildirimi yalnız size gönderilir; başka kullanıcılara deneme gönderilmez.</li>
          <li>E-posta ve telefon bildirimi, yönetici <a href="/kontrol-ayarlari">Kontrol ve bildirim ayarları</a> sayfasında gönderim hizmetini tanımladıktan sonra çalışır.{ch.data ? (ch.data.transport === 'capture' ? ' Şu an geliştirme modu: dışarı hiçbir şey gönderilmez.' : ` Durum: e-posta ${ch.data.email ? 'tanımlı' : 'tanımlı değil'}, telefon ${ch.data.push ? 'tanımlı' : 'tanımlı değil'}.`) : null}</li>
          <li>Başarısız teslimler kendiliğinden en çok 5 kez denenir; sonra yönetici buradan yeniden deneyebilir.</li>
        </ul>
      </ProcedureNote>
      <div className="stack">
        <NotificationPreferences />
        <DeviceNotifications />
        <NotificationHistory />
        {meta.role === 'CENTER_ADMIN' ? <DeliveryLog /> : null}
      </div>
    </>
  );
}
