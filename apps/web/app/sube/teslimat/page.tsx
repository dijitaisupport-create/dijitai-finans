'use client';
/**
 * 09.29 + 09.30 Teslimatlar (kayıtlı kişisel telefon). Sevkiyat listeden veya teslimat QR'ı okutularak açılır;
 * QR açmak kayıt oluşturmaz. Teslim alma telefonun anahtarıyla imzalanır (sunucu sınaması, eylem RECEIVE).
 * Eksiksiz teslim tek dokunuş; fark varsa ayrıntı açılır. Stok yalnız Finans'ın kendi teslimatlarında ve bir kez
 * hareket eder; finans kaydı oluşmaz. Ortak cihazda teslim alma kart + PIN ile terminal ekranından yapılır.
 */
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { signNonce } from '@/lib/device-key';
import { Alert, Button, Card, EmptyState, ErrorState, Loading } from '@/components/ui';
import { QrScanner, shipmentQrFromText } from '@/components/quick-login';
import { DeliveryStatus, ReceiveCard, receiveBody, type DeliveryView, type ReceivePayload, type ReceiveResult } from '@/components/delivery-receive';
import { StaffPage } from '../mobile';

interface Item { id: string; shipmentNo: string; status: string; statusLabel: string; supplier: string; waybillNo: string; expectedDate: string | null; lines: number }

export default function DeliveriesPage() {
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [view, setView] = useState<DeliveryView | null>(null);
  const [scan, setScan] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void Promise.resolve().then(() => setId(new URLSearchParams(window.location.search).get('id'))); }, []);
  const list = useApi<{ allowed: boolean; deliveries: Item[] }>(id === null && !view ? '/benim/teslimatlar' : null);
  const detail = useApi<DeliveryView>(id ? `/benim/teslimatlar/${id}` : null);
  const shown = view ?? detail.data ?? null;
  const back = () => { window.history.replaceState(null, '', '/sube/teslimat'); setView(null); setId(null); void list.reload(); };
  const open = (x: string) => { window.history.replaceState(null, '', `/sube/teslimat?id=${x}`); setView(null); setId(x); };
  const onQr = useCallback(async (qr: string) => {
    setScan(false);
    setErr(null);
    try { setView(await api<DeliveryView>('/benim/teslimatlar/qr', { method: 'POST', json: { qr } })); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Bağlantı kurulamadı, tekrar deneyin'); }
  }, []);
  const send = async (p: ReceivePayload, photo: File | null): Promise<ReceiveResult> => {
    const target = shown!;
    const { nonce } = await api<{ nonce: string }>('/benim/mesai/sinama', { method: 'POST', json: { action: 'RECEIVE' } });
    const signature = await signNonce(nonce, 'telefon');
    if (!signature) throw new ApiError(403, 'DEVICE_PROOF', 'Bu telefon kayıtlı değil. Panelden cihaz talebi oluşturun.');
    return api<ReceiveResult>(`/benim/teslimatlar/${target.id}/kabul`, { method: 'POST', ...receiveBody({ ...p, proof: { nonce, signature } }, photo) });
  };

  return (
    <StaffPage title="Teslimatlar" description="Gelen malı sevkiyattaki miktarlarla karşılaştırıp teslim alın">
      {err ? <Alert tone="critical" title="Sevkiyat açılamadı" action={<button className="dj-linklike" onClick={() => setErr(null)}>Kapat</button>}>{err}</Alert> : null}
      {scan ? (
        <Card title="Teslimat QR’ını okutun">
          <QrScanner onCard={(t) => void onQr(t)} onCancel={() => setScan(false)} accept={shipmentQrFromText} hint="Sevk irsaliyesindeki veya gönderenin ekranındaki teslimat QR’ını çerçeveye tutun." wrong="Bu QR bir Dijitai teslimat kodu değil." fallback="Kamera yoksa teslimatı aşağıdaki listeden seçin." />
        </Card>
      ) : null}
      {shown ? <ReceiveCard d={shown} send={send} onBack={back} onReceived={() => void api<DeliveryView>(`/benim/teslimatlar/${shown.id}`).then(setView).catch(() => undefined)} /> : id ? (detail.error ? <ErrorState error={detail.error} onRetry={detail.reload} /> : <Loading />) : null}
      {id === null && !shown && !scan ? (
        <>
          <ErrorState error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? <Loading /> : null}
          {list.data && !list.data.allowed ? <Alert tone="info" title="Teslim alma yetkiniz yok">Mal kabulü sorumluluğu verilen personel ve şube yöneticisi bu ekranı kullanır.</Alert> : null}
          {list.data?.allowed ? (
            <Card title="Bekleyen teslimatlar" actions={<Button size="sm" variant="primary" onClick={() => setScan(true)}>Teslimat QR’ını okut</Button>}>
              {list.data.deliveries.length ? (
                <ul className="dj-task-list">
                  {list.data.deliveries.map((d) => (
                    <li key={d.id}>
                      <span><strong>{d.supplier}</strong> · {d.shipmentNo} <DeliveryStatus status={d.status} label={d.statusLabel} /><br /><span className="dj-small muted">İrsaliye {d.waybillNo}{d.expectedDate ? ` · beklenen ${date(d.expectedDate)}` : ''} · {d.lines} kalem</span></span>
                      <Link className="dj-btn" data-size="sm" href={`/sube/teslimat?id=${d.id}`} onClick={(e) => { e.preventDefault(); open(d.id); }}>Aç</Link>
                    </li>
                  ))}
                </ul>
              ) : <EmptyState title="Bekleyen teslimat yok" reason="Merkez veya depo bir sevkiyat girdiğinde burada görünür." />}
            </Card>
          ) : null}
        </>
      ) : null}
    </StaffPage>
  );
}
