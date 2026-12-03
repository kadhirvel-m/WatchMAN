/**
 * Keychain / Keystore backed storage for auth sessions (Supabase storage adapter).
 * SecureStore values should stay under ~2 KB, and a Supabase session can exceed
 * that, so values are split into chunks under `<key>.<n>` with a `<key>.n` count.
 * Keys are sanitised to SecureStore's allowed alphabet.
 */
import * as SecureStore from '@/platform/secureStore';

const CHUNK = 1800;
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const safe = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, '_');

export const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    const k = safe(key);
    const countRaw = await SecureStore.getItemAsync(`${k}.n`, OPTS);
    if (countRaw === null) return null;
    const count = Number(countRaw);
    if (!Number.isInteger(count) || count < 0 || count > 64) return null;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const p = await SecureStore.getItemAsync(`${k}.${i}`, OPTS);
      if (p === null) return null; // torn write: treat as absent
      parts.push(p);
    }
    return parts.join('');
  },

  async setItem(key: string, value: string): Promise<void> {
    const k = safe(key);
    const prevRaw = await SecureStore.getItemAsync(`${k}.n`, OPTS);
    const chunks: string[] = [];
    for (let i = 0; i < value.length; i += CHUNK) chunks.push(value.slice(i, i + CHUNK));
    for (let i = 0; i < chunks.length; i++) await SecureStore.setItemAsync(`${k}.${i}`, chunks[i]!, OPTS);
    await SecureStore.setItemAsync(`${k}.n`, String(chunks.length), OPTS);
    const prev = Number(prevRaw ?? 0);
    for (let i = chunks.length; i < prev; i++) await SecureStore.deleteItemAsync(`${k}.${i}`, OPTS);
  },

  async removeItem(key: string): Promise<void> {
    const k = safe(key);
    const count = Number((await SecureStore.getItemAsync(`${k}.n`, OPTS)) ?? 0);
    await SecureStore.deleteItemAsync(`${k}.n`, OPTS);
    for (let i = 0; i < Math.min(count, 64); i++) await SecureStore.deleteItemAsync(`${k}.${i}`, OPTS);
  },
};
