/**
 * Combo Calculation Utilities
 * Shared calculations for combo pricing and currency conversion
 */

/**
 * Convert price between currencies using exchange rates
 * @param {number} amount - Amount to convert
 * @param {string} fromCurrency - Source currency code
 * @param {string} toCurrency - Target currency code
 * @param {object} exchangeRates - Exchange rates map
 * @returns {number} Converted amount
 */
export const convertPrice = (amount, fromCurrency, toCurrency, exchangeRates, baseCurrency = 'USD') => {
  if (!amount || fromCurrency === toCurrency) return amount;

  // Anchor conversions to the configured base currency to avoid double-application errors
  const toBaseKey = `${fromCurrency}/${baseCurrency}`;
  const fromBaseKey = `${toCurrency}/${baseCurrency}`;

  const rateToBase = exchangeRates?.[toBaseKey];
  const rateFromBase = exchangeRates?.[fromBaseKey];

  const amountInBase = rateToBase ? amount / rateToBase : amount;
  const converted = rateFromBase ? amountInBase * rateFromBase : amountInBase;

  // Fallback to direct/inverse pair if base-anchored rates are missing
  if (!rateToBase || !rateFromBase) {
    const directKey = `${fromCurrency}/${toCurrency}`;
    const inverseKey = `${toCurrency}/${fromCurrency}`;

    if (exchangeRates?.[directKey]) {
      return Math.round(amount * exchangeRates[directKey] * 100) / 100;
    }

    if (exchangeRates?.[inverseKey]) {
      return Math.round((amount / exchangeRates[inverseKey]) * 100) / 100;
    }
  }

  return Math.round(converted * 100) / 100;
};

/**
 * Convert an amount with the UUID-keyed exchange-rate map used by the vendor page.
 * Missing or invalid rates fail closed so a foreign price is never presented as local.
 */
export const convertWithRates = (amount, fromCurrencyId, toCurrencyId, exchangeRates) => {
  if (Number.isNaN(amount)) return NaN;
  if (!amount) return 0;
  if (fromCurrencyId === toCurrencyId) return amount;
  if (!fromCurrencyId || !toCurrencyId) return NaN;

  const directRate = exchangeRates?.[`${fromCurrencyId}-${toCurrencyId}`];
  if (directRate > 0) return amount * directRate;

  const inverseRate = exchangeRates?.[`${toCurrencyId}-${fromCurrencyId}`];
  if (inverseRate > 0) return amount / inverseRate;

  return NaN;
};

/**
 * Calculate combo prices (base and final with profit margin)
 * @param {object} combo - Combo object with products, productQuantities, profitMargin
 * @param {array} products - Available products for lookup
 * @param {object} exchangeRates - Exchange rates for conversion
 * @param {string} selectedCurrency - Target currency code
 * @param {string} baseCurrency - Base currency code
 * @returns {object} { base, final } prices
 */
export const calculateComboPrices = (
  combo,
  products = [],
  exchangeRates = {},
  selectedCurrency = 'USD',
  baseCurrency = 'USD'
) => {
  if (!combo || !combo.products) {
    return { base: 0, final: 0 };
  }

  // Calculate total base price from selected products
  let basePrice = 0;

  (combo.products || []).forEach(productId => {
    const product = products.find(p => p.id === productId);
    if (product) {
      const quantity = combo.productQuantities?.[productId] || 1;
      const productPrice = product.base_price || product.price || 0;

      // Convert product price to selected currency if needed
      const convertedPrice = selectedCurrency !== baseCurrency
        ? convertPrice(productPrice, baseCurrency, selectedCurrency, exchangeRates, baseCurrency)
        : productPrice;

      basePrice += convertedPrice * quantity;
    }
  });

  // Round to 2 decimals
  basePrice = Math.round(basePrice * 100) / 100;

  // Apply profit margin (combo's own margin, not product margins)
  const profitMargin = parseFloat(combo.profitMargin) || 0;
  const finalPrice = basePrice * (1 + profitMargin / 100);
  const roundedFinalPrice = Math.round(finalPrice * 100) / 100;

  return {
    base: basePrice,
    final: roundedFinalPrice
  };
};

/**
 * Compute combo pricing using stored base totals (when available) and
 * a caller-provided currency converter to keep user/admin views in sync.
 *
 * @param {Object} params
 * @param {Object} params.combo - Combo object (expects base_total_price/profit_margin)
 * @param {Array} [params.products=[]] - Product catalog for price lookups
 * @param {Function} params.convert - Conversion fn(amount, fromCurrencyId, toCurrencyId)
 * @param {string} params.selectedCurrencyId - Target currency UUID
 * @param {string} params.baseCurrencyId - Base currency UUID
 * @param {number} [params.defaultProfitMargin=0] - Default combo margin when absent
 * @param {boolean} [params.useStoredBase=false] - Price a saved combo from its stored base total, not from its components
 * @returns {{ basePrice: number, finalPrice: number }}
 */
export const computeComboPricing = ({
  combo,
  products = [],
  convert,
  selectedCurrencyId,
  baseCurrencyId,
  defaultProfitMargin = 0,
  useStoredBase = false
}) => {
  if (!combo) return { basePrice: 0, finalPrice: 0 };

  const storedBaseTotal = parseFloat(combo.baseTotalPrice ?? combo.base_total_price ?? 0) || 0;
  const profitMargin = parseFloat(combo.profitMargin ?? combo.profit_margin ?? defaultProfitMargin) || 0;

  // Normalize product prices to base currency when possible to avoid drift
  let computedBaseTotal = 0;
  let hasUnconvertibleComponent = false;
  (combo.products || []).forEach(productId => {
    const product = products.find(p => p.id === productId);
    if (!product) return;

    const quantity = combo.productQuantities?.[productId] || 1;
    const basePrice = parseFloat(product.base_price ?? 0) || 0;

    let normalizedPrice = basePrice;
    if (convert && baseCurrencyId && product.base_currency_id && product.base_currency_id !== baseCurrencyId) {
      normalizedPrice = convert(basePrice, product.base_currency_id, baseCurrencyId);
    }

    if (!Number.isFinite(normalizedPrice)) {
      hasUnconvertibleComponent = true;
      return;
    }

    computedBaseTotal += normalizedPrice * quantity;
  });

  if (hasUnconvertibleComponent) return { basePrice: NaN, finalPrice: NaN };

  // A saved combo is sold at its stored total (the DB keeps it in step with its products); only a form being edited
  // must price from the components on screen, so the stored value is opt-in.
  const baseTotal = useStoredBase && storedBaseTotal > 0
    ? storedBaseTotal
    : (computedBaseTotal > 0 ? computedBaseTotal : storedBaseTotal);
  const baseInSelected = convert && selectedCurrencyId && baseCurrencyId && selectedCurrencyId !== baseCurrencyId
    ? convert(baseTotal, baseCurrencyId, selectedCurrencyId)
    : baseTotal;

  if (!Number.isFinite(baseInSelected)) return { basePrice: NaN, finalPrice: NaN };

  const roundedBase = Math.round((baseInSelected || 0) * 100) / 100;
  // In the base currency the DB already holds the exact price the customer pays (its half-up rounding can differ by a cent from JS).
  const storedFinal = parseFloat(combo.finalPrice ?? combo.final_price ?? 0) || 0;
  if (useStoredBase && storedBaseTotal > 0 && storedFinal > 0 && (!selectedCurrencyId || selectedCurrencyId === baseCurrencyId)) {
    return { basePrice: roundedBase, finalPrice: storedFinal };
  }
  const finalPrice = Math.round(roundedBase * (1 + profitMargin / 100) * 100) / 100;

  return { basePrice: roundedBase, finalPrice };
};

const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

const PRICE_TOLERANCE = 0.005;

/**
 * Compare a combo's price against the sum of its products bought separately.
 * Reuses computeComboPricing for the combo side so admin views stay in sync.
 *
 * @param {Object} params
 * @param {Object} params.combo - Combo (products, productQuantities, profitMargin|profit_margin)
 * @param {Array} [params.products=[]] - Product catalog
 * @param {Function} params.convert - Conversion fn(amount, fromCurrencyId, toCurrencyId)
 * @param {string} params.baseCurrencyId - Base currency UUID
 * @param {string} [params.selectedCurrencyId] - Currency to express the result in (defaults to base)
 * @param {number} [params.defaultProfitMargin=0] - Combo margin when absent
 * @param {boolean} [params.useStoredBase=false] - Evaluate a saved combo at its stored price (see computeComboPricing)
 * @returns {{ comboPrice: number, individualTotal: number, difference: number,
 *   savingsPercent: number, isMoreExpensive: boolean, maxMarginWithoutLoss: number }}
 *   difference = individualTotal - comboPrice (negative => combo is more expensive).
 */
export const evaluateComboPricing = ({
  combo,
  products = [],
  convert,
  baseCurrencyId,
  selectedCurrencyId,
  defaultProfitMargin = 0,
  useStoredBase = false
}) => {
  const neutral = {
    comboPrice: 0,
    individualTotal: 0,
    difference: 0,
    savingsPercent: 0,
    isMoreExpensive: false,
    maxMarginWithoutLoss: 0,
    comparable: true
  };
  if (!combo) return neutral;

  const targetCurrencyId = selectedCurrencyId || baseCurrencyId;
  const { basePrice, finalPrice } = computeComboPricing({
    combo,
    products,
    convert,
    selectedCurrencyId: targetCurrencyId,
    baseCurrencyId,
    defaultProfitMargin,
    useStoredBase
  });

  let individualTotal = 0;
  let comparable = true;
  (combo.products || []).forEach(productId => {
    const product = products.find(p => p.id === productId);
    if (!product) return;

    const quantity = combo.productQuantities?.[productId] || 1;
    const productBase = parseFloat(product.base_price ?? 0) || 0;
    const storedFinal = parseFloat(product.final_price ?? 0) || 0;
    const productMargin = parseFloat(product.profit_margin ?? 0) || 0;
    const unitPrice = storedFinal > 0 ? storedFinal : productBase * (1 + productMargin / 100);

    const inTarget = convert && targetCurrencyId && product.base_currency_id && product.base_currency_id !== targetCurrencyId
      ? convert(unitPrice, product.base_currency_id, targetCurrencyId)
      : unitPrice;

    // convertWithRates yields NaN without a rate: the comparison would be meaningless
    if (!Number.isFinite(inTarget)) comparable = false;
    individualTotal += inTarget * quantity;
  });
  if (!comparable) return { ...neutral, comboPrice: finalPrice, comparable: false };

  const roundedIndividual = roundMoney(individualTotal);
  if (roundedIndividual <= 0) {
    return { ...neutral, comboPrice: finalPrice };
  }

  const difference = roundMoney(roundedIndividual - finalPrice);
  const savingsPercent = (difference / roundedIndividual) * 100;
  const maxMargin = basePrice > 0
    ? Math.max(0, Math.floor(((roundedIndividual / basePrice - 1) * 100) * 100 + 1e-6) / 100)
    : 0;

  return {
    comboPrice: finalPrice,
    individualTotal: roundedIndividual,
    difference,
    savingsPercent,
    isMoreExpensive: finalPrice > roundedIndividual + PRICE_TOLERANCE,
    maxMarginWithoutLoss: maxMargin,
    comparable: true
  };
};

/**
 * Check for stock issues in combo products
 * @param {object} combo - Combo object
 * @param {array} products - Available products
 * @param {string} language - Current language (es/en)
 * @returns {array} Array of stock issues
 */
export const checkComboStockIssues = (combo, products = [], language = 'es') => {
  const issues = [];

  if (!combo.products) return issues;

  combo.products.forEach(productId => {
    const product = products.find(p => p.id === productId);
    const requiredQuantity = combo.productQuantities?.[productId] || 1;
    const availableStock = product?.stock || 0;
    const productName = product?.name_es || product?.name || 'Unknown';

    if (availableStock === 0) {
      issues.push({
        productName,
        issue: 'out_of_stock',
        required: requiredQuantity,
        available: 0
      });
    } else if (availableStock < requiredQuantity) {
      issues.push({
        productName,
        issue: 'insufficient',
        required: requiredQuantity,
        available: availableStock
      });
    }
  });

  return issues;
};
