/**
 * 구글 지도 링크에서 장소 이름·좌표를 뽑는다 — 보드 입력칸에 링크를 붙여넣으면 그 장소를 찾아 주기 위한 것.
 * 짧은 링크(maps.app.goo.gl)는 서버가 먼저 펼친다(api/resolve-maps-link.ts). 여기는 DOM·네트워크를 모른다.
 */

export interface MapsLinkInfo {
  name: string | null;
  lat: number | null;
  lng: number | null;
}

const SHORT_HOSTS = ['maps.app.goo.gl', 'goo.gl'];

function isGoogleHost(host: string): boolean {
  return /^(www\.|maps\.)?google\.[a-z.]+$/.test(host);
}

/** 구글 지도 링크인가(짧은 링크 포함) */
export function isGoogleMapsUrl(text: string): boolean {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase();
  if (SHORT_HOSTS.includes(host)) return host === 'maps.app.goo.gl' || u.pathname.startsWith('/maps');
  return isGoogleHost(host) && (host.startsWith('maps.') || u.pathname.startsWith('/maps'));
}

/** 짧은 링크라 서버가 펼쳐야 하는가 */
export function isShortMapsUrl(text: string): boolean {
  try {
    return SHORT_HOSTS.includes(new URL(text.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function cleanName(raw: string): string | null {
  let s = raw;
  try { s = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { /* 깨진 인코딩은 그대로 */ }
  s = s.trim();
  // 좌표만 들어 있는 검색어("35.1,139.7")는 이름이 아니다
  if (!s || /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(s)) return null;
  return s;
}

/** 펼친(긴) 구글 지도 주소에서 이름·좌표 읽기. 못 읽는 값은 null */
export function parseMapsUrl(text: string): MapsLinkInfo {
  const info: MapsLinkInfo = { name: null, lat: null, lng: null };
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return info;
  }

  const place = u.pathname.match(/\/maps\/place\/([^/]+)/);
  if (place) info.name = cleanName(place[1]);
  if (!info.name) {
    const q = u.searchParams.get('q') ?? u.searchParams.get('query');
    if (q) info.name = cleanName(q);
  }
  if (!info.name) {
    const search = u.pathname.match(/\/maps\/search\/([^/]+)/);
    if (search) info.name = cleanName(search[1]);
  }

  // 장소 자체의 좌표(!3d위도!4d경도)가 있으면 지도 중심(@)보다 정확하다
  const pin = text.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  const at = u.pathname.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  const m = pin ?? at;
  if (m) {
    info.lat = Number(m[1]);
    info.lng = Number(m[2]);
  }
  return info;
}
