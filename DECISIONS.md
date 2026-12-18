# Decisions

Each entry is one change from `hearthlight-architecture.md`: what changed and why. All tuning numbers live in `shared/src/config.ts`.

## Game rules and numbers

**Burn curve is steeper: 0.85 / 1.1 / 1.3 / 1.45 / 1.65 fuel/s (doc: 0.8 to 1.35).**
I ran the doc's values through the same headless bots, 50 matches per team size. Win rates were already reasonable (40 / 64 / 48 / 48% for 1 to 4 players), but the wins were comfortable: the median lowest fuel in a win was 40 to 57, and only 2 to 5 wins in 50 dipped below 15 fuel. The brief asks for the fire nearly dying in a normal match. With the steeper curve, the smoulder rule, the smaller light and the other changes below, the latest all-bot runs saw 6 to 15 wins in 50 go below 15 fuel. Win rates were 54 / 66 / 52 / 48%.

**Team burn scaling is 0.44 / 0.64 / 0.74 / 0.8 for 1 to 4 players (doc: 0.5 / 0.75 / 0.9 / 1.0).**
This keeps the steeper curve survivable for small teams. Bots count toward team size. Bots are worse carriers than people, so treat these as a starting point for real playtests, not final values.

**The fire smoulders below 20 fuel: burn is multiplied by 0.55.**
This is new. It stretches the last few points of fuel so the team has time to see the danger and send a runner. In practice it turns "suddenly dead" into "almost dead, someone sprinting home with coal", which is the moment the brief asks for.

**Light radius is 120 + 2.8 × fuel (doc: 140 + 3.6 × fuel).**
The tree line starts 230 units from the cabin. At 50 fuel the doc's formula lights 320 units, well into the trees; the new one lights 260, so the dark is right at the edge of the clearing and the ring visibly shrinks through a wave.

**Coal is worth 34 fuel (doc: 30).**
Coal sits 880 to 1120 units out and a coal run costs far more warmth than a wood run, so it should be worth almost three logs. This is a judgement call, not a measured result.

**Warmth drains at 2/s outside during the lull (doc: 4/s at all times outside waves).**
The lull is meant to be a breath, a time to restock and regroup. A gentler drain makes going out during it a reasonable choice instead of a punishment.

**Flares: one spawns in the cabin chest at each wave start, only for teams of 2 or more, and only if no flare is already in play.**
The doc says one per wave. Solo players get the automatic self-revive instead, so a solo flare would be dead weight in a slot. Not stacking flares keeps the chest from turning into a stockpile.

**Solo self-revive fires 2.5 s after the collapse and restores 40 warmth.**
The short delay makes the collapse register on screen before you get back up.

**Interaction is one context key (E) and the server picks the target.**
The doc had a separate `interact` message with `targetId` and `action`. Now the input message carries an `act` flag, and the server resolves it in a fixed priority order: let go of a drag, open the sled, start dragging a downed teammate, pick up the nearest item. Holding E at the hearth feeds one item every 0.35 s. This removes a whole class of "client claimed a target it cannot see" checks, and it is simpler to play.

**Players can drop an item (Shift+1 or Shift+2).**
New. Without it a slot holding oil you don't want is stuck until you use it.

**Headwind applies when the movement direction points toward the cabin with a dot product above 0.3.**
The doc only says "moving toward the cabin". This threshold keeps sideways movement unaffected.

**Item counts: about 46 wood, 7 coal and 6 oil on the map, topped up every 2.5 s; 4 wood at the door during prep.**
Tuned so wood is never far, coal always means a trip, and prep has something to pick up right away for the guided prompts.

## Director

**The Bedrock call starts 10 s before the wave ends, not at the start of the lull.**
Its answer is then ready the moment the lull begins, so the reason banner appears on time. If no answer has arrived when the lull starts, the rule-based pick is used immediately. The model has 3 s; a timeout, an error or invalid output each fall back to rules.

**The Director remembers the current wave through team totals.**
Each wave starts with fresh counts of successful guides, revives by teammates, lantern placements, relights and ordinary coal feeds. Both the model and the local rules can respond to the crew’s play. The local rules favor freezing mist after lantern use only when the difficulty and repetition limits allow it. The server checks the modifier again at the lull, when the team may be in worse shape. Rejoining during a lull replays the original forecast.

**The model receives team totals, mood and modifier IDs.**
No names, ids, chat or anything typed by a player. The reason is stripped of control characters and anything outside letters, numbers, punctuation and spaces, then cut to 90 characters.

**Default model is Amazon Nova Micro (`us.amazon.nova-micro-v1:0`), configurable with `-c modelId=...` or `-c modelId=none`.**
The job is a constrained choice from two or three options plus one sentence. A tiny, cheap model with forced tool use is enough.

**The supply sled is only offered to teams of 2 or more.**
As in the doc. A solo team that is struggling gets `steady_storm`.

## Network and protocol

**Snapshots carry `ackSeq`, `pulseCd`, `flares`, `modifier`, `selfRevive` and the sled, plus per-player `dt` (downed seconds left) and `c` (rescue count).**
The HUD needs them and they are a few bytes each.

**Inputs are processed one per tick, two per tick when more than 2 are queued, queue capped at 6.**
This absorbs network jitter without letting a client speed up by flooding inputs. Stale sequence numbers are dropped.

**Rate limit: token bucket with a burst of 40 and a refill of 30 per second, max payload 1024 bytes, 12 joins per IP per minute.**
The doc asks for limits without numbers. The client sends 20 inputs per second, so 30 per second leaves room for pings and actions.

**Visibility filtering also hides items that no one has discovered from the bots.**
Bots read the same "team knows about this item" set that drives what clients see, so they cannot walk straight to coal in the dark.

## Data

**Seat claims are held in server memory, not in DynamoDB.**
A room lives on exactly one process, and Node runs the join handler to completion before anything else touches the room, so an in-memory seat check is already atomic. A DynamoDB seat item would add a round trip to every join without making it any safer. DynamoDB still reserves room codes with a conditional write (`attribute_not_exists(PK) OR ttl < now`), so two rooms can never share a code, even across a restart.

**Runs are stored under `PK = RUNS`, `SK = <endedAt>#<id>`, plus an atomic counter item `STATS / GLOBAL`.**
This lets `/api/runs` read the latest runs with one query instead of a scan. Fine at this scale. A hot partition only matters at thousands of writes per second.

**Without `TABLE_NAME` the server uses an in-memory store.**
So `npm start` works with no AWS account.

## Architecture and AWS

**S3 + CloudFront instead of Amplify for the client.**
One CloudFront distribution serves the static files from S3 and routes `/ws` and `/api/*` to the game server. One domain, no CORS, and the page and socket share TLS. Amplify would have been a second service and a second URL for no gain.

**EC2 t4g.micro (ARM), Amazon Linux 2023, Elastic IP, public subnet, no NAT gateway.**
The smallest instance that comfortably runs a 20 Hz loop for several rooms. A NAT gateway would cost more than everything else combined.

**The security group admits only CloudFront's origin-facing prefix list, looked up at deploy time by a custom resource.**
As the doc intends. The lookup avoids hard-coding a region-specific prefix list id.

**The CloudFront to EC2 hop is plain HTTP on port 8080.**
TLS ends at CloudFront. Adding TLS on the origin would need a domain and certificate on the instance. See known issues.

**The server ships as one esbuild bundle uploaded as a CDK asset; user data installs Node 22, pulls the bundle and runs it under systemd.**
No container registry and no build on the instance, so a deploy is fast and repeatable.

**CloudWatch: tick p95 and max, rooms, players, messages, Director fallbacks and reconnects as custom metrics; alarms on tick overrun, a silent server, process restarts, and an EC2 auto-recover alarm; one dashboard.**
The doc lists the metrics. The auto-recover alarm is extra and costs nothing.

## Client

**Tilted 2.5D camera instead of a flat top-down view.**
The ground plane is squashed to 78% vertically. Trees, players, cabin walls, lantern posts and the hearth flames are drawn upright and sorted by depth. A tree standing between you and the camera fades out. The darkness mask is drawn with the same squash, so light pools sit on the ground. This is a rendering choice only: the simulation is still flat 2D.

**A night palette with amber for fuel and blue for warmth.**
The forest brightens at dawn. A thin ring marks the actual hearth radius even as the flame flickers. During rescues the server reports progress so both players see when to stop dragging. It also reports how long the team has to relight an extinguished hearth.

**Illustrated menu with falling snow and a companion selector.**
"Light the fire" starts a solo match with 0 to 3 bots in one click, which meets the 30-second rule. Hosts can add bots to their cabins too. In rooms with a human player, bots leave one doorway log for the team during preparation. A marker follows visible fuel, then the hearth, until the player feeds the fire.

**Bring Me Home shares the hearth pulse.**
The server records each trip from the door, trims loops and limits the route to 112 samples plus the endpoints. The answer includes the call’s tick so a delayed message cannot spend fuel on the next rescue. Snapshots carry the lit path across reconnects. Only the caller gets protection within 34 units of it. Returning to hearth light earns the guide credit.

**Companions gather fuel and leave the timing to players.**
After preparation, bots in a human team stock up to four pieces on the rack. Each tap burns one. Bots can ask for help once per whiteout when a human is in the light. If a lone player calls instead, the nearest available bot heads for the cabin to answer.

**Each completed wave restores part of the cabin.**
Windows, porch lamps, garland and star appear in that order. The renderer reads the completed wave count from the snapshot, so players reconnect to the same scene. These are cosmetic changes within a single match.

**The Cabin Journal uses events that happened in the simulation.**
The room keeps one highlight per player and kind, favoring the closest relight and lowest-fuel feed. The client prioritizes a personal moment and a different team moment, then orders them by time. The room retains the recap for reconnects. Neither the model nor the run history receives the journal.

**A postcard is a portrait of everyone on the final roster.**
Each player can save a PNG from the recap. The picture includes the entire crew even if someone fell before dawn. The browser uses the actual journal and draws the crew around a campfire on a win or a lantern on a loss. Player names require opting in on the preview. Sharing sends only the PNG to the device’s share sheet. The game keeps the last card available through the multiplayer lobby and clears it when the next match starts.

**Dawn waits for an unresolved relight or second wind.**
The final wave clock stops at zero. If the fire just went out, the existing five-second deadline keeps counting. The game awards a win only when the hearth is lit and someone is standing. A collapse on the last tick can still end the match.

**Sunrise uses the crew from the final snapshot.**
Canvas draws the survivors around the fire as the sky changes. Reduced motion shows the final composition immediately. Web Audio fades the wind and plays an original piano melody built from oscillators. The player can skip to the recap at any time.

**Ping is Q, then 1 / 2 / 3; also Q then click.**
As in the doc, plus a small on-screen menu.

**Self-hosted fonts (Fredoka, Barlow Condensed, both OFL).**
No third-party requests from the page.

**Menu icons are inline SVG masks.**
Item sprites, players, weather and the world are drawn in Canvas.

**Dev scene tools (`window.__hl.dev`) exist only when the server runs with `DEV_TOOLS=1`.**
They were used to script screenshots of specific moments. The server ignores dev messages otherwise.

## AI tools used during development

- **Claude Code** (Anthropic): planning, writing the code, tests, infrastructure and documentation, running the test, balance, network and screenshot scripts, and reviewing screenshots.
- **Codex** (OpenAI) helped diagnose and fix multiplayer reconnects and network timing, add regression tests, and verify the results with Chromium and simulated latency. It also helped implement the menu, Canvas art and animation, gameplay hints, Bring Me Home, companion behavior and balance tests, the sunrise animation and score, cabin restoration, Director reactions, rescue feedback, the Cabin Journal, the illustrated postcards and the demo guide.
- **OpenAI image generation** produced the title and lobby background [winter-night.png](client/public/winter-night.png). The prompt described a moonlit alpine forest in gouache, two travelers in orange and blue parkas, and a lantern-lit cabin, with dark space at left for the menu.
- **Amazon Bedrock (Nova Micro)** runs inside the game as the Blizzard Director. It was not called during development, because no working AWS credentials were available. See the README.
