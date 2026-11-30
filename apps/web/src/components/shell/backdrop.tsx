import * as React from "react";

/** Sine-like wave across 2880 units with a 720-unit period, so translating by half is seamless. */
function wave(mid: number, amp: number, closed: boolean) {
  let d = `M0 ${mid} Q180 ${mid - amp} 360 ${mid}`;
  for (let x = 720; x <= 2880; x += 360) d += ` T${x} ${mid}`;
  return closed ? `${d} V120 H0 Z` : d;
}

const PARTICLES = [
  { l: 8, t: 72, s: 4, d: 0, amber: false }, { l: 18, t: 38, s: 3, d: 5, amber: false },
  { l: 31, t: 84, s: 3, d: 9, amber: true }, { l: 46, t: 64, s: 4, d: 2.5, amber: false },
  { l: 58, t: 30, s: 3, d: 11, amber: false }, { l: 69, t: 78, s: 4, d: 6.5, amber: false },
  { l: 82, t: 46, s: 3, d: 13, amber: true }, { l: 92, t: 70, s: 3, d: 3.5, amber: false },
];

/**
 * Ambient motion graphic for marketing / auth surfaces: drifting token-coloured light, a flowing
 * water-line ribbon and a few rising particles. Decorative, CSS-only (transform/opacity), static under
 * reduced motion and paused while the tab is hidden. Place inside a `relative isolate` container.
 */
export function MotionBackdrop() {
  return (
    <div className="aay-backdrop" aria-hidden="true">
      <div className="aay-blob aay-blob-1 aay-loop" />
      <div className="aay-blob aay-blob-2 aay-loop" />
      <div className="aay-blob aay-blob-3 aay-loop" />
      <svg className="aay-ribbon aay-ribbon-slow aay-loop" viewBox="0 0 2880 120" preserveAspectRatio="none">
        <path d={wave(70, 16, true)} fill="color-mix(in srgb, var(--accent) 5%, transparent)" />
      </svg>
      <svg className="aay-ribbon aay-loop" viewBox="0 0 2880 120" preserveAspectRatio="none">
        <path d={wave(62, 20, false)} fill="none" stroke="color-mix(in srgb, var(--accent) 28%, transparent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <path d={wave(84, 12, false)} fill="none" stroke="color-mix(in srgb, var(--kiri-crest) 24%, transparent)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      {PARTICLES.map((p, i) => (
        <span key={i} className="aay-particle aay-loop"
          style={{ left: `${p.l}%`, top: `${p.t}%`, width: p.s, height: p.s, animationDelay: `${p.d}s`,
            background: p.amber ? "var(--highlight)" : "color-mix(in srgb, var(--accent) 55%, transparent)" }} />
      ))}
    </div>
  );
}
