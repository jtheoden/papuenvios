import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { getCurrenciesWithRates, getConversionRate } from '@/lib/currencyService';
import { useRealtimeExchangeRates, useRealtimeCurrencies } from '@/hooks/useRealtimeSubscription';

const CurrencyContext = createContext();

/**
 * CurrencyProvider - Global currency management (Enhanced)
 *
 * Provides centralized currency management with:
 * - Global currency selection (single source of truth)
 * - Currency lookup utilities (by ID, by code)
 * - Price conversion with a TTL cache; without a valid rate conversions fail closed (NaN / null)
 * - Exchange rate management
 *
 * Features:
 * - Automatic exchange rate caching to avoid N+1 queries
 * - Memoized lookups for performance
 * - Support for multi-currency price calculations
 * - Profit margin integration
 */
export const CurrencyProvider = ({ children }) => {
  const [currencies, setCurrencies] = useState([]);
  // Start with null until currencies load (prevents invalid UUID queries)
  const [selectedCurrency, setSelectedCurrency] = useState(null);
  // Use useRef for cache to avoid unnecessary re-renders and dependency issues
  const exchangeRatesCacheRef = useRef(new Map());
  // Track cache version to trigger re-renders when rates are loaded
  const [cacheVersion, setCacheVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [conversionLoading, setConversionLoading] = useState(false);
  // True when the last attempt to load a rate failed (rates cannot be trusted for display)
  const [ratesUnavailable, setRatesUnavailable] = useState(false);

  // Load currencies on mount (only active currencies with exchange rates)
  useEffect(() => {
    const loadCurrencies = async () => {
      setLoading(true);
      try {
        const data = await getCurrenciesWithRates({ convertibleToBase: true });
        if (data && data.length > 0) {
          setCurrencies(data);
          // Auto-select base currency or first one
          const baseCurrency = data.find(c => c.is_base);
          if (baseCurrency) {
            setSelectedCurrency(baseCurrency.id);
          } else {
            setSelectedCurrency(data[0].id);
          }
        }
      } catch (error) {
        logError(error, { operation: 'CurrencyContext.loadCurrencies' });
      } finally {
        setLoading(false);
      }
    };

    loadCurrencies();
  }, []);

  // Reload function for realtime updates
  const reloadCurrencies = useCallback(async () => {
    console.log('[CurrencyContext] Reloading currencies due to realtime update');
    try {
      const data = await getCurrenciesWithRates();
      if (data && data.length > 0) {
        setCurrencies(data);
        // Clear exchange rate cache to force fresh conversions
        exchangeRatesCacheRef.current.clear();
        setCacheVersion(prev => prev + 1);
        console.log('[CurrencyContext] Currencies reloaded, cache cleared');
      }
    } catch (error) {
      console.error('[CurrencyContext] Error reloading currencies:', error);
    }
  }, []);

  // Subscribe to exchange rate changes
  useRealtimeExchangeRates({
    enabled: true,
    onUpdate: (payload) => {
      console.log('[CurrencyContext] Exchange rate changed:', payload);
      reloadCurrencies();
    }
  });

  // Subscribe to currency changes
  useRealtimeCurrencies({
    enabled: true,
    onUpdate: (payload) => {
      console.log('[CurrencyContext] Currency changed:', payload);
      reloadCurrencies();
    }
  });

  /**
   * Get conversion rate between two currencies
   * Uses a TTL cache to avoid repeated API calls
   * @param {string} fromCurrencyId - Source currency UUID
   * @param {string} toCurrencyId - Target currency UUID
   * @param {{force?: boolean}} [options] - force bypasses a fresh cache entry
   * @returns {Promise<number|null>} Conversion rate, or null when no valid rate exists
   */
  const getConversionRateWithCache = useCallback(async (fromCurrencyId, toCurrencyId, { force = false } = {}) => {
    // Same currency = 1:1 rate
    if (fromCurrencyId === toCurrencyId) {
      return 1;
    }

    const cacheKey = `${fromCurrencyId}-${toCurrencyId}`;
    if (!force) {
      const cached = readCachedRate(cacheKey);
      if (cached !== null) return cached;
    }

    try {
      setConversionLoading(true);
      const rate = await getConversionRate(fromCurrencyId, toCurrencyId);

      if (Number.isFinite(rate) && rate > 0) {
        exchangeRatesCacheRef.current.set(cacheKey, { rate, expiresAt: Date.now() + RATE_TTL_MS });
        setRatesUnavailable(false);
        setCacheVersion(prev => prev + 1);
        return rate;
      }

      setRatesUnavailable(true);
      return null;
    } catch (error) {
      logError(error, { operation: 'CurrencyContext.getConversionRate' });
      setRatesUnavailable(true);
      return null;
    } finally {
      setConversionLoading(false);
    }
  }, []);

  /**
   * Convert amount from one currency to another
   * SYNCHRONOUS VERSION - Uses cached rates only. NaN and missing currency IDs return NaN;
   * null, undefined, empty, and zero amounts return 0. Missing rates also return NaN so callers
   * show "unavailable" instead of an unconverted amount presented as converted.
   * For render-phase calls. Use convertAmountAsync in effects/handlers.
   * @param {number} amount - Amount to convert
   * @param {string} fromCurrencyId - Source currency UUID
   * @param {string} toCurrencyId - Target currency UUID
   * @returns {number} Converted amount, or NaN when no valid rate is cached
   */
  const convertAmount = useCallback((amount, fromCurrencyId, toCurrencyId) => {
    if (Number.isNaN(amount)) return NaN;
    if (!amount || amount === 0) return 0;
    if (!fromCurrencyId || !toCurrencyId) return NaN;
    if (fromCurrencyId === toCurrencyId) return amount;

    const rate = readCachedRate(`${fromCurrencyId}-${toCurrencyId}`);
    if (rate !== null) return amount * rate;

    // Inverse rate (e.g., USD→CUP can be used for CUP→USD as 1/rate)
    const inverseRate = readCachedRate(`${toCurrencyId}-${fromCurrencyId}`);
    if (inverseRate !== null) return amount / inverseRate;

    return NaN;
  }, [cacheVersion]);

  /**
   * Async version for guaranteed conversions (use in effects/handlers)
   * @param {number} amount - Amount to convert
   * @param {string} fromCurrencyId - Source currency UUID
   * @param {string} toCurrencyId - Target currency UUID
   * @returns {Promise<number>} Converted amount
   * @throws {Error} when no valid rate exists
   */
  const convertAmountAsync = useCallback(async (amount, fromCurrencyId, toCurrencyId) => {
    if (!amount || amount === 0) return 0;

    const rate = await getConversionRateWithCache(fromCurrencyId, toCurrencyId);
    if (rate === null) {
      throw new Error('No valid exchange rate available');
    }
    return amount * rate;
  }, [getConversionRateWithCache]);

  // Get current currency object
  const currentCurrency = useMemo(
    () => currencies.find(c => c.id === selectedCurrency),
    [currencies, selectedCurrency]
  );
  const currencySymbol = currentCurrency?.symbol || '$';
  const currencyCode = currentCurrency?.code || 'USD';

  /**
   * Lookup currency by ID
   * @param {string} currencyId - UUID of currency
   * @returns {Object|null} Currency object or null
   */
  const getCurrencyById = useCallback((currencyId) => {
    return currencies.find(c => c.id === currencyId) || null;
  }, [currencies]);

  /**
   * Lookup currency by code
   * @param {string} code - Currency code (USD, EUR, CUP, etc.)
   * @returns {Object|null} Currency object or null
   */
  const getCurrencyByCode = useCallback((code) => {
    return currencies.find(c => c.code === code) || null;
  }, [currencies]);

  /**
   * Get symbol for currency ID
   * @param {string} currencyId - UUID of currency
   * @returns {string} Currency symbol
   */
  const getSymbol = useCallback((currencyId) => {
    return getCurrencyById(currencyId)?.symbol || '$';
  }, [getCurrencyById]);

  /**
   * Get code for currency ID
   * @param {string} currencyId - UUID of currency
   * @returns {string} Currency code
   */
  const getCode = useCallback((currencyId) => {
    return getCurrencyById(currencyId)?.code || 'USD';
  }, [getCurrencyById]);

  /**
   * Format currency display (e.g., "USD ($)")
   * @param {string} currencyId - UUID of currency
   * @returns {string} Formatted display string
   */
  const formatDisplay = useCallback((currencyId) => {
    const curr = getCurrencyById(currencyId);
    if (!curr) return 'USD ($)';
    return `${curr.code} (${curr.symbol})`;
  }, [getCurrencyById]);

  /**
   * Convert amount to selected currency
   * @param {number} amount - Amount to convert
   * @param {string} fromCurrencyId - Source currency UUID
   * @returns {Promise<number>} Amount in selected currency
   */
  const convertToSelected = useCallback((amount, fromCurrencyId) => {
    return convertAmount(amount, fromCurrencyId, selectedCurrency);
  }, [convertAmount, selectedCurrency]);

  /**
   * Format number as currency (original simple formatter)
   * @param {number} value - Value to format
   * @param {number} decimals - Decimal places (default 2)
   * @returns {string} Formatted value
   */
  const formatCurrency = useCallback((value, decimals = 2) => {
    if (Number.isNaN(value)) return UNAVAILABLE;
    return (value || 0).toFixed(decimals);
  }, []);

  /**
   * Display currency with symbol and code
   * @param {number} value - Value to display
   * @param {string} currencyId - Currency UUID (defaults to selected)
   * @returns {string} Formatted display (e.g., "$123.45 USD")
   */
  const displayCurrency = useCallback((value, currencyId = selectedCurrency) => {
    if (Number.isNaN(value)) return UNAVAILABLE;
    const symbol = getSymbol(currencyId);
    const code = getCode(currencyId);
    const formatted = formatCurrency(value);
    return `${symbol}${formatted} ${code}`;
  }, [selectedCurrency, getSymbol, getCode, formatCurrency]);

  // Precache conversion rates when the selected currency changes and refresh them before the TTL expires, only while the
  // tab is visible (visiblePolling; coming back refreshes at once). Every pair reads the same cached request
  // (currencyService + requestBudget), so a refresh costs at most one request. EVERY ordered pair is cached: rates are
  // not reciprocal (USD->CUP 915, CUP->USD 1/900), so each direction must resolve direct-first like the live path
  // (getLiveConversionRate), never as the inverse of the opposite cached pair.
  // MUST be after getConversionRateWithCache is defined to avoid TDZ error
  const ratesPollKey = `currency:rates:${selectedCurrency}`;
  const preloadConversionRates = async () => {
    refreshingRef.current = true;
    let timer;
    try {
      await Promise.race([
        Promise.all(
          currencies.flatMap(from => currencies
            .filter(to => to.id !== from.id)
            .map(to => getConversionRateWithCache(from.id, to.id, { force: true })))
        ),
        // supabase-js has no request timeout: give up (and back off) instead of waiting forever
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Exchange-rate refresh timed out')), RATE_REFRESH_TIMEOUT_MS);
        })
      ]);
    } finally {
      clearTimeout(timer);
      refreshingRef.current = false;
      setConversionLoading(false); // a request that never answered must not leave the spinner on
    }
  };
  useVisiblePolling(ratesPollKey, preloadConversionRates, {
    enabled: Boolean(selectedCurrency) && currencies.length > 0,
    intervalMs: RATE_REFRESH_MS
  });

  // Drop cached rates whenever rates are saved elsewhere (Settings → Financial) and load them again
  useEffect(() => subscribeRatesChanged(() => {
    exchangeRatesCacheRef.current.clear();
    setCacheVersion(prev => prev + 1);
    refreshPoll(ratesPollKey);
  }), [ratesPollKey]);

  // Create currency map for quick access
  const currencyMap = useMemo(() => {
    const map = new Map();
    currencies.forEach(c => {
      map.set(c.id, c);
      map.set(c.code, c);
    });
    return map;
  }, [currencies]);

  // Currencies the public selector offers; `currencies` keeps every one for conversion and pricing.
  const selectorCurrencies = useMemo(
    () => currencies.filter(c => c.show_in_selector !== false),
    [currencies]
  );

  // Memoize value object to ensure context subscribers re-render when it changes
  // CRITICAL: Include cacheVersion so when conversion rates load, subscribers are notified
  const value = useMemo(() => ({
    // State
    currencies,
    selectorCurrencies,
    selectedCurrency,
    setSelectedCurrency,
    currentCurrency,
    loading,
    conversionLoading,
    ratesUnavailable,

    // Display properties
    currencySymbol,
    currencyCode,

    // Lookup utilities
    getCurrencyById,
    getCurrencyByCode,
    getSymbol,
    getCode,
    formatDisplay,
    currencyMap,

    // Conversion utilities
    getConversionRateWithCache,
    convertAmount,
    convertAmountAsync,
    convertToSelected,

    // Formatting utilities
    formatCurrency,
    displayCurrency
  }), [
    // State dependencies
    currencies,
    selectorCurrencies,
    selectedCurrency,
    setSelectedCurrency,
    currentCurrency,
    loading,
    conversionLoading,
    ratesUnavailable,
    // Properties dependencies
    currencySymbol,
    currencyCode,
    // Utilities dependencies
    getCurrencyById,
    getCurrencyByCode,
    getSymbol,
    getCode,
    formatDisplay,
    currencyMap,
    // Conversion dependencies - CRITICAL
    getConversionRateWithCache,
    convertAmount,
    convertAmountAsync,
    convertToSelected,
    // Formatting dependencies
    formatCurrency,
    displayCurrency,
    // Cache version to trigger updates when rates load
    cacheVersion
  ]);

  return (
    <CurrencyContext.Provider value={value}>
      {children}
    </CurrencyContext.Provider>
  );
};

/**
 * Hook to use currency context
 * @example
 * const { formatCurrency, currencySymbol, currencyCode } = useCurrency();
 */
export const useCurrency = () => {
  const context = useContext(CurrencyContext);
  if (!context) {
    throw new Error('useCurrency must be used within a CurrencyProvider');
  }
  return context;
};

export default CurrencyContext;
