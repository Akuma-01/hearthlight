import { describe, expect, it, vi } from 'vitest';
import { cardText } from '../../client/src/postcard';
import { journal } from '../../client/src/journal';
import { CONFIG } from '../../shared/src/config';
import type { NightMoment, ServerMsg } from '../../shared/src/protocol';
import { Director } from '../src/director';
import { allowedModifiers, ruleBasedChoice } from '../src/sim/director-rules';
import { Game } from '../src/sim/game';
import { NightLog } from '../src/sim/night-log';

const send = vi.hoisted(() => vi.fn());
vi.mock('@aws-sdk/client-bedrock-runtime', () => ({
	BedrockRuntimeClient: class { send = send; },
	ConverseCommand: class { constructor(public input: unknown) {} },
}));

const dt = 1 / CONFIG.tickHz;
function setup() {
	const game = new Game({ seed: 82 });
	const guide = game.addPlayer('keeper', 'Rowan');
	const runner = game.addPlayer('runner', 'Fern');
	game.start();
	function advance() {
		game.timeLeft = 0;
		game.tick(dt);
	}
	advance();
	return { game, guide, runner, advance };
}

function recap(moments: NightMoment[]): Extract<ServerMsg, { t: 'ended' }> {
	const { guide, runner } = setup();
	return {
		t: 'ended', result: 'lost', cause: 'The hearth went out.', moments,
		stats: [guide.stats, runner.stats], duration: 150, wavesSurvived: 1, lowestFuel: 0,
	};
}

describe('cabin journal', () => {
	it('adds Pip to the postcard only after the rescue and keeps shared warmth anonymous', () => {
		const match = recap([{ at: 12, kind: 'shared', by: 'keeper', who: 'runner' }]);
		const first = cardText(match, 'runner', false);
		expect(first.rescued).toBe(false);
		expect(first.entries[0].text).toBe('A teammate shared warmth with you.');
		match.moments.push({ at: 56, kind: 'fox', by: 'keeper' });
		const signed = cardText(match, 'runner', true);
		expect(signed.rescued).toBe(true);
		expect(signed.entries[1].text).toBe('Rowan led Pip out of the snow and into the cabin.');
	});

	it('tells the same rescue from both seats and remembers the closest relight', () => {
		const log = new NightLog();
		log.record({ at: 20, by: 'runner', kind: 'relight', secondsLeft: 3 });
		log.record({ at: 50, by: 'keeper', kind: 'guide', who: 'runner' });
		log.record({ at: 60, by: 'runner', kind: 'relight', secondsLeft: .5 });
		const match = recap(log.moments());
		expect(match.moments).toHaveLength(2);
		expect(journal(match, 'keeper')).toEqual([
			{ at: 50, text: 'You answered the bell and lit the way home for Fern.' },
			{ at: 60, text: 'Fern rekindled the fire with 0.5s to spare.' },
		]);
		expect(journal(match, 'runner')[0].text).toContain('Rowan answered the bell and lit the way home for you');
	});

	it('includes a personal contribution alongside the biggest team event', () => {
		const match = recap([
			{ at: 5, kind: 'lantern', by: 'keeper' },
			{ at: 60, kind: 'relight', by: 'runner', secondsLeft: 1 },
			{ at: 100, kind: 'rescue', by: 'runner', who: 'departed' },
		]);
		expect(journal(match, 'keeper').map(m => m.at)).toEqual([5, 60]);
		expect(journal(match, 'runner')[1].text).toContain('a teammate');
		expect(journal(recap([]), 'keeper')).toEqual([{ at: 150, text: match.cause }]);
	});

	it('records the grace remaining before a feed resets it', () => {
		const { game, guide } = setup();
		game.fuel = 0;
		for (let i = 0; i < CONFIG.tickHz * 4; i++) game.tick(dt);
		guide.slots[0] = 'wood';
		game.use(guide.id, 0);
		expect(game.log.moments()).toMatchObject([{ kind: 'relight', secondsLeft: 1, by: guide.id }]);
		expect(game.directorInput().lastWave?.relights).toBe(1);
	});

	it('records only successful guides and resets wave counts without losing the journal', () => {
		const { game, runner, guide, advance } = setup();
		game.devCommand(runner.id, 'tp', 350);
		game.ring(runner.id);
		game.guide(guide.id, game.tickNo);
		expect(game.log.moments()).toHaveLength(0);
		Object.assign(runner, game.world.hearth);
		game.tick(dt);
		expect(game.directorInput().lastWave?.guides).toBe(1);
		advance();
		expect(game.lastDirector?.reason).toMatch(/bell|footprints/);
		advance();
		expect(game.directorInput().lastWave?.guides).toBe(0);
		expect(game.log.moments()).toMatchObject([{ kind: 'guide', by: guide.id, who: runner.id }]);
	});

	it('restores one stage per completed wave and starts fresh on a new night', () => {
		const { game, advance } = setup();
		for (let wave = 1; wave <= 5; wave++) {
			expect(game.snapshotFor('runner').wavesSurvived).toBe(wave - 1);
			advance();
			expect(game.snapshotFor('runner').wavesSurvived).toBe(wave);
			if (wave < 5) advance();
		}
		expect(setup().game.snapshotFor('runner').wavesSurvived).toBe(0);
	});
});

describe('postcards', () => {
	it('hides all names including those referenced by journal events unless opted in', () => {
		const match = recap([
			{ kind: 'guide', at: 12, by: 'keeper', who: 'runner' },
			{ kind: 'relight', at: 21, by: 'runner', secondsLeft: 1.5 },
		]);
		const anonymous = cardText(match, 'keeper', false);
		expect(JSON.stringify(anonymous)).not.toMatch(/Rowan|Fern|keeper|runner/);
		expect(anonymous.entries[0].text).toContain('You answered the bell');
		const signed = cardText(match, 'keeper', true);
		expect(signed.crew).toContain('Rowan');
		expect(signed.entries[1].text).toContain('Fern rekindled');
		expect(cardText(match, 'keeper', false)).toEqual(anonymous);
	});

	it('keeps the original outcome, times and stats even on an uneventful loss', () => {
		const match = recap([]);
		const loss = cardText(match, 'runner', false);
		expect(loss.title).toBe('The storm won');
		expect(loss.entries).toEqual([{ at: 150, text: match.cause }]);
		expect(loss.stats.map(pair => pair[1])).toEqual(['1 / 5', '2:30', '0']);
		const win = cardText({ ...match, result: 'won', duration: 410, wavesSurvived: 5,
			cause: 'The storm broke at dawn.' }, 'runner', false);
		expect(win.title).toBe('Dawn breaks');
		expect(win.stats[1][1]).toBe('6:50');
	});
});

describe('storm memory', () => {
	it('reacts to lanterns within the existing difficulty and repetition limits', () => {
		const { game, runner } = setup();
		game.devCommand(runner.id, 'tp', 350);
		runner.slots[0] = 'oil';
		game.use(runner.id, 0);
		const input = game.directorInput();
		expect(ruleBasedChoice(input).modifier).toBe('freezing_mist');
		for (const mood of ['cruising', 'steady', 'struggling'] as const) {
			const next = { ...input, mood, previous: ['freezing_mist' as const] };
			expect(allowedModifiers(next)).toContain(ruleBasedChoice(next).modifier);
			expect(ruleBasedChoice(next).modifier).not.toBe('freezing_mist');
		}
	});

	it('rechecks the modifier if a team loses its fire after the model responds', () => {
		const { game, advance } = setup();
		game.directorRequested = true;
		expect(game.applyDirector({ source: 'bedrock', modifier: 'headwind_gust', reason: 'Hold on.' })).toBe(true);
		game.fuel = 0;
		advance();
		expect(game.lastDirector).toMatchObject({ mood: 'struggling', source: 'rules', modifier: 'supply_sled' });
	});

	it('sends only aggregate memory to the model and falls back on an unusable line', async () => {
		const { game, runner } = setup();
		game.log.record({ kind: 'guide', by: 'keeper', who: runner.id, at: 12 });
		const input = game.directorInput();
		const director = new Director('test-model');
		const response = (reason: string) => ({ output: { message: { content: [
			{ toolUse: { input: { modifier: 'headwind_gust', reason } } },
		] } } });
		send.mockResolvedValueOnce(response('Your bell reaches me through the wind.'));
		expect((await director.choose(input)).source).toBe('bedrock');
		const prompt = send.mock.calls[0][0].input.messages[0].content[0].text;
		expect(JSON.parse(prompt).team.lastWave.guides).toBe(1);
		expect(prompt).not.toMatch(/keeper|runner|Rowan|Fern/);
		send.mockResolvedValueOnce(response('❄❄❄'));
		expect(await director.choose(input)).toMatchObject({ source: 'rules', reason: expect.stringContaining('bell') });
	});
});
