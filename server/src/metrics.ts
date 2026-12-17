import { CloudWatchClient, PutMetricDataCommand, type MetricDatum } from '@aws-sdk/client-cloudwatch';

class Metrics {
	private counts = new Map<string, number>();
	private samples = new Map<string, number[]>();
	private gauges = new Map<string, () => number>();
	private cw: CloudWatchClient | null = null;
	private namespace = '';

	enableCloudWatch(namespace: string, region?: string): void {
		this.cw = new CloudWatchClient({ region });
		this.namespace = namespace;
	}

	count(name: string, n = 1): void { this.counts.set(name, (this.counts.get(name) ?? 0) + n); }
	observe(name: string, v: number): void {
		const list = this.samples.get(name) ?? [];
		list.push(v);
		this.samples.set(name, list);
	}
	gauge(name: string, fn: () => number): void { this.gauges.set(name, fn); }

	async flush(): Promise<Record<string, number>> {
		const out: Record<string, number> = {};
		for (const [k, v] of this.counts) out[k] = v;
		for (const [k, list] of this.samples) {
			if (list.length === 0) continue;
			const sorted = [...list].sort((a, b) => a - b);
			out[`${k}P95`] = round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]);
			out[`${k}Max`] = round(sorted[sorted.length - 1]);
		}
		for (const [k, fn] of this.gauges) out[k] = fn();
		this.counts.clear();
		this.samples.clear();
		console.log(JSON.stringify({ msg: 'metrics', ...out }));
		if (this.cw) {
			const data: MetricDatum[] = Object.entries(out).map(([MetricName, Value]) => ({ MetricName, Value, Unit: MetricName.includes('Ms') ? 'Milliseconds' : 'Count' }));
			for (let i = 0; i < data.length; i += 20) {
				await this.cw.send(new PutMetricDataCommand({ Namespace: this.namespace, MetricData: data.slice(i, i + 20) })).catch((e) => console.error('cw', e.name));
			}
		}
		return out;
	}
}

const round = (v: number) => Math.round(v * 100) / 100;
export const metrics = new Metrics();
