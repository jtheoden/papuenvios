import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key) => key, language: 'es' }) }));
vi.mock('@/components/ui/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/lib/testimonialService', () => ({ toggleTestimonialVisibility: vi.fn(), toggleTestimonialVerification: vi.fn() }));

import VendorManagementTab from '@/components/vendor/VendorManagementTab';

const testimonials = Array.from({ length: 23 }, (_, i) => ({
  id: `t${i + 1}`, user_name: `Autor ${i + 1}`, comment: `Comentario ${i + 1}`, is_visible: true, is_verified: false, rating: 5
}));

describe('VendorManagementTab testimonials pagination', () => {
  it('lists 10 testimonials per page and moves to the next ones', () => {
    render(<VendorManagementTab testimonials={testimonials} onTestimonialsRefresh={vi.fn()} />);
    expect(screen.getByText('Autor 1')).toBeInTheDocument();
    expect(screen.getByText('Autor 10')).toBeInTheDocument();
    expect(screen.queryByText('Autor 11')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'common.pagination.next' }));
    expect(screen.getByText('Autor 11')).toBeInTheDocument();
    expect(screen.queryByText('Autor 1')).toBeNull();
  });

  it('shows no pagination for a short list', () => {
    render(<VendorManagementTab testimonials={testimonials.slice(0, 3)} onTestimonialsRefresh={vi.fn()} />);
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});
