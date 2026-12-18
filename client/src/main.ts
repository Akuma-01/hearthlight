import { CONFIG, type ItemKind, type MarkKind } from '../../shared/src/config';
import type { PlayerView, ServerEvent, ServerMsg, Snapshot } from '../../shared/src/protocol';
import { buildWorld, insideCabin, withinReach, type World } from '../../shared/src/world';
import { setupPostcard } from './postcard';
import { journal } from './journal';
import { Audio } from './audio';
import { Net } from './net';
import { drawItem, PLAYER_COLORS, Renderer, type Mark, type Pulse } from './render';
import { Interpolator, Predictor } from './sync';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('game');
const renderer = new Renderer(canvas);
const postcard = setupPostcard(renderer);
const audio = new Audio();
const net = new Net();
const interp = new Interpolator();
let predictor: Predictor | null = null;

let screen: 'title' | 'lobby' | 'game' | 'dawn' | 'end' = 'title';
let myId = '';
let code = '';
let token = '';
let solo = false;
let world: World | null = null;
let snap: Snapshot | null = null;
let order: string[] = [];
const marks: Mark[] = [];
const pulses: Pulse[] = [];
const strides = new Map<string, number>();
const facing = new Map<string, number>();
const lastPos = new Map<string, { x: number; y: number }>();
let feedFlash = 0;
let serverPrompt: { text: string; until: number } | null = null;
let reconnectDeadline: number | null = null;
let fedOnce = false;
let endTimer = 0;
let dawnStart = 0;
let forecast: Extract<ServerMsg, { t: 'director' }> | null = null;
const restorations = [
	'Frost melts from the windows',
	'Porch lanterns light the steps',
	'The garland glows above the windows',
	'A golden star shines over the cabin',
];
function seeRecap(): void {
	clearTimeout(endTimer);
	show('end');
}
$('see-recap').onclick = seeRecap;
let botChoice = 2;
let aiming = false;
let mouse = { x: 0, y: 0 };
function mute(value: boolean): void {
	audio.setMuted(value);
	$('sound').setAttribute('aria-pressed', String(value));
	localStorage.setItem('hl-muted', String(value));
}
mute(localStorage.getItem('hl-muted') === 'true');
$('sound').onclick = () => mute(!audio.muted);

// ------------------------------------------------------------ title

const nameInput = $<HTMLInputElement>('name');
nameInput.value = localStorage.getItem('hl-name') ?? `Wanderer ${Math.floor(10 + Math.random() * 89)}`;
const codeInput = $<HTMLInputElement>('code');
const urlCode = new URLSearchParams(location.search).get('c');
if (urlCode) codeInput.value = urlCode.toUpperCase().slice(0, 4);

const BOT_LABEL = ['No bots', '1 bot', '2 bots', '3 bots'];
function setBots(n: number): void {
	botChoice = Math.max(0, Math.min(3, n));
	$('bots-value').textContent = BOT_LABEL[botChoice];
}
setBots(Number(localStorage.getItem('hl-bots') ?? 2));
$('bots-down').onclick = () => { setBots(botChoice - 1); localStorage.setItem('hl-bots', String(botChoice)); };
$('bots-up').onclick = () => { setBots(botChoice + 1); localStorage.setItem('hl-bots', String(botChoice)); };
let lobbyBots = 0;
$('lobby-bots-down').onclick = () => net.send({ t: 'bots', count: Math.max(0, lobbyBots - 1) });
$('lobby-bots-up').onclick = () => net.send({ t: 'bots', count: Math.min(3, lobbyBots + 1) });
function expandJoin(open: boolean): void {
	$('join-sub').classList.toggle('hidden', !open);
	$('join-open').setAttribute('aria-expanded', String(open));
	if (open) codeInput.focus();
}
$('join-open').onclick = () => expandJoin($('join-sub').classList.contains('hidden'));
if (urlCode) expandJoin(true);

const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('#menu .menu-item')];
function selectMenu(el: HTMLElement): void { for (const m of menuItems()) m.classList.toggle('selected', m === el); }
for (const m of menuItems()) m.addEventListener('focus', () => selectMenu(m));
if (urlCode) selectMenu($('join-open'));
addEventListener('keydown', (e) => {
	if (screen !== 'title' || (e.target as HTMLElement).tagName === 'INPUT') return;
	const items = menuItems();
	const i = items.findIndex((m) => m.classList.contains('selected'));
	if (e.key === 'Enter' && e.target instanceof Element && e.target.matches('button,summary')) return;
	if (e.key === 'ArrowDown') { items[(i + 1) % items.length].focus(); e.preventDefault(); }
	if (e.key === 'ArrowUp') { items[(i + items.length - 1) % items.length].focus(); e.preventDefault(); }
	if (e.key === 'ArrowLeft' && i === 0) setBots(botChoice - 1);
	if (e.key === 'ArrowRight' && i === 0) setBots(botChoice + 1);
	if (e.key === 'Enter' && i >= 0) items[i].click();
});

function playerName(): string {
	const n = nameInput.value.trim().replace(/[^\p{L}\p{N} _.'-]/gu, '').slice(0, 16) || 'Wanderer';
	localStorage.setItem('hl-name', n);
	return n;
}

async function ensureSocket(): Promise<void> {
	if (net.status === 'open') return;
	await net.connect();
}

function titleError(msg: string): void { $('title-error').textContent = msg; }

$('play-solo').onclick = async () => {
	audio.start();
	try {
		await ensureSocket();
		net.send({ t: 'create', name: playerName(), bots: botChoice, solo: true });
	} catch { titleError('Could not reach the server. Try again in a moment.'); }
};
$('host').onclick = async () => {
	audio.start();
	try {
		await ensureSocket();
		net.send({ t: 'create', name: playerName(), bots: 0, solo: false });
	} catch { titleError('Could not reach the server. Try again in a moment.'); }
};
$('join').onclick = async () => {
	audio.start();
	const c = codeInput.value.trim().toUpperCase();
	if (!/^[A-Z]{4}$/.test(c)) { titleError('Codes are four letters.'); return; }
	try {
		await ensureSocket();
		net.send({ t: 'join', code: c, name: playerName(), token: sessionStorage.getItem(`hl-token-${c}`) ?? undefined });
	} catch { titleError('Could not reach the server. Try again in a moment.'); }
};
codeInput.addEventListener('keydown', (e) => {
	if (e.key === 'Enter') { e.preventDefault(); $('join').click(); }
	if (e.key === 'Escape') { expandJoin(false); $('join-open').focus(); }
});

$('ready').onclick = () => {
	const btn = $<HTMLButtonElement>('ready');
	const ready = btn.dataset.ready !== '1';
	btn.dataset.ready = ready ? '1' : '0';
	btn.textContent = ready ? 'Waiting for others' : "I'm ready";
	net.send({ t: 'ready', ready });
};
$('copy-link').onclick = async () => {
	const link = `${location.origin}/?c=${code}`;
	try { await navigator.clipboard.writeText(link); $('copy-link').textContent = 'Copied'; } catch { $('copy-link').textContent = link; }
	setTimeout(() => { $('copy-link').textContent = 'Copy invite link'; }, 2000);
};
$('rematch').onclick = () => net.send({ t: 'rematch' });
$('leave').onclick = () => { net.close(); sessionStorage.removeItem(`hl-token-${code}`); location.href = '/'; };

async function loadHistory(): Promise<void> {
	try {
		const res = await fetch('/api/runs');
		const data = await res.json() as { runs: { result: string; wavesSurvived: number; teamSize: number; bots: number; endedAt: string }[]; totals: { nights: number; dawns: number } | null };
		const box = $('history');
		box.textContent = '';
		if (data.totals && data.totals.nights > 0) {
			const head = document.createElement('div');
			head.className = 'h-row h-head';
			head.textContent = `${data.totals.nights} nights played · ${data.totals.dawns} saw the dawn`;
			box.appendChild(head);
		}
		for (const r of data.runs.slice(0, 5)) {
			const row = document.createElement('div');
			row.className = 'h-row';
			const a = document.createElement('span');
			a.textContent = `${r.teamSize - r.bots} ${r.teamSize - r.bots === 1 ? 'player' : 'players'}${r.bots ? ` + ${r.bots} bot${r.bots > 1 ? 's' : ''}` : ''}`;
			const b = document.createElement('span');
			b.textContent = r.result === 'won' ? 'saw the dawn' : `${r.wavesSurvived} ${r.wavesSurvived === 1 ? 'wave' : 'waves'} cleared`;
			if (r.result === 'won') b.className = 'won';
			row.append(a, b);
			box.appendChild(row);
		}
	} catch { /* history is decoration; ignore */ }
}
void loadHistory();

// ------------------------------------------------------------ network

net.onStatus = (status, closeCode) => {
	if (status !== 'closed' || screen === 'title') return;
	if (closeCode === 4000) {
		// Another tab now owns the seat. Retrying would disconnect it in turn.
		location.href = '/';
		return;
	}
	if (reconnectDeadline === null) {
		reconnectDeadline = window.setTimeout(() => {
			net.close();
			location.href = '/';
		}, 30_000);
		$('net').textContent = 'Connection lost. Reconnecting...';
		void reconnect();
	} else {
		window.setTimeout(reconnect, 1500);
	}
};

async function reconnect(): Promise<void> {
	if (reconnectDeadline === null) return;
	try {
		await net.connect();
		net.send({ t: 'join', code, name: playerName(), token });
	} catch {
		// The socket's close event schedules the next attempt.
	}
}

net.onMessage = (msg: ServerMsg) => {
	switch (msg.t) {
		case 'welcome':
			if (reconnectDeadline !== null) {
				clearTimeout(reconnectDeadline);
				reconnectDeadline = null;
				$('net').textContent = '';
				snap = null;
				if (!msg.solo) show('lobby');
			}
			myId = msg.playerId;
			code = msg.code;
			solo = msg.solo;
			if (msg.token) { token = msg.token; sessionStorage.setItem(`hl-token-${code}`, token); }
			history.replaceState(null, '', `/?c=${code}`);
			if (!solo && screen === 'title') show('lobby');
			break;
		case 'lobby': renderLobby(msg); break;
		case 'started':
			postcard.reset();
			world = buildWorld(msg.seed);
			renderer.setWorld(world);
			predictor = new Predictor(world);
			interp.clear();
			snap = null;
			marks.length = 0;
			pulses.length = 0;
			fedOnce = false;
			serverPrompt = null;
			feedFlash = 0;
			dawnStart = 0;
			forecast = null;
			audio.resetNight();
			actPressed = false;
			facing.clear();
			strides.clear();
			lastPos.clear();
			keys.clear();
			togglePing(false);
			clearTimeout(endTimer);
			$('banner').classList.remove('show');
			$('toasts').replaceChildren();
			show('game');
			break;
		case 'snapshot': onSnapshot(msg); break;
		case 'event': onEvent(msg.e); break;
		case 'director':
			forecast = msg;
			if (snap?.phase === 'lull') showForecast(snap);
			break;
		case 'ended': showEnd(msg); break;
		case 'error':
			if (screen === 'title') titleError(msg.message);
			else toast(msg.message);
			if (reconnectDeadline !== null || (msg.code === 'no_room' && screen !== 'title')) {
				setTimeout(() => { location.href = '/'; }, 2000);
			}
			break;
	}
};

function renderLobby(msg: Extract<ServerMsg, { t: 'lobby' }>): void {
	code = msg.code;
	order = msg.players.map((p) => p.id);
	$('lobby-code').textContent = msg.code;
	const ul = $('lobby-players');
	ul.textContent = '';
	for (const p of msg.players) {
		const li = document.createElement('li');
		const who = document.createElement('span');
		who.className = 'who';
		const sw = document.createElement('i');
		sw.className = 'swatch';
		sw.style.background = PLAYER_COLORS[order.indexOf(p.id) % 4];
		const n = document.createElement('span');
		n.textContent = p.id === myId ? `${p.n} (you)` : p.n;
		who.append(sw, n);
		const st = document.createElement('span');
		st.className = `state ${p.ready ? 'ready' : ''}`;
		st.textContent = p.b ? 'bot' : !p.on ? 'reconnecting' : p.ready ? 'ready' : 'warming up';
		li.append(who, st);
		ul.appendChild(li);
	}
	lobbyBots = msg.bots;
	$('lobby-bots-value').textContent = String(msg.bots);
	$('lobby-bots').classList.toggle('hidden', msg.hostId !== myId);
	if (!solo && (screen === 'end' || snap?.phase === 'lost' || snap?.phase === 'won')) {
		clearTimeout(endTimer);
		snap = null;
		audio.resetNight();
		show('lobby');
	}
}

function showForecast(s: Snapshot): void {
	if (!forecast || s.home) return;
	const msg = forecast;
	forecast = null;
	banner(msg.reason, `Next wave · ${modName(msg.modifier)}`, 7000,
		`Blizzard Director · ${msg.source === 'bedrock' ? 'Amazon Bedrock' : 'Local rules'} · ${msg.mood}`);
}

function onSnapshot(s: Snapshot): void {
	if (s.phase === 'lull') showForecast(s);
	else forecast = null;
	if (s.home?.kind !== snap?.home?.kind) {
		if (s.home?.kind === 'call') audio.distress();
		if (s.home?.kind === 'trail') audio.bell();
	}
	if (s.fox?.state === 'home' && s.fox.cache && snap?.fox?.state === 'home' && !snap.fox.cache) {
		toast('Pip found more coal · Follow the paw mark', 'good');
		audio.chirp();
	}
	snap = s;
	interp.push(s);
	for (const p of s.players) if (!order.includes(p.id)) order.push(p.id);
	const me = s.players.find((p) => p.id === myId);
	if (me && predictor) predictor.reconcile(s, me);
	audio.fuel = s.fuel;
	audio.wind = s.phase === 'wave' ? 0.25 + s.wave * 0.12 + (s.gust === 'active' ? 0.4 : s.gust === 'warning' ? 0.2 : 0) : 0.15;
}

function nameOf(id: string): string { return snap?.players.find((p) => p.id === id)?.n ?? 'Someone'; }
const colorOf = (id: string) => PLAYER_COLORS[Math.max(0, order.indexOf(id)) % 4];

function onEvent(e: ServerEvent): void {
	const now = performance.now();
	switch (e.kind) {
		case 'pickup': if (e.by === myId) { audio.pickup(); } break;
		case 'feed':
			feedFlash = e.item === 'coal' ? 1 : 0.6;
			audio.feed(e.item === 'coal');
			if (e.by === myId) {
				fedOnce = true;
				toast(e.amount ? `+${e.amount} fuel · ${ITEM_NAMES[e.item]}` : 'Hearth already full', 'good');
			} else if (e.item === 'coal') toast(`${nameOf(e.by)} fed the fire coal (+${e.amount})`);
			break;
		case 'downed':
			if (e.who === myId) togglePing(false);
			audio.downed();
			toast(e.who === myId ? 'You collapsed in the snow' : `${nameOf(e.who)} is down! Drag them into the light`, 'bad');
			break;
		case 'revived':
			audio.revived();
			toast(e.by ? `${nameOf(e.by)} saved ${nameOf(e.who)}` : `${nameOf(e.who)} is back on their feet`, 'good');
			break;
		case 'lost': toast(e.who === myId ? 'You are a spirit until the lull' : `${nameOf(e.who)} was lost to the storm`, 'bad'); break;
		case 'warm': {
			const giver = e.by === myId ? 'You' : nameOf(e.by);
			const other = e.to === myId ? 'you' : e.to === 'pip' ? 'Pip' : nameOf(e.to);
			toast(`${giver} shared ${CONFIG.share.warmth} warmth with ${other}`, 'good');
			audio.chirp();
			break;
		}
		case 'foxHome':
			audio.homecoming();
			toast('Pip is safe! Follow the paw mark to buried coal.', 'good');
			break;
		case 'dug':
			audio.pickup();
			toast(e.by === myId ? 'You dug up coal · Take it to the fire' : `${nameOf(e.by)} dug up coal`, 'good');
			break;
		case 'homecoming':
			audio.homecoming();
			toast(`${e.by === myId ? 'You' : nameOf(e.by)} guided ${e.who === myId ? 'you' : nameOf(e.who)} home`, 'good');
			break;
		case 'pulse': pulses.push({ x: e.x, y: e.y, angle: e.angle, at: now }); audio.bell(); break;
		case 'mark': marks.push({ x: e.x, y: e.y, kind: e.mark, color: colorOf(e.who), until: now + CONFIG.mark.life * 1000 }); audio.mark(); break;
		case 'gustWarning': audio.gustWarning(); serverPrompt = { text: 'The wind is rising. A whiteout is coming.', until: now + 3000 }; break;
		case 'sled': toast('A supply sled was spotted out in the snow.'); break;
		case 'sledOpen': toast('The sled is open: two coal inside.'); break;
		case 'lantern': audio.pickup(); break;
		case 'prompt': serverPrompt = { text: e.text, until: now + 4000 }; break;
		case 'phase':
			if (e.phase !== 'won') audio.phase();
			if (e.phase === 'lull' && restorations[e.wave - 1]) toast(restorations[e.wave - 1], 'good');
			if (e.phase === 'wave') banner(`Wave ${e.wave}`, e.wave === 5 ? 'the last and longest night' : `${CONFIG.phases.waves[e.wave - 1].duration} seconds of storm`, 3000);
			break;
	}
}

// ------------------------------------------------------------ input

const keys = new Set<string>();
let pingOpen = false;
let actPressed = false;

addEventListener('keydown', (e) => {
	if (screen === 'dawn' && e.key === 'Escape') seeRecap();
	if ((screen === 'dawn' || screen === 'end') && e.key.toLowerCase() === 'm' && !e.repeat) mute(!audio.muted);
	if (screen !== 'game' || (e.target as HTMLElement).tagName === 'INPUT') return;
	const k = e.key.toLowerCase();
	if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'e'].includes(k)) e.preventDefault();
	if (e.repeat) { keys.add(k); return; }
	keys.add(k);
	if (k === 'e') actPressed = true;
	if (k === 'f' && snap && predictor) {
		const me = snap.players.find(p => p.id === myId);
		const action = me && fieldAction({ ...me, x: predictor.me.x, y: predictor.me.y });
		if (action?.giveTo) net.send({ t: 'warm', to: action.giveTo });
		else if (action?.blocked) toast(action.label);
	}
	if (pingOpen && ['1', '2', '3'].includes(k)) {
		net.send({ t: 'mark', kind: (['coal', 'help', 'back'] as MarkKind[])[Number(k) - 1] });
		togglePing(false);
		return;
	}
	if (k === 'q') { if (snap?.players.find(p => p.id === myId)?.s !== 'downed') togglePing(!pingOpen); return; }
	if (k === 'escape') { togglePing(false); return; }
	if (k === '1' || k === '2') net.send({ t: e.shiftKey ? 'drop' : 'use', slot: (Number(k) - 1) as 0 | 1 });
	if (k === '!') net.send({ t: 'drop', slot: 0 });
	if (k === '@') net.send({ t: 'drop', slot: 1 });
	if (k === 'm') mute(!audio.muted);
	if (k === ' ') {
		if (snap?.canRing) net.send({ t: 'bell' });
		else if (meInCabin()) firePulse();
	}
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
addEventListener('blur', () => { keys.clear(); actPressed = false; });
addEventListener('mousemove', (e) => { mouse = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('mousedown', (e) => { if (screen === 'game' && e.button === 0 && meInCabin()) firePulse(); });

function togglePing(open: boolean): void {
	pingOpen = open;
	$('ping-menu').classList.toggle('hidden', !open);
}
for (const b of document.querySelectorAll<HTMLButtonElement>('#ping-menu button')) {
	b.onclick = () => { net.send({ t: 'mark', kind: b.dataset.mark as MarkKind }); togglePing(false); };
}

function firePulse(): void {
	if (!meInCabin()) { toast('The Hearth Pulse can only be fired from inside the cabin.'); return; }
	if (snap && snap.fuel <= CONFIG.pulse.cost) { toast('Add fuel before using the pulse.'); return; }
	if (snap && snap.pulseCd > 0) { toast(`Pulse ready in ${snap.pulseCd}s`); return; }
	if (snap?.home?.kind === 'call') {
		net.send({ t: 'guide', call: snap.home.call });
		return;
	}
	net.send({ t: 'pulse', angle: renderer.screenToWorldAngle(mouse.x, mouse.y) });
}

function meInCabin(): boolean {
	return !!(world && predictor && insideCabin(world, predictor.me.x, predictor.me.y));
}

function sampleInput(): { dx: number; dy: number; act: boolean } {
	let dx = 0;
	let dy = 0;
	if (keys.has('w') || keys.has('arrowup')) dy -= 1;
	if (keys.has('s') || keys.has('arrowdown')) dy += 1;
	if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
	if (keys.has('d') || keys.has('arrowright')) dx += 1;
	const len = Math.hypot(dx, dy);
	if (len > 0) { dx /= len; dy /= len; }
	const act = actPressed || keys.has('e');
	actPressed = false;
	return { dx, dy, act };
}

// ------------------------------------------------------------ screens & HUD

function show(next: typeof screen): void {
	screen = next;
	$('title').classList.toggle('hidden', next !== 'title');
	$('lobby').classList.toggle('hidden', next !== 'lobby');
	$('hud').classList.toggle('hidden', next !== 'game');
	$('dawn').classList.toggle('hidden', next !== 'dawn');
	$('end').classList.toggle('hidden', next !== 'end');
	if (next === 'lobby') { const b = $<HTMLButtonElement>('ready'); b.dataset.ready = '0'; b.textContent = "I'm ready"; }
}

let bannerTimer = 0;
function banner(text: string, sub: string, ms: number, source?: string): void {
	const el = $('banner');
	el.textContent = text;
	el.classList.toggle('quote', !!source);
	if (source) {
		const heading = document.createElement('strong');
		heading.textContent = source;
		el.prepend(heading);
	}
	const small = document.createElement('small');
	small.textContent = sub;
	el.appendChild(small);
	el.classList.add('show');
	clearTimeout(bannerTimer);
	bannerTimer = window.setTimeout(() => el.classList.remove('show'), ms);
}

function toast(text: string, tone: '' | 'bad' | 'good' = ''): void {
	const el = document.createElement('div');
	el.className = `toast ${tone}`;
	el.textContent = text;
	$('toasts').appendChild(el);
	setTimeout(() => el.remove(), 4000);
	while ($('toasts').childElementCount > 5) $('toasts').firstElementChild?.remove();
}

const ITEM_NAMES: Record<ItemKind, string> = { wood: 'wood', coal: 'coal', oil: 'lantern oil', flare: 'flare' };
const slotCanvases = [0, 1].map((i) => $(`slot${i}`).querySelector('canvas')!);
let lastSlots = '';

function makeSegs(el: HTMLElement, n: number): HTMLElement[] {
	el.textContent = '';
	return Array.from({ length: n }, () => { const i = document.createElement('i'); el.appendChild(i); return i; });
}
const fuelSegs = makeSegs($('fuel-segs'), 10);
const warmthSegs = makeSegs($('warmth-segs'), 10);
const pips = makeSegs($('pips'), 5);

function fillSegs(segs: HTMLElement[], value: number): void {
	const per = 100 / segs.length;
	segs.forEach((seg, i) => {
		const f = Math.max(0, Math.min(1, (value - i * per) / per));
		seg.className = f >= 1 ? 'on' : f > 0.05 ? 'part' : '';
		if (f > 0.05 && f < 1) seg.style.setProperty('--p', `${Math.round(f * 100)}%`);
	});
}

function updateHome(s: Snapshot): void {
	const h = s.home;
	$('home').classList.toggle('hidden', !h);
	if (!h) return;
	const mine = h.runner === myId;
	const who = nameOf(h.runner);
	let title: string, tip: string;
	if (h.kind === 'call') {
		title = mine ? 'You rang the bell' : `${who} needs a light`;
		tip = mine ? 'Head home · Watch for golden footprints'
			: !meInCabin() ? 'Answer the bell from inside the cabin'
			: s.fuel <= CONFIG.pulse.cost ? 'Add fuel to answer the bell'
			: `Space · Light the way home for ${CONFIG.pulse.cost} fuel`;
	} else {
		title = mine ? `${nameOf(h.by)} lit your trail` : `Bring ${who} home`;
		tip = mine ? (h.sheltered ? 'Follow the gold steps · Warmth protected' : 'Get back on the trail to stop freezing')
			: h.sheltered ? 'The trail is keeping them warm' : 'They’ve left the trail';
	}
	if ($('home-title').textContent !== title) $('home-title').textContent = title;
	if ($('home-tip').textContent !== tip) $('home-tip').textContent = tip;
	$('home-time').textContent = Math.max(1, Math.ceil(h.seconds)) + 's';
}

function updateHud(me: PlayerView | null): void {
	if (!snap) return;
	const s = snap;
	$('phase-label').textContent = s.phase === 'prep' ? 'Gather before the storm' : s.phase === 'wave' ? (s.wave === CONFIG.phases.waves.length && s.timeLeft <= 0 ? 'Hold on until dawn' : `Wave ${s.wave} of 5`) : s.phase === 'lull' ? 'The lull' : s.phase === 'won' ? 'Dawn' : 'Night’s end';
	const t = Math.ceil(s.timeLeft);
	const timer = $('timer');
	timer.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
	timer.parentElement!.classList.toggle('urgent', s.phase === 'wave' && s.wave === 5 && t <= 10);
	pips.forEach((p, i) => { p.className = i + 1 < s.wave || (i + 1 === s.wave && s.phase !== 'wave') ? 'done' : i + 1 === s.wave ? 'now' : ''; });
	fillSegs(fuelSegs, s.fuel);
	$('fuel-segs').classList.toggle('low', s.fuel < 20);
	$('fuel-num').textContent = String(Math.round(s.fuel));
	if (me) {
		fillSegs(warmthSegs, me.s === 'ok' ? me.w : 0);
		$('warmth-segs').classList.toggle('low', me.w < 25 && me.s === 'ok');
		$('warmth-num').textContent = me.s === 'ok' ? String(me.w) : me.s === 'downed' ? '0' : '-';
		const slotsKey = me.sl.join(',');
		if (slotsKey !== lastSlots) {
			lastSlots = slotsKey;
			me.sl.forEach((k, i) => {
				const c = slotCanvases[i].getContext('2d')!;
				c.clearRect(0, 0, 88, 88);
				if (k) { c.save(); c.scale(2.6, 2.6); drawItem(c, k, 17, 17, 0); c.restore(); }
				const slot = $(`slot${i}`);
				slot.classList.toggle('empty', !k);
				slot.title = k ? ITEM_NAMES[k] : 'empty';
			});
		}
	}
	$('pulse-state').textContent = s.pulseCd > 0 ? `Pulse in ${s.pulseCd}s` : '';
	$('modifier').textContent = s.modifier && s.modifier !== 'steady_storm' ? modName(s.modifier) : s.selfRevive ? 'One second wind left' : '';
	$('rack').textContent = s.rack ? `Fuel rack · ${s.rack.length}/${CONFIG.rackSize} · ${s.rack[0]} next` : '';
	updateHome(s);
	renderTeam(s);
	const action = me ? fieldAction(me) : undefined;
	renderActions(me, action);
	const prompt = promptText(me, action);
	const bubble = $('prompt');
	if (bubble.textContent !== prompt) bubble.textContent = prompt;
	bubble.classList.toggle('warn', /freezing|dying|relight|down\b/i.test(prompt));
}

let lastTeam = '';
function renderTeam(s: Snapshot): void {
	const others = s.players.filter((p) => p.id !== myId);
	const key = others.map((p) => `${p.id}${p.s}${Math.ceil(p.w / 10)}${p.dt}${p.on}`).join('|');
	if (key === lastTeam) return;
	lastTeam = key;
	const team = $('team');
	team.textContent = '';
	for (const p of others) {
		const li = document.createElement('li');
		li.className = p.s;
		const sw = document.createElement('i');
		sw.className = 'swatch';
		sw.style.background = colorOf(p.id);
		const n = document.createElement('span');
		n.className = 'name';
		n.textContent = p.n + (p.on ? '' : ' (away)');
		li.append(sw, n);
		if (p.s === 'ok') {
			const segs = document.createElement('span');
			segs.className = 'mini-segs';
			for (let i = 0; i < 10; i++) { const d = document.createElement('i'); if (p.w > i * 10 + 2) d.className = 'on'; segs.appendChild(d); }
			li.appendChild(segs);
		} else {
			const st = document.createElement('span');
			st.textContent = p.s === 'downed' ? `down ${p.dt}s` : 'spirit';
			li.appendChild(st);
		}
		team.appendChild(li);
	}
}

let lastActions = '';
type FieldAction = { label: string; giveTo?: string; blocked?: boolean };

function fieldAction(me: PlayerView): FieldAction | undefined {
	if (!world || !snap || me.s !== 'ok' || me.d) return;
	const fox = snap.fox;
	const cache = fox?.state === 'home' && fox.cache;
	if (cache && withinReach(world, me, cache, CONFIG.pip.cacheRange)) {
		if (!me.sl.includes(null)) return { label: 'Free a slot for coal', blocked: true };
		return { label: keys.has('f') ? 'Keep digging' : cache.helpers.length ? 'Hold to help dig' : 'Hold to dig up coal' };
	}
	const { cold, minimum, warmth, range } = CONFIG.share;
	const pip = fox?.state === 'lost' && withinReach(world, me, fox, range);
	const friend = !pip && closest(me, snap.players.filter(p => p.id !== me.id && p.s === 'ok' && p.on
		&& p.w <= cold && p.w < me.w && withinReach(world!, me, p, range)));
	if (!pip && !friend) return;
	if (me.w < minimum) return { label: `Need ${minimum} warmth to share`, blocked: true };
	return { label: `Warm ${friend ? friend.n : 'Pip'} (−${warmth})`, giveTo: friend ? friend.id : 'pip' };
}

function renderActions(me: PlayerView | null, action?: FieldAction): void {
	const list: { key: string; label: string; hot?: boolean }[] = [];
	if (me && snap && world && me.s === 'ok') {
		const near = (x: number, y: number, r: number) => Math.hypot(x - me.x, y - me.y) < r;
		const hasFuel = me.sl.some((k) => k === 'wood' || k === 'coal');
		const downed = closest(me, snap.players.filter(p => p.s === 'downed' && !p.draggedBy), CONFIG.interactRange);
		const flareTarget = closest(me, snap.players.filter(p => p.s === 'downed'), CONFIG.interactRange * 1.5);
		const item = me.sl.includes(null) ? closest(me, snap.items, CONFIG.interactRange) : undefined;
		if (me.d) list.push({ key: 'E', label: 'Let go', hot: true });
		else if (snap.sled && !snap.sled.open && near(snap.sled.x, snap.sled.y, CONFIG.sled.openRadius)) list.push({ key: 'E', label: 'Pry open sled', hot: true });
		else if (downed) list.push({ key: 'E', label: `Drag ${downed.n}`, hot: true });
		else if (hasFuel && near(world.hearth.x, world.hearth.y, CONFIG.hearthFeedRange)) list.push({ key: 'E', label: 'Feed the fire', hot: true });
		else if (item) list.push({ key: 'E', label: `Pick up ${ITEM_NAMES[item.k]}`, hot: true });
		else if (snap.rack && snap.fuel < CONFIG.hearth.max && near(world.hearth.x, world.hearth.y, CONFIG.hearthFeedRange)) {
			list.push({ key: 'E', label: 'Feed from rack', hot: true });
		}
		if (action && !action.blocked) list.unshift({ key: 'F', label: action.label, hot: true });
		if (snap.canRing) list.push({ key: 'Space', label: 'Ring bell', hot: true });
		me.sl.forEach((k, i) => {
			if (k === 'oil' && !insideCabin(world!, me.x, me.y)) list.push({ key: String(i + 1), label: 'Place lantern' });
			if (k === 'flare' && flareTarget) list.push({ key: String(i + 1), label: 'Light flare', hot: true });
		});
		if (insideCabin(world, me.x, me.y) && snap.pulseCd === 0 && snap.fuel > CONFIG.pulse.cost) list.unshift({ key: 'Space', label: snap.home ? 'Answer bell' : `Pulse (−${CONFIG.pulse.cost} fuel)`, hot: !!snap.home });
	}
	if (list.length < 3 && me?.s !== 'downed') list.push({ key: 'Q', label: 'Ping' });
	const key = JSON.stringify(list);
	if (key === lastActions) return;
	lastActions = key;
	const box = $('actions');
	box.textContent = '';
	for (const a of list.slice(0, 3)) {
		const row = document.createElement('div');
		row.className = `action${a.hot ? ' hot' : ''}`;
		const hex = document.createElement('i');
		hex.className = `hex${a.key.length > 1 ? ' wide' : ''}`;
		hex.textContent = a.key;
		const label = document.createElement('span');
		label.textContent = a.label;
		row.append(hex, label);
		box.appendChild(row);
	}
}

type Point = { x: number; y: number };
function closest<T extends Point>(me: Point, targets: T[], range = Infinity): T | undefined {
	let best: T | undefined;
	for (const target of targets) {
		const d = Math.hypot(target.x - me.x, target.y - me.y);
		if (d < range) { best = target; range = d; }
	}
	return best;
}

function tutorialTarget(me: PlayerView | null): Point | undefined {
	if (!world || !snap || snap.phase !== 'prep' || fedOnce || me?.s !== 'ok' || me.d) return;
	if (me.sl.some(k => k === 'wood' || k === 'coal')) return world.hearth;
	if (me.sl.includes(null)) return closest(me, snap.items.filter(i => i.k === 'wood' || i.k === 'coal'));
}

function promptText(me: PlayerView | null, action?: FieldAction): string {
	if (!snap || !me || !world || snap.phase === 'won' || snap.phase === 'lost') return '';
	if (me.s === 'downed') {
		if (me.c) return 'Second wind · Getting back up';
		if (me.reviveProgress) return 'Warming up · Stay in the light';
		return `Down · ${me.dt}s left · ${me.draggedBy ? 'A teammate is pulling you to safety' : 'A teammate can drag you to light or use a flare'}`;
	}
	if (me.s === 'spirit') return 'Scout for fuel as a spirit until the next lull';
	const nearHearth = Math.hypot(me.x - world.hearth.x, me.y - world.hearth.y) < CONFIG.hearthFeedRange;
	const hasFuel = me.sl.some(k => k === 'wood' || k === 'coal');
	if (snap.relightSeconds) return `Relight the hearth in ${snap.relightSeconds}s · ${hasFuel ? 'Hold E by the fire' : snap.rack ? 'Tap E by the fire to use the rack' : 'Bring wood or coal'}`;
	if (me.d) return snap.players.some(p => p.draggedBy === me.id && p.reviveProgress)
		? 'Stay in the light until they recover' : 'Pull your teammate into the hearth or lantern light';
	const downed = closest(me, snap.players.filter(p => p.s === 'downed' && !p.draggedBy), CONFIG.interactRange);
	if (downed) return downed.reviveProgress ? `${downed.n} is warming up` : `${downed.n} is down · Press E to drag them into the light`;
	const fox = snap.fox;
	if (action?.blocked) return action.label;
	if (action?.giveTo === 'pip') return 'Press F to share warmth with Pip and lead the fox home';
	if (action && !action.giveTo) {
		if (fox?.state === 'home' && fox.cache && fox.cache.helpers.length > 1 && fox.cache.helpers.includes(me.id)) return 'Digging together · Keep holding F';
		return snap.players.some(p => !p.b && p.id !== me.id && p.on)
			? 'Hold F to dig · Friends can help you dig faster' : `Hold F for ${CONFIG.pip.digSeconds} seconds to uncover the coal`;
	}
	if (fox?.state === 'following' && fox.leader === myId && !snap.home && me.w >= 30) return 'Pip is following you · Return to the cabin fire';
	if (hasFuel && nearHearth) return snap.fuel >= 100 ? 'Hearth full · Save your fuel' : 'Hold E to feed the hearth';
	if (snap.home?.runner === myId && snap.home.kind === 'trail') return '';
	if (snap.canRing && (me.w < 40 || snap.gust !== 'none')) return 'Press Space to call for a trail home';
	if (me.w < 30) return 'Freezing · Return to the hearth or a lantern';
	if (snap.rack && !hasFuel && snap.fuel < 85 && (nearHearth || snap.fuel < CONFIG.hearth.smoulderBelow)) {
		return nearHearth ? 'Tap E to feed one item from the fuel rack' : 'The fire is dying · Your crew stocked the cabin rack';
	}
	if (snap.fuel < CONFIG.hearth.smoulderBelow) return 'The fire is dying · Bring wood or coal to the hearth';
	if (snap.home) return '';
	if (serverPrompt && serverPrompt.until > performance.now()) return serverPrompt.text;
	if (snap.phase === 'prep') {
		if (hasFuel) return 'Carry fuel back to the hearth';
		if (!me.sl.includes(null)) return 'Pack full · Shift + 1 or 2 drops an item';
		if (tutorialTarget(me)) return 'Move with WASD · Press E by the marked fuel';
		return fedOnce ? 'Stock up before the storm · Coal burns longest' : 'Explore with WASD · Press E beside wood or coal';
	}
	if (snap.wave === 1 && fox?.state === 'lost' && snap.phase === 'wave' && snap.timeLeft > 45)
		return 'A fox is shivering outside · Find Pip and share warmth with F';
	if (snap.wave === 1 && snap.phase === 'wave' && snap.timeLeft > 42 && snap.players.some(p => p.b)) return 'Your crew stocks the rack · You tend the fire';
	if (snap.gust === 'active' && meInCabin() && !snap.pulseCd) return 'Aim and press Space to light a path through the storm';
	return '';
}

function modName(m: string): string {
	return { headwind_gust: 'Headwind: slower walking home', freezing_mist: 'Freezing mist: lanterns shrink', supply_sled: 'Supply sled: coal far out, needs two', steady_storm: 'Steady storm' }[m] ?? m;
}

function showEnd(msg: Extract<ServerMsg, { t: 'ended' }>): void {
	postcard.setMatch(msg, myId, colorOf);
	$('end').dataset.result = msg.result;
	$('end-eyebrow').textContent = `${msg.wavesSurvived} of ${CONFIG.phases.waves.length} waves survived`;
	$('end-title').textContent = msg.result === 'won' ? 'Dawn breaks' : 'The storm won';
	$('end-cause').textContent = msg.cause;
	$('end-cause').classList.toggle('hidden', msg.result === 'won' || !msg.moments.length);
	const entries = $('journal-entries');
	entries.replaceChildren();
	for (const moment of journal(msg, myId)) {
		const row = document.createElement('li');
		const time = document.createElement('span');
		time.textContent = `${Math.floor(moment.at / 60)}:${String(moment.at % 60).padStart(2, '0')}`;
		row.append(time, moment.text);
		entries.append(row);
	}
	const facts = $('end-facts');
	facts.textContent = '';
	const fact = (label: string, value: string) => { const d = document.createElement('span'); d.textContent = `${label} `; const b = document.createElement('b'); b.textContent = value; d.appendChild(b); facts.appendChild(d); };
	fact('Lowest fuel', String(msg.lowestFuel));
	fact('Time', `${Math.floor(msg.duration / 60)}m ${msg.duration % 60}s`);
	const rows = $('end-rows');
	rows.textContent = '';
	const maxFuel = Math.max(...msg.stats.map((s) => s.fuelCarried));
	for (const s of msg.stats) {
		const tr = document.createElement('tr');
		for (const [v, best] of [[s.name + (s.bot ? ' (bot)' : ''), false], [s.fuelCarried, s.fuelCarried === maxFuel && maxFuel > 0], [s.coal, false], [s.rescues, s.rescues > 0], [s.guides ?? 0, !!s.guides], [s.downs, false]] as [string | number, boolean][]) {
			const td = document.createElement('td');
			td.textContent = String(v);
			if (best) td.className = 'best';
			tr.appendChild(td);
		}
		rows.appendChild(tr);
	}
	clearTimeout(endTimer);
	if (msg.result === 'won') {
		dawnStart = performance.now();
		audio.dawn();
		show('dawn');
		endTimer = window.setTimeout(seeRecap, 9000);
	} else endTimer = window.setTimeout(seeRecap, 1800);
}

// ------------------------------------------------------------ main loop

let last = performance.now();
let acc = 0;
const STEP = 1000 / CONFIG.tickHz;
let pingClock = 0;

function frame(now: number): void {
	const dtMs = Math.min(100, now - last);
	last = now;
	const dt = dtMs / 1000;
	if (dawnStart && snap?.phase === 'won' && (screen === 'dawn' || screen === 'end')) {
		renderer.drawDawn((now - dawnStart) / 1000, snap.players, colorOf, snap.fox?.state === 'home');
		audio.update(dt, 1);
	} else if ((screen === 'game' || screen === 'end') && predictor && snap) {
		acc += dtMs;
		while (acc >= STEP) {
			acc -= STEP;
			if (screen === 'game' && reconnectDeadline === null && snap.phase !== 'won' && snap.phase !== 'lost') {
				const inp = sampleInput();
				const sent = predictor.local(inp.dx, inp.dy, inp.act);
				net.send({ t: 'input', seq: sent.seq, dx: inp.dx, dy: inp.dy, act: inp.act, dig: keys.has('f') || undefined });
			}
		}
		pingClock += dtMs;
		if (pingClock > 2000) { pingClock = 0; net.send({ t: 'ping', ts: performance.now() }); }
		const others = interp.players(now);
		const meView = snap.players.find((p) => p.id === myId) ?? null;
		const mePos = predictor.renderPos(acc / STEP, dt);
		const players: PlayerView[] = [];
		for (const p of others.values()) players.push(p.id === myId && meView ? { ...meView, x: mePos.x, y: mePos.y } : p);
		for (const p of players) {
			const prev = lastPos.get(p.id);
			const distance = prev ? Math.hypot(p.x - prev.x, p.y - prev.y) : 0;
			if (prev && distance > 0.15) facing.set(p.id, Math.atan2(p.y - prev.y, p.x - prev.x));
			strides.set(p.id, distance > 0.15 ? (strides.get(p.id) ?? 0) + distance / 7 : 0);
			lastPos.set(p.id, { x: p.x, y: p.y });
		}
		feedFlash = Math.max(0, feedFlash - dt * 1.5);
		for (let i = pulses.length - 1; i >= 0; i--) if (now - pulses[i].at > 4500) pulses.splice(i, 1);
		for (let i = marks.length - 1; i >= 0; i--) if (marks[i].until < now) marks.splice(i, 1);
		const inCabin = meInCabin();
		aiming = !snap.home && meView?.s === 'ok' && inCabin && snap.pulseCd === 0 && snap.fuel > CONFIG.pulse.cost && screen === 'game';
		const local = players.find(p => p.id === myId) ?? null;
		renderer.draw({
			target: tutorialTarget(local), home: snap.home, rack: snap.rack, fox: snap.fox,
			now, dt, me: meView, mePos, strides, players, colorOf,
			items: snap.items, lanterns: snap.lanterns, sled: snap.sled, fuel: snap.fuel, phase: snap.phase, wave: snap.wave, wavesSurvived: snap.wavesSurvived,
			gust: snap.gust, marks, pulses, inCabin, feedFlash, facing, aim: aiming ? renderer.screenToWorldAngle(mouse.x, mouse.y) : null,
		});
		const nearH = world ? Math.max(0, 1 - Math.hypot(mePos.x - world.hearth.x, mePos.y - world.hearth.y) / 600) : 0;
		audio.update(dt, nearH);
		updateHud(local);
		if (reconnectDeadline === null) $('net').textContent = net.rtt ? `${Math.round(net.rtt)} ms` : '';
	} else {
		renderer.drawTitleBackdrop(now, dt);
	}
	requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

(window as unknown as { __hl: unknown }).__hl = { get snap() { return snap; }, get myId() { return myId; }, dev: (cmd: 'skip' | 'fuel' | 'cold' | 'gust' | 'down' | 'tp', value?: number) => net.send({ t: 'dev', cmd, value }) };
