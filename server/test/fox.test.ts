import { describe, expect, it } from 'vitest';
import { CONFIG } from '../../shared/src/config';
import { buildWorld, isBlocked } from '../../shared/src/world';
import { cacheSpot } from '../src/sim/fox';
import { Game, type SimPlayer } from '../src/sim/game';

const dt = 1 / CONFIG.tickHz;
function place(p: SimPlayer, point: { x: number; y: number }) {
	p.x = point.x;
	p.y = point.y;
}

function setup() {
	const game = new Game({ seed: 42 });
	const a = game.addPlayer('a', 'Rowan'), b = game.addPlayer('b', 'Fern');
	game.start();
	const fox = () => game.snapshotFor(a.id).fox!;
	const cache = () => {
		const view = fox();
		if (view.state !== 'home') throw new Error('Pip is still outside');
		return view.cache;
	};
	function advance() {
		game.timeLeft = 0;
		game.tick(dt);
	}
	function dig(ticks: number, ...helpers: SimPlayer[]) {
		for (let i = 0; i < ticks; i++) {
			for (const p of helpers) game.queueInput(p.id, { seq: game.tickNo + 1, dx: 0, dy: 0, act: false, dig: true });
			game.tick(dt);
		}
	}
	function rescue() {
		place(a, fox());
		game.shareWarmth(a.id, 'pip');
		place(a, game.world.hearth);
		game.tick(dt);
	}
	advance();
	return { game, a, b, fox, cache, advance, dig, rescue };
}

describe('sharing warmth', () => {
	it('transfers warmth once to a nearby cold teammate and records both players', () => {
		const { game, a, b } = setup();
		place(b, a);
		a.warmth = 75;
		b.warmth = 50;
		game.shareWarmth(a.id, b.id);
		game.shareWarmth(a.id, b.id);
		expect([a.warmth, b.warmth]).toEqual([55, 70]);
		expect(game.log.moments()).toMatchObject([{ kind: 'shared', by: a.id, who: b.id }]);
		expect(game.directorInput().lastWave?.warmthGifts).toBe(1);
	});

	it('rejects walls, cold donors, disconnected seats and downed recipients', () => {
		const { game, a, b } = setup();
		const { x, y } = game.world.cabin;
		place(a, { x: x - 13, y: y + 60 });
		place(b, { x: x + 25, y: y + 60 });
		b.warmth = 15;
		game.shareWarmth(a.id, b.id);
		place(a, b);
		a.warmth = CONFIG.share.minimum - 1;
		game.shareWarmth(a.id, b.id);
		a.warmth = 100;
		game.setConnected(b.id, false);
		game.shareWarmth(a.id, b.id);
		game.setConnected(b.id, true);
		b.state = 'downed';
		game.shareWarmth(a.id, b.id);
		expect(b.warmth).toBe(15);
		expect(game.log.moments()).toEqual([]);
	});
});

describe('Pip', () => {
	it('chooses a single nearby guide, stays behind and waits for a lit hearth', () => {
		const { game, a, b, fox } = setup();
		game.shareWarmth(a.id, 'pip');
		expect(fox().state).toBe('lost');
		place(a, fox());
		a.x += 20;
		place(b, a);
		game.shareWarmth(a.id, 'pip');
		game.shareWarmth(b.id, 'pip');
		expect([a.warmth, b.warmth]).toEqual([80, 100]);
		game.tick(dt);
		expect(fox()).toMatchObject({ state: 'following', leader: a.id });
		expect(fox().x).not.toBe(a.x);
		place(a, game.world.hearth);
		game.fuel = 0;
		game.tick(dt);
		expect(fox().state).toBe('following');
		game.fuel = 30;
		game.tick(dt);
		expect(fox().state).toBe('home');
		expect(game.log.moments()).toMatchObject([{ kind: 'fox', by: a.id }]);
		expect(game.directorInput().lastWave?.foxRescued).toBe(1);
	});

	it('lets another player take over when a guide falls or leaves', () => {
		const { game, a, b, fox } = setup();
		place(a, fox());
		game.shareWarmth(a.id, 'pip');
		a.warmth = 0;
		game.fuel = 5;
		game.tick(dt);
		expect(fox().state).toBe('lost');
		place(b, fox());
		game.shareWarmth(b.id, 'pip');
		expect(fox()).toMatchObject({ state: 'following', leader: b.id });
		game.removePlayer(b.id);
		game.tick(dt);
		expect(fox().state).toBe('lost');
	});

	it('keeps an unclaimed cache across waves and rejects stale or out-of-reach digs', () => {
		const { a, b, cache, dig, rescue, advance } = setup();
		rescue();
		const initial = cache()!;
		advance();
		advance();
		expect(cache()).toEqual(initial);
		place(b, initial);
		b.slots = ['wood', 'wood'];
		dig(45, a, b);
		expect(cache()!.progress).toBe(0);
		place(a, initial);
		dig(10, a);
		expect(cache()!.progress).toBe(.25);
		expect(initial.progress).toBe(0);
		dig(40);
		expect(cache()!.progress).toBe(0);
		dig(40, a);
		expect(a.slots).toEqual(['coal', null]);
		expect(cache()).toBeUndefined();
	});

	it('combines work, awards only the first active digger and reveals new coal next wave', () => {
		const { game, a, b, cache, rescue, dig, advance } = setup();
		rescue();
		const first = cache()!;
		place(a, first);
		place(b, first);
		dig(2, b);
		dig(18, a, b);
		expect(cache()).toMatchObject({ helpers: [b.id, a.id], progress: .95 });
		dig(1, a, b);
		expect(cache()).toBeUndefined();
		expect(a.slots).toEqual([null, null]);
		expect(b.slots).toEqual(['coal', null]);
		expect(game.log.moments().at(-1)).toMatchObject({ kind: 'dig', by: b.id });
		advance();
		expect(cache()).toBeUndefined();
		advance();
		expect(cache()).toMatchObject(cacheSpot(game.world, 2));
	});

	it('hands the reward to the next active helper when the first leaves', () => {
		const { game, a, b, cache, rescue, dig } = setup();
		rescue();
		place(a, cache()!);
		place(b, cache()!);
		dig(10, a);
		dig(10, a, b);
		game.setConnected(a.id, false);
		dig(10, b);
		expect(cache()).toBeUndefined();
		expect(a.slots).toEqual([null, null]);
		expect(b.slots).toEqual(['coal', null]);
	});

	it('cancels digging on disconnect, including on immediate reconnect', () => {
		const { game, a, cache, rescue, dig } = setup();
		rescue();
		place(a, cache()!);
		dig(39, a);
		game.setConnected(a.id, false);
		game.setConnected(a.id, true);
		game.tick(dt);
		expect(cache()).toMatchObject({ helpers: [], progress: 0 });
	});

	it('places the fox and coal in clearings on different maps', () => {
		for (const seed of [1, 42, 103, 660]) {
			const world = buildWorld(seed);
			for (let wave = 0; wave <= CONFIG.phases.waves.length; wave++) {
				const { x, y } = cacheSpot(world, wave);
				expect(isBlocked(world, x, y, CONFIG.playerRadius)).toBe(false);
				expect(Math.hypot(x - world.hearth.x, y - world.hearth.y)).toBeGreaterThan(wave ? 370 : 220);
			}
		}
	});
});
