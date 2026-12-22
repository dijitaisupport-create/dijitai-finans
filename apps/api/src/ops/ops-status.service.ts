import { Inject, Injectable } from '@nestjs/common';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { AppConfig, CONFIG } from '../config';

/** Sunucudaki betiklerin yazdığı durum dosyaları (deploy/scripts/backup.sh, restore-test.sh, resource-sample.sh) */
export interface BackupStatus {
  kind: 'backup';
  /** Paket 10.2: daily | hourly (eski dosyalarda yok → günlük) */
  schedule?: 'daily' | 'hourly';
  /** Paket 10.2: verinin gerçek anı (döküm anlık görüntüsü). Eski dosyalarda yok → startedAt. */
  dataAt?: string;
  durationSec?: number;
  status: 'ok' | 'fail';
  startedAt: string;
  finishedAt: string;
  file: string;
  size: number;
  sha256: string;
  offsite: 'verified' | 'failed' | 'skipped';
  offsiteAttempts: number;
  step: string;
  error: string;
}
export interface RestoreStatus {
  kind: 'restore-test';
  status: 'ok' | 'fail';
  startedAt: string;
  finishedAt: string;
  source: 'offsite' | 'local';
  file: string;
  durationSec: number;
  journals: string;
  prodJournals: string;
  unbalanced: string;
  overlaps: string;
  /** 2026-12-22 sonrası: canlıyla karşılaştırma (eski dosyalarda yok) */
  migrations?: string;
  prodMigrations?: string;
  migrationsBehind?: string;
  tables?: string;
  prodTables?: string;
  rows?: string;
  prodRows?: string;
  tablesDiffering?: string;
  error: string;
}
export interface ResourceSample {
  at: string;
  cpus: number;
  cpuPct: number;
  load: [number, number, number];
  memTotalMb: number;
  memAvailMb: number;
  swapTotalMb: number;
  swapUsedMb: number;
  disks: { path: string; sizeMb: number; usedMb: number; availMb: number }[];
  services: { name: string; state: string; memMb: number | null; cpuNs: number | null; restarts: number | null }[];
}
export interface OpsAlert {
  key: string;
  severity: 'warning' | 'critical';
  title: string;
  body: string;
}

const HOUR = 3600_000;

/**
 * Sistem durumu (Paket 06): yedek, geri yükleme doğrulaması ve sunucu kaynak geçmişi. Yalnız durum dosyalarını OKUR;
 * sunucuda hiçbir şeyi değiştirmez, komut çalıştırmaz. Dosyalarda sır yoktur. Eksik dosya "bilinmiyor" sayılır,
 * iyi sonuç varsayılmaz.
 */
@Injectable()
export class OpsStatusService {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  get configured() {
    return !!this.config.OPS_STATUS_DIR;
  }

  private async readJson<T>(name: string): Promise<T | null> {
    if (!this.config.OPS_STATUS_DIR) return null;
    try {
      return JSON.parse(await fs.readFile(join(this.config.OPS_STATUS_DIR, name), 'utf8')) as T;
    } catch {
      return null;
    }
  }

  private async readLines<T>(name: string, max: number): Promise<T[]> {
    if (!this.config.OPS_STATUS_DIR) return [];
    try {
      const text = await fs.readFile(join(this.config.OPS_STATUS_DIR, name), 'utf8');
      const out: T[] = [];
      for (const l of text.split('\n')) {
        if (!l.trim()) continue;
        try {
          out.push(JSON.parse(l) as T);
        } catch {
          /* bozuk satır atlanır */
        }
      }
      return out.slice(-max);
    } catch {
      return [];
    }
  }

  backup() {
    return this.readJson<BackupStatus>('backup.json');
  }
  async backupHistory() {
    // Dosya yeniden eskiye sıralı yazılır
    return (await this.readLines<BackupStatus>('backup-history.jsonl', 90)).slice(0, 30);
  }
  restoreTest() {
    return this.readJson<RestoreStatus>('restore-test.json');
  }
  /** Paket 10.2: saatlik yedek (dosya yoksa saatlik yedek etkinleştirilmemiş sayılır) */
  hourlyBackup() {
    return this.readJson<BackupStatus>('backup-hourly.json');
  }
  async hourlyHistory() {
    return (await this.readLines<BackupStatus>('backup-hourly-history.jsonl', 72)).slice(0, 48);
  }

  /**
   * Paket 10.2 — kurtarma noktası (RPO) yalnız BAŞARILI ve sunucu dışında DOĞRULANMIŞ yedeklerden ölçülür. Günlük ve saatlik
   * geçmişten en yeni doğrulanmış yedeğin zamanı ve şimdiye uzaklığı döner. Yerel kalan veya doğrulanamayan yedek sayılmaz.
   */
  async recoveryPoint(now = new Date()) {
    const [d, dh, h, hh] = await Promise.all([this.backup(), this.backupHistory(), this.hourlyBackup(), this.hourlyHistory()]);
    // Veri anı: dökümün anlık görüntüsü (dataAt), yoksa başlangıç. Bitiş zamanı kullanılmaz (pencereyi kısa gösterir).
    const at = (x: BackupStatus) => Date.parse(x.dataAt || x.startedAt);
    const all = [d, ...dh, h, ...hh].filter((x): x is BackupStatus => !!x && x.status === 'ok' && x.offsite === 'verified' && !Number.isNaN(at(x)));
    const last = all.reduce<BackupStatus | null>((a, b) => (!a || at(b) > at(a) ? b : a), null);
    const hourlyEnabled = !!h;
    const targetMin = hourlyEnabled ? this.config.RPO_TARGET_MINUTES : this.config.BACKUP_MAX_AGE_HOURS * 60;
    const criticalMin = hourlyEnabled ? this.config.RPO_CRITICAL_MINUTES : this.config.BACKUP_MAX_AGE_HOURS * 60;
    const ageMin = last ? Math.max(0, Math.floor((now.getTime() - at(last)) / 60_000)) : null;
    const state: 'ok' | 'target' | 'critical' = ageMin == null || ageMin > criticalMin ? 'critical' : ageMin > targetMin ? 'target' : 'ok';
    // Son 24 saatte saatlik çalışmaların sonucu (ölçülebilir payda: yalnız gerçekten çalışan işler)
    const since = now.getTime() - 24 * HOUR;
    const runs = [h, ...hh].filter((x): x is BackupStatus => !!x && Date.parse(x.finishedAt) >= since);
    const uniq = new Map(runs.map((r) => [r.file + r.finishedAt, r]));
    const r24 = [...uniq.values()];
    return {
      hourlyEnabled,
      /** Son doğrulanmış yedekteki verinin anı */
      lastVerifiedAt: last ? new Date(at(last)).toISOString() : null,
      lastVerifiedFinishedAt: last?.finishedAt ?? null,
      lastVerifiedSchedule: last ? (last.schedule ?? 'daily') : null,
      ageMinutes: ageMin,
      targetMinutes: targetMin,
      criticalMinutes: criticalMin,
      limitHours: criticalMin / 60,
      state,
      late: state === 'critical',
      hourly24h: hourlyEnabled ? { runs: r24.length, verified: r24.filter((x) => x.status === 'ok' && x.offsite === 'verified').length, failed: r24.filter((x) => x.status === 'fail').length } : null,
      lastHourly: h ? { status: h.status, finishedAt: h.finishedAt, dataAt: h.dataAt || h.startedAt, offsite: h.offsite, size: h.size, durationSec: h.durationSec ?? null, step: h.step, error: h.error } : null,
    };
  }

  /** Kaynak geçmişi: son `hours` saat, en çok `points` noktaya inceltilmiş (her aralığın en yüksek değeri korunur) */
  async resources(hours = 24, points = 96) {
    const all = await this.readLines<ResourceSample>('resources.jsonl', 8640);
    const since = Date.now() - hours * HOUR;
    const xs = all.filter((s) => Date.parse(s.at) >= since);
    if (xs.length <= points) return xs;
    const step = Math.ceil(xs.length / points);
    const out: ResourceSample[] = [];
    for (let i = 0; i < xs.length; i += step) {
      const g = xs.slice(i, i + step);
      const worst = g.reduce((a, b) => (b.cpuPct > a.cpuPct ? b : a));
      const minMem = Math.min(...g.map((s) => s.memAvailMb));
      out.push({ ...g[g.length - 1], cpuPct: worst.cpuPct, memAvailMb: minMem });
    }
    return out;
  }

  /** Yöneticiye bildirilecek açık sistem uyarıları. Aynı anahtar, sorun sürdükçe tek bildirimdir. */
  async alerts(now = new Date()): Promise<OpsAlert[]> {
    if (!this.configured) return [];
    const out: OpsAlert[] = [];
    const b = await this.backup();
    if (!b) out.push({ key: 'backup:missing', severity: 'critical', title: 'Yedek durumu okunamadı', body: 'Son yedeğin sonucu bulunamadı. Yedekleme hizmetinin çalıştığını kontrol edin.' });
    else {
      const ageH = (now.getTime() - Date.parse(b.finishedAt)) / HOUR;
      if (b.status === 'fail') out.push({ key: `backup:fail:${b.file}`, severity: 'critical', title: 'Yedekleme başarısız oldu', body: `Adım: ${b.step}. ${b.error || 'Ayrıntı sunucu günlüğünde.'} Sonraki gece yedeği beklenmeden kontrol edilmeli.` });
      else if (ageH > this.config.BACKUP_MAX_AGE_HOURS) out.push({ key: `backup:stale:${b.file}`, severity: 'critical', title: 'Yedek gecikti', body: `Son başarılı yedek ${Math.floor(ageH)} saat önce alındı (sınır ${this.config.BACKUP_MAX_AGE_HOURS} saat).` });
      else if (b.offsite !== 'verified') out.push({ key: `backup:offsite:${b.file}`, severity: 'critical', title: 'Sunucu dışı yedek doğrulanmadı', body: 'Yedek yalnız sunucuda duruyor; sunucu dışı kopya doğrulanmadı.' });
    }
    // Paket 10.2: saatlik yedek etkinse başarısızlık ve kurtarma noktası gecikmesi ayrıca bildirilir
    const h = await this.hourlyBackup();
    if (h) {
      if (h.status === 'fail') out.push({ key: `backup-hourly:fail:${h.file}`, severity: 'critical', title: 'Saatlik yedek başarısız oldu', body: `Adım: ${h.step}. ${h.error || 'Ayrıntı sunucu günlüğünde.'} Bir sonraki saatlik yedek kendiliğinden denenecek.` });
      const rp = await this.recoveryPoint(now);
      const age = rp.ageMinutes == null ? 'Sunucu dışında doğrulanmış yedek bulunamadı.' : `Sunucu dışında doğrulanmış son yedekteki veri ${Math.floor(rp.ageMinutes / 60)} saat ${rp.ageMinutes % 60} dakika önceye ait.`;
      if (rp.state === 'critical') out.push({ key: `rpo:late:${rp.lastVerifiedAt ?? 'yok'}`, severity: 'critical', title: 'Kurtarma noktası kritik sınırı aştı', body: `${age} Kritik sınır ${rp.criticalMinutes} dakika. Günlük yedek ayrıca çalışmaya devam eder.` });
      else if (rp.state === 'target' && (rp.ageMinutes ?? 0) > rp.targetMinutes + this.config.RPO_NOTIFY_GRACE_MINUTES) out.push({ key: `rpo:target:${rp.lastVerifiedAt}`, severity: 'warning', title: 'Kurtarma noktası hedefi aşıldı', body: `${age} Hedef ${rp.targetMinutes} dakika.` });
    }
    const r = await this.restoreTest();
    if (!r) out.push({ key: 'restore:missing', severity: 'warning', title: 'Geri yükleme doğrulaması henüz yapılmadı', body: 'Yedeğin açılabildiği henüz sınanmadı.' });
    else {
      const ageH = (now.getTime() - Date.parse(r.finishedAt)) / HOUR;
      if (r.status === 'fail') out.push({ key: `restore:fail:${r.finishedAt}`, severity: 'critical', title: 'Geri yükleme doğrulaması başarısız', body: `${r.error || 'Yedek açılamadı.'} Yedeklerin kurtarmada kullanılabildiği doğrulanamadı.` });
      else if (ageH > this.config.RESTORE_TEST_MAX_AGE_HOURS) out.push({ key: `restore:stale:${r.finishedAt}`, severity: 'warning', title: 'Geri yükleme doğrulaması gecikti', body: `Son doğrulama ${Math.floor(ageH)} saat önce yapıldı.` });
    }
    const res = (await this.readLines<ResourceSample>('resources.jsonl', 1))[0];
    if (res && now.getTime() - Date.parse(res.at) < 30 * 60_000) {
      for (const d of res.disks) {
        const pct = d.sizeMb ? (100 * d.usedMb) / d.sizeMb : 0;
        if (pct >= this.config.DISK_WARN_PCT) out.push({ key: `disk:${d.path}`, severity: pct >= 95 ? 'critical' : 'warning', title: `Disk doluluğu %${Math.round(pct)} (${d.path})`, body: `${Math.round(d.availMb / 1024)} GB boş alan kaldı.` });
      }
      if (res.memAvailMb < this.config.MEM_WARN_AVAIL_MB) out.push({ key: 'mem:low', severity: 'warning', title: 'Kullanılabilir bellek düşük', body: `Kullanılabilir bellek ${res.memAvailMb} MB.` });
      for (const s of res.services.filter((x) => x.state !== 'active')) out.push({ key: `svc:${s.name}`, severity: 'critical', title: `Hizmet çalışmıyor: ${s.name}`, body: `Durum: ${s.state}.` });
    }
    return out;
  }

  /** Sistem uyarısının gideceği müşteriler */
  alertTenants(all: string[]) {
    const list = (this.config.OPS_ALERT_TENANT_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) return all.filter((id) => list.includes(id));
    return all.length === 1 ? all : [];
  }
}
