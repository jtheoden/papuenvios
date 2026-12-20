import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

const USD = 'usd-id';
const CUP = 'cup-id';

const state = { products: [], combos: [], catalogError: null, addToCart: vi.fn() };

vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (key) => key, language: 'en' })
}));
vi.mock('@/contexts/BusinessContext', () => ({
  useBusiness: () => ({
    products: state.products,
    combos: state.combos,
    categories: [],
    addToCart: state.addToCart,
    refreshProducts: vi.fn(),
    visualSettings: {},
    catalogError: state.catalogError
  })
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, isAdmin: false }) }));
vi.mock('@/contexts/CurrencyContext', () => ({
  useCurrency: () => ({
    selectedCurrency: USD,
    setSelectedCurrency: vi.fn(),
    currencySymbol: '$',
    currencyCode: 'USD',
    convertAmount: (amount, from, to) => (from === to ? amount : amount * 2),
    currencyMap: new Map([[USD, { id: USD, is_base: true }], [CUP, { id: CUP }]])
  })
}));
vi.mock('@/hooks/useUserDiscounts', () => ({
  useUserDiscounts: () => ({ categoryInfo: { category: 'regular' }, categoryDiscountPercent: 0 })
}));
vi.mock('@/components/ui/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/components/CurrencySelector', () => ({ default: () => null }));
vi.mock('@/components/PriceDisplay', () => ({ default: () => null }));
vi.mock('@/lib/storage', () => ({ uploadProductImage: vi.fn(), deleteProductImage: vi.fn() }));
vi.mock('@/lib/productService', () => ({ setProductImageUrl: vi.fn() }));
vi.mock('@/lib/imageUtils', () => ({ validateAndProcessImage: vi.fn() }));

import ProductsPage from '@/components/ProductsPage';

const product = (overrides = {}) => ({
  id: 'p1', name_es: 'Arroz', name_en: 'Rice', final_price: 4.5, base_currency_id: USD, stock: 10, ...overrides
});
const combo = (overrides = {}) => ({
  id: 'c1', name: 'Combo Uno', products: ['p1'], productQuantities: { p1: 2 }, finalPrice: 8, is_active: true, ...overrides
});



const cardOf = (name) => screen.getByText(name).closest('div.glass-effect');

describe('ProductsPage shows every combo at once, like products (no hidden horizontal scroll)', () => {
  beforeEach(() => {
    state.products = [product()];
    state.combos = ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco'].map((n, i) => combo({ id: `c${i}`, name: `Combo ${n}` }));
    state.catalogError = null;
  });

  it('renders all combos in a wrapping grid, not a horizontal scroller', () => {
    const { container } = render(<ProductsPage onNavigate={vi.fn()} />);
    ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco'].forEach((n) => expect(screen.getByText(`Combo ${n}`)).toBeInTheDocument());
    expect(container.querySelector('.overflow-x-auto')).toBeNull();
    const grid = screen.getByText('Combo Uno').closest('.grid');
    expect(grid).not.toBeNull();
    expect(grid.className).toMatch(/lg:grid-cols-3/);
  });

  it('has no scroll-left/right buttons', () => {
    render(<ProductsPage onNavigate={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'products.scrollLeft' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'products.scrollRight' })).toBeNull();
  });
});

const manyCombos = (n) => Array.from({ length: n }, (_, i) => combo({ id: `m${i}`, name: `Combo M${i}` }));
const shown = (n) => Array.from({ length: n }, (_, i) => screen.queryByText(`Combo M${i}`)).filter(Boolean).length;

describe('ProductsPage combos zone shows an excerpt that can be expanded', () => {
  beforeEach(() => {
    state.products = [product()];
    state.catalogError = null;
  });

  it('shows only the first 6 combos and an expandable "view all" control when there are more', () => {
    state.combos = manyCombos(9);
    render(<ProductsPage onNavigate={vi.fn()} />);
    expect(shown(9)).toBe(6);
    const toggle = screen.getByRole('button', { name: 'products.viewAllCombos' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls');
    expect(document.getElementById(toggle.getAttribute('aria-controls'))).not.toBeNull();
    // products stay below the combos zone
    expect(screen.getByText('Rice')).toBeInTheDocument();
  });

  it('expands to every combo and collapses back', () => {
    state.combos = manyCombos(9);
    render(<ProductsPage onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'products.viewAllCombos' }));
    expect(shown(9)).toBe(9);
    const toggle = screen.getByRole('button', { name: 'products.showFewerCombos' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    expect(shown(9)).toBe(6);
  });

  it('styles the toggle with the inverted theme brand tokens (dark background, gold text) in both states', () => {
    state.combos = manyCombos(9);
    render(<ProductsPage onNavigate={vi.fn()} />);
    const expectInverted = (button) => {
      const classes = button.className.split(' ');
      expect(classes).toContain('bg-brand-foreground');
      expect(classes).toContain('text-brand');
      expect(classes).toContain('hover:underline');
      expect(classes).not.toContain('bg-brand');
      expect(classes).not.toContain('text-brand-foreground');
      expect(classes).not.toContain('hover:bg-brand-hover');
    };
    const expand = screen.getByRole('button', { name: 'products.viewAllCombos' });
    expectInverted(expand);
    fireEvent.click(expand);
    expectInverted(screen.getByRole('button', { name: 'products.showFewerCombos' }));
  });

  it('keeps the combo cards on the brand palette: no purple or pink, gold badge with dark text, dark price', () => {
    state.combos = manyCombos(3);
    render(<ProductsPage onNavigate={vi.fn()} />);
    const zone = document.getElementById('combos-zone');
    expect(zone.innerHTML).not.toMatch(/purple|pink/);
    const badges = screen.getAllByText('products.comboBadge');
    expect(badges).toHaveLength(3);
    const badgeClasses = badges[0].className.split(' ');
    ['bg-brand', 'text-brand-foreground', 'ring-1', 'ring-white', 'pointer-events-none'].forEach((c) =>
      expect(badgeClasses).toContain(c));
    const price = zone.querySelector('p.text-2xl');
    expect(price.className.split(' ')).toContain('text-brand-ink');
  });

  it('shows no toggle when all combos fit in the excerpt', () => {
    state.combos = manyCombos(6);
    render(<ProductsPage onNavigate={vi.fn()} />);
    expect(shown(6)).toBe(6);
    expect(screen.queryByRole('button', { name: 'products.viewAllCombos' })).toBeNull();
  });

  it('shows every matching combo while searching, even beyond the excerpt', () => {
    state.combos = manyCombos(9);
    render(<ProductsPage onNavigate={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('products.searchPlaceholder'), { target: { value: 'Combo M' } });
    expect(shown(9)).toBe(9);
    expect(screen.queryByRole('button', { name: 'products.viewAllCombos' })).toBeNull();
  });
});

describe('ProductsPage cards are operable with the keyboard', () => {
  beforeEach(() => {
    state.products = [product()];
    state.combos = [combo()];
    state.catalogError = null;
  });

  it('opens a combo through a real button named after it, exactly once', () => {
    const onNavigate = vi.fn();
    render(<ProductsPage onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button', { name: 'Combo Uno' }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('product-detail', { itemId: 'c1', itemType: 'combo' });
  });

  it('opens a product through a real button named after it, exactly once', () => {
    const onNavigate = vi.fn();
    render(<ProductsPage onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rice' }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('product-detail', { itemId: 'p1', itemType: 'product' });
  });

  it('adding to cart does not also navigate', () => {
    const onNavigate = vi.fn();
    render(<ProductsPage onNavigate={onNavigate} />);
    fireEvent.click(within(cardOf('Rice')).getByRole('button', { name: 'products.addToCart' }));
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('translates the COMBO badge instead of hardcoding it', () => {
    render(<ProductsPage onNavigate={vi.fn()} />);
    expect(within(cardOf('Combo Uno')).getByText('products.comboBadge')).toBeInTheDocument();
    expect(screen.queryByText('COMBO')).toBeNull();
  });

  it('translates the products heading instead of hardcoding it', () => {
    render(<ProductsPage onNavigate={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 2, name: /products\.productsHeading/ })).toBeInTheDocument();
  });

  it('names the category filter for assistive tech', () => {
    render(<ProductsPage onNavigate={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'products.categoryFilter' })).toBeInTheDocument();
  });
});
