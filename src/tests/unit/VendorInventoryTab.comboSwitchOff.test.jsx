import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const tableOptions = vi.hoisted(() => ({ current: null }));

vi.mock('@/lib/currencyService', () => ({ getLiveConversionRate: vi.fn(async () => 1) }));
vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k) => k, language: 'en' }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { email: 'a@b.com' }, isSuperAdmin: true }) }));
vi.mock('@/contexts/CurrencyContext', () => ({
  useCurrency: () => ({
    convertAmountAsync: vi.fn().mockResolvedValue(0),
    getCurrencyById: () => ({ id: 'usd', code: 'USD', symbol: '$' })
  })
}));
vi.mock('@/components/ui/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/lib/imageUtils', () => ({ validateAndProcessImage: vi.fn() }));
vi.mock('@/lib/imageStorage', () => ({ isImageUploadError: () => false, getImageUploadMessageKey: () => 'images.uploadFailed' }));
vi.mock('@/lib/productService', () => ({
  countCombosDeactivatedByProduct: vi.fn(),
  createProduct: vi.fn(),
  deleteProduct: vi.fn(),
  setProductActiveState: vi.fn(),
  updateProduct: vi.fn()
}));
vi.mock('@/lib/bulkDeleteService', () => ({ bulkDeleteProducts: vi.fn(), previewBulkDeleteProducts: vi.fn() }));
vi.mock('@/lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('@/components/tables/BulkDeleteBar', () => ({ default: () => null }));
vi.mock('@/components/vendor/ProductTableConfig', () => ({
  getTableColumns: (_t, _language, _currencies, options) => {
    tableOptions.current = options;
    return [];
  },
  getModalColumns: () => []
}));
vi.mock('@/components/tables/ResponsiveTableWrapper', () => ({
  default: ({ data = [] }) => (
    <div>
      {data.map((row) => (
        <button key={row.id} onClick={() => tableOptions.current.onToggleActive(row, !row.is_active)}>{`toggle-${row.id}`}</button>
      ))}
    </div>
  )
}));

import VendorInventoryTab from '@/components/vendor/VendorInventoryTab';
import { toast } from '@/components/ui/use-toast';
import { countCombosDeactivatedByProduct, setProductActiveState } from '@/lib/productService';

const product = {
  id: 'p1', name_es: 'Huevos', name_en: 'Eggs', base_price: 10, base_currency_id: 'usd',
  category_id: 'c1', category: { id: 'c1', name_es: 'A', name_en: 'A' },
  profit_margin: 30, final_price: 13, stock: 5, is_active: true
};

let onProductsRefresh;

const renderTab = (row = product) => {
  onProductsRefresh = vi.fn().mockResolvedValue(undefined);
  return render(
    <VendorInventoryTab
      products={[row]}
      categories={[{ id: 'c1', name_es: 'A', name_en: 'A', profit_margin: 25 }]}
      currencies={[{ id: 'usd', code: 'USD', symbol: '$', is_base: true }]}
      visualSettings={{}}
      baseCurrencyId="usd"
      selectedCurrency="usd"
      exchangeRates={[]}
      financialSettings={{ productProfit: 45, comboProfit: 35 }}
      onSelectedCurrencyChange={vi.fn()}
      onProductsRefresh={onProductsRefresh}
    />
  );
};

describe('VendorInventoryTab: combos switched off when a product is deactivated', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setProductActiveState.mockResolvedValue({});
  });

  it('tells the admin how many combos were switched off with the product', async () => {
    countCombosDeactivatedByProduct.mockResolvedValue(13);
    renderTab();

    fireEvent.click(screen.getByText('toggle-p1'));

    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(countCombosDeactivatedByProduct).toHaveBeenCalledWith('p1');
    expect(toast.mock.calls[0][0].description).toBe('Eggs deactivated. vendor.combosSwitchedOff 13');
  });

  it('keeps the plain message when no combo was affected', async () => {
    countCombosDeactivatedByProduct.mockResolvedValue(0);
    renderTab();

    fireEvent.click(screen.getByText('toggle-p1'));

    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0][0].description).toBe('Eggs deactivated');
  });

  it('does not count anything when the product is activated', async () => {
    renderTab({ ...product, is_active: false });

    fireEvent.click(screen.getByText('toggle-p1'));

    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(countCombosDeactivatedByProduct).not.toHaveBeenCalled();
    expect(toast.mock.calls[0][0].description).toBe('Eggs activated');
  });

  it('still reports the deactivation and refreshes the list when the count fails', async () => {
    countCombosDeactivatedByProduct.mockRejectedValue(new Error('rls'));
    renderTab();

    fireEvent.click(screen.getByText('toggle-p1'));

    await waitFor(() => expect(onProductsRefresh).toHaveBeenCalledWith(true));
    expect(toast.mock.calls[0][0].description).toBe('Eggs deactivated');
  });
});
