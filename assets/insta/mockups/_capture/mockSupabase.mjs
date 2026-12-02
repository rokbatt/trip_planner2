// 가짜 Supabase(PostgREST 일부) — Playwright route에서 *.supabase.co 요청을 메모리 DB로 대답한다.
export function createMock(db, log = () => {}) {
  const uid = () => crypto.randomUUID();

  function parseVal(op, raw) {
    if (op === 'in') return raw.replace(/^\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, ''));
    if (op === 'is') return raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : raw;
    return raw;
  }
  function cmp(a, b) { if (a == null) return b == null ? 0 : -1; if (b == null) return 1; return a < b ? -1 : a > b ? 1 : 0; }
  function test(row, col, expr) {
    let not = false;
    if (expr.startsWith('not.')) { not = true; expr = expr.slice(4); }
    const i = expr.indexOf('.');
    const op = expr.slice(0, i); const raw = decodeURIComponent(expr.slice(i + 1));
    const v = row[col]; const val = parseVal(op, raw);
    let r;
    switch (op) {
      case 'eq': r = String(v) === val; break;
      case 'neq': r = String(v) !== val; break;
      case 'in': r = val.includes(String(v)); break;
      case 'is': r = v === val || (val === null && v === undefined); break;
      case 'gte': r = v != null && v >= val; break;
      case 'lte': r = v != null && v <= val; break;
      case 'gt': r = v != null && v > val; break;
      case 'lt': r = v != null && v < val; break;
      case 'ilike': case 'like': { const re = new RegExp('^' + val.replace(/[%*]/g, '.*') + '$', 'i'); r = re.test(String(v ?? '')); break; }
      case 'cs': { const arr = JSON.parse(val.replace(/^\{/, '[').replace(/\}$/, ']').replace(/([^,\[\]"]+)/g, '"$1"')); r = Array.isArray(v) && arr.every((x) => v.includes(x)); break; }
      default: r = true;
    }
    return not ? !r : r;
  }
  function orTest(row, expr) {
    const inner = expr.replace(/^\(|\)$/g, '');
    return inner.split(/,(?![^(]*\))/).some((part) => { const [c, ...rest] = part.split('.'); return test(row, c, rest.join('.')); });
  }
  function project(table, row, select) {
    if (!select || select === '*') return { ...row };
    const out = {};
    const parts = select.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      const m = p.match(/^(\w+)(?:!\w+)?\((.*)\)$/);
      if (m) {
        const rel = m[1]; const sub = m[2];
        const fk = rel.replace(/s$/, '') + '_id';
        const target = (db[rel] || []).find((r) => r.id === row[fk]);
        out[rel] = target ? project(rel, target, sub) : null;
      } else if (p === '*') Object.assign(out, row);
      else out[p.split(':').pop()] = row[p];
    }
    return out;
  }

  return async function handle(route) {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const path = url.pathname;
    const json = (status, body, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', ...headers }, body: JSON.stringify(body) });
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' } });

    if (path.startsWith('/auth/v1/user')) return json(200, db.__user);
    if (path.startsWith('/auth/v1/')) { log('AUTH', method, path); return json(200, {}); }
    if (path.startsWith('/storage/v1/object/sign/')) {
      return json(200, { signedURL: '/storage/v1/object/public/' + path.split('/sign/')[1] });
    }
    if (path.startsWith('/storage/v1/')) {
      const file = db.__files?.[path.split('/').pop()];
      if (file) return route.fulfill({ status: 200, path: file });
      log('STORAGE', method, path);
      return json(200, []);
    }
    if (path.startsWith('/realtime/')) return route.abort();
    if (path.startsWith('/functions/')) { log('FN', path); return json(200, {}); }

    const m = path.match(/^\/rest\/v1\/(rpc\/)?(\w+)/);
    if (!m) { log('???', method, path); return json(404, {}); }
    if (m[1]) {
      log('RPC', m[2]);
      const fn = db.__rpc?.[m[2]];
      return json(200, fn ? fn(req.postDataJSON?.()) : null);
    }
    const table = m[2];
    const rows = (db[table] ||= []);
    const accept = req.headers()['accept'] || '';
    const prefer = req.headers()['prefer'] || '';
    const single = accept.includes('vnd.pgrst.object');
    const filters = [];
    let select = '*', order = null, limit = null, offset = 0, onConflict = null;
    for (const [k, v] of url.searchParams) {
      if (k === 'select') select = v;
      else if (k === 'order') order = v;
      else if (k === 'limit') limit = +v;
      else if (k === 'offset') offset = +v;
      else if (k === 'on_conflict') onConflict = v;
      else if (k === 'columns') {}
      else if (k === 'or') filters.push((r) => orTest(r, v));
      else if (k === 'and') {}
      else filters.push((r) => test(r, k, v));
    }
    const matchRows = () => rows.filter((r) => filters.every((f) => f(r)));

    let result;
    if (method === 'GET' || method === 'HEAD') {
      result = matchRows();
      if (order) {
        const keys = order.split(',').map((o) => { const [c, dir, nulls] = o.split('.'); return { c, desc: dir === 'desc' }; });
        result = [...result].sort((a, b) => { for (const k of keys) { const d = cmp(a[k.c], b[k.c]); if (d) return k.desc ? -d : d; } return 0; });
      }
      const total = result.length;
      result = result.slice(offset, limit != null ? offset + limit : undefined).map((r) => project(table, r, select));
      log('GET', table, url.search.slice(0, 160), '→', result.length);
      const headers = { 'content-range': `0-${Math.max(0, result.length - 1)}/${total}` };
      if (single) return result.length ? json(200, result[0], headers) : json(406, { code: 'PGRST116', message: 'no rows' });
      return json(200, result, headers);
    }
    if (method === 'POST') {
      let body = req.postDataJSON(); const arr = Array.isArray(body) ? body : [body];
      const out = [];
      for (const b of arr) {
        const keyCols = onConflict ? onConflict.split(',') : ['id'];
        const existing = prefer.includes('merge-duplicates') || onConflict ? rows.find((r) => keyCols.every((c) => r[c] === b[c])) : null;
        if (existing) { Object.assign(existing, b); out.push(existing); }
        else { const row = { id: uid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...b }; rows.push(row); out.push(row); }
      }
      log('POST', table, arr.length);
      const proj = out.map((r) => project(table, r, select));
      if (single) return json(201, proj[0]);
      return json(201, prefer.includes('return=representation') ? proj : null);
    }
    if (method === 'PATCH') {
      const body = req.postDataJSON(); const hit = matchRows(); hit.forEach((r) => Object.assign(r, body));
      log('PATCH', table, hit.length);
      const proj = hit.map((r) => project(table, r, select));
      if (single) return proj.length ? json(200, proj[0]) : json(406, {});
      return json(200, prefer.includes('return=representation') ? proj : null);
    }
    if (method === 'DELETE') {
      const hit = matchRows(); db[table] = rows.filter((r) => !hit.includes(r));
      log('DELETE', table, hit.length);
      return json(200, prefer.includes('return=representation') ? hit : null);
    }
    return json(200, null);
  };
}
