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
