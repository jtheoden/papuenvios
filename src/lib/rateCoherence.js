/**
 * Anchor model for exchange-rate coherence (pure rules, no I/O, nothing is written here).
 *
 * The owner configures rates by hand and two of them can contradict a third: EUR->CUP 130 and USD->CUP 120 imply
 * EUR->USD 1.0833, yet 1.10 is configured. The base currency's rates are the ANCHORS: the rate to adjust is the one
 * that does not touch the base currency. Derived and inactive rows are ignored (the database recomputes derived ones).
 *
 * Both directions of a pair collapse to ONE edge, the same canonical row the database derivation uses: the direction
 * >= 1 (it keeps the most significant digits of a 6-decimal column), otherwise the first row.
 */

// Differences below this are rounding noise (a 6-decimal inverse is off by up to ~0.05%).
export const COHERENCE_TOLERANCE = 0.005;

const MAX_HOPS = 6;
const CHANGE_ID = '__change__';

const isOwnerRow = (row) => row.is_active !== false && !row.is_derived && Number(row.rate) > 0;

/** One edge per unordered pair, oriented as stored. */
const buildEdges = (rates, codeById) => {
  const byPair = new Map();
  rates.filter(isOwnerRow).forEach((row) => {
    const { from_currency_id: from, to_currency_id: to } = row;
    if (!codeById.has(from) || !codeById.has(to) || from === to) return;
    const key = [from, to].sort().join('|');
    const rate = Number(row.rate);
    const current = byPair.get(key);
    if (!current || (rate >= 1 && current.rate < 1)) {
      byPair.set(key, { id: row.id, from, to, rate });
    }
  });
  return [...byPair.values()].map((e) => ({
    ...e,
    fromCode: codeById.get(e.from),
    toCode: codeById.get(e.to)
  }));
};

/** Every simple path from `from` to `to` over `edges` as a list of [edge, forward] steps (forward = stored direction). */
const simplePaths = (edges, from, to) => {
  const found = [];
  const walk = (node, visited, steps) => {
    if (node === to) {
      found.push(steps);
      return;
    }
    if (steps.length >= MAX_HOPS) return;
    edges.forEach((edge) => {
      const forward = edge.from === node;
      if (!forward && edge.to !== node) return;
      const next = forward ? edge.to : edge.from;
      if (visited.has(next)) return;
      walk(next, new Set(visited).add(next), [...steps, [edge, forward]]);
    });
  };
  walk(from, new Set([from]), []);
  return found;
};

const pathRate = (steps) => steps.reduce((acc, [edge, forward]) => acc * (forward ? edge.rate : 1 / edge.rate), 1);
const pathKey = (steps) => steps.map(([edge, forward]) => `${forward ? edge.fromCode : edge.toCode}>${forward ? edge.toCode : edge.fromCode}`).join(',');

/** Shortest alternative path (fewest hops, then code order: deterministic). */
const shortestPath = (edges, from, to) =>
  simplePaths(edges, from, to).sort((a, b) => a.length - b.length || pathKey(a).localeCompare(pathKey(b)))[0];

const toEdgeInfo = (edge) => ({
  id: edge.id,
  fromCurrencyId: edge.from,
  toCurrencyId: edge.to,
  fromCode: edge.fromCode,
  toCode: edge.toCode,
  rate: edge.rate
});

const describeConflict = (cycleEdges, baseId) => {
  const touchesBase = (edge) => edge.from === baseId || edge.to === baseId;
  const cycleTouchesBase = cycleEdges.some(touchesBase);
  const candidates = (cycleTouchesBase ? cycleEdges.filter((edge) => !touchesBase(edge)) : cycleEdges)
    .slice()
    .sort((a, b) => `${a.fromCode}>${a.toCode}`.localeCompare(`${b.fromCode}>${b.toCode}`));
  const adjustable = candidates[0];
  const rest = shortestPath(cycleEdges.filter((edge) => edge !== adjustable), adjustable.from, adjustable.to);
  const suggestedRate = pathRate(rest);
  return {
    edges: cycleEdges.map(toEdgeInfo),
    adjustable: toEdgeInfo(adjustable),
    currentRate: adjustable.rate,
    suggestedRate,
    deviationPct: (adjustable.rate / suggestedRate - 1) * 100,
    anchored: false,
    // No anchor to trust (no rate of the cycle touches the base) or several candidates: the owner decides.
    ambiguous: !cycleTouchesBase || candidates.length > 1
  };
};

/**
 * Contradictions among the owner's configured rates, one per cycle, with the rate to adjust and the value that
 * would restore coherence.
 */
export const findRateConflicts = ({ rates = [], currencies = [], tolerance = COHERENCE_TOLERANCE } = {}) => {
  const codeById = new Map(currencies.map((c) => [c.id, c.code]));
  const baseId = currencies.find((c) => c.is_base)?.id;
  const edges = buildEdges(rates, codeById);

  const seen = new Set();
  const conflicts = [];
  edges.forEach((edge) => {
    const alternative = shortestPath(edges.filter((other) => other !== edge), edge.from, edge.to);
    if (!alternative) return;
    const implied = pathRate(alternative);
    if (Math.abs(edge.rate / implied - 1) <= tolerance) return;

    const cycleEdges = [edge, ...alternative.map(([e]) => e)];
    const key = cycleEdges.map((e) => e.id).sort().join('|');
    if (seen.has(key)) return;
    seen.add(key);
    conflicts.push(describeConflict(cycleEdges, baseId));
  });
  return conflicts;
};

/**
 * What would contradict if `change` were saved: the pair's existing rows (both directions) are replaced by the new
 * rate, and only the contradictions that involve it are reported. `anchored` means the typed value is the one that
 * does not touch the base, so the anchors win and the suggestion is to correct what was typed.
 */
export const previewRateChange = ({ rates = [], currencies = [], change, tolerance = COHERENCE_TOLERANCE }) => {
  const { fromCurrencyId, toCurrencyId, rate } = change;
  const others = rates.filter((row) => !(
    (row.from_currency_id === fromCurrencyId && row.to_currency_id === toCurrencyId)
    || (row.from_currency_id === toCurrencyId && row.to_currency_id === fromCurrencyId)
  ));
  const withChange = [
    ...others,
    { id: CHANGE_ID, from_currency_id: fromCurrencyId, to_currency_id: toCurrencyId, rate: Number(rate), is_active: true, is_derived: false }
  ];
  return findRateConflicts({ rates: withChange, currencies, tolerance })
    .filter((conflict) => conflict.edges.some((edge) => edge.id === CHANGE_ID))
    .map((conflict) => ({ ...conflict, anchored: conflict.adjustable.id === CHANGE_ID }));
};
