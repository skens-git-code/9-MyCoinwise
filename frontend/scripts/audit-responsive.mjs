/** Read-only responsive smoke audit with isolated, mocked financial data.
 * Run against a local Vite server: AUDIT_BASE_URL=http://127.0.0.1:5173
 * Optionally set CHROME_PATH and AUDIT_OUTPUT_DIR.
 */
import process from 'node:process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const base = process.env.AUDIT_BASE_URL || 'http://127.0.0.1:5173';
const output = process.env.AUDIT_OUTPUT_DIR || '/tmp/mycoinwise-responsive-audit';
const appRoutes = ['/transactions', '/calendar', '/accounts', '/budgets', '/goals', '/subscriptions', '/wealth', '/analytics', '/cashflow', '/calculator', '/tax', '/reports', '/settings', '/about'];
const publicRoutes = ['/welcome', '/login', '/register', '/forgot-password', '/reset-password', '/verify-email', '/terms', '/privacy', '/404'];
const selectedRoutes = process.env.AUDIT_ROUTES?.split(',').map(value => value.trim()).filter(Boolean);
const viewports = [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }];
const user = { id: 'audit-user', _id: 'audit-user', username: 'Audit User', currency: 'INR' };
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const records = [];
try {
  for (const theme of ['light', 'amoled']) {
    for (const authenticated of (process.env.AUDIT_AUTH_ONLY === '1' ? [true] : [true, false])) {
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      await context.addInitScript(({ themeName, signedIn, profile }) => {
        localStorage.setItem('cookie_consent', 'rejected');
        localStorage.setItem('mcw-onboarding-completed', 'true');
        localStorage.setItem('mcw-theme', themeName);
        if (signedIn) {
          localStorage.setItem('mcw-token', 'audit-token');
          localStorage.setItem('mcw-user', JSON.stringify(profile));
        }
      }, { themeName: theme, signedIn: authenticated, profile: user });
      await context.route('**/api/**', (route) => {
        const url = route.request().url();
        let data = [];
        if (url.includes('/auth/me')) data = user;
        if (url.includes('/subscriptions/')) {
          const date = new Date();
          date.setDate(date.getDate() + 9);
          data = [{ id: 'audit-sub', name: 'YouTube Premium', amount: 199, currency: 'INR', cycle: 'monthly', next_billing_date: date.toISOString().slice(0, 10), is_active: true }];
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      });
      const page = await context.newPage();
      let errors = [];
      page.on('pageerror', error => errors.push(error.message));
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        for (const route of (authenticated ? appRoutes : publicRoutes).filter(item => !selectedRoutes || selectedRoutes.includes(item))) {
          const record = { route, theme, ...viewport, authenticated };
          try {
            await page.goto(`${base}${route}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await page.waitForTimeout(450);
            Object.assign(record, await page.evaluate(() => ({
              actualRoute: location.pathname,
              themeApplied: document.documentElement.dataset.theme,
              horizontalOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
              visibleHeadings: [...document.querySelectorAll('h1, h2')].filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden').map(el => el.textContent.trim()).slice(0, 5),
              bodyTextLength: document.body.innerText.length,
              headerGeometry: (() => {
                const header = document.querySelector('.mcw-page-heading');
                if (!header) return null;
                const bounds = header.getBoundingClientRect();
                const children = [...header.querySelectorAll('.mcw-page-heading__title, .mcw-page-heading__badge, .mcw-page-heading__actions button')]
                  .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
                return { outsideHeader: children.filter(el => {
                  const rect = el.getBoundingClientRect();
                  return rect.left < bounds.left - 1 || rect.right > bounds.right + 1;
                }).length };
              })(),
              chargeWidths: (() => {
                const list = document.querySelector('.subscription-charges__list');
                if (!list) return null;
                const width = list.getBoundingClientRect().width;
                return [...list.querySelectorAll('.subscription-charge')].map(row => Math.round((width - row.getBoundingClientRect().width) * 100) / 100);
              })(),
            })));
            if (viewport.width === 390) {
              const name = `${authenticated ? 'app' : 'public'}-${theme}-${route.slice(1) || 'home'}.png`;
              await page.screenshot({ path: path.join(output, name), animations: 'disabled' });
              record.screenshot = name;
            }
          } catch (error) { record.error = error.message; }
          record.pageErrors = errors;
          errors = [];
          records.push(record);
          console.log(JSON.stringify(record));
        }
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  await writeFile(path.join(output, 'matrix.json'), JSON.stringify(records, null, 2));
}
const failures = records.filter(record => record.error || record.pageErrors.length || record.horizontalOverflow > 0 || record.headerGeometry?.outsideHeader > 0 || record.chargeWidths?.some(delta => Math.abs(delta) > 1) || !record.bodyTextLength);
console.log(`Audited ${records.length} route/viewport/theme combinations; ${failures.length} smoke-check failures.`);
if (failures.length) process.exitCode = 1;
