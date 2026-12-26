#![allow(dead_code)]

#[cfg(feature = "terminal-profile")]
pub const W: usize = TERMINAL_WIDTH;
#[cfg(feature = "terminal-profile")]
pub const H: usize = TERMINAL_HEIGHT;
#[cfg(not(feature = "terminal-profile"))]
pub const W: usize = WORLD_WIDTH;
#[cfg(not(feature = "terminal-profile"))]
pub const H: usize = WORLD_HEIGHT;
pub const N: usize = W * H;

// Terrain kinds
pub const TERRAIN_FLAT: u8 = 0;
pub const TERRAIN_CHASM: u8 = 1;
pub const TERRAIN_RIDGE: u8 = 2;
pub const TERRAIN_CITY: u8 = 3;
pub const TERRAIN_STATION_PAD: u8 = 4;
pub const TERRAIN_BRIDGEHEAD: u8 = 5;

// Item codes (match data/registry.json)
pub const IRON: u8 = 1;
pub const COPPER: u8 = 2;
pub const SILICA: u8 = 3;
pub const COAL: u8 = 4;
pub const IRON_PLATE: u8 = 5;
pub const COPPER_INGOT: u8 = 6;
pub const SILICON: u8 = 7;
pub const COPPER_WIRE: u8 = 8;
pub const FRAME: u8 = 9;
pub const LENS: u8 = 10;
pub const CORE: u8 = 11;
pub const COIL: u8 = 12;
pub const SPEED_MODULE: u8 = 13;
pub const MIRROR: u8 = 14;
pub const KIT: u8 = 15;

// Machine codes (match data/registry.json)
pub const EMPTY: u8 = 0;
pub const BELT: u8 = 1;
pub const FAST_BELT: u8 = 2;
pub const EXPRESS_BELT: u8 = 3;
pub const ULTRA_BELT: u8 = 4;
pub const SPLITTER: u8 = 5;
pub const MERGER: u8 = 6;
pub const CROSSING: u8 = 7;
pub const DEPOT: u8 = 8;
pub const BASIC_MINER: u8 = 9;
pub const INDUSTRIAL_MINER: u8 = 10;
pub const REINFORCED_MINER: u8 = 11;
pub const SMELTER: u8 = 12;
pub const FABRICATOR: u8 = 13;
pub const ASSEMBLER: u8 = 14;
pub const SPLICER: u8 = 15;
pub const POLE: u8 = 16;
pub const SUBSTATION: u8 = 17;
pub const GENERATOR: u8 = 18;
pub const SOLAR: u8 = 19;
pub const BATTERY: u8 = 20;
pub const HUB: u8 = 21;
pub const STATION: u8 = 22;
pub const FREIGHT_YARD: u8 = 23;

pub const FUEL_BURN_TICKS: u32 = 2 * HZ; // 1 coal burns for 2.0s at 12 MW

include!(concat!(env!("OUT_DIR"), "/content.rs"));

#[derive(Clone, Copy)]
pub struct Recipe {
    pub input: [(u8, u16); 3],
    pub output: u8,
    pub amount: u16,
    pub ticks: u32,
    pub power: u16,
}

pub struct HandRecipe {
    pub input: [(u8, u16); 3],
    pub ticks: u32,
    pub unlock_phase: u8,
}

pub struct RecipeSpec {
    pub key: i32,
    pub recipe: Recipe,
    pub machines: &'static [u8],
    pub unlock_phase: u8,
    pub handcraft: Option<HandRecipe>,
}

pub struct Port {
    pub x: u8,
    pub y: u8,
    pub side: u8,
    pub output: bool,
}

pub const fn index(x: usize, y: usize) -> usize {
    y * W + x
}

pub const fn hub_tile() -> usize {
    index(HUB_X, HUB_Y)
}

pub fn station_tile(city: usize) -> usize {
    let (x, y) = STATION_PADS[city];
    index(x, y)
}

pub fn neighbor(i: usize, dir: u8) -> Option<usize> {
    match dir {
        0 if i % W + 1 < W => Some(i + 1),
        1 if i + W < N => Some(i + W),
        2 if i % W > 0 => Some(i - 1),
        3 if i >= W => Some(i - W),
        _ => None,
    }
}

pub fn is_belt(kind: u8) -> bool {
    plain_belt(kind) || matches!(kind, SPLITTER | MERGER | CROSSING)
}

pub fn plain_belt(kind: u8) -> bool {
    matches!(kind, BELT | FAST_BELT | EXPRESS_BELT | ULTRA_BELT)
}

pub fn is_miner(kind: u8) -> bool {
    matches!(kind, BASIC_MINER | INDUSTRIAL_MINER | REINFORCED_MINER)
}

pub fn is_power_node(kind: u8) -> bool {
    matches!(kind, POLE | SUBSTATION)
}

pub fn belt_lanes(kind: u8) -> usize {
    if kind == CROSSING {
        2
    } else if is_belt(kind) {
        1
    } else {
        0
    }
}

pub fn belt_deadline(tick: u32, rate: u32) -> u32 {
    let rate = u64::from(rate.max(1));
    let steps_per_minute = u64::from(HZ * 60);
    ((u64::from(tick) * rate / steps_per_minute + 1) * steps_per_minute).div_ceil(rate) as u32
}

pub fn belt_outputs(kind: u8, dir: u8, lane: usize) -> [Option<u8>; 2] {
    [
        Some((dir + lane as u8) % 4),
        (kind == SPLITTER).then_some((dir + 1) % 4),
    ]
}

pub fn belt_input(kind: u8, dir: u8, flow: u8) -> Option<usize> {
    if kind == CROSSING {
        return if flow == dir {
            Some(0)
        } else if flow == (dir + 1) % 4 {
            Some(1)
        } else {
            None
        };
    }
    (is_belt(kind) && flow != (dir + 2) % 4 && (kind != SPLITTER || flow != (dir + 3) % 4))
        .then_some(0)
}

pub fn materials(kind: u8) -> &'static [(u8, u32)] {
    BUILD_MATERIALS
        .get(kind as usize)
        .copied()
        .unwrap_or_default()
}

pub fn recipe_index(key: i32) -> Option<usize> {
    RECIPES.iter().position(|spec| spec.key == key)
}

pub fn terrain_at(tile: usize) -> u8 {
    STATIC_TERRAIN.get(tile).copied().unwrap_or(TERRAIN_FLAT)
}

pub fn ore_at(tile: usize) -> u8 {
    STATIC_ORE.get(tile).copied().unwrap_or(0)
}

/// Region index: 0 = Dawnport Basin, 1 = East Valley, 2 = West Highland
pub fn region_of(tile: usize) -> u8 {
    let x = tile % W;
    if x >= EAST_LEFT {
        1
    } else if x < WEST_RIGHT {
        2
    } else {
        0
    }
}

/// Check if tile is inside a freight bridgehead zone. Returns Some((city_idx_1_or_2, is_sender)).
pub fn bridgehead_role(tile: usize) -> Option<(usize, bool)> {
    let x = tile % W;
    let y = tile / W;
    for i in 0..2 {
        let (x0, y0, x1, y1) = SENDER_ZONES[i];
        if (x0..x1).contains(&x) && (y0..y1).contains(&y) {
            return Some((i + 1, true));
        }
        let (x0, y0, x1, y1) = RECEIVER_ZONES[i];
        if (x0..x1).contains(&x) && (y0..y1).contains(&y) {
            return Some((i + 1, false));
        }
    }
    None
}
