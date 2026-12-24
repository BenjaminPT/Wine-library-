'use strict';
/* База и формат записей те же, что в первой версии: старые вина открываются как есть. */
const DB = 'wine-journal-v1', STORE = 'bottles';
const TYPES = ['Красное', 'Белое', 'Розовое', 'Игристое', 'Десертное', 'Оранжевое', 'Петнат', 'Сидр'];
const APPLES = ['Антоновка', 'Бреберн', 'Гала', 'Гольден Делишес', 'Гренни Смит', 'Дабинетт', 'Джонаголд', 'Кингстон Блэк', 'Фуджи', 'Яблочный купаж', 'Груша (перри)'];
const STEPS = ['Фото', 'Вино', 'Место', 'Вкус'];
const TEXT_KEYS = ['type', 'name', 'grape', 'country', 'region', 'appellation', 'year', 'producer', 'aromas', 'notes', 'tasted'];
const $ = id => document.getElementById(id);

let db, wines = [];
const view = { q: '', type: '', country: '', grape: '', rating: 0, sort: 'added' };
let draft = null, initial = '', step = 0, photoBusy = false, currentHash = '', leaving = false;

/* ---------- хранилище ---------- */
const openDB = () => new Promise((ok, no) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const tx = (mode, run) => new Promise((ok, no) => {
  const t = db.transaction(STORE, mode);
  const req = run(t.objectStore(STORE));
  t.oncomplete = () => ok(req && req.result);
  t.onerror = t.onabort = () => no(t.error);
});
const reload = async () => { wines = await tx('readonly', s => s.getAll()); freeURLs(); };

/* ---------- мелочи ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').toLowerCase().replace(/ё/g, 'е').normalize('NFD').replace(/([a-z])[\u0300-\u036f]+/g, '$1').normalize('NFC');
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const yearText = y => y === 'NV' ? 'без года' : y;
const stars = n => n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '';
const dot = type => `<i class="dot t${TYPES.indexOf(type)}"></i>`;
const splitList = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
const plural = n => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? 'вино' : a > 1 && a < 5 && (b < 12 || b > 14) ? 'вина' : 'вин'; };

const urls = new Map();
function photoURL(blob) {
  if (!urls.has(blob)) urls.set(blob, URL.createObjectURL(blob));
  return urls.get(blob);
}
function freeURLs() { urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); }

let toastTimer;
function toast(text, action, run) {
  const el = $('toast'), btn = el.querySelector('button');
  el.querySelector('span').textContent = text;
  btn.hidden = !action;
  btn.textContent = action || '';
  btn.onclick = () => { el.classList.remove('on'); run(); };
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), action ? 6000 : 2400);
}

/* ---------- маршруты: системная кнопка «Назад» работает ---------- */
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
const isDirty = () => draft && JSON.stringify(snapshot()) !== initial;
const snapshot = () => ({ ...draft, photo: draft.photo ? [draft.photo.size, draft.photo.type, draft.photoVersion || 0] : null });

function route() {
  const hash = location.hash || '#/';
  if (draft && hash !== currentHash) {
    if (!leaving && isDirty() && !confirm('Выйти без сохранения? Изменения пропадут.')) {
      history.pushState(null, '', currentHash);
      return;
    }
    draft = null;
  }
  leaving = false;
  currentHash = hash;
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  const [, page, id] = hash.split('/');
  const wine = wines.find(w => w.id === id);
  if (page === 'add') return openForm();
  if (page === 'edit' && wine) return openForm(wine);
  if (page === 'wine' && wine) return openDetail(wine);
  openCollection();
}

function show(id) { document.querySelectorAll('.screen').forEach(s => { s.hidden = s.id !== id; }); }
function back(fallback) { if (history.length > 1) history.back(); else go(fallback); }

/* ---------- коллекция ---------- */
function openCollection() {
  if (!wines.length) return show('welcome');
  show('collection');
  renderCollection();
}

function filtered() {
  const tokens = norm(view.q).split(/\s+/).filter(Boolean);
  const by = {
    added: (a, b) => b.created - a.created,
    tasted: (a, b) => String(b.tasted || '').localeCompare(String(a.tasted || '')) || b.created - a.created,
    rating: (a, b) => (b.rating || 0) - (a.rating || 0) || b.created - a.created,
    name: (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru'),
    year: (a, b) => (Number(b.year) || 0) - (Number(a.year) || 0),
  }[view.sort];
  return wines.filter(w => {
    if (view.type && w.type !== view.type) return false;
    if (view.country && norm(w.country).trim() !== view.country) return false;
    if (view.grape && !splitList(w.grape).some(g => norm(g) === view.grape)) return false;
    if ((w.rating || 0) < view.rating) return false;
    const hay = norm(TEXT_KEYS.map(k => w[k]).join(' '));
    return tokens.every(t => hay.includes(t));
  }).sort(by);
}

function renderCollection() {
  const found = filtered();
  const narrowed = view.q || view.type || view.country || view.grape || view.rating;
  $('countLabel').textContent = narrowed ? `Найдено: ${found.length} из ${wines.length}` : `${wines.length} ${plural(wines.length)} в дневнике`;
  const n = [view.country, view.grape, view.rating].filter(Boolean).length;
  $('filterCount').textContent = n;
  $('filterCount').hidden = !n;
  $('typeChips').innerHTML = ['', ...TYPES].map(t =>
    `<button class="chip" data-type="${t}" aria-pressed="${view.type === t}">${t ? dot(t) + t : 'Все'}</button>`).join('');
  $('list').innerHTML = found.length ? found.map(w => `
    <a class="card" href="#/wine/${encodeURIComponent(w.id)}">
      ${w.photo ? `<img class="thumb" src="${photoURL(w.photo)}" alt="" loading="lazy">` : '<div class="thumb"><svg viewBox="0 0 24 24"><path d="M7 4h10v5a5 5 0 01-10 0zM12 14v6M8 20h8"/></svg></div>'}
      <div class="info">
        <b>${esc(w.name || 'Без названия')}</b>
        <div class="meta">${esc([w.producer, yearText(w.year)].filter(Boolean).join(', '))}</div>
        <div class="meta">${esc([w.grape, w.region, w.country].filter(Boolean).join(', '))}</div>
        <div class="line">${dot(w.type)}${esc(w.type || 'Тип не указан')}<span class="stars-ro" aria-label="Оценка ${w.rating || 'не указана'}">${stars(w.rating)}</span></div>
      </div>
    </a>`).join('')
    : '<div class="empty"><strong>Ничего не найдено</strong>Измените запрос или уберите фильтры.<button class="link" id="clearAll">Сбросить всё</button></div>';
  const clear = $('clearAll');
  if (clear) clear.onclick = () => { resetFilters(); view.q = view.type = ''; $('search').value = ''; renderCollection(); };
}

function fillSelect(el, key, all) {
  const map = new Map();
  wines.forEach(w => (key === 'grape' ? splitList(w.grape) : [String(w[key] || '').trim()]).forEach(v => { if (v) map.set(norm(v), v); }));
  el.innerHTML = `<option value="">${all}</option>` + [...map].sort((a, b) => a[1].localeCompare(b[1], 'ru'))
    .map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('');
  el.value = map.has(view[key]) ? view[key] : '';
  view[key] = el.value;
}

function resetFilters() {
  Object.assign(view, { country: '', grape: '', rating: 0, sort: 'added' });
  $('sort').value = 'added'; $('fCountry').value = ''; $('fGrape').value = ''; $('fRating').value = '0';
}

/* ---------- карточка ---------- */
function openDetail(w) {
  show('detail');
  const date = w.tasted ? new Date(w.tasted + 'T12:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const rows = [['Оценка', stars(w.rating)], ['Пил', date], ['Тип', w.type], ['Производитель', w.producer], ['Год урожая', yearText(w.year)], ['Сорт', w.grape], ['Страна', w.country], ['Регион', w.region], ['Классификация', w.appellation], ['Ароматы', w.aromas], ['Заметки', w.notes]].filter(r => r[1]);
  $('detail').innerHTML = `
    <header class="top"><button class="icon" id="dBack" aria-label="Назад"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
      <a class="link" href="#/edit/${encodeURIComponent(w.id)}" style="display:flex;align-items:center">Изменить</a></header>
    <div class="scroll">
      ${w.photo ? `<img class="hero" src="${photoURL(w.photo)}" alt="Фото: ${esc(w.name)}">` : '<div class="art hero-art" aria-hidden="true"><div class="blob light"></div><div class="blob dark"></div><div class="grain"></div></div>'}
      <div class="body">
        <h1>${esc(w.name || 'Без названия')}</h1>
        <dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        <div class="actions"><button class="btn ghost" id="dDelete">Удалить вино</button></div>
      </div>
    </div>`;
  $('dBack').onclick = () => back('#/');
  $('dDelete').onclick = () => remove(w);
}

async function remove(w) {
  try {
    await tx('readwrite', s => s.delete(w.id));
    await reload();
    history.replaceState(null, '', '#/');
    route();
    toast('Вино удалено', 'Вернуть', async () => {
      await tx('readwrite', s => s.put(w));
      await reload();
      route();
    });
  } catch { toast('Не удалось удалить. Попробуйте ещё раз.'); }
}

/* ---------- форма ---------- */
function openForm(wine) {
  draft = wine ? { ...wine } : { type: '', name: '', rating: 0, tasted: today(), photo: null };
  initial = JSON.stringify(snapshot());
  step = 0;
  $('formTitle').textContent = wine ? 'Изменить вино' : 'Новое вино';
  show('form');
  renderStep();
}

const field = (key, label, attrs = '') => `<label class="field">${label}<input name="${key}" value="${esc(draft[key])}" autocomplete="off" ${attrs}></label>`;
const area = (key, label, hint) => `<label class="field">${label}<textarea name="${key}" placeholder="${hint}">${esc(draft[key])}</textarea></label>`;
const suggest = key => `<datalist id="dl-${key}">${[...new Set(wines.map(w => w[key]).filter(Boolean))].map(v => `<option value="${esc(v)}">`).join('')}</datalist>`;
const grapeLabel = () => draft.type === 'Сидр' ? 'Сорт яблок' : 'Сорт винограда';
const pickText = (key, hint) => draft[key] ? esc(key === 'year' ? yearText(draft[key]) : draft[key]) : `<em>${hint}</em>`;
const pick = (key, label, hint) => `<div class="field">${label}<button type="button" class="pick" data-pick="${key}" data-hint="${hint}" aria-haspopup="dialog" aria-label="${label}: ${esc(draft[key] || hint)}"><span>${pickText(key, hint)}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg></button></div>`;
const listed = (key, label, hint) => field(key, label, `list="dl-${key}" placeholder="${hint}"`) + suggest(key);

function renderStep() {
  $('tabs').innerHTML = STEPS.map((s, i) => `<button type="button" class="tab" data-step="${i}" ${i === step ? 'aria-current="step"' : ''}>${s}</button>`).join('');
  const body = [
    () => `<h2>Фото бутылки</h2>
      <div class="photo">${photoBusy ? 'Обрабатываю фото…' : draft.photo ? `<img src="${photoURL(draft.photo)}" alt="Выбранное фото">` : 'Снимите этикетку<br>или выберите готовый снимок'}</div>
      <div class="photo-actions">
        <label class="btn">Сфотографировать<input class="sr" type="file" accept="image/*" capture="environment" data-photo></label>
        <label class="btn ghost">Из галереи<input class="sr" type="file" accept="image/*" data-photo></label>
        ${draft.photo ? '<button type="button" class="btn ghost" data-rotate>Повернуть</button><button type="button" class="btn ghost" data-nophoto>Убрать фото</button>' : ''}
      </div>`,
    () => `<h2>Что за вино</h2>
      ${field('name', 'Название', 'placeholder="Например, Barolo" enterkeyhint="next"')}
      <div class="choices" role="group" aria-label="Тип вина">${TYPES.map(t => `<button type="button" class="choice" data-choice="${t}" aria-pressed="${draft.type === t}">${dot(t)}${t}</button>`).join('')}</div>
      ${listed('producer', 'Производитель', 'Винодельня')}
      <div class="row">${pick('year', 'Год урожая', 'Выбрать')}${field('tasted', 'Когда пил', 'type="date"')}</div>`,
    () => `<h2>Откуда и из чего</h2>
      ${pick('country', 'Страна', 'Выбрать или вписать')}
      ${pick('region', 'Регион', 'Выбрать или вписать')}
      ${pick('grape', grapeLabel(), 'Выбрать или вписать, можно несколько')}
      ${listed('appellation', 'Аппелласьон / классификация', 'DOCG, AOC, IGT')}`,
    () => `<h2>Впечатления</h2>
      <div class="stars" role="group" aria-label="Оценка">${[1, 2, 3, 4, 5].map(i => `<button type="button" class="star ${i <= (draft.rating || 0) ? 'on' : ''}" data-rate="${i}" aria-label="Оценка ${i}" aria-pressed="${draft.rating === i}">★</button>`).join('')}</div>
      ${area('aromas', 'Ароматы', 'Вишня, роза, специи')}
      ${area('notes', 'Заметки', 'Тело, кислотность, танины, с чем пил')}`,
  ][step]();
  $('wineForm').innerHTML = `<div class="step">${body}</div>`;
  $('wineForm').scrollTop = 0;
  $('nextBtn').textContent = step === STEPS.length - 1 ? 'Сохранить в коллекцию' : 'Дальше';
}

/* ---------- выбор из списка с поиском и своим значением ---------- */
let picking = null;
const unique = list => [...new Map(list.filter(Boolean).map(v => [norm(v), v])).values()];
const countryKey = () => Object.keys(PLACES).find(c => norm(c) === norm(draft.country).trim());

function choices(key) {
  if (key === 'year') {
    const now = new Date().getFullYear();
    return ['NV', ...Array.from({ length: now - 1899 }, (_, i) => String(now - i))];
  }
  if (key === 'grape') {
    const own = wines.filter(w => (w.type === 'Сидр') === (draft.type === 'Сидр')).flatMap(w => splitList(w.grape));
    return unique([...splitList(draft.grape), ...own, ...(draft.type === 'Сидр' ? APPLES : GRAPES)]);
  }
  if (key === 'country') return unique([...Object.keys(PLACES), ...wines.map(w => w.country)]).sort((a, b) => a.localeCompare(b, 'ru'));
  const c = countryKey();
  const own = wines.filter(w => !draft.country || norm(w.country) === norm(draft.country)).map(w => w.region);
  return unique([...own, ...(c ? PLACES[c] : draft.country ? [] : Object.values(PLACES).flat())]).sort((a, b) => a.localeCompare(b, 'ru'));
}

function openPicker(btn) {
  const key = btn.dataset.pick;
  picking = { key, btn, items: choices(key) };
  $('pickTitle').textContent = key === 'grape' ? grapeLabel() : { country: 'Страна', region: 'Регион', year: 'Год урожая' }[key];
  $('pickSearch').value = '';
  $('pickSearch').placeholder = key === 'year' ? 'Найти год' : 'Найти или вписать своё';
  $('pickSearch').inputMode = key === 'year' ? 'numeric' : 'text';
  $('pickList').className = key === 'year' ? 'options years' : 'options';
  renderPicker();
  $('picker').showModal();
  $('pickList').scrollTop = 0;
}

function renderPicker() {
  const { key, items } = picking;
  const typed = $('pickSearch').value.trim().replace(/,/g, ' ');
  const q = norm(typed);
  const selected = (key === 'grape' ? splitList(draft.grape) : [draft[key]]).map(norm);
  const found = items.filter(v => norm(key === 'year' ? yearText(v) : v).includes(q));
  const custom = typed && !items.some(v => norm(v) === q) && (key !== 'year' || /^(18|19|20)\d\d$/.test(typed));
  const option = (v, label) => `<button type="button" class="option" data-value="${esc(v)}" aria-pressed="${selected.includes(norm(v))}">${esc(label)}</button>`;
  $('pickList').innerHTML = (custom ? option(typed, `Добавить «${typed}»`) : '')
    + found.map(v => option(v, key === 'year' ? (v === 'NV' ? 'Без года (NV)' : v) : v)).join('')
    || '<p class="none">Ничего не найдено</p>';
  $('pickClear').hidden = !draft[key];
  $('pickDone').hidden = key !== 'grape';
}

function setPicked(key, value) {
  if (key === 'country' && draft.region) {
    const old = countryKey();
    if (old && PLACES[old].includes(draft.region) && norm(value) !== norm(old)) draft.region = '';
  }
  draft[key] = value;
  $('wineForm').querySelectorAll('[data-pick]').forEach(b => { b.firstElementChild.innerHTML = pickText(b.dataset.pick, b.dataset.hint); });
}

/* Уменьшает снимок: память телефона не забивается, список листается быстро. */
async function shrink(file, turn = 0) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
    const c = document.createElement('canvas');
    c.width = turn ? h : w;
    c.height = turn ? w : h;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    if (turn) { g.translate(h, 0); g.rotate(Math.PI / 2); }
    g.drawImage(img, 0, 0, w, h);
    return await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('encode')), 'image/jpeg', 0.85));
  } finally { URL.revokeObjectURL(url); }
}

async function setPhoto(source, turn) {
  const target = draft;
  photoBusy = true;
  renderStep();
  try {
    const blob = await shrink(source, turn);
    target.photo = blob;
    target.photoVersion = (target.photoVersion || 0) + 1;
  } catch { toast('Не удалось открыть это фото. Выберите JPEG или PNG.'); }
  photoBusy = false;
  if (draft === target && step === 0) renderStep();
}

async function save() {
  if (photoBusy) return toast('Подождите, фото ещё обрабатывается');
  const problem = !String(draft.name || '').trim() ? 'Введите название вина'
    : draft.year && !/^(NV|(18|19|20)\d\d)$/.test(draft.year) ? 'Год урожая: четыре цифры, например 2021' : '';
  if (problem) {
    step = 1;
    renderStep();
    return toast(problem);
  }
  const { photoVersion, ...data } = draft;
  const wine = { ...data, name: data.name.trim(), id: data.id || uid(), created: data.created || Date.now() };
  const isNew = !data.id;
  $('saveBtn').disabled = $('nextBtn').disabled = true;
  try {
    await tx('readwrite', s => s.put(wine));
    await reload();
    draft = null;
    navigator.storage?.persist?.();
    if (isNew) { history.replaceState(null, '', '#/wine/' + encodeURIComponent(wine.id)); route(); }
    else back('#/wine/' + encodeURIComponent(wine.id));
    toast('Вино сохранено');
  } catch {
    toast('Не удалось сохранить. Возможно, на устройстве нет места.');
  } finally { $('saveBtn').disabled = $('nextBtn').disabled = false; }
}

/* ---------- резервная копия ---------- */
const toDataURL = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});

async function exportData() {
  if (!wines.length) return toast('Пока нечего сохранять');
  const items = await Promise.all(wines.map(async w => ({ ...w, photo: w.photo ? await toDataURL(w.photo) : null })));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'wine-journal', wines: items })], { type: 'application/json' }));
  a.download = `wine-robbery-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function importData(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'wine-journal' || !Array.isArray(data.wines)) throw new Error('format');
    const items = await Promise.all(data.wines.map(async raw => {
      const w = { id: String(raw.id || uid()), created: Number(raw.created) || Date.now(), rating: Math.min(5, Math.max(0, Math.round(raw.rating) || 0)), photo: null };
      TEXT_KEYS.forEach(k => { w[k] = String(raw[k] ?? ''); });
      if (/^data:image\//.test(raw.photo || '')) w.photo = await (await fetch(raw.photo)).blob();
      return w;
    }));
    await tx('readwrite', s => { items.forEach(w => s.put(w)); });
    await reload();
    $('menu').close();
    go('#/');
    toast(`Восстановлено: ${items.length} ${plural(items.length)}`);
  } catch { toast('Это не файл резервной копии Wine Robbery или он повреждён'); }
}

/* ---------- события ---------- */
$('search').addEventListener('input', e => { view.q = e.target.value; renderCollection(); $('list').scrollTop = 0; });
$('typeChips').addEventListener('click', e => {
  const b = e.target.closest('[data-type]');
  if (!b) return;
  const x = $('typeChips').scrollLeft;
  view.type = b.dataset.type;
  renderCollection();
  $('typeChips').scrollLeft = x;
  $('list').scrollTop = 0;
});
$('filterBtn').onclick = () => {
  fillSelect($('fCountry'), 'country', 'Все страны');
  fillSelect($('fGrape'), 'grape', 'Все сорта');
  $('filters').showModal();
};
$('filters').addEventListener('change', () => {
  Object.assign(view, { sort: $('sort').value, country: $('fCountry').value, grape: $('fGrape').value, rating: Number($('fRating').value) });
  renderCollection();
});
$('resetBtn').onclick = () => { resetFilters(); renderCollection(); };
$('menuBtn').onclick = () => $('menu').showModal();
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));

$('exportBtn').onclick = () => exportData().catch(() => toast('Не удалось создать копию'));
document.querySelectorAll('[data-import]').forEach(b => { b.onclick = () => $('importInput').click(); });
$('importInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importData(f); };

$('tabs').addEventListener('click', e => { const b = e.target.closest('[data-step]'); if (b) { step = Number(b.dataset.step); renderStep(); } });
$('backBtn').onclick = () => { if (step) { step--; renderStep(); } else back('#/'); };
$('nextBtn').onclick = () => { if (step === STEPS.length - 1) save(); else { step++; renderStep(); } };
$('saveBtn').onclick = save;
$('wineForm').addEventListener('submit', e => e.preventDefault());
$('wineForm').addEventListener('input', e => { if (e.target.name && draft) draft[e.target.name] = e.target.value; });
$('wineForm').addEventListener('change', e => {
  if (e.target.matches('[data-photo]') && e.target.files[0]) setPhoto(e.target.files[0]);
});
$('wineForm').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.pick) openPicker(b);
  else if (b.dataset.choice) {
    draft.type = draft.type === b.dataset.choice ? '' : b.dataset.choice;
    $('wineForm').querySelectorAll('[data-choice]').forEach(x => x.setAttribute('aria-pressed', x.dataset.choice === draft.type));
  } else if (b.dataset.rate) {
    const n = Number(b.dataset.rate);
    draft.rating = draft.rating === n ? 0 : n;
    $('wineForm').querySelectorAll('[data-rate]').forEach(x => {
      x.classList.toggle('on', Number(x.dataset.rate) <= draft.rating);
      x.setAttribute('aria-pressed', Number(x.dataset.rate) === draft.rating);
    });
  } else if ('rotate' in b.dataset && !photoBusy) setPhoto(draft.photo, 1);
  else if ('nophoto' in b.dataset) { draft.photo = null; renderStep(); }
});

$('pickSearch').addEventListener('input', () => { renderPicker(); $('pickList').scrollTop = 0; });
$('pickSearch').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('pickList').querySelector('.option')?.click(); } });
$('pickList').addEventListener('click', e => {
  const b = e.target.closest('[data-value]');
  if (!b || !draft) return;
  const { key } = picking, v = b.dataset.value;
  if (key !== 'grape') { setPicked(key, v); $('picker').close(); return; }
  const list = splitList(draft.grape);
  const i = list.findIndex(x => norm(x) === norm(v));
  if (i < 0) list.push(v); else list.splice(i, 1);
  setPicked(key, list.join(', '));
  if (!picking.items.some(x => norm(x) === norm(v))) picking.items.unshift(v);
  const top = $('pickList').scrollTop;
  $('pickSearch').value = '';
  renderPicker();
  $('pickList').scrollTop = top;
});
$('pickClear').onclick = () => { setPicked(picking.key, ''); $('picker').close(); };
$('pickDone').onclick = () => $('picker').close();
$('pickClose').onclick = () => $('picker').close();

/* Клавиатура не должна закрывать поля и кнопки: подстраиваем высоту под видимую часть экрана. */
const vv = window.visualViewport;
if (vv) {
  const fit = () => {
    const kb = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
    const open = kb > 80;
    const root = document.documentElement;
    root.classList.toggle('kb', open);
    root.style.setProperty('--kb', (open ? kb : 0) + 'px');
    root.style.setProperty('--vh', Math.round(vv.height) + 'px');
    if (open) { scrollTo(0, 0); document.activeElement?.closest('#wineForm')?.querySelector(':focus')?.scrollIntoView({ block: 'nearest' }); }
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
}

addEventListener('popstate', route);
addEventListener('hashchange', () => { if (location.hash !== currentHash) route(); });
addEventListener('beforeunload', e => { if (isDirty()) e.preventDefault(); });
addEventListener('pagehide', e => { if (!e.persisted) freeURLs(); });

openDB().then(async d => { db = d; await reload(); route(); })
  .catch(() => { show('welcome'); toast('Браузер не даёт доступ к хранилищу. Отключите приватный режим.'); });

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js');
