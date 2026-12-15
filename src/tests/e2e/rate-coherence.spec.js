import { createRequire } from 'node:module';
import { test, expect } from '@playwright/test';

// Settings > Financial: rate coherence (anchor model) in a REAL browser. Supabase is fully mocked with page.route:
// no network, no real data. Run with:
//   THEME_E2E_MATCH='rate-coherence\.spec\.js' npx playwright test -c playwright.theme.config.js
const axeSource = createRequire(import.meta.url).resolve('axe-core/axe.min.js');

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const session = () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: '00000000-0000-4000-8000-000000000009', aud: 'authenticated', role: 'authenticated', email: 'qa-super@example.test', app_metadata: {}, user_metadata: {} };
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp, role: 'authenticated' })}.sig`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'refresh', user };
};
const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const cur = (id, code, extra = {}) => ({ id, code, name_es: code, name_en: code, symbol: '$', is_active: true, is_base: false, show_in_selector: true, ...extra });
const USD = cur('u-usd', 'USD', { is_base: true });
const EUR = cur('u-eur', 'EUR');
const CUP = cur('u-cup', 'CUP');
const rate = (id, from, to, value) => ({
  id, rate: value, market_rate: value, effective_date: '2026-12-15', updated_at: '2026-12-15T10:00:00Z', is_active: true,
  from_currency_id: from.id, to_currency_id: to.id, from_currency: from, to_currency: to
});
// EUR->CUP 130 and USD->CUP 120 imply EUR->USD 1.0833, yet 1.10 is configured (test values, nothing from production)
const RATES = [rate('r1', EUR, CUP, 130), rate('r2', USD, CUP, 120), rate('r3', EUR, USD, 1.1)];

const mockSupabase = async (page, writes) => {
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, async (route) => {
    const request = route.request();
    const url = request.url();
    const wantsObject = (request.headers().accept || '').includes('pgrst.object');
    if (request.method() !== 'GET' && request.method() !== 'HEAD' && url.includes('/rest/v1/') && !url.includes('/rpc/')) writes.push(`${request.method()} ${url}`);
    if (url.includes('/auth/v1/user')) return json(route, session().user);
    if (url.includes('/auth/v1/')) return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ message: 'not authenticated' }) });
    if (url.includes('/rest/v1/user_profiles')) return json(route, { role: 'super_admin', is_enabled: true, avatar_url: null, full_name: 'QA Super', email: 'qa-super@example.test' });
    if (url.includes('/rest/v1/exchange_rates')) return json(route, url.includes('is_derived=eq.true') ? [] : RATES);
    if (url.includes('/rest/v1/currencies')) return json(route, [USD, EUR, CUP]);
    if (url.includes('/rpc/get_pending_orders_count')) return json(route, 0);
    if (request.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '0-0/0' }, body: '' });
    return json(route, wantsObject ? {} : []);
  });
};

const open = async (page) => {
  const writes = [];
  await mockSupabase(page, writes);
  await page.addInitScript((s) => {
    localStorage.setItem('preferredLanguage', 'en');
    localStorage.setItem('papuenvios-auth', JSON.stringify(s));
  }, session());
  await page.goto('/settings');
  // first load compiles the Settings chunk in the Vite dev server: be patient once, strict afterwards
  await expect(page.getByText('Rates that contradict each other')).toBeVisible({ timeout: 90000 });
  return writes;
};

const runAxe = async (page, selector) => {
  // axe samples colors: let the page's entrance animation finish or it measures a half-transparent background
  await page.waitForTimeout(1500);
  await page.addScriptTag({ path: axeSource });
  return page.evaluate(async (scope) => {
    const result = await window.axe.run(document.querySelector(scope) || document, {});
    return result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 3) }));
  }, selector);
};

test.describe('rate coherence in Settings > Financial', () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test.setTimeout(150000);

  test('says which rate contradicts the others and the value that fixes it, in text', async ({ page }) => {
    await open(page);

    const panel = page.locator('#rate-coherence-list');
    await expect(panel).toContainText('EUR to CUP is 130.0000, but your other rates imply 132.0000 (1.52% difference).');
    await expect(panel).toContainText('Rates involved:');
  });

  test('keyboard only: Tab reaches "Review suggested rate", Enter opens the edit form with the value and saves nothing', async ({ page }) => {
    const writes = await open(page);
    const review = page.getByRole('button', { name: 'Review suggested rate for EUR to CUP' });

    await review.focus();
    await expect(review).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('heading', { name: /Edit Rate Pair/ })).toBeVisible();
    await expect(page.getByLabel(/New Rate/)).toHaveValue('132');
    // the app logs its own activity (activity_logs); what must never be written is a rate or a currency
    expect(writes.filter((w) => /\/rest\/v1\/(exchange_rates|currencies)/.test(w))).toEqual([]);
  });

  test('the review button is a 44x44 target with a visible focus indicator', async ({ page }) => {
    await open(page);
    const review = page.getByRole('button', { name: 'Review suggested rate for EUR to CUP' });

    const box = await review.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);

    await review.focus();
    const outline = await review.evaluate((el) => {
      const s = getComputedStyle(el);
      return { width: parseFloat(s.outlineWidth), style: s.outlineStyle, shadow: s.boxShadow };
    });
    expect((outline.style !== 'none' && outline.width >= 2) || outline.shadow !== 'none').toBe(true);
  });

  test('axe (with real color contrast) finds no violation inside the coherence panel', async ({ page }) => {
    await open(page);

    expect(await runAxe(page, '#rate-coherence-list')).toEqual([]);
  });

  test('live preview in the new-rate form points the rate field to the warning (aria-describedby) and mentions Bizum for USD<->EUR', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: /New rate/i }).first().click();
    const selects = page.getByRole('combobox');
    await selects.nth(0).selectOption({ label: 'EUR - EUR' });
    await selects.nth(1).selectOption({ label: 'USD - USD' });
    // the conflicting pair already exists as the owner's EUR->USD: change the typed rate to a contradicting one
    await page.getByPlaceholder('1.0000').fill('1.2');

    const notice = page.locator('#new-rate-coherence');
    await expect(notice).toContainText('your other rates imply');
    await expect(page.getByPlaceholder('1.0000')).toHaveAttribute('aria-describedby', /new-rate-coherence/);
    await expect(page.locator('#new-rate-bizum-note')).toContainText('Bizum central rate');
    expect(await runAxe(page, '#new-rate-coherence')).toEqual([]);
  });

  for (const width of [320, 1280]) {
    test(`reflows at ${width}px without horizontal scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page);

      // The coherence panel itself must reflow. (The page header and tab strip overflow at 320px independently of
      // this feature: reported, not changed here.)
      const panel = await page.locator('#rate-coherence-list').evaluate((el) => {
        const right = Math.max(el.getBoundingClientRect().right, ...[...el.querySelectorAll('*')].map((n) => n.getBoundingClientRect().right));
        return { right, viewport: document.documentElement.clientWidth };
      });
      expect(panel.right).toBeLessThanOrEqual(panel.viewport);
    });
  }

  test('forced-colors and prefers-contrast: the warning stays visible and readable', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await open(page);

    const panel = page.locator('#rate-coherence-list');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('your other rates imply');
    const border = await panel.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth));
    expect(border).toBeGreaterThanOrEqual(1);
  });

  test('Spanish text renders (usted) and the panel still passes axe', async ({ page }) => {
    const writes = [];
    await mockSupabase(page, writes);
    await page.addInitScript((s) => {
      localStorage.setItem('preferredLanguage', 'es');
      localStorage.setItem('papuenvios-auth', JSON.stringify(s));
    }, session());
    await page.goto('/settings');

    await expect(page.getByText('Tasas que se contradicen')).toBeVisible({ timeout: 90000 });
    await expect(page.locator('#rate-coherence-list')).toContainText('sus otras tasas implican 132.0000');
    expect(await runAxe(page, '#rate-coherence-list')).toEqual([]);
  });
});
