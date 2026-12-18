import type { NightMoment, ServerMsg } from '../../shared/src/protocol';

type Recap = Extract<ServerMsg, { t: 'ended' }>;

function priority(m: NightMoment): number {
	switch (m.kind) {
		case 'fox': return 9;
		case 'shared': return 7;
		case 'dig': return 6;
		case 'relight': return 10;
		case 'rescue': return 9;
		case 'guide': return 8;
		case 'secondWind': return 7;
		case 'lost': return 5;
		case 'lantern': return 3;
		case 'stoke': return m.fuel <= 10 ? 7 : m.item === 'coal' ? 4 : 2;
	}
}

export function journal(recap: Recap, me: string): { at: number; text: string }[] {
	const names = new Map(recap.stats.map(p => [p.id, p.name]));
	const name = (id: string, subject = false) => id === me ? (subject ? 'You' : 'you')
		: names.get(id) ?? (subject ? 'A teammate' : 'a teammate');
	function describe(m: NightMoment): string {
		const who = name(m.by, true);
		switch (m.kind) {
			case 'fox': return `${who} led Pip out of the snow and into the cabin.`;
			case 'shared': return `${who} shared warmth with ${name(m.who)}.`;
			case 'dig': return `${who} dug up coal where Pip marked the snow.`;
			case 'guide': return `${who} answered the bell and lit the way home for ${name(m.who)}.`;
			case 'rescue': return `${who} got ${name(m.who)} back on ${m.who === me ? 'your' : 'their'} feet.`;
			case 'relight': return `${who} rekindled the fire with ${m.secondsLeft}s to spare.`;
			case 'secondWind': return `${who} caught a second wind and stood up in the snow.`;
			case 'lost': return `${who} became a spirit light in the storm.`;
			case 'lantern': return `${who} planted a lantern in the dark beyond the cabin.`;
			case 'stoke': {
				const fuel = m.item === 'wood' ? 'a log' : 'coal';
				return m.fuel < 20
					? `${who} added ${fuel} with just ${m.fuel} fuel left in the hearth.`
					: `${who} added ${fuel}. The firelight reached farther into the snow.`;
			}
		}
	}

	// Pick a personal moment and the strongest remaining moment of a different kind.
	const best = [...recap.moments].sort((a, b) => priority(b) - priority(a));
	const personal = best.find(m => m.by === me || ('who' in m && m.who === me));
	const first = personal ?? best[0];
	if (!first) return [{ at: recap.duration, text: recap.cause }];
	const second = best.find(m => m.kind !== first.kind);
	return (second ? [first, second] : [first])
		.sort((a, b) => a.at - b.at)
		.map(m => ({ at: m.at, text: describe(m) }));
}
