/**
 * Icecrown Citadel Automation (Foundry v13 with dnd5e 5.x, Foundry v14 with dnd5e 6.x)
 *
 * Only runs on the active GM's client, so players' screens and controls are unchanged.
 * Only acts on items and effects that carry an "icc-automation" flag, so nothing else in
 * the world is touched. Uses hooks only (no wrapping), so it can't clash with other modules.
 *
 * Design rule: the module rolls and reminds, it never changes a player character's HP by itself. Rolls and
 * reminders go to the GM. On Foundry v14 rolled damage is a dnd5e damage card with the creatures it hits as its
 * targets, so the GM can press Apply on it; on v13 the GM tells players what to take. Automatic changes are limited to
 * monsters
 * (drain healing and lowering a non-player's max HP, Invocation of Blood moving between the princes,
 * Putricide's phase change) and to effects ending on their own.
 *
 * Flag formats (flags["icc-automation"].auto):
 *  Items (on the monster):
 *   { type: "aura", when: "turnEnd"|"turnStart", radius: 20, formula: "2d8", damageType: "psychic",
 *     unlessIncapacitated: true, others: false, save: { ability: "con", dc: 17, onSave: "half"|"none" },
 *     note: "...", animation: [...] }
 *       others false: rolls on the monster's own turn and lists who is in range.
 *       others true: rolls at the start/end of each other creature's turn that is within radius
 *       (radius 0 or missing: anywhere, e.g. a room-wide effect). Formula can use @item (e.g. @item.uses.spent).
 *   { type: "drain", damageType: "necrotic" }   lowers target max HP by that damage and heals the attacker
 *   { type: "reminder", when: "turnStart"|"turnEnd", text: "..." }   GM note on the monster's own turn
 *   { type: "retaliate", formula: "1d8", damageType: "acid", melee: true }
 *       when the monster is damaged by a (melee) attack, roll damage for the attacker. Not applied.
 *   { type: "onDeath", formula: "8d6", damageType: "fire", radius: 15, save: {...} }
 *       when the monster drops to 0 HP, roll and list who is in range. Not applied.
 *   { type: "noHeal", radius: 60 }   GM warning when a creature within range regains HP
 *   { type: "rotate", when: "turnEnd", formula: "1d6", effect: "Invocation of Blood",
 *     table: [{ min: 1, max: 2, name: "Keleseth" }, ...] }
 *       rolls and enables the named effect on the combatant whose name contains `name`, disables it on the others.
 *   { type: "revive", hp: 299, restore: ["legres"], img: "path.webp", text: "..." }
 *       the first time the monster would drop to 0 HP, its HP resets instead (one use, tracked by the item's uses).
 *   { type: "macro", macro: "Macro Name" }   runs that world macro (GM only) when the item is used
 *  Effects (on whoever is affected):
 *   { type: "turnDamage", when: "turnStart"|"turnEnd", formula: "6d6", damageType: "necrotic",
 *     onSourceTurn: false, once: false, save: {...}, note: "..." }
 *       rolled privately for the GM on the affected creature's turn (or the source's turn with onSourceTurn).
 *       once: the effect ends after it fires. Never applied.
 *   { type: "reminder", when, text, onSourceTurn }   GM note, nothing rolled
 *   { type: "mirror", formula: "2d12", damageType: "necrotic" }
 *       GM reminder when the source's attack damages someone else (formula: roll that instead of copying)
 *   { type: "marked", formula: "1d6", damageType: "necrotic" }
 *       GM reminder of extra damage whenever the source damages this creature
 *   { link: 5 }               ends all same-named effects from one source once every affected creature is within N ft
 *   { endsOnSourceDeath: true }   removed when the creature that applied it drops to 0 HP
 *   { onDeath: "..." }        GM note when the affected creature drops to 0 HP
 */
import { activityType, allWithin, damageMessage, damageNote, damageText as describeDamage, drainedHp, feetBetweenFootprints, firesOnTurn,
  footprint, gmOnly, isDead, isOver, realDamage, sourceActor, tableRow, totalOfType } from "./rules.mjs";

const MOD = "icc-automation";
const CARDS = "grainserver-combat-cards";
const INCAPACITATING = ["incapacitated", "paralyzed", "petrified", "stunned", "unconscious"];

const setting = (key) => game.settings.get(MOD, key);
const isActiveGM = () => game.user === game.users.activeGM && setting("enabled");
const auto = (doc) => doc?.getFlag?.(MOD, "auto") ?? null;
const log = (...args) => console.log(`${MOD} |`, ...args);

Hooks.once("init", () => {
  const reg = (key, label) => game.settings.register(MOD, key, { name: `ICCAUTO.Settings.${label}.Name`,
    hint: `ICCAUTO.Settings.${label}.Hint`, scope: "world", config: true, type: Boolean, default: true });
  reg("enabled", "Enabled");
  reg("animations", "Animations");
});

/* ---------------- helpers ---------------- */

function tokenOf(actor) {
  if (!canvas.ready || !actor) return null;
  return actor.token?.object ?? actor.getActiveTokens(true)[0] ?? null;
}

/** Distance in feet between two tokens, edge to edge, counting adjacent squares as 5 ft. */
function feetBetween(a, b) {
  const { size, distance } = canvas.grid;
  return feetBetweenFootprints(footprint(a.document, size), footprint(b.document, size), { size, distance });
}

const isPlayerCharacter = (actor) => actor?.type === "character" || !!actor?.hasPlayerOwner;
const isDown = (actor) => (actor?.system?.attributes?.hp?.value ?? 1) <= 0;
/** An area hits whoever is down as well: only the dead are left out. */
const isGone = (actor) => isDead({ type: actor?.type, important: actor?.system?.traits?.important,
  hp: actor?.system?.attributes?.hp?.value, failures: actor?.system?.attributes?.death?.failure, statuses: actor?.statuses });
const isIncapacitated = (actor) => INCAPACITATING.some((s) => actor.statuses?.has(s)) || isDown(actor);
const effectsOf = (actor) => actor?.appliedEffects ?? actor?.effects ?? [];

const originActor = (effect) => sourceActor(effect, {
  resolve: (uuid) => fromUuidSync(uuid, { strict: false }),
  isActor: (doc) => doc instanceof Actor,
});

/** Every actor currently represented on the canvas, plus world actors. */
function sceneActors() {
  const set = new Set();
  if (canvas.ready) for (const t of canvas.tokens.placeables) if (t.actor) set.add(t.actor);
  for (const a of game.actors) set.add(a);
  return [...set];
}

/** Actors in the active combat (token actors where unlinked). */
function combatActors() {
  return [...new Set((game.combat?.combatants ?? []).map((c) => c.actor).filter(Boolean))];
}

const damageLabel = (type) => CONFIG.DND5E.damageTypes[type]?.label ?? type ?? "";
const abilityLabel = (ab) => CONFIG.DND5E.abilities[ab]?.label ?? ab;

const damageText = (total, cfg) => describeDamage(total, cfg, { damageLabel, abilityLabel });

async function animate(cfg, token, { radius = 0, target = null } = {}) {
  if (!setting("animations") || !game.modules.get("sequencer")?.active || !token) return;
  const files = [].concat(cfg?.animation ?? []);
  const file = files.find((f) => Sequencer.Database.entryExists(f));
  if (!file) return;
  try {
    const seq = new Sequence().effect().file(file);
    if (target) seq.atLocation(token).stretchTo(target);
    else seq.atLocation(token).size(radius * 2 / canvas.grid.distance + token.document.width, { gridUnits: true });
    await seq.play();
  } catch (err) { log("animation failed", err); }
}

/** A highlighted card whispered to the GM(s) only. */
async function gmPrompt(actor, title, body) {
  const content = `<div style="border-left:4px solid #8a1c0c;background:#fbf2e1;color:#1d1d1d;padding:4px 8px">`
    + `<p style="margin:0 0 4px"><strong>${title}</strong></p>${body}</div>`;
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content,
    whisper: ChatMessage.getWhisperRecipients("GM"),
    flags: { [MOD]: { automated: true } },
  });
}

/** A roll only the GM sees. */
async function gmRoll(actor, formula, rollData, flavor) {
  const roll = await new Roll(String(formula), rollData ?? {}).evaluate();
  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor: flavor(roll.total),
    flags: { [MOD]: { automated: true } },
  }, gmOnly(game.release.generation));
  return roll;
}

/** dnd5e 6 has a message type for damage, with targets and buttons to apply it. */
const hasDamageCards = () => (game.release.generation >= 14) && ("damage" in CONFIG.ChatMessage.dataModels);

/** Describe a creature the way dnd5e stores the targets of a roll. */
function describeTarget(actor) {
  const token = tokenOf(actor)?.document;
  return { actor: actor.uuid, token: token?.uuid ?? null, name: token?.name ?? actor.name,
    img: token?.texture?.src ?? actor.img, ac: actor.system.attributes?.ac?.value ?? null };
}

/** The saving throw Combat Cards puts buttons for on the card. */
const saveAsked = ({ save }) => (save ? { save: { ability: save.ability, dc: save.dc } } : {});

/**
 * Roll damage that only the GM sees. Never applies it. On v14 it's a damage card whose targets are the creatures it hits.
 * @param {Actor} actor           Whose damage it is.
 * @param {Item|ActiveEffect} doc The ability or curse behind it, for the card's name and picture.
 * @param {object} cfg            The automation: formula, damageType, save, note.
 * @param {object} rollData
 * @param {(total: number) => string} text  What happened, without the name, starting with a small letter or a name.
 * @param {Actor[]} targets       Who takes it.
 * @param {boolean} [area]        Whether the targets are whoever is in range, to be listed.
 * @param {{value: number, type: string}[]} [amounts]  Damage that is copied instead of rolled.
 */
async function gmDamage(actor, doc, cfg, rollData, text, targets, { area = false, amounts = null } = {}) {
  const names = area ? targets.map((a) => tokenOf(a)?.name ?? a.name) : null;
  // dnd5e's own card has no place for the name, so the sentence starts with it. Combat Cards moves it to its header.
  const say = (total, card) => damageNote({ name: doc.name, text: text(total), names, note: cfg.note }, card);
  if (!hasDamageCards()) {
    if (amounts) return gmPrompt(actor, `${doc.name}: ${targets.map((a) => a.name).join(", ")}`, `<p>${damageNote({ text: text(0), names }, false)}</p>`);
    return gmRoll(actor, cfg.formula, rollData, (total) => say(total, false));
  }
  const parts = amounts ? amounts.map((d) => ({ formula: String(Math.floor(d.value)), type: d.type })) : [{ formula: String(cfg.formula), type: cfg.damageType }];
  const rolls = await Promise.all(parts.map(({ formula, type }) =>
    new CONFIG.Dice.DamageRoll(formula, rollData ?? {}, { type, types: [type].filter(Boolean) }).evaluate()));
  await ChatMessage.implementation.create({
    type: "damage",
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor: say(rolls.reduce((sum, r) => sum + r.total, 0), true),
    rolls: rolls.map((r) => r.toJSON()),
    sound: CONFIG.sounds.dice,
    system: { targets: targets.map(describeTarget), onSave: cfg.save ? (cfg.save.onSave ?? "none") : null },
    flags: { [MOD]: { automated: true }, [CARDS]: { card: { name: doc.name, img: doc.img, ...saveAsked(cfg) } } },
  }, gmOnly(game.release.generation));
}

/* ---------------- turn start / end ---------------- */

/** Aura on the monster's own turn: roll automatically (GM only), list who is in range, apply nothing. */
async function runAura(actor, item, cfg) {
  if (cfg.unlessIncapacitated && isIncapacitated(actor)) return;
  if (isDown(actor)) return;
  const token = tokenOf(actor);
  if (!token) return ui.notifications.warn(`${item.name}: no token for ${actor.name} on this scene, roll it from the sheet.`);
  const inRange = canvas.tokens.placeables
    .filter((t) => t !== token && t.actor && !isGone(t.actor) && (!cfg.radius || feetBetween(token, t) <= cfg.radius));
  await animate(cfg, token, { radius: cfg.radius });
  const where = cfg.radius ? `within ${cfg.radius} ft` : "in the area";
  await gmDamage(actor, item, cfg, item.getRollData(), (total) => `each creature ${where} ${damageText(total, cfg)}.`,
    inRange.map((t) => t.actor), { area: true });
}

/** Aura that affects other creatures on their own turn (e.g. "a creature that starts its turn within 10 feet"). */
async function runOtherAuras(actor, when) {
  if (isGone(actor)) return;
  const token = tokenOf(actor);
  for (const holder of combatActors()) {
    if (holder === actor || isDown(holder)) continue;
    for (const item of holder.items) {
      const cfg = auto(item);
      if (cfg?.type !== "aura" || !cfg.others || cfg.when !== when) continue;
      if (cfg.unlessIncapacitated && isIncapacitated(holder)) continue;
      if (cfg.radius) {
        const ht = tokenOf(holder);
        if (!ht || !token || feetBetween(ht, token) > cfg.radius) continue;
      }
      const at = when === "turnEnd" ? "ends" : "starts";
      await gmDamage(holder, item, cfg, item.getRollData(), (total) =>
        `${actor.name} ${at} its turn ${cfg.radius ? `within ${cfg.radius} ft of ${holder.name}` : "in the area"} and ${damageText(total, cfg)}.`, [actor]);
    }
  }
}

/** Curses that hurt on a turn: rolled automatically (GM only), never applied. */
async function remindTurnDamage(affected, effect, cfg) {
  const src = originActor(effect);
  if (cfg.type === "reminder") {
    await gmPrompt(src ?? affected, `${effect.name}: ${affected.name}`, `<p>${cfg.text ?? ""}</p>`);
  } else {
    await animate(cfg, tokenOf(src), { target: tokenOf(affected) });
    const whose = cfg.onSourceTurn ? (src?.name ?? "the source") : affected.name;
    const when = cfg.when === "turnEnd" ? "end" : "start";
    await gmDamage(src ?? affected, effect, cfg, src?.getRollData?.() ?? {}, (total) =>
      `it's the ${when} of ${whose}'s turn. ${affected.name} ${damageText(total, cfg)}.`, [affected]);
  }
  // v14 may already have removed an effect whose time ran out on this same turn
  if (cfg.once && effect.parent?.effects?.has(effect.id)) await effect.delete();
}

/** Invocation of Blood: roll, then move the named effect to the creature the table points at. */
async function runRotate(actor, item, cfg) {
  const roll = await gmRoll(actor, cfg.formula, actor.getRollData(), (total) => `<strong>${item.name}</strong>: rolled ${total}.`);
  const row = tableRow(cfg.table, roll.total);
  if (!row) return;
  const holders = combatActors().filter((a) => !isPlayerCharacter(a) && a.effects.some((e) => e.name === cfg.effect));
  const chosen = holders.find((a) => a.name.includes(row.name));
  if (!chosen) return gmPrompt(actor, item.name, `<p>The roll points at ${row.name}, who isn't in this combat.</p>`);
  const current = holders.find((a) => a.effects.some((e) => e.name === cfg.effect && !e.disabled));
  if (current === chosen) return gmPrompt(actor, item.name, `<p>${cfg.effect} stays on ${chosen.name}.</p>`);
  for (const a of holders) {
    const fx = a.effects.find((e) => e.name === cfg.effect);
    const disabled = a !== chosen;
    if (fx && fx.disabled !== disabled) await fx.update({ disabled });
  }
  await gmPrompt(actor, item.name, `<p>${cfg.effect} moves to <strong>${chosen.name}</strong>.</p>`);
}

/** Effects that fire at this moment: the ones on this creature, then the ones it put on others. */
function dueEffects(actor, when) {
  if (!actor) return [];
  const due = [];
  const collect = (affected, onSourceTurn) => {
    for (const effect of effectsOf(affected)) {
      const cfg = auto(effect);
      if (isOver(effect) || !firesOnTurn(cfg, when, { onSourceTurn })) continue;
      if (onSourceTurn && originActor(effect) !== actor) continue;
      due.push({ affected, effect, cfg });
    }
  };
  collect(actor, false);
  for (const other of sceneActors()) collect(other, true);
  return due;
}

async function runTurn(actor, when, due) {
  if (!actor) return;
  // the creature's own abilities
  for (const item of actor.items) {
    const cfg = auto(item);
    if (!cfg || cfg.when !== when) continue;
    if (cfg.type === "aura" && !cfg.others) await runAura(actor, item, cfg);
    else if (cfg.type === "reminder" && !isDown(actor)) await gmPrompt(actor, item.name, `<p>${cfg.text ?? ""}</p>`);
    else if (cfg.type === "rotate" && !isDown(actor)) await runRotate(actor, item, cfg);
  }
  for (const { affected, effect, cfg } of due) await remindTurnDamage(affected, effect, cfg);
  // other creatures' auras that affect this creature on its turn
  await runOtherAuras(actor, when);
}

// Remember whose turn it was, per combat, so we know who just finished (more reliable than combat.previous).
const lastTurn = new Map();
Hooks.once("ready", () => { for (const c of game.combats) lastTurn.set(c.id, c.combatant?.id); });

Hooks.on("updateCombat", async (combat, changed, options) => {
  if (!("turn" in changed) && !("round" in changed)) return;
  const prevId = lastTurn.get(combat.id) ?? combat.previous?.combatantId;
  lastTurn.set(combat.id, combat.combatant?.id);
  if (!isActiveGM() || !combat.started) return;
  if ((options?.direction ?? 1) < 0) return; // going backwards: do nothing
  try {
    const ending = prevId && prevId !== combat.combatant?.id ? combat.combatants.get(prevId)?.actor : null;
    const starting = combat.combatant?.actor;
    // Note what is due before rolling anything: v14 expires effects on the same turn change, and a curse that runs out
    // on this turn still hurts one last time.
    const atEnd = dueEffects(ending, "turnEnd"), atStart = dueEffects(starting, "turnStart");
    await runTurn(ending, "turnEnd", atEnd);
    await runTurn(starting, "turnStart", atStart);
  } catch (err) { console.error(`${MOD} | turn automation failed`, err); }
});

/* ---------------- on damage applied ---------------- */

Hooks.on("dnd5e.preCalculateDamage", (actor, damages, options) => {
  options.iccRaw = damages.map((d) => ({ value: d.value, type: d.type }));
});
Hooks.on("dnd5e.calculateDamage", (actor, damages, options) => {
  options.iccTaken = damages.map((d) => ({ value: d.value, type: d.type }));
});

Hooks.on("dnd5e.applyDamage", async (target, amount, options) => {
  if (!isActiveGM() || options?.[MOD]) return;
  const message = damageMessage(options);
  // Damage this module rolled itself sets nothing else off, or a mark would call for more damage without end.
  if (!message || message.getFlag(MOD, "automated")) return;
  try {
    const source = message.getAssociatedActor();
    const item = message.getAssociatedItem();
    if (!source || source === target) return;
    const activity = message.getAssociatedActivity?.();
    const isAttack = activityType(message) === "attack";
    const raw = realDamage(options.iccRaw);
    if (!raw.length) return;

    // Drain (applied automatically): lower the target's HP maximum by the damage of one type it took,
    // and heal the source by the same. The reduction is the sheet's "Temp Max HP" value, so the GM can edit it.
    const drain = auto(item);
    if (drain?.type === "drain") {
      const n = totalOfType(options.iccTaken, drain.damageType);
      if (n > 0) {
        // The monster heals automatically. Player characters are never changed: the GM gets the number to tell them.
        await source.applyDamage([{ value: n, type: "healing" }], { [MOD]: true });
        if (isPlayerCharacter(target)) {
          await gmPrompt(source, `${item.name}: ${target.name}`,
            `<p>${source.name} regains ${n} Hit Points. Tell ${target.name} their Hit Point maximum drops by <strong>${n}</strong> `
            + `(they lower it themselves, e.g. Temp Max HP -${n} on their sheet).</p>`);
        } else {
          const { tempmax, value } = drainedHp(target.system.attributes.hp, target.system._source.attributes.hp.tempmax, n);
          await target.update({ "system.attributes.hp.tempmax": tempmax, "system.attributes.hp.value": value }, { [MOD]: true });
          await gmPrompt(source, `${item.name}: ${target.name}`,
            `<p>${target.name}'s Hit Point maximum drops by ${n}, and ${source.name} regains ${n} Hit Points. `
            + `To undo or change it, edit ${target.name}'s Temp Max HP on their sheet.</p>`);
        }
      }
    }

    // Mirror (reminder only): if the source's attack damaged someone, tell the GM who else takes that damage.
    if (isAttack) {
      const link = raw.map((d) => `<strong>${Math.floor(d.value)} ${damageLabel(d.type)}</strong>`).join(" + ");
      for (const cursed of sceneActors()) {
        if (cursed === target) continue;
        const fx = effectsOf(cursed).find((e) => auto(e)?.type === "mirror" && !isOver(e) && originActor(e) === source);
        if (!fx) continue;
        const cfg = auto(fx);
        await animate(cfg, tokenOf(target), { target: tokenOf(cursed) });
        if (cfg.formula) {
          await gmDamage(source, fx, cfg, source.getRollData(), (total) =>
            `${source.name} hit ${target.name}, so ${cursed.name} takes <strong>${total} ${damageLabel(cfg.damageType)}</strong> damage.`, [cursed]);
        } else {
          await gmDamage(source, fx, cfg, {}, () =>
            `${source.name} hit ${target.name} with ${item?.name ?? "an attack"}. ${cursed.name} is cursed and takes the same damage: ${link} `
            + `(before ${cursed.name}'s own resistances).`, [cursed], { amounts: raw });
        }
      }
    }

    // Marked (reminder only): extra damage whenever the source damages this creature.
    for (const fx of effectsOf(target)) {
      const cfg = auto(fx);
      if (cfg?.type !== "marked" || isOver(fx) || originActor(fx) !== source) continue;
      await gmDamage(source, fx, cfg, source.getRollData(), (total) =>
        `${target.name} takes an extra <strong>${total} ${damageLabel(cfg.damageType)}</strong> damage.`, [target]);
    }

    // Retaliate (reminder only): the attacker takes damage for hitting this creature.
    if (isAttack) {
      const melee = activity?.attack?.type?.value === "melee";
      for (const it of target.items) {
        const cfg = auto(it);
        if (cfg?.type !== "retaliate" || (cfg.melee && !melee)) continue;
        await gmDamage(target, it, cfg, it.getRollData(), (total) =>
          `${source.name} hit ${target.name}${cfg.melee ? " in melee" : ""} and takes <strong>${total} ${damageLabel(cfg.damageType)}</strong> damage.`, [source]);
      }
    }
  } catch (err) { console.error(`${MOD} | damage automation failed`, err); }
});

/* ---------------- dropping to 0 HP, healing ---------------- */

/** Revive (Putricide's Unstable Mutation): catch the update that would drop the monster to 0 HP. */
Hooks.on("preUpdateActor", (actor, changed, options, userId) => {
  if (userId !== game.user.id || !game.user.isGM || !setting("enabled")) return;
  const hpNew = foundry.utils.getProperty(changed, "system.attributes.hp.value");
  if (hpNew === undefined || hpNew > 0) return;
  const item = actor.items.find((i) => auto(i)?.type === "revive" && (i.system.uses?.value ?? 1) > 0);
  if (!item) return;
  const cfg = auto(item);
  foundry.utils.setProperty(changed, "system.attributes.hp.value", cfg.hp);
  for (const r of cfg.restore ?? []) foundry.utils.setProperty(changed, `system.resources.${r}.spent`, 0);
  if (cfg.img) foundry.utils.setProperty(changed, "img", cfg.img);
  setTimeout(() => afterRevive(actor, item, cfg), 0);
});

async function afterRevive(actor, item, cfg) {
  try {
    if (item.system.uses?.max) await item.update({ "system.uses.spent": (item.system.uses.spent ?? 0) + 1 });
    if (cfg.img) for (const t of actor.getActiveTokens(false, true)) await t.update({ "texture.src": cfg.img });
    await gmPrompt(actor, `${item.name}!`, `<p>${actor.name} doesn't drop: his Hit Points reset to ${cfg.hp}${(cfg.restore ?? []).length ? " and his Legendary Resistances are restored" : ""}.</p>${cfg.text ? `<p>${cfg.text}</p>` : ""}`);
  } catch (err) { console.error(`${MOD} | revive failed`, err); }
}

Hooks.on("updateActor", async (actor, changed, options) => {
  if (!isActiveGM()) return;
  const hp = foundry.utils.getProperty(changed, "system.attributes.hp.value");
  if (hp === undefined) return;
  try {
    if (hp === 0) await onDropped(actor);
    else await checkNoHeal(actor, hp, options?.dnd5e?.hp?.value);
  } catch (err) { console.error(`${MOD} | hp automation failed`, err); }
});

async function onDropped(actor) {
  // Fallback for revive, in case the pre-update hook didn't catch it (e.g. an unlinked token).
  const revive = actor.items.find((i) => auto(i)?.type === "revive" && (i.system.uses?.value ?? 1) > 0);
  if (revive) {
    const cfg = auto(revive);
    const upd = { "system.attributes.hp.value": cfg.hp };
    for (const r of cfg.restore ?? []) upd[`system.resources.${r}.spent`] = 0;
    if (cfg.img) upd.img = cfg.img;
    await actor.update(upd);
    await afterRevive(actor, revive, cfg);
    return;
  }
  // curses this creature placed end
  for (const other of sceneActors()) {
    const ids = other.effects.filter((e) => auto(e)?.endsOnSourceDeath && originActor(e) === actor).map((e) => e.id);
    if (ids.length) {
      await other.deleteEmbeddedDocuments("ActiveEffect", ids);
      await gmPrompt(actor, `${actor.name} has fallen`, `<p>Curses on ${other.name} have ended.</p>`);
    }
  }
  // notes on effects this creature carried (e.g. Mark of the Fallen Champion)
  for (const fx of effectsOf(actor)) {
    const cfg = auto(fx);
    if (cfg?.onDeath) await gmPrompt(originActor(fx) ?? actor, `${fx.name}: ${actor.name} dropped`, `<p>${cfg.onDeath}</p>`);
  }
  // death bursts
  for (const item of actor.items) {
    const cfg = auto(item);
    if (cfg?.type !== "onDeath") continue;
    const token = tokenOf(actor);
    const inRange = token ? canvas.tokens.placeables.filter((t) => t !== token && t.actor && !isGone(t.actor) && feetBetween(token, t) <= cfg.radius) : [];
    await animate(cfg, token, { radius: cfg.radius });
    await gmDamage(actor, item, cfg, item.getRollData(), (total) =>
      `${actor.name} explodes. Each creature within ${cfg.radius} ft ${damageText(total, cfg)}.`, inRange.map((t) => t.actor), { area: true });
  }
}

/** Life Suppression: warn the GM when a creature near the monster regains Hit Points. */
async function checkNoHeal(actor, hp, before) {
  if (before === undefined || hp <= before || !game.combat?.started) return;
  const token = tokenOf(actor);
  if (!token) return;
  for (const holder of combatActors()) {
    if (holder === actor || isDown(holder)) continue;
    const item = holder.items.find((i) => auto(i)?.type === "noHeal");
    if (!item) continue;
    const ht = tokenOf(holder);
    if (!ht || feetBetween(ht, token) > auto(item).radius) continue;
    await gmPrompt(holder, `${item.name}: ${actor.name}`,
      `<p>${actor.name} just regained ${hp - before} Hit Points within ${auto(item).radius} ft of ${holder.name}, which shouldn't happen. Ask them to undo it.</p>`);
  }
}

/* ---------------- linked curses ---------------- */

Hooks.on("updateToken", async (doc, changed) => {
  if (!isActiveGM() || !("x" in changed || "y" in changed)) return;
  // let the token finish moving on the canvas first
  setTimeout(() => checkLinks().catch((err) => console.error(`${MOD} | link check failed`, err)), 600);
});

async function checkLinks() {
  if (!canvas.ready) return;
  const groups = new Map();
  for (const token of canvas.tokens.placeables) {
    for (const e of token.actor?.effects ?? []) {
      const cfg = auto(e);
      if (!cfg?.link || isOver(e)) continue;
      const key = `${originActor(e)?.uuid}|${e.name}`;
      if (!groups.has(key)) groups.set(key, { range: cfg.link, members: [] });
      groups.get(key).members.push({ token, effect: e });
    }
  }
  for (const { range, members } of groups.values()) {
    if (members.length < 2) continue;
    const allClose = allWithin(members, range, (a, b) => feetBetween(a.token, b.token));
    if (!allClose) continue;
    for (const { token, effect } of members) await token.actor.deleteEmbeddedDocuments("ActiveEffect", [effect.id]);
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: originActor(members[0].effect) }),
      content: `<p><strong>${members[0].effect.name}</strong> is broken: ${members.map((m) => m.token.name).join(", ")} stand together.</p>`,
      flags: { [MOD]: { automated: true } },
    });
  }
}

/* ---------------- run a world macro when a flagged item is used ---------------- */
// Item flag: flags["icc-automation"].auto = { type: "macro", macro: "ICC: Marrow Siphon" }
// After any activity of that item is used by a GM, runs the named world macro with { actor, token, item, activity }.
// The hook fires on the client of whoever used the item, so this only acts when that user is a GM.
Hooks.on("dnd5e.postUseActivity", (activity, usageConfig, results) => {
  try {
    if (!game.user.isGM || !setting("enabled")) return;
    const item = activity?.item;
    const cfg = auto(item);
    if (cfg?.type !== "macro" || !cfg.macro) return;
    const macro = game.macros.getName(cfg.macro);
    if (!macro) return ui.notifications.warn(`${item.name}: no macro called "${cfg.macro}" in the Macro Directory.`);
    const actor = item.actor;
    const token = actor?.token?.object ?? actor?.getActiveTokens?.(true)?.[0] ?? null;
    macro.execute({ actor, token, item, activity });
  } catch (err) { console.error(`${MOD} | macro hook failed`, err); }
});
