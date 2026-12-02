import assert from "node:assert/strict";
import { test } from "node:test";
import { around } from "../../src/sync/around.ts";

class Base {
  log: string[] = [];
  greet(name: string): string {
    this.log.push("base");
    return `hi ${name}`;
  }
}

/** A patch that records its tag and adds it to the result. */
const tagged = (tag: string) => (old: (name: string) => string) =>
  function (this: Base, name: string) {
    this.log.push(tag);
    return `${old.call(this, name)} ${tag}`;
  };

const own = () => ({ n: (x: number) => x });

test("around: wraps the method, keeps `this` and arguments, and removes cleanly", () => {
  const o = new Base();
  const remove = around(o, { greet: tagged("a") });
  assert.equal(o.greet("x"), "hi x a");
  assert.deepEqual(o.log, ["a", "base"]);
  remove();
  assert.equal(o.greet("x"), "hi x");
  assert.ok(!Object.hasOwn(o, "greet"), "an inherited method is uncovered again");
});

test("around: an own method is put back as it was", () => {
  const o = own();
  const fn = o.n;
  const remove = around(o, { n: (old) => (x: number) => old(x) * 2 });
  assert.equal(o.n(3), 6);
  remove();
  assert.equal(o.n, fn);
});

test("around: patches stack, the last one outermost", () => {
  const o = new Base();
  around(o, { greet: tagged("a") });
  around(o, { greet: tagged("b") });
  assert.equal(o.greet("x"), "hi x a b");
  assert.deepEqual(o.log, ["b", "a", "base"]);
});

test("around: removing the outer patch first, then the inner one", () => {
  const o = new Base();
  const a = around(o, { greet: tagged("a") });
  const b = around(o, { greet: tagged("b") });
  b();
  assert.equal(o.greet("x"), "hi x a");
  a();
  assert.equal(o.greet("x"), "hi x");
  assert.ok(!Object.hasOwn(o, "greet"));
});

test("around: removing an inner patch keeps the patch added after it working", () => {
  const o = new Base();
  const a = around(o, { greet: tagged("a") });
  const b = around(o, { greet: tagged("b") });
  a();
  assert.equal(o.greet("x"), "hi x b", "a passes through, b still runs");
  b();
  assert.equal(o.greet("x"), "hi x");
  assert.ok(!Object.hasOwn(o, "greet"), "the pass-through took itself out");
});

test("around: three patches removed in every order leave the original", () => {
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  for (const order of orders) {
    const o = new Base();
    const tags = ["a", "b", "c"];
    const removers = tags.map((t) => around(o, { greet: tagged(t) }));
    const live = new Set(tags);
    for (const i of order) {
      removers[i]();
      live.delete(tags[i]);
      o.log = [];
      const expected = ["hi x", ...tags.filter((t) => live.has(t))].join(" ");
      assert.equal(o.greet("x"), expected, `order ${order.join(",")}`);
    }
    assert.ok(!Object.hasOwn(o, "greet"), `order ${order.join(",")}`);
    assert.deepEqual(o.log, ["base"]);
  }
});

test("around: removing twice is harmless", () => {
  const o = new Base();
  const a = around(o, { greet: tagged("a") });
  const b = around(o, { greet: tagged("b") });
  a();
  a();
  assert.equal(o.greet("x"), "hi x b");
  b();
  b();
  assert.equal(o.greet("x"), "hi x");
});

test("around: one call patches several methods and removes them together", () => {
  const o = { a: () => 1, b: () => 2 };
  const remove = around(o, { a: (old) => () => old() + 10, b: (old) => () => old() + 20 });
  assert.deepEqual([o.a(), o.b()], [11, 22]);
  remove();
  assert.deepEqual([o.a(), o.b()], [1, 2]);
});

test("around: a patch added by someone assigning over ours is left alone", () => {
  const o = own();
  const remove = around(o, { n: (old) => (x: number) => old(x) + 1 });
  const replaced = (x: number) => x * 100;
  o.n = replaced;
  remove();
  assert.equal(o.n, replaced);
});
