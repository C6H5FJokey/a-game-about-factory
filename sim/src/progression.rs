use crate::catalog::*;
use crate::inventory::{item_room, used_slots};
use crate::world::World;

#[derive(Clone, Copy)]
pub struct Limits {
    pub slots: u32,
    pub speed: u32,
    pub min_zoom: u32,
    pub max_zoom: u32,
}

pub struct PhaseSpec {
    pub deliveries: &'static [(u8, u32)],
    pub orbital_goal: u8, // 0=none, 1=first-light, 2=outer-cities, 3=three-rounds
    pub upgrade_stacks: bool,
    pub unlock_regions: bool,
}

#[derive(Clone, Copy)]
pub struct Progression {
    pub phase: u8, // 0..=4 (4 = Victory / Sandbox)
    pub delivered: [u32; 4],
    pub regions_mask: u8, // bit 0 = Dawnport, bit 1 = East Valley, bit 2 = West Highland
    pub upgraded_stacks: bool,
}

impl Default for Progression {
    fn default() -> Self {
        Self {
            phase: 0,
            delivered: [0; 4],
            regions_mask: 1, // Dawnport Basin open at start
            upgraded_stacks: false,
        }
    }
}

impl Progression {
    pub fn limits(&self) -> &'static Limits {
        &PHASE_LIMITS[(self.phase as usize).min(PHASE_LIMITS.len() - 1)]
    }

    pub fn stack_limits(&self) -> &'static [u32; ITEMS] {
        &STACK_LIMITS[usize::from(self.upgraded_stacks)]
    }

    pub fn stack_limit(&self, item: u8) -> u32 {
        self.stack_limits()[item as usize]
    }

    pub fn current_phase_spec(&self) -> Option<&'static PhaseSpec> {
        PHASES.get(self.phase as usize)
    }
}

impl World {
    pub fn unlocked(&self, kind: u8) -> bool {
        if kind == EMPTY || kind > MAX_KIND || kind == HUB {
            return false;
        }
        self.progression.phase >= UNLOCK_PHASE[kind as usize]
    }

    pub fn blueprints_unlocked(&self) -> bool {
        self.progression.phase >= 2
    }

    pub fn hub_needs(&self, item: u8) -> u32 {
        let Some(spec) = self.progression.current_phase_spec() else {
            return 0;
        };
        for (i, &(req_item, req_amount)) in spec.deliveries.iter().enumerate() {
            if req_item == item {
                return req_amount.saturating_sub(self.progression.delivered[i]);
            }
        }
        0
    }

    /// Credit items delivered into the central Hub (either via belt intake or manual deposit).
    pub fn credit_hub_delivery(&mut self, item: u8, amount: u32) -> u32 {
        let Some(spec) = self.progression.current_phase_spec() else {
            return 0;
        };
        for (i, &(req_item, req_amount)) in spec.deliveries.iter().enumerate() {
            if req_item == item {
                let need = req_amount.saturating_sub(self.progression.delivered[i]);
                let taken = amount.min(need);
                if taken > 0 {
                    self.progression.delivered[i] += taken;
                    self.check_phase_advance();
                }
                return taken;
            }
        }
        0
    }

    /// Manual submit from backpack: item == 0 submits all needed items; otherwise submits up to count of item.
    pub fn submit_hub(&mut self, item: i32, count: i32) -> i32 {
        let Some(spec) = self.progression.current_phase_spec() else {
            return -6;
        };
        let mut total_submitted = 0u32;
        if item == 0 {
            let pairs: Vec<(u8, u32)> = spec.deliveries.to_vec();
            for (i, (req_item, req_amount)) in pairs.into_iter().enumerate() {
                let need = req_amount.saturating_sub(self.progression.delivered[i]);
                let avail = self.stock[req_item as usize];
                let take = need.min(avail);
                if take > 0 {
                    self.stock[req_item as usize] -= take;
                    self.progression.delivered[i] += take;
                    total_submitted += take;
                }
            }
        } else if (1..ITEMS as i32).contains(&item) && count > 0 {
            let item = item as u8;
            let need = self.hub_needs(item);
            let take = (count as u32).min(need).min(self.stock[item as usize]);
            if take > 0 {
                self.stock[item as usize] -= take;
                self.credit_hub_delivery(item, take);
                total_submitted = take;
            }
        } else {
            return -1;
        }
        if total_submitted == 0 {
            return -9;
        }
        self.check_phase_advance();
        total_submitted as i32
    }

    pub fn check_phase_advance(&mut self) {
        while let Some(spec) = self.progression.current_phase_spec() {
            let deliveries_done = spec
                .deliveries
                .iter()
                .enumerate()
                .all(|(i, &(_, amount))| self.progression.delivered[i] >= amount);
            if !deliveries_done {
                break;
            }
            let orbital_done = match spec.orbital_goal {
                0 => true,
                1 => self.orbit.first_light,
                2 => (self.orbit.lit & 0b110) == 0b110, // Both East Valley & West Highland lit
                3 => self.orbit.victory,
                _ => false,
            };
            if !orbital_done {
                break;
            }
            self.progression.phase += 1;
            self.progression.delivered = [0; 4];
            if spec.unlock_regions {
                self.progression.regions_mask = 0b111;
            }
            if spec.upgrade_stacks && !self.progression.upgraded_stacks {
                self.progression.upgraded_stacks = true;
                let stacks = self.progression.stack_limits();
                for &tile in &self.machines {
                    let cell = &mut self.cells[tile];
                    if matches!(cell.kind, DEPOT | FREIGHT_YARD) {
                        cell.used_storage_slots = used_slots(&cell.inv, stacks);
                    }
                }
            }
            self.view_revision = self.view_revision.wrapping_add(1);
        }
    }

    pub fn stock_room(&self, item: u8) -> u32 {
        self.stock_room_for(&self.stock, item)
    }

    pub fn stock_room_for(&self, stock: &[u32; ITEMS], item: u8) -> u32 {
        let limits = self.progression.limits();
        let stacks = self.progression.stack_limits();
        item_room(
            stock[item as usize],
            stacks[item as usize],
            used_slots(stock, stacks),
            limits.slots,
        )
    }

    pub fn fits_stock(&self, next: &[u32; ITEMS]) -> bool {
        if next == &self.stock {
            return true;
        }
        let limits = self.progression.limits();
        let stacks = self.progression.stack_limits();
        let current = used_slots(&self.stock, stacks);
        let next_slots = used_slots(next, stacks);
        next_slots <= limits.slots || next_slots < current
    }

    pub fn write_progression(&self, out: &mut Vec<i32>) {
        let limits = self.progression.limits();
        wire::Progression {
            phase: self.progression.phase.into(),
            slots: limits.slots as i32,
            speed: limits.speed as i32,
            min_zoom: limits.min_zoom as i32,
            max_zoom: limits.max_zoom as i32,
            used: used_slots(&self.stock, self.progression.stack_limits()).min(i32::MAX as u32)
                as i32,
            upgraded_stacks: self.progression.upgraded_stacks as i32,
            regions_mask: self.progression.regions_mask.into(),
        }
        .append(out);
    }
}
