/**
 * CurseAura — фиолетовые дуги вокруг корабля под проклятием бури.
 *
 * Тот же язык, что у телеграфа бури: игрок видит, что эффект ещё держится,
 * и не путает его с обычным уроном. Дуги медленно вращаются и пульсируют.
 */

import { rgba } from "../../math";
import type { IRenderer } from "../../render/index";

/** Радиус дуг вокруг корпуса, px. */
const AURA_RADIUS = 27;
/** Сколько дуг идёт по кругу. */
const AURA_ARCS = 3;
/** Угловой размер одной дуги, радианы. */
const AURA_SPAN = 0.55;
/** Сегментов на дугу. */
const AURA_SEGMENTS = 8;

export function renderCurseAura(
  R: IRenderer,
  x: number,
  y: number,
  time: number,
): void {
  const alpha = 0.45 + 0.25 * Math.sin(time * 6);
  const color = rgba("#c79bff", alpha);
  const rotation = time * 1.6;

  for (let arc = 0; arc < AURA_ARCS; arc++) {
    const from = rotation + (Math.PI * 2 * arc) / AURA_ARCS;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= AURA_SEGMENTS; i++) {
      const angle = from + (AURA_SPAN * i) / AURA_SEGMENTS;
      pts.push([x + Math.cos(angle) * AURA_RADIUS, y + Math.sin(angle) * AURA_RADIUS]);
    }
    R.polyline(pts, false, color);
  }
}
