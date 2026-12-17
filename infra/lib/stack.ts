import { CfnOutput, Duration, Fn, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Asset } from 'aws-cdk-lib/aws-s3-assets';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as cr from 'aws-cdk-lib/custom-resources';
import type { Construct } from 'constructs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const NODE_VERSION = 'v22.12.0';
const PORT = 8080;
const NAMESPACE = 'Hearthlight';

export class HearthlightStack extends Stack {
	constructor(scope: Construct, id: string, props: StackProps) {
		super(scope, id, props);
		const modelId = String(this.node.tryGetContext('modelId') ?? '');
		const useBedrock = modelId !== '' && modelId !== 'none';

		// ---------- data ----------
		const table = new dynamodb.Table(this, 'Table', {
			partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
			sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
			billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
			timeToLiveAttribute: 'ttl',
			removalPolicy: RemovalPolicy.DESTROY,
		});

		const logGroup = new logs.LogGroup(this, 'ServerLogs', {
			retention: logs.RetentionDays.TWO_WEEKS,
			removalPolicy: RemovalPolicy.DESTROY,
		});

		// ---------- static client ----------
		const site = new s3.Bucket(this, 'Site', {
			blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
			enforceSSL: true,
			removalPolicy: RemovalPolicy.DESTROY,
			autoDeleteObjects: true,
		});

		// ---------- network ----------
		const vpc = new ec2.Vpc(this, 'Vpc', {
			maxAzs: 1,
			natGateways: 0,
			subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC }],
		});

		const prefixLookup = new cr.AwsCustomResource(this, 'CloudFrontPrefixList', {
			onUpdate: {
				service: 'EC2',
				action: 'describeManagedPrefixLists',
				parameters: { Filters: [{ Name: 'prefix-list-name', Values: ['com.amazonaws.global.cloudfront.origin-facing'] }] },
				physicalResourceId: cr.PhysicalResourceId.of('cloudfront-origin-facing'),
				outputPaths: ['PrefixLists.0.PrefixListId'],
			},
			installLatestAwsSdk: false,
			policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: cr.AwsCustomResourcePolicy.ANY_RESOURCE }),
		});
		const sg = new ec2.SecurityGroup(this, 'ServerSg', { vpc, description: 'Game server: only CloudFront may reach the game port', allowAllOutbound: true });
		sg.addIngressRule(ec2.Peer.prefixList(prefixLookup.getResponseField('PrefixLists.0.PrefixListId')), ec2.Port.tcp(PORT), 'CloudFront origin-facing');

		const eip = new ec2.CfnEIP(this, 'ServerIp', { domain: 'vpc' });
		const dashed = Fn.join('-', Fn.split('.', eip.attrPublicIp));
		const originHost = this.region === 'us-east-1'
			? Fn.join('', ['ec2-', dashed, '.compute-1.amazonaws.com'])
			: Fn.join('', ['ec2-', dashed, `.${this.region}.compute.amazonaws.com`]);

		// ---------- CDN ----------
		const gameOrigin = new origins.HttpOrigin(originHost, {
			protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
			httpPort: PORT,
			readTimeout: Duration.seconds(30),
			keepaliveTimeout: Duration.seconds(60),
		});
		const dynamic: cloudfront.BehaviorOptions = {
			origin: gameOrigin,
			viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
			allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
			cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
			originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
		};
		const distribution = new cloudfront.Distribution(this, 'Cdn', {
			defaultRootObject: 'index.html',
			priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
			defaultBehavior: {
				origin: origins.S3BucketOrigin.withOriginAccessControl(site),
				viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
				cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
			},
			additionalBehaviors: { '/ws': dynamic, '/api/*': dynamic },
		});

		new s3deploy.BucketDeployment(this, 'DeploySite', {
			sources: [s3deploy.Source.asset(resolve(here, '../../client/dist'))],
			destinationBucket: site,
			distribution,
			distributionPaths: ['/index.html', '/'],
		});

		// ---------- game server ----------
		const serverBundle = new Asset(this, 'ServerBundle', { path: resolve(here, '../../server/dist') });

		const role = new iam.Role(this, 'ServerRole', {
			assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
			managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore')],
		});
		table.grantReadWriteData(role);
		serverBundle.grantRead(role);
		logGroup.grantWrite(role);
		role.addToPolicy(new iam.PolicyStatement({
			actions: ['cloudwatch:PutMetricData'],
			resources: ['*'],
			conditions: { StringEquals: { 'cloudwatch:namespace': NAMESPACE } },
		}));
		if (useBedrock) {
			const baseModel = modelId.replace(/^(us|eu|apac|global)\./, '');
			role.addToPolicy(new iam.PolicyStatement({
				actions: ['bedrock:InvokeModel'],
				resources: [
					`arn:aws:bedrock:*::foundation-model/${baseModel}`,
					`arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${modelId}`,
				],
			}));
		}

		const agentConfig = JSON.stringify({
			logs: { logs_collected: { files: { collect_list: [{ file_path: '/var/log/hearthlight.log', log_group_name: logGroup.logGroupName, log_stream_name: '{instance_id}' }] } } },
		});
		const env = [
			`PORT=${PORT}`,
			`AWS_REGION=${this.region}`,
			`TABLE_NAME=${table.tableName}`,
			`METRICS_NAMESPACE=${NAMESPACE}`,
			`BEDROCK_MODEL_ID=${useBedrock ? modelId : ''}`,
			`ALLOWED_ORIGINS=https://${distribution.distributionDomainName}`,
			'NODE_ENV=production',
		];

		const userData = ec2.UserData.forLinux();
		userData.addCommands(
			'set -euxo pipefail',
			'dnf install -y amazon-cloudwatch-agent xz',
			`curl -fsSL https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-arm64.tar.xz | tar -xJ -C /opt`,
			`ln -sf /opt/node-${NODE_VERSION}-linux-arm64/bin/node /usr/local/bin/node`,
			'useradd --system --no-create-home hearthlight || true',
			'mkdir -p /opt/hearthlight && touch /var/log/hearthlight.log && chown hearthlight /var/log/hearthlight.log',
			`aws s3 cp s3://${serverBundle.s3BucketName}/${serverBundle.s3ObjectKey} /tmp/server.zip`,
			'cd /opt/hearthlight && python3 -c "import zipfile; zipfile.ZipFile(\'/tmp/server.zip\').extractall(\'.\')"',
			`cat > /opt/hearthlight/env <<'EOF'\n${env.join('\n')}\nEOF`,
			`cat > /etc/systemd/system/hearthlight.service <<'EOF'
[Unit]
Description=Hearthlight game server
After=network-online.target
[Service]
User=hearthlight
EnvironmentFile=/opt/hearthlight/env
ExecStart=/usr/local/bin/node /opt/hearthlight/server.mjs
Restart=always
RestartSec=2
StandardOutput=append:/var/log/hearthlight.log
StandardError=append:/var/log/hearthlight.log
[Install]
WantedBy=multi-user.target
EOF`,
			`cat > /opt/aws/amazon-cloudwatch-agent/etc/hearthlight.json <<'EOF'\n${agentConfig}\nEOF`,
			'/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/aws/amazon-cloudwatch-agent/etc/hearthlight.json',
			'systemctl daemon-reload && systemctl enable --now hearthlight',
		);

		const instance = new ec2.Instance(this, 'Server', {
			vpc,
			vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
			instanceType: new ec2.InstanceType(String(this.node.tryGetContext('instanceType') ?? 't4g.micro')),
			machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64 }),
			securityGroup: sg,
			role,
			userData,
			userDataCausesReplacement: true,
			requireImdsv2: true,
			blockDevices: [{ deviceName: '/dev/xvda', volume: ec2.BlockDeviceVolume.ebs(8, { encrypted: true }) }],
		});
		new ec2.CfnEIPAssociation(this, 'ServerIpAssoc', { allocationId: eip.attrAllocationId, instanceId: instance.instanceId });

		// ---------- observability ----------
		const metric = (name: string, statistic = 'Maximum') => new cw.Metric({ namespace: NAMESPACE, metricName: name, statistic, period: Duration.minutes(1) });

		new cw.Alarm(this, 'TickOverrun', {
			metric: metric('TickMsP95'),
			threshold: 10,
			evaluationPeriods: 3,
			comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
			treatMissingData: cw.TreatMissingData.NOT_BREACHING,
			alarmDescription: 'Simulation tick p95 above 10 ms for 3 minutes',
		});
		new cw.Alarm(this, 'ServerSilent', {
			metric: metric('ActiveRooms', 'SampleCount'),
			threshold: 1,
			evaluationPeriods: 5,
			comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
			treatMissingData: cw.TreatMissingData.BREACHING,
			alarmDescription: 'Game server stopped reporting metrics for 5 minutes',
		});
		const restarts = new logs.MetricFilter(this, 'RestartFilter', {
			logGroup,
			filterPattern: logs.FilterPattern.stringValue('$.msg', '=', 'listening'),
			metricNamespace: NAMESPACE,
			metricName: 'ProcessStarts',
			metricValue: '1',
		});
		new cw.Alarm(this, 'ProcessRestarted', {
			metric: restarts.metric({ statistic: 'Sum', period: Duration.minutes(5) }),
			threshold: 1,
			evaluationPeriods: 1,
			comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
			treatMissingData: cw.TreatMissingData.NOT_BREACHING,
			alarmDescription: 'Game server process started more than once in 5 minutes (crash loop)',
		});
		const statusCheck = new cw.Metric({ namespace: 'AWS/EC2', metricName: 'StatusCheckFailed_System', dimensionsMap: { InstanceId: instance.instanceId }, statistic: 'Maximum', period: Duration.minutes(1) });
		new cw.Alarm(this, 'AutoRecover', {
			metric: statusCheck,
			threshold: 1,
			evaluationPeriods: 2,
			comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
			alarmDescription: 'Recover the instance on host failure',
		}).addAlarmAction(new cwActions.Ec2Action(cwActions.Ec2InstanceAction.RECOVER));

		new cw.Dashboard(this, 'Dashboard', {
			dashboardName: 'Hearthlight',
			widgets: [[
				new cw.GraphWidget({ title: 'Rooms and players', left: [metric('ActiveRooms'), metric('ConnectedPlayers')], width: 8 }),
				new cw.GraphWidget({ title: 'Tick time (ms)', left: [metric('TickMsP95'), metric('TickMsMax')], width: 8 }),
				new cw.GraphWidget({ title: 'Director', left: [metric('DirectorBedrock', 'Sum'), metric('DirectorFallback', 'Sum')], right: [metric('DirectorLatencyMsP95')], width: 8 }),
			], [
				new cw.GraphWidget({ title: 'Match outcomes', left: [metric('MatchWon', 'Sum'), metric('MatchLost', 'Sum')], width: 8 }),
				new cw.GraphWidget({ title: 'Traffic', left: [metric('Messages', 'Sum')], right: [metric('RateLimited', 'Sum'), metric('BadMessages', 'Sum'), metric('Reconnects', 'Sum')], width: 8 }),
			]],
		});

		new CfnOutput(this, 'Url', { value: `https://${distribution.distributionDomainName}` });
		new CfnOutput(this, 'InstanceId', { value: instance.instanceId });
		new CfnOutput(this, 'TableName', { value: table.tableName });
		new CfnOutput(this, 'Director', { value: useBedrock ? `bedrock:${modelId}` : 'rules only' });
	}
}
