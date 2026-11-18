/* ============================================================
   Barrel re-export for balance modules.
   Import from sub-modules for better tree-shaking.
   ============================================================ */

// Player stats, colors, dashes, starfield, camera, FPS
export * from "./balance/player";

// Перевод скоростей м/с ↔ px/с
export * from "./balance/units";

// Enemy kinds, base defs, mass, AI constants
export * from "./balance/enemies";

// Wave scaling, difficulty curves, pick logic
export * from "./balance/waves";

// Zone constants, expansion, menu animation
export * from "./balance/zones";

// Drop chances, pickup kinds, asteroid kinds
export * from "./balance/drops";

// Pickup catalog and display data
export * from "./balance/pickupCatalog";

// Lead prediction and shot dispersion
export * from "./balance/aiming";

// Hit chances of the player and of enemy turrets
export * from "./balance/accuracy";

// Урон от столкновений: зависимость от скорости сближения
export * from "./balance/impact";

// Виды боссов и числа их боевых фаз
export * from "./balance/bosses";
