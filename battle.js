(() => {
  'use strict';

  // 対戦の画面です。部屋を作る・入る → ホストがスタート → お題に返信 → 2〜5人の点数で順位。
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
  const members = $('#battle-members');
  const startButton = $('#battle-start');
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

  function playerCard(p) {
    const card = document.createElement('article');
    card.className = 'battle-player';
    if (p.rank === 1) card.classList.add('is-winner');
    const head = document.createElement('h3');
    const name = document.createElement('span');
    const place = p.rank ? `${p.rank}位　` : '';
    name.textContent = `${place}${p.name}${p.isMe ? '（あなた）' : ''}${p.rank === 1 ? ' 👑' : ''}`;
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

  // 参加者の一覧（待っている間と、返信中）
  function renderMembers(view) {
    members.replaceChildren(...view.players.map((p) => {
      const item = document.createElement('li');
      const mark = view.status === 'playing' ? (p.submitted ? '✓ 送信済み' : '… 考え中') : '';
      item.textContent = `${p.name}${p.isMe ? '（あなた）' : ''}${p.isHost ? '　ホスト' : ''}`;
      if (mark) {
        const state = document.createElement('span');
        state.className = 'note';
        state.textContent = mark;
        item.append(state);
      }
      return item;
    }));
  }

  function render(view) {
    lobby.hidden = true;
    roomSection.hidden = false;
    roomCode.textContent = view.code;
    const playing = view.status === 'playing';
    const waiting = view.status === 'waiting';
    const count = view.players.length;

    topicWrap.hidden = !view.topic;
    topic.textContent = view.topic ?? '';
    form.hidden = !playing || Boolean(view.myReply);
    timer.hidden = !playing;
    result.hidden = view.status !== 'done';
    members.hidden = !(waiting || playing);
    renderMembers(view);
    startButton.hidden = !(waiting && view.isHost);
    startButton.disabled = count < view.minPlayers;
    startButton.textContent = count < view.minPlayers ? `${view.minPlayers}人そろうとスタートできます` : `${count}人でスタート`;
    again.hidden = !['done', 'error'].includes(view.status);
    leave.textContent = ['done', 'error'].includes(view.status) ? '戻る' : 'やめる';

    if (waiting) {
      message.textContent = view.isHost ?
        `部屋番号をみんなに伝えてください（${count} / ${view.maxPlayers}人）。そろったら「スタート」を押します。` :
        `参加しました（${count} / ${view.maxPlayers}人）。ホストがスタートするのを待っています…`;
    } else if (playing) {
      const left = view.players.filter((p) => !p.submitted).length;
      message.textContent = view.myReply ?
        `送信しました。のこり${left}人の返信を待っています…` :
        'お題にメロい返信を送ってください。';
      if (!countdown) startCountdown(view.secondsLeft ?? 0);
    } else if (view.status === 'judging') {
      message.textContent = 'AIが採点しています…';
      clearInterval(countdown);
    } else if (view.status === 'error') {
      message.textContent = view.errorMessage ?? '採点に失敗しました。新しい部屋でもう一度試してください。';
    } else if (view.status === 'done') {
      message.textContent = '';
      verdict.textContent = view.myRank ? `${count}人中 ${view.myRank}位${view.myRank === 1 ? '！' : ''}` : '順位なし';
      summary.textContent = view.summary;
      players.replaceChildren(...view.players.map(playerCard));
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

  startButton.addEventListener('click', () => run(async () => {
    render(await api(`/rooms/${code}/start`, { method: 'POST' }));
  }));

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
