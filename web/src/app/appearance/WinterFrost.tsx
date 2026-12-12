import { useEffect, useRef } from "react";
import { useAppearance } from "./AppearanceProvider";
import { FROST_GROW_MS, FROST_KEY, frostArrival, frostBranches, frostEase, layerGrowth, layerOpacity, restoreFrostGarden, wipeFrost, type FrostCut } from "./frostModel";
import "./winterFrost.css";

export function WinterFrost() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { motion } = useAppearance();
  useEffect(() => {
    const node = canvas.current, context = node?.getContext("2d");
    if (!node || !context) return;
    let seed = 27493;
    try { seed = crypto.getRandomValues(new Uint32Array(1))[0]; } catch { /* deterministic fallback */ }
    let raw: string | null = null;
    try { raw = sessionStorage.getItem(FROST_KEY); } catch { /* optional persistence */ }
    const garden = restoreFrostGarden(raw, Date.now(), seed);
    const image = new Image(), tile = document.createElement("canvas"), tileContext = tile.getContext("2d");
    const stamps: HTMLCanvasElement[] = [];
    const mask = document.createElement("canvas"); mask.width = mask.height = 128;
    const maskContext = mask.getContext("2d");
    if (!maskContext) return;
    const arrivalCache = new Map<number, Float32Array>();
    const maskPixels = maskContext.createImageData(128, 128);
    if (!tileContext) return;
    const pointers = new Map<number, { x: number; y: number }>();
    const branchCache = new Map<number, ReturnType<typeof frostBranches>>();
    let width = 1, height = 1, corner = 1, saveTimer = 0, drawFrame = 0, growthTimer = 0, loaded = false, ratio = 1;
    function persist() { try { sessionStorage.setItem(FROST_KEY, JSON.stringify(garden)); } catch { /* keep the current session usable */ } }
    function redraw() {
      if (!loaded || document.hidden) return;
      context!.clearRect(0, 0, width, height);
      const now = Date.now();
      const corners = [[0, 0, 0], [width, 0, Math.PI / 2], [width, height, Math.PI], [0, height, -Math.PI / 2]];
      garden.corners.forEach((layers, index) => {
        const [x, y, angle] = corners[index];
        for (const layer of layers) {
          const opacity = layerOpacity(layer, now), growth = layerGrowth(layer, now);
          if (opacity < .003 || growth <= 0) continue;
          tileContext!.clearRect(0, 0, corner, corner);
          let branches = branchCache.get(layer.seed);
          if (!branches) { branches = frostBranches(layer.seed); if (branchCache.size > 64) branchCache.clear(); branchCache.set(layer.seed, branches); }
          branches.forEach(branch => {
            const size = corner * branch.size;
            tileContext!.save(); tileContext!.translate(branch.x * corner, branch.y * corner); tileContext!.rotate(branch.angle);
            // Reveal the crystal from its rooted stem to its tips, rather than
            // fading a complete corner image back in after a wipe.
            tileContext!.globalAlpha = branch.alpha;
            tileContext!.drawImage(stamps[branch.variant], -size * .15, -size * .85, size, size);
            tileContext!.restore();
          });
          let arrivals = arrivalCache.get(layer.seed);
          if (!arrivals) {
            arrivals = Float32Array.from({ length: 128 * 128 }, (_, i) => frostArrival(layer.seed, i % 128 / 128, Math.floor(i / 128) / 128));
            if (arrivalCache.size > 32) arrivalCache.clear();
            arrivalCache.set(layer.seed, arrivals);
          }
          for (let i = 0; i < arrivals.length; i++) {
            maskPixels.data[i * 4] = maskPixels.data[i * 4 + 1] = maskPixels.data[i * 4 + 2] = 255;
            maskPixels.data[i * 4 + 3] = Math.round(255 * frostEase((growth * 2.5 - arrivals[i]) / .09));
          }
          maskContext!.putImageData(maskPixels, 0, 0);
          tileContext!.save(); tileContext!.globalCompositeOperation = "destination-in";
          tileContext!.drawImage(mask, 0, 0, corner, corner); tileContext!.restore();
          // A connected ice field fades into clear glass toward the interior,
          // so the rectangular atlas cells never become visible patches.
          tileContext!.save(); tileContext!.globalCompositeOperation = "destination-in";
          const edge = tileContext!.createRadialGradient(0, 0, 0, 0, 0, corner);
          edge.addColorStop(0, "#fff"); edge.addColorStop(.3, "#ffff");
          edge.addColorStop(.65, "#ffffff99"); edge.addColorStop(1, "#ffffff00");
          tileContext!.fillStyle = edge; tileContext!.fillRect(0, 0, corner, corner); tileContext!.restore();
          tileContext!.save(); tileContext!.globalCompositeOperation = "destination-out";
          tileContext!.lineCap = "round"; tileContext!.lineJoin = "round";
          for (const cut of layer.cuts) {
            tileContext!.lineWidth = cut.radius * corner * 2;
            tileContext!.beginPath(); tileContext!.moveTo(cut.x * corner, cut.y * corner);
            tileContext!.lineTo(cut.toX * corner + .01, cut.toY * corner + .01); tileContext!.stroke();
          }
          tileContext!.restore();
          context!.save(); context!.translate(x, y); context!.rotate(angle); context!.globalAlpha = opacity;
          context!.drawImage(tile, 0, 0, tile.width, tile.height, 0, 0, corner, corner); context!.restore();
        }
      });
      node!.classList.add("winter-frost__canvas--ready");
    }
    function schedule() {
      clearTimeout(growthTimer);
      if (!loaded || document.hidden) return;
      const now = Date.now(); let wait = Infinity;
      for (const layers of garden.corners) for (const layer of layers) {
        if (layer.born > now) wait = Math.min(wait, layer.born - now);
        else if ((layer.frozen === null && now < layer.born + FROST_GROW_MS)
          || (layer.retire !== null && now >= layer.retire && now < layer.retire + FROST_GROW_MS)) wait = Math.min(wait, motion ? 250 : 1000);
        if (layer.retire !== null && layer.retire > now) wait = Math.min(wait, layer.retire - now);
      }
      if (Number.isFinite(wait)) growthTimer = window.setTimeout(() => { redraw(); schedule(); }, Math.max(100, wait));
    }
    function paint() {
      width = node!.clientWidth; height = node!.clientHeight;
      if (!width || !height) return;
      ratio = Math.min(2, devicePixelRatio || 1);
      node!.width = Math.round(width * ratio); node!.height = Math.round(height * ratio);
      context!.setTransform(ratio, 0, 0, ratio, 0, 0);
      corner = Math.min(200, width * .28, height * .24);
      tile.width = Math.ceil(corner * ratio); tile.height = Math.ceil(corner * ratio);
      tileContext!.setTransform(tile.width / corner, 0, 0, tile.height / corner, 0, 0);
      redraw(); schedule();
    }
    function toCorner(index: number, x: number, y: number) {
      return index === 0 ? { x, y } : index === 1 ? { x: y, y: width - x }
        : index === 2 ? { x: width - x, y: height - y } : { x: height - y, y: x };
    }
    function wipe(event: PointerEvent) {
      if (!loaded || (event.type !== "pointerdown" && !event.buttons && !pointers.has(event.pointerId))) return;
      const rect = node!.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
      const previous = pointers.get(event.pointerId) ?? { x, y };
      pointers.set(event.pointerId, { x, y });
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      let changed = false;
      for (let index = 0; index < 4; index++) {
        const a = toCorner(index, previous.x * width, previous.y * height), b = toCorner(index, x * width, y * height);
        if (Math.min(a.x, b.x) > corner + 25 || Math.max(a.x, b.x) < -25 || Math.min(a.y, b.y) > corner + 25 || Math.max(a.y, b.y) < -25) continue;
        const limit = (value: number) => Math.max(-3, Math.min(4, value / corner));
        const cut: FrostCut = { x: limit(a.x), y: limit(a.y), toX: limit(b.x), toY: limit(b.y), radius: Math.min(1, 25 / corner) };
        wipeFrost(garden, index, cut, Date.now()); changed = true;
      }
      if (!changed) return;
      if (!drawFrame) drawFrame = requestAnimationFrame(() => { drawFrame = 0; redraw(); schedule(); });
      clearTimeout(saveTimer); saveTimer = window.setTimeout(persist, 250);
    }
    const release = (event: PointerEvent) => {
      pointers.delete(event.pointerId); cancelAnimationFrame(drawFrame); drawFrame = 0;
      redraw(); schedule(); persist();
    };
    const visibility = () => {
      clearTimeout(growthTimer);
      if (document.hidden) { cancelAnimationFrame(drawFrame); drawFrame = 0; persist(); }
      else { redraw(); schedule(); }
    };
    image.onload = () => {
      const sw = image.naturalWidth / 2, sh = image.naturalHeight / 2;
      for (let i = 0; i < 4; i++) {
        const stamp = document.createElement("canvas"); stamp.width = stamp.height = 384;
        const ctx = stamp.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(image, i % 2 * sw, Math.floor(i / 2) * sh, sw, sh, 0, 0, 384, 384);
        ctx.globalCompositeOperation = "destination-in";
        for (const vertical of [false, true]) {
          const fade = ctx.createLinearGradient(0, 0, vertical ? 0 : 384, vertical ? 384 : 0);
          fade.addColorStop(0, "#fff0"); fade.addColorStop(.09, "#ffff");
          fade.addColorStop(.91, "#ffff"); fade.addColorStop(1, "#fff0");
          ctx.fillStyle = fade; ctx.fillRect(0, 0, 384, 384);
        }
        stamps.push(stamp);
      }
      loaded = true; paint();
    };
    image.src = "/themes/garland/window-frost-atlas.png";
    const resize = new ResizeObserver(paint); resize.observe(node);
    window.addEventListener("pointerdown", wipe, { passive: true });
    window.addEventListener("pointermove", wipe, { passive: true });
    window.addEventListener("pointerup", release, { passive: true });
    window.addEventListener("pointercancel", release, { passive: true });
    document.addEventListener("visibilitychange", visibility);
    return () => {
      image.onload = null; resize.disconnect(); clearTimeout(saveTimer); clearTimeout(growthTimer); cancelAnimationFrame(drawFrame); persist();
      window.removeEventListener("pointerdown", wipe); window.removeEventListener("pointermove", wipe);
      window.removeEventListener("pointerup", release); window.removeEventListener("pointercancel", release);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [motion]);
  return <div className="winter-frost" aria-hidden="true"><canvas ref={canvas} className="winter-frost__canvas" /></div>;
}
