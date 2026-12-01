// One month control for every workspace. The original input and its change
// handler remain the source of truth for the page's existing loading logic.
const controls = new WeakMap();
let opened = null;
let pickerNumber = 0;
const validMonth = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value || '') && Number(value.slice(0, 4)) > 0;
const monthLabel = value => `${Number(value.slice(0, 4))}年${Number(value.slice(5))}月`;
export function currentJapanMonth(date = new Date()) {
  const parts = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' }).formatToParts(date);
  return parts.find(p => p.type === 'year').value.padStart(4, '0') + '-' + parts.find(p => p.type === 'month').value;
}
export function offsetMonth(value, offset) {
  if (!validMonth(value)) return null;
  const index = (Number(value.slice(0, 4)) - 1) * 12 + Number(value.slice(5)) - 1 + offset;
  if (index < 0 || index >= 9999 * 12) return null;
  return String(Math.floor(index / 12) + 1).padStart(4, '0') + '-' + String(index % 12 + 1).padStart(2, '0');
}
export function syncMonthNavigation(input) { controls.get(input)?.sync(); }

function enhance(input) {
  if (controls.has(input)) return;
  const label = input.closest('label');
  const caption = label?.textContent.trim() || input.getAttribute('aria-label') || '表示月';
  const field = document.createElement('div');
  field.className = 'month-nav-field';
  const title = document.createElement('span');
  title.className = 'month-nav-caption';
  title.textContent = caption;
  if (label && label.querySelectorAll('input,select,textarea').length === 1) label.replaceWith(field);
  else input.before(field);
  field.append(title, input);
  input.hidden = true;
  const group = document.createElement('div');
  group.className = 'month-nav';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', caption + 'の移動');
  field.append(group);
  const button = (text, name, parent, cls = '') => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = text;
    element.setAttribute('aria-label', name);
    element.className = 'secondary ' + cls;
    parent.append(element);
    return element;
  };
  const prev = button('‹', '前月を表示', group, 'month-nav-step');
  const trigger = button('', caption + 'をカレンダーで選ぶ', group, 'month-nav-trigger');
  const next = button('›', '翌月を表示', group, 'month-nav-step');
  const today = button('今月', '今月を表示', group, 'month-nav-today');
  const switches = document.createElement('span');
  switches.className = 'month-nav-switch';
  group.prepend(switches);
  switches.append(prev, trigger, next);
  trigger.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v16H4z M8 2v6 M16 2v6 M4 10h16"/></svg><span></span><span class="month-nav-caret" aria-hidden="true">▾</span>';
  const valueText = trigger.querySelector('span');
  const panel = document.createElement('div');
  panel.className = 'month-picker';
  panel.id = 'month-picker-' + ++pickerNumber;
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', caption + 'を選択');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', panel.id);
  trigger.setAttribute('aria-expanded', 'false');
  const heading = document.createElement('div');
  heading.className = 'month-picker-heading';
  const headingText = document.createElement('strong');
  headingText.textContent = '月を選択';
  heading.append(headingText);
  const closeButton = button('×', '月のカレンダーを閉じる', heading, 'month-picker-close');
  const yearBar = document.createElement('div');
  yearBar.className = 'month-picker-year';
  const prevYear = button('‹', '前の年', yearBar);
  const year = document.createElement('select');
  year.setAttribute('aria-label', '年を選択');
  yearBar.append(year);
  const nextYear = button('›', '次の年', yearBar);
  const grid = document.createElement('div');
  grid.className = 'month-picker-grid';
  grid.setAttribute('role', 'group');
  const months = Array.from({ length: 12 }, (_, i) => {
    const month = button(`${i + 1}月`, '', grid);
    month.dataset.month = String(i + 1).padStart(2, '0');
    return month;
  });
  const footer = document.createElement('div');
  footer.className = 'month-picker-footer';
  const jumpToday = button('', '今月を表示', footer);
  panel.append(heading, yearBar, grid, footer);
  (input.closest('dialog') || document.body).append(panel);
  let visibleYear;
  const allowed = value => validMonth(value) && (!input.min || value >= input.min) && (!input.max || value <= input.max);
  const selected = () => validMonth(input.value) ? input.value : currentJapanMonth();
  const yearAllowed = y => y >= 1 && y <= 9999 && (!input.min || y >= Number(input.min.slice(0, 4))) && (!input.max || y <= Number(input.max.slice(0, 4)));
  function close(restoreFocus = false) {
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (opened?.panel === panel) opened = null;
    if (restoreFocus) trigger.focus();
  }
  function sync() {
    const value = selected(), now = currentJapanMonth();
    valueText.textContent = monthLabel(value);
    trigger.setAttribute('aria-label', monthLabel(value) + '、' + caption + 'をカレンダーで選ぶ');
    prev.disabled = input.disabled || !allowed(offsetMonth(value, -1));
    next.disabled = input.disabled || !allowed(offsetMonth(value, 1));
    prev.title = prev.disabled ? '前月へ移動できません' : monthLabel(offsetMonth(value, -1)) + 'を表示';
    next.title = next.disabled ? '翌月へ移動できません' : monthLabel(offsetMonth(value, 1)) + 'を表示';
    trigger.disabled = input.disabled;
    today.disabled = input.disabled || !allowed(now) || value === now;
    today.title = monthLabel(now) + 'へ戻る';
    if (!panel.hidden) renderYear();
  }
  function choose(value) {
    if (input.disabled || !allowed(value)) return;
    const changed = input.value !== value;
    input.value = value;
    close();
    sync();
    if (changed) {
      // Keep the selected month on reload without filling browser history with
      // every step. Evidence/source URLs belong to the old month.
      const url = new URL(location.href);
      url.searchParams.set('month', value);
      if (input.id === 'dashMonth') for (const key of ['basis', 'source_id', 'scenario_id']) url.searchParams.delete(key);
      if (input.id === 'workMonth') for (const key of ['source_id', 'journal_id']) url.searchParams.delete(key);
      history.replaceState(history.state, '', url);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  function position() {
    const rect = trigger.getBoundingClientRect(), width = Math.min(312, window.innerWidth - 24);
    panel.style.width = width + 'px';
    panel.style.left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)) + 'px';
    const height = panel.getBoundingClientRect().height;
    panel.style.top = Math.max(12, rect.bottom + 8 + height <= window.innerHeight - 12 ? rect.bottom + 8 : rect.top - height - 8) + 'px';
  }
  function renderYear() {
    const now = currentJapanMonth(), value = selected(), thisYear = Number(now.slice(0, 4));
    const low = Math.max(1, input.min ? Number(input.min.slice(0, 4)) : Math.min(thisYear - 25, visibleYear - 15));
    const high = Math.min(9999, input.max ? Number(input.max.slice(0, 4)) : Math.max(thisYear + 10, visibleYear + 15));
    year.replaceChildren();
    for (let y = Math.min(low, visibleYear); y <= Math.max(high, visibleYear); y++) {
      const option = document.createElement('option');
      option.value = String(y);
      option.textContent = y + '年';
      year.append(option);
    }
    year.value = String(visibleYear);
    prevYear.disabled = !yearAllowed(visibleYear - 1);
    nextYear.disabled = !yearAllowed(visibleYear + 1);
    grid.setAttribute('aria-label', visibleYear + '年の月');
    for (const month of months) {
      const date = String(visibleYear).padStart(4, '0') + '-' + month.dataset.month;
      month.disabled = !allowed(date);
      month.setAttribute('aria-label', monthLabel(date) + 'を表示');
      month.setAttribute('aria-pressed', String(date === value));
      if (date === now) month.setAttribute('aria-current', 'date');
      else month.removeAttribute('aria-current');
      month.tabIndex = -1;
    }
    const active = months.find(b => !b.disabled && b.getAttribute('aria-pressed') === 'true') || months.find(b => !b.disabled);
    if (active) active.tabIndex = 0;
    jumpToday.textContent = '今月に戻る · ' + monthLabel(now);
    jumpToday.disabled = !allowed(now);
    position();
  }
  function open() {
    if (!panel.hidden) return close();
    opened?.close();
    visibleYear = Number(selected().slice(0, 4));
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    opened = { panel, close };
    renderYear();
    (months.find(b => b.tabIndex === 0) || year).focus();
  }
  prev.onclick = () => choose(offsetMonth(selected(), -1));
  next.onclick = () => choose(offsetMonth(selected(), 1));
  today.onclick = jumpToday.onclick = () => { choose(currentJapanMonth()); trigger.focus(); };
  trigger.onclick = open;
  closeButton.onclick = () => close(true);
  prevYear.onclick = () => { visibleYear--; renderYear(); };
  nextYear.onclick = () => { visibleYear++; renderYear(); };
  year.onchange = () => { visibleYear = Number(year.value); renderYear(); };
  for (const month of months) month.onclick = () => { choose(String(visibleYear).padStart(4, '0') + '-' + month.dataset.month); trigger.focus(); };
  grid.addEventListener('keydown', event => {
    if (!months.includes(event.target)) return;
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 };
    const index = months.indexOf(event.target);
    let target = event.key === 'Home' ? 0 : event.key === 'End' ? 11 : index + (moves[event.key] || 0);
    if (!(event.key in moves) && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const step = target >= index ? 1 : -1;
    while (target >= 0 && target < 12 && months[target].disabled) target += step;
    if (target < 0 || target > 11) return;
    months.forEach(b => b.tabIndex = -1);
    months[target].tabIndex = 0;
    months[target].focus();
  });
  document.addEventListener('keydown', event => {
    if (panel.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); close(true); }
  });
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !panel.contains(event.target) && !trigger.contains(event.target)) close();
  }, true);
  document.addEventListener('focusin', event => {
    if (!panel.hidden && !panel.contains(event.target) && !group.contains(event.target)) close();
  });
  window.addEventListener('resize', () => { if (!panel.hidden) position(); });
  window.addEventListener('scroll', () => { if (!panel.hidden) position(); }, true);
  input.addEventListener('change', sync);
  input.addEventListener('input', sync);
  controls.set(input, { sync });
  sync();
  // The calendar keeps these IDs for its existing handlers. Its duplicate
  // arrows are hidden while the common control drives the same month input.
  if (input.id === 'ledgerMonth') for (const id of ['prev', 'next', 'today']) {
    const legacy = document.getElementById(id);
    if (legacy) legacy.hidden = true;
  }
}
export function installMonthNavigation(root = document) {
  for (const input of root.querySelectorAll('input[type="month"]')) enhance(input);
}
