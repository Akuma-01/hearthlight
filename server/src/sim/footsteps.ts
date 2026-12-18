import { CONFIG } from '../../../shared/src/config';
import type { TrackPoint } from '../../../shared/src/protocol';

type Point = { x: number; y: number };

function distanceToSegment(p: Point, [x, y]: TrackPoint, [u, v]: TrackPoint): number {
	const dx = u - x, dy = v - y;
	const t = Math.min(1, Math.max(0, ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy || 1)));
	return Math.hypot(p.x - x - t * dx, p.y - y - t * dy);
}

export function onTrail(p: Point, path: TrackPoint[]): boolean {
	return path.some((point, i) => i > 0 && distanceToSegment(p, path[i - 1], point) <= CONFIG.home.radius);
}

// Keep an outbound trail, erasing loops as the walker doubles back.
// For unusually long trips simplify the flattest bend, keeping both endpoints.
export class Footsteps {
	private points: TrackPoint[] = [];

	record(p: Point, inCabin: boolean): void {
		const points = this.points;
		if (inCabin) { points.length = 0; return; }
		const last = points.at(-1);
		if (last && Math.hypot(last[0] - p.x, last[1] - p.y) < CONFIG.home.spacing) return;
		const loop = points.findIndex(([x, y]) => Math.hypot(x - p.x, y - p.y) < CONFIG.home.spacing);
		if (loop >= 0) points.length = loop + 1;
		points.push([Math.round(p.x), Math.round(p.y)]);
		if (points.length <= CONFIG.home.maxPoints) return;
		let best = Infinity, remove = 1;
		for (let i = 1; i < points.length - 1; i++) {
			const [x, y] = points[i];
			const error = distanceToSegment({ x, y }, points[i - 1], points[i + 1]);
			if (error < best) { best = error; remove = i; }
		}
		points.splice(remove, 1);
	}

	freeze(door: Point, runner: Point): TrackPoint[] {
		return [[door.x, door.y], ...this.points, [Math.round(runner.x), Math.round(runner.y)]];
	}
}
