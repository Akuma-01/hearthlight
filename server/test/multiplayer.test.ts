import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { Predictor } from '../../client/src/sync';
import { CONFIG } from '../../shared/src/config';
import { Director } from '../src/director';
import { Room } from '../src/room';
import { MemoryStore } from '../src/store';

const dt = 1 / CONFIG.tickHz;

function socket(): WebSocket {
	return { readyState: 1, send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
}

function startRoom() {
	const room = new Room('COLD', new Director(undefined), new MemoryStore(), false);
	const original = socket();
	const { seat, token } = room.addSeat('Runner', original);
	room.handle(seat.id, { t: 'ready', ready: true });
	const game = room.game!;
	const player = game.players.get(seat.id)!;
	return { room, game, player, original, token };
}

describe('multiplayer input', () => {
	it('accepts the first movement after a long-running seat reconnects', () => {
		const { room, game, player, original, token } = startRoom();
		player.slots[0] = 'coal';
		game.queueInput(player.id, { seq: 1200, dx: 0, dy: 0, act: false });
		room.tick(dt);
		room.detach(player.id, original);
		expect(room.reattach(token, socket())?.id).toBe(player.id);
		const predictor = new Predictor(game.world);
		const snapshot = game.snapshotFor(player.id);
		predictor.reconcile(snapshot, snapshot.players[0]);
		const input = predictor.local(1, 0, false);
		expect(input.seq).toBe(1201);
		game.queueInput(player.id, input);
		room.tick(dt);
		expect(player.x).toBeCloseTo(predictor.me.x);
		expect(player.slots[0]).toBe('coal');
		expect(player.ackSeq).toBe(input.seq);
	});

	it('keeps unacknowledged inputs in order when an older acknowledgement arrives', () => {
		const { game, player } = startRoom();
		const predictor = new Predictor(game.world);
		const first = game.snapshotFor(player.id);
		predictor.reconcile(first, first.players[0]);
		game.queueInput(player.id, predictor.local(1, 0, false));
		predictor.local(1, 0, false);
		game.tick(dt);
		const next = game.snapshotFor(player.id);
		predictor.reconcile(next, next.players[0]);
		expect(predictor.pending.map((input) => input.seq)).toEqual([2]);
		expect(predictor.local(0, 0, false).seq).toBe(3);
	});

	it('discards held and buffered controls when the socket goes away', () => {
		const { room, game, player, original, token } = startRoom();
		game.queueInput(player.id, { seq: 1, dx: 1, dy: 0, act: false });
		room.tick(dt);
		const x = player.x;
		player.slots[0] = 'wood';
		game.queueInput(player.id, { seq: 2, dx: 1, dy: 0, act: true });
		room.detach(player.id, original);
		room.tick(dt);
		expect(player.x).toBe(x);
		expect(player.slots[0]).toBe('wood');
		room.reattach(token, socket());
		room.tick(dt);
		expect(player.x).toBe(x);
		expect(player.ackSeq).toBe(1);
	});

	it('ignores repeated or older sequence numbers while inputs are still queued', () => {
		const { game, player } = startRoom();
		for (const seq of [10, 10, 8, 11]) game.queueInput(player.id, { seq, dx: 1, dy: 0, act: false });
		expect(player.inputs.map((input) => input.seq)).toEqual([10, 11]);
	});

	it('keeps a replacement socket active when the old connection closes late', () => {
		const { room, game, player, original, token } = startRoom();
		game.queueInput(player.id, { seq: 15, dx: -1, dy: 0, act: false });
		const replacement = socket();
		room.reattach(token, replacement);
		room.detach(player.id, original);
		expect(original.close).toHaveBeenCalledWith(4000, 'replaced');
		expect(room.seats.get(player.id)?.socket).toBe(replacement);
		expect(player.connected).toBe(true);
		expect(player.inputs).toHaveLength(0);
	});

	it('restores the cabin stage and original forecast on a mid-lull reconnect', () => {
		const { room, game, player, original, token } = startRoom();
		game.timeLeft = 0;
		room.tick(dt);
		game.timeLeft = 0;
		room.tick(dt);
		const forecast = game.lastDirector;
		expect(forecast).toBeTruthy();
		room.detach(player.id, original);
		const replacement = socket();
		room.resume(room.reattach(token, replacement)!);
		const messages = vi.mocked(replacement.send).mock.calls.map(([data]) => JSON.parse(String(data)));
		expect(messages.at(-2)).toMatchObject({ t: 'snapshot', wavesSurvived: 1, phase: 'lull' });
		expect(messages.at(-1)).toEqual({ t: 'director', ...forecast });
	});

	it('sends the final snapshot and recap when the match ended during a disconnect', () => {
		const { room, game, player, original, token } = startRoom();
		player.slots[0] = 'wood';
		game.use(player.id, 0);
		room.detach(player.id, original);
		game.fuel = 0;
		for (let i = 0; i < CONFIG.hearth.deadGrace * CONFIG.tickHz + 2; i++) room.tick(dt);
		const replacement = socket();
		room.resume(room.reattach(token, replacement)!);
		const messages = vi.mocked(replacement.send).mock.calls.map(([data]) => JSON.parse(String(data)));
		expect(messages.map((m) => m.t)).toEqual(['lobby', 'started', 'snapshot', 'ended']);
		expect(messages[2].phase).toBe('lost');
		expect(messages[3].result).toBe('lost');
		expect(messages[3].moments).toMatchObject([{ kind: 'stoke', by: player.id }]);
	});

	it('holds the seat for 30 seconds of elapsed time across wall clock corrections', () => {
		const { room, player, original } = startRoom();
		vi.useFakeTimers({ toFake: ['Date', 'performance'] });
		try {
			room.detach(player.id, original);
			vi.setSystemTime(Date.now() + 60_000);
			vi.advanceTimersByTime(29_900);
			room.tick(dt);
			expect(room.seats.has(player.id)).toBe(true);
			vi.advanceTimersByTime(200);
			room.tick(dt);
			expect(room.seats.has(player.id)).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});
