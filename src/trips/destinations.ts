/**
 * 다중 여행지 · 다중 숙소 구간 — 데이터 접근 계층 (Phase 1 토대)
 *
 * 이 모듈은 새 스키마(trip_destinations / stay_segments)를 읽되,
 * 아직 마이그레이션(supabase/multi_destination.sql)이 실행되지 않은 환경에서도
 * 앱이 그대로 동작하도록 "우아한 폴백(graceful degradation)"을 제공한다.
 *
 *   - 새 테이블이 있으면       → 그 데이터를 사용
 *   - 새 테이블이 없거나 비어있으면 → 기존 trips.destinations[0] / shortlist_* 컬럼으로 합성
 *
 * 합성 레코드는 id 앞에 접두사(legacy:)를 붙여 "진짜 DB 행이 아님"을 표시한다.
 * 이렇게 하면 Phase 2/3 UI가 "저장 가능한 실제 여행지/구간"인지 구분할 수 있다.
 */

import { supabase } from '../supabase';
import type { Trip, TripDestination, StaySegment } from '../types/database';

const SYNTHETIC_DEST_PREFIX = 'legacy-dest:';
const SYNTHETIC_SEG_PREFIX = 'legacy-seg:';

/** 합성(마이그레이션 전 폴백) 레코드인지 — 저장 대상이 아직 DB에 없다는 뜻 */
export function isSyntheticDestination(id: string): boolean {
  return id.startsWith(SYNTHETIC_DEST_PREFIX);
}
export function isSyntheticSegment(id: string): boolean {
  return id.startsWith(SYNTHETIC_SEG_PREFIX);
}

/**
 * 여행의 "대표 여행지 이름" (동기). 기존 여기저기 흩어져 있던
 * `trip.destinations?.[0] ?? trip.name` 로직을 한 곳으로 모은 것.
 */
export function syntheticDestinationName(trip: Trip | null): string {
  if (!trip) return '';
  return trip.destinations?.[0] ?? trip.name ?? '';
}

function syntheticDestination(trip: Trip): TripDestination {
  return {
    id: SYNTHETIC_DEST_PREFIX + trip.id,
    trip_id: trip.id,
    name: syntheticDestinationName(trip),
    lat: trip.dest_lat ?? null,
    lng: trip.dest_lng ?? null,
    start_date: trip.start_date,
    end_date: trip.end_date,
    sort_order: 0,
    created_at: trip.created_at,
    arrival_airport: null,
    arrival_time: null,
    arrival_lat: null,
    arrival_lng: null,
    arrival_photo_url: null,
    arrival_rating: null,
    departure_airport: null,
    departure_time: null,
    departure_lat: null,
    departure_lng: null,
    departure_photo_url: null,
    departure_rating: null,
    ai_plan_notes: null,
  };
}

/**
 * 여행지 목록. trip_destinations 테이블이 있으면 그걸(정렬 순),
 * 없거나 비어있으면 trip 으로 합성한 단일 여행지 1개를 반환.
 * → 여행지 1곳인 기존 여행은 화면상 완전히 동일하게 동작.
 */
export async function loadDestinations(trip: Trip): Promise<TripDestination[]> {
  try {
    const { data, error } = await supabase
      .from('trip_destinations')
      .select('*')
      .eq('trip_id', trip.id)
      .order('sort_order', { ascending: true });
    if (!error && data && data.length > 0) return data as TripDestination[];
  } catch {
    /* 테이블 없음 등 → 폴백 */
  }
  return [syntheticDestination(trip)];
}

function syntheticSegmentFromTrip(trip: Trip, destination: TripDestination): StaySegment {
  return {
    id: SYNTHETIC_SEG_PREFIX + destination.id,
    trip_id: trip.id,
    destination_id: isSyntheticDestination(destination.id) ? null : destination.id,
    sort_order: 0,
    start_date: destination.start_date ?? trip.start_date,
    end_date: destination.end_date ?? trip.end_date,
    zone_name: trip.shortlist_zone_name,
    zone_place_ids: trip.shortlist_zone_place_ids,
    basecamp_place_id: trip.shortlist_basecamp_place_id,
    confirmed_place_ids: trip.shortlist_confirmed_place_ids,
    total_budget_krw: trip.shortlist_total_budget_krw,
    basecamp_confirmed_at: trip.shortlist_basecamp_confirmed_at,
    created_at: trip.created_at,
  };
}

/** 실제 여행지인데 아직 구간 행이 없을 때의 빈 구간 (새로 추가된 여행지 등) */
function emptySegment(trip: Trip, destination: TripDestination): StaySegment {
  return {
    id: SYNTHETIC_SEG_PREFIX + destination.id,
    trip_id: trip.id,
    destination_id: destination.id,
    sort_order: 0,
    start_date: destination.start_date,
    end_date: destination.end_date,
    zone_name: null,
    zone_place_ids: null,
    basecamp_place_id: null,
    confirmed_place_ids: null,
    total_budget_krw: null,
    basecamp_confirmed_at: null,
    created_at: trip.created_at,
  };
}

/**
 * 한 여행지의 숙소 구간 목록.
 *  - 실제 여행지 + 구간 행 있음 → 그 행들
 *  - 실제 여행지 + 구간 행 없음 → 빈 구간 1개 (새 여행지는 아직 아무것도 안 정함)
 *  - 합성 여행지(마이그레이션 전) 또는 테이블 자체 없음 → 기존 shortlist_* 컬럼으로 합성 1개
 * → 숙소를 안 나눈 여행지는 항상 구간 1개로 보이므로 기존 흐름과 동일.
 */
export async function loadStaySegments(trip: Trip, destination: TripDestination): Promise<StaySegment[]> {
  if (!isSyntheticDestination(destination.id)) {
    try {
      const { data, error } = await supabase
        .from('stay_segments')
        .select('*')
        .eq('destination_id', destination.id)
        .order('sort_order', { ascending: true });
      if (!error && data && data.length > 0) return data as StaySegment[];
      if (!error) return [emptySegment(trip, destination)]; // 테이블은 있고 이 여행지 구간만 없음
    } catch {
      /* 테이블 없음 → 아래 컬럼 폴백 */
    }
  }
  return [syntheticSegmentFromTrip(trip, destination)];
}

/** stay_segment 저장 상태(Step1~3 결과) */
export interface SegmentState {
  zone_name: string | null;
  zone_place_ids: string[] | null;
  basecamp_place_id: string | null;
  confirmed_place_ids: string[] | null;
  total_budget_krw: number | null;
  basecamp_confirmed_at: string | null;
}

/**
 * 숙소 구간 상태 저장. 저장 위치는 상황에 따라 자동 결정:
 *  - 합성 여행지(마이그레이션 전) → 기존 trips.shortlist_* 컬럼 (기존 동작 유지)
 *  - 실제 여행지 + 실제 구간 행 → 그 행 update
 *  - 실제 여행지 + 아직 행 없음(빈/합성 구간) → 새 stay_segments 행 insert
 * 반환: 갱신된 StaySegment (insert된 실제 행 포함) — 호출부가 이후 update용 id를 이어받도록.
 */
export async function saveStaySegment(
  trip: Trip,
  destination: TripDestination,
  segment: StaySegment,
  state: SegmentState
): Promise<StaySegment> {
  if (isSyntheticDestination(destination.id)) {
    await supabase
      .from('trips')
      .update({
        shortlist_zone_name: state.zone_name,
        shortlist_zone_place_ids: state.zone_place_ids,
        shortlist_basecamp_place_id: state.basecamp_place_id,
        shortlist_confirmed_place_ids: state.confirmed_place_ids,
        shortlist_total_budget_krw: state.total_budget_krw,
        shortlist_basecamp_confirmed_at: state.basecamp_confirmed_at,
      })
      .eq('id', trip.id);
    return { ...segment, ...state };
  }

  if (!isSyntheticSegment(segment.id)) {
    const { data, error } = await supabase
      .from('stay_segments')
      .update(state)
      .eq('id', segment.id)
      .select()
      .single();
    if (error) console.error('[stay_segments] 구간 저장 실패:', error.message);
    return (data as StaySegment) ?? { ...segment, ...state };
  }

  const { data, error } = await supabase
    .from('stay_segments')
    .insert({
      trip_id: trip.id,
      destination_id: destination.id,
      sort_order: segment.sort_order ?? 0,
      start_date: segment.start_date,
      end_date: segment.end_date,
      ...state,
    })
    .select()
    .single();
  if (error) console.error('[stay_segments] 구간 생성 실패:', error.message);
  return (data as StaySegment) ?? { ...segment, ...state };
}

/* ────────────────────────────────────────────────────────────
 * 활성 여행지 — 세션 내 공유 상태
 * 보드에서 고른 여행지를 shortlist에서도 이어받도록 트립별로 기억(in-memory).
 * ──────────────────────────────────────────────────────────── */
const activeByTrip = new Map<string, string>();

/**
 * 활성 여행지가 바뀌었을 때 발생하는 이벤트. 워크스페이스 헤더(방콕 · 10.26–11.01 같은
 * 여행지·날짜 표시)가 게이트 재렌더 없이도 즉시 갱신되도록, 이 이벤트를 듣고 자기 갱신한다
 * (헤더는 워크스페이스 셸에 속해 보드/shortlist 재렌더와는 별개 타이밍에 그려지기 때문).
 */
export const ACTIVE_DESTINATION_CHANGED_EVENT = 'mongsil:activeDestinationChanged';

export function setActiveDestinationId(tripId: string, destId: string): void {
  activeByTrip.set(tripId, destId);
  window.dispatchEvent(new CustomEvent(ACTIVE_DESTINATION_CHANGED_EVENT, { detail: { tripId, destId } }));
}

/** 목록에서 활성 여행지를 고름 — 저장된 활성값이 유효하면 그걸, 아니면 첫 번째 */
export function resolveActiveDestination(tripId: string, dests: TripDestination[]): TripDestination {
  const savedId = activeByTrip.get(tripId);
  const found = savedId ? dests.find((d) => d.id === savedId) : null;
  const active = found ?? dests[0];
  if (active) activeByTrip.set(tripId, active.id);
  return active;
}

/* ── 활성 숙소 구간(세션 공유, 여행지별) ── */
const activeSegByDest = new Map<string, string>();

export function setActiveSegmentId(destId: string, segId: string): void {
  activeSegByDest.set(destId, segId);
}

/** 여행지의 구간 목록에서 활성 구간을 고름 — 저장값이 유효하면 그걸, 아니면 첫 번째 */
export function resolveActiveSegment(destId: string, segs: StaySegment[]): StaySegment | null {
  const savedId = activeSegByDest.get(destId);
  const found = savedId ? segs.find((s) => s.id === savedId) : null;
  const active = found ?? segs[0] ?? null;
  if (active) activeSegByDest.set(destId, active.id);
  return active;
}

/**
 * 장소가 이 여행지에 속하는지. 마이그레이션 전(합성 여행지)에는 모든 장소를 보여주고,
 * 실제 여행지에서는 destination_id가 일치하는 장소만.
 * (마이그레이션 5b가 기존 장소를 전부 태깅하므로 실제 환경에선 정확히 나뉨)
 */
export function placeBelongsToDestination(
  place: { destination_id: string | null },
  destination: TripDestination
): boolean {
  if (isSyntheticDestination(destination.id)) return true; // 마이그레이션 전 = 단일 여행지 = 전부
  return place.destination_id === destination.id;
}

/* ────────────────────────────────────────────────────────────
 * 여행지별 DAY 수 / 여행 전체 기준 DAY 번호 이어붙이기
 * ROUTE·TIMELINE이 각자 "그 여행지만의 DAY 1"부터 다시 세던 걸, 여행 전체 기준으로
 * 이어지게(예: 방콕 3일 뒤 푸켓은 DAY 4부터) 보여주기 위한 계산.
 * ──────────────────────────────────────────────────────────── */

/** 이 여행지의 체류 일수 기준 DAY 개수(숙박 일수+1, 마지막 출국일도 하루로 침).
 *  숙소가 아직 확정 안 됐어도(=start_date/end_date만 있어도) 계산 가능 — Shortlist 확정
 *  여부와 무관하게 트립/여행지 생성 시점에 이미 들어있는 날짜만 쓰기 때문. */
export function destinationDayCount(dest: TripDestination | null, trip: Trip): number {
  const start = dest?.start_date ?? trip.start_date;
  const end = dest?.end_date ?? trip.end_date;
  let nights = 1;
  if (start && end) {
    const d = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000);
    nights = Math.max(1, d);
  }
  return Math.max(2, Math.min(nights, 10) + 1);
}

/**
 * 앞 여행지의 마지막 날(이동·출국일)과 이 여행지의 첫 날이 같은 달력 날짜인가.
 * 그렇다면 그날은 **하루**다 — 프라하 12/20(DAY 3)에 비엔나로 넘어가면 비엔나 12/20도 DAY 3이지
 * DAY 4가 아니다. 그 하루는 앞 여행지(프라하)의 마지막 날이 가져가고, 다음 여행지(비엔나)의 DAY는
 * 그다음 날(12/21)부터 센다.
 */
export function sharesBoundaryDay(prev: TripDestination | null | undefined, next: TripDestination): boolean {
  return !!prev?.end_date && !!next.start_date && prev.end_date === next.start_date;
}

/** 한 여행지의 DAY 배치 — 앞 여행지에 첫 날을 내준 만큼(base) 건너뛰고, 다음 여행지의 첫 날을 마지막 날로 받는다 */
export interface DayShape {
  /** 저장된 day_index 0..base-1은 앞 여행지의 마지막 날이 가져갔다(0 또는 1) */
  base: number;
  /** 보이는 DAY 개수(= 전체 DAY 수 − base) */
  count: number;
  /** 저장된 day_index로 본 마지막 날 — 다음 여행지로 넘어가는 날이면 그 날이 둘을 합친 하루다 */
  lastIndex: number;
  /** 마지막 날에 첫 날을 합쳐 주는 다음 여행지(없으면 null) */
  absorbedNext: TripDestination | null;
  /**
   * 한 여행지만 보는 화면(ROUTE·PC TIMELINE)에서 첫 날을 앞 여행지와 함께 보여줄 때만 채워진다(showSharedFirst).
   * 그 첫 날(day_index 0)은 앞 여행지의 마지막 날(lastIndex)과 같은 하루라, 그 행에서 읽고 그 행에 저장한다.
   */
  sharedPrev: { dest: TripDestination; lastIndex: number } | null;
}

function sortedReal(dests: TripDestination[]): TripDestination[] {
  return dests
    .filter((d) => !isSyntheticDestination(d.id))
    .sort((a, b) => (a.start_date ?? '').localeCompare(b.start_date ?? ''));
}

/**
 * 여행지 목록에서 destId의 DAY 배치를 계산한다. 못 찾으면 (앞뒤 연결 없는) 보통 배치.
 * 여행 전체를 한 줄로 잇는 화면(폰·서류)은 넘어가는 날을 앞 여행지에만 둔다(base=1).
 * 한 여행지만 보는 화면은 showSharedFirst로 그 날도 첫 DAY로 보여준다(빈도 12/20부터) — 같은 하루라 앞 여행지 행을 같이 쓴다.
 */
export function destDayShape(
  dests: TripDestination[],
  destId: string | null,
  trip: Trip,
  opts: { showSharedFirst?: boolean } = {}
): DayShape {
  const sorted = sortedReal(dests);
  const i = destId ? sorted.findIndex((d) => d.id === destId) : -1;
  const dest = i >= 0 ? sorted[i] : null;
  const total = destinationDayCount(dest, trip);
  const prevShares = i > 0 && sharesBoundaryDay(sorted[i - 1], sorted[i]);
  const next = i >= 0 ? sorted[i + 1] : undefined;
  const absorbedNext = dest && next && sharesBoundaryDay(dest, next) ? next : null;
  if (prevShares && opts.showSharedFirst) {
    const prev = sorted[i - 1];
    return { base: 0, count: total, lastIndex: total - 1, absorbedNext, sharedPrev: { dest: prev, lastIndex: destinationDayCount(prev, trip) - 1 } };
  }
  const base = prevShares ? 1 : 0;
  return { base, count: Math.max(1, total - base), lastIndex: total - 1, absorbedNext, sharedPrev: null };
}

/**
 * activeDest 앞에 오는(날짜순) 다른 "진짜" 여행지들의 DAY 수를 모두 더한 값 — 이 값을
 * activeDest의 DAY 라벨에 더하면 여행 전체 기준으로 이어지는 번호가 된다.
 * 여행지가 바뀌는 날은 한 번만 센다(destDayShape). 날짜가 비어 있는 여행지가 있어도(아직 계획 중)
 * 에러 없이 그냥 1일치로 계산해 넘어간다.
 */
export function dayNumberOffsetFor(dests: TripDestination[], activeDestId: string | null, trip: Trip): number {
  if (!activeDestId) return 0;
  const sorted = sortedReal(dests);
  const activeIdx = sorted.findIndex((d) => d.id === activeDestId);
  if (activeIdx <= 0) return 0;
  return sorted.slice(0, activeIdx).reduce((sum, d) => sum + destDayShape(sorted, d.id, trip).count, 0);
}

/**
 * 과거 버그(여행지를 추가해 synthetic → 실제로 전환될 때 기존 장소를 새 여행지에 배정하는
 * 걸 놓침) 때문에 이미 destination_id가 null로 저장돼버린 장소를 복구.
 * supabase/multi_destination.sql의 5b 마이그레이션과 같은 동작을 앱에서도 매번 보정해서,
 * 이미 저장된 트립이 코드 수정만으론 안 고쳐지는 상황을 막는다.
 * 호출부가 미리 orphanIds(= destination_id가 null인 장소)를 메모리에서 걸러서 넘겨야
 * 정상 트립에서는 불필요한 쿼리가 안 나감.
 */
export async function repairOrphanPlaces(firstDestId: string, orphanIds: string[]): Promise<void> {
  if (orphanIds.length === 0) return;
  const { error } = await supabase.from('places').update({ destination_id: firstDestId }).in('id', orphanIds);
  if (error) console.error('[destinations] 기존 장소 여행지 배정 복구 실패:', error.message);
}

/* ── 쓰기 ── */

export async function createDestination(
  tripId: string,
  name: string,
  opts: {
    lat?: number | null;
    lng?: number | null;
    startDate?: string | null;
    endDate?: string | null;
    sortOrder?: number;
    // 여행 생성/편집 시점에 이미 입국/출국(또는 여행지 간 이동) 항공편을 입력받은 경우 —
    // 나중에 updateDestination으로 따로 덧붙이지 않고 insert 한 번에 같이 저장한다.
    arrivalAirport?: string | null;
    arrivalTime?: string | null;
    arrivalLat?: number | null;
    arrivalLng?: number | null;
    arrivalPhotoUrl?: string | null;
    arrivalRating?: number | null;
    departureAirport?: string | null;
    departureTime?: string | null;
    departureLat?: number | null;
    departureLng?: number | null;
    departurePhotoUrl?: string | null;
    departureRating?: number | null;
  } = {}
): Promise<TripDestination | null> {
  const { data, error } = await supabase
    .from('trip_destinations')
    .insert({
      trip_id: tripId,
      name,
      lat: opts.lat ?? null,
      lng: opts.lng ?? null,
      start_date: opts.startDate ?? null,
      end_date: opts.endDate ?? null,
      sort_order: opts.sortOrder ?? 0,
      arrival_airport: opts.arrivalAirport ?? null,
      arrival_time: opts.arrivalTime ?? null,
      arrival_lat: opts.arrivalLat ?? null,
      arrival_lng: opts.arrivalLng ?? null,
      arrival_photo_url: opts.arrivalPhotoUrl ?? null,
      arrival_rating: opts.arrivalRating ?? null,
      departure_airport: opts.departureAirport ?? null,
      departure_time: opts.departureTime ?? null,
      departure_lat: opts.departureLat ?? null,
      departure_lng: opts.departureLng ?? null,
      departure_photo_url: opts.departurePhotoUrl ?? null,
      departure_rating: opts.departureRating ?? null,
    })
    .select()
    .single();
  if (error) {
    console.error('[destinations] 여행지 추가 실패:', error.message);
    return null;
  }
  return data as TripDestination;
}

export async function updateDestination(
  id: string,
  patch: Partial<
    Pick<
      TripDestination,
      | 'name'
      | 'lat'
      | 'lng'
      | 'start_date'
      | 'end_date'
      | 'sort_order'
      | 'arrival_airport'
      | 'arrival_time'
      | 'arrival_lat'
      | 'arrival_lng'
      | 'arrival_photo_url'
      | 'arrival_rating'
      | 'departure_airport'
      | 'departure_time'
      | 'departure_lat'
      | 'departure_lng'
      | 'departure_photo_url'
      | 'departure_rating'
      | 'ai_plan_notes'
    >
  >
): Promise<boolean> {
  const { error } = await supabase.from('trip_destinations').update(patch).eq('id', id);
  if (error) console.error('[destinations] 여행지 수정 실패:', error.message);
  return !error;
}

/**
 * 여행지 삭제. 그 전에 이 여행지의 장소들을 다른 여행지로 옮겨(reassignToId)
 * 장소가 미아(destination_id=null)가 되지 않게 한다.
 */
export async function deleteDestination(id: string, reassignToId: string | null): Promise<boolean> {
  if (reassignToId) {
    const { error: moveErr } = await supabase
      .from('places')
      .update({ destination_id: reassignToId })
      .eq('destination_id', id);
    if (moveErr) {
      console.error('[destinations] 장소 재배정 실패:', moveErr.message);
      return false;
    }
  }
  const { error } = await supabase.from('trip_destinations').delete().eq('id', id);
  if (error) console.error('[destinations] 여행지 삭제 실패:', error.message);
  return !error;
}

/* ── 숙소 구간 CRUD (Phase 3 — 한 여행지 안에서 숙소 나누기) ── */

export async function createStaySegment(
  trip: Trip,
  destination: TripDestination,
  opts: {
    startDate?: string | null;
    endDate?: string | null;
    sortOrder?: number;
    // 기존 구간을 나눌 때(가운데를 잘라내는 경우) 남는 뒤쪽 조각이 원래 구간과 같은
    // 숙소/지역 선택 상태를 그대로 이어받도록 복제해 넣을 때 사용
    zoneName?: string | null;
    zonePlaceIds?: string[] | null;
    basecampPlaceId?: string | null;
    confirmedPlaceIds?: string[] | null;
    basecampConfirmedAt?: string | null;
  } = {}
): Promise<StaySegment | null> {
  const { data, error } = await supabase
    .from('stay_segments')
    .insert({
      trip_id: trip.id,
      destination_id: destination.id,
      sort_order: opts.sortOrder ?? 0,
      start_date: opts.startDate ?? null,
      end_date: opts.endDate ?? null,
      zone_name: opts.zoneName ?? null,
      zone_place_ids: opts.zonePlaceIds ?? null,
      basecamp_place_id: opts.basecampPlaceId ?? null,
      confirmed_place_ids: opts.confirmedPlaceIds ?? null,
      basecamp_confirmed_at: opts.basecampConfirmedAt ?? null,
    })
    .select()
    .single();
  if (error) {
    console.error('[stay_segments] 숙소 구간 추가 실패:', error.message);
    return null;
  }
  return data as StaySegment;
}

export async function updateStaySegment(
  id: string,
  patch: Partial<Pick<StaySegment, 'start_date' | 'end_date' | 'sort_order'>>
): Promise<boolean> {
  const { error } = await supabase.from('stay_segments').update(patch).eq('id', id);
  if (error) console.error('[stay_segments] 숙소 구간 수정 실패:', error.message);
  return !error;
}

export async function deleteStaySegment(id: string): Promise<boolean> {
  const { error } = await supabase.from('stay_segments').delete().eq('id', id);
  if (error) console.error('[stay_segments] 숙소 구간 삭제 실패:', error.message);
  return !error;
}

/**
 * 숙소 구간의 "날짜만" 수정 (숙소/지역 선택은 그대로 유지).
 * saveStaySegment와 동일한 우아한 폴백 원칙:
 *  - 합성 여행지(마이그레이션 전) → trips.start_date/end_date를 대신 수정
 *  - 실제 여행지 + 아직 실제 구간 행 없음(빈/합성 구간, 숙소를 안 나눈 상태) → trip_destinations 날짜를 대신 수정
 *  - 실제 구간 행 있음 → 그 행의 날짜만 update
 */
export async function updateSegmentDates(
  trip: Trip,
  destination: TripDestination,
  segment: StaySegment,
  startDate: string | null,
  endDate: string | null
): Promise<StaySegment> {
  if (isSyntheticDestination(destination.id)) {
    await supabase.from('trips').update({ start_date: startDate, end_date: endDate }).eq('id', trip.id);
    return { ...segment, start_date: startDate, end_date: endDate };
  }
  if (isSyntheticSegment(segment.id)) {
    await updateDestination(destination.id, { start_date: startDate, end_date: endDate });
    return { ...segment, start_date: startDate, end_date: endDate };
  }
  await updateStaySegment(segment.id, { start_date: startDate, end_date: endDate });
  return { ...segment, start_date: startDate, end_date: endDate };
}
