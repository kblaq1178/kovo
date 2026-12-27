/**
 * The hero scene: every black dot is one request on its way to a service. With Kovo, an
 * orange dot-matrix slash cuts the link between the public identity and the spending wallet,
 * and the requests pass through a mixnet field and leave it in a different order. With Nym
 * down, requests pile up against the cut and nothing goes further.
 */
import { B, type Rows } from "./bitmaps";

export type SceneMode = "with" | "without" | "down";

const INK = "#0B0D10", CUT = "#FF5500", PAPER = "#FFFFFF", TRACK = "#C4C8CE", FADED = "#E6E8EB";

interface Geometry {
  W: number; H: number; horiz: boolean;
  agent: [number, number]; lanes: number[]; start: number; end: number; cut: number;
  field: [number, number]; cross: [number, number]; svc: number;
}
const DESK: Geometry = { W: 1160, H: 520, horiz: true, agent: [100, 260], lanes: [140, 260, 380], start: 190, end: 800, cut: 300, field: [400, 700], cross: [80, 440], svc: 830 };
const MOB: Geometry = { W: 340, H: 660, horiz: false, agent: [40, 170], lanes: [70, 170, 270], start: 120, end: 560, cut: 222, field: [300, 500], cross: [16, 324], svc: 590 };

export interface Anchor { x: number; y: number; tx: number; ty: number }
export interface SceneLayout {
  mobile: boolean;
  height: number;
  anchors: Record<"agent" | "identity" | "wallet" | "field" | "svc0" | "svc1" | "svc2" | "saw0" | "saw1" | "saw2", Anchor>;
}

interface Packet { lane: number; d: number; wob: number; spd: number; stopped: boolean; alpha: number }

const hash = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };

export class Scene {
  private ctx: CanvasRenderingContext2D;
  private g: Geometry = DESK;
  private scale = 1;
  private mode: SceneMode = "with";
  private packets: Packet[] = [];
  private cutT = 1; private fieldT = 1; private downT = 0;
  private last = 0; private raf = 0; private alive = true;
  private reduce: boolean;
  private ro: ResizeObserver;

  constructor(private canvas: HTMLCanvasElement, private host: HTMLElement, private onLayout: (l: SceneLayout) => void, initial: SceneMode) {
    this.ctx = canvas.getContext("2d")!;
    this.reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.mode = initial;
    this.cutT = initial === "without" ? 0 : 1; this.fieldT = this.cutT; this.downT = initial === "down" ? 1 : 0;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    if (initial === "down") this.preparePile();
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  destroy() { this.alive = false; cancelAnimationFrame(this.raf); this.ro.disconnect(); }

  setMode(m: SceneMode) {
    this.mode = m;
    if (m !== "down") this.packets.forEach((p) => (p.stopped = false));
    if (this.reduce) { this.cutT = m === "without" ? 0 : 1; this.fieldT = this.cutT; this.downT = m === "down" ? 1 : 0; if (m === "down") this.preparePile(); }
  }

  private P(a: number, b: number): [number, number] { return this.g.horiz ? [a, b] : [b, a]; }

  private resetPackets() {
    const g = this.g;
    this.packets = [];
    for (let i = 0; i < 3; i++) for (let n = 0; n < 6; n++)
      this.packets.push({ lane: i, d: g.agent[0] + (n / 6) * (g.end - g.agent[0]), wob: (hash(i, n) - 0.5) * 2, spd: 0.75 + hash(n, i + 3) * 0.6, stopped: false, alpha: 1 });
  }

  /** Requests already waiting at the cut (first paint of the Nym-down state, or reduced motion). */
  private preparePile() {
    const g = this.g;
    const count = [0, 0, 0];
    this.packets.forEach((p) => { p.d = g.cut - 12 - 9 * count[p.lane]!++; p.stopped = true; p.alpha = 1; });
  }

  private resize() {
    const next = this.host.clientWidth <= 560 ? MOB : DESK;
    const switched = next !== this.g || this.packets.length === 0;
    this.g = next;
    const width = this.host.clientWidth;
    this.scale = width / this.g.W;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.g.W * this.scale * dpr);
    this.canvas.height = Math.round(this.g.H * this.scale * dpr);
    this.canvas.style.height = `${this.g.H * this.scale}px`;
    this.ctx.setTransform(this.scale * dpr, 0, 0, this.scale * dpr, 0, 0);
    if (switched) { this.resetPackets(); if (this.mode === "down") this.preparePile(); }
    this.onLayout(this.layout());
    if (this.reduce) this.draw(0);
  }

  private layout(): SceneLayout {
    const g = this.g, s = this.scale;
    const at = (a: number, b: number, tx = 0, ty = 0): Anchor => { const [x, y] = this.P(a, b); return { x: x * s, y: y * s, tx, ty }; };
    const slashBottom = g.cut - 22;
    if (g.horiz) {
      return {
        mobile: false, height: g.H * s,
        anchors: {
          agent: at(g.agent[0], g.agent[1] - 44, -50, -100),
          identity: at(slashBottom - 14, g.cross[1] + 16, -100, 0),
          wallet: at(slashBottom + 14, g.cross[1] + 16, 0, 0),
          field: at((g.field[0] + g.field[1]) / 2, g.cross[0], -50, -50),
          svc0: at(g.svc + 36, g.lanes[0]! - 22), svc1: at(g.svc + 36, g.lanes[1]! - 22), svc2: at(g.svc + 36, g.lanes[2]! - 22),
          saw0: at(g.svc + 36, g.lanes[0]! + 16), saw1: at(g.svc + 36, g.lanes[1]! + 16), saw2: at(g.svc + 36, g.lanes[2]! + 16),
        },
      };
    }
    return {
      mobile: true, height: g.H * s,
      anchors: {
        agent: at(g.agent[0], g.agent[1] + 40, 0, -50),
        identity: at(g.cut - 26, g.cross[0], 0, -100),
        wallet: at(g.cut + 30, g.cross[1], -100, 0),
        field: at(g.field[1], (g.cross[0] + g.cross[1]) / 2, -50, -50), // bottom edge: clear of the wallet tag
        svc0: at(g.svc + 30, g.lanes[0]!, -50, 0), svc1: at(g.svc + 30, g.lanes[1]!, -50, 0), svc2: at(g.svc + 30, g.lanes[2]!, -50, 0),
        saw0: at(0, 0), saw1: at(0, 0), saw2: at(0, 0),
      },
    };
  }

  private lanePoint(i: number, d: number): [number, number] {
    const g = this.g, [aA, bA] = g.agent, lane = g.lanes[i]!;
    if (d <= g.start) { const t = Math.max(0, (d - aA) / (g.start - aA)); const e = t * t * (3 - 2 * t); return [aA + (g.start - aA) * t, bA + (lane - bA) * e]; }
    return [d, lane];
  }

  private dot(a: number, b: number, r: number, col: string, alpha = 1) {
    const [x, y] = this.P(a, b); const c = this.ctx;
    c.globalAlpha = alpha; c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); c.globalAlpha = 1;
  }

  private bitmap(rows: Rows, ca: number, cb: number, pitch: number, r: number, col: string, alpha = 1) {
    const w0 = rows[0]!.length * pitch, h0 = rows.length * pitch, c = this.ctx;
    const [cx, cy] = this.P(ca, cb);
    c.globalAlpha = alpha; c.fillStyle = col;
    rows.forEach((row, y) => [...row].forEach((ch, x) => { if (ch === "#") { c.beginPath(); c.arc(cx - w0 / 2 + x * pitch + pitch / 2, cy - h0 / 2 + y * pitch + pitch / 2, r, 0, 7); c.fill(); } }));
    c.globalAlpha = 1;
  }

  private frame(now: number) {
    if (!this.alive) return;
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (!this.reduce) {
      const tc = this.mode === "without" ? 0 : 1, td = this.mode === "down" ? 1 : 0;
      this.cutT += (tc - this.cutT) * Math.min(1, dt * 3.2);
      this.fieldT += (tc - this.fieldT) * Math.min(1, dt * 2.2);
      this.downT += (td - this.downT) * Math.min(1, dt * 3.2);
      this.draw(dt);
    }
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private draw(dt: number) {
    const g = this.g, c = this.ctx, mode = this.mode;
    const [f0, f1] = g.field, [c0, c1] = g.cross;
    c.clearRect(0, 0, g.W, g.H);

    // Mixnet (or test connection): a dithered field, denser in the middle.
    if (this.fieldT > 0.01) {
      for (let a = f0; a <= f1; a += 9) for (let b = c0; b <= c1; b += 9) {
        const edge = Math.min(a - f0, f1 - a, b - c0, c1 - b) / 70;
        if (hash(a, b) < Math.min(1, 0.12 + edge * 0.55) * this.fieldT) this.dot(a, b, 1.7, mode === "down" ? FADED : "#CDD1D6");
      }
    }
    // Tracks
    for (let i = 0; i < 3; i++) for (let d = g.agent[0] + 14; d <= g.end; d += 10) {
      const [a, b] = this.lanePoint(i, d);
      if (this.fieldT > 0.5 && a > f0 - 4 && a < f1 + 4) continue;
      this.dot(a, b, 1.5, a > g.cut && this.downT > 0.5 ? FADED : TRACK);
    }
    // Agent and the three services
    const big = g.horiz;
    this.bitmap(B.agent, g.agent[0], g.agent[1], big ? 6 : 5, big ? 2.3 : 1.9, INK);
    [B.seller, B.rpc, B.trade].forEach((art, i) => this.bitmap(art, g.svc, g.lanes[i]!, big ? 5 : 4, big ? 1.9 : 1.5, INK, 1 - this.downT * 0.65));

    // The cut, drawn top to bottom, clearing a gap in the tracks.
    if (this.cutT > 0.01) {
      const steps = 46;
      for (let s = 0; s <= steps * this.cutT; s++) {
        const t = s / steps;
        const b = c0 + 6 + (c1 - c0 - 12) * t, a = g.cut + 22 - 44 * t;
        for (const off of [-5, 5]) { const [x, y] = this.P(a + off, b); c.fillStyle = PAPER; c.beginPath(); c.arc(x, y, 4.2, 0, 7); c.fill(); }
        this.dot(a - 3, b, 2.3, CUT); this.dot(a + 3, b, 2.3, CUT);
      }
    }

    // Requests
    for (const p of this.packets) {
      let speed = 70 * p.spd;
      const inField = this.fieldT > 0.5 && p.d > f0 && p.d < f1;
      if (inField && mode === "with") speed *= 0.9 + p.wob * 0.35; // mixing changes their order
      if (mode === "down" && !p.stopped && p.d < g.cut - 10) {
        const waiting = this.packets.filter((q) => q.lane === p.lane && q.stopped).length;
        const stopAt = g.cut - 12 - 9 * waiting;
        if (p.d + speed * dt >= stopAt) { p.d = stopAt; p.stopped = true; }
      }
      if (!p.stopped) p.d += speed * dt;
      if (p.d > g.end + 30) p.d = g.agent[0];
      p.alpha = mode === "down" && p.d > g.cut && !p.stopped ? Math.max(0, p.alpha - dt * 2) : Math.min(1, p.alpha + dt * 2);
      if (p.d < g.agent[0] + 12 || p.alpha <= 0) continue;
      let [a, b] = this.lanePoint(p.lane, p.d);
      if (inField && mode === "with") {
        const u = (p.d - f0) / (f1 - f0);
        b += Math.sin(u * Math.PI) * p.wob * (c1 - c0) * 0.42 + Math.sin(u * 9 + p.wob * 6) * 8 * Math.sin(u * Math.PI);
        b = Math.max(c0 + 10, Math.min(c1 - 10, b));
      }
      this.dot(a, b, 3.6, INK, p.alpha);
    }
  }
}
