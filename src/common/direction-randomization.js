import { shortestDirectionDeltaDegrees, smoothDirectionBlend } from "./synchronized-direction.js";
import { clampRange as clamp, normalizeDirectionDegrees } from "../utils/math.js";

const DEFAULT_CHANGE_TIME_SECONDS = 8;
const DEFAULT_CHANGE_RADIUS = 1;
export const MAX_RANDOM_SWING_DEGREES = 180;
const MIN_TRANSITION_MS = 1400;
const MAX_TRANSITION_MS = 14000;

function nowMs() {
  return globalThis.performance?.now?.() ?? Date.now();
}

/** Sample a signed turn within both limits before normalizing the heading. */
function randomTurn(base, current, amount, changeRadius) {
  const maxTurn = MAX_RANDOM_SWING_DEGREES * changeRadius;
  if (amount === 1) return (Math.random() * 2 - 1) * maxTurn;

  const deviation = MAX_RANDOM_SWING_DEGREES * amount;
  const offset = shortestDirectionDeltaDegrees(base, current);
  const min = Math.max(-maxTurn, -deviation - offset);
  const max = Math.min(maxTurn, deviation - offset);
  return min + Math.random() * (max - min);
}

function clampToRandomizationEnvelope(direction, baseDirection, amount) {
  const radius = MAX_RANDOM_SWING_DEGREES * clamp(amount, 0, 1, 0);
  const delta = shortestDirectionDeltaDegrees(baseDirection, direction);
  return normalizeDirectionDegrees(baseDirection + Math.max(-radius, Math.min(radius, delta)), baseDirection);
}

function transitionDurationMs(changeTime, delta) {
  const timeMs = Math.max(1, Number(changeTime) || DEFAULT_CHANGE_TIME_SECONDS) * 1000;
  const angleMs = Math.abs(Number(delta) || 0) * 95;
  return Math.max(MIN_TRANSITION_MS, Math.min(MAX_TRANSITION_MS, Math.max(timeMs * 0.82, angleMs)));
}

export class SmoothDirectionRandomizer {
  constructor({
    direction = 0,
    amount = 0,
    changeTime = DEFAULT_CHANGE_TIME_SECONDS,
    changeRadius = DEFAULT_CHANGE_RADIUS,
  } = {}) {
    this.baseDirection = normalizeDirectionDegrees(direction, 0);
    this.amount = clamp(amount, 0, 1, 0);
    this.changeTime = clamp(changeTime, 1, 60, DEFAULT_CHANGE_TIME_SECONDS);
    this.changeRadius = clamp(changeRadius, 0, 1, DEFAULT_CHANGE_RADIUS);
    this.currentDirection = this.baseDirection;
    this.startDirection = this.baseDirection;
    this.turnDegrees = 0;
    this.transitionStarted = nowMs();
    this.transitionDuration = 0;
    this.nextChange = this.transitionStarted;
  }

  get targetDirection() {
    return normalizeDirectionDegrees(this.startDirection + this.turnDegrees);
  }

  configure({
    direction = this.baseDirection,
    amount = this.amount,
    changeTime = this.changeTime,
    changeRadius = this.changeRadius,
  } = {}) {
    const previousBaseDirection = this.baseDirection;
    const oldAmount = this.amount;
    const oldTime = this.changeTime;
    const oldRadius = this.changeRadius;
    this.baseDirection = normalizeDirectionDegrees(direction, this.baseDirection);
    this.amount = clamp(amount, 0, 1, this.amount);
    this.changeTime = clamp(changeTime, 1, 60, this.changeTime);
    this.changeRadius = clamp(changeRadius, 0, 1, this.changeRadius);

    if (this.amount <= 0.001 || this.changeRadius === 0) {
      this.currentDirection = this.baseDirection;
      this.startDirection = this.baseDirection;
      this.turnDegrees = 0;
      this.transitionStarted = nowMs();
      this.transitionDuration = 0;
      this.nextChange = this.transitionStarted;
      return;
    }

    const baseDelta = shortestDirectionDeltaDegrees(previousBaseDirection, this.baseDirection);
    if (Math.abs(baseDelta) > 0.001) {
      this.currentDirection = normalizeDirectionDegrees(this.currentDirection + baseDelta, this.baseDirection);
      this.startDirection = normalizeDirectionDegrees(this.startDirection + baseDelta, this.baseDirection);
    }
    if (this.amount !== oldAmount || this.changeTime !== oldTime || this.changeRadius !== oldRadius) {
      this.currentDirection = clampToRandomizationEnvelope(this.currentDirection, this.baseDirection, this.amount);
      this.startDirection = this.currentDirection;
      this.turnDegrees = 0;
      this.nextChange = nowMs();
    }
  }

  update(timestamp = nowMs()) {
    if (this.amount <= 0.001 || this.changeRadius === 0) {
      this.currentDirection = this.baseDirection;
      return this.currentDirection;
    }

    if (timestamp >= this.nextChange) {
      this.startDirection = this.targetDirection;
      this.turnDegrees = randomTurn(this.baseDirection, this.startDirection, this.amount, this.changeRadius);
      this.transitionStarted = timestamp;
      this.transitionDuration = transitionDurationMs(this.changeTime, this.turnDegrees);
      this.nextChange = timestamp + Math.max(this.changeTime * 1000, this.transitionDuration + 250);
    }

    const elapsed = timestamp - this.transitionStarted;
    const blend = this.transitionDuration > 0 ? smoothDirectionBlend(elapsed / this.transitionDuration) : 1;
    this.currentDirection = normalizeDirectionDegrees(this.startDirection + this.turnDegrees * blend);
    return this.currentDirection;
  }
}
