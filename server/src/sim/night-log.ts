import type { NightMoment } from '../../../shared/src/protocol';

export function emptyWave() {
	return { foxRescued: 0, warmthGifts: 0, guides: 0, rescues: 0, lanterns: 0, relights: 0, coal: 0 };
}

// Keep one highlight per kind per participant. Names never enter the Director input.
export class NightLog {
	private highlights = new Map<string, NightMoment>();
	wave = emptyWave();

	record(m: NightMoment): void {
		switch (m.kind) {
			case 'fox': this.wave.foxRescued++; break;
			case 'shared': this.wave.warmthGifts++; break;
			case 'guide': this.wave.guides++; break;
			case 'rescue': this.wave.rescues++; break;
			case 'lantern': this.wave.lanterns++; break;
			case 'relight': this.wave.relights++; break;
			case 'stoke': if (m.item === 'coal') this.wave.coal++; break;
		}
		const participants = 'who' in m ? [m.by, m.who] : [m.by];
		for (const id of participants) {
			const key = id + ':' + m.kind;
			const old = this.highlights.get(key);
			if (old) {
				if (m.kind === 'stoke' && old.kind === 'stoke' && m.fuel >= old.fuel) continue;
				if (m.kind === 'relight' && old.kind === 'relight' && m.secondsLeft >= old.secondsLeft) continue;
			}
			this.highlights.set(key, m);
		}
	}

	moments(): NightMoment[] {
		return [...new Set(this.highlights.values())].sort((a, b) => a.at - b.at);
	}
}
