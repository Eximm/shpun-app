import { useEffect, useId, useRef, useState } from "react";
import { useAppearance } from "./AppearanceProvider";
import { useWinterSound } from "./winterSound";
import { useI18n } from "../../shared/i18n";
import { bulbColor, createLamps, createRig, exciteLamp, garlandSag, GARLAND_COLORS, idleGarlandLight, lampPositions, lampY, scrollGarland, wirePath, stepGarland, waveLight, type GarlandWave } from "./garlandModel";
import "./winterGarland.css";

export function WinterGarland() {
  const { motion, phoneSnow } = useAppearance();
  const { t } = useI18n();
  const sound = useWinterSound();
  const id = useId().replace(/:/g, "");
  const root = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(360);
  const [celebrating, setCelebrating] = useState(false);
  const [rigSeed] = useState(() => {
    try {
      const stored = Number(sessionStorage.getItem("shpun.winter.garland.rig.v1"));
      if (stored > 0 && Number.isSafeInteger(stored)) return stored;
      const value = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
      sessionStorage.setItem("shpun.winter.garland.rig.v1", String(value)); return value;
    } catch { return 27493; }
  });
  const rig = createRig(width, rigSeed);
  const points = lampPositions(width, rig);
  const lamps = useRef(createLamps(points.length));
  const groups = useRef<Array<SVGGElement | null>>([]);
  const wires = useRef<Array<SVGPathElement | null>>([]);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const lights = useRef<Array<SVGEllipseElement | null>>([]);
  const glass = useRef<Array<SVGSVGElement | null>>([]);
  const positions = useRef<Array<{ x: number; y: number }>>([]);
  const waves = useRef<GarlandWave[]>([]);
  const touched = useRef(new Map<number, number>());
  const last = useRef({ lamp: -1, at: 0, screen: 0, party: -Infinity, sound: -Infinity });
  const phoneRef = useRef(phoneSnow);
  phoneRef.current = phoneSnow;
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const activate = useRef<(index: number, interactive?: boolean) => void>(() => {});

  useEffect(() => {
    const node = root.current, header = document.querySelector(".topbar");
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (!rect.width) return;
      // Fixed full-viewport decoration, not a child of the capped content column.
      // Convert the sticky header's viewport edge back through the app's CSS zoom.
      const scale = node.clientWidth / rect.width;
      node.style.top = `${Math.max(0, header?.getBoundingClientRect().bottom || 0) * scale}px`;
      setWidth(Math.round(node.clientWidth));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node); if (header) observer.observe(header);
    window.addEventListener("resize", measure, { passive: true });
    window.visualViewport?.addEventListener("resize", measure, { passive: true });
    measure();
    return () => {
      observer.disconnect(); window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    const count = points.length;
    lamps.current = createLamps(count); waves.current = []; touched.current.clear();
    let frame = 0, previous = 0, flashTimer = 0, partyTimer = 0, scrollAt = window.scrollY, shakeAt = -Infinity, tilt = 0;
    setCelebrating(false);
    const paint = (now: number, dt: number) => {
      if (motion) {
        const phone = phoneRef.current;
        const data = phone.data.current;
        const target = phone.enabled ? Math.max(-.7, Math.min(.7, -data.down.x * .65)) : 0;
        tilt += (target - tilt) * (1 - Math.exp(-Math.max(0, dt) * 5));
        if (phone.enabled && data.shakeAt > shakeAt) { shakeAt = data.shakeAt; scrollGarland(lamps.current, 65); }
        stepGarland(lamps.current, dt, points.map(point => rig.anchors[point.span + 1] - rig.anchors[point.span]));
      }
      const d = wirePath(width, points, motion ? lamps.current : undefined, motion ? now : 0, rig);
      wires.current.forEach(wire => wire?.setAttribute("d", d));
      waves.current = waves.current.filter(wave => now - wave.started < 1400 + count * 45);
      for (let i = 0; i < count; i++) {
        const lamp = lamps.current[i];
        const ambient = motion ? idleGarlandLight(i, now) : .42;
        const wave = motion ? Math.max(0, ...waves.current.map(value => waveLight(i, value, now))) : lamp.glow;
        const glow = Math.min(1, ambient + wave + lamp.glow * .5);
        const idle = motion ? Math.sin(now / 2300 + i * .7) * .018 : 0;
        const angle = motion ? lamp.angle + idle + tilt : 0;
        const y = motion ? lampY(points[i], lamp, i, width, now) : points[i].y;
        groups.current[i]?.setAttribute("transform", `translate(${points[i].x} ${y}) rotate(${angle * 180 / Math.PI})`);
        const center = { x: points[i].x - Math.sin(angle) * (points[i].drop + 24), y: y + Math.cos(angle) * (points[i].drop + 24) };
        positions.current[i] = center;
        const button = buttons.current[i];
        if (button) { button.style.left = `${center.x - 18}px`; button.style.top = `${center.y - 25}px`; }
        lights.current[i]?.setAttribute("opacity", String(glow));
        if (glass.current[i]) glass.current[i]!.style.filter = `brightness(${.28 + glow * 1.55}) saturate(${.85 + glow * .4})`;
      }
    };
    const tick = (now: number) => {
      paint(now, previous ? (now - previous) / 1000 : 0); previous = now;
      frame = requestAnimationFrame(tick);
    };
    const start = () => { if (!frame && motion && !document.hidden) { previous = 0; frame = requestAnimationFrame(tick); } };
    const stop = () => { cancelAnimationFrame(frame); frame = 0; previous = 0; };
    const visibility = () => {
      scrollAt = window.scrollY;
      if (document.hidden) stop(); else start();
    };
    activate.current = (index, interactive = true) => {
      const now = performance.now();
      if (index < 0 || index >= count || document.hidden) return;
      if (last.current.lamp === index && now - last.current.at < 110) return;
      last.current.lamp = index; last.current.at = now;
      exciteLamp(lamps.current, index, interactive ? 1 : .35);
      waves.current = [...waves.current.slice(-5), { from: index, started: now, strength: interactive ? .8 : .35 }];
      if (interactive) {
        touched.current.set(index, now);
        for (const [key, at] of touched.current) if (now - at > 3500) touched.current.delete(key);
        if (now - last.current.sound > 380) { last.current.sound = now; soundRef.current.play("bell"); }
        if (touched.current.size >= count && now - last.current.party > 6000) {
          last.current.party = now; touched.current.clear(); setCelebrating(true);
          for (let i = 0; i < count; i++) exciteLamp(lamps.current, i, .7);
          waves.current = [0, 1, 2, 3].map(i => ({ from: i % 2 ? count - 1 : 0, started: now + i * 500, strength: .8 }));
          clearTimeout(partyTimer); partyTimer = window.setTimeout(() => setCelebrating(false), 3500);
        }
      }
      if (!motion) {
        paint(now, 0); clearTimeout(flashTimer);
        flashTimer = window.setTimeout(() => { lamps.current.forEach(lamp => { lamp.glow = 0; }); paint(performance.now(), 0); }, 350);
      }
    };
    const pointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest("dialog, [role=dialog], input, textarea, select, button, a, [role=button]")) return;
      if (event.type === "pointermove" && event.pointerType !== "mouse" && !event.buttons) return;
      const node = root.current, rect = node?.getBoundingClientRect();
      if (!node || !rect?.width || !rect.height) return;
      const x = (event.clientX - rect.left) * width / rect.width;
      const y = (event.clientY - rect.top) * node.clientHeight / rect.height;
      let best = -1, distance = Infinity;
      positions.current.forEach((point, index) => {
        const dx = Math.abs(point.x - x), dy = Math.abs(point.y - y);
        if (dx < 20 && dy < 27 && dx + dy * .35 < distance) { distance = dx + dy * .35; best = index; }
      });
      if (best >= 0) activate.current(best);
    };
    const screenAction = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest(".winter-garland, dialog, [role=dialog]")) return;
      const now = performance.now();
      if (!motion || !target.closest("button, a, [role=button]") || now - last.current.screen < 700) return;
      last.current.screen = now;
      const rect = root.current?.getBoundingClientRect();
      if (rect?.width) activate.current(Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * (count - 1)), false);
    };
    const scroll = (event: Event) => {
      // Inner dialogs must not tug a decoration behind them.
      if (event.target !== document && event.target !== window && event.target !== document.documentElement && event.target !== document.body) return;
      const next = window.scrollY, delta = next - scrollAt; scrollAt = next;
      if (motion && !document.hidden && Math.abs(delta) > .2) scrollGarland(lamps.current, delta);
    };
    paint(performance.now(), 0); start();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pointerdown", pointer, { passive: true });
    window.addEventListener("pointermove", pointer, { passive: true });
    window.addEventListener("pointerdown", screenAction, { passive: true });
    window.addEventListener("scroll", scroll, { passive: true, capture: true });
    return () => {
      stop(); clearTimeout(flashTimer); clearTimeout(partyTimer); activate.current = () => {};
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pointerdown", pointer); window.removeEventListener("pointermove", pointer);
      window.removeEventListener("pointerdown", screenAction); window.removeEventListener("scroll", scroll, true);
    };
  }, [width, motion, rigSeed]); // eslint-disable-line react-hooks/exhaustive-deps

  return <>
    <div className="winter-garland-space" style={{ height: garlandSag(width, rig) + 62 }} aria-hidden="true" />
    <section ref={root} className={`winter-garland${celebrating ? " winter-garland--celebrating" : ""}`} style={{ height: garlandSag(width, rig) + 104 }} aria-label={t("appearance.garland.title")}>
      <svg className="winter-garland__wire" width="100%" height="100%" viewBox={`0 0 ${width} ${garlandSag(width, rig) + 104}`} aria-hidden="true">
        <defs>{GARLAND_COLORS.map((color, i) => <radialGradient key={color} id={`${id}-halo-${i}`}><stop stopColor={color} stopOpacity=".6" /><stop offset=".35" stopColor={color} stopOpacity=".22" /><stop offset="1" stopColor={color} stopOpacity="0" /></radialGradient>)}</defs>
        {[{ color: "#0009", size: 3.5 }, { color: "#2d4834", size: 2 }, { color: "#82906b", size: .5 }].map((wire, i) => <path key={i} ref={node => { wires.current[i] = node; }} d={wirePath(width, points, undefined, 0, rig)} fill="none" stroke={wire.color} strokeWidth={wire.size} strokeDasharray={i === 2 ? "3 5" : undefined} opacity={i === 2 ? .55 : 1} />)}
        <g className="winter-garland__anchors" fill="#172a20" stroke="#ae9666" strokeWidth="1">
          {rig.anchors.map((anchor, i) => <g key={i}>
            <path d={`M${anchor} -4v9`} stroke="#556346" strokeWidth="2.2" />
            <circle cx={Math.max(1, Math.min(width - 1, anchor))} cy="5" r="3.2" />
            <path d={`M${anchor - 1.5} 4h3`} stroke="#d7c08f" strokeWidth=".6" />
          </g>)}
        </g>
        {points.map((point, i) => <g className="winter-garland__bulb" key={i} ref={node => { groups.current[i] = node; }} transform={`translate(${point.x} ${point.y})`}>
          <path d={`M0 0v${point.drop + 3}`} stroke="#243d2c" strokeWidth="2" />
          <path d={`M-.5 0v${point.drop + 3}`} stroke="#7d8965" strokeWidth=".55" opacity=".7" />
          <ellipse ref={node => { lights.current[i] = node; }} cx="0" cy={point.drop + 26} rx="29" ry="32" fill={`url(#${id}-halo-${bulbColor(i)})`} opacity=".3" />
          <svg ref={node => { glass.current[i] = node; }} className="winter-garland__glass" x="-22" y={point.drop - 2} width="44" height="44" viewBox={`${bulbColor(i) % 2} ${Math.floor(bulbColor(i) / 2)} 1 1`} overflow="hidden">
            <image href="/themes/garland/glass-bulbs-atlas.png" width="2" height="2" />
          </svg>
        </g>)}
      </svg>
      {points.map((point, i) => <button key={i} ref={node => { buttons.current[i] = node; }} className="winter-garland__lamp" type="button" tabIndex={i === 0 ? 0 : -1}
        style={{ left: point.x - 18, top: point.y + point.drop }} aria-label={t("appearance.garland.lamp", { n: i + 1 })}
        onKeyDown={event => {
          if (["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? points.length - 1 : (i + (event.key === "ArrowRight" ? 1 : -1) + points.length) % points.length;
            buttons.current[next]?.focus();
          }
        }} onClick={() => activate.current(i)} />)}
      <span className="winter-garland__status" aria-live="polite">{t(celebrating ? "appearance.garland.secret" : "appearance.garland.hint")}</span>
    </section>
  </>;
}
