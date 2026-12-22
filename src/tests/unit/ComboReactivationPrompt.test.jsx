import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';

const userEvent = { setup: () => ({ click: async (element) => fireEvent.click(element) }) };

const state = vi.hoisted(() => ({ language: 'es' }));
const service = vi.hoisted(() => ({
  listComboReactivationCandidates: vi.fn(),
  reactivateCombos: vi.fn()
}));
const toast = vi.hoisted(() => vi.fn());

vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key) => key, language: state.language }) }));
vi.mock('@/lib/comboService', () => service);
vi.mock('@/components/ui/use-toast', () => ({ toast }));

import ComboReactivationPrompt from '@/components/vendor/ComboReactivationPrompt';

const candidate = (id, name, product) => ({
  combo_id: id, name_es: name, name_en: `${name} EN`,
  by_product_id: `p-${id}`, by_product_name_es: product, by_product_name_en: `${product} EN`
});

describe('ComboReactivationPrompt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.language = 'es';
    service.listComboReactivationCandidates.mockResolvedValue([]);
    service.reactivateCombos.mockResolvedValue([]);
  });

  it('shows nothing when no switched-off combo is complete again', async () => {
    render(<ComboReactivationPrompt refreshKey={1} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a dialog listing each combo and the product that switched it off, all selected', async () => {
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos'), candidate('y', 'Combo Y', 'Helado')]);
    render(<ComboReactivationPrompt refreshKey={1} />);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('vendor.comboReactivation.title')).toBeInTheDocument();
    expect(within(dialog).getByText('Combo X')).toBeInTheDocument();
    expect(within(dialog).getByText('Huevos')).toBeInTheDocument();
    expect(within(dialog).getByText('Helado')).toBeInTheDocument();
    const boxes = within(dialog).getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    boxes.forEach((box) => expect(box).toBeChecked());
  });

  it('uses the English names when the language is English', async () => {
    state.language = 'en';
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    render(<ComboReactivationPrompt refreshKey={1} />);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Combo X EN')).toBeInTheDocument();
    expect(within(dialog).getByText('Huevos EN')).toBeInTheDocument();
  });

  it('reactivates only the selected combos, tells how many, refreshes and closes', async () => {
    const user = userEvent.setup();
    const onReactivated = vi.fn();
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos'), candidate('y', 'Combo Y', 'Helado')]);
    service.reactivateCombos.mockResolvedValue([{ combo_id: 'x', reactivated: true, reason: null }]);
    render(<ComboReactivationPrompt refreshKey={1} onReactivated={onReactivated} />);
    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('checkbox', { name: /Combo Y/ }));
    await user.click(within(dialog).getByRole('button', { name: /vendor.comboReactivation.activate/ }));

    await waitFor(() => expect(service.reactivateCombos).toHaveBeenCalledWith(['x']));
    await waitFor(() => expect(onReactivated).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'vendor.comboReactivation.done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('reports combos that could not be activated because they lost availability meanwhile', async () => {
    const user = userEvent.setup();
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    service.reactivateCombos.mockResolvedValue([{ combo_id: 'x', reactivated: false, reason: 'not_available' }]);
    render(<ComboReactivationPrompt refreshKey={1} />);

    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /vendor.comboReactivation.activate/ }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', title: 'vendor.comboReactivation.notActivated' })));
  });

  it('keeps the dialog open and says so when the request itself fails', async () => {
    const user = userEvent.setup();
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    service.reactivateCombos.mockRejectedValue(new Error('boom'));
    render(<ComboReactivationPrompt refreshKey={1} />);

    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /vendor.comboReactivation.activate/ }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', title: 'vendor.comboReactivation.error' })));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('disables the activate button when nothing is selected', async () => {
    const user = userEvent.setup();
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    render(<ComboReactivationPrompt refreshKey={1} />);
    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('checkbox'));

    expect(within(dialog).getByRole('button', { name: /vendor.comboReactivation.activate/ })).toBeDisabled();
  });

  it('"Not now" closes it and does not ask again for the same combos in this session, but does for a new one', async () => {
    const user = userEvent.setup();
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    const { rerender } = render(<ComboReactivationPrompt refreshKey={1} />);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'vendor.comboReactivation.later' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    rerender(<ComboReactivationPrompt refreshKey={2} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).toBeNull();

    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos'), candidate('y', 'Combo Y', 'Helado')]);
    rerender(<ComboReactivationPrompt refreshKey={3} />);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Combo Y')).toBeInTheDocument();
  });

  it('never breaks the page when the check fails', async () => {
    service.listComboReactivationCandidates.mockRejectedValue(new Error('rpc missing'));
    render(<ComboReactivationPrompt refreshKey={1} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
