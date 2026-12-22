import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';

/** Previous/next bar for a `usePagination` result. Renders nothing when everything fits on one page. */
const PaginationBar = ({ pagination, label }) => {
  const { t } = useLanguage();
  const { page, totalPages, total, from, to, setPage, needsPaging } = pagination;
  if (!needsPaging) return null;

  return (
    <nav aria-label={label || t('common.pagination.label')} className="mt-4 flex flex-col items-center gap-3 sm:flex-row sm:justify-between">
      <p className="text-sm text-gray-600">{t('common.pagination.range', { from, to, total })}</p>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" className="min-h-[44px] min-w-[44px] aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={() => setPage(page - 1)} aria-disabled={page <= 1} aria-label={t('common.pagination.previous')}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
        <span className="min-w-[5rem] text-center text-sm" aria-live="polite" aria-atomic="true">{t('common.pagination.page', { page, total: totalPages })}</span>
        <Button variant="outline" size="sm" className="min-h-[44px] min-w-[44px] aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={() => setPage(page + 1)} aria-disabled={page >= totalPages} aria-label={t('common.pagination.next')}>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
};

export default PaginationBar;
