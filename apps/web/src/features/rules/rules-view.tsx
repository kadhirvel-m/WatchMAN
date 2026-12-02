'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Settings2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { Page, RuleConfig, RuleDefinition } from '@/lib/api/types';
import { useSites } from '@/lib/api/hooks';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { SeverityBadge } from '@/components/common/badges';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useMe } from '@/components/common/me-context';
import { localized } from '@/lib/utils';
import { RuleConfigDialog } from './rule-config-dialog';

export function RulesView() {
  const t = useTranslations('rules');
  const locale = useLocale();
  const { can, activeTenant } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sites = useSites();
  const [siteId, setSiteId] = useState('');
  const site = siteId || sites.data?.[0]?.id || '';
  const defs = useQuery({ queryKey: ['rule-definitions'], queryFn: () => api.ruleDefinitions(), select: (p) => p.items, staleTime: 5 * 60_000 });
  const configs = useQuery({ queryKey: ['rule-configs', site], queryFn: () => api.ruleConfigs({ site_id: site }), select: (p) => p.items, enabled: Boolean(site) });
  const [editing, setEditing] = useState<{ def: RuleDefinition; config: RuleConfig | null } | null>(null);
  const canWrite = can('rules:write');

  const toggle = useMutation({
    mutationFn: (c: RuleConfig) => api.updateRuleConfig(c.id ?? '', { enabled: !c.enabled }, c.version),
    onMutate: async (c) => {
      await qc.cancelQueries({ queryKey: ['rule-configs', site] });
      const prev = qc.getQueryData<Page<RuleConfig>>(['rule-configs', site]);
      if (prev) qc.setQueryData<Page<RuleConfig>>(['rule-configs', site], { ...prev, items: prev.items.map((x) => (x.id === c.id ? { ...x, enabled: !c.enabled } : x)) });
      return { prev };
    },
    onError: (e, _c, ctx) => {
      qc.setQueryData(['rule-configs', site], ctx?.prev);
      toast.error(errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['rule-configs', site] }),
  });

  const grouped = useMemo(() => {
    const vertical = activeTenant?.vertical;
    const list = (defs.data ?? []).filter((d) => d.vertical === 'platform' || !vertical || d.vertical === vertical);
    return list.reduce<Record<string, RuleDefinition[]>>((acc, d) => {
      (acc[d.pack ?? 'other'] ??= []).push(d);
      return acc;
    }, {});
  }, [defs.data, activeTenant?.vertical]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid max-w-xs gap-1">
        <Label htmlFor="rule-site">{t('site')}</Label>
        <Select id="rule-site" value={site} onChange={(e) => setSiteId(e.target.value)}>
          {sites.data?.map((s) => <option key={s.id} value={s.id ?? ''}>{s.name}</option>)}
        </Select>
      </div>
      <QueryView query={defs} rows={6}>
        {() => (
          <div className="grid gap-6">
            {Object.entries(grouped).map(([pack, list]) => (
              <section key={pack} aria-labelledby={`pack-${pack}`}>
                <h2 id={`pack-${pack}`} className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  {t.has(`packs.${pack.replace('.', '_')}`) ? t(`packs.${pack.replace('.', '_')}`) : pack}
                </h2>
                <ul className="grid gap-2">
                  {list.map((d) => {
                    // Site-wide config first, else the first camera-scoped one.
                    const cfg = configs.data?.find((c) => c.rule_id === d.id && !c.camera_id) ?? configs.data?.find((c) => c.rule_id === d.id) ?? null;
                    return (
                      <li key={d.id} className="flex flex-col gap-3 rounded-lg border bg-surface p-3 shadow-card sm:flex-row sm:items-center">
                        <div className="grid min-w-0 flex-1 gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{localized(d.name, locale)}</span>
                            <SeverityBadge severity={cfg?.severity ?? d.default_severity} />
                            {d.phase !== 'v1' ? <Badge tone="info">{t('beta', { phase: d.phase ?? '' })}</Badge> : null}
                            {cfg ? <span className="tabular text-xs text-muted-foreground">v{cfg.version}</span> : null}
                          </div>
                          <p className="text-sm text-muted-foreground">{localized(d.description, locale)}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          {cfg ? (
                            <div className="flex items-center gap-2">
                              <Switch id={`en-${d.id}`} checked={Boolean(cfg.enabled)} disabled={!canWrite} onCheckedChange={() => toggle.mutate(cfg)} aria-label={t('enableRule', { name: localized(d.name, locale) })} />
                              <span className="text-sm">{cfg.enabled ? t('on') : t('off')}</span>
                            </div>
                          ) : (
                            <span className="text-sm text-muted-foreground">{t('notConfigured')}</span>
                          )}
                          {canWrite || cfg ? (
                            <Button size="sm" variant="outline" onClick={() => setEditing({ def: d, config: cfg })}>
                              <Settings2 aria-hidden /> {cfg ? t('configure') : t('setUp')}
                            </Button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </QueryView>
      {editing ? <RuleConfigDialog def={editing.def} config={editing.config} siteId={site} canWrite={canWrite} onClose={() => setEditing(null)} /> : null}
    </>
  );
}
