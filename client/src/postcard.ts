import { CONFIG } from '../../shared/src/config';
import type { ServerMsg } from '../../shared/src/protocol';
import { journal } from './journal';
import type { Renderer } from './render';

type Recap = Extract<ServerMsg, { t: 'ended' }>;
type Brush = CanvasRenderingContext2D;
const width = 1600, height = 1080;
const ink = '#183651', red = '#b94037', paper = '#fff1d3';
const clock = (s: number) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

export function cardText(match: Recap, me: string, names: boolean) {
	// With no roster the journal resolves every other player to "a teammate".
	const anonymous = { ...match, stats: [] };
	const crew = names ? match.stats.map(p => p.name).join('  ·  ') : '';
	return {
		rescued: match.moments.some(m => m.kind === 'fox'),
		crew, title: match.result === 'won' ? 'Dawn breaks' : 'The storm won',
		entries: journal(names ? match : anonymous, me),
		stats: [
			['Waves survived', match.wavesSurvived + ' / ' + CONFIG.phases.waves.length],
			['Duration', clock(match.duration)],
			['Lowest fuel', String(match.lowestFuel)],
		],
	};
}

function border(c: Brush): void {
	c.fillStyle = paper;
	c.fillRect(0, 0, width, height);
	for (let side = 0; side < 4; side++) {
		const length = side % 2 ? height : width;
		c.save();
		c.beginPath(); c.rect(14, 14, length - 28, 12); c.clip();
		c.transform(1, 0, -.7, 1, 0, 0);
		for (let i = 0; i < length + 40; i += 60) {
			c.fillStyle = i % 120 ? red : '#3b6680';
			c.fillRect(i, 14, 33, 12);
		}
		c.restore();
		c.translate(length, 0);
		c.rotate(Math.PI / 2);
	}
}

function stamp(c: Brush, won: boolean): void {
	c.save();
	c.translate(1410, 186);
	c.rotate(.12);
	c.fillStyle = paper;
	c.fillRect(-78, -90, 156, 180);
	for (const side of [-1, 1]) {
		for (let x = -72; x <= 72; x += 12) {
			c.beginPath(); c.arc(x, side * 90, 4.7, 0, 2 * Math.PI); c.fill();
		}
		for (let y = -84; y <= 84; y += 12) {
			c.beginPath(); c.arc(side * 78, y, 4.7, 0, 2 * Math.PI); c.fill();
		}
	}
	c.fillStyle = won ? red : '#2b637e';
	c.fillRect(-68, -80, 136, 160);
	c.strokeStyle = paper;
	c.lineWidth = 6;
	c.lineCap = 'round';
	c.save();
	c.translate(0, -16);
	for (let i = 0; i < 6; i++) {
		c.rotate(Math.PI / 3);
		c.beginPath(); c.moveTo(0, 0); c.lineTo(0, 50);
		c.moveTo(-14, 42); c.lineTo(0, 27); c.lineTo(14, 42); c.stroke();
	}
	c.restore();
	c.font = '700 26px "Barlow Condensed", sans-serif';
	c.fillStyle = paper;
	c.textAlign = 'center';
	c.fillText('AIR MAIL', 0, 66, 120);
	c.translate(-34, -30);
	c.strokeStyle = '#12243ac0';
	c.lineWidth = 4;
	for (let i = 0; i < 4; i++) {
		const y = i * 13 + 32;
		c.beginPath(); c.moveTo(-216, y);
		c.bezierCurveTo(-175, y - 24, -155, y + 24, -115, y);
		c.bezierCurveTo(-75, y - 24, -55, y + 24, -15, y); c.stroke();
	}
	c.restore();
}

function drawCard(c: Brush, renderer: Renderer, text: ReturnType<typeof cardText>, coats: string[], won: boolean): void {
	c.save();
	border(c);
	c.save();
	c.translate(44, 44);
	c.beginPath(); c.rect(0, 0, 1512, 736); c.clip();
	renderer.paintPostcardScene(c, 1512, 736, coats, !won, text.rescued);
	const shade = c.createLinearGradient(0, 0, 0, 248);
	shade.addColorStop(0, '#071739aa'); shade.addColorStop(1, '#07173900');
	c.fillStyle = shade;
	c.fillRect(0, 0, 1512, 248);
	c.restore();

	c.textAlign = 'center';
	c.font = '700 128px Fredoka, sans-serif';
	c.fillStyle = '#572839';
	c.fillText('Hearthlight', 800, 210);
	c.fillStyle = paper;
	c.fillText('Hearthlight', 800, 200);
	stamp(c, won);
	if (text.crew) {
		c.font = '700 32px "Barlow Condensed", sans-serif';
		c.fillStyle = paper;
		c.shadowColor = '#08142c'; c.shadowBlur = 8;
		c.fillText(text.crew, 800, 740, 1340);
		c.shadowBlur = 0;
	}

	c.textAlign = 'left';
	c.fillStyle = ink;
	c.font = '700 60px Fredoka, sans-serif';
	c.fillText(text.title, 80, 870);
	c.font = '600 34px "Barlow Condensed", sans-serif';
	text.entries.forEach((entry, i) => {
		const y = 936 + i * 52;
		c.fillStyle = red;
		c.fillText(clock(entry.at), 80, y);
		c.fillStyle = ink;
		c.fillText(entry.text, 168, y, 906);
	});
	c.fillStyle = '#ac9074';
	c.fillRect(1110, 824, 2, 178);
	text.stats.forEach(([key, value], i) => {
		const y = 862 + i * 62;
		c.textAlign = 'left';
		c.font = '600 34px "Barlow Condensed", sans-serif';
		c.fillStyle = ink; c.fillText(key, 1162, y);
		c.textAlign = 'right';
		c.font = '700 40px Fredoka, sans-serif';
		c.fillStyle = red; c.fillText(value, 1512, y, 140);
	});
	c.restore();
}

export function setupPostcard(renderer: Renderer) {
	const dialog = document.querySelector<HTMLDialogElement>('#postcard')!;
	const canvas = dialog.querySelector('canvas')!;
	const names = dialog.querySelector<HTMLInputElement>('input')!;
	const download = dialog.querySelector<HTMLAnchorElement>('a')!;
	const share = dialog.querySelector<HTMLButtonElement>('#share-card')!;
	const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
	const previous = document.getElementById('last-card')!;
	let current: { match: Recap; me: string; coats: string[] } | undefined;
	let generation = 0;
	canvas.width = width;
	canvas.height = height;

	function clearFile() {
		generation++;
		if (download.hasAttribute('href')) URL.revokeObjectURL(download.href);
		download.removeAttribute('href');
		share.hidden = true;
		share.onclick = null;
	}

	async function preview() {
		if (!current) return;
		clearFile();
		const id = generation;
		const { match, me, coats } = current;
		status.textContent = 'Preparing postcard…';
		canvas.style.visibility = 'hidden';
		try {
			await document.fonts.ready;
			if (generation !== id) return;
			const text = cardText(match, me, names.checked);
			drawCard(canvas.getContext('2d')!, renderer, text, coats, match.result === 'won');
			canvas.setAttribute('aria-label', [text.title, text.crew, ...text.entries.map(e => e.text),
				...text.stats.map(pair => pair.join(' '))].filter(Boolean).join(' · '));
			canvas.style.visibility = 'visible';
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
			if (generation !== id) return;
			if (!blob) throw Error('PNG encoding failed');
			download.download = 'hearthlight-' + (match.result === 'won' ? 'dawn' : 'storm') + '.png';
			download.href = URL.createObjectURL(blob);
			status.textContent = '';
			const file = new File([blob], download.download, { type: blob.type });
			if (navigator.share && navigator.canShare?.({ files: [file] })) {
				share.hidden = false;
				share.onclick = async () => {
					try { await navigator.share({ files: [file] }); }
					catch (e) {
						if (id === generation && (e as Error).name !== 'AbortError') status.textContent = 'Sharing unavailable. Download the PNG to share it.';
					}
				};
			}
		} catch {
			if (generation === id) status.textContent = download.hasAttribute('href')
				? 'Use Download PNG to save your postcard.' : 'Couldn’t create the postcard. Close and reopen to retry.';
		}
	}

	previous.onclick = document.getElementById('open-card')!.onclick = () => {
		if (!current) return;
		dialog.showModal();
		void preview();
	};
	names.onchange = preview;
	dialog.onclose = () => {
		if (dialog.open) return;
		clearFile();
		canvas.getContext('2d')?.clearRect(0, 0, width, height);
		canvas.setAttribute('aria-label', 'Postcard preview');
	};
	return {
		setMatch(match: Recap, me: string, colorOf: (id: string) => string) {
			current = { match, me, coats: match.stats.map(p => colorOf(p.id)) };
			previous.hidden = false;
		},
		reset() {
			current = undefined;
			previous.hidden = true;
			names.checked = false;
			dialog.close();
			clearFile();
		},
	};
}
