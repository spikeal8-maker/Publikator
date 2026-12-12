import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const source = await readFile(new URL('../public/max-story-handoff.js', import.meta.url), 'utf8');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport: { width: 360, height: 720 } });
  const calls = [];
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === 'https://fixture.invalid/') return route.fulfill({ contentType: 'text/html',
      body: '<main></main><script type="module">import { mountMaxStoryHelp } from "/help.js"; window.mount = mountMaxStoryHelp;</script>' });
    if (url === 'https://fixture.invalid/help.js') return route.fulfill({ contentType: 'text/javascript', body: source });
    calls.push(url);
    return route.abort();
  });
  await page.goto('https://fixture.invalid/');
  await page.evaluate(() => {
    const post = Object.freeze({ publication_kind: 'FEED', status: 'PARTIAL', body: 'Первая строка\nЕщё текст' });
    const target = { enabled: 1, platform: 'max', state: 'PUBLISHED', account_name: 'Первый канал',
      external_id: 'private-mid', published_at: '2026-12-12T19:36:03Z', external_url: null };
    function render(data, changes = {}) {
      const row = document.createElement('section');
      window.mount(row, Object.freeze({ ...post, ...changes }), Object.freeze({ ...target, ...data }));
      document.querySelector('main').append(row);
    }
    render({});
    render({ account_name: 'Второй канал', external_url: 'https://max.ru/example/XX_1-b' });
    render({ external_url: 'https://max.ru.evil.invalid/x/y', override_text: '<img src=x> своя версия' });
    render({ external_url: 'javascript:alert(1)', published_at: null }, { body: '' });
    for (const data of [{ state: 'FAILED' }, { state: 'UNKNOWN' }, { state: 'SCHEDULED' },
      { platform: 'vk' }, { platform: 'telegram' }, { enabled: 0 }, { external_id: null }]) render(data);
    render({}, { publication_kind: 'STORY' });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
  });
  const panels = page.locator('details');
  assert.equal(await panels.count(), 4);
  for (const summary of await page.locator('summary').all()) await summary.click();
  const first = panels.nth(0);
  assert.match(await first.innerText(), /Первый канал.*22:36/);
  assert.match(await first.innerText(), /Android.*Поделиться.*Репост в историю/);
  assert.equal(await page.locator('a').count(), 1);
  assert.equal(await panels.nth(1).locator('a').getAttribute('href'), 'https://max.ru/example/XX_1-b');
  assert.equal(await page.locator('img').count(), 0);
  assert.equal(await page.locator('button').count(), 2);
  await first.locator('button').click();
  assert.equal(await page.evaluate(() => window.copied), 'Первая строка');
  await panels.nth(2).locator('button').click();
  assert.equal(await page.evaluate(() => window.copied), '<img src=x> своя версия');
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('disabled'); }; });
  await first.locator('button').click();
  assert.match(await first.innerText(), /вручную/);
  assert.doesNotMatch(await page.locator('main').innerText(), /private-mid|Invalid Date|evil.invalid/);
  assert.deepEqual(calls, []);
  console.log('MAX confirmed post handoff PASS');
} finally {
  await browser.close();
}
