/**
 * Web fallback for expo-secure-store (which has no web implementation).
 * Browsers have no hardware-backed keystore, so values live in sessionStorage
 * (cleared when the tab closes, never shared across tabs) and IS_SECURE is false so
 * callers can refuse to keep long-lived secrets here. The web build is used for
 * mock-mode demos and screenshots; production web users use the Next.js panel.
 */
export type SecureStoreOptions = { keychainAccessible?: string };
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 'afterFirstUnlockThisDeviceOnly';
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 'whenUnlockedThisDeviceOnly';
export const IS_SECURE = false;

const mem = new Map<string, string>();
function store(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}
const k = (key: string) => `wm.ss.${key}`;

export async function getItemAsync(key: string, _o?: SecureStoreOptions): Promise<string | null> {
  const s = store();
  return s ? s.getItem(k(key)) : (mem.get(key) ?? null);
}
export async function setItemAsync(key: string, value: string, _o?: SecureStoreOptions): Promise<void> {
  const s = store();
  if (s) s.setItem(k(key), value);
  else mem.set(key, value);
}
export async function deleteItemAsync(key: string, _o?: SecureStoreOptions): Promise<void> {
  const s = store();
  if (s) s.removeItem(k(key));
  else mem.delete(key);
}
