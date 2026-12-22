import { useEffect, useMemo, useState } from 'react';

/**
 * Client-side pagination of an already loaded list. The page is clamped to the list, so removing the last
 * row of the last page steps back instead of showing an empty page. Pass `resetKey` (a filter or search value)
 * to go back to page 1 when it changes.
 */
export const usePagination = (list, pageSize = 10, resetKey = '') => {
  const [requested, setRequested] = useState(1);
  const items = list || [];
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, requested), totalPages);

  useEffect(() => { setRequested(1); }, [resetKey]);
  // Keep the requested page equal to the clamped one, so a list that shrinks and grows again does not jump back.
  useEffect(() => { if (requested !== page) setRequested(page); }, [requested, page]);

  const pageItems = useMemo(() => items.slice((page - 1) * pageSize, page * pageSize), [items, page, pageSize]);

  return {
    page,
    totalPages,
    total,
    pageItems,
    from: total === 0 ? 0 : (page - 1) * pageSize + 1,
    to: Math.min(page * pageSize, total),
    needsPaging: total > pageSize,
    setPage: (next) => setRequested(Math.min(Math.max(1, next), totalPages)),
  };
};
