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
 * (guard.js / raider.js); this file owns placement, caps, squads and
 * the GUI. Guards spawn via claim-chunk placement (lib.js
 * placeSoldierSpawns); raiders spawn stacked at their leader via the
 * custom deploy GUI, grouped to that leader.
 */

var RC = {};
RC.TRIGGER_GUI = 777001;                 // must match CmdCommandControl.TRIGGER_ID
RC.GUI_ID = 777100;                      // main screen
RC.GUI_ID_ARMORY = 777101;               // armory screen (routing key — see customGuiButton)
RC.GUI_ID_DEPLOY = 777102;               // custom raider deploy screen
RC.screens = {};                         // uuid -> { faction:"..." } (screen state NOT stored here)
RC.sel = {};                             // uuid -> custom deploy selections (see RC.deployState)

// button ids — main screen
RC.B = {
	DEPLOY_RAIDERS: 10, RECALL_RAIDERS: 11, RECALL_GUARDS: 12,
	TARGET_HERE: 16, FOLLOW: 17, OPEN_ARMORY: 20
};
// armory screen: text fields + buttons
RC.F = { AX: 30, AY: 31, AZ: 32, BX: 33, BY: 34, BZ: 35, PREF_GUN: 36 };
RC.AB = {
	POS_A: 40, POS_B: 41, REGISTER: 42, BACK: 43, SAVE_PREF: 44,
	REMOVE_BASE: 100
};
// custom deploy screen: category tabs 50-55, scroll list 65, fields
RC.DB = {
	CAT_GUN: 50, CAT_HEAD: 51, CAT_CHEST: 52, CAT_LEGS: 53, CAT_BOOTS: 54, CAT_AMMO: 55,
	SCROLL: 65, DEPLOY: 90, BACK: 91
};
RC.DF = { AMOUNT: 80, AMMO_AMT: 81 };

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
RC.spawnSoldier = function (world, st, spot, applyFn) {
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
	LIB.setTitle(clone, st.faction, st.role, name);
	// optional gear loadout applied BEFORE reset(): the template init then
	// sees a loaded gun and leaves the custom loadout alone.
	if (applyFn) {
		try { applyFn(clone); } catch (ea) {
			try { log("[raidcore] loadout apply failed: " + ea); } catch (ea2) {}
		}
	}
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

// =====================================================================
// Raider groups / leaders — each custom-deploy batch is a GROUP tied to
// its spawner (leader). Follow toggle, Order Raid and Recall Raiders
// apply to the clicker's own group, plus groups whose leader is gone
// (offline / dead / left the faction / demoted): those adopt the clicking
// commander as fallback. Raider brains resolve the same way per-scan.
// =====================================================================
RC.findPlayer = function (api, ref) {
	if (!ref) return null;
	var worlds = null;
	try { worlds = api.getIWorlds(); } catch (e) { return null; }
	if (!worlds) return null;
	for (var w = 0; w < worlds.length; w++) {
		try {
			if (ref.uuid) {
				var ent = worlds[w].getEntity(String(ref.uuid));
				if (ent && ent.isAlive()) return ent;
			}
		} catch (e2) {}
		try {
			if (ref.name) {
				var p = worlds[w].getPlayer(String(ref.name));
				if (p && p.isAlive()) return p;
			}
		} catch (e3) {}
	}
	return null;
};

RC.leaderValid = function (api, faction, ref) {
	var p = RC.findPlayer(api, ref);
	if (!p) return false;
	try {
		if (String(LIB.playerFaction(p)) !== String(faction)) return false;
	} catch (e) { return false; }
	var rank = null;
	try { rank = p.getFactionRank(); } catch (e2) {}
	return LIB.isCommander(rank);
};

RC.applicableRaiders = function (api, faction, player) {
	var out = [];
	var list = LIB.soldiersOf(api, faction, "raider");
	var clickerUuid = String(player.getUUID());
	var validity = {};
	for (var i = 0; i < list.length; i++) {
		var st = list[i].st;
		var ref = LIB.leaderRefOf(st);
		var mine = false;
		if (ref && ref.uuid && String(ref.uuid) === clickerUuid) {
			mine = true;
		} else {
			var key = LIB.groupKey(st);
			if (!validity.hasOwnProperty(key)) validity[key] = RC.leaderValid(api, faction, ref);
			if (!validity[key]) mine = true;   // leaderless → fallback adoption
		}
		if (mine) out.push(list[i]);
	}
	return out;
};

RC.followStateOf = function (list) {
	// display state: ON unless every applicable raider has follow off
	if (!list || list.length === 0) return true;
	for (var i = 0; i < list.length; i++) {
		if (list[i].st && list[i].st.follow !== false) return true;
	}
	return false;
};

// =====================================================================
// Armory pool (for the custom deploy GUI + loadout allocation)
// One snapshot of every item in every still-valid room's chests.
// Entries are mutated as gear is allocated (left = rounds remaining).
// =====================================================================
RC.scanPool = function (world, faction) {
	var out = [];
	var state = LIB.state(world);
	var rooms = (state.armories && state.armories[faction]) || [];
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
						if (s && !s.isEmpty()) {
							out.push({ c: cont, i: i, s: s, left: s.getStackSize(), used: false });
						}
					} catch (e2) {}
				}
			}
		} catch (e3) {}
	}
	return out;
};

RC.prettyName = function (key) {
	var s = String(key || "");
	var idx = s.indexOf(":");
	if (idx >= 0) s = s.substring(idx + 1);
	s = s.replace(/_/g, " ");
	return s.replace(/\b\w/g, function (ch) { return ch.toUpperCase(); });
};

RC.stackLabel = function (s) {
	var d = null;
	try { d = String(s.getDisplayName()); } catch (e) {}
	// TACZ guns/ammo report raw lang keys server-side (their real names are
	// client-side) — treat key-looking strings as missing.
	if (d && /^[a-z0-9_]+\.[a-z0-9_.]+$/i.test(d)) d = null;
	if (!d) {
		try { d = RC.prettyName(s.getName()); } catch (e2) { d = "?"; }
	}
	return d;
};

// =====================================================================
// TACZ display names — server-side resolution. A gun/ammo stack's real
// name lives in its TACZ index (TimelessAPI.getCommonGunIndex /
// getCommonAmmoIndex → getName() lang key, e.g. "tacz.gun.ak47.name").
// The GunShop GUI gets names for free by rendering real item slots
// client-side; a text list needs the name here, so resolve the key via
// the server language or the mod's en_us.json, cached per id.
// =====================================================================
RC._langCache = {};
RC._nameCache = {};

RC.taczLang = function (ns) {
	if (RC._langCache.hasOwnProperty(ns)) return RC._langCache[ns];
	var out = null;
	try {
		var cl = null;
		var TL = LIB.tryJava("com.tacz.guns.api.TimelessAPI");
		try { if (TL) cl = TL.getClassLoader(); } catch (e0) {}
		if (!cl) {
			try { cl = Java.type("java.lang.Thread").currentThread().getContextClassLoader(); } catch (e0b) {}
		}
		if (cl) {
			var is = cl.getResourceAsStream("assets/" + ns + "/lang/en_us.json");
			if (is) {
				var br = new java.io.BufferedReader(new java.io.InputStreamReader(is, "UTF-8"));
				var line, text = "";
				while ((line = br.readLine()) !== null) text += line;
				try { br.close(); } catch (e0c) {}
				out = JSON.parse(text);
			}
		}
	} catch (e) { out = null; }
	RC._langCache[ns] = out;
	return out;
};

RC.resolveLangKey = function (key) {
	if (!key) return null;
	try {
		var Comp = LIB.java("net.minecraft.network.chat.Component");
		var txt = String(Comp.translatable(String(key)).getString());
		if (txt && txt !== String(key)) return txt;
	} catch (e) {}
	var ns = String(key).split(".")[0];
	var lang = RC.taczLang(ns);
	if (lang && lang[key] !== undefined && lang[key] !== null) return String(lang[key]);
	return null;
};

RC.taczIndexName = function (kind, id) {
	var cacheKey = kind + ":" + id;
	if (RC._nameCache.hasOwnProperty(cacheKey)) return RC._nameCache[cacheKey];
	var out = null;
	try {
		var TL = LIB.java("com.tacz.guns.api.TimelessAPI");
		var RL = LIB.java("net.minecraft.resources.ResourceLocation");
		var rl = null;
		try { rl = RL.tryParse(String(id)); } catch (e1) {}
		if (!rl) { try { rl = new RL(String(id)); } catch (e2) {} }
		if (rl) {
			var opt = null;
			if (kind === "Ammo") opt = TL.getCommonAmmoIndex(rl);
			else opt = TL.getCommonGunIndex(rl);
			if (opt && opt.isPresent()) {
				var key = opt.get().getName();
				out = RC.resolveLangKey(key ? String(key) : null);
			}
		}
	} catch (e3) { out = null; }
	if (!out) out = RC.prettyName(String(id));
	RC._nameCache[cacheKey] = out;
	return out;
};

// ammo identity: TACZ ammo stacks share item ids and differ by the
// "AmmoId" NBT tag — key lists/selections by that when present.
RC.ammoKeyOf = function (s) {
	try {
		var id = s.getNbt().getString("AmmoId");
		if (id) return String(id);
	} catch (e) {}
	return String(s.getName());
};

// aggregates pool entries into clickable list rows (guns, armor, ammo)
RC.aggregatePool = function (pool) {
	var guns = {}, armor = { head: {}, chest: {}, legs: {}, feet: {} }, ammo = {};
	for (var i = 0; i < pool.length; i++) {
		var e = pool[i];
		var s = e.s;
		if (LIB.isGun(s)) {
			var gid = LIB.gunId(s);
			var g = guns[gid] || (guns[gid] = { key: gid, label: RC.taczIndexName("Gun", gid), stacks: 0, rep: s });
			g.stacks++;
		} else {
			var slot = LIB.armorSlotOf(s);
			if (slot && armor.hasOwnProperty(slot)) {
				var k2 = String(s.getName());
				var a = armor[slot][k2] || (armor[slot][k2] = { key: k2, label: RC.stackLabel(s), stacks: 0 });
				a.stacks++;
			} else {
				var k3 = RC.ammoKeyOf(s);
				var lbl3 = (k3.indexOf(":") >= 0) ? RC.taczIndexName("Ammo", k3) : RC.stackLabel(s);
				var am = ammo[k3] || (ammo[k3] = { key: k3, label: lbl3, rounds: 0, rep: s });
				am.rounds += e.left;
			}
		}
	}
	function vals(m) {
		var o = [];
		for (var k in m) {
			if (m.hasOwnProperty(k)) o.push(m[k]);
		}
		o.sort(function (x, y) { return x.label < y.label ? -1 : (x.label > y.label ? 1 : 0); });
		return o;
	}
	return {
		guns: vals(guns),
		armor: { head: vals(armor.head), chest: vals(armor.chest), legs: vals(armor.legs), feet: vals(armor.feet) },
		ammo: vals(ammo)
	};
};

RC.takeWholeFromPool = function (e) {
	var copy = null;
	try {
		copy = e.s.copy();
		copy.setStackSize(e.left);
	} catch (err) { return null; }
	try { e.c.setSlot(e.i, null); } catch (err2) {}
	e.left = 0;
	e.used = true;
	return copy;
};

RC.takeRoundsFromPool = function (e, take) {
	var copy = null;
	try {
		copy = e.s.copy();
		copy.setStackSize(take);
	} catch (err) { return null; }
	e.left -= take;
	try {
		if (e.left <= 0) {
			e.c.setSlot(e.i, null);
			e.used = true;
			e.left = 0;
		} else {
			var rem = e.s.copy();
			rem.setStackSize(e.left);
			e.c.setSlot(e.i, rem);
		}
	} catch (err2) {}
	return copy;
};

// builds the per-clone gear applier for a custom deploy selection.
// sel: {gun: gunId|null, ammo: itemName|null, ammoRounds: int>0|0,
//       armor: {head, chest, legs, feet} itemName|"any"|null, faction}
RC.allocateLoadout = function (pool, sel, state) {
	return function (clone) {
		var inv = clone.getInventory();
		try { clone.useRealGears(true); } catch (e0) {}
		var TGI = LIB.tryJava("noppes.npcs.util.TaczGearsInterop");
		var p, gunEntry = null, gunStack = null;

		if (sel.gun) {
			for (p = 0; p < pool.length; p++) {
				if (!pool[p].used && pool[p].left > 0 && LIB.isGun(pool[p].s) && LIB.gunId(pool[p].s) === sel.gun) {
					gunEntry = pool[p];
					break;
				}
			}
		} else {
			var pref = null;
			try {
				var lo = state.loadouts && state.loadouts[sel.faction];
				if (lo && lo.preferredGunId) pref = String(lo.preferredGunId);
			} catch (e1) {}
			if (pref) {
				for (p = 0; p < pool.length; p++) {
					if (!pool[p].used && pool[p].left > 0 && LIB.isGun(pool[p].s) && LIB.gunId(pool[p].s) === pref) {
						gunEntry = pool[p];
						break;
					}
				}
			}
			if (!gunEntry) {
				for (p = 0; p < pool.length; p++) {
					if (!pool[p].used && pool[p].left > 0 && LIB.isGun(pool[p].s)) {
						gunEntry = pool[p];
						break;
					}
				}
			}
		}
		if (gunEntry) {
			gunStack = RC.takeWholeFromPool(gunEntry);
			if (gunStack) {
				try { inv.setRightHand(gunStack); } catch (e2) {}
			}
		}

		if (gunStack) {
			var ammoOk = function (stack) {
				try {
					return !TGI || !!TGI.isAmmoOfGun(gunStack.getMCItemStack(), stack.getMCItemStack());
				} catch (e3) { return false; }
			};
			var slotIdx = 0;
			if (sel.ammoRounds && sel.ammoRounds > 0) {
				// rounds mode: split stacks, exactly up to ammoRounds per raider
				var need = sel.ammoRounds;
				for (p = 0; p < pool.length && need > 0 && slotIdx <= 8; p++) {
					var ae = pool[p];
					if (ae.used || ae.left <= 0 || LIB.isGun(ae.s)) continue;
					if (sel.ammo && RC.ammoKeyOf(ae.s) !== sel.ammo) continue;
					if (!ammoOk(ae.s)) continue;
					var take = Math.min(ae.left, need);
					var st2 = RC.takeRoundsFromPool(ae, take);
					if (st2) {
						try { inv.setDropItem(slotIdx, st2, 100); } catch (e4) {}
						slotIdx++;
						need -= take;
					}
				}
			} else {
				// legacy mode: whole stacks (selected type, else first compatible)
				for (p = 0; p < pool.length && slotIdx < 3; p++) {
					var be = pool[p];
					if (be.used || be.left <= 0 || LIB.isGun(be.s)) continue;
					if (sel.ammo && RC.ammoKeyOf(be.s) !== sel.ammo) continue;
					if (!ammoOk(be.s)) continue;
					var st3 = RC.takeWholeFromPool(be);
					if (st3) {
						try { inv.setDropItem(slotIdx, st3, 100); } catch (e6) {}
						slotIdx++;
					}
				}
			}
		}

		// armor: per-slot picks — "any" = first pool piece for the slot,
		// a specific item name = that piece, null = none for that slot.
		var slotKeys = ["head", "chest", "legs", "feet"];
		for (var a = 0; a < 4; a++) {
			var want = (sel.armor && sel.armor[slotKeys[a]] !== undefined) ? sel.armor[slotKeys[a]] : "any";
			if (want === null) continue;
			for (p = 0; p < pool.length; p++) {
				var ce = pool[p];
				if (ce.used || ce.left <= 0) continue;
				if ((want === "any" || String(ce.s.getName()) === want) && LIB.armorSlotOf(ce.s) === slotKeys[a]) {
					var piece = RC.takeWholeFromPool(ce);
					if (piece) {
						try { inv.setArmor(a, piece); } catch (e7) {}
					}
					break;
				}
			}
		}
	};
};

// Custom raider deploy: amount from the GUI, gear allocated from the
// armory pool (see RC.allocateLoadout). Raiders spawn stacked at the
// commander's position (commander validated in own claim by the GUI),
// tagged with a fresh group led by the spawner, follow = on.
RC.deployRaidersCustom = function (api, world, faction, anchor, commander, sel) {
	var cfg = LIB.config(world);
	var alive = LIB.countSoldiers(api, faction, "raider");
	var slots = cfg.maxRaiders - alive;
	if (slots <= 0) return { spawned: 0, capped: true, gunLimited: false, desired: 0 };
	var desired = Math.min(slots, sel.amount);
	var pool = RC.scanPool(world, faction);
	var state = LIB.state(world);
	var nSpawn = desired, gunLimited = false;
	if (sel.gun) {
		var avail = 0;
		for (var q = 0; q < pool.length; q++) {
			if (LIB.isGun(pool[q].s) && LIB.gunId(pool[q].s) === sel.gun) avail++;
		}
		if (avail < desired) {
			nSpawn = avail;
			gunLimited = true;
		}
	}
	var spot = { x: Math.floor(anchor.x) + 0.5, y: Math.floor(anchor.y) + 1, z: Math.floor(anchor.z) + 0.5 };
	var group = "g" + Date.now() + "-" + String(commander.uuid).substring(0, 8);
	var spawned = 0;
	for (var i = 0; i < nSpawn; i++) {
		var st = {
			faction: faction, role: "raider", mode: "follow",
			commander: commander, leader: commander, group: group, follow: true,
			postHome: { x: spot.x, y: spot.y, z: spot.z },
			wealthPerBlock: cfg.raidWealthPerBlock,
			spawnedAt: Date.now()
		};
		var applyFn = RC.allocateLoadout(pool, sel, state);
		if (RC.spawnSoldier(world, st, spot, applyFn)) spawned++;
	}
	return { spawned: spawned, capped: false, gunLimited: gunLimited, desired: desired, group: group };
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

	var followOn = true;
	try { followOn = RC.followStateOf(RC.applicableRaiders(api, faction, player)); } catch (e2b) {}

	gui.addButton(RC.B.DEPLOY_RAIDERS, "§aDeploy Raiders…", 12, 84, 200, 18);
	gui.addButton(RC.B.TARGET_HERE, "§cOrder Raid: claim I'm standing in", 228, 84, 200, 18);
	gui.addButton(RC.B.FOLLOW, "§bFollow me: " + (followOn ? "§aON" : "§cOFF"), 12, 108, 200, 18);
	gui.addButton(RC.B.RECALL_RAIDERS, "§cRecall Raiders (mine)", 228, 108, 200, 18);
	gui.addButton(RC.B.RECALL_GUARDS, "§cRecall Guards", 12, 132, 200, 18);
	gui.addButton(RC.B.OPEN_ARMORY, "§6Armory Rooms…", 228, 132, 200, 18);

	gui.addLabel(5, "§7Deploy/target/recall need OWNER/LEADER/COMMANDER rank.", 12, 160, 416, 14);
	gui.addLabel(6, "§7Your raiders follow YOUR orders. If a group's leader is", 12, 176, 416, 14);
	gui.addLabel(7, "§7gone, its raiders obey the nearest commander instead.", 12, 192, 416, 14);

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
// GUI — custom raider deploy screen
// Lists come from the live armory pool (valid rooms, rechecked). Rows
// are clickable buttons; selections persist per player in RC.sel while
// the GUI is open (amount text fields are captured on every click, since
// re-rendering a new GUI would otherwise lose typed text).
// =====================================================================
RC.deployState = function (player, faction) {
	var uuid = String(player.getUUID());
	var s = RC.sel[uuid];
	if (!s || s.faction !== faction) {
		s = {
			faction: faction, cat: "gun", page: 0,
			gun: null, ammo: null, ammoRounds: "", amount: "",
			armor: { head: "any", chest: "any", legs: "any", feet: "any" },
			rows: []
		};
		RC.sel[uuid] = s;
	}
	return s;
};

RC.captureDeployFields = function (gui, sel) {
	try { sel.amount = RC.fieldText(gui, RC.DF.AMOUNT); } catch (e) {}
	try { sel.ammoRounds = RC.fieldText(gui, RC.DF.AMMO_AMT); } catch (e2) {}
};

RC.showDeploy = function (player, faction) {
	var api = LIB.api();
	var world = player.getWorld();
	var cfg = LIB.config(world);
	var uuid = String(player.getUUID());
	RC.screens[uuid] = { screen: "deploy", faction: faction };
	var sel = RC.deployState(player, faction);

	var pool = RC.scanPool(world, faction);
	var agg = RC.aggregatePool(pool);

	function curSel() {
		if (sel.cat === "gun") return sel.gun;
		if (sel.cat === "ammo") return sel.ammo;
		return sel.armor[sel.cat];
	}
	function armorCount() {
		var n = 0;
		var ks = ["head", "chest", "legs", "feet"];
		for (var i = 0; i < ks.length; i++) {
			if (sel.armor[ks[i]]) n++;
		}
		return n;
	}

	// ---- build rows for the active category ----
	var rows = [];
	var q;
	if (sel.cat === "gun") {
		rows.push({ key: null, label: "Any gun (preferred / pool)" });
		for (q = 0; q < agg.guns.length; q++) {
			rows.push({ key: agg.guns[q].key, label: agg.guns[q].label + " §7x" + agg.guns[q].stacks });
		}
	} else if (sel.cat === "ammo") {
		var ammoList = agg.ammo;
		if (sel.gun) {
			var rep = null;
			for (q = 0; q < pool.length; q++) {
				if (LIB.isGun(pool[q].s) && LIB.gunId(pool[q].s) === sel.gun) { rep = pool[q].s; break; }
			}
			if (rep) {
				var TGI = LIB.tryJava("noppes.npcs.util.TaczGearsInterop");
				var filtered = [];
				for (q = 0; q < ammoList.length; q++) {
					var ok2 = false;
					try {
						ok2 = !!(TGI && TGI.isAmmoOfGun(rep.getMCItemStack(), ammoList[q].rep.getMCItemStack()));
					} catch (e3) { ok2 = false; }
					if (ok2) filtered.push(ammoList[q]);
				}
				ammoList = filtered;
			}
		}
		rows.push({ key: null, label: "Auto (matching stacks from pool)" });
		for (q = 0; q < ammoList.length; q++) {
			rows.push({ key: ammoList[q].key, label: ammoList[q].label + " §7(" + ammoList[q].rounds + " rounds)" });
		}
	} else {
		rows.push({ key: "any", label: "Any (pool)" });
		rows.push({ key: null, label: "None" });
		var alist = agg.armor[sel.cat] || [];
		for (q = 0; q < alist.length; q++) {
			rows.push({ key: alist[q].key, label: alist[q].label + " §7x" + alist[q].stacks });
		}
	}
	sel.rows = rows;

	var gunText = sel.gun ? RC.taczIndexName("Gun", sel.gun) : "Any";
	var ammoText = sel.ammo
		? (String(sel.ammo).indexOf(":") >= 0 ? RC.taczIndexName("Ammo", sel.ammo) : RC.prettyName(sel.ammo))
		: "Auto";
	var roundsShown = parseInt(sel.ammoRounds, 10);
	if (!isNaN(roundsShown) && roundsShown > 0) ammoText += " (" + roundsShown + " rds each)";

	var gui = api.createCustomGui(RC.GUI_ID_DEPLOY, 440, 300, false, player);
	gui.addLabel(1, "§6§lDEPLOY RAIDERS — " + faction, 12, 8, 400, 16);
	gui.addLabel(2, "§7New group led by you. List = items in your armory rooms.", 12, 26, 416, 14);
	gui.addLabel(3, "§7Gun: §f" + gunText + "   §7Ammo: §f" + ammoText + "   §7Armor: §f" + armorCount() + "/4 pieces", 12, 42, 416, 14);

	var cats = [
		[RC.DB.CAT_GUN, "gun", "Gun"], [RC.DB.CAT_HEAD, "head", "Helmet"],
		[RC.DB.CAT_CHEST, "chest", "Chest"], [RC.DB.CAT_LEGS, "legs", "Legs"],
		[RC.DB.CAT_BOOTS, "feet", "Boots"], [RC.DB.CAT_AMMO, "ammo", "Ammo"]
	];
	for (q = 0; q < cats.length; q++) {
		var cur = (sel.cat === cats[q][1]);
		gui.addButton(cats[q][0], (cur ? "§a§l" : "§f") + cats[q][2], 12 + q * 70, 60, 64, 18);
	}

	// scroll list (same widget pattern as cybersystem.js): entries are
	// clickable; the click arrives as event.scrollId/scrollIndex.
	var curVal = curSel();
	var labels = [];
	var selIndex = 0;
	for (q = 0; q < rows.length; q++) {
		if (rows[q].key === curVal) selIndex = q;
		labels.push((rows[q].key === curVal ? "§a▶ " : "§f") + rows[q].label);
	}
	try {
		gui.addScroll(RC.DB.SCROLL, 12, 82, 416, 104, labels).setDefaultSelection(selIndex);
	} catch (eScroll) {
		gui.addLabel(4, "§c(list unavailable)", 12, 82, 300, 14);
	}

	gui.addLabel(41, "§fRaiders:", 12, 196, 70, 14);
	var amtField = gui.addTextField(RC.DF.AMOUNT, 84, 194, 56, 16);
	try { amtField.setText(sel.amount !== "" && sel.amount !== null && sel.amount !== undefined ? sel.amount : String(cfg.raidersPerDeploy)); } catch (e4) {}
	gui.addLabel(42, "§fAmmo rounds each (blank = auto):", 152, 196, 200, 14);
	var ammoField = gui.addTextField(RC.DF.AMMO_AMT, 356, 194, 60, 16);
	try { ammoField.setText(sel.ammoRounds || ""); } catch (e5) {}

	gui.addButton(RC.DB.DEPLOY, "§a§lDeploy Raiders", 12, 220, 200, 18);
	gui.addButton(RC.DB.BACK, "§eBack", 228, 220, 200, 18);
	gui.addLabel(43, "§7Click a list entry to choose it. Counts are in your armory rooms.", 12, 246, 416, 14);
	gui.addLabel(44, "§7Ammo rounds = per raider, split from armory stacks.", 12, 262, 416, 14);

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
		var screen = (gui.getID() === RC.GUI_ID_ARMORY) ? "armory"
			: (gui.getID() === RC.GUI_ID_DEPLOY) ? "deploy" : "main";
		var world = player.getWorld();
		var cfg = LIB.config(world);
		var px = player.getX(), py = player.getY(), pz = player.getZ();
		var anchor = { x: px, y: py, z: pz };
		var commander = { name: String(player.getName()), uuid: String(player.getUUID()) };

		// ---- custom deploy screen ----
		if (screen === "deploy") {
			var sel = RC.deployState(player, faction);
			RC.captureDeployFields(gui, sel);
			if (bid === RC.DB.BACK) { RC.showMain(player, faction); return; }
			if (bid >= RC.DB.CAT_GUN && bid <= RC.DB.CAT_AMMO) {
				var catNames = ["gun", "head", "chest", "legs", "feet", "ammo"];
				sel.cat = catNames[bid - RC.DB.CAT_GUN];
				RC.showDeploy(player, faction);
				return;
			}
			if (bid === RC.DB.DEPLOY) {
				if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
				if (String(LIB.claimAt(world, Math.floor(px), Math.floor(py), Math.floor(pz))) !== faction) {
					player.message("§cYou must stand inside your own faction's claim to deploy raiders.");
					RC.showDeploy(player, faction);
					return;
				}
				var amount = parseInt(sel.amount, 10);
				if (isNaN(amount) || amount <= 0) {
					player.message("§cEnter how many raiders to deploy (Raiders field).");
					RC.showDeploy(player, faction);
					return;
				}
				var rounds = parseInt(sel.ammoRounds, 10);
				if (isNaN(rounds) || rounds < 0) rounds = 0;
				var deploySel = {
					faction: faction,
					gun: sel.gun || null,
					ammo: sel.ammo || null,
					ammoRounds: rounds,
					amount: amount,
					armor: {
						head: sel.armor.head || null, chest: sel.armor.chest || null,
						legs: sel.armor.legs || null, feet: sel.armor.feet || null
					}
				};
				var resD = RC.deployRaidersCustom(api, world, faction, anchor, commander, deploySel);
				if (resD.capped) {
					player.message("§cRaider cap reached (" + cfg.maxRaiders + ").");
					RC.showDeploy(player, faction);
					return;
				}
				if (resD.spawned > 0) {
					var msg = "§aDeployed " + resD.spawned + " raider(s) — your new group follows you.";
					if (resD.gunLimited) msg += " §e(only " + resD.spawned + " of the selected gun in stock)";
					player.message(msg);
					RC.showMain(player, faction);
					return;
				}
				player.message("§cCould not deploy raiders (selected gun unavailable?) — check the forge console.");
				RC.showDeploy(player, faction);
				return;
			}
			return;
		}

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
		// (px/py/pz/anchor/commander computed above)

		if (bid === RC.B.OPEN_ARMORY) { RC.showArmory(player, faction); return; }

		if (bid === RC.B.DEPLOY_RAIDERS) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			if (String(LIB.claimAt(world, Math.floor(px), Math.floor(py), Math.floor(pz))) !== faction) {
				player.message("§cYou must stand inside your own faction's claim to deploy raiders.");
				RC.showMain(player, faction);
				return;
			}
			RC.showDeploy(player, faction);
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
				var list = RC.applicableRaiders(api, faction, player);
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
				else player.message("§cNo raiders under your command. Deploy raiders first (inside your claim).");
			}
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.FOLLOW) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var app = RC.applicableRaiders(api, faction, player);
			var newVal = !RC.followStateOf(app);
			var n2 = 0;
			for (var j = 0; j < app.length; j++) {
				try {
					var st5 = app[j].st;
					st5.follow = newVal;
					LIB.npcSet(app[j].npc, st5);
					n2++;
				} catch (e9) {}
			}
			player.message((newVal ? "§aFollow me: ON" : "§cFollow me: OFF") + " — " + n2 + " raider(s) under your command.");
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.RECALL_RAIDERS) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			var appR = RC.applicableRaiders(api, faction, player);
			var nr = 0;
			for (var r5 = 0; r5 < appR.length; r5++) {
				try {
					LIB.recall(appR[r5].npc, appR[r5].st, appR[r5].world, null);
					nr++;
				} catch (e9b) {}
			}
			player.message("§eRecalled " + nr + " raider(s) under your command — gear returned to the armory.");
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

	} catch (e) {
		try { log("[raidcore] customGuiButton error: " + e); } catch (e2) {}
	}
}

function customGuiScroll(event) {
	// Scroll-list clicks arrive HERE (separate dispatch from buttons —
	// same pattern as cybersystem.js). Store the picked row into the
	// per-player deploy selections and re-render.
	try {
		if (!event || !event.gui || event.scrollId !== RC.DB.SCROLL) return;
		if (event.gui.getID() !== RC.GUI_ID_DEPLOY) return;
		var player = event.player;
		if (!player) return;
		var uuid = String(player.getUUID());
		var scr = RC.screens[uuid];
		var faction = (scr && scr.faction) ? scr.faction : rcPlayerFaction(player);
		if (!faction) return;
		var sel = RC.deployState(player, faction);
		RC.captureDeployFields(event.gui, sel);
		var rowsNow = sel.rows || [];
		var sIdx = Number(event.scrollIndex);
		if (rowsNow[sIdx]) {
			var picked = rowsNow[sIdx].key;
			if (sel.cat === "gun") sel.gun = picked;
			else if (sel.cat === "ammo") sel.ammo = picked;
			else sel.armor[sel.cat] = picked;
		}
		RC.showDeploy(player, faction);
	} catch (e) {
		try { log("[raidcore] customGuiScroll error: " + e); } catch (e2) {}
	}
}

function customGuiClosed(event) {
	// Intentionally a no-op: swapping to a new GUI fires this for the OLD
	// gui, and screen routing no longer depends on stored state (it keys
	// off gui.getID()). Per-player entries are tiny and overwritten on
	// every open.
}
