/**
 * ArenaShape — форма арены и модификаторы волны.
 *
 * Арена перестала быть только кругом: волна может получить модификатор,
 * который меняет её форму или поведение. Здесь живёт чистая геометрия и
 * каталог модификаторов — без знания о волнах, рендере и мире, поэтому её
 * легко проверить в симуляции.
 *
 * Все расчёты идут в «нормализованном расстоянии» `arenaMetric`: 1 — ровно
 * граница формы, меньше 1 — внутри, больше 1 — снаружи. Так один код
 * работает и для круга, и для эллипса, и для квадрата.
 *
 * Поворот формы (`rotation`) нужен модификатору «Вращение»: круг вращать
 * бессмысленно, поэтому вращающаяся арена слегка вытянута и поворот виден.
 */

/** Модификаторы арены (GDD §13.2). */
export type ArenaModifierId =
  | "ellipse"
  | "square"
  | "ring"
  | "shrinking"
  | "rotating"
  | "portals";

/** Порядок показа и выбора модификаторов. */
export const ARENA_MODIFIER_IDS: readonly ArenaModifierId[] = [
  "ellipse",
  "square",
  "ring",
  "shrinking",
  "rotating",
  "portals",
];

/** С какой волны появляются модификаторы арены. */
export const ARENA_MODIFIER_MIN_WAVE = 4;

/** Форма границы арены. */
export interface ArenaShape {
  kind: "circle" | "ellipse" | "square" | "ring";
  /** Поворот формы вокруг центра, радианы (по часовой стрелке). */
  rotation: number;
  /** Полуось X в долях радиуса зоны. */
  axisX: number;
  /** Полуось Y в долях радиуса зоны. */
  axisY: number;
  /** Внутренний радиус кольца в долях радиуса (0 — дыры нет). */
  innerFraction: number;
}

/** Круглая арена без модификатора. */
export function circleShape(): ArenaShape {
  return { kind: "circle", rotation: 0, axisX: 1, axisY: 1, innerFraction: 0 };
}

/** Полуоси эллипса модификатора «Эллипс»: 1.5:1 по горизонтали. */
const ELLIPSE_ASPECT = 1.5;
/** Полуось вращающейся арены: слабое вытягивание делает поворот видимым. */
const ROTATING_ASPECT = 1.25;
/** Скорость вращения арены, рад/с. */
export const ARENA_ROTATE_SPEED = 0.1;
/** Внутренний радиус кольца, доля радиуса зоны. */
const RING_INNER_FRACTION = 0.45;
/** Радиус портала, px. */
export const ARENA_PORTAL_RADIUS = 46;
/** Расстояние порталов от центра, доля радиуса зоны. */
const PORTAL_DISTANCE_FRACTION = 0.62;

/** Форма арены для модификатора; `null` — круг. */
export function shapeForModifier(id: ArenaModifierId | null): ArenaShape {
  switch (id) {
    case "ellipse":
      return { kind: "ellipse", rotation: 0, axisX: ELLIPSE_ASPECT, axisY: 1, innerFraction: 0 };
    case "square":
      return { kind: "square", rotation: 0, axisX: 1, axisY: 1, innerFraction: 0 };
    case "ring":
      return { kind: "ring", rotation: 0, axisX: 1, axisY: 1, innerFraction: RING_INNER_FRACTION };
    case "rotating":
      return { kind: "ellipse", rotation: 0, axisX: ROTATING_ASPECT, axisY: 1, innerFraction: 0 };
    default:
      return circleShape();
  }
}

/**
 * Модификатор волны. Чистая функция номера волны: запись и симуляция
 * воспроизводятся один в один без отдельного потока случайности.
 *
 * Каждая четвёртая волна проходит без модификатора — это передышка.
 */
export function arenaModifierFor(wave: number): ArenaModifierId | null {
  if (wave < ARENA_MODIFIER_MIN_WAVE) return null;
  if (wave % 4 === 0) return null;
  let h = Math.imul(wave + 7, 2654435761) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  // XOR возвращает знаковое число: перед сдвигом индекса снова берём беззнаковое.
  return ARENA_MODIFIER_IDS[(h >>> 0) % ARENA_MODIFIER_IDS.length]!;
}

/** Копия формы: состояние зоны не должно делить объект с каталогом. */
export function copyShape(shape: ArenaShape): ArenaShape {
  return {
    kind: shape.kind,
    rotation: shape.rotation,
    axisX: shape.axisX,
    axisY: shape.axisY,
    innerFraction: shape.innerFraction,
  };
}

/**
 * Нормализованное расстояние от центра арены: 1 — граница формы.
 *
 * Квадрат меряется по Чебышёву: углы выходят за 1 (так они и опаснее).
 */
export function arenaMetric(
  shape: ArenaShape,
  dx: number,
  dy: number,
  radius: number,
): number {
  if (radius <= 0) return 0;
  const cos = Math.cos(-shape.rotation);
  const sin = Math.sin(-shape.rotation);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  switch (shape.kind) {
    case "ellipse":
      return Math.hypot(lx / (radius * shape.axisX), ly / (radius * shape.axisY));
    case "square":
      return Math.max(Math.abs(lx), Math.abs(ly)) / radius;
    default:
      return Math.hypot(lx, ly) / radius;
  }
}

/** Расстояние от центра до границы формы по мировому углу, px. */
export function arenaBoundaryRadius(
  shape: ArenaShape,
  angle: number,
  radius: number,
): number {
  if (radius <= 0) return 0;
  switch (shape.kind) {
    case "ellipse": {
      const a = radius * shape.axisX;
      const b = radius * shape.axisY;
      const local = angle - shape.rotation;
      const c = Math.cos(local);
      const s = Math.sin(local);
      return (a * b) / Math.hypot(b * c, a * s);
    }
    case "square": {
      const local = angle - shape.rotation;
      const m = Math.max(Math.abs(Math.cos(local)), Math.abs(Math.sin(local)));
      return radius / Math.max(0.0001, m);
    }
    default:
      return radius;
  }
}

/** Внутренний радиус кольца в px (0 — дыры нет). */
export function arenaInnerRadius(shape: ArenaShape, radius: number): number {
  return shape.kind === "ring" ? radius * shape.innerFraction : 0;
}

/** Точки контура формы для рендера. */
export function arenaOutline(
  shape: ArenaShape,
  radius: number,
  segments = 64,
): Array<[number, number]> {
  if (radius <= 0) return [];
  const pts: Array<[number, number]> = [];
  const steps = Math.max(8, Math.round(segments));
  for (let i = 0; i < steps; i++) {
    const angle = (Math.PI * 2 * i) / steps;
    const r = arenaBoundaryRadius(shape, angle, radius);
    pts.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }
  return pts;
}

/** Пара порталов на противоположных сторонах арены. */
export interface ArenaPortals {
  /** Центр зоны, вокруг которого стоят порталы. */
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Радиус портала, px. */
  radius: number;
}

/** Поставить порталы на противоположных сторонах арены. */
export function createPortals(
  cx: number,
  cy: number,
  radius: number,
  angle = 0,
): ArenaPortals {
  const dist = radius * PORTAL_DISTANCE_FRACTION;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    cx,
    cy,
    x1: cx + c * dist,
    y1: cy + s * dist,
    x2: cx - c * dist,
    y2: cy - s * dist,
    radius: ARENA_PORTAL_RADIUS,
  };
}

/**
 * Точка выхода из портала для тела в (x, y).
 *
 * Возвращает null, если тело не в портале. Выход ставится на внешней стороне
 * второго портала — игрок не появляется внутри самого портала и не уходит
 * назад в первый кадр.
 */
export function portalExit(
  portals: ArenaPortals,
  x: number,
  y: number,
): { x: number; y: number } | null {
  const r = portals.radius;
  if (Math.hypot(x - portals.x1, y - portals.y1) <= r) {
    return portalOffsetPoint(portals, portals.x2, portals.y2, portals.x1, portals.y1);
  }
  if (Math.hypot(x - portals.x2, y - portals.y2) <= r) {
    return portalOffsetPoint(portals, portals.x1, portals.y1, portals.x2, portals.y2);
  }
  return null;
}

/** Точка на 1.6 радиуса портала от выхода в сторону от входа. */
function portalOffsetPoint(
  portals: ArenaPortals,
  exitX: number,
  exitY: number,
  fromX: number,
  fromY: number,
): { x: number; y: number } {
  const dx = exitX - fromX;
  const dy = exitY - fromY;
  const len = Math.hypot(dx, dy) || 1;
  const shift = portals.radius * 1.6;
  return { x: exitX + (dx / len) * shift, y: exitY + (dy / len) * shift };
}
