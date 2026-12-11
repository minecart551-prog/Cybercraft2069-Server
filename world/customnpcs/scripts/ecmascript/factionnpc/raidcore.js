/*
 * raidcore.js — the ONE server-wide coordination script (ForgeScript global).
 * Attach to the forge container with lib.js BEFORE it (see README.md).
 *
 * Entry points:
 *   init(event)            — once per (re)load; seeds worlddata state.
 *   tick(event)            — 1 Hz (ServerTickHandler). Polls the Factions
 *                            Java NPC-raid ring buffer and auto-deploys
 *                            guards (alarm-style) on new raid events.
 *   trigger(event)         — id 777001 from /commandcontrol opens the
 *                            commander GUI for the calling player.
 *   customGuiButton(event) — commander GUI actions (deploy/recall/armory).
 *   customGuiClosed(event) — forgets the player's GUI screen state.
 *
 * This script is the ONLY spawner. Per-NPC brains live on the templates
 * (defender.js / soldier.js); this file owns placement, caps, squads and
 * the GUI. Spawns happen only inside the owning faction's own claims, in
 * loaded chunks only (lib.js placeSoldierSpawns).
 */

var RC = {};
RC.TRIGGER_GUI = 777001;                 // must match CmdCommandControl.TRIGGER_ID
RC.GUI_ID = 777100;                      // main screen
RC.GUI_ID_ARMORY = 777101;               // armory screen (routing key — see customGuiButton)
RC.screens = {};                         // uuid -> { faction:"..." } (screen state NOT stored here)

// button ids — main screen
RC.B = {
	DEPLOY_RAIDERS: 10, RECALL_RAIDERS: 11, RECALL_GUARDS: 12,
	DEPLOY_GUARDS_HERE: 13, EQUIP_ALL: 14, DEPOSIT_ALL: 15,
	TARGET_HERE: 16, STAND_DOWN: 17, OPEN_ARMORY: 20
};
// armory screen: text fields + buttons
RC.F = { AX: 30, AY: 31, AZ: 32, BX: 33, BY: 34, BZ: 35, PREF_GUN: 36 };
RC.AB = {
	POS_A: 40, POS_B: 41, REGISTER: 42, BACK: 43, SAVE_PREF: 44,
	REMOVE_BASE: 100
};

function rcPrimaryWorld(api) {
	try {
		var w = api.getIWorld("minecraft:overworld");
		if (w) return w;
	} catch (e) {}
	try {
		var ws = api.getIWorlds();
		if (ws && ws.length > 0) return ws[0];
	} catch (e2) {}
	return null;
}

function rcWorldForDim(api, dim) {
	try {
		var w = api.getIWorld(String(dim));
		if (w) return w;
	} catch (e) {}
	return rcPrimaryWorld(api);
}

function rcPlayerFaction(player) {
	try {
		var f = player.getFaction();
		if (f) return String(f);
	} catch (e) {}
	return LIB.playerFaction(player);
}

// =====================================================================
// Spawning (the only spawner in the system)
// =====================================================================
RC.spawnSoldier = function (world, st, spot) {
	var cfg = LIB.config(world);
	var tab = (st.role === "raider") ? cfg.raiderCloneTab : cfg.guardCloneTab;
	var name = (st.role === "raider") ? cfg.raiderCloneName : cfg.guardCloneName;
	var clone = null;
	try {
		clone = world.spawnClone(spot.x, spot.y, spot.z, tab, name);
	} catch (e) {
		try { log("[raidcore] spawnClone failed tab=" + tab + " name=" + name + ": " + e); } catch (e2) {}
		return null;
	}
	if (!clone) return null;
	// state BEFORE reset(): reset() runs the template init synchronously,
	// and init reads faction/role from storeddata.
	LIB.npcSet(clone, st);
	LIB.setTitle(clone, st.faction, st.role);
	try { clone.reset(); } catch (e3) {
		try { log("[raidcore] clone reset/init failed: " + e3); } catch (e4) {}
	}
	return clone;
};

RC.deployGuards = function (api, world, faction, anchor, batch, raidPoint, commander) {
	var cfg = LIB.config(world);
	var alive = LIB.countSoldiers(api, faction, "guard");
	var slots = cfg.maxGuards - alive;
	if (slots <= 0) return { spawned: 0, spots: 0, capped: true };
	var n = Math.min(slots, batch);
	var spots = LIB.placeSoldierSpawns(world, faction, anchor.x, anchor.y, anchor.z, n, cfg, cfg.guardSpawnDistance);
	var spawned = 0;
	for (var i = 0; i < spots.length; i++) {
		var st = {
			faction: faction, role: "guard", mode: "defend",
			raidPoint: raidPoint || null,
			postHome: { x: spots[i].x, y: spots[i].y, z: spots[i].z },
			commander: commander || null,
			wealthPerBlock: cfg.raidWealthPerBlock,
			spawnedAt: Date.now()
		};
		if (RC.spawnSoldier(world, st, spots[i])) spawned++;
	}
	return { spawned: spawned, spots: spots.length, capped: false };
};

RC.deployRaiders = function (api, world, faction, anchor, count, commander) {
	var cfg = LIB.config(world);
	var alive = LIB.countSoldiers(api, faction, "raider");
	var slots = cfg.maxRaiders - alive;
	if (slots <= 0) return { spawned: 0, spots: 0, capped: true };
	var n = Math.min(slots, count);
	// Raiders spawn AT the commander's position (y+1), stacked — the
	// commander is validated to be inside an own-claim chunk by the GUI,
	// so this always lands in own claims, in loaded chunks. [changed]
	var spot = { x: Math.floor(anchor.x) + 0.5, y: Math.floor(anchor.y) + 1, z: Math.floor(anchor.z) + 0.5 };
	var spots = [];
	for (var s = 0; s < n; s++) spots.push(spot);
	var spawned = 0;
	for (var i = 0; i < spots.length; i++) {
		var st = {
			faction: faction, role: "raider", mode: "follow",
			commander: commander,
			postHome: { x: spots[i].x, y: spots[i].y, z: spots[i].z },
			wealthPerBlock: cfg.raidWealthPerBlock,
			spawnedAt: Date.now()
		};
		if (RC.spawnSoldier(world, st, spots[i])) spawned++;
	}
	return { spawned: spawned, spots: spots.length, capped: false };
};

// =====================================================================
// Raid polling / alarm deploy
// =====================================================================
RC.onRaidEvent = function (api, ev) {
	var defender = String(ev.defender);
	var attacker = String(ev.attacker || "");
	if (!defender) return;
	if (attacker && LIB.allied(attacker, defender)) return;

	var world = rcWorldForDim(api, ev.dimension);
	if (!world) return;
	var cfg = LIB.config(world);

	var state = LIB.state(world);
	var last = state.cooldown[defender] || 0;
	if (Date.now() - last < cfg.guardDeployCooldownSeconds * 1000) return;

	var raidPoint = { x: Number(ev.x), y: Number(ev.y), z: Number(ev.z), dim: String(ev.dimension) };
	var res = RC.deployGuards(api, world, defender, raidPoint, cfg.guardsPerAlarm, raidPoint, null);
	var spawned = res ? res.spawned : 0;
	if (spawned > 0) {
		state.cooldown[defender] = Date.now();
		LIB.saveState(world, state);
		try { log("[raidcore] alarm: deployed " + spawned + " guards for " + defender + " (attacker " + (attacker || "?") + ")"); } catch (e) {}
	}
};

RC.pollRaids = function (api) {
	var IM = LIB.tryJava("io.icker.factions.core.InteractionManager");
	if (!IM) return;
	var world0 = rcPrimaryWorld(api);
	if (!world0) return;
	var poll = LIB.getPoll(world0);
	var cursor = poll;
	try {
		var list = IM.getRecentNpcRaids(poll);
		if (list) {
			for (var i = 0; i < list.size(); i++) {
				var ev = list.get(i);
				try { RC.onRaidEvent(api, ev); } catch (e) {
					try { log("[raidcore] raid deploy error: " + e); } catch (e2) {}
				}
				var t = Number(ev.time);
				if (t > cursor) cursor = t;
			}
		}
	} catch (e3) {}
	// advance cursor so the same events are never re-polled; idle ticks
	// move it to "now" (event times are always in the past).
	var now = Date.now();
	if (cursor < now) cursor = now;
	LIB.setPoll(world0, cursor);
};

// =====================================================================
// Forge entry points
// =====================================================================
function init(event) {
	try {
		var api = (event && event.API) ? event.API : LIB.api();
		var world = rcPrimaryWorld(api);
		if (world) {
			var st = LIB.state(world);
			if (!st._seeded) {
				st.cfg = st.cfg || {};
				st.armories = st.armories || {};
				st.loadouts = st.loadouts || {};
				st.cooldown = st.cooldown || {};
				st._seeded = 1;
				LIB.saveState(world, st);
			}
		}
		log("[raidcore] init OK — faction NPC coordination active");
	} catch (e) {
		try { log("[raidcore] init failed: " + e); } catch (e2) {}
	}
}

function tick(event) {
	try {
		var api = (event && event.API) ? event.API : LIB.api();
		RC.pollRaids(api);
	} catch (e) {
		try { log("[raidcore] tick error: " + e); } catch (e2) {}
	}
}

function trigger(event) {
	try {
		if (!event || event.id !== RC.TRIGGER_GUI) return;
		var player = event.entity;
		if (!player || !player.showCustomGui) return;
		var faction = rcPlayerFaction(player);
		if (!faction) {
			player.message("§cYou must be in a faction to use command control.");
			return;
		}
		RC.screens[String(player.getUUID())] = { screen: "main", faction: faction };
		RC.showMain(player, faction);
	} catch (e) {
		try { log("[raidcore] trigger GUI failed: " + e); } catch (e2) {}
	}
}

// =====================================================================
// GUI — main screen
// =====================================================================
RC.factionWealth = function (faction) {
	try {
		var Faction = LIB.tryJava("io.icker.factions.api.persistents.Faction");
		if (!Faction) return 0;
		var f = Faction.getByName(String(faction));
		return f ? Number(f.getWealthPower()) : 0;
	} catch (e) { return 0; }
};

RC.showMain = function (player, faction) {
	var api = LIB.api();
	var world = player.getWorld();
	var cfg = LIB.config(world);
	var state = LIB.state(world);
	var uuid = String(player.getUUID());
	RC.screens[uuid] = { screen: "main", faction: faction };

	var rank = null;
	try { rank = player.getFactionRank(); } catch (e) {}
	var guards = LIB.countSoldiers(api, faction, "guard");
	var raiders = LIB.countSoldiers(api, faction, "raider");
	var rooms = (state.armories && state.armories[faction]) || [];
	var cdLeft = 0;
	try {
		var last = state.cooldown[faction] || 0;
		var leftMs = (last + cfg.guardDeployCooldownSeconds * 1000) - Date.now();
		if (leftMs > 0) cdLeft = Math.ceil(leftMs / 1000);
	} catch (e2) {}

	var gui = api.createCustomGui(RC.GUI_ID, 440, 300, false, player);
	gui.addLabel(1, "§6§lCOMMAND CONTROL — " + faction, 12, 8, 400, 16);
	gui.addLabel(2, "§7Rank: §f" + (rank || "?") + (LIB.isCommander(rank) ? " §a(commander)" : " §c(view only)"), 12, 26, 400, 14);
	gui.addLabel(3, "§7Guards: §f" + guards + "/" + cfg.maxGuards + "   Raiders: §f" + raiders + "/" + cfg.maxRaiders
		+ "   Armory rooms: §f" + rooms.length, 12, 44, 416, 14);
	gui.addLabel(4, "§7Alarm cooldown: §f" + (cdLeft > 0 ? cdLeft + "s" : "ready")
		+ "   Guards auto-deploy on raids.", 12, 60, 416, 14);

	gui.addButton(RC.B.DEPLOY_RAIDERS, "§aDeploy Raiders (" + cfg.raidersPerDeploy + ")", 12, 84, 200, 18);
	gui.addButton(RC.B.TARGET_HERE, "§cOrder Raid: claim I'm standing in", 228, 84, 200, 18);
	gui.addButton(RC.B.STAND_DOWN, "§eStand Down (follow me)", 12, 108, 200, 18);
	gui.addButton(RC.B.DEPLOY_GUARDS_HERE, "§aDeploy Guards Here", 228, 108, 200, 18);
	gui.addButton(RC.B.RECALL_RAIDERS, "§cRecall Raiders", 12, 132, 200, 18);
	gui.addButton(RC.B.RECALL_GUARDS, "§cRecall Guards", 228, 132, 200, 18);
	gui.addButton(RC.B.EQUIP_ALL, "§bEquip All from Armory", 12, 156, 200, 18);
	gui.addButton(RC.B.DEPOSIT_ALL, "§bDeposit All Gear", 228, 156, 200, 18);
	gui.addButton(RC.B.OPEN_ARMORY, "§6Armory Rooms…", 12, 180, 416, 18);

	gui.addLabel(5, "§7Deploy/target actions need OWNER/LEADER/COMMANDER rank.", 12, 206, 416, 14);
	gui.addLabel(6, "§7Raiders spawn in your claims and follow you. Stand in an", 12, 222, 416, 14);
	gui.addLabel(7, "§7enemy claim and press Order Raid — they siphon its wealth.", 12, 238, 416, 14);

	player.showCustomGui(gui);
};

// =====================================================================
// GUI — armory rooms screen
// =====================================================================
RC.showArmory = function (player, faction) {
	var api = LIB.api();
	var world = player.getWorld();
	var state = LIB.state(world);
	var uuid = String(player.getUUID());
	RC.screens[uuid] = { screen: "armory", faction: faction };

	var rooms = (state.armories && state.armories[faction]) || [];
	var lo = (state.loadouts && state.loadouts[faction]) || {};

	var gui = api.createCustomGui(RC.GUI_ID_ARMORY, 440, 300, false, player);
	gui.addLabel(1, "§6§lARMORY ROOMS — " + faction, 12, 8, 400, 16);
	gui.addLabel(2, "§7Room box = two corners; EVERY chest inside is the gear pool.", 12, 26, 416, 14);
	gui.addLabel(3, "§7The whole box must be inside your faction's claim.", 12, 42, 416, 14);

	gui.addLabel(10, "§fCorner A:", 12, 64, 70, 14);
	gui.addTextField(RC.F.AX, 84, 62, 52, 16);
	gui.addTextField(RC.F.AY, 140, 62, 52, 16);
	gui.addTextField(RC.F.AZ, 196, 62, 52, 16);
	gui.addButton(RC.AB.POS_A, "Use my position", 254, 62, 120, 16);

	gui.addLabel(11, "§fCorner B:", 12, 86, 70, 14);
	gui.addTextField(RC.F.BX, 84, 84, 52, 16);
	gui.addTextField(RC.F.BY, 140, 84, 52, 16);
	gui.addTextField(RC.F.BZ, 196, 84, 52, 16);
	gui.addButton(RC.AB.POS_B, "Use my position", 254, 84, 120, 16);

	gui.addButton(RC.AB.REGISTER, "§aRegister Room", 12, 108, 160, 18);
	gui.addButton(RC.AB.BACK, "§eBack", 178, 108, 100, 18);

	gui.addLabel(12, "§7Registered rooms:", 12, 134, 300, 14);
	var y = 150;
	var maxShown = Math.min(rooms.length, 6);
	for (var i = 0; i < maxShown; i++) {
		var r = rooms[i];
		gui.addLabel(20 + i, "§f#" + (i + 1) + "  " + r.x1 + "," + r.y1 + "," + r.z1 + " → " + r.x2 + "," + r.y2 + "," + r.z2 + "  §7(" + r.dim + ")", 12, y, 340, 14);
		gui.addButton(RC.AB.REMOVE_BASE + i, "§cRemove", 356, y - 2, 72, 16);
		y += 18;
	}
	if (rooms.length === 0) gui.addLabel(20, "§cnone yet", 12, y, 300, 14);
	if (rooms.length > maxShown) gui.addLabel(21, "§7… +" + (rooms.length - maxShown) + " more", 12, y, 300, 14);

	var ly = Math.max(y + 8, 196);
	gui.addLabel(37, "§7Preferred gun id (blank = any):", 12, ly, 240, 14);
	var prefField = gui.addTextField(RC.F.PREF_GUN, 12, ly + 18, 220, 16);
	try { prefField.setText(lo.preferredGunId || ""); } catch (e) {}
	gui.addButton(RC.AB.SAVE_PREF, "§aSave", 238, ly + 18, 80, 16);

	player.showCustomGui(gui);
};

// =====================================================================
// GUI button handling
// =====================================================================
RC.fieldText = function (gui, id) {
	try {
		var c = gui.getComponent(id);
		return c ? String(c.getText()).trim() : "";
	} catch (e) { return ""; }
};

RC.fieldInt = function (gui, id) {
	var t = RC.fieldText(gui, id);
	var n = parseInt(t, 10);
	return isNaN(n) ? null : n;
};

RC.setField = function (gui, id, text) {
	try {
		var c = gui.getComponent(id);
		if (c) {
			c.setText(String(text));
			try { gui.update(c); } catch (e) {}
		}
	} catch (e2) {}
};

RC.requireCommander = function (player) {
	var rank = null;
	try { rank = player.getFactionRank(); } catch (e) {}
	if (LIB.isCommander(rank)) return true;
	player.message("§cYou need OWNER, LEADER or COMMANDER rank for that.");
	return false;
};

RC.recallRole = function (api, faction, role) {
	var list = LIB.soldiersOf(api, faction, role);
	var n = 0;
	for (var i = 0; i < list.length; i++) {
		try {
			LIB.recall(list[i].npc, list[i].st, list[i].world, null);
			n++;
		} catch (e) {}
	}
	return n;
};

function customGuiButton(event) {
	try {
		var player = event.player;
		var gui = event.gui;
		var bid = event.buttonId;
		if (!player || !gui) return;
		var api = LIB.api();
		var uuid = String(player.getUUID());
		var scr = RC.screens[uuid];
		var faction = (scr && scr.faction) ? scr.faction : rcPlayerFaction(player);
		if (!faction) { player.message("§cYou must be in a faction."); return; }
		if (!scr) RC.screens[uuid] = { faction: faction };
		// Route by the GUI's own id — NOT by stored screen state. Swapping
		// GUIs fires a close event for the old one, which used to wipe the
		// stored screen and misroute every armory button to "main".
		var screen = (gui.getID() === RC.GUI_ID_ARMORY) ? "armory" : "main";
		var world = player.getWorld();
		var cfg = LIB.config(world);

		// ---- armory screen ----
		if (screen === "armory") {
			if (bid === RC.AB.BACK) { RC.showMain(player, faction); return; }
			if (bid === RC.AB.POS_A || bid === RC.AB.POS_B) {
				var base = (bid === RC.AB.POS_A) ? RC.F.AX : RC.F.BX;
				RC.setField(gui, base, Math.floor(player.getX()));
				RC.setField(gui, base + 1, Math.floor(player.getY()));
				RC.setField(gui, base + 2, Math.floor(player.getZ()));
				return;
			}
			if (bid === RC.AB.REGISTER) {
				if (!RC.requireCommander(player)) return;
				var ax = RC.fieldInt(gui, RC.F.AX), ay = RC.fieldInt(gui, RC.F.AY), az = RC.fieldInt(gui, RC.F.AZ);
				var bx = RC.fieldInt(gui, RC.F.BX), by = RC.fieldInt(gui, RC.F.BY), bz = RC.fieldInt(gui, RC.F.BZ);
				var dim = null;
				try { dim = String(world.getDimension().getId()); } catch (e) {}
				var room = LIB.normalizeBox(ax, ay, az, bx, by, bz, dim);
				if (!room) {
					player.message("§cInvalid box (check the numbers; max volume " + cfg.armoryMaxVolume + ").");
					return;
				}
				if (!LIB.boxInClaim(world, room, faction)) {
					player.message("§cThe whole room box must be inside your faction's claim.");
					return;
				}
				var state = LIB.state(world);
				if (!state.armories) state.armories = {};
				if (!state.armories[faction]) state.armories[faction] = [];
				state.armories[faction].push(room);
				LIB.saveState(world, state);
				player.message("§aArmory room registered (" + state.armories[faction].length + " total).");
				RC.showArmory(player, faction);
				return;
			}
			if (bid >= RC.AB.REMOVE_BASE && bid < RC.AB.REMOVE_BASE + 64) {
				if (!RC.requireCommander(player)) return;
				var idx = bid - RC.AB.REMOVE_BASE;
				var st2 = LIB.state(world);
				var rooms = (st2.armories && st2.armories[faction]) || [];
				if (idx >= 0 && idx < rooms.length) {
					rooms.splice(idx, 1);
					st2.armories[faction] = rooms;
					LIB.saveState(world, st2);
					player.message("§aRoom removed.");
				}
				RC.showArmory(player, faction);
				return;
			}
			if (bid === RC.AB.SAVE_PREF) {
				if (!RC.requireCommander(player)) return;
				var pref = RC.fieldText(gui, RC.F.PREF_GUN);
				var st3 = LIB.state(world);
				if (!st3.loadouts) st3.loadouts = {};
				if (!st3.loadouts[faction]) st3.loadouts[faction] = {};
				st3.loadouts[faction].preferredGunId = pref;
				LIB.saveState(world, st3);
				player.message("§aPreferred gun saved: " + (pref === "" ? "(any)" : pref));
				return;
			}
			return;
		}

		// ---- main screen ----
		var px = player.getX(), py = player.getY(), pz = player.getZ();
		var anchor = { x: px, y: py, z: pz };
		var commander = { name: String(player.getName()), uuid: String(player.getUUID()) };

		if (bid === RC.B.OPEN_ARMORY) { RC.showArmory(player, faction); return; }

		if (bid === RC.B.DEPLOY_RAIDERS) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			if (String(LIB.claimAt(world, Math.floor(px), Math.floor(py), Math.floor(pz))) !== faction) {
				player.message("§cYou must stand inside your own faction's claim to deploy raiders.");
			} else {
				var before = LIB.countSoldiers(api, faction, "raider");
				var resR = RC.deployRaiders(api, world, faction, anchor, cfg.raidersPerDeploy, commander);
				if (resR.spawned > 0) player.message("§aDeployed " + resR.spawned + " raiders (they follow you).");
				else if (resR.capped || before >= cfg.maxRaiders) player.message("§cRaider cap reached (" + cfg.maxRaiders + ").");
				else if (resR.spots > 0) player.message("§cSpawn spots found but clone spawn failed — check the forge console (Guard/Raider template tab/name?).");
				else player.message("§cNo loaded claim chunks nearby to spawn in — see forge console for placement details.");
			}
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.DEPLOY_GUARDS_HERE) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			if (String(LIB.claimAt(world, Math.floor(px), Math.floor(py), Math.floor(pz))) !== faction) {
				player.message("§cYou must stand inside your own faction's claim to deploy guards.");
			} else {
				var raidPoint = { x: Math.floor(px), y: Math.floor(py), z: Math.floor(pz), dim: String(world.getDimension().getId()) };
				var resG = RC.deployGuards(api, world, faction, anchor, cfg.guardsPerAlarm, raidPoint, commander);
				if (resG.spawned > 0) player.message("§aDeployed " + resG.spawned + " guards here.");
				else if (resG.capped) player.message("§cGuard cap reached (" + cfg.maxGuards + ").");
				else if (resG.spots > 0) player.message("§cSpawn spots found but clone spawn failed — check the forge console (Guard/Raider template tab/name?).");
				else player.message("§cNo guard slots free or no loaded claim chunks nearby — see forge console.");
			}
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.TARGET_HERE) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var tf = LIB.claimAt(world, Math.floor(px), Math.floor(py), Math.floor(pz));
			if (!tf || String(tf) === faction) {
				player.message("§cStand inside an enemy claim, then press Order Raid.");
			} else if (RC.factionWealth(tf) <= 0) {
				player.message("§c" + tf + " has no wealth power — not raidable.");
			} else {
				var dim2 = String(world.getDimension().getId());
				var target = { x: Math.floor(px), y: Math.floor(py), z: Math.floor(pz), dim: dim2, faction: String(tf) };
				var list = LIB.soldiersOf(api, faction, "raider");
				var n = 0;
				for (var i = 0; i < list.length; i++) {
					try {
						var st4 = list[i].st;
						st4.mode = "raid";
						st4.target = target;
						st4.raidSpot = null;
						LIB.npcSet(list[i].npc, st4);
						n++;
					} catch (e8) {}
				}
				if (n > 0) player.message("§aRaid ordered on §e" + tf + "§a — " + n + " raider(s) siphoning wealth.");
				else player.message("§cNo raiders deployed. Deploy raiders first (inside your claim).");
			}
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.STAND_DOWN) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var list2 = LIB.soldiersOf(api, faction, "raider");
			var n2 = 0;
			for (var j = 0; j < list2.length; j++) {
				try {
					var st5 = list2[j].st;
					st5.mode = "follow";
					st5.target = null;
					st5.raidSpot = null;
					LIB.npcSet(list2[j].npc, st5);
					n2++;
				} catch (e9) {}
			}
			player.message("§eRaiders recalled to following you (" + n2 + ").");
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.RECALL_RAIDERS) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var nr = RC.recallRole(api, faction, "raider");
			player.message("§eRecalled " + nr + " raider(s) — gear returned to the armory.");
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.RECALL_GUARDS) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var ng = RC.recallRole(api, faction, "guard");
			player.message("§eRecalled " + ng + " guard(s) — gear returned to the armory.");
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.EQUIP_ALL) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var all = LIB.soldiersOf(api, faction, null);
			var done = 0;
			for (var k = 0; k < all.length; k++) {
				try {
					var inv = all[k].npc.getInventory();
					var rh = inv.getRightHand();
					if (rh && !rh.isEmpty()) continue;
					var res = LIB.equip(all[k].npc, all[k].st, all[k].world, cfg);
					all[k].st.equipStatus = res;
					LIB.npcSet(all[k].npc, all[k].st);
					if (res === "equipped" || res === "armed") done++;
				} catch (e10) {}
			}
			player.message("§aEquip pass done — " + done + " soldier(s) geared.");
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.DEPOSIT_ALL) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var all2 = LIB.soldiersOf(api, faction, null);
			var dep = 0;
			for (var m = 0; m < all2.length; m++) {
				try {
					dep += LIB.returnGear(all2[m].npc, all2[m].st, all2[m].world);
					all2[m].st.equipped = false;
					LIB.npcSet(all2[m].npc, all2[m].st);
				} catch (e11) {}
			}
			player.message("§aDeposited " + dep + " item(s) back into the armory pool.");
			RC.showMain(player, faction);
			return;
		}
	} catch (e) {
		try { log("[raidcore] customGuiButton error: " + e); } catch (e2) {}
	}
}

function customGuiClosed(event) {
	// Intentionally a no-op: swapping to a new GUI fires this for the OLD
	// gui, and screen routing no longer depends on stored state (it keys
	// off gui.getID()). Per-player entries are tiny and overwritten on
	// every open.
}
