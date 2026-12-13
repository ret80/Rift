/**
 * GameWorld — DOM-free игровой мир.
 *
 * Единственный источник правды симуляции: ECS-мир, системы, физика, волны,
 * оружие, враги и игрок. Мир не знает ни о canvas, ни о рендере, ни об
 * аудио-классах, ни о вводе: всё внешнее приходит через `WorldPorts` и
 * `PlayerControls`.
 *
 * Запускается и в браузере (`GameContext` — презентационный хост), и в Node
 * без `window`/`document`. Тикает только фиксированным шагом `FIXED_DT`.
 */

import { AbilitySystem } from "../abilities/AbilitySystem";
import { CreditSystem } from "../systems/CreditSystem";
import { AnchorSystem, type Anchor } from "../ecs/systems/AnchorSystem";
import { MetaTree } from "../meta/MetaTree";
import { DoctrineSystem } from "../meta/DoctrineSystem";
import { pickDoctrineOptions, type DoctrineOffer } from "../meta/doctrines";
import { pickLegacyArtifact, type LegacyAward } from "../meta/legacy";
import { LegacySystem } from "../meta/LegacySystem";
import { UnlockSystem } from "../meta/UnlockSystem";
import type { Achievement, AchievementProgress } from "../meta/achievements";
import { recordCareerRun } from "../meta/PlayerStats";
import { AscensionSystem } from "../meta/AscensionSystem";
import { mergeMetaBonuses, type MetaBonuses } from "../meta/types";
import { loadCredits, saveCredits } from "../meta/MetaStorage";
import { AsteroidField } from "../asteroids";
import {
  EnemyKind,
  GRAZE_PARTS_PER_COIN,
  GRAZE_PARTS_WAVE_CAP,
  JAMMER_RADIUS,
  MINE_BLAST_DAMAGE_FRACTION,
  MINE_BLAST_RADIUS,
  MINE_BLAST_RING_LIFE,
  MINE_BLAST_RING_SPEED,
  isBossWave,
  PLAYER_HITBOX_RADIUS,
  PLAYER_MAX_SPEED,
  WAVE_CLEAN_CLEAR_MULT,
  ZONE_PICKUP_MAGNET,
  killPartsMultiplier,
  waveClearParts,
  waveTotalFor,
} from "../balance";
import type { WaveCompositionOverride } from "../balance/waves";
import { DEFAULT_PARAMS, type GameParams } from "../balance/params/GameParams";
import { playerMotion } from "../balance/params/derived";
import { resolveParams } from "../balance/params/resolveParams";
import type { ParamProfileId } from "../balance/params/profiles";
import type { PickupKind } from "../balance";
import { EcsWorld, resetGameEntityIds } from "../ecs";
import type { EnemyRef, PlayerRef } from "../ecs";
import { SystemSchedule } from "../ecs/SystemSchedule";
import { AllyDroneSystem } from "../ecs/systems/AllyDroneSystem";
import type { DroneOrder } from "../ecs/components/AllyDroneComponent";
import { Fx } from "../fx";
import { LoadoutSystem } from "../loadout/LoadoutSystem";
import { BonusManager } from "../loadout/bonuses/BonusManager";
import type { PhysicsEngineId } from "../physics/index";
import { createPhysicsEngine, PhysicsSystem } from "../physics/index";
import { RiftField } from "../rifts";
import { placePincerPoints } from "../waves/RiftPlacement";
import { CollisionSystem } from "../ecs/systems/CollisionSystem";
import { CountdownSystem } from "../ecs/systems/CountdownSystem";
import { DeathSystem } from "../systems/DeathSystem";
import { EnemyCollisionSystem } from "../ecs/systems/EnemyCollisionSystem";
import { GrazeSystem } from "../ecs/systems/GrazeSystem";
import { PickupDropSystem } from "../ecs/systems/PickupDropSystem";
import { PickupEffects } from "../systems/PickupEffects";
import { PlayerSystem } from "../ecs/systems/PlayerSystem";
import { ScoringSystem } from "../ecs/systems/ScoringSystem";
import { ShieldSystem } from "../ecs/systems/ShieldSystem";
import { SpawnSystem, type SpawnDependencies } from "../ecs/systems/SpawnSystem";
import { UpgradeSystem, type RunSeed } from "../systems/UpgradeSystem";
import { loadSelectedShip } from "../ships/ShipStorage";
import { loadInfiniteCredits, loadInfiniteParts } from "../economy/infinite";
import { WaveFlowSystem } from "../ecs/systems/WaveFlowSystem";
import { WaveOrchestrator } from "../waves/WaveOrchestrator";
import type { ArenaShape } from "../waves/ArenaShape";
import { ZoneSystem } from "../ecs/systems/ZoneSystem";
import { anchorCountFor, waveTypeFor } from "../waves/WaveStateMachine";
import { saveBestWave } from "../upgrades";
import { t, type TKey } from "../../i18n";
import type { PlayerSnapshot, WeaponId } from "../weapons/Weapon";
import {
  STORM_CURSE_SLOW_MULT,
  StormCurseMeter,
  pickCurseWeapon,
  type StormCurseId,
} from "../waves/StormCurse";
import { WEAPON_CATALOG } from "../weapons/WeaponCatalog";
import type { DroneId } from "../drones/Drone";
import { WeaponManager } from "../weapons/WeaponManager";
import { LockOn } from "../weapons/LockOn";
import { EventBus } from "./EventBus";
import type { GameFSMContext } from "./GameFSM";
import { GAME_TRANSITIONS } from "./GameFSM";
import { AgentControls, type PlayerControls } from "./PlayerControls";
import {
  resolveBalanceOverrides,
  type BalanceOverrides,
  type ResolvedBalanceOverrides,
} from "../balance/BalanceOverrides";
import type { SessionRecorderPort } from "./SessionRecord";
import type { PlayerAgent, PlayerView, PlayerViewBullet, PlayerViewEnemy } from "../sim/agents/PlayerAgent";
import {
  createRngStreams,
  type Rng,
  type RngStream,
  type RngStreams,
  type SeedSet,
} from "./rng";
import { FIXED_DT } from "./SimulationClock";
import { GameStateMachine } from "./StateMachine";
import { DEFAULT_WORLD_VIEW, type WorldPorts, type WorldView } from "./WorldPorts";
import type { WorldFrame } from "./WorldFrame";

/** Волна, зачищенная быстрее этого времени, даёт бонус кредитов. */
const FAST_CLEAR_SECONDS = 60;
/** Бонус деталей за волну, на которой сняты все якоря. */
const ANCHOR_CLEAR_PARTS_MULT = 1.4;

/** Подпись разблокированной награды для тоста. */
function unlockName(achievement: Achievement): string {
  const reward = achievement.reward;
  const key = reward.kind === "weapon"
    ? `upgrade.weapon.${reward.id}`
    : `upgrade.drone.${reward.id}`;
  return t(key as TKey);
}

/** Накопительная статистика забега для формулы кредитов. */
interface RunStats {
  cleanWaves: number;
  fastClears: number;
  anchorClears: number;
  grazeCount: number;
  maxCombo: number;
  /** Время забега в момент старта текущей волны. */
  waveStartedAt: number;
}

function createRunStats(): RunStats {
  return {
    cleanWaves: 0,
    fastClears: 0,
    anchorClears: 0,
    grazeCount: 0,
    maxCombo: 1,
    waveStartedAt: 0,
  };
}

/** Конфигурация мира. Seed — входные данные прогона, а не глобальная переменная. */
export interface GameWorldConfig {
  /** Seed-набор прогона (мастер-seed + потоки). */
  seed: SeedSet;
  /** Стартовая волна (для отладки и сценариев). */
  startWave?: number;
  /** Физический бэкенд: custom/planck/p2. */
  physics?: PhysicsEngineId;
  /** Порты хоста: звук, эффекты, хуки, хранилище. */
  ports: WorldPorts;
  /** Начальное сечение камеры/вьюпорта. */
  view?: Partial<WorldView>;
  /** Пропустить обратный отсчёт (headless-прогоны). */
  skipCountdown?: boolean;
  /** Проклятия бури; false — среда без них (балансовые прогоны). */
  stormCurses?: boolean;
  /** Тестовый режим: без сохранений и начисления деталей. */
  testMode?: boolean;
  /** Явные множители баланса; при 1.0 поведение бит-в-бит прежнее. */
  balance?: BalanceOverrides;
  /** Профиль параметров мира; по умолчанию — `default`. */
  paramProfile?: ParamProfileId;
  /** Модификаторы Асценсии из записи/сценария; иначе — выбор из меню. */
  ascension?: readonly string[];
  /** Пассивный рекордер: только читает мир и не влияет на тики. */
  recorder?: SessionRecorderPort;
  /** Порт управления; по умолчанию — AgentControls (агент задаёт намерения). */
  controls?: PlayerControls;
  /** Стартовое состояние забега: прокачка/арсенал/дроны (симуляция, реплей). */
  runSeed?: RunSeed;
  /**
   * Фабрика агента игрока. Получает поток `agent` из SeedSet, поэтому
   * решения агента не сдвигают боевые броски и считаются в rngDraws.
   */
  agent?: (rng: Rng) => PlayerAgent;
}

/** Тост о проклятии бури. */
const CURSE_TOAST: Record<StormCurseId, TKey> = {
  slow: "hud.curse.slow",
  no_weapon: "hud.curse.noWeapon",
  no_shield: "hud.curse.noShield",
  no_bonuses: "hud.curse.noBonuses",
};

export class GameWorld {
  readonly ports: WorldPorts;
  readonly seedSet: SeedSet;
  readonly rngStreams: RngStreams;
  readonly eventBus: EventBus;
  readonly controls: PlayerControls;
  /** Агент игрока (null — управляет человек). */
  readonly agent: PlayerAgent | null;
  private readonly agentControls: AgentControls | null;

  readonly physics: PhysicsSystem;
  readonly ecs: EcsWorld;
  /** Явный порядок ECS-систем по фазам. */
  readonly schedule = new SystemSchedule();

  readonly scoringSystem: ScoringSystem;
  readonly upgradeSystem: UpgradeSystem;
  readonly creditSystem: CreditSystem;
  readonly anchorSystem: AnchorSystem;
  readonly fx: Fx;

  readonly bonusManager: BonusManager;
  readonly shieldSystem: ShieldSystem;
  /** Цель, взятая игроком в лок (Tab). */
  readonly lockOn = new LockOn();
  readonly grazeSystem: GrazeSystem;
  readonly playerSystem: PlayerSystem;
  readonly abilitySystem: AbilitySystem;
  readonly spawnSystem: SpawnSystem;
  /** Рой дронов игрока: принимает приказы из тактического режима. */
  readonly allyDroneSystem: AllyDroneSystem;
  readonly weaponManager: WeaponManager;
  readonly countdownSystem: CountdownSystem;
  readonly pickupEffects: PickupEffects;
  readonly loadoutSystem: LoadoutSystem;
  readonly dropSystem: PickupDropSystem;
  readonly collisionSystem: CollisionSystem;
  readonly enemyCollisionSystem: EnemyCollisionSystem;
  readonly zoneSystem: ZoneSystem;
  readonly waveOrchestrator: WaveOrchestrator;
  readonly waveFlowSystem: WaveFlowSystem;
  readonly asteroidField: AsteroidField;
  readonly riftField: RiftField;

  readonly fsm: GameStateMachine<GameFSMContext>;
  deathSystem!: DeathSystem;

  /** Номер тика с начала мира: `time = tickIndex * FIXED_DT`. */
  tickIndex = 0;
  /** Стартовая волна (отладка/сценарий). */
  startWave: number;
  /** Тестовый режим `?test=...`: не сохранять рекорд и не начислять детали. */
  testMode: boolean;
  /** Базовый множитель скорости из прокачки и меты. */
  private speedMultBase = 1;
  /** Выбранный профиль параметров мира. */
  private paramProfile: ParamProfileId = "default";
  /** Отладочный сдвиг скорости в долях (−0.5…+0.5). */
  private testSpeedMod = 0;
  /** Отладочный сдвиг размера арены в долях (−0.5…+0.5). */
  private testZoneMod = 0;
  /** Разрешённые параметры мира: профиль + сдвиги тестового режима. */
  params: GameParams = DEFAULT_PARAMS;
  /** Одиночный тест уровня: после зачистки/смерти вернуть в отладку. */
  singleWaveTest = false;
  /** Отладочный режим: всё оружие и дроны открыты без достижений. */
  private debugUnlocksAll = false;
  /** Отладочное бессмертие: среда и урон не снимают корпус. */
  private godMode = false;
  /** Тест уже завершён: защита от повторного возврата в отладку. */
  private testLevelEnded = false;
  /** Тестовая волна зачищена: ждём баннер «волна зачищена» и гашение зоны. */
  private testClearPending = false;
  /** Баннер зачистки уже показывался в тестовой волне. */
  private testClearBannerShown = false;
  /** Множители баланса прогона. */
  readonly balance: ResolvedBalanceOverrides;
  /** Стартовое состояние забега (симуляция и реплей); в игре — пусто. */
  private readonly runSeed: RunSeed | undefined;
  /** Пассивный рекордер сессии (null — запись выключена). */
  readonly recorder: SessionRecorderPort | null;

  /** Сечение камеры/вьюпорта (обновляется хостом или сценарием). */
  private _view: WorldView;

  /** Касания (graze) с последней выданной деталью — источник награды за риск. */
  private grazePartsProgress = 0;
  /** Сколько деталей за graze уже выдано на этой волне. */
  private grazePartsAwarded = 0;
  /** Игрок получил урон на текущей волне (чистая зачистка уже невозможна). */
  private waveDamaged = false;
  /** Мета-дерево Эха Разлома (загружается на старте забега). */
  private metaTree: MetaTree;
  /** Выбранная перед забегом доктрина. */
  private doctrineSystem: DoctrineSystem;
  /** Награда за босс-волну ждёт выбора; пока живо — следующая волна не начинается. */
  private doctrineOfferValue: DoctrineOffer | null = null;
  /** Проклятие бури: тип и таймер. */
  private readonly stormCurse = new StormCurseMeter();
  /** Проклятия бури включены в этом мире. */
  private readonly stormCursesEnabled: boolean;
  /** Номер удара бури: выбирает тип проклятия детерминированно. */
  private curseStrike = 0;
  /** Артефакт Наследия, выданный в этом забеге. */
  private legacySystem: LegacySystem;
  /** Карточка награды за первую зачищенную волну; пока жива — отсчёт ждёт. */
  private legacyAwardValue: LegacyAward | null = null;
  /** Наследие за этот забег уже выдано (одна карточка на забег). */
  private legacyAwarded = false;
  /** Открытые достижениями оружие и дроны. */
  private unlocks: UnlockSystem;
  /**
   * Карьерный прогресс на старте забега: база для живых разблокировок.
   * Текущий забег прибавляется к ней, не записываясь в хранилище раньше
   * времени — итог забега всё равно сохраняется при смерти или выходе.
   */
  private unlockBase: AchievementProgress = { bestWave: 1, kills: 0, bossKills: 0 };
  /** Огонь игрока разрешён (отладочная кнопка тестового уровня). */
  private playerFireEnabled = true;
  /** Выбранный уровень угрозы (асценсия). */
  private ascension: AscensionSystem;
  /** Набор Асценсии из записи/сценария: переживает перезагрузку забега. */
  private ascensionOverride: readonly string[] | null = null;
  /** Детали, собранные за забег: база для начисления кредитов. */
  private runPartsEarned = 0;
  /** Убито боссов за забег. */
  private bossKills = 0;
  /** Кредиты за текущий забег уже начислены (смерть или выход в меню). */
  private creditsAwarded = false;
  /** Забег запущен и ещё не завершён (кредиты начисляются один раз). */
  private runActive = false;
  /** Статистика забега для формулы кредитов. */
  private runStats = createRunStats();

  private worldFrame: WorldFrame | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  readonly physicsEngineId: PhysicsEngineId;

  constructor(config: GameWorldConfig) {
    this.ports = config.ports;
    this.seedSet = config.seed;
    this.rngStreams = createRngStreams(config.seed);
    this.controls = config.controls ?? new AgentControls();
    this.agent = config.agent ? config.agent(this.rng("agent")) : null;
    this.agentControls = this.controls instanceof AgentControls ? this.controls : null;
    if (this.agent && !this.agentControls) {
      throw new Error("GameWorld: PlayerAgent требует AgentControls");
    }
    this.startWave = config.startWave ?? 1;
    this.testMode = config.testMode ?? false;
    this.paramProfile = config.paramProfile ?? "default";
    this.balance = resolveBalanceOverrides(config.balance);
    this.stormCursesEnabled = config.stormCurses ?? true;
    this.runSeed = config.runSeed;
    this.recorder = config.recorder ?? null;
    this.physicsEngineId = config.physics ?? "planck";
    this._view = { ...DEFAULT_WORLD_VIEW, ...(config.view ?? {}) };

    // Часы мира — время тика, а не стенное время: события детерминированы.
    this.eventBus = new EventBus(() => this.time);

    this.physics = new PhysicsSystem(
      createPhysicsEngine(this.physicsEngineId),
      () => this.ecs.physicsBodies(),
    );

    this.scoringSystem = new ScoringSystem({}, this.ports.storage);
    this.upgradeSystem = UpgradeSystem.create();
    // Ангар должен показывать слоты выбранного корабля ещё до первого забега.
    this.upgradeSystem.setShip(loadSelectedShip(this.ports.storage));
    this.metaTree = MetaTree.load(this.ports.storage);
    this.doctrineSystem = DoctrineSystem.load(this.ports.storage);
    // Наследие выдаётся забегом после первой зачищенной волны, поэтому
    // новый забег всегда начинается без артефакта.
    this.legacySystem = new LegacySystem();
    this.ascensionOverride = config.ascension ?? null;
    this.ascension = this.ascensionOverride
      ? new AscensionSystem(this.ascensionOverride)
      : AscensionSystem.load(this.ports.storage);
    this.unlocks = UnlockSystem.load(this.ports.storage);
    this.unlockBase = this.unlocks.progressSnapshot;
    this.upgradeSystem.setMetaBonuses(this.activeMetaBonuses());
    this.applyUnlocks();
    this.upgradeSystem.partsWallet.setInfinite(loadInfiniteParts(this.ports.storage));
    this.creditSystem = new CreditSystem();
    this.creditSystem.setBalance(loadCredits(this.ports.storage));
    this.creditSystem.setInfinite(loadInfiniteCredits(this.ports.storage));
    this.anchorSystem = new AnchorSystem({
      getZone: () => this.waveOrchestrator.zoneState,
      getPlayer: () => this.getPlayerPosition(),
      spawnReinforcement: (anchor) => this.spawnAnchorReinforcement(anchor),
      onSpawned: (anchors) => {
        // «Разлом не закроется, пока якоря живы»: цель волны и причина,
        // по которой она не завершается сама.
        this.ports.hooks.onToast({
          text: t("game.anchors", { n: String(anchors.length) }),
          color: "#c79bff",
        });
      },
    });

    this.ecs = new EcsWorld(
      this.eventBus,
      () => this.getPlayerHitbox(),
      {
        getPlayer: () => this.getPlayerPosition(),
        getZoneBounds: () => this.getZoneBounds(),
        getZoneData: () => this.waveOrchestrator.zoneState,
        getArenaPortals: () => this.waveOrchestrator.portals,
        getIntegrate: () => !this.physics.integratesPositions,
        getPlayerMotion: () => this.getPlayerPosition(),
        isCombatActive: () => this.fsm.is("playing", "active"),
        audio: this.ports.audio,
        rngCombat: this.rng("combat"),
        rngSpawn: this.rng("spawn"),
        getEnemyHpMult: () => this.balance.enemyHpMult * this.ascension.hpMult,
        getEnemyDamageMult: () => this.balance.enemyDamageMult * this.ascension.damageMult,
        // Скорость и корпус врагов берутся из разрешённых параметров мира.
        getEnemyParams: () => this.params,
        pullPlayer: (vx, vy) => this.eventBus.publish("drone_push_player", { vx, vy }),
        damagePlayer: (dmg, source) => this.eventBus.publish("player_damaged", { dmg, source }),
        isPickupMagnetDisabled: (x, y) => this.isJammedAt(x, y),
        getPickupMagnetRadius: () =>
          ZONE_PICKUP_MAGNET * this.params.ascension.pickupMagnetMult,
        getAsteroids: () => this.ecs.asteroids(),
      },
      (kind) => this.pickupEffects.apply(kind),
    );

    this.fx = new Fx(this.ecs, this.rng("fx"));
    const fxPort = this.ports.fx ?? this.fx;

    this.waveOrchestrator = new WaveOrchestrator({
      hooks: {
        onBanner: (banner) => {
          if (this.singleWaveTest && this.testClearPending && banner) {
            this.testClearBannerShown = true;
          }
          this.ports.hooks.onBanner(banner);
          // В тестовой волне возврат в отладку — только после того, как
          // баннер зачистки погас, а зона уже исчезла.
          if (this.singleWaveTest && this.testClearPending && !banner
            && this.testClearBannerShown) {
            this.finishTestWaveClear();
          }
        },
        onToast: (text, color) => this.ports.hooks.onToast({ text, color }),
        hitPlayerRaw: (amount) => {
          if (this.godMode) return;
          this.waveDamaged = true;
          this.playerSystem.hitRaw(amount);
        },
        hitPlayerShielded: (amount) => this.hitPlayerByEnvironment(amount),
        shakeScreen: (strength) => fxPort.addShake(strength),
        onWarning: () => this.ports.audio.playZoneWarning(),
        onWaveCleared: (wave) => {
          // Проклятие не мешает зачистке и не уходит в следующую волну.
          this.clearStormCurse();
          if (this.singleWaveTest) {
            // Не выходим сразу: даём зоне погаснуть и баннеру отыграть.
            this.testClearPending = true;
            return;
          }
          // Статистика волны для кредитов.
          if (!this.waveDamaged) this.runStats.cleanWaves++;
          if (this.scoringSystem.runTime - this.runStats.waveStartedAt <= FAST_CLEAR_SECONDS) {
            this.runStats.fastClears++;
          }
          this.runStats.maxCombo = Math.max(this.runStats.maxCombo, this.scoringSystem.comboMult);
          const objective = this.waveOrchestrator.waveType === "objective";
          const anchorsCleared = objective && this.anchorSystem.allDestroyed();
          if (anchorsCleared) this.runStats.anchorClears++;
          if (this.testMode) return;
          // Чистая зачистка (ни одного полученного удара) платит больше:
          // награда за мастерство, а не за время в бою. Снятые якоря
          // закрывают разломы и дают бонус деталей к волне.
          const mult = this.waveDamaged ? 1 : WAVE_CLEAN_CLEAR_MULT;
          let parts = Math.round(waveClearParts(wave) * mult);
          if (anchorsCleared) parts = Math.round(parts * ANCHOR_CLEAR_PARTS_MULT);
          this.addParts(parts);
          // Ангар открывается между волнами: прокачка идёт внутри забега.
          this.ports.hooks.onWaveCleared?.(wave);
        },
        onWaveAdvanced: () => {
          const nextWave = this.waveOrchestrator.wave;
          this.ecs.setEnemyWave(nextWave);
          // Волна уже засчитана: достижение «дойти до N-й» открывается здесь,
          // а не после смерти.
          this.syncUnlocks();
          // Первая зачищенная волна платит артефактом Наследия: карточка
          // висит между концом волны и отсчётом следующей.
          if (this.awardLegacy(nextWave - 1)) return;
          // Босс-волна платит доктриной: отсчёт следующей ждёт выбора.
          if (this.offerDoctrine(nextWave - 1)) return;
          this.countdownSystem.startWave(nextWave);
        },
      },
      playerMaxSpeed: PLAYER_MAX_SPEED,
      getPlayerMaxHp: () => this.playerSystem.getMaxHp(),
    });

    this.zoneSystem = new ZoneSystem({
      getZoneState: () => this.waveOrchestrator.zoneState,
      getAsteroids: () => this.ecs.asteroids(),
    });

    this.asteroidField = new AsteroidField(
      {
        addScore: (n) => this.scoringSystem.add(n),
        spawnPickup: (kind, x, y, vx, vy) => this.ecs.spawnPickup(kind, x, y, vx, vy),
        fx: fxPort,
        audio: this.ports.audio,
        ecs: this.ecs,
      },
      this.eventBus,
      this.rng("drops"),
    );

    this.riftField = new RiftField(
      {
        spawnEnemy: (kind, x, y) => this.spawnEnemy(kind, x, y, null),
        fx: fxPort,
        audio: this.ports.audio,
      },
      this.ecs,
      this.rng("spawn"),
      this.rng("fx"),
    );

    this.bonusManager = new BonusManager();
    // Эффективность лечения задаёт Асценсия: «меньше лечения» вдвое слабее,
    // «хардкор» выключает его совсем.
    this.bonusManager.setHealHook((amount) =>
      this.playerSystem.heal(amount * this.params.ascension.healMult),
    );
    this.shieldSystem = new ShieldSystem();
    this.grazeSystem = new GrazeSystem(this.eventBus, fxPort, this.scoringSystem);

    // Игрок — Singleton-сущность ECS-мира.
    this.ecs.registerPlayer();
    this.playerSystem = new PlayerSystem(
      this.eventBus,
      this.controls,
      () => this.ecs.playerRef(),
      () => !this.physics.integratesPositions,
    );
    this.playerSystem.setShield(this.shieldSystem);

    this.abilitySystem = new AbilitySystem(
      this.controls,
      {
        getPlayerX: () => this.playerSystem.getPlayerRef()?.position.x ?? 0,
        getPlayerY: () => this.playerSystem.getPlayerRef()?.position.y ?? 0,
        movePlayerTo: (x, y) => this.playerSystem.teleportTo(x, y),
        getEnemies: () => this.ecs.enemies(),
        damageEnemy: (enemy, dmg) => this.damageEnemy(enemy, dmg),
      },
      fxPort,
      (id) => this.eventBus.publish("ability_used", { id }),
    );

    this.spawnSystem = new SpawnSystem({
      riftField: this.riftField,
      getDeps: () => this.buildSpawnDeps(),
      random: () => this.rng("spawn").next(),
    });

    this.weaponManager = new WeaponManager(
      {
        getPlayer: () => this.getPlayerSnapshot(),
        getEnemies: () => this.ecs.enemies(),
        // Якоря — цель волны: автонаведение должно уметь в них стрелять.
        getAnchors: () => this.anchorSystem.getAnchors(),
        // Мгновенные орудия (луч, рельса, цепь, выброс) бьют якорь напрямую.
        damageAnchor: (anchorId, dmg) => this.damageAnchor(anchorId, dmg),
        // Все выстрелы игрока проходят здесь — одна точка учёта для метрик.
        addBullet: (b) => {
          this.ecs.addBullet(b);
          this.eventBus.publish("player_shot", {});
        },
        getDrones: () => this.ecs.allyDrones(),
        addAllyDrone: (d) => this.ecs.addAllyDrone(d),
        getEnemyBullets: () => this.ecs.enemyBullets(),
        removeEnemyBullet: (b) => this.ecs.removeEnemyBullet(b),
        getBonuses: () => this.bonusManager.getBonuses(),
        getBeams: () => this.ecs.beams(),
        addBeam: (b) => this.ecs.addBeam(b),
        damageEnemy: (enemy, dmg) => this.damageEnemy(enemy, dmg),
      },
      (id) => this.onWeaponFired(id),
      this.rng("combat"),
      this.rng("fx"),
    );
    // Глушилка отключает автонаведение, пока игрок в её зоне.
    this.weaponManager.setJammerSource((x, y) => this.isJammedAt(x, y));

    this.allyDroneSystem = new AllyDroneSystem({
      getPlayer: () => this.ecs.playerRef(),
      getRateMult: () => this.bonusManager.getRateMult(),
      getHitChance: () => this.weaponManager.getHitChance(),
      getEnemies: () => this.ecs.enemies(),
      // Дроны добивают якоря, когда врагов в их радиусе уже нет.
      getAnchors: () => this.anchorSystem.getAnchors(),
      addBullet: (b) => this.ecs.addBullet(b),
      onDroneFired: () => this.onWeaponFired("drone"),
      getRng: () => this.rng("combat"),
    });

    this.countdownSystem = new CountdownSystem({
      hooks: {
        onBanner: (b) => this.ports.hooks.onBanner(b),
        onToast: (t) => this.ports.hooks.onToast(t),
        onCountdown: (c) => this.ports.hooks.onCountdown(c),
        countdownDone: () => {
          this.fsm.fire("countdown_done");
        },
        onCountdownTick: (dt, remaining) => {
          // Отсчётное лечение — тоже лечение: хардкор его выключает.
          this.playerSystem.restoreHpDuringCountdown(
            dt * this.params.ascension.healMult,
            remaining,
          );
        },
      },
      eventBus: this.eventBus,
    });

    this.pickupEffects = new PickupEffects({
      applyBonus: (pickup) => this.bonusManager.applyPickup(pickup),
      rechargeShield: (amount) => this.shieldSystem.recharge(amount),
      equipWeapon: (id) => this.weaponManager.equipWeapon(id),
      grantAbility: (id) => this.abilitySystem.grant(id),
      playPickupSound: (kind) => this.ports.audio.playPickupSound(kind as PickupKind),
    });

    this.loadoutSystem = new LoadoutSystem(
      {
        getWeaponSlots: () => this.weaponManager.getSlots(),
        getBonusSlots: () => this.bonusManager.getSlots(),
        getAbilitySlots: () => this.abilitySystem.getSlots(),
        getSystemSlots: () => this.shieldSystem.getSlots(),
      },
      this.eventBus,
    );

    this.dropSystem = new PickupDropSystem(this.eventBus, {
      spawnPickup: (kind, x, y, vx, vy) => this.ecs.spawnPickup(kind, x, y, vx, vy),
      addParts: (n) => {
        if (!this.testMode) this.addParts(n);
      },
      // Комбо множит детали за убийство: серия убийств — это мастерство,
      // а не количество врагов на карте.
      getPartsMultiplier: () => killPartsMultiplier(this.scoringSystem.comboMult),
    }, this.rng("drops"));

    this.collisionSystem = new CollisionSystem(
      this.eventBus,
      this.ecs,
      () => this.buildWorld(),
      this.anchorSystem,
      (anchor) => this.handleAnchorDestroyed(anchor),
      this.rng("combat"),
    );

    this.enemyCollisionSystem = new EnemyCollisionSystem(
      this.eventBus,
      this.physics,
      this.ecs,
      () => this.buildWorld(),
      () => this.waveOrchestrator.wave,
    );

    this.waveFlowSystem = new WaveFlowSystem({
      orchestrator: this.waveOrchestrator,
      scoringSystem: this.scoringSystem,
      spawnSystem: this.spawnSystem,
      upgradeSystem: this.upgradeSystem,
      countdownSystem: this.countdownSystem,
      getEnemyList: () => this.ecs.enemies(),
      getPlayerPosition: () => this.getPlayerPosition(),
      anchorSystem: this.anchorSystem,
    });

    // Единый явный список систем: фазы задают крупный порядок, порядок
    // добавления внутри фазы сохраняется.
    this.schedule.add(this.scoringSystem);
    this.schedule.add(this.grazeSystem);
    this.schedule.add(this.bonusManager);
    this.schedule.add(this.shieldSystem);
    this.schedule.add(this.dropSystem);
    this.schedule.add(this.countdownSystem);
    this.schedule.add(this.abilitySystem);
    this.schedule.add(this.playerSystem);
    for (const system of this.ecs.systems) this.schedule.add(system);
    this.schedule.add(this.riftField);
    this.schedule.add(this.allyDroneSystem);
    this.schedule.add(this.weaponManager);
    this.schedule.add(this.physics);
    this.schedule.add(this.collisionSystem);
    this.schedule.add(this.enemyCollisionSystem);
    this.schedule.add(this.spawnSystem);
    // Якоря обновляются до проверки зачистки: волна видит актуальное
    // состояние разломов в том же кадре.
    this.schedule.add(this.anchorSystem);
    this.schedule.add(this.waveFlowSystem);
    this.schedule.add(this.zoneSystem);
    this.schedule.add(this.loadoutSystem);
    this.schedule.install(this.ecs);

    const fsmCtx: GameFSMContext = {
      onPlayerDeath: () => {
        this.deathSystem.startDeath();
      },
      onDeathAnimationEnd: () => {
        this.deathSystem.onFinishDeath();
      },
      onReturnToMenu: () => {},
      onStartRun: () => {
        this.startRun();
      },
      countdownDone: () => {
        this.fsm.fire("countdown_done");
      },
      onPause: () => {},
    };
    this.fsm = new GameStateMachine<GameFSMContext>("menu", GAME_TRANSITIONS, fsmCtx);

    // Scoring подписывается первым: killedWave обновляется до проверки
    // завершения волны.
    this.scoringSystem.subscribeToEvents(this.eventBus);
    this.setupListeners();

    this.deathSystem = this.createDeathSystem();
    this.skipCountdown = config.skipCountdown ?? false;
  }

  /** Пропускать ли обратный отсчёт (headless). */
  private readonly skipCountdown: boolean;

  // ============================== RNG / время ==============================

  /** Поток случайности по имени. */
  rng(stream: RngStream): Rng {
    return this.rngStreams.rng(stream);
  }

  /** Время мира в секундах: только целые тики. */
  get time(): number {
    return this.tickIndex * FIXED_DT;
  }

  /** Счётчики бросков по потокам (для снапшотов). */
  rngDraws(): Record<RngStream, number> {
    return this.rngStreams.drawCounts();
  }

  // ============================== View ==============================

  get view(): WorldView {
    return this._view;
  }

  /** Обновить сечение камеры/вьюпорта (в браузере — каждый кадр). */
  setView(view: Partial<WorldView>): void {
    this._view = { ...this._view, ...view };
  }

  // ============================== Tick ==============================

  /**
   * Один тик мира.
   *
   * Принимает только `FIXED_DT`: переменный шаг ломает детерминизм, поэтому
   * хост обязан прогонять мир через `SimulationClock`.
   */
  tick(dt: number): void {
    if (dt !== FIXED_DT) {
      throw new Error(`GameWorld.tick: ожидается FIXED_DT (${FIXED_DT}), получено ${dt}`);
    }

    // Порядок жёсткий: агент решает по текущему снимку, намерение попадает
    // в AgentControls, и только потом оружие видит прицел/огонь этого тика.
    if (this.agent && this.agentControls) {
      this.agentControls.setIntent(this.agent.update(this.buildPlayerView(), FIXED_DT));
    }

    // Рекордер снимает намерение ПОСЛЕ решения агента: иначе запись
    // агентского прогона отставала бы от мира на один тик.
    this.recorder?.beginTick(this, this.controls);

    // Лок проверяется до систем: погибшая или далёкая цель снимается сама,
    // а оружие и дроны получают актуальную цель на этот тик.
    const player = this.getPlayerSnapshot();
    this.lockOn.update(player.x, player.y, this.ecs.enemies());
    this.weaponManager.setLockedTarget(this.lockOn.current);
    this.allyDroneSystem.setLockedTarget(this.lockOn.currentId);

    // Управление применяется до тика систем, иначе оно попадёт в следующий тик.
    // Отладочная кнопка тестового уровня гасит только огонь игрока.
    this.weaponManager.setManualAim(this.controls.aimAngle);
    this.weaponManager.setManualFiring(this.controls.firing);
    this.weaponManager.setManualAltFiring(this.controls.altFiring);
    this.weaponManager.setFireSuppressed(!this.playerFireEnabled);

    // В dying/over игровые системы не тикают, чтобы не оставлять «сиротские» пули.
    if (!this.fsm.is("dying", "over")) {
      this.ecs.update(FIXED_DT);
      this.tickIndex++;
    }

    // Проклятие бури тикает с миром: истечение возвращает кораблю всё.
    if (this.stormCurse.update(FIXED_DT)) this.clearStormCurse();

    // Пояс астероидов — часть мира, а не презентации.
    this.asteroidField.update(FIXED_DT, this.asteroidEnv());

    // Сэмпл и checkpoint снимаются после всех систем: позиция/HP уже
    // отражают результат тика.
    this.recorder?.endTick(this);
  }

  /**
   * Взять следующую цель в лок (Tab): ближайшую к прицелу, затем по кругу.
   */
  cycleLock(): void {
    const player = this.getPlayerSnapshot();
    this.lockOn.cycle(
      player.x,
      player.y,
      this.ecs.enemies(),
      this.controls.aimAngle,
    );
    this.weaponManager.setLockedTarget(this.lockOn.current);
    this.allyDroneSystem.setLockedTarget(this.lockOn.currentId);
  }

  /** id цели в локе для рендера и HUD (null — лока нет). */
  get lockedTargetId(): number | string | null {
    return this.lockOn.currentId;
  }

  /** Окружение пояса астероидов из сечения мира и зоны. */
  private asteroidEnv() {
    const zone = this.waveOrchestrator.zoneState;
    return {
      camX: this._view.cameraX,
      camY: this._view.cameraY,
      viewW: this._view.width,
      viewH: this._view.height,
      zone: zone.active ? { x: zone.x, y: zone.y, r: zone.radius } : null,
      physicsIntegrates: !this.physics.integratesPositions,
      physicsResolves: this.physics.resolvesVelocity,
    };
  }

  // ============================== Run lifecycle ==============================

  /**
   * Начать новый забег: полный сброс мира, апгрейды, отсчёт.
   * Seed-потоки сбрасываются — повторный забег на том же мире воспроизводим.
   */
  startRun(): void {
    this.singleWaveTest = false;
    this.clearStormCurse();
    // Незакрытый выбор доктрины не переживает новый забег.
    this.doctrineOfferValue = null;
    this.ports.hooks.onDoctrineOffer?.(null);
    this.legacyAwardValue = null;
    this.legacyAwarded = false;
    this.ports.hooks.onLegacyAward?.(null);
    this.testLevelEnded = false;
    this.testClearPending = false;
    this.testClearBannerShown = false;
    this.rngStreams.reset();
    this.agent?.reset();
    this.agentControls?.reset();
    this.tickIndex = 0;

    // Новый забег: прокачка забега с нуля, бонусы меты — поверх неё.
    // Кредиты загружаются из хранилища: смерть их только добавляет.
    this.metaTree = MetaTree.load(this.ports.storage);
    this.doctrineSystem = DoctrineSystem.load(this.ports.storage);
    // Наследие выдаётся забегом после первой зачищенной волны, поэтому
    // новый забег всегда начинается без артефакта.
    this.legacySystem = new LegacySystem();
    this.ascension = this.ascensionOverride
      ? new AscensionSystem(this.ascensionOverride)
      : AscensionSystem.load(this.ports.storage);
    this.unlocks = UnlockSystem.load(this.ports.storage);
    this.unlockBase = this.unlocks.progressSnapshot;
    this.playerFireEnabled = true;
    // Корабль — постоянный выбор ангара; seed сценария/реплея главнее.
    this.upgradeSystem.setShip(this.runSeed?.shipId ?? loadSelectedShip(this.ports.storage));
    this.upgradeSystem.setMetaBonuses(this.activeMetaBonuses());
    this.applyUnlocks();
    this.upgradeSystem.resetRun(this.runSeed);
    this.upgradeSystem.partsWallet.setInfinite(loadInfiniteParts(this.ports.storage));
    this.creditSystem.setBalance(loadCredits(this.ports.storage));
    this.creditSystem.setInfinite(loadInfiniteCredits(this.ports.storage));
    this.runPartsEarned = 0;
    this.bossKills = 0;
    this.creditsAwarded = false;
    this.runActive = true;
    this.runStats = createRunStats();

    this.scoringSystem.reset();
    this.resetWaveEconomy();
    this.scoringSystem.setKilledWave(0);

    this.playerSystem.reset();

    this.ecs.clearEnemies();
    this.ecs.clearBullets();
    this.ecs.clearEnemyBullets();
    this.ecs.clearPickups();
    this.ecs.clearAllyDrones();
    this.allyDroneSystem.reset();
    this.loadoutSystem.reset();
    this.weaponManager.reset();
    this.bonusManager.reset();
    this.shieldSystem.reset();
    this.lockOn.reset();
    this.weaponManager.setLockedTarget(null);
    this.allyDroneSystem.setLockedTarget(null);
    this.grazeSystem.reset();
    this.abilitySystem.reset();
    this.ecs.clearBeams();

    // Параметры профиля должны быть разложены до применения прокачки:
    // от них зависит базовый корпус и скорость.
    this.applyParams();
    this.applyUpgrades(true);

    this.spawnSystem.clearAnnounced();
    this.ecs.resetEnemyWave();

    // Новый забег начинается с первой волны (или с явно заданной отладкой/
    // URL). Лучшая волна — только рекорд: подставлять её в старт нельзя,
    // иначе игрок после перезапуска не может начать с начала.
    const resetWaveStart = Math.max(1, Math.floor(this.startWave));
    this.ecs.setEnemyWave(resetWaveStart);

    this.waveOrchestrator.reset(resetWaveStart);

    this.riftField.reset();
    this.anchorSystem.reset();
    this.asteroidField.hardReset();
    this.physics.reset();
    this.fx.reset();
    this.deathSystem = this.createDeathSystem();

    this.ports.hooks.onBanner(null);
    this.ports.hooks.onCountdown(null);
    this.ports.hooks.onToast(null);

    // FSM: menu/over → playing. В браузере хост делает это раньше; повторный
    // переход в текущее состояние — noop.
    if (this.fsm.is("menu", "over")) this.fsm.fire("start");

    this.countdownSystem.startWave(this.waveOrchestrator.wave);
    // Headless: волна стартует сразу, без отсчёта и баннеров.
    if (this.skipCountdown) this.countdownSystem.skip();

    // Запись стартует с нулевого тика; взведённый рекордер включается здесь.
    this.recorder?.onRunStart(this);
  }

  /** Приказ рою дронов из тактического режима. */
  setDroneOrder(order: DroneOrder, focusTargetId: number | string | null = null): void {
    this.allyDroneSystem.setOrder(order, focusTargetId);
  }

  /** Текущий приказ роя — для HUD и символов в тактическом режиме. */
  get droneOrder(): DroneOrder {
    return this.allyDroneSystem.currentOrder;
  }

  /** Выбранный профиль параметров мира. */
  get paramProfileId(): ParamProfileId {
    return this.paramProfile;
  }

  /** Модификаторы Асценсии текущего забега (для записи и повтора). */
  get ascensionModifiers(): readonly string[] {
    return this.ascension.selected;
  }

  /** Выбранный уровень угрозы текущего забега. */
  get threatLevel(): number {
    return this.ascension.level;
  }

  /** Пропускается ли обратный отсчёт (нужно записи и повтору). */
  get skipCountdownEnabled(): boolean {
    return this.skipCountdown;
  }

  /** Вернуть мир в состояние «до забега» (без презентационных сбросов). */
  reset(): void {
    this.singleWaveTest = false;
    this.testLevelEnded = false;
    this.testClearPending = false;
    this.testClearBannerShown = false;
    this.testMode = false;
    this.applyParams();
    this.rngStreams.reset();
    this.tickIndex = 0;
    this.riftField.reset();
    this.asteroidField.reset();
    this.physics.reset();
    this.fx.reset();
  }

  /** Выбрать профиль параметров мира. */
  setParamProfile(profileId: ParamProfileId): void {
    this.paramProfile = profileId;
    this.applyParams();
  }

  /**
   * Отладочный сдвиг скорости в процентах (−50…+50).
   * В обычном забеге значение хранится, но не применяется.
   */
  setTestSpeed(percent: number): void {
    this.testSpeedMod = Math.min(0.5, Math.max(-0.5, percent / 100));
    this.applyParams();
  }

  /**
   * Отладочный сдвиг размера арены в процентах (−50…+50).
   * В обычном забеге значение хранится, но не применяется.
   */
  setTestZone(percent: number): void {
    this.testZoneMod = Math.min(0.5, Math.max(-0.5, percent / 100));
    this.applyParams();
  }

  /**
   * Пересобрать параметры и разложить их по системам.
   *
   * Сдвиги скорости и арены входят в `resolveParams` и действуют только в
   * тестовом режиме; профиль действует всегда.
   */
  private applyParams(): void {
    const prevMaxSpeed = this.params.player.maxSpeed;
    this.params = resolveParams(
      this.paramProfile,
      { speed: this.testSpeedMod, zone: this.testZoneMod },
      this.testMode,
      this.ascension.effects,
    );
    this.playerSystem.setPlayerParams(playerMotion(this.params));
    this.upgradeSystem.setPlayerParams(this.params.player);
    this.waveOrchestrator.setParams(this.params);
    this.applyPlayerSpeed();

    // Уже вышедшие враги меняют скорость вместе с игроком, а не только новые.
    const ratio = prevMaxSpeed === 0 ? 1 : this.params.player.maxSpeed / prevMaxSpeed;
    if (this.testMode && ratio !== 1) {
      for (const enemy of this.ecs.enemies()) enemy.marker.speed *= ratio;
    }
  }

  /** Пересчитать скорость игрока из апгрейдов (тестовый сдвиг уже в параметрах). */
  private applyPlayerSpeed(): void {
    this.playerSystem.setSpeedMult(this.speedMultBase);
  }

  /** Передать прокачке список открытого достижениями снаряжения. */
  private applyUnlocks(): void {
    // Тестовый режим отладки: всё снаряжение доступно без достижений.
    if (this.debugUnlocksAll) {
      this.upgradeSystem.setUnlockedWeapons(null);
      this.upgradeSystem.setUnlockedDrones(null);
      return;
    }
    this.upgradeSystem.setUnlockedWeapons(this.unlocks.weaponIds());
    this.upgradeSystem.setUnlockedDrones(this.unlocks.droneIds());
  }

  /** Отладка: открыть всё снаряжение независимо от достижений. */
  setDebugUnlocks(on: boolean): void {
    this.debugUnlocksAll = on;
    this.applyUnlocks();
  }

  /**
   * Проверить достижения по ходу забега и открыть награды сразу.
   *
   * Прогресс = карьера на старте забега + текущие убийства, боссы и волна.
   * Новая награда сразу попадает в арсенал и показывается тостом, поэтому
   * игроку не нужно умирать, чтобы получить открытое оружие или дрона.
   */
  private syncUnlocks(): void {
    // Тестовый режим и отладочное «открыто всё» не должны выдавать награды.
    if (this.testMode || this.debugUnlocksAll || !this.runActive) return;

    const score = this.scoringSystem.getState();
    const gained = this.unlocks.refresh({
      bestWave: Math.max(this.unlockBase.bestWave, this.waveOrchestrator.wave),
      kills: this.unlockBase.kills + score.killed,
      bossKills: this.unlockBase.bossKills + this.bossKills,
    });
    if (gained.length === 0) return;

    this.applyUnlocks();
    this.ports.hooks.onToast({
      text: t("toast.unlocked", { name: gained.map(unlockName).join(" · ") }),
      color: "#7dff9e",
    });
  }

  /** Отладка: разрешить или запретить огонь игрока на тестовом уровне. */
  setPlayerFireEnabled(on: boolean): void {
    this.playerFireEnabled = on;
    this.weaponManager.setFireSuppressed(!on);
  }

  /** Открыт ли вид оружия достижением (в отладочном режиме — всегда). */
  isWeaponUnlocked(id: WeaponId): boolean {
    return this.debugUnlocksAll || this.unlocks.isWeaponUnlocked(id);
  }

  /** Открыт ли вид дрона достижением. */
  isDroneUnlocked(id: DroneId): boolean {
    return this.debugUnlocksAll || this.unlocks.isDroneUnlocked(id);
  }

  /** Мета-бонусы забега: таланты Эха Разлома, доктрина и артефакт. */
  private activeMetaBonuses(): MetaBonuses {
    return mergeMetaBonuses(
      mergeMetaBonuses(this.metaTree.bonuses(), this.doctrineSystem.bonuses()),
      this.legacySystem.bonuses(),
    );
  }

  /** Применить персистентные апгрейды к игроку и оружию. */
  applyUpgrades(withResetHp: boolean): void {
    this.weaponManager.setLoadout(this.upgradeSystem.loadout);
    this.weaponManager.setDroneFleet(this.upgradeSystem.getDroneFleetSpec());
    this.upgradeSystem.applyToSystems({
      setMaxHp: (v) => this.playerSystem.setMaxHp(v),
      setWeaponUpgrades: (upgrades) => this.weaponManager.applyUpgrades(upgrades),
      setSpeedMult: (v) => {
        this.speedMultBase = v;
        this.applyPlayerSpeed();
      },
      setShieldBlockLevel: (v) => this.shieldSystem.setBlockLevel(v),
      setShieldRegenLevel: (v) => this.shieldSystem.setRegenLevel(v),
      setShieldOwned: (v) => this.shieldSystem.setOwned(v),
      setRateDurationMult: (v) => this.bonusManager.setRateDurationMult(v),
      setHealDurationMult: (v) => this.bonusManager.setHealDurationMult(v),
      setHealRateMult: (v) => this.bonusManager.setHealRateMult(v),
      ...(withResetHp ? { resetHp: () => this.playerSystem.resetHp() } : {}),
    });
  }

  /** Сбросить награду за мастерство к началу забега/волны. */
  resetWaveEconomy(): void {
    this.grazePartsProgress = 0;
    this.grazePartsAwarded = 0;
    this.waveDamaged = false;
  }

  /**
   * Завершить забег досрочно (выход в меню): кредиты всё равно начисляются.
   * Защита от двойного начисления — `creditsAwarded`.
   */
  abandonRun(): void {
    if (this.testMode) return;
    this.awardRunCredits();
  }

  /** Начислить кредиты за забег один раз.
   *
   * Возвращает заработанную сумму. Смерть и выход в меню используют одну
   * формулу: игрок не должен терять прогресс из-за того, что вышел раньше.
   */
  private awardRunCredits(): number {
    if (!this.runActive || this.creditsAwarded) return 0;
    this.creditsAwarded = true;
    this.runActive = false;
    const breakdown = this.creditSystem.calculate({
      totalParts: this.runPartsEarned,
      cleanWaves: this.runStats.cleanWaves,
      grazeCount: this.runStats.grazeCount,
      maxCombo: this.runStats.maxCombo,
      fastClears: this.runStats.fastClears,
      eliteKills: this.scoringSystem.eliteKilled,
      bossKills: this.bossKills,
      anchorClears: this.runStats.anchorClears,
      creditsMult:
        this.upgradeSystem.getApplied("creditsMult") * this.ascension.creditsMult,
    });
    this.creditSystem.award(breakdown);
    saveCredits(this.ports.storage, this.creditSystem.getBalance());
    recordCareerRun(this.ports.storage, {
      kills: this.scoringSystem.getState().killed,
      bossKills: this.bossKills,
      wave: this.waveOrchestrator.wave,
    });
    return breakdown.total;
  }

  /**
   * Начислить детали забега.
   *
   * Единственная точка выдачи деталей: она же копит сумму за забег для
   * формулы кредитов и применяет множитель деталей из Эха Разлома.
   */
  addParts(amount: number): void {
    if (amount <= 0) return;
    const total = Math.max(
      1,
      Math.round(
        amount * this.upgradeSystem.getApplied("partsMult") * this.params.ascension.partsMult,
      ),
    );
    this.upgradeSystem.addParts(total);
    this.runPartsEarned += total;
  }

  /**
   * Подкрепление из разлома якоря: разлом открыт, пока якорь жив.
   *
   * Модификаторы Асценсии меняют точку входа, а не состав: «зеркальный мир»
   * проводит врага зеркально относительно игрока, «клещи» — каждое второе
   * подкрепление выводит на дугу впереди игрока той же геометрией, что у
   * подкреплений волны (±0.6 рад, 0.8R). Враг остаётся один: зеркальная
   * пара его больше не удваивает.
   */
  private spawnAnchorReinforcement(anchor: Anchor): void {
    const wave = this.waveOrchestrator.wave;
    // Подкрепления якоря уважают отладочный список врагов: в тесте с одними
    // дронами якорь не должен присылать хантеров и истребителей.
    const pool = [EnemyKind.Drone, EnemyKind.Hunter, EnemyKind.Fighter].filter(
      (kind) => this.spawnSystem.isEnemyEnabled(kind),
    );
    if (pool.length === 0) return;
    const kind = wave < 6 && pool.includes(EnemyKind.Drone)
      ? EnemyKind.Drone
      : pool[anchor.spawned % pool.length];
    const player = this.getPlayerPosition();
    const zone = this.waveOrchestrator.zoneState;
    const mirror = (x: number, y: number): { x: number; y: number } => {
      const dx = 2 * player.x - x;
      const dy = 2 * player.y - y;
      const dist = Math.hypot(dx - zone.x, dy - zone.y);
      const limit = Math.max(0, zone.radius - 40);
      const scale = dist > limit && dist > 0 ? limit / dist : 1;
      return { x: zone.x + (dx - zone.x) * scale, y: zone.y + (dy - zone.y) * scale };
    };

    // Клещи важнее зеркала: точка уже выбрана впереди по курсу.
    const pincerPoint =
      this.params.ascension.pincer && anchor.spawned % 2 === 1
        ? placePincerPoints(
            1,
            zone.x,
            zone.y,
            zone.radius,
            player.x,
            player.y,
            player.vx,
            player.vy,
          )?.[0]
        : undefined;

    const entry =
      pincerPoint ??
      (this.params.ascension.mirrorWorld
        ? mirror(anchor.x, anchor.y)
        : { x: anchor.x, y: anchor.y });
    this.spawnEnemy(kind, entry.x, entry.y, null);
  }

  /**
   * Взрыв мины: тонкое кольцо-зона поражения.
   *
   * Мина накрывает площадь, а не точку: урон падает линейно от эпицентра к
   * краю радиуса, поэтому стоять рядом с миной дешевле, чем в центре.
   * Подрыв происходит на любую гибель мины — контакт, выстрел или истечение
   * срока жизни (таймер ведёт EnemySystem).
   */
  private detonateMine(x: number, y: number): void {
    this.fx.ring(x, y, 6, MINE_BLAST_RING_SPEED, MINE_BLAST_RING_LIFE, "#ff8c42");
    if (this.godMode) return;

    const player = this.getPlayerPosition();
    const dist = Math.hypot(player.x - x, player.y - y);
    if (dist >= MINE_BLAST_RADIUS) return;

    // Урон — доля максимального корпуса: взрыв не должен ваншотить с полным
    // здоровьем, но в центре ощущается как серьёзный удар.
    const maxHp = this.playerSystem.getPlayerRef()?.life.max ?? this.params.player.baseHp;
    const falloff = 1 - dist / MINE_BLAST_RADIUS;
    this.eventBus.publish("player_damaged", {
      dmg: maxHp * MINE_BLAST_DAMAGE_FRACTION * falloff,
      source: "mine",
      angle: Math.atan2(player.y - y, player.x - x),
    });
  }

  /**
   * Урон от среды (буря на кромке): проходит через щит, но без кадров
   * неуязвимости и с отдельным источником в метриках.
   */
  hitPlayerByEnvironment(amount: number): void {
    if (amount <= 0 || this.godMode) return;
    const afterShield = this.shieldSystem.absorb(amount);
    this.playerSystem.hitRaw(afterShield);
    this.eventBus.publish("player_zone_damaged", { dmg: afterShield, source: "zone_storm" });
    // Удар бури вешает проклятие: среда отбирает не только корпус.
    this.applyStormCurse();
  }

  /** Текущее проклятие бури (для HUD и рендера); null — его нет. */
  get stormCurseState(): { id: StormCurseId; remaining: number } | null {
    const id = this.stormCurse.current;
    return id ? { id, remaining: this.stormCurse.timeLeft } : null;
  }

  /**
   * Наложить или продлить проклятие от удара бури.
   *
   * Тип выбирается один раз на проклятие, а не каждый кадр: пока оно живо,
   * новые удары только продлевают его.
   */
  private applyStormCurse(): void {
    if (!this.stormCursesEnabled) return;
    const wave = this.waveOrchestrator.wave;
    const strike = this.curseStrike++;
    const weapons = this.ownedCombatWeapons();
    const fresh = this.stormCurse.hit(wave, strike, {
      shieldOwned: this.shieldSystem.isOwned(),
      weapons: weapons.length,
    });
    if (!fresh) return;
    const id = this.stormCurse.current;
    if (!id) return;
    this.applyCurseEffects(id, weapons, wave, strike);
    this.ports.hooks.onToast({ text: t(CURSE_TOAST[id]), color: "#c79bff" });
  }

  /** Применить эффект проклятия к системам корабля. */
  private applyCurseEffects(
    id: StormCurseId,
    weapons: WeaponId[],
    wave: number,
    strike: number,
  ): void {
    this.playerSystem.setCurseSpeedMult(id === "slow" ? STORM_CURSE_SLOW_MULT : 1);
    this.shieldSystem.setCurseDisabled(id === "no_shield");

    // «Отказ оружия» берёт случайный слот; при одном орудии его не выбирают.
    if (id === "no_weapon" && weapons.length > 1) {
      const pick = weapons[pickCurseWeapon(wave, strike, weapons.length)]!;
      this.weaponManager.setSuppressedWeapon(pick);
    } else {
      this.weaponManager.setSuppressedWeapon(null);
    }

    this.bonusManager.setSuppressed(id === "no_bonuses");
    if (id === "no_bonuses") this.bonusManager.cancelAll();
  }

  /** Снять проклятие и вернуть кораблю все возможности. */
  private clearStormCurse(): void {
    this.stormCurse.clear();
    this.playerSystem.setCurseSpeedMult(1);
    this.shieldSystem.setCurseDisabled(false);
    this.weaponManager.setSuppressedWeapon(null);
    this.bonusManager.setSuppressed(false);
  }

  /** Купленные орудия (дрон — не орудийный слот). */
  private ownedCombatWeapons(): WeaponId[] {
    const loadout = this.upgradeSystem.loadout;
    const ids: WeaponId[] = [];
    for (const [id, entry] of Object.entries(loadout)) {
      if (id === "drone") continue;
      if (entry.owned) ids.push(id as WeaponId);
    }
    return ids;
  }

  /**
   * Отладочное бессмертие.
   *
   * Флаг живёт в мире, а не в презентационном DebugSystem: урон считают
   * мир и PlayerSystem, поэтому без этого переключатель ничего не менял.
   */
  setDebugGod(on: boolean): void {
    this.godMode = on;
    this.playerSystem.setGodMode(on);
  }

  /** Предложение доктрины после босс-волны; null — выбора нет. */
  get doctrineOffer(): DoctrineOffer | null {
    return this.doctrineOfferValue;
  }

  /** Карточка награды Наследия; null — карточки нет. */
  get legacyAward(): LegacyAward | null {
    return this.legacyAwardValue;
  }

  /**
   * Награда за первую зачищенную волну: один случайный артефакт.
   *
   * Артефакт действует сразу — бонусы пересчитываются тем же путём, что у
   * доктрины, — а карточка висит до подтверждения: отсчёт следующей волны
   * ждёт её закрытия. Возвращает true, если отсчёт должен подождать.
   */
  private awardLegacy(clearedWave: number): boolean {
    if (this.testMode || this.singleWaveTest || this.legacyAwarded) return false;
    const artifact = pickLegacyArtifact(this.rng("drops"), this.ascension.level);
    if (!artifact) return false;
    this.legacyAwarded = true;
    this.legacySystem.award(artifact.id);
    this.upgradeSystem.setMetaBonuses(this.activeMetaBonuses());
    this.applyUpgrades(false);
    this.legacyAwardValue = { wave: clearedWave, id: artifact.id };
    this.ports.hooks.onLegacyAward?.(this.legacyAwardValue);
    return true;
  }

  /** Закрыть карточку наследия и запустить отсчёт следующей волны. */
  dismissLegacyAward(): void {
    if (!this.legacyAwardValue) return;
    this.legacyAwardValue = null;
    this.ports.hooks.onLegacyAward?.(null);
    this.countdownSystem.startWave(this.waveOrchestrator.wave);
  }

  /**
   * Награда за босс-волну: предложить две доктрины.
   *
   * Действующая доктрина в выбор не попадает, поэтому одну и ту же нельзя
   * взять дважды подряд. Возвращает true, если выбор открыт и отсчёт
   * следующей волны должен подождать.
   */
  private offerDoctrine(clearedWave: number): boolean {
    if (this.testMode || !isBossWave(clearedWave, this.params.ascension.bossInterval)) {
      return false;
    }
    const options = pickDoctrineOptions(
      this.doctrineSystem.id,
      this.rng("drops"),
      2,
      this.ascension.level,
    );
    if (options.length < 2) return false;
    this.doctrineOfferValue = { wave: clearedWave, options };
    this.ports.hooks.onDoctrineOffer?.(this.doctrineOfferValue);
    return true;
  }

  /**
   * Применить выбранную доктрину и запустить отсчёт следующей волны.
   *
   * Выбор сохраняется в мете, бонусы пересчитываются сразу: доктрина
   * начинает действовать с текущей волны. Корпус не восстанавливается —
   * меняется только максимум.
   */
  chooseDoctrine(id: string): void {
    const offer = this.doctrineOfferValue;
    if (!offer || !offer.options.includes(id)) return;
    this.doctrineOfferValue = null;
    this.doctrineSystem.select(id, this.ports.storage);
    this.upgradeSystem.setMetaBonuses(this.activeMetaBonuses());
    this.applyUpgrades(false);
    this.ports.hooks.onDoctrineOffer?.(null);
    this.countdownSystem.startWave(this.waveOrchestrator.wave);
  }

  /** Включить тестовую волну точного состава. */
  setWaveOverride(override: WaveCompositionOverride): void {
    this.testMode = true;
    this.spawnSystem.setWaveComposition(override);
  }

  /** Сменить физический движок (только до первых тиков). */
  setPhysicsEngine(id: PhysicsEngineId): void {
    this.physics.setEngine(createPhysicsEngine(id));
  }

  // ============================== Reads ==============================

  /** Позиция игрока + скорость + угловая скорость курса и запас корпуса. */
  getPlayerPosition(): {
    x: number; y: number; vx: number; vy: number; turnRate: number; maxHp: number;
  } {
    const ref = this.ecs.playerRef();
    return ref
      ? {
          x: ref.position.x,
          y: ref.position.y,
          vx: ref.velocity.vx,
          vy: ref.velocity.vy,
          turnRate: ref.marker.turnRate,
          maxHp: ref.life.max,
        }
      : { x: 0, y: 0, vx: 0, vy: 0, turnRate: 0, maxHp: 0 };
  }

  /** Снимок игрока для оружия. */
  getPlayerSnapshot(): PlayerSnapshot {
    const ref = this.ecs.playerRef();
    return ref
      ? {
          x: ref.position.x,
          y: ref.position.y,
          vx: ref.velocity.vx,
          vy: ref.velocity.vy,
          hp: ref.life.remaining,
          maxHp: ref.life.max,
          maxSpeed: this.playerSystem.getMaxSpeed(),
          angle: ref.marker.angle,
        }
      : { x: 0, y: 0, vx: 0, vy: 0, hp: 0, maxHp: 0, maxSpeed: 0, angle: 0 };
  }

  /**
   * Нанести урон якорю-разлому из оружия.
   * Снаряды бьют якоря в CollisionSystem, мгновенные орудия — здесь:
   * оба пути ведут к одному обработчику уничтожения.
   */
  damageAnchor(anchorId: string, dmg: number): void {
    const anchor = this.anchorSystem.getAnchors().find((a) => a.id === anchorId);
    if (!anchor || !anchor.alive) return;
    if (this.anchorSystem.damage(anchorId, dmg)) this.handleAnchorDestroyed(anchor);
  }

  /** Снятый якорь: награда, закрытие разлома и проверка зачистки волны. */
  private handleAnchorDestroyed(anchor: Anchor): void {
    // Снятый якорь закрывает разлом и сразу отдаёт детали: цель
    // должна ощущаться выгодной до конца волны, а не только на финише.
    if (!this.testMode) this.addParts(anchor.reward);
    // Якорь — часть условия зачистки objective-волны. Проверка зачистки
    // обычно приходит из enemy_killed, но игрок может убить всех врагов
    // раньше якорей — тогда последний якорь обязан закрыть волну сам.
    this.waveFlowSystem.checkWaveClear();
    if (this.waveOrchestrator.waveState === "cleared") {
      this.ports.audio.setCombat(false);
    }
  }

  /** Живая связка компонентов игрока. */
  getPlayerWorld(): PlayerRef {
    const ref = this.ecs.playerRef();
    if (ref) return ref;
    throw new Error("playerRef is null while world is active");
  }

  /** Хитбокс игрока в мировых координатах. */
  private getPlayerHitbox(): { x: number; y: number; r: number } {
    const ref = this.ecs.playerRef();
    return ref
      ? { x: ref.position.x, y: ref.position.y, r: ref.radius.r }
      : { x: 0, y: 0, r: PLAYER_HITBOX_RADIUS };
  }

  /** Границы зоны для врагов/констрейнтов. */
  getZoneBounds(): {
    x: number; y: number; radius: number; active: boolean; targetRadius: number;
    shape?: ArenaShape;
  } {
    const z = this.waveOrchestrator.zoneState;
    return {
      x: z.x, y: z.y, radius: z.radius, active: z.active, targetRadius: z.targetRadius,
      shape: z.shape,
    };
  }

  /** Единое мировое сечение кадра (переиспользуемый буфер). */
  buildWorld(): WorldFrame {
    const player = this.ecs.playerRef();
    if (!player) throw new Error("buildWorld: playerRef is null");
    const zoneState = this.waveOrchestrator.zoneState;

    const world = this.worldFrame ?? (this.worldFrame = {
      player,
      enemies: [],
      bullets: [],
      enemyBullets: [],
      pickups: [],
      allyDrones: [],
      beams: [],
      asteroids: [],
      zone: null,
    });

    world.player = player;
    this.ecs.enemies(world.enemies);
    this.ecs.bullets(world.bullets);
    this.ecs.enemyBullets(world.enemyBullets);
    this.ecs.pickups(world.pickups);
    this.ecs.allyDrones(world.allyDrones);
    this.ecs.beams(world.beams);
    this.ecs.asteroids(world.asteroids);
    world.zone = zoneState && zoneState.active ? zoneState : null;

    return world;
  }

  /**
   * Снимок мира для агента игрока.
   *
   * Строится заново каждый тик: агент не должен держать ссылки на ECS
   * и случайно мутировать состояние.
   */
  buildPlayerView(): PlayerView {
    const player = this.getPlayerSnapshot();

    const enemies: PlayerViewEnemy[] = [];
    for (const enemy of this.ecs.enemies()) {
      if (enemy.marker.dead) continue;
      enemies.push({
        x: enemy.position.x,
        y: enemy.position.y,
        vx: enemy.velocity.vx,
        vy: enemy.velocity.vy,
        kind: String(enemy.marker.kind),
        hp: enemy.life.remaining,
      });
    }

    const enemyBullets: PlayerViewBullet[] = [];
    for (const bullet of this.ecs.enemyBullets()) {
      enemyBullets.push({
        x: bullet.position.x,
        y: bullet.position.y,
        vx: bullet.velocity.vx,
        vy: bullet.velocity.vy,
      });
    }

    const zone = this.waveOrchestrator.zoneState;
    return {
      time: this.time,
      player,
      enemies,
      enemyBullets,
      zone:
        zone && zone.active
          ? { x: zone.x, y: zone.y, radius: zone.radius, active: true }
          : null,
    };
  }

  // ============================== Entities ==============================

  /** Заспавнить врага в точке. */
  spawnEnemy(kind: EnemyKind, x: number, y: number, parent: EnemyRef | null): void {
    const playerPos = this.getPlayerPosition();
    this.ecs.spawnEnemy(kind, x, y, parent, playerPos);
  }

  /**
   * Единственный путь урона врагу для оружия и способностей.
   *
   * Публикует `enemy_damaged` — из него симуляция считает нанесённый урон,
   * попадания и разбивку по видам врагов.
   */
  /** Нанести урон врагу; событие `enemy_damaged` публикует EnemyLifecycle. */
  damageEnemy(enemy: EnemyRef, dmg: number): boolean {
    const id = enemy.marker.ecsId;
    if (id === null || id === undefined) return false;
    return this.ecs.damageEnemy(id, dmg);
  }

  /** Зависимости спавна для engine.run(dt). */
  private buildSpawnDeps(): SpawnDependencies {
    const player = this.getPlayerWorld();
    return {
      countdownSystem: this.countdownSystem,
      zoneState: this.waveOrchestrator.zoneState,
      riftField: this.riftField,
      hooks: { onToast: (data) => this.ports.hooks.onToast(data) },
      wave: this.waveOrchestrator.wave,
      killedWave: this.scoringSystem.killedWave,
      playerX: player.position.x,
      playerY: player.position.y,
      // Курс игрока — направление обхода для клещей.
      playerVx: player.velocity.vx,
      playerVy: player.velocity.vy,
      bossInterval: this.params.ascension.bossInterval,
      pincer: this.params.ascension.pincer,
    };
  }

  // ============================== Internal ==============================

  /** Игрок в зоне хотя бы одной живой Глушилки. */
  private isJammedAt(x: number, y: number): boolean {
    for (const enemy of this.ecs.enemies()) {
      if (enemy.marker.dead || enemy.marker.kind !== EnemyKind.Jammer) continue;
      if (Math.hypot(enemy.position.x - x, enemy.position.y - y) <= JAMMER_RADIUS) {
        return true;
      }
    }
    return false;
  }

  /** DeathSystem создаётся на каждый забег: он держит свой таймер анимации. */
  private createDeathSystem(): DeathSystem {
    return new DeathSystem(
      () => this.getPlayerPosition(),
      this.ports.fx ?? this.fx,
      this.ports.audio,
      this.ecs,
      this.scoringSystem,
      {
        onGameOver: () => {
          if (this.singleWaveTest) {
            this.endSingleWaveTest("died");
            return;
          }
          if (!this.testMode) {
            saveBestWave(this.waveOrchestrator.wave, this.ports.storage);
          }
          this.ports.hooks.onGameOver();
        },
        onStats: (score, best, isBest, _wave, kills, time) => {
          // В одиночном тесте экран итогов не нужен: хост вернёт в отладку.
          if (this.singleWaveTest) return;
          const creditsEarned = this.testMode ? 0 : this.awardRunCredits();
          this.ports.hooks.onStats({
            score,
            best,
            isBest,
            wave: this.waveOrchestrator.wave,
            kills,
            time,
            credits: this.creditSystem.getBalance(),
            creditsEarned: Math.max(0, creditsEarned),
          });
        },
      },
      this.rng("fx"),
      () => this.testMode,
    );
  }

  /**
   * Вернуть игрока в отладку после тестовой зачистки.
   * Ждёт выполнения обоих условий: баннер уже был и погас, зона неактивна.
   */
  private finishTestWaveClear(): void {
    if (this.waveOrchestrator.zoneState.active) return;
    this.endSingleWaveTest("cleared");
  }

  /** Завершить одиночный тест уровня ровно один раз. */
  private endSingleWaveTest(reason: "cleared" | "died"): void {
    if (!this.singleWaveTest || this.testLevelEnded) return;
    this.testLevelEnded = true;
    this.testClearPending = false;
    this.testClearBannerShown = false;
    this.ports.hooks.onTestRunEnd?.(reason);
  }

  /** Игровые подписки на событийную шину (звук, волны, пикапы). */
  private setupListeners(): void {
    const bus = this.eventBus;

    this.unsubscribers.push(
      bus.subscribe("wave_started", (event) => {
        if (!this.fsm.is("playing", "active")) return;
        const wave = event.payload.wave;
        const waveType = waveTypeFor(wave);
        // Якоря ставятся не при старте волны, а после активации зоны:
        // до неё у арены нет ни центра, ни радиуса, и якоря оказывались
        // вне зоны, стоило игроку сместиться. Система сама ждёт зону.
        this.anchorSystem.requestSpawn(wave, anchorCountFor(wave));
        this.runStats.waveStartedAt = this.scoringSystem.runTime;
        this.ports.audio.setCombatWave(wave);
        this.ports.audio.setCombat(true);
        this.scoringSystem.setKilledWave(0);
        this.resetWaveEconomy();
        this.spawnSystem.reset();
        const pos = this.getPlayerPosition();
        const total =
          this.spawnSystem.compositionTotal ??
          waveTotalFor(wave, this.params.ascension.bossInterval);
        this.waveOrchestrator.initWave(pos.x, pos.y, wave, total, waveType);
        this.waveOrchestrator.setSpeedMult(this.upgradeSystem.getApplied("speedMult"));
      }),
    );

    this.unsubscribers.push(
      bus.subscribe("game_over", () => {
        this.ports.audio.setCombat(false);
        this.ports.hooks.onToast(null);
        this.fsm.fire("player_died");
        // Рекордер финализирует запись в конце текущего тика, когда
        // tickIndex уже отражает полный тик смерти.
        this.recorder?.onRunEnd("game_over", this);
      }),
    );

    this.unsubscribers.push(
      bus.subscribe("enemy_killed", (event) => {
        if (event.payload.kind === EnemyKind.Boss) this.bossKills++;
        if (event.payload.kind === EnemyKind.Mine) {
          this.detonateMine(event.payload.x, event.payload.y);
        }
        // Достижение проверяется сразу: разблокировка не должна ждать смерти.
        this.syncUnlocks();
        this.waveFlowSystem.checkWaveClear();
        if (this.waveOrchestrator.waveState === "cleared") {
          this.ports.audio.setCombat(false);
        }
      }),
    );

    this.unsubscribers.push(
      bus.subscribe("drone_hit", () => {
        this.ports.audio.playDroneHit();
      }),
    );

    // Любой полученный урон отменяет бонус за чистую зачистку волны.
    this.unsubscribers.push(
      bus.subscribe("player_damaged", () => {
        this.waveDamaged = true;
      }),
    );
    this.unsubscribers.push(
      bus.subscribe("player_zone_damaged", () => {
        this.waveDamaged = true;
      }),
    );

    // Graze — риск, а не просто очки: каждые GRAZE_PARTS_PER_COIN касаний
    // дают деталь, но с потолком на волну.
    this.unsubscribers.push(
      bus.subscribe("bullet_grazed", (event) => {
        this.awardGrazeParts(event.payload.count);
      }),
    );

  }

  /** Выстрел игрока: звук по типу оружия. */
  private onWeaponFired(id: WeaponId): void {
    if (WEAPON_CATALOG[id].fireSound === "droneShot") {
      this.ports.audio.playDroneShot();
    } else {
      this.ports.audio.playShoot();
    }
  }

  /** Детали за касания снарядов: 1 за каждые GRAZE_PARTS_PER_COIN, с потолком на волну. */
  private awardGrazeParts(count: number): void {
    // Касания считаются всегда: кредиты платят за мастерство даже в
    // тестовом забеге, где детали не начисляются.
    this.runStats.grazeCount += count;
    if (this.testMode) return;
    this.grazePartsProgress += count;
    while (
      this.grazePartsProgress >= GRAZE_PARTS_PER_COIN &&
      this.grazePartsAwarded < GRAZE_PARTS_WAVE_CAP
    ) {
      this.grazePartsProgress -= GRAZE_PARTS_PER_COIN;
      this.grazePartsAwarded++;
      this.addParts(1);
    }
  }

  /** Отписаться от событий (уничтожение мира). */
  destroy(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.physics.clear();
  }
}

/** Фабрика мира — единственная точка создания симуляции. */
export function createGameWorld(config: GameWorldConfig): GameWorld {
  // Новый мир — новый ряд id сущностей: прогоны с одним seed должны
  // совпадать не только по поведению, но и по идентификаторам в снимках.
  resetGameEntityIds();
  return new GameWorld(config);
}
