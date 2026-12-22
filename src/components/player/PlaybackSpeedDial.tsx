import React, { useRef } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";

interface PlaybackSpeedDialProps {
  speed: number;
  onChange: (nextSpeed: number) => void;
}

const MIN_SPEED = 0.25;
const MAX_SPEED = 3.0;
const STEP = 0.05;
const PRESETS = [0.75, 1.0, 1.25, 1.5, 2.0];

function clampSpeed(val: number): number {
  const snapped = Math.round(val / STEP) * STEP;
  return Number(Math.min(MAX_SPEED, Math.max(MIN_SPEED, snapped)).toFixed(2));
}

export const PlaybackSpeedDial: React.FC<PlaybackSpeedDialProps> = ({ speed, onChange }) => {
  const dragStartRef = useRef<{ x: number; startSpeed: number } | null>(null);

  const normalized = (speed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED);
  const startAngle = -130;
  const endAngle = 130;
  const currentAngle = startAngle + normalized * (endAngle - startAngle);

  const ticks = Array.from({ length: 23 }, (_, i) => {
    const ratio = i / 22;
    const angle = startAngle + ratio * (endAngle - startAngle);
    const isMajor = i % 2 === 0;
    const active = ratio <= normalized + 0.005;
    return { angle, isMajor, active };
  });

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? STEP : -STEP;
    onChange(clampSpeed(speed + delta));
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, startSpeed: speed };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const deltaSteps = Math.round(dx / 6) * STEP;
    onChange(clampSpeed(dragStartRef.current.startSpeed + deltaSteps));
  };

  const handlePointerUp = () => {
    dragStartRef.current = null;
  };

  return (
    <div className="player-popover speed-dial-wrap" onWheel={handleWheel}>
      <div
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            color: "#a1a1aa",
          }}
        >
          Playback Speed
        </span>
        <button
          type="button"
          className="ctrl-btn"
          style={{ height: 24, fontSize: 11 }}
          onClick={() => onChange(1.0)}
          title="Reset to 1.00x"
        >
          <RotateCcw size={12} /> 1.00x
        </button>
      </div>

      {/* Hardware-style Matte Glass rotary detent dial */}
      <svg
        viewBox="0 0 200 132"
        width={200}
        height={132}
        style={{ cursor: "ew-resize", touchAction: "none" }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        <defs>
          <radialGradient id="dialKnobGrad" cx="35%" cy="25%" r="75%">
            <stop offset="0%" stopColor="#2a2a30" />
            <stop offset="65%" stopColor="#17171b" />
            <stop offset="100%" stopColor="#0f0f12" />
          </radialGradient>
        </defs>

        {ticks.map((t, i) => {
          const rad = ((t.angle - 90) * Math.PI) / 180;
          const rOuter = 82;
          const rInner = t.isMajor ? 68 : 74;
          const x1 = 100 + rInner * Math.cos(rad);
          const y1 = 104 + rInner * Math.sin(rad);
          const x2 = 100 + rOuter * Math.cos(rad);
          const y2 = 104 + rOuter * Math.sin(rad);
          return (
            <line
              key={i}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={t.active ? "#f4f4f6" : "rgba(255,255,255,0.18)"}
              strokeWidth={t.isMajor ? 2 : 1.2}
              strokeLinecap="round"
            />
          );
        })}

        {/* Machined center knob with specular rim */}
        <circle
          cx={100}
          cy={104}
          r={48}
          fill="url(#dialKnobGrad)"
          stroke="rgba(255,255,255,0.2)"
          strokeWidth={1.5}
        />
        <circle
          cx={100}
          cy={104}
          r={44}
          fill="none"
          stroke="rgba(255,255,255,0.06)"
          strokeWidth={1}
        />
        <g transform={`rotate(${currentAngle} 100 104)`}>
          <line
            x1={100}
            y1={62}
            x2={100}
            y2={76}
            stroke="#ffffff"
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        </g>

        <text
          x={100}
          y={109}
          textAnchor="middle"
          fill="#f4f4f6"
          fontSize={20}
          fontWeight={600}
          className="mono"
        >
          {speed.toFixed(2)}x
        </text>
      </svg>

      <div style={{ display: "flex", alignItems: "center", gap: 8, width: "100%" }}>
        <button
          type="button"
          className="btn btn-sm"
          style={{ flex: 1 }}
          onClick={() => onChange(clampSpeed(speed - STEP))}
        >
          <Minus size={13} /> 0.05
        </button>
        <button
          type="button"
          className="btn btn-sm"
          style={{ flex: 1 }}
          onClick={() => onChange(clampSpeed(speed + STEP))}
        >
          <Plus size={13} /> 0.05
        </button>
      </div>

      <div className="speed-presets">
        {PRESETS.map((p) => (
          <button
            type="button"
            key={p}
            className={`speed-chip mono ${Math.abs(speed - p) < 0.01 ? "active" : ""}`}
            onClick={() => onChange(p)}
          >
            {p}x
          </button>
        ))}
      </div>
    </div>
  );
};
