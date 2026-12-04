# Pass E2 — Online Signal Clash

Online Rooms is the fourth EQUA//NOVA mode. From Mission Control open **ONLINE ROOMS**. One player creates a room; one to three other pilots join with a six-character code or invitation link, each on their own device. The host selects one of four mathematical tile kits, a limit of two, three or four players and an optional 60-, 90- or 120-second timer (or Off). The chosen kit is fixed for the room and appears in every player's lobby. The host may begin once at least two pilots have joined.

To return after closing or leaving the game page, use **Multiplayer → Rejoin room** or reopen the original invite in the same browser. The saved seat restores the player's rack, score and current turn. In the lobby, the **Back to Mission Control** link keeps the seat available for rejoining. **Leave Lobby** asks before freeing the seat.

## Alien Lab pilot identities (Pass B)

Before hosting or joining, choose a friendly alien on the Online Rooms entry screen: select a starter, **SURPRISE ME**, or **USE MY SAVED ALIEN** (from [Alien Lab](../alien-lab.html)). The same picker moves into the waiting lobby, where each player can change **only their own** creature. All connected players see the approved public design; after the host starts, profiles are locked for the match. Reconnecting with the original private access key restores the identical character, without any request to repeat setup.

The client sends \`avatar\` as a small, strictly versioned data object of allowlisted head, eyes, mouth, body, arms, legs, optional accessory and skin/outfit/accent palette IDs. The Worker shares the validation contract in [\`src/alien/profiles.js\`](../src/alien/profiles.js) and stores the validated values on the authenticated seat in its SQLite-backed Durable Object. The server never accepts raw SVG, custom CSS, arbitrary image URLs or remote files. Other players receive the **public avatar IDs and scoreboard**, but never another player's rack or bearer key. SVGs are assembled locally from the already approved, same-origin artwork.

**New authenticated endpoint:** \`POST /api/rooms/:CODE/profile\`, with the existing \`Authorization: Bearer <private-token>\` header, JSON \`{ "id": "<unique-action-id>", "revision": <current-revision>, "type": "profile", "avatar": <approved-config> }\`. Only the seat owning the bearer key can update its avatar; retrying an acknowledged action ID is idempotent, stale revisions are rejected, and updates after a match starts receive HTTP 409. Invalid profiles receive HTTP 400. The create/join endpoints accept optional \`avatar\` data; if omitted (older clients), a stable default alien is assigned without changing the current protocol or requiring a reset of existing rooms.

## Rules and security

All turns are processed by a Cloudflare Worker and one SQLite-backed Durable Object per room. The browser cannot choose whose turn it is, award itself points, forge a tile, inspect another player's rack or change the timer. The server uses the same exact rational BIDMAS parser, premium squares, wildcards, finite bag, linked bracket pairs, free equals and final rack penalties as Local Match. Launchpad/Orbit players receive eight tiles; Nebula/Quantum receive eleven (six numbers, three operators, one bracket pair). New Nebula bags use positive fractions only.

- Room codes are six random readable characters, omitting ambiguous symbols such as 0, 1, I and O.
- Each pilot gets a private, random 32-byte access key at creation or joining. Its SHA-256 digest, rather than the key, is stored on the server.
- Each authenticated snapshot includes the shared board, room settings, public scores, aggregate remaining bag inventory and ONLY the requesting player's own rack. Other players' rack contents are never included.
- Host-controlled start, unique action IDs, revision checks and server validation prevent stale/double moves and incorrect score claims.
- Correct equations use the existing tile-by-tile score animation only AFTER the authoritative server awards points; wrong equations can be corrected without losing a turn.
- After an accepted move, all players see the committed equation and updated score. The outgoing player's private rack is refilled from the remaining bag immediately. Placement, exchange and pass are available on that player's next turn.
- Automatic Durable Object alarms enforce timed turns even while no browsers are connected. A timeout cancels pending local placement and passes the turn.
- A match ends when a rack empties with the bag empty, after two complete cycles without scoring, when the game timer expires, or when the host confirms **End Match**. The host can do this during any player's turn. Remaining tile points are deducted, highest net score wins, and equal highest net scores tie.
- Room revisions are broadcast over hibernating WebSockets without secrets, tiles or personalised data. Clients fetch their own protected snapshot after each notification. While the WebSocket is healthy, clients use a heartbeat during idle periods. During disconnection they poll every five seconds while visible and reconnect with bounded backoff up to 60 seconds.
- Room lifetime is six hours while waiting in the lobby, 24 hours of inactivity during play and six hours after finishing.
- Private access keys are stored in the player's browser storage for reload/reconnection. The invitation link includes only the room code, never the access key.

This is anonymous classroom play rather than account-backed identity. Anyone with a valid code may join an unfilled lobby, so avoid personally identifying nicknames. Do not copy private access keys. The Worker enforces known website origins, 8 KB JSON request limits, exact API routes and no-store responses. For broad public release, enable Cloudflare WAF/rate limiting or Turnstile for room creation and joining; this application does not claim that abuse protection is already provisioned.

## Deployment — required before the public website can create real rooms

GitHub Pages hosts the static client. Deploy the Cloudflare room Worker from the same merged commit to enable connected equations that add just one or two tiles and the host's **End Match** action. The repository includes cloudflare.config.ts for the Cloudflare CLI (cf) and exports the GameRoom SQLite Durable Object.

1. Install the Cloudflare CLI and sign in to the Cloudflare account responsible for mrwalkermaths.com:

   ~~~sh
   npm install --global cf
   cf auth login
   ~~~

2. From the merged repository root, validate the Worker build and deploy:

   ~~~sh
   cf deploy --dry-run
   cf deploy
   ~~~

3. In Cloudflare Workers & Pages, open the deployed equanova-rooms Worker. Add the custom domain rooms.mrwalkermaths.com in your mrwalkermaths.com zone and attach it directly to this Worker. It must serve /api/rooms and /api/health over HTTPS.
4. Visit https://rooms.mrwalkermaths.com/api/health and confirm the JSON response contains an ok value of true.
5. The existing frontend file src/online-config.js calls https://rooms.mrwalkermaths.com. If your deployed domain is different, update this file. server/worker.js has an exact browser origin allow-list: GitHub Pages, mathsscrabble.mrwalkermaths.com and scrabble.mrwalkermaths.com, plus local development; add any new frontend origin there.
6. Publish the static GitHub Pages branch containing online.html and its associated files, then perform the two-device checks below.

For local manual work: serve the static repo using python3 -m http.server 4173 and run cf dev for the Worker API on localhost port 8787. The frontend automatically uses http://127.0.0.1:8787 when opened via localhost. No Cloudflare API token, credential or player secret should be committed to GitHub.

## Testing

The Node suite exercises all four tile kits with 2–4 players, exact signed and fractional BIDMAS, positive-only Nebula supply, paired bracket exchanges, private snapshots, authentication, forged/invalid moves, idempotency, stale revisions, free and paid swaps, timer alarms, room expiry and final scores.

The Chromium test opens two isolated browser sessions against a simulated authoritative room API. It covers creation, joining, host starting, private racks, rejected equations, scoring animations, reconnecting after a refresh, passing, finishing and mobile controls. Existing Sector Run, Drift, bag-animation and Local Match tests remain enabled.

In addition, the worker-build CI job performs a real `cf deploy --dry-run` and starts `cf dev` locally with a SQLite-backed Durable Object. The integration script `tests/online-worker-runtime.mjs` exercises actual Worker endpoints: creates/joins a room, verifies separate bearer credentials and private racks, confirms access rejection, rejects forged/stale/late-turn actions, tests idempotent retry handling, performs timed/untimed passes and reads durable final standings. This uses the real local Cloudflare runtime without publishing to the live internet.

The online Chromium test still uses a simulated API. The Cloudflare runtime integration test uses the actual local Worker and Durable Object, but neither proves that the external custom domain, DNS or any production Cloudflare restrictions are configured. A live two-device post-deployment smoke test remains necessary.

### Live two-device checklist

1. Confirm the Worker health URL is reachable from another network.
2. Create a two-player room with a 60-second timer. Share the invitation URL and join from another browser/device.
3. Select Nebula or Quantum in the host's create-room form. Confirm the guest lobby displays that kit, both private racks contain eleven physical pieces with intact bracket pairs, and both clients share the same board and public scores. Repeat with Launchpad/Orbit (eight pieces).
4. Try a mathematically incorrect but well-formed equation; confirm no points or turns are consumed. Submit a correct BIDMAS equation and check that both boards update.
5. Before creating/joining, choose different Alien Lab characters. In the waiting lobby, update the guest's alien and verify both browsers show the change without altering the host's creature. Start the match and verify edits are locked. Refresh each device and verify its avatar and rack are recovered without revealing an opponent's tiles.
6. Let a timer expire while the pages are closed; reopen them and verify the turn was advanced by the server alarm.
7. Exercise passing, free and paid exchanges, zero bag refill and final leftover-tile deductions.
8. Check phone/tablet accessibility and verify that the main commands remain visible without horizontal scrolling.

## Future work

All four mathematical tile kits are now supported on the server. Future work includes classroom calibration of competitive play across the difficulty levels, load/performance checks, and any desired classroom moderation or account-based identity features.
