import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';

const state = vi.hoisted(() => ({ language: 'es', isAdmin: true }));
const service = vi.hoisted(() => ({
  listComboReactivationCandidates: vi.fn(),
  reactivateCombos: vi.fn()
}));
const toast = vi.hoisted(() => vi.fn());

vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key) => key, language: state.language }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isAdmin: state.isAdmin }) }));
vi.mock('@/lib/comboService', () => service);
vi.mock('@/components/ui/use-toast', () => ({ toast }));

import CombosReadyPanel from '@/components/vendor/CombosReadyPanel';

const candidate = (id, name, product) => ({
  combo_id: id, name_es: name, name_en: `${name} EN`,
  by_product_id: `p-${id}`, by_product_name_es: product, by_product_name_en: `${product} EN`
});

describe('CombosReadyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.language = 'es';
    state.isAdmin = true;
    service.listComboReactivationCandidates.mockResolvedValue([]);
    service.reactivateCombos.mockResolvedValue([]);
  });

  it('renders nothing when no switched-off combo is complete again', async () => {
    const { container } = render(<CombosReadyPanel refreshKey={1} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('does not even ask the server when the user is not an admin', async () => {
    state.isAdmin = false;
    const { container } = render(<CombosReadyPanel refreshKey={1} />);
    await Promise.resolve();
    expect(service.listComboReactivationCandidates).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('lists every ready combo with the product that switched it off, in the active language', async () => {
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos'), candidate('y', 'Combo Y', 'Helado')]);
    render(<CombosReadyPanel refreshKey={1} />);

    const region = await screen.findByRole('region', { name: /vendor\.comboReady\.title/ });
    expect(within(region).getByText('Combo X')).toBeInTheDocument();
    expect(within(region).getByText('Helado')).toBeInTheDocument();
    expect(within(region).getAllByRole('listitem')).toHaveLength(2);
  });

  it('uses the English names when the language is English', async () => {
    state.language = 'en';
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    render(<CombosReadyPanel refreshKey={1} />);

    expect(await screen.findByText('Combo X EN')).toBeInTheDocument();
    expect(screen.getByText('Huevos EN')).toBeInTheDocument();
  });

  it('activates a single combo and refreshes the list', async () => {
    service.listComboReactivationCandidates
      .mockResolvedValueOnce([candidate('x', 'Combo X', 'Huevos'), candidate('y', 'Combo Y', 'Helado')])
      .mockResolvedValueOnce([candidate('y', 'Combo Y', 'Helado')]);
    service.reactivateCombos.mockResolvedValue([{ combo_id: 'x', reactivated: true, reason: null }]);
    const onReactivated = vi.fn();
    render(<CombosReadyPanel refreshKey={1} onReactivated={onReactivated} />);

    const row = (await screen.findByText('Combo X')).closest('li');
    fireEvent.click(within(row).getByRole('button', { name: /vendor\.comboReady\.activate/ }));

    await waitFor(() => expect(service.reactivateCombos).toHaveBeenCalledWith(['x']));
    await waitFor(() => expect(screen.queryByText('Combo X')).toBeNull());
    expect(screen.getByText('Combo Y')).toBeInTheDocument();
    expect(onReactivated).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'vendor.comboReactivation.done' }));
  });

  it('moves focus to the panel heading after activating one combo while others remain', async () => {
    service.listComboReactivationCandidates
      .mockResolvedValueOnce([candidate('x', 'Combo X', 'Huevos'), candidate('y', 'Combo Y', 'Helado')])
      .mockResolvedValueOnce([candidate('y', 'Combo Y', 'Helado')]);
    service.reactivateCombos.mockResolvedValue([{ combo_id: 'x', reactivated: true, reason: null }]);
    render(<CombosReadyPanel refreshKey={1} />);

    fireEvent.click(await screen.findByRole('button', { name: 'vendor.comboReady.activate Combo X' }));

    await waitFor(() => expect(screen.getByRole('heading', { name: /vendor\.comboReady\.title/ })).toHaveFocus());
  });

  it('activates all of them at once', async () => {
    service.listComboReactivationCandidates
      .mockResolvedValueOnce([candidate('x', 'Combo X', 'Huevos'), candidate('y', 'Combo Y', 'Helado')])
      .mockResolvedValueOnce([]);
    service.reactivateCombos.mockResolvedValue([
      { combo_id: 'x', reactivated: true, reason: null }, { combo_id: 'y', reactivated: true, reason: null }
    ]);
    render(<CombosReadyPanel refreshKey={1} />);

    fireEvent.click(await screen.findByRole('button', { name: /vendor\.comboReady\.activateAll/ }));

    await waitFor(() => expect(service.reactivateCombos).toHaveBeenCalledWith(['x', 'y']));
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  });

  it('keeps the panel and warns when the server refuses one (a component ran out meanwhile)', async () => {
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    service.reactivateCombos.mockResolvedValue([{ combo_id: 'x', reactivated: false, reason: 'not_available' }]);
    render(<CombosReadyPanel refreshKey={1} />);

    fireEvent.click(await screen.findByRole('button', { name: 'vendor.comboReady.activate Combo X' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', title: 'vendor.comboReactivation.notActivated' })));
    expect(screen.getByText('Combo X')).toBeInTheDocument();
  });

  it('shows an error toast and stays usable when the call fails', async () => {
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    service.reactivateCombos.mockRejectedValue(new Error('boom'));
    render(<CombosReadyPanel refreshKey={1} />);

    const button = await screen.findByRole('button', { name: 'vendor.comboReady.activate Combo X' });
    fireEvent.click(button);

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', title: 'vendor.comboReactivation.error' })));
    expect(screen.getByRole('button', { name: 'vendor.comboReady.activate Combo X' })).not.toBeDisabled();
  });

  it('checks again when the catalog changes', async () => {
    const { rerender } = render(<CombosReadyPanel refreshKey={1} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalledTimes(1));
    rerender(<CombosReadyPanel refreshKey={2} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalledTimes(2));
  });

  it('checks again when only the products change (activating a product is what makes combos ready)', async () => {
    const { rerender } = render(<CombosReadyPanel refreshKey={1} productsKey={['a']} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalledTimes(1));
    service.listComboReactivationCandidates.mockResolvedValue([candidate('x', 'Combo X', 'Huevos')]);
    rerender(<CombosReadyPanel refreshKey={1} productsKey={['a', 'b']} />);
    expect(await screen.findByText('Combo X')).toBeInTheDocument();
    expect(service.listComboReactivationCandidates).toHaveBeenCalledTimes(2);
  });

  it('stays hidden (never breaks the tab) when the check fails', async () => {
    service.listComboReactivationCandidates.mockRejectedValue(new Error('down'));
    const { container } = render(<CombosReadyPanel refreshKey={1} />);
    await waitFor(() => expect(service.listComboReactivationCandidates).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
