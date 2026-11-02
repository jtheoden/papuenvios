import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { DollarSign, Save, Plus, Edit, Trash2, AlertTriangle, ArrowRightLeft, Info, Power, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { useLanguage } from '@/contexts/LanguageContext';
import { useBusiness } from '@/contexts/BusinessContext';
import { useAuth } from '@/contexts/AuthContext';
import { getPrimaryButtonStyle, getHeadingStyle } from '@/lib/styleUtils';
import { toast } from '@/components/ui/use-toast';
import {
  getCurrencies, getAllCurrencies, createCurrency, updateCurrency, deleteCurrency, setCurrencyShowInSelector,
  getAllExchangeRates, saveExchangeRatePair, deleteExchangeRate, deleteExchangeRatePair, updateExchangeRatePair,
  previewCatalogReprice, applyCatalogReprice, getCatalogRepriceStatus
} from '@/lib/currencyService';
import { supabase } from '@/lib/supabase';
import { refreshSessionOnce } from '@/lib/sessionRefresh';
import { saveMarginSettings } from '@/lib/financialSettingsService';
import { ERROR_CODES, isSessionExpiredError } from '@/lib/errorHandler';
import { formatDateTime } from '@/lib/numberFormat';
import {
  USD_EUR_BOUNDS,
  isRatePairAllowed,
  isUsdEurPair,
  requiresChangeConfirmation,
  rateChangeRatio,
  selectableRateCurrencies,
  validateUsdEurRate
} from '@/lib/fxRateGuards';
import FxReferenceCard from '@/components/settings/FxReferenceCard';
import RateCoherenceNotice from '@/components/settings/RateCoherenceNotice';
import { findRateConflicts, previewRateChange } from '@/lib/rateCoherence';

/**
 * Confirmation Modal Component with framer-motion animations
 */
const ConfirmationModal = ({ isOpen, onClose, onConfirm, title, message, confirmText, cancelText, variant = 'default' }) => {
  if (!isOpen) return null;

  const variantStyles = {
    default: {
      icon: <Power className="w-8 h-8 text-blue-500" />,
      confirmBg: 'bg-blue-600 hover:bg-blue-700',
    },
    danger: {
      icon: <AlertTriangle className="w-8 h-8 text-red-500" />,
      confirmBg: 'bg-red-600 hover:bg-red-700',
    },
    success: {
      icon: <Power className="w-8 h-8 text-green-500" />,
      confirmBg: 'bg-green-600 hover:bg-green-700',
    }
  };

  const style = variantStyles[variant] || variantStyles.default;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          onClick={onClose}
        >
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.5 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black"
          />

          {/* Modal */}
          <motion.div
            initial={{ opacity: 0, scale: 0.9, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 20 }}
            transition={{ type: 'spring', damping: 25, stiffness: 300 }}
            className="relative bg-white rounded-2xl shadow-2xl max-w-md w-full p-6"
            onClick={e => e.stopPropagation()}
          >
            {/* Close button */}
            <button
              onClick={onClose}
              className="absolute top-4 right-4 p-1 rounded-full hover:bg-gray-100 transition-colors"
            >
              <X className="w-5 h-5 text-gray-400" />
            </button>

            {/* Icon */}
            <div className="flex justify-center mb-4">
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: 'spring', delay: 0.1, damping: 15 }}
                className="p-3 rounded-full bg-gray-100"
              >
                {style.icon}
              </motion.div>
            </div>

            {/* Title */}
            <h3 className="text-xl font-bold text-center text-gray-900 mb-2">
              {title}
            </h3>

            {/* Message */}
            <p className="text-gray-600 text-center mb-6">
              {message}
            </p>

            {/* Buttons */}
            <div className="flex gap-3">
              <motion.button
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={onClose}
                className="flex-1 py-2.5 px-4 rounded-lg border border-gray-300 text-gray-700 font-medium hover:bg-gray-50 transition-colors"
              >
                {cancelText}
              </motion.button>
              <motion.button
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={() => {
                  onConfirm();
                  onClose();
                }}
                className={`flex-1 py-2.5 px-4 rounded-lg text-white font-medium transition-colors ${style.confirmBg}`}
              >
                {confirmText}
              </motion.button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/**
 * Financial Settings component
 * Manages profit margins, shipping, currencies, and exchange rates
 */
const RATES_NOTE_ID = 'rates-super-admin-only-note';
const CURRENCY_DELETE_NOTE_ID = 'currency-delete-super-admin-only-note';
/** Informational gap of the operative rate over the market reference, e.g. 915 vs 900 -> "+1.7 %". */
const formatMarketDifference = (rate, market) => {
  const pct = (Number(rate) / Number(market) - 1) * 100;
  return `${pct >= 0 ? '+' : '-'}${Math.abs(pct).toFixed(1)} %`;
};

// ----- Catalog repricing helpers (USD<->CUP rate flow) -----
const REPRICE_RATE_TOLERANCE = 1e-6; // catalog_reprice_runs.rate has 6 decimals
const isUsdCupPair = (a, b) => {
  const codes = new Set([a, b].map((code) => String(code ?? '').toUpperCase()));
  return codes.size === 2 && codes.has('USD') && codes.has('CUP');
};
// USD->CUP equivalent of a from->to rate of the pair
const toUsdCupRate = (fromCode, rate) => (String(fromCode ?? '').toUpperCase() === 'USD' ? Number(rate) : 1 / Number(rate));
const formatPct = (value) => Number(value ?? 0).toFixed(1);

const SuperOnlyNote = ({ id, children }) => (
  <p id={id} role="note" className="mb-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
    <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    <span className="min-w-0 break-words">{children}</span>
  </p>
);

const SettingsPageFinancial = ({ localFinancial, setLocalFinancial }) => {
  const { t, language } = useLanguage();
  const confirm = useConfirm();
  const { visualSettings, applyMarginSettings } = useBusiness();
  const { isSuperAdmin } = useAuth();
  const canWriteRates = Boolean(isSuperAdmin);
  // aria-disabled (not the native attribute) keeps the control focusable so the note it points at is announced;
  // every write handler is guarded by canWriteRates.
  const LOCKED_STYLE = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';
  const ratesLock = (describedBy = RATES_NOTE_ID) =>
    canWriteRates ? {} : { 'aria-disabled': true, 'aria-describedby': describedBy };

  // Currency states
  const [currencies, setCurrencies] = useState([]);
  const [editingCurrency, setEditingCurrency] = useState(null);
  const [currencyForm, setCurrencyForm] = useState({
    code: '', name_es: '', name_en: '', symbol: '', is_base: false
  });

  // Confirmation modal state
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    currency: null,
    newStatus: false
  });

  // Exchange rates states
  const [exchangeRates, setExchangeRates] = useState([]);
  const [loadingRates2, setLoadingRates2] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [refreshingSession, setRefreshingSession] = useState(false);
  const [showAddRate, setShowAddRate] = useState(false);
  const [editingRatePair, setEditingRatePair] = useState(null); // { fromCurrencyId, toCurrencyId, rate, marketRate, effectiveDate }
  const [newRate, setNewRate] = useState({
    fromCurrencyId: '', toCurrencyId: '', rate: '', marketRate: '',
    effectiveDate: new Date().toISOString().split('T')[0]
  });
  const [profitWarnings, setProfitWarnings] = useState([]);

  // Check if exchange rate pair already exists (including inverse)
  const duplicateRateInfo = useMemo(() => {
    if (!newRate.fromCurrencyId || !newRate.toCurrencyId) return null;

    // A derived row is not the owner's: creating the pair supersedes it (the database clears it on insert)
    const existingRate = exchangeRates.find(rate => !rate.is_derived && (
      (rate.from_currency_id === newRate.fromCurrencyId && rate.to_currency_id === newRate.toCurrencyId) ||
      (rate.from_currency_id === newRate.toCurrencyId && rate.to_currency_id === newRate.fromCurrencyId)
    ));

    if (existingRate) {
      const fromCurrency = currencies.find(c => c.id === existingRate.from_currency_id);
      const toCurrency = currencies.find(c => c.id === existingRate.to_currency_id);
      return {
        exists: true,
        rate: existingRate,
        fromCode: fromCurrency?.code,
        toCode: toCurrency?.code
      };
    }

    return null;
  }, [newRate.fromCurrencyId, newRate.toCurrencyId, exchangeRates, currencies]);

  // Get currency codes for preview
  const fromCurrency = useMemo(() => currencies.find(c => c.id === newRate.fromCurrencyId), [currencies, newRate.fromCurrencyId]);
  const toCurrency = useMemo(() => currencies.find(c => c.id === newRate.toCurrencyId), [currencies, newRate.toCurrencyId]);
  const inverseRate = useMemo(() => newRate.rate ? (1 / parseFloat(newRate.rate)) : null, [newRate.rate]);

  const usdCurrency = useMemo(() => currencies.find(c => c.code === 'USD'), [currencies]);
  const eurCurrency = useMemo(() => currencies.find(c => c.code === 'EUR'), [currencies]);
  const fromOptions = useMemo(
    () => selectableRateCurrencies(currencies, { role: 'from', otherId: newRate.toCurrencyId }),
    [currencies, newRate.toCurrencyId]
  );
  const toOptions = useMemo(
    () => selectableRateCurrencies(currencies, { role: 'to', otherId: newRate.fromCurrencyId }),
    [currencies, newRate.fromCurrencyId]
  );

  // Group exchange rates into pairs for display
  const groupedExchangeRates = useMemo(() => {
    const pairs = [];
    const processedPairs = new Set();

    exchangeRates.forEach(rate => {
      // Create a unique key for the pair (sorted to ensure same key for both directions)
      const pairKey = [rate.from_currency_id, rate.to_currency_id].sort().join('-');

      if (processedPairs.has(pairKey)) return;
      processedPairs.add(pairKey);

      // Find the inverse rate if it exists
      const inverseRate = exchangeRates.find(r =>
        r.from_currency_id === rate.to_currency_id &&
        r.to_currency_id === rate.from_currency_id
      );

      pairs.push({
        id: rate.id,
        pairKey,
        directRate: rate,
        inverseRate: inverseRate || null,
        fromCurrency: rate.from_currency,
        toCurrency: rate.to_currency,
        effectiveDate: rate.effective_date
      });
    });

    return pairs;
  }, [exchangeRates]);

  useEffect(() => {
    loadCurrencies();
    loadExchangeRates();
    loadProfitWarnings();
  }, []);

  // Load profit margin warnings
  const loadProfitWarnings = async () => {
    try {
      const { data, error } = await supabase.rpc('check_rate_profit_warnings');
      if (error) {
        console.error('Error loading profit warnings:', error);
        return;
      }
      setProfitWarnings(data || []);
    } catch (error) {
      console.error('Error loading profit warnings:', error);
    }
  };

  // ===== FINANCIAL HANDLERS =====
  const handleFinancialSave = () => {
    toast({ title: t('settings.saveSuccess') });
  };

  const activeUsdCupRate = useMemo(() => {
    const row = exchangeRates.find((r) => r.is_active !== false && r.from_currency?.code === 'USD' && r.to_currency?.code === 'CUP');
    return row ? Number(row.rate) : null;
  }, [exchangeRates]);
  const showStaleBanner = canWriteRates && (repriceFailed
    || (lastRunRate !== null && activeUsdCupRate !== null && Math.abs(activeUsdCupRate - lastRunRate) > REPRICE_RATE_TOLERANCE));

  // After preloading the form from the reference, bring it into view and focus the rate field.
  useEffect(() => {
    if (!preloadTick) return;
    const node = rateFormRef.current;
    if (!node) return;
    node.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    node.querySelector('input[type="number"]')?.focus();
  }, [preloadTick]);

  // ===== FINANCIAL HANDLERS =====
  const handleFinancialSave = async () => {
    try {
      const saved = await saveMarginSettings({
        productProfit: localFinancial.productProfit,
        comboProfit: localFinancial.comboProfit
      });
      applyMarginSettings(saved);
      toast({ title: t('settings.saveSuccess') });
    } catch (error) {
      const isValidation = error?.code === ERROR_CODES.VALIDATION_FAILED;
      toast({
        title: t('common.error'),
        description: isValidation
          ? t('settings.financial.marginInvalid')
          : t('settings.financial.marginSaveError'),
        variant: 'destructive'
      });
    }
  };

  // ===== CURRENCIES HANDLERS =====
  const loadCurrencies = async () => {
    try {
      // Load ALL currencies including inactive ones
      const currencies = await getAllCurrencies();
      setCurrencies(currencies || []);
    } catch (error) {
      console.error('Error loading currencies:', error);
      toast({
        title: t('common.error'),
        description: t('settings.financial.errorLoadingCurrencies'),
        variant: 'destructive'
      });
    }
  };

  const handleCurrencySubmit = async () => {
    if (!currencyForm.code || !currencyForm.name_es || !currencyForm.name_en || !currencyForm.symbol) {
      toast({
        title: t('common.error'),
        description: t('settings.financial.fillAllFields'),
        variant: 'destructive'
      });
      return;
    }

    try {
      if (currencyForm.is_base) {
        await supabase.from('currencies')
          .update({ is_base: false })
          .eq('is_base', true)
          .neq('id', editingCurrency?.id || '00000000-0000-0000-0000-000000000000');
      }

      if (editingCurrency) {
        const { error } = await updateCurrency(editingCurrency.id, currencyForm);
        if (error) throw error;
        toast({
          title: t('settings.financial.currencyUpdated'),
          description: t('settings.financial.currencyUpdatedSuccess')
        });
      } else {
        const { error } = await createCurrency(currencyForm);
        if (error) throw error;
        toast({
          title: t('settings.financial.currencyCreated'),
          description: t('settings.financial.currencyCreatedSuccess')
        });
      }

      setCurrencyForm({ code: '', name_es: '', name_en: '', symbol: '', is_base: false });
      setEditingCurrency(null);
      await loadCurrencies();
    } catch (error) {
      console.error('Error saving currency:', error);
      toast({
        title: 'Error',
        description: error.message,
        variant: 'destructive'
      });
    }
  };

  const handleEditCurrency = (currency) => {
    setEditingCurrency(currency);
    setCurrencyForm({
      code: currency.code,
      name_es: currency.name_es,
      name_en: currency.name_en,
      symbol: currency.symbol,
      is_base: currency.is_base || false
    });
  };

  const handleRemoveCurrency = async (currencyId) => {
    if (!canWriteRates) return;
    if (!(await confirm({
      title: t('common.confirmDialog.deleteTitle'),
      description: t('settings.financial.confirmDeleteCurrency'),
      confirmLabel: t('common.confirmDialog.delete'),
      variant: 'destructive'
    }))) {
      return;
    }

    try {
      await supabase.from('exchange_rates')
        .update({ is_active: false })
        .or(`from_currency_id.eq.${currencyId},to_currency_id.eq.${currencyId}`);

      const { error } = await deleteCurrency(currencyId);
      if (error) throw error;

      toast({
        title: t('settings.financial.currencyDeleted')
      });

      await loadCurrencies();
    } catch (error) {
      console.error('Error deleting currency:', error);
      toast({
        title: 'Error',
        description: error.message,
        variant: 'destructive'
      });
    }
  };

  // Selector visibility: the base currency and the last visible one must stay in the public selector.
  const isInSelector = (c) => c.is_active && c.show_in_selector !== false;
  const visibleSelectorCount = currencies.filter(isInSelector).length;

  const handleToggleShowInSelector = async (currency) => {
    try {
      await setCurrencyShowInSelector(currency.id, currency.show_in_selector === false);
      await loadCurrencies();
    } catch (error) {
      console.error('Error updating selector visibility:', error);
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    }
  };

  const handleCancelEdit = () => {
    setEditingCurrency(null);
    setCurrencyForm({ code: '', name_es: '', name_en: '', symbol: '', is_base: false });
  };

  // Open confirmation modal for toggle
  const handleToggleCurrencyClick = (currency) => {
    setConfirmModal({
      isOpen: true,
      currency,
      newStatus: !currency.is_active
    });
  };

  // Execute the actual toggle after confirmation
  const handleToggleCurrencyConfirm = async () => {
    const { currency, newStatus } = confirmModal;
    if (!currency) return;

    try {
      await updateCurrency(currency.id, { is_active: newStatus });
      toast({
        title: newStatus
          ? t('settings.financial.currencyActivated')
          : t('settings.financial.currencyDeactivated'),
        description: `${currency.code} - ${language === 'es' ? currency.name_es : currency.name_en}`
      });
      await loadCurrencies();
    } catch (error) {
      console.error('Error toggling currency status:', error);
      toast({
        title: t('common.error'),
        description: error.message,
        variant: 'destructive'
      });
    }
  };

  // Close the confirmation modal
  const handleCloseConfirmModal = () => {
    setConfirmModal({ isOpen: false, currency: null, newStatus: false });
  };

  // ===== EXCHANGE RATES HANDLERS =====
  // An expired session surfaces as 401 / 42501: guide the admin instead of showing the raw error
  const handleSessionExpired = (error) => {
    if (!isSessionExpiredError(error)) return false;
    setSessionExpired(true);
    toast({
      title: t('common.error'),
      description: t('settings.financial.sessionExpired'),
      variant: 'destructive'
    });
    return true;
  };

  const loadExchangeRates = async () => {
    setLoadingRates2(true);
    try {
      const rates = await getAllExchangeRates();
      setExchangeRates(rates || []);
      setSessionExpired(false);
    } catch (error) {
      if (!handleSessionExpired(error)) {
        console.error('Error loading exchange rates:', error);
      }
      setExchangeRates([]);
    } finally {
      setLoadingRates2(false);
    }
  };

  const handleRetryAfterSessionExpired = async () => {
    setRefreshingSession(true);
    try {
      const { data, error } = await refreshSessionOnce(supabase.auth);
      if (error || !data?.session) {
        // During a refresh cooldown the helper answers with a retryable network error: the session is not lost.
        const reconnecting = error?.name === 'AuthRetryableFetchError';
        toast({
          title: t('common.error'),
          description: reconnecting ? t('auth.sessionReconnecting') : t('settings.financial.sessionExpiredSignIn'),
          variant: 'destructive'
        });
        return;
      }
      await loadExchangeRates();
    } finally {
      setRefreshingSession(false);
    }
  };

  // Text for a failed rate write. Only the RLS refusal proves a role problem; a 0-row result means the rate is gone
  // (a plain admin never gets here: the handlers are guarded by canWriteRates).
  const rateWriteErrorMessage = (error) => {
    if (error?.context?.requiredRole === 'super_admin') return t('settings.financial.ratesSuperAdminOnly');
    if (error?.code === 'EXCHANGE_RATE_PAIR_PARTIAL') return t('settings.financial.ratePairPartial');
    if (error?.code === 'EXCHANGE_RATE_PAIR_INCOMPLETE') return t('settings.financial.ratePairIncomplete');
    // The service refuses it up front; the DB constraint (rate >= market_rate) is the backstop when the market field was left untouched
    if (error?.context?.fieldErrors?.marketRate || /rate_higher_than_market/.test(error?.message || '')) {
      return t('settings.financial.marketAboveRate');
    }
    if (error?.code === 'NOT_FOUND' && error?.context?.reason === 'no_rows') {
      return canWriteRates ? t('settings.financial.rateNotFound') : t('settings.financial.ratesSuperAdminOnly');
    }
    return error.message;
  };

  // ----- Catalog repricing: one confirmation before saving a USD<->CUP rate, apply right after -----
  const affectedCounts = (data) => ({ products: Number(data?.products_affected ?? 0), combos: Number(data?.combos_affected ?? 0) });

  // Rates and skipped-products lines shared by both confirmation dialogs.
  const repriceRateDetails = (data) => {
    const next = Number(data?.rate);
    if (!Number.isFinite(next)) return null;
    const previous = data.previous_rate == null ? null : Number(data.previous_rate);
    const pct = data.rate_pct_change ?? (previous ? ((next - previous) / previous) * 100 : null);
    const skipped = Array.isArray(data.skipped_products) ? data.skipped_products.length : 0;
    return (
      <>
        <span className="mt-2 block">
          {previous === null || pct === null
            ? t('settings.financial.repricing.ratesNew', { next })
            : t('settings.financial.repricing.rates', { previous, next, pct: formatPct(pct) })}
        </span>
        {skipped > 0 && <span className="mt-2 block">{t('settings.financial.repricing.skippedProducts', { count: skipped })}</span>}
      </>
    );
  };

  // Resolves to { apply, confirmLarge, confirmed, expectedRate } or null when the owner cancelled.
  const askRepriceConfirmation = async (data, expectedRate) => {
    const { products, combos } = affectedCounts(data);
    const large = Boolean(data.requires_extra_confirmation);
    const accepted = await confirm({
      title: t('settings.financial.repricing.confirmTitle'),
      description: (
        <>
          <span className="block">
            {t('settings.financial.repricing.summary', {
              products, combos, avg: formatPct(data.avg_pct_change), max: formatPct(data.max_abs_pct_change)
            })}
          </span>
          {repriceRateDetails(data)}
          {large && (
            <span className="mt-2 block font-semibold text-destructive">{t('settings.financial.repricing.largeWarning')}</span>
          )}
        </>
      ),
      confirmLabel: t('settings.financial.repricing.confirmAction'),
      variant: large ? 'warning' : 'default'
    });
    if (!accepted) return null;
    if (large && !(await confirm({
      title: t('settings.financial.repricing.secondTitle'),
      description: (
        <>
          <span className="block">{t('settings.financial.repricing.secondMessage', { products, combos })}</span>
          {repriceRateDetails(data)}
        </>
      ),
      confirmLabel: t('settings.financial.repricing.secondAction'),
      variant: 'destructive'
    }))) return null;
    return { apply: true, confirmLarge: large, confirmed: true, expectedRate };
  };

  // Previews the repricing for the rate about to be saved. null = cancelled (save nothing); apply:false = save as today.
  // markStale: the rate is saved without repricing, so the stale-prices banner must appear afterwards.
  const planCatalogReprice = async (fromCode, toCode, rate) => {
    const saveAsToday = { apply: false, confirmLarge: false, confirmed: false };
    if (!canWriteRates || !isUsdCupPair(fromCode, toCode)) return saveAsToday;
    const usdCup = toUsdCupRate(fromCode, rate);
    if (!Number.isFinite(usdCup) || usdCup <= 0) return saveAsToday;
    const preview = await previewCatalogReprice(usdCup);
    if (preview?.error) {
      // The effect on prices is unknown: let the owner decide instead of blocking the rate.
      const saveWithoutPrices = await confirm({
        title: t('settings.financial.repricing.previewErrorTitle'),
        description: t('settings.financial.repricing.previewErrorMessage'),
        confirmLabel: t('settings.financial.repricing.previewErrorAction'),
        variant: 'warning'
      });
      return saveWithoutPrices ? { ...saveAsToday, markStale: true } : null;
    }
    const { products, combos } = affectedCounts(preview?.data);
    if (!preview?.data || products + combos === 0) return saveAsToday;
    return askRepriceConfirmation(preview.data, usdCup);
  };

  // Runs after the rate is saved. Never reverts the rate: a failure leaves the stale banner.
  const applyRepricing = async (plan) => {
    if (plan?.markStale) {
      setRepriceFailed(true);
      return;
    }
    if (!plan?.apply) return;
    const result = await applyCatalogReprice(plan.confirmLarge, plan.expectedRate);
    if (!result?.data) {
      setRepriceFailed(true);
      // rate_changed: the active rate moved after the owner confirmed. Never retry blindly: Retry re-previews.
      toast({
        title: t(result?.rateChanged ? 'settings.financial.repricing.rateChanged' : 'settings.financial.repricing.applyFailed'),
        description: t(result?.rateChanged ? 'settings.financial.repricing.rateChangedDesc' : 'settings.financial.repricing.applyFailedDesc'),
        variant: 'destructive'
      });
      return;
    }
    setRepriceFailed(false);
    if (result.data.rate != null) setLastRunRate(Number(result.data.rate));
    toast({
      title: t('settings.financial.repricing.applied'),
      description: t('settings.financial.repricing.appliedDesc', {
        products: Number(result.data.products_updated ?? 0), combos: Number(result.data.combos_updated ?? 0)
      })
    });
  };

  // Banner "Retry": same preview -> confirm -> apply at the active rate.
  const handleRetryReprice = async () => {
    if (!canWriteRates || retryingReprice) return;
    setRetryingReprice(true);
    try {
      const preview = await previewCatalogReprice(null);
      if (preview?.unavailable) {
        setRepriceFailed(false);
        return;
      }
      if (preview?.error || !preview?.data) {
        toast({ title: t('common.error'), description: t('settings.financial.repricing.previewFailed'), variant: 'destructive' });
        return;
      }
      const { products, combos } = affectedCounts(preview.data);
      const expectedRate = preview.data.rate == null ? null : Number(preview.data.rate);
      // Nothing to change: apply only records the run (no prices move), so no question is needed.
      const plan = products + combos === 0
        ? { apply: true, confirmLarge: Boolean(preview.data.requires_extra_confirmation), expectedRate }
        : await askRepriceConfirmation(preview.data, expectedRate);
      if (plan) await applyRepricing(plan);
    } finally {
      setRetryingReprice(false);
    }
  };

  const handleSaveRate = async () => {
    if (!canWriteRates) return;
    if (!newRate.fromCurrencyId || !newRate.toCurrencyId || !newRate.rate) {
      toast({
        title: t('settings.financial.incompleteData'),
        description: t('settings.financial.fillAllFields'),
        variant: 'destructive'
      });
      return;
    }

    // Market rate is optional - defaults to public rate if not set
    const marketRateValue = newRate.marketRate ? parseFloat(newRate.marketRate) : parseFloat(newRate.rate);
    const publicRateValue = parseFloat(newRate.rate);

    // Validate public rate >= market rate
    if (publicRateValue < marketRateValue) {
      toast({
        title: t('common.error'),
        description: language === 'es'
          ? 'La tasa pública debe ser mayor o igual que la tasa de mercado'
          : 'Public rate must be greater than or equal to market rate',
        variant: 'destructive'
      });
      return;
    }

    if (newRate.fromCurrencyId === newRate.toCurrencyId) {
      toast({
        title: t('common.error'),
        description: t('settings.financial.currenciesMustBeDifferent'),
        variant: 'destructive'
      });
      return;
    }

    if (!isRatePairAllowed(fromCurrency, toCurrency)) {
      toast({
        title: t('common.error'),
        description: t('settings.financial.pairNotAllowed'),
        variant: 'destructive'
      });
      return;
    }

    if (isUsdEurPair(fromCurrency?.code, toCurrency?.code) && !validateUsdEurRate(newRate.rate).ok) {
      toast({
        title: t('common.error'),
        description: t('settings.financial.rateOutOfBand', USD_EUR_BOUNDS),
        variant: 'destructive'
      });
      return;
    }

    // Check for duplicate exchange rate pair
    if (duplicateRateInfo) {
      toast({
        title: t('common.error'),
        description: language === 'es'
          ? `Ya existe una tasa de cambio para ${duplicateRateInfo.fromCode}/${duplicateRateInfo.toCode}. Elimínala primero si deseas crear una nueva.`
          : `An exchange rate already exists for ${duplicateRateInfo.fromCode}/${duplicateRateInfo.toCode}. Delete it first if you want to create a new one.`,
        variant: 'destructive'
      });
      return;
    }

    try {
      const rateData = {
        ...newRate,
        marketRate: marketRateValue.toString()
      };
      const result = await saveExchangeRate(rateData);
      if (result.error) throw result.error;

      // Calculate inverse rates
      const inversePublicRate = 1 / publicRateValue;
      const inverseMarketRate = 1 / marketRateValue;

      const inverseRate = {
        fromCurrencyId: newRate.toCurrencyId,
        toCurrencyId: newRate.fromCurrencyId,
        rate: inversePublicRate.toString(),
        marketRate: inverseMarketRate.toString(),
        effectiveDate: newRate.effectiveDate
      };
      const inverseResult = await saveExchangeRate(inverseRate);
      if (inverseResult.error) throw inverseResult.error;

      await loadExchangeRates();
      await loadProfitWarnings();
      setShowAddRate(false);
      setNewRate({
        fromCurrencyId: '', toCurrencyId: '', rate: '', marketRate: '',
        effectiveDate: new Date().toISOString().split('T')[0]
      });

      toast({
        title: t('settings.financial.ratesSaved')
      });
      await applyRepricing(reprice);
    } catch (error) {
      if (!handleSessionExpired(error)) {
        console.error('Error saving rate:', error);
        toast({
          title: t('settings.financial.saveError'),
          description: rateWriteErrorMessage(error),
          variant: 'destructive'
        });
      }
      await loadExchangeRates();
    }
  };

  const handleDeleteRate = async (rateId) => {
    if (!canWriteRates) return;
    if (!(await confirm({
      title: t('common.confirmDialog.deleteTitle'),
      description: t('settings.financial.confirmDeleteRate'),
      confirmLabel: t('common.confirmDialog.delete'),
      variant: 'destructive'
    }))) {
      return;
    }

    try {
      const result = await deleteExchangeRate(rateId);
      if (result.error) throw result.error;

      await loadExchangeRates();
      toast({
        title: t('settings.financial.rateDeleted')
      });
    } catch (error) {
      if (handleSessionExpired(error)) return;
      console.error('Error deleting rate:', error);
      toast({
        title: 'Error',
        description: rateWriteErrorMessage(error),
        variant: 'destructive'
      });
      // rateNotFound promises a reload: show the real state
      await loadExchangeRates();
    }
  };

  // Delete exchange rate pair (both direct and inverse)
  const handleDeleteRatePair = async (fromCurrencyId, toCurrencyId) => {
    if (!canWriteRates) return;
    // "Delete" only deactivates (soft delete): say so, name the pair and state the consequence.
    const fromCode = currencies.find(c => c.id === fromCurrencyId)?.code ?? '?';
    const toCode = currencies.find(c => c.id === toCurrencyId)?.code ?? '?';
    const confirmMessage = t('settings.financial.deactivatePairConfirm', { pair: `${fromCode} <-> ${toCode}` });

    if (!(await confirm({
      title: t('common.confirmDialog.deactivateTitle'),
      description: confirmMessage,
      confirmLabel: t('common.confirmDialog.deactivate'),
      variant: 'destructive'
    }))) {
      return;
    }

    try {
      const result = await deleteExchangeRatePair(fromCurrencyId, toCurrencyId);
      if (result.error) throw result.error;

      await loadExchangeRates();
      toast({
        title: t('settings.financial.pairDeactivated'),
        description: t('settings.financial.pairDeactivatedDesc', { count: result.deletedCount })
      });
    } catch (error) {
      if (handleSessionExpired(error)) return;
      console.error('Error deleting rate pair:', error);
      toast({
        title: 'Error',
        description: rateWriteErrorMessage(error),
        variant: 'destructive'
      });
      // rateNotFound promises a reload: show the real state
      await loadExchangeRates();
    }
  };

  // Start editing a rate pair
  const handleEditRatePair = (pair, suggestedRate) => {
    if (!canWriteRates) return;
    setEditingRatePair({
      fromCurrencyId: pair.directRate.from_currency_id,
      toCurrencyId: pair.directRate.to_currency_id,
      rate: pair.directRate.rate,
      marketRate: pair.directRate.market_rate || pair.directRate.rate,
      effectiveDate: pair.effectiveDate || new Date().toISOString().split('T')[0],
      fromCurrency: pair.fromCurrency,
      toCurrency: pair.toCurrency
    });
    setShowAddRate(false);
  };

  // Opens the existing edit form with the suggested value: every guard of that form (market rate, large-change
  // confirmation, repricing) still applies and nothing is saved until the owner confirms.
  const handleReviewConflict = (conflict) => {
    const { fromCurrencyId, toCurrencyId } = conflict.adjustable;
    const pair = groupedExchangeRates.find(p =>
      (p.directRate.from_currency_id === fromCurrencyId && p.directRate.to_currency_id === toCurrencyId)
      || (p.directRate.from_currency_id === toCurrencyId && p.directRate.to_currency_id === fromCurrencyId)
    );
    if (!pair) return;
    const sameDirection = pair.directRate.from_currency_id === fromCurrencyId;
    const suggested = sameDirection ? conflict.suggestedRate : 1 / conflict.suggestedRate;
    handleEditRatePair(pair, Number(suggested.toFixed(suggested >= 1 ? 4 : 6)));
    setShowAddRate(false);
  };

    const marketRateValue = editingRatePair.marketRate ? parseFloat(editingRatePair.marketRate) : parseFloat(editingRatePair.rate);
    const publicRateValue = parseFloat(editingRatePair.rate);

    // Validate public rate >= market rate
    if (publicRateValue < marketRateValue) {
      toast({
        title: t('common.error'),
        description: language === 'es'
          ? 'La tasa pública debe ser mayor o igual que la tasa de mercado'
          : 'Public rate must be greater than or equal to market rate',
        variant: 'destructive'
      });
      return;
    }

    try {
      const result = await updateExchangeRatePair(
        editingRatePair.fromCurrencyId,
        editingRatePair.toCurrencyId,
        editingRatePair.rate,
        editingRatePair.effectiveDate,
        marketRateValue.toString()
      );
      if (result.error) throw result.error;

      await loadExchangeRates();
      await loadProfitWarnings();
      setEditingRatePair(null);
      toast({
        title: language === 'es' ? 'Par de tasas actualizado' : 'Rate pair updated',
        description: language === 'es'
          ? 'Se actualizaron ambas tasas (directa e inversa)'
          : 'Both rates updated (direct and inverse)'
      });
      await applyRepricing(pair.reprice);
    } catch (error) {
      if (handleSessionExpired(error)) return;
      toast({
        title: 'Error',
        description: rateWriteErrorMessage(error),
        variant: 'destructive'
      });
      // The pair may be half written or gone: show the real state, not the stale list.
      await loadExchangeRates();
    }
  };

  const handleUpdateRatePair = async () => {
    if (!canWriteRates) return;
    if (!editingRatePair || !editingRatePair.rate) {
      toast({
        title: t('common.error'),
        description: t('settings.financial.fillAllFields'),
        variant: 'destructive'
      });
      return;
    }

    if (isUsdEurPair(editingRatePair.fromCurrency?.code, editingRatePair.toCurrency?.code)) {
      if (!validateUsdEurRate(editingRatePair.rate).ok) {
        toast({
          title: t('common.error'),
          description: t('settings.financial.rateOutOfBand', USD_EUR_BOUNDS),
          variant: 'destructive'
        });
        return;
      }
    }

    const reprice = await planCatalogReprice(editingRatePair.fromCurrency?.code, editingRatePair.toCurrency?.code, editingRatePair.rate);
    if (!reprice) return;
    const pair = { ...editingRatePair, reprice };

    // The repricing dialog already warned about a large change: do not ask the same thing twice.
    if (!reprice.confirmed && requiresChangeConfirmation(editingRatePair.originalRate, editingRatePair.rate)) {
      setRateChangeConfirm({ isOpen: true, pair });
      return;
    }

    await commitRatePairUpdate(pair);
  };

  const handleCloseRateChangeConfirm = () => setRateChangeConfirm({ isOpen: false, pair: null });
  const handleConfirmRateChange = () => {
    if (rateChangeConfirm.pair) commitRatePairUpdate(rateChangeConfirm.pair);
  };

  // Cancel editing rate pair
  const handleCancelEditRatePair = () => {
    setEditingRatePair(null);
  };

  return (
    <>
      {/* Financial Settings Section */}
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }} className="glass-effect p-8 rounded-2xl">
        <h2 className="text-2xl font-semibold mb-6 flex items-center">
          <DollarSign className="mr-3 text-blue-600" />
          {t('settings.financial.title')}
        </h2>

        {/* Profit Margins - Only showing active settings */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-6 mb-8">
          <div>
            <label className="block text-sm font-medium mb-1 truncate">{t('settings.financial.productProfit')}</label>
            <input
              type="number"
              value={localFinancial.productProfit}
              onChange={e => setLocalFinancial({ ...localFinancial, productProfit: parseFloat(e.target.value) })}
              placeholder="%"
              className="input-style w-full"
            />
            <p className="text-xs text-gray-500 mt-1">
              {language === 'es'
                ? 'Margen por defecto para productos sin margen individual'
                : 'Default margin for products without individual margin'}
            </p>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 truncate">{t('settings.financial.comboProfit')}</label>
            <input
              type="number"
              value={localFinancial.comboProfit}
              onChange={e => setLocalFinancial({ ...localFinancial, comboProfit: parseFloat(e.target.value) })}
              placeholder="%"
              className="input-style w-full"
            />
            <p className="text-xs text-gray-500 mt-1">
              {language === 'es'
                ? 'Margen por defecto para combos'
                : 'Default margin for combos'}
            </p>
          </div>
        </div>

        {/* Info box about other configurations */}
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg mb-6">
          <div className="flex items-start gap-3">
            <Info className="h-5 w-5 text-amber-600 mt-0.5 flex-shrink-0" />
            <div className="text-sm text-amber-800">
              <p className="font-medium mb-1">
                {language === 'es' ? 'Configuraciones adicionales:' : 'Additional configurations:'}
              </p>
              <ul className="list-disc list-inside space-y-1 text-amber-700">
                <li>
                  {language === 'es'
                    ? 'Tasas de cambio: Configuradas en la sección "Tasas de Cambio" abajo'
                    : 'Exchange rates: Configured in the "Exchange Rates" section below'}
                </li>
                <li>
                  {language === 'es'
                    ? 'Costos de envío: Configurados en Configuración → Envío (zonas de envío)'
                    : 'Shipping costs: Configured in Settings → Shipping (shipping zones)'}
                </li>
                <li>
                  {language === 'es'
                    ? 'Comisiones de remesas: Configuradas por tipo de remesa en la pestaña Remesas'
                    : 'Remittance commissions: Configured per remittance type in Remittances tab'}
                </li>
              </ul>
            </div>
          </div>
        </div>

        {/* Currencies Section */}
        <div className="border-t pt-6">
          <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-4">
            <h3 className="text-xl font-semibold">{t('settings.financial.currencies')}</h3>
          </div>

          {!canWriteRates && <SuperOnlyNote id={CURRENCY_DELETE_NOTE_ID}>{t('settings.financial.currencyDeleteSuperAdminOnly')}</SuperOnlyNote>}

          <div className="space-y-2 mb-6">
            {currencies.map(currency => (
              <div
                key={currency.id}
                className={`flex flex-wrap sm:flex-nowrap items-center gap-2 p-3 rounded-lg transition-colors ${
                  currency.is_active
                    ? 'bg-gray-50 hover:bg-gray-100'
                    : 'bg-gray-100 opacity-60 border border-dashed border-gray-300'
                }`}
              >
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <span className={`font-bold w-12 sm:w-16 shrink-0 ${!currency.is_active ? 'text-gray-400' : ''}`}>
                    {currency.code}
                  </span>
                  <span className={`truncate flex-1 text-sm sm:text-base ${!currency.is_active ? 'text-gray-400' : ''}`}>
                    {language === 'es' ? currency.name_es : currency.name_en}
                  </span>
                  <span className={`w-8 sm:w-12 text-center shrink-0 ${!currency.is_active ? 'text-gray-400' : ''}`}>
                    {currency.symbol}
                  </span>
                </div>
                <div className="flex items-center gap-1 sm:gap-2 ml-auto">
                  <label className="flex items-center gap-1 text-xs whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={currency.show_in_selector !== false}
                      disabled={currency.is_base || (isInSelector(currency) && visibleSelectorCount <= 1)}
                      onChange={() => handleToggleShowInSelector(currency)}
                      aria-label={`${t('settings.financial.showInSelector')}: ${currency.code}`}
                    />
                    {t('settings.financial.showInSelector')}
                  </label>
                  {/* Inactive badge */}
                  {!currency.is_active && (
                    <span className="text-xs bg-gray-300 text-gray-600 px-2 py-1 rounded font-semibold whitespace-nowrap">
                      {language === 'es' ? 'Inactiva' : 'Inactive'}
                    </span>
                  )}
                  {/* Base currency badge */}
                  {currency.is_base && (
                    <span className="text-xs text-white px-2 py-1 rounded font-semibold whitespace-nowrap" style={{
                      background: visualSettings.useGradient
                        ? `linear-gradient(to right, ${visualSettings.primaryColor}, ${visualSettings.secondaryColor})`
                        : visualSettings.primaryColor
                    }}>
                      {t('settings.financial.base')}
                    </span>
                  )}
                  <div className="flex gap-1 shrink-0">
                    {/* Toggle active/inactive button - disabled for base currency */}
                    <Button
                      variant={currency.is_active ? 'outline' : 'default'}
                      size="icon"
                      className={`h-8 w-8 ${!currency.is_active ? 'bg-green-600 hover:bg-green-700 text-white' : ''} ${currency.is_base ? 'opacity-50 cursor-not-allowed' : ''}`}
                      onClick={() => !currency.is_base && handleToggleCurrencyClick(currency)}
                      disabled={currency.is_base}
                      title={currency.is_base
                        ? (language === 'es' ? 'La moneda base no puede desactivarse' : 'Base currency cannot be deactivated')
                        : currency.is_active
                          ? (language === 'es' ? 'Desactivar moneda' : 'Deactivate currency')
                          : (language === 'es' ? 'Activar moneda' : 'Activate currency')
                      }
                    >
                      <Power className="h-3 w-3 sm:h-4 sm:w-4" />
                    </Button>
                    <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => handleEditCurrency(currency)}>
                      <Edit className="h-3 w-3 sm:h-4 sm:w-4" />
                    </Button>
                    <Button
                      variant="destructive"
                      size="icon"
                      className={`h-8 w-8 ${LOCKED_STYLE} ${currency.is_base ? 'opacity-50 cursor-not-allowed' : ''}`}
                      onClick={() => !currency.is_base && handleRemoveCurrency(currency.id)}
                      {...(canWriteRates ? { disabled: currency.is_base } : ratesLock(CURRENCY_DELETE_NOTE_ID))}
                      title={currency.is_base
                        ? (language === 'es' ? 'La moneda base no puede eliminarse' : 'Base currency cannot be deleted')
                        : (language === 'es' ? 'Eliminar moneda' : 'Delete currency')
                      }
                    >
                      <Trash2 className="h-3 w-3 sm:h-4 sm:w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-blue-50 p-4 rounded-lg">
            <h4 className="text-lg font-semibold mb-3">
              {editingCurrency ? t('settings.financial.editCurrency') : t('settings.financial.newCurrency')}
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
              <div>
                <label className="block text-sm font-medium mb-1">{t('settings.financial.code')}</label>
                <input
                  value={currencyForm.code}
                  onChange={e => setCurrencyForm({ ...currencyForm, code: e.target.value.toUpperCase() })}
                  placeholder="USD"
                  className="input-style w-full"
                  maxLength={3}
                  disabled={editingCurrency !== null}
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">{t('settings.financial.nameES')}</label>
                <input
                  value={currencyForm.name_es}
                  onChange={e => setCurrencyForm({ ...currencyForm, name_es: e.target.value })}
                  placeholder="Dólar"
                  className="input-style w-full"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">{t('settings.financial.nameEN')}</label>
                <input
                  value={currencyForm.name_en}
                  onChange={e => setCurrencyForm({ ...currencyForm, name_en: e.target.value })}
                  placeholder="Dollar"
                  className="input-style w-full"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">{t('settings.financial.symbol')}</label>
                <input
                  value={currencyForm.symbol}
                  onChange={e => setCurrencyForm({ ...currencyForm, symbol: e.target.value })}
                  placeholder="$"
                  className="input-style w-full"
                  maxLength={3}
                />
              </div>
            </div>
            <div className="mb-3">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={currencyForm.is_base}
                  onChange={e => setCurrencyForm({ ...currencyForm, is_base: e.target.checked })}
                  className="rounded"
                />
                <span className="text-sm font-medium">
                  {t('settings.financial.baseCurrency')}
                </span>
              </label>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleCurrencySubmit} className="flex-1 h-9" style={getPrimaryButtonStyle(visualSettings)}>
                {editingCurrency
                  ? <><Save className="h-4 w-4 sm:mr-2" /><span className="hidden sm:inline">{t('settings.financial.updateCurrency')}</span></>
                  : <><Plus className="h-4 w-4 sm:mr-2" /><span className="hidden sm:inline">{t('settings.financial.addCurrency')}</span></>
                }
              </Button>
              {editingCurrency && (
                <Button variant="outline" onClick={handleCancelEdit} className="h-9 px-3">
                  <span className="hidden sm:inline">{t('common.cancel')}</span>
                  <span className="sm:hidden">✕</span>
                </Button>
              )}
            </div>
          </div>
        </div>

        <div className="mt-6 text-right">
          <Button onClick={handleFinancialSave} style={getPrimaryButtonStyle(visualSettings)} className="h-9 px-3">
            <Save className="h-4 w-4 sm:mr-2" />
            <span className="hidden sm:inline">{t('common.saveSettings')}</span>
          </Button>
        </div>
      </motion.div>

      {/* Exchange Rates Section */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.4 }}
        className="glass-effect p-6 rounded-2xl mt-8"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
          <h3 className="text-xl sm:text-2xl font-bold" style={getHeadingStyle(visualSettings)}>
            {t('settings.financial.exchangeRates')}
          </h3>
          <Button
            onClick={() => canWriteRates && setShowAddRate(!showAddRate)}
            style={getPrimaryButtonStyle(visualSettings)}
            className={`h-8 px-2 sm:px-3 ${LOCKED_STYLE}`}
            title={t('settings.financial.newRate')}
            {...ratesLock()}
          >
            <Plus className="h-4 w-4 sm:mr-2" />
            <span className="hidden sm:inline">{t('settings.financial.newRate')}</span>
          </Button>
        </div>

        {showStaleBanner && (
          <div role="status" className="mb-4 flex flex-wrap items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{t('settings.financial.repricing.staleTitle')}</p>
              <p className="break-words">{t('settings.financial.repricing.staleMessage')}</p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={handleRetryReprice} disabled={retryingReprice}>
              {t('settings.financial.repricing.retry')}
            </Button>
          </div>
        )}

        {!canWriteRates && <SuperOnlyNote id={RATES_NOTE_ID}>{t('settings.financial.ratesSuperAdminOnly')}</SuperOnlyNote>}

        <FxReferenceCard
          onUse={handleUseReference}
          lockedBy={canWriteRates ? null : RATES_NOTE_ID}
          disabledReason={usdCurrency && eurCurrency ? null : t('settings.fxReference.missingCurrencies')}
        />

        {showAddRate && (
          <div ref={rateFormRef} className="bg-blue-50 p-4 rounded-lg mb-6">
            <h4 className="text-lg font-semibold mb-3">
              {t('settings.financial.addNewExchangeRate')}
            </h4>

            {/* Info box explaining how exchange rates work */}
            <div className="bg-blue-100 border border-blue-300 rounded-lg p-3 mb-4 flex items-start gap-2">
              <Info className="h-5 w-5 text-blue-600 mt-0.5 shrink-0" />
              <div className="text-sm text-blue-800">
                {language === 'es' ? (
                  <>
                    <strong>Tasas duales:</strong> La <span className="font-semibold text-amber-700">tasa de mercado</span> es el costo interno (lo que pagas).
                    La <span className="font-semibold text-green-700">tasa pública</span> es lo que ven los clientes.
                    <br />
                    <span className="text-blue-600 mt-1 block">La diferencia es tu margen de ganancia. Si la tasa de mercado queda vacía, se usa la tasa pública.</span>
                  </>
                ) : (
                  <>
                    <strong>Dual rates:</strong> The <span className="font-semibold text-amber-700">market rate</span> is your internal cost (what you pay).
                    The <span className="font-semibold text-green-700">public rate</span> is what customers see.
                    <br />
                    <span className="text-blue-600 mt-1 block">The difference is your profit margin. If market rate is empty, it uses the public rate.</span>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 mb-3">
              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('settings.financial.fromCurrency')}
                </label>
                <select
                  value={newRate.fromCurrencyId}
                  onChange={e => handleFromCurrencyChange(e.target.value)}
                  className="input-style w-full"
                >
                  <option value="">{t('settings.financial.select')}</option>
                  {fromOptions.map(c => (
                    <option key={c.id} value={c.id}>{c.code} - {language === 'es' ? c.name_es : c.name_en}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('settings.financial.toCurrency')}
                </label>
                <select
                  value={newRate.toCurrencyId}
                  onChange={e => setNewRate({ ...newRate, toCurrencyId: e.target.value })}
                  className="input-style w-full"
                >
                  <option value="">{t('settings.financial.select')}</option>
                  {toOptions.map(c => (
                    <option key={c.id} value={c.id}>{c.code} - {language === 'es' ? c.name_es : c.name_en}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('settings.financial.effectiveDate')}
                </label>
                <input
                  type="date"
                  value={newRate.effectiveDate}
                  onChange={e => setNewRate({ ...newRate, effectiveDate: e.target.value })}
                  className="input-style w-full"
                />
              </div>
            </div>

            {/* Dual rates: Market Rate and Public Rate */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
              <div>
                <label className="block text-sm font-medium mb-1 text-amber-700">
                  {language === 'es' ? 'Tasa de Mercado (Costo Interno)' : 'Market Rate (Internal Cost)'}
                </label>
                <input
                  type="number"
                  step="0.0001"
                  value={newRate.marketRate}
                  onChange={e => setNewRate({ ...newRate, marketRate: e.target.value })}
                  placeholder={language === 'es' ? 'Opcional - Lo que pagas' : 'Optional - What you pay'}
                  className="input-style w-full border-amber-300 focus:border-amber-500"
                />
                <p className="text-xs text-gray-500 mt-1">
                  {language === 'es' ? 'Si está vacío, se usa la tasa pública' : 'If empty, uses public rate'}
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1 text-green-700">
                  {language === 'es' ? 'Tasa Pública (Para Clientes)' : 'Public Rate (For Customers)'} *
                </label>
                <input
                  type="number"
                  step="0.0001"
                  value={newRate.rate}
                  onChange={e => setNewRate({ ...newRate, rate: e.target.value })}
                  placeholder="1.0000"
                  className="input-style w-full border-green-300 focus:border-green-500"
                />
                <p className="text-xs text-gray-500 mt-1">
                  {language === 'es' ? 'Lo que ven los clientes' : 'What customers see'}
                </p>
              </div>
            </div>

            {/* Visual preview of the rate and its inverse */}
            {fromCurrency && toCurrency && newRate.rate && (
              <div className="bg-white border border-blue-200 rounded-lg p-3 mb-4">
                <div className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-2">
                  <ArrowRightLeft className="h-4 w-4 text-blue-600" />
                  {language === 'es' ? 'Vista previa de conversión:' : 'Conversion preview:'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-green-50 border border-green-200 rounded p-2">
                    <span className="text-xs text-green-600 block mb-1">{language === 'es' ? 'Tasa pública' : 'Public rate'}</span>
                    <span className="font-mono text-green-800">
                      1 {fromCurrency.code} = {parseFloat(newRate.rate).toFixed(4)} {toCurrency.code}
                    </span>
                  </div>
                  {newRate.marketRate && (
                    <div className="bg-amber-50 border border-amber-200 rounded p-2">
                      <span className="text-xs text-amber-600 block mb-1">{language === 'es' ? 'Tasa de mercado' : 'Market rate'}</span>
                      <span className="font-mono text-amber-800">
                        1 {fromCurrency.code} = {parseFloat(newRate.marketRate).toFixed(4)} {toCurrency.code}
                      </span>
                    </div>
                  )}
                </div>

                {/* Profit margin calculation */}
                {newRate.marketRate && parseFloat(newRate.marketRate) > 0 && (
                  <div className={`mt-3 p-2 rounded ${
                    parseFloat(newRate.rate) < parseFloat(newRate.marketRate)
                      ? 'bg-red-100 border border-red-300'
                      : parseFloat(newRate.rate) === parseFloat(newRate.marketRate)
                        ? 'bg-yellow-100 border border-yellow-300'
                        : 'bg-green-100 border border-green-300'
                  }`}>
                    <span className="text-sm font-medium">
                      {language === 'es' ? 'Margen de ganancia: ' : 'Profit margin: '}
                      <span className={`font-bold ${
                        parseFloat(newRate.rate) < parseFloat(newRate.marketRate)
                          ? 'text-red-700'
                          : parseFloat(newRate.rate) === parseFloat(newRate.marketRate)
                            ? 'text-yellow-700'
                            : 'text-green-700'
                      }`}>
                        {(((parseFloat(newRate.rate) - parseFloat(newRate.marketRate)) / parseFloat(newRate.marketRate)) * 100).toFixed(2)}%
                      </span>
                    </span>
                    {parseFloat(newRate.rate) < parseFloat(newRate.marketRate) && (
                      <span className="text-xs text-red-600 block mt-1">
                        {language === 'es' ? '⚠️ PÉRDIDA: Tasa pública menor que tasa de mercado' : '⚠️ LOSS: Public rate is below market rate'}
                      </span>
                    )}
                    {parseFloat(newRate.rate) === parseFloat(newRate.marketRate) && (
                      <span className="text-xs text-yellow-600 block mt-1">
                        {language === 'es' ? '⚠️ Sin margen de ganancia' : '⚠️ No profit margin'}
                      </span>
                    )}
                  </div>
                )}

                <div className="mt-3 text-xs text-gray-500">
                  <span>{language === 'es' ? 'Tasa inversa automática: ' : 'Auto inverse rate: '}</span>
                  <span className="font-mono">1 {toCurrency.code} = {inverseRate?.toFixed(6)} {fromCurrency.code}</span>
                </div>
              </div>
            )}

            {/* Warning for duplicate rate */}
            {duplicateRateInfo && (
              <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 mb-4 flex items-start gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
                <div className="text-sm text-amber-800">
                  <strong>{language === 'es' ? 'Tasa existente:' : 'Existing rate:'}</strong>{' '}
                  {language === 'es'
                    ? `Ya existe una tasa para ${duplicateRateInfo.fromCode}/${duplicateRateInfo.toCode} (${Number(duplicateRateInfo.rate.rate).toFixed(4)}). Elimínala primero si deseas crear una nueva.`
                    : `A rate for ${duplicateRateInfo.fromCode}/${duplicateRateInfo.toCode} already exists (${Number(duplicateRateInfo.rate.rate).toFixed(4)}). Delete it first to create a new one.`
                  }
                </div>
              </div>
            )}

            <Button
              onClick={handleSaveRate}
              style={duplicateRateInfo ? undefined : getPrimaryButtonStyle(visualSettings)}
              className="h-9 px-3"
              disabled={!!duplicateRateInfo}
              variant={duplicateRateInfo ? 'secondary' : 'default'}
            >
              <Plus className="h-4 w-4 sm:mr-2" />
              <span className="hidden sm:inline">{t('settings.financial.saveRates')}</span>
            </Button>
          </div>
        )}

        {/* Edit Exchange Rate Pair Form */}
        {editingRatePair && (
          <div ref={rateFormRef} className="bg-amber-50 p-4 rounded-lg mb-6 border border-amber-200">
            <h4 className="text-lg font-semibold mb-3 flex items-center gap-2">
              <Edit className="h-5 w-5 text-amber-600" />
              {language === 'es' ? 'Editar Par de Tasas' : 'Edit Rate Pair'}
              <span className="text-sm font-normal text-gray-600">
                ({editingRatePair.fromCurrency?.code} ↔ {editingRatePair.toCurrency?.code})
              </span>
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
              <div>
                <label className="block text-sm font-medium mb-1 text-amber-700">
                  {language === 'es' ? 'Tasa de Mercado (Costo)' : 'Market Rate (Cost)'}
                </label>
                <input
                  type="number"
                  step="0.0001"
                  value={editingRatePair.marketRate}
                  onChange={e => setEditingRatePair({ ...editingRatePair, marketRate: e.target.value })}
                  placeholder="1.0000"
                  className="input-style w-full border-amber-300"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1 text-green-700">
                  {language === 'es' ? 'Tasa Pública' : 'Public Rate'} (1 {editingRatePair.fromCurrency?.code} = ? {editingRatePair.toCurrency?.code})
                </label>
                <input
                  id="edit-rate-value"
                  type="number"
                  step="0.0001"
                  value={editingRatePair.rate}
                  onChange={e => setEditingRatePair({ ...editingRatePair, rate: e.target.value })}
                  placeholder="1.0000"
                  className="input-style w-full border-green-300"
                />
              </div>
              {canWriteRates && (
                <div>
                  <label htmlFor="edit-market-rate" className="block text-sm font-medium mb-1">
                    {t('settings.financial.marketRate')}
                  </label>
                  <input
                    id="edit-market-rate"
                    type="number"
                    step="0.0001"
                    min="0"
                    value={editingRatePair.marketRate ?? ''}
                    onChange={e => setEditingRatePair({ ...editingRatePair, marketRate: e.target.value })}
                    aria-describedby="edit-market-rate-hint"
                    className="input-style w-full"
                  />
                  <p id="edit-market-rate-hint" className="text-xs text-gray-500 mt-1">{t('settings.financial.marketRateHint')}</p>
                </div>
              )}
              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('settings.financial.effectiveDate')}
                </label>
                <input
                  type="date"
                  value={editingRatePair.effectiveDate}
                  onChange={e => setEditingRatePair({ ...editingRatePair, effectiveDate: e.target.value })}
                  className="input-style w-full"
                />
              </div>
            </div>

            {/* Preview of changes with profit margin */}
            {editingRatePair.rate && (
              <div className="bg-white border border-amber-200 rounded-lg p-3 mb-4">
                <div className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-2">
                  <ArrowRightLeft className="h-4 w-4 text-amber-600" />
                  {language === 'es' ? 'Vista previa de cambios:' : 'Preview of changes:'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="bg-amber-50 border border-amber-200 rounded p-2">
                    <span className="text-xs text-amber-600 block mb-1">{language === 'es' ? 'Mercado' : 'Market'}</span>
                    <span className="font-mono text-amber-800">
                      {parseFloat(editingRatePair.marketRate || editingRatePair.rate).toFixed(4)}
                    </span>
                  </div>
                  <div className="bg-green-50 border border-green-200 rounded p-2">
                    <span className="text-xs text-green-600 block mb-1">{language === 'es' ? 'Pública' : 'Public'}</span>
                    <span className="font-mono text-green-800">
                      {parseFloat(editingRatePair.rate).toFixed(4)}
                    </span>
                  </div>
                  {editingRatePair.marketRate && parseFloat(editingRatePair.marketRate) > 0 && (
                    <div className={`rounded p-2 ${
                      parseFloat(editingRatePair.rate) < parseFloat(editingRatePair.marketRate)
                        ? 'bg-red-100 border border-red-300'
                        : parseFloat(editingRatePair.rate) === parseFloat(editingRatePair.marketRate)
                          ? 'bg-yellow-100 border border-yellow-300'
                          : 'bg-blue-50 border border-blue-200'
                    }`}>
                      <span className="text-xs block mb-1">{language === 'es' ? 'Margen' : 'Margin'}</span>
                      <span className="font-mono font-bold">
                        {(((parseFloat(editingRatePair.rate) - parseFloat(editingRatePair.marketRate)) / parseFloat(editingRatePair.marketRate)) * 100).toFixed(2)}%
                      </span>
                    </div>
                  )}
                  <div className="bg-gray-50 border border-gray-200 rounded p-2">
                    <span className="text-xs text-gray-600 block mb-1">{language === 'es' ? 'Inversa automática' : 'Auto inverse'}</span>
                    <span className="font-mono text-gray-700 text-sm">
                      1 {editingRatePair.toCurrency?.code} = {(1 / parseFloat(editingRatePair.rate)).toFixed(6)} {editingRatePair.fromCurrency?.code}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <div className="mb-4 space-y-2">
              <RateCoherenceNotice id="edit-rate-coherence" conflicts={editRateConflicts} t={t} baseCode={baseCode} />
              {touchesBizumRate(editingRatePair.fromCurrency?.code, editingRatePair.toCurrency?.code) && (
                <p id="edit-rate-bizum-note" className="text-sm text-gray-800">{t('settings.financial.coherence.bizumNote')}</p>
              )}
            </div>

            <div className="flex gap-2">
              <Button
                onClick={handleUpdateRatePair}
                style={getPrimaryButtonStyle(visualSettings)}
                className="h-9 px-3"
              >
                <Save className="h-4 w-4 sm:mr-2" />
                <span className="hidden sm:inline">{language === 'es' ? 'Guardar Cambios' : 'Save Changes'}</span>
              </Button>
              <Button
                onClick={handleCancelEditRatePair}
                variant="outline"
                className="h-9 px-3"
              >
                <span>{language === 'es' ? 'Cancelar' : 'Cancel'}</span>
              </Button>
            </div>
          </div>
        )}

        {/* Profit Warnings Section */}
        {profitWarnings.length > 0 && (
          <div className="bg-red-50 border border-red-300 rounded-lg p-4 mb-6">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle className="h-5 w-5 text-red-600" />
              <h4 className="font-semibold text-red-800">
                {language === 'es' ? 'Alertas de Margen de Ganancia' : 'Profit Margin Alerts'}
              </h4>
            </div>
            <div className="space-y-2">
              {profitWarnings.map((warning, idx) => (
                <div
                  key={idx}
                  className={`p-2 rounded text-sm ${
                    warning.warning_level === 'critical' ? 'bg-red-200 text-red-900' :
                    warning.warning_level === 'danger' ? 'bg-orange-200 text-orange-900' :
                    'bg-yellow-200 text-yellow-900'
                  }`}
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="font-medium">
                      {warning.from_currency} → {warning.to_currency}
                    </span>
                    <span className="font-mono text-xs">
                      {language === 'es' ? 'Mercado' : 'Market'}: {Number(warning.market_rate).toFixed(4)} |
                      {language === 'es' ? ' Público' : ' Public'}: {Number(warning.public_rate).toFixed(4)} |
                      {language === 'es' ? ' Margen' : ' Margin'}: {warning.spread_percent}%
                    </span>
                  </div>
                  <p className="text-xs mt-1 font-semibold">
                    {warning.warning_level === 'critical' && '🔴 '}
                    {warning.warning_level === 'danger' && '🟠 '}
                    {warning.warning_level === 'warning' && '🟡 '}
                    {warning.warning_message}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {loadingRates2 ? (
          <p className="text-center py-8 text-gray-500">{t('common.loading')}</p>
        ) : groupedExchangeRates.length === 0 ? (
          <div className="text-center py-8 text-gray-500">
            <ArrowRightLeft className="h-12 w-12 mx-auto mb-4 opacity-30" />
            <p>{language === 'es' ? 'No hay tasas de cambio configuradas' : 'No exchange rates configured'}</p>
            <p className="text-sm mt-2">
              {language === 'es'
                ? 'Haz clic en "Nueva tasa" para agregar un par de tasas de cambio'
                : 'Click "New rate" to add an exchange rate pair'
              }
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <RateCoherenceNotice
              id="rate-coherence-list"
              conflicts={listConflicts}
              t={t}
              baseCode={baseCode}
              title={t('settings.financial.coherence.title')}
              onReview={canWriteRates ? handleReviewConflict : undefined}
            />
            {groupedExchangeRates.map(pair => (
              <div key={pair.pairKey} className="border rounded-lg p-4 bg-white hover:bg-gray-50 transition-colors">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="font-bold text-lg">{pair.fromCurrency?.code}</span>
                      <ArrowRightLeft className="h-4 w-4 text-gray-400" />
                      <span className="font-bold text-lg">{pair.toCurrency?.code}</span>
                      {pair.directRate.is_derived && (
                        <span className="ml-1 rounded border border-gray-500 bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-800">
                          {t('settings.financial.derivedRateBadge')}
                        </span>
                      )}
                    </div>

                    {/* Dual rates display */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      {/* Market Rate (internal cost) */}
                      <div className="bg-amber-50 border border-amber-200 rounded p-2">
                        <span className="text-xs text-amber-600 block mb-1">
                          {language === 'es' ? 'Tasa Mercado (Costo)' : 'Market Rate (Cost)'}
                        </span>
                        <span className="font-mono text-amber-800">
                          {pair.directRate.market_rate
                            ? Number(pair.directRate.market_rate).toFixed(4)
                            : Number(pair.directRate.rate).toFixed(4)
                          }
                        </span>
                      </div>

                      {/* Public Rate (customer facing) */}
                      <div className="bg-green-50 border border-green-200 rounded p-2">
                        <span className="text-xs text-green-600 block mb-1">
                          {language === 'es' ? 'Tasa Pública' : 'Public Rate'}
                        </span>
                        <span className="font-mono text-green-800">
                          {Number(pair.directRate.rate).toFixed(4)}
                        </span>
                      </div>

                      {/* Profit Margin */}
                      {pair.directRate.market_rate && (
                        <div className={`rounded p-2 ${
                          Number(pair.directRate.rate) < Number(pair.directRate.market_rate)
                            ? 'bg-red-100 border border-red-300'
                            : Number(pair.directRate.rate) === Number(pair.directRate.market_rate)
                              ? 'bg-yellow-100 border border-yellow-300'
                              : 'bg-blue-50 border border-blue-200'
                        }`}>
                          <span className={`text-xs block mb-1 ${
                            Number(pair.directRate.rate) < Number(pair.directRate.market_rate)
                              ? 'text-red-600'
                              : Number(pair.directRate.rate) === Number(pair.directRate.market_rate)
                                ? 'text-yellow-600'
                                : 'text-blue-600'
                          }`}>
                            {language === 'es' ? 'Margen' : 'Margin'}
                          </span>
                          <span className={`font-mono font-bold ${
                            Number(pair.directRate.rate) < Number(pair.directRate.market_rate)
                              ? 'text-red-700'
                              : Number(pair.directRate.rate) === Number(pair.directRate.market_rate)
                                ? 'text-yellow-700'
                                : 'text-blue-800'
                          }`}>
                            {(((Number(pair.directRate.rate) - Number(pair.directRate.market_rate)) / Number(pair.directRate.market_rate)) * 100).toFixed(2)}%
                          </span>
                        </div>
                      )}

                      {/* Inverse rate */}
                      {pair.inverseRate ? (
                        <div className="bg-gray-50 border border-gray-200 rounded p-2">
                          <span className="text-xs text-gray-600 block mb-1">
                            {language === 'es' ? 'Inversa' : 'Inverse'}
                          </span>
                          <span className="font-mono text-gray-700 text-sm">
                            1 {pair.toCurrency?.code} = {Number(pair.inverseRate.rate).toFixed(6)} {pair.fromCurrency?.code}
                          </span>
                        </div>
                      ) : (
                        <div className="bg-gray-50 border border-gray-200 rounded p-2">
                          <span className="text-xs text-gray-500 block mb-1">
                            {language === 'es' ? 'Inversa' : 'Inverse'}
                          </span>
                          <span className="text-gray-400 text-sm">
                            {language === 'es' ? 'No config.' : 'Not set'}
                          </span>
                        </div>
                      )}
                    </div>

                    {pair.directRate.is_derived && (
                      <p className="mt-2 text-xs text-gray-700">{t('settings.financial.derivedRateNote')}</p>
                    )}
                    {canWriteRates && Number(pair.directRate.market_rate) > 0 && (
                      <div data-testid="market-rate-info" className="mt-2 text-xs text-gray-600">
                        {t('settings.financial.marketRateInfo', {
                          market: `${Number(pair.directRate.market_rate).toFixed(4)} ${pair.toCurrency?.code ?? ''}`.trim(),
                          diff: formatMarketDifference(pair.directRate.rate, pair.directRate.market_rate)
                        })}
                      </div>
                    )}
                    <div className="mt-2 text-xs text-gray-500">
                      {language === 'es' ? 'Vigente desde: ' : 'Effective: '}
                      {new Date(pair.effectiveDate).toLocaleDateString()}
                    </div>
                    {pair.directRate.updated_at && (
                      <div className="text-xs text-gray-500">
                        {t('settings.financial.rateUpdatedAt', { date: formatDateTime(pair.directRate.updated_at, language) })}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className={LOCKED_STYLE}
                      onClick={() => handleEditRatePair(pair)}
                      title={language === 'es' ? 'Editar par de tasas' : 'Edit rate pair'}
                      {...ratesLock()}
                    >
                      <Edit className="h-4 w-4 mr-1" />
                      <span className="hidden sm:inline">
                        {language === 'es' ? 'Editar' : 'Edit'}
                      </span>
                    </Button>
                    {!pair.directRate.is_derived && (
                    <Button
                      variant="destructive"
                      size="sm"
                      className={LOCKED_STYLE}
                      onClick={() => handleDeleteRatePair(pair.directRate.from_currency_id, pair.directRate.to_currency_id)}
                      title={t('settings.financial.deactivatePairTitle')}
                      {...ratesLock()}
                    >
                      <Trash2 className="h-4 w-4 mr-1" />
                      <span className="hidden sm:inline">
                        {t('settings.financial.deactivatePair')}
                      </span>
                    </Button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </motion.div>

      {/* Large rate change confirmation */}
      <ConfirmationModal
        isOpen={rateChangeConfirm.isOpen}
        onClose={handleCloseRateChangeConfirm}
        onConfirm={handleConfirmRateChange}
        title={t('settings.financial.rateChangeConfirmTitle')}
        message={rateChangeConfirm.pair
          ? t(isUsdEurPair(rateChangeConfirm.pair.fromCurrency?.code, rateChangeConfirm.pair.toCurrency?.code)
            ? 'settings.financial.rateChangeConfirmMessage'
            : 'settings.financial.rateChangeConfirmMessageGeneric', {
              from: rateChangeConfirm.pair.fromCurrency?.code,
              to: rateChangeConfirm.pair.toCurrency?.code,
              previous: String(Number(rateChangeConfirm.pair.originalRate)),
              next: String(Number(rateChangeConfirm.pair.rate)),
              percent: (rateChangeRatio(rateChangeConfirm.pair.originalRate, rateChangeConfirm.pair.rate) * 100).toFixed(1)
            })
          : ''}
        confirmText={t('settings.financial.rateChangeConfirmAction')}
        cancelText={t('common.cancel')}
        variant="default"
      />

      {/* Currency Toggle Confirmation Modal */}
      <ConfirmationModal
        isOpen={confirmModal.isOpen}
        onClose={handleCloseConfirmModal}
        onConfirm={handleToggleCurrencyConfirm}
        title={
          confirmModal.newStatus
            ? t('settings.financial.activateCurrency')
            : t('settings.financial.deactivateCurrency')
        }
        message={
          confirmModal.newStatus
            ? t('settings.financial.activateCurrencyMessage').replace('{code}', confirmModal.currency?.code || '')
            : t('settings.financial.deactivateCurrencyMessage').replace('{code}', confirmModal.currency?.code || '')
        }
        confirmText={
          confirmModal.newStatus
            ? t('settings.financial.activate')
            : t('settings.financial.deactivate')
        }
        cancelText={t('common.cancel')}
        variant={confirmModal.newStatus ? 'success' : 'danger'}
      />
    </>
  );
};

export default SettingsPageFinancial;
