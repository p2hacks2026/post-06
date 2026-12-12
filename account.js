(() => {
  'use strict';

  // ユーザー登録・マイページ・ランキングの画面です。
  // 登録すると、サーバーから合い言葉（token）がもらえるので、このブラウザに保存します。
  // （ブラウザのデータを消すと、同じユーザーとして入れなくなります）

  // サーバーから開いた画面なら、その同じサーバーに頼む（ほかの人のパソコンやスマホからでも動く）。
  // HTML ファイルを直接開いたとき（file://）だけ、このパソコンのサーバーに頼む。
  const API_BASE = `${(location.protocol === 'file:' ? 'http://localhost:3000' : '')}/api`;
  const TOKEN_KEY = 'onetsu.token';
  const GENDER_LABELS = { male: '男', female: '女性', other: 'その他', none: '回答しない' };
  // ランキングでの呼び方（女の子は丁寧に、男はそっけなく）。「回答しない」は出さない
  const RANKING_GENDER = { male: '男', female: '女の子', other: 'その他' };

  const $ = (selector) => document.querySelector(selector);
  const lead = $('#account-lead');
  const profile = $('#profile');
  const profileName = $('#profile-name');
  const profileGender = $('#profile-gender');
  const profileEdit = $('#profile-edit');
  const form = $('#account-form');
  const formHeading = $('#account-form-heading');
  const nameInput = $('#account-name');
  const submit = $('#account-submit');
  const cancel = $('#account-cancel');
  const accountStatus = $('#account-status');
  const historySection = $('#score-history');
  const summary = $('#score-summary');
  const scoreList = $('#score-list');
  const scoreStatus = $('#score-status');
  const rankingList = $('#ranking-list');
  const rankingMe = $('#ranking-me');
  const rankingStatus = $('#ranking-status');
  const rankingRefresh = $('#ranking-refresh');

  let user = null; // 登録済みならユーザー情報
  let needsAccessCode = false; // サーバーに合い言葉が設定されているか
  const accessCodeField = $('#access-code-field');
  const accessCodeInput = $('#account-access-code');
  let busy = false;

  const getToken = () => localStorage.getItem(TOKEN_KEY);

  // サーバーに頼む。失敗したら、画面に出せる日本語のエラーを投げる
  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(API_BASE + path, { method, headers, body: body && JSON.stringify(body) });
    } catch {
      throw new Error('サーバーに接続できませんでした。バックエンドが起動しているか確認してください。');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(data?.error || `通信に失敗しました（HTTP ${response.status}）。`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function setStatus(element, text, error = false) {
    element.textContent = text;
    element.toggleAttribute('data-error', error);
  }

  const formatDate = (iso) => new Date(iso).toLocaleString('ja-JP', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  // ---- プロフィール・登録フォーム ----

  function showForm(editing) {
    form.hidden = false;
    profile.hidden = editing ? true : profile.hidden;
    formHeading.textContent = editing ? 'プロフィールの変更' : 'ユーザー登録';
    submit.textContent = editing ? '保存する' : '登録する';
    cancel.hidden = !editing;
    nameInput.value = editing ? user.name : '';
    for (const radio of form.elements.gender) radio.checked = editing && radio.value === user.gender;
    // 合い言葉は、新しく登録するときだけ聞く
    accessCodeField.hidden = editing || !needsAccessCode;
    accessCodeInput.required = !accessCodeField.hidden;
    setStatus(accountStatus, '');
  }

  function render() {
    // 性別を画面のいちばん外側に印として付ける。男なら style.css の「ボロ版」になる（ネタ機能）
    if (user) document.documentElement.dataset.gender = user.gender;
    else delete document.documentElement.dataset.gender;
    lead.hidden = Boolean(user);
    historySection.hidden = !user;
    if (!user) {
      profile.hidden = true;
      showForm(false);
      return;
    }
    form.hidden = true;
    profile.hidden = false;
    profileName.textContent = user.name;
    profileGender.textContent = GENDER_LABELS[user.gender] ?? '';
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const name = nameInput.value.trim();
    const gender = form.elements.gender.value;
    if (!name) return setStatus(accountStatus, '名前を入力してください。', true);
    if (!gender) return setStatus(accountStatus, '性別を選んでください。', true);

    busy = true;
    submit.disabled = true;
    setStatus(accountStatus, user ? '保存しています…' : '登録しています…');
    try {
      if (user) {
        user = (await api('/me', { method: 'PATCH', body: { name, gender } })).user;
      } else {
        const data = await api('/users', { method: 'POST', body: { name, gender, accessCode: accessCodeInput.value.trim() } });
        localStorage.setItem(TOKEN_KEY, data.token);
        user = data.user;
        loadScores();
        render();
        finishOnboarding();
      }
      render();
    } catch (error) {
      setStatus(accountStatus, error.message, true);
    } finally {
      busy = false;
      submit.disabled = false;
    }
  });

  profileEdit.addEventListener('click', () => {
    showForm(true);
    nameInput.focus();
  });
  cancel.addEventListener('click', render);

  // ---- 採点の記録 ----

  function scoreItem(score) {
    const item = document.createElement('li');
    const details = document.createElement('details');
    const head = document.createElement('summary');
    const date = document.createElement('span');
    date.textContent = formatDate(score.createdAt);
    const points = document.createElement('strong');
    points.textContent = `${score.total} / 100点`;
    head.append(date, points);

    const assessment = document.createElement('p');
    assessment.className = 'note';
    assessment.textContent = `${score.mode && score.mode !== '旧方式' ? `${score.mode}。` : ''}相手への気遣い、会話の流れに合う自然さ、心を動かすメロさを評価しています。`;

    // 会話の流れ（良かった返信に★をつける）
    const talk = document.createElement('ol');
    talk.className = 'chat-history';
    let replyNumber = 0;
    for (const entry of score.history) {
      const line = document.createElement('li');
      const fromUser = entry.role === 'user';
      if (fromUser) replyNumber++;
      line.className = fromUser ? 'chat-user' : 'chat-ai';
      const who = document.createElement('strong');
      who.textContent = fromUser ?
        `あなた${replyNumber === score.bestReplyNumber ? ' ★良かった返信' : ''}` : 'AI';
      const text = document.createElement('p');
      text.textContent = entry.text;
      line.append(who, text);
      talk.append(line);
    }

    const reason = document.createElement('p');
    reason.textContent = `良かった理由：${score.reason}`;
    const improvement = document.createElement('p');
    improvement.textContent = `改善例（${score.improvementReplyNumber}回目の返信）：${score.improvement}`;

    details.append(head, assessment);
    if (score.zeroScoreReplies?.length) {
      const label = document.createElement('p');
      label.textContent = '0点の理由（強制0点ルールに該当した返信）';
      const list = document.createElement('ul');
      list.className = 'zero-score-replies';
      for (const { replyNumber, text } of score.zeroScoreReplies) {
        const match = document.createElement('li');
        match.textContent = `返信${replyNumber}「${text}」`;
        list.append(match);
      }
      details.append(label, list);
    }
    details.append(talk, reason);
    if (score.missedPoints?.length) {
      const replies = score.history.filter(({ role }) => role === 'user');
      const heading = document.createElement('h3');
      heading.textContent = '惜しかったポイント';
      const list = document.createElement('ul');
      list.className = 'score-quotes';
      for (const { replyNumber, reason } of score.missedPoints) {
        const item = document.createElement('li');
        const quote = document.createElement('strong');
        quote.textContent = `返信${replyNumber}「${replies[replyNumber - 1].text}」`;
        const detail = document.createElement('p');
        detail.textContent = reason;
        item.append(quote, detail);
        list.append(item);
      }
      details.append(heading, list);
    }
    details.append(improvement);
    item.append(details);
    return item;
  }

  async function loadScores() {
    if (!user) return;
    setStatus(scoreStatus, '読み込んでいます…');
    try {
      const { scores } = await api('/me/scores');
      scoreList.replaceChildren(...scores.map(scoreItem));
      if (scores.length === 0) {
        summary.textContent = '';
        setStatus(scoreStatus, 'まだ記録がありません。「診断」で3回返信すると、ここに保存されます。');
        return;
      }
      const totals = scores.map((s) => s.total);
      const average = Math.round(totals.reduce((a, b) => a + b, 0) / totals.length);
      summary.textContent = `${scores.length}回　最高 ${Math.max(...totals)}点　平均 ${average}点`;
      setStatus(scoreStatus, '');
    } catch (error) {
      setStatus(scoreStatus, error.message, true);
    }
  }

  // ---- ランキング ----

  function rankingItem(row) {
    const item = document.createElement('li');
    if (row.isMe) item.className = 'is-me';
    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = `${row.rank}位`;
    const name = document.createElement('div');
    name.className = 'rank-name';
    name.textContent = row.isMe ? `${row.name}（あなた）` : row.name;
    const label = RANKING_GENDER[row.gender];
    if (label) {
      const gender = document.createElement('span');
      gender.className = `rank-gender gender-${row.gender}`;
      gender.textContent = label;
      name.append(' ', gender);
    }
    const best = document.createElement('strong');
    best.textContent = `${row.best}点`;
    item.append(rank, name, best);
    if (row.talk) item.append(talkDetails(row));
    return item;
  }

  // 上位3位の人の、最高点を出したときの会話（タップで開く）
  function talkDetails(row) {
    const details = document.createElement('details');
    details.className = 'rank-talk';
    const summary = document.createElement('summary');
    summary.textContent = '会話を見る';
    const talk = document.createElement('ol');
    talk.className = 'chat-history';
    let replyNumber = 0;
    for (const entry of row.talk.history) {
      const fromUser = entry.role === 'user';
      if (fromUser) replyNumber++;
      const line = document.createElement('li');
      line.className = fromUser ? 'chat-user' : 'chat-ai';
      const who = document.createElement('strong');
      who.textContent = fromUser ?
        `${row.name}${replyNumber === row.talk.bestReplyNumber ? ' ★良かった返信' : ''}` : 'AI';
      const text = document.createElement('p');
      text.textContent = entry.text;
      line.append(who, text);
      talk.append(line);
    }
    details.append(summary, talk);
    if (row.talk.reason) {
      const reason = document.createElement('p');
      reason.className = 'note';
      reason.textContent = `良かった理由：${row.talk.reason}`;
      details.append(reason);
    }
    return details;
  }

  // 対戦の勝ち数ランキングの1行（勝ち数・試合数・最高連勝・いまの連勝）
  function battleItem(row) {
    const item = document.createElement('li');
    if (row.isMe) item.className = 'is-me';
    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = `${row.rank}位`;
    const name = document.createElement('div');
    name.className = 'rank-name';
    name.textContent = row.isMe ? `${row.name}（あなた）` : row.name;
    const label = RANKING_GENDER[row.gender];
    if (label) {
      const gender = document.createElement('span');
      gender.className = `rank-gender gender-${row.gender}`;
      gender.textContent = label;
      name.append(' ', gender);
    }
    const detail = document.createElement('div');
    detail.className = 'note';
    detail.textContent = `${row.plays}戦・最高${row.bestStreak}連勝`;
    name.append(detail);
    const wins = document.createElement('div');
    wins.className = 'rank-wins';
    const count = document.createElement('strong');
    count.textContent = `${row.wins}勝`;
    wins.append(count);
    if (row.streak >= 2) {
      const streak = document.createElement('span');
      streak.className = 'rank-streak';
      streak.textContent = `🔥${row.streak}連勝中`;
      wins.append(streak);
    }
    item.append(rank, name, wins);
    return item;
  }

  // 「診断」と「対戦」の切りかえ
  const RANKING_MODES = {
    score: {
      path: '/ranking',
      lead: '診断の最高点で並んでいます。上位3人は、最高点を出したときの会話が見られます。',
      item: rankingItem,
      me: (me, players) => `あなたは ${players}人中 ${me.rank}位（${me.best}点）です。`,
      empty: 'まだ記録がありません。「診断」をすると、ここに載ります。',
    },
    battle: {
      path: '/ranking/battle',
      lead: '対戦で1位になった回数（勝ち数）で並んでいます。2人以上が返信した試合だけ数えます。',
      item: battleItem,
      me: (me, players) => `あなたは ${players}人中 ${me.rank}位（${me.wins}勝・${me.plays}戦）です。`,
      empty: 'まだ記録がありません。「対戦」で1位になると、ここに載ります。',
    },
  };
  let rankingMode = 'score';
  const rankingLead = $('#ranking-lead');
  const modeButtons = { score: $('#ranking-mode-score'), battle: $('#ranking-mode-battle') };
  for (const [mode, button] of Object.entries(modeButtons)) {
    button.addEventListener('click', () => {
      if (rankingMode === mode) return;
      rankingMode = mode;
      for (const [m, b] of Object.entries(modeButtons)) b.setAttribute('aria-pressed', String(m === mode));
      rankingList.replaceChildren();
      loadRanking();
    });
  }

  async function loadRanking() {
    const mode = RANKING_MODES[rankingMode];
    rankingLead.textContent = mode.lead;
    setStatus(rankingStatus, '読み込んでいます…');
    rankingRefresh.disabled = true;
    try {
      const data = await api(mode.path);
      if (RANKING_MODES[rankingMode] !== mode) return; // 読み込み中に切りかえられた
      rankingList.replaceChildren(...data.ranking.map(mode.item));
      // 自分が上位に入っていないときは、自分の順位を別に出す
      const meShown = data.ranking.some((row) => row.isMe);
      rankingMe.hidden = !data.me || meShown;
      if (data.me && !meShown) rankingMe.textContent = mode.me(data.me, data.players);
      setStatus(rankingStatus, data.ranking.length === 0 ? mode.empty : '');
    } catch (error) {
      setStatus(rankingStatus, error.message, true);
    } finally {
      rankingRefresh.disabled = false;
    }
  }

  rankingRefresh.addEventListener('click', loadRanking);

  // タブが開かれたら最新の情報を読み込む
  document.addEventListener('tabchange', (event) => {
    if (event.detail.tab === 'ranking-tab') loadRanking();
    if (event.detail.tab === 'account-tab') loadScores();
  });

  // ---- 最初に、登録済みかどうかを確認する ----

  // ---- はじめての人は、まず登録画面だけを出す ----
  // ページを開いた直後は、HTML の時点で「登録画面だけ」の状態になっています（.app.onboarding）。
  // 登録済みだと分かったら、メイン画面（文章変換）に進みます。

  const app = document.querySelector('.app');
  const pageTitle = document.querySelector('#account-panel .page-header h1');
  const ONBOARDING_LEAD = lead.textContent;
  const MYPAGE_LEAD = '登録すると、診断の採点結果が保存され、順位に参加できます。';

  function startOnboarding() {
    app.classList.add('onboarding'); // 下のタブを隠して、登録するまでほかの画面に行けないようにする
    $('#account-tab').click();
    pageTitle.textContent = 'ようこそ';
    lead.textContent = ONBOARDING_LEAD;
  }

  function finishOnboarding() {
    if (!app.classList.contains('onboarding')) return;
    app.classList.remove('onboarding');
    pageTitle.textContent = '設定';
    lead.textContent = MYPAGE_LEAD;
    $('#convert-tab').click(); // メイン画面へ
  }

  async function start() {
    // 合い言葉が必要なサーバーか、先に聞いておく
    try {
      needsAccessCode = Boolean((await api('/config')).accessCode);
    } catch {
      needsAccessCode = false;
    }
    let problem = '';
    if (getToken()) {
      try {
        user = (await api('/me')).user;
      } catch (error) {
        // 合い言葉が使えない（サーバーのデータが消えた等）ときは、登録し直してもらう
        if (error.status === 401) localStorage.removeItem(TOKEN_KEY);
        else problem = error.message;
      }
    }
    render();
    if (user) {
      finishOnboarding();
    } else {
      startOnboarding();
      nameInput.focus();
    }
    if (problem) setStatus(accountStatus, `${problem}（サーバーが起動しているか確認して、ページを再読み込みしてください）`, true);
  }

  start();
})();
