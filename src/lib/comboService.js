/**
 * Combo Service
 * Handles all combo-related database operations
 * Uses standardized error handling with AppError class
 */

import { supabase } from './supabase';
import { withCatalogInvalidation } from './catalogCache';
import { resolveImageUrl } from './imageStorage';
import { getCurrentTimestamp } from './queryHelpers';
import { DEFAULTS } from './constants';
import { resolveMarginInput } from './marginResolver';
import {
  AppError,
  handleError,
  logError,
  createValidationError,
  createNotFoundError,
  parseSupabaseError,
  ERROR_CODES
} from './errorHandler';
import { ORDER_STATUS } from './orderService';
import { PUBLIC_COMBO_COLUMNS, PUBLIC_COMBO_ITEM_COLUMNS } from './publicCatalogColumns';
import { listProductCosts, listComboCosts } from './adminCostService';

/** base_total_price of a combo: sum of component base_price x quantity (currency was already asserted). */
const sumBaseTotal = (productsWithQuantities, costs) =>
  productsWithQuantities.reduce((sum, item) => {
    const cost = costs.get(item.productId);
    return cost ? sum + (parseFloat(cost.base_price) * item.quantity) : sum;
  }, 0);

const assertComponentsInBaseCurrency = async (productIds) => {
  const [productsResult, currenciesResult] = await Promise.all([
    supabase.from('products').select('id, base_currency_id').in('id', productIds),
    supabase.from('currencies').select('id').eq('is_base', true)
  ]);

  if (productsResult.error) {
    const appError = parseSupabaseError(productsResult.error);
    logError(appError, { operation: 'assertComponentsInBaseCurrency.products' });
    throw appError;
  }
  if (currenciesResult.error) {
    const appError = parseSupabaseError(currenciesResult.error);
    logError(appError, { operation: 'assertComponentsInBaseCurrency.currencies' });
    throw appError;
  }

  const baseCurrencyIds = new Set((currenciesResult.data || []).map(currency => currency.id));
  const hasMismatch = baseCurrencyIds.size === 0 || (productsResult.data || []).some(product =>
    product.base_currency_id !== null && product.base_currency_id !== undefined && !baseCurrencyIds.has(product.base_currency_id)
  );
  if (hasMismatch) {
    const error = createValidationError(
      { productsWithQuantities: 'All combo components must be priced in the base currency' },
      'Combo components in a non-base currency'
    );
    error.i18nKey = 'vendor.combos.componentCurrencyMismatch';
    throw error;
  }
};

// Explicit projections so new heavy or sensitive columns are never pulled by accident.

/**
 * Admin combos: base_total_price / profit_margin and each component's base_price come from the admin RPCs.
 */
const withComboCosts = async (combos, componentProductIds) => {
  const [comboCosts, productCosts] = await Promise.all([
    listComboCosts(combos.map(combo => combo.id)),
    listProductCosts(componentProductIds.filter(Boolean))
  ]);
  return combos.map(combo => {
    const cost = comboCosts.get(combo.id);
    return {
      ...combo,
      ...(cost ? { base_total_price: cost.base_total_price, profit_margin: cost.profit_margin } : {}),
      items: combo.items.map(item => (item.product?.id && productCosts.has(item.product.id)
        ? { ...item, product: { ...item.product, base_price: productCosts.get(item.product.id).base_price } }
        : item))
    };
  });
};

/**
 * Get all combos with their products
 * @param {boolean} includeInactive - If true, returns all combos (active and inactive). Default: false
 * @throws {AppError} If database query fails
 * @returns {Promise<Array>} Array of combos with items and product details
 */
export const getCombos = async (includeInactive = false) => {
  try {
    // The public view prices a combo from its stored final_price only. The admin view
    // (includeInactive) merges the cost fields read through the admin RPCs below.
    // Get combos
    let comboQuery = supabase
      .from('combo_products')
      .select(PUBLIC_COMBO_COLUMNS);

    if (!includeInactive) {
      comboQuery = comboQuery.eq('is_active', true);
    }

    // Items are small; fetch them in parallel instead of after the combos
    // (rows of combos that were filtered out are ignored below).
    const [combosResult, itemsResult] = await Promise.all([
      comboQuery.order('created_at', { ascending: false }),
      supabase
        .from('combo_items')
        .select(PUBLIC_COMBO_ITEM_COLUMNS)
    ]);

    if (combosResult.error) {
      const appError = parseSupabaseError(combosResult.error);
      logError(appError, { operation: 'getCombos', includeInactive });
      throw appError;
    }

    if (!combosResult.data || combosResult.data.length === 0) {
      return [];
    }

    const comboIds = combosResult.data.map(c => c.id);
    const { data: itemsData, error: itemsError } = itemsResult;

    if (itemsError) {
      const appError = parseSupabaseError(itemsError);
      logError(appError, {
        operation: 'getCombos - items fetch',
        comboCount: comboIds.length
      });
      // Don't fail - return combos without item details
    }

    // Create items map: combo_id -> array of items
    const itemsMap = {};
    (itemsData || []).forEach(item => {
      if (!itemsMap[item.combo_id]) {
        itemsMap[item.combo_id] = [];
      }
      itemsMap[item.combo_id].push({
        quantity: item.quantity,
        product: item.products
      });
    });

    // Attach items to combos
    let combosWithItems = combosResult.data.map(combo => ({
      ...combo,
      items: itemsMap[combo.id] || []
    }));

    if (includeInactive) {
      combosWithItems = await withComboCosts(combosWithItems, (itemsData || []).map(item => item.products?.id));
    }

    return combosWithItems;
  } catch (error) {
    if (error.code) throw error; // Already an AppError
    const appError = handleError(error, ERROR_CODES.DB_ERROR, {
      operation: 'getCombos',
      includeInactive
    });
    throw appError;
  }
};

/**
 * Create a new combo with items
 * @param {Object} comboData - Combo creation data with productsWithQuantities
 * @throws {AppError} If validation fails or creation fails
 * @returns {Promise<Object>} Created combo
 */
export const createCombo = withCatalogInvalidation(async (comboData) => {
  try {
    if (!comboData.name) {
      throw createValidationError({ name: 'Combo name is required' });
    }

    if (!comboData.productsWithQuantities || comboData.productsWithQuantities.length === 0) {
      throw createValidationError(
        { productsWithQuantities: 'At least one product is required' },
        'Combo must have products'
      );
    }

    // Calculate base total price from selected products with quantities
    // (an unavailable cost source aborts the save: a silent 0 would store a wrong base_total_price)
    const productIds = comboData.productsWithQuantities.map(item => item.productId);
    await assertComponentsInBaseCurrency(productIds);
    const baseTotalPrice = sumBaseTotal(comboData.productsWithQuantities, await listProductCosts(productIds));

    // Upload first: if it fails nothing is saved (no base64 fallback)
    const imageUrl = await resolveImageUrl(comboData.image, {
      folder: 'combos',
      id: crypto.randomUUID()
    });

    // Create combo
    const insertData = {
      name_es: comboData.name,
      name_en: comboData.name,
      description_es: comboData.description || '',
      description_en: comboData.description || '',
      image_url: comboData.image || null,
      base_total_price: baseTotalPrice,
      profit_margin: parseFloat(comboData.profitMargin || DEFAULTS.COMBO_PROFIT_MARGIN),
      is_active: true
    };

    // Include base_currency_id if provided
    if (comboData.base_currency_id) {
      insertData.base_currency_id = comboData.base_currency_id;
    }

    const { data: combo, error: comboError } = await supabase
      .from('combo_products')
      .insert([insertData])
      .select()
      .single();

    if (comboError) {
      const appError = parseSupabaseError(comboError);
      logError(appError, { operation: 'createCombo', comboName: comboData.name });
      throw appError;
    }

    // Create combo items with quantities
    const comboItems = comboData.productsWithQuantities.map(item => ({
      combo_id: combo.id,
      product_id: item.productId,
      quantity: item.quantity
    }));

    const { error: itemsError } = await supabase
      .from('combo_items')
      .insert(comboItems);

    if (itemsError) {
      const appError = parseSupabaseError(itemsError);
      logError(appError, {
        operation: 'createCombo - items',
        comboId: combo.id,
        itemCount: comboItems.length
      });
      // Don't fail combo creation if items fail
    }

    return combo;
  } catch (error) {
    if (error.code) throw error; // Already an AppError
    const appError = handleError(error, ERROR_CODES.DB_ERROR, { operation: 'createCombo' });
    throw appError;
  }
});

/**
 * Update an existing combo and its items
 * @param {string} comboId - Combo ID
 * @param {Object} comboData - Updated combo data
 * @throws {AppError} If combo not found or update fails
 * @returns {Promise<Object>} Updated combo
 */
export const updateCombo = withCatalogInvalidation(async (comboId, comboData) => {
  try {
    if (!comboId) {
      throw createValidationError({ comboId: 'Combo ID is required' });
    }

    // Calculate new base total price if products changed
    let baseTotalPrice = undefined;
    if (comboData.productsWithQuantities && comboData.productsWithQuantities.length > 0) {
      const productIds = comboData.productsWithQuantities.map(item => item.productId);
      await assertComponentsInBaseCurrency(productIds);
      baseTotalPrice = sumBaseTotal(comboData.productsWithQuantities, await listProductCosts(productIds));
    }

    // Update combo
    const updateData = {
      name_es: comboData.name,
      name_en: comboData.name,
      description_es: comboData.description || '',
      description_en: comboData.description || '',
      profit_margin: resolveMarginInput(comboData.profitMargin, DEFAULTS.COMBO_PROFIT_MARGIN),
      updated_at: getCurrentTimestamp()
    };

    if (comboData.image) {
      updateData.image_url = await resolveImageUrl(comboData.image, {
        folder: 'combos',
        id: comboId
      });
    }

    if (baseTotalPrice !== undefined) {
      updateData.base_total_price = baseTotalPrice;
    }

    // Update base_currency_id if provided
    if (comboData.base_currency_id) {
      updateData.base_currency_id = comboData.base_currency_id;
    }

    const { data: combo, error: comboError } = await supabase
      .from('combo_products')
      .update(updateData)
      .eq('id', comboId)
      .select(PUBLIC_COMBO_COLUMNS)
      .single();

    if (comboError) {
      const appError = parseSupabaseError(comboError);
      if (!combo) {
        throw createNotFoundError('Combo', comboId);
      }
      logError(appError, { operation: 'updateCombo', comboId });
      throw appError;
    }

    // Update combo items if products changed
    if (comboData.productsWithQuantities) {
      try {
        // Delete existing items
        await supabase
          .from('combo_items')
          .delete()
          .eq('combo_id', comboId);

        // Insert new items with quantities
        if (comboData.productsWithQuantities.length > 0) {
          const comboItems = comboData.productsWithQuantities.map(item => ({
            combo_id: comboId,
            product_id: item.productId,
            quantity: item.quantity
          }));

          const { error: itemsError } = await supabase
            .from('combo_items')
            .insert(comboItems);

          if (itemsError) {
            const appError = parseSupabaseError(itemsError);
            logError(appError, {
              operation: 'updateCombo - items',
              comboId,
              itemCount: comboItems.length
            });
            // Don't fail combo update if items fail
          }
        }
      } catch (itemsError) {
        // Don't fail combo update if items operation fails
        logError(itemsError, { operation: 'updateCombo - items operation', comboId });
      }
    }

    return combo;
  } catch (error) {
    if (error.code) throw error; // Already an AppError
    const appError = handleError(error, ERROR_CODES.DB_ERROR, {
      operation: 'updateCombo',
      comboId
    });
    throw appError;
  }
});

/**
 * Toggle combo active state
 * @param {string} comboId - Combo ID
 * @param {boolean} isActive - Target active state
 * @returns {Promise<Object>} Updated combo row
 */
export const setComboActiveState = withCatalogInvalidation(async (comboId, isActive = true) => {
  try {
    if (!comboId) {
      throw createValidationError({ comboId: 'Combo ID is required' });
    }

    const { data, error } = await supabase
      .from('combo_products')
      .update({ is_active: isActive, updated_at: getCurrentTimestamp() })
      .eq('id', comboId)
      .select(PUBLIC_COMBO_COLUMNS)
      .single();

    if (error) {
      const appError = parseSupabaseError(error);
      if (!data) {
        throw createNotFoundError('Combo', comboId);
      }
      logError(appError, { operation: 'setComboActiveState', comboId, isActive });
      throw appError;
    }

    return data;
  } catch (error) {
    if (error.code) throw error; // Already an AppError
    const appError = handleError(error, ERROR_CODES.DB_ERROR, {
      operation: 'setComboActiveState',
      comboId,
      isActive
    });
    throw appError;
  }
});

/**
 * Combos switched off by the system (a component product was deactivated) whose components are ALL available
 * again, so the admin can offer to reactivate them. Admin only (the database refuses anyone else).
 * @returns {Promise<Array>} [{ combo_id, name_es, name_en, by_product_id, by_product_name_es, by_product_name_en }]
 */
export const listComboReactivationCandidates = async () => {
  const { data, error } = await supabase.rpc('list_combo_reactivation_candidates');
  if (error) {
    const appError = parseSupabaseError(error);
    logError(appError, { operation: 'listComboReactivationCandidates' });
    throw appError;
  }
  return data || [];
};

/**
 * Reactivate combos the system switched off. The database re-checks availability and eligibility per combo.
 * @param {string[]} comboIds - at most 50
 * @returns {Promise<Array>} one row per combo: { combo_id, reactivated, reason: null | 'not_available' | 'not_eligible' }
 */
export const reactivateCombos = withCatalogInvalidation(async (comboIds) => {
  const { data, error } = await supabase.rpc('reactivate_combos', { p_combo_ids: comboIds });
  if (error) {
    const appError = parseSupabaseError(error);
    logError(appError, { operation: 'reactivateCombos', count: comboIds?.length });
    throw appError;
  }
  return data || [];
});

/**
 * Delete a combo (hard delete) through ONE fail-closed database transaction (delete_combo):
 * the database locks the component batches, applies the blocker predicate (any order that
 * references the combo with ANY item_type and is open / unknown, or still holds a reserved
 * component allocation, blocks it) and deletes items and combo together. Closed orders never
 * block; order_items.item_id is NOT NULL with no FK, so nothing is rewritten there.
 * @param {string} comboId - Combo ID to delete
 * @throws {AppError} CONFLICT (409) with context.blockingOrders when blocked, NOT_FOUND, or a DB error
 * @returns {Promise<Object>} { success, deletedCombo: {id, name} }
 */
export const deleteCombo = withCatalogInvalidation(async (comboId) => {
  try {
    if (!comboId) {
      throw createValidationError({ comboId: 'Combo ID is required' });
    }

    const { data, error } = await supabase.rpc('delete_combo', { p_combo_id: comboId });

    if (error) {
      const appError = parseSupabaseError(error);
      logError(appError, { operation: 'deleteCombo', comboId });
      throw appError;
    }

    const result = data || {};

    if (!result.ok) {
      if (result.reason === 'blocking_orders') {
        const blockingOrders = (result.blockers || []).map((row) => ({
          orderId: row.order_id,
          orderNumber: row.order_number,
          status: row.status,
          paymentStatus: row.payment_status,
          via: row.via
        }));
        const comboName = result.combo_name || comboId;
        const orderNumbers = blockingOrders.map(o => o.orderNumber).join(', ');
        throw new AppError(
          `No se puede eliminar el combo "${comboName}" porque tiene órdenes activas en proceso: ${orderNumbers}. Espere a que las órdenes sean despachadas o canceladas.`,
          ERROR_CODES.CONFLICT,
          409,
          { comboId, comboName, blockingOrders, blockingOrderCount: blockingOrders.length }
        );
      }
      if (result.reason === 'not_found') {
        throw createNotFoundError('Combo', comboId);
      }
      throw new AppError(
        `Combo delete refused: ${result.reason || 'unknown'}`,
        ERROR_CODES.INVALID_OPERATION,
        409,
        { comboId, reason: result.reason || 'unknown' }
      );
    }

    return {
      success: true,
      deletedCombo: { id: comboId, name: result.combo_name || comboId }
    };
  } catch (error) {
    if (error.code) throw error; // Already an AppError
    const appError = handleError(error, ERROR_CODES.DB_ERROR, {
      operation: 'deleteCombo',
      comboId
    });
    throw appError;
  }
});

/**
 * Import path:
 * import { getCombos, createCombo, updateCombo, deleteCombo } from '@/lib/comboService';
 *
 * Usage examples:
 *
 * // Fetch combos
 * try {
 *   const combos = await getCombos(false);  // Only active
 * } catch (error) {
 *   if (error.code === 'DB_ERROR') {
 *     // Handle database error
 *   }
 * }
 *
 * // Create combo
 * try {
 *   const newCombo = await createCombo({
 *     name: 'Combo Name',
 *     description: 'Combo description',
 *     productsWithQuantities: [
 *       { productId: 'prod-1', quantity: 2 },
 *       { productId: 'prod-2', quantity: 1 }
 *     ],
 *     profitMargin: 0.15
 *   });
 * } catch (error) {
 *   if (error.code === 'VALIDATION_FAILED') {
 *     console.log(error.context.fieldErrors);
 *   }
 * }
 */
