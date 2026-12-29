import {
  CHANNEL_META,
  CHARGE_CATALOG,
  MATERIAL_CONFIGS,
  type ChargeChannel,
  type ChargeType,
  type ContractSpec,
  type GradeResult,
  type HoverInfo,
  type SandboxConfig,
  type SimulationPhase,
} from '../types';

export interface HudCallbacks {
  onSelectChargeType: (type: ChargeType) => void;
  onSelectChannel: (channel: ChargeChannel) => void;
  onChangeChannelDelay: (channel: ChargeChannel, delaySec: number) => void;
  onDetonate: () => void;
  onReset: () => void;
  onClearCharges: () => void;
  onToggleXRay: () => void;
  onToggleSlowMo: () => void;
  onToggleMute: () => void;
  onToggleInstantFire: () => void;
  onToggleFlipKicker: () => void;
  onSelectCameraPreset: (index: 0 | 1 | 2) => void;
  onSelectContract: (contractId: string) => void;
  onNextContract: () => void;
  onSandboxUpdate: (config: SandboxConfig, rebuild: boolean) => void;
  onForceSettle: () => void;
}

export interface HudState {
  phase: SimulationPhase;
  selectedChargeType: ChargeType;
  selectedChannel: ChargeChannel;
  channelDelays: [number, number, number, number];
  chargeCountsByChannel: [number, number, number, number];
  spentBudget: number;
  totalCharges: number;
  xrayEnabled: boolean;
  slowMoEnabled: boolean;
  muted: boolean;
  instantFire: boolean;
  flipKicker: boolean;
  activeCameraPreset: 0 | 1 | 2;
  countdownText: string | null;
}

const STAR_SVG =
  '<svg class="pd-star-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.4l2.86 5.79 6.39.93-4.62 4.51 1.09 6.36L12 16.99l-5.72 3 1.09-6.36-4.62-4.51 6.39-.93L12 2.4z"/></svg>';

const SPEAKER_ON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';

const SPEAKER_OFF_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';

const CHEVRON_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';

const CHARGE_ORDER: readonly ChargeType[] = ['c4', 'shaped', 'kicker'];

const CHARGE_SHORT_LABELS: Record<ChargeType, string> = {
  c4: 'C4 Breacher',
  shaped: 'Shaped Cutter',
  kicker: 'Dir. Kicker',
};

const GRAVITY_PRESETS: readonly { label: string; value: number }[] = [
  { label: 'Moon 1.6g', value: 1.62 },
  { label: 'Earth 9.8g', value: 9.81 },
  { label: 'Heavy 19.6g', value: 19.62 },
];

function formatMoney(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stressColor(ratio: number): string {
  if (ratio >= 0.9) return '#EF4444';
  if (ratio >= 0.7) return '#FACC15';
  if (ratio >= 0.4) return '#22C55E';
  return '#38BDF8';
}

function capitalize(str: string): string {
  return str.length > 0 ? str[0].toUpperCase() + str.slice(1) : str;
}

/**
 * Engineering HUD controller for Precision Demolition.
 * Pure DOM implementation with cached telemetry writes for locked 60 FPS updates.
 */
export class HudController {
  private readonly root: HTMLDivElement;
  private readonly callbacks: HudCallbacks;

  private contracts: ContractSpec[] = [];
  private activeContract: ContractSpec | null = null;
  private starsByContract: Record<string, number> = {};
  private lastState: HudState | null = null;
  private sandboxConfig: SandboxConfig = {
    preset: 'tower',
    gridWidth: 4,
    gridDepth: 4,
    floors: 6,
    gravity: 9.81,
  };

  private contractDrawerOpen = false;
  private helpOpen = false;
  private showTelemetryDetails = true;

  // Cached formatted values to avoid redundant DOM writes
  private lastClearanceText = '';
  private lastClearanceScale = -1;
  private lastClearancePass = false;
  private lastCollateralText = '';
  private lastCollateralAlert = false;
  private lastPerfText = '';
  private lastHoverMemberId = -1;
  private lastHoverLoadPct = -1;
  private lastHoverHint = '';
  private lastEvalVisible = false;

  private readonly toastTimers = new Set<number>();

  // Top-left refs
  private readonly contractTriggerBtn: HTMLButtonElement;
  private readonly contractBadgeEl: HTMLSpanElement;
  private readonly contractDrawerEl: HTMLDivElement;
  private readonly contractListEl: HTMLDivElement;
  private readonly missionTitleEl: HTMLHeadingElement;
  private readonly missionSubtitleEl: HTMLParagraphElement;
  private readonly missionBriefEl: HTMLParagraphElement;
  private readonly clearanceLabelEl: HTMLSpanElement;
  private readonly clearanceValEl: HTMLSpanElement;
  private readonly clearanceFillEl: HTMLDivElement;
  private readonly clearanceTickEl: HTMLDivElement;
  private readonly collateralBoxEl: HTMLDivElement;
  private readonly collateralTagEl: HTMLSpanElement;
  private readonly collateralValEl: HTMLSpanElement;
  private readonly budgetValEl: HTMLSpanElement;
  private readonly budgetSubEl: HTMLSpanElement;

  // Sandbox drawer refs
  private readonly sandboxDrawerEl: HTMLDivElement;
  private readonly sandboxPresetBtns: Map<SandboxConfig['preset'], HTMLButtonElement>;
  private readonly sandboxWidthInput: HTMLInputElement;
  private readonly sandboxDepthInput: HTMLInputElement;
  private readonly sandboxFloorsInput: HTMLInputElement;
  private readonly sandboxWidthVal: HTMLSpanElement;
  private readonly sandboxDepthVal: HTMLSpanElement;
  private readonly sandboxFloorsVal: HTMLSpanElement;
  private readonly sandboxGravityBtns: { btn: HTMLButtonElement; value: number }[];
  private readonly sandboxSlidersWrap: HTMLDivElement;

  // Top-right refs
  private readonly cameraBtns: [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
  private readonly xrayBtn: HTMLButtonElement;
  private readonly xrayLegendEl: HTMLDivElement;
  private readonly slowMoBtn: HTMLButtonElement;
  private readonly fireModeBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly perfToggleBtn: HTMLButtonElement;
  private readonly helpBtn: HTMLButtonElement;
  private readonly helpPopoverEl: HTMLDivElement;

  // Center banner refs
  private readonly countdownNumEl: HTMLDivElement;
  private readonly statusPillEl: HTMLDivElement;
  private readonly statusTextEl: HTMLSpanElement;
  private readonly evalNowBtn: HTMLButtonElement;

  // Hover tooltip refs
  private readonly hoverEl: HTMLDivElement;
  private readonly hoverTitleEl: HTMLDivElement;
  private readonly hoverMassEl: HTMLDivElement;
  private readonly hoverLoadTextEl: HTMLSpanElement;
  private readonly hoverLoadFillEl: HTMLDivElement;
  private readonly hoverHintEl: HTMLDivElement;

  // Bottom command deck refs
  private readonly chargeBtns: Map<ChargeType, HTMLButtonElement>;
  private readonly clearAllBtn: HTMLButtonElement;
  private readonly flipKickerBtn: HTMLButtonElement;
  private readonly channelCards: HTMLDivElement[] = [];
  private readonly channelCounts: HTMLSpanElement[] = [];
  private readonly channelSliders: HTMLInputElement[] = [];
  private readonly channelReadouts: HTMLDivElement[] = [];
  private readonly detonateBtn: HTMLButtonElement;
  private readonly detonateLabelEl: HTMLSpanElement;
  private readonly detonateSubEl: HTMLSpanElement;
  private readonly resetBtn: HTMLButtonElement;

  // Debrief modal refs
  private readonly modalBackdropEl: HTMLDivElement;
  private readonly modalBannerEl: HTMLDivElement;
  private readonly modalVerdictEl: HTMLHeadingElement;
  private readonly modalSubtitleEl: HTMLParagraphElement;
  private readonly modalStarsEl: HTMLDivElement;
  private readonly modalMetricsEl: HTMLDivElement;
  private readonly modalFailureBoxEl: HTMLDivElement;
  private readonly modalRetryBtn: HTMLButtonElement;
  private readonly modalNextBtn: HTMLButtonElement;
  private readonly modalSelectBtn: HTMLButtonElement;

  // Toast stack
  private readonly toastStackEl: HTMLDivElement;

  // Bound document handlers
  private readonly handleDocClick: (ev: MouseEvent) => void;
  private readonly handleDocKeyDown: (ev: KeyboardEvent) => void;

  constructor(container: HTMLElement, callbacks: HudCallbacks) {
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'pd-hud';
    this.root.innerHTML = this.buildMarkup();
    container.appendChild(this.root);

    // Query helper
    const q = <T extends HTMLElement>(sel: string): T => {
      const el = this.root.querySelector(sel);
      if (!el) throw new Error(`HUD element missing: ${sel}`);
      return el as T;
    };

    // Top-left
    this.contractTriggerBtn = q('[data-el="contract-trigger"]');
    this.contractBadgeEl = q('[data-el="contract-badge"]');
    this.contractDrawerEl = q('[data-el="contract-drawer"]');
    this.contractListEl = q('[data-el="contract-list"]');
    this.missionTitleEl = q('[data-el="mission-title"]');
    this.missionSubtitleEl = q('[data-el="mission-subtitle"]');
    this.missionBriefEl = q('[data-el="mission-brief"]');
    this.clearanceLabelEl = q('[data-el="clearance-label"]');
    this.clearanceValEl = q('[data-el="clearance-val"]');
    this.clearanceFillEl = q('[data-el="clearance-fill"]');
    this.clearanceTickEl = q('[data-el="clearance-tick"]');
    this.collateralBoxEl = q('[data-el="collateral-box"]');
    this.collateralTagEl = q('[data-el="collateral-tag"]');
    this.collateralValEl = q('[data-el="collateral-val"]');
    this.budgetValEl = q('[data-el="budget-val"]');
    this.budgetSubEl = q('[data-el="budget-sub"]');

    // Sandbox
    this.sandboxDrawerEl = q('[data-el="sandbox-drawer"]');
    this.sandboxSlidersWrap = q('[data-el="sandbox-sliders"]');
    this.sandboxWidthInput = q('[data-el="sb-width"]');
    this.sandboxDepthInput = q('[data-el="sb-depth"]');
    this.sandboxFloorsInput = q('[data-el="sb-floors"]');
    this.sandboxWidthVal = q('[data-el="sb-width-val"]');
    this.sandboxDepthVal = q('[data-el="sb-depth-val"]');
    this.sandboxFloorsVal = q('[data-el="sb-floors-val"]');
    this.sandboxPresetBtns = new Map();
    (['tower', 'bridge', 'silos', 'custom'] as const).forEach((preset) => {
      const btn = q<HTMLButtonElement>(`[data-sb-preset="${preset}"]`);
      this.sandboxPresetBtns.set(preset, btn);
    });
    this.sandboxGravityBtns = GRAVITY_PRESETS.map((gp, idx) => ({
      btn: q<HTMLButtonElement>(`[data-sb-grav="${idx}"]`),
      value: gp.value,
    }));

    // Top-right
    this.cameraBtns = [
      q('[data-cam="0"]'),
      q('[data-cam="1"]'),
      q('[data-cam="2"]'),
    ];
    this.xrayBtn = q('[data-el="btn-xray"]');
    this.xrayLegendEl = q('[data-el="xray-legend"]');
    this.slowMoBtn = q('[data-el="btn-slowmo"]');
    this.fireModeBtn = q('[data-el="btn-firemode"]');
    this.muteBtn = q('[data-el="btn-mute"]');
    this.perfToggleBtn = q('[data-el="btn-perf"]');
    this.helpBtn = q('[data-el="btn-help"]');
    this.helpPopoverEl = q('[data-el="help-popover"]');

    // Center banner
    this.countdownNumEl = q('[data-el="countdown-num"]');
    this.statusPillEl = q('[data-el="status-pill"]');
    this.statusTextEl = q('[data-el="status-text"]');
    this.evalNowBtn = q('[data-el="btn-eval-now"]');

    // Hover tooltip
    this.hoverEl = q('[data-el="hover-tooltip"]');
    this.hoverTitleEl = q('[data-el="hover-title"]');
    this.hoverMassEl = q('[data-el="hover-mass"]');
    this.hoverLoadTextEl = q('[data-el="hover-load-text"]');
    this.hoverLoadFillEl = q('[data-el="hover-load-fill"]');
    this.hoverHintEl = q('[data-el="hover-hint"]');

    // Command deck
    this.chargeBtns = new Map();
    CHARGE_ORDER.forEach((type) => {
      this.chargeBtns.set(type, q<HTMLButtonElement>(`[data-charge="${type}"]`));
    });
    this.clearAllBtn = q('[data-el="btn-clear"]');
    this.flipKickerBtn = q('[data-el="btn-flip"]');
    for (let i = 0; i < 4; i++) {
      this.channelCards.push(q(`[data-ch-card="${i}"]`));
      this.channelCounts.push(q(`[data-ch-count="${i}"]`));
      this.channelSliders.push(q(`[data-ch-slider="${i}"]`));
      this.channelReadouts.push(q(`[data-ch-readout="${i}"]`));
    }
    this.detonateBtn = q('[data-el="btn-detonate"]');
    this.detonateLabelEl = q('[data-el="detonate-label"]');
    this.detonateSubEl = q('[data-el="detonate-sub"]');
    this.resetBtn = q('[data-el="btn-reset"]');

    // Debrief modal
    this.modalBackdropEl = q('[data-el="modal-backdrop"]');
    this.modalBannerEl = q('[data-el="modal-banner"]');
    this.modalVerdictEl = q('[data-el="modal-verdict"]');
    this.modalSubtitleEl = q('[data-el="modal-subtitle"]');
    this.modalStarsEl = q('[data-el="modal-stars"]');
    this.modalMetricsEl = q('[data-el="modal-metrics"]');
    this.modalFailureBoxEl = q('[data-el="modal-failure"]');
    this.modalRetryBtn = q('[data-el="modal-retry"]');
    this.modalNextBtn = q('[data-el="modal-next"]');
    this.modalSelectBtn = q('[data-el="modal-select"]');

    // Toast stack
    this.toastStackEl = q('[data-el="toast-stack"]');

    // Wire events
    this.bindEvents(q);

    this.handleDocClick = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;

      if (
        this.contractDrawerOpen &&
        !this.contractDrawerEl.contains(target) &&
        !this.contractTriggerBtn.contains(target)
      ) {
        this.setContractDrawerOpen(false);
      }

      if (
        this.helpOpen &&
        !this.helpPopoverEl.contains(target) &&
        !this.helpBtn.contains(target)
      ) {
        this.setHelpOpen(false);
      }
    };

    this.handleDocKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (this.contractDrawerOpen) this.setContractDrawerOpen(false);
        if (this.helpOpen) this.setHelpOpen(false);
      }
    };

    document.addEventListener('click', this.handleDocClick);
    document.addEventListener('keydown', this.handleDocKeyDown);
  }

  public setContracts(
    contracts: ContractSpec[],
    activeId: string,
    starsByContract: Record<string, number>
  ): void {
    this.contracts = contracts;
    this.starsByContract = { ...starsByContract };
    this.renderContractList(activeId);

    const active = contracts.find((c) => c.id === activeId);
    if (active) {
      this.setContract(active);
    }
  }

  public setContract(contract: ContractSpec): void {
    this.activeContract = contract;
    this.missionTitleEl.textContent = contract.title;
    this.missionSubtitleEl.textContent = contract.subtitle;
    this.missionBriefEl.textContent = contract.briefing;

    const totalMainContracts = this.contracts.filter((c) => !c.isSandbox).length || 8;
    if (contract.isSandbox) {
      this.contractBadgeEl.textContent = 'SBX';
      this.contractBadgeEl.classList.add('is-sandbox');
      this.sandboxDrawerEl.hidden = false;
      this.clearanceLabelEl.textContent = `Height Cleared (< ${contract.clearanceHeight}m)`;
      this.budgetSubEl.textContent = 'UNLIMITED';
    } else {
      const idx = String(contract.index).padStart(2, '0');
      this.contractBadgeEl.textContent = `${idx}/${String(totalMainContracts).padStart(2, '0')}`;
      this.contractBadgeEl.classList.remove('is-sandbox');
      this.sandboxDrawerEl.hidden = true;
      this.clearanceLabelEl.textContent = `Height Cleared (< ${contract.clearanceHeight}m)`;
      this.budgetSubEl.textContent = `PAR ${formatMoney(contract.parBudget)}`;
    }

    const tickPct = Math.max(0, Math.min(100, contract.clearanceTargetPct));
    this.clearanceTickEl.style.left = `${tickPct}%`;

    // Update camera tooltips with contract preset names
    this.cameraBtns.forEach((btn, idx) => {
      const preset = contract.cameraPresets[idx];
      if (preset) {
        btn.title = `${preset.name} (${idx + 1})`;
      }
    });

    // Re-sync active contract highlight in drawer
    this.contractListEl.querySelectorAll('.pd-contract-item').forEach((node) => {
      const el = node as HTMLButtonElement;
      el.classList.toggle('is-active', el.dataset.contractId === contract.id);
    });

    // Reset cached telemetry display
    this.lastClearanceText = '';
    this.lastClearanceScale = -1;
    this.lastCollateralText = '';
    if (this.lastState) {
      this.updateBudgetDisplay(this.lastState.spentBudget);
    }
  }

  public setState(state: HudState): void {
    this.lastState = state;
    const isBuild = state.phase === 'build';
    const isCountdown = state.phase === 'countdown';
    const isDetonating = state.phase === 'detonating';
    const isSettled = state.phase === 'settled';

    // Charge palette
    this.chargeBtns.forEach((btn, type) => {
      btn.classList.toggle('is-active', state.selectedChargeType === type);
      btn.disabled = !isBuild;
    });
    this.clearAllBtn.disabled = !isBuild || state.totalCharges === 0;
    this.flipKickerBtn.hidden = state.selectedChargeType !== 'kicker';
    this.flipKickerBtn.disabled = !isBuild;
    this.flipKickerBtn.classList.toggle('is-flipped', state.flipKicker);
    this.flipKickerBtn.textContent = state.flipKicker
      ? 'Flip Dir (F): Outward'
      : 'Flip Dir (F): Inward';

    // 4-Channel sequencer
    for (let i = 0; i < 4; i++) {
      const card = this.channelCards[i];
      const countEl = this.channelCounts[i];
      const slider = this.channelSliders[i];
      const readout = this.channelReadouts[i];
      const delay = Math.max(0, Math.min(4, state.channelDelays[i]));
      const count = state.chargeCountsByChannel[i];

      card.classList.toggle('is-active', state.selectedChannel === i);
      card.classList.toggle('is-locked', !isBuild);
      card.style.setProperty('--pct', `${(delay / 4) * 100}%`);

      countEl.textContent = String(count);
      countEl.classList.toggle('has-charges', count > 0);

      slider.disabled = !isBuild;
      if (Math.abs(Number(slider.value) - delay) > 0.001) {
        slider.value = delay.toFixed(2);
      }
      readout.textContent = `${delay.toFixed(2)}s`;
    }

    // Budget
    this.updateBudgetDisplay(state.spentBudget);

    // Detonate & Reset buttons
    if (isCountdown || isDetonating) {
      this.detonateBtn.disabled = true;
      this.detonateBtn.classList.add('is-firing');
      this.detonateLabelEl.textContent = isCountdown ? 'ARMING...' : 'FIRING...';
      this.detonateSubEl.textContent = isCountdown ? 'COUNTDOWN' : 'SEQUENCE LIVE';
    } else if (isSettled) {
      this.detonateBtn.disabled = true;
      this.detonateBtn.classList.remove('is-firing');
      this.detonateLabelEl.textContent = 'SETTLED';
      this.detonateSubEl.textContent = 'PRESS R TO EDIT';
    } else {
      this.detonateBtn.disabled = state.totalCharges === 0;
      this.detonateBtn.classList.remove('is-firing');
      this.detonateLabelEl.textContent = 'DETONATE';
      this.detonateSubEl.textContent = 'SPACE';
    }
    this.resetBtn.disabled = false;

    // Top-right toolbar toggles
    this.cameraBtns.forEach((btn, idx) => {
      btn.classList.toggle('is-active', state.activeCameraPreset === idx);
    });
    this.xrayBtn.classList.toggle('is-active', state.xrayEnabled);
    this.xrayBtn.setAttribute('aria-pressed', String(state.xrayEnabled));
    this.xrayLegendEl.classList.toggle('is-visible', state.xrayEnabled);

    this.slowMoBtn.classList.toggle('is-active', state.slowMoEnabled);
    this.slowMoBtn.setAttribute('aria-pressed', String(state.slowMoEnabled));

    this.fireModeBtn.textContent = state.instantFire ? 'INSTANT' : '3-2-1';
    this.fireModeBtn.classList.toggle('is-active', state.instantFire);

    this.muteBtn.innerHTML = state.muted ? SPEAKER_OFF_SVG : SPEAKER_ON_SVG;
    this.muteBtn.classList.toggle('is-muted', state.muted);
    this.muteBtn.title = state.muted ? 'Unmute Audio' : 'Mute Audio';

    // Center countdown & status banners
    if (isCountdown && state.countdownText) {
      this.countdownNumEl.textContent = state.countdownText;
      this.countdownNumEl.classList.add('is-visible');
      this.countdownNumEl.classList.toggle('is-firing', state.countdownText.length > 2);
      this.statusPillEl.classList.remove('is-visible');
    } else if (isDetonating) {
      this.countdownNumEl.classList.remove('is-visible');
      this.statusTextEl.textContent = state.countdownText ?? 'DETONATING...';
      this.statusPillEl.classList.add('is-visible');
    } else {
      this.countdownNumEl.classList.remove('is-visible');
      this.statusPillEl.classList.remove('is-visible');
    }

    if (!isBuild) {
      this.hoverEl.classList.remove('is-visible');
    }
  }

  public updateTelemetry(
    clearancePct: number,
    collateralDollars: number,
    activeCollateralAlert: boolean,
    fps: number,
    drawCalls: number,
    bodyCount: number,
    elapsedSec: number
  ): void {
    const targetPct = this.activeContract?.clearanceTargetPct ?? 85;
    const clampedPct = Math.max(0, Math.min(100, clearancePct));
    const isPass = clampedPct >= targetPct;

    const clearanceText = `${clampedPct.toFixed(0)}% / ${targetPct}%`;
    if (clearanceText !== this.lastClearanceText) {
      this.lastClearanceText = clearanceText;
      this.clearanceValEl.textContent = clearanceText;
    }

    const scale = clampedPct / 100;
    if (Math.abs(scale - this.lastClearanceScale) > 0.002) {
      this.lastClearanceScale = scale;
      this.clearanceFillEl.style.transform = `scaleX(${scale.toFixed(4)})`;
    }

    if (isPass !== this.lastClearancePass) {
      this.lastClearancePass = isPass;
      this.clearanceFillEl.classList.toggle('is-pass', isPass);
      this.clearanceValEl.classList.toggle('is-pass', isPass);
    }

    const roundedCol = Math.max(0, Math.round(collateralDollars));
    const colText = formatMoney(roundedCol);
    if (colText !== this.lastCollateralText) {
      this.lastCollateralText = colText;
      this.collateralValEl.textContent = colText;
    }

    const showAlert = activeCollateralAlert || roundedCol > 0;
    if (showAlert !== this.lastCollateralAlert) {
      this.lastCollateralAlert = showAlert;
      this.collateralBoxEl.classList.toggle('is-alert', showAlert);
      this.collateralTagEl.textContent = showAlert ? 'BREACH' : 'CLEAN';
      this.collateralTagEl.style.color = showAlert ? '#FCA5A5' : '#86EFAC';
    }

    // Performance readout
    const roundedFps = Math.max(0, Math.round(fps));
    const perfText = this.showTelemetryDetails
      ? `${roundedFps} FPS · ${drawCalls} DC`
      : 'FPS';
    if (perfText !== this.lastPerfText) {
      this.lastPerfText = perfText;
      this.perfToggleBtn.textContent = perfText;
    }
    this.perfToggleBtn.title = `Bodies: ${bodyCount} · Sim: ${elapsedSec.toFixed(1)}s (click to toggle readout)`;

    // Update settling status & Evaluate Now button after 3 seconds
    if (this.lastState?.phase === 'detonating') {
      if (!this.lastState.countdownText) {
        const nextText = elapsedSec >= 1.8 ? 'SETTLING DEBRIS...' : 'DETONATING...';
        if (this.statusTextEl.textContent !== nextText) {
          this.statusTextEl.textContent = nextText;
        }
      }
      const showEval = elapsedSec >= 3.0;
      if (showEval !== this.lastEvalVisible) {
        this.lastEvalVisible = showEval;
        this.evalNowBtn.hidden = !showEval;
      }
    } else if (this.lastEvalVisible) {
      this.lastEvalVisible = false;
      this.evalNowBtn.hidden = true;
    }
  }

  public updateHover(info: HoverInfo | null): void {
    if (!info || (this.lastState && this.lastState.phase !== 'build')) {
      this.hoverEl.classList.remove('is-visible');
      this.lastHoverMemberId = -1;
      return;
    }

    const loadPct = Math.round(Math.max(0, Math.min(200, info.stressRatio * 100)));
    const isKicker = this.lastState?.selectedChargeType === 'kicker';
    const hintText = isKicker
      ? 'Click: Place · Right-Click: Remove · F: Flip Kicker'
      : 'Click: Place · Right-Click: Remove';

    if (info.memberId !== this.lastHoverMemberId) {
      this.lastHoverMemberId = info.memberId;
      const fallbackLabel = `${MATERIAL_CONFIGS[info.material].label} ${capitalize(info.role)}`;
      this.hoverTitleEl.textContent = info.label || fallbackLabel;
      this.hoverMassEl.textContent = `${(info.massKg / 1000).toFixed(2)} t`;
    }

    if (loadPct !== this.lastHoverLoadPct) {
      this.lastHoverLoadPct = loadPct;
      const color = stressColor(info.stressRatio);
      this.hoverLoadTextEl.textContent = `Load: ${loadPct}%`;
      this.hoverLoadTextEl.style.color = color;
      this.hoverLoadFillEl.style.backgroundColor = color;
      this.hoverLoadFillEl.style.transform = `scaleX(${Math.min(1, loadPct / 100).toFixed(3)})`;
    }

    if (hintText !== this.lastHoverHint) {
      this.lastHoverHint = hintText;
      this.hoverHintEl.textContent = hintText;
    }

    // Clamp tooltip inside viewport using GPU transform
    const tipW = 248;
    const tipH = 88;
    const pad = 16;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let x = info.screenX + 18;
    let y = info.screenY + 18;
    if (x + tipW + pad > vw) x = info.screenX - tipW - 14;
    if (y + tipH + pad > vh) y = info.screenY - tipH - 14;
    x = Math.max(pad, Math.min(vw - tipW - pad, x));
    y = Math.max(pad, Math.min(vh - tipH - pad, y));

    this.hoverEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    this.hoverEl.classList.add('is-visible');
  }

  public showDebrief(result: GradeResult, hasNextContract: boolean): void {
    this.modalBannerEl.classList.toggle('is-pass', result.passed);
    this.modalBannerEl.classList.toggle('is-fail', !result.passed);
    this.modalVerdictEl.textContent = result.passed ? 'CONTRACT CLEARED' : 'CONTRACT FAILED';
    this.modalSubtitleEl.textContent = this.activeContract
      ? this.activeContract.title
      : 'Demolition Evaluation';

    this.modalStarsEl.innerHTML = [0, 1, 2]
      .map((i) =>
        i < result.stars
          ? STAR_SVG.replace('pd-star-svg', 'pd-star-svg is-earned')
          : STAR_SVG
      )
      .join('');

    const underPar = result.spentBudget <= result.parBudget;
    const budgetLimitLabel = this.activeContract?.isSandbox
      ? 'UNLIMITED'
      : formatMoney(result.budgetLimit);
    const clearanceOk = result.clearancePct >= result.clearanceTargetPct;
    const collateralOk = result.collateralDollars === 0;
    const violationSummary =
      result.collateralViolations.length > 0
        ? ` (${result.collateralViolations.map((v) => `${v.zoneName}: ${formatMoney(v.dollars)}`).join(', ')})`
        : '';

    this.modalMetricsEl.innerHTML = `
      <div class="pd-metric-cell">
        <span class="pd-metric-k">Clearance (&lt; ${result.clearanceHeight}m)</span>
        <span class="pd-metric-v ${clearanceOk ? 'is-good' : 'is-bad'}">${result.clearancePct.toFixed(1)}% / ${result.clearanceTargetPct}%</span>
      </div>
      <div class="pd-metric-cell">
        <span class="pd-metric-k">Collateral Damage</span>
        <span class="pd-metric-v ${collateralOk ? 'is-good' : 'is-bad'}">${formatMoney(result.collateralDollars)}</span>
      </div>
      <div class="pd-metric-cell">
        <span class="pd-metric-k">Budget Efficiency</span>
        <span class="pd-metric-v ${underPar ? 'is-good' : ''}">${formatMoney(result.spentBudget)} <small style="color:var(--text-muted);font-weight:500">/ ${budgetLimitLabel}</small></span>
      </div>
      <div class="pd-metric-cell">
        <span class="pd-metric-k">Joints Fractured</span>
        <span class="pd-metric-v">${result.jointsBroken} / ${result.totalJoints}</span>
      </div>
      <div class="pd-metric-cell is-wide">
        <span class="pd-metric-k">Collapse Time${violationSummary ? ' · Violations' : ''}</span>
        <span class="pd-metric-v">${result.elapsedSimSeconds.toFixed(1)}s${escapeHtml(violationSummary)}</span>
      </div>
    `;

    if (!result.passed && result.failureReasons.length > 0) {
      this.modalFailureBoxEl.hidden = false;
      this.modalFailureBoxEl.innerHTML = `<ul>${result.failureReasons
        .map((r) => `<li>${escapeHtml(r)}</li>`)
        .join('')}</ul>`;
    } else {
      this.modalFailureBoxEl.hidden = true;
      this.modalFailureBoxEl.innerHTML = '';
    }

    this.modalNextBtn.hidden = !hasNextContract;
    this.modalNextBtn.disabled = !hasNextContract;
    this.modalBackdropEl.classList.add('is-open');
  }

  public hideDebrief(): void {
    this.modalBackdropEl.classList.remove('is-open');
  }

  public setSandboxConfig(config: SandboxConfig): void {
    this.sandboxConfig = { ...config };
    this.sandboxPresetBtns.forEach((btn, preset) => {
      btn.classList.toggle('is-active', config.preset === preset);
    });
    this.sandboxSlidersWrap.style.opacity = config.preset === 'custom' ? '1' : '0.68';
    this.sandboxWidthInput.value = String(config.gridWidth);
    this.sandboxDepthInput.value = String(config.gridDepth);
    this.sandboxFloorsInput.value = String(config.floors);
    this.sandboxWidthVal.textContent = String(config.gridWidth);
    this.sandboxDepthVal.textContent = String(config.gridDepth);
    this.sandboxFloorsVal.textContent = String(config.floors);

    this.sandboxGravityBtns.forEach(({ btn, value }) => {
      btn.classList.toggle('is-active', Math.abs(config.gravity - value) < 0.25);
    });
  }

  public showToast(message: string, variant: 'info' | 'warning' | 'danger' = 'info'): void {
    const toast = document.createElement('div');
    toast.className = `pd-toast${variant !== 'info' ? ` is-${variant}` : ''}`;
    toast.textContent = message;
    this.toastStackEl.appendChild(toast);

    // Limit stack to 3 visible toasts
    while (this.toastStackEl.children.length > 3) {
      this.toastStackEl.firstElementChild?.remove();
    }

    // Trigger CSS enter transition cleanly
    requestAnimationFrame(() => {
      toast.classList.add('is-visible');
    });

    const timerId = window.setTimeout(() => {
      this.toastTimers.delete(timerId);
      toast.classList.remove('is-visible');
      const removeId = window.setTimeout(() => {
        this.toastTimers.delete(removeId);
        toast.remove();
      }, 220);
      this.toastTimers.add(removeId);
    }, 3100);
    this.toastTimers.add(timerId);
  }

  public dispose(): void {
    document.removeEventListener('click', this.handleDocClick);
    document.removeEventListener('keydown', this.handleDocKeyDown);
    this.toastTimers.forEach((id) => window.clearTimeout(id));
    this.toastTimers.clear();
    this.root.remove();
  }

  private updateBudgetDisplay(spent: number): void {
    const contract = this.activeContract;
    if (!contract || contract.isSandbox) {
      this.budgetValEl.textContent = formatMoney(spent);
      this.budgetValEl.classList.remove('is-over');
      this.budgetSubEl.textContent = 'UNLIMITED';
      return;
    }

    this.budgetValEl.textContent = `${formatMoney(spent)} / ${formatMoney(contract.budget)}`;
    this.budgetValEl.classList.toggle('is-over', spent > contract.budget);
    this.budgetSubEl.textContent = `PAR ${formatMoney(contract.parBudget)}`;
  }

  private setContractDrawerOpen(open: boolean): void {
    this.contractDrawerOpen = open;
    this.contractDrawerEl.classList.toggle('is-open', open);
    this.contractTriggerBtn.setAttribute('aria-expanded', String(open));
    if (open) this.setHelpOpen(false);
  }

  private setHelpOpen(open: boolean): void {
    this.helpOpen = open;
    this.helpPopoverEl.classList.toggle('is-open', open);
    this.helpBtn.setAttribute('aria-expanded', String(open));
    if (open) this.setContractDrawerOpen(false);
  }

  private renderContractList(activeId: string): void {
    this.contractListEl.innerHTML = '';
    this.contracts.forEach((contract) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pd-contract-item${contract.id === activeId ? ' is-active' : ''}${
        contract.isSandbox ? ' is-sandbox' : ''
      }`;
      btn.dataset.contractId = contract.id;

      const badge = contract.isSandbox ? 'SBX' : String(contract.index).padStart(2, '0');
      const earned = this.starsByContract[contract.id] ?? 0;
      const starsHtml = contract.isSandbox
        ? '<span class="pd-mono" style="font-size:10px;color:var(--cyan)">FREE</span>'
        : [0, 1, 2]
            .map((i) =>
              i < earned
                ? STAR_SVG.replace('pd-star-svg', 'pd-star-svg is-earned')
                : STAR_SVG
            )
            .join('');

      btn.innerHTML = `
        <span class="pd-contract-num">${escapeHtml(badge)}</span>
        <span class="pd-contract-item-info">
          <div class="pd-contract-item-title">${escapeHtml(contract.title)}</div>
          <div class="pd-contract-item-sub">${escapeHtml(contract.subtitle)}</div>
        </span>
        <span class="pd-contract-stars">${starsHtml}</span>
      `;

      btn.addEventListener('click', () => {
        this.setContractDrawerOpen(false);
        this.callbacks.onSelectContract(contract.id);
      });

      this.contractListEl.appendChild(btn);
    });
  }

  private bindEvents(q: <T extends HTMLElement>(sel: string) => T): void {
    // Contract drawer
    this.contractTriggerBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.setContractDrawerOpen(!this.contractDrawerOpen);
    });
    q('[data-el="drawer-close"]').addEventListener('click', () => {
      this.setContractDrawerOpen(false);
    });

    // Camera presets
    this.cameraBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        this.callbacks.onSelectCameraPreset(idx as 0 | 1 | 2);
      });
    });

    // Top-right toggles
    this.xrayBtn.addEventListener('click', () => this.callbacks.onToggleXRay());
    this.slowMoBtn.addEventListener('click', () => this.callbacks.onToggleSlowMo());
    this.fireModeBtn.addEventListener('click', () => this.callbacks.onToggleInstantFire());
    this.muteBtn.addEventListener('click', () => this.callbacks.onToggleMute());
    this.perfToggleBtn.addEventListener('click', () => {
      this.showTelemetryDetails = !this.showTelemetryDetails;
      this.lastPerfText = '';
    });
    this.helpBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.setHelpOpen(!this.helpOpen);
    });

    // Force settle button
    this.evalNowBtn.addEventListener('click', () => this.callbacks.onForceSettle());

    // Charge palette
    this.chargeBtns.forEach((btn, type) => {
      btn.addEventListener('click', () => this.callbacks.onSelectChargeType(type));
    });
    this.clearAllBtn.addEventListener('click', () => this.callbacks.onClearCharges());
    this.flipKickerBtn.addEventListener('click', () => this.callbacks.onToggleFlipKicker());

    // 4-channel fuse sequencer
    for (let i = 0; i < 4; i++) {
      const ch = i as ChargeChannel;
      this.channelCards[i].addEventListener('click', () => {
        this.callbacks.onSelectChannel(ch);
      });
      this.channelCards[i].addEventListener('keydown', (ev) => {
        if (ev.target !== this.channelCards[i]) return;
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          this.callbacks.onSelectChannel(ch);
        }
      });
      this.channelSliders[i].addEventListener('pointerdown', (ev) => ev.stopPropagation());
      this.channelSliders[i].addEventListener('click', (ev) => ev.stopPropagation());
      this.channelSliders[i].addEventListener('input', () => {
        const val = parseFloat(this.channelSliders[i].value);
        const clamped = Number.isFinite(val) ? Math.max(0, Math.min(4, val)) : 0;
        this.channelReadouts[i].textContent = `${clamped.toFixed(2)}s`;
        this.channelCards[i].style.setProperty('--pct', `${(clamped / 4) * 100}%`);
        this.callbacks.onChangeChannelDelay(ch, clamped);
      });
    }

    // Fire & Reset
    this.detonateBtn.addEventListener('click', () => this.callbacks.onDetonate());
    this.resetBtn.addEventListener('click', () => this.callbacks.onReset());

    // Debrief modal actions
    this.modalRetryBtn.addEventListener('click', () => {
      this.hideDebrief();
      this.callbacks.onReset();
    });
    this.modalNextBtn.addEventListener('click', () => {
      this.hideDebrief();
      this.callbacks.onNextContract();
    });
    this.modalSelectBtn.addEventListener('click', () => {
      this.hideDebrief();
      this.setContractDrawerOpen(true);
    });

    // Sandbox controls
    this.sandboxPresetBtns.forEach((btn, preset) => {
      btn.addEventListener('click', () => {
        this.sandboxConfig = { ...this.sandboxConfig, preset };
        this.setSandboxConfig(this.sandboxConfig);
        this.callbacks.onSandboxUpdate({ ...this.sandboxConfig }, true);
      });
    });

    const onSliderChange = (key: 'gridWidth' | 'gridDepth' | 'floors', input: HTMLInputElement) => {
      const value = Math.round(Number(input.value));
      this.sandboxConfig = { ...this.sandboxConfig, preset: 'custom', [key]: value };
      this.setSandboxConfig(this.sandboxConfig);
      this.callbacks.onSandboxUpdate({ ...this.sandboxConfig }, false);
    };

    this.sandboxWidthInput.addEventListener('input', () =>
      onSliderChange('gridWidth', this.sandboxWidthInput)
    );
    this.sandboxDepthInput.addEventListener('input', () =>
      onSliderChange('gridDepth', this.sandboxDepthInput)
    );
    this.sandboxFloorsInput.addEventListener('input', () =>
      onSliderChange('floors', this.sandboxFloorsInput)
    );

    this.sandboxGravityBtns.forEach(({ btn, value }) => {
      btn.addEventListener('click', () => {
        this.sandboxConfig = { ...this.sandboxConfig, gravity: value };
        this.setSandboxConfig(this.sandboxConfig);
        this.callbacks.onSandboxUpdate({ ...this.sandboxConfig }, false);
      });
    });

    q('[data-el="sb-rebuild"]').addEventListener('click', () => {
      this.callbacks.onSandboxUpdate({ ...this.sandboxConfig }, true);
    });
  }

  private buildMarkup(): string {
    const chargeButtonsHtml = CHARGE_ORDER.map((type) => {
      const meta = CHARGE_CATALOG[type];
      return `
        <button
          type="button"
          class="pd-btn pd-charge-btn"
          data-charge="${type}"
          style="--charge-color: ${meta.color}"
          title="${escapeHtml(meta.description)}"
        >
          <span class="pd-charge-top">
            <span class="pd-charge-key">${meta.hotkey}</span>
            <span class="pd-charge-cost">${formatMoney(meta.cost)}</span>
          </span>
          <span class="pd-charge-name">${escapeHtml(CHARGE_SHORT_LABELS[type])}</span>
        </button>
      `;
    }).join('');

    const channelsHtml = CHANNEL_META.map(
      (ch) => `
        <div
          class="pd-channel-card"
          data-ch-card="${ch.id}"
          style="--ch-color: ${ch.color}"
          role="button"
          tabindex="0"
          aria-label="Select ${ch.label} (${ch.code})"
        >
          <div class="pd-ch-head">
            <span class="pd-ch-label-wrap">
              <span class="pd-ch-led"></span>
              <span>${ch.label} [${ch.code}]</span>
            </span>
            <span class="pd-ch-count" data-ch-count="${ch.id}">0</span>
          </div>
          <div class="pd-ch-slider-wrap">
            <input
              type="range"
              class="pd-ch-slider"
              data-ch-slider="${ch.id}"
              min="0"
              max="4"
              step="0.05"
              value="0"
              aria-label="${ch.label} fuse delay seconds"
            />
            <div class="pd-ch-delay-readout" data-ch-readout="${ch.id}">0.00s</div>
          </div>
        </div>
      `
    ).join('');

    const gravityButtonsHtml = GRAVITY_PRESETS.map(
      (g, idx) =>
        `<button type="button" class="pd-btn pd-seg-btn" data-sb-grav="${idx}">${g.label}</button>`
    ).join('');

    return `
      <!-- Top-Left Mission Panel -->
      <aside class="pd-top-left">
        <div class="pd-panel pd-mission-panel">
          <div class="pd-mission-header">
            <button
              type="button"
              class="pd-btn pd-contract-trigger"
              data-el="contract-trigger"
              aria-expanded="false"
            >
              <span class="pd-contract-trigger-left">
                <span class="pd-contract-badge" data-el="contract-badge">01/08</span>
                <span>Contracts</span>
              </span>
              ${CHEVRON_SVG}
            </button>
          </div>

          <!-- Contract Drawer -->
          <div class="pd-contract-drawer" data-el="contract-drawer" role="dialog" aria-label="Select Contract">
            <div class="pd-drawer-header">
              <span>Select Demolition Contract</span>
              <button type="button" class="pd-btn pd-mini-btn" data-el="drawer-close" aria-label="Close">×</button>
            </div>
            <div class="pd-contract-list" data-el="contract-list"></div>
          </div>

          <div>
            <h1 class="pd-mission-title" data-el="mission-title">Loading Site...</h1>
            <p class="pd-mission-subtitle" data-el="mission-subtitle">Structural Analysis</p>
          </div>
          <p class="pd-mission-brief" data-el="mission-brief">Inspect load paths and wire your demolition sequence.</p>

          <div class="pd-meter-block">
            <div class="pd-meter-label-row">
              <span data-el="clearance-label">Height Cleared (&lt; 4m)</span>
              <span class="pd-meter-value" data-el="clearance-val">0% / 85%</span>
            </div>
            <div class="pd-progress-track">
              <div class="pd-progress-fill" data-el="clearance-fill"></div>
              <div class="pd-progress-tick" data-el="clearance-tick" style="left: 85%"></div>
            </div>
          </div>

          <div class="pd-telemetry-row">
            <div class="pd-stat-box" data-el="collateral-box">
              <div class="pd-stat-label">
                <span>Collateral</span>
                <span data-el="collateral-tag" style="color:#86EFAC">CLEAN</span>
              </div>
              <div class="pd-stat-value" data-el="collateral-val">$0</div>
            </div>
            <div class="pd-stat-box">
              <div class="pd-stat-label">
                <span>Budget</span>
                <span class="pd-stat-sub" data-el="budget-sub">PAR $0</span>
              </div>
              <div class="pd-stat-value" data-el="budget-val">$0 / $0</div>
            </div>
          </div>
        </div>

        <!-- Free Sandbox Drawer -->
        <div class="pd-panel pd-sandbox-drawer" data-el="sandbox-drawer" hidden>
          <div class="pd-sandbox-title">
            <span>Sandbox Rig</span>
            <span class="pd-mono" style="color:var(--text-muted)">FREE PLAY</span>
          </div>
          <div class="pd-seg-group">
            <button type="button" class="pd-btn pd-seg-btn is-active" data-sb-preset="tower">Tower</button>
            <button type="button" class="pd-btn pd-seg-btn" data-sb-preset="bridge">Bridge</button>
            <button type="button" class="pd-btn pd-seg-btn" data-sb-preset="silos">Silos</button>
            <button type="button" class="pd-btn pd-seg-btn" data-sb-preset="custom">Grid</button>
          </div>
          <div class="pd-sandbox-sliders" data-el="sandbox-sliders">
            <label class="pd-sandbox-slider-row">
              <span>Width</span>
              <input type="range" data-el="sb-width" min="2" max="6" step="1" value="4" />
              <span class="pd-mono" data-el="sb-width-val" style="text-align:right">4</span>
            </label>
            <label class="pd-sandbox-slider-row">
              <span>Depth</span>
              <input type="range" data-el="sb-depth" min="2" max="6" step="1" value="4" />
              <span class="pd-mono" data-el="sb-depth-val" style="text-align:right">4</span>
            </label>
            <label class="pd-sandbox-slider-row">
              <span>Floors</span>
              <input type="range" data-el="sb-floors" min="2" max="10" step="1" value="6" />
              <span class="pd-mono" data-el="sb-floors-val" style="text-align:right">6</span>
            </label>
          </div>
          <div class="pd-seg-group is-3">
            ${gravityButtonsHtml}
          </div>
          <button type="button" class="pd-btn pd-rebuild-btn" data-el="sb-rebuild">
            Rebuild Structure
          </button>
        </div>
      </aside>

      <!-- Top-Right Engineering Toolbar -->
      <header class="pd-top-right">
        <div class="pd-panel pd-toolbar">
          <button type="button" class="pd-btn pd-tool-btn is-active" data-cam="0">
            <span class="pd-kbd">⇧1</span> Overview
          </button>
          <button type="button" class="pd-btn pd-tool-btn" data-cam="1">
            <span class="pd-kbd">⇧2</span> Witness
          </button>
          <button type="button" class="pd-btn pd-tool-btn" data-cam="2">
            <span class="pd-kbd">⇧3</span> Top-Down
          </button>
          <span class="pd-toolbar-divider"></span>
          <button type="button" class="pd-btn pd-tool-btn is-xray" data-el="btn-xray" aria-pressed="false" title="Toggle Structural Stress X-Ray (X)">
            <span class="pd-kbd">X</span> X-Ray
          </button>
          <button type="button" class="pd-btn pd-tool-btn is-slowmo" data-el="btn-slowmo" aria-pressed="false" title="Toggle 0.25x Cinema Slow-Mo (T)">
            <span class="pd-kbd">T</span> 0.25×
          </button>
          <button type="button" class="pd-btn pd-tool-btn" data-el="btn-firemode" title="Toggle Countdown vs Instant Fire">
            3-2-1
          </button>
          <span class="pd-toolbar-divider"></span>
          <button type="button" class="pd-btn pd-tool-btn is-icon" data-el="btn-mute" title="Mute Audio" aria-label="Toggle Mute">
            ${SPEAKER_ON_SVG}
          </button>
          <button type="button" class="pd-btn pd-tool-btn pd-fps-chip" data-el="btn-perf">
            60 FPS · 0 DC
          </button>
          <button type="button" class="pd-btn pd-tool-btn is-icon" data-el="btn-help" aria-expanded="false" aria-label="Controls Help" title="Controls & Shortcuts">
            ?
          </button>
        </div>

        <div class="pd-panel pd-xray-legend" data-el="xray-legend">
          <span>Low Load</span>
          <div class="pd-xray-bar"></div>
          <span style="color:#FCA5A5">Critical</span>
        </div>

        <div class="pd-panel pd-help-popover" data-el="help-popover" role="dialog" aria-label="Controls Help">
          <h2 class="pd-help-title">Site Controls</h2>
          <div class="pd-help-list">
            <span class="pd-help-key">L-Drag</span><span class="pd-help-desc">Orbit camera</span>
            <span class="pd-help-key">R-Drag</span><span class="pd-help-desc">Pan site view</span>
            <span class="pd-help-key">Scroll</span><span class="pd-help-desc">Zoom in / out</span>
            <span class="pd-help-key">L-Click</span><span class="pd-help-desc">Place charge on member</span>
            <span class="pd-help-key">R-Click</span><span class="pd-help-desc">Remove placed charge</span>
            <span class="pd-help-key">1 – 3</span><span class="pd-help-desc">Select charge (cam during blast)</span>
            <span class="pd-help-key">⇧1–3 / C</span><span class="pd-help-desc">Camera presets</span>
            <span class="pd-help-key">Q / E</span><span class="pd-help-desc">Cycle fuse channel A–D</span>
            <span class="pd-help-key">F</span><span class="pd-help-desc">Flip directional kicker</span>
            <span class="pd-help-key">X</span><span class="pd-help-desc">Toggle Stress X-Ray</span>
            <span class="pd-help-key">T</span><span class="pd-help-desc">Toggle 0.25× slow-mo</span>
            <span class="pd-help-key">Space</span><span class="pd-help-desc">Detonate sequence</span>
            <span class="pd-help-key">R</span><span class="pd-help-desc">Reset & keep charges</span>
          </div>
        </div>
      </header>

      <!-- Center Countdown & Settling Banner -->
      <div class="pd-center-banner">
        <div class="pd-countdown-num" data-el="countdown-num">3</div>
        <div class="pd-status-pill" data-el="status-pill">
          <span class="pd-status-dot"></span>
          <span data-el="status-text">SETTLING DEBRIS...</span>
          <button type="button" class="pd-btn pd-eval-btn" data-el="btn-eval-now" hidden>
            Evaluate Now
          </button>
        </div>
      </div>

      <!-- Floating Hover Tooltip -->
      <div class="pd-hover-tooltip" data-el="hover-tooltip" aria-hidden="true">
        <div class="pd-hover-header">
          <div class="pd-hover-title" data-el="hover-title">Concrete Column</div>
          <div class="pd-hover-mass" data-el="hover-mass">0.00 t</div>
        </div>
        <div class="pd-hover-load-row">
          <span class="pd-hover-load-text" data-el="hover-load-text">Load: 0%</span>
          <div class="pd-hover-load-track">
            <div class="pd-hover-load-fill" data-el="hover-load-fill"></div>
          </div>
        </div>
        <div class="pd-hover-hint" data-el="hover-hint">Click: Place · Right-Click: Remove</div>
      </div>

      <!-- Toast Notifications -->
      <div class="pd-toast-stack" data-el="toast-stack" aria-live="polite"></div>

      <!-- Bottom-Center Command Deck -->
      <footer class="pd-panel pd-command-deck">
        <section class="pd-deck-section">
          <div class="pd-deck-heading">
            <span>Explosive Toolset</span>
            <span>Keys 1–3</span>
          </div>
          <div class="pd-charge-grid">
            ${chargeButtonsHtml}
          </div>
          <div class="pd-palette-actions">
            <button type="button" class="pd-btn pd-mini-btn" data-el="btn-clear">Clear All</button>
            <button type="button" class="pd-btn pd-mini-btn pd-flip-btn" data-el="btn-flip" hidden>
              Flip Dir (F): Inward
            </button>
          </div>
        </section>

        <section class="pd-deck-section pd-sequencer">
          <div class="pd-deck-heading">
            <span>4-Channel Millisecond Fuse Sequencer</span>
            <span>Q / E · 0.00s – 4.00s</span>
          </div>
          <div class="pd-channel-grid">
            ${channelsHtml}
          </div>
        </section>

        <section class="pd-fire-controls">
          <button type="button" class="pd-btn pd-detonate-btn" data-el="btn-detonate">
            <span data-el="detonate-label">DETONATE</span>
            <span class="pd-btn-sub" data-el="detonate-sub">SPACE</span>
          </button>
          <button type="button" class="pd-btn pd-reset-btn" data-el="btn-reset">
            Reset &amp; Edit (R)
          </button>
        </section>
      </footer>

      <!-- Contract Debrief Modal -->
      <div class="pd-modal-backdrop" data-el="modal-backdrop" role="dialog" aria-modal="true" aria-label="Contract Debrief">
        <div class="pd-modal-card">
          <div class="pd-modal-banner is-pass" data-el="modal-banner">
            <div>
              <h2 class="pd-modal-verdict" data-el="modal-verdict">CONTRACT CLEARED</h2>
              <p class="pd-modal-subtitle" data-el="modal-subtitle">Contract Summary</p>
            </div>
            <div class="pd-modal-stars" data-el="modal-stars"></div>
          </div>
          <div class="pd-modal-body">
            <div class="pd-metrics-grid" data-el="modal-metrics"></div>
            <div class="pd-failure-box" data-el="modal-failure" hidden></div>
          </div>
          <div class="pd-modal-actions">
            <button type="button" class="pd-btn" data-el="modal-retry">Retry (Keep Charges) [R]</button>
            <button type="button" class="pd-btn pd-btn-primary" data-el="modal-next">Next Contract</button>
            <button type="button" class="pd-btn pd-btn-wide" data-el="modal-select">Select Contract</button>
          </div>
        </div>
      </div>
    `;
  }
}
