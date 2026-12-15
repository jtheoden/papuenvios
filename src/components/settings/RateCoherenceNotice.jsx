import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

const formatRate = (value) => (value >= 1 ? value.toFixed(4) : value.toFixed(6));

/**
 * Says in TEXT which configured rate contradicts the others, what value would restore coherence and why that rate
 * (anchor model). Presentational: the list uses it with a "review" action, the forms use it as a live preview that
 * the rate field points to with aria-describedby. Never relies on color alone.
 */
const RateCoherenceNotice = ({ conflicts, t, baseCode, id, title, onReview }) => {
  if (!conflicts?.length) return null;

  return (
    <div id={id} className="rounded-lg border-2 border-amber-700 bg-amber-50 p-3 text-sm text-amber-950">
      {title && (
        <p className="mb-2 flex items-center gap-2 font-semibold">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {title}
        </p>
      )}
      <ul className="space-y-3">
        {conflicts.map((conflict) => {
          const { adjustable } = conflict;
          const pairs = conflict.edges.map((edge) => `${edge.fromCode}→${edge.toCode} ${formatRate(edge.rate)}`).join(', ');
          return (
            <li key={conflict.edges.map((edge) => edge.id).sort().join('|')}>
              <p>
                {t('settings.financial.coherence.conflict', {
                  from: adjustable.fromCode,
                  to: adjustable.toCode,
                  current: formatRate(conflict.currentRate),
                  suggested: formatRate(conflict.suggestedRate),
                  deviation: Math.abs(conflict.deviationPct).toFixed(2)
                })}
              </p>
              <p>{t('settings.financial.coherence.involved', { pairs })}</p>
              {conflict.anchored && <p>{t('settings.financial.coherence.anchored', { base: baseCode })}</p>}
              {conflict.ambiguous && <p>{t('settings.financial.coherence.ambiguous', { base: baseCode })}</p>}
              {onReview && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 min-h-[44px]"
                  aria-label={t('settings.financial.coherence.reviewAria', { from: adjustable.fromCode, to: adjustable.toCode })}
                  onClick={() => onReview(conflict)}
                >
                  {t('settings.financial.coherence.review')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default RateCoherenceNotice;
