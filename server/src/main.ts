import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { CONFIG } from '../../shared/src/config';
import { ClientMsg, type ServerMsg } from '../../shared/src/protocol';
import { Director } from './director';
import { metrics } from './metrics';
import type { Room, Seat } from './room';
import { RoomManager } from './rooms';
import { DynamoStore, MemoryStore, type Store } from './store';

const PORT = Number(process.env.PORT ?? 8080);
const REGION = process.env.AWS_REGION;
const STATIC_DIR = process.env.STATIC_DIR ?? resolve(process.cwd(), 'client/dist');
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const store: Store = process.env.TABLE_NAME ? new DynamoStore(process.env.TABLE_NAME, REGION) : new MemoryStore();
const director = new Director(process.env.BEDROCK_MODEL_ID || undefined, REGION);
const rooms = new RoomManager(director, store);
if (process.env.METRICS_NAMESPACE) metrics.enableCloudWatch(process.env.METRICS_NAMESPACE, REGION);

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
	const url = new URL(req.url ?? '/', 'http://x');
	let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
	if (path === '/' || !extname(path)) path = '/index.html';
	const file = join(STATIC_DIR, path);
	if (!file.startsWith(STATIC_DIR)) { res.writeHead(403).end(); return; }
	try {
		await stat(file);
		res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
		res.end(await readFile(file));
	} catch {
		res.writeHead(404).end('not found');
	}
}

const server = createServer(async (req, res) => {
	const url = req.url ?? '/';
	if (url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'); return; }
	if (url.startsWith('/api/runs')) {
		try {
			const [runs, totals] = await Promise.all([store.recentRuns(8), store.totals()]);
			res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ runs, totals }));
		} catch (err) {
			console.error(JSON.stringify({ msg: 'runs_failed', err: (err as Error).name }));
			res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ runs: [], totals: null }));
		}
		return;
	}
	await serveStatic(req, res);
});

// ---------- websocket gateway ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const joinAttempts = new Map<string, number[]>();

function clientIp(req: IncomingMessage): string {
	const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
	return fwd[fwd.length - 1] ?? req.socket.remoteAddress ?? 'unknown';
}

function originOk(req: IncomingMessage): boolean {
	const origin = req.headers.origin;
	if (!origin) return false;
	if (ALLOWED_ORIGINS.length === 0) return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || origin === `http://${req.headers.host}`;
	return ALLOWED_ORIGINS.includes(origin);
}

function allowJoin(ip: string): boolean {
	const now = Date.now();
	const list = (joinAttempts.get(ip) ?? []).filter((t) => now - t < 60_000);
	list.push(now);
	joinAttempts.set(ip, list);
	return list.length <= 12;
}

server.on('upgrade', (req, socket, head) => {
	if (!req.url?.startsWith('/ws') || !originOk(req)) {
		socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
		socket.destroy();
		return;
	}
	wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, clientIp(req)));
});

function send(ws: WebSocket, msg: ServerMsg): void {
	if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function onConnection(ws: WebSocket, ip: string): void {
	let room: Room | null = null;
	let seat: Seat | null = null;
	let tokens = 40;
	let last = Date.now();
	let alive = true;
	ws.on('pong', () => { alive = true; });
	const heartbeat = setInterval(() => {
		if (!alive) { ws.terminate(); return; }
		alive = false;
		ws.ping();
	}, 10_000);

	ws.on('message', async (raw, isBinary) => {
		const now = Date.now();
		tokens = Math.min(40, tokens + ((now - last) / 1000) * 30);
		last = now;
		if (tokens < 1) { metrics.count('RateLimited'); return; }
		tokens -= 1;
		metrics.count('Messages');
		if (isBinary) return;
		let parsed: ClientMsg;
		try {
			const result = ClientMsg.safeParse(JSON.parse(raw.toString()));
			if (!result.success) { metrics.count('BadMessages'); return; }
			parsed = result.data;
		} catch {
			metrics.count('BadMessages');
			return;
		}

		if (parsed.t === 'ping') { send(ws, { t: 'pong', ts: parsed.ts }); return; }

		if (parsed.t === 'create' || parsed.t === 'join') {
			if (seat) return;
			if (!allowJoin(ip)) { send(ws, { t: 'error', code: 'slow_down', message: 'Too many attempts. Wait a minute and try again.' }); return; }
			try {
				if (parsed.t === 'create') {
					room = await rooms.create(!!parsed.solo);
					room.botCount = Math.min(parsed.bots ?? 0, CONFIG.maxPlayers - 1);
				} else {
					room = rooms.get(parsed.code) ?? null;
					if (!room) { send(ws, { t: 'error', code: 'no_room', message: 'No cabin with that code. Check the letters.' }); return; }
					if (parsed.token) {
						const back = room.reattach(parsed.token, ws);
						if (back) {
							seat = back;
							metrics.count('Reconnects');
							send(ws, { t: 'welcome', playerId: seat.id, token: parsed.token, code: room.code, solo: room.solo });
							send(ws, room.lobbyMsg());
							if (room.game) { send(ws, { t: 'started', seed: room.game.seed }); send(ws, room.game.snapshotFor(seat.id)); }
							return;
						}
					}
					if (room.full) { send(ws, { t: 'error', code: 'full', message: 'That cabin is full.' }); room = null; return; }
				}
				const added = room.addSeat(parsed.name, ws);
				seat = added.seat;
				send(ws, { t: 'welcome', playerId: seat.id, token: added.token, code: room.code, solo: room.solo });
				room.broadcastLobby();
				if (room.game?.running) send(ws, { t: 'started', seed: room.game.seed });
				if (room.solo) { seat.ready = true; room.maybeStart(); }
			} catch (err) {
				console.error(JSON.stringify({ msg: 'join_failed', err: (err as Error).name }));
				send(ws, { t: 'error', code: 'server', message: 'Could not reach the cabin registry. Try again.' });
				room = null;
			}
			return;
		}
		if (parsed.t === 'dev' && process.env.DEV_TOOLS !== '1') return;
		if (room && seat) room.handle(seat.id, parsed);
	});

	ws.on('close', () => {
		clearInterval(heartbeat);
		if (room && seat) room.detach(seat.id, ws);
	});
}

// ---------- fixed-step loop ----------

const DT = 1 / CONFIG.tickHz;
let next = performance.now();
function loop(): void {
	const start = performance.now();
	rooms.tick(DT);
	metrics.observe('TickMs', performance.now() - start);
	next += DT * 1000;
	const now = performance.now();
	if (now - next > 1000) next = now;
	setTimeout(loop, Math.max(0, next - now));
}
loop();

metrics.gauge('ActiveRooms', () => rooms.rooms.size);
metrics.gauge('ConnectedPlayers', () => rooms.playerCount);
setInterval(() => { metrics.flush().catch(() => undefined); }, 60_000);

server.listen(PORT, () => console.log(JSON.stringify({ msg: 'listening', port: PORT, store: store.constructor.name, director: process.env.BEDROCK_MODEL_ID ? 'bedrock' : 'rules' })));
