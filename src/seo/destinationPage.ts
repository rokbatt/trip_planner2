/**
 * 목적지 공개 페이지의 HTML을 만드는 순수 함수. vite.config.ts가 빌드 때 dist/travel/…/index.html로 쓴다.
 *
 * 앱(index.html, 자바스크립트 필요)과 달리 이 페이지들은 서버가 글자를 그대로 내보내는 정적 HTML이다.
 * 그래서 검색 로봇이 자바스크립트 없이도 본문을 읽는다. 스크립트는 한 줄도 넣지 않는다.
 * 본문에 쓰는 값은 모두 destinations.ts에서 오고, 거기서 오는 글자는 여기서 이스케이프한다.
 */

import { CURRENCIES } from '../utils/currencies';
import { escapeHtml } from '../utils/html';
import { DESTINATIONS, type Destination } from './destinations';
import { normalizeOrigin } from './seoFiles';

const esc = escapeHtml;

function currencyLabel(code: string): string {
  const c = CURRENCIES.find((x) => x.code === code);
  return c ? `${c.name}(${c.code})` : code;
}

const STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f6f9fd;color:#0B2A5C;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif;line-height:1.75}
a{color:#1d5fb8}
header.top{background:#0B2A5C}
header.top a{display:block;max-width:760px;margin:0 auto;padding:14px 20px;color:#fff;font-weight:700;text-decoration:none}
main{max-width:760px;margin:0 auto;padding:28px 20px 56px}
h1{font-size:26px;line-height:1.35;margin:4px 0 12px}
h2{font-size:19px;margin:36px 0 10px}
p{margin:0 0 12px}
.crumb{font-size:13px;color:#4a6489}
.crumb a{color:inherit}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #d9e4f2;border-radius:10px;overflow:hidden}
th,td{padding:10px 12px;text-align:left;border-bottom:1px solid #e6eef9;font-size:15px;vertical-align:top}
th{width:30%;background:#eef4fb;font-weight:600}
tr:last-child th,tr:last-child td{border-bottom:0}
ul.list{list-style:none;margin:0;padding:0;background:#fff;border:1px solid #d9e4f2;border-radius:10px}
ul.list li{padding:11px 14px;border-bottom:1px solid #e6eef9}
ul.list li:last-child{border-bottom:0}
ul.list b{display:block}
ul.list span{font-size:14px;color:#4a6489}
ol.steps{padding-left:20px;margin:0}
ol.steps li{margin-bottom:8px}
.cta{display:inline-block;margin-top:8px;padding:13px 22px;background:#0B2A5C;color:#fff;font-weight:700;border-radius:10px;text-decoration:none}
.note{font-size:13px;color:#4a6489;margin-top:28px}
nav.more{margin-top:28px;font-size:15px}
nav.more a{display:inline-block;margin:0 10px 6px 0}
footer{border-top:1px solid #d9e4f2;padding:20px;text-align:center;font-size:13px;color:#4a6489}
footer a{margin:0 6px}
`;

const NOTE =
  '이 페이지의 기본 정보는 일반적으로 알려진 내용을 정리한 것이에요. 운영 시간·요금·교통·입국 조건은 바뀔 수 있으니 출발 전에 공식 안내를 꼭 확인해 주세요.';

function shell(opts: {
  origin: string;
  path: string;
  title: string;
  description: string;
  body: string;
  crumbs: Array<{ name: string; path: string }>;
}): string {
  const base = normalizeOrigin(opts.origin);
  const url = base + opts.path;
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: opts.crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: base + c.path,
    })),
  };
  // JSON 안의 "</script>"가 태그를 닫지 못하게 < 를 이스케이프한다
  const ldJson = JSON.stringify(ld).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(opts.description)}" />
<link rel="canonical" href="${esc(url)}" />
<meta name="theme-color" content="#0B2A5C" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="몽실이" />
<meta property="og:locale" content="ko_KR" />
<meta property="og:title" content="${esc(opts.title)}" />
<meta property="og:description" content="${esc(opts.description)}" />
<meta property="og:url" content="${esc(url)}" />
<meta property="og:image" content="${esc(base)}/hero.jpg" />
<script type="application/ld+json">${ldJson}</script>
<style>${STYLE}</style>
</head>
<body>
<header class="top"><a href="/">몽실이</a></header>
<main>
${opts.body}
</main>
<footer><a href="/travel/">여행지 목록</a><a href="/terms">이용약관</a><a href="/privacy">개인정보처리방침</a></footer>
</body>
</html>
`;
}

export function destinationTitle(d: Destination): string {
  return `${d.name} 여행 계획 — 가볼 만한 곳과 기본 정보 | 몽실이`;
}

export function destinationDescription(d: Destination): string {
  const places = d.landmarks.slice(0, 3).map((l) => l.name).join('·');
  return `${d.name} 여행을 준비한다면 — ${places} 같은 대표 명소와 통화·시차·전원 같은 기본 정보, 친구와 함께 일정을 짜는 순서를 정리했어요.`;
}

export function renderDestinationPage(d: Destination, origin: string): string {
  const airports = d.airports.map((a) => `${esc(a.name)} ${esc(a.code)}`).join(', ');
  const others = DESTINATIONS.filter((x) => x.slug !== d.slug)
    .map((x) => `<a href="/travel/${esc(x.slug)}/">${esc(x.name)}</a>`)
    .join('');

  const body = `<p class="crumb"><a href="/">몽실이</a> › <a href="/travel/">여행지</a> › ${esc(d.name)}</p>
<h1>${esc(d.name)} 여행 계획 — 가볼 만한 곳과 기본 정보</h1>
<p>${esc(d.intro)}</p>
<p>${esc(d.season)}</p>

<h2>${esc(d.name)} 기본 정보</h2>
<table>
<tr><th>나라</th><td>${esc(d.country)}</td></tr>
<tr><th>통화</th><td>${esc(currencyLabel(d.currency))}</td></tr>
<tr><th>시차</th><td>${esc(d.timeDiff)}</td></tr>
<tr><th>전원</th><td>${esc(d.power)}</td></tr>
<tr><th>언어</th><td>${esc(d.language)}</td></tr>
<tr><th>주요 공항</th><td>${airports}</td></tr>
</table>

<h2>${esc(d.name)}의 대표 명소</h2>
<ul class="list">
${d.landmarks.map((l) => `<li><b>${esc(l.name)}</b><span>${esc(l.note)}</span></li>`).join('\n')}
</ul>

<h2>어느 동네에 머물까요</h2>
<p>숙소는 가고 싶은 곳이 모인 동네를 먼저 정한 뒤 고르면 이동이 줄어요. 후보로 많이 꼽히는 동네예요.</p>
<ul class="list">
${d.areas.map((a) => `<li><b>${esc(a.name)}</b><span>${esc(a.note)}</span></li>`).join('\n')}
</ul>

<h2>몽실이로 ${esc(d.name)} 여행 짜는 순서</h2>
<ol class="steps">
<li>아이디어 보드에 가고 싶은 곳을 자유롭게 모아요. 일행도 같은 보드에 함께 올릴 수 있어요.</li>
<li>모은 곳 중에서 후보를 추리고, 숙소를 비교해 정해요.</li>
<li>지도에서 날짜별 동선을 짜요. 가까운 곳끼리 묶으면 이동이 줄어요.</li>
<li>여행 중에는 오늘 일정과 주변 정보, 지출 기록만 모아서 봐요.</li>
</ol>
<p><a class="cta" href="/">몽실이에서 ${esc(d.name)} 계획 시작하기</a></p>

<p class="note">${esc(NOTE)}</p>
<nav class="more" aria-label="다른 여행지">${others}</nav>`;

  return shell({
    origin,
    path: `/travel/${d.slug}/`,
    title: destinationTitle(d),
    description: destinationDescription(d),
    body,
    crumbs: [
      { name: '몽실이', path: '/' },
      { name: '여행지', path: '/travel/' },
      { name: d.name, path: `/travel/${d.slug}/` },
    ],
  });
}

export function renderHubPage(origin: string): string {
  const byCountry = new Map<string, Destination[]>();
  for (const d of DESTINATIONS) byCountry.set(d.country, [...(byCountry.get(d.country) ?? []), d]);
  const groups = [...byCountry.entries()]
    .map(
      ([country, list]) =>
        `<h2>${esc(country)}</h2>\n<ul class="list">\n${list
          .map(
            (d) =>
              `<li><b><a href="/travel/${esc(d.slug)}/">${esc(d.name)}</a></b><span>${esc(
                d.landmarks.slice(0, 3).map((l) => l.name).join(' · '),
              )}</span></li>`,
          )
          .join('\n')}\n</ul>`,
    )
    .join('\n');

  const body = `<p class="crumb"><a href="/">몽실이</a> › 여행지</p>
<h1>여행지별 계획 가이드</h1>
<p>가고 싶은 여행지의 대표 명소와 기본 정보를 한눈에 보고, 친구와 함께 일정을 짜 보세요.</p>
${groups}
<p class="note">${esc(NOTE)}</p>`;

  return shell({
    origin,
    path: '/travel/',
    title: '여행지별 계획 가이드 | 몽실이',
    description: '도쿄·오사카·방콕·파리·프라하 등 인기 여행지의 대표 명소와 기본 정보, 친구와 함께 일정을 짜는 순서를 정리했어요.',
    body,
    crumbs: [
      { name: '몽실이', path: '/' },
      { name: '여행지', path: '/travel/' },
    ],
  });
}

/** 빌드가 쓸 파일 목록 — 경로는 dist 기준 */
export function destinationFiles(origin: string): Array<{ file: string; html: string }> {
  return [
    { file: 'travel/index.html', html: renderHubPage(origin) },
    ...DESTINATIONS.map((d) => ({ file: `travel/${d.slug}/index.html`, html: renderDestinationPage(d, origin) })),
  ];
}
