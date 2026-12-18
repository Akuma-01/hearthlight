import { CONFIG, lightRadius, teamBurnFactor, type ItemKind, type MarkKind, type ModifierId, type Phase, type PlayerState } from '../../../shared/src/config';
import { step, type MoverState } from '../../../shared/src/movement';
import { FoxQuest } from './fox';
import { NightLog, emptyWave } from './night-log';
import { Footsteps, onTrail } from './footsteps';
import type { HomeView, ItemView, LanternView, PlayerStats, PlayerView, ServerEvent, Snapshot } from '../../../shared/src/protocol';
import { mulberry32 } from '../../../shared/src/rng';
import { buildWorld, insideCabin, isBlocked, withinReach, type World } from '../../../shared/src/world';
import { allowedModifiers, classify, ruleBasedChoice, type DirectorChoice, type DirectorInput } from './director-rules';

export interface Input { seq: number; dx: number; dy: number; act: boolean; dig?: boolean; }

export interface SimPlayer extends MoverState {
	id: string;
	name: string;
	bot: boolean;
	connected: boolean;
	slots: (ItemKind | null)[];
	inputs: Input[];
	last: Input;
	digTicks: number;
	ackSeq: number;
	actPrev: boolean;
	feedCd: number;
	downTimer: number;
	reviveTimer: number;
	selfReviveTimer: number;
	draggingId: string | null;
	draggedBy: string | null;
	markCd: number;
	stats: PlayerStats;
}

type Fuel = 'wood' | 'coal';

interface Item { id: number; k: ItemKind; x: number; y: number; }
interface Lantern { id: number; x: number; y: number; life: number; }

export interface GameOptions { seed: number; solo?: boolean; }

const MAX_QUEUED_INPUTS = 6;
const DIRECTOR_LEAD = 10;

export class Game {
	readonly world: World;
	readonly seed: number;
	private rand: () => number;
	players = new Map<string, SimPlayer>();
	items = new Map<number, Item>();
	lanterns = new Map<number, Lantern>();
	events: ServerEvent[] = [];

	phase: Phase = 'lobby';
	wave = 0;
	timeLeft = 0;
	elapsed = 0;
	tickNo = 0;
	fuel: number = CONFIG.hearth.start;
	fuelZeroFor = 0;
	lowestFuel: number = CONFIG.hearth.start;
	pulseCd = 0;
	home?: HomeView;
	private fox?: FoxQuest;
	private tracks = new Map<string, Footsteps>();
	rack: Fuel[] = [];
	get hasHuman(): boolean {
		for (const p of this.players.values()) if (!p.bot) return true;
		return false;
	}
	pulseBeam: { angle: number; until: number } | null = null;
	gust: 'none' | 'warning' | 'active' = 'none';
	gustTimer = 0;
	modifier: ModifierId | null = null;
	nextModifier: DirectorChoice | null = null;
	modifierHistory: ModifierId[] = [];
	directorRequested = false;
	sled: { x: number; y: number; open: boolean } | null = null;
	selfReviveAvailable = true;
	result: { result: 'won' | 'lost'; cause: string } | null = null;

	known = new Set<number>();
	private discoverClock = 0;
	private nextId = 1;
	private starterLog: number | undefined;

	// Give a new player time to try a pickup before bots clear the doorway.
	get reservedLog(): number | undefined {
		return this.phase === 'prep' ? this.starterLog : undefined;
	}
	private spawnTimer = 0;
	private veins: { x: number; y: number }[] = [];
	readonly log = new NightLog();
	private get moment() { return { at: Math.floor(this.elapsed + 1e-8) }; }
	private waveStartFuel: number = CONFIG.hearth.start;
	private downsThisWave = 0;
	private completedWaves = 0;

	onDirectorNeeded: ((input: DirectorInput) => void) | null = null;

	constructor(opts: GameOptions) {
		this.seed = opts.seed;
		this.world = buildWorld(opts.seed);
		this.rand = mulberry32(opts.seed ^ 0x9e3779b9);
		const c = this.world.size / 2;
		for (let i = 0; i < 5; i++) {
			const a = (i / 5) * Math.PI * 2 + this.rand() * 0.8;
			const r = CONFIG.items.coal.min + this.rand() * (CONFIG.items.coal.max - CONFIG.items.coal.min);
			this.veins.push({ x: c + Math.cos(a) * r, y: c + Math.sin(a) * r });
		}
	}

	get teamSize(): number { return this.players.size; }

	addPlayer(id: string, name: string, bot = false): SimPlayer {
		const spot = this.spawnSpot(this.players.size);
		const p: SimPlayer = {
			id, name, bot, connected: true,
			x: spot.x, y: spot.y, warmth: CONFIG.warmth.max, state: 'ok', dragging: false,
			slots: [null, null], inputs: [], digTicks: 0, last: { seq: 0, dx: 0, dy: 0, act: false }, ackSeq: 0, actPrev: false,
			feedCd: 0, downTimer: 0, reviveTimer: 0, selfReviveTimer: 0, draggingId: null, draggedBy: null, markCd: 0,
			stats: { id, name, bot, fuelCarried: 0, rescues: 0, downs: 0, coal: 0 },
		};
		this.players.set(id, p);
		this.tracks.set(id, new Footsteps());
		return p;
	}

	removePlayer(id: string): void {
		const p = this.players.get(id);
		if (!p) return;
		for (const k of p.slots) if (k) this.spawnItem(k, p.x, p.y);
		this.releaseDrag(p);
		if (p.draggedBy) {
			const d = this.players.get(p.draggedBy);
			if (d) { d.draggingId = null; d.dragging = false; }
		}
		this.players.delete(id);
		this.tracks.delete(id);
		if (this.home?.runner === id || (this.home?.kind === 'trail' && this.home.by === id)) this.home = undefined;
	}

	start(): void {
		this.phase = 'prep';
		this.wave = 0;
		this.timeLeft = CONFIG.phases.prep;
		this.fuel = CONFIG.hearth.start;
		this.lowestFuel = this.fuel;
		this.selfReviveAvailable = true;
		this.fillItems();
		const { door } = this.world;
		for (let i = 0; i < CONFIG.items.doorWood; i++) {
			const id = this.spawnItem('wood', door.x - 45 + i * 30, door.y + 40 + (i % 2) * 16);
			if (i === 0 && [...this.players.values()].some(p => !p.bot)) this.starterLog = id;
		}
		this.emit({ kind: 'phase', phase: 'prep', wave: 0 });
	}

	setConnected(id: string, connected: boolean): void {
		const p = this.players.get(id);
		if (!p) return;
		p.connected = connected;
		// Only acknowledged inputs belong to the seat across socket changes.
		p.inputs.length = 0;
		p.digTicks = 0;
		p.last = { seq: p.ackSeq, dx: 0, dy: 0, act: false };
		p.actPrev = false;
	}

	queueInput(id: string, input: Input): void {
		const p = this.players.get(id);
		if (!p?.connected || input.seq <= (p.inputs.at(-1)?.seq ?? p.ackSeq)) return;
		p.inputs.push(input);
		if (p.inputs.length > MAX_QUEUED_INPUTS) p.inputs.splice(0, p.inputs.length - MAX_QUEUED_INPUTS);
	}

	tick(dt: number): void {
		if (this.phase === 'lobby' || this.phase === 'won' || this.phase === 'lost') return;
		this.tickNo++;
		this.elapsed += dt;
		this.applyInputs(dt);
		this.updateDrags();
		this.burn(dt);
		this.updateHome(dt);
		this.updateWarmth(dt);
		const event = this.fox?.update(this.players, dt, this.wave, this.fuel);
		if (event) {
			this.log.record({ ...this.moment, kind: event.kind === 'foxHome' ? 'fox' : 'dig', by: event.by });
			this.emit(event);
		}
		this.updateWorld(dt);
		this.updatePhase(dt);
		this.checkLoss();
	}

	// ---------- inputs & movement ----------

	private applyInputs(dt: number): void {
		for (const p of this.players.values()) {
			let input = p.inputs.shift();
			if (input && p.inputs.length > 2) {
				// client is ahead (burst after jitter): apply a second input this tick to catch up
				this.move(p, input, dt);
				input = p.inputs.shift()!;
			}
			if (input) {
				// Tolerate brief jitter, but never finish a dig on a single stale input.
				p.digTicks = input.dig ? Math.ceil(CONFIG.tickHz * .2) : 0;
				p.last = input;
				p.ackSeq = input.seq;
			} else {
				if (p.digTicks > 0) p.digTicks--;
				input = p.last;
			}
			this.move(p, input, dt);
			this.handleAct(p, input.act);
		}
	}

	private move(p: SimPlayer, input: Input, dt: number): void {
		if (p.state === 'downed') return;
		step(this.world, p, input.dx, input.dy, dt, this.modifier);
	}

	private handleAct(p: SimPlayer, act: boolean): void {
		const pressed = act && !p.actPrev;
		p.actPrev = act;
		if (p.state !== 'ok') return;
		if (pressed) this.onActPressed(p);
		if (act && p.feedCd <= 0 && this.nearHearth(p)) this.feedOne(p);
	}

	private onActPressed(p: SimPlayer): void {
		if (p.draggingId) { this.releaseDrag(p); return; }
		if (this.sled && !this.sled.open && dist(p, this.sled) < CONFIG.sled.openRadius) {
			const helpers = [...this.players.values()].filter((o) => o.state === 'ok' && dist(o, this.sled!) < CONFIG.sled.openRadius);
			if (helpers.length >= 2) {
				this.sled.open = true;
				for (let i = 0; i < CONFIG.sled.coal; i++) this.spawnItem('coal', this.sled.x - 16 + i * 32, this.sled.y + 26);
				this.emit({ kind: 'sledOpen' });
			} else {
				this.emit({ kind: 'prompt', text: 'The sled lid is frozen shut. It takes two to pry it open.' });
			}
			return;
		}
		const downed = this.nearest([...this.players.values()].filter((o) => o.id !== p.id && o.state === 'downed' && !o.draggedBy), p, CONFIG.interactRange);
		if (downed) {
			p.draggingId = downed.id;
			p.dragging = true;
			downed.draggedBy = p.id;
			return;
		}
		if (p.slots.includes(null)) {
			const items = [...this.items.values()];
			const item = this.nearest(p.bot ? items.filter(it => it.id !== this.reservedLog) : items, p, CONFIG.interactRange);
			if (item) {
				this.items.delete(item.id);
				this.known.delete(item.id);
				p.slots[p.slots.indexOf(null)] = item.k;
				this.emit({ kind: 'pickup', by: p.id, item: item.k });
				return;
			}
		}
		// The rack needs a fresh tap. Holding E to feed a pack never empties it.
		if (!p.bot && this.nearHearth(p) && p.feedCd <= 0 && this.rack.length && this.fuel < CONFIG.hearth.max
			&& !p.slots.some(k => k === 'wood' || k === 'coal')) {
			this.stoke(p, this.rack.shift()!);
		}
	}

	private nearHearth(p: SimPlayer): boolean {
		return dist(p, this.world.hearth) < CONFIG.hearthFeedRange;
	}

	private feedOne(p: SimPlayer): boolean {
		const idx = p.slots.findIndex((k) => k === 'wood' || k === 'coal');
		if (idx < 0) return false;
		const k = p.slots[idx] as Fuel;
		if (p.bot && this.hasHuman && this.phase !== 'prep') {
			if (this.rack.length >= CONFIG.rackSize) return false;
			this.rack.push(k);
			p.feedCd = 0.35;
		} else {
			if (this.fuel >= CONFIG.hearth.max) return false;
			this.stoke(p, k);
		}
		p.slots[idx] = null;
		return true;
	}

	private stoke(p: SimPlayer, k: Fuel): void {
		const amount = CONFIG.fuelValue[k];
		const before = this.fuel;
		this.fuel = Math.min(CONFIG.hearth.max, this.fuel + amount);
		p.feedCd = 0.35;
		p.stats.fuelCarried += amount;
		if (k === 'coal') p.stats.coal++;
		if (before === 0) {
			const secondsLeft = Math.max(.1, r1(CONFIG.hearth.deadGrace - this.fuelZeroFor));
			this.log.record({ ...this.moment, kind: 'relight', by: p.id, secondsLeft });
		} else this.log.record({ ...this.moment, kind: 'stoke', by: p.id, item: k, fuel: Math.ceil(before) });
		this.emit({ kind: 'feed', by: p.id, item: k, amount: Math.round(this.fuel - before) });
	}

	use(id: string, slot: 0 | 1): void {
		const p = this.players.get(id);
		if (!p || p.state !== 'ok' || !this.running) return;
		const k = p.slots[slot];
		if (!k) return;
		if (k === 'oil') {
			if (insideCabin(this.world, p.x, p.y)) return;
			p.slots[slot] = null;
			const id2 = this.nextId++;
			this.lanterns.set(id2, { id: id2, x: p.x, y: p.y, life: CONFIG.lantern.life });
			this.log.record({ ...this.moment, kind: 'lantern', by: id });
			this.emit({ kind: 'lantern', x: p.x, y: p.y });
		} else if (k === 'flare') {
			const target = this.nearest([...this.players.values()].filter((o) => o.id !== p.id && o.state === 'downed'), p, CONFIG.interactRange * 1.5);
			if (!target) {
				this.emit({ kind: 'prompt', text: 'Flares revive a downed teammate. Stand next to one.' });
				return;
			}
			p.slots[slot] = null;
			this.revive(target, CONFIG.downed.flareWarmth, p);
		} else if (this.nearHearth(p)) {
			const other = p.slots[1 - slot];
			p.slots[1 - slot] = null;
			this.feedOne(p);
			p.slots[1 - slot] = other;
		}
	}

	drop(id: string, slot: 0 | 1): void {
		const p = this.players.get(id);
		if (!p || p.state !== 'ok' || !this.running) return;
		const k = p.slots[slot];
		if (!k) return;
		p.slots[slot] = null;
		this.spawnItem(k, p.x + 14, p.y + 10);
	}

	shareWarmth(id: string, to: string): void {
		const p = this.players.get(id);
		const { warmth, minimum, cold, range } = CONFIG.share;
		if (!this.running || !p?.connected || p.bot || p.state !== 'ok' || p.dragging || p.warmth < minimum) return;
		if (to === 'pip') {
			if (!this.fox?.follow(p)) return;
		} else {
			const other = this.players.get(to);
			if (!other?.connected || other.state !== 'ok' || other.warmth > cold || other.warmth >= p.warmth
				|| !withinReach(this.world, p, other, range)) return;
			other.warmth += warmth;
			this.log.record({ ...this.moment, kind: 'shared', by: id, who: to });
		}
		p.warmth -= warmth;
		this.emit({ kind: 'warm', by: id, to });
	}

	// ---------- Bring Me Home ----------

	private canRing(p: SimPlayer): boolean {
		return this.running && this.teamSize > 1 && p.connected && p.state === 'ok'
			&& !this.home && this.pulseCd <= 0 && !this.inLight(p.x, p.y)
			&& !insideCabin(this.world, p.x, p.y);
	}

	ring(id: string): void {
		const p = this.players.get(id);
		if (!p || !this.canRing(p)) return;
		this.home = { kind: 'call', runner: id, call: this.tickNo, seconds: CONFIG.home.callSeconds };
	}

	private spendPulse(id: string): boolean {
		const p = this.players.get(id);
		if (!p?.connected || p.state !== 'ok' || !this.running || !insideCabin(this.world, p.x, p.y)
			|| this.pulseCd > 0 || this.fuel <= CONFIG.pulse.cost) return false;
		this.fuel -= CONFIG.pulse.cost;
		this.pulseCd = CONFIG.pulse.cooldown;
		return true;
	}

	guide(id: string, call: number): void {
		const h = this.home;
		if (h?.kind !== 'call' || h.call !== call || h.runner === id) return;
		const runner = this.players.get(h.runner);
		if (!runner?.connected || runner.state !== 'ok' || this.inLight(runner.x, runner.y) || !this.spendPulse(id)) return;
		const path = this.tracks.get(runner.id)!.freeze(this.world.door, runner);
		this.home = { kind: 'trail', runner: h.runner, by: id, path, seconds: CONFIG.home.trailSeconds, sheltered: true };
	}

	private updateHome(dt: number): void {
		if (this.teamSize > 1) {
			for (const p of this.players.values()) {
				if (p.state === 'ok') this.tracks.get(p.id)!.record(p, insideCabin(this.world, p.x, p.y));
			}
		}
		const h = this.home;
		if (!h) return;
		const runner = this.players.get(h.runner);
		h.seconds -= dt;
		if (!runner || runner.state !== 'ok' || h.seconds <= 0) {
			this.home = undefined;
			return;
		}
		if (h.kind === 'call') {
			if (this.inLight(runner.x, runner.y) || !runner.connected) this.home = undefined;
			return;
		}
		h.sheltered = onTrail(runner, h.path);
		if (dist(runner, this.world.hearth) < lightRadius(this.fuel)) {
			const guide = this.players.get(h.by);
			if (guide) guide.stats.guides = (guide.stats.guides ?? 0) + 1;
			this.log.record({ ...this.moment, kind: 'guide', who: runner.id, by: h.by });
			this.emit({ kind: 'homecoming', who: runner.id, by: h.by });
			this.home = undefined;
		}
	}

	pulse(id: string, angle: number): void {
		if (this.home || !this.spendPulse(id)) return;
		this.pulseBeam = { angle, until: this.elapsed + 4 };
		this.emit({ kind: 'pulse', x: this.world.hearth.x, y: this.world.hearth.y, angle });
	}

	mark(id: string, kind: MarkKind): void {
		const p = this.players.get(id);
		if (!p || p.state === 'downed' || p.markCd > 0 || !this.running) return;
		p.markCd = CONFIG.mark.cooldown;
		this.emit({ kind: 'mark', who: p.id, mark: kind, x: Math.round(p.x), y: Math.round(p.y) });
	}

	devCommand(id: string, cmd: 'skip' | 'fuel' | 'cold' | 'gust' | 'down' | 'tp', value?: number): void {
		const p = this.players.get(id);
		if (cmd === 'tp' && p) { p.x = this.world.door.x; p.y = this.world.hearth.y + (value ?? 300); }
		if (cmd === 'skip') this.timeLeft = Math.min(this.timeLeft, value ?? 0.1);
		if (cmd === 'fuel') this.fuel = Math.max(0, Math.min(100, value ?? 10));
		if (cmd === 'cold' && p) p.warmth = value ?? 15;
		if (cmd === 'gust' && this.phase === 'wave') { this.gust = 'none'; this.gustTimer = value ?? 3; }
		if (cmd === 'down') {
			const target = [...this.players.values()].find((o) => o.id !== id && o.state === 'ok');
			if (target) { if (p) { target.x = p.x + 60; target.y = p.y + 40; } this.down(target); }
		}
	}

	get running(): boolean {
		return this.phase === 'prep' || this.phase === 'wave' || this.phase === 'lull';
	}

	// ---------- downed / drag / revive ----------

	private updateDrags(): void {
		for (const p of this.players.values()) {
			if (!p.draggingId) continue;
			const t = this.players.get(p.draggingId);
			if (!t || t.state !== 'downed' || p.state !== 'ok') { this.releaseDrag(p); continue; }
			const d = dist(p, t);
			if (d > 22) {
				const k = (d - 22) / d;
				t.x += (p.x - t.x) * k;
				t.y += (p.y - t.y) * k;
			}
			if (d > CONFIG.interactRange * 2.5) this.releaseDrag(p);
		}
	}

	private releaseDrag(p: SimPlayer): void {
		if (!p.draggingId) return;
		const t = this.players.get(p.draggingId);
		if (t) t.draggedBy = null;
		p.draggingId = null;
		p.dragging = false;
	}

	private down(p: SimPlayer): void {
		if (this.home?.runner === p.id) this.home = undefined;
		p.state = 'downed';
		p.warmth = 0;
		p.downTimer = CONFIG.downed.bleedout;
		p.reviveTimer = 0;
		p.stats.downs++;
		this.downsThisWave++;
		this.releaseDrag(p);
		if (this.teamSize === 1 && this.selfReviveAvailable) {
			this.selfReviveAvailable = false;
			p.selfReviveTimer = CONFIG.downed.soloSelfReviveDelay;
		}
		this.emit({ kind: 'downed', who: p.id });
	}

	private revive(p: SimPlayer, warmth: number, by: SimPlayer | null): void {
		p.state = 'ok';
		p.warmth = warmth;
		p.downTimer = 0;
		p.reviveTimer = 0;
		p.selfReviveTimer = 0;
		if (p.draggedBy) {
			const d = this.players.get(p.draggedBy);
			if (d) this.releaseDrag(d);
		}
		if (by) {
			by.stats.rescues++;
			this.log.record({ ...this.moment, kind: 'rescue', who: p.id, by: by.id });
		}
		this.emit({ kind: 'revived', who: p.id, by: by?.id ?? null });
	}

	// ---------- warmth & hearth ----------

	private burn(dt: number): void {
		let rate = 0;
		if (this.phase === 'wave') rate = CONFIG.phases.waves[this.wave - 1].burn;
		else if (this.phase === 'lull') rate = CONFIG.phases.lullBurn;
		else rate = CONFIG.phases.prepBurn;
		if (this.fuel < CONFIG.hearth.smoulderBelow) rate *= CONFIG.hearth.smoulderMul;
		this.fuel = Math.max(0, this.fuel - rate * teamBurnFactor(this.teamSize) * dt);
		this.lowestFuel = Math.min(this.lowestFuel, this.fuel);
		this.fuelZeroFor = this.fuel <= 0 ? this.fuelZeroFor + dt : 0;
	}

	inLight(x: number, y: number): boolean {
		if (dist({ x, y }, this.world.hearth) < lightRadius(this.fuel)) return true;
		const lr = this.lanternRadius();
		for (const l of this.lanterns.values()) if (dist({ x, y }, l) < lr) return true;
		return false;
	}

	lanternRadius(): number {
		return CONFIG.lantern.radius * (this.modifier === 'freezing_mist' ? CONFIG.mistLanternMul : 1);
	}

	private updateWarmth(dt: number): void {
		const W = CONFIG.warmth;
		for (const p of this.players.values()) {
			p.feedCd -= dt;
			p.markCd -= dt;
			if (p.state === 'ok') {
				let delta: number;
				if (insideCabin(this.world, p.x, p.y)) delta = W.cabinBase + W.cabinPerFuel * this.fuel;
				else if (this.inLight(p.x, p.y)) delta = W.gainLight;
				else if (this.home?.kind === 'trail' && this.home.runner === p.id && this.home.sheltered) delta = 0;
				else delta = -(this.phase === 'wave' ? W.drainOutsideWave : W.drainOutside);
				p.warmth = Math.max(0, Math.min(W.max, p.warmth + delta * dt));
				if (p.warmth <= 0) this.down(p);
			} else if (p.state === 'downed') {
				if (p.selfReviveTimer > 0) {
					p.selfReviveTimer -= dt;
					if (p.selfReviveTimer <= 0) {
						this.log.record({ ...this.moment, kind: 'secondWind', by: p.id });
						this.revive(p, CONFIG.downed.soloSelfReviveWarmth, null);
					}
					continue;
				}
				p.downTimer -= dt;
				if (this.inLight(p.x, p.y)) {
					p.reviveTimer += dt;
					if (p.reviveTimer >= CONFIG.downed.reviveInLight) {
						const rescuer = p.draggedBy ? this.players.get(p.draggedBy) ?? null : null;
						this.revive(p, CONFIG.downed.flareWarmth, rescuer);
						continue;
					}
				} else {
					p.reviveTimer = 0;
				}
				if (p.downTimer <= 0) this.toSpirit(p);
			}
		}
	}

	private toSpirit(p: SimPlayer): void {
		if (p.draggedBy) {
			const d = this.players.get(p.draggedBy);
			if (d) this.releaseDrag(d);
		}
		for (let i = 0; i < 2; i++) {
			const k = p.slots[i];
			if (k) this.spawnItem(k, p.x + (i ? 12 : -12), p.y);
			p.slots[i] = null;
		}
		p.state = 'spirit';
		p.warmth = 0;
		this.log.record({ ...this.moment, kind: 'lost', by: p.id });
		this.emit({ kind: 'lost', who: p.id });
	}

	private respawnSpirits(): void {
		for (const p of this.players.values()) {
			if (p.state === 'ok') continue;
			const s = this.spawnSpot(0);
			p.x = s.x; p.y = s.y;
			p.state = 'ok';
			p.warmth = CONFIG.downed.respawnWarmth;
			p.selfReviveTimer = 0;
			p.draggedBy = null;
			this.emit({ kind: 'revived', who: p.id, by: null });
		}
	}

	// ---------- world: items, lanterns, gusts ----------

	private updateWorld(dt: number): void {
		this.pulseCd = Math.max(0, this.pulseCd - dt);
		if (this.pulseBeam && this.elapsed > this.pulseBeam.until) this.pulseBeam = null;
		for (const l of this.lanterns.values()) {
			l.life -= dt;
			if (l.life <= 0) this.lanterns.delete(l.id);
		}
		this.discoverClock -= dt;
		if (this.discoverClock <= 0) {
			this.discoverClock = 0.5;
			for (const it of this.items.values()) {
				if (this.known.has(it.id)) continue;
				for (const p of this.players.values()) if (this.canSee(p, it.x, it.y)) { this.known.add(it.id); break; }
			}
		}
		this.spawnTimer -= dt;
		if (this.spawnTimer <= 0) {
			this.spawnTimer = CONFIG.items.respawnEvery;
			this.topUp();
		}
		if (this.phase === 'wave') {
			this.gustTimer -= dt;
			if (this.gust === 'none' && this.gustTimer <= CONFIG.gust.warning) {
				this.gust = 'warning';
				this.emit({ kind: 'gustWarning' });
			} else if (this.gust === 'warning' && this.gustTimer <= 0) {
				this.gust = 'active';
				this.gustTimer = CONFIG.gust.duration;
			} else if (this.gust === 'active' && this.gustTimer <= 0) {
				this.gust = 'none';
				this.gustTimer = this.nextGustGap();
			}
		} else {
			this.gust = 'none';
		}
	}

	private nextGustGap(): number {
		return CONFIG.gust.minGap + this.rand() * (CONFIG.gust.maxGap - CONFIG.gust.minGap);
	}

	private fillItems(): void {
		this.items.clear();
		for (const k of ['wood', 'coal', 'oil'] as const) {
			for (let i = 0; i < CONFIG.items[k].target; i++) this.spawnRandom(k);
		}
	}

	private topUp(): void {
		const counts: Record<string, number> = { wood: 0, coal: 0, oil: 0 };
		for (const k of this.rack) counts[k]++;
		for (const it of this.items.values()) counts[it.k] = (counts[it.k] ?? 0) + 1;
		for (const p of this.players.values()) for (const k of p.slots) if (k) counts[k] = (counts[k] ?? 0) + 1;
		for (const k of ['wood', 'coal', 'oil'] as const) {
			if (counts[k] < CONFIG.items[k].target) { this.spawnRandom(k); }
		}
	}

	private spawnRandom(k: 'wood' | 'coal' | 'oil'): void {
		const c = this.world.size / 2;
		for (let tries = 0; tries < 30; tries++) {
			let x: number, y: number;
			if (k === 'coal') {
				const v = this.veins[Math.floor(this.rand() * this.veins.length)];
				x = v.x + (this.rand() - 0.5) * 140;
				y = v.y + (this.rand() - 0.5) * 140;
			} else {
				const range = CONFIG.items[k];
				const a = this.rand() * Math.PI * 2;
				const r = range.min + Math.sqrt(this.rand()) * (range.max - range.min);
				x = c + Math.cos(a) * r;
				y = c + Math.sin(a) * r;
			}
			if (!isBlocked(this.world, x, y, 10)) { this.spawnItem(k, x, y); return; }
		}
	}

	spawnItem(k: ItemKind, x: number, y: number): number {
		const id = this.nextId++;
		this.items.set(id, { id, k, x, y });
		return id;
	}

	private spawnSpot(i: number): { x: number; y: number } {
		const { hearth } = this.world;
		const offs = [[-40, 40], [40, 40], [-60, 10], [60, 10]];
		const o = offs[i % offs.length];
		return { x: hearth.x + o[0], y: hearth.y + o[1] };
	}

	private spawnSled(): void {
		const c = this.world.size / 2;
		for (let tries = 0; tries < 40; tries++) {
			const a = this.rand() * Math.PI * 2;
			const x = c + Math.cos(a) * CONFIG.sled.distance;
			const y = c + Math.sin(a) * CONFIG.sled.distance;
			if (!isBlocked(this.world, x, y, 30)) {
				this.sled = { x, y, open: false };
				this.emit({ kind: 'sled', x, y });
				return;
			}
		}
	}

	// ---------- phases ----------

	private updatePhase(dt: number): void {
		this.timeLeft -= dt;
		if (this.phase === 'wave' && !this.directorRequested && this.timeLeft <= DIRECTOR_LEAD && this.wave < CONFIG.phases.waves.length) {
			this.directorRequested = true;
			this.onDirectorNeeded?.(this.directorInput());
		}
		if (this.timeLeft > 0) return;
		if (this.phase === 'prep' || this.phase === 'lull') this.startWave();
		else if (this.phase === 'wave') {
			if (this.wave < CONFIG.phases.waves.length) this.startLull();
			else {
				// Resolve any last-second relight or solo second wind before awarding dawn.
				// The ordinary loss check still runs below, with the original deadlines.
				this.timeLeft = 0;
				if (this.fuel > 0 && [...this.players.values()].some(p => p.state === 'ok')) {
					this.finish('won', 'The storm broke at dawn.');
				}
			}
		}
	}

	private startWave(): void {
		this.wave++;
		this.phase = 'wave';
		this.timeLeft += CONFIG.phases.waves[this.wave - 1].duration;
		this.gust = 'none';
		this.gustTimer = 12 + this.rand() * 6;
		this.log.wave = emptyWave();
		if (this.hasHuman) {
			this.fox ??= new FoxQuest(this.world);
			this.fox.reveal(this.wave);
		}
		this.waveStartFuel = this.fuel;
		this.downsThisWave = 0;
		this.directorRequested = false;
		this.sled = null;
		if (this.modifier === 'supply_sled') this.spawnSled();
		const hasFlare = [...this.items.values()].some((i) => i.k === 'flare') || [...this.players.values()].some((p) => p.slots.includes('flare'));
		if (!hasFlare && this.teamSize > 1) this.spawnItem('flare', this.world.cabin.x + 30, this.world.cabin.y + 30);
		this.emit({ kind: 'phase', phase: 'wave', wave: this.wave });
	}

	private startLull(): void {
		const input = this.directorInput();
		const choice = this.nextModifier?.source === 'bedrock' && allowedModifiers(input).includes(this.nextModifier.modifier)
			? this.nextModifier : { ...ruleBasedChoice(input), source: 'rules' as const };
		this.phase = 'lull';
		this.timeLeft += CONFIG.phases.lull;
		this.gust = 'none';
		this.respawnSpirits();
		this.nextModifier = null;
		this.modifier = choice.modifier;
		this.modifierHistory.push(choice.modifier);
		this.emit({ kind: 'phase', phase: 'lull', wave: this.wave });
		this.lastDirector = { ...choice, mood: input.mood };
	}

	lastDirector: (DirectorChoice & { mood: DirectorInput['mood'] }) | null = null;

	applyDirector(choice: DirectorChoice): boolean {
		if (this.phase !== 'wave' || !this.directorRequested) return false;
		const input = this.directorInput();
		if (!allowedModifiers(input).includes(choice.modifier)) return false;
		this.nextModifier = choice;
		return true;
	}

	directorInput(): DirectorInput {
		const ps = [...this.players.values()];
		const avgWarmth = ps.reduce((s, p) => s + (p.state === 'ok' ? p.warmth : 0), 0) / Math.max(1, ps.length);
		let reserve = this.rack.reduce((sum, k) => sum + CONFIG.fuelValue[k], 0);
		for (const p of ps) for (const k of p.slots) if (k && CONFIG.fuelValue[k]) reserve += CONFIG.fuelValue[k];
		for (const it of this.items.values()) {
			if (CONFIG.fuelValue[it.k] && dist(it, this.world.hearth) < lightRadius(this.fuel)) reserve += CONFIG.fuelValue[it.k];
		}
		const input: DirectorInput = {
			wave: this.wave,
			fuel: Math.round(this.fuel),
			avgWarmth: Math.round(avgWarmth),
			reserveFuel: reserve,
			downsLastWave: this.downsThisWave,
			fuelChange: Math.round(this.fuel - this.waveStartFuel),
			teamSize: this.teamSize,
			lastWave: { ...this.log.wave },
			previous: [...this.modifierHistory],
			mood: 'steady',
		};
		input.mood = classify(input);
		return input;
	}

	private checkLoss(): void {
		if (!this.running) return;
		if (this.fuelZeroFor + 1e-8 >= CONFIG.hearth.deadGrace) return this.finish('lost', 'The hearth went out.');
		const ps = [...this.players.values()];
		if (ps.length > 0 && ps.every((p) => p.state !== 'ok' && p.selfReviveTimer <= 0)) {
			this.finish('lost', 'Everyone froze in the snow.');
		}
	}

	private finish(result: 'won' | 'lost', cause: string): void {
		this.completedWaves = result === 'won' ? this.wave : this.wavesSurvived();
		this.phase = result;
		this.result = { result, cause };
		this.emit({ kind: 'phase', phase: result, wave: this.wave });
	}

	wavesSurvived(): number {
		if (this.result) return this.completedWaves;
		if (this.phase === 'lull') return this.wave;
		return Math.max(0, this.wave - 1);
	}

	// ---------- views ----------

	private emit(e: ServerEvent): void {
		this.events.push(e);
	}

	playerView(p: SimPlayer): PlayerView {
		return {
			id: p.id, n: p.name, x: r1(p.x), y: r1(p.y), w: Math.round(p.warmth), s: p.state,
			draggedBy: p.draggedBy ?? undefined,
			reviveProgress: p.state !== 'downed' ? undefined : p.selfReviveTimer > 0
				? 1 - p.selfReviveTimer / CONFIG.downed.soloSelfReviveDelay
				: p.reviveTimer / CONFIG.downed.reviveInLight,
			sl: [...p.slots], d: p.dragging, b: p.bot, dt: Math.ceil(p.downTimer), c: p.selfReviveTimer > 0 ? 1 : 0, on: p.connected,
		};
	}

	canSee(viewer: SimPlayer, x: number, y: number): boolean {
		const pt = { x, y };
		const gustBlind = this.gust === 'active' && !insideCabin(this.world, viewer.x, viewer.y);
		if (gustBlind) return dist(viewer, pt) < CONFIG.gust.sight;
		if (dist(viewer, pt) < (viewer.state === 'spirit' ? CONFIG.spirit.light : CONFIG.personalLight)) return true;
		if (dist(pt, this.world.hearth) < lightRadius(this.fuel)) return true;
		const lr = this.lanternRadius();
		for (const l of this.lanterns.values()) if (dist(pt, l) < lr) return true;
		for (const p of this.players.values()) {
			if (p.state === 'spirit' && dist(pt, p) < CONFIG.spirit.light * 1.6) return true;
		}
		if (this.pulseBeam) {
			const dx = x - this.world.hearth.x;
			const dy = y - this.world.hearth.y;
			const d = Math.hypot(dx, dy);
			let da = Math.abs(Math.atan2(dy, dx) - this.pulseBeam.angle) % (Math.PI * 2);
			if (da > Math.PI) da = Math.PI * 2 - da;
			if (d < CONFIG.pulse.range && da < 0.16) return true;
		}
		return false;
	}

	snapshotFor(id: string): Snapshot {
		const viewer = this.players.get(id);
		const items: ItemView[] = [];
		for (const it of this.items.values()) {
			if (!viewer || this.canSee(viewer, it.x, it.y)) items.push({ id: it.id, k: it.k, x: r1(it.x), y: r1(it.y) });
		}
		const lr = this.lanternRadius();
		const lanterns: LanternView[] = [...this.lanterns.values()].map((l) => ({ id: l.id, x: r1(l.x), y: r1(l.y), r: lr, life: Math.ceil(l.life) }));
		return {
			t: 'snapshot',
			fox: this.fox?.snapshot(),
			home: this.home ? { ...this.home, seconds: r1(this.home.seconds) } : undefined,
			canRing: viewer && this.canRing(viewer),
			rack: this.rack.length ? [...this.rack] : undefined,
			tick: this.tickNo,
			ackSeq: viewer?.ackSeq ?? 0,
			phase: this.phase,
			wave: this.wave,
			wavesSurvived: this.wavesSurvived(),
			timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
			fuel: Math.round(this.fuel * 10) / 10,
			relightSeconds: this.fuel <= 0 ? Math.max(0, Math.ceil(CONFIG.hearth.deadGrace - this.fuelZeroFor)) : undefined,
			pulseCd: Math.ceil(this.pulseCd),
			flares: 0,
			gust: this.gust,
			modifier: this.phase === 'wave' ? this.modifier : null,
			selfRevive: this.teamSize === 1 && this.selfReviveAvailable,
			players: [...this.players.values()].map((p) => this.playerView(p)),
			items,
			lanterns,
			sled: this.sled,
		};
	}

	private nearest<T extends { x: number; y: number }>(list: T[], from: { x: number; y: number }, range: number): T | null {
		let best: T | null = null;
		let bd = range;
		for (const it of list) {
			const d = dist(it, from);
			if (d < bd) { bd = d; best = it; }
		}
		return best;
	}
}

export function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

const r1 = (v: number) => Math.round(v * 10) / 10;

export type { PlayerState };
