import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { z } from 'zod';
import { CONFIG } from '../../shared/src/config';
import { metrics } from './metrics';
import { allowedModifiers, ruleBasedChoice, type DirectorChoice, type DirectorInput } from './sim/director-rules';

const SYSTEM = `You are the Blizzard Director in a cooperative survival game. Between waves you pick the next storm modifier from a list you are given, and write one short line the storm "says" to the players.
Rules: pick exactly one id from allowed. Cruising teams deserve a challenge; struggling teams deserve a risky chance. Speak as the storm. When possible, refer to one nonzero count in lastWave, such as a relit fire, sharing warmth, sheltering Pip the fox or guiding a traveler home with the bell. Zero means it did not happen. Never invent an event. If lanterns were used, prefer freezing_mist when allowed. The reason is at most ${CONFIG.director.reasonMax} characters, atmospheric, second person, no numbers, no emoji.`;

const Output = z.object({
	modifier: z.string(),
	reason: z.string().trim().min(3).max(CONFIG.director.reasonMax),
});

export class Director {
	private client: BedrockRuntimeClient | null;

	constructor(private modelId: string | undefined, region?: string) {
		this.client = modelId ? new BedrockRuntimeClient({ region }) : null;
	}

	async choose(input: DirectorInput): Promise<DirectorChoice> {
		const allowed = allowedModifiers(input);
		const fallback = (why: string): DirectorChoice => {
			metrics.count('DirectorFallback');
			if (why !== 'disabled') console.log(JSON.stringify({ msg: 'director_fallback', why }));
			return { ...ruleBasedChoice(input), source: 'rules' };
		};
		if (!this.client || !this.modelId) return fallback('disabled');
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), CONFIG.director.timeoutMs);
		const started = Date.now();
		try {
			const res = await this.client.send(new ConverseCommand({
				modelId: this.modelId,
				system: [{ text: SYSTEM }],
				messages: [{ role: 'user', content: [{ text: JSON.stringify({ team: anonymise(input), allowed }) }] }],
				inferenceConfig: { maxTokens: 200, temperature: 0.8 },
				toolConfig: {
					tools: [{
						toolSpec: {
							name: 'choose_modifier',
							description: 'Choose the storm modifier for the next wave.',
							inputSchema: {
								json: {
									type: 'object',
									properties: {
										modifier: { type: 'string', enum: allowed },
										reason: { type: 'string', maxLength: CONFIG.director.reasonMax },
									},
									required: ['modifier', 'reason'],
								},
							},
						},
					}],
					toolChoice: { tool: { name: 'choose_modifier' } },
				},
			}), { abortSignal: abort.signal });
			metrics.observe('DirectorLatencyMs', Date.now() - started);
			const block = res.output?.message?.content?.find((c) => c.toolUse)?.toolUse;
			const parsed = Output.safeParse(block?.input);
			if (!parsed.success) return fallback('invalid_output');
			const modifier = parsed.data.modifier as DirectorChoice['modifier'];
			if (!allowed.includes(modifier)) return fallback('not_allowed');
			const reason = parsed.data.reason.replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, '').slice(0, CONFIG.director.reasonMax);
			if (reason.trim().length < 3) return fallback('empty_reason');
			metrics.count('DirectorBedrock');
			return { modifier, reason, source: 'bedrock' };
		} catch (err) {
			return fallback(abort.signal.aborted ? 'timeout' : (err as Error).name);
		} finally {
			clearTimeout(timer);
		}
	}
}

function anonymise(i: DirectorInput) {
	return {
		wave: i.wave, fuel: i.fuel, avgWarmth: i.avgWarmth, reserveFuel: i.reserveFuel,
		downsLastWave: i.downsLastWave, fuelChange: i.fuelChange, teamSize: i.teamSize,
		previousModifiers: i.previous, mood: i.mood, lastWave: i.lastWave,
	};
}
