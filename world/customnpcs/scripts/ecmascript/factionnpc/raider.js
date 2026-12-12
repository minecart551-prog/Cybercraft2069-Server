/*
 * raider.js — Raider brain. Attach to the Raider TEMPLATE container
 * (inline code + [lib.js, raider.js] attached files — see README.md).
 *
 * Behaviour (plan section 5, revised):
 *   init  — title "[Faction] LeaderName", never-respawn, health/aggro from
 *           config, gear from the armory pool (same path as guards).
 *   tick  — ~1 Hz scan (throttled via LIB.scanDue):
 *             * recall button → MARCH HOME: follows its leader back and
 *               only despawns (gear returns) once inside own-faction
 *               claim; stops fighting entirely en route (targets
 *               cleared, retaliation off), stops stealing, follow
 *               toggle overridden. No lifetime timeout — raiders stay
 *               until killed or recalled home.
 *             * follow the group leader (the spawner) inside follow
 *               range (light per-tick follow between scans); if the
 *               leader is gone, the NEAREST commander-rank faction
 *               member in this world is adopted as fallback. Follow can
 *               be toggled off per group (st.follow === false) from the
 *               command GUI — combat and ordered raids still happen.
 *             * squad roles: ATTACKERS (first half of each deploy)
 *               acquire enemy soldiers + hostile players at full
 *               raiderAggroRange and fight the defender's guards —
 *               when no threat is in range they mine like everyone
 *               else; MINERS acquire nothing proactively — enemy
 *               soldiers and hostile players are fought solely via
 *               retaliation (when shot), otherwise they keep mining.
 *               When an attacker dies, the nearest miner in
 *               the group is promoted to attacker (died hook).
 *             * SIMULATED RAIDING (no blocks are broken): when the
 *               commander ordered a target claim, raiders camp spots
 *               inside it, DANCE, and every raidStealSeconds (config,
 *               default 2) siphons cfg.raidWealthPerBlock (read live
 *               from config at steal time) from the
 *               defender via InteractionManager.applyNpcBreakPenalty —
 *               which also logs the raid event (guards alarm-deploy) and
 *               notifies the defender. Stops when the defender is broke.
 *   target — retaliation is ON, but own-faction/allied targets cancelled.
 *   died  — gear DROPS on the ground (never auto-returned) — unless an
 *           enemy soldier landed the kill: then the loot transfers
 *           straight into the killer faction's armory pool instead.
 */

var FNP_ANIM_NONE = 0;
var FNP_ANIM_DANCE = 5;   // AnimationType.DANCE

function fnpcAnim(npc, val) {
	try {
		if (npc.getAi().getAnimation() !== val) npc.getAi().setAnimation(val);
	} catch (e) {}
}

function init(event) {
	var r = LIB.soldierInit(event, "raider", "raiderHealth", "raiderAggroRange");
	if (!r) return;
	var st = r.st;
	if (!st.mode) st.mode = "follow";
	if (!st.squadRole) st.squadRole = "miner";   // legacy raiders (pre-role) default to miners
	// NOTE: steal amount is NOT stored per-NPC anymore — it is read live
	// from LIB config (raidWealthPerBlock) at steal time, so config
	// changes apply to raiders already deployed.
	LIB.npcSet(r.npc, st);
}

// Retaliation is ON (soldiers fight back against attackers) — but never
// against our own faction / allies: cancel such targets instantly.
// Exception: while marching home (recall mode) soldiers don't fight at
// all — every target is cancelled so they just follow their leader back.
function target(event) {
	try {
		var st = LIB.npcGet(event.npc);
		if (st && st.mode === "recall") {
			event.entity = null;
			return;
		}
		if (st && event.entity && LIB.isFriendlyToUs(event.entity, st.faction)) {
			event.entity = null;
		}
	} catch (e) {}
}

function fnpcFindPlayer(world, ref) {
	if (!ref) return null;
	try {
		if (ref.uuid) {
			var e = world.getEntity(String(ref.uuid));
			if (e && e.isAlive()) return e;
		}
	} catch (err) {}
	try {
		if (ref.name) {
			var p = world.getPlayer(String(ref.name));
			if (p && p.isAlive()) return p;
		}
	} catch (err2) {}
	return null;
}

function fnpcValidCommander(p, faction) {
	try {
		if (!p || !p.isAlive()) return false;
		if (String(LIB.playerFaction(p)) !== String(faction)) return false;
		var rank = null;
		try { rank = p.getFactionRank(); } catch (e) {}
		return LIB.isCommander(rank);
	} catch (err3) { return false; }
}

// The player this raider follows/obeys right now: its group leader (the
// spawner) while they are a valid commander of the faction; otherwise
// the nearest valid commander in this world (fallback adoption).
function fnpcResolveCommander(npc, world, st) {
	if (!st) return null;
	var ref = st.leader || st.commander || null;
	var p = fnpcFindPlayer(world, ref);
	if (p && fnpcValidCommander(p, st.faction)) return p;
	var best = null, bestD = Infinity;
	try {
		var players = world.getAllPlayers();
		for (var i = 0; i < players.length; i++) {
			var c = players[i];
			if (!fnpcValidCommander(c, st.faction)) continue;
			var d = LIB.distEnt(npc, c);
			if (d < bestD) { bestD = d; best = c; }
		}
	} catch (err) {}
	return best;
}

function fnpcFollowSpeed(d) {
	if (d > 48) return 4.0;
	if (d > 16) return 2.5;
	return 1.6;
}

// Lightweight per-tick follow (no scan gating): navigateTo must be
// re-issued frequently or the path goes stale/AI wanders off. Skipped
// while in combat or while raiding (scan pass owns raid positioning).
function fnpcLightFollow(npc, world, st) {
	if (st.follow === false && st.mode !== "recall") return;
	try {
		if (st.mode === "raid" && st.target) return;
		var tgt = null;
		try { tgt = npc.getAttackTarget(); } catch (e) {}
		if (tgt && st.mode === "recall") {
			// marching home: drop the target and keep following
			try { npc.setAttackTarget(null); } catch (e2t) {}
		} else if (tgt) return;
		var commander = fnpcResolveCommander(npc, world, st);
		if (!commander) return;
		var d = LIB.distEnt(npc, commander);
		if (d > 6) {
			npc.navigateTo(commander.getX(), commander.getY(), commander.getZ(), fnpcFollowSpeed(d));
		}
	} catch (e2) {}
}

function tick(event) {
	var npc = event.npc;
	var world = npc.getWorld();
	var cfg = LIB.config(world);
	var st = LIB.npcGet(npc);
	if (!st || st.role !== "raider") return;
	if (!LIB.scanDue(npc, st)) { fnpcLightFollow(npc, world, st); return; }

	// init only runs on spawn/reset; re-assert the combat profile here so
	// already-deployed raiders also stop long-range silent melee shots.
	try { LIB.enforceMeleeOnlyWithoutGun(npc); } catch (eGun) {}
	try { LIB.soldierMeleeCap(npc); } catch (eMeleeCap) {}

	var now = Date.now();

	// recall button: march home — despawn only once inside own claim.
	// Falls through to the no-combat follow below (raid block requires
	// mode "raid", so stealing stops immediately; combat section skips
	// acquisition entirely while marching).
	// (No lifetime timeout: raiders stay until killed or recalled home.)
	if (st.mode === "recall" && LIB.atBase(npc, st)) {
		LIB.recall(npc, st, world, cfg);
		return;
	}

	var commander = fnpcResolveCommander(npc, world, st);
	var dim = null;
	try { dim = String(world.getDimension().getId()); } catch (e) {}

	// --- combat: enemy soldiers + hostile players (plan 3.6) ---
	// Marching home (recall): NO fighting — clear any current target,
	// retaliation off, skip acquisition; follow block below walks them home.
	if (st.mode === "recall") {
		try { npc.getAi().setRetaliateType(3); } catch (e2r) {}
		try { if (npc.getAttackTarget()) npc.setAttackTarget(null); } catch (e2r2) {}
	} else {
		// Attackers acquire everyone at full range. Miners acquire nothing
		// proactively — both enemy soldiers and hostile players are fought
		// solely via native retaliation (a target already set by onAttack
		// when shot is preserved by acquireTargets' friendly-clear rule,
		// so passing 0/0 just runs that cleanup).
		if (st.squadRole === "attacker") LIB.acquireTargets(npc, st.faction, cfg.raiderAggroRange);
		else LIB.acquireTargets(npc, st.faction, cfg.raiderAggroRange, 0, 0);
		var tgt = null;
		try { tgt = npc.getAttackTarget(); } catch (e2) {}
		if (tgt && commander) {
			// don't chase off away from the commander we follow
			try {
				if (LIB.distEnt(tgt, commander) > cfg.soldierFollowRange + cfg.raiderAggroRange
					&& LIB.distEnt(npc, commander) > cfg.soldierFollowRange) {
					npc.setAttackTarget(null);
					tgt = null;
				}
			} catch (e3) {}
		}
		if (tgt) { fnpcAnim(npc, FNP_ANIM_NONE); return; }   // combat movement handled by CustomNPCs AI
	}

	// --- simulated raid: camp the target claim, dance, siphon wealth ---
	if (st.mode === "raid" && st.target && st.target.dim === dim && commander) {
		var wealth = LIB.factionWealth(st.target.faction);
		if (wealth > 0) {
			if (!st.raidSpot) {
				var bx = Math.round(st.target.x + (Math.random() * 9 - 4));
				var bz = Math.round(st.target.z + (Math.random() * 9 - 4));
				var topY = LIB.surfaceTopBlockY(world, bx, bz, st.target.y);
				st.raidSpot = { x: bx + 0.5, y: (topY === null || topY === undefined ? st.target.y + 1 : topY + 1), z: bz + 0.5 };
				LIB.npcSet(npc, st);
			}
			var spot = st.raidSpot;
			var dSpot = LIB.dist3(npc.getX(), npc.getY(), npc.getZ(), spot.x, spot.y, spot.z);
			var dTarget = LIB.dist3(npc.getX(), npc.getY(), npc.getZ(), st.target.x, st.target.y, st.target.z);
			// Both roles mine when idle: an attacker only reaches this block
			// when acquisition found no threat (a target would have returned
			// above), so it dances/steals like a miner until a guard shows up.
			if (dSpot > 3.5 && dTarget > 16) {
				fnpcAnim(npc, FNP_ANIM_NONE);
				try { npc.navigateTo(spot.x, spot.y, spot.z, 2.2); } catch (e5) {}
				try { npc.getTempdata().remove("stealSince"); } catch (e6) {}
				return;
			}
			// in position: dance + steal on the configured interval
			fnpcAnim(npc, FNP_ANIM_DANCE);
			var intervalSec = (cfg.raidStealSeconds === undefined || cfg.raidStealSeconds === null)
				? (cfg.mineSeconds || 2) : cfg.raidStealSeconds;
			var td = npc.getTempdata();
			var since = null;
			try { since = td.get("stealSince"); } catch (e9) {}
			if (since === null || since === undefined) {
				try { td.put("stealSince", now); } catch (e10) {}
				return;
			}
			if (now - Number(since) < intervalSec * 1000) return;

			try {
				LIB.applyRaid(world, st.target.x, st.target.y, st.target.z, st.faction, cfg.raidWealthPerBlock);
			} catch (e12) {
				try { log("[raider] raid steal failed: " + e12); } catch (e13) {}
			}
			try { td.put("stealSince", now); } catch (e14) {}
			return;
		}
		// defender broke → stop dancing/stealing, fall through to follow
		fnpcAnim(npc, FNP_ANIM_NONE);
		if (st.raidSpot) { st.raidSpot = null; LIB.npcSet(npc, st); }
		try { npc.getTempdata().remove("stealSince"); } catch (e15) {}
	}

	// --- follow leader/fallback (scan pass; follow only, never teleport) ---
	// recall march overrides the follow toggle so they always head home
	fnpcAnim(npc, FNP_ANIM_NONE);
	if (commander && (st.follow !== false || st.mode === "recall")) {
		var d = LIB.distEnt(npc, commander);
		if (d > cfg.soldierFollowRange * 0.5) {
			try { npc.navigateTo(commander.getX(), commander.getY(), commander.getZ(), fnpcFollowSpeed(d)); } catch (e18) {}
		} else if (d < cfg.soldierFollowRange * 0.4) {
			try { if (npc.isNavigating()) npc.clearNavigation(); } catch (e19) {}
		}
	}
}

function died(event) {
	var st = LIB.npcGet(event.npc);
	// Attacker down → promote the nearest miner in the same group so
	// the squad keeps its attacker count (miners are a finite pool:
	// with none left, nobody promotes and mining continues unguarded).
	try {
		if (st && st.squadRole === "attacker") {
			var apiD = LIB.api();
			var mates = LIB.soldiersOf(apiD, st.faction, "raider");
			var myKey = LIB.groupKey(st);
			var bestP = null, bestPD = Infinity;
			for (var pi = 0; pi < mates.length; pi++) {
				var mst = mates[pi].st;
				if (!mst || mst.squadRole !== "miner") continue;
				if (LIB.groupKey(mst) !== myKey) continue;
				try { if (String(mates[pi].npc.getUUID()) === String(event.npc.getUUID())) continue; } catch (e9x) {}
				var pd = LIB.distEnt(event.npc, mates[pi].npc);
				if (pd < bestPD) { bestPD = pd; bestP = mates[pi]; }
			}
			if (bestP) {
				bestP.st.squadRole = "attacker";
				LIB.npcSet(bestP.npc, bestP.st);
				try { log("[raider] " + bestP.npc.getName() + " promoted to attacker in group " + myKey); } catch (e9y) {}
			}
		}
	} catch (e9z) {}
	// Enemy-soldier kill → loot transfers straight to their armory pool.
	// Anything else (player/mob kill) → gear drops on the ground.
	if (st && LIB.trySoldierLootTransfer(event, event.npc, st)) return;
	LIB.appendWornToDrops(event, event.npc);
}

// TEMP-DIAG + SAFETY NET: CNPC's melee path (doHurtTarget) is silent — no
// projectile and no shot sound — and does not read any ranged/projectile
// stat. A clone template with an inflated melee "attack range" therefore
// looks like silent long-range shooting. Log the real distance and refuse
// any hit that is not actual melee reach.
function meleeAttack(event) {
	try {
		var npc = event.npc;
		var st = LIB.npcGet(npc);
		if (!st || (st.role !== "guard" && st.role !== "raider")) return;
		var tgt = event.target;
		if (!tgt) return;
		var d = npc.getPos().distanceTo(tgt.getPos());
		try {
			var td = npc.getTempdata();
			var last = Number(td.get("meleeDiagAt") || 0);
			if (Date.now() - last > 2000) {
				td.put("meleeDiagAt", Date.now());
				log("[combat-diag] melee " + st.role + " " + npc.getName() + " d=" + d.toFixed(2));
			}
		} catch (ed) {}
		if (d > LIB.SOLDIER_MELEE_REACH + 2) event.setCanceled(true);
	} catch (e) {}
}

// TEMP-DIAG: proves whether the real CustomNPCs projectile path ever fires.
function rangedLaunched(event) {
	try {
		var npc = event.npc;
		var st = LIB.npcGet(npc);
		if (!st || (st.role !== "guard" && st.role !== "raider")) return;
		var td = npc.getTempdata();
		var last = Number(td.get("rangedDiagAt") || 0);
		if (Date.now() - last <= 2000) return;
		td.put("rangedDiagAt", Date.now());
		var n = 0;
		try { n = event.projectiles ? event.projectiles.length : 0; } catch (e2) {}
		var ps = "empty";
		try {
			var p = npc.getInventory().getProjectile();
			if (p && !p.isEmpty()) ps = String(p.getName());
		} catch (e3) {}
		log("[combat-diag] RANGED " + st.role + " " + npc.getName() + " damage=" + event.damage + " projectiles=" + n + " projSlot=" + ps);
	} catch (e) {}
}
