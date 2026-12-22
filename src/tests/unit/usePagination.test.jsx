import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key, vars) => (vars ? `${key} ${JSON.stringify(vars)}` : key) }) }));

import { usePagination } from '@/hooks/usePagination';
import PaginationBar from '@/components/tables/PaginationBar';

const items = Array.from({ length: 25 }, (_, i) => i + 1);

describe('usePagination', () => {
  it('returns the first page and the totals', () => {
    const { result } = renderHook(() => usePagination(items, 10));
    expect(result.current.pageItems).toEqual(items.slice(0, 10));
    expect(result.current).toMatchObject({ page: 1, totalPages: 3, total: 25, from: 1, to: 10, needsPaging: true });
  });

  it('moves between pages and clamps at both ends', () => {
    const { result } = renderHook(() => usePagination(items, 10));
    act(() => result.current.setPage(3));
    expect(result.current.pageItems).toEqual([21, 22, 23, 24, 25]);
    expect(result.current).toMatchObject({ from: 21, to: 25 });
    act(() => result.current.setPage(99));
    expect(result.current.page).toBe(3);
    act(() => result.current.setPage(-4));
    expect(result.current.page).toBe(1);
  });

  it('does not need paging when everything fits, and handles empty or missing lists', () => {
    expect(renderHook(() => usePagination([1, 2, 3], 10)).result.current).toMatchObject({ needsPaging: false, totalPages: 1 });
    expect(renderHook(() => usePagination([], 10)).result.current).toMatchObject({ pageItems: [], total: 0, from: 0, to: 0, totalPages: 1 });
    expect(renderHook(() => usePagination(undefined, 10)).result.current.pageItems).toEqual([]);
  });

  it('steps back when the list shrinks below the current page (a row was removed)', () => {
    const { result, rerender } = renderHook(({ list }) => usePagination(list, 10), { initialProps: { list: items } });
    act(() => result.current.setPage(3));
    rerender({ list: items.slice(0, 20) });
    expect(result.current.page).toBe(2);
    expect(result.current.pageItems).toEqual(items.slice(10, 20));
  });

  it('does not jump back to an old page when the list shrinks and then grows again', () => {
    const { result, rerender } = renderHook(({ list }) => usePagination(list, 10), { initialProps: { list: items } });
    act(() => result.current.setPage(3));
    rerender({ list: items.slice(0, 20) });
    expect(result.current.page).toBe(2);
    rerender({ list: items });
    expect(result.current.page).toBe(2);
  });

  it('goes back to page 1 when the reset key changes (a filter changed)', () => {
    const { result, rerender } = renderHook(({ key }) => usePagination(items, 10, key), { initialProps: { key: 'a' } });
    act(() => result.current.setPage(2));
    rerender({ key: 'b' });
    expect(result.current.page).toBe(1);
  });
});

describe('PaginationBar', () => {
  const bar = (overrides = {}) => ({ page: 2, totalPages: 3, total: 25, from: 11, to: 20, setPage: vi.fn(), needsPaging: true, ...overrides });

  it('renders nothing when everything fits on one page', () => {
    const { container } = render(<PaginationBar pagination={bar({ needsPaging: false })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the range and the current page, and labels the navigation', () => {
    render(<PaginationBar pagination={bar()} label="Movimientos" />);
    expect(screen.getByRole('navigation', { name: 'Movimientos' })).toBeInTheDocument();
    expect(screen.getByText(/common\.pagination\.range/)).toHaveTextContent('"from":11,"to":20,"total":25');
    expect(screen.getByText(/common\.pagination\.page/)).toBeInTheDocument();
  });

  it('goes to the previous and next page and marks the current one for assistive tech', () => {
    const pagination = bar();
    render(<PaginationBar pagination={pagination} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.pagination.previous' }));
    expect(pagination.setPage).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'common.pagination.next' }));
    expect(pagination.setPage).toHaveBeenCalledWith(3);
    expect(screen.getByText(/common\.pagination\.page/)).toHaveAttribute('aria-live', 'polite');
  });

  it('disables previous on the first page and next on the last', () => {
    const { rerender } = render(<PaginationBar pagination={bar({ page: 1 })} />);
    expect(screen.getByRole('button', { name: 'common.pagination.previous' })).toHaveAttribute('aria-disabled', 'true');
    rerender(<PaginationBar pagination={bar({ page: 3 })} />);
    expect(screen.getByRole('button', { name: 'common.pagination.next' })).toHaveAttribute('aria-disabled', 'true');
  });
});
