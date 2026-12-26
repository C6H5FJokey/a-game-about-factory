use crate::catalog::*;
use crate::recipes::installed_modules;
use crate::world::World;
use crate::{Runtime, RUNTIME};

impl World {
    pub fn append_device_data(&self, out: &mut Vec<i32>, include: impl Fn(usize) -> bool) {
        for &tile in &self.machines {
            if !include(tile) {
                continue;
            }
            let cell = self.cells[tile];
            let p = cell.power;
            let start = out.len();
            wire::Device {
                tile: tile as i32,
                identity: cell.identity,
                ore: cell.mining_ore.into(),
                demand: p.demand.into(),
                used: p.used.into(),
                generated: p.generated.into(),
                charged: p.charged.into(),
                discharged: p.discharged.into(),
                modules: installed_modules(&cell) as i32,
                slots: 0,
            }
            .append(out);
            let slots = self.append_slots(tile, out);
            out[start + wire::Device::SLOTS] = slots;
        }
    }
}

#[no_mangle]
pub extern "C" fn directory() -> usize {
    RUNTIME.with(|rt| {
        let mut runtime = rt.borrow_mut();
        let Runtime { output: out, .. } = &mut *runtime;
        out.clear();
        for kind in 1..=MAX_KIND {
            let mats = materials(kind);
            if mats.is_empty() && kind != HUB {
                continue;
            }
            wire::Design {
                kind: kind.into(),
                unlock_phase: UNLOCK_PHASE[kind as usize].into(),
                demand: MACHINE_POWER[kind as usize].into(),
                generation: MACHINE_GENERATION[kind as usize].into(),
                battery_power: MACHINE_BATTERY_POWER[kind as usize].into(),
                battery_capacity: MACHINE_BATTERY_CAPACITY[kind as usize] as i32,
                power_radius: POWER_RADIUS[kind as usize].into(),
                wire_span: WIRE_SPAN[kind as usize].into(),
                miner_rate: MINER_RATE[kind as usize].into(),
                module_slots: MODULE_SLOTS[kind as usize].into(),
                materials: mats.len() as i32,
            }
            .append(out);
            for &(item, count) in mats {
                wire::Material {
                    item: item.into(),
                    count: count as i32,
                }
                .append(out);
            }
            wire::DesignBelt {
                tier: BELT_TIER[kind as usize].into(),
                lanes: belt_lanes(kind) as i32,
                rate: BELT_RATE[kind as usize] as i32,
                lane_capacity: LANE_CAPACITY[kind as usize].into(),
            }
            .append(out);
            for lane in 0..2 {
                let inputs = (0..4)
                    .filter(|&flow| belt_input(kind, 0, flow) == Some(lane))
                    .fold(0, |mask, flow| mask | (1 << flow));
                let outputs = if lane < belt_lanes(kind) {
                    belt_outputs(kind, 0, lane)
                        .into_iter()
                        .flatten()
                        .fold(0, |mask, flow| mask | (1 << flow))
                } else {
                    0
                };
                wire::Port {
                    input: inputs,
                    output: outputs,
                }
                .append(out);
            }
        }
        out.len()
    })
}

#[no_mangle]
pub extern "C" fn blueprints() -> usize {
    RUNTIME.with(|rt| {
        let mut runtime = rt.borrow_mut();
        let Runtime { world, output, .. } = &mut *runtime;
        output.clear();
        world.blueprints.write_view(output);
        output.len()
    })
}
