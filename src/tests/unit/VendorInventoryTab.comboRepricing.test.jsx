import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
const service = vi.hoisted(() => ({
  countCombosContainingProduct: vi.fn(),
  createProduct: vi.fn(),
  deleteProduct: vi.fn(),
  setProductActiveState: vi.fn(),
  updateProduct: vi.fn()
}));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/currencyService', () => ({ getLiveConversionRate: vi.fn(async () => 1) }));
vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k) => k, language: 'en' }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { email: 'a@b.com' }, isSuperAdmin: false }) }));
vi.mock('@/contexts/CurrencyContext', () => ({
  useCurrency: () => ({
    convertAmountAsync: vi.fn().mockResolvedValue(0),
    getCurrencyById: () => ({ id: 'usd', code: 'USD', symbol: '$' })
  })
}));
vi.mock('@/components/ui/use-toast', () => ({ toast: (...a) => mocks.toast(...a) }));
vi.mock('@/lib/imageUtils', () => ({ validateAndProcessImage: vi.fn() }));
vi.mock('@/lib/imageStorage', () => ({ isImageUploadError: () => false, getImageUploadMessageKey: () => 'images.uploadFailed' }));
vi.mock('@/lib/productService', () => service);
vi.mock('@/lib/bulkDeleteService', () => ({ bulkDeleteProducts: vi.fn(), previewBulkDeleteProducts: vi.fn() }));
vi.mock('@/lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('@/components/tables/BulkDeleteBar', () => ({ default: () => null }));
vi.mock('@/components/tables/ResponsiveTableWrapper', () => ({
  default: ({ data = [], onRowClick }) => (
    <div>{data.map((row) => <button key={row.id} onClick={() => onRowClick(row)}>{`row-${row.id}`}</button>)}</div>
  )
}));

import VendorInventoryTab from '@/components/vendor/VendorInventoryTab';

const currencies = [{ id: 'usd', code: 'USD', symbol: '$', is_base: true }];
const product = {
  id: 'p1', name_es: 'Arroz', name_en: 'Rice', base_price: 10, final_price: 13, base_currency_id: 'usd',
  category_id: 'cat-1', category: { id: 'cat-1', name_es: 'A', name_en: 'A' }, profit_margin: 30, stock: 5, is_active: true
};

let onProductsRefresh;
let onCombosRefresh;
const order = [];

const renderTab = (props = {}) => {
  onProductsRefresh = vi.fn(async () => { order.push('products'); });
  onCombosRefresh = vi.fn(async () => { order.push('combos'); });
  return render(
    <VendorInventoryTab
      products={[product]}
      categories={[{ id: 'cat-1', name_es: 'A', name_en: 'A', profit_margin: 25 }]}
      currencies={currencies}
      visualSettings={{}}
      baseCurrencyId="usd"
      selectedCurrency="usd"
      exchangeRates={{}}
      financialSettings={{ productProfit: 45, comboProfit: 35 }}
      onSelectedCurrencyChange={vi.fn()}
      onProductsRefresh={onProductsRefresh}
      onCombosRefresh={onCombosRefresh}
      {...props}
    />
  );
};

const editAndSave = async (newPrice) => {
  fireEvent.click(screen.getByText('row-p1'));
  fireEvent.click(screen.getByText('common.edit').closest('button'));
  if (newPrice !== undefined) fireEvent.change(screen.getByTestId('product-base-price-input'), { target: { value: String(newPrice) } });
  fireEvent.click(screen.getByText('vendor.addProduct.save').closest('button'));
  await waitFor(() => expect(service.updateProduct).toHaveBeenCalled());
};

describe('VendorInventoryTab: combos follow a product price change', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    service.updateProduct.mockResolvedValue({});
    service.countCombosContainingProduct.mockResolvedValue(0);
  });

  it('tells the admin how many combos were repriced and reloads them after the products', async () => {
    service.countCombosContainingProduct.mockResolvedValue(3);
    renderTab();

    await editAndSave(12);

    await waitFor(() => expect(onCombosRefresh).toHaveBeenCalledWith(true));
    expect(service.countCombosContainingProduct).toHaveBeenCalledWith('p1');
    expect(mocks.toast).toHaveBeenCalledWith({ title: 'vendor.productUpdated', description: 'vendor.combosRepriced 3' });
    expect(order).toEqual(['products', 'combos']); // combos are built from the refreshed products
  });

  it('keeps the plain message when no combo contains the product', async () => {
    renderTab();

    await editAndSave(12);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.toast).toHaveBeenCalledWith({ title: 'vendor.productUpdated', description: undefined });
  });

  it('does not announce (nor count) anything when the price did not change', async () => {
    renderTab();

    await editAndSave(); // saved as it was

    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(service.countCombosContainingProduct).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith({ title: 'vendor.productUpdated', description: undefined });
  });

  it('does not count anything when the product is created', async () => {
    service.createProduct.mockResolvedValue({ id: 'new' });
    renderTab({ products: [] });

    fireEvent.click(screen.getByText('vendor.actions.addProduct').closest('button'));
    fireEvent.change(screen.getAllByPlaceholderText('vendor.addProduct.namePlaceholder')[0], { target: { value: 'Frijol' } });
    fireEvent.change(screen.getByDisplayValue('Select category'), { target: { value: 'cat-1' } });
    fireEvent.change(screen.getByTestId('product-base-price-input'), { target: { value: '3' } });
    fireEvent.click(screen.getByText('vendor.addProduct.save').closest('button'));

    await waitFor(() => expect(service.createProduct).toHaveBeenCalled());
    expect(service.countCombosContainingProduct).not.toHaveBeenCalled();
  });

  it('still saves and refreshes products when the combos callback is not provided', async () => {
    renderTab({ onCombosRefresh: undefined });

    await editAndSave(12);

    await waitFor(() => expect(onProductsRefresh).toHaveBeenCalledWith(true));
  });
});
