/**
 * 지도 위 손그림 공용 도구 — 펜(pen.ts)·영역 검색(areaSearch.ts)이 같이 쓴다.
 *
 *  · 화면 좌표 → 지도 좌표(createProjector)
 *  · 그리는 중인 선(createLiveStroke) — 점 솎기 + 한 프레임에 한 번만 지도에 반영
 *  · 터치 기기의 "그리기 잠금"(setTouchDrawLock) — 손가락 하나가 지도 이동이 아니라 선이 되게
 *
 * 왜 지도 이벤트를 안 쓰나: 지도 mousedown/mousemove로 그리려면 지도 끌기를 꺼야 하는데(draggable:false),
 * 그러면 휠 확대·축소까지 막히고, 장소 핀 위에서 누르면 핀이 클릭을 먼저 가져간다.
 * 포인터 이벤트를 지도보다 먼저(캡처 단계) 받아 지도로 안 보내면 끌기·핀 클릭은 막히고 휠은 그대로 살아 있다.
 *
 * **터치는 다르다.** 손가락 끌기는 구글 지도가 자체 터치 처리로 먼저 가져가서, 포인터 이벤트를 막아도 지도가
 * 같이 움직인다. 그래서 터치 기기에서는 그리는 도구가 켜져 있는 동안만 지도 제스처를 끄고(gestureHandling 'none')
 * 지도 칸의 브라우저 기본 터치 동작(스크롤·두 손가락 확대)도 막는다. 대신 화면에 ＋/－ 확대 버튼을 띄운다.
 */

/** 마우스로 가리킬 수 있는 기기인가(PC). 아니면 터치 기기 — 손가락 그리기 배치를 쓴다 */
export function isFinePointer(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export interface Projector {
  toLatLng(clientX: number, clientY: number): any | null;
  destroy(): void;
}

/** 빈 OverlayView의 projection을 빌려 쓴다(지도에 붙은 뒤 첫 draw 이후에만 있다 — 없으면 null) */
export function createProjector(g: any, map: any): Projector {
  let ov: any = null;
  try {
    ov = new g.maps.OverlayView();
    ov.onAdd = () => undefined;
    ov.draw = () => undefined;
    ov.onRemove = () => undefined;
    ov.setMap(map);
  } catch {
    ov = null;
  }
  return {
    toLatLng(clientX, clientY) {
      const proj = ov?.getProjection?.();
      if (!proj?.fromContainerPixelToLatLng) return null;
      const r = (map.getDiv() as HTMLElement).getBoundingClientRect();
      return proj.fromContainerPixelToLatLng(new g.maps.Point(clientX - r.left, clientY - r.top));
    },
    destroy() {
      ov?.setMap?.(null);
      ov = null;
    },
  };
}

/** 지도 위 떠 있는 우리 UI(펜 바·영역 선택 창·정보창·확대 버튼) 위에서 누른 건 그리기로 보지 않는다 */
export function isOverlayUi(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.('.bd-pen-float, .bd-area-pop, .bd-area-sheet, .bd-area-panel, .bd-area-armbar, .bd-map-tools, .bd-zoom-ctl, .gm-style-iw-c, .gm-style-iw, button, input, a, .gmnoprint');
}

/* ── 그리는 중인 선 ──
 * 손가락·마우스 이동 이벤트는 초당 60~120번 온다. 그대로 지도 선에 넣으면 점마다 선을 다시 그려 폰에서 끊기고,
 * 저장할 점도 불필요하게 많아진다. 그래서
 *   1) 화면에서 MIN_STEP_PX보다 가까운 점은 버리고
 *   2) 모은 점은 다음 화면 갱신(requestAnimationFrame) 때 한꺼번에 선에 붙인다. */
const MIN_STEP_PX = 2.5;

export interface LiveStroke {
  /** 지금까지 모은 점(위도, 경도) */
  readonly points: Array<[number, number]>;
  add(clientX: number, clientY: number): void;
  /** 그리기를 끝내고 선을 지운다 — 모은 점을 돌려준다 */
  finish(): Array<[number, number]>;
  cancel(): void;
}

export function createLiveStroke(
  g: any,
  map: any,
  projector: Projector,
  start: { x: number; y: number },
  style: { color: string; weight: number; opacity: number; zIndex: number },
): LiveStroke | null {
  const first = projector.toLatLng(start.x, start.y);
  if (!first) return null;
  const points: Array<[number, number]> = [[first.lat(), first.lng()]];
  let last = { x: start.x, y: start.y };
  let pending: any[] = [];
  let raf = 0;
  let line: any = new g.maps.Polyline({
    path: [first], strokeColor: style.color, strokeOpacity: style.opacity, strokeWeight: style.weight, clickable: false, map, zIndex: style.zIndex,
  });
  const flush = () => {
    raf = 0;
    if (!line || !pending.length) return;
    const path = line.getPath();
    for (const ll of pending) path.push(ll);
    pending = [];
  };
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    pending = [];
    line?.setMap(null);
    line = null;
  };
  return {
    points,
    add(x, y) {
      if (!line || Math.hypot(x - last.x, y - last.y) < MIN_STEP_PX) return;
      const ll = projector.toLatLng(x, y);
      if (!ll) return;
      last = { x, y };
      points.push([ll.lat(), ll.lng()]);
      pending.push(ll);
      if (!raf) raf = requestAnimationFrame(flush);
    },
    finish() {
      stop();
      return points;
    },
    cancel: stop,
  };
}

/* ── 터치 그리기 잠금 ──
 * 펜과 영역 검색이 겹쳐 켤 수 있어 이유별로 센다(마지막 이유가 풀릴 때 지도 제스처를 되돌린다). */
interface LockState {
  reasons: Set<string>;
  prevGesture: string;
  zoomEl: HTMLElement | null;
}
const locks = new WeakMap<object, LockState>();

const ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_MINUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>';

export function setTouchDrawLock(map: any, reason: string, on: boolean): void {
  const div: HTMLElement | null = map?.getDiv?.() ?? null;
  let st = locks.get(map);
  if (on) {
    if (!st) {
      const prev = typeof map.get === 'function' ? map.get('gestureHandling') : undefined;
      st = { reasons: new Set(), prevGesture: typeof prev === 'string' && prev !== 'none' ? prev : 'greedy', zoomEl: null };
      locks.set(map, st);
    }
    if (st.reasons.has(reason)) return;
    st.reasons.add(reason);
    if (st.reasons.size > 1) return;
    map.setOptions({ gestureHandling: 'none' });
    div?.classList.add('bd-touch-draw');
    // 손가락 두 개 확대가 막혀 있는 동안 쓰는 ＋/－
    if (div) {
      const z = document.createElement('div');
      z.className = 'bd-zoom-ctl';
      z.innerHTML =
        '<button type="button" data-zoom="1" aria-label="확대">' + ICON_PLUS + '</button>' +
        '<button type="button" data-zoom="-1" aria-label="축소">' + ICON_MINUS + '</button>';
      z.addEventListener('click', (e) => {
        const d = Number((e.target as HTMLElement).closest<HTMLElement>('[data-zoom]')?.dataset.zoom);
        if (d) map.setZoom((map.getZoom() ?? 14) + d);
      });
      // 버튼 위 누르기가 지도·그리기로 가지 않게
      for (const t of ['pointerdown', 'mousedown', 'touchstart']) z.addEventListener(t, (e) => e.stopPropagation());
      div.appendChild(z);
      st.zoomEl = z;
    }
    return;
  }
  if (!st || !st.reasons.has(reason)) return;
  st.reasons.delete(reason);
  if (st.reasons.size) return;
  map.setOptions({ gestureHandling: st.prevGesture });
  div?.classList.remove('bd-touch-draw');
  st.zoomEl?.remove();
  locks.delete(map);
}
