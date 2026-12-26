mod belts;
mod blueprints;
mod catalog;
mod construction;
mod footprints;
mod ground;
mod interface;
mod inventory;
mod orbit;
mod power;
mod progression;
mod recipes;
mod snapshot_view;
#[cfg(test)]
mod tests;
mod transport;
mod world;

use std::cell::RefCell;

use belts::Cargo;
use catalog::*;
use orbit::{reserve, Route};
use world::{Cell, World};

pub const HEADER: usize = SNAPSHOT_HEADER_WORDS;
const BUFFER: usize = 65_536;
const MAX_INPUT: usize = 2_000_000;

pub struct Runtime {
    pub world: World,
    pub input: Vec<i32>,
    pub output: Vec<i32>,
}

thread_local! {
    pub static RUNTIME: RefCell<Runtime> = RefCell::new(Runtime {
        world: World::new(),
        input: vec![0; BUFFER],
        output: Vec::with_capacity(BUFFER),
    });
}

#[no_mangle]
pub extern "C" fn reset() {
    RUNTIME.with(|r| r.borrow_mut().world = World::new());
}

#[no_mangle]
pub extern "C" fn reserve_input(len: usize) -> *mut i32 {
    if len > MAX_INPUT {
        return std::ptr::null_mut();
    }
    RUNTIME.with(|r| {
        let mut r = r.borrow_mut();
        if len > r.input.len() {
            r.input.resize(len, 0);
        }
        r.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn output_ptr() -> *const i32 {
    RUNTIME.with(|r| r.borrow().output.as_ptr())
}

#[no_mangle]
pub extern "C" fn step(ticks: u32) {
    RUNTIME.with(|r| {
        let world = &mut r.borrow_mut().world;
        for _ in 0..ticks.min(400) {
            world.step();
        }
    });
}

#[no_mangle]
pub extern "C" fn max_speed() -> u32 {
    RUNTIME.with(|r| r.borrow().world.progression.limits().speed)
}

#[no_mangle]
pub extern "C" fn tick_rate() -> u32 {
    HZ
}

#[no_mangle]
pub extern "C" fn world_width() -> usize {
    W
}

#[no_mangle]
pub extern "C" fn world_height() -> usize {
    H
}

#[no_mangle]
pub extern "C" fn content_signature() -> u32 {
    BUILD_SIGNATURE
}

#[no_mangle]
pub extern "C" fn command(op: i32, a: i32, b: i32, c: i32, len: usize) -> i32 {
    RUNTIME.with(|rt| {
        let mut runtime = rt.borrow_mut();
        let Runtime { world, input, .. } = &mut *runtime;
        let Some(words) = input.get(..len) else {
            return -1;
        };
        let clicked = a as usize;
        match op {
            op::PLACE if clicked < N => world.place(clicked, b, c),
            op::REMOVE if clicked < N => world.remove(clicked),
            op::ROTATE if clicked < N => world.rotate(clicked),
            op::CONFIGURE if clicked < N => world.configure(clicked, b),
            op::BUILD_TRANSPORT => world.build_transports(a, words),
            op::GATHER if clicked < N => world.gather(clicked),
            op::TRANSFER => world.transfer(a, b, c, words),
            op::TAKE_CARGO if clicked < N => world.take_cargo(clicked, b as usize, c, words),
            op::SELECT_RECIPE if clicked < N => world.select_recipe(clicked, b, c),
            op::START_HANDCRAFT => world.start_handcraft(a, b),
            op::CANCEL_HANDCRAFT => world.cancel_handcraft(a),
            op::FINISH_HANDCRAFT => world.finish_handcraft(a),
            op::DROP_HELD if clicked < N => world.drop_held(clicked, b, c),
            op::PICK_GROUND if clicked < N => world.pick_ground(clicked, b, c),
            op::SUBMIT_HUB => world.submit_hub(a, b),
            op::LAUNCH => world.launch(),
            op::TRIAL if clicked < 3 && (0..=2).contains(&b) => world.start_trial(clicked, b as u8),
            op::CAPTURE_BLUEPRINT if clicked < N && (b as usize) < N => {
                world.capture_blueprint(clicked, b as usize, words)
            }
            op::DEPLOY_BLUEPRINT if clicked < N => match words {
                &[turns] => world.deploy_blueprint(clicked, b, c, turns),
                _ => -1,
            },
            op::RENAME_BLUEPRINT => world.blueprints.rename(a, words),
            op::DELETE_BLUEPRINT => world.blueprints.delete(a),
            op::QUICK_FILL if clicked < N => world.quick_fill(clicked, b),
            op::QUICK_TAKE if clicked < N => world.quick_take(clicked, b),
            op::REMOVE_AREA if clicked < N && (b as usize) < N => {
                world.remove_area(clicked, b as usize)
            }
            op::TOGGLE_WIRE if clicked < N && (b as usize) < N => {
                world.toggle_wire(clicked, b as usize)
            }
            _ => -1,
        }
    })
}

pub fn write_snapshot_header(world: &World, output: &mut Vec<i32>) {
    let o = &world.orbit;
    let (beam_x100, beam_intensity100) = world.beam_state();
    let unlocked_lo = (1..=MAX_KIND.min(31))
        .filter(|&k| world.unlocked(k))
        .fold(0i32, |m, k| m | (1 << k));
    let unlocked_hi = (32..=MAX_KIND)
        .filter(|&k| world.unlocked(k))
        .fold(0i32, |m, k| m | (1 << (k - 32)));
    let (mut tot_gen, mut tot_dem, mut tot_stored, mut tot_cap) = (0u32, 0u32, 0u32, 0u32);
    for g in world.grids.iter().skip(1) {
        tot_gen = tot_gen.saturating_add(g.generation);
        tot_dem = tot_dem.saturating_add(g.demand);
        tot_stored = tot_stored.saturating_add(g.stored);
        tot_cap = tot_cap.saturating_add(g.capacity);
    }
    let fault_count = world
        .machines
        .iter()
        .filter(|&&t| world.cells[t].status == 3)
        .count() as i32;
    let victory_ticks = if o.victory {
        world.tick.saturating_sub(o.victory_tick) as i32
    } else {
        -1
    };

    // 0..28 (28 words)
    output.extend([
        world.tick as i32,
        i32::from(world.progression.phase),
        i32::from(world.progression.regions_mask),
        unlocked_lo,
        unlocked_hi,
        i32::from(o.modules),
        i32::from(o.mode),
        i32::from(o.target),
        i32::from(o.program),
        o.time_left as i32,
        o.cycle_left as i32,
        o.launch_left as i32,
        i32::from(o.rounds),
        i32::from(o.lit),
        i32::from(o.fault),
        i32::from(o.fault_city),
        o.fault_at as i32,
        i32::from(beam_intensity100 > 0),
        beam_x100,
        beam_intensity100,
        tot_gen as i32,
        tot_dem as i32,
        tot_stored as i32,
        tot_cap as i32,
        hub_tile() as i32,
        victory_ticks,
        world.belt.segments.len() as i32,
        fault_count,
    ]);
    // 28..44 (16 words: stock[0..16])
    for i in 0..16 {
        output.push(world.stock.get(i).copied().unwrap_or(0) as i32);
    }
    // 44..48 (4 words: phase delivered counters)
    for &d in &world.progression.delivered {
        output.push(d as i32);
    }
    // 48..90 (3 cities * 14 words = 42 words)
    for n in 0..3 {
        let tile = station_tile(n);
        let s = world.cells[tile];
        let g = world.grids.get(s.group as usize).copied().unwrap_or_default();
        let (cores, energy) = reserve(n);
        let (sender, receiver, r) = if n > 0 {
            let route = world.routes[n - 1];
            (
                route.sender.map_or(-1, |t| t as i32),
                route.receiver.map_or(-1, |t| t as i32),
                route,
            )
        } else {
            (-1, -1, Route::default())
        };
        output.extend([
            tile as i32,
            sender,
            receiver,
            CITY_WINDOW_TICKS[n] as i32,
            CITY_TRACKING_POWER[n] as i32,
            cores as i32,
            energy as i32,
            g.stored as i32,
            if r.arrival == 0 {
                -1
            } else {
                r.arrival.saturating_sub(world.tick) as i32
            },
            inventory::used_slots(&r.crate_stock, world.progression.stack_limits()) as i32,
            r.delivered as i32,
            g.generation as i32,
            g.demand as i32,
            CITY_WINDOW_GAP[n] as i32,
        ]);
    }
    debug_assert_eq!(HEADER, output.len());
}

pub fn write_snapshot_grids(world: &World, out: &mut Vec<i32>) {
    for grid in &world.grids {
        wire::Grid {
            generation: grid.generation as i32,
            demand: grid.demand as i32,
            discharge: grid.discharge as i32,
            stored: grid.stored as i32,
            capacity: grid.capacity as i32,
        }
        .append(out);
    }
}

/// Clean V20 save format (sparse cells + cargo + routes + ground + blueprints + content tag)
impl World {
    pub fn write_save(&mut self, out: &mut Vec<i32>) {
        self.materialize();
        out.clear();
        let o = &self.orbit;
        out.extend([
            SAVE_VERSION,
            W as i32,
            H as i32,
            ITEMS as i32,
            self.tick as i32,
            self.next_device_id,
            self.next_cargo_id,
            i32::from(self.progression.phase),
            i32::from(self.progression.regions_mask),
            i32::from(self.progression.upgraded_stacks),
        ]);
        out.extend(self.progression.delivered.iter().map(|&d| d as i32));
        out.extend(self.stock[1..].iter().map(|&v| v as i32));
        out.extend([
            i32::from(o.modules),
            i32::from(o.target),
            i32::from(o.program),
            i32::from(o.rounds),
            i32::from(o.lit),
            i32::from(o.fault_city),
            o.launch_left as i32,
            i32::from(o.mode),
            o.time_left as i32,
            o.cycle_left as i32,
            i32::from(o.first_light),
            i32::from(o.victory),
            o.victory_tick as i32,
            i32::from(o.fault),
            o.fault_at as i32,
            o.sun_until as i32,
            i32::from(o.sun_city),
        ]);
        for r in &self.routes {
            out.extend([r.arrival as i32, r.delivered as i32]);
            out.extend(r.crate_stock[1..].iter().map(|&v| v as i32));
        }
        // Sparse non-empty cells
        let non_empty: Vec<usize> = self
            .cells
            .iter()
            .enumerate()
            .filter(|(_, c)| c.kind != EMPTY)
            .map(|(i, _)| i)
            .collect();
        out.push(non_empty.len() as i32);
        for tile in non_empty {
            let c = &self.cells[tile];
            let recipe_key = if c.selected_recipe > 0 {
                RECIPES[c.selected_recipe as usize - 1].key
            } else {
                0
            };
            out.extend([
                tile as i32,
                i32::from(c.kind),
                i32::from(c.mining_ore),
                c.identity,
                i32::from(c.dir),
                i32::from(c.cfg),
                c.progress as i32,
                recipe_key,
                c.energy as i32,
                i32::from(c.split_turn),
            ]);
            let inv_entries: Vec<(u8, u32)> = c
                .inv
                .iter()
                .enumerate()
                .skip(1)
                .filter(|(_, &cnt)| cnt > 0)
                .map(|(i, &cnt)| (i as u8, cnt))
                .collect();
            out.push(inv_entries.len() as i32);
            for (item, cnt) in inv_entries {
                out.extend([i32::from(item), cnt as i32]);
            }
        }
        // Sparse active cargo
        let active_cargo: Vec<(usize, Cargo)> = self
            .cargo
            .iter()
            .copied()
            .enumerate()
            .filter(|(_, c)| c.item > 0)
            .collect();
        out.push(active_cargo.len() as i32);
        for (loc, c) in active_cargo {
            out.extend([
                loc as i32,
                i32::from(c.item),
                c.id,
                c.from,
                c.since as i32,
                c.ready as i32,
                i32::from(c.blocked),
            ]);
        }
        // Manual power wires
        out.push(self.wires.len() as i32);
        for &(a, b) in &self.wires {
            out.extend([a as i32, b as i32]);
        }
        self.ground.write_save(out);
        self.blueprints.write_save(out);
        out.extend(SAVE_DATA_TAG);
    }

    pub fn read_save(words: &[i32]) -> Result<Self, i32> {
        if words.is_empty() {
            return Err(-25);
        }
        if words[0] != SAVE_VERSION {
            return Err(-25);
        }
        if words.len() <= SAVE_DATA_TAG.len()
            || !words.ends_with(SAVE_DATA_TAG)
        {
            return Err(-25);
        }
        let body = &words[..words.len() - SAVE_DATA_TAG.len()];
        let [ver, w, h, items, tick, next_dev, next_cargo, phase, regions_mask, upg_stacks, rest @ ..] =
            body
        else {
            return Err(-25);
        };
        if *ver != SAVE_VERSION
            || *w as usize != W
            || *h as usize != H
            || *items as usize != ITEMS
            || *tick < 0
            || *next_dev < 1
            || *next_cargo < 1
            || !(0..=4).contains(phase)
        {
            return Err(-25);
        }
        let mut world = World::empty();
        world.tick = *tick as u32;
        world.next_device_id = *next_dev;
        world.next_cargo_id = *next_cargo;
        world.progression.phase = *phase as u8;
        world.progression.regions_mask = (*regions_mask as u8) | 1;
        world.progression.upgraded_stacks = *upg_stacks != 0;

        let (deliv, rest) = rest.split_at_checked(4).ok_or(-25)?;
        for (slot, &v) in world.progression.delivered.iter_mut().zip(deliv) {
            *slot = u32::try_from(v).map_err(|_| -25)?;
        }
        let (stock_words, rest) = rest.split_at_checked(ITEMS - 1).ok_or(-25)?;
        for (slot, &v) in world.stock[1..].iter_mut().zip(stock_words) {
            *slot = u32::try_from(v).map_err(|_| -25)?;
        }
        let (orbit_words, mut rest) = rest.split_at_checked(17).ok_or(-25)?;
        world.orbit = orbit::Orbit {
            modules: u8::try_from(orbit_words[0]).map_err(|_| -25)?,
            target: u8::try_from(orbit_words[1]).map_err(|_| -25)?.min(2),
            program: u8::try_from(orbit_words[2]).map_err(|_| -25)?,
            rounds: u8::try_from(orbit_words[3]).map_err(|_| -25)?,
            lit: u8::try_from(orbit_words[4]).map_err(|_| -25)?,
            fault_city: u8::try_from(orbit_words[5]).map_err(|_| -25)?.min(2),
            launch_left: u32::try_from(orbit_words[6]).map_err(|_| -25)?,
            mode: u8::try_from(orbit_words[7]).map_err(|_| -25)?,
            time_left: u32::try_from(orbit_words[8]).map_err(|_| -25)?,
            cycle_left: u32::try_from(orbit_words[9]).map_err(|_| -25)?,
            first_light: orbit_words[10] != 0,
            victory: orbit_words[11] != 0,
            victory_tick: u32::try_from(orbit_words[12]).map_err(|_| -25)?,
            fault: u8::try_from(orbit_words[13]).map_err(|_| -25)?,
            fault_at: u32::try_from(orbit_words[14]).map_err(|_| -25)?,
            sun_until: u32::try_from(orbit_words[15]).map_err(|_| -25)?,
            sun_city: u8::try_from(orbit_words[16]).map_err(|_| -25)?.min(2),
        };
        for r in &mut world.routes {
            let [arr, del, tail @ ..] = rest else {
                return Err(-25);
            };
            r.arrival = u32::try_from(*arr).map_err(|_| -25)?;
            r.delivered = u32::try_from(*del).map_err(|_| -25)?;
            let (crate_words, tail) = tail.split_at_checked(ITEMS - 1).ok_or(-25)?;
            for (slot, &v) in r.crate_stock[1..].iter_mut().zip(crate_words) {
                *slot = u32::try_from(v).map_err(|_| -25)?;
            }
            rest = tail;
        }
        let (&cell_count, tail) = rest.split_first().ok_or(-25)?;
        let cell_count = usize::try_from(cell_count).map_err(|_| -25)?;
        if cell_count > N {
            return Err(-25);
        }
        rest = tail;
        let stacks = *world.progression.stack_limits();
        for _ in 0..cell_count {
            let [tile, kind, ore, identity, dir, cfg, progress, rkey, energy, split, inv_len, tail @ ..] =
                rest
            else {
                return Err(-25);
            };
            let tile = usize::try_from(*tile).map_err(|_| -25)?;
            let kind = u8::try_from(*kind).map_err(|_| -25)?;
            let dir = u8::try_from(*dir).map_err(|_| -25)?;
            let inv_len = usize::try_from(*inv_len).map_err(|_| -25)?;
            if tile >= N || kind == 0 || kind > MAX_KIND || dir >= 4 || *identity <= 0 || inv_len >= ITEMS {
                return Err(-25);
            }
            let selected_recipe = if *rkey != 0 {
                (recipe_index(*rkey).ok_or(-25)? + 1) as u16
            } else {
                0
            };
            let mut cell = Cell {
                kind,
                mining_ore: u8::try_from(*ore).map_err(|_| -25)?,
                identity: *identity,
                dir,
                cfg: u8::try_from(*cfg).map_err(|_| -25)?,
                progress: u32::try_from(*progress).map_err(|_| -25)?,
                selected_recipe,
                energy: u32::try_from(*energy).map_err(|_| -25)?,
                split_turn: *split != 0,
                ..Cell::default()
            };
            let (inv_words, tail) = tail.split_at_checked(inv_len * 2).ok_or(-25)?;
            for &[item, cnt] in inv_words.as_chunks::<2>().0 {
                if !(1..ITEMS as i32).contains(&item) || cnt < 0 {
                    return Err(-25);
                }
                cell.set_material(item as u8, cnt as u32, stacks[item as usize]);
            }
            world.cells[tile] = cell;
            rest = tail;
        }
        let (&cargo_count, tail) = rest.split_first().ok_or(-25)?;
        let cargo_count = usize::try_from(cargo_count).map_err(|_| -25)?;
        let (cargo_words, tail) = tail.split_at_checked(cargo_count * 7).ok_or(-25)?;
        for chunk in cargo_words.chunks_exact(7) {
            let loc = usize::try_from(chunk[0]).map_err(|_| -25)?;
            let item = u8::try_from(chunk[1]).map_err(|_| -25)?;
            if loc >= belts::NODES || item == 0 || usize::from(item) >= ITEMS {
                return Err(-25);
            }
            world.cargo[loc] = Cargo {
                item,
                id: chunk[2],
                from: chunk[3],
                since: u32::try_from(chunk[4]).map_err(|_| -25)?,
                ready: u32::try_from(chunk[5]).map_err(|_| -25)?,
                blocked: chunk[6] != 0,
                offset: 0,
            };
        }
        rest = tail;
        let (&wire_count, tail) = rest.split_first().ok_or(-25)?;
        let wire_count = usize::try_from(wire_count).map_err(|_| -25)?;
        let (wire_words, tail) = tail.split_at_checked(wire_count * 2).ok_or(-25)?;
        for &[raw_a, raw_b] in wire_words.as_chunks::<2>().0 {
            let a = usize::try_from(raw_a).map_err(|_| -25)?;
            let b = usize::try_from(raw_b).map_err(|_| -25)?;
            if a >= N || b >= N || a == b {
                return Err(-25);
            }
            world.wires.push(if a < b { (a, b) } else { (b, a) });
        }
        rest = tail;
        rest = world.read_ground_save(rest).ok_or(-25)?;
        let (library, tail) = blueprints::Library::read_save(rest).ok_or(-25)?;
        if !tail.is_empty() {
            return Err(-25);
        }
        world.blueprints = library;
        if world.cells[hub_tile()].kind != HUB {
            return Err(-25);
        }
        world.rebuild();
        Ok(world)
    }
}

#[no_mangle]
pub extern "C" fn save() -> usize {
    RUNTIME.with(|rt| {
        let mut runtime = rt.borrow_mut();
        let Runtime { world, output, .. } = &mut *runtime;
        world.write_save(output);
        output.len()
    })
}

#[no_mangle]
pub extern "C" fn restore(len: usize) -> i32 {
    RUNTIME.with(|rt| {
        let mut runtime = rt.borrow_mut();
        let Some(words) = runtime.input.get(..len) else {
            return -25;
        };
        match World::read_save(words) {
            Ok(loaded) => {
                runtime.world = loaded;
                1
            }
            Err(err) => err,
        }
    })
}
