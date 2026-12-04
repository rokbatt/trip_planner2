/**
 * ROUTE 동선 영속화 + 협업 동기화.
 *
 * Claude.md의 기존 패턴(destinations.ts)을 그대로 따른다 —
 * **마이그레이션(supabase/route_plan.sql)을 아직 실행하지 않았어도 앱이 정상 동작**해야 하므로,
 * 테이블이 없으면 조용히 "세션 메모리 전용" 모드로 떨어진다(기존 동작과 동일).
 *
 * 저장 단위
 *   route_days  : 여행지 안의 하루 (day_index 0 = DAY 1)
 *   route_stops : 그 하루의 방문 순서. 숙소(basecamp)는 stay_segments가 이미 갖고 있으므로
 *                 저장하지 않고 화면에서 항상 맨 앞에 붙인다.
 *
 * 동시 편집: 저장은 "그 DAY의 정류지 전체를 지우고 다시 넣기"(replace) 방식이라 단순하지만,
 * 그대로 두면 늦게 저장한 쪽이 다른 멤버의 변경을 덮어쓴다. 그래서 호출부(route.ts)는 저장 전에
 * 항상 DB의 현재 상태를 불러와 routeMerge.ts로 3자 병합한 결과를 저장한다. 여기서는 (1) 내
 * 저장끼리 겹쳐 중복 행이 생기지 않게 한 번에 하나씩만 실행하고, (2) 지우기만 되고 넣기가
 * 실패한 경우를 호출부가 알 수 있게 구분해 돌려준다.
 */

import { supabase } from '../supabase';
import type { Database } from '../types/database';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { mapStopKeys, hasKeyChanges } from './progressRemap';
import type { DayShape } from '../trips/destinations';

type RouteDayRow = Database['public']['Tables']['route_days']['Row'];
type RouteStopRow = Database['public']['Tables']['route_stops']['Row'];

/** 화면이 쓰는 정류지 표현 (place_id 기반 + 지도에 직접 찍은 임시 지점 모두 수용) */
export interface StoredStop {
  placeId: string | null;
  customName: string | null;
  customLat: number | null;
  customLng: number | null;
  arriveTime: string | null;
  memo: string | null;
  travelMode: string | null;
  /** 비어있으면 일반 정류지, 있으면 "숙소 들르기" 같은 특수 목적 스탑의 목적 텍스트 */
  purpose: string | null;
  /** 사용자가 직접 정한 체류시간(분). 없으면 화면이 카테고리 기본값(추정치)을 쓴다 */
  customDwellMin: number | null;
}

export interface StoredDay {
  dayIndex: number;
  stops: StoredStop[];
}

/** 저장소를 쓸 수 있는지 — false면 세션 메모리 전용(마이그레이션 전) */
let storageAvailable: boolean | null = null;
export function isRouteStorageReady(): boolean {
  return storageAvailable === true;
}

/** Postgres "relation does not exist" — 마이그레이션 전임을 뜻함 */
function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '42P01' || /relation .* does not exist/i.test(error.message ?? '');
}

/** PostgREST "스키마 캐시에 그 컬럼이 없음" — 아직 안 돌린 마이그레이션 하나가 있다는 뜻
 *  (route_stop_purpose.sql, route_stop_custom_dwell.sql처럼 나중에 컬럼만 추가하는 경우).
 *  이 컬럼 하나가 없다고 저장 전체를 실패시키지 않고, 어떤 컬럼이 없는지 이름을 뽑아
 *  그 필드만 빼고 재시도한다(여러 마이그레이션이 밀려 있어도 하나씩 벗겨내며 재시도). */
function missingColumnName(error: { code?: string; message?: string } | null): string | null {
  const m = /Could not find the '(.+?)' column/i.exec(error?.message ?? '');
  return m ? m[1] : null;
}

/* ══════════════ 불러오기 ══════════════ */

/**
 * 이 여행지의 저장된 동선을 전부 불러온다.
 * 반환이 null이면 "읽지 못함"(마이그레이션 전이거나 일시적 오류) — 호출부는 아무것도 지우지 않고
 * 기존 초기값 로직을 쓰거나 나중에 다시 시도한다.
 */
export async function loadRoutePlan(destinationId: string): Promise<StoredDay[] | null> {
  const { data: dayRows, error: dayErr } = await supabase
    .from('route_days')
    .select('*')
    .eq('destination_id', destinationId)
    .order('day_index', { ascending: true });

  if (dayErr) {
    if (isMissingTable(dayErr)) {
      storageAvailable = false;
      return null;
    }
    console.error('[Route] route_days 로드 실패:', dayErr.message);
    return null;
  }
  storageAvailable = true;

  const days = (dayRows ?? []) as RouteDayRow[];
  if (days.length === 0) return [];

  const { data: stopRows, error: stopErr } = await supabase
    .from('route_stops')
    .select('*')
    .in('route_day_id', days.map((d) => d.id))
    .order('sort_order', { ascending: true });

  if (stopErr) {
    // 정류지 조회만 실패한 걸 "모든 DAY가 비었다"로 돌려주면, 호출부가 친구가 동선을 싹 비운 것으로
    // 오해해 내 화면을 비우거나 빈 상태로 덮어쓴다. 읽지 못했다고(null) 알려서 아무것도 쓰지 않게 한다.
    console.error('[Route] route_stops 로드 실패:', stopErr.message);
    return null;
  }

  const byDay = new Map<string, StoredStop[]>();
  ((stopRows ?? []) as RouteStopRow[]).forEach((s) => {
    const list = byDay.get(s.route_day_id) ?? [];
    list.push({
      placeId: s.place_id,
      customName: s.custom_name,
      customLat: s.custom_lat,
      customLng: s.custom_lng,
      arriveTime: s.arrive_time,
      memo: s.memo,
      travelMode: s.travel_mode,
      purpose: s.stop_purpose ?? null,
      customDwellMin: s.custom_dwell_min ?? null,
    });
    byDay.set(s.route_day_id, list);
  });

  return days.map((d) => ({ dayIndex: d.day_index, stops: byDay.get(d.id) ?? [] }));
}

/* ══════════════ 저장 ══════════════ */

/** 해당 DAY 행을 확보(없으면 생성)하고 id를 반환 */
async function ensureDayRow(tripId: string, destinationId: string, dayIndex: number): Promise<string | null> {
  const { data: found, error: findErr } = await supabase
    .from('route_days')
    .select('id')
    .eq('destination_id', destinationId)
    .eq('day_index', dayIndex)
    .maybeSingle();

  if (findErr) {
    if (isMissingTable(findErr)) { storageAvailable = false; return null; }
    console.error('[Route] route_days 조회 실패:', findErr.message);
    return null;
  }
  if (found) return found.id;

  const { data: created, error: insErr } = await supabase
    .from('route_days')
    .insert({ trip_id: tripId, destination_id: destinationId, day_index: dayIndex })
    .select('id')
    .single();

  if (insErr) {
    if (isMissingTable(insErr)) { storageAvailable = false; return null; }
    // unique 제약 충돌 = 다른 멤버가 같은 순간에 만든 것 → 다시 조회해서 그 행을 쓴다
    const { data: retry } = await supabase
      .from('route_days')
      .select('id')
      .eq('destination_id', destinationId)
      .eq('day_index', dayIndex)
      .maybeSingle();
    if (retry) return retry.id;
    console.error('[Route] route_days 생성 실패:', insErr.message);
    return null;
  }
  return created?.id ?? null;
}

/**
 * 저장 결과.
 *  - 'ok'      : DB가 넘긴 stops와 같아졌다
 *  - 'failed'  : 아무것도 바뀌지 않았다(지우기 전에 실패)
 *  - 'partial' : 지우기까지만 되고 넣기가 실패했다 → DB의 그 DAY가 비어 있을 수 있다
 */
export type SaveResult = 'ok' | 'failed' | 'partial';

/** 저장은 한 번에 하나씩만 — 두 저장이 겹치면 "지우기, 지우기, 넣기, 넣기"로 엇갈려 같은 장소가
 *  두 번 들어간다(중복으로 담기는 버그). 앞 저장이 실패해도 다음 저장은 계속 진행한다. */
let saveQueue: Promise<unknown> = Promise.resolve();

/** 한 DAY의 정류지를 통째로 교체 저장 (호출부가 미리 DB 상태와 병합해 넘긴다) */
export function saveRouteDay(
  tripId: string,
  destinationId: string,
  dayIndex: number,
  stops: StoredStop[]
): Promise<SaveResult> {
  const run = saveQueue.then(() => replaceRouteDay(tripId, destinationId, dayIndex, stops));
  saveQueue = run.catch(() => undefined);
  return run;
}

async function replaceRouteDay(
  tripId: string,
  destinationId: string,
  dayIndex: number,
  stops: StoredStop[]
): Promise<SaveResult> {
  if (storageAvailable === false) return 'failed';

  const dayId = await ensureDayRow(tripId, destinationId, dayIndex);
  if (!dayId) return 'failed';

  // 지우기 전의 순서 — 도착·출발 기록을 새 순서로 옮기려고 필요하다(저장 뒤 remapProgress)
  const before = await readStoredOrder(dayId);

  const { error: delErr } = await supabase.from('route_stops').delete().eq('route_day_id', dayId);
  if (delErr) {
    if (isMissingTable(delErr)) { storageAvailable = false; return 'failed'; }
    console.error('[Route] route_stops 삭제 실패:', delErr.message);
    return 'failed';
  }

  if (stops.length === 0) {
    await remapProgress(destinationId, dayIndex, before, []);
    return 'ok';
  }

  const rows = stops.map((s, i) => ({
    route_day_id: dayId,
    trip_id: tripId,
    place_id: s.placeId,
    sort_order: i,
    arrive_time: s.arriveTime,
    memo: s.memo,
    travel_mode: s.travelMode,
    custom_name: s.placeId ? null : s.customName,
    custom_lat: s.placeId ? null : s.customLat,
    custom_lng: s.placeId ? null : s.customLng,
    stop_purpose: s.purpose,
    custom_dwell_min: s.customDwellMin,
  }));

  // 아직 안 돌린 마이그레이션(stop_purpose, custom_dwell_min 등)이 여러 개 밀려 있어도
  // 하나씩 빼며 재시도 — 그 필드만 빠질 뿐 나머지 동선 저장은 그대로 되게(마이그레이션 전에도
  // 앱은 동작해야 한다는 원칙). 컬럼이 실제로 몇 개 없든 끝나야 하므로 rows의 필드 수만큼만 돈다.
  // 이 시점엔 이미 지운 뒤라, 여기서 실패하면 DB의 그 DAY가 비어버린다 — 일시적인 네트워크 오류면
  // 잠깐 뒤 다시 넣어 보고, 그래도 안 되면 'partial'로 알려 호출부가 내 화면을 정본으로 복구하게 한다.
  let attemptRows: Record<string, unknown>[] = rows;
  let transientRetries = 2;
  for (let attempt = 0; attempt <= Object.keys(rows[0] ?? {}).length + transientRetries; attempt++) {
    // 컬럼을 동적으로 빼고 넣는 재시도라 정확한 Insert 모양과 맞는지는 타입으로 보장할 수 없다
    // (뺄 컬럼 이름을 실행 중에야 알게 되므로) — 이 호출 하나만 any로 좁혀서 나머지는 그대로 둔다.
    const { error: insErr } = await supabase.from('route_stops').insert(attemptRows as any);
    if (!insErr) {
      await remapProgress(destinationId, dayIndex, before, stops);
      return 'ok';
    }
    const missing = missingColumnName(insErr);
    if (!missing) {
      console.error('[Route] route_stops 저장 실패:', insErr.message);
      if (transientRetries-- > 0) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      return 'partial';
    }
    attemptRows = attemptRows.map((row) => {
      const { [missing]: _drop, ...rest } = row;
      return rest;
    });
  }
  return 'partial';
}

/** 지금 DB에 저장된 그 DAY의 정류지 순서(식별 값만). 못 읽으면 null — 그땐 기록을 건드리지 않는다 */
async function readStoredOrder(dayId: string): Promise<Array<{ placeId: string | null; customName: string | null }> | null> {
  const { data, error } = await supabase
    .from('route_stops')
    .select('place_id, custom_name, sort_order')
    .eq('route_day_id', dayId)
    .order('sort_order', { ascending: true });
  if (error) return null;
  return (data ?? []).map((r) => ({ placeId: r.place_id, customName: r.custom_name }));
}

/**
 * 순서가 바뀐 DAY의 도착·출발 기록(trip_stop_progress)을 새 정류지 키로 옮긴다.
 * 키에 "그 DAY 안의 순서"가 들어 있어서, 그냥 두면 순서를 바꾼 뒤 기록이 엉뚱한 장소에 붙는다
 * (route/progressRemap.ts). 모바일·ROUTE·TIMELINE 어디서 저장하든 여기를 지나므로 한 곳에서 처리한다.
 * 기록 테이블이 없거나(마이그레이션 전) 읽기에 실패하면 조용히 넘어간다 — 동선 저장이 우선이다.
 */
async function remapProgress(
  destinationId: string,
  dayIndex: number,
  before: Array<{ placeId: string | null; customName: string | null }> | null,
  after: ReadonlyArray<{ placeId: string | null; customName: string | null }>
): Promise<void> {
  if (!before || before.length === 0) return;
  const mapping = mapStopKeys(dayIndex, before, after.map((s) => ({ placeId: s.placeId, customName: s.placeId ? null : s.customName })));
  if (!hasKeyChanges(mapping)) return;

  const { data: rows, error } = await supabase
    .from('trip_stop_progress')
    .select('*')
    .eq('destination_id', destinationId)
    .eq('day_index', dayIndex);
  if (error || !rows?.length) return;

  const moved = rows.filter((r) => mapping.has(r.stop_key) && mapping.get(r.stop_key) !== r.stop_key);
  if (!moved.length) return;

  // 한꺼번에 지우고 새 키로 다시 넣는다 — 하나씩 키를 바꾸면 맞바꾼 두 칸이 서로의 키에 부딪힌다
  const { error: delErr } = await supabase.from('trip_stop_progress').delete().in('id', moved.map((r) => r.id));
  if (delErr) { console.warn('[Route] 진행 기록 정리 실패:', delErr.message); return; }

  const inserts = moved
    .filter((r) => mapping.get(r.stop_key) != null)
    .map(({ id: _id, ...r }) => ({ ...r, stop_key: mapping.get(r.stop_key)! }));
  if (!inserts.length) return;
  const { error: insErr } = await supabase.from('trip_stop_progress').insert(inserts);
  if (insErr) console.warn('[Route] 진행 기록 이동 실패:', insErr.message);
}

/**
 * 여행지가 바뀌는 날(프라하 12/20 → 비엔나 12/20)은 **하루**다. 그 하루는 앞 여행지의 마지막 날이 가져가므로
 * (DayShape), 비엔나의 day_index 0에 예전에 저장된 정류지는 프라하 마지막 날 뒤에 이어 붙여 읽고,
 * 프라하 마지막 날을 저장할 때 비엔나 day_index 0은 비운다. 읽기·저장·초기화는 모두 이 *Shaped 함수를 지난다.
 */
/** 읽어 온 두 여행지의 동선을 DayShape대로 맞춘다(순수) — 앞 여행지에 넘긴 날은 빼고, 다음 여행지의 첫 날은 마지막 날 뒤에 붙인다 */
export function shapeStoredPlan(own: StoredDay[], next: StoredDay[] | null, shape: DayShape, prev: StoredDay[] | null = null): StoredDay[] {
  let out = shape.base > 0 ? own.filter((d) => d.dayIndex >= shape.base) : own;
  // 앞 여행지와 함께 보여주는 첫 날: 앞 여행지 마지막 날 행 + (예전에 이 여행지 첫 날에 저장된) 정류지
  if (shape.sharedPrev) {
    const lastIdx = shape.sharedPrev.lastIndex;
    const merged = [
      ...(prev?.find((d) => d.dayIndex === lastIdx)?.stops ?? []),
      ...(out.find((d) => d.dayIndex === 0)?.stops ?? []),
    ];
    out = out.filter((d) => d.dayIndex !== 0);
    if (merged.length > 0) out = [{ dayIndex: 0, stops: merged }, ...out];
  }
  const first = shape.absorbedNext ? next?.find((d) => d.dayIndex === 0)?.stops ?? [] : [];
  if (first.length > 0) {
    const last = out.find((d) => d.dayIndex === shape.lastIndex);
    out = last
      ? out.map((d) => (d === last ? { ...d, stops: [...d.stops, ...first] } : d))
      : [...out, { dayIndex: shape.lastIndex, stops: first }];
  }
  return out;
}

export async function loadRoutePlanShaped(destinationId: string, shape: DayShape): Promise<StoredDay[] | null> {
  const plan = await loadRoutePlan(destinationId);
  if (!plan) return null;
  let next: StoredDay[] | null = null;
  if (shape.absorbedNext) {
    next = await loadRoutePlan(shape.absorbedNext.id);
    if (!next) return null; // 읽지 못했으면 "비었다"로 오해하지 않게 실패로 돌려준다
  }
  let prev: StoredDay[] | null = null;
  if (shape.sharedPrev) {
    prev = await loadRoutePlan(shape.sharedPrev.dest.id);
    if (!prev) return null;
  }
  return shapeStoredPlan(plan, next, shape, prev);
}

export async function saveRouteDayShaped(
  tripId: string,
  destinationId: string,
  dayIndex: number,
  stops: StoredStop[],
  shape: DayShape
): Promise<SaveResult> {
  // 앞 여행지와 같은 하루인 첫 날은 앞 여행지의 마지막 날 행에 저장하고, 이 여행지 첫 날에 남은 옛 정류지는 비운다
  if (shape.sharedPrev && dayIndex === 0) {
    const shared = await saveRouteDay(tripId, shape.sharedPrev.dest.id, shape.sharedPrev.lastIndex, stops);
    if (shared === 'ok') await emptyRouteDayIfAny(tripId, destinationId, 0);
    return shared;
  }
  const result = await saveRouteDay(tripId, destinationId, dayIndex, stops);
  if (result === 'ok' && shape.absorbedNext && dayIndex === shape.lastIndex) {
    await emptyRouteDayIfAny(tripId, shape.absorbedNext.id, 0);
  }
  return result;
}

/** 그 DAY 행에 정류지가 남아 있을 때만 비운다 — 행이 없으면 만들지 않는다 */
export function emptyRouteDayIfAny(tripId: string, destinationId: string, dayIndex: number): Promise<void> {
  const run = saveQueue.then(async () => {
    if (storageAvailable === false) return;
    const { data: row } = await supabase
      .from('route_days')
      .select('id')
      .eq('destination_id', destinationId)
      .eq('day_index', dayIndex)
      .maybeSingle();
    if (!row) return;
    const { count } = await supabase.from('route_stops').select('id', { count: 'exact', head: true }).eq('route_day_id', row.id);
    if (!count) return;
    await replaceRouteDay(tripId, destinationId, dayIndex, []);
  });
  saveQueue = run.catch(() => undefined);
  return run;
}

/** 이 여행지의 모든 DAY 삭제 (동선 전체 초기화) */
export async function clearRoutePlan(destinationId: string, tripId?: string, shape?: DayShape): Promise<void> {
  if (storageAvailable === false) return;
  const { error } = await supabase.from('route_days').delete().eq('destination_id', destinationId);
  if (error && !isMissingTable(error)) console.error('[Route] 동선 초기화 실패:', error.message);
  // 다음 여행지의 첫 날을 가져온 여행지면 그쪽에 남은 정류지도 비운다 — 안 비우면 초기화한 날에 다시 나타난다
  if (tripId && shape?.absorbedNext) await emptyRouteDayIfAny(tripId, shape.absorbedNext.id, 0);
}

/* ══════════════ 실시간 동기화 ══════════════ */

let channel: RealtimeChannel | null = null;

/**
 * 같은 트립의 동선 행이 바뀔 때마다 onRemoteChange를 호출한다 — 내가 방금 저장해서 생긴 이벤트도
 * 포함한다. 예전엔 "내 저장 후 1.5초 안의 이벤트"를 통째로 무시했는데, 그 사이에 온 친구의 변경까지
 * 같이 버려져 내 화면이 오래된 채로 남고, 그 상태로 저장하면 친구가 담은 장소를 지웠다. 이제는
 * 시간으로 거르지 않고, 호출부가 불러온 결과가 이미 내 상태와 같으면(= 내 저장의 echo) 아무것도
 * 하지 않는 방식으로 걸러낸다.
 */
export function subscribeRoutePlan(tripId: string, onRemoteChange: () => void): void {
  unsubscribeRoutePlan();
  if (storageAvailable === false) return;

  channel = supabase
    .channel('route-plan:' + tripId)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'route_stops', filter: 'trip_id=eq.' + tripId },
      () => onRemoteChange()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'route_days', filter: 'trip_id=eq.' + tripId },
      () => onRemoteChange()
    )
    .subscribe();
}

export function unsubscribeRoutePlan(): void {
  if (channel) {
    supabase.removeChannel(channel);
    channel = null;
  }
}

/** 테스트/재진입을 위해 저장소 가용 여부 캐시를 초기화 */
export function resetRouteStorageProbe(): void {
  storageAvailable = null;
}
