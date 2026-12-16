#!/usr/bin/env bash
# Dijitai Finans — sunucu kaynak örneği (Paket 06). Zamanlayıcıyla 5 dakikada bir çalışır, yalnız OKUR.
# CPU, bellek, swap, disk ve Dijitai Finans servislerinin tüketimini OPS_STATUS_DIR/resources.jsonl dosyasına ekler
# (en çok RESOURCE_KEEP_LINES satır; varsayılan 30 gün × 288). Başka ürünlerin (ör. Holy Cup) servislerine,
# portlarına veya ayarlarına dokunmaz; onların ayrıntısını da toplamaz (yalnız sunucu toplamı görünür).
set -euo pipefail
umask 027
OPS_STATUS_DIR="${OPS_STATUS_DIR:?}"
KEEP="${RESOURCE_KEEP_LINES:-8640}"
SERVICES="${RESOURCE_SERVICES:-dijitai-finans-api dijitai-finans-web postgresql@16-main nginx}"
DISKS="${RESOURCE_DISKS:-/ /var/lib/postgresql /var/backups/dijitai-finans}"
mkdir -p "$OPS_STATUS_DIR"

cpu_sample() { awk '/^cpu /{idle=$5+$6; total=0; for(i=2;i<=NF;i++) total+=$i; print idle, total}' /proc/stat; }
read -r i1 t1 < <(cpu_sample); sleep 1; read -r i2 t2 < <(cpu_sample)
cpu=$(awk -v i1="$i1" -v t1="$t1" -v i2="$i2" -v t2="$t2" 'BEGIN{dt=t2-t1; printf "%.1f", (dt > 0 ? 100*(1-(i2-i1)/dt) : 0)}')
read -r load1 load5 load15 _ < /proc/loadavg
mem() { awk -v k="$1:" '$1==k{print int($2/1024)}' /proc/meminfo; }
memTotal=$(mem MemTotal); memAvail=$(mem MemAvailable); swapTotal=$(mem SwapTotal); swapFree=$(mem SwapFree)
cpus=$(nproc)

disks=""
for d in $DISKS; do
  [ -e "$d" ] || continue
  read -r size used avail < <(df -P -m "$d" | awk 'NR==2{print $2, $3, $4}')
  disks="${disks:+$disks,}{\"path\":\"$d\",\"sizeMb\":$size,\"usedMb\":$used,\"availMb\":$avail}"
done

svcs=""
for s in $SERVICES; do
  props=$(systemctl show "$s" -p ActiveState -p MemoryCurrent -p CPUUsageNSec -p NRestarts 2>/dev/null || true)
  state=$(printf '%s\n' "$props" | awk -F= '$1=="ActiveState"{print $2}')
  memc=$(printf '%s\n' "$props" | awk -F= '$1=="MemoryCurrent"{print ($2 ~ /^[0-9]+$/) ? int($2/1048576) : "null"}')
  cpuns=$(printf '%s\n' "$props" | awk -F= '$1=="CPUUsageNSec"{print ($2 ~ /^[0-9]+$/) ? $2 : "null"}')
  restarts=$(printf '%s\n' "$props" | awk -F= '$1=="NRestarts"{print ($2 ~ /^[0-9]+$/) ? $2 : "null"}')
  svcs="${svcs:+$svcs,}{\"name\":\"$s\",\"state\":\"${state:-unknown}\",\"memMb\":${memc:-null},\"cpuNs\":${cpuns:-null},\"restarts\":${restarts:-null}}"
done

line=$(printf '{"at":"%s","cpus":%s,"cpuPct":%s,"load":[%s,%s,%s],"memTotalMb":%s,"memAvailMb":%s,"swapTotalMb":%s,"swapUsedMb":%s,"disks":[%s],"services":[%s]}' \
  "$(date -u +%FT%TZ)" "$cpus" "$cpu" "$load1" "$load5" "$load15" "$memTotal" "$memAvail" "$swapTotal" "$((swapTotal - swapFree))" "$disks" "$svcs")

f="$OPS_STATUS_DIR/resources.jsonl"
tmp="$OPS_STATUS_DIR/.resources.$$"
{ [ -f "$f" ] && tail -n $((KEEP - 1)) "$f"; printf '%s\n' "$line"; } > "$tmp"
chmod 0640 "$tmp"; mv -f "$tmp" "$f"
