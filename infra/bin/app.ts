import { App } from 'aws-cdk-lib';
import { HearthlightStack } from '../lib/stack';

const app = new App();
new HearthlightStack(app, 'Hearthlight', {
	env: { region: process.env.HEARTHLIGHT_REGION ?? process.env.CDK_DEFAULT_REGION ?? 'us-east-1' },
	description: 'Hearthlight co-op survival game: game server, static client, DynamoDB, Bedrock director, CloudWatch',
});
