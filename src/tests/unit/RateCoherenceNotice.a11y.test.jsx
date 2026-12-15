/**
 * The coherence notice says everything in text (never color alone), exposes the review action with an accessible name
 * unique per conflict and passes axe. jsdom cannot compute color contrast, so that rule is NOT covered here.
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import axe from 'axe-core';
import RateCoherenceNotice from '@/components/settings/RateCoherenceNotice';
import { findRateConflicts } from '@/lib/rateCoherence';
import EN from '@/translations/EN.json';

const t = (key, params = {}) => {
  const text = key.split('.').reduce((node, part) => node?.[part], EN) ?? key;
  return text.replace(/\{(\w+)\}/g, (_m, name) => String(params[name]));
};
const currencies = [
  { id: 'usd', code: 'USD', is_base: true, is_active: true },
  { id: 'eur', code: 'EUR', is_active: true },
  { id: 'cup', code: 'CUP', is_active: true }
];
const row = (id, from, to, rate) => ({ id, from_currency_id: from, to_currency_id: to, rate, is_active: true, is_derived: false });
const conflicts = findRateConflicts({ rates: [row('1', 'eur', 'cup', 130), row('2', 'usd', 'cup', 120), row('3', 'eur', 'usd', 1.1)], currencies });

describe('RateCoherenceNotice', () => {
  it('renders nothing without conflicts', () => {
    const { container } = render(<RateCoherenceNotice conflicts={[]} t={t} baseCode="USD" id="x" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('has no axe violations (contrast aside) with title and review action', async () => {
    const { container } = render(
      <main><RateCoherenceNotice conflicts={conflicts} t={t} baseCode="USD" id="x" title="Rates that contradict each other" onReview={() => {}} /></main>
    );

    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });

    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('names the involved rates and the reason in text, and calls onReview with the conflict', () => {
    const onReview = vi.fn();
    render(<RateCoherenceNotice conflicts={conflicts} t={t} baseCode="USD" id="x" onReview={onReview} />);

    expect(screen.getByText(/Rates involved: .*EUR→CUP 130\.0000/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review suggested rate for EUR to CUP' }));
    expect(onReview).toHaveBeenCalledWith(conflicts[0]);
  });
});
