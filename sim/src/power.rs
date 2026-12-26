use std::collections::HashMap;

use crate::catalog::*;
use crate::footprints::size;
use crate::world::{DevicePower, World};

#[derive(Clone, Copy, Default)]
pub struct Grid {
    pub generation: u32,
    pub demand: u32,
    pub used: u32,
    pub discharge: u32,
    pub stored: u32,
    pub capacity: u32,
    pub charged: u32,
    pub discharged: u32,
}

#[derive(Clone, Copy)]
pub struct WireLink {
    pub from: usize,
    pub to: usize,
    pub grid: u32,
}

/// Center in half-tile integer coordinates (x*2 + w, y*2 + h)
fn center2(anchor: usize, kind: u8, dir: u8) -> (i32, i32) {
    let (w, h) = size(kind, dir);
    let x = (anchor % W) as i32;
    let y = (anchor / W) as i32;
    (x * 2 + w as i32, y * 2 + h as i32)
}

/// Exact shortest tile-to-tile Manhattan distance between two building footprints.
pub fn footprint_manhattan(
    a: usize,
    kind_a: u8,
    dir_a: u8,
    b: usize,
    kind_b: u8,
    dir_b: u8,
) -> usize {
    let (ax0, ay0) = (a % W, a / W);
    let (aw, ah) = size(kind_a, dir_a);
    let (ax1, ay1) = (ax0 + aw - 1, ay0 + ah - 1);

    let (bx0, by0) = (b % W, b / W);
    let (bw, bh) = size(kind_b, dir_b);
    let (bx1, by1) = (bx0 + bw - 1, by0 + bh - 1);

    let dx = if ax1 < bx0 {
        bx0 - ax1
    } else if bx1 < ax0 {
        ax0 - bx1
    } else {
        0
    };
    let dy = if ay1 < by0 {
        by0 - ay1
    } else if by1 < ay0 {
        ay0 - by1
    } else {
        0
    };
    dx + dy
}

/// Returns true if the line segment between two building centers crosses any Chasm tile.
fn crosses_chasm(a: (i32, i32), b: (i32, i32)) -> bool {
    let dx = (b.0 - a.0).abs();
    let dy = (b.1 - a.1).abs();
    let steps = dx.max(dy).max(1);
    for s in 1..steps {
        let x2 = a.0 + (b.0 - a.0) * s / steps;
        let y2 = a.1 + (b.1 - a.1) * s / steps;
        let tx = (x2 / 2) as usize;
        let ty = (y2 / 2) as usize;
        if tx < W && ty < H && terrain_at(index(tx, ty)) == TERRAIN_CHASM {
            return true;
        }
    }
    false
}

impl World {
    fn wire_valid(&self, a: usize, b: usize) -> Result<(), i32> {
        if a >= N || b >= N || a == b {
            return Err(-1);
        }
        let ca = self.cells[a];
        let cb = self.cells[b];
        if ca.kind == EMPTY || cb.kind == EMPTY {
            return Err(-1);
        }
        let pa = WIRE_PORTS[ca.kind as usize];
        let pb = WIRE_PORTS[cb.kind as usize];
        if pa == 0 || pb == 0 {
            return Err(-33);
        }
        let max_span = usize::from(WIRE_SPAN[ca.kind as usize].max(WIRE_SPAN[cb.kind as usize]));
        if footprint_manhattan(a, ca.kind, ca.dir, b, cb.kind, cb.dir) > max_span {
            return Err(-35);
        }
        if crosses_chasm(center2(a, ca.kind, ca.dir), center2(b, cb.kind, cb.dir)) {
            return Err(-36);
        }
        Ok(())
    }

    pub fn wire_degree(&self, anchor: usize) -> usize {
        self.wires
            .iter()
            .filter(|&&(u, v)| u == anchor || v == anchor)
            .count()
    }

    /// Connects or disconnects a manual power wire between two buildings.
    /// Returns 1 when connected, 2 when disconnected, or negative error code.
    pub fn toggle_wire(&mut self, clicked_a: usize, clicked_b: usize) -> i32 {
        if clicked_a >= N || clicked_b >= N {
            return -1;
        }
        let (Some(a), Some(b)) = (
            self.footprints.owner(clicked_a),
            self.footprints.owner(clicked_b),
        ) else {
            return -1;
        };
        if a == b {
            return -1;
        }
        let edge = if a < b { (a, b) } else { (b, a) };
        if let Some(pos) = self.wires.iter().position(|&e| e == edge) {
            self.wires.remove(pos);
            self.update_grids();
            return 2;
        }
        if let Err(err) = self.wire_valid(edge.0, edge.1) {
            return err;
        }
        let cap_a = usize::from(WIRE_PORTS[self.cells[edge.0].kind as usize]);
        let cap_b = usize::from(WIRE_PORTS[self.cells[edge.1].kind as usize]);
        if self.wire_degree(edge.0) >= cap_a || self.wire_degree(edge.1) >= cap_b {
            return -34;
        }
        self.wires.push(edge);
        self.update_grids();
        1
    }

    pub fn update_grids(&mut self) {
        self.view_revision = self.view_revision.wrapping_add(1);
        self.grids.clear();
        self.grids.push(Grid::default());
        self.machines.clear();
        self.wire_links.clear();
        self.routes[0].sender = None;
        self.routes[0].receiver = None;
        self.routes[1].sender = None;
        self.routes[1].receiver = None;

        for (i, cell) in self.cells.iter_mut().enumerate() {
            cell.group = 0;
            cell.power = DevicePower::default();
            if cell.kind != 0 && !is_belt(cell.kind) {
                self.machines.push(i);
                if cell.kind == FREIGHT_YARD {
                    if let Some((city, is_sender)) = bridgehead_role(i) {
                        if is_sender {
                            self.routes[city - 1].sender = Some(i);
                        } else {
                            self.routes[city - 1].receiver = Some(i);
                        }
                    }
                }
            }
        }

        // Prune wires whose endpoints were removed, rotated out of span, or exceed port caps
        let mut kept: Vec<(usize, usize)> = Vec::with_capacity(self.wires.len());
        let mut deg: HashMap<usize, usize> = HashMap::new();
        for &(raw_a, raw_b) in &self.wires {
            let (a, b) = if raw_a < raw_b {
                (raw_a, raw_b)
            } else {
                (raw_b, raw_a)
            };
            if kept.contains(&(a, b)) {
                continue;
            }
            if self.wire_valid(a, b).is_err() {
                continue;
            }
            let cap_a = usize::from(WIRE_PORTS[self.cells[a].kind as usize]);
            let cap_b = usize::from(WIRE_PORTS[self.cells[b].kind as usize]);
            if deg.get(&a).copied().unwrap_or(0) >= cap_a
                || deg.get(&b).copied().unwrap_or(0) >= cap_b
            {
                continue;
            }
            *deg.entry(a).or_insert(0) += 1;
            *deg.entry(b).or_insert(0) += 1;
            kept.push((a, b));
        }
        self.wires = kept;

        // Build adjacency list from explicit manual wires
        let mut adj: HashMap<usize, Vec<usize>> = HashMap::new();
        for &(a, b) in &self.wires {
            adj.entry(a).or_default().push(b);
            adj.entry(b).or_default().push(a);
        }

        // Connected components over wired endpoints -> grids[1..]
        let mut nodes: Vec<usize> = adj.keys().copied().collect();
        nodes.sort_unstable();
        let mut queue = Vec::new();
        for start in nodes {
            if self.cells[start].group != 0 {
                continue;
            }
            let gid = self.grids.len() as u32;
            self.grids.push(Grid::default());
            self.cells[start].group = gid;
            queue.push(start);
            while let Some(u) = queue.pop() {
                if let Some(neighbors) = adj.get(&u) {
                    for &v in neighbors {
                        if u < v {
                            self.wire_links.push(WireLink {
                                from: u,
                                to: v,
                                grid: gid,
                            });
                        }
                        if self.cells[v].group == 0 {
                            self.cells[v].group = gid;
                            queue.push(v);
                        }
                    }
                }
            }
        }
    }

    pub fn solar_factor_100(&self, tile: usize, beam_x100: i32, beam_intensity100: i32) -> u32 {
        if beam_x100 < 0 || beam_intensity100 <= 0 {
            return 0;
        }
        let cx100 = (tile % W) as i32 * 100 + 100; // center of 2x2 solar array
        let half = BEAM_HALF_WIDTH * 100;
        let dist = (cx100 - beam_x100).abs();
        if dist >= half {
            return 0;
        }
        let ratio = (half - dist) as u64;
        let half_u = half as u64;
        let smooth = (ratio * ratio * 100) / (half_u * half_u);
        ((smooth * beam_intensity100 as u64) / 100).min(100) as u32
    }

    pub fn take_power(&mut self, group: u32, need: u32) -> bool {
        if group == 0 {
            return false;
        }
        let grid = &mut self.grids[group as usize];
        grid.demand += need;
        if grid.used + need > grid.generation + grid.discharge {
            return false;
        }
        grid.used += need;
        true
    }

    pub fn write_wire_links(&self, out: &mut Vec<i32>) -> i32 {
        for link in &self.wire_links {
            wire::WireLink {
                from_tile: link.from as i32,
                to_tile: link.to as i32,
                grid: link.grid as i32,
            }
            .append(out);
        }
        self.wire_links.len() as i32
    }
}
