import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';

// ─── Mutable test state read by the mocks ───────────────────────────────────
const state = {
  clearCart: vi.fn(),
  refreshStock: vi.fn(),
  cart: [],
  zones: [],
  pick: { province: '', municipality: '' },
  removeFromCart: vi.fn(),
  updateCartQuantity: vi.fn(),
  replaceCart: vi.fn(),
  availability: { status: 'idle', result: null, snapshot: null, recheck: vi.fn() },
};

const USD = 'usd-id';
const VALID_PHONE = '+13055551234';

let nextId = 1;
const zone = (province, municipality, cost) => ({
  id: nextId++,
  province_name: province,
  municipality_name: municipality,
  shipping_cost: cost,
  free_shipping: false,
  is_active: true,
});

const liveZones = () => [
  zone('Artemisa', null, 0),
  zone('Camagüey', null, 0),
  zone('Camagüey', 'Guáimaro', 6),
];

// ─── Context mocks ───────────────────────────────────────────────────────────
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (key) => key, language: 'es' }),
}));

vi.mock('@/contexts/BusinessContext', () => ({
  useBusiness: () => ({
    cart: state.cart,
    updateCartQuantity: (...args) => state.updateCartQuantity(...args),
    removeFromCart: (...args) => state.removeFromCart(...args),
    replaceCart: (...args) => state.replaceCart(...args),
    clearCart: state.clearCart,
    refreshStock: state.refreshStock,
    financialSettings: { productProfit: 40, comboProfit: 35 },
    zelleAccounts: [],
    visualSettings: {},
    businessInfo: {},
    notificationSettings: {},
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, user: { id: 'u1', email: 'u@test.com' } }),
}));

vi.mock('@/contexts/CurrencyContext', () => ({
  useCurrency: () => ({
    selectedCurrency: USD,
    setSelectedCurrency: vi.fn(),
    currencies: [{ id: USD, code: 'USD', is_base: true }],
    currencyCode: 'USD',
    currencySymbol: '$',
    convertAmount: (amount) => amount,
  }),
}));

vi.mock('@/contexts/ModalContext', () => ({
  useModal: () => ({ showModal: vi.fn().mockResolvedValue(true) }),
}));

vi.mock('@/hooks/useUserDiscounts', () => ({
  useUserDiscounts: () => ({ categoryInfo: { category: 'regular' }, categoryDiscountPercent: 0 }),
}));

// ─── Service / helper mocks ──────────────────────────────────────────────────
vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/hooks/useCartAvailability', () => ({ useCartAvailability: () => state.availability }));
vi.mock('@/lib/shippingService', () => ({
  getActiveShippingZones: vi.fn(async () => state.zones),
  calculateShippingCost: vi.fn(async (province, _total, municipality) => {
    const rows = state.zones.filter((z) => z.province_name === province);
    const row = rows.find((z) => z.municipality_name === municipality) || rows.find((z) => !z.municipality_name);
    return { cost: parseFloat(row.shipping_cost) };
  }),
}));
vi.mock('@/lib/cubanLocations', () => ({ getMunicipalitiesByProvince: () => [] }));
vi.mock('@/lib/currencyService', () => ({ convertCurrency: vi.fn(async (amount) => amount) }));
vi.mock('@/lib/whatsappService', async (importOriginal) => ({
  ...(await importOriginal()),
  generateWhatsAppURL: vi.fn(),
  buildAdminNewPaymentWhatsAppUrl: vi.fn(() => 'https://wa.me/5355550000?text=x'),
  openWhatsAppChat: vi.fn(),
}));
vi.mock('@/lib/notificationSettingsService', () => ({
  getActiveWhatsappRecipient: vi.fn(() => '+5355550000'),
  getFreshWhatsappRecipient: vi.fn(),
  getGuidedWhatsappPhone: vi.fn(() => '+5355550000'),
  getFreshNotificationSettings: vi.fn(async () => ({})),
}));
vi.mock('@/lib/orderService', () => ({ createOrder: vi.fn(), uploadPaymentProof: vi.fn() }));
vi.mock('@/lib/zelleService', () => ({
  pickAvailableZelleAccount: vi.fn(async () => ({ id: 'z1' })),
  registerZelleTransaction: vi.fn(),
  ZELLE_TRANSACTION_TYPES: { PRODUCT: 'product' },
}));
vi.mock('@/lib/orderDiscountService', () => ({
  validateAndGetOffer: vi.fn(),
  recordOfferUsage: vi.fn(),
}));
vi.mock('@/lib/activityLogger', () => ({ logActivity: vi.fn(async () => {}) }));
vi.mock('@/lib/imageUtils', () => ({ processImage: vi.fn() }));
vi.mock('@/lib/styleUtils', () => ({
  getHeadingStyle: () => ({}),
  getPrimaryButtonStyle: () => ({}),
  getAlertStyle: () => ({}),
}));
vi.mock('@/components/ui/use-toast', () => ({ toast: vi.fn() }));

// ─── Child component stubs (not under test) ──────────────────────────────────
vi.mock('@/components/RecipientSelector', () => ({
  default: ({ onSelect }) => (
    <button
      type="button"
      onClick={() =>
        onSelect({
          isNew: true,
          formData: {
            full_name: 'Ana',
            phone: '+5355551234',
            province: state.pick.province,
            municipality: state.pick.municipality,
            address_line_1: 'Calle 1',
          },
        })
      }
    >
      pick-recipient
    </button>
  ),
}));
// The upload stub forwards the file input change exactly like the real component does.
vi.mock('@/components/FileUploadWithPreview', () => ({
  default: ({ onChange }) => <input type="file" data-testid="proof-input" onChange={onChange} />,
}));
vi.mock('@/components/ZelleAccountSelector', () => ({
  default: ({ onSelect }) => (
    <button type="button" onClick={() => onSelect({ id: 'z1', email: 'z@test.com' })}>
      pick-zelle
    </button>
  ),
}));
vi.mock('@/components/ZelleAccountAlert', () => ({ default: () => null }));
vi.mock('@/components/CurrencySelector', () => ({ default: () => null }));
vi.mock('@/components/ui/ConfirmationModal', () => ({ default: () => null }));
vi.mock('@/components/shared/ZelleAccountDisplay', () => ({ default: () => null }));

import CartPage from '@/components/CartPage';
import { createOrder, uploadPaymentProof } from '@/lib/orderService';
import { toast } from '@/components/ui/use-toast';
import { AppError, ERROR_CODES } from '@/lib/errorHandler';
import { buildAdminNewPaymentWhatsAppUrl } from '@/lib/whatsappService';

const confirmButton = () => screen.getByRole('button', { name: 'cart.payment.confirm' });

const reachPaymentStep = async () => {
  state.pick = { province: 'Camagüey', municipality: 'Guáimaro' };
  render(<CartPage onNavigate={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'cart.checkout' }));
  fireEvent.click(await screen.findByRole('button', { name: 'pick-zelle' }));
  fireEvent.click(await screen.findByRole('button', { name: 'pick-recipient' }));
  await screen.findByText('$6.00');
  const next = screen.getByRole('button', { name: /Continuar al Pago/ });
  await waitFor(() => expect(next).not.toBeDisabled());
  fireEvent.click(next);
  await screen.findByTestId('proof-input');
};

const attachProof = async () => {
  const file = new File(['x'], 'proof.png', { type: 'image/png' });
  fireEvent.change(screen.getByTestId('proof-input'), { target: { files: [file] } });
  // The proof is stored asynchronously (FileReader); the hint disappears once it is set
  await waitFor(() => expect(screen.queryByText('cart.payment.missingProof')).toBeNull());
};

const fillPayer = () => {
  fireEvent.change(screen.getByPlaceholderText('cart.payment.payerPlaceholder'), {
    target: { value: 'John Payer' },
  });
};

const typePhone = (value) => {
  fireEvent.change(screen.getByPlaceholderText('cart.payment.payerPhonePlaceholder'), {
    target: { value },
  });
};

const submitOrder = async () => {
  await reachPaymentStep();
  await attachProof();
  fillPayer();
  typePhone(VALID_PHONE);
  await waitFor(() => expect(confirmButton()).not.toBeDisabled());
  fireEvent.click(confirmButton());
};

const verdict = ({ unavailable = [], insufficient = {} } = {}) => ({
  unavailableIds: unavailable,
  insufficientIds: Object.keys(insufficient),
  blocking: unavailable.length + Object.keys(insufficient).length > 0,
  lines: new Map([
    ...unavailable.map((id) => [id, { status: 'unavailable' }]),
    ...Object.entries(insufficient).map(([id, available]) => [id, { status: 'insufficient', available }])
  ])
});
const ready = (result, snapshot = null) => ({ status: 'ready', result, snapshot, recheck: vi.fn() });

const productLine = (id, quantity = 2, finalPrice = 1.45) => ({
  id, name: id, name_es: id, base_price: 1, profit_margin: 45, final_price: finalPrice, base_currency_id: USD, quantity,
});

const checkoutButton = () => screen.getByRole('button', { name: 'cart.checkout' });

describe('CartPage - availability sync with the live catalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.removeFromCart = vi.fn();
    state.updateCartQuantity = vi.fn();
    state.replaceCart = vi.fn();
    state.zones = liveZones();
    state.cart = [productLine('p1'), productLine('p2', 1)];
    state.availability = ready(verdict());
    createOrder.mockResolvedValue({ id: 'o1', order_number: 'ORD-1', payment_status: 'pending' });
    uploadPaymentProof.mockResolvedValue('https://files/proof.png');
  });

  it('shows nothing and leaves checkout enabled when every line is available', () => {
    render(<CartPage onNavigate={vi.fn()} />);
    expect(screen.queryByText('cart.availability.blocked')).toBeNull();
    expect(checkoutButton()).not.toBeDisabled();
  });

  it('flags an unavailable line, announces it and blocks checkout until it is removed', () => {
    state.availability = ready(verdict({ unavailable: ['p1'] }));
    render(<CartPage onNavigate={vi.fn()} />);

    expect(screen.getByRole('alert', { name: '' })).toHaveTextContent('cart.availability.blocked');
    expect(screen.getByText('cart.availability.unavailable')).toBeInTheDocument();
    expect(checkoutButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'cart.availability.removeUnavailable' }));
    expect(state.removeFromCart).toHaveBeenCalledTimes(1);
    expect(state.removeFromCart).toHaveBeenCalledWith('p1');
  });

  it('offers to adjust a line to the units left and blocks checkout', () => {
    state.availability = ready(verdict({ insufficient: { p1: 1 } }));
    render(<CartPage onNavigate={vi.fn()} />);

    expect(screen.getByText('cart.availability.insufficient')).toBeInTheDocument();
    expect(checkoutButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'cart.availability.adjust' }));
    expect(state.updateCartQuantity).toHaveBeenCalledWith('p1', 1);
  });

  it('says out of stock (no adjust button) when no unit is left', () => {
    state.availability = ready(verdict({ insufficient: { p1: 0 } }));
    render(<CartPage onNavigate={vi.fn()} />);

    expect(screen.getByText('cart.availability.outOfStock')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'cart.availability.adjust' })).toBeNull();
  });

  it('fails open: a read error leaves the cart usable (the server stays authoritative)', () => {
    state.availability = { status: 'error', result: null, snapshot: null, recheck: vi.fn() };
    render(<CartPage onNavigate={vi.fn()} />);
    expect(screen.queryByText('cart.availability.blocked')).toBeNull();
    expect(checkoutButton()).not.toBeDisabled();
  });

  it('refreshes a price that moved in the catalog and tells the customer which line changed', () => {
    const snapshot = {
      products: new Map([['p1', { id: 'p1', is_active: true, final_price: 2, base_currency_id: USD }], ['p2', { id: 'p2', is_active: true, final_price: 1.45, base_currency_id: USD }]]),
      combos: new Map(), stock: new Map(), requestedIds: new Set(['p1', 'p2'])
    };
    state.availability = ready(verdict(), snapshot);
    render(<CartPage onNavigate={vi.fn()} />);

    expect(state.replaceCart).toHaveBeenCalledTimes(1);
    const next = state.replaceCart.mock.calls[0][0];
    expect(next.find((i) => i.id === 'p1').final_price).toBe(2);
    expect(next.find((i) => i.id === 'p2').final_price).toBe(1.45);
    expect(screen.getByRole('status')).toHaveTextContent('cart.availability.priceChanged');
  });

  it('does not touch the cart when the catalog prices match', () => {
    const snapshot = {
      products: new Map([['p1', { id: 'p1', is_active: true, final_price: 1.45, base_currency_id: USD }], ['p2', { id: 'p2', is_active: true, final_price: 1.45, base_currency_id: USD }]]),
      combos: new Map(), stock: new Map(), requestedIds: new Set(['p1', 'p2'])
    };
    state.availability = ready(verdict(), snapshot);
    render(<CartPage onNavigate={vi.fn()} />);
    expect(state.replaceCart).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  describe('combo badge', () => {
    it('uses the brand tokens (gold with dark text), not purple', () => {
      state.cart = [{
        id: 'c1', name: 'c1', name_es: 'c1', products: ['p1'], base_price: 5, profit_margin: 30, final_price: 6.5,
        base_currency_id: USD, quantity: 1,
      }];
      render(<CartPage onNavigate={vi.fn()} />);

      const badge = screen.getByText('COMBO');
      expect(badge.className).toMatch(/\bbg-brand\b/);
      expect(badge.className).toMatch(/\btext-brand-foreground\b/);
      expect(badge.className).not.toMatch(/purple/);
    });
  });

  describe('component detail of a combo line', () => {
    const comboLine = (id) => ({
      id, name: id, name_es: id, products: ['p1'], base_price: 5, profit_margin: 30, final_price: 6.5,
      base_currency_id: USD, quantity: 1,
    });
    const resultWith = (lines) => ({
      unavailableIds: [...lines].filter(([, l]) => l.status === 'unavailable').map(([id]) => id),
      insufficientIds: [...lines].filter(([, l]) => l.status === 'insufficient').map(([id]) => id),
      blocking: true,
      lines: new Map(lines),
    });

    it('lists, in red, each component of the combo that is no longer available', () => {
      state.cart = [comboLine('c1')];
      state.availability = ready(resultWith([['c1', {
        status: 'unavailable',
        components: [
          { id: 'p2', status: 'inactive', name_es: 'Huevos', name_en: 'Eggs' },
          { id: 'p3', status: 'missing', name_es: 'Aceite', name_en: 'Oil' },
        ],
      }]]));
      render(<CartPage onNavigate={vi.fn()} />);

      const list = screen.getByRole('list', { name: 'cart.availability.components.title' });
      const items = within(list).getAllByRole('listitem');
      expect(items.map((li) => li.textContent)).toEqual([
        'Huevos cart.availability.components.inactive',
        'Aceite cart.availability.components.inactive',
      ]);
      expect(list.className).toMatch(/text-red-/);
    });

    it('shows the units left and needed for a component that runs short', () => {
      state.cart = [comboLine('c1')];
      state.availability = ready(resultWith([['c1', {
        status: 'insufficient',
        available: 1,
        components: [{ id: 'p1', status: 'insufficient', available: 2, needed: 6, name_es: 'Arroz', name_en: 'Rice' }],
      }]]));
      render(<CartPage onNavigate={vi.fn()} />);

      const list = screen.getByRole('list', { name: 'cart.availability.components.title' });
      expect(within(list).getByText('Arroz')).toBeInTheDocument();
      expect(within(list).getByText('cart.availability.components.insufficient')).toBeInTheDocument();
    });

    it('shows a neutral label when the name of a component is not known', () => {
      state.cart = [comboLine('c1')];
      state.availability = ready(resultWith([['c1', { status: 'unavailable', components: [{ id: 'p2', status: 'missing' }] }]]));
      render(<CartPage onNavigate={vi.fn()} />);

      expect(screen.getByText('cart.availability.components.unknownName')).toBeInTheDocument();
    });

    it('shows no list when the whole combo is off sale (only the usual message)', () => {
      state.cart = [comboLine('c1')];
      state.availability = ready(resultWith([['c1', { status: 'unavailable' }]]));
      render(<CartPage onNavigate={vi.fn()} />);

      expect(screen.getByText('cart.availability.unavailable')).toBeInTheDocument();
      expect(screen.queryByRole('list', { name: 'cart.availability.components.title' })).toBeNull();
    });
  });

  describe('combo waiting for the admin to reactivate it', () => {
    it('says the products are back and the combo returns soon, instead of the generic message', () => {
      state.cart = [{
        id: 'c1', name: 'c1', name_es: 'c1', products: ['p1'], base_price: 5, profit_margin: 30, final_price: 6.5,
        base_currency_id: USD, quantity: 1,
      }];
      state.availability = ready({
        unavailableIds: ['c1'], insufficientIds: [], blocking: true,
        lines: new Map([['c1', { status: 'unavailable', pendingReactivation: true }]]),
      });
      render(<CartPage onNavigate={vi.fn()} />);

      expect(screen.getByText('cart.availability.pendingReactivation')).toBeInTheDocument();
      expect(screen.queryByText('cart.availability.unavailable')).toBeNull();
      expect(screen.queryByRole('list', { name: 'cart.availability.components.title' })).toBeNull();
    });
  });

  describe('right before the order is created', () => {
    it('re-reads the catalog and does not create the order when something is no longer available', async () => {
      state.availability = {
        ...ready(verdict()),
        recheck: vi.fn(async () => ({ snapshot: null, result: verdict({ unavailable: ['p1'] }) }))
      };

      await submitOrder();

      await waitFor(() => expect(state.availability.recheck).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'cart.availability.recheckBlocked', variant: 'destructive' })));
      expect(createOrder).not.toHaveBeenCalled();
    });

    it('creates the order when the fresh read is clean', async () => {
      state.availability = {
        ...ready(verdict()),
        recheck: vi.fn(async () => ({
          snapshot: { products: new Map(), combos: new Map(), stock: new Map(), requestedIds: new Set() },
          result: verdict()
        }))
      };

      await submitOrder();

      await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1));
    });

    it('creates the order when the fresh read fails (fail open, the server decides)', async () => {
      state.availability = { ...ready(verdict()), recheck: vi.fn(async () => null) };

      await submitOrder();

      await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1));
    });

    it('stops and asks for a review when the fresh read shows a different price', async () => {
      state.availability = {
        ...ready(verdict()),
        recheck: vi.fn(async () => ({
          snapshot: {
            products: new Map([['p1', { id: 'p1', is_active: true, final_price: 3, base_currency_id: USD }], ['p2', { id: 'p2', is_active: true, final_price: 1.45, base_currency_id: USD }]]),
            combos: new Map(), stock: new Map(), requestedIds: new Set(['p1', 'p2'])
          },
          result: verdict()
        }))
      };

      await submitOrder();

      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'cart.availability.pricesChangedAbort' })));
      expect(state.replaceCart).toHaveBeenCalled();
      expect(createOrder).not.toHaveBeenCalled();
    });
  });
});
