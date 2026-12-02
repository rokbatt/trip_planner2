import { describe, it, expect } from 'vitest';
import { shapeStoredPlan } from './routeStore';
import type { StoredDay, StoredStop } from './routeStore';
import type { DayShape } from '../trips/destinations';
import type { TripDestination } from '../types/database';

const st = (id: string): StoredStop => ({
  placeId: id, customName: null, customLat: null, customLng: null, arriveTime: null,
  memo: null, travelMode: null, purpose: null, customDwellMin: null,
});
const NEXT = { id: 'vie' } as unknown as TripDestination;

describe('shapeStoredPlan — 프라하 12/20 = 비엔나 12/20', () => {
  const prgShape: DayShape = { base: 0, count: 3, lastIndex: 2, absorbedNext: NEXT };
  const vieShape: DayShape = { base: 1, count: 3, lastIndex: 3, absorbedNext: null };

  it('프라하 마지막 날 뒤에 비엔나 day_index 0 정류지를 이어 붙인다', () => {
    const prg: StoredDay[] = [{ dayIndex: 2, stops: [st('hotelP'), st('castle')] }];
    const vie: StoredDay[] = [{ dayIndex: 0, stops: [st('station'), st('hotelV')] }, { dayIndex: 1, stops: [st('x')] }];
    const out = shapeStoredPlan(prg, vie, prgShape);
    expect(out.find((d) => d.dayIndex === 2)?.stops.map((s) => s.placeId)).toEqual(['hotelP', 'castle', 'station', 'hotelV']);
  });

  it('프라하 마지막 날이 비어 있어도 비엔나 첫 날 정류지가 그 날로 온다', () => {
    const out = shapeStoredPlan([], [{ dayIndex: 0, stops: [st('a')] }], prgShape);
    expect(out).toEqual([{ dayIndex: 2, stops: [st('a')] }]);
  });

  it('비엔나는 넘긴 day_index 0을 보이지 않는다', () => {
    const vie: StoredDay[] = [{ dayIndex: 0, stops: [st('a')] }, { dayIndex: 1, stops: [st('b')] }];
    expect(shapeStoredPlan(vie, null, vieShape).map((d) => d.dayIndex)).toEqual([1]);
  });

  it('합칠 게 없으면 그대로', () => {
    const prg: StoredDay[] = [{ dayIndex: 0, stops: [st('a')] }];
    expect(shapeStoredPlan(prg, [{ dayIndex: 0, stops: [] }], prgShape)).toEqual(prg);
  });
});
