/**
 * caravsugarcheck - ForgeScript (global script) version
 *
 * Where to put it:
 *   In-game: Scripter/Wand -> Global Scripts -> "Forge" -> tab "+" -> paste this -> Enabled: Yes
 *   The Forge "tick" event fires once every 20 game ticks (~1 second), server-wide,
 *   as ONE script invocation instead of one per player every 10 ticks.
 *
 * IMPORTANT: disable/remove the old player-script version (caravsugarcheck.js)
 * or both will run and you get no savings.
 *
 * Events available here: init(event), tick(event), trigger(event)
 */

var SUGAR = "minecraft:sugar";

// How often (in ForgeScript tick calls, i.e. ~1s each) to do the full scan.
// 1 = every second. Raise to 5/10 for less work if you don't need it snappy.
var CHECK_EVERY = 1;

var tickCount = 0;

// Optional: runs once each time the forge scripts (re)load, before the first tick.
function init(event) {
    tickCount = 0;
}

function tick(event) {
    tickCount++;
    if (tickCount % CHECK_EVERY != 0) return;

    // Any world works here - getAllPlayers() reads the server player list, so it
    // covers players in the Nether/End too.
    var players = event.API.getIWorld("minecraft:overworld").getAllPlayers();

    for (var i = 0; i < players.length; i++) {
        var player = players[i];
        if (player == null) continue;

        // Cheap early-out: only players actually riding something get scanned.
        if (player.getMount() == null) continue;

        var inv = player.getInventory();
        var size = inv.getSize();
        var warned = false;

        for (var slot = 0; slot < size; slot++) {
            var item = inv.getSlot(slot);
            if (item == null || item.getName() != SUGAR) continue;

            // Drop it instead of destroying it.
            // Order matters: dropItem() gives the ItemEntity the EXACT stack instance
            // (vanilla spawnAtLocation does not copy), so we hand it its own copy first
            // and only then empty the inventory slot - otherwise the dropped sugar
            // would be zeroed out with the slot.
            player.dropItem(item.copy());
            inv.setSlot(slot, null);

            // One message per scan instead of one per sugar stack.
            if (!warned) {
                player.message("§cYou cannot carry sugar while driving.");
                warned = true;
            }
        }
    }
}
