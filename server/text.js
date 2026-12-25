'use strict';
// Every string a player sees from the versus server (not the game itself).
// Wording is owned by the copy author; code reads it from here only.

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const loc = d => (d === 0 ? 'Surface' : `Depth ${d}`);
const shortLoc = d => (d === 0 ? 'Surf' : `D${d}`);
const clock = ms => { const t = Math.floor(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const clockTenths = ms => { const d = Math.floor(Math.max(0, ms || 0) / 100); return `${Math.floor(d / 600)}:${String(Math.floor(d / 10) % 60).padStart(2, '0')}.${d % 10}`; };
const placeOf = (place, total) => `${place}${place % 100 >= 11 && place % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][place % 10] || 'th')}/${total}`;
// Race setup, voted on in the lobby. chassis: st_chassis 0-3; rules: st_mods bits 0-4 (names as in the game).
const chassis = [
  { name: 'Standard Frame', info: '2 Stub Legs, Cell Pack, Rivet Gun, Spark Prod' },
  { name: 'Zipper Core', info: '2 Caster Wheels, Cell Pack, Rivet Gun, Optic Mast' },
  { name: 'Anvil Rig', info: '2 Grip Treads, Cell Pack, Spark Prod, Scrap Plate' },
  { name: 'Bare Core', info: 'nothing attached (hard mode)' },
];
const rules = [
  { name: 'glass core', info: 'core integrity 20 instead of 40' },
  { name: 'half loot', info: 'half the floor parts outside special rooms' },
  { name: 'no recycling', info: 'cannot recycle parts for core HP' },
  { name: '2x alarm', info: 'everything raises the alarm twice as fast' },
  { name: 'wheels', info: 'everyone starts on Caster Wheels' },
];
// Rule letters as on the game's panel, for lines where the names do not fit.
const RULE_LETTERS = 'GLNAW';
const ruleLetters = mods => [...RULE_LETTERS].filter((_, i) => mods >> i & 1).join('');
const setupShort = s => `${chassis[s.chassis || 0].name}${s.mods ? ` +${ruleLetters(s.mods)}` : ''}`;
const setupText = s => [chassis[s.chassis || 0].name, ...rules.filter((_, i) => s.mods >> i & 1).map(r => r.name)].join(', ');
const raceLabel = last => {
  const seed = `${last.daily ? `daily seed ${hex(last.seed)} (${last.daily.date} UTC)` : `${last.custom ? 'custom ' : ''}seed ${hex(last.seed)}`}${last.sprint ? `, sprint from ${loc(last.sprint)}` : ''}`;
  if (!last.chassis && !last.mods) return seed;
  const full = `${seed}, ${setupText(last)}`;
  return full.length <= 80 ? full : `${seed}, ${setupShort(last)}`;   // the lobby shows 96 columns, titles included
};
const hex = n => `#${n.toString(16).toUpperCase().padStart(4, '0')}`;

const MARK = '\x01';             // where the lobby draws the look sample
const glyphNames = { cp437: 'CP437', ascii: 'ASCII', unicode: 'Unicode' };
const paletteNames = { default: 'default colors', 'high-contrast': 'high contrast', colorblind: 'colorblind' };

module.exports = {
  title: 'SCRAPCORE -- VERSUS',
  pitch: [
    'Same seed: identical starting parts, floors, robots, and loot for all.',
    'Climb from Depth 10 to the Surface. First out wins, else shallowest depth.',
  ],
  playersHeader: n => `Players (${n})`,
  ready: 'READY',
  notReady: 'not ready',
  racing: 'RACING',
  watching: 'WATCHING',
  replaying: 'IN REPLAY',
  you: '(you)',
  lobbyKeys: '[Enter] ready  [d] daily  [c] seed  [p] sprint  [t/1-4] chat  [Tab] board/replays  [q] leave',
  lobbyKeysRematch: '[Enter] ready  [d] daily  [r] rematch  [c] seed  [p] sprint  [t/1-4] chat  [Tab] view  [q] leave',
  waitingKeys: 'Race in progress -- you join next.  [s] spectate  [t] chat  [1-4] taunt  [Tab] views  [q] leave',
  // lobby chat: quick taunts on keys 1-4, chat lines, and the line being typed (text is at most 60 chars)
  taunts: ['gg', 'See you at the Surface.', 'Try not to get scrapped.', 'Too slow!'],
  chatLine: (name, text) => `${name}: ${text}`,
  chatPrompt: buf => `Say: ${buf}_  [Enter] send  [Esc] cancel`,
  // the viewer's movement keys (lobby 'm' cycles vi / wasd / numpad); each line at most 96 chars
  keyScheme: {
    vi: 'Keys: vi -- move hjkl/yubn, run HJKL/YUBN; arrows also work.  [m] WASD / numpad',
    wasd: 'Keys: WASD -- move wasd/qezc, run WASD; equip i, use v, hold fire p, rest Z, close C  [m] numpad',
    numpad: 'Keys: numpad -- move 1-9 (5 waits) on map, look & door; menus still take digits.  [m] vi',
  },
  keyTag: s => `keys: ${{ vi: 'vi', wasd: 'WASD', numpad: 'numpad' }[s]} [m]`,   // on the viewer's player row
  // the viewer's symbols and colors (lobby 'g' and 'o' cycle them), on the player row and with a sample below the keys
  lookTag: (glyphs, palette) => `${glyphNames[glyphs]} [g]  ${paletteNames[palette]} [o]`,
  lookLine: () => `Look: ${MARK}${MARK}  [g] CP437/ASCII/Unicode symbols  [o] default/high-contrast/colorblind colors`,
  sampleMark: MARK,
  // [glyph code, color, background]: walls, floor, coolant, conduit, glass, magnet, canister, breaker, parts of tiers 1-3
  sample: [[201, 3], [205, 3], [250, 7], [247, 14], [240, 11], [177, 6], [239, 13], [233, 9], [159, 10], [61, 7], [47, 14], [38, 13]],
  // spectator bar on row 31: r is the watched racer's standing row
  spectating: (name, r, delayMs) => {
    const where = r.outcome === 'won' ? 'Surface' : loc(r.depth);
    const delay = delayMs > 0 ? `, ${Math.max(1, Math.round(delayMs / 1000))}s behind` : '';
    return ` SPECTATING ${name} (${where}${delay}) | Tab / ] next | [ prev | b / Esc lobby | q leave`;
  },
  seedDaily: date => `Next race: daily seed for ${date} UTC (ranked on daily board; [d] for random).`,
  seedRandom: 'Next race: random seed (press [d] to switch the room to the daily seed).',
  seedCustom: seed => `Next race: custom seed ${hex(seed)} (not ranked on daily board; [c] then Enter for random).`,
  seedPrompt: buf => `Seed (1-4 hex digits): ${buf}_  [Enter] set (empty for random)  [Esc] cancel`,
  sprintOn: depth => `Sprint: start at ${loc(depth)} (not ranked on daily board; [p] for full climb).`,
  seedRematch: seed => `Next race: rematch on seed ${hex(seed)} (not ranked on daily board; [r] for random).`,
  chassis,
  rules,
  setupLine: s => `Setup: ${setupText(s)}  [v] vote`,
  setupNow: s => `  Setup: ${setupText(s)}`,   // the race in progress
  setupDaily: 'Setup: the daily race is always Standard Frame with no extra rules.',
  ballotTitle: 'RACE SETUP VOTE',
  ballotChassis: 'Chassis (most votes; a tie is Standard Frame)',
  ballotRules: 'Rules (on with over half the voters)',
  ballotRow: (key, item, votes, mine, on) => `  [${key}] ${item.name.padEnd(15)}${on ? 'ON  ' : '    '}${String(votes).padStart(2)} ${votes === 1 ? 'vote ' : 'votes'} ${mine ? '(yours)' : '       '}  ${item.info}`,
  ballotVoters: (n, ready) => (ready ? `Counting ${plural(n, 'ready player')}.` : `Nobody is ready yet: counting all ${plural(n, 'player')}.`),
  ballotResult: s => `Next race: ${setupText(s)}.`,
  ballotKeys: '[1-4] chassis  [5-9] rules  [v/Enter/Esc] back  [q] leave',
  viewKeys: '[Tab] next view (lobby / board / chronicle / replays)   [q] leave',
  // saved runs (Tab view): e = { at, seed, player: { handle }, race: { mode, startDepth, chassis, mods }, result: { place, outcome, best, ms, turns, kills } }
  replaysTitle: (n, page, pages) => `REPLAYS -- ${plural(n, 'saved run')}${pages > 1 ? ` (page ${page} of ${pages})` : ''}`,
  replaysEmpty: '  No replays yet. Finished races are saved here.',
  replaysHead: '       Date (UTC)   Racer          #  Result           Time  Turns  Seed   Setup',
  replayRow: (key, e, locked) => {
    const r = e.result, end = r.outcome === 'won' ? 'Surface' : `${{ dead: 'dead', quit: 'quit', left: 'left' }[r.outcome] || r.outcome} ${shortLoc(r.best)}`;
    const { chassis: c, mods, startDepth, mode } = e.race;
    const setup = [mode === 'daily' ? 'daily' : '', startDepth ? 'sprint' : '', c ? chassis[c].name.split(' ')[0] : '', mods ? `+${ruleLetters(mods)}` : ''].filter(Boolean).join(' ');
    return `  ${locked ? ' - ' : `[${key}]`}  ${e.at.slice(5, 16).replace('T', ' ')}  ${e.player.handle.padEnd(12)}  ${String(r.place).padStart(2)}  ${end.padEnd(11)}  ${clockTenths(r.ms).padStart(8)}  ${String(r.turns).padStart(5)}  ${hex(e.seed)}  ${setup}`.trimEnd();
  },
  replaysOther: n => `  ${plural(n, 'run')} from other game versions not shown.`,
  replayListKeys: paged => `[1-9] watch  ${paged ? '[n/p] page  ' : ''}[Tab] next view  [q] leave`,
  // row 31 while a replay plays; countdown: seconds until the viewer's own race starts, or 0
  replayHud: (e, v, countdown) => {
    const where = v.state === 3 ? 'Surface' : loc(v.depth);
    const status = v.done ? 'END' : v.paused ? 'PAUSED' : `${v.speed}x`;
    if (countdown) return ` REPLAY ${e.player.handle} | YOUR RACE STARTS IN ${countdown}`;
    return ` REPLAY ${e.player.handle} (${where}, ${clock(v.ms)}) ${status} | Space pause | 1/2/4 speed | b/Esc back | q leave`;
  },
  boardTitle: (date, seed) => `DAILY BOARD -- ${date} UTC (seed ${hex(seed)})`,
  boardEmpty: '  No ranked runs yet today.',
  boardEntry: e => `${e.handle.padEnd(14)}${e.outcome === 'won' ? `Surface in ${clock(e.ms)}` : `${loc(e.best)}, ${clock(e.ms)}`}, ${plural(e.turns, 'turn')}`,
  guest: 'Guest session -- connect with an SSH key to keep a record and rank on the daily board.',
  noStore: 'This server does not save records or daily boards.',
  profile: p => (p
    ? `Your record: ${plural(p.races, 'race')}, ${plural(p.wins, 'win')}${p.bestDepth === null ? '' : `, best ${loc(p.bestDepth)}`}${p.fastestWinMs === null ? '' : `, fastest win ${clock(p.fastestWinMs)}`}`
    : 'Your record: no races yet.'),
  chronicleTitle: last => (last ? `LAST RACE -- ${raceLabel(last)}` : 'LAST RACE'),
  chronicleEmpty: 'No race has finished since the server started.',
  chronicleHead: (r, c = {}, width = 96) => {
    const kills = r.kills ?? c.kills ?? 0;
    const turns = r.turns ?? c.turns ?? 0;
    const salv = c.salvaged ?? 0, lost = c.lost ?? 0, rec = c.recycled ?? 0;
    const killer = c.cause ? ` by ${c.cause}` : '';
    const endWide = (
      r.outcome === 'won' ? 'reached Surface' :
      r.outcome === 'dead' ? `destroyed at ${loc(r.depth)}` :
      r.outcome === 'quit' ? `gave up at ${loc(r.depth)}` :
      r.outcome === 'left' ? `disconnected at ${loc(r.depth)}` :
      r.outcome === 'crashed' ? `crashed at ${loc(r.depth)}` :
      loc(r.depth)
    ) + killer;
    const endShort = (
      r.outcome === 'won' ? 'Surface' :
      r.outcome === 'dead' ? `dead ${shortLoc(r.depth)}` :
      r.outcome === 'quit' ? `quit ${shortLoc(r.depth)}` :
      r.outcome === 'left' ? `left ${shortLoc(r.depth)}` :
      r.outcome === 'crashed' ? `crashed ${shortLoc(r.depth)}` :
      shortLoc(r.depth)
    ) + killer;
    const wide = `${r.place}. ${r.name}: ${endWide} -- ${plural(kills, 'kill')}, ${plural(turns, 'turn')}; salv ${salv}, lost ${lost}, rec ${rec}`;
    if (wide.length <= width) return wide;
    const mid = `${r.place}. ${r.name}: ${endShort} -- ${plural(kills, 'kill')}, ${plural(turns, 'turn')}; salv ${salv}, lost ${lost}, rec ${rec}`;
    if (mid.length <= width) return mid;
    const tight = `${r.place}. ${r.name}: ${endShort} -- ${kills}k ${turns}t; salv ${salv}, lost ${lost}, rec ${rec}`;
    if (tight.length <= width) return tight;
    return `${r.place}. ${r.name}: ${endShort} ${kills}k/${turns}t s${salv}/l${lost}/r${rec}`;
  },
  splits: (splits, ms, width = 93, start = 10) => {
    const reached = splits.filter(s => s.depth < start);   // the start depth is not a split
    const hasSurf = reached.some(s => s.depth === 0);
    const end = clock(ms || 0);
    const wide = `Splits: ${reached.length ? reached.map(s => `${shortLoc(s.depth)} ${clock(s.ms)}`).join('  ') : 'none'}${hasSurf ? '' : `  (end ${end})`}`;
    if (wide.length <= width) return wide;
    const med = `Splits: ${reached.length ? reached.map(s => `${shortLoc(s.depth)} ${clock(s.ms)}`).join(' ') : 'none'}${hasSurf ? '' : ` (end ${end})`}`;
    if (med.length <= width) return med;
    const compact = `Splits: ${reached.length ? reached.map(s => `${s.depth === 0 ? 'Surf' : s.depth}@${clock(s.ms)}`).join(' ') : 'none'}${hasSurf ? '' : ` (end ${end})`}`;
    if (compact.length <= width) return compact;
    return `Spl: ${reached.length ? reached.map(s => `${s.depth === 0 ? 'S' : s.depth}@${clock(s.ms)}`).join(' ') : 'none'}${hasSurf ? '' : ` end ${end}`}`;
  },
  loadout: (parts, width = 93) => {
    if (!parts.length) return 'Loadout: none';
    const full = `Loadout: ${parts.join(', ')}`;
    if (full.length <= width) return full;
    const trim = (p, cap) => (p.length <= cap ? p : cap <= 1 ? p.slice(0, 1) : `${p.slice(0, cap - 1).trimEnd()}.`);
    for (let cap = Math.max(...parts.map(p => p.length)) - 1; cap >= 1; cap--) {
      const line = `Loadout: ${parts.map(p => trim(p, cap)).join(', ')}`;
      if (line.length <= width) return line;
    }
    return `Loadout: ${parts.map(p => p.slice(0, 1)).join(', ')}`;
  },
  // post-race results table in the lobby: r is a lastResults row (place order)
  resultsHead: '  #  Racer         Result                        Time  Kills  Turns  Salvaged  Lost  Recycled',
  resultsRow: r => {
    const c = r.chronicle || {};
    const end = r.outcome === 'won' ? 'reached Surface' :
      r.outcome === 'dead' ? `destroyed at ${loc(r.depth)}` :
      r.outcome === 'quit' ? `gave up at ${loc(r.depth)}` :
      r.outcome === 'left' ? `disconnected at ${loc(r.depth)}` :
      r.outcome === 'crashed' ? `crashed at ${loc(r.depth)}` :
      loc(r.depth);
    return `  ${r.place}. ${r.name.padEnd(12)}  ${end.padEnd(24)}  ${clockTenths(r.ms).padStart(8)}  ${String(r.kills ?? 0).padStart(5)}  ${String(r.turns ?? 0).padStart(5)}  ${String(c.salvaged ?? 0).padStart(8)}  ${String(c.lost ?? 0).padStart(4)}  ${String(c.recycled ?? 0).padStart(8)}`;
  },
  countdown: s => `All ready -- starting in ${s}...`,
  autoStart: s => `2+ ready -- starting with ready players in ${s}s (ready up to join).`,
  needAll: 'Race starts when everyone is ready, or after 2+ stay ready for 30s (ready players only).',
  liveHeader: 'Live standings',
  lastHeader: last => `Last race -- ${raceLabel(last)}`,
  tooSmall: (c, r) => `Window is ${c}x${r} -- resize to at least 100x31 to play.`,
  full: 'This SCRAPCORE versus server is full. Try again later.\r\n',
  badPassword: 'Incorrect password.',
  needPassword: 'This server requires a password.',
  webFull: 'This SCRAPCORE versus server is full. Try again later.',
  bye: 'Thanks for racing SCRAPCORE.\r\n',
  hudLabel: 'RIVALS',
  hudNone: 'solo run -- no other racers',
  // split time against the viewer's own best run here: ms behind (+) or ahead (-), or 'new' past its last floor
  hudPb: d => (d === 'new' ? 'PB beaten' : `PB ${d < 0 ? '-' : '+'}${clock(Math.abs(d))}`),
  // rival line head (viewer's own place) and short-lived rival event ticker
  hudHead: (place, total) => `${placeOf(place, total)} | RIVALS`,
  hudHeadShort: (place, total) => placeOf(place, total),   // crowded line: place only
  // ev = { name, kind: 'climb' | 'won' | 'dead' | 'quit' | 'left' | 'crashed', depth }
  hudEvent: ev => {
    switch (ev.kind) {
      case 'climb': return `[${ev.name} reached ${shortLoc(ev.depth)}]`;
      case 'won': return `[${ev.name} surfaced!]`;
      case 'dead': return `[${ev.name} dead at ${shortLoc(ev.depth)}]`;
      case 'quit': return `[${ev.name} quit at ${shortLoc(ev.depth)}]`;
      case 'left': return `[${ev.name} left at ${shortLoc(ev.depth)}]`;
      case 'crashed': return `[${ev.name} crashed at ${shortLoc(ev.depth)}]`;
      default: return `[${ev.name} ${ev.kind} ${shortLoc(ev.depth)}]`;
    }
  },
  hudEventShort: ev => {
    switch (ev.kind) {
      case 'climb': return `[${ev.name} ->${shortLoc(ev.depth)}]`;
      case 'won': return `[${ev.name} SURF!]`;
      case 'dead': return `[${ev.name} DEAD]`;
      case 'quit': return `[${ev.name} QUIT]`;
      case 'left': return `[${ev.name} LEFT]`;
      case 'crashed': return `[${ev.name} CRASH]`;
      default: return `[${ev.name} ${ev.kind}]`;
    }
  },
  // standing rows: r = { name, outcome, best, depth, core, kills, turns, place }
  standing: r => {
    switch (r.outcome) {
      case 'won':
        return `${r.name}: reached Surface in ${plural(r.turns, 'turn')}, ${plural(r.kills, 'kill')}`;
      case 'dead':
        return `${r.name}: destroyed at ${loc(r.depth)} (${plural(r.kills, 'kill')}, ${plural(r.turns, 'turn')})`;
      case 'quit':
        return `${r.name}: gave up at ${loc(r.depth)} (${plural(r.kills, 'kill')}, ${plural(r.turns, 'turn')})`;
      case 'left':
        return `${r.name}: disconnected at ${loc(r.depth)}`;
      case 'crashed':
        return `${r.name}: crashed at ${loc(r.depth)}`;
      default:
        return `${r.name}: ${loc(r.depth)}, Core ${r.core}, ${plural(r.kills, 'kill')}`;
    }
  },
  // compact HUD cell for one rival
  hudCell: r => {
    switch (r.outcome) {
      case 'won': return `${r.name} SURFACED`;
      case 'dead': return `${r.name} X D${r.depth}`;
      case 'quit': case 'left': case 'crashed': return `${r.name} OUT D${r.depth}`;
      default: return `${r.name} D${r.depth} C${r.core}`;
    }
  },
};
