const view = document.getElementById('view');
const KINDS = { four: 'Car', two: 'Two-wheeler', bus: 'Bus' };
const GROUPS = { four: 'Cars', two: 'Two-wheelers', bus: 'Buses' };
const BELONGS = { student: 'Student', staff: 'Staff', college: 'College' };
const PAGES = { gate: 'Gate', parking: 'Parking', register: 'Register', vehicles: 'Vehicles', services: 'Servicing' };
const TRY = [['CG10ZZ0777', 'A student arrives'], ['CG10ZZ0101', 'A teacher leaves'], ['CG04ZZ0230', 'An ended permit'], ['CG10ZZ0666', 'A blocked scooter'], ['DL03ZZ5120', 'A visitor']];

let me = null;
let demo = false;
let plateToOpen = '';
let drawing = 0; // a slow answer must not draw over a newer page

/** Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) el[name] = value;
    else if (name === 'value') el.value = value;
    else el.setAttribute(name, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

async function ask(path, body, method = body ? 'POST' : 'GET') {
  let res;
  try {
    res = await fetch(`api/${path}`, { method, headers: body && { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch {
    throw Object.assign(new Error('The server cannot be reached. Check the connection and try again.'), { status: 0 });
  }
  const reply = await res.json().catch(() => null);
  if (res.ok && reply) return reply;
  if (res.status === 401 && path !== 'signin' && me) {
    me = null;
    say(demo ? 'This campus was closed because nobody used it. Choose again.' : 'Please sign in again.');
    route();
  }
  throw Object.assign(new Error(reply?.error ?? 'The server did not answer properly. Try again.'), { status: res.status, code: reply?.code });
}

let toastTimer;
function say(text) {
  const toast = document.getElementById('toast');
  toast.hidden = false;
  toast.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 6000);
}

/** Runs something once, however often the button is pressed meanwhile. */
function once(button, work) {
  return async (event) => {
    event?.preventDefault();
    const b = typeof button === 'function' ? button() : button ?? event.currentTarget;
    if (b.getAttribute('aria-disabled') === 'true') return;
    b.setAttribute('aria-disabled', 'true');
    try {
      await work(event);
    } catch (error) {
      say(error.message);
    } finally {
      b.removeAttribute('aria-disabled');
    }
  };
}

const spaced = (plate) => plate.replace(/^(\d\d)(BH)(\d{4})(\w+)$/, '$1 $2 $3 $4').replace(/^([A-Z]{2})(\d\d)([A-Z]*)(\d{4})$/, (_, a, b, c, d) => [a, b, c, d].filter(Boolean).join(' '));
const clock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const showDay = (text) => (text ? date.format(new Date(text)) : '–');
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
function howLong(minutes) {
  if (minutes < 1) return 'less than a minute';
  const [d, hours, m] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  return [d && `${d} d`, hours && `${hours} h`, !d && m && `${m} min`].filter(Boolean).join(' ');
}
const since = (time) => howLong(Math.max(0, Math.floor((Date.now() - time) / 60_000)));

function table(names, rows) {
  return h('div', { class: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, names.map((n) => h('th', { scope: 'col' }, n)))),
    h('tbody', {}, rows.map((row) => h('tr', {}, row.map((cell, i) => h('td', { 'data-name': names[i], class: i === 0 && 'no' }, h('span', {}, cell ?? '–'))))))));
}
const pick = (name, all, value) => h('select', { name }, Object.entries(all).map(([k, text]) => h('option', { value: k, selected: k === value }, text)));
/** Draws a page again after a change. The button that had the focus is gone, so the page gets it. */
async function again(page, current) {
  if (!current()) return;
  try {
    await page(current);
  } catch (error) {
    say(error.message);
  }
  if (current()) view.focus({ preventScroll: true });
}
const values = (form) => Object.fromEntries(new FormData(form));

// ---------------------------------------------------------------- the gate

function gatePage(current) {
  const input = h('input', { id: 'plate', 'aria-label': 'Number plate', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 30, placeholder: 'CG 10 AB 1234', enterkeyhint: 'search' });
  const answer = h('section', { class: 'sheet answer', 'aria-live': 'polite' });
  let asked = 0;
  let timer;
  let closed = false; // whether the screen already says that the gate is closed

  function show(kind, title, ...rest) {
    closed = false;
    answer.className = `sheet answer ${kind}`;
    // The barrier stays the same element, so that it visibly lifts.
    const road = answer.querySelector('.road') ?? h('div', { class: 'road', 'aria-hidden': 'true' }, h('div', { class: 'post' }, h('div', { class: 'arm' })));
    for (const child of [...answer.children]) if (child !== road) child.remove();
    answer.append(road, h('h2', {}, title), ...rest.filter(Boolean));
  }
  const idle = () => {
    if (closed) return;
    show('', 'The gate is closed', h('p', {}, 'Type a number plate. Spaces and dashes don’t matter.'));
    closed = true;
  };

  async function look(quiet) {
    clearTimeout(timer);
    const mine = ++asked;
    const text = input.value;
    if (!text.trim()) return; // one Enter too many must not wipe the last answer
    try {
      const found = await ask(`look?plate=${encodeURIComponent(text)}`);
      if (mine === asked) draw(found);
    } catch (error) {
      if (mine !== asked || (quiet && error.status === 400)) return;
      show('warn', error.status === 400 ? 'Look at the plate again' : 'That did not work', h('p', {}, error.message),
        error.status !== 400 && h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => look() }, 'Try again')));
    }
  }

  async function act(what, body) {
    const mine = ++asked;
    try {
      const done = await ask(what, body);
      const [title, text] = what === 'in' ? [`Open. Park at ${done.slot}.`, `${spaced(done.plate)} is in the register.`]
        : ['Open. Goodbye.', `${spaced(done.plate)} was inside for ${howLong(done.minutes)}. ${done.slot ? `Place ${done.slot} is free again.` : ''}`];
      // The guard has typed the next plate or left this page, but still has to hear about this one.
      if (mine !== asked || !current()) return say(`${title} ${text}`);
      input.value = '';
      show('open', title, h('p', {}, text));
      if (matchMedia('(pointer: fine)').matches) input.focus();
      else answer.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (mine !== asked || !current()) return say(`${spaced(body.plate)}: ${error.message}${error.status === 0 ? ' It is not clear whether the register has it.' : ''}`);
      if (['inside', 'outside', 'permit', 'blocked'].includes(error.code)) {
        say(error.message);
        await look(); // somebody at another gate was faster
      } else if (error.status === 0) {
        show('warn', 'Not clear whether that arrived', h('p', {}, error.message), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => look() }, 'Check this plate again')));
      } else say(error.message);
    }
  }

  function draw({ plate, vehicle, stop, inside }) {
    const button = (text, what, extra, style = 'go big') => {
      const b = h('button', { type: 'button', class: style }, text);
      b.onclick = once(b, () => act(what, { plate, ...extra }));
      return h('div', { class: 'actions' }, b);
    };
    const who = vehicle && h('p', {}, `${vehicle.owner}. ${BELONGS[vehicle.belongs]}, ${KINDS[vehicle.kind].toLowerCase()}${vehicle.permitUntil ? `, permit until ${showDay(vehicle.permitUntil)}` : ''}.`);
    if (inside) {
      const blocked = stop?.startsWith('Blocked');
      return show(blocked ? 'stop' : '', `${spaced(plate)} is inside${blocked ? ', and blocked' : ''}`, stop && h('p', { class: 'late' }, `${stop}${stop.endsWith('.') ? '' : '.'}${blocked ? ' Ask the office before you let it out.' : ''}`), inside.visitor ? h('p', {}, `Visitor: ${inside.visitor}.`) : who,
        h('p', {}, `For ${since(inside.since)}${inside.slot ? `, at place ${inside.slot}` : ''}.`), button('Let it out', 'out'));
    }
    if (stop?.startsWith('Blocked')) return show('stop', 'Keep the gate closed', who, h('p', {}, `${stop}.`));
    if (stop) return show('warn', 'The permit has ended', who, h('p', {}, 'You can still let it in. The register keeps a note of that.'), button('Let it in anyway', 'in', { anyway: true }, 'big'));
    if (vehicle) return show('', `${spaced(plate)} may come in`, who, button('Let it in', 'in'));

    const submit = h('button', { class: 'go big' }, 'Let the visitor in');
    const form = h('form', {}, h('div', { class: 'fields' },
      h('label', {}, 'Visitor’s name', h('input', { name: 'visitor', required: true, maxlength: 60, autocomplete: 'off' })),
      h('label', {}, 'Purpose', h('input', { name: 'purpose', required: true, maxlength: 60, autocomplete: 'off' })),
      h('label', {}, 'Vehicle', pick('kind', KINDS))), h('div', { class: 'actions' }, submit));
    form.onsubmit = once(submit, () => act('in', { plate, ...values(form) }));
    return show('', `${spaced(plate)} is not registered`, form);
  }

  input.oninput = () => {
    asked++; // what is on the screen belongs to another plate now
    clearTimeout(timer);
    idle();
    if (input.value.replace(/[\s.-]/g, '').length >= 6) timer = setTimeout(() => look(true), 450);
  };
  const form = h('form', { onsubmit: (e) => { e.preventDefault(); look(); } }, h('div', { class: 'plate' }, h('span', { 'aria-hidden': 'true' }, 'IND'), input));
  const samples = demo && h('div', { class: 'samples' }, h('span', {}, 'Try:'), TRY.map(([plate, text]) => h('button', { type: 'button', onclick: () => { input.value = spaced(plate); look(); } }, text)));
  idle();
  view.replaceChildren(h('h1', {}, 'Who is at the gate?'), h('div', { class: 'gate' }, h('div', {}, form, samples), answer));
  if (plateToOpen) {
    input.value = spaced(plateToOpen);
    plateToOpen = '';
    look();
  }
}

// ---------------------------------------------------------------- the other pages

async function parkingPage(current) {
  const places = await ask('parking');
  if (!current()) return;
  const groups = Object.groupBy(places, (p) => p.kind);
  view.replaceChildren(h('h1', {}, 'Parking'), ...Object.entries(GROUPS).filter(([k]) => groups[k]).flatMap(([kind, name]) => {
    const free = groups[kind].filter((p) => !p.plate).length;
    return [h('h2', {}, `${name}: ${free} of ${groups[kind].length} free`), h('ul', { class: 'places' }, groups[kind].map((p) => h('li', {}, p.plate
      ? h('button', { type: 'button', class: 'taken', onclick: () => { plateToOpen = p.plate; location.hash = 'gate'; } },
        h('small', {}, `${p.label}, ${since(p.since)}`), h('b', {}, spaced(p.plate)), h('small', {}, p.guest ? `${p.who} (visitor)` : p.who))
      : h('div', {}, h('small', {}, p.label), h('span', { class: 'free' }, 'Free')))))];
  }));
}

async function registerPage(current) {
  const list = h('div');
  const more = h('div', { class: 'after' });
  let rows = [];
  let query = {}; // the search that the list shows
  let asked = 0;
  async function load(wanted, before) {
    const mine = ++asked;
    const q = new URLSearchParams(Object.entries(wanted).filter(([, v]) => v));
    const next = await ask(`register?${new URLSearchParams([...q, ...(before ? [['before', before]] : [])])}`);
    if (mine !== asked) return;
    query = wanted;
    rows = before ? [...rows, ...next] : next;
    list.replaceChildren(rows.length ? table(['Plate', 'Who', 'Place', 'In', 'Out', 'Note'], rows.map((v) => [spaced(v.plate), v.guest ? `${v.who} (visitor)` : v.who, v.slot,
      `${clock.format(v.inAt)}, ${v.inBy}`, v.outAt ? `${clock.format(v.outAt)}, ${v.outBy}` : 'Still inside', v.purpose])) : h('p', { class: 'lead' }, 'Nothing in the register fits this search.'));
    const older = h('button', { type: 'button' }, 'Show older ones');
    older.onclick = once(older, () => load(query, rows.at(-1).id));
    more.replaceChildren(...(next.length === 50 ? [older] : []), ...(rows.length ? [h('a', { class: 'button', href: `api/register.csv?${q}`, download: 'register.csv' }, 'Download as a spreadsheet')] : []));
  }
  const submit = h('button', { class: 'go' }, 'Search');
  const form = h('form', { class: 'sheet fields' }, h('label', {}, 'From', h('input', { type: 'date', name: 'from' })), h('label', {}, 'To', h('input', { type: 'date', name: 'to' })),
    h('label', {}, 'Part of a plate', h('input', { name: 'plate', maxlength: 30, autocomplete: 'off' })), submit);
  form.onsubmit = once(submit, () => load(values(form)));
  await load(query);
  if (current()) view.replaceChildren(h('h1', {}, 'Register'), h('br'), form, list, more);
}

async function vehiclesPage(current) {
  const all = await ask('vehicles');
  if (!current()) return;
  const place = h('div');
  function edit(v) {
    const until = h('label', {}, 'Permit until', h('input', { type: 'date', name: 'permitUntil', value: v?.permitUntil ?? '', required: true }));
    const belongs = pick('belongs', BELONGS, v?.belongs ?? 'student');
    belongs.onchange = () => {
      until.hidden = belongs.value === 'college';
      until.querySelector('input').required = !until.hidden;
    };
    const submit = h('button', { class: 'go' }, v ? 'Save' : 'Add');
    const error = h('p', { class: 'error', role: 'alert' });
    const form = h('form', { class: 'sheet' }, h('h2', {}, v ? `Change ${spaced(v.plate)}` : 'Add a vehicle'), h('div', { class: 'fields' },
      h('label', {}, 'Number plate', h('input', { name: 'plate', required: true, maxlength: 30, value: v ? spaced(v.plate) : '', readonly: Boolean(v), autocomplete: 'off' })),
      h('label', {}, 'Owner', h('input', { name: 'owner', required: true, maxlength: 60, value: v?.owner ?? '', autocomplete: 'off' })),
      h('label', {}, 'Vehicle', pick('kind', KINDS, v?.kind)), h('label', {}, 'Belongs to', belongs), until,
      h('label', {}, 'Reason for a block', h('input', { name: 'blocked', maxlength: 120, value: v?.blocked ?? '', autocomplete: 'off' }))),
    error, h('div', { class: 'after' }, submit, h('button', { type: 'button', onclick: () => again(vehiclesPage, current) }, 'Cancel')));
    belongs.onchange();
    form.onsubmit = once(submit, async () => {
      error.textContent = '';
      try {
        const { plate } = await ask('vehicles', { ...values(form), version: v?.version }, v ? 'PUT' : 'POST');
        say(`${spaced(plate)} is saved.`);
        await again(vehiclesPage, current);
      } catch (e) {
        error.textContent = e.message;
      }
    });
    place.replaceChildren(form);
    form.querySelector(v ? '[name=owner]' : '[name=plate]').focus();
  }
  const add = h('button', { type: 'button', class: 'go', onclick: () => edit() }, 'Add a vehicle');
  place.append(add);
  view.replaceChildren(h('h1', {}, 'Vehicles'), h('br'), place, all.length ? table(['Plate', 'Owner', 'Vehicle', 'Permit', 'Gate', ''], all.map((v) => {
    const late = v.permitUntil && v.permitUntil < today();
    return [spaced(v.plate), `${v.owner} (${BELONGS[v.belongs].toLowerCase()})`, KINDS[v.kind], v.permitUntil ? h('span', { class: late && 'late' }, `${late ? 'Ended' : 'Until'} ${showDay(v.permitUntil)}`) : 'Not needed',
      v.blocked ? h('span', { class: 'late' }, `Blocked: ${v.blocked}`) : 'Allowed',
      h('button', { type: 'button', 'aria-label': `Change ${spaced(v.plate)}`, onclick: () => { edit(v); place.scrollIntoView({ block: 'nearest' }); } }, 'Change')];
  })) : h('p', { class: 'lead' }, 'No vehicle is registered yet.'));
}

async function servicesPage(current) {
  const [all, vehicles] = await Promise.all([ask('services'), ask('vehicles')]);
  if (!current()) return;
  const own = Object.fromEntries(vehicles.filter((v) => v.belongs === 'college').map((v) => [v.plate, `${v.owner}, ${spaced(v.plate)}`]));
  const submit = h('button', { class: 'go' }, 'Plan it');
  const form = h('form', { class: 'sheet fields' }, h('label', {}, 'College vehicle', pick('plate', own)), h('label', {}, 'Work', h('input', { name: 'work', required: true, maxlength: 100, autocomplete: 'off' })),
    h('label', {}, 'Due on', h('input', { type: 'date', name: 'dueOn', required: true })), submit);
  form.onsubmit = once(submit, async () => {
    await ask('services', values(form));
    say('The work is planned.');
    await again(servicesPage, current);
  });
  view.replaceChildren(h('h1', {}, 'Servicing'), h('br'), Object.keys(own).length ? form : h('p', { class: 'lead' }, 'Register one of the college’s own vehicles first.'),
    all.length ? table(['Plate', 'Work', 'Due', 'Done'], all.map((s) => {
      const done = h('button', { type: 'button', 'aria-label': `Done: ${s.work}, ${spaced(s.plate)}` }, 'Mark as done');
      done.onclick = once(done, async () => {
        await ask(`services/${s.id}/done`, {});
        say(`${s.work}: done.`);
        await again(servicesPage, current);
      });
      const late = !s.doneOn && s.dueOn < today();
      return [spaced(s.plate), s.work, h('span', { class: late && 'late' }, `${showDay(s.dueOn)}${late ? ', overdue' : ''}`), s.doneOn ? showDay(s.doneOn) : done];
    })) : h('p', { class: 'lead' }, 'No work is planned.'));
}

// ---------------------------------------------------------------- coming in

function welcomePage() {
  const error = h('p', { class: 'error', role: 'alert' });
  if (demo) {
    const choice = (role, title, text) => {
      const b = h('button', { type: 'button' }, h('b', {}, title), h('span', {}, text));
      b.onclick = once(b, async () => {
        const slow = setTimeout(() => say('The server is waking up. This can take a minute.'), 3000);
        try {
          await ask('demo', { role });
          await enter('gate');
        } finally {
          clearTimeout(slow);
        }
      });
      return b;
    };
    return view.replaceChildren(h('h1', {}, 'A college gate, on one screen.'),
      h('p', { class: 'lead' }, 'Type a number plate to let a vehicle in or out. Phatak finds it a parking place, knows whose permit has ended and keeps the register. The campus and everybody on it are made up, and yours is private to you.'),
      h('div', { class: 'choose' }, choice('guard', 'Stand at the gate', 'As the guard: check plates, let vehicles in and out, see free places.'),
        choice('office', 'Open the office', 'As the transport office: also the register, permits, blocks and servicing.')));
  }
  const submit = h('button', { class: 'go big' }, 'Sign in');
  const form = h('form', { class: 'sheet signin' }, h('label', {}, 'Name', h('input', { name: 'name', required: true, autocomplete: 'username' })),
    h('label', {}, 'Password', h('input', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' })), error, submit);
  form.onsubmit = once(submit, async () => {
    error.textContent = '';
    try {
      await ask('signin', values(form));
    } catch (e) {
      error.textContent = e.message;
      return;
    }
    await enter('gate');
  });
  return view.replaceChildren(h('h1', {}, 'Sign in'), form);
}

async function enter(page) {
  ({ me, demo } = await ask('me'));
  if (page) history.replaceState(null, '', `#${page}`);
  await route(page);
}

function bar() {
  const who = document.getElementById('who');
  const tabs = document.getElementById('tabs');
  tabs.hidden = !me;
  if (!me) return who.replaceChildren(h('a', { href: 'https://github.com/Arpan7125/phatak', class: 'code' }, 'Code'));
  const action = (text, work) => {
    const b = h('button', { type: 'button' }, text);
    b.onclick = once(b, work);
    return b;
  };
  who.replaceChildren(h('span', {}, me.name), ...(demo
    ? [action(me.role === 'guard' ? 'Go to the office' : 'Go to the gate', async () => { await ask('demo', { role: me.role === 'guard' ? 'office' : 'guard' }); await enter(me.role === 'guard' ? 'register' : 'gate'); }),
      action('Start over', async () => { await ask('demo', { role: me.role, fresh: true }); say('This is a fresh campus.'); await enter('gate'); })]
    : [action('Sign out', async () => { await ask('signout', {}); await enter('gate'); })]));
  const here = pageName();
  return tabs.replaceChildren(...Object.entries(PAGES).slice(0, me.role === 'office' ? 5 : 2).map(([id, name]) => h('a', { href: `#${id}`, 'aria-current': id === here && 'page' }, name)));
}

const pageName = () => {
  const name = location.hash.slice(1);
  return Object.keys(PAGES).slice(0, me?.role === 'office' ? 5 : 2).includes(name) ? name : 'gate';
};

async function route(event) {
  const mine = ++drawing;
  const current = () => mine === drawing;
  bar();
  if (!me) return welcomePage();
  const page = pageName();
  document.title = `${PAGES[page]} · Phatak`;
  try {
    await { gate: gatePage, parking: parkingPage, register: registerPage, vehicles: vehiclesPage, services: servicesPage }[page](current);
  } catch (error) {
    if (!current()) return undefined;
    view.replaceChildren(h('h1', {}, PAGES[page]), h('p', { class: 'lead error', role: 'alert' }, error.message), h('div', { class: 'after' }, h('button', { type: 'button', onclick: () => route() }, 'Try again')));
  }
  if (event && current()) view.focus({ preventScroll: true });
  return undefined;
}

addEventListener('hashchange', route);
async function begin() {
  const slow = setTimeout(() => view.replaceChildren(h('p', { class: 'lead' }, 'The server is waking up. This can take a minute…')), 3000);
  try {
    await enter();
  } catch (error) {
    view.replaceChildren(h('p', { class: 'lead error', role: 'alert' }, error.message), h('div', { class: 'after' }, h('button', { type: 'button', onclick: begin }, 'Try again')));
  } finally {
    clearTimeout(slow);
  }
}
begin();
