import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';

/** A10: voice notes are limited to 2 minutes. */
export const MAX_VOICE_SECONDS = 120;

export type VoiceNote = { uri: string; durationS: number };
export type VoiceState = 'idle' | 'recording' | 'denied' | 'error';

export function useVoiceNote(onFinished: (note: VoiceNote) => void) {
  const recorder = useAudioRecorder({ ...RecordingPresets.LOW_QUALITY, extension: '.m4a' });
  const rs = useAudioRecorderState(recorder, 250);
  const [state, setState] = useState<VoiceState>('idle');
  const stopping = useRef(false);
  const limitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(async () => {
    if (stopping.current) return;
    stopping.current = true;
    if (limitTimer.current) clearTimeout(limitTimer.current);
    limitTimer.current = null;
    try {
      const durationS = (recorder.getStatus().durationMillis ?? 0) / 1000;
      await recorder.stop();
      setState('idle');
      if (recorder.uri && durationS >= 0.5) onFinished({ uri: recorder.uri, durationS: Math.min(durationS, MAX_VOICE_SECONDS) });
    } catch {
      setState('error');
    } finally {
      stopping.current = false;
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
  }, [recorder, onFinished]);

  const stopRef = useRef(stop);
  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const start = useCallback(async () => {
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setState('denied');
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record({ forDuration: MAX_VOICE_SECONDS });
      setState('recording');
      // Auto-stop and send at the limit (belt and braces with forDuration).
      limitTimer.current = setTimeout(() => void stopRef.current(), MAX_VOICE_SECONDS * 1000 + 250);
    } catch {
      setState('error');
    }
  }, [recorder]);

  useEffect(
    () => () => {
      if (limitTimer.current) clearTimeout(limitTimer.current);
    },
    [],
  );

  return { state, seconds: Math.floor(rs.durationMillis / 1000), start, stop };
}
