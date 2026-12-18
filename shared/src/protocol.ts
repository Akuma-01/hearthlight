import { z } from 'zod';
import type { ItemKind, MarkKind, ModifierId, Phase, PlayerState } from './config';

const name = z.string().trim().min(1).max(16).regex(/^[\p{L}\p{N} _.'-]+$/u);
const finite = z.number().finite();

export const ClientMsg = z.discriminatedUnion('t', [
	z.object({ t: z.literal('create'), name, bots: z.number().int().min(0).max(3).optional(), solo: z.boolean().optional() }),
	z.object({ t: z.literal('join'), code: z.string().length(4).regex(/^[A-Z]+$/), name, token: z.string().max(64).optional() }),
	z.object({ t: z.literal('ready'), ready: z.boolean() }),
	z.object({ t: z.literal('bots'), count: z.number().int().min(0).max(3) }),
	z.object({ t: z.literal('input'), seq: z.number().int().nonnegative(), dx: finite.min(-1).max(1), dy: finite.min(-1).max(1), act: z.boolean(), dig: z.boolean().optional() }),
	z.object({ t: z.literal('use'), slot: z.union([z.literal(0), z.literal(1)]) }),
	z.object({ t: z.literal('drop'), slot: z.union([z.literal(0), z.literal(1)]) }),
	z.object({ t: z.literal('pulse'), angle: finite }),
	z.object({ t: z.literal('warm'), to: z.string().min(1).max(16) }),
	z.object({ t: z.literal('bell') }),
	z.object({ t: z.literal('guide'), call: z.number().int().nonnegative() }),
	z.object({ t: z.literal('mark'), kind: z.enum(['coal', 'help', 'back']) }),
	z.object({ t: z.literal('rematch') }),
	z.object({ t: z.literal('ping'), ts: finite }),
	z.object({ t: z.literal('dev'), cmd: z.enum(['skip', 'fuel', 'cold', 'gust', 'down', 'tp']), value: finite.optional() }),
]);
export type ClientMsg = z.infer<typeof ClientMsg>;

export interface PlayerView {
	id: string;
	n: string;
	x: number;
	y: number;
	w: number;
	s: PlayerState;
	sl: (ItemKind | null)[];
	d: boolean;
	b: boolean;
	dt: number;
	reviveProgress?: number;
	draggedBy?: string;
	c: number;
	on: boolean;
}

export interface ItemView { id: number; k: ItemKind; x: number; y: number; }
export interface LanternView { id: number; x: number; y: number; r: number; life: number; }

export type TrackPoint = [number, number];
export type HomeView = { runner: string; seconds: number } & (
	| { kind: 'call'; call: number }
	| { kind: 'trail'; by: string; path: TrackPoint[]; sheltered: boolean }
);

export type FoxView = { x: number; y: number } & (
	| { state: 'lost' }
	| { state: 'following'; leader: string }
	| { state: 'home'; cache?: { x: number; y: number; progress: number; helpers: string[] } }
);

export interface Snapshot {
	fox?: FoxView;
	home?: HomeView;
	rack?: ('wood' | 'coal')[];
	canRing?: boolean;
	t: 'snapshot';
	tick: number;
	ackSeq: number;
	phase: Phase;
	wave: number;
	wavesSurvived: number;
	timeLeft: number;
	fuel: number;
	relightSeconds?: number;
	pulseCd: number;
	flares: number;
	gust: 'none' | 'warning' | 'active';
	modifier: ModifierId | null;
	selfRevive: boolean;
	players: PlayerView[];
	items: ItemView[];
	lanterns: LanternView[];
	sled: { x: number; y: number; open: boolean } | null;
}

export type NightMoment = { at: number; by: string } & (
	| { kind: 'guide' | 'rescue' | 'shared'; who: string }
	| { kind: 'relight'; secondsLeft: number }
	| { kind: 'stoke'; fuel: number; item: 'wood' | 'coal' }
	| { kind: 'lantern' | 'secondWind' | 'lost' | 'fox' | 'dig' }
);

export interface PlayerStats { id: string; name: string; bot: boolean; fuelCarried: number; guides?: number; rescues: number; downs: number; coal: number; }

export type ServerEvent =
	| { kind: 'warm'; by: string; to: string }
	| { kind: 'foxHome' | 'dug'; by: string }
	| { kind: 'homecoming'; who: string; by: string }
	| { kind: 'pickup'; by: string; item: ItemKind }
	| { kind: 'feed'; by: string; item: ItemKind; amount: number }
	| { kind: 'downed'; who: string }
	| { kind: 'revived'; who: string; by: string | null }
	| { kind: 'lost'; who: string }
	| { kind: 'pulse'; x: number; y: number; angle: number }
	| { kind: 'mark'; who: string; mark: MarkKind; x: number; y: number }
	| { kind: 'gustWarning' }
	| { kind: 'sled'; x: number; y: number }
	| { kind: 'sledOpen' }
	| { kind: 'phase'; phase: Phase; wave: number }
	| { kind: 'lantern'; x: number; y: number }
	| { kind: 'prompt'; text: string };

export type ServerMsg =
	| { t: 'welcome'; playerId: string; token: string; code: string; solo: boolean }
	| { t: 'started'; seed: number }
	| { t: 'lobby'; code: string; hostId: string; bots: number; players: { id: string; n: string; ready: boolean; b: boolean; on: boolean }[] }
	| Snapshot
	| { t: 'event'; e: ServerEvent }
	| { t: 'director'; modifier: ModifierId; reason: string; source: 'bedrock' | 'rules'; mood: 'cruising' | 'steady' | 'struggling' }
	| { t: 'ended'; result: 'won' | 'lost'; cause: string; moments: NightMoment[]; stats: PlayerStats[]; lowestFuel: number; wavesSurvived: number; duration: number }
	| { t: 'pong'; ts: number }
	| { t: 'error'; code: string; message: string };
