import { describe, expect, it } from 'vitest';
import { getHelpSectionsForRole } from '@/lib/helpContent';

const entries = role => getHelpSectionsForRole(role).flatMap(section => section.entries);
const find = (role, id) => entries(role).find(entry => entry.id === id);

describe('help: derived exchange rates and rate coherence', () => {
  it.each(['settings-derived-rates', 'settings-rate-coherence'])('documents %s in ES and EN for super admins only', id => {
    const entry = find('super_admin', id);
    expect(entry).toBeDefined();
    expect(entry.question.es.length).toBeGreaterThan(10);
    expect(entry.question.en.length).toBeGreaterThan(10);
    expect(entry.answer.es.length).toBeGreaterThan(80);
    expect(entry.answer.en.length).toBeGreaterThan(80);
    expect(find('admin', id)).toBeUndefined();
  });

  it('explains what the admin must do, not only what the system does', () => {
    expect(find('super_admin', 'settings-derived-rates').answer.es).toMatch(/derivad/i);
    expect(find('super_admin', 'settings-rate-coherence').answer.en).toMatch(/suggest/i);
  });
});
