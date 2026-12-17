import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { PlayerStats } from '../../shared/src/protocol';

export interface RunSummary {
	id: string;
	result: 'won' | 'lost';
	wavesSurvived: number;
	duration: number;
	teamSize: number;
	bots: number;
	modifiers: string[];
	lowestFuel: number;
	playerStats: Omit<PlayerStats, 'id' | 'name'>[];
	endedAt: string;
}

export interface Totals { nights: number; dawns: number; }

export interface Store {
	reserveRoom(code: string): Promise<boolean>;
	releaseRoom(code: string): Promise<void>;
	saveRun(run: RunSummary): Promise<void>;
	recentRuns(limit: number): Promise<RunSummary[]>;
	totals(): Promise<Totals>;
}

const ROOM_TTL_S = 6 * 3600;

export class MemoryStore implements Store {
	private rooms = new Set<string>();
	private runs: RunSummary[] = [];
	async reserveRoom(code: string) { if (this.rooms.has(code)) return false; this.rooms.add(code); return true; }
	async releaseRoom(code: string) { this.rooms.delete(code); }
	async saveRun(run: RunSummary) { this.runs.unshift(run); this.runs.length = Math.min(this.runs.length, 50); }
	async recentRuns(limit: number) { return this.runs.slice(0, limit); }
	async totals() { return { nights: this.runs.length, dawns: this.runs.filter((r) => r.result === 'won').length }; }
}

export class DynamoStore implements Store {
	private db: DynamoDBDocumentClient;
	constructor(private table: string, region?: string) {
		this.db = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));
	}

	async reserveRoom(code: string): Promise<boolean> {
		const now = Math.floor(Date.now() / 1000);
		try {
			await this.db.send(new PutCommand({
				TableName: this.table,
				Item: { PK: `ROOM#${code}`, SK: 'META', status: 'open', createdAt: new Date().toISOString(), ttl: now + ROOM_TTL_S },
				ConditionExpression: 'attribute_not_exists(PK) OR #ttl < :now',
				ExpressionAttributeNames: { '#ttl': 'ttl' },
				ExpressionAttributeValues: { ':now': now },
			}));
			return true;
		} catch (err) {
			if ((err as Error).name === 'ConditionalCheckFailedException') return false;
			throw err;
		}
	}

	async releaseRoom(code: string): Promise<void> {
		await this.db.send(new DeleteCommand({ TableName: this.table, Key: { PK: `ROOM#${code}`, SK: 'META' } }));
	}

	async saveRun(run: RunSummary): Promise<void> {
		await this.db.send(new PutCommand({
			TableName: this.table,
			Item: { PK: 'RUNS', SK: `${run.endedAt}#${run.id}`, ...run, ttl: Math.floor(Date.now() / 1000) + 90 * 86400 },
		}));
		await this.db.send(new UpdateCommand({
			TableName: this.table,
			Key: { PK: 'STATS', SK: 'GLOBAL' },
			UpdateExpression: 'ADD nights :one, dawns :won',
			ExpressionAttributeValues: { ':one': 1, ':won': run.result === 'won' ? 1 : 0 },
		}));
	}

	async recentRuns(limit: number): Promise<RunSummary[]> {
		const out = await this.db.send(new QueryCommand({
			TableName: this.table,
			KeyConditionExpression: 'PK = :pk',
			ExpressionAttributeValues: { ':pk': 'RUNS' },
			ScanIndexForward: false,
			Limit: limit,
		}));
		return (out.Items ?? []).map(({ PK, SK, ttl, ...rest }) => rest as RunSummary);
	}

	async totals(): Promise<Totals> {
		const out = await this.db.send(new GetCommand({ TableName: this.table, Key: { PK: 'STATS', SK: 'GLOBAL' } }));
		return { nights: Number(out.Item?.nights ?? 0), dawns: Number(out.Item?.dawns ?? 0) };
	}
}
