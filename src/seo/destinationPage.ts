/**
 * 목적지 공개 페이지의 HTML을 만드는 순수 함수. vite.config.ts가 빌드 때 dist/travel/…/index.html로 쓴다.
 *
 * 앱(index.html, 자바스크립트 필요)과 달리 이 페이지들은 서버가 글자를 그대로 내보내는 정적 HTML이다.
 * 그래서 검색 로봇이 자바스크립트 없이도 본문을 읽는다. 실행되는 스크립트는 한 줄도 넣지 않는다(JSON-LD 데이터만).
 * 본문에 쓰는 값은 모두 destinations.ts에서 오고, 거기서 오는 글자는 여기서 이스케이프한다.
 *
 * 디자인: 랜딩과 같은 남색(#0B2A5C) 바탕에 도시마다 포인트 색(accent)을 하나씩 준다.
 * 큰 제목은 굵게 크게, 영문 도시 이름은 랜딩에서 쓰는 Instrument Serif 이탤릭으로 장식한다.
 */

import { CURRENCIES } from '../utils/currencies';
import { escapeHtml } from '../utils/html';
import { DESTINATIONS, type Destination } from './destinations';
import { normalizeOrigin } from './seoFiles';

const esc = escapeHtml;

/** accent는 데이터에서 오지만 style 속성에 들어가므로 형식을 한 번 더 확인한다 */
function safeColor(c: string): string {
  return /^#[0-9A-Fa-f]{6}$/.test(c) ? c : '#0B2A5C';
}

/** 이름 끝 글자에 받침이 있으면 a(은), 없으면 b(는) — "방콕은", "도쿄는" */
export function josa(word: string, withFinal: string, withoutFinal: string): string {
  const c = word.charCodeAt(word.length - 1);
  if (c < 0xac00 || c > 0xd7a3) return withoutFinal;
  return (c - 0xac00) % 28 ? withFinal : withoutFinal;
}

function currencyLabel(code: string): string {
  const c = CURRENCIES.find((x) => x.code === code);
  return c ? `${c.name}(${c.code})` : code;
}

const STYLE = `
:root{color-scheme:light;--navy:#0B2A5C;--ink:#17212B;--sub:#5B6878;--line:#E3EAF3;--bg:#F7F9FC;--accent:#0B2A5C}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:"Pretendard",-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif;line-height:1.7;letter-spacing:-.01em;word-break:keep-all}
a{color:inherit}
.wrap{max-width:880px;margin:0 auto;padding:0 20px}
.serif{font-family:"Instrument Serif",Georgia,serif;font-style:italic;font-weight:400;letter-spacing:0}

/* 상단 바 */
.top{position:sticky;top:0;z-index:5;background:rgba(255,255,255,.92);backdrop-filter:saturate(160%) blur(14px);-webkit-backdrop-filter:saturate(160%) blur(14px);border-bottom:1px solid var(--line)}
.top .wrap{display:flex;align-items:center;justify-content:space-between;height:60px}
.brand{display:inline-flex;align-items:center;gap:8px;font-size:19px;font-weight:800;letter-spacing:-.04em;color:var(--navy);text-decoration:none}
.brand img{width:28px;height:28px;display:block}
.top-cta{font-size:14px;font-weight:700;color:#fff;background:var(--navy);padding:8px 14px;border-radius:999px;text-decoration:none}

/* 첫 화면 */
.hero{position:relative;overflow:hidden;color:#fff;background:linear-gradient(135deg,var(--accent) 0%,var(--navy) 100%)}
.hero::after{content:"";position:absolute;inset:0;background:radial-gradient(60% 80% at 100% 0%,rgba(255,255,255,.16),transparent 60%);pointer-events:none}
.hero .wrap{position:relative;z-index:1;padding-top:28px;padding-bottom:44px}
.crumb{font-size:13px;opacity:.78;margin:0 0 28px}
.crumb a{text-decoration:none}
.crumb a:hover{text-decoration:underline}
.eyebrow{display:inline-block;font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;padding:5px 10px;border:1px solid rgba(255,255,255,.4);border-radius:999px;margin:0 0 14px}
h1{margin:0;font-weight:900;letter-spacing:-.05em;line-height:1.05}
h1 .city{display:block;font-size:clamp(52px,13vw,104px)}
h1 .what{display:block;font-size:clamp(19px,4.4vw,26px);font-weight:700;letter-spacing:-.03em;margin-top:10px;opacity:.92}
.en{position:absolute;right:16px;bottom:-14px;font-size:clamp(64px,17vw,150px);line-height:1;opacity:.14;white-space:nowrap;pointer-events:none}
.hook{margin:22px 0 0;font-size:clamp(17px,3.8vw,21px);font-weight:600;line-height:1.55;max-width:34em}

/* 본문 */
main .wrap{padding-top:8px;padding-bottom:64px}
section{margin-top:44px}
h2{font-size:clamp(22px,5vw,28px);font-weight:800;letter-spacing:-.04em;line-height:1.3;margin:0 0 6px}
h2 em{font-style:normal;color:var(--accent)}
.kicker{font-size:13px;font-weight:700;color:var(--accent);letter-spacing:.04em;margin:0 0 6px}
.lead{font-size:17px;margin:0 0 10px}
.muted{color:var(--sub)}

/* 기본 정보 타일 */
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:-28px;position:relative;z-index:2}
.fact{background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px 16px;box-shadow:0 6px 20px rgba(11,42,92,.06)}
.fact b{display:block;font-size:12px;font-weight:700;color:var(--sub);letter-spacing:.02em;margin-bottom:2px}
.fact span{font-size:15px;font-weight:700;line-height:1.45}
@media(min-width:720px){.facts{grid-template-columns:repeat(3,minmax(0,1fr))}}

/* 3일 코스 */
.days{display:grid;gap:14px;margin-top:18px}
.day{background:#fff;border:1px solid var(--line);border-radius:18px;padding:20px;border-top:4px solid var(--accent)}
.day-head{display:flex;align-items:baseline;gap:12px;margin-bottom:10px}
.day-no{font-size:44px;line-height:1;color:var(--accent)}
.day-title{font-size:19px;font-weight:800;letter-spacing:-.03em}
.stops{display:flex;flex-wrap:wrap;gap:6px 4px;margin:0 0 12px;padding:0;list-style:none}
.stops li{font-size:14px;font-weight:600;background:#F1F5FA;border-radius:8px;padding:4px 9px}
.stops li+li::before{content:"→";color:var(--sub);margin-right:6px;font-weight:400}
.stops li+li{background:transparent;padding-left:0}
.stops li+li span{background:#F1F5FA;border-radius:8px;padding:4px 9px}
.stops li.alt::before{content:"또는";font-size:13px}
.day p{margin:0;font-size:15px;color:var(--sub)}
@media(min-width:720px){.days{grid-template-columns:repeat(3,minmax(0,1fr))}}

/* 명소 */
.spots{display:grid;gap:10px;margin:18px 0 0;padding:0;list-style:none;counter-reset:s}
.spots li{display:flex;gap:14px;align-items:flex-start;background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px 16px}
.spots li::before{counter-increment:s;content:counter(s,decimal-leading-zero);font-family:"Instrument Serif",Georgia,serif;font-style:italic;font-size:26px;line-height:1;color:var(--accent);min-width:30px}
.spots b{display:block;font-size:16px}
.spots span{font-size:14px;color:var(--sub)}
@media(min-width:720px){.spots{grid-template-columns:repeat(2,minmax(0,1fr))}}

/* 동네 */
.areas{display:grid;gap:10px;margin-top:16px}
.area{border-left:4px solid var(--accent);background:#fff;border-radius:0 14px 14px 0;padding:12px 16px;border-top:1px solid var(--line);border-right:1px solid var(--line);border-bottom:1px solid var(--line)}
.area b{font-size:16px}
.area span{display:block;font-size:14px;color:var(--sub)}

/* 알아두면 편한 것 */
.tips{margin:16px 0 0;padding:0;list-style:none;display:grid;gap:10px}
.tips li{position:relative;padding:14px 16px 14px 44px;background:#fff;border:1px solid var(--line);border-radius:14px;font-size:15px}
.tips li::before{content:"!";position:absolute;left:14px;top:14px;width:20px;height:20px;border-radius:50%;background:var(--accent);color:#fff;font-size:13px;font-weight:800;text-align:center;line-height:20px}

/* 몽실이로 짜기 */
.plan{margin-top:52px;background:var(--navy);color:#fff;border-radius:22px;padding:28px 22px;position:relative;overflow:hidden}
.plan::before{content:"";position:absolute;right:-60px;top:-60px;width:200px;height:200px;border-radius:50%;background:var(--accent);opacity:.55}
.plan>*{position:relative}
.plan h2{color:#fff}
.plan h2 em{color:#9CCBFF}
.plan ol{margin:16px 0 22px;padding-left:20px}
.plan li{margin-bottom:8px;font-size:15px;opacity:.94}
.cta{display:inline-block;background:#fff;color:var(--navy);font-weight:800;padding:14px 22px;border-radius:12px;text-decoration:none;font-size:16px}

.note{font-size:13px;color:var(--sub);margin-top:28px}
.more{margin-top:36px}
.more h2{font-size:18px}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.chips a{text-decoration:none;font-size:14px;font-weight:600;background:#fff;border:1px solid var(--line);border-radius:999px;padding:7px 13px}
.chips a:hover{border-color:var(--navy)}
footer{border-top:1px solid var(--line);padding:22px 20px 32px;text-align:center;font-size:13px;color:var(--sub)}
footer a{margin:0 7px;text-decoration:none}
footer a:hover{text-decoration:underline}

/* 허브 */
.grid{display:grid;gap:12px;margin-top:16px}
.card{display:block;text-decoration:none;background:#fff;border:1px solid var(--line);border-radius:18px;overflow:hidden;transition:transform .15s}
.card:hover{transform:translateY(-2px)}
.card-top{background:linear-gradient(135deg,var(--c) 0%,var(--navy) 130%);color:#fff;padding:18px 18px 16px;position:relative;overflow:hidden}
.card-top strong{display:block;font-size:30px;font-weight:900;letter-spacing:-.05em;line-height:1.1}
.card-top .serif{position:absolute;right:12px;bottom:-6px;font-size:44px;opacity:.22;white-space:nowrap}
.card-body{padding:12px 18px 16px;font-size:14px;color:var(--sub)}
@media(min-width:620px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(min-width:880px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
`;

const NOTE =
  '기본 정보와 코스는 일반적으로 알려진 내용을 바탕으로 정리했어요. 운영 시간·요금·교통·입국 조건은 바뀔 수 있으니 출발 전에 공식 안내를 꼭 확인해 주세요.';

function shell(opts: {
  origin: string;
  path: string;
  title: string;
  description: string;
  accent: string;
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
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="몽실이" />
<meta property="og:locale" content="ko_KR" />
<meta property="og:title" content="${esc(opts.title)}" />
<meta property="og:description" content="${esc(opts.description)}" />
<meta property="og:url" content="${esc(url)}" />
<meta property="og:image" content="${esc(base)}/hero.jpg" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap" rel="stylesheet" />
<script type="application/ld+json">${ldJson}</script>
<style>${STYLE}</style>
</head>
<body style="--accent:${safeColor(opts.accent)}">
<header class="top"><div class="wrap"><a class="brand" href="/"><img src="/favicon.svg" alt="" width="28" height="28" />몽실이</a><a class="top-cta" href="/">여행 만들기</a></div></header>
${opts.body}
<footer><a href="/travel/">여행지 전체</a><a href="/terms">이용약관</a><a href="/privacy">개인정보처리방침</a></footer>
</body>
</html>
`;
}

export function destinationTitle(d: Destination): string {
  return `${d.name} 3일 여행 코스와 준비 정보 | 몽실이`;
}

export function destinationDescription(d: Destination): string {
  return `${d.hook} ${d.name} 3일 코스, 꼭 들를 곳, 묵을 동네, 통화·시차·전원까지 정리했어요.`;
}

function dayHtml(day: Destination['days'][number], i: number): string {
  // "또는 …"으로 시작하는 칸은 다음 순서가 아니라 대안이라 화살표 대신 "또는"을 붙인다
  const stops = day.stops
    .map((s, j) => {
      if (j === 0) return `<li>${esc(s)}</li>`;
      const alt = s.startsWith('또는 ');
      return `<li${alt ? ' class="alt"' : ''}><span>${esc(alt ? s.slice(3) : s)}</span></li>`;
    })
    .join('');
  return `<article class="day">
<div class="day-head"><span class="day-no serif">${i + 1}</span><span class="day-title">${esc(day.title)}</span></div>
<ul class="stops">${stops}</ul>
<p>${esc(day.note)}</p>
</article>`;
}

export function renderDestinationPage(d: Destination, origin: string): string {
  const airports = d.airports.map((a) => `${esc(a.name)} ${esc(a.code)}`).join(' · ');
  const others = DESTINATIONS.filter((x) => x.slug !== d.slug)
    .map((x) => `<a href="/travel/${esc(x.slug)}/">${esc(x.name)}</a>`)
    .join('');
  const name = esc(d.name);

  const body = `<section class="hero" style="margin:0">
<div class="wrap">
<p class="crumb"><a href="/">몽실이</a> › <a href="/travel/">여행지</a> › ${name}</p>
<p class="eyebrow">${esc(d.country)} · ${esc(d.nameEn)}</p>
<h1><span class="city">${name}</span><span class="what">3일 여행 코스와 준비 정보</span></h1>
<p class="hook">${esc(d.hook)}</p>
</div>
<span class="en serif" aria-hidden="true">${esc(d.nameEn)}</span>
</section>

<main><div class="wrap">
<div class="facts">
<div class="fact"><b>통화</b><span>${esc(currencyLabel(d.currency))}</span></div>
<div class="fact"><b>시차</b><span>${esc(d.timeDiff)}</span></div>
<div class="fact"><b>전원</b><span>${esc(d.power)}</span></div>
<div class="fact"><b>언어</b><span>${esc(d.language)}</span></div>
<div class="fact"><b>주요 공항</b><span>${airports}</span></div>
<div class="fact"><b>나라</b><span>${esc(d.country)}</span></div>
</div>

<section>
<p class="kicker">먼저 알고 가기</p>
<h2>${name}${josa(d.name, '은', '는')} 이렇게 다녀요</h2>
<p class="lead">${esc(d.intro)}</p>
<p class="muted">${esc(d.season)}</p>
</section>

<section>
<p class="kicker">3일 코스</p>
<h2>처음 가는 ${name}, <em>3일이면 이렇게</em></h2>
<p class="muted">날짜마다 한 동네씩 묶었어요. 일행과 취향에 맞게 빼고 더해 보세요.</p>
<div class="days">
${d.days.map(dayHtml).join('\n')}
</div>
</section>

<section>
<p class="kicker">꼭 들를 곳</p>
<h2>${name} 대표 명소</h2>
<ol class="spots">
${d.landmarks.map((l) => `<li><div><b>${esc(l.name)}</b><span>${esc(l.note)}</span></div></li>`).join('\n')}
</ol>
</section>

<section>
<p class="kicker">어디서 묵을까</p>
<h2>숙소는 <em>동네부터</em> 정해요</h2>
<p class="muted">가고 싶은 곳이 몰린 동네를 먼저 고르면 이동이 확 줄어요.</p>
<div class="areas">
${d.areas.map((a) => `<div class="area"><b>${esc(a.name)}</b><span>${esc(a.note)}</span></div>`).join('\n')}
</div>
</section>

<section>
<p class="kicker">알아두면 편한 것</p>
<h2>${name} 여행 팁</h2>
<ul class="tips">
${d.tips.map((t) => `<li>${esc(t)}</li>`).join('\n')}
</ul>
</section>

<section class="plan">
<h2>${name} 일정, <em>친구랑 같이</em> 짜 볼까요</h2>
<ol>
<li>가고 싶은 곳을 아이디어 보드에 막 던져 놓아요. 일행도 같은 보드에 바로 올려요.</li>
<li>그중에서 후보를 추리고, 숙소를 비교해서 정해요.</li>
<li>지도에서 날짜별 동선을 짜요. 위 3일 코스처럼 가까운 곳끼리 묶이게요.</li>
<li>여행 중엔 오늘 일정, 주변 맛집, 같이 쓴 돈만 휴대폰으로 봐요.</li>
</ol>
<a class="cta" href="/">몽실이에서 ${name} 여행 만들기</a>
</section>

<p class="note">${esc(NOTE)}</p>

<nav class="more" aria-label="다른 여행지">
<h2>다른 여행지도 볼까요</h2>
<div class="chips">${others}</div>
</nav>
</div></main>`;

  return shell({
    origin,
    path: `/travel/${d.slug}/`,
    title: destinationTitle(d),
    description: destinationDescription(d),
    accent: d.accent,
    body,
    crumbs: [
      { name: '몽실이', path: '/' },
      { name: '여행지', path: '/travel/' },
      { name: d.name, path: `/travel/${d.slug}/` },
    ],
  });
}

export function renderHubPage(origin: string): string {
  const cards = DESTINATIONS.map(
    (d) => `<a class="card" href="/travel/${esc(d.slug)}/" style="--c:${safeColor(d.accent)}">
<div class="card-top"><strong>${esc(d.name)}</strong><span class="serif" aria-hidden="true">${esc(d.nameEn)}</span></div>
<div class="card-body">${esc(d.hook)}</div>
</a>`,
  ).join('\n');

  const body = `<section class="hero" style="margin:0">
<div class="wrap">
<p class="crumb"><a href="/">몽실이</a> › 여행지</p>
<p class="eyebrow">${DESTINATIONS.length} cities</p>
<h1><span class="city" style="font-size:clamp(44px,11vw,88px)">어디로 가요?</span><span class="what">도시별 3일 코스와 준비 정보</span></h1>
<p class="hook">처음 가는 도시라면 하루에 한 동네씩. 도시마다 3일 코스와 묵을 동네, 알아두면 편한 것을 모았어요.</p>
</div>
<span class="en serif" aria-hidden="true">Travel</span>
</section>
<main><div class="wrap">
<section>
<p class="kicker">${DESTINATIONS.length}개 도시</p>
<h2>여행지 고르기</h2>
<div class="grid">
${cards}
</div>
</section>
<p class="note">${esc(NOTE)}</p>
</div></main>`;

  return shell({
    origin,
    path: '/travel/',
    title: '도시별 3일 여행 코스 | 몽실이',
    description: `도쿄·오사카·방콕·파리·프라하 등 ${DESTINATIONS.length}개 도시의 3일 코스, 꼭 들를 곳, 묵을 동네, 여행 팁을 모았어요.`,
    accent: '#0B2A5C',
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
