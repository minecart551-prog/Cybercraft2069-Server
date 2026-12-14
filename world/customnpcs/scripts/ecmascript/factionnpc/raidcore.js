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
RC.GUI_ID_GUARD_CFG = 777103;            // configure-guard loadout screen
RC.screens = {};                         // uuid -> { faction:"..." } (screen state NOT stored here)
RC.sel = {};                             // uuid -> custom deploy selections (see RC.deployState)
RC.gcfg = {};                            // uuid -> guard-configure selections (see RC.guardCfgState)
RC.armoryForm = {};                      // uuid -> armory corner fields (survives GUI close/reopen)

// button ids — main screen
RC.B = {
	DEPLOY_RAIDERS: 10, RECALL_RAIDERS: 11, CONFIGURE_GUARD: 12, STOP_RAIDING: 13,
	TARGET_HERE: 16, FOLLOW: 17, OPEN_ARMORY: 20
};
// armory screen: text fields + buttons
RC.F = { AX: 30, AY: 31, AZ: 32, BX: 33, BY: 34, BZ: 35 };
RC.AB = {
	POS_A: 40, POS_B: 41, REGISTER: 42, BACK: 43,
	REMOVE_BASE: 100
};
// guard-configure screen buttons (scrolls/fields reuse deploy ids)
RC.GB = { SAVE: 90, BACK: 91 };
// custom deploy screen: one scroll list per category, all on one screen
RC.DB = {
	SCROLL_GUN: 65, SCROLL_HEAD: 66, SCROLL_CHEST: 67, SCROLL_LEGS: 68, SCROLL_BOOTS: 69, SCROLL_AMMO: 70,
	DEPLOY: 90, BACK: 91
};
RC.DF = { AMOUNT: 80, AMMO_AMT: 81, SKIN: 82 };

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
		return null;
	}
	if (!clone) return null;
	// state BEFORE reset(): reset() runs the template init synchronously,
	// and init reads faction/role from storeddata.
	LIB.npcSet(clone, st);
	var ldr0 = st.leader || st.commander || null;
	LIB.setTitle(clone, st.faction, st.role, name, ldr0 && ldr0.name ? ldr0.name : null);
	// optional gear loadout applied BEFORE reset(): the template init then
	// sees a loaded gun and leaves the custom loadout alone.
	if (applyFn) {
		try { applyFn(clone); } catch (ea) {}
	}
	try { clone.reset(); } catch (e3) {}
	return clone;
};

RC.deployGuards = function (api, world, faction, anchor, batch, raidPoint, commander, attackerFaction) {
	var cfg = LIB.config(world);
	var alive = LIB.countSoldiers(api, faction, "guard");
	var slots = cfg.maxGuards - alive;
	if (slots <= 0) return { spawned: 0, spots: 0, capped: true };
	var n = Math.min(slots, batch);
	// Flyer guards are pre-rolled here so they can spawn midair near the
	// raid point's altitude at the usual spawn distance (own claims),
	// while ground guards keep reachable-surface placement. st.flyer is
	// preset on every guard so soldierInit never re-rolls ground guards.
	var flyFlags = [], nFly = 0;
	for (var fi = 0; fi < n; fi++) {
		var isFly = LIB.rollFlyer(cfg);
		flyFlags.push(isFly);
		if (isFly) nFly++;
	}
	var spots = [];
	try {
		var gSpots = LIB.placeSoldierSpawns(world, faction, anchor.x, anchor.y, anchor.z, n - nFly, cfg, cfg.guardSpawnDistance);
		for (var gi2 = 0; gi2 < gSpots.length; gi2++) {
			spots.push({ x: gSpots[gi2].x, y: gSpots[gi2].y, z: gSpots[gi2].z, flyer: false });
		}
	} catch (eSpot) {}
	if (nFly > 0) {
		var aSpots = [];
		try { aSpots = LIB.placeFlyerSpawns(world, faction, anchor.x, anchor.y, anchor.z, nFly, cfg, cfg.guardSpawnDistance); } catch (eSpot2) {}
		for (var ai2 = 0; ai2 < aSpots.length; ai2++) {
			spots.push({ x: aSpots[ai2].x, y: aSpots[ai2].y, z: aSpots[ai2].z, flyer: true });
		}
		var missingFly = nFly - aSpots.length;
		if (missingFly > 0) {
			// no air spots available → fill with ground spawns (flyer flag stays false)
			try {
				var fSpots = LIB.placeSoldierSpawns(world, faction, anchor.x, anchor.y, anchor.z, missingFly, cfg, cfg.guardSpawnDistance);
				for (var fi2 = 0; fi2 < fSpots.length; fi2++) {
					spots.push({ x: fSpots[fi2].x, y: fSpots[fi2].y, z: fSpots[fi2].z, flyer: false });
				}
			} catch (eSpot3) {}
		}
	}
	// configured guard loadout (Configure Guard screen), if saved:
	// allocate exactly like a custom raider deploy, from one shared pool.
	var gState = LIB.state(world);
	var gCfgSaved = gState.loadouts && gState.loadouts[faction] && gState.loadouts[faction].guardCfg;
	var gPool = null, gSel = null;
	if (gCfgSaved) {
		gPool = RC.scanPool(world, faction);
		var gArmor = { head: "any", chest: "any", legs: "any", feet: "any" };
		if (gCfgSaved.armor) {
			var gks = ["head", "chest", "legs", "feet"];
			for (var gi = 0; gi < gks.length; gi++) {
				if (gCfgSaved.armor[gks[gi]] !== undefined) gArmor[gks[gi]] = gCfgSaved.armor[gks[gi]];
			}
		}
		gSel = {
			faction: faction, gun: gCfgSaved.gun || null, ammo: gCfgSaved.ammo || null,
			ammoRounds: gCfgSaved.ammoRounds || 0, armor: gArmor
		};
	}
	var spawned = 0;
	for (var i = 0; i < spots.length; i++) {
		var st = {
			faction: faction, role: "guard", mode: "defend",
			flyer: !!spots[i].flyer,
			raidFaction: attackerFaction ? String(attackerFaction) : null,
			raidPoint: raidPoint || null,
			skinUrl: gCfgSaved ? (gCfgSaved.skinUrl || null) : null,
			postHome: { x: spots[i].x, y: spots[i].y, z: spots[i].z },
			commander: commander || null,
			spawnedAt: Date.now()
		};
		var gApply = gSel ? RC.allocateLoadout(gPool, gSel, gState) : null;
		if (RC.spawnSoldier(world, st, spots[i], gApply)) spawned++;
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
	// rooms partly outside the claim (lost chunks) are auto-trimmed first
	var rooms = LIB.trimFactionRooms(world, faction, state);
	// repair damaged stored guns using repair kits in the chests
	try { LIB.autoRepairArmory(world, faction, state); } catch (eRep) {}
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
		} else if (LIB.REPAIR_KIT_POINTS[String(s.getName())]) {
			// repair kits stay in the chests for armory auto-repair —
			// never list/issue them as ammo or gear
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
// sel: {gun: gunId|null, ammo: ammoKey|null (null = Matching/auto),
//       ammoRounds: int>0|0,
//       armor: {head, chest, legs, feet} itemName|"any"|null, faction}
RC.allocateLoadout = function (pool, sel, state) {
	return function (clone) {
		var inv = clone.getInventory();
		try { clone.useRealGears(true); } catch (e0) {}
		var TGI = LIB.tryJava("noppes.npcs.util.TaczGearsInterop");
		var p, gunEntry = null, gunStack = null;

		// Gun choice with fallbacks: configured gun first, then any gun;
		// among candidates prefer one whose compatible ammo meets the
		// configured need (rounds mode) or has at least one stack
		// (legacy mode), then any gun with some ammo, then the first gun.
		var ordered = [];
		var q2;
		if (sel.gun) {
			for (q2 = 0; q2 < pool.length; q2++) {
				if (!pool[q2].used && pool[q2].left > 0 && LIB.isGun(pool[q2].s) && LIB.gunId(pool[q2].s) === sel.gun) ordered.push(pool[q2]);
			}
		}
		for (q2 = 0; q2 < pool.length; q2++) {
			if (!pool[q2].used && pool[q2].left > 0 && LIB.isGun(pool[q2].s) && (!sel.gun || LIB.gunId(pool[q2].s) !== sel.gun)) ordered.push(pool[q2]);
		}
		var compatAmmo = function (cand) {
			var rounds = 0, stacks = 0;
			var gmc = null;
			try { gmc = cand.s.getMCItemStack(); } catch (e1a) {}
			for (var q3 = 0; q3 < pool.length; q3++) {
				var ae2 = pool[q3];
				if (ae2.used || ae2.left <= 0 || LIB.isGun(ae2.s)) continue;
				if (sel.ammo && RC.ammoKeyOf(ae2.s) !== sel.ammo) continue;
				var okA = false;
				try { okA = !TGI || !!(gmc && TGI.isAmmoOfGun(gmc, ae2.s.getMCItemStack())); } catch (e1b) { okA = false; }
				if (!okA) continue;
				rounds += ae2.left;
				stacks++;
			}
			return { rounds: rounds, stacks: stacks };
		};
		var roundsModePre = !!(sel.ammoRounds && sel.ammoRounds > 0);
		var pickPartial = null;
		for (q2 = 0; q2 < ordered.length; q2++) {
			var ca = compatAmmo(ordered[q2]);
			var meets = roundsModePre ? (ca.rounds >= sel.ammoRounds) : (ca.stacks >= 1);
			var some = roundsModePre ? (ca.rounds > 0) : (ca.stacks > 0);
			if (meets) { gunEntry = ordered[q2]; break; }
			if (some && !pickPartial) pickPartial = ordered[q2];
		}
		if (!gunEntry) gunEntry = pickPartial || (ordered.length ? ordered[0] : null);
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
			var placedPiece = false;
			for (p = 0; p < pool.length && !placedPiece; p++) {
				var ce = pool[p];
				if (ce.used || ce.left <= 0) continue;
				if (LIB.armorSlotOf(ce.s) !== slotKeys[a]) continue;
				if (want !== "any" && String(ce.s.getName()) !== want) continue;
				var piece = RC.takeWholeFromPool(ce);
				if (piece) { try { inv.setArmor(a, piece); } catch (e7) {} placedPiece = true; }
			}
			if (!placedPiece && want !== "any") {
				// configured piece unavailable → any piece for this slot
				for (p = 0; p < pool.length && !placedPiece; p++) {
					var ce2 = pool[p];
					if (ce2.used || ce2.left <= 0) continue;
					if (LIB.armorSlotOf(ce2.s) !== slotKeys[a]) continue;
					var piece2 = RC.takeWholeFromPool(ce2);
					if (piece2) { try { inv.setArmor(a, piece2); } catch (e7b) {} placedPiece = true; }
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
	// squad roles: first half are attackers (proactive guard-fighters),
	// the rest miners (dance/steal, retaliate only). Attacker deaths
	// promote the nearest miner (see raider.js died()).
	var numAttackers = Math.floor(nSpawn / 2);
	var spawned = 0;
	for (var i = 0; i < nSpawn; i++) {
		var st = {
			faction: faction, role: "raider", mode: "follow",
			commander: commander, leader: commander, group: group, follow: true,
			squadRole: (i < numAttackers) ? "attacker" : "miner",
			skinUrl: sel.skinUrl || null,
			postHome: { x: spot.x, y: spot.y, z: spot.z },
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
	// lock guards onto the raiding FACTION when the event carries one
	// (factionless player breaks record the player NAME instead — those
	// stay legacy any-hostile so the guards still engage the breaker)
	var atkFaction = null;
	try {
		var F0 = LIB.tryJava("io.icker.factions.api.persistents.Faction");
		if (F0 && attacker) {
			var fo = F0.getByName(attacker);
			if (fo) atkFaction = attacker;
		}
	} catch (e0) {}
	var res = RC.deployGuards(api, world, defender, raidPoint, cfg.guardsPerAlarm, raidPoint, null, atkFaction);
	var spawned = res ? res.spawned : 0;
	if (spawned > 0) {
		state.cooldown[defender] = Date.now();
		LIB.saveState(world, state);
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
				try { RC.onRaidEvent(api, ev); } catch (e) {}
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
	} catch (e) {}
}

// Commander-tool item requests (commandertool.js sets storeddata
// "fnpcOpenGui" timestamp on right-click; opening directly inside the
// item-use flow leaves button clicks dead, so the GUI is opened here on
// the forge tick instead — same clean context as /commandcontrol).
RC.checkPendingGuiOpens = function (api) {
	var worlds = null;
	try { worlds = api.getIWorlds(); } catch (e) { return; }
	if (!worlds) return;
	for (var w = 0; w < worlds.length; w++) {
		var players = null;
		try { players = worlds[w].getAllPlayers(); } catch (e2) { continue; }
		if (!players) continue;
		for (var i = 0; i < players.length; i++) {
			var p = players[i];
			try {
				var sd = p.getStoreddata();
				if (!sd) continue;
				var ts = sd.get("fnpcOpenGui");
				if (!ts) continue;
				sd.remove("fnpcOpenGui");
				if (Date.now() - Number(ts) > 10000) continue;   // stale (e.g. set before a disconnect)
				var faction = rcPlayerFaction(p);
				if (!faction) {
					p.message("§cYou must be in a faction to use command control.");
					continue;
				}
				RC.screens[String(p.getUUID())] = { screen: "main", faction: faction };
				RC.showMain(p, faction);
			} catch (e3) {}
		}
	}
};

function tick(event) {
	try {
		var api = (event && event.API) ? event.API : LIB.api();
		RC.pollRaids(api);
		RC.checkPendingGuiOpens(api);
	} catch (e) {}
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
	} catch (e) {}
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
	var rooms = LIB.trimFactionRooms(world, faction, state);
	var cdLeft = 0;
	try {
		var last = state.cooldown[faction] || 0;
		var leftMs = (last + cfg.guardDeployCooldownSeconds * 1000) - Date.now();
		if (leftMs > 0) cdLeft = Math.ceil(leftMs / 1000);
	} catch (e2) {}

	var gui = api.createCustomGui(RC.GUI_ID, 440, 300, false, player);
	gui.addLabel(1, "§6§lCOMMAND CONTROL — " + faction, 12, 36, 400, 16);
	gui.addLabel(2, "§7Rank: §f" + (rank || "?") + (LIB.isCommander(rank) ? " §a(commander)" : " §c(view only)"), 12, 54, 400, 14);
	gui.addLabel(3, "§7Guards: §f" + guards + "/" + cfg.maxGuards + "   Raiders: §f" + raiders + "/" + cfg.maxRaiders
		+ "   Armory rooms: §f" + rooms.length, 12, 72, 416, 14);
	gui.addLabel(4, "§7Alarm cooldown: §f" + (cdLeft > 0 ? cdLeft + "s" : "ready")
		+ "   Guards auto-deploy on raids.", 12, 88, 416, 14);

	var followOn = true;
	try { followOn = RC.followStateOf(RC.applicableRaiders(api, faction, player)); } catch (e2b) {}

	gui.addButton(RC.B.DEPLOY_RAIDERS, "§aDeploy Raiders…", 12, 112, 200, 18);
	gui.addButton(RC.B.TARGET_HERE, "§dRaid here", 228, 112, 200, 18);
	gui.addButton(RC.B.FOLLOW, "§bFollow me: " + (followOn ? "§aON" : "§cOFF"), 12, 136, 200, 18);
	gui.addButton(RC.B.STOP_RAIDING, "§dStop raid", 228, 136, 200, 18);
	gui.addButton(RC.B.CONFIGURE_GUARD, "§6Configure Guard…", 12, 160, 200, 18);
	gui.addButton(RC.B.RECALL_RAIDERS, "§bRecall Raiders (to base)", 228, 160, 200, 18);
	gui.addButton(RC.B.OPEN_ARMORY, "§6Armory Rooms…", 12, 184, 416, 18);

	gui.addLabel(5, "§7Deploy/target/stop/recall need OWNER/LEADER/COMMANDER rank.", 12, 212, 416, 14);
	gui.addLabel(6, "§7Your raiders follow YOUR orders. If a group's leader is", 12, 228, 416, 14);
	gui.addLabel(7, "§7gone, its raiders obey the nearest commander instead.", 12, 244, 416, 14);

	player.showCustomGui(gui);
};

// =====================================================================
// GUI — armory rooms screen
// =====================================================================
// =====================================================================
// GUI — armory rooms screen
// The corner coordinate fields are remembered per player (RC.armoryForm)
// so closing the GUI to walk to the other corner doesn't lose them:
// every button click captures the fields, and reopening prefills them.
// =====================================================================
RC.armoryFormState = function (player) {
	var uuid = String(player.getUUID());
	if (!RC.armoryForm[uuid]) {
		RC.armoryForm[uuid] = { ax: "", ay: "", az: "", bx: "", by: "", bz: "" };
	}
	return RC.armoryForm[uuid];
};

RC.captureArmoryFields = function (gui, player) {
	var f = RC.armoryFormState(player);
	try { f.ax = RC.fieldText(gui, RC.F.AX); } catch (e) {}
	try { f.ay = RC.fieldText(gui, RC.F.AY); } catch (e2) {}
	try { f.az = RC.fieldText(gui, RC.F.AZ); } catch (e3) {}
	try { f.bx = RC.fieldText(gui, RC.F.BX); } catch (e4) {}
	try { f.by = RC.fieldText(gui, RC.F.BY); } catch (e5) {}
	try { f.bz = RC.fieldText(gui, RC.F.BZ); } catch (e6) {}
};

RC.showArmory = function (player, faction) {
	var api = LIB.api();
	var world = player.getWorld();
	var state = LIB.state(world);
	var uuid = String(player.getUUID());
	RC.screens[uuid] = { screen: "armory", faction: faction };
	var form = RC.armoryFormState(player);

	// auto-trim rooms that lost claim chunks (persisted), then list them
	var rooms = LIB.trimFactionRooms(world, faction, state);
	// opening the armory screen counts as accessing the armory: run the
	// gun/armor auto-repair pass so its effects are visible right away
	try { LIB.autoRepairArmory(world, faction, state); } catch (eRep) {}

	var gui = api.createCustomGui(RC.GUI_ID_ARMORY, 440, 300, false, player);
	gui.addLabel(1, "§6§lARMORY ROOMS — " + faction, 12, 36, 400, 16);
	gui.addLabel(2, "§7Room box = two corners; EVERY chest inside is the gear pool.", 12, 54, 416, 14);
	gui.addLabel(3, "§7New rooms must be fully in your claim; lost chunks auto-trim rooms.", 12, 70, 416, 14);
	gui.addLabel(4, "§7Coordinates are remembered while you walk between corners.", 12, 86, 416, 14);

	gui.addLabel(10, "§fCorner A:", 12, 108, 70, 14);
	var faX = gui.addTextField(RC.F.AX, 84, 106, 52, 16);
	var faY = gui.addTextField(RC.F.AY, 140, 106, 52, 16);
	var faZ = gui.addTextField(RC.F.AZ, 196, 106, 52, 16);
	gui.addButton(RC.AB.POS_A, "Use my position", 254, 106, 120, 16);
	try { faX.setText(form.ax || ""); } catch (e) {}
	try { faY.setText(form.ay || ""); } catch (e2) {}
	try { faZ.setText(form.az || ""); } catch (e3) {}

	gui.addLabel(11, "§fCorner B:", 12, 130, 70, 14);
	var fbX = gui.addTextField(RC.F.BX, 84, 128, 52, 16);
	var fbY = gui.addTextField(RC.F.BY, 140, 128, 52, 16);
	var fbZ = gui.addTextField(RC.F.BZ, 196, 128, 52, 16);
	gui.addButton(RC.AB.POS_B, "Use my position", 254, 128, 120, 16);
	try { fbX.setText(form.bx || ""); } catch (e4) {}
	try { fbY.setText(form.by || ""); } catch (e5) {}
	try { fbZ.setText(form.bz || ""); } catch (e6) {}

	gui.addButton(RC.AB.REGISTER, "§aRegister Room", 12, 154, 200, 18);
	gui.addButton(RC.AB.BACK, "§eBack", 218, 154, 200, 18);

	gui.addLabel(12, "§7Registered rooms:", 12, 180, 300, 14);
	var y = 196;
	var maxShown = Math.min(rooms.length, 5);
	for (var i = 0; i < maxShown; i++) {
		var r = rooms[i];
		gui.addLabel(20 + i, "§f#" + (i + 1) + "  " + r.x1 + "," + r.y1 + "," + r.z1 + " → " + r.x2 + "," + r.y2 + "," + r.z2 + "  §7(" + r.dim + ")", 12, y, 340, 14);
		gui.addButton(RC.AB.REMOVE_BASE + i, "§cRemove", 356, y - 2, 72, 16);
		y += 18;
	}
	if (rooms.length === 0) gui.addLabel(20, "§cnone yet", 12, y, 300, 14);
	if (rooms.length > maxShown) gui.addLabel(21, "§7… +" + (rooms.length - maxShown) + " more", 12, y, 300, 14);

	player.showCustomGui(gui);
};

// =====================================================================
// GUI — custom raider deploy screen
// ALL category lists are on this one screen (cybersystem-style scroll
// widgets). Clicking an entry only updates local selection state + the
// widget markers in place — no rebuild, no saving needed. At Deploy
// time the picks are read back from the scroll widgets themselves
// (RC.scrollPick, with the stored selection as fallback). The ammo list
// sits next to the gun list; its first entry, Matching (auto), is the
// default — allocation then takes whatever ammo fits the chosen gun. A
// specific ammo entry instead forces that ammo type (still compatibility-
// checked against the gun at allocation).
// Lists come from the live armory pool (valid rooms, rechecked).
// =====================================================================
RC.deployState = function (player, faction) {
	var uuid = String(player.getUUID());
	var s = RC.sel[uuid];
	if (!s || s.faction !== faction || !s.rowLists) {
		s = {
			faction: faction,
			gun: null, ammo: null, ammoRounds: "", amount: "", skin: "",
			armor: { head: "any", chest: "any", legs: "any", feet: "any" },
			rowLists: { gun: [], ammo: [], head: [], chest: [], legs: [], feet: [] }
		};
		RC.sel[uuid] = s;
	}
	// older in-memory state (pre-ammo-picker): default to Matching
	if (s.ammo === undefined) s.ammo = null;
	if (!s.rowLists.ammo) s.rowLists.ammo = [];
	return s;
};

RC.captureDeployFields = function (gui, sel) {
	try { sel.amount = RC.fieldText(gui, RC.DF.AMOUNT); } catch (e) {}
	try { sel.ammoRounds = RC.fieldText(gui, RC.DF.AMMO_AMT); } catch (e2) {}
	try { sel.skin = RC.fieldText(gui, RC.DF.SKIN); } catch (e3) {}
};

RC.deploySummary = function (sel) {
	var gunText = sel.gun ? RC.taczIndexName("Gun", sel.gun) : "Any";
	var roundsShown = parseInt(sel.ammoRounds, 10);
	var ammoText = sel.ammo ? RC.taczIndexName("Ammo", sel.ammo) : "Matching";
	if (!isNaN(roundsShown) && roundsShown > 0) ammoText += " (" + roundsShown + " rds each)";
	return "§7Gun: §f" + gunText + "   §7Ammo: §f" + ammoText;
};

RC.deploySummaryArmor = function (sel) {
	var n = 0;
	var ks = ["head", "chest", "legs", "feet"];
	for (var i = 0; i < ks.length; i++) {
		if (sel.armor[ks[i]]) n++;
	}
	return "§7Armor: §f" + n + "/4 pieces";
};

RC.scrollLabels = function (rows, curVal) {
	var labels = [];
	var selIndex = 0;
	for (var i = 0; i < rows.length; i++) {
		if (rows[i].key === curVal) selIndex = i;
		labels.push((rows[i].key === curVal ? "§a▶ " : "§f") + rows[i].label);
	}
	return { labels: labels, index: selIndex };
};

RC.addDeployScroll = function (gui, id, x, y, w, h, rows, curVal) {
	var built = RC.scrollLabels(rows, curVal);
	try {
		gui.addScroll(id, x, y, w, h, built.labels).setDefaultSelection(built.index);
	} catch (e) {
		try { gui.addLabel(id + 500, "§c(list unavailable)", x, y, 200, 14); } catch (e2) {}
	}
};

// reads the live selection of a scroll widget at Deploy time
RC.scrollPick = function (gui, scrollId, rows, fallback) {
	try {
		var c = gui.getComponent(scrollId);
		if (c && c.getSelection) {
			var s = c.getSelection();
			if (s && s.length > 0) {
				var idx = Number(s[0]);
				if (rows && rows[idx]) return rows[idx].key;
			}
		}
	} catch (e) {}
	return fallback;
};

RC.scrollCatOf = function (scrollId) {
	if (scrollId === RC.DB.SCROLL_GUN) return "gun";
	if (scrollId === RC.DB.SCROLL_AMMO) return "ammo";
	if (scrollId === RC.DB.SCROLL_HEAD) return "head";
	if (scrollId === RC.DB.SCROLL_CHEST) return "chest";
	if (scrollId === RC.DB.SCROLL_LEGS) return "legs";
	if (scrollId === RC.DB.SCROLL_BOOTS) return "feet";
	return null;
};

// builds all category row lists (gun + ammo + 4 armor slots) from the live pool
RC.buildRowLists = function (world, faction) {
	var pool = RC.scanPool(world, faction);
	var agg = RC.aggregatePool(pool);
	var rowLists = { gun: [], ammo: [], head: [], chest: [], legs: [], feet: [] };
	var q;
	rowLists.gun.push({ key: null, label: "Any gun (pool)" });
	for (q = 0; q < agg.guns.length; q++) {
		rowLists.gun.push({ key: agg.guns[q].key, label: agg.guns[q].label + " §7x" + agg.guns[q].stacks });
	}
	// ammo: Matching (auto) first — the default; key null = take whatever
	// fits the chosen gun. Specific entries force that ammo type.
	rowLists.ammo.push({ key: null, label: "Matching (auto)" });
	for (q = 0; q < agg.ammo.length; q++) {
		rowLists.ammo.push({ key: agg.ammo[q].key, label: agg.ammo[q].label + " §7x" + agg.ammo[q].rounds });
	}
	var slotKeys2 = ["head", "chest", "legs", "feet"];
	for (var si = 0; si < slotKeys2.length; si++) {
		var slotName = slotKeys2[si];
		rowLists[slotName].push({ key: "any", label: "Any (pool)" });
		rowLists[slotName].push({ key: null, label: "None" });
		var alist2 = agg.armor[slotName] || [];
		for (q = 0; q < alist2.length; q++) {
			rowLists[slotName].push({ key: alist2[q].key, label: alist2[q].label + " §7x" + alist2[q].stacks });
		}
	}
	return rowLists;
};

RC.showDeploy = function (player, faction) {
	var api = LIB.api();
	var world = player.getWorld();
	var cfg = LIB.config(world);
	var uuid = String(player.getUUID());
	RC.screens[uuid] = { screen: "deploy", faction: faction };
	var sel = RC.deployState(player, faction);

	var rowLists = RC.buildRowLists(world, faction);
	sel.rowLists = rowLists;

	var gui = api.createCustomGui(RC.GUI_ID_DEPLOY, 540, 344, false, player);

	// ---- left column: Gun + Ammo side by side, armor pairs below ----
	// (scrolls are tall so the slider thumb is easy to grab)
	gui.addLabel(10, "§fGun:", 12, 8, 114, 14);
	gui.addLabel(15, "§fAmmo:", 134, 8, 114, 14);
	RC.addDeployScroll(gui, RC.DB.SCROLL_GUN, 12, 22, 114, 90, rowLists.gun, sel.gun);
	RC.addDeployScroll(gui, RC.DB.SCROLL_AMMO, 134, 22, 114, 90, rowLists.ammo, sel.ammo);
	gui.addLabel(11, "§fHelmet:", 12, 118, 114, 14);
	gui.addLabel(12, "§fChest:", 134, 118, 114, 14);
	RC.addDeployScroll(gui, RC.DB.SCROLL_HEAD, 12, 132, 114, 90, rowLists.head, sel.armor.head);
	RC.addDeployScroll(gui, RC.DB.SCROLL_CHEST, 134, 132, 114, 90, rowLists.chest, sel.armor.chest);
	gui.addLabel(13, "§fLegs:", 12, 228, 114, 14);
	gui.addLabel(14, "§fBoots:", 134, 228, 114, 14);
	RC.addDeployScroll(gui, RC.DB.SCROLL_LEGS, 12, 242, 114, 90, rowLists.legs, sel.armor.legs);
	RC.addDeployScroll(gui, RC.DB.SCROLL_BOOTS, 134, 242, 114, 90, rowLists.feet, sel.armor.feet);

	// ---- right column: title/info, summary, fields, buttons ----
	gui.addLabel(1, "§6§lDEPLOY RAIDERS", 288, 8, 240, 16);
	gui.addLabel(2, "§7Faction: §f" + faction, 288, 26, 240, 14);
	gui.addLabel(20, "§7New group led by you.", 288, 42, 240, 14);
	gui.addLabel(21, "§7Lists = items in your armory rooms.", 288, 58, 240, 14);
	gui.addLabel(3, RC.deploySummary(sel), 288, 76, 240, 14);
	gui.addLabel(4, RC.deploySummaryArmor(sel), 288, 92, 240, 14);

	gui.addLabel(41, "§fRaiders:", 288, 116, 110, 14);
	gui.addLabel(42, "§fAmmo rounds each:", 408, 116, 120, 14);
	var amtField = gui.addTextField(RC.DF.AMOUNT, 288, 132, 110, 18);
	try { amtField.setText(sel.amount !== "" && sel.amount !== null && sel.amount !== undefined ? sel.amount : String(cfg.raidersPerDeploy)); } catch (e4) {}
	var ammoField = gui.addTextField(RC.DF.AMMO_AMT, 408, 132, 120, 18);
	try { ammoField.setText(sel.ammoRounds || ""); } catch (e5) {}

	gui.addLabel(47, "§fSkin URL (blank = template skin):", 288, 156, 240, 14);
	var skinField = gui.addTextField(RC.DF.SKIN, 288, 172, 240, 18);
	try { skinField.setText(sel.skin || ""); } catch (e6) {}

	gui.addButton(RC.DB.DEPLOY, "§a§lDeploy Raiders", 288, 198, 240, 22);
	gui.addButton(RC.DB.BACK, "§eBack", 288, 226, 240, 22);

	gui.addLabel(43, "§7Click an entry in each list", 288, 256, 240, 14);
	gui.addLabel(44, "§7to choose it (▶ = selected).", 288, 272, 240, 14);
	gui.addLabel(45, "§7Ammo: Matching = auto-fit gun.", 288, 288, 240, 14);
	gui.addLabel(46, "§7Blank ammo rounds = auto stacks.", 288, 304, 240, 14);

	player.showCustomGui(gui);
};

// =====================================================================
// GUI — configure guard screen (same layout/widgets as deploy screen).
// The saved loadout (state.loadouts[faction].guardCfg) is applied to
// every alarm-spawned guard at deploy time instead of the random pool
// equip. Ammo defaults to Matching (auto-fit the gun), like raider deploys.
// =====================================================================
RC.guardCfgState = function (player, faction) {
	var uuid = String(player.getUUID());
	var s = RC.gcfg[uuid];
	if (!s || s.faction !== faction || !s.rowLists) {
		s = {
			faction: faction,
			gun: null, ammo: null, ammoRounds: "", skin: "",
			armor: { head: "any", chest: "any", legs: "any", feet: "any" },
			rowLists: { gun: [], ammo: [], head: [], chest: [], legs: [], feet: [] }
		};
		try {
			var st = LIB.state(player.getWorld());
			var saved = st.loadouts && st.loadouts[faction] && st.loadouts[faction].guardCfg;
			if (saved) {
				s.gun = saved.gun || null;
				s.ammo = saved.ammo || null;
				if (saved.ammoRounds) s.ammoRounds = String(saved.ammoRounds);
				if (saved.skinUrl) s.skin = String(saved.skinUrl);
				if (saved.armor) {
					var ks = ["head", "chest", "legs", "feet"];
					for (var i = 0; i < ks.length; i++) {
						if (saved.armor[ks[i]] !== undefined) s.armor[ks[i]] = saved.armor[ks[i]];
					}
				}
			}
		} catch (e) {}
		RC.gcfg[uuid] = s;
	}
	// older in-memory state (pre-ammo-picker): default to Matching
	if (s.ammo === undefined) s.ammo = null;
	if (!s.rowLists.ammo) s.rowLists.ammo = [];
	return s;
};

RC.captureGuardFields = function (gui, sel) {
	try { sel.ammoRounds = RC.fieldText(gui, RC.DF.AMMO_AMT); } catch (e) {}
	try { sel.skin = RC.fieldText(gui, RC.DF.SKIN); } catch (e2) {}
};

RC.showGuardCfg = function (player, faction) {
	var api = LIB.api();
	var world = player.getWorld();
	var uuid = String(player.getUUID());
	RC.screens[uuid] = { screen: "guardcfg", faction: faction };
	var sel = RC.guardCfgState(player, faction);
	sel.rowLists = RC.buildRowLists(world, faction);
	var rowLists = sel.rowLists;

	var gui = api.createCustomGui(RC.GUI_ID_GUARD_CFG, 540, 344, false, player);

	// ---- left column: Gun + Ammo side by side, armor pairs below ----
	gui.addLabel(10, "§fGun:", 12, 8, 114, 14);
	gui.addLabel(15, "§fAmmo:", 134, 8, 114, 14);
	RC.addDeployScroll(gui, RC.DB.SCROLL_GUN, 12, 22, 114, 90, rowLists.gun, sel.gun);
	RC.addDeployScroll(gui, RC.DB.SCROLL_AMMO, 134, 22, 114, 90, rowLists.ammo, sel.ammo);
	gui.addLabel(11, "§fHelmet:", 12, 118, 114, 14);
	gui.addLabel(12, "§fChest:", 134, 118, 114, 14);
	RC.addDeployScroll(gui, RC.DB.SCROLL_HEAD, 12, 132, 114, 90, rowLists.head, sel.armor.head);
	RC.addDeployScroll(gui, RC.DB.SCROLL_CHEST, 134, 132, 114, 90, rowLists.chest, sel.armor.chest);
	gui.addLabel(13, "§fLegs:", 12, 228, 114, 14);
	gui.addLabel(14, "§fBoots:", 134, 228, 114, 14);
	RC.addDeployScroll(gui, RC.DB.SCROLL_LEGS, 12, 242, 114, 90, rowLists.legs, sel.armor.legs);
	RC.addDeployScroll(gui, RC.DB.SCROLL_BOOTS, 134, 242, 114, 90, rowLists.feet, sel.armor.feet);

	// ---- right column: title/info, summary, field, buttons ----
	gui.addLabel(1, "§6§lCONFIGURE GUARD", 288, 8, 240, 16);
	gui.addLabel(2, "§7Faction: §f" + faction, 288, 26, 240, 14);
	gui.addLabel(20, "§7Loadout for auto-spawned guards.", 288, 42, 240, 14);
	gui.addLabel(21, "§7Saved per faction; applies on alarm.", 288, 58, 240, 14);
	gui.addLabel(3, RC.deploySummary(sel), 288, 76, 240, 14);
	gui.addLabel(4, RC.deploySummaryArmor(sel), 288, 92, 240, 14);

	gui.addLabel(42, "§fAmmo rounds each (blank = auto):", 288, 116, 240, 14);
	var ammoField = gui.addTextField(RC.DF.AMMO_AMT, 288, 132, 240, 18);
	try { ammoField.setText(sel.ammoRounds || ""); } catch (e5) {}

	gui.addLabel(47, "§fSkin URL (blank = template skin):", 288, 156, 240, 14);
	var skinField = gui.addTextField(RC.DF.SKIN, 288, 172, 240, 18);
	try { skinField.setText(sel.skin || ""); } catch (e6) {}

	gui.addButton(RC.GB.SAVE, "§a§lSave Loadout", 288, 198, 240, 22);
	gui.addButton(RC.GB.BACK, "§eBack", 288, 226, 240, 22);

	gui.addLabel(43, "§7Click an entry in each list", 288, 256, 240, 14);
	gui.addLabel(44, "§7to choose it (▶ = selected).", 288, 272, 240, 14);
	gui.addLabel(45, "§7Ammo: Matching = auto-fit gun.", 288, 288, 240, 14);
	gui.addLabel(46, "§7Blank ammo rounds = auto stacks.", 288, 304, 240, 14);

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
			: (gui.getID() === RC.GUI_ID_DEPLOY) ? "deploy"
			: (gui.getID() === RC.GUI_ID_GUARD_CFG) ? "guardcfg" : "main";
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
				// picks are read live from the six scroll widgets
				// (stored selections are the fallback)
				var pickGun = RC.scrollPick(gui, RC.DB.SCROLL_GUN, sel.rowLists.gun, sel.gun);
				var pickAmmo = RC.scrollPick(gui, RC.DB.SCROLL_AMMO, sel.rowLists.ammo, sel.ammo);
				var pickArmor = {
					head: RC.scrollPick(gui, RC.DB.SCROLL_HEAD, sel.rowLists.head, sel.armor.head),
					chest: RC.scrollPick(gui, RC.DB.SCROLL_CHEST, sel.rowLists.chest, sel.armor.chest),
					legs: RC.scrollPick(gui, RC.DB.SCROLL_LEGS, sel.rowLists.legs, sel.armor.legs),
					feet: RC.scrollPick(gui, RC.DB.SCROLL_BOOTS, sel.rowLists.feet, sel.armor.feet)
				};
				sel.gun = pickGun;
				sel.ammo = pickAmmo || null;
				sel.armor = pickArmor;
				var deploySel = {
					faction: faction,
					gun: pickGun || null,
					ammo: pickAmmo || null,   // null = Matching (auto-fit gun)
					ammoRounds: rounds,
					amount: amount,
					skinUrl: (sel.skin && String(sel.skin).trim()) ? String(sel.skin).trim() : null,
					armor: pickArmor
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

		// ---- guard configure screen ----
		if (screen === "guardcfg") {
			var gsel = RC.guardCfgState(player, faction);
			RC.captureGuardFields(gui, gsel);
			if (bid === RC.GB.BACK) { RC.showMain(player, faction); return; }
			if (bid === RC.GB.SAVE) {
				if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
				// sync picks from the widgets before saving
				gsel.gun = RC.scrollPick(gui, RC.DB.SCROLL_GUN, gsel.rowLists.gun, gsel.gun);
				gsel.ammo = RC.scrollPick(gui, RC.DB.SCROLL_AMMO, gsel.rowLists.ammo, gsel.ammo);
				gsel.armor.head = RC.scrollPick(gui, RC.DB.SCROLL_HEAD, gsel.rowLists.head, gsel.armor.head);
				gsel.armor.chest = RC.scrollPick(gui, RC.DB.SCROLL_CHEST, gsel.rowLists.chest, gsel.armor.chest);
				gsel.armor.legs = RC.scrollPick(gui, RC.DB.SCROLL_LEGS, gsel.rowLists.legs, gsel.armor.legs);
				gsel.armor.feet = RC.scrollPick(gui, RC.DB.SCROLL_BOOTS, gsel.rowLists.feet, gsel.armor.feet);
				var roundsG = parseInt(gsel.ammoRounds, 10);
				if (isNaN(roundsG) || roundsG < 0) roundsG = 0;
				var stG = LIB.state(world);
				if (!stG.loadouts) stG.loadouts = {};
				if (!stG.loadouts[faction]) stG.loadouts[faction] = {};
				stG.loadouts[faction].guardCfg = {
					gun: gsel.gun || null,
					ammo: gsel.ammo || null,   // null = Matching (auto-fit gun)
					armor: { head: gsel.armor.head, chest: gsel.armor.chest, legs: gsel.armor.legs, feet: gsel.armor.feet },
					ammoRounds: roundsG,
					skinUrl: (gsel.skin && String(gsel.skin).trim()) ? String(gsel.skin).trim() : null
				};
				LIB.saveState(world, stG);
				player.message("§aGuard loadout saved — applies to auto-spawned guards.");
				RC.showMain(player, faction);
				return;
			}
			return;
		}

		// ---- armory screen ----
		if (screen === "armory") {
			RC.captureArmoryFields(gui, player);
			if (bid === RC.AB.BACK) { RC.showMain(player, faction); return; }
			if (bid === RC.AB.POS_A || bid === RC.AB.POS_B) {
				var base = (bid === RC.AB.POS_A) ? RC.F.AX : RC.F.BX;
				RC.setField(gui, base, Math.floor(player.getX()));
				RC.setField(gui, base + 1, Math.floor(player.getY()));
				RC.setField(gui, base + 2, Math.floor(player.getZ()));
				RC.captureArmoryFields(gui, player);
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
				player.message("§cStand inside an enemy claim, then press Raid here.");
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
			// Recall = march home: raiders follow their leader back and
			// only despawn (gear returns) once inside own-faction claim.
			// (Raid timeout stays an instant despawn — see raider.js.)
			var appR = RC.applicableRaiders(api, faction, player);
			var nr = 0;
			for (var r5 = 0; r5 < appR.length; r5++) {
				try {
					var stR = appR[r5].st;
					stR.mode = "recall";
					stR.target = null;
					stR.raidSpot = null;
					LIB.npcSet(appR[r5].npc, stR);
					try { appR[r5].npc.setAttackTarget(null); } catch (e9c) {}
					nr++;
				} catch (e9b) {}
			}
			player.message("§e" + nr + " raider(s) heading home — they despawn when they reach your claim.");
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.STOP_RAIDING) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			// Stop = cancel the raid order only: back to follow/hold mode
			// (mining/stealing stops, no march home). Raiders already
			// marching home (recall) are left alone, and any current
			// combat target is kept — they stop mining, not fighting.
			var appS = RC.applicableRaiders(api, faction, player);
			var ns = 0;
			for (var s5 = 0; s5 < appS.length; s5++) {
				try {
					var stS = appS[s5].st;
					if (!stS || stS.mode !== "raid") continue;
					stS.mode = "follow";
					stS.target = null;
					stS.raidSpot = null;
					LIB.npcSet(appS[s5].npc, stS);
					try { appS[s5].npc.getTempdata().remove("stealSince"); } catch (e9s) {}
					try {
						var aiS = appS[s5].npc.getAi();
						if (aiS.getAnimation() !== 0) aiS.setAnimation(0);
					} catch (e9a) {}
					ns++;
				} catch (e9b) {}
			}
			if (ns > 0) player.message("§aStopped raiding — " + ns + " raider(s) resume follow/hold.");
			else player.message("§eNo raiders under your command are currently raiding.");
			RC.showMain(player, faction);
			return;
		}

		if (bid === RC.B.CONFIGURE_GUARD) {
			if (!RC.requireCommander(player)) { RC.showMain(player, faction); return; }
			RC.showGuardCfg(player, faction);
			return;
		}

	} catch (e) {}
}

function customGuiScroll(event) {
	// Scroll-list clicks arrive HERE (separate dispatch from buttons —
	// same pattern as cybersystem.js). All lists live on the one deploy
	// screen, so a click just records the pick and refreshes that list's
	// marker + the summary line IN PLACE (no GUI rebuild).
	try {
		if (!event || !event.gui) return;
		var cat = RC.scrollCatOf(event.scrollId);
		if (!cat) return;
		var gid = event.gui.getID();
		var isGuardCfg = (gid === RC.GUI_ID_GUARD_CFG);
		if (gid !== RC.GUI_ID_DEPLOY && !isGuardCfg) return;
		var player = event.player;
		if (!player) return;
		var uuid = String(player.getUUID());
		var scr = RC.screens[uuid];
		var faction = (scr && scr.faction) ? scr.faction : rcPlayerFaction(player);
		if (!faction) return;
		var sel = isGuardCfg ? RC.guardCfgState(player, faction) : RC.deployState(player, faction);
		if (isGuardCfg) RC.captureGuardFields(event.gui, sel);
		else RC.captureDeployFields(event.gui, sel);
		var rows = (sel.rowLists && sel.rowLists[cat]) || [];
		var sIdx = Number(event.scrollIndex);
		if (!rows[sIdx]) return;
		var picked = rows[sIdx].key;
		if (cat === "gun") sel.gun = picked;
		else if (cat === "ammo") sel.ammo = picked;
		else sel.armor[cat] = picked;
		// in-place refresh: marker on the clicked list + summary line
		try {
			var comp = event.gui.getComponent(event.scrollId);
			var built = RC.scrollLabels(rows, picked);
			if (comp && comp.setList) comp.setList(built.labels);
			if (comp && comp.setSelection) comp.setSelection(sIdx);
		} catch (e2) {}
		try {
			event.gui.removeComponent(3);
			event.gui.removeComponent(4);
			event.gui.addLabel(3, RC.deploySummary(sel), 288, 76, 240, 14);
			event.gui.addLabel(4, RC.deploySummaryArmor(sel), 288, 92, 240, 14);
			event.gui.update();
		} catch (e3) {}
	} catch (e) {}
}

function customGuiClosed(event) {
	// Intentionally a no-op: swapping to a new GUI fires this for the OLD
	// gui, and screen routing no longer depends on stored state (it keys
	// off gui.getID()). Per-player entries are tiny and overwritten on
	// every open.
}
