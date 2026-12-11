#!/usr/bin/env bash
# Dijitai Finans — sunucu ÜZERİNDE çalıştırılan sürüm geçişi (yetkili kişi elle başlatır).
# Bu depo içinden hiçbir uzak sunucuya bağlanılmaz. Adımlar:
#  1) yeni sürümü /opt/dijitai-finans/releases/<git-sha> içine derle
#  2) yayın öncesi yedek al  3) migration'ları sahip rolüyle uygula
#  4) current bağlantısını çevir, servisleri yeniden başlat  5) sağlık kontrolü, başarısızsa önceki sürüme dön
# Not: migration geri alınamazsa (yıkıcı şema değişikliği) otomatik dönüş yalnız kodu geri alır; veritabanı için
# DEPLOYMENT.md §9'daki geri yükleme yolunu izleyin. Migration'lar genişlet-sonra-daralt düzeninde yazılır.
set -euo pipefail
REF="${1:?git etiketi veya sha}"
BASE=/opt/dijitai-finans
REL="$BASE/releases/$REF"
PREV="$(readlink -f "$BASE/current" || true)"

sudo -u dijitai-finans git -C "$BASE/repo" fetch --tags origin
sudo -u dijitai-finans git -C "$BASE/repo" worktree add --detach "$REL" "$REF"
cd "$REL"
sudo -u dijitai-finans bash -c 'corepack pnpm install --frozen-lockfile && corepack pnpm -r build'
sudo -u dijitai-finans bash -c 'cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/ && { [ -d apps/web/public ] && cp -r apps/web/public apps/web/.next/standalone/apps/web/ || true; }'

systemctl start dijitai-finans-backup.service   # yayın öncesi yedek
( set -a; . /etc/dijitai-finans/migrate.env; set +a; cd apps/api && corepack pnpm exec prisma migrate deploy )

ln -sfn "$REL" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"
systemctl restart dijitai-finans-api dijitai-finans-web
for i in $(seq 1 20); do
  if curl -fsS -m 3 http://127.0.0.1:4100/api/saglik >/dev/null && curl -fsS -m 3 -o /dev/null http://127.0.0.1:3100/giris; then
    echo "Sürüm $REF yayında"; exit 0; fi
  sleep 3
done
echo "Sağlık kontrolü başarısız, önceki sürüme dönülüyor: $PREV"
[ -n "$PREV" ] && ln -sfn "$PREV" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"
systemctl restart dijitai-finans-api dijitai-finans-web
exit 1
