import type { ClientMsg, ServerMsg } from '../../shared/src/protocol';

type Handler = (msg: ServerMsg) => void;

export class Net {
	private ws: WebSocket | null = null;
	private queue: ClientMsg[] = [];
	rtt = 0;
	status: 'idle' | 'connecting' | 'open' | 'closed' = 'idle';
	onMessage: Handler = () => { };
	onStatus: (s: Net['status']) => void = () => { };

	connect(): Promise<void> {
		return new Promise((resolve, reject) => {
			const proto = location.protocol === 'https:' ? 'wss' : 'ws';
			const ws = new WebSocket(`${proto}://${location.host}/ws`);
			this.ws = ws;
			this.setStatus('connecting');
			ws.onopen = () => {
				this.setStatus('open');
				for (const m of this.queue) ws.send(JSON.stringify(m));
				this.queue = [];
				resolve();
			};
			ws.onerror = () => reject(new Error('socket'));
			ws.onclose = () => this.setStatus('closed');
			ws.onmessage = (ev) => {
				const msg = JSON.parse(ev.data as string) as ServerMsg;
				if (msg.t === 'pong') { this.rtt = this.rtt ? this.rtt * 0.8 + (performance.now() - msg.ts) * 0.2 : performance.now() - msg.ts; return; }
				this.onMessage(msg);
			};
		});
	}

	send(msg: ClientMsg): void {
		if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
		else if (msg.t !== 'input') this.queue.push(msg);
	}

	close(): void { this.ws?.close(); this.ws = null; this.setStatus('idle'); }

	private setStatus(s: Net['status']): void { this.status = s; this.onStatus(s); }
}
