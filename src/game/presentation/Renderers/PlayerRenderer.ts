/**
 * PlayerRenderer — отрисовка корабля игрока.
 * Извлечён из RendererSystem для разделения ответственности.
 */

import { C } from "../../balance";
import { clamp, rgba } from "../../math";
import type { IRenderer } from "../../render/index";
import { CANNON_BARREL_OFFSETS } from "../../weapons/CannonWeapon";
import { SHIP_CATALOG, type ShipId } from "../../ships/ShipCatalog";
import { drawShipPoly } from "./ShipRenderer";

export interface PlayerRenderState {
  x: number;
  y: number;
  angle: number;
  /** Корабль игрока: силуэт корпуса берётся из каталога. */
  ship: ShipId;
  aimA: number | null;
  hp: number;
  maxHp: number;
  invuln: number;
  guns: number;
  thrusting: boolean;
  pvx: number;
  pvy: number;
  /** Запас энергии щита 0..1. */
  shieldEnergy: number;
  /** Щит куплен и работает. */
  shieldOwned: boolean;
  /** Щит в перезагрузке. */
  shieldOverloaded: boolean;
  /** Остаток вспышки щита 0..1. */
  shieldFlash: number;
  /** Развёрнут активный сектор щита. */
  shieldActive: boolean;
}

/** Снимок щита для buildState. */
export interface PlayerShieldSnapshot {
  /** Щит куплен и работает. */
  owned: boolean;
  /** Запас энергии 0..1. */
  energy: number;
  /** Щит в перезагрузке. */
  overloaded: boolean;
  /** Остаток вспышки после срабатывания 0..1. */
  flash: number;
  /** Игрок удерживает активный щит. */
  active: boolean;
}

/**
 * Строит render-state из raw-данных игрока.
 * Единственный источник правды для преобразования PlayerComponent → PlayerRenderState.
 */
export function buildPlayerState(
  x: number,
  y: number,
  angle: number,
  hp: number,
  maxHp: number,
  invuln: number,
  thrusting: boolean,
  pvx: number,
  pvy: number,
  aimA: number | null,
  guns: number,
  shield: PlayerShieldSnapshot,
  ship: ShipId
): PlayerRenderState {
  return {
    x, y, angle, ship, aimA,
    hp, maxHp, invuln,
    guns,
    thrusting,
    pvx, pvy,
    shieldEnergy: shield.energy,
    shieldOwned: shield.owned,
    shieldOverloaded: shield.overloaded,
    shieldFlash: shield.flash,
    shieldActive: shield.active,
  };
}

/**
 * Нарисовать корабль игрока со всеми эффектами.
 */
export function renderPlayer(
  R: IRenderer,
  player: PlayerRenderState,
  time: number
): void {
  const blink = player.invuln > 0 ? (Math.sin(time * 30) > 0 ? 0.35 : 1) : 1;

  // thruster
  if (player.thrusting) {
    const cos = Math.cos(player.angle);
    const sin = Math.sin(player.angle);
    const len = 10 + Math.random() * 8;
    R.pushLine(
      player.x - cos * 12, player.y - sin * 12,
      player.x - cos * (12 + len), player.y - sin * (12 + len),
      rgba(C.player, 0.6 * blink)
    );
  }

  // shield stripes
  renderShieldStripes(R, player, time);

  // hull
  drawShipPoly(
    R, player.x, player.y, player.angle,
    SHIP_CATALOG[player.ship].hull,
    rgba(C.player, blink)
  );

  // turret
  renderTurret(R, player, blink);
}

/** Множитель щита относительно силуэта корпуса. */
const SHIELD_SCALE = 1.9;
/** Сдвиг щита вперёд от корпуса, px. */
const SHIELD_FORWARD_OFFSET = 2;
/** Дополнительный размер раскрытого активного щита. */
const SHIELD_ACTIVE_SCALE = 1.4;

/**
 * Отрисовка щита по силуэту выбранного корабля.
 *
 * Контур повторяет корпус, увеличенный относительно центра и сдвинутый
 * вперёд. Кормовая стенка не рисуется: щит открыт сзади, поэтому читается
 * как тот же корабль без задней перегородки. Яркость зависит от остатка
 * энергии; при поглощении урона контур мигает, при перезагрузке щита нет.
 */
function renderShieldStripes(R: IRenderer, player: PlayerRenderState, time: number): void {
  if (!player.shieldOwned || player.shieldOverloaded) return;
  const energy = clamp(player.shieldEnergy, 0, 1);
  if (energy <= 0.001) return;

  let glow = 0.35 + energy * 0.55;
  if (player.shieldActive) glow = Math.max(glow, 0.9);
  if (player.shieldFlash > 0) {
    // Жёсткое мигание после срабатывания: контур то вспыхивает, то почти гаснет.
    glow = Math.sin(time * 45) > 0 ? 1 : 0.08;
  }

  const ca = Math.cos(player.angle);
  const sa = Math.sin(player.angle);
  const scale = SHIELD_SCALE * (player.shieldActive ? SHIELD_ACTIVE_SCALE : 1);
  const hull = SHIP_CATALOG[player.ship].hull;
  const pts = hull.map(([hx, hy]) => {
    const lx = hx * scale + SHIELD_FORWARD_OFFSET;
    const ly = hy * scale;
    return [
      player.x + ca * lx - sa * ly,
      player.y + sa * lx + ca * ly,
    ] as const;
  });

  for (let i = 0; i < hull.length; i++) {
    const j = (i + 1) % hull.length;
    // Оба конца ребра позади центра — это кормовая стенка, её не рисуем.
    if (hull[i][0] <= 0 && hull[j][0] <= 0) continue;
    R.pushLine(
      pts[i][0], pts[i][1],
      pts[j][0], pts[j][1],
      rgba(C.shieldStripe, 0.95 * glow)
    );
  }
}

/** Отрисовка турели игрока. */
function renderTurret(R: IRenderer, player: PlayerRenderState, blink: number): void {
  const ba = player.aimA !== null ? player.aimA : player.angle;
  const gcos = Math.cos(ba);
  const gsin = Math.sin(ba);
  for (let i = 0; i < player.guns; i++) {
    const o = CANNON_BARREL_OFFSETS[i] ?? 0;
    const bx = player.x + 8 * gcos - o * gsin;
    const by = player.y + 8 * gsin + o * gcos;
    R.pushLine(bx, by, bx + 8 * gcos, by + 8 * gsin, rgba(C.mint, 0.85 * blink));
  }
  if (player.aimA !== null) {
    R.pushLine(
      player.x + Math.cos(player.aimA) * 20, player.y + Math.sin(player.aimA) * 20,
      player.x + Math.cos(player.aimA) * 30, player.y + Math.sin(player.aimA) * 30,
      rgba(C.mint, 0.3 * blink)
    );
  }
}
