export type GarlandLamp = { angle: number; velocity: number; glow: number; lift: number; liftVelocity: number };
export type GarlandWave = { from: number; started: number; strength: number };
export const GARLAND_COLORS = ["#ed5458", "#ffd27b", "#85c585", "#68b6f2"];
export const bulbColor = (index: number) => [1, 0, 2, 1, 3, 0, 1, 2][index % 8];
export function idleGarlandLight(index: number, now: number) {
  // A continuous travelling envelope, not a blink/toggle. Neighboring bulbs
  // overlap in brightness, so a gentle stream of color travels along the wire.
  const crest = .5 + .5 * Math.sin(now / 850 - index * .8);
  const shimmer = .5 + .5 * Math.sin(now / 4300 + index * .23);
  return .025 + .9 * crest * crest + .07 * shimmer;
}
export type GarlandRig = { anchors: number[]; sags: number[] };
export function createRig(width: number, seed = 27493): GarlandRig {
  let state = seed >>> 0;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  const spans = Math.max(1, Math.min(6, Math.floor(width / 420) + 1));
  const weights = Array.from({ length: spans }, () => .65 + random() * .75);
  const total = weights.reduce((sum, value) => sum + value, 0);
  const anchors = [0];
  weights.forEach(weight => anchors.push(anchors[anchors.length - 1] + weight / total * width));
  anchors[anchors.length - 1] = width;
  const sags = weights.map((_, i) => Math.max(16, Math.min(74, (anchors[i + 1] - anchors[i]) * (.085 + random() * .075))));
  return { anchors, sags };
}
export function garlandSag(width: number, rig = createRig(width)) {
  return Math.max(...rig.sags);
}
function rigSpan(x: number, rig: GarlandRig) {
  return Math.min(rig.sags.length - 1, Math.max(0, rig.anchors.findIndex((anchor, i) => i > 0 && x <= anchor) - 1));
}
export function wireHeight(t: number, width: number, rig = createRig(width)) {
  const x = t * width, span = rigSpan(x, rig);
  const u = (x - rig.anchors[span]) / Math.max(1, rig.anchors[span + 1] - rig.anchors[span]);
  return 5 + 4 * rig.sags[span] * u * (1 - u);
}

export function lampPositions(width: number, rig = createRig(width)) {
  const count = Math.max(7, Math.min(80, Math.round(width / 36)));
  return Array.from({ length: count }, (_, i) => {
    const x = 12 + i * Math.max(0, width - 24) / (count - 1);
    const span = rigSpan(x, rig);
    const u = (x - rig.anchors[span]) / Math.max(1, rig.anchors[span + 1] - rig.anchors[span]);
    return { x, y: wireHeight(x / Math.max(1, width), width, rig), drop: 5 + i * 7 % 4, span, weight: Math.sin(Math.PI * u) };
  });
}
export function createLamps(count: number): GarlandLamp[] {
  return Array.from({ length: count }, () => ({ angle: 0, velocity: 0, glow: 0, lift: 0, liftVelocity: 0 }));
}
export function exciteLamp(lamps: GarlandLamp[], index: number, strength = 1) {
  const lamp = lamps[index];
  if (!lamp) return;
  lamp.glow = Math.min(1, lamp.glow + strength);
  lamp.velocity = Math.max(-3, Math.min(3, lamp.velocity + (index % 2 ? 1 : -1) * strength * 1.8));
  lamp.liftVelocity = Math.max(-100, lamp.liftVelocity - strength * 28);
}
export function scrollGarland(lamps: GarlandLamp[], delta: number) {
  const impulse = Math.max(-110, Math.min(110, -delta * 1.6));
  for (let i = 0; i < lamps.length; i++) {
    const envelope = Math.sin(Math.PI * (i + .4) / (lamps.length - .2));
    lamps[i].liftVelocity = Math.max(-240, Math.min(240, lamps[i].liftVelocity + impulse * envelope));
    lamps[i].velocity = Math.max(-3, Math.min(3, lamps[i].velocity + impulse * .009 * Math.cos(i * .38)));
  }
}
export function stepGarland(lamps: GarlandLamp[], seconds: number, spans?: number[]) {
  const dt = Math.max(0, Math.min(.034, seconds));
  const angles = lamps.map(lamp => lamp.angle);
  const lifts = lamps.map(lamp => lamp.lift);
  for (let i = 0; i < lamps.length; i++) {
    const lamp = lamps[i];
    const neighbors = (angles[i - 1] ?? angles[i]) + (angles[i + 1] ?? angles[i]) - 2 * angles[i];
    const rope = (lifts[i - 1] ?? 0) + (lifts[i + 1] ?? 0) - 2 * lifts[i];
    const tension = spans ? Math.max(.6, Math.min(1.8, 340 / spans[i])) : 1;
    lamp.liftVelocity += (-32 * tension * lamp.lift - 6 * Math.sqrt(tension) * lamp.liftVelocity + rope * 45) * dt;
    lamp.lift = Math.max(-30, Math.min(38, lamp.lift + lamp.liftVelocity * dt));
    lamp.velocity += (-25 * lamp.angle - 5 * lamp.velocity + neighbors * 9) * dt;
    lamp.angle = Math.max(-.5, Math.min(.5, lamp.angle + lamp.velocity * dt));
    lamp.glow *= Math.exp(-2.5 * dt);
  }
}
export function wirePath(width: number, points = lampPositions(width), lamps?: GarlandLamp[], time = 0, rig = createRig(width)) {
  let d = "";
  for (let span = 0; span < rig.sags.length; span++) {
    const nodes = [{ x: rig.anchors[span], y: 5 }, ...points.flatMap((point, i) => point.span === span ? [{ x: point.x,
      y: point.y + ((lamps?.[i]?.lift || 0) + (time ? Math.sin(time / 1900 + i * .35) * 1.1 : 0)) * point.weight,
    }] : []), { x: rig.anchors[span + 1], y: 5 }];
    d += `M ${nodes[0].x} 5`;
    for (let i = 0; i < nodes.length - 1; i++) {
      const p0 = nodes[i - 1] || nodes[i], p1 = nodes[i], p2 = nodes[i + 1], p3 = nodes[i + 2] || p2;
      d += ` C ${p1.x + (p2.x - p0.x) / 6} ${p1.y + (p2.y - p0.y) / 6},${p2.x - (p3.x - p1.x) / 6} ${p2.y - (p3.y - p1.y) / 6},${p2.x} ${p2.y}`;
    }
  }
  return d;
}
export function lampY(point: { x: number; y: number; weight: number }, lamp: GarlandLamp, index: number, _width: number, time: number) {
  return point.y + (lamp.lift + Math.sin(time / 1900 + index * .35) * 1.1) * point.weight;
}
export function waveLight(index: number, wave: GarlandWave, now: number) {
  const age = (now - wave.started) / 1000 - Math.abs(index - wave.from) * .045;
  return age < 0 ? 0 : wave.strength * Math.exp(-age * 4);
}
