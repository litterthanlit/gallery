import { test } from "node:test";
import assert from "node:assert/strict";
import { works } from "@/data/works";
import { fieldWindow, initialField, viewRect } from "@/lib/fieldCamera";
import { createFieldLayout, itemsInRect, nearestPlacement } from "@/lib/fieldLayout";
import { buildMorphChoreography, captureMidFlight, sampleChoreography } from "@/lib/pieceMorph";
import { createSpatialFrame } from "@/lib/spatialFrame";
import { createLayout, SpatialMotion } from "@/lib/spatialMotion";
import { compose, writeMatrix } from "@/lib/transform3d";

const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };

function near(actual: number, expected: number, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be near ${expected}`);
}

test("CSS rotation order, local rise and scale match the camera's WebGL matrix", () => {
  const local = new Float32Array(16);
  const camera = new Float32Array(16);
  const combined = new Float32Array(16);
  writeMatrix(local, [
    { op: "translate", x: 10, y: 20, z: 30 },
    { op: "rotateY", angle: Math.PI / 2 },
    { op: "translate", x: 0, y: 0, z: 5 },
    { op: "scale", s: 2 },
  ]);
  writeMatrix(camera, [
    { op: "translate", x: 0, y: 0, z: 100 },
    { op: "rotateX", angle: Math.PI / 2 },
  ]);
  compose(combined, camera, local);
  // Local (1, 2, 3) -> world (21, 24, 28) -> view (21, -28, 124).
  for (const [i, expected] of [21, -28, 124, 1].entries()) {
    near(combined[i] + 2 * combined[4 + i] + 3 * combined[8 + i] + combined[12 + i], expected);
  }
  writeMatrix(combined, []);
  assert.deepEqual([...combined], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
});

for (const view of ["ring", "orb"] as const) {
  test(`${view} opens a deep link before the first frame and keeps it centered on resize`, () => {
    const motion = new SpatialMotion(createLayout(view, desktop), "litopia");
    for (const size of [desktop, phone]) {
      motion.resize(createLayout(view, size));
      const frame = createSpatialFrame(motion.layout);
      frame.update(motion, 0);
      const selected = frame.pieces.filter((piece) => piece.interactive);
      assert.equal(selected.length, 1);
      const [piece] = selected;
      assert.equal(piece.workId, "litopia");
      assert.equal(piece.focused, true);
      assert.equal(piece.onSurface, false);
      near(piece.cx, size.width / 2);
      const offset = view === "orb" ? 0 : size === phone ? 8 : 18;
      near(piece.cy, size.height / 2 - offset);
      near(piece.width / piece.height, piece.tile.aspect);
      assert.ok(piece.width < size.width && piece.height < size.height);
    }
  });

  test(`${view} interrupts a hop without losing the previous focus amounts`, () => {
    const motion = new SpatialMotion(createLayout(view, desktop), "litopia");
    const start = motion.focused!;
    const next = motion.neighbor("right")!;
    assert.notEqual(next.id, "litopia");
    motion.focus(next, 100);
    motion.advance(350, 0.016, false, false);
    assert.ok(motion.amounts.get(start)! > 0);
    assert.ok(motion.amounts.get(next.key)! > 0);
    const before = new Map(motion.amounts);
    motion.focus(null, 350);
    motion.advance(349, 0.016, false, false);
    assert.deepEqual(motion.amounts, before);
    motion.advance(1000, 0.016, false, false);
    assert.equal(motion.amounts.size, 0);
    near(motion.pose.dolly, 0);
  });

  test(`${view} sleeps under reduced motion and holds still during a view change`, () => {
    const motion = new SpatialMotion(createLayout(view, desktop), null);
    const initial = { ...motion.pose };
    assert.equal(motion.advance(5000, 0.016, false, true), null);
    assert.deepEqual(motion.pose, initial);
    assert.equal(motion.clock, 0);
    motion.focus(motion.front(), 5000);
    assert.equal(motion.advance(5000, 0.016, true, false), null);
    assert.equal(motion.amounts.get(motion.focused!), 1);
    motion.focus(null, 5010);
    assert.equal(motion.advance(5010, 0.016, true, false), null);
    assert.equal(motion.advance(5100, 0.016, false, false), 2510);
    assert.equal(motion.advance(8000, 0.016, false, false), 0);
  });
}

test("spinning changes the Orb camera while reusing per-tile matrices and local CSS", () => {
  const layout = createLayout("orb", desktop);
  const frame = createSpatialFrame(layout);
  const motion = new SpatialMotion(layout, null);
  frame.update(motion, 0);
  const previous = frame.pieces.map((p) => ({
    matrix: p.matrix,
    transform: p.transform,
    cx: p.cx,
  }));
  for (let i = 0; i < 60; i++) {
    motion.scroll(5, 0, false);
    frame.update(motion, 1 / 60);
  }
  for (const [i, piece] of frame.pieces.entries()) {
    assert.equal(piece.matrix, previous[i].matrix);
    assert.equal(piece.transform, previous[i].transform);
    assert.notEqual(piece.cx, previous[i].cx);
  }
});

test("a morph can redirect mid-flight and land on the newly focused work", () => {
  const ring = createLayout("ring", desktop);
  const orb = createLayout("orb", desktop);
  const from = createSpatialFrame(ring);
  const to = createSpatialFrame(orb);
  from.update(new SpatialMotion(ring, "litopia"), 0);
  to.update(new SpatialMotion(orb, "litopia"), 0);
  const plan = buildMorphChoreography(from.pieces, to.pieces, desktop, "ring", "orb");
  const midway = captureMidFlight(plan, 0.5, to.pieces, desktop);
  const reverse = buildMorphChoreography(midway, from.pieces, desktop, "orb", "ring");
  const landed = sampleChoreography(reverse, 1, from.pieces, desktop);
  assert.equal(landed.length, from.pieces.length);
  const hero = landed.find((p) => p.workId === "litopia")!;
  near(hero.matrix[12], 0);
  near(hero.matrix[13], -18);
  near(hero.opacity, 1);
});

test("Field reuses its window while panning and covers every transition target through zoom", () => {
  const layout = createFieldLayout(works);
  const initial = initialField(layout, desktop, null);
  let current = initial.window;
  let refills = 0;
  for (let i = 1; i <= 180; i++) {
    const camera = { ...initial.camera, x: initial.camera.x - i * 5 };
    if (i > 60) camera.scale *= 1 + 0.6 * Math.sin((i - 60) / 20);
    const next = fieldWindow(layout, camera, desktop, current);
    if (current !== next) refills++;
    current = next;
    if (i === 60) assert.equal(refills, 1);
    const visible = itemsInRect(layout, viewRect(camera, desktop, 0.08));
    assert.ok(visible.length);
    for (const item of visible) assert.ok(current.items.includes(item));
  }
  assert.ok(refills < 60);
});

test("Field caches are isolated by layout and an empty catalog has no placements", () => {
  const first = createFieldLayout(works);
  const second = createFieldLayout(works.map((work) => ({ ...work, title: "Revised" })));
  const a = nearestPlacement(first, "litopia", 0, 0)!;
  const b = nearestPlacement(second, "litopia", 0, 0)!;
  assert.equal(a.id, b.id);
  assert.notEqual(a.title, b.title);
  const empty = createFieldLayout([]);
  assert.deepEqual(itemsInRect(empty, { x: 0, y: 0, ...desktop }), []);
  assert.equal(nearestPlacement(empty, "litopia", 0, 0), null);
});
