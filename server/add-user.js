// Adds somebody who can sign in: npm run add-user
import { createInterface } from 'node:readline';
import { openDatabase } from './db.js';
import { addPerson } from './people.js';

const db = openDatabase(process.env.PHATAK_DB ?? 'phatak.db');
if (!db.prepare('select 1 from campus').get()) {
  console.error('Start the server once first, so that the campus exists.');
  process.exit(1);
}
const lines = createInterface({ input: process.stdin, output: process.stdout })[Symbol.asyncIterator]();
const ask = async (question) => {
  process.stdout.write(question);
  return (await lines.next()).value ?? '';
};
try {
  const name = await ask('Name: ');
  const role = (await ask('Role, guard or office: ')).trim();
  const password = await ask('Password, at least 10 characters (it will be visible): ');
  await addPerson(db, 1, { name, role, password });
  console.log(`${name.trim()} can sign in now.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
db.close();
process.stdin.destroy();
