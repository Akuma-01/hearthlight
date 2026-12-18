import { paintFox } from './fox';
import { mulberry32 } from '../../shared/src/rng';

type Brush = CanvasRenderingContext2D;
const tau = Math.PI * 2;
const unit = (x: number) => Math.max(0, Math.min(1, x));

function glow(c: Brush, x: number, y: number, r: number, rgb: string): void {
	const light = c.createRadialGradient(x, y, 0, x, y, r);
	light.addColorStop(0, rgb);
	light.addColorStop(1, '#ff9d4500');
	c.fillStyle = light;
	c.fillRect(x - r, y - r, r * 2, r * 2);
}

function sky(c: Brush, w: number, h: number, t: number, day: number, storm: boolean): void {
	const gradient = c.createLinearGradient(0, 0, 0, h * .66);
	gradient.addColorStop(0, '#081735');
	gradient.addColorStop(.48, '#214569');
	gradient.addColorStop(.84, '#6b859c');
	gradient.addColorStop(1, '#ece1c9');
	c.fillStyle = gradient;
	c.fillRect(0, 0, w, h);
	const morning = c.createLinearGradient(0, 0, 0, h * .62);
	morning.addColorStop(0, '#152750');
	morning.addColorStop(.38, '#675685');
	morning.addColorStop(.7, '#ee8a80');
	morning.addColorStop(1, '#ffe19e');
	c.globalAlpha = day;
	c.fillStyle = morning;
	c.fillRect(0, 0, w, h);
	const random = mulberry32(87);
	c.fillStyle = '#fffde4';
	for (let i = 0; i < 160; i++) {
		c.globalAlpha = (.55 + .42 * Math.sin(i + t * 2)) * (1 - day * .6);
		const x = random() * w, y = random() * h * .44;
		c.fillRect(x, y, 2, 2);
		if (i % 15 === 0) { c.fillRect(x - 3, y, 8, 1); c.fillRect(x, y - 4, 1, 10); }
	}

	// Two curtains with rippling lower hems and diffuse vertical rays.
	c.globalCompositeOperation = 'lighter';
	for (let band = 0; band < 2; band++) {
		const a = c.createLinearGradient(0, 0, 0, -h * .34);
		a.addColorStop(0, '#95ffdc00');
		a.addColorStop(.06, band ? '#8ee6e2dd' : '#53ffc9db');
		a.addColorStop(.36, band ? '#7f62ce78' : '#38b99a90');
		a.addColorStop(1, '#4049a900');
		c.fillStyle = a;
		for (let x = 0; x <= w; x += 2) {
			const u = x / w * 9 + band * 3;
			const y = h * (.22 + .068 * Math.sin(u + t * .27) + .044 * Math.sin(u * 2.3 - t * .32) + band * .085);
			c.save();
			c.globalAlpha = (.51 + .22 * Math.sin(u * 4 + t) + random() * .09) * (1 - .44 * day);
			c.translate(x, y);
			c.fillRect(0, -h * .34, 2, h * .34);
			c.restore();
		}
	}
	c.globalCompositeOperation = 'source-over';
	c.globalAlpha = 1;
	if (storm) {
		const x = w * .5, y = h * .405;
		const moonlight = c.createRadialGradient(x, y, 0, x, y, h * .32);
		moonlight.addColorStop(0, '#aaedffc4'); moonlight.addColorStop(1, '#5da5ff00');
		c.fillStyle = moonlight; c.fillRect(0, 0, w, h);
		c.fillStyle = '#ebfaff';
		c.beginPath(); c.arc(x, y, h * .057, 0, tau); c.fill();
		return;
	}
	const sun = h * (.6 - day * .19);
	glow(c, w / 2, sun, h * .39, '#ffcf7fea');
	c.fillStyle = '#fff6c8';
	c.beginPath(); c.arc(w / 2, sun, h * .059, 0, tau); c.fill();
}

function mountains(c: Brush, w: number, h: number, day: number): void {
	const rand = mulberry32(223);
	for (let row = 0; row < 3; row++) {
		const peaks: number[] = [];
		for (let i = 0; i <= 22; i++) {
			const height = i % 2 ? .15 * rand() + .09 : rand() * .08;
			peaks.push(.54 + .065 * row - height * Math.min(1, Math.abs(i - 11) / 5));
		}
		c.fillStyle = ['#8b7995', '#535578', '#273859'][row];
		c.beginPath(); c.moveTo(0, h);
		peaks.forEach((y, i) => c.lineTo(w * i / 22, y * h));
		c.lineTo(w, h); c.fill();
		if (row === 2) break;
		c.fillStyle = row ? '#af9dae' : '#fbd0bb';
		for (let i = 1; i < 22; i += 2) {
			const x = w * i / 22, y = peaks[i] * h;
			const side = i < 11 ? 1 : -1;
			c.beginPath(); c.moveTo(x, y);
			c.lineTo(x + side * w / 22, peaks[i + side] * h);
			c.lineTo(x + side * w / 70, y + h * .06);
			c.lineTo(x + side * w / 96, y + h * .09);
			c.lineTo(x, y + h * .035);
			c.lineTo(x - side * w / 65, y + h * .055); c.fill();
		}
	}
	glow(c, w / 2, h * .52, h * .37, 'rgba(255,189,107,' + day * .7 + ')');
}

function lodge(c: Brush, t: number, storm: boolean): void {
	c.fillStyle = '#553440';
	c.fillRect(-85, -95, 170, 95);
	c.fillRect(36, -153, 19, 54);
	for (let i = 0; i < 12; i++) {
		c.fillStyle = i % 2 ? '#704039' : '#85483e'; c.fillRect(-87, -94 + i * 8, 174, 7);
	}
	c.fillStyle = '#382638';
	c.beginPath(); c.moveTo(-108, -87); c.lineTo(0, -164); c.lineTo(108, -87); c.fill();
	c.strokeStyle = '#ffdfbf'; c.lineCap = 'round'; c.lineWidth = 13;
	c.beginPath(); c.moveTo(-108, -93); c.lineTo(0, -167); c.lineTo(108, -93); c.stroke();
	c.fillStyle = '#412537'; c.fillRect(-20, -64, 40, 64);
	for (const x of [-53, 0, 53]) {
		const y = x ? -52 : -114;
		c.fillStyle = storm ? '#7293b8' : '#ffbe55';
		for (const dx of [-15, 2]) for (const dy of [-16, 2]) c.fillRect(x + dx, y + dy, 13, 14);
		if (!storm) glow(c, x, y, 48, '#ffac387e');
	}
	if (storm) return;
	for (let i = 0; i <= 12; i++) {
		c.fillStyle = i % 3 ? '#ffdd78' : '#ff8267';
		c.beginPath(); c.arc(-84 + i * 14, -86 + 7 * Math.sin(i / 12 * Math.PI), 2.5, 0, tau); c.fill();
	}
	for (let i = 0; i < 9; i++) {
		const f = (i / 9 + t * .15) % 1;
		c.fillStyle = 'rgba(242,225,222,' + (.22 * (1 - f)) + ')';
		c.beginPath(); c.arc(46 + f * 45, -165 - f * 110, 8 + f * 18, 0, tau); c.fill();
	}
}

// The ending is a separate tableau. Match positions and inventory stay authoritative.
export function paintDawn(c: Brush, w: number, h: number, time: number, trees: HTMLCanvasElement[],
	count: number, explorer: (i: number, facing: number, step: number) => void, storm = false, rescued = false): void {
	const t = Math.min(time, 9);
	const day = storm ? 0 : unit((t - .5) / 5);
	const rand = mulberry32(126);
	c.save();
	sky(c, w, h, t, day, storm);
	mountains(c, w, h, day);
	for (let i = 0; i < 88; i++) {
		const x = rand() * w, height = (.03 + .11 * rand()) * h;
		c.drawImage(trees[i % trees.length], x, h * .67 - height, height * .6, height);
	}
	const snow = c.createLinearGradient(0, h * .63, 0, h);
	snow.addColorStop(0, '#ffd8be'); snow.addColorStop(.46, '#aaaccb'); snow.addColorStop(1, '#3d507d');
	c.fillStyle = snow;
	c.beginPath(); c.moveTo(0, h * .61);
	c.quadraticCurveTo(w * .5, h * .71, w, h * .58); c.lineTo(w, h); c.lineTo(0, h); c.fill();
	c.save();
	c.translate(w * .73, h * .68);
	const scale = Math.min(w / 900, h / 670);
	c.scale(scale, scale);
	lodge(c, t, storm);
	c.restore();
	for (const edge of [0, 1]) for (let i = 0; i < 7; i++) {
		const height = Math.min(h, w * .9) * (.29 + rand() * .35);
		c.drawImage(trees[i % trees.length], w * edge + (1 - 2 * edge) * rand() * w * .15 - height * .3,
			h * (.68 + rand() * .17) - height, height * .6, height);
	}
	const dusk = c.createLinearGradient(0, h * .45, 0, h * .72);
	dusk.addColorStop(0, '#0d214b00');
	dusk.addColorStop(1, 'rgba(13,33,75,' + .46 * (1 - day) + ')');
	c.fillStyle = dusk;
	c.fillRect(0, h * .45, w, h * .55);
	c.save();
	if (storm) {
		c.fillStyle = '#16346855';
		c.fillRect(0, 0, w, h);
	}
	c.translate(w / 2, h * .783);
	const z = Math.min(w / 455, h / 310);
	c.scale(z, z);
	glow(c, 0, 0, 90, '#ffbb6bce');
	for (let i = 0; i < count; i++) {
		const side = i % 2 ? 1 : -1;
		const travel = 1 - unit((t - i * .25) / 2.5);
		c.save();
		c.translate(side * (37 + Math.floor(i / 2) * 35 + travel * travel * 110), -4 - (i < 2 ? 6 : 0));
		c.fillStyle = '#2a274a65'; c.beginPath(); c.ellipse(0, 0, 17, 4, 0, 0, tau); c.fill();
		explorer(i, Math.PI / 2 + side * .65, Math.sin(t * 15) * travel);
		c.restore();
	}
	if (rescued) {
		c.save();
		c.translate(count === 4 ? 110 : 74, 9);
		c.scale(.93, .93);
		paintFox(c, t, 'following', false);
		c.restore();
	}
	if (storm) paintLantern(c);
	else paintFire(c, t, rand);
	c.restore();
	c.fillStyle = '#ffffff';
	for (let i = 0; i < (storm ? 470 : 160); i++) {
		c.globalAlpha = rand() * (.9 - .72 * day);
		const fall = 1 - Math.exp(-t * .55);
		const x = rand() * w, y = ((rand() + fall * .6) % 1) * h, r = rand() * 2;
		c.beginPath(); c.ellipse(x, y, storm ? r * 2.4 : r, r, .45, 0, tau); c.fill();
	}
	c.restore();
}

function paintLantern(c: Brush): void {
	c.strokeStyle = '#2e2543'; c.lineWidth = 3;
	c.beginPath(); c.arc(0, -38, 7, 0, tau); c.stroke();
	c.fillStyle = '#31263e'; c.fillRect(-14, -32, 28, 34);
	c.beginPath(); c.moveTo(-17, -30); c.lineTo(0, -42); c.lineTo(17, -30); c.fill();
	c.fillStyle = '#fcaa45'; c.fillRect(-10, -27, 20, 23);
	glow(c, 0, -14, 29, '#ffdd64');
	c.fillStyle = '#fff7c4';
	c.beginPath(); c.ellipse(0, -12, 5, 8, 0, 0, tau); c.fill();
}

function paintFire(c: Brush, t: number, rand: () => number): void {
	for (const a of [-.28, .28]) {
		c.save(); c.rotate(a); c.fillStyle = '#643130'; c.fillRect(-20, -4, 40, 8); c.restore();
	}
	for (let i = 0; i < 3; i++) {
		const rise = 47 - i * 11 + Math.sin(t * 7 + i) * 3;
		const bend = Math.sin(t * 4 + i) * 7;
		const r = 16 - i * 4;
		c.fillStyle = ['#f46428', '#ffb528', '#fff398'][i];
		c.beginPath(); c.moveTo(-r, -4);
		c.bezierCurveTo(-r * 1.6, -rise * .5, bend, -rise * .5, -bend, -rise);
		c.quadraticCurveTo(r * 1.7, -rise * .35, r, -4);
		c.quadraticCurveTo(0, 4, -r, -4); c.fill();
	}
	for (let i = 0; i < 22; i++) {
		const f = (rand() + t * .48) % 1;
		c.fillStyle = '#fff2aa'; c.globalAlpha = 1 - f;
		c.fillRect((rand() - .5) * (20 + f * 40), -f * 95, 1.2, 1.2);
	}
}
