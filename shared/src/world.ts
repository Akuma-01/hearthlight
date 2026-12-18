import { CONFIG } from './config';
import { mulberry32 } from './rng';

export interface Circle { x: number; y: number; r: number; }
export interface Rect { x: number; y: number; w: number; h: number; }

export interface World {
	seed: number;
	size: number;
	trees: Circle[];
	walls: Rect[];
	cabin: Rect;
	hearth: { x: number; y: number };
	door: { x: number; y: number };
	grid: Map<number, Circle[]>;
}

const CELL = 120;
const key = (cx: number, cy: number) => cx * 1000 + cy;

export function buildWorld(seed: number): World {
	const { size, treeCount, cabinClear } = CONFIG.world;
	const { w, h, wall, door } = CONFIG.cabin;
	const rand = mulberry32(seed);
	const c = size / 2;
	const cabin = { x: c - w / 2, y: c - h / 2, w, h };
	const doorHalf = door / 2;
	const walls: Rect[] = [
		{ x: cabin.x, y: cabin.y, w, h: wall },
		{ x: cabin.x, y: cabin.y, w: wall, h },
		{ x: cabin.x + w - wall, y: cabin.y, w: wall, h },
		{ x: cabin.x, y: cabin.y + h - wall, w: w / 2 - doorHalf, h: wall },
		{ x: c + doorHalf, y: cabin.y + h - wall, w: w / 2 - doorHalf, h: wall },
	];
	const trees: Circle[] = [];
	let guard = 0;
	while (trees.length < treeCount && guard++ < treeCount * 20) {
		const x = 40 + rand() * (size - 80);
		const y = 40 + rand() * (size - 80);
		const d = Math.hypot(x - c, y - c);
		if (d < cabinClear) continue;
		if (Math.abs(x - c) < 50 && y > c && y < c + cabinClear + 140) continue;
		const r = 14 + rand() * 16;
		if (trees.some((t) => Math.hypot(t.x - x, t.y - y) < t.r + r + 26)) continue;
		trees.push({ x, y, r });
	}
	const grid = new Map<number, Circle[]>();
	for (const t of trees) {
		const k = key(Math.floor(t.x / CELL), Math.floor(t.y / CELL));
		if (!grid.has(k)) grid.set(k, []);
		grid.get(k)!.push(t);
	}
	return {
		seed, size, trees, walls, cabin, grid,
		hearth: { x: c, y: c - 20 },
		door: { x: c, y: cabin.y + h + 18 },
	};
}

export function nearbyTrees(world: World, x: number, y: number): Circle[] {
	const cx = Math.floor(x / CELL);
	const cy = Math.floor(y / CELL);
	const out: Circle[] = [];
	for (let i = -1; i <= 1; i++) {
		for (let j = -1; j <= 1; j++) {
			const list = world.grid.get(key(cx + i, cy + j));
			if (list) out.push(...list);
		}
	}
	return out;
}

export function insideCabin(world: World, x: number, y: number): boolean {
	const { cabin } = world;
	return x > cabin.x && x < cabin.x + cabin.w && y > cabin.y && y < cabin.y + cabin.h;
}

export function isBlocked(world: World, x: number, y: number, r: number): boolean {
	if (x < r || y < r || x > world.size - r || y > world.size - r) return true;
	for (const t of nearbyTrees(world, x, y)) {
		if (Math.hypot(t.x - x, t.y - y) < t.r + r) return true;
	}
	for (const wl of world.walls) {
		const nx = Math.max(wl.x, Math.min(x, wl.x + wl.w));
		const ny = Math.max(wl.y, Math.min(y, wl.y + wl.h));
		if (Math.hypot(nx - x, ny - y) < r) return true;
	}
	return false;
}

// A short interaction must not cross a cabin wall or a tree trunk.
export function withinReach(world: World, from: { x: number; y: number }, to: { x: number; y: number }, range: number): boolean {
	const length = Math.hypot(to.x - from.x, to.y - from.y);
	if (length > range) return false;
	for (let d = 0; d < length; d += 5) {
		if (isBlocked(world, from.x + (to.x - from.x) * d / length, from.y + (to.y - from.y) * d / length, 3)) return false;
	}
	return true;
}
