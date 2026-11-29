/**
 * Vercel 서버리스 함수 — Gemini 기반 AI 기능 모음
 *
 * POST /api/ai — 요청 body의 `kind`로 분기한다.
 *   kind 생략 | 'hotel-review' : 숙소 AI 리뷰 요약 (Google Search 그라운딩)
 *   kind 'route-plan-day'      : 코드(src/route/planModel.ts)가 정한 Day의 장소들을 방문 순서로(Day마다)
 *   kind 'trip-anchors'        : 사용자 문서에서 여행지 도착·출발(시각·공항/역)을 적힌 그대로 찾기
 *   kind 'place-story'         : (PRO) 도슨트 — 관광지 역사·관람 포인트·팁 / 식당 대표 메뉴·가격대·팁 (웹 검색, 장소별 공유 캐시)
 *   kind 'route-story'         : (PRO) 도슨트 — 두 장소 사이 길에서 지나치기 쉬운 곳의 유래(웹 검색, 구간별 공유 캐시)
 *   kind 'day-detail'          : 특정 DAY의 세부 일정·예산 추천(참고용)
 *
 * ⚠️ 왜 한 파일에 다 들어있나 — Vercel Hobby 플랜은 **배포당 서버리스 함수 12개**가 한도라
 *    (Claude.md 3-7) 새 엔드포인트 파일을 만들 수 없다. 그래서 route-matrix.ts가 body 형태로
 *    분기하는 것과 같은 방식으로, Gemini를 쓰는 기능을 이 파일에 모아 `kind`로 분기한다.
 *    (destination-zones/monthly-picks/hotel-score도 Gemini를 쓰므로, 나중에 함수 슬롯이
 *     더 필요해지면 같은 방식으로 여기에 합칠 수 있다.)
 *
 * 공통 원칙
 * - 전부 **사용자가 버튼을 눌렀을 때만** 호출된다(자동 호출 없음).
 * - 전부 DB-first 캐싱(Claude.md 3-2) — 캐시가 있으면 Gemini 호출 0회.
 * - 추천/추정값은 응답에 그대로 "AI 추천"임을 드러내고, 화면에서도 사실과 구분해 표시한다
 *   (Claude.md 3-1 — 지어낸 값을 확정 정보처럼 보여주지 않는다).
 *
 * 필요한 Vercel 환경변수 (서버 전용):
 * - SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY  (캐시; 없거나 테이블 없어도 동작)
 * - GEMINI_API_KEY
 *
 * 캐시 테이블(선택; 없으면 매번 조회):
 *   supabase/hotel_review_summary_cache.sql  (hotel-review)
 *   supabase/ai_plan_cache.sql               (route-plan, day-detail)
 */

import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';

declare const process: { env: Record<string, string | undefined> };
/** doc-digest가 Storage에서 받은 파일을 base64로 바꿀 때만 쓴다 — @types/node 없이도
 *  타입이 깨지지 않도록 필요한 모양만 선언(이 파일 전체의 기존 관례와 동일) */
declare const Buffer: { from(data: ArrayBuffer | Uint8Array): { toString(encoding: string): string } };

interface VercelRequest {
  method?: string;
  body?: any;
  headers?: Record<string, string | string[] | undefined>;
}
interface VercelResponse {
  status: (code: number) => VercelResponse;
  json: (body: any) => void;
}

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
/** Gemini 응답을 기다리는 최대 시간 — 넘으면 끊고 사용자에게 다시 시도하라고 안내한다(응답이 안 와 요청이 매달리지 않게) */
const GEMINI_TIMEOUT_MS = 45_000;

/**
 * 캐시 키용 결정적 해시. Node 내장 crypto를 쓰지 않는 이유 — 이 프로젝트는 api/를
 * tsconfig에서 제외해 @types/node가 없어서, 내장 모듈을 import하면 타입이 깨진다.
 * 32bit 해시 2개를 이어 붙여 충돌 확률을 낮춘 값이면 캐시 키로는 충분하다.
 */
function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0xc2b2ae35;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

// ReturnType<typeof createClient>로 쓰면 테이블 행 타입이 never로 좁혀져 select 결과를
// 못 읽는다(이 프로젝트는 api/에 Database 타입을 물리지 않으므로 느슨한 형태로 둔다).
type SupabaseLike = SupabaseClient<any, 'public', any>;

/** 서버가 Supabase에 접속하는 데 필요한데 비어 있는 환경 변수 이름(없으면 빈 배열) */
export function missingSupabaseEnv(env: Record<string, string | undefined>): string[] {
  const missing: string[] = [];
  if (!(env.SUPABASE_URL || env.VITE_SUPABASE_URL)) missing.push('SUPABASE_URL');
  if (!env.SUPABASE_SERVICE_ROLE_KEY) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  return missing;
}

function makeSupabase(): SupabaseLike | null {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key) : null;
}

/** ai_plan_cache 조회 — 테이블이 없거나 오류면 조용히 무시하고 새로 생성하게 둔다 */
async function readPlanCache(supabase: SupabaseLike | null, cacheKey: string): Promise<any | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from('ai_plan_cache').select('result').eq('cache_key', cacheKey).maybeSingle();
  if (error) return null;
  return data?.result ?? null;
}

async function writePlanCache(
  supabase: SupabaseLike | null,
  cacheKey: string,
  kind: string,
  result: any
): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase
    .from('ai_plan_cache')
    .upsert({ cache_key: cacheKey, kind, result, updated_at: new Date().toISOString() }, { onConflict: 'cache_key' });
  if (error) console.error('[ai] ' + kind + ' 캐싱 실패(응답은 그대로 반환):', error.message);
}

/** Gemini 호출 + JSON 응답 파싱. 실패 사유는 문자열로 돌려 호출부가 상태코드를 정한다 */
/** doc-digest가 PDF/이미지를 함께 보낼 때 쓰는 추가 파트 */
interface GeminiFilePart {
  mimeType: string;
  base64: string;
}

/** 외부 AI 오류를 사용자에게 보여줄 문장으로 — 원문(내부 한도·프로젝트 정보 포함)은 서버 로그에만 남긴다 */
function geminiFailMessage(status: number): string {
  if (status === 429) return 'AI 요청이 잠깐 몰렸어요. 1분쯤 뒤에 다시 시도해 주세요.';
  return 'AI 응답을 받지 못했어요. 잠시 후 다시 시도해 주세요. (' + status + ')';
}

async function callGeminiJson(
  model: string,
  geminiKey: string,
  prompt: string,
  responseSchema: any,
  file?: GeminiFilePart | null
): Promise<{ data?: any; error?: string }> {
  const parts: any[] = [{ text: prompt }];
  if (file) parts.push({ inlineData: { mimeType: file.mimeType, data: file.base64 } });

  let geminiRes: Response;
  try {
    geminiRes = await fetch(GEMINI_ENDPOINT + model + ':generateContent?key=' + geminiKey, {
      method: 'POST',
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { responseMimeType: 'application/json', responseSchema, temperature: 0.4 },
      }),
    });
  } catch (e) {
    return { error: 'Gemini 요청 네트워크 오류: ' + (e as Error).message };
  }
  if (!geminiRes.ok) {
    console.error('[ai] Gemini 요청 실패 (' + geminiRes.status + '):', (await geminiRes.text()).slice(0, 2000));
    return { error: geminiFailMessage(geminiRes.status) };
  }
  const payload: any = await geminiRes.json();
  const text: string | undefined = payload?.candidates?.[0]?.content?.parts
    ?.map((p: any) => p?.text)
    .filter((t: any) => typeof t === 'string')
    .join('');
  if (!text) return { error: 'Gemini 응답에서 텍스트를 찾지 못했어요.' };
  try {
    return { data: JSON.parse(text) };
  } catch {
    return { error: 'Gemini가 JSON 형식으로 응답하지 않았어요.' };
  }
}

interface ReviewSource {
  title: string;
  uri: string;
}

interface ReviewSummaryResult {
  pros: string[];
  cons: string[];
  tips: string[];
  sources: ReviewSource[];
}

function safeHostname(uri: string): string {
  try {
    return new URL(uri).hostname.replace(/^www\./, '');
  } catch {
    return uri;
  }
}

/** "###MARKER###" 다음 줄부터 다른 마커가 나오기 전까지의 "- " 불릿만 뽑음 */
function extractBullets(text: string, marker: string, otherMarkers: string[]): string[] {
  const startIdx = text.indexOf(marker);
  if (startIdx === -1) return [];
  let section = text.slice(startIdx + marker.length);
  for (const m of otherMarkers) {
    const idx = section.indexOf(m);
    if (idx !== -1) section = section.slice(0, idx);
  }
  return section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('-'))
    .map((l) => l.replace(/^-+\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 6);
}

// ── 장소 확인 (BEGIN — api/ai.ts·hotel-score.ts·nearby-infra.ts·nearby-search.ts에 같은 내용이 있다. 고치면 넷 다 고친다) ──
/* 캐시 키는 Google 장소 ID인데 내용(이름·주소·좌표)을 화면이 보내면, 누군가 남의 장소 ID에 가짜 값을 넣어
 * 모든 사용자에게 보이는 캐시를 오염시킬 수 있다. 그래서 캐시를 새로 만들 땐 서버가 Google에서 직접 확인한
 * 값만 쓰고, 확인하지 못하면 결과는 돌려주되 캐시에는 남기지 않는다(Claude.md 6장).
 * 요금: 좌표만 = Place Details Essentials, 이름까지 = Pro. 둘 다 장소당 캐시를 처음 만들 때 1회뿐이다. */
const VERIFY_PLACE_ID_RE = /^[A-Za-z0-9_-]{10,300}$/;

interface VerifiedPlace {
  name: string | null;
  address: string | null;
  lat: number;
  lng: number;
}

export async function lookupPlace(placeId: unknown, serverKey: string | undefined, withName: boolean): Promise<VerifiedPlace | null> {
  if (typeof placeId !== 'string' || !VERIFY_PLACE_ID_RE.test(placeId) || !serverKey) return null;
  const fields = withName ? 'displayName,formattedAddress,location' : 'location';
  try {
    const res = await fetch('https://places.googleapis.com/v1/places/' + placeId + '?languageCode=ko', {
      headers: { 'X-Goog-Api-Key': serverKey, 'X-Goog-FieldMask': fields },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.error('[verify-place] Google 장소 확인 실패(' + res.status + ') — 이번 결과는 캐시에 남기지 않음');
      return null;
    }
    const data: any = await res.json();
    const lat = data?.location?.latitude;
    const lng = data?.location?.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return {
      name: typeof data?.displayName?.text === 'string' ? data.displayName.text : null,
      address: typeof data?.formattedAddress === 'string' ? data.formattedAddress : null,
      lat,
      lng,
    };
  } catch (e) {
    console.error('[verify-place] Google 장소 확인 오류 — 이번 결과는 캐시에 남기지 않음:', (e as Error).message);
    return null;
  }
}
// ── 장소 확인 (END) ──

// ── 사용량 상한 (BEGIN — api/ai·destination-zones·hotel-score·import-hotel·monthly-picks·nearby-infra·nearby-search·route-matrix에 같은 내용이 있다. 고치면 모두 고친다) ──
/* 사용자당 하루 상한(Claude.md 6장, supabase/api_usage.sql). 돈이 드는 외부 호출 직전에만 센다 — 캐시에서 나온 결과는 세지 않는다.
 * - 로그인 토큰이 없으면 세지 않고 통과한다(서버 로그인 확인을 켜기 전까지 — 예전 화면을 쓰는 기기를 막지 않기 위해)
 * - app_roles에 admin·unlimited로 등록된 이메일은 세지 않는다(관리자·지인 예외)
 * - 표가 없거나 오류가 나면 통과한다(있으면 좋고 없어도 동작) */
export type QuotaKind = 'ai' | 'search' | 'infra' | 'routes';
export const DAILY_LIMITS: Record<QuotaKind, number> = { ai: 60, search: 40, infra: 20, routes: 60 };
/** PRO(만료 전 user_plans.plan='pro')는 AI만 상한을 늘린다(2026-11-24 사용자 결정). 나머지 종류는 무료와 같다 */
export const PRO_DAILY_LIMITS: Partial<Record<QuotaKind, number>> = { ai: 150 };
export function dailyLimitFor(kind: QuotaKind, pro: boolean): number {
  return (pro ? PRO_DAILY_LIMITS[kind] : undefined) ?? DAILY_LIMITS[kind];
}
export const QUOTA_EXCEEDED_MESSAGE = '오늘 사용할 수 있는 양을 다 썼어요. 내일 다시 이용해 주세요.';

export async function spendDailyQuota(
  req: { headers?: Record<string, string | string[] | undefined> },
  kind: QuotaKind
): Promise<boolean> {
  const raw = req.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  const m = typeof header === 'string' ? header.match(/^Bearer\s+(\S+)$/i) : null;
  if (!m) return true;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return true;
  try {
    const sb: any = createClient(url, key);
    const { data, error } = await sb.auth.getUser(m[1]);
    const user = data?.user;
    if (error || !user) return true;
    const email = String(user.email ?? '').toLowerCase();
    if (email) {
      const { data: role } = await sb.from('app_roles').select('role').eq('email', email).maybeSingle();
      if (role && (role.role === 'admin' || role.role === 'unlimited')) return true;
    }
    // PRO 상한이 따로 있는 종류만 요금제를 읽는다(표가 없거나 실패하면 무료 상한)
    let pro = false;
    if (PRO_DAILY_LIMITS[kind] != null) {
      const { data: plan } = await sb.from('user_plans').select('plan, expires_at').eq('user_id', user.id).maybeSingle();
      pro = plan?.plan === 'pro' && (!plan.expires_at || Date.parse(plan.expires_at) > Date.now());
    }
    const { data: allowed, error: rpcError } = await sb.rpc('spend_api_quota', { p_user: user.id, p_kind: kind, p_limit: dailyLimitFor(kind, pro) });
    if (rpcError) return true;
    return allowed !== false;
  } catch {
    return true;
  }
}
// ── 사용량 상한 (END) ──

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // kind 생략 = 기존 숙소 리뷰 요약 (이 파일이 hotel-review-summary.ts였을 때의 호출 형태 호환)
  const kind = String((req.body ?? {}).kind ?? 'hotel-review');
  if (kind === 'trip-anchors') return handleTripAnchors(req, res);
  if (kind === 'route-plan-day') return handleRoutePlanDay(req, res);
  if (kind === 'day-detail') return handleDayDetail(req, res);
  if (kind === 'place-brief') return handlePlaceBrief(req, res);
  if (kind === 'doc-digest') return handleDocDigest(req, res);
  if (kind === 'doc-qa') return handleDocQA(req, res);
  if (kind === 'my-plan') return handleMyPlan(req, res);
  if (kind === 'receipt-read') return handleReceiptRead(req, res);
  if (kind === 'photo-spots') return handlePhotoSpots(req, res);
  if (kind === 'place-story') return handlePlaceStory(req, res);
  if (kind === 'route-story') return handleRouteStory(req, res);
  if (kind === 'pro-use') return handleProUse(req, res);
  return handleHotelReview(req, res);
}

/* ══════════════════ 1. 숙소 AI 리뷰 요약 (기존 기능) ══════════════════ */

async function handleHotelReview(req: VercelRequest, res: VercelResponse) {
  const { placeId, hotelName, address = '', zoneName = '', destination = '' } = (req.body ?? {}) as Record<string, any>;

  if (!hotelName || !String(hotelName).trim()) {
    res.status(400).json({ error: 'hotelName이 필요해요.' });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  const supabase = makeSupabase();

  if (supabase && placeId) {
    const { data: existing } = await supabase
      .from('hotel_review_summary_cache')
      .select('result')
      .eq('place_id', placeId)
      .maybeSingle();
    if (existing?.result) {
      res.status(200).json({ ...existing.result, cached: true });
      return;
    }
  }

  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }

  // 캐시(placeId 기준, 모든 사용자 공유)를 새로 만들 땐 숙소 이름·주소를 Google에서 직접 확인한 값으로 쓴다.
  // 확인하지 못하면 요약은 돌려주되 캐시에는 남기지 않는다(남의 숙소 ID에 가짜 이름을 넣는 캐시 오염 방지).
  const verified = await lookupPlace(placeId, process.env.GOOGLE_MAPS_SERVER_KEY, true);
  const canCache = !!verified;
  const vName = verified?.name || String(hotelName).trim().slice(0, 120);
  const vAddress = verified?.address || String(address ?? '').trim().slice(0, 200);
  const vZone = String(zoneName ?? '').trim().slice(0, 60);
  const vDest = String(destination ?? '').trim().slice(0, 60);

  const prompt = [
    '너는 숙소 리뷰 애널리스트야. Google 검색으로 아래 숙소에 대한 최근 실제 이용자 후기를 찾아서 종합해줘.',
    '',
    '숙소: ' + vName,
    vAddress ? '주소: ' + vAddress : '',
    vZone ? '선택 지역: ' + vZone : '',
    vDest ? '여행지: ' + vDest : '',
    '',
    '구글 리뷰, 부킹닷컴, 아고다, 트립어드바이저, 네이버 블로그 및 여행 커뮤니티(게시글/댓글)에서',
    '이 숙소에 대한 최근 실제 후기를 검색해서 찾아줘.',
    '',
    '찾은 내용을 바탕으로 아래 3개 항목에 각각 2~4개의 짧은 불릿(한 줄)으로 요약해줘.',
    '- 장점: 실제 투숙객들이 극찬한 포인트',
    '- 단점 및 주의사항: 소음, 위치 문제, 비추천 이유 등',
    '- 꿀팁: 근처 편의시설, 체크인 팁 등 장단점 외에 도움되는 내용',
    '',
    '실제로 검색된 내용만 반영하고 지어내지 마. 특정 항목에서 관련 후기를 충분히 찾지 못했으면',
    '그 항목엔 "관련 후기를 충분히 찾지 못했어요" 한 줄만 적어.',
    '',
    '다른 설명 없이 정확히 이 형식으로만 응답해:',
    '###PROS###',
    '- ...',
    '###CONS###',
    '- ...',
    '###TIPS###',
    '- ...',
  ]
    .filter(Boolean)
    .join('\n');

  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }
  let geminiRes: Response;
  try {
    geminiRes = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=' + geminiKey,
      {
        method: 'POST',
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
        }),
      }
    );
  } catch (e) {
    res.status(502).json({ error: 'Gemini 요청 네트워크 오류: ' + (e as Error).message });
    return;
  }

  if (!geminiRes.ok) {
    console.error('[ai] Gemini 요청 실패 (' + geminiRes.status + '):', (await geminiRes.text()).slice(0, 2000));
    res.status(502).json({ error: geminiFailMessage(geminiRes.status) });
    return;
  }

  const geminiData: any = await geminiRes.json();
  const candidate = geminiData?.candidates?.[0];
  const rawText: string | undefined = Array.isArray(candidate?.content?.parts)
    ? candidate.content.parts
        .map((p: any) => p?.text)
        .filter((t: any) => typeof t === 'string')
        .join('\n')
    : undefined;
  if (!rawText) {
    res.status(502).json({ error: 'Gemini 응답에서 텍스트를 찾지 못했어요.' });
    return;
  }

  const pros = extractBullets(rawText, '###PROS###', ['###CONS###', '###TIPS###']);
  const cons = extractBullets(rawText, '###CONS###', ['###PROS###', '###TIPS###']);
  const tips = extractBullets(rawText, '###TIPS###', ['###PROS###', '###CONS###']);

  if (pros.length === 0 && cons.length === 0 && tips.length === 0) {
    res.status(502).json({ error: 'Gemini 응답 형식을 해석하지 못했어요.' });
    return;
  }

  const chunks = candidate?.groundingMetadata?.groundingChunks;
  const seen = new Set<string>();
  const sources: ReviewSource[] = Array.isArray(chunks)
    ? chunks
        .map((c: any) => c?.web)
        .filter((w: any) => typeof w?.uri === 'string')
        .filter((w: any) => {
          if (seen.has(w.uri)) return false;
          seen.add(w.uri);
          return true;
        })
        .map((w: any) => ({ title: typeof w.title === 'string' && w.title ? w.title : safeHostname(w.uri), uri: w.uri }))
        .slice(0, 6)
    : [];

  const result: ReviewSummaryResult = { pros, cons, tips, sources };

  if (canCache && supabase && placeId) {
    const { error: upsertError } = await supabase
      .from('hotel_review_summary_cache')
      .upsert({ place_id: placeId, result, updated_at: new Date().toISOString() }, { onConflict: 'place_id' });
    if (upsertError) console.error('[hotel-review-summary] 캐싱 실패(응답은 그대로 반환):', upsertError.message);
  }

  res.status(200).json({ ...result, cached: false });
}

/* ══════════════════ 2. AI 일정 짜기 — Day 안의 방문 순서 + 문서에서 도착·출발 찾기 ══════════════════ */
/*
 * Day 배분·식사·숙소 출발/도착은 클라이언트 코드(src/route/planModel.ts)가 정한다. 예전엔 Gemini가
 * Day 배분까지 해서 장소를 빼먹고 도착 시각을 추측했다. 여기서는 (1) 정해진 Day 안의 순서만,
 * (2) 사용자가 올린 문서에서 도착·출발 정보를 "적힌 그대로" 뽑는 일만 한다.
 */

/** 한 Day에 줄 수 있는 장소 상한 — 프롬프트가 무한정 커지지 않게 */
const MAX_DAY_PLACES = 30;

interface PlanPlaceIn {
  id: string;
  name: string;
  category?: string | null;
  mood?: string | null;
  rating?: number | null;
  lat?: number | null;
  lng?: number | null;
  hours?: string[] | null;
}

/** 카테고리별 "보통 이 시간대에 가는 곳" 힌트 — 이동 효율만 보고 시간대 성격을 무시하지 않게 */
const CATEGORY_TIME_HINT: Record<string, string> = {
  '카페': '보통 오전~낮 방문',
  '베이커리': '보통 오전~낮 방문(브런치 성격)',
  '바': '보통 저녁~밤 방문',
  '나이트라이프': '저녁~밤 전용, 낮 시간대는 피할 것',
  '박물관': '오전~오후(폐관 시간 유의)',
  '미술관': '오전~오후(폐관 시간 유의)',
  '공원': '오전~늦은 오후 무난, 노을 명소면 늦은 오후 선호',
  '쇼핑': '오후 시간대 선호',
  '테마파크': '개장 직후(오전 일찍) 시작 권장 — 체류시간이 긺',
};

function planPlaceLine(tag: string, p: PlanPlaceIn): string {
  const bits = [tag + ' ' + String(p.name ?? '').slice(0, 80)];
  if (p.category) bits.push('분류:' + String(p.category).slice(0, 30));
  if (typeof p.rating === 'number') bits.push('평점:' + p.rating);
  if (typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng)) {
    bits.push('좌표:' + p.lat.toFixed(4) + ',' + p.lng.toFixed(4));
  }
  if (Array.isArray(p.hours) && p.hours.length) bits.push('영업시간:' + p.hours.slice(0, 7).map((h) => String(h).slice(0, 60)).join(' / '));
  const hint = p.category ? CATEGORY_TIME_HINT[p.category] : undefined;
  if (hint) bits.push('시간대힌트:' + hint);
  return bits.join(' | ');
}

function pointLine(label: string, p: { name?: unknown; lat?: unknown; lng?: unknown } | null | undefined): string {
  if (!p) return label + ': 정보 없음';
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  const coord = Number.isFinite(lat) && Number.isFinite(lng) ? ' (좌표:' + lat.toFixed(4) + ',' + lng.toFixed(4) + ')' : '';
  return label + ': ' + String(p.name ?? '').slice(0, 80) + coord;
}

const HHMM = /^\d{1,2}:\d{2}$/;

const ROUTE_PLAN_DAY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    order: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['order'],
};

/** 정해진 Day의 장소들을 방문 순서로 — 하나도 빼지 않는다. 다 들어오지 않은 답은 캐시하지 않는다 */
async function handleRoutePlanDay(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const destinationId = String(body.destinationId ?? '').slice(0, 80);
  const destinationName = String(body.destinationName ?? '').slice(0, 80);
  const dayIndex = Number(body.dayIndex);
  const startTime = HHMM.test(String(body.startTime ?? '')) ? String(body.startTime) : '';
  const endTime = HHMM.test(String(body.endTime ?? '')) ? String(body.endTime) : '';
  const places: PlanPlaceIn[] = (Array.isArray(body.places) ? body.places : []).slice(0, MAX_DAY_PLACES);
  const planNotes = body.planNotes ? String(body.planNotes).trim().slice(0, 1000) : '';
  const start = body.start && typeof body.start === 'object' ? body.start : null;
  const end = body.end && typeof body.end === 'object' ? body.end : null;

  if (!destinationId || !Number.isInteger(dayIndex) || dayIndex < 0) {
    res.status(400).json({ error: 'destinationId와 dayIndex가 필요해요.' });
    return;
  }
  if (places.length < 2) {
    res.status(400).json({ error: '순서를 정할 장소가 2곳 이상 필요해요.' });
    return;
  }

  const signature = [
    'v2', dayIndex, startTime, endTime, planNotes,
    pointLine('s', start), pointLine('e', end),
    places.map((p) => String(p.id)).sort().join(','),
  ].join('|');
  const cacheKey = 'route-plan-day:' + destinationId + ':' + dayIndex + ':' + stableHash(signature);

  const supabase = makeSupabase();
  const cached = await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }

  const tagToId = new Map<string, string>();
  const lines = places.map((p, i) => {
    const tag = 'P' + (i + 1);
    tagToId.set(tag, String(p.id));
    return planPlaceLine(tag, p);
  });

  const prompt = [
    '너는 여행 동선 설계 전문가야. 아래는 하루 동안 갈 장소 목록이야. 방문 순서만 정해줘.',
    '',
    planNotes ? '사용자 요청사항(순서에 반영할 수 있는 것만 반영): "' + planNotes + '"' : '',
    destinationName ? '여행지: ' + destinationName : '',
    pointLine('출발 지점', start) + (startTime ? ' — ' + startTime + '부터 움직일 수 있음' : ''),
    pointLine('마지막 도착 지점', end) + (endTime ? ' — ' + endTime + '까지 도착해야 함' : ''),
    '',
    '장소 목록 (대괄호 없이 태그 P숫자로만 지칭):',
    ...lines,
    '',
    '규칙:',
    '- 목록의 **모든 태그를 정확히 한 번씩** order에 넣어. 하나도 빼거나 더하지 마.',
    '- 식사는 따로 끼워 넣으니 신경 쓰지 마.',
    '- 우선순위: (1) 영업시간 안에 방문 (2) 시간대힌트 (3) 같은 지역끼리 묶어 되돌아가지 않는 동선, 출발 지점에서 가까운 곳부터 시작해 마지막 도착 지점 쪽에서 끝나게.',
    '- 이름에 마사지·스파·Spa·Massage가 있으면 늦은 오후~마지막 순서.',
    '- summary는 오늘 동선을 한 문장(40자 이내)으로.',
  ]
    .filter(Boolean)
    .join('\n');

  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }
  const { data, error } = await callGeminiJson('gemini-2.5-flash-lite', geminiKey, prompt, ROUTE_PLAN_DAY_SCHEMA);
  if (error) {
    res.status(502).json({ error });
    return;
  }

  const used = new Set<string>();
  const order: string[] = [];
  for (const t of Array.isArray(data?.order) ? data.order : []) {
    const id = tagToId.get(String(t ?? '').trim().replace(/^\[|\]$/g, ''));
    if (!id || used.has(id)) continue;
    used.add(id);
    order.push(id);
  }
  const complete = order.length === places.length;
  const result = { dayIndex, summary: String(data?.summary ?? '').slice(0, 120), order, complete };

  // 빠진 장소가 있는 답은 저장하지 않는다 — 저장하면 같은 나쁜 답이 계속 다시 나온다
  if (complete) await writePlanCache(supabase, cacheKey, 'route-plan-day', result);
  res.status(200).json({ ...result, cached: false });
}

/* ── 문서에서 이 여행지의 도착·출발 찾기 ── */

const TRIP_ANCHORS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    arrival: {
      type: 'OBJECT',
      nullable: true,
      properties: {
        date: { type: 'STRING' }, time: { type: 'STRING' }, place: { type: 'STRING' },
        mode: { type: 'STRING', enum: ['FLIGHT', 'TRAIN', 'BUS', 'OTHER'] }, source: { type: 'STRING' },
      },
    },
    departure: {
      type: 'OBJECT',
      nullable: true,
      properties: {
        date: { type: 'STRING' }, time: { type: 'STRING' }, place: { type: 'STRING' },
        mode: { type: 'STRING', enum: ['FLIGHT', 'TRAIN', 'BUS', 'OTHER'] }, source: { type: 'STRING' },
      },
    },
  },
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function cleanAnchor(a: any, dates: Set<string>, titles: Set<string>) {
  if (!a || typeof a !== 'object') return null;
  const date = ISO_DATE.test(String(a.date ?? '')) && dates.has(String(a.date)) ? String(a.date) : null;
  const t = String(a.time ?? '').trim();
  const time = HHMM.test(t) ? t.padStart(5, '0') : null;
  const place = String(a.place ?? '').trim().slice(0, 80) || null;
  const mode = ['FLIGHT', 'TRAIN', 'BUS', 'OTHER'].includes(String(a.mode)) ? String(a.mode) : 'OTHER';
  const source = titles.has(String(a.source ?? '')) ? String(a.source) : null;
  if (!date || (!time && !place) || !source) return null;
  return { date, time, place, mode, source };
}

/**
 * 사용자가 올린 문서(제목·메모·AI가 파일에서 뽑은 사실)에서 이 여행지로 들어오는/나가는 이동을 찾는다.
 * 적혀 있지 않은 값은 null — 비행기 출발 시각으로 도착 시각을 계산해 내지 않는다(원칙 3-1).
 */
async function handleTripAnchors(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const destinationName = String(body.destinationName ?? '').trim().slice(0, 80);
  const startDate = String(body.startDate ?? '');
  const endDate = String(body.endDate ?? '');
  const prevName = String(body.prevDestinationName ?? '').trim().slice(0, 80);
  const nextName = String(body.nextDestinationName ?? '').trim().slice(0, 80);
  const docs: Array<{ title: string; lines: string[] }> = (Array.isArray(body.docs) ? body.docs : [])
    .slice(0, 20)
    .map((d: any) => ({
      title: String(d?.title ?? '').trim().slice(0, 100),
      lines: (Array.isArray(d?.lines) ? d.lines : []).slice(0, 20).map((l: unknown) => String(l).slice(0, 300)),
    }))
    .filter((d: { title: string }) => d.title);

  if (!destinationName || !ISO_DATE.test(startDate) || !ISO_DATE.test(endDate) || startDate > endDate) {
    res.status(400).json({ error: '여행지 이름과 날짜가 필요해요.' });
    return;
  }
  if (!docs.length) {
    res.status(200).json({ arrival: null, departure: null, cached: false });
    return;
  }

  // 여행지 기간 앞뒤 하루까지 허용(밤 비행기로 전날 출발 등)
  const dates = new Set<string>();
  const d0 = new Date(startDate + 'T00:00:00Z');
  const d1 = new Date(endDate + 'T00:00:00Z');
  for (let t = d0.getTime() - 86400000; t <= d1.getTime() + 86400000 && dates.size < 40; t += 86400000) {
    dates.add(new Date(t).toISOString().slice(0, 10));
  }
  const titles = new Set(docs.map((d) => d.title));

  const signature = ['v1', destinationName, startDate, endDate, prevName, nextName, JSON.stringify(docs)].join('|');
  const cacheKey = 'trip-anchors:' + stableHash(signature);
  const supabase = makeSupabase();
  const cached = await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }

  const prompt = [
    '아래는 여행자가 올린 예약 문서들에서 뽑은 내용이야. 여행지 "' + destinationName + '"(' + startDate + ' ~ ' + endDate + ')에',
    '들어오는 이동(arrival)과 나가는 이동(departure)을 찾아줘.',
    prevName ? '이 여행지 바로 앞 여행지: ' + prevName : '이 여행지가 여행의 첫 여행지일 수 있음',
    nextName ? '이 여행지 바로 다음 여행지: ' + nextName : '이 여행지가 여행의 마지막 여행지일 수 있음',
    '',
    '규칙 (반드시 지킬 것):',
    '- 문서에 **적혀 있는 값만** 써. 적혀 있지 않으면 그 칸은 비우고, 이동 자체를 못 찾으면 null.',
    '- arrival.time은 ' + destinationName + '에 **도착하는** 시각이야. 출발 시각만 적혀 있으면 time은 비워(비행시간으로 계산하지 마).',
    '- departure.time은 ' + destinationName + '에서 **떠나는** 시각.',
    '- place는 ' + destinationName + ' 쪽 공항·역·터미널 이름을 문서에 적힌 그대로(예: "Praha hlavní nádraží", "바츨라프 하벨 공항").',
    '- date는 YYYY-MM-DD, time은 HH:MM(24시간). source는 근거 문서의 제목을 그대로.',
    '',
    '문서:',
    ...docs.map((d) => '■ ' + d.title + '\n' + d.lines.map((l) => '  - ' + l).join('\n')),
  ]
    .filter(Boolean)
    .join('\n');

  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }
  const { data, error } = await callGeminiJson('gemini-2.5-flash-lite', geminiKey, prompt, TRIP_ANCHORS_SCHEMA);
  if (error) {
    res.status(502).json({ error });
    return;
  }
  const result = { arrival: cleanAnchor(data?.arrival, dates, titles), departure: cleanAnchor(data?.departure, dates, titles) };
  await writePlanCache(supabase, cacheKey, 'trip-anchors', result);
  res.status(200).json({ ...result, cached: false });
}


/* ══════════════════ 3. DAY 세부 계획 (참고용 · 무료 하루 5번, PRO 제한 없음) ══════════════════ */

const DAY_DETAIL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    overview: { type: 'STRING' },
    stops: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          stayMinutes: { type: 'INTEGER' },
          highlights: { type: 'ARRAY', items: { type: 'STRING' } },
          tip: { type: 'STRING' },
          costText: { type: 'STRING' },
        },
        required: ['id'],
      },
    },
    extras: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { time: { type: 'STRING' }, title: { type: 'STRING' }, detail: { type: 'STRING' } },
        required: ['title'],
      },
    },
    budget: {
      type: 'OBJECT',
      properties: {
        lines: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: { label: { type: 'STRING' }, amountText: { type: 'STRING' } },
            required: ['label', 'amountText'],
          },
        },
        totalText: { type: 'STRING' },
      },
    },
    cautions: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['overview', 'stops'],
};

/** 이 DAY 세부 계획의 하루 횟수 — 무료 5번, PRO·관리자는 제한 없음 */
export const DAY_DETAIL_FREE_DAILY = 5;
export const DAY_DETAIL_EXCEEDED_MESSAGE = '오늘 이 DAY 세부 계획을 ' + DAY_DETAIL_FREE_DAILY + '번 다 썼어요. 내일 다시 쓰거나, PRO에서는 제한 없이 쓸 수 있어요.';

/** 통과면 true. 로그인 토큰이 없거나 확인·집계가 실패하면 통과한다(다른 상한과 같은 원칙 — 있으면 좋고 없어도 동작) */
async function spendDayDetailQuota(req: VercelRequest): Promise<boolean> {
  try {
    const supabase = makeSupabase();
    const token = bearerToken(req.headers?.authorization);
    if (!token || !supabase) return true;
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user?.id) return true;
    // userPlan: admin·unlimited와 만료 전 PRO는 'pro'
    if ((await userPlan(supabase, data.user)) === 'pro') return true;
    const { data: allowed, error: rpcError } = await supabase.rpc('spend_api_quota', { p_user: data.user.id, p_kind: 'day-detail', p_limit: DAY_DETAIL_FREE_DAILY });
    if (rpcError) return true;
    return allowed !== false;
  } catch {
    return true;
  }
}

async function handleDayDetail(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const destinationId = String(body.destinationId ?? '');
  const destinationName = String(body.destinationName ?? '');
  const dayIndex = Number(body.dayIndex);
  const dayLabel = String(body.dayLabel ?? '');
  const date = body.date ? String(body.date) : '';
  // 이 여행지의 현지 통화(클라이언트가 이름으로 알아본 값). 모르면 빈 문자열 — 예전엔 THB로 박혀 있어서
  // 방콕이 아닌 곳에서도 AI가 바트로 비용을 적었다. 모르면 AI에게 현지 통화로 적고 이름을 밝히라고 한다.
  const currency = String(body.currency ?? '').trim().toUpperCase().slice(0, 3);
  const currencyBasis = currency ? currency + ' 기준' : '이 여행지의 현지 통화 기준(통화 이름을 꼭 함께 적을 것)';
  const headcount = Number(body.headcount);
  const stops: Array<PlanPlaceIn & { arriveTime?: string | null }> = Array.isArray(body.stops) ? body.stops : [];

  if (!destinationId || !Number.isInteger(dayIndex) || dayIndex < 0) {
    res.status(400).json({ error: 'destinationId와 dayIndex가 필요해요.' });
    return;
  }
  if (stops.length === 0) {
    res.status(400).json({ error: '이 DAY에 담긴 장소가 없어요.' });
    return;
  }

  // 캐시 키 — 그 DAY의 정류지 "순서"까지 반영(순서를 바꾸면 세부 계획도 달라져야 하므로 정렬하지 않는다)
  const signature = [currency, stops.map((s) => s.id + '@' + (s.arriveTime ?? '')).join(',')].join('|');
  const cacheKey = 'day-detail:' + destinationId + ':' + dayIndex + ':' + stableHash(signature);

  const supabase = makeSupabase();
  const cached = await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }

  const tagToId = new Map<string, string>();
  const lines = stops.map((s, i) => {
    const tag = 'S' + (i + 1);
    tagToId.set(tag, s.id);
    return planPlaceLine(tag, s) + (s.arriveTime ? ' | 도착예정:' + s.arriveTime : '');
  });

  const prompt = [
    '너는 여행 플래너야. 아래는 사용자가 이미 확정한 하루 동선이야. 이 순서를 바꾸지 말고,',
    '각 장소에서 무엇을 하면 좋은지 세부 계획과 예상 예산을 짜줘.',
    '',
    destinationName ? '여행지: ' + destinationName : '',
    dayLabel ? '일차: ' + dayLabel : '',
    date ? '날짜: ' + date : '',
    Number.isFinite(headcount) && headcount > 0 ? '인원: ' + headcount + '명' : '',
    '',
    '방문 순서 (반드시 아래 태그 S숫자로만 지칭할 것):',
    ...lines,
    '',
    '요청 사항:',
    '- overview: 이 하루가 어떤 흐름인지 2~3문장으로 설명.',
    '- stops: 각 장소마다 추천 체류시간(stayMinutes, 분 단위), 놓치면 아쉬운 것 2~3개(highlights),',
    '  현장에서 유용한 팁 한 줄(tip), 그 장소에서 드는 예상 비용(costText, ' + currencyBasis + ').',
    '  입장료가 없으면 "무료"라고 적어.',
    '- extras: 위 장소들 사이에 넣으면 좋은 것(식사, 카페 휴식, 이동 중 들를 곳 등)을 시간과 함께 2~4개.',
    '- budget: 교통/식사/입장료/기타로 나눈 1인 기준 예상 지출(lines)과 합계(totalText). ' + currencyBasis + '으로 적고,',
    '  범위로 적어도 좋아(예: "300~500 ' + (currency || '현지통화코드') + '").',
    '- cautions: 이 일정에서 주의할 점(더위, 드레스코드, 혼잡 시간, 현금만 받는 곳 등) 2~4개.',
    '',
    '중요: 비용과 체류시간은 일반적인 수준의 **추정치**야. 확실하지 않은 걸 확정된 사실처럼 쓰지 마.',
    '요금이 자주 바뀌거나 확실치 않으면 그 점을 costText나 cautions에 함께 적어.',
  ]
    .filter(Boolean)
    .join('\n');

  // 이 DAY 세부 계획 전용 하루 횟수 — 무료 5번, PRO·관리자는 제한 없음(2026-11-29 사용자 결정). 캐시에서 나온 결과는 세지 않는다
  if (!(await spendDayDetailQuota(req))) {
    res.status(429).json({ error: DAY_DETAIL_EXCEEDED_MESSAGE, quotaExceeded: true, dayDetailLimit: DAY_DETAIL_FREE_DAILY });
    return;
  }
  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }
  const { data, error } = await callGeminiJson('gemini-2.5-flash-lite', geminiKey, prompt, DAY_DETAIL_SCHEMA);
  if (error) {
    res.status(502).json({ error });
    return;
  }

  const stopsOut = (Array.isArray(data?.stops) ? data.stops : [])
    .map((s: any) => {
      const placeId = tagToId.get(String(s?.id ?? '').trim());
      if (!placeId) return null;
      const stay = Number(s?.stayMinutes);
      return {
        placeId,
        stayMinutes: Number.isFinite(stay) && stay > 0 ? Math.round(stay) : null,
        highlights: (Array.isArray(s?.highlights) ? s.highlights : []).map((h: any) => String(h)).slice(0, 4),
        tip: String(s?.tip ?? ''),
        costText: String(s?.costText ?? ''),
      };
    })
    .filter(Boolean);

  if (stopsOut.length === 0) {
    res.status(502).json({ error: 'AI 응답을 해석하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    return;
  }

  const result = {
    overview: String(data?.overview ?? ''),
    stops: stopsOut,
    extras: (Array.isArray(data?.extras) ? data.extras : [])
      .map((e: any) => ({ time: String(e?.time ?? ''), title: String(e?.title ?? ''), detail: String(e?.detail ?? '') }))
      .filter((e: any) => e.title)
      .slice(0, 6),
    budget: {
      lines: (Array.isArray(data?.budget?.lines) ? data.budget.lines : [])
        .map((l: any) => ({ label: String(l?.label ?? ''), amountText: String(l?.amountText ?? '') }))
        .filter((l: any) => l.label)
        .slice(0, 8),
      totalText: String(data?.budget?.totalText ?? ''),
    },
    cautions: (Array.isArray(data?.cautions) ? data.cautions : []).map((c: any) => String(c)).slice(0, 5),
  };

  await writePlanCache(supabase, cacheKey, 'day-detail', result);
  res.status(200).json({ ...result, cached: false });
}


/* ══════════════════ 5. 장소 한눈에 보기 (TIMELINE 장소 상세 패널) ══════════════════ */

/**
 * 장소 하나를 여행 준비 관점에서 정리한다 — 요약 / 놓치지 말 것 / 가기 전 확인사항을
 * **한 번의 호출로 같이** 받는다(원칙 3-2). 섹션별로 따로 부르면 같은 장소에 대해
 * Gemini를 3번 부르게 되는데, 어차피 같은 맥락을 보고 쓰는 내용이라 나눌 이유가 없다.
 *
 * 캐시 키는 장소 신원(google_place_id 우선) — 유한 집합이라 무한정 늘어나지 않는다(원칙 3-5).
 * 같은 장소를 여러 DAY에 담아도, 다른 멤버가 열어도 캐시가 그대로 재사용된다.
 */
const PLACE_BRIEF_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    keywords: { type: 'ARRAY', items: { type: 'STRING' } },
    bestTime: { type: 'STRING' },
    dontMiss: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { title: { type: 'STRING' }, detail: { type: 'STRING' } },
        required: ['title', 'detail'],
      },
    },
    beforeYouGo: {
      type: 'OBJECT',
      properties: {
        booking: { type: 'STRING' },
        dress: { type: 'STRING' },
        cash: { type: 'STRING' },
        tips: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['booking', 'dress', 'cash', 'tips'],
    },
  },
  required: ['summary', 'keywords', 'bestTime', 'dontMiss', 'beforeYouGo'],
};

async function handlePlaceBrief(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  let name = String(body.name ?? '').trim().slice(0, 120);
  const googlePlaceId = String(body.googlePlaceId ?? '').trim();
  const category = String(body.category ?? '').trim();
  let address = String(body.address ?? '').trim().slice(0, 200);
  const destination = String(body.destination ?? '').trim();
  const rating = Number(body.rating);
  const hours: string[] = Array.isArray(body.hours) ? body.hours.map((h: any) => String(h)) : [];

  if (!name) {
    res.status(400).json({ error: 'name이 필요해요.' });
    return;
  }

  // 장소 신원이 같으면 같은 캐시를 쓴다. place_id가 없는 장소(지도에 직접 찍은 지점, 공항 등)는
  // 이름+주소로 대체 — 좌표까지 넣으면 소수점 흔들림 때문에 같은 장소가 여러 키로 갈라진다.
  const identity = googlePlaceId || name + '|' + address;
  const cacheKey = 'place-brief:' + stableHash(identity);

  // refresh=true면 캐시를 건너뛰고 새로 생성한다 — 예전 응답이 일부 비어 있던 경우
  // (모델이 필드를 빼먹은 결과가 캐시에 박힌 경우) 사용자가 다시 생성할 수 있어야 한다.
  const refresh = body.refresh === true;
  const supabase = makeSupabase();
  const cached = refresh ? null : await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  // 장소 ID가 있으면 캐시 키가 그 ID라 모든 사용자가 같은 결과를 본다 — 이름·주소는 Google에서 확인한 값으로 쓰고,
  // 확인하지 못하면 결과는 돌려주되 캐시에는 남기지 않는다. 장소 ID가 없으면 키가 이름+주소 자체라 예전처럼 캐싱한다.
  let canCache = true;
  if (googlePlaceId) {
    const verified = await lookupPlace(googlePlaceId, process.env.GOOGLE_MAPS_SERVER_KEY, true);
    canCache = !!verified;
    if (verified?.name) name = verified.name;
    if (verified?.address) address = verified.address;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }

  const prompt = [
    '너는 여행 가이드야. 아래 장소를 "여행 가기 전에 이해하고 준비하는" 관점에서 정리해줘.',
    '',
    '장소: ' + name,
    destination ? '여행지: ' + destination : '',
    category ? '분류: ' + category : '',
    address ? '주소: ' + address : '',
    Number.isFinite(rating) && rating > 0 ? '구글 평점: ' + rating : '',
    hours.length ? '영업시간: ' + hours.join(' / ') : '',
    '',
    '요청 사항:',
    '- summary: 이 장소가 어떤 곳인지 3~4문장으로. 여행자가 왜 여기 가는지가 드러나야 해.',
    '  홍보 문구처럼 과장하지 말고 담백하게.',
    '- keywords: 이 장소를 대표하는 짧은 키워드 3~5개 (예: 역사, 전망, 야경). 각 6자 이내.',
    '- bestTime: 언제 가면 가장 좋은지 한 줄 (예: "일몰 1시간 전", "개장 직후 오전").',
    '- dontMiss: 이 장소에서 놓치면 아쉬운 것 3~5개. title은 12자 이내로 짧게,',
    '  detail은 한 줄로 왜 봐야 하는지. 포토스팟·대표 건축물·특정 메뉴·숨은 명소 같은 구체적인 것.',
    '- beforeYouGo: 가기 전에 알아야 할 것.',
    '  booking: 예약이나 입장권이 필요한지 (필요 없으면 "예약 없이 입장" 처럼 명확히).',
    '  dress: 복장 제한이 있는지 (없으면 "제한 없음").',
    '  cash: 현금이 필요한지 카드가 되는지.',
    '  tips: 그 외 준비물·이동·혼잡 관련 팁 2~3개.',
    '',
    '중요: 너는 실시간 정보에 접근할 수 없어. 요금·운영시간·예약 정책은 자주 바뀌니까',
    '확실하지 않은 걸 확정된 사실처럼 쓰지 마. 모르면 "현장 확인 권장"처럼 솔직하게 적어.',
    '이 장소에 대해 아는 게 거의 없으면 없는 내용을 만들어내지 말고 짧게만 써.',
    '',
    '위 항목(summary, keywords, bestTime, dontMiss, beforeYouGo)은 하나도 빠뜨리지 말고 전부 채워.',
    '정말 쓸 내용이 없는 항목이라도 빈 배열/빈 문자열로 두지 말고 "현장 확인 권장"처럼 한 줄이라도 적어.',
  ]
    .filter(Boolean)
    .join('\n');

  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }
  const { data, error } = await callGeminiJson('gemini-2.5-flash-lite', geminiKey, prompt, PLACE_BRIEF_SCHEMA);
  if (error) {
    res.status(502).json({ error });
    return;
  }

  const summary = String(data?.summary ?? '').trim();
  if (!summary) {
    res.status(502).json({ error: 'AI 응답을 해석하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    return;
  }

  const str = (v: any): string => String(v ?? '').trim();
  const result = {
    summary,
    keywords: (Array.isArray(data?.keywords) ? data.keywords : []).map(str).filter(Boolean).slice(0, 5),
    bestTime: str(data?.bestTime),
    dontMiss: (Array.isArray(data?.dontMiss) ? data.dontMiss : [])
      .map((d: any) => ({ title: str(d?.title), detail: str(d?.detail) }))
      .filter((d: any) => d.title)
      .slice(0, 5),
    beforeYouGo: {
      booking: str(data?.beforeYouGo?.booking),
      dress: str(data?.beforeYouGo?.dress),
      cash: str(data?.beforeYouGo?.cash),
      tips: (Array.isArray(data?.beforeYouGo?.tips) ? data.beforeYouGo.tips : []).map(str).filter(Boolean).slice(0, 4),
    },
  };

  if (canCache) await writePlanCache(supabase, cacheKey, 'place-brief', result);
  res.status(200).json({ ...result, cached: false });
}

/* ══════════════════ 6. DOCUMENTS 기반 AI 어시스턴트 ══════════════════ */
/**
 * 두 단계로 나뉜다 — place-brief/route-plan과 같은 이유다(한쪽은 파일 이해가 필요하고
 * 비싼 반면, 다른 한쪽은 텍스트만으로 충분하고 싸다. 섞으면 질문마다 파일을 다시 읽게 된다).
 *
 * 1) doc-digest — 문서 파일(PDF/이미지) 하나를 읽어 "질문에 답할 때 쓸 핵심 사실"만
 *    몇 줄로 뽑아 캐싱한다(문서당 1회, 파일이 바뀌면 재생성 — 설명·예약번호만 고친 것은 클라이언트가 파일 요약과 함께 직접 보낸다). 파일이 없는 문서(제목/
 *    설명/예약번호만 있는 경우)는 클라이언트가 이 엔드포인트를 아예 부르지 않고 그 필드들을
 *    그대로 사실로 쓴다 — Gemini 호출이 필요 없다.
 * 2) doc-qa — 이미 뽑아둔 사실들(문서 digest + 메모 본문)을 질문과 함께 텍스트로만 보내
 *    답을 받는다. 파일을 다시 읽지 않으므로 질문마다 비용이 거의 들지 않는다.
 *
 * 원칙 3-1 — 두 프롬프트 모두 "주어진 사실 안에서만 답하고, 없으면 모른다고 답하라"를
 * 강하게 명시한다. 항공권/숙소 정보는 틀리면 실제로 여행을 망치는 값이라 가장 보수적으로
 * 다뤄야 한다.
 */

/* ── 문서 접근 확인 (doc-digest) ──
 * 문서 파일은 비공개 보관함에 있고 이 함수는 서비스 키로 꺼낸다. 그래서 "누가, 어떤 문서를" 서버가 직접
 * 확인해야 한다 — 화면이 보낸 파일 경로나 문서 id를 그대로 믿으면 남의 여권·항공권을 읽을 수 있다. */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

/** Authorization: Bearer <토큰>에서 토큰만 꺼낸다 */
export function bearerToken(header: string | string[] | undefined): string | null {
  const v = Array.isArray(header) ? header[0] : header;
  if (typeof v !== 'string') return null;
  const m = v.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

/**
 * 문서를 읽어도 되는가 — 그 여행의 멤버여야 하고, 개인 문서면 그 문서 보관함의 주인(로그인 계정)이어야 한다.
 * 계정과 연결되지 않은 옛 개인 문서(주인 user_id가 없음)는 누구 것인지 확인할 수 없어 읽지 않는다.
 */
export function canReadDocument(input: {
  userId: string;
  isMember: boolean;
  visibility: string;
  ownerUserId: string | null;
}): boolean {
  if (!input.isMember) return false;
  if (input.visibility === 'SHARED') return true;
  if (input.visibility === 'PERSONAL') return !!input.ownerUserId && input.ownerUserId === input.userId;
  return false;
}

const DOC_DIGEST_SCHEMA = {
  type: 'OBJECT',
  properties: {
    readable: { type: 'BOOLEAN' },
    facts: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['readable', 'facts'],
};

async function handleDocDigest(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const documentId = String(body.documentId ?? '').trim();
  // 분류는 화면의 한국어 표시 이름이라 화면 값을 쓰되(프롬프트용), 길이를 제한한다
  const categoryLabel = String(body.category ?? '').trim().slice(0, 40);

  if (!isUuid(documentId)) {
    res.status(400).json({ error: 'documentId가 올바르지 않아요.' });
    return;
  }

  const supabase = makeSupabase();
  if (!supabase) {
    // 서비스 롤 키가 없으면 비공개 버킷에서 파일을 받아올 방법이 없다
    res.status(500).json({ error: '문서 저장소 접근 설정이 안 돼 있어요(비어 있는 환경 변수: ' + missingSupabaseEnv(process.env).join(', ') + ').' });
    return;
  }

  // ① 로그인 확인
  const token = bearerToken(req.headers?.authorization);
  if (!token) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return;
  }
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  const userId = authData?.user?.id;
  if (authError || !userId) {
    res.status(401).json({ error: '로그인이 만료됐어요. 다시 로그인해 주세요.' });
    return;
  }

  // ② 문서는 화면이 보낸 값이 아니라 DB에서 직접 읽는다(파일 경로·종류·수정 시각 모두)
  const { data: doc, error: docError } = await supabase
    .from('trip_documents')
    .select('id, trip_id, visibility, owner_id, title, file_path, file_type, updated_at')
    .eq('id', documentId)
    .maybeSingle();
  if (docError || !doc || !doc.file_path) {
    res.status(404).json({ error: '문서를 찾지 못했어요.' });
    return;
  }

  // ③ 그 여행의 멤버인지, 개인 문서면 본인 것인지
  const { data: member } = await supabase
    .from('trip_members')
    .select('id')
    .eq('trip_id', doc.trip_id)
    .eq('user_id', userId)
    .maybeSingle();
  let ownerUserId: string | null = null;
  if (doc.visibility === 'PERSONAL' && doc.owner_id) {
    const { data: owner } = await supabase.from('trip_doc_users').select('user_id').eq('id', doc.owner_id).maybeSingle();
    ownerUserId = owner?.user_id ?? null;
  }
  if (!canReadDocument({ userId, isMember: !!member, visibility: doc.visibility, ownerUserId })) {
    // 남의 문서인지 없는 문서인지 구분해 알려 주지 않는다
    res.status(404).json({ error: '문서를 찾지 못했어요.' });
    return;
  }

  // ④ 확인을 통과한 뒤에만 캐시를 본다 — 앞에서 보면 문서 id만으로 남의 요약을 받아 갈 수 있다
  // 키는 수정 시각이 아니라 **파일**(업로드 경로)이다 — 요약은 파일에서 뽑은 사실이라, 설명·예약번호만 고친 걸로
  // 파일을 다시 읽으면(Gemini 호출·한도) 같은 결과를 다시 만들 뿐이다. 파일을 바꾸면 경로가 새로 생겨 다시 만든다.
  const cacheKey = 'doc-digest:' + stableHash(doc.id + ':' + doc.file_path);
  const cached = await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }

  const title = String(doc.title ?? '');
  const category = categoryLabel;
  const fileType = String(doc.file_type ?? 'application/octet-stream');
  const { data: fileBlob, error: downloadError } = await supabase.storage.from('trip-docs').download(doc.file_path);
  if (downloadError || !fileBlob) {
    res.status(502).json({ error: '문서 파일을 불러오지 못했어요.' });
    return;
  }

  let base64: string;
  try {
    const arrayBuffer = await fileBlob.arrayBuffer();
    base64 = Buffer.from(arrayBuffer).toString('base64');
  } catch (e) {
    res.status(502).json({ error: '문서 파일을 읽지 못했어요: ' + (e as Error).message });
    return;
  }

  const prompt = [
    '너는 여행 문서에서 핵심 사실만 뽑아내는 도우미야.',
    '첨부된 문서(제목: "' + title + '"' + (category ? ', 분류: ' + category : '') + ')를 보고,',
    '나중에 여행자의 질문에 답할 때 참고할 수 있는 핵심 사실만 한국어 짧은 문장 3~8개로 정리해.',
    '',
    '규칙:',
    '- 문서에 실제로 적혀 있는 내용만 써. 추측하거나 지어내지 마.',
    '- 항공권이면: 항공사, 편명, 날짜, 출발/도착 시각, 출발/도착 공항(도시), 예약번호(PNR) 등.',
    '- 숙소 예약이면: 숙소명, 체크인/체크아웃 날짜·시각, 주소, 예약번호 등.',
    '- 보험/비자/티켓 등 다른 문서면 그 문서에서 실제로 중요한 값(보장 내용, 유효기간,',
    '  입장 가능 시간대 등)을 뽑아.',
    '- 한 문장에 한 가지 사실만. "체크인: 10월 26일 15:00"처럼 라벨을 붙이면 더 좋아.',
    '- 첨부된 파일을 읽을 수 없거나(글자가 안 보이는 이미지 등) 이 문서에서 특별히 뽑을',
    '  내용이 없으면 readable을 false로 하고 facts는 빈 배열로 둬. 억지로 채우지 마.',
  ].join('\n');

  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }
  const { data, error } = await callGeminiJson('gemini-2.5-flash-lite', geminiKey, prompt, DOC_DIGEST_SCHEMA, {
    mimeType: fileType,
    base64,
  });
  if (error) {
    res.status(502).json({ error });
    return;
  }

  const result = {
    readable: data?.readable !== false,
    facts: (Array.isArray(data?.facts) ? data.facts : []).map((f: any) => String(f ?? '').trim()).filter(Boolean).slice(0, 8),
  };

  await writePlanCache(supabase, cacheKey, 'doc-digest', result);
  res.status(200).json({ ...result, cached: false });
}

/* ══════════════════ 요금제(무료 · PRO) ══════════════════
 * PRO는 두 곳에서 온다:
 *   1. app_roles(이메일) — admin · unlimited는 운영자·지인이라 PRO 기능도 쓴다
 *   2. user_plans(사용자) — plan='pro'이고 만료 전(expires_at이 비었거나 미래). 지금은 관리자가 SQL로 넣고,
 *      결제를 붙이면 결제 서버가 같은 표에 쓴다(source·expires_at 칸이 그 자리) — supabase/user_plans.sql
 * 표가 아직 없거나 조회가 실패하면 **무료로 본다**(유료 기능을 실수로 열지 않는다).
 */
export type Plan = 'free' | 'pro';

export function planFrom(
  role: string | null | undefined,
  row: { plan?: string | null; expires_at?: string | null } | null | undefined,
  now: number = Date.now()
): Plan {
  if (role === 'admin' || role === 'unlimited') return 'pro';
  if (row?.plan !== 'pro') return 'free';
  if (row.expires_at && !(Date.parse(row.expires_at) > now)) return 'free';
  return 'pro';
}

async function userPlan(sb: SupabaseLike, user: { id: string; email?: string | null }): Promise<Plan> {
  const email = String(user.email ?? '').toLowerCase();
  const [roleRes, planRes] = await Promise.all([
    email ? sb.from('app_roles').select('role').eq('email', email).maybeSingle() : Promise.resolve({ data: null, error: null }),
    sb.from('user_plans').select('plan, expires_at').eq('user_id', user.id).maybeSingle(),
  ]);
  return planFrom((roleRes as any)?.data?.role ?? null, planRes.error ? null : (planRes.data as any));
}

/**
 * PRO 전용 기능(웹 검색·인생샷·영수증 AI·지도 영역 검색)을 썼다는 기록 — 환불 기준 "사용"의 근거(docs/PAYMENT_DESIGN.md 0장·8장).
 * api_usage에 kind 'pro'로 하루 횟수만 남긴다(상한 없음, 7일 보관 = 환불 기간). 기록 실패는 기능을 막지 않는다.
 */
export const PRO_USE_KIND = 'pro';
async function recordProUse(sb: SupabaseLike, userId: string): Promise<void> {
  try {
    await (sb as any).rpc('spend_api_quota', { p_user: userId, p_kind: PRO_USE_KIND, p_limit: 1_000_000 });
  } catch {
    // 표·함수가 없어도 기능은 그대로
  }
}

/* ══════════════════ 짧은 시간 연타 상한 (supabase/api_burst.sql) ══════════════════
 * PRO 사용자도 무분별하게 쓰지 못하게 — 3분 안에 정해진 횟수를 넘기면 풀릴 때까지 막는다(2026-11-25 사용자 요청).
 * 하루 상한(spendDailyQuota)과 별개다. 돈이 드는 외부 호출 직전에만 센다 — 캐시에서 나온 결과는 세지 않는다.
 * 막힌 시도는 횟수를 늘리지 않는다(계속 눌러도 잠금이 길어지지 않고 가장 오래된 시도가 창 밖으로 나가면 풀린다).
 * app_roles의 admin·unlimited(운영자·지인)는 세지 않는다. 표·함수가 없거나 오류면 막지 않는다(없어도 동작).
 */
export const BURST_WINDOW_SECONDS = 180;
export const BURST_LIMITS = { web: 5, 'photo-spots': 4, receipt: 6, 'place-story': 10, 'route-story': 10 } as const;
export type BurstKind = keyof typeof BURST_LIMITS;

/** 막혔을 때 보여 줄 안내 — 풀리기까지 남은 시간을 분·초로 */
export function burstMessage(waitSeconds: number): string {
  const s = Math.max(1, Math.round(waitSeconds));
  const t = s >= 60 ? Math.floor(s / 60) + '분' + (s % 60 ? ' ' + (s % 60) + '초' : '') : s + '초';
  return '짧은 시간에 너무 많이 시도했어요. ' + t + ' 뒤에 다시 시도해 주세요.';
}

/** 0이면 통과, 0보다 크면 막힘(풀리기까지 남은 초) */
export async function spendBurst(sb: SupabaseLike, user: { id: string; email?: string | null }, kind: BurstKind): Promise<number> {
  try {
    const email = String(user.email ?? '').toLowerCase();
    if (email) {
      const { data: role } = await sb.from('app_roles').select('role').eq('email', email).maybeSingle();
      if (role && (role.role === 'admin' || role.role === 'unlimited')) return 0;
    }
    const { data, error } = await (sb as any).rpc('spend_api_burst', {
      p_user: user.id,
      p_kind: kind,
      p_limit: BURST_LIMITS[kind],
      p_window_seconds: BURST_WINDOW_SECONDS,
    });
    if (error) return 0;
    return typeof data === 'number' && data > 0 ? data : 0;
  } catch {
    return 0;
  }
}

/** 막혔으면 429로 답하고 true. 호출한 쪽은 바로 끝낸다 */
function replyIfBurstBlocked(res: VercelResponse, waitSeconds: number): boolean {
  if (waitSeconds <= 0) return false;
  res.status(429).json({ error: burstMessage(waitSeconds), code: 'burst_limited', retryAfter: waitSeconds });
  return true;
}

/** 이용권의 PRO 웹 검색 남은 수에서 1을 뺀다(supabase/payments.sql spend_web_left). 0이면 false. 함수가 없거나 오류면 막지 않는다 */
async function spendWebLeft(sb: SupabaseLike, userId: string): Promise<boolean> {
  try {
    const { data, error } = await (sb as any).rpc('spend_web_left', { p_user: userId });
    return error ? true : data !== false;
  } catch {
    return true;
  }
}

/** 화면이 PRO 표시(잠금·배지)를 정하려고 묻는다. 실제 허용 여부는 기능마다 서버가 다시 확인한다 */
async function handleMyPlan(req: VercelRequest, res: VercelResponse) {
  const supabase = makeSupabase();
  const token = bearerToken(req.headers?.authorization);
  if (!supabase || !token) {
    res.status(200).json({ plan: 'free' });
    return;
  }
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) {
    res.status(200).json({ plan: 'free' });
    return;
  }
  const plan = await userPlan(supabase, data.user);
  // 관리자 표시(요금제 화면의 관리자 칸) — 실제 권한은 결제 서버가 다시 확인한다
  const email = String(data.user.email ?? '').toLowerCase();
  const { data: role } = email ? await supabase.from('app_roles').select('role').eq('email', email).maybeSingle() : { data: null };
  const admin = (role as { role?: string } | null)?.role === 'admin';
  if (plan !== 'pro') {
    res.status(200).json({ plan, ...(admin ? { admin: true } : {}) });
    return;
  }
  // 이용권 정보(만료일·남은 웹 검색) — 관리자·지인 PRO는 줄이 없을 수 있다(그땐 둘 다 null = 제한 없음)
  const { data: row, error: rowError } = await supabase.from('user_plans').select('expires_at, web_left').eq('user_id', data.user.id).maybeSingle();
  const r = rowError ? null : (row as { expires_at?: string | null; web_left?: number | null } | null);
  res.status(200).json({ plan, expiresAt: r?.expires_at ?? null, webLeft: typeof r?.web_left === 'number' ? r.web_left : null, ...(admin ? { admin: true } : {}) });
}

/** PRO 웹 검색 질문의 하루 상한 — 검색 1회마다 비용이 나서 일반 AI 상한(60)과 따로 센다 */
export const WEB_QA_DAILY_LIMIT = 20;
/** 이용권 하나에 들어 있는 웹 검색 수 — 안내 문구용(실제 값은 src/pay/products.ts와 DB가 가진다) */
export const WEB_PER_PASS = 100;

/** 웹 검색 답변 형식: ###ANSWER### 본문 / ###USED### 줄마다 "- 자료 제목"
 * 웹 출처는 답변 아래에 webSources로 따로 보여주므로, 모델이 그래도 문장에 남길 수 있는
 * "(웹)" 표시는 답 텍스트에서 지운다(프롬프트 지시만으론 가끔 안 지켜짐). */
export function parseWebAnswer(text: string): { answer: string; usedTitles: string[] } {
  const a = text.indexOf('###ANSWER###');
  const u = text.indexOf('###USED###');
  const rawAnswer = (a >= 0 ? text.slice(a + 12, u > a ? u : undefined) : u >= 0 ? text.slice(0, u) : text).trim();
  const answer = rawAnswer.replace(/\s*\(웹\)/g, '');
  const usedTitles = u >= 0
    ? text.slice(u + 10).split('\n').map((l) => l.replace(/^\s*[-*•]\s*/, '').trim()).filter((l) => l && l !== '없음').slice(0, 10)
    : [];
  return { answer: answer.slice(0, 2000), usedTitles };
}

const DOC_QA_SCHEMA = {
  type: 'OBJECT',
  properties: {
    answer: { type: 'STRING' },
    usedTitles: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['answer', 'usedTitles'],
};

async function handleDocQA(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const question = String(body.question ?? '').trim();
  const sources: Array<{ title: string; category: string; kind: string; digest: string }> = Array.isArray(body.sources)
    ? body.sources
        .map((s: any) => ({
          title: String(s?.title ?? '').trim(),
          category: String(s?.category ?? '').trim(),
          kind: String(s?.kind ?? 'document').trim(),
          digest: String(s?.digest ?? '').trim(),
        }))
        .filter((s: any) => s.title && s.digest)
    : [];

  if (!question) {
    res.status(400).json({ error: 'question이 필요해요.' });
    return;
  }
  if (body.web === true) {
    await handleDocQAWeb(req, res, question.slice(0, 500), sources.slice(0, 40));
    return;
  }
  if (sources.length === 0) {
    res.status(200).json({
      answer: '아직 참고할 수 있는 문서나 메모가 없어요. DOCUMENTS에 항공권이나 예약증을 올려주시면 그 내용을 보고 답해드릴게요.',
      usedTitles: [],
      cached: false,
    });
    return;
  }

  const cacheKey = 'doc-qa:' + stableHash(question + '||' + sources.map((s) => s.title + ':' + s.digest).join('||'));
  const supabase = makeSupabase();
  const cached = await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }

  const sourceBlock = sources
    .map((s, i) => (i + 1) + '. [' + (s.kind === 'note' ? '메모' : '문서') + '] ' + s.title + (s.category ? ' (' + s.category + ')' : '') + '\n' + s.digest)
    .join('\n\n');

  const prompt = [
    '너는 여행자가 올려둔 문서와 메모를 바탕으로 질문에 답하는 여행 비서야.',
    '아래 [참고 자료]에 적힌 내용 "안에서만" 답해. 자료에 없는 내용은 절대 지어내지 말고,',
    '"문서나 메모에서 확인할 수 없어요"처럼 솔직하게 답해.',
    '',
    '[참고 자료]',
    sourceBlock,
    '',
    '[질문]',
    question,
    '',
    '규칙: 자료 안에 "직접 입력한 정보"가 있으면 그건 여행자가 나중에 고쳐 적은 최신 내용이야.',
    '같은 항목(시간·날짜·예약번호 등)이 파일에서 뽑은 내용과 다르면 직접 입력한 정보를 따라 답해.',
    '',
    '한국어로 간결하게 답하고(1~4문장), 답변에 실제로 사용한 자료의 제목들을 usedTitles 배열에 담아.',
    '사용한 자료가 없으면(모른다고 답한 경우) usedTitles는 빈 배열로 둬.',
  ].join('\n');

  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }
  const { data, error } = await callGeminiJson('gemini-2.5-flash-lite', geminiKey, prompt, DOC_QA_SCHEMA);
  if (error) {
    res.status(502).json({ error });
    return;
  }

  const answer = String(data?.answer ?? '').trim();
  if (!answer) {
    res.status(502).json({ error: 'AI 응답을 해석하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    return;
  }
  const result = {
    answer,
    usedTitles: (Array.isArray(data?.usedTitles) ? data.usedTitles : []).map((t: any) => String(t ?? '').trim()).filter(Boolean),
  };

  await writePlanCache(supabase, cacheKey, 'doc-qa', result);
  res.status(200).json({ ...result, cached: false });
}


/**
 * PRO: 문서·메모 + 웹 검색으로 답한다. 문서에 있는 내용은 문서를 먼저 따르고, 없는 것(운영 시간·입장료·교통 등)만
 * 웹에서 찾는다. 답에 웹 출처를 붙인다.
 *   ① 로그인 ② PRO 확인(아니면 403 pro_required) ③ 하루 상한(web, 20회) ④ Gemini + google_search
 * 개인정보: 문서 요약은 원래 Gemini로 가지만, **검색어에는 이름·예약번호 같은 개인정보를 넣지 말라**고 지시한다.
 * 같은 날 같은 질문·같은 자료면 캐시를 쓴다(날짜를 키에 넣어 다음 날엔 새로 찾는다).
 */
async function handleDocQAWeb(
  req: VercelRequest,
  res: VercelResponse,
  question: string,
  sources: Array<{ title: string; category: string; kind: string; digest: string }>
) {
  const supabase = makeSupabase();
  if (!supabase) {
    res.status(500).json({ error: '서버 설정이 안 돼 있어요(비어 있는 환경 변수: ' + missingSupabaseEnv(process.env).join(', ') + ').' });
    return;
  }
  const token = bearerToken(req.headers?.authorization);
  if (!token) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return;
  }
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) {
    res.status(401).json({ error: '로그인이 만료됐어요. 다시 로그인해 주세요.' });
    return;
  }
  if ((await userPlan(supabase, user)) !== 'pro') {
    res.status(403).json({ error: '웹 검색 답변은 PRO 기능이에요.', code: 'pro_required' });
    return;
  }
  await recordProUse(supabase, user.id);

  const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10); // 한국 날짜
  const cacheKey = 'doc-qa-web:' + day + ':' + stableHash(question + '||' + sources.map((s) => s.title + ':' + s.digest).join('||'));
  const cached = await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }
  // 3분 안 연타 상한 — 캐시 확인 뒤, 돈이 드는 호출 직전(하루 상한·이용권 횟수를 쓰기 전)
  if (replyIfBurstBlocked(res, await spendBurst(supabase, user, 'web'))) return;
  // 웹 검색은 비용이 커서 따로 센다(표가 없거나 오류면 막지 않는다 — 다른 상한과 같은 원칙)
  const { data: allowed, error: quotaError } = await supabase.rpc('spend_api_quota', { p_user: user.id, p_kind: 'web', p_limit: WEB_QA_DAILY_LIMIT });
  if (!quotaError && allowed === false) {
    res.status(429).json({ error: '오늘 웹 검색 질문을 다 썼어요(하루 ' + WEB_QA_DAILY_LIMIT + '번). 내일 다시 이용해 주세요.', quotaExceeded: true });
    return;
  }
  // 이용권당 총 100번(2026-11-24) — 하루 상한을 먼저 본다(하루 상한에 걸리면 이용권 횟수를 쓰지 않게)
  if (!(await spendWebLeft(supabase, user.id))) {
    res.status(429).json({ error: '이용권의 웹 검색을 모두 썼어요. 이용권을 다시 구매하면 ' + WEB_PER_PASS + '번이 더해져요.', code: 'web_left_exhausted', quotaExceeded: true });
    return;
  }

  const sourceBlock = sources.length
    ? sources
        .map((s, i) => (i + 1) + '. [' + (s.kind === 'note' ? '메모' : '문서') + '] ' + s.title + (s.category ? ' (' + s.category + ')' : '') + '\n' + s.digest)
        .join('\n\n')
    : '(올린 문서·메모 없음)';
  const prompt = [
    '너는 여행자를 돕는 여행 비서야. 아래 [내 자료](여행자가 올린 문서·메모)와 웹 검색을 함께 써서 답해.',
    '규칙:',
    '- 예약 시각·예약번호·숙소처럼 [내 자료]에 있는 내용은 [내 자료]를 따른다. "직접 입력한 정보"가 있으면 그게 최신이다.',
    '- [내 자료]에 없는 일반 정보(운영 시간·입장료·교통·날씨 경향·현지 팁 등)는 웹 검색으로 찾아 답한다.',
    '- 웹에서 찾은 내용도 문장에 "(웹)" 같은 표시를 붙이지 말고 자연스럽게 답한다(출처는 답변 아래에 따로 보여준다). 확실하지 않으면 확인이 필요하다고 말한다. 지어내지 않는다.',
    '- 검색어에는 사람 이름·예약번호·여권번호·연락처·이메일을 절대 넣지 않는다. 장소·도시·날짜 같은 일반 정보만 쓴다.',
    '- 한국어로 간결하게(2~6문장).',
    '',
    '[내 자료]',
    sourceBlock,
    '',
    '[질문]',
    question,
    '',
    '형식(다른 말 없이):',
    '###ANSWER###',
    '답변',
    '###USED###',
    '- 답에 실제로 쓴 [내 자료] 제목(없으면 "없음")',
  ].join('\n');

  let geminiRes: Response;
  try {
    geminiRes = await fetch(GEMINI_ENDPOINT + 'gemini-2.5-flash-lite:generateContent?key=' + geminiKey, {
      method: 'POST',
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
    });
  } catch {
    res.status(502).json({ error: 'AI 응답을 받지 못했어요. 잠시 후 다시 시도해 주세요.' });
    return;
  }
  if (!geminiRes.ok) {
    console.error('[ai] doc-qa-web Gemini 실패 (' + geminiRes.status + '):', (await geminiRes.text()).slice(0, 2000));
    res.status(502).json({ error: geminiFailMessage(geminiRes.status) });
    return;
  }
  const data: any = await geminiRes.json();
  const cand = data?.candidates?.[0];
  const text: string = Array.isArray(cand?.content?.parts)
    ? cand.content.parts.map((p: any) => p?.text).filter((t: any) => typeof t === 'string').join('\n')
    : '';
  const parsed = parseWebAnswer(text);
  if (!parsed.answer) {
    res.status(502).json({ error: 'AI 응답을 해석하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    return;
  }
  // 실제로 보낸 자료 제목만 남긴다(AI가 지어낸 제목을 출처로 보여 주지 않게)
  const known = new Set(sources.map((s) => s.title));
  const seen = new Set<string>();
  const webSources = (Array.isArray(cand?.groundingMetadata?.groundingChunks) ? cand.groundingMetadata.groundingChunks : [])
    .map((c: any) => c?.web)
    .filter((w: any) => typeof w?.uri === 'string' && /^https:\/\//.test(w.uri) && !seen.has(w.uri) && seen.add(w.uri))
    .slice(0, 5)
    .map((w: any) => ({ title: String(w.title ?? safeHostname(w.uri)).slice(0, 80), uri: w.uri }));
  const result = { answer: parsed.answer, usedTitles: parsed.usedTitles.filter((t) => known.has(t)), webSources, web: true };
  await writePlanCache(supabase, cacheKey, 'doc-qa-web', result);
  res.status(200).json({ ...result, cached: false });
}


/* ══════════════════ 영수증·결제 화면 읽기 (지갑 "사진으로 추가") ══════════════════
 * 사진 한 장(영수증, 카드 결제 알림, 트래블월렛·토스 이용내역 캡처)에서 결제 건을 뽑는다.
 * - 사진은 **저장하지 않는다**. Gemini로 보내 읽기만 하고 결과(가게·금액·통화·날짜)만 돌려준다.
 * - 저장은 사용자가 화면에서 확인·수정한 뒤 기존 지출 저장 경로로 한다(원칙 3-1: AI 값을 바로 넣지 않음).
 * - 영수증·결제 화면에는 개인정보가 담기므로 Gemini **유료 등급**에서만 켠다 →
 *   환경 변수 RECEIPT_AI_ENABLED=true일 때만 동작(6장).
 */

const RECEIPT_CATEGORIES = ['FLIGHT', 'STAY', 'TRANSPORT', 'FOOD', 'ACTIVITY', 'SHOPPING', 'ETC'] as const;
const RECEIPT_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** base64 길이 상한(약 1MB 이미지) — 화면에서 줄여 보내므로 넉넉하다. Worker CPU(요청당 10ms)도 고려 */
const RECEIPT_MAX_BASE64 = 1_400_000;
const RECEIPT_MAX_ENTRIES = 20;

export interface ReceiptEntry {
  title: string;
  amount: number;
  currency: string | null;
  date: string | null;
  category: (typeof RECEIPT_CATEGORIES)[number];
  /** 화면에 원화 청구액이 같이 보이면 그 값(카드 앱 캡처 등). 없으면 null */
  krwCharged: number | null;
}

/** Gemini가 돌려준 값을 믿지 않고 형식·범위를 다시 거른다 — 모르는 값은 지어내지 않고 null */
export function sanitizeReceiptEntries(raw: unknown): ReceiptEntry[] {
  const list = Array.isArray((raw as any)?.entries) ? (raw as any).entries : [];
  const out: ReceiptEntry[] = [];
  for (const e of list) {
    if (out.length >= RECEIPT_MAX_ENTRIES) break;
    const amount = Number(e?.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) continue;
    const title = String(e?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const cur = typeof e?.currency === 'string' ? e.currency.trim().toUpperCase() : '';
    const date = typeof e?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : null;
    const cat = RECEIPT_CATEGORIES.includes(e?.category) ? e.category : 'ETC';
    const krw = Number(e?.krwCharged);
    out.push({
      title: title || '지출',
      amount: Math.round(amount * 100) / 100,
      currency: /^[A-Z]{3}$/.test(cur) ? cur : null,
      date,
      category: cat,
      krwCharged: Number.isFinite(krw) && krw > 0 && krw <= 1e10 ? Math.round(krw) : null,
    });
  }
  return out;
}

const RECEIPT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    entries: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          amount: { type: 'NUMBER' },
          currency: { type: 'STRING', nullable: true },
          date: { type: 'STRING', nullable: true },
          category: { type: 'STRING', enum: [...RECEIPT_CATEGORIES] },
          krwCharged: { type: 'NUMBER', nullable: true },
        },
        required: ['title', 'amount', 'category'],
      },
    },
  },
  required: ['entries'],
};

async function handleReceiptRead(req: VercelRequest, res: VercelResponse) {
  if (process.env.RECEIPT_AI_ENABLED !== 'true') {
    res.status(503).json({ error: '사진으로 지출 읽기는 아직 준비 중이에요. 직접 입력해 주세요.', disabled: true });
    return;
  }
  const body = (req.body ?? {}) as Record<string, any>;
  const mimeType = String(body.mimeType ?? '');
  const base64 = typeof body.image === 'string' ? body.image : '';
  const hintCurrency = typeof body.currency === 'string' && /^[A-Z]{3}$/.test(body.currency) ? body.currency : null;
  if (!RECEIPT_MIME.has(mimeType) || !base64 || base64.length > RECEIPT_MAX_BASE64 || !/^[A-Za-z0-9+/=]+$/.test(base64.slice(0, 200))) {
    res.status(400).json({ error: '사진 형식이 올바르지 않거나 너무 커요.' });
    return;
  }

  // 로그인한 사람만 — 비용이 드는 AI 호출이다
  const token = bearerToken(req.headers?.authorization);
  const supabase = makeSupabase();
  if (!token || !supabase) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return;
  }
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user?.id) {
    res.status(401).json({ error: '로그인이 만료됐어요. 다시 로그인해 주세요.' });
    return;
  }
  // 영수증·결제 캡처 읽기는 PRO 기능(2026-11-24 사용자 결정). disabled: 화면이 남은 사진을 더 보내지 않게
  if ((await userPlan(supabase, authData.user)) !== 'pro') {
    res.status(403).json({ error: '영수증·결제 캡처로 추가는 PRO 기능이에요. 직접 입력해 주세요.', code: 'pro_required', disabled: true });
    return;
  }
  await recordProUse(supabase, authData.user.id);

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }
  // 3분 안 연타 상한(영수증 읽기는 사진 한 장마다 한 번 센다)
  if (replyIfBurstBlocked(res, await spendBurst(supabase, authData.user, 'receipt'))) return;
  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }

  const prompt = [
    '이 사진은 여행 중 결제 기록이에요: 영수증, 카드 결제 알림, 또는 결제 앱(트래블월렛·토스 등)의 이용내역 화면.',
    '보이는 결제 건을 모두 뽑아 entries에 넣으세요. 이용내역처럼 여러 건이면 건마다 하나씩.',
    '규칙:',
    '- title: 가게·상품 이름(사진에 적힌 이름 그대로, 너무 길면 줄이기)',
    '- amount: 실제로 낸 금액(합계). 영수증이면 품목이 아니라 최종 합계',
    '- currency: 통화 기호·표기로 판단한 ISO 코드(예: ¥→JPY, ฿→THB, €→EUR, 원→KRW). 확실하지 않으면 null' +
      (hintCurrency ? ' (이 여행의 현지 통화는 ' + hintCurrency + '일 가능성이 높음)' : ''),
    '- date: 결제 날짜가 보이면 YYYY-MM-DD, 없으면 null',
    '- category: FOOD(식당·카페), TRANSPORT(교통·택시), STAY(숙소), ACTIVITY(입장권·투어), SHOPPING(쇼핑), FLIGHT(항공), 그 밖 ETC',
    '- krwCharged: 화면에 원화 청구 금액이 따로 보이면 그 숫자, 없으면 null',
    '사진에 없는 값은 절대 지어내지 말고 null로 두세요. 결제 건이 없으면 entries를 빈 배열로.',
  ].join('\n');

  const { data, error } = await callGeminiJson('gemini-2.5-flash-lite', geminiKey, prompt, RECEIPT_SCHEMA, { mimeType, base64 });
  if (error) {
    res.status(502).json({ error });
    return;
  }
  res.status(200).json({ entries: sanitizeReceiptEntries(data) });
}


/* ══════════════════ 인생샷 장소 추천 (주변 탭 "인생샷") ══════════════════
 * Gemini가 웹 검색(그라운딩)으로 이 근처의 사진 명소를 찾아 이름·이유·출처를 준다.
 * - 이름은 **후보**일 뿐이다. 화면이 Google 장소 검색으로 실제로 있는지 다시 확인하고, 못 찾은 이름은 버린다(원칙 3-1).
 * - 웹 검색은 비싼 호출이라 좌표(약 1km 단위)+키워드로 14일 캐시하고, 로그인·하루 AI 상한을 거친다(원칙 3-2).
 */

export interface PhotoSpot {
  name: string;
  reason: string;
}

/** "###SPOTS###" 아래 "- 이름 | 이유" 줄을 읽는다. 형식이 틀린 줄은 버리고 최대 6곳 */
export function parsePhotoSpots(text: string): PhotoSpot[] {
  const idx = text.indexOf('###SPOTS###');
  const body = idx >= 0 ? text.slice(idx + '###SPOTS###'.length) : text;
  const out: PhotoSpot[] = [];
  const seen = new Set<string>();
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    // 약속한 "- " 대신 "* ", "• ", "1. "로 답해도 읽는다(형식이 어긋나 0곳이 되는 것을 막는다)
    const bullet = line.match(/^(?:[-*•·]+|\d+[.)])\s*/);
    if (!bullet || !line.includes('|')) continue;
    const [namePart, ...rest] = line.slice(bullet[0].length).split('|');
    const name = (namePart ?? '').replace(/\*\*/g, '').trim().slice(0, 80);
    const reason = rest.join('|').replace(/\*\*/g, '').trim().slice(0, 80);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, reason });
    if (out.length >= 6) break;
  }
  return out;
}

/* ══════════════════ 도슨트 — 장소 이야기 · 가는 길 이야기 (PRO) ══════════════════
 * Companion "도슨트" 탭용. 관광지는 역사·관람 포인트·팁, 식당은 대표 메뉴·가격대·팁을, 두 장소 사이는
 * 지나가며 놓치기 쉬운 곳의 유래를 알려 준다. 웹 검색(그라운딩)으로 쓰고 출처를 같이 준다.
 * 원칙 3-1: 확인되지 않은 건 쓰지 않고 항목을 비운다 — 가격은 글에 적힌 것만, "참고용"으로 화면에 표시한다.
 * 같은 장소·같은 구간은 모든 사용자가 한 번만 만든다(캐시 키가 장소 신원). PRO 전용이며 호출마다 사용 기록을 남긴다. */

const STORY_STYLE =
  '문체: 여행 블로그처럼 친근한 "~예요/~해요"체. "알아보겠습니다", "~입니다", "다양한", "풍부한" 같은 AI·안내문 투를 쓰지 말고, ' +
  '독자가 가기 전에 "오, 가 보고 싶다" 하고 궁금해지게 구체적인 이름·숫자·장면으로 쓰세요. 이모지는 쓰지 마세요.';

/** 줄 단위 "- 가 | 나 | 다"를 읽는다 — "-", "*", "•", "1." 어느 쪽으로 답해도 받는다 */
export function parseStoryLines(body: string, max: number): string[][] {
  const out: string[][] = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    const bullet = line.match(/^(?:[-*•·]+|\d+[.)])\s*/);
    if (!bullet) continue;
    const parts = line.slice(bullet[0].length).replace(/\*\*/g, '').split('|').map((s) => s.trim());
    if (!parts[0]) continue;
    out.push(parts);
    if (out.length >= max) break;
  }
  return out;
}

function storySection(text: string, name: string): string {
  const m = text.match(new RegExp('###' + name + '###([\\s\\S]*?)(?=###[A-Z]+###|$)'));
  return m ? m[1].trim() : '';
}
const clip = (s: string | undefined, n: number) => String(s ?? '').replace(/\*\*/g, '').trim().slice(0, n);

export interface PlaceStory {
  mode: 'visit' | 'food';
  headline: string;
  intro: string;
  /** visit: 역사 — 시기 | 이야기 */
  history: Array<{ when: string; text: string }>;
  /** visit: 관람 포인트 — 제목 | 설명 */
  points: Array<{ title: string; text: string }>;
  /** food: 대표 메뉴 — 이름 | 설명 | 가격(글에 적힌 경우만) */
  menu: Array<{ name: string; text: string; price: string }>;
  /** food: 1인 가격대(글에 적힌 경우만) */
  priceRange: string;
  tips: string[];
  /** visit: 관람 시간·시간대 */
  time: string;
}

export function parsePlaceStory(text: string, mode: 'visit' | 'food'): PlaceStory {
  return {
    mode,
    headline: clip(storySection(text, 'HEAD').split('\n')[0], 40),
    intro: clip(storySection(text, 'INTRO'), 220),
    history: parseStoryLines(storySection(text, 'HISTORY'), 5).map((p) => ({ when: clip(p[0], 24), text: clip(p.slice(1).join(' '), 110) })).filter((h) => h.text),
    points: parseStoryLines(storySection(text, 'POINTS'), 5).map((p) => ({ title: clip(p[0], 30), text: clip(p.slice(1).join(' '), 120) })).filter((h) => h.text),
    menu: parseStoryLines(storySection(text, 'MENU'), 5).map((p) => ({
      name: clip(p[0], 40),
      text: clip(p[1], 90),
      price: /^[-–—]$/.test(clip(p[2], 30)) ? '' : clip(p[2], 30),
    })),
    priceRange: /^[-–—]?$/.test(clip(storySection(text, 'PRICE'), 40)) ? '' : clip(storySection(text, 'PRICE'), 40),
    tips: parseStoryLines(storySection(text, 'TIPS'), 5).map((p) => clip(p.join(' '), 90)).filter(Boolean),
    time: clip(storySection(text, 'TIME'), 60),
  };
}

export interface RouteStoryPoint {
  name: string;
  /** 어디쯤인지(예: "다리 건너 오른쪽") */
  where: string;
  story: string;
}
export function parseRouteStory(text: string): RouteStoryPoint[] {
  return parseStoryLines(storySection(text, 'POINTS') || text, 3)
    .filter((p) => p.length >= 3)
    .map((p) => ({ name: clip(p[0], 60), where: clip(p[1], 40), story: clip(p.slice(2).join(' '), 150) }))
    .filter((p) => p.name && p.story);
}

function groundingSources(cand: any): Array<{ title: string; uri: string }> {
  const seen = new Set<string>();
  return (Array.isArray(cand?.groundingMetadata?.groundingChunks) ? cand.groundingMetadata.groundingChunks : [])
    .map((c: any) => c?.web)
    .filter((w: any) => typeof w?.uri === 'string' && /^https:\/\//.test(w.uri) && !seen.has(w.uri) && seen.add(w.uri))
    .slice(0, 4)
    .map((w: any) => ({ title: String(w.title ?? safeHostname(w.uri)).slice(0, 80), uri: w.uri }));
}

/** 로그인 · PRO · 사용 기록 · 연타/하루 상한을 한 번에 — 통과하면 사용자, 아니면 이미 응답했으니 null */
async function guardStory(req: VercelRequest, res: VercelResponse, kind: 'place-story' | 'route-story') {
  const supabase = makeSupabase();
  const token = bearerToken(req.headers?.authorization);
  if (!token || !supabase) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return null;
  }
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user?.id) {
    res.status(401).json({ error: '로그인이 만료됐어요. 다시 로그인해 주세요.' });
    return null;
  }
  if ((await userPlan(supabase, authData.user)) !== 'pro') {
    // 무료 샘플 — 장소 이야기만, 하루 GUIDE_SAMPLE_DAILY곳(2026-11-29 사용자 결정). 가는 길 이야기는 PRO 전용.
    // 무료 사용은 PRO 사용 기록(환불 기준)에 넣지 않는다. 집계가 실패하면 PRO 안내로 막는다(유료 기능을 실수로 열지 않는다)
    if (kind === 'place-story') {
      const { data: ok, error: rpcError } = await supabase.rpc('spend_api_quota', { p_user: authData.user.id, p_kind: 'guide-sample', p_limit: GUIDE_SAMPLE_DAILY });
      if (!rpcError && ok !== false) return { supabase, user: authData.user, kind };
    }
    res.status(403).json({ error: kind === 'place-story' ? GUIDE_SAMPLE_USED_MESSAGE : '가는 길 이야기는 PRO 기능이에요.', code: 'pro_required' });
    return null;
  }
  await recordProUse(supabase, authData.user.id);
  return { supabase, user: authData.user, kind };
}

/** 가이드 무료 샘플 — 하루에 장소 이야기 한 곳 */
export const GUIDE_SAMPLE_DAILY = 1;
export const GUIDE_SAMPLE_USED_MESSAGE = '오늘 무료 샘플 ' + GUIDE_SAMPLE_DAILY + '곳을 다 읽었어요. PRO에서는 제한 없이 읽을 수 있어요.';

async function callGrounded(prompt: string, geminiKey: string): Promise<{ text: string; sources: Array<{ title: string; uri: string }> } | { error: string }> {
  let geminiRes: Response;
  try {
    geminiRes = await fetch(GEMINI_ENDPOINT + 'gemini-2.5-flash-lite:generateContent?key=' + geminiKey, {
      method: 'POST',
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
    });
  } catch {
    return { error: 'AI 응답을 받지 못했어요. 잠시 후 다시 시도해 주세요.' };
  }
  if (!geminiRes.ok) {
    console.error('[ai] story Gemini 실패 (' + geminiRes.status + '):', (await geminiRes.text()).slice(0, 2000));
    return { error: geminiFailMessage(geminiRes.status) };
  }
  const data: any = await geminiRes.json();
  const cand = data?.candidates?.[0];
  const text: string = Array.isArray(cand?.content?.parts)
    ? cand.content.parts.map((p: any) => p?.text).filter((t: any) => typeof t === 'string').join('\n')
    : '';
  return { text, sources: groundingSources(cand) };
}

async function handlePlaceStory(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const mode: 'visit' | 'food' = body.mode === 'food' ? 'food' : 'visit';
  const name = String(body.name ?? '').trim().slice(0, 120);
  const address = String(body.address ?? '').trim().slice(0, 200);
  const city = String(body.city ?? '').trim().slice(0, 60);
  const googlePlaceId = String(body.googlePlaceId ?? '').trim().slice(0, 200);
  const category = String(body.category ?? '').trim().slice(0, 40);
  if (!name) {
    res.status(400).json({ error: 'name이 필요해요.' });
    return;
  }
  const g = await guardStory(req, res, 'place-story');
  if (!g) return;

  const identity = googlePlaceId || name + '|' + address;
  const cacheKey = 'place-story:' + mode + ':' + stableHash(identity);
  const cached = await readPlanCache(g.supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }
  if (replyIfBurstBlocked(res, await spendBurst(g.supabase, g.user, 'place-story'))) return;
  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }

  const where = [name, address, city].filter(Boolean).join(', ');
  const prompt = mode === 'visit'
    ? [
        '여행자가 가기 전에 읽어 볼 "관광지 도슨트" 글을 써 주세요. 웹 검색으로 사실을 확인하고 쓰세요.',
        '장소: ' + where + (category ? ' (' + category + ')' : ''),
        STORY_STYLE,
        '규칙:',
        '- 검색으로 확인되지 않는 연도·숫자·이름은 쓰지 말고 그 줄을 빼세요. 추측으로 채우지 마세요.',
        '- 역사는 시기 순으로 3~4줄, 관람 포인트는 "어디서 무엇을 어떻게 보면 좋은지" 3~4개, 팁은 2~3개(시간대·예약·복장·줄 서기)',
        '형식(다른 말 없이 아래 머리말과 줄만):',
        '###HEAD###',
        '(흥미를 끄는 한 줄 제목, 20자 이내)',
        '###INTRO###',
        '(가기 전에 읽으면 설레는 소개 2문장)',
        '###HISTORY###',
        '- 시기 | 일어난 일 한 줄',
        '###POINTS###',
        '- 포인트 이름 | 어디서 무엇을 보면 좋은지',
        '###TIPS###',
        '- 팁 한 줄',
        '###TIME###',
        '(권장 관람 시간과 좋은 시간대 한 줄)',
      ].join('\n')
    : [
        '여행자가 가기 전에 읽어 볼 "식당 안내" 글을 써 주세요. 웹 검색으로 사실을 확인하고 쓰세요.',
        '장소: ' + where + (category ? ' (' + category + ')' : ''),
        STORY_STYLE,
        '규칙:',
        '- 대표 메뉴는 검색 결과에서 실제로 대표로 꼽히는 것만 2~4개. 가격은 글에 적힌 값만 쓰고(통화 기호 포함), 모르면 "-"',
        '- 1인 가격대도 근거가 있을 때만. 모르면 "-"',
        '- 팁은 2~3개(주문 요령·자리·대기·예약·결제 방식 등 확인된 것만)',
        '형식(다른 말 없이 아래 머리말과 줄만):',
        '###HEAD###',
        '(흥미를 끄는 한 줄 제목, 20자 이내)',
        '###INTRO###',
        '(어떤 가게인지 2문장)',
        '###MENU###',
        '- 메뉴 이름 | 어떤 메뉴인지 한 줄 | 가격 또는 -',
        '###PRICE###',
        '(1인 가격대 또는 -)',
        '###TIPS###',
        '- 팁 한 줄',
      ].join('\n');

  const r = await callGrounded(prompt, geminiKey);
  if ('error' in r) {
    res.status(502).json({ error: r.error });
    return;
  }
  const story = parsePlaceStory(r.text, mode);
  const enough = mode === 'visit' ? story.points.length + story.history.length > 0 : story.menu.length + story.tips.length > 0;
  const result = { story, sources: r.sources };
  // 비어 있는 답은 저장하지 않는다 — 저장하면 같은 빈 답이 계속 다시 나온다
  if (enough) await writePlanCache(g.supabase, cacheKey, 'place-story', result);
  res.status(enough ? 200 : 502).json(enough ? result : { error: '이 장소의 이야기를 찾지 못했어요.' });
}

async function handleRouteStory(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const pt = (v: any) => {
    const lat = Number(v?.lat);
    const lng = Number(v?.lng);
    return { name: String(v?.name ?? '').trim().slice(0, 100), lat, lng, ok: Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 };
  };
  const from = pt(body.from);
  const to = pt(body.to);
  const mode = ['WALK', 'TRANSIT', 'TAXI'].includes(String(body.mode)) ? String(body.mode) : 'WALK';
  const city = String(body.city ?? '').trim().slice(0, 60);
  if (!from.ok || !to.ok || !from.name || !to.name) {
    res.status(400).json({ error: '출발·도착 장소가 필요해요.' });
    return;
  }
  const g = await guardStory(req, res, 'route-story');
  if (!g) return;

  const key = (p: { lat: number; lng: number }) => p.lat.toFixed(3) + ',' + p.lng.toFixed(3);
  const cacheKey = 'route-story:' + stableHash(key(from) + '>' + key(to) + ':' + mode);
  const cached = await readPlanCache(g.supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }
  if (replyIfBurstBlocked(res, await spendBurst(g.supabase, g.user, 'route-story'))) return;
  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }

  const prompt = [
    '여행자가 두 곳 사이를 ' + (mode === 'WALK' ? '걸어서' : mode === 'TRANSIT' ? '대중교통으로' : '차로') + ' 이동해요. 가는 길에 스쳐 지나가기 쉬운, 알고 보면 재미있는 곳을 짚어 주세요. 웹 검색으로 확인하고 쓰세요.',
    '출발: ' + from.name + ' (좌표 ' + from.lat.toFixed(4) + ',' + from.lng.toFixed(4) + ')' + (city ? ' · ' + city : ''),
    '도착: ' + to.name + ' (좌표 ' + to.lat.toFixed(4) + ',' + to.lng.toFixed(4) + ')',
    STORY_STYLE,
    '규칙:',
    '- 두 좌표를 잇는 길 양옆 약 300m 안에 실제로 있는 건물·광장·다리·동상·골목·가게만 최대 3곳. 이름은 Google 지도에서 검색되는 공식 이름으로',
    '- 이름의 유래, 왜 유명한지, 거기에 무엇이 있는지를 한두 문장으로. 검색으로 확인되지 않으면 그 곳은 빼세요. 하나도 없으면 비워 두세요.',
    '- 출발지·도착지 자체는 넣지 마세요.',
    '형식(다른 말 없이):',
    '###POINTS###',
    '- 장소 이름 | 어디쯤인지 짧게(예: 다리를 건너면 오른쪽) | 유래·이야기',
  ].join('\n');

  const r = await callGrounded(prompt, geminiKey);
  if ('error' in r) {
    res.status(502).json({ error: r.error });
    return;
  }
  const points = parseRouteStory(r.text);
  const result = { points, sources: r.sources };
  // 비어 있어도(가는 길에 짚을 곳이 없음) 정상이라 저장한다 — 같은 구간을 다시 검색하지 않게
  await writePlanCache(g.supabase, cacheKey, 'route-story', result);
  res.status(200).json(result);
}

/**
 * PRO 기능을 썼다는 기록만 남긴다 — 서버를 거치지 않는 PRO 기능(지도 영역 검색: 브라우저가 구글을 직접 부른다)이
 * 환불 판단의 "사용" 근거에서 빠지지 않게(docs/PAYMENT_DESIGN.md 0장). 무료 사용자는 403이고, 기록은 api_usage 'pro'에 하루 횟수만 쌓인다.
 */
async function handleProUse(req: VercelRequest, res: VercelResponse) {
  const supabase = makeSupabase();
  const token = bearerToken(req.headers?.authorization);
  if (!token || !supabase) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return;
  }
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user?.id) {
    res.status(401).json({ error: '로그인이 만료됐어요. 다시 로그인해 주세요.' });
    return;
  }
  if ((await userPlan(supabase, authData.user)) !== 'pro') {
    res.status(403).json({ error: 'PRO 기능이에요.', code: 'pro_required' });
    return;
  }
  await recordProUse(supabase, authData.user.id);
  res.status(200).json({ ok: true });
}

async function handlePhotoSpots(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as Record<string, any>;
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const city = String(body.city ?? '').trim().slice(0, 60);
  const keyword = String(body.keyword ?? '').trim().slice(0, 40);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    res.status(400).json({ error: '위치가 올바르지 않아요.' });
    return;
  }

  const supabase = makeSupabase();
  const token = bearerToken(req.headers?.authorization);
  if (!token || !supabase) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return;
  }
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user?.id) {
    res.status(401).json({ error: '로그인이 만료됐어요. 다시 로그인해 주세요.' });
    return;
  }
  // 인생샷은 PRO 기능(2026-11-24 사용자 결정) — 캐시 결과를 돌려주기 전에 확인한다
  if ((await userPlan(supabase, authData.user)) !== 'pro') {
    res.status(403).json({ error: '인생샷은 PRO 기능이에요.', code: 'pro_required' });
    return;
  }
  await recordProUse(supabase, authData.user.id);

  // 약 1km 단위로 묶어 같은 동네·같은 키워드는 다시 검색하지 않는다
  const cacheKey = 'photo-spots:' + lat.toFixed(2) + ',' + lng.toFixed(2) + ':' + keyword.toLowerCase();
  const cached = await readPlanCache(supabase, cacheKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' });
    return;
  }
  // 3분 안 연타 상한 — 캐시 확인 뒤, 돈이 드는 호출 직전
  if (replyIfBurstBlocked(res, await spendBurst(supabase, authData.user, 'photo-spots'))) return;
  if (!(await spendDailyQuota(req, 'ai'))) {
    res.status(429).json({ error: QUOTA_EXCEEDED_MESSAGE, quotaExceeded: true });
    return;
  }

  const prompt = [
    '여행자가 지금 이 근처에서 "인생샷"(인스타그램에 올릴 만큼 사진이 잘 나오는 곳)을 찍을 장소를 찾고 있어요.',
    '위치: 위도 ' + lat.toFixed(4) + ', 경도 ' + lng.toFixed(4) + (city ? ' (' + city + ')' : ''),
    keyword ? '찾는 분위기·키워드: ' + keyword : '',
    '웹 검색으로 이 위치에서 대략 3km 안에 있는, 실제로 사진 명소로 알려진 장소를 최대 6곳 찾아 주세요.',
    '규칙:',
    '- 장소 이름은 Google 지도에서 검색되는 공식 이름(현지어 또는 영어)으로',
    '- 이유는 한국어 40자 이내로, 왜 사진이 잘 나오는지(배경·시간대 등)',
    '- 실제로 존재하는지 확실하지 않은 곳은 넣지 마세요',
    '형식(다른 말 없이):',
    '###SPOTS###',
    '- 장소 이름 | 이유',
  ].filter(Boolean).join('\n');

  let geminiRes: Response;
  try {
    geminiRes = await fetch(GEMINI_ENDPOINT + 'gemini-2.5-flash-lite:generateContent?key=' + geminiKey, {
      method: 'POST',
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
    });
  } catch {
    res.status(502).json({ error: 'AI 응답을 받지 못했어요. 잠시 후 다시 시도해 주세요.' });
    return;
  }
  if (!geminiRes.ok) {
    console.error('[ai] photo-spots Gemini 실패 (' + geminiRes.status + '):', (await geminiRes.text()).slice(0, 2000));
    res.status(502).json({ error: geminiFailMessage(geminiRes.status) });
    return;
  }
  const data: any = await geminiRes.json();
  const cand = data?.candidates?.[0];
  const text: string = Array.isArray(cand?.content?.parts)
    ? cand.content.parts.map((p: any) => p?.text).filter((t: any) => typeof t === 'string').join('\n')
    : '';
  const spots = parsePhotoSpots(text);

  const seen = new Set<string>();
  const sources = (Array.isArray(cand?.groundingMetadata?.groundingChunks) ? cand.groundingMetadata.groundingChunks : [])
    .map((c: any) => c?.web)
    .filter((w: any) => typeof w?.uri === 'string' && /^https:\/\//.test(w.uri) && !seen.has(w.uri) && seen.add(w.uri))
    .slice(0, 5)
    .map((w: any) => ({ title: String(w.title ?? safeHostname(w.uri)).slice(0, 80), uri: w.uri }));

  const result = { spots, sources };
  if (spots.length) await writePlanCache(supabase, cacheKey, 'photo-spots', result);
  res.status(200).json(result);
}
