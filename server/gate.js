import { day, isDay, together } from './db.js';
import { readPlate } from './plate.js';

/** Something the person at the screen can understand and act on. */
export class Problem extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const KINDS = ['two', 'four', 'bus'];
const KIND_NAMES = { two: 'two-wheeler', four: 'car', bus: 'bus' };

function plateOf(text) {
  const plate = readPlate(text);
  if (!plate) throw new Problem(400, 'This is not a number plate. It looks like CG 10 AB 1234 or 22 BH 1234 AA.');
  return plate;
}

function textOf(value, name, most = 60) {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text || text.length > most) throw new Problem(400, `${name} needs 1 to ${most} characters.`);
  return text;
}

function oneOf(value, all, name) {
  if (!all.includes(value)) throw new Problem(400, `${name} has to be one of: ${all.join(', ')}.`);
  return value;
}

function dayOf(value, name) {
  if (typeof value !== 'string' || !isDay(value)) throw new Problem(400, `${name} has to be a date.`);
  return value;
}

/** Everything that happens on one campus. `most` limits how much a demo campus can hold. */
export function gate(db, campus, most = {}) {
  const one = (sql, ...values) => db.prepare(sql).get(campus, ...values);
  const all = (sql, ...values) => db.prepare(sql).all(campus, ...values);
  const run = (sql, ...values) => db.prepare(sql).run(campus, ...values);

  function room(table) {
    if (most[table] && one(`select count(*) as n from ${table} where campus = ?`).n >= most[table]) {
      throw new Problem(409, 'This demo campus is full. Press “Start over” for a fresh one.');
    }
  }

  const inside = (plate) => one(`select v.*, s.label from visit v left join slot s on s.id = v.slot
    where v.campus = ? and v.plate = ? and v.out_at is null`, plate);
  const registered = (plate) => one('select * from vehicle where campus = ? and plate = ?', plate);

  /** Why a registered vehicle should not pass, or null. */
  function stop(vehicle) {
    if (vehicle?.blocked) return `Blocked: ${vehicle.blocked}`;
    if (vehicle?.permit_until && vehicle.permit_until < day()) return `The permit ended on ${vehicle.permit_until}.`;
    return null;
  }

  function look(text) {
    const plate = plateOf(text);
    const vehicle = registered(plate);
    const now = inside(plate);
    return {
      plate,
      vehicle: vehicle && { kind: vehicle.kind, owner: vehicle.owner, belongs: vehicle.belongs, permitUntil: vehicle.permit_until },
      stop: stop(vehicle),
      inside: now && { since: now.in_at, slot: now.label, visitor: now.visitor },
    };
  }

  function enter({ plate: text, kind, visitor, purpose, anyway }, by) {
    const plate = plateOf(text);
    return together(db, () => {
      if (inside(plate)) throw new Problem(409, `${plate} is already inside.`, 'inside');
      const vehicle = registered(plate);
      const reason = stop(vehicle);
      // A blocked vehicle stays out. With an ended permit the guard may decide, and the register keeps a note of it.
      if (reason && (vehicle.blocked || anyway !== true)) throw new Problem(403, reason, vehicle.blocked ? 'blocked' : 'permit');
      const wanted = vehicle?.kind ?? oneOf(kind, KINDS, 'The kind');
      const guest = vehicle ? null : textOf(visitor, 'The visitor\'s name');
      const why = vehicle ? (reason ? 'Let in with an ended permit' : null) : textOf(purpose, 'The purpose');
      room('visit');
      const slot = one(`select id, label from slot where campus = ? and kind = ?
        and id not in (select slot from visit where out_at is null and slot is not null) order by id limit 1`, wanted);
      if (!slot) throw new Problem(409, `There is no free place for a ${KIND_NAMES[wanted]}.`, 'full');
      run(`insert into visit (campus, plate, kind, slot, owner, visitor, purpose, in_at, in_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        plate, wanted, slot.id, vehicle?.owner ?? null, guest, why, Date.now(), by);
      return { plate, slot: slot.label };
    });
  }

  function leave({ plate: text }, by) {
    const plate = plateOf(text);
    return together(db, () => {
      const now = inside(plate);
      if (!now) throw new Problem(409, `${plate} is not inside.`, 'outside');
      const out = Math.max(Date.now(), now.in_at); // the clock may have been set back
      db.prepare('update visit set out_at = ?, out_by = ? where id = ?').run(out, by, now.id);
      return { plate, slot: now.label, minutes: Math.floor((out - now.in_at) / 60_000) };
    });
  }

  function parking() {
    return all(`select s.label, s.kind, v.plate, v.in_at as since, coalesce(v.visitor, v.owner) as who, v.visitor is not null as guest
      from slot s left join visit v on v.slot = s.id and v.out_at is null
      where s.campus = ? order by s.id`);
  }

  /** Newest first. `before` is the last ID of the page before. */
  function register({ from, to, plate, before }, count = 50) {
    const first = from ? Date.parse(`${dayOf(from, 'From')}T00:00:00+05:30`) : 0;
    const last = to ? Date.parse(`${dayOf(to, 'To')}T00:00:00+05:30`) + 86_400_000 : Number.MAX_SAFE_INTEGER;
    // "DL 1 C" finds DL01C4321, and "CG 10 AB 12" finds CG10AB0012 as well as CG10AB1234.
    const part = String(plate ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]{2})(\d)(?=[A-Z])/, '$10$2');
    const below = before === undefined ? Number.MAX_SAFE_INTEGER : Number(before);
    if (!Number.isSafeInteger(below)) throw new Problem(400, 'This page does not exist.');
    return all(`select v.id, v.plate, v.kind, coalesce(v.visitor, v.owner) as who, v.visitor is not null as guest, v.purpose, s.label as slot,
      v.in_at as inAt, v.out_at as outAt, v.in_by as inBy, v.out_by as outBy
      from visit v left join slot s on s.id = v.slot
      where v.campus = ? and v.in_at >= ? and v.in_at < ? and (instr(v.plate, ?) > 0 or v.plate = ?) and v.id < ? order by v.id desc limit ?`,
    first, last, part, readPlate(part) ?? '', below, count);
  }

  const vehicles = () => all(`select plate, kind, owner, belongs, permit_until as permitUntil, blocked, version from vehicle where campus = ? order by owner collate nocase, plate`);

  /** Adds a vehicle, or changes the one with this plate when `change` is set. */
  function saveVehicle(given, change) {
    const plate = plateOf(given.plate);
    const kind = oneOf(given.kind, KINDS, 'The kind');
    const owner = textOf(given.owner, 'The owner');
    const belongs = oneOf(given.belongs, ['student', 'staff', 'college'], 'Belongs to');
    const until = belongs === 'college' ? null : dayOf(given.permitUntil, 'The end of the permit');
    const blocked = given.blocked ? textOf(given.blocked, 'The reason for the block', 120) : null;
    return together(db, () => {
      const there = registered(plate);
      if (there && !change) throw new Problem(409, `${plate} is registered already.`, 'known');
      if (!there && change) throw new Problem(404, `${plate} is not registered.`);
      if (there && there.version !== given.version) throw new Problem(409, 'Somebody changed this vehicle meanwhile. Press “Cancel” to see it as it is now.', 'changed');
      if (!there) room('vehicle');
      if (there && there.kind !== kind && inside(plate)) throw new Problem(409, 'The kind cannot change while the vehicle is inside.');
      run(`insert into vehicle (campus, plate, kind, owner, belongs, permit_until, blocked) values (?, ?, ?, ?, ?, ?, ?)
        on conflict (campus, plate) do update set kind = excluded.kind, owner = excluded.owner, belongs = excluded.belongs,
        permit_until = excluded.permit_until, blocked = excluded.blocked, version = version + 1`, plate, kind, owner, belongs, until, blocked);
      return { plate };
    });
  }

  const services = () => all(`select id, plate, work, due_on as dueOn, done_on as doneOn from service where campus = ?
    order by done_on is not null, case when done_on is null then due_on end, done_on desc limit 200`);

  function addService(given) {
    const plate = plateOf(given.plate);
    const work = textOf(given.work, 'The work', 100);
    const due = dayOf(given.dueOn, 'The due date');
    if (registered(plate)?.belongs !== 'college') throw new Problem(409, 'Only the college\'s own vehicles are serviced here. Register it first.');
    room('service');
    run('insert into service (campus, plate, work, due_on) values (?, ?, ?, ?)', plate, work, due);
    return { plate };
  }

  function finishService(id) {
    const { changes } = run('update service set done_on = ?2 where campus = ?1 and id = ?3 and done_on is null', day(), Number(id) || 0);
    if (!changes) throw new Problem(404, 'This work is done already, or was never planned.');
    return { done: true };
  }

  return { look, enter, leave, parking, register, vehicles, saveVehicle, services, addService, finishService };
}

export function addSlots(db, campus, counts) {
  const add = db.prepare('insert into slot (campus, label, kind) values (?, ?, ?)');
  for (const [kind, letter] of [['four', 'C'], ['two', 'T'], ['bus', 'B']]) {
    for (let i = 1; i <= (counts[kind] ?? 0); i++) add.run(campus, `${letter}${i}`, kind);
  }
}
