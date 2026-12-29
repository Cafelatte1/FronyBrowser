/**
 * 금고 화면 (ABR-026, ABR-028) — FronyBrowser v0 콘솔(frontend/src/main.ts·schema.ts, v0.38.0)의 레일·그룹·행·대화상자를 이 서버의
 * 금고에 맞춰 옮겼다. 빌드 없이 서버가 그대로 내준다. HTTP API(/vault/status·unlock·set·grant·rm·reset·test-mode·sign-in)로만 말한다.
 *
 * 그룹은 둘이다. Personal·Card·Passport는 FronyBrowser v0의 스키마 그대로이고 사이트가 없다 — 어느 사이트에서나 넣는다.
 * OAuth는 로그인 제공자(Google·Apple·Kakao·Naver) 넷의 ID·비밀번호이고, 줄마다 그 제공자의 로그인 사이트가 정해져 있다 —
 * 쇼핑몰이 제공자 로그인으로 넘기면 그 화면에서만 넣는다. 제공자 세션은 서버가 따로 저장해 모든 세션에 싣는다 (FWL-070).
 * 플랫폼 그룹은 login.id·login.password·pay.pin 세 줄과 그 값을 입력해도 되는 사이트 하나가 있다. 쿠팡·컬리·교보문고는
 * 처음부터 레일에 있다. 제공자로 로그인하는 플랫폼은 그 제공자를 고르면 ID·비밀번호 줄이 빠진다 (ABR-051) — 이름과 사이트는 FronyShopping의 플랫폼 id·origin과 같다.
 * 어느 그룹에나 키를 더할 수 있고, 키마다 pay grant 체크가 있다.
 * 값은 보내기만 하고 되돌아오지 않는다 — 등록 여부는 키 이름·플래그로만 안다.
 * 서버는 쓰기마다 암호문구를 요구하므로, 이 페이지는 한 번 맞힌 암호문구를 이 탭의 메모리에만 들고 있다 —
 * 저장소(localStorage·sessionStorage)에는 두지 않고, 새로고침하면 사라진다. Reset과 Test Mode, 제공자 고르기는 암호문구를 받지 않는다.
 */

const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** FronyBrowser v0의 스키마 (frontend/src/schema.ts). id가 그 섹션 키들의 그룹 이름이다 */
const SECTIONS = [
  {
    id: 'profile',
    title: 'Personal',
    blurb: 'Values leave this page only as a write. What comes back is a key name and its flags — never the value, not to this page and not to an agent. These are typed on any site.',
    fields: [
      { key: 'profile.personal.rrn', label: 'Resident reg. no.', type: 'rrn', hint: '000000-0000000', pattern: /^\d{6}-\d{7}$/ },
      { key: 'profile.personal.phone', label: 'Mobile', type: 'phone', hint: '010-0000-0000', pattern: /^01\d-\d{3,4}-\d{4}$/ },
      { key: 'profile.personal.carrier', label: 'Carrier', type: 'text', hint: 'SKT / KT / LG U+' },
      { key: 'profile.personal.email', label: 'Email', type: 'email', hint: 'name@example.com', pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
      { key: 'profile.personal.address', label: 'Home address', type: 'address', hint: 'Street + unit' },
    ],
  },
  {
    id: 'card',
    title: 'Card',
    blurb: "These go into the payment gateway's own frame, never the shop's page, on any site. CVV and the card password stay masked as you type.",
    fields: [
      { key: 'card.personal.number', label: 'Card number', type: 'card', hint: '0000-0000-0000-0000', pattern: /^\d{4}-\d{4}-\d{4}-\d{4}$/ },
      { key: 'card.personal.expiry', label: 'Expiry', type: 'text', hint: 'MM/YY', pattern: /^(0[1-9]|1[0-2])\/\d{2}$/ },
      { key: 'card.personal.cvv', label: 'CVV', type: 'text', hint: '3 digits', pattern: /^\d{3}$/, secret: true },
      { key: 'card.personal.password2', label: 'Card password', type: 'text', hint: '2 digits', pattern: /^\d{2}$/, secret: true, grant: true },
    ],
  },
  {
    id: 'passport',
    title: 'Passport',
    blurb: "Latin fields must match the passport's printed spelling exactly — an airline form will reject a mismatch long after the agent has left the page.",
    fields: [
      { key: 'passport.personal.number', label: 'Passport number', type: 'text', hint: 'M12345678', pattern: /^[A-Z]\d{3}[A-Z0-9]\d{4}$/ },
      { key: 'passport.personal.surname', label: 'Surname (Latin)', type: 'name', hint: 'HONG', pattern: /^[A-Z]+$/ },
      { key: 'passport.personal.givenname', label: 'Given names (Latin)', type: 'name', hint: 'GILDONG', pattern: /^[A-Z]+( [A-Z]+)*$/ },
      { key: 'passport.personal.issue', label: 'Date of issue', type: 'text', hint: 'YYYY-MM-DD', pattern: DATE },
      { key: 'passport.personal.expiry', label: 'Date of expiry', type: 'text', hint: 'YYYY-MM-DD', pattern: DATE },
    ],
  },
  {
    id: 'oauth',
    title: 'OAuth',
    blurb: "Sign-in providers a shop may send you to. Each value is typed only on its provider's own sign-in page, reached from any shop. Once signed in there, the provider's session is kept for every later session, so it is rarely asked again.",
    fields: [
      { key: 'google.login.id', label: 'Google ID', type: 'text', hint: 'name@gmail.com', site: 'https://accounts.google.com' },
      { key: 'google.login.password', label: 'Google password', type: 'text', hint: 'New value', secret: true, site: 'https://accounts.google.com' },
      { key: 'apple.login.id', label: 'Apple Account', type: 'text', hint: 'Email or phone', site: 'https://appleid.apple.com' },
      { key: 'apple.login.password', label: 'Apple password', type: 'text', hint: 'New value', secret: true, site: 'https://appleid.apple.com' },
      { key: 'kakao.login.id', label: 'Kakao ID', type: 'text', hint: 'Email or phone', site: 'https://accounts.kakao.com' },
      { key: 'kakao.login.password', label: 'Kakao password', type: 'text', hint: 'New value', secret: true, site: 'https://accounts.kakao.com' },
      { key: 'naver.login.id', label: 'Naver ID', type: 'text', hint: 'Naver ID', site: 'https://nid.naver.com' },
      { key: 'naver.login.password', label: 'Naver password', type: 'text', hint: 'New value', secret: true, site: 'https://nid.naver.com' },
    ],
  },
];
/** 플랫폼 그룹의 세 줄 — 이 키들은 사이트가 있어야 한다 */
const PLATFORM_FIELDS = [
  { field: 'login.id', label: 'Login ID', type: 'text', hint: 'ID, email or phone' },
  { field: 'login.password', label: 'Login password', type: 'text', hint: 'New value', secret: true },
  { field: 'pay.pin', label: 'Payment PIN', type: 'text', hint: 'Digits only', pattern: /^\d+$/, secret: true, grant: true },
];
/** 플랫폼이 로그인하는 방법 — null은 자기 ID·비밀번호, 나머지는 OAuth 섹션의 제공자다 (ABR-051) */
const SIGN_IN_WAYS = [[null, 'ID and password'], ['google', 'Google'], ['apple', 'Apple'], ['kakao', 'Kakao'], ['naver', 'Naver']];
const PLATFORM_BLURB = 'Values leave this page only as a write. What comes back is a key name and its flags — never the value, not to this page and not to an agent. A key here is typed only on the site below and the rest of its domain — cart., login. and the like.';
const SECTION_IDS = new Set(SECTIONS.map((s) => s.id));
/** 섹션이 차지한 그룹 — 섹션 id와 그 키들의 첫 조각. OAuth는 google·apple·kakao·naver를 품으므로 이들은 플랫폼 그룹이 아니다 */
const SECTION_GROUPS = new Set(SECTIONS.flatMap((s) => [s.id, ...s.fields.map((f) => f.key.split('.')[0])]));
const KNOWN_SITES = { coupang: 'https://www.coupang.com', kurly: 'https://www.kurly.com', kyobobook: 'https://www.kyobobook.co.kr' };
const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*){2}$/;
const MESSAGES = {
  wrong_passphrase: 'The passphrase does not open the vault.',
  slow_down: 'Wrong passphrase a moment ago — wait a few seconds and try again.',
  weak_passphrase: 'Use at least 8 characters.',
  not_found: 'That key is not in the vault.',
  no_vault: 'There is no vault yet. Set a passphrase to create it.',
};
const CHECK_SVG = '<span class="box"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 10.4 8.3 13.7 15 7"/></svg></span>';

/** @type {{ account: string, exists: boolean, open: boolean, lockAt: number | null, ttlMs: number, keys: Array<{ name: string, type: string, grant: boolean, site: string | null, label: string }>, testMode: { on: boolean, held: string[] }, signIn: Array<{ platform: string, provider: string, site: string }> } | null} */
let status = null;
let current = SECTIONS[0].id;
/** 사용자가 만들었지만 아직 키가 없는 플랫폼 그룹 → 사이트 */
const newGroups = new Map();
/** 저장 전까지만 있는 줄 — 그룹 → [{ key, type, label }] */
const pendingRows = new Map();
/** 입력칸 값, 사이트 칸, 아직 저장 안 된 줄의 grant 체크 — 다시 그려도 살아남게 여기 둔다 */
const draft = new Map();
const siteDraft = new Map();
const grantDraft = new Map();
/** 이 탭에서 한 번 맞힌 암호문구 — 메모리에만 */
let passphrase = null;
/** 'unlock' | 'save' | 'rm' | 'rmGroup' | 'grant' | 'grantOff' | 'group' | 'testOn' | 'testOff' | 'wipe' */
let dlg = null;
/** 암호문구를 받은 뒤 할 일의 대상 — rm의 키, rmGroup의 키들, grant의 { key, grant, label } */
let target = null;

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// 오른쪽 아래 토스트 — 성공 4초, 실패 10초 뒤 사라진다
let msgTimer;
function note(ok, text) {
  const b = $('banner');
  b.hidden = false;
  b.className = `banner ${ok ? 'ok' : 'err'}`;
  $('banner-text').textContent = text;
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => { b.hidden = true; }, ok ? 4_000 : 10_000);
}

class ApiError extends Error {
  constructor(code, message) {
    super(MESSAGES[code] ?? message ?? code);
    this.code = code;
  }
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!json?.ok) throw new ApiError(json?.error?.code ?? `http_${res.status}`, json?.error?.message ?? `HTTP ${res.status}`);
  return json;
}

/** 남은 시간 — 일·시간·분으로 줄여 보인다 (FronyBrowser v0 콘솔의 fmtRemain) */
function fmtRemain(ms) {
  const m = Math.max(0, Math.ceil(ms / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return mm > 0 ? `${h}h ${mm}m` : `${h}h`;
  return `${mm}m`;
}

/** 연 뒤 잠기기까지 — 서버의 AUTORO_VAULT_TTL */
const span = () => fmtRemain(status?.ttlMs ?? 0);
/** 저절로 잠기기까지 남은 시간. 잠길 시각은 서버가, 지금은 이 기기의 시계가 정한다 — 분 단위로 보이므로 시계 차이는 묻힌다 */
const left = () => (status?.lockAt ?? 0) - Date.now();

function state() {
  if (status === null) return 'offline';
  if (!status.exists) return 'missing';
  return status.open ? 'open' : 'locked';
}

/** quiet면 상태가 바뀌었을 때만 다시 그린다 — 주기 갱신이 입력 중인 칸의 포커스를 빼앗지 않게 */
async function reload(quiet = false) {
  const before = JSON.stringify(status);
  try {
    status = await api('/vault/status');
  } catch {
    status = null;
  }
  // 잠겼다면 저절로 잠겼거나 서버가 재시작한 것이다 — 들고 있던 암호문구로 몰래 다시 열지 않는다
  if (state() !== 'open') passphrase = null;
  if (!quiet || JSON.stringify(status) !== before) render();
}

// ── 그룹과 줄 ────────────────────────────────────────────────

const sectionOf = (id) => SECTIONS.find((s) => s.id === id);
const isPlatform = (id) => !SECTION_IDS.has(id);
const groupOf = (name) => name.split('.')[0];
const storedOf = (key) => (status?.keys ?? []).find((k) => k.name === key);
const testOn = () => status?.testMode?.on === true;
const heldKeys = () => status?.testMode?.held ?? [];
/** 화면 마스킹 — 스키마가 정한 줄과, password·pin·pw로 끝나는 키 */
const isSecretKey = (name) => /(password|pin|pw)/.test(name.split('.').at(-1) ?? '');

const signInOf = (group) => (status?.signIn ?? []).find((s) => s.platform === group);

function platformGroups() {
  const set = new Set([...Object.keys(KNOWN_SITES), ...newGroups.keys(), ...pendingRows.keys(), ...(status?.signIn ?? []).map((s) => s.platform)]);
  for (const k of status?.keys ?? []) set.add(groupOf(k.name));
  for (const g of SECTION_GROUPS) set.delete(g);
  return [...set].sort((a, b) => a.localeCompare(b));
}

function siteOf(group) {
  return siteDraft.get(group)
    ?? (status?.keys ?? []).find((k) => groupOf(k.name) === group && k.site !== null)?.site
    ?? signInOf(group)?.site
    ?? newGroups.get(group)
    ?? KNOWN_SITES[group]
    ?? '';
}

/** 화면 한 줄 — 스키마·플랫폼의 정해진 줄이거나, 금고에 있는 그 밖의 키거나, 아직 저장 안 한 추가 줄이다 */
function row(key, base, pending = false) {
  const stored = storedOf(key);
  return {
    key,
    type: stored?.type ?? base.type ?? 'text',
    label: stored && stored.label !== '' ? stored.label : base.label ?? key,
    hint: base.hint ?? 'New value',
    pattern: base.pattern,
    secret: base.secret === true || isSecretKey(key),
    registered: stored !== undefined,
    grant: stored ? stored.grant : grantDraft.get(key) ?? base.grant === true,
    storedSite: stored?.site ?? null,
    /** 줄이 정한 사이트 — OAuth 줄은 제공자의 로그인 사이트다 */
    fixedSite: base.site ?? null,
    pending,
  };
}

function rowsOf(group) {
  const section = sectionOf(group);
  const fixed = section
    ? section.fields.map((f) => row(f.key, f))
    : PLATFORM_FIELDS.map((f) => row(`${group}.${f.field}`, f))
      // 제공자로 로그인하면 넣을 ID·비밀번호가 없다 — 이미 저장한 것은 지울 수 있게 남긴다
      .filter((r) => r.registered || signInOf(group) === undefined || !r.key.startsWith(`${group}.login.`));
  const fixedKeys = new Set(fixed.map((r) => r.key));
  const owns = new Set(section ? [section.id, ...section.fields.map((f) => groupOf(f.key))] : [group]);
  const extra = (status?.keys ?? [])
    .filter((k) => owns.has(groupOf(k.name)) && !fixedKeys.has(k.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((k) => row(k.name, {}));
  const pending = (pendingRows.get(group) ?? []).map((p) => row(p.key, p, true));
  return [...fixed, ...extra, ...pending];
}

function valueOf(key) {
  return draft.get(key) ?? '';
}

function enteredRows() {
  return rowsOf(current).filter((r) => valueOf(r.key) !== '');
}

function isOrigin(s) {
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === s;
  } catch {
    return false;
  }
}

// ── 그리기 ───────────────────────────────────────────────────

function render() {
  const s = state();
  $('vault-open').hidden = s !== 'open';
  $('vault-locked').hidden = s !== 'locked';
  $('vault-missing').hidden = s !== 'missing';
  $('vault-offline').hidden = s !== 'offline';
  $('btn-test').dataset.test = testOn() ? 'on' : 'off';
  $('test-note').hidden = !testOn();
  $('account').textContent = status?.account ?? '–';
  $('btn-reset').hidden = s !== 'open' && s !== 'locked';
  renderTimer();
  renderNav();
  renderContent(s);
}

/** 레일의 남은 시간과 막대 — 주기 갱신이 다시 그리지 않을 때도 이것만은 고친다 */
function renderTimer() {
  if (status?.lockAt == null) return;
  $('vault-remain').textContent = fmtRemain(left());
  $('vault-bar').style.width = `${Math.round(Math.min(1, Math.max(0, left() / status.ttlMs)) * 100)}%`;
}

function navItem(id, label) {
  const item = el('div', 'nav-item');
  if (id === current) item.classList.add('on');
  const rows = rowsOf(id);
  const provider = SIGN_IN_WAYS.find(([id_]) => id_ !== null && id_ === signInOf(id)?.provider)?.[1];
  item.append(el('span', 'nav-label', label), el('span', 'nav-count', provider ?? `${rows.filter((r) => r.registered).length}/${rows.length}`));
  item.addEventListener('click', () => { select(id); });
  return item;
}

function renderNav() {
  const nav = $('nav');
  nav.querySelectorAll('.nav-item, .nav-sep').forEach((n) => { n.remove(); });
  for (const s of SECTIONS) nav.append(navItem(s.id, s.title));
  nav.append(el('div', 'nav-sep'));
  for (const g of platformGroups()) nav.append(navItem(g, g));
  const add = el('div', 'nav-item add');
  add.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M10 4.5v11M4.5 10h11" stroke-linecap="round"/></svg>');
  add.append(el('span', 'nav-label', 'New key group'));
  add.addEventListener('click', () => { openDialog('group'); });
  nav.append(add);
}

function rowEl(r) {
  const line = el('div', 'row');
  line.dataset.hold = heldKeys().includes(r.key) ? 'on' : 'off';
  const label = el('div', 'row-label');
  label.title = 'Hold this key back from test runs';
  label.append(el('div', undefined, r.label), el('div', 'row-key', r.key));
  const shownSite = r.fixedSite ?? (isPlatform(current) ? r.storedSite : null);
  if (shownSite !== null) label.append(el('div', 'row-site', shownSite));
  label.addEventListener('click', () => { void toggleHold(r.key); });

  const grant = el('button', 'grant');
  grant.dataset.grant = r.grant ? 'on' : 'off';
  grant.title = 'Requires a pay grant before an agent may use this key';
  grant.insertAdjacentHTML('beforeend', CHECK_SVG);
  grant.addEventListener('click', () => { toggleGrant(r); });

  const badge = el('span', `badge ${r.registered ? 'filled' : 'empty'}`, r.registered ? 'Registered' : 'Not set');

  const input = el('input');
  input.type = r.secret ? 'password' : 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = r.hint;
  input.value = valueOf(r.key);
  input.addEventListener('input', () => {
    if (input.value === '') draft.delete(r.key); else draft.set(r.key, input.value);
    updateEntered();
  });

  let tail = el('span');
  if (r.registered) {
    tail = el('button', 'row-del', 'Delete');
    tail.addEventListener('click', () => {
      if (!confirm(`Delete the stored value of ${r.label}?`)) return;
      target = r.key;
      withPassphrase('rm');
    });
  } else if (r.pending) {
    // 저장 전 줄은 서버에 없다 — 화면에서만 지운다
    tail = el('button', 'row-del', 'Discard');
    tail.addEventListener('click', () => {
      const left = (pendingRows.get(current) ?? []).filter((p) => p.key !== r.key);
      if (left.length > 0) pendingRows.set(current, left); else pendingRows.delete(current);
      draft.delete(r.key);
      grantDraft.delete(r.key);
      render();
    });
  }
  line.append(label, grant, badge, input, tail);
  return line;
}

function renderContent(s) {
  const section = sectionOf(current);
  const title = $('pane-title');
  title.textContent = section?.title ?? current;
  title.classList.toggle('mono', section === undefined);
  $('pane-blurb').textContent = section?.blurb ?? PLATFORM_BLURB;
  $('save-controls').hidden = s !== 'open';
  $('lock-notice').hidden = s === 'open';
  $('pane-locked').hidden = s !== 'locked';
  $('pane-create').hidden = s !== 'missing';
  $('pane-rows').hidden = s !== 'open';
  // 그룹 통째로 지우기는 플랫폼 그룹에만 — Personal·Card·Passport는 줄마다 Delete로 지운다
  $('btn-del-group').hidden = section !== undefined || s !== 'open';

  $('site-area').hidden = section !== undefined;
  const site = $('site');
  if (document.activeElement !== site) site.value = section ? '' : siteOf(current);

  $('sign-area').hidden = section !== undefined;
  if (section === undefined) renderSignIn();

  const rows = $('rows');
  rows.querySelectorAll('.row').forEach((n) => { n.remove(); });
  for (const r of rowsOf(current)) rows.append(rowEl(r));
  $('add-full').textContent = `${current}.${$('add-field').value.trim() || 'member.no'}`;
  updateEntered();
}

function renderSignIn() {
  const chosen = signInOf(current)?.provider ?? null;
  $('sign-choices').replaceChildren(...SIGN_IN_WAYS.map(([provider, label]) => {
    const b = el('button', 'choice', label);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(provider === chosen));
    b.addEventListener('click', () => { if (provider !== chosen) void chooseSignIn(provider, label); });
    return b;
  }));
  const ready = ['id', 'password'].every((f) => storedOf(`${chosen}.login.${f}`) !== undefined);
  $('sign-note').hidden = chosen === null;
  $('sign-note').textContent = ready
    ? 'Its ID and password are saved under OAuth, so nothing is needed here.'
    : 'Its ID and password are not saved yet — enter them under OAuth.';
}

/** 고르면 바로 저장한다 — 비밀이 아니라 암호문구가 필요 없다 */
async function chooseSignIn(provider, label) {
  const group = current;
  const site = siteOf(group);
  if (provider !== null && !isOrigin(site)) return note(false, 'Enter the site first — an origin such as https://www.coupang.com, scheme and host, no path.');
  // 제공자만 고른 그룹은 키가 없다 — 선택을 풀어도 레일에서 사라지지 않게 이 탭이 기억한다
  if (provider === null && isOrigin(site)) newGroups.set(group, site);
  try {
    await api('/vault/sign-in', provider === null ? { platform: group, provider } : { platform: group, provider, site });
    await reload();
    note(true, provider === null ? `${group} signs in with its own ID and password.` : `${group} signs in with ${label}.`);
  } catch (e) {
    note(false, `Could not change how ${group} signs in: ${e.message}`);
  }
}

function updateEntered() {
  const n = enteredRows().length;
  $('entered-n').textContent = String(n);
  $('entered-word').textContent = n === 1 ? 'field' : 'fields';
  $('btn-save').dataset.save = n > 0 ? 'on' : 'off';
}

function select(id) {
  current = id;
  closeAddPanel();
  render();
}

$('site').addEventListener('input', () => { siteDraft.set(current, $('site').value.trim()); });
$('site').addEventListener('change', () => {
  const s = signInOf(current);
  const way = SIGN_IN_WAYS.find(([provider]) => provider === s?.provider);
  if (s !== undefined && way !== undefined && siteOf(current) !== s.site) void chooseSignIn(...way);
});

// ── grant 토글 · 키 보류 ─────────────────────────────────────

function toggleGrant(r) {
  if (!r.registered) {
    // 값이 아직 없는 줄은 표시만 바꾼다 — 플래그는 저장 때 같이 나간다
    grantDraft.set(r.key, !r.grant);
    render();
    return;
  }
  target = { key: r.key, grant: !r.grant, label: r.label };
  // 끄는 쪽은 보호를 없애는 방향이라 한 번 묻는다. 켜는 쪽은 바로 반영한다
  if (r.grant) openDialog('grantOff');
  else withPassphrase('grant');
}

async function toggleHold(key) {
  const held = new Set(heldKeys());
  if (held.has(key)) held.delete(key); else held.add(key);
  try {
    await api('/vault/test-mode', { held: [...held] });
    await reload();
  } catch (e) {
    note(false, `Could not change the held keys: ${e.message}`);
  }
}

// ── 키 추가 ──────────────────────────────────────────────────

function closeAddPanel() {
  $('add-panel').hidden = true;
  $('btn-add-open').hidden = false;
  $('add-name').value = '';
  $('add-field').value = '';
  $('add-type').value = 'text';
}

$('btn-add-open').addEventListener('click', () => {
  $('add-panel').hidden = false;
  $('btn-add-open').hidden = true;
  $('add-name').focus();
});
$('btn-add-discard').addEventListener('click', () => { closeAddPanel(); render(); });
$('add-field').addEventListener('input', () => {
  $('add-full').textContent = `${current}.${$('add-field').value.trim() || 'member.no'}`;
});

$('btn-add-key').addEventListener('click', () => {
  const label = $('add-name').value.trim();
  const field = $('add-field').value.trim();
  if (!label || !field) return note(false, 'Enter a display name and a key name.');
  const key = `${current}.${field}`;
  if (!KEY_NAME.test(key)) return note(false, `Key names are group.subject.field in lowercase — this group is ${current}, so type the two parts after it (e.g. member.no).`);
  if (rowsOf(current).some((r) => r.key === key)) return note(false, `${key} is already in this group.`);
  pendingRows.set(current, [...(pendingRows.get(current) ?? []), { key, type: $('add-type').value, label }]);
  closeAddPanel();
  render();
  note(true, `Key ${key} added — it holds no value until you save one.`);
});

$('btn-del-group').addEventListener('click', () => {
  const group = current;
  const stored = (status?.keys ?? []).filter((k) => groupOf(k.name) === group).map((k) => k.name);
  const what = stored.length === 0
    ? `Delete the group ${group}?`
    : `Delete ${group} and the ${stored.length} ${stored.length === 1 ? 'value' : 'values'} stored under it? The values are gone for good.`;
  if (!confirm(what)) return;
  if (stored.length === 0) {
    void forgetGroup(group);
    return;
  }
  target = stored;
  withPassphrase('rmGroup');
});

async function forgetGroup(group) {
  if (signInOf(group) !== undefined) {
    try {
      await api('/vault/sign-in', { platform: group, provider: null });
      await reload();
    } catch (e) {
      return note(false, `Could not delete ${group}: ${e.message}`);
    }
  }
  newGroups.delete(group);
  pendingRows.delete(group);
  siteDraft.delete(group);
  for (const k of [...draft.keys()]) if (groupOf(k) === group) draft.delete(k);
  select(SECTIONS[0].id);
  note(true, `Deleted ${group}.`);
}

// ── 암호문구가 필요한 일 ─────────────────────────────────────

/** 이 탭이 이미 맞힌 암호문구가 있으면 바로, 없으면 대화상자로 받아서 한다 */
function withPassphrase(kind) {
  if (passphrase !== null) void run(kind, passphrase).catch((e) => { failed(kind, e); });
  else openDialog(kind);
}

async function run(kind, pass) {
  if (kind === 'unlock' || kind === 'extend') {
    await api('/vault/unlock', { passphrase: pass });
    passphrase = pass;
    note(true, `Vault open for ${span()}. Agents of this account can sign in and pay until it locks itself.`);
  } else if (kind === 'save') {
    const group = current;
    const site = isPlatform(group) ? siteOf(group) : null;
    const entries = enteredRows().map((r) => ({ key: r.key, value: valueOf(r.key), site: r.fixedSite ?? site, type: r.type, grant: r.grant, label: r.label }));
    await api('/vault/set', { passphrase: pass, entries });
    passphrase = pass;
    const saved = new Set(entries.map((e) => e.key));
    for (const key of saved) { draft.delete(key); grantDraft.delete(key); }
    const left = (pendingRows.get(group) ?? []).filter((p) => !saved.has(p.key));
    if (left.length > 0) pendingRows.set(group, left); else pendingRows.delete(group);
    siteDraft.delete(group);
    newGroups.delete(group);
    note(true, `Saved ${entries.length} ${entries.length === 1 ? 'key' : 'keys'} in ${sectionOf(group)?.title ?? group} — ${[...saved].join(', ')}.`);
  } else if (kind === 'rm') {
    const key = target;
    await api('/vault/rm', { passphrase: pass, key });
    passphrase = pass;
    draft.delete(key);
    note(true, `Deleted ${key}.`);
  } else if (kind === 'rmGroup') {
    await api('/vault/rm', { passphrase: pass, keys: target });
    passphrase = pass;
    await forgetGroup(current);
  } else if (kind === 'grant') {
    const { key, grant, label } = target;
    await api('/vault/grant', { passphrase: pass, key, grant });
    passphrase = pass;
    note(true, grant ? `${label} now needs a pay grant.` : `${label} no longer needs a pay grant.`);
  }
  closeDialog();
  await reload();
}

/** 틀린 암호문구면 들고 있던 것을 버리고 대화상자로 다시 묻는다 */
function failed(kind, e) {
  if (e instanceof ApiError && e.code === 'wrong_passphrase') {
    passphrase = null;
    if (dlg === null) openDialog(kind);
  }
  if (dlg !== null) dlgError(e.message);
  else note(false, e.message);
}

$('btn-save').addEventListener('click', () => {
  if (state() !== 'open') return;
  const pending = enteredRows();
  if (pending.length === 0) return note(false, 'Nothing entered in this group.');
  if (isPlatform(current) && !isOrigin(siteOf(current))) {
    return note(false, 'Nothing was saved. The site must be an origin such as https://www.coupang.com — scheme and host, no path.');
  }
  // 형식이 틀린 게 하나라도 있으면 보내지 않는다 — 반쯤 저장된 상태를 만들지 않는다
  const bad = pending.filter((r) => r.pattern && !r.pattern.test(valueOf(r.key)));
  if (bad.length > 0) return note(false, `Nothing was saved. Expected format — ${bad.map((r) => `${r.label} (${r.hint})`).join(', ')}. The write is all-or-nothing, so fix it and save again.`);
  withPassphrase('save');
});

for (const btn of document.querySelectorAll('.btn-unlock')) {
  btn.addEventListener('click', () => { openDialog('unlock'); });
}
$('btn-extend').addEventListener('click', () => { withPassphrase('extend'); });

// ── Test Mode · 초기화 ───────────────────────────────────────

$('btn-test').addEventListener('click', () => { openDialog(testOn() ? 'testOff' : 'testOn'); });
$('btn-reset').addEventListener('click', () => { openDialog('wipe'); });

async function setTestMode(on) {
  await api('/vault/test-mode', { on });
  note(true, on ? 'Test Mode on — keys that need a pay grant are not typed.' : 'Test Mode off — payments are live.');
  closeDialog();
  await reload();
}

async function resetVault() {
  await api('/vault/reset', {});
  passphrase = null;
  pendingRows.clear();
  newGroups.clear();
  draft.clear();
  siteDraft.clear();
  grantDraft.clear();
  current = SECTIONS[0].id;
  note(true, 'The vault and every value in it are gone. Set a new passphrase to start again.');
  closeDialog();
  await reload();
}

// ── 금고 만들기 ──────────────────────────────────────────────

function setupState() {
  const p = $('setup-pass').value;
  $('btn-setup').dataset.save = p.length >= 8 && p === $('setup-pass2').value ? 'on' : 'off';
}
$('setup-pass').addEventListener('input', setupState);
$('setup-pass2').addEventListener('input', setupState);

$('btn-setup').addEventListener('click', () => {
  const msg = $('setup-msg');
  const p = $('setup-pass').value;
  if (p.length < 8) { msg.hidden = false; msg.textContent = 'Use at least 8 characters.'; return; }
  if (p !== $('setup-pass2').value) { msg.hidden = false; msg.textContent = 'The two entries do not match.'; return; }
  msg.hidden = true;
  void (async () => {
    try {
      // 키 없는 set이 빈 금고 파일을 만든다
      await api('/vault/set', { passphrase: p, entries: [] });
      passphrase = p;
      $('setup-pass').value = '';
      $('setup-pass2').value = '';
      setupState();
      note(true, `Vault created — it stays open for ${span()}.`);
      await reload();
    } catch (e) {
      msg.hidden = false;
      msg.textContent = `The vault was not created: ${e.message}`;
    }
  })();
});

// ── 대화상자 (하나를 돌려 쓴다) ──────────────────────────────

const PASS_KINDS = new Set(['unlock', 'extend', 'save', 'rm', 'rmGroup', 'grant']);

function openDialog(kind) {
  dlg = kind;
  const confirmWith = (what) => ['Confirm with the passphrase', `${what} re-encrypts the vault file, so the server needs the passphrase. This tab keeps it in memory until you reload.`];
  const copy = {
    unlock: ['Open the vault', `Agents of this account can sign in and pay only while it is open. It stays open for ${span()}, then locks itself — or sooner, if the server restarts.`, 'Open vault'],
    extend: ['Extend', `Restarts the timer at ${span()} from now. It has ${fmtRemain(left())} left.`, `Extend ${span()}`],
    save: [...confirmWith('Saving'), 'Save'],
    rm: [...confirmWith(`Deleting ${target ?? 'this key'}`), 'Delete'],
    rmGroup: [...confirmWith(`Deleting ${current}`), 'Delete group'],
    grant: [...confirmWith('Changing the pay grant flag'), 'Confirm'],
    grantOff: ['Stop requiring a pay grant?', `Any session will be able to fill ${target?.label ?? 'this key'} without a pay grant from the calling service. Turning it back on takes one click.`, 'Turn it off'],
    group: ['New key group', 'A group is one platform — its keys are <platform>.login.id, .login.password and .pay.pin, typed only on its site, and any key you add to it. Nothing is written until you save a value.', 'Create group'],
    testOn: ['Turn on Test Mode?', 'Payments stop going through: keys that need a pay grant are checked against it but never typed, and any key you hold back is left out of the run entirely. Agents are told it is a rehearsal.', 'Turn on'],
    testOff: ['Leave Test Mode?', 'The next run pays for real. Every key fills for real, including the ones you were holding back.', 'Go live'],
    wipe: ['Reset the vault?', 'Every registered key and its value is destroyed, along with the passphrase. You will set a new one before anything can be registered again. This cannot be undone.', 'Reset vault'],
  }[kind];
  $('dlg-title').textContent = copy[0];
  $('dlg-body').textContent = copy[1];
  $('dlg-submit').textContent = copy[2];
  $('dlg-submit').classList.toggle('danger', ['rm', 'rmGroup', 'grantOff', 'wipe'].includes(kind));
  const needsPass = PASS_KINDS.has(kind);
  $('dlg-icon-pass').hidden = !needsPass && kind !== 'grantOff' && kind !== 'wipe';
  $('dlg-icon-test').hidden = kind !== 'testOn' && kind !== 'testOff';
  $('dlg-icon-group').hidden = kind !== 'group';
  $('dlg-pass-wrap').hidden = !needsPass;
  $('dlg-group-wrap').hidden = kind !== 'group';
  $('dlg-site-wrap').hidden = kind !== 'group';
  $('dlg-error').hidden = true;
  $('dlg-pass').value = '';
  $('dlg-group').value = '';
  $('dlg-site').value = '';
  $('dialog').hidden = false;
  $(needsPass ? 'dlg-pass' : kind === 'group' ? 'dlg-group' : 'dlg-submit').focus();
}

function closeDialog() {
  dlg = null;
  $('dialog').hidden = true;
  $('dlg-pass').value = '';
}

function dlgError(text) {
  $('dlg-error').hidden = false;
  $('dlg-error').textContent = text;
}

function submitDialog() {
  const kind = dlg;
  if (kind === null) return;
  if (kind === 'group') {
    const g = $('dlg-group').value.trim().toLowerCase();
    const site = $('dlg-site').value.trim();
    if (!SEGMENT.test(g)) return dlgError('A platform name is lowercase letters, digits and hyphens, e.g. example-shop.');
    if (SECTION_GROUPS.has(g)) return dlgError(`${g} is already a group.`);
    if (!isOrigin(site)) return dlgError('The site must be an origin such as https://www.example-shop.com — scheme and host, no path.');
    newGroups.set(g, site);
    current = g;
    closeDialog();
    render();
    note(true, `Key group ${g} created — enter its values and save.`);
    return;
  }
  if (kind === 'grantOff') {
    closeDialog();
    withPassphrase('grant');
    return;
  }
  if (kind === 'testOn' || kind === 'testOff' || kind === 'wipe') {
    const work = kind === 'wipe' ? resetVault() : setTestMode(kind === 'testOn');
    void work.catch((e) => { dlgError(e.message); });
    return;
  }
  const pass = $('dlg-pass').value;
  if (pass === '') return dlgError('Enter the passphrase.');
  void run(kind, pass).catch((e) => { failed(kind, e); });
}

$('dlg-submit').addEventListener('click', () => { submitDialog(); });
$('dlg-cancel').addEventListener('click', () => { closeDialog(); });
$('dialog').addEventListener('click', (e) => { if (e.target === $('dialog')) closeDialog(); });
for (const id of ['dlg-pass', 'dlg-group', 'dlg-site']) {
  $(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitDialog(); }
  });
}
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dlg !== null) closeDialog(); });

// ── 시작 ─────────────────────────────────────────────────────

render();
void reload();
// 잠김(저절로·서버 재시작)과 Test Mode, 남은 시간을 레일에 반영한다
setInterval(() => { void reload(true).then(renderTimer); }, 30_000);
