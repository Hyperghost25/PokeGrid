import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JsonStore } from './store.ts';

function isAdminAuthorized(req: IncomingMessage): boolean {
  const configured = process.env.ADMIN_TOKEN;
  if (!configured) return true;
  const auth = req.headers.authorization ?? '';
  const expected = `Bearer ${configured}`;
  const a = Buffer.from(auth, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Organiser admin API.
 * Step 2 exposes rejected save logs; full admin UI/endpoints are built in Step 10 (10_organiser.md).
 */
export function handleOrganiserRequest(
  req: IncomingMessage,
  res: ServerResponse,
  store?: JsonStore
): boolean {
  const pathname = (req.url ?? '/').split('?')[0];
  if (!pathname.startsWith('/api/admin/')) return false;

  if (req.method === 'GET' && pathname === '/api/admin/rejected-saves' && store) {
    if (!isAdminAuthorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rejectedSaves: store.getRejectedSaves() }));
    return true;
  }

  res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(
    JSON.stringify({
      ok: false,
      code: 'not_implemented',
      message: 'Organiser admin API is not implemented until Step 10.',
    })
  );
  return true;
}
