import * as LocalAuthentication from 'expo-local-authentication';

export type BiometricAvailability = { available: boolean; enrolled: boolean };

export async function biometricAvailability(): Promise<BiometricAvailability> {
  try {
    const [available, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
    return { available, enrolled };
  } catch {
    return { available: false, enrolled: false };
  }
}

/** Prompts for biometrics (device passcode fallback allowed). Returns true on success. */
export async function authenticate(promptMessage: string, cancelLabel: string): Promise<boolean> {
  try {
    const res = await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel, disableDeviceFallback: false });
    return res.success;
  } catch {
    return false;
  }
}
