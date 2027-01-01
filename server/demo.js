import { randomBytes } from 'node:crypto';
import { day, together } from './db.js';
import { addSlots, Problem } from './gate.js';

const DAY = 86_400_000;
const IDLE = 60 * 60_000;
const MOST = 300;
const PER_MINUTE = 10;

// Made up. The series ZZ keeps them away from plates that people really have.
const VEHICLES = [
  ['CG10ZZ0101', 'four', 'Dr. Meera Nair', 'staff', 200, null, 190],
  ['CG10ZZ0102', 'four', 'Prof. Anil Sahu', 'staff', 90, null, 245],
  ['CG04ZZ0230', 'four', 'Kavita Rao', 'staff', -12, null, null],
  ['CG10ZZ0417', 'two', 'Rohan Verma', 'student', 150, null, 95],
  ['CG10ZZ0418', 'two', 'Priya Das', 'student', 150, null, 60],
  ['CG12ZZ0555', 'two', 'Imran Sheikh', 'student', 20, null, 130],
  ['CG10ZZ0666', 'two', 'Sunil Kumar', 'student', 150, 'Speeding on campus twice, see the office', null],
  ['CG10ZZ0777', 'two', 'Neha Tiwari', 'student', 150, null, null],
  ['CG10ZZ9001', 'bus', 'College bus 1', 'college', null, null, 300],
  ['CG10ZZ9002', 'bus', 'College bus 2', 'college', null, null, null],
  ['CG10ZZ9003', 'four', 'Ambulance', 'college', null, null, 400],
];
const SERVICES = [['CG10ZZ9001', 'Change the engine oil', -4], ['CG10ZZ9003', 'Renew the insurance', 9], ['CG10ZZ9002', 'Check the brakes', 30]];

/** Every visitor gets a campus of their own. It is removed an hour after they leave. */
export function demo(db) {
  const opened = new Map();

  function open(address) {
    const now = Date.now();
    const times = (opened.get(address) ?? []).filter((t) => t > now - 60_000);
    if (times.length >= PER_MINUTE) throw new Problem(429, 'That was a lot of new campuses. Wait a minute, then try again.');
    sweep();
    if (db.prepare('select count(*) as n from campus').get().n >= MOST) throw new Problem(503, 'The demo is full right now. Try again in a few minutes.');
    opened.set(address, [...times, now]);
    return together(db, () => {
      const campus = Number(db.prepare('insert into campus (demo_key, used_at) values (?, ?)').run(randomBytes(12).toString('hex'), now).lastInsertRowid);
      const person = db.prepare('insert into person (campus, name, role) values (?, ?, ?)');
      const guard = Number(person.run(campus, 'Gate guard', 'guard').lastInsertRowid);
      const office = Number(person.run(campus, 'Transport office', 'office').lastInsertRowid);
      addSlots(db, campus, { four: 10, two: 14, bus: 2 });
      const vehicle = db.prepare('insert into vehicle (campus, plate, kind, owner, belongs, permit_until, blocked) values (?, ?, ?, ?, ?, ?, ?)');
      const visit = db.prepare(`insert into visit (campus, plate, kind, slot, visitor, purpose, in_at, out_at, in_by, out_by) values (?, ?, ?, ?, ?, ?, ?, ?, 'Gate guard', ?)`);
      const slots = Object.groupBy(db.prepare('select id, kind from slot where campus = ? order by id').all(campus), (s) => s.kind);
      const past = [];
      for (const [plate, kind, owner, belongs, permit, blocked, minutes] of VEHICLES) {
        vehicle.run(campus, plate, kind, owner, belongs, permit === null ? null : day(now + permit * DAY), blocked);
        past.push([plate, kind, slots[kind][0].id, null, null, now - DAY - (minutes ?? 120) * 60_000, now - DAY, 'Gate guard']);
        if (minutes) past.push([plate, kind, slots[kind].shift().id, null, null, now - minutes * 60_000, null, null]);
      }
      past.push(['MH12ZZ4410', 'four', slots.four.shift().id, 'Vikram Joshi', 'Campus interviews', now - 35 * 60_000, null, null]);
      for (const row of past.sort((a, b) => a[5] - b[5])) visit.run(campus, ...row);
      const service = db.prepare('insert into service (campus, plate, work, due_on) values (?, ?, ?, ?)');
      for (const [plate, work, days] of SERVICES) service.run(campus, plate, work, day(now + days * DAY));
      return { campus, guard, office };
    });
  }

  function sweep() {
    const now = Date.now();
    db.prepare('delete from visit where campus in (select id from campus where demo_key is not null and used_at < ?)').run(now - IDLE);
    db.prepare('delete from campus where demo_key is not null and used_at < ?').run(now - IDLE);
    for (const [address, times] of opened) if (times.at(-1) < now - 60_000) opened.delete(address);
  }

  return { open, sweep };
}
