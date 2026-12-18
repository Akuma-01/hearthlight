import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { Predictor } from '../client/src/sync';
import type { ServerMsg } from '../shared/src/protocol';
import { CONFIG } from '../shared/src/config';
import { buildWorld } from '../shared/src/world';

const PORT = 8090;
const players = Number(process.argv[2] ?? 3);
const oneWayMs = Number(process.argv[3] ?? 60);
const jitterMs = Number(process.argv[4] ?? 30);
const seconds = Number(process.argv[5] ?? 30);

const server = spawn(process.execPath, ['server/dist/server.mjs'], {
	env: { ...process.env, PORT: String(PORT), TABLE_NAME: '', BEDROCK_MODEL_ID: '', METRICS_NAMESPACE: '', ALLOWED_ORIGINS: '' },
	stdio: ['ignore', 'ignore', 'inherit'],
});
process.on('exit', () => server.kill());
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
	onMsg: (m: ServerMsg) => void = () => { };

	constructor(public name: string) {
		this.ws = new WebSocket(`ws://localhost:${PORT}/ws`, { headers: { origin: `http://localhost:${PORT}` } });
		this.ws.on('message', (d) => this.later('in', () => this.handle(JSON.parse(d.toString()))));
	}

	ready() { return new Promise((r) => this.ws.once('open', r)); }

	private later(dir: 'in' | 'out', fn: () => void): void {
		// A wall clock correction must not strand messages behind a future deadline.
		const now = performance.now();
		const at = Math.max(now + oneWayMs + Math.random() * jitterMs, dir === 'in' ? this.inClock : this.outClock);
		if (dir === 'in') this.inClock = at; else this.outClock = at;
		setTimeout(fn, at - now);
	}

	send(msg: object): void { this.later('out', () => this.ws.send(JSON.stringify(msg))); }

	private handle(m: ServerMsg): void {
		if (m.t === 'welcome') { this.id = m.playerId; this.code = m.code; }
		if (m.t === 'started') this.predictor = new Predictor(buildWorld(m.seed));
		if (m.t === 'snapshot' && this.predictor) {
			this.snaps++;
			const me = m.players.find((p) => p.id === this.id);
			if (me) {
				const bx = this.predictor.me.x;
				const by = this.predictor.me.y;
				this.predictor.reconcile(m, me);
				this.corrections.push(Math.hypot(bx - this.predictor.me.x, by - this.predictor.me.y));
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
if (!clients.every((c) => c.predictor?.initialised)) throw new Error('Match did not start for every client');

// Exclude the lobby, initial spawn and warm-up snapshots from the measurement.
for (const c of clients) {
	c.snaps = 0;
	c.corrections.length = 0;
}
const started = performance.now();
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
}, 1000 / CONFIG.tickHz);
await new Promise((r) => setTimeout(r, seconds * 1000));
clearInterval(timer);
const elapsed = (performance.now() - started) / 1000;

const pct = (list: number[], q: number) => { const s = [...list].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * q)] ?? 0; };
console.log(`players=${players} oneWay=${oneWayMs}–${oneWayMs + jitterMs}ms over ${elapsed.toFixed(1)}s`);
for (const c of clients) {
	if (!c.corrections.length) throw new Error(`No samples for ${c.name}`);
	console.log(`  ${c.name}: snapshots ${(c.snaps / elapsed).toFixed(1)}/s, correction p50 ${pct(c.corrections, 0.5).toFixed(2)} p95 ${pct(c.corrections, 0.95).toFixed(2)} max ${pct(c.corrections, 1).toFixed(2)} units, pending ${c.predictor!.pending.length}`);
}
for (const c of clients) c.ws.close();
server.kill();
