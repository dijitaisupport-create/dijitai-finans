#!/usr/bin/env bash
# Dijitai Finans — ilk müşteri ve merkez yöneticisini açar. Kişi kendi terminalinden ETKİLEŞİMLİ çalıştırır:
#   ssh -t dijitai-finans sudo /opt/dijitai-finans/current/deploy/scripts/provision-admin.sh
# Parola ekranda görünmez, komut satırına ve günlüğe yazılmaz.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "sudo ile çalıştırın"; exit 1; }
BASE="${BASE:-/opt/dijitai-finans}"; ETC="${ETC:-/etc/dijitai-finans}"
read -rp "Müşteri (şirket grubu) adı: " TENANT
read -rp "Kısa ad (küçük harf, rakam, tire; örn. grup-adi): " SLUG
read -rp "Grup adı (panelde görünür): " GROUP
read -rp "Yönetici adı soyadı: " NAME
read -rp "Yönetici e-posta (giriş adı): " EMAIL
read -rsp "Parola (en az 12 karakter): " P1; echo
read -rsp "Parola (tekrar): " P2; echo
[ "$P1" = "$P2" ] || { echo "Parolalar aynı değil"; exit 1; }
( set -a; . "$ETC/migrate.env"; set +a
  cd "$BASE/current/apps/api"
  printf '%s\n' "$P1" | node dist/admin/provision-cli.js --tenant "$TENANT" --slug "$SLUG" --group "$GROUP" --email "$EMAIL" --name "$NAME" )
unset P1 P2
echo "Giriş: https://${DOMAIN:-finans.dijitai.tr}/giris"
