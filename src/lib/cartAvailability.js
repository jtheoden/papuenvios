/**
 * Cart availability: compares the cart (a localStorage copy of catalog rows) with the LIVE catalog.
 *
 * Pure module, no I/O. The snapshot is built by cartAvailabilityService.fetchCartSnapshot:
 *   products: Map<id, { id, is_active, ... }>      combos: Map<id, { id, is_active, items: [{ product_id, quantity }] }>
 *   stock:    Map<productId, number>                available units (active batches that have not expired)
 *   names:    Map<productId, { name_es, name_en }>  optional; labels for the component detail of a combo line
 *   switchedOff: Map<comboId, productId[]>      optional; components the server reports for combos that are off sale
 *   awaitingReactivation: Set<comboId>          optional; combos the system switched off whose products are all back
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

const withName = (component, snapshot) => {
  const name = snapshot.names?.get(component.id);
  return name ? { ...component, name_es: name.name_es, name_en: name.name_en } : component;
};

/**
 * What one unit of the line needs.
 * - { demand }: units of each product, when the line can be bought.
 * - { components }: the components that block a combo (inactive or missing); [] for a plain product or a combo that was
 *   switched off by hand. A combo the system switched off lists the components that caused it; when they are all back
 *   it returns { pendingReactivation: true } (only the admin's reactivation is missing).
 */
const unitDemand = (item, snapshot) => {
  if (!isComboLine(item)) {
    return onSale(snapshot.products?.get(item.id)) ? { demand: new Map([[item.id, 1]]) } : { components: [] };
  }
  const comboRow = snapshot.combos?.get(item.id);
  if (!onSale(comboRow)) {
    // A combo the system switched off because of its components still names them (the server reports components
    // only for those combos); one switched off by hand, or deleted, has none to name.
    const switchedOff = snapshot.switchedOff?.get(item.id) || [];
    if (switchedOff.length === 0 && snapshot.awaitingReactivation?.has(item.id)) {
      // Its products are back: only the admin's reactivation is missing.
      return { components: [], pendingReactivation: true };
    }
    return { components: switchedOff.map((id) => withName({ id, status: 'inactive' }, snapshot)) };
  }

  const demand = new Map();
  const blocked = new Map();
  for (const component of comboRow.items || []) {
    const row = snapshot.products?.get(component.product_id);
    if (!onSale(row)) {
      blocked.set(component.product_id, withName({ id: component.product_id, status: row ? 'inactive' : 'missing' }, snapshot));
    }
    demand.set(component.product_id, (demand.get(component.product_id) || 0) + Number(component.quantity || 1));
  }
  return blocked.size > 0 ? { components: [...blocked.values()] } : { demand };
};

/** Components of a combo line that run short, with the units left and the units the whole cart needs. */
const shortComponents = (demand, totalDemand, snapshot) => {
  const short = [];
  demand.forEach((_, productId) => {
    const available = stockOf(snapshot, productId);
    const needed = totalDemand.get(productId);
    if (needed > available) short.push(withName({ id: productId, status: 'insufficient', available, needed }, snapshot));
  });
  return short;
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
    const { demand, components, pendingReactivation } = unitDemand(item, snapshot);
    if (!demand) {
      lines.set(item.id, components.length > 0
        ? { status: AVAILABILITY.UNAVAILABLE, components }
        : pendingReactivation
          ? { status: AVAILABILITY.UNAVAILABLE, pendingReactivation: true }
          : { status: AVAILABILITY.UNAVAILABLE });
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
    if (!(short || available < quantity)) {
      lines.set(item.id, { status: AVAILABILITY.OK });
      continue;
    }
    const components = isComboLine(item) ? shortComponents(demand, totalDemand, snapshot) : [];
    lines.set(item.id, components.length > 0
      ? { status: AVAILABILITY.INSUFFICIENT, available, components }
      : { status: AVAILABILITY.INSUFFICIENT, available });
  }

  const idsWith = (status) => [...lines].filter(([, line]) => line.status === status).map(([id]) => id);
  const unavailableIds = idsWith(AVAILABILITY.UNAVAILABLE);
  const insufficientIds = idsWith(AVAILABILITY.INSUFFICIENT);

  return { lines, unavailableIds, insufficientIds, blocking: unavailableIds.length + insufficientIds.length > 0 };
};
