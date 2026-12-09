/**
 * RDS Advising Assistant - Web Audio Synthesizer
 * Cross-platform audio synthesizer recreating system chimes (Glass, Ping, Submarine)
 * without external audio files.
 */

(function (root) {
  'use strict';

  let audioCtx = null;
  let keepAliveNode = null;
  let keepAliveGain = null;
  const stateListeners = new Set();

  function audioLog(level, ...args) {
    if (root.RDSApp && typeof root.RDSApp.log === 'function') {
      const fn = level === 'warn' ? root.RDSApp.log.warn : root.RDSApp.log;
      fn(...args);
    }
  }

  function notifyStateChange(state) {
    stateListeners.forEach((cb) => {
      try {
        cb(state);
      } catch (_) {}
    });
  }

  function getAudioContext() {
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        audioCtx = new AudioContextClass();
        audioCtx.addEventListener('statechange', () => {
          notifyStateChange(audioCtx.state);
        });
      }
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().then(() => {
        notifyStateChange(audioCtx.state);
      }).catch(() => {});
    }
    return audioCtx;
  }

  const RDSAudio = {
    /**
     * Recreates macOS 'Glass' chime: High crystal dual-resonance tap.
     */
    playAlert(volume = 0.7) {
      const ctx = getAudioContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(volume * 0.4, now);
      masterGain.connect(ctx.destination);

      // Fundamental and high harmonic frequencies
      [1396, 2093, 2792].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);

        const decay = 0.35 + i * 0.05;
        gain.gain.setValueAtTime(0.5 / (i + 1), now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + decay);

        osc.connect(gain);
        gain.connect(masterGain);

        osc.start(now);
        osc.stop(now + decay);
      });
    },

    /**
     * Recreates macOS 'Ping' chime: Cheerful ascending 3-note bell arpeggio (C6 -> E6 -> G6).
     */
    playSuccess(volume = 0.7) {
      const ctx = getAudioContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(volume * 0.45, now);
      masterGain.connect(ctx.destination);

      const notes = [
        { freq: 1046.5, delay: 0.00, dur: 0.40 }, // C6
        { freq: 1318.5, delay: 0.08, dur: 0.45 }, // E6
        { freq: 1567.98, delay: 0.16, dur: 0.65 } // G6
      ];

      notes.forEach((note) => {
        const startTime = now + note.delay;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(note.freq, startTime);

        gain.gain.setValueAtTime(0.001, startTime);
        gain.gain.linearRampToValueAtTime(0.6, startTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, startTime + note.dur);

        osc.connect(gain);
        gain.connect(masterGain);

        osc.start(startTime);
        osc.stop(startTime + note.dur);
      });
    },

    /**
     * Recreates macOS 'Submarine' sound: Deep resonant submarine tone.
     */
    playFail(volume = 0.7) {
      const ctx = getAudioContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(volume * 0.5, now);
      masterGain.connect(ctx.destination);

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      // Low dive frequency
      osc.frequency.setValueAtTime(260, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.45);

      gain.gain.setValueAtTime(0.4, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);

      // Filter to dampen harsh harmonics
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(450, now);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);

      osc.start(now);
      osc.stop(now + 0.45);
    },

    /**
     * Inspect current Web Audio context state ('running', 'suspended', or 'unavailable').
     */
    getState() {
      const ctx = getAudioContext();
      return ctx ? ctx.state : 'unavailable';
    },

    isSuspended() {
      return this.getState() === 'suspended';
    },

    onStateChange(cb) {
      if (typeof cb === 'function') {
        stateListeners.add(cb);
      }
    },

    /**
     * Must be invoked inside a user gesture handler (click/keydown) to unlock suspended audio.
     */
    async unlockAudio() {
      const ctx = getAudioContext();
      if (!ctx) return false;
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        notifyStateChange(ctx.state);
        return ctx.state === 'running';
      } catch (e) {
        audioLog('warn', '[RDSAudio] Failed to unlock audio context:', e);
        return false;
      }
    },

    /**
     * Inaudible audio keep-alive to prevent Chromium from throttling background tabs.
     * Returns true if AudioContext is actively running, false if suspended awaiting user gesture.
     */
    startKeepAlive() {
      try {
        const ctx = getAudioContext();
        if (!ctx) return false;
        if (!keepAliveNode) {
          keepAliveNode = ctx.createOscillator();
          keepAliveGain = ctx.createGain();

          // 10Hz sub-audible sine wave at virtually 0 gain
          keepAliveNode.type = 'sine';
          keepAliveNode.frequency.setValueAtTime(10, ctx.currentTime);
          keepAliveGain.gain.setValueAtTime(0.000001, ctx.currentTime);

          keepAliveNode.connect(keepAliveGain);
          keepAliveGain.connect(ctx.destination);

          keepAliveNode.start();
          audioLog('log', '[RDSAudio] Inaudible background keep-alive armed (state:', ctx.state, ')');
        }
        return ctx.state === 'running';
      } catch (e) {
        audioLog('warn', '[RDSAudio] Keep-alive init warning:', e);
        return false;
      }
    },

    stopKeepAlive() {
      try {
        if (keepAliveNode) {
          keepAliveNode.stop();
          keepAliveNode.disconnect();
          keepAliveNode = null;
        }
        if (keepAliveGain) {
          keepAliveGain.disconnect();
          keepAliveGain = null;
        }
      } catch (e) {}
    }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RDSAudio;
  } else {
    root.RDSAudio = RDSAudio;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

