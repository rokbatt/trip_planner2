# 인스타 홍보용 앱 화면 (몽실이 기능 소개)

- 크기: 1170 × 2532 PNG (모바일 세로, 기기 프레임 없음, 상단 상태바 포함), 한국어 · 라이트 모드
- 데이터: 전부 더미. 가상 여행 **도쿄 3박 4일(3.12–3.15), 일행 3명(하늘·도토리·민트)**. 실명·실제 일정·개인 서류 없음.
  장소 이름·주소는 도쿄의 공개된 실제 장소, 평점·가격 같은 숫자는 넣지 않음(숙소 가격·지출 금액은 일행이 직접 입력한 값이라는 설정의 더미).
- 시각: 여행 중 화면은 둘째 날(3.13) 오전 10:20 메이지 신궁 도착 상태, 준비 화면(체크리스트·서류)은 출발 4일 전(3.8) 저녁.
- 사진 없는 장소는 앱 기본 아이콘으로 보임. 화면 위 채팅 버튼(떠 있는 동그라미)은 누끼 편하게 가렸음.

| 파일 | 보여주는 것 |
|---|---|
| ideas_group_01.png | IDEAS — VISIT 칸에서 장소를 "하라주쿠·시부야", "아사쿠사" 그룹으로 묶어 둔 상태 |
| stay_candidates_01.png | STAY 1단계 — 담아둔 숙소 후보 4곳에 가격·객실 컨디션을 적어 둔 목록 |
| stay_compare_01.png | STAY 1단계 — 후보 3곳을 골라 1박 가격·총액·일정 접근성·컨디션을 나란히 비교 |
| stay_confirm_01.png | STAY 2단계 — 고른 숙소를 여행의 중심으로 확정하는 화면 |
| route_01.png | ROUTE — DAY별 동선 편집(장소 순서·도착 시각·메모, 구간 이동시간 추정) |
| timeline_01.png | TIMELINE — 날짜 탭 + 오늘(DAY 2) 요약: 지금/다음 장소, 하루 일정 한 줄 요약 |
| timeline_02.png | TIMELINE — 시간 축 시각표: 장소별 시각·머무는 시간, "지금" 선, 이동 구간 |
| companion_schedule_01.png | Companion 일정 탭 — 오늘 일정, 위치 체크인으로 메이지 신궁 도착 기록, 길찾기 |
| companion_overview_01.png | (추가) Companion 일정 > 전체 — 여행 진행률과 DAY별 일정 한눈에 |
| companion_wallet_01.png | Companion 지갑 탭 — 오늘 쓴 돈, 예산 대비 사용률, 받을 돈, 최근 지출 |
| companion_crew_01.png | Companion 일행 탭 — 일행 위치 묻기("어디야?"), 함께 챙길 준비물 |
| checklist_01.png | 체크리스트 — 완료율, 카테고리·필수/추천, 담당자, 마감일(D-day) |
| expense_settlement_01.png | 경비 정산 — 사람별 낸 돈·부담액, "이렇게 보내면 정산 끝" 송금 안내 |
| expense_overview_01.png | (추가) 경비 예산 요약 — 총 예산·현재 사용·내 부담액 |
| documents_01.png | 서류 — 공용 문서(항공권·호텔 예약·입장권·보험)를 종류·DAY별로 정리 |
| chat_01.png | 채팅 — 일행 3명이 여행 당일 아침 나누는 대화 |

## 아직 없는 화면 (키가 있어야 찍을 수 있음)

| 파일(예정) | 필요한 것 |
|---|---|
| ideas_map_01.png (IDEAS 지도로 보기) · ideas_area_01.png (영역 검색) · companion_nearby_01.png (주변 탭) | Google 지도 키 — 지도 없이 찍으면 "지도를 불러오지 못했어요"만 보임 |
| assistant_01.png (Assistant 답변) | Gemini 키 — 지어낸 답을 넣지 않고 실제 Gemini가 서류·메모를 근거로 답한 화면만 씀 |

## 다시 찍기

`_capture/`에 캡처 도구가 있음(가짜 Supabase + 더미 데이터 `data.mjs` + 화면 목록 `shots.mjs`).

```bash
# 저장소 루트, .env.local 에 VITE_SUPABASE_URL=https://demo.supabase.co, VITE_SUPABASE_ANON_KEY=demo
npx vite --port 5173
node assets/insta/mockups/_capture/capture.mjs            # 전부
node assets/insta/mockups/_capture/capture.mjs companion  # 이름에 companion 들어간 것만
# 지도 화면: .env.local 에 VITE_GOOGLE_MAPS_KEY 를 넣고 MAPS=1
# Assistant: GEMINI_API_KEY=... REAL_API=ai (api/ai.ts 를 그대로 실행해 실제 답을 받음)
```
