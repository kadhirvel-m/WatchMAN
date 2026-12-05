'use client';
import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { Monitor, Moon, Sun } from 'lucide-react';
import { IconButton } from './button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from './menu';

const noop = () => () => {};
/** False during SSR/hydration so theme-dependent icons do not mismatch. */
export function useMounted(): boolean {
  return useSyncExternalStore(noop, () => true, () => false);
}

/** Theme menu (light / dark / system). The choice is persisted by next-themes in localStorage. */
export function ThemeToggle() {
  const t = useTranslations('shell.theme');
  const { theme, setTheme } = useTheme();
  const mounted = useMounted();
  const current = mounted ? (theme ?? 'dark') : 'dark';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={t('label')} tooltip={false}>
          {current === 'light' ? <Sun aria-hidden /> : current === 'system' ? <Monitor aria-hidden /> : <Moon aria-hidden />}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-36">
        <DropdownMenuRadioGroup value={current} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="light" icon={<Sun aria-hidden />}>
            {t('light')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark" icon={<Moon aria-hidden />}>
            {t('dark')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system" icon={<Monitor aria-hidden />}>
            {t('system')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
