import { CONFIG, type ModifierId } from '../../shared/src/config';
import { step, type MoverState } from '../../shared/src/movement';
import type { PlayerView, Snapshot } from '../../shared/src/protocol';
import type { World } from '../../shared/src/world';

export interface PendingInput { seq: number; dx: number; dy: number; act: boolean; }

const DT = 1 / CONFIG.tickHz;

export class Predictor {
	me: MoverState = { x: 0, y: 0, warmth: 100, state: 'ok', dragging: false };
	prev = { x: 0, y: 0 };
	pending: PendingInput[] = [];
	seq = 0;
	errX = 0;
	errY = 0;
	modifier: ModifierId | null = null;
	initialised = false;

	constructor(private world: World) { }

	setWorld(world: World): void { this.world = world; this.initialised = false; this.pending = []; }

	local(dx: number, dy: number, act: boolean): PendingInput {
		const input = { seq: ++this.seq, dx, dy, act };
		this.prev = { x: this.me.x, y: this.me.y };
		step(this.world, this.me, dx, dy, DT, this.modifier);
		this.pending.push(input);
		if (this.pending.length > 120) this.pending.shift();
		return input;
	}

	reconcile(snap: Snapshot, view: PlayerView): void {
		// A fresh predictor may be resuming a seat thousands of inputs into a match.
		this.seq = Math.max(this.seq, snap.ackSeq);
		this.modifier = snap.modifier;
		const before = { x: this.me.x, y: this.me.y };
		this.me.x = view.x;
		this.me.y = view.y;
		this.me.warmth = view.w;
		this.me.state = view.s;
		this.me.dragging = view.d;
		this.pending = this.pending.filter((p) => p.seq > snap.ackSeq);
		for (const p of this.pending) step(this.world, this.me, p.dx, p.dy, DT, this.modifier);
		if (!this.initialised) {
			this.initialised = true;
			this.prev = { x: this.me.x, y: this.me.y };
			return;
		}
		const ex = before.x - this.me.x;
		const ey = before.y - this.me.y;
		if (Math.hypot(ex, ey) < 80) { this.errX += ex; this.errY += ey; }
		this.prev.x -= ex;
		this.prev.y -= ey;
	}

	renderPos(alpha: number, frameDt: number): { x: number; y: number } {
		const decay = Math.exp(-frameDt * 12);
		this.errX *= decay;
		this.errY *= decay;
		return {
			x: this.prev.x + (this.me.x - this.prev.x) * alpha + this.errX,
			y: this.prev.y + (this.me.y - this.prev.y) * alpha + this.errY,
		};
	}
}

interface Frame { at: number; snap: Snapshot; }

export class Interpolator {
	private frames: Frame[] = [];
	delay = 150;

	push(snap: Snapshot): void {
		this.frames.push({ at: performance.now(), snap });
		if (this.frames.length > 30) this.frames.shift();
	}

	clear(): void { this.frames = []; }

	players(now: number): Map<string, PlayerView> {
		const out = new Map<string, PlayerView>();
		const t = now - this.delay;
		const f = this.frames;
		if (f.length === 0) return out;
		let a = f[0];
		let b = f[f.length - 1];
		for (let i = f.length - 1; i > 0; i--) {
			if (f[i - 1].at <= t) { a = f[i - 1]; b = f[i]; break; }
		}
		const span = Math.max(1, b.at - a.at);
		const k = Math.max(0, Math.min(1, (t - a.at) / span));
		const prev = new Map(a.snap.players.map((p) => [p.id, p]));
		for (const p of b.snap.players) {
			const q = prev.get(p.id);
			if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 150) { out.set(p.id, p); continue; }
			out.set(p.id, { ...p, x: q.x + (p.x - q.x) * k, y: q.y + (p.y - q.y) * k });
		}
		return out;
	}
}
