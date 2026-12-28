---
category: Running combat
audience: GM
---

# Icecrown Citadel Automation

Rolls and reminds you about the Icecrown Citadel monsters' auras, curses, life drain, death bursts and phase changes, so you don't have to remember them mid-fight.

## What it's for

Boss fights in Icecrown Citadel have a lot going on between turns: an aura that hurts everyone nearby, a curse that burns at the start of a player's turn, a creature that explodes when it dies. This module watches the fight and, at the right moment, rolls the damage and tells you who it hits.

**It never touches a player character's hit points by itself.** Rolls and notes go only to you in chat. Each damage roll is a damage card that already lists who it hits, so you either press **Apply** on it or tell the players what to take. With the Combat Cards module on, it looks the same as every other damage roll.

(On Foundry 13 the damage is a plain message marked "Not applied", without buttons.)

## When to use it

Turn it on in the Icecrown Citadel world and leave it on. It only reacts to monsters, abilities and effects that were set up for it, so other creatures and other fights are unaffected.

It needs the combat tracker: turn-based auras and curses happen when you move the turn forward. Going back a turn doesn't roll anything.

## How it plays at the table

### Auras

When a monster with an aura ends its turn, the damage is rolled and the card lists who is in range. That includes the monster's own allies and anyone at 0 hit points who isn't dead yet, and you choose who really takes the damage. Some auras work the other way round and roll when another creature starts its turn too close. If the ability needs a saving throw, the card gives the DC and what happens on a success, and has a button for half damage. A monster that's stunned, down or otherwise incapacitated stops rolling the auras that need it awake.

A character, or an NPC marked as important, is dead after a third failed death save or when you give it the Dead condition. Any other NPC is dead at 0 hit points, unless you give it the Unconscious condition.

### Curses and lasting effects

Apply the effect to the target from the ability's chat card, as usual. From then on:

- Damage that comes every turn is rolled at the right moment, on the target's turn or the monster's.
- One-time curses remove themselves once they've gone off.
- Curses that copy a boss's attacks give you a card with the cursed creature's damage whenever the boss hits someone else.
- Marks that add damage roll the extra each time the monster hurts the marked creature. Applying that extra doesn't set the mark off again.
- Linked curses end on their own once every linked creature stands together.
- Curses that depend on the monster end when it dies.

On Foundry 14, an effect with a set duration stops when its time runs out. It still counts on the turn it ends. On Foundry 13, remove it yourself when it's over.

### Saving throws

With Combat Cards on (0.3 or later), every aura, curse and death burst that needs a saving throw asks for it on its card. Each creature has a **Save** button, and **Roll all** rolls the ones that are left. Only you see these rolls. After a save, **Apply** changes to what the creature really takes.

If a player rolls their own save instead, press **Apply** when they fail. When they succeed, press **½** if the ability still does half damage, and nothing if it does none.

### Life drain

When you apply damage from a draining attack, the monster heals by the amount of draining damage dealt. If the target is another monster, its hit point maximum drops too. If it's a player character, you get the number to pass on, and the player lowers their own maximum.

### Hitting back, dying and changing phase

- Monsters that hurt whoever hits them in melee roll that damage for you.
- Monsters that explode on death roll the burst, and the card lists who is close enough, by the same rules as an aura.
- A boss with a second phase doesn't drop the first time it reaches 0 hit points. Its hit points reset, and you get a note on what changes.
- If a creature heals next to a monster that prevents healing, you get a warning to undo it.

### Animations

If Sequencer and a JB2A animation pack are turned on, some auras and curses also play an animation.

## Settings

Found under **Game Settings > Configure Settings > [Grainserver] Icecrown Citadel Automation**.

| Setting | Who | Default | What it does |
| --- | --- | --- | --- |
| Enable Icecrown Citadel automation | GM | On | Turns every automation in this module on or off. |
| Play JB2A animations | GM | On | Plays animations with auras and curses when Sequencer and JB2A are active. |
