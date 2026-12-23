import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { createComboMock, updateComboMock, translate } = vi.hoisted(() => ({
    translate: (key) => key,
  createComboMock: vi.fn().mockResolvedValue({ id: 'new-combo' }),
  updateComboMock: vi.fn().mockResolvedValue({})
}));

vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: translate, language: 'en' })
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'a@b.com' } })
}));
vi.mock('@/contexts/BusinessContext', () => ({
  useBusiness: () => ({ refreshCombos: vi.fn() })
}));
vi.mock('@/components/ui/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/lib/imageUtils', () => ({ validateAndProcessImage: vi.fn() }));
vi.mock('@/lib/imageStorage', () => ({
  isImageUploadError: () => false,
  getImageUploadMessageKey: () => 'images.uploadFailed'
}));
vi.mock('@/lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('@/hooks/useRealtimeSubscription', () => ({ useRealtimeCombos: vi.fn() }));
vi.mock('@/lib/comboService', () => ({
  createCombo: createComboMock,
  updateCombo: updateComboMock,
  deleteCombo: vi.fn(),
  setComboActiveState: vi.fn()
}));

import VendorCombosTab from '@/components/vendor/VendorCombosTab';

const currencies = [{ id: 'usd', code: 'USD', symbol: '$', is_base: true }];
const products = [
  { id: 'a', name_es: 'Arroz', base_price: 5, final_price: 7, base_currency_id: 'usd', stock: 50 },
  { id: 'b', name_es: 'Frijol', base_price: 3, final_price: 4.2, base_currency_id: 'usd', stock: 50 }
];
// components add up to 5 x 2 + 3 = 13; the stored total is 20 (a premium over the products); own margin 25 %
const savedCombo = {
  id: 'c1', name: 'Saved', name_es: 'Saved', is_active: true,
  products: ['a', 'b'], productQuantities: { a: 2, b: 1 },
  items: [{ quantity: 2, product: products[0] }, { quantity: 1, product: products[1] }],
  baseTotalPrice: 20, profitMargin: 25, finalPrice: 25
};

const renderTab = () =>
  render(
    <VendorCombosTab
      combos={[savedCombo]}
      products={products}
      currencies={currencies}
      visualSettings={{}}
      financialSettings={{ comboProfit: 45 }}
      exchangeRates={{}}
      selectedCurrency="usd"
      onSelectedCurrencyChange={vi.fn()}
      onCombosRefresh={vi.fn().mockResolvedValue(undefined)}
    />
  );

describe('VendorCombosTab: saved combos show what the customer pays; the open form prices from its components', () => {
  it('the card shows the stored base total and the final price built on it', () => {
    renderTab();
    const card = screen.getByTestId('combo-card');
    expect(card.textContent).toContain('$20.00');
    expect(card.textContent).toContain('$25.00 USD');
    expect(card.textContent).not.toContain('16.25');
  });

  it('editing the combo previews the price of the products on screen, not the stored total, and follows every change', () => {
    renderTab();
    fireEvent.click(screen.getByLabelText('vendor.combos.edit'));

    expect(screen.getByText(/\$13\.00 USD/)).toBeInTheDocument(); // 5 x 2 + 3, not the stored 20
    expect(screen.queryByText(/\$20\.00 USD/)).toBeNull();

    fireEvent.click(document.getElementById('p-b')); // remove the second product
    expect(screen.getByText(/\$10\.00 USD/)).toBeInTheDocument();
  });
});
