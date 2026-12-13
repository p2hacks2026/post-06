'use strict';

// サーバーから開いた画面なら、その同じサーバーに頼む（ほかの人のパソコンやスマホからでも動く）。
// HTML ファイルを直接開いたとき（file://）だけ、このパソコンのサーバーに頼む。
const convertUrl = `${(location.protocol === 'file:' ? 'http://localhost:3000' : '')}/api/convert`;

const form = document.querySelector('#converter');
const message = document.querySelector('#message');
const count = document.querySelector('#character-count');
const convertButton = document.querySelector('#convert');
const convertLabel = document.querySelector('#convert-label');
const candidates = document.querySelector('#candidates');
const status = document.querySelector('#status');
let converting = false;

// 登録済みなら合い言葉（token）を付けて送る（合い言葉ありのサーバーでは必要）
function authHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  const token = localStorage.getItem('onetsu.token');
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function getCandidates(text) {
  let response;
  try {
    response = await fetch(convertUrl, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ text }),
    });
  } catch {
    throw new Error('変換サーバーに接続できませんでした。バックエンドが起動しているか確認してください。');
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof data?.error === 'string' ? data.error.trim() : '';
    // 回数切れ（429）のときは、サーバーの案内だけをそのまま出す
    if (detail && response.status === 429) throw new Error(detail);
    if (detail) throw new Error(`変換に失敗しました。${detail}`);
    throw new Error(`変換サーバーでエラーが発生しました（HTTP ${response.status}）。`);
  }

  if (!Array.isArray(data?.candidates) || !data.candidates.length ||
      !data.candidates.every((candidate) => typeof candidate === 'string' && candidate.trim())) {
    throw new Error('変換サーバーから候補を受け取れませんでした。もう一度お試しください。');
  }
  return data.candidates;
}

function updateForm() {
  count.textContent = `${message.value.length} / ${message.maxLength}`;
  convertButton.disabled = converting || !message.value.trim();
  convertLabel.textContent = converting ? '変換中…' : '変換する';
}

function showStatus(text, error = false) {
  status.textContent = text;
  status.toggleAttribute('data-error', error);
}

// クリップボードにコピーする。
// navigator.clipboard は https か localhost でしか使えないので（スマホから http://192.168.〜 で開いたときなど）、
// 使えないときは、見えない入力欄に入れて選んでコピーする昔ながらの方法を使う。
async function writeClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 下の方法でもう一度ためす
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length); // iPhone 用
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

async function copyCandidate(text) {
  if (await writeClipboard(text)) {
    showStatus('候補をコピーしました。');
  } else {
    // それでもだめなら、入力欄に入れて自分でコピーしてもらう
    message.value = text.slice(0, message.maxLength);
    updateForm();
    message.focus();
    message.select();
    showStatus('自動でコピーできなかったので、入力欄に入れました。長押し（右クリック）でコピーしてください。', true);
  }
}

function renderCandidates(texts) {
  candidates.replaceChildren(...texts.map((text, index) => {
    const item = document.createElement('li');
    item.className = 'candidate';

    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'candidate-text';
    select.textContent = text;
    select.addEventListener('click', () => {
      message.value = text.slice(0, message.maxLength);
      updateForm();
      showStatus('入力欄に候補を反映しました。');
    });

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'candidate-copy';
    copy.setAttribute('aria-label', `候補 ${index + 1} をコピー`);
    const icon = document.createElement('span');
    icon.className = 'copy-icon';
    icon.setAttribute('aria-hidden', 'true');
    copy.append(icon);
    copy.addEventListener('click', () => copyCandidate(text));

    item.append(select, copy);
    return item;
  }));
}

// Enter で送信、Shift + Enter で改行。
// 日本語入力で漢字に変換している途中の Enter（変換の確定）では送信しない。
function sendOnEnter(textarea, form) {
  textarea.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    form.requestSubmit();
  });
}

message.addEventListener('input', updateForm);
sendOnEnter(message, form);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = message.value.trim();
  if (converting || !text) return;

  converting = true;
  updateForm();
  showStatus('');
  candidates.setAttribute('aria-busy', 'true');
  try {
    renderCandidates(await getCandidates(text));
    showStatus('変換候補を表示しました。');
  } catch (error) {
    showStatus(error.message, true);
  } finally {
    candidates.removeAttribute('aria-busy');
    converting = false;
    updateForm();
  }
});

updateForm();
// Safariではキーボードが出てもレイアウトビューポートが縮まない。
(() => {
  const viewport = window.visualViewport;
  if (!viewport) return;

  const root = document.documentElement;
  const touch = window.matchMedia('(pointer: coarse) and (hover: none)');
  let layoutWidth;
  let orientation;
  let restingHeight = 0;
  let keyboardOpen = false;
  let frame = 0;

  function syncViewport() {
    frame = 0;
    const wasOpen = keyboardOpen;
    const unzoomed = Math.abs(viewport.scale - 1) < 0.001;
    if (unzoomed) {
      root.style.setProperty('--visible-height', `${viewport.height}px`);

      // 画面回転などで幅が変わったら、以前の高さを比較に使わない。
      const width = root.clientWidth;
      const angle = window.screen.orientation?.angle ?? window.orientation;
      if (layoutWidth !== width || orientation !== angle) {
        layoutWidth = width;
        orientation = angle;
        restingHeight = root.clientHeight;
        keyboardOpen = false;
      }
      restingHeight = Math.max(restingHeight, viewport.height);
      const editing = document.activeElement?.matches(
        'textarea:enabled:not([readonly]), input:is([type="text"], [type="password"]):enabled:not([readonly])',
      );
      // ブラウザのバーの開閉より大きな縮みを検出する。閉じたかどうかは
      // フォーカスではなく高さで判定する（iOSではフォーカスが残ることがある）。
      const heightLoss = restingHeight - viewport.height;
      const keyboardThreshold = Math.max(120, restingHeight * 0.18);
      keyboardOpen = touch.matches && (keyboardOpen || editing) && heightLoss >= keyboardThreshold;
    } else {
      root.style.removeProperty('--visible-height');
      keyboardOpen = false;
    }

    root.toggleAttribute('data-keyboard-open', keyboardOpen);
    if (keyboardOpen) {
      root.style.setProperty('--visible-top', `${viewport.pageTop}px`);
      if (!wasOpen && document.activeElement === message) {
        form.parentElement.scrollTop = 0;
      }
    } else {
      root.style.removeProperty('--visible-top');
    }
  }

  function scheduleSync() {
    if (!frame) frame = requestAnimationFrame(syncViewport);
  }

  viewport.addEventListener('resize', scheduleSync);
  viewport.addEventListener('scroll', scheduleSync);
  touch.addEventListener('change', scheduleSync);
  window.addEventListener('resize', scheduleSync);
  window.addEventListener('pageshow', scheduleSync);
  document.addEventListener('focusin', scheduleSync);
  document.addEventListener('focusout', scheduleSync);
  syncViewport();
})();
