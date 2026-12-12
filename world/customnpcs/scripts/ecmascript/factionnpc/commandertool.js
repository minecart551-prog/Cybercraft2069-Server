/*
 * commandertool.js — scripted-item brain for the Command Control tool.
 *
 * Attach to a scripted item (Scripter tool on the item: ECMAScript,
 * enabled, attached file "factionnpc/commandertool.js"). Right-clicking
 * the item asks raidcore (forge script) to open the commander GUI for
 * the clicking player — the same screen /commandcontrol opens.
 *
 * Implementation note: the GUI is NOT opened directly from interact.
 * Opening a container GUI during the item-use flow leaves the
 * server-side container menu clobbered by the time buttons are clicked
 * (clicks silently fail the dispatch gate), so instead this script only
 * leaves a pending flag on the player; raidcore's tick picks it up
 * (<= ~1s later) and opens the GUI from a clean context.
 *
 * Texture: the script sets the item's texture to "minedevice:phone"
 * (event.item.setTexture) on init and on each use; it persists in the
 * stack's script NBT, so the item looks like a phone in hand/inventory
 * regardless of the base item it was created from.
 *
 * Runs in the item's own container — no lib.js needed.
 */

function applyPhoneTexture(item) {
	try {
		if (item && item.setTexture && item.getTexture() !== "minedevice:phone") {
			item.setTexture("minedevice:phone");
		}
	} catch (e) {}
}

function init(event) {
	try { applyPhoneTexture(event && event.item); } catch (e) {}
}

function interact(event) {
	try {
		if (!event || !event.player) return;
		// InteractEvent.type: 0 = air (right-click use), 1 = entity,
		// 2 = block. Skip entity clicks so talking to NPCs while holding
		// the tool doesn't also pop the GUI open.
		if (event.type === 1) return;

		var player = event.player;
		applyPhoneTexture(event.item);

		var SC = Java.type("noppes.npcs.controllers.ScriptController");
		if (!SC.Instance || !SC.Instance.forgeScripts || !SC.Instance.forgeScripts.isEnabled()) {
			player.message("§cThe command control script (raidcore) is not enabled");
			return;
		}

		// deferred open: raidcore tick consumes this flag (<= ~1s).
		// Storeddata (not tempdata!) — tempdata is per-wrapper-instance
		// in this fork and invisible across containers; storeddata is
		// backed by the entity's persistent NBT, shared everywhere.
		try { player.getStoreddata().put("fnpcOpenGui", Number(Date.now())); } catch (e2) {}
	} catch (e) {
		try { log("[commandertool] interact failed: " + e); } catch (e2) {}
	}
}
