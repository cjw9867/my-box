import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const CODE_LIFETIME = 5 * 60_000;
const APPROVAL_LIFETIME = 45_000;
const SIGNAL_LIFETIME = 60_000;
const RATE_WINDOW = 60_000;
const MAX_ROOMS = 256;
const MAX_BODY = 48 * 1024;

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/config.js', ['config.js', 'text/javascript; charset=utf-8']],
]);

class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'invalid');
  }
  if (Number(request.headers['content-length']) > MAX_BODY) {
    throw new RequestError(413, 'invalid');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RequestError(413, 'invalid');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // Return the same response for all malformed payloads.
  }
  throw new RequestError(400, 'invalid');
}

function clientAddress(request, trustedProxyHops) {
  if (trustedProxyHops > 0) {
    const chain = request.headers['x-forwarded-for']?.split(',') ?? [];
    const address = chain.at(-trustedProxyHops)?.trim();
    if (address && isIP(address)) return address;
  }
  return request.socket.remoteAddress ?? 'unknown';
}

export function createMyBoxServer({
  appOrigin = '',
  stunUrl = '',
  trustedProxyHops = 0,
  now = Date.now,
} = {}) {
  let allowedAppOrigin = '';
  if (appOrigin) {
    const url = new URL(appOrigin);
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) {
      throw new Error('APP_ORIGIN에 HTTPS 출처만 입력하세요. 경로나 검색어는 빼 주세요.');
    }
    allowedAppOrigin = url.origin;
  }

  const rooms = new Set();
  const codes = new Map();
  const tokens = new Map();
  const limits = new Map();
  const iceServers = stunUrl ? [{ urls: stunUrl }] : [];

  function removeGuest(room) {
    tokens.delete(room.guest);
    room.guest = null;
    room.verification = null;
    room.requestId = null;
    room.approvalExpires = null;
  }

  function removeRoom(room) {
    rooms.delete(room);
    if (room.code) codes.delete(room.code);
    tokens.delete(room.host);
    removeGuest(room);
  }

  function sweep(time) {
    for (const room of rooms) {
      if (room.expires <= time) removeRoom(room);
      else if (room.approvalExpires && room.approvalExpires <= time) removeGuest(room);
    }
    for (const [key, limit] of limits) {
      if (limit.until <= time) limits.delete(key);
    }
  }

  function countAttempt(key, maximum, time) {
    const limit = limits.get(key) ?? { count: 0, until: time + RATE_WINDOW };
    if (limit.count >= maximum) throw new RequestError(429, 'rate');
    limit.count += 1;
    limits.set(key, limit);
  }

  function snapshot(room, role, time) {
    if (room.approved) {
      return {
        state: 'approved',
        remainingMs: room.expires - time,
        iceServers,
        description: role === 'host' ? room.answer : room.offer,
      };
    }
    return {
      state: room.guest ? 'pending' : 'waiting',
      remainingMs: Math.min(room.expires, room.approvalExpires ?? Infinity) - time,
      code: role === 'host' && !room.guest ? room.code : undefined,
      verification: room.verification ?? undefined,
      requestId: role === 'host' ? room.requestId ?? undefined : undefined,
    };
  }

  function handle(body, address, time) {
    sweep(time);

    if (body.action === 'create') {
      countAttempt('create:all', 120, time);
      countAttempt(`create:${address}`, 8, time);
      if (rooms.size >= MAX_ROOMS) throw new RequestError(503, 'busy');
      let code;
      do {
        code = String(randomInt(10_000_000_000)).padStart(10, '0');
      } while (codes.has(code));
      const host = randomBytes(24).toString('base64url');
      const room = { code, host, guest: null, expires: time + CODE_LIFETIME };
      rooms.add(room);
      codes.set(code, room);
      tokens.set(host, { room, role: 'host' });
      return { token: host, ...snapshot(room, 'host', time) };
    }

    if (body.action === 'join') {
      countAttempt('join:all', 240, time);
      countAttempt(`join:${address}`, 12, time);
      const room = typeof body.code === 'string' ? codes.get(body.code) : null;
      if (!room || room.guest) throw new RequestError(404, 'unavailable');

      const guest = randomBytes(24).toString('base64url');
      room.guest = guest;
      room.verification = String(randomInt(1_000_000)).padStart(6, '0');
      room.requestId = randomBytes(16).toString('base64url');
      room.approvalExpires = time + APPROVAL_LIFETIME;
      tokens.set(guest, { room, role: 'guest' });
      return { token: guest, ...snapshot(room, 'guest', time) };
    }

    if (typeof body.token !== 'string' || body.token.length !== 32) {
      throw new RequestError(404, 'closed');
    }
    const entry = tokens.get(body.token);
    if (!entry) throw new RequestError(404, 'closed');
    const { room, role } = entry;

    switch (body.action) {
      case 'status':
        return snapshot(room, role, time);
      case 'approve':
      case 'reject':
        if (role !== 'host') throw new RequestError(403, 'forbidden');
        // Bind the decision to the request that was actually shown to the host.
        if (room.approved || !room.guest || body.requestId !== room.requestId) {
          throw new RequestError(409, 'stale');
        }
        if (body.action === 'reject') {
          removeRoom(room);
          return {};
        }
        codes.delete(room.code);
        room.code = null;
        room.verification = null;
        room.requestId = null;
        room.approvalExpires = null;
        room.approved = true;
        room.expires = time + SIGNAL_LIFETIME;
        return snapshot(room, role, time);
      case 'description': {
        if (!room.approved) throw new RequestError(403, 'forbidden');
        const type = role === 'host' ? 'offer' : 'answer';
        const sdp = body.description?.sdp;
        if (body.description?.type !== type || typeof sdp !== 'string' ||
            !sdp.startsWith('v=0\r\n') || !sdp.includes('\r\nm=application ')) {
          throw new RequestError(400, 'invalid');
        }
        if (room[type] && room[type].sdp !== sdp) throw new RequestError(409, 'stale');
        room[type] = { type, sdp };
        return {};
      }
      case 'finish':
        if (!room.approved) throw new RequestError(403, 'forbidden');
        room[`${role}Finished`] = true;
        if (room.hostFinished && room.guestFinished) removeRoom(room);
        return {};
      case 'close':
        if (role === 'guest' && !room.approved) removeGuest(room);
        else removeRoom(room);
        return {};
      default:
        throw new RequestError(400, 'invalid');
    }
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    const path = request.url?.split('?')[0];

    if (path === '/healthz' && ['GET', 'HEAD'].includes(request.method)) {
      if (request.method === 'HEAD') return response.writeHead(200).end();
      return json(response, 200, { ok: true });
    }

    if (path === '/api/pair') {
      const origin = request.headers.origin;
      const allowedOrigin = allowedAppOrigin || `http://${request.headers.host}`;
      if (origin !== allowedOrigin) {
        return json(response, 403, { error: 'forbidden' });
      }
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '600',
        });
        return response.end();
      }
      if (request.method !== 'POST') return json(response, 405, { error: 'invalid' });
      try {
        const body = await readJson(request);
        return json(response, 200, handle(body, clientAddress(request, trustedProxyHops), now()));
      } catch (error) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        return json(response, error.status ?? 500, { error: error.code ?? 'server' });
      }
    }

    const file = allowedAppOrigin ? undefined : staticFiles.get(path);
    if (!file || !['GET', 'HEAD'].includes(request.method)) return json(response, 404, { error: 'not_found' });
    try {
      const content = await readFile(new URL(file[0], import.meta.url));
      response.writeHead(200, { 'Content-Type': file[1] });
      return response.end(request.method === 'HEAD' ? undefined : content);
    } catch {
      return json(response, 500, { error: 'server' });
    }
  });

  const cleanup = setInterval(() => sweep(now()), 5000);
  cleanup.unref();
  server.once('close', () => clearInterval(cleanup));
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.env.RENDER === 'true' && !process.env.APP_ORIGIN) {
    throw new Error('Render에서 중개 서버를 실행하려면 APP_ORIGIN을 설정하세요.');
  }
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 8787);
  const server = createMyBoxServer({
    appOrigin: process.env.APP_ORIGIN,
    stunUrl: process.env.STUN_URL,
    trustedProxyHops: Number(process.env.TRUST_PROXY_HOPS || 0),
  });
  server.listen(port, host, () => console.log(`내 상자 실행 중 · http://${host}:${server.address().port}`));
}
