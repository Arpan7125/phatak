# Phatak

A gate and parking register for a college campus.
*Phatak* (फाटक) is the Hindi word for a gate.

![The gate screen: a large number plate, a closed barrier, and the reason why the scooter is blocked](docs/screenshot.png)

> Rebuilt in January 2027 with AI help (Claude). My coursework from September 2025, [lab08](https://github.com/Arpan7125/lab08), is a small Express server with a vehicle list, parking places and gate entries in a JSON file. Phatak is new code for the same idea, and adds the sign-in, permits and servicing that lab08 never had.

## Try it

**Live demo:** https://phatak-demo.onrender.com (the first load can take a minute, because the free server sleeps when nobody uses it)

The demo needs Node.js 24 and gives every visitor a made-up campus:

```
npm install
npm run demo
```

Open http://localhost:3000, stand at the gate, and press one of the samples.

## What it does

- **At the gate:** type a number plate. Spaces, dashes and missing zeros don't matter. Phatak says whose vehicle it is, finds it a free place, and keeps the time.
- **Visitors** come in with a name and a purpose.
- **Permits:** an ended permit is pointed out. The guard may still let the vehicle in, and the register keeps a note. A blocked vehicle stays out.
- **In the office:** the register with a search and a spreadsheet download, the vehicles and their permits, and the servicing of the college's own vehicles.

Two gates can work at the same time. The database itself refuses a vehicle that is inside twice and two vehicles in one place.

## Run it for a real campus

```
npm start
npm run add-user
```

Run the second command in another window to add the first person, with the role `office` or `guard`. Everything is kept in the file `phatak.db`. Copy it with `sqlite3 phatak.db ".backup copy.db"`.

| Setting | Meaning | If not set |
| --- | --- | --- |
| `PLACES_CARS`, `PLACES_TWO_WHEELERS`, `PLACES_BUSES` | Parking places, used at the first start | 40, 120, 4 |
| `PHATAK_DB` | The database file | `phatak.db` |
| `PORT`, `HOST` | Where it listens | 3000, 127.0.0.1 (only this computer) |
| `HTTPS=yes` | Visitors come over HTTPS | no |
| `TRUST_PROXY_HOPS` | Proxies in front of it | 0 |

Use HTTPS when other computers can reach it, because people type passwords.

## What it does not do

- It doesn't read plates with a camera, and it doesn't move a real barrier.
- It doesn't check plates with the transport department. It knows state plates and the BH series, but not temporary, vintage, diplomatic or army plates.
- Vehicles are not tracked while they are on the campus.
- The parking places are counted once, at the first start. There is no screen to change them, to remove people or to change a password.

## Tests

`npm test` uses the server over HTTP, and also starts it the way you would, with its settings and the first person. The [GitHub checks](.github/workflows/ci.yml) also kill the server while a vehicle is inside and look whether it is still in the register.
