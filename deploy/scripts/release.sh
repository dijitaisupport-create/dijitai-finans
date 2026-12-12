#!/usr/bin/env bash
# Dijitai Finans — sunucu ÜZERİNDE çalıştırılan sürüm geçişi (yetkili kişi elle başlatır; ilk kurulumda install-app.sh çağırır).
# Bu depo içinden hiçbir uzak sunucuya bağlanılmaz. Adımlar:
#  1) yeni sürümü /opt/dijitai-finans/releases/<sha> içine derle
#  2) yayın öncesi yedek al (yedek yapılandırılmışsa)  3) migration'ları sahip rolüyle uygula
#  4) current bağlantısını çevir, servisleri yeniden başlat  5) sağlık kontrolü, başarısızsa önceki sürüme dön
# Not: migration geri alınamazsa otomatik dönüş yalnız kodu geri alır; veritabanı için DEPLOYMENT.md §9.
# Migration'lar genişlet-sonra-daralt düzeninde yazılır.
set -euo pipefail
REF="${1:?git etiketi, dal (origin/...) veya sha}"
BASE="${BASE:-/opt/dijitai-finans}"
ETC="${ETC:-/etc/dijitai-finans}"
APP_USER="${APP_USER:-dijitai-finans}"
API_PORT="${API_PORT:-4100}"; WEB_PORT="${WEB_PORT:-3100}"
as_app() { sudo -u "$APP_USER" -H "$@"; }

as_app git -C "$BASE/repo" fetch --tags origin
SHA=$(as_app git -C "$BASE/repo" rev-parse --verify "$REF^{commit}")
REL="$BASE/releases/$SHA"
PREV="$(readlink -f "$BASE/current" 2>/dev/null || true)"
[ "$PREV" = "$REL" ] && { echo "Sürüm $SHA zaten yayında"; exit 0; }

if [ ! -d "$REL" ]; then
  as_app git -C "$BASE/repo" worktree add --detach "$REL" "$SHA"
fi
cd "$REL"
as_app env CI=true API_INTERNAL_URL="http://127.0.0.1:$API_PORT" NEXT_TELEMETRY_DISABLED=1 \
  bash -c 'corepack pnpm install --frozen-lockfile && corepack pnpm -r build'
as_app bash -c 'cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/ && if [ -d apps/web/public ]; then cp -r apps/web/public apps/web/.next/standalone/apps/web/; fi'

if [ -s "$ETC/backup-recipients.txt" ] && [ -s "$ETC/rclone.conf" ]; then
  systemctl start dijitai-finans-backup.service   # yayın öncesi yedek
else
  echo "UYARI: yedek henüz yapılandırılmadı; yayın öncesi yedek alınmadı"
fi
( set -a; . "$ETC/migrate.env"; set +a; cd apps/api && corepack pnpm exec prisma migrate deploy )

ln -sfn "$REL" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"
systemctl restart dijitai-finans-api dijitai-finans-web
for _ in $(seq 1 20); do
  if curl -fsS -m 3 "http://127.0.0.1:$API_PORT/api/saglik" >/dev/null && curl -fsS -m 3 -o /dev/null "http://127.0.0.1:$WEB_PORT/giris"; then
    echo "Sürüm $SHA yayında"; exit 0; fi
  sleep 3
done
echo "Sağlık kontrolü başarısız."
if [ -n "$PREV" ] && [ -d "$PREV" ]; then
  echo "Önceki sürüme dönülüyor: $PREV"
  ln -sfn "$PREV" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"
  systemctl restart dijitai-finans-api dijitai-finans-web
fi
journalctl -u dijitai-finans-api -u dijitai-finans-web -n 40 --no-pager || true
exit 1
