/**
 * Collision constants used across collision modules.
 */

import { mpsToPx } from "../balance/units";

export const BULLET_DAMAGE_ASTEROID = 500;
export const PLAYER_ASTEROID_DAMAGE = 20;
/** Потолок скорости после столкновения, м/с. */
export const MAX_VELOCITY = mpsToPx(400);
export const DRONE_PROXIMITY = 10;
