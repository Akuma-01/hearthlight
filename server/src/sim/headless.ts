import { CONFIG } from '../../../shared/src/config';
import { mulberry32 } from '../../../shared/src/rng';
import { BOT_NAMES, BotDriver } from './bots';
import { ruleBasedChoice } from './director-rules';
import { Game } from './game';

export interface MatchResult {
	team: number;
	result: 'won' | 'lost';
	cause: string;
	waves: number;
	lowestFuel: number;
	downs: number;
	duration: number;
	modifiers: string[];
}

export function runHeadless(team: number, seed: number): MatchResult {
	const game = new Game({ seed });
	const rand = mulberry32(seed + 7);
	const bots = new BotDriver(game, rand);
	for (let i = 0; i < team; i++) bots.register(game.addPlayer(`b${i}`, BOT_NAMES[i], true), i);
	game.onDirectorNeeded = (input) => { game.applyDirector({ ...ruleBasedChoice(input), source: 'rules' }); };
	game.start();
	const dt = 1 / CONFIG.tickHz;
	let guard = 0;
	while (game.running && guard++ < 20 * 60 * 12) {
		bots.tick(dt);
		game.tick(dt);
		game.events.length = 0;
	}
	const downs = [...game.players.values()].reduce((s, p) => s + p.stats.downs, 0);
	return {
		team,
		result: game.result?.result ?? 'lost',
		cause: game.result?.cause ?? 'timeout',
		waves: game.wavesSurvived(),
		lowestFuel: Math.round(game.lowestFuel),
		downs,
		duration: Math.round(game.elapsed),
		modifiers: game.modifierHistory,
	};
}
