/**
 * Anchor model for exchange-rate coherence (pure rules; no I/O).
 *
 * The owner configures rates by hand. Some of them can contradict each other (EUR->CUP 130 and USD->CUP 120 imply
 * EUR->USD 1.0833, yet 1.10 is configured). The base currency's rates are the ANCHORS: the rate to adjust is the one
 * that does not touch the base currency. Nothing is written here: these functions only say what is wrong and what
 * value would restore coherence, so the administrator can decide in a preview.
 */
import { describe, it, expect } from 'vitest';
import { findRateConflicts, previewRateChange, COHERENCE_TOLERANCE } from '@/lib/rateCoherence';

const currencies = [
  { id: 'usd', code: 'USD', is_base: true, is_active: true },
  { id: 'eur', code: 'EUR', is_active: true },
  { id: 'cup', code: 'CUP', is_active: true },
  { id: 'mlc', code: 'MLC', is_active: true }
];
const row = (id, from, to, rate, extra = {}) => ({
  id, from_currency_id: from, to_currency_id: to, rate, is_active: true, is_derived: false, ...extra
});

describe('findRateConflicts', () => {
  it('reports nothing when the configured rates agree', () => {
    const rates = [row('1', 'eur', 'cup', 130), row('2', 'usd', 'cup', 120), row('3', 'eur', 'usd', 130 / 120)];
    expect(findRateConflicts({ rates, currencies })).toEqual([]);
  });

  it('reports nothing when there is no second path (a tree cannot contradict itself)', () => {
    const rates = [row('1', 'eur', 'cup', 130), row('2', 'usd', 'cup', 120)];
    expect(findRateConflicts({ rates, currencies })).toEqual([]);
  });

  it('finds the contradiction and suggests adjusting the rate that does not touch the base', () => {
    const rates = [row('1', 'eur', 'cup', 130), row('2', 'usd', 'cup', 120), row('3', 'eur', 'usd', 1.1)];

    const conflicts = findRateConflicts({ rates, currencies });

    expect(conflicts).toHaveLength(1);
    const [c] = conflicts;
    expect(c.adjustable).toMatchObject({ fromCurrencyId: 'eur', toCurrencyId: 'cup', fromCode: 'EUR', toCode: 'CUP' });
    expect(c.currentRate).toBe(130);
    expect(c.suggestedRate).toBeCloseTo(132, 6); // 1.10 x 120
    expect(c.deviationPct).toBeCloseTo((130 / 132 - 1) * 100, 4);
    expect(c.anchored).toBe(false);
    expect(c.edges.map((e) => `${e.fromCode}>${e.toCode}`).sort()).toEqual(['EUR>CUP', 'EUR>USD', 'USD>CUP']);
  });

  it('reads a rate configured in the opposite direction (CUP->EUR = 1/130) the same way', () => {
    const rates = [row('1', 'cup', 'eur', 1 / 130), row('2', 'usd', 'cup', 120), row('3', 'eur', 'usd', 1.1)];

    const [c] = findRateConflicts({ rates, currencies });

    expect(c.adjustable).toMatchObject({ fromCode: 'CUP', toCode: 'EUR' });
    expect(c.suggestedRate).toBeCloseTo(1 / 132, 8);
  });

  it('ignores differences below the tolerance (rounding, a 6-decimal inverse)', () => {
    expect(COHERENCE_TOLERANCE).toBe(0.005);
    const rates = [row('1', 'eur', 'cup', 130), row('2', 'usd', 'cup', 120), row('3', 'eur', 'usd', 1.0833 * 1.003)];
    expect(findRateConflicts({ rates, currencies })).toEqual([]);
  });

  it('never counts derived or inactive rows (the database recomputes derived rows)', () => {
    const rates = [
      row('1', 'eur', 'cup', 130),
      row('2', 'usd', 'cup', 120),
      row('3', 'eur', 'usd', 1.5, { is_derived: true }),
      row('4', 'eur', 'usd', 1.9, { is_active: false })
    ];
    expect(findRateConflicts({ rates, currencies })).toEqual([]);
  });

  it('uses the shortest alternative path and still names a single conflict per cycle', () => {
    const rates = [
      row('1', 'mlc', 'usd', 1),
      row('2', 'eur', 'cup', 130),
      row('3', 'usd', 'cup', 120),
      row('4', 'eur', 'usd', 1.1)
    ];
    expect(findRateConflicts({ rates, currencies })).toHaveLength(1);
  });

  it('flags an ambiguous suggestion when no rate of the cycle touches the base (no anchor to trust)', () => {
    const noBase = currencies.map((c) => ({ ...c, is_base: false }));
    const rates = [row('1', 'eur', 'cup', 130), row('2', 'usd', 'cup', 120), row('3', 'eur', 'usd', 1.1)];

    const [c] = findRateConflicts({ rates, currencies: noBase });

    expect(c.ambiguous).toBe(true);
    expect(c.adjustable).toBeTruthy();
  });
});

describe('previewRateChange', () => {
  const rates = [row('1', 'eur', 'cup', 130), row('2', 'usd', 'cup', 120)];

  it('previews a new anchor-side rate: the other rate is the one to adjust', () => {
    const conflicts = previewRateChange({ rates, currencies, change: { fromCurrencyId: 'eur', toCurrencyId: 'usd', rate: 1.1 } });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].adjustable).toMatchObject({ fromCode: 'EUR', toCode: 'CUP' });
    expect(conflicts[0].suggestedRate).toBeCloseTo(132, 6);
  });

  it('says nothing when the new rate agrees with the rest', () => {
    const conflicts = previewRateChange({ rates, currencies, change: { fromCurrencyId: 'eur', toCurrencyId: 'usd', rate: 130 / 120 } });
    expect(conflicts).toEqual([]);
  });

  it('replaces the existing rate of the pair instead of adding a second one (editing)', () => {
    const all = [...rates, row('3', 'eur', 'usd', 130 / 120)];

    const conflicts = previewRateChange({ rates: all, currencies, change: { fromCurrencyId: 'eur', toCurrencyId: 'usd', rate: 1.1 } });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].edges.filter((e) => e.fromCode === 'EUR' && e.toCode === 'USD')).toHaveLength(1);
  });

  it('when the edited rate is the one that does not touch the base, the anchors win: it suggests correcting the typed value', () => {
    const all = [row('1', 'usd', 'cup', 120), row('2', 'usd', 'eur', 0.92)];

    const conflicts = previewRateChange({ rates: all, currencies, change: { fromCurrencyId: 'eur', toCurrencyId: 'cup', rate: 140 } });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].anchored).toBe(true);
    expect(conflicts[0].adjustable).toMatchObject({ fromCode: 'EUR', toCode: 'CUP' });
    expect(conflicts[0].currentRate).toBe(140);
    expect(conflicts[0].suggestedRate).toBeCloseTo(120 / 0.92, 5);
  });

  it('only reports contradictions that involve the changed pair, not older unrelated ones', () => {
    const all = [
      row('1', 'usd', 'cup', 120),
      row('2', 'usd', 'mlc', 1),
      row('3', 'mlc', 'cup', 150), // an existing, unrelated contradiction (1 x 120 vs 150)
      row('4', 'eur', 'cup', 130)
    ];

    const conflicts = previewRateChange({ rates: all, currencies, change: { fromCurrencyId: 'eur', toCurrencyId: 'usd', rate: 130 / 120 } });

    expect(conflicts).toEqual([]);
  });
});
