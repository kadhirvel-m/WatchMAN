'use client';
import type { ReactNode } from 'react';
import { Select as S } from 'radix-ui';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
}

/** Single-choice listbox (Radix Select). Use Combobox when the list is long or needs search. */
export function Select<V extends string>({
  value,
  onValueChange,
  options,
  placeholder,
  label,
  size = 'md',
  className,
  disabled,
  id,
  align = 'start',
}: {
  value: V | undefined;
  onValueChange: (v: V) => void;
  options: readonly SelectOption<V>[];
  placeholder?: string;
  /** Accessible name when no visible <label htmlFor> is used. */
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
  disabled?: boolean;
  id?: string;
  align?: 'start' | 'end';
}) {
  return (
    <S.Root value={value ?? ''} onValueChange={(v) => onValueChange(v as V)} disabled={disabled}>
      <S.Trigger
        id={id}
        aria-label={label}
        className={cn(
          'inline-flex min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-inset px-2.5 text-[13px] text-foreground outline-none transition-[border-color,box-shadow] hover:border-border-strong focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:opacity-50 data-[placeholder]:text-faint pointer-coarse:min-h-10',
          size === 'sm' ? 'h-8' : 'h-9',
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2 truncate [&_svg]:size-4 [&_svg]:shrink-0">
          <S.Value placeholder={placeholder} />
        </span>
        <S.Icon>
          <ChevronDown className="size-3.5 text-faint" aria-hidden />
        </S.Icon>
      </S.Trigger>
      <S.Portal>
        <S.Content
          position="popper"
          align={align}
          sideOffset={4}
          collisionPadding={8}
          className="z-[70] max-h-[min(22rem,var(--radix-select-content-available-height))] min-w-[max(10rem,var(--radix-select-trigger-width))] animate-pop overflow-hidden rounded-lg border border-border-strong bg-surface-2 shadow-pop"
        >
          <S.Viewport className="p-1">
            {options.map((o) => (
              <S.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className="relative flex h-8 cursor-default select-none items-center gap-2 rounded-md ps-2 pe-8 text-[13px] outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-surface-3 pointer-coarse:h-10 [&_svg]:size-4 [&_svg]:shrink-0"
              >
                <S.ItemText>
                  <span className="flex items-center gap-2">
                    {o.icon}
                    {o.label}
                  </span>
                </S.ItemText>
                <S.ItemIndicator className="absolute end-2 flex">
                  <Check className="size-3.5 text-primary" aria-hidden />
                </S.ItemIndicator>
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  );
}
