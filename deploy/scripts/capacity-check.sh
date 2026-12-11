#!/usr/bin/env bash
# Dijitai Finans — yayın öncesi kapasite ölçümü (yalnız okur/ölçer, hiçbir servisi değiştirmez).
# Sunucuda çalıştırılır; çıktı DEPLOYMENT.md §3 tablosuna işlenir. Ölçülmeden kapasite yeterli kabul edilmez.
set -euo pipefail
echo "== Sistem"; uname -r; . /etc/os-release && echo "$PRETTY_NAME"
echo "== CPU"; nproc; grep -m1 'model name' /proc/cpuinfo || true; uptime
echo "== Bellek"; free -m
echo "== Disk boş alan"; df -h / /var/lib/postgresql /var/backups 2>/dev/null || df -h /
echo "== Disk gecikmesi (fsync'li 4K yazma)"
tmp="$(mktemp -d /var/tmp/finans-kapasite.XXXX)"
if command -v fio >/dev/null; then
  fio --name=fsync --directory="$tmp" --rw=write --bs=4k --size=64m --fsync=1 --runtime=20 --time_based \
      --output-format=terse --terse-version=3 | awk -F';' '{printf "fsync yazma: IOPS=%s ort_gecikme_us=%s\n",$8,$40}'
else
  dd if=/dev/zero of="$tmp/t" bs=4k count=2000 oflag=dsync 2>&1 | tail -1
fi
rm -rf "$tmp"
echo "== PostgreSQL"; (sudo -u postgres psql -tAc "SHOW max_connections; SELECT sum(numbackends) FROM pg_stat_database;" 2>/dev/null) || echo "psql yok/erişim yok"
echo "== Mevcut zamanlanmış işler (yedek saatlerinin çakışmaması için)"
systemctl list-timers --all --no-pager 2>/dev/null | head -30 || true
ls /etc/cron.d 2>/dev/null; crontab -l 2>/dev/null || true
echo "== Dinleyen portlar"; ss -ltnp 2>/dev/null | awk 'NR==1||/LISTEN/'
