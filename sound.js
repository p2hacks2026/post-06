(() => {
  'use strict';

  // ボタンを押したときに効果音（sounds/click.mp3）を鳴らします。
  // 「設定」の「効果音を鳴らす」で、オン／オフを切りかえられます（このブラウザに覚えます）。
  // iPhone はマナーモードのとき、ブラウザの効果音が鳴らない仕様です。

  const SOUND_URL = 'sounds/click.mp3';
  const STORAGE_KEY = 'onetsu.sound'; // 'off' なら鳴らさない
  const toggle = document.querySelector('#sound-toggle');

  let enabled = localStorage.getItem(STORAGE_KEY) !== 'off';
  if (toggle) toggle.checked = enabled;

  // Web Audio を使うと、連打しても遅れずに重ねて鳴らせる
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  let context = null;
  let buffer = null;
  let loading = null;

  function load() {
    if (!AudioContextClass) return Promise.resolve(null);
    if (!loading) {
      context = new AudioContextClass();
      loading = fetch(SOUND_URL)
        .then((response) => response.arrayBuffer())
        .then((data) => new Promise((resolve, reject) => context.decodeAudioData(data, resolve, reject)))
        .then((decoded) => { buffer = decoded; return decoded; })
        .catch(() => null);
    }
    return loading;
  }

  // Web Audio が使えないブラウザ用の予備
  const fallback = new Audio(SOUND_URL);
  fallback.preload = 'auto';

  async function play() {
    if (!enabled) return;
    try {
      await load();
      if (context && buffer) {
        if (context.state === 'suspended') await context.resume();
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.start();
        return;
      }
      const audio = fallback.cloneNode();
      await audio.play();
    } catch {
      // 鳴らせなくても、アプリの動きには関係ないので何もしない
    }
  }

  // ページ内のボタンが押されたら鳴らす（押せない状態のボタンは鳴らさない）
  document.addEventListener('click', (event) => {
    // 人が実際に押したときだけ鳴らす（プログラムが自動でタブを切りかえたときは鳴らさない）
    if (!event.isTrusted) return;
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    play();
  }, true);

  if (toggle) {
    toggle.addEventListener('change', () => {
      enabled = toggle.checked;
      localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
      if (enabled) play(); // オンにしたら、試しに1回鳴らす
    });
  }
})();
