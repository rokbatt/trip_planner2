import { describe, it, expect } from 'vitest';
import { isGoogleMapsUrl, isShortMapsUrl, parseMapsUrl } from './mapsLink';

describe('구글 지도 링크 판별', () => {
  it('지도 주소만 링크로 본다', () => {
    expect(isGoogleMapsUrl('https://maps.app.goo.gl/abc123')).toBe(true);
    expect(isGoogleMapsUrl('https://www.google.com/maps/place/Accademia/@45.43,12.32,17z')).toBe(true);
    expect(isGoogleMapsUrl('https://www.google.co.kr/maps/search/?api=1&query=x')).toBe(true);
    expect(isGoogleMapsUrl('https://www.google.com/search?q=accademia')).toBe(false);
    expect(isGoogleMapsUrl('https://evil.com/maps/place/x')).toBe(false);
    expect(isGoogleMapsUrl('Accademia')).toBe(false);
  });
  it('짧은 링크 구분', () => {
    expect(isShortMapsUrl('https://maps.app.goo.gl/abc')).toBe(true);
    expect(isShortMapsUrl('https://www.google.com/maps/place/x')).toBe(false);
  });
});

describe('주소에서 이름·좌표 읽기', () => {
  it('place 경로', () => {
    const r = parseMapsUrl('https://www.google.com/maps/place/Accademia+(Venice+Water+Bus+Stop)/@45.4312,12.3283,17z/data=!3d45.4310!4d12.3280');
    expect(r.name).toBe('Accademia (Venice Water Bus Stop)');
    expect(r.lat).toBe(45.431);
    expect(r.lng).toBe(12.328);
  });
  it('한글 이름(퍼센트 인코딩)', () => {
    expect(parseMapsUrl('https://www.google.com/maps/place/%EC%95%84%EC%B9%B4%EB%8D%B0%EB%AF%B8%EC%95%84/@45.4,12.3,15z').name).toBe('아카데미아');
  });
  it('query 파라미터와 좌표만 있는 검색', () => {
    expect(parseMapsUrl('https://www.google.com/maps/search/?api=1&query=Rialto+Bridge').name).toBe('Rialto Bridge');
    expect(parseMapsUrl('https://www.google.com/maps?q=45.43,12.33').name).toBeNull();
  });
});
