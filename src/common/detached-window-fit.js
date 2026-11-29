import { logger } from "../logger.js";

/** Shared detached-window sizing with optional position-persistence suspension. */
export const DetachedWindowFitMixin = (Base, persistPosition = false) =>
  class extends Base {
    _fxmIsDetachedHost() {
      const element = this.element ?? null;
      const doc = element?.ownerDocument ?? null;
      return !!this.window?.windowId || !!doc?.body?.classList?.contains?.("detached");
    }

    _fxmHostWindow() {
      const element = this.element ?? null;
      return element?.ownerDocument?.defaultView ?? globalThis.window;
    }

    _fxmUpdateDetachedWindowFit() {
      const element = this.element ?? null;
      if (!element?.classList) return;

      const enabled = this.constructor.FXMASTER_DETACHED_WINDOW_FIT === true && this._fxmIsDetachedHost();
      if (!enabled) {
        this._fxmDisableDetachedWindowFit();
        return;
      }

      if (persistPosition) this._fxmDetachedHostActive = true;
      element.classList.add("fxmaster-detached-fit");
      const win = this._fxmHostWindow();

      if (this._fxmDetachedFitWindow !== win) {
        try {
          this._fxmDetachedFitAbort?.abort?.();
        } catch (err) {
          logger.debug("FXMaster:", err);
        }
        const ac = new AbortController();
        this._fxmDetachedFitAbort = ac;
        this._fxmDetachedFitWindow = win;
        win.addEventListener("resize", () => this._fxmApplyDetachedWindowFit(), { passive: true, signal: ac.signal });
      }

      this._fxmApplyDetachedWindowFit();
    }

    _fxmApplyDetachedWindowFit() {
      if (this.constructor.FXMASTER_DETACHED_WINDOW_FIT !== true || !this._fxmIsDetachedHost()) return;
      const win = this._fxmHostWindow();
      const width = Math.max(320, Math.floor(win?.innerWidth ?? 0));
      const height = Math.max(240, Math.floor(win?.innerHeight ?? 0));
      if (persistPosition) this._fxmSuspendPositionPersistence = true;
      try {
        this.setPosition?.({ top: 0, left: 0, width, height });
      } catch (err) {
        logger.debug("FXMaster:", err);
      } finally {
        if (persistPosition) this._fxmSuspendPositionPersistence = false;
      }
    }

    _fxmDisableDetachedWindowFit() {
      const element = this.element ?? null;
      element?.classList?.remove?.("fxmaster-detached-fit");
      try {
        this._fxmDetachedFitAbort?.abort?.();
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
      this._fxmDetachedFitAbort = null;
      this._fxmDetachedFitWindow = null;
    }
  };
