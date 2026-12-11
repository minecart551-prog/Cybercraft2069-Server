# Faction NPC System — setup

Red Alert-style soldiers for the Factions mod, powered by CustomNPCs +
ForgeScript. Requires the rebuilt jars:

- `factions-1.20.1_BLIS-mc1.20.1-3.8.0.jar` (NPC raid hook)
- `CustomNPCs-1.20.1.20261210.jar` (ForgeScript enabled, `/commandcontrol`)

Deploy both to the server's `mods/` folder and restart.

## Files

| file | goes where |
|---|---|
| `lib.js` | shared helpers — attached to all three containers below |
| `defender.js` | Guard **template** brain |
| `soldier.js` | Raider **template** brain |
| `raidcore.js` | ForgeScript global (the only spawner + GUI) |

Scripts live in `<world>/customnpcs/scripts/ecmascript/factionnpc/` and are
picked up automatically on server start (`/noppes script reload` re-reads
them). A container concatenates its inline code + attached files into one
script, so attachment ORDER matters: `lib.js` first.

## 1. Create the Guard and Raider templates (once)

1. Spawn a CustomNPC, script it with the Scripter tool (`/noppes script`):
   - Language: **ECMAScript**, Enabled: **yes**
   - Attach files: `factionnpc/lib.js`, then `factionnpc/defender.js`
     (Guard) / `factionnpc/soldier.js` (Raider). Inline text can stay empty.
   - Console tab should show no errors.
2. Save it as a clone/template named exactly **Guard** (tab 0) and **Raider**
   (tab 0) — or change `guardCloneName`/`raiderCloneName` (+ tabs) in the
   `faction_npc` worlddata config (§4) to match your names.
3. Template settings that matter:
   - Stats → Respawn: **No** (the script also forces this in `init`)
   - Loot mode: **drop on ground** (not "give to killer") — soldier gear
     must drop on death. The `died` hook guarantees worn/held gear is added.
   - Build templates from **fresh** NPCs — do NOT clone existing police /
     gang NPCs. Their native CustomNPCs faction settings (and any Guard
     job / companion role / death-points options) can make the native AI
     pick targets on its own. Our scripts set targets by Factions-mod
     relations + titles only and disable return-home in `init` — but a
     clean template avoids the issue entirely. Leave native faction at
     the default, "attack other factions" off, no death-points options.
     Retaliation is Normal: soldiers fight back against attackers, except
     own-faction/allied people (those targets are cancelled script-side).
   - Aggro/range/health are set from config at spawn; template values are
     overwritten by `init`.
4. Delete the placed template NPCs afterwards — stray template NPCs despawn
   themselves (only raidcore-spawned soldiers carry state).

## 2. Enable the forge global (once)

Right-click with the Scripter → **Forge** tab:

1. Add one script tab, **Enabled: yes**, Language **ECMAScript**.
2. Attach `factionnpc/lib.js`, then `factionnpc/raidcore.js` (inline empty).
3. Save. The console should print `[raidcore] init OK`.
4. `/commandcontrol` now works in-game (it errors until this is enabled).

Edit any of these files on the server, then run `/noppes script reload` —
attached file contents re-read, `init` re-runs.

## 3. How to play

- **Armory (once per faction):** build a room with chests inside your claim
  (TACZ guns, matching ammo, armor — real items, durability kept). Run
  `/commandcontrol` → *Armory Rooms…* → stand at two opposite corners,
  *Use my position* for A and B, *Register Room*. The whole box must be
  inside your claim (checked again on every equip/return).
- **Deploy raiders:** stand in your own claim → *Deploy Raiders*. They spawn
  stacked at your position (y+1), fully geared from the armory, and follow you.
- **Raid:** walk into an enemy claim that has wealth power → *Order Raid:
  claim I'm standing in*. Raiders camp inside the claim and **dance** —
  no blocks are actually broken; it's a simulated raid. Every
  `raidStealSeconds` (default 2) each raider siphons its per-NPC wealth
  value (`raidWealthPerBlock`, default 10) from the defender to your
  faction, notifies them, and logs a raid event (so their guards alarm).
  Stealing stops when the defender is out of wealth power. *Stand Down*
  stops the raid and raiders resume following you.
- **Guards:** spawn automatically ~32 blocks around any raid on your claim —
  whether the raider is your enemy's NPC squad **or a player breaking blocks
  themselves** (up to `guardsPerAlarm`, capped at `maxGuards` alive, with a
  cooldown). They also fight enemy raiders. They stand down (gear returns,
  then despawn) when no enemy is near and no raid happened recently.
- **Death:** gear drops where the soldier died — pick it up and restock the
  armory by hand. Kills free the roster slot immediately (roster = live scan).
- GUI actions need **OWNER/LEADER/COMMANDER** rank; anyone in the faction
  can view counts.

## 4. Config

All state lives in `<world>/customnpcs/scripts/world_data/faction_npc.json`
under the `state` key; override any value in its `cfg` object (defaults in
`lib.js` `LIB.DEFAULT_CONFIG`):

| key | default | meaning |
|---|---|---|
| `guardSpawnDistance` | 32 | guard spawn search radius around a raid point |
| `minChunksForFullRadius` | 3 | own claim chunks near a raid needed for full radius |
| `maxGuards` / `maxRaiders` | 8 / 8 | alive caps per faction |
| `guardsPerAlarm` | 4 | guards per automatic alarm deploy |
| `raidersPerDeploy` | 4 | raiders per GUI deploy click |
| `guardDeployCooldownSeconds` | 30 | per-faction alarm cooldown |
| `raidWealthPerBlock` | 10 | wealth siphoned per steal tick, per raider (per-NPC overridable in state) |
| `guardAggroRange` / `raiderAggroRange` | 24 / 16 | target acquisition ranges |
| `guardLeashRange` | 40 | guards return home beyond this |
| `soldierFollowRange` | 24 | raiders trail the commander within this |
| `raidTimeoutSeconds` | 600 | raider squad lifetime |
| `raidQuietMinutes` | 1 | no-raid window before guard stand-down |
| `guardHardCapMinutes` | 5 | absolute guard lifetime safety net |
| `guardStandDownRange` | 40 | enemy scan radius for stand-down |
| `guardHealth` / `raiderHealth` | 100 / 100 | |
| `armoryMaxVolume` | 4096 | blocks³ cap per room box |
| `raidStealSeconds` | 2 | seconds between simulated wealth steals while raiding (`mineSeconds` kept as alias) |
| `guardCloneTab/Name`, `raiderCloneTab/Name` | 0 / `Guard`, `Raider` | template location |

Soldier identity is the title `[Faction] Guard` / `[Faction] Raider` —
hostility is parsed from it, so guards fight raiders and vice versa
(allies excepted). Nothing else should rename soldiers.

## Troubleshooting

- `/commandcontrol` says the script isn't enabled → §2 not done, or the
  forge tab has a script error (check its Console tab).
- Soldiers spawn unarmed → no valid armory room, pool dry, or the room is
  no longer fully inside your claim. The GUI counts show rooms; put TACZ
  guns + matching ammo in the room chests.
- Guards never spawn → check the defender has own claim chunks near the
  raid point and they're loaded (someone is raiding there, so they are),
  and that the defender isn't on alarm cooldown. Both player breaks and
  simulated NPC raids trigger the alarm.
- Script errors pause that container until save/reload; OPs get notified.
  Check the relevant Console tab (template NPC, or the Forge tab).
