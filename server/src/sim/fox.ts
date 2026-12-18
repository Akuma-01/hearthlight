import { CONFIG } from '../../../shared/src/config';
import type { FoxView } from '../../../shared/src/protocol';
import { mulberry32 } from '../../../shared/src/rng';
import { insideCabin, isBlocked, withinReach, type World } from '../../../shared/src/world';
import type { SimPlayer } from './game';

type Point = { x: number; y: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// Flood out from the door on a walkable grid. Choose a clearing near the
// target radius without consuming the world RNG or placing coal inside a ring of trees.
export function cacheSpot(world: World, wave: number): Point {
	const random = mulberry32(world.seed ^ (wave * 0x65ab3));
	const radius = wave ? CONFIG.pip.firstCache + CONFIG.pip.extraDistance * (wave - 1) : CONFIG.pip.distance;
	// The first sighting is near the front of the cabin, to either side of the main path.
	const angle = wave ? random() * 2 * Math.PI : (random() < .5 ? .24 : .76) * Math.PI;
	const target = { x: world.hearth.x + radius * Math.cos(angle), y: world.hearth.y + radius * Math.sin(angle) };
	const queue = [world.door];
	const seen = new Set<number>();
	let best = world.door;
	for (let i = 0; i < queue.length; i++) {
		const point = queue[i];
		if (distance(point, target) < distance(best, target)) best = point;
		if (distance(best, target) < 20) break;
		for (const [dx, dy] of [[28, 0], [-28, 0], [0, 28], [0, -28]]) {
			const x = point.x + dx, y = point.y + dy;
			const key = x * world.size + y;
			if (seen.has(key)) continue;
			seen.add(key);
			if (Math.hypot(x - world.hearth.x, y - world.hearth.y) > radius + 120) continue;
			if (!isBlocked(world, x, y, CONFIG.playerRadius + 5)) queue.push({ x, y });
		}
	}
	return best;
}

export class FoxQuest {
	view: FoxView;
	private steps: Point[] = [];

	constructor(private world: World) {
		this.view = { state: 'lost', ...cacheSpot(world, 0) };
	}

	snapshot(): FoxView {
		const fox = this.view;
		if (fox.state === 'home' && fox.cache) {
			const { x, y, helpers, progress } = fox.cache;
			return { ...fox, cache: { x, y, helpers: [...helpers], progress: Math.round(progress * 100) / 100 } };
		}
		return { ...fox };
	}

	follow(p: SimPlayer): boolean {
		const fox = this.view;
		if (fox.state !== 'lost' || !withinReach(this.world, p, fox, CONFIG.share.range)) return false;
		this.view = { ...fox, state: 'following', leader: p.id };
		this.steps = [{ x: fox.x, y: fox.y }, { x: p.x, y: p.y }];
		return true;
	}

	reveal(wave: number): void {
		if (this.view.state !== 'home' || this.view.cache) return;
		this.view.cache = { ...cacheSpot(this.world, wave), progress: 0, helpers: [] };
	}

	update(players: Map<string, SimPlayer>, dt: number, wave: number, fuel: number) {
		const fox = this.view;
		if (fox.state === 'following') {
			const p = players.get(fox.leader);
			if (!p || p.state !== 'ok') {
				this.view = { state: 'lost', x: fox.x, y: fox.y };
				this.steps = [];
				return;
			}
			// Follow the actual turns of the leader, including the narrow doorway.
			const last = this.steps.at(-1)!;
			if (distance(p, last) >= 3) this.steps.push({ x: p.x, y: p.y });
			let gap = CONFIG.pip.followGap;
			for (let i = this.steps.length - 1; i > 0; i--) {
				const a = this.steps[i], b = this.steps[i - 1];
				const length = distance(a, b);
				if (length < gap) { gap -= length; continue; }
				fox.x = a.x + (b.x - a.x) * gap / length;
				fox.y = a.y + (b.y - a.y) * gap / length;
				this.steps.splice(0, i, { x: fox.x, y: fox.y });
				break;
			}
			if (fuel > 0 && p.connected && insideCabin(this.world, p.x, p.y)
				&& distance(p, this.world.hearth) < CONFIG.hearthFeedRange) {
				this.view = { state: 'home', x: this.world.hearth.x - 57, y: this.world.hearth.y + 3 };
				this.steps = [];
				this.reveal(wave);
				return { kind: 'foxHome', by: p.id } as const;
			}
		}
		if (fox.state !== 'home' || !fox.cache) return;
		const cache = fox.cache;
		const diggers = [...players.values()].filter(p => p.connected && p.state === 'ok' && !p.bot && !p.dragging
			&& p.digTicks > 0 && p.slots.includes(null) && withinReach(this.world, p, cache, CONFIG.pip.cacheRange));
		// Preserve arrival order even if the first digger leaves before the final tick.
		cache.helpers = cache.helpers.filter(id => diggers.some(p => p.id === id));
		for (const p of diggers) if (!cache.helpers.includes(p.id)) cache.helpers.push(p.id);
		if (!diggers.length) { cache.progress = 0; return; }
		cache.progress += dt * diggers.length / CONFIG.pip.digSeconds;
		if (cache.progress < 1 - 1e-8) return;
		const finder = players.get(cache.helpers[0])!;
		finder.slots[finder.slots.indexOf(null)] = 'coal';
		delete fox.cache;
		return { kind: 'dug', by: finder.id } as const;
	}
}
