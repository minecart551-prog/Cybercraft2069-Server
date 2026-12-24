ServerEvents.recipes(event => {
    // Remove all recipes from these mods
    const removedMods = [
        'coins',
        'cybercraftplants',
        'decocraft',
        'armourers_workshop'
    ]
    removedMods.forEach(mod => event.remove({ mod: mod }))

    // Remove single recipes by recipe ID
    const removedIds = [
        'tide:dragonfin_boots',
        'sandevistan:capri',
        'tide:enchanted_pocket_watch',
        'minecraft:ender_chest',
        'yuushya:bismuth_crystal',
        'minecraft:shulker_shell',
        'minecraft:oak_chest_boat',
        'minecraft:spruce_chest_boat',
        'minecraft:birch_chest_boat',
        'minecraft:jungle_chest_boat',
        'minecraft:acacia_chest_boat',
        'minecraft:dark_oak_chest_boat',
        'minecraft:mangrove_chest_boat',
        'minecraft:cherry_chest_boat',
        'minecraft:bamboo_chest_raft',
        'minecraft:oak_boat',
        'minecraft:spruce_boat',
        'minecraft:birch_boat',
        'minecraft:jungle_boat',
        'minecraft:acacia_boat',
        'minecraft:dark_oak_boat',
        'minecraft:mangrove_boat',
        'minecraft:cherry_boat',
        'minecraft:bamboo_raft'
    ]
    removedIds.forEach(id => event.remove({ id: id }))

    // Remove TaCZ gun recipes only (ammo and attachments stay)
    const gunRecipes = []
    event.forEachRecipe({ type: 'tacz:gun_smith_table_crafting' }, recipe => {
        const result = recipe.json.get('result')
        if (result && result.has('type') && result.get('type').getAsString() == 'gun') {
            gunRecipes.push(String(recipe.getId()))
        }
    })
    console.info('Removing ' + gunRecipes.length + ' TaCZ gun recipes')
    gunRecipes.forEach(id => event.remove({ id: id }))
})
