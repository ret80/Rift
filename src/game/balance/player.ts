/* ============================================================
   Player balance — stats, colors, dashes, starfield, camera,
   FPS, death animation.

   Параметры оружия (пушка, дроны, ракеты) живут в модуле
   оружия: src/game/weapons.
   ============================================================ */

import type { StarLayer } from "./waves";
import { DEFAULT_PARAMS } from "./params/GameParams";
import { playerMaxSpeed, playerMotion } from "./params/derived";
import { EnemyKind } from "./enemyKinds";
import { mpsToPx } from "./units";

/* ------------------------------ palette ------------------------------ */

export const C = {
  player: "#5ef2ff",
  mint: "#9dffe8",
  bullet: "#9dffe8",
  drone: "#ff5d7e",
  hunter: "#d8ff3e",
  fighter: "#ff8c42",
  cruiser: "#b06bff",
  carrier: "#ff5da2",
  boss: "#ff3355",
  miner: "#ffb84d",
  mine: "#ff6b3d",
  rift: "#c06bff",
  riftCore: "#e6c8ff",
  zone: "#ff3b52",
  heal: "#7dffb8",
  white: "#eaffff",
  enemyBullet: "#ff8080",
  shield: "#66e0ff",
  shieldStripe: "#ffd23e",
};

/* --------------------------- player & limits --------------------------- */

export const PLAYER_RADIUS = DEFAULT_PARAMS.player.radius;
/**
 * Длина корпуса игрока от носа до кормы, px.
 *
 * Совпадает с полигоном корабля в `presentation/Renderers/PlayerRenderer.ts`
 * ([[16, 0], [-11, 10], [-6, 0], [-11, -10]]): 16 px вперёд + 11 px назад.
 */
export const PLAYER_SHIP_LENGTH = 27;
/** Базовый запас корпуса без апгрейдов. */
export const PLAYER_BASE_HP = DEFAULT_PARAMS.player.baseHp;
/**
 * Предел скорости корабля, px/с.
 *
 * В балансе скорость задана в м/с (960) и переводится в физику здесь:
 * на экране шириной ~1300 px корабль пересекает арену за 2.2 с.
 */
export const PLAYER_MAX_SPEED = playerMaxSpeed(DEFAULT_PARAMS);
/**
 * Drone base speed = 1.05 × player max speed.
 *
 * Базовая скорость дрона была ниже игрока (0.93), и рой безнадёжно отставал
 * от любого маневра. Ровно +5 % к скорости игрока: дрон догоняет прямую, но
 * форсаж и прокачка скорости всё ещё позволяют от него оторваться.
 */
export const DRONE_BASE_SPEED = PLAYER_MAX_SPEED * DEFAULT_PARAMS.enemy.speedFactor[EnemyKind.Drone];
/**
 * Делитель быстрее дрона (1.6 ×), но задан своей долей от игрока, а не
 * множителем от `DRONE_BASE_SPEED`: правка скорости дронов не должна
 * заодно ускорять осколки.
 */
export const SPLITTER_BASE_SPEED = PLAYER_MAX_SPEED * DEFAULT_PARAMS.enemy.speedFactor[EnemyKind.Splitter];
/**
 * Hunter speed = 1.15 × player max speed.
 * Таран обязан быть быстрее игрока: иначе уравнение встречи
 * |P + Vp·t − H| = Vs·t не имеет решения при отходе по прямой, и перехват
 * вырождается в обычное догоняющее преследование (поведение дрона).
 */
export const HUNTER_SPEED = PLAYER_MAX_SPEED * DEFAULT_PARAMS.enemy.speedFactor[EnemyKind.Hunter];
/**
 * Fighter base speed = 0.9 × player max speed.
 * Истребитель обязан хотя бы приближаться к скорости игрока: иначе срез
 * орбиты (см. FighterStrategy, режим CUT) физически невозможен — он не
 * успевает выйти на внутреннее кольцо круга игрока.
 */
export const FIGHTER_BASE_SPEED = PLAYER_MAX_SPEED * DEFAULT_PARAMS.enemy.speedFactor[EnemyKind.Fighter];
/** Cruiser speed = 0.5 × player max speed. */
export const CRUISER_BASE_SPEED = PLAYER_MAX_SPEED * DEFAULT_PARAMS.enemy.speedFactor[EnemyKind.Cruiser];
/** Carrier speed = 0.3 × player max speed. */
export const CARRIER_BASE_SPEED = PLAYER_MAX_SPEED * DEFAULT_PARAMS.enemy.speedFactor[EnemyKind.Carrier];
/** Miner speed = 0.55 × player max speed: догоняет, но не обгоняет на прямой. */
export const MINER_BASE_SPEED = PLAYER_MAX_SPEED * DEFAULT_PARAMS.enemy.speedFactor[EnemyKind.Miner];
/** Thrust applied per second while the player holds a direction, px/с². */
export const PLAYER_ACCEL = playerMotion(DEFAULT_PARAMS).accel;
/** Показатель экспоненциального трения скорости игрока, 1/с. */
export const PLAYER_FRICTION_EXP = DEFAULT_PARAMS.player.frictionExp;
/** Zone expansion multiplier × текущая максимальная скорость игрока — игрок не может её догнать. */
export const ZONE_EXPAND_SPEED_MULT = 1.3;

/* ------------------------- player turret ------------------------- */

/** Seconds a fire-rate bonus lasts. */
export const RATE_BOOST_TIME = 10;

/** Seconds an extra-barrels bonus lasts. */
export const GUN_BONUS_TIME = 15;

/** Seconds a health bonus lasts (base). */
export const HEAL_BONUS_TIME = RATE_BOOST_TIME;

/** Base health regeneration per second from the health bonus. */
export const HEAL_BASE = 10;

/* ------------------------------ shield ------------------------------ */

/** Полный запас энергии щита (было 100). */
export const SHIELD_ENERGY_MAX = 80;

/** Минимальный процент блокируемого урона (уровень прокачки 0). */
export const SHIELD_BLOCK_MIN = 0.03;
/** Прибавка к проценту блокировки за уровень прокачки. */
export const SHIELD_BLOCK_PER_LEVEL = 0.03;
/** Максимальный уровень линии «процент щита» (3% + 7×3% = 24%, было 40%). */
export const SHIELD_BLOCK_MAX_LEVEL = 7;

/** Базовая скорость восстановления энергии, единиц в секунду (было 9). */
export const SHIELD_REGEN_BASE = 7;
/** Прибавка к скорости восстановления за уровень (множитель +20%). */
export const SHIELD_REGEN_PER_LEVEL = 0.25;
/** Максимальный уровень линии «скорость восстановления». */
export const SHIELD_REGEN_MAX_LEVEL = 5;

/**
 * Сколько энергии тратится на единицу поглощённого урона.
 * При блокировке 24% удар в 20 единиц поглощает 4.8 и снимает 12 энергии,
 * то есть полного запаса (80) хватает на ~16 таких ударов.
 */
export const SHIELD_DRAIN_PER_DAMAGE = 2.5;

/** Расход энергии активного щита, единиц в секунду. */
export const SHIELD_ACTIVE_DRAIN = 30;

/** Ширина активного сектора, радианы: 120° поперёк курса. */
export const SHIELD_ACTIVE_SECTOR = (Math.PI * 2) / 3;

/** Время блокировки щита после полного разряда, секунды. */
export const SHIELD_OVERLOAD_TIME = 5;

/**
 * Доля недостающего корпуса, которая восстанавливается за паузу между
 * волнами. Раньше корпус восстанавливался полностью — игрок не чувствовал
 * накопленного урона. Теперь пауза лечит только часть, и ошибки копятся.
 */
export const HULL_RESTORE_FRACTION = 0.4;

/** Сколько секунд полоски щита мигают после срабатывания. */
export const SHIELD_FLASH_TIME = 0.35;

/** Процент блокируемого урона по уровню линии «процент щита» (0..1). */
export function shieldBlockPercent(level: number): number {
  const lv = Math.max(0, Math.min(SHIELD_BLOCK_MAX_LEVEL, level));
  return SHIELD_BLOCK_MIN + lv * SHIELD_BLOCK_PER_LEVEL;
}

/** Скорость восстановления энергии по уровню линии (единиц в секунду). */
export function shieldRegenPerSecond(level: number): number {
  const lv = Math.max(0, Math.min(SHIELD_REGEN_MAX_LEVEL, level));
  return SHIELD_REGEN_BASE * (1 + lv * SHIELD_REGEN_PER_LEVEL);
}

/* ------------------------------ форсаж ------------------------------ */

/**
 * Прирост энергии форсажа за убийство врага (0..1).
 * 12 убийств заряжают кнопку полностью.
 */
export const BOOST_GAIN_PER_KILL = 1 / 12;
/**
 * Расход энергии форсажа в секунду: полного заряда хватает на 3 секунды.
 * Энергия не восстанавливается сама — только новыми убийствами.
 */
export const BOOST_DRAIN_PER_SECOND = 1 / 3;
/** Множитель скорости и тяги при активном форсаже. */
export const BOOST_SPEED_MULT = 1.45;

/* --------------------------- hitbox & graze --------------------------- */

/** Базовый радиус хитбокса корабля (без фантомного апгрейда). */
export const PLAYER_HITBOX_RADIUS = 16;
/** Допуск вражеского снаряда до внешней границы хитбокса. */
export const PLAYER_BULLET_HIT_OFFSET = 12;
/**
 * Внешний радиус поражения игрока — угловой размер цели для вражеских орудий
 * и AI-тарана. Одна константа для всех стрелков: хитбокс плюс допуск снаряда.
 */
export const PLAYER_HIT_RADIUS = PLAYER_HITBOX_RADIUS + PLAYER_BULLET_HIT_OFFSET;
/** Ширина полосы касания (грейза) за границей хитбокса. */
export const GRAZE_BAND = 22;
/** Очки за одно касание вражеского снаряда. */
export const GRAZE_SCORE = 12;
/** Иммунитет после попадания, секунды. */
export const PLAYER_HIT_INVULN = 0.75;

/* --------------------------- quantum swap ability --------------------------- */

/** Перезарядка телепорт-подмены, секунды. */
export const QUANTUM_SWAP_COOLDOWN = 8;
/** Максимальная дальность подмены — дальше врага не достать. */
export const QUANTUM_SWAP_RANGE = 520;
/** Радиус взрыва в точке выхода игрока. */
export const QUANTUM_SWAP_BLAST_RADIUS = 110;
/** Урон взрыва подмены по врагам рядом с точкой выхода. */
export const QUANTUM_SWAP_BLAST_DAMAGE = 30;

/* ------------------------------ death animation ------------------------------ */

export const DEATH_ANIMATION_DURATION = 1.2; // seconds
export const DEATH_EXPLOSION_PARTICLES = 60;
export const DEATH_EXPLOSION_MIN_SPEED = mpsToPx(100);
export const DEATH_EXPLOSION_MAX_SPEED = mpsToPx(600); // 100 + 500
export const DEATH_EXPLOSION_MIN_LIFE = 0.3;
export const DEATH_EXPLOSION_MAX_LIFE = 1.1; // 0.3 + 0.8

/* ------------------------------ starfield ------------------------------ */

export const STAR_LAYERS: StarLayer[] = [
  { f: 0.12, chunk: 2600, count: 300, sMin: 0.5, sMax: 1.1, aMin: 0.14, aMax: 0.48 },
  { f: 0.35, chunk: 2000, count: 180, sMin: 0.7, sMax: 1.5, aMin: 0.18, aMax: 0.6 },
  { f: 0.6, chunk: 1600, count: 110, sMin: 1.0, sMax: 2.0, aMin: 0.24, aMax: 0.78 },
  { f: 0.9, chunk: 1300, count: 60, sMin: 1.4, sMax: 2.6, aMin: 0.31, aMax: 0.9 },
];

/* ------------------------------ camera ------------------------------ */

export const CAMERA_SMOOTHING = 8; // camera follow smoothing factor

/* ------------------------------ fps ------------------------------ */

export const FPS_SMOOTHING_FACTOR = 0.08; // EMA smoothing for FPS
