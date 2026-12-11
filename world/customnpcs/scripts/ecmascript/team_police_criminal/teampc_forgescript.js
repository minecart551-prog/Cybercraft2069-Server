/**
 * teampc_forgescript.js
 *
 * ForgeScript (global) version of the periodic/global Police-vs-Criminal
 * game logic from teampc_player.js.
 *
 * INSTALL
 *   In-game: Scripter/Wand -> Global Scripts -> "Forge" -> "+" tab ->
 *   paste this whole file -> Enabled: Yes -> Language: ECMAScript.
 *
 * KEEP UNCHANGED
 *   teampc_lobby.js and teampc_bomb.js Scripted Blocks, with the original
 *   teampc_config.js loaded first. Their interact/customGui handlers and
 *   block timers still own joining, planting, defusing GUI clicks, etc.
 *
 * REPLACE THE OLD PERIODIC PLAYER LOGIC
 *   Do not leave teampc_player.js init/timer/tick active alongside this
 *   file. menu.js still calls openTeamPCGui(event), so use the companion
 *   teampc_player_gui_stub.js for that one GUI function if your player
 *   script stack currently includes teampc_player.js for it.
 *
 * WHY THE CONFIG IS INCLUDED
 *   A pasted ForgeScript tab is standalone unless you also add files to its
 *   ScriptList. To make this a true paste-and-go file, the shared config
 *   helpers/constants from teampc_config.js are included below (with small
 *   Forge adaptations). The original config remains in use by the blocks.
 *   Both copies use the same world storeddata key: "teampc".
 *
 * Events used here: init(event), tick(event). ForgeScript tick fires about
 * once every 20 server ticks (~1 second), once for the whole server.
 */

var SYS = Java.type("java.lang.System")

// ============================================================================
// COIN CURRENCY
// ============================================================================
var COIN_STONE      = "coins:stone_coin"
var COIN_COAL       = "coins:coal_coin"
var COIN_EMERALD    = "coins:emerald_coin"
var STONE_TO_COAL   = 100
var COAL_TO_EMERALD = 100

// ============================================================================
// LOBBY SPAWN
// ============================================================================
var LOBBY_SPAWN = { x: 2464, y: 47, z: 853 } 

// ============================================================================
// BOMB ITEM
// ============================================================================
var BOMB_ITEM_ID = "minecraft:tnt"

// ============================================================================
// GAME TIMERS (in seconds)
// ============================================================================
var BOMB_TIMER_SECONDS     = 360
var DEFUSE_TIME_WITH_KIT   = 5
var DEFUSE_TIME_NO_KIT     = 10
var ROUND_END_DELAY        = 5
var BOMB_REFRESH_MINUTES   = 6  // How often bomb refreshes (clears and re-enables pickup)
var MINECRAFT_DAY_MS       = 24000 * 50  // 1 Minecraft day = 24000 ticks * 50ms/tick = 20 real minutes
var DAILY_CONTRIBUTION     = 100  // cents added per Minecraft day ($1.00)

// ============================================================================
// FUND MINIMUM
// ============================================================================
var MIN_FUND_AMOUNT = 100  // in cents: $1.00 default

// ============================================================================
// RESPAWN POINT — Set via command on team join
// ============================================================================
var POLICE_RESPAWN   = { x: 2374, y: 43, z: 951 }
var CRIMINAL_RESPAWN = { x: 2498, y: 42, z: 903 }

// ============================================================================
// TEAM CONSTANTS
// ============================================================================
var TEAM_NONE     = 0
var TEAM_POLICE   = 1
var TEAM_CRIMINAL = 2

var PHASE_IDLE         = "idle"
var PHASE_ACTIVE       = "active"
var PHASE_BOMB_PLANTED = "bomb_planted"
var PHASE_ROUND_END    = "round_end"

// ============================================================================
// GUI IDs
// ============================================================================
var GUI_LOBBY   = 7600
var GUI_TEAMPC  = 7601
var GUI_BOMB    = 7602
var GUI_FUND    = 7603
var OVERLAY_HUD = 1

var openPlayers = {}

// ForgeScript-only runtime state (the block scripts keep using their own
// copy of teampc_config.js; both copies share the same world storeddata).
var forgeWorld = null
var forgeAPI = null
var forgeTickCount = 0
var knownOnlinePlayers = {}
var hudVisible = {}
var hudSignatures = {}

// ============================================================================
// GAME STATE
// ============================================================================
// game = {
//     phase, policeFund, criminalFund, bombPlanted,
//     bombSiteWorld, bombSiteX, bombSiteY, bombSiteZ,
//     bombPlantTime, defusingPlayers, players,
//     bombRefreshTime,        // timestamp of last bomb refresh
//     activeStartTime,         // when PHASE_ACTIVE started
// }

function getGameWorld() {
    if (forgeWorld) return forgeWorld
    var uuids = Object.keys(openPlayers)
    for (var i = 0; i < uuids.length; i++) {
        var entry = openPlayers[uuids[i]]
        if (entry && entry.player) return entry.player.getWorld()
    }
    return null
}

function getGame() {
    var world = getGameWorld()
    if (!world) return null
    var sd = world.getStoreddata()
    if (!sd.has("teampc")) {
        sd.put("teampc", JSON.stringify({
            phase: PHASE_IDLE, policeFund: 0, criminalFund: 0,
            bombPlanted: false, bombSiteWorld: "", bombSiteX: 0, bombSiteY: 0, bombSiteZ: 0,
            bombPlantTime: 0, defusingPlayers: "[]", players: "[]",
            bombRefreshTime: 0, activeStartTime: 0,
            balances: "{}",     // offline winnings: { uuid: amount }
            playerNames: "{}", // last known names: { uuid: name }
            optedOutPlayers: "[]", // players who left and don't want auto-assign until round end
        }))
    }
    try { return JSON.parse(sd.get("teampc")) } catch(e) { return null }
}

function saveGame(g) {
    var world = getGameWorld()
    if (!world) return
    world.getStoreddata().put("teampc", JSON.stringify(g))
}

// ============================================================================
// BALANCES (offline winnings) and player name registry
// ============================================================================
function getBalances(g) {
    if (!g) return {}
    if (!g.balances) return {}
    try { return JSON.parse(g.balances) } catch(e) { return {} }
}

function setBalances(g, obj) {
    g.balances = JSON.stringify(obj || {})
}

function addBalance(g, uuid, amount) {
    if (!g || amount <= 0) return
    var b = getBalances(g)
    b[uuid] = (b[uuid] || 0) + amount
    setBalances(g, b)
    saveGame(g)
}

function getPlayerBalance(g, uuid) {
    if (!g) return 0
    var b = getBalances(g)
    return b[uuid] || 0
}

function clearBalance(g, uuid) {
    if (!g) return 0
    var b = getBalances(g)
    var v = b[uuid] || 0
    if (v > 0) { delete b[uuid]; setBalances(g, b); saveGame(g) }
    return v
}

function getPlayerNames(g) {
    if (!g || !g.playerNames) return {}
    try { return JSON.parse(g.playerNames) } catch(e) { return {} }
}

function setPlayerName(g, uuid, name) {
    if (!g) return
    var n = getPlayerNames(g)
    n[uuid] = name
    g.playerNames = JSON.stringify(n)
}

function getPlayers(g) {
    if (!g || !g.players) return []
    try { return JSON.parse(g.players) } catch(e) { return [] }
}

function setPlayers(g, arr) {
    g.players = JSON.stringify(arr)
}

function getDefusing(g) {
    if (!g || !g.defusingPlayers) return []
    try { return JSON.parse(g.defusingPlayers) } catch(e) { return [] }
}

function setDefusing(g, arr) {
    g.defusingPlayers = JSON.stringify(arr)
}

function getMyPlayer(uuid) {
    var g = getGame()
    if (!g) return null
    var players = getPlayers(g)
    var idx = -1
    for (var i = 0; i < players.length; i++)
        if (players[i].uuid === uuid) { idx = i; break }
    if (idx < 0) return null
    return { player: players[idx], index: idx, game: g, players: players }
}

function saveMyPlayer(mp) {
    if (!mp) return
    mp.players[mp.index] = mp.player
    setPlayers(mp.game, mp.players)
    saveGame(mp.game)
}

// ============================================================================
// ONLINE PLAYER CHECK
// ============================================================================
/** Get the set of UUIDs of players currently online in the world */
function getOnlinePlayerUUIDs() {
    var world = getGameWorld()
    var online = {}
    if (world) {
        try {
            var allPlayers = world.getAllPlayers()
            for (var i = 0; i < allPlayers.length; i++) {
                try { online[allPlayers[i].getUUID()] = true } catch(e) {}
            }
        } catch(e) {}
    }
    return online
}

/** Returns true if the given UUID is currently online */
function isPlayerOnline(uuid) {
    var online = getOnlinePlayerUUIDs()
    return online[uuid] === true
}

/** Get count of ONLINE police/criminal team members */
function countOnlineTeam(team) {
    var g = getGame(); if (!g) return 0
    var players = getPlayers(g)
    var online = getOnlinePlayerUUIDs()
    var count = 0
    for (var i = 0; i < players.length; i++) {
        if (players[i].team === team && online[players[i].uuid]) count++
    }
    return count
}

// ============================================================================
// BOMB REFRESH
// ============================================================================
function getBombRefreshRemaining(g) {
    if (!g || g.bombRefreshTime <= 0) return 0  // 0 = already available
    var elapsed = Math.floor((SYS.currentTimeMillis() - g.bombRefreshTime) / 1000)
    return Math.max(0, (BOMB_REFRESH_MINUTES * 60) - elapsed)
}

function checkBombRefresh() {
    var g = getGame()
    if (!g) return false
    return getBombRefreshRemaining(g) <= 0
}

function doBombRefresh() {
    var g = getGame()
    if (!g) return
    // Mark bomb as ready (sentinel -1). The lobby block sets a fresh timestamp when it gives the bomb.
    g.bombRefreshTime = -1
    g.bombAvailableAtLobby = false
    var players = getPlayers(g)
    // Remove bomb items from ALL criminal players in the game
    var world = getGameWorld()
    if (world) {
        try {
            for (var i = 0; i < players.length; i++) {
                if (players[i].team === TEAM_CRIMINAL) {
                    // Get the actual player/entity object by UUID
                    var entry = openPlayers[players[i].uuid]
                    var ap = entry && entry.player ? entry.player : world.getEntity(players[i].uuid)
                    if (ap && ap.getInventory) {
                        try {
                            var inv = ap.getInventory()
                            for (var si = 0; si < inv.getSize(); si++) {
                                var stack = inv.getSlot(si)
                                if (stack && !stack.isEmpty() && stack.getName() === BOMB_ITEM_ID) {
                                    inv.setSlot(si, null)
                                }
                            }
                            ap.updatePlayerInventory()
                        } catch(e) {}
                    }
                }
            }
        } catch(e) {}
    }
    setPlayers(g, players)
    saveGame(g)
    teamBroadcast("\u00a7c[Bomb Refresh] Return to lobby to get bomb!", g, players)
}

// ============================================================================
// PLAYER MANAGEMENT
// ============================================================================
function removePlayerFromGame(uuid) {
    var g = getGame()
    if (!g) return
    var players = getPlayers(g)
    var idx = -1
    for (var i = 0; i < players.length; i++)
        if (players[i].uuid === uuid) { idx = i; break }
    if (idx < 0) return

    var entry = openPlayers[uuid]
    if (entry && entry.player) {   
        entry.player.message("\u00a77You left the game.")
        try { entry.player.hideOverlay(OVERLAY_HUD) } catch(e) {}
    }

    players.splice(idx, 1)
    setPlayers(g, players)
    saveGame(g)
}

// ============================================================================
// BROADCAST — Send message only to players in the game (both teams)
// Uses world.getAllPlayers() to reach all players, then filters by game membership
// ============================================================================
function teamBroadcast(msg, knownGame, knownPlayers) {
    var g = knownGame || getGame()
    if (!g) return
    var players = knownPlayers || getPlayers(g)
    var world = getGameWorld()
    if (world) {
        try {
            var allPlayers = world.getAllPlayers()
            for (var pi = 0; pi < allPlayers.length; pi++) {
                var ap = allPlayers[pi]
                var auuid = ap.getUUID()
                // Check if this player is in the game (on any team)
                for (var i = 0; i < players.length; i++) {
                    if (players[i].uuid === auuid) {
                        ap.message(msg)
                        break
                    }
                }
            }
        } catch(e) {}
    }
}

// Send a message only to POLICE team members in the game
function policeBroadcast(msg, knownGame, knownPlayers) {
    var g = knownGame || getGame()
    if (!g) return
    var players = knownPlayers || getPlayers(g)
    var world = getGameWorld()
    if (world) {
        try {
            var allPlayers = world.getAllPlayers()
            for (var pi = 0; pi < allPlayers.length; pi++) {
                var ap = allPlayers[pi]
                var auuid = ap.getUUID()
                // Check if this player is on the police team
                for (var i = 0; i < players.length; i++) {
                    if (players[i].uuid === auuid && players[i].team === TEAM_POLICE) {
                        ap.message(msg)
                        break
                    }
                }
            }
        } catch(e) {}
    }
}


// ============================================================================
// COIN HELPERS
// ============================================================================
function countCoins(player) {
    var total = 0
    var inv = player.getInventory()
    for (var i = 0; i < inv.getSize(); i++) {
        var s = inv.getSlot(i)
        if (s && !s.isEmpty()) {
            var n = s.getName()
            if      (n === COIN_STONE)   total += s.getStackSize()
            else if (n === COIN_COAL)    total += s.getStackSize() * STONE_TO_COAL
            else if (n === COIN_EMERALD) total += s.getStackSize() * STONE_TO_COAL * COAL_TO_EMERALD
        }
    }
    return total
}

function removeCoins(player, amount) {
    var rem = amount
    var inv = player.getInventory()
    var world = player.getWorld()
    for (var i = 0; i < inv.getSize() && rem > 0; i++) {
        var s = inv.getSlot(i)
        if (s && !s.isEmpty() && s.getName() === COIN_STONE) {
            var qty = s.getStackSize()
            if (qty <= rem) { inv.setSlot(i, null); rem -= qty }
            else { s.setStackSize(qty - rem); rem = 0 }
        }
    }
    for (var i = 0; i < inv.getSize() && rem > 0; i++) {
        var s = inv.getSlot(i)
        if (s && !s.isEmpty() && s.getName() === COIN_COAL) {
            var qty = s.getStackSize()
            var val = qty * STONE_TO_COAL
            if (val <= rem) { inv.setSlot(i, null); rem -= val }
            else {
                var need = Math.ceil(rem / STONE_TO_COAL)
                var over = need * STONE_TO_COAL - rem
                s.setStackSize(qty - need); rem = 0
                if (over > 0) player.giveItem(world.createItem(COIN_STONE, over))
            }
        }
    }
    for (var i = 0; i < inv.getSize() && rem > 0; i++) {
        var s = inv.getSlot(i)
        if (s && !s.isEmpty() && s.getName() === COIN_EMERALD) {
            var qty = s.getStackSize()
            var unit = STONE_TO_COAL * COAL_TO_EMERALD
            var val = qty * unit
            if (val <= rem) { inv.setSlot(i, null); rem -= val }
            else {
                var need = Math.ceil(rem / unit)
                var over = need * unit - rem
                s.setStackSize(qty - need); rem = 0
                var gc = Math.floor(over / STONE_TO_COAL)
                var gs = over % STONE_TO_COAL
                if (gc > 0) player.giveItem(world.createItem(COIN_COAL, gc))
                if (gs > 0) player.giveItem(world.createItem(COIN_STONE, gs))
            }
        }
    }
    player.updatePlayerInventory()
    return rem <= 0
}

function giveCoins(player, amount) {
    var rem = amount
    if (rem <= 0) return
    var world = player.getWorld()
    var unit = STONE_TO_COAL * COAL_TO_EMERALD
    if (rem >= unit) {
        var em = Math.floor(rem / unit)
        while (em > 0) { var g = Math.min(em, 64); player.giveItem(world.createItem(COIN_EMERALD, g)); em -= g }
        rem %= unit
    }
    if (rem >= STONE_TO_COAL) {
        var co = Math.floor(rem / STONE_TO_COAL)
        while (co > 0) { var g = Math.min(co, 64); player.giveItem(world.createItem(COIN_COAL, g)); co -= g }
        rem %= STONE_TO_COAL
    }
    while (rem > 0) {
        var g = Math.min(rem, 64)
        player.giveItem(world.createItem(COIN_STONE, g))
        rem -= g
    }
    player.updatePlayerInventory()
}

function clearInventory(player) {
    var inv = player.getInventory()
    for (var i = 0; i < inv.getSize(); i++) {
        try { inv.setSlot(i, null) } catch(e) {}
    }
    try { player.getInventory().setArmorSlot(0, null) } catch(e) {}
    try { player.getInventory().setArmorSlot(1, null) } catch(e) {}
    try { player.getInventory().setArmorSlot(2, null) } catch(e) {}
    try { player.getInventory().setArmorSlot(3, null) } catch(e) {}
    player.updatePlayerInventory()
}

// ============================================================================
// DAILY CONTRIBUTION TICK
// ============================================================================
// ForgeScript calls this periodically from the one global tick. Checks if a full Minecraft day has elapsed
// since the player's lastDayTick and, if so, adds DAILY_CONTRIBUTION to their
// contribution and their team's fund. Returns true if contribution was awarded.
function tickDailyContribution(player, g, knownPlayers) {
    if (!g || !player) return false
    var uuid = player.getUUID()
    var players = knownPlayers || getPlayers(g)
    var pIdx = -1
    for (var i = 0; i < players.length; i++) if (players[i].uuid === uuid) { pIdx = i; break }
    if (pIdx < 0) return false  // not in game
    var p = players[pIdx]
    if (!p.lastDayTick || p.lastDayTick <= 0) return false  // no timer set yet
    var now = SYS.currentTimeMillis()
    if (now - p.lastDayTick < MINECRAFT_DAY_MS) return false  // day not over yet
    // Award contribution
    p.contributed += DAILY_CONTRIBUTION
    p.lastDayTick = now  // reset for next day
    if (p.team === TEAM_POLICE) g.policeFund += DAILY_CONTRIBUTION
    else if (p.team === TEAM_CRIMINAL) g.criminalFund += DAILY_CONTRIBUTION
    setPlayers(g, players)
    saveGame(g)
    player.message("\u00a7a[Team] Rewarded " + DAILY_CONTRIBUTION + "\u00a2 to your team contribution. \u00a77(Total: " + fmt(p.contributed) + ")")
    return true
}

function fmt(amount) {
    if (amount < STONE_TO_COAL) return "\u00a7e" + amount + "\u00a2"
    var dollars = Math.floor(amount / STONE_TO_COAL)
    var cents = amount % STONE_TO_COAL
    if (cents === 0) return "\u00a7e$" + dollars + ".00"
    if (cents < 10) return "\u00a7e$" + dollars + ".0" + cents
    return "\u00a7e$" + dollars + "." + cents
}

function teamName(team) {
    if (team === TEAM_POLICE) return "\u00a7bPolice"
    if (team === TEAM_CRIMINAL) return "\u00a7cCriminal"
    return "\u00a77Spectator"
}

function teamColor(team) {
    if (team === TEAM_POLICE) return "\u00a7b"
    if (team === TEAM_CRIMINAL) return "\u00a7c"
    return "\u00a77"
}

function countTeam(team) {
    var g = getGame()
    if (!g) return 0
    var players = getPlayers(g)
    var count = 0
    for (var i = 0; i < players.length; i++)
        if (players[i].team === team) count++
    return count
}

function playerMsg(uuid, msg) {
    var entry = openPlayers[uuid]
    if (entry && entry.player) entry.player.message(msg)
}

function getGameFromEvent(event) {
    if (event && event.player) {
        var world = event.player.getWorld()
        var sd = world.getStoreddata()
        if (!sd.has("teampc")) {
            sd.put("teampc", JSON.stringify({
                phase: PHASE_IDLE, policeFund: 0, criminalFund: 0,
                bombPlanted: false, bombSiteWorld: "", bombSiteX: 0, bombSiteY: 0, bombSiteZ: 0,
                bombPlantTime: 0, defusingPlayers: "[]", players: "[]",
                bombRefreshTime: 0, activeStartTime: 0,
                balances: "{}", playerNames: "{}", optedOutPlayers: "[]",
            }))
        }
        return sd
    }
    return null
}

// ============================================================================
// OPTED-OUT PLAYER MANAGEMENT (for auto-assign)
// ============================================================================
function getOptedOutPlayers(g) {
    if (!g || !g.optedOutPlayers) return []
    try { return JSON.parse(g.optedOutPlayers) } catch(e) { return [] }
}

function setOptedOutPlayers(g, arr) {
    g.optedOutPlayers = JSON.stringify(arr || [])
}

function isPlayerOptedOut(g, uuid) {
    if (!g) return false
    var opted = getOptedOutPlayers(g)
    return opted.indexOf(uuid) >= 0
}

function setPlayerOptedOut(g, uuid) {
    if (!g) return
    var opted = getOptedOutPlayers(g)
    if (opted.indexOf(uuid) < 0) {
        opted.push(uuid)
        setOptedOutPlayers(g, opted)
        saveGame(g)
    }
}

function clearAllOptedOut(g) {
    if (!g) return
    setOptedOutPlayers(g, [])
    saveGame(g)
}

// ============================================================================
// FORGESCRIPT GLOBAL GAME LOGIC
// ============================================================================
// This replaces the periodic/global parts of teampc_player.js:
//   * old per-player init() + 1000-tick daily timer
//   * old per-player 5-tick timer that rebuilt game state + HUD overlay
//   * old per-player 10-tick tick that checked explosion/defusal
//
// ForgeScript tick(event) runs once every ~20 server ticks for the whole
// server. This file loads the shared "teampc" game object once per global
// tick and reuses it for bomb enforcement, daily contributions, bomb
// refresh, planted-bomb resolution, and HUD updates.
//
// The bomb/lobby Scripted Blocks are intentionally unchanged: they keep
// their interact/CustomGui timers and buttons, and keep using the original
// teampc_config.js. Both engines read/write the same world storeddata key.

var DAILY_CHECK_EVERY_FORGE_TICKS = 50 // ~50 seconds; old timer was 1000 game ticks

function forgeLogError(where, err) {
    try { log("[teampc ForgeScript] " + where + " failed: " + err) } catch (e) {}
}

function refreshForgeOnlinePlayers(event) {
    if (event && event.API) forgeAPI = event.API
    if (!forgeAPI) return []

    forgeWorld = forgeAPI.getIWorld("minecraft:overworld")
    if (!forgeWorld) return []

    var allPlayers = forgeWorld.getAllPlayers()
    var online = {}

    for (var i = 0; i < allPlayers.length; i++) {
        var player = allPlayers[i]
        if (!player) continue
        var uuid = player.getUUID()
        if (!uuid) continue
        online[uuid] = true
        openPlayers[uuid] = { player: player, API: forgeAPI }
    }

    var oldKeys = Object.keys(openPlayers)
    for (var k = 0; k < oldKeys.length; k++) {
        if (!online[oldKeys[k]]) delete openPlayers[oldKeys[k]]
    }

    return allPlayers
}

function findGamePlayerIndex(players, uuid) {
    if (!players) return -1
    for (var i = 0; i < players.length; i++) {
        if (players[i] && players[i].uuid === uuid) return i
    }
    return -1
}

function removeBombIfNotCriminal(player, knownGame, knownPlayers) {
    if (!player) return
    try {
        var g = knownGame || getGame()
        if (!g) return

        var players = knownPlayers || getPlayers(g)
        var idx = findGamePlayerIndex(players, player.getUUID())
        if (idx < 0) return
        if (players[idx].team === TEAM_CRIMINAL) return

        var inv = player.getInventory()
        if (!inv) return

        var removed = false
        for (var si = 0; si < inv.getSize(); si++) {
            var stack = inv.getSlot(si)
            if (stack && !stack.isEmpty() && stack.getName() === BOMB_ITEM_ID) {
                inv.setSlot(si, null)
                removed = true
            }
        }
        if (removed) player.updatePlayerInventory()
    } catch (e) {
        forgeLogError("removeBombIfNotCriminal", e)
    }
}

function handleDailyContributions(game, players) {
    if (!game || !players) return
    for (var i = 0; i < players.length; i++) {
        var entry = openPlayers[players[i].uuid]
        if (entry && entry.player) tickDailyContribution(entry.player, game, players)
    }
}

function handleBombRefreshIfDue(game) {
    if (!game || game.phase !== PHASE_ACTIVE) return game
    if (!(game.bombRefreshTime > 0)) return game
    if (getBombRefreshRemaining(game) > 0) return game

    // doBombRefresh() reloads, strips bombs from criminals, saves, and broadcasts.
    doBombRefresh()

    var fresh = getGame()
    return fresh || game
}

function handleBombPlanted(game, players, nowMs) {
    if (!game || game.phase !== PHASE_BOMB_PLANTED) return false

    var elapsed = (nowMs - game.bombPlantTime) / 1000
    if (BOMB_TIMER_SECONDS - Math.floor(elapsed) <= 0) {
        teamBroadcast("\u00a7c\u00a7lBOMB EXPLODED! Criminals win!", game, players)

        try {
            var uuids = Object.keys(openPlayers)
            for (var u = 0; u < uuids.length; u++) {
                var soundEntry = openPlayers[uuids[u]]
                if (soundEntry && soundEntry.player) {
                    soundEntry.player.playSound("minecraft:entity.generic.explode", 1.0, 1.0)
                }
            }
        } catch (e) {
            forgeLogError("explosion sound", e)
        }

        endBombTeamRound(TEAM_CRIMINAL, "Bomb detonated!", game, players)
        return true
    }

    var defusing = getDefusing(game)
    var defusingChanged = false

    // Cancel defuses whose bomb GUI was closed. Reverse order makes splice safe.
    for (var di = defusing.length - 1; di >= 0; di--) {
        var cancelled = defusing[di]
        if (cancelled && cancelled.guiOpen === false) {
            defusing.splice(di, 1)
            defusingChanged = true
            policeBroadcast("\u00a77\u00a7l[Defuse] " + (cancelled.name || "Police") + " cancelled defusing!", game, players)
        }
    }
    if (defusingChanged) {
        setDefusing(game, defusing)
        saveGame(game)
    }

    // Check for completion.
    for (var ci = defusing.length - 1; ci >= 0; ci--) {
        var def = defusing[ci]
        if (!def) continue

        if (nowMs - def.startTime >= def.defuseTime) {
            var entry = openPlayers[def.uuid]
            var defuserName = entry && entry.player ? entry.player.getName() : (def.name || "Police")

            if (entry && entry.player) {
                entry.player.message("\u00a7a\u00a7lBOMB DEFUSED!")
                entry.player.playSound("minecraft:block.note_block.chime", 1.0, 1.0)
                try { entry.player.closeGui() } catch (e) {}
            }

            game.bombPlanted = false
            defusing = []
            teamBroadcast("\u00a7a\u00a7l[BOMB] " + defuserName + " defused the bomb!", game, players)
            setDefusing(game, defusing)
            saveGame(game)
            endBombTeamRound(TEAM_POLICE, "Bomb defused", game, players)
            return true
        }
    }

    return false
}

function hideForgeHud(player) {
    if (!player) return

    var uuid = player.getUUID()
    if (!uuid) return
    if (hudVisible[uuid] === false) return

    try { player.hideOverlay(OVERLAY_HUD) } catch (e) {}

    hudVisible[uuid] = false
    delete hudSignatures[uuid]
}

function updateForgeHud(api, player, gamePlayer, game, hudContext) {
    var uuid = player.getUUID()
    if (!uuid) return

    var teamStr = gamePlayer.team === TEAM_POLICE ? "\u00a7bPolice" : (gamePlayer.team === TEAM_CRIMINAL ? "\u00a7cCriminal" : "\u00a77Spectator")
    var timerStr = ""
    var phaseMsg = ""
    var defuseLabel = ""

    if (game.phase === PHASE_ACTIVE) {
        if (gamePlayer.team === TEAM_CRIMINAL) {
            if (hudContext.bombReady) {
                phaseMsg = "\u00a7cGet bomb at 2498, 42, 903"
            } else if (hudContext.bombDeadline >= 0) {
                phaseMsg = "\u00a7cPlant bomb! \u00a7e(refresh: " + hudContext.bombDeadline + "s)"
            } else {
                phaseMsg = "\u00a7cPlant the bomb!"
            }
        } else if (gamePlayer.team === TEAM_POLICE) {
            phaseMsg = ""
        } else {
            phaseMsg = "\u00a77Game in progress"
        }
    } else if (game.phase === PHASE_BOMB_PLANTED) {
        timerStr = "\u00a7c\u00a7lBOMB: " + hudContext.plantedRemaining + "s"
        phaseMsg = "\u00a77Site: \u00a7e" + game.bombSiteX + ", " + game.bombSiteY + ", " + game.bombSiteZ

        if (gamePlayer.team === TEAM_POLICE && hudContext.firstDefuser) {
            var dInfo = hudContext.firstDefuser
            var dElapsed = (hudContext.nowMs - dInfo.startTime) / 1000
            var dRemaining = Math.max(0, Math.ceil((dInfo.defuseTime / 1000) - dElapsed))
            defuseLabel = "\u00a7a\u00a7l" + dInfo.name + " \u00a77defusing: \u00a7e" + dRemaining + "s left"
        }
    } else if (game.phase === PHASE_ROUND_END) {
        timerStr = "\u00a77Round Over"
        phaseMsg = "\u00a77Joining locked till reset"
    }

    var signature = teamStr + "|" + timerStr + "|" + phaseMsg + "|" + defuseLabel
    if (hudVisible[uuid] && hudSignatures[uuid] === signature) return

    var overlay = api.createOverlay(OVERLAY_HUD)
    overlay.addLabel(1, teamStr, -159, -25)
    overlay.addLabel(2, timerStr, -159, -15)
    overlay.addLabel(5, phaseMsg, -159, -5)
    overlay.addLabel(7, "", -159, 5)
    if (defuseLabel) overlay.addLabel(20, defuseLabel, -157, 20)

    player.showOverlay(overlay)
    hudVisible[uuid] = true
    hudSignatures[uuid] = signature
}

function endBombTeamRound(winner, reason, knownGame, knownPlayers) {
    var g = knownGame || getGame()
    if (!g) return false

    var players = knownPlayers || getPlayers(g)
    var winnerName = winner === TEAM_POLICE ? "\u00a7bPolice" : "\u00a7cCriminals"
    var loserFund = winner === TEAM_POLICE ? g.criminalFund : g.policeFund

    g.phase = PHASE_ROUND_END
    g.roundStartTime = SYS.currentTimeMillis()

    teamBroadcast("\u00a76\u00a7l" + winnerName + " \u00a76win! (" + reason + "\u00a76)", g, players)
    teamBroadcast("\u00a77Winner takes \u00a7e" + fmt(loserFund) + " \u00a77from the losing team!", g, players)
    teamBroadcast("\u00a7eAll players removed from teams. Rejoin via .teampc or lobby block!", g, players)

    var totalContributed = 0
    for (var i = 0; i < players.length; i++) {
        if (players[i].team === winner) totalContributed += players[i].contributed
    }

    var onlinePlayerMap = {}
    var onlineUuids = Object.keys(openPlayers)
    for (var u = 0; u < onlineUuids.length; u++) {
        var onlineEntry = openPlayers[onlineUuids[u]]
        if (onlineEntry && onlineEntry.player) onlinePlayerMap[onlineUuids[u]] = onlineEntry.player
    }

    for (var pi = 0; pi < players.length; pi++) {
        var p = players[pi]
        if (p.team !== winner) continue

        var pct = totalContributed > 0 ? p.contributed / totalContributed : 0
        var reward = Math.floor(loserFund * pct) + p.contributed
        var onlinePlayer = onlinePlayerMap[p.uuid]

        if (onlinePlayer) {
            giveCoins(onlinePlayer, reward)
            onlinePlayer.message("\u00a7a+ " + fmt(reward) + " (win payout: " + Math.round(pct * 100) + "% share + your contribution)")
        } else {
            addBalance(g, p.uuid, reward)
        }
    }

    saveGame(g)

    g.phase = PHASE_IDLE
    g.policeFund = 0
    g.criminalFund = 0
    g.bombPlanted = false
    g.bombSiteWorld = ""
    g.bombSiteX = 0
    g.bombSiteY = 0
    g.bombSiteZ = 0
    g.bombPlantTime = 0
    setDefusing(g, [])
    setPlayers(g, [])
    g.bombAvailableAtLobby = false
    g.bombRefreshTime = 0
    g.activeStartTime = 0
    clearAllOptedOut(g)
    saveGame(g)
    return true
}

function init(event) {
    forgeTickCount = 0
    forgeAPI = event && event.API ? event.API : null
    forgeWorld = null
    knownOnlinePlayers = {}
    hudVisible = {}
    hudSignatures = {}
    openPlayers = {}

    try { refreshForgeOnlinePlayers(event) } catch (e) { forgeLogError("init", e) }
}

function tick(event) {
    try {
        forgeTickCount++

        var allPlayers = refreshForgeOnlinePlayers(event)
        if (!allPlayers || allPlayers.length === 0) {
            knownOnlinePlayers = {}
            hudVisible = {}
            hudSignatures = {}
            return
        }

        var api = forgeAPI || (event ? event.API : null)
        if (!api) return

        var onlineNow = {}
        var newlyOnline = []
        for (var i = 0; i < allPlayers.length; i++) {
            var onlinePlayer = allPlayers[i]
            if (!onlinePlayer) continue
            var onlineUuid = onlinePlayer.getUUID()
            if (!onlineUuid) continue
            onlineNow[onlineUuid] = true
            if (!knownOnlinePlayers[onlineUuid]) newlyOnline.push(onlinePlayer)
        }
        knownOnlinePlayers = onlineNow

        var visibleKeys = Object.keys(hudVisible)
        for (var v = 0; v < visibleKeys.length; v++) {
            if (!onlineNow[visibleKeys[v]]) delete hudVisible[visibleKeys[v]]
        }
        var signatureKeys = Object.keys(hudSignatures)
        for (var s = 0; s < signatureKeys.length; s++) {
            if (!onlineNow[signatureKeys[s]]) delete hudSignatures[signatureKeys[s]]
        }

        var g = getGame()
        if (!g) {
            for (var n = 0; n < allPlayers.length; n++) hideForgeHud(allPlayers[n])
            return
        }

        var players = getPlayers(g)
        var nowMs = SYS.currentTimeMillis()

        for (var b = 0; b < newlyOnline.length; b++) {
            removeBombIfNotCriminal(newlyOnline[b], g, players)
        }

        if (forgeTickCount % DAILY_CHECK_EVERY_FORGE_TICKS === 0) {
            handleDailyContributions(g, players)
        }

        var refreshedGame = handleBombRefreshIfDue(g)
        if (refreshedGame && refreshedGame !== g) {
            g = refreshedGame
            players = getPlayers(g)
            nowMs = SYS.currentTimeMillis()
        }

        if (handleBombPlanted(g, players, nowMs)) return

        var gameByUuid = {}
        for (var gi = 0; gi < players.length; gi++) {
            if (players[gi] && players[gi].uuid) gameByUuid[players[gi].uuid] = players[gi]
        }

        var bombDeadline = -1
        if (g.phase === PHASE_ACTIVE) {
            var rt = g.bombRefreshTime
            if (rt > 0) {
                var elapsedRefresh = Math.floor((nowMs - rt) / 1000)
                bombDeadline = Math.max(0, BOMB_REFRESH_MINUTES * 60 - elapsedRefresh)
            } else if (rt === -1) {
                bombDeadline = 0
            }
        }

        var firstDefuser = null
        if (g.phase === PHASE_BOMB_PLANTED) {
            var defusingNow = getDefusing(g)
            if (defusingNow.length > 0) firstDefuser = defusingNow[0]
        }

        var hudContext = {
            nowMs: nowMs,
            bombReady: !!g.bombAvailableAtLobby || getBombRefreshRemaining(g) <= 0,
            bombDeadline: bombDeadline,
            plantedRemaining: g.phase === PHASE_BOMB_PLANTED ? Math.max(0, BOMB_TIMER_SECONDS - Math.floor((nowMs - g.bombPlantTime) / 1000)) : 0,
            firstDefuser: firstDefuser
        }

        for (var pi = 0; pi < allPlayers.length; pi++) {
            var player = allPlayers[pi]
            if (!player) continue

            var uuid = player.getUUID()
            if (!uuid) continue

            var gamePlayer = gameByUuid[uuid]
            if (!gamePlayer) hideForgeHud(player)
            else updateForgeHud(api, player, gamePlayer, g, hudContext)
        }
    } catch (e) {
        forgeLogError("tick", e)
    }
}
