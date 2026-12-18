import type { ClientMsg, ServerMsg } from '../../shared/src/protocol';

type Handler = (msg: ServerMsg) => void;

export class Net {
	private ws: WebSocket | null = null;
	rtt = 0;
	status: 'idle' | 'connecting' | 'open' | 'closed' = 'idle';
	onMessage: Handler = () => { };
	onStatus: (s: Net['status'], closeCode?: number) => void = () => { };

	connect(): Promise<void> {
		return new Promise((resolve, reject) => {
			const proto = location.protocol === 'https:' ? 'wss' : 'ws';
			const ws = new WebSocket(`${proto}://${location.host}/ws`);
			this.ws = ws;
			this.setStatus('connecting');
			ws.onopen = () => {
				if (this.ws !== ws) { ws.close(); reject(new Error('superseded')); return; }
				this.setStatus('open');
				resolve();
			};
			ws.onerror = () => reject(new Error('socket'));
			ws.onclose = (event) => {
				reject(new Error('closed'));
				if (this.ws !== ws) return;
				this.ws = null;
				this.rtt = 0;
				this.setStatus('closed', event.code);
			};
			ws.onmessage = (ev) => {
				if (this.ws !== ws) return;
				const msg = JSON.parse(ev.data as string) as ServerMsg;
				if (msg.t === 'pong') { this.rtt = this.rtt ? this.rtt * 0.8 + (performance.now() - msg.ts) * 0.2 : performance.now() - msg.ts; return; }
				this.onMessage(msg);
			};
		});
	}

	send(msg: ClientMsg): void {
		if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
	}

	close(): void { this.ws?.close(); this.ws = null; this.setStatus('idle'); }

	private setStatus(s: Net['status'], closeCode?: number): void { this.status = s; this.onStatus(s, closeCode); }
}
