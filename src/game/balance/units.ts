/**
 * units — перевод скоростей из «космических» единиц в пиксели физики.
 *
 * Авторские числа баланса задаются в м/с: так скорость 960 м/с читается как
 * скорость корабля, а не как число пикселей. Физический движок работает в
 * px/с, поэтому перевод происходит ровно в одном месте — здесь.
 *
 * Масштаб мира: 1 px = 2 м. Арена радиусом 715 px — это 1.43 км, корпус
 * корабля 27 px — 54 м.
 */

/** Метров в одном пикселе мира. */
export const METERS_PER_PIXEL = 2;

/** Перевести скорость из px/с в м/с (для текста, таблиц и баланса). */
export function pxToMps(pxPerSecond: number): number {
  return pxPerSecond * METERS_PER_PIXEL;
}

/** Перевести скорость из м/с в px/с (для физики и рендера). */
export function mpsToPx(metersPerSecond: number): number {
  return metersPerSecond / METERS_PER_PIXEL;
}
