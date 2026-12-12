export const FROST_WAIT_MS = 10000;
export const FROST_GROW_MS = 55000;
export const FROST_KEY = "shpun.winter.frost-garden.v3";
export type FrostCut = { x: number; y: number; toX: number; toY: number; radius: number };
export type FrostLayer = { seed: number; born: number; opacity: number; frozen: number | null; retire: number | null; cuts: FrostCut[] };
export type FrostGarden = { corners: FrostLayer[][]; serial: number };
export function frostRandom(seed: number) {
  let value = seed >>> 0;
  return () => { value = (Math.imul(value, 1664525) + 1013904223) >>> 0; return value / 4294967296; };
}
export const frostEase = (value: number) => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };
export function layerGrowth(layer: FrostLayer, now: number) {
  return layer.frozen ?? Math.max(0, Math.min(1, (now - layer.born) / FROST_GROW_MS));
}
export function layerOpacity(layer: FrostLayer, now: number) {
  return now < layer.born ? 0 : layer.opacity * (layer.retire === null ? 1 : 1 - frostEase((now - layer.retire) / FROST_GROW_MS));
}
export function newFrostGarden(now: number, seed: number): FrostGarden {
  const random = frostRandom(seed);
  return { serial: seed >>> 0, corners: Array.from({ length: 4 }, () => [{ seed: Math.floor(random() * 4294967295),
    born: now - random() * 1200, opacity: 1, frozen: null, retire: null, cuts: [],
  }]) };
}
// Arrival time of a crystal front: every finger remains rooted in the corner,
// but curved channels advance at different speeds instead of a circular wipe.
export function frostArrival(seed: number, x: number, y: number) {
  const phase = (seed % 997) / 997 * Math.PI * 2;
  const radius = Math.hypot(x, y), angle = Math.atan2(y, x);
  const fingers = .72 + .2 * Math.sin(angle * 9 + radius * 5 + phase)
    + .08 * Math.sin(angle * 23 - radius * 8 + phase * 2);
  return radius / fingers;
}
export function frostBranches(seed: number) {
  const random = frostRandom(seed);
  // Connected glass-ice fields, not separate botanical fronds. A few large
  // overlapping fans keep the fine crystalline striations continuous.
  return Array.from({ length: 2 + Math.floor(random() * 2) }, (_, i) => {
    const top = i % 2 === 0;
    return {
      variant: Math.floor(random() * 4), x: top ? random() * .48 : -.04, y: top ? -.04 : random() * .48,
      angle: (top ? 62 + random() * 40 : 2 + random() * 30) * Math.PI / 180,
      size: .82 + random() * .34, alpha: .22 + random() * .13, delay: random() * .18,
    };
  });
}

export function wipeFrost(garden: FrostGarden, corner: number, cut: FrostCut, now: number) {
  // Freeze remaining crystals in place, cut all visible layers, then plant a
  // fresh, different pattern that grows from the edge after a quiet interval.
  const visible = garden.corners[corner].filter(layer => layer.born <= now && layerOpacity(layer, now) > .005);
  for (const layer of visible) {
    layer.opacity = layerOpacity(layer, now); layer.frozen = layerGrowth(layer, now);
    layer.retire = now + FROST_WAIT_MS;
    if (layer.cuts.length < 256) layer.cuts.push(cut);
    else { layer.opacity = 0; layer.cuts = []; }
  }
  const random = frostRandom((garden.serial + 1) >>> 0);
  garden.serial = Math.floor(random() * 4294967295);
  garden.corners[corner] = [...visible.sort((a, b) => b.opacity - a.opacity).slice(0, 3), {
    seed: garden.serial, born: now + FROST_WAIT_MS, opacity: 1, frozen: null, retire: null, cuts: [],
  }];
}
export function restoreFrostGarden(raw: string | null, now: number, seed: number): FrostGarden {
  try {
    const value = JSON.parse(raw || "null");
    if (!value || !Number.isSafeInteger(value.serial) || !Array.isArray(value.corners) || value.corners.length !== 4) throw new Error("bad garden");
    const validCut = (cut: FrostCut) => cut && [cut.x, cut.y, cut.toX, cut.toY, cut.radius].every(Number.isFinite)
      && [cut.x, cut.y, cut.toX, cut.toY].every(v => v >= -3 && v <= 4) && cut.radius >= .01 && cut.radius <= 1;
    const corners = value.corners.map((layers: FrostLayer[]) => {
      if (!Array.isArray(layers) || !layers.length || layers.length > 4) throw new Error("bad layers");
      return layers.map(layer => {
        if (!layer || !Number.isSafeInteger(layer.seed) || !Number.isFinite(layer.born) || Math.abs(layer.born - now) > 86400000
          || !Number.isFinite(layer.opacity) || layer.opacity < 0 || layer.opacity > 1
          || (layer.frozen !== null && (!Number.isFinite(layer.frozen) || layer.frozen < 0 || layer.frozen > 1))
          || (layer.retire !== null && (!Number.isFinite(layer.retire) || Math.abs(layer.retire - now) > 86400000))
          || !Array.isArray(layer.cuts) || layer.cuts.length > 256 || !layer.cuts.every(validCut)) throw new Error("bad frost");
        return { ...layer, cuts: layer.cuts.map(cut => ({ ...cut })) };
      });
    });
    return { serial: value.serial, corners };
  } catch { return newFrostGarden(now, seed); }
}
