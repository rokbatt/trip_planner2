// 인스타 홍보용 앱 화면 캡처 — 가짜 Supabase + 더미 여행(data.mjs)으로 로컬 앱을 띄워 찍는다.
// 실행: (저장소 루트) npx vite --port 5173  →  node assets/insta/mockups/_capture/capture.mjs [이름 필터]
// .env.local 의 VITE_SUPABASE_URL 은 https://demo.supabase.co 여야 한다(가짜 서버가 이 주소를 가로챈다).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { createMock } from './mockSupabase.mjs';
import { buildDb, TRIP_ID } from './data.mjs';
import { SHOTS } from './shots.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..');
const BASE = process.env.BASE_URL || 'http://localhost:5173/';
const W = 390, H = 844, BAR = 47, DPR = 3;
const filter = process.argv[2] ? new RegExp(process.argv[2]) : null;
const verbose = !!process.env.VERBOSE;

const browser = await chromium.launch();

// 키가 있으면 서버 함수(api/*.ts)를 진짜로 실행해 대답한다 — Assistant 답변은 지어내지 않고 실제 Gemini 응답만 쓴다.
// 예: GEMINI_API_KEY=... REAL_API=ai node capture.mjs assistant
const REAL_API = (process.env.REAL_API || '').split(',').filter(Boolean);
async function realApi(name, route) {
  const mod = await import(path.resolve(HERE, '../../../../api', name + '.ts'));
  const r = route.request();
  let status = 200, payload = null;
  const req = { method: r.method(), headers: r.headers(), body: r.postDataJSON?.() ?? {}, query: Object.fromEntries(new URL(r.url()).searchParams) };
  const res = { status(c) { status = c; return this; }, json(b) { payload = b; return this; }, send(b) { payload = b; return this; }, setHeader() { return this; }, end() { return this; } };
  await mod.default(req, res);
  console.log('    REAL', name, req.body?.kind ?? '', status);
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload ?? {}) });
}

function statusBarHtml(time, bg) {
  return `<!doctype html><html><body style="margin:0;background:${bg}">
  <div style="height:${BAR}px;display:flex;align-items:center;justify-content:space-between;padding:0 26px 0 34px;font:600 17px -apple-system,'SF Pro Text','Pretendard',system-ui,sans-serif;color:#0B1220;letter-spacing:-0.2px">
    <span style="padding-top:4px">${time}</span>
    <span style="display:flex;gap:6px;align-items:center;padding-top:4px">
      <svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1" fill="#0B1220"/><rect x="5" y="5.5" width="3" height="6.5" rx="1" fill="#0B1220"/><rect x="10" y="3" width="3" height="9" rx="1" fill="#0B1220"/><rect x="15" y="0" width="3" height="12" rx="1" fill="#0B1220"/></svg>
      <svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 11.5l2.4-2.9a3.6 3.6 0 0 0-4.8 0z" fill="#0B1220"/><path d="M3.9 6.6a6.1 6.1 0 0 1 8.2 0l1.5-1.8a8.5 8.5 0 0 0-11.2 0z" fill="#0B1220"/><path d="M1.2 3.4a10.3 10.3 0 0 1 13.6 0L16 1.9a12.4 12.4 0 0 0-16 0z" fill="#0B1220"/></svg>
      <svg width="27" height="13" viewBox="0 0 27 13"><rect x="0.5" y="0.5" width="23" height="12" rx="3.5" fill="none" stroke="#0B1220" stroke-opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.2" fill="#0B1220"/><path d="M25 4.5v4a2 2 0 0 0 0-4z" fill="#0B1220" fill-opacity=".45"/></svg>
    </span>
  </div></body></html>`;
}

async function shoot(shot) {
  const db = buildDb();
  shot.data?.(db);
  const ctx = await browser.newContext({
    viewport: { width: W, height: H - BAR }, deviceScaleFactor: DPR, isMobile: true, hasTouch: true,
    locale: 'ko-KR', timezoneId: 'Asia/Tokyo', colorScheme: shot.dark ? 'dark' : 'light',
    geolocation: shot.geo ?? { latitude: 35.6764, longitude: 139.6993 }, permissions: ['geolocation'],
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  await ctx.route(/demo\.supabase\.co/, createMock(db, verbose ? (...a) => console.log('   ', ...a) : () => {}));
  await ctx.routeWebSocket(/demo\.supabase\.co/, () => {});
  await ctx.route(/\/api\//, (r) => {
    const u = new URL(r.request().url());
    const fake = shot.api?.[u.pathname];
    if (fake) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(typeof fake === 'function' ? fake(r.request()) : fake) });
    const name = u.pathname.split('/')[2];
    if (REAL_API.includes(name)) return realApi(name, r);
    if (verbose) console.log('    API', r.request().method(), u.pathname);
    return r.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
  });
  if (verbose) page.on('console', (m) => { if (m.type() === 'error') console.log('    [console]', m.text().slice(0, 160)); });
  page.on('pageerror', (e) => console.log('    [pageerror]', e.message));

  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = now + 86400 * 800;
  const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: db.__user.id, exp, role: 'authenticated' })}.sig`;
  const session = { access_token: jwt, refresh_token: 'r', token_type: 'bearer', expires_in: exp - now, expires_at: exp, user: db.__user };
  await ctx.addInitScript(([s, uid, extra]) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.setItem('sb-demo-auth-token', s);
    const r = { version: 99, at: '2027-01-01T00:00:00Z' };
    const tours = {};
    for (const k of ['ideas', 'stay', 'route', 'timeline', 'checklist', 'docs', 'notes', 'expense', 'links', 'companion', 'assistant']) { tours[k] = r; tours[k + ':m'] = r; }
    localStorage.setItem('mongsil:onboarding:' + uid, JSON.stringify({ welcome: r, tours }));
    localStorage.setItem('mb-reorder-hint-done', '1');
    for (const [k, v] of Object.entries(extra || {})) localStorage.setItem(k, v);
  }, [JSON.stringify(session), db.__user.id, shot.storage]);

  const at = shot.now || '2027-03-13T10:20:00+09:00';
  await page.clock.setFixedTime(new Date(at));
  await page.goto(BASE + '#' + shot.hash.replace('TRIP', TRIP_ID));
  await page.waitForTimeout(2500);
  if (shot.setup) await shot.setup(page);
  await page.waitForTimeout(shot.settle ?? 800);
  // 화면 위 떠 있는 개발 흔적·알림 숨기기
  await page.addStyleTag({ content: (shot.css || '') + (shot.keepFab ? '' : ' #ws-drawer-fab{display:none!important}') + ' .toast, .toast-container { display:none !important; }' });
  await page.waitForTimeout(200);

  const body = await page.screenshot({ type: 'png' });
  const bg = shot.barBg || await page.evaluate(() => {
    const el = document.elementFromPoint(195, 4);
    let n = el; while (n) { const c = getComputedStyle(n).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c; n = n.parentElement; }
    return '#ffffff';
  });
  await ctx.close();

  const hm = new Date(at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' });
  const bctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR });
  const bp = await bctx.newPage();
  const img = 'data:image/png;base64,' + body.toString('base64');
  await bp.setContent(statusBarHtml(hm, bg).replace('</body>', `<img src="${img}" style="display:block;width:${W}px;height:${H - BAR}px"></body>`));
  await bp.waitForTimeout(100);
  const file = path.join(OUT, shot.name + '.png');
  await bp.screenshot({ path: file, clip: { x: 0, y: 0, width: W, height: H } });
  await bctx.close();
  console.log('✓', shot.name);
}

for (const shot of SHOTS) {
  if (filter && !filter.test(shot.name)) continue;
  if (shot.needs === 'maps' && !process.env.MAPS) { console.log('- 건너뜀(지도 키 필요)', shot.name); continue; }
  if (shot.needs === 'gemini' && !REAL_API.includes('ai')) { console.log('- 건너뜀(Gemini 키 필요)', shot.name); continue; }
  try { await shoot(shot); } catch (e) { console.log('✗', shot.name, e.message); }
}
await browser.close();
