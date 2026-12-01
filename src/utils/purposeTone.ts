/**
 * "목적이 있는 스탑"(장소를 안 정한 일정)의 종류와 색 — 순수 함수.
 *
 * 숙소 들르기(짐 두기·휴식 등)와 식사·카페·쇼핑·자유 시간은 둘 다 route_stops.stop_purpose로 저장되는
 * 합성 정류지라 예전엔 전부 같은 보라색이었다. 지도·우측 패널·TIMELINE·휴대폰이 모두 이 한 곳에서
 * 종류별 색을 가져가서, 화면마다 색이 어긋나지 않게 한다.
 *
 * 지도 선(파랑)·출발(초록)·도착(빨강)·검색 결과(청록)·후보(옅은 파랑)와 안 겹치는 색만 쓴다.
 */

import { mealSlotOf, freeKindOf, type MealSlot } from '../route/planModel';

export type PurposeKind = 'lodging' | 'meal' | 'cafe' | 'shop' | 'rest';

export const PURPOSE_COLOR: Record<PurposeKind, string> = {
  lodging: '#7C5CFC', // 보라 — 숙소 들르기(짐 두기·휴식·샤워·숙소 복귀)
  meal: '#F97316', // 주황 — 식사(끼니를 모를 때. 끼니별 색은 MEAL_COLOR)
  cafe: '#A86B2D', // 커피 갈색 — 카페·간식
  shop: '#DB2777', // 분홍 — 쇼핑
  rest: '#64748B', // 슬레이트 — 자유 시간
};

/** 끼니별 색 — 장소 미정 식사 자리와, 식사 시간대에 도착하는 실제 식당·카페가 같이 쓴다 */
export const MEAL_COLOR: Record<MealSlot, string> = {
  breakfast: '#EAB308', // 호박(노랑) — 아침
  lunch: '#F97316', // 주황 — 점심
  dinner: '#9D174D', // 진한 장미 — 저녁(밝은 빨강 도착 핀·분홍 쇼핑과 구분되게 어둡게)
};

/** stop_purpose 값으로 종류를 가린다. 식사·장소 미정 일정이 아니면 전부 숙소 들르기 계열 */
export function purposeKind(purpose: string | null | undefined): PurposeKind {
  if (mealSlotOf(purpose)) return 'meal';
  const free = freeKindOf(purpose);
  if (free) return free.key === 'shop' ? 'shop' : free.key === 'rest' ? 'rest' : 'cafe';
  return 'lodging';
}

export function purposeColor(purpose: string | null | undefined): string {
  const slot = mealSlotOf(purpose);
  return slot ? MEAL_COLOR[slot] : PURPOSE_COLOR[purposeKind(purpose)];
}

/**
 * 실제 식당·카페가 식사 시간대에 도착하면 그 끼니 색 — 중간 경유지(번호 원)만. 출발·도착 핀은
 * 초록·빨강이 우선이라 null(그대로). 목적 스탑은 자기 종류 색이 있어서 호출하지 않는다.
 */
export function autoMealColor(role: string, slot: MealSlot | null): string | undefined {
  return role === 'mid' && slot ? MEAL_COLOR[slot] : undefined;
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** '#RRGGBB' + 투명도 → 'rgba(r,g,b,a)' */
export function colorAlpha(hex: string, alpha: number): string {
  const [r, g, b] = rgb(hex);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}

/** 색을 흰색에 amount(0~1)만큼만 섞은 아주 옅은 배경색 '#RRGGBB' */
export function colorOnWhite(hex: string, amount: number): string {
  const out = rgb(hex).map((c) => Math.round(255 - amount * (255 - c)));
  return '#' + out.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** 우측 패널 줄에 인라인으로 넣는 CSS 변수 — route.css의 .rt-panel-stop-revisit이 읽는다 */
export function purposeRowVars(purpose: string | null | undefined): string {
  return colorRowVars(purposeColor(purpose));
}

/** 같은 변수를 색 하나로 — 식사 시간대 식당·카페 줄도 장소 미정 식사 줄과 같은 모양으로 칠한다 */
export function colorRowVars(c: string): string {
  return '--rv:' + c + ';--rv-5:' + colorAlpha(c, 0.05) + ';--rv-9:' + colorAlpha(c, 0.09) + ';--rv-10:' + colorAlpha(c, 0.1) + ';--rv-25:' + colorAlpha(c, 0.25);
}

/** TIMELINE 카드에 인라인으로 넣는 CSS 변수 — timeline.css의 --tl-c-revisit-* 기본값(보라)을 덮어쓴다 */
export function purposeTimelineVars(purpose: string | null | undefined): string {
  const c = purposeColor(purpose);
  return '--tl-c-revisit-bg:' + colorOnWhite(c, 0.085) + ';--tl-c-revisit-line:' + colorAlpha(c, 0.28) +
    ';--tl-c-revisit-circle:' + colorAlpha(c, 0.16) + ';--tl-c-revisit-icon:' + c;
}
