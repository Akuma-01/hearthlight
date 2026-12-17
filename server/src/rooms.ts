import { randomInt } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { Director } from './director';
import { Room } from './room';
import type { Store } from './store';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export class RoomManager {
	rooms = new Map<string, Room>();

	constructor(private director: Director, private store: Store) { }

	async create(solo: boolean): Promise<Room> {
		for (let attempt = 0; attempt < 12; attempt++) {
			const code = Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
			if (this.rooms.has(code)) continue;
			if (!(await this.store.reserveRoom(code))) continue;
			const room = new Room(code, this.director, this.store, solo);
			this.rooms.set(code, room);
			return room;
		}
		throw new Error('no_code');
	}

	get(code: string): Room | undefined { return this.rooms.get(code); }

	tick(dt: number): void {
		for (const room of this.rooms.values()) {
			try {
				room.tick(dt);
			} catch (err) {
				console.error(JSON.stringify({ msg: 'room_tick_error', code: room.code, err: String(err), stack: (err as Error).stack }));
			}
			if (room.abandoned) {
				this.rooms.delete(room.code);
				this.store.releaseRoom(room.code).catch(() => undefined);
			}
		}
	}

	get playerCount(): number {
		let n = 0;
		for (const r of this.rooms.values()) for (const s of r.seats.values()) if (s.socket) n++;
		return n;
	}
}

export type { WebSocket };
