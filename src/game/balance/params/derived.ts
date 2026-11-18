/**
 * derived — значения, выведенные из `GameParams`.
 *
 * Здесь живёт вся арифметика связей: перевод м/с в px/с для физики,
 * скорость врага, радиус волны. Меняя первичный параметр (например
 * `player.maxSpeed`), получаем согласованное изменение всех зависимых
 * величин без ручных множителей.
 */

import { EnemyKind } from "../enemyKinds";
import { clamp } from "../../math";
import { mpsToPx } from "../units";
import type { GameParams } from "./GameParams";

/** Движение игрока в единицах физики — px/с и px/с². */
export interface PlayerMotion {
  /** Предел скорости, px/с. */
  maxSpeed: number;
  /** Ускорение, px/с². */
  accel: number;
  /** Показатель экспоненциального трения, 1/с. */
  frictionExp: number;
}

/** Предел скорости игрока в px/с. */
export function playerMaxSpeed(params: GameParams): number {
  return mpsToPx(params.player.maxSpeed);
}

/** Параметры движения игрока для физики: м/с переводятся в px/с. */
export function playerMotion(params: GameParams): PlayerMotion {
  return {
    maxSpeed: playerMaxSpeed(params),
    accel: mpsToPx(params.player.accel),
    frictionExp: params.player.frictionExp,
  };
}

/** Скорость врага в px/с: доля от максимальной скорости игрока. */
export function enemySpeed(params: GameParams, kind: EnemyKind): number {
  return playerMaxSpeed(params) * params.enemy.speedFactor[kind];
}

/** Радиус арены на волне: база волны × общий масштаб арены. */
export function arenaRadius(params: GameParams, wave: number): number {
  const { base, max, perWave } = params.zone.baseRadius;
  return clamp(base + (wave - 1) * perWave, base, max) * params.zone.radiusScale;
}
