/*
 * lib.js — shared helpers for the Red Alert-style faction NPC system.
 *
 * Attached to THREE containers (one file, no duplication):
 *   1. the ForgeScript container, BEFORE factionnpc/raidcore.js
 *   2. the Guard  template container, BEFORE factionnpc/guard.js
 *   3. the Raider template container, BEFORE factionnpc/raider.js
 *
 * A ScriptContainer concatenates all attached files into ONE eval, so these
 * functions are in scope for whichever script shares the container.
 * ES5 only (Nashorn). Pure declarations — nothing runs at load time.
 */

var LIB = {};

// =====================================================================
// Config defaults — worlddata "faction_npc" key "state" (JSON) may
// override any of these via its "cfg" object.
// =====================================================================
LIB.DEFAULT_CONFIG = {
	guardSpawnDistance: 80,          // blocks from raid point (spawn search radius)
	minChunksForFullRadius: 3,       // claim chunks needed near raid to keep full radius
	maxGuards: 10,                    // per faction, alive at once
	maxRaiders: 10,                   // per faction, alive at once
	guardsPerAlarm: 1,               // guards spawned per alarm event
	raidersPerDeploy: 4,             // default in the deploy GUI amount field
	guardDeployCooldownSeconds: 0,   // per-faction cooldown after an alarm deploy
	raidWealthPerBlock: 0.5,         // wealth siphoned per steal tick, per raider
	guardAggroRange: 100,
	raiderAggroRange: 100,
	guardLeashRange: 40,
	soldierFollowRange: 24,
	flyerChancePercent: 30,        // % of spawned soldiers that can fly (rolled once at spawn, persisted)
	raidQuietMinutes: 1,             // no-raid window required before guard stand-down
	guardHardCapMinutes: 3,          // absolute guard lifetime cap (safety net)
	guardStandDownRange: 40,         // enemy scan radius for stand-down
	guardHealth: 20,
	raiderHealth: 20,
	armoryMaxVolume: 20000,           // blocks^3 cap for a registered room box
	raidStealSeconds: 2,             // seconds between simulated wealth steals while raiding
	mineSeconds: 2,                  // legacy alias for raidStealSeconds
	guardCloneTab: 5,                // clone tab of the Guard  template
	guardCloneName: "Guard",
	raiderCloneTab: 5,               // clone tab of the Raider template
	raiderCloneName: "Raider"
};

LIB.WORLD_KEY = "faction_npc";
LIB.PC_KEY = "fnpc";               // per-NPC state key inside npc.getStoreddata()

// =====================================================================
// Lazy Java interop (cached per engine)
// =====================================================================
LIB._j = {};
LIB.java = function (name) {
	if (!LIB._j.hasOwnProperty(name)) {
		LIB._j[name] = Java.type(name);
	}
	return LIB._j[name];
};
LIB.tryJava = function (name) {
	try { return LIB.java(name); } catch (e) { return null; }
};
LIB.api = function () {
	return LIB.java("noppes.npcs.api.NpcAPI").Instance();
};

// =====================================================================
// worlddata persistence — one JSON blob + one numeric poll cursor.
// Always read fresh / write whole: all access is on the server thread.
// =====================================================================
LIB.state = function (world) {
	try {
		var raw = world.getWorlddata(LIB.WORLD_KEY).get("state");
		var st = raw ? JSON.parse(String(raw)) : null;
		if (typeof st !== "object" || st === null) st = {};
		if (typeof st.cfg !== "object" || st.cfg === null) st.cfg = {};
		if (typeof st.armories !== "object" || st.armories === null) st.armories = {};
		if (typeof st.loadouts !== "object" || st.loadouts === null) st.loadouts = {};
		if (typeof st.cooldown !== "object" || st.cooldown === null) st.cooldown = {};
		return st;
	} catch (e) {
		return { cfg: {}, armories: {}, loadouts: {}, cooldown: {} };
	}
};

LIB.saveState = function (world, st) {
	world.getWorlddata(LIB.WORLD_KEY).put("state", JSON.stringify(st));
};

LIB.config = function (world) {
	var out = {}, k;
	for (k in LIB.DEFAULT_CONFIG) {
		if (LIB.DEFAULT_CONFIG.hasOwnProperty(k)) out[k] = LIB.DEFAULT_CONFIG[k];
	}
	var st = LIB.state(world);
	for (k in st.cfg) {
		if (st.cfg.hasOwnProperty(k)) out[k] = st.cfg[k];
	}
	return out;
};

LIB.getPoll = function (world) {
	try {
		var v = world.getWorlddata(LIB.WORLD_KEY).get("poll");
		return v ? Number(v) : 0;
	} catch (e) { return 0; }
};

LIB.setPoll = function (world, t) {
	try { world.getWorlddata(LIB.WORLD_KEY).put("poll", Number(t)); } catch (e) {}
};

// =====================================================================
// Per-NPC state (npc.getStoreddata) — self-pruning: dies with the NPC.
// =====================================================================
LIB.npcGet = function (npc) {
	try {
		var s = npc.getStoreddata().get(LIB.PC_KEY);
		if (!s) return null;
		var st = JSON.parse(String(s));
		return (typeof st === "object" && st !== null) ? st : null;
	} catch (e) { return null; }
};

LIB.npcSet = function (npc, st) {
	try { npc.getStoreddata().put(LIB.PC_KEY, JSON.stringify(st)); } catch (e) {}
};

// =====================================================================
// Titles — guard: "[Faction]"; raider: "[Faction] LeaderName" (the
// spawner). They live in the CustomNPCs DISPLAY TITLE (shown under the
// nameplate name), not in the NPC name. The title is the soldier's
// permanent identity; NPC-vs-NPC hostility parses it. Legacy titles
// ("[Faction] Guard" / "[Faction] Raider") still parse.
// =====================================================================
LIB.titleOf = function (faction, role, leaderName) {
	if (role === "raider") {
		return "[" + faction + "] " + (leaderName ? String(leaderName) : "Raider");
	}
	return "[" + faction + "]";
};

LIB.parseTitle = function (name) {
	if (name === null || name === undefined) return null;
	var s = String(name);
	var m = s.match(/^\[([^\]]+)\]\s+Guard$/);        // legacy guard ("[Faction] Guard")
	if (m) return { faction: m[1], role: "guard" };
	m = s.match(/^\[([^\]]+)\]$/);                     // guard: "[Faction]"
	if (m) return { faction: m[1], role: "guard" };
	m = s.match(/^\[([^\]]+)\]\s+(.+)$/);              // raider: "[Faction] LeaderName"
	if (m) return { faction: m[1], role: "raider" };
	return null;
};

// Sets the display title; also strips the legacy "[Faction] Role" name
// (soldiers deployed before titles lived in the title slot) back to the
// plain template/clone name. Fresh clones already have a plain name.
LIB.setTitle = function (npc, faction, role, plainName, leaderName) {
	try { npc.getDisplay().setTitle(LIB.titleOf(faction, role, leaderName)); } catch (e) {}
	try {
		if (LIB.parseTitle(npc.getName())) {
			npc.setName(plainName || (role === "raider" ? "Raider" : "Guard"));
		}
	} catch (e2) {}
};

// Optional custom skin by URL (set from the deploy/configure screens).
LIB.applySkin = function (npc, url) {
	if (!url) return;
	try {
		var d = npc.getDisplay();
		if (d && d.setSkinUrl) d.setSkinUrl(String(url));
	} catch (e) {}
};

// soldier identity of any entity: display title first, name as legacy
// fallback. Returns {faction, role} or null. Players have no display.
LIB.identityOf = function (e) {
	try {
		if (e && e.getDisplay) {
			var t = LIB.parseTitle(e.getDisplay().getTitle());
			if (t) return t;
		}
	} catch (err) {}
	try { return LIB.parseTitle(e.getName()); } catch (err2) { return null; }
};

// Raider group identity: every custom-deploy batch gets a group id tied
// to its spawner (leader). Raiders deployed before groups existed fall
// back to a legacy key derived from their recorded commander.
LIB.leaderRefOf = function (st) {
	return (st && (st.leader || st.commander)) || null;
};

LIB.groupKey = function (st) {
	if (!st) return "none";
	if (st.group) return String(st.group);
	var r = LIB.leaderRefOf(st);
	if (r && r.uuid) return "legacy:" + String(r.uuid);
	if (r && r.name) return "legacy:" + String(r.name);
	return "none";
};

// =====================================================================
// Factions interop (reflection bridge inside CustomNPCs)
// =====================================================================
LIB.FI = function () { return LIB.java("noppes.npcs.util.FactionsInterop"); };

LIB.claimAt = function (world, x, y, z) {
	try { return LIB.FI().getClaimingFaction(world.getMCLevel(), world.getMCBlockPos(x, y, z)); }
	catch (e) { return null; }
};

LIB.playerFaction = function (player) {
	try { return LIB.FI().getPlayerFaction(player.getMCEntity()); }
	catch (e) { return null; }
};

LIB.allied = function (a, b) {
	if (!a || !b || a === b) return false;
	try { return !!LIB.FI().areAllied(a, b); } catch (e) { return false; }
};

// hostile = different faction and not allied (factionless counts as hostile)
LIB.hostileFaction = function (a, b) {
	if (!a) return true;
	if (a === b) return false;
	return !LIB.allied(a, b);
};

LIB.isCommander = function (rank) {
	return rank === "OWNER" || rank === "LEADER" || rank === "COMMANDER";
};

// =====================================================================
// Distances
// =====================================================================
LIB.dist3 = function (ax, ay, az, bx, by, bz) {
	var dx = ax - bx, dy = ay - by, dz = az - bz;
	return Math.sqrt(dx * dx + dy * dy + dz * dz);
};

// loaded-chunk test. NOTE: raw MC calls (level.getChunkSource().hasChunk)
// do NOT reliably resolve from scripts on every runtime naming — use the
// CustomNPCs world wrapper's own isChunkLoaded(blockX, blockZ) instead
// (mod class, resolves everywhere). MC call kept only as last fallback.
LIB.chunkLoaded = function (world, bx, bz) {
	if (!world) return false;
	try {
		if (world.isChunkLoaded) return !!world.isChunkLoaded(bx, bz);
	} catch (e) {}
	try {
		var level = world.getMCLevel();
		return level.getChunkSource().hasChunk(bx >> 4, bz >> 4);
	} catch (e2) { return false; }
};

LIB.distEnt = function (a, b) {
	return LIB.dist3(a.getX(), a.getY(), a.getZ(), b.getX(), b.getY(), b.getZ());
};

// Top solid block Y in a column, scanning down from fromY+24 (API blocks
// only — raw MC heightmap calls don't resolve from scripts everywhere).
// Returns null when nothing solid is found down to y=-64.
LIB.surfaceTopBlockY = function (world, bx, bz, fromY) {
	try {
		var api = LIB.api();
		var top = (fromY === null || fromY === undefined) ? 320 : Math.min(319, Math.floor(fromY) + 24);
		for (var y = top; y >= -64; y--) {
			var b = null;
			try { b = world.getBlock(api.getIPos(bx, y, bz)); } catch (e) { continue; }
			if (b && !b.isAir()) return y;
		}
	} catch (e2) {}
	return null;
};

// Top solid block within [hintY-4, hintY+2] — the walkable step window
// (step up <= 2, drop <= 4). Null when the column has no solid block in
// the window (taller wall / deeper hole than a guard can traverse).
LIB.columnTopNear = function (world, bx, bz, hintY) {
	try {
		var api = LIB.api();
		var top = Math.min(319, Math.floor(hintY) + 2);
		var bot = Math.max(-64, Math.floor(hintY) - 4);
		for (var y = top; y >= bot; y--) {
			var b = null;
			try { b = world.getBlock(api.getIPos(bx, y, bz)); } catch (e) { continue; }
			if (b && !b.isAir()) return y;
		}
	} catch (e2) {}
	return null;
};

// Walkable spawn cell: solid, non-liquid, non-leaves ground with two
// air blocks above (feet + head clearance, not inside a ceiling/room).
LIB.cellWalkable = function (world, bx, bz, y) {
	try {
		var api = LIB.api();
		var g = null;
		try { g = world.getBlock(api.getIPos(bx, y, bz)); } catch (e) { return false; }
		if (!g || g.isAir()) return false;
		var nm = String(g.getName());
		if (nm.indexOf("liquid") !== -1 || nm.indexOf("water") !== -1
			|| nm.indexOf("lava") !== -1 || nm.indexOf("leaves") !== -1) return false;
		for (var dy = 1; dy <= 2; dy++) {
			var b = null;
			try { b = world.getBlock(api.getIPos(bx, y + dy, bz)); } catch (e2) { return false; }
			if (!b || !b.isAir()) return false;
		}
		return true;
	} catch (e3) { return false; }
};

// BFS over walkable surface cells from the anchor (raid point),
// confined to loaded chunks and a ±64 box / 2500-cell budget. Returns
// {"x,z": surfaceY} for every cell a guard could walk from the raid
// point — walls too tall to step over, deep holes, roofs and sealed
// interiors (whose surface is the roof/floor far from ground level)
// stay unreachable and are excluded.
LIB.reachableCells = function (world, ax, ay, az, bound, maxCells) {
	var cells = {};
	try {
		bound = (bound === null || bound === undefined) ? 64 : bound;
		maxCells = (maxCells === null || maxCells === undefined) ? 2500 : maxCells;
		var startX = Math.floor(ax), startZ = Math.floor(az);
		if (!LIB.chunkLoaded(world, startX, startZ)) return cells;
		var startY = LIB.surfaceTopBlockY(world, startX, startZ, ay);
		if (startY === null || startY === undefined) return cells;
		if (!LIB.cellWalkable(world, startX, startZ, startY)) {
			var alt = LIB.columnTopNear(world, startX, startZ, startY);
			if (alt === null || !LIB.cellWalkable(world, startX, startZ, alt)) return cells;
			startY = alt;
		}
		var queue = [[startX, startZ, startY]];
		cells[startX + "," + startZ] = startY;
		var rejected = {};
		var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
		var qi = 0;
		while (qi < queue.length && queue.length < maxCells) {
			var cur = queue[qi++];
			for (var d = 0; d < 4; d++) {
				var nx = cur[0] + dirs[d][0], nz = cur[1] + dirs[d][1];
				var key = nx + "," + nz;
				if (cells.hasOwnProperty(key) || rejected[key]) continue;
				if (Math.abs(nx - startX) > bound || Math.abs(nz - startZ) > bound) continue;
				if (!LIB.chunkLoaded(world, nx, nz)) continue;
				var ny = LIB.columnTopNear(world, nx, nz, cur[2]);
				if (ny === null || !LIB.cellWalkable(world, nx, nz, ny)) {
					rejected[key] = true;
					continue;
				}
				cells[key] = ny;
				queue.push([nx, nz, ny]);
			}
		}
	} catch (e) {}
	return cells;
};

LIB._reachCache = null;   // {key, time, cells} — reused across alarm events at the same raid point

// True when the raid point sits somewhere surface-walking can't
// represent its level — sealed room (surface scan hits the ceiling),
// underground base (surface far above), or no surface at all. There,
// close same-level cells (LIB.localSpawnCells) take priority; on open
// ground the far reachable-surface bands are used instead.
LIB.isHardSpot = function (world, ax, ay, az) {
	try {
		var seedY = LIB.surfaceTopBlockY(world, Math.floor(ax), Math.floor(az), ay);
		if (seedY === null || seedY === undefined) return true;
		return Math.abs(seedY - (Math.floor(ay) - 1)) > 2;
	} catch (e) { return true; }
};

// Same-level cells right next to the raid point (within ~6 blocks,
// feet at the raid point's Y ±1): these cover spots surface-BFS cannot
// represent — inside sealed rooms and on building ledges, faithfully at
// the raider's level — so a raider can't hide in a hard-to-get area
// without guards being able to spawn beside them. Returns cells sorted
// by distance: {x, z, y(ground), d}.
LIB.localSpawnCells = function (world, ax, ay, az, poolChunks) {
	var out = [];
	try {
		var baseY = Math.floor(ay);
		var feetOffsets = [0, -1, 1];
		var seen = {};
		for (var fi = 0; fi < feetOffsets.length; fi++) {
			var groundY = baseY + feetOffsets[fi] - 1;
			for (var dx = -6; dx <= 6; dx++) {
				for (var dz = -6; dz <= 6; dz++) {
					var x = Math.floor(ax) + dx, z = Math.floor(az) + dz;
					var key = x + "," + z;
					if (seen[key]) continue;
					var d = Math.sqrt((x + 0.5 - ax) * (x + 0.5 - ax) + (z + 0.5 - az) * (z + 0.5 - az));
					if (d < 1.5 || d > 6.5) continue;
					if (poolChunks && !poolChunks[(x >> 4) + "," + (z >> 4)]) continue;
					if (!LIB.chunkLoaded(world, x, z)) continue;
					if (!LIB.cellWalkable(world, x, z, groundY)) continue;
					seen[key] = true;
					out.push({ x: x, z: z, y: groundY, d: d });
				}
			}
		}
		out.sort(function (p, q) { return p.d - q.d; });
	} catch (e) {}
	return out;
};

// Spawn-candidate preference: SAME-Y first (within ±2 of the raid
// point's level), then FARTHEST distance. Within each tier the pick is
// restricted to the farthest-available ring: candidates at >=85% of
// the tier's maximum candidate distance (and at least ~75% of the
// configured spawn radius), relaxing to >=70%, then >=50%, then all —
// so on open ground guards spawn near the ring's outer edge, while a
// small claim still yields spawns at its farthest reachable edge.
LIB.spawnBand = function (cands, radius, ay) {
	function pickFarthest(list) {
		var maxD = 0;
		for (var i = 0; i < list.length; i++) {
			if (list[i].d > maxD) maxD = list[i].d;
		}
		var steps = [
			Math.max(Math.max(24, (radius || 32) * 0.75), maxD * 0.85),
			Math.max(16, maxD * 0.7),
			Math.max(8, maxD * 0.5),
			0
		];
		for (var s = 0; s < steps.length; s++) {
			var inBand = [];
			for (var j = 0; j < list.length; j++) {
				if (list[j].d >= steps[s]) inBand.push(list[j]);
			}
			if (inBand.length > 0) return inBand;
		}
		return list;
	}
	var hasAy = (ay !== null && ay !== undefined);
	if (hasAy) {
		var sameY = [];
		for (var i2 = 0; i2 < cands.length; i2++) {
			if (Math.abs(cands[i2].y - ay) <= 2) sameY.push(cands[i2]);
		}
		if (sameY.length > 0) return pickFarthest(sameY);
	}
	return pickFarthest(cands);
};

// =====================================================================
// Raid events (Factions Java ring buffer, polled by raidcore)
// =====================================================================
LIB.recentRaidsOn = function (factionName, sinceMillis) {
	var out = [];
	var IM = LIB.tryJava("io.icker.factions.core.InteractionManager");
	if (!IM) return out;
	try {
		var list = IM.getRecentNpcRaids(sinceMillis);
		if (!list) return out;
		for (var i = 0; i < list.size(); i++) {
			var ev = list.get(i);
			if (String(ev.defender) === factionName) out.push(ev);
		}
	} catch (e) {}
	return out;
};

LIB.applyRaid = function (world, x, y, z, attackerFaction, amount) {
	var IM = LIB.tryJava("io.icker.factions.core.InteractionManager");
	if (!IM) return;
	IM.applyNpcBreakPenalty(world.getMCLevel(), world.getMCBlockPos(x, y, z),
		String(attackerFaction), Number(amount));
};

LIB.factionWealth = function (faction) {
	try {
		var Faction = LIB.tryJava("io.icker.factions.api.persistents.Faction");
		if (!Faction) return 0;
		var f = Faction.getByName(String(faction));
		return f ? Number(f.getWealthPower()) : 0;
	} catch (e) { return 0; }
};

// =====================================================================
// Soldier registry — live scan, no stored roster to prune.
// =====================================================================
LIB.soldiersOf = function (api, faction, role) {
	var out = [];
	var worlds;
	try { worlds = api.getIWorlds(); } catch (e) { return out; }
	for (var w = 0; w < worlds.length; w++) {
		var ents = null;
		try { ents = worlds[w].getAllEntities(2); } catch (e2) {}   // 2 = NPCs
		if (!ents) continue;
		for (var i = 0; i < ents.length; i++) {
			var e = ents[i];
			try {
				if (!e.isAlive()) continue;
				var st = LIB.npcGet(e);
				if (!st || st.faction !== faction) continue;
				if (role && st.role !== role) continue;
				out.push({ npc: e, st: st, world: worlds[w] });
			} catch (err) {}
		}
	}
	return out;
};

LIB.countSoldiers = function (api, faction, role) {
	return LIB.soldiersOf(api, faction, role).length;
};

// =====================================================================
// Combat — ONE shared acquire path for guards AND raiders (symmetric):
// hostile players (relation) + enemy soldiers (title) in range.
// onlyFaction (optional): when set, proactive acquisition ONLY targets
// that faction ("" = nobody — retaliation-only); retaliation targets
// are still preserved either way (see the else branch below).
LIB.acquireTargets = function (npc, myFaction, range, soldierRange, playerRange, onlyFaction) {
	var world = npc.getWorld();
	if (soldierRange === undefined || soldierRange === null) soldierRange = range;
	if (playerRange === undefined || playerRange === null) playerRange = range;
	var restrict = (onlyFaction !== undefined && onlyFaction !== null);
	var best = null, bestD = range, i, e, d;

	var players = null;
	if (playerRange > 0) {
		try { players = world.getNearbyEntities(npc.getPos(), playerRange, 1); } catch (err) {}  // 1 = players
	}
	if (players) {
		for (i = 0; i < players.length; i++) {
			e = players[i];
			try {
				if (!e.isAlive()) continue;
				var pf = LIB.playerFaction(e);
				if (!LIB.hostileFaction(pf, myFaction)) continue;
				if (restrict && String(pf) !== String(onlyFaction)) continue;
				d = LIB.distEnt(npc, e);
				if (d < bestD) { bestD = d; best = e; }
			} catch (err) {}
		}
	}

	var npcs = null;
	if (soldierRange > 0) {
		try { npcs = world.getNearbyEntities(npc.getPos(), soldierRange, 2); } catch (err2) {}
	}
	if (npcs) {
		for (i = 0; i < npcs.length; i++) {
			e = npcs[i];
			try {
				if (!e.isAlive()) continue;
				if (e.getUUID() === npc.getUUID()) continue;
				var ti = LIB.identityOf(e);
				if (!ti) continue;                                  // not a soldier → ignore
				if (!LIB.hostileFaction(ti.faction, myFaction)) continue;
				if (restrict && String(ti.faction) !== String(onlyFaction)) continue;
				d = LIB.distEnt(npc, e);
				if (d < bestD) { bestD = d; best = e; }
			} catch (err3) {}
		}
	}

	if (best) {
		try { npc.setAttackTarget(best); } catch (err4) {}
	} else {
		// No chosen hostile in range: leave any retaliation target alone
		// (soldiers fight back against whoever attacked them) — EXCEPT
		// targets from our own faction / allies (own-faction exception).
		try {
			var cur = npc.getAttackTarget();
			if (cur && cur.isAlive() && LIB.isFriendlyToUs(cur, myFaction)) {
				npc.setAttackTarget(null);
			}
		} catch (err5) {}
	}
};

// own-faction or allied? (players: Factions relation; soldiers: title)
// factionless players and non-soldier NPCs/mobs are NOT friendly here —
// retaliation against them is preserved.
LIB.isFriendlyToUs = function (e, myFaction) {
	try {
		if (!e || !myFaction) return false;
		var isPlayer = false;
		try { isPlayer = !!(e.typeOf && e.typeOf(1)); } catch (err) {}
		if (isPlayer) {
			var pf = LIB.playerFaction(e);
			return pf !== null && !LIB.hostileFaction(pf, myFaction);
		}
		var ti = LIB.identityOf(e);
		if (ti) return !LIB.hostileFaction(ti.faction, myFaction);
		return false;
	} catch (err2) { return false; }
};

// true when any hostile player OR enemy soldier is within range
// (onlyFaction set: only that faction counts; unset = legacy any-hostile)
LIB.hostileNear = function (npc, myFaction, range, onlyFaction) {
	var world = npc.getWorld();
	var restrict = (onlyFaction !== undefined && onlyFaction !== null);
	var i, e;
	var players = null;
	try { players = world.getNearbyEntities(npc.getPos(), range, 1); } catch (err) {}
	if (players) {
		for (i = 0; i < players.length; i++) {
			try {
				e = players[i];
				if (!e.isAlive()) continue;
				var pf2 = LIB.playerFaction(e);
				if (!LIB.hostileFaction(pf2, myFaction)) continue;
				if (restrict && String(pf2) !== String(onlyFaction)) continue;
				return true;
			} catch (err2) {}
		}
	}
	var npcs = null;
	try { npcs = world.getNearbyEntities(npc.getPos(), range, 2); } catch (err3) {}
	if (npcs) {
		for (i = 0; i < npcs.length; i++) {
			try {
				e = npcs[i];
				if (!e.isAlive() || e.getUUID() === npc.getUUID()) continue;
				var ti = LIB.identityOf(e);
				if (!ti || !LIB.hostileFaction(ti.faction, myFaction)) continue;
				if (restrict && String(ti.faction) !== String(onlyFaction)) continue;
				return true;
			} catch (err4) {}
		}
	}
	return false;
};

// =====================================================================
// Spawn placement — soldiers only ever spawn inside their OWN claims,
// in LOADED chunks only. Randomized, no minimum separation. [DECIDED]
// radius: search radius around the anchor point.
// =====================================================================
LIB.placeSoldierSpawns = function (world, faction, ax, ay, az, count, cfg, radius) {
	var out = [];
	if (count <= 0) return out;
	var Faction = LIB.tryJava("io.icker.factions.api.persistents.Faction");
	var Claim = LIB.tryJava("io.icker.factions.api.persistents.Claim");
	if (!Faction || !Claim) {
		return out;
	}

	var fac = null;
	try { fac = Faction.getByName(String(faction)); } catch (e) {}
	if (!fac) {
		return out;
	}

	var dim = null;
	try { dim = String(world.getDimension().getId()); } catch (e2) { return out; }

	var claims = null;
	try { claims = Claim.getByFaction(fac.getID()); } catch (e3) {
		return out;
	}
	if (!claims || claims.size() === 0) {
		return out;
	}

	var near = [], all = [], i;
	for (i = 0; i < claims.size(); i++) {
		var c = claims.get(i);
		if (String(c.level) !== dim) continue;
		var cx = c.x * 16 + 8, cz = c.z * 16 + 8;
		var d = Math.sqrt((cx - ax) * (cx - ax) + (cz - az) * (cz - az));
		var entry = { c: c, d: d };
		all.push(entry);
		if (d <= radius) near.push(entry);
	}
	if (all.length === 0) {
		return out;
	}

	var pool = near;
	if (pool.length === 0) {
		// no claim chunk near the anchor → nearest claim chunk of the
		// faction; the guard init pathfinds toward the raid point.
		all.sort(function (p, q) { return p.d - q.d; });
		pool = [all[0]];
	} else if (pool.length < cfg.minChunksForFullRadius) {
		// radius shrinks to the chunks that actually exist near the anchor
		all.sort(function (p, q) { return p.d - q.d; });
		pool = all.slice(0, cfg.minChunksForFullRadius);
		pool = pool.filter(function (e2) { return e2.d <= radius; });
		if (pool.length === 0) pool = [all[0]];
	}

	// Local same-level spawns (guards beside the raider): used FIRST only
	// for hard-to-reach raid points (sealed rooms / underground / ledges
	// the surface BFS can't represent); on open ground the far
	// reachable-surface bands below win, and locals are only a fallback.
	var poolChunks0 = {};
	for (var pi0 = 0; pi0 < pool.length; pi0++) poolChunks0[pool[pi0].c.x + "," + pool[pi0].c.z] = true;
	var tryLocalSpawns = function () {
		var locals = LIB.localSpawnCells(world, ax, ay, az, poolChunks0);
		if (locals.length === 0) return false;
		var nearN0 = Math.min(locals.length, 8);
		while (out.length < count) {
			var pick0 = locals[Math.floor(Math.random() * nearN0)];
			out.push({ x: pick0.x + 0.5, y: pick0.y + 2, z: pick0.z + 0.5 });
		}
		return true;
	};
	try {
		if (LIB.isHardSpot(world, ax, ay, az) && tryLocalSpawns()) return out;
	} catch (e9a) {}

	// Smarter placement: only spawn on walkable surface cells that
	// are actually REACHABLE from the raid point (open ground a guard can
	// walk from, not a sealed room / unreachable roof / pit). The BFS is
	// cached per raid-point chunk for 20 s (raid events repeat every few
	// seconds). Falls through to the random claim-column placement below
	// when nothing reachable exists (e.g. raider underground).
	try {
		var poolChunks = {};
		for (var pi = 0; pi < pool.length; pi++) poolChunks[pool[pi].c.x + "," + pool[pi].c.z] = true;
		var cacheKey = Math.floor(ax / 16) + "," + Math.floor(az / 16);
		var cells = null;
		if (LIB._reachCache && LIB._reachCache.key === cacheKey && Date.now() - LIB._reachCache.time < 20000) {
			cells = LIB._reachCache.cells;
		} else {
			// exploration budget scales with the spawn ring so far
			// cells actually exist as candidates on open ground
			var bfsBound = Math.max(64, radius + 16);
			var bfsBudget = Math.min(20000, Math.max(2500, bfsBound * bfsBound * 2));
			cells = LIB.reachableCells(world, ax, ay, az, bfsBound, bfsBudget);
			LIB._reachCache = { key: cacheKey, time: Date.now(), cells: cells };
		}
		var cands = [];
		for (var ck in cells) {
			if (!cells.hasOwnProperty(ck)) continue;
			var parts = ck.split(",");
			var cx2 = Number(parts[0]), cz2 = Number(parts[1]);
			if (!poolChunks[(cx2 >> 4) + "," + (cz2 >> 4)]) continue;
			var dd = Math.sqrt((cx2 + 0.5 - ax) * (cx2 + 0.5 - ax) + (cz2 + 0.5 - az) * (cz2 + 0.5 - az));
			cands.push({ x: cx2, z: cz2, y: cells[ck], d: dd });
		}
		if (cands.length > 0) {
			// prefer spots at a distance; only close in when no safe
			// far spot exists (see LIB.spawnBand)
			var band = LIB.spawnBand(cands, radius, ay);
			while (out.length < count) {
				var pick = band[Math.floor(Math.random() * band.length)];
				// +2: one extra block above ground-top (+1 = standing on
				// the surface block; +2 spawns a block higher, per request)
				out.push({ x: pick.x + 0.5, y: pick.y + 2, z: pick.z + 0.5 });
			}
			return out;
		}
	} catch (e9) {}

	// Reachable-surface bands found nothing usable — same-level local
	// cells next (covers ledges/interiors the bands couldn't pick).
	try {
		if (tryLocalSpawns()) return out;
	} catch (e9b) {}

	var tries = 0;
	while (out.length < count && tries < count * 8) {
		tries++;
		var e4 = pool[out.length % pool.length];       // round-robin chunks
		var bx = e4.c.x * 16 + Math.floor(Math.random() * 16);
		var bz = e4.c.z * 16 + Math.floor(Math.random() * 16);
		if (!LIB.chunkLoaded(world, bx, bz)) continue;   // loaded chunks only
		var topY = LIB.surfaceTopBlockY(world, bx, bz, ay);
		var gy = (topY === null || topY === undefined) ? Math.floor(ay) : topY;
		out.push({ x: bx + 0.5, y: gy + 2, z: bz + 0.5 });   // +2: see reachable-spawn note above
	}
	return out;
};

// one flyer roll, shared by soldierInit (raiders + any guard without a
// preset) and deployGuards (guards are pre-rolled for air placement)
LIB.rollFlyer = function (cfg) {
	var c = Number(cfg && cfg.flyerChancePercent);
	if (!(c >= 0)) c = 30;
	return Math.random() * 100 < c;
};

// Midair spawns for FLYING guards: random columns in the faction's own
// loaded claim chunks (near pool within radius, else nearest chunk),
// far-band distance preference like ground guards, but altitude near
// the RAID POINT's Y (+2, lifted over terrain/buildings above that at
// the column) so high-up raids can be reached. No reachability needed.
LIB.placeFlyerSpawns = function (world, faction, ax, ay, az, count, cfg, radius) {
	var out = [];
	if (count <= 0) return out;
	var Faction = LIB.tryJava("io.icker.factions.api.persistents.Faction");
	var Claim = LIB.tryJava("io.icker.factions.api.persistents.Claim");
	if (!Faction || !Claim) return out;
	var fac = null;
	try { fac = Faction.getByName(String(faction)); } catch (e) {}
	if (!fac) return out;
	var dim = null;
	try { dim = String(world.getDimension().getId()); } catch (e2) { return out; }
	var claims = null;
	try { claims = Claim.getByFaction(fac.getID()); } catch (e3) { return out; }
	if (!claims || claims.size() === 0) return out;

	var near = [], all = [], i;
	for (i = 0; i < claims.size(); i++) {
		var c = claims.get(i);
		if (String(c.level) !== dim) continue;
		var cx = c.x * 16 + 8, cz = c.z * 16 + 8;
		var d = Math.sqrt((cx - ax) * (cx - ax) + (cz - az) * (cz - az));
		var entry = { c: c, d: d };
		all.push(entry);
		if (d <= radius) near.push(entry);
	}
	if (all.length === 0) return out;
	var pool = near;
	if (pool.length === 0) {
		all.sort(function (p, q) { return p.d - q.d; });
		pool = [all[0]];
	}

	var cands = [], tries = 0, maxTries = Math.max(64, count * 48);
	var wantCands = Math.max(24, count * 8);
	while (cands.length < wantCands && tries < maxTries) {
		tries++;
		var e5 = pool[Math.floor(Math.random() * pool.length)];
		var bx2 = e5.c.x * 16 + Math.floor(Math.random() * 16);
		var bz2 = e5.c.z * 16 + Math.floor(Math.random() * 16);
		if (!LIB.chunkLoaded(world, bx2, bz2)) continue;   // loaded chunks only
		var sy = Math.floor(ay) + 2;
		var topY2 = null;
		try { topY2 = LIB.surfaceTopBlockY(world, bx2, bz2, ay); } catch (e10) {}
		if (topY2 !== null && topY2 !== undefined && topY2 + 2 > sy) sy = topY2 + 2;
		if (sy > 315) sy = 315;
		var dd2 = Math.sqrt((bx2 + 0.5 - ax) * (bx2 + 0.5 - ax) + (bz2 + 0.5 - az) * (bz2 + 0.5 - az));
		cands.push({ x: bx2, z: bz2, y: sy, d: dd2 });
	}
	if (cands.length === 0) return out;
	var band = LIB.spawnBand(cands, radius, ay);
	while (out.length < count) {
		var pick2 = band[Math.floor(Math.random() * band.length)];
		out.push({ x: pick2.x + 0.5, y: pick2.y, z: pick2.z + 0.5, flyer: true });
	}
	return out;
};

// =====================================================================
// Armory — ROOM BOUNDING BOX gear pool (section 6.2 of the plan).
// =====================================================================

// returns {x1,y1,z1,x2,y2,z2,dim} normalized, or null
LIB.normalizeBox = function (x1, y1, z1, x2, y2, z2, dim) {
	if (isNaN(x1) || isNaN(y1) || isNaN(z1) || isNaN(x2) || isNaN(y2) || isNaN(z2)) return null;
	var b = {
		x1: Math.min(x1, x2), x2: Math.max(x1, x2),
		y1: Math.min(y1, y2), y2: Math.max(y1, y2),
		z1: Math.min(z1, z2), z2: Math.max(z1, z2),
		dim: String(dim)
	};
	var vol = (b.x2 - b.x1 + 1) * (b.y2 - b.y1 + 1) * (b.z2 - b.z1 + 1);
	if (vol <= 0 || vol > LIB.DEFAULT_CONFIG.armoryMaxVolume) return null;
	return b;
};

LIB.boxVolume = function (room) {
	return (room.x2 - room.x1 + 1) * (room.y2 - room.y1 + 1) * (room.z2 - room.z1 + 1);
};

// every chunk the box overlaps must be claimed by the faction
LIB.boxInClaim = function (world, room, faction) {
	try {
		var FI = LIB.FI();
		var level = world.getMCLevel();
		var cx1 = Math.floor(room.x1 / 16), cx2 = Math.floor(room.x2 / 16);
		var cz1 = Math.floor(room.z1 / 16), cz2 = Math.floor(room.z2 / 16);
		for (var cx = cx1; cx <= cx2; cx++) {
			for (var cz = cz1; cz <= cz2; cz++) {
				var f = FI.getClaimingFaction(level, world.getMCBlockPos(cx * 16 + 8, room.y1, cz * 16 + 8));
				if (f === null || String(f) !== String(faction)) return false;
			}
		}
		return true;
	} catch (e) { return false; }
};

// Auto-trim a room that is only PARTLY inside the faction's claim (e.g.
// after losing claim chunks): returns covering rooms for the still-claimed
// chunk columns only. Losing edge chunks yields one shrunk room; an
// L-shaped remainder splits into a few rectangular rooms. Fully-outside
// rooms return []; fully-inside rooms return [room] unchanged; on any
// error the original room is returned (boxInClaim still guards callers).
LIB.trimRoomToClaim = function (world, room, faction) {
	try {
		if (!room) return [];
		var cx1 = Math.floor(room.x1 / 16), cx2 = Math.floor(room.x2 / 16);
		var cz1 = Math.floor(room.z1 / 16), cz2 = Math.floor(room.z2 / 16);
		var claimed = {}, total = 0, claimedCount = 0;
		for (var cx = cx1; cx <= cx2; cx++) {
			for (var cz = cz1; cz <= cz2; cz++) {
				total++;
				var f = LIB.claimAt(world, cx * 16 + 8, room.y1, cz * 16 + 8);
				if (f !== null && f !== undefined && String(f) === String(faction)) {
					claimed[cx + "," + cz] = true;
					claimedCount++;
				}
			}
		}
		if (claimedCount === 0) return [];
		if (claimedCount === total) return [room];

		// decompose claimed columns into rectangles: horizontal runs per
		// chunk row, vertically merged when consecutive rows match.
		var out = [], openRects = [];
		for (var rz = cz1; rz <= cz2; rz++) {
			var currRects = [], runStart = null;
			for (var rx = cx1; rx <= cx2 + 1; rx++) {
				var isC = (rx <= cx2 && claimed[rx + "," + rz]) ? true : false;
				if (isC && runStart === null) runStart = rx;
				if (!isC && runStart !== null) {
					var rect = {
						x1: Math.max(runStart * 16, room.x1), x2: Math.min((rx - 1) * 16 + 15, room.x2),
						y1: room.y1, y2: room.y2,
						z1: Math.max(rz * 16, room.z1), z2: Math.min(rz * 16 + 15, room.z2),
						dim: room.dim
					};
					var merged = null;
					for (var oi = 0; oi < openRects.length; oi++) {
						var orr = openRects[oi];
						if (orr.x1 === rect.x1 && orr.x2 === rect.x2 && orr.z2 + 1 === rect.z1) { merged = orr; break; }
					}
					if (merged) { merged.z2 = rect.z2; currRects.push(merged); }
					else { out.push(rect); currRects.push(rect); }
					runStart = null;
				}
			}
			openRects = currRects;
		}
		return out;
	} catch (e) { return [room]; }
};

// trims every room of `faction` to its still-claimed part, persisting the
// result when anything changed. Returns the (possibly new) room list.
LIB.trimFactionRooms = function (world, faction, state) {
	var rooms = [];
	try {
		if (!state) state = LIB.state(world);
		rooms = (state.armories && state.armories[faction]) || [];
		if (rooms.length === 0) return rooms;
		var out = [], changed = false;
		for (var r = 0; r < rooms.length; r++) {
			var rworld = LIB.worldForRoom(world, rooms[r]);
			var trimmed = rworld ? LIB.trimRoomToClaim(rworld, rooms[r], faction) : [rooms[r]];
			if (trimmed.length !== 1 || trimmed[0] !== rooms[r]) changed = true;
			for (var t = 0; t < trimmed.length; t++) out.push(trimmed[t]);
		}
		if (changed) {
			if (!state.armories) state.armories = {};
			state.armories[faction] = out;
			LIB.saveState(world, state);
		}
		return out;
	} catch (e) { return rooms; }
};

// runs fn with the room's chunks force-loaded; releases ONLY the chunks
// we loaded ourselves, even on error. Raw MC calls (setChunkForced) may
// not resolve on every runtime naming, so fall back to /forceload.
LIB.withRoomChunks = function (world, room, fn) {
	var api = null;
	try { api = LIB.api(); } catch (e0) {}
	var level = null;
	try { level = world.getMCLevel(); } catch (e1) {}
	var loaded = [];   // [cx, cz, "mc"|"cmd"]
	var cx1 = Math.floor(room.x1 / 16), cx2 = Math.floor(room.x2 / 16);
	var cz1 = Math.floor(room.z1 / 16), cz2 = Math.floor(room.z2 / 16);
	for (var cx = cx1; cx <= cx2; cx++) {
		for (var cz = cz1; cz <= cz2; cz++) {
			if (LIB.chunkLoaded(world, cx * 16, cz * 16)) continue;
			var done = false;
			try {
				if (level && level.setChunkForced(cx, cz, true)) { loaded.push([cx, cz, "mc"]); done = true; }
			} catch (e) {}
			if (!done) {
				try {
					if (api) api.executeCommand(world, "forceload add " + cx + " " + cz);
					if (LIB.chunkLoaded(world, cx * 16, cz * 16)) loaded.push([cx, cz, "cmd"]);
				} catch (e2) {}
			}
		}
	}
	try {
		return fn();
	} finally {
		for (var i = 0; i < loaded.length; i++) {
			try {
				if (loaded[i][2] === "cmd") {
					if (api) api.executeCommand(world, "forceload remove " + loaded[i][0] + " " + loaded[i][1]);
				} else if (level) {
					level.setChunkForced(loaded[i][0], loaded[i][1], false);
				}
			} catch (e3) {}
		}
	}
};

// =====================================================================
// AUTO-REPAIR — damaged TACZ guns stored in armory chests are repaired
// using gundurability repair kits stored in the same chests, mirroring
// the mod's Repair GUI maths exactly:
//   pointsLeft(kit) = round(datapackPoints * (maxDmg - kitDmg) / maxDmg)
//   spent = min(gun missing durability, pointsLeft)
//   gun NBT Durability += spent (MaxDurability tag is the cap; guns
//     without that tag are skipped — the mod derives it from its own
//     gun-modifier datapack, which scripts cannot)
//   kitDmg += round(maxDmg * spent / pointsLeft); kit removed at >= max
// Datapack points mirror world/datapacks/taczd/data/gundurability/
// repairs/repair_kit_*.json (edit both places if values change).
// Damaged ARMOR in the same chests is repaired anvil-style from the
// same chests' materials: each material the armor's own
// isValidRepairItem accepts restores floor(maxDamage/4) (last one
// partial), consumed one at a time until full or materials run out.
// Runs only on armory access (equip / pool scan / return / loot insert).
// =====================================================================
LIB.REPAIR_KIT_POINTS = {
	"gundurability:repair_kit_1": 10,
	"gundurability:repair_kit_2": 50,
	"gundurability:repair_kit_3": 100,
	"gundurability:repair_kit_4": 1000,
	"gundurability:repair_kit_5": 150,
	"gundurability:repair_kit_6": 200
};

LIB.kitPointsLeft = function (stack) {
	try {
		var total = LIB.REPAIR_KIT_POINTS[String(stack.getName())];
		if (!total) return 0;
		var mx = Number(stack.getMaxDamage());
		if (!(mx > 0)) mx = 64;
		var dmg = Number(stack.getDamage());
		if (!(dmg >= 0)) dmg = 0;
		if (dmg > mx) dmg = mx;
		return Math.round(total * (mx - dmg) / mx);
	} catch (e) { return 0; }
};

LIB.gunMissingDurability = function (stack) {
	try {
		var nbt = stack.getNbt();
		if (!nbt) return 0;
		var max = Number(nbt.getInteger("MaxDurability"));
		if (!(max > 0)) return 0;
		var cur = Number(nbt.getInteger("Durability"));
		return max > cur ? (max - cur) : 0;
	} catch (e) { return 0; }
};

// one spend step: kitEntry {s} repaired onto gunEntry {s}; sets
// kitEntry.dead/newDamage for the caller to remove/write back the kit.
// Returns points spent (0 = nothing spent).
LIB.spendKitOnGun = function (gunEntry, kitEntry) {
	try {
		var gun = gunEntry.s, kit = kitEntry.s;
		var pts = LIB.kitPointsLeft(kit);
		if (pts <= 0) return 0;
		var missing = LIB.gunMissingDurability(gun);
		if (missing <= 0) return 0;
		var spent = Math.min(missing, pts);
		var nbt = gun.getNbt();
		nbt.setInteger("Durability", Number(nbt.getInteger("Durability")) + spent);
		var mx = Number(kit.getMaxDamage());
		if (!(mx > 0)) mx = 64;
		var nd = Math.round(mx * (spent / pts)) + Number(kit.getDamage());
		kitEntry.newDamage = nd;
		kitEntry.maxDamage = mx;
		if (nd >= mx) kitEntry.dead = true;
		else kit.setDamage(nd);
		return spent;
	} catch (e) { return 0; }
};

// armor detection: MC ArmorItem type when resolvable, name-based
// armorSlotOf as fallback (also catches elytra-likes). Repair
// eligibility itself is decided per material by isValidRepairItem.
LIB.isArmorStack = function (stack) {
	try {
		var mc = stack.getMCItemStack && stack.getMCItemStack();
		var item = mc && mc.getItem && mc.getItem();
		if (item) {
			var ArmorItem = LIB.tryJava("net.minecraft.world.item.ArmorItem");
			if (ArmorItem && item instanceof ArmorItem) return true;
		}
	} catch (e) {}
	try { return LIB.armorSlotOf(stack) !== null; } catch (e2) { return false; }
};

// the anvil's own predicate: is matStack a valid repair material for
// armorStack? (vanilla ArmorItem checks its material; modded armors
// that override isValidRepairItem work too; chainmail matches nothing).
// Raw MC method names may not resolve from scripts on every runtime,
// so fall back to the vanilla name-based material map when the MC
// call is unavailable.
LIB.armorRepairMaterialFor = function (stack) {
	try {
		var nm = String(stack.getName()).toLowerCase();
		var idx = nm.indexOf(":");
		var path = idx >= 0 ? nm.substring(idx + 1) : nm;
		if (path === "elytra") return "minecraft:phantom_membrane";
		if (path === "turtle_helmet") return "minecraft:turtle_scute";
		var prefixes = [
			["leather_", "minecraft:leather"],
			["golden_", "minecraft:gold_ingot"],
			["iron_", "minecraft:iron_ingot"],
			["diamond_", "minecraft:diamond"],
			["netherite_", "minecraft:netherite_ingot"],
			["chainmail_", null]
		];
		var pieces = ["helmet", "chestplate", "leggings", "boots"];
		for (var pi = 0; pi < prefixes.length; pi++) {
			for (var qi = 0; qi < pieces.length; qi++) {
				if (path === prefixes[pi][0] + pieces[qi]) return prefixes[pi][1];
			}
		}
		return null;
	} catch (e) { return null; }
};

LIB.isRepairMaterialFor = function (armorStack, matStack) {
	try {
		var aMc = armorStack.getMCItemStack && armorStack.getMCItemStack();
		var mMc = matStack.getMCItemStack && matStack.getMCItemStack();
		if (aMc && mMc) {
			var item = aMc.getItem && aMc.getItem();
			if (item && item.isValidRepairItem && item.isValidRepairItem(aMc, mMc)) return true;
		}
	} catch (e) {}
	try {
		var want = LIB.armorRepairMaterialFor(armorStack);
		if (!want) return false;
		return String(matStack.getName()).toLowerCase() === want;
	} catch (e2) { return false; }
};

// repairs every damaged gun in the faction's valid armory chests using
// repair kits found in the same chests (smallest kits first), then every
// damaged armor piece using valid repair materials from the same chests
// (anvil maths: each material restores floor(maxDamage/4), last one
// partial; partial repairs allowed). Returns total durability points
// restored (guns + armor).
LIB.autoRepairArmory = function (world, faction, state) {
	var spentTotal = 0;
	try {
		if (!state) state = LIB.state(world);
		var rooms = LIB.trimFactionRooms(world, faction, state);
		if (!rooms || rooms.length === 0) return 0;
		var guns = [], kits = [], armors = [], mats = [];
		for (var r = 0; r < rooms.length; r++) {
			try {
				var rworld = LIB.worldForRoom(world, rooms[r]);
				if (!rworld) continue;
				if (!LIB.boxInClaim(rworld, rooms[r], faction)) continue;
				var chests = LIB.scanChests(rworld, rooms[r]);
				for (var ci = 0; ci < chests.length; ci++) {
					var cont = chests[ci].cont;
					for (var i = 0; i < cont.getSize(); i++) {
						try {
							var s = cont.getSlot(i);
							if (!s || s.isEmpty()) continue;
							if (LIB.isGun(s)) {
								if (LIB.gunMissingDurability(s) > 0) guns.push({ c: cont, i: i, s: s });
							} else if (LIB.REPAIR_KIT_POINTS[String(s.getName())]) {
								if (LIB.kitPointsLeft(s) > 0) {
									kits.push({ c: cont, i: i, s: s, total: LIB.REPAIR_KIT_POINTS[String(s.getName())] });
								}
							} else if (LIB.isArmorStack(s)) {
								var aMax = Number(s.getMaxDamage());
								var aDmg = Number(s.getDamage());
								if (aMax >= 4 && aDmg > 0) armors.push({ c: cont, i: i, s: s, max: aMax });
							} else {
								var cnt = 1;
								try { cnt = Number(s.getStackSize()); } catch (eCnt) {}
								if (!(cnt > 0)) cnt = 1;
								mats.push({ c: cont, i: i, s: s, left: cnt });
							}
						} catch (e2) {}
					}
				}
			} catch (e3) {}
		}

		// --- guns from repair kits (smallest kits first) ---
		if (guns.length > 0 && kits.length > 0) {
			kits.sort(function (a, b) { return a.total - b.total; });
			for (var gi = 0; gi < guns.length; gi++) {
				var guard = 0;
				while (LIB.gunMissingDurability(guns[gi].s) > 0 && guard++ < 64) {
					var kit = null;
					for (var ki = 0; ki < kits.length; ki++) {
						if (!kits[ki].dead && LIB.kitPointsLeft(kits[ki].s) > 0) { kit = kits[ki]; break; }
					}
					if (!kit) break;
					var spent = LIB.spendKitOnGun(guns[gi], kit);
					if (spent <= 0) { kit.dead = true; continue; }
					spentTotal += spent;
					try { guns[gi].c.setSlot(guns[gi].i, guns[gi].s); } catch (e4) {}
					if (kit.dead) { try { kit.c.setSlot(kit.i, null); } catch (e5) {} }
					else { try { kit.c.setSlot(kit.i, kit.s); } catch (e6) {} }
				}
			}
		}

		// --- armor from valid repair materials (anvil maths) ---
		if (armors.length > 0 && mats.length > 0) {
			for (var ai = 0; ai < armors.length; ai++) {
				var armor = armors[ai];
				var aguard = 0;
				while (Number(armor.s.getDamage()) > 0 && aguard++ < 64) {
					var chunk = Math.min(Number(armor.s.getDamage()), Math.floor(armor.max / 4));
					if (chunk <= 0) break;
					var mat = null;
					for (var mi = 0; mi < mats.length; mi++) {
						if (mats[mi].left > 0 && LIB.isRepairMaterialFor(armor.s, mats[mi].s)) { mat = mats[mi]; break; }
					}
					if (!mat) break;
					mat.left--;
					armor.s.setDamage(Number(armor.s.getDamage()) - chunk);
					spentTotal += chunk;
					try { armor.c.setSlot(armor.i, armor.s); } catch (e7) {}
					if (mat.left <= 0) {
						try { mat.c.setSlot(mat.i, null); } catch (e8) {}
					} else {
						try { mat.s.setStackSize(mat.left); } catch (e9) {}
						try { mat.c.setSlot(mat.i, mat.s); } catch (e10) {}
					}
				}
			}
		}
		return spentTotal;
	} catch (e) { return 0; }
};

// all chests inside the box (chunks force-loaded for the scan only)
LIB.scanChests = function (world, room) {
	var self = LIB;
	return LIB.withRoomChunks(world, room, function () {
		var out = [];
		var api = LIB.api();
		for (var y = room.y1; y <= room.y2; y++) {
			for (var x = room.x1; x <= room.x2; x++) {
				for (var z = room.z1; z <= room.z2; z++) {
					try {
						var block = world.getBlock(api.getIPos(x, y, z));
						if (block && block.isContainer()) {
							var cont = block.getContainer();
							if (cont) out.push({ block: block, cont: cont });
						}
					} catch (e) {}
				}
			}
		}
		return out;
	});
};

LIB.isGun = function (stack) {
	try {
		if (!stack || stack.isEmpty()) return false;
		var nbt = stack.getNbt();
		if (!nbt) return false;
		return String(nbt.getString("GunId")).length > 0;
	} catch (e) { return false; }
};

LIB.gunId = function (stack) {
	try {
		var nbt = stack.getNbt();
		return nbt ? String(nbt.getString("GunId")) : "";
	} catch (e) { return "";
	}
};

// INPCInventory armor order: 0 head, 1 body, 2 legs, 3 boots
// Name-based first (works on every runtime naming); MC ArmorItem type
// check only as enhancement — raw MC class refs don't resolve from
// scripts on all runtimes.
LIB.armorSlotOf = function (stack) {
	try {
		if (!stack || stack.isEmpty()) return null;
		var nm = String(stack.getName()).toLowerCase();
		if (nm.indexOf("_helmet") !== -1 || nm.indexOf("_hat") !== -1
			|| nm.indexOf("skull") !== -1 || nm.indexOf("head") !== -1) return "head";
		if (nm.indexOf("_chestplate") !== -1 || nm.indexOf("_body") !== -1
			|| nm.indexOf("elytra") !== -1) return "chest";
		if (nm.indexOf("_leggings") !== -1) return "legs";
		if (nm.indexOf("_boots") !== -1) return "feet";
	} catch (e) {}
	try {
		var ArmorItem = LIB.java("net.minecraft.world.item.ArmorItem");
		var mc = stack.getMCItemStack().getItem();
		if (mc instanceof ArmorItem) return String(mc.getEquipmentSlot().getName());
	} catch (e2) {}
	return null;
};

// the IWorld a room lives in (rooms carry their dimension id)
LIB.worldForRoom = function (fallbackWorld, room) {
	try {
		if (room && room.dim) {
			var w = LIB.api().getIWorld(String(room.dim));
			if (w) return w;
		}
	} catch (e) {}
	return fallbackWorld;
};

// =====================================================================
// EQUIP — pull gun + matching ammo + armor from the faction's armory
// rooms on spawn. Real ItemStacks (durability preserved). Called from
// defender/soldier init. Mutates st (sets st.equipped).
LIB.equip = function (npc, st, world, cfg) {
	st.equipped = true;
	// TACZ real-gears mode: NPC fires the held gun like a player and pulls
	// reload ammo from its drop-inventory slots.
	try { npc.useRealGears(true); } catch (e0) {}
	var inv = npc.getInventory();
	try {
		var rh = inv.getRightHand();
		if (rh && !rh.isEmpty()) return "armed";
	} catch (e) {}

	var state = LIB.state(world);
	// rooms partly outside the claim (lost chunks) are auto-trimmed first
	var rooms = LIB.trimFactionRooms(world, st.faction, state);
	if (rooms.length === 0) return "no-room";

	// repair damaged stored guns with any repair kits in the chests
	try { LIB.autoRepairArmory(world, st.faction, state); } catch (eRep) {}

	// pool = every item in every VALID room's chests
	var pool = [];
	for (var r = 0; r < rooms.length; r++) {
		try {
			var rworld = LIB.worldForRoom(world, rooms[r]);
			if (!rworld) continue;
			if (!LIB.boxInClaim(rworld, rooms[r], st.faction)) continue;   // claim changed → skip
			var chests = LIB.scanChests(rworld, rooms[r]);
			for (var ci = 0; ci < chests.length; ci++) {
				var cont = chests[ci].cont;
				for (var i = 0; i < cont.getSize(); i++) {
					try {
						var s = cont.getSlot(i);
						if (s && !s.isEmpty()) pool.push({ c: cont, i: i, s: s, used: false });
					} catch (e2) {}
				}
			}
		} catch (e3) {}
	}
	if (pool.length === 0) return "dry";

	var takenCount = 0;

	// --- gun (prefer one with compatible ammo in pool, else first gun) ---
	var gunEntry = null, p;
	var firstGunEntry = null;
	var TGI0 = LIB.tryJava("noppes.npcs.util.TaczGearsInterop");
	for (p = 0; p < pool.length; p++) {
		if (pool[p].used || !LIB.isGun(pool[p].s)) continue;
		if (!firstGunEntry) firstGunEntry = pool[p];
		var gmc0 = null;
		try { gmc0 = pool[p].s.getMCItemStack(); } catch (e0a) {}
		var hasAmmo0 = false;
		for (var q0 = 0; q0 < pool.length; q0++) {
			var ae0 = pool[q0];
			if (ae0.used || LIB.isGun(ae0.s)) continue;
			try {
				if (!TGI0 || (gmc0 && TGI0.isAmmoOfGun(gmc0, ae0.s.getMCItemStack()))) { hasAmmo0 = true; break; }
			} catch (e0b) {}
		}
		if (hasAmmo0) { gunEntry = pool[p]; break; }
	}
	if (!gunEntry) gunEntry = firstGunEntry;
	var gunStack = null;
	if (gunEntry) {
		gunStack = gunEntry.s.copy();
		try { inv.setRightHand(gunStack); } catch (e5) {}
		try { gunEntry.c.setSlot(gunEntry.i, null); } catch (e6) {}
		gunEntry.used = true;
		takenCount++;
	}

	// --- ammo matching that gun → NPC drop slots 0..2 (TACZ reads them) ---
	if (gunStack) {
		var TGI = LIB.tryJava("noppes.npcs.util.TaczGearsInterop");
		if (TGI) {
			var slots = 0;
			for (p = 0; p < pool.length && slots < 3; p++) {
				var e7 = pool[p];
				if (e7.used || LIB.isGun(e7.s)) continue;
				try {
					if (TGI.isAmmoOfGun(gunStack.getMCItemStack(), e7.s.getMCItemStack())) {
						inv.setDropItem(slots, e7.s.copy(), 100);
						e7.c.setSlot(e7.i, null);
						e7.used = true;
						slots++;
						takenCount++;
					}
				} catch (e8) {}
			}
		}
	}

	// --- one piece per armor slot (0 head, 1 chest, 2 legs, 3 boots) ---
	var want = ["head", "chest", "legs", "feet"];
	for (var a = 0; a < 4; a++) {
		try {
			var cur = inv.getArmor(a);
			if (cur && !cur.isEmpty()) continue;
		} catch (e9) { continue; }
		for (p = 0; p < pool.length; p++) {
			var e8b = pool[p];
			if (e8b.used) continue;
			if (LIB.armorSlotOf(e8b.s) === want[a]) {
				try {
					inv.setArmor(a, e8b.s.copy());
					e8b.c.setSlot(e8b.i, null);
					e8b.used = true;
					takenCount++;
				} catch (e10) {}
				break;
			}
		}
	}

	return takenCount > 0 ? "equipped" : "dry";
};

// =====================================================================
// RETURN — move everything off the NPC back into any valid room chest
// (durability comes back with the item). Leftovers drop at the nearest
// room chest (or at the NPC when no room is usable). Never loses items.
// =====================================================================
LIB.returnGear = function (npc, st, world) {
	if (!st) return 0;
	var inv = npc.getInventory();
	var items = [];
	var take = function (it) { try { if (it && !it.isEmpty()) items.push(it); } catch (e) {} };

	take(inv.getRightHand());
	take(inv.getLeftHand());
	take(inv.getProjectile());
	for (var s = 0; s <= 3; s++) take(inv.getArmor(s));
	for (var d = 0; d <= 8; d++) take(inv.getDropItem(d));   // leftover ammo
	if (items.length === 0) return 0;

	var state = LIB.state(world);
	var rooms = LIB.trimFactionRooms(world, st.faction, state);
	var placed = 0, dropBlock = null, dropWorld = null;

	for (var r = 0; r < rooms.length && items.length > 0; r++) {
		try {
			var rworld = LIB.worldForRoom(world, rooms[r]);
			if (!rworld) continue;
			if (!LIB.boxInClaim(rworld, rooms[r], st.faction)) continue;
			var chests = LIB.scanChests(rworld, rooms[r]);
			if (chests.length && !dropBlock) { dropBlock = chests[0].block; dropWorld = rworld; }
			for (var it = 0; it < items.length; it++) {
				var spot = null;
				for (var ci = 0; ci < chests.length && !spot; ci++) {
					var cont = chests[ci].cont;
					for (var i = 0; i < cont.getSize(); i++) {
						try {
							var s2 = cont.getSlot(i);
							if (!s2 || s2.isEmpty()) { spot = { c: cont, i: i }; break; }
						} catch (e2) {}
					}
				}
				if (spot) {
					try {
						spot.c.setSlot(spot.i, items[it].copy());
						items.splice(it, 1);
						it--;
						placed++;
					} catch (e3) {}
				}
			}
		} catch (e4) {}
	}

	// leftovers: drop at the NPC (recall happens where the soldier is);
	// items never vanish.
	for (var L = 0; L < items.length; L++) {
		try { npc.dropItem(items[L]); } catch (e5) {}
	}

	// returned guns may be worn — repair them (and other stored guns) now
	try { LIB.autoRepairArmory(world, st.faction, state); } catch (eRep) {}
	LIB.clearGear(npc);
	return placed;
};

LIB.clearGear = function (npc) {
	var inv = npc.getInventory();
	try { inv.setRightHand(null); } catch (e) {}
	try { inv.setLeftHand(null); } catch (e2) {}
	try { inv.setProjectile(null); } catch (e3) {}
	for (var s = 0; s <= 3; s++) { try { inv.setArmor(s, null); } catch (e4) {} }
	for (var d = 0; d <= 8; d++) { try { inv.setDropItem(d, null, 100); } catch (e5) {} }
};

// =====================================================================
// RECALL — gear back to the armory pool, then despawn (slot freed).
// Death is the exception: gear drops on the ground, never returned.
// =====================================================================
LIB.recall = function (npc, st, world, cfg) {
	try {
		if (!st) st = LIB.npcGet(npc);
		if (!world) world = npc.getWorld();
		LIB.returnGear(npc, st, world);
	} catch (e) {}
	try { npc.despawn(); } catch (e3) {}
};

// =====================================================================
// DEATH — worn/held gear is NOT in getItemsRNG() (verified in source:
// only the drops map feeds it), so the died hook must add it to
// event.droppedItems or armor/guns would vanish. Ammo in drop slots is
// already included by the engine.
// =====================================================================
LIB.appendWornToDrops = function (event, npc) {
	try {
		var inv = npc.getInventory();
		var add = [];
		var push = function (it) { try { if (it && !it.isEmpty()) add.push(it); } catch (e) {} };
		push(inv.getRightHand());
		push(inv.getLeftHand());
		push(inv.getProjectile());
		for (var s = 0; s <= 3; s++) push(inv.getArmor(s));
		if (add.length === 0) return;

		var merged = [];
		var old = event.droppedItems;
		if (old) {
			for (var j = 0; j < old.length; j++) merged.push(old[j]);
		}
		for (var k = 0; k < add.length; k++) merged.push(add[k]);
		try {
			event.droppedItems = Java.to(merged, "noppes.npcs.api.item.IItemStack[]");
		} catch (e2) {
			// fallback: spawn the worn gear directly at the death spot
			for (var m = 0; m < add.length; m++) {
				try { npc.dropItem(add[m]); } catch (e3) {}
			}
		}
	} catch (e) {}
};

// =====================================================================
// SOLDIER-KILL LOOT — when an enemy soldier kills this soldier, the
// victim's gear transfers DIRECTLY into the killer faction's armory pool
// (no ground drop). Player/mob kills keep the normal ground drop, and
// soldiers never take anything from players. Items that don't fit in
// the killer faction's armory drop at the corpse as usual.
// =====================================================================
LIB.killerOf = function (event) {
	var src = null;
	try { src = event.source; } catch (e) {}
	if (!src) return null;
	try { if (LIB.identityOf(src)) return src; } catch (e2) {}
	try { if (src.typeOf && src.typeOf(1)) return src; } catch (e3) {}
	// projectile source → owning shooter (TACZ bullets etc.)
	try {
		var mc = src.getMCEntity && src.getMCEntity();
		if (mc && mc.getOwner) {
			var ow = mc.getOwner();
			if (ow) {
				try { return LIB.api().getIEntity(ow); } catch (e4) {}
			}
		}
	} catch (e5) {}
	return src;
};

// inserts stack copies into the first empty slots of any still-valid
// room chests of `faction`; placed stacks are spliced out of `items`
// (leftovers remain in the array). Returns placed count.
LIB.insertIntoArmory = function (world, faction, items) {
	var placed = 0;
	var state = LIB.state(world);
	var rooms = LIB.trimFactionRooms(world, faction, state);
	for (var r = 0; r < rooms.length && items.length > 0; r++) {
		try {
			var rworld = LIB.worldForRoom(world, rooms[r]);
			if (!rworld) continue;
			if (!LIB.boxInClaim(rworld, rooms[r], faction)) continue;
			var chests = LIB.scanChests(rworld, rooms[r]);
			for (var it = 0; it < items.length; it++) {
				var spot = null;
				for (var ci = 0; ci < chests.length && !spot; ci++) {
					var cont = chests[ci].cont;
					for (var i = 0; i < cont.getSize(); i++) {
						try {
							var s2 = cont.getSlot(i);
							if (!s2 || s2.isEmpty()) { spot = { c: cont, i: i }; break; }
						} catch (e) {}
					}
				}
				if (spot) {
					try {
						spot.c.setSlot(spot.i, items[it].copy());
						items.splice(it, 1);
						it--;
						placed++;
					} catch (e2) {}
				}
			}
		} catch (e3) {}
	}
	// looted guns may be worn — repair stored guns with available kits
	try { LIB.autoRepairArmory(world, faction, state); } catch (eRep) {}
	return placed;
};

// died-hook helper: returns true when the kill was by an enemy soldier
// and the loot was handled here (transferred, leftovers left in
// event.droppedItems). Returns false for player/mob/same-faction kills
// (normal ground drop via appendWornToDrops).
LIB.trySoldierLootTransfer = function (event, npc, st) {
	try {
		if (!event || !npc || !st) return false;
		var killer = LIB.killerOf(event);
		if (!killer) return false;
		var kid = LIB.identityOf(killer);
		if (!kid) return false;
		if (!LIB.hostileFaction(kid.faction, st.faction)) return false;

		var world = npc.getWorld();
		var items = [];
		var take = function (it) { try { if (it && !it.isEmpty()) items.push(it.copy()); } catch (e) {} };
		var inv = npc.getInventory();
		take(inv.getRightHand());
		take(inv.getLeftHand());
		take(inv.getProjectile());
		for (var s = 0; s <= 3; s++) take(inv.getArmor(s));
		var drops = event.droppedItems || [];
		for (var d = 0; d < drops.length; d++) {
			try { if (drops[d] && !drops[d].isEmpty()) items.push(drops[d].copy()); } catch (e2) {}
		}

		LIB.insertIntoArmory(world, kid.faction, items);
		// whatever remains unplaced drops at the corpse via droppedItems
		try {
			event.droppedItems = Java.to(items, "noppes.npcs.api.item.IItemStack[]");
		} catch (e3) {
			for (var m = 0; m < items.length; m++) {
				try { npc.dropItem(items[m]); } catch (e4) {}
			}
			try { event.droppedItems = Java.to([], "noppes.npcs.api.item.IItemStack[]"); } catch (e5) {}
		}
		return true;
	} catch (e7) { return false; }
};

// true when the NPC stands in a chunk claimed by its own faction
LIB.atBase = function (npc, st) {
	try {
		return String(LIB.claimAt(npc.getWorld(), npc.getBlockX(), npc.getBlockY(), npc.getBlockZ()))
			=== String(st.faction);
	} catch (e) { return false; }
};

// Spawn-loadout rule: a soldier who finishes init without a real TACZ gun
// in hand is melee-only. The decisive cap is the NPC's ranged
// "max firing range" set to 1 block (the ranged goal only fires when the
// target is within range²), so it cannot shoot across the battlefield on
// any CustomNPCs build. The projectile slot is also cleared and real-gears
// turned off as belt-and-braces. Soldiers spawned WITH a TACZ gun keep
// real-gears shooting and their normal range.
LIB.enforceMeleeOnlyWithoutGun = function (npc) {
	var inv = null;
	try { inv = npc.getInventory(); } catch (e0) {}
	if (!inv) return false;
	var hasGun = false;
	try { hasGun = LIB.isGun(inv.getRightHand()); } catch (eGun) {}
	if (hasGun) return false;
	try { npc.getStats().getRanged().setRange(1); } catch (eRange) {}
	try { inv.setProjectile(null); } catch (eProj) {}
	try { npc.useRealGears(false); } catch (eRG) {}
	return true;
};

// Melee reach cap. A Guard/Raider clone can carry a huge melee "attack
// range" in its template; CNPC then lands melee hits from far away with no
// projectile, no shot sound, and no relation to any ranged stat. That is
// the "silent long-range shooting" symptom. Cap the stat and hard-stop any
// stray long melee hit in the meleeAttack handler.
LIB.SOLDIER_MELEE_REACH = 3;                 // blocks (CNPC squares it)
LIB.soldierMeleeCap = function (npc) {
	try { npc.getStats().getMelee().setRange(LIB.SOLDIER_MELEE_REACH); } catch (e1) {}
};

// =====================================================================
// SOLDIER INIT (shared by guard.js + raider.js) — the clone's init
// fires from reset() right after raidcore writes its state, so state is
// always present for real deployments. A template NPC without fnpc
// state was NOT spawned by raidcore → stray → despawn itself (the forge
// script is the only spawner).
// =====================================================================
LIB.soldierInit = function (event, role, healthCfgKey, aggroCfgKey) {
	var npc = event.npc;
	var world = npc.getWorld();
	var cfg = LIB.config(world);
	var st = LIB.npcGet(npc);
	if (!st || st.role !== role) {
		try { npc.despawn(); } catch (e2) {}
		return null;
	}
	if (!st.spawnedAt) st.spawnedAt = Date.now();
	if (!st.postHome) st.postHome = { x: npc.getX(), y: npc.getY(), z: npc.getZ() };
	if (st.scanOffset === undefined) st.scanOffset = Math.floor(Math.random() * 20);
	// flyer roll: once per soldier at first init, persisted in state so
	// chunk/script reloads never reshuffle who can fly (deployGuards
	// may preset it for midair placement — then this is skipped)
	if (st.flyer === undefined) st.flyer = LIB.rollFlyer(cfg);

	var ldrName = null;
	try {
		var ldrRef = LIB.leaderRefOf(st);
		if (ldrRef && ldrRef.name) ldrName = ldrRef.name;
	} catch (e3x) {}
	LIB.setTitle(npc, st.faction, role, role === "raider" ? cfg.raiderCloneName : cfg.guardCloneName, ldrName);
	LIB.applySkin(npc, st.skinUrl);
	try { npc.getStats().setRespawnType(3); } catch (e3) {}      // 3 = never respawn
	// Script drives all movement (follow/leash): the template AI's
	// return-home would fight navigateTo orders between our scans.
	try { npc.getAi().setReturnsHome(false); } catch (e3b) {}
	// Retaliation stays ON (Normal): soldiers fight back against whoever
	// attacks them. The own-faction exception is enforced script-side
	// (target() handler + acquireTargets clear) — see lib.isFriendlyToUs.
	try { npc.getAi().setRetaliateType(0); } catch (e3c) {}
	// flyers: flying navigation (1) instead of ground (0). Applied on
	// every init from the persisted roll; the same-value setMeleeRange
	// kick sets updateAI so tasks/navigation rebuild even when init
	// fires outside reset() (setNavigationType alone doesn't).
	try { npc.getAi().setNavigationType(st.flyer ? 1 : 0); } catch (eNav) {}
	try {
		var mrNow = npc.getStats().getRanged().getMeleeRange();
		npc.getStats().getRanged().setMeleeRange(mrNow);
	} catch (eNav2) {}
	try { npc.getStats().setMaxHealth(cfg[healthCfgKey]); } catch (e4) {}
	try { npc.setHealth(cfg[healthCfgKey]); } catch (e5) {}
	try { npc.getStats().setAggroRange(cfg[aggroCfgKey]); } catch (e6) {}

	var eq = "skipped";
	try { eq = LIB.equip(npc, st, world, cfg); }
	catch (e6c) {}
	// Spawn rule: no TACZ gun after gear allocation → melee-only.
	try { LIB.enforceMeleeOnlyWithoutGun(npc); } catch (eMelee) {}
	// Never inherit an inflated melee reach from the clone template.
	try { LIB.soldierMeleeCap(npc); } catch (eMeleeCap) {}
	st.equipStatus = eq;
	LIB.npcSet(npc, st);
	return { npc: npc, world: world, cfg: cfg, st: st };
};

// ~1 Hz per-NPC scan gate. CNPC only dispatches the script tick every
// 10 game ticks at a FIXED phase (tickCount % 10 == 0), so gating on
// (age % 20) can miss forever depending on phase — gate on wall-clock
// time in tempdata instead (dispatch cadence is 2 Hz, scan at ~1 Hz).
LIB.scanDue = function (npc, st) {
	try {
		var td = npc.getTempdata();
		var now = Date.now();
		var last = td.get("fnpcScanAt");
		last = last ? Number(last) : 0;
		if (now - last >= 1000) {
			td.put("fnpcScanAt", now);
			return true;
		}
		return false;
	} catch (e) { return true; }
};
