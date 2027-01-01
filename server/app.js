import express from 'express';
import { once } from 'node:events';
import { isIPv6 } from 'node:net';
import { fileURLToPath } from 'node:url';
import { demo as makeDemo, ROOM } from './demo.js';
import { gate, Problem } from './gate.js';
import { addPerson, endSession, signIn, startSession, whoHas } from './people.js';

const WEB = fileURLToPath(new URL('../web', import.meta.url));
const COOKIE = 'phatak';
const DEMO_REQUESTS = 600; // from one address in a minute

/** One IPv6 customer usually has a whole /64, so those count as one address. */
export function network(ip) {
  const plain = String(ip).replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  if (!isIPv6(plain)) return plain;
  const [head, tail] = plain.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const all = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return all.slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(':');
}

/** @param options.demo every visitor gets a campus with sample data, without a password
 *  @param options.hops how many proxies stand in front
 *  @param options.secure whether visitors come over HTTPS */
export function createApp(db, { demo = false, hops = 0, secure = false } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', hops);
  app.set('query parser', 'simple');
  const samples = demo && makeDemo(db);
  const check = demo ? null : signIn(db, 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.get('/health', (req, res) => {
    db.prepare('select 1').get();
    res.json({ ok: true });
  });
  app.use(express.static(WEB, { cacheControl: false }));

  let asked = new Map();
  let minute = 0;
  const api = express.Router();
  app.use('/api', (req, res, next) => {
    if (demo) {
      const now = Math.floor(Date.now() / 60_000);
      if (now !== minute) [asked, minute] = [new Map(), now];
      const from = network(req.ip);
      asked.set(from, (asked.get(from) ?? 0) + 1);
      if (asked.get(from) > DEMO_REQUESTS) throw new Problem(429, 'That was a lot at once. Wait a minute, then try again.');
    }
    res.set('Cache-Control', 'no-store');
    // Another website cannot make a signed-in browser do something here.
    if (req.method !== 'GET' && req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin') throw new Problem(403, 'This came from another website.');
    if (req.method !== 'GET' && !req.is('application/json')) throw new Problem(415, 'This has to be JSON.');
    next();
  }, express.json({ limit: '10kb' }), api);

  const token = (req) => /(?:^|;\s*)phatak=([\w-]{43})(?:;|$)/.exec(req.get('Cookie') ?? '')?.[1];
  const give = (res, value, age) => res.cookie(COOKIE, value, { httpOnly: true, sameSite: 'strict', secure, maxAge: age, path: '/' });
  const session = (res, person) => give(res, startSession(db, person), 12 * 3600_000);

  api.get('/me', (req, res) => {
    const me = whoHas(db, token(req));
    res.json({ demo, me: me ? { name: me.name, role: me.role } : null });
  });

  if (demo) {
    /** Takes the role on this visitor's campus; makes the campus if there is none, or a fresh one if asked. */
    api.post('/demo', (req, res) => {
      const { role, fresh } = req.body ?? {};
      if (!['guard', 'office'].includes(role)) throw new Problem(400, 'The role is guard or office.');
      const me = whoHas(db, token(req));
      if (me && fresh !== true) {
        db.prepare('update session set person = (select id from person where campus = ? and role = ?) where person = ?').run(me.campus, role, me.id);
      } else {
        const made = samples.open(network(req.ip));
        if (me) samples.close(me.campus);
        session(res, made[role]);
      }
      res.json({ role });
    });
  } else {
    api.post('/signin', async (req, res) => {
      const person = await check(req.body ?? {}, network(req.ip));
      session(res, person);
      res.json({ ok: true });
    });
  }
  api.post('/signout', (req, res) => {
    if (token(req)) endSession(db, token(req));
    give(res, '', 0);
    res.json({ ok: true });
  });

  api.use((req, res, next) => {
    req.me = whoHas(db, token(req));
    if (!req.me) throw new Problem(401, 'Please sign in.');
    if (demo) db.prepare('update campus set used_at = ? where id = ?').run(Date.now(), req.me.campus);
    req.gate = gate(db, req.me.campus, demo ? ROOM : {});
    next();
  });
  // Both roles work at the gate.
  api.get('/look', (req, res) => res.json(req.gate.look(req.query.plate)));
  api.get('/parking', (req, res) => res.json(req.gate.parking()));
  api.post('/in', (req, res) => res.status(201).json(req.gate.enter(req.body ?? {}, req.me.name)));
  api.post('/out', (req, res) => res.json(req.gate.leave(req.body ?? {}, req.me.name)));

  api.use((req, res, next) => {
    if (req.me.role !== 'office') throw new Problem(403, 'Only the office can do this.');
    next();
  });
  api.get('/register', (req, res) => res.json(req.gate.register(req.query)));
  api.get('/register.csv', async (req, res) => {
    const time = (t) => (t ? new Date(t + 5.5 * 3600_000).toISOString().slice(0, 16).replace('T', ' ') : '');
    // A leading = + - @ would run as a formula in a spreadsheet.
    const cell = (v) => `"${String(v ?? '').replace(/^(?=[=+\-@\t\r])/, "'").replaceAll('"', '""')}"`;
    const line = (row) => `${row.map(cell).join(',')}\r\n`;
    const PART = 1000; // a long register goes out piece by piece
    let rows = req.gate.register(req.query, PART);
    res.type('text/csv').attachment('register.csv');
    res.write(`\uFEFF${line(['Plate', 'Name', 'Who', 'Note', 'Place', 'In (India time)', 'In by', 'Out (India time)', 'Out by'])}`);
    while (rows.length && !res.destroyed) {
      const text = rows.map((v) => line([v.plate, v.who, v.guest ? 'visitor' : 'registered', v.purpose, v.slot, time(v.inAt), v.inBy, time(v.outAt), v.outBy])).join('');
      if (!res.write(text)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
      rows = rows.length < PART ? [] : req.gate.register({ ...req.query, before: rows.at(-1).id }, PART);
    }
    res.end();
  });
  api.get('/vehicles', (req, res) => res.json(req.gate.vehicles()));
  api.post('/vehicles', (req, res) => res.status(201).json(req.gate.saveVehicle(req.body ?? {}, false)));
  api.put('/vehicles', (req, res) => res.json(req.gate.saveVehicle(req.body ?? {}, true)));
  api.get('/services', (req, res) => res.json(req.gate.services()));
  api.post('/services', (req, res) => res.status(201).json(req.gate.addService(req.body ?? {})));
  api.post('/services/:id/done', (req, res) => res.json(req.gate.finishService(req.params.id)));
  if (!demo) {
    api.post('/people', async (req, res) => {
      await addPerson(db, req.me.campus, req.body ?? {});
      res.status(201).json({ ok: true });
    });
  }

  app.use((req, res) => res.status(404).json({ error: 'There is nothing here.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof Problem) return res.status(error.status).json({ error: error.message, code: error.code });
    if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'The server could not read this.' });
    console.error(error);
    return res.status(500).json({ error: 'Something went wrong on the server.' });
  });
  if (samples) app.locals.sweep = samples.sweep;
  return app;
}
