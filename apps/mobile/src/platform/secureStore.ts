/** Native: Keychain / Keystore via expo-secure-store. (Web fallback lives in secureStore.web.ts.) */
export { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, WHEN_UNLOCKED_THIS_DEVICE_ONLY, deleteItemAsync, getItemAsync, setItemAsync } from 'expo-secure-store';
export type { SecureStoreOptions } from 'expo-secure-store';
export const IS_SECURE = true;
