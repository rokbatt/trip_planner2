/**
 * 목적지별 공개 페이지(/travel/<slug>/)에 들어가는 내용.
 *
 * 원칙 — 틀릴 수 있는 값은 적지 않는다.
 *  - 적는 것: 공항 코드, 통화, 시차, 전원 규격, 언어, 이름이 잘 알려진 대표 명소, 일반적인 계절 경향.
 *  - 적지 않는 것: 입장료·운영 시간·휴무일·교통 요금·비자 규정처럼 바뀌는 값. 페이지 아래에 "출발 전 공식 안내 확인"을 둔다.
 * 새 목적지를 더하려면 이 배열에 한 항목을 추가한다. 페이지·사이트맵·허브는 이 배열에서 자동으로 만들어지고,
 * destinations.test.ts가 통화·공항 코드가 앱이 아는 값인지, 슬러그가 겹치지 않는지 검사한다.
 */

export interface Landmark {
  name: string;
  /** 한 줄 설명. 사실만, 짧게 */
  note: string;
}

export interface Destination {
  /** 주소에 쓰는 영문 소문자 이름 — /travel/<slug>/ */
  slug: string;
  name: string;
  nameEn: string;
  country: string;
  /** 통화 코드 — src/utils/currencies.ts에 있는 값 */
  currency: string;
  airports: Array<{ name: string; code: string }>;
  /** 한국 시간과의 차이. 숫자(시간)로 두면 서머타임 같은 예외를 못 담아서 문장으로 둔다 */
  timeDiff: string;
  /** 전원 */
  power: string;
  language: string;
  /** 검색 결과 설명과 페이지 첫 문단으로 쓰는 두세 문장 */
  intro: string;
  /** 계절 경향 — "일반적으로"로 시작하는 한 문장 */
  season: string;
  landmarks: Landmark[];
  /** 머무는 동네 후보. 숙소를 고를 때 "어느 동네"부터 정하라는 용도 */
  areas: Array<{ name: string; note: string }>;
}

const EU_TIME = '한국보다 8시간 느려요(서머타임 기간에는 7시간)';

export const DESTINATIONS: readonly Destination[] = [
  {
    slug: 'tokyo',
    name: '도쿄',
    nameEn: 'Tokyo',
    country: '일본',
    currency: 'JPY',
    airports: [{ name: '하네다', code: 'HND' }, { name: '나리타', code: 'NRT' }],
    timeDiff: '한국과 같아요',
    power: '100V · 플러그 A형(11자 두 구멍)',
    language: '일본어',
    intro: '도쿄는 동네마다 분위기가 달라서, 하루에 한 동네씩 묶어 다니면 이동이 훨씬 편해요. 가고 싶은 곳을 먼저 모아 두고 지역별로 나누는 순서로 계획해 보세요.',
    season: '일반적으로 봄(3~4월)과 가을(10~11월)이 걷기 편한 시기로 꼽혀요.',
    landmarks: [
      { name: '센소지(아사쿠사)', note: '도쿄에서 가장 오래된 사찰로 알려진 곳이에요' },
      { name: '도쿄 스카이트리', note: '스미다 강 근처의 전망 타워예요' },
      { name: '메이지 신궁', note: '도심 속 숲길로 이어지는 신사예요' },
      { name: '시부야 스크램블 교차로', note: '사람이 한꺼번에 건너는 유명한 횡단보도예요' },
      { name: '도쿄 타워', note: '붉은 철탑으로 알려진 도쿄의 상징이에요' },
      { name: '우에노 공원', note: '박물관과 동물원, 연못이 모여 있는 공원이에요' },
      { name: '신주쿠 교엔', note: '넓은 정원이 있는 도심 공원이에요' },
    ],
    areas: [
      { name: '신주쿠', note: '교통이 모이는 큰 환승 거점이에요' },
      { name: '시부야', note: '쇼핑과 번화가가 가까워요' },
      { name: '도쿄역·마루노우치', note: '신칸센과 공항 열차 연결이 편해요' },
      { name: '아사쿠사·우에노', note: '전통 거리와 공원이 가까워요' },
    ],
  },
  {
    slug: 'osaka',
    name: '오사카',
    nameEn: 'Osaka',
    country: '일본',
    currency: 'JPY',
    airports: [{ name: '간사이', code: 'KIX' }],
    timeDiff: '한국과 같아요',
    power: '100V · 플러그 A형(11자 두 구멍)',
    language: '일본어',
    intro: '오사카는 먹거리와 번화가 중심이라 식사 시간을 일정에 먼저 넣어 두면 동선이 잘 잡혀요. 교토·나라 같은 근교는 하루를 통째로 잡는 편이 여유로워요.',
    season: '일반적으로 봄(3~4월)과 가을(10~11월)이 다니기 좋은 시기로 꼽히고, 한여름은 덥고 습해요.',
    landmarks: [
      { name: '오사카성', note: '성 공원과 천수각이 있는 대표 명소예요' },
      { name: '도톤보리', note: '운하를 따라 간판과 먹거리가 이어지는 거리예요' },
      { name: '우메다 스카이 빌딩 공중정원', note: '도시를 내려다보는 전망대예요' },
      { name: '신세카이·츠텐카쿠', note: '복고풍 거리와 전망 타워가 있는 동네예요' },
      { name: '유니버설 스튜디오 재팬', note: '테마파크라 하루를 통째로 잡는 일정이 많아요' },
      { name: '구로몬 시장', note: '시장 음식을 맛볼 수 있는 곳이에요' },
    ],
    areas: [
      { name: '난바·도톤보리', note: '먹거리와 쇼핑이 가까워요' },
      { name: '우메다', note: '기차와 지하철이 모이는 거점이에요' },
      { name: '오사카성 일대', note: '비교적 조용한 편이에요' },
    ],
  },
  {
    slug: 'fukuoka',
    name: '후쿠오카',
    nameEn: 'Fukuoka',
    country: '일본',
    currency: 'JPY',
    airports: [{ name: '후쿠오카', code: 'FUK' }],
    timeDiff: '한국과 같아요',
    power: '100V · 플러그 A형(11자 두 구멍)',
    language: '일본어',
    intro: '후쿠오카는 공항에서 시내까지 가까운 도시라 짧은 일정에도 부담이 적어요. 시내 안에서 걷거나 지하철로 이동하는 코스를 중심으로 짜기 좋아요.',
    season: '일반적으로 봄과 가을이 다니기 좋고, 여름은 덥고 습해요.',
    landmarks: [
      { name: '다자이후 텐만구', note: '학문의 신을 모신 신사로 알려진 곳이에요' },
      { name: '오호리 공원', note: '큰 연못을 따라 산책하는 공원이에요' },
      { name: '후쿠오카 타워', note: '해변 쪽에 있는 전망 타워예요' },
      { name: '나카스 야타이', note: '강변에 늘어서는 포장마차 거리예요' },
      { name: '캐널시티 하카타', note: '쇼핑과 식당이 모인 복합 시설이에요' },
    ],
    areas: [
      { name: '하카타역 일대', note: '기차·버스·지하철이 모여 있어요' },
      { name: '텐진', note: '쇼핑과 식당이 몰린 번화가예요' },
      { name: '나카스', note: '밤에 먹고 마시는 동네예요' },
    ],
  },
  {
    slug: 'bangkok',
    name: '방콕',
    nameEn: 'Bangkok',
    country: '태국',
    currency: 'THB',
    airports: [{ name: '수완나품', code: 'BKK' }, { name: '돈므앙', code: 'DMK' }],
    timeDiff: '한국보다 2시간 느려요',
    power: '220V · 플러그 A·B·C형을 주로 써요',
    language: '태국어',
    intro: '방콕은 낮에 덥고 교통이 막히는 편이라, 야외 일정은 오전이나 늦은 오후에 두고 한낮에는 실내 일정을 넣으면 편해요. 이동 시간을 넉넉히 잡는 계획이 잘 맞아요.',
    season: '일반적으로 11~2월이 비교적 시원하고, 5~10월은 비가 잦은 우기예요.',
    landmarks: [
      { name: '왓 프라깨우·왕궁', note: '방콕에서 가장 유명한 사원과 궁전 단지예요' },
      { name: '왓 포', note: '대형 와불상으로 알려진 사원이에요' },
      { name: '왓 아룬', note: '강 건너편에서 바라보는 새벽 사원이에요' },
      { name: '짜뚜짝 주말시장', note: '주말에 열리는 대형 시장이에요' },
      { name: '짐 톰슨의 집', note: '전통 가옥 박물관이에요' },
      { name: '룸피니 공원', note: '도심 속 공원이에요' },
      { name: '차이나타운(야오와랏)', note: '저녁에 길거리 음식이 늘어서는 거리예요' },
    ],
    areas: [
      { name: '시암', note: '쇼핑몰과 대중교통이 모인 중심가예요' },
      { name: '수쿰윗', note: '식당과 카페가 많고 지상철·지하철이 지나요' },
      { name: '리버사이드', note: '강변 호텔과 사원 방문에 가까워요' },
      { name: '카오산', note: '배낭여행자 거리로 알려져 있어요' },
    ],
  },
  {
    slug: 'danang',
    name: '다낭',
    nameEn: 'Da Nang',
    country: '베트남',
    currency: 'VND',
    airports: [{ name: '다낭', code: 'DAD' }],
    timeDiff: '한국보다 2시간 느려요',
    power: '220V · 플러그 A·C형 등이 섞여 있어요',
    language: '베트남어',
    intro: '다낭은 해변과 시내가 가까워 휴양과 관광을 함께 잡기 좋아요. 호이안 같은 근교 일정은 이동 시간을 계산해서 하루 단위로 넣는 편이 좋아요.',
    season: '일반적으로 2~8월이 비가 적은 편이고, 9~12월은 비가 많아요.',
    landmarks: [
      { name: '미케 비치', note: '시내와 이어진 긴 해변이에요' },
      { name: '용다리(드래곤 브리지)', note: '주말 밤에 불을 뿜는 다리로 알려져 있어요' },
      { name: '바나힐', note: '골든 브리지가 있는 산악 테마파크예요' },
      { name: '오행산', note: '동굴과 사원이 있는 대리석 산이에요' },
      { name: '한 시장', note: '시내에 있는 재래시장이에요' },
      { name: '호이안 구시가', note: '근교의 옛 상업 도시로 당일 방문이 많아요' },
    ],
    areas: [
      { name: '미케 비치 일대', note: '해변과 리조트가 모여 있어요' },
      { name: '한 강변', note: '시내 식당과 야경이 가까워요' },
    ],
  },
  {
    slug: 'taipei',
    name: '타이베이',
    nameEn: 'Taipei',
    country: '대만',
    currency: 'TWD',
    airports: [{ name: '타오위안', code: 'TPE' }, { name: '송산', code: 'TSA' }],
    timeDiff: '한국보다 1시간 느려요',
    power: '110V · 플러그 A·B형(11자 두 구멍)',
    language: '중국어(번체)',
    intro: '타이베이는 지하철(MRT)이 잘 연결돼 있어서 숙소를 역 근처로 잡으면 이동이 편해요. 야시장은 저녁 일정으로 묶어 두면 하루가 깔끔해요.',
    season: '일반적으로 10~12월이 선선하고, 여름에는 덥고 비가 잦으며 태풍 영향을 받을 때가 있어요.',
    landmarks: [
      { name: '타이베이 101', note: '전망대가 있는 초고층 빌딩이에요' },
      { name: '국립고궁박물원', note: '중국 고미술 소장품으로 알려진 박물관이에요' },
      { name: '중정기념당', note: '광장과 의장대 교대식으로 알려진 곳이에요' },
      { name: '용산사', note: '시내에 있는 오래된 사원이에요' },
      { name: '스린 야시장', note: '규모가 큰 야시장으로 꼽혀요' },
      { name: '단수이', note: '강변 노을과 먹거리로 알려진 근교 동네예요' },
    ],
    areas: [
      { name: '타이베이 메인역', note: '기차·고속철·공항 열차가 모여요' },
      { name: '시먼', note: '쇼핑과 먹거리가 몰린 번화가예요' },
      { name: '중산', note: '카페와 상점이 많은 동네예요' },
    ],
  },
  {
    slug: 'singapore',
    name: '싱가포르',
    nameEn: 'Singapore',
    country: '싱가포르',
    currency: 'SGD',
    airports: [{ name: '창이', code: 'SIN' }],
    timeDiff: '한국보다 1시간 느려요',
    power: '230V · 플러그 G형(세 갈래)',
    language: '영어·중국어·말레이어·타밀어',
    intro: '싱가포르는 도시가 작고 대중교통이 잘 되어 있어서 하루에 여러 지역을 돌 수 있어요. 한낮에는 실내 일정을, 저녁에는 야외 야경 일정을 넣는 구성이 많이 쓰여요.',
    season: '일반적으로 연중 덥고 습하며, 비는 연중 고르게 내리는 편이에요.',
    landmarks: [
      { name: '마리나 베이 샌즈', note: '전망대와 호텔 옥상 풀로 알려진 복합 시설이에요' },
      { name: '가든스 바이 더 베이', note: '슈퍼트리와 온실 정원이 있는 공원이에요' },
      { name: '머라이언 파크', note: '머라이언 동상이 있는 대표 사진 명소예요' },
      { name: '센토사', note: '해변과 테마파크가 있는 섬이에요' },
      { name: '차이나타운', note: '사원과 먹거리 거리가 있는 구역이에요' },
      { name: '싱가포르 보타닉 가든', note: '유네스코 세계유산으로 등재된 식물원이에요' },
      { name: '리틀 인디아', note: '인도 문화권 상점과 식당이 모인 동네예요' },
    ],
    areas: [
      { name: '마리나 베이', note: '야경과 전망 명소가 가까워요' },
      { name: '부기스·시티홀', note: '지하철 환승이 편한 중심부예요' },
      { name: '차이나타운', note: '식당이 많고 중심부와 가까워요' },
    ],
  },
  {
    slug: 'paris',
    name: '파리',
    nameEn: 'Paris',
    country: '프랑스',
    currency: 'EUR',
    airports: [{ name: '샤를 드 골', code: 'CDG' }, { name: '오를리', code: 'ORY' }],
    timeDiff: EU_TIME,
    power: '230V · 플러그 C·E형(한국과 같은 둥근 핀)',
    language: '프랑스어',
    intro: '파리는 박물관과 명소가 많아서 하루에 욕심내기 쉬운 도시예요. 하루에 큰 명소 한두 곳과 걷는 시간을 함께 잡으면 일정이 덜 빡빡해요.',
    season: '일반적으로 봄(4~6월)과 초가을이 다니기 좋고, 여름은 관광객이 많은 성수기예요.',
    landmarks: [
      { name: '에펠탑', note: '파리의 상징으로 야경 명소로도 알려져 있어요' },
      { name: '루브르 박물관', note: '세계적인 규모의 미술관이에요' },
      { name: '오르세 미술관', note: '옛 기차역을 개조한 인상파 작품으로 알려진 미술관이에요' },
      { name: '개선문', note: '샹젤리제 거리 끝에 있는 기념문이에요' },
      { name: '몽마르트르·사크레쾨르', note: '언덕 위 성당과 골목이 있는 동네예요' },
      { name: '노트르담 대성당', note: '시테 섬에 있는 고딕 성당이에요' },
      { name: '베르사유 궁전', note: '시내에서 떨어진 근교의 궁전이라 반나절 이상 잡는 일정이 많아요' },
    ],
    areas: [
      { name: '마레', note: '골목 상점과 식당이 많은 동네예요' },
      { name: '생제르맹', note: '카페와 센 강 산책이 가까워요' },
      { name: '오페라·북역 주변', note: '공항 열차와 지하철이 편해요' },
    ],
  },
  {
    slug: 'prague',
    name: '프라하',
    nameEn: 'Prague',
    country: '체코',
    currency: 'CZK',
    airports: [{ name: '바츨라프 하벨', code: 'PRG' }],
    timeDiff: EU_TIME,
    power: '230V · 플러그 C·E형(한국과 같은 둥근 핀)',
    language: '체코어',
    intro: '프라하는 구시가와 프라하 성 주변을 걸어서 다니는 일정이 중심이에요. 강 서쪽(성 지구)과 동쪽(구시가)을 하루씩 나누면 이동이 줄어요. 체코는 유로가 아니라 코루나를 써요.',
    season: '일반적으로 봄~초가을이 다니기 좋고, 겨울은 춥지만 크리스마스 시장으로 알려져 있어요.',
    landmarks: [
      { name: '프라하 성', note: '성 비투스 대성당이 있는 성곽 단지예요' },
      { name: '카를교', note: '조각상이 이어지는 보행자 다리예요' },
      { name: '구시가 광장', note: '천문시계로 알려진 광장이에요' },
      { name: '바츨라프 광장', note: '신시가의 큰 대로형 광장이에요' },
      { name: '비셰흐라드', note: '강변 언덕 위의 요새 터예요' },
      { name: '유대인 지구', note: '시나고그와 옛 묘지가 있는 구역이에요' },
      { name: '페트르진 전망대', note: '언덕 위 전망 탑이에요' },
    ],
    areas: [
      { name: '구시가', note: '주요 명소를 걸어서 다닐 수 있어요' },
      { name: '말라 스트라나', note: '프라하 성과 가까운 조용한 동네예요' },
      { name: '신시가', note: '교통이 편하고 식당이 많아요' },
    ],
  },
  {
    slug: 'rome',
    name: '로마',
    nameEn: 'Rome',
    country: '이탈리아',
    currency: 'EUR',
    airports: [{ name: '피우미치노', code: 'FCO' }, { name: '참피노', code: 'CIA' }],
    timeDiff: EU_TIME,
    power: '230V · 플러그 C·F·L형',
    language: '이탈리아어',
    intro: '로마는 유적이 도시 곳곳에 있어서 걸어서 이어 가는 코스가 잘 맞아요. 콜로세움 일대, 바티칸, 구시가 광장 지역으로 나눠 하루씩 묶으면 동선이 정리돼요.',
    season: '일반적으로 봄(4~6월)과 가을(9~10월)이 다니기 좋고, 한여름은 매우 더워요.',
    landmarks: [
      { name: '콜로세움', note: '고대 로마 원형 경기장이에요' },
      { name: '포로 로마노', note: '고대 로마 중심부의 유적지예요' },
      { name: '판테온', note: '돔 천장으로 알려진 고대 신전이에요' },
      { name: '트레비 분수', note: '동전을 던지는 것으로 알려진 분수예요' },
      { name: '바티칸 박물관·성 베드로 대성당', note: '바티칸 시국 안에 있어요' },
      { name: '스페인 계단', note: '구시가의 유명한 계단이에요' },
      { name: '나보나 광장', note: '분수와 카페가 있는 광장이에요' },
    ],
    areas: [
      { name: '테르미니역 주변', note: '공항 열차와 지하철이 모여요' },
      { name: '구시가(나보나·판테온)', note: '주요 명소를 걸어서 다닐 수 있어요' },
      { name: '트라스테베레', note: '식당과 골목이 많은 강 건너 동네예요' },
    ],
  },
];

export function destinationBySlug(slug: string): Destination | undefined {
  return DESTINATIONS.find((d) => d.slug === slug);
}

/** 사이트맵·허브가 쓰는 공개 경로. 끝 슬래시를 붙인다(정적 폴더 주소의 정식 형태) */
export function destinationPaths(): string[] {
  return ['/travel/', ...DESTINATIONS.map((d) => `/travel/${d.slug}/`)];
}
