/**
 * 목적지 공개 페이지 테스트 — 데이터가 앱이 아는 값인지, 페이지가 검색에 필요한 요소를 갖췄는지,
 * 글자가 HTML을 깨지 못하는지 본다.
 */
import { describe, expect, it } from 'vitest';
import { DESTINATIONS, destinationPaths } from './destinations';
import { destinationFiles, josa, renderDestinationPage, renderHubPage } from './destinationPage';
import { buildSitemap, PUBLIC_PATHS } from './seoFiles';
import { CURRENCIES } from '../utils/currencies';

describe('목적지 데이터', () => {
  it('슬러그는 소문자 영문이고 겹치지 않는다', () => {
    const slugs = DESTINATIONS.map((d) => d.slug);
    for (const s of slugs) expect(s).toMatch(/^[a-z]+$/);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('통화는 앱이 아는 코드이고, 공항 코드는 세 글자 대문자', () => {
    const codes = new Set(CURRENCIES.map((c) => c.code));
    for (const d of DESTINATIONS) {
      expect(codes.has(d.currency), `${d.slug} 통화`).toBe(true);
      expect(d.airports.length).toBeGreaterThan(0);
      for (const a of d.airports) expect(a.code).toMatch(/^[A-Z]{3}$/);
    }
  });

  it('모든 목적지에 명소·동네·소개가 충분히 있다(얇은 페이지 방지)', () => {
    for (const d of DESTINATIONS) {
      expect(d.landmarks.length, d.slug).toBeGreaterThanOrEqual(5);
      expect(d.areas.length, d.slug).toBeGreaterThanOrEqual(2);
      expect(d.intro.length, d.slug).toBeGreaterThan(40);
      expect(d.days, d.slug).toHaveLength(3);
      for (const day of d.days) expect(day.stops.length, d.slug).toBeGreaterThanOrEqual(2);
      expect(d.tips.length, d.slug).toBeGreaterThanOrEqual(3);
      expect(d.accent, d.slug).toMatch(/^#[0-9A-F]{6}$/i);
      expect(d.hook.length, d.slug).toBeGreaterThan(10);
    }
  });
});

describe('조사', () => {
  it('받침에 따라 은/는을 고른다', () => {
    expect(josa('방콕', '은', '는')).toBe('은');
    expect(josa('도쿄', '은', '는')).toBe('는');
    expect(josa('London', '은', '는')).toBe('는');
  });
});

describe('목적지 페이지', () => {
  const origin = 'https://mongsil.app';

  it('제목·설명·canonical·BreadcrumbList가 있고 스크립트 실행 코드는 없다', () => {
    for (const d of DESTINATIONS) {
      const html = renderDestinationPage(d, origin);
      expect(html).toContain(`<title>${d.name} 3일 여행 코스`);
      expect(html).toContain(`<link rel="canonical" href="${origin}/travel/${d.slug}/" />`);
      expect(html).toContain('"@type":"BreadcrumbList"');
      expect(html).toContain('<h1>');
      // 실행되는 스크립트는 없어야 한다(JSON-LD 데이터 블록만 허용)
      expect(html.match(/<script(?![^>]*application\/ld\+json)/g)).toBeNull();
    }
  });

  it('포인트 색은 형식이 맞지 않으면 기본 남색으로 바뀐다(style 속성 주입 방지)', () => {
    const html = renderDestinationPage({ ...DESTINATIONS[0], accent: 'red;background:url(x)' }, origin);
    expect(html).toContain('--accent:#0B2A5C');
    expect(html).not.toContain('url(x)');
  });

  it('글자에 들어온 꺾쇠·따옴표는 이스케이프된다', () => {
    const d = { ...DESTINATIONS[0], name: '<b>"x"</b>' };
    const html = renderDestinationPage(d, origin);
    expect(html).not.toContain('<b>"x"</b>');
    expect(html).toContain('&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
  });

  it('도메인을 몰라도(origin 빈 값) 페이지는 만들어진다', () => {
    expect(renderDestinationPage(DESTINATIONS[0], '')).toContain('href="/travel/tokyo/"');
  });

  it('허브는 모든 목적지로 링크한다', () => {
    const hub = renderHubPage(origin);
    for (const d of DESTINATIONS) expect(hub).toContain(`href="/travel/${d.slug}/"`);
  });

  it('빌드가 쓸 파일: 허브 1 + 목적지마다 1', () => {
    const files = destinationFiles(origin).map((f) => f.file);
    expect(files).toContain('travel/index.html');
    expect(files).toHaveLength(DESTINATIONS.length + 1);
  });

  it('사이트맵에 모든 목적지 주소가 들어간다', () => {
    const xml = buildSitemap(origin, [...PUBLIC_PATHS, ...destinationPaths()])!;
    for (const d of DESTINATIONS) expect(xml).toContain(`<loc>${origin}/travel/${d.slug}/</loc>`);
    expect(xml).toContain(`<loc>${origin}/travel/</loc>`);
  });
});
