'use client';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, ErrorState, Field, Loading, MoneyInput, PageHeader, StatusBadge, normalizeAmount, SearchSelect, useConfirm } from '@/components/ui';
import { useMeta, useMetaReload, bizName, type Meta } from '@/components/shell/meta';
import { GoLiveChecklist, OpeningItemsCard, type Readiness } from '@/components/golive';

type StepState = 'done' | 'todo' | 'optional';
interface Status {
  steps: { key: string; title: string; state: StepState; count: number }[];
  completed: number;
  requiredTotal: number;
  ready: boolean;
}
interface Source { id: string; businessId: string; kind: string; name: string; coveredThrough: string | null }

type FieldDef =
  | { name: string; label: string; type: 'text' | 'date' | 'email' | 'password' | 'number'; optional?: boolean; hint?: string; placeholder?: string }
  | { name: string; label: string; type: 'money'; optional?: boolean; hint?: string }
  | { name: string; label: string; type: 'select'; options: { id: string; name: string }[]; optional?: boolean; hint?: string }
  | { name: string; label: string; type: 'multi'; options: { id: string; name: string }[]; optional?: boolean; hint?: string };

const SOURCE_KIND: Record<string, string> = { SALES: 'Satışlar', COSTS: 'Maliyetler', BANK: 'Banka', CASH: 'Kasa', RENT: 'Kira', PAYROLL: 'Bordro' };
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const firstOfMonth = () => `${today().slice(0, 8)}01`;

/** Kullanıcı onay penceresinde vazgeçti: hata değildir, form olduğu gibi kalır */
class Cancelled extends Error {}

/** Tek bir kurulum adımının satır içi formu. Başarılı kayıttan sonra alanlar temizlenir, durum yeniden hesaplanır. */
function StepForm({ fields, submitLabel, initial, onSubmit, done }: { fields: FieldDef[]; submitLabel: string; initial?: Record<string, string | string[]>; onSubmit: (v: Record<string, string | string[]>) => Promise<unknown>; done: () => void }) {
  const start = () => ({ ...Object.fromEntries(fields.map((f) => [f.name, f.type === 'multi' ? [] : ''])), ...initial });
  const [v, setV] = useState<Record<string, string | string[]>>(start);
  const [ok, setOk] = useState(false);
  const s = useSubmit(async () => {
    try {
      await onSubmit(v);
    } catch (e) {
      if (e instanceof Cancelled) return;
      throw e;
    }
    setV(start());
    setOk(true);
    done();
  });
  const set = (k: string, x: string | string[]) => {
    setOk(false);
    setV((o) => ({ ...o, [k]: x }));
  };
  const missing = fields.some((f) => !f.optional && (Array.isArray(v[f.name]) ? !(v[f.name] as string[]).length : !String(v[f.name] ?? '').trim()));
  const fieldErr = (name: string) => {
    const d = s.error?.details;
    return Array.isArray(d) ? (d as { field?: string; message: string }[]).find((x) => x.field === name)?.message : undefined;
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void s.run(); }}>
      <div className="grid-2">
        {fields.map((f) => (
          <Field key={f.name} label={f.label} optional={f.optional} hint={f.hint} error={fieldErr(f.name)}>
            {(id) =>
              f.type === 'money' ? <MoneyInput id={id} value={v[f.name] as string} onChange={(x) => set(f.name, x)} /> :
              f.type === 'select' ? (
                <SearchSelect id={id} label={f.label} value={v[f.name] as string} onChange={(x) => set(f.name, x)} options={f.options} />
              ) :
              f.type === 'multi' ? (
                <fieldset id={id} className="dj-checks" aria-label={f.label}>
                  {f.options.map((o) => {
                    const cur = v[f.name] as string[];
                    return (
                      <label key={o.id}>
                        <input type="checkbox" checked={cur.includes(o.id)} onChange={(e) => set(f.name, e.target.checked ? [...cur, o.id] : cur.filter((x) => x !== o.id))} /> {o.name}
                      </label>
                    );
                  })}
                </fieldset>
              ) : (
                <input id={id} type={f.type} value={v[f.name] as string} placeholder={'placeholder' in f ? f.placeholder : undefined} autoComplete={f.type === 'password' ? 'new-password' : 'off'} onChange={(e) => set(f.name, e.target.value)} />
              )
            }
          </Field>
        ))}
      </div>
      {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
      {ok ? <Alert tone="good" title="Kaydedildi">Listeye eklendi. Aynı adımda bir kayıt daha ekleyebilir veya sonraki adıma geçebilirsiniz.</Alert> : null}
      <div className="row"><Button type="submit" variant="primary" busy={s.busy} disabled={missing}>{submitLabel}</Button></div>
    </form>
  );
}

function Step({ n, state, title, count, unit, children, why }: { n: number; state: StepState | undefined; title: string; count: number; unit: string; why: ReactNode; children: ReactNode }) {
  const badge = state === 'done' ? <StatusBadge tone="good">Tamam · {count} {unit}</StatusBadge> : state === 'optional' ? <StatusBadge tone="neutral">İsteğe bağlı</StatusBadge> : <StatusBadge tone="warning">Yapılacak</StatusBadge>;
  return (
    <Card id={`adim-${n}`} title={`${n}. ${title}`} actions={badge}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>{why}</p>
        {children}
      </div>
    </Card>
  );
}

const names = (m: Meta) => m.businesses.map((b) => ({ id: b.id, name: b.name }));

export default function SetupGuidePage() {
  const meta = useMeta();
  const reloadMeta = useMetaReload();
  const status = useApi<Status>('/kurulum/durum');
  const [confirmEl, confirm] = useConfirm();
  const sources = useApi<Source[]>('/veri-kaynaklari');
  const ready = useApi<Readiness>('/kurulum/baslangic');
  const admin = meta.role === 'CENTER_ADMIN';
  const canOpen = meta.permissions.includes('approve');
  const canUsers = meta.permissions.includes('manage_users');
  const st = (k: string) => status.data?.steps.find((s) => s.key === k);
  const refresh = () => { reloadMeta(); void status.reload(); void sources.reload(); void ready.reload(); };
  const noBiz = !meta.businesses.length;
  const needBiz = <Alert tone="info" title="Önce işletme ekleyin">Bu adım bir işletmeye bağlanır. 1. adımda en az bir işletme tanımlayın.</Alert>;
  const readOnly = <p className="muted" style={{ margin: 0 }}>Bu adımı merkez yöneticisi tamamlar. Siz durumunu buradan izleyebilirsiniz.</p>;
  const moneyAccounts = meta.accounts.filter((a) => a.kind === 'CASH' || a.kind === 'BANK').map((a) => ({ id: a.id, name: `${a.name} (${bizName(meta, a.businessId)})` }));

  if (status.error && !status.data) return <ErrorState error={status.error} onRetry={status.reload} />;
  if (!status.data) return <Loading />;
  const d = status.data;
  return (
    <>
      <PageHeader
        title="Kurulum rehberi"
        description="Faaliyetteki işletmenizi sisteme taşımak için adımları sırayla izleyin. Her adımın durumu girdiğiniz gerçek kayıtlardan hesaplanır; hiçbir rakam varsayılmaz."
        actions={<Link className="dj-btn" data-variant={d.ready ? 'primary' : undefined} href="/panel">Panele git</Link>}
      />
      <div className="stack">
        <Card>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <strong>{d.completed} / {d.steps.length} adım tamamlandı</strong>
              <div className="muted">{d.ready ? 'Zorunlu adımlar tamam. Panel ve Patron Özeti artık gerçek verinizi gösterir.' : 'Zorunlu adımlar bitene kadar panelde bazı göstergeler “eksik” görünür.'}</div>
            </div>
            <progress value={d.completed} max={d.steps.length} aria-label="Kurulum ilerlemesi" style={{ minWidth: 160 }} />
          </div>
          <ol className="dj-steps">
            {d.steps.map((s, i) => (
              <li key={s.key}><a href={`#adim-${i + 1}`}>{s.title}</a> <span className="muted">{s.state === 'done' ? '✓ tamam' : s.state === 'optional' ? '· isteğe bağlı' : '· yapılacak'}</span></li>
            ))}
          </ol>
        </Card>

        {ready.error ? <ErrorState error={ready.error} onRetry={ready.reload} /> : ready.data ? <GoLiveChecklist key={ready.data.startDate ?? ''} r={ready.data} onChanged={refresh} /> : <Loading />}

        <Step n={1} state={st('isletmeler')?.state} count={st('isletmeler')?.count ?? 0} unit="işletme" title="İşletmeler"
          why="Her işletme bir yönetim birimidir (ör. kafe işleten firma). Resmî unvan ve vergi kimliği bu adımda istenmez; hukuki eşleme daha sonra ayrıca doğrulanır.">
          {meta.businesses.length ? <p style={{ margin: 0 }}>Tanımlı: {meta.businesses.map((b) => b.name).join(' · ')}</p> : null}
          {admin ? (
            <StepForm submitLabel="İşletmeyi ekle" done={refresh}
              fields={[{ name: 'name', label: 'İşletme adı', type: 'text', placeholder: 'ör. Merkez Kafe İşletmesi' }, { name: 'shortName', label: 'Kısa ad', type: 'text', hint: 'Tablolarda görünür, en çok 30 karakter' }]}
              onSubmit={(v) => api('/isletmeler', { method: 'POST', json: { name: v.name, shortName: v.shortName } })} />
          ) : readOnly}
        </Step>

        <Step n={2} state={st('subeler')?.state} count={st('subeler')?.count ?? 0} unit="şube" title="Şubeler"
          why="Şubesi olmayan işletme için bu adımı atlayabilirsiniz; merkez hareketleri şubesiz kaydedilir. Bir şube bir tarihte yalnız bir işletmeye bağlıdır.">
          {meta.branches.length ? <p style={{ margin: 0 }}>Tanımlı: {meta.branches.map((b) => b.name).join(' · ')}</p> : null}
          {noBiz ? needBiz : admin ? (
            <StepForm submitLabel="Şubeyi ekle" done={refresh} initial={{ validFrom: firstOfMonth() }}
              fields={[
                { name: 'businessId', label: 'Bağlı olduğu işletme', type: 'select', options: names(meta) },
                { name: 'name', label: 'Şube adı', type: 'text' },
                { name: 'code', label: 'Şube kodu', type: 'text', hint: 'Kısa ve benzersiz, ör. KDK-01' },
                { name: 'city', label: 'Şehir', type: 'text', optional: true },
                { name: 'validFrom', label: 'Bağlılık başlangıcı', type: 'date' },
              ]}
              onSubmit={(v) => api('/subeler', { method: 'POST', json: { businessId: v.businessId, name: v.name, code: v.code, city: (v.city as string) || undefined, validFrom: v.validFrom } })} />
          ) : readOnly}
        </Step>

        <Step n={3} state={st('faaliyetler')?.state} count={st('faaliyetler')?.count ?? 0} unit="faaliyet" title="Faaliyet türleri"
          why="Kafe, otopark, kira geliri gibi faaliyetler şubeden bağımsızdır ve aynı işletmede birlikte bulunabilir. Kurulumda dört temel tür hazır gelir; gerekirse yenisini ekleyin.">
          <p style={{ margin: 0 }}>Tanımlı: {meta.activities.map((a) => a.name).join(' · ') || 'yok'}</p>
          {admin ? (
            <StepForm submitLabel="Faaliyeti ekle" done={refresh}
              fields={[{ name: 'name', label: 'Faaliyet adı', type: 'text', placeholder: 'ör. Çiçek satışı' }]}
              onSubmit={(v) => api('/faaliyetler', { method: 'POST', json: { name: v.name } })} />
          ) : readOnly}
        </Step>

        <Step n={4} state={st('hesaplar')?.state} count={st('hesaplar')?.count ?? 0} unit="hesap" title="Banka ve kasa hesapları"
          why="Kullanılabilir nakit bu hesapların toplamıdır. Her banka hesabını ve fiziki kasayı ayrı tanımlayın. Tam hesap numarası saklanmaz; isterseniz son 4 haneyi girin.">
          {moneyAccounts.length ? <p style={{ margin: 0 }}>Tanımlı: {moneyAccounts.map((a) => a.name).join(' · ')}</p> : null}
          {noBiz ? needBiz : admin ? (
            <StepForm submitLabel="Hesabı ekle" done={refresh}
              fields={[
                { name: 'businessId', label: 'İşletme', type: 'select', options: names(meta) },
                { name: 'branchId', label: 'Şube', type: 'select', optional: true, hint: 'Şube kasası için seçin; şube paneli yalnız kendi kasasını kullanır. Merkez hesabında boş bırakın.', options: meta.branches.filter((b) => b.businessId).map((b) => ({ id: b.id, name: `${b.name} (${meta.businesses.find((x) => x.id === b.businessId)?.shortName ?? ''})` })) },
                { name: 'kind', label: 'Hesap türü', type: 'select', options: [{ id: 'BANK', name: 'Banka hesabı' }, { id: 'CASH', name: 'Kasa' }] },
                { name: 'name', label: 'Hesap adı', type: 'text', placeholder: 'ör. Ziraat vadesiz veya Kafe kasası' },
                { name: 'ibanLast4', label: 'IBAN son 4 hane', type: 'text', optional: true },
              ]}
              onSubmit={(v) => api('/hesaplar', { method: 'POST', json: { businessId: v.businessId, branchId: v.branchId || undefined, kind: v.kind, name: v.name, ibanLast4: (v.ibanLast4 as string) || undefined } })} />
          ) : readOnly}
        </Step>

        <Step n={5} state={st('acilis')?.state} count={st('acilis')?.count ?? 0} unit="açılış kaydı" title="Açılış bakiyeleri"
          why="Sisteme geçiş gününde her hesapta bulunan tutarı girin (ör. ayın 1'i itibarıyla banka bakiyesi, kasa sayımı). Açılış bakiyesi gelir sayılmaz. Kayıt kesinleşir; hata olursa ters kayıtla düzeltilir.">
          {!moneyAccounts.length ? <Alert tone="info" title="Önce hesap ekleyin">Açılış bakiyesi bir banka veya kasa hesabına girilir (4. adım).</Alert> : canOpen ? (
            <StepForm key={ready.data?.startDate ?? ''} submitLabel="Açılış bakiyesini kaydet" done={refresh} initial={{ date: ready.data?.startDate ?? firstOfMonth() }}
              fields={[
                { name: 'accountId', label: 'Hesap', type: 'select', options: moneyAccounts },
                { name: 'date', label: 'Açılış tarihi', type: 'date' },
                { name: 'amount', label: 'Tutar', type: 'money', hint: 'Bankada o gün görünen bakiye veya kasa sayımı' },
              ]}
              onSubmit={async (v) => {
                const acc = meta.accounts.find((a) => a.id === v.accountId)!;
                const ok = await confirm({ title: 'Açılış bakiyesini kaydet', confirmLabel: 'Açılış bakiyesini kaydet', message: <p style={{ margin: 0 }}><strong>{acc.name}</strong> hesabına <strong>{v.date as string}</strong> tarihli <strong>{v.amount as string} ₺</strong> açılış bakiyesi kesin kayıt olarak işlenecek. Açılış bakiyesi gelir sayılmaz.</p>, undo: 'Kesinleşen kayıt silinmez. Tutar yanlışsa hareket ayrıntısından gerekçeli ters kayıtla düzeltip doğrusunu yeniden girin.' });
                if (!ok) throw new Cancelled();
                return api('/hareketler', { method: 'POST', json: { type: 'OPENING', idempotencyKey: newKey(), businessId: acc.businessId, accountId: acc.id, date: v.date, amount: normalizeAmount(v.amount as string) } });
              }} />
          ) : <p className="muted" style={{ margin: 0 }}>Açılış bakiyesi onay izni gerektirir. Merkez yöneticisinden isteyin.</p>}
        </Step>

        <OpeningItemsCard startDate={ready.data?.startDate ?? null} onChanged={refresh} />

        <Step n={6} state={st('kira')?.state} count={st('kira')?.count ?? 0} unit="sözleşme" title="Kira sözleşmeleri"
          why="Kiraya verdiğiniz taşınmaz varsa sözleşmeyi girin: her ay gelir tahakkuk eder, tahsil edilmeyen kısım alacak olarak izlenir. Ödediğiniz işyeri kirası buraya değil gider olarak girilir.">
          {noBiz ? needBiz : admin ? (
            <StepForm submitLabel="Sözleşmeyi ekle" done={refresh} initial={{ dueDay: '5', startDate: firstOfMonth(), activityId: meta.activities.find((a) => a.code === 'RENTAL')?.id ?? '' }}
              fields={[
                { name: 'businessId', label: 'Kiraya veren işletme', type: 'select', options: names(meta) },
                { name: 'propertyName', label: 'Taşınmaz', type: 'text', placeholder: 'ör. Zemin kat dükkân' },
                { name: 'lesseeName', label: 'Kiracı', type: 'text' },
                { name: 'activityId', label: 'Faaliyet', type: 'select', options: meta.activities.map((a) => ({ id: a.id, name: a.name })) },
                { name: 'monthlyRent', label: 'Aylık kira', type: 'money' },
                { name: 'dueDay', label: 'Vade günü', type: 'number', hint: 'Ayın 1–28. günü' },
                { name: 'startDate', label: 'Başlangıç', type: 'date' },
                { name: 'endDate', label: 'Bitiş', type: 'date', optional: true },
              ]}
              onSubmit={(v) => api('/kira-sozlesmeleri', { method: 'POST', json: { businessId: v.businessId, propertyName: v.propertyName, lesseeName: v.lesseeName, activityId: v.activityId, monthlyRent: normalizeAmount(v.monthlyRent as string), dueDay: Number(v.dueDay), startDate: v.startDate, endDate: (v.endDate as string) || undefined } })} />
          ) : readOnly}
        </Step>

        <Step n={7} state={st('aktarim')?.state} count={st('aktarim')?.count ?? 0} unit="aktarım" title="İlk veri aktarımı"
          why="Açılış tarihinden bugüne kadarki banka hareketlerini, satış ve gider listelerini Luca, Genresman veya bankadan CSV/XLSX olarak alın ve yükleyin. Sistem sütunları önerir, ön izleme gösterir, hatalı satırları raporlar; aynı dosya ikinci kez yüklenirse mükerrer kayıt oluşmaz.">
          <ol style={{ margin: 0, paddingLeft: 20 }}>
            <li>Kaynak programdan açılış tarihinden itibaren dışa aktarım alın.</li>
            <li>Veri aktarımı ekranında dosyayı seçin, sütun eşleştirmesini kontrol edin.</li>
            <li>Ön izlemeyi inceleyin, hatalı satırları düzeltin, aktarımı onaylayın.</li>
          </ol>
          <div className="row">
            <Link className="dj-btn" data-variant="primary" href="/aktarim">Dosya aktarımına git</Link>
            <a className="dj-btn" href="/ornek/banka-ekstresi-sentetik.csv" download>Örnek dosyayı indir</a>
          </div>
        </Step>

        <Step n={8} state={st('kaynaklar')?.state} count={st('kaynaklar')?.count ?? 0} unit="kaynak" title="Veri kaynakları ve güncellik"
          why="Hangi verinin hangi güne kadar eksiksiz girildiğini beyan edin (ör. maliyetler 30 Kasım'a kadar Luca'dan aktarıldı). Beyan edilmeyen dönemde kâr kesinleşmiş gösterilmez; her beyan değişikliği kayıt altına alınır.">
          {sources.data?.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>İşletme</th><th>Veri</th><th>Kaynak</th><th>Tam olduğu son gün</th></tr></thead>
                <tbody>{sources.data.map((s) => <tr key={s.id}><td>{bizName(meta, s.businessId)}</td><td>{SOURCE_KIND[s.kind] ?? s.kind}</td><td>{s.name}</td><td>{date(s.coveredThrough)}</td></tr>)}</tbody>
              </table>
            </div>
          ) : null}
          {noBiz ? needBiz : admin ? (
            <StepForm submitLabel="Beyanı kaydet" done={refresh}
              fields={[
                { name: 'businessId', label: 'İşletme', type: 'select', options: names(meta) },
                { name: 'kind', label: 'Veri türü', type: 'select', options: Object.entries(SOURCE_KIND).map(([id, name]) => ({ id, name })) },
                { name: 'name', label: 'Kaynak adı', type: 'text', placeholder: 'ör. Luca, Genresman, Ziraat ekstresi' },
                { name: 'coveredThrough', label: 'Bu güne kadar eksiksiz', type: 'date', hint: 'Gelecek tarih girilemez' },
              ]}
              onSubmit={(v) => api('/veri-kaynaklari', { method: 'POST', json: { businessId: v.businessId, kind: v.kind, name: v.name, coveredThrough: v.coveredThrough } })} />
          ) : readOnly}
        </Step>

        <Step n={9} state={st('ekip')?.state} count={st('ekip')?.count ?? 0} unit="hesap" title="Ekip ve patron hesapları"
          why="Finans çalışanları atandıkları işletmelerde giriş ve aktarım yapar. Patron yalnız izin verilen işletmelerin toplu özetini görür; satır ayrıntısı, isim ve belge göremez. Ortak parola kullanmayın; geçici parolayı kişiye güvenli yoldan iletin.">
          {noBiz ? needBiz : canUsers ? (
            <StepForm submitLabel="Hesabı aç" done={refresh}
              fields={[
                { name: 'role', label: 'Rol', type: 'select', options: [{ id: 'FINANCE_STAFF', name: 'Finans çalışanı' }, { id: 'OWNER', name: 'Patron (yalnız özet)' }] },
                { name: 'name', label: 'Ad soyad', type: 'text' },
                { name: 'email', label: 'E-posta', type: 'email' },
                { name: 'password', label: 'Geçici parola', type: 'password', hint: 'En az 10 karakter' },
                { name: 'scopes', label: 'Görebileceği işletmeler', type: 'multi', options: names(meta), hint: 'Kapsamı seçilmeyen hesap kapalı kalır' },
              ]}
              onSubmit={(v) => api('/kullanicilar', { method: 'POST', json: { role: v.role, name: v.name, email: v.email, password: v.password, permissions: v.role === 'FINANCE_STAFF' ? ['import'] : [], scopes: (v.scopes as string[]).map((businessId) => ({ businessId })) } })} />
          ) : <p className="muted" style={{ margin: 0 }}>Hesap açmak kullanıcı yönetimi izni gerektirir.</p>}
        </Step>
      </div>
    {confirmEl}
    </>
  );
}
