import { signalingOrigin } from './config.js';

const MAX_MESSAGE = 4000;
const MAX_RECEIVED = 20;
const POLL_INTERVAL = 900;
const DISCONNECT_GRACE = 6000;
const elements = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), element => [element.id, element]));
const errorMessages = {
  unavailable: '사용할 수 없는 번호입니다. 상대 기기의 번호와 남은 시간을 확인하세요.',
  rate: '요청이 너무 많습니다. 잠시 기다렸다가 다시 시도하세요.',
  closed: '상대 기기가 연결을 종료했거나 시간이 만료됐습니다. 새 연결번호로 다시 시도하세요.',
  stale: '대기 중인 요청이 바뀌었습니다. 화면에 표시된 확인번호를 다시 확인하세요.',
  busy: '연결 중개 서버가 혼잡합니다. 잠시 후 다시 시도하세요.',
  configuration: '이 페이지에서 사용할 연결 중개 서버 주소나 허용 설정을 확인해 주세요.',
  network: '연결 중개 서버에 응답이 없습니다. 첫 접속이라면 약 1분 기다린 뒤 다시 시도하세요.',
  unsupported: '이 브라우저에서 기기 간 연결을 지원하지 않습니다. 최신 브라우저에서 다시 시도하세요.',
  webrtc: '기기 간 연결을 열 수 없습니다. 네트워크 상태를 확인하세요. 일부 네트워크에서는 TURN 중계 서버가 필요합니다.',
};

let session = null;

function showNotice(message = '', tone = 'info') {
  elements.notice.textContent = message;
  elements.notice.dataset.tone = tone;
  elements.notice.hidden = !message;
}

function explain(error) {
  return errorMessages[error.message] ?? '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.';
}

async function signal(action, fields = {}, keepalive = false) {
  const externalOrigin = location.protocol === 'https:' ? signalingOrigin : '';
  let endpoint;
  try {
    const address = new URL(externalOrigin || location.origin);
    if (externalOrigin && address.protocol !== 'https:') throw new Error();
    endpoint = new URL('/api/pair', address);
  } catch {
    throw new Error('configuration');
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...fields }),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      keepalive,
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('network');
  }

  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(response.status === 404 || !externalOrigin ? 'configuration' : 'network');
  }
  const body = await response.json();
  if (!response.ok) {
    throw new Error(response.status === 403 && ['create', 'join'].includes(action) ? 'configuration' : body.error);
  }
  return body;
}

function roomSignal(room, action, fields, keepalive) {
  return signal(action, { token: room.token, ...fields }, keepalive);
}

function formatCode(code) {
  return code.replace(/^(\d{4})(\d{4})(\d{2})$/, '$1 $2 $3');
}

function updateCountdown() {
  if (!session?.deadline || elements['code-tools'].hidden) return;
  const seconds = Math.max(0, Math.ceil((session.deadline - performance.now()) / 1000));
  const minutes = Math.floor(seconds / 60);
  const remaining = String(seconds % 60).padStart(2, '0');
  elements.countdown.textContent = `남은 시간 ${minutes}:${remaining}`;
}

function updateComposer() {
  const length = elements.message.value.length;
  elements['message-count'].textContent = `${length.toLocaleString('ko-KR')} / ${MAX_MESSAGE.toLocaleString('ko-KR')}`;
  const ready = session?.phase === 'connected' && session.channel.readyState === 'open';
  elements.message.disabled = !ready;
  elements.message.placeholder = ready ? '보낼 문자를 입력하세요.' : '연결되면 보낼 문자를 입력할 수 있어요.';
  elements.send.disabled = !ready || !elements.message.value.trim();
}

function render() {
  const room = session;
  const phase = room?.phase ?? 'idle';
  const status = {
    idle: '연결 안 됨', starting: '요청 중', waiting: '상대 기기 대기 중',
    pending: '승인 대기 중', negotiating: '연결 중', connected: '연결됨',
  };
  elements.connection.dataset.state = ['idle', 'connected'].includes(phase) ? phase : 'working';
  if (elements.connection.textContent !== status[phase]) elements.connection.textContent = status[phase];

  const showStart = ['idle', 'starting'].includes(phase);
  elements['pair-start'].hidden = !showStart;
  elements['pair-active'].hidden = showStart;
  elements.create.disabled = phase === 'starting';
  elements.join.disabled = phase === 'starting';
  elements['join-code'].disabled = phase === 'starting';
  elements.reset.disabled = phase === 'idle';

  const showCode = phase === 'waiting';
  const showVerification = phase === 'pending';
  elements['code-box'].hidden = !showCode && !showVerification;
  elements['code-tools'].hidden = !showCode && !showVerification;
  elements['copy-code'].hidden = !showCode;
  elements['code-label'].textContent = showCode ? '일회용 연결번호' : '기기 확인번호';
  elements['pair-code'].textContent = showCode ? formatCode(room.code) : showVerification ? room.verification : '';

  const needsApproval = showVerification && room.role === 'host';
  elements.approval.hidden = !needsApproval;
  elements.approve.disabled = !needsApproval || Boolean(room.deciding);
  elements.reject.disabled = !needsApproval || Boolean(room.deciding);

  if (showCode) elements['pair-instructions'].textContent = '다른 기기에서 아래 번호를 입력하고 연결을 요청하세요.';
  else if (needsApproval) elements['pair-instructions'].textContent = '상대 기기에 같은 확인번호가 표시될 때만 연결을 승인하세요.';
  else if (showVerification) elements['pair-instructions'].textContent = '번호를 만든 기기에서 같은 확인번호를 확인하고 승인하세요.';
  else if (phase === 'negotiating') elements['pair-instructions'].textContent = '승인됐습니다. 두 기기의 연결을 여는 중입니다.';
  else if (phase === 'connected') elements['pair-instructions'].textContent = '상대 기기와 연결됐습니다. 양쪽에서 문자를 보낼 수 있어요.';
  else elements['pair-instructions'].textContent = '';

  updateCountdown();
  updateComposer();
}

function reset(message = '', tone = 'info', notifyPeer = true) {
  const room = session;
  session = null;
  if (room) {
    clearTimeout(room.pollTimer);
    clearTimeout(room.connectionTimer);
    clearTimeout(room.disconnectTimer);
    if (notifyPeer && room.token && room.phase !== 'connected') {
      void roomSignal(room, 'close', {}, true).catch(() => {});
    }
    if (notifyPeer && room.channel?.readyState === 'open') {
      try { room.channel.send(JSON.stringify({ type: 'end' })); } catch { /* The channel may already have closed. */ }
      room.channel.close();
      setTimeout(() => room.peer?.close(), 500);
    } else {
      room.peer?.close();
    }
  }
  elements['join-code'].value = '';
  elements.message.value = '';
  elements.received.replaceChildren();
  elements.received.hidden = true;
  elements['empty-inbox'].hidden = false;
  elements.countdown.textContent = '';
  showNotice(message, tone);
  render();
}

function applySnapshot(room, snapshot) {
  room.phase = snapshot.state === 'approved' ? 'negotiating' : snapshot.state;
  room.code = snapshot.code;
  room.verification = snapshot.verification;
  room.requestId = snapshot.requestId;
  room.deadline = performance.now() + snapshot.remainingMs;
  render();
  if (snapshot.state === 'approved') void negotiate(room, snapshot);
}

function queuePoll(room) {
  if (room !== session || !['waiting', 'pending'].includes(room.phase)) return;
  room.pollTimer = setTimeout(async () => {
    if (room !== session) return;
    if (room.deciding) return queuePoll(room);
    try {
      const snapshot = await roomSignal(room, 'status');
      if (room !== session || room.deciding || !['waiting', 'pending'].includes(room.phase)) return;
      if (room.phase !== snapshot.state || elements.notice.textContent === room.pollError) showNotice();
      room.pollError = null;
      applySnapshot(room, snapshot);
    } catch (error) {
      if (room !== session || room.deciding || !['waiting', 'pending'].includes(room.phase)) return;
      if (error.message === 'closed' || performance.now() >= room.deadline) reset(explain(error), 'error', false);
      else {
        room.pollError = explain(error);
        showNotice(room.pollError, 'error');
      }
    } finally {
      queuePoll(room);
    }
  }, POLL_INTERVAL);
}

async function start(role, code) {
  if (session) return;
  if (!window.RTCPeerConnection) return showNotice(errorMessages.unsupported, 'error');
  const room = { role, phase: 'starting' };
  session = room;
  showNotice();
  render();
  try {
    const snapshot = await signal(role === 'host' ? 'create' : 'join', { code });
    room.token = snapshot.token;
    if (session !== room) {
      void roomSignal(room, 'close', {}, true).catch(() => {});
      return;
    }
    elements['join-code'].value = '';
    applySnapshot(room, snapshot);
    queuePoll(room);
  } catch (error) {
    if (session !== room) return;
    session = null;
    showNotice(explain(error), 'error');
    render();
  }
}

async function decide(action) {
  const room = session;
  if (room?.phase !== 'pending' || room.role !== 'host' || room.deciding) return;
  room.deciding = true;
  const requestId = room.requestId;
  render();
  try {
    const snapshot = await roomSignal(room, action, { requestId });
    if (room !== session) return;
    if (action === 'reject') reset('연결 요청을 거절했습니다. 다시 연결하려면 새 번호를 만드세요.', 'info', false);
    else {
      showNotice();
      applySnapshot(room, snapshot);
    }
  } catch (error) {
    if (room === session) showNotice(explain(error), 'error');
  } finally {
    room.deciding = false;
    if (room === session) render();
  }
}

function waitForIce(peer) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(finish, 10_000);
    function finish() {
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    function check() {
      if (peer.iceGatheringState === 'complete') finish();
    }
    peer.addEventListener('icegatheringstatechange', check);
  });
}

async function publishDescription(room, description) {
  await room.peer.setLocalDescription(description);
  await waitForIce(room.peer);
  if (room !== session) return;
  await roomSignal(room, 'description', { description: room.peer.localDescription.toJSON() });
}

async function waitForDescription(room) {
  while (room === session) {
    const snapshot = await roomSignal(room, 'status');
    if (snapshot.description) return snapshot.description;
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
  }
  return null;
}

async function negotiate(room, snapshot) {
  try {
    const peer = new RTCPeerConnection({ iceServers: snapshot.iceServers });
    room.peer = peer;
    room.connectionTimer = setTimeout(() => {
      if (room === session && room.phase === 'negotiating') reset(errorMessages.webrtc, 'error');
    }, snapshot.remainingMs);

    peer.addEventListener('connectionstatechange', () => {
      if (room !== session) return;
      clearTimeout(room.disconnectTimer);
      if (peer.connectionState === 'failed') reset(errorMessages.webrtc, 'error');
      if (peer.connectionState === 'disconnected') {
        room.disconnectTimer = setTimeout(() => {
          if (room === session) reset('상대 기기와의 연결이 끊겼습니다.', 'error');
        }, DISCONNECT_GRACE);
      }
    });

    if (room.role === 'host') {
      bindChannel(room, peer.createDataChannel('my-box'));
      await publishDescription(room, await peer.createOffer());
      const answer = await waitForDescription(room);
      if (room !== session || !answer) return;
      await peer.setRemoteDescription(answer);
      if (room === session) await peer.addIceCandidate(null);
    } else {
      peer.addEventListener('datachannel', event => bindChannel(room, event.channel));
      const offer = snapshot.description ?? await waitForDescription(room);
      if (room !== session || !offer) return;
      await peer.setRemoteDescription(offer);
      if (room !== session) return;
      await peer.addIceCandidate(null);
      if (room !== session) return;
      await publishDescription(room, await peer.createAnswer());
    }
  } catch (error) {
    if (room === session && room.phase !== 'connected') {
      reset(errorMessages[error.message] ?? errorMessages.webrtc, 'error');
    }
  }
}

function bindChannel(room, channel) {
  if (room !== session || room.channel || channel.label !== 'my-box') {
    channel.close();
    return;
  }
  room.channel = channel;

  function channelReady() {
    if (room !== session || room.phase !== 'negotiating') return;
    clearTimeout(room.connectionTimer);
    room.phase = 'connected';
    room.deadline = null;
    showNotice();
    render();
    void roomSignal(room, 'finish').catch(() => {});
  }

  channel.addEventListener('open', channelReady);
  if (channel.readyState === 'open') channelReady();
  channel.addEventListener('close', () => {
    if (room === session) reset('상대 기기가 연결을 종료했습니다.', 'info', false);
  });
  channel.addEventListener('message', event => {
    if (room !== session || room.phase !== 'connected' || typeof event.data !== 'string' || event.data.length > 6 * MAX_MESSAGE + 64) return;
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    if (packet?.type === 'end') reset('상대 기기가 연결을 종료했습니다.', 'info', false);
    if (packet?.type === 'text' && typeof packet.text === 'string' && packet.text.length <= MAX_MESSAGE && packet.text.trim()) {
      receiveText(packet.text);
    }
  });
}

async function copyText(text, message) {
  const room = session;
  try {
    if (!navigator.clipboard) throw new Error();
    await navigator.clipboard.writeText(text);
  } catch {
    if (room !== session) return;
    const field = document.createElement('textarea');
    field.className = 'clipboard-fallback';
    field.value = text;
    field.readOnly = true;
    const focused = document.activeElement;
    document.body.append(field);
    field.select();
    field.setSelectionRange(0, field.value.length);
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Selection remains available in the received message. */ }
    field.remove();
    focused?.focus();
    if (!copied) return showNotice('복사할 수 없습니다. 화면에서 내용을 직접 선택해 복사하세요.', 'error');
  }
  if (room === session) showNotice(message);
}

function receiveText(text) {
  const item = document.createElement('li');
  const content = document.createElement('p');
  content.textContent = text;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'small';
  copy.textContent = '문자 복사';
  copy.addEventListener('click', () => void copyText(text, '받은 문자를 복사했습니다.'));
  item.append(content, copy);

  elements['empty-inbox'].hidden = true;
  elements.received.hidden = false;
  elements.received.prepend(item);
  while (elements.received.children.length > MAX_RECEIVED) elements.received.lastElementChild.remove();
}

elements.create.addEventListener('click', () => void start('host'));
elements['join-form'].addEventListener('submit', event => {
  event.preventDefault();
  const code = elements['join-code'].value.replace(/[\s-]/g, '');
  if (!/^\d{10}$/.test(code)) {
    showNotice('숫자 10자리 연결번호를 입력하세요.', 'error');
    elements['join-code'].focus();
    return;
  }
  void start('guest', code);
});
elements['copy-code'].addEventListener('click', () => {
  if (session?.phase === 'waiting') void copyText(formatCode(session.code), '연결번호를 복사했습니다.');
});
elements.approve.addEventListener('click', () => void decide('approve'));
elements.reject.addEventListener('click', () => void decide('reject'));
elements.reset.addEventListener('click', () => {
  reset('연결 정보를 지우고 화면을 초기화했습니다.');
  elements.create.focus();
});
elements.message.addEventListener('input', updateComposer);
elements['send-form'].addEventListener('submit', event => {
  event.preventDefault();
  const channel = session?.channel;
  const text = elements.message.value;
  if (session?.phase !== 'connected' || channel?.readyState !== 'open' || !text.trim() || text.length > MAX_MESSAGE) return;
  try {
    if (channel.bufferedAmount > 128 * 1024) throw new Error();
    channel.send(JSON.stringify({ type: 'text', text }));
    elements.message.value = '';
    updateComposer();
    elements.message.focus();
    showNotice('문자를 보냈습니다.');
  } catch {
    showNotice('문자를 보내지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.', 'error');
  }
});

window.addEventListener('pagehide', () => reset());
setInterval(updateCountdown, 250);
reset();
