import { supabase } from '@/lib/supabase';
import { parseSupabaseError, logError } from '@/lib/errorHandler';

const isComboLine = (item) => item?.type === 'combo' || Boolean(item?.products);

const readOrThrow = async (query, operation) => {
  const { data, error } = await query;
  if (error) {
    const appError = parseSupabaseError(error);
    logError(appError, { operation });
    throw appError;
  }
  return data || [];
};

// Names of the components the public catalog hides (inactive products). Cosmetic: a failure never blocks the cart.
const readHiddenComponentNames = async (comboIds) => {
  if (comboIds.length === 0) return [];
  try {
    const { data, error } = await supabase.rpc('get_combo_unavailable_components', { p_combo_ids: comboIds });
    if (error) throw parseSupabaseError(error);
    return data || [];
  } catch (error) {
    logError(error, { operation: 'fetchCartSnapshot - component names' });
    return [];
  }
};

// Combos the system switched off whose products are all back (only the admin's reactivation is missing).
// Cosmetic like the names: a failure only means the generic message is shown.
const readAwaitingReactivation = async (comboIds) => {
  if (comboIds.length === 0) return [];
  try {
    const { data, error } = await supabase.rpc('get_combos_awaiting_reactivation', { p_combo_ids: comboIds });
    if (error) throw parseSupabaseError(error);
    return (data || []).map((row) => row.combo_id);
  } catch (error) {
    logError(error, { operation: 'fetchCartSnapshot - awaiting reactivation' });
    return [];
  }
};

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Fresh read (never the context cache) of what the cart needs to be judged: the product / combo rows by id,
 * the components of each combo and the available units of their active, non-expired batches.
 * Public RLS hides inactive rows, so an item the cart holds but this read does not return cannot be bought.
 *
 * @param {Array<object>} cart
 * @returns {Promise<{products: Map, combos: Map, stock: Map, names: Map, switchedOff: Map, awaitingReactivation: Set, requestedIds: Set<string>}>}
 * @throws {AppError} when a read fails (callers fail open: the server still refuses what cannot be sold)
 */
export const fetchCartSnapshot = async (cart) => {
  const lines = cart || [];
  const productIds = lines.filter((item) => !isComboLine(item)).map((item) => item.id);
  const comboIds = lines.filter(isComboLine).map((item) => item.id);
  const requestedIds = new Set([...productIds, ...comboIds]);
  const snapshot = { products: new Map(), combos: new Map(), stock: new Map(), names: new Map(), switchedOff: new Map(), awaitingReactivation: new Set(), requestedIds };
  if (requestedIds.size === 0) return snapshot;

  // Started first and in parallel: a cart made only of combos that are off sale (hidden from a visitor) must still get it.
  const hiddenPromise = readHiddenComponentNames(comboIds);
  const awaitingPromise = readAwaitingReactivation(comboIds);
  const applyHidden = (rows) => rows.forEach((row) => {
    snapshot.names.set(row.product_id, { name_es: row.name_es, name_en: row.name_en });
    snapshot.switchedOff.set(row.combo_id, [...(snapshot.switchedOff.get(row.combo_id) || []), row.product_id]);
  });

  const comboRows = comboIds.length
    ? await readOrThrow(
        supabase
          .from('combo_products')
          .select('id, is_active, final_price, combo_items(product_id, quantity)')
          .in('id', comboIds),
        'fetchCartSnapshot - combos'
      )
    : [];
  comboRows.forEach((row) => snapshot.combos.set(row.id, { ...row, items: row.combo_items || [] }));

  const allProductIds = [...new Set([...productIds, ...comboRows.flatMap((row) => (row.combo_items || []).map((i) => i.product_id))])];
  if (allProductIds.length === 0) {
    applyHidden(await hiddenPromise);
    (await awaitingPromise).forEach((id) => snapshot.awaitingReactivation.add(id));
    return snapshot;
  }

  const [productRows, inventoryRows, hiddenNames] = await Promise.all([
    readOrThrow(
      supabase.from('products').select('id, is_active, final_price, base_currency_id, name_es, name_en').in('id', allProductIds),
      'fetchCartSnapshot - products'
    ),
    readOrThrow(
      supabase
        .from('inventory')
        .select('product_id, available_quantity, expiry_date')
        .eq('is_active', true)
        .in('product_id', allProductIds),
      'fetchCartSnapshot - inventory'
    ),
    hiddenPromise
  ]);
  productRows.forEach((row) => {
    snapshot.products.set(row.id, row);
    snapshot.names.set(row.id, { name_es: row.name_es, name_en: row.name_en });
  });
  applyHidden(hiddenNames);
  (await awaitingPromise).forEach((id) => snapshot.awaitingReactivation.add(id));

  // The reserve RPC skips expired batches, so they are not stock for the customer either.
  const cutoff = today();
  inventoryRows
    .filter((row) => !row.expiry_date || row.expiry_date >= cutoff)
    .forEach((row) => {
      snapshot.stock.set(row.product_id, (snapshot.stock.get(row.product_id) || 0) + (Number(row.available_quantity) || 0));
    });

  return snapshot;
};
