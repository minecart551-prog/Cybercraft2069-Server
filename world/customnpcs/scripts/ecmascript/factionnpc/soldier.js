/*
 * soldier.js — Raider brain. Attach to the Raider TEMPLATE container
 * (inline code + [lib.js, soldier.js] attached files — see README.md).
 *
 * Behaviour (plan section 5, revised):
 *   init  — title "[Faction] Raider", never-respawn, health/aggro from
 *           config, gear from the armory pool (same path as guards).
 *   tick  — ~1 Hz scan (throttled via LIB.scanDue):
 *             * timeout / recall mode → gear returns, despawn
 *             * follow the commander (navigateTo inside follow range;
 *               light per-tick follow between scans)
 *             * acquire targets: enemy soldiers (title check) + hostile
 *               players within raiderAggroRange → setAttackTarget, so
 *               raiders fight the defender's guards symmetric to plan 3.6
 *             * SIMULATED RAIDING (no blocks are broken): when the
 *               commander ordered a target claim, the raider camps a spot
 *               inside it, DANCES, and every raidStealSeconds (config,
 *               default 2) siphons wealthPerBlock wealth power from the
 *               defender via InteractionManager.applyNpcBreakPenalty —
 *               which also logs the raid event (guards alarm-deploy) and
 *               notifies the defender. Stops when the defender is broke.
 *   target — retaliation is ON, but own-faction/allied targets cancelled.
 *   died  — gear DROPS on the ground (never auto-returned).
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
	var cfg = r.cfg;
	if (!st.mode) st.mode = "follow";
	if (st.wealthPerBlock === undefined || st.wealthPerBlock === null) {
		st.wealthPerBlock = cfg.raidWealthPerBlock;
	}
	LIB.npcSet(r.npc, st);
}

// Retaliation is ON (soldiers fight back against attackers) — but never
// against our own faction / allies: cancel such targets instantly.
function target(event) {
	try {
		var st = LIB.npcGet(event.npc);
		if (st && event.entity && LIB.isFriendlyToUs(event.entity, st.faction)) {
			event.entity = null;
		}
	} catch (e) {}
}

function fnpcCommander(world, st) {
	if (!st || !st.commander) return null;
	try {
		if (st.commander.uuid) {
			var e = world.getEntity(String(st.commander.uuid));
			if (e && e.isAlive()) return e;
		}
	} catch (err) {}
	try {
		if (st.commander.name) {
			var p = world.getPlayer(String(st.commander.name));
			if (p && p.isAlive()) return p;
		}
	} catch (err2) {}
	return null;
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
	try {
		if (st.mode === "raid" && st.target) return;
		var tgt = null;
		try { tgt = npc.getAttackTarget(); } catch (e) {}
		if (tgt) return;
		var commander = fnpcCommander(world, st);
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

	var now = Date.now();

	// lifetime / explicit recall
	if (st.mode === "recall") { LIB.recall(npc, st, world, cfg); return; }
	if (st.spawnedAt && now - st.spawnedAt > cfg.raidTimeoutSeconds * 1000) {
		LIB.recall(npc, st, world, cfg);
		return;
	}

	var commander = fnpcCommander(world, st);
	var dim = null;
	try { dim = String(world.getDimension().getId()); } catch (e) {}

	// --- combat: enemy soldiers + hostile players (plan 3.6) ---
	LIB.acquireTargets(npc, st.faction, cfg.raiderAggroRange);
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
			if (dSpot > 3.5 && dTarget > 16) {
				fnpcAnim(npc, FNP_ANIM_NONE);
				// stuck approaching the same spot? snap there after ~8 scans
				var tries = 0;
				try { tries = Number(npc.getTempdata().get("raidTries") || 0) + 1; npc.getTempdata().put("raidTries", tries); } catch (e4) {}
				if (tries >= 8) {
					try { npc.setPosition(spot.x, spot.y, spot.z); } catch (e4b) {}
					try { npc.getTempdata().remove("raidTries"); } catch (e4c) {}
				} else {
					try { npc.navigateTo(spot.x, spot.y, spot.z, 2.2); } catch (e5) {}
				}
				try { npc.getTempdata().remove("stealSince"); } catch (e6) {}
				return;
			}
			try { npc.getTempdata().remove("raidTries"); } catch (e4d) {}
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
				var amount = (st.wealthPerBlock !== undefined && st.wealthPerBlock !== null)
					? st.wealthPerBlock : cfg.raidWealthPerBlock;
				LIB.applyRaid(world, st.target.x, st.target.y, st.target.z, st.faction, amount);
			} catch (e12) {
				try { log("[soldier] raid steal failed: " + e12); } catch (e13) {}
			}
			try { td.put("stealSince", now); } catch (e14) {}
			return;
		}
		// defender broke → stop dancing/stealing, fall through to follow
		fnpcAnim(npc, FNP_ANIM_NONE);
		if (st.raidSpot) { st.raidSpot = null; LIB.npcSet(npc, st); }
		try { npc.getTempdata().remove("stealSince"); } catch (e15) {}
		try { npc.getTempdata().remove("raidTries"); } catch (e15b) {}
	}

	// --- follow the commander (scan pass: catch-up teleport if stranded) ---
	fnpcAnim(npc, FNP_ANIM_NONE);
	if (commander) {
		var d = LIB.distEnt(npc, commander);
		if (d > 80) {
			// stranded far behind (chunk/path failure): snap to commander
			try { npc.setPosition(commander.getX(), commander.getY() + 1, commander.getZ()); }
			catch (e16) {
				try { npc.navigateTo(commander.getX(), commander.getY(), commander.getZ(), 4.0); } catch (e17) {}
			}
		} else if (d > cfg.soldierFollowRange * 0.5) {
			try { npc.navigateTo(commander.getX(), commander.getY(), commander.getZ(), fnpcFollowSpeed(d)); } catch (e18) {}
		} else if (d < cfg.soldierFollowRange * 0.4) {
			try { if (npc.isNavigating()) npc.clearNavigation(); } catch (e19) {}
		}
	}
}

function died(event) {
	// gear drops on the ground (never auto-returned on death)
	LIB.appendWornToDrops(event, event.npc);
}
