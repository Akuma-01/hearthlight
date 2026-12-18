import { describe, expect, it } from 'vitest';
import { CONFIG } from '../../shared/src/config';
import { BotDriver } from '../src/sim/bots';
import { Footsteps, onTrail } from '../src/sim/footsteps';
import { Game } from '../src/sim/game';

const dt = 1 / CONFIG.tickHz;

function setup(bot = false) {
	const game = new Game({ seed: 42 });
	const keeper = game.addPlayer('k', 'Rowan');
	const runner = game.addPlayer('r', 'Ember', bot);
	game.start();
	const bots = new BotDriver(game, () => .5);
	if (bot) bots.register(runner, 0);
	function step(ticks = 1) {
		for (let i = 0; i < ticks; i++) {
			bots.tick(dt);
			game.tick(dt);
		}
	}
	return { game, keeper, runner, bots, step };
}

describe('Bring Me Home', () => {
	it('requires a teammate, a ready pulse and an unlit caller', () => {
		const { game, runner, keeper } = setup();
		game.ring(runner.id);
		expect(game.home).toBeUndefined();
		game.devCommand(runner.id, 'tp', 340);
		expect(game.snapshotFor(runner.id).canRing).toBe(true);
		game.pulse(keeper.id, 0);
		game.ring(runner.id);
		expect(game.home).toBeUndefined();
		game.pulseCd = 0;
		game.removePlayer(keeper.id);
		expect(game.snapshotFor(runner.id).canRing).toBe(false);
	});

	it('only charges once for an in-cabin answer to this exact call', () => {
		const { game, keeper, runner } = setup();
		game.devCommand(runner.id, 'tp', 340);
		game.ring(runner.id);
		const call = game.tickNo;
		game.guide(keeper.id, call + 1);
		game.pulse(keeper.id, 0);
		game.devCommand(keeper.id, 'tp', 160);
		game.guide(keeper.id, call);
		expect(game.fuel).toBe(CONFIG.hearth.start);
		Object.assign(keeper, game.world.hearth);
		game.fuel = CONFIG.pulse.cost;
		game.guide(keeper.id, call);
		expect(game.home?.kind).toBe('call');
		game.fuel = 40;
		game.guide(keeper.id, call);
		game.guide(keeper.id, call);
		expect(game.home?.kind).toBe('trail');
		expect(game.fuel).toBe(40 - CONFIG.pulse.cost);
		expect(game.pulseCd).toBe(CONFIG.pulse.cooldown);
	});

	it('protects only the caller on the recorded path and credits one homecoming across reconnect', () => {
		const { game, keeper, runner, step } = setup();
		const other = game.addPlayer('o', 'Fern');
		game.devCommand(runner.id, 'tp', 340);
		step();
		runner.x += 110;
		step();
		game.ring(runner.id);
		game.guide(keeper.id, game.tickNo);
		const trail = game.snapshotFor(runner.id).home;
		if (trail?.kind !== 'trail') throw Error('No trail');
		expect(trail.path).toContainEqual([1200, 1520]);
		game.setConnected(runner.id, false);
		step();
		game.setConnected(runner.id, true);
		expect(game.snapshotFor(runner.id).home).toMatchObject({ path: trail.path });
		other.x = runner.x;
		other.y = runner.y;
		other.warmth = runner.warmth = 50;
		step(10);
		expect(runner.warmth).toBe(50);
		expect(other.warmth).toBeLessThan(50);
		runner.y += CONFIG.home.radius + 10;
		step();
		expect(game.home).toMatchObject({ sheltered: false });
		expect(runner.warmth).toBeLessThan(50);
		Object.assign(runner, game.world.hearth);
		step(2);
		expect(game.home).toBeUndefined();
		expect(keeper.stats.guides).toBe(1);
		expect(game.events.filter(e => e.kind === 'homecoming')).toHaveLength(1);
	});

	it('expires unanswered calls and lit trails without awarding credit', () => {
		const { game, keeper, runner, step } = setup();
		game.devCommand(runner.id, 'tp', 340);
		game.ring(runner.id);
		step(CONFIG.home.callSeconds * CONFIG.tickHz + 1);
		expect(game.home).toBeUndefined();
		game.ring(runner.id);
		game.guide(keeper.id, game.tickNo);
		step(CONFIG.home.trailSeconds * CONFIG.tickHz + 1);
		expect(game.home).toBeUndefined();
		expect(keeper.stats.guides ?? 0).toBe(0);
	});

	it('cancels a call if the runner goes down', () => {
		const { game, runner, step } = setup();
		game.devCommand(runner.id, 'tp', 340);
		runner.warmth = .1;
		game.ring(runner.id);
		step();
		expect(runner.state).toBe('downed');
		expect(game.home).toBeUndefined();
	});

	it('bounds long tracks, keeps segment interiors warm, and resets on cabin entry', () => {
		const tracks = new Footsteps();
		const door = { x: 0, y: 0 }, end = { x: 6000, y: 0 };
		for (let x = 0; x < end.x; x += 30) tracks.record({ x, y: 0 }, false);
		const path = tracks.freeze(door, end);
		expect(path.length).toBeLessThanOrEqual(CONFIG.home.maxPoints + 2);
		expect(onTrail({ x: 1000, y: 1 }, path)).toBe(true);
		tracks.record(door, true);
		expect(tracks.freeze(door, end)).toHaveLength(2);
	});
});

describe('companions', () => {
	it('answers a lone human and leaves the call to a second active human when present', () => {
		const { game, keeper, bots } = setup(true);
		const other = game.addPlayer('o', 'Fern');
		game.devCommand(keeper.id, 'tp', 340);
		game.ring(keeper.id);
		bots.tick(dt);
		expect(game.home?.kind).toBe('call');
		game.setConnected(other.id, false);
		bots.tick(dt);
		expect(game.home).toMatchObject({ kind: 'trail', by: 'r' });
	});

	it('leaves the bell free for a human when the whole crew is stranded', () => {
		const { game, runner, keeper, step } = setup(true);
		game.devCommand(keeper.id, 'tp', 330);
		game.devCommand(keeper.id, 'skip', 0);
		step();
		game.devCommand(runner.id, 'tp', 340);
		game.gust = 'active';
		game.gustTimer = CONFIG.gust.duration;
		step();
		expect(game.snapshotFor(keeper.id).canRing).toBe(true);
		game.ring(keeper.id);
		expect(game.home).toMatchObject({ kind: 'call', runner: keeper.id });
	});

	it('rings in a whiteout and walks back along the answered trail', () => {
		const { game, keeper, runner, step } = setup(true);
		game.devCommand(keeper.id, 'skip', 0);
		step();
		game.devCommand(runner.id, 'tp', 340);
		game.gust = 'active';
		game.gustTimer = CONFIG.gust.duration;
		step();
		expect(game.home).toMatchObject({ kind: 'call', runner: runner.id });
		if (game.home?.kind === 'call') game.guide(keeper.id, game.home.call);
		step(CONFIG.tickHz);
		expect(keeper.stats.guides).toBe(1);
	});

	it('banks companion fuel after prep and consumes only one piece per fresh tap', () => {
		const { game, keeper, runner } = setup(true);
		game.devCommand(keeper.id, 'skip', 0);
		game.tick(dt);
		runner.slots = ['wood', 'coal'];
		game.queueInput(runner.id, { seq: 1, dx: 0, dy: 0, act: true });
		for (let i = 0; i < CONFIG.tickHz; i++) game.tick(dt);
		expect(game.snapshotFor(keeper.id).rack).toEqual(['wood', 'coal']);
		expect(game.fuel).toBeLessThan(CONFIG.hearth.start);
		game.queueInput(keeper.id, { seq: 1, dx: 0, dy: 0, act: true });
		for (let i = 0; i < CONFIG.tickHz; i++) game.tick(dt);
		expect(game.rack).toEqual(['coal']);
		expect(keeper.stats.fuelCarried).toBe(CONFIG.fuelValue.wood);
	});
});
