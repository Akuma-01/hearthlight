type Brush = CanvasRenderingContext2D;
const tau = Math.PI * 2;

export function paintFox(c: Brush, time: number, pose: 'lost' | 'following' | 'home', right = true, stride = 0): void {
	const sleep = pose === 'home';
	const rust = '#a4361e', fur = '#f57529', cream = '#fff0ce', dark = '#452133';
	const oval = (x: number, y: number, w: number, h: number, color: string) => {
		c.fillStyle = color;
		c.beginPath(); c.ellipse(x, y, w, h, 0, 0, tau); c.fill();
	};
	c.save();
	if (!right) c.scale(-1, 1);
	oval(-2, 0, 21, 5, '#1a183c57');
	if (pose === 'lost') c.translate(.8 * Math.sin(time * 34), 0);
	// White-tipped brush, hinged at the rump.
	c.save();
	c.translate(-8, -7);
	c.rotate((sleep ? -.28 : .18) + Math.sin(time * 3) * (sleep ? .04 : .2));
	c.fillStyle = rust;
	c.beginPath(); c.moveTo(2, 2); c.bezierCurveTo(-17, 11, -29, -3, -25, -21);
	c.bezierCurveTo(-18, -10, -6, -17, 2, 2); c.fill();
	c.fillStyle = cream;
	c.beginPath(); c.moveTo(-25, -21); c.quadraticCurveTo(-24, -16, -14, -13);
	c.lineTo(-19, -11); c.lineTo(-16, -7); c.lineTo(-22, -8); c.lineTo(-23, -4);
	c.quadraticCurveTo(-28, -11, -25, -21); c.fill();
	c.restore();
	for (const side of [-1, 1]) {
		oval(-8 + side * stride * 4, -3 - Math.max(0, stride * side * 3), 3.3, 4, dark);
		oval(8 - side * stride * 4, -3 - Math.max(0, stride * side * 3), 3.3, 4, dark);
	}
	c.translate(0, Math.sin(time * 2.4) * .65 - Math.abs(stride) * 2);
	oval(0, -10, 14, 8.5, fur);
	oval(7, -9, 6, 6, cream);
	c.translate(6, sleep ? -14 : -21);
	c.rotate(sleep ? .18 : -.06);
	for (const side of [-1, 1]) {
		c.save(); c.scale(side, 1);
		c.fillStyle = dark;
		c.beginPath(); c.moveTo(2, -7); c.lineTo(12, -19); c.lineTo(14, -1); c.fill();
		c.fillStyle = '#ffb174';
		c.beginPath(); c.moveTo(5, -6); c.lineTo(10, -13); c.lineTo(12, -4); c.fill();
		c.restore();
	}
	oval(0, 0, 14, 11, fur);
	c.fillStyle = cream;
	c.beginPath(); c.moveTo(-16, -1); c.quadraticCurveTo(-7, -3, 0, 5);
	c.quadraticCurveTo(7, -3, 16, -1); c.quadraticCurveTo(13, 7, 0, 12);
	c.quadraticCurveTo(-13, 7, -16, -1); c.fill();
	for (const side of [-1, 1]) {
		const x = side * 6;
		if (sleep || time % 4 > 3.84) {
			c.strokeStyle = dark; c.lineWidth = 1.6;
			c.beginPath(); c.moveTo(x - 2.5, 0); c.quadraticCurveTo(x, 3, x + 2.5, 0); c.stroke();
		} else {
			oval(x, 0, 2, 2.6, dark);
			oval(x + .5, -1, .7, .7, '#fff');
		}
	}
	oval(0, 5, 2.7, 1.9, dark);
	if (pose !== 'lost') {
		oval(-2, 10, 9, 2.5, '#08797a');
		oval(1, 12, 2.5, 2.5, '#ffce60');
	}
	c.restore();
}

export function paw(c: Brush, x: number, y: number, scale: number, color: string): void {
	c.save();
	c.translate(x, y);
	c.scale(scale, scale);
	c.fillStyle = color;
	c.beginPath(); c.ellipse(0, 3, 6, 4.6, 0, 0, tau); c.fill();
	for (const i of [-3, -1, 1, 3]) {
		c.beginPath(); c.ellipse(i * 2.5, Math.abs(i) === 1 ? -5.5 : -2.5, 1.9, 2.6, i * .15, 0, tau); c.fill();
	}
	c.restore();
}

export function paintCache(c: Brush, time: number, progress: number): void {
	c.save();
	c.fillStyle = '#91b8d6';
	c.beginPath(); c.ellipse(0, 1, 28, 13, 0, 0, tau); c.fill();
	c.fillStyle = '#e7f7ff';
	c.beginPath(); c.ellipse(0, -3, 25, 13, 0, 0, tau); c.fill();
	c.fillStyle = '#243657';
	c.beginPath(); c.ellipse(0, -3, 13 + 9 * progress, 8, 0, 0, tau); c.fill();
	paw(c, 0, -3, .85, '#ffca6d');
	if (progress) {
		c.strokeStyle = '#0c2446'; c.lineWidth = 6;
		c.beginPath(); c.ellipse(0, -3, 34, 21, 0, 0, tau); c.stroke();
		c.strokeStyle = '#ffcc68'; c.lineWidth = 4;
		c.beginPath(); c.ellipse(0, -3, 34, 21, 0, -Math.PI / 2, tau * progress - Math.PI / 2); c.stroke();
	}
	for (let i = 0; i < 5; i++) {
		const f = (time * (progress ? 2 : .6) + i * .2) % 1;
		c.globalAlpha = Math.sin(Math.PI * f);
		c.fillStyle = progress ? '#fff' : '#ffedac';
		const x = Math.cos(7 * i) * (13 + 22 * f), y = -8 - 25 * Math.sin(f * Math.PI);
		c.fillRect(x - 3, y, 7, 1.5); c.fillRect(x, y - 3, 1.5, 7);
	}
	c.restore();
}
