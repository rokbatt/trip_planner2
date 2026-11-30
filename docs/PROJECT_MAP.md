# 몽실이 프로젝트 지도

코드를 고치러 들어온 세션이 **파일을 덜 읽고 바로 찾아가게** 만든 길잡이예요. 이유·규칙·함정은 `Claude.md`, 이 문서는 "어디에 뭐가 있나"만 적어요.
마지막 갱신: 2026-11-30 (main `3a92854`). 구조가 바뀌면 이 표도 같이 고쳐요.

## 1. 읽는 순서 (토큰 아끼기)

1. 이 문서에서 **파일을 정한다** → 2. 큰 파일은 통째로 읽지 말고 `Grep`으로 줄 번호를 찾아 `Read`의 `offset/limit`로 필요한 곳만 → 3. 고친 뒤 **관련 테스트 파일만** `npx vitest run <경로>` → 4. PR 올리기 전에 한 번만 전체(`tsc` + `vitest` + `build`).
- 5천 줄짜리(`mobile.ts`·`shortlist.ts`)·4천 줄(`route.ts`)은 절대 통째로 읽지 않는다.
- 같은 값이 여러 화면에 보이면 **단일 기준 파일**부터(`Claude.md` 5장 맨 위 표).
- 위치를 모르겠으면 코드 지도 질의(아래 5장)를 먼저 — 파일을 열어 보는 것보다 싸다.

## 2. 화면(게이트)별 파일

| 게이트 · 기능 | 폴더 | 큰 파일(줄 수) | 숫자·규칙만 있는 파일 |
|---|---|---|---|
| IDEAS (브레인스토밍·지도·펜·영역 검색) | `src/board/` | `board.ts`(3.3k) · `areaSearch.ts` | `areaModel.ts`, `penModel.ts` |
| STAY (지역·숙소·확정) | `src/shortlist/` | `shortlist.ts`(5.7k) | |
| ROUTE (동선·AI 일정) | `src/route/` | `route.ts`(4.5k) | `planModel.ts`(코드가 정하는 일정 틀) |
| TIMELINE (날짜별 시각표) | `src/timeline/` | `timeline.ts`(2.5k) | `dayModel.ts` |
| Companion (폰, 일정·주변·지갑·가이드·일행) | `src/mobile/` | `mobile.ts`(5.9k) · `guide.ts` | `receiptImport.ts`, `geo.ts`, `directions.ts` |
| 경비 | `src/expense/` | `expense.ts`(2k) | `expenseModel.ts` |
| 서류·메모 | `src/docs/` | `docs.ts` · `notes.ts` | `docsStore.ts` |
| 체크리스트 · 링크 · 채팅 · 댓글 | `src/checklist/` `links/` `chat/` `comments/` | `checklist.ts` | `checklistModel.ts` |
| AI 어시스턴트 | `src/assistant/` | `assistant.ts` | |
| 여행 목록·만들기·참여·나가기 | `src/trips/` | `trip-list.ts` | `leaveTrip.ts`, `airports.ts` |
| 로그인·랜딩 · 약관 | `src/auth/` · `src/legal/` | `auth.ts` · `legal.ts` | `versions.ts`, `business.ts` |
| 요금제·결제 | `src/pay/` | `pro.ts`(요금제 화면·비교표) | `products.ts`(금액·기간 단일 기준) |
| 온보딩·도움말 | `src/onboarding/` | `helpContent.ts` | `tourContent.ts` |
| 검색 노출(SEO) | `src/seo/` | `destinations.ts`(목적지 20곳 내용) | `destinationPage.ts`, `seoFiles.ts` |
| 앱 뼈대 | `src/main.ts` `router.ts` `store.ts` `workspace/` | `workspace.ts` | |
| 공용 도구 | `src/utils/` | | `html.ts`(이스케이프 한 곳), `currencies.ts`, `travelEstimate.ts`, `apiFetch.ts` |
| 오프라인·PWA | `src/offline/` `src/pwa/` | | `sw-template.js` |

## 3. 서버

| 무엇 | 어디 | 메모 |
|---|---|---|
| 진입·cron·알림·결제 | `worker/index.ts` `routes.ts`(주소 표) `auth.ts` `notify.ts` `pay.ts` `weatherAlert.ts` | `/api/*`만 Worker를 먼저 거침 |
| AI 묶음(`kind`로 분기) | `api/ai.ts`(2.3k줄) | 하루 상한·연타 상한(`BURST_LIMITS`)·무료 횟수(`DAY_DETAIL_FREE_DAILY`·`GUIDE_SAMPLE_DAILY`)가 여기. `Grep "kind === '"`로 찾기 |
| 장소·길·환율·사진 | `api/nearby-search.ts` `route-matrix.ts` `exchange-rate.ts` `cache-photo.ts` `hotel-score.ts` `destination-zones.ts` `monthly-picks.ts` | 각 파일 자립형 |
| 정리 작업 | `api/cleanup-search-cache.ts` | 매일 03:00 UTC |
| 헤더·캐시 | `public/_headers` | |
| 빌드·사이트맵·소스맵 | `vite.config.ts` | `seoFilesPlugin`이 `/travel/` 페이지와 사이트맵을 씀 |

## 4. DB · 문서

- 테이블·함수 정의는 `supabase/*.sql`(한 줄에 한 구문). 실행은 사용자가 Supabase 대시보드에서. 새 테이블이면 RLS까지 같이.
- 타입은 `src/types/database.ts`(1k줄 — 필요한 테이블만 `Grep`).
- 문서: `Claude.md`(규칙) · `docs/LAUNCH_HANDOFF.md`(사용자 할 일) · `docs/COMMERCIAL_READINESS.md`(체크리스트·무료/PRO 표) · `docs/PAYMENT_*.md` · `docs/CLOUDFLARE_MIGRATION.md` · `docs/MOBILE_STRATEGY.md`.
- 같은 사실이 흩어진 곳: 무료/PRO 횟수는 코드 상수 + `pro.ts` 비교표 + `helpContent.ts` + `legal.ts` 12조 + `COMMERCIAL_READINESS.md` 표. **하나를 고치면 다섯 곳을 확인.**

## 5. 코드 지도(Graphify) — 파일 열기 전에 먼저 묻는다

`graphify`는 코드를 구조로 읽어(함수·호출·가져오기) 그래프로 만드는 도구예요. 코드 쪽은 **AI 호출 없이 로컬에서** 돌아서 비용이 0이에요(2026-11-30 확인: 312개 파일 → 3,896개 점, 10,562개 선, 토큰 0).
결과(`graphify-out/`)는 8MB라 저장소에 넣지 않고(`.gitignore`), 필요할 때 다시 만들어요.

```bash
python3 -m venv /tmp/gv && /tmp/gv/bin/pip install graphifyy   # PyPI 이름이 graphifyy(y 둘). 저장소 Graphify-Labs/graphify
/tmp/gv/bin/graphify update .                                   # 지도 만들기·갱신(1분 안팎, AI 호출 없음)
/tmp/gv/bin/graphify explain "mobile.ts"                        # 한 점과 이웃을 사람 말로
/tmp/gv/bin/graphify path "mobile.ts" "guide.ts"                # 두 점 사이 가장 짧은 연결(방향이 있어 못 찾으면 --undirected)
```

- `graphify-out/graph.html`을 브라우저로 열면 전체 지도를 눈으로 볼 수 있어요. `GRAPH_REPORT.md`는 중심 파일·연결 덩어리 목록(38KB, 길어서 통째로 읽지 말 것).
- 코드 고친 뒤에는 `graphify update .`로 갱신해요(`GRAPH_REPORT.md`에 만든 커밋이 적혀 있어요).
- SQL 파일과 문서·이미지는 기본으로는 지도에 안 들어가요(SQL은 `graphifyy[sql]` 필요, 문서·이미지 해석은 AI를 써서 토큰이 들어요). 필요할 때만.
- 가장 많이 연결된 파일(= 고치면 영향이 큰 곳): `mobile.ts` · `route.ts` · `shortlist.ts` · `utils/html.ts`(`escapeHtml`) · `timeline.ts` · `board.ts` · `expense.ts` · `api/ai.ts`.

## 6. 앞으로 고치는 방식 (Ponytail)

`.claude/skills/ponytail*`(DietrichGebert/ponytail, MIT)가 설치돼 있어요. 코드를 고칠 때 `/ponytail`을 켜면 **과제를 풀 수 있는 가장 작은 변경**과 한눈에 읽히는 답으로 작업해요.
- `/ponytail-review` 변경 검토 · `/ponytail-audit` 저장소 점검 · `/ponytail-debt` 미룬 지름길 목록 · `/ponytail-help` 도움말.
- 순서: 이 지도로 파일 정하기 → 필요한 줄만 읽기 → 가장 작은 변경 → 관련 테스트 → 한 주제 PR(`Claude.md` 9장).
- 새 기능·삭제가 문서·도움말·약관에 닿는지는 `Claude.md` 8장 체크리스트로 확인해요.
