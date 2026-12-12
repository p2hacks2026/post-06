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
