/** Return emitter elapsed seconds for automatic or manual updates. */
export function fxmDeltaSeconds(delta, emitter = null) {
  const seconds = emitter?.autoUpdate === true ? PIXI.Ticker.shared.elapsedMS * 0.001 : delta;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

/** Return scaled elapsed seconds from the ticker driving a sprite field. */
export function fxmTickerDeltaSeconds(ticker) {
  const seconds = ticker.deltaMS * 0.001;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

/** Return particle age for respawn detection. */
export function fxmGetParticleAge(particle) {
  return particle?.age;
}

/** Return the next active particle. */
export function fxmNextParticle(particle) {
  return particle?.next ?? null;
}

/** Visit the active population using the bundled emitter 5.x list and count. */
export function fxmForEachEmitterParticle(emitter, callback) {
  const count = emitter?.particleCount;
  if (!Number.isSafeInteger(count) || count <= 0) return;
  let particle = emitter._activeParticlesFirst;
  for (let index = 0; particle && index < count; index++) {
    const next = particle.next;
    callback(particle);
    particle = next;
  }
}

/** Shared particle contracts for extension modules. */
export const particleRuntime = Object.freeze({
  revision: 1,
  deltaSeconds: fxmDeltaSeconds,
  tickerDeltaSeconds: fxmTickerDeltaSeconds,
  getParticleAge: fxmGetParticleAge,
  nextParticle: fxmNextParticle,
  forEachParticle: fxmForEachEmitterParticle,
});
