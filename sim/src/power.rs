use crate::catalog::*;
use crate::footprints::{covered, size};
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

/// Returns true if the line segment between two tile centers crosses any Chasm tile.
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

        let mut nodes: Vec<(usize, u8, (i32, i32), i32, i32)> = Vec::new();
        for (i, cell) in self.cells.iter_mut().enumerate() {
            cell.group = 0;
            cell.power = DevicePower::default();
            if cell.kind != 0 && !is_belt(cell.kind) {
                self.machines.push(i);
                if is_power_node(cell.kind) {
                    let c2 = center2(i, cell.kind, cell.dir);
                    nodes.push((
                        i,
                        cell.kind,
                        c2,
                        i32::from(POWER_RADIUS[cell.kind as usize]),
                        i32::from(WIRE_SPAN[cell.kind as usize]),
                    ));
                }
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

        // Build adjacency list between power nodes (poles & substations)
        let n = nodes.len();
        let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
        for i in 0..n {
            let (_, _, ca, _, span_a) = nodes[i];
            for j in (i + 1)..n {
                let (_, _, cb, _, span_b) = nodes[j];
                let max_span2 = span_a.max(span_b) * 2;
                let dx = ca.0 - cb.0;
                let dy = ca.1 - cb.1;
                if dx * dx + dy * dy <= max_span2 * max_span2 && !crosses_chasm(ca, cb) {
                    adj[i].push(j);
                    adj[j].push(i);
                }
            }
        }

        // Connected components -> grids[1..]
        let mut node_grid = vec![0u32; n];
        let mut queue = Vec::new();
        for start in 0..n {
            if node_grid[start] != 0 {
                continue;
            }
            let gid = self.grids.len() as u32;
            self.grids.push(Grid::default());
            node_grid[start] = gid;
            self.cells[nodes[start].0].group = gid;
            queue.push(start);
            while let Some(u) = queue.pop() {
                for &v in &adj[u] {
                    if u < v {
                        self.wire_links.push(WireLink {
                            from: nodes[u].0,
                            to: nodes[v].0,
                            grid: gid,
                        });
                    }
                    if node_grid[v] == 0 {
                        node_grid[v] = gid;
                        self.cells[nodes[v].0].group = gid;
                        queue.push(v);
                    }
                }
            }
        }

        // Assign each non-pole machine to the first covering power node's grid
        for &anchor in &self.machines {
            let cell = self.cells[anchor];
            if is_power_node(cell.kind) {
                continue;
            }
            let Some(tiles) = covered(anchor, cell.kind, cell.dir) else {
                continue;
            };
            let tiles: Vec<usize> = tiles.collect();
            let mut assigned = 0u32;
            'outer: for (idx, &(_, _, (cx2, cy2), radius, _)) in nodes.iter().enumerate() {
                let r2 = radius * 2;
                for &tile in &tiles {
                    let tx2 = (tile % W) as i32 * 2 + 1;
                    let ty2 = (tile / W) as i32 * 2 + 1;
                    if (tx2 - cx2).abs() <= r2 && (ty2 - cy2).abs() <= r2 {
                        assigned = node_grid[idx];
                        break 'outer;
                    }
                }
            }
            self.cells[anchor].group = assigned;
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
        // Smooth cosine-like bell curve using integer quadratic approximation (1 - (d/h)^2)^2 * intensity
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
