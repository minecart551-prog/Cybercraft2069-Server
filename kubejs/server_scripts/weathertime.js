// Put this in: kubejs/server_scripts/
// For Minecraft 1.20.1 (KubeJS 6)

// Usernames allowed to use the commands (not case-sensitive)
const ALLOWED_PLAYERSS = [
    'cccneon','Orion_Mikhile','rovertial'

]

ServerEvents.commandRegistry(event => {
    const { commands: Commands } = event

    const isAllowed = source => {
        const player = source.player
        if (!player) return false // console and command blocks
            const name = String(player.username).toLowerCase()
            return ALLOWED_PLAYERSS.some(allowed => allowed.toLowerCase() === name)
    }

    // Builds one option, e.g. /settime day
    const option = (name, command, message) =>
    Commands.literal(name).executes(ctx => {
        ctx.source.server.runCommandSilent(command)
        ctx.source.player.tell(message)
        return 1
    })

    event.register(
        Commands.literal('settime')
        .requires(isAllowed)
        .then(option('day', 'time set day', 'Time set to day'))
        .then(option('noon', 'time set noon', 'Time set to noon'))
        .then(option('night', 'time set night', 'Time set to night'))
        .then(option('midnight', 'time set midnight', 'Time set to midnight'))
    )

    event.register(
        Commands.literal('setweather')
        .requires(isAllowed)
        .then(option('clear', 'weather clear', 'Weather set to clear'))
        .then(option('rain', 'weather rain', 'Weather set to rain'))
        .then(option('thunder', 'weather thunder', 'Weather set to thunder'))
    )
})
