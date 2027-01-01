import { createApp } from './app.js';
import { openDatabase } from './db.js';
import { addSlots } from './gate.js';

const demo = process.argv.includes('--demo');
const db = openDatabase(demo ? ':memory:' : process.env.PHATAK_DB ?? 'phatak.db');
if (!demo && !db.prepare('select 1 from campus').get()) {
  db.prepare('insert into campus (id, used_at) values (1, ?)').run(Date.now());
  const count = (name, usual) => Number(process.env[name] ?? usual);
  addSlots(db, 1, { four: count('PLACES_CARS', 40), two: count('PLACES_TWO_WHEELERS', 120), bus: count('PLACES_BUSES', 4) });
}
if (!demo && !db.prepare('select 1 from person').get()) console.log('Nobody can sign in yet. Run: npm run add-user');

const port = Number(process.env.PORT ?? 3000);
const app = createApp(db, { demo, hops: Number(process.env.TRUST_PROXY_HOPS ?? 0), secure: process.env.HTTPS === 'yes' });
const server = app.listen(port, process.env.HOST ?? (demo ? '0.0.0.0' : '127.0.0.1'), (error) => {
  if (error) {
    console.error(`Could not start: ${error.message}`);
    process.exit(1);
  }
  console.log(`Phatak${demo ? ' demo' : ''} is on http://localhost:${port}`);
});
const sweeper = demo && setInterval(app.locals.sweep, 60_000);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    clearInterval(sweeper);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 5000).unref();
  });
}
