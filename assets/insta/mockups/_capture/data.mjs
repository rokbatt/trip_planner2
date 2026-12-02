// 가상 여행 — 도쿄 3박 4일, 일행 3명(가상 닉네임). 실제 사람·일정 아님.
export const TRIP_ID = '11111111-1111-4111-8111-111111111111';
export const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
export const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
export const U3 = 'aaaaaaaa-0000-4000-8000-000000000003';
export const MEMBERS = [
  { id: 'mmmmmmmm-0000-4000-8000-000000000001', user_id: ME, display_name: '하늘', role: 'owner' },
  { id: 'mmmmmmmm-0000-4000-8000-000000000002', user_id: U2, display_name: '도토리', role: 'member' },
  { id: 'mmmmmmmm-0000-4000-8000-000000000003', user_id: U3, display_name: '민트', role: 'member' },
];
export const DEST_ID = 'dddddddd-0000-4000-8000-000000000001';

export function buildDb() {
  const t0 = '2027-02-20T09:00:00+09:00';
  const db = {
    __user: {
      id: ME, aud: 'authenticated', role: 'authenticated', email: 'demo@example.com',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { full_name: '하늘', name: '하늘' }, created_at: '2027-01-01T00:00:00Z',
    },
    trips: [{
      id: TRIP_ID, name: '도쿄 3박 4일', start_date: '2027-03-12', end_date: '2027-03-15', owner_id: ME,
      invite_code: 'DEMO1234', created_at: t0, headcount: 3, theme: null, dest_lat: 35.6812, dest_lng: 139.7671,
      destinations: ['도쿄'], dest_coords: null, shortlist_zone_name: null, shortlist_zone_place_ids: null,
      shortlist_basecamp_place_id: null, shortlist_confirmed_place_ids: null, shortlist_total_budget_krw: null, shortlist_basecamp_confirmed_at: null,
    }],
    trip_members: MEMBERS.map((m, i) => ({ ...m, trip_id: TRIP_ID, joined_at: t0, avatar_url: null })),
    trip_destinations: [{
      id: DEST_ID, trip_id: TRIP_ID, name: '도쿄', lat: 35.6812, lng: 139.7671, start_date: '2027-03-12', end_date: '2027-03-15', sort_order: 0, created_at: t0,
      arrival_airport: null, arrival_time: null, arrival_lat: null, arrival_lng: null, arrival_photo_url: null, arrival_rating: null,
      departure_airport: null, departure_time: null, departure_lat: null, departure_lng: null, departure_photo_url: null, departure_rating: null, ai_plan_notes: null,
    }],
    user_consents: [{ id: 'c1', user_id: ME, terms_version: '2026-11-v1', privacy_version: '2026-11-v1', agreed_at: t0, user_agent: null }],
    user_plans: [],
    __rpc: {},
  };
  addContent(db);
  return db;
}

const M1 = MEMBERS[0], M2 = MEMBERS[1], M3 = MEMBERS[2];
const T = (d, hm) => `2027-03-${d}T${hm}:00+09:00`;
let seq = 0;
const id = (p) => `${p}-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

// 실제 도쿄의 공개 장소(이름·좌표). 평점·가격 같은 숫자는 넣지 않는다.
const ADDR = {"hotel": "도쿄도 신주쿠구 가부키초 1-19-1", "hotel2": "도쿄도 신주쿠구 니시신주쿠 3-2-9", "hotel3": "도쿄도 시부야구 진난 1-5-6", "hotel4": "도쿄도 주오구 긴자 7-9-11", "meiji": "도쿄도 시부야구 요요기카미조노초 1-1", "takeshita": "도쿄도 시부야구 진구마에 1", "scramble": "도쿄도 시부야구 도겐자카 2", "sensoji": "도쿄도 다이토구 아사쿠사 2-3-1", "nakamise": "도쿄도 다이토구 아사쿠사 1", "gyoen": "도쿄도 신주쿠구 나이토마치 11", "tower": "도쿄도 미나토구 시바코엔 4-2-8", "omoide": "도쿄도 신주쿠구 니시신주쿠 1-2", "golden": "도쿄도 신주쿠구 가부키초 1-1", "tsukiji": "도쿄도 주오구 츠키지 4", "ichiran": "도쿄도 시부야구 진난 1-22-7", "dango": "도쿄도 다이토구 아사쿠사 1", "sky": "도쿄도 시부야구 시부야 2-24-12", "skytree": "도쿄도 스미다구 오시아게 1-1-2", "teamlab": "도쿄도 고토구 도요스 6-1-16", "ginza": "도쿄도 주오구 긴자 4"};
const PLACE_LIST = [
  // key, name, lat, lng, mood, category, addedBy, group
  ['hotel', '호텔 그레이스리 신주쿠', 35.6950, 139.7019, '숙소', '숙소', ME, null],
  ['hotel2', '신주쿠 워싱턴 호텔', 35.6862, 139.6923, '숙소', '숙소', U2, null],
  ['hotel3', '도큐 스테이 시부야', 35.6566, 139.6987, '숙소', '숙소', U3, null],
  ['hotel4', '호텔 그레이서리 긴자', 35.6699, 139.7596, '숙소', '숙소', U2, null],
  ['meiji', '메이지 신궁', 35.6764, 139.6993, '가고싶어', '관광명소', U2, '하라주쿠·시부야'],
  ['takeshita', '다케시타 거리', 35.6717, 139.7030, '가고싶어', '관광명소', U3, '하라주쿠·시부야'],
  ['scramble', '시부야 스크램블 교차로', 35.6595, 139.7005, '가고싶어', '관광명소', ME, '하라주쿠·시부야'],
  ['sensoji', '센소지', 35.7148, 139.7967, '가고싶어', '종교시설', ME, '아사쿠사'],
  ['nakamise', '나카미세 거리', 35.7118, 139.7963, '가고싶어', '관광명소', U2, '아사쿠사'],
  ['gyoen', '신주쿠 교엔', 35.6852, 139.7101, '가고싶어', '공원', U3, null],
  ['tower', '도쿄 타워', 35.6586, 139.7454, '가고싶어', '관광명소', U2, null],
  ['omoide', '오모이데 요코초', 35.6930, 139.6995, '먹고싶어', '음식점', U3, '신주쿠 밤'],
  ['golden', '골든가이', 35.6940, 139.7046, '먹고싶어', '바', U2, '신주쿠 밤'],
  ['tsukiji', '츠키지 장외시장', 35.6654, 139.7707, '먹고싶어', '음식점', ME, null],
  ['ichiran', '이치란 라멘 시부야점', 35.6604, 139.7017, '먹고싶어', '음식점', U3, null],
  ['dango', '아사쿠사 당고 가게', 35.7123, 139.7960, '먹고싶어', '카페', U2, '아사쿠사'],
  ['sky', '시부야 스카이', 35.6584, 139.7022, '하고싶어', '관광명소', ME, null],
  ['skytree', '도쿄 스카이트리', 35.7101, 139.8107, '하고싶어', '관광명소', U3, '아사쿠사'],
  ['teamlab', '팀랩 플래닛 도쿄', 35.6491, 139.7898, '하고싶어', '박물관', U2, null],
  ['ginza', '긴자 거리 산책', 35.6717, 139.7650, '하고싶어', '쇼핑', U3, null],
];
export const P = {};

function addContent(db) {
  const created = '2027-02-20T10:00:00+09:00';
  const groupIds = {};
  db.places = PLACE_LIST.map(([key, name, lat, lng, mood, category, addedBy, group], i) => {
    const pid = id('pppppppp'); P[key] = pid;
    if (group && !groupIds[mood + group]) groupIds[mood + group] = id('gggggggg');
    return {
      id: pid, trip_id: TRIP_ID, name, lat, lng, address: ADDR[key], photo_url: null, category, notes: null,
      added_by: addedBy, created_at: created, likes_count: 0, google_place_id: null, google_rating: null, photo_ref: null,
      opening_hours: null, mood, status: 'idea', is_idea: false, sort_order: i, destination_id: DEST_ID,
      group_id: group ? groupIds[mood + group] : null, group_name: group, group_order: group ? i : null,
      price_note: null, is_excluded: false, price_per_night: null, price_currency: null, room_condition: null,
      excluded_reason: null, linked_url: null, linked_url_title: null,
    };
  });

  const hotelInfo = { hotel: [32000, 4], hotel2: [27500, 3], hotel3: [35000, 5], hotel4: [38500, 4] };
  for (const [k, [ppn, cond]] of Object.entries(hotelInfo)) {
    const pl = db.places.find((x) => x.id === P[k]);
    Object.assign(pl, { price_per_night: ppn, price_currency: 'JPY', room_condition: cond });
  }
  db.stay_segments = [{
    id: id('ssssssss'), trip_id: TRIP_ID, destination_id: DEST_ID, sort_order: 0, start_date: '2027-03-12', end_date: '2027-03-15',
    zone_name: '신주쿠', zone_place_ids: [P.hotel, P.hotel2], basecamp_place_id: P.hotel,
    confirmed_place_ids: [P.hotel], total_budget_krw: null, basecamp_confirmed_at: T(12, '00:00').replace('03-12', '02-25'), created_at: created,
  }];

  const plan = [
    [['hotel', '15:30', '체크인 · 짐 두기'], ['gyoen', '16:30'], ['omoide', '18:30', '꼬치구이'], ['golden', '20:30']],
    [['meiji', '09:30'], ['takeshita', '11:30'], ['ichiran', '13:00'], ['sky', '15:30', '일몰 시간 맞추기'], ['scramble', '17:30']],
    [['sensoji', '09:00'], ['nakamise', '10:30'], ['dango', '11:30'], ['skytree', '13:30'], ['tower', '18:30']],
    [['tsukiji', '09:00', '아침 겸 점심'], ['ginza', '11:30']],
  ];
  db.route_days = []; db.route_stops = [];
  plan.forEach((stops, d) => {
    const did = id('rdrdrdrd');
    db.route_days.push({ id: did, trip_id: TRIP_ID, destination_id: DEST_ID, day_index: d, created_at: created });
    stops.forEach(([k, time, memo], i) => db.route_stops.push({
      id: id('rsrsrsrs'), route_day_id: did, trip_id: TRIP_ID, place_id: P[k], sort_order: i, arrive_time: time, memo: memo ?? null,
      travel_mode: 'TRANSIT', custom_name: null, custom_lat: null, custom_lng: null, stop_purpose: null, custom_dwell_min: null,
      created_at: created, updated_at: created,
    }));
  });

  const ck = (title, category, priority, opts = {}) => ({
    id: id('cccccccc'), trip_id: TRIP_ID, title, checked_at: null, checked_by: null, checked_by_name: null, sort_order: seq,
    created_by: ME, created_at: created, place_key: null, place_name: null, category, priority, assignee_member_id: null,
    assignee_all: false, due_date: null, memo: null, linked_doc_id: null, suggestion_key: null, ...opts,
  });
  const done = (who) => ({ checked_at: '2027-03-01T21:00:00+09:00', checked_by: who.user_id, checked_by_name: who.display_name });
  db.trip_checklist = [
    ck('여권 유효기간 확인', 'ESSENTIAL', 'REQUIRED', { ...done(M1), assignee_all: true }),
    ck('Visit Japan Web 등록', 'ESSENTIAL', 'REQUIRED', { assignee_all: true, due_date: '2027-03-10' }),
    ck('트래블카드 충전', 'ESSENTIAL', 'RECOMMENDED', { ...done(M2), assignee_member_id: M2.id }),
    ck('여행자 보험 가입', 'HEALTH', 'REQUIRED', { ...done(M1), assignee_member_id: M1.id }),
    ck('돼지코 어댑터', 'GEAR', 'NORMAL', { assignee_member_id: M3.id }),
    ck('보조배터리', 'GEAR', 'RECOMMENDED', { ...done(M3), assignee_member_id: M3.id }),
    ck('eSIM 구매', 'GEAR', 'RECOMMENDED', { assignee_member_id: M2.id, due_date: '2027-03-11' }),
    ck('시부야 스카이 입장권 예매', 'BOOKING', 'REQUIRED', { ...done(M1), assignee_member_id: M1.id, place_key: P.sky, place_name: '시부야 스카이' }),
    ck('팀랩 예약 시간 정하기', 'BOOKING', 'NORMAL', { assignee_member_id: M3.id }),
    ck('상비약 챙기기', 'HEALTH', 'NORMAL', { assignee_all: true }),
  ];

  const FX = 9.1;
  const ex = (title, category, yen, payer, date, opts = {}) => ({
    id: id('eeeeeeee'), trip_id: TRIP_ID, destination_id: DEST_ID, category, title, amount: yen, currency: 'JPY',
    amount_krw: Math.round(yen * FX), fx_rate: FX, fx_source: 'manual', expense_date: date, is_paid: true, split_mode: 'SHARED',
    settled_at: null, paid_by: payer.user_id, paid_by_name: payer.display_name, paid_by_avatar: null, split_user_ids: null, memo: null,
    created_at: date + 'T20:00:00+09:00', updated_at: date + 'T20:00:00+09:00', ...opts,
  });
  db.trip_expenses = [
    ex('숙소 3박', 'STAY', 96000, M1, '2027-02-25'),
    ex('공항 리무진 버스', 'TRANSPORT', 9600, M2, '2027-03-12'),
    ex('오모이데 요코초 저녁', 'FOOD', 12600, M3, '2027-03-12'),
    ex('편의점 간식', 'FOOD', 2300, M2, '2027-03-12'),
    ex('이치란 라멘', 'FOOD', 3960, M1, '2027-03-13'),
    ex('시부야 스카이 입장권', 'ACTIVITY', 7500, M1, '2027-03-13'),
    ex('스이카 충전', 'TRANSPORT', 6000, M3, '2027-03-13'),
    ex('기념품', 'SHOPPING', 4200, M2, '2027-03-13', { split_mode: 'PERSONAL', split_user_ids: [U2] }),
  ];
  db.trip_expense_budgets = [{ id: id('bbbbbbbb'), trip_id: TRIP_ID, category: 'TOTAL', amount_krw: 1500000, updated_at: created }];

  const doc = (title, category, opts = {}) => ({
    id: id('dcdcdcdc'), trip_id: TRIP_ID, visibility: 'SHARED', owner_id: null, title, category, description: null,
    reference_code: null, day_start: null, day_end: null, region: '도쿄', file_path: null, file_name: null, file_type: null,
    file_size: null, uploaded_by: ME, uploaded_by_name: '하늘', created_at: created, updated_at: created, ...opts,
  });
  db.trip_documents = [
    doc('가는 편 항공권', 'FLIGHT', { description: '3월 12일 인천 출발 → 나리타 도착 13:05 · 수하물 15kg', reference_code: 'DEMO7K', day_start: 1, day_end: 1 }),
    doc('오는 편 항공권', 'FLIGHT', { description: '3월 15일 나리타 출발 17:40 → 인천', reference_code: 'DEMO7K', day_start: 4, day_end: 4 }),
    doc('호텔 예약 확인서', 'STAY', { description: '체크인 15:00 · 체크아웃 11:00 · 트윈+엑스트라 베드', reference_code: 'HTL-0000', day_start: 1, day_end: 4, uploaded_by: U2, uploaded_by_name: '도토리' }),
    doc('시부야 스카이 입장권', 'TICKET', { description: '3월 13일 16:20 입장 · 3명', reference_code: 'SKY-0000', day_start: 2, day_end: 2 }),
    doc('여행자 보험 증서', 'INSURANCE', { description: '3명 단체 · 3월 12일~15일', uploaded_by: U3, uploaded_by_name: '민트' }),
  ];
  const note = (title, category, body, opts = {}) => ({
    id: id('nnnnnnnn'), trip_id: TRIP_ID, category, title, body, checked_at: null, pinned_at: null, day_start: null, day_end: null,
    region: '도쿄', created_by: ME, created_by_name: '하늘', created_at: created, updated_at: created, ...opts,
  });
  db.trip_notes = [
    note('공항에서 숙소 가는 법', 'TRANSPORT', '나리타 T1 → 리무진 버스 → 신주쿠역 서쪽 출구. 약 90분.', { day_start: 1, day_end: 1, pinned_at: created }),
    note('호텔 짐 맡기기', 'STAY', '체크인 전에도 프런트에서 짐 보관 가능. 마지막 날 체크아웃 후에도 맡길 수 있음.', { created_by: U2, created_by_name: '도토리' }),
    note('면세 쇼핑 메모', 'SHOPPING', '여권 꼭 지참. 5,000엔 이상 구매 시 면세.', { created_by: U3, created_by_name: '민트' }),
  ];

  const chat = (who, msg, hm, d = 13) => ({ id: id('mmmsgmsg'), trip_id: TRIP_ID, user_id: who.user_id, display_name: who.display_name, avatar_url: null, message: msg, created_at: T(d, hm), edited_at: null });
  db.chat_messages = [
    chat(M2, '다들 일어났어? 메이지 신궁 9시 반이야', '08:12'),
    chat(M3, '나 지금 준비 중! 로비에서 9시 10분에 보자', '08:15'),
    chat(M1, '좋아. 스카이 입장권은 서류에 올려놨어', '08:17'),
    chat(M2, '고마워 👍 점심은 이치란 그대로 가는 거지?', '08:20'),
    chat(M3, '응응. 대기 길면 근처 다른 데로 바꾸자', '08:21'),
    chat(M1, '어제 저녁값은 경비에 넣어놨어. 정산 탭에서 보면 돼', '08:24'),
  ];
}
