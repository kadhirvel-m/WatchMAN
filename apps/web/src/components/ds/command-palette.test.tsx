import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommandPalette, type CommandGroup } from './command-palette';

function Harness({ groups }: { groups: CommandGroup[] }) {
  const [open, setOpen] = useState(false);
  return <CommandPalette open={open} onOpenChange={setOpen} groups={groups} label="Search and commands" placeholder="Search…" emptyText="Nothing matches" footer={{ navigate: 'navigate', select: 'open', close: 'close' }} />;
}

function build() {
  const go = vi.fn();
  const groups: CommandGroup[] = [
    { id: 'nav', heading: 'Go to', items: [{ id: 'dash', label: 'Dashboard', onSelect: () => go('dashboard') }, { id: 'live', label: 'Live wall', onSelect: () => go('live') }] },
    { id: 'alerts', heading: 'Open alerts', items: [{ id: 'a1', label: 'Tray out for 14 min at Counter 2', hint: 'T. Nagar Showroom', keywords: ['high'], onSelect: () => go('a1') }] },
    { id: 'actions', heading: 'Actions', items: [{ id: 'theme', label: 'Switch to light theme', keywords: ['day'], onSelect: () => go('theme') }] },
    { id: 'empty', heading: 'Sites', items: [] },
  ];
  return { go, groups };
}

describe('CommandPalette', () => {
  it('opens with Ctrl+K / ⌘K, lists grouped commands and closes with Escape', async () => {
    const user = userEvent.setup();
    const { groups } = build();
    render(<Harness groups={groups} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.keyboard('{Control>}k{/Control}');
    expect(await screen.findByRole('dialog', { name: 'Search and commands' })).toBeInTheDocument();
    expect(screen.getByText('Go to')).toBeInTheDocument();
    expect(screen.getByText('Open alerts')).toBeInTheDocument();
    expect(screen.queryByText('Sites')).toBeNull(); // empty groups are not rendered
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.keyboard('{Meta>}k{/Meta}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('filters by label, hint and keywords, then runs the selected command with Enter', async () => {
    const user = userEvent.setup();
    const { go, groups } = build();
    render(<Harness groups={groups} />);
    await user.keyboard('{Control>}k{/Control}');
    const input = await screen.findByPlaceholderText('Search…');
    await user.type(input, 'nagar');
    await waitFor(() => expect(screen.queryByText('Dashboard')).toBeNull());
    expect(screen.getByText('Tray out for 14 min at Counter 2')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(go).toHaveBeenCalledWith('a1');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('navigates with the arrow keys and shows an empty state', async () => {
    const user = userEvent.setup();
    const { go, groups } = build();
    render(<Harness groups={groups} />);
    await user.keyboard('{Control>}k{/Control}');
    await screen.findByRole('dialog');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(go).toHaveBeenCalledWith('live');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await screen.findByPlaceholderText('Search…'), 'qqqq');
    expect(await screen.findByText('Nothing matches')).toBeInTheDocument();
  });
});
