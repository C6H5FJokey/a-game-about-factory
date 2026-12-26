use crate::catalog::*;
use crate::world::World;

#[derive(Clone, Copy, Default)]
struct Space {
    owner: u32,
    input: u8,
    output: u8,
}

pub struct Footprints {
    space: Vec<Space>,
    pub outlets: Vec<Outlet>,
}

#[derive(Clone, Copy)]
pub struct Outlet {
    pub anchor: usize,
    pub tile: usize,
    pub flow: u8,
}

pub fn size(kind: u8, dir: u8) -> (usize, usize) {
    let (width, height) = FOOTPRINT_SIZES
        .get(kind as usize)
        .copied()
        .unwrap_or((1, 1));
    if dir % 2 == 0 {
        (width.into(), height.into())
    } else {
        (height.into(), width.into())
    }
}

pub fn covered(anchor: usize, kind: u8, dir: u8) -> Option<impl Iterator<Item = usize>> {
    let (width, height) = size(kind, dir);
    if anchor >= N || anchor % W + width > W || anchor / W + height > H {
        return None;
    }
    Some((0..height).flat_map(move |y| (0..width).map(move |x| anchor + y * W + x)))
}

fn rotate_port(kind: u8, dir: u8, port: &Port) -> (usize, u8) {
    let (w, h) = FOOTPRINT_SIZES[kind as usize];
    let (x, y) = match dir {
        1 => (h - 1 - port.y, port.x),
        2 => (w - 1 - port.x, h - 1 - port.y),
        3 => (port.y, w - 1 - port.x),
        _ => (port.x, port.y),
    };
    (index(x.into(), y.into()), (port.side + dir) % 4)
}

impl Footprints {
    pub fn new() -> Self {
        Self {
            space: vec![Space::default(); N],
            outlets: Vec::new(),
        }
    }

    pub fn owner(&self, tile: usize) -> Option<usize> {
        self.space
            .get(tile)
            .and_then(|s| (s.owner as usize).checked_sub(1))
    }

    pub fn masks(&self, tile: usize) -> (u8, u8) {
        let s = self.space[tile];
        (s.input, s.output)
    }

    pub fn set_transport(&mut self, tile: usize, present: bool) {
        self.space[tile] = Space {
            owner: if present { (tile + 1) as u32 } else { 0 },
            ..Space::default()
        };
    }
}

impl World {
    pub fn region_unlocked(&self, tile: usize) -> bool {
        let r = region_of(tile);
        (self.progression.regions_mask & (1 << r)) != 0
    }

    pub fn detect_miner_ore(&self, anchor: usize, kind: u8, dir: u8) -> Result<u8, i32> {
        let mut counts = [0u8; 5];
        for tile in covered(anchor, kind, dir).ok_or(-3)? {
            let o = ore_at(tile);
            if (1..=4).contains(&o) {
                counts[o as usize] += 1;
            }
        }
        let best = (1..=4u8)
            .filter(|&o| counts[o as usize] > 0)
            .max_by_key(|&o| counts[o as usize]);
        best.ok_or(-19)
    }

    pub fn validate_footprint(
        &self,
        anchor: usize,
        kind: u8,
        dir: u8,
        ignore: Option<usize>,
    ) -> Result<(), i32> {
        let tiles: Vec<usize> = covered(anchor, kind, dir).ok_or(-3)?.collect();
        // Station must sit cleanly on one of the 3 city station pads
        if kind == STATION {
            let Some(city) = (0..3).find(|&c| station_tile(c) == anchor) else {
                return Err(-3);
            };
            if !self.region_unlocked(anchor) {
                return Err(-6);
            }
            let _ = city;
            for &tile in &tiles {
                if self
                    .footprints
                    .owner(tile)
                    .is_some_and(|owner| Some(owner) != ignore)
                {
                    return Err(-2);
                }
            }
            return Ok(());
        }

        // Freight yard must sit entirely within a bridgehead zone, and max 1 per side per city
        if kind == FREIGHT_YARD {
            let Some((city, is_sender)) = bridgehead_role(anchor) else {
                return Err(-30);
            };
            for &tile in &tiles {
                if !self.region_unlocked(tile) {
                    return Err(-6);
                }
                if bridgehead_role(tile) != Some((city, is_sender)) {
                    return Err(-30);
                }
                if self
                    .footprints
                    .owner(tile)
                    .is_some_and(|owner| Some(owner) != ignore)
                {
                    return Err(-2);
                }
            }
            let existing = if is_sender {
                self.routes[city - 1].sender
            } else {
                self.routes[city - 1].receiver
            };
            if existing.is_some_and(|pos| Some(pos) != ignore) {
                return Err(-30);
            }
            return Ok(());
        }

        // General terrain & collision checks
        for &tile in &tiles {
            if !self.region_unlocked(tile) {
                return Err(-6);
            }
            let t = terrain_at(tile);
            let terrain_ok = matches!(t, TERRAIN_FLAT | TERRAIN_BRIDGEHEAD);
            if !terrain_ok {
                return Err(-3);
            }
            if self
                .footprints
                .owner(tile)
                .is_some_and(|owner| Some(owner) != ignore)
            {
                return Err(-2);
            }
        }
        if is_miner(kind) {
            self.detect_miner_ore(anchor, kind, dir)?;
        }
        Ok(())
    }

    pub fn rebuild_footprints(&mut self) -> Option<()> {
        let footprints = &mut self.footprints;
        footprints.space.fill(Space::default());
        footprints.outlets.clear();
        for (anchor, cell) in self.cells.iter().enumerate().filter(|(_, c)| c.kind != 0) {
            let kind = cell.kind;
            for tile in covered(anchor, kind, cell.dir)? {
                if footprints.space[tile].owner != 0 {
                    return None;
                }
                footprints.space[tile].owner = (anchor + 1) as u32;
            }
            if is_belt(kind) {
                continue;
            }
            let has_recipe = crate::recipes::device_recipe(cell).is_some();
            let can_in = matches!(kind, DEPOT | GENERATOR | STATION | HUB | FREIGHT_YARD)
                || (PROCESSING[kind as usize] && has_recipe);
            let can_out = matches!(kind, DEPOT | FREIGHT_YARD)
                || is_miner(kind)
                || (PROCESSING[kind as usize] && has_recipe);
            if let Some(ports) = MATERIAL_PORTS[kind as usize] {
                for port in ports {
                    let (offset, side) = rotate_port(kind, cell.dir, port);
                    let tile = anchor + offset;
                    if port.output && can_out {
                        footprints.space[tile].output |= 1 << side;
                        footprints.outlets.push(Outlet {
                            anchor,
                            tile,
                            flow: side,
                        });
                    } else if !port.output && can_in {
                        footprints.space[tile].input |= 1 << ((side + 2) % 4);
                    }
                }
            }
        }
        Some(())
    }

    pub fn material_masks(&self, tile: usize, anchor: usize) -> (u8, u8) {
        let (mut input, mut output) = self.footprints.masks(tile);
        let cell = &self.cells[anchor];
        match cell.kind {
            DEPOT if cell.cfg == 0 => output = 0,
            FREIGHT_YARD => {
                if let Some((_, is_sender)) = bridgehead_role(anchor) {
                    if is_sender {
                        output = 0;
                    } else {
                        input = 0;
                    }
                }
            }
            _ => (),
        }
        (input, output)
    }

    pub fn write_machine_footprints(&self, out: &mut Vec<i32>) -> i32 {
        let mut count = 0i32;
        for &anchor in &self.machines {
            let cell = &self.cells[anchor];
            if let Some(tiles) = covered(anchor, cell.kind, cell.dir) {
                for tile in tiles {
                    let (input, output) = self.material_masks(tile, anchor);
                    wire::Footprint {
                        tile: tile as i32,
                        anchor: anchor as i32,
                        masks: i32::from(input | (output << 4)),
                    }
                    .append(out);
                    count += 1;
                }
            }
        }
        count
    }
}
