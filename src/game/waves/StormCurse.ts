/**
 * Проклятия бури (GDD, storm.md §5).
 *
 * Удар бури не только снимает корпус, но и вешает одно временное проклятие.
 * Это наказание за то, что игрок остался в секторе удара: буря отбирает часть
 * возможностей корабля, а не просто «ещё одну полоску урона».
 *
 * Модель чистая: она хранит тип и таймер и выбирает проклятие по номеру волны
 * и номеру удара. Эффекты на системы применяет мир, поэтому модель можно
 * проверить в симуляции без ECS.
 */

/** Виды проклятий. */
export type StormCurseId = "slow" | "no_weapon" | "no_shield" | "no_bonuses";

/** Длительность проклятия, секунды. */
export const STORM_CURSE_DURATION = 8;

/** Множитель скорости и ускорения под «Замедлением». */
export const STORM_CURSE_SLOW_MULT = 0.6;

/** Порядок проклятий в пуле выбора. */
export const STORM_CURSE_IDS: readonly StormCurseId[] = [
  "slow",
  "no_weapon",
  "no_shield",
  "no_bonuses",
];

/** Что доступно игроку: часть проклятий иначе бессмысленна. */
export interface StormCurseOptions {
  /** Щит куплен: иначе «Отказ щита» ничего не делает. */
  shieldOwned: boolean;
  /** Сколько орудий куплено: с одним орудием «Отказ оружия» запрещён. */
  weapons: number;
}

/**
 * Выбрать проклятие. Чистая функция от волны и номера удара: запись и
 * симуляция воспроизводятся один в один.
 */
export function pickStormCurse(
  wave: number,
  strike: number,
  options: StormCurseOptions,
): StormCurseId {
  const pool = STORM_CURSE_IDS.filter((id) => {
    if (id === "no_shield" && !options.shieldOwned) return false;
    if (id === "no_weapon" && options.weapons <= 1) return false;
    return true;
  });
  // Тот же стиль, что у модификаторов арены: чистый хеш без потока RNG.
  let h = Math.imul(wave + 11, 2654435761) ^ Math.imul(strike + 3, 2246822507);
  h ^= h >>> 15;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 13;
  return pool[(h >>> 0) % pool.length]!;
}

/**
 * Таймер проклятия.
 *
 * Пока проклятие живо, новый удар продлевает его и не меняет тип: удар
 * бури длится 1.8 с, и смена проклятия каждый кадр была бы шумом.
 */
/**
 * Выбрать орудие для «Отказа оружия».
 *
 * Хеш, а не боевой поток RNG: проклятие не сдвигает дропы и прочие броски,
 * поэтому балансовые сравнения видят только эффект самого проклятия.
 */
export function pickCurseWeapon(wave: number, strike: number, count: number): number {
  if (count <= 0) return 0;
  let h = Math.imul(wave + 29, 2654435761) ^ Math.imul(strike + 7, 2246822507);
  h ^= h >>> 16;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  return (h >>> 0) % count;
}

export class StormCurseMeter {
  private id: StormCurseId | null = null;
  private remaining = 0;

  /** Текущее проклятие; null — проклятия нет. */
  get current(): StormCurseId | null {
    return this.id;
  }

  /** Остаток проклятия, секунды. */
  get timeLeft(): number {
    return this.remaining;
  }

  get active(): boolean {
    return this.id !== null && this.remaining > 0;
  }

  /**
   * Применить проклятие от удара бури.
   * @returns true, если тип только что появился (нужно показать игроку).
   */
  hit(wave: number, strike: number, options: StormCurseOptions): boolean {
    if (this.active) {
      this.remaining = STORM_CURSE_DURATION;
      return false;
    }
    this.id = pickStormCurse(wave, strike, options);
    this.remaining = STORM_CURSE_DURATION;
    return true;
  }

  /**
   * Тик таймера.
   * @returns true, если проклятие только что закончилось.
   */
  update(dt: number): boolean {
    if (!this.active) return false;
    this.remaining = Math.max(0, this.remaining - dt);
    if (this.remaining > 0) return false;
    this.id = null;
    return true;
  }

  /** Снять проклятие сразу (новый забег, зачистка волны). */
  clear(): void {
    this.id = null;
    this.remaining = 0;
  }
}
