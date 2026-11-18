/* ============================================================
    Accuracy balance — шансы попадания орудий игрока и врагов.
    Ни один шанс никогда не достигает 100%: потолок задаётся
    AIM_CHANCE_CEILING из aiming.ts и собственным максимумом линии.
    ============================================================ */

import { clamp } from "../math";
import { AIM_CHANCE_CEILING, AIM_CHANCE_FLOOR } from "./aiming";
import { EnemyKind } from "./enemyKinds";

/* ------------------------------ Игрок ------------------------------ */

/** Шанс попадания автонаведения орудий игрока (0..1). */
export const PLAYER_AIM_BASE_CHANCE = 0.75;

/* ------------------------------ Враги ------------------------------ */

/** Шанс попадания на первой волне (0..1). */
export const ENEMY_AIM_BASE_CHANCE = 0.3;

/** Прирост шанса попадания за каждую волну. */
export const ENEMY_AIM_PER_WAVE = 0.012;

/** Волна, после которой меткость врагов перестаёт расти. */
export const ENEMY_AIM_RAMP_WAVE = 30;

/** Потолок шанса попадания врагов — до 100% дело не доходит никогда. */
export const ENEMY_AIM_MAX_CHANCE = 0.7;

/**
 * Меткость Иглы: снайпер караулит облёт, поэтому его шанс выше общего
 * и растёт от 50 % до 80 % к концу разгона.
 */
export const NEEDLE_AIM_BASE_CHANCE = 0.5;
export const NEEDLE_AIM_MAX_CHANCE = 0.8;

/**
 * Вклад класса врага в меткость.
 * Нет записи в таблице — враг стреляет с полной расчётной меткостью.
 */
export const ENEMY_AIM_KIND_MULT: Partial<Record<EnemyKind, number>> = {
  fighter: 1,
  cruiser: 0.8,
  carrier: 0.7,
  boss: 0.75,
};

/**
 * Шанс попадания орудия врага на заданной волне.
 * Растёт линейно до ENEMY_AIM_RAMP_WAVE и упирается в ENEMY_AIM_MAX_CHANCE.
 */
export function enemyHitChance(
  wave: number,
  kind: EnemyKind,
  accuracyMult = 1,
): number {
  const steps = clamp(wave - 1, 0, ENEMY_AIM_RAMP_WAVE - 1);
  // Игла — снайпер: свой коридор меткости 50…80 %, а не общий 30…70 %.
  if (kind === EnemyKind.Needle) {
    const t = steps / (ENEMY_AIM_RAMP_WAVE - 1);
    const raw =
      (NEEDLE_AIM_BASE_CHANCE + (NEEDLE_AIM_MAX_CHANCE - NEEDLE_AIM_BASE_CHANCE) * t) *
      accuracyMult;
    return clamp(raw, AIM_CHANCE_FLOOR, Math.min(NEEDLE_AIM_MAX_CHANCE, AIM_CHANCE_CEILING));
  }
  const mult = ENEMY_AIM_KIND_MULT[kind] ?? 1;
  const raw = (ENEMY_AIM_BASE_CHANCE + steps * ENEMY_AIM_PER_WAVE) * mult * accuracyMult;
  return clamp(raw, AIM_CHANCE_FLOOR, Math.min(ENEMY_AIM_MAX_CHANCE, AIM_CHANCE_CEILING));
}
