import { describe, it, expect } from 'vitest';
import { sharesBoundaryDay } from './destinations';
import type { TripDestination } from '../types/database';

const d = (start: string | null, end: string | null) => ({ start_date: start, end_date: end }) as unknown as TripDestination;

describe('sharesBoundaryDay — 앞 여행지에서 넘어오는 날', () => {
  it('프라하 12/18~12/20 다음 비엔나 12/20 시작이면 넘어오는 날', () => {
    expect(sharesBoundaryDay(d('2026-12-18', '2026-12-20'), d('2026-12-20', '2026-12-23'))).toBe(true);
  });
  it('하루라도 떨어져 있거나 앞 여행지가 없거나 날짜가 비면 아니다', () => {
    expect(sharesBoundaryDay(d('2026-12-18', '2026-12-20'), d('2026-12-21', '2026-12-23'))).toBe(false);
    expect(sharesBoundaryDay(undefined, d('2026-12-20', null))).toBe(false);
    expect(sharesBoundaryDay(d('2026-12-18', null), d('2026-12-20', null))).toBe(false);
    expect(sharesBoundaryDay(d('2026-12-18', '2026-12-20'), d(null, null))).toBe(false);
  });
});

import { destDayShape, dayNumberOffsetFor } from './destinations';
import type { Trip } from '../types/database';

const dd = (id: string, start: string, end: string) =>
  ({ id, name: id, start_date: start, end_date: end, trip_id: 't', sort_order: 0 }) as unknown as TripDestination;
const TRIP = { id: 't', start_date: '2026-12-18', end_date: '2026-12-24' } as unknown as Trip;
const PRG = dd('prg', '2026-12-18', '2026-12-20'); // 2박 → DAY 3개
const VIE = dd('vie', '2026-12-20', '2026-12-23'); // 3박 → DAY 4개 (첫 날은 프라하 마지막 날과 같은 하루)

describe('destDayShape — 여행지가 바뀌는 날은 하루', () => {
  it('프라하는 12/20(마지막 날)에 비엔나 첫 날을 합쳐 받는다', () => {
    const s = destDayShape([VIE, PRG], 'prg', TRIP);
    expect(s).toMatchObject({ base: 0, count: 3, lastIndex: 2 });
    expect(s.absorbedNext?.id).toBe('vie');
  });
  it('비엔나는 12/20을 프라하에 넘기고 12/21부터 3일', () => {
    const s = destDayShape([VIE, PRG], 'vie', TRIP);
    expect(s).toMatchObject({ base: 1, count: 3, lastIndex: 3 });
    expect(s.absorbedNext).toBeNull();
  });
  it('날짜가 떨어져 있으면 합치지 않는다', () => {
    const far = dd('vie', '2026-12-21', '2026-12-23');
    expect(destDayShape([PRG, far], 'prg', TRIP).absorbedNext).toBeNull();
    expect(destDayShape([PRG, far], 'vie', TRIP).base).toBe(0);
  });
  it('DAY 번호: 비엔나는 프라하 3일 뒤인 DAY 4부터 (12/20은 DAY 3 하나)', () => {
    expect(dayNumberOffsetFor([PRG, VIE], 'vie', TRIP)).toBe(3);
    expect(dayNumberOffsetFor([PRG, VIE], 'prg', TRIP)).toBe(0);
  });

  it('한 여행지만 보는 화면에선 빈도 12/20(DAY 3)부터 — 그 날은 프라하 마지막 날 행을 같이 쓴다', () => {
    const s = destDayShape([PRG, VIE], 'vie', TRIP, { showSharedFirst: true });
    expect(s).toMatchObject({ base: 0, count: 4, lastIndex: 3 });
    expect(s.sharedPrev?.dest.id).toBe('prg');
    expect(s.sharedPrev?.lastIndex).toBe(2);
    expect(dayNumberOffsetFor([PRG, VIE], 'vie', TRIP) - 1).toBe(2); // 빈 첫 DAY = DAY 3
  });
});
