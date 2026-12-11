'use client';
import { Field, SelectOptions } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

export interface ScopeValue {
  businessId: string;
  branchId: string;
  activityId: string;
}

/** İşletme → şube → faaliyet filtreleri. Seçenekler yalnız kullanıcının kapsamından gelir. */
export function ScopeFilters({ value, onChange, withUnbranched = true }: { value: ScopeValue; onChange: (v: ScopeValue) => void; withUnbranched?: boolean }) {
  const meta = useMeta();
  const branches = meta.branches.filter((b) => !value.businessId || b.businessId === value.businessId);
  return (
    <>
      <Field label="İşletme">
        {(id) => (
          <select id={id} value={value.businessId} onChange={(e) => onChange({ ...value, businessId: e.target.value, branchId: '' })}>
            <SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" />
          </select>
        )}
      </Field>
      <Field label="Şube">
        {(id) => (
          <select id={id} value={value.branchId} onChange={(e) => onChange({ ...value, branchId: e.target.value })}>
            <option value="">Tüm şubeler</option>
            {withUnbranched ? <option value="none">Şubesiz (merkez ve dağıtılmamış)</option> : null}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Faaliyet">
        {(id) => (
          <select id={id} value={value.activityId} onChange={(e) => onChange({ ...value, activityId: e.target.value })}>
            <SelectOptions items={meta.activities} placeholder="Tüm faaliyetler" />
          </select>
        )}
      </Field>
    </>
  );
}

export function scopeQuery(v: ScopeValue): string {
  const p = new URLSearchParams();
  if (v.businessId) p.set('businessId', v.businessId);
  if (v.branchId) p.set('branchId', v.branchId);
  if (v.activityId) p.set('activityId', v.activityId);
  return p.toString();
}
