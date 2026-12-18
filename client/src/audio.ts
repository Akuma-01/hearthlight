export class Audio {
	private ctx: AudioContext | null = null;
	private master!: GainNode;
	private windGain!: GainNode;
	private windFilter!: BiquadFilterNode;
	private fireGain!: GainNode;
	private rumbleGain!: GainNode;
	private noise!: AudioBuffer;
	private crackleClock = 0;
	private quietUntil = 0;
	private finale?: GainNode;
	muted = false;
	fuel = 60;
	wind = 0.2;

	start(): void {
		if (this.ctx) { void this.ctx.resume(); return; }
		const ctx = new AudioContext();
		this.ctx = ctx;
		this.master = ctx.createGain();
		this.master.gain.value = this.muted ? 0 : 0.7;
		this.master.connect(ctx.destination);
		this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
		const d = this.noise.getChannelData(0);
		let brown = 0;
		for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; brown = (brown + 0.02 * w) / 1.02; d[i] = w * 0.6 + brown * 2; }

		const wind = this.loop();
		this.windFilter = ctx.createBiquadFilter();
		this.windFilter.type = 'bandpass';
		this.windFilter.Q.value = 0.8;
		this.windFilter.frequency.value = 500;
		this.windGain = ctx.createGain();
		this.windGain.gain.value = 0.1;
		wind.connect(this.windFilter).connect(this.windGain).connect(this.master);
		const lfo = ctx.createOscillator();
		lfo.frequency.value = 0.13;
		const lfoAmt = ctx.createGain();
		lfoAmt.gain.value = 220;
		lfo.connect(lfoAmt).connect(this.windFilter.frequency);
		lfo.start();

		const rumble = this.loop();
		const lp = ctx.createBiquadFilter();
		lp.type = 'lowpass';
		lp.frequency.value = 180;
		this.rumbleGain = ctx.createGain();
		this.rumbleGain.gain.value = 0.2;
		rumble.connect(lp).connect(this.rumbleGain).connect(this.master);

		this.fireGain = ctx.createGain();
		this.fireGain.gain.value = 0.5;
		this.fireGain.connect(this.master);
	}

	private loop(): AudioBufferSourceNode {
		const src = this.ctx!.createBufferSource();
		src.buffer = this.noise;
		src.loop = true;
		src.start(0, Math.random() * 2);
		return src;
	}

	setMuted(m: boolean): void {
		this.muted = m;
		if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.1);
	}

	update(dt: number, nearHearth: number): void {
		if (!this.ctx) return;
		const t = this.ctx.currentTime;
		const wind = this.finale ? 0 : (0.05 + this.wind * 0.5) * (t < this.quietUntil ? 0.18 : 1);
		this.windGain.gain.setTargetAtTime(wind, t, 0.4);
		this.windFilter.Q.value = 0.6 + this.wind * 1.4;
		const fireLevel = (this.finale ? 0.22 : this.fuel / 100) * (0.35 + 0.65 * nearHearth);
		this.rumbleGain.gain.setTargetAtTime(fireLevel * 0.55, t, 0.3);
		this.fireGain.gain.setTargetAtTime(fireLevel, t, 0.3);
		this.crackleClock -= dt;
		if (!this.finale && this.crackleClock <= 0 && this.fuel > 0) {
			this.crackleClock = 0.03 + Math.random() * (0.5 - this.fuel / 260);
			this.crackle();
		}
	}

	private crackle(): void {
		const ctx = this.ctx!;
		const src = ctx.createBufferSource();
		src.buffer = this.noise;
		const hp = ctx.createBiquadFilter();
		hp.type = 'highpass';
		hp.frequency.value = 1500 + Math.random() * 3000;
		const g = ctx.createGain();
		const t = ctx.currentTime;
		g.gain.setValueAtTime(0.25 + Math.random() * 0.5, t);
		g.gain.exponentialRampToValueAtTime(0.001, t + 0.02 + Math.random() * 0.05);
		src.connect(hp).connect(g).connect(this.fireGain);
		src.start(t, Math.random() * 1.5, 0.1);
	}

	private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', delay = 0): void {
		if (!this.ctx) return;
		const ctx = this.ctx;
		const o = ctx.createOscillator();
		o.type = type;
		o.frequency.value = freq;
		const g = ctx.createGain();
		const t = ctx.currentTime + delay;
		g.gain.setValueAtTime(0, t);
		g.gain.linearRampToValueAtTime(gain, t + 0.01);
		g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
		o.connect(g).connect(this.master);
		o.start(t);
		o.stop(t + dur + 0.05);
	}

	chirp(): void {
		this.tone(740, .12, .09, 'sine');
		this.tone(988, .18, .08, 'sine', .1);
		this.tone(880, .22, .05, 'sine', .22);
	}

	distress(): void {
		for (const delay of [0, .32]) {
			this.tone(784, .7, .14, 'sine', delay);
			this.tone(1175, .45, .07, 'sine', delay);
		}
	}

	homecoming(): void {
		if (!this.ctx) return;
		this.quietUntil = this.ctx.currentTime + 2;
		[392, 494, 587, 784].forEach((f, i) => this.tone(f, 1.2, .13, 'sine', i * .14));
	}

	resetNight(): void {
		this.quietUntil = 0;
		this.finale?.disconnect();
		this.finale = undefined;
	}

	dawn(): void {
		if (!this.ctx) return;
		this.resetNight();
		const ctx = this.ctx;
		const bus = this.finale = ctx.createGain();
		bus.connect(this.master);
		// A soft hammer attack, then upper partials that fade before the root.
		const piano = (note: number, beat: number, level: number) => {
			const start = ctx.currentTime + .35 + beat * .46;
			for (const [partial, weight, decay] of [[1, 1, 2.6], [2.002, .39, 1.4], [3.008, .14, .8], [4.02, .05, .32]]) {
				const osc = ctx.createOscillator();
				const gain = ctx.createGain();
				osc.frequency.value = 440 * 2 ** ((note - 69) / 12) * partial;
				gain.gain.setValueAtTime(0, start);
				gain.gain.linearRampToValueAtTime(level * weight, start + .012);
				gain.gain.exponentialRampToValueAtTime(.0001, start + decay);
				osc.connect(gain).connect(bus);
				osc.start(start);
				osc.stop(start + decay);
			}
		};
		[43, 40, 36, 43].forEach((bass, i) => {
			piano(bass, i * 4, .12);
			piano(bass + 7, i * 4 + 1, .065);
		});
		for (const [beat, note] of [[0, 67], [1, 71], [2, 74], [4, 76], [5.5, 74], [6, 71],
			[8, 72], [9, 76], [10, 79], [11.5, 76], [12, 74], [13, 71], [14, 67]]) piano(note, beat, .13);
	}

	bell(): void {
		for (const [f, g, d] of [[196, 0.35, 4], [392, 0.18, 3], [588, 0.1, 2.2], [784, 0.06, 1.6]]) this.tone(f, d, g);
	}
	pickup(): void { this.tone(660, 0.12, 0.12, 'triangle'); this.tone(990, 0.1, 0.06, 'triangle', 0.04); }
	feed(coal: boolean): void {
		if (!this.ctx) return;
		const ctx = this.ctx;
		const src = ctx.createBufferSource();
		src.buffer = this.noise;
		const bp = ctx.createBiquadFilter();
		bp.type = 'bandpass';
		const t = ctx.currentTime;
		bp.frequency.setValueAtTime(300, t);
		bp.frequency.exponentialRampToValueAtTime(coal ? 2400 : 1500, t + 0.5);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(coal ? 0.9 : 0.6, t + 0.08);
		g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
		src.connect(bp).connect(g).connect(this.master);
		src.start(t, 0, 0.8);
	}
	downed(): void { this.tone(110, 0.9, 0.3, 'sine'); this.tone(82, 1.2, 0.25, 'sine', 0.1); }
	revived(): void { this.tone(392, 0.4, 0.12, 'sine'); this.tone(523, 0.5, 0.1, 'sine', 0.12); this.tone(659, 0.7, 0.08, 'sine', 0.24); }
	mark(): void { this.tone(880, 0.15, 0.08, 'square'); this.tone(1320, 0.12, 0.05, 'square', 0.08); }
	gustWarning(): void {
		if (!this.ctx) return;
		const ctx = this.ctx;
		const src = ctx.createBufferSource();
		src.buffer = this.noise;
		const bp = ctx.createBiquadFilter();
		bp.type = 'bandpass';
		bp.Q.value = 6;
		const t = ctx.currentTime;
		bp.frequency.setValueAtTime(300, t);
		bp.frequency.exponentialRampToValueAtTime(1800, t + 3);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(0.8, t + 2.8);
		g.gain.exponentialRampToValueAtTime(0.0001, t + 3.6);
		src.connect(bp).connect(g).connect(this.master);
		src.start(t, 0, 3.8);
	}
	phase(): void { this.tone(147, 2.5, 0.2, 'sine'); this.tone(220, 2.5, 0.12, 'sine', 0.2); }
}
