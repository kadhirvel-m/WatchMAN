'use client';
/**
 * Saved views for URL-state lists (DataGrid `urlKey`, filter bars): stores named query strings per screen in
 * localStorage (per browser — a per-viewer convenience) and re-applies them with router.replace.
 * Candidate for promotion to components/ds next to DataGrid.
 */
import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Bookmark, BookmarkPlus, Trash2 } from 'lucide-react';
import { Button, IconButton } from '@/components/ds/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ds/menu';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { toast } from '@/components/ds/toast';

interface SavedView {
  name: string;
  query: string;
}

const storageKey = (scope: string) => `wm.views.${scope}`;

function read(scope: string): SavedView[] {
  try {
    const raw = window.localStorage.getItem(storageKey(scope));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is SavedView => typeof v?.name === 'string' && typeof v?.query === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}
function write(scope: string, views: SavedView[]) {
  try {
    window.localStorage.setItem(storageKey(scope), JSON.stringify(views));
  } catch {
    /* storage blocked (private mode): views live for this page only */
  }
}

export function SavedViews({ scope, presets = [] }: { scope: string; presets?: SavedView[] }) {
  const t = useTranslations('monShared');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [views, setViews] = useState<SavedView[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  useEffect(() => setViews(read(scope)), [scope]);
  const current = params.toString();

  const apply = useCallback((q: string) => router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false }), [router, pathname]);
  const save = () => {
    const n = name.trim().slice(0, 40);
    if (!n) return;
    const next = [...views.filter((v) => v.name !== n), { name: n, query: current }];
    setViews(next);
    write(scope, next);
    setOpen(false);
    setName('');
    toast.success(t('viewSaved'));
  };
  const remove = (n: string) => {
    const next = views.filter((v) => v.name !== n);
    setViews(next);
    write(scope, next);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" data-testid="saved-views">
            <Bookmark aria-hidden />
            <span className="hidden sm:inline">{t('savedViews')}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuLabel>{t('savedViews')}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => apply('')}>{t('defaultView')}</DropdownMenuItem>
          {presets.map((v) => (
            <DropdownMenuItem key={`p-${v.name}`} onSelect={() => apply(v.query)}>
              {v.name}
            </DropdownMenuItem>
          ))}
          {views.length ? <DropdownMenuSeparator /> : null}
          {views.map((v) => (
            <div key={v.name} className="flex items-center gap-1 pe-1">
              <DropdownMenuItem className="flex-1" onSelect={() => apply(v.query)}>
                {v.name}
              </DropdownMenuItem>
              <IconButton label={t('deleteView', { name: v.name })} size="xs" variant="ghost" onClick={() => remove(v.name)}>
                <Trash2 />
              </IconButton>
            </div>
          ))}
          {!views.length && !presets.length ? <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('noSavedViews')}</p> : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setOpen(true)}>
            <BookmarkPlus aria-hidden className="size-4" /> {t('saveView')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader title={t('saveView')} />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
            className="grid gap-3"
          >
            <Field label={t('viewName')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />}</Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={!name.trim()}>
                {t('save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
