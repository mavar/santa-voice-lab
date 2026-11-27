const el = id => document.getElementById(id);
const player = new Audio();
const rows = new Map();
let samples = [];
let order = [];
let current;
let cursor = -1;
let timer;
let waiting = false;
let revision = 0;
let pending = Promise.resolve();
let failed = false;
const digits = id => String(id).padStart(3, '0');
const idLabel = id => '№ ' + digits(id);
const note = text => { el('message').textContent = text; };

async function api(path, payload) {
  const request = payload === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)
  };
  const response = await fetch(path, request);
  if (response.status === 409) throw Error('Обновите страницу и проверьте, что браузер принимает cookies.');
  if (!response.ok) throw Error('Сервер вернул ошибку ' + response.status);
  return response.json();
}

function save(payload) {
  pending = pending.then(() => api('/api/feedback', payload)).catch(error => {
    failed = true;
    note('Оценка не сохранена. Повторите действие. ' + error.message);
  });
}

function syncVote(sample, vote) {
  return pending.then(() => api('/api/feedback', {id: sample.id, vote}));
}

async function toggleVote(sample, value) {
  if (!sample || sample.savingVote) return;
  const vote = sample.vote === value ? 0 : value;
  sample.savingVote = true;
  refresh();
  const status = el('vote-status');
  status.textContent = 'Сохраняем оценку…';
  const submission = syncVote(sample, vote);
  pending = submission.catch(() => {});
  try {
    const result = await submission;
    sample.vote = result.vote;
    status.textContent = idLabel(sample.id) + (vote ? ' — оценка сохранена.' : ' — оценка снята.');
  } catch (error) {
    status.textContent = 'Оценка не сохранилась. ' + error.message;
  } finally {
    sample.savingVote = false;
    refresh();
  }
}

function voteState(container, sample) {
  for (const [selector, value] of [['.like', 1], ['.dislike', -1]]) {
    const button = container.querySelector(selector);
    button.setAttribute('aria-pressed', sample.vote === value);
    button.setAttribute('aria-disabled', Boolean(sample.savingVote));
  }
}

function refresh() {
  el('total').textContent = samples.length;
  el('heard').textContent = samples.filter(s => s.listens).length;
  el('likes').textContent = samples.filter(s => s.vote === 1).length;
  el('favorites').disabled = !samples.some(s => s.vote === 1);
  el('on-air').hidden = !current;
  if (current) {
    el('playing-number').textContent = digits(current.id);
    el('playing-label').lastChild.textContent = player.ended ? 'Прослушано' : player.paused ? 'На паузе' : 'Сейчас звучит';
    voteState(el('on-air'), current);
  }
  for (const sample of samples) {
    const row = rows.get(sample.id);
    row.hidden = (el('only').checked && sample.vote !== 1) ||
      (el('generation').value !== '' && String(sample.generation) !== el('generation').value);
    row.classList.toggle('active', sample === current);
    voteState(row, sample);
  }
}

function stop() {
  clearTimeout(timer);
  revision++;
  player.pause();
  waiting = false;
  if (current) rows.get(current.id).querySelector("progress").value = 0;
  player.removeAttribute('src');
  player.load();
  current = undefined;
  order = [];
  cursor = -1;
  refresh();
}
async function playAt(index) {
  if (index < 0 || index >= order.length) return;
  clearTimeout(timer);
  waiting = false;
  const ticket = ++revision;
  player.pause();
  if (current) rows.get(current.id).querySelector('progress').value = 0;
  cursor = index;
  current = order[index];
  el('playing-progress').value = 0;
  el('vote-status').textContent = '';
  player.src = '/audio/' + current.id;
  player.volume = Number(el('volume').value);
  note('Сейчас играет ' + idLabel(current.id));
  refresh();
  try {
    await player.play();
  } catch (error) {
    if (ticket === revision) note('Не удалось включить голос. Нажмите «Слушать», чтобы повторить.');
  }
}
function visible() { return samples.filter(s => !rows.get(s.id).hidden); }
function start(items) {
  stop();
  order = [...items];
  if (el('shuffle').checked) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  if (order.length) playAt(0);
  else note('В этом списке пока нет голосов.');
}
function eventId() {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
player.addEventListener('ended', () => {
  if (!current || !player.ended) return;
  current.listens++;
  save({id: current.id, event: eventId()});
  refresh();
  if (cursor + 1 < order.length) {
    const ticket = revision;
    waiting = true;
    timer = setTimeout(() => { if (ticket === revision) playAt(cursor + 1); }, Number(el('gap').value));
  } else note('Прослушивание завершено. Вы можете отправить оценки.');
});
player.addEventListener('timeupdate', () => {
  if (current && player.duration) {
    const fraction = player.currentTime / player.duration;
    rows.get(current.id).querySelector('progress').value = fraction;
    el('playing-progress').value = fraction;
  }
});
player.addEventListener('playing', refresh);
player.addEventListener('pause', refresh);
el('playing-like').onclick = () => toggleVote(current, 1);
el('playing-dislike').onclick = () => toggleVote(current, -1);
function togglePause() {
  clearTimeout(timer);
  if (!current) return;
  if (waiting) {
    waiting = false;
    note('Пауза перед следующим голосом.');
    return;
  }
  if (player.ended && cursor + 1 < order.length) { playAt(cursor + 1); return; }
  if (player.paused && !player.ended) player.play().catch(() => note('Не удалось продолжить.'));
  else player.pause();
}
el('all').onclick = () => start(visible());
el('favorites').onclick = () => start(samples.filter(s => s.vote === 1));
el('pause').onclick = togglePause;
el('stop').onclick = () => { stop(); note('Воспроизведение остановлено.'); };
el('prev').onclick = () => playAt(cursor - 1);
el('next').onclick = () => playAt(cursor + 1);
el('volume').oninput = () => { player.volume = Number(el('volume').value); };
el('only').onchange = el('generation').onchange = refresh;
const commentEditors = new Map();

function commentEditor(sample, row) {
  const input = row.querySelector('textarea');
  const status = row.querySelector('.comment-status');
  const summary = row.querySelector('summary');
  input.value = sample.comment;
  let timer;
  let queued;
  let version = 0;

  const show = (state, text) => {
    status.dataset.state = state;
    status.textContent = text;
  };
  const saved = () => {
    summary.textContent = sample.comment ? 'Комментарий ✓' : 'Комментарий';
    show('saved', sample.comment ? '✓ Сохранено' : '✓ Комментарий удалён');
  };
  if (sample.comment) saved();

  function flush() {
    clearTimeout(timer);
    if (queued?.text === input.value) return queued.promise;
    if (!queued && sample.comment === input.value) return Promise.resolve(true);
    const text = input.value;
    const revision = ++version;
    show('saving', 'Сохраняем…');
    const request = pending.then(() => api('/api/feedback', {id: sample.id, comment: text}));
    const promise = request.then(() => {
      sample.comment = text;
      if (revision === version && input.value === text) saved();
      return true;
    }, () => {
      if (revision === version && input.value === text) show('error', 'Сбой сохранения. Нажмите «Сохранить».');
      return false;
    }).finally(() => {
      if (queued?.promise === promise) queued = undefined;
    });
    pending = promise;
    queued = {text, promise};
    return promise;
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    show('editing', 'Автосохранение…');
    timer = setTimeout(flush, 550);
  });
  input.addEventListener('blur', flush);
  row.querySelector('.comment-save').onclick = () => {
    flush().then(ok => { if (ok && input.value === sample.comment) saved(); });
  };
  return {flush, dirty: () => input.value !== sample.comment || Boolean(queued)};
}
window.addEventListener('beforeunload', event => {
  if ([...commentEditors.values()].some(editor => editor.dirty())) {
    event.preventDefault();
    event.returnValue = '';
  }
});

el('submit').onclick = async () => {
  try {
    const comments = await Promise.all([...commentEditors.values()].map(editor => editor.flush()));
    if (comments.includes(false)) {
      note('Часть комментариев не сохранена. Попробуйте ещё раз.');
      return;
    }
    await pending;
    if (failed) { failed = false; return; }
    await api('/api/submit', {confirm: true});
    note('Результаты отправлены.');
  } catch (error) { note(error.message); }
};
function createRow(sample) {
  const row = document.createElement('article');
  row.className = 'row';
  row.innerHTML = '<strong class="number"><span class="number-mark">№</span><span class="digits"></span></strong><div class="controls"><button class="play">▶ Слушать</button><button class="pause">Пауза</button><button class="repeat">Повторить</button><progress max="1" value="0" aria-label="Прогресс"></progress></div><div class="controls"><button class="vote like"><span aria-hidden="true">♥</span> Нравится</button><button class="vote dislike"><span aria-hidden="true">×</span> Не подходит</button></div><details><summary>Комментарий</summary><textarea aria-label="Комментарий" maxlength="400" rows="2" placeholder="Что понравилось или не подошло?"></textarea><div class="comment-actions"><button type="button" class="comment-save">Сохранить</button><span class="comment-status" role="status"></span></div></details>';
  row.querySelector('.digits').textContent = digits(sample.id);
  row.querySelector('.play').onclick = () => {
    const index = order.indexOf(sample);
    if (index >= 0) playAt(index);
    else start([sample]);
  };
  row.querySelector('.pause').onclick = () => { if (current === sample) togglePause(); };
  row.querySelector('.repeat').onclick = row.querySelector('.play').onclick;
  for (const [selector, value] of [['.like', 1], ['.dislike', -1]]) {
    row.querySelector(selector).onclick = () => toggleVote(sample, value);
  }
  commentEditors.set(sample.id, commentEditor(sample, row));
  rows.set(sample.id, row);
  el('list').append(row);
}
try {
  const trial = new URLSearchParams(location.search).get('trial');
  samples = await api(['1', '2', '3'].includes(trial) ? '/api/catalog?trial=' + trial : '/api/catalog');
  if (trial === '3') {
    document.querySelector('h1').textContent = 'Дед Мороз говорит с гостем';
    document.querySelector('header p').textContent = 'Послушайте, как звучат приветствие, паузы и вопрос. Отметьте голос, которому верите.';
  } else if (trial === '2') {
    document.querySelector('h1').textContent = 'Новые голоса Деда Мороза';
    document.querySelector('header p').textContent = 'Все голоса говорят одну и ту же фразу по-русски. Отметьте, какие звучат живее.';
  } else if (trial === '1') {
    document.querySelector('h1').textContent = 'Сравнение голосов Деда Мороза';
    document.querySelector('header p').textContent = 'Первые два голоса знакомые. Послушайте все варианты и отметьте, какой звучит живее.';
  }
  samples.forEach(createRow);
  for (const gen of [...new Set(samples.map(s => s.generation))].sort((a,b) => a-b)) {
    el('generation').add(new Option(String(gen), gen));
  }
  refresh();
  if (!samples.length) note('Опубликованные голоса пока не появились.');
} catch (error) { note(error.message); }
