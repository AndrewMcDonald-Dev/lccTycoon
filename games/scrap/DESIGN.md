# SCRAPCORE — design

Owner: architect. The orchestrator approves changes; modules follow it. SCRAPCORE is an
**original** turn-based roguelike in the robot-salvage style. Its name, part names, robot
names, layout, art and text are our own. Don't copy names, factions, parts, UI or text
from any existing game.

## Viability (why this scope)

| Constraint (LCC+ on lccjs) | Consequence for the design |
|---|---|
| 16-bit words, 64K-word address space (code + data + stack) | One 64x24 floor in memory at a time, fixed pools (24 enemies, 32 floor items), budget 52K words |
| 8 registers (5 scratch), 16-bit `mul/div` | Power-of-two records, table-driven parts and robots, small integers everywhere (hp ≤ 70, time in TU ≤ 16K, rebased) |
| ~100M instr/s fast player (~5M/s upstream) | Turn-based: idle frames only draw. One BFS (1536 tiles) + one FOV + AI per player action, target ≤ 500K instructions per action frame |
| 100x30 cells, 16 colors, CP437 | Whole floor visible at once (64x24 viewport = map, no scrolling), 36-column side panel, 5-row message log |
| Keyboard only | vi-keys + arrows, single-key commands, number keys for menus |
| No file I/O | No save games (permadeath fits the genre anyway) |
| Single assembly unit | Modules via `.include`, per-module label prefixes, far references handled by the build |

Verdict: viable. Procedural floors, FOV with memory, a time-unit scheduler, 33 parts and
9 robot types fit well inside the budget. Out of reach for v1: heat, hacking, factions,
allies, saving. Estimate 5–8K lines of assembly, 11 work packages + QA, 5 waves.

## Pitch

You are a salvaged robot core waking up at depth 10 of a buried machine complex. Climb
to the surface: take the `<` on depth 1 to win. You **are** your parts. Destroyed
robots drop parts. Attach them to your slots to change how you move, fight and survive.
Incoming hits strike your attached parts first, so they act as your armor and hit points
and get shot off. The core takes the hit only sometimes, more often as you lose parts.
You keep losing and rebuilding your body. The decisions that matter: what to carry, when
to fight and when to sneak past, and which part to swap in.

## Scope

- In: title screen; procedurally generated floors (rooms + corridors, doors, stairs),
  10 depths; FOV radius ~8 with remembered tiles and seen floor parts; time-unit scheduler (propulsion sets
  your speed); 8 slots (2 propulsion, 1 power, 3 weapon, 2 utility) + 4 inventory; 26
  parts in 3 tiers; energy (power regen, weapons cost energy); ranged fire mode with
  target cycling, bump melee; damage spread over parts and the core; 9 robot types with
  simple AI (wander, hunt, keep distance, turret, flee, sapper); drops; message log; death and
  win screens with score; help overlay.
- Out (v1): save/load, heat, hacking, factions, allies, part mass/carry limits, item
  stacking, more than one item per tile, sound beyond optional beeps.

## Screen layout (100x30)

```
cols 0-63                                                         cols 64-99
+----------------------------------------------------------------+------------------------------------+
| VIEWPORT rows 0-23 = the whole 64x24 floor (tile x,y = cell y,x)| 0  SCRAPCORE  Depth 10  Turn 123   |
|                                                                | 1  Core   ██████████ 40/40         |
|   #########                                                    | 2  Energy ██████░░░░ 12/20 +3/t    |
|   #·····@·+········                                            | 3  Move 100  Sight 8  Score Kills 3|
|   #··/····#                         (unknown = blank,          | 4  -- Loadout -- Alarm 243 ████░ 7t|
|   #···r···#                          remembered = A_MEMORY,    | 5  P Stub Legs    ████████ 20      |
|   ####+####                          visible = palette)        | 6  P Stub Legs    ████████ 20      |
|                                                                | 7  E Cell Pack    ███████░ 13      |
|                                                                | 8  W Rivet Gun    ████████ 12      |
|                                                                | 9  W Spark Prod   ██████░░ 11      |
|                                                                | 10 W -                             |
|                                                                | 11 U -                             |
|                                                                | 12 U -                             |
|                                                                | 13 -- Carried --  Stairs NE 12     |
|                                                                | 14 1 W Pulse Rifle  4-7 r8 e4   14/18 |
|                                                                | 15 2 -   (16: 3 -, 17: 4 -)        |
|                                                                | 18 -- Target --                    |
|                                                                | 19 Rifler       Hunting Acts in 40 |
|                                                                | 20 ██████░░░░ 9/14  Spd 100 Dmg 2-5 R6|
|                                                                | 21 Hit 64%  Dist 5                 |
|                                                                | 22 1 hostile in view               |
|                                                                | 23 Here: Hex Armor [U a2]          |
+----------------------------------------------------------------+------------------------------------+
| rows 24-28 MESSAGES: 5 newest of a 16-slot ring, oldest at top, newest at row 28, colored per msg   |
| row 29 HELP: key help for the current st_mode (A_HELP, black on white)                              |
+-----------------------------------------------------------------------------------------------------+
```

*(The viewport mock shows `#` walls for brevity; actual walls draw as joined CP437 box-drawing glyphs per depth band — see "Depth bands, wall joins and accents" below.)*

Region rectangles are defines: `VIEW_*`, `PANEL_*`, `MSG_ROW/MSG_ROWS`, `HELP_ROW`, and the
panel rows `PR_*`. Row 2 (`PR_ENERGY`) appends `+<st_regen>/t` after the energy readout to show energy regained per turn (100 TU). Row 3 (`PR_STATS`) highlights the move cost in `A_BAD` with a trailing `!` (e.g. `Move 250!`) in place of the following space when no propulsion part is attached. Row 4 (`PR_LOAD_HDR`) shows the floor alarm to the right of `-- Loadout --` as `Alarm <pts> <5-cell bar> <turns>t` (`st_alarm` right-aligned in 3 columns and `ALARM_MAX - st_alarm` turns to the next reinforcement wave if nothing else raises it; `A_GOOD` up to half `ALARM_MAX`, `A_WARN` past half, `A_BAD` after the first reinforcement wave). Row 13 (`PR_INV_HDR`) shows the bearing to the `<` at the same
column once its tile is `FOV_KNOWN` (`A_STAIRS`): `Stairs NE 12` — 8 compass points (a letter
shows when its axis is more than half the other), Chebyshev moves — or `Stairs here` on it. Loadout rows: kind letter at panel col 1 (`P` propulsion, `E`
power, `W` weapon, `U` utility), name at col 3 (≤ 12 chars), integrity bar (width 8) at col 16,
number at col 25. Weapons whose `st_wpn_off` bit is set are dimmed (`A_DIM`) and tagged
`[HOLD]` (`A_WARN`) at col 28 in every mode; the braced slot (`st_brace_slot`) shows `[BRACE]` (`A_LABEL`) there instead, ahead of `[LOW]`/`[HOLD]`. Carried rows show digit `1`-`4`, kind letter,
name, compact key stat (weapon damage/range/energy per shot, e.g. `4-7 r8 e4`, `2-5 mel e0`,
or `1-3 r5 e3S` for stun; propulsion move cost; power regen; utility effect incl. `abs N`
and `drop +N%`), and `hp/max` at panel
col 30; `Here:` shows the floor part name with `[<kind> <stat>]`. In MODE_EQUIP/DROP/RECYCLE the
inventory rows show their digit highlighted `A_SELECT`; in MODE_REMOVE the loadout rows
show digits 1-8; in MODE_TOGGLE the weapon rows (slots 3-5) show digits 1-3 highlighted
`A_SELECT`. Target row 19 shows the robot's name, its state at panel col 13 (`Armed` in `A_BAD` > `Stunned` > `Fleeing` / `Hunting` / `Idle`), and `Acts in N` at panel col 21 (TU until its next action, `E_NEXT - st_ply_next`, clamped to 0). Target row 20 shows its HP bar and `hp/max`, followed at panel col 17 by `Spd S Dmg a-b Rn` (`No move` when `ET_SPEED` is 0; `No attack` when `ET_RANGE` is 0). Target row 21 shows `Hit NN%  Dist N` for the best active (non-held) in-range
weapon the player can afford; `Low energy  Dist N` (`A_WARN`) when active in-range ranged
weapons exist but none has enough energy; `Out of range  Dist N` when active ranged weapons
are too short; `Weapons held  Dist N` (`A_WARN`) when all ranged weapons are holding fire;
else `No ranged  Dist N`. In MODE_TARGET with a visible target, the viewport highlights the target with `A_TARGET_BG` (`BG_RED`) and tints every visible tile strictly between the player and target on the `fov_los` line (`fov_line`) with `A_FIRE_BG` (`BG_BLUE`, preserving glyph/fg); non-visible tiles stay untinted, existing backgrounds (strike zones, armed-Sapper blast rings, armed Sappers, stunned robots, elite robots) win, and the whole line uses one color because shots are never blocked by walls or robots. In MODE_LOOK the viewport highlights `(st_look_x, st_look_y)`
with `A_LOOK_BG` (preserving glyph/fg) and rows 18-21 switch header to `-- Look --` to
inspect what is under the cursor: a visible robot (same inspect rows and hit preview as Target),
else a floor item on a visible tile or a previously seen one on a remembered tile (name,
`[<kind> <stat>]  hp/max`, tile kind + distance),
else a known tile kind (`Floor`, `Wall`, `Closed door`, `Open door`, `Stairs up`, `Rubble`, `Explosive canister`,
plus `You (core)` on the player or `Remembered` off-LOS), else `Unexplored`. Panel row 22
is a status line showing the active auto-action (`Running...` / `Resting...` /
`Traveling...` / `Exploring... (any key stops)` in `A_LABEL`), or else the count of
visible hostile robots (`N hostile(s) in view` in `A_WARN`), or blank. While overclocked
and no auto-action runs, it starts with `[OVERCLOCK]` (`A_WARN`) and the hostile count follows it. MODE_HELP draws a
key list box over the viewport; MODE_HELP2 draws a second page in the same 58-wide box showing all 11 robot types (glyphs, colors, and names read from `act_types`) with trait notes, the elite green-background rule, and a legend of floor part, scrap, wreck, and tier 1–3 glyphs; `ren_note_seen` treats `MODE_HELP2` like `MODE_HELP` so items covered by the overlay are not marked seen. MODE_LOG draws a full 16-message history box over the
viewport oldest→newest in each message's stored `st_msg_attr` color. On reaching the
surface, the panel and win screen display `Surface` instead of `Depth 0`. Death and win
screens include a parts summary line (`Parts: picked up N, lost N, recycled N`) below the
score.

## Controls

Every key can be written in the harness key script (`tools/lib/keys.js`): letters as-is,
`<lt>` for `<`, `<tab>`, `<enter>`, `<esc>`, `<space>`, arrows `<up>` etc.

| Key (script token) | Mode | Action |
|---|---|---|
| `h j k l` | map | move/bump W S N E |
| `y u b n` | map | move/bump NW NE SW SE |
| `<up> <down> <left> <right>` | map | move/bump N S W E (arrives as 27 91 65..68) |
| `H J K L Y U B N` (`Shift+vi-key`) | map | run in direction (`AUTO_RUN`) until blocked, door, junction, item, hostile, message, or key |
| `.` or `<space>` | map | wait (TIME_WAIT) |
| `z` | map | rest (`AUTO_REST`) until energy full and repairs done (`Rest complete.`); stops on hostile, message, or key, and stops or refuses within `REST_WAVE_TURNS` of the next reinforcement wave (`st_alarm >= ALARM_MAX - REST_WAVE_TURNS`) |
| `o` | map | auto-explore (`AUTO_EXPLORE`) toward nearest unexplored tile. Any automatic action stopped by a visible hostile without its own sighting message posts `Hostile in view.`; run/travel/explore/goto stopped by `AUTO_MAX_STEPS` post `Auto-move step limit reached.` |
| `t` | map | auto-travel (`AUTO_TRAVEL`) toward known `<` stairs |
| `c` (then direction) | map (→ close) | close the only adjacent open door (8-way) at once (`TIME_CLOSE`); with 0 or 2+ adjacent open doors, prompt for a direction (`MODE_CLOSE`). Note: with one open door, a following direction key acts as a normal move |
| `g` | map | pick up the part on your tile into the inventory |
| `G` | map | toggle auto-pickup (`st_autopick`; free action, off by default, kept across games in a session). When on, stepping onto a part picks it up if a carried slot is free (same rules, message, and `TIME_PICKUP` cost as `g`; stops runs/travel/explore like other item messages); when all 4 slots are full, leaves it and posts `You see <part>.` |
| `O` | map | toggle overclock (`st_overclock`, no time). On costs OC_ON_COST 4 energy (refused below it, `Not enough energy.`); off is free. While on: every player weapon hit deals +OC_DMG_BONUS 2, each turn costs upkeep, part wear and alarm (see `prt_tick`), `@` turns bright yellow (`A_PLAYER_OC`) and the status line shows `[OVERCLOCK]`. `z` refuses to rest while on. A new floor switches it off |
| `T` | map | toggle the threat overlay (`st_threat_on`; free action, off by default, kept across games in a session). When on, every visible walkable tile within a visible robot's attack range (`min(ET_RANGE, ET_SIGHT)` Chebyshev) and line of sight (`fov_los`) gets a magenta background, including `@`. Walls and closed doors block LOS; robots do not; non-attacking robots (Tinker), spoofed Watchers and unseen robots add nothing. Guardian strike zones and Sapper blasts still draw on top in red. |
| `e` then `1`-`4` or `0` | map → equip | attach that carried part (`1`-`4`) or the part underfoot (`0`, `TIME_SWAP`, no free carried slot needed; swaps if its slots are full, placing a replaced part into a free carried slot or back onto the floor tile; ignored with nothing underfoot) |
| `e`, `0`-`4`, then slot `1`-`8` | equip → equip slot | when all slots of that kind are full (2+ slots), pick which numbered slot to replace; other keys are ignored, `Esc` cancels |
| `r` then `1`-`8` | map → remove | detach that slot into the inventory |
| `p` then `1`-`8` | map → brace | brace that occupied slot (`MODE_BRACE`, `TIME_BRACE`, `BRACE_COST` 4 energy): the next hit the Barrier does not fully absorb lands on it (armor applies), then the brace is spent. Empty slot or low energy: refused, no time. Detaching or replacing the part, or a new floor, clears it |
| `x` then `1`-`4` | map → drop | drop that inventory part on the floor |
| `R` then `1`-`4` or `0` | map → recycle | scrap that carried part (`1`-`4`) or the part underfoot (`0`, no free carried slot needed; ignored with nothing underfoot) to restore core integrity (`TIME_RECYCLE`) |
| `a` then `1`-`8`, `1`-`4` | map → bay slot → bay part | at a service bay, sacrifice a carried part to repair a damaged attached part (`TIME_BAY`) |
| `w` then `1`-`3` | map → toggle | toggle hold-fire (`st_wpn_off`) on weapon slot 3-5 (held weapons do not fire or swing) |
| `f` | map → target | targeting: reuses current target if still visible, else nearest visible hostile (Tinkers only if no hostiles visible) |
| `F` | map | quick-fire at once at the last / nearest visible target |
| `<tab>` or `]` / `[` | target | next / previous visible robot |
| `f` or `<enter>` | target | fire every active (non-held) ranged weapon that reaches and has energy |
| `<esc>` | target | cancel targeting back to map mode and restore previous target (`st_target`) |
| `;` | map → look | enter look mode (`st_look_x/y`): starts on current target if still visible, else nearest visible robot, else player |
| `hjkl/yubn/arrows` (`Shift+vi-key` ×8) | look | move look cursor (Shift jumps 8 tiles) |
| `<tab>` or `]` / `[` | look | jump look cursor between visible robots |
| `f` or `<enter>` | look | target the visible robot under the cursor (enters target mode) |
| `t` | look | auto-travel (`AUTO_GOTO`) to the cursor tile (exits look mode) |
| (on a robot) | look | highlight that robot's sight cone—every visible walkable tile within `ET_SIGHT` with line of sight (`fov_los`)—with a blue background. When the threat overlay is also on, attack-range tiles stay magenta so both radii show in two shades. |
| `<esc>` or `;` | look | exit look mode back to map mode |
| `m` | map → log | message history overlay (all 16 ring messages); any key closes |
| `<esc>` | any menu | cancel back to map mode |
| `<lt>` | map | take the stairs up (on a `<` tile) |
| `?` | map → help | help overlay page 1 (controls); `?` opens page 2, any other key closes |
| `?` | help → help2 | second help page (robot and part legend, `MODE_HELP2`); `?` opens page 3 (part modifiers and floor systems, `MODE_HELP3`), any other key closes (no game time passes) |
| `Q` then `y`/`Y` | map → quit | quit; any other key cancels |
| `1`-`4` / any other key / `Q` | title | pick a chassis / start / quit |
| any key / `Q` | end screen | play again / quit |
| `l` / `L` | end screen | toggle between the run summary and the final loadout |

Esc vs arrows: on 27 the player module reads the next byte with `nbain`. 0 means Esc,
91 means an arrow (one more byte). Any other byte means Esc followed by that key: it is
kept in a one-word pushback cell (`ply_pushback`) that `ply_handle` consumes before the
next `nbain`, so Esc + a key in the same frame loses nothing. Lowercase `q` does nothing, so you can't quit by
accident.

## Data model

All shared constants are in `src/defs.ap` and all shared state is in `src/state.ap`.
Static tables belong to their module: the part catalog is `prt_catalog` in parts.ap and
the robot types are `act_types` in actors.ap.

- **Map** `st_map: .zero MAP_SIZE` (64x24 = 1536 words), index `(y<<6)|x`, one T_* kind
  per word (read without a mask). Kinds: 0 T_ROCK (undug, blocks; `░` once seen), 1 T_FLOOR, 2 T_WALL,
  3 T_DOOR (closed: walkable, opaque; opens when entered, or smashed to T_RUBBLE by pure treads), 4 T_DOOR_OPEN, 5 T_STAIRS `<`,
  6 T_RUBBLE (walkable, see-through; slows legs/wheels, crushed to T_FLOOR by pure treads, left behind by blasts and smashed doors), 7 T_FIXTURE (`st_fixtures`), 8 T_CANISTER (solid, see-through; bright-red `Θ`, `RK_CANISTER` = 30; detonates when hit by ranged fire or a blast), 9-18 hazards and power-circuit tiles ("Floor hazards", "Power circuit"). A kind is walkable iff `kind & 5` is not 0. Written only by dungeon (`dun_set`).
- **FOV** `st_fov: .zero MAP_SIZE`, bits FOV_VISIBLE 1, FOV_KNOWN 2. Written only by fov.
- **Render map** `st_rmap: .zero MAP_SIZE`, placed immediately after `st_fov` (`st_rmap == st_fov + MAP_SIZE`; `render.ap` reads it at that fixed offset and `tests/unit/tile_kinds` asserts the layout). One `RK_*` render kind per tile: `0..7` = `T_*` kind, `RK_WALL0` (8) + 4-bit join mask for `T_WALL`, `RK_ACCENT_A` (24) / `RK_ACCENT_B` (25) for floor accents, `RK_FIX_SPENT` (26) for a `T_FIXTURE` with 0 `F_CHARGES`, `RK_BRK_A` / `RK_BRK_B` (34 / 35) for the power breaker, `RK_TERM` / `RK_TERM_OFF` (32 / 33) for terminals, `kind + RK_HAZ` (36-45) for kinds 9-18, `RK_COUNT` = 64. Written only by dungeon: `dun_rk_all` at the end of `dun_generate`, and refreshed by `dun_set` (only the changed tile when wall-joinability did not change, e.g. door open/close; otherwise the tile plus every wall in the surrounding 3×3). The browser client draws a sprite per render kind: give a new one a drawing in `server/web/sprites.js` (`server/test/web.test.js` checks).
- **Rooms** `st_rooms` MAX_ROOMS 12 × ROOM_SIZE 4: RM_X, RM_Y (interior top-left), RM_W,
  RM_H; `st_room_count`, `st_start_room`; `st_stairs_x/y`.
- **Loadout** `st_slots` NUM_SLOTS 8 × SLOT_SIZE 4: S_PART (id, 0 = empty), S_HP, S_MOD (modifier word), 1 spare
  (integrity). Slots 0-1 propulsion, 2 power, 3-5 weapon, 6-7 utility. **Inventory**
  `st_inv` NUM_INV 4 × `SLOT_SIZE` 4, same layout. Written only by parts.
- **Part catalog** (static, parts.ap) PART_COUNT 33 × PART_SIZE 16: P_KIND, P_NAME
  (string address), P_CELL (glyph|fg), P_MAXHP, P_TIER, P_COVER, then kind stats in
  P_S0..P_S5 plus P_W_FX, P_HEAT and P_COOL. Weapon: P_W_DMIN, P_W_DMAX, P_W_RANGE, P_W_ENERGY, P_W_ACC,
  P_W_MELEE, P_W_FX (`WFX_*`). Propulsion: P_M_COST, P_M_EVADE, P_M_TYPE. Power:
  P_E_REGEN, P_E_CAP. Utility: P_U_TYPE, P_U_VALUE.
- **Robot types** (static, actors.ap) ETYPE_COUNT 9 × ETYPE_SIZE 16: ET_NAME, ET_CELL,
  ET_HP, ET_SPEED, ET_ATK_TIME, ET_DMIN, ET_DMAX, ET_RANGE, ET_ACC, ET_AI, ET_DLO,
  ET_DHI, ET_DROP (address of `count, id, id, ...`), ET_DROP_PCT, ET_SIGHT, ET_WEIGHT.
- **Enemies** `st_enemies` MAX_ENEMIES 24 × ENEMY_SIZE 16: E_TYPE (0 = free), E_X,
  E_Y, E_HP, E_NEXT (next-act time), E_STATE (ES_IDLE/HUNT/FLEE), E_TX, E_TY,
  E_ALERT, E_FLAGS (EF_SEEN/EF_ARMED/EF_BLOWN/EF_STUNNED/EF_REINF/EF_ALARMED/EF_ELITE/EF_SPOOF), 10-13 guardian state, E_SPOOF, 1 spare. Written by actors. Combat writes
  E_HP and frees records through `act_kill`.
- **Floor items** `st_items` MAX_ITEMS 32 × ITEM_SIZE 8: I_PART (0 = free), I_X, I_Y, I_MOD,
  I_HP. One item per tile. Written by items.
- **Player** `st_px/st_py`, `st_ply_next` (TU), `st_core_hp` (0..CORE_MAX 40),
  `st_energy` (0..st_energy_max), regen/repair accumulators.
- **Derived stats** (written only by `prt_recalc`): `st_move_cost`, `st_regen`,
  `st_energy_max`, `st_sight`, `st_acc_bonus`, `st_evade`, `st_repair_turns`, `st_mtype`
  (shared `MT_*` of all attached propulsion, or 0 if none/mixed), plus v2 `st_shield` and
  `st_salvage`.
- **Game** `st_game_state` (GAME_TITLE/PLAY/DEAD/WON), `st_mode` (MODE_MAP..MODE_EQUIP_SLOT,
  incl. MODE_LOOK/LOG/TOGGLE/CLOSE/RECYCLE/BAY_SLOT/BAY_PART/DECK/EQUIP_SLOT; `st_eq_inv` is the carried entry being placed in MODE_EQUIP_SLOT), `st_depth` (10..1), `st_depth_best`, `st_turn`
  (player actions), `st_time` (scheduler clock, TU), `st_kills`, `st_target` (enemy index
  or -1), `st_climb`, `st_death_cause` (EN_*), `st_seed`, `st_frame`.
- **QoL controls** `st_auto` (AUTO_NONE/RUN/REST/TRAVEL/EXPLORE/GOTO), `st_auto_dx/dy`,
  `st_auto_steps`, `st_look_x/y` (MODE_LOOK cursor), `st_wpn_off` (bit i set = loadout
  slot i holds fire, weapon slots 3-5). Written by player (`st_wpn_off` bit cleared when
  a slot gets a new part or is emptied by remove) and, for `st_wpn_off`, by parts
  (clears the bit when that part is destroyed). Read by combat, ui, render.
- **v2 state** (appended to `src/state.ap`): floor alarm `st_alarm` (written by actors and
  combat — `cbt_blast` adds `ALARM_BLAST`), `st_alarm_acc`, `st_alarm_waves` (written by
  actors; all three reset per floor in `act_spawn_floor`); barrier
  & salvage `st_shield`, `st_salvage` (written by `prt_recalc`) and `st_absorbed`
  (last barrier absorption in `prt_damage`, written by parts); run summary counters
  `st_stat_salvaged` (pickup actions, written by player), `st_stat_lost` and `st_stat_recycled`
  (written by parts), all three zeroed in `main_new_game`.
- **Fixtures** (appended) `st_fixtures` MAX_FIXTURES 4 × FIX_SIZE 4: F_X, F_Y, F_TYPE
  (`FX_NONE`/`FX_BAY`), F_CHARGES. Written by dungeon (`dun_generate`) and player
  (F_CHARGES); `st_bay_slot` written by player.
- **Special rooms** (appended) `st_specials` MAX_SPECIALS 2 × SPEC_SIZE 2: SP_KIND
  (`SK_*`), SP_ROOM (index into `st_rooms`). Written by dungeon (`dun_generate`); read
  by actors (guards and scavengers) and items (loot).
- **Messages** `st_msg_text` MSG_COUNT 16 × MSG_LEN 64 (copied, NUL-terminated, so a
  message can contain names and numbers), `st_msg_attr[16]`, `st_msg_head`. Written only
  by `ui_msg*`.
- **Display** `st_screen`: header (100, 30, 0, 0) plus `st_cells` (3000).

### Depth bands, wall joins and accents

- **Why a shadow map (`st_rmap`):** packing a wall join mask into `st_map` bits 4–7 would have required auditing ~10 `st_map` readers across `actors`, `fov`, `items` and `ui` that compare unmasked tile kinds. Keeping `st_rmap` separate preserves every `st_map` invariant and keeps `ren_slow4` branchless at the same per-tile cost.
- **Wall joining:** each `T_WALL` gets `RK_WALL0` (8) + 4-bit join mask (N=1, E=2, S=4, W=8). A neighbor joins if it is `T_WALL`, `T_DOOR` or `T_DOOR_OPEN`; off-map neighbors never join. Unjoined walls (mask 0, or `ren_tile_cell(T_WALL)`) draw `#`.
- **Parallel-run rule:** two side-by-side wall runs do not join each other — a horizontal run (E+W joined) drops its N or S join when that neighbor also has joinable tiles on both sides, and a vertical run (N+S joined) does the same for E or W — so double walls draw as two clean lines instead of rows of tees.
- **Floor accents:** `T_FLOOR` tiles get `RK_ACCENT_A` on hash value 0 and `RK_ACCENT_B` on value 1 of 32 from a pure squared hash of `(x, y, dun_depth)` — using the depth of the last `dun_generate` (`dun_depth`), not `st_depth`, and never the RNG — so shared-seed versus races see identical floors and RNG streams (unit-tested: `dun_rk_all` leaves `rand` output unchanged). Because the squared hash is non-uniform, accents appear on about 1 in 12 floors with A roughly twice as common as B (measured over the full 64×24 map: 76 A + 52 B = 128/1536 at depth 10, 82 A + 40 B = 122/1536 at depth 3).
- **Depth bands:** `render.ap` selects one of three 128-word tables from `st_depth` each frame (`BAND_SLAG_MIN` 8, `BAND_CONDUIT_MIN` 4), indexed by `(fov << 5) + render kind` (4 blocks of 32: unknown blank, visible, remembered in `A_MEMORY` blue, visible). Seen `T_ROCK` draws as light shade `░` (`G_LIGHT`, gray when visible, `A_MEMORY` blue when remembered; unknown tiles stay blank) — generated floors never place rock next to a walkable tile, so rock only shows through Sapper blast breaches. Remembered tiles stay `A_MEMORY` blue, stairs (`<` bright yellow) are shared across all bands, and unjoined walls draw `#`. Visible colors per band:

| Band | Depths | Walls | Floor | Doors | Rubble | Floor accents (A / B) |
|---|---|---|---|---|---|---|
| Slag Vaults | 10–8 | double-line yellow (`═║`) | `·` yellow | bright yellow | gray | red `∙` slag beads / gray `°` cinders |
| Conduit Works | 7–4 | single-line cyan (`─│`) | `·` gray | yellow | gray | white `:` grating / cyan `∙` cable studs |
| Intake Shafts | 3–1 | bright-white double-H / single-V (`═│`) | `·` white | bright cyan | green | gray `∙` grit / green `"` moss tufts |

- **Robot wrecks (`st_wrecks`):** `act_kill` records each destroyed robot's `(E_X, E_Y)` in a 16-entry ring (`MAX_WRECKS` = 16, oldest overwritten, cleared with the floor in `act_clear`). Rendered as a dark-red `%` (`GL_WRECK|A_WRECK`) only on visible plain `T_FLOOR` tiles, beneath items, robots, and the player; stairs, doors, rubble, fixtures, and remembered tiles are unaffected.
- **Cost & scope:** per-frame render cost is unchanged; the new-floor frame rises from ~82K to ~154K instructions (`dun_rk_all`), well inside the 500K per-frame target. `dun_set` refreshes only the changed tile (~100 instructions) unless the tile enters or leaves the joinable set {`T_WALL`, `T_DOOR`, `T_DOOR_OPEN`}, in which case it also refreshes every wall in its 3×3 (~1K instructions). That keeps wall joins current after door open/close, tread door-smashing, and Sapper blast breaches without extra work. The game always writes CP437 cells; the ASCII and Unicode glyph packs and the high-contrast and colorblind palettes are applied by the host when it turns cells into terminal output (`tools/lib/display.js` `GLYPH_PACKS` / `PALETTES`; `play --glyphs PACK --palette NAME`; lobby keys `g` and `o`), so they cost no words and cannot change game state.

## Part catalog

Tier 1 appears from depth 10, tier 2 from depth 7 (TIER2_DEPTH), tier 3 from depth 3
(TIER3_DEPTH). Floor glyph by kind: propulsion `=`, power `*`, weapon `/`, utility `&`, broken scrap `~` (gray).
Color by tier: white, bright cyan, bright magenta. Names are ≤ 12 chars.

| id | Name | Kind | Tier | HP | Cover | Stats |
|---|---|---|---|---|---|---|
| 1 | Stub Legs | prop (legs) | 1 | 20 | 3 | cost 100, evade 5 |
| 2 | Strut Legs | prop (legs) | 2 | 32 | 3 | cost 90, evade 8 |
| 3 | Caster Wheel | prop (wheels) | 1 | 12 | 2 | cost 70, evade 10 |
| 4 | Rim Wheels | prop (wheels) | 2 | 18 | 2 | cost 60, evade 12 |
| 5 | Grip Treads | prop (treads) | 1 | 45 | 5 | cost 140, evade 0 |
| 6 | Siege Treads | prop (treads) | 3 | 70 | 6 | cost 130, evade 0 |
| 7 | Lift Fan | prop (hover) | 2 | 10 | 1 | cost 50, evade 15 |
| 8 | Grav Skimmer | prop (hover) | 3 | 16 | 1 | cost 40, evade 20 |
| 9 | Cell Pack | power | 1 | 15 | 2 | regen 2, cap +20 |
| 10 | Arc Battery | power | 2 | 22 | 2 | regen 3, cap +35 |
| 11 | Fusion Knot | power | 3 | 30 | 3 | regen 5, cap +50 |
| 12 | Spark Prod | weapon melee | 1 | 15 | 3 | 2-5, range 1, energy 0, acc 80 |
| 13 | Rivet Gun | weapon | 1 | 12 | 3 | 2-4, range 7, energy 2, acc 70 |
| 14 | Scatter Tube | weapon | 1 | 14 | 3 | 1-6, range 4, energy 3, acc 75 |
| 15 | Pulse Rifle | weapon | 2 | 18 | 3 | 4-7, range 8, energy 4, acc 70 |
| 16 | Cutter Arm | weapon melee | 2 | 25 | 4 | 5-9, range 1, energy 1, acc 80 |
| 17 | Coil Lance | weapon | 3 | 22 | 3 | 7-12, range 9, energy 7, acc 65 |
| 18 | Ram Hammer | weapon melee | 3 | 35 | 4 | 8-14, range 1, energy 2, acc 75 |
| 19 | Scrap Plate | utility armor | 1 | 30 | 6 | -1 damage to itself |
| 20 | Hex Armor | utility armor | 2 | 50 | 8 | -2 damage to itself |
| 21 | Optic Mast | utility sensor | 1 | 8 | 1 | +3 sight |
| 22 | Patch Drone | utility repair | 2 | 10 | 1 | 1 integrity every 3 turns |
| 23 | Aim Gyro | utility target | 2 | 10 | 1 | +15% accuracy |
| 24 | Jolt Caster | weapon | 2 | 14 | 3 | 1-3, range 5, energy 3, acc 75, stun (`WFX_STUN`, once per action) |
| 25 | Barrier Grid | utility shield | 2 | 12 | 1 | absorbs up to 3/hit (`SHIELD_COST` 2 energy/pt) |
| 26 | Salvage Rig | utility salvage | 1 | 10 | 1 | +25% drop chance; drops at 75-100% integrity |
| 27 | Thump Gun | weapon | 1 | 14 | 3 | 1-4, range 5, energy 3, acc 75, knockback |
| 28 | Piston Ram | weapon melee | 2 | 26 | 4 | 4-7, energy 1, acc 80, knockback |
| 29 | Rail Beam | weapon | 2 | 16 | 3 | 3-6, range 8, energy 5, acc 75, pierce |
| 30 | Lance Array | weapon | 3 | 24 | 3 | 5-10, range 9, energy 8, acc 70, pierce |
| 31 | Shock Baton | weapon melee | 1 | 16 | 3 | 1-4, energy 1, acc 80, EMP |
| 32 | Arc Disrupt | weapon | 2 | 14 | 3 | 1-4, range 6, energy 3, acc 75, EMP |
| 33 | Signal Tap | utility hack | 1 | 10 | 1 | +25% terminal hack odds |

Catalog id 34 (`PT_SCRAP`, `PART_ID_MAX` = 34) is non-attachable **Scrap** (`PK_NONE`, tier 0, 1/1 integrity, gray `~`). Its id sits above `PART_COUNT` (33), so random floor loot and robot drop tables never roll it; instead, destroying an attached player part (robot hit, Sapper blast, or guardian strike) drops one on the player's tile (or a free nearby tile via `itm_place`).

See "v2 features" below for stun, barrier absorption, and salvage drop rules. Starting
loadout: 2× Stub Legs, Cell Pack, Rivet Gun, Spark Prod. That gives move 100,
energy 40, regen 3. Five slots filled, so the core-hit chance is 6 + 3×6 = 24%.

## Enemy table

Depth range: a type spawns on depths ET_DHI down to ET_DLO (10 = deepest, start).

| id | Name | Glyph | HP | Step TU | Atk TU | Damage | Range | Acc | AI | Depths | Sight | Drop % | Drops (part ids) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Flit | `f` bright cyan | 6 | 50 | 60 | 1-3 | 1 | 60 | melee | 10-5 | 7 | 40 | 7, 3, 13, 21 |
| 2 | Scuttler | `s` yellow | 12 | 100 | 100 | 2-5 | 1 | 70 | melee | 10-4 | 6 | 50 | 1, 12, 19, 9 |
| 3 | Rifler | `r` bright red | 14 | 100 | 100 | 2-5 | 6 | 60 | ranged | 9-1 | 8 | 50 | 13, 14, 15, 9, 2 |
| 4 | Watcher | `W` magenta | 20 | — | 100 | 2-5 | 8 | 55 | turret | 8-1 | 8 | 60 | 15, 23, 10, 21 |
| 5 | Bulwark | `B` bright white | 40 | 150 | 120 | 4-8 | 1 | 70 | melee | 6-1 | 6 | 70 | 5, 6, 20, 18, 16 |
| 6 | Stalker | `k` bright magenta | 22 | 60 | 80 | 4-8 | 7 | 70 | ranged | 4-1 | 10 | 60 | 8, 17, 11, 4, 22 |
| 7 | Tinker | `t` green | 8 | 80 | — | — | 0 | — | worker | 10-1 | 6 | 80 | 19, 21, 22, 23, 9 |
| 8 | Leech | `l` bright green | 10 | 70 | 100 | 1-3 | 1 | 70 | melee | 9-3 | 7 | 60 | 9, 10, 25 |
| 9 | Sapper | `x` bright yellow | 8 | 60 | 100 | 4-8 (blast) | 1 | — | sapper | 8-1 | 8 | 0 | (none) |
| 10 | Kiln Warden | `K` bright red | 60 | 150 | 100 | 5-9 (strike) | 5 | — | guardian | 6 (never random) | 8 | 100 | 6, 8, 11, 17, 18 |
| 11 | Hatch Warden | `H` bright cyan | 80 | 150 | 100 | 5-9 (strike) | 6 | — | guardian | 1 (never random) | 9 | 0 | (none) |

See "v2 features" below for Leech energy drain, Sapper arm/blast behavior, floor alarm
reinforcements, and special-room robots. Per floor: SPAWN_BASE 4 + (11 − depth)/2 hostile robots (types eligible for the depth,
weighted by ET_WEIGHT), plus one Tinker. None spawn in the start room or within
SPAWN_SAFE 6 tiles of the player.

- **Elite robots (`EF_ELITE`):** each normal floor hostile spawned in `act_spawn_floor` has an `ELITE_PCT + (START_DEPTH - depth)`% chance (4% at depth 10 up to 13% at depth 1) to spawn as an elite, rolled from a salted hash of `st_seed`, its tile, and `depth` (`ELITE_SALT` = 474, no `rand` draw so floors and other RNG streams stay unchanged). Special-room guards, guardians, Tinkers, Relay-deck Watchers, and reinforcement-wave robots are never elite. An elite has `act_max_hp` = `ET_HP + ET_HP/2` starting and max HP (used by the flee threshold, Tinker repairs, and the target/look HP bar), a 100% drop chance from its normal drop table when non-empty (the drop roll still runs to keep the RNG stream unchanged), and a green background (`A_ELITE_BG` = `BG_GREEN`) on visible tiles, beneath `A_STUN_BG` (gray) and `A_ARMED_BG` (magenta).

## Turn system

- One clock `st_time` in TU, where TIME_TURN = 100 TU is one normal action. The
  player acts when `st_ply_next ≤ E_NEXT` of every enemy (ties go to the player).
- A player action adds its cost to `st_ply_next` (`ply_spend`). Costs:
  - move = `st_move_cost`
  - melee TIME_MELEE 100, fire TIME_FIRE 100, wait 100, pick up 100, stairs 100 (climbing a floor reinforces the core by +10 HP, capped at CORE_MAX)
  - attach/detach TIME_SWAP 150, recycle TIME_RECYCLE 150, drop 50
  - menus, targeting, help and blocked moves cost nothing
- Move cost is the average P_M_COST of the attached propulsion parts, +LIMP_EXTRA 30
  with only one, and CRAWL_COST 250 with none.
- **Propulsion terrain traits (`st_mtype`):** `prt_recalc` sets `st_mtype` to the `MT_*`
  shared by every attached propulsion part (0 if none or mixed). When the player actually
  steps onto a tile (never on bump attacks or blocked moves):
  - **Legs** (or mixed / no propulsion): entering `T_RUBBLE` adds `RUBBLE_LEGS` (+25 TU).
  - **Wheels**: entering `T_RUBBLE` adds `RUBBLE_WHEELS` (+60 TU).
  - **Treads**: entering `T_RUBBLE` crushes it to `T_FLOOR` with no surcharge; entering a
    closed door (`T_DOOR`) smashes it into `T_RUBBLE` (`Treads smash the door.`) instead of
    opening it. That message does not stop auto-travel (`t`), auto-explore (`o`) or
    look-mode goto (`t`); a run (`Shift+vi-key`, `AUTO_RUN`) still stops in the smashed
    doorway. Treads do not breach intact walls.
  - **Hover**: entering `T_RUBBLE` incurs no surcharge and leaves the rubble intact.
  Enemies are unaffected by rubble terrain.
- `act_run` then lets enemies act in E_NEXT order while `E_NEXT < st_ply_next`. Each
  enemy action adds ET_SPEED for a step, ET_ATK_TIME for an attack, or TIME_WAIT. Then
  `st_time = st_ply_next`. When the clock reaches TIME_REBASE (16384), act_run
  subtracts it from every time cell, so 16-bit math never overflows.
- `prt_tick(elapsed)`: each full TIME_TURN elapsed gives `st_energy += st_regen`
  (capped). With a repair part, every `st_repair_turns` turns it repairs 1 integrity on
  whichever of the core or attached parts is missing the largest fraction of its max
  integrity (ties prefer the core, then the earlier slot). While overclocked (`st_overclock`),
  each of those turns, after regen: energy below OC_UPKEEP 4 switches overclock off
  (`main_turn` posts `Overclock off: energy too low.` in A_WARN) and charges nothing; else it
  spends OC_UPKEEP, adds OC_ALARM 2 to `st_alarm`, and wears 1 integrity off the first
  attached part above 1 HP from a random slot onward (never the core, never destroys a part).
- The player does at most one action per frame. Remaining keys wait for the next frame.
  Idle frames only redraw.

## AI

Distance field: `act_run` runs a BFS from the player over `dun_walkable` tiles once per
player action (1536 words, private to actors; one MAP_SIZE 1536-word BFS queue is shared
with player pathing `act_player_path` for travel/explore via `act_bfs_release`, keeping
the field valid so the next rebuild clears it in full instead of using the visit list).

- **Sighting:** an enemy sees the player when the distance is ≤ ET_SIGHT and `fov_los`
  is clear. It enters ES_HUNT, sets E_TX/E_TY to the player, and sets E_ALERT to
  ALERT_TURNS. The first sighting while the enemy is on a visible tile posts
  "<Name> spotted.".
- **Losing the player:** a hunting enemy that can't see the player walks greedily toward
  E_TX/E_TY; if that step is blocked it waits. It uses the player-seeded distance field
  (BFS) only while it sees the player or when E_TX/E_TY equals the player's position,
  so normal robots never track the player through walls. Reinforcement-wave robots
  (`EF_REINF`) are the exception: while hunting (`E_ALERT > 0`), the floor alarm refreshes
  their `E_TX/E_TY` to the player's position each action so they keep pathing via BFS
  until their alert expires. E_ALERT counts down, and at 0 it goes back to ES_IDLE.
- **Hit by the player:** a robot that survives player damage is alerted (`act_alert`):
  E_TX/E_TY = player, E_ALERT = ALERT_TURNS, ES_IDLE → ES_HUNT (AI_WORKER → ES_FLEE),
  so sniping from beyond ET_SIGHT wakes it.
- **Idle:** random step (50%) or wait.
- **AI_MELEE:** attacks when adjacent; otherwise steps to the neighbor with the lowest
  distance value.
- **AI_RANGED:** at distance ≤ 2 it steps away (higher distance value). Otherwise it
  attacks if in range with LOS, else approaches.
- **AI_TURRET:** never moves; attacks when in range with LOS, else waits.
- **AI_WORKER:** never attacks. If another adjacent robot (8-way; first in pool order)
  is damaged (E_HP < act_max_hp), it repairs it for TINKER_REPAIR (3) hp, capped at max hp,
  costing TIME_WAIT — never itself or the player. A visible Tinker posts
  "Tinker repairs <name>." (A_WARN). Otherwise it flees when it sees the player (highest
  distance value), or wanders.
- **Fleeing:** hp below FLEE_PCT 25% of max puts any non-turret into ES_FLEE (steps
  away).
- **Hazards:** the distance field stays unweighted. Among the steps that gain ground, a robot takes one
  onto coolant or live conduit only when no safe neighbor gains any (`act_hz_pen`), and it never
  wanders onto one.
- **Movement rules:** no step onto the player, another enemy, or a non-walkable tile.
  Entering T_DOOR opens it.

## Combat

- **Distance:** Chebyshev (`dun_dist`).
- **Hit chance:** `cbt_hit_chance(acc, dist)` = acc − 3×(dist−1), clamped 10..95.
  - Player weapons: acc = P_W_ACC + st_acc_bonus.
  - Enemies: ET_ACC, then − st_evade, floored at HIT_MIN.
- **Fire** (`f` … `f`): every weapon slot with P_W_MELEE 0, P_W_RANGE ≥ distance, target
  visible (`fov_visible`), and P_W_ENERGY available fires in slot order. Each shot spends
  energy, rolls to hit and does rng_range(DMIN..DMAX). If nothing fires, no time passes:
  "Not enough energy." when an in-range ranged weapon lacked only energy, else
  "Nothing can fire.".
- **Melee** (bump into a robot): every melee weapon slot swings (each spends its energy
  if available, else is skipped). With none, the core rams for 1-3 at 70%; a robot that
  survives a ram is pushed one tile straight away from the player when that tile is
  walkable, not a closed door and free of robots (turrets and guardians never move).
- **Damage to the player** (`prt_damage`): the core is hit with chance CORE_HIT_PCT 6
  + CORE_HIT_EMPTY 6 × empty slots. Otherwise one attached part is picked, weighted by
  P_COVER. A braced slot (`st_brace_slot`, set by `p`) skips that roll: the hit left after
  the Barrier lands on it and the brace is spent (a fully absorbed hit keeps it; an empty
  braced slot just spends it). Armor parts reduce damage to themselves by P_U_VALUE (min 1). A part at 0
  integrity is destroyed: slot emptied, derived stats recomputed, and the destroyed part
  id is reported to the caller (`cbt_enemy_attack` posts "<Part> destroyed!" in A_BAD
  after the hit message). Core at 0 means GAME_DEAD, with st_death_cause = attacker type.
- **Robots:** have plain hp. At 0: "<Name> destroyed.", st_kills++, ET_DROP_PCT chance
  to drop one random part from ET_DROP at 50–100% integrity on its tile (or nearby),
  record freed.
- **Score** (plus the salvage contract's bonus, see "Salvage contract") = (10 − shallowest depth reached) × 100 + min(kills, 2806) × 10 + 50 × quiet
  floors, plus 1000 for reaching the surface and a fast-win bonus of max(0, 1500 − st_turn)
  on a win (winning sets `st_depth_best = 0`, so all 10 depths count; a quiet floor is any
  floor left via the stairs before a reinforcement wave arrives, `st_alarm_waves == 0`,
  including climbing out of depth 1). Capping kills at `SCORE_KILL_CAP` = 2806 keeps the
  worst-case total at 32,760 within signed 16-bit range.

## Memory budget (words)

| Item | Words |
|---|---|
| display block 100x30 | 3004 |
| map + fov + rmap 3 × 1536 | 4608 |
| actors distance field, player-path first steps, shared BFS queue (3 × 1536, private) | 4608 |
| enemies 24×16, items 32×4, slots/inv 24, rooms 48 | ~590 |
| messages 16×64 + 17 | ~1041 |
| other state | ~60 |
| part catalog 26×16 + names, robot types 9×16 + names + drop lists | ~920 |
| render depth-band tables 3 × 128 | 384 |
| **measured total / budget.words** | **42,454 / 52000** |

Measured with `build games/scrap --map` after issue #31; 9,631 of the words are state and display. 2,033
far-reference rewrites cost 2,235 of them (a fix to
`tools/lib/assemble.js`, where the upstream assembler emitted no word for an out-of-range
instruction in pass 2, brought that down from 5,550). In
`actors`, `act_player_path` calls `act_bfs_release` before reusing the shared queue; the
AI distance field stays valid and its next rebuild clears the whole field.

Budget policy: `games/scrap/game.json` sets `budget.words` to 52000 (was 40000; harness
warns at 56,000), deliberately above the `lcc-architect` skill's general ~48K guidance.
The program grows up from `0x0000` and the stack down from `0xFFFF` with no heap, leaving
13,536 words of stack at 52,000 words. Measured stack peaks are 153 words across all game
scenario tests and fuzzed play, and ~845–887 words with a scratch 24-Sapper chain-reaction
driver (not committed; `cbt_blast` → `cbt_damage_enemy`, ~35 words/level, capped at
`MAX_ENEMIES` = 24 because each Sapper is freed before the next blast). The only other
recursion is the FOV scan, bounded by `SIGHT_MAX` = 14 (~210 words). Worst-case stack
stays under 1K words (>10× margin).

## Modules

Contracts are authoritative in each file's `;;` lines (`node tools/lccgame.js api
games/scrap`). Calling convention everywhere: args r0..r4, result r0, everything else
preserved.

| File | Prefix | Owner | Responsibility | Public API | Domain skill |
|---|---|---|---|---|---|
| main.ap | main_ | architect | flow, frame loop, new game/floor, climbing, turn sequencing | main_start main_new_game main_new_floor main_turn | lcc-architect |
| src/defs.ap | — | architect | constants, record layouts, regions, palette, keys, tuning | — | lcc-architect |
| src/state.ap | st_ | architect | all shared state | data | lcc-architect |
| src/rng.ap | rng_ | architect | uniform random ranges from the RNG's high bits | rng_range | lcc-simulation |
| src/dungeon.ap | dun_ | WP1 | generator, tiles, walkable/opaque, random floor, distance | dun_generate dun_get dun_set dun_rk_all dun_walkable dun_opaque dun_random_floor dun_room_of dun_dist dun_fix_at | lcc-simulation |
| src/fov.ap | fov_ | WP2 | visibility + memory, line of sight | fov_reset fov_update fov_visible fov_known fov_los | lcc-simulation |
| src/parts.ap | prt_ | WP3 | catalog, slots, inventory, derived stats, energy, repair, damage spread | prt_init prt_recalc prt_info prt_name prt_kind prt_slot_kind prt_attach prt_detach prt_inv_add prt_inv_clear prt_recycle prt_recycle_heal prt_bay_repair prt_damage prt_tick prt_spend_energy prt_random_part prt_random_tier prt_free_slots | lcc-simulation |
| src/ui.ap | ui_ | WP4 | panel, bars, messages, help row, menus, help overlay, title/end screens | ui_init ui_title ui_draw ui_end_screen ui_msg ui_msg_add ui_msg_addn ui_msg_attr ui_bar ui_score | lcc-text-graphics |
| src/vfx.ap | vfx_ | WP5 | combat effect queue drawn by render | vfx_add vfx_ptile vfx_new_act vfx_clear vfx_tick | lcc-text-graphics |
| src/render.ap | ren_ | WP5 | map viewport layers | ren_draw ren_tile_cell | lcc-text-graphics |
| src/items.ap | itm_ | WP6 | floor item pool, per-floor loot | itm_clear itm_place itm_at itm_remove itm_spawn_floor | lcc-simulation |
| src/actors.ap | act_ | WP7 | robot types, pool, spawning, scheduler, AI, target cycling | act_init act_clear act_spawn_floor act_spawn act_at act_run act_think act_type_info act_name act_kill act_alert act_next_visible | lcc-simulation |
| src/combat.ap | cbt_ | WP8 | hit chance, fire, melee, enemy attacks, destruction, drops | cbt_hit_chance cbt_player_fire cbt_player_melee cbt_enemy_attack cbt_damage_enemy cbt_blast | lcc-simulation |
| src/player.ap | ply_ | WP9 | input modes, player actions | ply_init ply_handle ply_key ply_move ply_spend ply_pickup ply_equip ply_equip_pick ply_equip_to ply_remove ply_drop ply_recycle ply_target ply_fire ply_stairs ply_deck ply_bay_start ply_bay_slot ply_bay_part | lcc-game-dev |

Dependency direction (who calls whom): main → everything. player → dungeon, items,
parts, actors, combat, ui. actors → dungeon, fov, combat, ui. combat → parts, items,
actors, dungeon, fov, ui. parts calls nothing outside itself. items → dungeon, parts.
render → dungeon, fov, items, actors, parts. ui → parts, actors (names), combat (hit
chance for the target panel). dungeon and fov call nothing but each other (fov →
dun_opaque).

## Frame loop & timing

FRAME_MS 50. Every frame: `ply_handle` drains keys until one action. On PR_ACTED,
`main_turn` runs: climb (new floor or win) or `act_run` → `prt_tick` → `st_turn++` →
`fov_update`. Then `ren_draw`, `ui_draw`, `video_present`, `sleep`. When the game state
leaves PLAY, the end screen runs, then the title again.

Instruction budget: an idle frame is ~105K (skeleton, mostly fills). Target ≤ 300K idle
and ≤ 500K on an action frame. Smoke test caps every frame at 1M.

## Randomness

`millis` → `st_seed` → `srand` once at start. Every random roll goes through
`rng_range lo hi` (src/rng.ap), never `rand` directly: the LCC+ `rand` returns
`state % range` from a 16-bit LCG whose low bits have period 2, so small power-of-two
ranges gave only two values per game. `rng_range` takes the full 16-bit state
(`rand` with min 0, max 0xFFFF) and scales its high byte: lo + (state>>8)×range>>8
(ranges up to 256). A run is reproducible in the headless harness for a given `--clock`.

In a versus race nothing else reads `millis` (only a play-again does), so the seed, the cells the
server pokes before the first instruction (`st_race`, `st_race_depth`, `st_chassis`, `st_mods`,
`st_dirty`) and the keys read in each frame decide the whole run, down to the last word of memory.
Race replays rely on this (`tools/lib/replay.js`, `lccgame.js replay`): keep new code free of other
outside input, and bring anything new the server pokes into the replay's `pokes`.

Title screen row 23 (`UI_SEED_ROW`) and both death and win end screens (row 22) display
`st_seed` as four uppercase hex digits (`Seed XXXX`). On the single-player title screen,
row 23 appends `|  s to set seed`; pressing `s` (`KEY_SEED`) opens inline entry
(`New seed: <digits>_  |  0-9 A-F, Enter set, Esc cancel`), accepting up to 4 hex digits
in either case (extra digits and other keys are ignored) with `Backspace` to delete.
`Enter` stores the entered seed in `st_seed`, calls `srand`, and returns to the title
showing the new seed (producing a run identical to booting with that seed); `Esc` or an
empty `Enter` cancels and keeps the current seed. In versus races (`st_race` non-zero),
the `|  s to set seed` hint is hidden, manual entry is disabled, and `s` starts the run
like any other key so the server's seed stands. Choosing play again from an end screen
reads a fresh seed from `millis` into `st_seed` and reseeds `srand` before returning to
the title, so each subsequent run has its own seed to show.

## Open questions

- Whether the core alone (no weapons) should get a free weak ranged zap. For now the
  answer is no: a weaponless core can only ram.
- Balance (spawn counts, drop rates, energy costs) is WP10's job once the game is
  playable.

## v2 features (WP11–WP13)

Constants live in `src/defs.ap` (`ALARM_*`, `BLAST_*`, `UT_SHIELD`, `UT_SALVAGE`,
`WFX_*`, `RECYCLE_*`, `MODE_RECYCLE`); state cells are appended at the end of
`src/state.ap`.

### New parts (catalog ids 24–26, `prt_catalog`)

| id | Name | Kind | Tier | HP | Cover | Stats |
|---|---|---|---|---|---|---|
| 24 | Jolt Caster | weapon | 2 | 14 | 3 | 1-3, range 5, energy 3, acc 75, P_W_FX = WFX_STUN (once per action) |
| 25 | Barrier Grid | utility shield | 2 | 12 | 1 | absorbs up to 3 damage per hit, SHIELD_COST 2 energy per point |
| 26 | Salvage Rig | utility salvage | 1 | 10 | 1 | +25% robot drop chance; drops at 75–100% integrity |

All three names fit `PART_NAME_MAX` (12 chars).

- **Stun (`WFX_STUN`):** a player weapon hit that leaves the robot alive stuns it
  (`E_NEXT += STUN_TU`) only if it is not already stunned; it is then flagged
  `EF_STUNNED` until its next action (`act_think` clears the flag), so a robot acts at
  least once between stuns (no stun-lock). When stunned, the hit message appends
  `Stunned!`.
- **Barrier (`UT_SHIELD`):** `prt_recalc` sets `st_shield` to the best attached
  `P_U_VALUE` (0 if none). `prt_damage` first absorbs
  `a = min(damage, st_shield, st_energy / SHIELD_COST)` points, spends
  `a × SHIELD_COST` energy, and stores `a` in `st_absorbed` (0 when nothing was
  absorbed). Any remaining damage applies as usual. If the hit is fully absorbed,
  `prt_damage` returns **-2** (no part or core hit). Combat reports the damage dealt
  (`rolled − st_absorbed`) plus the absorbed amount (`(N absorbed)`), or
  `<Robot> hits. Barrier absorbs N.` / `Barrier absorbs blast (N).` on full absorption.
- **Salvage (`UT_SALVAGE`):** `prt_recalc` sets `st_salvage` to the best attached
  `P_U_VALUE`. When a robot with a non-empty drop list is destroyed, its drop chance
  becomes `ET_DROP_PCT + st_salvage` (capped at 100) and, when `st_salvage > 0`, the
  dropped part rolls `rng_range(SALVAGE_HP_MIN..100)%` integrity instead of
  `DROP_HP_MIN..100`.
- **Panel / Here / Look stat text:** Jolt Caster appends `S` to its weapon stats
  (`1-3 r5 e3S`), Barrier Grid shows `abs 3`, and Salvage Rig shows `drop +25%`.

### Recycling (`R`, `MODE_RECYCLE`)

Pressing `R` then `1`-`4` breaks down a carried inventory part to restore core integrity:
`heal = 1 + (RECYCLE_BASE + RECYCLE_TIER × tier) × hp / maxhp`, capped at `CORE_MAX`.
Costs `TIME_RECYCLE`, increments `st_stat_recycled`, and logs
`Recycled <Part>. Core +<N>.`. An empty slot (`No carried part there.`) or a full core
(`Core integrity is full.`) spends no time and keeps the part. `Esc` cancels. Inventory
digits highlight in `A_SELECT` like `MODE_EQUIP`/`MODE_DROP`, and each carried row's stat column
shows `core +N` (`prt_recycle_heal`: the heal recycling it would give now, `A_GOOD`; `+0` in
`A_DIM` when the core is full); the help bar
(`RECYCLE: 1-4 scrap carried part for core HP   Esc cancel`) and `?` overlay both list
it. Spare parts now double as emergency repair material: carry, attach, or scrap. Broken **Scrap** (`PT_SCRAP`, tier 0, 1/1) dropped from destroyed attached parts cannot be attached (`e` refuses at no time cost); it recycles for core `+3` (`1 + RECYCLE_BASE`) and repairs `+6` integrity at a service bay (`BAY_MULT × 3`).

### Service bays (`a`, `MODE_BAY_SLOT` / `MODE_BAY_PART`)

Each floor places one single-use service bay (`FX_BAY`, bright-green `Ω` ready, gray `Ω` spent)
at the center of a room that is neither the start room nor the stairs room. Stepping onto a ready
bay posts `Service bay here (1 use). Press a to repair a part.` (stopping auto-explore/run);
`Here:` and `-- Look --` show `Service bay (1 use)` or `Service bay (spent)`.

Pressing `a` checks in order at no time cost: bay underfoot (`No service bay here.`), charge left
(`This service bay is spent.`), a damaged attached part (`No attached part needs repair.`), and a
carried spare (`No carried part to sacrifice.`). Then a two-step picker opens (`Esc` cancels at
either step): `1`-`8` picks a damaged loadout slot (`Slot is empty.` / `That part is undamaged.`),
and `1`-`4` sacrifices a carried part (`No carried part there.`). The spare is destroyed and the
chosen part regains `BAY_MULT × (1 + (RECYCLE_BASE + RECYCLE_TIER × tier) × hp / maxhp)` integrity
(`BAY_MULT` = 2, capped at missing integrity). Costs `TIME_BAY` (150 TU), spends the bay, and logs
`Bay repaired <Part> +<N>.` (bay messages live in `src/player.ap`).

### Special rooms (`st_specials`)

Depth 10 (`START_DEPTH`) has no special rooms and consumes no extra RNG, so the first floor plays
unchanged. On depths 9–1, `dun_generate` stamps up to `MAX_SPECIALS` = 2 special rooms into
`st_specials` (`SP_KIND` = `SK_*`, `SP_ROOM` = room index; read by `act_spawn_floor` and
`itm_spawn_floor`), excluding the start room, the stairs room, and the service-bay room:

- **Record 0 (dead end):** a room whose wall ring (corners included) has exactly one walkable tile.
  Rolls 50/50 between `SK_VAULT` and `SK_SNARE`. Because a dead end has only one entrance, sealing
  or guarding it can never cut off the stairs.
- **Record 1 (open room):** an eligible room that is not a dead end. Rolls uniformly among
  `SK_PILLARS`, `SK_SCRAPYARD`, and `SK_TURRETS`; a turret nest requires interior width
  `RM_W ≥ 5`, otherwise the room becomes `SK_PILLARS`.

Either record stays `SK_NONE` if no room qualifies. For each record, one `rng_range` picks a
starting room and walks rooms in order (wrapping) to the first eligible one, and one more roll
picks the kind. All special-room RNG runs after the rubble pass in `dun_generate`, so the floor
layout up to that point is unchanged (enemy and loot rolls afterward shift). Generation stays
deterministic from the floor seed, so versus racers on the same seed get identical special rooms.

Five kinds (interior offsets from `RM_X`/`RM_Y`; center = `(RM_W/2, RM_H/2)`):

- **Pillared hall (`SK_PILLARS`):** `T_WALL` pillars mirrored about the room center: a pillar
  sits at interior offset `(x, y)` in `1..RM_W-2` × `1..RM_H-2` iff `min(x, RM_W-1-x)` and
  `min(y, RM_H-1-y)` are both odd. The interior edge ring stays clear and every non-pillar tile
  lies on a pillar-free row or column, so every doorway and floor tile stays connected. When an
  interior dimension is a multiple of 4, its two middle coordinates are both pillars, forming
  adjacent pillar pairs — or a 2×2 block when both dimensions are — that join into compact wall
  shapes, while isolated pillars draw as `#`. No robots or loot.
- **Scrapyard (`SK_SCRAPYARD`):** each interior floor tile turns to `T_RUBBLE` with
  `SCRAP_RUBBLE_PCT` (40%) chance, plus `SCRAP_PARTS_MIN..MAX` (2–3) depth-appropriate parts on
  random interior tiles at `SCRAP_HP_MIN..MAX` (25–50%) integrity, and a non-hostile Tinker
  scavenger (`EN_TINKER`, `t`) at `(1, 1)`.
- **Turret nest (`SK_TURRETS`):** two Watchers (`W`) at `(1, 1)` and `(RM_W-2, RM_H-2)`
  cross-covering one random depth-appropriate part at the room center (`DROP_HP_MIN..100%`
  integrity).
- **Sealed vault (`SK_VAULT`):** always turns the dead end's single opening into a closed door
  (`T_DOOR`), even if the rubble pass had turned it into `T_RUBBLE`; a Watcher just left of center
  guards a full-integrity part one tier above the depth's usual best — tier 2 on depths 9–8
  (deeper than `TIER2_DEPTH` = 7), tier 3 on depths 7–1 — chosen with `prt_random_tier` (exact
  `P_TIER`).
- **Snare chamber (`SK_SNARE`):** a Sapper (`x`) at `(1, 1)` with a bait part for the depth at the
  room center (`DROP_HP_MIN..100%` integrity).

Special-room robots (guards and scrapyard Tinkers) spawn first in `act_spawn_floor` (before normal
robots, which avoid occupied tiles), appear at any depth regardless of `ET_DLO..ET_DHI`, and
ignore `SPAWN_SAFE`. Special loot places first in `itm_spawn_floor`, before the normal
`LOOT_MIN..LOOT_MAX` parts. At most 3 extra robots (of `MAX_ENEMIES` 24) and 4 extra parts (of
`MAX_ITEMS` 32) are added per floor. No new tiles, glyphs, UI text, or messages are introduced —
rooms are recognized by their shape and contents. Cost: +529 program words (33,015 → 33,544 of
52,000), generation only (no per-turn cost). Verified by `tests/unit/specials.test.json`,
`tests/unit/dungeon_seeds` (full BFS reachability across 60 floors), `actors_spawn`, and
`items_seeds`.

### Equip preview

In `MODE_EQUIP`, panel rows 18–22 replace `-- Target --` and hide the row 22 status line, showing `-- Equip preview --` and one row per carried entry (`1`–`4`).
Each occupied row shows `<inv>→<slot>` (1–8), the replaced part's name or `empty`, and non-zero stat deltas (or `same stats` when a replacement changes no stat), colored green when better and red when worse.
Target slot prediction uses the same rule as attaching: the first free slot of the part's kind, else the attached part of that kind with the lowest integrity ratio (ties go to the last slot).
When every slot of a part's kind is full and 2+ slots accept it (propulsion, weapons, utility), choosing the carried part opens `MODE_EQUIP_SLOT` instead of swapping immediately: the header becomes `-- Replace slot --`, the loadout numbers only the matching slots, and each matching slot gets a preview row (`<inv>→<slot>`, slot digit highlighted) showing the deltas for replacing it. Pressing one of those slot digits attaches the part there (`TIME_SWAP`); other keys are ignored and `Esc` cancels with no time spent. Parts with a free slot of their kind, or power cells (one slot), still attach immediately.
Non-weapon deltas (`mv` move cost, `ev` evade, `rg` regen, `en` energy capacity, `si` sight, `ai` aim, `sh` shield, `sv` salvage) come from a side-effect-free trial recompute of derived stats; armor (`ar`) is taken directly from the part, and repair (`rp`) is shown as a `+` or `-` sign only.
Weapon deltas (`d` average damage in `.5` steps, `r` range, `e` energy, `a` accuracy) are always shown, measured against all zeros for an empty weapon slot (higher per-shot energy cost is worse, so positive `e` deltas are colored red), and fit within the 18-cell delta area for every weapon pair or empty slot.

### New robots (`act_types` ids 8–9)

| id | Name | Glyph | HP | Step TU | Atk TU | Damage | Range | Acc | AI | Depths | Sight | Drop % | Drops | Weight |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 8 | Leech | `l` bright green | 10 | 70 | 100 | 1-3 | 1 | 70 | melee | 9-3 | 7 | 60 | 9, 10, 25 | like Scuttler |
| 9 | Sapper | `x` bright yellow | 8 | 60 | 100 | BLAST | 1 | — | sapper | 8-1 | 8 | 0 | (none) | a bit below Rifler |

- **Leech:** each damaging hit also drains `min(LEECH_DRAIN, st_energy)` energy and
  reports `(-N energy)` in the hit message. Full Barrier absorption blocks the drain.
- **Sapper (`AI_SAPPER`):** hunts like `AI_MELEE` and never flees. When its turn comes
  up adjacent to the player without `EF_ARMED`, it sets `EF_ARMED`, posts
  `Sapper arms its charge!` (`A_WARN`), and spends `ET_ATK_TIME`. If already armed and
  adjacent, it detonates. An armed Sapper that loses adjacency keeps chasing and
  detonates on its next turn adjacent to the player; while `EF_ARMED` is set, each step
  costs `ET_ATK_TIME` (100 TU) instead of `ET_SPEED` (60 TU), so a player on 100-TU legs
  who steps away gets a turn before it can close and detonate. The renderer highlights a
  visible armed Sapper with `A_ARMED_BG` (`BG_MAGENTA`, preserving glyph and fg; target
  highlight wins in `MODE_TARGET`).
- **Blast (`cbt_blast r0=x r1=y r2=cause`):** posts `Sapper explodes!` (or `Explosion!`)
  in `A_BAD`, adds `ALARM_BLAST` to `st_alarm`, hits the player if within `BLAST_RADIUS`
  (Chebyshev) for `rng_range(BLAST_DMIN..BLAST_DMAX)` through `prt_damage` (always hits,
  ignores evade, Barrier applies, core death sets `st_death_cause = cause`), and deals
  `BLAST_ROBOT` damage via `cbt_damage_enemy` to every other living robot within
  `BLAST_RADIUS`. Robots surviving a blast are **not** alerted to the player's position
  (only direct player hits call `act_alert`). Every non-`EF_REINF` robot destroyed by any
  blast counts as a kill and drops normally (per its drop table; Sappers have no drops) —
  including a second Sapper caught in the blast of an enemy Sapper that blew itself up
  next to the player. A Sapper destroyed by player fire/melee or by another blast counts
  as a kill (unless `EF_REINF`) and then detonates on its tile; the only exception is the
  Sapper that detonates itself next to the player, which is removed with no kill and no
  drop. `EF_BLOWN` ensures each Sapper blasts at most once so chain reactions always
  terminate. After the damage steps, every interior `T_WALL` (`1 ≤ x ≤ MAP_W-2`,
  `1 ≤ y ≤ MAP_H-2`) within `BLAST_RADIUS` becomes `T_RUBBLE` via `dun_set` (no RNG used;
  border walls and non-wall tiles are untouched; `st_map_ver` bumps and neighboring wall
  joins refresh automatically).

### Explosive canisters (`T_CANISTER`)

- **Tile & rendering:** `T_CANISTER` (8), render kind `RK_CANISTER` (30), drawn as a bright-red
  `Θ` (`GL_CANISTER` 233, `A_CANISTER` = `FG_BRED`) in every depth band and named
  `Explosive canister` in `-- Look --`. Canisters block movement (`dun_walkable` is false, actor
  BFS treats them as solid, items never land on them) but are see-through (do not block FOV or
  LOS).
- **Placement (`dun_place_canisters`):** none on `START_DEPTH` (10). On depths 9–1, `dun_generate`
  places up to `CAN_MAX` (3) canisters per floor in rooms that are not the start, stairs,
  service-bay, or special room. A room gets one when a deterministic hash of its `RM_X`, `RM_Y`,
  and `depth` hits 1 in `CAN_ODDS` (8) — `h = ((RM_X*37) ^ (RM_Y*83) ^ (depth*59))^2 >> 3`,
  placed when `h % CAN_ODDS == 0` — on a `T_FLOOR` tile off the interior edge ring
  (`(RM_X+1 + (h>>4) % (RM_W-2), RM_Y+1 + (h>>7) % (RM_H-2))`) so the room stays connected. No RNG
  is consumed, keeping the floor's RNG stream unchanged.
- **Ranged fire (`fov_canister`):** when a canister lies strictly between shooter and target on
  the `fov_los` line, the canister nearest the shooter intercepts the shot (no hit roll):
  - Player fire (`cbt_player_fire`): the first ranged weapon in the volley hits the canister
    (spending its energy), posts `Your shot hits a canister!`, and ends the volley.
  - Robot ranged attack (`cbt_enemy_attack`): the shot hits the canister instead of the player
    and posts `<Name>'s shot hits a canister!`.
- **Blast & chain reactions (`cbt_canister`):** the canister tile becomes `T_RUBBLE` via `dun_set`
  first, then `cbt_blast` runs there with cause `CAUSE_CANISTER` — the same blast as a Sapper
  (`Explosion!` in `A_BAD`, `st_alarm += ALARM_BLAST` (25), 4–8 damage to the player within
  `BLAST_RADIUS` 1 through `prt_damage` with Barrier applying, 10 damage to every other living
  robot in radius, interior walls turned to `T_RUBBLE`). Any blast (Sapper or canister) over
  another `T_CANISTER` sets it off too; chains always terminate because each canister turns into
  `T_RUBBLE` before its own blast runs.
- **Death cause:** `CAUSE_CANISTER` (`ETYPE_COUNT + 1` = 12) identifies a canister blast in
  `st_death_cause`, displaying `Destroyed by: Explosive canister at Depth N` on the end screen.

### Floor alarm and reinforcements

- `act_spawn_floor` resets `st_alarm`, `st_alarm_acc`, and `st_alarm_waves` to 0.
- `act_run` adds `ALARM_PER_TURN` per `TIME_TURN` of world time elapsed (accumulated in
  `st_alarm_acc`). The first time a Watcher sees the player (in sight + LOS) without
  `EF_ALARMED`, it sets `EF_ALARMED` and adds `ALARM_WATCHER` to `st_alarm` (even if
  `act_alert` already put it in `ES_HUNT`); re-sightings never add again. Every blast adds
  `ALARM_BLAST` to `st_alarm` (from `combat.ap`).
- When `st_alarm ≥ ALARM_MAX`: `act_alarm_wave` refreshes FOV (`fov_update`, so tiles
  exposed by enemy-opened doors during the enemy phase are excluded) and the actors BFS
  distance field, increments `st_alarm_waves`, resets `st_alarm = ALARM_MAX − REINF_AFTER`,
  and spawns up to `REINF_COUNT` depth-eligible hostile robots (by `ET_WEIGHT`, excluding
  `AI_TURRET` and `AI_WORKER`) on reachable floor tiles (finite BFS distance from the
  player) ≥ `REINF_MIN_DIST` from the player and outside FOV — already in `ES_HUNT`
  targeting the player with `E_ALERT = REINF_ALERT` and flagged `EF_REINF`. While an
  `EF_REINF` robot stays in `ES_HUNT` (`E_ALERT > 0`), the floor alarm keeps its
  `E_TX/E_TY` updated to the player's position each action so it continues pathing via BFS
  even if the player moves out of sight (normal robots keep the no-omniscience rule).
  Destroying an `EF_REINF` robot still posts `<Name> destroyed.` (and an `EF_REINF` Sapper still
  detonates), but grants no `st_kills` credit and no part drop. `Floor alarm!
  Reinforcements incoming!` (`A_BAD`) is posted only if at least one robot spawned (if the
  pool is full or no qualifying tile exists, no message is posted, while `st_alarm_waves`
  still increments and `st_alarm` still resets).
- The panel shows `Alarm <pts> <5-cell bar> <turns>t` on the Loadout header row—current
  alarm points, a 5-cell fill bar, and turns remaining until the next reinforcement wave
  (`ALARM_MAX − st_alarm`, assuming no extra alarm spikes)—shifting from `A_GOOD` to
  `A_WARN` past half and `A_BAD` after the first wave. Lingering, resting, and letting
  Watchers spot you now carry real risk.

### Run summary

Death and win screens add a parts breakdown line below the score
(`Parts: picked up N, lost N, recycled N`), tracking pickup actions (`st_stat_salvaged`),
destroyed attached parts (`st_stat_lost`), and recycled parts (`st_stat_recycled`).
`main_new_game` zeroes all three counters.

The summary box (rows 10–21, leaving row 22 clear for the hex seed) expands to show four
extra details: kills per robot type (`st_kill_types`, indexed by `EN_*`, written by combat
under the same scoring rule as `st_kills` and shown as colored `<glyph><count>` pairs, or
`none` when zero), player actions per depth (`st_depth_turns`, incremented by `main_turn`
toward the depth the action starts on—so climbing stairs counts toward the depth left—and
shown as `<depth>:<turns>` for visited depths across rows 15–16), damage absorbed by parts
for the core (`st_soaked`: Barrier absorption plus integrity lost by hit attached parts,
capped at each part's remaining integrity, written by `prt_damage` and appended as
`, absorbed N` on the parts line above `FINAL SCORE`), and the `ui_score` terms directly
under `FINAL SCORE`. Pressing `l` / `L` toggles the box between the run summary and
`FINAL LOADOUT` (the 8 slots drawn with the side panel's kind letter, part name, integrity
bar, and value, or `-` when empty); `Q` still quits and any other key still plays again (or
returns to the lobby in a versus race). `main_new_game` zeroes the contiguous
`RUN_STATS_SIZE` block (`st_kill_types`, `st_depth_turns`, `st_soaked`), and all three
counters saturate at 32767.

The summary box now spans rows 10–21 (moving the hex seed to row 22) to add a bonus row on
row 20 directly beneath the base `ui_score` terms, listing `+ <n> quiet floors x 50` and
`+ fast win <bonus>` whenever nonzero. `st_quiet_floors` is incremented in `main_turn` each
time the player climbs the stairs off a floor with `st_alarm_waves == 0` (including depth 1,
at most `START_DEPTH` = 10) and is zeroed as part of the contiguous `RUN_STATS_SIZE` block
in `main_new_game`.

### Forked climb

Pressing `<` on the stairs at depths 10..2 opens a deck prompt before ascending; climbing out of depth 1 skips the prompt and wins the run, `Esc` cancels without spending a turn, and all other keys are ignored. The chosen deck is stored in `st_route` (`0` for the standard depth-10 start floor, `1` for Supply, `2` for Relay), and on decks `1` and `2` its label replaces `SCRAPCORE` at the top-left of the side panel. Supply Deck adds two extra salvage parts (`LOOT_MIN`/`LOOT_MAX` + `SUPPLY_LOOT`) and two extra hostiles (`SUPPLY_FOES`); Relay Deck marks the stairs tile known on arrival via `fov_mark_known` and adds two extra Watchers (`RELAY_WATCHERS`). In versus races, floor generation uses the seed `st_seed + depth*RACE_SALT + st_route*ROUTE_SALT` so players choosing the same deck at the same depth get an identical floor, and the versus server only draws a rival's ghost when the rival is on both the same depth and the same deck because different decks are different maps.

### Guardians and the surface hatch

Two fixed stairs guardians (`AI_GUARDIAN`, never random spawns: `ET_DLO`/`ET_DHI` 0, `ET_WEIGHT` 0) anchor the climb:

- **Kiln Warden (`EN_KILN`, id 10, `K` bright red, depth 6 / `GUARD_DEPTH`):** 60 HP, 150 TU step, 100 TU attack, 5–9 strike damage, range 5, sight 8. Always drops one of the six tier-3 parts (`6, 8, 11, 17, 18, 30`) at 100%. Depth-6 stairs stay unlocked: players and racers can slip past the Kiln Warden at the cost of its guaranteed tier-3 drop.
- **Hatch Warden (`EN_HATCH`, id 11, `H` bright cyan, depth 1):** 80 HP, 150 TU step, 100 TU attack, 5–9 strike damage, range 6, sight 9, no drop (the run ends upstairs).

- **Spawning (`act_spawn_guardian`):** runs in `act_spawn_floor` after special-room guards and before normal floor spawns, placing the guardian on the first unoccupied `T_FLOOR` or `T_RUBBLE` neighbour of the stairs in fixed direction order (`N, NE, E, SE, S, SW, W, NW`) with no extra RNG beyond `act_spawn`'s `E_NEXT` roll.
- **Behaviour (`AI_GUARDIAN`):** never flees and never wanders (idle holds position). On its first action at `≤` half `ET_HP`, it enters phase 2 (`E_PHASE = 1`) and posts `<Name> redlines! Faster strikes!` (`A_WARN`); the Hatch Warden also spawns up to `GUARD_ADDS` = 2 hunting `EF_REINF` Flits on free neighbouring tiles (no drops, no kill credit) and posts `Hatch Warden deploys Flits!` (`A_WARN`). When hunting and seeing the player within `ET_RANGE`, it marks a 3×3 strike zone centred on the player's tile (`E_SX`/`E_SY` = player tile, `E_STRIKE = 1`, posting `<Name> locks a strike! Get off the red tiles!` in `A_WARN`) and spends `GUARD_WINDUP` = 200 TU (`GUARD_WINDUP2` = 150 TU in phase 2). On its next action the strike lands (`cbt_strike`, spending `ET_ATK_TIME`): if the player is still within Chebyshev radius `GUARD_RADIUS` = 1 of `(E_SX, E_SY)`, they take `rng_range(ET_DMIN..ET_DMAX)` through `prt_damage` (never misses; Barrier applies; core death sets `st_death_cause = E_TYPE`); otherwise it posts `<Name>'s strike slams empty floor.` (`A_DIM`). Out of range (or out of sight while hunting), the guardian chases.
- **Sealed surface hatch and gate switches (depth 1):** `st_hatch` tracks how many gate switches remain to unseal the exit. On depth 1, `dun_generate` places `SWITCH_COUNT` = 2 `FX_SWITCH` fixtures into the existing `st_fixtures` pool (records `1..2`, rather than adding a separate state pair) at the interior top-left corner `(RM_X, RM_Y)` of the last two rooms (highest room index first) that are not the start, stairs, or service-bay room. Pressing `<` on the depth-1 stairs while `st_hatch > 0` is refused at no time cost (`Hatch sealed. Destroy Hatch Warden or throw both switches.`). Pressing `a` on an unthrown gate switch spends `TIME_WAIT` (100 TU), refreshes its tile look, and decrements `st_hatch` (`act_hatch_open(0)`); destroying the Hatch Warden sets `st_hatch` to 0 immediately (`act_hatch_open(1)`), so weaponless runs can still escape. When `st_hatch` reaches 0, `dun_set` refreshes the stairs tile from `RK_HATCH` to normal `<` and posts `Surface hatch unsealed! Climb < to escape!` (`A_GOOD`).
- **Rendering:** visible tiles of a marked strike zone get `A_STRIKE_BG` (`BG_RED`), drawn after the player so the danger area stays visible underfoot. Three new `st_rmap` render kinds (shared across bands): `RK_SWITCH` (bright-yellow `φ`, `Gate switch (ready)`), `RK_SWITCH_ON` (bright-green `φ`, `Gate switch (thrown)`), and `RK_HATCH` (bright-red `<`, `Surface hatch (sealed)`).

## Roadmap features (issue #39)

### Part modifiers

A found part has a `MOD_PCT` (40%) chance to carry one modifier. `prt_mod_roll` picks it from a
hash of the run seed, depth, tile and part id, so no RNG draw is added and race floors stay
identical. The starting loadout is always plain.

| Letter | Modifier | Found on | Effect |
|---|---|---|---|
| T | Tuned | propulsion, power, weapon | -10 TU per step / +1 regen / +1 min and max damage |
| R | Reinforced | any | +30% max integrity, +1 cover |
| B | Battered | any | -25% max integrity |
| I | Insulated | weapon, armor | -1 energy per shot (min 1) / +1 damage reduction |
| S | Stripped | propulsion | +5 evade, -25% max integrity, -1 cover (min 1) |
| H | Hot-Wired | weapon | +2 max damage, +1 energy per shot |

- The modifier word (`S_MOD` in slots and carried parts, `I_MOD` on the floor) keeps the `MOD_*`
  id in bits 0-3 (`MOD_MASK`); higher bits are flags. Every transfer copies the whole word:
  spawn, drop, pickup, attach, swap, detach.
- `prt_mod_info` returns the effective catalog record: the catalog's own for a plain part, a
  modified copy in the caller's buffer otherwise. Maximum integrity, cover and every stat are
  read from it, so repair, recycling, bay value, previews and bars all scale.
- Loadout, carried and replace rows show the letter after the name; Look, Here and messages show
  the full name (`prt_full_name`). Help page 3 lists the letters.

### Salvage contract

Each run offers one optional contract: a tagged part lies on a target depth (7 to 4), and
surfacing with it attached or carried pays 100 score per target depth (+400 to +700).

- `contract.ap` (`con_roll`) picks part, depth and bonus from a hash of `st_seed`, so racers with
  the same seed share the contract and the RNG stream does not move. The target is always above
  the start depth; a sprint that starts on depth 1 has no contract.
- The part carries `MOD_CONTRACT` (bit 4) in its modifier word. `con_update` runs after every
  player action and looks for the tag in the loadout, the carried parts and on the floor. That
  gives the state (`CON_FLOOR`, `CON_HELD`, `CON_LOST`) without tracking an index through pickup,
  swap, detach, drop, bay, recycling, climbing or destruction.
- The part may be attached and used; losing it in combat fails the contract.
- Shown as a yellow `[C]` on panel rows and in the part's full name, in yellow on the map, as a
  line on help page 3 and on the end screen (delivered or not delivered).

### Starting chassis

`st_chassis` (`CHASSIS_*`) picks one of four starting loadouts from `prt_chassis`: Standard Frame,
Zipper Core (wheels and an Optic Mast, no Spark Prod), Anvil Rig (treads and a Scrap Plate, no
Rivet Gun) and Bare Core (nothing attached). Keys 1-4 on the title pick it and stay on the title;
any other key starts. The pick survives play again and is shown on the end screen's seed row.
Versus races poke it from the lobby vote and ignore the title digits. It draws no RNG, so every
chassis gets the same floors.

### Race modifiers

`st_mods` holds five flags, voted on in the versus lobby and poked before the game starts. The
game never writes it; 0 is the normal game.

| Flag | Letter | Effect |
|---|---|---|
| `RMOD_GLASS` | G | `st_core_max` is 20 instead of 40 (healing, repair and the climb bonus stop there) |
| `RMOD_LOOT` | L | half the loose floor parts, rounded up (special rooms keep theirs); the count is halved after its draw |
| `RMOD_NORECYCLE` | N | `R` is refused at no cost |
| `RMOD_ALARM` | A | `st_alarm_mult` is 2: every alarm gain is doubled and the panel's turns to the next wave halve |
| `RMOD_WHEELS` | W | the propulsion slots start with Caster Wheels, whatever the chassis |

Maps and robots do not change with the flags. The active letters show after the Target header;
the names show in a message at the start and on the end screen.

### Weapon effects

Six weapons (ids 27-32) use three new `P_W_FX` codes. The stat line shows one letter after the
energy cost: `S` stun, `K` knockback, `P` pierce, `E` EMP.

- **Knockback (`WFX_KNOCK`):** a hit pushes a surviving robot one tile along the attack, rounded to
  one of 8 directions (`cbt_away`). A solid tile, a closed door or another robot stops it, and it
  slams for `SLAM_DMG` (3) instead of moving. Turrets and guardians are anchored: no push, no slam.
  The core ram uses the same push without slam damage.
- **Pierce (`WFX_PIERCE`):** `cbt_pierce` walks the line of fire to the target and on in the same
  direction to the weapon's range, up to the first opaque tile. Each robot on it is rolled near to
  far with its own distance penalty. A canister past the target detonates and ends the beam.
- **EMP (`WFX_EMP`):** a hit disarms a Sapper, and a Sapper destroyed by that hit does not explode.
  A Watcher that has not raised the alarm yet never will. A survivor also acts `EMP_TU` (50) later,
  sharing the once-per-action limit with stun (`EF_STUNNED`).
- `cbt_player_fire` aims again for every weapon in the volley, because the last shot may have
  pushed the target out of range, out of sight or behind a canister.
- Drops: Scuttler (Shock Baton), Rifler (Thump Gun), Watcher (Arc Disrupt), Bulwark (Piston Ram),
  Stalker (Rail Beam), Kiln Warden (Lance Array).

### Floor hazards

Depths 9-1 place up to `HAZ_MAX` (3) hazard rooms (`dun_place_hazards`), each depth band with its own two
kinds. A room hash decides, with no random numbers, so race floors stay identical. Depth 10 has none, and
the start, stairs, bay and special rooms never get one.

| Band | Tile | Look | Effect on whoever steps on it |
|---|---|---|---|
| Slag Vaults 9-8 | `T_COOLANT` pool | cyan `≈` | the step takes `COOLANT_TU` (50) longer; the player loses `COOLANT_DRAIN` (2) energy |
| Slag Vaults 9-8 | `T_GRATE` line | white `┼` | becomes `T_BREACH` (red `▼`, solid, see-through) when stepped off |
| Conduit Works 7-4 | `T_CONDUIT` line | yellow `≡` | `CONDUIT_DMG` (5), through Barrier and armor like any hit |
| Conduit Works 7-4, Intake 3-1 | `T_GLASS` line | cyan `▒` | solid, but sight and shots pass; a blast shatters it to rubble |
| Intake Shafts 3-1 | `T_MAGNET` plate | magenta `∩` | stepping next to it from 2 or more tiles away pulls you onto it |

- **Both sides:** `ply_hz_moved` and `act_hz_moved` run after every step, robot knockback included. Hover
  propulsion and Flits skim coolant and grating. Conduit kills count as yours and robots it hurts are not
  alerted. `CAUSE_CONDUIT` names it on the end screen.
- **Never a dead end:** lines cross a room over its shorter side (`dun_hz_cross`), start and end at solid wall
  and leave one gap with walkable tiles around it. Someone who never touches conduit or grating can still
  reach every tile, which `tests/unit/dungeon_seeds` checks with its own search.
- **Automatic movement:** routes for travel, explore and go-to treat live conduit as a wall, and a run stops
  in front of it with a message.

### Power circuit

Depths 9-1 hold one two-state circuit when it fits (about nine floors in ten):

- **Shortcut gate** (red `╪` sealed, green `:` open): `dun_ci_ray` looks for a straight run of 1 to
  `CIRC_GATE_MAX` (7) solid tiles between two floor tiles whose distances from the start differ by at least
  `CIRC_GAIN_MIN` (10), never into a special room. The best one is carved and filled with gate tiles.
- **Power strip** (gray `≡` dead, yellow `≡` live): a hazard line across another room.
- **Breaker** (`ƒ`, `FX_BREAKER`): stands in the far corner of a third room, never the start or stairs room.
  `a` flips it any number of times for `TIME_WAIT`. Route A keeps the gate sealed and the strip dead;
  Route B opens the gate and makes the strip live conduit. Robots on the strip at that moment take the
  shock. A robot standing in the open gate jams the breaker.

`st_circ_pol`, `st_circ_n` and `st_circ_cells` (up to `CIRC_MAX` map indices) hold the state.
`dun_toggle_circuit` flips every cell with `dun_set`, so sight and robot paths refresh on the same turn. Both
states keep every safe tile reachable, so no pull of the breaker can lock the way up.
### Terminals and hacking

Depths 9-1 hold one or two terminals (cyan `⌂`, `FX_TERM`, gray once used) in the top-right interior corner of a
room that is neither the start room nor special. Placement is a room hash (`dun_place_terminals`), no RNG draw.

`a` on one opens `MODE_TERMINAL`. The message line shows the odds before anything is spent:
`HACK_BASE` 45 + `HACK_DEPTH` 4 x depth + `st_hack`, at most 95 (81% at depth 9, 49% at depth 1; an attached
Signal Tap adds 25). Each terminal gives one try and costs `TIME_WAIT`.

| Key | On success |
|---|---|
| 1 Map scan | every tile that is not rock becomes `FOV_KNOWN` (`fov_reveal`); robots and parts stay hidden |
| 2 Purge alarm | `st_alarm` - 150, not below 0 |
| 3 Vault override | the vault's door opens, its room is mapped and its Watcher is spoofed (`ply_hk_open`) |
| 4 Spoof Watcher | the nearest Watcher goes blind for `SPOOF_ACTIONS` 20 of its actions (`EF_SPOOF`, `E_SPOOF`) |

A failed hack locks the terminal and adds `HACK_ALARM` 40 (x `st_alarm_mult`) to the alarm. An option with nothing
to act on (whole floor mapped, silent alarm, no vault or one already open, no Watcher) is refused for free. Damage ends a spoof early: a spoofed
Watcher is a way past, not a free kill. After a map scan `o` finds nothing left to explore; `;` then `t` travels.

### Heat

`st_heat` (0 to `HEAT_MAX` 30) is a second limit on fire: energy says how much a build can shoot, heat how fast.

- **Gain** (`P_HEAT`, catalog offset 13): a ranged shot heats by its energy cost + 1, a melee swing by its energy
  cost. Rim Wheels and a Lift Fan add 1 per step, a Grav Skimmer 2 (the hottest attached part counts,
  `st_step_heat`). A step fills the bar but never overheats.
- **Loss** (`prt_cool_turn`, every `TIME_TURN`): `st_cool` = `HEAT_COOL` 3 + `P_COOL` (offset 14) of the power parts
  (Cell Pack 1, Arc Battery 2, Fusion Knot 4), plus `HEAT_IDLE` 3 for a turn in which nothing added heat.
- **Overheat** (`prt_heat_check`): the volley that ends above 30 still lands in full, then the weapons vent. `st_vent` counts
  `VENT_TURNS` 2 (the volley's own turn and one more): `f`
  `F` are refused for free, a bump is a core ram.
- The core row shows `Heat n/30` while warm (yellow from 15, red from 24) or `VENTING`. The equip preview shows `ht`
  (weapon heat) where it fits and `co` (cooling). `z` rests until the heat is gone.

One tier-1 gun never warms up with a Cell Pack attached, so early fights play as before. A Coil Lance with
two Pulse Rifles adds 18 a volley: it overheats on the second one with a Cell Pack, on the third with a Fusion Knot.

### Noise

What the player does makes a noise (`st_noise`, `act_make_noise`: the loudest of the turn counts). Before the
robots act, `act_hear` alerts every idle robot whose walking distance to the player (`act_dist`, 4-way steps
around walls) is within the radius: it goes to look at that spot. Waiting, parts work and hacking are silent.

| Noise | Radius | Made by |
|---|---|---|
| `NOISE_HOVER` | 2 | a step on hover |
| `NOISE_STEP` | 3 | a step on legs, wheels, a mix or the bare core |
| `NOISE_DOOR` | 5 | opening or closing a door |
| `NOISE_MELEE` | 5 | a melee swing |
| `NOISE_TREADS` | 6 | a step on treads |
| `NOISE_SHOT` | 7 | a ranged shot, also +`ALARM_SHOT` (1) floor alarm |
| `NOISE_LOUD` | 14 | a blast, or a shot of a weapon with `P_HEAT` >= `NOISE_LOUD_HEAT` (Coil Lance, Lance Array), +`ALARM_LOUD` (2) |

- Walls and distance muffle, closed doors do not: robots walk through them, and the noise uses their path field.
- Workers, turrets, guardians and spoofed Watchers do not react. Hunting robots keep their own target.
- The radii are below the first proposal in issue #29 (4 / 7 / 9), lowered after scripted bot runs.

### Combat effects

`vfx.ap` queues what a turn did (`st_vfx`, up to `VFX_MAX` 8 records of kind and two map indices), and `ren_draw`
paints it over the map on visible tiles, under the target and look cursors:

| Event | Look | Queued by |
|---|---|---|
| `VFX_SHOT` / `VFX_SHOT_EN` | line glyphs in bright yellow (yours) or bright red (theirs) between shooter and target | `cbt_vfx_shot`, `cbt_enemy_attack` |
| `VFX_BLAST` | 3x3 of `*`, yellow on red; robots and the player keep their glyph on yellow | `cbt_blast`, `cbt_strike` |
| `VFX_HIT` | the struck tile on red | `cbt_damage_enemy`, `prt_damage` |
| `VFX_PULSE` | the player on cyan: the barrier absorbed damage | `prt_damage` |

- Effects stay up for `VFX_FRAMES` (3) frames of the normal loop, 150 ms, or until the next action. They add no
  `sleep`, `present`, game time or random draw, so scripted frame counts and races are unchanged.
- Identical events (a volley down one line) are queued once. A full queue drops the rest.
