import { describe, expect, it } from 'vitest';
import { CONFIG, lightRadius } from '../../shared/src/config';
import { allowedModifiers, classify, ruleBasedChoice, type DirectorInput } from '../src/sim/director-rules';
import { Game, type SimPlayer } from '../src/sim/game';
import { runHeadless } from '../src/sim/headless';

const DT = 1 / CONFIG.tickHz;

function setup(players = 1): Game {
	const g = new Game({ seed: 42 });
	for (let i = 0; i < players; i++) g.addPlayer(`p${i}`, `P${i}`);
	g.start();
	return g;
}

function run(g: Game, seconds: number, each?: () => void): void {
	for (let i = 0; i < seconds * CONFIG.tickHz; i++) { each?.(); g.tick(DT); }
}

function placeOutside(g: Game, p: SimPlayer, extra = 200): void {
	p.x = g.world.hearth.x;
	p.y = g.world.hearth.y + lightRadius(CONFIG.hearth.max) + extra;
}

describe('phases', () => {
	it('runs prep, then five waves separated by lulls, then dawn', () => {
		const g = setup(1);
		const p = g.players.get('p0')!;
		const seen: string[] = [];
		let total = 0;
		while (g.running && total < 2000) {
			g.fuel = 80;
			p.warmth = 100;
			g.tick(DT);
			total += DT;
			for (const e of g.events) if (e.kind === 'phase') seen.push(`${e.phase}${e.wave}`);
			g.events.length = 0;
		}
		expect(seen).toEqual(['prep0', 'wave1', 'lull1', 'wave2', 'lull2', 'wave3', 'lull3', 'wave4', 'lull4', 'wave5', 'won5']);
		const expected = CONFIG.phases.prep + CONFIG.phases.waves.reduce((s, w) => s + w.duration, 0) + 4 * CONFIG.phases.lull;
		expect(total).toBeGreaterThan(expected - 0.2);
		expect(total).toBeLessThan(expected + 0.2);
	});

	it('waits for a relight at dawn without restarting the grace period', () => {
		const g = setup();
		g.phase = 'wave';
		g.wave = CONFIG.phases.waves.length;
		g.timeLeft = DT;
		g.fuel = 0;
		g.fuelZeroFor = CONFIG.hearth.deadGrace - 2 * DT;
		g.tick(DT);
		expect(g.running).toBe(true);
		expect(g.snapshotFor('p0')).toMatchObject({ timeLeft: 0, relightSeconds: 1 });
		g.tick(DT);
		expect(g.phase).toBe('lost');
	});

	it('awards dawn if the crew feeds a dying hearth in time', () => {
		const g = setup();
		g.phase = 'wave';
		g.wave = CONFIG.phases.waves.length;
		g.timeLeft = DT;
		g.fuel = 0;
		g.tick(DT);
		g.players.get('p0')!.slots[0] = 'wood';
		g.use('p0', 0);
		g.tick(DT);
		expect(g.phase).toBe('won');
		expect(g.log.moments()[0].kind).toBe('relight');
	});

	it('lets a pending solo second wind finish before the victory portrait', () => {
		const g = setup();
		g.phase = 'wave';
		g.wave = CONFIG.phases.waves.length;
		g.timeLeft = DT;
		const p = g.players.get('p0')!;
		placeOutside(g, p);
		p.warmth = .1;
		g.tick(DT);
		expect(g.running).toBe(true);
		run(g, CONFIG.downed.soloSelfReviveDelay + DT);
		expect(p.state).toBe('ok');
		expect(g.phase).toBe('won');
	});

	it('resolves a full crew collapse on the final tick before dawn', () => {
		const g = setup(2);
		g.phase = 'wave';
		g.wave = CONFIG.phases.waves.length;
		g.timeLeft = DT;
		for (const p of g.players.values()) { placeOutside(g, p); p.warmth = .1; }
		g.tick(DT);
		expect(g.phase).toBe('lost');
		expect(g.wavesSurvived()).toBe(4);
	});

	it('loses when the hearth stays at zero for the grace period', () => {
		const g = setup(1);
		g.fuel = 0;
		run(g, CONFIG.hearth.deadGrace - 0.5);
		expect(g.running).toBe(true);
		run(g, 1);
		expect(g.result?.result).toBe('lost');
	});
});

describe('match feedback', () => {
	it('leaves a doorway log for a human during prep, then releases it', () => {
		const g = new Game({ seed: 42 });
		const human = g.addPlayer('human', 'Human');
		const bot = g.addPlayer('bot', 'Bot', true);
		g.start();
		const log = g.items.get(g.reservedLog!)!;
		g.items.clear();
		g.items.set(log.id, log);
		for (const p of [human, bot]) {
			p.x = log.x;
			p.y = log.y;
			g.queueInput(p.id, { seq: 1, dx: 0, dy: 0, act: p.bot });
		}
		g.tick(DT);
		expect(bot.slots).toEqual([null, null]);
		g.queueInput(human.id, { seq: 2, dx: 0, dy: 0, act: true });
		g.tick(DT);
		expect(human.slots[0]).toBe('wood');
		run(g, CONFIG.phases.prep);
		expect(g.reservedLog).toBeUndefined();
	});

	it('counts completed waves and records the minimum even during a lull', () => {
		const g = setup();
		run(g, CONFIG.phases.prep + CONFIG.phases.waves[0].duration + 1);
		expect(g.phase).toBe('lull');
		g.fuel = 0;
		run(g, 1.25);
		expect(g.snapshotFor('p0').relightSeconds).toBe(4);
		run(g, 4);
		expect(g.phase).toBe('lost');
		expect(g.lowestFuel).toBe(0);
		expect(g.wavesSurvived()).toBe(1);
	});

	it('clears the countdown after feeding and reports recovery only while downed', () => {
		const g = setup(2);
		const p = g.players.get('p0')!;
		g.fuel = 0;
		run(g, 1);
		p.slots[0] = 'wood';
		g.use('p0', 0);
		expect(g.snapshotFor('p0').relightSeconds).toBeUndefined();
		g.devCommand('p0', 'down');
		run(g, CONFIG.downed.reviveInLight / 2);
		const teammate = () => g.snapshotFor('p0').players.find(player => player.id === 'p1')!;
		expect(teammate().reviveProgress).toBeCloseTo(0.5);
		run(g, 2);
		expect(teammate().reviveProgress).toBeUndefined();
	});
});

describe('hearth burn', () => {
	it('does not burn during preparation', () => {
		const g = setup(1);
		run(g, 5);
		expect(g.fuel).toBe(CONFIG.hearth.start);
	});

	it('scales burn by team size during a wave', () => {
		const rates = [1, 4].map((n) => {
			const g = setup(n);
			run(g, CONFIG.phases.prep + 0.05);
			const before = g.fuel;
			run(g, 10);
			return (before - g.fuel) / 10;
		});
		const base = CONFIG.phases.waves[0].burn;
		expect(rates[0]).toBeCloseTo(base * CONFIG.teamBurn[1], 1);
		expect(rates[1]).toBeCloseTo(base * CONFIG.teamBurn[4], 1);
	});
});

describe('warmth', () => {
	it('drains outside the light and recovers in it', () => {
		const g = setup(1);
		const p = g.players.get('p0')!;
		placeOutside(g, p);
		run(g, 5);
		expect(p.warmth).toBeCloseTo(100 - 5 * CONFIG.warmth.drainOutside, 0);
		p.x = g.world.door.x;
		p.y = g.world.door.y + 30;
		run(g, 2);
		expect(p.warmth).toBeCloseTo(100 - 5 * CONFIG.warmth.drainOutside + 2 * CONFIG.warmth.gainLight, 0);
	});

	it('collapses a player at zero warmth', () => {
		const g = setup(2);
		const p = g.players.get('p0')!;
		placeOutside(g, p);
		p.warmth = 1;
		run(g, 1);
		expect(p.state).toBe('downed');
		expect(g.events.some((e) => e.kind === 'downed')).toBe(true);
	});

	it('turns a downed player into a spirit after the bleed-out timer, and respawns them at the lull', () => {
		const g = setup(2);
		const p = g.players.get('p0')!;
		run(g, CONFIG.phases.prep + 1);
		placeOutside(g, p);
		p.warmth = 0.01;
		run(g, CONFIG.downed.bleedout + 1);
		expect(p.state).toBe('spirit');
		const q = g.players.get('p1')!;
		let guard = 0;
		while (g.phase !== 'lull' && guard++ < 2000) { q.warmth = 100; g.fuel = 80; g.tick(DT); }
		expect(g.phase).toBe('lull');
		expect(p.state).toBe('ok');
		expect(p.warmth).toBe(CONFIG.downed.respawnWarmth);
	});

	it('gives a solo player exactly one self-revive', () => {
		const g = setup(1);
		const p = g.players.get('p0')!;
		placeOutside(g, p);
		p.warmth = 0.01;
		run(g, CONFIG.downed.soloSelfReviveDelay + 0.5);
		expect(p.state).toBe('ok');
		expect(g.running).toBe(true);
		p.warmth = 0.01;
		run(g, 0.5);
		expect(g.result?.result).toBe('lost');
	});
});

describe('revive', () => {
	it('revives a downed player dragged into the light and credits the rescuer', () => {
		const g = setup(2);
		const [a, b] = [g.players.get('p0')!, g.players.get('p1')!];
		a.x = g.world.door.x;
		a.y = g.world.hearth.y + lightRadius(g.fuel) + 50;
		a.warmth = 0.01;
		run(g, 0.2);
		expect(a.state).toBe('downed');
		b.x = a.x + 10;
		b.y = a.y;
		g.queueInput('p1', { seq: 1, dx: 0, dy: 0, act: true });
		g.tick(DT);
		expect(b.dragging).toBe(true);
		let seq = 2;
		run(g, 8, () => g.queueInput('p1', { seq: seq++, dx: 0, dy: -1, act: false }));
		expect(a.state).toBe('ok');
		expect(a.warmth).toBeGreaterThanOrEqual(CONFIG.downed.flareWarmth);
		expect(b.stats.rescues).toBe(1);
		expect(b.dragging).toBe(false);
	});

	it('revives instantly with a flare when adjacent', () => {
		const g = setup(2);
		const [a, b] = [g.players.get('p0')!, g.players.get('p1')!];
		placeOutside(g, a);
		a.warmth = 0.01;
		run(g, 0.2);
		b.x = a.x + 20; b.y = a.y;
		b.slots = ['flare', null];
		g.use('p1', 0);
		expect(a.state).toBe('ok');
		expect(a.warmth).toBe(CONFIG.downed.flareWarmth);
		expect(b.slots[0]).toBeNull();
	});
});

describe('inventory', () => {
	it('holds at most two items and lets only one player take an item', () => {
		const g = setup(2);
		const [a, b] = [g.players.get('p0')!, g.players.get('p1')!];
		g.items.clear();
		const at = { x: g.world.door.x, y: g.world.door.y + 60 };
		g.spawnItem('wood', at.x, at.y);
		g.spawnItem('wood', at.x + 5, at.y);
		g.spawnItem('wood', at.x - 5, at.y);
		const ids = [...g.items.keys()];
		a.x = b.x = at.x; a.y = b.y = at.y;
		for (let i = 1; i <= 8; i++) {
			g.queueInput('p0', { seq: i, dx: 0, dy: 0, act: i % 2 === 1 });
			g.queueInput('p1', { seq: i, dx: 0, dy: 0, act: i % 2 === 1 });
			g.tick(DT);
		}
		const held = [...a.slots, ...b.slots].filter(Boolean).length;
		expect(held).toBe(3);
		expect(ids.some((id) => g.items.has(id))).toBe(false);
		expect(a.slots.filter(Boolean).length).toBeLessThanOrEqual(2);
	});

	it('feeds carried fuel into the hearth', () => {
		const g = setup(1);
		const p = g.players.get('p0')!;
		p.x = g.world.hearth.x; p.y = g.world.hearth.y + 40;
		p.slots = ['wood', 'coal'];
		g.fuel = 20;
		run(g, 1, () => g.queueInput('p0', { seq: g.tickNo + 1, dx: 0, dy: 0, act: true }));
		expect(g.fuel).toBeCloseTo(20 + CONFIG.fuelValue.wood + CONFIG.fuelValue.coal, 0);
		expect(p.slots).toEqual([null, null]);
		expect(p.stats.coal).toBe(1);
	});
});

describe('input handling', () => {
	it('ignores stale or replayed input sequence numbers', () => {
		const g = setup(1);
		const p = g.players.get('p0')!;
		g.queueInput('p0', { seq: 5, dx: 1, dy: 0, act: false });
		g.tick(DT);
		const x = p.x;
		g.queueInput('p0', { seq: 5, dx: 1, dy: 0, act: false });
		g.queueInput('p0', { seq: 3, dx: 1, dy: 0, act: false });
		expect(p.inputs.length).toBe(0);
		expect(p.ackSeq).toBe(5);
		expect(x).toBeGreaterThan(0);
	});

	it('caps movement per tick regardless of vector length sent', () => {
		const g = setup(1);
		const p = g.players.get('p0')!;
		p.x = g.world.door.x; p.y = g.world.door.y + 100;
		const start = p.x;
		g.queueInput('p0', { seq: 1, dx: 100, dy: 0, act: false });
		g.tick(DT);
		expect(p.x - start).toBeLessThanOrEqual(CONFIG.playerSpeed * DT + 0.01);
	});
});

describe('director rules', () => {
	const base: DirectorInput = { wave: 2, fuel: 70, avgWarmth: 80, reserveFuel: 20, downsLastWave: 0, fuelChange: 5, teamSize: 3, previous: [], mood: 'steady' };

	it('classifies teams', () => {
		expect(classify(base)).toBe('cruising');
		expect(classify({ ...base, downsLastWave: 2 })).toBe('struggling');
		expect(classify({ ...base, fuel: 15, reserveFuel: 0 })).toBe('struggling');
		expect(classify({ ...base, fuel: 50, fuelChange: -10 })).toBe('steady');
	});

	it('never offers the sled to a solo team and never repeats a modifier', () => {
		expect(allowedModifiers({ ...base, mood: 'struggling', teamSize: 1 })).toEqual(['steady_storm']);
		expect(allowedModifiers({ ...base, mood: 'struggling', teamSize: 2 })).toContain('supply_sled');
		expect(allowedModifiers({ ...base, mood: 'cruising', previous: ['headwind_gust'] })).not.toContain('headwind_gust');
	});

	it('rule-based fallback always returns an allowed modifier and a short reason', () => {
		for (const mood of ['cruising', 'steady', 'struggling'] as const) {
			for (const teamSize of [1, 2, 4]) {
				const input = { ...base, mood, teamSize };
				const c = ruleBasedChoice(input);
				expect(allowedModifiers(input)).toContain(c.modifier);
				expect(c.reason.length).toBeLessThanOrEqual(CONFIG.director.reasonMax);
			}
		}
	});

	it('rejects a director answer that is not on the allowed list', () => {
		const g = setup(1);
		g.phase = 'wave';
		g.directorRequested = true;
		expect(g.applyDirector({ modifier: 'supply_sled', reason: 'x', source: 'bedrock' })).toBe(false);
		expect(g.applyDirector({ modifier: 'steady_storm', reason: 'ok', source: 'bedrock' })).toBe(true);
	});
});

describe('bots', () => {
	it('play complete matches without the simulation crashing', () => {
		for (let team = 1; team <= 4; team++) {
			const r = runHeadless(team, 7 + team);
			expect(['won', 'lost']).toContain(r.result);
			expect(r.duration).toBeGreaterThan(CONFIG.phases.prep);
		}
	});
});
