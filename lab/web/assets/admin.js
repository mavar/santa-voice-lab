const el = id => document.getElementById(id);
const chosen = new Set();
const player = new Audio();
let samples = [];
let revision = 0;
const report = message => { el('message').textContent = message; };
async function api(path, payload) {
  const options = payload === undefined ? {} : {method:'POST',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)};
  const response = await fetch(path, options);
  if (!response.ok) throw Error('Ошибка сервера ' + response.status);
  return response.json();
}
function render() {
  el('list').replaceChildren();
  const generation = el('generation').value;
  for (const sample of samples.filter(s => generation === '' || String(s.generation) === generation)) {
    const row = document.createElement('article');
    row.className = 'row';
    row.innerHTML = '<label class="number"><input type="checkbox"><span></span></label><div><strong></strong><p class="score"></p><p class="details"></p></div><div class="controls"><button class="processed">▶ Образец</button><button class="original">▶ Исходник</button><button class="toggle"></button></div><details><summary>Параметры и комментарии</summary><pre></pre></details>';
    row.querySelector('span').textContent = ' №' + String(sample.id).padStart(3,'0');
    row.querySelector('strong').textContent = [sample.voice, sample.role, sample.model].filter(Boolean).join(' · ');
    const place = samples.findIndex(voice => voice.likes === sample.likes) + 1;
    row.querySelector('.score').textContent = (sample.likes ? place + '-е место · ' : '') + '♥ ' + sample.likes;
    row.querySelector('.details').textContent = 'Поколение ' + sample.generation +
      ' · Не подходит ' + sample.dislikes + ' · Прослушивания ' + sample.listens;
    const input = row.querySelector('input');
    input.checked = chosen.has(sample.id);
    input.onchange = () => input.checked ? chosen.add(sample.id) : chosen.delete(sample.id);
    for (const [selector, original] of [['.processed',false],['.original',true]]) {
      row.querySelector(selector).onclick = () => {
        player.pause();
        player.src = '/admin/audio/' + sample.id + (original ? '?original=true' : '');
        player.play().catch(error => report(error.message));
      };
    }
    const toggle = row.querySelector('.toggle');
    toggle.textContent = sample.status === 'published' ? 'Скрыть' : 'Опубликовать';
    toggle.onclick = async () => {
      try {
        await api('/admin/visibility/' + sample.id, {published: sample.status !== 'published'});
        await load();
      } catch (error) { report(error.message); }
    };
    row.querySelector('pre').textContent = JSON.stringify(sample, null, 2);
    el('list').append(row);
  }
}
async function load() {
  const requested = ++revision;
  const latest = await api('/admin/catalog');
  if (requested !== revision || JSON.stringify(samples) === JSON.stringify(latest)) return;
  samples = latest;
  const generations = el('generation');
  const previous = generations.value;
  generations.replaceChildren(new Option('Все', ''));
  for (const gen of [...new Set(samples.map(s => s.generation))].sort((a,b) => a-b)) {
    generations.add(new Option(String(gen), gen));
  }
  generations.value = previous;
  render();
}
el('generation').onchange = render;
el('variants').onclick = async () => {
  if (!chosen.size || chosen.size > 6) { report('Выберите от одного до шести образцов.'); return; }
  el('variants').disabled = true;
  report('Обрабатываем варианты…');
  try {
    const result = await api('/admin/variants', {ids:[...chosen]});
    report('Черновики готовы: ' + result.ids.map(id => '№' + String(id).padStart(3,'0')).join(', '));
    await load();
  } catch (error) { report(error.message); }
  finally { el('variants').disabled = false; }
};
const refresh = () => load().catch(error => report(error.message));
el('refresh').onclick = refresh;
window.addEventListener('focus', refresh);
setInterval(() => {
  if (!document.hidden && !el('list').contains(document.activeElement)) refresh();
}, 10000);
refresh();

const voiceNumber = id => '№' + String(id).padStart(3, '0');
const inviteStatus = message => { el('invite-status').textContent = message; };
async function loadInvites() {
  const invitations = await api('/admin/invitations');
  el('invite-list').replaceChildren(...invitations.map(invitation => {
    const row = document.createElement('div');
    row.className = 'invite-row';
    const label = document.createElement('input');
    label.maxLength = 80;
    label.value = invitation.label;
    label.setAttribute('aria-label', 'Пометка приглашения');
    label.placeholder = 'Без пометки';
    const save = document.createElement('button');
    save.textContent = 'Сохранить пометку';
    save.onclick = async () => {
      try {
        await api('/admin/invitations/' + invitation.code, {label: label.value});
        inviteStatus('Пометка сохранена.');
      } catch (error) { inviteStatus(error.message); }
    };
    const url = new URL('/invite/' + invitation.code, location.origin);
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = 'Открыть';
    const copy = document.createElement('button');
    copy.textContent = 'Копировать ссылку';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(url.href);
        inviteStatus('Ссылка скопирована.');
      } catch { inviteStatus('Откройте ссылку и скопируйте адрес из меню ссылки.'); }
    };
    const summary = document.createElement('p');
    const list = ids => ids.map(voiceNumber).join(', ') || '—';
    summary.textContent = 'Нравится: ' + list(invitation.likes) + ' · Не подходит: ' + list(invitation.dislikes);
    row.append(label, save, link, copy, summary);
    return row;
  }));
}
el('invite-form').onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    await api('/admin/invitations', {label: el('invite-label').value});
    el('invite-label').value = '';
    await loadInvites();
    inviteStatus('Приглашение создано.');
  } catch (error) { inviteStatus(error.message); }
  finally { button.disabled = false; }
};
const refreshInvites = () => loadInvites().catch(error => inviteStatus(error.message));
el('refresh').addEventListener('click', refreshInvites);
refreshInvites();
