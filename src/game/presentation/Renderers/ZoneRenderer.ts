/**
 * ZoneRenderer — отрисовка игровой зоны.
 *
 * Визуал зоны (рисуется в плоском слое: под объектами сцены и без bloom):
 *   • внутренний красный круг — ровно реальный радиус зоны;
 *   • наружный круг на radius + ZONE_WARNING_BAND;
 *   • полоса между ними залита ровным красным без градиента; у внутреннего
 *     края полоса дополнительно прозрачнее (ZONE_FILL_INNER_MULT);
 *   • вся заливка намеренно еле заметна — зона не должна перетягивать взгляд;
 *   • пока игрок снаружи, у края экрана висит указатель направления на зону.
 *
 * Извлечён из RendererSystem для разделения ответственности.
 */

import {
    C,
    ZONE_EDGE_ALPHA,
    ZONE_FILL_ALPHA,
    ZONE_FILL_INNER_FADE,
    ZONE_FILL_INNER_MULT,
    ZONE_OUTER_EDGE_ALPHA,
    ZONE_WARNING_BAND,
} from "../../balance";
import type { ZonePhase } from "../../core/ZoneTypes";
import {
    arenaBoundaryRadius,
    arenaInnerRadius,
    arenaOutline,
    circleShape,
    type ArenaPortals,
    type ArenaShape,
} from "../../waves/ArenaShape";
import { rgba } from "../../math";
import type { IRenderer } from "../../render/index";
import type { ZoneStormState } from "../../waves/ZoneStorm";

export interface ZoneRenderState {
  active: boolean;
  x: number;
  y: number;
  radius: number;
  targetRadius: number;
  alpha: number;
  /** Остаток текущей стадии сжатия; < 0 — сжатия нет. */
  collapseT: number;
  /** Радиус пунктирного кольца; 0 — пунктира нет. */
  dashRadius: number;
  /** Вспышка края после схлопывания арены: 1 → 0. */
  snapFlash: number;
  /** Фаза зоны внутри волны. */
  phase: ZonePhase;
  /** Форма арены: круг, эллипс, квадрат или кольцо. */
  shape: ArenaShape;
}

/**
 * Строит render-state из raw-данных зоны.
 */
export function buildZoneState(
  active: boolean,
  x: number,
  y: number,
  radius: number,
  targetRadius: number,
  alpha: number,
  collapseT: number,
  dashRadius: number,
  snapFlash: number,
  phase: ZonePhase,
  shape?: ArenaShape
): ZoneRenderState {
  return {
    active, x, y, radius, targetRadius, alpha, collapseT, dashRadius, snapFlash, phase,
    shape: shape ?? circleShape(),
  };
}

/** Порог, с которого игрок считается снаружи (совпадает с ZoneEdgeDamage). */
const OUTSIDE_EPSILON = 4;

/** Ограничить долю в 0..1 (вспышка края приходит как 1 → 0). */
function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Нарисовать зону: заливка-полоса + чёткая граница.
 */
export function renderZone(
  R: IRenderer,
  zone: ZoneRenderState,
  time: number
): void {
  if (!zone.active || zone.alpha <= 0) return;
  const a = zone.alpha;
  const zr = zone.radius;
  if (zr <= 0.5) return;

  // На старте волны зона растёт из точки: не даём полосе быть шире самой
  // зоны, иначе первые кадры выглядят как красное пятно.
  const band = Math.min(ZONE_WARNING_BAND, zr);

  const flash = clamp01(zone.snapFlash);
  const pulse = flash > 0
    ? 0.85 + 0.35 * Math.sin(time * 9)
    : 0.9 + 0.1 * Math.sin(time * 2);
  const edgeAlpha = ZONE_EDGE_ALPHA * a * pulse * (1 + flash * 3);
  const shape = zone.shape ?? circleShape();

  if (shape.kind === "circle") {
    if (band > 0.5) {
      const fill = ZONE_FILL_ALPHA * a;
      // Ровная заливка без градиента. Узкая подполоса у внутреннего края
      // делается чуть прозрачнее, чтобы переход от «чистой» арены к кольцу
      // не читался как жёсткая линия.
      const innerEdge = zr + band * ZONE_FILL_INNER_FADE;
      const innerFill = fill * ZONE_FILL_INNER_MULT;
      R.fillRing(zone.x, zone.y, zr, innerEdge, rgba(C.zone, innerFill), rgba(C.zone, innerFill), 128);
      R.fillRing(zone.x, zone.y, innerEdge, zr + band, rgba(C.zone, fill), rgba(C.zone, fill), 128);
    }

    // Внутренний круг — реальная граница зоны. Пульс минимальной амплитуды:
    // зона должна быть еле заметной, а не мигающим «неоновым» ободком.
    // Сразу после схлопывания край вспыхивает: скачок должен читаться.
    R.circle(zone.x, zone.y, zr, rgba(C.zone, edgeAlpha), 128);

    // Рывок сжатия: пунктирное кольцо уезжает внутрь, арена ещё стоит на месте.
    // Заливки между пунктиром и краем нет: уходящая часть арены остаётся
    // чистой, о будущем сжатии говорит только само кольцо.
    if (zone.dashRadius > 0) {
      const blink = 0.5 + 0.5 * Math.sin(time * 14);
      R.dashedCircle(
        zone.x, zone.y, zone.dashRadius,
        rgba(C.zone, (0.35 + 0.45 * blink) * a), 26, time * 1.6, 0.45,
      );
    }

    // Внешняя граница полосы — только намёк, чтобы полоса не «висела» в пустоте.
    if (band > 0.5) {
      R.circle(zone.x, zone.y, zr + band, rgba(C.zone, ZONE_OUTER_EDGE_ALPHA * a), 96);
    }
    return;
  }

  // Арена не круг: контур строится по форме, а полоса рисуется штриховкой —
  // заполненных полигонов в рендере нет.
  R.polyline(outlinePoints(zone, shape, zr), true, rgba(C.zone, edgeAlpha));

  const hole = arenaInnerRadius(shape, zr);
  if (hole > 0) {
    R.polyline(outlinePoints(zone, shape, hole), true, rgba(C.zone, edgeAlpha));
  }

  if (band > 0.5) {
    const hatch = ZONE_FILL_ALPHA * a * 1.6;
    const steps = 48;
    for (let i = 0; i < steps; i++) {
      const angle = (Math.PI * 2 * i) / steps;
      const rInner = arenaBoundaryRadius(shape, angle, zr);
      const rOuter = arenaBoundaryRadius(shape, angle, zr + band);
      R.pushLine(
        zone.x + Math.cos(angle) * rInner,
        zone.y + Math.sin(angle) * rInner,
        zone.x + Math.cos(angle) * rOuter,
        zone.y + Math.sin(angle) * rOuter,
        rgba(C.zone, hatch),
      );
    }
    R.polyline(outlinePoints(zone, shape, zr + band), true, rgba(C.zone, ZONE_OUTER_EDGE_ALPHA * a));
  }

  if (zone.dashRadius > 0) {
    const blink = 0.5 + 0.5 * Math.sin(time * 14);
    R.polyline(
      outlinePoints(zone, shape, zone.dashRadius), true,
      rgba(C.zone, (0.35 + 0.45 * blink) * a),
    );
  }
}

/** Точки контура формы в мировых координатах. */
function outlinePoints(
  zone: ZoneRenderState,
  shape: ArenaShape,
  radius: number,
): Array<[number, number]> {
  return arenaOutline(shape, radius, 96).map(
    ([x, y]) => [zone.x + x, zone.y + y] as [number, number],
  );
}

/**
 * Порталы арены: вход и выход рисуются одинаково — пунктирное кольцо и
 * тусклое ядро. Мигание показывает, что портал работает.
 */
export function renderArenaPortals(
  R: IRenderer,
  portals: ArenaPortals,
  time: number,
): void {
  const blink = 0.55 + 0.45 * Math.sin(time * 6);
  for (const [x, y] of [[portals.x1, portals.y1], [portals.x2, portals.y2]] as const) {
    R.dashedCircle(x, y, portals.radius, rgba("#c79bff", 0.45 + 0.35 * blink), 18, time * 2, 0.4);
    R.circle(x, y, portals.radius * 0.42, rgba("#c79bff", 0.18 + 0.18 * blink), 32);
  }
}

/** Дуговых примитивов в рендере нет — сектор собирается ломаной. */
/**
 * Нарисовать бурю на кромке: одну или несколько зон во внешней полосе.
 *
 * Зона обведена ломаной по дугам и расчерчена радиальными штрихами по
 * границам долей — это читаемое «штрихованное» предупреждение без новых
 * примитивов рендера. Телеграф пульсирует и ускоряется к моменту удара,
 * сам удар горит ровно.
 *
 * Полоса разделена на уровни: каждая полоса рисуется своим контуром, и её
 * яркость падает от края к центру. Игрок видит, что глубже — слабее.
 */
export function renderZoneStorm(
  R: IRenderer,
  storm: ZoneStormState,
  time: number,
): void {
  if (!storm.active || storm.outerRadius <= 0) return;
  const alpha =
    storm.phase === "telegraph"
      ? 0.22 + 0.5 * storm.telegraph * (0.65 + 0.35 * Math.sin(time * 18))
      : 0.42;
  const color = storm.phase === "telegraph" ? "#ffd23e" : "#ff8a3d";
  // Полоса идёт вдоль границы формы арены, а не всегда по кругу.
  const shape = storm.shape ?? circleShape();
  // Границы полос — доли радиуса зоны, как и в модели урона.
  const bands = storm.bands.length > 0
    ? storm.bands
    : [{ from: storm.innerRadius / storm.outerRadius, to: 1, mult: 1 }];

  for (const segment of storm.segments) {
    const cx = storm.cx;
    const cy = storm.cy;
    const from = segment.angle - segment.halfAngle;
    const to = segment.angle + segment.halfAngle;
    const arcs = Math.max(4, segment.cells * 3);
    const step = (to - from) / arcs;

    for (const band of bands) {
      // Слабая полоса рисуется тусклее: яркость совпадает с силой урона.
      const strength = 0.35 + 0.65 * Math.max(0, Math.min(1, band.mult));
      const line = rgba(color, alpha * strength);
      const innerAt = (angle: number) =>
        arenaBoundaryRadius(shape, angle, storm.outerRadius * band.from);
      const outerAt = (angle: number) =>
        arenaBoundaryRadius(shape, angle, storm.outerRadius * band.to);

      const pts: Array<[number, number]> = [];
      for (let i = 0; i <= arcs; i++) {
        const a = from + step * i;
        const r = innerAt(a);
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      for (let i = arcs; i >= 0; i--) {
        const a = from + step * i;
        const r = outerAt(a);
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      R.polyline(pts, true, line);

      // Радиальные штрихи: показывают, что опасна вся полоса, а не только контур.
      for (let i = 0; i <= segment.cells; i++) {
        const a = from + ((to - from) * i) / segment.cells;
        const rIn = innerAt(a);
        const rOut = outerAt(a);
        R.pushLine(
          cx + Math.cos(a) * rIn,
          cy + Math.sin(a) * rIn,
          cx + Math.cos(a) * rOut,
          cy + Math.sin(a) * rOut,
          line,
        );
      }
    }
  }
}

/**
 * Указатель направления на зону, пока игрок снаружи.
 *
 * Рисуется в screen-режиме: камера следует за игроком, поэтому сама зона
 * легко уходит за экран, и тост через 2 секунды уже не помогает.
 *
 * @param screenW/screenH — размер вьюпорта в CSS-пикселях.
 * @param dpr — множитель device-пикселей рендерера.
 */
export function renderZoneReturnIndicator(
  R: IRenderer,
  zone: ZoneRenderState,
  playerX: number,
  playerY: number,
  screenW: number,
  screenH: number,
  dpr: number,
  time: number
): void {
  if (!zone.active || zone.radius <= 0) return;

  const dx = zone.x - playerX;
  const dy = zone.y - playerY;
  const dist = Math.hypot(dx, dy);
  if (dist <= zone.radius + OUTSIDE_EPSILON) return;

  const w = screenW * dpr;
  const h = screenH * dpr;
  const ux = dx / dist;
  const uy = dy / dist;
  const cx = w / 2;
  const cy = h / 2;

  // Точка указателя на условном радиусе экрана.
  const reach = Math.min(w, h) * 0.34;
  const tipX = cx + ux * reach;
  const tipY = cy + uy * reach;
  const size = Math.max(10, Math.min(w, h) * 0.028);
  const angle = Math.atan2(uy, ux);
  const alpha = 0.55 + 0.35 * Math.sin(time * 5);
  // Светлый указатель, а не красный: он часто висит поверх красной полосы,
  // и красный на красном теряется.
  const color = rgba("#ffe0e6", alpha);

  // Хвост указателя — короткий отрезок позади треугольника.
  R.pushLine(
    tipX - Math.cos(angle) * size * 1.8,
    tipY - Math.sin(angle) * size * 1.8,
    tipX - Math.cos(angle) * size * 0.5,
    tipY - Math.sin(angle) * size * 0.5,
    color
  );

  // Треугольник остриём к зоне.
  const back = angle + Math.PI;
  const left = back + 0.55;
  const right = back - 0.55;
  R.polyline([
    [tipX, tipY],
    [tipX + Math.cos(left) * size, tipY + Math.sin(left) * size],
    [tipX + Math.cos(right) * size, tipY + Math.sin(right) * size],
  ], true, color);
}
