'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { BookOpen, Pencil, ShieldCheck, Sparkles } from 'lucide-react';
import { ApiError, get, listAll, patch } from '@/lib/api/client';
import { asNumber, asRecord, pickLocale } from '@/lib/api/json';
import type { Schemas } from '@/lib/api/types';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Switch } from '@/components/ds/controls';
import { Dialog, DialogContent, DialogHeader } from '@/components/ds/dialog';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { useMe } from '@/components/common/me-context';
import { ConflictNotice, LabeledControl, NativeSelect, WriteGuard, useOnline } from '@/features/admin-shared/components';

export type RuleDef = Schemas['RuleDefinitions'];
const KEY = ['admin', 'rule-definitions'] as const;
const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;

interface Param {
  key: string;
  title: string;
  min: number | null;
  max: number | null;
  unit: string;
}
export function paramsOf(r: RuleDef, locale: string): Param[] {
  const props = asRecord(asRecord(r.threshold_schema).properties);
  return Object.entries(props).map(([key, raw]) => {
    const p = asRecord(raw);
    return { key, title: pickLocale(p.title, locale) || key, min: asNumber(p.minimum), max: asNumber(p.maximum), unit: typeof p.unit === 'string' ? p.unit : '' };
  });
}
/** Validates thresholds against the rule's schema; returns error keys per field. */
export function validateThresholds(params: Param[], values: Record<string, string>): Record<string, 'number' | 'min' | 'max'> {
  const out: Record<string, 'number' | 'min' | 'max'> = {};
  for (const p of params) {
    const v = values[p.key] ?? '';
    const n = Number(v);
    if (v.trim() === '' || !Number.isFinite(n)) out[p.key] = 'number';
    else if (p.min !== null && n < p.min) out[p.key] = 'min';
    else if (p.max !== null && n > p.max) out[p.key] = 'max';
  }
  return out;
}

function EditRule({ rule, onClose }: { rule: RuleDef; onClose: () => void }) {
  const t = useTranslations('ruleCatalogAdmin');
  const tc = useTranslations('common');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const params = paramsOf(rule, locale);
  const defaults = asRecord(rule.default_thresholds);
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(params.map((p) => [p.key, String(defaults[p.key] ?? '')])));
  const [severity, setSeverity] = useState(rule.default_severity ?? 'medium');
  const [cooldown, setCooldown] = useState(String(rule.default_cooldown_s ?? 300));
  const [touched, setTouched] = useState(false);
  const [conflict, setConflict] = useState(false);
  const errs = validateThresholds(params, values);
  const cd = Number(cooldown);
  const cdErr = !Number.isInteger(cd) || cd < 0 || cd > 86_400;
  const save = useMutation({
    mutationFn: () =>
      patch('/rule-definitions/{id}', {
        params: { id: rule.id ?? '' },
        headers: { 'If-Match': String(rule.version ?? 1) },
        body: { default_severity: severity, default_cooldown_s: cd, default_thresholds: Object.fromEntries(params.map((p) => [p.key, Number(values[p.key])])) } as never,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast.success(t('saved', { name: pickLocale(rule.name, locale) }));
      onClose();
    },
    onError: (e) => (e instanceof ApiError && e.status === 412 ? setConflict(true) : toast.error(errMsg(e))),
  });
  return (
    <DialogContent size="md">
      <DialogHeader title={t('editTitle', { name: pickLocale(rule.name, locale) })} description={t('editHint')} />
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!Object.keys(errs).length && !cdErr) save.mutate();
        }}
      >
        {conflict ? <ConflictNotice onReload={() => { void qc.invalidateQueries({ queryKey: KEY }); onClose(); }} /> : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <LabeledControl label={t('cols.severity')} htmlFor="rd-sev">
            <NativeSelect id="rd-sev" value={severity} onChange={(e) => setSeverity(e.target.value)}>
              {SEVERITIES.map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}
            </NativeSelect>
          </LabeledControl>
          <Field label={t('cooldown')} hint={t('cooldownHint')} error={touched && cdErr ? t('errors.cooldown') : undefined}>
            {(p) => <Input {...p} type="number" inputMode="numeric" value={cooldown} onChange={(e) => setCooldown(e.target.value)} />}
          </Field>
        </div>
        {params.length ? (
          <fieldset className="grid gap-3">
            <legend className="mb-1 text-sm font-medium">{t('thresholds')}</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {params.map((p) => (
                <Field
                  key={p.key}
                  label={p.unit ? `${p.title} (${t(`units.${p.unit}`)})` : p.title}
                  hint={p.min !== null || p.max !== null ? t('range', { min: p.min ?? '—', max: p.max ?? '—' }) : undefined}
                  error={touched && errs[p.key] ? t(`errors.${errs[p.key]}`, { min: p.min ?? 0, max: p.max ?? 0 }) : undefined}
                >
                  {(fp) => <Input {...fp} type="number" inputMode="decimal" value={values[p.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [p.key]: e.target.value }))} />}
                </Field>
              ))}
            </div>
          </fieldset>
        ) : null}
        <p className="text-xs text-muted-foreground">{t('appliesTo')}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tc('cancel')}</Button>
          <Button type="submit" loading={save.isPending}>{tc('save')}</Button>
        </div>
      </form>
    </DialogContent>
  );
}

interface Row {
  id: string;
  name: string;
  pack: string;
  vertical: string;
  severity: string;
  cooldown: number;
  enabled: boolean;
  version: number;
  flags: string;
  rule: RuleDef;
}

export function RuleCatalogView() {
  const t = useTranslations('ruleCatalogAdmin');
  const f = useFormatter();
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:flags') && online;
  const q = useQuery({ queryKey: KEY, queryFn: () => listAll((cursor) => get('/rule-definitions', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })) });
  const [editing, setEditing] = useState<RuleDef | null>(null);
  const toggle = useMutation({
    mutationFn: ({ rule, enabled }: { rule: RuleDef; enabled: boolean }) => patch('/rule-definitions/{id}', { params: { id: rule.id ?? '' }, headers: { 'If-Match': String(rule.version ?? 1) }, body: { enabled } as never }),
    onMutate: async ({ rule, enabled }) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<RuleDef[]>(KEY);
      qc.setQueryData<RuleDef[]>(KEY, (xs) => xs?.map((x) => (x.id === rule.id ? { ...x, enabled } : x)));
      return { prev };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(KEY, ctx?.prev);
      toast.error(errMsg(e));
    },
    onSuccess: (r) => {
      qc.setQueryData<RuleDef[]>(KEY, (xs) => xs?.map((x) => (x.id === r.id ? r : x)));
      toast.success(r.enabled ? t('enabled', { name: pickLocale(r.name, locale) }) : t('disabled', { name: pickLocale(r.name, locale) }));
    },
  });
  const rows = useMemo<Row[]>(
    () =>
      (q.data ?? []).map((r) => ({
        id: r.id ?? '',
        name: pickLocale(r.name, locale) || (r.id ?? ''),
        pack: r.pack ?? '',
        vertical: r.vertical ?? 'any',
        severity: r.default_severity ?? 'medium',
        cooldown: r.default_cooldown_s ?? 0,
        enabled: r.enabled !== false,
        version: r.version ?? 1,
        flags: [r.requires_consent ? 'consent' : '', r.requires_erp ? 'erp' : '', r.internal ? 'internal' : ''].filter(Boolean).join(' '),
        rule: r,
      })),
    [q.data, locale],
  );
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', { id: 'name', cell: (c) => <span className="grid min-w-52 max-w-md"><span className="font-medium">{c.getValue()}</span><span className="truncate font-mono text-2xs text-faint">{c.row.original.id}</span></span> }),
      h.accessor('pack', { id: 'pack', filterFn: 'inSet', cell: (c) => <Badge size="sm">{c.getValue()}</Badge> }),
      h.accessor('vertical', { id: 'vertical', filterFn: 'inSet', cell: (c) => <span className="text-xs">{t.has(`vertical.${c.getValue()}`) ? t(`vertical.${c.getValue()}`) : c.getValue()}</span> }),
      h.accessor('severity', { id: 'severity', filterFn: 'inSet', cell: (c) => <SeverityBadge severity={c.getValue()} size="sm" /> }),
      h.accessor('cooldown', { id: 'cooldown', cell: (c) => <span className="tabular">{t('minutes', { n: Math.round(c.getValue() / 60) })}</span> }),
      h.accessor('flags', { id: 'flags', cell: (c) => <span className="flex flex-wrap gap-1">{c.getValue().split(' ').filter(Boolean).map((x) => <Badge key={x} size="sm" tone={x === 'consent' ? 'warning' : 'neutral'}>{t(`tags.${x}`)}</Badge>)}</span> }),
      h.accessor('version', { id: 'version', cell: (c) => <span className="tabular text-xs text-muted-foreground">v{c.getValue()}</span> }),
      h.accessor('enabled', {
        id: 'enabled',
        filterFn: 'inSet',
        cell: (c) => (
          <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
            <Switch checked={c.getValue()} disabled={!canWrite} onCheckedChange={(v) => toggle.mutate({ rule: c.row.original.rule, enabled: v })} aria-label={t('toggle', { name: c.row.original.name })} />
            <IconButton size="sm" variant="ghost" disabled={!canWrite} label={t('edit', { name: c.row.original.name })} onClick={() => setEditing(c.row.original.rule)}><Pencil aria-hidden /></IconButton>
          </span>
        ),
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [h, t, canWrite],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: t('cols.name'), pinned: true },
    pack: { label: t('cols.pack') },
    vertical: { label: t('cols.vertical') },
    severity: { label: t('cols.severity') },
    cooldown: { label: t('cols.cooldown'), align: 'end' },
    flags: { label: t('cols.flags') },
    version: { label: t('cols.version') },
    enabled: { label: t('cols.enabled'), csv: (r) => (r.enabled ? 'on' : 'off') },
  };
  const packs = [...new Set(rows.map((r) => r.pack))].filter(Boolean);
  return (
    <div data-testid="rule-catalog">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <WriteGuard canWrite={can('admin:flags')} className="mb-4" />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.rules')} icon={<BookOpen />} loading={q.isPending} value={f.number(rows.length)} hint={t('stats.rulesHint', { n: packs.length })} />
        <Stat label={t('stats.enabled')} icon={<Sparkles />} loading={q.isPending} value={f.number(rows.filter((r) => r.enabled).length)} hint={t('stats.enabledHint')} />
        <Stat label={t('stats.consent')} icon={<ShieldCheck />} loading={q.isPending} value={f.number(rows.filter((r) => r.flags.includes('consent')).length)} hint={t('stats.consentHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="rc"
          defaultSort="name"
          pageSize={25}
          csvName="watchman-rule-catalog"
          searchPlaceholder={t('search')}
          loading={q.isPending}
          error={q.error}
          onRetry={() => void q.refetch()}
          emptyTitle={t('empty')}
          onRowClick={canWrite ? (r) => setEditing(r.rule) : undefined}
          facets={[
            { columnId: 'pack', label: t('cols.pack'), options: packs.map((p) => ({ value: p, label: p })) },
            { columnId: 'severity', label: t('cols.severity'), options: SEVERITIES.map((s) => ({ value: s, label: t(`severity.${s}`) })) },
            { columnId: 'enabled', label: t('cols.enabled'), options: [{ value: 'true', label: t('on') }, { value: 'false', label: t('off') }] },
          ]}
        />
      </Card>
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        {editing ? <EditRule key={editing.id} rule={editing} onClose={() => setEditing(null)} /> : null}
      </Dialog>
    </div>
  );
}
