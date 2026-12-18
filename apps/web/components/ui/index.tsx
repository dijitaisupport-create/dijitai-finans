'use client';
/**
 * Dijitai ortak UI bileşenleri (v0.1). Ekranlar yalnız bunları kullanır; ekran bazında kopya bileşen yazılmaz.
 */
import Link from 'next/link';
import { ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { pct, tl } from '@/lib/format';

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="dj-header">
      <div>
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </header>
  );
}

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; busy?: boolean };
export function Button({ variant = 'secondary', size = 'md', busy, children, disabled, ...rest }: BtnProps) {
  return (
    <button className="dj-btn" data-variant={variant} data-size={size} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <span className="dj-spinner" aria-hidden /> : null}
      {children}
    </button>
  );
}

export function Card({ title, subtitle, children, actions, id, className }: { title?: string; subtitle?: ReactNode; children: ReactNode; actions?: ReactNode; id?: string; className?: string }) {
  // Başlık kimliği boşluksuz olmalı (aria-labelledby boşlukla ayrılmış kimlik listesidir)
  const auto = useId();
  const hid = `${id ?? auto}-h`;
  return (
    <section className={className ? `dj-card ${className}` : 'dj-card'} aria-labelledby={title ? hid : undefined} id={id}>
      {title ? (
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--dj-space-3)', alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <h2 id={hid} style={{ fontSize: 'var(--dj-text-lg)' }}>{title}</h2>
          {actions}
        </div>
      ) : null}
      {subtitle ? <p className="dj-card-sub">{subtitle}</p> : null}
      {children}
    </section>
  );
}

export function Field({ label, optional, required, hint, error, children, id }: { label: string; optional?: boolean; required?: boolean; hint?: string; error?: string; children: (id: string) => ReactNode; id?: string }) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <div className="dj-field" data-invalid={!!error || undefined}>
      <label htmlFor={fid}>
        {label} {optional ? <span className="dj-opt">(isteğe bağlı)</span> : required ? <span className="dj-opt">(zorunlu)</span> : null}
      </label>
      {children(fid)}
      {hint && !error ? <span className="dj-hint" id={`${fid}-hint`}>{hint}</span> : null}
      {error ? <span className="dj-error" role="alert">{error}</span> : null}
    </div>
  );
}

export function MoneyInput({ id, value, onChange, required, name, label }: { id: string; value: string; onChange: (v: string) => void; required?: boolean; name?: string; label?: string }) {
  return (
    <div className="dj-input-unit">
      <input id={id} name={name} aria-label={label} inputMode="decimal" autoComplete="off" placeholder="0,00" value={value} required={required} onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-hint`} />
      <span aria-hidden>₺</span>
    </div>
  );
}

/** "1.234,56" → "1234.56" (sunucu ayrıca doğrular) */
export function normalizeAmount(v: string): string {
  const s = v.trim().replace(/\s|₺/g, '');
  if (s.includes(',')) return s.replace(/\./g, '').replace(',', '.');
  // tr-TR binlik ayırıcı: "25.000" ve "1.250.000" yirmi beş bin / bir milyon iki yüz elli bindir (25,00 değil)
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return s.replace(/\./g, '');
  return s;
}

export type Tone = 'good' | 'warning' | 'critical' | 'info' | 'neutral';
const ICON: Record<Tone, string> = { good: '✓', warning: '!', critical: '✕', info: 'i', neutral: '•' };
export function StatusBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="dj-badge" data-tone={tone}>
      <span aria-hidden>{ICON[tone]}</span>
      {children}
    </span>
  );
}

export function MetricStatus({ status, note }: { status: string; note?: string | null }) {
  if (status === 'final') return <StatusBadge tone="good">Kesin</StatusBadge>;
  if (status === 'provisional') return <span title={note ?? undefined}><StatusBadge tone="warning">Geçici</StatusBadge></span>;
  return <StatusBadge tone="critical">Eksik</StatusBadge>;
}

export function Alert({ tone = 'info', title, children, action }: { tone?: Tone; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="dj-alert" data-tone={tone} role={tone === 'critical' ? 'alert' : 'status'}>
      <span aria-hidden style={{ fontWeight: 700 }}>{ICON[tone]}</span>
      <div style={{ flex: 1 }}>
        <strong>{title}</strong>
        {children ? <p>{children}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: ApiError | null; onRetry?: () => void }) {
  if (!error) return null;
  const title = error.status === 403 ? 'Bu bilgi için yetkiniz yok' : error.status === 0 ? 'Bağlantı sorunu' : 'İşlem tamamlanamadı';
  const details = Array.isArray(error.details) ? (error.details as { field?: string; message: string }[]).map((d) => d.message).join(' · ') : null;
  return (
    <Alert tone="critical" title={title} action={onRetry ? <Button size="sm" onClick={onRetry}>Tekrar dene</Button> : undefined}>
      {error.message}
      {details ? ` (${details})` : ''}
    </Alert>
  );
}

export function Loading({ label = 'Yükleniyor…' }: { label?: string }) {
  return (
    <div className="dj-loading" role="status" aria-live="polite">
      <span className="dj-spinner" aria-hidden />
      {label}
    </div>
  );
}

export function EmptyState({ title, reason, action }: { title: string; reason: string; action?: ReactNode }) {
  return (
    <div className="dj-empty">
      <strong>{title}</strong>
      <p>{reason}</p>
      {action}
    </div>
  );
}

export function Money({ value, sign }: { value: string | number | null | undefined; sign?: boolean }) {
  const neg = value !== null && value !== undefined && Number(value) < 0;
  return <span className={neg ? 'dj-neg' : undefined}>{tl(value, { sign })}</span>;
}

export interface KpiData {
  current: string | null;
  previous?: string | null;
  difference?: string;
  percent: string | null;
  status: string;
  measure: string;
  note?: string | null;
}

/** Gösterge kartı: değer, ölçü türü (dönem toplamı/anlık bakiye), karşılaştırma, durum ve kaynak bağlantısı */
export function KpiTile({ label, kpi, previousLabel, href, size, upIsGood = true }: { label: string; kpi: KpiData; previousLabel?: string; href?: string; size?: 'lg'; upIsGood?: boolean }) {
  const p = pct(kpi.percent);
  const dir = kpi.percent === null ? 0 : Math.sign(Number(kpi.percent));
  const good = dir === 0 ? null : (dir > 0) === upIsGood;
  return (
    <div className="dj-kpi" data-size={size} data-status={kpi.status}>
      <div className="dj-kpi-label">
        <span>{label}</span>
        {kpi.status !== 'final' ? <MetricStatus status={kpi.status} note={kpi.note} /> : null}
      </div>
      <div className="dj-kpi-value num" style={{ textAlign: 'left' }}>
        <Money value={kpi.current} />
      </div>
      <div className="dj-kpi-meta">{kpi.measure === 'point_balance' ? 'Anlık bakiye (dönem sonu)' : 'Dönem toplamı'}</div>
      {kpi.previous !== undefined && kpi.previous !== null ? (
        <div className="dj-kpi-delta">
          {previousLabel ?? 'Önceki'}: {tl(kpi.previous)}{' '}
          {p ? (
            <strong style={{ color: good === null ? undefined : good ? 'var(--dj-good)' : 'var(--dj-critical)' }}>
              <span aria-hidden>{dir > 0 ? '▲' : '▼'}</span> {p}
            </strong>
          ) : kpi.current !== null && Number(kpi.previous) === 0 ? (
            <span className="muted">(önceki 0: yüzde hesaplanmaz)</span>
          ) : null}
        </div>
      ) : null}
      {kpi.note && kpi.status !== 'final' ? <div className="dj-kpi-meta">{kpi.note}</div> : null}
      {href && kpi.status !== 'missing' ? <Link className="dj-kpi-link" href={href}>Kaynak kayıtları gör →</Link> : null}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="dj-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Erişilebilir modal: native <dialog>, Esc ile kapanır, odak içeride kalır */
export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Sayfada birden çok pencere olabilir: başlık kimliği her pencereye özgü olmalı (erişilebilir ad doğru pencereye bağlanır)
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dj-dialog" onClose={onClose} aria-labelledby={titleId}>
      <div className="dj-dialog-body">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <h2 id={titleId}>{title}</h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Pencereyi kapat">✕</Button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function SelectOptions({ items, placeholder }: { items: { id: string; name: string }[]; placeholder?: string }) {
  return (
    <>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </>
  );
}

/** Türkçe küçük harf + çok kelimeli eşleşme: her kelime seçenek adında geçmeli */
export function trMatch(text: string, query: string): boolean {
  const t = text.toLocaleLowerCase('tr-TR');
  return query.toLocaleLowerCase('tr-TR').split(/\s+/).filter(Boolean).every((w) => t.includes(w));
}

/**
 * Seçici: 10 ve üzeri seçenekte arama kutusu açılır (Dijitai ortak kalıbı).
 * Seçili değer süzgeçte kaybolmaz; eşleşme yoksa sonraki adım yazılır.
 */
export function SearchSelect({ id, value, onChange, options, placeholder = 'Seçin', label, combobox, recent }: { id: string; value: string; onChange: (v: string) => void; options: { id: string; name: string }[]; placeholder?: string; label?: string; combobox?: boolean; recent?: string[] }) {
  if (combobox) return <Combobox id={id} value={value} onChange={onChange} options={options} placeholder={placeholder} recent={recent} label={label} />;
  return <SearchSelectNative id={id} value={value} onChange={onChange} options={options} placeholder={placeholder} label={label} />;
}

/**
 * Arama destekli tek seçici (Paket 09; telefon öncelikli): tek kutu, yazdıkça süzülür, liste kutunun altında açılır.
 * Klavye: ↓/↑ gezin, Enter seç, Esc kapat. "Son kullanılanlar" (recent) üstte. Erişilebilir combobox kalıbı (ARIA 1.2).
 */
export function Combobox({ id, value, onChange, options, placeholder = 'Seçin', recent, label }: { id: string; value: string; onChange: (v: string) => void; options: { id: string; name: string }[]; placeholder?: string; recent?: string[]; /** Görünür etiket (Field) yoksa erişilebilir ad */ label?: string }) {
  const listId = `${id}-liste`;
  const selected = options.find((o) => o.id === value) ?? null;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const items = useMemo(() => {
    if (q.trim()) return options.filter((o) => trMatch(o.name, q)).map((o) => ({ ...o, group: '' }));
    const rec = (recent ?? []).map((r) => options.find((o) => o.id === r)).filter((o): o is { id: string; name: string } => !!o).slice(0, 3);
    return [...rec.map((o) => ({ ...o, group: 'Son kullanılanlar' })), ...options.filter((o) => !rec.includes(o)).map((o, i) => ({ ...o, group: rec.length && i === 0 ? 'Tümü' : '' }))];
  }, [options, q, recent]);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) { setOpen(false); setQ(''); } };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(`${id}-o${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open, id]);
  const pick = (o: { id: string }) => { onChange(o.id); setOpen(false); setQ(''); input.current?.focus(); };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && open) { e.preventDefault(); if (items[active]) pick(items[active]); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setQ(''); }
  };
  return (
    <div className="dj-combobox" ref={box}>
      <div className="dj-combobox-control">
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && items[active] ? `${id}-o${active}` : undefined}
          autoComplete="off"
          value={open ? q : selected?.name ?? ''}
          placeholder={open && selected ? selected.name : placeholder}
          onChange={(e) => { setQ(e.target.value); setActive(0); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onKeyDown={onKey}
        />
        <span className="dj-combobox-caret" aria-hidden>▾</span>
      </div>
      {open ? (
        <ul className="dj-combobox-list" id={listId} role="listbox" aria-label="Seçenekler">
          {items.length ? items.map((o, i) => (
            <li key={`${o.group}-${o.id}`} id={`${id}-o${i}`} role="option" aria-selected={o.id === value} className={i === active ? 'is-active' : undefined}
              onPointerDown={(e) => e.preventDefault()} onClick={() => pick(o)} onPointerEnter={() => setActive(i)}>
              {o.group ? <span className="dj-combobox-group">{o.group}</span> : null}
              <span>{o.name}</span>{o.id === value ? <span className="dj-combobox-check" aria-hidden>✓</span> : null}
            </li>
          )) : <li className="dj-combobox-empty" role="presentation">“{q}” bulunamadı. Daha kısa yazın veya listeden seçin.</li>}
        </ul>
      ) : null}
    </div>
  );
}

function SearchSelectNative({ id, value, onChange, options, placeholder = 'Seçin', label }: { id: string; value: string; onChange: (v: string) => void; options: { id: string; name: string }[]; placeholder?: string; label?: string }) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => (q.trim() ? options.filter((o) => o.id === value || trMatch(o.name, q)) : options), [options, q, value]);
  const select = (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {shown.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </select>
  );
  if (options.length < 10) return select;
  const matches = shown.filter((o) => o.id !== value || trMatch(o.name, q)).length;
  return (
    <div className="dj-search-select">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ara…" aria-label={`${label ?? 'Seçenek'} içinde ara`} aria-controls={id} />
      {select}
      <span className="dj-hint" aria-live="polite">{q.trim() && !matches ? 'Eşleşme yok; aramayı kısaltın.' : `${q.trim() ? matches : options.length} / ${options.length} seçenek`}</span>
    </div>
  );
}

/** Süreç notu: süreç ekranlarında kısa "nasıl çalışır" açıklaması (kapatılabilir) */
export function ProcedureNote({ title = 'Nasıl çalışır?', children, open }: { title?: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="dj-procedure" open={open}>
      <summary>{title}</summary>
      {children}
    </details>
  );
}

export interface ConfirmOptions {
  title: string;
  /** Ne olacak: kapsam ve sonuç */
  message: ReactNode;
  /** Geri alınabilir mi, nasıl düzeltilir */
  undo: string;
  /** Fiil + nesne, ör. "Dönemi kilitle" */
  confirmLabel: string;
  danger?: boolean;
}

/**
 * Kritik onay (Dijitai ortak kalıbı): sonucu ve geri alma yolunu açıkça yazar, düğme fiil + nesnedir.
 * Kullanım: const [confirmEl, confirm] = useConfirm(); if (await confirm({...})) ...; JSX içinde {confirmEl}
 */
export function useConfirm(): [ReactNode, (o: ConfirmOptions) => Promise<boolean>] {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  const el = (
    <Dialog open={!!state} onClose={() => close(false)} title={state?.title ?? ''}>
      <div>{state?.message}</div>
      <Alert tone="info" title="Geri alma">{state?.undo}</Alert>
      <div className="row">
        <Button variant={state?.danger ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>{state?.confirmLabel}</Button>
        <Button onClick={() => close(false)}>Vazgeç</Button>
      </div>
    </Dialog>
  );
  return [el, confirm];
}
