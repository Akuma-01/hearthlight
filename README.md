# Hearthlight

A real-time co-op winter survival game for the browser. One to four players share a mountain cabin and keep its fire alive through five blizzard waves until dawn. The hearth is both the team's health bar and its light: as the fuel burns down, the lit ring shrinks and the dark closes in. A match takes about seven minutes.

No install and no account. Open the link, press **Light the fire**, and you're playing alone with up to three bot companions. Or host a cabin and send the 4-letter code or link to friends.

![Wave one at the cabin](docs/screens/22-wave-cabin.png)

## How to play

| Key | Action |
|---|---|
| W A S D or arrows | Move |
| E | Pick up, drag a downed teammate, let go, pry open the sled |
| E (hold, at the hearth) | Feed the fire, one item every 0.35 s |
| 1 / 2 | Use the item in a slot: feed, place a lantern, light a flare |
| Shift + 1 / 2 | Drop the item in a slot |
| Q, then 1 / 2 / 3 | Ping: coal here, help me, come back |
| Mouse + Space or click (inside the cabin) | Hearth Pulse: an aimed beam that lights the way home, even through gusts |
| M | Mute |

- **Fuel.** During preparation, bots leave one log by the door for you. Follow the gold marker and press E to collect it, then hold E by the hearth. Coal is rare, sits far out and is worth almost three logs. Oil places a Signal Lantern that lights a patch of trail for 45 s.
- **Warmth.** It drains outside the light and you slow down as it drops. Firelight warms you, and so does the cabin, less so as the fire dies.
- **Two slots.** You can't carry everything, so the team ends up with runners, gatherers and someone minding the fire without anyone assigning roles.
- **Downed.** At zero warmth you collapse and have 30 s. A teammate can light a flare next to you, or drag you into the light, where you get up after 3 s. If nobody comes, you drift as a spirit light that shows the team nearby fuel, then respawn at the next lull. Solo players get one automatic self-revive per match.
- **Gusts.** Wind and snow rise for 3 s, then a whiteout cuts your sight to almost nothing for 5 s.
- **The Blizzard Director.** Between waves it looks at how the team did and picks the next wave's twist: a headwind on the way home, a freezing mist that halves lantern light, or, for a struggling team, a far-off supply sled of coal that takes two players to open.
- **You win** if the fire is still burning when wave 5 ends. **You lose** if it stays out for 5 s, or if everyone is down at once.

## Run it locally

Needs Node 22 or newer.

```bash
npm install
npm start            # builds the client and server, serves both on http://localhost:8080
```

Open http://localhost:8080. To play with yourself, open a second browser window, host in one and join with the code in the other.

With no AWS settings the server keeps rooms and run history in memory and the Director uses its rule-based fallback, so everything works offline.

For development with hot reload:

```bash
npm run dev          # server on :8080, Vite on :5173 with /ws and /api proxied
```

Other scripts:

| Command | What it does |
|---|---|
| `npm test` | Simulation and multiplayer regression tests (Vitest) |
| `npm run typecheck` | `tsc` for server, client and infra |
| `npm run sim -- 50` | Headless bot matches, 50 per team size, prints a balance table |
| `npm run netsim` | Starts a server and runs bot clients with added latency and jitter, measures prediction error |
| `npm run synth` | Builds and synthesises the CDK stack without deploying |

## Deploy to AWS

Everything is in one CDK stack. You need AWS credentials that can create IAM roles, EC2, S3, CloudFront, DynamoDB and CloudWatch resources (an admin profile is simplest).

```bash
npm install
export AWS_PROFILE=your-profile          # or AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
export HEARTHLIGHT_REGION=us-east-1      # optional, defaults to us-east-1
npm run deploy
```

`npm run deploy` builds the client and server, bootstraps CDK in the account and region if needed, and deploys. It takes about 10 to 15 minutes, most of it CloudFront. When it finishes, the game URL is printed as `Hearthlight.Url` and saved in `infra/cdk-outputs.json`. The instance needs a minute or two after the stack completes to install Node and start the server.

Options are CDK context values. Pass them through the infra workspace after a build:

```bash
npm run build
npm -w infra run deploy -- -c modelId=none                     # no Bedrock, rule-based Director only
npm -w infra run deploy -- -c modelId=us.amazon.nova-lite-v1:0 # a different model or inference profile
npm -w infra run deploy -- -c instanceType=t4g.small           # a bigger instance
```

Or change the defaults in `infra/cdk.json`.

The default model is Amazon Nova Micro through the `us.` cross-region inference profile. If the account can't invoke it, every Director call fails and falls back to rules. The game is unaffected, and the `DirectorFallback` metric shows it.

### Tear down

```bash
npm run destroy
```

This deletes every resource in the stack, including the S3 bucket's contents, the DynamoDB table and the log group. The CDK bootstrap stack (`CDKToolkit`) stays in the account. It costs almost nothing, and you can delete it from the CloudFormation console if you don't use CDK elsewhere.

### What it costs

These are estimates from public on-demand prices in us-east-1, not a bill I've seen:

- t4g.micro instance: about $6 a month
- public IPv4 address: about $3.60 a month
- 8 GB disk: under $1 a month
- CloudFront, S3, DynamoDB (on demand), CloudWatch: cents at hobby traffic
- Bedrock: one tiny Nova Micro call per lull, a small fraction of a cent per match

Run `npm run destroy` when you're done and the ongoing cost goes to zero.

## Architecture

```
                         https://<id>.cloudfront.net
  +-----------+     +--------------------------------------+
  |  Browser  |---->|             CloudFront               |
  |  Canvas   |     |  /*        -> S3 (static client, OAC)|
  |  WebAudio |<--->|  /ws       -> EC2 :8080  (WebSocket) |
  +-----------+ wss |  /api/*    -> EC2 :8080  (no cache)  |
                    +-------------------+------------------+
                                        | http, CloudFront prefix list only
                                        v
                    +--------------------------------------+
                    |  EC2 t4g.micro  (Node 22, systemd)   |
                    |                                      |
                    |  gateway: origin check, zod, rate    |
                    |  limits, per-IP join limit           |
                    |  rooms: 20 Hz sim, 10 Hz snapshots,  |
                    |  visibility filter, bots             |
                    |  director: Bedrock or rules          |
                    +----+-------------+-------------+-----+
                         |             |             |
                         v             v             v
                    DynamoDB       Bedrock       CloudWatch
                    room codes,    Nova Micro,   logs, metrics,
                    run history,   forced tool,  alarms,
                    global stats   3 s timeout   dashboard
```

**The server owns the game.** Clients send intent only: a movement direction, an "act" flag and a few discrete actions. The server moves everyone, resolves pickups one player at a time, burns the fire, tracks warmth and decides the result. Every message is parsed with a Zod schema, size-limited and rate-limited.

**The client feels instant anyway.** It predicts its own movement with the same `shared/` movement code the server runs, then reconciles against each snapshot by replaying unacknowledged inputs. Other players are drawn 150 ms in the past, interpolated between snapshots.

**The Director can't break the game.** Code decides which modifiers are allowed. The model only picks one from that list and writes a line of flavour text. The model gets numbers only, never names. Anything slow, failed or malformed falls back to rules.

The details, and what went wrong along the way, are in [docs/WRITEUP.md](docs/WRITEUP.md). Every change from the original design doc is in [DECISIONS.md](DECISIONS.md).

## Repository layout

```
hearthlight/
  shared/src/        config (every balance number), world generation, movement
                     and collision, message schemas, seeded RNG
  server/src/        main.ts (http + WebSocket gateway), rooms.ts, room.ts,
                     director.ts (Bedrock), store.ts (DynamoDB / memory),
                     metrics.ts
  server/src/sim/    game.ts (authoritative simulation), bots.ts,
                     director-rules.ts, headless.ts
  server/test/       Vitest simulation and multiplayer tests
  client/src/        main.ts (screens, input, HUD), net.ts, sync.ts
                     (prediction and interpolation), render.ts, audio.ts
  client/public/     self-hosted fonts, favicon
  infra/             CDK app and stack
  scripts/           balance.ts, netsim.ts, scenes.mjs (screenshots)
  docs/              WRITEUP.md, screens/
```

## Testing

What I ran, and the results:

- **Unit tests:** 22 simulation tests and 7 multiplayer regression tests pass. The multiplayer tests cover input ordering, movement after reconnect, inventory retention, stale controls, socket replacement, seat expiry and the end-of-match recap.
- **Balance:** headless bot matches, 50 per team size, with today's code:

  | Team | Win rate | Wins below 15 fuel | Median lowest fuel in wins |
  |---|---|---|---|
  | 1 | 64% | 12 | 37 |
  | 2 | 72% | 14 | 24 |
  | 3 | 60% | 14 | 16 |
  | 4 | 44% | 5 | 34 |

- **Network:** In 30-second local runs with 1, 2 and 4 clients, each received 10 snapshots per second. The largest per-client p95 correction was 0.10 units and the largest single correction was 8.03 units. A player is 22 units wide. Reproduce the four-client scenario with `npm run netsim -- 4 60 30 30` (clients, minimum one-way delay in ms, added jitter in ms, duration in seconds).
- **Reconnect:** Two local Chromium tabs shared a cabin. After a socket drop, the first input resumed at the server's next sequence number. After refreshing and rejoining, the same player moved and the other tab saw the movement.
- **Browser:** Local Chromium checks covered hosting, joining, reconnecting, solo play with two bots, rescue feedback, whiteouts, the Director banner, both endings and a rematch. The scene checks used the local rules fallback and development controls to advance waves and trigger specific events. See the [menu](docs/screens/20-title.png) and [first wave](docs/screens/22-wave-cabin.png).
- **Infrastructure:** `cdk synth` succeeds (43 resources).

What I could **not** test:

- **The AWS deployment.** The credentials in the build environment were placeholders, rejected by STS, so the stack has never been deployed.
- **Real Bedrock calls.** Only the timeout, error and fallback paths have run.
- **Several real people on separate networks.** Multiplayer was tested with scripted clients and multiple local browser windows.
- **Load.** I didn't measure how many rooms one t4g.micro can carry.

## Known issues

- No touch controls. It needs a keyboard.
- One EC2 instance: no failover, and a restart ends live matches. Clients show a reconnecting banner, then return to the title screen (tested locally).
- The CloudFront to EC2 hop is plain HTTP. Traffic is encrypted between the browser and CloudFront only.
- Balance is tuned against bots, not people. In particular, the 4-player win rate is the lowest of the four team sizes, because bots crowd each other.
- A player who closes the tab mid-match holds their seat for 30 s before it is released.
