/*
 * guard.js — Guard brain. Attach to the Guard TEMPLATE container
 * (inline code + [lib.js, guard.js] attached files — see README.md).
 *
 * Event flow (verified against this fork's source):
 *   init  — fires synchronously on reset() right after raidcore spawns the
 *           clone (state already written to storeddata), and on script
 *           reload / chunk re-init. Sets title, never-respawn, health,
 *           aggro range, and pulls gear from the armory pool.
 *   tick  — per-NPC UpdateEvent (dispatched every 10 game ticks by CNPC).
 *           Throttled to ~1 Hz per guard via LIB.scanDue (wall-clock).
 *           Acquires targets (shared lib path), leashes to postHome, and
 *           runs the stand-down check (plan 3.5): no hostile in range +
 *           no recent raid event → staggered recall (gear returns first).
 *   died  — gear DROPS on the ground (worn/held items appended to
 *           event.droppedItems) — unless an enemy soldier landed the
 *           kill: then loot transfers straight to their armory pool.
 */

function init(event) {
	LIB.soldierInit(event, "guard", "guardHealth", "guardAggroRange");
}

// Retaliation is ON (soldiers fight back against attackers) — but never
// against our own faction / allies: cancel such targets instantly.
function target(event) {
	try {
		var st = LIB.npcGet(event.npc);
		if (st && event.entity && LIB.isFriendlyToUs(event.entity, st.faction)) {
			try { log("[guard] cancelling friendly target " + event.entity.getName() + " for " + event.npc.getName()); } catch (e2) {}
			event.entity = null;
		}
	} catch (e) {}
}

function tick(event) {
	var npc = event.npc;
	var world = npc.getWorld();
	var cfg = LIB.config(world);
	var st = LIB.npcGet(npc);
	if (!st || st.role !== "guard") return;
	if (!LIB.scanDue(npc, st)) return;

	var now = Date.now();

	// one-time heartbeat so the console proves tick is alive for this guard
	try {
		var td0 = npc.getTempdata();
		if (!td0.get("hbLogged")) {
			td0.put("hbLogged", 1);
			log("[guard] tick alive: '" + npc.getName() + "' faction='" + st.faction + "' equip=" + (st.equipStatus || "?"));
		}
	} catch (e0) {}

	// hard-cap safety net (plan 3.5)
	if (st.spawnedAt && now - st.spawnedAt > cfg.guardHardCapMinutes * 60000) {
		LIB.recall(npc, st, world, cfg);
		return;
	}

	// stand-down: no hostile in range AND no recent raid event on my faction
	var hostile = false, recentRaid = false;
	try { hostile = LIB.hostileNear(npc, st.faction, cfg.guardStandDownRange); } catch (e) {}
	try { recentRaid = LIB.recentRaidsOn(st.faction, now - cfg.raidQuietMinutes * 60000).length > 0; } catch (e2) {}

	if (!hostile && !recentRaid) {
		var td = null, sd = null;
		try { td = npc.getTempdata(); sd = td.get("standDownAt"); } catch (e3) {}
		if (sd === null || sd === undefined) {
			var at = now + Math.floor(Math.random() * 3000);       // stagger 0-3 s
			try { td.put("standDownAt", at); } catch (e4) {}
			try { log("[guard] " + npc.getName() + " stand-down scheduled (hostile=" + hostile + ", recentRaid=" + recentRaid + ")"); } catch (e4b) {}
		} else if (now >= Number(sd)) {
			try { log("[guard] " + npc.getName() + " standing down (recall)"); } catch (e4c) {}
			LIB.recall(npc, st, world, cfg);
			return;
		}
	} else {
		try { npc.getTempdata().remove("standDownAt"); } catch (e5) {}
	}

	// acquire targets: hostile players + enemy soldiers (shared path)
	LIB.acquireTargets(npc, st.faction, cfg.guardAggroRange);

	// leash home when idle and too far from post
	try {
		if (!npc.getAttackTarget() && st.postHome) {
			var d = LIB.dist3(npc.getX(), npc.getY(), npc.getZ(),
				st.postHome.x, st.postHome.y, st.postHome.z);
			if (d > cfg.guardLeashRange) {
				npc.navigateTo(st.postHome.x, st.postHome.y, st.postHome.z, 2.0);
			}
		}
	} catch (e6) {}
}

function died(event) {
	// Enemy-soldier kill → loot transfers straight to their armory pool.
	// Anything else (player/mob kill) → gear drops on the ground.
	var st = LIB.npcGet(event.npc);
	if (st && LIB.trySoldierLootTransfer(event, event.npc, st)) return;
	LIB.appendWornToDrops(event, event.npc);
}
