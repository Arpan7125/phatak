import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createApp, network } from '../server/app.js';
import { day, isDay, openDatabase } from '../server/db.js';
import { ROOM } from '../server/demo.js';
import { addSlots, gate } from '../server/gate.js';
import { addPerson } from '../server/people.js';
import { readPlate } from '../server/plate.js';

const servers = [];
after(() => servers.forEach((s) => s.close()));

async function start(options = {}) {
  const db = openDatabase(':memory:');
  if (!options.demo) {
    db.prepare('insert into campus (id, used_at) values (1, 0)').run();
    addSlots(db, 1, { four: 2, two: 3, bus: 1 });
    await addPerson(db, 1, { name: 'Gita', password: 'a long password', role: 'office' });
    await addPerson(db, 1, { name: 'Ravi', password: 'another password', role: 'guard' });
  }
  const app = createApp(db, options);
  const server = app.listen(0);
  await new Promise((done) => server.once('listening', done));
  servers.push(server);
  const url = `http://localhost:${server.address().port}`;
  const visitor = (headers = {}) => {
    let cookie = '';
    return async (method, path, body) => {
      const res = await fetch(url + path, {
        method, body: body && JSON.stringify(body), headers: { ...(method !== 'GET' && { 'Content-Type': 'application/json' }), Cookie: cookie, ...headers },
      });
      for (const set of res.headers.getSetCookie()) cookie = set.split(';')[0];
      const text = await res.text();
      return { status: res.status, headers: res.headers, text, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
    };
  };
  const as = async (name, password) => {
    const call = visitor();
    assert.equal((await call('POST', '/api/signin', { name, password })).status, 200);
    return call;
  };
  return { db, app, url, visitor, office: () => as('Gita', 'a long password'), guard: () => as('ravi', 'another password') };
}

const guest = (plate, kind = 'four') => ({ plate, kind, visitor: 'Vikram', purpose: 'Meeting' });

test('plates are read in every usual way of writing them', () => {
  for (const text of ['CG10AB0012', 'cg 10 ab 12', 'Cg-10-AB-0012']) assert.equal(readPlate(text), 'CG10AB0012');
  assert.equal(readPlate('DL 1 C 4321'), 'DL01C4321');
  assert.equal(readPlate('22 bh 1234 aa'), '22BH1234AA');
  assert.equal(readPlate('CG 04 1234'), 'CG041234');
  assert.equal(readPlate('CG 4 1234'), 'CG041234');
  assert.equal(readPlate('CG – 10 — AB - 1234'), 'CG10AB1234');
  for (const text of ['CG 41 234', 'CG 04 12', { toString: 1 }, '', null, 'HELLO', 'XX10AB1234', 'CG10AB0000', 'CG00AB1234', 'CG10AB12345', 'CG10ABCD1234', '<b>']) assert.equal(readPlate(text), null);
});

test('days', () => {
  assert.equal(day(Date.parse('2026-12-31T18:29:00Z')), '2026-12-31');
  assert.equal(day(Date.parse('2026-12-31T18:30:00Z')), '2027-01-01');
  assert.ok(isDay('2028-02-29'));
  for (const text of ['2027-02-29', '2027-13-01', '27-01-01', 'today']) assert.ok(!isDay(text), text);
});

test('a visitor comes in, gets a place, and leaves', async () => {
  const s = await start();
  const call = await s.guard();
  const inside = await call('POST', '/api/in', guest('mh 12 xy 99'));
  assert.deepEqual([inside.status, inside.body], [201, { plate: 'MH12XY0099', slot: 'C1' }]);
  assert.equal((await call('GET', '/api/look?plate=MH12XY99')).body.inside.slot, 'C1');
  assert.equal((await call('POST', '/api/in', guest('MH12XY0099'))).body.code, 'inside');
  const out = await call('POST', '/api/out', { plate: 'MH12XY0099' });
  assert.deepEqual([out.status, out.body.slot, out.body.minutes], [200, 'C1', 0]);
  assert.equal((await call('POST', '/api/out', { plate: 'MH12XY0099' })).body.code, 'outside');
});

test('when two gates want the last place, one gets it', async () => {
  const s = await start();
  const call = await s.guard();
  const all = await Promise.all(['CG10AA0001', 'CG10AA0002', 'CG10AA0003', 'CG10AA0004'].map((p) => call('POST', '/api/in', guest(p))));
  assert.deepEqual(all.map((a) => a.status).sort(), [201, 201, 409, 409]);
  assert.match(all.find((a) => a.status === 409).body.error, /no free place for a car/);
  assert.equal((await call('POST', '/api/in', guest('CG10AA0005', 'two'))).status, 201);
  const taken = (await call('GET', '/api/parking')).body.filter((p) => p.plate).map((p) => p.label);
  assert.equal(new Set(taken).size, 3);
});

test('the same vehicle at two gates at once comes in once', async () => {
  const s = await start();
  const call = await s.guard();
  const all = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/api/in', guest('CG10AA0001', 'two'))));
  assert.equal(all.filter((a) => a.status === 201).length, 1);
});

test('the database itself refuses two vehicles in one place', async () => {
  const { db } = await start();
  const add = (plate, slot) => db.prepare(`insert into visit (campus, plate, kind, slot, in_at, in_by) values (1, ?, 'four', ?, 0, 'x')`).run(plate, slot);
  add('A', 1);
  assert.throws(() => add('B', 1), /UNIQUE/);
  assert.throws(() => add('A', 2), /UNIQUE/);
});

test('permits and blocks', async () => {
  const s = await start();
  const office = await s.office();
  const car = { plate: 'CG10AA0001', kind: 'four', owner: 'Meera', belongs: 'staff', permitUntil: day() };
  assert.equal((await office('POST', '/api/vehicles', car)).status, 201);
  assert.equal((await office('POST', '/api/vehicles', car)).status, 409);
  assert.equal((await office('POST', '/api/in', { plate: car.plate })).status, 201, 'the last day still counts');
  assert.equal((await office('PUT', '/api/vehicles', { ...car, kind: 'two', version: 1 })).status, 409);
  await office('POST', '/api/out', { plate: car.plate });

  await office('PUT', '/api/vehicles', { ...car, permitUntil: day(Date.now() - 86_400_000), version: 1 });
  const late = await office('POST', '/api/in', { plate: car.plate });
  assert.deepEqual([late.status, late.body.code], [403, 'permit']);
  assert.equal((await office('POST', '/api/in', { plate: car.plate, anyway: true })).status, 201);
  assert.equal((await office('GET', '/api/register')).body[0].purpose, 'Let in with an ended permit');
  await office('POST', '/api/out', { plate: car.plate });

  await office('PUT', '/api/vehicles', { ...car, blocked: 'Stolen', version: 2 });
  const blocked = await office('POST', '/api/in', { plate: car.plate, anyway: true });
  assert.deepEqual([blocked.status, blocked.body.error], [403, 'Blocked: Stolen']);
  assert.equal((await office('PUT', '/api/vehicles', { ...car, plate: 'CG10AA0009' })).status, 404);
  // A form that was opened before the block must not take the block away.
  assert.equal((await office('PUT', '/api/vehicles', { ...car, version: 2 })).body.code, 'changed');
  assert.equal((await office('PUT', '/api/vehicles', car)).status, 409);
  assert.equal((await office('GET', '/api/vehicles')).body[0].blocked, 'Stolen');
});

test('servicing is for the college\'s own vehicles', async () => {
  const s = await start();
  const call = await s.office();
  const work = { plate: 'CG10AA9001', work: 'Oil', dueOn: '2027-02-01' };
  assert.equal((await call('POST', '/api/services', work)).status, 409);
  await call('POST', '/api/vehicles', { plate: work.plate, kind: 'bus', owner: 'Bus 1', belongs: 'college' });
  assert.equal((await call('POST', '/api/services', work)).status, 201);
  assert.equal((await call('POST', '/api/services', { ...work, dueOn: '2027-02-30' })).status, 400);
  const [{ id, doneOn }] = (await call('GET', '/api/services')).body;
  assert.equal(doneOn, null);
  assert.equal((await call('POST', `/api/services/${id}/done`, {})).status, 200);
  assert.equal((await call('POST', `/api/services/${id}/done`, {})).status, 404);
});

test('guards cannot do the office\'s work, and strangers nothing', async () => {
  const s = await start();
  const guard = await s.guard();
  const stranger = s.visitor();
  for (const [method, path] of [['GET', '/api/register'], ['GET', '/api/register.csv'], ['GET', '/api/vehicles'], ['POST', '/api/vehicles'],
    ['PUT', '/api/vehicles'], ['GET', '/api/services'], ['POST', '/api/services'], ['POST', '/api/services/1/done'], ['POST', '/api/people']]) {
    assert.equal((await guard(method, path, method === 'GET' ? undefined : {})).status, 403, path);
    assert.equal((await stranger(method, path, method === 'GET' ? undefined : {})).status, 401, path);
  }
  for (const path of ['/api/parking', '/api/look?plate=CG10AA0001']) assert.equal((await stranger('GET', path)).status, 401);
  assert.equal((await stranger('POST', '/api/demo', { role: 'office' })).status, 401, 'no demo on a real campus');
});

test('signing in and out', async () => {
  const s = await start();
  const call = await s.office();
  assert.deepEqual((await call('GET', '/api/me')).body.me, { name: 'Gita', role: 'office' });
  assert.ok(!JSON.stringify(s.db.prepare('select * from person').all()).includes('a long password'));
  assert.equal((await call('POST', '/api/people', { name: 'New guard', password: 'short', role: 'guard' })).status, 400);
  assert.equal((await call('POST', '/api/people', { name: 'gita', password: 'long enough now', role: 'guard' })).status, 409);
  assert.equal((await call('POST', '/api/people', { name: 'New guard', password: 'long enough now', role: 'guard' })).status, 201);
  await call('POST', '/api/signout', {});
  assert.equal((await call('GET', '/api/parking')).status, 401);
});

test('names in every script can sign in', async () => {
  const s = await start();
  for (const name of ['Élodie', 'गीता', 'अमित कुमार']) {
    await addPerson(s.db, 1, { name, password: 'long enough now', role: 'guard' });
    assert.equal((await s.visitor()('POST', '/api/signin', { name: `${name} `, password: 'long enough now' })).status, 200, name);
  }
});

test('the register keeps the owner of that day', async () => {
  const s = await start();
  const call = await s.office();
  const car = { plate: 'CG10AA0001', kind: 'four', owner: 'Old Owner', belongs: 'staff', permitUntil: '2030-01-01' };
  await call('POST', '/api/vehicles', car);
  await call('POST', '/api/in', { plate: car.plate });
  assert.equal((await call('PUT', '/api/vehicles', { ...car, owner: 'New Owner', version: 1 })).status, 200);
  assert.equal((await call('GET', '/api/register')).body[0].who, 'Old Owner');
  assert.equal((await call('GET', '/api/parking')).body[0].who, 'Old Owner');
});

test('guessing passwords stops after five tries, even all at once', async () => {
  const s = await start({ hops: 1 });
  const call = s.visitor();
  const tries = await Promise.all(Array.from({ length: 9 }, () => call('POST', '/api/signin', { name: 'Gita', password: 'wrong wrong' })));
  assert.equal(tries.filter((t) => t.status === 401).length, 5);
  assert.equal((await call('POST', '/api/signin', { name: 'Gita', password: 'a long password' })).status, 429);
  const elsewhere = s.visitor({ 'X-Forwarded-For': '9.9.9.9' });
  assert.equal((await elsewhere('POST', '/api/signin', { name: 'GITA', password: 'a long password' })).status, 200, 'others cannot lock her out');
  assert.equal((await call('POST', '/api/signin', { name: 'Ravi', password: 'another password' })).status, 200);
  assert.equal((await call('POST', '/api/signin', { name: { a: 1 }, password: [] })).status, 401);
});

test('another website cannot act for somebody who is signed in', async () => {
  const s = await start({ demo: true });
  assert.equal((await s.visitor({ 'Sec-Fetch-Site': 'cross-site' })('POST', '/api/demo', { role: 'guard' })).status, 403);
  assert.equal((await s.visitor({ 'Content-Type': 'text/plain' })('POST', '/api/demo', { role: 'guard' })).status, 415);
  const set = (await fetch(`${s.url}/api/demo`, { method: 'POST', body: '{"role":"guard"}', headers: { 'Content-Type': 'application/json' } })).headers.get('set-cookie');
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
});

test('the register: days, parts of plates, pages, and a safe file', async () => {
  const s = await start();
  const call = await s.office();
  const add = s.db.prepare(`insert into visit (campus, plate, kind, visitor, purpose, in_at, out_at, in_by) values (1, ?, 'four', ?, 'x', ?, ?, 'Ravi')`);
  const noon = Date.parse('2027-01-10T12:00:00+05:30');
  for (let i = 1; i <= 60; i++) add.run(`CG10AA${String(i).padStart(4, '0')}`, '=1+1', noon + i, noon + 100);
  add.run('DL01AA0001', 'Late', Date.parse('2027-01-10T23:59:00+05:30'), noon * 2);
  add.run('DL01AA0002', 'Next day', Date.parse('2027-01-11T00:00:00+05:30'), noon * 2);
  const first = (await call('GET', '/api/register?from=2027-01-10&to=2027-01-10')).body;
  assert.deepEqual([first.length, first[0].plate], [50, 'DL01AA0001']);
  const rest = (await call('GET', `/api/register?from=2027-01-10&to=2027-01-10&before=${first.at(-1).id}`)).body;
  assert.equal(rest.length, 11);
  assert.equal((await call('GET', '/api/register?plate=dl-01')).body.length, 2);
  assert.equal((await call('GET', '/api/register?plate=DL%201%20AA')).body.length, 2);
  assert.equal((await call('GET', '/api/register?plate=CG10AA7')).body[0].plate, 'CG10AA0007');
  assert.equal((await call('GET', '/api/register?from=yesterday')).status, 400);
  assert.equal((await call('GET', '/api/register.csv?from=yesterday')).status, 400);
  assert.equal((await call('GET', '/api/register?before=x')).status, 400);
  const file = await call('GET', '/api/register.csv?to=2027-01-10');
  assert.ok(file.text.includes(`"'=1+1"`));
  assert.equal(file.text.trim().split('\r\n').length, 62);
  for (let i = 0; i < 10_500; i++) add.run('UP01AA0001', 'Many', noon, noon);
  const long = (await call('GET', '/api/register.csv?plate=UP')).text.trim().split('\r\n');
  assert.equal(long.length, 10_501);
});

test('bad input gets a clear answer and never a crash', async () => {
  const s = await start();
  const call = await s.office();
  for (const body of [{}, { plate: 5 }, { plate: 'CG10AA0001' }, guest('CG10AA0001', 'boat'), { ...guest('CG10AA0001'), visitor: ' ' }, { ...guest('CG10AA0001'), purpose: 'x'.repeat(61) }]) {
    assert.equal((await call('POST', '/api/in', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call('GET', '/api/look?plate=a&plate=b')).status, 400);
  assert.equal((await call('POST', '/api/vehicles', { plate: 'CG10AA0001', kind: 'four', owner: 'A', belongs: 'staff' })).status, 400);
  const broken = await fetch(`${s.url}/api/signin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(broken.status, 400);
  assert.equal((await fetch(`${s.url}/api/signin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'null' })).status, 400);
  assert.equal((await call('GET', '/nothing')).status, 404);
});

test('demo visitors have a campus each, and it goes away', async () => {
  const s = await start({ demo: true });
  const [ann, ben] = [s.visitor(), s.visitor()];
  await ann('POST', '/api/demo', { role: 'guard' });
  await ben('POST', '/api/demo', { role: 'office' });
  const count = async (call) => (await call('GET', '/api/parking')).body.filter((p) => p.plate).length;
  assert.equal(await count(ann), 8);
  await ann('POST', '/api/out', { plate: 'CG10ZZ0101' });
  assert.deepEqual([await count(ann), await count(ben)], [7, 8]);
  await ann('POST', '/api/demo', { role: 'office' }); // the same campus
  assert.equal(await count(ann), 7);
  assert.equal((await ann('GET', '/api/services')).body.length, 3);
  await ann('POST', '/api/demo', { role: 'guard', fresh: true });
  assert.equal(await count(ann), 8);
  s.db.prepare('update campus set used_at = 0').run();
  await ben('GET', '/api/parking');
  s.app.locals.sweep();
  assert.equal(await count(ben), 8);
  assert.equal((await ann('GET', '/api/parking')).status, 401);
  for (const table of ['campus', 'visit', 'vehicle', 'person']) assert.ok(s.db.prepare(`select count(*) n from ${table}`).get().n <= 30, table);
  assert.equal(s.db.prepare('select count(*) n from campus').get().n, 1);
});

test('one demo visitor cannot fill the server, even with many addresses', async () => {
  const s = await start({ demo: true, hops: 1 });
  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await s.visitor({ 'X-Forwarded-For': `9.9.9.${i}, 2001:db8::${i + 1}` })('POST', '/api/demo', { role: 'guard' })).status);
  assert.deepEqual(statuses.slice(9), [200, 429, 429]);
  assert.equal((await s.visitor({ 'X-Forwarded-For': '2001:db8:0:1::1' })('POST', '/api/demo', { role: 'guard' })).status, 200);
  assert.equal(network('2001:db8::1'), network('2001:0db8:0:0:5::9'));
  assert.equal(network('::ffff:10.0.0.1'), '10.0.0.1');
});

test('opening many campuses keeps nobody out', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const s = await start({ demo: true, hops: 1 });
  const campuses = () => s.db.prepare('select count(*) n from campus').get().n;
  const open = (address) => s.visitor({ 'X-Forwarded-For': address })('POST', '/api/demo', { role: 'guard' });
  for (let i = 0; i < 15; i++) {
    assert.equal((await open('8.8.8.8')).status, 200);
    t.mock.timers.tick(10_000);
  }
  assert.equal(campuses(), 10);
  for (let i = 0; i < 310; i++) assert.equal((await open(`7.7.${i % 31}.1`)).status, 200);
  assert.equal(campuses(), 300);
  assert.equal((await open('6.6.6.6')).status, 200);
  const call = s.visitor({ 'X-Forwarded-For': '6.6.6.7' });
  await call('POST', '/api/demo', { role: 'guard' });
  await call('POST', '/api/demo', { role: 'guard', fresh: true });
  assert.ok(campuses() < 300, 'starting over replaces the campus');
});

test('a demo campus has limits', async () => {
  const s = await start({ demo: true });
  const call = s.visitor();
  await call('POST', '/api/demo', { role: 'office' });
  const campus = s.db.prepare('select id from campus').get().id;
  const g = gate(s.db, campus, ROOM);
  const fill = (work) => { for (let i = 1; i <= 2100; i++) work(i); };
  const car = (i) => ({ plate: `UP01AA${i}`, kind: 'four', owner: 'A', belongs: 'college' });
  assert.throws(() => fill((i) => g.saveVehicle(car(i), false)), /full/);
  assert.throws(() => fill(() => g.addService({ plate: 'UP01AA1', work: 'x', dueOn: '2027-01-01' })), /full/);
  assert.throws(() => fill(() => { g.enter(guest('UP01BB1'), 'x'); g.leave({ plate: 'UP01BB1' }, 'x'); }), /full/);
  assert.equal((await call('GET', '/api/vehicles')).body.length, ROOM.vehicle);
  let last;
  for (let i = 0; i < 610; i++) last = await call('GET', '/api/me');
  assert.equal(last.status, 429);
});

test('changing the role twice at once stays on the same campus', async () => {
  const s = await start({ demo: true });
  const call = s.visitor();
  await call('POST', '/api/demo', { role: 'guard' });
  await Promise.all([call('POST', '/api/demo', { role: 'office' }), call('POST', '/api/demo', { role: 'office' })]);
  assert.equal(s.db.prepare('select count(*) n from campus').get().n, 1);
  assert.equal((await call('GET', '/api/me')).body.me.role, 'office');
});

test('the real server starts with its settings, and the first person can sign in', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'phatak-'));
  const env = { ...process.env, PHATAK_DB: join(folder, 'test.db'), PORT: '0' };
  const run = (file, extra, input) => {
    const child = spawn(process.execPath, [file], { env: { ...env, ...extra } });
    child.text = '';
    for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { child.text += d; });
    child.stdin.end(input);
    return child;
  };
  for (const wrong of ['abc', '', '-5', '1e9']) {
    const child = run('server/index.js', { PLACES_CARS: wrong });
    assert.equal((await once(child, 'close'))[0], 1);
    assert.match(child.text, /PLACES_CARS/);
  }
  const server = run('server/index.js', { PLACES_CARS: '3', PLACES_BUSES: '0', PORT: '3977' });
  while (!server.text.includes('is on')) await once(server.stdout, 'data');
  const added = run('server/add-user.js', {}, 'गीता\noffice\na long password\n');
  assert.equal((await once(added, 'close'))[0], 0, added.text);
  const post = (path, body, headers) => fetch(`http://127.0.0.1:3977/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const res = await post('signin', { name: 'गीता', password: 'a long password' });
  assert.equal(res.status, 200);
  const parking = await (await fetch('http://127.0.0.1:3977/api/parking', { headers: { Cookie: res.headers.get('set-cookie').split(';')[0] } })).json();
  assert.deepEqual([parking.length, parking[2].label], [123, 'C3']);
  server.kill();
  await once(server, 'close');
  rmSync(folder, { recursive: true, force: true });
});

test('one campus cannot reach into another', async () => {
  const { db } = await start({ demo: true });
  const make = () => Number(db.prepare('insert into campus (used_at) values (0)').run().lastInsertRowid);
  const [a, b] = [make(), make()];
  for (const c of [a, b]) addSlots(db, c, { four: 1 });
  gate(db, a).enter(guest('CG10AA0001'), 'x');
  assert.equal(gate(db, b).look('CG10AA0001').inside, undefined);
  assert.throws(() => gate(db, b).leave({ plate: 'CG10AA0001' }, 'x'), /not inside/);
  assert.equal(gate(db, b).register({}).length, 0);
  assert.equal(gate(db, b).enter(guest('CG10AA0001'), 'x').slot, 'C1');
});
