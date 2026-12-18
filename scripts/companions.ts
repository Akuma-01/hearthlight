// Same maps and bot RNG in each mode. The simulated player stays by the fire.
import { CONFIG } from '../shared/src/config';
import { mulberry32 } from '../shared/src/rng';
import { BOT_NAMES, BotDriver } from '../server/src/sim/bots';
import { ruleBasedChoice } from '../server/src/sim/director-rules';
import { Game } from '../server/src/sim/game';

const runs = Number(process.argv[2] ?? 50);
for (const mode of ['idle', 'tend', 'tend + guide']) {
	let wins = 0, calls = 0, answers = 0, returns = 0, early = 0;
	for (let i = 0; i < runs; i++) {
		const seed = 1003 + i * 31;
		const g = new Game({ seed });
		const crew = new BotDriver(g, mulberry32(seed + 7));
		const player = g.addPlayer('player', 'Rowan');
		for (let n = 0; n < 2; n++) crew.register(g.addPlayer('bot' + n, BOT_NAMES[n], true), n);
		g.onDirectorNeeded = input => g.applyDirector({ ...ruleBasedChoice(input), source: 'rules' });
		g.start();
		let lastCall = -1, earlyBell = false;
		while (g.running) {
			const tick = g.tickNo;
			if (mode !== 'idle') {
				const act = tick % (CONFIG.tickHz * 2) === 0 && g.fuel <= 70 && g.rack.length > 0;
				g.queueInput(player.id, { seq: tick + 1, dx: 0, dy: 0, act });
			}
			if (g.home?.kind === 'call') {
				if (lastCall !== g.home.call) {
					lastCall = g.home.call;
					if (g.elapsed < 60) earlyBell = true;
					calls++;
				}
				if (mode === 'tend + guide' && tick - lastCall === CONFIG.tickHz && g.fuel > 15) {
					g.guide(player.id, lastCall);
					answers++;
				}
			}
			crew.tick(1 / CONFIG.tickHz);
			g.tick(1 / CONFIG.tickHz);
			g.events.length = 0;
		}
		if (earlyBell) early++;
		if (g.phase === 'won') wins++;
		returns += player.stats.guides ?? 0;
	}
	console.log({ mode, runs, wins, firstMinuteCallsInGames: early, calls, answers, returns });
}
