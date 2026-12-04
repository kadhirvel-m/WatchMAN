/**
 * Face-enrolment rejection reasons: the web list equals the contract enum (contracts/schemas/face.enrol.result.json),
 * every reason and job error has an en and ta message, and the enrolment screen polls the job and shows the
 * worker's per-photo reasons.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import { http, HttpResponse } from 'msw';
import { getTestDb, server } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import en from '@/messages/en/org.json';
import ta from '@/messages/ta/org.json';
import { FACE_JOB_ERRORS, FACE_REJECTION_REASONS, isFaceJobPending, mergeRejections } from './face-reasons';
import { FaceEnrolmentView } from './face-view';

const contract = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'contracts', 'schemas', 'face.enrol.result.json'), 'utf8')) as {
  $defs: { rejection_reason: { enum: string[] } };
  properties: { error: { enum: (string | null)[] } };
};

describe('face rejection reasons', () => {
  it('match the contract enum exactly', () => {
    expect([...FACE_REJECTION_REASONS].sort()).toEqual([...contract.$defs.rejection_reason.enum].sort());
    expect([...FACE_JOB_ERRORS].sort()).toEqual(contract.properties.error.enum.filter((e): e is string => e !== null).sort());
  });
  it.each([['en', en], ['ta', ta]] as const)('have %s messages for every reason, job state and job error', (_l, msgs) => {
    const f = msgs.faceEnrolment as { reason: Record<string, string>; job: Record<string, string>; jobError: Record<string, string> };
    for (const r of FACE_REJECTION_REASONS) expect(f.reason[r], r).toBeTruthy();
    for (const e of FACE_JOB_ERRORS) expect(f.jobError[e], e).toBeTruthy();
    for (const s of ['queued', 'processing', 'enrolled', 'failed']) expect(f.job[s], s).toBeTruthy();
  });
  it('merges pre-check and worker rejections by index, pre-check first', () => {
    const m = mergeRejections([{ index: 1, reason: 'too_large' }], [{ index: 1, reason: 'blurry' }, { index: 0, reason: 'no_face' }]);
    expect([...m.entries()].sort()).toEqual([[0, 'no_face'], [1, 'too_large']]);
    expect(isFaceJobPending('processing')).toBe(true);
    expect(isFaceJobPending('enrolled')).toBe(false);
  });
});

describe('face enrolment screen', () => {
  it('polls the job and shows the worker reasons per photo', async () => {
    const db = getTestDb();
    const staffId = db.staffConsents.find((c) => c.purpose === 'face_attendance' && !c.withdrawn_at && db.staff.some((s) => s.id === c.staff_id && s.tenant_id === TENANT_LAKSHMI))?.staff_id;
    expect(staffId).toBeTruthy();
    // jsdom drops multipart file names, so the job is scripted here (the demo mock keys reasons off file names).
    const jobId = '7d0f6a4e-1c55-4c1e-9a52-9c2f2b3f0a11';
    let polls = 0;
    server.use(
      http.post('*/api/v1/staff/:id/face-templates', () => HttpResponse.json({ staff_id: staffId, job_id: jobId, status: 'queued', accepted: 2, rejected: [{ index: 2, reason: 'too_large' }] }, { status: 202 })),
      http.get('*/api/v1/staff/:id/face-templates/jobs/:job', () => {
        polls++;
        const done = polls > 1;
        return HttpResponse.json({
          staff_id: staffId, job_id: jobId, status: done ? 'enrolled' : 'processing', accepted: 2, templates: done ? 1 : 0,
          rejected: done ? [{ index: 1, reason: 'blurry' }, { index: 2, reason: 'too_large' }] : [{ index: 2, reason: 'too_large' }],
          error: null, created_at: '2026-12-04T10:00:00Z', finished_at: done ? '2026-12-04T10:00:03Z' : null,
        });
      }),
    );
    renderWithProviders(<FaceEnrolmentView id={staffId!} />, { locale: 'en' });
    const input = await screen.findByTestId('face-file', {}, { timeout: 5000 });
    const files = ['front.jpg', 'side.jpg', 'big.jpg'].map((n) => new File(['x'], n, { type: 'image/jpeg' }));
    fireEvent.change(input, { target: { files } });
    fireEvent.click(await screen.findByTestId('enrol'));
    await waitFor(() => expect(screen.getByTestId('face-job-status').textContent).toMatch(/Processing/));
    await waitFor(() => expect(screen.getByTestId('face-job-status').textContent).toMatch(/Enrolled/), { timeout: 9000 });
    expect(screen.getByTestId('face-reason-1').textContent).toBe('Photo is blurred');
    expect(screen.getByTestId('face-reason-2').textContent).toBe('File too large');
    expect(polls).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId('face-reason-0')).toBeNull();
  }, 15000);
});
