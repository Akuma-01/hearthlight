import { runHeadless, type MatchResult } from '../server/src/sim/headless';

const runs = Number(process.argv[2] ?? 30);
console.log(`team | win% | avg waves | avg lowest fuel | near-death wins (<15) | median low in wins | avg downs | causes`);
for (let team = 1; team <= 4; team++) {
	const res: MatchResult[] = [];
	for (let i = 0; i < runs; i++) res.push(runHeadless(team, 1000 + i * 31 + team));
	const wins = res.filter((r) => r.result === 'won');
	const avg = (f: (r: MatchResult) => number) => (res.reduce((s, r) => s + f(r), 0) / res.length).toFixed(1);
	const causes: Record<string, number> = {};
	for (const r of res) if (r.result === 'lost') causes[r.cause] = (causes[r.cause] ?? 0) + 1;
	const close = wins.filter((r) => r.lowestFuel < 15).length;
	console.log(`  ${team}  | ${((wins.length / runs) * 100).toFixed(0).padStart(3)}% | ${avg((r) => r.waves).padStart(9)} | ${avg((r) => r.lowestFuel).padStart(15)} | ${String(close).padStart(21)} | ${String(median(wins.map((r) => r.lowestFuel))).padStart(18)} | ${avg((r) => r.downs).padStart(9)} | ${JSON.stringify(causes)}`);
}

function median(list: number[]): number { if (!list.length) return 0; const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }
