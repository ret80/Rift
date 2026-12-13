/**
 * ArenaShape — форма арены по номеру волны.
 *
 * Волны 1–3 — круглая арена. С 4-й волны арена меняет форму в заданном
 * порядке: квадрат, эллипс, треугольник, параллелограмм, пятиугольник,
 * шестиугольник. После шестиугольника порядок повторяется.
 *
 * Все расчёты идут в «нормализованном расстоянии» `arenaMetric`: 1 — ровно
 * граница формы, меньше 1 — внутри, больше 1 — снаружи. Так один код
 * работает и для круга, и для эллипса, и для многоугольников.
 *
 * Многоугольники нормированы по вписанной окружности: середина каждой
 * стороны лежит на радиусе зоны. Поэтому форма всегда содержит круг
 * радиуса зоны, и спавн, якоря и буря остаются внутри на любой форме.
 */

/** Виды форм арены. */
export type ArenaShapeKind =
  | "circle"
  | "square"
  | "ellipse"
  | "triangle"
  | "parallelogram"
  | "pentagon"
  | "hexagon";

/** Порядок открытия форм после 3-й волны. */
export const ARENA_SHAPE_ORDER: readonly Exclude<ArenaShapeKind, "circle">[] = [
  "square",
  "ellipse",
  "triangle",
  "parallelogram",
  "pentagon",
  "hexagon",
];

/** С какой волны арена начинает менять форму. */
export const ARENA_SHAPE_MIN_WAVE = 4;

/** Форма границы арены. */
export interface ArenaShape {
  kind: ArenaShapeKind;
  /** Полуось X эллипса в долях радиуса зоны. */
  axisX: number;
  /** Полуось Y эллипса в долях радиуса зоны. */
  axisY: number;
  /** Вершины многоугольника в долях радиуса зоны; у круга и эллипса нет. */
  vertices?: readonly (readonly [number, number])[];
}

/** Полуоси эллипса: 1.5:1 по горизонтали. */
const ELLIPSE_ASPECT = 1.5;

/** Круглая арена. */
export function circleShape(): ArenaShape {
  return { kind: "circle", axisX: 1, axisY: 1 };
}

/**
 * Правильный многоугольник с вписанной окружностью радиуса 1:
 * вершина первого угла смотрит вверх, если не задано иное.
 */
function regularPolygon(
  kind: ArenaShapeKind,
  sides: number,
  firstVertexAngle: number,
): ArenaShape {
  const circumradius = 1 / Math.cos(Math.PI / sides);
  const vertices: (readonly [number, number])[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = firstVertexAngle + (i * Math.PI * 2) / sides;
    vertices.push([Math.cos(angle) * circumradius, Math.sin(angle) * circumradius]);
  }
  return { kind, axisX: 1, axisY: 1, vertices };
}

/**
 * Параллелограмм: исходные вершины масштабируются так, чтобы ближайшая
 * сторона лежала на расстоянии 1 от центра.
 */
function parallelogramShape(): ArenaShape {
  const halfWidth = 0.95;
  const halfHeight = 0.8;
  const shear = 0.45;
  const raw: (readonly [number, number])[] = [
    [-halfWidth - shear * halfHeight, -halfHeight],
    [halfWidth - shear * halfHeight, -halfHeight],
    [halfWidth + shear * halfHeight, halfHeight],
    [-halfWidth + shear * halfHeight, halfHeight],
  ];
  let minDistance = Infinity;
  for (let i = 0; i < raw.length; i++) {
    const [x1, y1] = raw[i]!;
    const [x2, y2] = raw[(i + 1) % raw.length]!;
    const edgeLength = Math.hypot(x2 - x1, y2 - y1);
    minDistance = Math.min(minDistance, Math.abs(x2 * y1 - x1 * y2) / edgeLength);
  }
  const scale = 1 / minDistance;
  return {
    kind: "parallelogram",
    axisX: 1,
    axisY: 1,
    vertices: raw.map(([x, y]) => [x * scale, y * scale] as const),
  };
}

/** Форма арены по виду. */
export function shapeForKind(kind: ArenaShapeKind): ArenaShape {
  switch (kind) {
    case "ellipse":
      return { kind, axisX: ELLIPSE_ASPECT, axisY: 1 };
    case "square":
      return regularPolygon("square", 4, Math.PI / 4);
    case "triangle":
      return regularPolygon("triangle", 3, -Math.PI / 2);
    case "parallelogram":
      return parallelogramShape();
    case "pentagon":
      return regularPolygon("pentagon", 5, -Math.PI / 2);
    case "hexagon":
      return regularPolygon("hexagon", 6, 0);
    default:
      return circleShape();
  }
}

/**
 * Форма арены волны: чистая функция номера волны, поэтому запись и
 * симуляция воспроизводятся один в один без отдельного потока случайности.
 */
export function arenaShapeForWave(wave: number): ArenaShape {
  if (wave < ARENA_SHAPE_MIN_WAVE) return circleShape();
  const kind = ARENA_SHAPE_ORDER[(wave - ARENA_SHAPE_MIN_WAVE) % ARENA_SHAPE_ORDER.length]!;
  return shapeForKind(kind);
}

/** Копия формы: состояние зоны не должно делить объект с каталогом построенных форм. */
export function copyShape(shape: ArenaShape): ArenaShape {
  return {
    kind: shape.kind,
    axisX: shape.axisX,
    axisY: shape.axisY,
    ...(shape.vertices
      ? { vertices: shape.vertices.map(([x, y]) => [x, y] as const) }
      : {}),
  };
}

/** Расстояние до границы многоугольника вдоль луча (единичный радиус). */
function polygonBoundaryAt(vertices: readonly (readonly [number, number])[], angle: number): number {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let best = Infinity;
  for (let i = 0; i < vertices.length; i++) {
    const [x1, y1] = vertices[i]!;
    const [x2, y2] = vertices[(i + 1) % vertices.length]!;
    const ex = x2 - x1;
    const ey = y2 - y1;
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-12) continue;
    const t = (x1 * ey - y1 * ex) / denom;
    const s = (x1 * dy - y1 * dx) / denom;
    if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, t);
  }
  return best;
}

/**
 * Нормализованное расстояние от центра арены: 1 — граница формы.
 */
export function arenaMetric(
  shape: ArenaShape,
  dx: number,
  dy: number,
  radius: number,
): number {
  if (radius <= 0) return 0;
  const dist = Math.hypot(dx, dy);
  if (shape.vertices) {
    const angle = Math.atan2(dy, dx);
    return (dist / radius) / polygonBoundaryAt(shape.vertices, angle);
  }
  const lx = dx;
  const ly = dy;
  switch (shape.kind) {
    case "ellipse":
      return Math.hypot(lx / (radius * shape.axisX), ly / (radius * shape.axisY));
    default:
      return dist / radius;
  }
}

/** Расстояние от центра до границы формы по мировому углу, px. */
export function arenaBoundaryRadius(
  shape: ArenaShape,
  angle: number,
  radius: number,
): number {
  if (radius <= 0) return 0;
  if (shape.vertices) {
    return polygonBoundaryAt(shape.vertices, angle) * radius;
  }
  switch (shape.kind) {
    case "ellipse": {
      const a = radius * shape.axisX;
      const b = radius * shape.axisY;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      return (a * b) / Math.hypot(b * c, a * s);
    }
    default:
      return radius;
  }
}

/** Точки контура формы для рендера. */
export function arenaOutline(
  shape: ArenaShape,
  radius: number,
  segments = 64,
): Array<[number, number]> {
  if (radius <= 0) return [];
  if (shape.vertices) {
    return shape.vertices.map(([x, y]) => [x * radius, y * radius]);
  }
  const pts: Array<[number, number]> = [];
  const steps = Math.max(8, Math.round(segments));
  for (let i = 0; i < steps; i++) {
    const angle = (Math.PI * 2 * i) / steps;
    const r = arenaBoundaryRadius(shape, angle, radius);
    pts.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }
  return pts;
}
