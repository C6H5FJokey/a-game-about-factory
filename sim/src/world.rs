use std::collections::VecDeque;

use crate::belts::{Belts, Cargo, NODES};
use crate::blueprints::Library;
use crate::catalog::*;
use crate::footprints::Footprints;
use crate::ground::Ground;
use crate::orbit::{Orbit, Route, PROG_AMBIENT};
use crate::power::{Grid, WireLink};
use crate::progression::Progression;
use crate::recipes::device_recipe;
use crate::transport::BeltArrival;

#[derive(Clone, Copy, Default)]
pub struct Cell {
    pub kind: u8,
    pub mining_ore: u8,
    pub identity: i32,
    pub dir: u8,
    pub cfg: u8,
    pub status: u8,
    pub group: u32,
    pub progress: u32,
    pub selected_recipe: u16,
    pub energy: u32,
    pub inv: [u32; ITEMS],
    pub used_storage_slots: u32,
    pub split_turn: bool,
    pub power: DevicePower,
}

#[derive(Clone, Copy, Default)]
pub struct DevicePower {
    pub demand: u16,
    pub used: u16,
    pub generated: u16,
    pub charged: u16,
    pub discharged: u16,
}

pub struct World {
    pub tick: u32,
    pub handcraft: Option<(usize, i32, u32)>,
    pub ground: Ground,
    pub progression: Progression,
    pub stock: [u32; ITEMS],
    pub cells: Vec<Cell>,
    pub footprints: Footprints,
    pub belt: Belts,
    pub cargo: Vec<Cargo>,
    pub(crate) belt_arrivals: VecDeque<BeltArrival>,
    pub grids: Vec<Grid>,
    pub wires: Vec<(usize, usize)>,
    pub wire_links: Vec<WireLink>,
    pub machines: Vec<usize>,
    pub orbit: Orbit,
    pub routes: [Route; 2],
    pub next_device_id: i32,
    pub blueprints: Library,
    pub next_cargo_id: i32,
    pub layout_revision: i32,
    pub view_revision: i32,
}

impl World {
    pub fn empty() -> Self {
        let cells = vec![Cell::default(); N];
        let cargo = vec![Cargo::default(); NODES];
        let belt = Belts::rebuild(&cells, &cargo, None, &[]);
        Self {
            tick: 0,
            handcraft: None,
            ground: Ground::default(),
            progression: Progression::default(),
            stock: [0; ITEMS],
            cells,
            footprints: Footprints::new(),
            belt,
            cargo,
            belt_arrivals: VecDeque::new(),
            grids: vec![Grid::default()],
            wires: Vec::new(),
            wire_links: Vec::new(),
            machines: Vec::new(),
            orbit: Orbit::default(),
            routes: [Route::default(); 2],
            next_device_id: 1,
            blueprints: Library::default(),
            next_cargo_id: 1,
            layout_revision: 0,
            view_revision: 0,
        }
    }

    pub fn new() -> Self {
        let mut w = Self::empty();
        // Starter backpack materials for instant 60-second automation!
        for &(item, amount) in STARTER_STOCK {
            w.stock[item as usize] = amount;
        }
        // Pre-place Central Orbital Delivery Hub (3x3)
        w.install(
            hub_tile(),
            Cell {
                kind: HUB,
                dir: 0,
                ..Cell::default()
            },
        );
        w.rebuild();
        w
    }

    pub fn install(&mut self, tile: usize, mut cell: Cell) {
        if cell.kind != 0 {
            cell.identity = self.next_device_id;
            self.next_device_id += 1;
        }
        self.cells[tile] = cell;
    }

    pub fn gather(&mut self, tile: usize) -> i32 {
        if tile >= N || !self.region_unlocked(tile) {
            return -3;
        }
        let item = ore_at(tile);
        if item == 0 {
            return -3;
        }
        if self.stock_room(item) == 0 {
            return -24;
        }
        self.stock[item as usize] += 1;
        1
    }

    pub fn rebuild(&mut self) {
        self.rebuild_footprints().expect("validated footprints");
        self.rebuild_belts();
        self.update_grids();
    }

    pub fn rebuild_transport_layout(&mut self) {
        self.rebuild_belts();
        self.view_revision = self.view_revision.wrapping_add(1);
    }

    fn rebuild_belts(&mut self) {
        self.belt = Belts::rebuild(
            &self.cells,
            &self.cargo,
            Some(&self.belt),
            &self.footprints.outlets,
        );
        self.layout_revision = self.layout_revision.wrapping_add(1);
    }

    pub fn materialize(&mut self) {
        self.belt.materialize(&mut self.cargo);
    }

    pub fn step(&mut self) {
        self.tick += 1;
        self.run_freight();
        self.move_cargo();

        self.grids.fill(Grid::default());
        let (beam_x100, beam_intensity100) = self.beam_state();
        let bat_cap = MACHINE_BATTERY_CAPACITY[BATTERY as usize];
        let bat_pwr = MACHINE_BATTERY_POWER[BATTERY as usize];
        let gen_pwr = MACHINE_GENERATION[GENERATOR as usize];
        let solar_peak = MACHINE_GENERATION[SOLAR as usize];

        // 1. Power generators & battery capacities
        for idx in 0..self.machines.len() {
            let i = self.machines[idx];
            let kind = self.cells[i].kind;
            let group = self.cells[i].group;
            let solar_pct = if kind == SOLAR && group != 0 {
                self.solar_factor_100(i, beam_x100, beam_intensity100)
            } else {
                0
            };
            let cell = &mut self.cells[i];
            let grid = &mut self.grids[group as usize];
            cell.status = 0;
            cell.power = DevicePower::default();
            match kind {
                GENERATOR if group != 0 => {
                    if cell.progress == 0 && cell.inv[COAL as usize] > 0 {
                        cell.inv[COAL as usize] -= 1;
                        cell.progress = FUEL_BURN_TICKS;
                    }
                    if cell.progress > 0 {
                        cell.progress -= 1;
                        cell.power.generated = gen_pwr;
                        grid.generation += u32::from(gen_pwr);
                        cell.status = 1;
                    } else {
                        cell.status = 2; // Needs coal
                    }
                }
                GENERATOR => {
                    cell.status = 3; // Unpowered / not linked to grid
                }
                SOLAR if group != 0 => {
                    if solar_pct > 0 {
                        let out = ((u32::from(solar_peak) * solar_pct + 50) / 100) as u16;
                        cell.power.generated = out;
                        grid.generation += u32::from(out);
                        cell.status = 1;
                    } else {
                        cell.status = 5; // Awaiting dawn
                    }
                }
                SOLAR => {
                    cell.status = 3;
                }
                BATTERY if group != 0 => {
                    grid.discharge += cell.energy.min(u32::from(bat_pwr));
                    grid.capacity += bat_cap;
                    cell.status = 1;
                }
                BATTERY => {
                    cell.status = 3;
                }
                POLE | SUBSTATION | HUB => {
                    cell.status = 1;
                }
                _ => {}
            }
        }

        // 2. Priority demand & production
        let stacks = *self.progression.stack_limits();
        for priority in (0..=2).rev() {
            for idx in 0..self.machines.len() {
                let i = self.machines[idx];
                if self.cells[i].cfg != priority && self.cells[i].kind != STATION {
                    continue;
                }
                if self.cells[i].kind == STATION && priority != 2 {
                    continue;
                }
                let kind = self.cells[i].kind;
                let group = self.cells[i].group;
                if kind == STATION {
                    let city = self.orbit.target as usize;
                    let need = if self.orbit.mode == 2
                        && self.orbit.program != PROG_AMBIENT
                        && i == station_tile(city)
                    {
                        CITY_TRACKING_POWER[city] as u16
                    } else if self.orbit.launch_left > 0 && i == station_tile(0) {
                        MACHINE_POWER[STATION as usize]
                    } else {
                        0
                    };
                    if need != 0 {
                        self.cells[i].power.demand = need;
                        if self.take_power(group, u32::from(need)) {
                            self.cells[i].power.used = need;
                            self.cells[i].status = 1;
                        } else {
                            self.cells[i].status = 3;
                        }
                    } else {
                        self.cells[i].status = if group != 0 { 1 } else { 3 };
                    }
                    continue;
                }
                let Some(r) = device_recipe(&self.cells[i]) else {
                    if PROCESSING[kind as usize] {
                        self.cells[i].status = 6; // Select recipe
                    }
                    continue;
                };
                let output = r.output as usize;
                let out_slots = OUTPUT_SLOTS[kind as usize];
                if crate::inventory::occupied_slots(
                    self.cells[i].inv[output] + u32::from(r.amount),
                    stacks[output],
                ) > out_slots
                {
                    self.cells[i].status = 4; // Output full
                    continue;
                }
                if self.cells[i].progress == 0
                    && r.input
                        .iter()
                        .any(|&(id, count)| id > 0 && self.cells[i].inv[id as usize] < u32::from(count))
                {
                    self.cells[i].status = 2; // Needs input
                    continue;
                }
                self.cells[i].power.demand = r.power;
                if r.power > 0 && !self.take_power(group, u32::from(r.power)) {
                    self.cells[i].status = 3; // Low power
                    continue;
                }
                let c = &mut self.cells[i];
                c.status = 1;
                c.power.used = r.power;
                if c.progress == 0 {
                    for (id, count) in r.input {
                        if id > 0 && count > 0 {
                            c.inv[id as usize] -= u32::from(count);
                        }
                    }
                }
                c.progress += 1;
                if c.progress >= r.ticks {
                    c.inv[output] += u32::from(r.amount);
                    c.progress = 0;
                }
            }
        }

        // 3. Battery charge / discharge settlement
        for idx in 0..self.machines.len() {
            let i = self.machines[idx];
            if self.cells[i].kind != BATTERY || self.cells[i].group == 0 {
                continue;
            }
            let group = self.cells[i].group as usize;
            let grid = &mut self.grids[group];
            let c = &mut self.cells[i];
            let net = (grid.generation + grid.discharged) as i32 - (grid.used + grid.charged) as i32;
            if net < 0 {
                let delta = (-net as u32).min(u32::from(bat_pwr)).min(c.energy);
                c.energy -= delta;
                c.power.discharged = delta as u16;
                grid.discharged += delta;
            } else {
                let delta = (net as u32)
                    .min(u32::from(bat_pwr))
                    .min(bat_cap.saturating_sub(c.energy));
                c.energy += delta;
                c.power.charged = delta as u16;
                grid.charged += delta;
            }
            grid.stored += c.energy;
        }

        self.advance_orbit();
    }
}
