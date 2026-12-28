/**
 * The module's decisions, with no Foundry globals, so `node --test` can cover them.
 * The document helpers read both dnd5e 5.x (Foundry v13) and dnd5e 6.x (Foundry v14) data.
 */

/**
 * A token's footprint in pixels, at the position saved in its data. While a token is moving, Foundry animates
 * `x` and `y`, and only the source data already holds the destination.
 */
export function footprint(tokenDocument, gridSize) {
  const { x, y } = tokenDocument._source ?? tokenDocument;
  return { x, y, width: tokenDocument.width * gridSize, height: tokenDocument.height * gridSize };
}

/** Distance in feet between two footprints, edge to edge, counting adjacent squares as one square's distance. */
export function feetBetweenFootprints(a, b, { size, distance }) {
  const dx = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width));
  const dy = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));
  return (Math.round(Math.max(dx, dy) / size) + 1) * distance;
}

/**
 * Whether a creature is dead, not just down. Characters (and NPCs marked as important) lie at 0 hit points until a third
 * failed death save. Any other NPC dies at 0, unless it was knocked unconscious.
 */
export function isDead({ type, important = false, hp, failures = 0, statuses }) {
  if (statuses?.has("dead")) return true;
  if ((hp ?? 1) > 0) return false;
  return type === "character" || important ? failures >= 3 : !statuses?.has("unconscious");
}

/** The chat message that damage was applied from. dnd5e passes it under either name. */
export function damageMessage(options) {
  return [options?.origin, options?.originatingMessage].find((m) => typeof m?.getAssociatedItem === "function") ?? null;
}

/** The type of the activity behind a chat message: in the message's system data in dnd5e 6, in a flag before that. */
export function activityType(message) {
  return message?.system?.activity?.type ?? message?.getFlag?.("dnd5e", "activity.type") ?? null;
}

/**
 * What an effect came from. dnd5e 6 keeps separate origins (activity, item, actor) and can work out the actor itself.
 * Before that there is only `origin`, whose document can be anything the actor owns.
 */
export function sourceActor(effect, { resolve, isActor }) {
  const known = effect?.getSourceActor?.();
  if (known) return known;
  let doc = effect?.origin ? resolve(effect.origin) : null;
  while (doc && !isActor(doc)) doc = doc.parent;
  return doc ?? null;
}

/** Foundry v14 keeps an effect whose time is up on the actor, marked as expired, until combat ends. */
export const isOver = (effect) => !!effect.disabled || effect.duration?.expired === true;

/** Does this effect's config fire at this moment, on the affected creature's turn or on its source's? */
export function firesOnTurn(cfg, when, { onSourceTurn }) {
  return ["turnDamage", "reminder"].includes(cfg?.type) && cfg.when === when && !!cfg.onSourceTurn === onSourceTurn;
}

/** The damage of one type in a list of { value, type }. */
export function totalOfType(damages, type) {
  return (damages ?? []).filter((d) => d.type === type && d.value > 0).reduce((sum, d) => sum + d.value, 0);
}

/** The damage that was rolled, without healing, temporary hit points or untyped amounts. */
export function realDamage(damages) {
  return (damages ?? []).filter((d) => d.value > 0 && d.type && !["healing", "temphp"].includes(d.type));
}

/**
 * Lower a creature's hit point maximum by n. dnd5e's own "maximum" damage type also shifts current hit points, which
 * revived creatures already at 0. Here current hit points only ever go down, to fit the new maximum.
 */
export function drainedHp(hp, sourceTempMax, n) {
  const max = hp.effectiveMax ?? (hp.max + (hp.tempmax ?? 0));
  return { tempmax: (sourceTempMax ?? 0) - n, value: Math.min(hp.value, Math.max(0, max - n)) };
}

/** The row of a { min, max, name } table that a roll lands on. */
export const tableRow = (table, total) => (table ?? []).find((r) => total >= r.min && total <= r.max) ?? null;

/** Is every member within range of every other one? */
export function allWithin(members, range, distance) {
  return members.every((a, i) => members.every((b, j) => i === j || distance(a, b) <= range));
}

/** "takes 12 Poison damage" or "makes a DC 17 Constitution saving throw: on a failure 12 Poison damage, half (6) on a success". */
export function damageText(total, cfg, { damageLabel, abilityLabel }) {
  const dmg = `<strong>${total} ${damageLabel(cfg.damageType)}</strong> damage`;
  if (!cfg.save) return `takes ${dmg}`;
  const ok = cfg.save.onSave === "half" ? `, half (${Math.floor(total / 2)}) on a success` : ", none on a success";
  return `makes a <strong>DC ${cfg.save.dc} ${abilityLabel(cfg.save.ability)}</strong> saving throw: on a failure ${dmg}${ok}`;
}

/**
 * What a damage roll says. A card already shows the creatures it hits and whether damage was applied. In a plain message it
 * says all of that itself.
 * @param {object} parts
 * @param {string} [parts.name]     The ability or curse, unless it's shown beside this text.
 * @param {string} parts.text       What happened.
 * @param {string[]|null} [parts.names]  Everyone in range, when that is what decides who is hit.
 * @param {string} [parts.note]     The GM's own note from the ability's config.
 * @param {boolean} card
 */
export function damageNote({ name, text, names, note }, card) {
  const extra = note ? ` ${note}` : "";
  if (card) return `${name ? `<strong>${name}</strong>: ` : ""}${text.charAt(0).toUpperCase()}${text.slice(1)}${names && !names.length ? " No one is in range." : ""}${extra}`;
  const range = names ? ` In range: ${names.join(", ") || "no one"}.` : "";
  return `${name ? `<strong>${name}</strong>: ` : ""}${text}${range}${extra} <em>Not applied.</em>`;
}

/** Options that make `Roll#toMessage` visible to the GM only. v14 renamed roll modes to message modes. */
export const gmOnly = (generation) => (generation >= 14 ? { messageMode: "gm" } : { rollMode: "gmroll" });
