import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { Predictor } from '../client/src/sync';
import type { ServerMsg, Snapshot } from '../shared/src/protocol';
import { buildWorld } from '../shared/src/world';

const PORT = 8090;
const players = Number(process.argv[2] ?? 3);
const oneWayMs = Number(process.argv[3] ?? 60);
const jitterMs = Number(process.argv[4] ?? 30);
const seconds = Number(process.argv[5] ?? 30);

const server = spawn('node', ['server/dist/server.mjs'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

class LaggyClient {
	ws: WebSocket;
	outClock = 0;
	inClock = 0;
	predictor: Predictor | null = null;
	id = '';
	code = '';
	corrections: number[] = [];
	snaps = 0;
	started = false;
	onMsg: (m: ServerMsg) => void = () => { };

	constructor(public name: string) {
		this.ws = new WebSocket(`ws://localhost:${PORT}/ws`, { headers: { origin: `http://localhost:${PORT}` } });
		this.ws.on('message', (d) => this.later('in', () => this.handle(JSON.parse(d.toString()))));
	}

	ready() { return new Promise((r) => this.ws.once('open', r)); }

	private later(dir: 'in' | 'out', fn: () => void): void {
		const now = Date.now();
		const at = Math.max(now + oneWayMs + Math.random() * jitterMs, dir === 'in' ? this.inClock : this.outClock);
		if (dir === 'in') this.inClock = at; else this.outClock = at;
		setTimeout(fn, at - now);
	}

	send(msg: object): void { this.later('out', () => this.ws.send(JSON.stringify(msg))); }

	private handle(m: ServerMsg): void {
		if (m.t === 'welcome') { this.id = m.playerId; this.code = m.code; }
		if (m.t === 'started') { this.predictor = new Predictor(buildWorld(m.seed)); this.started = true; }
		if (m.t === 'snapshot' && this.predictor) {
			this.snaps++;
			const me = (m as Snapshot).players.find((p) => p.id === this.id);
			if (me) {
				const bx = this.predictor.me.x;
				const by = this.predictor.me.y;
				this.predictor.reconcile(m as Snapshot, me);
				if (this.snaps > 5) this.corrections.push(Math.hypot(bx - this.predictor.me.x, by - this.predictor.me.y));
			}
		}
		this.onMsg(m);
	}
}

const clients: LaggyClient[] = [];
for (let i = 0; i < players; i++) { const c = new LaggyClient(`Net${i}`); clients.push(c); await c.ready(); }
const host = clients[0];
host.send({ t: 'create', name: host.name });
await new Promise((r) => { host.onMsg = (m) => { if (m.t === 'welcome') r(null); }; });
for (const c of clients.slice(1)) c.send({ t: 'join', code: host.code, name: c.name });
await new Promise((r) => setTimeout(r, 600));
for (const c of clients) c.send({ t: 'ready', ready: true });
await new Promise((r) => setTimeout(r, 1200));
if (!clients.every((c) => c.started)) { console.log('FAIL: match did not start'); server.kill(); process.exit(1); }

let t = 0;
const timer = setInterval(() => {
	t++;
	clients.forEach((c, i) => {
		const a = t / 30 + i;
		const dx = Math.cos(a);
		const dy = Math.sin(a * 1.3);
		const input = c.predictor!.local(dx, dy, false);
		c.send({ t: 'input', seq: input.seq, dx, dy, act: false });
	});
}, 50);
await new Promise((r) => setTimeout(r, seconds * 1000));
clearInterval(timer);

const pct = (list: number[], q: number) => { const s = [...list].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * q)] ?? 0; };
console.log(`players=${players} oneWay=${oneWayMs}ms jitter=${jitterMs}ms over ${seconds}s`);
for (const c of clients) {
	console.log(`  ${c.name}: snapshots ${(c.snaps / seconds).toFixed(1)}/s, correction p50 ${pct(c.corrections, 0.5).toFixed(2)} p95 ${pct(c.corrections, 0.95).toFixed(2)} max ${pct(c.corrections, 1).toFixed(2)} units, pending ${c.predictor!.pending.length}`);
}
for (const c of clients) c.ws.close();
server.kill();
process.exit(0);
