#!/usr/bin/env bash
# İki snapshot.sql çıktısını karşılaştırır. Tutar/karma satırları birebir aynı olmalı;
# önceden var olan tabloların satır sayısı azalamaz; ana finans tablolarında sayı değişmemeli.
# Kullanım: compare-snapshot.sh <önce> <sonra>   (çıktıda tutar yazılmaz)
set -euo pipefail
before="${1:?önce}"; after="${2:?sonra}"
fail=0
strict_tables=" journal journal_line counterparty money_account employee business branch "
if ! diff -q <(grep -v '^count|' "$before") <(grep -v '^count|' "$after") >/dev/null; then
  echo "HATA: bakiye/karma satırları farklı ($(diff <(grep -v '^count|' "$before") <(grep -v '^count|' "$after") | grep -c '^[<>]') satır)"; fail=1
else
  echo "Bakiye ve karma satırları aynı ($(grep -vc '^count|' "$before") satır)"
fi
while IFS='|' read -r _ t n; do
  m=$(awk -F'|' -v t="$t" '$1=="count" && $2==t {print $3}' "$after")
  if [ -z "$m" ]; then echo "HATA: tablo kayboldu: $t"; fail=1; continue; fi
  if [ "$m" -lt "$n" ]; then echo "HATA: $t satır sayısı azaldı ($n → $m)"; fail=1
  elif [[ "$strict_tables" == *" $t "* ]] && [ "$m" != "$n" ]; then echo "HATA: $t satır sayısı değişti ($n → $m)"; fail=1
  elif [ "$m" != "$n" ]; then echo "Bilgi: $t $n → $m (yalnız artış)"; fi
done < <(grep '^count|' "$before")
grep -q '^unbalanced|0$' "$after" || { echo "HATA: dengesiz kayıt var"; fail=1; }
[ "$fail" = 0 ] && echo "KARŞILAŞTIRMA GEÇTİ" || echo "KARŞILAŞTIRMA BAŞARISIZ"
exit "$fail"
