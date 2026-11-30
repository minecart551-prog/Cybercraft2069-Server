// ============================================================================
// NPC Gear-Up Script
// Right-click an NPC while holding an item to equip it on the NPC.
//   - Armor (helmet/chestplate/leggings/boots) -> matching armor slot
//   - Anything else (weapons, tools, offhand items) -> right hand
// The previously equipped item is returned to the player (no item loss).
// ============================================================================
function interact(event) {
    var player = event.player;
    var npc = event.npc;
    var held = player.getMainhandItem();

    if (!held || held.isEmpty()) return; // nothing to equip

    var name = String(held.getName()).toLowerCase();
    var slot = -1; // -1 = right hand, 0-3 = armor

    if (name.indexOf("_helmet") !== -1 || name.indexOf("_head") !== -1) slot = 0;
    else if (name.indexOf("_chestplate") !== -1 || name.indexOf("_body") !== -1) slot = 1;
    else if (name.indexOf("_leggings") !== -1 || name.indexOf("_legs") !== -1) slot = 2;
    else if (name.indexOf("_boots") !== -1 || name.indexOf("_feet") !== -1) slot = 3;

    // Also detect armor by Java type (catches modded armor without standard names)
    try {
        var ArmorItem = Java.type("net.minecraft.world.item.ArmorItem");
        var mcItem = held.getMCItemStack().getItem();
        if (mcItem instanceof ArmorItem) {
            var eqSlot = mcItem.getEquipmentSlot();
            // EquipmentSlot names: HEAD, CHEST, LEGS, FEET
            var sName = String(eqSlot.getName()).toLowerCase();
            if (sName === "head") slot = 0;
            else if (sName === "chest") slot = 1;
            else if (sName === "legs") slot = 2;
            else if (sName === "feet") slot = 3;
        }
    } catch(e) {}

    var inv = npc.getInventory();
    var oldItem = null;

    // store a copy so removing from the player doesn't empty the NPC's slot
    var heldCopy = held.copy();

    if (slot >= 0) {
        oldItem = inv.getArmor(slot);
        inv.setArmor(slot, heldCopy);
    } else {
        oldItem = inv.getRightHand();
        inv.setRightHand(heldCopy);
    }

    // consume one from player inventory
    player.removeItem(held, 1);

    // return previously equipped item
    if (oldItem && !oldItem.isEmpty()) {
        player.giveItem(oldItem);
    }

    // Enable real-gears mode so TACZ guns fire like a player and armor
    // absorbs/takes durability damage like a player's.
    try { npc.useRealGears(true); } catch(e) {}

    var slotName = (slot >= 0) ? ("armor slot " + slot) : "right hand";
    player.message("§aEquipped §e" + held.getDisplayName() + " §ato " + slotName + ". (real gears enabled)");
}
