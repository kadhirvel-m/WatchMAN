/**
 * Assistant chat — same agent as WhatsApp (gateway → ai-brain /v1/assistant/query).
 * Supports text and voice notes and renders image/video parts from the reply.
 * The server enforces tenant scope; the client never sends a tenant id.
 */
import { useMutation } from '@tanstack/react-query';
import { memo, useCallback, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, StyleSheet, TextInput, View, type ListRenderItem } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type AssistantPart, type AssistantReply } from '@/api';
import { ClipPlayer, Snapshot } from '@/components/Media';
import { Button, Row, T } from '@/components/ui';
import { newId } from '@/lib/id';
import { useIsOnline } from '@/offline/network';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

import { MAX_VOICE_SECONDS, useVoiceNote, type VoiceNote } from './useVoiceNote';

type Msg =
  | { id: string; from: 'user'; text: string; voice?: boolean }
  | { id: string; from: 'assistant'; text: string; parts: AssistantPart[] }
  | { id: string; from: 'error'; text: string };

const MAX_TEXT = 1000;

const Part = memo(function Part({ part }: { part: AssistantPart }) {
  const { t } = useTranslation();
  if (part.type === 'image') return <Snapshot url={part.url} label={part.caption ?? t('assistant.image')} />;
  if (part.type === 'video') return <ClipPlayer url={part.url} label={part.caption ?? t('assistant.video')} />;
  if (part.type === 'text') return <T>{part.text}</T>;
  return null;
});

export function AssistantChat() {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const online = useIsOnline();
  const [text, setText] = useState('');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const conversationId = useRef<string | undefined>(undefined);
  const locale = i18n.language === 'ta' ? 'ta' : 'en';

  const onReply = (r: AssistantReply) => {
    conversationId.current = r.conversation_id ?? conversationId.current;
    setMsgs((m) => [{ id: newId(), from: 'assistant', text: r.answer, parts: r.parts }, ...m]);
  };
  const onFail = () => setMsgs((m) => [{ id: newId(), from: 'error', text: t('assistant.failed') }, ...m]);

  const sendText = useMutation({
    mutationFn: (q: string) => getApi().assistantText({ text: q, locale, ...(conversationId.current ? { conversation_id: conversationId.current } : {}) }),
    onSuccess: onReply,
    onError: onFail,
  });
  const sendVoice = useMutation({
    mutationFn: (v: VoiceNote) =>
      getApi().assistantVoice({
        audio: { uri: v.uri, name: 'voice.m4a', type: 'audio/m4a' },
        locale,
        duration_s: v.durationS,
        ...(conversationId.current ? { conversation_id: conversationId.current } : {}),
      }),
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

  const submit = () => {
    const q = text.trim().slice(0, MAX_TEXT);
    if (!q) return;
    setMsgs((m) => [{ id: newId(), from: 'user', text: q }, ...m]);
    setText('');
    sendText.mutate(q);
  };

  const busy = sendText.isPending || sendVoice.isPending;

  const renderItem: ListRenderItem<Msg> = ({ item }) => (
    <View
      style={[
        styles.bubble,
        item.from === 'user'
          ? { alignSelf: 'flex-end', backgroundColor: colors.accent }
          : { alignSelf: 'flex-start', backgroundColor: item.from === 'error' ? colors.surfaceAlt : colors.surface, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth },
      ]}
      accessibilityLabel={`${t(`assistant.from.${item.from}`)}: ${item.text}`}
    >
      <T style={item.from === 'user' ? { color: colors.onAccent } : item.from === 'error' ? { color: colors.danger } : undefined}>{item.text}</T>
      {item.from === 'assistant' ? item.parts.map((p, i) => <Part key={i} part={p} />) : null}
    </View>
  );

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <FlatList
        inverted
        data={msgs}
        keyExtractor={(m) => m.id}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        ListFooterComponent={msgs.length === 0 ? <T muted style={styles.hint}>{t('assistant.intro')}</T> : undefined}
      />
      {busy ? <T muted style={styles.thinking} accessibilityLiveRegion="polite">{t('assistant.thinking')}</T> : null}
      {voice.state === 'denied' ? <T style={[styles.thinking, { color: colors.danger }]}>{t('permissions.microphoneDenied')}</T> : null}
      <Row style={[styles.composer, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t('assistant.placeholder')}
          placeholderTextColor={colors.textMuted}
          accessibilityLabel={t('assistant.inputLabel')}
          multiline
          maxLength={MAX_TEXT}
          editable={voice.state !== 'recording'}
          style={[styles.input, { color: colors.text }]}
        />
        {voice.state === 'recording' ? (
          <Button
            label={t('assistant.stopRecording', { seconds: MAX_VOICE_SECONDS - voice.seconds })}
            variant="danger"
            onPress={() => void voice.stop()}
          />
        ) : text.trim() ? (
          <Button label={t('assistant.send')} onPress={submit} disabled={!online || busy} />
        ) : (
          <Button label={t('assistant.record')} hint={t('assistant.recordHint')} variant="secondary" onPress={() => void voice.start()} disabled={!online || busy} />
        )}
      </Row>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: spacing.lg, gap: spacing.sm },
  bubble: { maxWidth: '88%', borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm },
  hint: { textAlign: 'center', marginVertical: spacing.xl },
  thinking: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xs },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, padding: spacing.sm, alignItems: 'flex-end' },
  input: { flex: 1, minHeight: MIN_TOUCH, maxHeight: 120, paddingHorizontal: spacing.sm },
});
