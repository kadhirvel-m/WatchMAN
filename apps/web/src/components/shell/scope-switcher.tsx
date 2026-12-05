'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Building2, Check, ChevronsUpDown, MapPin, Store } from 'lucide-react';
import { cn } from '@/lib/utils';
import { switchTenant } from '@/app/actions';
import { cameraCounts, siteAddress, useCameras, useSites } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ds/popover';
import { Tooltip } from '@/components/ds/tooltip';
import { useShell } from './shell-context';

/** Business + site scope. Switching business is a server action; the site scope filters dashboards client-side. */
export function ScopeSwitcher({ collapsed, enabled }: { collapsed?: boolean; enabled: boolean }) {
  const t = useTranslations('shell');
  const router = useRouter();
  const { me, activeTenant, readOnly } = useMe();
  const { siteId, setSiteId } = useShell();
  const sites = useSites(enabled);
  const cams = useCameras(undefined, enabled);
  const [open, setOpen] = useState(false);
  const [, start] = useTransition();
  const site = siteId ? sites.data?.find((s) => s.id === siteId) : undefined;
  const name = activeTenant?.name ?? t('tenant');
  const row = 'flex w-full min-h-9 items-center gap-2.5 rounded-md px-2 py-1.5 text-start text-[13px] outline-none hover:bg-surface-3 focus-visible:bg-surface-3 pointer-coarse:min-h-11';

  const trigger = (
    <button
      type="button"
      data-testid="scope-switcher"
      className={cn(
        'flex items-center rounded-lg border border-border bg-surface-2 text-start outline-none transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        collapsed ? 'size-9 justify-center' : 'h-11 w-full gap-2.5 px-2',
      )}
    >
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-md bg-gold-muted text-gold ring-1 ring-inset ring-gold/20">
        <Store className="size-3.5" />
      </span>
      <span className="sr-only">{t('scope')}: </span>
      {collapsed ? (
        <span className="sr-only">{name}</span>
      ) : (
        <>
          <span className="grid min-w-0 flex-1">
            <span className="truncate text-[13px] font-medium leading-4">{name}</span>
            <span className="truncate text-2xs leading-4 text-faint">{site ? site.name : t('allSites')}</span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-faint" aria-hidden />
        </>
      )}
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {collapsed ? (
        <Tooltip content={name} side="right">
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        </Tooltip>
      ) : (
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      )}
      <PopoverContent side={collapsed ? 'right' : 'bottom'} className="w-[17.5rem] p-1.5">
        {me.tenants.length > 1 && !readOnly ? (
          <>
            <p className="eyebrow px-2 pb-1 pt-1.5">{t('tenant')}</p>
            <ul>
              {me.tenants.map((tn) => (
                <li key={tn.id}>
                  <button
                    type="button"
                    className={row}
                    onClick={() =>
                      start(async () => {
                        await switchTenant(tn.id);
                        setSiteId('');
                        setOpen(false);
                        router.refresh();
                      })
                    }
                  >
                    <Building2 className="size-4 shrink-0 text-faint" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{tn.name}</span>
                    {tn.id === me.active_tenant_id ? <Check className="size-3.5 text-primary" aria-hidden /> : null}
                  </button>
                </li>
              ))}
            </ul>
            <div aria-hidden className="-mx-1.5 my-1.5 h-px bg-border" />
          </>
        ) : null}
        <p className="eyebrow px-2 pb-1 pt-1.5">{t('siteScope')}</p>
        <ul>
          <li>
            <button
              type="button"
              className={row}
              aria-pressed={!siteId}
              onClick={() => {
                setSiteId('');
                setOpen(false);
              }}
            >
              <Store className="size-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t('allSites')}</span>
              <span className="tabular text-xs text-faint">{cams.data?.length ?? ''}</span>
              {!siteId ? <Check className="size-3.5 text-primary" aria-hidden /> : <span className="w-3.5" />}
            </button>
          </li>
          {(sites.data ?? []).map((s) => {
            const c = cameraCounts(cams.data, s.id);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className={row}
                  aria-pressed={siteId === s.id}
                  onClick={() => {
                    setSiteId(s.id ?? '');
                    setOpen(false);
                  }}
                >
                  <MapPin className="size-4 shrink-0 text-faint" aria-hidden />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate">{s.name}</span>
                    <span className="truncate text-2xs text-faint">{siteAddress(s).city}</span>
                  </span>
                  <span className="tabular text-xs text-faint">
                    {c.online}/{c.total}
                  </span>
                  {siteId === s.id ? <Check className="size-3.5 text-primary" aria-hidden /> : <span className="w-3.5" />}
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
