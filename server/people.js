import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Problem } from './gate.js';

const derive = promisify(scrypt);
const HOURS = 12;
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt, 32, COST)).toString('hex')}`;
}

// Checked for unknown names too, so that the time taken does not tell whether a name exists.
const NOBODY = await hashPassword(randomBytes(16).toString('hex'));

async function matches(password, stored) {
  const [salt, hash] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(await derive(password, salt, 32, COST), hash);
}

export async function addPerson(db, campus, { name, password, role }) {
  const clean = typeof name === 'string' ? name.trim().normalize('NFC') : '';
  if (!/^[\p{L}\p{M}\p{N} ._-]{2,40}$/u.test(clean)) throw new Problem(400, 'The name needs 2 to 40 letters or digits.');
  if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new Problem(400, 'The password needs at least 10 characters.');
  if (!['guard', 'office'].includes(role)) throw new Problem(400, 'The role is guard or office.');
  const hash = await hashPassword(password);
  if (db.prepare('select 1 from person where campus = ? and name = ?').get(campus, clean)) throw new Problem(409, 'This name is taken.');
  return Number(db.prepare('insert into person (campus, name, password, role) values (?, ?, ?, ?)').run(campus, clean, hash, role).lastInsertRowid);
}

export function startSession(db, person) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('delete from session where ends_at < ?').run(Date.now());
  db.prepare('insert into session (token, person, ends_at) values (?, ?, ?)').run(hashToken(token), person, Date.now() + HOURS * 3600_000);
  return token;
}

export function whoHas(db, token) {
  return token && db.prepare(`select p.id, p.name, p.role, p.campus from session s join person p on p.id = s.person
    where s.token = ? and s.ends_at > ?`).get(hashToken(token), Date.now());
}

export const endSession = (db, token) => db.prepare('delete from session where token = ?').run(hashToken(token));

/** Five wrong passwords for one name from one address, and that address waits for a quarter of an hour. Somebody else
 *  cannot lock this person out that way. Tries from everywhere together have a much higher limit. */
export function signIn(db, campus) {
  const wrong = new Map();
  const PAUSE = 15 * 60_000;
  const recent = (key) => (wrong.get(key) ?? []).filter((t) => t > Date.now() - PAUSE);
  return async ({ name, password }, address) => {
    const clean = typeof name === 'string' ? name.trim().normalize('NFC').slice(0, 40) : '';
    const key = clean.toLowerCase();
    const keys = [[`b:${address} ${key}`, 5], [`a:${address}`, 20], [`n:${key}`, 200]];
    if (wrong.size > 10_000) for (const old of wrong.keys()) if (!recent(old).length) wrong.delete(old);
    if (keys.some(([key, most]) => recent(key).length >= most)) throw new Problem(429, 'Too many wrong passwords. Try again in 15 minutes.');
    // Counted before the check, so that many tries at the same moment count too.
    const now = Date.now();
    for (const [key] of keys) wrong.set(key, [...recent(key), now]);
    const person = db.prepare('select id, password from person where campus = ? and name = ?').get(campus, clean);
    const right = await matches(typeof password === 'string' ? password.slice(0, 200) : '', person?.password ?? NOBODY);
    if (!person?.password || !right) throw new Problem(401, 'The name or the password is wrong.');
    for (const [key] of keys) {
      const left = recent(key);
      left.splice(left.indexOf(now), 1);
      if (left.length) wrong.set(key, left); else wrong.delete(key);
    }
    return person.id;
  };
}
