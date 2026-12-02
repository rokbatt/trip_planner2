// 탐색용: 전체 페이지 스크린샷(상태바 없이)
import { createRequire } from 'node:module';
import { createMock } from './mockSupabase.mjs';
import { buildDb, TRIP_ID } from './data.mjs';
import { DRAFT, SHOTS } from './shots.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const filter = new RegExp(process.argv[2] || '.');
const browser = await chromium.launch();
for (const shot of [...DRAFT, ...SHOTS].filter((s) => filter.test(s.name))) {
  const db = buildDb(); shot.data?.(db);
  const ctx = await browser.newContext({ viewport: { width: 390, height: +(process.env.H || 797) }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: 'ko-KR', timezoneId: 'Asia/Tokyo', geolocation: { latitude: 35.6764, longitude: 139.6993 }, permissions: ['geolocation'] });
  const page = await ctx.newPage();
  await ctx.route(/demo\.supabase\.co/, createMock(db, process.env.VERBOSE ? (...a) => console.log('   ', ...a) : () => {}));
  await ctx.routeWebSocket(/demo\.supabase\.co/, () => {});
  await ctx.route(/\/api\//, (r) => { const u = new URL(r.request().url()); const f = shot.api?.[u.pathname]; if (process.env.VERBOSE) console.log('    API', u.pathname, r.request().postData()?.slice(0, 300)); return r.fulfill({ status: f ? 200 : 503, contentType: 'application/json', body: JSON.stringify(f ? (typeof f === 'function' ? f(r.request()) : f) : {}) }); });
  page.on('pageerror', (e) => console.log('    [pageerror]', e.message));
  const now = Math.floor(Date.now() / 1000); const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); const exp = now + 86400 * 800;
  const session = { access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: db.__user.id, exp })}.s`, refresh_token: 'r', token_type: 'bearer', expires_in: exp - now, expires_at: exp, user: db.__user };
  await ctx.addInitScript(([s, uid, extra]) => {
    if (sessionStorage.getItem('__seeded')) return; sessionStorage.setItem('__seeded', '1');
    localStorage.setItem('sb-demo-auth-token', s); const r = { version: 99, at: '2027-01-01T00:00:00Z' }; const tours = {};
    for (const k of ['ideas', 'stay', 'route', 'timeline', 'checklist', 'docs', 'notes', 'expense', 'links', 'companion', 'assistant']) { tours[k] = r; tours[k + ':m'] = r; }
    localStorage.setItem('mongsil:onboarding:' + uid, JSON.stringify({ welcome: r, tours })); localStorage.setItem('mb-reorder-hint-done', '1');
    for (const [k, v] of Object.entries(extra || {})) localStorage.setItem(k, v);
  }, [JSON.stringify(session), db.__user.id, shot.storage]);
  await page.clock.setFixedTime(new Date(shot.now || '2027-03-13T10:20:00+09:00'));
  await page.goto('http://localhost:5173/#' + shot.hash.replace('TRIP', TRIP_ID));
  await page.waitForTimeout(2500);
  try { if (shot.setup) await shot.setup(page); } catch (e) { console.log('  setup fail', e.message); }
  await page.waitForTimeout(800);
  if (shot.css) await page.addStyleTag({ content: shot.css });
  await page.screenshot({ path: `/tmp/claude-0/d_${shot.name}.png`, fullPage: !!shot.full });
  if (process.env.DUMP) console.log((await page.evaluate((sel) => document.querySelector(sel)?.outerHTML ?? '', process.env.DUMP)).slice(0, +(process.env.DUMPN || 4000)));
  await ctx.close(); console.log('·', shot.name);
}
await browser.close();
