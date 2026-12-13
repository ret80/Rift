/**
 * selftest — быстрые проверки инвариантов симулятора без игрового прогона.
 *
 * Запуск: `npm run sim:selftest`. Проверки растут по шагам плана:
 * RNG (шаг 1), потоки и счётчики, детерминизм мира (шаг 5+).
 * Любая упавшая проверка даёт ненулевой код выхода.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { GameWorld } from "../game/core/GameWorld";
import { AFFIXES } from "../game/balance/affixes";
import {
  EnemyKind,
  ZONE_STORM_DAMAGE_MAX,
  ZONE_STORM_BAND,
  ZONE_STORM_DAMAGE_PER_SEC,
  ZONE_STORM_MIN_WAVE,
  ZONE_STORM_TIERS,
  ZONE_STORM_TIER_DAMAGE,
  enemyDefFor,
  zoneStormDamagePerSec,
} from "../game/balance";
import { AgentControls, emptyPlayerIntent, type PlayerControls } from "../game/core/PlayerControls";
import { SessionRecorder } from "../game/core/SessionRecorder";
import {
  parseSessionJsonl,
  recordToJsonl,
  SessionRecordError,
  type BehaviorSample,
  type SessionRecordV1,
} from "../game/core/SessionRecord";
import { extractProfile } from "../game/sim/BehaviorProfile";
import { CALIBRATION_DEFAULTS, calibrate } from "../game/sim/Calibrate";
import { profileDistance } from "../game/sim/ProfileDistance";
import { scenarioFromSession } from "../game/sim/SessionStore";
import { hashSnapshot, takeSnapshot } from "../game/sim/Snapshot";
import {
  RNG_STREAMS,
  createRandomSeed,
  createRngStream,
  createRngStreams,
  createSeedSet,
  deriveSeed,
  isSeedSet,
  type SeedSet,
} from "../game/core/rng";
import { FIXED_DT, MAX_CATCH_UP, SimulationClock } from "../game/core/SimulationClock";
import { PLAYER_AGENT_KINDS, ReplayAgent, createPlayerAgent } from "../game/sim/agents";
import { compareResults } from "../game/sim/Compare";
import { compareSnapshots, executeScenario } from "../game/sim/execute";
import { aggregateMetrics, type RunResult } from "../game/sim/RunResult";
import {
  WaveStateMachine,
  anchorCountFor,
  waveTypeFor,
} from "../game/waves/WaveStateMachine";
import {
  ScenarioError,
  parseScenario,
  scenarioHash,
  scenarioSeedSet,
  type Scenario,
} from "../game/sim/Scenario";
import { createHeadlessWorld, runHeadless, ticksForSeconds } from "./runner";
import { WeaponManager } from "../game/weapons/WeaponManager";
import { createWeaponRegistry } from "../game/weapons/WeaponRegistry";
import { WEAPON_CATALOG, WEAPON_IDS } from "../game/weapons/WeaponCatalog";
import {
  applyUpgrades,
  defaultUpgrades,
  startingWeaponLoadout,
  weaponCost,
  MAX_DRONE_SLOTS,
  MAX_WEAPON_SLOTS,
  UPGRADE_TIERS,
  WEAPON_STAT_MAX_LEVEL,
} from "../game/upgrades";
import { weaponEvolution } from "../game/weapons/Evolutions";
import { copyWeaponLoadout } from "../game/loadout/snapshots";
import { DOCTRINES, pickDoctrineOptions } from "../game/meta/doctrines";
import {
  LEGACY_ARTIFACTS,
  artifactChance,
  availableArtifacts,
  pickLegacyArtifact,
} from "../game/meta/legacy";
import { LegacySystem } from "../game/meta/LegacySystem";
import { UnlockSystem } from "../game/meta/UnlockSystem";
import { Targeting } from "../game/weapons/Targeting";
import { DRONE_ROLES, droneShotDamage } from "../game/drones/Drone";
import { ShieldSystem } from "../game/ecs/systems/ShieldSystem";
import { UpgradeSystem } from "../game/systems/UpgradeSystem";
import { mergeMetaBonuses, noMetaBonuses } from "../game/meta/types";
import {
  ASCENSION_MODIFIERS,
  MAX_THREAT_LEVEL,
  ascensionEffects,
  canAddModifier,
  isAscensionUnlocked,
  selectionCost,
  threatLevelOf,
} from "../game/meta/ascension";
import { WaveOrchestrator } from "../game/waves/WaveOrchestrator";
import { ZoneModel } from "../game/waves/ZoneModel";
import { ZoneStorm } from "../game/waves/ZoneStorm";
import {
  STORM_CURSE_DURATION,
  STORM_CURSE_IDS,
  StormCurseMeter,
  pickStormCurse,
} from "../game/waves/StormCurse";
import {
  arenaBoundaryRadius,
  arenaInnerRadius,
  arenaMetric,
  arenaModifierFor,
  createPortals,
  portalExit,
  shapeForModifier,
} from "../game/waves/ArenaShape";
import { ZONE_NOT_COLLAPSING, type ZoneData } from "../game/core/ZoneTypes";
import { DEFAULT_PARAMS } from "../game/balance/params/GameParams";
import { WaveFlowSystem } from "../game/ecs/systems/WaveFlowSystem";
import type { BulletSpawn } from "../game/ecs";

type CheckFn = () => void | Promise<void>;

interface Check {
  name: string;
  fn: CheckFn;
}

const checks: Check[] = [];

function check(name: string, fn: CheckFn): void {
  checks.push({ name, fn });
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function expectEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function sequence(rng: { next(): number }, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(rng.next());
  return out;
}

function sameSequence(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Прогнать мир на фиксированном шаге. */
function clockTicks(world: GameWorld, count: number): void {
  const clock = new SimulationClock();
  clock.runTicks(count, (dt) => world.tick(dt));
}

/**
 * Компактная сигнатура состояния мира.
 *
 * Временная замена канонического snapshot-хэша (шаг 8): ловит расхождения
 * позиций, HP, счёта и числа RNG-бросков.
 */
function stateSignature(world: GameWorld): string {
  const player = world.getPlayerPosition();
  const enemies = world.ecs
    .enemies()
    .map((e) => [e.marker.kind, round(e.position.x), round(e.position.y), round(e.life.remaining)])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || Number(a[1]) - Number(b[1]));
  const bullets = world.ecs.bullets().map((b) => [round(b.position.x), round(b.position.y)]);
  return JSON.stringify({
    tick: world.tickIndex,
    player: [round(player.x), round(player.y), round(player.vx), round(player.vy)],
    hp: round(world.playerSystem.getHp()),
    score: world.scoringSystem.score,
    wave: world.waveOrchestrator.wave,
    zone: round(world.waveOrchestrator.zoneState.radius),
    enemies,
    bullets,
    draws: world.rngDraws(),
  });
}

/** Число с 4 знаками: сигнатура не зависит от последнего бита float. */
function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Глубоко заморозить объект (мутация в strict mode бросит). */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/* ============================== RNG ============================== */

check("одинаковый seed → одинаковая последовательность 1000 чисел", () => {
  const a = sequence(createRngStream(12345), 1000);
  const b = sequence(createRngStream(12345), 1000);
  expect(sameSequence(a, b), "последовательности одного seed разошлись");
  for (const value of a) {
    expect(value >= 0 && value < 1, `значение вне [0,1): ${value}`);
  }
});

check("разные seed → разные последовательности", () => {
  const a = sequence(createRngStream(1), 100);
  const b = sequence(createRngStream(2), 100);
  expect(!sameSequence(a, b), "разные seed дали одинаковый ряд");
});

check("deriveSeed стабилен для известных значений", () => {
  expectEqual(deriveSeed(12345, "combat"), 241527836, "combat:12345");
  expectEqual(deriveSeed(12345, "spawn"), 2307763317, "spawn:12345");
  expectEqual(deriveSeed(12345, "drops"), 2353422408, "drops:12345");
  expectEqual(deriveSeed(12345, "fx"), 412099138, "fx:12345");
  expectEqual(deriveSeed(12345, "agent"), 1232222247, "agent:12345");
  expectEqual(deriveSeed(0, "spawn"), 139810562, "spawn:0");
});

check("потоки одного SeedSet не совпадают", () => {
  const seeds = createSeedSet(777);
  const seen = new Set<number>();
  for (const stream of RNG_STREAMS) {
    expect(!seen.has(seeds.streams[stream]), `поток ${stream} совпал с другим`);
    seen.add(seeds.streams[stream]);
  }
});

check("SeedSet сериализуется в JSON и обратно без потерь", () => {
  const seeds = createSeedSet(424242);
  const parsed = JSON.parse(JSON.stringify(seeds)) as SeedSet;
  expect(isSeedSet(parsed), "после JSON-круга объект не похож на SeedSet");
  expectEqual(parsed.master, seeds.master, "master");
  for (const stream of RNG_STREAMS) {
    expectEqual(parsed.streams[stream], seeds.streams[stream], `поток ${stream}`);
  }
});

check("int(max) всегда в [0, max)", () => {
  const rng = createRngStream(99);
  for (let i = 0; i < 500; i++) {
    const max = 1 + (i % 17);
    const value = rng.int(max);
    expect(Number.isInteger(value), `int вернул не целое: ${value}`);
    expect(value >= 0 && value < max, `int(${max}) = ${value} вне диапазона`);
  }
  expectEqual(rng.int(0), 0, "int(0)");
});

check("range(a,b) остаётся в [a,b)", () => {
  const rng = createRngStream(5);
  for (let i = 0; i < 200; i++) {
    const value = rng.range(-3, 4);
    expect(value >= -3 && value < 4, `range вышел за границы: ${value}`);
  }
});

check("потоки набора счётчиков независимы и считают броски", () => {
  const streams = createRngStreams(createSeedSet(12345));
  const combat1 = sequence(streams.rng("combat"), 3);
  expectEqual(streams.draws("combat"), 3, "счётчик combat");

  // Броски агента не должны сдвигать боевой поток: четвёртый бросок combat
  // обязан совпасть с четвёртым броском свежего потока.
  sequence(streams.rng("agent"), 50);
  const combat2 = sequence(streams.rng("combat"), 3);
  const reference = sequence(createRngStream(createSeedSet(12345).streams.combat), 4);
  expectEqual(combat2[0], reference[3], "поток combat сдвинулся");
  expectEqual(streams.draws("agent"), 50, "счётчик agent");
  expectEqual(streams.draws("spawn"), 0, "неиспользованный поток насчитал броски");
  expectEqual(combat1.length, 3, "длина первого среза");

  const counts = streams.drawCounts();
  expectEqual(counts.combat, 6, "счётчик combat после второго среза");

  streams.reset();
  expectEqual(streams.draws("combat"), 0, "счётчик не сбросился");
  const afterReset = sequence(streams.rng("combat"), 3);
  expect(
    sameSequence(afterReset, sequence(createRngStream(createSeedSet(12345).streams.combat), 3)),
    "после reset поток не начался заново",
  );
});

check("поток без общего состояния между экземплярами", () => {
  const seeds = createSeedSet(2026);
  const first = createRngStream(seeds.streams.combat);
  const second = createRngStream(seeds.streams.combat);
  for (let i = 0; i < 10; i++) expectEqual(first.next(), second.next(), `бросок ${i}`);
});

check("createRandomSeed возвращает 32-битное целое", () => {
  const seed = createRandomSeed();
  expect(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, `плохой seed: ${seed}`);
});

check("RNG-модуль не использует Math.random", async () => {
  // Статическая проверка текста модуля: геймплейный RNG не должен тянуть
  // глобальную случайность даже случайно.
  const fs = await import("node:fs/promises");
  const path = new URL("../game/core/rng.ts", import.meta.url);
  const source = await fs.readFile(path, "utf8");
  // Комментарии не считаются: важно, что вызовов нет в коде.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  expect(!code.includes("Math.random"), "rng.ts содержит Math.random");
});

/* ============================== Simulation clock ============================== */

check("SimulationClock: 1/30 делает два тика, 1/144 — один с накоплением", () => {
  const clock = new SimulationClock();
  let ticks = 0;
  const step = () => {
    ticks++;
  };
  expectEqual(clock.advance(1 / 30, step), 2, "1/30 → 2 тика");
  expectEqual(ticks, 2, "шагов за 1/30");

  // 144 Гц медленнее тика: мир накапливает время и тикает раз в ~2.4 кадра.
  const slow = new SimulationClock();
  expectEqual(slow.advance(1 / 144, step), 0, "1-й 1/144 → 0 тиков");
  expectEqual(slow.advance(1 / 144, step), 0, "2-й 1/144 → 0 тиков");
  expectEqual(slow.advance(1 / 144, step), 1, "3-й 1/144 → 1 тик");
});

check("SimulationClock: разный realDt → одинаковое число тиков", () => {
  const count = (realDt: number, steps: number): number => {
    const clock = new SimulationClock();
    let ticks = 0;
    for (let i = 0; i < steps; i++) clock.advance(realDt, () => ticks++);
    return ticks;
  };
  const seconds = 2;
  const a = count(1 / 30, seconds * 30);
  const b = count(1 / 60, seconds * 60);
  const c = count(1 / 144, seconds * 144);
  expectEqual(a, b, "1/30 vs 1/60");
  expectEqual(b, c, "1/60 vs 1/144");
  expectEqual(b, 120, "2 секунды → 120 тиков");
});

check("SimulationClock: пауза не телепортирует мир (maxCatchUp)", () => {
  const clock = new SimulationClock();
  let ticks = 0;
  const made = clock.advance(10, () => ticks++);
  expectEqual(made, MAX_CATCH_UP, "догоняющих тиков не больше maxCatchUp");
  expectEqual(clock.pending, 0, "отставание сброшено");
});

/* ============================== World ============================== */

check("GameWorld создаётся и тикает в Node без DOM", () => {
  expect(typeof (globalThis as { window?: unknown }).window === "undefined", "в Node есть window");
  const world = createHeadlessWorld({ seed: 12345 });
  expectEqual(world.fsm.state, "active", "FSM должна быть active после startRun");
  let shots = 0;
  world.eventBus.subscribe("player_shot", () => shots++);
  clockTicks(world, 600);
  // Элиты могут убить агента до 600-го тика: смерть останавливает мир,
  // поэтому проверяем либо полный прогон, либо штатное завершение забега.
  expect(
    world.tickIndex === 600 || world.fsm.is("dying", "over"),
    `tickIndex=${world.tickIndex}, fsm=${world.fsm.state}`,
  );
  expect(world.ecs.enemies().length > 0, "враги не заспавнились");
  expect(shots > 0, "игрок не сделал ни одного выстрела");
});

check("Elite affixes: на 5-й волне гарантированная элита получает аффикс", () => {
  const world = createHeadlessWorld({ seed: 12345, startWave: 5 });
  try {
    world.spawnEnemy(EnemyKind.Drone, 0, 0, null);
    const enemy = world.ecs.enemies().find((e) => e.marker.kind === EnemyKind.Drone);
    expect(enemy !== undefined, "элита не заспавнилась");
    expect(enemy!.marker.affix !== null, "на 5-й волне нет гарантированной элиты");

    const affix = AFFIXES[enemy!.marker.affix!];
    const base = enemyDefFor(EnemyKind.Drone, 5);
    expect(
      Math.abs(enemy!.life.max - base.hp * affix.hpMult) < 1e-9,
      `HP элиты ${enemy!.life.max} вместо ${base.hp * affix.hpMult}`,
    );
    expect(
      Math.abs(enemy!.marker.speed - base.speed * affix.speedMult) < 1e-9,
      `speed элиты ${enemy!.marker.speed} вместо ${base.speed * affix.speedMult}`,
    );

    // Щит — отдельный слой над HP: даже смертельный удар сначала снимает его.
    const hpBefore = enemy!.life.remaining;
    enemy!.marker.shieldHp = enemy!.life.max;
    enemy!.marker.maxShieldHp = enemy!.life.max;
    world.ecs.damageEnemy(enemy!.marker.ecsId ?? "", 1);
    expectEqual(enemy!.life.remaining, hpBefore, "щит не поглотил урон");
    expect(enemy!.marker.shieldHp < enemy!.life.max, "щит не уменьшился");
  } finally {
    world.destroy();
  }
});

check("WaveStateMachine: objective-тип волны явный и стабильный", () => {
  expectEqual(waveTypeFor(3), "objective", "wave 3");
  expectEqual(waveTypeFor(6), "objective", "wave 6");
  expectEqual(waveTypeFor(10), "combat", "wave 10");
  expectEqual(anchorCountFor(3), 2, "anchors wave 3");
  expectEqual(anchorCountFor(6), 3, "anchors wave 6");
  expectEqual(anchorCountFor(4), 0, "anchors wave 4");

  const machine = new WaveStateMachine();
  machine.init(3, 30);
  expectEqual(machine.waveType, "objective", "init wave 3");
  machine.advance();
  expectEqual(machine.waveType, "combat", "advance wave 4");
  machine.reset(9);
  expectEqual(machine.waveType, "objective", "reset wave 9");
});

check("ZoneModel: сжатие рывками до −40 % радиуса и ожидание бури", () => {
  const model = new ZoneModel();
  model.setParams(DEFAULT_PARAMS);
  model.activate(0, 0, 6);
  const target = model.state.targetRadius;
  const collapse = DEFAULT_PARAMS.zone.collapse;

  const step = (seconds: number, stormBusy = false): void => {
    const ticks = Math.round(seconds / FIXED_DT);
    for (let i = 0; i < ticks; i++) {
      model.update(FIXED_DT, 1, DEFAULT_PARAMS.player.maxSpeed, stormBusy);
    }
  };

  // Расширение до радиуса волны и удержание.
  step(5);
  expectEqual(Math.round(model.state.radius), Math.round(target), "зона не доросла до радиуса волны");
  expectEqual(model.state.phase, "hold", "после расширения должна быть фаза hold");

  // Пока буря на кромке активна, рывок не начинается.
  step(collapse.delay + 1, true);
  expectEqual(model.state.dashRadius, 0, "рывок начался во время бури");
  expectEqual(Math.round(model.state.radius), Math.round(target), "арена сдвинулась до рывка");

  // Рывок: арена стоит, пунктир едет внутрь.
  step(FIXED_DT * 2);
  const dashStart = model.state.dashRadius;
  expect(dashStart > 0, "пунктирное кольцо не появилось");
  step(collapse.dashTime * 0.5);
  expectEqual(Math.round(model.state.radius), Math.round(target), "арена сжалась до схлопывания");
  expect(model.state.dashRadius < dashStart - 1, "пунктир не движется внутрь");

  // Пауза и резкое схлопывание арены до пунктира.
  step(collapse.dashTime + collapse.pauseTime + FIXED_DT * 2);
  const afterFirst = target * (1 - collapse.stepFraction);
  expect(
    Math.abs(model.state.radius - afterFirst) < 1,
    `после рывка радиус ${model.state.radius.toFixed(1)}, ожидали ${afterFirst.toFixed(1)}`,
  );
  expectEqual(model.state.dashRadius, 0, "пунктир не исчез после схлопывания");

  // Рывки повторяются, пока арена не потеряет 40 % радиуса волны.
  step((collapse.dashTime + collapse.pauseTime + collapse.cooldown) * 5);
  const floor = target * (1 - collapse.maxLoss);
  expect(
    Math.abs(model.state.radius - floor) < 1,
    `радиус ${model.state.radius.toFixed(1)}, дно сжатия ${floor.toFixed(1)}`,
  );
  expectEqual(model.state.dashRadius, 0, "сжатие не остановилось на дне");
});

check("Буря: урон растёт с номером волны и упирается в потолок", () => {
  expectEqual(
    zoneStormDamagePerSec(ZONE_STORM_MIN_WAVE),
    ZONE_STORM_DAMAGE_PER_SEC,
    "на первой волне бури урон базовый",
  );
  expectEqual(
    zoneStormDamagePerSec(ZONE_STORM_MIN_WAVE - 1),
    ZONE_STORM_DAMAGE_PER_SEC,
    "до бури урон не растёт",
  );
  expect(
    zoneStormDamagePerSec(8) > zoneStormDamagePerSec(5),
    "поздняя волна бьёт сильнее ранней",
  );
  expectEqual(zoneStormDamagePerSec(11), ZONE_STORM_DAMAGE_MAX, "потолок с 11-й волны");
  expectEqual(zoneStormDamagePerSec(40), ZONE_STORM_DAMAGE_MAX, "выше потолка урон не растёт");
});

check("Арена: модификаторы волн и геометрия форм", () => {
  expectEqual(arenaModifierFor(1), null, "волна 1 без модификатора");
  expectEqual(arenaModifierFor(3), null, "волна 3 без модификатора");
  for (const wave of [4, 8, 12, 16]) {
    expectEqual(arenaModifierFor(wave), null, `волна ${wave} — передышка`);
  }
  expectEqual(arenaModifierFor(9), arenaModifierFor(9), "модификатор повторяется по номеру волны");
  const waves = [5, 6, 7, 9, 10, 11, 13, 14, 15, 17, 18, 19];
  expect(waves.some((w) => arenaModifierFor(w) !== null), "модификаторы не появляются");

  const ellipse = shapeForModifier("ellipse");
  expect(
    Math.abs(arenaBoundaryRadius(ellipse, 0, 100) - 150) < 1e-6,
    "эллипс вытянут по горизонтали",
  );
  expect(
    Math.abs(arenaBoundaryRadius(ellipse, Math.PI / 2, 100) - 100) < 1e-6,
    "эллипс: вертикальная полуось равна радиусу",
  );
  expect(arenaMetric(ellipse, 140, 0, 100) < 1, "точка внутри эллипса");
  expect(
    arenaMetric(ellipse, 160, 0, 100) > 1 && arenaMetric(ellipse, 140, 0, 100) < 1,
    "эллипс: 160 снаружи, 140 внутри",
  );

  const square = shapeForModifier("square");
  expect(
    Math.abs(arenaBoundaryRadius(square, Math.PI / 4, 100) - Math.SQRT2 * 100) < 1e-6,
    "угол квадрата дальше стороны",
  );

  const ring = shapeForModifier("ring");
  expectEqual(arenaInnerRadius(ring, 100), 45, "внутренний радиус кольца");

  const portals = createPortals(0, 0, 100);
  const exit = portalExit(portals, portals.x1, portals.y1);
  expect(exit !== null, "портал не сработал");
  expect(
    exit !== null && Math.hypot(exit.x - portals.x2, exit.y - portals.y2) < 120,
    "выход портала рядом со вторым порталом",
  );
  expectEqual(portalExit(portals, 0, 0), null, "центр — не портал");
});

check("Проклятия бури: выбор, продление и снятие", () => {
  const meter = new StormCurseMeter();
  expectEqual(meter.current, null, "сразу проклятия нет");

  const options = { shieldOwned: true, weapons: 3 };
  const id = pickStormCurse(5, 0, options);
  expect(STORM_CURSE_IDS.includes(id), "выбор вне пула проклятий");
  expectEqual(pickStormCurse(5, 0, options), id, "выбор воспроизводится по волне и удару");

  // Бессмысленные проклятия не выбираются.
  for (let strike = 0; strike < 40; strike++) {
    expect(
      pickStormCurse(7, strike, { shieldOwned: false, weapons: 3 }) !== "no_shield",
      "без щита «Отказ щита» не выбирается",
    );
    expect(
      pickStormCurse(7, strike, { shieldOwned: true, weapons: 1 }) !== "no_weapon",
      "с одним орудием «Отказ оружия» не выбирается",
    );
  }

  expectEqual(meter.hit(5, 0, options), true, "первый удар вешает проклятие");
  expectEqual(meter.hit(5, 1, options), false, "повторный удар только продлевает");
  expectEqual(meter.timeLeft, STORM_CURSE_DURATION, "длительность продлена");
  expectEqual(meter.update(STORM_CURSE_DURATION / 2), false, "проклятие ещё живо");
  expectEqual(meter.update(STORM_CURSE_DURATION), true, "проклятие истекло");
  expectEqual(meter.current, null, "после истечения проклятия нет");

  meter.hit(9, 0, options);
  meter.clear();
  expectEqual(meter.current, null, "clear снимает проклятие");
});

check("Фрегат: только лазер, пушки нет, но купить можно", () => {
  const world = createHeadlessWorld({
    seed: 3,
    runSeed: { shipId: "frigate" },
    agent: (rng) => createPlayerAgent("orbit", { radius: 200 }, rng),
  });
  try {
    expectEqual(world.upgradeSystem.loadout.laser.owned, true, "лазер выдан на старте");
    expectEqual(world.upgradeSystem.loadout.cannon.owned, false, "пушки нет на старте фрегата");
    expectEqual(world.weaponManager.getInstanceCount("cannon"), 0, "у фрегата ноль стволов пушки");
    // Строка HUD «ОРУДИЯ»: лазер занимает один слот.
    expectEqual(world.upgradeSystem.getUsedWeaponSlots(), 1, "у фрегата один занятый слот оружия");
    const slots = world.weaponManager.getSlots().map((slot) => slot.kind);
    expect(slots.includes("laser"), "лазера нет в слотах");
    expect(!slots.includes("cannon"), "пушка не должна быть в слотах фрегата");

    // Огонь: за несколько секунд пушка не выпускает ни одной пули.
    clockTicks(world, ticksForSeconds(5));
    expectEqual(world.buildWorld().bullets.length, 0, "пушка фрегата не должна стрелять");

    // Покупка в мастерской: без свободного слота пушка не встанет,
    // а после линии «Орудия» — купится и займёт второй слот.
    // Цена пушки — как у любого оружия: 420 деталей (не 0).
    expectEqual(weaponCost(), 420, "цена любого оружия");
    world.upgradeSystem.partsWallet.setInfinite(false);
    world.upgradeSystem.setUnlockedWeapons(null);
    world.upgradeSystem.purchaseNoCost("guns");
    expect(!world.upgradeSystem.purchaseWeapon("cannon"), "пушка куплена без деталей");
    world.upgradeSystem.partsWallet.set(weaponCost() - 1);
    expect(!world.upgradeSystem.purchaseWeapon("cannon"), "пушка куплена дешевле цены");
    world.upgradeSystem.partsWallet.add(1);
    expect(world.upgradeSystem.purchaseWeapon("cannon"), "пушка не куплена фрегатом в мастерской");
    expectEqual(world.upgradeSystem.getParts(), 0, "пушка списала не всю цену");
    expectEqual(world.upgradeSystem.getUsedWeaponSlots(), 2, "пушка заняла второй слот фрегата");
    expectEqual(world.upgradeSystem.loadout.cannon.owned, true, "купленная пушка у фрегата есть");

    // Купленная пушка не снимается сменой корабля и не теряется
    // в тестовом профиле: profile сохраняет loadout как есть.
    world.upgradeSystem.setShip("vanguard");
    expectEqual(world.upgradeSystem.loadout.cannon.owned, true, "пушка снята сменой корабля");
    world.upgradeSystem.setShip("frigate");
    expectEqual(world.upgradeSystem.loadout.cannon.owned, true, "купленная пушка снята при возврате на фрегат");
    const profile = world.upgradeSystem.captureProfile();
    world.upgradeSystem.applyProfile(profile);
    expectEqual(profile.shipId, "frigate", "profile не сохранил фрегат");
    expectEqual(world.upgradeSystem.loadout.cannon.owned, true, "пушка потеряна в test profile");
    expectEqual(world.upgradeSystem.loadout.laser.owned, true, "лазер потерян в test profile");

    // Явный seed с купленной пушкой тоже не теряет её на старте фрегата.
    const seeded = UpgradeSystem.create();
    const seedLoadout = copyWeaponLoadout(world.upgradeSystem.loadout);
    seeded.resetRun({ shipId: "frigate", weaponLoadout: seedLoadout });
    expectEqual(seeded.loadout.cannon.owned, true, "пушка из явного seed снята на старте фрегата");
    expectEqual(seeded.loadout.laser.owned, true, "лазер из seed потерян");
    seeded.setShip("vanguard");
    seeded.setShip("frigate");
    expectEqual(seeded.loadout.cannon.owned, true, "пушка из seed пропала при смене корабля");
  } finally {
    world.destroy();
  }
});

check("Смена корабля: свежий набор и купленная пушка", () => {
  // Свежий базовый набор: фрегат показывает только лазер.
  const fresh = UpgradeSystem.create();
  expectEqual(fresh.loadout.cannon.owned, true, "базовый набор без пушки");
  fresh.setShip("frigate");
  expectEqual(fresh.loadout.laser.owned, true, "лазер не выдан фрегату при смене");
  expectEqual(fresh.loadout.cannon.owned, false, "пушка осталась у свежего фрегата");
  expectEqual(fresh.getUsedWeaponSlots(), 1, "свежий фрегат должен иметь один слот");
  // Назад на авангард свежий набор снова показывает пушку.
  fresh.setShip("vanguard");
  expectEqual(fresh.loadout.cannon.owned, true, "пушка не возвращена авангарду");

  // Купленная пушка смену корабля переживает.
  const bought = UpgradeSystem.create();
  bought.setShip("frigate");
  expectEqual(bought.loadout.cannon.owned, false, "свежий фрегат стартовал с пушкой");
  bought.setUnlockedWeapons(null);
  bought.purchaseNoCost("guns");
  bought.partsWallet.add(weaponCost());
  expect(bought.purchaseWeapon("cannon"), "пушка не куплена фрегатом");
  bought.setShip("vanguard");
  bought.setShip("frigate");
  expectEqual(bought.loadout.cannon.owned, true, "купленная пушка пропала при смене корабля");
  expectEqual(bought.loadout.laser.owned, true, "лазер пропал при смене корабля");
});

check("Создание корабля: авангард с пушкой, фрегат с лазером", () => {
  const vanguard = UpgradeSystem.create();
  const v = startingWeaponLoadout(vanguard.ship);
  expectEqual(v.cannon.owned, true, "первый корабль создаётся с пушкой");
  expectEqual(v.laser.owned, false, "у первого корабля нет лазера на старте");
  const frigate = UpgradeSystem.create();
  frigate.setShip("frigate");
  const f = startingWeaponLoadout(frigate.ship);
  expectEqual(f.laser.owned, true, "второй корабль создаётся с лазером");
  expectEqual(f.cannon.owned, false, "у второго корабля нет пушки на старте");
});

check("Авангард: пушка на старте стреляет", () => {
  const world = createHeadlessWorld({
    seed: 3,
    runSeed: { shipId: "vanguard" },
    agent: (rng) => createPlayerAgent("orbit", { radius: 200 }, rng),
  });
  try {
    expectEqual(world.upgradeSystem.loadout.cannon.owned, true, "пушка выдана на старте");
    expect(world.weaponManager.getInstanceCount("cannon") > 0, "у «Авангарда» есть ствол пушки");
    clockTicks(world, ticksForSeconds(5));
    expect(world.buildWorld().bullets.length > 0, "пушка «Авангарда» не стреляет");

    // Строка HUD «ОРУДИЯ» считает занятые слоты, а не стволы пушки.
    expectEqual(world.upgradeSystem.getUsedWeaponSlots(), 1, "у «Авангарда» один занятый слот оружия");
    world.upgradeSystem.partsWallet.setInfinite(true);
    world.upgradeSystem.setUnlockedWeapons(null);
    world.upgradeSystem.purchaseNoCost("guns");
    expect(world.upgradeSystem.purchaseWeapon("missile"), "ракета не куплена во второй слот");
    expectEqual(world.upgradeSystem.getUsedWeaponSlots(), 2, "второе оружие занимает второй слот");
  } finally {
    world.destroy();
  }
});

check("Буря: полоса делится на уровни, ближе к центру слабее", () => {
  const radius = 600;
  const zone: ZoneData = {
    active: true, x: 0, y: 0,
    radius, targetRadius: radius,
    alpha: 1, collapseT: ZONE_NOT_COLLAPSING, dashRadius: 0, snapFlash: 0,
    phase: "hold",
  };
  // Игрок стоит на луче 0°: удар попадает, когда сектор проходит мимо.
  // Обе бури эволюционируют одинаково, поэтому разница — только в радиусе.
  const edge = new ZoneStorm();
  const deep = new ZoneStorm();
  let edgeDamage = 0;
  let deepDamage = 0;
  const ticks = Math.round(60 / FIXED_DT);
  for (let i = 0; i < ticks; i++) {
    edge.update(FIXED_DT, zone, { x: radius * 0.98, y: 0 }, 100, 6, {
      hitPlayerShielded: (amount) => { edgeDamage += amount; },
    });
    deep.update(FIXED_DT, zone, { x: radius * 0.66, y: 0 }, 100, 6, {
      hitPlayerShielded: (amount) => { deepDamage += amount; },
    });
  }
  const innermost = ZONE_STORM_TIER_DAMAGE[ZONE_STORM_TIERS - 1] ?? 1;
  expect(edgeDamage > 0, "у края урон не нанесён");
  expect(
    Math.abs(deepDamage / edgeDamage - innermost) < 0.05,
    `внутренняя полоса должна давать ${innermost} урона края: ${(deepDamage / edgeDamage).toFixed(2)}`,
  );

  // Полосы вплотную покрывают всю ширину угрозы, от края к центру.
  const bands = edge.state.bands;
  expectEqual(bands[0]?.to, 1, "внешняя полоса доходит до края зоны");
  expect(
    Math.abs((bands[bands.length - 1]?.from ?? 0) - (1 - ZONE_STORM_BAND)) < 1e-9,
    "внутренняя полоса доходит до внутреннего края полосы угрозы",
  );
  for (let i = 1; i < bands.length; i++) {
    expect(bands[i]?.to === bands[i - 1]?.from, "полосы идут вплотную");
    expect(bands[i]!.mult < bands[i - 1]!.mult, "ближе к центру слабее");
  }
});

check("ZoneStorm: работает после сжатия и молчит во время рывка", () => {
  const zone: ZoneData = {
    active: true, x: 0, y: 0,
    // Арена уже потеряла 40 % радиуса — буря всё равно должна появляться.
    radius: 284, targetRadius: 473,
    alpha: 1, collapseT: ZONE_NOT_COLLAPSING, dashRadius: 0, snapFlash: 0,
    phase: "hold",
  };
  const storm = new ZoneStorm();
  const hooks = { hitPlayerShielded: () => {} };
  const ticks = Math.round(15 / FIXED_DT);

  let visibleAfterCollapse = false;
  for (let i = 0; i < ticks; i++) {
    storm.update(FIXED_DT, zone, { x: 0, y: 0 }, 100, 6, hooks);
    if (storm.state.active) visibleAfterCollapse = true;
  }
  expect(visibleAfterCollapse, "после сжатия буря не появляется");

  zone.phase = "collapse";
  zone.collapseT = 1;
  let visibleDuringDash = false;
  for (let i = 0; i < ticks; i++) {
    storm.update(FIXED_DT, zone, { x: 0, y: 0 }, 100, 6, hooks);
    if (storm.state.active) visibleDuringDash = true;
  }
  expect(!visibleDuringDash, "во время рывка буря не должна появляться");
});

check("GameWorld: якоря появляются после активации зоны и остаются внутри неё", () => {
  const objective = createHeadlessWorld({ seed: 1, startWave: 3 });
  const combat = createHeadlessWorld({ seed: 1, startWave: 4 });
  try {
    expectEqual(objective.waveOrchestrator.waveType, "objective", "wave 3 type");
    // До активации зоны у арены нет радиуса — якоря ставить некуда.
    expectEqual(objective.anchorSystem.getAnchors().length, 0, "до активации зоны якорей нет");
    for (let i = 0; i < 10; i++) objective.tick(FIXED_DT);
    expectEqual(objective.anchorSystem.getAnchors().length, 2, "wave 3 anchors");
    const zone = objective.waveOrchestrator.zoneState;
    for (const anchor of objective.anchorSystem.getAnchors()) {
      const dist = Math.hypot(anchor.x - zone.x, anchor.y - zone.y);
      expect(dist <= zone.radius, `якорь вне зоны: ${dist.toFixed(1)} > ${zone.radius.toFixed(1)}`);
    }
    // Живой якорь держит разлом открытым и выпускает подкрепления.
    for (let i = 0; i < 300; i++) objective.tick(FIXED_DT);
    const spawned = objective.anchorSystem.getAnchors().reduce((sum, a) => sum + a.spawned, 0);
    expect(spawned > 0, "разлом не выпустил подкреплений");
    expectEqual(combat.waveOrchestrator.waveType, "combat", "wave 4 type");
    expectEqual(combat.anchorSystem.getAnchors().length, 0, "wave 4 anchors");
  } finally {
    objective.destroy();
    combat.destroy();
  }
});

check("WaveFlowSystem: objective-волна закрывается по последнему якорю", () => {
  // Регрессия: зачистка проверялась только по enemy_killed, поэтому волна
  // залипала, если игрок убивал всех врагов раньше якорей.
  const orchestrator = new WaveOrchestrator({
    hooks: {
      onBanner: () => {},
      onToast: () => {},
      hitPlayerRaw: () => {},
      hitPlayerShielded: () => {},
      shakeScreen: () => {},
      onWaveAdvanced: () => {},
    },
    playerMaxSpeed: 300,
    getPlayerMaxHp: () => 100,
  });
  orchestrator.initWave(0, 0, 3, 10, "objective");

  let anchorsDestroyed = false;
  const flow = new WaveFlowSystem({
    orchestrator,
    scoringSystem: { addRunTime: () => {}, killedWave: 10 },
    spawnSystem: { allocated: 10 },
    upgradeSystem: { getApplied: () => 1 as never },
    countdownSystem: { isCountdownActive: () => false },
    getEnemyList: () => [],
    getPlayerPosition: () => ({ x: 0, y: 0 }),
    anchorSystem: {
      hasAnchors: () => true,
      allDestroyed: () => anchorsDestroyed,
    },
  });

  flow.updateZoneAndWaves(FIXED_DT);
  expectEqual(orchestrator.waveState, "active", "волна ждёт якоря");

  anchorsDestroyed = true;
  flow.updateZoneAndWaves(FIXED_DT);
  expectEqual(orchestrator.waveState, "cleared", "волна закрылась по якорям");
});

check("GameWorld.tick требует FIXED_DT", () => {
  const world = createHeadlessWorld({ seed: 1 });
  let threw = false;
  try {
    world.tick(1 / 120);
  } catch {
    threw = true;
  }
  expect(threw, "tick с переменным dt не должен проходить");
});

check("GameWorld использует переданный PlayerControls (custom и planck)", () => {
  // Регрессия шага 9: браузер не передал HumanControls в мир, и мир жил
  // с пустым AgentControls — игрок переставал реагировать на клавиши.
  // Симуляция играет на custom, браузер — на planck, поэтому проверяем оба.
  for (const physics of ["custom", "planck"] as const) {
    const axis = { x: 1, y: 0 };
    let abilityCalls = 0;
    const controls: PlayerControls = {
      axis,
      aimAngle: 0,
      firing: true,
      altFiring: false,
      consumeAbility() {
        abilityCalls++;
        return false;
      },
      shieldHeld: false,
      consumeBoost() {
        return false;
      },
    };

    const driven = createHeadlessWorld({ seed: 90210, controls, physics });
    const idle = createHeadlessWorld({ seed: 90210, physics });
    expect(driven.controls === controls, `${physics}: мир подставил собственный порт`);

    let shots = 0;
    driven.eventBus.subscribe("player_shot", () => shots++);

    const ticks = 120;
    clockTicks(driven, ticks);
    clockTicks(idle, ticks);

    const moved = Math.hypot(
      driven.getPlayerPosition().x - idle.getPlayerPosition().x,
      driven.getPlayerPosition().y - idle.getPlayerPosition().y,
    );
    expect(moved > 1, `${physics}: ось из порта не дошла до игрока (${moved.toFixed(3)})`);
    expectEqual(abilityCalls, ticks, `${physics}: AbilitySystem не опрашивает порт`);
    expect(shots > 0, `${physics}: firing из порта не дошёл до оружия`);
  }
});

check("10 прогонов с одним seed → одинаковое состояние на каждом 60-м тике", () => {
  const signatures: string[][] = [];
  for (let run = 0; run < 10; run++) {
    const world = createHeadlessWorld({ seed: 424242 });
    const marks: string[] = [];
    for (let tick = 1; tick <= 1800; tick++) {
      world.tick(FIXED_DT);
      if (tick % 60 === 0) marks.push(stateSignature(world));
    }
    signatures.push(marks);
  }
  for (let run = 1; run < signatures.length; run++) {
    for (let i = 0; i < signatures[0].length; i++) {
      expectEqual(
        signatures[run][i],
        signatures[0][i],
        `run ${run}: расхождение на тике ${(i + 1) * 60}`,
      );
    }
  }
});

check("разные seed → разные траектории", () => {
  const a = createHeadlessWorld({ seed: 1 });
  const b = createHeadlessWorld({ seed: 2 });
  clockTicks(a, 600);
  clockTicks(b, 600);
  expect(stateSignature(a) !== stateSignature(b), "два seed дали одинаковое состояние");
});

check("повторный startRun на том же мире воспроизводим", () => {
  const world = createHeadlessWorld({ seed: 777 });
  clockTicks(world, 300);
  const first = stateSignature(world);
  world.startRun();
  clockTicks(world, 300);
  const second = stateSignature(world);
  expectEqual(second, first, "второй забег отличается от первого");
});

check("GameWorld.ts не содержит DOM-вызовов", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../game/core/GameWorld.ts", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  for (const forbidden of ["window", "document", "requestAnimationFrame", "performance.now"]) {
    expect(!code.includes(forbidden), `GameWorld.ts содержит ${forbidden}`);
  }
});

/* ============================== Player agents ============================== */

check("OrbitAgent держит радиус и не вылетает из зоны 30 с", () => {
  let damage = 0;
  const world = createHeadlessWorld({
    seed: 12345,
    agent: (rng) => createPlayerAgent("orbit", { radius: 300, direction: 1 }, rng),
  });
  world.eventBus.subscribe("player_damaged", (event) => {
    damage += event.payload.dmg;
  });

  const ticks = ticksForSeconds(30);
  let activeTicks = 0;
  let outsideTicks = 0;
  let radiusSum = 0;
  for (let i = 0; i < ticks; i++) {
    world.tick(FIXED_DT);
    const p = world.getPlayerPosition();
    const zone = world.waveOrchestrator.zoneState;
    if (!zone.active || zone.radius < 80) continue;
    activeTicks++;
    const dist = Math.hypot(p.x - zone.x, p.y - zone.y);
    radiusSum += dist;
    if (dist > zone.radius) outsideTicks++;
  }

  expect(activeTicks > 0, "зона ни разу не активировалась");
  expect(
    outsideTicks / activeTicks < 0.05,
    `орбита выходила за зону ${outsideTicks}/${activeTicks} тиков`,
  );
  const avgRadius = radiusSum / activeTicks;
  expect(Math.abs(avgRadius - 300) < 120, `средний радиус ${avgRadius.toFixed(0)} далёк от 300`);
  expect(damage >= 0, "урон не может быть отрицательным");
});

check("EvadeAgent получает меньше урона, чем RandomAgent (5 seed)", () => {
  const measure = (kind: "evade" | "random", seed: number): number => {
    let damage = 0;
    const world = createHeadlessWorld({
      seed,
      agent: (rng) => createPlayerAgent(kind, { radius: 300 }, rng),
      waveComposition: { fighter: 3 },
    });
    world.eventBus.subscribe("player_damaged", (event) => {
      damage += event.payload.dmg;
    });
    clockTicks(world, ticksForSeconds(30));
    return damage;
  };

  let evade = 0;
  let random = 0;
  for (let seed = 1; seed <= 5; seed++) {
    evade += measure("evade", seed);
    random += measure("random", seed);
  }
  expect(evade < random, `уклонение не помогает: evade ${evade}, random ${random}`);
});

check("RandomAgent воспроизводим при одном seed", () => {
  const trace = (): string => {
    const world = createHeadlessWorld({
      seed: 99,
      agent: (rng) => createPlayerAgent("random", { radius: 300 }, rng),
    });
    clockTicks(world, 600);
    return stateSignature(world);
  };
  expectEqual(trace(), trace(), "решения агента невоспроизводимы");
});

check("агенты не мутируют PlayerView", () => {
  const view = deepFreeze({
    time: 0,
    player: { x: 0, y: 0, vx: 10, vy: 0, hp: 100, maxHp: 100 },
    enemies: [{ x: 200, y: 0, vx: -20, vy: 0, kind: "fighter", hp: 30 }],
    enemyBullets: [{ x: 100, y: 0, vx: -600, vy: 0 }],
    zone: { x: 0, y: 0, radius: 600, active: true },
  });

  for (const kind of PLAYER_AGENT_KINDS) {
    if (kind === "replay") continue;
    const agent = createPlayerAgent(kind, {}, createRngStream(7));
    const intent = agent.update(view, FIXED_DT);
    expect(Number.isFinite(intent.moveX), `${kind}: moveX не число`);
    expect(Number.isFinite(intent.moveY), `${kind}: moveY не число`);
  }
});

check("ReplayAgent воспроизводит записанные намерения", () => {
  const intents = [
    { moveX: 1, moveY: 0, aimAngle: 0.5, firing: true, ability: false },
    { moveX: 0, moveY: -1, aimAngle: null, firing: false, ability: true },
  ];
  const agent = new ReplayAgent(intents);
  const view = {
    time: 0,
    player: { x: 0, y: 0, vx: 0, vy: 0, hp: 1, maxHp: 1 },
    enemies: [],
    enemyBullets: [],
    zone: null,
  };
  expectEqual(agent.update(view, FIXED_DT).moveX, 1, "тик 0");
  expectEqual(agent.update(view, FIXED_DT).moveY, -1, "тик 1");
  expectEqual(agent.update(view, FIXED_DT).firing, false, "запись кончилась");
  agent.reset();
  expectEqual(agent.update(view, FIXED_DT).moveX, 1, "reset");
});

/* ============================== Scenario / metrics ============================== */

/** Маленький сценарий для проверок: тот же формат, что в scenarios/*.json. */
function smokeScenarioRaw(): Record<string, unknown> {
  return {
    name: "selftest-smoke",
    seed: { master: 12345 },
    tickRate: 60,
    duration: 10,
    physics: "custom",
    startWave: 1,
    viewport: { width: 1920, height: 1080 },
    player: { agent: "orbit", radius: 220, direction: 1, reactionTime: 0.15 },
  };
}

function smokeScenario(): Scenario {
  return parseScenario(smokeScenarioRaw());
}

check("Scenario: валидация перечисляет все проблемы", () => {
  let error: unknown = null;
  try {
    parseScenario({
      name: "bad",
      seed: { master: 1 },
      duration: -5,
      physics: "box2d",
      player: { agent: "turbo" },
    });
  } catch (caught) {
    error = caught;
  }
  expect(error instanceof ScenarioError, "ожидалась ScenarioError");
  expectEqual((error as ScenarioError).issues.length, 3, "число проблем в ошибке");
});

check("scenarioHash не зависит от порядка ключей", async () => {
  const straight = smokeScenario();
  const reversed = parseScenario(
    Object.fromEntries(Object.entries(smokeScenarioRaw()).reverse()) as Record<string, unknown>,
  );
  expectEqual(await scenarioHash(straight), await scenarioHash(reversed), "hash сценария");
});

check("executeScenario: один seed → одинаковые хэши снимков", () => {
  const scenario = smokeScenario();
  const first = executeScenario(scenario, { ticks: 600 });
  const second = executeScenario(scenario, { ticks: 600 });
  try {
    expectEqual(
      first.snapshotHashes.join(","),
      second.snapshotHashes.join(","),
      "хэши снимков двух прогонов",
    );
  } finally {
    first.dispose();
    second.dispose();
  }
});

check("MetricsSink считает выстрелы, попадания и урон", () => {
  const result = executeScenario(smokeScenario(), { ticks: 600 });
  try {
    const { shots, hits, damageDealt, survivalTime, rngDraws } = result.metrics;
    expect(shots > 0, "выстрелов не было");
    expect(hits > 0, "попаданий не было");
    expect(damageDealt > 0, "урон не посчитан");
    expect(Math.abs(survivalTime - 10) < 0.01, `survivalTime=${survivalTime}`);
    expect(rngDraws.combat > 0, "поток combat не расходовался");
    expect(rngDraws.agent > 0, "поток agent не расходовался");
  } finally {
    result.dispose();
  }
});

/* ============================== Compare ============================== */

/** Прогнать сценарий на наборе seed и собрать минимальный RunResult. */
function fakeRunResult(
  scenario: Scenario,
  masters: readonly number[],
  ticks: number,
  runtime = "node selftest",
): RunResult {
  const perSeed = masters.map((master) => {
    const result = executeScenario(scenario, {
      seedSet: scenarioSeedSet({ ...scenario, seed: { master } }),
      ticks,
    });
    try {
      return { seed: master, metrics: result.metrics, snapshotHashes: result.snapshotHashes };
    } finally {
      result.dispose();
    }
  });

  return {
    scenario: scenario.name,
    scenarioHash: `test:${scenario.name}`,
    gitSha: "selftest",
    runtime,
    physics: scenario.physics ?? "custom",
    tickRate: 60,
    duration: ticks / 60,
    ticks,
    seed: scenarioSeedSet(scenario),
    runs: perSeed.length,
    identical: true,
    firstDivergenceTick: null,
    metrics: perSeed[0].metrics,
    aggregate: aggregateMetrics(perSeed.map((entry) => entry.metrics)),
    snapshotHashes: perSeed[0].snapshotHashes,
    perSeed,
  };
}

check("aggregateMetrics: одинаковые прогоны → stddev = 0", () => {
  const result = executeScenario(smokeScenario(), { ticks: 300 });
  try {
    const aggregate = aggregateMetrics(Array.from({ length: 10 }, () => result.metrics));
    expect(aggregate.dps.stddev < 1e-12, `stddev dps = ${aggregate.dps.stddev}`);
    expect(aggregate.kills.stddev < 1e-12, `stddev kills = ${aggregate.kills.stddev}`);
  } finally {
    result.dispose();
  }
});

check("compare: одинаковые прогоны → нет регрессий и CI = [0, 0]", () => {
  const scenario = smokeScenario();
  const baseline = fakeRunResult(scenario, [1, 2, 3], 300);
  const current = fakeRunResult({ ...scenario }, [1, 2, 3], 300);
  const report = compareResults(baseline, current);
  expectEqual(report.regressions.length, 0, "регрессии");
  const dps = report.diffs.find((diff) => diff.metric === "dps")!;
  expectEqual(dps.ciLow, 0, "CI low");
  expectEqual(dps.ciHigh, 0, "CI high");
});

check("compare: больше fireRate → DPS растёт на большинстве seed", () => {
  // Волна выше стартовой и 20 с боя: на 1-й волне 24 врага умирают за
  // время прогона при любом темпе огня, и разница DPS схлопывается в ноль
  // не из-за баланса, а из-за нехватки целей.
  // Проклятия бури выключены: этот срез меряет темп огня, а случайное
  // отключение оружия в среде добавляет шум и перекрывает разницу.
  const base = parseScenario({ ...smokeScenarioRaw(), startWave: 10, stormCurses: false });
  const boosted = parseScenario({
    ...smokeScenarioRaw(),
    startWave: 10,
    stormCurses: false,
    upgrades: { fireRate: 3 },
  });
  // 8 seed, а не 4: любая правка ИИ меняет последовательность бросков
  // боевого потока, и на коротком окне в 20 с разница DPS по seed-ам стала
  // шумнее. Утверждение то же («побед больше, чем поражений»), но выборка
  // вдвое больше — проверка от этого строже, а не мягче.
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
  const baseline = fakeRunResult(base, seeds, 1200);
  const current = fakeRunResult(boosted, seeds, 1200);
  const report = compareResults(baseline, current);
  const dps = report.diffs.find((diff) => diff.metric === "dps")!;
  expect(dps.meanDelta > 0, `ΔDPS=${dps.meanDelta}`);
  expect(dps.wins > dps.losses, `win/loss = ${dps.wins}/${dps.losses}`);
  expect(dps.regression === false, "рост DPS не должен считаться регрессией");
});

check("compare: падение DPS на 10% → регрессия", () => {
  const scenario = smokeScenario();
  const baseline = fakeRunResult(scenario, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 300);
  const degraded = baseline.perSeed.map((entry) => ({
    ...entry,
    metrics: {
      ...entry.metrics,
      dps: entry.metrics.dps * 0.9,
      damageDealt: entry.metrics.damageDealt * 0.9,
    },
  }));
  const current = { ...baseline, perSeed: degraded, metrics: degraded[0].metrics };
  const report = compareResults(baseline, current);
  const dps = report.diffs.find((diff) => diff.metric === "dps")!;
  expect(dps.regression, `ΔDPS=${dps.meanDelta}, CI [${dps.ciLow}, ${dps.ciHigh}]`);
  expect(report.regressions.includes("dps"), `регрессии: ${report.regressions.join(", ")}`);
});

check("compare: другой runtime → предупреждение, а не bit-exact", () => {
  const scenario = smokeScenario();
  const baseline = fakeRunResult(scenario, [1, 2], 300, "node 20");
  const current = fakeRunResult(scenario, [1, 2], 300, "node 26");
  const report = compareResults(baseline, current);
  expect(
    report.warnings.some((warning) => warning.includes("Разные runtime")),
    "ожидалось предупреждение о runtime",
  );
});

/* ============================== Session records ============================== */

const FIXTURE_PATH = fileURLToPath(
  new URL("../game/sim/__fixtures__/session-600.jsonl", import.meta.url),
);

function readFixture(): SessionRecordV1 {
  return parseSessionJsonl(readFileSync(FIXTURE_PATH, "utf8"));
}

/** Ожидать `SessionRecordError` на испорченной записи. */
function expectRecordError(text: string, message: string): void {
  try {
    parseSessionJsonl(text);
  } catch (error) {
    expect(error instanceof SessionRecordError, `${message}: ${String(error)}`);
    return;
  }
  throw new Error(`${message}: ошибки не было`);
}

/** Строки JSONL фикстуры как объекты. */
function fixtureEvents(): Record<string, unknown>[] {
  return readFileSync(FIXTURE_PATH, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function eventsToJsonl(events: readonly Record<string, unknown>[]): string {
  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

check("SessionRecord: JSONL round-trip сохраняет запись", () => {
  const original = readFixture();
  const again = parseSessionJsonl(recordToJsonl(original));
  expectEqual(again.sessionId, original.sessionId, "sessionId");
  expectEqual(again.run.ticks, original.run.ticks, "ticks");
  expectEqual(again.intents.length, original.intents.length, "intents");
  expectEqual(again.samples.length, original.samples.length, "samples");
  expectEqual(
    again.checkpoints.map((cp) => `${cp.tick}:${cp.hash}`).join(","),
    original.checkpoints.map((cp) => `${cp.tick}:${cp.hash}`).join(","),
    "checkpoints",
  );
  expectEqual(
    JSON.stringify(again.meta.upgrades),
    JSON.stringify(original.meta.upgrades),
    "upgrades",
  );
});

check("SessionRecorder: onFinalize срабатывает один раз при stop", () => {
  let saved: SessionRecordV1 | null = null;
  const recorder = new SessionRecorder({
    gitSha: "test",
    sessionId: "selftest",
    onFinalize: (record) => {
      saved = record;
    },
  });
  recorder.arm();
  const world = createHeadlessWorld({
    seed: 1,
    recorder,
    agent: (rng) => createPlayerAgent("evade", {}, rng),
  });
  clockTicks(world, 10);
  recorder.stop(world, "user_stop");
  recorder.stop(world, "user_stop");
  world.destroy();

  expect(saved !== null, "onFinalize не вызван");
  expectEqual(saved!.run.ticks, 10, "тиков в записи");
  expectEqual(saved!.run.startTick, 0, "startTick armed-записи");
  expectEqual(saved!.run.replayable, true, "armed-запись должна быть replayable");
  expectEqual(saved!.end?.reason, "user_stop", "причина завершения");
});

check("SessionRecorder: partial-запись помечается replayable=false", () => {
  let saved: SessionRecordV1 | null = null;
  const recorder = new SessionRecorder({
    gitSha: "test",
    sessionId: "partial",
    onFinalize: (record) => {
      saved = record;
    },
  });
  const world = createHeadlessWorld({
    seed: 2,
    recorder,
    agent: (rng) => createPlayerAgent("evade", {}, rng),
  });
  clockTicks(world, 5);
  recorder.start(world);
  clockTicks(world, 5);
  recorder.stop(world, "user_stop");
  world.destroy();

  expect(saved !== null, "onFinalize не вызван");
  expectEqual(saved!.run.startTick, 5, "startTick partial-записи");
  expectEqual(saved!.run.replayable, false, "partial-запись не должна быть replayable");
});

check("SessionRecord: валидатор ловит мутации схемы", () => {
  const original = fixtureEvents();

  const unknownVersion = original.map((event) => ({ ...event }));
  unknownVersion[0].schemaVersion = 2;
  expectRecordError(eventsToJsonl(unknownVersion), "неизвестная schemaVersion");

  const brokenReplay = original.map((event) => ({ ...event }));
  const run = brokenReplay.find((event) => event.type === "run")!;
  run.startTick = 1;
  run.replayable = true;
  expectRecordError(eventsToJsonl(brokenReplay), "replayable при startTick>0");

  const missingChunk = original.filter(
    (event) => !(event.type === "intents" && event.fromTick === 0),
  );
  expectRecordError(eventsToJsonl(missingChunk), "пропуск чанка интентов");

  const decreasingSamples = original.map((event) => ({ ...event }));
  const samples = decreasingSamples.find((event) => event.type === "samples")!;
  const items = samples.items as BehaviorSample[];
  expect(items.length > 1, "в фикстуре должно быть больше одного сэмпла");
  const mutated = items.map((item, index) =>
    index === 1 ? { ...item, tick: -1 } : item,
  );
  samples.items = mutated;
  expectRecordError(eventsToJsonl(decreasingSamples), "убывающие сэмплы");

  const unknownEvent = [...original, { type: "mystery" }];
  expectRecordError(eventsToJsonl(unknownEvent), "неизвестный тип события");

  const noVersion = original.map((event) => ({ ...event }));
  delete noVersion[0].schemaVersion;
  expectRecordError(eventsToJsonl(noVersion), "нет schemaVersion");

  expectRecordError('{"type":"session",\n', "битый JSON");

  const wrongTicks = original.map((event) => ({ ...event }));
  const runEvent = wrongTicks.find((event) => event.type === "run")!;
  runEvent.ticks = Number(runEvent.ticks) + 1;
  expectRecordError(eventsToJsonl(wrongTicks), "ticks не совпадает с концами интентов");

  const shortIntents = original.map((event) => ({ ...event }));
  const lastChunk = [...shortIntents]
    .reverse()
    .find((event) => event.type === "intents")!;
  lastChunk.items = (lastChunk.items as unknown[]).slice(0, -1);
  expectRecordError(eventsToJsonl(shortIntents), "интентов меньше ticks");
});

check("SessionRecorder: запись не меняет мир", () => {
  // Миры создаются последовательно: id сущностей сбрасываются на каждом мире.
  const clean = createHeadlessWorld({
    seed: 777,
    agent: (rng) => createPlayerAgent("evade", {}, rng),
  });
  clockTicks(clean, 300);
  const cleanHash = hashSnapshot(takeSnapshot(clean));
  clean.destroy();

  const recorder = new SessionRecorder({ gitSha: "test", sessionId: "noop" });
  recorder.arm();
  const recorded = createHeadlessWorld({
    seed: 777,
    recorder,
    agent: (rng) => createPlayerAgent("evade", {}, rng),
  });
  clockTicks(recorded, 300);
  const recordedHash = hashSnapshot(takeSnapshot(recorded));
  recorded.destroy();

  expectEqual(recordedHash, cleanHash, "мир с записью и без");
});

check("BalanceOverrides: нейтральные множители не меняют прогон", () => {
  const plain = parseScenario(smokeScenarioRaw());
  const neutral = parseScenario({
    ...smokeScenarioRaw(),
    balance: { enemyHpMult: 1, enemyDamageMult: 1 },
  });
  const first = executeScenario(plain, { ticks: 300 });
  const second = executeScenario(neutral, { ticks: 300 });
  try {
    expectEqual(
      first.snapshotHashes.join(","),
      second.snapshotHashes.join(","),
      "хэши при balance=1.0",
    );
  } finally {
    first.dispose();
    second.dispose();
  }
});

/** Параметры врагов в первом тике, где они появились. */
interface EnemySpawnStats {
  hp: number[];
  contact: number[];
  bolt: number[];
}

function firstEnemyStats(mult: number): EnemySpawnStats {
  const empty: EnemySpawnStats = { hp: [], contact: [], bolt: [] };
  const world = runHeadless({
    seed: 12345,
    ticks: 300,
    balance: { enemyHpMult: mult, enemyDamageMult: mult },
    waveComposition: { drone: 1 },
    onTick: (current) => {
      if (empty.hp.length > 0) return;
      const enemies = current.ecs.enemies();
      if (enemies.length === 0) return;
      empty.hp = enemies.map((enemy) => enemy.life.max);
      empty.contact = enemies.map((enemy) => enemy.marker.contact);
      empty.bolt = enemies.map((enemy) => enemy.marker.boltDmg);
    },
  });
  world.destroy();
  return empty;
}

check("BalanceOverrides: множители повышают HP и урон врагов", () => {
  const base = firstEnemyStats(1);
  const boosted = firstEnemyStats(1.1);
  expect(base.hp.length > 0, "на первом тике волны не появилось врагов");
  expectEqual(boosted.hp.length, base.hp.length, "число врагов");
  for (let i = 0; i < base.hp.length; i++) {
    expect(
      Math.abs(boosted.hp[i] - base.hp[i] * 1.1) < 1e-9,
      `HP ${boosted.hp[i]} вместо ${base.hp[i] * 1.1}`,
    );
    expect(
      Math.abs(boosted.contact[i] - base.contact[i] * 1.1) < 1e-9,
      `contact ${boosted.contact[i]} вместо ${base.contact[i] * 1.1}`,
    );
    // Болт есть не у всех видов; сравниваем только непустые значения.
    if (base.bolt[i] > 0) {
      expect(
        Math.abs(boosted.bolt[i] - base.bolt[i] * 1.1) < 1e-9,
        `bolt ${boosted.bolt[i]} вместо ${base.bolt[i] * 1.1}`,
      );
    }
  }
});

/** Прогнать запись через ReplayAgent и вернуть снимки с балансом. */
function replayResult(record: SessionRecordV1, enemyHpMult = 1) {
  const base = scenarioFromSession(record, {
    balance: { enemyHpMult, enemyDamageMult: 1 },
  });
  const scenario: Scenario = {
    ...base,
    player: { agent: "replay", replay: record.intents },
  };
  return executeScenario(scenario, { ticks: record.run.ticks });
}

check("Replay: запись воспроизводится бит-в-бит при том же балансе", () => {
  const record = readFixture();
  const result = replayResult(record, 1);
  try {
    // `agent` — вход реплея, а не состояние мира: его счётчик не сравниваем.
    const divergence = compareSnapshots(
      record.checkpoints.map((checkpoint) => checkpoint.snapshot),
      result.snapshots,
      { ignoreStreams: ["agent"] },
    );
    expectEqual(divergence, null, `расхождение ${JSON.stringify(divergence)}`);
  } finally {
    result.dispose();
  }
});

check("Replay: enemyHpMult=1.1 расходится до 600-го тика", () => {
  const record = readFixture();
  const result = replayResult(record, 1.1);
  try {
    const divergence = compareSnapshots(
      record.checkpoints.map((checkpoint) => checkpoint.snapshot),
      result.snapshots,
      { ignoreStreams: ["agent"] },
    );
    expect(divergence !== null, "реплей с другим HP не разошёлся");
    expect(divergence!.tick <= 600, `первое расхождение на тике ${divergence!.tick}`);
  } finally {
    result.dispose();
  }
});

/* ============================== Профиль и калибровка ============================== */

/** Синтетические сэмплы с известными ставками и дистанцией. */
function syntheticSamples(count = 300): BehaviorSample[] {
  const samples: BehaviorSample[] = [];
  for (let tick = 0; tick < count; tick++) {
    samples.push({
      tick,
      player: { x: 960, y: 540, vx: 0, vy: 0, hp: 100 },
      nearestEnemy: { dx: 400, dy: 0, dist: 400 },
      threat: null,
      zone: { dist: 342, radius: 360, active: true },
      aimAngle: 0,
      firing: true,
      ability: tick % 30 === 0,
      axis: { x: 0.5, y: 0 },
    });
  }
  return samples;
}

check("BehaviorProfile: синтетические сэмплы дают ожидаемые ставки", () => {
  const profile = extractProfile(syntheticSamples(), "synthetic");
  expect(profile.manualAim, "manualAim должен быть true");
  expectEqual(profile.fireRatio.value, 1, "fireRatio");
  expect(Math.abs(profile.preferredRange.p50 - 400) < 1e-6, `range=${profile.preferredRange.p50}`);
  expect(profile.zoneEdgeRatio.value > 0.99, `zoneEdge=${profile.zoneEdgeRatio.value}`);
  expect(Math.abs(profile.moveIntensity.value - 0.5) < 0.01, `move=${profile.moveIntensity.value}`);
  expect(
    Math.abs(profile.abilityPerMinute.value - 120) < 1e-6,
    `ability=${profile.abilityPerMinute.value}`,
  );
});

check("Calibrate: детерминирован и уважает границы", () => {
  const profile = extractProfile(syntheticSamples(), "synthetic");
  const first = calibrate(profile);
  const second = calibrate(profile);
  expectEqual(JSON.stringify(first), JSON.stringify(second), "два вызова calibrate");
  expect(first.agent.params.fireRange >= 180 && first.agent.params.fireRange <= 900, "fireRange");
  expect(first.agent.params.aimJitter >= 0.005 && first.agent.params.aimJitter <= 0.25, "aimJitter");

  const noisier = calibrate({
    ...profile,
    aimError: { ...profile.aimError, p50: profile.aimError.p50 + 0.1 },
  });
  expect(
    noisier.agent.params.aimJitter > first.agent.params.aimJitter,
    "рост aimError не увеличил aimJitter",
  );

  const farther = calibrate({
    ...profile,
    preferredRange: { ...profile.preferredRange, p90: profile.preferredRange.p90 + 200 },
  });
  expect(
    farther.agent.params.fireRange > first.agent.params.fireRange,
    "рост preferredRange не увеличил fireRange",
  );

  const empty = calibrate(extractProfile([], "empty"));
  expectEqual(empty.agent.params.reactionTime, 0.15, "дефолт reactionTime на пустом профиле");
});

check("BehaviorProfile: детерминирован, без NaN, пустой — low", () => {
  const profile = extractProfile(syntheticSamples(), "synthetic");
  expectEqual(
    JSON.stringify(profile),
    JSON.stringify(extractProfile(syntheticSamples(), "synthetic")),
    "два извлечения профиля",
  );
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "number") {
      expect(Number.isFinite(value), `${path} = ${value}`);
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`);
    }
  };
  walk(profile, "profile");

  const empty = extractProfile([], "empty");
  expectEqual(empty.fireRatio.confidence, "low", "confidence пустого профиля");
  expect(empty.warnings.length > 0, "пустой профиль должен предупреждать");
});

check("ProfileDistance: идентичные профили → 0, разные → > 0", () => {
  const base = extractProfile(syntheticSamples(), "synthetic");
  const shifted = extractProfile(
    syntheticSamples().map((sample) => ({ ...sample, firing: false })),
    "synthetic",
  );
  expectEqual(profileDistance(base, base), 0, "расстояние до себя");
  expect(profileDistance(base, shifted) > 0.1, `расстояние=${profileDistance(base, shifted)}`);

  const reactionShift = {
    ...base,
    reactionTime: {
      ...base.reactionTime,
      p50: base.reactionTime.p50 + 0.2,
      p90: base.reactionTime.p90 + 0.2,
    },
  };
  expect(
    profileDistance(base, reactionShift) >= 0.15,
    `сдвиг reactionTime дал ${profileDistance(base, reactionShift)}`,
  );
});

check("EvadeAgent: явные дефолты не меняют поведение", () => {
  const raw = smokeScenarioRaw();
  const implicit = parseScenario({ ...raw, player: { agent: "evade" } });
  const explicit = parseScenario({
    ...raw,
    player: { agent: "evade", ...CALIBRATION_DEFAULTS },
  });
  const first = executeScenario(implicit, { ticks: 600 });
  const second = executeScenario(explicit, { ticks: 600 });
  try {
    expectEqual(
      first.snapshotHashes.join(","),
      second.snapshotHashes.join(","),
      "дефолты EvadeAgent",
    );
  } finally {
    first.dispose();
    second.dispose();
  }
});

check("Scenario: balance 1.0 не меняет хэш, 1.1 — меняет", async () => {
  const base = smokeScenario();
  const neutral = parseScenario({
    ...smokeScenarioRaw(),
    balance: { enemyHpMult: 1, enemyDamageMult: 1 },
  });
  const boosted = parseScenario({
    ...smokeScenarioRaw(),
    balance: { enemyHpMult: 1.1 },
  });
  expectEqual(await scenarioHash(base), await scenarioHash(neutral), "нейтральный баланс");
  expect(
    (await scenarioHash(base)) !== (await scenarioHash(boosted)),
    "хэш не изменился при enemyHpMult=1.1",
  );
});

check("Scenario: невалидные множители баланса отклоняются", () => {
  for (const bad of [0, Number.NaN, 5]) {
    let failed = false;
    try {
      parseScenario({ ...smokeScenarioRaw(), balance: { enemyHpMult: bad } });
    } catch (error) {
      failed = error instanceof ScenarioError;
    }
    expect(failed, `enemyHpMult=${bad} должен быть отклонён`);
  }
});

check("WeaponCatalog: реестр покрывает все виды оружия", () => {
  const registry = createWeaponRegistry();
  expectEqual(Object.keys(registry).length, WEAPON_IDS.length, "число видов оружия");
  for (const id of WEAPON_IDS) {
    expectEqual(registry[id].id, id, `оружие ${id}`);
    expectEqual(registry[id].meta.icon, WEAPON_CATALOG[id].icon, `иконка ${id}`);
  }
  expect(WEAPON_IDS.length >= 8, "в каталоге меньше 8 видов оружия");
});

check("Орудия: слоты упираются в потолок", () => {
  expectEqual(applyUpgrades(defaultUpgrades()).weaponSlots, 1, "стартовые слоты");
  expectEqual(
    applyUpgrades({ ...defaultUpgrades(), guns: UPGRADE_TIERS.guns.maxLevel }).weaponSlots,
    MAX_WEAPON_SLOTS,
    "слоты при максимуме орудий",
  );
  expectEqual(
    applyUpgrades({ ...defaultUpgrades(), drones: UPGRADE_TIERS.drones.maxLevel }).droneSlots,
    MAX_DRONE_SLOTS,
    "слоты дронов при максимуме",
  );
});

check("Слоты: доктрина не отнимает занятый слот посреди забега", () => {
  const system = UpgradeSystem.create();
  system.resetRun();
  system.addParts(1_000_000);
  const baseWeapon = system.getApplied("weaponSlots");
  const baseDrone = system.getApplied("droneSlots");
  system.setMetaBonuses(mergeMetaBonuses(noMetaBonuses(), { weaponSlots: 1, droneSlots: 1 }));
  expectEqual(system.getApplied("weaponSlots"), baseWeapon + 1, "слот от доктрины");
  // Занимаем все слоты, которые дала доктрина.
  for (const id of WEAPON_IDS) system.purchaseWeapon(id);
  system.purchaseDrone("scout");
  system.purchaseDrone("scout");
  const usedWeapons = system.getUsedWeaponSlots();
  const usedDrones = system.getDroneTotalCount();
  expectEqual(usedWeapons, baseWeapon + 1, "арсенал занял все слоты");
  expectEqual(usedDrones, baseDrone + 1, "ангар занял все слоты");
  // Новая доктрина без слотов заменяет старую — занятые места остаются.
  system.setMetaBonuses(noMetaBonuses());
  expectEqual(system.getApplied("weaponSlots"), usedWeapons, "слот оружия не пропал");
  expectEqual(system.getApplied("droneSlots"), usedDrones, "слот дрона не пропал");
  // Новый забег: пустой арсенал, базовые слоты.
  system.resetRun();
  expectEqual(system.getUsedWeaponSlots(), 1, "новый забег: только стартовое оружие");
  expectEqual(system.getApplied("weaponSlots"), baseWeapon, "новый забег: слоты базовые");
  expectEqual(system.getApplied("droneSlots"), baseDrone, "новый забег: слоты дронов базовые");
});

check("Эволюции: нужен максимум линий и цена в деталях", () => {
  const system = UpgradeSystem.create();
  system.resetRun();
  system.addParts(1_000_000);
  expectEqual(system.canEvolveWeapon("cannon"), false, "без максимума линий эволюция закрыта");

  for (const stat of ["reload", "damage", "accuracy", "crit"] as const) {
    for (let i = 0; i < WEAPON_STAT_MAX_LEVEL; i++) system.upgradeWeaponStat("cannon", stat);
  }
  expectEqual(system.canEvolveWeapon("cannon"), true, "все линии на максимуме");

  const evolution = weaponEvolution("cannon");
  expect(evolution !== null, "у пушки нет эволюции");
  const before = system.getParts();
  expectEqual(system.evolveWeapon("cannon"), true, "эволюция куплена");
  expectEqual(before - system.getParts(), evolution!.cost, "цена эволюции списана");
  expectEqual(system.isWeaponEvolved("cannon"), true, "флаг эволюции стоит");
  expectEqual(system.canEvolveWeapon("cannon"), false, "повторно нельзя");
  expectEqual(system.evolveWeapon("cannon"), false, "повторная покупка не проходит");
  expectEqual(system.canEvolveWeapon("missile"), false, "некупленное орудие не эволюционирует");

  // Снимок для UI и боя переносит флаг эволюции.
  expectEqual(copyWeaponLoadout(system.loadout).cannon?.evolved, true, "снимок сохраняет эволюцию");

  // Новый забег сбрасывает эволюцию вместе с арсеналом.
  system.resetRun();
  expectEqual(system.isWeaponEvolved("cannon"), false, "новый забег без эволюции");
});

check("Мета: доктрина и уровень угрозы меняют стартовые значения", () => {
  const baseHp = applyUpgrades(defaultUpgrades()).baseHp;
  const bulwark = DOCTRINES.find((doctrine) => doctrine.id === "bulwark");
  expect(bulwark !== undefined, "доктрина bulwark отсутствует");
  const tanky = applyUpgrades(
    defaultUpgrades(),
    mergeMetaBonuses(noMetaBonuses(), bulwark!.effect),
  );
  expectEqual(tanky.baseHp, Math.round(baseHp * 1.25), "корпус с доктриной");
  expect(tanky.speedMult < 1, "цена доктрины не применилась");

  const gunner = DOCTRINES.find((doctrine) => doctrine.id === "gunner");
  expect(gunner !== undefined, "доктрина gunner отсутствует");
  const armed = applyUpgrades(
    defaultUpgrades(),
    mergeMetaBonuses(noMetaBonuses(), gunner!.effect),
  );
  expectEqual(armed.weaponSlots, 2, "слот оружия от доктрины");

  // Асценсия: TL — сумма стоимостей модификаторов, награды — по диапазонам.
  expectEqual(threatLevelOf([]), 0, "TL без модификаторов");
  expectEqual(threatLevelOf(["angry"]), 1, "TL за «злых врагов»");
  expectEqual(
    selectionCost(ASCENSION_MODIFIERS.map((def) => def.id)),
    MAX_THREAT_LEVEL,
    "сумма всех модификаторов равна потолку",
  );
  expect(
    ASCENSION_MODIFIERS.every((def) => canAddModifier([], def.id)),
    "каждый модификатор влезает в пустой набор",
  );
  expectEqual(ascensionEffects(["angry"]).enemyHpMult, 1.1, "корпус от «злых врагов»");
  expectEqual(ascensionEffects(["angry"]).enemyDamageMult, 1.1, "урон от «злых врагов»");

  const tl5 = ["angry", "fast", "precise", "cramped", "stormy"] as const;
  expectEqual(threatLevelOf(tl5), 5, "TL набора из пяти модификаторов");
  expect(
    Math.abs(ascensionEffects(tl5).creditsMult - 1.5) < 1e-9,
    "кредиты на TL 5: +10% за уровень",
  );
  expectEqual(ascensionEffects(tl5).partsMult, 1, "детали не растут до TL 6");
  expect(
    Math.abs(ascensionEffects([...tl5, "collapse"]).partsMult - 1.05) < 1e-9,
    "детали на TL 6: +5%",
  );

  const hardcore = ascensionEffects(["hardcore"]);
  expectEqual(hardcore.healMult, 0, "хардкор без лечения");
  expect(
    Math.abs(hardcore.creditsMult - 3.9) < 1e-9,
    "хардкор: ×3 кредитов поверх TL-бонуса",
  );
  expectEqual(ascensionEffects(["bosses"]).bossInterval, 5, "боссы чаще: интервал 5");
  expectEqual(ascensionEffects([]).bossInterval, 10, "базовый интервал боссов");
  expectEqual(ascensionEffects(["blind_pickup"]).pickupMagnetMult, 0.5, "магнит подбора");
  expect(ascensionEffects(["affixes"]).extraAffixes, "новые аффиксы не открылись");

  expect(!isAscensionUnlocked(9), "Асценсия открывается не раньше 10-й волны");
  expect(isAscensionUnlocked(10), "Асценсия открыта после 10-й волны");

  // Награды TL 11–20: доктрины и артефакты открываются по угрозе.
  const lowPool = pickDoctrineOptions(null, createRngStream(9), 99, 10);
  expect(!lowPool.includes("absolute"), "доктрина TL 20 не предлагается на TL 10");
  expect(!lowPool.includes("siege"), "доктрина TL 11 не предлагается на TL 10");
  const midPool = pickDoctrineOptions(null, createRngStream(9), 99, 14);
  expect(midPool.includes("siege") && midPool.includes("ash"), "доктрины TL 11/14 не открылись");
  expect(!midPool.includes("predator"), "доктрина TL 17 открылась раньше времени");
  const highPool = pickDoctrineOptions(null, createRngStream(9), 99, 20);
  expect(highPool.includes("absolute"), "доктрина TL 20 не открылась на TL 20");

  const rollArtifacts = (threatLevel: number) => {
    const rng = createRngStream(31);
    const ids = new Set<string>();
    for (let i = 0; i < 400; i++) {
      const artifact = pickLegacyArtifact(rng, threatLevel);
      if (artifact) ids.add(artifact.id);
    }
    return ids;
  };
  expect(!rollArtifacts(10).has("rift_core"), "артефакт TL 12 выпал на TL 10");
  expect(!rollArtifacts(10).has("abyss_crown"), "артефакт TL 20 выпал на TL 10");
  expect(rollArtifacts(12).has("rift_core"), "артефакт TL 12 не выпадает на TL 12");
  expect(rollArtifacts(20).has("abyss_crown"), "артефакт TL 20 не выпадает на TL 20");
});

check("Наследие: артефакт выдаётся случайно и даёт бонус", () => {
  const plate = LEGACY_ARTIFACTS.find((artifact) => artifact.id === "hull_plate");
  expect(plate !== undefined, "артефакт hull_plate отсутствует");

  const bonuses = mergeMetaBonuses(noMetaBonuses(), plate!.effect);
  expectEqual(bonuses.hpMult, 1.15, "бонус артефакта");

  // Забег начинается без наследия: артефакт выдаёт первая зачищенная волна.
  const legacy = new LegacySystem();
  expectEqual(legacy.id, null, "забег начался с артефактом");
  legacy.award("hull_plate");
  expectEqual(legacy.id, "hull_plate", "выданный артефакт");
  expectEqual(legacy.bonuses().hpMult, 1.15, "бонус выданного артефакта");
  legacy.award("unknown");
  expectEqual(legacy.id, null, "выдан неизвестный артефакт");
  legacy.award("hull_plate");
  legacy.clear();
  expectEqual(legacy.id, null, "артефакт не забыт после забега");

  // Выбор идёт потоком мира: одинаковый seed — одинаковый артефакт.
  const first = pickLegacyArtifact(createRngStream(12345));
  const second = pickLegacyArtifact(createRngStream(12345));
  expect(first !== null, "артефакт не выдан");
  expectEqual(first!.id, second!.id, "выбор артефакта недетерминирован");
  expect(LEGACY_ARTIFACTS.includes(first!), "выдан артефакт вне списка");

  // Шансы нормированы внутри доступного пула, а редкость работает:
  // сильные выпадают реже. Артефакты Асценсии в пул TL 0 не входят.
  const basePool = availableArtifacts(0);
  const totalChance = basePool.reduce((sum, artifact) => sum + artifactChance(artifact), 0);
  expect(Math.abs(totalChance - 100) < 1e-6, `сумма шансов ${totalChance}`);

  const taken = { common: 0, rare: 0, epic: 0 };
  const stream = createRngStream(777);
  for (let i = 0; i < 4000; i++) {
    const picked = pickLegacyArtifact(stream);
    if (picked) taken[picked.rarity]++;
  }
  expect(taken.common > taken.rare, `обычные ${taken.common} ≤ редких ${taken.rare}`);
  expect(taken.rare > taken.epic, `редкие ${taken.rare} ≤ эпических ${taken.epic}`);
  expect(taken.epic > 0, "эпические не выпадают вовсе");
});

check("Дроны: роли меняют урон, дистанцию и бонус за фокус", () => {
  const striker = droneShotDamage("striker", 10, false);
  const scout = droneShotDamage("scout", 10, false);
  expect(striker > scout, "штурмовик не бьёт сильнее разведчика");
  for (const kind of ["scout", "striker", "sentry"] as const) {
    expect(
      droneShotDamage(kind, 10, true) > droneShotDamage(kind, 10, false),
      `${kind}: фокус не добавляет урон`,
    );
  }
  expect(
    DRONE_ROLES.sentry.orbitRadius < DRONE_ROLES.scout.orbitRadius,
    "часовой не держится ближе к кораблю",
  );
  expect(
    DRONE_ROLES.striker.standoff < DRONE_ROLES.scout.standoff,
    "штурмовик не подходит ближе разведчика",
  );
});

check("Дроны: одинаковые единицы делят орбиту поровну", () => {
  const world = createHeadlessWorld({ seed: 5 });
  world.upgradeSystem.partsWallet.setInfinite(true);
  world.upgradeSystem.purchaseNoCost("drones");
  world.upgradeSystem.purchaseNoCost("drones");
  for (let i = 0; i < 3; i++) world.upgradeSystem.purchaseDrone("scout");
  world.applyUpgrades(false);
  for (let i = 0; i < 60; i++) world.tick(FIXED_DT);

  const drones = world.ecs.allyDrones();
  expectEqual(drones.length, 3, "на орбите не три дрона");
  const angles = drones.map((d) => Math.atan2(d.position.y, d.position.x));
  const step = Math.PI * 2 / 3;
  for (let i = 0; i < angles.length; i++) {
    const next = angles[(i + 1) % angles.length]!;
    const diff = Math.abs(Math.atan2(Math.sin(next - angles[i]!), Math.cos(next - angles[i]!)));
    expect(Math.abs(diff - step) < 0.05, `шаг между дронами ${diff.toFixed(2)} вместо ${step.toFixed(2)}`);
  }
});

check("Дроны: возврат из боя летит, а не телепортируется", () => {
  const world = createHeadlessWorld({ seed: 5 });
  world.upgradeSystem.partsWallet.setInfinite(true);
  world.upgradeSystem.setUnlockedDrones(null);
  world.upgradeSystem.purchaseDrone("striker");
  world.applyUpgrades(false);
  world.setDroneOrder("assault");
  world.spawnEnemy(EnemyKind.Drone, 500, 300, null);
  for (let i = 0; i < 120; i++) world.tick(FIXED_DT);

  const drone = world.ecs.allyDrones()[0]!;
  const before = { x: drone.position.x, y: drone.position.y };
  for (const enemy of world.ecs.enemies()) {
    world.ecs.damageEnemy(enemy.marker.ecsId ?? "", 1e9);
  }

  let prev = before;
  let maxStep = 0;
  for (let i = 0; i < 30; i++) {
    world.tick(FIXED_DT);
    maxStep = Math.max(maxStep, Math.hypot(drone.position.x - prev.x, drone.position.y - prev.y));
    prev = { x: drone.position.x, y: drone.position.y };
  }
  // Скорость возврата 420 px/с при 60 тиках в секунду — не больше 7 px за тик.
  expect(maxStep <= 7.5, `дрон прыгнул на ${maxStep.toFixed(1)} px за тик`);
});

check("Лок: Tab берёт ближайшую к прицелу цель, орудие наводится на неё", () => {
  const world = createHeadlessWorld({ seed: 4242 });
  world.spawnEnemy(EnemyKind.Drone, 240, 0, null);
  world.spawnEnemy(EnemyKind.Drone, 0, 240, null);

  expect(world.lockedTargetId === null, "лок появился до нажатия Tab");
  world.cycleLock();
  const id = world.lockedTargetId;
  expect(id !== null, "лок не взялся при живых врагах");

  const target = world.ecs.enemies().find((e) => e.marker.ecsId === id);
  expect(target !== undefined, "цель лока потерялась до тика");
  const player = world.getPlayerSnapshot();
  const expected = Math.atan2(target!.position.y - player.y, target!.position.x - player.x);

  world.tick(FIXED_DT);
  const aim = world.weaponManager.getAimAngle();
  // Враги за тик успевают сдвинуться, поэтому сверяем направление с допуском.
  expect(
    aim !== null && Math.abs(Math.atan2(Math.sin(aim - expected), Math.cos(aim - expected))) < 0.05,
    "оружие не навелось на лок",
  );
});

check("Щит: активный сектор гасит удар в курс и тратит энергию", () => {
  const shield = new ShieldSystem();
  shield.setOwned(true);
  shield.setActive(true, 0);
  expect(shield.isActive(), "активный щит не включился");
  expect(shield.absorb(10, 0.3) === 0, "удар в сектор дошёл до корпуса");
  expect(
    Math.abs(shield.absorb(10, Math.PI) - 9.7) < 1e-6,
    "удар со спины должен гаситься только пассивно (3%)",
  );
  const before = shield.getEnergy();
  shield.process(1);
  expect(Math.abs(before - shield.getEnergy() - 30) < 1e-6, "расход активного щита не 30/с");

  // Разряд уводит щит в перезагрузку и снимает сектор.
  shield.process(3);
  expect(shield.isOverloaded() && !shield.isActive(), "разряженный щит не ушёл в перезагрузку");
});

check("Достижения: оружие и дроны открываются по прогрессу", () => {
  const early = new UnlockSystem({ bestWave: 8, kills: 0, bossKills: 0 });
  expect(early.isWeaponUnlocked("missile"), "ракетница на 8-й волне");
  expect(early.isWeaponUnlocked("laser"), "лазер — стартовое оружие фрегата, открыт без достижений");
  expect(early.isDroneUnlocked("striker"), "штурмовик с 6-й волны");
  expect(!early.isDroneUnlocked("sentry"), "часовой закрыт без убийств");

  // Нет достижения за базовое оружие: лазер и пушка уже открыты.
  // Живая разблокировка: волна засчитывается сразу, без смерти игрока.
  // На 12-й волне лазер не выдаётся: тост про лазер не показывается.
  const live = new UnlockSystem({ bestWave: 8, kills: 300, bossKills: 0 });
  const gained = live.refresh({ bestWave: 12, kills: 300, bossKills: 0 });
  expect(
    !gained.some((a) => a.reward.kind === "weapon" && a.reward.id === "laser"),
    "refresh на 12-й волне выдал награду за лазер",
  );
  expect(
    !gained.some((a) => a.reward.kind === "weapon" && a.reward.id === "cannon"),
    "refresh выдал награду за пушку",
  );
  expect(live.isWeaponUnlocked("laser"), "лазер не открыт после refresh на 12-й волне");
  expectEqual(live.refresh({ bestWave: 12, kills: 300, bossKills: 0 }).length, 0,
    "награда выдана дважды");

  const late = new UnlockSystem({ bestWave: 30, kills: 1200, bossKills: 5 });
  expect(
    late.isWeaponUnlocked("devourer") &&
      late.isWeaponUnlocked("flak") &&
      late.isWeaponUnlocked("tether"),
    "поздние достижения не открыли оружие",
  );

  // Закрытое оружие не покупается даже с деталями; открытое — покупается.
  const upgrades = UpgradeSystem.create();
  upgrades.purchaseNoCost("guns");
  upgrades.addParts(10_000);
  upgrades.setUnlockedWeapons(new Set(["cannon"]));
  expect(!upgrades.purchaseWeapon("missile"), "закрытое оружие куплено");
  upgrades.setUnlockedWeapons(null);
  expect(upgrades.purchaseWeapon("missile"), "открытое оружие не куплено");
});

check("Отладка: подавление огня гасит и автоцель, и ручной огонь", () => {
  const targeting = new Targeting(420);
  targeting.setManualFiring(true);
  targeting.setManualAltFiring(true);
  expect(targeting.firing && targeting.altFiring, "огонь не включился");
  targeting.setFireSuppressed(true);
  expect(!targeting.firing, "автоогонь не подавлен");
  expect(!targeting.altFiring, "альтернативный огонь не подавлен");
  targeting.setFireSuppressed(false);
  expect(targeting.firing, "огонь не вернулся");
});

check("Альтернативный огонь: интент агента и залп пушки", () => {
  const agent = new AgentControls();
  expectEqual(agent.altFiring, false, "altFiring по умолчанию");
  agent.setIntent({ ...emptyPlayerIntent(), altFiring: true });
  expectEqual(agent.altFiring, true, "altFiring из намерения агента");

  const bullets: BulletSpawn[] = [];
  const manager = new WeaponManager(
    {
      getPlayer: () => ({ x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, maxSpeed: 480, angle: 0 }),
      getEnemies: () => [],
      addBullet: (b) => bullets.push(b),
      getDrones: () => [],
      addAllyDrone: () => {},
      getBonuses: () => ({ rateMult: 1, rateT: 0, extraBarrels: 0 }),
      damageEnemy: () => false,
    },
    () => {},
    createRngStream(11),
    createRngStream(12),
  );

  manager.setManualAim(0);
  manager.setManualAltFiring(true);
  manager.process(FIXED_DT);

  expect(bullets.length >= 5, `альтернативный огонь дал ${bullets.length} снарядов`);
  expect(
    bullets.every((b) => b.life !== undefined && b.life > 0),
    "у картечи не ограничена дальность",
  );

  const salvo = bullets.length;
  bullets.length = 0;
  manager.process(FIXED_DT);
  expectEqual(bullets.length, 0, "залп повторился до перезарядки");
  expect(salvo >= 5, `в залпе ${salvo} снарядов`);
});

/* ============================== Runner ============================== */

async function main(): Promise<number> {
  let failed = 0;
  for (const item of checks) {
    try {
      await item.fn();
      console.log(`  ok   ${item.name}`);
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : String(error);
      console.log(`  FAIL ${item.name}\n       ${message}`);
    }
  }

  const total = checks.length;
  console.log(`\n${total - failed}/${total} checks passed`);
  if (failed > 0) {
    console.log("selftest failed");
    return 1;
  }
  console.log("selftest ok");
  return 0;
}

void main().then((code) => {
  process.exitCode = code;
});
