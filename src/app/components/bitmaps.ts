/** Dot-matrix drawings. "#" ink, "o" orange (the cut), "m" soft grey, "w" white, "." empty. */
export type Rows = string[];

export const B = {
  agent: [".#.#.#.#.", "#########", ".#.....#.", "##.###.##", ".#.#.#.#.", "##.###.##", ".#.....#.", "#########", ".#.#.#.#."],
  seller: [".......#.", ".......#.", "....#..#.", "....#..#.", ".#..#..#.", ".#..#..#.", ".#..#..#.", "#########"],
  rpc: ["#########", "#.......#", "#########", ".........", "#########", "#.......#", "#########", ".........", "#########"],
  trade: ["......#..", "......##.", "#########", "......##.", "......#..", "..#......", ".##......", "#########", ".##......", "..#......"],
  globe: ["..#####..", ".#..#..#.", "#...#...#", "#########", "#...#...#", "#########", "#...#...#", ".#..#..#.", "..#####.."],
  shield: [".#######.", "#.......#", "#..###..#", "#..#.#..#", "#..###..#", ".#.....#.", "..#...#..", "...#.#...", "....#...."],
  receipt: ["#########", "#.......#", "#.#####.#", "#.......#", "#.mmmmm.#", "#.......#", "#.mmm...#", "#.......#", "#.#.#.#.#"],
  // Public identity: an ID card with a face and name lines.
  idcard: ["############", "#..........#", "#.##..####.#", "#.##.......#", "#....#####.#", "#.##.......#", "#.##..###..#", "#..........#", "############"],
  // Spending wallet: a wallet with a clasp.
  wallet: [".##########.", "#..........#", "############", "#.......####", "#.......#..#", "#.......####", "#..........#", "############"],
} satisfies Record<string, Rows>;

export const FONT: Record<string, Rows> = {
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "3": ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
  "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  k: ["#....", "#....", "#..#.", "#.#..", "##...", "#.#..", "#..#."],
  o: [".....", ".....", ".###.", "#...#", "#...#", "#...#", ".###."],
  v: [".....", ".....", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
};

export function word(s: string): Rows {
  const out: string[] = Array.from({ length: 7 }, () => "");
  [...s].forEach((ch, i) => FONT[ch]!.forEach((row, y) => (out[y] += (i ? "." : "") + row)));
  return out;
}

/** "kovo" with the cut: one orange dot slicing the v. */
export function logoRows(): Rows {
  return word("kovo").map((row, y) => {
    const x = 13 - Math.round(y / 2);
    return row.slice(0, x) + "o" + row.slice(x + 1);
  });
}

/** Identity card, an orange cut, then the spending wallet. */
export function identityCutRows(): Rows {
  const card = B.idcard, wal = ["............", ...B.wallet];
  return card.map((r, y) => {
    const gap = "......".split("");
    const cx = 4 - Math.floor(y / 2);
    gap[Math.max(0, Math.min(5, cx))] = "o";
    return r + gap.join("") + (wal[y] ?? "");
  });
}

/** Dots entering the network, mixing, and leaving on different rows. */
export function networkRows(seed = 7): Rows {
  let s = seed;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const cols = 36, rows = 14;
  const g = Array.from({ length: rows }, () => Array(cols).fill("."));
  for (let x = 0; x < 9; x++) g[6]![x] = "#";
  for (let y = 1; y < rows - 1; y++) for (let x = 10; x < 26; x++) {
    const d = Math.min(x - 10, 25 - x, y - 1, rows - 2 - y);
    if (rnd() < 0.18 + d * 0.12) g[y]![x] = "m";
  }
  [3, 6, 10].forEach((y) => { for (let x = 27; x < cols; x++) if ((x + y) % 2 === 0) g[y]![x] = "#"; });
  for (let x = 12; x < 25; x += 3) g[2 + ((x * 7) % 9)]![x] = "#";
  return g.map((r) => r.join(""));
}

/** A payment request whose extra lines have been removed (grey). */
export const paymentRows: Rows = ["#############", "#...........#", "#.#########.#", "#...........#", "#.mmmmmmmm..#", "#...........#", "#.mmmmmm....#", "#...........#", "#.mmmmmmmmm.#", "#...........#", "#.#####.....#", "#...........#", "#.#.#.#.#.#.#"];

/** Requests stop at a wall; nothing continues past it. */
export function stopRows(): Rows {
  const rows: string[] = [];
  for (let y = 0; y < 7; y++) {
    let r = "";
    for (let x = 0; x < 30; x++) {
      if (x === 16 || x === 17) r += "w";
      else if (x < 16) r += y === 3 || (x > 10 && y > 1 && y < 5 && (x + y) % 2) ? "w" : ".";
      else r += y === 3 && x % 2 === 0 ? "m" : ".";
    }
    rows.push(r);
  }
  return rows;
}
