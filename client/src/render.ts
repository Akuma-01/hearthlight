import { CONFIG, lightRadius, type ItemKind, type MarkKind, type Phase } from '../../shared/src/config';
import { paintFox, paintCache, paw } from './fox';
import { paintDawn } from './dawn';
import type { Snapshot, ItemView, LanternView, PlayerView } from '../../shared/src/protocol';
import { mulberry32 } from '../../shared/src/rng';
import type { World } from '../../shared/src/world';

export const PLAYER_COLORS = ['#e8833a', '#5fb0e8', '#9ad86a', '#d98ae0'];

export interface Mark { x: number; y: number; kind: MarkKind; color: string; until: number; }
export interface Pulse { x: number; y: number; angle: number; at: number; }

export interface Scene {
	now: number;
	dt: number;
	me: PlayerView | null;
	mePos: { x: number; y: number };
	target?: { x: number; y: number };
	home: Snapshot['home'];
	fox: Snapshot['fox'];
	rack: Snapshot['rack'];
	strides: Map<string, number>;
	players: PlayerView[];
	colorOf: (id: string) => string;
	items: ItemView[];
	lanterns: LanternView[];
	sled: { x: number; y: number; open: boolean } | null;
	fuel: number;
	phase: Phase;
	wave: number;
	wavesSurvived: number;
	gust: 'none' | 'warning' | 'active';
	marks: Mark[];
	pulses: Pulse[];
	inCabin: boolean;
	feedFlash: number;
	facing: Map<string, number>;
	aim: number | null;
}

interface Flame { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; }
interface Flake { x: number; y: number; z: number; s: number; }

const VIEW = 950;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const TILT = 0.78;
const WALL_H = 30;
const PINE_BASE = 194 / 200;

interface WallChunk { x0: number; x1: number; y0: number; y1: number; }

export class Renderer {
	private ctx: CanvasRenderingContext2D;
	private dark = document.createElement('canvas');
	private dctx = this.dark.getContext('2d')!;
	private ground: CanvasPattern | null = null;
	private treeSprites: HTMLCanvasElement[] = [];
	private cabinSprite: HTMLCanvasElement | null = null;
	private wallChunks: WallChunk[] = [];
	private world: World | null = null;
	private flames: Flame[] = [];
	private flakes: Flake[] = [];
	private w = 0;
	private h = 0;
	private zoom = 1;
	private dpr = 1;
	private cam = { x: 0, y: 0 };
	private pip = { x: 0, y: 0, right: true, stride: 0 };
	private dawnPainted = false;
	private flicker = 1;
	private flickerTarget = 1;

	constructor(private canvas: HTMLCanvasElement) {
		this.ctx = canvas.getContext('2d')!;
		this.resize();
		addEventListener('resize', () => this.resize());
		for (let i = 0; i < 700; i++) this.flakes.push({ x: Math.random(), y: Math.random(), z: 0.3 + Math.random() * 0.9, s: Math.random() });
		this.ground = this.makeGround();
		for (let i = 0; i < 6; i++) this.treeSprites.push(this.makePine(i));
	}

	resize(): void {
		this.dawnPainted = false;
		this.dpr = Math.min(2, devicePixelRatio || 1);
		this.w = innerWidth;
		this.h = innerHeight;
		this.canvas.width = Math.floor(this.w * this.dpr);
		this.canvas.height = Math.floor(this.h * this.dpr);
		this.dark.width = Math.ceil(this.w / 2);
		this.dark.height = Math.ceil(this.h / 2);
		this.zoom = Math.max(this.w, this.h) / VIEW;
	}

	setWorld(world: World): void {
		this.dawnPainted = false;
		this.world = world;
		this.flames.length = 0;
		this.cabinSprite = this.makeCabin(world);
		this.wallChunks = [];
		for (const wl of world.walls) {
			const along = wl.w >= wl.h;
			const n = Math.ceil((along ? wl.w : wl.h) / 22);
			for (let i = 0; i < n; i++) {
				if (along) this.wallChunks.push({ x0: wl.x + (i * wl.w) / n, x1: wl.x + ((i + 1) * wl.w) / n, y0: wl.y, y1: wl.y + wl.h });
				else this.wallChunks.push({ x0: wl.x, x1: wl.x + wl.w, y0: wl.y + (i * wl.h) / n, y1: wl.y + ((i + 1) * wl.h) / n });
			}
		}
	}

	screenToWorldAngle(mx: number, my: number): number {
		if (!this.world) return 0;
		const h = this.world.hearth;
		const [sx, sy] = this.proj(h.x, h.y);
		return Math.atan2((my - sy) / TILT, mx - sx);
	}

	// ------------------------------------------------------------ frame

	draw(s: Scene): void {
		const ctx = this.ctx;
		const world = this.world;
		ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		if (!world) {
			this.drawTitleBackdrop(s.now, s.dt);
			return;
		}
		this.cam.x += (s.mePos.x - this.cam.x) * Math.min(1, s.dt * 10);
		this.cam.y += (s.mePos.y - this.cam.y) * Math.min(1, s.dt * 10);
		if (Math.hypot(s.mePos.x - this.cam.x, s.mePos.y - this.cam.y) > 300) { this.cam.x = s.mePos.x; this.cam.y = s.mePos.y; }

		this.flickerTarget += (Math.random() - 0.5) * 0.08;
		this.flickerTarget = Math.max(0.94, Math.min(1.05, this.flickerTarget));
		this.flicker += (this.flickerTarget - this.flicker) * 0.25;

		const z = this.zoom;
		const flat = () => {
			ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
			ctx.translate(this.w / 2, this.h / 2);
			ctx.scale(z, z * TILT);
			ctx.translate(-this.cam.x, -this.cam.y);
		};
		ctx.save();
		flat();
		ctx.fillStyle = this.ground!;
		ctx.fillRect(this.cam.x - this.w / z, this.cam.y - this.h / (z * TILT), (this.w / z) * 2, (this.h / (z * TILT)) * 2);
		if (this.cabinSprite) ctx.drawImage(this.cabinSprite, world.cabin.x - 40, world.cabin.y - 40);
		this.drawHearthBed(s);
		if (s.rack) {
			ctx.save();
			ctx.translate(world.hearth.x + 65, world.hearth.y - 29);
			ctx.fillStyle = '#281823'; ctx.fillRect(-21, -13, 42, 26);
			ctx.fillStyle = '#935732'; ctx.fillRect(-19, -10, 38, 20);
			s.rack.forEach((item, i) => {
				ctx.save();
				ctx.translate(i % 2 ? 9 : -9, i < 2 ? -5 : 5);
				ctx.scale(.66, .7);
				ctx.rotate(-.5);
				drawItem(ctx, item, 0, 0, s.now);
				ctx.restore();
			});
			ctx.restore();
		}
		for (const it of s.items) drawItem(ctx, it.k, it.x, it.y, s.now);
		if (s.sled) this.drawSled(s.sled);
		this.drawContactShadows(s);
		this.drawFireShadows(s);
		for (const p of s.players) if (p.s === 'downed') this.drawDowned(p, s);
		ctx.restore();

		this.drawUpright(s);
		this.drawDarkness(s);

		ctx.save();
		flat();
		this.drawGlow(s);
		this.drawPulses(s);
		if (s.aim !== null) this.drawAim(s);
		ctx.restore();
		ctx.save();
		for (const p of s.players) if (p.s === 'spirit') this.drawSpirit(p, s);
		this.drawMarks(s);
		this.drawLabels(s);
		this.drawIndicators(s);
		ctx.restore();
		ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

		this.drawSnow(s);
		this.drawGust(s);
		this.drawFrost(s);
		if (s.home) {
			ctx.save();
			flat();
			this.drawTrail(s);
			// The trail cuts through the whiteout, but stays under the runner's boots.
			const runner = s.players.find(p => p.id === s.home!.runner);
			if (runner?.s === 'ok') this.drawPlayer(runner, s);
			ctx.restore();
		}
		this.drawEdgeArrows(s);
	}

	drawDawn(time: number, players: PlayerView[], colorOf: Scene['colorOf'], rescued: boolean): void {
		if (this.dawnPainted) return;
		this.dawnPainted = reducedMotion.matches || time >= 9;
		this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		const crew = players.filter(p => p.s === 'ok');
		paintDawn(this.ctx, this.w, this.h, reducedMotion.matches ? 7 : Math.max(0, time), this.treeSprites, crew.length,
			(i, direction, step) => this.paintPlayer(this.ctx, crew[i].sl, colorOf(crew[i].id), direction, step, time * 1000), false, rescued);
	}

	paintPostcardScene(ctx: CanvasRenderingContext2D, width: number, height: number, coats: string[], storm: boolean, rescued: boolean): void {
		// A portrait of the whole crew, including players who fell before dawn.
		paintDawn(ctx, width, height, 7, this.treeSprites, coats.length,
			(i, facing) => this.paintPlayer(ctx, [], coats[i], facing, 0, 0), storm, rescued);
	}

	private drawTrail(s: Scene): void {
		const h = s.home!;
		const runner = s.players.find(p => p.id === h.runner);
		if (!runner) return;
		const ctx = this.ctx;
		const t = reducedMotion.matches ? 0 : s.now / 1000;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		if (h.kind === 'trail') {
			const path = new Path2D();
			for (const [x, y] of h.path) path.lineTo(x, y);
			for (const [width, color] of [[CONFIG.home.radius * 2, '#ffc14b16'], [48, '#ffbc391c'], [33, '#ff9a2733'], [21, '#ff86184a'], [2, '#ffec9880']] as const) {
				ctx.strokeStyle = color;
				ctx.lineWidth = width;
				ctx.stroke(path);
			}
			// Walk the polyline towards the door, spacing prints by distance.
			let next = 10, n = 0;
			for (let i = h.path.length - 1; i > 0; i--) {
				const [x, y] = h.path[i];
				const [u, v] = h.path[i - 1];
				const len = Math.hypot(u - x, v - y);
				while (next < len) {
					const k = next / len;
					ctx.save();
					ctx.translate(x + (u - x) * k, y + (v - y) * k);
					ctx.rotate(Math.atan2(v - y, u - x));
					const side = n % 2 ? 1 : -1;
					ctx.translate(0, side * 5);
					ctx.fillStyle = '#994110';
					ctx.beginPath(); ctx.roundRect(-7, -4, 14, 8, 4); ctx.fill();
					ctx.fillStyle = '#fff7c6';
					ctx.beginPath(); ctx.roundRect(-1, -3, 7, 6, 2); ctx.fill();
					ctx.fillRect(-5, -2.5, 3, 5);
					const spark = (1 + Math.sin(n * .62 - t * 6)) / 2;
					ctx.globalAlpha = spark;
					ctx.fillStyle = '#fffadd';
					ctx.beginPath(); ctx.arc(0, side * (7 + spark * 8), 2.6, 0, Math.PI * 2); ctx.fill();
					if (n % 4 === 2) {
						ctx.strokeStyle = '#fff9cc'; ctx.lineWidth = 3;
						ctx.beginPath(); ctx.moveTo(7, -side * 10); ctx.lineTo(12, -side * 5); ctx.lineTo(7, 0); ctx.stroke();
					}
					ctx.restore();
					next += 19;
					n++;
				}
				next -= len;
			}
		}
		ctx.strokeStyle = h.kind === 'call' ? '#ffbb57' : h.sheltered ? '#fff4a5' : '#ff8e7a';
		ctx.lineWidth = 2;
		ctx.beginPath(); ctx.arc(runner.x, runner.y, 20 + Math.sin(t * 5) * 3, 0, 2 * Math.PI); ctx.stroke();
	}

	private proj(x: number, y: number, lift = 0): [number, number] {
		return [(x - this.cam.x) * this.zoom + this.w / 2, ((y - this.cam.y) * TILT - lift) * this.zoom + this.h / 2];
	}

	private toScreen(x: number, y: number): [number, number] {
		return this.proj(x, y);
	}

	private upright(x: number, y: number, lift = 0): void {
		const [sx, sy] = this.proj(x, y, lift);
		const k = this.dpr * this.zoom;
		this.ctx.setTransform(k, 0, 0, k, this.dpr * sx, this.dpr * sy);
	}

	private visible(x: number, y: number, pad = 60): boolean {
		const [sx, sy] = this.toScreen(x, y);
		return sx > -pad && sy > -pad && sx < this.w + pad && sy < this.h + pad;
	}

	// ------------------------------------------------------------ world layers

	private drawUpright(s: Scene): void {
		const world = this.world!;
		const list: { y: number; f: () => void }[] = [];
		const sway = reducedMotion.matches ? 0 : Math.sin(s.now / 900) * (1 + s.wave * 0.5);
		for (let i = 0; i < world.trees.length; i++) {
			const t = world.trees[i];
			if (!this.visible(t.x, t.y, 240)) continue;
			list.push({ y: t.y, f: () => this.drawPine(t, i, s, sway) });
		}
		for (const c of this.wallChunks) if (this.visible((c.x0 + c.x1) / 2, c.y1, 120)) list.push({ y: c.y1, f: () => this.drawWallChunk(c) });
		const back = world.cabin.y + CONFIG.cabin.wall;
		const lit = s.fuel > 0;
		for (const offset of [-55, 0, 55]) list.push({ y: back + 1, f: () => {
			this.upright(world.hearth.x + offset, back);
			const ctx = this.ctx;
			ctx.fillStyle = '#301c23';
			ctx.fillRect(-14, -28, 28, 25);
			const frosted = !!offset && !s.wavesSurvived;
			ctx.fillStyle = frosted ? '#698bac' : lit ? '#ffac39' : '#4b6280';
			for (const x of [-11, 1]) for (const y of [-25, -15]) ctx.fillRect(x, y, 10, 8);
			ctx.fillStyle = '#a06032'; ctx.fillRect(-16,-7,32,3);
			ctx.fillStyle = '#e3f2ff'; ctx.fillRect(-16,-30,32,4);
			if (frosted) {
				ctx.fillStyle = '#d7f7ffb0';
				for (const x of [-11, 1]) {
					ctx.fillRect(x, -25, 10, 3);
					ctx.beginPath(); ctx.moveTo(x, -22); ctx.lineTo(x + 2, -17); ctx.lineTo(x + 6, -22); ctx.fill();
				}
			} else if (lit) {
				const glow = ctx.createRadialGradient(0,-16,0,0,-16,34);
				glow.addColorStop(0, '#ffde7a70'); glow.addColorStop(1, '#ff921400');
				ctx.fillStyle = glow; ctx.fillRect(-34,-50,68,68);
			}
		} });
		if (s.wavesSurvived >= 2) {
			const porch = world.cabin.y + world.cabin.h;
			for (const side of [-1, 1]) list.push({ y: porch + 1, f: () => {
				this.upright(world.hearth.x + side * 44, porch);
				this.drawPorchLamp(lit);
			} });
		}
		if (s.wavesSurvived >= 3) list.push({ y: back + 2, f: () => {
			this.upright(world.hearth.x, back, WALL_H + 13);
			this.drawGarland(s, lit);
		} });
		if (s.fox) {
			const fox = s.fox, pip = this.pip;
			const dx = fox.x - pip.x, dy = fox.y - pip.y;
			const moving = fox.state === 'following' && Math.hypot(dx, dy) < 80;
			const k = moving ? 1 - Math.exp(-18 * s.dt) : 1;
			pip.x += dx * k; pip.y += dy * k;
			if (!moving) pip.right = fox.state === 'home' || fox.x < world.hearth.x;
			else if (Math.abs(dx) > 1) pip.right = dx > 0;
			const travel = Math.hypot(dx, dy) * k;
			const time = reducedMotion.matches ? 0 : s.now / 1000;
			pip.stride += travel / 6;
			list.push({ y: pip.y, f: () => {
				this.upright(pip.x, pip.y);
				paintFox(this.ctx, time, fox.state, pip.right, moving && travel > .1 && time ? Math.sin(pip.stride) : 0);
			} });
			const cache = fox.state === 'home' && fox.cache;
			if (cache) list.push({ y: cache.y - CONFIG.pip.cacheRange - 1, f: () => {
				this.upright(cache.x, cache.y);
				paintCache(this.ctx, time, cache.progress);
			} });
		}
		for (const p of s.players) if (p.s === 'ok') list.push({ y: p.id === s.me?.id ? s.mePos.y : p.y, f: () => this.drawPlayer(p, s) });
		for (const l of s.lanterns) list.push({ y: l.y, f: () => this.drawLanternPost(l, s) });
		list.push({ y: world.hearth.y + 1, f: () => this.drawFlames(s) });
		list.sort((a, b) => a.y - b.y);
		for (const d of list) d.f();
		this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		this.ctx.globalAlpha = 1;
	}

	private drawPorchLamp(lit: boolean): void {
		const c = this.ctx;
		c.fillStyle = '#351d24';
		c.fillRect(-4, -31, 8, 30);
		c.fillRect(-9, -40, 18, 20);
		c.fillStyle = '#bf753c'; c.fillRect(-7, -39, 14, 16);
		c.fillStyle = lit ? '#ffe994' : '#605569'; c.fillRect(-5, -37, 10, 12);
		c.fillStyle = '#392333';
		c.beginPath(); c.moveTo(-11, -39); c.lineTo(0, -49); c.lineTo(11, -39); c.fill();
		c.fillStyle = '#e0effa';
		c.beginPath(); c.ellipse(0, -45, 8, 3, 0, 0, Math.PI * 2); c.fill();
		if (lit) {
			const halo = c.createRadialGradient(0, -31, 1, 0, -31, 32);
			halo.addColorStop(0, '#ffdf7980'); halo.addColorStop(1, '#ff982300');
			c.fillStyle = halo; c.fillRect(-32, -63, 64, 64);
		}
	}

	private drawGarland(s: Scene, lit: boolean): void {
		const c = this.ctx;
		c.save();
		const time = reducedMotion.matches ? 0 : s.now / 700;
		for (const side of [-1, 1]) {
			for (let i = 0; i <= 28; i++) {
				const x = side * i * 3, y = Math.sin(i * Math.PI / 28) * 11;
				c.fillStyle = i % 2 ? '#18403e' : '#276354';
				c.beginPath(); c.ellipse(x, y, 6, 3.5, side * .7, 0, Math.PI * 2); c.fill();
				if (i % 4 !== 2) continue;
				c.fillStyle = lit ? ['#ff7973', '#ffe078', '#8cedce'][(i >> 2) % 3] : '#7b6065';
				c.beginPath(); c.arc(x, y + 4, 3, 0, Math.PI * 2); c.fill();
				if (lit) {
					c.fillStyle = '#fff8c9';
					c.beginPath(); c.arc(x, y + 4, 1.4 + .6 * Math.sin(i + time), 0, Math.PI * 2); c.fill();
				}
			}
		}
		if (s.wavesSurvived >= 4) {
			c.translate(0, -4);
			if (lit) {
				const halo = c.createRadialGradient(0, 0, 2, 0, 0, 38);
				halo.addColorStop(0, '#ffdf79df'); halo.addColorStop(1, '#ff942300');
				c.fillStyle = halo; c.fillRect(-38, -38, 76, 76);
			}
			c.beginPath();
			for (let i = 0; i < 10; i++) {
				const radius = i % 2 ? 6 : 14;
				const a = i * Math.PI / 5;
				c.lineTo(radius * Math.sin(a), -radius * Math.cos(a));
			}
			c.closePath();
			c.fillStyle = lit ? '#fff2a2' : '#b79a65'; c.fill();
			c.lineWidth = 1.8; c.strokeStyle = '#df862c'; c.stroke();
		}
		c.restore();
	}

	private drawPine(t: { x: number; y: number; r: number }, i: number, s: Scene, sway: number): void {
		const ctx = this.ctx;
		const spr = this.treeSprites[i % this.treeSprites.length];
		const w = t.r * 3.1;
		const h = (w * spr.height) / spr.width;
		let alpha = 1;
		if (s.me && s.me.s !== 'spirit') {
			const m = s.mePos;
			if (t.y > m.y - 4 && (t.y - m.y) * TILT < h * 0.9 && Math.abs(m.x - t.x) < w * 0.42 + 8) alpha = 0.35;
		}
		const objective = s.fox?.state === 'home' ? s.fox.cache : s.fox;
		if (objective && t.y > objective.y && (t.y - objective.y) * TILT < h && Math.abs(objective.x - t.x) < w * .5) alpha = .28;
		this.upright(t.x, t.y);
		ctx.globalAlpha = alpha;
		ctx.transform(1, 0, -sway * 0.012 * (t.r / 30), 1, 0, 0);
		ctx.drawImage(spr, -w / 2, -h * PINE_BASE, w, h);
		ctx.globalAlpha = 1;
	}

	private drawWallChunk(c: WallChunk): void {
		const ctx = this.ctx;
		ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		const up = WALL_H * this.zoom;
		const [ax, ay] = this.proj(c.x0, c.y1);
		const [bx] = this.proj(c.x1, c.y1);
		const [, ty] = this.proj(c.x0, c.y0);
		const w = bx - ax + 0.6;
		ctx.fillStyle = '#5b3b22';
		ctx.fillRect(ax, ay - up, w, up);
		ctx.fillStyle = 'rgba(20, 10, 4, 0.35)';
		ctx.fillRect(ax, ay - up * 0.22, w, up * 0.22);
		ctx.strokeStyle = 'rgba(25, 14, 8, 0.6)';
		ctx.lineWidth = Math.max(1, this.zoom * 0.6);
		ctx.beginPath();
		for (let k = 1; k < 4; k++) { const y = ay - (up * k) / 4; ctx.moveTo(ax, y); ctx.lineTo(ax + w, y); }
		ctx.stroke();
		ctx.fillStyle = '#d9e2ee';
		ctx.fillRect(ax, ty - up, w, ay - ty + 1);
		ctx.fillStyle = '#eef8ff';
		ctx.beginPath();
		ctx.ellipse(ax + w / 2, ty - up + 1, w * .53, 3 + Math.sin(c.x0 + c.y0), 0, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = '#9fadc2';
		ctx.fillRect(ax, ay - up - 1.5, w, 2);
	}

	private drawFireShadows(s: Scene): void {
		if (s.fuel <= 0) return;
		const ctx = this.ctx;
		const h = this.world!.hearth;
		const reach = lightRadius(s.fuel) * 1.25;
		const casters: { x: number; y: number; r: number }[] = [];
		for (const t of this.world!.trees) if (this.visible(t.x, t.y, 200)) casters.push(t);
		for (const p of s.players) if (p.s === 'ok') casters.push({ ...(p.id === s.me?.id ? s.mePos : p), r: 10 });
		ctx.save();
		for (const t of casters) {
			const dx = t.x - h.x;
			const dy = t.y - h.y;
			const d = Math.hypot(dx, dy);
			if (d < 30 || d > reach) continue;
			const strength = (1 - d / reach) * 0.55 * this.flicker;
			const ux = dx / d;
			const uy = dy / d;
			const len = t.r * (1.6 + d / 90);
			const px = -uy * t.r * 0.95;
			const py = ux * t.r * 0.95;
			const g = ctx.createLinearGradient(t.x, t.y, t.x + ux * len, t.y + uy * len);
			g.addColorStop(0, `rgba(20, 16, 30, ${strength})`);
			g.addColorStop(1, 'rgba(20, 16, 30, 0)');
			ctx.fillStyle = g;
			ctx.beginPath();
			ctx.moveTo(t.x + px, t.y + py);
			ctx.lineTo(t.x + ux * len + px * 1.5, t.y + uy * len + py * 1.5);
			ctx.lineTo(t.x + ux * len - px * 1.5, t.y + uy * len - py * 1.5);
			ctx.lineTo(t.x - px, t.y - py);
			ctx.closePath();
			ctx.fill();
		}
		ctx.restore();
	}

	private drawHearthBed(s: Scene): void {
		const ctx = this.ctx;
		const h = this.world!.hearth;
		const heat = s.fuel / 100;
		ctx.save();
		const g = ctx.createRadialGradient(h.x, h.y, 2, h.x, h.y, 26);
		g.addColorStop(0, `rgba(255, ${140 + heat * 100}, 60, ${0.4 + heat * 0.6})`);
		g.addColorStop(0.6, `rgba(160, 50, 20, ${0.3 + heat * 0.5})`);
		g.addColorStop(1, 'rgba(40, 20, 15, 1)');
		ctx.fillStyle = g;
		ctx.beginPath();
		ctx.arc(h.x, h.y, 24, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	}

	private drawFlames(s: Scene): void {
		const ctx = this.ctx;
		const h = this.world!.hearth;
		const heat = s.fuel / 100;
		const rate = s.fuel <= 0 || reducedMotion.matches ? 0 : 1 + heat * 3 + s.feedFlash * 12;
		for (let i = Math.random(); i < rate * s.dt * 10; i++) {
			const a = Math.random() * Math.PI * 2;
			const r = Math.random() * (6 + heat * 12);
			const max = 0.4 + Math.random() * 0.6 * (0.5 + heat);
			this.flames.push({ x: h.x + Math.cos(a) * r, y: h.y + Math.sin(a) * r * 0.6, vx: (Math.random() - 0.5) * 12, vy: -20 - Math.random() * 40 * (0.4 + heat), life: max, max, size: 3 + Math.random() * 5 * (0.4 + heat) });
		}
		if (!reducedMotion.matches && Math.random() < heat * 18 * s.dt) {
			this.flames.push({ x: h.x + (Math.random() - 0.5) * 10, y: h.y, vx: (Math.random() - 0.5) * 50 + s.wave * 8, vy: -60 - Math.random() * 60, life: 1.4, max: 1.4, size: 1.2 });
		}
		this.upright(h.x, h.y);
		ctx.save();
		if (s.fuel > 0) {
			const t = reducedMotion.matches ? 0 : s.now / 180;
			const height = (15 + 38 * heat + s.feedFlash * 12) * (1 + .07 * Math.sin(t * 2));
			const tongue = (x: number, width: number, length: number, fill: string) => {
				const bend = Math.sin(t + x) * width * .5;
				ctx.fillStyle = fill;
				ctx.beginPath();
				ctx.moveTo(x - width, 0);
				ctx.bezierCurveTo(x - width * 1.5, -length * .4, x + bend, -length * .6, x - bend, -length);
				ctx.bezierCurveTo(x + width, -length * .6, x + width * 1.3, -length * .2, x + width, 0);
				ctx.quadraticCurveTo(x, length * .4, x - width, 0);
				ctx.fill();
			};
			tongue(-10, 8, height * .72, '#ec5320');
			tongue(9, 9, height * .55, '#ff761a');
			tongue(0, 12, height, '#ff9817');
			tongue(-3, 9, height * .65, '#ffda3b');
			tongue(2, 6, height * .43, '#fff8ac');
		}
		ctx.translate(-h.x, -h.y);
		ctx.globalCompositeOperation = 'lighter';
		for (let i = this.flames.length - 1; i >= 0; i--) {
			const f = this.flames[i];
			f.life -= s.dt;
			if (f.life <= 0) { this.flames.splice(i, 1); continue; }
			f.x += f.vx * s.dt + Math.sin(s.now / 90 + i) * 18 * s.dt;
			f.y += f.vy * s.dt;
			const k = f.life / f.max;
			const col = k > 0.7 ? `rgba(255, 205, 120, ${k * 0.28})` : k > 0.35 ? `rgba(250, 120, 40, ${k * 0.38})` : `rgba(170, 45, 20, ${k * 0.5})`;
			ctx.fillStyle = col;
			ctx.beginPath();
			ctx.arc(f.x, f.y, f.size * (0.4 + k * 0.6), 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.restore();
	}

	private drawPlayer(p: PlayerView, s: Scene): void {
		const ctx = this.ctx;
		const color = s.colorOf(p.id);
		const cache = s.fox?.state === 'home' ? s.fox.cache : undefined;
		const index = cache?.helpers.indexOf(p.id) ?? -1;
		const face = index >= 0 && cache ? Math.atan2(cache.y - p.y, cache.x - p.x) : s.facing.get(p.id) ?? Math.PI / 2;
		const scoop = index < 0 ? 0 : reducedMotion.matches ? .65 : .55 + .45 * Math.sin(s.now / 98 + index * Math.PI);
		const step = reducedMotion.matches ? 0 : Math.sin(s.strides.get(p.id) ?? 0);
		this.upright(p.x, p.y);
		this.paintPlayer(this.ctx, p.sl, color, face, step, s.now, scoop);
	}

	private paintPlayer(ctx: CanvasRenderingContext2D, slots: PlayerView['sl'], color: string, face: number, step: number, now: number, scoop = 0): void {
		const fx = Math.cos(face);
		const front = Math.sin(face) > -0.4;
		ctx.save();
		const oval = (x: number, y: number, rx: number, ry: number, fill: string) => {
			ctx.fillStyle = fill;
			ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
		};
		const leather = '#392330';
		for (const side of [-1, 1]) {
			const x = side * (5 + 3 * fx * step);
			const y = -3 - Math.max(0, step * side * 4);
			oval(x, y, 4.5, 5, leather);
			oval(x, y - 4, 4.2, 2, '#c49a6c');
		}
		ctx.translate(fx * scoop * 4, scoop * 5 - Math.abs(step) * 2);
		oval(0, -15, 11, 11, leather);
		oval(0, -9, 11, 3.5, '#f3d2a2');
		oval(0, -16, 11, 9.5, color);
		for (const side of [-1, 1]) {
			const y = -17 + side * step * 3 + scoop * 5;
			oval(side * 10, y, 4.5, 7, color);
			oval(side * 11, y + 4, 4, 2.5, '#ffddac');
			oval(side * 11, y + 6, 4, 3.5, leather);
		}
		ctx.fillStyle = leather;
		ctx.fillRect(-9, -14, 18, 2);
		ctx.fillStyle = '#ffda71';
		ctx.fillRect(-2, -15, 4, 4);
		ctx.save();
		ctx.translate(fx * 1.5, -32);
		oval(0, 0, 14, 13, leather);
		oval(0, -1, 13.5, 12.5, color);
		if (front) {
			ctx.translate(fx * 3, 0);
			for (let i = 0; i < 16; i++) {
				const a = Math.PI * i / 8;
				oval(10.5 * Math.cos(a), 9.8 * Math.sin(a), 3.3, 3.3, i < 8 ? '#eec89a' : '#fff2d1');
			}
			oval(0, 0, 9.6, 9, '#432632');
			oval(fx, 1, 8, 6.8, '#f0ad77');
			for (const side of [-1, 1]) {
				oval(side * 3.6 + fx * 1.6, 0, 1.25, 2.2, '#22172a');
				oval(side * 5.3 + fx, 3, 1.8, 1, '#d77556');
			}
			oval(0, 7, 8.4, 2.7, '#a33835');
		} else {
			oval(-3, -7, 7, 4, '#fff4df38');
			oval(0, 8, 10, 4, '#27152c3b');
		}
		ctx.restore();
		if (!front) {
			ctx.fillStyle = '#633c30';
			ctx.beginPath(); ctx.roundRect(-9, -22, 18, 15, 4); ctx.fill();
			ctx.fillStyle = '#9d5b38'; ctx.fillRect(-8,-21,16,6);
			ctx.fillStyle = '#eeb653';
			for (const x of [-6, 3]) ctx.fillRect(x,-18,3,5);
		}
		slots.forEach((item, i) => {
			if (!item) return;
			ctx.save();
			ctx.translate(front ? (i ? 12 : -12) : 0, -12 - i * 5);
			ctx.scale(.6, .6);
			drawItem(ctx, item, 0, 0, now);
			ctx.restore();
		});
		ctx.restore();
	}

	private drawDowned(p: PlayerView, s: Scene): void {
		const ctx = this.ctx;
		const rescuer = s.players.find(other => other.id === p.draggedBy);
		ctx.save();
		ctx.translate(p.x, p.y);
		if (rescuer) {
			ctx.strokeStyle = '#ffd783';
			ctx.lineWidth = 3;
			ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(rescuer.x - p.x, rescuer.y - p.y); ctx.stroke();
		}
		ctx.rotate(.35);
		ctx.fillStyle = '#282137'; ctx.fillRect(-18, -7, 15, 14);
		ctx.fillStyle = s.colorOf(p.id);
		ctx.beginPath(); ctx.roundRect(-12,-10,23,20,7); ctx.fill();
		ctx.fillStyle = '#ffe1b1';
		ctx.beginPath(); ctx.arc(11,0,11,0,Math.PI*2); ctx.fill();
		ctx.fillStyle = '#66382d';
		ctx.beginPath(); ctx.arc(11,0,7,0,Math.PI*2); ctx.fill();
		ctx.restore();
	}

	private drawContactShadows(s: Scene): void {
		const ctx = this.ctx;
		ctx.fillStyle = 'rgba(14, 20, 36, 0.22)';
		for (const t of this.world!.trees) {
			if (!this.visible(t.x, t.y, 120)) continue;
			ctx.beginPath();
			ctx.ellipse(t.x + 3, t.y + 2, t.r * 0.85, t.r * 0.7, 0, 0, Math.PI * 2);
			ctx.fill();
		}
		for (const p of s.players) {
			if (p.s !== 'ok') continue;
			const pos = p.id === s.me?.id ? s.mePos : p;
			ctx.beginPath();
			ctx.ellipse(pos.x + 1, pos.y + 2, 11, 10, 0, 0, Math.PI * 2);
			ctx.fill();
		}
		for (const l of s.lanterns) {
			ctx.beginPath();
			ctx.ellipse(l.x, l.y + 1, 5, 5, 0, 0, Math.PI * 2);
			ctx.fill();
		}
	}

	private drawSpirit(p: PlayerView, s: Scene): void {
		const ctx = this.ctx;
		const pos = p.id === s.me?.id ? s.mePos : p;
		const pulse = 0.8 + 0.2 * Math.sin(s.now / 300);
		this.upright(pos.x, pos.y, 14 + 4 * Math.sin(s.now / 420));
		ctx.globalCompositeOperation = 'lighter';
		const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 26 * pulse);
		g.addColorStop(0, 'rgba(200, 225, 255, 0.85)');
		g.addColorStop(0.4, 'rgba(140, 180, 255, 0.35)');
		g.addColorStop(1, 'rgba(120, 160, 255, 0)');
		ctx.fillStyle = g;
		ctx.beginPath();
		ctx.arc(0, 0, 26, 0, Math.PI * 2);
		ctx.fill();
		ctx.globalCompositeOperation = 'source-over';
	}

	private drawSled(sled: { x: number; y: number; open: boolean }): void {
		const ctx = this.ctx;
		ctx.save();
		ctx.translate(sled.x, sled.y);
		ctx.rotate(-0.25);
		ctx.strokeStyle = '#8a8f99';
		ctx.lineWidth = 3;
		ctx.beginPath();
		ctx.moveTo(-34, 16); ctx.lineTo(30, 16); ctx.quadraticCurveTo(42, 16, 40, 6);
		ctx.moveTo(-34, -16); ctx.lineTo(30, -16); ctx.quadraticCurveTo(42, -16, 40, -26);
		ctx.stroke();
		ctx.fillStyle = sled.open ? '#4a3322' : '#6b4a2e';
		ctx.fillRect(-30, -13, 56, 26);
		ctx.strokeStyle = '#2a1a10';
		ctx.lineWidth = 1.5;
		for (let i = -22; i < 26; i += 9) { ctx.beginPath(); ctx.moveTo(i, -13); ctx.lineTo(i, 13); ctx.stroke(); }
		if (!sled.open) {
			ctx.fillStyle = 'rgba(235, 242, 252, 0.85)';
			ctx.fillRect(-30, -13, 56, 8);
		}
		ctx.restore();
	}

	private drawLanternPost(l: LanternView, s: Scene): void {
		const ctx = this.ctx;
		this.upright(l.x, l.y);
		ctx.fillStyle = '#2a1d14';
		ctx.fillRect(-1.6, -30, 3.2, 30);
		ctx.fillRect(-1.6, -30, 9, 2.4);
		ctx.fillStyle = '#3a2a1c';
		ctx.fillRect(3.5, -28, 7, 10);
		const dim = l.life < 8 && Math.sin(s.now / 90) > 0.3;
		const flick = (0.85 + Math.random() * 0.15) * (dim ? 0.4 : 1);
		ctx.fillStyle = `rgba(255, 214, 130, ${flick})`;
		ctx.fillRect(4.8, -26.5, 4.4, 7);
		ctx.globalCompositeOperation = 'lighter';
		const g = ctx.createRadialGradient(7, -23, 0, 7, -23, 16);
		g.addColorStop(0, `rgba(255, 200, 110, ${0.5 * flick})`);
		g.addColorStop(1, 'rgba(255, 170, 70, 0)');
		ctx.fillStyle = g;
		ctx.fillRect(-9, -39, 32, 32);
		ctx.globalCompositeOperation = 'source-over';
	}

	// ------------------------------------------------------------ light

	private drawDarkness(s: Scene): void {
		const d = this.dctx;
		const W = this.dark.width;
		const H = this.dark.height;
		const k = 0.5 * this.zoom;
		const tx = (x: number) => (x - this.cam.x) * k + W / 2;
		const ty = (y: number, lift = 0) => ((y - this.cam.y) * TILT - lift) * k + H / 2;
		d.globalCompositeOperation = 'source-over';
		d.clearRect(0, 0, W, H);
		const base = s.phase === 'won' ? 0.26 : s.phase === 'wave' ? 0.86 : 0.77;
		d.fillStyle = `rgba(2, 19, 47, ${base})`;
		d.fillRect(0, 0, W, H);
		d.globalCompositeOperation = 'destination-out';
		const hole = (x: number, y: number, r: number, strength = 1, lift = 0) => {
			d.save();
			d.translate(tx(x), ty(y, lift));
			d.scale(1, TILT);
			const g = d.createRadialGradient(0, 0, 0, 0, 0, r * k);
			g.addColorStop(0, `rgba(0,0,0,${strength})`);
			g.addColorStop(0.55, `rgba(0,0,0,${strength * 0.92})`);
			g.addColorStop(1, 'rgba(0,0,0,0)');
			d.fillStyle = g;
			d.beginPath();
			d.arc(0, 0, r * k, 0, Math.PI * 2);
			d.fill();
			d.restore();
		};
		const blind = s.gust === 'active' && !s.inCabin && s.me?.s !== 'spirit';
		if (blind) {
			hole(s.mePos.x, s.mePos.y, CONFIG.gust.sight * 1.6, 1, 12);
		} else {
			const hr = lightRadius(s.fuel) * this.flicker;
			const h = this.world!.hearth;
			if (s.fuel > 0) hole(h.x, h.y, hr * 1.12, 1, 8);
			hole(h.x, h.y, 120, 0.6);
			for (const l of s.lanterns) hole(l.x, l.y, l.r * 1.15 * (0.95 + Math.random() * 0.05));
			for (const p of s.players) {
				const pos = p.id === s.me?.id ? s.mePos : p;
				if (p.s === 'spirit') hole(pos.x, pos.y, CONFIG.spirit.light * 1.6, 0.8, 14);
				else if (p.s === 'ok') hole(pos.x, pos.y, CONFIG.personalLight * 1.25, p.id === s.me?.id ? 0.95 : 0.7, 12);
				else hole(pos.x, pos.y, 40, 0.5);
			}
			if (s.fox && s.fox.state !== 'home') hole(s.fox.x, s.fox.y, 55, .8, 15);
			if (s.fox?.state === 'home' && s.fox.cache) hole(s.fox.cache.x, s.fox.cache.y, 55, .75, 5);
			if (s.sled && !s.sled.open) hole(s.sled.x, s.sled.y, 50, 0.35);
		}
		for (const pu of s.pulses) {
			const age = (s.now - pu.at) / 1000;
			if (age > 4) continue;
			const fade = 1 - age / 4;
			d.save();
			d.translate(tx(pu.x), ty(pu.y));
			d.scale(1, TILT);
			d.rotate(pu.angle);
			const len = CONFIG.pulse.range * k;
			const g = d.createLinearGradient(0, 0, len, 0);
			g.addColorStop(0, `rgba(0,0,0,${0.85 * fade})`);
			g.addColorStop(1, 'rgba(0,0,0,0)');
			d.fillStyle = g;
			d.beginPath();
			d.moveTo(0, 0);
			d.lineTo(len, -len * 0.16);
			d.lineTo(len, len * 0.16);
			d.closePath();
			d.fill();
			d.restore();
		}
		this.ctx.drawImage(this.dark, 0, 0, this.w, this.h);
		const cold = Math.max(0, 1 - s.fuel / 40);
		if (cold > 0) {
			this.ctx.fillStyle = `rgba(30, 50, 90, ${cold * 0.18})`;
			this.ctx.fillRect(0, 0, this.w, this.h);
		}
	}

	private drawGlow(s: Scene): void {
		const ctx = this.ctx;
		const h = this.world!.hearth;
		ctx.save();
		ctx.globalCompositeOperation = 'lighter';
		if (s.fuel > 0 && !(s.gust === 'active' && !s.inCabin)) {
			const r = lightRadius(s.fuel) * this.flicker;
			const g = ctx.createRadialGradient(h.x, h.y, 0, h.x, h.y, r);
			const a = 0.08 + (s.fuel / 100) * 0.10 + s.feedFlash * 0.14;
			g.addColorStop(0, `rgba(255, 170, 80, ${a * 1.6})`);
			g.addColorStop(0.35, `rgba(255, 130, 50, ${a})`);
			g.addColorStop(1, 'rgba(255, 100, 30, 0)');
			ctx.fillStyle = g;
			ctx.beginPath();
			ctx.arc(h.x, h.y, r, 0, Math.PI * 2);
			ctx.fill();
			ctx.beginPath();
			ctx.arc(h.x, h.y, lightRadius(s.fuel), 0, Math.PI * 2);
			ctx.lineWidth = 1.3;
			ctx.strokeStyle = '#ffbd635c';
			ctx.stroke();
		}
		for (const l of s.lanterns) {
			const g = ctx.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r);
			g.addColorStop(0, 'rgba(255, 200, 110, 0.35)');
			g.addColorStop(1, 'rgba(255, 170, 70, 0)');
			ctx.fillStyle = g;
			ctx.beginPath();
			ctx.arc(l.x, l.y, l.r, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.restore();
	}

	private drawPulses(s: Scene): void {
		const ctx = this.ctx;
		ctx.save();
		ctx.globalCompositeOperation = 'lighter';
		for (const pu of s.pulses) {
			const age = (s.now - pu.at) / 1000;
			if (age > 4) continue;
			const r = Math.min(CONFIG.pulse.range, age * CONFIG.pulse.speed);
			const fade = Math.max(0, 1 - age / 2.2);
			ctx.strokeStyle = `rgba(255, 214, 140, ${fade * 0.7})`;
			ctx.lineWidth = 6;
			ctx.beginPath();
			ctx.arc(pu.x, pu.y, r, 0, Math.PI * 2);
			ctx.stroke();
			const beamFade = Math.max(0, 1 - age / 4);
			ctx.save();
			ctx.translate(pu.x, pu.y);
			ctx.rotate(pu.angle);
			const g = ctx.createLinearGradient(0, 0, CONFIG.pulse.range, 0);
			g.addColorStop(0, `rgba(255, 220, 150, ${0.45 * beamFade})`);
			g.addColorStop(1, 'rgba(255, 200, 120, 0)');
			ctx.fillStyle = g;
			ctx.beginPath();
			ctx.moveTo(0, 0);
			ctx.lineTo(CONFIG.pulse.range, -CONFIG.pulse.range * 0.12);
			ctx.lineTo(CONFIG.pulse.range, CONFIG.pulse.range * 0.12);
			ctx.closePath();
			ctx.fill();
			ctx.restore();
		}
		ctx.restore();
	}

	private drawMarks(s: Scene): void {
		const ctx = this.ctx;
		for (const m of s.marks) {
			if (m.until < s.now) continue;
			const t = (m.until - s.now) / (CONFIG.mark.life * 1000);
			this.upright(m.x, m.y);
			ctx.strokeStyle = m.color;
			ctx.globalAlpha = Math.min(1, t * 3);
			ctx.lineWidth = 2;
			const rr = 18 + 6 * Math.sin(s.now / 150);
			ctx.beginPath();
			ctx.ellipse(0, 0, rr, rr * TILT, 0, 0, Math.PI * 2);
			ctx.stroke();
			ctx.beginPath();
			ctx.moveTo(0, -46); ctx.lineTo(0, 0);
			ctx.stroke();
			ctx.fillStyle = m.color;
			ctx.font = "700 14px 'Barlow Condensed', sans-serif";
			ctx.textAlign = 'center';
			ctx.fillText(MARK_TEXT[m.kind].toUpperCase(), 0, -52);
			ctx.globalAlpha = 1;
		}
	}

	private drawIndicators(s: Scene): void {
		const ctx = this.ctx;
		if (s.fox) {
			const cache = s.fox.state === 'home' ? s.fox.cache : undefined;
			const target = s.fox.state === 'lost' ? s.fox : cache;
			if (target && (s.gust !== 'active' || s.inCabin || Math.hypot(target.x - s.mePos.x, target.y - s.mePos.y) < CONFIG.personalLight)) {
				const label = cache ? (cache.helpers.length ? `Digging · ${Math.round(cache.progress * 100)}%` : 'Buried coal') : 'Pip';
				ctx.save();
				ctx.font = "700 14px 'Barlow Condensed', sans-serif";
				ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
				const w = ctx.measureText(label).width + 36;
				// Keep the badge clear of hats and the local player's chevron.
				let lift = 64;
				for (const player of s.players) {
					const pos = player.id === s.me?.id ? s.mePos : player;
					const above = (target.y - pos.y) * TILT;
					if (Math.abs(pos.x - target.x) < w / 2 + 20 && above < 95) lift = Math.max(lift, above + 76);
				}
				this.upright(target.x, target.y, lift);
				ctx.fillStyle = '#10213b'; ctx.strokeStyle = '#ffcd71'; ctx.lineWidth = 1.2;
				ctx.beginPath(); ctx.roundRect(-w / 2, -12, w, 24, 11); ctx.fill(); ctx.stroke();
				paw(ctx, -w / 2 + 14, 0, .8, '#ffc868');
				ctx.fillStyle = '#fff3d7'; ctx.fillText(label, -w / 2 + 26, 0);
				ctx.restore();
			}
		}

		if (s.target) {
			this.upright(s.target.x, s.target.y);
			const radius = s.target === this.world!.hearth ? 39 : 19;
			ctx.strokeStyle = '#ffdc78';
			ctx.lineWidth = 2;
			ctx.beginPath();
			ctx.ellipse(0, 0, radius, radius * TILT, 0, 0, Math.PI * 2);
			ctx.stroke();
			ctx.translate(0, -radius * 1.5 + (reducedMotion.matches ? 0 : 3 * Math.sin(s.now / 230)));
			ctx.fillStyle = '#ffcf59';
			ctx.strokeStyle = '#65371b';
			ctx.beginPath();
			ctx.moveTo(-8, -7); ctx.lineTo(8, -7); ctx.lineTo(0, 2);
			ctx.closePath(); ctx.stroke(); ctx.fill();
		}
		for (const p of s.players) {
			if (p.s === 'downed') {
				this.upright(p.x, p.y, 32);
				const progress = p.reviveProgress || 0;
				ctx.fillStyle = '#101d32';
				ctx.beginPath(); ctx.arc(0, 0, 14, 0, Math.PI * 2); ctx.fill();
				ctx.strokeStyle = progress ? '#8af6c1' : '#ff846f';
				ctx.lineWidth = 3;
				ctx.beginPath();
				ctx.arc(0, 0, 12, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (progress || p.dt / CONFIG.downed.bleedout));
				ctx.stroke();
				ctx.fillStyle = ctx.strokeStyle;
				ctx.fillRect(-2, -6, 4, 12); ctx.fillRect(-6, -2, 12, 4);
			} else if (p.id === s.me?.id && p.s === 'ok') {
				this.upright(p.x, p.y, 51);
				ctx.strokeStyle = '#142039';
				ctx.lineWidth = 5;
				ctx.beginPath(); ctx.moveTo(-5,-4); ctx.lineTo(0,0); ctx.lineTo(5,-4); ctx.stroke();
				ctx.strokeStyle = '#fff4cc'; ctx.lineWidth = 3; ctx.stroke();
			}
		}
	}

	private drawLabels(s: Scene): void {
		const ctx = this.ctx;
		for (const p of s.players) {
			if (p.id === s.me?.id || !this.visible(p.x, p.y, -34)) continue;
			this.upright(p.x, p.y);
			ctx.font = "700 11px 'Barlow Condensed', sans-serif";
			ctx.textBaseline = 'middle';
			ctx.textAlign = 'left';
			const label = (p.s === 'downed' ? `${p.n} ${p.dt}s` : p.n).toUpperCase();
			const w = ctx.measureText(label).width + 12;
			const x = -w / 2;
			const y = 8;
			const color = p.s === 'downed' ? '#ff5a45' : p.s === 'spirit' ? '#8fc4ff' : s.colorOf(p.id);
			ctx.globalAlpha = p.s === 'spirit' ? 0.7 : 1;
			ctx.fillStyle = '#1d1e24';
			ctx.fillRect(x, y, w, 15);
			ctx.fillStyle = color;
			ctx.fillRect(x, y, 3, 15);
			ctx.fillStyle = '#f6eedd';
			ctx.fillText(label, x + 7, y + 8);
			ctx.globalAlpha = 1;
		}
	}

	private drawAim(s: Scene): void {
		const ctx = this.ctx;
		const h = this.world!.hearth;
		ctx.save();
		ctx.translate(h.x, h.y);
		ctx.rotate(s.aim!);
		ctx.strokeStyle = 'rgba(255, 214, 140, 0.5)';
		ctx.setLineDash([6, 8]);
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.moveTo(30, 0);
		ctx.lineTo(260, 0);
		ctx.stroke();
		ctx.restore();
	}

	// ------------------------------------------------------------ screen effects

	private drawSnow(s: Pick<Scene, "phase" | "wave" | "gust" | "now" | "dt">): void {
		const ctx = this.ctx;
		const intensity = s.phase === 'wave' ? 0.35 + s.wave * 0.12 : s.phase === 'lull' ? 0.25 : 0.18;
		const gust = s.gust === 'active' ? 1 : s.gust === 'warning' ? 0.5 : 0;
		const count = Math.floor((reducedMotion.matches ? 100 : this.flakes.length) * Math.min(1, intensity + gust * 0.6));
		const windX = 0.04 + s.wave * 0.025 + gust * 0.35;
		const fall = 0.05 + gust * 0.03;
		ctx.save();
		ctx.fillStyle = 'rgba(235, 242, 255, 0.85)';
		for (let i = 0; i < count; i++) {
			const f = this.flakes[i];
			const speed = reducedMotion.matches ? 0 : s.dt;
			f.x += (windX * f.z + Math.sin(s.now / 700 + i) * 0.013) * speed;
			f.y += fall * f.z * speed * 2;
			f.x = ((f.x % 1) + 1) % 1;
			f.y = ((f.y % 1) + 1) % 1;
			const px = ((f.x * this.w - this.cam.x * this.zoom * f.z * 0.3) % this.w + this.w) % this.w;
			const py = ((f.y * this.h - this.cam.y * this.zoom * TILT * f.z * 0.3) % this.h + this.h) % this.h;
			const size = (0.6 + f.s * 1.6) * f.z;
			ctx.globalAlpha = 0.35 + f.z * 0.5;
			if (gust > 0.4) {
				ctx.beginPath();
				ctx.ellipse(px, py, size * 8 * gust, size * 0.48, 0.17 + 0.1 * f.s, 0, Math.PI * 2);
				ctx.fill();
			} else {
				ctx.beginPath();
				ctx.arc(px, py, size, 0, Math.PI * 2);
				ctx.fill();
			}
		}
		ctx.restore();
	}

	private drawGust(s: Scene): void {
		if (s.gust === 'none') return;
		const ctx = this.ctx;
		if (s.gust === 'warning') {
			const g = ctx.createLinearGradient(0, 0, this.w, 0);
			const a = 0.08 + 0.05 * Math.sin(s.now / 120);
			g.addColorStop(0, `rgba(220, 232, 250, ${a * 2})`);
			g.addColorStop(0.3, 'rgba(220, 232, 250, 0)');
			g.addColorStop(0.7, 'rgba(220, 232, 250, 0)');
			g.addColorStop(1, `rgba(220, 232, 250, ${a * 2})`);
			ctx.fillStyle = g;
			ctx.fillRect(0, 0, this.w, this.h);
			return;
		}
		if (s.inCabin || s.me?.s === 'spirit') return;
		const [cx, cy] = this.toScreen(s.mePos.x, s.mePos.y);
		const r = CONFIG.gust.sight * this.zoom * 1.6;
		const g = ctx.createRadialGradient(cx, cy, r * 0.5, cx, cy, r * 3);
		g.addColorStop(0, 'rgba(200, 212, 232, 0)');
		g.addColorStop(1, 'rgba(200, 212, 232, 0.5)');
		ctx.fillStyle = g;
		ctx.fillRect(0, 0, this.w, this.h);
	}

	private drawFrost(s: Scene): void {
		if (!s.me || s.me.s !== 'ok') return;
		const cold = Math.pow(Math.max(0, 1 - s.me.w / 100), 1.4);
		if (cold < 0.02) return;
		const ctx = this.ctx;
		const r = Math.hypot(this.w, this.h) / 2;
		const g = ctx.createRadialGradient(this.w / 2, this.h / 2, r * (0.75 - cold * 0.45), this.w / 2, this.h / 2, r);
		g.addColorStop(0, 'rgba(200, 225, 255, 0)');
		g.addColorStop(1, `rgba(210, 232, 255, ${cold * 0.85})`);
		ctx.fillStyle = g;
		ctx.fillRect(0, 0, this.w, this.h);
	}

	private drawEdgeArrows(s: Scene): void {
		const world = this.world!;
		const blind = s.gust === 'active' && !s.inCabin;
		const pulseOn = s.pulses.some((p) => s.now - p.at < 4000);
		const targets: { x: number; y: number; color: string; label: string; urgent?: boolean }[] = [];
		for (const p of s.players) {
			if (p.id === s.me?.id) continue;
			targets.push({ x: p.x, y: p.y, color: p.s === 'downed' ? '#ff6b57' : s.colorOf(p.id), label: p.s === 'downed' ? `${p.n} is down` : p.n, urgent: p.s === 'downed' });
		}
		for (const m of s.marks) if (m.until > s.now) targets.push({ x: m.x, y: m.y, color: m.color, label: MARK_TEXT[m.kind] });
		if (!blind && s.fox?.state === 'lost') targets.push({ ...s.fox, color: '#ffbc65', label: 'Pip' });
		if (!blind && s.fox?.state === 'home' && s.fox.cache) targets.push({ ...s.fox.cache, color: '#ffbc65', label: 'Buried coal' });
		if (s.sled && !s.sled.open) targets.push({ x: s.sled.x, y: s.sled.y, color: '#9cc7ff', label: 'Sled' });
		if (!blind || pulseOn || s.home?.kind === 'trail') targets.push({ x: world.hearth.x, y: world.hearth.y, color: pulseOn || s.home?.kind === 'trail' ? '#ffd08a' : 'rgba(255, 190, 110, 0.55)', label: 'Hearth' });
		const ctx = this.ctx;
		const m = 34;
		for (const t of targets) {
			const [sx, sy] = this.toScreen(t.x, t.y);
			if (sx > m && sy > m && sx < this.w - m && sy < this.h - m) continue;
			const cx = this.w / 2;
			const cy = this.h / 2;
			const ang = Math.atan2(sy - cy, sx - cx);
			const kx = (this.w / 2 - m) / Math.abs(Math.cos(ang) || 1e-6);
			const ky = (this.h / 2 - m) / Math.abs(Math.sin(ang) || 1e-6);
			const k = Math.min(kx, ky);
			const ax = cx + Math.cos(ang) * k;
			const edgeY = cy + Math.sin(ang) * k;
			const ay = Math.max(115, Math.min(this.h - 144, edgeY));
			ctx.save();
			ctx.translate(ax, ay);
			ctx.fillStyle = t.color;
			ctx.globalAlpha = t.urgent && !reducedMotion.matches ? 0.6 + 0.4 * Math.sin(s.now / 140) : 0.9;
			ctx.save();
			ctx.rotate(ang);
			ctx.beginPath();
			ctx.moveTo(12, 0); ctx.lineTo(-6, -8); ctx.lineTo(-2, 0); ctx.lineTo(-6, 8);
			ctx.closePath();
			ctx.fill();
			ctx.restore();
			ctx.font = "700 12px 'Barlow Condensed', sans-serif";
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
			const dist = Math.round(Math.hypot(t.x - s.mePos.x, t.y - s.mePos.y) / 10) * 10;
			const text = `${t.label} ${dist}m`.toUpperCase();
			const tw = ctx.measureText(text).width + 10;
			const lx = Math.max(tw / 2 + 4 - ax, Math.min(this.w - tw / 2 - 4 - ax, -Math.cos(ang) * 34));
			const ly = -Math.sin(ang) * 24;
			ctx.globalAlpha = 0.92;
			ctx.fillStyle = '#1d1e24';
			ctx.fillRect(lx - tw / 2, ly - 8, tw, 16);
			ctx.fillStyle = t.color;
			ctx.fillText(text, lx, ly + 1);
			ctx.restore();
		}
	}

	drawTitleBackdrop(now: number, dt: number): void {
		const ctx = this.ctx;
		ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		ctx.clearRect(0, 0, this.w, this.h);
		if (!reducedMotion.matches) this.drawSnow({ now, dt: dt * 0.45, wave: 0, phase: 'prep', gust: 'none' });
	}

	// ------------------------------------------------------------ sprites

	private makeGround(): CanvasPattern {
		const c = document.createElement('canvas');
		c.width = c.height = 512;
		const g = c.getContext('2d')!;
		g.fillStyle = '#b3bfd1';
		g.fillRect(0, 0, 512, 512);
		const rand = mulberry32(3);
		for (let i = 0; i < 26; i++) {
			const x = rand() * 512;
			const y = rand() * 512;
			const r = 40 + rand() * 120;
			const light = rand() > 0.5;
			for (const ox of [-512, 0, 512]) {
				for (const oy of [-512, 0, 512]) {
					const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
					gr.addColorStop(0, light ? 'rgba(235, 242, 252, 0.45)' : 'rgba(120, 135, 165, 0.3)');
					gr.addColorStop(1, 'rgba(0,0,0,0)');
					g.fillStyle = gr;
					g.beginPath();
					g.arc(x + ox, y + oy, r, 0, Math.PI * 2);
					g.fill();
				}
			}
		}
		for (let i = 0; i < 2600; i++) {
			g.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.55)' : 'rgba(120,135,165,0.35)';
			g.fillRect(rand() * 512, rand() * 512, 1 + rand() * 1.5, 1 + rand() * 1.5);
		}
		return this.ctx.createPattern(c, 'repeat')!;
	}

	private makePine(seed: number): HTMLCanvasElement {
		const W = 128;
		const H = 200;
		const c = document.createElement('canvas');
		c.width = W;
		c.height = H;
		const g = c.getContext('2d')!;
		const rand = mulberry32(200 + seed);
		const cx = W / 2;
		g.fillStyle = '#3b271a';
		g.fillRect(cx - 6, 150, 12, 44);
		g.fillStyle = '#26180f';
		g.fillRect(cx + 1, 150, 5, 44);
		// Overlapping boughs, each with a shaded underside and a snow cap.
		for (let layer = 0; layer < 5; layer++) {
			const y = 171 - layer * 31;
			const half = 59 - layer * 10 + rand() * 3;
			const apex = y - 53;
			for (const side of [-1, 1]) {
				g.save();
				g.translate(cx, 0);
				g.scale(side, 1);
				for (let branch = 0; branch < 4; branch++) {
					const w = half * (1 - branch * .24);
					const bottom = y + rand() * 8 + branch * 1.8;
					const bough = (drop: number, fill: string) => {
						g.fillStyle = fill;
						g.beginPath();
						g.moveTo(-2, apex);
						g.quadraticCurveTo(w * .45, y - 19, w, bottom - drop);
						g.quadraticCurveTo(w * .72, bottom + 4 - drop, -2, bottom - 14 - drop);
						g.fill();
					};
					bough(0, '#10283b');
					bough(5, side === 1 ? '#174058' : '#215564');
					bough(13, side === 1 ? '#6084ab' : '#91b3d3');
					bough(17, side === 1 ? '#99b9d5' : '#e1f1f8');
				}
				g.restore();
			}
		}
		return c;
	}

	private makeCabin(world: World): HTMLCanvasElement {
		const { cabin, walls } = world;
		const pad = 40;
		const c = document.createElement('canvas');
		c.width = cabin.w + pad * 2;
		c.height = cabin.h + pad * 2;
		const g = c.getContext('2d')!;
		g.translate(pad - cabin.x, pad - cabin.y);
		g.fillStyle = '#4b3220';
		g.fillRect(cabin.x, cabin.y, cabin.w, cabin.h);
		g.strokeStyle = 'rgba(25, 14, 8, 0.6)';
		g.lineWidth = 1;
		for (let y = cabin.y + 14; y < cabin.y + cabin.h; y += 14) {
			g.beginPath(); g.moveTo(cabin.x, y); g.lineTo(cabin.x + cabin.w, y); g.stroke();
			const off = ((y / 14) % 3) * 30;
			for (let x = cabin.x + 20 + off; x < cabin.x + cabin.w; x += 90) { g.beginPath(); g.moveTo(x, y - 14); g.lineTo(x, y); g.stroke(); }
		}
		const random = mulberry32(world.seed);
		for (let i = 0; i < 180; i++) {
			g.fillStyle = random() < .5 ? '#ffc6771f' : '#140c1536';
			g.fillRect(cabin.x + random() * (cabin.w - 20), cabin.y + random() * cabin.h, 4 + random() * 16, 1);
		}
		const { x, y } = world.hearth;
		for (let i = 0; i < 3; i++) {
			g.fillStyle = '#3d2825';
			g.fillRect(x - 30 - i * 2, cabin.y + cabin.h + i * 8, 60 + i * 4, 9);
			g.fillStyle = '#885539';
			g.fillRect(x - 30 - i * 2, cabin.y + cabin.h + i * 8, 60 + i * 4, 5);
		}
		g.fillStyle = '#852c2d';
		g.fillRect(x - 42, y + 32, 84, 41);
		g.strokeStyle = '#e9995d';
		g.strokeRect(x - 39, y + 35, 78, 35);
		for (let offset = -30; offset <= 30; offset += 15) {
			g.save();
			g.translate(x + offset, y + 52);
			g.rotate(Math.PI / 4);
			g.strokeRect(-4,-4,8,8);
			g.restore();
		}
		g.fillStyle = '#6a625c';
		for (let i = 0; i < 12; i++) {
			const a = (i / 12) * Math.PI * 2;
			g.beginPath();
			g.fillStyle = i % 2 ? '#79717a' : '#534754';
			g.arc(world.hearth.x + Math.cos(a) * 28, world.hearth.y + Math.sin(a) * 28, 7, 0, Math.PI * 2);
			g.strokeStyle = '#33212d'; g.stroke();
			g.fill();
		}
		g.fillStyle = '#5a3a22';
		g.fillRect(cabin.x + 18, cabin.y + 18, 30, 22);
		g.strokeStyle = '#2a1a10';
		g.strokeRect(cabin.x + 18, cabin.y + 18, 30, 22);
		g.fillStyle = '#c78a41';
		for (const offset of [22,40]) g.fillRect(cabin.x + offset, cabin.y + 18, 3, 22);
		g.fillStyle = '#29181b'; g.fillRect(cabin.x + 18, cabin.y + 29, 30, 2);
		g.fillStyle = '#ffcb58'; g.fillRect(cabin.x + 30, cabin.y + 27, 6, 6);
		g.fillStyle = '#2e1d11';
		for (const wl of walls) g.fillRect(wl.x - 1, wl.y - 1, wl.w + 2, wl.h + 2);
		return c;
	}
}

const MARK_TEXT: Record<MarkKind, string> = { coal: 'Coal here', help: 'Help me', back: 'Come back' };

export function drawItem(ctx: CanvasRenderingContext2D, k: ItemKind, x: number, y: number, now: number): void {
	ctx.save();
	ctx.translate(x, y);
	if (k === 'wood') {
		ctx.rotate(0.5);
		ctx.fillStyle = '#7a4f2c';
		ctx.fillRect(-12, -5, 24, 10);
		ctx.fillStyle = '#c99a63';
		ctx.beginPath(); ctx.ellipse(12, 0, 3, 5, 0, 0, Math.PI * 2); ctx.fill();
		ctx.strokeStyle = '#8a5a30';
		ctx.beginPath(); ctx.ellipse(12, 0, 1.5, 2.5, 0, 0, Math.PI * 2); ctx.stroke();
		ctx.strokeStyle = 'rgba(40, 20, 10, 0.5)';
		ctx.beginPath(); ctx.moveTo(-9, -2); ctx.lineTo(6, -2); ctx.moveTo(-6, 2); ctx.lineTo(8, 2); ctx.stroke();
	} else if (k === 'coal') {
		ctx.fillStyle = '#1b1b20';
		ctx.beginPath();
		ctx.moveTo(-9, 2); ctx.lineTo(-5, -7); ctx.lineTo(4, -8); ctx.lineTo(10, -1); ctx.lineTo(6, 7); ctx.lineTo(-4, 8);
		ctx.closePath(); ctx.fill();
		ctx.fillStyle = `rgba(255, 120, 40, ${0.5 + 0.4 * Math.sin(now / 300 + x)})`;
		ctx.beginPath(); ctx.arc(2, -1, 2.2, 0, Math.PI * 2); ctx.fill();
		ctx.fillStyle = 'rgba(180, 190, 210, 0.5)';
		ctx.fillRect(-4, -5, 3, 2);
	} else if (k === 'oil') {
		ctx.fillStyle = '#6b4a1e';
		ctx.fillRect(-3, -12, 6, 4);
		ctx.fillStyle = '#d9962f';
		ctx.beginPath(); ctx.ellipse(0, 0, 7, 9, 0, 0, Math.PI * 2); ctx.fill();
		ctx.fillStyle = 'rgba(255, 230, 160, 0.7)';
		ctx.beginPath(); ctx.ellipse(-2, -2, 2, 4, 0, 0, Math.PI * 2); ctx.fill();
	} else {
		ctx.rotate(-0.6);
		ctx.fillStyle = '#c8342a';
		ctx.fillRect(-10, -3, 20, 6);
		ctx.fillStyle = '#f2e8d8';
		ctx.fillRect(6, -3, 4, 6);
		ctx.fillStyle = `rgba(255, 90, 60, ${0.4 + 0.3 * Math.sin(now / 200)})`;
		ctx.beginPath(); ctx.arc(10, 0, 4, 0, Math.PI * 2); ctx.fill();
	}
	ctx.restore();
}
