export const CONFIG = {
	tickHz: 20,
	snapshotHz: 10,
	maxPlayers: 4,

	world: { size: 2400, treeCount: 420, cabinClear: 230 },
	cabin: { w: 200, h: 160, wall: 12, door: 56 },
	playerRadius: 11,
	playerSpeed: 160,
	interactRange: 46,
	hearthFeedRange: 70,

	hearth: { start: 60, max: 100, lightBase: 120, lightPerFuel: 2.8, deadGrace: 5, smoulderBelow: 20, smoulderMul: 0.55 },
	personalLight: 70,
	fuelValue: { wood: 12, coal: 34 } as Record<string, number>,

	warmth: {
		max: 100,
		drainOutside: 4,
		drainOutsideWave: 5,
		drainOutsideLull: 2,
		gainLight: 10,
		cabinBase: 5,
		cabinPerFuel: 0.1,
		slowStart: 50,
		slowMin: 0.6,
	},

	phases: {
		prep: 15,
		lull: 20,
		waves: [
			{ duration: 50, burn: 0.85 },
			{ duration: 55, burn: 1.1 },
			{ duration: 60, burn: 1.3 },
			{ duration: 70, burn: 1.45 },
			{ duration: 80, burn: 1.65 },
		],
		lullBurn: 0.5,
		prepBurn: 0,
	},
	teamBurn: [0, 0.44, 0.64, 0.74, 0.8],

	gust: { minGap: 20, maxGap: 30, warning: 3, duration: 5, sight: 35 },

	downed: { bleedout: 30, reviveInLight: 3, flareWarmth: 30, respawnWarmth: 50, dragSpeed: 0.5, soloSelfReviveDelay: 2.5, soloSelfReviveWarmth: 40 },
	spirit: { light: 60, speed: 1.15 },

	lantern: { radius: 90, life: 45 },
	pulse: { cooldown: 20, cost: 5, speed: 900, range: 1500 },
	home: { callSeconds: 10, trailSeconds: 12, radius: 34, spacing: 22, maxPoints: 112 },
	rackSize: 4,
	share: { warmth: 20, minimum: 40, cold: 50, range: 52 },
	pip: { distance: 330, followGap: 34, digSeconds: 2, cacheRange: 50, firstCache: 500, extraDistance: 80 },
	mark: { life: 5, cooldown: 2 },

	items: {
		wood: { min: 260, max: 900, target: 46 },
		coal: { min: 880, max: 1120, target: 7 },
		oil: { min: 350, max: 1000, target: 6 },
		respawnEvery: 2.5,
		doorWood: 4,
	},

	sled: { coal: 2, openRadius: 60, distance: 960 },
	headwindSlow: 0.75,
	mistLanternMul: 0.5,

	director: { timeoutMs: 3000, reasonMax: 90 },
} as const;

export type ItemKind = 'wood' | 'coal' | 'oil' | 'flare';
export type Phase = 'lobby' | 'prep' | 'wave' | 'lull' | 'won' | 'lost';
export type ModifierId = 'headwind_gust' | 'freezing_mist' | 'supply_sled' | 'steady_storm';
export type MarkKind = 'coal' | 'help' | 'back';
export type PlayerState = 'ok' | 'downed' | 'spirit';

export function lightRadius(fuel: number): number {
	return CONFIG.hearth.lightBase + CONFIG.hearth.lightPerFuel * fuel;
}

export function teamBurnFactor(teamSize: number): number {
	return CONFIG.teamBurn[Math.max(1, Math.min(4, teamSize))];
}
