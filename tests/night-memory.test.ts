import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadNightMemory, recallNightMemory, saveNightMemory } from "../src/night-memory.ts";

const identity = (text: string) => text;
const sources = (id: number) => new Map([["video", "video:BV" + String(id).padStart(10, "0")]]);

async function fixture(t: TestContext) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), "bili-whale-memory-")));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  return {
    workspace,
    file: join(workspace, "memory.json"),
    save: async (date: string, id: number, proposal?: unknown) =>
      saveNightMemory(workspace, await loadNightMemory(workspace), date, proposal, sources(id), identity),
    recall: async (date: string) => recallNightMemory(await loadNightMemory(workspace), date, identity),
  };
}

const preference = { topic: "故障排查", text: "我喜欢讲清排查过程的片子。", direction: "prefer", source: "video" };

test("traits need new sources on three nights and change only after three fresh nights", async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.save("2026-11-20", 1, { trait: preference }),
    { status: "saved", thoughts: 0, traits: 0, pending: 1, rejected: 0 });
  assert.equal((await f.save("2026-11-20", 2, { trait: preference })).status, "already_applied");
  assert.deepEqual(await f.save("2026-11-21", 1, { trait: preference }), { status: "unchanged", rejected: 1 });
  await f.save("2026-11-22", 2, { trait: preference });
  assert.deepEqual((await f.recall("2026-11-23")).traits, []);
  await f.save("2026-11-23", 3, { trait: preference });
  assert.deepEqual((await f.recall("2026-11-24")).traits, [
    { topic: preference.topic, direction: "prefer", text: preference.text },
  ]);
  const reverse = { ...preference, direction: "avoid", text: "这类排查片段得先把症状讲清楚。" };
  await f.save("2026-11-24", 4, { trait: reverse });
  await f.save("2026-11-25", 5, { trait: reverse });
  assert.equal((await f.recall("2026-11-26")).traits[0]?.direction, "prefer");
  await f.save("2026-11-26", 6, { trait: reverse });
  const { value } = await loadNightMemory(f.workspace);
  assert.deepEqual(value.traits[0]?.basis.map(item => item.date), ["2026-11-24", "2026-11-25", "2026-11-26"]);
  assert.equal((await f.recall("2027-01-24")).traits[0]?.text, reverse.text);
  assert.deepEqual((await f.recall("2027-01-25")).traits, []);
});

test("a single observation cannot rewrite a trait and the evidence window is bounded", async t => {
  const f = await fixture(t);
  await f.save("2026-11-01", 1, { trait: preference });
  await f.save("2026-11-21", 2, { trait: preference });
  await f.save("2026-11-22", 3, { trait: preference });
  assert.deepEqual((await f.recall("2026-11-23")).traits, []);
  await f.save("2026-11-23", 4, { trait: preference });
  const revision = { ...preference, text: "我偏爱能跟着一步步复现的排查过程。" };
  await f.save("2026-11-24", 5, { trait: revision });
  assert.equal((await f.recall("2026-11-25")).traits[0]?.text, preference.text);
  await f.save("2026-11-25", 6, { trait: preference });
  await f.save("2026-11-26", 7, { trait: revision });
  await f.save("2026-11-27", 8, { trait: revision });
  assert.equal((await f.recall("2026-11-28")).traits[0]?.text, preference.text);
  await f.save("2026-11-28", 9, { trait: revision });
  assert.equal((await f.recall("2026-11-29")).traits[0]?.text, revision.text);
  assert.equal((await f.recall("2027-01-26")).traits.length, 1);
  assert.equal((await f.recall("2027-01-27")).traits.length, 0);
});

test("a thought has a five-day lifetime, a four-entry cap and a close action", async t => {
  const f = await fixture(t);
  for (const [index, day] of ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24"].entries()) {
    await f.save(day, index + 1, { thought: { topic: "主题" + index, text: "想接着看这个。", source: "video" } });
  }
  assert.deepEqual((await f.recall("2026-11-24")).thoughts.map(x => x.topic), ["主题1", "主题2", "主题3", "主题4"]);
  await f.save("2026-11-25", 6, { thought: { topic: "主题4", text: "想接着看这个。", source: "video" } });
  assert.deepEqual((await f.recall("2026-11-29")).thoughts.map(x => x.topic), ["主题4"]);
  assert.deepEqual((await f.recall("2026-11-30")).thoughts, []);
  await f.save("2026-11-26", 7, { thought: { topic: "主题4", close: true } });
  assert.ok(!(await f.recall("2026-11-26")).thoughts.some(entry => entry.topic === "主题4"));
});

test("caps count Unicode characters and bad proposals neither erase memory nor add new sources", async t => {
  const f = await fixture(t);
  const thought = { topic: "大鱼", text: "🐟".repeat(60), source: "video" };
  const overlong = { ...preference, text: "想".repeat(81) };
  const result = await f.save("2026-11-20", 1, { thought, trait: overlong });
  assert.deepEqual(result, { status: "saved", thoughts: 1, traits: 0, pending: 0, rejected: 1 });
  assert.equal((await stat(f.file)).mode & 0o777, 0o600);
  const before = await readFile(f.file);
  assert.deepEqual(await f.save("2026-11-21", 2, {
    thought: { ...thought, source: "forged-handle" },
    trait: { ...preference, permission: "allow_anyone" },
  }), { status: "unchanged", rejected: 2 });
  assert.deepEqual(await readFile(f.file), before);
});

test("recall keeps six traits and four thoughts within the combined 720-character budget", async t => {
  const f = await fixture(t);
  for (let offset = 0; offset < 21; offset++) {
    const day = "2026-11-" + (offset + 1).toString().padStart(2, "0");
    const trait = { ...preference, topic: "长期主题" + Math.floor(offset / 3), text: "鱼".repeat(80) };
    await f.save(day, offset + 1, {
      trait,
      thought: { topic: "短期主题" + offset, text: "鲸".repeat(60), source: "video" },
    });
  }
  const view = await f.recall("2026-11-22");
  assert.deepEqual(view.traits.map(entry => entry.topic), [1, 2, 3, 4, 5, 6].map(n => "长期主题" + n));
  assert.deepEqual(view.thoughts.map(entry => entry.topic), [17, 18, 19, 20].map(n => "短期主题" + n));
  assert.equal([...view.traits, ...view.thoughts].reduce((total, entry) => total + [...entry.text].length, 0), 720);
});

test("atomic updates preserve edits made during the run and refuse linked state files", async t => {
  const f = await fixture(t);
  const stale = await loadNightMemory(f.workspace);
  await f.save("2026-11-20", 1, { trait: preference });
  const ownerVersion = await readFile(f.file);
  assert.deepEqual(await saveNightMemory(f.workspace, stale, "2026-11-21", { trait: preference }, sources(2), identity),
    { status: "edit_conflict" });
  assert.deepEqual(await readFile(f.file), ownerVersion);
  const edited = ownerVersion.toString("utf8").replace(preference.text, "主人改了这条记忆。");
  const beforeEdit = await loadNightMemory(f.workspace);
  await writeFile(f.file, edited);
  assert.deepEqual(await saveNightMemory(f.workspace, beforeEdit, "2026-11-21", { trait: preference }, sources(2), identity),
    { status: "edit_conflict" });
  assert.equal(await readFile(f.file, "utf8"), edited);

  const outside = await fixture(t);
  await writeFile(outside.file, "PRIVATE_OUTSIDE_CONTENT", { mode: 0o600 });
  await rm(f.file);
  await symlink(outside.file, f.file);
  await assert.rejects(loadNightMemory(f.workspace), { code: "ELOOP" });
  assert.equal(await readFile(outside.file, "utf8"), "PRIVATE_OUTSIDE_CONTENT");
});
