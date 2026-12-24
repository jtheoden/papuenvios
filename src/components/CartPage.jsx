import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { ShoppingCart, X, Plus, Minus, Copy, Upload, CheckCircle, MessageCircle, ArrowLeft, ArrowRight, Tag, Package, AlertCircle, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';
import { useBusiness } from '@/contexts/BusinessContext';
import { useAuth } from '@/contexts/AuthContext';
import { useLegalAcceptance } from '@/contexts/LegalAcceptanceContext';
import { useCurrency } from '@/contexts/CurrencyContext';
import { toast } from '@/components/ui/use-toast';
import { getHeadingStyle, getPrimaryButtonStyle, getAlertStyle } from '@/lib/styleUtils';
import { processImage } from '@/lib/imageUtils';
import { getActiveShippingZones, calculateShippingCost } from '@/lib/shippingService';
import { getSelectableProvinces, getShippingState, isShippingBlocked, resolveShippingZone } from '@/lib/shippingZoneRules';
import { getMunicipalitiesByProvince } from '@/lib/cubanLocations';
import { convertCurrency, getLiveConversionRate, invalidateRateCaches } from '@/lib/currencyService';
import { generateWhatsAppURL, buildAdminNewPaymentWhatsAppUrl, openWhatsAppChat } from '@/lib/whatsappService';
import { getActiveWhatsappRecipient, getGuidedWhatsappPhone, getFreshNotificationSettings } from '@/lib/notificationSettingsService';
import { createOrder, uploadPaymentProof } from '@/lib/orderService';
import { isStockReservationRefusal } from '@/lib/stockErrors';
import { resolveCartItemType } from '@/lib/cartItemType';
import { getPaymentConfirmationBlocker } from '@/lib/orderPayerPhone';
import { isValidPayerPhone, normalizePayerPhone, PAYER_PHONE_MAX_LENGTH } from '@/lib/payerPhone';
import { pickAvailableZelleAccount, registerZelleTransaction, ZELLE_TRANSACTION_TYPES } from '@/lib/zelleService';
import { FILE_SIZE_LIMITS, ALLOWED_IMAGE_TYPES } from '@/lib/constants';
import { supabase } from '@/lib/supabase';
import { calculateOrderTotal } from '@/lib/priceCalculationService';
import { getCartItemUnitPrice, buildCartLines, buildCartLinesLive, withStoredComboPrice, refreshCartFromCatalog } from '@/lib/cartPricing';
import { useCartAvailability } from '@/hooks/useCartAvailability';
import { AVAILABILITY } from '@/lib/cartAvailability';
import { roundMoney } from '@/lib/moneyPure';
import { validateAndGetOffer, recordOfferUsage } from '@/lib/orderDiscountService';
import { buildDiscountBreakdown } from '@/lib/discountDisplayService';
import { logActivity } from '@/lib/activityLogger';
import RecipientSelector from '@/components/RecipientSelector';
import ZelleAccountSelector from '@/components/ZelleAccountSelector';
import ZelleAccountAlert from '@/components/ZelleAccountAlert';
import FileUploadWithPreview from '@/components/FileUploadWithPreview';
import CurrencySelector from '@/components/CurrencySelector';
import ConfirmationModal from '@/components/ui/ConfirmationModal';
import ZelleAccountDisplay from '@/components/shared/ZelleAccountDisplay';
import PaymentMethodsUnavailable from '@/components/PaymentMethodsUnavailable';
import { useUserDiscounts } from '@/hooks/useUserDiscounts';
import { usePaymentMethods } from '@/hooks/usePaymentMethods';
import { isPaymentMethodEnabled, isPaymentMethodDisabledError, PAYMENT_FLOWS } from '@/lib/paymentMethodsService';
import { useModal } from '@/contexts/ModalContext';
import RegulatoryNotice from '@/components/RegulatoryNotice';
import BeforePayingNotice from '@/components/BeforePayingNotice';
import LegalConsentLine from '@/components/LegalConsentLine';

const STOCK_REFUSAL_MESSAGE_KEYS = {
  invalid_item: 'cart.stock.invalidItem',
  too_many_open_reservations: 'cart.stock.tooManyOpen',
  empty_order: 'cart.stock.emptyOrder'
};

// The cart subtotal is priced in the base currency (USD); conversion is display-only.
const BASE_CURRENCY_CODE = 'USD';
const BASE_CURRENCY_SYMBOL = '$';

const CartPage = ({ onNavigate }) => {
  const { t, language } = useLanguage();
  const { cart, updateCartQuantity, removeFromCart, clearCart, replaceCart, combos, zelleAccounts, visualSettings, businessInfo, notificationSettings, refreshStock } = useBusiness();
  const { isAuthenticated, user } = useAuth();
  const { ensureAccepted } = useLegalAcceptance();
  const { selectedCurrency, setSelectedCurrency, currencies, currencyCode, currencySymbol, convertAmount, loading: currenciesLoading } = useCurrency();
  const { showModal } = useModal();
  const { methods: paymentMethods, refresh: refreshPaymentMethods, isMethodEnabled } = usePaymentMethods();
  // Fails open: stays false until the status is known (the DB trigger is the real guard)
  const zelleOrdersBlocked = !isMethodEnabled('zelle', PAYMENT_FLOWS.ORDERS);

  const recipientSelectorRef = useRef();
  // Ref to track if recipient details are being set from a selection (to avoid municipality reset race condition)
  const isRecipientSelectionRef = useRef(false);

  const [view, setView] = useState('cart'); // cart, recipient, payment
  const [recipientDetails, setRecipientDetails] = useState({
    fullName: '',
    phone: '',
    province: '',
    municipality: '',
    address: ''
  });
  const [selectedRecipientData, setSelectedRecipientData] = useState(null);
  const [selectedZelle, setSelectedZelle] = useState(null);
  const [paymentProof, setPaymentProof] = useState(null);
  const [paymentProofPreview, setPaymentProofPreview] = useState(null);
  const [paymentReference, setPaymentReference] = useState('');
  const [payerPhone, setPayerPhone] = useState('');
  const [uploadingProof, setUploadingProof] = useState(false);
  const [processingPayment, setProcessingPayment] = useState(false);
  const [allShippingZones, setAllShippingZones] = useState([]);
  // Provinces/municipalities the customer may pick (province selectable if any municipality is available)
  const shippingZones = useMemo(() => getSelectableProvinces(allShippingZones), [allShippingZones]);
  const [municipalities, setMunicipalities] = useState([]);
  const [shippingCost, setShippingCost] = useState(0);
  // True when the chosen destination has no available zone or the cost lookup failed.
  // Never fall back to a shipping cost of 0: the checkout is blocked instead.
  const [shippingUnavailable, setShippingUnavailable] = useState(false);
  // Monotonic id of the latest shipping cost request; stale responses are ignored
  const shippingRequestIdRef = useRef(0);
  const [convertedSubtotal, setConvertedSubtotal] = useState(null);
  const [convertedDiscountedSubtotal, setConvertedDiscountedSubtotal] = useState(null);
  const [convertedShipping, setConvertedShipping] = useState(null);
  const [convertedTotal, setConvertedTotal] = useState(null);
  // Outcome of the last conversion attempt, keyed by the currency it was made for. Amounts are
  // only shown/charged in a non-base currency once a valid conversion succeeded for it.
  const [conversion, setConversion] = useState({ code: BASE_CURRENCY_CODE, failed: false });

  // Confirmation modal state
  const [showConfirmationModal, setShowConfirmationModal] = useState(false);
  const [confirmedOrderInfo, setConfirmedOrderInfo] = useState(null);

  const { categoryInfo, categoryDiscountPercent } = useUserDiscounts();
  const userCategory = categoryInfo.category || 'regular';
  const userCategoryDiscount = categoryDiscountPercent;

  // Coupon/offer code state
  const [couponCode, setCouponCode] = useState('');
  const [appliedOffer, setAppliedOffer] = useState(null);
  const [couponError, setCouponError] = useState('');
  const [validatingCoupon, setValidatingCoupon] = useState(false);

  // Base (USD) currency id: the cart subtotal is treated as USD downstream (convertAmounts)
  const baseCurrencyId = useMemo(
    () => currencies?.find(currency => currency.is_base)?.id ?? null,
    [currencies]
  );

  // Unit price of a cart item (product or combo). Logic lives in src/lib/cartPricing.js
  const getItemPrice = useCallback(
    (item) => getCartItemUnitPrice(withStoredComboPrice(item, combos), { baseCurrencyId, convertAmount }),
    [combos, baseCurrencyId, convertAmount]
  );

  // Cent-exact lines and subtotal (sum of the already-rounded line totals). The same
  // lines feed the cart UI, the confirmation modal and the order payload.
  const cartLines = useMemo(() => buildCartLines(cart, getItemPrice), [cart, getItemPrice]);
  const subtotal = cartLines.subtotal;

  // Lines are base-currency amounts: until the currencies load (or if they never do) nothing can be
  // priced, which is not the same as an invalid line. Checkout stays blocked in both cases.
  const currencyUnavailable = !currenciesLoading && !baseCurrencyId;
  const pricingPending = Boolean(currenciesLoading) || !baseCurrencyId;
  const showInvalidItems = cartLines.hasInvalidLines && !pricingPending;

  // Cart vs LIVE catalog: items that stopped being sold, stock that dropped, prices that moved.
  // Fails open (no verdict) when the catalog cannot be read: the server still refuses what cannot be sold.
  const availability = useCartAvailability(cart);
  const availabilityResult = availability.result;
  const availabilityBlocking = Boolean(availabilityResult?.blocking);
  const [priceNotice, setPriceNotice] = useState(null);
  const syncedSnapshotRef = useRef(null);

  // Swap the cart lines whose catalog price moved; returns the names of the changed lines.
  const applyCatalogPrices = useCallback((snapshot) => {
    if (!snapshot) return [];
    const { cart: nextCart, changedIds } = refreshCartFromCatalog(
      cart,
      { products: snapshot.products, combos: snapshot.combos },
      getItemPrice
    );
    if (changedIds.length === 0) return [];
    replaceCart(nextCart);
    return cart
      .filter((item) => changedIds.includes(item.id))
      .map((item) => (language === 'es' ? (item.name_es || item.name) : (item.name_en || item.name_es || item.name)));
  }, [cart, getItemPrice, replaceCart, language]);

  useEffect(() => {
    const snapshot = availability.snapshot;
    // Wait for the currencies: without them nothing can be priced, so a price move cannot be judged yet.
    if (!snapshot || pricingPending || syncedSnapshotRef.current === snapshot) return;
    syncedSnapshotRef.current = snapshot;
    const names = applyCatalogPrices(snapshot);
    if (names.length > 0) setPriceNotice(names);
  }, [availability.snapshot, pricingPending, applyCatalogPrices]);

  const removeUnavailableItems = () => {
    (availabilityResult?.unavailableIds || []).forEach((id) => removeFromCart(id));
  };

  // Calculate discount amount and final total (category + offers)
  const orderTotals = useMemo(() => calculateOrderTotal({
    subtotal,
    categoryDiscount: userCategoryDiscount,
    offer: appliedOffer,
    shippingCost
  }), [appliedOffer, shippingCost, subtotal, userCategoryDiscount]);

  const categoryDiscountAmount = orderTotals?.categoryDiscountAmount || 0;
  const offerDiscountAmount = orderTotals?.offerDiscountAmount || 0;
  const totalDiscountAmount = orderTotals?.totalDiscount || 0;
  const discountedSubtotal = orderTotals?.afterAllDiscounts ?? roundMoney(subtotal - totalDiscountAmount);
  const totalAmount = orderTotals?.total ?? roundMoney(discountedSubtotal + shippingCost);
  const totalDisplay = totalAmount.toFixed(2);
  const effectiveDiscountPercent = subtotal > 0 ? ((totalDiscountAmount / subtotal) * 100).toFixed(2) : '0.00';
  const discountBreakdown = buildDiscountBreakdown({ amount: subtotal, categoryPercent: userCategoryDiscount, offer: appliedOffer });

  // Load shipping zones once
  useEffect(() => {
    loadShippingZones();
  }, []);

  // Restaurar flujo de checkout pendiente después del login
  useEffect(() => {
    if (isAuthenticated && cart.length > 0) {
      const savedState = localStorage.getItem('pendingCheckout');
      if (savedState) {
        try {
          const { timestamp } = JSON.parse(savedState);
          // Solo restaurar si el pendingCheckout tiene menos de 1 hora
          const ONE_HOUR = 60 * 60 * 1000;
          if (Date.now() - timestamp < ONE_HOUR) {
            localStorage.removeItem('pendingCheckout');
            // Mostrar notificación y avanzar al paso de destinatario
            toast({
              title: t('cart.restored.title'),
              description: t('cart.restored.description'),
            });
            // Avanzar al siguiente paso del checkout
            setView('recipient');
          } else {
            // Expiró, limpiar
            localStorage.removeItem('pendingCheckout');
          }
        } catch (e) {
          console.warn('[CartPage] Error restoring checkout state:', e);
          localStorage.removeItem('pendingCheckout');
        }
      }
    }
  }, [isAuthenticated, cart.length, t]);

  // Load municipalities when province changes
  useEffect(() => {
    if (recipientDetails.province) {
      const muns = getMunicipalitiesByProvince(recipientDetails.province);
      setMunicipalities(muns);
      // Only reset municipality if NOT coming from a recipient selection
      // This prevents the race condition where selecting a recipient sets both
      // province and municipality, but the province change triggers a reset
      if (!isRecipientSelectionRef.current) {
        setRecipientDetails(prev => ({ ...prev, municipality: '' }));
      }
      // Reset the flag after use
      isRecipientSelectionRef.current = false;
    } else {
      setMunicipalities([]);
    }
  }, [recipientDetails.province]);

  // Calculate shipping when province/municipality changes or cart changes
  useEffect(() => {
    if (recipientDetails.province) {
      updateShippingCost(recipientDetails.province, recipientDetails.municipality);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipientDetails.province, recipientDetails.municipality, subtotal, allShippingZones]);

  // Convert amounts when currency or totals change
  useEffect(() => {
    convertAmounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currencyCode, subtotal, discountedSubtotal, shippingCost, totalAmount]);

  const loadShippingZones = async () => {
    try {
      const zones = await getActiveShippingZones();
      setAllShippingZones(zones || []);
    } catch (error) {
      console.error('Error loading shipping zones:', error);
    }
  };

  const convertAmounts = async () => {
    const targetCode = currencyCode;

    const showBaseAmounts = (failed) => {
      setConvertedSubtotal(subtotal);
      setConvertedDiscountedSubtotal(discountedSubtotal);
      setConvertedShipping(shippingCost);
      setConvertedTotal(totalAmount);
      setConversion({ code: targetCode, failed });
    };

    // If selected currency is USD (base currency), no conversion needed
    if (targetCode === BASE_CURRENCY_CODE) {
      showBaseAmounts(false);
      return;
    }

    try {
      const [convertedSub, convertedDiscounted, convertedShip, convertedGrandTotal] = await Promise.all([
        convertCurrency(subtotal, BASE_CURRENCY_CODE, targetCode),
        convertCurrency(discountedSubtotal, BASE_CURRENCY_CODE, targetCode),
        convertCurrency(shippingCost, BASE_CURRENCY_CODE, targetCode),
        convertCurrency(totalAmount, BASE_CURRENCY_CODE, targetCode)
      ]);

      // Fail closed: an unconverted USD amount must never be shown under another currency code.
      const results = [convertedSub, convertedDiscounted, convertedShip, convertedGrandTotal];
      if (!results.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        showBaseAmounts(true);
        return;
      }

      setConvertedSubtotal(convertedSub);
      setConvertedDiscountedSubtotal(convertedDiscounted);
      setConvertedShipping(convertedShip);
      setConvertedTotal(convertedGrandTotal);
      setConversion({ code: targetCode, failed: false });
    } catch (error) {
      console.error('Error converting currency:', error);
      showBaseAmounts(true);
    }
  };

  const updateShippingCost = async (provinceName, municipalityName = null) => {
    // Every call (including synchronous outcomes) supersedes any in-flight request,
    // so a late response for an older destination can never overwrite newer state.
    shippingRequestIdRef.current += 1;
    const requestId = shippingRequestIdRef.current;

    if (!provinceName) {
      setShippingCost(0);
      setShippingUnavailable(false);
      return;
    }

    // Decide availability from the zone rules first: a zone with cost 0 that is not
    // flagged free means "not available", not "free shipping".
    const state = getShippingState(allShippingZones, provinceName, municipalityName);
    if (isShippingBlocked(state)) {
      setShippingCost(0);
      setShippingUnavailable(true);
      return;
    }

    try {
      // Pass municipality for priority-based cost lookup
      const result = await calculateShippingCost(provinceName, subtotal, municipalityName);
      if (requestId !== shippingRequestIdRef.current) return;
      if (typeof result?.cost !== 'number') {
        throw new Error('Shipping cost lookup returned no numeric cost');
      }
      setShippingCost(result.cost);
      setShippingUnavailable(false);
    } catch (error) {
      if (requestId !== shippingRequestIdRef.current) return;
      console.error('[CartPage] Error calculating shipping:', error);
      setShippingCost(0);
      setShippingUnavailable(true);
    }
  };

  const purchaseId = `PO-${Date.now()}`;

  const activeZelleAccount = zelleAccounts.find(acc => acc.forProducts && acc.active);

  // True while the selected non-base currency has no verified conversion (pending or failed):
  // every amount is then shown in the base currency (USD) with the USD label.
  const showingBaseAmounts = currencyCode !== BASE_CURRENCY_CODE
    && !(conversion.code === currencyCode && !conversion.failed);
  const rateUnavailable = currencyCode !== BASE_CURRENCY_CODE
    && conversion.code === currencyCode && conversion.failed;
  const displayCurrencyCode = showingBaseAmounts ? BASE_CURRENCY_CODE : currencyCode;
  const displayCurrencySymbol = showingBaseAmounts ? BASE_CURRENCY_SYMBOL : currencySymbol;

  const exchangeRateForDisplay = useMemo(() => {
    if (showingBaseAmounts) return 1;
    if (subtotal > 0 && convertedSubtotal !== null) {
      return convertedSubtotal / subtotal;
    }
    return 1;
  }, [convertedSubtotal, subtotal, showingBaseAmounts]);

  const displayValues = {
    subtotal: !showingBaseAmounts && convertedSubtotal !== null ? convertedSubtotal : subtotal,
    discountedSubtotal: !showingBaseAmounts && convertedDiscountedSubtotal !== null ? convertedDiscountedSubtotal : discountedSubtotal,
    shipping: !showingBaseAmounts && convertedShipping !== null ? convertedShipping : shippingCost,
    total: !showingBaseAmounts && convertedTotal !== null ? convertedTotal : totalAmount,
    categoryDiscount: categoryDiscountAmount * exchangeRateForDisplay,
    offerDiscount: offerDiscountAmount * exchangeRateForDisplay
  };

  const handleClearCart = async () => {
    const confirmed = await showModal({
      type: 'danger',
      title: t('cart.clearAll.title'),
      message: t('cart.clearAll.message'),
      confirmText: t('cart.clearAll.confirm'),
      cancelText: t('common.cancel')
    });

    if (confirmed) {
      clearCart();
    }
  };

  // Fail closed: a line with a non-numeric price or quantity must never reach an order
  const notifyInvalidCart = () => {
    if (currencyUnavailable) {
      toast({
        title: t('common.error'),
        description: t('cart.currencyUnavailable'),
        variant: 'destructive'
      });
      return true;
    }
    if (pricingPending) return true;
    if (!cartLines.hasInvalidLines) return false;
    toast({
      title: t('common.error'),
      description: t('cart.invalidItems'),
      variant: 'destructive'
    });
    return true;
  };

  const handleCheckout = async () => {
    if (notifyInvalidCart()) return;
    if (showingBaseAmounts) return;

    if (!isAuthenticated) {
      // Guardar estado para restaurar después del login
      localStorage.setItem('pendingCheckout', JSON.stringify({
        timestamp: Date.now(),
        cartItemCount: cart.length
      }));

      const confirmed = await showModal({
        type: 'warning',
        title: t('auth.loginRequired'),
        message: t('auth.loginRequiredMessage'),
        confirmText: t('auth.goToLogin'),
        cancelText: t('common.cancel')
      });
      if (confirmed) {
        onNavigate('login');
      } else {
        // Si cancela, eliminar el pendingCheckout
        localStorage.removeItem('pendingCheckout');
      }
      return;
    }

    // Show payment proof notification before proceeding
    await showModal({
      type: 'info',
      title: t('auth.paymentProofRequired'),
      message: t('auth.paymentProofMessage'),
      confirmText: t('common.continue'),
      cancelText: null
    });

    await logActivity({
      action: 'checkout_initiated',
      entityType: 'cart',
      entityId: user?.id || null,
      performedBy: user?.email || 'anonymous',
      description: language === 'es'
        ? 'Usuario inició el flujo de pago desde el carrito'
        : 'User started checkout from cart',
      metadata: {
        subtotal,
        discountedSubtotal,
        shippingCost,
        total: totalAmount,
        currency: BASE_CURRENCY_CODE,
        userCategory,
        userCategoryDiscount,
        categoryDiscountAmount,
        appliedOffer: appliedOffer ? {
          id: appliedOffer.id,
          code: appliedOffer.code,
          type: appliedOffer.discount_type,
          value: appliedOffer.discount_value
        } : null,
        offerDiscountAmount,
        effectiveDiscountPercent
      }
    });

    setView('recipient');
  };

  const handleRecipientSubmit = () => {
    if (!selectedRecipientData) {
      toast({
        title: t('common.error'),
        description: t('cart.validation.selectRecipient'),
        variant: 'destructive'
      });
      return;
    }

    if (shippingUnavailable) {
      toast({
        title: t('common.error'),
        description: t('cart.shippingUnavailable'),
        variant: 'destructive'
      });
      return;
    }

    if (!selectedZelle) {
      toast({
        title: t('common.error'),
        description: t('cart.validation.selectZelleAccount'),
        variant: 'destructive'
      });
      return;
    }

    setView('payment');
  };

  // Translate coupon error codes to user-friendly messages
  const getCouponErrorMessage = (validation) => {
    const { errorCode, requiredAmount, currentAmount, usage } = validation;

    switch (errorCode) {
      case 'NOT_FOUND':
        return language === 'es'
          ? 'Código de cupón no encontrado o inactivo'
          : 'Coupon code not found or inactive';
      case 'EXPIRED':
        return language === 'es'
          ? 'Este cupón ha expirado'
          : 'This coupon has expired';
      case 'NOT_STARTED':
        return language === 'es'
          ? 'Este cupón aún no está vigente'
          : 'This coupon is not active yet';
      case 'MIN_AMOUNT':
        // Kept as data and formatted at render: the amounts are USD and the text follows the language.
        return { code: 'MIN_AMOUNT', requiredAmount, currentAmount };
      case 'GLOBAL_LIMIT':
        return language === 'es'
          ? 'Este cupón ya alcanzó su límite de usos'
          : 'This coupon has reached its usage limit';
      case 'USER_LIMIT':
        return language === 'es'
          ? `Ya usaste este cupón ${usage?.userCount || 0} veces (máximo: ${usage?.userLimit || 1})`
          : `You have already used this coupon ${usage?.userCount || 0} times (limit: ${usage?.userLimit || 1})`;
      case 'VALIDATION_ERROR':
        return language === 'es'
          ? 'Error al validar el cupón. Por favor intenta de nuevo.'
          : 'Error validating coupon. Please try again.';
      default:
        return validation.reason || t('cart.coupon.invalid');
    }
  };

  const formatBaseAmount = (amount) => `${BASE_CURRENCY_SYMBOL}${Number(amount).toFixed(2)} ${BASE_CURRENCY_CODE}`;

  const couponErrorText = couponError && typeof couponError === 'object'
    ? (language === 'es'
      ? `Compra mínima requerida: ${formatBaseAmount(couponError.requiredAmount)}. Tu subtotal actual: ${formatBaseAmount(couponError.currentAmount)}`
      : `Minimum purchase required: ${formatBaseAmount(couponError.requiredAmount)}. Your current subtotal: ${formatBaseAmount(couponError.currentAmount)}`)
    : couponError;

  // Apply coupon code
  const handleApplyCoupon = async () => {
    if (!couponCode.trim()) {
      setCouponError(t('cart.coupon.enterCode'));
      return;
    }

    setValidatingCoupon(true);
    setCouponError('');

    try {
      const validation = await validateAndGetOffer(couponCode, subtotal, user?.id);

      if (!validation.valid) {
        await logActivity({
          action: 'coupon_validation_blocked',
          entityType: 'offer',
          entityId: validation.code || couponCode,
          performedBy: user?.email || 'anonymous',
          description: `Coupon ${couponCode} rejected`,
          metadata: {
            reason: validation.reason,
            errorCode: validation.errorCode,
            subtotal,
            usage: validation.usage || null
          }
        });
        setCouponError(getCouponErrorMessage(validation));
        setAppliedOffer(null);
        setValidatingCoupon(false);
        return;
      }

      setAppliedOffer(validation.offer);
      await logActivity({
        action: 'coupon_applied',
        entityType: 'offer',
        entityId: validation.offer.id,
        performedBy: user?.email || 'anonymous',
        description: `Coupon ${validation.offer.code} applied`,
        metadata: {
          subtotal,
          discount: validation.offer.discount_value,
          type: validation.offer.discount_type,
          usage: validation.usage || null,
          limits: {
            global: validation.offer.max_usage_global || null,
            perUser: validation.offer.max_usage_per_user || null
          }
        }
      });
      toast({
        title: t('cart.coupon.applied'),
        description: t('cart.coupon.appliedDescription')
      });
    } catch (error) {
      console.error('Error validating coupon:', error);
      logActivity({
        action: 'coupon_validation_failed',
        entityType: 'offer',
        entityId: couponCode,
        performedBy: user?.email || 'anonymous',
        description: 'Coupon validation failed',
        metadata: { error: error.message }
      });
      setCouponError(error.message || t('cart.coupon.validationError'));
      setAppliedOffer(null);
    }

    setValidatingCoupon(false);
  };

  // Remove coupon
  const handleRemoveCoupon = () => {
    setCouponCode('');
    setAppliedOffer(null);
    setCouponError('');
    logActivity({
      action: 'coupon_removed',
      entityType: 'offer',
      entityId: couponCode || appliedOffer?.id,
      performedBy: user?.email || 'anonymous',
      description: 'Coupon removed from cart'
    });
  };

  // Use cached settings for UI display only (contact support button)
  // For actual notifications, we fetch fresh settings from DB in handleConfirmPayment
  const whatsappTarget = getActiveWhatsappRecipient(notificationSettings);

  const handleContactSupport = () => {
    if (!whatsappTarget) {
      toast({
        title: t('common.error'),
        description: t('cart.payment.whatsappNotConfigured'),
        variant: 'destructive'
      });
      return;
    }

    const message = language === 'es'
      ? `Hola! Tengo una pregunta sobre mi pedido.\n\nNúmero de pedido: ${purchaseId}`
      : `Hello! I have a question about my order.\n\nOrder number: ${purchaseId}`;

    openWhatsAppChat(whatsappTarget, message);
  };

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text);
    toast({ title: `${text} ${t('cart.payment.copy')}!` });
  };

  const handlePaymentProofUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file type
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      toast({
        title: language === 'es' ? 'Tipo de archivo inválido' : 'Invalid file type',
        description: language === 'es'
          ? 'Solo se permiten imágenes JPG, PNG o WebP'
          : 'Only JPG, PNG or WebP images are allowed',
        variant: 'destructive'
      });
      return;
    }

    // Validate file size
    if (file.size > FILE_SIZE_LIMITS.PAYMENT_PROOF) {
      toast({
        title: language === 'es' ? 'Archivo muy grande' : 'File too large',
        description: language === 'es'
          ? 'El tamaño máximo es 5MB'
          : 'Maximum size is 5MB',
        variant: 'destructive'
      });
      return;
    }

    setUploadingProof(true);

    try {
      // Process image
      const result = await processImage(file, 'payment_proof');

      if (!result.success) {
        throw new Error(result.error || 'Error processing image');
      }

      // Set preview and file
      setPaymentProofPreview(result.base64);
      setPaymentProof(result.blob);

      toast({
        title: language === 'es' ? '✅ Comprobante cargado' : '✅ Proof uploaded',
        description: language === 'es'
          ? 'La imagen se ha cargado correctamente'
          : 'Image uploaded successfully'
      });
    } catch (error) {
      console.error('Error uploading payment proof:', error);
      toast({
        title: language === 'es' ? 'Error al cargar' : 'Upload error',
        description: error.message,
        variant: 'destructive'
      });
    } finally {
      setUploadingProof(false);
    }
  };

  const paymentBlocker = getPaymentConfirmationBlocker({ paymentProof, paymentReference, payerPhone });

  // Shows the toast for the first missing payment field. Returns true when blocked.
  const notifyPaymentBlocker = () => {
    if (paymentBlocker === 'proof') {
      toast({
        title: t('cart.payment.proofRequired'),
        description: t('cart.payment.proofRequiredDesc'),
        variant: 'destructive'
      });
    } else if (paymentBlocker === 'payer') {
      toast({
        title: t('cart.payment.payerRequired'),
        description: t('cart.payment.payerRequiredDesc'),
        variant: 'destructive'
      });
    } else if (paymentBlocker === 'payerPhone') {
      toast({
        title: t('cart.payment.payerPhoneRequired'),
        description: t('cart.payment.payerPhoneRequiredDesc'),
        variant: 'destructive'
      });
    }
    return paymentBlocker !== null;
  };

  // Pre-payment confirmation modal
  const handlePrePaymentConfirmation = async () => {
    if (notifyInvalidCart()) return;
    if (showingBaseAmounts) return;
    if (notifyPaymentBlocker()) return;

    const summaryText = `${t('cart.payment.recipientLabel')}: ${recipientDetails.fullName}\nTotal: ${BASE_CURRENCY_SYMBOL}${totalAmount.toFixed(2)} ${BASE_CURRENCY_CODE}\n${t('cart.payment.productsLabel')}: ${t('cart.payment.itemCount', { count: cart.length })}`;

    const confirmed = await showModal({
      type: 'confirm',
      title: t('cart.payment.confirmOrder'),
      message: t('cart.payment.confirmOrderMessage', { summary: summaryText }),
      confirmText: t('cart.payment.confirmOrderYes'),
      cancelText: t('common.cancel')
    });

    if (confirmed) {
      handleConfirmPayment();
    }
  };

  const handleConfirmPayment = async () => {
    if (notifyInvalidCart()) return;

    // Validate proof, payer and payer phone BEFORE createOrder and any proof upload
    if (notifyPaymentBlocker()) return;

    if (shippingUnavailable) {
      toast({
        title: t('common.error'),
        description: t('cart.shippingUnavailable'),
        variant: 'destructive'
      });
      return;
    }

    if (!user) {
      toast({
        title: t('auth.loginRequired'),
        description: t('auth.loginToCheckout'),
        variant: 'destructive'
      });
      return;
    }

    // Lock the button BEFORE any await so a double tap cannot start a second run
    setProcessingPayment(true);

    try {
      // Terms + Privacy acceptance and 18+ confirmation must exist before any order is created.
      // The button stays locked while the gate is open; declining aborts without side effects.
      if (!(await ensureAccepted('checkout'))) return;

      // Re-read the switch right before creating the order: it may have been flipped
      // while the customer was filling the form. A failed read keeps the last known state.
      const latestPaymentMethods = (await refreshPaymentMethods()) ?? paymentMethods;
      if (!isPaymentMethodEnabled(latestPaymentMethods, 'zelle', PAYMENT_FLOWS.ORDERS)) {
        toast({
          title: t('common.error'),
          description: t('paymentMethods.checkout.rejected'),
          variant: 'destructive'
        });
        return;
      }

      // Last look at the live catalog before anything is created: an item deactivated, out of stock or repriced
      // since the cart was built stops the order here. A failed read (null) goes on: the server still refuses it.
      const freshCatalog = await availability.recheck();
      if (freshCatalog?.result.blocking) {
        toast({
          title: t('common.error'),
          description: t('cart.availability.recheckBlocked'),
          variant: 'destructive'
        });
        return;
      }
      const repricedNames = applyCatalogPrices(freshCatalog?.snapshot);
      if (repricedNames.length > 0) {
        setPriceNotice(repricedNames);
        toast({
          title: t('common.error'),
          description: t('cart.availability.pricesChangedAbort'),
          variant: 'destructive'
        });
        return;
      }

      // The cart shows prices converted with the (briefly cached) display rates; the order stores them, so they are
      // re-priced with rates read live. Both paths resolve a pair the same way (direct rate first, else the inverse),
      // so they only differ when a rate really moved. Then nothing is created: invalidateRateCaches reloads the display
      // rates (the confirm button stays disabled while any line is unpriced), the cart shows the live amounts and the
      // next confirmation converges.
      const liveLines = await buildCartLinesLive(
        cart,
        (item, convert) => getCartItemUnitPrice(withStoredComboPrice(item, combos), { baseCurrencyId, convertAmount: convert }),
        (from, to) => getLiveConversionRate(from, to)
      );
      if (liveLines.rateReadFailed) {
        toast({
          title: t('common.error'),
          description: t('cart.rateCheckFailed'),
          variant: 'destructive'
        });
        return;
      }
      const pricesMoved = liveLines.hasInvalidLines
        || liveLines.subtotal !== cartLines.subtotal
        || liveLines.lines.some((line, index) => line.unitPrice !== cartLines.lines[index]?.unitPrice);
      if (pricesMoved) {
        invalidateRateCaches();
        toast({
          title: t('common.error'),
          description: t('cart.pricesUpdated'),
          variant: 'destructive'
        });
        return;
      }

      // The order is always saved in the base currency: cart amounts are USD (selectedCurrency
      // only drives the display conversion).
      const currency = currencies.find(c => c.id === baseCurrencyId);
      if (!currency) {
        throw new Error('Currency not found');
      }

      // Get shipping zone ID
      const shippingZone = resolveShippingZone(allShippingZones, recipientDetails.province, recipientDetails.municipality);

      // Get Zelle account: prioritize user selection, fallback to automatic assignment
      let selectedZelleAccountId = selectedZelle?.id || null;

      if (!selectedZelleAccountId) {
        // User didn't select a Zelle account, assign one automatically
        // (read-only pick; limits are advisory and usage is computed server-side)
        try {
          const reservedAccount = await pickAvailableZelleAccount(ZELLE_TRANSACTION_TYPES.PRODUCT, totalAmount);
          selectedZelleAccountId = reservedAccount.id;
        } catch (zelleError) {
          console.error('[CartPage] No Zelle account available:', zelleError);
        }
      }

      // Debug logs

      // Prepare order items
      // Amounts are cent-rounded at source (cartLines) so they match the cart UI and what
      // Postgres numeric(10,2) stores: sum(totalPrice) === subtotal.
      const orderItems = cart.map((item, index) => ({
        itemType: resolveCartItemType(item),
        itemId: item.id,
        nameEs: item.name_es || item.name,
        nameEn: item.name_en || item.name,
        quantity: cartLines.lines[index].quantity,
        unitPrice: cartLines.lines[index].unitPrice,
        totalPrice: cartLines.lines[index].totalPrice,
        inventoryId: item.inventory_id || null
      }));

      // Prepare order data with discount applied
      const orderData = {
        userId: user.id,
        orderType: 'product',
        subtotal: roundMoney(subtotal),
        discountAmount: roundMoney(totalDiscountAmount),
        shippingCost: roundMoney(shippingCost),
        totalAmount: roundMoney(totalAmount),
        currencyId: currency.id,
        recipientInfo: JSON.stringify(recipientDetails),
        paymentMethod: 'zelle',
        shippingZoneId: shippingZone?.id || null,
        zelleAccountId: selectedZelleAccountId,
        payerPhone: normalizePayerPhone(payerPhone),
        // Offer/coupon code - added from Phase 3.13
        offerId: appliedOffer?.id || null
      };

      // Create order (returns order object directly, throws on error)
      const createdOrder = await createOrder(orderData, orderItems);

      // Stock was just reserved: refresh the displayed stock (display only, server stays authoritative)
      refreshStock?.();

      // ============================================================
      // ORDER CREATED SUCCESSFULLY - From here, NOTHING should block
      // All operations below are wrapped to ensure modal always shows
      // ============================================================

      // Store order info immediately (before any async operations)
      const orderInfo = {
        orderNumber: createdOrder.order_number,
        total: totalAmount,
        currency: currency.code || BASE_CURRENCY_CODE,
        recipientName: recipientDetails.fullName,
        itemCount: cart.length,
        whatsappLoading: true
      };

      // Run all post-creation tasks in parallel, non-blocking
      const postCreationTasks = async () => {
        // Record offer usage
        if (appliedOffer?.id) {
          try {
            await recordOfferUsage(appliedOffer.id, user.id, createdOrder.id);
          } catch (e) {
            console.warn('Offer usage recording failed:', e);
          }
        }

        // Upload payment proof with payer reference
        let uploadedProofUrl = null;
        try {
          uploadedProofUrl = await uploadPaymentProof(
            paymentProof,
            createdOrder.id,
            user.id,
            paymentReference.trim(),
            { payerPhone: normalizePayerPhone(payerPhone) }
          );
          logActivity({
            action: 'payment_proof_uploaded',
            entityType: 'order',
            entityId: createdOrder.id,
            performedBy: user?.email || 'anonymous',
            description: `Payment proof uploaded for order ${createdOrder.order_number}`,
            metadata: { orderId: createdOrder.id, orderNumber: createdOrder.order_number, uploadUrl: uploadedProofUrl }
          }).catch(() => {});
        } catch (e) {
          console.warn('Payment proof upload failed:', e);
          logActivity({
            action: 'payment_proof_upload_failed',
            entityType: 'order',
            entityId: createdOrder.id,
            performedBy: user?.email || 'anonymous',
            description: `Payment proof upload failed for order ${createdOrder.order_number}`,
            metadata: { error: e?.message || e }
          }).catch(() => {});
        }

        // Get fresh notification settings
        // The guided step needs a phone (wa.me): group targets fall back to the admin phone.
        let notificationWhatsapp = getGuidedWhatsappPhone(notificationSettings);
        try {
          const freshSettings = await getFreshNotificationSettings();
          notificationWhatsapp = getGuidedWhatsappPhone(freshSettings) || notificationWhatsapp;
        } catch (e) {
          console.warn('Fresh settings fetch failed, using cached:', e);
        }

        const orderForNotification = {
          ...createdOrder,
          order_items: orderItems.map(item => ({
            item_name_es: language === 'es' ? item.name : item.nameEn || item.name,
            item_name_en: item.nameEn || item.name,
            quantity: item.quantity
          })),
          user_name: user.full_name || user.user_metadata?.full_name || user.email?.split('@')[0],
          user_email: user.email,
          payment_reference: paymentReference.trim(),
          payer_phone: normalizePayerPhone(payerPhone)
        };

        // Guided WhatsApp step: expose the prepared URL in the confirmation modal.
        // Always ends the loading state, even when no recipient is configured.
        let whatsappUrl = '';
        try {
          whatsappUrl = notificationWhatsapp
            ? buildAdminNewPaymentWhatsAppUrl(orderForNotification, notificationWhatsapp, language)
            : '';
        } catch (e) {
          console.warn('WhatsApp URL build failed:', e);
        }
        setConfirmedOrderInfo(prev => prev
          ? { ...prev, whatsappUrl, whatsappNumber: notificationWhatsapp, whatsappLoading: false }
          : prev);

        // Admin notification is the guided WhatsApp link in the confirmation modal (no auto-open).

        // Log activity
        logActivity({
          action: 'order_submitted',
          entityType: 'order',
          entityId: createdOrder.id,
          performedBy: user?.email || 'anonymous',
          description: `Order ${createdOrder.order_number} submitted from cart`,
          metadata: {
            total: totalAmount, subtotal, discount: totalDiscountAmount,
            shippingCost, paymentStatus: createdOrder.payment_status, offerId: appliedOffer?.id || null
          }
        }).catch(() => {});
      };

      // Run post-creation tasks WITHOUT awaiting - don't block modal
      postCreationTasks().catch(e => console.warn('Post-creation tasks error:', e));

      // Clear cart immediately after successful order creation
      clearCart();

      // ALWAYS show confirmation modal after order is created
      setConfirmedOrderInfo(orderInfo);
      setShowConfirmationModal(true);

    } catch (error) {
      console.error('Error confirming payment:', error);
      if (isPaymentMethodDisabledError(error)) {
        // Server-side guard rejected it: friendly message and refresh the inline state
        refreshPaymentMethods();
        toast({
          title: t('common.error'),
          description: t('paymentMethods.checkout.rejected'),
          variant: 'destructive'
        });
        return;
      }
      if (isStockReservationRefusal(error)) {
        // Our displayed stock was out of date: re-read it so the customer sees the real numbers
        refreshStock?.();
        // The server already cancelled the just-created order; the cart is kept so the customer can adjust it
        const stockItem = cart.find(item => item.id === error.context?.productId);
        const stockItemName = language === 'es'
          ? (stockItem?.name_es || stockItem?.name)
          : (stockItem?.name_en || stockItem?.name_es || stockItem?.name);
        const description = stockItem && error.context?.reason === 'insufficient_stock'
          ? t('cart.stock.insufficientItem')
              .replace('{name}', stockItemName)
              .replace('{available}', String(error.context?.available ?? 0))
          : t(STOCK_REFUSAL_MESSAGE_KEYS[error.context?.reason] || 'cart.stock.insufficient');
        toast({
          title: t('common.error'),
          description,
          variant: 'destructive'
        });
        return;
      }
      toast({
        title: language === 'es' ? 'Error al procesar' : 'Processing error',
        description: error.message || (language === 'es'
          ? 'No se pudo procesar tu pedido. Por favor intenta de nuevo.'
          : 'Could not process your order. Please try again.'),
        variant: 'destructive'
      });
    } finally {
      setProcessingPayment(false);
    }
  };

  if (view === 'recipient') {
    return (
      <div className="container mx-auto max-w-4xl py-8 px-4">
        <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">

          {/* Page Header */}
          <div className="glass-effect p-6 rounded-xl">
            <h1 className="text-3xl font-bold mb-2" style={getHeadingStyle(visualSettings)}>
              {language === 'es' ? 'Selecciona Destinatario y Método de Pago' : 'Select Recipient & Payment Method'}
            </h1>
            <p className="text-gray-600">
              {language === 'es'
                ? 'Elige un destinatario existente o crea uno nuevo, y selecciona tu cuenta Zelle para el pago.'
                : 'Choose an existing recipient or create a new one, and select your Zelle account for payment.'}
            </p>
          </div>

          {zelleOrdersBlocked && (
            <PaymentMethodsUnavailable flow={PAYMENT_FLOWS.ORDERS} variant="midCheckout" />
          )}

          {/* Zelle Account Selector - First */}
          <div className="glass-effect p-6 rounded-xl border-2 border-blue-200 bg-blue-50">
            <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
              <Copy className="h-5 w-5 text-blue-600" />
              {language === 'es' ? 'Selecciona Cuenta Zelle' : 'Select Zelle Account'}
            </h2>
            <ZelleAccountSelector
              usageType="products"
              amount={totalAmount}
              onSelect={(account) => {
                setSelectedZelle(account);
              }}
            />
          </div>

          {/* Recipient Selector - Second */}
          <div className="glass-effect p-6 rounded-xl border-2 border-purple-200 bg-purple-50">
            <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
              <MessageCircle className="h-5 w-5 text-purple-600" />
              {language === 'es' ? 'Destinatario de la Entrega' : 'Delivery Recipient'}
            </h2>
            <RecipientSelector
              ref={recipientSelectorRef}
              onSelect={(recipientData) => {
                setSelectedRecipientData(recipientData);
                // Set flag to prevent municipality reset in the province change useEffect
                isRecipientSelectionRef.current = true;
                if (recipientData.recipientData) {
                  // Existing recipient selected
                  setRecipientDetails({
                    fullName: recipientData.recipientData.full_name || '',
                    phone: recipientData.recipientData.phone || '',
                    province: recipientData.recipientData.addresses?.[0]?.province || '',
                    municipality: recipientData.recipientData.addresses?.[0]?.municipality || '',
                    address: recipientData.recipientData.addresses?.[0]?.address_line_1 || ''
                  });
                } else if (recipientData.formData) {
                  // New recipient created
                  setRecipientDetails({
                    fullName: recipientData.formData.full_name || '',
                    phone: recipientData.formData.phone || '',
                    province: recipientData.formData.province || '',
                    municipality: recipientData.formData.municipality || '',
                    address: recipientData.formData.address_line_1 || ''
                  });
                }
              }}
              shippingZones={shippingZones}
              municipalities={municipalities}
              showAddressSelection={true}
              showProvinceInForm={true}
            />
          </div>

          {/* Shipping Cost Summary */}
          {recipientDetails.province && shippingUnavailable && (
            <motion.div
              role="alert"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="glass-effect p-6 rounded-xl border-2 border-red-200 bg-red-50"
            >
              <p className="text-sm font-medium text-red-700 flex items-start gap-2">
                <AlertCircle className="h-5 w-5 flex-shrink-0" />
                {t('cart.shippingUnavailable')}
              </p>
            </motion.div>
          )}
          {recipientDetails.province && !shippingUnavailable && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="glass-effect p-6 rounded-xl border-2 border-green-200 bg-green-50"
            >
              <p className="text-sm font-medium text-gray-600 mb-2">
                {language === 'es' ? 'Costo de Envío' : 'Shipping Cost'}
              </p>
              <p className="text-2xl font-bold text-green-600">
                {shippingCost === 0
                  ? (language === 'es' ? '¡Envío Gratis!' : 'Free Shipping!')
                  : <>{`$${shippingCost.toFixed(2)}`} <span className="text-base font-semibold">{BASE_CURRENCY_CODE}</span></>
                }
              </p>
            </motion.div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3">
            <Button
              variant="outline"
              onClick={() => setView('cart')}
              className="flex-1 flex items-center justify-center gap-2"
            >
              <ArrowLeft className="h-4 w-4" />
              {language === 'es' ? 'Atrás' : 'Back'}
            </Button>
            <Button
              onClick={handleRecipientSubmit}
              disabled={shippingUnavailable}
              style={getPrimaryButtonStyle(visualSettings)}
              className="flex-1 flex items-center justify-center gap-2"
            >
              {language === 'es' ? 'Continuar al Pago' : 'Continue to Payment'}
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </motion.div>
      </div>
    );
  }

  if (view === 'payment') {
    return (
      <div className="container mx-auto max-w-2xl py-8 px-4">
        <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} className="glass-effect p-8 rounded-2xl">
          <h1 className="text-3xl font-bold mb-6" style={getHeadingStyle(visualSettings)}>{t('cart.payment.title')}</h1>

          {zelleOrdersBlocked && (
            <PaymentMethodsUnavailable flow={PAYMENT_FLOWS.ORDERS} variant="midCheckout" className="mb-6" />
          )}

          <div
            className="p-4 rounded-lg mb-6"
            style={getAlertStyle(visualSettings, 'info')}
          >
            <h2 className="font-semibold text-lg mb-2">{t('cart.payment.instructionsTitle')}</h2>
            <p className="text-sm">{t('cart.payment.instructions')}</p>
          </div>

          {selectedZelle ? (
            <ZelleAccountDisplay
              account={selectedZelle}
              showCopyButtons={true}
              onCopy={(label, value) => {
                toast({
                  title: t('common.copied'),
                  description: `${label}: ${value}`
                });
              }}
              className="mb-6"
            />
          ) : (
            <p className="text-red-500 mb-6">{t('cart.payment.noZelleAccount')}</p>
          )}

          {/* Coupon Code Section */}
          <div className="mb-6 glass-effect p-4 rounded-lg border-2 border-yellow-200 bg-yellow-50">
            <h3 className="font-semibold text-yellow-900 mb-3">
              {t('cart.payment.applyCoupon')}
            </h3>
            {!appliedOffer ? (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={couponCode}
                    onChange={(e) => {
                      setCouponCode(e.target.value.toUpperCase());
                      setCouponError('');
                    }}
                    placeholder={t('cart.payment.enterCouponCode')}
                    className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-yellow-500"
                    disabled={validatingCoupon}
                  />
                  <Button
                    onClick={handleApplyCoupon}
                    disabled={!couponCode.trim() || validatingCoupon}
                    className="bg-yellow-600 text-white hover:bg-yellow-700"
                  >
                    {validatingCoupon ? t('cart.payment.validating') : t('cart.payment.apply')}
                  </Button>
                </div>
                {couponErrorText && (
                  <p className="text-sm text-red-600 font-medium">{couponErrorText}</p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between p-3 bg-green-50 rounded-lg border-l-4 border-green-500">
                  <span className="text-sm font-medium text-green-700">
                    {t('cart.payment.couponApplied')}: <strong>{couponCode}</strong>
                  </span>
                  <Button
                    onClick={handleRemoveCoupon}
                    variant="ghost"
                    size="sm"
                    className="text-red-600 hover:text-red-700"
                  >
                    {t('cart.payment.remove')}
                  </Button>
                </div>
              </div>
            )}
          </div>

          <div className="mb-6 space-y-4">
            <div className="flex justify-between items-center">
              <p>{t('cart.payment.purchaseId')}: <strong className="font-mono">{purchaseId}</strong></p>
              <Button onClick={() => copyToClipboard(purchaseId)} variant="outline">
                <Copy className="mr-2 h-4 w-4" />{t('cart.payment.copy')}
              </Button>
            </div>

            {/* Price Breakdown */}
            <div className="space-y-2 p-4 bg-gray-50 rounded-lg">
              <div className="flex justify-between text-sm">
                <span>{t('cart.subtotal')}:</span>
                <span>{BASE_CURRENCY_SYMBOL}{subtotal.toFixed(2)} {BASE_CURRENCY_CODE}</span>
              </div>
              {discountBreakdown.category.amount > 0 && (
                <div className="flex justify-between text-sm text-green-600">
                  <span>
                    {t('cart.payment.categoryDiscount')} ({userCategory} · {discountBreakdown.category.percent}%):
                  </span>
                  <span>-{BASE_CURRENCY_SYMBOL}{discountBreakdown.category.amount.toFixed(2)}</span>
                </div>
              )}
              {discountBreakdown.offer.amount > 0 && appliedOffer && (
                <div className="flex justify-between text-sm text-green-600">
                  <span>
                    {t('cart.payment.offerDiscount')} ({appliedOffer.code} · {appliedOffer.discount_type === 'percentage'
                      ? `${appliedOffer.discount_value}%`
                      : `${BASE_CURRENCY_SYMBOL}${appliedOffer.discount_value} ${BASE_CURRENCY_CODE}`
                    }):
                  </span>
                  <span>-{BASE_CURRENCY_SYMBOL}{discountBreakdown.offer.amount.toFixed(2)}</span>
                </div>
              )}
              {totalDiscountAmount > 0 && (
                <div className="flex justify-between text-sm border-t pt-2 font-semibold text-green-700">
                  <span>{t('cart.payment.discountedSubtotal')}:</span>
                  <span>{BASE_CURRENCY_SYMBOL}{discountedSubtotal.toFixed(2)} {BASE_CURRENCY_CODE}</span>
                </div>
              )}
              <div className="flex justify-between text-sm border-t pt-2">
                <span>{t('cart.payment.shipping')}:</span>
                <span>{BASE_CURRENCY_SYMBOL}{shippingCost.toFixed(2)} {BASE_CURRENCY_CODE}</span>
              </div>
              <div className="flex justify-between text-lg font-bold border-t pt-2">
                <span>{t('cart.payment.amount')}:</span>
                <span style={{ color: visualSettings.successColor || '#10b981' }}>{BASE_CURRENCY_SYMBOL}{totalDisplay} {BASE_CURRENCY_CODE}</span>
              </div>
            </div>

            <div className="flex justify-end">
              <Button onClick={() => copyToClipboard(totalDisplay)} variant="outline" size="sm">
                <Copy className="mr-2 h-4 w-4" />{t('cart.payment.copy')}
              </Button>
            </div>
          </div>

          {/* Mandatory payment proof banner */}
          {!paymentProof && (
            <div className="mb-6 p-4 rounded-xl border-2 border-amber-300 bg-amber-50 flex items-start gap-3">
              <AlertCircle className="h-6 w-6 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-800 text-sm">{t('cart.payment.proofRequired')}</p>
                <p className="text-amber-700 text-sm mt-1">{t('cart.payment.proofMandatoryBanner')}</p>
              </div>
            </div>
          )}

          {/* File Upload with Preview Component */}
          <div className={`mb-6 ${!paymentProof ? 'ring-2 ring-amber-300 rounded-lg p-1' : ''}`}>
            <FileUploadWithPreview
              label={t('cart.payment.uploadProof')}
              accept="image/*,.pdf"
              value={paymentProof}
              preview={paymentProofPreview}
              previewPosition="above"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;

                // Validate file type
                if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
                  toast({
                    title: t('cart.payment.invalidFileType'),
                    description: t('cart.payment.invalidFileTypeDesc'),
                    variant: 'destructive'
                  });
                  return;
                }

                // Validate file size
                if (file.size > FILE_SIZE_LIMITS.PAYMENT_PROOF) {
                  toast({
                    title: t('cart.payment.fileTooLarge'),
                    description: t('cart.payment.fileTooLargeDesc'),
                    variant: 'destructive'
                  });
                  return;
                }

                setUploadingProof(true);

                try {
                  // Generate preview
                  const reader = new FileReader();
                  reader.onloadend = () => {
                    setPaymentProofPreview(reader.result);
                    setPaymentProof(file);
                    toast({
                      title: t('cart.payment.proofLoaded'),
                      description: t('cart.payment.proofLoadedDesc')
                    });
                  };
                  reader.readAsDataURL(file);
                } catch (error) {
                  console.error('Error uploading payment proof:', error);
                  toast({
                    title: t('cart.payment.uploadError'),
                    description: error.message,
                    variant: 'destructive'
                  });
                } finally {
                  setUploadingProof(false);
                }
              }}
              required={true}
            />
          </div>

          {/* Payment Reference Field */}
          <div className="mb-6">
            <label className="block text-sm font-medium text-gray-700 mb-2">
              {t('cart.payment.payerLabel')} <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={paymentReference}
              onChange={(e) => setPaymentReference(e.target.value)}
              placeholder={t('cart.payment.payerPlaceholder')}
              className="w-full px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              required
            />
          </div>

          {/* Payer Contact Phone Field */}
          <div className="mb-6">
            <label htmlFor="cart-payer-phone" className="block text-sm font-medium text-gray-700 mb-2">
              {t('cart.payment.payerPhoneLabel')} <span className="text-red-500">*</span>
            </label>
            <input
              id="cart-payer-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              maxLength={PAYER_PHONE_MAX_LENGTH}
              value={payerPhone}
              onChange={(e) => setPayerPhone(e.target.value)}
              placeholder={t('cart.payment.payerPhonePlaceholder')}
              className="w-full px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              aria-invalid={normalizePayerPhone(payerPhone) !== '' && !isValidPayerPhone(payerPhone)}
              required
            />
            {normalizePayerPhone(payerPhone) !== '' && !isValidPayerPhone(payerPhone) && (
              <p role="alert" className="mt-1 text-sm text-red-600">
                {t('cart.payment.payerPhoneInvalid')}
              </p>
            )}
          </div>

          {/* WhatsApp Contact Section */}
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
          className={`mb-6 p-4 rounded-lg border-2 ${
              whatsappTarget
                ? 'bg-green-50 border-green-200'
                : 'bg-yellow-50 border-yellow-200'
            }`}
          >
            <div className="flex items-start gap-3">
              <MessageCircle className={`h-5 w-5 flex-shrink-0 mt-1 ${
                whatsappTarget ? 'text-green-600' : 'text-yellow-600'
              }`} />
              <div className="flex-1">
                <p className={`text-sm font-medium mb-3 ${
                  whatsappTarget ? 'text-gray-700' : 'text-yellow-800'
                }`}>
                  {whatsappTarget
                    ? t('cart.payment.whatsappQuestion')
                    : t('cart.payment.whatsappNotConfigured')}
                </p>
                {whatsappTarget && (
                  <Button
                    onClick={handleContactSupport}
                    className="w-full bg-green-600 hover:bg-green-700 text-white"
                  >
                    <MessageCircle className="mr-2 h-4 w-4" />
                    {t('cart.payment.contactWhatsapp')}
                  </Button>
                )}
              </div>
            </div>
          </motion.div>

          <RegulatoryNotice onNavigate={onNavigate} className="mb-4" />

          {/* Orders are USD-only goods: no exchange rate, fee or recipient amount to show */}
          <BeforePayingNotice
            onNavigate={onNavigate}
            deliveryCost={`${BASE_CURRENCY_SYMBOL}${shippingCost.toFixed(2)} ${BASE_CURRENCY_CODE}`}
            total={`${BASE_CURRENCY_SYMBOL}${totalDisplay} ${BASE_CURRENCY_CODE}`}
            className="mb-4"
          />

          <div className="space-y-3">
            <LegalConsentLine variant="confirm" onNavigate={onNavigate} />
            <div className="flex gap-3">
              <Button
                variant="outline"
                onClick={() => setView('recipient')}
                className="flex-1"
                disabled={processingPayment}
              >
                {t('cart.payment.back')}
              </Button>
              <Button
                onClick={handlePrePaymentConfirmation}
                className="flex-1"
                size="lg"
                style={getPrimaryButtonStyle(visualSettings)}
                disabled={paymentBlocker !== null || uploadingProof || processingPayment || zelleOrdersBlocked || cartLines.hasInvalidLines}
              >
                {processingPayment ? t('cart.payment.processing') : t('cart.payment.confirm')}
              </Button>
            </div>

            {/* Missing fields hint */}
            {paymentBlocker !== null && !processingPayment && (
              <div className="text-center space-y-1">
                {!paymentProof && (
                  <p className="text-xs text-red-500 font-medium flex items-center justify-center gap-1">
                    <AlertCircle className="h-3 w-3" />
                    {t('cart.payment.missingProof')}
                  </p>
                )}
                {!paymentReference.trim() && (
                  <p className="text-xs text-red-500 font-medium flex items-center justify-center gap-1">
                    <AlertCircle className="h-3 w-3" />
                    {t('cart.payment.missingPayer')}
                  </p>
                )}
                {!isValidPayerPhone(payerPhone) && (
                  <p className="text-xs text-red-500 font-medium flex items-center justify-center gap-1">
                    <AlertCircle className="h-3 w-3" />
                    {t('cart.payment.missingPayerPhone')}
                  </p>
                )}
              </div>
            )}
          </div>
        </motion.div>

        {/* Order Confirmation Modal - Must be inside payment view return */}
        <ConfirmationModal
          isOpen={showConfirmationModal}
          onClose={() => {
            setShowConfirmationModal(false);
            clearCart();
            onNavigate('user-panel');
          }}
          onViewOrders={() => {
            setShowConfirmationModal(false);
            clearCart();
            onNavigate('user-panel');
          }}
          orderNumber={confirmedOrderInfo?.orderNumber}
          orderType="order"
          total={confirmedOrderInfo?.total}
          currency={confirmedOrderInfo?.currency}
          recipientName={confirmedOrderInfo?.recipientName}
          itemCount={confirmedOrderInfo?.itemCount}
          estimatedDelivery={t('cart.payment.estimatedDelivery')}
          whatsappUrl={confirmedOrderInfo?.whatsappUrl}
          whatsappNumber={confirmedOrderInfo?.whatsappNumber}
          whatsappLoading={confirmedOrderInfo?.whatsappLoading}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen py-8 px-4">
      {/* Alert for Zelle account deactivation */}
      <ZelleAccountAlert
        operationType="order"
        onSelectNewAccount={() => setView('payment')}
      />

      <div className="container mx-auto">
        <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} className="text-center mb-12">
          <h1 className="text-4xl font-bold mb-4" style={getHeadingStyle(visualSettings)}>{t('cart.title')}</h1>
        </motion.div>
        {cart.length === 0 ? (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="text-center py-16">
            <ShoppingCart className="w-24 h-24 text-gray-300 mx-auto mb-6" />
            <h2 className="text-2xl font-semibold text-gray-600 mb-4">{t('cart.empty')}</h2>
            <Button onClick={() => onNavigate('products')} style={getPrimaryButtonStyle(visualSettings)}>{t('cart.browse')}</Button>
          </motion.div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 min-w-0 space-y-4">
              {availabilityBlocking && (
                <div role="alert" className="flex flex-col gap-3 rounded-2xl border border-red-300 bg-red-50 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm font-medium text-red-800">{t('cart.availability.blocked')}</p>
                  {availabilityResult.unavailableIds.length > 0 && (
                    <Button type="button" variant="outline" className="min-h-[44px] shrink-0" onClick={removeUnavailableItems}>
                      {t('cart.availability.removeUnavailable')}
                    </Button>
                  )}
                </div>
              )}
              {priceNotice && (
                <div role="status" className="flex items-start justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4">
                  <p className="text-sm font-medium text-amber-900">
                    {t('cart.availability.priceChanged', { names: priceNotice.join(', ') })}
                  </p>
                  <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" onClick={() => setPriceNotice(null)} aria-label={t('cart.availability.dismiss')}>
                    <X className="h-5 w-5" aria-hidden="true" />
                  </Button>
                </div>
              )}
              {cart.map((item, index) => {
                const itemPrice = cartLines.lines[index].unitPrice;
                const itemTotal = cartLines.lines[index].totalPrice;
                const displayName = language === 'es'
                  ? (item.name_es || item.name || 'Producto')
                  : (item.name_en || item.name || 'Product');
                const displayImage = item.image_url || item.image;
                const isCombo = !!item.products;
                const lineAvailability = availabilityResult?.lines.get(item.id);

                // Calculate converted prices for display
                const exchangeRate = showingBaseAmounts || currencyCode === BASE_CURRENCY_CODE ? 1 : (convertedSubtotal !== null && subtotal > 0 ? convertedSubtotal / subtotal : 1);
                const convertedItemPrice = itemPrice * exchangeRate;
                const convertedItemTotal = itemTotal * exchangeRate;

                return (
                  <motion.div key={item.id} layout className="glass-effect p-4 rounded-2xl">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
                      <div className="flex min-w-0 items-start gap-4 sm:flex-grow">
                        {/* Product Image */}
                        <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-lg flex-shrink-0 bg-gradient-to-br from-gray-100 to-gray-200 overflow-hidden">
                          {displayImage ? (
                            <img
                              className="w-full h-full object-cover"
                              alt={displayName}
                              src={displayImage}
                              onError={(e) => {
                                e.target.style.display = 'none';
                                e.target.nextElementSibling?.classList.remove('hidden');
                              }}
                            />
                          ) : null}
                          <div className={`w-full h-full flex items-center justify-center ${displayImage ? 'hidden' : ''}`}>
                            <Package className="w-10 h-10 text-gray-300" />
                          </div>
                        </div>

                        {/* Product Info */}
                        <div className="flex-grow min-w-0">
                          <h3 className="font-semibold text-gray-800 mb-1 break-words">
                            {displayName}
                            {isCombo && <span className="ml-2 text-xs font-semibold bg-brand text-brand-foreground px-2 py-1 rounded-full">COMBO</span>}
                          </h3>
                          <p className="text-sm text-gray-500 mb-2">
                            {language === 'es' ? 'Precio unitario: ' : 'Unit price: '}
                            <span className="font-semibold" style={{ color: visualSettings.accentColor || '#9333ea' }}>
                              {displayCurrencySymbol}{convertedItemPrice.toFixed(2)} {displayCurrencyCode}
                            </span>
                          </p>
                          <p className="text-base font-bold text-gray-900">
                            {language === 'es' ? 'Subtotal: ' : 'Subtotal: '}{displayCurrencySymbol}{convertedItemTotal.toFixed(2)} {displayCurrencyCode}
                          </p>
                          {lineAvailability?.status === AVAILABILITY.UNAVAILABLE && (
                            <p className="mt-2 text-sm font-semibold text-red-700">
                              {lineAvailability.pendingReactivation ? t('cart.availability.pendingReactivation') : t('cart.availability.unavailable')}
                            </p>
                          )}
                          {lineAvailability?.components?.length > 0 && (
                            <div className="mt-2">
                              <p id={`availability-components-${item.id}`} className="text-sm font-semibold text-red-700">
                                {t('cart.availability.components.title')}
                              </p>
                              <ul aria-labelledby={`availability-components-${item.id}`} className="mt-1 list-disc pl-5 text-sm text-red-700">
                                {lineAvailability.components.map((component) => (
                                  <li key={component.id}>
                                    <span className="font-semibold">
                                      {(language === 'es' ? component.name_es : (component.name_en || component.name_es))
                                        || t('cart.availability.components.unknownName')}
                                    </span>
                                    {' '}
                                    {component.status === 'insufficient'
                                      ? t('cart.availability.components.insufficient', { available: component.available, needed: component.needed })
                                      : t('cart.availability.components.inactive')}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {lineAvailability?.status === AVAILABILITY.INSUFFICIENT && (
                            <div className="mt-2 flex flex-wrap items-center gap-3">
                              <p className="text-sm font-semibold text-red-700">
                                {lineAvailability.available > 0
                                  ? t('cart.availability.insufficient', { available: lineAvailability.available })
                                  : t('cart.availability.outOfStock')}
                              </p>
                              {lineAvailability.available > 0 && (
                                <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={() => updateCartQuantity(item.id, lineAvailability.available)}>
                                  {t('cart.availability.adjust')}
                                </Button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Quantity Controls + Remove: below the text under sm, inline from sm */}
                      <div className="flex items-center justify-between gap-4 sm:items-start sm:justify-start">
                        <div className="flex items-center space-x-2 flex-shrink-0">
                          <Button
                            size="icon"
                            variant="outline"
                            onClick={() => updateCartQuantity(item.id, item.quantity - 1)}
                            aria-label={t('cart.item.decrease', { name: displayName })}
                            className="h-11 w-11 sm:h-8 sm:w-8"
                          >
                            <Minus className="h-4 w-4" />
                          </Button>
                          <span className="w-8 text-center font-semibold">{item.quantity}</span>
                          <Button
                            size="icon"
                            variant="outline"
                            onClick={() => updateCartQuantity(item.id, item.quantity + 1)}
                            aria-label={t('cart.item.increase', { name: displayName })}
                            className="h-11 w-11 sm:h-8 sm:w-8"
                          >
                            <Plus className="h-4 w-4" />
                          </Button>
                        </div>

                        {/* Remove Button */}
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => removeFromCart(item.id)}
                          aria-label={t('cart.item.remove', { name: displayName })}
                          className="h-11 w-11 flex-shrink-0 sm:h-10 sm:w-10"
                        >
                          <X className="h-5 w-5 text-red-500" />
                        </Button>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
            <div className="lg:col-span-1">
              <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="glass-effect p-6 rounded-2xl space-y-6">
                <h2 className="text-2xl font-semibold">{t('cart.summary')}</h2>

                {totalDiscountAmount > 0 && (
                  <div className="flex items-start gap-3 p-3 rounded-lg bg-green-50 border border-green-200">
                    <Tag className="h-5 w-5 text-green-600 mt-0.5" />
                    <div>
                      <p className="text-sm font-semibold text-green-700">
                        {language === 'es' ? 'Descuento activo' : 'Active discount'} · {discountBreakdown.total.percent.toFixed(2)}%
                      </p>
                      {discountBreakdown.category.amount > 0 && (
                        <p className="text-xs text-green-800">
                          {language === 'es' ? 'Categoría' : 'Category'}: {userCategory} ({discountBreakdown.category.percent}% · -{displayCurrencySymbol}{displayValues.categoryDiscount.toFixed(2)})
                        </p>
                      )}
                      {discountBreakdown.offer.amount > 0 && appliedOffer && (
                        <p className="text-xs text-green-800">
                          {language === 'es' ? 'Oferta' : 'Offer'}: {appliedOffer.code} ({appliedOffer.discount_type === 'percentage' ? `${appliedOffer.discount_value}%` : `${displayCurrencySymbol}${(appliedOffer.discount_value * exchangeRateForDisplay).toFixed(2)}`} · -{displayCurrencySymbol}{displayValues.offerDiscount.toFixed(2)})
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* Selector de moneda */}
                <CurrencySelector
                  selectedCurrency={selectedCurrency}
                  onCurrencyChange={setSelectedCurrency}
                  label={language === 'es' ? 'Moneda' : 'Currency'}
                  showSymbol
                  className="input-style w-full"
                />

                <div className="space-y-3">
                  <div className="flex justify-between">
                    <span>{t('cart.subtotal')}</span>
                    <span className="font-semibold">
                      {displayCurrencySymbol}
                      {displayValues.subtotal.toFixed(2)} {displayCurrencyCode}
                    </span>
                  </div>
                  {discountBreakdown.category.amount > 0 && (
                    <div className="flex justify-between text-sm text-green-700">
                      <span>{language === 'es' ? 'Descuento categoría' : 'Category discount'} ({discountBreakdown.category.percent}%):</span>
                      <span>-{displayCurrencySymbol}{displayValues.categoryDiscount.toFixed(2)} {displayCurrencyCode}</span>
                    </div>
                  )}
                  {discountBreakdown.offer.amount > 0 && appliedOffer && (
                    <div className="flex justify-between text-sm text-green-700">
                      <span>{language === 'es' ? 'Descuento por oferta' : 'Offer discount'} ({discountBreakdown.offer.percent}%):</span>
                      <span>-{displayCurrencySymbol}{displayValues.offerDiscount.toFixed(2)} {displayCurrencyCode}</span>
                    </div>
                  )}
                  {totalDiscountAmount > 0 && (
                    <div className="flex justify-between text-sm font-semibold text-green-800 border-t pt-2">
                      <span>{language === 'es' ? 'Subtotal con descuentos' : 'Discounted subtotal'}</span>
                      <span>
                        {displayCurrencySymbol}
                        {displayValues.discountedSubtotal.toFixed(2)} {displayCurrencyCode}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>{t('cart.shipping')}</span>
                    <span className="text-sm font-semibold">
                      {displayValues.shipping === 0
                        ? (language === 'es' ? 'Gratis' : 'Free')
                        : `${displayCurrencySymbol}${displayValues.shipping.toFixed(2)} ${displayCurrencyCode}`
                      }
                    </span>
                  </div>
                  <div className="border-t my-2"></div>
                  <div className="flex justify-between text-xl font-bold">
                    <span>{t('cart.total')}</span>
                    <span style={{ color: visualSettings.primaryColor || '#2563eb' }}>
                      {displayCurrencySymbol}
                      {displayValues.total.toFixed(2)} {displayCurrencyCode}
                    </span>
                  </div>
                </div>

                {zelleOrdersBlocked && <PaymentMethodsUnavailable flow={PAYMENT_FLOWS.ORDERS} />}

                {rateUnavailable && (
                  <p role="alert" className="text-sm text-amber-700 font-medium">
                    {t('cart.rateUnavailable.notice', { currency: currencyCode })}
                  </p>
                )}

                {currencyUnavailable && (
                  <p role="alert" className="text-sm text-amber-700 font-medium">{t('cart.currencyUnavailable')}</p>
                )}

                {showInvalidItems && (
                  <p role="alert" className="text-sm text-red-600 font-medium">{t('cart.invalidItems')}</p>
                )}

                {availabilityBlocking && (
                  <p id="cart-availability-blocked" className="text-sm text-red-700 font-medium">{t('cart.availability.checkoutBlocked')}</p>
                )}

                <Button onClick={handleCheckout} className="w-full" size="lg" style={getPrimaryButtonStyle(visualSettings)} disabled={zelleOrdersBlocked || cartLines.hasInvalidLines || pricingPending || showingBaseAmounts || availabilityBlocking} aria-describedby={availabilityBlocking ? 'cart-availability-blocked' : undefined}>
                  {t('cart.checkout')}
                </Button>
                <Button onClick={handleClearCart} variant="outline" className="w-full">
                  <Trash2 className="h-4 w-4 mr-2" />
                  {t('cart.clearAll.button')}
                </Button>
              </motion.div>
            </div>
          </div>
        )}
      </div>

      {/* Order Confirmation Modal */}
      <ConfirmationModal
        isOpen={showConfirmationModal}
        onClose={() => {
          setShowConfirmationModal(false);
          clearCart();
          onNavigate('user-panel');
        }}
        onViewOrders={() => {
          setShowConfirmationModal(false);
          clearCart();
          onNavigate('user-panel');
        }}
        orderNumber={confirmedOrderInfo?.orderNumber}
        orderType="order"
        total={confirmedOrderInfo?.total}
        currency={confirmedOrderInfo?.currency}
        recipientName={confirmedOrderInfo?.recipientName}
        itemCount={confirmedOrderInfo?.itemCount}
        estimatedDelivery={t('cart.payment.estimatedDelivery')}
        whatsappUrl={confirmedOrderInfo?.whatsappUrl}
        whatsappNumber={confirmedOrderInfo?.whatsappNumber}
        whatsappLoading={confirmedOrderInfo?.whatsappLoading}
      />
    </div>
  );
};

export default CartPage;
