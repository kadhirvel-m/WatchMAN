import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DvrWizard } from './dvr-wizard';
import { renderWithProviders } from '@/test/render';
import { getTestDb } from '@/test/msw';

describe('Add DVR wizard', () => {
  it('validates each step, explains auth failures (V02) and creates cameras', async () => {
    const user = userEvent.setup();
    renderWithProviders(<DvrWizard />);
    await user.click(screen.getByRole('radio', { name: 'Hikvision' }));
    await user.click(screen.getByRole('button', { name: /Next/ }));

    // host step validation
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(await screen.findAllByText('This field is required.')).not.toHaveLength(0);
    await user.selectOptions(screen.getByRole('combobox', { name: /Site/ }), 'T. Nagar Showroom');
    await user.type(screen.getByRole('textbox', { name: /Address/ }), '999.1.1.1');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(await screen.findByText('Enter a valid IP address or hostname.')).toBeInTheDocument();
    await user.clear(screen.getByRole('textbox', { name: /Address/ }));
    await user.type(screen.getByRole('textbox', { name: /Address/ }), '10.8.0.30');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    // credentials
    await user.type(await screen.findByLabelText(/DVR username/), 'viewer');
    await user.type(screen.getByLabelText(/DVR password/), 'wrong');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    // test connection: auth failure guidance, Next disabled
    await user.click(await screen.findByTestId('test-connection'));
    expect(await screen.findByText('Wrong username or password')).toBeInTheDocument();
    expect(screen.getByText(/WatchMAN stops trying/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled();

    // fix password
    await user.click(screen.getByRole('button', { name: /Back/ }));
    await user.clear(screen.getByLabelText(/DVR password/));
    await user.type(screen.getByLabelText(/DVR password/), 'correct-horse');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await user.click(await screen.findByTestId('test-connection'));
    expect(await screen.findByTestId('test-ok')).toHaveTextContent('DS-7608NI');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    // channel count (from the RTSP test) + naming
    expect(await screen.findByText(/The recorder reports 4 channels/)).toBeInTheDocument();
    await user.click(await screen.findByTestId('discover'));
    const names = await screen.findAllByRole('textbox', { name: 'Camera name' });
    expect(names).toHaveLength(4);
    await user.clear(names[1]!);
    await user.type(names[1]!, 'Camera 1');
    await user.click(screen.getByTestId('create-cameras'));
    expect(await screen.findByText('Each camera needs a unique name.')).toBeInTheDocument();
    await user.clear(names[1]!);
    await user.type(names[1]!, 'Gate');
    await user.click(screen.getByRole('checkbox', { name: 'Include channel 4' }));
    const before = getTestDb().cameras.length;
    const recorders = getTestDb().recorders.length;
    await user.click(screen.getByTestId('create-cameras'));
    expect(await screen.findByRole('status')).toHaveTextContent('3 cameras added');
    expect(getTestDb().cameras.length).toBe(before + 3);
    expect(getTestDb().recorders.length).toBe(recorders + 1);
    expect(getTestDb().recorders.at(-1)?.has_credentials).toBe(true);
  });
});
