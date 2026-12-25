'use strict';
// Original SCRAPCORE 16x16 pixel art, and how a map cell from the server (server/layer.js) is put together from
// it: tile, tint of the cell's background color, then whatever stands on it.
// A sprite is 16 rows of 16 color letters ('.' clear), or of 8 letters that are mirrored to the right.
(root => {
  const INK = { k: '#0b0d12', D: '#222838', d: '#3a4358', s: '#66718c', l: '#a4afc6', w: '#f2f5fb', R: '#7d1f22', r: '#dd4a3f', o: '#f08a24', O: '#9a4f12', y: '#ffd84a', g: '#58d878', G: '#1f7340',
    c: '#58dfe6', C: '#1b7886', b: '#5a97f0', B: '#22407c', m: '#d468ec', M: '#6a2c80', n: '#8a6038', N: '#4e3522' };
  // Floor and wall colors of the three depth bands: Slag Vaults, Conduit Works, Intake Shafts.
  const BANDS = [
    { floor: '#1d1816', speck: '#2c2320', seam: '#15110f', wall: '#6b4a34', lit: '#94694a', dark: '#3d2a1e' },
    { floor: '#141b20', speck: '#1e2a30', seam: '#0f1418', wall: '#2f6470', lit: '#4a8c9a', dark: '#1b3b43' },
    { floor: '#181c26', speck: '#232a38', seam: '#11141c', wall: '#4d5a7a', lit: '#7483a8', dark: '#2c3448' },
  ];

  const ROBOTS = [null,
    ['........', '........', '..k.....', '.kck....', 'kccck...', '.kcCk.kk', '..kCkkcc', '...kkcww', '....kcwC', '....kcww', '.....kcc', '....kckk', '...kck..', '...kk...', '........', '........'],   // Flit
    ['........', '........', '........', '........', '....k..k', '...kykkO', '..kykOyy', '.kykOyyO', 'kyk.OyOy', '.kkOyyyy', '..ykOyyr', '.kykkOyy', '.kk.ykOO', '...kyk.k', '...kk...', '........'],   // Scuttler
    ['........', '......kk', '.....krr', '.....krw', '.....krr', '......kR', 'kkkkkkrr', 'ksllkrrr', 'kkkkkRrr', '....kRRr', '.....krr', '....krk.', '....krk.', '...krk..', '...kkk..', '........'],   // Rifler
    ['........', '.....kkk', '...kkmmm', '..kmmMMM', '..kmMwww', '.kmMwwkk', '.kmMwwkc', '.kmMwwkk', '..kmMwww', '..kmmMMM', '...kkmmm', '.....kkk', '.....ksl', '....ksll', '..kkssss', '..kkkkkk'],   // Watcher
    ['........', '..kkkkkk', '.klwwwww', '.klkkrrr', '.klwwwww', '..kkssss', 'kkllllll', 'klwlllss', 'klwllsss', 'kllkllll', '.kk.klll', '...kssss', '..kllkkk', '..kllk..', '.klllk..', '.kkkkk..'],   // Bulwark
    ['........', '.......k', '......km', '.....kmm', '....kmyk', '....kmmm', '...kMmmm', '..kmkMmm', '.kmk.kMm', '.kk..kmm', '....kmkM', '...kmk.k', '..kmk...', '..kmk...', '.kmmk...', '.kkkk...'],   // Stalker
    ['........', '......kk', '......ky', '.....kkk', '....kggg', '....kgww', '....kgwk', '....kggg', '..kkkGGG', '.klkGggg', '.kk.kgyy', '....kggg', '....kGGG', '....kgkk', '...kggk.', '...kkkk.'],   // Tinker
    ['........', '........', '......kk', '....kkgg', '...kgggg', '..kggwkg', '..kggkkg', '..kGgggg', '...kGGgg', '..kgkkGG', '.kgk.kgk', '.kgk.kgk', '..kgk.kg', '..kgk.kg', '...k...k', '........'],   // Leech
    ['........', '.......r', '......ko', '.......k', '....kkkk', '...kyyyy', '..kyOyyy', '..kyyyyk', '..kykkyy', '..kykkyy', '..kyyyyy', '..kOyyrr', '...kOOyy', '....kkkk', '...kyk..', '...kkk..'],   // Sapper
    ['..kk..kk', '.kookkoo', '.koOkkOo', '..kkrrrr', '.krrrrrr', 'krrkkrrr', 'krkyykrr', 'krkyykrr', 'krrkkrrr', 'krrrrrrr', 'kRkoyoyo', 'kRkyoyoy', 'kRRkkkkk', '.kRRRRRR', '.kkkkkkk', 'kssk.kss'],   // Kiln
    ['kkkkkkkk', 'kccccccc', 'kcCCCCCC', 'kcCkkkkk', 'kcCkwwkk', 'kcCkwrkk', 'kcCkkkkk', 'kcCCCCCC', 'kccccccc', 'kcCCyyCC', 'kcCyCCyC', 'kcCCyyCC', 'kccccccc', 'kkCCCCCC', '.kkkkkkk', 'klk..klk'],   // Hatch
  ];
  const PLAYER = ['........', '......kk', '.....kww', '....kwbb', '....kwbc', '....kwww', '.....kll', '..kkkooo', '.kwkoooo', '.klkoyyo', '.kk.kooo', '....klll', '....kwkk', '....kwk.', '...kwwk.', '...kkkk.'];
  // Parts by kind (the tier is the color of the terminal cell): '1' is that color, '2' its dark shade.
  const PARTS = [null,
    ['........', '........', '........', '....kkkk', '..kk1111', '.k112222', '.k12kkkk', 'k12kssss', 'k12kskks', 'k12kssss', '.k12kkkk', '.k112222', '..kk1111', '....kkkk', '........', '........'],   // propulsion
    ['........', '........', '......kk', '......kl', '....kkkk', '....k111', '....k122', '....k12w', '....k1ww', '....k12w', '....k122', '....k111', '....kkkk', '......kk', '........', '........'],   // power
    ['................', '................', '.............kk.', '............k1k.', '...........k12k.', '..........k12k..', '.........k12k...', '.....kk.k12k....', '....ks1k12k.....', '....k111sk......', '.....ks11k......', '....k2kskk......', '...k2k.k........', '...kk...........', '................', '................'],   // weapon
    ['........', '........', '........', '...kkkkk', '...k1111', '.kkk1222', '..sk12kk', '.kkk12kw', '..sk12kw', '.kkk12kk', '..sk1222', '.kkk1111', '...kkkkk', '........', '........', '........'],   // utility
    ['................', '................', '................', '................', '................', '.........kk.....', '....kk..kssk....', '...kddk.kdsk....', '...kdsdkkddk....', '....kdsk.kk.....', '..kkkkkkkkk.....', '.kdddkkssddk....', '.kdsdk.kddsk....', '..kkk...kkk.....', '................', '................'],   // scrap
  ];
  const WRECK = ['................', '................', '................', '................', '................', '.....k..........', '....kdk...kk....', '....kddkkkdk....', '..kkkdsddddkk...', '.kddkkdkkdsddk..', '.kdsdkkrkkdddk..', '..kddddkkddkk...', '...kkkkk.kkk....', '................', '................', '................'];
  const THINGS = {
    door: ['kkkkkkkk', 'knnnnnnn', 'knNNNNNN', 'knNnnnnn', 'knNnnnnn', 'knNnnnnn', 'knNNNNNN', 'knnnnnnk', 'knnnnnny', 'knNNNNNN', 'knNnnnnn', 'knNnnnnn', 'knNnnnnn', 'knNNNNNN', 'knnnnnnn', 'kkkkkkkk'],
    open: ['kkk.....', 'knk.....', 'knk.....', 'knk.....', 'knk.....', 'knk.....', 'knk.....', 'kyk.....', 'kyk.....', 'knk.....', 'knk.....', 'knk.....', 'knk.....', 'knk.....', 'knk.....', 'kkk.....'],
    stairs: ['................', '.kkkkkkkkkkkkkk.', '.kwwkkkkkkkkkkk.', '.kwwkkkkkkkkkkk.', '.kllllkkkkkkkkk.', '.kllllkkkkkkkkk.', '.klllwwkkkkkkkk.', '.kssslllkkkkkkk.', '.ksssllllkkkkkk.', '.ksssslllwwkkkk.', '.kddsssllllkkkk.', '.kdddssslllwwkk.', '.kddddsssllllkk.', '.kdddddssslllwk.', '.kkkkkkkkkkkkkk.', '................'],
    hatch: ['................', '..kkkkkkkkkkkk..', '.krrkkyykkyykkk.', '.krrkkyykkyykkk.', '.kkssssssssssk..', '.kysllllllllsyk.', '.kyslkkkkkklsyk.', '.kkslkrrrrklskk.', '.kkslkrrrrklskk.', '.kyslkkkkkklsyk.', '.kysllllllllsyk.', '.kkssssssssssk..', '.kkkyykkyykkrrk.', '.kkkyykkyykkrrk.', '..kkkkkkkkkkkk..', '................'],
    rubble: ['................', '................', '................', '......kk........', '.....kssk.......', '.....kddk..kk...', '..kk..kk..ksdk..', '.ksdk.....kddk..', '.kddk..kk..kk...', '..kk..kssk......', '.....ksddsk.....', '..k..kddddk.kk..', '.kdk..kkkk.ksdk.', '..k........kddk.', '............kk..', '................'],
    bay: ['kkkkkkkk', 'kGGGGGGG', 'kGkkkkkk', 'kGkddddd', 'kGkdssss', 'kGkdskkg', 'kGkdskgg', 'kGkdsggg', 'kGkdsggg', 'kGkdskgg', 'kGkdskkg', 'kGkdssss', 'kGkddddd', 'kGkkkkkk', 'kGGGGGGG', 'kkkkkkkk'],
    spent: ['kkkkkkkk', 'kddddddd', 'kdkkkkkk', 'kdkDDDDD', 'kdkDdddd', 'kdkDdkkD', 'kdkDdkDD', 'kdkDdDDD', 'kdkDdDDD', 'kdkDdkDD', 'kdkDdkkD', 'kdkDdddd', 'kdkDDDDD', 'kdkkkkkk', 'kddddddd', 'kkkkkkkk'],
    switchOff: ['................', '....kkkkkkkk....', '....kssssssk....', '....kskkkksk....', '....kskrrksk....', '....kskrrksk....', '....kskkkksk....', '....ksskkssk....', '....kssklssk....', '....ksskkssk....', '.....kkkkkk.....', '......kllk......', '......kyyk......', '......kyyk......', '......kkkk......', '................'],
    switchOn: ['......kkkk......', '......kyyk......', '......kyyk......', '......kllk......', '.....kkkkkk.....', '....ksskkssk....', '....kssklssk....', '....ksskkssk....', '....kskkkksk....', '....kskggksk....', '....kskggksk....', '....kskkkksk....', '....kssssssk....', '....kkkkkkkk....', '................', '................'],
    canister: ['........', '.....kkk', '.....kll', '....kkkk', '...krrrr', '...krRrr', '...kyyyy', '...kkykk', '...kykky', '...kyyyy', '...krrrr', '...krRrr', '...krRRR', '....kkkk', '........', '........'],
    term: ['........', '..kkkkkk', '..ksllll', '..kskkkk', '..kskCcc', '..kskcCC', '..kskccc', '..kskCCc', '..kskkkk', '..kssssg', '...kkkkk', '.....kdd', '...kkddd', '..kslsls', '..kkkkkk', '........'],
    termOff: ['........', '..kkkkkk', '..kddddd', '..kdkkkk', '..kdkDDD', '..kdkDkD', '..kdkDDD', '..kdkDDD', '..kdkkkk', '..kddddr', '...kkkkk', '.....kDD', '...kkDDD', '..kdDdDd', '..kkkkkk', '........'],
    breakerA: ['................', '...kkkkkkkkkk...', '...koooooooook..', '...kokkkkkkkok..', '...kokkkkykkok..', '...kokkkyykkok..', '...kokkyykkkok..', '...kokyyyyykok..', '...kokkkyykkok..', '...kokkyykkkok..', '...kokkykkkkok..', '...kokkkkkkkok..', '...kooooooooOk..', '...kkkkrrkkkk...', '......kkkk......', '................'],
    breakerB: ['................', '...kkkkkkkkkk...', '...kgggggggggk..', '...kgkkkkkkkgk..', '...kgkkkkykkgk..', '...kgkkkyykkgk..', '...kgkkyykkkgk..', '...kgkyyyyykgk..', '...kgkkkyykkgk..', '...kgkkyykkkgk..', '...kgkkykkkkgk..', '...kgkkkkkkkgk..', '...kggggggggGk..', '...kkkkggkkkk...', '......kkkk......', '................'],
    coolant: ['CCCCCCCCCCCCCCCC', 'CCCcccCCCCCCCCCC', 'CCcCCCcCCCCccCCC', 'CCCCCCCCCCcCCcCC', 'CCCCCCCCCCCCCCCC', 'CCCCCCCccCCCCCCC', 'cCCCCCcCCcCCCCCc', 'CCCCCCCCCCCCCCCC', 'CCcccCCCCCCCcccC', 'CcCCCcCCCCCcCCCc', 'CCCCCCCCwCCCCCCC', 'CCCCCCCCCCCCCCCC', 'CCCCCCcccCCCCCCC', 'ccCCCcCCCcCCCCcc', 'CCCCCCCCCCCCCCCC', 'CCCCCCCCCCCCCCCC'],
    glass: ['ssssssssssssssss', 'sbbbbbbbbbbbbbbs', 'sbwbbbbbbbbbbbBs', 'sbbwbbbbbbbbwbBs', 'sbbbbbbbbbbwbbBs', 'sbbbbbbbbbwbbbBs', 'sbbbbbbbbwbbbbBs', 'sbbbbbbbwbbbbbBs', 'sbbbbbbwbbbbbbBs', 'sbbbbbwbbbbwbbBs', 'sbbbbwbbbbwbbbBs', 'sbbbbbbbbwbbbbBs', 'sbbbbbbbwbbbbbBs', 'sbbbbbbbbbbbbwBs', 'sbBBBBBBBBBBBBBs', 'ssssssssssssssss'],
    conduit: ['................', 'kkkkkkkkkkkkkkkk', 'dyyydddyyydddyyy', 'kkkkkkkkkkkkkkkk', '......y.........', '.....yw....y....', '....yy....yw....', 'kkkkkyykkyykkkkk', 'dyyydddywyydddyy', 'kkkkkkkykkkkkkkk', '......y.........', '................', 'kkkkkkkkkkkkkkkk', 'dyyydddyyydddyyy', 'kkkkkkkkkkkkkkkk', '................'],
    conduitOff: ['................', 'kkkkkkkkkkkkkkkk', 'dsssdddsssdddsss', 'kkkkkkkkkkkkkkkk', '................', '................', '................', 'kkkkkkkkkkkkkkkk', 'dsssdddsssdddsss', 'kkkkkkkkkkkkkkkk', '................', '................', 'kkkkkkkkkkkkkkkk', 'dsssdddsssdddsss', 'kkkkkkkkkkkkkkkk', '................'],
    magnet: ['........', '.kkkkkkk', '.kdddddd', '.kdkkkkk', '.kdkMMMM', '.kdkMkkk', '.kdkMkmm', '.kdkMkmm', '.kdkMkmk', '.kdkMkmk', '.kdkMkwk', '.kdkMkkk', '.kdkMMMM', '.kdkkkkk', '.kkkkkkk', '........'],
    grate: ['kkkkkkkkkkkkkkkk', 'knnnnnknnnnnnknk', 'knkknkkknkknkkkk', 'knkkkkkknkknkkkk', 'knnknnknnnnnnknk', 'kkkkkkkkkkkkkkkk', 'knkknkkknkknkknk', 'knkknkkkkkknkknk', 'knnnnnknnkknnknk', 'kkkkkkkkkkkkkkkk', 'kkkknkkknkknkknk', 'knkknkkknkknkknk', 'knnnnnknnnnnnknk', 'knkkkkkknkkkkknk', 'knkknkkknkknkknk', 'kkkkkkkkkkkkkkkk'],
    breach: ['................', '...kkkk..kkkk...', '..kNNkkkkkNNkk..', '.kNkkkkkkkkkkNk.', '.kNkkkkkkkkkkkNk', 'kNkkkkkkkkkkkkNk', 'kNkkkkkkkkkkkkk.', '.kkkkkkkkkkkkkk.', '.kkkkkkkkkkkkkNk', 'kNkkkkkkkkkkkkNk', 'kNkkkkkkkkkkkkk.', '.kNkkkkkkkkkkNk.', '.kNNkkkkkkkkNNk.', '..kkNNkkkkNNkk..', '....kkkkkkkk....', '................'],
    gate: ['kkkkkkkkkkkkkkkk', 'kyykkyykkyykkyyk', 'kkkkkkkkkkkkkkkk', '.kbk.kbk.kbk.kbk', '.kck.kck.kck.kck', '.kbk.kbk.kbk.kbk', '.kck.kck.kck.kck', 'kwbwkwbwkwbwkwbk', '.kck.kck.kck.kck', '.kbk.kbk.kbk.kbk', '.kck.kck.kck.kck', '.kbk.kbk.kbk.kbk', '.kck.kck.kck.kck', 'kkkkkkkkkkkkkkkk', 'kyykkyykkyykkyyk', 'kkkkkkkkkkkkkkkk'],
    gateOpen: ['kkkkkkkkkkkkkkkk', 'kggkkggkkggkkggk', 'kkkkkkkkkkkkkkkk', '.k............k.', '................', '................', '................', '................', '................', '................', '................', '................', '.k............k.', 'kkkkkkkkkkkkkkkk', 'kggkkggkkggkkggk', 'kkkkkkkkkkkkkkkk'],
  };
  // Render kind (RK_*, games/scrap/src/defs.ap) -> what lies on the floor there. Walls are drawn from their joins.
  const BY_KIND = { 3: 'door', 4: 'open', 5: 'stairs', 6: 'rubble', 7: 'bay', 26: 'spent', 27: 'switchOff', 28: 'switchOn', 29: 'hatch', 30: 'canister', 32: 'term', 33: 'termOff', 34: 'breakerA', 35: 'breakerB',
    36: 'coolant', 37: 'glass', 38: 'conduit', 39: 'magnet', 40: 'grate', 41: 'conduitOff', 42: 'gateOpen', 43: 'breach', 45: 'gate' };
  const WALL0 = 8, ROCK = 0, WALL = 2, ACCENT_A = 24;
  const DARK = 63, OVER = { PLAYER: 1, ROBOT: 2, ITEM: 3, WRECK: 4, GHOST: 5, GLYPH: 6 };

  const cache = new Map();
  function make(key, paint) {
    if (!cache.has(key)) {
      const c = document.createElement('canvas');
      c.width = c.height = 16;
      paint(c.getContext('2d'));
      cache.set(key, c);
    }
    return cache.get(key);
  }
  function pixels(g, rows, extra = {}) {
    rows.forEach((row, y) => {
      const full = row.length === 16 ? row : row + [...row].reverse().join('');
      [...full].forEach((ch, x) => { if (ch !== '.') { g.fillStyle = extra[ch] || INK[ch]; g.fillRect(x, y, 1, 1); } });
    });
  }
  const shade = (hex, f) => `#${[1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('')}`;

  // Four floors per band, picked by position, so rooms do not look tiled.
  function floor(g, b, n) {
    g.fillStyle = b.floor; g.fillRect(0, 0, 16, 16);
    g.fillStyle = b.seam; g.fillRect(0, 15, 16, 1); g.fillRect(15, 0, 1, 16);
    g.fillStyle = b.speck;
    for (const [x, y] of [[[2, 2], [12, 2], [2, 12], [12, 12]], [[7, 7], [8, 7], [3, 11]], [[4, 5], [5, 5], [6, 5], [10, 10]], [[11, 4], [5, 9], [6, 10]]][n]) g.fillRect(x, y, 1, 1);
  }
  // Accent floors: a drain and a hazard-striped plate.
  function accent(g, b, second) {
    floor(g, b, 0);
    g.fillStyle = b.dark;
    if (second) for (let i = 0; i < 4; i++) g.fillRect(3 + i * 3, 6 + (i & 1), 2, 4); else { g.fillRect(4, 4, 8, 8); g.fillStyle = b.seam; for (let y = 5; y < 11; y += 2) g.fillRect(5, y, 6, 1); }
  }
  // Joins: bit 0 up, 1 right, 2 down, 3 left. Masks the text draws as one line are one wall here too.
  function wall(g, b, mask) {
    if (mask === 1 || mask === 4) mask = 5;
    if (mask === 2 || mask === 8) mask = 10;
    g.fillStyle = b.wall; g.fillRect(0, 0, 16, 16);
    g.fillStyle = b.dark;
    for (const [x, y, w] of [[0, 5, 16], [0, 11, 16]]) g.fillRect(x, y, w, 1);
    g.fillRect(7, 0, 1, 5); g.fillRect(3, 6, 1, 5); g.fillRect(11, 6, 1, 5); g.fillRect(7, 12, 1, 4);
    g.fillStyle = b.lit;
    if (!(mask & 1)) g.fillRect(0, 0, 16, 2);
    if (!(mask & 8)) g.fillRect(0, 0, 2, 16);
    g.fillStyle = b.dark;
    if (!(mask & 4)) g.fillRect(0, 13, 16, 3);
    if (!(mask & 2)) g.fillRect(14, 0, 2, 16);
  }

  function base(kind, band, x, y) {
    const b = BANDS[band], n = (x * 7 + y * 13 + (x ^ y)) & 3;
    if (kind === ROCK) return make(`rock${band}`, g => { g.fillStyle = b.dark; g.fillRect(0, 0, 16, 16); g.fillStyle = b.seam; for (let i = 0; i < 16; i += 2) g.fillRect((i * 5) % 16, i, 5, 1); });
    if (kind === WALL || (kind >= WALL0 && kind < WALL0 + 16)) { const mask = kind === WALL ? 0 : kind - WALL0; return make(`wall${band},${mask}`, g => wall(g, b, mask)); }
    if (kind === ACCENT_A || kind === ACCENT_A + 1) return make(`accent${band},${kind}`, g => accent(g, b, kind > ACCENT_A));
    const name = BY_KIND[kind];
    return make(`${name || 'floor'}${band},${n}`, g => { floor(g, b, n); if (name) pixels(g, THINGS[name]); });
  }

  const sprite = (key, rows, extra) => make(key, g => pixels(g, rows, extra));

  // Draw map cell v (server/layer.js) at tile (x, y), `unit` pixels wide. cell: the same place in the terminal.
  function drawTile(ctx, v, cell, band, x, y, unit, dark) {
    const px = x * unit, py = y * unit, tile = v & 63, over = (v >> 7) & 7, id = (v >> 10) & 15;
    const put = img => ctx.drawImage(img, px, py, unit, unit);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = dark;
    ctx.fillRect(px, py, unit, unit);
    if (tile !== DARK) {
      put(base(tile - 1, band, x, y));
      if (!(v & 64)) { ctx.globalAlpha = .62; ctx.fillStyle = '#0c1020'; ctx.fillRect(px, py, unit, unit); ctx.globalAlpha = 1; }
    }
    if (v & 1 << 17) { ctx.globalAlpha = .55; ctx.fillStyle = cell.bg; ctx.fillRect(px, py, unit, unit); ctx.globalAlpha = 1; }
    if (over === OVER.PLAYER) put(sprite('player', PLAYER));
    else if (over === OVER.ROBOT) {
      if (v & 1 << 15) ctx.globalAlpha = .6;
      put(sprite(`robot${id}`, ROBOTS[id]));
      ctx.globalAlpha = 1;
      if (v & 1 << 14) { ctx.fillStyle = INK.g; const s = Math.max(1, Math.round(unit / 16)); for (let i = 0; i < 3; i++) ctx.fillRect(px + s * (1 + 3 * i), py + s, 2 * s, s); }
    } else if (over === OVER.ITEM) {
      put(sprite(`part${id}${cell.fg}`, PARTS[id], { 1: cell.fg, 2: shade(cell.fg, .55) }));
    } else if (over === OVER.WRECK) put(sprite('wreck', WRECK));
    else if (over === OVER.GHOST) { ctx.globalAlpha = .55; put(sprite(`ghost${cell.fg}`, PLAYER, Object.fromEntries('wlboyc'.split('').map((k, i) => [k, shade(cell.fg, i < 2 ? 1 : .7)])))); ctx.globalAlpha = 1; }
    else if (over === OVER.GLYPH) root.ScrapScreen.drawCell(ctx, cell, px + unit / 4, py, unit / 2, unit, false);
    if (v & 1 << 18) {   // brackets in the corners
      const s = Math.max(1, Math.round(unit / 16)), l = 4 * s, e = unit - s;
      ctx.fillStyle = '#ffffff';
      for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { ctx.fillRect(px + (cx ? unit - l : 0), py + (cy ? e : 0), l, s); ctx.fillRect(px + (cx ? e : 0), py + (cy ? unit - l : 0), s, l); }
    }
  }

  root.ScrapSprites = { drawTile, ROBOTS, PLAYER, PARTS, WRECK, THINGS, BY_KIND, INK };
})(globalThis);
