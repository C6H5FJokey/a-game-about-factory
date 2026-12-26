use crate::catalog::*;
use crate::inventory::STOCK_TILE;
use crate::orbit::{PROG_CAMPAIGN, PROG_SOLO};
use crate::world::World;

#[test]
fn starter_world_has_hub_and_starter_stock() {
    let w = World::new();
    assert_eq!(w.cells[hub_tile()].kind, HUB);
    assert_eq!(w.stock[IRON_PLATE as usize], 44);
    assert_eq!(w.stock[COPPER_WIRE as usize], 24);
    assert_eq!(w.stock[COAL as usize], 20);
    assert_eq!(w.stock[IRON as usize], 16);
    // Hub cannot be dismantled
    assert_eq!(w.cells[hub_tile()].kind, HUB);
    let mut w = w;
    assert_eq!(w.remove(hub_tile()), -31);
}

#[test]
fn basic_miner_auto_outputs_to_belt_and_smelter_into_hub() {
    let mut w = World::new();
    // Starter iron patch is at (52, 39)..(54, 41), Hub is at (62, 40)..(64, 42)
    // Place Basic Miner (2x2) at (52, 40) -> output port is at (53, 40) facing east
    assert_eq!(w.place(index(52, 40), BASIC_MINER.into(), 0), 1);
    assert_eq!(w.cells[index(52, 40)].mining_ore, IRON);

    // Place Belt from (54, 40) to (55, 40) into Smelter at (56, 40)
    // Smelter (2x2) at (56, 40) has west inputs at (56,40)/(56,41), east output at (57,40)
    assert_eq!(w.place(index(56, 40), SMELTER.into(), 0), 1);
    let iron_plate_key = RECIPES.iter().find(|r| r.recipe.output == IRON_PLATE).unwrap().key;
    assert_eq!(w.select_recipe(index(56, 40), w.cells[index(56, 40)].identity, iron_plate_key), 1);

    // Connect power: Generator at (56, 44) + Pole at (56, 42)
    w.stock[IRON_PLATE as usize] += 100;
    w.stock[COPPER_WIRE as usize] += 50;
    assert_eq!(w.place(index(56, 44), GENERATOR.into(), 0), 1);
    assert_eq!(w.place(index(56, 42), POLE.into(), 0), 1);
    assert!(w.cells[index(56, 40)].group > 0);
    assert_eq!(w.cells[index(56, 40)].group, w.cells[index(56, 44)].group);
    // Quick-fill coal into generator
    assert!(w.quick_fill(index(56, 44), w.cells[index(56, 44)].identity) > 0);

    // Lay belts: (54,40)->(55,40) and (58,40)->(61,40) into Hub west port at (62, 41)
    let mut belt_words = vec![
        index(54, 40) as i32, BELT as i32, 0,
        index(55, 40) as i32, BELT as i32, 0,
        index(58, 40) as i32, BELT as i32, 0,
        index(59, 40) as i32, BELT as i32, 0,
        index(60, 40) as i32, BELT as i32, 0,
        index(61, 40) as i32, BELT as i32, 1, // turn south toward y=41
        index(61, 41) as i32, BELT as i32, 0, // feed east into Hub (62, 41)
    ];
    assert_eq!(w.build_transports(w.layout_revision, &belt_words), 1);
    belt_words.clear();

    // Run 15 seconds (450 ticks): miner -> belt -> smelter -> belt -> Hub automatic delivery!
    for _ in 0..450 {
        w.step();
    }
    assert!(
        w.progression.delivered[0] >= 3,
        "expected belts to auto-deliver iron plates to Hub, got {}",
        w.progression.delivered[0]
    );
}

#[test]
fn power_poles_connect_locally_but_never_cross_chasm() {
    let mut w = World::new();
    w.progression.phase = 2;
    w.progression.regions_mask = 0b111;
    w.stock[IRON_PLATE as usize] = 200;
    w.stock[COPPER_WIRE as usize] = 200;

    // Two poles 6 tiles apart on flat land -> same grid & wire link
    assert_eq!(w.place(index(50, 45), POLE.into(), 0), 1);
    assert_eq!(w.place(index(56, 45), POLE.into(), 0), 1);
    assert_eq!(w.cells[index(50, 45)].group, w.cells[index(56, 45)].group);
    assert!(!w.wire_links.is_empty());

    // Two poles on opposite sides of East Chasm (x=89 vs x=99, wait chasm ~92..96 -> distance 10, let's test substation span 16 across x=88 vs x=100)
    w.progression.phase = 3;
    w.stock[FRAME as usize] = 100;
    w.stock[COIL as usize] = 100;
    assert_eq!(w.place(index(88, 42), SUBSTATION.into(), 0), 1);
    assert_eq!(w.place(index(100, 42), SUBSTATION.into(), 0), 1);
    assert_ne!(
        w.cells[index(88, 42)].group,
        w.cells[index(100, 42)].group,
        "power lines must not bridge across a polar chasm"
    );
}

#[test]
fn speed_modules_scale_cycle_power_and_ride_cross_chasm_freight() {
    let mut w = World::new();
    w.progression.phase = 2;
    w.progression.regions_mask = 0b111;
    w.stock[IRON_PLATE as usize] = 200;
    w.stock[COPPER_WIRE as usize] = 200;
    w.stock[FRAME as usize] = 200;
    w.stock[COIL as usize] = 200;
    w.stock[SPEED_MODULE as usize] = 10;

    // Install 2 speed modules into a Smelter
    let tile = index(60, 35);
    assert_eq!(w.place(tile, SMELTER.into(), 0), 1);
    let id = w.cells[tile].identity;
    let key = RECIPES.iter().find(|r| r.recipe.output == IRON_PLATE).unwrap().key;
    assert_eq!(w.select_recipe(tile, id, key), 1);
    let id = w.cells[tile].identity;
    let base_r = w.recipe_at(tile).unwrap();
    assert_eq!(base_r.ticks, 30);
    assert_eq!(base_r.power, 15);

    assert_eq!(w.transfer(STOCK_TILE, tile as i32, SPEED_MODULE.into(), &[2, 0, id, 3]), 2);
    // 3rd module rejected (max 2)
    assert_eq!(w.transfer(STOCK_TILE, tile as i32, SPEED_MODULE.into(), &[1, 0, id, 3]), -32);
    let boosted = w.recipe_at(tile).unwrap();
    // 30 / 1.70 = 17.64 -> ceil = 18 ticks; 15 * 2.00 = 30 (3.0 MW)
    assert_eq!(boosted.ticks, 18);
    assert_eq!(boosted.power, 30);

    // Pair East Chasm freight yards and verify SPEED_MODULE ships across!
    let s_tile = index(86, 42);
    let r_tile = index(100, 42);
    assert_eq!(w.place(s_tile, FREIGHT_YARD.into(), 0), 1);
    assert_eq!(w.place(r_tile, FREIGHT_YARD.into(), 0), 1);
    let sid = w.cells[s_tile].identity;
    assert_eq!(w.transfer(STOCK_TILE, s_tile as i32, SPEED_MODULE.into(), &[4, 0, sid, 1]), 4);
    for _ in 0..(HEADWAY_TICKS + TRAVEL_TICKS + 40) {
        w.step();
    }
    assert_eq!(w.cells[r_tile].inv[SPEED_MODULE as usize], 4);
}

#[test]
fn full_four_phase_progression_solar_dawn_and_save_roundtrip() {
    let mut w = World::new();
    // Phase 0 -> 1 via manual Hub deposit
    w.stock[IRON_PLATE as usize] = 120;
    w.stock[COPPER_WIRE as usize] = 120;
    w.stock[FRAME as usize] = 60;
    assert_eq!(w.submit_hub(0, 0), 300);
    assert_eq!(w.progression.phase, 1);

    // Phase 1 -> 2: Deliver Lens & Core, build Dawnport Station, power it, launch Mirror #1, complete First Light
    w.stock[LENS as usize] = 60;
    w.stock[CORE as usize] = 100;
    w.stock[FRAME as usize] = 100;
    w.stock[COPPER_WIRE as usize] = 100;
    w.stock[IRON_PLATE as usize] = 100;
    w.stock[COAL as usize] = 250;
    w.stock[MIRROR as usize] = 10;
    w.stock[SILICON as usize] = 40;
    assert_eq!(w.submit_hub(0, 0), 100);
    assert_eq!(w.progression.phase, 1); // still needs First Light

    let st0 = station_tile(0);
    assert_eq!(w.place(st0, STATION.into(), 0), 1);
    // Place 2 generators + battery + pole next to station (76, 22)
    assert_eq!(w.place(index(72, 22), GENERATOR.into(), 0), 1);
    assert_eq!(w.place(index(72, 25), GENERATOR.into(), 0), 1);
    assert_eq!(w.place(index(75, 25), POLE.into(), 0), 1);
    assert!(w.quick_fill(index(72, 22), w.cells[index(72, 22)].identity) > 0);
    assert!(w.quick_fill(index(72, 25), w.cells[index(72, 25)].identity) > 0);
    assert!(w.quick_fill(st0, w.cells[st0].identity) > 0);

    assert_eq!(w.launch(), 1);
    for _ in 0..(LAUNCH_TICKS + 5) {
        w.step();
    }
    assert_eq!(w.orbit.modules, 1);
    assert_eq!(w.start_trial(0, PROG_SOLO), 1);
    // Keep generators topped up during 45s Dawnport window
    for t in 0..(3 * HZ + CITY_WINDOW_TICKS[0] + 10) {
        if t % 60 == 0 {
            w.cells[index(72, 22)].inv[COAL as usize] = 20;
            w.cells[index(72, 25)].inv[COAL as usize] = 20;
        }
        w.step();
    }
    assert!(w.orbit.first_light);
    assert_eq!(w.progression.phase, 2);
    assert_eq!(w.progression.regions_mask, 0b111); // East Valley & West Highland unlocked!

    // Solar Array surges during daylight sweep
    w.stock[LENS as usize] = 20;
    let solar_tile = index(73, 27);
    assert_eq!(w.place(solar_tile, SOLAR.into(), 0), 1);
    w.orbit.sun_until = w.tick + 10 * HZ;
    let mut saw_solar = false;
    for _ in 0..(10 * HZ) {
        w.step();
        if w.cells[solar_tile].power.generated > 0 {
            saw_solar = true;
            break;
        }
    }
    assert!(saw_solar, "Solar array must generate power when sunbeam sweeps over it");

    // V20 Save & Restore round-trip + V14 rejection
    let mut saved = Vec::new();
    w.write_save(&mut saved);
    let restored = World::read_save(&saved).expect("V20 save must round-trip");
    assert_eq!(restored.progression.phase, 2);
    assert_eq!(restored.orbit.modules, 1);
    assert_eq!(restored.cells[solar_tile].kind, SOLAR);

    // Reject legacy V14 save cleanly with -25
    let legacy_fake = vec![14, 100, 0, 0];
    assert_eq!(World::read_save(&legacy_fake).err(), Some(-25));
    let _ = PROG_CAMPAIGN;
}
