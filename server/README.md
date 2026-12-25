# SCRAPCORE Versus Server

A multiplayer SSH server for **SCRAPCORE** (`games/scrap`) versus races. Multiple players (default cap: 8) connect with a plain SSH client, or a [browser](#play-in-a-browser) if you turn that on, and race simultaneously through the same seeded complex.

## Start the server

Requires **Node.js 18+**.

```bash
cd server
npm install
npm start
```

Or run directly from the repo root with options:

```bash
node server/server.js [--port 2222] [--host 0.0.0.0] [--max-players 8] [--data-dir DIR] [--spectate-delay-ms 0] [--replay-keep 500] [--http-port 8080]
```

On first run, an ed25519 SSH host key is generated at `server/data/host_ed25519` (gitignored). Keep this file between restarts so returning guests do not get SSH host-key-changed warnings.

## Invite friends

Guests only need a standard SSH client and a terminal at least **100x31** (the lobby warns if the window is smaller):

```bash
ssh -p 2222 <name>@<host>
```

The SSH username becomes the player's name (letters, digits, `_`, and `-`; max 12 characters; duplicate names get a number suffix).

## Play in a browser

`--http-port 8080` also serves a small web page at `http://<host>:8080/`. Browser players type a name, land in the same lobby and race the same seeds as everyone on SSH, with the same keys, chat, spectating and replays. Nothing to install and no outside services: the page, its scripts and its artwork all come from `server/web/`.

The map is drawn with 16x16 sprites; the button under the screen (**`Shift+Tab`** reaches it from the keyboard) switches to the plain terminal text and back at any time. Sprites are only another way to draw the screen: the server sends a browser nothing about a tile you have not seen or a robot that is out of sight, so neither view knows more than the other. The lobby's `g` and `o` choices apply to the text; sprites keep their own colors, apart from parts, ghosts, and highlighted tiles.

- **Browser players are guests.** A browser has no SSH key, so runs are not saved to a profile or the daily board.
- **The page is plain HTTP**, so a password typed into it can be read in transit. On anything but a trusted network, put the port behind an HTTPS reverse proxy that forwards WebSockets and the original `Host` header (the server refuses a WebSocket whose `Origin` does not match its `Host`), and use `--host` or a firewall to keep the plain port private. `--host` applies to both ports.

## Reaching it over the internet

By default the server binds to `0.0.0.0:2222` (reachable on your local network). To accept connections from outside your LAN, expose the port yourself via router port-forwarding or a VPN/tunnel such as Tailscale — the server does not configure port forwarding or tunnels on its own.

**Set `SCRAP_PASSWORD` whenever a port is reachable from the internet.**

## Password

Require a shared password by setting `SCRAP_PASSWORD`:

```bash
SCRAP_PASSWORD=your-secret npm start
```

When `SCRAP_PASSWORD` is set, an SSH key does **not** bypass the password: your SSH client presents its key first (to establish your ranked identity) and then prompts for the shared password.

## Options

| Flag / Env | Default | Description |
|---|---|---|
| `--port <n>` | `2222` | TCP port to listen on |
| `--host <addr>` | `0.0.0.0` | Address to bind |
| `--max-players <n>` | `8` | Maximum concurrent players |
| `--data-dir <dir>` | `server/data` | Directory for the SSH host key (`host_ed25519`), player profiles (`profiles.json`), daily boards (`daily/`), race history (`races.jsonl`), and replays (`replays/`) |
| `--spectate-delay-ms <n>` | `0` | Spectator screen delay in milliseconds (`0`–`60000`): spectators see only frames older than the delay so a spectator on voice chat cannot scout same-seed floors ahead in real time. Frames are buffered per racer from race start, so starting to watch or switching racers mid-race immediately shows that racer's screen as it was `n` ms ago; the screen is blank only during the first `n` ms of a race, before any frame is old enough. Only frames that differ from the previous one are kept, so buffering uses at most roughly 6 KB per frame at up to 20 fps per racer, or 12 KB with `--http-port` (up to about 7 or 15 MB per racer at the `60000` ms maximum while the racer acts constantly), and is freed when the racer finishes. The spectator bar's depth and the lobby's live standings are not delayed. |
| `--replay-keep <n>` | `500` | Replay files kept under `replays/` (`0`–`10000`); the oldest are deleted, and `0` turns replays off |
| `--http-port <n>` | _(off)_ | Also serve the browser client on this port |
| `SCRAP_PASSWORD` | _(none)_ | Shared password required to join, over SSH or in the browser |

## Lobby & controls

- **`Enter` or `Space`** — toggle ready / not ready
- **`d`** — toggle the next race (room-wide) between today's shared daily seed and a random seed; clears rematch and restarts an active countdown so everyone sees the change
- **`r`** — once a race has finished since server start, toggle a room-wide rematch on the last race's seed (press **`r`** again for a random seed); clears daily, restarts an active countdown, and is never ranked on the daily board even if the last race was a daily
- **`c`** — type a room-wide custom seed for the next race (1–4 hex digits; **`Enter`** sets it, **`Enter`** on an empty entry returns to a random seed, **`Esc`** cancels and keeps any seed already set); clears daily and rematch (pressing **`d`** or **`r`** clears it), restarts an active countdown, and is never ranked on the daily board
- **`p`** — toggle a room-wide sprint: the next race starts at Depth 5 instead of Depth 10 with the same starting parts (combinable with rematch or a custom seed); clears daily (pressing **`d`** clears sprint), restarts an active countdown, is never ranked on the daily board, and counts toward a player's total races and wins in their profile without updating best depth or fastest win
- **`v`** — open the race setup vote (not during a race). **`1`–`4`** vote for the starting chassis everyone gets: Standard Frame, Zipper Core, Anvil Rig, or Bare Core. **`5`–`9`** vote for a rule: glass core (core integrity 20), half loot, no recycling, 2x alarm, or wheels (everyone starts on Caster Wheels). The same key again clears a vote; **`v`**, **`Enter`**, or **`Esc`** returns to the lobby. The chassis with the most votes wins (a tie or no votes picks Standard Frame); a rule is on with more than half of the voters. Once someone is ready, only ready players count. The outcome shows in the lobby and restarts an active countdown when it changes. Votes carry over to the next race, but the daily race ignores them. A race with a non-standard chassis or any rule counts toward total races and wins without updating best depth or fastest win
- **`s`** — during a race, players not in the current race (late joiners, plus racers who finished, died, or gave up) can spectate any racer still in the race (requires at least a **100x31** window)
- **`Tab`** — cycle your own view: lobby → daily board & your record → last-race chronicle → replays → lobby
- **`t`** — type a chat line to everyone in the lobby (**`Enter`** sends, **`Esc`** cancels; up to 60 printable ASCII characters, capped at 3 lines per 5 seconds per player, with the last 5 lines shown)
- **`1`–`4`** — send one of four preset quick taunts to the lobby chat (lobby view only, sharing the same rate limit; unavailable while racing or spectating)
- **`m`** — cycle your movement keys for this session (lobby view only; not saved to your profile, and `m` types normally in chat): vi (default) → WASD → numpad. The server translates keys as the game reads them, leaving the game itself unchanged, so vi-keys and arrow keys keep working in every scheme (the in-game `?` help still lists vi keys). **WASD** moves with `w a s d` and `q e z c`, runs with Shift+`W A S D` (diagonal runs stay on `Y U B N`), and moves displaced map commands to `i` (equip), `v` (use service bay), `p` (hold fire), `Z` (rest), and `C` (close door), while `Q` still quits. **Numpad** moves with `1`–`9` (`5` waits) in map, look, and close-door modes, while menus still take digits as typed (uses NumLock digits; application-keypad escape sequences are not translated).
- **`g`** — cycle the symbols your own terminal gets, for this session: CP437 (box-drawing walls, the default) → ASCII (7-bit only, walls are `#`, for fonts or clients that garble the box drawing) → Unicode (CP437 with a few symbols swapped for clearer ones). Every map symbol stays distinct in each pack
- **`o`** — cycle your own colors, for this session: default → high contrast (black background, every text color at least 7:1 against it) → colorblind (colors that stay apart with red-green color blindness). Both choices appear next to your name and in a sample of map symbols, apply to the lobby, your races, and anything you spectate or replay, and change nothing in the game or for anyone else
- **`q` or `Ctrl-C`** — disconnect from the lobby
- When every player in the lobby is ready, a 3-second countdown starts and all ready players launch together. The terminal bell rings once on each second of the countdown and again when the race starts.
- If 2 or more players are ready but not everyone is, a 30-second wait starts; when it ends, the race starts immediately with only the ready players while not-ready players stay in the lobby and watch. If everyone becomes ready, the 3-second countdown takes over; if fewer than 2 remain ready, the wait is cancelled and restarts from 30 seconds the next time 2 or more are ready (a lone ready player still waits for everyone).
- Players who connect mid-race wait in the lobby with live standings and join the next race.
- In-game **`Ctrl-C`** forfeits the run and returns to the lobby. Reaching the Surface or being destroyed shows the normal end screen; press `l`/`L` to toggle the final loadout, or any other key to return to the lobby.

### Replays

Every racer's run is saved when the race ends, however it ended (unless the game itself crashed or the run was too long to record). The **replays** view (**`Tab`** from the lobby) lists them, newest first:

- **`1`–`9`** — watch that run from the start (needs a **100x31** window); **`n`** / **`p`** turn the page
- **`Space`** — pause / resume; **`1`**, **`2`**, **`4`** — playback speed
- **`b` or `Esc`** — back to the list; **`q` or `Ctrl-C`** — disconnect

You see the racer's whole screen, drawn with your own symbols and colors. If you are ready and your race starts, the replay closes and the race begins (row 31 counts down). A run on the seed being raced cannot be opened until that race is over. Runs from another version of the game are kept but not listed, because their recorded keystrokes would play out differently.

A replay holds no video: only the seed, the race setup, and which key the game read on each frame (`tools/lib/replay.js` describes the file). The game does the rest exactly as it did in the race, so anyone with the same version can verify a replay:

```bash
node tools/lccgame.js replay server/data/replays/*.json     # same stats, path and memory? --track prints the path
```

### Spectator controls

- **`Tab` or `]`** — next live racer
- **`[`** — previous live racer
- **`b` or `Esc`** — back to the lobby
- **`q` or `Ctrl-C`** — disconnect from the server

Spectating never holds up the current race: a race ends when every racer is done, regardless of spectators, and pressing **`Enter`** or **`Space`** while spectating does not ready you up. Once the race ends, former spectators are ordinary lobby members again and must ready up before the all-ready 3-second countdown can start (the 30-second auto-start when 2 or more players are ready still starts without them). Spectators can only watch racers still racing (finished racers sitting on their end screen are not watchable): when the watched racer is destroyed, reaches the Surface, gives up, or disconnects, spectators switch automatically to the next racer still racing, and return to the lobby when no racer is still racing, when the race ends, or if their terminal shrinks below **100x31**.

## How races & ranking work

Every racer runs their own copy of SCRAPCORE with the same seed: identical starting parts, floor layouts, robots, and loot on every depth (Depth 10 up to Depth 1 and the Surface). Row 31 beneath the game shows a 100-column `RIVALS` bar: your place out of all racers (lobby standings order below; start ties follow it so someone shows `1st`) and each rival's depth and core HP (or `SURFACED`, `X`, or `OUT`), never cutting statuses. The server polls every 250 ms and tracks events from race start (so pre-first-poll quits, disconnects, and crashes still show), appending a 4-second ticker for rivals' climbs and finishes (never your own), e.g. `[bob reached D9]` or `[cat quit at D10]`; the Surface shows only as `[bob surfaced!]`, never a climb, and the latest event wins (same-poll events sort by when they happened: climbs by the game's floor-split time, finishes by finish time). Ticker fit is judged against the place-only head (`2nd/3`): full if names keep at least 4 chars (or their full length if shorter), else short (`[bob ->D9]`, `[cat QUIT]`), else omitted. `2nd/3 | RIVALS` is used only when it costs rival names no chars over place-only, so while a ticker shows, names may shrink (down to 4) and the head may drop to place-only, both returning when it expires. At 100 columns with 5-char names after a rival climbs, 2–5 racers show `| RIVALS` + full ticker, 6 show place-only + full ticker (4-char names), and 7–8 show place-only with no ticker. The spectator bar is unchanged.

Standings rank racers in order:

1. Reached the Surface first (earliest finish wins)
2. Shallowest depth reached
3. Still racing (beats eliminated/forfeited players at the same depth)
4. More kills
5. Fewer turns

After a race finishes, the lobby shows a results table for the last race with each racer's place, name, how the run ended, race time to the tenth of a second, kills, turns, and salvaged, lost, and recycled part counts. All race times — finish times and floor splits alike — are measured from one shared race start on a single monotonic clock, so times are directly comparable across racers. Press **`Tab`** twice from the lobby to view the **last-race chronicle**: each racer's floor splits, final loadout, cause of destruction, and part counts (kept in memory until the next race or server restart).

### Live rival ghosts

During a race, each racer's screen shows every other racer still racing on the same depth as a dim gray `@`. Ghosts use each rival's latest drawn frame (about 20 times a second while racing) and redraw on your next frame — typically about one frame (~50 ms) behind, with no deliberate delay (unlike the spectator delay). Ghosts appear only during normal map play on bare tiles you have already seen on that floor: they never reveal unexplored areas, never cover your own `@`, robots, items, cursors, or the depth banner (multiple rivals on one tile show as one `@`), and are hidden while any menu, overlay, prompt, look/target mode, or the end screen is open. They are also not drawn while your terminal is smaller than the **100x30** game screen, since a smaller terminal pushes off-screen cells onto its edge where a ghost could cover your own `@`. Rivals disappear on your next frame once they are destroyed, reach the Surface, give up, or disconnect. Ghosts are always on in races (no host flag or player toggle), drawn by the server over the game's frame without changing the game itself; spectators see the racer's plain screen without ghosts.

### Your best run

On a seed you have climbed before (a rematch, the daily seed, or a custom seed), a second ghost shows your own best earlier run: a dim magenta `@` standing where you stood at the same moment of that race. It follows the rules above (seen, bare tiles on your depth and deck, never over a rival) and disappears after that run ended. Row 31 shows the split time after your place: `PB -0:05` is five seconds ahead at the last floor you reached, `PB +0:12` twelve behind, and it keeps ticking up once you pass the time your best run reached the next floor. `PB beaten` means you are past the last floor that run reached. With many rivals the split makes way for rival events and names.

Best runs come from the saved replays, so they need the same game version, starting depth, chassis, and rules, a run that climbed at least one floor, and a replay that has not been deleted yet. A player with an SSH key keeps them between visits; a guest's runs count only until they disconnect. "Best" follows the daily board order.

## Daily seed, profiles & guest play

- **Daily seed**: Derived from a hash of the UTC date (`YYYY-MM-DD`), so every server shares the same daily seed all day. Press **`d`** in the lobby to switch the room to the daily seed before starting.
- **Daily board**: Keeps each ranked player's **best** run of the day (repeat attempts are allowed). Entries are ordered by:
  1. Reached the Surface first (fastest time)
  2. Shallowest depth reached
  3. Runs that ended in play (destroyed) over forfeits (`Ctrl-C`), disconnects, and crashes at the same depth — so a later instant forfeit never replaces a real run
  4. Faster time
  5. Fewer turns
  Boards are scoped per game build, so a new build starts a fresh board.
- **Ranked play (SSH key)**: Running `ssh -p 2222 <name>@<host>` offers your default SSH key automatically if you have one. After verifying your key's signature, the server tracks your persistent record across all races (total races, best depth, wins, and fastest win — both requiring 1st place on the Surface) and ranks your daily-seed runs (not **`r`** rematches) on the daily board. If one key is connected in multiple seats of the same race, its profile counts the race once (its better-placed run) and the daily board keeps its better run by board order. Keys the server cannot read (e.g. FIDO/security keys `sk-*` or OpenSSH certificates) are skipped, so those players still connect — as guests unless they also have a regular key.
- **Guest play (no key)**: Players without an SSH key — or anyone opting out with `ssh -p 2222 -o PubkeyAuthentication=no <name>@<host>` — join and race normally (including on the daily seed), but are never saved to a profile or the daily board. To let SSH clients offer their keys, the server does not accept SSH `none` auth and instead admits keyless guests via `keyboard-interactive` auth with no prompt (or the password prompt when `SCRAP_PASSWORD` is set). Normal interactive `ssh` handles this transparently, but a keyless `ssh -o BatchMode=yes` (which disables `keyboard-interactive`) — or any client without `keyboard-interactive` support — is refused.

## Saved data & privacy

Everything persisted lives under `--data-dir` (default `server/data`). Profiles and daily boards are written atomically via temp file + rename; the race history is append-only (one write per race, never rewritten across restarts):

- `host_ed25519` — SSH server host key
- `profiles.json` — player records keyed by SSH public-key fingerprint
- `daily/<date>_<buildId>_<seed>.json` — daily leaderboards
- `replays/<time>-<place>-<handle>.json` — one replay per racer per race, guests too (mode `0600`, usually under 50 KB), oldest deleted beyond `--replay-keep`
- `races.jsonl` — race history in JSON Lines format (created with mode `0600`; an existing file keeps its permissions), one line appended per finished race; includes every racer (guests too) by display handle only

Each `races.jsonl` line has `at` (ISO-8601 UTC time the race ended and the room returned to the lobby after every racer is done and their end screens closed — up to ~20 s after the last finish, so a race finished just before UTC midnight can carry the next day's date), `build` (12-char game build ID), `seed` (16-bit race seed), `mode` (`"random"`, `"daily"`, `"rematch"`, or `"custom"`), optional `sprint` (start depth, present only on sprint races), optional `chassis` (name, when not Standard Frame), optional `rules` (names of the active rule modifiers), and `racers` in place order (the race standings: Surface finishers by time first, then shallowest depth, etc.) — each with `place`, `handle`, `outcome` (`won`, `dead`, `quit`, `left`, or `crashed`), `best` (shallowest depth reached; `0` = Surface), `ms` (race time in ms), `turns`, `kills`, and `ranked` (`true` if joined with a verified SSH key):

```json
{"at":"2026-11-25T12:00:00.000Z","build":"3f9a1c0b2e47","seed":7,"mode":"random","racers":[{"place":1,"handle":"ann","outcome":"won","best":0,"ms":81234,"turns":412,"kills":9,"ranked":true},{"place":2,"handle":"bob","outcome":"quit","best":10,"ms":3021,"turns":12,"kills":0,"ranked":false}]}
```

If appending fails, the server logs `[versus] could not log the race: <reason>` to stderr and ends the race normally; profiles and daily boards are saved independently. If a previous append was cut off mid-line (e.g., disk full or a crash), the next append first ends that broken line with a newline so the new race still gets its own valid line (the broken fragment stays and is not valid JSON).

**Privacy:** Only SSH public-key fingerprints (`SHA256:...`) and display handles are stored — never SSH keys themselves, passwords, or IP addresses. `races.jsonl` stores display handles only (no fingerprints); replays store the handle and, for ranked players, a one-way hash of the fingerprint.

## Isolation (what guests can and cannot do)

This server is its own SSH implementation using `ssh2`, not a system login shell:

- **Allowed:** lobby input and keystrokes sent to the player's emulated SCRAPCORE instance.
- **Denied:** no OS shell, `exec`, `sftp`, X11, agent forwarding, or TCP/local port forwarding. All non-game SSH requests are rejected.
- **Browser client (`--http-port`):** five fixed files and one WebSocket at `/ws`, which takes a name, the password, keystrokes (at most 4 KB per message), and the sprite switch. Anything else is refused.

## Tests

```bash
cd server && npm test
```
