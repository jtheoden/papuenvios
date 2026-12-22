/**
 * Cart availability: compares the cart (a localStorage copy of catalog rows) with the LIVE catalog.
 *
 * Pure module, no I/O. The snapshot is built by cartAvailabilityService.fetchCartSnapshot:
 *   products: Map<id, { id, is_active, ... }>      combos: Map<id, { id, is_active, items: [{ product_id, quantity }] }>
 *   stock:    Map<productId, number>                available units (active batches that have not expired)
 *
 * A line missing from the snapshot is unavailable: the public catalog hides inactive rows (RLS) and deleted
 * rows do not exist, so "not returned" means "cannot be bought". The server refuses the same cases
 * (reserve_order_inventory, migration 20261222120000); this module explains them BEFORE the customer pays.
 */

export const AVAILABILITY = Object.freeze({
  OK: 'ok',
  UNAVAILABLE: 'unavailable',
  INSUFFICIENT: 'insufficient'
});

const onSale = (row) => Boolean(row) && row.is_active !== false;

const isComboLine = (item) => item?.type === 'combo' || Boolean(item?.products);

const stockOf = (snapshot, productId) => Number(snapshot.stock?.get(productId)) || 0;

/** Units of each product one unit of the line needs, or null when the line cannot be bought at all. */
const unitDemand = (item, snapshot) => {
  if (!isComboLine(item)) {
    return onSale(snapshot.products?.get(item.id)) ? new Map([[item.id, 1]]) : null;
  }
  const comboRow = snapshot.combos?.get(item.id);
  if (!onSale(comboRow)) return null;

  const demand = new Map();
  for (const component of comboRow.items || []) {
    if (!onSale(snapshot.products?.get(component.product_id))) return null;
    demand.set(component.product_id, (demand.get(component.product_id) || 0) + Number(component.quantity || 1));
  }
  return demand;
};

/**
 * @param {Array<object>} cart
 * @param {{products: Map, combos: Map, stock: Map}} snapshot
 * @returns {{
 *   lines: Map<string, {status: string, available?: number}>,
 *   unavailableIds: string[], insufficientIds: string[], blocking: boolean
 * }}
 */
export const evaluateCartAvailability = (cart, snapshot) => {
  const lines = new Map();
  const perLine = [];
  const totalDemand = new Map();

  for (const item of cart || []) {
    const demand = unitDemand(item, snapshot);
    if (!demand) {
      lines.set(item.id, { status: AVAILABILITY.UNAVAILABLE });
      continue;
    }
    const quantity = Number(item.quantity) || 0;
    perLine.push({ item, demand, quantity });
    demand.forEach((perUnit, productId) => {
      totalDemand.set(productId, (totalDemand.get(productId) || 0) + perUnit * quantity);
    });
  }

  for (const { item, demand, quantity } of perLine) {
    let available = Infinity;
    let short = false;
    demand.forEach((perUnit, productId) => {
      const stock = stockOf(snapshot, productId);
      available = Math.min(available, Math.floor(stock / perUnit));
      if (totalDemand.get(productId) > stock) short = true;
    });
    if (!Number.isFinite(available)) available = quantity; // combo without components: the server decides
    lines.set(item.id, short || available < quantity
      ? { status: AVAILABILITY.INSUFFICIENT, available }
      : { status: AVAILABILITY.OK });
  }

  const idsWith = (status) => [...lines].filter(([, line]) => line.status === status).map(([id]) => id);
  const unavailableIds = idsWith(AVAILABILITY.UNAVAILABLE);
  const insufficientIds = idsWith(AVAILABILITY.INSUFFICIENT);

  return { lines, unavailableIds, insufficientIds, blocking: unavailableIds.length + insufficientIds.length > 0 };
};
