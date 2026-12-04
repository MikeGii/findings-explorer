// Plain ES-module UI, no framework, no build step.
// Everything that comes from the data is inserted with textContent / text nodes
// (never innerHTML), so hostile notes cannot inject markup.

const TYPE_LABELS = { ip: 'IP', domain: 'Domeen', email: 'E-post', wallet: 'Rahakott', handle: 'Kasutajanimi', alias: 'Pseudonüüm' };
const TYPE_ORDER = ['ip', 'domain', 'email', 'wallet', 'handle', 'alias'];
const PAGE_SIZE = 20;

const FLAG_TEXT = {
  'id-collision': 'Sama id esines algandmetes kahel erineval leiul; see leid sai id "{id}".',
  'id-missing': 'Algandmetes puudus id.',
  'type-corrected': 'Tüüp parandati olemi kuju järgi (algne silt: "{typeRaw}").',
  'type-label-cleaned': 'Tüübi silt oli ebaühtlane (algne: "{typeRaw}").',
  'type-guessed': 'Tüüp (kasutajanimi vs pseudonüüm) on oletus: olemi kuju ei otsusta.',
  'entity-trimmed': 'Olemi ümbert eemaldati tühikud.',
  'case-cleaned': 'Juhtumi id normaliseeriti.',
  'case-missing': 'Juhtum puudub algandmetes.',
  'case-multiple': 'Leid kuulub mitmele juhtumile.',
  'case-unrecognised': 'Juhtumi id ei vasta kujule C-123.',
  'timestamp-epoch': 'Ajatempel oli epoch-kujul ({observedAtRaw}).',
  'timestamp-offset': 'Ajatempel oli ajavööndi nihkega ({observedAtRaw}); teisendatud UTC-ks.',
  'timestamp-assumed-utc': 'Ajatempelil puudus ajavöönd; eeldati UTC-d.',
  'timestamp-missing': 'Ajatempel puudub.',
  'timestamp-invalid': 'Ajatempel ei olnud loetav.',
  'source-cleaned': 'Allika lingilt eemaldati jälgimisparameetrid.',
  'source-missing': 'Allika link puudub.',
  'source-missing-scheme': 'Allika lingil puudub http(s):// ; ei tehta lingiks, et mitte oletada.',
  'source-unsafe-scheme': 'Allika "link" ei ole http(s) (nt javascript: või data:); ei tehta lingiks.',
  'source-invalid': 'Allika link ei ole loetav.',
  'notes-missing': 'Märkmed puuduvad.',
  'notes-contains-markup': 'Märkmed sisaldavad HTML-i; kuvatakse tekstina.',
  'notes-html-entities': 'Märkmed sisaldavad HTML-olemeid (nt &lt;); kuvatakse sellisena nagu need on.',
};

const app = document.getElementById('app');
let view = null; // 'search' | 'detail'
let seq = 0; // drops out-of-order responses
let caseOptionsPromise = null;
let lastRouted = null;

// ---- tiny helpers -------------------------------------------------------

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return n;
}

function highlighted(text, ranges = []) {
  const frag = document.createDocumentFragment();
  let pos = 0;
  for (const [s, e] of ranges) {
    if (s < pos || e > text.length || s >= e) continue;
    if (s > pos) frag.append(text.slice(pos, s));
    frag.append(el('mark', {}, text.slice(s, e)));
    pos = e;
  }
  if (pos < text.length) frag.append(text.slice(pos));
  return frag;
}

function fmtTime(iso) {
  if (!iso) return '–';
  return iso.replace('T', ' ').replace(/:\d\dZ$/, '') + ' UTC';
}

async function api(path, signal) {
  const r = await fetch(path, { signal });
  let body = null;
  try {
    body = await r.json();
  } catch {
    /* non-JSON error page */
  }
  if (!r.ok) throw new Error(body?.error?.message ?? `Päring ebaõnnestus (HTTP ${r.status})`);
  return body;
}

function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = h.split('?');
  const m = /^\/f\/(.+)$/.exec(path);
  if (m) return { name: 'detail', id: decodeURIComponent(m[1]) };
  const p = new URLSearchParams(qs);
  return {
    name: 'search',
    q: p.get('q') ?? '',
    type: p.get('type') ?? '',
    case: p.get('case') ?? '',
    from: p.get('from') ?? '',
    to: p.get('to') ?? '',
    sort: p.get('sort') ?? '',
    offset: Math.max(0, parseInt(p.get('offset') ?? '0', 10) || 0),
  };
}

function searchHash(s) {
  const p = new URLSearchParams();
  for (const k of ['q', 'type', 'case', 'from', 'to', 'sort']) if (s[k]) p.set(k, s[k]);
  if (s.offset) p.set('offset', String(s.offset));
  const qs = p.toString();
  return qs ? `#/?${qs}` : '#/';
}

function go(hash, push = false) {
  history[push ? 'pushState' : 'replaceState'](null, '', hash);
  route();
}

// ---- search view --------------------------------------------------------

let ui = null; // references to the live search form / result containers

function buildSearchShell(state) {
  const q = el('input', { type: 'search', id: 'q', name: 'q', value: state.q, autocomplete: 'off', placeholder: 'nt õngitsus, Öökull, 198.51.100, harbor@…', 'aria-describedby': 'q-help' });
  const caseSel = el('select', { id: 'case', name: 'case' }, el('option', { value: '' }, 'Kõik juhtumid'));
  const from = el('input', { type: 'date', id: 'from', value: state.from });
  const to = el('input', { type: 'date', id: 'to', value: state.to });
  const sortSel = el('select', { id: 'sort', name: 'sort' },
    el('option', { value: '' }, 'Asjakohasus'),
    el('option', { value: 'newest' }, 'Uuemad enne'),
    el('option', { value: 'oldest' }, 'Vanemad enne'));
  sortSel.value = state.sort;
  const clear = el('button', { type: 'button', class: 'clear', hidden: true }, 'Tühjenda filtrid');
  clear.addEventListener('click', () => {
    lastRouted = null;
    go('#/', true);
    q.focus();
  });
  const caseBox = el('section', { class: 'case-summary', hidden: true, 'aria-label': 'Juhtumi kokkuvõte' });
  const empty = el('div', { class: 'empty-state', hidden: true });
  const types = el('fieldset', { class: 'types' }, el('legend', {}, 'Tüüp'));
  const count = el('p', { class: 'count', 'aria-live': 'polite' }, 'Laen…');
  const list = el('ol', { class: 'results' });
  const pager = el('nav', { class: 'pager', 'aria-label': 'Lehekülgede vahel liikumine' });
  const error = el('p', { class: 'error', role: 'alert', hidden: true });

  let timer;
  const current = () => ({ ...parseHash(), q: q.value.trim(), case: caseSel.value, from: from.value, to: to.value, sort: sortSel.value });
  const changed = (resetOffset = true) => {
    const s = current();
    if (resetOffset) s.offset = 0;
    go(searchHash(s));
  };
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => changed(), 250);
  });
  for (const n of [caseSel, from, to, sortSel]) n.addEventListener('change', () => changed());
  types.addEventListener('change', (e) => {
    const s = current();
    s.type = e.target.value;
    s.offset = 0;
    go(searchHash(s));
  });

  const form = el('form', { class: 'search', role: 'search', onsubmit: (e) => e.preventDefault() },
    el('label', { class: 'grow', for: 'q' }, 'Otsing', q),
    el('label', { for: 'case' }, 'Juhtum', caseSel),
    el('label', { for: 'from' }, 'Alates', from),
    el('label', { for: 'to' }, 'Kuni', to),
    el('label', { for: 'sort' }, 'Järjesta', sortSel),
    clear,
  );
  const help = el('p', { id: 'q-help', class: 'count' }, 'Otsib olemi väärtust ja märkmeid eesti ja inglise keeles; täpitähed on valikulised ("ookull" leiab "Öökull"). Kõik sõnad peavad leiduma. Klahv "/" viib otsingukasti.');

  app.replaceChildren(form, help, types, error, caseBox, count, empty, list, pager);
  ui = { q, caseSel, from, to, sortSel, clear, caseBox, empty, types, count, list, pager, error };

  caseOptionsPromise ??= api('/api/cases').catch(() => null);
  caseOptionsPromise.then((res) => {
    if (!res || ui?.caseSel !== caseSel) return;
    for (const c of res.cases) caseSel.append(el('option', { value: c.caseId }, `${c.caseId} (${c.count})`));
    caseSel.value = parseHash().case;
  });
}

function renderTypes(facets, selected, total) {
  const { types } = ui;
  const all = Object.values(facets.types).reduce((a, b) => a + b, 0);
  const rows = [['', 'Kõik', all], ...TYPE_ORDER.map((t) => [t, TYPE_LABELS[t], facets.types[t] ?? 0])];
  // The radios are created once and then only updated: replacing them on every
  // search would drop keyboard focus in the middle of arrow-key navigation.
  if (!types.querySelector('input')) {
    for (const [value] of rows) types.append(el('label', {}, el('input', { type: 'radio', name: 'type', value }), el('span', {})));
  }
  const labels = types.querySelectorAll('label');
  rows.forEach(([value, label, n], i) => {
    labels[i].querySelector('input').checked = selected === value;
    labels[i].querySelector('span').textContent = `${label} (${n})`;
  });
}

const fmtDay = (iso) => (iso ? iso.slice(0, 10) : '–');

/** Summary of the selected case (counts cover the whole case, not just the current search). */
function renderCase(caseId) {
  const box = ui.caseBox;
  if (!caseId) {
    box.hidden = true;
    return;
  }
  caseOptionsPromise.then((res) => {
    if (ui?.caseBox !== box || parseHash().case !== caseId) return;
    const c = res?.cases.find((x) => x.caseId === caseId);
    if (!c) {
      box.hidden = true;
      return;
    }
    box.replaceChildren(
      el('h2', {}, `Juhtum ${c.caseId}`),
      el('p', {}, `Juhtumis kokku ${c.count} leidu, vaadeldud ${fmtDay(c.firstObservedAt)} kuni ${fmtDay(c.lastObservedAt)}.`),
      el('ul', {}, ...TYPE_ORDER.filter((t) => c.types[t]).map((t) => el('li', {}, `${TYPE_LABELS[t]}: ${c.types[t]}`))),
    );
    box.hidden = false;
  });
}

/** An empty result says what to change, based on which filters are active. */
function renderEmpty(s, res) {
  const box = ui.empty;
  if (res.total > 0) {
    box.hidden = true;
    return;
  }
  const others = Object.values(res.facets.types).reduce((a, b) => a + b, 0);
  const hints = [];
  if (s.type && others > 0) hints.push(`Teiste tüüpide hulgas on ${others} vastet: vali tüübiks "Kõik".`);
  if (s.case || s.from || s.to) hints.push('Eemalda juhtumi või kuupäeva filter.');
  if (s.q.trim().split(/\s+/).length > 1) hints.push('Kõik sõnad peavad leiduma: proovi vähem sõnu.');
  if (s.q) hints.push('Proovi sama sõna teises keeles või ainult sõna algust (nt "domeen", "phish").');
  if (hints.length === 0) hints.push('Andmestikus ei ole ühtegi leidu.');
  box.replaceChildren(el('p', {}, 'Mida proovida:'), el('ul', {}, ...hints.map((h) => el('li', {}, h))));
  box.hidden = false;
}

function resultItem(f) {
  const notes = f.notes
    ? el('p', { class: 'notes' }, highlighted(f.notes, f.highlights.notes))
    : el('p', { class: 'notes empty' }, 'Märkmed puuduvad');
  return el('li', {},
    el('a', { class: 'entity', href: `#/f/${encodeURIComponent(f.id)}` }, highlighted(f.entity, f.highlights.entity)),
    el('div', { class: 'meta' },
      el('span', { class: 'badge' }, TYPE_LABELS[f.type] ?? f.type),
      el('span', {}, f.caseIds.length ? f.caseIds.join(', ') : 'juhtum puudub'),
      el('time', { datetime: f.observedAt ?? undefined }, fmtTime(f.observedAt)),
      el('span', {}, f.id),
      f.flags.length ? el('span', { class: 'warn', title: 'Andmekvaliteedi märkused on detailvaates' }, '⚠ andmeid parandatud') : null,
    ),
    notes,
  );
}

let controller = null;
async function loadResults(s) {
  const mine = ++seq;
  controller?.abort();
  controller = new AbortController();
  const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(s.offset) });
  for (const [k, v] of [['q', s.q], ['type', s.type], ['case', s.case], ['from', s.from], ['to', s.to], ['sort', s.sort]]) if (v) p.set(k, v);
  ui.count.textContent = 'Laen…';
  try {
    const res = await api(`/api/findings?${p}`, controller.signal);
    if (mine !== seq) return;
    ui.error.hidden = true;
    renderTypes(res.facets, s.type, res.total);
    renderCase(s.case);
    renderEmpty(s, res);
    ui.clear.hidden = !(s.q || s.type || s.case || s.from || s.to || s.sort);
    ui.list.replaceChildren(...res.items.map(resultItem));
    const from = res.total === 0 ? 0 : res.offset + 1;
    const to = res.offset + res.items.length;
    ui.count.textContent = res.total === 0 ? 'Midagi ei leitud.' : `${res.total} leidu, näitan ${from}–${to}`;
    const prev = el('button', { type: 'button', disabled: res.offset === 0, onclick: () => go(searchHash({ ...s, offset: Math.max(0, s.offset - PAGE_SIZE) }), true) }, '← Eelmine');
    const next = el('button', { type: 'button', disabled: to >= res.total, onclick: () => go(searchHash({ ...s, offset: s.offset + PAGE_SIZE }), true) }, 'Järgmine →');
    ui.pager.replaceChildren(prev, next);
  } catch (e) {
    if (e.name === 'AbortError' || mine !== seq) return;
    ui.count.textContent = '';
    ui.error.textContent = e.message;
    ui.error.hidden = false;
  }
}

function showSearch(state) {
  if (view !== 'search' || !ui || !app.contains(ui.q)) buildSearchShell(state);
  else {
    // Only touch the box when it disagrees with the URL (back/forward, a shared link),
    // so typing is never interrupted but a focused box cannot go stale either.
    if (ui.q.value.trim() !== state.q) ui.q.value = state.q;
    ui.from.value = state.from;
    ui.to.value = state.to;
    ui.caseSel.value = state.case;
    ui.sortSel.value = state.sort;
  }
  view = 'search';
  document.title = state.q ? `${state.q} – Leidude otsing` : 'Leidude otsing';
  loadResults(state);
}

// ---- detail view --------------------------------------------------------

function flagText(f, code) {
  const tpl = FLAG_TEXT[code] ?? code;
  return tpl.replace(/\{(\w+)\}/g, (_, k) => String(k === 'id' ? f.id : f[k] ?? ''));
}

function row(label, ...value) {
  return [el('dt', {}, label), el('dd', {}, ...value)];
}

function sourceCell(f) {
  if (f.sourceUrl && /^https?:\/\//i.test(f.sourceUrl)) {
    return [el('a', { href: f.sourceUrl, target: '_blank', rel: 'noopener noreferrer nofollow' }, f.sourceUrl)];
  }
  const raw = f.sourceUrlRaw;
  return [raw ? el('code', {}, String(raw)) : '–', ' ', el('span', { class: 'warn' }, '(ei ole kasutatav link)')];
}

/** Analysts paste entities into other tools all day; the Clipboard API needs a secure context (localhost counts). */
function copyButton(text) {
  if (!navigator.clipboard) return null;
  const b = el('button', { type: 'button', class: 'copy', 'aria-live': 'polite' }, 'Kopeeri');
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = 'Kopeeritud';
    } catch {
      b.textContent = 'Kopeerimine ebaõnnestus';
    }
    setTimeout(() => (b.textContent = 'Kopeeri'), 2000);
  });
  return b;
}

async function showDetail(id) {
  view = 'detail';
  ui = null;
  const mine = ++seq;
  document.title = `${id} – Leidude otsing`;
  app.replaceChildren(el('p', {}, 'Laen…'));
  try {
    const { finding: f, related } = await api(`/api/findings/${encodeURIComponent(id)}`);
    if (mine !== seq) return;
    const flags = f.flags.filter((c) => c !== 'case-multiple' || f.caseIds.length > 1);
    // Optional sections are null when empty; replaceChildren() would print them as "null".
    const parts = [
      el('p', {}, el('a', { href: lastSearchHash }, '← Tagasi otsingusse')),
      el('h2', { class: 'detail-title' }, el('span', { class: 'entity' }, f.entity), copyButton(f.entity)),
      el('dl', { class: 'detail' },
        ...row('Id', f.id),
        ...row('Tüüp', TYPE_LABELS[f.type] ?? f.type),
        ...row('Olem', el('span', { class: 'entity' }, f.entity)),
        ...row('Juhtum', ...(f.caseIds.length
          ? f.caseIds.flatMap((c, i) => [i ? ', ' : '', el('a', { href: searchHash({ case: c }) }, c)])
          : ['puudub'])),
        ...row('Vaadeldud', el('time', { datetime: f.observedAt ?? undefined }, fmtTime(f.observedAt))),
        ...row('Allikas', ...sourceCell(f)),
        ...row('Märkmed', f.notes ? el('span', { class: 'pre' }, f.notes) : el('em', {}, 'puuduvad')),
      ),
      flags.length
        ? el('section', { class: 'quality' }, el('strong', {}, 'Andmekvaliteedi märkused'), el('ul', {}, ...flags.map((c) => el('li', {}, flagText(f, c)))))
        : null,
      related.length
        ? el('section', {}, el('h3', {}, `Sama olem teistes leidudes (${related.length})`),
            el('ul', {}, ...related.map((r) => el('li', {}, el('a', { href: `#/f/${encodeURIComponent(r.id)}` }, r.id), ` – ${r.caseIds.join(', ') || 'juhtum puudub'}, ${fmtTime(r.observedAt)}`))))
        : null,
    ];
    app.replaceChildren(...parts.filter(Boolean));
  } catch (e) {
    if (mine !== seq) return;
    app.replaceChildren(
      el('p', {}, el('a', { href: '#/' }, '← Tagasi otsingusse')),
      el('p', { class: 'error', role: 'alert' }, e.message),
    );
  }
}

// ---- routing ------------------------------------------------------------

let lastSearchHash = '#/';
function route() {
  if (lastRouted !== null && location.hash === lastRouted) return; // popstate + hashchange both fire
  lastRouted = location.hash;
  const r = parseHash();
  if (r.name === 'detail') return showDetail(r.id);
  lastSearchHash = location.hash || '#/';
  return showSearch(r);
}

// "/" jumps to the search box from anywhere except a field you are typing in.
window.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t instanceof Element && (t.isContentEditable || t.matches('input:not([type=radio]), textarea, select'))) return;
  e.preventDefault();
  if (view !== 'search') {
    lastRouted = null;
    go(lastSearchHash, true);
  }
  ui?.q.focus();
  ui?.q.select();
});

window.addEventListener('hashchange', route);
window.addEventListener('popstate', route);
document.getElementById('home').addEventListener('click', (e) => {
  e.preventDefault();
  lastRouted = null;
  go('#/', true);
});
route();
