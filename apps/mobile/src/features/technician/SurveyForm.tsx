/**
 * Site survey: DVR details + live connection test, upload speed test, photos,
 * per-camera checklist, connector status, notes. Submission goes through the
 * offline queue, so it works with no signal and syncs later.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { DVR_BRANDS, getApi, type ChecklistItem, type DvrBrand, type DvrTestResult } from '@/api';
import { Button, Card, ErrorView, Loading, Row, T } from '@/components/ui';
import { useIsOnline } from '@/offline/network';
import { getQueue } from '@/technician/queueRuntime';
import { measureUploadMbps, requiredMbps } from '@/technician/speedTest';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

const MAX_PHOTOS = 12;
type ConnOption = 'connector' | 'port_forward' | 'fibre_direct';
const PURPOSES: ChecklistItem['purpose'][] = ['entry', 'counter_overhead', 'counter', 'safe', 'gate', 'dock', 'general'];
const HOST = /^(?=.{1,253}$)([A-Za-z0-9-]{1,63}\.)*[A-Za-z0-9-]{1,63}$/;

export type SurveyFormProps = {
  jobId: string;
  onSubmitted: () => void;
  onOpenGuide: () => void;
  onOpenConnector: () => void;
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.field}>
      <T variant="caption" muted>{label}</T>
      {children}
    </View>
  );
}

export function SurveyForm({ jobId, onSubmitted, onOpenGuide, onOpenConnector }: SurveyFormProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const online = useIsOnline();
  const job = useQuery({ queryKey: ['job', jobId], queryFn: () => getApi().getJob(jobId) });

  const [brand, setBrand] = useState<DvrBrand>('xmeye');
  const [model, setModel] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('554');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [channels, setChannels] = useState('8');
  const [conn, setConn] = useState<ConnOption>('connector');
  const [isp, setIsp] = useState('');
  const [mbps, setMbps] = useState<number | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [cams, setCams] = useState<ChecklistItem[]>([]);
  const [connectorInstalled, setConnectorInstalled] = useState(false);
  const [notes, setNotes] = useState('');
  const [testResult, setTestResult] = useState<DvrTestResult | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [permError, setPermError] = useState<string | null>(null);

  const dvrTest = useMutation({
    mutationFn: () => getApi().dvrTest({ site_id: job.data!.site_id, brand, host: host.trim(), port: Number(port), username, password, channel: 1 }),
    onSuccess: (r) => {
      setTestResult(r);
      if (r.ok && r.channels_detected) setChannels(String(r.channels_detected));
    },
  });
  const speed = useMutation({ mutationFn: () => measureUploadMbps(getApi()), onSuccess: setMbps });
  const submit = useMutation({
    mutationFn: async () => {
      const item = await getQueue().enqueue({
        survey: {
          job_id: jobId,
          site_id: job.data!.site_id,
          dvr: {
            brand,
            model: model.trim(),
            host: host.trim(),
            port: Number(port),
            username: username.trim(),
            channels: Number(channels),
            connection_option: conn,
            dvr_test_ok: testResult ? testResult.ok : null,
          },
          network: { upload_mbps: mbps, ...(isp.trim() ? { isp: isp.trim() } : {}) },
          cameras: cams,
          connector_installed: connectorInstalled,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          captured_at: new Date().toISOString(),
        },
        photoUris: photos,
        ...(password ? { dvrPassword: password } : {}),
      });
      void getQueue().process();
      return item;
    },
    // Local operation (offline queue): must run even when the device is offline.
    networkMode: 'always',
    onSuccess: onSubmitted,
  });

  const addPhoto = async (fromCamera: boolean) => {
    setPermError(null);
    const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setPermError(t(fromCamera ? 'permissions.cameraDenied' : 'permissions.photosDenied'));
      return;
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6, exif: false, allowsMultipleSelection: !fromCamera, selectionLimit: MAX_PHOTOS - photos.length };
    const res = fromCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (!res.canceled) setPhotos((p) => [...p, ...res.assets.map((a) => a.uri)].slice(0, MAX_PHOTOS));
  };

  const validate = (): string[] => {
    const e: string[] = [];
    if (!model.trim()) e.push(t('survey.errors.model'));
    if (!HOST.test(host.trim())) e.push(t('survey.errors.host'));
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) e.push(t('survey.errors.port'));
    const c = Number(channels);
    if (!Number.isInteger(c) || c < 1 || c > 256) e.push(t('survey.errors.channels'));
    if (cams.length === 0) e.push(t('survey.errors.cameras'));
    if (photos.length === 0) e.push(t('survey.errors.photos'));
    return e;
  };

  if (job.isPending) return <Loading />;
  if (!job.data) return <ErrorView error={job.error} onRetry={() => void job.refetch()} />;

  const inputStyle = [styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surface }];
  const need = requiredMbps(Math.max(1, cams.length || Number(channels) || 1));

  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" testID="survey-form">
      <T variant="title">{job.data.site_name}</T>
      <T muted>{job.data.address}</T>
      {job.data.notes ? <T>{job.data.notes}</T> : null}

      <Card>
        <T variant="heading">{t('survey.dvr')}</T>
        <Row style={styles.wrap}>
          {DVR_BRANDS.map((b) => (
            <Button key={b} label={t(`survey.brand.${b}`)} variant={brand === b ? 'primary' : 'secondary'} onPress={() => setBrand(b)} />
          ))}
        </Row>
        <Field label={t('survey.model')}>
          <TextInput value={model} onChangeText={setModel} accessibilityLabel={t('survey.model')} style={inputStyle} maxLength={80} />
        </Field>
        <Field label={t('survey.host')}>
          <TextInput value={host} onChangeText={setHost} autoCapitalize="none" autoCorrect={false} accessibilityLabel={t('survey.host')} style={inputStyle} maxLength={253} />
        </Field>
        <Row>
          <View style={styles.flex}>
            <Field label={t('survey.port')}>
              <TextInput value={port} onChangeText={setPort} keyboardType="number-pad" accessibilityLabel={t('survey.port')} style={inputStyle} maxLength={5} />
            </Field>
          </View>
          <View style={styles.flex}>
            <Field label={t('survey.channels')}>
              <TextInput value={channels} onChangeText={setChannels} keyboardType="number-pad" accessibilityLabel={t('survey.channels')} style={inputStyle} maxLength={3} />
            </Field>
          </View>
        </Row>
        <Field label={t('survey.username')}>
          <TextInput value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} accessibilityLabel={t('survey.username')} style={inputStyle} maxLength={64} />
        </Field>
        <Field label={t('survey.password')}>
          <TextInput value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" accessibilityLabel={t('survey.password')} style={inputStyle} maxLength={64} />
        </Field>
        <T variant="caption" muted>{t('survey.passwordNote')}</T>
        <Button
          label={t('survey.testDvr')}
          variant="secondary"
          busy={dvrTest.isPending}
          disabled={!online || !HOST.test(host.trim())}
          onPress={() => dvrTest.mutate()}
          testID="dvr-test"
        />
        {testResult ? (
          <T accessibilityLiveRegion="polite" style={{ color: testResult.ok ? colors.success : colors.danger }} testID="dvr-test-result">
            {testResult.ok
              ? t('survey.dvrOk', { channels: testResult.channels_detected ?? '?', latency: testResult.latency_ms ?? '?', codec: testResult.codec ?? '' })
              : t(`survey.dvrError.${testResult.error_code ?? 'other'}`)}
          </T>
        ) : null}
        {dvrTest.isError ? <T accessibilityRole="alert" style={{ color: colors.danger }}>{t('survey.dvrTestFailed')}</T> : null}
      </Card>

      <Card>
        <T variant="heading">{t('survey.connection')}</T>
        {(['connector', 'port_forward', 'fibre_direct'] as ConnOption[]).map((o) => (
          <Button key={o} label={t(`survey.conn.${o}`)} variant={conn === o ? 'primary' : 'secondary'} onPress={() => setConn(o)} />
        ))}
        {conn === 'port_forward' ? <T style={{ color: colors.warning }}>{t('survey.portForwardWarning')}</T> : null}
        <Row style={styles.between}>
          <T style={styles.flex}>{t('survey.connectorInstalled')}</T>
          <Switch value={connectorInstalled} onValueChange={setConnectorInstalled} accessibilityLabel={t('survey.connectorInstalled')} />
        </Row>
        <Button label={t('survey.connectorSteps')} variant="ghost" onPress={onOpenConnector} />
      </Card>

      <Card>
        <T variant="heading">{t('survey.network')}</T>
        <Field label={t('survey.isp')}>
          <TextInput value={isp} onChangeText={setIsp} accessibilityLabel={t('survey.isp')} style={inputStyle} maxLength={80} />
        </Field>
        <Button label={t('survey.runSpeedTest')} variant="secondary" busy={speed.isPending} disabled={!online} onPress={() => speed.mutate()} testID="speed-test" />
        {mbps !== null ? (
          <T style={{ color: mbps >= need ? colors.success : colors.danger }} accessibilityLiveRegion="polite">
            {t('survey.speedResult', { mbps, need })}
          </T>
        ) : null}
        {speed.isError ? <T accessibilityRole="alert" style={{ color: colors.danger }}>{t('survey.speedFailed')}</T> : null}
      </Card>

      <Card>
        <T variant="heading">{t('survey.photos', { count: photos.length, max: MAX_PHOTOS })}</T>
        <Row>
          <Button label={t('survey.takePhoto')} variant="secondary" onPress={() => void addPhoto(true)} disabled={photos.length >= MAX_PHOTOS} style={styles.flex} />
          <Button label={t('survey.pickPhoto')} variant="secondary" onPress={() => void addPhoto(false)} disabled={photos.length >= MAX_PHOTOS} style={styles.flex} />
        </Row>
        {permError ? <T accessibilityRole="alert" style={{ color: colors.danger }}>{permError}</T> : null}
        <Row style={styles.wrap}>
          {photos.map((uri, i) => (
            <View key={uri} style={styles.thumbWrap}>
              <Image source={{ uri }} style={styles.thumb} accessibilityLabel={t('survey.photoN', { n: i + 1 })} />
              <Button label={t('common.remove')} variant="ghost" onPress={() => setPhotos((p) => p.filter((x) => x !== uri))} />
            </View>
          ))}
        </Row>
      </Card>

      <Card>
        <T variant="heading">{t('survey.checklist')}</T>
        <Button label={t('survey.placementGuide')} variant="ghost" onPress={onOpenGuide} />
        {cams.map((c, idx) => (
          <View key={idx} style={[styles.cam, { borderColor: colors.border }]}>
            <TextInput
              value={c.camera_label}
              onChangeText={(v) => setCams((cs) => cs.map((x, j) => (j === idx ? { ...x, camera_label: v } : x)))}
              accessibilityLabel={t('survey.cameraLabel', { n: idx + 1 })}
              style={inputStyle}
              maxLength={60}
            />
            <Row style={styles.wrap}>
              {PURPOSES.map((p) => (
                <Button key={p} label={t(`survey.purpose.${p}`)} variant={c.purpose === p ? 'primary' : 'secondary'} onPress={() => setCams((cs) => cs.map((x, j) => (j === idx ? { ...x, purpose: p } : x)))} />
              ))}
            </Row>
            {(['focus_ok', 'angle_ok', 'ir_ok'] as const).map((k) => (
              <Row key={k} style={styles.between}>
                <T style={styles.flex}>{t(`survey.check.${k}`)}</T>
                <Switch value={c[k]} onValueChange={(v) => setCams((cs) => cs.map((x, j) => (j === idx ? { ...x, [k]: v } : x)))} accessibilityLabel={`${c.camera_label}: ${t(`survey.check.${k}`)}`} />
              </Row>
            ))}
            <Button label={t('common.remove')} variant="ghost" onPress={() => setCams((cs) => cs.filter((_, j) => j !== idx))} />
          </View>
        ))}
        <Button
          label={t('survey.addCamera')}
          variant="secondary"
          onPress={() => setCams((cs) => [...cs, { camera_label: t('survey.cameraDefault', { n: cs.length + 1 }), channel: cs.length + 1, purpose: 'general', focus_ok: false, angle_ok: false, ir_ok: false }])}
          testID="add-camera"
        />
      </Card>

      <Field label={t('survey.notes')}>
        <TextInput value={notes} onChangeText={setNotes} multiline accessibilityLabel={t('survey.notes')} style={[inputStyle, styles.notes]} maxLength={2000} />
      </Field>

      {errors.length ? (
        <View accessibilityRole="alert">
          {errors.map((e) => (
            <T key={e} style={{ color: colors.danger }}>• {e}</T>
          ))}
        </View>
      ) : null}
      <Button
        label={online ? t('survey.submit') : t('survey.submitOffline')}
        busy={submit.isPending}
        onPress={() => {
          const e = validate();
          setErrors(e);
          if (e.length === 0) submit.mutate();
        }}
        testID="submit-survey"
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  field: { gap: spacing.xs },
  input: { minHeight: MIN_TOUCH, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md },
  notes: { minHeight: 96, textAlignVertical: 'top', paddingTop: spacing.sm },
  wrap: { flexWrap: 'wrap' },
  between: { justifyContent: 'space-between', minHeight: MIN_TOUCH },
  flex: { flex: 1 },
  thumbWrap: { alignItems: 'center' },
  thumb: { width: 88, height: 88, borderRadius: radius.sm },
  cam: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.sm, gap: spacing.xs },
});
