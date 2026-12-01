import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmDialog } from './confirm-dialog';
import { renderWithProviders } from '@/test/render';
import { ApiError } from '@/lib/api/client';

describe('<ConfirmDialog> for destructive / emergency actions', () => {
  it('requires a reason, offers expiry and passes both to onConfirm', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(<ConfirmDialog trigger={<button>Mute</button>} title="Mute alerts?" confirmLabel="Mute now" requireReason durations={[15, 60]} onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: 'Mute' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('Mute alerts?');
    await user.click(screen.getByRole('button', { name: 'Mute now' }));
    expect(await screen.findByText('Give a reason of at least 5 characters.')).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox', { name: /Reason/ }), 'Shop renovation');
    await user.selectOptions(screen.getByRole('combobox', { name: /Automatically ends after/ }), '60');
    await user.click(screen.getByRole('button', { name: 'Mute now' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ reason: 'Shop renovation', durationMin: 60 }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('type-to-confirm phrase blocks accidental panic', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<ConfirmDialog trigger={<button>Panic</button>} title="Panic?" confirmLabel="Trigger" confirmPhrase="PANIC" onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: 'Panic' }));
    await user.type(screen.getByRole('textbox', { name: /Type PANIC to confirm/ }), 'PANI');
    await user.click(screen.getByRole('button', { name: 'Trigger' }));
    expect(await screen.findByText('The confirmation text does not match.')).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps the dialog open and shows the error when the action fails', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ConfirmDialog trigger={<button>Delete</button>} title="Delete?" confirmLabel="Delete it" destructive onConfirm={() => Promise.reject(new ApiError({ title: 'forbidden', status: 403 }))} />,
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(await screen.findByText('You don’t have permission to do this.')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('Escape closes the dialog (keyboard support)', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ConfirmDialog trigger={<button>Go</button>} title="Sure?" confirmLabel="Yes" onConfirm={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});
