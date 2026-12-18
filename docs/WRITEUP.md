# Hearthlight: technical write-up

This covers the three hard parts (keeping players in sync, keeping concurrent actions fair, and keeping an AI model on a short leash), then what broke and the trade-offs I'd revisit.

## 1. Synchronisation

### One authority, one clock

The server runs every room on a fixed 20 Hz step. A single `setTimeout` loop measures real elapsed time and runs as many 50 ms steps as it owes, so a slow tick is caught up rather than stretching the match. Tick duration is recorded every step and published as p95 and max.

Each step, in order:

```
applyInputs     one queued input per player (two if the backlog is over 2)
updateDrags     dragged players follow the dragger at half speed
burn            fuel -= wave burn x team factor x (0.55 if under 20 fuel)
updateHome      track footsteps, check trail protection and award successful returns
updateWarmth    drain / gain, downed timers, revive-in-light, self-revive, spirits
updateWorld     discovery set, item top-ups, lanterns, gusts
updatePhase     prep -> wave -> lull -> ... ; leftover time carries over
checkLoss       fire out for 5 s, or everyone down
```

Every 2nd step (10 Hz) each player gets their own snapshot. Snapshots are full state, not deltas, and are filtered per player: items show only if that player, the hearth, a lantern or a spirit can see them, or the hearth pulse lit them. Teammates are always included so rescue arrows work.

### The local player: predict, then reconcile

The client samples input on its own fixed 50 ms loop and gives each input a sequence number. It applies the input locally right away, using the same `step()` function from `shared/movement.ts` that the server runs, and keeps it in a pending list.

```
client  seq: 41  42  43  44  45  46          (applied instantly, kept as pending)
                      \
server  tick:    ...  applies 42 ... snapshot{ackSeq: 42, x, y}
                                          \
client  on snapshot: pos = server pos, drop <= 42, replay 43..46
                     visual pos eases toward the result
```

Because both sides run the same movement code with the same world, the replay usually lands on exactly the position the client already had. When it doesn't (a tree push-out resolved differently, a headwind starting, being dragged), the difference is applied to the rendered position over a few frames instead of snapping.

The server never takes a position from the client. It takes `dx, dy`, clamps the vector to length 1, applies speed, collision, slowdown and headwind, and that's the truth.

Measured with `npm run netsim` over 30 seconds per scenario, excluding startup. Each sample measures how far reconciliation moves the predicted position before visual smoothing. Each row reports the highest per-client p95 and the largest individual correction.

| Simulated one-way delay | p95 correction | Worst correction |
|---|---|---|
| 30–40 ms, 1 client | 0.09 units | 8.00 units |
| 60–90 ms, 4 clients | 0.09 units | 8.06 units |
| 120–180 ms, 2 clients | 0.10 units | 6.54 units |

A player is 22 units across and travels up to 8 units per normal 50 ms movement step. All clients averaged 10 snapshots per second. The simulator schedules packets and the server refills its rate limiter using a monotonic clock so system clock adjustments cannot delay packets or drain the input budget.

### Everyone else: interpolate in the past

Other players are drawn 150 ms behind the newest snapshot, interpolated between the two snapshots around that time. At 10 Hz that leaves room for one late or lost snapshot without anything freezing. The cost is that you see teammates where they were 150 ms ago. That matters little in a co-op game with no combat, and the server checks ranges against true positions anyway.

### Input flow control

A client on a jittery link sends inputs in bursts. If the server applied every input on arrival, a burst would teleport that player. If it applied strictly one per tick, a backlog would build and the player would drift further and further behind. The compromise: one input per tick normally, two when more than two are waiting, a queue capped at 6, and anything older than the last applied sequence is dropped. A client that floods inputs gains nothing: the cap throws the extras away, and the rate limiter drops anything beyond a 40-message burst and 30 messages a second.

### Reconnects

On join the server issues a random token and stores only its SHA-256 hash. When the socket drops, the server clears queued and held controls and holds the seat for 30 seconds. The client tries immediately, then retries failed connections every 1.5 seconds. A matching token restores the seat and inventory. The first snapshot supplies the last acknowledged input number, so a fresh client can send the next input immediately. If the match ended during the disconnect, the server also sends the recap. Expired seats drop their items. If the server restarted and the room is gone, the client returns to the title screen.

### From a bell call to a postcard

The server records a bounded route from the cabin door. An answer references the tick of a specific call. The first valid answer consumes the shared pulse, so a duplicate cannot charge the team twice. During the next twelve seconds, the server checks the caller’s distance from the path before applying cold damage. Reconnecting clients receive the active trail in their next snapshot.

A return to firelight adds a guide credit and a timestamped journal entry. Once the match ends, the client selects a personal highlight and a second event of a different kind when available. It draws a 1600 × 1080 postcard on a separate Canvas, so a narrow viewport produces the same export resolution. The default card resolves names to generic references. The browser encodes the preview as a PNG for download or device sharing. No room link or reconnect token appears in the image.

## 2. Concurrency

Node runs JavaScript on one thread, and the design leans on that instead of fighting it.

- **Two players, one log.** Pickups happen inside the tick, one player at a time, in a fixed order. The first player in range removes the item from the map; the second finds nothing. A test covers exactly this.
- **Messages between ticks.** Discrete actions (use, drop, pulse, mark) mutate the game as their message arrives. They still run one at a time, and each re-checks its preconditions at that moment: still holding the item, still in range, cooldown over, still alive.
- **Room codes across restarts.** Codes are reserved in DynamoDB with a conditional write: `attribute_not_exists(PK) OR #ttl < :now`. Two servers, or one server before and after a restart, can't hand out the same code. A collision just picks another code.
- **Seats.** Held in memory on the one process that owns the room. The join handler runs start to finish without yielding before it claims a seat, so a fifth player can't sneak in. I dropped the doc's DynamoDB seat items for that reason (see DECISIONS.md).
- **Async work never touches the loop.** The Bedrock call, DynamoDB writes and CloudWatch flushes are all promises. A slow AWS call delays its own result, never a tick. Errors in one room's tick are caught and logged, so one bad room can't take down the others.

## 3. The Director's safety limits

The brief asks for an AI that adapts the storm without being able to ruin a match. The trick is that the model never decides anything code can't check.

```
wave ends in 10 s ──> code builds DirectorInput (team totals, mood, modifiers)
                      code classifies: cruising / steady / struggling
                      code lists allowed modifiers (only steady can repeat,
                      sled only for 2+ players and only when struggling)
                             │
                             ▼
                   Bedrock Converse, forced tool "choose_modifier"
                   modifier: enum of the allowed ids only
                   reason:   string, max 90 chars
                   3 s AbortController
                             │
            ┌────────────────┼────────────────┐
         timeout           error         answer arrives
            │                │                │
            ▼                ▼                ▼
         rules            rules         Zod parse ── fail ──> rules
                                              │
                                    re-check allowed list now
                                    (state may have moved) ── fail ──> rules
                                              │
                                    strip odd characters, cut to 90
                                              ▼
                                     re-check at lull ─── fail ──> rules
```

The limits, layer by layer:

1. **No personal data in.** The model gets team totals, mood and modifier IDs. Counts of successful guides, rescues, lantern placements, relights and coal feeds let it respond to what happened. Player names, seat IDs and the Cabin Journal stay out of the prompt.
2. **The model chooses, code decides the menu.** The tool schema's `modifier` field is an enum of the allowed ids for this call. A model that ignores the schema still gets rejected by the Zod parse.
3. **The model sets no numbers.** Headwind strength, mist strength, sled distance and coal count all come from config. The worst a "malicious" answer can do is pick a modifier the rules already allowed.
4. **Re-validated on arrival.** By the time the answer lands, the team's state may have changed. The choice is checked against the allowed list computed from the state at that moment. The server checks once more at the lull. Answers for an earlier game or wave are dropped.
5. **Text is sanitised.** The reason is shown on screen, so anything that isn't a letter, number, punctuation or a space is removed and it's cut to 90 characters. The client sets it with `textContent`, never as HTML.
6. **It can't stall the game.** The call starts 10 s before the lull and has 3 s. If there is no valid answer when the lull begins, the rule-based pick is used on the spot. The banner says which source decided, and `DirectorFallback` is a CloudWatch metric.
7. **It's optional.** Deploy with `-c modelId=none` (see the README) and the IAM policy doesn't even include Bedrock.

## 4. What broke

- **Bots that hugged walls.** The first bots steered straight at their target and spent waves pressed against the cabin's north wall. Door routing fixed that, then they got stuck at the corners, then oscillated between two corners. The final version routes through an inner and an outer door point, checks line of sight to its target with a segment and box test, and skips corner routing for targets inside the cabin box. One leftover bug (using the full box instead of the shrunk box in one test) made bots freeze about 170 units from the hearth and lose matches they should have won. The balance numbers only made sense after that fix.
- **Bots that knew too much.** Early bots walked straight to coal in the dark, which made the balance runs too optimistic. They now read only items the team has discovered.
- **My assumption about the original numbers.** I believed the doc's burn values made the game far too easy. Measured, the win rates were fine; the problem was that wins were comfortable. The tuning targets close finishes, not win rate.
- **A timer that drifted.** Phase transitions dropped the leftover fraction of a tick, so each phase ran about 0.25 s long. The remainder now carries over.
- **Dead screen after a server restart.** The client cleared its "reconnecting" flag as soon as it sent the rejoin, so a "no such room" answer only produced a toast. It now goes back to the title. Found while writing the README, fixed, and checked in Chromium by restarting the server mid-match.
- **CDK in ES modules.** `__dirname` doesn't exist in ESM, and an account-specific context lookup failed without credentials. The stack now resolves paths from `import.meta.url` and is region-only, and the CloudFront prefix list is looked up at deploy time by a custom resource.
- **Visual bugs.** Seams where the snow texture tiled (fixed by drawing each blob at every wrap offset), a light radius big enough to remove all tension, and a hearth that blew out to solid white.
- **No deploy.** The AWS credentials in the build environment were placeholders, so the stack has been synthesised but never deployed.

## 5. Trade-offs

| Choice | Why | Cost |
|---|---|---|
| One EC2 instance with rooms in memory | A 20 Hz loop wants a long-lived process; no database in the tick | No failover; a restart ends live matches |
| JSON snapshots, full state each time | Easy to read, debug and validate | Larger than binary deltas; fine for 4 players |
| Clients send intent, server simulates | No cheating on positions, items or warmth | The server does all the work |
| Shared movement code | Prediction matches the server almost exactly | Movement changes must keep both sides in step |
| 150 ms interpolation delay | Survives a lost snapshot without freezing | Teammates are drawn slightly in the past |
| Seats in memory, codes in DynamoDB | Atomic without a round trip per join | Seats don't survive a restart (nor does the match) |
| CloudFront to EC2 over HTTP | No domain or certificate needed on the instance | That hop is unencrypted inside AWS's network |
| Canvas 2D with a squashed 2.5D projection | Simple, no WebGL, cheap depth sorting | No real 3D lighting; light is a mask, not a shader |
| Bots tune the balance | Hundreds of matches in seconds | Bots play differently from people |

What I'd do next with more time: measure how many rooms one t4g.micro can carry, add touch controls, send snapshots as deltas, and playtest with real groups on separate networks to retune the team scaling.
