/**
 * Icecrown Citadel Automation (Foundry v13, dnd5e 5.x)
 *
 * Only runs on the active GM's client, so players' screens and controls are unchanged.
 * Only acts on items and effects that carry an "icc-automation" flag, so nothing else in
 * the world is touched. Uses hooks only (no wrapping), so it can't clash with other modules.
 *
 * Design rule: the module rolls and reminds, it never changes a player character's HP. Rolls and
 * reminders go to the GM, who tells players what to apply. Automatic changes are limited to monsters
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
const MOD = "icc-automation";
const INCAPACITATING = ["incapacitated", "paralyzed", "petrified", "stunned", "unconscious"];

const setting = (key) => game.settings.get(MOD, key);
const isActiveGM = () => game.user === game.users.activeGM && setting("enabled");
const auto = (doc) => doc?.getFlag?.(MOD, "auto") ?? null;
const log = (...args) => console.log(`${MOD} |`, ...args);

Hooks.once("init", () => {
  const reg = (key, name, hint, def) => game.settings.register(MOD, key, { name, hint, scope: "world", config: true, type: Boolean, default: def });
  reg("enabled", "Enable Icecrown Citadel automation", "Turn every automation in this module on or off.", true);
  reg("animations", "Play JB2A animations", "Uses Sequencer and JB2A when they are active.", true);
});

/* ---------------- helpers ---------------- */

function tokenOf(actor) {
  if (!canvas.ready || !actor) return null;
  return actor.token?.object ?? actor.getActiveTokens(true)[0] ?? null;
}

/** Distance in feet between two tokens, edge to edge, counting adjacent squares as 5 ft. */
function feetBetween(a, b) {
  const size = canvas.grid.size, dist = canvas.grid.distance;
  const ra = a.document.width * size / 2, rb = b.document.width * size / 2;
  const ha = a.document.height * size / 2, hb = b.document.height * size / 2;
  const dx = Math.max(0, Math.abs(a.center.x - b.center.x) - ra - rb);
  const dy = Math.max(0, Math.abs(a.center.y - b.center.y) - ha - hb);
  const gap = Math.round(Math.max(dx, dy) / size);
  return (gap + 1) * dist;
}

const isPlayerCharacter = (actor) => actor?.type === "character" || !!actor?.hasPlayerOwner;
const isDown = (actor) => (actor?.system?.attributes?.hp?.value ?? 1) <= 0;
const isIncapacitated = (actor) => INCAPACITATING.some((s) => actor.statuses?.has(s)) || isDown(actor);
const effectsOf = (actor) => actor?.appliedEffects ?? actor?.effects ?? [];

function originActor(effect) {
  let o = effect.origin ? fromUuidSync(effect.origin, { strict: false }) : null;
  while (o && !(o instanceof Actor)) o = o.parent;
  return o ?? null;
}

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

/** "takes 12 Poison damage" or "makes a DC 17 Constitution save: on a failure 12 Poison damage, half on a success". */
function damageText(total, cfg) {
  const dmg = `<strong>${total} ${damageLabel(cfg.damageType)}</strong> damage`;
  if (!cfg.save) return `takes ${dmg}`;
  const ok = cfg.save.onSave === "half" ? `, half (${Math.floor(total / 2)}) on a success` : ", none on a success";
  return `makes a <strong>DC ${cfg.save.dc} ${abilityLabel(cfg.save.ability)}</strong> saving throw: on a failure ${dmg}${ok}`;
}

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
  }, { rollMode: CONST.DICE_ROLL_MODES.PRIVATE });
  return roll;
}

const noteHtml = (cfg) => (cfg.note ? ` ${cfg.note}` : "");

/* ---------------- turn start / end ---------------- */

/** Aura on the monster's own turn: roll automatically (GM only), list who is in range, apply nothing. */
async function runAura(actor, item, cfg) {
  if (cfg.unlessIncapacitated && isIncapacitated(actor)) return;
  if (isDown(actor)) return;
  const token = tokenOf(actor);
  if (!token) return ui.notifications.warn(`${item.name}: no token for ${actor.name} on this scene, roll it from the sheet.`);
  const inRange = canvas.tokens.placeables
    .filter((t) => t !== token && t.actor && !isDown(t.actor) && (!cfg.radius || feetBetween(token, t) <= cfg.radius));
  await animate(cfg, token, { radius: cfg.radius });
  const names = inRange.length ? inRange.map((t) => t.name).join(", ") : "no one";
  const where = cfg.radius ? `within ${cfg.radius} ft` : "in the area";
  await gmRoll(actor, cfg.formula, item.getRollData(), (total) =>
    `<strong>${item.name}</strong>: each creature ${where} ${damageText(total, cfg)}. In range: ${names}.${noteHtml(cfg)} <em>Not applied.</em>`);
}

/** Aura that affects other creatures on their own turn (e.g. "a creature that starts its turn within 10 feet"). */
async function runOtherAuras(actor, when) {
  if (isDown(actor)) return;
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
      await gmRoll(holder, cfg.formula, item.getRollData(), (total) =>
        `<strong>${item.name}</strong>: ${actor.name} ${at} its turn ${cfg.radius ? `within ${cfg.radius} ft of ${holder.name}` : "in the area"} `
        + `and ${damageText(total, cfg)}.${noteHtml(cfg)} <em>Not applied.</em>`);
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
    await gmRoll(src ?? affected, cfg.formula, src?.getRollData?.() ?? {}, (total) =>
      `<strong>${effect.name}</strong>: it's the ${when} of ${whose}'s turn. ${affected.name} ${damageText(total, cfg)}.${noteHtml(cfg)} <em>Not applied.</em>`);
  }
  if (cfg.once) await effect.delete();
}

/** Invocation of Blood: roll, then move the named effect to the creature the table points at. */
async function runRotate(actor, item, cfg) {
  const roll = await gmRoll(actor, cfg.formula, actor.getRollData(), (total) => `<strong>${item.name}</strong>: rolled ${total}.`);
  const row = (cfg.table ?? []).find((r) => roll.total >= r.min && roll.total <= r.max);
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

async function runTurn(combatant, when) {
  const actor = combatant?.actor;
  if (!actor) return;
  // the creature's own abilities
  for (const item of actor.items) {
    const cfg = auto(item);
    if (!cfg || cfg.when !== when) continue;
    if (cfg.type === "aura" && !cfg.others) await runAura(actor, item, cfg);
    else if (cfg.type === "reminder" && !isDown(actor)) await gmPrompt(actor, item.name, `<p>${cfg.text ?? ""}</p>`);
    else if (cfg.type === "rotate" && !isDown(actor)) await runRotate(actor, item, cfg);
  }
  // effects on this creature that trigger on its own turn
  for (const effect of [...effectsOf(actor)]) {
    const cfg = auto(effect);
    if (!["turnDamage", "reminder"].includes(cfg?.type) || cfg.when !== when || cfg.onSourceTurn || effect.disabled) continue;
    await remindTurnDamage(actor, effect, cfg);
  }
  // effects this creature put on others that trigger on this creature's turn
  for (const other of sceneActors()) {
    for (const effect of [...effectsOf(other)]) {
      const cfg = auto(effect);
      if (!["turnDamage", "reminder"].includes(cfg?.type) || !cfg.onSourceTurn || cfg.when !== when || effect.disabled) continue;
      if (originActor(effect) !== actor) continue;
      await remindTurnDamage(other, effect, cfg);
    }
  }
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
    if (prevId && prevId !== combat.combatant?.id) await runTurn(combat.combatants.get(prevId), "turnEnd");
    await runTurn(combat.combatant, "turnStart");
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
  const message = options?.origin ?? options?.originatingMessage;
  if (!message?.getAssociatedItem) return;
  try {
    const source = message.getAssociatedActor();
    const item = message.getAssociatedItem();
    if (!source || source === target) return;
    const activity = message.getAssociatedActivity?.();
    const isAttack = message.getFlag("dnd5e", "activity.type") === "attack";
    const raw = (options.iccRaw ?? []).filter((d) => d.value > 0 && d.type && d.type !== "healing" && d.type !== "temphp");
    if (!raw.length) return;

    // Drain (applied automatically): lower the target's HP maximum by the damage of one type it took,
    // and heal the source by the same. The reduction is the sheet's "Temp Max HP" value, so the GM can edit it.
    const drain = auto(item);
    if (drain?.type === "drain") {
      const n = (options.iccTaken ?? []).filter((d) => d.type === drain.damageType && d.value > 0).reduce((s, d) => s + d.value, 0);
      if (n > 0) {
        // The monster heals automatically. Player characters are never changed: the GM gets the number to tell them.
        await source.applyDamage([{ value: n, type: "healing" }], { [MOD]: true });
        if (isPlayerCharacter(target)) {
          await gmPrompt(source, `${item.name}: ${target.name}`,
            `<p>${source.name} regains ${n} Hit Points. Tell ${target.name} their Hit Point maximum drops by <strong>${n}</strong> `
            + `(they lower it themselves, e.g. Temp Max HP -${n} on their sheet).</p>`);
        } else {
          // Lower the maximum directly. dnd5e's "maximum" damage type also shifts current HP, which revived
          // creatures already at 0 HP. Current HP only ever goes down here (capped to the new maximum).
          const hp = target.system.attributes.hp;
          const tempmax = (target.system._source.attributes.hp.tempmax ?? 0) - n;
          const value = Math.min(hp.value, Math.max(0, hp.max - n));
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
        const fx = effectsOf(cursed).find((e) => auto(e)?.type === "mirror" && !e.disabled && originActor(e) === source);
        if (!fx) continue;
        const cfg = auto(fx);
        await animate(cfg, tokenOf(target), { target: tokenOf(cursed) });
        if (cfg.formula) {
          await gmRoll(source, cfg.formula, source.getRollData(), (total) =>
            `<strong>${fx.name}</strong>: ${source.name} hit ${target.name}, so ${cursed.name} takes <strong>${total} ${damageLabel(cfg.damageType)}</strong> damage. <em>Not applied.</em>`);
        } else {
          await gmPrompt(source, `${fx.name}: ${cursed.name}`,
            `<p>${source.name} hit ${target.name} with ${item.name}. ${cursed.name} is cursed and takes the same damage: ${link} `
            + `(before ${cursed.name}'s own resistances). <em>Not applied.</em></p>`);
        }
      }
    }

    // Marked (reminder only): extra damage whenever the source damages this creature.
    for (const fx of effectsOf(target)) {
      const cfg = auto(fx);
      if (cfg?.type !== "marked" || fx.disabled || originActor(fx) !== source) continue;
      await gmRoll(source, cfg.formula, source.getRollData(), (total) =>
        `<strong>${fx.name}</strong>: ${target.name} takes an extra <strong>${total} ${damageLabel(cfg.damageType)}</strong> damage. <em>Not applied.</em>`);
    }

    // Retaliate (reminder only): the attacker takes damage for hitting this creature.
    if (isAttack) {
      const melee = activity?.attack?.type?.value === "melee";
      for (const it of target.items) {
        const cfg = auto(it);
        if (cfg?.type !== "retaliate" || (cfg.melee && !melee)) continue;
        await gmRoll(target, cfg.formula, it.getRollData(), (total) =>
          `<strong>${it.name}</strong>: ${source.name} hit ${target.name}${cfg.melee ? " in melee" : ""} and takes `
          + `<strong>${total} ${damageLabel(cfg.damageType)}</strong> damage.${noteHtml(cfg)} <em>Not applied.</em>`);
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
    const inRange = token ? canvas.tokens.placeables.filter((t) => t !== token && t.actor && !isDown(t.actor) && feetBetween(token, t) <= cfg.radius) : [];
    const names = inRange.length ? inRange.map((t) => t.name).join(", ") : "no one";
    await animate(cfg, token, { radius: cfg.radius });
    await gmRoll(actor, cfg.formula, item.getRollData(), (total) =>
      `<strong>${item.name}</strong>: ${actor.name} explodes. Each creature within ${cfg.radius} ft ${damageText(total, cfg)}. In range: ${names}. <em>Not applied.</em>`);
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
      if (!cfg?.link) continue;
      const key = `${originActor(e)?.uuid}|${e.name}`;
      if (!groups.has(key)) groups.set(key, { range: cfg.link, members: [] });
      groups.get(key).members.push({ token, effect: e });
    }
  }
  for (const { range, members } of groups.values()) {
    if (members.length < 2) continue;
    const allClose = members.every((a) => members.every((b) => a === b || feetBetween(a.token, b.token) <= range));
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
