/** Thin wrappers over the DS table primitives: a labelled, horizontally scrolling table for small lists. */
import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react';
import { Table as DsTable, TableScroll, TBody as DsTBody, THead as DsTHead, Td, Th, Tr } from '@/components/ds/table';

export function Table({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <TableScroll>
      <DsTable aria-label={label} className={className}>
        {children}
      </DsTable>
    </TableScroll>
  );
}
export const THead = (p: HTMLAttributes<HTMLTableSectionElement>) => <DsTHead {...p} />;
export const TBody = (p: HTMLAttributes<HTMLTableSectionElement>) => <DsTBody {...p} />;
export const TR = (p: HTMLAttributes<HTMLTableRowElement>) => <Tr {...p} />;
export const TH = (p: ThHTMLAttributes<HTMLTableCellElement>) => <Th {...p} />;
export const TD = (p: TdHTMLAttributes<HTMLTableCellElement>) => <Td {...p} />;
