use crate::catalog::*;
use crate::inventory::{item_room, occupied_slots};
use crate::world::World;

pub const PROG_SOLO: u8 = 0;
pub const PROG_OUTER: u8 = 1;
pub const PROG_CAMPAIGN: u8 = 2;
pub const PROG_AMBIENT: u8 = 3; // Periodic automatic daylight sweep for Solar power!

#[derive(Clone, Copy, Default)]
pub struct Route {
    pub sender: Option<usize>,
    pub receiver: Option<usize>,
    pub arrival: u32,
    pub crate_stock: [u32; ITEMS],
    pub delivered: u32,
}

#[derive(Clone, Copy, Default)]
pub struct Orbit {
    pub modules: u8,
    pub target: u8,
    pub program: u8,
    pub rounds: u8,
    pub lit: u8, // bit 0=Dawnport, bit 1=East Valley, bit 2=West Highland
    pub fault_city: u8,
    pub launch_left: u32,
    pub mode: u8, // 0=idle/cycle, 1=warning/countdown, 2=active window, 3=flash, 4=fault
    pub time_left: u32,
    pub cycle_left: u32,
    pub first_light: bool,
    pub victory: bool,
    pub victory_tick: u32,
    pub fault: u8, // 1=power, 2=core, 3=reserve
    pub fault_at: u32,
    pub sun_until: u32,
    pub sun_city: u8,
}

/// Reserve required at end of 3-city acceptance: 1/4 window of cores and peak battery energy.
pub fn reserve(city: usize) -> (u32, u32) {
    let ticks = CITY_WINDOW_TICKS[city] / 4;
    let cores = ticks.div_ceil(CITY_CORE_INTERVAL[city]);
    let energy = ticks * CITY_TRACKING_POWER[city].saturating_sub(MACHINE_GENERATION[GENERATOR as usize].into());
    (cores, energy)
}

impl World {
    /// Returns (beam_x100, intensity100). Sweeps smoothly during active windows, ambient cycles, or victory dawn!
    pub fn beam_state(&self) -> (i32, i32) {
        let o = &self.orbit;
        if o.victory {
            // Continuous sweeping golden dawn across the entire planet!
            let phase = (self.tick % (24 * HZ)) as i32;
            let total = (24 * HZ) as i32;
            let x100 = (phase * (W as i32 * 100)) / total;
            return (x100, 100);
        }
        if o.mode == 2 {
            let total = CITY_WINDOW_TICKS[o.target as usize].max(1);
            let elapsed = total.saturating_sub(o.time_left);
            let (start, end) = match o.target {
                0 => (DAWNPORT_LEFT as i32 * 100, DAWNPORT_RIGHT as i32 * 100),
                1 => (EAST_LEFT as i32 * 100 - 400, W as i32 * 100),
                _ => (WEST_RIGHT as i32 * 100 + 400, 0),
            };
            let x100 = start + ((end - start) as i64 * i64::from(elapsed) / i64::from(total)) as i32;
            // Smooth fade in/out over first/last 2 seconds
            let ramp = (2 * HZ).min(total / 4);
            let intensity = if elapsed < ramp {
                (elapsed * 100 / ramp) as i32
            } else if o.time_left < ramp {
                (o.time_left * 100 / ramp) as i32
            } else {
                100
            };
            return (x100, intensity.clamp(0, 100));
        }
        if self.tick < o.sun_until {
            let dur = 15 * HZ;
            let rem = o.sun_until.saturating_sub(self.tick).min(dur);
            let elapsed = dur - rem;
            let x100 = (elapsed as i64 * (W as i64 * 100) / dur as i64) as i32;
            let intensity = if rem < 2 * HZ {
                (rem * 100 / (2 * HZ)) as i32
            } else {
                95
            };
            return (x100, intensity.clamp(0, 100));
        }
        (-1, 0)
    }

    pub fn run_freight(&mut self) {
        let stacks = self.progression.stack_limits();
        for i in 0..2 {
            let (Some(sender_tile), Some(receiver_tile)) =
                (self.routes[i].sender, self.routes[i].receiver)
            else {
                continue;
            };
            let route = &mut self.routes[i];
            if route.arrival == 0 && self.tick % HEADWAY_TICKS == 0 {
                let sender = &mut self.cells[sender_tile];
                let mut free = CRATE_SLOTS;
                for (item, slot) in route.crate_stock.iter_mut().enumerate().skip(1) {
                    let stored = sender.inv[item];
                    if stored == 0 || free == 0 {
                        *slot = 0;
                        continue;
                    }
                    let count = item_room(0, stacks[item], 0, free).min(stored);
                    *slot = count;
                    if count != 0 {
                        sender.set_material(item as u8, stored - count, stacks[item]);
                        free = free.saturating_sub(occupied_slots(count, stacks[item]));
                    }
                }
                if free < CRATE_SLOTS {
                    route.arrival = self.tick + TRAVEL_TICKS;
                }
            }
            if route.arrival != 0 && self.tick >= route.arrival && self.tick % 3 == 0 {
                let receiver = &mut self.cells[receiver_tile];
                if let Some((item, count)) = route
                    .crate_stock
                    .iter_mut()
                    .enumerate()
                    .skip(1)
                    .find(|&(item, ref count)| {
                        **count > 0 && receiver.storage_room(item as u8, stacks[item]) > 0
                    })
                {
                    *count -= 1;
                    receiver.set_material(item as u8, receiver.inv[item] + 1, stacks[item]);
                }
                if route.crate_stock.iter().all(|&v| v == 0) {
                    route.arrival = 0;
                }
            }
        }
    }

    pub fn launch(&mut self) -> i32 {
        let max_allowed = if self.progression.phase >= 2 { 3 } else { 1 };
        if self.progression.phase < 1
            || self.orbit.modules >= max_allowed
            || self.orbit.launch_left > 0
            || matches!(self.orbit.mode, 1 | 2)
        {
            return -6;
        }
        let st = station_tile(0);
        if self.cells[st].kind != STATION {
            return -11;
        }
        let station = &mut self.cells[st];
        if station.inv[MIRROR as usize] < LAUNCH_MIRRORS
            || station.inv[COAL as usize] < LAUNCH_COAL
        {
            return -7;
        }
        station.inv[MIRROR as usize] -= LAUNCH_MIRRORS;
        station.inv[COAL as usize] -= LAUNCH_COAL;
        self.orbit.launch_left = LAUNCH_TICKS;
        1
    }

    pub fn start_trial(&mut self, city: usize, program: u8) -> i32 {
        if city >= 3
            || program > PROG_CAMPAIGN
            || self.orbit.launch_left > 0
            || matches!(self.orbit.mode, 1 | 2)
        {
            return -6;
        }
        if city > 0 && (self.progression.regions_mask & (1 << city)) == 0 {
            return -6;
        }
        let needed_modules = match program {
            PROG_SOLO => (city + 1) as u8,
            PROG_OUTER | PROG_CAMPAIGN => 3,
            _ => 1,
        };
        if self.orbit.modules < needed_modules {
            return -10;
        }
        let last = if program == PROG_SOLO { city } else { 2 };
        let first = if program == PROG_OUTER { 1 } else { city };
        for n in first..=last {
            if self.cells[station_tile(n)].kind != STATION {
                return -11;
            }
        }
        let o = &mut self.orbit;
        o.program = program;
        o.target = first as u8;
        o.fault = 0;
        if program == PROG_CAMPAIGN {
            o.rounds = 0;
        }
        o.mode = 1;
        o.time_left = 3 * HZ; // crisp 3s countdown when manually triggered
        o.cycle_left = ORBIT_CYCLE_TICKS;
        1
    }

    pub fn advance_orbit(&mut self) {
        let st0 = station_tile(0);
        if self.orbit.launch_left > 0 && self.cells[st0].status == 1 {
            self.orbit.launch_left -= 1;
            if self.orbit.launch_left == 0 {
                self.orbit.modules += 1;
                if self.orbit.cycle_left == 0 {
                    self.orbit.cycle_left = ORBIT_CYCLE_TICKS;
                }
            }
        }

        // Periodic automatic daylight sweep when idle & at least 1 mirror is in orbit
        if self.orbit.modules > 0 && self.orbit.mode == 0 && !self.orbit.victory && self.orbit.launch_left == 0 {
            if self.orbit.cycle_left > 0 {
                self.orbit.cycle_left -= 1;
            }
            if self.orbit.cycle_left == 0 {
                self.orbit.program = PROG_AMBIENT;
                self.orbit.target = 0;
                self.orbit.mode = 1;
                self.orbit.time_left = ORBIT_WARNING_TICKS;
            }
        }

        let city = self.orbit.target as usize;
        if self.orbit.mode == 1 {
            if self.orbit.time_left > 0 {
                self.orbit.time_left -= 1;
            }
            if self.orbit.time_left == 0 {
                self.orbit.mode = 2;
                self.orbit.time_left = CITY_WINDOW_TICKS[city];
            }
        } else if self.orbit.mode == 2 {
            let total = CITY_WINDOW_TICKS[city];
            let elapsed = total.saturating_sub(self.orbit.time_left);
            if self.orbit.program != PROG_AMBIENT {
                let st = station_tile(city);
                let station = &mut self.cells[st];
                let needs_core = elapsed % CITY_CORE_INTERVAL[city] == 0;
                if station.status != 1 || (needs_core && station.inv[CORE as usize] == 0) {
                    self.orbit.fault = if station.status != 1 { 1 } else { 2 };
                    self.orbit.fault_at = elapsed;
                    self.orbit.fault_city = city as u8;
                    self.orbit.mode = 4;
                    self.orbit.cycle_left = ORBIT_CYCLE_TICKS;
                    return;
                }
                if needs_core {
                    station.inv[CORE as usize] -= 1;
                }
            }
            if self.orbit.time_left > 0 {
                self.orbit.time_left -= 1;
            }
            if self.orbit.time_left == 0 {
                self.finish_window();
            }
        } else if self.orbit.mode == 3 && self.tick >= self.orbit.sun_until {
            self.orbit.mode = 0;
        }
    }

    fn finish_window(&mut self) {
        let city = self.orbit.target as usize;
        let program = self.orbit.program;
        if program == PROG_AMBIENT {
            // Sweep next region if more mirrors are orbiting, else return to idle cycle
            if (city + 1) < usize::from(self.orbit.modules) {
                self.orbit.target = (city + 1) as u8;
                self.orbit.mode = 2;
                self.orbit.time_left = CITY_WINDOW_TICKS[city + 1];
            } else {
                self.orbit.mode = 0;
                self.orbit.cycle_left = ORBIT_CYCLE_TICKS;
            }
            return;
        }

        self.orbit.lit |= 1 << city;
        self.orbit.sun_city = city as u8;
        self.orbit.sun_until = self.tick + 15 * HZ;
        if city == 0 {
            self.orbit.first_light = true;
        }

        if program == PROG_CAMPAIGN && city == 2 {
            self.orbit.rounds += 1;
            if self.orbit.rounds >= 3 {
                let mut reserved = vec![0u32; self.grids.len()];
                for n in 0..3 {
                    let site = self.cells[station_tile(n)];
                    let (cores, energy) = reserve(n);
                    let group = site.group as usize;
                    reserved[group] = reserved[group].saturating_add(energy);
                    if site.inv[CORE as usize] < cores
                        || site.group == 0
                        || self.grids[group].stored < reserved[group]
                    {
                        self.orbit.fault = 3;
                        self.orbit.fault_city = n as u8;
                        self.orbit.fault_at = CITY_WINDOW_TICKS[city];
                        self.orbit.mode = 4;
                        self.orbit.cycle_left = ORBIT_CYCLE_TICKS;
                        return;
                    }
                }
                self.orbit.victory = true;
                self.orbit.victory_tick = self.tick;
                self.orbit.mode = 3;
                self.check_phase_advance();
                return;
            }
        }

        if program == PROG_CAMPAIGN || (program == PROG_OUTER && city == 1) {
            self.orbit.target = ((city + 1) % 3) as u8;
            self.orbit.mode = 1;
            self.orbit.time_left = CITY_WINDOW_GAP[city];
            return;
        }

        self.orbit.mode = 3;
        self.orbit.cycle_left = ORBIT_CYCLE_TICKS;
        self.check_phase_advance();
    }
}
