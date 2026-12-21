import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createMyBoxServer } from './server.mjs';

async function startServer(t, options) {
  const server = createMyBoxServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (method, source, body) => fetch(`${origin}/api/pair`, {
    method,
    headers: { Origin: source, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  async function api(action, fields) {
    const response = await request('POST', options?.appOrigin ?? origin, { action, ...fields });
    return { status: response.status, body: await response.json() };
  }
  return { api, origin, request };
}

test('승인 전에는 연결 정보를 교환할 수 없고 승인된 연결번호는 다시 쓸 수 없다', async t => {
  const { api } = await startServer(t);
  const { body: host } = await api('create');
  const { body: guest } = await api('join', { code: host.code });
  const { body: pending } = await api('status', { token: host.token });
  const offer = { type: 'offer', sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' };
  const answer = { ...offer, type: 'answer' };

  assert.match(host.code, /^\d{10}$/);
  assert.match(guest.verification, /^\d{6}$/);
  assert.equal(pending.verification, guest.verification);
  assert.equal((await api('description', { token: host.token, description: offer })).status, 403);
  assert.equal((await api('approve', { token: guest.token, requestId: pending.requestId })).status, 403);
  assert.equal((await api('join', { code: host.code })).status, 404);

  const approved = await api('approve', { token: host.token, requestId: pending.requestId });
  assert.equal(approved.body.state, 'approved');
  assert.equal((await api('join', { code: host.code })).status, 404);
  assert.equal((await api('description', { token: host.token, description: offer })).status, 200);
  assert.deepEqual((await api('status', { token: guest.token })).body.description, offer);
  assert.equal((await api('description', { token: guest.token, description: answer })).status, 200);
  assert.deepEqual((await api('status', { token: host.token })).body.description, answer);

  await api('finish', { token: host.token });
  await api('finish', { token: guest.token });
  assert.equal((await api('status', { token: host.token })).status, 404);
  assert.equal((await api('status', { token: guest.token })).status, 404);
});

test('요청이 만료되면 늦게 누른 승인으로 다른 요청을 승인할 수 없다', async t => {
  let time = 1000;
  const { api } = await startServer(t, { now: () => time });
  const { body: host } = await api('create');
  const { body: firstGuest } = await api('join', { code: host.code });
  const { body: first } = await api('status', { token: host.token });

  time += 45_000;
  assert.equal((await api('status', { token: firstGuest.token })).status, 404);
  assert.equal((await api('status', { token: host.token })).body.state, 'waiting');
  const { body: secondGuest } = await api('join', { code: host.code });
  const { body: second } = await api('status', { token: host.token });
  assert.notEqual(second.requestId, first.requestId);
  assert.equal((await api('approve', { token: host.token, requestId: first.requestId })).status, 409);
  assert.equal((await api('reject', { token: host.token, requestId: second.requestId })).status, 200);
  assert.equal((await api('status', { token: secondGuest.token })).status, 404);
  assert.equal((await api('join', { code: host.code })).status, 404);

  const { body: last } = await api('create');
  time += 5 * 60_000;
  assert.equal((await api('join', { code: last.code })).status, 404);
  assert.equal((await api('status', { token: last.token })).status, 404);
});

test('연결번호 반복 시도를 제한하고 설정한 웹 주소에서만 브라우저 요청을 허용한다', async t => {
  const appOrigin = 'https://example.github.io';
  let time = 1000;
  const { api, origin, request } = await startServer(t, { appOrigin, now: () => time });
  const denied = await request('OPTIONS', 'https://other.example');
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  const allowed = await request('OPTIONS', appOrigin);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), appOrigin);
  assert.equal((await request('OPTIONS', origin)).status, 403);
  assert.deepEqual(await (await fetch(`${origin}/healthz`)).json(), { ok: true });
  assert.equal((await fetch(`${origin}/`)).status, 404);

  for (let attempt = 0; attempt < 12; attempt += 1) {
    assert.equal((await api('join', { code: '0123456789' })).status, 404);
  }
  assert.equal((await api('join', { code: '0123456789' })).status, 429);
  time += 60_000;
  assert.equal((await api('join', { code: '0123456789' })).status, 404);
});
