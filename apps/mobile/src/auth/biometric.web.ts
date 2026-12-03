/** Web has no platform biometric prompt for this app: the lock option is hidden. */
export type BiometricAvailability = { available: boolean; enrolled: boolean };
export async function biometricAvailability(): Promise<BiometricAvailability> {
  return { available: false, enrolled: false };
}
export async function authenticate(_promptMessage: string, _cancelLabel: string): Promise<boolean> {
  return true;
}
