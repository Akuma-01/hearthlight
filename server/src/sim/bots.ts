import { CONFIG, lightRadius } from '../../../shared/src/config';
import { speedFactor } from '../../../shared/src/movement';
import { insideCabin, isBlocked } from '../../../shared/src/world';
import { dist, type Game, type SimPlayer } from './game';

type Role = 'keeper' | 'runner' | 'gatherer';

interface Brain {
	role: Role;
	side: 1 | -1;
	seq: number;
	pressNext: boolean;
	lastPos: { x: number; y: number };
	stuckClock: number;
	unstick: number;
	targetItem: number | null;
	wander: { x: number; y: number } | null;
	oilClock: number;
}

export const BOT_NAMES = ['Ember', 'Birch', 'Tallow', 'Wick'];

export class BotDriver {
	private brains = new Map<string, Brain>();
	private calledThisGust = false;
	private answering?: string;

	constructor(private game: Game, private rand: () => number = Math.random) { }

	register(p: SimPlayer, index: number): void {
		const roles: Role[] = ['runner', 'gatherer', 'keeper', 'gatherer'];
		this.brains.set(p.id, {
			role: roles[index % roles.length], side: index % 2 ? 1 : -1, seq: 0, pressNext: false,
			lastPos: { x: p.x, y: p.y }, stuckClock: 0, unstick: 0, targetItem: null, wander: null, oilClock: 0,
		});
	}

	unregister(id: string): void { this.brains.delete(id); }

	tick(dt: number): void {
		if (!this.game.running) return;
		if (this.game.hasHuman) this.coordinateBell();
		const claimed = new Set<number>();
		for (const b of this.brains.values()) if (b.targetItem !== null) claimed.add(b.targetItem);
		for (const [id, b] of this.brains) {
			const p = this.game.players.get(id);
			if (!p) continue;
			const { tx, ty, act, use } = this.think(p, b, claimed);
			const [dx, dy] = this.steer(p, b, tx, ty, dt);
			b.seq++;
			this.game.queueInput(id, { seq: b.seq, dx, dy, act });
			if (use !== null) this.game.use(id, use);
		}
	}

	private coordinateBell(): void {
		const g = this.game;
		this.answering = undefined;
		if (g.gust === 'none') this.calledThisGust = false;
		const crew = [...g.players.values()];
		const helpers = crew.filter(p => p.bot && p.state === 'ok' && !p.dragging);
		if (g.home?.kind === 'call' && !g.players.get(g.home.runner)?.bot) {
			// A lone human can ask the nearest companion to run back and answer.
			if (crew.some(p => !p.bot && p.id !== g.home?.runner && p.connected && p.state === 'ok')) return;
			const helper = helpers.sort((a, b) => dist(a, g.world.hearth) - dist(b, g.world.hearth))[0];
			if (helper && g.fuel > CONFIG.pulse.cost) {
				if (insideCabin(g.world, helper.x, helper.y)) g.guide(helper.id, g.home.call);
				else this.answering = helper.id;
			}
			return;
		}
		if (g.gust !== 'active' || this.calledThisGust || g.home || g.pulseCd > 0) return;
		// Keep the bell free for a stranded player if everyone is out of the light.
		if (!crew.some(p => !p.bot && p.connected && p.state === 'ok' && g.inLight(p.x, p.y))) return;
		const runner = helpers.filter(p => !g.inLight(p.x, p.y))
			.sort((a, b) => a.warmth - b.warmth)[0];
		if (runner) {
			g.ring(runner.id);
			this.calledThisGust = true;
		}
	}

	private think(p: SimPlayer, b: Brain, claimed: Set<number>): { tx: number; ty: number; act: boolean; use: 0 | 1 | null } {
		const g = this.game;
		const hearth = g.world.hearth;
		const home = { tx: hearth.x, ty: hearth.y + 30, act: false, use: null as 0 | 1 | null };
		const press = () => { const v = !b.pressNext; b.pressNext = v; return v; };

		if (p.state === 'downed') return { tx: p.x, ty: p.y, act: false, use: null };
		if (p.state === 'spirit') {
			if (!b.wander || dist(p, b.wander) < 40) {
				const a = this.rand() * Math.PI * 2;
				b.wander = { x: hearth.x + Math.cos(a) * 900, y: hearth.y + Math.sin(a) * 900 };
			}
			return { tx: b.wander.x, ty: b.wander.y, act: false, use: null };
		}

		if (p.draggingId) return { ...home, ty: hearth.y + 60 };

		if (this.answering === p.id) return home;
		if (g.home?.runner === p.id) {
			// Hold the rendezvous until the call is answered or times out.
			if (g.home.kind === 'call') return { ...home, tx: p.x, ty: p.y };
			const path = g.home.path;
			const index = path.findIndex(([x, y]) => Math.hypot(x - p.x, y - p.y) < 20);
			if (index <= 0) return home;
			const [tx, ty] = path[index - 1];
			return { ...home, tx, ty };
		}

		const downed = [...g.players.values()].filter((o) => o.state === 'downed' && o.id !== p.id && !o.draggedBy && o.selfReviveTimer <= 0);
		const victim = downed.sort((a, c) => dist(p, a) - dist(p, c))[0];
		if (victim && p.warmth > 40 && dist(p, victim) < 700) {
			const near = dist(p, victim) < CONFIG.interactRange - 6;
			const flare = p.slots.indexOf('flare');
			if (near && flare >= 0) return { tx: victim.x, ty: victim.y, act: false, use: flare as 0 | 1 };
			return { tx: victim.x, ty: victim.y, act: near && press(), use: null };
		}

		const lightR = lightRadius(g.fuel);
		const distToLight = Math.max(0, dist(p, hearth) - lightR + 20);
		const speed = CONFIG.playerSpeed * Math.max(0.6, speedFactor(p));
		const drain = g.phase === 'wave' ? CONFIG.warmth.drainOutsideWave : CONFIG.warmth.drainOutside;
		const needed = (distToLight / speed) * drain + 14;
		if (!g.inLight(p.x, p.y) && p.warmth < needed) { b.targetItem = null; return home; }
		if (g.inLight(p.x, p.y) && p.warmth < 55 && insideCabin(g.world, p.x, p.y)) return { ...home, ty: hearth.y + 20 };

		const fuelSlots = p.slots.filter((k) => k === 'wood' || k === 'coal').length;
		const full = !p.slots.includes(null);
		if (g.rack.length >= CONFIG.rackSize && fuelSlots > 0 && full && dist(p, hearth) < CONFIG.hearthFeedRange) {
			return { ...home, tx: p.x, ty: p.y };
		}
		if (fuelSlots > 0 && (full || g.fuel < 22 || b.role === 'keeper' || g.phase === 'prep')) {
			const nearH = dist(p, hearth) < CONFIG.hearthFeedRange - 10;
			return { tx: hearth.x, ty: hearth.y + 30, act: nearH, use: null };
		}

		const oil = p.slots.indexOf('oil');
		b.oilClock -= 0.05;
		if (oil >= 0 && !g.inLight(p.x, p.y) && dist(p, hearth) > lightR + 140 && b.oilClock <= 0) {
			b.oilClock = 20;
			return { tx: p.x, ty: p.y, act: false, use: oil as 0 | 1 };
		}
		if (full) {
			const junk = p.slots.findIndex((k) => k === 'oil' || k === 'flare');
			if (junk >= 0 && fuelSlots === 0) g.drop(p.id, junk as 0 | 1);
		}

		if (g.sled && !g.sled.open && b.role !== 'keeper' && p.warmth > 60) {
			const d = dist(p, g.sled);
			return { tx: g.sled.x, ty: g.sled.y, act: d < CONFIG.sled.openRadius - 10 && press(), use: null };
		}

		if (b.role === 'keeper' && g.fuel > 55 && g.phase !== 'prep') {
			const wood = this.pickItem(p, b, claimed, ['wood'], lightR + 150);
			if (wood) return wood;
			return home;
		}

		const kinds: ('wood' | 'coal' | 'oil' | 'flare')[] = b.role === 'runner' && g.phase !== 'prep'
			? ['coal', 'wood']
			: ['wood', 'oil', 'flare'];
		const reach = b.role === 'runner' ? 1250 : 820;
		const choice = this.pickItem(p, b, claimed, kinds, reach);
		if (choice) return choice;
		if (fuelSlots > 0) return { tx: hearth.x, ty: hearth.y + 30, act: dist(p, hearth) < CONFIG.hearthFeedRange - 10, use: null };
		if (!b.wander || dist(p, b.wander) < 50) {
			const a = this.rand() * Math.PI * 2;
			const r = (b.role === 'runner' ? 700 : 380) + this.rand() * 300;
			b.wander = { x: hearth.x + Math.cos(a) * r, y: hearth.y + Math.sin(a) * r };
		}
		return { tx: b.wander.x, ty: b.wander.y, act: false, use: null };
	}

	private pickItem(p: SimPlayer, b: Brain, claimed: Set<number>, kinds: string[], reach: number) {
		const g = this.game;
		const hearth = g.world.hearth;
		let current = b.targetItem !== null ? g.items.get(b.targetItem) : undefined;
		if (!current || !kinds.includes(current.k)) {
			b.targetItem = null;
			let best: { id: number; x: number; y: number } | null = null;
			let bestScore = Infinity;
			for (const it of g.items.values()) {
				if (it.id === g.reservedLog || !kinds.includes(it.k) || claimed.has(it.id) || !g.known.has(it.id)) continue;
				const dh = dist(it, hearth);
				if (dh > reach) continue;
				const pref = kinds.indexOf(it.k) * 400;
				const score = dist(p, it) + dh * 0.6 + pref;
				if (score < bestScore) { bestScore = score; best = it; }
			}
			if (best) { b.targetItem = best.id; claimed.add(best.id); current = g.items.get(best.id); }
		}
		if (!current) return null;
		const near = dist(p, current) < CONFIG.interactRange - 8;
		const act = near && (b.pressNext = !b.pressNext);
		return { tx: current.x, ty: current.y, act, use: null as 0 | 1 | null };
	}

	private steer(p: SimPlayer, b: Brain, tx: number, ty: number, dt: number): [number, number] {
		const w = this.game.world;
		const inside = insideCabin(w, p.x, p.y);
		const targetInside = insideCabin(w, tx, ty);
		if (p.state !== 'spirit') {
			const innerDoor = { x: w.door.x, y: w.cabin.y + w.cabin.h - 28 };
			const outerDoor = { x: w.door.x, y: w.cabin.y + w.cabin.h + 40 };
			const nearDoorX = Math.abs(p.x - w.door.x) < 14;
			if (inside && !targetInside) {
				if (nearDoorX && p.y > innerDoor.y - 6) { tx = outerDoor.x; ty = outerDoor.y + 10; }
				else { tx = innerDoor.x; ty = innerDoor.y; }
			} else if (!inside && targetInside) {
				if (nearDoorX && p.y > w.cabin.y + w.cabin.h - 4 && p.y < outerDoor.y + 14) { tx = innerDoor.x; ty = innerDoor.y; }
				else { tx = outerDoor.x; ty = outerDoor.y; }
			}
			if (!inside) [tx, ty] = aroundCabin(w.cabin, p.x, p.y, tx, ty);
		}
		let dx = tx - p.x;
		let dy = ty - p.y;
		const d = Math.hypot(dx, dy);
		if (d < 4) return [0, 0];
		dx /= d; dy /= d;

		b.stuckClock += dt;
		if (b.stuckClock > 0.8) {
			if (dist(p, b.lastPos) < 10 && d > 30) { b.unstick = 0.6; b.side = (b.side * -1) as 1 | -1; }
			b.lastPos = { x: p.x, y: p.y };
			b.stuckClock = 0;
		}
		if (b.unstick > 0) {
			b.unstick -= dt;
			return [-dy * b.side + dx * 0.2, dx * b.side + dy * 0.2];
		}
		if (p.state === 'spirit') return [dx, dy];
		const look = 26;
		for (const deg of [0, 30, 60, 90, 120]) {
			for (const s of deg === 0 ? [1] : [b.side, -b.side]) {
				const a = (deg * Math.PI / 180) * s;
				const rx = dx * Math.cos(a) - dy * Math.sin(a);
				const ry = dx * Math.sin(a) + dy * Math.cos(a);
				if (!isBlocked(w, p.x + rx * look, p.y + ry * look, CONFIG.playerRadius)) return [rx, ry];
			}
		}
		return [dx, dy];
	}
}

function aroundCabin(c: { x: number; y: number; w: number; h: number }, px: number, py: number, tx: number, ty: number): [number, number] {
	const m = 26;
	const box = { x0: c.x - m, y0: c.y - m, x1: c.x + c.w + m, y1: c.y + c.h + m };
	if (tx > box.x0 && tx < box.x1 && ty > box.y0 && ty < box.y1) return [tx, ty];
	if (!segmentHitsBox(px, py, tx, ty, shrink(box))) return [tx, ty];
	const corners: [number, number][] = [[box.x0, box.y0], [box.x1, box.y0], [box.x0, box.y1], [box.x1, box.y1]];
	let best = corners[0];
	let bestCost = Infinity;
	for (const k of corners) {
		if (Math.hypot(k[0] - px, k[1] - py) < 8) continue;
		const cost = Math.hypot(k[0] - px, k[1] - py) + Math.hypot(tx - k[0], ty - k[1]) + (segmentHitsBox(px, py, k[0], k[1], shrink(box)) ? 1e4 : 0)
			+ (segmentHitsBox(k[0], k[1], tx, ty, shrink(box)) ? 5e3 : 0);
		if (cost < bestCost) { bestCost = cost; best = k; }
	}
	return best;
}

function shrink(b: { x0: number; y0: number; x1: number; y1: number }) {
	return { x0: b.x0 + 4, y0: b.y0 + 4, x1: b.x1 - 4, y1: b.y1 - 4 };
}

function segmentHitsBox(ax: number, ay: number, bx: number, by: number, box: { x0: number; y0: number; x1: number; y1: number }): boolean {
	let t0 = 0;
	let t1 = 1;
	const dx = bx - ax;
	const dy = by - ay;
	const clip = (p: number, q: number) => {
		if (p === 0) return q >= 0;
		const r = q / p;
		if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
		else { if (r < t0) return false; if (r < t1) t1 = r; }
		return true;
	};
	return clip(-dx, ax - box.x0) && clip(dx, box.x1 - ax) && clip(-dy, ay - box.y0) && clip(dy, box.y1 - ay) && t0 < t1;
}
