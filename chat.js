(() => {
  'use strict';

  const convertTab = document.querySelector('#convert-tab');
  const chatTab = document.querySelector('#chat-tab');
  const convertPanel = document.querySelector('#convert-panel');
  const chatPanel = document.querySelector('#chat-panel');
  const start = document.querySelector('#chat-start');
  const form = document.querySelector('#chat-form');
  const message = document.querySelector('#chat-message');
  const send = document.querySelector('#chat-send');
  const historyList = document.querySelector('#chat-history');
  const chatScroll = document.querySelector('#chat-scroll');
  const progress = document.querySelector('#chat-progress');
  const status = document.querySelector('#chat-status');
  const retry = document.querySelector('#chat-retry');
  const reset = document.querySelector('#chat-reset');
  const result = document.querySelector('#chat-result');
  const total = document.querySelector('#chat-total');
  const diagnosis = document.querySelector('#chat-diagnosis');
  const diagnosisName = document.querySelector('#chat-diagnosis-name');
  const diagnosisComment = document.querySelector('#chat-diagnosis-comment');
  const mode = document.querySelector('#chat-mode');
  const zeroScore = document.querySelector('#chat-zero-score');
  const zeroScoreList = zeroScore.querySelector('ul');
  const best = document.querySelector('#chat-best');
  const reason = document.querySelector('#chat-reason');
  const missedPoints = document.querySelector('#chat-missed-points');
  const missedPointsList = missedPoints.querySelector('ul');
  const improvementHeading = document.querySelector('#chat-improvement-heading');
  const improvement = document.querySelector('#chat-improvement');
  const savedNote = document.querySelector('#chat-saved');

  // サーバーから開いた画面なら、その同じサーバーに頼む（ほかの人のパソコンやスマホからでも動く）。
  // HTML ファイルを直接開いたとき（file://）だけ、このパソコンのサーバーに頼む。
  const apiOrigin = (location.protocol === 'file:' ? 'http://localhost:3000' : '');

  let history = [];
  let conversationToken;
  let activeRequest = null;
  let chatPosition = 'latest';
  let convertPosition = 0;

  function rememberChatPosition() {
    if (chatPanel.hidden) return;
    const remaining = chatScroll.scrollHeight - chatScroll.clientHeight - chatScroll.scrollTop;
    chatPosition = remaining <= 24 ? 'latest' : chatScroll.scrollTop;
  }

  function restoreChatPosition() {
    if (chatPanel.hidden) return;
    if (chatPosition === 'score') {
      chatScroll.scrollTop += result.getBoundingClientRect().top - chatScroll.getBoundingClientRect().top;
      return;
    }
    chatScroll.scrollTop = chatPosition === 'latest' ? chatScroll.scrollHeight : chatPosition;
  }

  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const panelOf = (tab) => document.getElementById(tab.getAttribute('aria-controls'));

  function selectTab(tab) {
    const current = tabs.find((t) => t.getAttribute('aria-selected') === 'true');
    if (tab === current) return;
    // 離れるタブのスクロール位置を覚えておく
    if (current === convertTab) convertPosition = convertPanel.scrollTop;
    else if (current === chatTab) rememberChatPosition();
    for (const t of tabs) {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
      panelOf(t).hidden = !selected;
    }
    if (tab === chatTab) restoreChatPosition();
    else if (tab === convertTab) convertPanel.scrollTop = convertPosition;
    // ランキングやマイページが、開かれたときに最新の情報を読み込めるように知らせる
    document.dispatchEvent(new CustomEvent('tabchange', { detail: { tab: tab.id } }));
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = tabs.indexOf(tab);
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] :
        tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      selectTab(next);
      next.focus();
    });
  }

  function showStatus(text, error = false) {
    status.textContent = text;
    status.toggleAttribute('data-error', error);
  }

  function updateControls() {
    const busy = activeRequest !== null;
    start.hidden = history.length > 0;
    start.disabled = busy;
    form.hidden = history.length === 0 || history.length === 6;
    message.readOnly = busy;
    send.disabled = busy || !message.value.trim();
    retry.hidden = history.length !== 6 || !result.hidden || busy;
    reset.hidden = history.length === 0 && !busy;
    progress.textContent = `返信 ${Math.floor(history.length / 2)} / 3回`;
  }

  function addMessage(entry) {
    const item = document.createElement('li');
    item.className = entry.role === 'user' ? 'chat-user' : 'chat-ai';
    const name = document.createElement('strong');
    name.textContent = entry.role === 'user' ? 'あなた' : 'AI';
    const body = document.createElement('p');
    body.textContent = entry.text;
    item.append(name, body);
    history.push(entry);
    historyList.append(item);
  }

  function showScore(data) {
    const replies = history.filter((entry) => entry.role === 'user');
    const bestReply = replies[data?.bestReplyNumber - 1];
    if (!bestReply || !replies[data?.improvementReplyNumber - 1] ||
        !Number.isInteger(data.total) || data.total < 0 || data.total > 100 ||
        typeof data.reason !== 'string' || typeof data.improvement !== 'string' ||
        typeof data.mode !== 'string') {
      throw new Error('採点結果を読み取れませんでした。');
    }
    total.textContent = `${data.total} / 100点`;
    const replyType = data.diagnosis;
    const hasDiagnosis = typeof replyType?.name === 'string' && typeof replyType?.comment === 'string';
    diagnosis.hidden = !hasDiagnosis;
    diagnosisName.textContent = hasDiagnosis ? replyType.name : '';
    diagnosisComment.textContent = hasDiagnosis ? replyType.comment : '';
    mode.textContent = data.mode;
    const matches = data.zeroScoreReplies ?? [];
    zeroScoreList.replaceChildren(...matches.map(({ replyNumber, text }) => {
      const item = document.createElement('li');
      item.textContent = `返信${replyNumber}「${text}」`;
      return item;
    }));
    zeroScore.hidden = matches.length === 0;
    best.textContent = bestReply.text;
    reason.textContent = data.reason;
    const points = data.missedPoints ?? [];
    missedPointsList.replaceChildren(...points.map(({ replyNumber, reason }) => {
      const item = document.createElement('li');
      const quote = document.createElement('strong');
      quote.textContent = `返信${replyNumber}「${replies[replyNumber - 1].text}」`;
      const detail = document.createElement('p');
      detail.textContent = reason;
      item.append(quote, detail);
      return item;
    }));
    missedPoints.hidden = points.length === 0;
    improvementHeading.textContent = `改善例（${data.improvementReplyNumber}回目の返信）`;
    improvement.textContent = data.improvement;
    savedNote.textContent = data.saved ?
      '採点結果を「設定」に保存しました。上位3位に入ると、この会話はほかの人にも公開されます。' :
      '「設定」でユーザー登録すると、採点結果が保存されて順位に参加できます。';
    result.hidden = false;
    if (data.saved) document.dispatchEvent(new CustomEvent('scoresaved'));
  }

  // ユーザー登録済みなら、合い言葉（token）を付けて送る（採点結果が保存される）
  function authHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('onetsu.token');
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  async function request(action, entry) {
    if (activeRequest) return;
    const controller = new AbortController();
    activeRequest = controller;
    updateControls();
    showStatus(action === 'score' ? '採点中…' : 'AIの返信を待っています…');
    const payload = entry ? [...history, entry] : history;
    let contentAdded = false;
    try {
      const response = await fetch(`${apiOrigin}/api/chat/${action}`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ history: payload, conversationToken: action === 'turn' ? conversationToken : undefined }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (activeRequest !== controller) return;
      if (!response.ok) {
        throw new Error(data?.error || `通信に失敗しました（HTTP ${response.status}）。`);
      }
      rememberChatPosition();
      if (action === 'score') {
        showScore(data);
        if (chatPosition === 'latest') chatPosition = 'score';
        showStatus('採点が完了しました。');
      } else {
        if (typeof data?.reply !== 'string' || !data.reply.trim()) {
          throw new Error('AIの返信を読み取れませんでした。');
        }
        if (history.length === 0) {
          if (typeof data.conversationToken !== 'string' || !data.conversationToken) {
            throw new Error('会話の開始情報を受け取れませんでした。');
          }
          conversationToken = data.conversationToken;
        }
        if (entry) {
          addMessage(entry);
          message.value = '';
        }
        addMessage({ role: 'assistant', text: data.reply });
        showStatus('');
      }
      contentAdded = true;
    } catch (error) {
      if (activeRequest === controller) {
        const detail = error instanceof TypeError ?
          'サーバーに接続できませんでした。もう一度お試しください。' : error.message;
        showStatus(detail, true);
      }
    } finally {
      if (activeRequest === controller) {
        activeRequest = null;
        updateControls();
        if (contentAdded) restoreChatPosition();
      }
    }
  }

  start.addEventListener('click', () => request('turn'));
  // Enter で送信、Shift + Enter で改行。
  // 日本語入力で漢字に変換している途中の Enter（変換の確定）では送信しない。
  function sendOnEnter(textarea, form) {
    textarea.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      form.requestSubmit();
    });
  }

  message.addEventListener('input', updateControls);
  sendOnEnter(message, form);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = message.value;
    if (activeRequest || !text.trim() || ![1, 3, 5].includes(history.length)) return;
    const entry = { role: 'user', text };
    if (history.length < 5) {
      request('turn', entry);
      return;
    }
    rememberChatPosition();
    addMessage(entry);
    message.value = '';
    request('score');
    restoreChatPosition();
  });
  retry.addEventListener('click', () => request('score'));
  reset.addEventListener('click', () => {
    activeRequest?.abort();
    activeRequest = null;
    history = [];
    conversationToken = undefined;
    chatPosition = 'latest';
    historyList.replaceChildren();
    message.value = '';
    result.hidden = true;
    diagnosis.hidden = true;
    diagnosisName.textContent = '';
    diagnosisComment.textContent = '';
    zeroScore.hidden = true;
    zeroScoreList.replaceChildren();
    missedPoints.hidden = true;
    missedPointsList.replaceChildren();
    for (const field of [total, mode, best, reason, improvement, savedNote]) field.textContent = '';
    improvementHeading.textContent = '改善例';
    showStatus('');
    updateControls();
    restoreChatPosition();
    start.focus();
  });

  // iOS など、キーボードでレイアウト領域が縮まらない環境にも合わせる。
  const viewport = window.visualViewport;
  if (viewport) {
    const syncViewportHeight = () => {
      if (viewport.scale === 1) {
        document.documentElement.style.setProperty('--visible-height', `${viewport.height}px`);
      } else {
        document.documentElement.style.removeProperty('--visible-height');
      }
    };
    viewport.addEventListener('resize', syncViewportHeight);
    syncViewportHeight();
  }

  updateControls();
})();
