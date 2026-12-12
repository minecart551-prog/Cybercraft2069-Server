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
| `guard.js` | Guard **template** brain |
| `raider.js` | Raider **template** brain |
| `raidcore.js` | ForgeScript global (the only spawner + GUI) |

Scripts live in `<world>/customnpcs/scripts/ecmascript/factionnpc/` and are
picked up automatically on server start (`/noppes script reload` re-reads
them). A container concatenates its inline code + attached files into one
script, so attachment ORDER matters: `lib.js` first.

## 1. Create the Guard and Raider templates (once)

1. Spawn a CustomNPC, script it with the Scripter tool (`/noppes script`):
   - Language: **ECMAScript**, Enabled: **yes**
   - Attach files: `factionnpc/lib.js`, then `factionnpc/guard.js`
     (Guard) / `factionnpc/raider.js` (Raider). Inline text can stay empty.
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

### Commander tool item (optional)

`commandertool.js` turns any item into a Command Control tool:
right-clicking it opens the exact same GUI as `/commandcontrol`
(it flags raidcore, which opens the GUI on its next tick — opening it
directly during item use would leave the buttons dead). The script
also sets the item's texture to `minedevice:phone`.

1. Script any item with the Scripter tool (`/noppes script` on the item):
   ECMAScript, Enabled, attach `factionnpc/commandertool.js`.
2. Give/sell that scripted item to players however you like
   (the item itself is just the visual; all logic is server-side).

No lib.js needed in the item container.

## 3. How to play

- **Armory (once per faction):** build a room with chests inside your claim
  (TACZ guns, matching ammo, armor — real items, durability kept). Run
  `/commandcontrol` → *Armory Rooms…* → stand at two opposite corners,
  *Use my position* for A and B, *Register Room*. The whole box must be
  inside your claim when registered (checked again on every
  equip/return). If you later **lose claim chunks** overlapping a room,
  the room is **auto-trimmed** to its still-claimed part (persisted; an
  oddly-shaped remainder may become a few smaller rooms, and a fully
  lost room is removed). Trimming is permanent — re-claiming does not
  restore the cut-off part; re-register the area if you want it back.
  Corner coordinates are remembered per player, so you can close the
  GUI, walk to the other corner, and reopen without retyping.
- **Deploy raiders:** stand in your own claim → *Deploy Raiders…* opens the
  custom deploy GUI:
  - **Raiders** field = how many to spawn (capped by free max-raider slots).
  - All lists are on the one screen (**Gun**, **Ammo**, **Helmet**, **Chest**,
    **Legs**, **Boots** — cybersystem-style `addScroll` widgets) showing what's
    actually in your armory rooms, with counts. Click an entry in each list to
    choose it (▶ marks the selection; picks are read from the widgets at
    Deploy). TACZ gun names are resolved server-side from their TACZ index
    lang keys (e.g. "AK-47"), not raw item keys.
  - Gun: a specific gun id, or *Any* (first gun in the pool).
  - Armor: *Any* (pool piece per slot, the default), a specific piece, or *None*.
  - Ammo sits next to the Gun list: **Matching (auto)** is the default —
    allocation takes whatever ammo fits the chosen gun. Pick a specific
    ammo to force that type instead (still compatibility-checked against
    the gun). **Ammo rounds each** = total rounds per raider split from
    armory stacks; blank = up to 3 whole stacks (legacy).
  - **Skin URL** (optional): paste a skin image link; deployed raiders
    spawn wearing it (blank = template skin).
  - If the selected gun has fewer copies than requested, only that many
    raiders deploy. Gear is taken from the chests at deploy; stacks are
    split for ammo (leftovers stay in the chest).
- **Groups & leaders:** each custom deploy is a **group led by its spawner**.
  *Follow me: ON/OFF*, *Order Raid* and *Recall Raiders (mine)* only affect
  **your** group (plus groups whose leader is gone — offline, dead, left
  the faction, or demoted: those adopt the nearest commander-rank faction
  member in their dimension as fallback leader). Raiders follow/obey that
  resolved leader the same way. Each group is split half **attackers** /
  half **miners**: attackers engage guards proactively at full range and
  siphon wealth like miners whenever no threat is in range; miners only
  siphon wealth and fight back only when shot — soldiers *and* hostile
  players are retaliation-only. When an attacker dies, the
  nearest miner in the group is promoted to attacker. *Follow me: OFF* =
  raiders hold position
  (no trailing/teleport-catchup) but still fight and raid when ordered.
- **Raid:** walk into an enemy claim that has wealth power → *Order Raid:
  claim I'm standing in*. Your group's raiders camp inside the claim and
  **dance** — no blocks are actually broken; it's a simulated raid. Every
  `raidStealSeconds` (default 2) each raider siphons `raidWealthPerBlock`
  (default 0.1, read live from config — changes apply to already-deployed
  raiders) from the defender to your
  faction, notifies them, and logs a raid event (so their guards alarm).
  Stealing stops when the defender is out of wealth power. Order another
  claim (or recall) to redirect/stop them; *Follow me* resumes trailing.
- **Guards:** spawn automatically ~80 blocks around any raid on your claim —
  whether the raider is your enemy's NPC squad **or a player breaking blocks
  themselves** (up to `guardsPerAlarm`, capped at `maxGuards` alive, with a
  cooldown). Spawn spots are chosen from walkable surface cells actually
  reachable from the raid point (not sealed rooms, unreachable roofs, or
  pits), preferring spots at the raid point's level (±2 Y) and at a
  distance (~`guardSpawnDistance`); when the raid point is in a
  hard-to-reach spot (sealed room/underground, where surface cells
  can't represent it), same-level cells right next to the raider are
  used instead, falling back to random claim surface when none is
  reachable.
  They also fight enemy raiders. They stand down (gear returns,
  then despawn) when no enemy is near and no raid happened recently.
  *Configure Guard* (main screen) saves a per-faction guard loadout — same
  listpicking as raider deploy — applied to every alarm-spawned guard,
  including its optional Skin URL field.
  Missing picks fall back automatically: unavailable configured gun →
  any gun (preferring one with enough compatible ammo, else any gun);
  unavailable armor piece → any piece for that slot.
- **Death:** gear drops where the soldier died — pick it up and restock the
  armory by hand. Kills free the roster slot immediately (roster = live scan).
  **Exception:** if an *enemy soldier* lands the kill, the victim's gear
  transfers **directly into the killer faction's armory pool** (no ground
  drop; anything that doesn't fit drops at the corpse). Player/mob kills
  drop normally; soldiers never loot players.
- **Recall Raiders = march home:** raiders set to recall follow their leader
  back and only despawn (gear returned to the armory) once they enter your
  faction's claim — they stop stealing and stop fighting (targets
  cleared, retaliation off), just following their leader home. Already
  being home = despawn on the next scan. Raiders have no lifetime
  timeout — they stay until killed or recalled home.
- GUI actions need **OWNER/LEADER/COMMANDER** rank; anyone in the faction
  can view counts.

## 4. Config

All state lives in `<world>/customnpcs/scripts/world_data/faction_npc.json`
under the `state` key; override any value in its `cfg` object (defaults in
`lib.js` `LIB.DEFAULT_CONFIG`):

| key | default | meaning |
|---|---|---|
| `guardSpawnDistance` | 80 | guard spawn search radius around a raid point |
| `minChunksForFullRadius` | 3 | own claim chunks near a raid needed for full radius |
| `maxGuards` / `maxRaiders` | 10 / 10 | alive caps per faction |
| `guardsPerAlarm` | 1 | guards per automatic alarm deploy |
| `raidersPerDeploy` | 4 | default in the custom deploy GUI's Raiders field |
| `guardDeployCooldownSeconds` | 0 | per-faction alarm cooldown |
| `raidWealthPerBlock` | 0.1 | wealth siphoned per steal tick, per raider (read live from config at steal time) |
| `guardAggroRange` / `raiderAggroRange` | 100 / 100 | target acquisition ranges |
| `guardLeashRange` | 40 | guards return home beyond this |
| `soldierFollowRange` | 24 | raiders trail the commander within this |
| `raidQuietMinutes` | 1 | no-raid window before guard stand-down |
| `guardHardCapMinutes` | 3 | absolute guard lifetime safety net |
| `guardStandDownRange` | 40 | enemy scan radius for stand-down |
| `guardHealth` / `raiderHealth` | 20 / 20 | |
| `armoryMaxVolume` | 4096 | blocks³ cap per room box |
| `raidStealSeconds` | 2 | seconds between simulated wealth steals while raiding (`mineSeconds` kept as alias) |
| `guardCloneTab/Name`, `raiderCloneTab/Name` | 0 / `Guard`, `Raider` | template location |

Soldier identity is the CustomNPCs **display title** — guards: `[Faction]`,
raiders: `[Faction] LeaderName` (their spawner) — shown under the plain
nameplate name. Hostility is parsed from it, so guards fight raiders and
vice versa (allies excepted). Nothing else should retitle soldiers.

## Troubleshooting

- `/commandcontrol` says the script isn't enabled → §2 not done, or the
  forge tab has a script error (check its Console tab).
- Soldiers spawn unarmed → no valid armory room, pool dry, or the room
  lost so much claim that only a small part remains (partly-lost rooms
  are auto-trimmed to their still-claimed part instead of being dropped
  entirely). The GUI counts show rooms; put TACZ guns + matching ammo in
  the room chests. A soldier who ends spawn init
  without a TACZ gun is **melee-only**: its ranged max-firing-range is set
  to 1 block (plus the projectile slot is cleared and real-gears disabled),
  so it cannot shoot from an empty hand.
- Soldiers appear to "shoot" silently from long range while empty-handed →
  that is CNPC's **melee** path, not ranged. Old clone templates can carry
  a huge melee Attack Range, and CNPC melee does no projectile and plays no
  shot sound, so ranged/projectile stats have no effect on it. The script
  caps melee reach at 3 blocks on spawn and on every scan, and the
  `meleeAttack` handler cancels any hit that still lands farther away.
  Existing deployments are corrected on their next ~1 s scan; no respawn
  or restart is needed.
- Guards never spawn → check the defender has own claim chunks near the
  raid point and they're loaded (someone is raiding there, so they are),
  and that the defender isn't on alarm cooldown. Both player breaks and
  simulated NPC raids trigger the alarm.
- Script errors pause that container until save/reload; OPs get notified.
  Check the relevant Console tab (template NPC, or the Forge tab).
