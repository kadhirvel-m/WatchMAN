'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { SEVERITIES, type NotificationSettings } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { useMe } from '@/components/common/me-context';
import { notificationSchema } from './schema';

const CHANNELS = ['whatsapp', 'sms', 'voice', 'push'] as const;

function SettingsForm({ initial, canWrite }: { initial: NotificationSettings; canWrite: boolean }) {
  const t = useTranslations('notifications');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const ts = useTranslations('severity');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const form = useForm<NotificationSettings>({ resolver: zodResolver(notificationSchema) as never, defaultValues: initial });
  const levels = useFieldArray({ control: form.control, name: 'escalation' });
  const e = form.formState.errors;
  const recipients = useWatch({ control: form.control, name: 'recipients' });
  const quiet = useWatch({ control: form.control, name: 'quiet_hours.enabled' });
  const save = useMutation({
    mutationFn: api.saveNotificationSettings,
    onSuccess: (s) => {
      qc.setQueryData(['notification-settings'], s);
      form.reset(s);
      toast.success(t('saved'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  return (
    <form noValidate onSubmit={form.handleSubmit((v) => save.mutate({ ...v, escalation: v.escalation.map((l, i) => ({ ...l, level: i + 1 })) }))} className="grid gap-5">
      <fieldset disabled={!canWrite} className="grid gap-5">
        <Card>
          <CardHeader><div><CardTitle>{t('recipients')}</CardTitle><CardDescription>{t('recipientsHint')}</CardDescription></div></CardHeader>
          <CardContent>
            <Table label={t('recipients')}>
              <THead><TR><TH>{t('name')}</TH>{CHANNELS.map((c) => <TH key={c}>{tc(`channels.${c}`)}</TH>)}<TH>{t('language')}</TH><TH>{t('whatsappOptIn')}</TH></TR></THead>
              <TBody>
                {recipients.map((r, i) => (
                  <TR key={r.user_id}>
                    <TD className="font-medium">{r.name}{r.phone_last4 ? <span className="tabular block text-xs text-muted-foreground">••••{r.phone_last4}</span> : null}</TD>
                    {CHANNELS.map((c) => (
                      <TD key={c}>
                        <Controller
                          control={form.control}
                          name={`recipients.${i}.channels`}
                          render={({ field }) => (
                            <Checkbox
                              aria-label={t('channelFor', { channel: tc(`channels.${c}`), name: r.name })}
                              checked={field.value.includes(c)}
                              disabled={c === 'whatsapp' && (!r.whatsapp_opt_in || r.opted_out)}
                              onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, c] : field.value.filter((x) => x !== c))}
                            />
                          )}
                        />
                      </TD>
                    ))}
                    <TD>
                      <Select aria-label={t('languageFor', { name: r.name })} {...form.register(`recipients.${i}.locale`)} className="h-9 w-28">
                        <option value="ta">தமிழ்</option>
                        <option value="en">English</option>
                      </Select>
                    </TD>
                    <TD>
                      {r.opted_out ? <Badge tone="danger">{t('optedOut')}</Badge> : r.whatsapp_opt_in ? <Badge tone="success">{t('optedIn')}</Badge> : <Badge tone="warning">{t('pendingOptIn')}</Badge>}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            {e.recipients ? <p role="alert" className="mt-2 text-xs text-destructive">{tv('channels')}</p> : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div><CardTitle>{t('escalation')}</CardTitle><CardDescription>{t('escalationHint')}</CardDescription></div>
            {canWrite ? (
              <Button size="sm" variant="outline" disabled={levels.fields.length >= 5} onClick={() => levels.append({ level: levels.fields.length + 1, after_s: (form.getValues('escalation').at(-1)?.after_s ?? 0) + 120, user_ids: [] })}>
                <Plus aria-hidden /> {t('addLevel')}
              </Button>
            ) : null}
          </CardHeader>
          <CardContent>
            <ol className="grid gap-3">
              {levels.fields.map((lvl, i) => {
                const le = e.escalation?.[i];
                return (
                  <li key={lvl.id} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[auto_10rem_1fr_auto] sm:items-start">
                    <span className="tabular grid size-8 place-items-center rounded-full bg-accent font-semibold text-primary">{i + 1}</span>
                    <Field label={t('afterSeconds')} error={le?.after_s ? tv(le.after_s.message ?? 'number') : undefined}>
                      <Input type="number" inputMode="numeric" min={0} max={3600} {...form.register(`escalation.${i}.after_s`)} />
                    </Field>
                    <Controller
                      control={form.control}
                      name={`escalation.${i}.user_ids`}
                      render={({ field }) => (
                        <fieldset>
                          <legend className="mb-2 text-sm font-medium">{t('notify')}</legend>
                          <div className="flex flex-wrap gap-3">
                            {recipients.map((r) => (
                              <label key={r.user_id} className="flex min-h-8 items-center gap-2 text-sm">
                                <Checkbox checked={field.value.includes(r.user_id)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, r.user_id] : field.value.filter((x) => x !== r.user_id))} />
                                {r.name}
                              </label>
                            ))}
                          </div>
                          {i === levels.fields.length - 1 && field.value.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">{t('supportDesk')}</p> : null}
                          {le?.user_ids ? <p role="alert" className="mt-1 text-xs text-destructive">{tv('recipients')}</p> : null}
                        </fieldset>
                      )}
                    />
                    {canWrite && levels.fields.length > 1 ? (
                      <Button size="icon" variant="ghost" onClick={() => levels.remove(i)} aria-label={t('removeLevel', { n: i + 1 })}><Trash2 aria-hidden /></Button>
                    ) : <span />}
                  </li>
                );
              })}
            </ol>
          </CardContent>
        </Card>

        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader><div><CardTitle>{t('quietHours')}</CardTitle><CardDescription>{t('quietHint')}</CardDescription></div></CardHeader>
            <CardContent className="grid gap-4">
              <div className="flex items-center gap-3">
                <Controller control={form.control} name="quiet_hours.enabled" render={({ field }) => <Switch id="qh" checked={field.value} onCheckedChange={field.onChange} />} />
                <Label htmlFor="qh">{t('quietEnabled')}</Label>
              </div>
              {quiet ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t('start')} error={e.quiet_hours?.start ? tv('time') : undefined}><Input type="time" {...form.register('quiet_hours.start')} /></Field>
                    <Field label={t('end')} error={e.quiet_hours?.end ? tv(e.quiet_hours.end.message === 'sameTime' ? 'sameTime' : 'time') : undefined}><Input type="time" {...form.register('quiet_hours.end')} /></Field>
                  </div>
                  <div className="flex items-center gap-3">
                    <Controller control={form.control} name="quiet_hours.digest" render={({ field }) => <Switch id="digest" checked={field.value} onCheckedChange={field.onChange} />} />
                    <Label htmlFor="digest">{t('digest')}</Label>
                  </div>
                </>
              ) : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>{t('delivery')}</CardTitle></CardHeader>
            <CardContent className="grid gap-4">
              <Field label={t('defaultLanguage')}>
                <Select {...form.register('default_locale')}>
                  <option value="ta">தமிழ்</option>
                  <option value="en">English</option>
                </Select>
              </Field>
              <Field label={t('minSeverity')} description={t('minSeverityHint')}>
                <Select {...form.register('min_severity_whatsapp')}>
                  {SEVERITIES.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
                </Select>
              </Field>
            </CardContent>
          </Card>
        </div>
      </fieldset>
      {canWrite ? (
        <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-background/95 py-3 backdrop-blur">
          <Button variant="outline" onClick={() => form.reset(initial)} disabled={!form.formState.isDirty}>{tc('reset')}</Button>
          <Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>{tc('save')}</Button>
        </div>
      ) : null}
    </form>
  );
}

export function NotificationsView() {
  const t = useTranslations('notifications');
  const { can } = useMe();
  const q = useQuery({ queryKey: ['notification-settings'], queryFn: api.notificationSettings });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={6}>{(s) => <SettingsForm initial={s} canWrite={can('notifications:write')} />}</QueryView>
    </>
  );
}
