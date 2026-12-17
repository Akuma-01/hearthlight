import type { ModifierId } from '../../../shared/src/config';

export type Mood = 'cruising' | 'steady' | 'struggling';

export interface DirectorInput {
	wave: number;
	fuel: number;
	avgWarmth: number;
	reserveFuel: number;
	downsLastWave: number;
	fuelChange: number;
	teamSize: number;
	previous: ModifierId[];
	mood: Mood;
}

export interface DirectorChoice {
	modifier: ModifierId;
	reason: string;
	source: 'bedrock' | 'rules';
}

export function classify(i: Omit<DirectorInput, 'mood'>): Mood {
	const effective = i.fuel + i.reserveFuel * 0.5;
	if (i.downsLastWave >= Math.max(1, Math.ceil(i.teamSize / 2)) || effective < 35 || i.fuelChange < -25) return 'struggling';
	if (i.downsLastWave === 0 && effective >= 60 && i.fuelChange >= -5 && i.avgWarmth >= 40) return 'cruising';
	return 'steady';
}

export function allowedModifiers(i: DirectorInput): ModifierId[] {
	let list: ModifierId[];
	if (i.mood === 'cruising') list = ['headwind_gust', 'freezing_mist', 'steady_storm'];
	else if (i.mood === 'struggling') list = i.teamSize >= 2 ? ['supply_sled', 'steady_storm'] : ['steady_storm'];
	else list = ['steady_storm'];
	const prev = i.previous[i.previous.length - 1];
	const filtered = list.filter((m) => m !== prev || m === 'steady_storm');
	return filtered.length > 0 ? filtered : list;
}

const LINES: Record<ModifierId, string[]> = {
	headwind_gust: ['The wind has learned the way home. It pushes back now.', 'You make it look easy. The wind turns against the cabin.'],
	freezing_mist: ['A freezing mist rolls in. Lanterns will barely reach.', 'Too comfortable. The mist will swallow your lanterns.'],
	supply_sled: ['A supply sled lies abandoned in the far snow. Two can open it.', 'The storm shows mercy: a sled of coal, far out in the dark.'],
	steady_storm: ['The storm holds its breath and keeps on falling.', 'Nothing new tonight. Just the cold, and the long dark.'],
};

export function ruleBasedChoice(i: DirectorInput): Omit<DirectorChoice, 'source'> {
	const allowed = allowedModifiers(i);
	const pick = i.mood === 'cruising'
		? allowed.find((m) => m !== 'steady_storm') ?? 'steady_storm'
		: allowed[0];
	const lines = LINES[pick];
	return { modifier: pick, reason: lines[i.wave % lines.length] };
}
