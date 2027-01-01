import { DatabaseSync } from 'node:sqlite';

const TABLES = `
create table if not exists campus (id integer primary key, demo_key text unique, used_at integer not null);
create table if not exists person (
  id integer primary key, campus integer not null references campus on delete cascade,
  name text not null collate nocase, password text, role text not null check (role in ('guard', 'office')),
  unique (campus, name)
) strict;
create table if not exists session (
  token text primary key, person integer not null references person on delete cascade, ends_at integer not null
) strict;
create table if not exists vehicle (
  campus integer not null references campus on delete cascade, plate text not null,
  kind text not null check (kind in ('two', 'four', 'bus')), owner text not null,
  belongs text not null check (belongs in ('student', 'staff', 'college')),
  permit_until text, blocked text, -- why the gate should stop it
  version integer not null default 1,
  primary key (campus, plate)
) strict;
create table if not exists slot (
  id integer primary key, campus integer not null references campus on delete cascade,
  label text not null, kind text not null, unique (campus, label)
) strict;
create table if not exists visit (
  id integer primary key, campus integer not null references campus on delete cascade,
  plate text not null, kind text not null, slot integer references slot,
  owner text, -- of a registered vehicle, as it was on that day
  visitor text, purpose text, in_at integer not null, out_at integer, in_by text not null, out_by text
) strict;
-- The database itself refuses a vehicle that is inside twice, and two vehicles in one place.
create unique index if not exists inside_once on visit (campus, plate) where out_at is null;
create unique index if not exists one_per_slot on visit (slot) where out_at is null;
create index if not exists visit_slot on visit (slot);
create index if not exists visit_time on visit (campus, in_at);
create table if not exists service (
  id integer primary key, campus integer not null references campus on delete cascade,
  plate text not null, work text not null, due_on text not null, done_on text
) strict;
`;

export function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;');
  db.exec(TABLES);
  return db;
}

/** All or nothing. */
export function together(db, work) {
  db.exec('begin immediate');
  try {
    const result = work();
    db.exec('commit');
    return result;
  } catch (error) {
    db.exec('rollback');
    throw error;
  }
}

/** Today in India as 2027-01-31, whatever the server's own time zone is. */
export const day = (time = Date.now()) => new Date(time + 5.5 * 3600_000).toISOString().slice(0, 10);

/** A real calendar day: "2027-02-30" is not one. */
export const isDay = (text) => /^20\d\d-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().slice(0, 10) === text;
