/**
 * renderer.js — Electron Renderer Process Script
 *
 * This file handles the Pomodoro app's "frontend logic": timer, state transitions,
 * UI updates, and communication with the main process.
 * The main process (main.js) handles data persistence, system tray, system notifications, etc.;
 * this file communicates with the main process via window.electronAPI exposed by preload.
 */

// ─────────────────────────────────────────────
// Section 1: State Enum — which phase is the Pomodoro currently in?
// ─────────────────────────────────────────────
const State = {
  IDLE: 'idle',                 // Idle: not started or has been reset
  WORK: 'work',                 // Work phase (focus timer)
  SHORT_BREAK: 'short_break',   // Short break
  LONG_BREAK: 'long_break'      // Long break (triggered after N pomodoros completed)
};

// ─────────────────────────────────────────────
// Section 2: Core Class — PomodoroTimer
// ─────────────────────────────────────────────
class PomodoroTimer {
  constructor() {
    // ── 2.1 Bind DOM Elements (Timer Main UI) ──
    this.timerTime = document.getElementById('timerTime');             // Large time text, e.g. "25:00"
    this.timerLabel = document.getElementById('timerLabel');           // Status label, e.g. "Working"
    this.ringProgress = document.getElementById('ringProgress');       // SVG circular progress ring
    this.startBtn = document.getElementById('startBtn');               // Start / Pause button
    this.resetBtn = document.getElementById('resetBtn');               // Reset button
    this.skipBtn = document.getElementById('skipBtn');                 // Skip current phase
    this.pomodoroIndicators = document.getElementById('pomodoroIndicators'); // Pomodoro progress dots

    // ── 2.2 Stats Panel DOM ──
    this.todayPomodoros = document.getElementById('todayPomodoros');   // Today's completed pomodoros
    this.todayMinutes = document.getElementById('todayMinutes');       // Today's focus minutes
    this.streakDays = document.getElementById('streakDays');           // Consecutive streak days

    // ── 2.3 Settings Panel Sliders ──
    this.workDurationSlider = document.getElementById('workDuration');
    this.shortBreakSlider = document.getElementById('shortBreakDuration');
    this.longBreakSlider = document.getElementById('longBreakDuration');
    this.intervalSlider = document.getElementById('longBreakInterval');

    // Circle radius is 90, circumference is used for stroke-dashoffset progress calculation
    this.circumference = 2 * Math.PI * 90;

    // ── 2.4 Runtime State (in memory, some synced to main process) ──
    this.state = State.IDLE;           // Current phase
    this.isRunning = false;            // Whether timer is running (including paused state)
    this.isPaused = false;             // Whether paused
    this.remainingSeconds = 0;         // Remaining seconds in current phase
    this.totalSeconds = 0;             // Total seconds for current phase (used for progress calculation)
    this.completedPomodoros = 0;      // Today's completed pomodoros
    this.todayFocusMinutes = 0;        // Today's cumulative focus minutes
    this.intervalMinutes = null;       // setInterval return value (timer ID)

    // ── 2.5 User Configurable Options (defaults, overridden by main process during init) ──
    this.settings = {
      workDuration: 25,        // Work duration (minutes)
      shortBreakDuration: 5,    // Short break (minutes)
      longBreakDuration: 15,    // Long break (minutes)
      longBreakInterval: 4      // How many pomodoros before a long break
    };

    this.bindEvents();  // Register button, slider, and other event listeners
    this.init();       // Async load persisted data and render initial UI
  }

  /**
   * Initialization: Read settings and stats from main process, restore UI,
   * and listen for tray menu operations
   */
  async init() {
    const data = await window.electronAPI.getSettings();

    // Override defaults with data from disk/main process
    this.settings.workDuration = data.workDuration;
    this.settings.shortBreakDuration = data.shortBreakDuration;
    this.settings.longBreakDuration = data.longBreakDuration;
    this.settings.longBreakInterval = data.longBreakInterval;
    this.completedPomodoros = data.completedPomodoros || 0;
    this.todayFocusMinutes = data.totalFocusMinutes || 0;

    this.updateSettingsUI();  // Sync sliders and text
    this.updateStatsUI();     // Sync stats numbers
    this.updateIndicators();  // Sync pomodoro dot progress

    // Idle state shows work duration by default
    this.setDuration(this.settings.workDuration);
    this.updateDisplay();

    // When tray menu "Start/Pause" or "Reset" is clicked, main process calls back here via IPC
    window.electronAPI.onTrayToggle(() => this.toggle());
    window.electronAPI.onTrayReset(() => this.reset());
  }

  /**
   * Bind all user interaction events
   */
  bindEvents() {
    this.startBtn.addEventListener('click', () => this.toggle());
    this.resetBtn.addEventListener('click', () => this.reset());
    this.skipBtn.addEventListener('click', () => this.skip());

    // Work duration slider: only updates countdown preview in real-time when IDLE
    this.workDurationSlider.addEventListener('input', (e) => {
      this.settings.workDuration = parseInt(e.target.value);
      document.getElementById('workDurationValue').textContent = `${this.settings.workDuration} 分钟`;
      if (this.state === State.IDLE) {
        this.setDuration(this.settings.workDuration);
        this.updateDisplay();
      }
      this.saveSettings();
    });

    this.shortBreakSlider.addEventListener('input', (e) => {
      this.settings.shortBreakDuration = parseInt(e.target.value);
      document.getElementById('shortBreakValue').textContent = `${this.settings.shortBreakDuration} 分钟`;
      if (this.state === State.IDLE) {
        this.setDuration(this.settings.shortBreakDuration);
        this.updateDisplay();
      }
      this.saveSettings();
    });

    this.longBreakSlider.addEventListener('input', (e) => {
      this.settings.longBreakDuration = parseInt(e.target.value);
      document.getElementById('longBreakValue').textContent = `${this.settings.longBreakDuration} 分钟`;
      if (this.state === State.IDLE) {
        this.setDuration(this.settings.longBreakDuration);
        this.updateDisplay();
      }
      this.saveSettings();
    });

    // Long break interval: only affects dot count and cycle logic, doesn't change current countdown (unless IDLE)
    this.intervalSlider.addEventListener('input', (e) => {
      this.settings.longBreakInterval = parseInt(e.target.value);
      document.getElementById('intervalValue').textContent = `${this.settings.longBreakInterval} 个番茄`;
      this.updateIndicators();
      this.saveSettings();
    });
  }

  /** Sync settings to sliders and labels in the settings panel */
  updateSettingsUI() {
    this.workDurationSlider.value = this.settings.workDuration;
    document.getElementById('workDurationValue').textContent = `${this.settings.workDuration} 分钟`;

    this.shortBreakSlider.value = this.settings.shortBreakDuration;
    document.getElementById('shortBreakValue').textContent = `${this.settings.shortBreakDuration} 分钟`;

    this.longBreakSlider.value = this.settings.longBreakDuration;
    document.getElementById('longBreakValue').textContent = `${this.settings.longBreakDuration} 分钟`;

    this.intervalSlider.value = this.settings.longBreakInterval;
    document.getElementById('intervalValue').textContent = `${this.settings.longBreakInterval} 个番茄`;
  }

  /** Refresh stats area: today's pomodoros, focus minutes, consecutive days */
  updateStatsUI() {
    this.todayPomodoros.textContent = this.completedPomodoros;
    this.todayMinutes.textContent = this.todayFocusMinutes;
    this.streakDays.textContent = this.getStats()?.streakDays || 0;
  }

  /**
   * Read extended stats like streak.
   * Note: streakDays is actually written by main process to DOM; here we just read back existing text (simplified implementation)
   */
  getStats() {
    return { streakDays: parseInt(this.streakDays.textContent) || 0 };
  }

  /**
   * Update pomodoro progress indicators (a row of small dots)
   * Logic: completedPomodoros % longBreakInterval indicates how many completed in current cycle
   */
  updateIndicators() {
    const indicators = this.pomodoroIndicators.querySelectorAll('.indicator');
    const cyclePosition = this.completedPomodoros % this.settings.longBreakInterval;

    indicators.forEach((ind, i) => {
      ind.classList.remove('completed', 'current');
      if (i < cyclePosition) {
        ind.classList.add('completed'); // Completed pomodoros in current cycle
      } else if (i === cyclePosition && this.state === State.WORK && !this.isPaused) {
        ind.classList.add('current');   // Currently in-progress pomodoro
      }
    });
  }

  /** Set totalSeconds and remainingSeconds for this phase based on minutes */
  setDuration(minutes) {
    this.totalSeconds = minutes * 60;
    this.remainingSeconds = this.totalSeconds;
  }

  /**
   * Unified UI refresh: time, ring, label, buttons, card styles, system tray
   * Almost all state changes call this method
   */
  updateDisplay() {
    // Format MM:SS
    const minutes = Math.floor(this.remainingSeconds / 60);
    const seconds = this.remainingSeconds % 60;
    this.timerTime.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

    // Ring: progress from 0 (just started) to 1 (about to end)
    const progress = 1 - (this.remainingSeconds / this.totalSeconds);
    const offset = this.circumference * (1 - progress);
    this.ringProgress.style.strokeDasharray = `${this.circumference}`;
    this.ringProgress.style.strokeDashoffset = offset;

    const stateMessages = {
      [State.IDLE]: 'Ready',
      [State.WORK]: 'Working',
      [State.SHORT_BREAK]: 'Short Break',
      [State.LONG_BREAK]: 'Long Break'
    };
    this.timerLabel.textContent = stateMessages[this.state];

    // Switch ring CSS color class for break phases
    this.ringProgress.classList.remove('break', 'long-break');
    if (this.state === State.SHORT_BREAK) {
      this.ringProgress.classList.add('break');
    } else if (this.state === State.LONG_BREAK) {
      this.ringProgress.classList.add('long-break');
    }

    // Running and not paused → show "Pause"; otherwise show "Start"
    this.startBtn.textContent = this.isRunning && !this.isPaused ? 'Pause' : 'Start';
    this.startBtn.classList.toggle('paused', this.isPaused);

    // Add state-work / state-short-break etc. class to timer card for CSS theme colors
    document.querySelector('.timer-card').className = 'timer-card';
    if (this.state !== State.IDLE) {
      document.querySelector('.timer-card').classList.add(`state-${this.state.replace('_', '-')}`);
    }

    // Sync system tray icon color and tooltip
    const colors = {
      [State.IDLE]: '#95A5A6',
      [State.WORK]: '#E74C3C',
      [State.SHORT_BREAK]: '#27AE60',
      [State.LONG_BREAK]: '#3498DB'
    };

    window.electronAPI.updateTray({
      isRunning: this.isRunning,
      isPaused: this.isPaused,
      tooltip: `Pomodoro - ${stateMessages[this.state]} ${this.timerTime.textContent}`,
      color: colors[this.state]
    });
  }

  /**
   * Unified entry point for start/pause/resume (shared by button and tray)
   * IDLE → Start Work | Running → Pause | Paused → Resume
   */
  toggle() {
    if (this.state === State.IDLE) {
      this.startWork();
    } else if (this.isRunning && !this.isPaused) {
      this.pause();
    } else {
      this.resume();
    }
  }

  /** Enter work phase from idle or after break ends */
  startWork() {
    this.state = State.WORK;
    this.isRunning = true;
    this.isPaused = false;
    this.setDuration(this.settings.workDuration);
    this.updateDisplay();
    this.updateIndicators();
    this.startInterval();
  }

  /** Pause: clear timer, preserve remainingSeconds */
  pause() {
    this.isPaused = true;
    this.clearInterval();
    this.updateDisplay();
  }

  /** Resume: restart second-level timer */
  resume() {
    this.isPaused = false;
    this.updateDisplay();
    this.startInterval();
  }

  /** Reset to IDLE, restore default work duration display */
  reset() {
    this.clearInterval();
    this.state = State.IDLE;
    this.isRunning = false;
    this.isPaused = false;
    this.setDuration(this.settings.workDuration);
    this.updateDisplay();
    this.updateIndicators();
  }

  /**
   * Skip current phase
   * - Skip during work → doesn't count as completed, directly enters break
   * - Skip during break → directly starts new work cycle
   */
  skip() {
    this.clearInterval();

    if (this.state === State.WORK) {
      this.startBreak();
    } else {
      this.startWork();
    }
  }

  /**
   * Enter break phase
   * Determine long/short break: when completedPomodoros is a multiple of longBreakInterval → long break
   * Example: interval=4, long break after completing 4th, 8th, 12th... pomodoro
   */
  startBreak() {
    const isLongBreak = (this.completedPomodoros % this.settings.longBreakInterval) === 0;

    if (isLongBreak) {
      this.state = State.LONG_BREAK;
      this.setDuration(this.settings.longBreakDuration);
    } else {
      this.state = State.SHORT_BREAK;
      this.setDuration(this.settings.shortBreakDuration);
    }

    this.isRunning = true;
    this.isPaused = false;
    this.updateDisplay();
    this.updateIndicators();
    this.startInterval();
  }

  /**
   * Called when countdown reaches zero
   * Work complete → count+1, save, notify, auto-break
   * Break complete → auto-start next work cycle
   */
  complete() {
    this.clearInterval();

    if (this.state === State.WORK) {
      this.completedPomodoros++;
      this.todayFocusMinutes += this.settings.workDuration;

      // Notify main process to persist today's stats
      window.electronAPI.updateStats({
        completedPomodoros: this.completedPomodoros,
        totalFocusMinutes: this.todayFocusMinutes
      });

      this.updateStatsUI();
      this.updateIndicators();

      const isLongBreak = (this.completedPomodoros % this.settings.longBreakInterval) === 0;
      const message = isLongBreak
        ? `Great job! Completed ${this.settings.longBreakInterval} pomodoros, time for a long break!`
        : 'Take a break, keep it up!';

      window.electronAPI.showNotification('🍅 Pomodoro Complete!', message);

      this.startBreak();
    } else {
      // Short break or long break ended
      this.startWork();
    }
  }

  /** Tick every second, decrement remaining seconds; call complete when reaching 0 */
  startInterval() {
    this.intervalMinutes = setInterval(() => {
      if (this.remainingSeconds > 0) {
        this.remainingSeconds--;
        this.updateDisplay();
      } else {
        this.complete();
      }
    }, 1000);
  }

  /** Clear second-level timer to prevent duplicate intervals or memory leaks */
  clearInterval() {
    if (this.intervalMinutes) {
      clearInterval(this.intervalMinutes);
      this.intervalMinutes = null;
    }
  }

  /** When settings change, write to main process (persist to local file) */
  async saveSettings() {
    await window.electronAPI.saveSettings(this.settings);
  }
}

// ─────────────────────────────────────────────
// Section 3: Entry Point — Instantiate PomodoroTimer after DOM loads
// ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  new PomodoroTimer();
});
