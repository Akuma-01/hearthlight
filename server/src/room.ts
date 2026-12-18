import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { CONFIG } from '../../shared/src/config';
import type { ClientMsg, ServerMsg } from '../../shared/src/protocol';
import type { Director } from './director';
import { metrics } from './metrics';
import { BOT_NAMES, BotDriver } from './sim/bots';
import { Game } from './sim/game';
import type { Store } from './store';

export interface Seat {
	id: string;
	name: string;
	tokenHash: string;
	socket: WebSocket | null;
	ready: boolean;
	goneAt: number | null;
}

const SEAT_HOLD_MS = 30_000;
const EMPTY_ROOM_MS = 60_000;

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export class Room {
	seats = new Map<string, Seat>();
	hostId = '';
	botCount = 0;
	game: Game | null = null;
	bots: BotDriver | null = null;
	emptySince: number | null = null;
	private tickCount = 0;
	private recap: Extract<ServerMsg, { t: 'ended' }> | null = null;

	constructor(readonly code: string, private director: Director, private store: Store, readonly solo: boolean) { }

	get humans(): number { return this.seats.size; }
	get full(): boolean { return this.seats.size + this.botCount >= CONFIG.maxPlayers; }

	addSeat(name: string, socket: WebSocket): { seat: Seat; token: string } {
		const token = randomBytes(18).toString('base64url');
		const seat: Seat = { id: randomUUID().slice(0, 8), name, tokenHash: hashToken(token), socket, ready: false, goneAt: null };
		this.seats.set(seat.id, seat);
		if (!this.hostId) this.hostId = seat.id;
		if (this.game?.running) this.game.addPlayer(seat.id, name);
		this.emptySince = null;
		return { seat, token };
	}

	reattach(token: string, socket: WebSocket): Seat | null {
		const h = hashToken(token);
		for (const seat of this.seats.values()) {
			if (seat.tokenHash === h) {
				seat.socket?.close(4000, 'replaced');
				seat.socket = socket;
				seat.goneAt = null;
				this.game?.setConnected(seat.id, true);
				this.emptySince = null;
				return seat;
			}
		}
		return null;
	}

	detach(seatId: string, socket: WebSocket): void {
		const seat = this.seats.get(seatId);
		if (!seat || seat.socket !== socket) return;
		seat.socket = null;
		seat.goneAt = performance.now();
		seat.ready = false;
		this.game?.setConnected(seatId, false);
		if (!this.game) this.broadcastLobby();
	}

	resume(seat: Seat): void {
		if (!this.game) {
			this.broadcastLobby();
			return;
		}
		this.send(seat, this.lobbyMsg());
		this.send(seat, { t: 'started', seed: this.game.seed });
		this.send(seat, this.game.snapshotFor(seat.id));
		if (this.game.phase === 'lull' && this.game.lastDirector) this.send(seat, { t: 'director', ...this.game.lastDirector });
		if (this.recap) this.send(seat, this.recap);
	}

	handle(seatId: string, msg: ClientMsg): void {
		const g = this.game;
		switch (msg.t) {
			case 'ready': {
				const seat = this.seats.get(seatId);
				if (!seat || g?.running) return;
				seat.ready = msg.ready;
				this.broadcastLobby();
				this.maybeStart();
				return;
			}
			case 'bots':
				if (seatId !== this.hostId || g?.running) return;
				this.botCount = Math.max(0, Math.min(msg.count, CONFIG.maxPlayers - this.seats.size));
				this.broadcastLobby();
				return;
			case 'input': g?.queueInput(seatId, { seq: msg.seq, dx: msg.dx, dy: msg.dy, act: msg.act, dig: msg.dig }); return;
			case 'use': g?.use(seatId, msg.slot); return;
			case 'drop': g?.drop(seatId, msg.slot); return;
			case 'warm': g?.shareWarmth(seatId, msg.to); return;
			case 'bell': g?.ring(seatId); return;
			case 'guide': g?.guide(seatId, msg.call); return;
			case 'pulse': g?.pulse(seatId, msg.angle); return;
			case 'mark': g?.mark(seatId, msg.kind); return;
			case 'rematch':
				if (!g || g.running) return;
				this.game = null;
				this.recap = null;
				for (const s of this.seats.values()) s.ready = false;
				this.broadcastLobby();
				if (this.solo) { const s = this.seats.get(seatId); if (s) { s.ready = true; this.maybeStart(); } }
				return;
			case 'dev':
				if (g?.running) g.devCommand(seatId, msg.cmd, msg.value);
				return;
			default:
				return;
		}
	}

	maybeStart(): void {
		if (this.game?.running) return;
		const seats = [...this.seats.values()].filter((s) => s.socket);
		if (seats.length === 0 || !seats.every((s) => s.ready)) return;
		const seed = (Math.random() * 2 ** 31) | 0;
		const game = new Game({ seed });
		this.bots = new BotDriver(game);
		for (const s of this.seats.values()) {
			const player = game.addPlayer(s.id, s.name);
			player.connected = !!s.socket;
		}
		for (let i = 0; i < this.botCount; i++) {
			const p = game.addPlayer(`bot${i}`, BOT_NAMES[i], true);
			this.bots.register(p, i);
		}
		game.onDirectorNeeded = (input) => {
			this.director.choose(input).then((choice) => {
				if (this.game === game && game.wave === input.wave) game.applyDirector(choice);
			}).catch(() => undefined);
		};
		this.game = game;
		this.recap = null;
		this.tickCount = 0;
		game.start();
		this.broadcast({ t: 'started', seed });
	}

	tick(dt: number): void {
		this.expireSeats();
		const g = this.game;
		if (!g || !g.running) return;
		this.bots?.tick(dt);
		g.tick(dt);
		this.tickCount++;
		for (const e of g.events) {
			this.broadcast({ t: 'event', e });
			if (e.kind === 'phase' && e.phase === 'lull' && g.lastDirector) {
				this.broadcast({ t: 'director', ...g.lastDirector });
			}
		}
		g.events.length = 0;
		if (this.tickCount % (CONFIG.tickHz / CONFIG.snapshotHz) === 0 || !g.running) {
			for (const s of this.seats.values()) if (s.socket) this.send(s, g.snapshotFor(s.id));
		}
		if (!g.running && !this.recap) this.finish(g);
	}

	private finish(g: Game): void {
		const stats = [...g.players.values()].map((p) => p.stats);
		const result = g.result!;
		this.recap = { t: 'ended', result: result.result, cause: result.cause, moments: g.log.moments(), stats, lowestFuel: Math.round(g.lowestFuel), wavesSurvived: g.wavesSurvived(), duration: Math.round(g.elapsed) };
		this.broadcast(this.recap);
		metrics.count(result.result === 'won' ? 'MatchWon' : 'MatchLost');
		this.store.saveRun({
			id: randomUUID(),
			result: result.result,
			wavesSurvived: g.wavesSurvived(),
			duration: Math.round(g.elapsed),
			teamSize: g.teamSize,
			bots: this.botCount,
			modifiers: g.modifierHistory,
			lowestFuel: Math.round(g.lowestFuel),
			playerStats: stats.map(({ id, name, ...rest }) => rest),
			endedAt: new Date().toISOString(),
		}).catch((e) => console.error(JSON.stringify({ msg: 'save_run_failed', err: (e as Error).name })));
	}

	private expireSeats(): void {
		const now = performance.now();
		for (const s of [...this.seats.values()]) {
			if (s.goneAt !== null && now - s.goneAt >= SEAT_HOLD_MS) {
				this.seats.delete(s.id);
				this.game?.removePlayer(s.id);
				if (this.hostId === s.id) this.hostId = this.seats.keys().next().value ?? '';
				this.broadcastLobby();
				this.maybeStart();
			}
		}
		const anyone = [...this.seats.values()].some((s) => s.socket);
		if (anyone) this.emptySince = null;
		else if (this.emptySince === null) this.emptySince = now;
	}

	get abandoned(): boolean {
		return this.emptySince !== null && performance.now() - this.emptySince > EMPTY_ROOM_MS;
	}

	lobbyMsg(): ServerMsg {
		const players = [...this.seats.values()].map((s) => ({ id: s.id, n: s.name, ready: s.ready, b: false, on: !!s.socket }));
		for (let i = 0; i < this.botCount; i++) players.push({ id: `bot${i}`, n: BOT_NAMES[i], ready: true, b: true, on: true });
		return { t: 'lobby', code: this.code, hostId: this.hostId, bots: this.botCount, players };
	}

	broadcastLobby(): void { this.broadcast(this.lobbyMsg()); }

	broadcast(msg: ServerMsg): void {
		const data = JSON.stringify(msg);
		for (const s of this.seats.values()) if (s.socket && s.socket.readyState === 1) s.socket.send(data);
	}

	send(seat: Seat, msg: ServerMsg): void {
		if (seat.socket && seat.socket.readyState === 1) seat.socket.send(JSON.stringify(msg));
	}
}
