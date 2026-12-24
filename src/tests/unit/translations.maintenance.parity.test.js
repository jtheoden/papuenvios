import { describe, it, expect } from 'vitest';
import ES from '@/translations/ES.json';
import EN from '@/translations/EN.json';

const flatten = (obj, prefix = '') =>
  Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]]));

describe('maintenance translations', () => {
  const es = Object.fromEntries(flatten(ES.maintenance));
  const en = Object.fromEntries(flatten(EN.maintenance));

  it('ES and EN define exactly the same keys, all non-empty', () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
    for (const v of [...Object.values(es), ...Object.values(en)]) expect(String(v).trim().length).toBeGreaterThan(0);
  });

  it('keeps the same placeholders in both languages', () => {
    const tokens = (s) => (String(s).match(/\{[a-z]+\}/g) || []).sort().join(',');
    for (const key of Object.keys(es)) expect(tokens(es[key]), key).toBe(tokens(en[key]));
  });

  it('Spanish copy is neutral (no voseo)', () => {
    expect(Object.values(es).join(' ')).not.toMatch(/\b(tenés|podés|querés|hacé|escribí|elegí|activá|indicá|intentá|volvé)\b/i);
  });
});
