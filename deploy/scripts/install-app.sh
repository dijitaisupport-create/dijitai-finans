#!/usr/bin/env bash
# Dijitai Finans — sunucuda İLK kurulum. root olarak (sudo) çalıştırılır, adım adım ve tekrar çalıştırılabilir.
#
#   sudo deploy/scripts/install-app.sh <adım>
#
# Adımlar (sırayla):
#   sirlar        /etc/dijitai-finans/*.env dosyalarını rastgele parolalarla üretir (varsa dokunmaz, ekrana yazmaz)
#   veritabani    finans_prod veritabanı ve rolleri (deploy/sql/01-roles.sql), yedek rolü için peer eşlemesi
#   depo-anahtari GitHub'dan salt okunur çekim için dağıtım anahtarı üretir ve AÇIK anahtarı yazdırır
#   kod           depoyu /opt/dijitai-finans/repo içine klonlar (GitHub host anahtarı doğrulanır)
#   surum <ref>   derler, migration uygular, servisleri kurar/başlatır (release.sh)
#   nginx-http    yalnız ACME doğrulaması için geçici HTTP sitesi
#   tls           Let's Encrypt sertifikası (DNS kaydı bu sunucuyu göstermeli)
#   nginx         tam HTTPS sitesi
#   yedek         yedek zamanlayıcılarını etkinleştirir (backup.env ve alıcı anahtarı hazır olmalı)
#   saatlik-yedek saatlik şifreli yedeği etkinleştirir (Paket 10.2; yalnız açıkça istenince, 48 saat saklama)
#   izleme        yedek/geri yükleme durum dosyaları ve 5 dakikalık kaynak ölçümü (Paket 06; salt okunur ölçüm)
#
# Kapsam: yalnız bu ürünün dosyaları, servisleri, veritabanı ve Nginx sitesi. Diğer siteler ve servisler değişmez.
set -euo pipefail
umask 027

DOMAIN="${DOMAIN:-finans.dijitai.tr}"
REPO_SSH="${REPO_SSH:-git@github.com:dijitaisupport-create/dijitai-finans.git}"
BASE=/opt/dijitai-finans
ETC=/etc/dijitai-finans
HERE="$(cd "$(dirname "$0")/.." && pwd)"   # deploy/
APP_USER=dijitai-finans
export PGPORT="${PGPORT:-5432}"
GITHUB_ED25519_FP="SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"   # docs.github.com "GitHub's SSH key fingerprints"

[ "$(id -u)" = 0 ] || { echo "root olarak çalıştırın (sudo)"; exit 1; }
log() { printf '\n== %s\n' "$*"; }
rand() { openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-40; }
envget() { grep -E "^$2=" "$1" | head -1 | cut -d= -f2-; }

step_sirlar() {
  log "Ortam dosyaları ($ETC)"
  install -d -m 751 -o root -g "$APP_USER" "$ETC"   # 751: yedek kullanıcısı kendi dosyalarına ulaşabilsin, dizin listelenemez
  if [ -f "$ETC/api.env" ]; then echo "api.env zaten var, dokunulmadı"; return; fi
  local app_pw owner_pw jwt
  app_pw=$(rand); owner_pw=$(rand); jwt=$(rand)$(rand)
  sed -e "s|finans_app:DEGISTIR@127.0.0.1:5432|finans_app:${app_pw}@127.0.0.1:${PGPORT}|" -e "s|^JWT_SECRET=.*|JWT_SECRET=${jwt}|" \
    "$HERE/env/api.env.example" > "$ETC/api.env"
  sed -e "s|finans_owner:DEGISTIR@127.0.0.1:5432|finans_owner:${owner_pw}@127.0.0.1:${PGPORT}|" "$HERE/env/migrate.env.example" > "$ETC/migrate.env"
  cp "$HERE/env/web.env.example" "$ETC/web.env"
  sed -e "s|^PGHOST=.*|PGHOST=/var/run/postgresql\nPGPORT=${PGPORT}|" "$HERE/env/backup.env.example" > "$ETC/backup.env"
  chown root:"$APP_USER" "$ETC/api.env" "$ETC/web.env"; chmod 640 "$ETC/api.env" "$ETC/web.env"
  chown root:root "$ETC/migrate.env"; chmod 600 "$ETC/migrate.env"
  chown root:dijitai-finans-backup "$ETC/backup.env"; chmod 640 "$ETC/backup.env"
  grep -q DEGISTIR "$ETC/api.env" "$ETC/migrate.env" && { echo "HATA: yer tutucu kaldı"; exit 1; }
  echo "Üretildi: api.env, migrate.env, web.env, backup.env (parolalar ekrana yazılmadı)"
}

step_veritabani() {
  log "Veritabanı ve roller"
  local app_pw owner_pw
  app_pw=$(envget "$ETC/api.env" DATABASE_URL | sed -E 's|.*finans_app:([^@]+)@.*|\1|')
  owner_pw=$(envget "$ETC/migrate.env" DATABASE_OWNER_URL | sed -E 's|.*finans_owner:([^@]+)@.*|\1|')
  if sudo -u postgres psql -p "$PGPORT" -tAc "SELECT 1 FROM pg_roles WHERE rolname='finans_app'" | grep -q 1; then
    echo "Roller zaten var; parolalar ortam dosyalarıyla eşitleniyor"
    { printf "\\set app_pw '%s'\n\\set owner_pw '%s'\n" "$app_pw" "$owner_pw"
      echo "ALTER ROLE finans_app PASSWORD :'app_pw'; ALTER ROLE finans_owner PASSWORD :'owner_pw';"; } | sudo -u postgres psql -p "$PGPORT" -q -v ON_ERROR_STOP=1
  else
    { printf "\\set app_pw '%s'\n\\set owner_pw '%s'\n" "$app_pw" "$owner_pw"; cat "$HERE/sql/01-roles.sql"; } \
      | sudo -u postgres psql -p "$PGPORT" -q -v ON_ERROR_STOP=1
  fi
  # Yedek rolü: yalnız yerel soket + işletim sistemi kullanıcısı eşlemesi (parola yok)
  local conf; conf=$(sudo -u postgres psql -p "$PGPORT" -tAc 'SHOW hba_file'); local ident; ident=$(sudo -u postgres psql -p "$PGPORT" -tAc 'SHOW ident_file')
  grep -q '^finansmap ' "$ident" || echo 'finansmap dijitai-finans-backup finans_backup' >> "$ident"
  if ! grep -q 'finans_backup' "$conf"; then
    cp "$conf" "$conf.bak-dijitai-$(date +%Y%m%d%H%M%S)"
    # Genel "local all all peer" satırından ÖNCE eklenir
    awk 'BEGIN{d=0} !d && /^local[[:space:]]+all[[:space:]]+all/ {print "local   all             finans_backup                           peer map=finansmap"; d=1} {print}' "$conf" > "$conf.new"
    mv "$conf.new" "$conf"; chown postgres:postgres "$conf"; chmod 640 "$conf"
  fi
  sudo -u postgres psql -p "$PGPORT" -qc 'SELECT pg_reload_conf()' >/dev/null
  sudo -u dijitai-finans-backup psql -p "$PGPORT" -d finans_prod -U finans_backup -tAc 'SELECT current_user' | grep -qx finans_backup && echo "Yedek rolü peer girişi çalışıyor"
  PGPASSWORD="$app_pw" psql -h 127.0.0.1 -p "$PGPORT" -U finans_app -d finans_prod -tAc 'SELECT current_user' | grep -qx finans_app && echo "Uygulama rolü bağlantısı çalışıyor"
}

step_depo_anahtari() {
  log "GitHub dağıtım anahtarı (salt okunur)"
  local k=$BASE/.ssh/github_deploy
  install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$BASE/.ssh"
  [ -f "$k" ] || sudo -u "$APP_USER" ssh-keygen -q -t ed25519 -N '' -C "dijitai-finans-sunucu-okuma" -f "$k"
  echo "Bu AÇIK anahtarı GitHub deposuna 'Deploy key' (yazma izni KAPALI) olarak ekleyin:"
  cat "$k.pub"
}

step_kod() {
  log "Depo"
  local kh=$BASE/.ssh/known_hosts
  if ! [ -s "$kh" ]; then
    ssh-keyscan -t ed25519 github.com 2>/dev/null > /tmp/gh_kh
    [ "$(ssh-keygen -lf /tmp/gh_kh | awk '{print $2}')" = "$GITHUB_ED25519_FP" ] || { echo "HATA: github.com anahtarı doğrulanamadı"; exit 1; }
    install -m 644 -o "$APP_USER" -g "$APP_USER" /tmp/gh_kh "$kh"; rm -f /tmp/gh_kh
  fi
  cat > "$BASE/.ssh/config" <<EOF
Host github.com
  IdentityFile $BASE/.ssh/github_deploy
  IdentitiesOnly yes
  StrictHostKeyChecking yes
  UserKnownHostsFile $kh
EOF
  chown "$APP_USER:$APP_USER" "$BASE/.ssh/config"; chmod 600 "$BASE/.ssh/config"
  if [ -d "$BASE/repo/.git" ]; then sudo -u "$APP_USER" git -C "$BASE/repo" fetch --tags origin
  else sudo -u "$APP_USER" git clone --no-checkout "$REPO_SSH" "$BASE/repo"; fi
  echo "Depo hazır"
}

step_surum() {
  local ref="${1:?surum <git-ref>}"
  log "Sürüm $ref"
  install -m 644 "$HERE"/systemd/dijitai-finans-*.service "$HERE"/systemd/dijitai-finans-*.timer /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable dijitai-finans-api dijitai-finans-web >/dev/null
  "$HERE/scripts/release.sh" "$ref"
}

step_nginx_http() {
  log "Geçici HTTP sitesi (ACME)"
  install -d -m 755 /var/www/letsencrypt
  cat > /etc/nginx/sites-available/$DOMAIN <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    location /.well-known/acme-challenge/ { root /var/www/letsencrypt; }
    location / { return 503; }
}
EOF
  ln -sfn /etc/nginx/sites-available/$DOMAIN /etc/nginx/sites-enabled/$DOMAIN
  nginx -t && systemctl reload nginx
}

step_tls() {
  log "Let's Encrypt"
  local ip; ip=$(curl -fsS -4 https://api.ipify.org || true)
  local dns; dns=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')
  echo "DNS: $DOMAIN -> ${dns:-yok}, sunucu: ${ip:-bilinmiyor}"
  [ -n "$dns" ] && [ "$dns" = "$ip" ] || { echo "HATA: DNS kaydı bu sunucuyu göstermiyor; sertifika alınmadı"; exit 1; }
  local mail=(--register-unsafely-without-email); [ -n "${CERTBOT_EMAIL:-}" ] && mail=(--email "$CERTBOT_EMAIL")
  certbot certonly --webroot -w /var/www/letsencrypt -d "$DOMAIN" --agree-tos --non-interactive "${mail[@]}"
  systemctl list-timers certbot.timer --no-pager | head -3
}

step_nginx() {
  log "HTTPS sitesi"
  [ -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem ] || { echo "HATA: sertifika yok (önce: tls)"; exit 1; }
  install -m 644 "$HERE/nginx/finans.dijitai.tr.conf" /etc/nginx/sites-available/$DOMAIN
  install -d -m 755 /var/www/letsencrypt
  nginx -t && systemctl reload nginx
  curl -fsS -o /dev/null -w "HTTPS /giris: %{http_code}\n" https://$DOMAIN/giris
  curl -fsS -w "\n" https://$DOMAIN/api/saglik
}

step_yedek() {
  log "Yedek zamanlayıcıları"
  [ -s "$ETC/backup-recipients.txt" ] || { echo "HATA: $ETC/backup-recipients.txt (age açık anahtarı) yok"; exit 1; }
  [ -s "$ETC/rclone.conf" ] || { echo "HATA: $ETC/rclone.conf (sunucu dışı hedef) yok"; exit 1; }
  ensure_ops_dir
  systemctl start dijitai-finans-backup.service && systemctl enable --now dijitai-finans-backup.timer dijitai-finans-restore-test.timer
}

step_saatlik_yedek() {
  log "Saatlik yedek (Paket 10.2)"
  [ -s "$ETC/backup-recipients.txt" ] || { echo "HATA: $ETC/backup-recipients.txt (age açık anahtarı) yok"; exit 1; }
  [ -s "$ETC/rclone.conf" ] || { echo "HATA: $ETC/rclone.conf (sunucu dışı hedef) yok"; exit 1; }
  ensure_ops_dir
  grep -q '^HOURLY_KEEP_HOURS=' "$ETC/backup.env" || echo 'HOURLY_KEEP_HOURS=48' >> "$ETC/backup.env"
  install -m 644 "$HERE"/systemd/dijitai-finans-backup-hourly.service "$HERE"/systemd/dijitai-finans-backup-hourly.timer /etc/systemd/system/
  systemctl daemon-reload
  # İlk çalışma elle başlatılır ve sonucu görülür; ancak başarılıysa zamanlayıcı açılır
  systemctl start dijitai-finans-backup-hourly.service
  grep -q '"status":"ok"' /var/lib/dijitai-finans/ops/backup-hourly.json || { echo "HATA: ilk saatlik yedek başarısız; zamanlayıcı açılmadı"; exit 1; }
  systemctl enable --now dijitai-finans-backup-hourly.timer
  systemctl list-timers 'dijitai-finans-backup*' --no-pager
}

ensure_ops_dir() {
  # Durum dosyaları: yedek kullanıcısı yazar, uygulama (dijitai-finans grubu) okur. Sır içermez.
  install -d -m 2750 -o dijitai-finans-backup -g "$APP_USER" /var/lib/dijitai-finans/ops
  # Eksik ayar satırlarını ekler; var olan değerlere dokunmaz
  grep -q '^OPS_STATUS_DIR=' "$ETC/backup.env" || echo 'OPS_STATUS_DIR=/var/lib/dijitai-finans/ops' >> "$ETC/backup.env"
  grep -q '^OPS_STATUS_DIR=' "$ETC/api.env" || echo 'OPS_STATUS_DIR=/var/lib/dijitai-finans/ops' >> "$ETC/api.env"
}

step_izleme() {
  log "Sistem izleme (yedek durumu + kaynak geçmişi)"
  ensure_ops_dir
  install -m 644 "$HERE"/systemd/dijitai-finans-backup.service "$HERE"/systemd/dijitai-finans-restore-test.service "$HERE"/systemd/dijitai-finans-restore-test.timer "$HERE"/systemd/dijitai-finans-resources.service "$HERE"/systemd/dijitai-finans-resources.timer /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now dijitai-finans-resources.timer
  systemctl restart dijitai-finans-restore-test.timer
  systemctl start dijitai-finans-resources.service
  ls -l /var/lib/dijitai-finans/ops
  echo "Uygulama ayarı değişti: API'nin dosyaları görmesi için 'systemctl restart dijitai-finans-api' (yayın sırasında release.sh yapar)"
}

case "${1:-}" in
  sirlar) step_sirlar ;;
  veritabani) step_veritabani ;;
  depo-anahtari) step_depo_anahtari ;;
  kod) step_kod ;;
  surum) step_surum "${2:-}" ;;
  saatlik-yedek) step_saatlik_yedek ;;
  nginx-http) step_nginx_http ;;
  tls) step_tls ;;
  nginx) step_nginx ;;
  yedek) step_yedek ;;
  izleme) step_izleme ;;
  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
