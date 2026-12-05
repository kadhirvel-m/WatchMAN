'use client';
import { useId, useState, type ReactNode } from 'react';
import { Command } from 'cmdk';
import { Check, ChevronsUpDown, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  keywords?: string[];
}

/** Searchable single-select (cmdk inside a popover). */
export function Combobox({
  value,
  onValueChange,
  options,
  placeholder,
  searchPlaceholder,
  emptyText,
  label,
  className,
  size = 'md',
  leading,
}: {
  value: string | undefined;
  onValueChange: (v: string) => void;
  options: readonly ComboboxOption[];
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  label: string;
  className?: string;
  size?: 'sm' | 'md';
  leading?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const current = options.find((o) => o.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={label}
          className={cn(
            'inline-flex min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-inset px-2.5 text-[13px] outline-none transition-[border-color,box-shadow] hover:border-border-strong focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 pointer-coarse:min-h-10',
            size === 'sm' ? 'h-8' : 'h-9',
            className,
          )}
        >
          <span className={cn('flex min-w-0 items-center gap-2 truncate [&_svg]:size-4 [&_svg]:shrink-0', !current && 'text-faint')}>
            {current?.icon ?? leading}
            <span className="truncate">{current?.label ?? placeholder}</span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-faint" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(20rem,calc(100vw-1rem))] p-0">
        <Command label={label} className="flex flex-col">
          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search className="size-4 text-faint" aria-hidden />
            <Command.Input placeholder={searchPlaceholder} className="h-10 w-full bg-transparent text-[13px] outline-none placeholder:text-faint" />
          </div>
          <Command.List id={listId} className="scrollbar-thin max-h-64 overflow-y-auto p-1">
            <Command.Empty className="px-3 py-6 text-center text-xs text-faint">{emptyText}</Command.Empty>
            {options.map((o) => (
              <Command.Item
                key={o.value}
                value={o.value}
                keywords={[o.label, ...(o.keywords ?? [])]}
                onSelect={() => {
                  onValueChange(o.value);
                  setOpen(false);
                }}
                className="flex min-h-8 cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-[13px] data-[selected=true]:bg-surface-3 pointer-coarse:min-h-10 [&_svg]:size-4 [&_svg]:shrink-0"
              >
                {o.icon}
                <span className="grid min-w-0 flex-1">
                  <span className="truncate">{o.label}</span>
                  {o.description ? <span className="truncate text-xs text-faint">{o.description}</span> : null}
                </span>
                {o.value === value ? <Check className="size-3.5 text-primary" aria-hidden /> : null}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
