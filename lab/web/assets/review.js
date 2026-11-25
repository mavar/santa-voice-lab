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
const idLabel = id => '№' + String(id).padStart(3, '0');
const note = text => { el('message').textContent = text; };

async function api(path, payload) {
  const request = payload === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)
  };
  const response = await fetch(path, request);
  if (!response.ok) throw Error('Сервер вернул ошибку ' + response.status);
  return response.json();
}

function save(payload) {
  pending = pending.then(() => api('/api/feedback', payload)).catch(error => {
    failed = true;
    note('Оценка не сохранена. Повторите действие. ' + error.message);
  });
}

function refresh() {
  el('total').textContent = samples.length;
  el('heard').textContent = samples.filter(s => s.listens).length;
  el('likes').textContent = samples.filter(s => s.vote === 1).length;
  el('favorites').disabled = !samples.some(s => s.vote === 1);
  for (const sample of samples) {
    const row = rows.get(sample.id);
    row.hidden = (el('only').checked && sample.vote !== 1) ||
      (el('generation').value !== '' && String(sample.generation) !== el('generation').value);
    row.classList.toggle('active', sample === current);
    row.querySelector('.like').setAttribute('aria-pressed', sample.vote === 1);
    row.querySelector('.dislike').setAttribute('aria-pressed', sample.vote === -1);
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
  player.src = '/audio/' + current.id;
  player.volume = Number(el('volume').value);
  note('Сейчас играет ' + idLabel(current.id));
  refresh();
  try {
    await player.play();
    if (ticket === revision) localStorage.setItem('santa-last', String(current.id));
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
  if (current && player.duration) rows.get(current.id).querySelector('progress').value = player.currentTime / player.duration;
});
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
el('resume').onclick = () => {
  const saved = Number(localStorage.getItem('santa-last'));
  order = visible();
  if (order.length) playAt(Math.max(0, order.findIndex(s => s.id === saved)));
};
el('submit').onclick = async () => {
  try {
    for (const sample of samples) {
      const comment = rows.get(sample.id).querySelector('textarea').value;
      if (comment !== sample.comment) save({id: sample.id, comment});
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
  row.innerHTML = '<strong class="number"></strong><div class="controls"><button class="play">▶ Слушать</button><button class="pause">Пауза</button><button class="repeat">Повторить</button><progress max="1" value="0" aria-label="Прогресс"></progress></div><div class="controls"><button class="like">Нравится</button><button class="dislike">Не подходит</button></div><details><summary>Комментарий</summary><textarea aria-label="Комментарий" maxlength="400" rows="2" placeholder="Что понравилось или не подошло?"></textarea></details>';
  row.querySelector('.number').textContent = idLabel(sample.id);
  row.querySelector('.play').onclick = () => {
    const index = order.indexOf(sample);
    if (index >= 0) playAt(index);
    else start([sample]);
  };
  row.querySelector('.pause').onclick = () => { if (current === sample) togglePause(); };
  row.querySelector('.repeat').onclick = row.querySelector('.play').onclick;
  for (const [selector, value] of [['.like', 1], ['.dislike', -1]]) {
    row.querySelector(selector).onclick = () => {
      sample.vote = sample.vote === value ? 0 : value;
      save({id: sample.id, vote: sample.vote});
      refresh();
    };
  }
  const comment = row.querySelector('textarea');
  comment.value = sample.comment;
  comment.onchange = () => save({id: sample.id, comment: comment.value});
  rows.set(sample.id, row);
  el('list').append(row);
}
try {
  samples = await api('/api/catalog');
  samples.forEach(createRow);
  for (const gen of [...new Set(samples.map(s => s.generation))].sort((a,b) => a-b)) {
    el('generation').add(new Option(String(gen), gen));
  }
  refresh();
  if (!samples.length) note('Опубликованные голоса пока не появились.');
} catch (error) { note(error.message); }

