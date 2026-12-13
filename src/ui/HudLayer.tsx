import React from "react";
import { useT, type TKey } from "../i18n";
import type { StormCurseId } from "../game/waves/StormCurse";
import type { DroneOrder } from "../game/ecs/components/AllyDroneComponent";
import { Icon } from "./components/Icon";
import { LoadoutBar } from "./components/LoadoutBar";
import { RecordButton } from "./components/RecordButton";
import { useHudData, type HudStore } from "./hud/HudStore";
import { formatTime } from "./utils/formatTime";

/** Подписи проклятий бури для HUD. */
const CURSE_LABEL: Record<StormCurseId, TKey> = {
  slow: "hud.curse.slow",
  no_weapon: "hud.curse.noWeapon",
  no_shield: "hud.curse.noShield",
  no_bonuses: "hud.curse.noBonuses",
};

/** Доля прочности с цветом: норма → предупреждение → критично. */
function hullColor(fraction: number): string {
  if (fraction > 0.5) return "#5ef2ff";
  if (fraction > 0.25) return "#ffb84d";
  return "#ff3b52";
}

/**
 * HudLayer — верхняя панель игры.
 *
 * Читает снимки из `HudStore` (≈15 Гц), поэтому перерисовывается только
 * само дерево HUD, а не всё приложение.
 */
export function HudLayer(props: {
  store: HudStore;
  godOn: boolean;
  /** Показывать кнопку записи (`?record`). */
  recordEnabled: boolean;
  /** Начать/остановить запись забега. */
  onToggleRecord: () => void;
  /** Сменить приказ рою дронов (во время боя, без паузы). */
  onSetDroneOrder?: (order: DroneOrder) => void;
  /** Показывать кнопку отключения огня (отладка, только тестовый уровень). */
  fireToggleEnabled: boolean;
  /** Огонь игрока включён. */
  fireOn: boolean;
  onToggleFire: () => void;
}) {
  const t = useT();
  const data = useHudData(props.store);

  const hpFraction = data && data.maxHp > 0
    ? Math.max(0, Math.min(1, data.hp / data.maxHp))
    : 1;
  const hpColor = hullColor(hpFraction);
  const progress = data && data.total > 0
    ? Math.min(100, ((data.killed ?? 0) / data.total) * 100)
    : 0;
  const comboMult = data?.comboMult ?? 1;
  const comboVisible = comboMult > 1.01;

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {/* single unified top bar: hull | wave | score */}
      <div
        className="absolute left-2 right-2 top-0 sm:left-4 sm:right-4"
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 10px)" }}
      >
        <div className="hud-panel flex h-[46px] items-center gap-3 px-3 sm:h-[52px] sm:gap-4 sm:px-4">
          {/* LEFT — hull + parts */}
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
            <div className="flex items-center gap-2">
              <span className="hud-label shrink-0 !text-[7px] sm:!text-[9px]">{t("hud.hull")}</span>
              <div className="h-[7px] min-w-0 flex-1 bg-[#ff3b52]/15">
                <div
                  className="h-full w-full transition-[width] duration-200"
                  style={{
                    width: `${hpFraction * 100}%`,
                    background: hpColor,
                    boxShadow: `0 0 7px ${hpColor}`,
                  }}
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div
                  className={
                    "parts-display flex items-center gap-1 text-[9px] font-bold " +
                    "tracking-[0.08em] text-[#ffb84d] sm:text-[10px]"
                  }
                  aria-label={t("upgrade.partsLabel")}
                >
                  <Icon kind="parts" size={11} />{" "}
                  {data?.partsInfinite ? (
                    // Знак бесконечности крупнее цифр: при 9–10 px глиф сливается.
                    <span className="text-[13px] leading-none">∞</span>
                  ) : (
                    <span>{data?.parts ?? 0}</span>
                  )}
                </div>
              </div>
              <div className="text-[8px] tracking-[0.14em] text-[#6f86a8] sm:text-[9px]">
                T+{formatTime(data?.time ?? 0)}
              </div>
            </div>
          </div>

          {/* CENTER — wave */}
          <div className="flex shrink-0 flex-col items-center leading-none">
            <span className="hud-label !text-[7px] sm:!text-[9px]">{t("hud.wave")}</span>
            <div className="font-display mt-0.5 text-xl text-[#eaffff] sm:text-[26px]">
              {String(data?.wave ?? 0).padStart(2, "0")}
            </div>
            <div className="mt-1 h-[3px] w-[64px] bg-[#5ef2ff]/10 sm:w-[90px]">
              <div
                className="h-full bg-[#5ef2ff] shadow-[0_0_5px_#5ef2ff]"
                style={{ width: `${progress}%` }}
              />
            </div>
            {(data?.anchors ?? 0) > 0 && (
              <div className="mt-1 text-[7px] tracking-[0.14em] text-[#c79bff] sm:text-[8px]">
                {t("hud.anchors")} {data?.anchors}
              </div>
            )}
            {(data?.threatLevel ?? 0) > 0 && (
              <div className="mt-1 text-[7px] tracking-[0.14em] text-[#ff8c42] sm:text-[8px]">
                {t("hud.threatLevel")} {data?.threatLevel}
              </div>
            )}
          </div>

          {/* RIGHT — score */}
          <div className="flex min-w-0 flex-1 flex-col items-end justify-center gap-0.5 text-right">
            <span className="hud-label !text-[7px] sm:!text-[9px]">{t("hud.scoreLabel")}</span>
            <div className="font-display text-lg leading-none text-[#eaffff] sm:text-[24px]">
              {String(data?.score ?? 0).padStart(6, "0")}
            </div>
            <div className="flex items-center gap-2">
              <div
                className="font-display text-[11px] leading-none text-[#ffb84d] sm:text-xs"
                style={{ opacity: comboVisible ? 1 : 0 }}
              >
                ×{comboMult.toFixed(1)}
              </div>
              <div
                className={
                  "hidden text-[7px] tracking-[0.08em] text-[#ffb84d]/80 " +
                  "sm:block sm:text-[8px]"
                }
              >
                {t("hud.best", { v: data?.best ?? 0 })}
              </div>
            </div>
          </div>
        </div>

        {/* loadout row — weapon & bonus icons with their timers */}
        <LoadoutBar slots={data?.loadout ?? []} />

        {/* secondary status line under the bar */}
        <div className="mt-1 px-1 text-center text-[7px] tracking-[0.06em] text-[#6f86a8] sm:text-[8px]">
          {t("hud.status", { g: String(data?.weapons ?? 0), d: String(data?.drones ?? 0) })}
        </div>
      </div>

      {/* запись забега для симулятора (`?record`) */}
      {props.recordEnabled && (
        <div
          className="absolute right-2 sm:right-4"
          style={{ top: "calc(env(safe-area-inset-top) + 112px)" }}
        >
          <RecordButton
            recording={data?.recording === "recording"}
            onToggle={props.onToggleRecord}
          />
        </div>
      )}

      {/* предупреждение: за краем арены игрок теряет корпус — иконка мигает */}
      {data?.outsideZone && (
        <div
          className="absolute left-2 sm:left-4"
          style={{ top: "calc(env(safe-area-inset-top) + 112px)" }}
        >
          <div
            className={
              "anim-red-pulse flex h-8 w-8 items-center justify-center border " +
              "border-[#ff3b52]/70 bg-[#1a0509]/85"
            }
            role="alert"
            aria-label={t("hud.zoneWarning")}
            title={t("hud.zoneWarning")}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#ff3b52"
              strokeWidth="2"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3 L22 20 H2 Z" />
              <line x1="12" y1="9" x2="12" y2="14" strokeLinecap="round" />
              <circle cx="12" cy="17" r="1" fill="#ff3b52" stroke="none" />
            </svg>
          </div>
        </div>
      )}

      {/* проклятие бури: тип и остаток, фиолетовый чип под предупреждением зоны */}
      {data?.curse && (
        <div
          className="absolute left-2 sm:left-4"
          style={{ top: "calc(env(safe-area-inset-top) + 152px)" }}
        >
          <div
            className="flex h-8 items-center gap-2 border border-[#c79bff]/60 bg-[#120a1a]/85 px-2 text-[9px] tracking-[0.12em] text-[#d9c2ff]"
            role="status"
            aria-label={t(CURSE_LABEL[data.curse.id])}
            title={t(CURSE_LABEL[data.curse.id])}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#c79bff" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="12" r="8" />
              <path d="M12 7 V12 L15 15" strokeLinecap="round" />
            </svg>
            <span>{Math.ceil(data.curse.remaining)}</span>
          </div>
        </div>
      )}

      {/* приказ рою: три положения, смена в бою — только при наличии дронов */}
      {props.onSetDroneOrder && (data?.drones ?? 0) > 0 && (
        <div
          className="pointer-events-auto absolute right-4 flex flex-col gap-1.5 sm:right-6"
          style={{ top: "calc(env(safe-area-inset-top) + 132px)" }}
        >
          {([
            { id: "escort" as DroneOrder, label: t("hud.orderEscort") },
            { id: "assault" as DroneOrder, label: t("hud.orderAssault") },
            { id: "focus" as DroneOrder, label: t("hud.orderFocus") },
          ]).map((entry) => {
            const active = data?.droneOrder === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                onPointerDown={(e) => {
                  // Как и кнопки рывка/паузы: pointerdown срабатывает, пока
                  // другой палец уже держит виртуальный джойстик.
                  e.stopPropagation();
                  e.preventDefault();
                  props.onSetDroneOrder?.(entry.id);
                }}
                aria-label={entry.label}
                title={entry.label}
                className={
                  "flex h-9 w-9 touch-none items-center justify-center border text-[11px] " +
                  "font-bold tracking-[0.05em] transition-colors " +
                  (active
                    ? "border-[#7dff9e]/80 bg-[#7dff9e]/15 text-[#7dff9e]"
                    : "border-[#5ef2ff]/25 bg-[#0b1420]/70 text-[#6f86a8] hover:border-[#5ef2ff]/60")
                }
              >
                {entry.id === "escort" ? "E" : entry.id === "assault" ? "A" : "F"}
              </button>
            );
          })}
        </div>
      )}


      {/* recording chip: только dev/`?debug`, не поверх тач-зоны */}
      {data?.recording && data.recording !== "off" && (
        <div
          className={
            "absolute left-1/2 -translate-x-1/2 border border-[#ff3b52]/60 " +
            "bg-[#ff3b52]/10 px-3 py-0.5 font-mono text-[9px] tracking-[0.25em] text-[#ff8a96]"
          }
          style={{ top: "calc(env(safe-area-inset-top) + 132px)" }}
        >
          ● {data.recording === "armed" ? t("hud.recArmed") : t("hud.recActive")}
        </div>
      )}

      {/* отладка: кнопка огня только на тестовом уровне */}
      {props.fireToggleEnabled && data?.testMode && (
        <div
          className="pointer-events-auto absolute right-2 sm:right-4"
          style={{ top: "calc(env(safe-area-inset-top) + 180px)" }}
        >
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              props.onToggleFire();
            }}
            aria-pressed={!props.fireOn}
            className={
              "border px-3 py-1.5 font-mono text-[9px] tracking-[0.16em] transition-colors " +
              (props.fireOn
                ? "border-[#7dff9e]/40 bg-[#07130c]/80 text-[#7dff9e]"
                : "border-[#ff3b52]/60 bg-[#1a0509]/85 text-[#ff8a96]")
            }
          >
            {props.fireOn ? t("hud.fireOn") : t("hud.fireOff")}
          </button>
        </div>
      )}

      {/* god-mode chip */}
      {props.godOn && (
        <div
          className={
            "absolute left-1/2 -translate-x-1/2 border border-[#ffb84d]/50 " +
            "bg-[#ffb84d]/10 px-3 py-0.5 font-mono text-[9px] tracking-[0.25em] text-[#ffb84d]"
          }
          style={{ top: "calc(env(safe-area-inset-top) + 108px)" }}
        >
          ◈ {t("hud.godChip")}
        </div>
      )}
    </div>
  );
}
