/**
 * HUDhint - ForgeScript (global script) version - ONE-SHOT delivery
 *
 * Where to put it:
 *   In-game: Scripter/Wand -> Global Scripts -> "Forge" -> "+" tab -> paste this -> Enabled: Yes
 *
 * The overlay is sent ONCE per player session, not every 20 ticks.
 * Why that's safe: the client keeps overlays in OverlayController's map and only
 * removes them on PacketOverlayHide / PacketHideAllOverlays. Nothing in this
 * pack hides overlay id 2 (the team scripts only hide id 1, OVERLAY_HUD), and
 * there is no auto-clear on death, respawn, dimension change or GUI open.
 *
 * It re-sends automatically when:
 *   - a player joins / rejoins (tracked by UUID, pruned on logout)
 *   - the forge scripts are (re)loaded  -> init() clears the cache
 * Set RESEND_EVERY above 0 if you want a periodic safety-net refresh instead.
 *
 * Overlay id 2 (id 1 is OVERLAY_HUD used by the team/bomb scripts).
 */

var OVERLAY_HINT = 2
var HINT_TEXT    = "\u00a7b.menu\u00a7f to open menu"
var HINT_X       = -157
var HINT_Y       = 83

// Re-send interval in ForgeScript tick calls (~1 second each).
// 0 = send once per player session (cheapest, no steady-state packets).
// 30 = refresh about every 30s as a safety net.
var RESEND_EVERY = 0

var sent = {}     // player UUID -> tick number when the hint was last sent
var tickCount = 0

// Runs once each time the forge scripts (re)load, before the first tick.
function init(event) {
    sent = {}
    tickCount = 0
}

function tick(event) {
    tickCount++

    // Any world works - getAllPlayers() reads the server player list, so it
    // covers players in the Nether/End too.
    var players = event.API.getIWorld("minecraft:overworld").getAllPlayers()
    var online = {}

    for (var i = 0; i < players.length; i++) {
        var player = players[i]
        if (player == null) continue

        var id = player.getUUID()
        online[id] = true

        var last = sent[id]
        if (last !== undefined) {
            if (RESEND_EVERY <= 0 || tickCount - last < RESEND_EVERY) continue
        }

        var overlay = event.API.createOverlay(OVERLAY_HINT)
        overlay.addLabel(1, HINT_TEXT, HINT_X, HINT_Y)
        player.showOverlay(overlay)
        sent[id] = tickCount
    }

    // Forget players who logged off, so a rejoin gets the hint again.
    for (var key in sent) {
        if (!online[key]) delete sent[key]
    }
}
