# Hearthlight · WinterHack demo

## Short pitch

Your friend is lost in a whiteout. You hear a bell. The fire has six fuel left, and lighting the way home costs five.

Hearthlight is a browser survival game for one to four players. Every log buys time and pushes back the dark. A teammate in the cabin can spend that same fuel to light a runner’s footprints through the snow. Follow them, and you stop losing warmth. Survive five waves together and watch the sun come up over the cabin you restored. Even a night that ends short of dawn leaves you with a postcard of what happened.

## A 60-second recording plan

Use cuts between waves. An uninterrupted win takes about seven minutes. Leave the game audio audible for the bell, the return chime and the first piano notes.

| Time | Picture | Voiceover |
|---|---|---|
| 0–7 s | Open in a whiteout from the runner’s view. Ring the bell and let it sound. | “My friend is out there. I can light the way home, but it costs five fuel.” |
| 7–18 s | Cut to the cabin, show the fuel meter, then answer. Cut back to the runner following the gold steps. | “That light comes straight from our fire. You can see the safe circle shrink. Follow those footsteps and you stop freezing.” |
| 18–28 s | Let the homecoming chime ring. Feed a log and show the light spread. | “Now we need wood. Companions can stock the rack, but we decide when to burn it.” |
| 28–39 s | Show the [forecast](screens/25-forecast.png) after a rescue, including its source. | “The Blizzard Director remembers what we did. The server limits which storms it can choose, so a struggling crew gets a chance to recover.” |
| 39–48 s | Cut from the frosted windows to the [restored cabin](screens/26-restored-cabin.png) and [sunrise](screens/24-dawn.png). | “Every wave brings the cabin back to life.” |
| 48–60 s | Open the journal, then the postcard. End on the illustrated crew. | “The journal remembers who brought you home. This is the night we kept the fire alive.” |

## How to capture the rescue

1. Open the game in two browser windows. Host a cabin in one, join with its code in the other and ready both players. Use short fictional names if you plan to include them on the card.
2. Keep one player inside the cabin with more than five fuel. Send the other through the south door, past the edge of the light. Stay clear of lit lanterns. Save the pulse for the call.
3. As the wind rises, press **Space** outside the light. Answer with **Space** inside the cabin within ten seconds. Walk the runner back along the footprints and into the firelight within twelve seconds.
4. Record the first lull. The exact forecast depends on the crew’s actions and the Director source. The local build uses rules. Only describe a clip as a live Amazon Bedrock decision when the banner actually credits it.
5. At the end, select **Postcard** and **Download PNG**. Names are optional. The multiplayer lobby also keeps **Last night’s postcard** until a new game starts.

For a solo demonstration, choose two companions and tend the hearth. A companion outside the light can ring during a whiteout. If both are safe, take a trip beyond the light and ring the bell yourself.

## Technical talking point

The server records the runner’s route, checks the caller and the guide, charges the shared pulse once, and applies warmth protection along the trail. The same successful return contributes to the Director’s anonymous wave counts and the player’s journal. The browser draws the postcard locally. No player names go to the model.

[Technical write-up](WRITEUP.md) · [Design decisions and AI tools](../DECISIONS.md) · [Dawn postcard](screens/28-postcard-dawn.png) · [Storm postcard](screens/29-postcard-storm.png)
