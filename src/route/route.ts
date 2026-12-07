/**
 * ROUTE 게이트 — 여러 명이 지도 위에서 함께 하루 동선을 직접 만드는 협업 워크스페이스.
 *
 * shortlist(SHORTLIST)에서 확정한 결과를 이어받아:
 *   - 숙소(basecamp) = 하루의 출발점(항상 순번 1)
 *   - 확정 장소들      = 지도에 카테고리색 배지 마커로 표시, 클릭하면 그날 동선에 순서대로 추가
 *   - 체류 일수         = DAY 탭 개수 (기본값, "DAY 추가"로 더 늘릴 수 있음)
 *
 * 이 화면은 텍스트 설명 대신 지도·핀·선·색·아이콘으로 정보를 전달하는 것을 원칙으로 한다.
 * 이동시간/교통비는 직선거리(Haversine) 기반 추정치예요(실제 Directions API 호출 없음).
 *
 * 동선 상태는 세션 메모리에만 유지(스키마 변경 없음). 새로고침하면 초기화돼요.
 */

import { supabase } from '../supabase';
import { store } from '../store';
import {
  loadDestinations,
  resolveActiveDestination,
  loadStaySegments,
  resolveActiveSegment,
  isSyntheticDestination,
  placeBelongsToDestination,
  updateDestination,
  dayNumberOffsetFor,
  destDayShape,
  setActiveDestinationId,
} from '../trips/destinations';
import type { DayShape } from '../trips/destinations';
import {
  loadGoogleMapsScript,
  searchPlacesByText,
  searchPlacesNearby,
  suggestGateFromCategory,
} from '../utils/googleMaps';
import type { GooglePlaceResult } from '../utils/googleMaps';
import { insertGooglePlace, rehostPhoto } from '../trips/addGooglePlace';
import {
  loadRoutePlanShaped,
  saveRouteDayShaped,
  clearRoutePlan,
  subscribeRoutePlan,
  unsubscribeRoutePlan,
  isRouteStorageReady,
  resetRouteStorageProbe,
} from './routeStore';
import type { StoredStop } from './routeStore';
import { planDaySync, sameStops, dedupeStops } from './routeMerge';
import { rankByRecommendation } from './searchRank';
import {
  ROUTE_GRAY,
  PIN_TAIL_RATIO,
  stopRole,
  stopRoleColor,
  iconInner,
  pinTearPath,
  markerIconSvg,
  markerHaloSvg,
  outlinedPinSvg,
  routeStopMarker,
  purposeMapIcon,
  legPathOrArc,
  drawRouteLeg,
  ROUTE_LINE_CASING,
} from '../utils/routeMapStyle';
import type { LatLngLit, StopRole } from '../utils/routeMapStyle';
import { purposeColor, purposeRowVars, autoMealPurpose } from '../utils/purposeTone';
import { requestDayOrder, requestTripAnchors, requestDayDetail } from './aiPlan';
import type { AiPlanPlace, AiDayDetailResult, AnchorMode, TripAnchor } from './aiPlan';
import {
  assignDays, orderByDistance, weaveMeals, arrivalBuffer, departureBuffer, mealPurpose, mealSlotOf, purposeLabel, detectMealSlot,
  DAY_START, DAY_END, MEAL_DWELL, MEAL_LABEL, MEAL_SLOTS, MEAL_TIME, RETURN_PURPOSE, FREE_KINDS, freePurpose, isPlaceholderPurpose,
} from './planModel';
import type { DayFrame, PlanItem, Point } from './planModel';
import { loadDocUsers, loadSharedDocuments, loadPersonalDocuments, getUnlockedUserId, setUnlockedUserId, verifyPin, normalizeDocCategory } from '../docs/docsStore';
import { resolveDocSource } from '../assistant/assistant';
import { mountAreaSearch, type AreaSearchController } from '../board/areaSearch';
import { toGooglePlaceResult, type ExplorePlace } from '../mobile/exploreApi';
import type { TripDocUser } from '../types/database';
// 화면에 뜨는 숫자(이동시간·거리·요금·체류시간)는 TIMELINE과 반드시 같아야 하므로
// 순수 계산은 전부 공용 모듈 하나에서만 가져온다 — utils/travelEstimate.ts 상단 설명 참고.
import {
  haversineKm,
  estimateLegBetween,
  toApiMode,
  legKey,
  catKeyFor,
  dwellMinutes,
  modeLabel,
  modeColorClass,
  fmtMin,
  fmtKm,
  fmtLegCost,
  fmtCostSummary,
  summarizeCosts,
  minToHHMM,
  hhmmToMin,
  parseTimeInput,
  CAT_COLOR,
  STRAIGHT_TO_ROAD,
} from '../utils/travelEstimate';
import type { Leg, LegCost, CostSummary, RealLeg, CatKey } from '../utils/travelEstimate';
import { currencyForDestination, fmtAmountWithCode } from '../utils/currencies';
import type { Database, StaySegment, TripDestination } from '../types/database';
import { isLegCoolingDown, markLegsFailed, clearLegFailures, reportRouteError } from '../utils/legCooldown';
import { bindLongPressReorder } from '../mobile/reorder';
import './route.css';
import { parseISODate, toISODate } from '../utils/dates';
import { apiFetch } from '../utils/apiFetch';
import { requestRouteLegs } from '../utils/routeLegs';
import { escapeHtml } from '../utils/html';

type Place = Database['public']['Tables']['places']['Row'];
type Trip = Database['public']['Tables']['trips']['Row'];

/* ── 아이콘 ── */
const IC_WALK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="13" cy="4" r="2"/><path d="M11 8l-3 3 2 7M11 8l3 2 3-1M8 11l-3 2v6M13 10l2 4-2 6"/></svg>';
const IC_TRANSIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="14" rx="2"/><path d="M4 11h16M8 21l2-4h4l2 4M8 7h.01M16 7h.01"/></svg>';
const IC_TAXI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 17h14M5 17a2 2 0 1 0 4 0M15 17a2 2 0 1 0 4 0M5 17l1.5-5h11L19 17M8 12V8h8v4"/></svg>';
const IC_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>';
const IC_MINUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></svg>';
const IC_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
const IC_CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';
const IC_CHEVRON_UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>';
const IC_ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const IC_SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/></svg>';
const IC_ARROW_LEFT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>';
const IC_STAR = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.9 6.2 6.8.8-5 4.7 1.3 6.7L12 17.8 5.9 20.4 7.2 13.7 2.2 9l6.8-.8z"/></svg>';
const IC_BED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6M3 18v2M21 18v2M3 12V8a2 2 0 0 1 2-2h4v6"/></svg>';
const IC_PLANE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
const IC_LANDMARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18M4 21V10M20 21V10M2 10l10-6 10 6M6 10v7M10 10v7M14 10v7M18 10v7"/></svg>';
const IC_FORK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 2v7a2 2 0 0 0 2 2v11M7 2v7M9 2v7M11 2v7M16 2c-1.5 0-3 1.5-3 4s1.5 4 3 4v10"/></svg>';
const IC_TARGET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/></svg>';
const IC_BAG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8h12l1 12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L6 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>';
// 검색결과 핀 전용 — 카테고리별로 한눈에 구분되도록(카페=커피잔, 편의점=가게 등)
const IC_COFFEE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8Z"/><path d="M17 9h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 2v2M11 2v2M14 2v2"/></svg>';
const IC_BREAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3c-4 0-9 3-9 8 0 6 5 10 9 10s9-4 9-10c0-5-5-8-9-8Z"/><path d="M7 14c1-2 2-3 5-3s4 1 5 3"/></svg>';
const IC_GLASS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h14l-7 9-7-9Z"/><path d="M12 12v9M8 21h8"/></svg>';
const IC_TREE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 7 9h3l-4 6h4l-3 5h10l-3-5h4l-4-6h3L12 2Z"/><path d="M12 22v-4"/></svg>';
const IC_TEMPLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v3M12 5l8 6H4l8-6Z"/><path d="M5 11v9h14v-9"/><path d="M10 20v-5h4v5"/></svg>';
const IC_FERRIS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16M6.3 6.3l11.4 11.4M17.7 6.3 6.3 17.7"/></svg>';
const IC_STORE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1-5h16l1 5"/><path d="M3 9a2 2 0 0 0 4 0 2 2 0 0 0 4 0 2 2 0 0 0 4 0 2 2 0 0 0 4 0"/><path d="M5 9v11h14V9"/><path d="M9 20v-6h6v6"/></svg>';
const IC_SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>';
const IC_EXTLINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3"/></svg>';
const IC_DOTS = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
const IC_PIN_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21C12 21 19 14.5 19 9.5C19 5.9 15.9 3 12 3C8.1 3 5 5.9 5 9.5C5 14.5 12 21 12 21Z"/><path d="M12 6.5v6M9 9.5h6"/></svg>';
const IC_LIST = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/></svg>';
const IC_MAPFOLD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5 9 4z"/><path d="M9 4v13M15 6.5v13"/></svg>';
const IC_NOTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const IC_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-8 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13"/></svg>';
// "여행지 변경" 전용 — Board/Shortlist의 같은 아이콘과 통일
const IC_SWAP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3L3 7l4 4M3 7h13a4 4 0 0 1 4 4v1M17 21l4-4-4-4M21 17H8a4 4 0 0 1-4-4v-1"/></svg>';
const IC_UNDO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-2"/></svg>';
const IC_REDO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h2"/></svg>';
const IC_ALERT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>';
const IC_ROUTEPATH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H14a3.5 3.5 0 0 0 0-7h-4a3.5 3.5 0 0 1 0-7h5.5"/></svg>';
// "숙소 들르기"(재방문 스탑) 전용 — Expense 화면의 숙소 카테고리 아이콘(IC_HOTEL)과 동일한
// 건물 모양이라, "이건 숙소 관련 스탑"이라는 게 앱 전체에서 일관되게 읽힌다.
const IC_LODGING = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V6a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v15"/><path d="M15 21v-8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v8"/><path d="M7.5 7.5h1M7.5 11h1M7.5 14.5h1M11.5 7.5h1M11.5 11h1M11.5 14.5h1M17.5 14.5h1M17.5 17.5h1"/><path d="M2 21h20"/></svg>';
// 목적 프리셋 칩 아이콘 — 휴식(소파)/옷 갈아입기(옷걸이)/샤워(샤워기). 짐 두기는 기존 IC_BED 재사용.
const IC_SOFA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/><path d="M3 12h18v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5Z"/><path d="M5 18v2M19 18v2"/></svg>';
const IC_HANGER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a2 2 0 0 1 2 2c0 1-1 1.6-2 2.2"/><path d="M12 7.2 3 13.5a1.2 1.2 0 0 0 .7 2.2h16.6a1.2 1.2 0 0 0 .7-2.2L12 7.2Z"/><path d="M6 19h12"/></svg>';
const IC_SHOWER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8a4 4 0 0 1 4-4h1"/><circle cx="15" cy="8" r="3"/><path d="M9 9v11M13 13v1M17 13v1M9 17h4M15 17h2"/></svg>';

const CAT_ICON: Record<CatKey, string> = { VISIT: IC_LANDMARK, FOOD: IC_FORK, ACTIVITY: IC_TARGET, SHOPPING: IC_BAG, STAY: IC_BED, AIRPORT: IC_PLANE };
/** 좌측 패널 카테고리 필터 칩 — 후보 목록에 실제로 나타나는 4개 게이트만(숙소 제외) */
const CAT_FILTERS: Array<{ key: CatKey; label: string }> = [
  { key: 'VISIT', label: '관광' },
  { key: 'FOOD', label: '맛집' },
  { key: 'ACTIVITY', label: '액티비티' },
  { key: 'SHOPPING', label: '쇼핑' },
];

/**
 * DAY마다 다른 블루 계열 색조를 줘서(전부 같은 파랑이 아니라) 우측 패널·DAY 탭에서 "지금 몇
 * 째 날을 보고 있나"가 색으로도 구분되게 한다. 카테고리 색(CAT_COLOR)과 달리 채도를 낮춘
 * 남색~하늘~청보라 사이에서만 오가 alarm 전체 톤(Airport Lounge Premium Light)을 벗어나지 않는다.
 * DAY 수가 배열보다 많아지면(최대 10개라 실제로는 안 모자람) 순환한다.
 */
const DAY_COLOR_PALETTE = [
  '#0B2A5C', // DAY1 — 남색(navy, 여행의 시작)
  '#0B7CC4', // DAY2 — 파랑
  '#1FA6C9', // DAY3 — 하늘
  '#6366C9', // DAY4 — 파랑보라
  '#3D4F91', // DAY5 — 인디고
  '#2E8FB0', // DAY6 — 청록빛 파랑
  '#7C6FDE', // DAY7 — 보라빛 파랑
  '#274472', // DAY8 — 짙은 슬레이트 남색
  '#4A90D9', // DAY9 — 파랑
  '#5A7FE0', // DAY10 — 페리윙클 블루
];
function dayColorFor(dayIndex: number): string {
  return DAY_COLOR_PALETTE[((dayIndex % DAY_COLOR_PALETTE.length) + DAY_COLOR_PALETTE.length) % DAY_COLOR_PALETTE.length];
}

interface RouteDay {
  id: string;
  label: string;
  stopIds: string[]; // basecamp 다음의 방문 순서(장소 id들)
}

interface Pt { lat: number; lng: number }

interface HistoryState {
  past: string[][];
  future: string[][];
}

/* ── 모듈 상태 ── */
let currentTripId = '';
let currentTrip: Trip | null = null;
let rtContainer: HTMLElement | null = null;
/** 여행지 전체 기준 "대표" 숙소 — 구간이 하나뿐이거나 날짜로 못 찾을 때의 안전망(폴백)으로만 쓴다.
 * 실제 각 DAY의 숙소는 반드시 basecampForDay()로 구해야 한다(구간별로 다를 수 있으므로). */
let basecamp: Place | null = null;
/** 이 여행지의 모든 숙소 구간(날짜 범위 + 숙소) — DAY별로 어느 숙소에 묵는지 판단하는 근거 */
let staySegments: StaySegment[] = [];
/**
 * DAY 1의 진짜 시작점(공항)과 마지막 DAY의 진짜 종료점(공항).
 * 좌표(lat/lng)는 사용자가 자동완성 드롭다운에서 실제 공항을 선택했을 때만 채워지고,
 * 그때만 지도 위의 진짜 정류지(anchorAirportPlace)로 취급된다 — 이름만 직접 타이핑하고
 * 목록에서 고르지 않으면 좌표가 없어 정류지로 만들 수 없다(원칙 3-1, 좌표를 지어내지 않음).
 * trip_destinations의 arrival_ 및 departure_ 접두사 컬럼에 저장됨.
 */
let activeDestArrivalAirport: string | null = null;
let activeDestArrivalTime: string | null = null;
let activeDestArrivalLat: number | null = null;
let activeDestArrivalLng: number | null = null;
let activeDestArrivalPhoto: string | null = null;
let activeDestArrivalRating: number | null = null;
let activeDestDepartureAirport: string | null = null;
let activeDestDepartureTime: string | null = null;
let activeDestDepartureLat: number | null = null;
let activeDestDepartureLng: number | null = null;
let activeDestDeparturePhoto: string | null = null;
let activeDestDepartureRating: number | null = null;
/** "AI 일정 짜기"에 매번 그대로 전달되는 자유 텍스트 요청사항(여행 컨셉/니즈/특정 Day 지시 등).
 * trip_destinations.ai_plan_notes에 저장 — 한 번 써두면 재사용된다. */
let activeDestAiPlanNotes: string | null = null;
let candidatePlaces: Place[] = []; // 확정 장소들(숙소 제외)
let placeById = new Map<string, Place>();
let days: RouteDay[] = [];
let activeDayId = '';
let dayRangeStartDate: string | null = null;
let panelCollapsed = false;
let leftPanelCollapsed = false;

let highlightedPlaceId: string | null = null;
/** 우측 타임라인에 마우스를 올렸을 때만 잠깐 강조되는 장소 (클릭 선택과 별개인 일시적 미리보기) */
let hoveredPlaceId: string | null = null;
/** 확정된(동선에 담긴) 장소를 클릭하면 뜨는 정보 패널 — 장소 정보 + 앞/뒤로 이어지는 두 구간의
 *  이동시간/비용을 한 번에 보여준다. 지도 위에 얹지 않고 우상단에 반투명 패널로 고정. */
let stopInfoPanelEl: HTMLElement | null = null;
let adhocMode = false;
let adhocSeq = 0;
let placeSearchQuery = '';
/** 좌측 패널 카테고리 필터 — 비어있으면 전체 표시 */
let activeCatFilters = new Set<CatKey>();

/* ── 지도 장소 검색(우상단 검색창 · 확정 장소 근처검색 공용) ──
 * 아직 Brainstorm에 담지 않은, "방금 구글에서 찾은" 임시 결과 — 담기 전까지는 지도 위에만
 * 표시되고 새로고침/새 검색/DAY 전환 시 사라진다(candidatePlaces와는 다른 임시 상태). */
let searchResultPlaces: Place[] = [];
/** 검색 결과 목록 패널의 맥락 — 무엇을 어디 기준으로 찾았는지(제목·거리 계산용) */
let searchContext: { title: string; center: LatLngLit | null } | null = null;
/** 검색 결과 장소 id → 리뷰 수 (Place 행에는 이 칸이 없어 따로 들고 있는다 — 추천순 정렬용) */
const searchReviewCount = new Map<string, number | null>();
/** 결과 목록을 마지막으로 그린 상태 — 지도는 줌할 때마다 다시 그려지므로, 목록은 내용이 바뀔 때만 다시 그린다 */
let renderedResultsSig = '';
let searchBusy = false;
let historyByDay = new Map<string, HistoryState>();
/** 메모 — 키는 timeKey(DAY, 장소). 같은 장소(숙소 등)가 여러 날에 있어도 적은 날에만 붙는다 */
const memoStore = new Map<string, string>();
/** TIMELINE에서 직접 정한 체류시간(분) — ROUTE엔 이걸 보여주거나 고치는 화면이 없지만,
 *  저장은 항상 그 DAY 전체를 다시 쓰는 방식(replace)이라 여기서 값을 안 들고 있으면
 *  ROUTE에서 아무 것도 안 바꾸고 저장만 해도 TIMELINE에서 정한 값이 조용히 지워진다. */
const customDwellStore = new Map<string, number>();
const timeOverride = new Map<string, string>();
const legModeOverride = new Map<string, Leg['mode']>();
/** "숙소 들르기"로 하루 중간에 되돌아온 지점(예: 짐 두기) — 실제 candidatePlaces에는 없는
 *  합성 Place라, 이 id로 조회되면 일반 방문이 아니라 이 목적 텍스트로 특별히 그린다. */
const lodgingRevisitPurpose = new Map<string, string>();

let activeDestId: string | null = null;
let activeDestName = '';
/** 이 여행지 앞에 오는(날짜순) 다른 여행지들의 DAY 수 합 — DAY 라벨이 여행 전체 기준으로
 *  이어지도록(예: 방콕 3일 뒤 푸켓은 DAY 4부터) 더해준다. dest.destinationDayCount 참고. */
let dayNumberOffset = 0;
/**
 * 여행지가 바뀌는 날의 배치. 프라하 12/20 → 비엔나 12/20은 하루라서, 그 하루는 앞 여행지(프라하)의 마지막 날이 가져가고
 * (비엔나 쪽 첫 날은 건너뛴다: base=1) 프라하의 마지막 날은 비엔나 숙소에서 끝난다(absorbedNext).
 * 저장된 day_index와 화면의 DAY 위치는 base만큼 다르다.
 */
let dayShape: DayShape = { base: 0, count: 0, lastIndex: 0, absorbedNext: null, sharedPrev: null };
/** 마지막 날을 합쳐 받은 다음 여행지의 숙소(그날 끝나는 곳) */
let absorbedNextBasecamp: Place | null = null;
/** 첫 날을 앞 여행지와 함께 보여줄 때, 그날 시작하는 앞 여행지 숙소 */
let sharedPrevBasecamp: Place | null = null;
/** 상대 여행지(다음·앞)의 장소 id — 두 여행지가 겹치는 날에만 후보로 보인다 */
let otherDestPlaceIds = new Set<string>();
/** 다른 여행지의 날짜 탭을 눌러 여행지를 옮긴 직후 열 DAY 위치(화면의 0-based). 한 번 쓰고 비운다 */
let pendingDayIndex: number | null = null;
/** 날짜 탭 줄을 마지막으로 가운데 맞춘 DAY — 같은 DAY면 다시 맞추지 않는다 */
let dayTabsCenteredKey = '';
/** 이 트립의 전체 여행지 목록 — 옵션 메뉴의 "여행지 변경"에서 고를 목록으로 쓴다 */
let allDestinations: TripDestination[] = [];

/* ── AI 일정 추천 상태 ── */
let aiPlanBusy = false;
/** 매크로→Day별 세부 호출 진행 상황 — "Day 2/6 짜는 중…" 버튼 라벨용 */
let aiPlanProgressLabel: string | null = null;
/** 방금 만든 추천의 설명 — 적용 직후 우측 패널 위에 한 번 보여주고 닫을 수 있게 */
let aiPlanNotice: { notes: string; usedCount: number; skippedCount: number; cached: boolean } | null = null;
let dayDetailBusy = false;
/**
 * AI 적용 직전 상태의 전체 스냅샷.
 * 기본 실행취소(Ctrl+Z)는 **활성 DAY의 stopIds만** 되돌리므로, 모든 DAY와 도착시각·이동수단까지
 * 한 번에 바꾸는 AI 적용은 그걸로 원상복구가 안 된다. 그래서 별도 스냅샷을 잡아
 * 안내 배너의 "되돌리기" 버튼 하나로 완전히 되돌릴 수 있게 한다.
 */
let aiPlanUndo: {
  stopIdsByDay: Array<[string, string[]]>;
  times: Array<[string, string]>;
  modes: Array<[string, Leg['mode']]>;
} | null = null;
/** 실제 길찾기 결과 — legKey → 모드별 {meters,seconds,fare}. 없으면 직선거리 추정치 사용 */
let realLegs = new Map<string, Record<string, RealLeg>>();
let realLegPending = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** DAY별로 "내가 마지막으로 DB와 맞춰 본 상태" — 저장/새로고침 때 DB·내 화면과 3자 병합하는 기준 */
let syncedByDay = new Map<number, StoredStop[]>();
/** 저장이 지우기까지만 되고 실패한 DAY — 기준을 믿을 수 없으니 다음 동기화에선 내 화면을 정본으로 */
let baseUnknownDays = new Set<number>();
let syncRunning = false;
let syncAgain = false;
let syncRetryTimer: ReturnType<typeof setTimeout> | null = null;
let remoteReloadTimer: ReturnType<typeof setTimeout> | null = null;

let mapInstance: any = null;
/** 지도 영역 검색(board/areaSearch.ts) */
let routeArea: AreaSearchController | null = null;
let mapMarkers: any[] = [];
let routePolylines: any[] = [];
let placeCardOverlay: any = null;
let placeCardPlaceId: string | null = null;
let resizeHandler: (() => void) | null = null;
let escHandler: ((e: KeyboardEvent) => void) | null = null;
let beforeUnloadHandler: (() => void) | null = null;
let zoomRedrawHandle: number | null = null;

export function teardownRoute(): void {
  routeReorderUnbind?.();
  routeReorderUnbind = null;
  if (resizeHandler) { window.removeEventListener('resize', resizeHandler); resizeHandler = null; }
  if (escHandler) { document.removeEventListener('keydown', escHandler); escHandler = null; }
  if (beforeUnloadHandler) { window.removeEventListener('beforeunload', beforeUnloadHandler); beforeUnloadHandler = null; }
  if (zoomRedrawHandle != null) { window.cancelAnimationFrame(zoomRedrawHandle); zoomRedrawHandle = null; }
  // 화면을 떠날 때 대기 중인 저장은 버리지 않고 커밋한다 (Claude.md 알려진 버그 패턴:
  // 대기 타이머를 그냥 취소하면 "화면엔 반영됐는데 DB엔 없는" 상태가 됨).
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    void syncPlan();
  }
  if (remoteReloadTimer) { clearTimeout(remoteReloadTimer); remoteReloadTimer = null; }
  if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
  unsubscribeRoutePlan();
  resetRouteStorageProbe();
  document.querySelector('.rt-ai-modal-backdrop')?.remove();
  activeDestId = null;
  activeDestName = '';
  dayNumberOffset = 0;
  dayShape = { base: 0, count: 0, lastIndex: 0, absorbedNext: null, sharedPrev: null };
  absorbedNextBasecamp = null;
  sharedPrevBasecamp = null;
  dayTabsCenteredKey = '';
  allDestinations = [];
  aiPlanBusy = false;
  aiPlanProgressLabel = null;
  aiPlanNotice = null;
  aiPlanUndo = null;
  dayDetailBusy = false;
  realLegs = new Map();
  realLegPending = false;
  syncedByDay = new Map();
  baseUnknownDays = new Set();
  currentTrip = null;
  basecamp = null;
  staySegments = [];
  activeDestArrivalAirport = null;
  activeDestArrivalTime = null;
  activeDestArrivalLat = null;
  activeDestArrivalLng = null;
  activeDestArrivalPhoto = null;
  activeDestArrivalRating = null;
  activeDestDepartureAirport = null;
  activeDestDepartureTime = null;
  activeDestDepartureLat = null;
  activeDestDepartureLng = null;
  activeDestDeparturePhoto = null;
  activeDestDepartureRating = null;
  activeDestAiPlanNotes = null;
  candidatePlaces = [];
  placeById = new Map();
  days = [];
  activeDayId = '';
  dayRangeStartDate = null;
  panelCollapsed = false;
  leftPanelCollapsed = false;
  showCostInKRW = false;
  highlightedPlaceId = null;
  hoveredPlaceId = null;
  adhocMode = false;
  placeSearchQuery = '';
  searchResultPlaces = [];
  searchContext = null;
  renderedResultsSig = '';
  searchBusy = false;
  activeCatFilters = new Set();
  historyByDay = new Map();
  memoStore.clear();
  customDwellStore.clear();
  timeOverride.clear();
  legModeOverride.clear();
  lodgingRevisitPurpose.clear();
  routeArea?.destroy();
  routeArea = null;
  mapInstance = null;
  mapMarkers = [];
  routePolylines = [];
  stopInfoPanelEl = null;
  placeCardOverlay = null;
  placeCardPlaceId = null;
  rtContainer = null;
}


/**
 * 두 지점 사이의 이동 leg — 공용 추정기(utils/travelEstimate)에 이 화면이 들고 있는
 * 실측 캐시(realLegs)를 얹어서 호출한다.
 */
function estimateLegWithOverride(a: Place, b: Place, override?: Leg['mode']): Leg {
  return estimateLegBetween(
    { lat: a.lat!, lng: a.lng! },
    { lat: b.lat!, lng: b.lng! },
    override,
    realLegs.get(legKey(a.id, b.id)),
    localCurrency()
  );
}

function modeIcon(mode: Leg['mode']): string {
  return mode === 'WALK' ? IC_WALK : mode === 'TRANSIT' ? IC_TRANSIT : IC_TAXI;
}

/* ── 카테고리(방문 유형) → 색상·아이콘 ── */
function categoryMeta(p: Place, isBasecamp: boolean): { key: CatKey; color: string; icon: string } {
  const isAirport = p.id === arrivalAirportId() || p.id === departureAirportId();
  const key = catKeyFor(p.mood, p.category, { isBasecamp, isAirport });
  return { key, color: CAT_COLOR[key], icon: CAT_ICON[key] };
}

/* ── 현재 활성 DAY / 순서대로 이어진 정류지(출발 숙소 포함) ── */
function activeDay(): RouteDay {
  return days.find((d) => d.id === activeDayId) ?? days[0];
}

/** 출발 숙소 + 그날 방문 장소들을 순서대로 (지도 마커/leg 계산의 기준) */
function orderedStops(day: RouteDay): Place[] {
  ensureDayAnchors(day);
  return day.stopIds.map((id) => placeById.get(id)).filter((p): p is Place => !!p);
}

/** 순서대로의 leg들 (stops.length - 1개), 수동 이동수단 오버라이드 반영 */
function dayLegs(day: RouteDay): Leg[] {
  const stops = orderedStops(day).filter((p) => p.lat != null && p.lng != null);
  const legs: Leg[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const override = legModeOverride.get(legKey(stops[i].id, stops[i + 1].id));
    legs.push(estimateLegWithOverride(stops[i], stops[i + 1], override));
  }
  return legs;
}

/* ══════════════ 영속화 (supabase/route_plan.sql) ══════════════ */

/** 한 DAY의 현재 화면 상태를 저장 형식으로 바꾼다 — 화면 상태를 건드리지 않는 변환이다
 *  (시작/끝 앵커 채우기는 동기화 직전에 호출부가 한다). */
function buildStoredStops(day: RouteDay): StoredStop[] {
  const seq = day.stopIds.map((id) => placeById.get(id)).filter((p): p is Place => !!p);
  const arrivalId = arrivalAirportId();
  const departureId = departureAirportId();
  return day.stopIds.map((id) => {
    const p = placeById.get(id);
    const idx = seq.findIndex((s) => s.id === id);
    const prev = idx > 0 ? seq[idx - 1] : null;
    // 공항 앵커/숙소 재방문도 실제 places 테이블 행이 없는 합성 Place라 adhoc과 같은 방식
    // (customName/lat/lng)으로 저장한다 — 그래야 place_id FK 없이도 route_stops에 들어갈 수 있다.
    const isAdhoc = id.startsWith('adhoc-') || isRevisitId(id) || id === arrivalId || id === departureId;
    return {
      placeId: isAdhoc ? null : id,
      customName: isAdhoc ? p?.name ?? '직접 추가한 장소' : null,
      customLat: isAdhoc ? p?.lat ?? null : null,
      customLng: isAdhoc ? p?.lng ?? null : null,
      arriveTime: timeOverride.get(timeKey(day.id, id)) ?? null,
      memo: memoStore.get(timeKey(day.id, id)) || null,
      travelMode: prev ? legModeOverride.get(legKey(prev.id, id)) ?? null : null,
      purpose: lodgingRevisitPurpose.get(id) ?? null,
      customDwellMin: customDwellStore.get(id) ?? null,
    };
  });
}

/** 내 화면이 DB와 맞춰 본 마지막 상태와 달라졌는지 — 달라졌을 때만 저장한다 */
function isPlanDirty(): boolean {
  return days.some((d, i) => !sameStops(buildStoredStops(d), syncedByDay.get(i) ?? []));
}

/** 변경이 있으면 잠시 뒤 저장 (연속 조작을 한 번으로 묶음) */
function scheduleSave(): void {
  if (!isRouteStorageReady() || !activeDestId || !currentTripId) return;
  if (!isPlanDirty()) return;

  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void syncPlan();
  }, 600);
}

/** 대기 중인 저장 예약이 있으면 기다리지 않고 지금 저장한다(메모 입력을 끝냈을 때 등) */
function flushPendingSave(): void {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  void syncPlan();
}

/**
 * DB 동선과 내 화면을 맞춘다 — **저장도, 친구 변경 반영도 이 한 함수가 한다.**
 *
 * 예전엔 저장이 "내 화면의 DAY를 통째로 덮어쓰기"였고, 친구 변경이 오면 내 화면을 통째로 DB
 * 내용으로 바꿨다(저장 대기 중이던 내 변경은 버리고). 그래서 같이 쓰면 늦게 저장한 쪽이 상대가 담은
 * 장소를 지우거나, 내가 방금 담은 장소가 친구 변경을 받는 순간 사라졌다. 이제는 매번 DB를 먼저
 * 읽어 (마지막으로 맞춘 상태 / 내 화면 / DB) 3자를 DAY별로 병합하고(routeMerge.ts), 그 결과를
 * 저장·화면에 반영한다. 동시에 한 번에 하나만 돌고, 도는 중에 요청이 오면 끝난 뒤 한 번 더 돈다.
 */
let syncPromise: Promise<void> | null = null;
function syncPlan(): Promise<void> {
  if (!isRouteStorageReady() || !activeDestId || !currentTripId) return Promise.resolve();
  if (syncPromise) {
    syncAgain = true;
    return syncPromise;
  }
  syncPromise = (async () => {
    try {
      do {
        syncAgain = false;
        await syncOnce();
      } while (syncAgain);
    } finally {
      syncPromise = null;
    }
  })();
  return syncPromise;
}

/** 서로 다른 두 화면이 같은 DAY를 계속 고쳐 쓰는 핑퐁이 생기면 DB를 두드리는 걸 멈추는 안전장치 —
 *  정상 사용(수십 초에 몇 번 저장)에선 걸리지 않는다. */
const recentSaveTimes: number[] = [];
function saveRateExceeded(): boolean {
  const now = Date.now();
  while (recentSaveTimes.length && now - recentSaveTimes[0] > 20000) recentSaveTimes.shift();
  if (recentSaveTimes.length >= 12) {
    console.error('[Route] 20초 안에 저장이 너무 많이 반복돼 잠시 저장을 멈춥니다.');
    return true;
  }
  recentSaveTimes.push(now);
  return false;
}

/** 읽기/저장이 실패했을 때 잠시 뒤 다시 시도 (네트워크 순단 대비, 계속 실패하면 포기) */
let syncRetryCount = 0;
function retrySyncSoon(): void {
  if (syncRetryTimer || syncRetryCount >= 5) return;
  syncRetryCount += 1;
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    void syncPlan();
  }, 3000);
}

async function syncOnce(): Promise<void> {
  const destId = activeDestId;
  const tripId = currentTripId;
  if (!destId || !tripId || !isRouteStorageReady() || days.length === 0) return;

  // 열어 본 DAY(와 AI가 채운 DAY)는 시작/끝 앵커가 들어간 상태가 "내 화면" — 예전 저장과 같은 기준.
  // 한 번도 안 연 빈 DAY는 건드리지 않는다(앵커만 든 DAY가 괜히 생겨 저장되지 않게).
  const active = activeDay();
  days.forEach((d) => { if (d === active || d.stopIds.length > 0) ensureDayAnchors(d); });
  const localByDay = days.map((d) => buildStoredStops(d));

  const shape = dayShape;
  const stored = await loadRoutePlanShaped(destId, shape);
  if (!stored) { retrySyncSoon(); return; }
  // 친구가 방금 새로 담은 장소는 내 화면엔 아직 없다 — 이걸 못 불러오면 "없는 장소"로 보고 내 저장이
  // 지워 버리므로, 불러오지 못했으면 아무것도 쓰지 않고 중단한다.
  const referenced = stored.flatMap((sd) => sd.stops.map((s) => s.placeId).filter((id): id is string => !!id));
  if (!(await ensurePlacesLoaded(referenced))) { retrySyncSoon(); return; }

  const stillHere = () => destId === activeDestId;
  const remoteByDay = new Map(stored.map((sd) => [sd.dayIndex - shape.base, sd.stops] as const));
  const applies: Array<{ index: number; merged: StoredStop[]; local: StoredStop[] }> = [];
  let failed = false;

  for (let i = 0; i < localByDay.length; i++) {
    const local = localByDay[i];
    const plan = planDaySync(syncedByDay.get(i) ?? [], local, remoteByDay.get(i) ?? [], baseUnknownDays.has(i));

    if (plan.saveNeeded) {
      if (saveRateExceeded()) { failed = true; continue; }
      const result = await saveRouteDayShaped(tripId, destId, i + shape.base, plan.merged, shape);
      if (result !== 'ok') {
        failed = true;
        // 지우기까지만 되고 넣기가 실패했다면 DB의 이 DAY가 비어 있을 수 있다 — 다음엔 내 화면을 정본으로
        if (result === 'partial' && stillHere()) baseUnknownDays.add(i);
        continue;
      }
    }
    if (!stillHere()) continue; // 저장하는 사이 다른 여행지로 넘어갔으면 새 화면 상태를 건드리지 않는다
    syncedByDay.set(i, plan.merged);
    baseUnknownDays.delete(i);
    if (plan.applyNeeded) applies.push({ index: i, merged: plan.merged, local });
  }

  if (!failed) syncRetryCount = 0;
  if (stillHere() && rtContainer) {
    let changed = false;
    for (const a of applies) {
      const day = days[a.index];
      if (!day) continue;
      // 읽고 저장하는 사이 내가 또 고쳤으면 덮어쓰지 않는다 — 한 번 더 돌면서 내 최신 상태를 얹어 저장한다
      if (!sameStops(buildStoredStops(day), a.local)) { syncAgain = true; continue; }
      applyStoredDay(day, a.index, a.merged);
      changed = true;
    }
    if (changed) refreshAll(rtContainer, { refit: false });
  }
  if (failed) retrySyncSoon();
}

/** DB 동선에 있지만 내 화면엔 없는 장소(친구가 방금 담은 곳)를 불러온다. 못 불러오면 false. */
async function ensurePlacesLoaded(placeIds: string[]): Promise<boolean> {
  const missing = [...new Set(placeIds)].filter((id) => !placeById.has(id));
  if (missing.length === 0) return true;
  const { data, error } = await supabase.from('places').select('*').in('id', missing);
  if (error) {
    console.error('[Route] 새로 담긴 장소 로드 실패:', error.message);
    return false;
  }
  const dest = activeDestId ? allDestinations.find((d) => d.id === activeDestId) : null;
  (data ?? []).forEach((pl) => {
    placeById.set(pl.id, pl);
    if (pl.lat == null || pl.lng == null || pl.id === basecamp?.id) return;
    if (dest && !placeBelongsToDestination(pl, dest)) return;
    if (!candidatePlaces.some((c) => c.id === pl.id)) candidatePlaces.push(pl);
  });
  return true;
}

/**
 * 저장된 정류지 하나를 화면의 장소 id로 되돌린다. 지도에 직접 찍은 지점·숙소 재방문은 places 행이
 * 없어 불러올 때마다 새 id가 필요한데, 이미 같은 이름·좌표의 것이 있으면 새로 만들지 않고 그걸
 * 다시 쓴다 — 안 그러면 동기화할 때마다 좌측 후보 목록에 같은 지점이 계속 쌓여 "중복으로 담기는" 것처럼 보인다.
 */
function resolveStoredStopId(s: StoredStop, dayIndex: number, used: string[]): string | null {
  if (s.placeId) return placeById.has(s.placeId) ? s.placeId : null;
  if (s.customLat == null || s.customLng == null) return null;

  // 도착 공항(DAY 0의 첫 정류지) / 출발 공항(마지막 DAY의 끝 정류지)인지 이름+좌표로 확인 — 맞으면
  // 고정 id의 앵커 Place로 복원(일반 adhoc 핀처럼 취급하면 안 됨: 좌측 후보 목록에 뜨거나, 다음
  // 렌더에서 ensureDayAnchors가 중복으로 또 만들어 버림).
  const isArrivalMatch =
    dayIndex === 0 &&
    dayShape.base === 0 &&
    s.customName === activeDestArrivalAirport &&
    s.customLat === activeDestArrivalLat &&
    s.customLng === activeDestArrivalLng;
  const isDepartureMatch =
    dayIndex === days.length - 1 &&
    s.customName === activeDestDepartureAirport &&
    s.customLat === activeDestDepartureLat &&
    s.customLng === activeDestDepartureLng;
  if (isArrivalMatch && arrivalAirportPlace()) return arrivalAirportId();
  if (isDepartureMatch && departureAirportPlace()) return departureAirportId();

  const name = s.customName || (s.purpose ? '숙소' : '직접 추가한 장소');
  const sameSpot = (pl: Place) =>
    pl.name === name &&
    pl.lat != null && pl.lng != null &&
    pl.lat.toFixed(6) === s.customLat!.toFixed(6) &&
    pl.lng.toFixed(6) === s.customLng!.toFixed(6);
  const reuse = (match: (id: string) => boolean): string | null => {
    for (const [id, pl] of placeById) if (!used.includes(id) && match(id) && sameSpot(pl)) return id;
    return null;
  };

  if (s.purpose) {
    // "숙소 들르기"로 저장된 재방문 지점 — purpose가 있는 건 이 종류뿐이라(일반 adhoc 핀/공항은
    // 항상 null) 좌표 매칭 없이 purpose 유무만으로 확실히 구분된다.
    const found = reuse((id) => isRevisitId(id) && lodgingRevisitPurpose.get(id) === s.purpose);
    if (found) return found;
    const p = makeRevisitPlace(makeAdhocPlace(name, s.customLat, s.customLng), s.purpose);
    placeById.set(p.id, p);
    return p.id;
  }

  // 지도에 직접 찍었던 일반 지점 복원
  const found = reuse((id) => id.startsWith('adhoc-'));
  if (found) return found;
  const p = makeAdhocPlace(name, s.customLat, s.customLng);
  placeById.set(p.id, p);
  candidatePlaces.push(p);
  return p.id;
}

/** 저장 형식의 한 DAY를 화면 상태(순서·시각·메모·이동수단·체류시간)로 복원 */
function applyStoredDay(day: RouteDay, dayIndex: number, stops: StoredStop[]): void {
  const ids: string[] = [];
  let prevId: string | null = null;

  stops.forEach((s) => {
    const id = resolveStoredStopId(s, dayIndex, ids);
    if (!id) return; // 원본 장소가 지워졌으면 조용히 건너뜀
    ids.push(id);

    // 값이 없으면 지운다 — 친구가 시각/메모를 지웠을 때 내 화면에 예전 값이 남지 않게
    const tk = timeKey(day.id, id);
    if (s.arriveTime) timeOverride.set(tk, s.arriveTime); else timeOverride.delete(tk);
    if (s.memo) memoStore.set(tk, s.memo); else memoStore.delete(tk);
    if (s.customDwellMin != null) customDwellStore.set(id, s.customDwellMin); else customDwellStore.delete(id);
    if (prevId) {
      const lk = legKey(prevId, id);
      if (s.travelMode) legModeOverride.set(lk, s.travelMode as Leg['mode']); else legModeOverride.delete(lk);
    }
    prevId = id;
  });

  day.stopIds = ids;
}

/** 저장된 동선을 모듈 상태로 복원. 저장된 DAY가 하나도 없으면 false */
function applyStoredPlan(stored: Awaited<ReturnType<typeof loadRoutePlanShaped>>): boolean {
  if (!stored || stored.length === 0) return false;

  let applied = false;
  stored.forEach((sd) => {
    const local = sd.dayIndex - dayShape.base; // 저장된 day_index → 화면의 DAY 위치
    const day = days[local];
    if (!day) return; // 저장된 DAY 수가 더 많으면(기간이 줄어든 경우) 남는 건 무시
    // 예전에 동시 저장이 겹쳐 DB에 같은 장소가 두 번 들어가 있어도 한 번만 복원한다 — 화면이
    // DB와 달라지므로 첫 동기화에서 DB의 중복도 정리된다.
    applyStoredDay(day, local, dedupeStops(sd.stops));
    applied = true;
  });

  return applied;
}

function removeStop(placeId: string): void {
  const day = activeDay();
  day.stopIds = day.stopIds.filter((id) => id !== placeId);
}

/** 새 장소를 추가할 때 무조건 맨 끝에 붙이지 않고, 그 DAY의 "끝 정류지"(숙소/공항 앵커)
 * 바로 앞에 끼워 넣는다 — 앵커 위치는 고정이 아니라 사용자가 드래그하면 자유롭게 옮길 수
 * 있지만, 그냥 장소를 추가하는 것만으로 이미 자리잡은 끝 앵커를 마지막 자리에서 밀어내는
 * 건 자연스럽지 않다는 피드백 반영("장소를 추가하면 자연스럽게 첫 숙소와 끝 숙소 사이에
 * 들어가고, 수동으로 옮길 때만 옮겨지게"). 끝 앵커가 아직 stopIds에 없으면(처음 추가하는
 * 경우 등) 그냥 끝에 붙인다. */
function appendStopBeforeEndAnchor(day: RouteDay, placeId: string): void {
  // 이미 이 DAY에 있는 장소는 또 넣지 않는다 — 친구가 먼저 담았는데 내 화면은 아직 모르는 경우,
  // 검색/지도/카드 어디서 담든 같은 장소가 두 번 들어가던 중복의 공통 입구.
  if (day.stopIds.includes(placeId)) return;
  const dayIndex = days.findIndex((d) => d.id === day.id);
  const { startId, endId } = dayAnchorIds(dayIndex);
  // 시작=끝이 같은 앵커(전환 없는 보통 날)면 그 하나뿐인 앵커 자체가 "끝" 자리를 겸하므로,
  // 굳이 앞에 끼울 필요 없이 그냥 맨 끝에 붙이면 이미 앵커 뒤(=시작과 끝 사이)에 놓인다.
  // 앵커가 시작/끝으로 서로 다른 두 개일 때만(DAY1의 공항→숙소, 전환일의 숙소A→숙소B 등)
  // 뒤쪽 앵커 바로 앞에 끼워 넣어야 한다.
  const endIdx = endId && endId !== startId ? day.stopIds.indexOf(endId) : -1;
  if (endIdx !== -1) { day.stopIds.splice(endIdx, 0, placeId); return; }
  // AI 일정이 붙인 끝(숙소로 돌아가기·마지막 날 출발 역)이 있으면 그 앞에
  const tail = fixedTailIndex(day, dayIndex);
  if (tail !== -1) { day.stopIds.splice(tail, 0, placeId); return; }
  day.stopIds.push(placeId);
}

/** 하루의 맨 끝에 고정된 정류지 — "숙소로 돌아가기"이거나, 마지막 날 맨 끝의 직접 넣은 지점(출발 역). 없으면 -1 */
function fixedTailIndex(day: RouteDay, dayIndex: number): number {
  const i = day.stopIds.length - 1;
  if (i < 1) return -1;
  const id = day.stopIds[i];
  if (lodgingRevisitPurpose.get(id) === RETURN_PURPOSE) return i;
  if (dayIndex === days.length - 1 && id.startsWith('adhoc-')) return i;
  return -1;
}

/* ── 실행 취소 / 다시 실행 (DAY별 stopIds 스냅샷) ── */
function pushHistory(dayId: string = activeDayId): void {
  const day = days.find((d) => d.id === dayId);
  if (!day) return;
  const h = historyByDay.get(dayId) ?? { past: [], future: [] };
  h.past.push([...day.stopIds]);
  if (h.past.length > 30) h.past.shift();
  h.future = [];
  historyByDay.set(dayId, h);
}

function doUndo(container: HTMLElement): void {
  const day = activeDay();
  const h = historyByDay.get(day.id);
  if (!h || h.past.length === 0) return;
  h.future.push([...day.stopIds]);
  day.stopIds = h.past.pop()!;
  refreshAll(container, { refit: false });
}

function doRedo(container: HTMLElement): void {
  const day = activeDay();
  const h = historyByDay.get(day.id);
  if (!h || h.future.length === 0) return;
  h.past.push([...day.stopIds]);
  day.stopIds = h.future.pop()!;
  refreshAll(container, { refit: false });
}

function updateUndoRedoState(container: HTMLElement): void {
  const h = historyByDay.get(activeDay().id);
  const undoBtn = container.querySelector('#rt-undo') as HTMLButtonElement | null;
  const redoBtn = container.querySelector('#rt-redo') as HTMLButtonElement | null;
  if (undoBtn) undoBtn.disabled = !h || h.past.length === 0;
  if (redoBtn) redoBtn.disabled = !h || h.future.length === 0;
}

/* ── 즉석 추가(지도에 직접 추가) — 세션 메모리에만 유지되는 가상 장소 ── */
function makeAdhocPlace(name: string, lat: number, lng: number): Place {
  adhocSeq += 1;
  return {
    id: 'adhoc-' + Date.now() + '-' + adhocSeq,
    trip_id: currentTripId,
    name,
    lat,
    lng,
    address: null,
    photo_url: null,
    category: '직접 추가',
    notes: null,
    added_by: null,
    created_at: new Date().toISOString(),
    likes_count: 0,
    google_place_id: null,
    google_rating: null,
    photo_ref: null,
    opening_hours: null,
    mood: '가고싶어',
    status: 'idea',
    is_idea: false,
    sort_order: 0,
    destination_id: null,
    group_id: null,
    group_name: null,
    group_order: null,
    price_note: null,
    is_excluded: false,
    price_per_night: null,
    price_currency: null,
    room_condition: null,
    excluded_reason: null,
    linked_url: null,
    linked_url_title: null,
  };
}

/* ── "숙소 들르기" — 하루 중간에 숙소로 되돌아오는 지점(짐 두기 등) ──
 * 실제 candidatePlaces에 없는 합성 Place라, id를 'revisit-'로 구분해 adhoc과 같은 방식
 * (place_id 없이 좌표만)으로 저장한다. 좌표는 그 순간 기준 숙소와 동일해 이동시간 계산이
 * 실제 거리로 정확히 되고, 이름도 숙소 이름을 그대로 써서 지도/타임라인에서 "그 숙소"임을
 * 바로 알아볼 수 있게 한다. */
const REVISIT_PREFIX = 'revisit-';
let revisitSeq = 0;
function isRevisitId(id: string): boolean {
  return id.startsWith(REVISIT_PREFIX);
}
function makeRevisitPlace(basecampPlace: Place, purpose: string): Place {
  revisitSeq += 1;
  const id = REVISIT_PREFIX + Date.now() + '-' + revisitSeq;
  const p: Place = { ...basecampPlace, id };
  lodgingRevisitPurpose.set(id, purpose);
  return p;
}

/** 구글 검색 결과 1건을 지도에 임시로 찍을 Place로 변환 — google_place_id가 있는 "진짜"
 * 장소라 makeAdhocPlace(이름만 있는 가짜 핀)와 다르다. Brainstorm에 담기 전까지만 쓰는
 * 임시 id('search-'+place_id)라 담고 나면 실제 DB row의 id로 교체된다. */
function googleResultToPlace(g: GooglePlaceResult): Place {
  return {
    id: 'search-' + (g.place_id || Date.now() + '-' + Math.random().toString(36).slice(2)),
    trip_id: currentTripId,
    name: g.name,
    lat: g.lat,
    lng: g.lng,
    address: g.address,
    photo_url: g.photoUrl,
    category: g.category,
    notes: null,
    added_by: null,
    created_at: new Date().toISOString(),
    likes_count: 0,
    google_place_id: g.place_id,
    google_rating: g.rating,
    photo_ref: null,
    opening_hours: g.openingHours,
    mood: null,
    status: 'idea',
    is_idea: false,
    sort_order: 0,
    destination_id: null,
    group_id: null,
    group_name: null,
    group_order: null,
    price_note: null,
    is_excluded: false,
    price_per_night: null,
    price_currency: null,
    room_condition: null,
    excluded_reason: null,
    linked_url: null,
    linked_url_title: null,
  };
}

/* ══════════════════ 데이터 로딩 ══════════════════ */

async function loadTrip(tripId: string): Promise<Trip | null> {
  const cached = store.get('currentTrip');
  if (cached && cached.id === tripId) return cached;
  const { data, error } = await supabase.from('trips').select('*').eq('id', tripId).single();
  if (error) {
    console.error('[Route] Trip load error:', error.message);
    return null;
  }
  return data;
}

async function loadPlaces(tripId: string): Promise<Place[]> {
  const { data, error } = await supabase.from('places').select('*').eq('trip_id', tripId).not('mood', 'is', null);
  if (error) {
    console.error('[Route] places load error:', error.message);
    return [];
  }
  return data ?? [];
}

/** shortlist 확정 결과(숙소 + 확정 장소들)를 이어받아 초기 상태 구성 */
async function buildFromShortlist(trip: Trip, places: Place[]): Promise<void> {
  placeById = new Map(places.map((p) => [p.id, p]));

  const dests = await loadDestinations(trip);
  allDestinations = dests;
  const activeDest = resolveActiveDestination(trip.id, dests);
  activeDestId = activeDest && !isSyntheticDestination(activeDest.id) ? activeDest.id : null;
  activeDestName = activeDest?.name ?? '';
  activeDestArrivalAirport = activeDest?.arrival_airport ?? null;
  activeDestArrivalTime = activeDest?.arrival_time ?? null;
  activeDestArrivalLat = activeDest?.arrival_lat ?? null;
  activeDestArrivalLng = activeDest?.arrival_lng ?? null;
  activeDestArrivalPhoto = activeDest?.arrival_photo_url ?? null;
  activeDestArrivalRating = activeDest?.arrival_rating ?? null;
  activeDestDepartureAirport = activeDest?.departure_airport ?? null;
  activeDestDepartureTime = activeDest?.departure_time ?? null;
  activeDestDepartureLat = activeDest?.departure_lat ?? null;
  activeDestDepartureLng = activeDest?.departure_lng ?? null;
  activeDestDeparturePhoto = activeDest?.departure_photo_url ?? null;
  activeDestDepartureRating = activeDest?.departure_rating ?? null;
  activeDestAiPlanNotes = activeDest?.ai_plan_notes ?? null;
  const segments = activeDest ? await loadStaySegments(trip, activeDest) : [];
  const seg = activeDest ? resolveActiveSegment(activeDest.id, segments) : null;
  // 날짜 순으로 정렬해 둬야 basecampForDay()가 dayIndex 순서와 맞게 구간을 찾는다
  staySegments = [...segments].sort((a, b) => (a.start_date ?? '').localeCompare(b.start_date ?? ''));

  const basecampId = seg?.basecamp_place_id ?? trip.shortlist_basecamp_place_id ?? null;
  basecamp = basecampId ? placeById.get(basecampId) ?? null : null;

  // SHORTLIST Step3의 "확정" 목록(숙소 4km 이내로 자동 필터링됨)이 아니라, 이 여행지에서
  // Brainstorm으로 분류한 장소 전체를 후보로 쓴다 — 숙소 근처만 보이던 문제 수정.
  // (loadPlaces가 이미 mood(VISIT/FOOD/ACTIVITY로 분류됨)가 있는 것만 불러온 상태)
  // 여행지가 바뀌는 날(프라하 12/20 → 빈 12/20)은 두 여행지 모두에서 같은 하루로 보인다 — 프라하에선 마지막 DAY,
  // 빈에선 첫 DAY(같은 DAY 번호, 같은 저장 행). 그날을 짤 수 있게 상대 여행지의 숙소·장소도 불러온다.
  // 상대 여행지 장소는 그날에만 후보로 보인다(candidateVisible).
  const shape: DayShape = activeDestId
    ? destDayShape(dests, activeDestId, trip, { showSharedFirst: true })
    : { base: 0, count: 0, lastIndex: 0, absorbedNext: null, sharedPrev: null };
  absorbedNextBasecamp = null;
  sharedPrevBasecamp = null;
  otherDestPlaceIds = new Set();
  const sortedSegs = async (d: TripDestination) =>
    [...(await loadStaySegments(trip, d))].sort((a, b) => (a.start_date ?? '').localeCompare(b.start_date ?? ''));
  if (shape.absorbedNext) {
    const nextBcId = (await sortedSegs(shape.absorbedNext))[0]?.basecamp_place_id ?? null; // 다음 여행지 첫 밤의 숙소
    absorbedNextBasecamp = nextBcId ? placeById.get(nextBcId) ?? null : null;
  }
  if (shape.sharedPrev) {
    const prevSegs = await sortedSegs(shape.sharedPrev.dest);
    const prevBcId = prevSegs[prevSegs.length - 1]?.basecamp_place_id ?? null; // 앞 여행지 마지막 밤의 숙소
    sharedPrevBasecamp = prevBcId ? placeById.get(prevBcId) ?? null : null;
  }
  const otherDests = [shape.absorbedNext, shape.sharedPrev?.dest].filter((d): d is TripDestination => !!d);
  candidatePlaces = [...placeById.values()].filter(
    (p) =>
      p.id !== basecampId &&
      p.id !== absorbedNextBasecamp?.id &&
      p.id !== sharedPrevBasecamp?.id &&
      p.lat != null &&
      p.lng != null &&
      (!activeDest || placeBelongsToDestination(p, activeDest) || otherDests.some((od) => placeBelongsToDestination(p, od)))
  );
  if (otherDests.length && activeDest) {
    candidatePlaces.forEach((p) => {
      if (!placeBelongsToDestination(p, activeDest)) otherDestPlaceIds.add(p.id);
    });
  }

  // 체류 일수 = 여행지 전체 기간 기준(숙소 나누기로 구간이 쪼개져 있어도 DAY는 전체 기간을
  // 다 채워야 함 — 활성 구간의 날짜만 쓰면 그 구간의 좁혀진 기간만큼만 DAY가 생기는 버그가 있었음)
  const start = activeDest?.start_date ?? seg?.start_date ?? trip.start_date;
  const end = activeDest?.end_date ?? seg?.end_date ?? trip.end_date;
  dayRangeStartDate = start ?? null;
  let nights = 1;
  if (start && end) {
    const d = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000);
    nights = Math.max(1, d);
  }
  // DAY 개수 = 숙박 일수 + 1 — 마지막 날(체크아웃/출국하는 날)도 "시작 숙소 → 마지막 공항"으로
  // 이동하는 실제 하루라 그 자체가 DAY여야 한다. nights만 쓰면 그 마지막 날이 통째로 빠져서
  // (예: 26~30일, 4박인데 DAY1~4까지만 생기고 30일이 아예 안 잡히는) 버그가 있었다.
  const dayCountRaw = Math.max(2, Math.min(nights, 10) + 1);
  dayShape = activeDestId ? shape : { base: 0, count: dayCountRaw, lastIndex: dayCountRaw - 1, absorbedNext: null, sharedPrev: null };
  const dayCount = dayShape.count;
  // 앞 여행지가 가져간 첫 날(base)은 건너뛰므로 화면의 첫 DAY는 base일 뒤 날짜다
  if (dayRangeStartDate && dayShape.base > 0) {
    const d0 = parseISODate(dayRangeStartDate);
    d0.setDate(d0.getDate() + dayShape.base);
    dayRangeStartDate = toISODate(d0);
  }

  // 이 여행지 앞에 다른 여행지가 있으면(날짜순) 그만큼 DAY 번호를 밀어서, 여행 전체 기준으로
  // 이어지는 번호를 보여준다(예: 방콕 DAY1~3 다음 푸켓은 DAY4부터). 날짜가 비어 있는 여행지가
  // 섞여 있어도(아직 계획 중) 에러 없이 1일치로 계산해 넘어간다.
  // 첫 날을 앞 여행지와 함께 보여주면 그 날은 앞 여행지 마지막 DAY와 같은 번호다(빈 12/20 = DAY 3)
  dayNumberOffset = activeDestId ? dayNumberOffsetFor(dests, activeDestId, trip) - (shape.sharedPrev ? 1 : 0) : 0;

  days = Array.from({ length: dayCount }, (_, i) => ({
    id: 'day-' + (i + 1),
    label: 'DAY ' + (dayNumberOffset + i + 1),
    stopIds: [],
  }));
  activeDayId = days[Math.min(Math.max(pendingDayIndex ?? 0, 0), days.length - 1)].id;
  pendingDayIndex = null;


  // 저장된 동선이 있으면 그걸 복원(협업/새로고침). 없으면 전부 빈 DAY로 시작 —
  // 후보가 이제 Brainstorm 전체(숙소 근처만이 아님)라 자동으로 채우면 오히려 어수선해짐.
  // 사용자가 왼쪽 검색 패널·지도 클릭으로 직접 골라 담는다.
  let restored = false;
  if (activeDestId) {
    const stored = await loadRoutePlanShaped(activeDestId, dayShape);
    // 친구가 ROUTE에서 새로 담은 장소 등 내 첫 로딩 목록(mood 있는 것만)에 없는 장소도 불러온 뒤에
    // 복원한다 — 안 그러면 "없는 장소"로 보고 건너뛰고, 그 상태로 저장하면서 DB에서 지워 버린다.
    if (stored) await ensurePlacesLoaded(stored.flatMap((sd) => sd.stops.map((s) => s.placeId).filter((id): id is string => !!id)));
    restored = applyStoredPlan(stored);
    syncedByDay = new Map((stored ?? []).map((sd) => [sd.dayIndex - dayShape.base, sd.stops] as const));
  }
}

/* ══════════════ 실제 길찾기 (Routes API + DB 캐시) ══════════════ */

/**
 * 현재 DAY의 구간들을 실제 경로 데이터로 채운다(모드 3종 동시 조회 — 교통편 비교에도 그대로 사용).
 * 실패하거나 키가 없으면 조용히 추정치를 유지한다(원칙 3-1대로 화면에 "추정"으로 표기됨).
 */
async function loadRealLegsForActiveDay(container: HTMLElement, force = false): Promise<void> {
  const day = activeDay();
  if (!day) return;
  const stops = orderedStops(day).filter((p) => p.lat != null && p.lng != null);
  if (stops.length < 2) return;

  const pending: Array<{ id: string; from: Pt; to: Pt }> = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const key = legKey(stops[i].id, stops[i + 1].id);
    if (realLegs.has(key)) continue; // 이미 받아온 구간은 다시 묻지 않음
    // 최근에 실패한 구간도 다시 묻지 않는다. 단 사용자가 버튼으로 직접 부른 경우(force)는 다시 시도한다
    if (force) clearLegFailures([key]);
    else if (isLegCoolingDown(key)) continue;
    pending.push({
      id: key,
      from: { lat: stops[i].lat!, lng: stops[i].lng! },
      to: { lat: stops[i + 1].lat!, lng: stops[i + 1].lng! },
    });
  }
  if (!pending.length || realLegPending) return;

  realLegPending = true;
  setLegLoading(container, true);
  try {
    // route-legs.ts는 Vercel Hobby 플랜의 서버리스 함수 12개 한도를 넘겨 route-matrix.ts에
    // 합쳐졌다(body에 legs가 있으면 이 경로로 분기됨) — api/route-matrix.ts 상단 설명 참고.
    // 12구간씩 나눠 보낸다(Cloudflare 요청당 외부 호출 한도) — utils/routeLegs.ts
    const reply = await requestRouteLegs(pending, ['WALK', 'TRANSIT', 'DRIVE']);
    if (!reply.ok) {
      markLegsFailed(pending.map((p) => p.id));
      // 실패해도 화면은 조용히 추정치를 유지하지만(원칙), 원인 진단을 위해 콘솔에는 남긴다 —
      // 서버 함수 로그(Vercel)는 사용자가 못 보므로, 흔한 원인(키 미설정/Routes API 미활성화)을
      // 여기서 바로 확인할 수 있게 응답 본문까지 찍는다.
      console.error('[Route] /api/route-matrix 실패:', reply.status, reply.text);
      return;
    }
    const json = reply.json;
    reportRouteError('Route', json);
    const results: Array<{ id: string; modes: Record<string, RealLeg> }> = json?.results ?? [];
    let got = false;
    results.forEach((r) => {
      if (r.modes && Object.keys(r.modes).length) {
        realLegs.set(r.id, r.modes);
        got = true;
      }
    });
    markLegsFailed(pending.filter((p) => !realLegs.has(p.id)).map((p) => p.id));
    if (!got) {
      console.warn('[Route] /api/route-matrix가 응답은 했지만 실측 구간이 0개 — 키/Routes API 활성화/요금제를 확인하세요.', json);
    }
    if (got && rtContainer) {
      renderRightPanel(rtContainer);
      drawRouteOnMap(false);
    }
  } catch (e) {
    markLegsFailed(pending.map((p) => p.id));
    console.error('[Route] /api/route-matrix 요청 자체가 실패(네트워크/CORS 등):', e);
  } finally {
    realLegPending = false;
    setLegLoading(container, false);
  }
}

function setLegLoading(container: HTMLElement, on: boolean): void {
  const el = container.querySelector('#rt-legs-loading') as HTMLElement | null;
  if (el) el.style.display = on ? '' : 'none';
  const btn = container.querySelector('#rt-legs-real-btn') as HTMLButtonElement | null;
  if (btn) btn.disabled = on;
}

/** dayIndex(0-based)의 실제 캘린더 날짜(YYYY-MM-DD). 시작일을 모르면 null */
function dayDateISO(dayIndex: number): string | null {
  if (!dayRangeStartDate) return null;
  const d = parseISODate(dayRangeStartDate);
  d.setDate(d.getDate() + dayIndex);
  return toISODate(d);
}

function dayDateLabel(dayIndex: number): string {
  if (!dayRangeStartDate) return '';
  const d = parseISODate(dayRangeStartDate);
  d.setDate(d.getDate() + dayIndex);
  const week = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
  return (d.getMonth() + 1) + '.' + String(d.getDate()).padStart(2, '0') + ' (' + week + ')';
}

/**
 * 이 DAY(dayIndex, 0-based)에 실제로 묵는 숙소 — 숙소를 여러 구간으로 나눈 여행이면
 * (예: 앞 3박은 A호텔, 뒤 2박은 B호텔) 구간마다 다른 숙소를 반환한다.
 * 구간이 하나뿐이거나 날짜를 못 찾으면 대표 basecamp로 안전하게 폴백한다.
 * ⚠️ ROUTE 화면과 AI 일정 짜기 양쪽 다 "그날의 출발지"를 구할 땐 반드시 이 함수를 써야
 *    한다 — 예전엔 global `basecamp` 하나만 써서 숙소를 나눠도 첫 구간 호텔에 계속
 *    머무는 것처럼 동선이 짜였던 버그가 있었다.
 */
function basecampForDay(dayIndex: number): Place | null {
  // 다음 여행지로 넘어가는 마지막 날은 다음 여행지(비엔나)의 숙소에서 끝난다
  if (isAbsorbingDay(dayIndex) && absorbedNextBasecamp) return absorbedNextBasecamp;
  return ownBasecampForDay(dayIndex);
}

/** 다음 여행지의 첫 날을 합쳐 받은 마지막 날인가 */
function isAbsorbingDay(dayIndex: number): boolean {
  return !!dayShape.absorbedNext && dayIndex === days.length - 1;
}

/** 앞 여행지의 마지막 날과 같은 하루인 첫 날인가(빈에서 본 12/20) */
function isSharedFirstDay(dayIndex: number): boolean {
  return !!dayShape.sharedPrev && dayIndex === 0;
}

/** 두 여행지가 겹치는 하루인가 */
function isSharedDay(dayIndex: number): boolean {
  return isAbsorbingDay(dayIndex) || isSharedFirstDay(dayIndex);
}

/** 이 여행지 자신의 숙소(다음 여행지로 넘어가는 날의 끝 숙소 대체를 적용하지 않은 값) */
function ownBasecampForDay(dayIndex: number): Place | null {
  if (staySegments.length <= 1) return basecamp;
  const dateISO = dayDateISO(dayIndex);
  // ⚠️ end_date는 "체크아웃 날짜"라 다음 구간의 start_date와 같은 값을 공유한다(숙소 나누기가
  // 그렇게 저장함 — shortlist.ts의 splitSegmentToRange 참고). 그래서 end_date를 <=로 포함시키면
  // 두 구간이 그 경계일 하루를 동시에 "내 날짜"라고 주장하게 되고, 날짜순 정렬된 배열에서
  // find()는 항상 앞(체크아웃하는 쪽) 구간을 먼저 찾아버려 — 실제로는 그날 밤 새 숙소로
  // 옮겼는데도 전날 숙소가 계속 뜨는 버그가 났었다. end_date는 그 날짜를 포함하지 않는(<)
  // 것으로 봐야 경계일이 "체크인하는 새 구간" 쪽으로 정확히 붙는다.
  const seg = dateISO
    ? staySegments.find((s) => s.start_date && s.end_date && dateISO >= s.start_date && dateISO < s.end_date)
    : null;
  // 어느 구간에도 안 걸리는 날짜는(=마지막 구간의 end_date, 즉 짐 싸서 나가는 출국일 자체)
  // "그 전날 밤을 보낸 마지막 숙소"로 보는 게 맞다 — staySegments[0](첫 구간)으로 폴백하면
  // 출국일에 엉뚱하게 여행 첫 숙소가 나와버린다.
  const id = (seg ?? staySegments[staySegments.length - 1])?.basecamp_place_id ?? null;
  if (!id) return basecamp;
  return placeById.get(id) ?? basecamp;
}

/**
 * 이 DAY를 "시작하는" 숙소 — basecampForDay(그 밤을 보낼 숙소)와는 다른 개념이다.
 * 숙소를 나눈 여행에서 체크아웃하는 날은, 그날 시작은 전날 밤 묵었던 숙소이고 끝은
 * 새로 옮긴 숙소라야 한다(예: A[26~27), B[27~29)일 때 27일은 시작=A, 끝=B).
 * 오늘 날짜에 end_date가 걸리는 구간(=오늘 체크아웃하는 구간)이 있으면 그 숙소가 "시작"이고,
 * 없으면(체크아웃이 없는 보통의 날) 오늘 묵는 숙소와 동일하다.
 */
function startHotelForDay(dayIndex: number): Place | null {
  // 앞 여행지에서 넘어오는 첫 날은 앞 여행지 숙소(전날 밤 묵은 곳)에서 시작한다
  if (isSharedFirstDay(dayIndex) && sharedPrevBasecamp) return sharedPrevBasecamp;
  if (staySegments.length <= 1) return basecamp;
  const dateISO = dayDateISO(dayIndex);
  if (dateISO) {
    const checkoutSeg = staySegments.find((s) => s.end_date === dateISO);
    if (checkoutSeg?.basecamp_place_id) {
      return placeById.get(checkoutSeg.basecamp_place_id) ?? basecamp;
    }
  }
  return ownBasecampForDay(dayIndex);
}

/* ══════════════ 공항 정류지(DAY 1 도착 / 마지막 DAY 출발) ══════════════ */

/** 공항 이름/좌표로 실제 Place 객체를 만든다 — 지도에 그리고 이동시간을 계산할 수 있도록
 * makeAdhocPlace와 같은 모양이지만, id가 destination당 고정이라 매 렌더마다 새로 생기지 않는다.
 * 사진/평점은 자동완성에서 실제로 고른 뒤 getPlaceDetails로 받아온 값을 그대로 넘겨받는다
 * (원칙 3-1 — 실측 없이 지어내지 않고, 없으면 그냥 null로 둔다). */
function makeAnchorPlace(
  id: string,
  name: string,
  lat: number,
  lng: number,
  photoUrl: string | null = null,
  rating: number | null = null
): Place {
  return {
    id,
    trip_id: currentTripId,
    name,
    lat,
    lng,
    address: null,
    photo_url: photoUrl,
    category: '공항',
    notes: null,
    added_by: null,
    created_at: new Date().toISOString(),
    likes_count: 0,
    google_place_id: null,
    google_rating: rating,
    photo_ref: null,
    opening_hours: null,
    mood: null,
    status: 'idea',
    is_idea: false,
    sort_order: 0,
    destination_id: null,
    group_id: null,
    group_name: null,
    group_order: null,
    price_note: null,
    is_excluded: false,
    price_per_night: null,
    price_currency: null,
    room_condition: null,
    excluded_reason: null,
    linked_url: null,
    linked_url_title: null,
  };
}

function arrivalAirportId(): string | null {
  return activeDestId ? 'arrival-airport:' + activeDestId : null;
}
function departureAirportId(): string | null {
  return activeDestId ? 'departure-airport:' + activeDestId : null;
}

/** 좌표까지 있어야(=자동완성에서 실제로 골랐어야) 진짜 정류지로 취급한다 */
function arrivalAirportPlace(): Place | null {
  const id = arrivalAirportId();
  if (!id || !activeDestArrivalAirport || activeDestArrivalLat == null || activeDestArrivalLng == null) return null;
  const cur = placeById.get(id);
  if (cur && cur.name === activeDestArrivalAirport && cur.lat === activeDestArrivalLat && cur.lng === activeDestArrivalLng) return cur;
  const p = makeAnchorPlace(id, activeDestArrivalAirport, activeDestArrivalLat, activeDestArrivalLng, activeDestArrivalPhoto, activeDestArrivalRating);
  placeById.set(id, p);
  return p;
}

function departureAirportPlace(): Place | null {
  const id = departureAirportId();
  if (!id || !activeDestDepartureAirport || activeDestDepartureLat == null || activeDestDepartureLng == null) return null;
  const cur = placeById.get(id);
  if (cur && cur.name === activeDestDepartureAirport && cur.lat === activeDestDepartureLat && cur.lng === activeDestDepartureLng) return cur;
  const p = makeAnchorPlace(id, activeDestDepartureAirport, activeDestDepartureLat, activeDestDepartureLng, activeDestDeparturePhoto, activeDestDepartureRating);
  placeById.set(id, p);
  return p;
}

/** 이 DAY(dayIndex, 0-based)의 시작/끝 정류지 id — DAY1 시작은 공항(있으면)·아니면 그날 시작
 * 숙소, 마지막 DAY 끝은 출발 공항(있으면)·아니면 그날 묵는 숙소. 숙소를 나눈 여행에서 그날
 * 체크아웃/체크인이 겹치면(예: 26~27 A호텔, 27~29 B호텔일 때 27일) 시작=A, 끝=B로 서로
 * 다르게 나온다 — startHotelForDay/basecampForDay 참고. */
function dayAnchorIds(dayIndex: number): { startId: string | null; endId: string | null } {
  // 도착 공항은 이 여행지에 실제로 도착하는 날(첫 날을 앞 여행지에 넘기지 않은 경우)에만 시작이 된다
  const isFirstDay = dayIndex === 0 && dayShape.base === 0 && !dayShape.sharedPrev;
  const isLastDay = dayIndex === days.length - 1;
  const startHotel = startHotelForDay(dayIndex);
  const endHotel = basecampForDay(dayIndex);
  const startPlace = isFirstDay ? arrivalAirportPlace() ?? startHotel : startHotel;
  // 다음 여행지로 넘어가는 마지막 날은 다음 여행지 숙소에서 끝난다(출발 역은 그 앞 경유지로 ensureDayAnchors가 넣는다)
  const endPlace = isAbsorbingDay(dayIndex) ? endHotel : isLastDay ? departureAirportPlace() ?? endHotel : endHotel;
  return { startId: startPlace?.id ?? null, endId: endPlace?.id ?? null };
}

/**
 * day.stopIds에 그 DAY의 시작/끝 정류지가 없으면 채워 넣는다. 이미 있으면(사용자가 순서를
 * 옮겨놨어도) 손대지 않는다 — "고정은 아니고 자유롭게 재배치 가능"이라는 요구사항 때문에,
 * 매번 강제로 맨 앞/맨 뒤로 되돌리지 않고 "빠져 있을 때만" 채워 넣는 최소 개입만 한다.
 * 순서를 다시 양 끝으로 고정하고 싶을 땐 optimizedOrder()(순서 정리 버튼)를 쓴다.
 */
function ensureDayAnchors(day: RouteDay): void {
  const dayIndex = days.findIndex((d) => d.id === day.id);
  if (dayIndex < 0) return;
  const { startId, endId } = dayAnchorIds(dayIndex);

  if (startId && !day.stopIds.includes(startId)) day.stopIds.unshift(startId);

  // 끝 지점은 시작과 "다른 곳"일 때만 따로 넣는다(DAY1: 공항→숙소, 마지막 DAY: 숙소→공항).
  // 시작=끝이 같은 숙소인 보통의 DAY는 방문지가 몇 곳이든 굳이 두 번 보여줄 필요가 없다
  // — 어차피 "그 숙소에서 하루를 보낸다"는 의미는 한 번만 있어도 충분히 전달된다.
  if (endId && endId !== startId && !day.stopIds.includes(endId)) {
    day.stopIds.push(endId);
  }

  // 앞 여행지에서 넘어오는 날: 이 여행지의 도착 역·공항이 정해져 있으면 숙소(끝) 바로 앞에 한 번 넣는다
  if (isSharedFirstDay(dayIndex)) {
    const arr = arrivalAirportPlace();
    if (arr && !day.stopIds.includes(arr.id)) {
      const endIdx = endId ? day.stopIds.indexOf(endId) : -1;
      day.stopIds.splice(endIdx === -1 ? day.stopIds.length : endIdx, 0, arr.id);
    }
    if (arr && activeDestArrivalTime) {
      const key = timeKey(day.id, arr.id);
      if (!timeOverride.has(key)) timeOverride.set(key, activeDestArrivalTime);
    }
  }

  // 다음 여행지로 넘어가는 날: 이 여행지의 출발 역·공항이 정해져 있으면 다음 여행지 숙소(끝) 바로 앞에 한 번 넣는다
  if (isAbsorbingDay(dayIndex)) {
    const dep = departureAirportPlace();
    if (dep && !day.stopIds.includes(dep.id)) {
      const endIdx = endId ? day.stopIds.indexOf(endId) : -1;
      day.stopIds.splice(endIdx === -1 ? day.stopIds.length : endIdx, 0, dep.id);
    }
    if (dep && activeDestDepartureTime) {
      const key = timeKey(day.id, dep.id);
      if (!timeOverride.has(key)) timeOverride.set(key, activeDestDepartureTime);
    }
  }

  // DAY1 공항의 초기 도착 시각을 한 번 심어둔다(이미 사용자가 손으로 바꿔놨으면 덮어쓰지 않음)
  if (dayIndex === 0 && startId && startId === arrivalAirportId() && activeDestArrivalTime) {
    const key = timeKey(day.id, startId);
    if (!timeOverride.has(key)) timeOverride.set(key, activeDestArrivalTime);
  }
  if (dayIndex === days.length - 1 && endId && endId === departureAirportId() && activeDestDepartureTime) {
    const key = timeKey(day.id, endId);
    if (!timeOverride.has(key)) timeOverride.set(key, activeDestDepartureTime);
  }
}

/** p가 이 dayIndex 기준 "숙소(시작/끝 앵커)"인지 — 위치와 무관하게 정체성으로 판단.
 * 체크아웃/체크인이 겹치는 날은 시작 숙소와 끝 숙소가 서로 다를 수 있어 둘 다 확인한다. */
function isBasecampPlace(p: Place, dayIndex: number): boolean {
  const endBc = basecampForDay(dayIndex);
  if (endBc && p.id === endBc.id) return true;
  const startBc = startHotelForDay(dayIndex);
  return !!startBc && p.id === startBc.id;
}
/** p가 공항 앵커(도착/출발 어느 쪽이든)인지 */
function isAirportAnchorPlace(p: Place): boolean {
  return p.id === arrivalAirportId() || p.id === departureAirportId();
}
/** p가 이 DAY의 시작/끝 앵커(숙소든 공항이든) 중 하나인지 — 삭제 금지 판정에 사용 */
function isAnyAnchor(p: Place, dayIndex: number): boolean {
  return isBasecampPlace(p, dayIndex) || isAirportAnchorPlace(p);
}

/* ══════════════════ 메인 렌더 ══════════════════ */

export async function renderRouteContent(container: HTMLElement, tripId: string): Promise<void> {
  teardownRoute();
  currentTripId = tripId;
  rtContainer = container;

  container.innerHTML = '<div class="rt-loading"><span class="rt-loading-spinner"></span>동선 준비 중...</div>';

  const [trip, places] = await Promise.all([loadTrip(tripId), loadPlaces(tripId)]);
  currentTrip = trip;
  if (!trip) {
    container.innerHTML = '<div class="rt-loading">여행 정보를 찾을 수 없어요.</div>';
    return;
  }

  await buildFromShortlist(trip, places);

  if (!basecamp) {
    container.innerHTML = [
      '<div class="rt-shell">',
      '  <div class="rt-empty" data-tour="route-need-stay">',
      '    <span class="rt-empty-icon">' + IC_BED + '</span>',
      '    <div class="rt-empty-title">아직 숙소를 확정하지 않았어요</div>',
      '    <div class="rt-empty-hint">STAY에서 숙소를 여행의 중심으로 확정하면, 그 숙소를 출발점으로 하루 동선을 만들 수 있어요.</div>',
      '    <button type="button" class="rt-empty-btn" id="rt-go-shortlist">' + IC_ARROW + ' STAY로 이동</button>',
      '  </div>',
      '</div>',
    ].join('\n');
    container.querySelector('#rt-go-shortlist')?.addEventListener('click', () => gotoGate('shortlist'));
    return;
  }

  container.innerHTML = buildPageHtml();
  bindHeaderNav(container);
  bindPage(container);
  await initMap(container);

  // 새로고침/탭 닫기로 화면이 완전히 사라질 땐 teardownRoute가 안 불려서, 대기 중인
  // scheduleSave 디바운스(600ms)가 그대로 날아갈 수 있다 — 이 근처 검색으로 담은 장소가
  // 새로고침하면 사라지던 버그가 이 케이스. 언로드 시점에 디바운스를 건너뛰고 즉시 저장을 건다.
  beforeUnloadHandler = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      void syncPlan();
    }
  };
  window.addEventListener('beforeunload', beforeUnloadHandler);

  // 같은 트립을 보고 있는 다른 멤버의 변경을 실시간으로 반영
  subscribeRoutePlan(tripId, scheduleRemoteSync);
  // 실제 경로(Route Matrix API)는 더 이상 자동으로 부르지 않는다 — API 비용을 줄이려고
  // "실제 경로 보기"를 눌렀을 때만 호출한다(estimateNoteHtml의 버튼 참고).
}

/** 친구가 동선을 바꾸면 DB와 다시 맞춘다. 한 번 저장이 지우기+여러 번 넣기라 이벤트가 연달아 오므로
 *  잠깐 모아서 한 번만 돈다(중간의 반쯤 저장된 상태를 읽어 화면이 깜빡이거나 잘못 반영되지 않게).
 *  내 변경은 버리지 않고 같이 병합된다(syncPlan). */
function scheduleRemoteSync(): void {
  if (remoteReloadTimer) clearTimeout(remoteReloadTimer);
  remoteReloadTimer = setTimeout(() => {
    remoteReloadTimer = null;
    void syncPlan();
  }, 500);
}

function bindHeaderNav(container: HTMLElement): void {
  container.querySelector('#rt-to-timeline-top')?.addEventListener('click', () => gotoGate('timeline'));
}

function gotoGate(gate: string): void {
  window.dispatchEvent(new CustomEvent('mongsil:navigateGate', { detail: { tripId: currentTripId, gate } }));
}

/* ── 페이지 전체 HTML ── */
function buildPageHtml(): string {
  return [
    '<div class="rt-shell">',

    '  <div class="rt-toolbar">',
    '    <div class="rt-daytabs" id="rt-daytabs" data-tour="route-days"></div>',
    '    <div class="rt-toolbar-right">',
    '      <button type="button" class="rt-to-timeline-top" id="rt-to-timeline-top" data-tour="route-to-timeline">' + IC_ARROW + ' 타임라인으로</button>',
    '      <div class="bd-tool-slot rt-area-slot" id="rt-tool-area"></div>',
    '      <div class="rt-searchbox" id="rt-searchbox-top" title="지도에 실제 장소를 검색해서 핀으로 찍어요 · Enter로 검색">' +
      IC_SEARCH +
      '<input type="text" id="rt-search-top" placeholder="지도에서 장소 검색 (Enter)" />' +
      '<button type="button" class="rt-searchbox-clear" id="rt-search-top-clear" title="검색결과 지우기" hidden>✕</button>' +
      '</div>',
    '      <button type="button" class="rt-iconbtn" id="rt-undo" title="실행 취소 · Ctrl+Z" aria-label="실행 취소" disabled>' + IC_UNDO + '</button>',
    '      <button type="button" class="rt-iconbtn" id="rt-redo" title="다시 실행 · Ctrl+Shift+Z" aria-label="다시 실행" disabled>' + IC_REDO + '</button>',
    '      <button type="button" class="rt-optionsbtn" id="rt-options-btn">' + IC_DOTS + '<span>옵션</span>' + IC_CHEVRON + '</button>',
    '    </div>',
    '  </div>',

    // 폰 전용 — 지도와 일정을 좁게 나란히 두지 않고 둘 중 하나를 화면 폭 전체로(PC에선 CSS로 숨김)
    '  <div class="rt-mmode" role="tablist" aria-label="보기 전환">',
    '    <button type="button" class="rt-mmode-btn" role="tab" data-rtmode="plan">' + IC_LIST + '일정 보기</button>',
    '    <button type="button" class="rt-mmode-btn" role="tab" data-rtmode="map">' + IC_MAPFOLD + '지도 보기</button>',
    '  </div>',
    '  <button type="button" class="rt-madd" id="rt-madd" data-tour="route-madd">' + IC_PLUS + ' 장소 추가 · 지도에서 고르기</button>',

    '  <div class="rt-main" id="rt-main">',
    '    <div class="rt-map-col">',
    '      <div class="rt-map-wrap">',
    '        <div id="rt-map" class="rt-map"></div>',
    '        <div class="rt-area-host" id="rt-area-host"></div>',

    '        <div class="rt-float-search" id="rt-float-search" data-tour="route-library">',
    '          <div class="rt-float-search-input">',
    '            <button type="button" class="rt-float-search-icon" id="rt-float-search-icon" title="장소 검색 패널 펼치기" aria-label="장소 검색 패널 펼치기">' + IC_SEARCH + '</button>',
    '            <input type="text" id="rt-float-search-input" placeholder="장소 검색" />',
    '            <button type="button" class="rt-float-search-toggle" id="rt-float-toggle" title="패널 접기/펼치기" aria-label="장소 검색 패널 접기/펼치기">' + IC_CHEVRON_UP + '</button>',
    '          </div>',
    '          <div class="rt-float-filters" id="rt-float-filters"></div>',
    '          <div class="rt-float-list" id="rt-float-list"></div>',
    '          <button type="button" class="rt-float-adhoc" id="rt-float-adhoc" title="지도를 클릭한 위치에 Brainstorm에 없는 장소(예: 특정 출입구, 뷰포인트)를 새로 추가해요">' + IC_PIN_PLUS + ' 지도에 직접 추가</button>',
    '          <div class="rt-float-results" id="rt-float-results"></div>',
    '        </div>',
    '      </div>',
    '    </div>',

    '    <button type="button" class="rt-collapse-toggle" id="rt-collapse-toggle" title="정보 패널 접기/펼치기" aria-label="정보 패널 접기/펼치기">' + IC_CHEVRON + '</button>',
    '    <div class="rt-panel-col" id="rt-panel-col">',
    '      <div class="rt-panel-inner" id="rt-panel-inner"></div>',
    '    </div>',
    '  </div>',

    '</div>',
  ].join('\n');
}

/* ── 폰(≤768px): 일정 보기 ↔ 지도 보기 ──
 * PC는 지도(왼쪽)와 일정 패널(오른쪽)을 나란히 둔다. 폰 폭에선 둘 다 좁아지므로 한 번에 하나만
 * 화면 폭 전체로 보여주고 위의 두 버튼으로 바꾼다. 지도는 그대로 같은 인스턴스라 다시 만들지 않는다
 * (경로 계산·Route Matrix 호출은 그대로 — 전환만으로 API를 부르지 않는다). */
const ROUTE_MOBILE_MQ = '(max-width: 768px)';
let routeMobileMode: 'plan' | 'map' = 'plan';
let routeReorderUnbind: (() => void) | null = null;

function isRouteMobile(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(ROUTE_MOBILE_MQ).matches;
}

function setRouteMobileMode(container: HTMLElement, mode: 'plan' | 'map', opts: { openLibrary?: boolean } = {}): void {
  routeMobileMode = mode;
  const shell = container.querySelector('.rt-shell') as HTMLElement | null;
  if (!shell) return;
  shell.dataset.rtmode = mode;
  shell.querySelectorAll('.rt-mmode-btn').forEach((b) => {
    const on = (b as HTMLElement).dataset.rtmode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  if (mode === 'map' && isRouteMobile()) {
    // 지도를 덮는 장소 목록은 기본 접힘 — "장소 추가"로 왔을 때만 펼친다
    setLeftPanelCollapsed(container, !opts.openLibrary);
    requestAnimationFrame(() => resizeMap());
  }
}

function bindPage(container: HTMLElement): void {
  container.querySelectorAll('.rt-mmode-btn').forEach((b) => {
    b.addEventListener('click', () => setRouteMobileMode(container, (b as HTMLElement).dataset.rtmode === 'map' ? 'map' : 'plan'));
  });
  container.querySelector('#rt-madd')?.addEventListener('click', () => setRouteMobileMode(container, 'map', { openLibrary: true }));
  setRouteMobileMode(container, routeMobileMode);
  renderDayTabs(container);
  renderCatFilters(container);
  renderLeftPanel(container);
  renderRightPanel(container);
  bindSearchInputs(container);
  bindUndoRedoButtons(container);
  bindOptionsMenu(container);
  bindAdhocButton(container);

  const toggle = container.querySelector('#rt-collapse-toggle') as HTMLElement;
  const mainEl = container.querySelector('#rt-main') as HTMLElement;
  const panelCol = container.querySelector('#rt-panel-col') as HTMLElement;
  toggle?.addEventListener('click', () => {
    panelCollapsed = !panelCollapsed;
    mainEl.classList.toggle('rt-panel-collapsed', panelCollapsed);
    toggle.classList.toggle('is-collapsed', panelCollapsed);
  });
  panelCol?.addEventListener('transitionend', (e) => {
    if ((e as TransitionEvent).propertyName !== 'width' && (e as TransitionEvent).propertyName !== 'transform') return;
    resizeMap();
  });

  // 좌측 패널 접기/펼치기 토글은 bindSearchInputs가 함께 바인딩한다(검색창 옆에 붙어 있어서).

  if (escHandler) document.removeEventListener('keydown', escHandler);
  escHandler = (e: KeyboardEvent) => {
    // 입력 중일 땐 단축키를 가로채지 않음 (메모/시간/검색 입력을 방해하지 않도록)
    const t = e.target as HTMLElement | null;
    const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);

    if (e.key === 'Escape') {
      // 명시적 해제 수단 — 열린 카드 → 즉석추가 모드 → 선택 강조 순으로 하나씩 되돌린다
      if (placeCardOverlay) { closePlaceCard(); return; }
      if (adhocMode) { setAdhocMode(container, false); return; }
      if (highlightedPlaceId) {
        highlightedPlaceId = null;
        drawRouteOnMap(false);
        renderRightPanel(container);
      }
      if (typing) (t as HTMLInputElement).blur();
      return;
    }

    if (typing) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) doRedo(container);
      else doUndo(container);
      return;
    }
  };
  document.addEventListener('keydown', escHandler);
}

/* ── DAY 탭 ──
 * 여행 전체의 DAY를 한 줄로 이어 보여준다 — 여행지를 따로 고르지 않아도 프라하 DAY 1~3 다음에 비엔나 DAY 4~가
 * 나온다. 지금 여행지의 DAY는 그대로 열리고, 다른 여행지의 DAY를 누르면 그 여행지로 바꿔 그 DAY를 연다.
 * 여행지가 바뀌는 날(프라하 12/20 → 비엔나)은 한 DAY라서 앞 여행지의 마지막 DAY가 그날을 가져간다. */
function renderDayTabs(container: HTMLElement): void {
  const el = container.querySelector('#rt-daytabs') as HTMLElement;
  if (!el) return;

  const tripDests = allDestinations
    .filter((d) => !isSyntheticDestination(d.id))
    .sort((a, b) => (a.start_date ?? '').localeCompare(b.start_date ?? ''));
  const multi = tripDests.length > 1 && !!currentTrip;

  const activeTabsHtml = (): string =>
    days
      .map((d, i) => {
        const active = d.id === activeDayId;
        // 숙소/공항 앵커는 매일 자동으로 채워지므로 "채워짐" 표시엔 실제로 담은 곳만 센다
        const realCount = d.stopIds.filter((id) => {
          const p = placeById.get(id);
          return p && !isAnyAnchor(p, i);
        }).length;
        const filled = realCount > 0;
        const color = dayColorFor(i);
        const moveNote = isAbsorbingDay(i) && dayShape.absorbedNext
          ? ' · ' + activeDestName + ' → ' + dayShape.absorbedNext.name
          : isSharedFirstDay(i) && dayShape.sharedPrev
            ? ' · ' + dayShape.sharedPrev.dest.name + ' → ' + activeDestName
            : '';
        return [
          i > 0 ? '<span class="rt-daytab-line" aria-hidden="true"></span>' : '',
          '<button type="button" class="rt-daytab' + (active ? ' active' : '') + '" data-day="' + d.id + '"' +
            ' aria-current="' + (active ? 'true' : 'false') + '"' +
            (active ? ' style="border-color:' + color + '"' : '') +
            ' title="' + escapeHtml(d.label) + moveNote + (filled ? ' · 장소 ' + realCount + '곳' : ' · 비어 있음') + '">',
          filled ? '  <span class="rt-daytab-filled" style="background:' + color + '" aria-hidden="true"></span>' : '',
          '  <span class="rt-daytab-label">' + escapeHtml(d.label) + '</span>',
          '  <span class="rt-daytab-date"' + (active ? ' style="color:' + color + '"' : '') + '>' + dayDateLabel(i) + '</span>',
          '</button>',
        ].join('');
      })
      .join('');
  // DAY 추가는 항상 맨 끝 — 여행의 마지막 날 뒤에 하루를 붙인다
  const addHtml = '<button type="button" class="rt-daytab-add" id="rt-day-add">' + IC_PLUS + ' DAY 추가</button>';

  if (!multi) {
    el.innerHTML = activeTabsHtml() + addHtml;
  } else {
    // 지금 여행지의 DAY만 보여준다. 앞·뒤 여행지는 양 끝의 작은 버튼으로 넘어간다(DAY 번호는 여행 전체 기준으로 이어짐)
    const at = tripDests.findIndex((d) => d.id === activeDestId);
    const prev = at > 0 ? tripDests[at - 1] : null;
    const next = at >= 0 && at < tripDests.length - 1 ? tripDests[at + 1] : null;
    const cur = at >= 0 ? tripDests[at] : null;
    el.innerHTML =
      (prev ? '<button type="button" class="rt-daytab-destnav" data-dest-id="' + prev.id + '" data-to="last" title="' + escapeHtml(prev.name) + ' 일정으로">‹ ' + escapeHtml(prev.name) + '</button>' : '') +
      (cur ? '<span class="rt-daytab-dest is-active">' + escapeHtml(cur.name) + '</span>' : '') +
      activeTabsHtml() +
      (next
        ? '<button type="button" class="rt-daytab-destnav" data-dest-id="' + next.id + '" data-to="first" title="' + escapeHtml(next.name) + ' 일정으로">' + escapeHtml(next.name) + ' ›</button>'
        : addHtml); // DAY 추가는 여행의 맨 끝(마지막 여행지)에서만
  }
  bindDayTabsDrag(el);
  // 보는 DAY가 바뀌었을 때만 그 탭이 보이도록 가운데로 옮긴다(장소를 담을 때마다 줄이 움직이지 않게)
  const centerKey = (activeDestId ?? '') + ':' + activeDayId;
  if (centerKey !== dayTabsCenteredKey) {
    dayTabsCenteredKey = centerKey;
    const act = el.querySelector('.rt-daytab.active') as HTMLElement | null;
    if (act) el.scrollLeft = Math.max(0, act.offsetLeft - (el.clientWidth - act.offsetWidth) / 2);
  }

  el.querySelectorAll('.rt-daytab[data-day]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeDayId = (btn as HTMLElement).dataset.day!;
      highlightedPlaceId = null;
      searchResultPlaces = []; // 검색 결과는 보던 DAY 맥락에 딸린 임시 상태라 전환 시 비움
      refreshAll(container, { refit: true });
    });
  });
  // 앞·뒤 여행지로 — 앞 여행지는 마지막 DAY, 뒤 여행지는 첫 DAY를 연다(저장 대기 중인 변경은 먼저 저장)
  el.querySelectorAll('.rt-daytab-destnav').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = (btn as HTMLElement).dataset.destId;
      if (!id) return;
      void switchDestinationInPlace(container, id, (btn as HTMLElement).dataset.to === 'last' ? Number.MAX_SAFE_INTEGER : 0);
    });
  });
  el.querySelector('#rt-day-add')?.addEventListener('click', () => {
    addDayAtEnd();
    refreshAll(container, { refit: true });
  });
}

/**
 * 여행지 바꾸기 — 페이지를 새로 그리지 않고(지도·툴바·패널 그대로) 그 여행지의 데이터만 다시 불러와
 * DAY 탭·좌우 패널·지도 표시만 바꾼다. 보던 여행지의 저장 대기 변경은 먼저 저장한다.
 */
let destSwitching = false;
async function switchDestinationInPlace(container: HTMLElement, destId: string, dayIndex: number): Promise<void> {
  if (destSwitching || !currentTripId || !currentTrip || destId === activeDestId) return;
  destSwitching = true;
  const tabs = container.querySelector('#rt-daytabs') as HTMLElement | null;
  tabs?.classList.add('is-switching');
  try {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (syncPromise || isPlanDirty()) await syncPlan();

    resetDestinationState();
    setActiveDestinationId(currentTripId, destId);
    pendingDayIndex = dayIndex;
    const places = await loadPlaces(currentTripId);
    await buildFromShortlist(currentTrip, places);
    if (!basecamp) {
      // 숙소를 아직 안 정한 여행지는 안내 화면이 필요하다 — 그때만 전체를 다시 그린다
      void renderRouteContent(container, currentTripId);
      return;
    }
    closePlaceCard();
    refreshAll(container, { refit: true });
    updateUndoRedoState(container);
  } finally {
    destSwitching = false;
    tabs?.classList.remove('is-switching');
  }
}

/** 여행지에 딸린 화면 상태만 비운다(지도·DOM·이벤트·실시간 구독은 그대로) — buildFromShortlist가 다시 채운다 */
function resetDestinationState(): void {
  if (remoteReloadTimer) { clearTimeout(remoteReloadTimer); remoteReloadTimer = null; }
  if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
  document.querySelector('.rt-ai-modal-backdrop')?.remove();
  aiPlanNotice = null;
  aiPlanUndo = null;
  syncedByDay = new Map();
  baseUnknownDays = new Set();
  basecamp = null;
  staySegments = [];
  candidatePlaces = [];
  days = [];
  activeDayId = '';
  highlightedPlaceId = null;
  hoveredPlaceId = null;
  adhocMode = false;
  searchResultPlaces = [];
  searchContext = null;
  renderedResultsSig = '';
  historyByDay = new Map();
  memoStore.clear();
  customDwellStore.clear();
  timeOverride.clear();
  legModeOverride.clear();
  lodgingRevisitPurpose.clear();
}

function addDayAtEnd(): void {
  const n = days.length + 1;
  days.push({ id: 'day-' + n, label: 'DAY ' + (dayNumberOffset + n), stopIds: [] });
  activeDayId = 'day-' + n;
  searchResultPlaces = [];
}

/** 날짜 탭 줄 — 넘치면 한 줄 그대로 두고 마우스로 끌거나(드래그) 휠로 옆으로 민다. 끈 직후의 클릭은 무시한다 */
function bindDayTabsDrag(el: HTMLElement): void {
  if (el.dataset.dragBound) return;
  el.dataset.dragBound = '1';
  let startX = 0;
  let startLeft = 0;
  let down = false;
  let moved = false;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    down = true;
    moved = false;
    startX = e.clientX;
    startLeft = el.scrollLeft;
  });
  el.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dx = e.clientX - startX;
    if (!moved && Math.abs(dx) < 5) return;
    if (!moved) { moved = true; el.classList.add('is-dragging'); el.setPointerCapture(e.pointerId); }
    el.scrollLeft = startLeft - dx;
  });
  const end = () => {
    down = false;
    el.classList.remove('is-dragging');
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('click', (e) => {
    if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; }
  }, true);
  // 세로 휠도 옆으로 — 줄이 넘칠 때만
  el.addEventListener('wheel', (e) => {
    if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    el.scrollLeft += e.deltaY;
  }, { passive: false });
}

/* ── 좌측 플로팅 검색 패널(내 Brainstorm 목록 필터 — 그대로 유지) ── */
function setLeftPanelCollapsed(container: HTMLElement, collapsed: boolean): void {
  leftPanelCollapsed = collapsed;
  container.querySelector('#rt-float-search')?.classList.toggle('collapsed', collapsed);
  container.querySelector('#rt-float-toggle')?.classList.toggle('is-collapsed', collapsed);
}

function bindSearchInputs(container: HTMLElement): void {
  const floatInput = container.querySelector('#rt-float-search-input') as HTMLInputElement | null;
  floatInput?.addEventListener('input', () => {
    placeSearchQuery = floatInput.value;
    renderLeftPanel(container);
  });
  bindTopSearch(container);

  const toggle = container.querySelector('#rt-float-toggle') as HTMLElement;
  const setCollapsed = (collapsed: boolean) => setLeftPanelCollapsed(container, collapsed);
  toggle?.addEventListener('click', () => setCollapsed(!leftPanelCollapsed));

  // 접힌 상태에선 돋보기 아이콘만 남기고(펼치기 버튼은 숨김) — 그 아이콘을 눌러서 펼침
  const searchIcon = container.querySelector('#rt-float-search-icon') as HTMLElement | null;
  searchIcon?.addEventListener('click', () => {
    if (!leftPanelCollapsed) return; // 펼쳐진 상태에서는 장식용 아이콘일 뿐
    setCollapsed(false);
    requestAnimationFrame(() => floatInput?.focus());
  });
}

/* ── 우상단 지도 장소 검색 — Brainstorm 목록 필터가 아니라 실제 구글 장소를 지도에 찍는다.
 * 타이핑마다가 아니라 Enter로 제출했을 때만 호출한다(Text Search는 Autocomplete보다
 * 건당 요금이 높다). ── */
function bindTopSearch(container: HTMLElement): void {
  const input = container.querySelector('#rt-search-top') as HTMLInputElement | null;
  const clearBtn = container.querySelector('#rt-search-top-clear') as HTMLElement | null;
  if (!input) return;
  input.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') {
      e.preventDefault();
      void runMapPlaceSearch(input.value, container);
    }
  });
  clearBtn?.addEventListener('click', () => clearSearchResults(container));
}

function updateSearchClearButton(container: HTMLElement): void {
  const clearBtn = container.querySelector('#rt-search-top-clear') as HTMLElement | null;
  if (clearBtn) clearBtn.hidden = searchResultPlaces.length === 0;
}

function clearSearchResults(container: HTMLElement): void {
  if (searchResultPlaces.length === 0) return;
  searchResultPlaces = [];
  searchContext = null;
  closePlaceCard();
  updateSearchClearButton(container);
  drawRouteOnMap(false);
}

/** 지도 화면 기준으로 실제 장소를 검색해 결과를 지도 위에 임시 핀으로 찍는다(공용 검색
 * 파이프라인 — "이 근처 검색"도 이 함수가 반환하는 결과를 그대로 재사용한다). */
async function runMapPlaceSearch(query: string, container: HTMLElement): Promise<void> {
  const q = query.trim();
  if (!q || searchBusy || !mapInstance) return;
  searchBusy = true;
  const box = container.querySelector('#rt-searchbox-top');
  box?.classList.add('is-busy');
  try {
    const bounds = typeof mapInstance.getBounds === 'function' ? mapInstance.getBounds() : undefined;
    const results = await searchPlacesByText(q, bounds);
    searchResultPlaces = toSearchPlaces(results);
    const c = typeof mapInstance.getCenter === 'function' ? mapInstance.getCenter() : null;
    searchContext = { title: "'" + q + "' 검색 결과", center: c ? { lat: c.lat(), lng: c.lng() } : null };
    if (searchResultPlaces.length === 0) window.alert('검색 결과가 없어요. 다른 검색어로 시도해보세요.');
  } finally {
    searchBusy = false;
    box?.classList.remove('is-busy');
    updateSearchClearButton(container);
    drawRouteOnMap(false);
  }
}

/** 검색 결과(또는 근처검색 결과) 핀의 "일정에 추가" — 실제 places 행으로 저장해서
 * Brainstorm에도 자동 반영되고, 동시에 지금 보고 있는 DAY의 동선(끝 앵커 바로 앞)에도
 * 바로 들어간다. 새로고침 없이 그 자리에서 일반 정류지 핀으로 전환된다. */
async function addSearchResultToDay(p: Place, container: HTMLElement, cacheSource: string): Promise<void> {
  if (!currentTripId) return;
  const g: GooglePlaceResult = {
    place_id: p.google_place_id ?? '',
    name: p.name,
    address: p.address,
    lat: p.lat,
    lng: p.lng,
    rating: p.google_rating,
    category: p.category,
    photoUrl: p.photo_url,
    openingHours: p.opening_hours as string[] | null,
  };
  // 검색 결과 핀은 임시로 Google 원본 사진 URL을 그대로 보여주지만(재호스팅은 비용이 드니
  // 실제로 담을 때만), 여기서 실제 저장하기 전에는 반드시 우리 Storage로 재호스팅해야
  // photo_url이 API 키가 박힌 원본 URL로 영구 저장돼 이미지를 볼 때마다 Google에 요청이
  // 나가는(그리고 언젠가 만료되는) 문제를 피할 수 있다.
  if (g.photoUrl) g.photoUrl = await rehostPhoto(g.photoUrl, g.place_id);
  const mood = suggestGateFromCategory(p.category);
  const result = await insertGooglePlace(currentTripId, destinationForNewPlace(g.lat, g.lng) ?? undefined, mood, g, cacheSource);
  if (!result) {
    window.alert('장소를 담는 데 실패했어요. 잠시 후 다시 시도해주세요.');
    return;
  }
  searchResultPlaces = searchResultPlaces.filter((sp) => sp.id !== p.id);
  // 방금 담은 곳이 세션 캐시엔 여전히 "검색 결과"로 남아있어 같은 검색을 다시 하면 이미
  // 동선에 있는 곳이 또 뜰 수 있다 — 캐시된 모든 결과 목록에서도 함께 제거.
  nearbySearchCache.forEach((list, key) => {
    const next = list.filter((sp) => sp.id !== p.id);
    if (next.length !== list.length) nearbySearchCache.set(key, next);
  });
  placeById.set(result.place.id, result.place);
  if (!candidatePlaces.some((cp) => cp.id === result.place.id)) candidatePlaces.push(result.place);
  if (result.place.destination_id && result.place.destination_id !== activeDestId) otherDestPlaceIds.add(result.place.id);
  pushHistory();
  appendStopBeforeEndAnchor(activeDay(), result.place.id);
  closePlaceCard();
  refreshAll(container, { refit: false });
  // refreshAll이 내부에서 scheduleSave()를 걸지만, 그건 600ms 디바운스라 저장이 끝나기 전에
  // 새로고침하면 유실될 수 있다(beforeunload로 디바운스를 건너뛰어도, 브라우저가 진짜로
  // 페이지를 새로고침하는 순간 진행 중이던 네트워크 요청 자체가 취소돼 소용없었다 — 이 함수는
  // "검색해서 찾은 곳을 담는다"는 명확한 단발성 액션이라, 여기서만큼은 디바운스를 건너뛰고
  // 바로 기다려서 반환 전에 DB 반영을 확정한다.
  await syncPlan();
}

/** 영역 검색 결과의 [+] — 이미 지금 DAY에 있으면 dup, 아니면 장소로 저장하고 지금 DAY에 담는다 */
async function addExploreToDay(p: ExplorePlace, container: HTMLElement): Promise<'added' | 'dup' | 'fail'> {
  const gr = toGooglePlaceResult(p);
  const day = activeDay();
  const existing = candidatePlaces.find((cp) => gr.place_id && cp.google_place_id === gr.place_id);
  if (existing && day?.stopIds.includes(existing.id)) return 'dup';
  if (existing) {
    pushHistory();
    appendStopBeforeEndAnchor(day, existing.id);
    refreshAll(container, { refit: false });
    await syncPlan();
    return 'added';
  }
  await addSearchResultToDay(googleResultToPlace(gr), container, 'area_search');
  return candidatePlaces.some((cp) => cp.google_place_id === gr.place_id) ? 'added' : 'fail';
}

/**
 * 새로 담는 장소가 속할 여행지. 다음 여행지로 넘어가는 마지막 날에는 두 여행지 중 숙소가 더 가까운 쪽
 * (프라하 성은 프라하, 비엔나 오페라하우스는 비엔나)이고, 그 외엔 지금 여행지다.
 */
function destinationForNewPlace(lat: number | null | undefined, lng: number | null | undefined): string | null {
  const idx = days.findIndex((d) => d.id === activeDayId);
  // 겹치는 날의 상대 여행지와 그 숙소 — 프라하에서 보면 빈, 빈에서 보면 프라하
  const other = isAbsorbingDay(idx)
    ? { dest: dayShape.absorbedNext, hotel: absorbedNextBasecamp }
    : isSharedFirstDay(idx)
      ? { dest: dayShape.sharedPrev?.dest ?? null, hotel: sharedPrevBasecamp }
      : null;
  const ownHotel = basecamp;
  if (
    other?.dest && other.hotel && ownHotel && lat != null && lng != null &&
    ownHotel.lat != null && ownHotel.lng != null && other.hotel.lat != null && other.hotel.lng != null
  ) {
    const dOwn = haversineKm(lat, lng, ownHotel.lat, ownHotel.lng);
    const dOther = haversineKm(lat, lng, other.hotel.lat, other.hotel.lng);
    return dOther < dOwn ? other.dest.id : activeDestId;
  }
  return activeDestId;
}

/** 상대 여행지 장소는 두 여행지가 겹치는 날에만 후보로 보인다 */
function candidateVisible(p: Place): boolean {
  return !otherDestPlaceIds.has(p.id) || isSharedDay(days.findIndex((d) => d.id === activeDayId));
}

function filteredCandidates(): Place[] {
  const q = placeSearchQuery.trim().toLowerCase();
  return candidatePlaces.filter((p) => {
    if (!candidateVisible(p)) return false;
    if (q && !p.name.toLowerCase().includes(q)) return false;
    if (activeCatFilters.size > 0 && !activeCatFilters.has(categoryMeta(p, false).key)) return false;
    return true;
  });
}

function renderCatFilters(container: HTMLElement): void {
  const el = container.querySelector('#rt-float-filters') as HTMLElement;
  if (!el) return;
  el.innerHTML = CAT_FILTERS.map((f) => {
    const on = activeCatFilters.has(f.key);
    const color = CAT_COLOR[f.key];
    return (
      '<button type="button" class="rt-float-filter-chip' + (on ? ' active' : '') + '" data-cat="' + f.key + '"' +
      (on ? ' style="--chip-color:' + color + '"' : '') + '>' +
      '<span class="rt-float-filter-dot" style="background:' + color + '"></span>' + f.label +
      '</button>'
    );
  }).join('');

  el.querySelectorAll('.rt-float-filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = (btn as HTMLElement).dataset.cat as CatKey;
      if (activeCatFilters.has(cat)) activeCatFilters.delete(cat);
      else activeCatFilters.add(cat);
      renderCatFilters(container);
      renderLeftPanel(container);
    });
  });
}

function renderLeftPanel(container: HTMLElement): void {
  const listEl = container.querySelector('#rt-float-list') as HTMLElement;
  if (!listEl) return;
  const day = activeDay();
  const items = filteredCandidates();

  if (!items.length) {
    // 검색/필터 결과 없음 vs 애초에 분류된 장소가 없음을 구분해서 안내
    const filtering = !!placeSearchQuery.trim() || activeCatFilters.size > 0;
    listEl.innerHTML = filtering
      ? '<div class="rt-float-empty">' + IC_SEARCH + '<div>조건에 맞는 장소가 없어요<br>검색어나 필터를 확인해보세요</div></div>'
      : '<div class="rt-float-empty">' + IC_PIN_PLUS + '<div>Brainstorm에 분류된 장소가 없어요<br>아래에서 직접 추가해보세요</div></div>';
    return;
  }

  listEl.innerHTML = items
    .map((p) => {
      const meta = categoryMeta(p, false);
      const added = day.stopIds.includes(p.id);
      return [
        '<div class="rt-float-item">',
        '  <div class="rt-float-thumb"' + (p.photo_url ? ' style="background-image:url(\'' + p.photo_url + '\')"' : '') + '>' +
          (p.photo_url ? '' : '<span style="color:' + meta.color + '">' + meta.icon + '</span>') + '</div>',
        '  <div class="rt-float-text"><div class="rt-float-name">' + escapeHtml(p.name) + '</div><div class="rt-float-cat">' + escapeHtml(p.category || '') + '</div></div>',
        '  <button type="button" class="rt-float-add' + (added ? ' added' : '') + '" data-place-id="' + p.id + '"' +
          ' title="' + (added ? '동선에서 빼기' : '동선에 담기') + '" aria-label="' + escapeHtml(p.name) + (added ? ' 동선에서 빼기' : ' 동선에 담기') + '">' +
          (added ? '<span class="rt-add-on">' + IC_CHECK + '</span><span class="rt-add-off">' + IC_MINUS + '</span>' : IC_PLUS) + '</button>',
        '</div>',
      ].join('');
    })
    .join('');

  // 담기/빼기 토글 — 이미 담은 장소를 한 번 더 누르면 동선에서 뺀다(우측 패널의 ✕와 같은 동작)
  listEl.querySelectorAll('.rt-float-add').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = (btn as HTMLElement).dataset.placeId!;
      const d = activeDay();
      pushHistory();
      if (d.stopIds.includes(id)) {
        removeStop(id);
        if (highlightedPlaceId === id) highlightedPlaceId = null;
        refreshAll(container, { refit: false });
      } else {
        appendStopBeforeEndAnchor(d, id);
        refreshAll(container, { refit: true });
      }
    });
  });
}

function setAdhocMode(container: HTMLElement, on: boolean): void {
  adhocMode = on;
  container.querySelector('#rt-float-adhoc')?.classList.toggle('active', on);
}

function bindAdhocButton(container: HTMLElement): void {
  container.querySelector('#rt-float-adhoc')?.addEventListener('click', () => setAdhocMode(container, !adhocMode));
}

function bindUndoRedoButtons(container: HTMLElement): void {
  container.querySelector('#rt-undo')?.addEventListener('click', () => doUndo(container));
  container.querySelector('#rt-redo')?.addEventListener('click', () => doRedo(container));
}

/* ── 옵션 드롭다운 ── */
function bindOptionsMenu(container: HTMLElement): void {
  const btn = container.querySelector('#rt-options-btn') as HTMLElement | null;
  btn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const existing = document.querySelector('.rt-options-menu');
    if (existing) { existing.remove(); return; }
    const menu = document.createElement('div');
    menu.className = 'rt-options-menu';
    menu.innerHTML = [
      '<button type="button" id="rt-opt-fit">' + IC_TARGET + ' 전체 동선 화면에 맞추기</button>',
      '<button type="button" id="rt-opt-satellite">' + IC_SPARK + ' 위성 지도 전환</button>',
      activeDestId
        ? '<div class="rt-options-divider"></div><button type="button" id="rt-opt-switch-dest">' + IC_SWAP + ' 여행지 변경</button>'
        : '',
      '<div class="rt-options-divider"></div>',
      '<button type="button" class="danger" id="rt-opt-reset">' + IC_TRASH + ' 모든 DAY 동선 초기화</button>',
    ].join('');
    menu.dataset.transient = ''; // 화면이 바뀌면 닫는다(main.ts)
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    menu.style.top = r.bottom + 8 + 'px';
    menu.style.left = Math.max(12, r.right - 210) + 'px';

    menu.querySelector('#rt-opt-fit')?.addEventListener('click', () => {
      fitRouteBounds();
      menu.remove();
    });
    menu.querySelector('#rt-opt-satellite')?.addEventListener('click', () => {
      toggleSatellite();
      menu.remove();
    });
    menu.querySelector('#rt-opt-switch-dest')?.addEventListener('click', () => {
      menu.remove();
      openRouteDestSwitcher(container, btn);
    });
    menu.querySelector('#rt-opt-reset')?.addEventListener('click', async () => {
      if (!confirm('이 여행지의 모든 DAY 동선을 초기화할까요?')) { menu.remove(); return; }
      days.forEach((d) => pushHistory(d.id));
      days.forEach((d) => { d.stopIds = []; });
      memoStore.clear();
      customDwellStore.clear();
      timeOverride.clear();
      legModeOverride.clear();
      menu.remove();
      // DB를 먼저 비우고 "맞춘 상태"도 빈 걸로 맞춘 뒤에 다시 그린다 — 안 그러면 비우기와 저장이 엇갈려
      // 방금 지운 동선이 되살아나거나 저장이 실패한다.
      if (activeDestId) await clearRoutePlan(activeDestId, currentTripId ?? undefined, dayShape);
      syncedByDay = new Map();
      baseUnknownDays = new Set();
      refreshAll(container, { refit: true });
    });
    const dismiss = (ev: MouseEvent) => {
      if (!menu.contains(ev.target as Node) && ev.target !== btn) {
        menu.remove();
        document.removeEventListener('mousedown', dismiss);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
  });
}

/** "N박 · 10.26–11.01" — Board/Shortlist의 여행지 변경 목록과 같은 형식 */
function destMetaLabel(d: TripDestination): string {
  if (!d.start_date || !d.end_date) return '';
  const s = parseISODate(d.start_date);
  const e = parseISODate(d.end_date);
  const nights = Math.max(0, Math.round((e.getTime() - s.getTime()) / 86400000));
  const fmt = (dt: Date) => dt.getMonth() + 1 + '.' + dt.getDate();
  return (nights > 0 ? nights + '박 · ' : '') + fmt(s) + '–' + fmt(e);
}

/** "여행지 변경" 드롭다운 — Board/Shortlist와 같은 목적(전환만, 추가/편집/삭제는 없음).
 *  고르면 이 여행지의 candidatePlaces/basecamp/DAY가 전부 새로 바뀌므로, 부분 갱신 대신
 *  renderRouteContent를 처음부터 다시 돌려 안전하게 새로 그린다. */
function openRouteDestSwitcher(container: HTMLElement, anchor: HTMLElement): void {
  document.querySelectorAll('.rt-dest-switcher').forEach((el) => el.remove());

  const items = allDestinations
    .filter((d) => !isSyntheticDestination(d.id))
    .map((d) => {
      const active = d.id === activeDestId;
      const meta = destMetaLabel(d);
      return [
        '<button type="button" class="rt-dest-switch-item' + (active ? ' active' : '') + '" data-dest-id="' + d.id + '">',
        '  <span class="rt-dest-switch-plane">' + IC_PLANE + '</span>',
        '  <span class="rt-dest-switch-text">',
        '    <span class="rt-dest-switch-name">' + escapeHtml(d.name) + '</span>',
        meta ? '    <span class="rt-dest-switch-meta">' + escapeHtml(meta) + '</span>' : '',
        '  </span>',
        active ? '  <span class="rt-dest-switch-check">' + IC_CHECK + '</span>' : '',
        '</button>',
      ].join('');
    })
    .join('');

  const pop = document.createElement('div');
  pop.className = 'rt-dest-switcher';
  pop.innerHTML = '<div class="rt-dest-switch-title">여행지 변경</div><div class="rt-dest-switch-list">' + items + '</div>';
  pop.dataset.transient = ''; // 화면이 바뀌면 닫는다(main.ts)
  document.body.appendChild(pop);

  const r = anchor.getBoundingClientRect();
  const popW = 220;
  pop.style.top = r.bottom + 8 + 'px';
  pop.style.left = Math.max(12, r.right - popW) + 'px';

  pop.querySelectorAll('.rt-dest-switch-item').forEach((b) => {
    b.addEventListener('click', () => {
      const id = (b as HTMLElement).dataset.destId;
      pop.remove();
      if (!id || id === activeDestId || !currentTripId) return;
      void switchDestinationInPlace(container, id, 0);
    });
  });

  const dismiss = (ev: MouseEvent) => {
    if (!pop.contains(ev.target as Node) && ev.target !== anchor) {
      pop.remove();
      document.removeEventListener('mousedown', dismiss);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
}

function toggleSatellite(): void {
  if (!mapInstance) return;
  const g = (window as any).google;
  const current = mapInstance.getMapTypeId();
  mapInstance.setMapTypeId(current === g.maps.MapTypeId.HYBRID ? g.maps.MapTypeId.ROADMAP : g.maps.MapTypeId.HYBRID);
}

/* ── 지도 위 핀 클릭 — 활성 툴에 따라 다르게 동작 ── */
function handlePinClick(g: any, p: Place): void {
  const activeDayIndex = days.findIndex((d) => d.id === activeDayId);
  const isAnchor = isAnyAnchor(p, activeDayIndex); // 숙소 또는 공항(도착/출발) — 삭제 금지 대상
  closePlaceCard();
  // "이 근처 검색" 결과 핀은 그 검색을 실행한 장소의 정보 패널에 딸린 임시 상태라,
  // 다른 장소를 클릭해 컨텍스트가 바뀌면 함께 지운다(계속 남아있으면 어디서 검색한 건지 헷갈림).
  if (p.id !== highlightedPlaceId) searchResultPlaces = [];

  // 아직 담지 않은 후보는 핀 옆 정보 카드(사진/평점/담기 버튼)를 보여줘 담을지 결정하게 하고,
  // 이미 오늘 동선에 들어간(확정된) 정류지는 핀 옆 카드 대신 우상단 고정 패널에 같은 정보 +
  // 앞뒤로 이어지는 두 구간의 이동시간/비용을 함께 보여준다
  // (drawRouteOnMap이 highlightedPlaceId를 보고 채워 넣음 — updateStopInfoPanel 참고).
  const alreadyIncluded = isAnchor || activeDay().stopIds.includes(p.id);
  highlightedPlaceId = p.id;
  hoveredPlaceId = null;
  if (g?.maps) {
    showRipple(g, p, AERO_BLUE);
    if (!alreadyIncluded) openPlaceCard(g, p);
  }
  drawRouteOnMap(false);
  renderRightPanel(rtContainer!);
  scrollTimelineTo(p.id);
}

/** 우측 패널에서 장소를 고르면 지도가 그 핀으로 이동·확대된다. 이미 이 정도 이상 확대돼 있으면
 *  줌은 그대로 두고 위치만 옮긴다(보던 확대 수준을 일부러 되돌리지 않는다). */
const PANEL_FOCUS_ZOOM = 16;
function focusPlaceOnMap(placeId: string): void {
  const p = placeById.get(placeId);
  if (!mapInstance || !p || p.lat == null || p.lng == null) return;
  const zoom = mapInstance.getZoom();
  if (typeof zoom !== 'number' || zoom < PANEL_FOCUS_ZOOM) mapInstance.setZoom(PANEL_FOCUS_ZOOM);
  mapInstance.panTo({ lat: p.lat, lng: p.lng });
}

/** 지도에서 핀을 클릭하면 우측 타임라인도 그 장소가 보이도록 스크롤 */
function scrollTimelineTo(placeId: string): void {
  const row = rtContainer?.querySelector('.rt-panel-stop[data-place-id="' + placeId + '"]') as HTMLElement | null;
  if (!row) return;
  row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// 구간(화살표/커넥터) 클릭은 이제 정보 패널을 띄우지 않는다 — 이동시간/비용 확인은 장소를
// 클릭하는 쪽으로 옮겨갔다(장소를 누르면 그 장소와 이어지는 두 구간이 함께 뜬다). 구간을
// 직접 누르면 언제나 이동수단을 바로 바꿀 수 있다.
function handleLegClick(fromId: string, toId: string, anchor?: HTMLElement): void {
  openModeOverridePopover(legKey(fromId, toId), anchor);
}

/** ROUTE의 이동수단 ↔ 구글맵 travelmode 파라미터 매핑 */
function gmTravelMode(mode: Leg['mode']): string {
  return mode === 'WALK' ? 'walking' : mode === 'TRANSIT' ? 'transit' : 'driving';
}

/** 두 지점 사이를 구글맵 경로 화면으로 여는 링크 — 출발/도착이 자동으로 채워진 채 열린다.
 *  좌표만 있으면 되므로(장소 자체를 조회하지 않음) 추가 API 호출이 들지 않는다. */
function googleMapsDirUrl(from: { lat: number; lng: number }, to: { lat: number; lng: number }, mode: Leg['mode']): string {
  return (
    'https://www.google.com/maps/dir/?api=1&origin=' + from.lat + ',' + from.lng +
    '&destination=' + to.lat + ',' + to.lng + '&travelmode=' + gmTravelMode(mode)
  );
}

function openModeOverridePopover(key: string, anchor?: HTMLElement): void {
  document.querySelectorAll('.rt-mode-popover').forEach((el) => el.remove());
  const cur = legModeOverride.get(key);
  const measured = realLegs.get(key);

  // "구글맵에서 경로 보기" — 지금 화면에 쓰는(override가 있으면 그것, 없으면 자동 선택된)
  // 이동수단 그대로 구글맵 경로 화면을 연다. 좌표만 있으면 되니 API 호출은 추가로 들지 않는다.
  const [fromId, toId] = key.split('>');
  const fromPlace = placeById.get(fromId);
  const toPlace = placeById.get(toId);
  const gmUrl =
    fromPlace?.lat != null && fromPlace?.lng != null && toPlace?.lat != null && toPlace?.lng != null
      ? googleMapsDirUrl(
          { lat: fromPlace.lat, lng: fromPlace.lng },
          { lat: toPlace.lat, lng: toPlace.lng },
          estimateLegWithOverride(fromPlace, toPlace, cur).mode
        )
      : null;

  /** 모드별 실제 소요시간·요금을 나란히 보여줘 사용자가 직접 비교해 고르게 한다 */
  const row = (mode: string, icon: string, label: string) => {
    const on = mode === 'AUTO' ? !cur : cur === mode;
    let meta = '';
    if (mode !== 'AUTO') {
      const r = measured?.[toApiMode(mode as Leg['mode'])];
      if (r) {
        const min = Math.max(1, Math.round(r.seconds / 60));
        const fare = r.fare ? ' · ' + fmtAmountWithCode(r.fare.units, r.fare.currency) : '';
        meta = '<span class="rt-mode-meta">' + fmtMin(min) + fare + '</span>';
      } else if (measured) {
        meta = '<span class="rt-mode-meta rt-mode-na">경로 없음</span>';
      }
    }
    return '<button type="button" data-mode="' + mode + '" class="' + (on ? 'selected' : '') + '">' +
      icon + '<span class="rt-mode-name">' + label + '</span>' + meta +
      (on ? '<span class="rt-mode-check">' + IC_CHECK + '</span>' : '') + '</button>';
  };

  const pop = document.createElement('div');
  pop.className = 'rt-mode-popover';
  pop.innerHTML = [
    '<div class="rt-mode-popover-title">이동수단' + (measured ? ' · 실제 경로 기준' : '') + '</div>',
    row('WALK', IC_WALK, '도보'),
    row('TRANSIT', IC_TRANSIT, '대중교통'),
    row('TAXI', IC_TAXI, '자동차'),
    row('AUTO', IC_SPARK, '자동 선택'),
    measured ? '' : '<div class="rt-mode-popover-note">실제 경로를 불러오는 중이거나<br>불러오지 못해 추정치를 쓰고 있어요</div>',
    gmUrl
      ? '<div class="rt-mode-popover-divider"></div><a class="rt-mode-popover-gmaps" href="' + gmUrl +
        '" target="_blank" rel="noopener noreferrer">' + IC_EXTLINK + ' 구글맵에서 경로 보기</a>'
      : '',
  ].join('');
  pop.dataset.transient = ''; // 화면이 바뀌면 닫는다(main.ts)
  document.body.appendChild(pop);
  const r = anchor?.getBoundingClientRect();
  if (r) {
    pop.style.top = Math.max(8, r.top - 8) + 'px';
    pop.style.left = Math.max(8, r.left) + 'px';
  } else {
    pop.style.top = '50%';
    pop.style.left = '50%';
  }
  pop.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = (btn as HTMLElement).dataset.mode!;
      if (mode === 'AUTO') legModeOverride.delete(key);
      else legModeOverride.set(key, mode as Leg['mode']);
      pop.remove();
      refreshAll(rtContainer!, { refit: false });
    });
  });
  const dismiss = (e: MouseEvent) => {
    if (!pop.contains(e.target as Node)) {
      pop.remove();
      document.removeEventListener('mousedown', dismiss);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
}

/**
 * 이 화면에서 쓰는 "현지 통화" — 여행지 이름으로 알아본 값(utils/currencies). 모르면 null이고,
 * 그때는 요금을 추정하지 않는다(예전엔 USD로 짐작해서 터키가 "$"로 나왔다).
 * 요금 한 줄은 구간마다 자기 통화(실측 요금이면 Google이 준 통화)를 들고 있어서, 여기서 통화를
 * 하나로 정해 모든 구간에 씌우지 않는다.
 */
function localCurrency(): string | null {
  return currencyForDestination(activeDestName);
}

// "예상 교통비 원화로 보기" 토글 — 켜져 있으면 fmtCost가 캐시된 환율로 원화 환산해 보여준다.
let showCostInKRW = false;
const krwRateCache = new Map<string, number>();
const krwRateFetchInFlight = new Set<string>();

/** currency→KRW 환율을 백그라운드로 받아와 캐시하고, 도착하면 패널을 다시 그린다.
 * 이미 캐시됐거나 요청 중이면 아무것도 안 함(중복 호출 방지). */
function ensureKrwRate(currency: string): void {
  if (currency === 'KRW' || krwRateCache.has(currency) || krwRateFetchInFlight.has(currency)) return;
  krwRateFetchInFlight.add(currency);
  apiFetch('/api/exchange-rate?from=' + encodeURIComponent(currency))
    .then((res) => res.json())
    .then((data) => {
      if (typeof data?.rate === 'number' && data.rate > 0) {
        krwRateCache.set(currency, data.rate);
        if (showCostInKRW && rtContainer) renderRightPanel(rtContainer);
      }
    })
    .catch((e) => console.error('[Route] 환율 조회 실패:', (e as Error).message))
    .finally(() => krwRateFetchInFlight.delete(currency));
}

/** 구간 요금 한 줄 — 원화 보기가 켜져 있고 환율을 알면 원화로, 아니면 "약 276 THB"/"2.5 EUR" */
function fmtCost(cost: LegCost): string {
  if (showCostInKRW && cost.currency !== 'KRW') {
    const rate = krwRateCache.get(cost.currency);
    if (rate != null) return (cost.estimated ? '약 ' : '') + Math.round(cost.amount * rate).toLocaleString() + '원';
  }
  return fmtLegCost(cost);
}

/** 하루 교통비 합계 한 줄 — fmtCost와 같은 규칙. 요금을 모르면 "요금 정보 없음" */
function fmtCostTotal(c: CostSummary | null): string {
  if (!c) return fmtCostSummary(null);
  if (showCostInKRW && c.currency !== 'KRW') {
    const rate = krwRateCache.get(c.currency);
    if (rate != null) {
      const base = (c.estimated ? '약 ' : '') + Math.round(c.amount * rate).toLocaleString() + '원';
      return c.partial ? base + ' + ' + c.unknownLegs + '구간 미확인' : base;
    }
  }
  return fmtCostSummary(c);
}

/** 이동 구간 칩 오른쪽 문구 — 도보는 거리, 유료는 요금, 요금을 모르면 모른다고(0·"무료"로 쓰지 않는다) */
function legExtraText(leg: Leg): string {
  if (leg.mode === 'WALK') return fmtKm(leg.km);
  return leg.cost ? fmtCost(leg.cost) : '요금 정보 없음';
}

/**
 * 요약 아래 안내문 — 원칙 3-1(데이터 진위)에 따라 실측/추정을 섞어 쓰는 현 상태를 정확히 알린다.
 * 택시 요금은 Routes API가 주지 않으므로 항상 추정치임을 별도로 밝힌다.
 */
function estimateNoteHtml(legs: Leg[]): string {
  if (!legs.length) return '';
  const realCount = legs.filter((l) => l.real).length;
  const hasTaxi = legs.some((l) => l.mode === 'TAXI');
  const fareEstimated = legs.some((l) => l.mode === 'TRANSIT' && l.real && !l.fare);
  const allReal = realCount === legs.length;

  // 실제 경로(Route Matrix)는 더 이상 자동으로 안 부르고, 이 버튼을 눌렀을 때만 호출한다
  // (API 비용 절감) — 아직 하나라도 추정치인 구간이 남아있으면 계속 보여준다.
  const realBtn = allReal
    ? ''
    : ' <button type="button" class="rt-legs-real-btn" id="rt-legs-real-btn">실제 경로 보기</button>';
  const loadingSpan = '<span id="rt-legs-loading" style="display:none">실제 경로 확인 중… </span>';

  if (realCount === 0) {
    return loadingSpan + '* 직선거리 기반 추정치예요' + realBtn;
  }
  const base =
    allReal
      ? '* 이동시간·거리는 실제 경로 기준'
      : '* 이동시간·거리는 일부만 실제 경로 기준 (' + realCount + '/' + legs.length + '), 나머지는 추정치';
  const costNote = hasTaxi || fareEstimated ? ', 요금은 추정치' : '';
  return loadingSpan + base + costNote + '예요' + realBtn;
}

/* ── 시간 계산 (수동 오버라이드가 있으면 그 시각을 기준으로 이어서 계산) ── */
function timeKey(dayId: string, placeId: string): string {
  return dayId + '|' + placeId;
}

function computeStopTimes(day: RouteDay, stops: Place[], legs: Leg[]): string[] {
  const times: string[] = [];
  const dayIndex = days.findIndex((d) => d.id === day.id);
  // 공항이 이 DAY의 시작 정류지면 ensureDayAnchors()가 이미 도착 시각을 그 정류지의
  // timeOverride로 심어뒀으므로, 여기서는 특별 취급 없이 09:00 기본값 + 아래 override
  // 루프만으로 자연스럽게 처리된다(공항→숙소 구간도 일반 leg 계산을 그대로 탐).
  let clockMin = 9 * 60;
  stops.forEach((p, i) => {
    const isBasecamp = isBasecampPlace(p, dayIndex);
    const override = timeOverride.get(timeKey(day.id, p.id));
    if (override) {
      const [h, m] = override.split(':').map(Number);
      clockMin = h * 60 + m;
    }
    times.push(minToHHMM(clockMin));
    const meta = categoryMeta(p, isBasecamp);
    clockMin += dwellMinutes(meta.key);
    if (i < legs.length) clockMin += legs[i].min;
  });
  return times;
}

/* ── DAY 요약 통계 ── */
function computeDaySummary(day: RouteDay): { totalMin: number; cost: CostSummary | null; legCount: number; visitCount: number } {
  const legs = dayLegs(day);
  let totalMin = 0;
  legs.forEach((l) => {
    totalMin += l.min;
  });
  // 숙소/공항 앵커는 매일 자동으로 붙는 출발·도착점이라 "몇 곳을 방문하는지"엔 세지 않는다
  // (안 그러면 실제로는 아무 데도 안 담았는데 앵커 때문에 1곳으로 잡혀 버튼들이 잘못 활성화됨)
  const dayIndex = days.findIndex((d) => d.id === day.id);
  const visitCount = day.stopIds.filter((id) => {
    const p = placeById.get(id);
    return p && !isAnyAnchor(p, dayIndex);
  }).length;
  return { totalMin, cost: summarizeCosts(legs), legCount: legs.length, visitCount };
}

/** 최근접 이웃 재정렬로 총 이동시간을 얼마나 줄일 수 있는지 계산 */
/**
 * "순서 정리" — 이 DAY의 시작/끝 정류지(숙소 또는 공항)는 그대로 양 끝에 고정하고,
 * 그 사이의 실제 방문지들만 최근접 이웃 방식으로 재배열한다. 평소엔 앵커도 자유롭게
 * 재배치할 수 있지만(ensureDayAnchors는 "빠져 있을 때만" 채워 넣음), 이 버튼을 누른
 * 순간만은 명시적으로 다시 양 끝으로 고정한다.
 */
function optimizedOrder(day: RouteDay): { order: string[]; totalMin: number } {
  const dayIndex = days.findIndex((d) => d.id === day.id);
  const { startId, endId } = dayAnchorIds(dayIndex);
  const pts = orderedStops(day).filter((p) => p.lat != null && p.lng != null);
  if (pts.length <= 2) {
    return { order: [...day.stopIds], totalMin: computeDaySummary(day).totalMin };
  }

  // 양 끝은 고정 — 시작 앵커(첫날 문서로 넣은 역·공항이면 그것), 끝 앵커 또는 "숙소로 돌아가기"·마지막 날 출발 역
  const first = pts[0];
  const last = pts[pts.length - 1];
  const isAdhoc = (p: Place) => p.id.startsWith('adhoc-');
  const startPt = dayIndex === 0 && isAdhoc(first) ? first : (startId ? placeById.get(startId) : null) ?? first;
  let endPt = endId && endId !== startPt.id ? placeById.get(endId) ?? null : null;
  // "숙소로 돌아가기"는 어디에 있든 끝으로
  const ret = pts.find((p) => lodgingRevisitPurpose.get(p.id) === RETURN_PURPOSE);
  if (!endPt && ret) endPt = ret;
  if (!endPt && last.id !== startPt.id) {
    const keepLast = lodgingRevisitPurpose.get(last.id) === RETURN_PURPOSE || (dayIndex === days.length - 1 && isAdhoc(last)) || last.id === endId;
    if (keepLast) endPt = last;
  }
  const middle = pts.filter((p) => p.id !== startPt.id && (!endPt || p.id !== endPt.id));

  // 시각을 정해 둔 정류지(식사 등)는 거리순에서 빼고, 그 시각에 맞는 자리에 다시 끼운다
  const fixedMin = (p: Place) => {
    const v = timeOverride.get(timeKey(day.id, p.id));
    return v ? hhmmToMin(v) : null;
  };
  const timed = middle.filter((p) => fixedMin(p) != null).sort((a, b) => fixedMin(a)! - fixedMin(b)!);
  // "숙소 들르기"(짐 두기 등)는 숙소 좌표라 거리순이면 늘 맨 앞으로 온다 — 하루 중 원래 있던 비율 위치를 지킨다
  const isUserRevisit = (p: Place) => lodgingRevisitPurpose.has(p.id) && fixedMin(p) == null;
  const revisits = middle.map((p, i) => ({ p, at: middle.length > 1 ? i / (middle.length - 1) : 0 })).filter((r) => isUserRevisit(r.p));
  const loose = middle.filter((p) => fixedMin(p) == null && !isUserRevisit(p));

  const nn: Place[] = [];
  let cur = startPt;
  const rest = [...loose];
  while (rest.length) {
    let best = 0;
    rest.forEach((p, i) => {
      if (haversineKm(cur.lat!, cur.lng!, p.lat!, p.lng!) < haversineKm(cur.lat!, cur.lng!, rest[best].lat!, rest[best].lng!)) best = i;
    });
    cur = rest.splice(best, 1)[0];
    nn.push(cur);
  }

  const dwellOf = (p: Place) => customDwellStore.get(p.id) ?? dwellMinutes(catKeyFor(p.mood, p.category));
  const seq: Place[] = [startPt];
  let clock = fixedMin(startPt) ?? DAY_START;
  let at: Place = startPt;
  const visit = (p: Place) => {
    const arrive = clock + estimateLegWithOverride(at, p).min;
    clock = Math.max(arrive, fixedMin(p) ?? arrive) + dwellOf(p);
    // "장소 미정" 식사는 바로 앞 정류지 자리에서 먹는 것으로 둔다
    if (isPlaceholderPurpose(lodgingRevisitPurpose.get(p.id))) { p.lat = at.lat; p.lng = at.lng; }
    at = p;
    seq.push(p);
  };
  for (const p of nn) {
    while (timed.length && clock + estimateLegWithOverride(at, p).min + dwellOf(p) > fixedMin(timed[0])! + 30) visit(timed.shift()!);
    visit(p);
  }
  timed.forEach(visit);
  for (const r of revisits) {
    const k = 1 + Math.round(r.at * (seq.length - 1));
    seq.splice(Math.min(seq.length, Math.max(1, k)), 0, r.p);
  }
  if (endPt) seq.push(endPt);

  let totalMin = 0;
  for (let k = 0; k < seq.length - 1; k++) totalMin += estimateLegWithOverride(seq[k], seq[k + 1]).min;
  return { order: seq.map((p) => p.id), totalMin };
}

/* ══════════════ AI 일정 추천 (Gemini) ══════════════ */

/**
 * DAY 세부 계획은 무료 기능이다(2026-11-29 사용자 결정). 다만 하루 횟수는 서버가 센다 —
 * 무료 5번, PRO·관리자는 제한 없음(api/ai.ts spendDayDetailQuota). 막히면 서버 안내 문구가 그대로 알림으로 뜬다.
 */
function canUseDayDetail(): boolean {
  return true;
}

/** places 행에서 AI에 보낼 "우리가 이미 아는 사실"만 뽑는다 (추측값은 보내지 않음) */
function toAiPlace(p: Place, arriveTime?: string | null): AiPlanPlace {
  const hours = Array.isArray(p.opening_hours)
    ? (p.opening_hours as unknown[]).map((h) => String(h)).filter(Boolean)
    : null;
  return {
    id: p.id,
    name: p.name,
    category: p.category,
    mood: p.mood,
    rating: p.google_rating,
    lat: p.lat,
    lng: p.lng,
    hours: hours && hours.length ? hours : null,
    ...(arriveTime ? { arriveTime } : {}),
  };
}

/** AI 적용 직전 상태를 통째로 기억해 둔다(되돌리기용) */
function snapshotBeforeAiPlan(): void {
  aiPlanUndo = {
    stopIdsByDay: days.map((d) => [d.id, [...d.stopIds]] as [string, string[]]),
    times: [...timeOverride.entries()],
    modes: [...legModeOverride.entries()],
  };
}

/** 안내 배너의 "되돌리기" — AI 적용 전 상태로 완전히 복원하고 저장까지 되돌린다 */
async function undoAiRoutePlan(container: HTMLElement): Promise<void> {
  if (!aiPlanUndo) return;
  const snap = aiPlanUndo;
  const byId = new Map(snap.stopIdsByDay);
  days.forEach((d) => { d.stopIds = [...(byId.get(d.id) ?? [])]; });
  timeOverride.clear();
  snap.times.forEach(([k, v]) => timeOverride.set(k, v));
  legModeOverride.clear();
  snap.modes.forEach(([k, v]) => legModeOverride.set(k, v));

  aiPlanUndo = null;
  aiPlanNotice = null;
  await syncPlan();
  refreshAll(container, { refit: true });
}

/**
 * 이 여행지의 숙소 구간을 dayIndex 기준으로 압축한다 — 숙소가 안 나뉘어 있으면 구간 1개,
 * 나뉘어 있으면(예: DAY1~3은 A호텔, DAY4~6은 B호텔) 바뀌는 지점마다 구간을 새로 끊는다.
 * AI에게 "언제 어느 숙소에 묵는지"를 알려줘야 그 구간에 맞는 동선을 짜고, 숙소를 옮기는
 * 날 무리하게 첫 숙소 쪽으로 되돌아가는 동선을 안 짠다.
 */
/* ── AI 일정 짜기: 구조는 코드(planModel.ts), Day 안 순서만 AI ── */

/** 도착·출발 — 문서 > 여행 설정 > 없음(온종일). 추측하지 않는다 */
interface ResolvedAnchor {
  date: string | null;
  time: string | null;
  mode: AnchorMode | null;
  place: string | null;
  /** 근거 — 문서 제목 또는 '여행 설정' */
  source: string | null;
}
interface PlanAnchors {
  arrival: ResolvedAnchor | null;
  departure: ResolvedAnchor | null;
  /** 개인 문서가 있는데 잠겨 있다 — 잠금을 풀면 더 정확해진다고 제안한다 */
  docUsers: TripDocUser[];
  unlocked: boolean;
  docCount: number;
}

const ANCHOR_DOC_CATEGORIES = new Set(['FLIGHT', 'TRANSPORT', 'TICKET']);

async function detectPlanAnchors(): Promise<PlanAnchors> {
  const tripId = currentTripId;
  const unlockedId = getUnlockedUserId(tripId);
  const [shared, personal, docUsers] = await Promise.all([
    loadSharedDocuments(tripId).catch(() => []),
    unlockedId ? loadPersonalDocuments(tripId, unlockedId).catch(() => []) : Promise.resolve([]),
    loadDocUsers(tripId).catch(() => []),
  ]);
  const docs = [...shared, ...personal].filter((d) => ANCHOR_DOC_CATEGORIES.has(normalizeDocCategory(d.category)));
  const stats = { tab: 0, server: 0, fresh: 0, failed: 0 };
  const sources = await Promise.all(docs.map((d) => resolveDocSource(tripId, d, stats).catch(() => null)));
  const docLines = docs
    .map((d, i) => {
      const lines = (sources[i]?.digest ?? '').split(' · ').map((s) => s.trim()).filter(Boolean);
      if (d.day_start) lines.push('관련 일정: DAY ' + d.day_start + (d.day_end && d.day_end !== d.day_start ? '~' + d.day_end : '') + ' (여행 전체 기준)');
      if (d.region) lines.push('지역: ' + d.region);
      return { title: d.title, lines };
    })
    .filter((d) => d.lines.length > 0);

  const ordered = [...allDestinations].sort((a, b) => (a.start_date ?? '').localeCompare(b.start_date ?? ''));
  const at = ordered.findIndex((d) => d.id === activeDestId);
  const startDate = dayDateISO(0);
  const endDate = dayDateISO(days.length - 1);

  let found: { arrival: TripAnchor | null; departure: TripAnchor | null } = { arrival: null, departure: null };
  if (docLines.length && startDate && endDate) {
    try {
      found = await requestTripAnchors({
        destinationName: activeDestName,
        startDate,
        endDate,
        prevDestinationName: at > 0 ? ordered[at - 1].name : null,
        nextDestinationName: at >= 0 && at < ordered.length - 1 ? ordered[at + 1].name : null,
        docs: docLines,
      });
    } catch (e) {
      console.warn('[Route] 문서에서 도착·출발 찾기 실패:', (e as Error).message);
    }
  }

  const fromSettings = (airport: string | null, time: string | null): ResolvedAnchor | null =>
    airport || time ? { date: null, time, mode: airport ? 'FLIGHT' : null, place: airport, source: '여행 설정' } : null;
  const merge = (doc: TripAnchor | null, set: ResolvedAnchor | null): ResolvedAnchor | null => {
    if (!doc) return set;
    return { date: doc.date, time: doc.time ?? set?.time ?? null, mode: doc.mode, place: doc.place ?? set?.place ?? null, source: doc.source };
  };
  return {
    arrival: merge(found.arrival, fromSettings(activeDestArrivalAirport, activeDestArrivalTime)),
    departure: merge(found.departure, fromSettings(activeDestDepartureAirport, activeDestDepartureTime)),
    docUsers,
    unlocked: !!unlockedId,
    docCount: docs.length,
  };
}

/** 문서에만 있는 역·터미널 — 이름으로 찾아 좌표를 얻는다(여행 설정의 공항이 있으면 그걸 쓴다) */
async function anchorPlace(a: ResolvedAnchor | null, settingsPlace: Place | null): Promise<Place | null> {
  if (settingsPlace) return settingsPlace;
  if (!a?.place) return null;
  const near = basecamp?.lat != null && basecamp?.lng != null ? { center: { lat: basecamp.lat, lng: basecamp.lng }, radius: 50000 } : undefined;
  const hits = await searchPlacesByText(a.place + (activeDestName ? ' ' + activeDestName : ''), near);
  const hit = hits[0];
  return hit && hit.lat != null && hit.lng != null && Number.isFinite(hit.lat) && Number.isFinite(hit.lng) ? makeAdhocPlace(hit.name, hit.lat, hit.lng) : null;
}

function anchorLine(label: string, a: ResolvedAnchor | null, dateISO: string | null): string {
  if (!a) return label + ': 정보 없음 — 온종일 일정으로 잡아요';
  const onDay = !a.date || a.date === dateISO;
  const when = [a.date ? a.date.slice(5).replace('-', '/') : '', a.time ?? '시각 미상'].filter(Boolean).join(' ');
  return label + ': ' + when + (a.place ? ' · ' + a.place : '') + (a.source ? ' (' + a.source + ')' : '') +
    (onDay ? '' : ' — 이 여행지 날짜와 달라 시각은 반영하지 않아요');
}

function isMealPlace(p: Place): boolean {
  if (p.mood !== '먹고싶어' && p.category !== '음식점') return false;
  return !['카페', '베이커리', '바'].includes(p.category ?? '');
}

/** AI 일정 짜기 — 모든 장소를 Day에 배분하고(그룹은 같은 Day), 식사를 끼우고, 숙소에서 시작해 숙소(또는 역·공항)에서 끝낸다 */
async function runAiRoutePlan(container: HTMLElement, anchors: PlanAnchors): Promise<void> {
  if (aiPlanBusy) return;
  const hasExisting = days.some((d, i) => d.stopIds.some((id) => {
    const p = placeById.get(id);
    return p && !isAnyAnchor(p, i);
  }));
  if (hasExisting && !window.confirm('지금까지 담은 모든 DAY의 동선을 AI 추천으로 바꿀까요?\n도착 시각과 직접 지정한 이동수단도 함께 초기화돼요. (적용 후 "되돌리기"로 원래대로 돌릴 수 있어요)')) {
    return;
  }

  aiPlanBusy = true;
  aiPlanProgressLabel = '일정 틀 잡는 중…';
  aiPlanNotice = null;
  aiPlanUndo = null;
  renderRightPanel(container);
  updateAiPlanButton(container);

  try {
    const last = days.length - 1;
    const arr = anchors.arrival && (!anchors.arrival.date || anchors.arrival.date === dayDateISO(0)) ? anchors.arrival : null;
    const dep = anchors.departure && (!anchors.departure.date || anchors.departure.date === dayDateISO(last)) ? anchors.departure : null;
    const [arrPlace, depPlace] = await Promise.all([
      arr ? anchorPlace(arr, arrivalAirportPlace()) : Promise.resolve(arrivalAirportPlace()),
      dep ? anchorPlace(dep, departureAirportPlace()) : Promise.resolve(departureAirportPlace()),
    ]);
    const pt = (p: Place | null): Point | null => (p && p.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null);

    const frames: DayFrame[] = days.map((_, i) => {
      const arrMin = i === 0 && arr?.time ? hhmmToMin(arr.time) : null;
      const depMin = i === last && dep?.time ? hhmmToMin(dep.time) : null;
      return {
        startMin: arrMin != null ? arrMin + arrivalBuffer(arr!.mode) : DAY_START,
        endMin: depMin != null ? depMin - departureBuffer(dep!.mode) : DAY_END,
        start: pt(i === 0 && arrPlace ? arrPlace : startHotelForDay(i)),
        end: pt(i === last && depPlace ? depPlace : basecampForDay(i)),
      };
    });

    const hotelIds = new Set(days.map((_, i) => [basecampForDay(i)?.id, startHotelForDay(i)?.id]).flat().filter(Boolean));
    const planPlaces = candidatePlaces.filter(
      (p) => !otherDestPlaceIds.has(p.id) && p.lat != null && p.lng != null && !p.id.startsWith('adhoc-') && !isRevisitId(p.id) && p.mood !== '숙소' && !hotelIds.has(p.id)
    );
    if (planPlaces.length === 0) {
      window.alert('일정에 넣을 장소가 없어요. Brainstorm에서 장소를 분류해 주세요.');
      return;
    }
    const items: PlanItem[] = planPlaces.map((p) => ({
      id: p.id,
      lat: p.lat!,
      lng: p.lng!,
      groupId: p.group_id,
      isMeal: isMealPlace(p),
      dwellMin: dwellMinutes(catKeyFor(p.mood, p.category)),
      rating: p.google_rating,
    }));
    const itemById = new Map(items.map((i) => [i.id, i]));
    const assigned = assignDays(items, frames);

    // Day 안 순서 — AI가 모든 장소를 돌려주면 그 순서, 아니면 거리순
    const needAi = assigned.map((a, i) => (a.ids.length >= 2 ? i : -1)).filter((i) => i >= 0);
    let done = 0;
    aiPlanProgressLabel = 'Day 순서 정하는 중…';
    updateAiPlanButton(container);
    const summaries = new Map<number, string>();
    let aiFallback = 0;
    const orders = await Promise.all(
      assigned.map(async (a, i) => {
        const fallback = () => orderByDistance(a.ids.map((id) => itemById.get(id)!), frames[i].start, frames[i].end);
        if (a.ids.length < 2) return a.ids;
        const pointOf = (p: Place | null) => (p ? { name: p.name, lat: p.lat, lng: p.lng } : null);
        try {
          const r = await requestDayOrder({
            destinationId: activeDestId!,
            destinationName: activeDestName || currentTrip?.name || '',
            dayIndex: i,
            startTime: minToHHMM(frames[i].startMin),
            endTime: minToHHMM(frames[i].endMin),
            start: pointOf(i === 0 && arrPlace ? arrPlace : startHotelForDay(i)),
            end: pointOf(i === last && depPlace ? depPlace : basecampForDay(i)),
            places: a.ids.map((id) => toAiPlace(placeById.get(id)!)),
            planNotes: activeDestAiPlanNotes,
          });
          if (r.summary) summaries.set(i, r.summary);
          const ok = new Set(a.ids);
          const order = r.order.filter((id) => ok.has(id));
          if (r.complete && order.length === a.ids.length) return order;
          aiFallback += 1;
          return fallback();
        } catch (e) {
          console.warn('[Route] Day ' + (i + 1) + ' 순서 AI 실패 — 거리순으로:', (e as Error).message);
          aiFallback += 1;
          return fallback();
        } finally {
          done += 1;
          aiPlanProgressLabel = 'Day 순서 ' + done + '/' + needAi.length;
          updateAiPlanButton(container);
        }
      })
    );

    snapshotBeforeAiPlan();
    days.forEach((d) => pushHistory(d.id));
    // 두 여행지가 겹치는 날은 상대 여행지 쪽 일정(장소·시각)을 남겨 둔다 — AI는 이 여행지 장소만 다시 짠다
    const keptShared = new Map<string, { ids: string[]; times: Array<[string, string]> }>();
    days.forEach((d, i) => {
      if (!isSharedDay(i)) return;
      const ids = d.stopIds.filter((id) => {
        const p = placeById.get(id);
        if (!p || isAnyAnchor(p, i)) return false;
        if (isRevisitId(id)) return !isPlaceholderPurpose(lodgingRevisitPurpose.get(id)); // AI가 다시 만드는 "장소 미정" 식사는 버림
        if (id.startsWith('adhoc-')) return true;
        return !!p.destination_id && p.destination_id !== activeDestId;
      });
      const times = ids
        .map((id) => [id, timeOverride.get(timeKey(d.id, id))] as const)
        .filter((t): t is readonly [string, string] => !!t[1])
        .map(([id, t]) => [id, t] as [string, string]);
      keptShared.set(d.id, { ids, times });
    });
    days.forEach((d) => { d.stopIds = []; });
    timeOverride.clear();
    legModeOverride.clear();

    let placed = 0;
    let mealsTbd = 0;
    days.forEach((day, i) => {
      const seq = weaveMeals(orders[i], itemById, assigned[i].meals, frames[i]);
      const ids: string[] = [];
      if (i === 0 && arrPlace) {
        if (!placeById.has(arrPlace.id)) { placeById.set(arrPlace.id, arrPlace); candidatePlaces.push(arrPlace); }
        // 앞 여행지에서 넘어오는 날은 앞 여행지 숙소에서 시작해 도착 역·공항을 거친다
        if (isSharedFirstDay(i)) {
          const h = startHotelForDay(i);
          if (h) ids.push(h.id);
        }
        ids.push(arrPlace.id);
        if (arr?.time) timeOverride.set(timeKey(day.id, arrPlace.id), arr.time);
      } else {
        const h = startHotelForDay(i);
        if (h) ids.push(h.id);
        // 도착 시각은 알지만 공항·역을 지도에서 못 찾았으면 숙소에서 그 시각 이후로 시작한다
        if (h && i === 0 && arr?.time) timeOverride.set(timeKey(day.id, h.id), minToHHMM(frames[0].startMin));
      }
      for (const e of seq) {
        if (e.kind === 'place') {
          ids.push(e.id);
          placed += 1;
        } else if (e.placeId) {
          ids.push(e.placeId);
          placed += 1;
          timeOverride.set(timeKey(day.id, e.placeId), minToHHMM(e.arriveMin));
        } else if (e.at) {
          const m = makeRevisitPlace(makeAdhocPlace(MEAL_LABEL[e.slot], e.at.lat, e.at.lng), mealPurpose(e.slot));
          placeById.set(m.id, m);
          customDwellStore.set(m.id, MEAL_DWELL[e.slot]);
          timeOverride.set(timeKey(day.id, m.id), minToHHMM(e.arriveMin));
          ids.push(m.id);
          mealsTbd += 1;
        }
      }
      const endHotel = basecampForDay(i);
      if (i === last && depPlace) {
        if (!placeById.has(depPlace.id)) { placeById.set(depPlace.id, depPlace); candidatePlaces.push(depPlace); }
        ids.push(depPlace.id);
        if (dep?.time) {
          const t = hhmmToMin(dep.time);
          if (t != null) timeOverride.set(timeKey(day.id, depPlace.id), minToHHMM(Math.max(0, t - (dep.mode === 'FLIGHT' ? 120 : 30))));
          memoStore.set(timeKey(day.id, depPlace.id), (dep.mode === 'FLIGHT' ? '비행기 ' : dep.mode === 'TRAIN' ? '기차 ' : '') + dep.time + ' 출발' + (dep.source ? ' · ' + dep.source : ''));
        }
        // 다음 여행지로 넘어가는 날은 출발 역 뒤에 다음 여행지 숙소로 끝난다
        if (isAbsorbingDay(i) && endHotel && !ids.includes(endHotel.id)) ids.push(endHotel.id);
      } else if (endHotel && !ids.includes(endHotel.id)) {
        ids.push(endHotel.id);
      } else if (endHotel) {
        // 숙소에서 시작한 날은 같은 숙소로 돌아와 끝낸다(같은 id를 두 번 담을 수 없어 "숙소로 돌아가기" 정류지로)
        const r = makeRevisitPlace(endHotel, RETURN_PURPOSE);
        placeById.set(r.id, r);
        ids.push(r.id);
      }
      // 겹치는 날: 남겨 둔 상대 여행지 일정을 제자리에 — 프라하에서 보면 끝 숙소(빈) 앞, 빈에서 보면 시작 숙소(프라하) 뒤
      const kept = keptShared.get(day.id);
      if (kept && kept.ids.length) {
        const extra = kept.ids.filter((id) => !ids.includes(id));
        if (isAbsorbingDay(i)) {
          const endAt = endHotel ? ids.lastIndexOf(endHotel.id) : -1;
          ids.splice(endAt === -1 ? ids.length : endAt, 0, ...extra);
        } else {
          ids.splice(ids.length > 0 ? 1 : 0, 0, ...extra);
        }
        kept.times.forEach(([id, t]) => timeOverride.set(timeKey(day.id, id), t));
      }
      day.stopIds = ids;
      ensureDayAnchors(day);
    });

    const notes = [
      anchorLine('도착', anchors.arrival, dayDateISO(0)),
      anchorLine('출발', anchors.departure, dayDateISO(last)),
      ...assigned.map((a, i) => (a.overBy > 30 ? 'DAY ' + (i + 1 + dayNumberOffset) + '은 시간이 빠듯해요(약 ' + fmtMin(a.overBy) + ' 넘침). 몇 곳을 다른 날로 옮겨 보세요.' : '')),
      arr?.place && !arrPlace ? '도착 장소(' + arr.place + ')를 지도에서 찾지 못해 숙소에서 시작했어요.' : '',
      dep?.place && !depPlace ? '출발 장소(' + dep.place + ')를 지도에서 찾지 못해 숙소에서 끝냈어요.' : '',
      mealsTbd ? '담은 식당이 모자란 식사 ' + mealsTbd + '번은 "장소 미정"으로 넣었어요.' : '',
      aiFallback ? aiFallback + '개 Day는 AI 답이 불완전해 거리순으로 정했어요.' : '',
      ...[...summaries.entries()].sort((a, b) => a[0] - b[0]).map(([i, s]) => 'DAY ' + (i + 1 + dayNumberOffset) + ': ' + s),
    ].filter(Boolean).join('\n');

    aiPlanNotice = { notes, usedCount: placed, skippedCount: Math.max(0, items.length - placed), cached: false };
    await syncPlan();
  } catch (e) {
    window.alert((e as Error).message);
  } finally {
    aiPlanBusy = false;
    aiPlanProgressLabel = null;
    refreshAll(container, { refit: true });
    updateAiPlanButton(container);
  }
}

/** 진행 상황 콜백처럼 패널 전체를 다시 그리긴 아까운 잦은 갱신은 이 버튼만 따로 갱신한다
 *  (버튼은 renderRightPanel이 그리는 패널 안에 있지만, 매 진행 단계마다 패널 전체를 다시
 *  그리면 rows 재계산 등 불필요한 비용이 들어서 버튼 노드만 직접 건드린다). */
function updateAiPlanButton(container: HTMLElement): void {
  const btn = container.querySelector('#rt-ai-plan') as HTMLButtonElement | null;
  if (!btn) return;
  btn.disabled = aiPlanBusy;
  btn.classList.toggle('is-busy', aiPlanBusy);
  btn.innerHTML = aiPlanBusy
    ? '<span class="rt-ai-spinner"></span><span>' + escapeHtml(aiPlanProgressLabel ?? '일정 짜는 중…') + '</span>'
    : IC_SPARK + '<span>AI 일정 짜기</span>';
}

/**
 * "AI 일정 짜기" 버튼을 누르면 실제 실행 전에 이 모달이 먼저 뜬다 — 여행 니즈/요청사항을
 * 자유 텍스트로 적을 수 있는 칸 하나(예: "휴양 위주로 여유롭게", "1일차는 밤 늦게 도착하니
 * 쉬는 날로", "마사지는 저녁에"). 원문 그대로 모든 프롬프트에 전달되고(원칙 3-1 — 우리가
 * 해석/가공하지 않음), 여행지에 저장되어 다음에 다시 열어도 남아있다.
 */
function openAiPlanNotesModal(container: HTMLElement): void {
  if (aiPlanBusy) return;
  if (!activeDestId) {
    window.alert('여행지를 먼저 선택해 주세요.');
    return;
  }
  if (candidatePlaces.length < 2) {
    window.alert('AI가 일정을 짜려면 Brainstorm에서 분류한 장소가 2곳 이상 필요해요.');
    return;
  }

  document.querySelector('.rt-ai-modal-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'rt-ai-modal-backdrop';
  backdrop.innerHTML = [
    '<div class="rt-ai-modal rt-ai-notes-modal" role="dialog" aria-modal="true" aria-label="AI 일정 짜기 요청사항">',
    '  <div class="rt-ai-modal-head">',
    '    <div><div class="rt-ai-modal-eyebrow">AI 일정 짜기</div>',
    '    <div class="rt-ai-modal-title">여행 니즈나 요청사항이 있나요?</div></div>',
    '    <button type="button" class="rt-ai-modal-close" id="rt-ai-notes-close" aria-label="닫기">✕</button>',
    '  </div>',
    '  <div class="rt-ai-modal-body">',
    '    <div class="rt-ai-notes-hint">비워둬도 괜찮아요. 적어두면 AI가 매번 그대로 참고해요 —' +
      ' 예) "휴양 위주로 여유롭게", "1일차는 밤 늦게 도착하니 쉬는 날로", "마사지는 저녁에 가고 싶어"</div>',
    '    <div class="rt-ai-anchors" id="rt-ai-anchors"><div class="rt-ai-anchors-line">문서에서 도착·출발 정보를 찾는 중…</div></div>',
    '    <textarea class="rt-ai-notes-input" id="rt-ai-notes-input" rows="4" placeholder="예: 아이 동반이라 낮잠 시간이 필요해요. 맛집 위주로 다니고 싶어요.">' +
      escapeHtml(activeDestAiPlanNotes ?? '') +
      '</textarea>',
    '  </div>',
    '  <div class="rt-ai-notes-actions">',
    '    <button type="button" class="rt-ai-notes-cancel" id="rt-ai-notes-cancel">취소</button>',
    '    <button type="button" class="rt-ai-notes-start" id="rt-ai-notes-start">' + IC_SPARK + ' 일정 짜기 시작</button>',
    '  </div>',
    '</div>',
  ].join('\n');

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };

  backdrop.querySelector('#rt-ai-notes-close')?.addEventListener('click', close);
  backdrop.querySelector('#rt-ai-notes-cancel')?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);

  // 도착·출발은 문서에서 먼저 찾아 보여주고, 그 값으로 짠다 — 개인 문서가 잠겨 있으면 풀기를 제안
  let anchorsP = detectPlanAnchors();
  const anchorsEl = backdrop.querySelector('#rt-ai-anchors') as HTMLElement;
  const showAnchors = async () => {
    const a = await anchorsP;
    if (!anchorsEl.isConnected) return;
    const locked = a.docUsers.length > 0 && !a.unlocked;
    anchorsEl.innerHTML = [
      '<div class="rt-ai-anchors-line">' + escapeHtml(anchorLine('도착', a.arrival, dayDateISO(0))) + '</div>',
      '<div class="rt-ai-anchors-line">' + escapeHtml(anchorLine('출발', a.departure, dayDateISO(days.length - 1))) + '</div>',
      a.docCount === 0 ? '<div class="rt-ai-anchors-hint">DOCUMENTS에 항공권·기차표를 올리면 도착·출발 시각을 맞춰서 짜요.</div>' : '',
      locked
        ? '<form class="rt-ai-unlock" id="rt-ai-unlock"><div class="rt-ai-anchors-hint">개인 문서의 잠금을 풀면 개인 문서 내용까지 반영해 더 정확한 일정을 짤 수 있어요.</div>' +
          (a.docUsers.length > 1
            ? '<select id="rt-ai-unlock-who" aria-label="보관함 선택">' + a.docUsers.map((u) => '<option value="' + escapeHtml(u.id) + '">' + escapeHtml(u.name) + '</option>').join('') + '</select>'
            : '') +
          '<input id="rt-ai-unlock-pin" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="PIN 4자리" aria-label="PIN" />' +
          '<button type="submit">잠금 풀기</button><span class="rt-ai-unlock-msg" id="rt-ai-unlock-msg"></span></form>'
        : '',
    ].join('');
    anchorsEl.querySelector('#rt-ai-unlock')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const who = (anchorsEl.querySelector('#rt-ai-unlock-who') as HTMLSelectElement | null)?.value ?? a.docUsers[0].id;
      const user = a.docUsers.find((u) => u.id === who);
      const pin = (anchorsEl.querySelector('#rt-ai-unlock-pin') as HTMLInputElement).value.trim();
      const msg = anchorsEl.querySelector('#rt-ai-unlock-msg') as HTMLElement;
      if (!user || !(await verifyPin(user, pin))) {
        msg.textContent = 'PIN이 맞지 않아요.';
        return;
      }
      setUnlockedUserId(currentTripId, user.id);
      anchorsEl.innerHTML = '<div class="rt-ai-anchors-line">개인 문서까지 다시 찾는 중…</div>';
      anchorsP = detectPlanAnchors();
      void showAnchors();
    });
  };
  void showAnchors();

  backdrop.querySelector('#rt-ai-notes-start')?.addEventListener('click', async () => {
    const textarea = backdrop.querySelector('#rt-ai-notes-input') as HTMLTextAreaElement;
    const notes = textarea.value.trim().slice(0, 1000);
    activeDestAiPlanNotes = notes || null;
    if (activeDestId) void updateDestination(activeDestId, { ai_plan_notes: activeDestAiPlanNotes });
    const startBtn = backdrop.querySelector('#rt-ai-notes-start') as HTMLButtonElement;
    startBtn.disabled = true;
    const anchors = await anchorsP;
    close();
    void runAiRoutePlan(container, anchors);
  });

  backdrop.dataset.transient = ''; // 화면이 바뀌면 닫는다(main.ts)
  document.body.appendChild(backdrop);
  (backdrop.querySelector('#rt-ai-notes-input') as HTMLTextAreaElement)?.focus();
}

/** 자주 쓰는 목적 프리셋 — 눌러서 바로 고르고, 없는 목적은 아래 입력칸에 직접 적는다 */
const LODGING_REVISIT_PRESETS: Array<{ label: string; icon: string }> = [
  { label: '짐 두기', icon: IC_BED },
  { label: '휴식', icon: IC_SOFA },
  { label: '옷 갈아입기', icon: IC_HANGER },
  { label: '샤워', icon: IC_SHOWER },
];
const LODGING_REVISIT_MAXLEN = 40;

/** "숙소 들르기" 목적 입력 모달 — 확정하면 그 순간 기준 이 DAY의 숙소를 목적지로 하는
 *  재방문 스탑을 만들어 끝 앵커 바로 앞에 끼워 넣는다(appendStopBeforeEndAnchor와 동일한
 *  자리 규칙 — "장소 추가"와 똑같이 자연스럽게 시작/끝 숙소 사이에 들어감). */
/** 식사·카페처럼 장소를 정하지 않은 일정을 하루 중간에 끼운다 — 바로 앞 정류지 자리에 두고, 나중에 장소를 정하면 된다 */
function openFreeStopModal(container: HTMLElement): void {
  const options = [
    ...MEAL_SLOTS.map((s) => ({ purpose: mealPurpose(s), label: MEAL_LABEL[s], dwell: MEAL_DWELL[s], time: MEAL_TIME[s], icon: IC_FORK })),
    ...FREE_KINDS.map((k) => ({ purpose: freePurpose(k.key), label: k.label, dwell: k.dwell, time: null as number | null, icon: k.key === 'shop' ? IC_BAG : k.key === 'rest' ? IC_SOFA : IC_COFFEE })),
  ];
  document.querySelector('.rt-ai-modal-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'rt-ai-modal-backdrop';
  backdrop.innerHTML = [
    '<div class="rt-ai-modal rt-revisit-modal" role="dialog" aria-modal="true" aria-label="식사·카페 넣기">',
    '  <div class="rt-ai-modal-head">',
    '    <div><div class="rt-ai-modal-eyebrow">DAY ' + (days.findIndex((d) => d.id === activeDay().id) + 1 + dayNumberOffset) + '</div>',
    '    <div class="rt-ai-modal-title">어떤 일정을 넣을까요?</div></div>',
    '    <button type="button" class="rt-ai-modal-close" id="rt-free-close" aria-label="닫기">✕</button>',
    '  </div>',
    '  <div class="rt-ai-modal-body">',
    '    <div class="rt-revisit-presets">',
    options.map((o, i) =>
      '<button type="button" class="rt-revisit-chip" data-i="' + i + '"><span class="rt-revisit-chip-icon">' + o.icon + '</span><span>' + escapeHtml(o.label) + '</span></button>'
    ).join(''),
    '    </div>',
    '    <div class="rt-ai-notes-hint">장소는 정하지 않은 자리로 들어가요. 시각과 위치는 일정에서 바꿀 수 있어요.</div>',
    '  </div>',
    '</div>',
  ].join('\n');
  const close = () => { backdrop.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  backdrop.querySelector('#rt-free-close')?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);

  backdrop.querySelectorAll<HTMLElement>('.rt-revisit-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const o = options[Number(chip.dataset.i)];
      close();
      const day = activeDay();
      // 바로 앞 정류지(끝 앵커 앞) 자리에 둔다 — 이동시간이 0으로 계산돼 일정이 밀리지 않는다
      const probe = [...day.stopIds];
      const dayIndex = days.findIndex((d) => d.id === day.id);
      const endIdx = (() => {
        const { endId, startId } = dayAnchorIds(dayIndex);
        const i = endId && endId !== startId ? probe.indexOf(endId) : -1;
        return i !== -1 ? i : fixedTailIndex(day, dayIndex) !== -1 ? fixedTailIndex(day, dayIndex) : probe.length;
      })();
      const prev = [...probe.slice(0, endIdx)].reverse().map((id) => placeById.get(id)).find((p) => p && p.lat != null && p.lng != null)
        ?? basecampForDay(dayIndex);
      if (!prev || prev.lat == null || prev.lng == null) return;
      const p = makeRevisitPlace(makeAdhocPlace(o.label, prev.lat, prev.lng), o.purpose);
      placeById.set(p.id, p);
      customDwellStore.set(p.id, o.dwell);
      if (o.time != null) timeOverride.set(timeKey(day.id, p.id), minToHHMM(o.time));
      pushHistory();
      appendStopBeforeEndAnchor(day, p.id);
      refreshAll(container, { refit: false });
      void syncPlan();
    });
  });
  backdrop.dataset.transient = ''; // 화면이 바뀌면 닫는다(main.ts)
  document.body.appendChild(backdrop);
}

function openLodgingRevisitModal(container: HTMLElement): void {
  const day = activeDay();
  const dayIndex = days.findIndex((d) => d.id === day.id);
  const lodging = basecampForDay(dayIndex);
  if (!lodging) return;

  // 프리셋 칩 선택(눌러서 고르기)과 직접 입력은 서로 배타적 — 하나를 쓰면 다른 쪽 선택은 풀린다.
  let selectedPreset: string | null = LODGING_REVISIT_PRESETS[0].label;

  document.querySelector('.rt-ai-modal-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'rt-ai-modal-backdrop';
  backdrop.innerHTML = [
    '<div class="rt-ai-modal rt-revisit-modal" role="dialog" aria-modal="true" aria-label="숙소 들르기">',
    '  <div class="rt-ai-modal-head">',
    '    <div><div class="rt-ai-modal-eyebrow">' + escapeHtml(lodging.name) + '</div>',
    '    <div class="rt-ai-modal-title">잠깐 들르는 목적이 뭔가요?</div></div>',
    '    <button type="button" class="rt-ai-modal-close" id="rt-revisit-close" aria-label="닫기">✕</button>',
    '  </div>',
    '  <div class="rt-ai-modal-body">',
    '    <div class="rt-revisit-presets">',
    LODGING_REVISIT_PRESETS.map(
      (p, i) =>
        '<button type="button" class="rt-revisit-chip' + (i === 0 ? ' active' : '') + '" data-purpose="' + escapeHtml(p.label) + '">' +
        '<span class="rt-revisit-chip-icon">' + p.icon + '</span><span>' + escapeHtml(p.label) + '</span></button>'
    ).join(''),
    '    </div>',
    '    <label class="rt-revisit-field-label" for="rt-revisit-input">직접 입력 (선택)</label>',
    '    <div class="rt-revisit-input-row">',
    '      <input type="text" class="rt-revisit-input" id="rt-revisit-input" placeholder="예) 짐 보관 후 시내 관광" maxlength="' + LODGING_REVISIT_MAXLEN + '" />',
    '      <span class="rt-revisit-counter" id="rt-revisit-counter">0/' + LODGING_REVISIT_MAXLEN + '</span>',
    '    </div>',
    '  </div>',
    '  <div class="rt-revisit-actions">',
    '    <button type="button" class="rt-revisit-cancel" id="rt-revisit-cancel">취소</button>',
    '    <button type="button" class="rt-revisit-confirm" id="rt-revisit-start">확인</button>',
    '  </div>',
    '</div>',
  ].join('\n');

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const input = () => backdrop.querySelector('#rt-revisit-input') as HTMLInputElement;
  const counter = () => backdrop.querySelector('#rt-revisit-counter') as HTMLElement;

  backdrop.querySelector('#rt-revisit-close')?.addEventListener('click', close);
  backdrop.querySelector('#rt-revisit-cancel')?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);

  backdrop.querySelectorAll('.rt-revisit-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      selectedPreset = (chip as HTMLElement).dataset.purpose ?? null;
      backdrop.querySelectorAll('.rt-revisit-chip').forEach((c) => c.classList.toggle('active', c === chip));
      input().value = '';
      counter().textContent = '0/' + LODGING_REVISIT_MAXLEN;
    });
  });

  input().addEventListener('input', () => {
    if (input().value) {
      selectedPreset = null;
      backdrop.querySelectorAll('.rt-revisit-chip').forEach((c) => c.classList.remove('active'));
    }
    counter().textContent = input().value.length + '/' + LODGING_REVISIT_MAXLEN;
  });

  backdrop.querySelector('#rt-revisit-start')?.addEventListener('click', () => {
    const purpose = input().value.trim() || selectedPreset || LODGING_REVISIT_PRESETS[0].label;
    close();
    const p = makeRevisitPlace(lodging, purpose);
    placeById.set(p.id, p);
    pushHistory();
    appendStopBeforeEndAnchor(activeDay(), p.id);
    refreshAll(container, { refit: false });
    void syncPlan();
  });

  backdrop.dataset.transient = ''; // 화면이 바뀌면 닫는다(main.ts)
  document.body.appendChild(backdrop);
}

async function runDayDetail(container: HTMLElement): Promise<void> {
  if (dayDetailBusy) return;
  if (!canUseDayDetail()) return;
  if (!activeDestId) {
    window.alert('여행지를 먼저 선택해 주세요.');
    return;
  }
  const day = activeDay();
  const dayIndex = days.findIndex((d) => d.id === day.id);
  // 숙소/공항 앵커는 매일 자동으로 붙는 출발·도착점이라 "이 DAY에 담은 장소"에서는 제외하고 판단한다
  const stops = day.stopIds
    .map((id) => placeById.get(id))
    .filter((p): p is Place => !!p && !isAnyAnchor(p, dayIndex));
  if (stops.length === 0) {
    window.alert('이 DAY에 담은 장소가 없어요. 장소를 먼저 담아주세요.');
    return;
  }

  dayDetailBusy = true;
  renderRightPanel(container);

  try {
    const times = computeStopTimes(day, orderedStops(day).filter((p) => p.lat != null && p.lng != null), dayLegs(day));
    const timeByPlace = new Map<string, string>();
    orderedStops(day)
      .filter((p) => p.lat != null && p.lng != null)
      .forEach((p, i) => timeByPlace.set(p.id, times[i]));

    const result = await requestDayDetail({
      destinationId: activeDestId,
      destinationName: activeDestName || currentTrip?.name || '',
      dayIndex,
      dayLabel: day.label,
      date: dayDateLabel(dayIndex),
      currency: localCurrency() ?? '',
      headcount: currentTrip?.headcount ?? null,
      stops: stops.map((p) => toAiPlace(p, timeByPlace.get(p.id) ?? null)),
    });
    openDayDetailModal(day.label, result);
  } catch (e) {
    window.alert((e as Error).message);
  } finally {
    dayDetailBusy = false;
    renderRightPanel(container);
  }
}

/** DAY 세부 계획 결과 — 읽기 전용 참고 자료라 모달로 띄운다(동선 상태는 건드리지 않음) */
function openDayDetailModal(dayLabel: string, r: AiDayDetailResult): void {
  document.querySelector('.rt-ai-modal-backdrop')?.remove();

  const stopHtml = r.stops
    .map((s) => {
      const p = placeById.get(s.placeId);
      if (!p) return '';
      const meta = [
        s.stayMinutes ? '<span class="rt-ai-chip">체류 ' + fmtMin(s.stayMinutes) + '</span>' : '',
        s.costText ? '<span class="rt-ai-chip">' + escapeHtml(s.costText) + '</span>' : '',
      ].join('');
      const highlights = s.highlights.length
        ? '<ul class="rt-ai-list">' + s.highlights.map((h) => '<li>' + escapeHtml(h) + '</li>').join('') + '</ul>'
        : '';
      const tip = s.tip ? '<div class="rt-ai-tip">' + IC_SPARK + '<span>' + escapeHtml(s.tip) + '</span></div>' : '';
      return [
        '<div class="rt-ai-stop">',
        '  <div class="rt-ai-stop-head"><span class="rt-ai-stop-name">' + escapeHtml(p.name) + '</span>' + meta + '</div>',
        highlights,
        tip,
        '</div>',
      ].join('');
    })
    .join('');

  const extrasHtml = r.extras.length
    ? [
        '<div class="rt-ai-section-title">사이사이 추천</div>',
        '<div class="rt-ai-extras">',
        r.extras
          .map(
            (e) =>
              '<div class="rt-ai-extra">' +
              (e.time ? '<span class="rt-ai-extra-time">' + escapeHtml(e.time) + '</span>' : '') +
              '<div><div class="rt-ai-extra-title">' + escapeHtml(e.title) + '</div>' +
              (e.detail ? '<div class="rt-ai-extra-detail">' + escapeHtml(e.detail) + '</div>' : '') +
              '</div></div>'
          )
          .join(''),
        '</div>',
      ].join('')
    : '';

  const budgetHtml = r.budget.lines.length
    ? [
        '<div class="rt-ai-section-title">예상 예산 <span class="rt-ai-badge-est">추정</span></div>',
        '<div class="rt-ai-budget">',
        r.budget.lines
          .map(
            (l) =>
              '<div class="rt-ai-budget-row"><span>' + escapeHtml(l.label) + '</span><b>' + escapeHtml(l.amountText) + '</b></div>'
          )
          .join(''),
        r.budget.totalText
          ? '<div class="rt-ai-budget-row total"><span>합계</span><b>' + escapeHtml(r.budget.totalText) + '</b></div>'
          : '',
        '</div>',
      ].join('')
    : '';

  const cautionsHtml = r.cautions.length
    ? [
        '<div class="rt-ai-section-title">알아두면 좋은 점</div>',
        '<ul class="rt-ai-list">' + r.cautions.map((c) => '<li>' + escapeHtml(c) + '</li>').join('') + '</ul>',
      ].join('')
    : '';

  const backdrop = document.createElement('div');
  backdrop.className = 'rt-ai-modal-backdrop';
  backdrop.innerHTML = [
    '<div class="rt-ai-modal" role="dialog" aria-modal="true" aria-label="' + escapeHtml(dayLabel) + ' 세부 계획">',
    '  <div class="rt-ai-modal-head">',
    '    <div><div class="rt-ai-modal-eyebrow">AI 세부 계획 · 참고용</div>',
    '    <div class="rt-ai-modal-title">' + escapeHtml(dayLabel) + '</div></div>',
    '    <button type="button" class="rt-ai-modal-close" id="rt-ai-close" aria-label="닫기">✕</button>',
    '  </div>',
    '  <div class="rt-ai-modal-body">',
    r.overview ? '    <div class="rt-ai-overview">' + escapeHtml(r.overview) + '</div>' : '',
    stopHtml,
    extrasHtml,
    budgetHtml,
    cautionsHtml,
    // 원칙 3-1 — 체류시간·비용은 AI 추정치라는 걸 결과 안에서 분명히 밝힌다
    '    <div class="rt-ai-disclaimer">체류시간과 비용은 AI가 일반적인 수준으로 추정한 값이에요. 실제 요금·영업시간은 방문 전에 다시 확인해 주세요.</div>',
    '  </div>',
    '</div>',
  ].join('\n');

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };

  backdrop.querySelector('#rt-ai-close')?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  backdrop.dataset.transient = ''; // 화면이 바뀌면 닫는다(main.ts)
  document.body.appendChild(backdrop);
}

/**
 * AI가 방금 일정을 짠 직후 한 번 보여주는 안내. 무엇을 근거로 짰는지와 몇 곳이 빠졌는지를
 * 알려줘야 사용자가 결과를 그대로 믿지 않고 검토하게 된다(원칙 3-1).
 */
function aiPlanNoticeHtml(): string {
  if (!aiPlanNotice) return '';
  const n = aiPlanNotice;
  const skipped = n.skippedCount > 0 ? ' · 남은 장소 ' + n.skippedCount + '곳은 넣지 않았어요' : '';
  return [
    '<div class="rt-ai-notice">',
    '  <div class="rt-ai-notice-head">',
    '    <span class="rt-ai-notice-title">' + IC_SPARK + 'AI 추천 일정을 적용했어요</span>',
    '    <button type="button" class="rt-ai-notice-close" id="rt-ai-notice-close" aria-label="안내 닫기">✕</button>',
    '  </div>',
    '  <div class="rt-ai-notice-meta">' + n.usedCount + '곳 배치' + skipped + (n.cached ? ' · 저장된 추천' : '') + '</div>',
    n.notes ? '  <div class="rt-ai-notice-body">' + escapeHtml(n.notes) + '</div>' : '',
    '  <div class="rt-ai-notice-foot">모든 장소를 지역별로 Day에 나누고 식사 시간을 맞춘 <b>추천안</b>이에요. 직접 옮겨서 다듬어도 좋아요.</div>',
    // 기본 Ctrl+Z는 활성 DAY만 되돌리므로, 전체를 한 번에 되돌리는 수단을 따로 준다
    aiPlanUndo
      ? '  <button type="button" class="rt-ai-notice-undo" id="rt-ai-notice-undo">' + IC_UNDO + ' 적용 전으로 되돌리기</button>'
      : '',
    '</div>',
  ].join('');
}
/**
 * 정류지가 된 공항의 ✕ 버튼 — 일반 삭제와 달리 stopIds에서 빼는 것만으론 부족하다(안 지우면
 * ensureDayAnchors가 다음 렌더에서 바로 다시 채워 넣음). 원본 도착/출발 정보 자체를 지운다.
 * 입국/출국은 이제 여행 생성/편집에서 입력하므로(ROUTE엔 입력 칸이 없음), 여기서 지우면
 * 다시 넣으려면 여행 편집으로 가야 한다.
 */
function clearAirportAnchor(id: string, container: HTMLElement): void {
  const isArrival = id === arrivalAirportId();
  const isDeparture = id === departureAirportId();
  if (!isArrival && !isDeparture) return;

  pushHistory();
  days.forEach((d) => {
    d.stopIds = d.stopIds.filter((sid) => sid !== id);
    timeOverride.delete(timeKey(d.id, id));
    memoStore.delete(timeKey(d.id, id));
  });
  customDwellStore.delete(id);
  placeById.delete(id);

  if (isArrival) {
    activeDestArrivalAirport = null;
    activeDestArrivalTime = null;
    activeDestArrivalLat = null;
    activeDestArrivalLng = null;
    activeDestArrivalPhoto = null;
    activeDestArrivalRating = null;
    if (activeDestId) {
      void updateDestination(activeDestId, {
        arrival_airport: null, arrival_time: null, arrival_lat: null, arrival_lng: null,
        arrival_photo_url: null, arrival_rating: null,
      });
    }
  } else {
    activeDestDepartureAirport = null;
    activeDestDepartureTime = null;
    activeDestDepartureLat = null;
    activeDestDepartureLng = null;
    activeDestDeparturePhoto = null;
    activeDestDepartureRating = null;
    if (activeDestId) {
      void updateDestination(activeDestId, {
        departure_airport: null, departure_time: null, departure_lat: null, departure_lng: null,
        departure_photo_url: null, departure_rating: null,
      });
    }
  }
  refreshAll(container, { refit: true });
}

/* ── 우측 정보 패널 ── */
function renderRightPanel(container: HTMLElement): void {
  const el = container.querySelector('#rt-panel-inner') as HTMLElement;
  if (!el) return;
  const day = activeDay();
  const stops = orderedStops(day).filter((p) => p.lat != null && p.lng != null);
  const legs = dayLegs(day);
  const times = computeStopTimes(day, stops, legs);
  const s = computeDaySummary(day);
  const totalKm = legs.reduce((sum, l) => sum + l.km, 0);
  const dayIndex = days.findIndex((d) => d.id === day.id);
  // 원화 보기에 필요한 환율 — 요금이 있는 구간의 통화마다 한 번씩(이미 있으면 건너뜀)
  if (showCostInKRW) {
    for (const l of legs) if (l.cost) ensureKrwRate(l.cost.currency);
  }
  const dColor = dayColorFor(Math.max(0, dayIndex));

  const rows: string[] = [];
  // 지도 마커(drawRouteOnMap)도 똑같은 stopRoleColor를 쓰므로 색이 항상 서로 맞는다.
  // "숙소 들르기" 재방문 스탑은 번호를 매기지 않으므로, 그 스탑은 건너뛰고 다음 정식
  // 정류지가 번호를 이어받도록 별도 카운터(displayNum)로 매긴다(배열 인덱스 i와 분리).
  let displayNum = 0;
  stops.forEach((p, i) => {
    const isBasecamp = isBasecampPlace(p, dayIndex);
    const isAirport = isAirportAnchorPlace(p);
    const isAnchor = isBasecamp || isAirport; // 삭제는 금지하되, 순서는 자유롭게 바꿀 수 있음
    const revisitPurpose = lodgingRevisitPurpose.get(p.id) ?? null;
    const role = stopRole(i, stops.length);
    // 식사 시간대에 도착하는 식당·카페는 "장소 미정 식사"와 똑같은 카드(끼니 색 배경·채운 원·식사 아이콘)로 —
    // 번호는 숙소 들르기·식사 자리처럼 매기지 않고 다음 장소가 이어받는다
    const autoPurpose = revisitPurpose ? null : autoMealPurpose(role, detectMealSlot(p, hhmmToMin(times[i])));
    const stylePurpose = revisitPurpose ?? autoPurpose;
    if (!stylePurpose) displayNum += 1;
    const memo = memoStore.get(timeKey(day.id, p.id)) ?? '';
    const highlighted = p.id === highlightedPlaceId;
    // 목적 스탑(숙소 들르기·식사·카페 등)은 종류별 색 — 지도 마커·TIMELINE·휴대폰과 같은 purposeTone 기준
    const cardColor = stylePurpose ? purposeColor(stylePurpose) : stopRoleColor(role);
    // 지도 마커와 같은 모양 — 출발·도착·목적 스탑은 색을 채운 원 + 흰 글자, 중간 경유지는 흰 원 + 색 테두리·숫자
    const badgeStyle = stylePurpose || role !== 'mid'
      ? 'background:' + cardColor + ';color:#FFFFFF'
      : 'background:#FFFFFF;color:' + cardColor + ';box-shadow:inset 0 0 0 2px ' + cardColor;

    const manualTime = timeOverride.has(timeKey(day.id, p.id));
    // 예상 체류시간(참고용 추정치) 대신, 그 시각에 실제로 도착하는 시각(HH:MM)을 보여준다 —
    // computeStopTimes가 앞선 정류지들의 체류·이동시간을 누적해 이미 계산해둔 값이라
    // 공항이든 숙소든 일반 방문지든 전부 같은 방식으로 편집 가능한 시각 입력으로 통일한다.
    const timeOrDwellHtml =
      '  <input type="text" class="rt-panel-time' + (manualTime ? ' is-manual' : '') + '" value="' + times[i] + '"' +
      ' data-place-id="' + p.id + '" inputmode="numeric" maxlength="5" spellcheck="false"' +
      ' aria-label="' + escapeHtml(p.name) + ' 도착 시각 (24시간 HH:MM)" />';
    rows.push(
      [
        // 앵커(숙소/공항)도 이제 순서를 자유롭게 바꿀 수 있다 — draggable="false"였던 고정을 풂.
        // "순서 정리" 버튼(optimizedOrder)을 누르면 그때만 다시 양 끝으로 고정된다.
        '<div class="rt-panel-stop' + (highlighted ? ' rt-highlighted' : '') + (stylePurpose ? ' rt-panel-stop-revisit' : '') +
          '"' + (stylePurpose ? ' style="' + purposeRowVars(stylePurpose) + '"' : '') +
          ' draggable="true" data-place-id="' + p.id + '" title="드래그해서 순서 바꾸기">',
        '  <span class="rt-panel-badge" style="' + badgeStyle + '">' + (stylePurpose ? purposeMapIcon(stylePurpose) : displayNum) + '</span>',
        '  <div class="rt-panel-name-col"><div class="rt-panel-name">' + escapeHtml(p.name) + '</div><div class="rt-panel-sub">' +
          escapeHtml(revisitPurpose ? purposeLabel(revisitPurpose) ?? '잠깐 들르기 · ' + revisitPurpose : p.category || (isBasecamp ? '숙소' : '')) + '</div></div>',
        timeOrDwellHtml,
        !isAnchor
          ? '  <button type="button" class="rt-panel-remove" data-place-id="' + p.id + '" title="동선에서 빼기" aria-label="' + escapeHtml(p.name) + ' 동선에서 빼기">✕</button>'
          : isAirport
          ? '  <button type="button" class="rt-panel-remove" data-place-id="' + p.id + '" data-clear-airport="true" title="공항 정보 지우기" aria-label="' + escapeHtml(p.name) + ' 공항 정보 지우기">✕</button>'
          : '  <span class="rt-panel-remove-spacer"></span>',
        '  <div class="rt-panel-memo-row">',
        '    <input type="text" class="rt-panel-memo" placeholder="메모 추가" value="' + escapeHtml(memo) + '" data-place-id="' + p.id + '" aria-label="' + escapeHtml(p.name) + ' 메모" />',
        '    <span class="rt-panel-memo-icon">' + IC_NOTE + '</span>',
        '  </div>',
        '</div>',
      ].join('')
    );

    if (i < legs.length) {
      const leg = legs[i];
      const key = legKey(p.id, stops[i + 1].id);
      // 지도에서 장소를 클릭하면 그 장소로 "들어오는" 구간만 강조되는 것과 같은 기준으로 맞춘다.
      const selected = highlightedPlaceId === stops[i + 1].id;
      const manual = legModeOverride.has(key);
      const extra = legExtraText(leg);
      rows.push(
        [
          '<div class="rt-panel-connector ' + modeColorClass(leg.mode) + (selected ? ' rt-highlighted' : '') + '" data-leg-key="' + key + '"' +
            ' role="button" tabindex="0" title="교통수단 툴에서 눌러 이동수단 변경">',
          '  <span class="rt-panel-connector-icon">' + modeIcon(leg.mode) + '</span>',
          '  <span class="rt-panel-connector-label">' + modeLabel(leg.mode) + ' ' + fmtMin(leg.min) + ' <b>·</b> ' + extra + '</span>',
          !leg.real ? '  <span class="rt-panel-connector-est" title="실제 경로를 못 받아 직선거리로 추정한 값이에요">추정</span>' : '',
          manual ? '  <span class="rt-panel-connector-manual" title="직접 지정한 이동수단"></span>' : '',
          '</div>',
        ].join('')
      );
    }
  });

  el.innerHTML = [
    '<div class="rt-panel-header">',
    '  <span class="rt-panel-dot" style="background:' + dColor + '"></span>',
    '  <span class="rt-panel-daylabel">' + escapeHtml(day.label) + '</span>',
    '  <span class="rt-panel-daydate">' + dayDateLabel(dayIndex) + '</span>',
    '  <button type="button" class="rt-panel-more" id="rt-panel-more" aria-label="이 DAY 메뉴">' + IC_DOTS + '</button>',
    '</div>',
    aiPlanNoticeHtml(),
    // 예전엔 여기가 공항 정보 입력 칸이었는데, 입국/출국은 이제 여행 생성/편집에서 미리
    // 받으므로(trips/trip-create.ts, trips/trip-edit.ts) 이 칸은 필요 없어졌고, 그 대신
    // 여러 DAY를 한 번에 바꾸는 "AI 일정 짜기"를 DAY 진입 직후 바로 보이는 자리로 옮겼다.
    '<button type="button" class="rt-ai-plan-btn rt-ai-plan-btn-panel" id="rt-ai-plan"' +
      (aiPlanBusy ? ' disabled' : '') +
      ' title="Brainstorm에 담은 장소들을 영업시간·인기 동선·이동 효율 순으로 DAY별 일정으로 배분해요">' +
      (aiPlanBusy
        ? '<span class="rt-ai-spinner"></span><span>' + escapeHtml(aiPlanProgressLabel ?? '일정 짜는 중…') + '</span>'
        : IC_SPARK + '<span>AI 일정 짜기</span>') +
      '</button>',
    '<div class="rt-panel-list" id="rt-panel-list" data-tour="route-plan">',
    stops.length
      // 숙소/공항 앵커만 있고 그 사이에 담은 곳이 없어도(예: 공항→숙소만 있는 여유로운 날,
      // 하루 종일 숙소에서 쉬는 날) 그 자체로 완결된 하루라 "아직 안 담았다"는 안내를 덧붙이지
      // 않는다 — 일부러 비워둔 걸 미완성처럼 취급하지 않기 위해.
      ? rows.join('') + returnToLodgingHtml(day, dayIndex, stops)
      : [
          '<div class="rt-panel-empty">',
          '  <span class="rt-panel-empty-icon">' + IC_ROUTEPATH + '</span>',
          '  <div class="rt-panel-empty-title">아직 숙소가 확정되지 않았어요</div>',
          '  <div class="rt-panel-empty-hint">숙소를 먼저 정하면<br>이 DAY의 동선을 시작할 수 있어요.</div>',
          '</div>',
        ].join(''),
    '</div>',
    // 이동시간·교통비 요약 ~ 세부 계획 버튼까지 한 박스 — 맨 위 가운데 손잡이로 접으면 일정 목록이 더 길게 보인다
    '<div class="rt-panel-foot' + (panelFootCollapsed ? ' is-collapsed' : '') + '" id="rt-panel-foot">',
    '  <button type="button" class="rt-panel-foot-toggle" id="rt-panel-foot-toggle" aria-expanded="' + !panelFootCollapsed + '"' +
      ' title="' + (panelFootCollapsed ? '요약·버튼 펼치기' : '요약·버튼 접기') + '" aria-label="요약·버튼 접기/펼치기">' +
      IC_CHEVRON + '</button>',
    '  <div class="rt-panel-foot-body">',
    '<div class="rt-panel-summary">',
    '  <div class="rt-panel-summary-item"><div class="rt-panel-summary-label">총 이동시간</div><div class="rt-panel-summary-value">' + fmtMin(s.totalMin) + '</div></div>',
    '  <div class="rt-panel-summary-item"><div class="rt-panel-summary-label">총 이동거리</div><div class="rt-panel-summary-value">' + totalKm.toFixed(1) + 'km</div></div>',
    '  <div class="rt-panel-summary-item">' +
      '<div class="rt-panel-summary-label">예상 교통비' +
      '<button type="button" class="rt-cost-toggle' + (showCostInKRW ? ' active' : '') + '" id="rt-cost-toggle"' +
      ' title="' + (showCostInKRW ? '현지 통화(' + (s.cost?.currency ?? '현지') + ')로 보기' : '원화로 보기') + '" aria-pressed="' + showCostInKRW + '">₩</button>' +
      '</div>' +
      '<div class="rt-panel-summary-value">' + escapeHtml(fmtCostTotal(s.cost)) + '</div></div>',
    '</div>',
    // 원칙 3-1 — 실측/추정을 섞어 쓰므로 어느 쪽인지 반드시 구분해 표기
    '<div class="rt-panel-estimate-note">' + estimateNoteHtml(legs) + '</div>',
    '<div class="rt-panel-actions" data-tour="route-refine">',
    '  <button type="button" class="rt-panel-action" id="rt-panel-add-revisit"' +
      (basecampForDay(dayIndex) ? '' : ' disabled') +
      ' title="낮에 숙소에 짐을 두거나 쉬러 잠깐 들르는 것처럼, 하루 중간에 숙소로 돌아오는 지점을 추가해요">' +
      IC_LODGING + ' 숙소 들르기</button>',
    '  <button type="button" class="rt-panel-action" id="rt-panel-add-free"' +
      ' title="식사·카페처럼 장소를 정하지 않은 일정을 하루 중간에 끼워 넣어요">' +
      IC_COFFEE + ' 식사·카페 넣기</button>',
    '  <button type="button" class="rt-panel-action primary" id="rt-panel-optimize"' + (s.visitCount < 2 ? ' disabled' : '') +
      ' title="' + (s.visitCount < 2 ? '장소가 2곳 이상일 때 정렬할 수 있어요' : '가까운 순서로 다시 정렬해요') + '">' + IC_SPARK + ' 순서 정리</button>',
    '</div>',
    // 이 DAY 하나에 대한 심화 기능이라 DAY 단위 액션(장소 추가/순서 정리) 바로 아래에 둔다.
    '<button type="button" class="rt-panel-detail" id="rt-panel-daydetail"' +
      (s.visitCount === 0 || dayDetailBusy ? ' disabled' : '') +
      ' title="이 DAY의 동선을 보고 장소별 추천 체류시간·팁·예상 예산을 정리해요">' +
      (dayDetailBusy
        ? '<span class="rt-ai-spinner"></span><span>세부 계획 만드는 중…</span>'
        : IC_NOTE + '<span>이 DAY 세부 계획</span>') +
      '</button>',
    '  </div>',
    '</div>',
  ].join('\n');

  bindRightPanelEvents(container, el);
  updateUndoRedoState(container);
}

/** 하루가 숙소(또는 공항)로 끝나지 않으면 목록 맨 아래에 "숙소로 돌아가기"를 한 번에 넣는 줄 —
 * 숙소에서 출발한 날은 같은 숙소를 또 담을 수 없어서(같은 id), 합성 정류지(RETURN_PURPOSE)로 넣는다 */
function returnToLodgingHtml(day: RouteDay, dayIndex: number, stops: Place[]): string {
  const last = stops[stops.length - 1];
  if (!last || stops.length < 2 || !basecampForDay(dayIndex)) return '';
  if (isAnyAnchor(last, dayIndex) || lodgingRevisitPurpose.get(last.id) === RETURN_PURPOSE) return '';
  const hasVisit = stops.some((p) => !isAnyAnchor(p, dayIndex) && !lodgingRevisitPurpose.has(p.id));
  if (!hasVisit) return '';
  return '<button type="button" class="rt-panel-return" id="rt-panel-add-return" title="마지막 일정 뒤에 숙소로 돌아가는 정류지를 넣어요">' +
    IC_LODGING + '<span>숙소로 돌아가며 마무리</span><span class="rt-panel-return-plus">+</span></button>';
}

function addReturnToLodging(container: HTMLElement): void {
  const day = activeDay();
  const dayIndex = days.findIndex((d) => d.id === day.id);
  const lodging = basecampForDay(dayIndex);
  if (!lodging) return;
  pushHistory();
  const r = makeRevisitPlace(lodging, RETURN_PURPOSE);
  placeById.set(r.id, r);
  day.stopIds.push(r.id);
  refreshAll(container, { refit: false });
  void syncPlan();
}

const PANEL_FOOT_KEY = 'rt-panel-foot-collapsed';
let panelFootCollapsed = (() => {
  try { return localStorage.getItem(PANEL_FOOT_KEY) === '1'; } catch { return false; }
})();

function bindRightPanelEvents(container: HTMLElement, el: HTMLElement): void {
  el.querySelector('#rt-panel-foot-toggle')?.addEventListener('click', (e) => {
    panelFootCollapsed = !panelFootCollapsed;
    try { localStorage.setItem(PANEL_FOOT_KEY, panelFootCollapsed ? '1' : '0'); } catch { /* 저장 못 해도 이번 화면에선 접힌다 */ }
    const btn = e.currentTarget as HTMLElement;
    el.querySelector('#rt-panel-foot')?.classList.toggle('is-collapsed', panelFootCollapsed);
    btn.setAttribute('aria-expanded', String(!panelFootCollapsed));
    btn.title = panelFootCollapsed ? '요약·버튼 펼치기' : '요약·버튼 접기';
  });
  el.querySelector('#rt-panel-add-return')?.addEventListener('click', () => addReturnToLodging(container));
  el.querySelector('#rt-ai-plan')?.addEventListener('click', () => openAiPlanNotesModal(container));
  el.querySelector('#rt-legs-real-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    void loadRealLegsForActiveDay(container, true);
  });
  el.querySelectorAll('.rt-panel-remove').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = (btn as HTMLElement).dataset.placeId!;
      const clearAirport = (btn as HTMLElement).dataset.clearAirport === 'true';
      if (clearAirport) {
        // 일반 정류지 삭제가 아니라 "공항 정보 자체를 지우기" — 안 지우면 ensureDayAnchors가
        // 다음 렌더에서 바로 다시 채워 넣으므로, 원본 도착/출발 정보부터 비워야 한다.
        clearAirportAnchor(id, container);
        return;
      }
      pushHistory();
      removeStop(id);
      if (highlightedPlaceId === id) highlightedPlaceId = null;
      refreshAll(container, { refit: false });
    });
  });

  el.querySelectorAll('.rt-panel-time').forEach((input) => {
    const commit = () => {
      const id = (input as HTMLElement).dataset.placeId!;
      const parsed = parseTimeInput((input as HTMLInputElement).value);
      if (parsed) timeOverride.set(timeKey(activeDay().id, id), parsed);
      // 형식이 잘못됐으면 조용히 되돌림(재렌더가 계산값으로 복구)
      renderRightPanel(container);
      // 시각만 바꿔도 저장한다 — renderRightPanel은 저장을 예약하지 않는다
      scheduleSave();
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter') { ke.preventDefault(); (input as HTMLInputElement).blur(); }
    });
    input.addEventListener('click', (e) => e.stopPropagation());
  });

  el.querySelectorAll('.rt-panel-memo').forEach((input) => {
    input.addEventListener('input', (e) => {
      const id = (input as HTMLElement).dataset.placeId!;
      memoStore.set(timeKey(activeDay().id, id), (e.target as HTMLInputElement).value);
      scheduleSave(); // 재렌더 없이 값만 바뀌므로 여기서 직접 저장 예약
    });
    // Enter로 메모를 마무리한다 — 입력칸을 빠져나오고, 저장 예약(0.6초)을 기다리지 않고 바로 저장한다.
    // 한글처럼 조합 중(isComposing)인 Enter는 마지막 글자를 확정하는 키라 건드리지 않는다.
    input.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key !== 'Enter' || ke.isComposing || ke.keyCode === 229) return;
      ke.preventDefault();
      (input as HTMLInputElement).blur();
    });
    // 포커스가 나가는 모든 경우(Enter·다른 곳 클릭·Tab)에 대기 중인 저장을 바로 확정한다
    input.addEventListener('blur', () => flushPendingSave());
    input.addEventListener('click', (e) => e.stopPropagation());
  });

  el.querySelectorAll('.rt-panel-connector').forEach((row) => {
    const fire = () => {
      const key = (row as HTMLElement).dataset.legKey!;
      const [fromId, toId] = key.split('>');
      handleLegClick(fromId, toId, row as HTMLElement);
    };
    row.addEventListener('click', fire);
    row.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' || ke.key === ' ') { ke.preventDefault(); fire(); }
    });
  });

  el.querySelectorAll('.rt-panel-stop').forEach((card) => {
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('input, button')) return;
      const id = (card as HTMLElement).dataset.placeId!;
      highlightedPlaceId = highlightedPlaceId === id ? null : id;
      // 선택할 때만 그 핀으로 지도를 옮긴다(선택 해제 땐 보던 화면 그대로)
      if (highlightedPlaceId) focusPlaceOnMap(id);
      drawRouteOnMap(false);
      renderRightPanel(container);
    });
    // 타임라인 ↔ 지도 연결감: 카드에 올리면 지도의 해당 핀·구간만 살짝 밝아진다.
    // 선택(클릭) 상태는 건드리지 않는 "일시적 미리보기"라, 마우스를 떼면 원래대로 돌아온다.
    card.addEventListener('mouseenter', () => {
      const id = (card as HTMLElement).dataset.placeId!;
      if (highlightedPlaceId || hoveredPlaceId === id) return; // 클릭 선택이 있으면 그게 우선
      hoveredPlaceId = id;
      drawRouteOnMap(false);
    });
    card.addEventListener('mouseleave', () => {
      if (!hoveredPlaceId) return;
      hoveredPlaceId = null;
      drawRouteOnMap(false);
    });
  });

  bindDragReorder(container, el);
  bindTouchReorder(container, el);

  el.querySelector('#rt-panel-more')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePanelMenu(container, el.querySelector('.rt-panel-header') as HTMLElement);
  });
  el.querySelector('#rt-cost-toggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    showCostInKRW = !showCostInKRW;
    renderRightPanel(container);
  });
  el.querySelector('#rt-panel-add-revisit')?.addEventListener('click', () => openLodgingRevisitModal(container));
  el.querySelector('#rt-panel-add-free')?.addEventListener('click', () => openFreeStopModal(container));
  el.querySelector('#rt-panel-daydetail')?.addEventListener('click', () => void runDayDetail(container));
  el.querySelector('#rt-ai-notice-close')?.addEventListener('click', () => {
    aiPlanNotice = null;
    aiPlanUndo = null; // 배너를 닫으면 되돌리기 기회도 끝난다(상태를 오래 붙들고 있지 않도록)
    renderRightPanel(container);
  });
  el.querySelector('#rt-ai-notice-undo')?.addEventListener('click', () => void undoAiRoutePlan(container));
  el.querySelector('#rt-panel-optimize')?.addEventListener('click', () => {
    const day = activeDay();
    const opt = optimizedOrder(day);
    pushHistory();
    day.stopIds = opt.order;
    refreshAll(container, { refit: true });
  });
}

function bindDragReorder(container: HTMLElement, el: HTMLElement): void {
  let dragStopId: string | null = null;

  el.querySelectorAll('.rt-panel-stop[draggable="true"]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      dragStopId = (card as HTMLElement).dataset.placeId!;
      (card as HTMLElement).classList.add('dragging');
      (e as DragEvent).dataTransfer?.setData('text/plain', dragStopId);
    });
    card.addEventListener('dragend', () => {
      (card as HTMLElement).classList.remove('dragging');
      el.querySelectorAll('.drag-over').forEach((c) => c.classList.remove('drag-over'));
    });
  });

  // 목록이 패널보다 길면 안에서 스크롤된다 — 끌어서 위·아래 가장자리에 가면 자동으로 스크롤해 먼 곳으로도 옮길 수 있게
  const scroller = el.querySelector('#rt-panel-list') as HTMLElement | null;
  el.querySelectorAll('.rt-panel-stop').forEach((card) => {
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      card.classList.add('drag-over');
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const y = (e as DragEvent).clientY;
        if (y < r.top + 48) scroller.scrollTop -= 14;
        else if (y > r.bottom - 48) scroller.scrollTop += 14;
      }
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      const targetId = (card as HTMLElement).dataset.placeId!;
      if (!dragStopId || dragStopId === targetId) { dragStopId = null; return; }
      pushHistory();
      const day = activeDay();
      const dragged = dragStopId;
      day.stopIds = day.stopIds.filter((id) => id !== dragged);
      // 숙소/공항 앵커도 이제 stopIds 안의 평범한 항목이라(자유 재배치 가능),
      // 어디에 있든 그 위치를 그대로 찾아서 앞에 꽂으면 된다 — 별도 특수 처리 불필요.
      const idx = day.stopIds.indexOf(targetId);
      day.stopIds.splice(idx === -1 ? day.stopIds.length : idx, 0, dragged);
      dragStopId = null;
      refreshAll(container, { refit: false });
    });
  });
}

/**
 * 폰에서는 HTML5 끌어 놓기가 동작하지 않는다 — 카드를 길게 눌러(0.45초) 위아래로 끌어 순서를
 * 바꾼다(Companion과 같은 제스처, mobile/reorder.ts). 결과는 PC 드롭과 같은 규칙으로 stopIds에 반영.
 */
function bindTouchReorder(container: HTMLElement, el: HTMLElement): void {
  routeReorderUnbind?.();
  routeReorderUnbind = null;
  const list = el.querySelector('#rt-panel-list') as HTMLElement | null;
  if (!list || !isRouteMobile()) return;
  // 안드로이드 크롬은 draggable 요소를 길게 누르면 브라우저 자체 끌기를 시작한다 — 폰에선 끈다
  list.querySelectorAll('.rt-panel-stop[draggable="true"]').forEach((c) => c.setAttribute('draggable', 'false'));
  const scroller = (container.closest('.ws-content-body') as HTMLElement | null) ?? (document.scrollingElement as HTMLElement);
  routeReorderUnbind = bindLongPressReorder({
    thread: list,
    scroller,
    rowSelector: '.rt-panel-stop',
    ignoreSelector: 'input, button, a, textarea, select',
    canStart: () => true,
    onStart: () => {},
    onEnd: () => {},
    onDrop: (from, to) => {
      const ids = Array.from(list.querySelectorAll<HTMLElement>('.rt-panel-stop')).map((c) => c.dataset.placeId!);
      const dragged = ids[from];
      const rest = ids.filter((_, i) => i !== from);
      const before = to < rest.length ? rest[to] : null;
      if (!dragged) return;
      pushHistory();
      const day = activeDay();
      day.stopIds = day.stopIds.filter((id) => id !== dragged);
      const idx = before ? day.stopIds.indexOf(before) : -1;
      day.stopIds.splice(idx === -1 ? day.stopIds.length : idx, 0, dragged);
      refreshAll(container, { refit: false });
    },
  });
}

function togglePanelMenu(container: HTMLElement, headerEl: HTMLElement): void {
  const existing = headerEl.querySelector('.rt-panel-menu');
  if (existing) { existing.remove(); return; }
  const menu = document.createElement('div');
  menu.className = 'rt-panel-menu';
  menu.innerHTML = '<button type="button" id="rt-panel-clear">이 DAY 초기화</button>';
  headerEl.appendChild(menu);
  menu.querySelector('#rt-panel-clear')?.addEventListener('click', () => {
    pushHistory();
    activeDay().stopIds = [];
    menu.remove();
    refreshAll(container, { refit: true });
  });
  const dismiss = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node) && !(e.target as HTMLElement).closest('#rt-panel-more')) {
      menu.remove();
      document.removeEventListener('mousedown', dismiss);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
}

/* ── 전체 갱신 (지도 제외 UI + 지도 오버레이 재드로우) ── */
function refreshAll(container: HTMLElement, opts: { refit: boolean } = { refit: true }): void {
  renderDayTabs(container);
  renderLeftPanel(container);
  renderRightPanel(container);
  drawRouteOnMap(opts.refit);
  // 변경이 실제로 있을 때만 저장된다(지문 비교). 실제 경로는 여기서 자동으로 다시 불러오지
  // 않는다 — 장소를 추가/재배열할 때마다 Route Matrix API를 부르면 비용이 커지므로, 새로
  // 생긴 구간은 "실제 경로 보기"를 다시 눌러야 실측으로 채워진다(estimateNoteHtml 참고).
  scheduleSave();
}

/* ══════════════════ 지도 ══════════════════ */

/**
 * 지도 색 — 경로선·출발/도착 핀·경유지 원은 ROUTE·TIMELINE·휴대폰 지도가 같이 쓰는
 * utils/routeMapStyle.ts가 기준이다. 여기엔 ROUTE에만 있는 요소(후보 핀·검색 결과 등)의 색만 둔다.
 */
// 클릭 리플·후보 선택 강조처럼 "동선 밖" 요소에 쓰는 옅은 블루
const AERO_BLUE = '#79BEFC';
const CANDIDATE_BLUE = '#B1D8FD';
const CANDIDATE_ICON = '#2C64AE';
// 이미 다른 DAY에 담은 장소 — 회색 핀 + 체크 배지로 "담았던 곳"임을 알린다(주변 검색·후보 핀 공통)
const ADDED_PIN = '#CBD2DC';
const ADDED_ICON = '#5B6575';
const ADDED_BADGE = '#475569';

/** 이 장소를 담은 다른 DAY의 번호(1부터). 지금 보는 DAY에 이미 있거나 어디에도 없으면 null */
function otherDayNumberOf(placeId: string): number | null {
  const cur = activeDay();
  if (cur.stopIds.includes(placeId)) return null;
  const i = days.findIndex((d) => d.id !== cur.id && d.stopIds.includes(placeId));
  return i >= 0 ? i + 1 : null;
}

/** 핀 머리 오른쪽 위에 다는 작은 체크 배지 */
function addedBadgeSvg(cx: number, cy: number, r: number): string {
  const bx = cx + r * 0.78;
  const by = cy - r * 0.78;
  const br = r * 0.46;
  const k = br * 0.5;
  return '<circle cx="' + bx + '" cy="' + by + '" r="' + br + '" fill="' + ADDED_BADGE + '" stroke="#FFFFFF" stroke-width="1.5"/>' +
    '<path d="M' + (bx - k * 0.9) + ' ' + by + ' L' + (bx - k * 0.2) + ' ' + (by + k * 0.7) + ' L' + (bx + k) + ' ' + (by - k * 0.7) +
    '" fill="none" stroke="#FFFFFF" stroke-width="' + Math.max(1.4, br * 0.28) + '" stroke-linecap="round" stroke-linejoin="round"/>';
}
// "다음 장소"를 가리킬 때 쓰는 강조색 — 짙은 남색. 처음 시도한 값(#0B0F5C)이 남색보다
// 검정에 가까워 보인다는 피드백으로, 이 앱 전체에서 이미 쓰는 네이비(--rt-navy)로 교체.
const ROUTE_NEXT = '#0B2A5C';
/** 동선 밖 핀(후보·검색 결과) 크기 배율 — 정류지 핀보다 덜 눈에 띄되 알아볼 만하게 */
const OTHER_PIN_SCALE = 1.3;

async function initMap(container: HTMLElement): Promise<void> {
  const mapEl = container.querySelector('#rt-map') as HTMLElement;
  if (!mapEl) return;
  try {
    await loadGoogleMapsScript();
  } catch {
    mapEl.innerHTML = '<div class="rt-map-error">' + IC_ALERT + '<div>지도를 불러오지 못했어요.<br>네트워크 상태를 확인한 뒤 새로고침해 주세요.</div></div>';
    return;
  }
  const g = (window as any).google;
  if (!g?.maps) return;

  const initialBasecamp = basecampForDay(Math.max(0, days.findIndex((d) => d.id === activeDayId)));
  const center = initialBasecamp && initialBasecamp.lat != null
    ? { lat: initialBasecamp.lat, lng: initialBasecamp.lng! }
    : { lat: 13.74, lng: 100.53 };
  mapInstance = new g.maps.Map(mapEl, {
    center,
    zoom: 13,
    gestureHandling: 'greedy',
    isFractionalZoomEnabled: true,
    styles: MAP_STYLE_LIGHT,
    clickableIcons: false,
    // 확대/축소는 마우스 휠·드래그(gestureHandling:'greedy')로 충분해 버튼은 아예 뺀다.
    zoomControl: false,
    // 구글 기본 지도/위성 버튼은 이 디자인 톤과 안 어울려서 끄고, 같은 자리에 커스텀 버튼을 넣는다.
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
    rotateControl: false,
  });

  addMapTypeToggle(g, mapInstance);
  addStopInfoPanel(g, mapInstance);

  // 영역 검색 — IDEAS와 같은 모듈이라 하루 횟수·요금제·사용 기록을 함께 쓴다. 담으면 지금 DAY에 들어간다.
  // PC는 상단 도구 줄, 폰은 **지도 왼쪽 아래**에 띄운다 — 폰 도구 줄은 이미 꽉 찼고, 지도 왼쪽 위는 장소 검색 패널 자리다.
  // 결과·상세는 폰 폭이면 지도 위 바닥 시트(areaSearch가 정한다).
  routeArea?.destroy();
  routeArea = null;
  let areaSlot = container.querySelector('#rt-tool-area') as HTMLElement | null;
  if (isRouteMobile()) {
    const float = document.createElement('div');
    float.className = 'bd-map-tools bd-map-tools-float rt-map-tools-float';
    float.innerHTML = '<span class="bd-tool-slot" id="rt-tool-area-touch"></span>';
    mapInstance.getDiv().appendChild(float);
    areaSlot = float.querySelector('#rt-tool-area-touch');
  }
  if (areaSlot) {
    routeArea = mountAreaSearch({
      g,
      map: mapInstance,
      toolsEl: areaSlot,
      panelHost: container.querySelector('#rt-area-host') as HTMLElement | null,
      isPenActive: () => adhocMode,
      onAdd: (p) => addExploreToDay(p, container),
      // "지도에 직접 추가" 대기 중이었다면 끈다 — 둘 다 지도 누르기를 기다린다
      onArm: () => { if (adhocMode && rtContainer) setAdhocMode(rtContainer, false); },
    });
  }

  // 지도 빈 곳 클릭 = 장소 카드/강조 해제 (원칙 3-3 명시적 해제 수단)
  mapInstance.addListener('click', () => {
    if (placeCardOverlay) { closePlaceCard(); return; }
    if (highlightedPlaceId) {
      highlightedPlaceId = null;
      searchResultPlaces = []; // 이 근처 검색 핀은 특정 장소의 정보 패널에 딸린 임시 상태
      drawRouteOnMap(false);
      renderRightPanel(container);
    }
  });

  mapInstance.addListener('click', (e: any) => {
    if (!adhocMode || !e.latLng || !rtContainer) return;
    const name = window.prompt('이 위치에 추가할 장소 이름을 입력하세요');
    setAdhocMode(rtContainer, false);
    if (!name || !name.trim()) return;
    const p = makeAdhocPlace(name.trim(), e.latLng.lat(), e.latLng.lng());
    placeById.set(p.id, p);
    candidatePlaces.push(p);
    pushHistory();
    appendStopBeforeEndAnchor(activeDay(), p.id);
    refreshAll(rtContainer, { refit: true });
    // scheduleSave의 600ms 디바운스를 기다리다 새로고침하면 유실될 수 있어 바로 저장을 확정한다.
    void syncPlan();
  });

  // 축소할수록 번호 핀이 상대적으로 너무 커 보이는 문제 — 줌 레벨에 따라 핀 크기를 다시 계산.
  // 스크롤 줌 중엔 zoom_changed가 매우 자주 발생하므로 프레임당 한 번만 다시 그린다.
  mapInstance.addListener('zoom_changed', () => {
    if (zoomRedrawHandle != null) return;
    zoomRedrawHandle = window.requestAnimationFrame(() => {
      zoomRedrawHandle = null;
      drawRouteOnMap(false);
    });
  });

  drawRouteOnMap(true);

  resizeHandler = () => resizeMap();
  window.addEventListener('resize', resizeHandler);
}

/**
 * 구글 기본 "지도/위성" 버튼(딱딱한 회색 UI)을 끄고, 상단 아이콘 버튼(.rt-iconbtn)과 같은
 * 언어(글래스 배경 + 네이비 active 필)로 만든 커스텀 세그먼트 버튼을 그 자리에 넣는다.
 */
function addMapTypeToggle(g: any, map: any): void {
  const wrap = document.createElement('div');
  wrap.className = 'rt-maptype-control';
  wrap.innerHTML =
    '<button type="button" class="rt-maptype-btn active" data-type="roadmap">지도</button>' +
    '<button type="button" class="rt-maptype-btn" data-type="hybrid">위성</button>';
  wrap.querySelectorAll('.rt-maptype-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = (btn as HTMLElement).dataset.type!;
      map.setMapTypeId(type);
      wrap.querySelectorAll('.rt-maptype-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  map.controls[g.maps.ControlPosition.RIGHT_TOP].push(wrap);
}

/**
 * 확정된(동선에 담긴) 장소를 클릭했을 때의 정보 안내 — 장소 사진/이름/평점/카테고리와,
 * 그 장소로 들어오고 나가는 두 구간의 이동시간/비용을 한 번에 보여준다. 지도 위 특정 지점에
 * 얹지 않고 우상단(지도/위성 버튼 아래)에 반투명 패널로 고정하고 내용만 바꿔 끼운다.
 */
function addStopInfoPanel(g: any, map: any): void {
  const wrap = document.createElement('div');
  wrap.className = 'rt-stopinfo';
  wrap.style.display = 'none';
  map.controls[g.maps.ControlPosition.RIGHT_TOP].push(wrap);
  stopInfoPanelEl = wrap;
}

function resizeMap(): void {
  const g = (window as any).google;
  if (!g?.maps || !mapInstance) return;
  g.maps.event.trigger(mapInstance, 'resize');
  fitRouteBounds();
}

function clearMapOverlays(): void {
  mapMarkers.forEach((m) => m.setMap(null));
  mapMarkers = [];
  routePolylines.forEach((l) => l.setMap(null));
  routePolylines = [];
}

/** 마커(숙소+후보) + 순서 폴리라인(모드별 스타일)을 다시 그림 — 이동시간/비용은 우하단 고정 패널에 */
function drawRouteOnMap(refit: boolean): void {
  const g = (window as any).google;
  if (!g?.maps || !mapInstance) return;
  clearMapOverlays();

  const day = activeDay();
  const stops = orderedStops(day).filter((p) => p.lat != null && p.lng != null);
  const legs = dayLegs(day);
  const dayIndex = days.findIndex((d) => d.id === day.id);

  // 강조 기준점: 클릭 선택이 우선, 없으면 타임라인 호버(일시적 미리보기)
  const focusId = highlightedPlaceId ?? hoveredPlaceId;
  const focusIdx = focusId ? stops.findIndex((s) => s.id === focusId) : -1;

  // 아직 오늘 동선에 없는 후보 — 회색으로 물러나게 (Route가 주인공)
  candidatePlaces.forEach((p) => {
    if (p.lat == null || p.lng == null) return;
    if (day.stopIds.includes(p.id)) return;
    if (!candidateVisible(p)) return;
    const marker = buildMarkerV2(g, p, { isBasecamp: false, included: false, highlighted: p.id === focusId, otherDay: otherDayNumberOf(p.id) != null });
    marker.addListener('click', () => handlePinClick(g, p));
    mapMarkers.push(marker);
  });

  // 지도 검색/근처 검색 결과 — 아직 Brainstorm에도 없는 임시 핀(앰버 톤). clearMapOverlays가
  // 매 렌더마다 mapMarkers를 비우므로 이 배열도 매번 같이 다시 그려야 리드로우에도 안 사라짐.
  searchResultPlaces.forEach((p) => {
    if (p.lat == null || p.lng == null) return;
    const marker = buildSearchResultMarker(g, p, otherDayNumberOf(p.id) != null);
    marker.addListener('click', () => openSearchResultCard(g, p, 'google_search'));
    mapMarkers.push(marker);
  });

  // 확정된(동선에 담긴) 장소를 클릭하면 정보 패널(사진/평점 + 앞뒤 두 구간)을 채운다.
  let stopInfoShown = false;

  // 오늘 동선의 정류지 — 순서 번호 + 정체성 색(평소) / 진행 상태 색(포커스 중일 때만)
  // 패널 리스트(renderRightPanel)와 동일하게, "숙소 들르기" 재방문 스탑은 건너뛰고 번호를 매긴다.
  let mapDisplayNum = 0;
  const mapTimes = computeStopTimes(day, stops, legs);
  stops.forEach((p, i) => {
    const isBasecamp = isBasecampPlace(p, dayIndex);
    // 그날의 첫(출발)·마지막(도착) 정류지만 핀, 그 사이는 원
    const role = stopRole(i, stops.length);
    const baseColor = stopRoleColor(role);
    // 식사 시간대에 도착하는 식당·카페는 우측 패널처럼 식사 자리와 같은 마커(끼니 색 + 식사 아이콘, 번호 없음)
    const autoPurpose = lodgingRevisitPurpose.has(p.id) ? null : autoMealPurpose(role, detectMealSlot(p, hhmmToMin(mapTimes[i])));
    if (!lodgingRevisitPurpose.has(p.id) && !autoPurpose) mapDisplayNum += 1;
    // 어떤 장소를 클릭/호버하면 그 장소(current)와 바로 이전 정류지(adjacent)만 강조하고,
    // 나머지는 전부 회색으로 물러난다 — "그 장소로 가는 구간 + 이전 장소만" 강조라는 원칙.
    // 아무것도 선택하지 않았으면 각자의 정체성 색 그대로.
    let phase: StopPhase = 'plain';
    if (focusIdx >= 0) {
      if (i === focusIdx) phase = 'current';
      else if (i === focusIdx - 1) phase = 'adjacent';
      else phase = 'dimmed';
    }
    const marker = buildMarkerV2(g, p, {
      isBasecamp,
      included: true,
      role,
      num: mapDisplayNum,
      highlighted: p.id === focusId,
      phase,
      baseColor,
      autoPurpose,
    });
    marker.addListener('click', () => handlePinClick(g, p));
    mapMarkers.push(marker);

    // 정보 패널은 반드시 클릭(highlightedPlaceId)에만 반응한다 — 호버(hoveredPlaceId)까지
    // 반응하면 타임라인 위에서 마우스를 움직일 때마다 패널이 깜빡여 예전에 겪은 문제가 재발한다.
    if (p.id === highlightedPlaceId) {
      stopInfoShown = true;
      updateStopInfoPanel(p, isBasecamp, legs[i - 1] ?? null, stops[i - 1] ?? null, legs[i] ?? null, stops[i + 1] ?? null);
    }
  });
  if (!stopInfoShown && stopInfoPanelEl) stopInfoPanelEl.style.display = 'none';

  // 같은 구간이 여러 번 등장하면(같은 길 왕복 등) 겹쳐 보이지 않게 회차를 센다
  const seenLegs = new Map<string, number>();

  for (let i = 0; i < stops.length - 1; i++) {
    const leg = legs[i];
    // 방향이 반대여도 같은 선분이므로 정렬한 키로 겹침을 판단
    const geomKey = [stops[i].id, stops[i + 1].id].sort().join('~');
    const overlapIndex = seenLegs.get(geomKey) ?? 0;
    seenLegs.set(geomKey, overlapIndex + 1);

    // 이 구간이 포커스된 장소로 "들어오는" 구간이면(=stops[i+1]가 포커스) 강조,
    // 포커스가 있는데 이 구간이 아니면 회색으로 물러난다.
    const selected = focusIdx >= 0 && i + 1 === focusIdx;
    const dimmed = focusIdx >= 0 && !selected;
    const { casing, main } = buildLegPolyline(g, stops[i], stops[i + 1], leg, { overlapIndex, selected, dimmed });
    main.addListener('click', () => handleLegClick(stops[i].id, stops[i + 1].id));
    routePolylines.push(casing, main);

    // 이동수단이 바뀌는 지점에 작은 노드 (첫 구간이거나 앞 구간과 모드가 다를 때)
    if (i > 0 && legs[i - 1] && legs[i - 1].mode !== leg.mode) {
      mapMarkers.push(buildModeChangeNode(g, { lat: stops[i].lat!, lng: stops[i].lng! }));
    }
  }

  if (refit) fitRouteBounds();
  renderSearchResultsPanel();
}

/** "이 근처 검색" 카테고리 칩 — Google Nearby Search의 includedTypes 그대로. "전체"는
 * 두지 않고, 그 대신 자유 텍스트 입력으로 원하는 걸 직접 검색할 수 있게 한다. */
const NEARBY_CATEGORY_CHIPS: Array<{ label: string; types: string[] }> = [
  { label: '카페', types: ['cafe'] },
  { label: '식당', types: ['restaurant'] },
  { label: '편의점', types: ['convenience_store'] },
  { label: '관광명소', types: ['tourist_attraction'] },
];
const NEARBY_SEARCH_RADIUS_M = 800;

// 같은 장소에서 같은 카테고리/키워드를 다시 검색하면 Google을 또 부르지 않고 세션 캐시를 쓴다
// (Claude.md 3-2: API 호출 최소화). 장소별 근처 상권은 세션 내내 바뀔 일이 없어 TTL 없이
// 페이지를 새로고침할 때까지만 유지해도 충분하다.
const nearbySearchCache = new Map<string, Place[]>();
function nearbySearchCacheKey(placeId: string, types: string[] | null, keyword: string | null): string {
  return placeId + '|' + (types ? types.slice().sort().join(',') : 'q:' + keyword!.trim().toLowerCase());
}

/** 확정된 장소를 클릭했을 때 그 좌표를 기준으로 근처를 찾는다 — 카테고리 칩이면 Nearby
 * Search(카테고리), 직접 입력한 키워드면 그 좌표 반경으로 Text Search(자유 텍스트).
 * 결과는 지도 검색과 같은 파이프라인(searchResultPlaces)을 그대로 공유한다. */
async function runNearbySearch(place: Place, types: string[] | null, keyword: string | null): Promise<void> {
  if (place.lat == null || place.lng == null || !rtContainer || searchBusy) return;
  const cacheKey = nearbySearchCacheKey(place.id, types, keyword);
  const what = types
    ? NEARBY_CATEGORY_CHIPS.find((c) => c.types.join(',') === types.join(','))?.label ?? '장소'
    : "'" + keyword!.trim() + "'";
  searchContext = { title: place.name + ' 근처 ' + what, center: { lat: place.lat, lng: place.lng } };
  const cached = nearbySearchCache.get(cacheKey);
  if (cached) {
    searchResultPlaces = cached;
    updateSearchClearButton(rtContainer);
    drawRouteOnMap(false);
    return;
  }
  searchBusy = true;
  try {
    const center = { lat: place.lat, lng: place.lng };
    const results = types
      ? await searchPlacesNearby(center, NEARBY_SEARCH_RADIUS_M, types)
      : await searchPlacesByText(keyword!, { center, radius: NEARBY_SEARCH_RADIUS_M });
    searchResultPlaces = toSearchPlaces(results);
    nearbySearchCache.set(cacheKey, searchResultPlaces);
    if (searchResultPlaces.length === 0) window.alert('이 근처에 검색 결과가 없어요.');
  } finally {
    searchBusy = false;
    updateSearchClearButton(rtContainer);
    drawRouteOnMap(false);
  }
}

/**
 * 우상단 고정 패널에 "확정된 장소" 정보를 채워 넣는다 — 장소 사진/평점/카테고리 +
 * 그 장소로 들어오고(prev) 나가는(next) 두 구간의 이동시간/비용을 함께 보여준다.
 */
function updateStopInfoPanel(
  p: Place,
  isBasecamp: boolean,
  prevLeg: Leg | null,
  prevPlace: Place | null,
  nextLeg: Leg | null,
  nextPlace: Place | null
): void {
  if (!stopInfoPanelEl) return;
  const meta = categoryMeta(p, isBasecamp);

  const legRow = (arrow: string, leg: Leg | null, place: Place | null, manual: boolean): string => {
    if (!leg || !place) return '';
    const extra = legExtraText(leg);
    // 이 구간을 누르면 구글맵 경로 화면으로 — "←"는 place→p, "→"는 p→place 방향.
    const gmUrl =
      p.lat != null && p.lng != null && place.lat != null && place.lng != null
        ? googleMapsDirUrl(
            arrow === '←' ? { lat: place.lat, lng: place.lng } : { lat: p.lat, lng: p.lng },
            arrow === '←' ? { lat: p.lat, lng: p.lng } : { lat: place.lat, lng: place.lng },
            leg.mode
          )
        : null;
    const tag = gmUrl ? 'a' : 'div';
    return [
      '<' + tag + ' class="rt-stopinfo-leg"' +
        (gmUrl ? ' href="' + gmUrl + '" target="_blank" rel="noopener noreferrer" title="구글맵에서 경로 보기"' : '') + '>',
      '  <span class="rt-stopinfo-leg-arrow">' + arrow + '</span>',
      '  <span class="rt-stopinfo-leg-name">' + escapeHtml(place.name) + '</span>',
      '  <span class="rt-stopinfo-leg-mode">' + modeIcon(leg.mode) + '</span>',
      '  <span class="rt-stopinfo-leg-time">' + fmtMin(leg.min) + ' <b>·</b> ' + extra + '</span>',
      !leg.real ? '  <span class="rt-stopinfo-leg-est" title="실제 경로를 못 받아 직선거리로 추정한 값이에요">추정</span>' : '',
      manual ? '  <span class="rt-stopinfo-leg-manual" title="직접 지정한 이동수단"></span>' : '',
      gmUrl ? '  <span class="rt-stopinfo-leg-gmaps">' + IC_EXTLINK + '</span>' : '',
      '</' + tag + '>',
    ].join('');
  };
  const prevManual = prevPlace ? legModeOverride.has(legKey(prevPlace.id, p.id)) : false;
  const nextManual = nextPlace ? legModeOverride.has(legKey(p.id, nextPlace.id)) : false;
  const legsHtml = legRow('←', prevLeg, prevPlace, prevManual) + legRow('→', nextLeg, nextPlace, nextManual);

  stopInfoPanelEl.innerHTML = [
    '<div class="rt-stopinfo-head">',
    p.photo_url
      ? '  <div class="rt-stopinfo-photo" style="background-image:url(\'' + p.photo_url + '\')"></div>'
      : '  <div class="rt-stopinfo-photo rt-stopinfo-photo-icon">' + meta.icon + '</div>',
    '  <div class="rt-stopinfo-headtext">',
    '    <div class="rt-stopinfo-name">' + escapeHtml(p.name) + '</div>',
    '    <div class="rt-stopinfo-meta">',
    p.google_rating ? '      <span class="rt-stopinfo-rate">' + IC_STAR + ' ' + p.google_rating.toFixed(1) + '</span>' : '',
    p.category || isBasecamp ? '      <span class="rt-stopinfo-cat">' + escapeHtml(p.category || '숙소') + '</span>' : '',
    '    </div>',
    '  </div>',
    '  <button type="button" class="rt-stopinfo-close" aria-label="정보 닫기">✕</button>',
    '</div>',
    legsHtml ? '<div class="rt-stopinfo-legs">' + legsHtml + '</div>' : '',
    p.lat != null && p.lng != null
      ? [
          '<div class="rt-stopinfo-nearby">',
          '  <div class="rt-stopinfo-nearby-label">이 근처 검색</div>',
          '  <div class="rt-stopinfo-nearby-chips">',
          NEARBY_CATEGORY_CHIPS.map(
            (c) => '    <button type="button" class="rt-stopinfo-nearby-chip" data-nearby-types="' + c.types.join(',') + '">' + escapeHtml(c.label) + '</button>'
          ).join(''),
          '  </div>',
          '  <input type="text" class="rt-stopinfo-nearby-input" placeholder="직접 검색 (예: 환전소, Enter)" />',
          '</div>',
        ].join('')
      : '',
  ].join('');
  stopInfoPanelEl.style.display = 'flex';
  stopInfoPanelEl.querySelector('.rt-stopinfo-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    highlightedPlaceId = null;
    drawRouteOnMap(false);
    renderRightPanel(rtContainer!);
  });
  stopInfoPanelEl.querySelectorAll('.rt-stopinfo-nearby-chip').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const types = (btn as HTMLElement).dataset.nearbyTypes?.split(',') ?? [];
      void runNearbySearch(p, types, null);
    });
  });
  const nearbyInput = stopInfoPanelEl.querySelector('.rt-stopinfo-nearby-input') as HTMLInputElement | null;
  nearbyInput?.addEventListener('click', (e) => e.stopPropagation());
  nearbyInput?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Enter') return;
    e.preventDefault();
    const kw = nearbyInput.value.trim();
    if (kw) void runNearbySearch(p, null, kw);
  });
}

function fitRouteBounds(): void {
  const g = (window as any).google;
  if (!g?.maps || !mapInstance) return;
  const day = activeDay();
  const dayBasecamp = basecampForDay(days.findIndex((d) => d.id === day.id));
  const pts: Place[] = [];
  if (dayBasecamp) pts.push(dayBasecamp);
  candidatePlaces.forEach((p) => { if (candidateVisible(p)) pts.push(p); });
  const withCoords = pts.filter((p) => p.lat != null && p.lng != null);
  if (withCoords.length === 0) return;
  if (withCoords.length === 1) {
    mapInstance.setCenter({ lat: withCoords[0].lat!, lng: withCoords[0].lng! });
    mapInstance.setZoom(15);
    return;
  }
  const bounds = new g.maps.LatLngBounds();
  const focus = orderedStops(day).filter((p) => p.lat != null && p.lng != null);
  const target = focus.length >= 2 ? focus : withCoords;
  target.forEach((p) => bounds.extend({ lat: p.lat!, lng: p.lng! }));
  mapInstance.fitBounds(bounds, 64);
}

/**
 * 핀을 **클릭**하면 뜨는 장소 카드(사진·이름·평점 + 담기/빼기).
 * Claude.md 3-3 원칙 — hover로 강조/확대하지 않고 반드시 클릭으로만 반응하며,
 * 닫기(✕)·지도 빈 곳 클릭·ESC 세 가지 명시적 해제 수단을 항상 제공한다.
 */
function closePlaceCard(): void {
  if (placeCardOverlay) { placeCardOverlay.setMap(null); placeCardOverlay = null; }
  placeCardPlaceId = null;
  markSelectedSearchResult();
}

function openPlaceCard(g: any, p: Place): void {
  closePlaceCard();
  const activeDayIndex = days.findIndex((d) => d.id === activeDayId);
  const isBasecamp = isBasecampPlace(p, activeDayIndex);
  const isAnchor = isAnyAnchor(p, activeDayIndex);
  const included = isAnchor || activeDay().stopIds.includes(p.id);
  const meta = categoryMeta(p, isBasecamp);

  const html = [
    p.photo_url
      ? '<div class="rt-clickcard-photo" style="background-image:url(\'' + p.photo_url + '\')"></div>'
      : '<div class="rt-clickcard-photo">' + meta.icon + '</div>',
    '<button type="button" class="rt-clickcard-close" aria-label="닫기">✕</button>',
    '<div class="rt-clickcard-body">',
    '  <div class="rt-clickcard-name">' + escapeHtml(p.name) + '</div>',
    '  <div class="rt-clickcard-meta">',
    p.google_rating ? '    <span class="rt-clickcard-rate">' + IC_STAR + ' ' + p.google_rating.toFixed(1) + '</span>' : '',
    p.category ? '    <span class="rt-clickcard-cat">' + escapeHtml(p.category) + '</span>' : '',
    '  </div>',
    isAnchor
      ? ''
      : included
        ? '  <button type="button" class="rt-clickcard-action remove" data-card-act="remove">' + IC_TRASH + ' 동선에서 빼기</button>'
        : '  <button type="button" class="rt-clickcard-action" data-card-act="add">' + IC_PLUS + ' 이 동선에 담기</button>',
    '</div>',
  ].join('');

  const Ctor = getOverlayCtor(g);
  placeCardOverlay = new Ctor(new g.maps.LatLng(p.lat!, p.lng!), html, 'rt-clickcard');
  placeCardOverlay.setMap(mapInstance);
  placeCardPlaceId = p.id;

  // OverlayView가 DOM에 붙은 뒤에 핸들러 연결
  requestAnimationFrame(() => {
    const div: HTMLElement | null = placeCardOverlay?.div ?? null;
    if (!div) return;
    div.querySelector('.rt-clickcard-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closePlaceCard();
    });
    div.querySelector('[data-card-act]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = (e.currentTarget as HTMLElement).dataset.cardAct;
      pushHistory();
      if (act === 'add') appendStopBeforeEndAnchor(activeDay(), p.id);
      else removeStop(p.id);
      closePlaceCard();
      refreshAll(rtContainer!, { refit: false });
      // scheduleSave의 600ms 디바운스를 기다리다 새로고침하면 유실될 수 있어 바로 저장을 확정한다.
      void syncPlan();
    });
  });
}

/** 구글맵에서 이 장소를 바로 여는 링크 — google_place_id가 있으면 그 장소를 정확히
 * 짚어주고, 없으면 이름으로 검색(shortlist.ts/workspace.ts와 같은 URL 패턴). */
function googleMapsUrl(p: Place): string {
  return p.google_place_id
    ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.name) + '&query_place_id=' + p.google_place_id
    : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.name);
}

/** 지도 검색/근처 검색 결과 핀 클릭 시 뜨는 카드 — 아직 Brainstorm에도 없는 "진짜 구글
 * 장소"라 openPlaceCard와 달리 "일정에 추가" 버튼 하나뿐이다(동선에서 빼기 개념이 없음).
 * 누르면 insertGooglePlace로 실제 places 행을 만들어 Brainstorm에도 자동 반영되고,
 * 동시에 지금 DAY의 동선에도 바로 들어간다. 장소명은 구글맵 링크로 열어서 리뷰·영업시간
 * 등 여기서 안 보여주는 정보를 바로 확인할 수 있게 한다. */
function openSearchResultCard(g: any, p: Place, cacheSource: string): void {
  closePlaceCard();
  const html = [
    p.photo_url
      ? '<div class="rt-clickcard-photo" style="background-image:url(\'' + p.photo_url + '\')"></div>'
      : '<div class="rt-clickcard-photo">' + searchResultIcon(p.category) + '</div>',
    '<button type="button" class="rt-clickcard-close" aria-label="닫기">✕</button>',
    '<div class="rt-clickcard-body">',
    '  <a class="rt-clickcard-name rt-clickcard-name-link" href="' + googleMapsUrl(p) + '" target="_blank" rel="noopener noreferrer" title="구글맵에서 보기">' + escapeHtml(p.name) + ' ' + IC_EXTLINK + '</a>',
    '  <div class="rt-clickcard-meta">',
    p.google_rating ? '    <span class="rt-clickcard-rate">' + IC_STAR + ' ' + p.google_rating.toFixed(1) + '</span>' : '',
    p.category ? '    <span class="rt-clickcard-cat">' + escapeHtml(p.category) + '</span>' : '',
    '  </div>',
    '  <button type="button" class="rt-clickcard-action" data-card-act="add-day">' + IC_PLUS + ' 일정에 추가</button>',
    '</div>',
  ].join('');

  const Ctor = getOverlayCtor(g);
  placeCardOverlay = new Ctor(new g.maps.LatLng(p.lat!, p.lng!), html, 'rt-clickcard');
  placeCardOverlay.setMap(mapInstance);
  placeCardPlaceId = p.id;
  markSelectedSearchResult();

  requestAnimationFrame(() => {
    const div: HTMLElement | null = placeCardOverlay?.div ?? null;
    if (!div) return;
    div.querySelector('.rt-clickcard-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closePlaceCard();
    });
    const addBtn = div.querySelector('[data-card-act="add-day"]') as HTMLButtonElement | null;
    addBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      addBtn.disabled = true;
      addBtn.textContent = '추가하는 중…';
      void addSearchResultToDay(p, rtContainer!, cacheSource);
    });
  });
}

/** 검색 결과를 지도 핀으로 바꾸면서 리뷰 수를 따로 기억해 둔다(추천순 정렬용) */
function toSearchPlaces(results: GooglePlaceResult[]): Place[] {
  return results.map((r) => {
    const p = googleResultToPlace(r);
    searchReviewCount.set(p.id, r.userRatingCount ?? null);
    return p;
  });
}

/**
 * 좌측 패널의 검색 결과 목록 — 지도/근처 검색 결과를 구글맵처럼 추천순으로 나열해, 핀을 하나씩
 * 눌러 보지 않고도 사진·평점·리뷰 수·거리를 한눈에 비교하고 바로 담을 수 있게 한다.
 * 결과가 있는 동안엔 좌측 패널이 이 목록으로 바뀌고, ←를 누르면 결과를 지우고 원래 목록으로 돌아간다.
 */
function renderSearchResultsPanel(): void {
  const container = rtContainer;
  const panel = container?.querySelector('#rt-float-search') as HTMLElement | null;
  const box = container?.querySelector('#rt-float-results') as HTMLElement | null;
  if (!container || !panel || !box) return;

  const sig = searchResultPlaces.map((p) => p.id + ':' + (otherDayNumberOf(p.id) ?? '')).join(',') + '\n' + (searchContext?.title ?? '');
  if (sig === renderedResultsSig) { markSelectedSearchResult(); return; }
  renderedResultsSig = sig;
  markedSearchResultId = null;

  const hasResults = searchResultPlaces.length > 0;
  panel.classList.toggle('has-results', hasResults);
  if (!hasResults) { box.innerHTML = ''; return; }
  // 새 검색 결과가 오면 접어 둔 패널도 펼쳐서 보여준다
  if (leftPanelCollapsed) setLeftPanelCollapsed(container, false);

  const center = searchContext?.center ?? null;
  const ranked = rankByRecommendation(
    searchResultPlaces.map((p) => ({
      id: p.id,
      name: p.name,
      rating: p.google_rating,
      reviewCount: searchReviewCount.get(p.id) ?? null,
      distanceKm: center && p.lat != null && p.lng != null ? haversineKm(center.lat, center.lng, p.lat, p.lng) : null,
      place: p,
    }))
  );

  const rows = ranked.map(({ place: p, reviewCount, distanceKm }) => {
    const meta = [
      p.google_rating != null
        ? '<span class="rt-sr-rate">' + IC_STAR + ' ' + p.google_rating.toFixed(1) + '</span>' +
          (reviewCount ? '<span class="rt-sr-count">(' + reviewCount.toLocaleString('ko-KR') + ')</span>' : '')
        : '<span class="rt-sr-norate">평점 없음</span>',
      p.category ? escapeHtml(p.category) : '',
      distanceKm != null ? fmtKm(distanceKm) : '',
      otherDayNumberOf(p.id) != null ? '<span class="rt-sr-added">DAY ' + otherDayNumberOf(p.id) + ' 담음</span>' : '',
    ].filter(Boolean).join('<span class="rt-sr-dot">·</span>');
    return [
      '<div class="rt-sr-item" data-sr-id="' + p.id + '" role="button" tabindex="0" title="지도에서 보기">',
      '  <div class="rt-float-thumb"' + (p.photo_url ? ' style="background-image:url(\'' + p.photo_url + '\')"' : '') + '>' +
        (p.photo_url ? '' : '<span>' + searchResultIcon(p.category) + '</span>') + '</div>',
      '  <div class="rt-float-text"><div class="rt-float-name">' + escapeHtml(p.name) + '</div><div class="rt-sr-meta">' + meta + '</div></div>',
      '  <button type="button" class="rt-float-add" data-sr-add="' + p.id + '" title="일정에 추가" aria-label="' + escapeHtml(p.name) + ' 일정에 추가">' + IC_PLUS + '</button>',
      '</div>',
    ].join('');
  });

  box.innerHTML = [
    '<div class="rt-sr-head">',
    '  <button type="button" class="rt-sr-back" id="rt-sr-back" title="검색 결과 닫기" aria-label="검색 결과 닫기">' + IC_ARROW_LEFT + '</button>',
    '  <div class="rt-sr-head-text">',
    '    <div class="rt-sr-title">' + escapeHtml(searchContext?.title ?? '검색 결과') + '</div>',
    '    <div class="rt-sr-sub">' + searchResultPlaces.length + '곳 · <span title="평점과 리뷰 수를 함께 반영해요. 리뷰가 적은 곳은 평점을 덜 믿어요.">추천순</span></div>',
    '  </div>',
    '</div>',
    '<div class="rt-sr-list">' + rows.join('') + '</div>',
  ].join('');
  box.scrollTop = 0;

  box.querySelector('#rt-sr-back')?.addEventListener('click', () => clearSearchResults(container));
  box.querySelectorAll('.rt-sr-item').forEach((row) => {
    const open = () => {
      const p = searchResultPlaces.find((sp) => sp.id === (row as HTMLElement).dataset.srId);
      const g = (window as any).google;
      if (!p || p.lat == null || p.lng == null || !g?.maps || !mapInstance) return;
      mapInstance.panTo({ lat: p.lat, lng: p.lng });
      openSearchResultCard(g, p, 'google_search');
    };
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      open();
    });
    row.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' || ke.key === ' ') { ke.preventDefault(); open(); }
    });
  });
  box.querySelectorAll('[data-sr-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = searchResultPlaces.find((sp) => sp.id === (btn as HTMLElement).dataset.srAdd);
      if (!p) return;
      (btn as HTMLButtonElement).disabled = true;
      void addSearchResultToDay(p, container, 'google_search').finally(() => {
        (btn as HTMLButtonElement).disabled = false;
      });
    });
  });
  markSelectedSearchResult();
}

/** 지도에서 연 검색 결과 카드와 목록의 같은 줄을 맞춘다(목록 전체를 다시 그리지 않고 표시만).
 *  지도는 줌할 때마다 다시 그려지므로, 선택이 실제로 바뀐 때만 그 줄로 스크롤한다
 *  — 안 그러면 사용자가 목록을 내려 보는 중에 계속 선택된 줄로 끌려간다. */
let markedSearchResultId: string | null = null;
function markSelectedSearchResult(): void {
  const box = rtContainer?.querySelector('#rt-float-results');
  if (!box || placeCardPlaceId === markedSearchResultId) return;
  markedSearchResultId = placeCardPlaceId;
  box.querySelectorAll('.rt-sr-item').forEach((row) => {
    const on = (row as HTMLElement).dataset.srId === placeCardPlaceId;
    row.classList.toggle('is-selected', on);
    if (on) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

function showRipple(g: any, p: Place, color: string): void {
  const Ctor = getOverlayCtor(g);
  const ripple = new Ctor(new g.maps.LatLng(p.lat!, p.lng!), '', 'rt-ripple', undefined, { '--ripple-color': color });
  ripple.setMap(mapInstance);
  setTimeout(() => ripple.setMap(null), 700);
}

/** 지도 위에 임의의 HTML을 올리는 범용 OverlayView (이동 캡슐 / 호버카드 / 리플에서 공용) */
let MapHtmlOverlayCtor: any = null;
function getOverlayCtor(g: any): any {
  if (MapHtmlOverlayCtor) return MapHtmlOverlayCtor;
  class MapHtmlOverlay extends g.maps.OverlayView {
    div: HTMLDivElement | null = null;
    position: any;
    html: string;
    cls: string;
    onClick?: () => void;
    styleVars?: Record<string, string>;
    constructor(position: any, html: string, cls: string, onClick?: () => void, styleVars?: Record<string, string>) {
      super();
      this.position = position;
      this.html = html;
      this.cls = cls;
      this.onClick = onClick;
      this.styleVars = styleVars;
    }
    onAdd() {
      const div = document.createElement('div');
      div.className = this.cls;
      div.innerHTML = this.html;
      if (this.styleVars) {
        Object.entries(this.styleVars).forEach(([k, v]) => div.style.setProperty(k, v));
      }
      if (this.onClick) {
        div.addEventListener('click', (e: MouseEvent) => {
          e.stopPropagation();
          this.onClick!();
        });
      }
      this.div = div;
      this.getPanes().floatPane.appendChild(div);
    }
    draw() {
      if (!this.div) return;
      const proj = this.getProjection();
      if (!proj) return;
      const pt = proj.fromLatLngToDivPixel(this.position);
      if (!pt) return;
      this.div.style.left = pt.x + 'px';
      this.div.style.top = pt.y + 'px';
    }
    onRemove() {
      if (this.div) { this.div.remove(); this.div = null; }
    }
  }
  MapHtmlOverlayCtor = MapHtmlOverlay;
  return MapHtmlOverlayCtor;
}

/** 동선 안에서의 위치에 따른 핀 상태 — 어떤 장소를 클릭/호버하면 그 장소로 "들어오는" 구간과
 * 바로 이전 정류지만 강조되고, 그 외 전부(이전의 이전, 이후 전부)는 회색으로 물러난다. */
type StopPhase = 'current' | 'adjacent' | 'dimmed' | 'plain';

/** baseColor는 아무것도 포커스하지 않은 평소 상태('plain')에 쓰는 그 정류지 고유색
 * (stopRoleColor) — 클릭으로 선택된 지점('current')도 halo/ring만으로 강조하고 색은
 * 원래 색 그대로 유지한다. 바로 이전 정류지('adjacent')만 강조색을 얹고, 나머지는
 * 포커스가 있을 때 전부 회색('dimmed')으로 물러난다. */
function phaseColor(phase: StopPhase, baseColor: string): string {
  if (phase === 'adjacent') return ROUTE_NEXT;
  if (phase === 'dimmed') return ROUTE_GRAY;
  return baseColor; // current(선택 강조는 halo가 담당) / plain
}

interface MarkerOpts {
  isBasecamp: boolean;
  included: boolean;
  /** 동선에 포함된 정류지의 자리 — 출발·도착이면 핀, 경유(mid)면 원 */
  role?: StopRole;
  num?: number;
  highlighted?: boolean;
  phase?: StopPhase;
  baseColor?: string;
  /** 식사 시간대 식당·카페 — 장소 미정 식사와 같은 목적 마커로 그린다('meal:<끼니>') */
  autoPurpose?: string | null;
  /** 이미 다른 DAY에 담은 후보 — 회색 + 체크 배지 */
  otherDay?: boolean;
}

// 확대했을 때(REFERENCE_ZOOM 이상)의 핀 크기가 "적절한" 기준 — 그보다 축소하면 화면 픽셀
// 상 크기가 고정된 채로 남아 핀이 점점 더 존재감이 커 보이므로, 축소한 만큼 배지를 함께 줄인다.
const PIN_REFERENCE_ZOOM = 14;
const PIN_MIN_ZOOM_SCALE = 0.55;
function pinZoomScale(): number {
  if (!mapInstance || typeof mapInstance.getZoom !== 'function') return 1;
  const zoom = mapInstance.getZoom();
  if (typeof zoom !== 'number' || !Number.isFinite(zoom)) return 1;
  const diff = PIN_REFERENCE_ZOOM - zoom;
  if (diff <= 0) return 1; // 확대 상태는 기존 크기 그대로(사용자가 "적절하다"고 확인한 크기)
  return Math.max(PIN_MIN_ZOOM_SCALE, 1 - diff * 0.09);
}

/**
 * 지도 마커.
 *  - 출발(초록)·도착(빨강) 핀: 흰 카테고리 아이콘 + 흰 테두리 + 실제 위치를 짚는 흰 점.
 *    핀은 점 위에 살짝 떠 있고, 경로선은 점에 닿는다. 굵어진 경로선 위에서도 먼저 보이게 살짝 크게.
 *  - 중간 경유지: 흰 원 + 진한 파랑 테두리·번호
 *  - 아직 담지 않은 후보: 옅은 블루 핀 + 두꺼운 흰 테두리 + 블루 아이콘
 * 목적 스탑(숙소 들르기·식사·카페·쇼핑·자유 시간)은 위치와 상관없이 종류별 색 + 종류 아이콘(번호 없음).
 */
function buildMarkerV2(g: any, p: Place, opts: MarkerOpts): any {
  const meta = categoryMeta(p, opts.isBasecamp);
  const phase: StopPhase = opts.phase ?? 'plain';
  const scale = (opts.highlighted ? 1.18 : 1) * pinZoomScale();
  const pad = opts.highlighted ? 26 : 6;
  const purpose = opts.included && lodgingRevisitPurpose.has(p.id) ? lodgingRevisitPurpose.get(p.id) ?? '' : opts.included ? opts.autoPurpose ?? null : null;

  let body: string;
  let w: number;
  let h: number;
  let ax: number;
  let ay: number;
  let zIndex: number;

  if (opts.included) {
    const role = opts.role ?? 'mid';
    const m = routeStopMarker({
      role,
      color: phaseColor(phase, opts.baseColor ?? stopRoleColor(role)),
      catIcon: meta.icon,
      num: opts.num,
      purpose,
      scale,
      highlighted: opts.highlighted,
    });
    body = m.svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
    w = m.w;
    h = m.h;
    ax = m.ax;
    ay = m.ay;
    zIndex = role !== 'mid' ? 300 : 100 + (opts.num ?? 0);
  } else {
    const r = 10 * OTHER_PIN_SCALE * scale;
    const outline = r * 0.25;
    const tail = r * PIN_TAIL_RATIO;
    w = Math.ceil((r + outline) * 2 + pad);
    ax = w / 2;
    const headCy = pad / 2 + outline + r;
    ay = headCy + tail;
    h = Math.ceil(ay + outline + pad / 2);
    body =
      (opts.highlighted ? markerHaloSvg(ax, headCy, r, AERO_BLUE) : '') +
      outlinedPinSvg(ax, headCy, r, ay, opts.otherDay ? ADDED_PIN : CANDIDATE_BLUE, outline) +
      markerIconSvg(meta.icon, ax, headCy, r * 1.05, opts.otherDay ? ADDED_ICON : CANDIDATE_ICON, 2.4) +
      (opts.otherDay ? addedBadgeSvg(ax, headCy, r) : '');
    zIndex = 10;
  }

  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
    body +
    '</svg>';

  return new g.maps.Marker({
    position: { lat: p.lat!, lng: p.lng! },
    map: mapInstance,
    title: p.name,
    zIndex: opts.highlighted ? 400 : zIndex,
    icon: {
      url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
      scaledSize: new g.maps.Size(w, h),
      anchor: new g.maps.Point(ax, ay),
    },
  });
}

// 검색 결과 핀은 후보/정류지와 같은 핀 모양(pinTearPath)을 쓰되, "아직 내 계획에 없는,
// 방금 찾은 곳"이라는 신호로 별도 톤을 쓴다 — ROUTE_NEXT(다음 방문지 표시)와 동시에 지도에
// 뜰 수 있어 헷갈리지 않도록 파랑이 아닌 틸(teal) 계열로 구분.
const SEARCH_PIN_COLOR = '#14B8A6';

/** 구글 카테고리 한글 라벨(googleMaps.ts의 CATEGORY_MAP과 동일한 값) → 검색결과 핀 아이콘.
 * 전부 돋보기로 통일돼 있던 걸, 카페=커피잔·편의점=가게처럼 한눈에 구분되게 한다.
 * 못 찾은 카테고리(명소·null 등)는 돋보기로 폴백. */
const SEARCH_CATEGORY_ICON: Record<string, string> = {
  '음식점': IC_FORK,
  '카페': IC_COFFEE,
  '베이커리': IC_BREAD,
  '바': IC_GLASS,
  '나이트라이프': IC_GLASS,
  '관광명소': IC_LANDMARK,
  '박물관': IC_LANDMARK,
  '미술관': IC_LANDMARK,
  '공원': IC_TREE,
  '종교시설': IC_TEMPLE,
  '숙소': IC_BED,
  '쇼핑': IC_BAG,
  '테마파크': IC_FERRIS,
  '공항': IC_PLANE,
  '편의점': IC_STORE,
};
function searchResultIcon(category: string | null): string {
  return (category && SEARCH_CATEGORY_ICON[category]) || IC_SEARCH;
}

/** 지도 장소 검색 / 근처 검색 결과 핀 — buildMarkerV2와 같은 핀 모양을 공유하되 번호 대신
 * 카테고리에 어울리는 아이콘을 넣어 "검색으로 찾은 곳"임과 어떤 종류인지를 함께 보여준다. */
function buildSearchResultMarker(g: any, p: Place, otherDay = false): any {
  const scale = pinZoomScale();
  const r = 11 * OTHER_PIN_SCALE * scale;
  const pad = 12;
  const tail = r * PIN_TAIL_RATIO;
  const w = Math.ceil(r * 2 + pad);
  const h = Math.ceil(r + tail + pad);
  const cx = w / 2;
  const tipY = h - pad / 2;
  const headCy = tipY - tail;
  const whiteR = r - r * 0.24;

  const shadow =
    '<ellipse cx="' + cx + '" cy="' + (tipY + r * 0.1) + '" rx="' + r * 0.42 + '" ry="' + r * 0.15 + '" fill="rgba(11,42,92,0.18)"/>';
  // 아이콘도 핀 크기에 맞춰 함께 커지게(예전엔 11px 고정)
  const pinColor = otherDay ? ADDED_PIN : SEARCH_PIN_COLOR;
  const inner = markerIconSvg(searchResultIcon(p.category), cx, headCy, r * 1.0, otherDay ? ADDED_ICON : SEARCH_PIN_COLOR, 2.2);

  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
    shadow +
    '<path d="' + pinTearPath(cx, headCy, r, tipY) + '" fill="' + pinColor + '"/>' +
    '<circle cx="' + cx + '" cy="' + headCy + '" r="' + whiteR + '" fill="#FFFFFF"/>' +
    inner +
    (otherDay ? addedBadgeSvg(cx, headCy, r) : '') +
    '</svg>';

  return new g.maps.Marker({
    position: { lat: p.lat!, lng: p.lng! },
    map: mapInstance,
    title: p.name,
    zIndex: 350,
    icon: {
      url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
      scaledSize: new g.maps.Size(w, h),
      anchor: new g.maps.Point(cx, tipY),
    },
  });
}

/** 이동수단이 바뀌는 지점에 찍는 작은 원형 노드 */
function buildModeChangeNode(g: any, at: LatLngLit): any {
  const size = 16;
  const c = size / 2;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">' +
    '<circle cx="' + c + '" cy="' + c + '" r="5.5" fill="#FFFFFF" stroke="' + ROUTE_LINE_CASING + '" stroke-width="2.4"/></svg>';
  return new g.maps.Marker({
    position: at,
    map: mapInstance,
    clickable: false,
    zIndex: 90,
    icon: {
      url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
      scaledSize: new g.maps.Size(size, size),
      anchor: new g.maps.Point(c, c),
    },
  });
}

/** 경로 전체를 수직 방향으로 살짝 밀어낸다 — 같은 구간이 겹쳐 그려질 때 구분용 */
function offsetPath(path: LatLngLit[], meters: number): LatLngLit[] {
  if (path.length < 2 || meters === 0) return path;
  const a = path[0];
  const b = path[path.length - 1];
  const latScale = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180) || 1;
  const dx = (b.lng - a.lng) * latScale;
  const dy = b.lat - a.lat;
  const len = Math.hypot(dx, dy);
  if (len === 0) return path;
  const degPerMeter = 1 / 111320;
  const nx = (-dy / len) * meters * degPerMeter;
  const ny = (dx / len) * meters * degPerMeter;
  return path.map((p) => ({ lat: p.lat + ny, lng: p.lng + nx / latScale }));
}

interface LegDrawOpts {
  /** 같은 구간이 여러 번 그려질 때의 회차 (0이면 오프셋 없음) */
  overlapIndex: number;
  /** 클릭/호버로 포커스된 장소로 "들어오는" 구간이면 true — 이 구간만 진하게 강조 */
  selected: boolean;
  /** 포커스가 있는데 이 구간은 선택되지 않았으면 true — 회색으로 물러남 */
  dimmed: boolean;
}

/** 경로선 한 구간 — 모양·색은 routeMapStyle.drawRouteLeg가 세 지도 공통으로 그린다 */
function buildLegPolyline(g: any, from: Place, to: Place, leg: Leg, opts: LegDrawOpts): { casing: any; main: any } {
  let path = legPathOrArc({ lat: from.lat!, lng: from.lng! }, { lat: to.lat!, lng: to.lng! }, leg.path);
  if (opts.overlapIndex > 0) path = offsetPath(path, opts.overlapIndex * 28);
  return drawRouteLeg(g, mapInstance, path, { selected: opts.selected, dimmed: opts.dimmed });
}

/**
 * "구글 기본 지도" 그대로 — 색은 아예 건드리지 않는다(geometry color styler 없음).
 * 커스텀 색을 섞어봤더니 실제 구글 지도와 미묘하게 달라 보인다는 피드백이 있어서,
 * 색은 구글이 렌더링하는 원본 그대로 두고 라벨(글자) 노출만 "Reduced" 밀도로 줄인다 —
 * 대표 지역명(행정동 단위)과 관광명소(POI attraction) 이름만 남기고, 동네 세부 이름·
 * 업체(카페/식당 등) POI·잔도로 이름·지하철 노선은 다 끈다.
 */
const MAP_STYLE_LIGHT = [
  // 업체 POI(카페·식당 등)는 숨기고, 공원과 관광명소 이름만 다시 켠다(색은 구글 기본 그대로)
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.attraction', elementType: 'labels', stylers: [{ visibility: 'on' }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ visibility: 'off' }] },
  // 대표 지역명(행정동/구 단위)은 위치 감각에 도움되니 남기고, 동네 세부 이름만 끈다
  { featureType: 'administrative.locality', elementType: 'labels', stylers: [{ visibility: 'on' }] },
  { featureType: 'administrative.neighborhood', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.local', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  // 잔도로 이름까지는 필요 없음 — 주요 도로(고속도로)만 이름을 남긴다
  { featureType: 'road.arterial', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'labels', stylers: [{ visibility: 'off' }] },
];

