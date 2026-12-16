'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime, ROLE_LABEL } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, StatusBadge, type Tone } from '@/components/ui';

type StepResult = 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED';
interface Step { key: string; task: string; expected: string; href?: string }
interface Scenario { key: string; title: string; role: string; goal: string; createsRecords: boolean; steps: Step[] }
interface Result { stepKey: string; result: StepResult; durationSec: number | null; helpNeeded: boolean; errorCount: number; clicks: number | null; note: string | null; recordedAt: string }
interface Run { id: string; scenarioKey: string; testerLabel: string; testerRole: string; environment: 'PILOT' | 'TEST' | 'DEMO'; status: string; note: string | null; startedAt: string; finishedAt: string | null; results: Result[] }
interface Metric { scenarioKey: string; runs: number; successPct: number | null; helpPct: number | null; errors: number; avgStepSec: number | null }
interface View { scenarios: Scenario[]; runs: Run[]; metrics: Metric[] }

const RESULT: Record<StepResult, { label: string; tone: Tone }> = { PASS: { label: 'Başardı', tone: 'good' }, FAIL: { label: 'Başaramadı', tone: 'critical' }, BLOCKED: { label: 'Engellendi', tone: 'warning' }, SKIPPED: { label: 'Atlandı', tone: 'neutral' } };
const RUN_STATUS: Record<string, { label: string; tone: Tone }> = { IN_PROGRESS: { label: 'Sürüyor', tone: 'info' }, PASSED: { label: 'Başarılı', tone: 'good' }, FAILED: { label: 'Başarısız', tone: 'critical' }, BLOCKED: { label: 'Engellendi', tone: 'warning' }, CANCELLED: { label: 'İptal edildi', tone: 'neutral' } };
const ENV: Record<Run['environment'], string> = { PILOT: 'Pilot (gerçek iş)', TEST: 'Test ortamı', DEMO: 'Tanıtım ortamı' };

/** Ayarlar › Sistem › Kabul testi: gerçek kullanıcıyla adım adım görev testi ve sonuç kaydı */
export default function UatPage() {
  const { data, error, loading, reload } = useApi<View>('/kabul-testi');
  const [starting, setStarting] = useState<Scenario | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const active = data?.runs.filter((r) => r.status === 'IN_PROGRESS') ?? [];
  const current = data?.runs.find((r) => r.id === openRun) ?? active[0];
  return (
    <>
      <PageHeader title="Kullanıcı kabul testi" description="Hedef kullanıcıya gerçekçi bir görev verin, yönlendirmeden izleyin ve her adımın sonucunu kaydedin. Oranlar yalnız girilen kayıtlardan hesaplanır." />
      <ProcedureNote>
        <ul>
          <li>Bu ekran otomatik testlerin yerine geçmez; gerçek kişinin görevi yardımsız tamamlayıp tamamlayamadığını kaydeder.</li>
          <li>Canlı sistemde (pilot) yalnız gerçek iş kaydıyla uygulayın; deneme amaçlı sahte tutar girmeyin. Kayıt oluşturan senaryolar işaretlidir.</li>
          <li>Kişi adı yerine “Şube personeli 1” gibi bir tanım yazın.</li>
          <li>Tüm adımların sonucu girildiğinde testi bitirin: bir adım başarısızsa test “Başarısız”, engellendiyse “Engellendi” olur.</li>
        </ul>
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {current && current.status === 'IN_PROGRESS' ? (
            <RunCard run={current} scenario={data.scenarios.find((s) => s.key === current.scenarioKey)!} others={active.filter((r) => r.id !== current.id)} onSwitch={setOpenRun} onChanged={reload} onFinished={async (m) => { setMsg(m); setOpenRun(null); await reload(); }} />
          ) : null}
          <Card title="Senaryolar" subtitle="Her senaryo bir rol için baştan sona bir iş akışıdır">
            <ul className="dj-int-list">
              {data.scenarios.map((s) => {
                const m = data.metrics.find((x) => x.scenarioKey === s.key);
                return (
                  <li key={s.key} className="dj-int-item">
                    <div className="dj-int-head">
                      <div>
                        <h3 className="dj-int-name">{s.title}</h3>
                        <p className="dj-small muted" style={{ margin: 0 }}>{ROLE_LABEL[s.role] ?? s.role} · {s.steps.length} adım{s.createsRecords ? ' · kayıt oluşturur' : ' · yalnız okuma'}</p>
                      </div>
                      <Button size="sm" variant="primary" onClick={() => setStarting(s)}>Testi başlat</Button>
                    </div>
                    <p className="dj-small" style={{ margin: 0 }}>{s.goal}</p>
                    {m && m.runs ? (
                      <dl className="dj-int-stats">
                        <div><dt>Tamamlanan test</dt><dd className="num">{m.runs}</dd></div>
                        <div><dt>Görev başarısı</dt><dd className="num">{m.successPct === null ? '—' : `%${m.successPct}`}</dd></div>
                        <div><dt>Yardım gereken adım</dt><dd className="num">{m.helpPct === null ? '—' : `%${m.helpPct}`}</dd></div>
                        <div><dt>Toplam hata</dt><dd className="num">{m.errors}</dd></div>
                        <div><dt>Ortalama adım süresi</dt><dd className="num">{m.avgStepSec === null ? '—' : `${m.avgStepSec} sn`}</dd></div>
                      </dl>
                    ) : <p className="dj-small muted" style={{ margin: 0 }}>Henüz tamamlanmış test yok; oran gösterilmez.</p>}
                  </li>
                );
              })}
            </ul>
          </Card>
          <Card title="Test geçmişi" subtitle="Son 50 test">
            {data.runs.length ? (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Başlangıç</th><th>Senaryo</th><th>Test eden</th><th>Ortam</th><th>Sonuç</th><th /></tr></thead>
                  <tbody>
                    {data.runs.map((r) => (
                      <tr key={r.id}>
                        <td>{dateTime(r.startedAt)}</td>
                        <td>{data.scenarios.find((s) => s.key === r.scenarioKey)?.title ?? r.scenarioKey}</td>
                        <td>{r.testerLabel}<br /><span className="dj-small muted">{r.testerRole}</span></td>
                        <td>{ENV[r.environment]}</td>
                        <td><StatusBadge tone={RUN_STATUS[r.status]?.tone ?? 'neutral'}>{RUN_STATUS[r.status]?.label ?? r.status}</StatusBadge></td>
                        <td>{r.status === 'IN_PROGRESS' ? <Button size="sm" onClick={() => setOpenRun(r.id)}>Sonuçları gir</Button> : <RunSummary run={r} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState title="Henüz test yapılmadı" reason="Yukarıdan bir senaryo seçip “Testi başlat” deyin." />}
          </Card>
        </div>
      ) : null}
      <Dialog open={!!starting} onClose={() => setStarting(null)} title={starting ? `Test başlat: ${starting.title}` : ''}>
        {starting ? <StartForm scenario={starting} onDone={async (id) => { setStarting(null); setOpenRun(id); await reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function RunSummary({ run }: { run: Run }) {
  const pass = run.results.filter((r) => r.result === 'PASS').length;
  return <span className="dj-small muted">{pass}/{run.results.length} adım başarılı{run.finishedAt ? ` · ${dateTime(run.finishedAt)}` : ''}</span>;
}

function StartForm({ scenario, onDone }: { scenario: Scenario; onDone: (id: string) => Promise<void> }) {
  const [testerLabel, setLabel] = useState('');
  const [testerRole, setRole] = useState(ROLE_LABEL[scenario.role] ?? scenario.role);
  const [environment, setEnv] = useState<Run['environment']>('PILOT');
  const [note, setNote] = useState('');
  const save = useSubmit(async () => {
    const r = await api<{ id: string }>('/kabul-testi', { method: 'POST', json: { scenarioKey: scenario.key, testerLabel, testerRole, environment, ...(note.trim() ? { note: note.trim() } : {}) } });
    await onDone(r.id);
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p className="dj-small" style={{ margin: 0 }}>{scenario.goal}</p>
      <Field label="Test eden" hint="Kişi adı yazmayın; ör. “Şube personeli 1”.">{(id) => <input id={id} value={testerLabel} onChange={(e) => setLabel(e.target.value)} required minLength={2} maxLength={60} />}</Field>
      <Field label="Rolü">{(id) => <input id={id} value={testerRole} onChange={(e) => setRole(e.target.value)} required minLength={2} maxLength={40} />}</Field>
      <Field label="Ortam">{(id) => <select id={id} value={environment} onChange={(e) => setEnv(e.target.value as Run['environment'])}>{(Object.keys(ENV) as Run['environment'][]).map((k) => <option key={k} value={k}>{ENV[k]}</option>)}</select>}</Field>
      {scenario.createsRecords && environment === 'PILOT' ? <Alert tone="warning" title="Bu senaryo kayıt oluşturur">Canlı sistemde yalnız gerçek iş kaydıyla uygulayın; deneme tutarı girmeyin.</Alert> : null}
      <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />}</Field>
      {save.error ? <Alert tone="critical" title="Başlatılamadı">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy}>Testi başlat</Button></div>
    </form>
  );
}

function RunCard({ run, scenario, others, onSwitch, onChanged, onFinished }: { run: Run; scenario: Scenario; others: Run[]; onSwitch: (id: string) => void; onChanged: () => Promise<void>; onFinished: (m: { tone: Tone; title: string; text?: string }) => Promise<void> }) {
  const done = scenario.steps.filter((s) => run.results.some((r) => r.stepKey === s.key)).length;
  const finish = useSubmit(async (cancel: boolean) => {
    const r = await api<{ status: string }>(`/kabul-testi/${run.id}/bitir`, { method: 'POST', json: { cancel } });
    await onFinished({ tone: RUN_STATUS[r.status]?.tone ?? 'info', title: `Test sonucu: ${RUN_STATUS[r.status]?.label ?? r.status}` });
  });
  return (
    <Card title={`Süren test: ${scenario.title}`} subtitle={`${run.testerLabel} · ${ENV[run.environment]} · ${done}/${scenario.steps.length} adım girildi`}>
      {others.length ? <p className="dj-small">Süren başka test: {others.map((o) => <button key={o.id} className="dj-linklike" onClick={() => onSwitch(o.id)}>{o.testerLabel}</button>)}</p> : null}
      <p className="dj-small muted">Her adımda yalnız sonuç zorunludur; süre, tıklama ve not isteğe bağlıdır.</p>
      <ol className="dj-uat-steps">
        {scenario.steps.map((s) => <StepRow key={s.key} runId={run.id} step={s} result={run.results.find((r) => r.stepKey === s.key)} onSaved={onChanged} />)}
      </ol>
      {finish.error ? <Alert tone="critical" title="Bitirilemedi">{finish.error.message}</Alert> : null}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        <Button variant="primary" busy={finish.busy} disabled={done < scenario.steps.length} onClick={() => void finish.run(false)}>Testi bitir</Button>
        <Button busy={finish.busy} onClick={() => void finish.run(true)}>Testi iptal et</Button>
        {done < scenario.steps.length ? <span className="dj-small muted">Bitirmek için bütün adımların sonucunu girin.</span> : null}
      </div>
    </Card>
  );
}

function StepRow({ runId, step, result, onSaved }: { runId: string; step: Step; result?: Result; onSaved: () => Promise<void> }) {
  const [res, setRes] = useState<StepResult | ''>(result?.result ?? '');
  const [dur, setDur] = useState(result?.durationSec?.toString() ?? '');
  const [help, setHelp] = useState(result?.helpNeeded ?? false);
  const [errs, setErrs] = useState(result?.errorCount?.toString() ?? '0');
  const [clicks, setClicks] = useState(result?.clicks?.toString() ?? '');
  const [note, setNote] = useState(result?.note ?? '');
  const save = useSubmit(async () => {
    await api(`/kabul-testi/${runId}/adim/${step.key}`, { method: 'PUT', json: { result: res, durationSec: dur ? Number(dur) : null, helpNeeded: help, errorCount: Number(errs || 0), clicks: clicks ? Number(clicks) : null, ...(note.trim() ? { note: note.trim() } : {}) } });
    await onSaved();
  });
  const base = `uat-${step.key}`;
  return (
    <li className="dj-uat-step">
      <div className="dj-int-head">
        <div>
          <strong>{step.task}</strong>
          <p className="dj-small muted" style={{ margin: 0 }}>Beklenen: {step.expected}{step.href ? <> · <Link href={step.href}>Ekranı aç</Link></> : null}</p>
        </div>
        {result ? <StatusBadge tone={RESULT[result.result].tone}>{RESULT[result.result].label}</StatusBadge> : <StatusBadge tone="neutral">Girilmedi</StatusBadge>}
      </div>
      <form className="dj-uat-form" onSubmit={(e) => { e.preventDefault(); if (res) void save.run(); }} aria-label={`Adım sonucu: ${step.task}`}>
        <Field label="Sonuç" id={`${base}-r`}>{(id) => <select id={id} value={res} onChange={(e) => setRes(e.target.value as StepResult)} required><option value="">Seçin</option>{(Object.keys(RESULT) as StepResult[]).map((k) => <option key={k} value={k}>{RESULT[k].label}</option>)}</select>}</Field>
        <Field label="Süre (sn)" id={`${base}-d`}>{(id) => <input id={id} inputMode="numeric" pattern="[0-9]*" value={dur} onChange={(e) => setDur(e.target.value.replace(/\D/g, ''))} />}</Field>
        <Field label="Hata sayısı" id={`${base}-e`}>{(id) => <input id={id} inputMode="numeric" pattern="[0-9]*" value={errs} onChange={(e) => setErrs(e.target.value.replace(/\D/g, ''))} />}</Field>
        <Field label="Tıklama" id={`${base}-c`}>{(id) => <input id={id} inputMode="numeric" pattern="[0-9]*" value={clicks} onChange={(e) => setClicks(e.target.value.replace(/\D/g, ''))} />}</Field>
        <label className="dj-check"><input type="checkbox" checked={help} onChange={(e) => setHelp(e.target.checked)} /><span>Yardım istedi</span></label>
        <Field label="Gözlem notu" id={`${base}-n`}>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />}</Field>
        <div className="dj-uat-save"><Button size="sm" type="submit" busy={save.busy} disabled={!res}>{result ? 'Sonucu güncelle' : 'Sonucu kaydet'}</Button></div>
      </form>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
    </li>
  );
}
