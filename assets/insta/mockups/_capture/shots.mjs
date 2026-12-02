// 찍을 화면 목록 — name은 파일 이름(<기능>_<번호>), hash는 앱 주소, setup은 화면을 그 상태로 만드는 동작.
// needs: 'maps' 는 Google 지도 키가 있어야 제대로 나오는 화면, 'gemini' 는 실제 Gemini 답변이 필요한 화면.
const wait = (page, ms = 1200) => page.waitForTimeout(ms);
const tab = (key) => async (page) => { await page.click(`.mb-tab[data-tab="${key}"]`); await wait(page, 1500); };
/** 요소가 화면 위쪽(offset px 아래)에 오도록 그 요소를 감싼 스크롤 영역을 민다 */
const scrollTo = async (page, locator, offset = 12) => {
  await page.locator(locator).first().evaluate((el, off) => {
    let s = el.parentElement;
    while (s && !(s.scrollHeight > s.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
    const box = el.getBoundingClientRect();
    if (s) s.scrollTop += box.top - s.getBoundingClientRect().top - off; else window.scrollBy(0, box.top - off);
  }, offset);
  await wait(page, 500);
};
const unconfirm = (db) => { const s = db.stay_segments[0]; s.basecamp_place_id = null; s.confirmed_place_ids = null; s.basecamp_confirmed_at = null; };
const openDrawer = async (page) => { await page.click('#ws-drawer-fab'); await wait(page, 1200); };

export const SHOTS = [
  // IDEAS
  { name: 'ideas_group_01', hash: 'trip/TRIP/ideas', setup: (p) => scrollTo(p, 'text=CHECK-IN COUNTER', 8) },
  { name: 'ideas_map_01', needs: 'maps', hash: 'trip/TRIP/ideas', setup: async (p) => { await p.locator('button', { hasText: '지도로 보기' }).first().click(); await wait(p, 3000); } },
  // STAY
  { name: 'stay_compare_01', hash: 'trip/TRIP/shortlist', data: unconfirm, setup: async (p) => {
    const boxes = p.locator('input[type=checkbox]');
    for (let i = 0; i < 3; i++) await boxes.nth(i).check({ force: true });
    await p.locator('button', { hasText: '비교하기' }).first().click(); await wait(p);
    await scrollTo(p, 'text=후보 목록으로', 8);
  } },
  { name: 'stay_candidates_01', hash: 'trip/TRIP/shortlist', data: unconfirm, setup: (p) => scrollTo(p, 'text=CANDIDATE POOL >> nth=1', 8) },
  { name: 'stay_confirm_01', hash: 'trip/TRIP/shortlist' },
  // ROUTE · TIMELINE
  { name: 'route_01', hash: 'trip/TRIP/route' },
  { name: 'timeline_01', hash: 'trip/TRIP/timeline' },
  { name: 'timeline_02', hash: 'trip/TRIP/timeline', setup: (p) => scrollTo(p, 'text=메이지 신궁 >> nth=-1', 178) },
  // Companion (여행 중 · 둘째 날 아침, 메이지 신궁 도착)
  { name: 'companion_schedule_01', hash: 'trip/TRIP/go' },
  { name: 'companion_overview_01', hash: 'trip/TRIP/go', setup: async (p) => { await p.getByText('전체', { exact: true }).first().click(); await wait(p, 1500); } },
  { name: 'companion_nearby_01', needs: 'maps', hash: 'trip/TRIP/go', setup: tab('map') },
  { name: 'companion_wallet_01', hash: 'trip/TRIP/go', setup: tab('wallet'), css: '.mb-wal-photo{display:none!important}' },
  { name: 'companion_crew_01', hash: 'trip/TRIP/go', setup: tab('crew') },
  // 보조 게이트
  { name: 'checklist_01', hash: 'trip/TRIP/checklist', now: '2027-03-08T21:00:00+09:00' },
  { name: 'expense_settlement_01', hash: 'trip/TRIP/expense', setup: async (p) => { await p.click('.ex-tab[data-tab="settlement"]'); await wait(p); } },
  { name: 'expense_overview_01', hash: 'trip/TRIP/expense' },
  { name: 'documents_01', hash: 'trip/TRIP/docs', now: '2027-03-08T21:00:00+09:00' },
  { name: 'chat_01', hash: 'trip/TRIP/docs', now: '2027-03-13T08:25:00+09:00', setup: openDrawer },
  { name: 'assistant_01', needs: 'gemini', hash: 'trip/TRIP/docs', setup: async (p) => {
    await openDrawer(p);
    await p.getByText('Assistant', { exact: true }).first().click(); await wait(p);
    await p.getByText('체크인 시간이 몇 시야?').first().click();
    await p.waitForSelector('#ws-ai-disclaimer.is-visible', { timeout: 45000 }); await wait(p);
  } },
];
export const DRAFT = [];
