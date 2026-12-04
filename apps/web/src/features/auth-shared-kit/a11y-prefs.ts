'use client';
import { store } from './hooks';

/**
 * Personal display preferences that live on this device (not in the profile API): text size and reduced motion.
 * Applied to <html> here; the shell should call `applyDisplayPrefs()` on boot so they hold on every page
 * (shared-file patch listed in the auth-shared report).
 */
export type TextSize = 'normal' | 'large' | 'larger';
export const TEXT_SIZES: readonly TextSize[] = ['normal', 'large', 'larger'];
const ZOOM: Record<TextSize, string> = { normal: '', large: '1.125', larger: '1.25' };
const KEYS = { size: 'wm:text-size', motion: 'wm:reduced-motion' } as const;
const STYLE_ID = 'wm-reduced-motion';

export function readDisplayPrefs(): { textSize: TextSize; reducedMotion: boolean } {
  const s = store.get(KEYS.size);
  return { textSize: (TEXT_SIZES as readonly string[]).includes(s ?? '') ? (s as TextSize) : 'normal', reducedMotion: store.get(KEYS.motion) === '1' };
}

export function applyDisplayPrefs(p = readDisplayPrefs()) {
  const root = document.documentElement;
  root.dataset.textSize = p.textSize;
  root.style.setProperty('zoom', ZOOM[p.textSize]);
  root.dataset.reducedMotion = p.reducedMotion ? 'true' : 'false';
  let el = document.getElementById(STYLE_ID);
  if (p.reducedMotion && !el) {
    el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = '[data-reduced-motion="true"] *,[data-reduced-motion="true"] *::before,[data-reduced-motion="true"] *::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important;scroll-behavior:auto!important}';
    document.head.appendChild(el);
  } else if (!p.reducedMotion && el) el.remove();
}

export function saveDisplayPrefs(p: { textSize: TextSize; reducedMotion: boolean }) {
  store.set(KEYS.size, p.textSize);
  store.set(KEYS.motion, p.reducedMotion ? '1' : '0');
  applyDisplayPrefs(p);
}
