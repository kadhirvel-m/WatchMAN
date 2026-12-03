/**
 * Assistant — the same agent as WhatsApp (gateway → ai-brain). Text or voice note (A10: 2 min
 * cap, auto-sent at the limit), Tamil or English, renders snapshot/clip parts. Actions the
 * assistant proposes (e.g. "open till 10 pm") always need an explicit confirm — the server
 * never changes anything from a single message.
 */
import { useMutation } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, TextInput, View, type ListRenderItem } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type AssistantPart, type AssistantReply } from '@/api';
import { IconButton } from '@/ds/Button';
import { Icon, I } from '@/ds/icons';
import { PermissionDenied } from '@/ds/states';
import { Text } from '@/ds/Text';
import { fontFamily } from '@/ds/fonts';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { MAX_VOICE_SECONDS, useVoiceNote, type VoiceNote } from '@/features/assistant/useVoiceNote';
import { newId } from '@/lib/id';
import { clock } from '@/lib/time';
import { useIsOnline } from '@/offline/network';
import { BrandMark } from '@/wm/Brand';
import { useCan } from '@/wm/hooks';
import { SnapshotView } from '@/wm/media';
import { Screen } from '@/wm/Screen';

type Msg =
  | { id: string; from: 'user'; text: string; voice?: boolean }
  | { id: string; from: 'assistant'; text: string; parts: AssistantPart[] }
  | { id: string; from: 'error'; text: string };

const MAX_TEXT = 1000;
const PROMPTS = ['q1', 'q2', 'q3', 'q4'] as const;

export function AssistantScreen() {
  const { t, i18n } = useTranslation();
  const { c, lang } = useTheme();
  const online = useIsOnline();
  const allowed = useCan('assistant:use');
  const [text, setText] = useState('');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const conv = useRef<string | undefined>(undefined);
  const locale = i18n.language === 'ta' ? 'ta' : 'en';

  const onReply = (r: AssistantReply) => {
    conv.current = r.conversation_id ?? conv.current;
    setMsgs((m) => [{ id: newId(), from: 'assistant', text: r.answer, parts: r.parts }, ...m]);
  };
  const onFail = () => setMsgs((m) => [{ id: newId(), from: 'error', text: t('assistant.failed') }, ...m]);
  const sendText = useMutation({
    mutationFn: (q: string) => getApi().assistantText({ text: q, locale, ...(conv.current ? { conversation_id: conv.current } : {}) }),
    onSuccess: onReply,
    onError: onFail,
  });
  const sendVoice = useMutation({
    mutationFn: (v: VoiceNote) => getApi().assistantVoice({ audio: { uri: v.uri, name: 'voice.m4a', type: 'audio/m4a' }, locale, duration_s: v.durationS, ...(conv.current ? { conversation_id: conv.current } : {}) }),
    onSuccess: onReply,
    onError: onFail,
  });
  const onVoice = useCallback(
    (v: VoiceNote) => {
      setMsgs((m) => [{ id: newId(), from: 'user', text: t('assistant.voiceSent', { seconds: Math.round(v.durationS) }), voice: true }, ...m]);
      sendVoice.mutate(v);
    },
    [sendVoice, t],
  );
  const voice = useVoiceNote(onVoice);
  const submit = (raw = text) => {
    const q = raw.trim().slice(0, MAX_TEXT);
    if (!q) return;
    setMsgs((m) => [{ id: newId(), from: 'user', text: q }, ...m]);
    setText('');
    sendText.mutate(q);
  };
  const busy = sendText.isPending || sendVoice.isPending;

  if (!allowed) {
    return (
      <Screen title={t('assistant.title')} back testID="assistant">
        <PermissionDenied />
      </Screen>
    );
  }

  const renderItem: ListRenderItem<Msg> = ({ item }) => {
    const mine = item.from === 'user';
    return (
      <View style={{ flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start', gap: 8 }}>
        {!mine ? <View style={{ marginTop: 2 }}><BrandMark size={24} /></View> : null}
        <View
          style={{
            maxWidth: '84%',
            padding: 12,
            borderRadius: 14,
            borderTopRightRadius: mine ? 4 : 14,
            borderTopLeftRadius: mine ? 14 : 4,
            backgroundColor: mine ? c.primary : item.from === 'error' ? c.destructiveMuted : c.surface,
            borderWidth: mine ? 0 : 1,
            borderColor: item.from === 'error' ? c.destructive + '55' : c.border,
            gap: 8,
          }}
          accessible
          accessibilityLabel={`${mine ? t('assistant.you') : t('assistant.title')}: ${item.text}`}
        >
          {mine && item.voice ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon as={I.AudioLines} size={16} color={c.primaryForeground} />
              <Text variant="body" color={c.primaryForeground}>{item.text}</Text>
            </View>
          ) : (
            <Text variant="body" color={mine ? c.primaryForeground : item.from === 'error' ? c.destructive : undefined}>{item.text}</Text>
          )}
          {item.from === 'assistant'
            ? item.parts.map((p, i) =>
                p.type === 'image' || p.type === 'video' ? (
                  <View key={i} style={{ width: 240, gap: 4 }}>
                    <SnapshotView url={p.url} seed={`${item.id}-${i}`} kind="counter_overhead" label={p.caption ?? t('assistant.image')} />
                    {p.caption ? <Text variant="caption" tone="muted">{p.caption}</Text> : null}
                  </View>
                ) : p.type === 'text' ? (
                  <Text key={i} variant="body">{p.text}</Text>
                ) : null,
              )
            : null}
        </View>
      </View>
    );
  };

  return (
    <Screen title={t('assistant.title')} subtitle={t('assistant.subtitle')} back testID="assistant" scroll={false} padded={false}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
        <FlatList
          inverted
          data={msgs}
          keyExtractor={(m) => m.id}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
          ListHeaderComponent={busy ? <Text variant="caption" tone="muted" accessibilityLiveRegion="polite">{t('assistant.thinking')}</Text> : undefined}
          ListEmptyComponent={
            <View style={{ gap: 10, transform: [{ scaleY: -1 }] }}>
              <View style={{ alignItems: 'center', gap: 8, paddingVertical: 16 }}>
                <BrandMark size={44} />
                <Text variant="h2" center>{t('assistant.hello')}</Text>
                <Text variant="body" tone="muted" center>{t('assistant.intro')}</Text>
              </View>
              {PROMPTS.map((p) => (
                <Pressable key={p} onPress={() => submit(t(`assistant.prompts.${p}`))} accessibilityRole="button" style={({ pressed }) => ({ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: pressed ? c.surface2 : c.surface, flexDirection: 'row', gap: 8, alignItems: 'center' })}>
                  <Icon as={I.Sparkles} size={15} color={c.gold} />
                  <Text variant="body" style={{ flex: 1 }}>{t(`assistant.prompts.${p}`)}</Text>
                </Pressable>
              ))}
            </View>
          }
        />
        {voice.state === 'recording' ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: c.destructiveMuted }} accessibilityLiveRegion="polite">
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.destructive }} />
            <Text variant="label" tone="danger" style={{ flex: 1 }}>{t('assistant.recording', { time: clock(voice.seconds), max: clock(MAX_VOICE_SECONDS) })}</Text>
          </View>
        ) : null}
        {voice.state === 'denied' ? <Text variant="caption" tone="warning" style={{ paddingHorizontal: 16 }}>{t('permissions.micDenied')}</Text> : null}
        {!online ? <Text variant="caption" tone="warning" style={{ paddingHorizontal: 16, paddingTop: 6 }}>{t('assistant.offline')}</Text> : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12, borderTopWidth: 1, borderTopColor: c.borderSubtle, backgroundColor: c.surface }}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={t('assistant.placeholder')}
            placeholderTextColor={c.faint}
            multiline
            maxLength={MAX_TEXT}
            accessibilityLabel={t('assistant.placeholder')}
            style={{ flex: 1, minHeight: 44, maxHeight: 120, paddingHorizontal: 12, paddingVertical: 10, borderRadius: radius.lg, borderWidth: 1, borderColor: c.input, color: c.foreground, backgroundColor: c.background, fontSize: 15, fontFamily: fontFamily('400', lang) }}
            testID="assistant-input"
          />
          {text.trim() ? (
            <IconButton icon={I.Send} label={t('assistant.send')} filled tone={c.primary} onPress={() => submit()} disabled={busy || !online} testID="assistant-send" />
          ) : (
            <IconButton
              icon={voice.state === 'recording' ? I.Square : I.Mic}
              label={voice.state === 'recording' ? t('assistant.stopRecording') : t('assistant.record')}
              filled
              tone={voice.state === 'recording' ? c.destructive : c.primary}
              onPress={() => void (voice.state === 'recording' ? voice.stop() : voice.start())}
              disabled={busy || !online}
              testID="assistant-mic"
            />
          )}
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
