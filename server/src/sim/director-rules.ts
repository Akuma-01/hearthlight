import type { NightLog } from './night-log';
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
	lastWave?: NightLog['wave'];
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
	const w = i.lastWave;
	const pick = w?.lanterns && allowed.includes('freezing_mist') ? 'freezing_mist' : allowed[0];
	const lines = LINES[pick];
	let reason = lines[i.wave % lines.length];
	// The storm remembers one thing the crew actually did, even without a model.
	if (w?.relights) reason = 'I watched your last ember die. Somehow you found another.';
	else if (w?.rescues) reason = 'I took one of you down. You went back through the cold for them.';
	else if (w?.foxRescued) reason = 'I counted your boots in the snow. Where did those little paws come from?';
	else if (w?.warmthGifts) reason = 'You gave away your warmth. I’ll have to chill you both.';
	else if (w?.guides) {
		const echoes = [
			pick === 'headwind_gust' ? 'Your bell showed me the way home, too. Feel the wind turn.'
				: 'I buried your footprints. You lit them all the way home.',
			'Even under all this snow I can still hear your bell.',
			'I followed your golden tracks. They led me straight to your door.',
			'Your bell called them home. Can it wake the sun?',
		];
		reason = echoes[(i.wave - 1 + echoes.length) % echoes.length];
	} else if (w?.lanterns && pick === 'freezing_mist') reason = 'I saw your lanterns bloom. Let’s see how far they shine in mist.';
	else if (w?.coal) reason = i.wave % 2 ? 'I saw you feed the hearth coal. I can wait.' : 'That coal bought you time. I have all night.';
	else if (i.downsLastWave) reason = 'I saw you fall in the snow. Keep the fire close.';
	else if (i.fuelChange < -25) reason = 'I watched the light draw back from the trees. Mind the embers.';
	return { modifier: pick, reason };
}
