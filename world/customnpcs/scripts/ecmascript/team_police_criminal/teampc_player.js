/**
 * teampc_player_gui_stub.js
 *
 * GUI-only replacement for the part of teampc_player.js that menu.js still
 * needs in the player-script engine: openTeamPCGui(event).
 *
 * This file intentionally has NO init(), NO timer(), and NO tick(). The
 * periodic/global logic lives in teampc_forgescript.js instead.
 *
 * Use it in the existing player script stack where teampc_player.js was
 * loaded (normally with teampc_config.js first and menu.js unchanged).
 * menu.js calls this for ".teampc" chat and the Team Menu button.
 */

function openTeamPCGui(event) {
    var player = event.player; var api = event.API; var uuid = player.getUUID()
    openPlayers[uuid] = { player: player, API: api }
    var g = getGame()

    var gui = api.createCustomGui(GUI_TEAMPC, 420, 280, false, player)
    gui.addLabel(1, "§6§lTEAM INFO", 192, 15, 120, 16)

    if (!g) {
        gui.addLabel(2, "§cNo active game.", 160, 60, 120, 12)
        player.showCustomGui(gui); return
    }

    var players = getPlayers(g)
    var pIdx = -1
    for (var i = 0; i < players.length; i++) if (players[i].uuid === uuid) { pIdx = i; break }

    // Fund displays at top (police x=60, criminal x=280)
    gui.addLabel(3, "§bPolice Fund: " + fmt(g.policeFund), 60, 35, 170, 10)
    gui.addLabel(4, "§cCriminal Fund: " + fmt(g.criminalFund), 280, 35, 170, 10)

    // Join buttons (police x=60, criminal x=280)
    gui.addButton(10, "§bJoin Police", 60, 50, 90, 14)
    gui.addButton(11, "§cJoin Criminal", 280, 50, 90, 14)
    gui.addButton(12, "§7Leave", 280, 225, 90, 14)
    gui.addButton(70, "\u2139 Tutorial", 280, 12, 90, 15)
    var policeTotal = 0
    var criminalTotal = 0
    for (var i = 0; i < players.length; i++) {
        var p = players[i]
        if (p.team === TEAM_POLICE) policeTotal += p.contributed
            else if (p.team === TEAM_CRIMINAL) criminalTotal += p.contributed
    }

    var online = getOnlinePlayerUUIDs()

    // Police player list (left column) - ONLY online players
    var policeLines = ""
    for (var i = 0; i < players.length; i++) {
        var p = players[i]
        if (p.team === TEAM_POLICE && online[p.uuid]) {
            var pct = policeTotal > 0 ? Math.round((p.contributed / policeTotal) * 100) : 0
            policeLines += "§b" + p.name + " §7- " + fmt(p.contributed) + " (" + pct + "%)\n"
        }
    }
    if (policeLines === "") policeLines = "§7No players"
        gui.addLabel(5, policeLines, 60, 70, 170, 120)

        // Criminal player list (right column, +10px right) - ONLY online players
        var criminalLines = ""
        for (var i = 0; i < players.length; i++) {
            var p = players[i]
            if (p.team === TEAM_CRIMINAL && online[p.uuid]) {
                var pct = criminalTotal > 0 ? Math.round((p.contributed / criminalTotal) * 100) : 0
                criminalLines += "§c" + p.name + " §7- " + fmt(p.contributed) + " (" + pct + "%)\n"
            }
        }
        if (criminalLines === "") criminalLines = "§7No players"
            gui.addLabel(50, criminalLines, 280, 70, 170, 120)

            // Team status and fund input (only when in a team)
            if (pIdx >= 0) {
                var p = players[pIdx]
                gui.addLabel(8, p.team === TEAM_POLICE ? "§bPolice §7| Contributed: " + fmt(p.contributed) : "§cCriminal §7| Contributed: " + fmt(p.contributed), 60, 200, 200, 10)
                gui.addLabel(51, "§7Add funds (min " + fmt(MIN_FUND_AMOUNT) + "):", 60, 215, 170, 10)

                gui.addTextField(20, 60, 225, 90, 14).setText("")
                gui.addButton(13, "§aAdd", 155, 225, 50, 14)
            }

            // Balance & Wallet (always shown)
            var balance = getPlayerBalance(g, uuid)
            var wallet = countCoins(player)
            gui.addLabel(60, "§6Balance: §e" + fmt(balance), 60, 245, 200, 10)
            gui.addLabel(61, "§6Wallet: §e" + fmt(wallet), 280, 245, 130, 10)
            if (balance > 0) {
                gui.addButton(62, "§aReceive (§e" + fmt(balance) + "§a)", 60, 258, 200, 14)
            }


            gui.addLabel(7, "§8Phase: " + g.phase, 180, 275, 100, 10)
            player.showCustomGui(gui)
}
