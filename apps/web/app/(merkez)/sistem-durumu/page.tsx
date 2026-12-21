'use client';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Loading, PageHeader, ProcedureNote, Segmented, StatusBadge, type Tone } from '@/components/ui';

interface Backup { status: 'ok' | 'fail'; startedAt: string; finishedAt: string; file: string; size: number; offsite: 'verified' | 'failed' | 'skipped'; offsiteAttempts: number; step: string; error: string }
interface Restore { status: 'ok' | 'fail'; finishedAt: string; source: 'offsite' | 'local'; file: string; durationSec: number; journals: string; unbalanced: string; overlaps: string; error: string }
interface Sample { at: string; cpus: number; cpuPct: number; load: [number, number, number]; memTotalMb: number; memAvailMb: number; swapTotalMb: number; swapUsedMb: number; disks: { path: string; sizeMb: number; usedMb: number; availMb: number }[]; services: { name: string; state: string; memMb: number | null; restarts: number | null }[] }
interface Recovery {
  hourlyEnabled: boolean; lastVerifiedAt: string | null; lastVerifiedFinishedAt: string | null; lastVerifiedSchedule: 'daily' | 'hourly' | null; ageMinutes: number | null;
  targetMinutes: number; criticalMinutes: number; state: 'ok' | 'target' | 'critical'; limitHours: number; late: boolean;
  hourly24h: { runs: number; verified: number; failed: number } | null;
  lastHourly: { status: 'ok' | 'fail'; finishedAt: string; dataAt: string; offsite: Backup['offsite']; size: number; durationSec: number | null; step: string; error: string } | null;
}
interface View { configured: boolean; hours: number; backup: Backup | null; history: Backup[]; restore: Restore | null; resources: Sample[]; latest: Sample | null; alerts: { key: string; severity: 'warning' | 'critical'; title: string; body: string }[]; recovery?: Recovery }

const SERVICE_LABEL: Record<string, string> = { 'dijitai-finans-api': 'Uygulama sunucusu', 'dijitai-finans-web': 'Web arayüzü', 'postgresql@16-main': 'Veritabanı', nginx: 'Web geçidi (Nginx)' };
const OFFSITE: Record<Backup['offsite'], { tone: Tone; label: string }> = { verified: { tone: 'good', label: 'Doğrulandı' }, failed: { tone: 'critical', label: 'Doğrulanamadı' }, skipped: { tone: 'warning', label: 'Yapılmadı' } };
const gb = (mb: number) => `${(mb / 1024).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} GB`;
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} MB` : b > 0 && b < 1024 ? '1 KB altı' : `${Math.round(b / 1024).toLocaleString('tr-TR')} KB`);
const ago = (iso: string) => {
  const h = (Date.now() - Date.parse(iso)) / 3600_000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} dk önce` : h < 48 ? `${Math.round(h)} saat önce` : `${Math.round(h / 24)} gün önce`;
};

/** Ayarlar › Sistem: yedek, sunucu dışı kopya, geri yükleme doğrulaması ve sunucu kaynak geçmişi (salt okunur) */
export default function SystemStatusPage() {
  const [hours, setHours] = useState<'24' | '168'>('24');
  const { data, error, loading, reload } = useApi<View>(`/sistem-durumu?saat=${hours}`);
  return (
    <>
      <PageHeader title="Sistem durumu" description="Gece yedeği, sunucu dışı kopyası, yedeğin gerçekten açılabildiği ve sunucunun işlemci, bellek ve disk kullanımı. Bu ekran sunucuda hiçbir şeyi değiştirmez." />
      <ProcedureNote>
        <ul>
          <li>Yedek her gece alınır, şifrelenir ve sunucu dışına kopyalanır. Kopya, karşı taraftan geri okunarak bayt bayt karşılaştırılır; başarısız olursa artan aralıklarla yeniden denenir.</li>
          <li>Geri yükleme doğrulaması her gece sunucu dışındaki son yedeği indirir, ayrı bir deneme veritabanına açar ve kayıtların dengeli olduğunu kontrol eder.</li>
          <li>Sorun olduğunda merkez yöneticilerine bildirim gider; sorun giderilince bildirim kendiliğinden kapanır.</li>
          <li>Sunucudaki başka uygulamaların ayrıntısı toplanmaz; yalnız bu uygulamanın hizmetleri ve sunucunun toplam kaynakları izlenir.</li>
        </ul>
      </ProcedureNote>
      <LicenseCard />
      <StorageCard />
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        !data.configured ? (
          <EmptyState title="Sistem izleme bu ortamda kapalı" reason="Durum dosyalarının klasörü (OPS_STATUS_DIR) tanımlanmamış. Canlı sunucuda kurulum betiği bu klasörü oluşturur; geliştirme ortamında boş görünmesi normaldir." />
        ) : (
          <div className="stack">
            {data.alerts.length ? data.alerts.map((a) => <Alert key={a.key} tone={a.severity} title={a.title}>{a.body}</Alert>) : <Alert tone="good" title="Açık sistem uyarısı yok">Yedek, geri yükleme doğrulaması, disk, bellek ve hizmetler sınırlar içinde.</Alert>}
            {data.recovery ? <RecoveryCard r={data.recovery} /> : null}
            <BackupCard backup={data.backup} history={data.history} restore={data.restore} />
            <Card title="Sunucu kaynakları" subtitle={data.latest ? `Son ölçüm ${dateTime(data.latest.at)} · ${data.latest.cpus} işlemci çekirdeği` : 'Henüz ölçüm yok'} actions={<Segmented label="Dönem" value={hours} onChange={setHours} options={[{ value: '24', label: 'Son 24 saat' }, { value: '168', label: 'Son 7 gün' }]} />}>
              {data.latest ? <Resources latest={data.latest} samples={data.resources} /> : <EmptyState title="Ölçüm yok" reason="Kaynak ölçümü 5 dakikada bir yapılır. Kurulumdan sonra ilk ölçüm birkaç dakika içinde görünür." />}
            </Card>
          </div>
        )
      ) : null}
    </>
  );
}

interface License {
  planName: string | null; validUntil: string | null; expired: boolean;
  items: { kind: string; label: string; used: number; limit: number | null; full: boolean; near?: boolean }[];
  counters?: { key: string; label: string; value: number; unit?: 'bytes'; note: string }[];
  documentSpace?: { usedBytes: number; limitBytes: number | null; extraBytes: number | null; inExtra: boolean; extraFull: boolean; openGaps: number };
}

/** Paket 10: lisans ve kullanım. Sınırlar yalnız yeni kayıt açmayı durdurur; var olan kayıtlar etkilenmez. */
function LicenseCard() {
  const { data, error, loading, reload } = useApi<License>('/kurulum/lisans');
  const full = data?.items.filter((i) => i.full) ?? [];
  const near = data?.items.filter((i) => i.near) ?? [];
  return (
    <Card title="Lisans ve kullanım" subtitle={data ? `${data.planName ? `Plan: ${data.planName}` : 'Plan tanımlanmamış (sınırsız)'}${data.validUntil ? ` · Geçerlilik ${new Date(`${data.validUntil}T00:00:00`).toLocaleDateString('tr-TR')}` : ''}` : undefined}>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {data.expired ? <Alert tone="warning" title="Lisans süresi doldu">Kayıtlarınıza erişim ve çalışma devam eder. Yenilemek için Dijitai ile görüşün.</Alert> : null}
          {full.length ? <Alert tone="warning" title="Bazı sınırlara ulaşıldı">{full.map((i) => i.label).join(', ')} için yeni kayıt açılamaz.{full.some((i) => i.kind === 'documentMb') && !data.documentSpace?.extraFull ? ' Kritik belgeler (Z raporu, POS gün sonu, gider belgesi, ödeme dekontu) ek alana kaydedilmeye devam eder.' : ''} Var olan kayıtlar etkilenmez. Sınırı genişletmek için Dijitai ile görüşün.</Alert> : null}
          {near.length ? <Alert tone="info" title="Sınıra yaklaşıldı">{near.map((i) => i.label).join(', ')} kullanımı sınırın yüzde 80 düzeyini geçti. Sınıra ulaşıldığında yalnız yeni kayıt açılamaz.</Alert> : null}
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Kalem</th><th className="num">Kullanılan</th><th className="num">Sınır</th></tr></thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.kind}>
                    <td>{i.label}</td>
                    <td className="num">{i.used.toLocaleString('tr-TR')}</td>
                    <td className="num">{i.limit == null ? 'Sınırsız' : i.limit.toLocaleString('tr-TR')}{i.full ? <><br /><StatusBadge tone="warning">Sınırda</StatusBadge></> : i.near ? <><br /><StatusBadge tone="info">Sınıra yakın</StatusBadge></> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.documentSpace?.extraFull ? (
            <Alert tone="critical" title="Kritik belgeler için ek alan da doldu">Yeni Z raporu, POS gün sonu, gider belgesi ve dekontlar saklanamıyor; kayıtlar korunuyor ve belge eksik olarak işaretleniyor ({data.documentSpace.openGaps.toLocaleString('tr-TR')} açık). <a href="/belgeler">Eksik belgeler</a> listesinden izleyin.</Alert>
          ) : data.documentSpace?.inExtra ? (
            <Alert tone="warning" title="Belge alanı doldu, kritik belgeler ek alanı kullanıyor">Normal belgeler eklenemez. Z raporu, POS gün sonu, gider belgesi ve ödeme dekontları toplam alanın yüzde 10’u kadar ek alana kaydediliyor ({size(data.documentSpace.usedBytes - (data.documentSpace.limitBytes ?? 0))} / {size(data.documentSpace.extraBytes ?? 0)}).</Alert>
          ) : data.documentSpace?.openGaps ? (
            <Alert tone="info" title={`${data.documentSpace.openGaps.toLocaleString('tr-TR')} belge alanı nedeniyle eksik`}>Belge alanı açıldı. Bu belgeleri aynı kayıtlara yükleyin; <a href="/belgeler">Eksik belgeler</a>.</Alert>
          ) : null}
          {data.counters?.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table" aria-label="Lisans sayaçları">
                <caption className="dj-small muted" style={{ textAlign: 'left', captionSide: 'top', paddingBottom: 4 }}>Ayrı sayaçlar (yalnız bilgi; kısıtlama uygulanmaz)</caption>
                <thead><tr><th>Sayaç</th><th className="num">Değer</th><th>Açıklama</th></tr></thead>
                <tbody>
                  {data.counters.map((c) => (
                    <tr key={c.key}>
                      <td>{c.label}</td>
                      <td className="num">{c.unit === 'bytes' ? size(c.value) : c.value.toLocaleString('tr-TR')}</td>
                      <td className="dj-small muted">{c.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <p className="dj-small muted" style={{ margin: 0 }}>Sınırlar yalnız yeni işletme, şube, kullanıcı, personel veya belge eklemeyi durdurur. Hiçbir kayıt silinmez veya kapatılmaz. Belge alanı dolduğunda kritik belgeler (Z raporu, POS gün sonu, gider belgesi, ödeme dekontu) yüzde 10 ek alana kaydedilir; o da dolarsa kayıt korunur ve belge eksik olarak işaretlenir.</p>
        </div>
      ) : null}
    </Card>
  );
}

interface Storage {
  categories: { key: string; label: string; files: number; bytes: number; removedFiles: number; removedBytes: number }[];
  leaveAttachments: { files: number; bytes: number };
  passLogos: { files: number; bytes: number };
  totals: { physicalBytes: number; uniqueBytes: number; duplicateBytes: number };
  integrity: { missingContent: number; orphanContent: number; sizeMismatch: number };
  failedUploads30d: { code: string; count: number }[];
  notStored: { key: string; label: string; note: string }[];
}
const FAIL_LABEL: Record<string, string> = { QUOTA_EXCEEDED: 'Belge alanı sınırı', FILE_TYPE: 'Desteklenmeyen dosya türü', FILE_TOO_LARGE: 'Dosya çok büyük', DUPLICATE_DOCUMENT: 'Aynı belge zaten var', HTTP_413: 'Dosya çok büyük', FILE_REQUIRED: 'Dosya seçilmedi' };

/** Paket 10.1: müşterinin dosya alanı. Yalnız sayı ve boyut gösterilir; dosya adı veya içerik gösterilmez. */
function StorageCard() {
  const { data, error, loading, reload } = useApi<Storage>('/kurulum/depolama');
  const integ = data ? data.integrity.missingContent + data.integrity.orphanContent + data.integrity.sizeMismatch : 0;
  const failed = data?.failedUploads30d.reduce((s, f) => s + f.count, 0) ?? 0;
  const quotaFails = data?.failedUploads30d.find((f) => f.code === 'QUOTA_EXCEEDED')?.count ?? 0;
  return (
    <Card title="Dosya alanı" subtitle={data ? `Lisansta sayılan ${size(data.totals.uniqueBytes)} · diskte ${size(data.totals.physicalBytes)}` : undefined}>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {quotaFails ? <Alert tone="warning" title="Belge alanı sınırı nedeniyle yüklenemeyen belgeler var">Son 30 günde {quotaFails} belge yüklenemedi. Kullanıcıya hata gösterildi; mevcut belgeler ve finans kayıtları etkilenmedi. Sınırı genişletmek için Dijitai ile görüşün.</Alert> : null}
          {integ ? <Alert tone="critical" title="Dosya bütünlüğü sorunu">{data.integrity.missingContent ? `${data.integrity.missingContent} belgenin içeriği yok. ` : ''}{data.integrity.orphanContent ? `${data.integrity.orphanContent} içerik bir belgeye bağlı değil. ` : ''}{data.integrity.sizeMismatch ? `${data.integrity.sizeMismatch} dosyanın boyutu kayıtla uyuşmuyor. ` : ''}Dijitai destek ekibine bildirin; kayıtları silmeyin.</Alert> : null}
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Dosya türü</th><th className="num">Adet</th><th className="num">Boyut</th></tr></thead>
              <tbody>
                {data.categories.map((c) => (
                  <tr key={c.key}>
                    <td>{c.label}{c.removedFiles ? <><br /><span className="dj-small muted">{c.removedFiles} kaldırılmış belge, içerik korunuyor</span></> : null}</td>
                    <td className="num">{c.files.toLocaleString('tr-TR')}</td>
                    <td className="num">{size(c.bytes)}</td>
                  </tr>
                ))}
                <tr><td>İzin ve rapor ekleri</td><td className="num">{data.leaveAttachments.files.toLocaleString('tr-TR')}</td><td className="num">{size(data.leaveAttachments.bytes)}</td></tr>
                <tr><td>Dijitai Pass kart logoları</td><td className="num">{data.passLogos.files.toLocaleString('tr-TR')}</td><td className="num">{size(data.passLogos.bytes)}</td></tr>
              </tbody>
            </table>
          </div>
          <p className="dj-small muted" style={{ margin: 0 }}>Aynı dosya birden çok kayda eklendiyse lisansta bir kez sayılır{data.totals.duplicateBytes ? ` (${size(data.totals.duplicateBytes)} tekrar)` : ''}. Dosyalar veritabanında saklanır ve gece yedeğine dahildir.</p>
          <details>
            <summary>Başarısız yüklemeler (son 30 gün): {failed.toLocaleString('tr-TR')}</summary>
            {failed ? <ul className="dj-small" style={{ marginTop: 8 }}>{data.failedUploads30d.map((f) => <li key={f.code}>{FAIL_LABEL[f.code] ?? f.code}: {f.count}</li>)}</ul> : <p className="dj-small muted">Kayıt yok.</p>}
          </details>
          <details>
            <summary>Dosyası saklanmayan akışlar</summary>
            <ul className="dj-small" style={{ marginTop: 8 }}>{data.notStored.map((n) => <li key={n.key}><strong>{n.label}:</strong> {n.note}</li>)}</ul>
          </details>
        </div>
      ) : null}
    </Card>
  );
}

const mins = (m: number) => (m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${m % 60} dk`);

/** Paket 10.2: kurtarma noktası. Yalnız başarılı ve sunucu dışında doğrulanmış yedekler sayılır. */
function RecoveryCard({ r }: { r: Recovery }) {
  return (
    <Card title="Kurtarma noktası" subtitle={r.hourlyEnabled ? 'Saatlik ve günlük yedekler · yalnız sunucu dışında doğrulanmış yedekler sayılır' : 'Günlük yedek · saatlik yedek etkin değil'}>
      <dl className="dj-int-stats">
        <div><dt>Son doğrulanmış yedekteki veri anı</dt><dd>{r.lastVerifiedAt ? <>{dateTime(r.lastVerifiedAt)}<br /><span className="dj-small">{r.lastVerifiedSchedule === 'hourly' ? 'Saatlik yedek' : 'Günlük yedek'}{r.lastVerifiedFinishedAt ? ` · doğrulama ${dateTime(r.lastVerifiedFinishedAt)}` : ''}</span></> : <StatusBadge tone="critical">Yok</StatusBadge>}</dd></div>
        <div><dt>Olası veri kaybı penceresi</dt><dd>{r.ageMinutes == null ? <StatusBadge tone="critical">Ölçülemiyor</StatusBadge> : <><StatusBadge tone={r.state === 'critical' ? 'critical' : r.state === 'target' ? 'warning' : 'good'}>{r.state === 'critical' ? 'Kritik' : r.state === 'target' ? 'Hedef aşıldı' : 'Hedef içinde'}</StatusBadge><br /><span className="dj-small">{mins(r.ageMinutes)} · hedef {r.targetMinutes} dk, kritik {r.criticalMinutes} dk</span></>}</dd></div>
        {r.hourly24h ? <div><dt>Son 24 saat (saatlik)</dt><dd className="num">{r.hourly24h.verified.toLocaleString('tr-TR')} / {r.hourly24h.runs.toLocaleString('tr-TR')} doğrulandı{r.hourly24h.failed ? <><br /><StatusBadge tone="critical">{r.hourly24h.failed} başarısız</StatusBadge></> : null}</dd></div> : null}
        {r.lastHourly ? <div><dt>Son saatlik yedek</dt><dd><StatusBadge tone={r.lastHourly.status === 'ok' && r.lastHourly.offsite === 'verified' ? 'good' : 'critical'}>{r.lastHourly.status === 'ok' ? OFFSITE[r.lastHourly.offsite].label : 'Başarısız'}</StatusBadge><br /><span className="dj-small">veri {dateTime(r.lastHourly.dataAt)}{r.lastHourly.durationSec != null ? ` · ${r.lastHourly.durationSec} sn` : ''} · {size(r.lastHourly.size)}</span></dd></div> : null}
        {r.lastHourly?.status === 'fail' ? <div className="dj-int-wide"><dt>Saatlik yedek hatası</dt><dd>Adım: {r.lastHourly.step}. {r.lastHourly.error}</dd></div> : null}
      </dl>
    </Card>
  );
}

function BackupCard({ backup, history, restore }: { backup: Backup | null; history: Backup[]; restore: Restore | null }) {
  return (
    <Card title="Yedekleme" subtitle="Son gece yedeği ve geri yükleme doğrulaması">
      <dl className="dj-int-stats">
        <div><dt>Son yedek</dt><dd>{backup ? <><StatusBadge tone={backup.status === 'ok' ? 'good' : 'critical'}>{backup.status === 'ok' ? 'Başarılı' : 'Başarısız'}</StatusBadge><br /><span className="dj-small">{dateTime(backup.finishedAt)} ({ago(backup.finishedAt)})</span></> : '—'}</dd></div>
        <div><dt>Sunucu dışı kopya</dt><dd>{backup ? <><StatusBadge tone={OFFSITE[backup.offsite].tone}>{OFFSITE[backup.offsite].label}</StatusBadge><br /><span className="dj-small">{backup.offsiteAttempts > 1 ? `${backup.offsiteAttempts}. denemede` : backup.offsiteAttempts === 1 ? 'İlk denemede' : ''}</span></> : '—'}</dd></div>
        <div><dt>Yedek boyutu</dt><dd className="num">{backup ? size(backup.size) : '—'}</dd></div>
        <div><dt>Geri yükleme doğrulaması</dt><dd>{restore ? <><StatusBadge tone={restore.status === 'ok' ? 'good' : 'critical'}>{restore.status === 'ok' ? 'Açıldı, kayıtlar dengeli' : 'Başarısız'}</StatusBadge><br /><span className="dj-small">{dateTime(restore.finishedAt)} · {restore.source === 'offsite' ? 'sunucu dışı kopyadan' : 'sunucudaki kopyadan'}</span></> : <StatusBadge tone="warning">Henüz yapılmadı</StatusBadge>}</dd></div>
        {backup?.status === 'fail' ? <div className="dj-int-wide"><dt>Hata</dt><dd>Adım: {backup.step}. {backup.error}</dd></div> : null}
        {restore?.status === 'fail' ? <div className="dj-int-wide"><dt>Doğrulama hatası</dt><dd>{restore.error}</dd></div> : null}
      </dl>
      {history.length ? (
        <details style={{ marginTop: 12 }}>
          <summary>Son {history.length} yedek</summary>
          <div className="dj-table-wrap" style={{ marginTop: 8 }}>
            <table className="dj-table">
              <thead><tr><th>Bitiş</th><th>Sonuç</th><th>Sunucu dışı</th><th>Deneme</th><th style={{ textAlign: 'right' }}>Boyut</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={`${h.file}-${h.finishedAt}`}>
                    <td>{dateTime(h.finishedAt)}</td>
                    <td><StatusBadge tone={h.status === 'ok' ? 'good' : 'critical'}>{h.status === 'ok' ? 'Başarılı' : `Başarısız (${h.step})`}</StatusBadge></td>
                    <td><StatusBadge tone={OFFSITE[h.offsite].tone}>{OFFSITE[h.offsite].label}</StatusBadge></td>
                    <td className="num">{h.offsiteAttempts || '—'}</td>
                    <td className="num" style={{ textAlign: 'right' }}>{size(h.size)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </Card>
  );
}

function Resources({ latest, samples }: { latest: Sample; samples: Sample[] }) {
  const memUsedPct = latest.memTotalMb ? Math.round((100 * (latest.memTotalMb - latest.memAvailMb)) / latest.memTotalMb) : 0;
  return (
    <div className="stack">
      <dl className="dj-int-stats">
        <div><dt>İşlemci</dt><dd className="num">%{latest.cpuPct.toLocaleString('tr-TR', { maximumFractionDigits: 1 })}</dd></div>
        <div><dt>Kullanılabilir bellek</dt><dd className="num">{gb(latest.memAvailMb)} / {gb(latest.memTotalMb)}</dd></div>
        <div><dt>Takas (swap)</dt><dd className="num">{gb(latest.swapUsedMb)} / {gb(latest.swapTotalMb)}</dd></div>
        <div><dt>Yük (1/5/15 dk)</dt><dd className="num">{latest.load.map((l) => l.toLocaleString('tr-TR', { maximumFractionDigits: 2 })).join(' · ')}</dd></div>
      </dl>
      {samples.length > 1 ? (
        <PercentLines
          caption="İşlemci ve bellek kullanımı (yüzde)"
          samples={samples}
          series={[
            { key: 'cpu', label: 'İşlemci', color: 'var(--dj-series-1)', value: (s) => s.cpuPct },
            { key: 'mem', label: 'Bellek', color: 'var(--dj-series-2)', value: (s) => (s.memTotalMb ? (100 * (s.memTotalMb - s.memAvailMb)) / s.memTotalMb : null) },
          ]}
        />
      ) : <p className="dj-small muted">Grafik için en az iki ölçüm gerekir. Bellek şu an %{memUsedPct} dolu.</p>}
      <div className="dj-table-wrap">
        <table className="dj-table">
          <caption className="visually-hidden">Diskler</caption>
          <thead><tr><th>Disk</th><th style={{ textAlign: 'right' }}>Dolu</th><th style={{ textAlign: 'right' }}>Boş</th></tr></thead>
          <tbody>
            {latest.disks.map((d) => {
              const pct = d.sizeMb ? Math.round((100 * d.usedMb) / d.sizeMb) : 0;
              return <tr key={d.path}><td>{d.path}</td><td className="num" style={{ textAlign: 'right' }}>%{pct}</td><td className="num" style={{ textAlign: 'right' }}>{gb(d.availMb)}</td></tr>;
            })}
          </tbody>
        </table>
      </div>
      <div className="dj-table-wrap">
        <table className="dj-table">
          <caption className="visually-hidden">Hizmetler</caption>
          <thead><tr><th>Hizmet</th><th>Durum</th><th style={{ textAlign: 'right' }}>Bellek</th><th style={{ textAlign: 'right' }}>Yeniden başlama</th></tr></thead>
          <tbody>
            {latest.services.map((s) => (
              <tr key={s.name}>
                <td>{SERVICE_LABEL[s.name] ?? s.name}</td>
                <td><StatusBadge tone={s.state === 'active' ? 'good' : 'critical'}>{s.state === 'active' ? 'Çalışıyor' : s.state}</StatusBadge></td>
                <td className="num" style={{ textAlign: 'right' }}>{s.memMb === null ? '—' : `${s.memMb.toLocaleString('tr-TR')} MB`}</td>
                <td className="num" style={{ textAlign: 'right' }}>{s.restarts ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Basit yüzde çizgisi (0–100): tek eksen, ince çizgi, gösterge ve tablo görünümü */
function PercentLines({ samples, series, caption }: { samples: Sample[]; series: { key: string; label: string; color: string; value: (s: Sample) => number | null }[]; caption: string }) {
  const W = 760, H = 200, pad = { l: 40, r: 8, t: 10, b: 24 };
  const x = (i: number) => pad.l + (i / Math.max(1, samples.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + ((100 - Math.min(100, Math.max(0, v))) / 100) * (H - pad.t - pad.b);
  const fmt = (iso: string) => new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const labels = [0, Math.floor((samples.length - 1) / 2), samples.length - 1];
  return (
    <figure className="dj-chart" style={{ margin: 0 }}>
      <div className="dj-legend">{series.map((s) => <span key={s.key} style={{ ['--swatch' as string]: s.color }}>{s.label}</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={caption}>
        {[0, 25, 50, 75, 100].map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--dj-axis)' : 'var(--dj-grid)'} strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--dj-text-muted)">%{t}</text>
          </g>
        ))}
        {series.map((s) => {
          const d = samples.map((p, i) => { const v = s.value(p); return v === null ? '' : `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; }).join(' ');
          return <path key={s.key} d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />;
        })}
        {labels.map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === samples.length - 1 ? 'end' : 'middle'} fontSize={11} fill="var(--dj-text-secondary)">{fmt(samples[i].at)}</text>)}
      </svg>
      <figcaption className="visually-hidden">{caption}</figcaption>
      <details>
        <summary className="dj-small">Tablo olarak göster</summary>
        <div className="dj-table-wrap" style={{ maxHeight: 280, marginTop: 8 }}>
          <table className="dj-table">
            <thead><tr><th>Zaman</th>{series.map((s) => <th key={s.key} style={{ textAlign: 'right' }}>{s.label}</th>)}</tr></thead>
            <tbody>{samples.map((p) => <tr key={p.at}><td>{fmt(p.at)}</td>{series.map((s) => { const v = s.value(p); return <td key={s.key} className="num" style={{ textAlign: 'right' }}>{v === null ? '—' : `%${v.toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`}</td>; })}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
