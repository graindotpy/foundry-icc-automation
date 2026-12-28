/**
 * Live test of [Grainserver] Icecrown Citadel Automation on a private Foundry instance managed by FoundryKeeper's
 * fk-live tool (Adam-PC: ~/Documents/FoundryKeeper/live-test). Needs no LegendKeeper access. Runs on Foundry v13
 * (dnd5e 5.x) and v14 (dnd5e 6.x) instances alike: the checks are the same, so both versions must behave the same.
 *
 *   node tests/live/run-live.mjs [instance=ic1]
 *
 * Creates the instance on first use (a copy of the test world, with the FoundryKeeper module removed so nothing talks
 * to LegendKeeper), links this checkout in as the icc-automation module, holds the instance's test lock, runs the
 * checks in a headless Chrome as GM user claude2, then stops the server again.
 *
 * The creatures are made up here, with the same kinds of flags the Icecrown Citadel monsters carry. Damage is applied
 * with the buttons on dnd5e's own chat cards, and curses through the card's own effect list, so the data the module
 * reads is what a real game produces.
 *
 * Env: FK_LIVE_HOME, FOUNDRY_USER (default claude2), HEADED=1, KEEP_UP=1 (leave the server running),
 *      SHOTS (screenshot folder, default <FK_LIVE_HOME>/icc-automation-shots).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = resolve(HERE, "../..");
const HOME = resolve(process.env.FK_LIVE_HOME ?? join(homedir(), "Documents/FoundryKeeper/live-test"));
const FK = join(HOME, "repo/tools/live/fk-live.mjs");
const NAME = process.argv[2] ?? "ic1";
const INST = join(HOME, "instances", NAME);
const SHOTS = resolve(process.env.SHOTS ?? join(HOME, "icc-automation-shots"));
const USER = process.env.FOUNDRY_USER ?? "claude2";
const MOD = "icc-automation";
const win = process.platform === "win32";

const fk = (...args) => {
  const r = spawnSync(process.execPath, [FK, ...args], { stdio: "inherit", env: process.env });
  if (r.status !== 0) throw new Error(`fk-live ${args.join(" ")} failed (${r.status})`);
};
const unlink = (at) => { try { if (lstatSync(at)) rmSync(at, { recursive: false, force: true }); } catch {} };

// 1. Instance: create once, swap FoundryKeeper out for this module.
if (!existsSync(join(INST, "instance.json"))) fk("init", NAME);
unlink(join(INST, "Data/modules/foundrykeeper"));
const at = join(INST, "Data/modules", MOD);
unlink(at);
symlinkSync(MODULE_DIR, at, win ? "junction" : "dir");
const meta = JSON.parse(readFileSync(join(INST, "instance.json"), "utf8"));
const URL_ = `http://127.0.0.1:${meta.port}`;

// 2. Lock (same format as fk-live, so `fk-live down` and the idle timer respect it).
const lockFile = join(INST, "test.lock");
const lockText = `icc automation live test pid ${process.pid} ${new Date().toISOString()}\n`;
try { writeFileSync(lockFile, lockText, { flag: "wx" }); }
catch (e) {
  if (e.code !== "EEXIST") throw e;
  const pid = Number(/pid (\d+)/.exec(readFileSync(lockFile, "utf8"))?.[1]);
  let alive = false; try { process.kill(pid, 0); alive = true; } catch {}
  if (alive) { console.error(`instance ${NAME} is in use: ${readFileSync(lockFile, "utf8")}`); process.exit(1); }
  writeFileSync(lockFile, lockText);
}
let cleaned = false;
const cleanUp = () => {
  if (cleaned) return; cleaned = true;
  rmSync(lockFile, { force: true });
  if (process.env.KEEP_UP) { console.log(`KEEP_UP set: server left running (stop with fk-live stop ${NAME})`); return; }
  try { fk("stop", NAME); } catch (e) { console.error(e.message); }
};
process.on("exit", cleanUp);
process.on("SIGINT", () => process.exit(130));

// 3. Run.
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};

/** Runs in the page: fixtures and helpers, as window.icc. */
function installHelpers(MOD) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const flag = (auto) => (auto ? { [MOD]: { auto } } : {});
  const id = (s) => s.padEnd(16, "0").slice(0, 16);
  const part = (formula, type) => ({ custom: { enabled: true, formula }, types: [type] });
  const FX = id("iccfx"), ACT = id("iccact");
  const icc = window.icc = {
    wait,
    /** An attack that deals fixed damage, with no ability modifier. */
    attack: (name, { type = "melee", formula = "10", damage = "necrotic", auto } = {}) => ({ name, type: "feat", flags: flag(auto),
      system: { activities: { [ACT]: { _id: ACT, type: "attack",
        attack: { ability: "none", type: { value: type, classification: "weapon" } },
        damage: { includeBase: false, parts: [part(formula, damage)] } } } } }),
    /** A save-type ability that deals fixed damage. */
    save: (name, { formula = "10", damage = "necrotic", auto } = {}) => ({ name, type: "feat", flags: flag(auto),
      system: { activities: { [ACT]: { _id: ACT, type: "save", save: { ability: ["con"], dc: { calculation: "", formula: "15" } },
        damage: { onSave: "none", parts: [part(formula, damage)] } } } } }),
    feat: (name, auto, system = {}) => ({ name, type: "feat", flags: flag(auto), system }),
    /** An ability whose chat card offers one effect to apply. */
    curse: (name, auto, effect = {}) => ({ name, type: "feat",
      effects: [{ _id: FX, name, img: "icons/svg/skull.svg", transfer: false, disabled: false, flags: flag(auto), ...effect }],
      system: { activities: { [ACT]: { _id: ACT, type: "utility", effects: [{ _id: FX }] } } } }),
    npc: (name, items = [], { hp = 100, system = {}, effects = [], token = {} } = {}) => Actor.create({ name: `ICC ${name}`, type: "npc",
      img: "icons/svg/skull.svg", items, effects, prototypeToken: { actorLink: false, name: `ICC ${name}`, ...token },
      system: foundry.utils.mergeObject({ attributes: { hp: { value: hp, max: hp, formula: "" } } }, system) }),
    hero: (name) => Actor.create({ name: `ICC ${name}`, type: "character", img: "icons/svg/mystery-man.svg",
      prototypeToken: { actorLink: true, name: `ICC ${name}` },
      system: { attributes: { hp: { value: 60, max: 60 } } } }),
    place: async (actor, col, row, extra = {}) => {
      const s = canvas.grid.size;
      const data = (await actor.getTokenDocument({ x: col * s, y: row * s, ...extra })).toObject();
      const [doc] = await canvas.scene.createEmbeddedDocuments("Token", [data]);
      for (let i = 0; i < 50 && !doc.object; i++) await wait(50);
      return doc;
    },
    tok: (name) => canvas.scene.tokens.find((t) => t.name === `ICC ${name}`),
    act: (name) => icc.tok(name).actor,
    hp: (name) => { const h = icc.act(name).system.attributes.hp; return { value: h.value, max: h.max, tempmax: h.tempmax ?? 0, effectiveMax: h.effectiveMax }; },
    /** Wait until nothing new has reached the chat for a moment. */
    quiet: async (ms = 700) => { let n = -1; for (let i = 0; i < 40 && n !== game.messages.size; i++) { n = game.messages.size; await wait(ms); } },
    /** Do something, let it settle, and return the module's own messages from it. */
    during: async (fn) => {
      const before = new Set(game.messages.map((m) => m.id));
      await fn();
      await icc.quiet();
      return game.messages.filter((m) => !before.has(m.id) && m.getFlag(MOD, "automated")).map((m) => ({
        id: m.id, type: m.type, onSave: m.system?.onSave ?? null, asks: m.flags["grainserver-combat-cards"]?.card?.save ?? null, targets: (m.system?.targets ?? []).map((t) => t.name),
        // A card shows the targets apart from the sentence.
        text: [`${m.flavor ?? ""} ${m.content ?? ""}`
          + (m.type === "damage" && m.system.targets.length ? ` In range: ${m.system.targets.map((t) => t.name).join(", ")}.` : "")]
          .join("").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
        total: m.rolls[0]?.total ?? null, formula: m.rolls[0]?.formula ?? null,
        gmOnly: m.whisper.length > 0 && m.whisper.every((u) => game.users.get(u)?.isGM) }));
    },
    newMessage: async (fn, test) => {
      const before = new Set(game.messages.map((m) => m.id));
      await fn();
      for (let i = 0; i < 60; i++) {
        const m = game.messages.contents.findLast((m) => !before.has(m.id) && test(m));
        if (m) return m;
        await wait(100);
      }
      throw new Error("no chat message came");
    },
    inCard: async (message, selector) => {
      for (let i = 0; i < 60; i++) {
        const el = document.querySelector(`#chat [data-message-id="${message.id}"] ${selector}, .chat-log [data-message-id="${message.id}"] ${selector}`);
        if (el) return el;
        await wait(100);
      }
      throw new Error(`no ${selector} on the chat card`);
    },
    /** Roll an item's damage and press Apply on the card, with the target's token selected. */
    hit: async (source, itemName, target) => {
      const activity = icc.act(source).items.getName(itemName).system.activities.contents[0];
      const message = await icc.newMessage(() => activity.rollDamage({}, { configure: false }, {}),
        (m) => m.rolls.length && !m.getFlag(MOD, "automated"));
      const el = await icc.inCard(message, "damage-application");
      canvas.tokens.releaseAll();
      icc.tok(target).object.control({ releaseOthers: true });
      el.open = true;
      // dnd5e 6 moved the target list into its own element
      const targets = "targetingMode" in (el.targetList ?? {}) ? el.targetList : el;
      targets.targetingMode = "selected";
      await wait(300);
      el.querySelector('[data-action="applyDamage"]').click();
      await wait(300);
      return message;
    },
    /** Use an ability and apply the effect from its chat card. */
    afflict: async (source, itemName, target) => {
      const item = icc.act(source).items.getName(itemName);
      const message = await icc.newMessage(() => item.system.activities.contents[0].use({}, { configure: false }, {}),
        (m) => !m.getFlag(MOD, "automated"));
      const el = await icc.inCard(message, "effect-application");
      await el._applyEffectToActor(item.effects.contents[0], icc.act(target));
      await wait(200);
      return icc.fx(target, itemName);
    },
    fx: (name, effectName) => icc.act(name).effects.find((e) => e.name === effectName) ?? null,
    /** Next turn until it's this creature's. Returns the module's messages of the last step only. */
    turnTo: async (name) => {
      for (let i = 0; i < 20; i++) {
        const msgs = await icc.during(() => game.combat.nextTurn());
        if (game.combat.combatant?.token?.name === `ICC ${name}`) return msgs;
      }
      throw new Error(`${name} never got a turn`);
    },
    fight: async (...names) => {
      for (const c of game.combats.filter((c) => c.getFlag(MOD, "test"))) await c.delete();
      const combat = await Combat.create({ scene: canvas.scene.id, active: true, flags: { [MOD]: { test: true } } });
      await combat.createEmbeddedDocuments("Combatant", names.map((n, i) => {
        const t = icc.tok(n);
        return { tokenId: t.id, sceneId: canvas.scene.id, actorId: t.actorId, initiative: 30 - i };
      }));
      await combat.startCombat();
      await icc.quiet();
      return combat;
    },
    reset: async () => {
      canvas.tokens.releaseAll();
      for (const c of game.combats.filter((c) => c.getFlag(MOD, "test"))) await c.delete();
      if (canvas.scene?.name === "ICC Automation Test" && canvas.scene.tokens.size) {
        await canvas.scene.deleteEmbeddedDocuments("Token", canvas.scene.tokens.map((t) => t.id));
      }
      const actors = game.actors.filter((a) => a.name.startsWith("ICC "));
      if (actors.length) await Actor.deleteDocuments(actors.map((a) => a.id));
      await icc.quiet(300);
    },
  };
}

let browser;
try {
  fk("start", NAME);
  mkdirSync(SHOTS, { recursive: true });
  const { chromium } = await import(pathToFileURL(join(HOME, "node_modules/playwright-core/index.mjs")).href);
  browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADED,
    args: ["--enable-gpu", "--ignore-gpu-blocklist"] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  const errors = [], warnings = [];
  let phase = "login";
  page.on("pageerror", (e) => errors.push(`[${phase}] ${e.stack ?? e}`));
  page.on("console", (m) => {
    if (!/icc-automation/i.test(m.text())) return;
    if (m.type() === "error") errors.push(`[${phase}] ${m.text()}`);
    if (m.type() === "warning") warnings.push(`[${phase}] ${m.text()}`);
  });

  const login = async () => {
    await page.goto(`${URL_}/join`);
    await page.selectOption('select[name="userid"], select[name="userId"]', { label: USER });
    await page.click('button[name="join"]');
    await page.waitForFunction(() => window.game?.ready === true, null, { timeout: 120000 });
  };
  await login();
  const needsReload = await page.evaluate(async (MOD) => {
    const conf = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration"));
    if (conf[MOD] && !conf.foundrykeeper) return false;
    await game.settings.set("core", "moduleConfiguration", { ...conf, [MOD]: true, foundrykeeper: false });
    return true;
  }, MOD);
  if (needsReload) { await page.waitForTimeout(1000); await login(); }

  const info = await page.evaluate((MOD) => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const dbg = gl?.getExtension("WEBGL_debug_renderer_info");
    return { foundry: game.version, dnd5e: game.system.version, active: game.modules.get(MOD)?.active, title: game.modules.get(MOD)?.title,
      gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "unknown",
      settings: ["enabled", "animations"].map((k) => game.i18n.localize(game.settings.settings.get(`${MOD}.${k}`)?.name ?? "")),
      activeGM: game.user === game.users.activeGM };
  }, MOD);
  console.log("versions", JSON.stringify(info));
  const v14 = Number(info.foundry.split(".")[0]) >= 14;
  check("module active", info.active);
  check("title has the [Grainserver] prefix", info.title === "[Grainserver] Icecrown Citadel Automation", info.title);
  check("both settings have readable names", info.settings.join("|") === "Enable Icecrown Citadel automation|Play JB2A animations", info.settings);
  check("the test user is the active GM", info.activeGM);

  phase = "fixture";
  await page.evaluate(installHelpers, MOD);
  await page.evaluate(async (MOD) => {
    await game.settings.set(MOD, "enabled", true);
    // New rolls are public by default, so a GM-only roll has to ask for it.
    if (game.release.generation >= 14) await game.settings.set("core", "messageMode", "public");
    else await game.settings.set("core", "rollMode", "publicroll");
    for (const s of game.scenes.filter((s) => s.name === "ICC Automation Test")) await s.delete();
    const scene = await Scene.create({ name: "ICC Automation Test", width: 4000, height: 3000, grid: { size: 100, distance: 5, units: "ft" } });
    await scene.activate();
    if (canvas.scene?.id !== scene.id) await scene.view();
  }, MOD);
  await page.waitForFunction(() => canvas.ready && canvas.scene?.name === "ICC Automation Test", null, { timeout: 30000 });
  await page.evaluate(() => { ui.sidebar?.changeTab?.("chat", "primary"); return icc.reset(); });

  /** One group of checks: fresh creatures each time, and a crash fails the group instead of ending the run. */
  const group = async (name, fn) => {
    phase = name;
    try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e.stack ?? e).slice(0, 600)); }
    await page.evaluate(() => icc.reset());
  };
  const inPage = (fn, arg) => page.evaluate(fn, arg);

  await group("auras", async () => {
    const r = await inPage(async () => {
      const boss = await icc.npc("Boss", [
        icc.feat("Shroud", { type: "aura", when: "turnEnd", radius: 20, formula: "2d8", damageType: "psychic", unlessIncapacitated: true }),
        icc.feat("Boss Note", { type: "reminder", when: "turnStart", text: "Remember the boss." }),
      ]);
      const cloud = await icc.npc("Cloud", [icc.feat("Gaseous Blight", { type: "aura", others: true, when: "turnStart", radius: 0,
        formula: "(6 - 3 * @item.uses.spent)d6", damageType: "poison", save: { ability: "con", dc: 19, onSave: "none" } }, { uses: { max: "2", spent: 1 } })]);
      const dog = await icc.npc("Dog", [icc.feat("Stench", { type: "aura", others: true, when: "turnStart", radius: 10, formula: "3d12",
        damageType: "poison", save: { ability: "con", dc: 17, onSave: "half" } })]);
      const near = await icc.hero("Near"), far = await icc.hero("Far");
      await icc.place(boss, 5, 5, { width: 2, height: 2 });
      await icc.place(near, 10, 5); // 20 ft from the edge of the 2x2 boss
      await icc.place(far, 11, 5);  // 25 ft
      await icc.place(cloud, 30, 20);
      await icc.place(dog, 11, 7);  // 10 ft from Far and from Near
      await icc.fight("Boss", "Near", "Cloud", "Dog", "Far");
      const nearTurn = await icc.turnTo("Near");
      const cloudTurn = await icc.turnTo("Cloud");
      const back = await icc.during(() => game.combat.previousTurn());
      await icc.turnTo("Far");
      const bossTurn = await icc.turnTo("Boss");
      await icc.act("Boss").toggleStatusEffect("stunned", { active: true });
      const stunned = await icc.turnTo("Near");
      await icc.act("Near").update({ "system.attributes.hp.value": 60 });
      return { nearTurn, cloudTurn, back, bossTurn, stunned, hero: icc.hp("Near") };
    });
    const shroud = r.nearTurn.find((m) => m.text.includes("Shroud"));
    check("an aura rolls at the end of the monster's turn", shroud?.formula === "2d8" && /within 20 ft takes \d+ Psychic damage/i.test(shroud.text), r.nearTurn);
    check("it names who is in range, and leaves out who is 5 ft too far", /In range: ICC Near\./.test(shroud?.text ?? ""), shroud);
    const blight = r.nearTurn.find((m) => m.text.includes("Gaseous Blight"));
    check("a room-wide aura hits others at the start of their turn, with dice from its own uses", blight?.formula?.replace(/\s/g, "") === "3d6"
      || (blight?.total >= 3 && blight?.total <= 18), blight ?? r.nearTurn);
    check("it gives the save", /DC 19 Constitution saving throw.*none on a success/.test(blight?.text ?? ""), blight);
    const stench = r.nearTurn.find((m) => m.text.includes("Stench"));
    check("a 10 ft aura hits a creature starting its turn 10 ft away", /ICC Near starts its turn within 10 ft of ICC Dog/.test(stench?.text ?? ""), r.nearTurn);
    check("the same aura leaves out a creature further away", !r.cloudTurn.some((m) => m.text.includes("Stench")), r.cloudTurn);
    check("going back a turn rolls nothing", r.back.length === 0, r.back);
    check("a reminder shows at the start of the monster's turn", r.bossTurn.some((m) => m.text.includes("Remember the boss.")), r.bossTurn);
    check("a stunned monster's aura stays quiet", !r.stunned.some((m) => m.text.includes("Shroud")), r.stunned);
    const all = [...r.nearTurn, ...r.cloudTurn, ...r.bossTurn, ...r.stunned];
    check("every roll and note is for the GM only, though rolls are public by default", all.length > 4 && all.every((m) => m.gmOnly), all);
    check("player characters' hit points are never changed", r.hero.value === 60 && r.hero.tempmax === 0, r.hero);
  });

  await group("curses", async () => {
    const r = await inPage(async () => {
      const boss = await icc.npc("Boss", [
        icc.curse("Slime", { type: "turnDamage", when: "turnStart", formula: "4d12", damageType: "acid", note: "Scrape it off." }),
        icc.curse("Reckoning", { type: "turnDamage", when: "turnStart", onSourceTurn: true, once: true, formula: "2d10", damageType: "psychic" }),
        icc.curse("Target", { type: "turnDamage", when: "turnEnd", onSourceTurn: true, formula: "10d6", damageType: "acid", endsOnSourceDeath: true }),
        icc.curse("Bomb", { type: "reminder", when: "turnStart", text: "The bomb falls." }),
        icc.curse("Fallen Mark", { type: "marked", formula: "1d6", damageType: "necrotic", onDeath: "The mark pays out." }),
      ]);
      const minion = await icc.npc("Minion", [], { hp: 20 });
      const hero = await icc.hero("Hero"), other = await icc.hero("Other");
      await icc.place(boss, 5, 5); await icc.place(hero, 9, 5); await icc.place(other, 12, 5); await icc.place(minion, 15, 5);
      await icc.fight("Boss", "Hero", "Other", "Minion");
      const slime = await icc.afflict("Boss", "Slime", "Hero");
      await icc.afflict("Boss", "Reckoning", "Hero");
      await icc.afflict("Boss", "Target", "Other");
      await icc.afflict("Boss", "Bomb", "Other");
      await icc.afflict("Boss", "Fallen Mark", "Minion");
      const heroTurn = await icc.turnTo("Hero");
      const otherTurn = await icc.turnTo("Other");
      const reckoningBefore = !!icc.fx("Hero", "Reckoning");
      const bossTurn = await icc.turnTo("Boss");
      const reckoningAfter = !!icc.fx("Hero", "Reckoning");
      const minionDies = await icc.during(() => icc.act("Minion").update({ "system.attributes.hp.value": 0 }));
      const targetBefore = !!icc.fx("Other", "Target");
      const bossDies = await icc.during(() => icc.act("Boss").update({ "system.attributes.hp.value": 0 }));
      return { flagged: !!slime, heroTurn, otherTurn, reckoningBefore, bossTurn, reckoningAfter, minionDies, targetBefore, bossDies,
        targetAfter: !!icc.fx("Other", "Target"), bombAfter: !!icc.fx("Other", "Bomb") };
    });
    const has = (list, text) => list.some((m) => m.text.toLowerCase().includes(text.toLowerCase()));
    check("a curse applied from the chat card keeps its automation", r.flagged);
    check("a curse rolls at the start of the cursed creature's turn", has(r.heroTurn, "Slime: It's the start of ICC Hero's turn. ICC Hero takes") && has(r.heroTurn, "Scrape it off."), r.heroTurn);
    check("a curse that hurts at the end of its source's turn fires then", has(r.heroTurn, "Target: It's the end of ICC Boss's turn. ICC Other takes"), r.heroTurn);
    check("a curse's reminder shows on the cursed creature's turn", has(r.otherTurn, "The bomb falls."), r.otherTurn);
    check("a one-time curse fires on its source's next turn, then ends", r.reckoningBefore && has(r.bossTurn, "Reckoning: It's the start of ICC Boss's turn. ICC Hero takes") && !r.reckoningAfter, r);
    check("a mark's note shows when the marked creature drops", has(r.minionDies, "The mark pays out."), r.minionDies);
    check("curses that end with their source are removed when it drops", r.targetBefore && !r.targetAfter && has(r.bossDies, "Curses on ICC Other have ended."), r);
    check("other curses stay", r.bombAfter);
  });

  await group("durations", async () => {
    const r = await inPage(async (v14) => {
      const duration = v14 ? { value: 1, units: "rounds" } : { rounds: 1 };
      const boss = await icc.npc("Boss", [
        icc.curse("Short Curse", { type: "turnDamage", when: "turnStart", formula: "2d6", damageType: "necrotic" }, { duration }),
        icc.attack("Claw", { formula: "3", damage: "slashing" }),
        icc.curse("Decay", { type: "marked", formula: "1d6", damageType: "necrotic" }, { duration }),
      ]);
      const hero = await icc.hero("Hero");
      await icc.place(boss, 5, 5); await icc.place(hero, 6, 5);
      await icc.fight("Hero", "Boss");
      await icc.turnTo("Boss");
      await icc.turnTo("Hero");
      // Applied during the hero's own turn, for one round: it runs out as the hero's next turn starts.
      const fx = await icc.afflict("Boss", "Short Curse", "Hero");
      await icc.afflict("Boss", "Decay", "Hero");
      const during = await icc.during(() => icc.hit("Boss", "Claw", "Hero"));
      const source = JSON.stringify(fx.toObject().duration);
      await icc.turnTo("Boss");
      const last = await icc.turnTo("Hero");
      const state = icc.fx("Hero", "Short Curse");
      const expired = state ? state.duration.expired ?? null : "gone";
      await icc.turnTo("Boss");
      const later = await icc.turnTo("Hero");
      const afterwards = await icc.during(() => icc.hit("Boss", "Claw", "Hero"));
      return { during, source, last, expired, later, afterwards };
    }, v14);
    check("a marked creature takes extra damage from its source", r.during.some((m) => m.text.includes("Decay: ICC Hero takes an extra") && m.formula === "1d6"), r.during);
    check("a one-round curse still hurts on the turn it runs out", r.last.some((m) => m.text.includes("Short Curse")), r);
    if (v14) {
      check("Foundry 14 marks it as expired", r.expired === true || r.expired === "gone", r.expired);
      check("an expired curse no longer fires", !r.later.some((m) => m.text.includes("Short Curse")), r.later);
      check("an expired mark no longer adds damage", !r.afterwards.some((m) => m.text.includes("Decay")), r.afterwards);
    }
  });

  await group("damage", async () => {
    const r = await inPage(async () => {
      const boss = await icc.npc("Boss", [
        icc.attack("Bite", { auto: { type: "drain", damageType: "necrotic" } }),
        icc.save("Drain", { formula: "8", auto: { type: "drain", damageType: "necrotic" } }),
        icc.attack("Lance", { type: "ranged", formula: "6", damage: "cold" }),
        icc.attack("Blade", { formula: "7", damage: "slashing" }),
        icc.curse("Mirror", { type: "mirror" }),
      ], { hp: 200 });
      const champion = await icc.npc("Champion", [icc.attack("Rune", { formula: "5", damage: "slashing" }),
        icc.curse("Champion Mark", { type: "mirror", formula: "2d12", damageType: "necrotic" })]);
      const ooze = await icc.npc("Ooze", [icc.feat("Corrosive", { type: "retaliate", formula: "1d8", damageType: "acid", melee: true })], { hp: 50 });
      const hero = await icc.hero("Hero"), cursed = await icc.hero("Cursed");
      await icc.place(boss, 5, 5); await icc.place(champion, 5, 8); await icc.place(ooze, 6, 5); await icc.place(hero, 7, 5); await icc.place(cursed, 12, 5);
      await icc.act("Boss").update({ "system.attributes.hp.value": 100 });
      const card = await icc.newMessage(() => icc.act("Boss").items.getName("Blade").system.activities.contents[0].rollDamage({}, { configure: false }, {}), (m) => m.rolls.length);
      const cardType = { system: card.system?.activity?.type ?? null, flag: card.getFlag("dnd5e", "activity.type") ?? null };
      const biteOoze = await icc.during(() => icc.hit("Boss", "Bite", "Ooze"));
      const oozeHp = icc.hp("Ooze"), bossHp = icc.hp("Boss");
      const biteHero = await icc.during(() => icc.hit("Boss", "Bite", "Hero"));
      const heroHp = icc.hp("Hero"), bossHp2 = icc.hp("Boss");
      const drainOoze = await icc.during(() => icc.hit("Boss", "Drain", "Ooze"));
      const oozeHp2 = icc.hp("Ooze"), bossHp3 = icc.hp("Boss");
      const ranged = await icc.during(() => icc.hit("Boss", "Lance", "Ooze"));
      await icc.afflict("Boss", "Mirror", "Cursed");
      await icc.afflict("Champion", "Champion Mark", "Cursed");
      const mirrored = await icc.during(() => icc.hit("Boss", "Blade", "Hero"));
      const champion2 = await icc.during(() => icc.hit("Champion", "Rune", "Hero"));
      const onCursed = await icc.during(() => icc.hit("Boss", "Blade", "Cursed"));
      const cursedHp = icc.hp("Cursed");
      return { cardType, biteOoze, oozeHp, bossHp, biteHero, heroHp, bossHp2, drainOoze, oozeHp2, bossHp3, ranged, mirrored, champion2, onCursed, cursedHp };
    });
    const has = (list, re) => list.some((m) => re.test(m.text));
    check("a drain lowers a monster's maximum hit points and heals the attacker", r.oozeHp.value === 40 && r.oozeHp.tempmax === -10 && r.oozeHp.effectiveMax === 40 && r.bossHp.value === 110, r);
    check("the GM is told about it", has(r.biteOoze, /ICC Ooze's Hit Point maximum drops by 10, and ICC Boss regains 10/), r.biteOoze);
    check("a drain on a player character heals the attacker but leaves the maximum to the player", r.heroHp.value === 50 && r.heroHp.tempmax === 0 && r.bossHp2.value === 120
      && has(r.biteHero, /Tell ICC Hero their Hit Point maximum drops by 10/), r);
    check("a save-based drain works the same way", r.oozeHp2.tempmax === -18 && r.oozeHp2.value === 32 && r.bossHp3.value === 128, r);
    check("a melee hit makes the ooze strike back", has(r.biteOoze, /Corrosive: ICC Boss hit ICC Ooze in melee and takes \d+ Acid/), { got: r.biteOoze, card: r.cardType });
    check("a ranged attack doesn't", !has(r.ranged, /Corrosive/), r.ranged);
    check("a save-based ability doesn't", !has(r.drainOoze, /Corrosive/), r.drainOoze);
    check("a mirror curse repeats the attack's damage for the cursed creature", has(r.mirrored, /ICC Boss hit ICC Hero with Blade\. ICC Cursed is cursed and takes the same damage: 7 Slashing/), { got: r.mirrored, card: r.cardType });
    check("only for attacks by the creature that placed it", !has(r.mirrored, /Champion Mark/) && !has(r.champion2, /Mirror/), { a: r.mirrored, b: r.champion2 });
    check("a mirror curse with its own dice rolls them", r.champion2.some((m) => /Champion Mark: ICC Champion hit ICC Hero, so ICC Cursed takes/.test(m.text) && m.formula === "2d12"), r.champion2);
    if (v14) {
      const [copy] = r.mirrored.filter((m) => m.text.includes("Mirror"));
      check("the copied damage is a damage card for the cursed creature", copy?.type === "damage" && copy.total === 7 && copy.targets.join() === "ICC Cursed", copy);
    }
    check("hitting the cursed creature itself mirrors nothing", !has(r.onCursed, /is cursed and takes/), r.onCursed);
    check("mirrored damage is never applied", r.cursedHp.value === 53, r.cursedHp);
  });

  if (v14) await group("cards", async () => {
    const r = await inPage(async () => {
      const boss = await icc.npc("Boss", [
        icc.feat("Shroud", { type: "aura", when: "turnEnd", radius: 20, formula: "10", damageType: "psychic", save: { ability: "con", dc: 17, onSave: "half" }, note: "Magical." }),
        icc.attack("Claw", { formula: "3", damage: "slashing" }),
        icc.curse("Decay", { type: "marked", formula: "4", damageType: "necrotic" }),
      ]);
      const hero = await icc.hero("Hero"), wolf = await icc.npc("Wolf", [], { system: { traits: { dr: { value: ["psychic"] } } } });
      await icc.place(boss, 5, 5); await icc.place(hero, 7, 5); await icc.place(wolf, 7, 6);
      await icc.fight("Boss", "Hero", "Wolf");
      const turn = await icc.turnTo("Hero");
      const before = { hero: icc.hp("Hero").value, wolf: icc.hp("Wolf").value };
      const press = async (id) => {
        const el = await icc.inCard(game.messages.get(id), "damage-application");
        el.open = true;
        await icc.wait(300);
        el.querySelector('[data-action="applyDamage"]').click();
        await icc.wait(500);
      };
      await press(turn.find((m) => m.text.includes("Shroud")).id);
      const after = { hero: icc.hp("Hero").value, wolf: icc.hp("Wolf").value };
      await icc.afflict("Boss", "Decay", "Wolf");
      const [mark] = await icc.during(() => icc.hit("Boss", "Claw", "Wolf"));
      const again = await icc.during(() => press(mark.id));
      return { turn, before, after, mark, again, wolf: icc.hp("Wolf").value };
    });
    const aura = r.turn.find((m) => m.text.includes("Shroud"));
    check("rolled damage is a dnd5e damage card with its save and everyone in range as targets", aura?.type === "damage" && aura.total === 10 && aura.onSave === "half" && aura.asks?.ability === "con" && aura.asks.dc === 17
      && aura.targets.toSorted().join() === "ICC Hero,ICC Wolf" && aura.gmOnly && /Magical\./.test(aura.text) && !/Not applied/.test(aura.text), r.turn);
    check("nothing is applied until Apply is pressed on it", r.before.hero === 60 && r.before.wolf === 100 && r.after.hero === 50 && r.after.wolf === 95, r);
    check("a mark's extra damage can be applied without setting the mark off again", r.mark?.total === 4 && !r.mark.asks && r.wolf === 88 && r.again.length === 0, r);
  });

  await group("allies and the fallen", async () => {
    const r = await inPage(async () => {
      const boss = await icc.npc("Boss", [icc.feat("Shroud", { type: "aura", when: "turnEnd", radius: 20, formula: "10", damageType: "psychic" })], { token: { disposition: -1 } });
      const dog = await icc.npc("Dog", [icc.feat("Stench", { type: "aura", others: true, when: "turnStart", radius: 20, formula: "10", damageType: "poison" })], { token: { disposition: -1 } });
      const bomb = await icc.npc("Bomb", [icc.feat("Burst", { type: "onDeath", radius: 20, formula: "10", damageType: "fire" })], { hp: 10, token: { disposition: -1 } });
      const ally = await icc.npc("Ally", [], { token: { disposition: -1 } }), corpse = await icc.npc("Corpse", [], { token: { disposition: -1 } });
      const down = await icc.hero("Down"), lost = await icc.hero("Lost");
      await icc.place(boss, 5, 5); await icc.place(dog, 6, 5); await icc.place(bomb, 5, 6); await icc.place(ally, 7, 5);
      await icc.place(corpse, 7, 6); await icc.place(down, 6, 6); await icc.place(lost, 6, 7);
      await icc.fight("Boss", "Down", "Ally", "Lost");
      await icc.act("Down").update({ "system.attributes.hp.value": 0 });
      await icc.act("Lost").update({ "system.attributes.hp.value": 0, "system.attributes.death.failure": 3 });
      await icc.act("Corpse").update({ "system.attributes.hp.value": 0 });
      await game.combat.createEmbeddedDocuments("Combatant", [{ tokenId: icc.tok("Dog").id, sceneId: canvas.scene.id, actorId: icc.tok("Dog").actorId, initiative: 1 }]);
      const downTurn = await icc.turnTo("Down"), allyTurn = await icc.turnTo("Ally"), lostTurn = await icc.turnTo("Lost");
      const burst = await icc.during(() => icc.act("Bomb").update({ "system.attributes.hp.value": 0 }));
      return { downTurn, allyTurn, lostTurn, burst, sides: ["Boss", "Ally"].map((n) => icc.tok(n).disposition) };
    });
    const line = (list, name) => list.find((m) => m.text.includes(name))?.text ?? "";
    const right = (text) => ["ICC Down", "ICC Ally", "ICC Dog"].every((n) => text.includes(n)) && !/ICC (?:Lost|Corpse)/.test(text);
    check("an aura lists allies and a character at 0 hit points, but not the dead", r.sides[0] === r.sides[1] && right(line(r.downTurn, "Shroud")), r);
    check("a death burst does too", right(line(r.burst, "Burst")), r.burst);
    check("an aura on others' turns rolls for a character at 0 hit points and for an ally", /ICC Down starts its turn/.test(line(r.downTurn, "Stench")) && /ICC Ally starts its turn/.test(line(r.allyTurn, "Stench")), r);
    check("it doesn't for a dead character", !line(r.lostTurn, "Stench"), r.lostTurn);
  });

  await group("dropping", async () => {
    const r = await inPage(async () => {
      const horror = await icc.npc("Horror", [icc.feat("Blight Bomb", { type: "onDeath", radius: 15, formula: "8d6", damageType: "fire",
        save: { ability: "con", dc: 15, onSave: "half" } }), icc.attack("Slam", { formula: "4", damage: "bludgeoning" })], { hp: 30 });
      const prof = await icc.npc("Professor", [icc.feat("Unstable", { type: "revive", hp: 77, restore: ["legres"], img: "icons/svg/bones.svg", text: "Phase 2." },
        { uses: { max: "1", spent: 0 } })], { hp: 90, system: { resources: { legres: { max: 3, spent: 3 } } } });
      const wyrm = await icc.npc("Wyrm", [icc.feat("Life Suppression", { type: "noHeal", radius: 60 }), icc.attack("Killer", { formula: "200", damage: "force" })]);
      const hero = await icc.hero("Hero"), far = await icc.hero("Far");
      await icc.place(horror, 5, 5); await icc.place(hero, 8, 5); await icc.place(far, 25, 5); await icc.place(prof, 12, 12); await icc.place(wyrm, 9, 5);
      await icc.fight("Wyrm", "Hero", "Horror", "Professor", "Far");
      const burst = await icc.during(() => icc.hit("Wyrm", "Killer", "Horror"));
      const phase = await icc.during(() => icc.hit("Wyrm", "Killer", "Professor"));
      const p = icc.act("Professor");
      const after = { hp: p.system.attributes.hp.value, spent: p.system.resources.legres.spent, uses: p.items.getName("Unstable").system.uses.spent,
        img: p.img, token: icc.tok("Professor").texture.src, down: ["dead", "unconscious"].filter((s) => p.statuses.has(s)) };
      const second = await icc.during(() => icc.hit("Wyrm", "Killer", "Professor"));
      const secondHp = p.system.attributes.hp.value;
      await icc.act("Hero").update({ "system.attributes.hp.value": 20 });
      await icc.act("Far").update({ "system.attributes.hp.value": 20 });
      const healed = await icc.during(() => icc.act("Hero").update({ "system.attributes.hp.value": 30 }));
      const healedFar = await icc.during(() => icc.act("Far").update({ "system.attributes.hp.value": 30 }));
      return { burst, phase, after, second, secondHp, healed, healedFar };
    });
    check("a death burst rolls once and names who is in range", r.burst.filter((m) => m.text.includes("Blight Bomb")).length === 1
      && /ICC Horror explodes\. Each creature within 15 ft makes a DC 15 Constitution.*In range: ICC Hero\./.test(r.burst.find((m) => m.text.includes("Blight Bomb"))?.text ?? ""), r.burst);
    check("a phase change resets hit points instead of dropping", r.after.hp === 77 && r.phase.some((m) => m.text.includes("Phase 2.")), r);
    check("it restores Legendary Resistances and spends its one use", r.after.spent === 0 && r.after.uses === 1, r.after);
    check("it changes the picture on the sheet and the token", r.after.img === "icons/svg/bones.svg" && r.after.token === "icons/svg/bones.svg", r.after);
    check("the monster isn't left marked as dead or unconscious", r.after.down.length === 0, r.after);
    check("the second time, it drops", r.secondHp === 0, r.secondHp);
    check("healing near the wyrm warns the GM", r.healed.some((m) => /ICC Hero just regained 10 Hit Points within 60 ft of ICC Wyrm/.test(m.text)), r.healed);
    check("healing out of its range doesn't", r.healedFar.length === 0, r.healedFar);
  });

  await group("princes", async () => {
    const r = await inPage(async () => {
      const inv = (disabled) => [{ name: "Invocation", img: "icons/svg/blood.svg", disabled }];
      const rotate = (min) => ({ type: "rotate", when: "turnEnd", formula: "1d1", effect: "Invocation",
        table: [{ min: 1, max: 1, name: "Taldaram" }, { min: 2, max: 6, name: "Keleseth" }] });
      const v = await icc.npc("Valanar", [icc.feat("Invocation of Blood", rotate())], { effects: inv(false) });
      const t = await icc.npc("Taldaram", [], { effects: inv(true) }), k = await icc.npc("Keleseth", [], { effects: inv(true) });
      await icc.place(v, 5, 5); await icc.place(t, 7, 5); await icc.place(k, 9, 5);
      await icc.fight("Valanar", "Taldaram", "Keleseth");
      const on = () => ["Valanar", "Taldaram", "Keleseth"].filter((n) => !icc.fx(n, "Invocation").disabled);
      const before = on(), first = await icc.turnTo("Taldaram"), after = on();
      await icc.turnTo("Valanar");
      const again = await icc.turnTo("Taldaram");
      return { before, first, after, again, still: on() };
    });
    check("a rolled power moves to the creature the table points at", r.before.join() === "Valanar" && r.after.join() === "Taldaram" && r.first.some((m) => /Invocation moves to ICC Taldaram/.test(m.text)), r);
    check("and stays when the roll points at the same one", r.still.join() === "Taldaram" && r.again.some((m) => /Invocation stays on ICC Taldaram/.test(m.text)), r);
  });

  await group("linked curses", async () => {
    const r = await inPage(async () => {
      const queen = await icc.npc("Queen", [icc.curse("Pact", { type: "turnDamage", when: "turnStart", formula: "6d6", damageType: "necrotic", link: 5 })]);
      const heroes = [];
      for (const n of ["One", "Two", "Three"]) heroes.push(await icc.hero(n));
      await icc.place(queen, 2, 2);
      await icc.place(heroes[0], 10, 10); await icc.place(heroes[1], 11, 10); await icc.place(heroes[2], 30, 10);
      for (const n of ["One", "Two", "Three"]) await icc.afflict("Queen", "Pact", n);
      const count = () => ["One", "Two", "Three"].filter((n) => icc.fx(n, "Pact")).length;
      const s = canvas.grid.size;
      await icc.tok("Three").update({ x: 14 * s, y: 10 * s }); await icc.wait(1500); await icc.quiet();
      const apart = count();
      // A long walk: the token is still on its way when the check runs.
      await icc.tok("Three").update({ x: 38 * s, y: 28 * s }); await icc.wait(300);
      const moved = await icc.during(async () => { await icc.tok("Three").update({ x: 10 * s, y: 11 * s }); await icc.wait(1500); });
      return { apart, moved, together: count() };
    });
    check("linked curses stay while anyone is apart", r.apart === 3, r);
    check("they all break once everyone stands together", r.together === 0 && r.moved.filter((m) => /Pact is broken: .*stand together/.test(m.text)).length === 1, r);
  });

  await group("macro and switch", async () => {
    const r = await inPage(async (MOD) => {
      const command = "window.iccMacro = { actor: actor?.name, token: (token?.document ?? token)?.name, item: item?.name, activity: activity?.type };";
      for (const m of game.macros.filter((m) => m.name === "ICC Test Macro")) await m.delete();
      const macro = await Macro.create({ name: "ICC Test Macro", type: "script", command });
      const boss = await icc.npc("Boss", [{ ...icc.save("Siphon"), flags: { [MOD]: { auto: { type: "macro", macro: "ICC Test Macro" } } } },
        icc.feat("Shroud", { type: "aura", when: "turnEnd", radius: 20, formula: "2d8", damageType: "psychic" })]);
      const hero = await icc.hero("Hero");
      await icc.place(boss, 5, 5); await icc.place(hero, 6, 5);
      window.iccMacro = null;
      const use = async () => { await icc.act("Boss").items.getName("Siphon").system.activities.contents[0].use({ subsequentActions: false }, { configure: false }, {}); await icc.wait(600); };
      await use();
      const ran = window.iccMacro;
      await game.settings.set(MOD, "enabled", false);
      window.iccMacro = null;
      await use();
      const ranOff = window.iccMacro;
      await icc.fight("Boss", "Hero");
      const off = await icc.turnTo("Hero");
      await game.settings.set(MOD, "enabled", true);
      await icc.turnTo("Boss");
      const on = await icc.turnTo("Hero");
      await macro.delete();
      return { ran, ranOff, off, on };
    }, MOD);
    check("using a flagged ability runs its macro, with the creature, token and ability", r.ran?.actor === "ICC Boss" && r.ran?.token === "ICC Boss" && r.ran?.item === "Siphon" && r.ran?.activity === "save", r.ran);
    check("switched off, nothing runs", r.ranOff === null && r.off.length === 0, r);
    check("switched back on, it works again", r.on.some((m) => m.text.includes("Shroud")), r.on);
  });

  phase = "screenshot";
  await inPage(async () => {
    const boss = await icc.npc("Boss", [icc.feat("Shroud", { type: "aura", when: "turnEnd", radius: 20, formula: "2d8", damageType: "psychic" }),
      icc.curse("Slime", { type: "turnDamage", when: "turnStart", formula: "4d12", damageType: "acid", note: "Until it's scraped off." }),
      icc.attack("Bite", { auto: { type: "drain", damageType: "necrotic" } })]);
    const hero = await icc.hero("Hero");
    await icc.place(boss, 5, 5); await icc.place(hero, 7, 5);
    await icc.fight("Boss", "Hero");
    await icc.afflict("Boss", "Slime", "Hero");
    await icc.hit("Boss", "Bite", "Hero");
    await icc.turnTo("Hero");
    await canvas.animatePan({ x: 700, y: 600, scale: 1, duration: 0 });
  });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(SHOTS, `chat-v${v14 ? 14 : 13}.png`) });

  phase = "clean-up";
  await inPage(async () => {
    await icc.reset();
    for (const s of game.scenes.filter((s) => s.name === "ICC Automation Test")) await s.delete();
  });
  check("no page errors", errors.length === 0, errors.join("\n"));
  check("no deprecation warnings from the module", warnings.length === 0, warnings.join("\n"));
  await page.evaluate(() => game.logOut?.()).catch(() => {});
} catch (e) {
  check("the test ran to the end", false, String(e.stack ?? e));
} finally {
  await browser?.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
