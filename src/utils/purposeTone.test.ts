/**
 * 목적 스탑 종류·색 테스트 — "식사·카페가 숙소 들르기와 같은 보라색으로 보인다"는 문제가 다시 생기지 않게
 * 종류 분류와, 종류끼리·지도 다른 요소와 색이 겹치지 않는 것만 지킨다.
 */

import { describe, it, expect } from 'vitest';
import { purposeKind, purposeColor, PURPOSE_COLOR, MEAL_COLOR, autoMealPurpose, colorAlpha, colorOnWhite, purposeRowVars, purposeTimelineVars } from './purposeTone';
import { mealPurpose, freePurpose, RETURN_PURPOSE, MEAL_SLOTS, FREE_KINDS } from '../route/planModel';
import { ROUTE_LINE_COLOR, ROUTE_LINE_CASING, START_GREEN, END_RED, STOP_RING } from './routeMapStyle';

describe('purposeKind', () => {
  it('식사 세 끼는 모두 meal', () => {
    MEAL_SLOTS.forEach((s) => expect(purposeKind(mealPurpose(s))).toBe('meal'));
  });

  it('카페·간식은 cafe, 쇼핑은 shop, 자유 시간은 rest', () => {
    expect(purposeKind(freePurpose('cafe'))).toBe('cafe');
    expect(purposeKind(freePurpose('snack'))).toBe('cafe');
    expect(purposeKind(freePurpose('shop'))).toBe('shop');
    expect(purposeKind(freePurpose('rest'))).toBe('rest');
  });

  it('숙소 들르기(프리셋·직접 입력)와 숙소 복귀, 빈 값은 lodging', () => {
    ['짐 두기', '휴식', '짐 보관 후 시내 관광', RETURN_PURPOSE, '', null, undefined].forEach((p) =>
      expect(purposeKind(p)).toBe('lodging')
    );
  });

  it('FREE_KINDS에 새 종류가 생겨도 어느 한 종류로 분류된다', () => {
    FREE_KINDS.forEach((k) => expect(Object.keys(PURPOSE_COLOR)).toContain(purposeKind(freePurpose(k.key))));
  });
});

describe('색', () => {
  it('종류마다 색이 모두 다르다', () => {
    const colors = Object.values(PURPOSE_COLOR);
    expect(new Set(colors).size).toBe(colors.length);
  });

  it('식사·카페 색은 숙소 들르기 보라색과 다르다', () => {
    expect(purposeColor(mealPurpose('lunch'))).not.toBe(purposeColor('짐 두기'));
    expect(purposeColor(freePurpose('cafe'))).not.toBe(purposeColor('짐 두기'));
  });

  it('지도의 경로선·출발·도착·경유지 색과 겹치지 않는다', () => {
    const taken = [ROUTE_LINE_COLOR, ROUTE_LINE_CASING, START_GREEN, END_RED, STOP_RING, '#14B8A6' /* 검색 결과 핀 */];
    [...Object.values(PURPOSE_COLOR), ...Object.values(MEAL_COLOR)].forEach((c) => expect(taken).not.toContain(c));
  });

  it('아침·점심·저녁 색이 서로, 그리고 다른 종류 색과도 다르다', () => {
    const meals = Object.values(MEAL_COLOR);
    expect(new Set(meals).size).toBe(3);
    const others = Object.entries(PURPOSE_COLOR).filter(([k]) => k !== 'meal').map(([, c]) => c);
    meals.forEach((c) => expect(others).not.toContain(c));
  });

  it('장소 미정 식사 자리는 끼니별 색', () => {
    MEAL_SLOTS.forEach((s) => expect(purposeColor(mealPurpose(s))).toBe(MEAL_COLOR[s]));
  });

  it('autoMealPurpose: 경유지만 meal 목적 값, 출발·도착 핀과 식사 아닌 곳은 null', () => {
    expect(autoMealPurpose('mid', 'lunch')).toBe(mealPurpose('lunch'));
    expect(autoMealPurpose('mid', null)).toBeNull();
    expect(autoMealPurpose('start', 'lunch')).toBeNull();
    expect(autoMealPurpose('end', 'dinner')).toBeNull();
  });

});

describe('색 변환', () => {
  it('colorAlpha', () => {
    expect(colorAlpha('#7C5CFC', 0.28)).toBe('rgba(124,92,252,0.28)');
  });

  it('colorOnWhite(0.085)는 기존 숙소 들르기 카드 배경(#F4F1FE)과 각 채널 1 이내로 같다', () => {
    const got = colorOnWhite('#7C5CFC', 0.085);
    const want = '#F4F1FE';
    [1, 3, 5].forEach((i) => expect(Math.abs(parseInt(got.slice(i, i + 2), 16) - parseInt(want.slice(i, i + 2), 16))).toBeLessThanOrEqual(1));
  });

  it('인라인 CSS 변수에 종류별 색이 들어간다', () => {
    expect(purposeRowVars(mealPurpose('dinner'))).toContain('--rv:' + MEAL_COLOR.dinner);
    expect(purposeTimelineVars(freePurpose('cafe'))).toContain('--tl-c-revisit-icon:#A86B2D');
  });
});
