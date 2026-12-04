/**
 * Staff face enrolment: the reason enum equals contracts/schemas/face.enrol.result.json, every reason and
 * job error has en + ta copy, and the screen follows the job and shows each photo's localized reason.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, screen } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';

import { uid } from '@/api/mock/fixtures';
import { FACE_JOB_ERRORS, FACE_REJECTION_REASONS, FaceJob } from '@/api/types-ext';
import en from '@/i18n/locales/en.json';
import ta from '@/i18n/locales/ta.json';
import { FaceEnrolmentScreen, mergeFaceRejections } from '@/screens/customer/FaceScreens';

import { renderWithProviders, setRouteParams } from '../test/utils';

const contract = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'contracts', 'schemas', 'face.enrol.result.json'), 'utf8')) as {
  $defs: { rejection_reason: { enum: string[] } };
  properties: { error: { enum: (string | null)[] } };
};

describe('face rejection reasons', () => {
  it('match the contract enum', () => {
    expect([...FACE_REJECTION_REASONS].sort()).toEqual([...contract.$defs.rejection_reason.enum].sort());
    expect([...FACE_JOB_ERRORS].sort()).toEqual(contract.properties.error.enum.filter((e): e is string => e !== null).sort());
  });
  it.each([['en', en], ['ta', ta]] as const)('have %s copy for every reason and job error', (_l, msgs) => {
    for (const r of FACE_REJECTION_REASONS) expect(msgs.face.reason[r]).toBeTruthy();
    for (const e of FACE_JOB_ERRORS) expect(msgs.face.jobError[e]).toBeTruthy();
  });
  it('reads an unknown reason from a newer server as low_quality and merges pre-check first', () => {
    const j = FaceJob.parse({ staff_id: 's', job_id: 'j', status: 'enrolled', accepted: 1, templates: 1, rejected: [{ index: 0, reason: 'sunglasses' }], error: null, created_at: '2026-12-01T00:00:00Z', finished_at: null });
    expect(j.rejected[0]!.reason).toBe('low_quality');
    expect([...mergeFaceRejections([{ index: 1, reason: 'too_large' }], [{ index: 1, reason: 'blurry' }])]).toEqual([[1, 'too_large']]);
  });
});

/** React Native's FormData keeps `{ uri, name, type }` parts in `_parts` (jest's jsdom FormData stringifies them). */
class NativeFormData {
  _parts: [string, unknown][] = [];
  append(k: string, v: unknown) {
    this._parts.push([k, v]);
  }
}

describe('face enrolment screen', () => {
  const RealFormData = global.FormData;
  beforeAll(() => {
    global.FormData = NativeFormData as unknown as typeof FormData;
  });
  afterAll(() => {
    global.FormData = RealFormData;
  });
  afterEach(() => setRouteParams({}));

  it('lists staff for people who may enrol', async () => {
    setRouteParams({});
    await renderWithProviders(<FaceEnrolmentScreen />);
    expect(await screen.findByTestId(`face-staff-${uid(30, 1)}`)).toBeOnTheScreen();
  });

  it('uploads photos, follows the job and shows the localized reason per photo', async () => {
    setRouteParams({ staff: uid(30, 1), name: 'Senthil M' });
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///front.jpg', fileName: 'front.jpg' }, { uri: 'file:///side.jpg', fileName: 'side-blurry.jpg' }, { uri: 'file:///big.jpg', fileName: 'big-too_large.jpg' }],
    });
    await renderWithProviders(<FaceEnrolmentScreen />);
    fireEvent.press(await screen.findByTestId('face-library'));
    expect(await screen.findByTestId('face-photo-2')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('face-submit'));
    expect(await screen.findByTestId('face-reason-2')).toHaveTextContent(en.face.reason.too_large);
    expect(await screen.findByText(en.face.job.enrolled, {}, { timeout: 8000 })).toBeOnTheScreen();
    expect(screen.getByTestId('face-reason-1')).toHaveTextContent(en.face.reason.blurry);
    expect(screen.queryByTestId('face-reason-0')).toBeNull();
  }, 20000);

  it('explains a missing face consent (409)', async () => {
    setRouteParams({ staff: uid(30, 3), name: 'Karthik R' });
    await renderWithProviders(<FaceEnrolmentScreen />);
    fireEvent.press(await screen.findByTestId('face-library'));
    fireEvent.press(await screen.findByTestId('face-submit'));
    expect(await screen.findByTestId('face-no-consent')).toBeOnTheScreen();
  });
});
