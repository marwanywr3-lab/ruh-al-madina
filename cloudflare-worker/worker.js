// بلبل Location — online room server (Cloudflare Durable Objects).
// Region-majority gameplay: the chooser captain picks one of the 13
// regions; each region needs N questions by size and difficulty
// (cities.js REGIONS_META base + neededForDifficulty). A correct answer
// is +1 progress in the region and +10 points; a wrong answer opens a
// steal to the other captains; a question nobody gets still counts as
// answered. When the questions complete — or earlier, once the leader
// mathematically cannot be caught — the majority team takes the whole
// region and its bonus (base*10). A tie at completion extends the
// region by one tiebreak question at a time until there is a majority.
// Server-authoritative game state. The 600-question bank lives here
// (questions.js) so the correct answer never reaches player/display
// phones before the reveal; the host view includes it (TV host controls).
// Roles: host (full control), captain (one per team: picks region +
// answers), member (spectates from own phone), display (big screen).
import { QUESTIONS } from "./questions.js";
import { REGIONS_META, neededForDifficulty } from "./cities.js";

const ALLOWED_ORIGINS = new Set([
  "https://marwanywr3-lab.github.io",
]);
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_PLAYERS = 80;
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;
const TEAM_COLORS = ["#EF476F", "#118AB2", "#FF8C42", "#7B2CBF"];
const TEAM_NAMES = ["فريق الهلال", "فريق النجوم", "فريق الفوانيس", "فريق السحور"];
const CORRECT_POINTS = 10; // per correct answer, on top of region bonus
const DIFFICULTY_LEVEL = { easy: 1, medium: 2, hard: 3 }; // bank field `d`
const DIFFICULTY_LABEL = { easy: "سهل", medium: "متوسط", hard: "صعب" };
const TOTAL_QUESTIONS = Object.values(QUESTIONS).reduce((s, list) => s + list.length, 0);
function cleanDifficulty(value) {
  return value === "easy" || value === "hard" ? value : "medium";
}
// Episode question cap: settings.limit 999 (default) = play until every
// region is taken; a smaller limit ends the episode after that many
// resolved questions even with regions still open.
function questionLimitFor(settings) {
  return settings.limit >= 999 ? null : settings.limit;
}
function freshRegions(settings, teamCount) {
  const regions = {};
  for (const meta of REGIONS_META) {
    regions[meta.id] = {
      needed: neededForDifficulty(meta.base, settings.difficulty),
      answered: 0,
      progress: Array.from({ length: teamCount }, () => 0),
      owner: null, // team index once taken
      bonus: meta.bonus,
    };
  }
  return regions;
}
function totalNeeded(regions) {
  return Object.values(regions).reduce((s, r) => s + r.needed, 0);
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  let allowed = "";
  if (ALLOWED_ORIGINS.has(origin)) allowed = origin;
  else if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) allowed = origin;
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, X-Host-Token, X-Player-Id, X-Player-Token",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowed) headers["Access-Control-Allow-Origin"] = allowed;
  return headers;
}
function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
function errorJson(request, status, code, message) {
  return json(request, { ok: false, error: code, message }, status);
}
function randomInt(min, max) {
  const range = max - min + 1;
  const limit = Math.floor(0x100000000 / range) * range;
  const values = new Uint32Array(1);
  do crypto.getRandomValues(values); while (values[0] >= limit);
  return min + (values[0] % range);
}
function randomCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}
function randomToken(bytes = 24) {
  const raw = new Uint8Array(bytes);
  crypto.getRandomValues(raw);
  let binary = "";
  for (const b of raw) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text || "")));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function cleanText(value, max) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function cleanColor(value, fallback) {
  const c = String(value || "");
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback;
}
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(0, i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
async function readJson(request) {
  const text = await request.text();
  if (text.length > 32768) throw Object.assign(new Error("too large"), { status: 413, code: "too_large" });
  if (!text.trim()) return {};
  try { return JSON.parse(text); }
  catch { throw Object.assign(new Error("bad json"), { status: 400, code: "bad_json" }); }
}
const fail = (msg) => { throw Object.assign(new Error(msg), { status: 400, code: "bad_action" }); };

function freshTeam(i, src) {
  return {
    name: cleanText(src?.name, 24) || TEAM_NAMES[i],
    color: cleanColor(src?.color, TEAM_COLORS[i]),
    score: 0, regions: 0, cities: 0, // cities = deprecated alias of regions
    fifty: 1, audience: 1, captainId: null,
  };
}
function freshGame(settings, teamCount = 2) {
  const regions = freshRegions(settings, teamCount);
  const total = totalNeeded(regions);
  return {
    phase: "lobby", // lobby | choose | question | reveal | done
    paused: false,
    chooser: 0, // team index that picks the next region / answers first
    nextChooser: null, // applied by next() after a reveal (rotation)
    regions, // regionId -> {needed, answered, progress:[per team], owner, bonus}
    claimed: {}, // deprecated alias: regionId -> owner teamIdx (taken regions only)
    regionDone: {}, // deprecated alias of claimed
    tiebreakRegionId: null, // set while a tied region awaits tiebreak question(s)
    played: 0, // resolved questions this episode
    totalNeeded: total, // sum of regions[].needed (grows on tiebreaks)
    questionLimit: questionLimitFor(settings), // null = until all regions taken
    limit: questionLimitFor(settings) ?? total, // effective cap for progress UI
    current: null, // {regionId,regionName,bonus,value,q,opts,correctIdx,d,difficulty,needed,answered,progress,tiebreak,tried,eliminated,poll,deadline,lastAnswer,steal,cityId,cityName}
    lastResult: null, // {type,team,regionId,regionName,value,bonus,progress,needed,answered,owner,clinched,tiebreak,msg,at,seq}
    usedQ: [],
    seq: 0,
  };
}
function freshRoom(code, hostTokenHash, body) {
  const now = Date.now();
  const teamCount = [2, 3, 4].includes(body?.teamCount) ? body.teamCount : 2;
  const settings = {
    mode: body?.mode === "friendly" ? "friendly" : "league",
    difficulty: cleanDifficulty(body?.difficulty ?? body?.settings?.difficulty),
    limit: Number.isInteger(body?.limit) && body.limit >= 1 && body.limit <= 999 ? body.limit : 999,
    timerSec: [0, 30, 60].includes(body?.timerSec) ? body.timerSec : 30,
    episode: cleanText(body?.episode, 40),
  };
  const teams = [];
  for (let i = 0; i < teamCount; i++) teams.push(freshTeam(i, body?.teams?.[i]));
  return {
    code, hostTokenHash, createdAt: now, updatedAt: now, closed: false, version: 1,
    settings, teams, players: [], game: freshGame(settings, teamCount), snapshots: [],
  };
}

export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.room = null;
    try {
      if (ctx.setWebSocketAutoResponse && typeof WebSocketRequestResponsePair !== "undefined") {
        ctx.setWebSocketAutoResponse(
          new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
        );
      }
    } catch {}
  }
  async load() {
    if (!this.room) this.room = (await this.ctx.storage.get("room")) || null;
    if (this.room) this.normalizeRoom();
    return this.room;
  }
  // Fill region-majority fields on rooms persisted by the old city-based
  // build (and keep progress arrays sized to the team count). Idempotent;
  // never overrides live needed/answered/progress/owner values.
  normalizeRoom() {
    const r = this.room;
    r.settings.difficulty = cleanDifficulty(r.settings.difficulty);
    if (!Number.isInteger(r.settings.limit)) r.settings.limit = 999;
    const g = r.game;
    if (!g.regions || typeof g.regions !== "object") g.regions = freshRegions(r.settings, r.teams.length);
    for (const meta of REGIONS_META) {
      const reg = g.regions[meta.id] || (g.regions[meta.id] = {
        needed: neededForDifficulty(meta.base, r.settings.difficulty),
        answered: 0, progress: [], owner: null, bonus: meta.bonus,
      });
      if (!Number.isInteger(reg.needed) || reg.needed < 1) reg.needed = neededForDifficulty(meta.base, r.settings.difficulty);
      if (!Number.isInteger(reg.answered) || reg.answered < 0) reg.answered = 0;
      if (!Array.isArray(reg.progress)) reg.progress = [];
      while (reg.progress.length < r.teams.length) reg.progress.push(0);
      reg.progress.length = r.teams.length;
      if (reg.owner !== null && !r.teams[reg.owner]) reg.owner = null;
      reg.bonus = meta.bonus;
    }
    if (!g.claimed || typeof g.claimed !== "object") g.claimed = {};
    if (!g.regionDone || typeof g.regionDone !== "object") g.regionDone = {};
    for (const meta of REGIONS_META) {
      const owner = g.regions[meta.id].owner;
      if (owner !== null) { g.claimed[meta.id] = owner; g.regionDone[meta.id] = owner; }
    }
    if (g.tiebreakRegionId === undefined) g.tiebreakRegionId = null;
    if (g.nextChooser === undefined) g.nextChooser = null;
    g.totalNeeded = totalNeeded(g.regions);
    g.questionLimit = questionLimitFor(r.settings);
    g.limit = g.questionLimit ?? g.totalNeeded;
    r.teams.forEach((t, i) => {
      if (!Number.isInteger(t.regions)) {
        t.regions = REGIONS_META.filter((m) => g.regions[m.id].owner === i).length;
      }
      t.cities = t.regions;
    });
  }
  async save() {
    this.room.updatedAt = Date.now();
    this.room.version = (this.room.version || 0) + 1;
    await this.ctx.storage.put("room", this.room);
    if (this.ctx.storage.setAlarm) {
      try { await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS); } catch {}
    }
    this.broadcast();
  }
  async alarm() {
    const room = await this.load();
    if (!room) return;
    if (Date.now() - room.updatedAt >= ROOM_TTL_MS) {
      for (const ws of this.sockets()) { try { ws.close(1001, "room expired"); } catch {} }
      await this.ctx.storage.deleteAll();
      this.room = null;
    } else if (this.ctx.storage.setAlarm) {
      await this.ctx.storage.setAlarm(room.updatedAt + ROOM_TTL_MS);
    }
  }
  sockets() { try { return this.ctx.getWebSockets ? this.ctx.getWebSockets() : []; } catch { return []; } }
  attachment(ws) { try { return ws.deserializeAttachment() || {}; } catch { return {}; } }

  // State as seen by a role. Correct answer: host always; everyone else
  // only once the question is revealed (phase reveal/done). Tokens and
  // undo snapshots never leave the server.
  viewFor(role, playerId) {
    const r = this.room;
    const g = JSON.parse(JSON.stringify(r.game));
    if (g.current && role !== "host" && g.phase !== "reveal" && g.phase !== "done") {
      delete g.current.correctIdx;
    }
    const online = new Set();
    let hosts = 0, displays = 0;
    for (const ws of this.sockets()) {
      const a = this.attachment(ws);
      if (a.role === "player" && a.playerId) online.add(a.playerId);
      if (a.role === "host") hosts++;
      if (a.role === "display") displays++;
    }
    const me = playerId ? r.players.find((p) => p.id === playerId) : null;
    return {
      code: r.code, version: r.version, closed: r.closed, hosts, displays,
      settings: r.settings,
      teams: r.teams,
      players: r.players.map((p) => ({
        id: p.id, name: p.name, team: p.team, role: p.role,
        online: online.has(p.id),
        captain: p.team !== null && r.teams[p.team]?.captainId === p.id,
      })),
      game: g,
      you: role === "host" ? { role: "host" }
        : me ? { role: me.role, playerId: me.id, team: me.team, captain: me.team !== null && r.teams[me.team]?.captainId === me.id }
        : { role },
      serverNow: Date.now(),
    };
  }
  broadcast() {
    for (const ws of this.sockets()) {
      try {
        const a = this.attachment(ws);
        ws.send(JSON.stringify({ type: "state", state: this.viewFor(a.role || "player", a.playerId) }));
      } catch {}
    }
  }
  async isHost(request, body) {
    const token = request?.headers.get("X-Host-Token") || body?.hostToken || "";
    if (!token || !this.room) return false;
    return (await sha256(token)) === this.room.hostTokenHash;
  }
  async playerFrom(request, body) {
    const id = request?.headers.get("X-Player-Id") || body?.playerId || "";
    const token = request?.headers.get("X-Player-Token") || body?.playerToken || "";
    const p = this.room?.players.find((x) => x.id === id);
    if (!p || !token) return null;
    return (await sha256(token)) === p.tokenHash ? p : null;
  }
  snapshot() {
    const r = this.room;
    r.snapshots.push(JSON.parse(JSON.stringify({
      game: r.game, settings: r.settings, teams: r.teams,
      players: r.players, // internal only; viewFor strips tokenHash
    })));
    if (r.snapshots.length > 30) r.snapshots.shift();
  }
  members(teamIdx) {
    return this.room.players.filter((p) => p.role === "player" && p.team === teamIdx);
  }
  // Keep captain valid: sole member auto-captains; kicked captain clears.
  fixCaptains() {
    const r = this.room;
    r.teams.forEach((t, i) => {
      const ms = this.members(i);
      if (t.captainId && !ms.some((p) => p.id === t.captainId)) t.captainId = null;
      if (!t.captainId && ms.length === 1) t.captainId = ms[0].id;
    });
  }
  // Question from the region at the room difficulty (bank field d:
  // easy=1, medium=2, hard=3). Fallback order when a tier is exhausted:
  // nearest difficulty inside the region (ties go to the easier tier),
  // then general/ramadan at exact-then-nearest difficulty, then reuse
  // of region questions. No repeats while fresh questions remain.
  pickQuestion(regionId) {
    const g = this.room.game;
    const target = DIFFICULTY_LEVEL[this.room.settings.difficulty] || 2;
    const used = new Set(g.usedQ);
    const tag = (source) => (QUESTIONS[source] || []).map((q) => ({ q, source }));
    const tiers = (list) => [0, 1, 2].flatMap((dist) =>
      list.filter((c) => Math.abs((c.q.d || 2) - target) === dist)
        .sort((a, b) => (a.q.d || 2) - (b.q.d || 2)));
    const regionQs = tag(regionId);
    const spillQs = [...tag("general"), ...tag("ramadan")];
    const fresh = (list) => list.filter((c) => !used.has(c.source + ":" + c.q.q));
    let pool = [];
    for (const dist of [0, 1, 2]) {
      pool = fresh(regionQs).filter((c) => Math.abs((c.q.d || 2) - target) === dist);
      if (pool.length) {
        const nearest = Math.min(...pool.map((c) => c.q.d || 2));
        // Within one distance step prefer the easier side (medium: d1 over d3).
        pool = pool.filter((c) => (c.q.d || 2) === nearest);
        break;
      }
    }
    if (!pool.length) {
      const spill = tiers(fresh(spillQs));
      if (spill.length) {
        const best = Math.abs((spill[0].q.d || 2) - target);
        const nearest = Math.min(...spill.filter((c) => Math.abs((c.q.d || 2) - target) === best).map((c) => c.q.d || 2));
        pool = spill.filter((c) => (c.q.d || 2) === nearest);
      }
    }
    if (!pool.length) pool = tiers(regionQs.length ? regionQs : spillQs);
    const picked = pool[randomInt(0, pool.length - 1)];
    g.usedQ.push(picked.source + ":" + picked.q.q);
    const opts = shuffle(picked.q.o.map((text, i) => ({ text, correct: i === 0 })));
    return {
      q: picked.q.q, d: picked.q.d || 2,
      opts: opts.map((o) => o.text),
      correctIdx: opts.findIndex((o) => o.correct),
    };
  }
  setEvent(type, msg, extra = {}) {
    const g = this.room.game;
    g.lastResult = { type, msg, at: Date.now(), seq: ++g.seq, ...extra };
  }
  checkEnd() {
    const g = this.room.game;
    const allTaken = REGIONS_META.every((m) => g.regions[m.id].owner !== null);
    const limitHit = g.questionLimit !== null && g.played >= g.questionLimit;
    if (allTaken || limitHit) {
      g.phase = "done"; g.current = null; g.paused = false; g.tiebreakRegionId = null;
      const sorted = this.room.teams.map((t, i) => ({ i, score: t.score })).sort((a, b) => b.score - a.score);
      const tie = sorted.length > 1 && sorted[1].score === sorted[0].score;
      this.setEvent("done", tie ? "🤝 تعادل في الحلقة!" : `🏆 الفائز: ${this.room.teams[sorted[0].i].name}`, { winner: tie ? null : sorted[0].i });
      return true;
    }
    return false;
  }
  // Region outcome after a resolved question. Majority = unique progress
  // leader. Clinched early when leader > runner-up + questions remaining
  // (nobody can catch up); at completion a unique leader takes it; a tie
  // for first at completion extends needed by 1 (tiebreak) and repeats.
  regionOutcome(reg) {
    const sorted = reg.progress.map((p, i) => ({ i, p })).sort((a, b) => b.p - a.p);
    const leader = sorted[0], runnerUp = sorted[1]?.p ?? 0;
    const remaining = Math.max(0, reg.needed - reg.answered);
    if (leader.p > 0 && leader.p > runnerUp) {
      if (remaining === 0) return { status: "won", winner: leader.i, clinched: false };
      if (leader.p > runnerUp + remaining) return { status: "won", winner: leader.i, clinched: true };
    }
    if (remaining === 0) return { status: "tiebreak" };
    return { status: "open" };
  }
  // Resolve the current question exactly once: winnerTeamIdx answered
  // correctly (progress +1, +10 points) or null = nobody got it (the
  // question still counts as answered in the region, no progress).
  resolveQuestion(winnerTeamIdx, noWinnerMsg) {
    const r = this.room, g = r.game, cur = g.current;
    const reg = g.regions[cur.regionId];
    g.played++;
    reg.answered++;
    let value = 0;
    if (winnerTeamIdx !== null) {
      reg.progress[winnerTeamIdx]++;
      value = CORRECT_POINTS;
      r.teams[winnerTeamIdx].score += CORRECT_POINTS;
    }
    const outcome = this.regionOutcome(reg);
    const base = {
      team: winnerTeamIdx, regionId: cur.regionId, regionName: cur.regionName,
      cityId: null, cityName: cur.regionName, // deprecated aliases
      value, progress: [...reg.progress], needed: reg.needed, answered: reg.answered,
      owner: reg.owner, bonus: 0, clinched: false, tiebreak: false,
    };
    g.phase = "reveal";
    if (outcome.status === "won") {
      const winner = outcome.winner;
      reg.owner = winner;
      g.claimed[cur.regionId] = winner;
      g.regionDone[cur.regionId] = winner;
      if (g.tiebreakRegionId === cur.regionId) g.tiebreakRegionId = null;
      const team = r.teams[winner];
      team.score += reg.bonus; team.regions++; team.cities = team.regions;
      g.chooser = winner; g.nextChooser = null;
      const lead = `${reg.progress[winner]} من ${reg.answered}`;
      this.setEvent("regionWon",
        winnerTeamIdx === winner
          ? `✅ ${team.name} أخذ منطقة ${cur.regionName} كاملة (${lead})! +${CORRECT_POINTS} للإجابة ومكافأة المنطقة +${reg.bonus} 🎉`
          : winnerTeamIdx !== null
            ? `✅ ${r.teams[winnerTeamIdx].name} جاوب صح (+${CORRECT_POINTS})، بس أغلبية ${cur.regionName} لـ${team.name} (${lead}) فأخذها كاملة ومكافأة +${reg.bonus} 🎉`
            : `🏳️ ${team.name} أخذ منطقة ${cur.regionName} كاملة (${lead}) ومكافأة +${reg.bonus} 🎉`,
        { ...base, team: winner, questionWinner: winnerTeamIdx, owner: winner, bonus: reg.bonus, clinched: outcome.clinched });
    } else if (outcome.status === "tiebreak") {
      reg.needed++;
      g.totalNeeded = totalNeeded(g.regions);
      g.limit = g.questionLimit ?? g.totalNeeded;
      g.tiebreakRegionId = cur.regionId;
      // Tiebreak first answerer: the team that just answered correctly,
      // otherwise rotate from the team that picked the region.
      g.nextChooser = winnerTeamIdx !== null ? winnerTeamIdx : (g.chooser + 1) % r.teams.length;
      this.setEvent("tiebreak",
        `🤝 تعادل في ${cur.regionName} (${reg.progress.join("-")})! سؤال حسم إضافي في نفس المنطقة — صار اللازم ${reg.needed}.`,
        { ...base, needed: reg.needed, tiebreak: true });
    } else if (winnerTeamIdx !== null) {
      g.chooser = winnerTeamIdx; g.nextChooser = null;
      this.setEvent("correct",
        `✅ ${r.teams[winnerTeamIdx].name} تقدّم في ${cur.regionName} (${reg.progress[winnerTeamIdx]} من ${reg.needed}، انلعب ${reg.answered}) +${CORRECT_POINTS} نقاط.`,
        base);
    } else {
      g.nextChooser = (g.chooser + 1) % r.teams.length;
      this.setEvent("noWinner",
        noWinnerMsg || `😅 ما أحد عرفها! انحسب السؤال على ${cur.regionName} (${reg.answered} من ${reg.needed}) بدون نقطة لأحد.`,
        base);
    }
  }
  // Mark a team's attempt wrong; opens steal, or reveals when all tried.
  markWrong(teamIdx, optIdx) {
    const r = this.room, g = r.game, cur = g.current;
    if (!cur.tried.includes(teamIdx)) cur.tried.push(teamIdx);
    cur.lastAnswer = { team: teamIdx, optIdx: optIdx ?? null, correct: false, at: Date.now() };
    cur.steal = true;
    cur.deadline = r.settings.timerSec ? Date.now() + r.settings.timerSec * 1000 : null;
    this.setEvent("wrong", `❌ خطأ يا ${r.teams[teamIdx].name}! فرصة سرقة لبقية الفرق — أول كابتن يجاوب صح ياخذ نقطة التقدّم في ${cur.regionName}.`, { team: teamIdx, regionId: cur.regionId, regionName: cur.regionName });
  }
  revealNoWinner(reasonMsg) {
    this.resolveQuestion(null, reasonMsg);
  }
  // Timer expiry, checked lazily on every request/action.
  expireIfNeeded() {
    const r = this.room, g = r.game;
    if (!g || g.phase !== "question" || g.paused || !g.current?.deadline) return false;
    if (Date.now() < g.current.deadline) return false;
    this.snapshot();
    if (!g.current.steal) {
      const teamIdx = g.chooser;
      if (!g.current.tried.includes(teamIdx)) g.current.tried.push(teamIdx);
      g.current.lastAnswer = { team: teamIdx, optIdx: null, correct: false, timeout: true, at: Date.now() };
      if (this.allTried()) { this.revealNoWinner(`⏰ انتهى الوقت! انحسب السؤال على ${g.current.regionName} بدون نقطة لأحد.`); return true; }
      g.current.steal = true;
      g.current.deadline = r.settings.timerSec ? Date.now() + r.settings.timerSec * 1000 : null;
      this.setEvent("timeout", `⏰ انتهى وقت ${r.teams[teamIdx].name}! فرصة سرقة لبقية الفرق.`, { team: teamIdx, regionId: g.current.regionId, regionName: g.current.regionName });
    } else {
      this.revealNoWinner(`⏰ انتهى الوقت! انحسب السؤال على ${g.current.regionName} بدون نقطة لأحد.`);
    }
    return true;
  }
  allTried() {
    const g = this.room.game;
    return g.current && g.current.tried.length >= this.room.teams.length;
  }

  // ---- shared game actions (captain or host-on-behalf) ----
  // Start a question in a region for the chooser team. Caller snapshots.
  startQuestion(teamIdx, regionId) {
    const r = this.room, g = r.game;
    const meta = REGIONS_META.find((x) => x.id === regionId);
    const reg = g.regions[regionId];
    const q = this.pickQuestion(regionId);
    const tiebreak = g.tiebreakRegionId === regionId;
    g.current = {
      regionId, regionName: meta.name,
      cityId: null, cityName: meta.name, // deprecated aliases
      bonus: reg.bonus, value: CORRECT_POINTS,
      needed: reg.needed, answered: reg.answered, progress: [...reg.progress],
      tiebreak,
      q: q.q, opts: q.opts, correctIdx: q.correctIdx, d: q.d,
      difficulty: r.settings.difficulty,
      tried: [], eliminated: [], poll: null, steal: false, lastAnswer: null,
      deadline: r.settings.timerSec ? Date.now() + r.settings.timerSec * 1000 : null,
    };
    g.phase = "question";
    this.setEvent("question",
      `${tiebreak ? "⚔️ سؤال حسم" : "❓ سؤال"} ${meta.name} (${DIFFICULTY_LABEL[r.settings.difficulty]}) — انلعب ${reg.answered} من ${reg.needed}، التقدّم ${reg.progress.join("-")} — كابتن ${r.teams[teamIdx].name} يجاوب.`,
      { team: teamIdx, regionId, regionName: meta.name, bonus: reg.bonus, needed: reg.needed, answered: reg.answered, progress: [...reg.progress], tiebreak });
  }
  chooseRegion(teamIdx, regionId) {
    const g = this.room.game;
    if (g.phase !== "choose") fail("مو وقت اختيار منطقة");
    if (g.paused) fail("اللعبة موقوفة مؤقتًا");
    if (teamIdx !== g.chooser) fail("الدور مو دور فريقك");
    const meta = REGIONS_META.find((x) => x.id === regionId);
    if (!meta) fail("منطقة غير صحيحة");
    if (g.regions[regionId].owner !== null) fail("المنطقة مأخوذة");
    if (g.tiebreakRegionId && g.tiebreakRegionId !== regionId) fail("فيه سؤال حسم لازم يتلعب في منطقته أولًا");
    this.snapshot();
    this.startQuestion(teamIdx, regionId);
  }
  // Deprecated alias: old clients sent chooseCity {cityId:"riyadh-0"};
  // map the prefix to its region.
  chooseCity(teamIdx, cityId) {
    const regionId = String(cityId || "").split("-")[0];
    this.chooseRegion(teamIdx, regionId);
  }
  answer(teamIdx, optIdx) {
    const r = this.room, g = r.game, cur = g.current;
    if (g.phase !== "question" || !cur) fail("ما فيه سؤال حاليًا");
    if (g.paused) fail("اللعبة موقوفة مؤقتًا");
    if (cur.tried.includes(teamIdx)) fail("فريقك جرّب وغلط، الفرصة لغيركم");
    if (!cur.steal && teamIdx !== g.chooser) fail("لسا دور الفريق صاحب المنطقة، انتظر السرقة");
    const i = Number(optIdx);
    if (!Number.isInteger(i) || i < 0 || i > 3) fail("خيار غير صحيح");
    if (cur.eliminated.includes(i)) fail("هذا الخيار محذوف");
    this.snapshot();
    if (i === cur.correctIdx) {
      cur.lastAnswer = { team: teamIdx, optIdx: i, correct: true, at: Date.now() };
      this.resolveQuestion(teamIdx);
    } else {
      if (!cur.eliminated.includes(i)) cur.eliminated.push(i);
      if (cur.tried.length + 1 >= r.teams.length) {
        if (!cur.tried.includes(teamIdx)) cur.tried.push(teamIdx);
        cur.lastAnswer = { team: teamIdx, optIdx: i, correct: false, at: Date.now() };
        this.revealNoWinner();
      } else {
        this.markWrong(teamIdx, i);
      }
    }
  }
  useLifeline(teamIdx, kind) {
    const r = this.room, g = r.game, cur = g.current;
    if (g.phase !== "question" || !cur) fail("ما فيه سؤال حاليًا");
    if (g.paused) fail("اللعبة موقوفة مؤقتًا");
    if (cur.tried.includes(teamIdx)) fail("فريقك خارج هذا السؤال");
    if (!cur.steal && teamIdx !== g.chooser) fail("وسائل المساعدة للفريق صاحب الدور");
    const team = r.teams[teamIdx];
    if (kind === "fifty") {
      if (team.fifty <= 0) fail("ما عندكم حذف إجابتين باقي");
      this.snapshot();
      team.fifty--;
      const wrongs = shuffle(cur.opts.map((o, i) => i).filter((i) => i !== cur.correctIdx && !cur.eliminated.includes(i))).slice(0, 2);
      cur.eliminated.push(...wrongs);
      this.setEvent("lifeline", `✂️ ${team.name} حذف إجابتين.`, { team: teamIdx });
    } else if (kind === "audience") {
      if (team.audience <= 0) fail("ما عندكم سؤال جمهور باقي");
      this.snapshot();
      team.audience--;
      let pct = cur.opts.map((o, i) => i === cur.correctIdx ? 45 + randomInt(0, 29) : 5 + randomInt(0, 19));
      const sum = pct.reduce((a, b) => a + b, 0);
      cur.poll = pct.map((p) => Math.round(p / sum * 100));
      this.setEvent("lifeline", `👥 ${team.name} سأل الجمهور.`, { team: teamIdx });
    } else fail("وسيلة غير معروفة");
  }
  next() {
    const g = this.room.game;
    if (g.phase !== "reveal") fail("مو وقت الانتقال");
    this.snapshot();
    if (this.checkEnd()) return;
    if (g.nextChooser !== null && g.nextChooser !== undefined) { g.chooser = g.nextChooser; g.nextChooser = null; }
    // A tied region continues immediately with its tiebreak question.
    if (g.tiebreakRegionId && g.regions[g.tiebreakRegionId].owner === null) {
      this.startQuestion(g.chooser, g.tiebreakRegionId);
      return;
    }
    g.current = null;
    g.phase = "choose";
    this.setEvent("choose", `🗺️ ${this.room.teams[g.chooser].name} يختار المنطقة الجاية.`, { team: g.chooser });
  }

  // ---- host actions: full control ----
  hostAction(action, body) {
    const r = this.room, g = r.game;
    const teamIdx = Number(body.team);
    const validTeam = Number.isInteger(teamIdx) && teamIdx >= 0 && teamIdx < r.teams.length;
    switch (action) {
      case "settings": {
        if (g.phase !== "lobby") fail("الإعدادات تتغير من اللوبي بس");
        this.snapshot();
        const s = body.settings || body;
        if (s.mode === "league" || s.mode === "friendly") r.settings.mode = s.mode;
        if (s.difficulty === "easy" || s.difficulty === "medium" || s.difficulty === "hard") {
          r.settings.difficulty = s.difficulty;
        }
        if (Number.isInteger(s.limit) && s.limit >= 1 && s.limit <= 999) r.settings.limit = s.limit;
        if ([0, 30, 60].includes(s.timerSec)) r.settings.timerSec = s.timerSec;
        if (typeof s.episode === "string") r.settings.episode = cleanText(s.episode, 40);
        if ([2, 3, 4].includes(s.teamCount) && s.teamCount !== r.teams.length) {
          while (r.teams.length < s.teamCount) r.teams.push(freshTeam(r.teams.length));
          while (r.teams.length > s.teamCount) {
            const removed = r.teams.length - 1;
            r.players.forEach((p) => { if (p.team === removed) p.team = 0; });
            r.teams.pop();
          }
          this.fixCaptains();
        }
        // Lobby only, so no progress yet: rebuild region needs for the
        // (possibly new) difficulty and team count.
        g.regions = freshRegions(r.settings, r.teams.length);
        g.claimed = {}; g.regionDone = {}; g.tiebreakRegionId = null;
        g.totalNeeded = totalNeeded(g.regions);
        g.questionLimit = questionLimitFor(r.settings);
        g.limit = g.questionLimit ?? g.totalNeeded;
        break;
      }
      case "teams": {
        this.snapshot();
        (body.teams || []).forEach((t, i) => {
          if (!r.teams[i] || !t) return;
          if (t.name) r.teams[i].name = cleanText(t.name, 24) || r.teams[i].name;
          if (t.color) r.teams[i].color = cleanColor(t.color, r.teams[i].color);
        });
        break;
      }
      case "setCaptain": {
        if (!validTeam) fail("فريق غير صحيح");
        const p = r.players.find((x) => x.id === body.playerId && x.role === "player" && x.team === teamIdx);
        if (!p) fail("اللاعب مو في هذا الفريق");
        this.snapshot();
        r.teams[teamIdx].captainId = p.id;
        this.setEvent("captain", `👑 ${p.name} صار كابتن ${r.teams[teamIdx].name}.`, { team: teamIdx });
        break;
      }
      case "start": {
        if (g.phase !== "lobby") fail("اللعبة بدأت أصلًا");
        this.fixCaptains();
        for (let i = 0; i < r.teams.length; i++) {
          const ms = this.members(i);
          if (!ms.length) fail(`${r.teams[i].name} ما فيه لاعبين — قلّل عدد الفرق أو انتظر ينضمون`);
          if (!r.teams[i].captainId) fail(`حدد كابتن ${r.teams[i].name} أولًا (فيه ${ms.length} لاعبين)`);
        }
        r.snapshots = [];
        r.teams.forEach((t) => { t.score = 0; t.regions = 0; t.cities = 0; t.fifty = 1; t.audience = 1; });
        Object.assign(g, freshGame(r.settings, r.teams.length));
        g.phase = "choose";
        g.chooser = Number.isInteger(body.firstTeam) && r.teams[body.firstTeam] ? body.firstTeam : 0;
        this.setEvent("start", `🎬 بدأت الحلقة (${DIFFICULTY_LABEL[r.settings.difficulty]})! ${r.teams[g.chooser].name} يختار أول منطقة.`, { team: g.chooser });
        break;
      }
      case "pause": {
        if (g.phase === "lobby" || g.phase === "done") fail("ما فيه لعب يوقف");
        if (!g.paused) {
          g.paused = true;
          if (g.current?.deadline) { g.current.remainingMs = Math.max(0, g.current.deadline - Date.now()); g.current.deadline = null; }
          this.setEvent("pause", "⏸️ الهوست وقّف اللعبة مؤقتًا.");
        } else {
          g.paused = false;
          if (g.current && g.current.remainingMs != null) { g.current.deadline = Date.now() + g.current.remainingMs; g.current.remainingMs = null; }
          this.setEvent("resume", "▶️ كملنا اللعب!");
        }
        break;
      }
      case "undo": {
        const snap = r.snapshots.pop();
        if (!snap) fail("ما فيه شي يتراجع عنه");
        r.game = snap.game; r.settings = snap.settings; r.teams = snap.teams;
        // Restore snapshot players (un-kick) but keep anyone who joined after.
        const snapIds = new Set(snap.players.map((p) => p.id));
        r.players = [...snap.players, ...r.players.filter((p) => !snapIds.has(p.id))];
        this.normalizeRoom();
        this.fixCaptains();
        this.setEvent("undo", "↩️ الهوست تراجع عن آخر خطوة.");
        break;
      }
      case "adjustPoints": {
        if (!validTeam) fail("فريق غير صحيح");
        const delta = Math.max(-500, Math.min(500, Number(body.delta) || 0));
        if (!delta) fail("حدد مقدار النقاط");
        this.snapshot();
        r.teams[teamIdx].score += delta;
        this.setEvent("points", `${delta > 0 ? "➕" : "➖"} الهوست ${delta > 0 ? "زاد" : "نقّص"} ${Math.abs(delta)} نقطة ${delta > 0 ? "لـ" : "من"}${r.teams[teamIdx].name} (صارت ${r.teams[teamIdx].score}).`, { team: teamIdx });
        break;
      }
      case "kick": {
        const p = r.players.find((x) => x.id === body.playerId);
        if (!p) fail("اللاعب غير موجود");
        this.snapshot();
        r.players = r.players.filter((x) => x.id !== p.id);
        this.fixCaptains();
        this.setEvent("kick", `🚪 الهوست طرد ${p.name} من الغرفة.`);
        break;
      }
      case "changeQuestion": {
        if (g.phase !== "question" || !g.current) fail("ما فيه سؤال يتغير");
        this.snapshot();
        const q = this.pickQuestion(g.current.regionId);
        Object.assign(g.current, { q: q.q, opts: q.opts, correctIdx: q.correctIdx, d: q.d, eliminated: [], poll: null });
        if (r.settings.timerSec && !g.paused) g.current.deadline = Date.now() + r.settings.timerSec * 1000;
        this.setEvent("changeQ", "🔄 الهوست غيّر السؤال.");
        break;
      }
      case "skipRegion":
      case "skipCity": { // skipCity = deprecated alias
        if (g.phase !== "question" || !g.current) fail("ما فيه سؤال يتخطى");
        this.snapshot();
        this.revealNoWinner(`⏭️ الهوست تخطى سؤال ${g.current.regionName} — انحسب على المنطقة بدون نقطة لأحد.`);
        break;
      }
      case "forceCorrect": {
        if (g.phase !== "question" || !g.current) fail("ما فيه سؤال حاليًا");
        if (!validTeam) fail("حدد الفريق");
        this.snapshot();
        g.current.lastAnswer = { team: teamIdx, optIdx: g.current.correctIdx, correct: true, forced: true, at: Date.now() };
        this.resolveQuestion(teamIdx);
        break;
      }
      case "forceWrong": {
        if (g.phase !== "question" || !g.current) fail("ما فيه سؤال حاليًا");
        if (!validTeam) fail("حدد الفريق");
        if (g.current.tried.includes(teamIdx)) fail("الفريق خارج السؤال أصلًا");
        this.snapshot();
        if (g.current.tried.length + 1 >= r.teams.length) {
          g.current.tried.push(teamIdx);
          g.current.lastAnswer = { team: teamIdx, optIdx: null, correct: false, forced: true, at: Date.now() };
          this.revealNoWinner();
        } else this.markWrong(teamIdx, null);
        break;
      }
      case "reveal": {
        if (g.phase !== "question" || !g.current) fail("ما فيه سؤال ينكشف");
        this.snapshot();
        this.revealNoWinner(`👀 الهوست كشف الإجابة — انحسب السؤال على ${g.current.regionName} بدون نقطة لأحد.`);
        break;
      }
      case "chooseRegion": this.chooseRegion(validTeam ? teamIdx : g.chooser, body.regionId); break;
      case "chooseCity": this.chooseCity(validTeam ? teamIdx : g.chooser, body.cityId); break; // deprecated alias
      case "answer": {
        if (!validTeam) fail("حدد الفريق");
        this.answer(teamIdx, body.optIdx);
        break;
      }
      case "lifeline": {
        if (!validTeam) fail("حدد الفريق");
        this.useLifeline(teamIdx, body.kind);
        break;
      }
      case "next": this.next(); break;
      case "setChooser": {
        if (!validTeam) fail("فريق غير صحيح");
        if (g.phase !== "choose") fail("تغيير الدور وقت اختيار المنطقة بس");
        this.snapshot();
        g.chooser = teamIdx;
        this.setEvent("choose", `🗺️ الهوست عطى الدور لـ${r.teams[teamIdx].name} يختار المنطقة.`, { team: teamIdx });
        break;
      }
      case "endEpisode": {
        this.snapshot();
        g.phase = "done"; g.current = null; g.paused = false; g.tiebreakRegionId = null;
        const sorted = r.teams.map((t, i) => ({ i, score: t.score })).sort((a, b) => b.score - a.score);
        const tie = sorted.length > 1 && sorted[1].score === sorted[0].score;
        this.setEvent("done", tie ? "🤝 تعادل في الحلقة!" : `🏆 الفائز: ${r.teams[sorted[0].i].name}`, { winner: tie ? null : sorted[0].i });
        break;
      }
      case "toLobby": {
        this.snapshot();
        const keepTeams = r.teams.map((t) => ({ ...t, score: 0, regions: 0, cities: 0, fifty: 1, audience: 1 }));
        r.teams = keepTeams;
        Object.assign(g, freshGame(r.settings, r.teams.length));
        this.fixCaptains();
        this.setEvent("lobby", "🏠 رجعنا للوبي — حلقة جديدة؟");
        break;
      }
      case "closeRoom": r.closed = true; this.setEvent("closed", "🔒 الهوست قفل الغرفة."); break;
      default: fail("إجراء غير معروف");
    }
  }

  // ---- captain actions ----
  captainAction(player, action, body) {
    const r = this.room;
    if (player.role !== "player" || player.team === null) fail("أنت متفرج، ما تقدر تلعب");
    const teamIdx = player.team;
    const isCaptain = r.teams[teamIdx]?.captainId === player.id;
    switch (action) {
      case "chooseRegion":
        if (!isCaptain) fail("الكابتن بس يختار المنطقة");
        this.chooseRegion(teamIdx, body.regionId);
        break;
      case "chooseCity": // deprecated alias, cityId prefix -> region
        if (!isCaptain) fail("الكابتن بس يختار المنطقة");
        this.chooseCity(teamIdx, body.cityId);
        break;
      case "answer":
        if (!isCaptain) fail("الكابتن بس يجاوب");
        this.answer(teamIdx, body.optIdx);
        break;
      case "lifeline":
        if (!isCaptain) fail("الكابتن بس يستخدم وسائل المساعدة");
        this.useLifeline(teamIdx, body.kind);
        break;
      case "next": {
        const g = r.game;
        const winner = g.lastResult?.team;
        if (!isCaptain || (winner !== teamIdx && g.chooser !== teamIdx && g.nextChooser !== teamIdx)) fail("الهوست أو كابتن الفريق الفائز يكمل");
        this.next();
        break;
      }
      case "setTeam": {
        if (r.game.phase !== "lobby") fail("تغيير الفريق من اللوبي بس");
        const t = Number(body.team);
        if (!Number.isInteger(t) || !r.teams[t]) fail("فريق غير صحيح");
        player.team = t;
        this.fixCaptains();
        break;
      }
      default: fail("إجراء غير معروف");
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean); // rooms/:code/...
    const sub = parts[2] || "";
    try {
      if (sub === "create" && request.method === "POST") {
        if (await this.load()) return errorJson(request, 409, "exists", "الغرفة موجودة");
        const body = await readJson(request);
        const hostToken = randomToken();
        this.room = freshRoom(parts[1], await sha256(hostToken), body);
        await this.save();
        return json(request, { ok: true, code: this.room.code, hostToken, state: this.viewFor("host") });
      }

      const room = await this.load();
      if (!room) return errorJson(request, 404, "no_room", "الغرفة غير موجودة — تأكد من الرمز");
      if (room.closed && sub !== "state" && sub !== "info") {
        return errorJson(request, 410, "closed", "الغرفة مقفلة من الهوست");
      }
      const expired = this.expireIfNeeded();
      if (expired) await this.save();

      if (sub === "info" && request.method === "GET") {
        // Public pre-join info: team names/colors/counts only.
        return json(request, {
          ok: true, code: room.code, closed: room.closed, phase: room.game.phase,
          settings: { mode: room.settings.mode, difficulty: room.settings.difficulty, timerSec: room.settings.timerSec, episode: room.settings.episode },
          teams: room.teams.map((t, i) => ({ name: t.name, color: t.color, members: this.members(i).length, hasCaptain: !!t.captainId })),
        });
      }

      if (sub === "join" && request.method === "POST") {
        const body = await readJson(request);
        const isDisplay = body.role === "display";
        const name = isDisplay ? (cleanText(body.name, 24) || "الشاشة الكبيرة") : cleanText(body.name, 24);
        if (!name) return errorJson(request, 400, "name", "اكتب اسمك");
        let team = null;
        if (!isDisplay) {
          team = Number(body.team);
          if (!Number.isInteger(team) || !room.teams[team]) return errorJson(request, 400, "team", "اختر فريقك");
        }
        if (room.players.length >= MAX_PLAYERS) return errorJson(request, 409, "full", "الغرفة ممتلئة");
        const playerToken = randomToken();
        const player = {
          id: randomToken(9), name, team, role: isDisplay ? "display" : "player",
          tokenHash: await sha256(playerToken), joinedAt: Date.now(),
        };
        room.players.push(player);
        this.fixCaptains();
        await this.save();
        return json(request, {
          ok: true, playerId: player.id, playerToken,
          state: this.viewFor(player.role, player.id),
        });
      }

      if (sub === "state" && request.method === "GET") {
        const roleParam = url.searchParams.get("role") || "player";
        if (roleParam === "host") {
          if (!await this.isHost(request, null)) return errorJson(request, 401, "auth", "جلسة الهوست غير صحيحة");
          return json(request, { ok: true, state: this.viewFor("host") });
        }
        const player = await this.playerFrom(request, null);
        if (!player) return errorJson(request, 401, "auth", "جلستك انتهت — ادخل الغرفة من جديد");
        return json(request, { ok: true, state: this.viewFor(player.role, player.id) });
      }

      if (sub === "action" && request.method === "POST") {
        const body = await readJson(request);
        const action = String(body.action || "");
        if (await this.isHost(request, body)) {
          this.hostAction(action, body);
          await this.save();
          return json(request, { ok: true, state: this.viewFor("host") });
        }
        const player = await this.playerFrom(request, body);
        if (!player) return errorJson(request, 401, "auth", "غير مصرّح — ادخل الغرفة من جديد");
        this.captainAction(player, action, body);
        await this.save();
        return json(request, { ok: true, state: this.viewFor(player.role, player.id) });
      }

      if (sub === "ws") {
        if (request.headers.get("Upgrade") !== "websocket") return errorJson(request, 426, "upgrade", "websocket required");
        const roleParam = url.searchParams.get("role") || "player";
        let role = "player", playerId = null;
        if (roleParam === "host") {
          const token = url.searchParams.get("hostToken") || "";
          if ((await sha256(token)) !== room.hostTokenHash) return errorJson(request, 401, "auth", "جلسة الهوست غير صحيحة");
          role = "host";
        } else {
          const p = await this.playerFrom(request, {
            playerId: url.searchParams.get("playerId"),
            playerToken: url.searchParams.get("playerToken"),
          });
          if (!p) return errorJson(request, 401, "auth", "غير مصرّح");
          role = p.role; playerId = p.id;
        }
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment({ role, playerId });
        server.send(JSON.stringify({ type: "state", state: this.viewFor(role, playerId) }));
        this.broadcast();
        return new Response(null, { status: 101, webSocket: client });
      }

      return errorJson(request, 404, "not_found", "غير موجود");
    } catch (e) {
      return errorJson(request, e.status || 500, e.code || "error", e.message || "خطأ");
    }
  }

  async webSocketMessage(ws, message) {
    try {
      const data = JSON.parse(String(message));
      if (data.type === "ping") ws.send(JSON.stringify({ type: "pong", serverNow: Date.now() }));
    } catch {}
  }
  async webSocketClose() { this.broadcast(); }
  async webSocketError() {}
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (url.pathname === "/health" || url.pathname === "/") {
      return json(request, { ok: true, service: "ruh-al-madina-api", rooms: true, questions: TOTAL_QUESTIONS, regions: REGIONS_META.length, difficulties: Object.keys(DIFFICULTY_LEVEL), time: Date.now() });
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "rooms" && request.method === "POST" && parts.length === 1) {
      const bodyText = await request.text();
      for (let attempt = 0; attempt < 6; attempt++) {
        const code = randomCode();
        const stub = env.GAME_ROOMS.get(env.GAME_ROOMS.idFromName(code));
        const res = await stub.fetch(new Request(new URL(`/rooms/${code}/create`, url), {
          method: "POST", headers: request.headers, body: bodyText,
        }));
        if (res.status !== 409) return res;
      }
      return errorJson(request, 503, "busy", "حاول مرة ثانية");
    }
    if (parts[0] === "rooms" && parts[1]) {
      const code = parts[1].toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
      if (!code) return errorJson(request, 400, "code", "رمز غير صحيح");
      const stub = env.GAME_ROOMS.get(env.GAME_ROOMS.idFromName(code));
      const target = new URL(url);
      target.pathname = `/rooms/${code}/${parts.slice(2).join("/")}`;
      return stub.fetch(new Request(target, request));
    }
    return errorJson(request, 404, "not_found", "غير موجود");
  },
};
