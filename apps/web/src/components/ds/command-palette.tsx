'use client';
import { useEffect, type ReactNode } from 'react';
import { Command } from 'cmdk';
import { Dialog as D } from 'radix-ui';
import { CornerDownLeft, Search } from 'lucide-react';
import { Kbd } from './kbd';

/** Every typed word must appear in the label, hint or keywords (cmdk's default fuzzy match is too loose for entity search). */
function matchAll(value: string, search: string, keywords?: string[]): number {
  const hay = `${value} ${(keywords ?? []).join(' ')}`.toLowerCase();
  return search.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w)) ? 1 : 0;
}

export interface CommandItem {
  id: string;
  label: string;
  /** Secondary text on the right (site, shortcut hint, "Open"). */
  hint?: string;
  icon?: ReactNode;
  keywords?: string[];
  shortcut?: string;
  onSelect: () => void;
}
export interface CommandGroup {
  id: string;
  heading: string;
  items: CommandItem[];
}

/**
 * ⌘K palette (cmdk in a Radix dialog): navigate, search entities, run actions, switch theme/language.
 * The owner controls `open`; the component registers the global ⌘K / Ctrl+K shortcut.
 */
export function CommandPalette({
  open,
  onOpenChange,
  groups,
  label,
  placeholder,
  emptyText,
  footer,
  loading,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: CommandGroup[];
  label: string;
  placeholder: string;
  emptyText: string;
  footer?: { navigate: string; select: string; close: string };
  loading?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[90] animate-fade bg-overlay backdrop-blur-[3px]" />
        <D.Content
          aria-describedby={undefined}
          className="fixed start-1/2 top-[12vh] z-[91] w-[min(40rem,calc(100vw-1.5rem))] -translate-x-1/2 animate-pop overflow-hidden rounded-2xl border border-border-strong bg-surface shadow-pop outline-none rtl:translate-x-1/2"
        >
          <D.Title className="sr-only">{label}</D.Title>
          <Command label={label} loop className="flex flex-col" filter={matchAll}>
            <div className="flex items-center gap-3 border-b border-border px-4">
              <Search className="size-4 shrink-0 text-faint" aria-hidden />
              <Command.Input autoFocus placeholder={placeholder} className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-faint" />
              <Kbd className="hidden sm:inline-flex">Esc</Kbd>
            </div>
            {/* Loading sits outside the listbox: a progressbar child of role=listbox fails aria-required-children. */}
            {loading ? <div role="status" aria-label={label} className="h-0.5 w-full animate-pulse bg-primary/40" /> : null}
            <Command.List aria-busy={loading || undefined} className="scrollbar-thin max-h-[min(26rem,56vh)] overflow-y-auto overscroll-contain p-1.5 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-faint">
              <Command.Empty className="px-4 py-10 text-center text-[13px] text-faint">{emptyText}</Command.Empty>
              {groups
                .filter((g) => g.items.length)
                .map((g) => (
                  <Command.Group key={g.id} heading={g.heading}>
                    {g.items.map((it) => (
                      <Command.Item
                        key={it.id}
                        value={`${g.id}:${it.id}`}
                        keywords={[it.label, ...(it.hint ? [it.hint] : []), ...(it.keywords ?? [])]}
                        onSelect={() => {
                          onOpenChange(false);
                          it.onSelect();
                        }}
                        className="group flex min-h-9 cursor-default select-none items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] data-[selected=true]:bg-surface-3 pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0"
                      >
                        <span aria-hidden className="flex text-muted-foreground group-data-[selected=true]:text-primary">
                          {it.icon}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{it.label}</span>
                        {it.hint ? <span className="hidden max-w-[45%] truncate text-xs text-muted-foreground sm:inline">{it.hint}</span> : null}
                        {it.shortcut ? <Kbd>{it.shortcut}</Kbd> : null}
                      </Command.Item>
                    ))}
                  </Command.Group>
                ))}
            </Command.List>
            {footer ? (
              <div className="hidden items-center gap-4 border-t border-border bg-surface-2 px-4 py-2 text-2xs text-faint sm:flex" aria-hidden>
                <span className="flex items-center gap-1.5">
                  <Kbd>↑</Kbd>
                  <Kbd>↓</Kbd>
                  {footer.navigate}
                </span>
                <span className="flex items-center gap-1.5">
                  <Kbd>
                    <CornerDownLeft className="size-2.5" />
                  </Kbd>
                  {footer.select}
                </span>
                <span className="ms-auto flex items-center gap-1.5">
                  <Kbd>Esc</Kbd>
                  {footer.close}
                </span>
              </div>
            ) : null}
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
