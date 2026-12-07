// خيوط: سيرفر اللعب المباشر. يشغّل صفحة اللعبة ويزامن الغرف عبر WebSocket.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const LV = require("./words");

const PORT = process.env.PORT || 3000;
const MAX_OPS = 4;
const FIRST_CLUE_MS = +process.env.FIRST_MS || 3 * 60 * 1000; // وقت أول قائد في الجولة
const TURN_MS = +process.env.TURN_MS || 2 * 60 * 1000;       // وقت كل قائد بعده، ووقت تخمين الفريق
const rooms = new Map();

// ---------- صفحات ثابتة ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webp": "image/webp" };
const PUB = path.join(__dirname, "public");
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || "/").split("?")[0]);
  if (url === "/health") { res.writeHead(200); return res.end("ok"); }
  const file = path.normalize(path.join(PUB, url === "/" ? "index.html" : url));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      // أي مسار غير معروف يرجع للصفحة الرئيسية
      return fs.readFile(path.join(PUB, "index.html"), (e2, d2) => {
        if (e2) { res.writeHead(404); return res.end("not found"); }
        res.writeHead(200, { "Content-Type": TYPES[".html"] }); res.end(d2);
      });
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  });
});

// ---------- منطق اللعبة ----------
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => { let c; do { c = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join(""); } while (rooms.has(c)); return c; };
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const other = t => (t === "b" ? "r" : "b");
const TN = { b: "الأزرق", r: "الأحمر" };

function makeRoom(lv) {
  const code = newCode();
  const room = { code, lv: String(lv || 2), players: new Map(), host: null, mode: "online", phase: "lobby", words: [], key: [], rev: [], first: "b", turn: "b", clue: null, left: 0, pins: [], clues: [], art: [], deadline: 0, timer: null, log: [], win: null, why: "", touched: Date.now() };
  rooms.set(code, room);
  return room;
}

const SEEN_MAX = 6000;
// اللوحة تنبني من مجموعات صغيرة مترابطة (٢-٣ كلمات من نفس التصنيف) عشان يسهل الربط بينها،
// ونحدد كم كلمة من المتوسط والصعب تدخل، والباقي كلمات يومية سهلة.
const CAPS = { 1: { m: 0, h: 0 }, 2: { m: 7, h: 0 }, 3: { m: 6, h: 7 } };
function pickBoard(pool, lv) {
  const caps = { e: 25, ...CAPS[lv] }, used = { e: 0, m: 0, h: 0 }, groups = new Map();
  for (const w of shuffle(pool)) {
    const c = (LV.info.get(w) || { c: "?" }).c;
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(w);
  }
  // نمشي على الكلمات بترتيب عشوائي (فالتصنيف الكبير يطلع أكثر من الصغير)،
  // وكل ما اخترنا كلمة نجيب معها ١-٢ من نفس تصنيفها
  const out = [], taken = new Set();
  for (const w of shuffle(pool)) {
    if (out.length >= 25) break;
    if (taken.has(w)) continue;
    const { c, t } = LV.info.get(w) || { c: "?", t: "e" };
    const g = groups.get(c).filter(x => !taken.has(x));
    const k = Math.min(2 + crypto.randomInt(2), g.length, 25 - out.length, caps[t] - used[t]);
    if (k <= 0) continue;
    for (const x of [w, ...g.filter(x => x !== w)].slice(0, k)) { out.push(x); taken.add(x); }
    used[t] += k;
  }
  for (const w of pool) if (out.length < 25 && !taken.has(w)) { out.push(w); taken.add(w); }
  return shuffle(out);
}

function newBoard(room) {
  // نختار كلمات ما شافها أحد في الغرفة: لا في جولات هذي الغرفة ولا في ألعاب اللاعبين القديمة
  const all = LV[room.lv].w, used = room.used || (room.used = new Set());
  const seenBy = new Set();
  for (const p of room.players.values()) for (const w of p.seen || []) seenBy.add(w);
  let pool = all.filter(w => !used.has(w) && !seenBy.has(w));
  if (pool.length < 25) pool = all.filter(w => !used.has(w));      // خلصت الجديدة على اللاعبين
  let words = pickBoard(pool, room.lv);
  if (words.length < 25) {                                          // خلصت القائمة كلها: نكمل الباقي ونبدأ دورة جديدة
    used.clear();
    words = words.concat(shuffle(all.filter(w => !words.includes(w))).slice(0, 25 - words.length));
  }
  for (const w of words) used.add(w);
  const first = crypto.randomInt(2) ? "b" : "r";
  room.words = words;
  room.key = shuffle([...Array(9).fill(first), ...Array(8).fill(other(first)), "k", ...Array(7).fill("n")]);
  room.rev = Array(25).fill(false);
  const pics = { r: shuffle([1,2,3,4,5,6,7,8,9]), b: shuffle([1,2,3,4,5,6,7,8,9]), n: shuffle([1,2,3,4,5,6,7,8,9]) };
  room.art = room.key.map(k => (k === "k" ? "k1" : k + pics[k].pop()));
  room.first = first; room.turn = first; room.clue = null; room.left = 0; room.pins = [];
  room.log = [`بدأت جولة جديدة (${LV[room.lv].n}). يبدأ الفريق ${TN[first]}.`];
  room.win = null; room.why = ""; room.clues = []; room.phase = "play";
  setTimer(room, FIRST_CLUE_MS);
}

function setTimer(room, ms) {
  clearTimeout(room.timer);
  if (!ms) { room.deadline = 0; room.timer = null; return; }
  room.deadline = Date.now() + ms;
  room.timer = setTimeout(() => {
    if (room.phase !== "play") return;
    endTurn(room, room.clue ? `خلص وقت الفريق ${TN[room.turn]}.` : `خلص وقت قائد ${TN[room.turn]} قبل ما يعطي كلمة.`);
    broadcast(room);
  }, ms);
}

const remaining = (room, t) => room.key.filter((k, i) => k === t && !room.rev[i]).length;
const seats = (room, team, role) => [...room.players.values()].filter(p => p.team === team && p.role === role);

function viewFor(room, me) {
  const isLeader = me.role === "leader";
  const over = room.phase === "over";
  return {
    t: "state",
    code: room.code, lv: room.lv, mode: room.mode, phase: room.phase, host: room.host, me: me.id,
    levels: Object.fromEntries(Object.entries(LV).map(([k, v]) => [k, { n: v.n, d: v.d }])),
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, team: p.team, role: p.role, online: p.sockets.size > 0 })),
    words: room.words,
    key: room.key.map((k, i) => (room.rev[i] || over || (isLeader && room.phase !== "lobby") ? k : null)),
    art: room.art.map((a, i) => (room.rev[i] ? a : null)),
    deadline: room.deadline, now: Date.now(), firstMs: FIRST_CLUE_MS, turnMs: TURN_MS,
    rev: room.rev, first: room.first, turn: room.turn, clue: room.clue, left: room.left, pins: room.pins,
    clues: room.clues, log: room.log.slice(-40), win: room.win, why: room.why,
    left_b: room.phase === "lobby" ? 0 : remaining(room, "b"), left_r: room.phase === "lobby" ? 0 : remaining(room, "r")
  };
}

function broadcast(room) {
  room.touched = Date.now();
  for (const p of room.players.values()) {
    const msg = JSON.stringify(viewFor(room, p));
    for (const ws of p.sockets) if (ws.readyState === 1) ws.send(msg);
  }
}


function endTurn(room, note) {
  if (note) room.log.push(note);
  room.turn = other(room.turn); room.clue = null; room.left = 0; room.pins = [];
  setTimer(room, TURN_MS);
}

function reveal(room, i, by) {
  if (room.rev[i] || room.phase !== "play") return;
  room.rev = room.rev.slice(); room.rev[i] = true; room.pins = room.pins.filter(x => x.i !== i);
  const k = room.key[i], w = room.words[i], me = room.turn;
  const cur = room.clues[room.clues.length - 1];
  if (cur && cur.team === me) cur.g.push({ w, k });
  room.log.push(`${by.name} (${TN[me]}) كشف «${w}»: ${k === "n" ? "محايد" : k === "k" ? "البطاقة السوداء" : TN[k]}`);
  if (k === "k") { room.win = other(me); room.why = `الفريق ${TN[me]} كشف البطاقة السوداء «${w}».`; room.phase = "over"; setTimer(room, 0); return; }
  for (const t of ["b", "r"]) if (!remaining(room, t)) { room.win = t; room.why = `الفريق ${TN[t]} كشف كل بطاقاته.`; room.phase = "over"; setTimer(room, 0); return; }
  if (k !== me) return endTurn(room, `انتهى دور الفريق ${TN[me]}.`);
  room.left--;
  if (room.left <= 0) endTurn(room, `خلصت تخمينات الفريق ${TN[me]}.`);
}

// ---------- الرسائل ----------
function handle(ws, msg) {
  const t = msg.t;
  if (t === "create" || t === "join") {
    const name = clean(msg.name, 20);
    if (!name) return err(ws, "اكتب اسمك أولًا.");
    let room;
    if (t === "create") room = makeRoom(msg.lv);
    else {
      room = rooms.get(clean(msg.code, 6).toUpperCase());
      if (!room) return err(ws, "ما لقينا غرفة بهذا الرمز.");
    }
    const pid = clean(msg.pid, 40) || crypto.randomUUID();
    let p = room.players.get(pid);
    if (!p) {
      if (room.players.size >= 20) return err(ws, "الغرفة ممتلئة.");
      p = { id: pid, name, team: null, role: null, sockets: new Set() };
      room.players.set(pid, p);
      room.log.push(`${name} دخل الغرفة.`);
    } else p.name = name;
    // الكلمات اللي شافها هذا اللاعب في ألعابه القديمة (محفوظة في جهازه)
    if (Array.isArray(msg.seen)) p.seen = msg.seen.slice(-SEEN_MAX).filter(w => typeof w === "string" && w.length <= 40);
    if (!room.host || !room.players.has(room.host)) room.host = pid;
    leave(ws);
    ws.room = room; ws.player = p; p.sockets.add(ws);
    ws.send(JSON.stringify({ t: "joined", code: room.code, pid }));
    return broadcast(room);
  }

  const room = ws.room, p = ws.player;
  if (!room || !p) return err(ws, "لست داخل غرفة.");

  if (t === "seat") {
    if (msg.role === "ctrl") {
      if (room.mode !== "single") return err(ws, "شاشة العرض متاحة بس في وضع الشاشة الواحدة.");
      if (p.role === "leader" && room.phase === "play") return err(ws, "القائد ما يقدر يغيّر مكانه وسط الجولة.");
      if (seats(room, null, "ctrl").some(x => x.id !== p.id)) return err(ws, "فيه شاشة عرض موجودة.");
      p.team = null; p.role = "ctrl";
      return broadcast(room);
    }
    const team = msg.team === "b" || msg.team === "r" ? msg.team : null;
    const role = msg.role === "leader" || msg.role === "op" ? msg.role : null;
    if (team && role) {
      if (role === "op" && room.mode === "single") return err(ws, "في وضع الشاشة الواحدة ما فيه لاعبين، بس قائدين وشاشة عرض.");
      if (room.phase === "play" && p.team && p.role === "leader" && role !== "leader") return err(ws, "القائد ما يقدر يغيّر مكانه وسط الجولة.");
      if (room.phase === "play" && role === "leader" && !(p.team === team && p.role === "leader")) return err(ws, "ما تقدر تصير قائد وسط الجولة.");
      if (role === "leader" && seats(room, team, "leader").some(x => x.id !== p.id)) return err(ws, "هذا الفريق عنده قائد.");
      if (role === "op" && seats(room, team, "op").filter(x => x.id !== p.id).length >= MAX_OPS) return err(ws, "الفريق مكتمل (4 لاعبين).");
      p.team = team; p.role = role;
    } else {
      if (room.phase === "play" && p.role === "leader") return err(ws, "القائد ما يقدر يطلع وسط الجولة.");
      p.team = null; p.role = null;
    }
    return broadcast(room);
  }

  if (t === "mode") {
    const mode = msg.mode === "single" ? "single" : "online";
    if (room.phase === "play") return err(ws, "غيّر الوضع بعد ما تخلص الجولة.");
    room.mode = mode;
    for (const x of room.players.values()) {
      if (mode === "single" && x.role === "op") { x.team = null; x.role = null; }
      if (mode === "online" && x.role === "ctrl") { x.team = null; x.role = null; }
    }
    return broadcast(room);
  }

  if (t === "lv") {
    if (!LV[msg.lv]) return;
    if (room.phase === "play") return err(ws, "غيّر المستوى بعد ما تخلص الجولة.");
    room.lv = String(msg.lv); return broadcast(room);
  }

  if (t === "start") {
    if (room.phase === "play") return;
    for (const tm of ["b", "r"]) {
      if (!seats(room, tm, "leader").length) return err(ws, `الفريق ${TN[tm]} يحتاج قائد.`);
      if (room.mode === "online" && !seats(room, tm, "op").length) return err(ws, `الفريق ${TN[tm]} يحتاج لاعب واحد على الأقل.`);
    }
    if (room.mode === "single" && !seats(room, null, "ctrl").length) return err(ws, "لازم أحد يفتح شاشة العرض (التلفاز).");
    newBoard(room); return broadcast(room);
  }

  if (t === "lobby") {
    if (room.phase === "play" && room.host !== p.id) return err(ws, "صاحب الغرفة بس يقدر يوقف الجولة.");
    setTimer(room, 0); room.phase = "lobby"; room.words = []; room.key = []; room.rev = []; room.win = null; room.clue = null; room.pins = []; room.clues = [];
    return broadcast(room);
  }

  // تجديد الكلمات: للقائد بس، وقبل أول كلمة ربط (بعدها يصير غش لأن القائد يشوف الألوان)
  if (t === "reroll") {
    if (room.phase !== "play") return;
    if (p.role !== "leader") return err(ws, "القائد بس يقدر يجدد الكلمات.");
    if (room.clue || room.clues.length || room.rev.some(Boolean)) return err(ws, "ما يصلح تجدد بعد ما بدأ اللعب.");
    newBoard(room);
    room.log.push(`قائد ${TN[p.team]} ${p.name} جدّد الكلمات.`);
    return broadcast(room);
  }

  if (room.phase !== "play") return;
  const myTurn = p.team === room.turn;
  // في الوضع الأونلاين يخمّن لاعبين الفريق، وفي وضع الشاشة الواحدة شاشة العرض تخمّن للفريقين
  const canGuess = room.mode === "single" ? p.role === "ctrl" : myTurn && p.role === "op";

  if (t === "clue") {
    if (!(myTurn && p.role === "leader")) return err(ws, "قائد الفريق اللي عليه الدور بس يعطي الكلمة.");
    if (room.clue) return err(ws, "فيه كلمة معتمدة لهذا الدور.");
    const w = clean(msg.w, 24), n = Math.max(0, Math.min(9, parseInt(msg.n, 10) || 0));
    if (!w) return err(ws, "اكتب كلمة الربط.");
    if (room.words.some((x, i) => !room.rev[i] && x === w)) return err(ws, "ما يصلح تعطي كلمة موجودة في اللوحة.");
    room.clues.push({ team: room.turn, by: p.name, w, n, g: [] });
    room.clue = { w, n }; room.left = n === 0 ? 25 : n + 1;
    setTimer(room, TURN_MS);
    room.log.push(`قائد ${TN[room.turn]} ${p.name}: «${w}» ${n}`);
    return broadcast(room);
  }

  if (t === "pick") {
    const i = parseInt(msg.i, 10);
    if (!(i >= 0 && i < 25) || room.rev[i]) return;
    if (!canGuess) return err(ws, "مو دورك تخمّن.");
    if (!room.clue) return err(ws, "انتظر قائدكم يعطي الكلمة.");
    // أول ضغطة تحط دبوس، والضغطة الثانية على بطاقة فيها دبوس تكشفها
    if (room.pins.some(x => x.i === i)) reveal(room, i, p);
    else room.pins.push({ i, by: p.id });
    return broadcast(room);
  }

  if (t === "end") {
    if (!canGuess || !room.clue) return;
    endTurn(room, `${p.name} أنهى دور الفريق ${TN[room.turn]}.`);
    return broadcast(room);
  }

  if (t === "unpin") {
    const i = parseInt(msg.i, 10);
    if (!canGuess) return;
    room.pins = room.pins.filter(x => x.i !== i);
    return broadcast(room);
  }
}

function err(ws, text) { if (ws.readyState === 1) ws.send(JSON.stringify({ t: "error", text })); }

function leave(ws) {
  const room = ws.room, p = ws.player;
  if (!room || !p) return;
  p.sockets.delete(ws);
  ws.room = null; ws.player = null;
  broadcast(room);
}

const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 256 * 1024 });
wss.on("connection", ws => {
  ws.alive = true;
  ws.on("pong", () => (ws.alive = true));
  ws.on("message", data => {
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg && typeof msg === "object") { try { handle(ws, msg); } catch (e) { console.error(e); err(ws, "صار خطأ في السيرفر."); } }
  });
  ws.on("close", () => leave(ws));
});

// نبض للاتصالات وتنظيف الغرف المهجورة
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
  const now = Date.now();
  for (const [code, room] of rooms) {
    const online = [...room.players.values()].some(p => p.sockets.size);
    if (!online && now - room.touched > 2 * 60 * 60 * 1000) { clearTimeout(room.timer); rooms.delete(code); }
  }
}, 30000);

server.listen(PORT, () => console.log(`خيوط شغّال على http://localhost:${PORT}`));
