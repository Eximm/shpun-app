const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const output = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/app/appearance/garlandModel.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const value = { exports: {} }; new Function('module', 'exports', output.outputText)(value, value.exports);
const { lampPositions, createLamps, exciteLamp, stepGarland, waveLight, scrollGarland, garlandSag, wirePath, createRig, idleGarlandLight } = value.exports;
for (const width of [280, 320, 393, 768, 1280, 2400]) {
  const points = lampPositions(width);
  assert.ok(points.length >= 7 && points.length <= 80);
  assert.ok(points.every(point => point.x >= 12 && point.x <= width - 12));
  assert.ok(points.every((p, i) => !i || p.x - points[i - 1].x >= 30), 'visible bulbs retain spacing');
}
const wave = { from: 3, started: 1000, strength: 1 };
assert.equal(waveLight(5, wave, 1080), 0, 'light has not reached the next bulb yet');
assert.ok(waveLight(5, wave, 1095) > .9);
assert.equal(waveLight(1, wave, 1095), waveLight(5, wave, 1095), 'wave travels in both directions');
for (const fps of [30, 60, 120]) {
  const lamps = createLamps(8); exciteLamp(lamps, 3);
  for (let frame = 0; frame < fps; frame++) stepGarland(lamps, 1 / fps);
  assert.ok(lamps[3].glow < .09, 'light decays');
  assert.ok(Math.abs(lamps[2].angle) > 0, 'neighbor responds to a tug');
  for (let frame = 0; frame < fps * 8; frame++) stepGarland(lamps, 1 / fps);
  assert.ok(lamps.every(lamp => Math.abs(lamp.angle) < .001), 'spring settles without perpetual shaking');
}
const lamps = createLamps(8);
for (let n = 0; n < 500; n++) { exciteLamp(lamps, 4, 10); stepGarland(lamps, 30); }
assert.ok(lamps.every(lamp => Number.isFinite(lamp.angle) && Math.abs(lamp.angle) <= .5), 'long frames and repeated swipes stay bounded');
console.log('PASS garland: responsive targets, traveling waves, coupled spring motion, damping and long-frame stability');

assert.ok(lampPositions(1280).length > lampPositions(393).length * 2, 'more smaller bulbs fill wide viewports');
const rig = createRig(1280, 42);
assert.ok(rig.anchors.length > createRig(393, 42).anchors.length, 'wide screens gain additional top-edge supports');
assert.deepEqual(rig, createRig(1280, 42), 'same session seed keeps attachments stable');
assert.notDeepEqual(rig.anchors, createRig(1280, 78).anchors, 'different seeds vary attachment points');
assert.ok(Math.max(...rig.sags) - Math.min(...rig.sags) > 5, 'sections have different hanging lengths');
const down = createLamps(12), up = createLamps(12);
scrollGarland(down, 90); scrollGarland(up, -90);
for (let i = 0; i < 8; i++) { stepGarland(down, 1 / 60); stepGarland(up, 1 / 60); }
assert.ok(down[6].lift < -5 && up[6].lift > 5, 'opposing scroll impulses move the cord in opposing directions');
const curve = wirePath(393, lampPositions(393), down, 0);
assert.ok(curve.startsWith('M 0 5') && curve.endsWith(',393 5'), 'endpoints stay attached to viewport edges while the cord deforms');
for (let i = 0; i < 600; i++) stepGarland(down, 1 / 60);
assert.ok(down.every(lamp => Math.abs(lamp.lift) < .001), 'rope bounces decay after scrolling stops');
console.log('PASS adaptive sag, viewport anchors, scroll direction, deformable cord and settling');

const idleSamples = Array.from({ length: 1200 }, (_, i) => idleGarlandLight(4, i * 16));
assert.ok(Math.min(...idleSamples) < .25 && Math.max(...idleSamples) > .85, 'idle light visibly brightens and dims without interaction');
assert.ok(idleSamples.every((level, i) => level >= .025 && level <= .995 && (!i || Math.abs(level - idleSamples[i - 1]) < .02)), 'no abrupt flashes between frames');
assert.ok(Math.abs(idleGarlandLight(1, 2000) - idleGarlandLight(7, 2000)) > .1, 'lights carry a wave instead of blinking in unison');
console.log('PASS idle garland: smooth travelling light, visible intensity range and bounded frame changes');
