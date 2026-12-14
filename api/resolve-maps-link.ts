/**
 * 서버리스 함수 — 구글 지도 짧은 링크(maps.app.goo.gl)를 긴 주소로 펼친다
 *
 * POST /api/resolve-maps-link
 * body: { url: string }
 * response: { url: string } | { error }
 *
 * 브라우저는 다른 사이트의 리다이렉트를 따라갈 수 없어(CORS) 서버가 대신 따라간다.
 * 서버가 아무 주소나 열어 주지 않게 구글 지도 계열 호스트만 따라간다(최대 5번).
 */

interface VercelRequest {
  method?: string;
  body?: any;
}
interface VercelResponse {
  status: (code: number) => VercelResponse;
  json: (body: any) => void;
}

function allowedHost(host: string): boolean {
  return host === 'maps.app.goo.gl' || host === 'goo.gl' || /^(www\.|maps\.)?google\.[a-z.]+$/.test(host);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const raw = req.body?.url;
  if (typeof raw !== 'string' || raw.length > 500) {
    res.status(400).json({ error: 'url이 필요해요.' });
    return;
  }

  let current: URL;
  try {
    current = new URL(raw.trim());
  } catch {
    res.status(400).json({ error: '주소 형식이 아니에요.' });
    return;
  }

  try {
    for (let i = 0; i < 5; i++) {
      if (current.protocol !== 'https:' || !allowedHost(current.hostname.toLowerCase())) {
        res.status(400).json({ error: '구글 지도 링크가 아니에요.' });
        return;
      }
      // 긴 주소(이름이 들어 있는 /maps/place/…)에 닿으면 더 따라가지 않는다
      if (current.hostname !== 'maps.app.goo.gl' && current.hostname !== 'goo.gl' && /\/maps\/(place|search)\//.test(current.pathname)) break;
      const r = await fetch(current.toString(), { method: 'GET', redirect: 'manual' });
      const loc = r.headers.get('location');
      if (!loc || r.status < 300 || r.status >= 400) break;
      current = new URL(loc, current);
    }
    res.status(200).json({ url: current.toString() });
  } catch {
    res.status(502).json({ error: '링크를 펼치지 못했어요.' });
  }
}
