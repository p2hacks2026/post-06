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
  const breakdown = document.querySelector('#chat-breakdown');
  const best = document.querySelector('#chat-best');
  const reason = document.querySelector('#chat-reason');
  const improvementHeading = document.querySelector('#chat-improvement-heading');
  const improvement = document.querySelector('#chat-improvement');

  let history = [];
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

  function selectTab(tab) {
    const chatting = tab === chatTab;
    if (chatting === !chatPanel.hidden) return;
    if (chatting) convertPosition = convertPanel.scrollTop;
    else rememberChatPosition();
    convertTab.setAttribute('aria-selected', String(!chatting));
    chatTab.setAttribute('aria-selected', String(chatting));
    convertTab.tabIndex = chatting ? -1 : 0;
    chatTab.tabIndex = chatting ? 0 : -1;
    convertPanel.hidden = chatting;
    chatPanel.hidden = !chatting;
    if (chatting) restoreChatPosition();
    else convertPanel.scrollTop = convertPosition;
  }

  for (const tab of [convertTab, chatTab]) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? convertTab : event.key === 'End' ? chatTab :
        tab === convertTab ? chatTab : convertTab;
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
    const fields = [
      ['consideration', '気遣い', 30],
      ['naturalness', '自然さ', 30],
      ['melo', 'メロさ', 40],
    ];
    if (!bestReply || !replies[data?.improvementReplyNumber - 1] ||
        !Number.isInteger(data.total) || typeof data.reason !== 'string' ||
        typeof data.improvement !== 'string' ||
        !fields.every(([field]) => Number.isInteger(data.breakdown?.[field]))) {
      throw new Error('採点結果を読み取れませんでした。');
    }
    total.textContent = `${data.total} / 100点`;
    breakdown.replaceChildren(...fields.map(([field, label, max]) => {
      const item = document.createElement('li');
      item.textContent = `${label} ${data.breakdown[field]} / ${max}点`;
      return item;
    }));
    best.textContent = bestReply.text;
    reason.textContent = data.reason;
    improvementHeading.textContent = `改善例（${data.improvementReplyNumber}回目の返信）`;
    improvement.textContent = data.improvement;
    result.hidden = false;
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
      const response = await fetch(`http://localhost:3000/api/chat/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ history: payload }),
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
  message.addEventListener('input', updateControls);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = message.value.trim();
    if (activeRequest || !text || ![1, 3, 5].includes(history.length)) return;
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
    chatPosition = 'latest';
    historyList.replaceChildren();
    message.value = '';
    result.hidden = true;
    breakdown.replaceChildren();
    for (const field of [total, best, reason, improvement]) field.textContent = '';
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
