import type { Rows } from "./bitmaps";

const COLORS: Record<string, string> = { "#": "#0B0D10", o: "#FF5500", m: "#C9CDD3", w: "#FFFFFF", g: "#4B5058" };

/** Renders a dot-matrix drawing as SVG circles. Decorative: hidden from screen readers. */
export function DotArt({ rows, pitch = 6, r, colors = {}, className }: { rows: Rows; pitch?: number; r?: number; colors?: Record<string, string>; className?: string }) {
  const radius = r ?? pitch * 0.38;
  const w = Math.max(...rows.map((x) => x.length)) * pitch;
  const h = rows.length * pitch;
  const dots: React.ReactElement[] = [];
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      const fill = colors[ch] ?? COLORS[ch];
      if (ch !== "." && fill) dots.push(<circle key={`${x}-${y}`} cx={x * pitch + pitch / 2} cy={y * pitch + pitch / 2} r={radius} fill={fill} />);
    }),
  );
  return (
    <svg className={className} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" focusable="false">
      {dots}
    </svg>
  );
}
