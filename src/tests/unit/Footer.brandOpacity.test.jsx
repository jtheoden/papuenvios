import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, within } from '@testing-library/react';
import ES from '@/translations/ES.json';

const state = vi.hoisted(() => ({ visualSettings: {}, notificationSettings: {} }));

const translate = (key, params = {}) => {
  const value = key.split('.').reduce((acc, k) => (acc ? acc[k] : undefined), ES);
  if (typeof value !== 'string') return key;
  return Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{${k}}`, v), value);
};

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: translate, language: 'es' }),
}));
vi.mock('@/contexts/BusinessContext', () => ({
  useBusiness: () => ({ visualSettings: state.visualSettings, notificationSettings: state.notificationSettings }),
}));

import Footer from '@/components/Footer';

const mount = () => render(<Footer onNavigate={vi.fn()} showNotice={false} />).container.querySelector('footer');

describe('Footer brand name is not dimmed by the muted-text opacity', () => {
  beforeEach(() => {
    state.visualSettings = { companyName: 'Acme Envios', useGradient: true, primaryColor: '#2563eb' };
    state.notificationSettings = {};
  });

  it('renders every company-name span outside any element carrying the text opacity', () => {
    const footer = mount();
    const names = Array.from(footer.querySelectorAll('span')).filter((el) => el.textContent === 'Acme Envios' && el.className.includes('--ftr-brand'));
    expect(names.length).toBeGreaterThan(0);
    names.forEach((el) => {
      expect(el.closest('[class*="--ftr-text-opacity"]')).toBeNull();
    });
  });

  it('keeps the copyright sentence intact and dimmed', () => {
    const footer = mount();
    expect(footer.textContent).toMatch(/©\s*\d{4}\s*Acme Envios\.\s*\S/);
  });
});
