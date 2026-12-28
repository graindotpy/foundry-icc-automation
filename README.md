# [Grainserver] Icecrown Citadel Automation

A Foundry VTT module that rolls and reminds the GM for the Icecrown Citadel monsters: turn-based auras and curses, life
drain, damage mirroring, death bursts and phase changes.

- Foundry VTT v13 with dnd5e 5.x, and Foundry VTT v14 with dnd5e 6.x, from the same release
- GM-facing guide: [GUIDE.md](GUIDE.md) (shown on the Grainserver module docs site)

## Install

Paste this manifest URL into Foundry's **Install Module** dialog:

```
https://github.com/graindotpy/foundry-icc-automation/releases/latest/download/module.json
```

The module id is `icc-automation`, the same as the hand-installed 0.4.1, so its settings and the flags on monsters carry
over.

## How it works

- Everything runs on the active GM's client, from hooks, and only for items and effects with a
  `flags["icc-automation"].auto` config. The header of `scripts/main.mjs` lists every config type.
- It never changes a player character's hit points by itself. Automatic changes are limited to monsters, and to effects ending.
- `scripts/rules.mjs` holds the decisions with no Foundry globals. It is also where the two Foundry versions meet:

| Data | dnd5e 5.x / Foundry v13 | dnd5e 6.x / Foundry v14 |
| --- | --- | --- |
| Type of the activity behind a damage card | `flags.dnd5e.activity.type` | `system.activity.type` |
| Who placed an effect | the actor above `effect.origin` | `effect.getSourceActor()` (`system.origin`) |
| An effect whose time is up | stays active until removed | `duration.expired`, inactive, removed when combat ends |
| Rolled damage | a plain roll with a sentence | a `damage` message with targets |
| A roll only the GM sees | `rollMode: "gmroll"` | `messageMode: "gm"` |

- On v14, rolled damage is posted as a dnd5e `damage` message for the GM only, with the creatures it hits in
  `system.targets` and the save's effect in `system.onSave`, so it can be applied from the card. The
  `grainserver-combat-cards` flag names the card, and asks for the save on it, when
  [Combat Cards](https://github.com/graindotpy/foundry-combat-cards) is active (0.3 or later for the save). The message has no `system.item`, and damage applied from it sets off no other automation (no drain, mirror,
  mark or retaliation). On v13 it stays a plain roll with a sentence.
- v14 expires effects on the same turn change that this module reacts to, so what's due is noted before anything is
  rolled. A curse that runs out on a turn still fires on that turn.
- Distances use the token's saved position, not its animated one, so a check made while a token is walking counts it at
  its destination.

## Development

- `npm test` runs the unit tests in `tests/` (Node 22, no install needed).
- `node tests/live/run-live.mjs [instance]` runs the live test on Adam-PC's private Foundry instances (FoundryKeeper's
  `tools/live/fk-live.mjs`; instance `ic1` by default). The same checks run on v13 and v14 instances.

## Releases

Every merge to `main` publishes a GitHub release (`.github/workflows/release.yml`): the version is MAJOR.MINOR from
`module.json` plus the workflow run number, and the manifest URL above always points at the latest one.
