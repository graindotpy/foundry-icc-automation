import { test } from "node:test";
import assert from "node:assert/strict";
import * as R from "../scripts/rules.mjs";

const grid = { size: 100, distance: 5 };
const sq = (col, row, w = 1, h = w) => ({ x: col * 100, y: row * 100, width: w * 100, height: h * 100 });
const feet = (a, b) => R.feetBetweenFootprints(a, b, grid);

test("adjacent creatures are 5 ft apart, diagonals included", () => {
  assert.equal(feet(sq(0, 0), sq(1, 0)), 5);
  assert.equal(feet(sq(0, 0), sq(1, 1)), 5);
  assert.equal(feet(sq(0, 0), sq(3, 1)), 15);
});

test("distance is measured from the edge of a big creature, either way round", () => {
  const boss = sq(5, 5, 3);
  assert.equal(feet(boss, sq(8, 6)), 5);
  assert.equal(feet(boss, sq(4, 6)), 5);
  assert.equal(feet(sq(11, 6), boss), 20);
  assert.equal(feet(boss, sq(6, 6)), 5);
});

test("a moving token counts at its destination, not where the animation has got to", () => {
  const doc = { x: 130, y: 20, width: 1, height: 1, _source: { x: 700, y: 100 } };
  assert.deepEqual(R.footprint(doc, 100), { x: 700, y: 100, width: 100, height: 100 });
  assert.deepEqual(R.footprint({ x: 0, y: 0, width: 2, height: 1 }, 50), { x: 0, y: 0, width: 100, height: 50 });
});

test("down isn't dead", () => {
  const none = new Set(), dead = new Set(["dead"]), out = new Set(["unconscious"]);
  assert.equal(R.isDead({ type: "character", hp: 0, statuses: none }), false);
  assert.equal(R.isDead({ type: "character", hp: 0, failures: 2, statuses: out }), false);
  assert.equal(R.isDead({ type: "character", hp: 0, failures: 3, statuses: out }), true);
  assert.equal(R.isDead({ type: "character", hp: 0, statuses: dead }), true);
  assert.equal(R.isDead({ type: "npc", hp: 0, statuses: none }), true);
  assert.equal(R.isDead({ type: "npc", hp: 0, statuses: out }), false);
  assert.equal(R.isDead({ type: "npc", important: true, hp: 0, statuses: none }), false);
  assert.equal(R.isDead({ type: "npc", hp: 5, statuses: none }), false);
  assert.equal(R.isDead({ type: "vehicle", hp: undefined, statuses: undefined }), false);
});

test("the damage message is found under either option name", () => {
  const m = { getAssociatedItem() {} };
  assert.equal(R.damageMessage({ origin: m }), m);
  assert.equal(R.damageMessage({ originatingMessage: m }), m);
  assert.equal(R.damageMessage({ origin: { uuid: "Region.x" }, originatingMessage: m }), m);
  assert.equal(R.damageMessage({}), null);
  assert.equal(R.damageMessage(undefined), null);
});

test("the activity type is read from dnd5e 6 system data or the dnd5e 5 flag", () => {
  const flag = (type) => (scope, key) => (scope === "dnd5e" && key === "activity.type" ? type : undefined);
  assert.equal(R.activityType({ system: { activity: { type: "attack" } }, getFlag: flag(undefined) }), "attack");
  assert.equal(R.activityType({ system: {}, getFlag: flag("attack") }), "attack");
  assert.equal(R.activityType({ system: { activity: null }, getFlag: flag(undefined) }), null);
});

test("an effect's source is dnd5e 6's source actor, else the actor above its origin", () => {
  const isActor = (d) => d?.kind === "actor";
  const boss = { kind: "actor" };
  const effectOnItem = { kind: "effect", parent: { kind: "item", parent: boss } };
  const resolve = (uuid) => (uuid === "fx" ? effectOnItem : null);
  assert.equal(R.sourceActor({ getSourceActor: () => boss, origin: null }, { resolve, isActor }), boss);
  assert.equal(R.sourceActor({ getSourceActor: () => null, origin: "fx" }, { resolve, isActor }), boss);
  assert.equal(R.sourceActor({ origin: "fx" }, { resolve, isActor }), boss);
  assert.equal(R.sourceActor({ origin: "gone" }, { resolve, isActor }), null);
  assert.equal(R.sourceActor({ origin: null }, { resolve, isActor }), null);
});

test("disabled and expired effects are over; v13 durations have no expired mark", () => {
  assert.equal(R.isOver({ disabled: true }), true);
  assert.equal(R.isOver({ disabled: false, duration: { expired: true } }), true);
  assert.equal(R.isOver({ disabled: false, duration: { expired: false } }), false);
  assert.equal(R.isOver({ disabled: false, duration: { rounds: 1, remaining: 0 } }), false);
});

test("turn effects fire once, at their own moment", () => {
  const own = { type: "turnDamage", when: "turnStart" };
  const source = { type: "reminder", when: "turnEnd", onSourceTurn: true };
  assert.equal(R.firesOnTurn(own, "turnStart", { onSourceTurn: false }), true);
  assert.equal(R.firesOnTurn(own, "turnStart", { onSourceTurn: true }), false);
  assert.equal(R.firesOnTurn(own, "turnEnd", { onSourceTurn: false }), false);
  assert.equal(R.firesOnTurn(source, "turnEnd", { onSourceTurn: true }), true);
  assert.equal(R.firesOnTurn({ type: "mirror", when: "turnStart" }, "turnStart", { onSourceTurn: false }), false);
  assert.equal(R.firesOnTurn(null, "turnStart", { onSourceTurn: false }), false);
});

test("drain counts only its own damage type, and healing is never mirrored", () => {
  const dmg = [{ value: 7, type: "necrotic" }, { value: 5, type: "piercing" }, { value: 3, type: "necrotic" }, { value: -4, type: "healing" }];
  assert.equal(R.totalOfType(dmg, "necrotic"), 10);
  assert.equal(R.totalOfType(undefined, "necrotic"), 0);
  assert.deepEqual(R.realDamage([...dmg, { value: 9, type: "healing" }, { value: 2, type: "temphp" }, { value: 1 }]).map((d) => d.value), [7, 5, 3]);
  assert.deepEqual(R.realDamage(undefined), []);
});

test("a drain lowers the maximum and never raises current hit points", () => {
  assert.deepEqual(R.drainedHp({ value: 40, max: 50, effectiveMax: 50 }, 0, 8), { tempmax: -8, value: 40 });
  assert.deepEqual(R.drainedHp({ value: 50, max: 50, effectiveMax: 50 }, null, 8), { tempmax: -8, value: 42 });
  assert.deepEqual(R.drainedHp({ value: 0, max: 50, effectiveMax: 50 }, 0, 8), { tempmax: -8, value: 0 });
  assert.deepEqual(R.drainedHp({ value: 40, max: 50, effectiveMax: 40 }, -10, 8), { tempmax: -18, value: 32 });
  assert.deepEqual(R.drainedHp({ value: 5, max: 50, effectiveMax: 5 }, -45, 20), { tempmax: -65, value: 0 });
});

test("a table roll picks its row", () => {
  const table = [{ min: 1, max: 2, name: "A" }, { min: 3, max: 4, name: "B" }];
  assert.equal(R.tableRow(table, 2).name, "A");
  assert.equal(R.tableRow(table, 3).name, "B");
  assert.equal(R.tableRow(table, 5), null);
  assert.equal(R.tableRow(undefined, 1), null);
});

test("linked creatures must all be close to each other", () => {
  const line = (a, b) => Math.abs(a - b);
  assert.equal(R.allWithin([0, 5, 3], 5, line), true);
  assert.equal(R.allWithin([0, 5, 10], 5, line), false);
});

test("damage wording, with and without a save", () => {
  const labels = { damageLabel: () => "Poison", abilityLabel: () => "Constitution" };
  assert.equal(R.damageText(12, { damageType: "poison" }, labels), "takes <strong>12 Poison</strong> damage");
  assert.match(R.damageText(13, { damageType: "poison", save: { ability: "con", dc: 17, onSave: "half" } }, labels),
    /DC 17 Constitution<\/strong> saving throw: on a failure .*13 Poison.*half \(6\) on a success/);
  assert.match(R.damageText(13, { damageType: "poison", save: { ability: "con", dc: 17, onSave: "none" } }, labels), /none on a success/);
});

test("GM-only rolls use each Foundry version's own option", () => {
  assert.deepEqual(R.gmOnly(13), { rollMode: "gmroll" });
  assert.deepEqual(R.gmOnly(14), { messageMode: "gm" });
});

test("a damage card's text leaves out what the card shows", () => {
  const parts = { name: "Shroud", text: "each creature within 20 ft takes 9 Psychic damage.", names: ["Jaina", "Uther"], note: "Magical." };
  assert.equal(R.damageNote(parts, true), "<strong>Shroud</strong>: Each creature within 20 ft takes 9 Psychic damage. Magical.");
  assert.equal(R.damageNote({ ...parts, name: "" }, true), "Each creature within 20 ft takes 9 Psychic damage. Magical.");
  assert.equal(R.damageNote({ ...parts, name: "", names: [] }, true), "Each creature within 20 ft takes 9 Psychic damage. No one is in range. Magical.");
  assert.equal(R.damageNote(parts, false),
    "<strong>Shroud</strong>: each creature within 20 ft takes 9 Psychic damage. In range: Jaina, Uther. Magical. <em>Not applied.</em>");
  assert.equal(R.damageNote({ name: "Slime", text: "Uther takes 3." }, false), "<strong>Slime</strong>: Uther takes 3. <em>Not applied.</em>");
});
