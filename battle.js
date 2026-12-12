(() => {
  'use strict';

  // 対戦の画面です。部屋を作る・入る → お題に返信 → 2人の点数で勝ち負け。
  // 相手の様子は、2秒ごとにサーバーへ聞きに行って画面を更新します。

  const API_BASE = `${(location.protocol === 'file:' ? 'http://localhost:3000' : '')}/api/battle`;
  const TOKEN_KEY = 'onetsu.token';
  const POLL_MS = 2000;
  const SCORE_FIELDS = [
    ['consideration', '気遣い', 30],
    ['naturalness', '自然さ', 30],
    ['melo', 'メロさ', 40],
  ];

  const $ = (selector) => document.querySelector(selector);
  const lobby = $('#battle-lobby');
  const createButton = $('#battle-create');
  const joinForm = $('#battle-join');
  const codeInput = $('#battle-code');
  const roomSection = $('#battle-room');
  const roomCode = $('#battle-room-code');
  const message = $('#battle-message');
  const topicWrap = $('#battle-topic-wrap');
  const topic = $('#battle-topic');
  const timer = $('#battle-timer');
  const form = $('#battle-form');
  const reply = $('#battle-reply');
  const send = $('#battle-send');
  const result = $('#battle-result');
  const verdict = $('#battle-verdict');
  const summary = $('#battle-summary');
  const players = $('#battle-players');
  const leave = $('#battle-leave');
  const again = $('#battle-again');
  const status = $('#battle-status');

  let code = null; // いまいる部屋の番号
  let pollTimer = null;
  let countdown = null;
  let busy = false;

  function setStatus(text, error = false) {
    status.textContent = text;
    status.toggleAttribute('data-error', error);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(API_BASE + path, { method, headers, body: body && JSON.stringify(body) });
    } catch {
      throw new Error('サーバーに接続できませんでした。');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || `通信に失敗しました（HTTP ${response.status}）。`);
    return data;
  }

  // ---- 画面の切り替え ----

  function stopPolling() {
    clearTimeout(pollTimer);
    clearInterval(countdown);
    pollTimer = null;
    countdown = null;
  }

  function showLobby() {
    stopPolling();
    code = null;
    lobby.hidden = false;
    roomSection.hidden = true;
    reply.value = '';
    codeInput.value = '';
  }

  function startCountdown(seconds) {
    clearInterval(countdown);
    let left = seconds;
    const tick = () => {
      timer.textContent = `のこり ${left} 秒`;
      timer.toggleAttribute('data-hurry', left <= 10);
      left = Math.max(0, left - 1);
    };
    tick();
    countdown = setInterval(tick, 1000);
  }

  function playerCard(p, winnerName) {
    const card = document.createElement('article');
    card.className = 'battle-player';
    if (p.name === winnerName) card.classList.add('is-winner');
    const head = document.createElement('h3');
    const name = document.createElement('span');
    name.textContent = `${p.name}${p.isMe ? '（あなた）' : ''}${p.name === winnerName ? ' 👑' : ''}`;
    const total = document.createElement('strong');
    total.textContent = p.score ? `${p.score.total}点` : '―';
    head.append(name, total);
    const text = document.createElement('p');
    text.className = 'battle-reply';
    text.textContent = p.reply ? `「${p.reply}」` : '（時間内に返信なし）';
    card.append(head, text);
    if (p.score) {
      const breakdown = document.createElement('p');
      breakdown.className = 'note';
      breakdown.textContent = SCORE_FIELDS.map(([f, label, max]) => `${label} ${p.score.breakdown[f]}/${max}`).join('・');
      const comment = document.createElement('p');
      comment.textContent = p.score.comment;
      card.append(breakdown, comment);
    }
    return card;
  }

  function render(view) {
    lobby.hidden = true;
    roomSection.hidden = false;
    roomCode.textContent = view.code;
    const opponent = view.players.find((p) => !p.isMe);
    const playing = view.status === 'playing';

    topicWrap.hidden = !view.topic;
    topic.textContent = view.topic ?? '';
    form.hidden = !playing || Boolean(view.myReply);
    timer.hidden = !playing;
    result.hidden = view.status !== 'done';
    again.hidden = !['done', 'error'].includes(view.status);
    leave.textContent = ['done', 'error'].includes(view.status) ? '戻る' : 'やめる';

    if (view.status === 'waiting') {
      message.textContent = 'この部屋番号を相手に伝えてください。相手が参加すると、お題が出ます。';
    } else if (playing) {
      message.textContent = view.myReply ?
        `送信しました。${opponent?.submitted ? 'まもなく採点します…' : `${opponent?.name ?? '相手'}さんの返信を待っています…`}` :
        `${opponent?.name ?? '相手'}さんと対戦中！ お題にメロい返信を送ってください。${opponent?.submitted ? '（相手はもう送りました）' : ''}`;
      if (!countdown) startCountdown(view.secondsLeft ?? 0);
    } else if (view.status === 'judging') {
      message.textContent = 'AIが採点しています…';
      clearInterval(countdown);
    } else if (view.status === 'error') {
      message.textContent = '採点に失敗しました。Geminiの回数制限かもしれません。新しい部屋でもう一度試してください。';
    } else if (view.status === 'done') {
      message.textContent = '';
      verdict.textContent = { win: 'あなたの勝ち！', lose: 'あなたの負け…', draw: '引き分け' }[view.result];
      summary.textContent = view.summary;
      const winner = view.result === 'draw' ? null :
        view.players.find((p) => (view.result === 'win') === p.isMe)?.name;
      players.replaceChildren(...view.players.map((p) => playerCard(p, winner)));
    }
  }

  // ---- サーバーとのやりとり ----

  async function poll() {
    if (!code) return;
    try {
      const view = await api(`/rooms/${code}`);
      if (!code) return; // 待っている間に「やめる」が押された
      render(view);
      setStatus('');
      if (['done', 'error'].includes(view.status)) {
        stopPolling();
        return;
      }
    } catch (error) {
      setStatus(error.message, true);
    }
    pollTimer = setTimeout(poll, POLL_MS);
  }

  function enterRoom(view) {
    code = view.code;
    stopPolling();
    render(view);
    pollTimer = setTimeout(poll, POLL_MS);
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    setStatus('');
    try {
      await task();
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
    }
  }

  createButton.addEventListener('click', () => run(async () => enterRoom(await api('/rooms', { method: 'POST' }))));

  joinForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = codeInput.value.trim();
    if (!/^\d{4}$/.test(value)) return setStatus('部屋番号は4けたの数字です。', true);
    run(async () => enterRoom(await api(`/rooms/${value}/join`, { method: 'POST' })));
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = reply.value.trim();
    if (!text || !code) return;
    send.disabled = true;
    run(async () => {
      try {
        render(await api(`/rooms/${code}/reply`, { method: 'POST', body: { text } }));
      } finally {
        send.disabled = false;
      }
    });
  });

  // Enter で送信、Shift + Enter で改行（日本語の変換中の Enter では送信しない）
  reply.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    form.requestSubmit();
  });

  leave.addEventListener('click', () => {
    showLobby();
    setStatus('');
  });
  again.addEventListener('click', () => {
    showLobby();
    createButton.click();
  });

  showLobby();
})();
