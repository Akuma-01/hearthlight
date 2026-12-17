import { CONFIG, type ModifierId, type PlayerState } from './config';
import { type World, isBlocked, nearbyTrees } from './world';

export interface MoverState {
	x: number;
	y: number;
	warmth: number;
	state: PlayerState;
	dragging: boolean;
}

export function speedFactor(p: MoverState): number {
	if (p.state === 'spirit') return CONFIG.spirit.speed;
	if (p.state === 'downed') return 0;
	const { slowStart, slowMin } = CONFIG.warmth;
	let f = 1;
	if (p.warmth < slowStart) {
		const t = Math.max(0, (p.warmth - 1) / (slowStart - 1));
		f = slowMin + (1 - slowMin) * t;
	}
	if (p.dragging) f *= CONFIG.downed.dragSpeed;
	return f;
}

export function normalise(dx: number, dy: number): [number, number] {
	const len = Math.hypot(dx, dy);
	if (len < 1e-6 || !Number.isFinite(len)) return [0, 0];
	if (len <= 1) return [dx, dy];
	return [dx / len, dy / len];
}

export function step(world: World, p: MoverState, dx: number, dy: number, dt: number, modifier: ModifierId | null): void {
	[dx, dy] = normalise(dx, dy);
	if (dx === 0 && dy === 0) return;
	let speed = CONFIG.playerSpeed * speedFactor(p);
	if (modifier === 'headwind_gust' && p.state !== 'spirit') {
		const hx = world.hearth.x - p.x;
		const hy = world.hearth.y - p.y;
		const d = Math.hypot(hx, hy) || 1;
		if ((dx * hx + dy * hy) / d > 0.3) speed *= CONFIG.headwindSlow;
	}
	const r = CONFIG.playerRadius;
	const mx = dx * speed * dt;
	const my = dy * speed * dt;
	if (p.state === 'spirit') {
		p.x = clamp(p.x + mx, r, world.size - r);
		p.y = clamp(p.y + my, r, world.size - r);
		return;
	}
	if (!isBlocked(world, p.x + mx, p.y, r)) p.x += mx;
	if (!isBlocked(world, p.x, p.y + my, r)) p.y += my;
	pushOut(world, p, r);
}

function pushOut(world: World, p: MoverState, r: number): void {
	for (const t of nearbyTrees(world, p.x, p.y)) {
		const d = Math.hypot(p.x - t.x, p.y - t.y);
		if (d < t.r + r && d > 0) {
			const k = (t.r + r - d) / d;
			p.x += (p.x - t.x) * k;
			p.y += (p.y - t.y) * k;
		}
	}
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
