/**
 * Mode controller for the "How many fit?" volume-compare tool. Owns the camera,
 * its OrbitControls, the DOM (panel + picker), and the pair/session + phase
 * state; CompareScene owns the studio content and the solver-driven pour. The
 * mode maps the pure phase machine (compareLogic) onto the scene's per-frame
 * commands, runs the brim/melt/rain transitions off the scene's status, and
 * drives the panel.
 *
 * Screen space is the canvas's box (app/viewportSize), never the window: the
 * phone breakpoint, the measured framing and the vessel's projected box all
 * measure the rectangle the camera draws into, which on an iPad in full
 * screen is not the window.
 *
 * Session-only: every activate() starts a fresh session at the default pair and
 * touches no storage keys. Pair changes and Reset run through commitSession /
 * isStale — every async texture resolve checks staleness and, if a newer pick
 * landed, disposes what it loaded and bails.
 */
import * as THREE from 'three';
import { MOBILE_BREAKPOINT_PX, isPhoneViewport } from '../shared/dom';
import { handleFullscreenKey } from '../app/fullscreen';
import { viewportSize } from '../app/viewportSize';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DEG2RAD } from '../shared/math/angles';
import {
  CompareScene,
  VC_FRAMING,
  CONTAINER_R,
  LIQUID_RIM_Y,
  defaultOrbitDistance,
  tallSceneDistance,
  SUB_UNITY_LOOM_RF,
  SUB_UNITY_MAX_DISTANCE,
  type PourControl,
  type PourStatus,
} from './CompareScene';
import { ComparePanel, type PresetKey, type ChipSlot } from './ui/ComparePanel';
import { ComparePicker } from './ui/ComparePicker';
import {
  buildComparison,
  commitSession,
  isStale,
  meanRadiusKm,
  nextPhase,
  escIntent,
  sliderTargetCount,
  sliderForTarget,
  sliderFillsExactly,
  targetReached,
  liquidAtRim,
  sandGrainBudget,
  brimStats,
  endCardModel,
  formatCount,
  odometerString,
  compareIntroModel,
  bodyDisplayName,
  capitalizeSentence,
  pausedStatus,
  COMPARE_TUNABLES,
  type Comparison,
  type CompareSession,
  type ComparePhase,
  type CompareEvent,
  type FillRegime,
  type BrimStats,
  type EndCardModel,
} from './compareLogic';

const DEFAULT_CONTAINER = 'Jupiter';
const DEFAULT_FILLER = 'Earth';
const FPS_WINDOW = 60;
const PANEL_TICK_S = 0.1; // ~10 Hz odometer/status refresh
// While the end-card plaque (left) is up, pan the view so the filled vessel reads
// in the right two-thirds (negative → vessel shifts right). Desktop only; applied
// as a pan (target + camera together) so the distance-keyed resize is indifferent.
const CARD_PAN_X = -0.55;
// On a phone the vessel keeps this far below the Leave chip in the top-left corner.
const LEAVE_CLEARANCE_PX = 8;
// When the band leaves the vessel too little room, the camera backs off until the
// vessel fits with this much spare height (it all falls below the vessel, whose
// top rests under Leave) and, under the end card, this much spare width (half a
// side, fitPreviewMobile's margin).
const FIT_SPARE_V_PX = 16;
const FIT_SPARE_H_PX = 36;

export interface CompareDevState {
  pair: [string, string] | null;
  n: number;
  across: number;
  regime: FillRegime;
  subUnity: boolean;
  phase: ComparePhase;
  texturesReady: boolean;
  fps: number;
  ghostMeanLum: number;
  poured: number;
  melted: number;
  live: number;
  asleepFrac: number;
  fillFraction: number;
  target: number;
  slider: number;
  autoMelt: boolean;
  paused: boolean;
  pickerOpen: boolean;
  endCardShown: boolean;
  /** Visible boulder-pool meshes (leftover check: 0 marbles/sand, ≤2 boulders, 1 sub-unity). */
  boulderMeshes: number;
  /** Mouth iris (0 sealed closed sphere → 1 open) — seals at idle/brim/complete. */
  mouthOpen: number;
  /** Live sand grains (stream + spill) this frame — 0 when the pool is cleared. */
  grainsLive: number;
  /** Live marble-rain fallers this frame — >0 during raining, 0 at complete. */
  fallersLive: number;
  /** The eased liquid render level (height above the bottom pole) — QA rim clearance. */
  liquidLevelY: number;
  /** Measured band bottom (px from viewport top): the occluder's top edge, or 0
   *  on desktop. QA asserts the vessel box clears this. */
  bandTopPx: number;
  /** Measured band top on a phone (px from viewport top): Leave's bottom edge plus
   *  its clearance, which the vessel's top never crosses; 0 on desktop. */
  bandCeilPx: number;
  /** The applied end-card fit: the orbit distance over the default (1 = none). */
  fitScale: number;
  /** The drawn vessel's screen box (px): the silhouette of its outermost shell
   *  through the live projection — QA asserts it clears the band's edges. */
  vesselBox: { top: number; bottom: number; left: number; right: number };
  /** The vessel's centre through the live projection, in NDC: a probe places it
   *  on the canvas's own box without the mode's idea of the viewport. */
  vesselNdc: { x: number; y: number };
  /** Live cold-open empty-lift (1 empty → 0 early in the pour) — QA probe. */
  emptyLift: number;
  /** Framing QA: the applied orbit distance, target x, and the zoom-out cap. */
  frameDist: number;
  targetX: number;
  maxDist: number;
  /** The starfield's applied point-size pixel ratio — QA reads it to assert the
   *  resize retunes star sizes to a changed device pixel ratio. */
  starfieldPixelRatio: number;
}

export class VolumeCompareMode {
  private camera: THREE.PerspectiveCamera;
  private compareScene: CompareScene;
  private controls: OrbitControls;
  private panel: ComparePanel;
  private picker: ComparePicker;

  private active = false;
  private onExitCallback: (() => void) | null = null;

  // Pair + session state (the pure core is the source of truth).
  private session: CompareSession = commitSession(0);
  private container = DEFAULT_CONTAINER;
  private filler = DEFAULT_FILLER;
  private comparison: Comparison = buildComparison(DEFAULT_CONTAINER, DEFAULT_FILLER);
  private texturesReady = false;

  // Pour-session UI state.
  private slider = 0;
  private paused = false;
  private autoMelt = true;
  private lastStatus: PourStatus | null = null;

  // Phase timers + brim capture.
  private brimTime = 0;
  private autoMeltTimer = 0;
  private endCardTimer = 0;
  private brimAtHit: BrimStats | null = null;
  private brimPileSize = 0;
  private cardPresented = false; // the end card auto-shows once; a dismiss must stick
  private spilled = false; // the overflow spill ran (its endCardDelayS already spent)
  private cardPanX = 0; // eased horizontal pan while the plaque is up
  private appliedPanX = 0; // pan already applied to target + camera (a delta each frame)
  private pourPanY = 0; // eased vertical pan centring the vessel in the measured band
  private appliedPanY = 0; // vertical pan already applied (a delta each frame)
  private measuredBandTopPx = 0; // top edge of the bottom occluder (bar/sheet); 0 = desktop
  private measuredBandCeilPx = 0; // Leave's bottom edge + clearance on a phone; 0 = desktop
  private fitScale = 1; // eased end-card fit: orbit distance over the default
  private appliedFitScale = 1; // fit already applied to the camera's distance
  // The occluder moves only on layout events: measure when one is flagged,
  // not every frame (a layout read right after the readout's text writes
  // is a forced synchronous layout, up to 60 a second on a phone).
  private bandDirty = true;
  private bandObserver: ResizeObserver | null = null;
  private bandEndCardShown = false;
  private vesselCenterScratch = new THREE.Vector3();
  private fitOffsetScratch = new THREE.Vector3();
  private previewLabelScratch = new THREE.Vector3();
  private panelClock = 0;
  // The live-pile cap the brim check reads — marbleTotalCap scaled once at
  // activate (mobileCapScale on ≤640px phones, matching the scene's spawn caps).
  private liveCapTotal: number = COMPARE_TUNABLES.marbleTotalCap;
  // Reused per-frame command object (the scene consumes it within updateSim and
  // never retains it), so pourControl allocates nothing.
  private ctlScratch: PourControl = {
    targetCount: 0, spawnEnabled: false, meltRate: 0, rainEnabled: false,
    paused: false, regime: 'marbles',
  };

  private fpsSamples: number[] = [];
  /** Seconds since the last drawn frame: what the gauge divides, so it counts
   *  draws rather than ticks. */
  private presentAccumS = 0;
  private lastDefaultDistance: number = VC_FRAMING.distance;

  private topBarPrevDisplay: string | null = null;

  private handleKeyDown = (e: KeyboardEvent) => {
    if (!this.active) return;
    // F is full screen here as in the planetarium (app/fullscreen.ts).
    if (handleFullscreenKey(e)) return;
    // One physical press, one rung: a held Esc auto-repeats about thirty times
    // a second, and every rung of the cascade is a discrete dismissal.
    if (e.key === 'Escape' && !e.repeat) this.escCascade();
  };

  // Tap-to-skip: a quick tap on the scene during the overflow spill jumps
  // straight to the end card (the particles finish falling under it). A drag
  // (orbit) is excluded by the small movement threshold.
  private domElement: HTMLElement;
  private tapStart: { x: number; y: number; t: number } | null = null;
  private dragging = false; // a canvas drag (orbit) is in progress — freeze the measured pan
  private handlePointerDown = (e: PointerEvent) => {
    if (!this.active) return;
    this.tapStart = { x: e.clientX, y: e.clientY, t: performance.now() };
    this.dragging = true;
  };
  // Shared drag-end: clears the framing freeze + tap state. Wired to pointercancel,
  // lostpointercapture, and window blur (pointerup runs it too, after its tap check)
  // so an interrupted gesture can never leave the measured mobile framing frozen.
  private clearDrag = () => {
    this.dragging = false;
    this.tapStart = null;
  };
  private handlePointerUp = (e: PointerEvent) => {
    const tap = this.tapStart;
    this.clearDrag();
    if (!this.active || !tap) return;
    const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
    const dt = performance.now() - tap.t;
    if (moved < 8 && dt < 400 && this.session.phase === 'spilling') this.fire('fill-complete');
  };

  private useBloom: boolean;
  // A keyboard-ish device (matches PlanetariumMode's sky-pref signal): the "Esc to
  // leave" pause hint only makes sense where there is an Esc key. Captured once.
  private hasFinePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer,
    useBloom: boolean,
  ) {
    this.camera = camera;
    this.useBloom = useBloom;
    this.domElement = renderer.domElement;
    this.compareScene = new CompareScene(scene, renderer);
    this.panel = new ComparePanel({
      onLeave: () => this.requestExit(),
      onSlider: (f) => this.onSlider(f),
      onPreset: (k) => this.onPreset(k),
      onMelt: () => this.onMelt(),
      onReset: () => this.resetSession(),
      onPauseToggle: () => this.setPaused(!this.paused),
      onAutoMelt: (on) => this.onAutoMelt(on),
      onChip: (slot) => this.openPicker(slot),
      onSwap: () => this.swapPair(),
      onTeaserSwap: () => this.swapPair(),
      onEndTry: (c, f) => this.commitTryNext(c, f),
      onPourAgain: () => this.pourAgain(),
      onEndClose: () => this.dismissEndCard(),
    });
    this.picker = new ComparePicker(
      (name) => this.onPickerPick(name),
      () => {}, // pickerOpen is read live via picker.isOpen()
    );

    this.controls = new OrbitControls(camera, renderer.domElement);
    this.controls.enabled = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = VC_FRAMING.dampingFactor;
    this.controls.enablePan = false;
    this.controls.minDistance = VC_FRAMING.minDistance;
    this.controls.maxDistance = VC_FRAMING.maxDistance;
    this.controls.target.copy(VC_FRAMING.target);
  }

  onExit(cb: () => void): void {
    this.onExitCallback = cb;
  }

  private requestExit(): void {
    this.onExitCallback?.();
  }

  // ---- lifecycle -----------------------------------------------------------

  async activate(): Promise<void> {
    this.bandDirty = true;
    this.active = true;

    // Tighten the near plane (the vessel never comes closer than minDistance − R
    // ≈ 0.7): the default 0.01 leaves the depth buffer too coarse at the vessel's
    // distance, so the R_liq liquid (0.995) z-fights the glass shell (1.0) at
    // grazing/top angles. 0.5 lifts precision ~50× without clipping. Far stays
    // large for the starfield.
    this.camera.near = 0.5;
    this.camera.updateProjectionMatrix();

    const topBar = document.getElementById('top-bar');
    if (topBar) {
      this.topBarPrevDisplay = topBar.style.display;
      topBar.style.display = 'none';
    }
    const ui = document.getElementById('volume-compare-ui');
    if (ui) ui.style.display = 'block';
    this.panel.bind();
    this.picker.bind();

    this.compareScene.setVisible(true);
    this.controls.enabled = true;
    window.addEventListener('keydown', this.handleKeyDown);
    this.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.domElement.addEventListener('pointercancel', this.clearDrag);
    this.domElement.addEventListener('lostpointercapture', this.clearDrag);
    window.addEventListener('blur', this.clearDrag);
    this.fpsSamples.length = 0;

    // Phones get lighter physics caps — captured once per activation (a mid-pour
    // desktop resize keeps its caps; re-entering the mode re-reads the width).
    const isMobile = isPhoneViewport();
    const capScale = isMobile ? COMPARE_TUNABLES.mobileCapScale : 1;
    this.compareScene.setCapScale(capScale);
    this.liveCapTotal = COMPARE_TUNABLES.marbleTotalCap * capScale;
    // Two sand-grain tiers, one boolean: weak (no-bloom OR mobile) halves the
    // pool so the signals never stack down to a quarter. Activation-captured.
    this.compareScene.setGrainBudget(sandGrainBudget(this.useBloom, isMobile));

    this.slider = 0;
    this.paused = false;
    this.panel.setPaused(false);
    this.autoMelt = true;
    this.panel.setAutoMelt(true);
    this.frameInitial();
    await this.commitPair(DEFAULT_CONTAINER, DEFAULT_FILLER);
  }

  deactivate(): void {
    this.active = false;
    this.bandObserver?.disconnect();
    this.bandObserver = null;
    this.bandDirty = true;
    this.compareScene.setVisible(false);
    const ui = document.getElementById('volume-compare-ui');
    if (ui) ui.style.display = 'none';
    this.controls.enabled = false;
    window.removeEventListener('keydown', this.handleKeyDown);
    this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.domElement.removeEventListener('pointercancel', this.clearDrag);
    this.domElement.removeEventListener('lostpointercapture', this.clearDrag);
    window.removeEventListener('blur', this.clearDrag);
    this.clearDrag(); // clear the framing freeze + tap state explicitly on exit
    // Synchronously clear any live grains/spill so nothing lingers into the next entry.
    this.compareScene.cancelTransients();

    const topBar = document.getElementById('top-bar');
    if (topBar) topBar.style.display = this.topBarPrevDisplay ?? '';
    this.topBarPrevDisplay = null;

    this.picker.close();
    this.panel.showEndCard(null);
    this.panel.placePreviewLabel(null);
    // Cancel any in-flight texture load by bumping the generation.
    this.session = commitSession(this.session.generation);
    this.panel.setLoading(false);
    this.compareScene.setDimmed(false);
    // Hand the pair's textures and the atmosphere shell back: the next
    // activate() reloads its pair regardless, and the planetarium's memory
    // envelope cannot see what this mode leaves resident.
    this.compareScene.releasePairResources();
  }

  dispose(): void {
    this.deactivate();
    this.controls.dispose();
    this.compareScene.dispose();
  }

  // ---- per-frame -----------------------------------------------------------

  /** One tick. `willDraw` is whether it ends in a drawn frame — false only
   *  where the Frame rate row's target skips one. The pour and the camera run
   *  on every tick; the preview label is anchored to the camera, so it is
   *  written on the ticks that draw, and the gauge counts those too. */
  update(dt: number, willDraw = true): void {
    if (!this.active) return;
    this.applyCardPan(dt);
    this.applyMeasuredFraming(dt);
    this.controls.update();
    this.compareScene.update(this.camera);
    this.compareScene.tickReveal(dt); // ease the vessel in after a pair load (held hidden meanwhile)

    if (this.texturesReady && !this.comparison.subUnity) {
      const ctl = this.pourControl();
      const status = this.compareScene.updateSim(dt, ctl);
      this.lastStatus = status;
      this.runPhases(status, dt);
      this.panelClock += dt;
      if (this.panelClock >= PANEL_TICK_S) {
        this.tickPanel(status);
        this.panelClock = 0;
      }
    }
    if (willDraw) this.updateMobilePreviewLabel();

    this.presentAccumS += dt;
    if (willDraw && this.presentAccumS > 0) {
      this.fpsSamples.push(1 / this.presentAccumS);
      if (this.fpsSamples.length > FPS_WINDOW) this.fpsSamples.shift();
    }
    if (willDraw) this.presentAccumS = 0;
  }

  /**
   * Pan the view sideways while the end-card plaque is up so the filled vessel
   * clears the card. Applied as a pan (target + camera by the same delta) so the
   * camera→target distance is unchanged and the distance-keyed resize is
   * indifferent. Desktop only — the mobile card is a bottom sheet.
   */
  private applyCardPan(dt: number): void {
    const desktop = viewportSize().width > MOBILE_BREAKPOINT_PX;
    const want = desktop && this.cardPresented && this.panel.isEndCardShown() ? CARD_PAN_X : 0;
    this.cardPanX += (want - this.cardPanX) * (1 - Math.exp(-dt / 0.1)); // ~300 ms ease
    const delta = this.cardPanX - this.appliedPanX;
    if (Math.abs(delta) > 1e-6) {
      this.controls.target.x += delta;
      this.camera.position.x += delta;
      this.appliedPanX = this.cardPanX;
    }
  }

  /**
   * MEASURED framing (replaces the old fixed applyPourPan): on a ≤640px phone the
   * pour panel is a bottom bar (and the end card a bottom sheet), so the visible
   * band runs from under the Leave chip down to the top edge of whichever bottom
   * occluder is up — the end-card sheet if shown, else the bar. Pan the vessel so
   * it centres on the screen's top half above that occluder (barTop / 2) and never
   * sits behind it; if that would put the drawn vessel's top under Leave, push it
   * down until it clears. The magnitude is measured from the occluder's top edge
   * and the vessel's depth rather than a fixed guess, so it re-tracks the row-4
   * grow, the card open/close, and resize. Same equal-translation trick as the
   * card pan (target + camera together), so zoom and the distance-keyed resize
   * stay indifferent. Desktop keeps the top-right panel + horizontal applyCardPan
   * and gets no vertical pan.
   *
   * The band can be shorter than the vessel (the end card, or the pour bar on a
   * short phone): then the camera also backs off along its line of sight (an
   * eased fit scale on the default distance) until the vessel fits between Leave
   * and the occluder, and comes back when the room does. Under the end card it
   * also keeps a margin each side; the pour pose keeps its own width framing
   * (fitPreviewMobile). A user zoom wins: the fit moves the camera only while it
   * still sits at the default distance times the fit already applied.
   */
  private applyMeasuredFraming(dt: number): void {
    this.remeasureBand();
    const viewport = viewportSize();
    const ease = 1 - Math.exp(-dt / 0.25); // ~0.7 s
    let wantPanY = this.pourPanY; // hold by default (desktop, sub-unity, or mid-drag)
    let wantFit = this.fitScale;
    // Freeze while the user is orbiting so the centring never fights a vertical
    // drag; resume centring the moment they let go.
    if (viewport.width <= MOBILE_BREAKPOINT_PX && !this.comparison.subUnity && !this.dragging) {
      const vw = viewport.width || 1;
      const vh = viewport.height || 1;
      const barTop = this.measuredBandTopPx > 0 ? this.measuredBandTopPx : vh;
      const ceil = this.measuredBandCeilPx;
      // Measure the ACTUAL projected vessel (includes the pan applied so far) and
      // drive its centre to the target — a feedback loop, so it is exact
      // regardless of the elevation/target baseline the analytic pan mis-estimated.
      const v = this.projectVessel(this.compareScene.vesselDrawnRadius());
      let desiredCentrePx = barTop / 2;
      const aboveCentre = v.cy - v.top; // the drawn silhouette above the centre
      if (desiredCentrePx - aboveCentre < ceil) desiredCentrePx = ceil + aboveCentre;
      const errPx = v.cy - desiredCentrePx; // + → vessel too low
      const p11 = this.camera.projectionMatrix.elements[5] || 2.7;
      const worldPerPx = v.depth / (p11 * vh * 0.5);
      wantPanY = this.pourPanY - errPx * worldPerPx; // pan up (−) to lift a low vessel
      // The size shrinks with distance, so the fit already applied times the live
      // overflow is the fit the vessel needs (a feedback loop like the pan).
      const overHeight = (v.bottom - v.top + FIT_SPARE_V_PX) / Math.max(1, barTop - ceil);
      const overWidth = this.panel.isEndCardShown() ? (v.right - v.left + FIT_SPARE_H_PX) / vw : 0;
      wantFit = Math.max(1, this.appliedFitScale * Math.max(overHeight, overWidth));
    } else if (viewport.width > MOBILE_BREAKPOINT_PX || this.comparison.subUnity) {
      wantPanY = 0; // desktop / sub-unity: no vertical pan (applyCardPan owns the card)
      wantFit = 1;
    }
    this.pourPanY += (wantPanY - this.pourPanY) * ease;
    const delta = this.pourPanY - this.appliedPanY;
    if (Math.abs(delta) > 1e-6) {
      this.controls.target.y += delta;
      this.camera.position.y += delta;
      this.appliedPanY = this.pourPanY;
    }
    // The fit: only while the camera still sits where the framing put it.
    const offset = this.fitOffsetScratch.copy(this.camera.position).sub(this.controls.target);
    const atDefault = Math.abs(offset.length() - this.lastDefaultDistance * this.appliedFitScale) < 0.05;
    if (!atDefault) return;
    this.fitScale += (wantFit - this.fitScale) * ease;
    if (Math.abs(this.fitScale - this.appliedFitScale) > 1e-6) {
      const dist = this.lastDefaultDistance * this.fitScale;
      // OrbitControls would clamp a fit past its zoom-out limit straight back.
      this.controls.maxDistance = Math.max(this.controls.maxDistance, dist);
      this.camera.position.copy(this.controls.target).add(offset.setLength(dist));
      this.appliedFitScale = this.fitScale;
    }
  }

  /**
   * Measure the top edge (px from the viewport top) of the bottom occluder — the
   * end-card sheet if it is up (the bar hides under it), else the pour bar — and
   * the band's ceiling under the Leave chip. Both 0 on desktop (no bottom
   * occluder, no vertical pan). Measured only when flagged dirty: activation, a
   * resize, the end card appearing or going, or the bar changing size (a
   * ResizeObserver, created the first time the bar is measured, catches the row
   * growing; without the API those changes are picked up by the next resize or
   * end-card edge).
   */
  private remeasureBand(): void {
    const endCardShown = this.panel.isEndCardShown();
    if (endCardShown !== this.bandEndCardShown) {
      this.bandEndCardShown = endCardShown;
      this.bandDirty = true;
    }
    if (!this.bandDirty) return;
    this.bandDirty = false;
    const viewport = viewportSize();
    if (viewport.width > MOBILE_BREAKPOINT_PX) {
      this.measuredBandTopPx = 0;
      this.measuredBandCeilPx = 0;
      return;
    }
    // Leave's rect already carries the safe-area inset its CSS adds.
    const leave = document.getElementById('compare-leave');
    this.measuredBandCeilPx = leave ? leave.getBoundingClientRect().bottom + LEAVE_CLEARANCE_PX : 0;
    const vh = viewport.height || 1;
    if (endCardShown) {
      const card = document.querySelector('.compare-endcard-card') as HTMLElement | null;
      if (card) {
        this.measuredBandTopPx = card.getBoundingClientRect().top;
        return;
      }
    }
    const bar = document.getElementById('compare-panel');
    if (bar && !this.bandObserver && typeof ResizeObserver !== 'undefined') {
      this.bandObserver = new ResizeObserver(() => { this.bandDirty = true; });
      this.bandObserver.observe(bar);
    }
    this.measuredBandTopPx = bar ? bar.getBoundingClientRect().top : vh;
  }

  /**
   * The vessel (a sphere of radius r at the origin) through the live camera: its
   * projected centre (px), its view-space depth, and the exact screen box of its
   * silhouette. Off-axis a sphere projects larger than r over its depth and not
   * centred on its centre's projection, so each edge comes from the plane through
   * the camera's own x (or y) axis tangent to the sphere.
   */
  private projectVessel(r: number): {
    cx: number; cy: number; depth: number; top: number; bottom: number; left: number; right: number;
  } {
    const { width, height } = viewportSize();
    const vw = width || 1;
    const vh = height || 1;
    // Refresh the camera matrices so the projection reflects THIS frame's pose
    // (updateMatrixWorld sets matrixWorld; project reads matrixWorldInverse).
    this.camera.updateMatrixWorld();
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();
    this.vesselCenterScratch.set(0, 0, 0).project(this.camera);
    const cx = (this.vesselCenterScratch.x * 0.5 + 0.5) * vw;
    const cy = (1 - (this.vesselCenterScratch.y * 0.5 + 0.5)) * vh;
    const e = this.camera.matrixWorldInverse.elements; // the origin in view space is the translation
    const x = e[12];
    const y = e[13];
    const depth = Math.max(r + 1e-3, -e[14]);
    const p = this.camera.projectionMatrix.elements;
    const p00 = p[0] || 1;
    const p11 = p[5] || 2.7;
    // Slopes (y/depth or x/depth) of the two tangent planes along one axis.
    const k = depth * depth - r * r;
    const slopes = (c: number): [number, number] => {
      const root = r * Math.sqrt(Math.max(0, c * c + k));
      return [(c * depth - root) / k, (c * depth + root) / k];
    };
    const [yLo, yHi] = slopes(y);
    const [xLo, xHi] = slopes(x);
    return {
      cx,
      cy,
      depth,
      top: (1 - p11 * yHi) * vh * 0.5,
      bottom: (1 - p11 * yLo) * vh * 0.5,
      left: (1 + p00 * xLo) * vw * 0.5,
      right: (1 + p00 * xHi) * vw * 0.5,
    };
  }

  /** The drawn vessel's screen box (px) — QA asserts it clears the band. */
  private vesselScreenBox(): { top: number; bottom: number; left: number; right: number } {
    const v = this.projectVessel(this.compareScene.vesselDrawnRadius());
    return { top: v.top, bottom: v.bottom, left: v.left, right: v.right };
  }

  /** Phase + slider + pause → the scene's per-frame commands. */
  private pourControl(): PourControl {
    const n = this.comparison.n;
    const melted = this.lastStatus?.melted ?? 0;
    const rawTarget = sliderTargetCount(n, this.slider);
    let targetCount = Math.max(rawTarget, melted); // drain floor (can't un-melt)
    let spawnEnabled = false;
    let meltRate = 0;
    let rainEnabled = false;
    switch (this.session.phase) {
      case 'pouring':
        spawnEnabled = true;
        break;
      case 'melting':
        meltRate = COMPARE_TUNABLES.meltPerSec;
        break;
      case 'raining':
        spawnEnabled = true;
        rainEnabled = true;
        // Keep the bottom-melt running so the pile always clears (a lone ball
        // floating above the risen level would never be consumed otherwise).
        meltRate = COMPARE_TUNABLES.meltPerSec;
        targetCount = n; // fill the volume to N
        break;
    }
    // Rewritten in place each frame (the scene never retains the commands).
    const ctl = this.ctlScratch;
    ctl.targetCount = targetCount;
    ctl.spawnEnabled = spawnEnabled;
    ctl.meltRate = meltRate;
    ctl.rainEnabled = rainEnabled;
    ctl.paused = this.paused;
    ctl.regime = this.comparison.regime;
    return ctl;
  }

  /** Run the phase machine off the scene's status (frozen while paused). */
  private runPhases(s: PourStatus, dt: number): void {
    if (this.paused) return;
    const n = this.comparison.n;
    const target = sliderTargetCount(n, this.slider);
    switch (this.session.phase) {
      case 'settling':
        // Pour whenever the target is unmet, judged per regime (targetReached):
        // marbles + sand floor the target to whole balls (the same floor as
        // target-met, or the two ping-pong); boulders compare the fractional melt
        // volume, so "half" of a 1.73 pair (0.865) pours and a 0.3 → 0.7 raise
        // pours the delta. Sand pours the stream now.
        if (!targetReached(target, s.poured, this.comparison.regime)) {
          this.fire('pour');
        }
        break;
      case 'pouring':
        if (this.comparison.regime === 'boulders') {
          if (s.bouldersDone) this.fire(this.sliderAtFillIt() ? 'fill-complete' : 'target-met');
        } else if (this.comparison.regime === 'sand') {
          // Sand: a full fill leaves via the VISUAL rim (top-out → spilling); a
          // partial target settles back (no card), exactly like a marble partial.
          if (this.sliderAtFillIt()) {
            if (s.fillFraction >= 1 - 1e-3 && liquidAtRim(s.liquidLevelY, LIQUID_RIM_Y, CONTAINER_R)) {
              this.compareScene.topOffSand();
              this.fire('top-out');
            }
          } else if (targetReached(target, s.poured, 'sand')) {
            this.fire('target-met');
          }
        } else if (targetReached(target, s.poured, this.comparison.regime)) {
          // Marbles reach floor(target) — poured is a whole-ball count, and a
          // fractional target (e.g. 287.6) would otherwise strand the pour at 287
          // just below target − 0.5 and never settle.
          this.fire('target-met');
          this.brimTime = 0;
        } else {
          const candidate =
            (s.atPackCeiling || s.live >= this.liveCapTotal || s.pileAtMouth) &&
            s.asleepFrac >= 0.5;
          this.brimTime = candidate ? this.brimTime + dt : 0;
          if (this.brimTime >= COMPARE_TUNABLES.brimQuietS) {
            if (this.sliderAtFillIt()) {
              this.brimAtHit = brimStats(n, s.poured);
              this.brimPileSize = s.poured;
              this.fire('brim-hit');
            } else {
              this.fire('target-met');
            }
            this.brimTime = 0;
          }
        }
        break;
      case 'brim':
        this.autoMeltTimer += dt;
        if (this.autoMelt && this.autoMeltTimer >= COMPARE_TUNABLES.autoMeltDelayS) {
          this.fire('melt-start');
        }
        break;
      case 'melting':
        if (s.melted >= 0.15 * Math.max(1, this.brimPileSize)) this.fire('melt-open');
        break;
      case 'raining': {
        // Whole marbles fill only floor(N)/N (no fractional ball), so completion
        // is "every whole ball poured and melted, the pile empty" — then top the
        // last fractional ball-volume off so the liquid reads exactly full. The
        // overflow spill waits for the VISUAL rim (the 0.35 s level ease trails
        // the count), so it can't fire before the surface arrives.
        const nFloor = Math.floor(n + 1e-9);
        if (s.poured >= nFloor - 0.5 && s.live === 0 && s.melted >= nFloor - 0.5) {
          this.compareScene.topOffLiquid();
          if (liquidAtRim(s.liquidLevelY, LIQUID_RIM_Y, CONTAINER_R)) this.fire('top-out');
        }
        break;
      }
      case 'spilling':
        // The overflow garnish runs; the end-card delay is spent here (so the
        // card presents right at complete). A tap skips straight to the card.
        this.endCardTimer += dt;
        if (this.endCardTimer >= COMPARE_TUNABLES.endCardDelayS) this.fire('fill-complete');
        break;
      case 'complete':
        // Boulders arrive here with no spill beat, so they still wait the delay;
        // marbles/sand already spent it in `spilling` (this.spilled). Auto-present
        // once; a dismiss (Esc / ✕) must stick. Defers while the picker is open.
        this.endCardTimer += dt;
        if (
          !this.cardPresented &&
          this.endCardTimer >= (this.spilled ? 0 : COMPARE_TUNABLES.endCardDelayS) &&
          !this.picker.isOpen()
        ) {
          this.cardPresented = true;
          this.showEndCard();
        }
        break;
    }
  }

  private fire(event: CompareEvent): void {
    const next = nextPhase(this.session.phase, event);
    if (!next) return;
    this.session.phase = next;
    this.onEnterPhase(next);
  }

  private onEnterPhase(phase: ComparePhase): void {
    switch (phase) {
      case 'brim':
        this.autoMeltTimer = 0;
        this.panel.showMelt(true);
        break;
      case 'melting':
        // Hide the Melt button (melt started) but KEEP the row-4 unit live through
        // melting — the brief keeps Melt/Auto-melt present across brim AND melting.
        this.panel.showMelt(false, true);
        break;
      case 'raining':
        this.panel.showMelt(false, false); // reconcile underway — drop the row-4 unit
        break;
      case 'spilling':
        // The overflow garnish (marbles AND sand); the end-card delay runs here.
        this.spilled = true;
        this.endCardTimer = 0;
        this.compareScene.beginSpill();
        this.panel.showMelt(false);
        break;
      case 'complete':
        this.endCardTimer = 0;
        this.panel.showMelt(false);
        // Cull the airborne spill/plume/droplet strays over ~0.5 s so the end card
        // settles over a clean scene (a graceful fade, not the instant swap clear).
        this.compareScene.retireTransients();
        break;
    }
  }

  private sliderAtFillIt(): boolean {
    // Full ONLY when the target is exactly N (the "fill it" preset lands slider = 1,
    // and dragging to the max reaches it). A raw near-max drag (0.995–0.999) targets
    // ~98.9%–99.8% of N, so it settles quietly as a partial — no brim/card, and sand
    // never hangs in `pouring` waiting for a top-out its sub-N target can't reach.
    return sliderFillsExactly(this.comparison.n, this.slider);
  }

  // ---- panel refresh (~10 Hz) ---------------------------------------------

  private tickPanel(s: PourStatus): void {
    this.panel.setReadout(this.odometerText(s), this.statusLine(s));
    const n = this.comparison.n;
    this.panel.setSliderTrack(sliderForTarget(n, s.poured), this.slider, this.fillerColor());
    this.updateGhost(s);
  }

  private odometerText(s: PourStatus): string {
    // Whole-ball count through the marble pour; at the finish it lands on the
    // headline number (the liquid is topped to the exact ratio there). Boulders +
    // sand always run the ratio voice. Pure rule in odometerString.
    return odometerString(this.comparison.regime, this.session.phase, s.poured);
  }

  /** The ghost ring previews the target level and hides once it is satisfied. */
  private updateGhost(s: PourStatus): void {
    if (this.comparison.subUnity || this.comparison.regime === 'sand' || this.slider < 0.001) {
      this.compareScene.setGhostTarget(0, this.fillerColor());
      return;
    }
    const n = this.comparison.n;
    const target = sliderTargetCount(n, this.slider);
    const targetFrac = target / Math.max(n, 1e-9);
    // Satisfied per regime (the same rule the phase machine pours by), so the
    // ring neither lingers after a marble target's floor is met nor vanishes
    // mid-melt on a boulder's fractional progress.
    const reachedSolid = targetReached(target, s.poured, this.comparison.regime);
    const reachedLiquid = Math.abs(s.fillFraction - targetFrac) < 0.01; // liquid reached the line
    this.compareScene.setGhostTarget(reachedSolid || reachedLiquid ? 0 : targetFrac, this.fillerColor());
  }

  private statusLine(s: PourStatus): string {
    if (this.paused) return pausedStatus(this.hasFinePointer);
    switch (this.session.phase) {
      case 'settling':
        // Clear the label once the pile is actually at rest (don't read "settling…"
        // for seconds after it visibly stopped).
        return s.asleepFrac < 0.92 ? 'settling…' : '';
      case 'pouring':
        if (this.comparison.regime === 'boulders') {
          // Sentence-initial too: "The Sun can't fit…", never "the Sun can't fit…".
          return capitalizeSentence(
            `${bodyDisplayName(this.filler)} can't fit through any opening — it melts on the glass.`,
          );
        }
        return '';
      case 'brim':
        return this.brimAtHit
          ? `${this.brimAtHit.packedCount} poured — solid spheres leave gaps. Melt them and all ${this.brimAtHit.ratioText} fit.`
          : '';
      case 'melting':
        return 'melting…';
      case 'raining':
        return 'still pouring — new arrivals melt in';
      case 'spilling':
      case 'complete':
        return 'full to the brim';
      default:
        return '';
    }
  }

  private fillerColor(): number {
    return this.compareScene.fillerTintHex();
  }

  // ---- controls ------------------------------------------------------------

  private onSlider(f: number): void {
    this.slider = Math.min(1, Math.max(0, f));
    if (this.paused) this.setPaused(false);
    if (this.lastStatus) this.updateGhost(this.lastStatus);
  }

  private onPreset(key: PresetKey): void {
    const n = this.comparison.n;
    let s: number;
    switch (key) {
      case '10':
        s = Math.pow(0.1, 1 / COMPARE_TUNABLES.sliderGamma);
        break;
      case 'half':
        s = Math.pow(0.5, 1 / COMPARE_TUNABLES.sliderGamma);
        break;
      case 'one':
        s = sliderForTarget(n, 1);
        break;
      case 'fill':
      default:
        s = 1;
        break;
    }
    this.panel.setSliderValue(s);
    this.onSlider(s);
  }

  private onMelt(): void {
    if (this.paused) this.setPaused(false);
    if (this.session.phase === 'brim') this.fire('melt-start');
  }

  private onAutoMelt(on: boolean): void {
    this.autoMelt = on;
    this.panel.setAutoMelt(on);
    if (this.paused) this.setPaused(false);
  }

  private setPaused(paused: boolean): void {
    this.paused = paused;
    this.panel.setPaused(paused);
    if (this.lastStatus) this.tickPanel(this.lastStatus);
  }

  // ---- Esc cascade ---------------------------------------------------------

  private escCascade(): void {
    // Overlays close first, even while paused: an open picker or end card must
    // dismiss before the "paused → leave" shortcut fires. Pause is a mode flag,
    // not a phase, so escIntent answers 'pause-pour' forever — handle leave here
    // once no overlay is open.
    const intent = escIntent({
      pickerOpen: this.picker.isOpen(),
      endCardShown: this.panel.isEndCardShown(),
      phase: this.session.phase,
    });
    if (intent === 'close-picker') {
      this.picker.close();
      return;
    }
    if (intent === 'dismiss-card') {
      this.dismissEndCard();
      return;
    }
    if (this.paused) {
      this.requestExit();
      return;
    }
    switch (intent) {
      case 'pause-pour':
        this.setPaused(true);
        break;
      case 'skip-spill':
        // The overflow garnish is cosmetic — jump straight to the card, exactly
        // like a canvas tap during spilling (the grains finish falling under it).
        this.fire('fill-complete');
        break;
      case 'leave':
        this.requestExit();
        break;
    }
  }

  // ---- picker / pair commits ----------------------------------------------

  private openPicker(slot: ChipSlot): void {
    this.pickerActiveSlot = slot;
    this.panel.showEndCard(null); // one-modal-at-a-time
    this.picker.open(slot, this.container, this.filler);
  }

  private onPickerPick(name: string): void {
    const slot = this.pickerActiveSlot;
    this.picker.close();
    if (slot === 'container') void this.commitPair(name, this.filler);
    else void this.commitPair(this.container, name);
  }

  private swapPair(): void {
    void this.commitPair(this.filler, this.container);
  }

  /** A Try-next row commits the pair the ROW names (the end-card model filters
   *  the curated list, so a positional index would land on the wrong pair). */
  private commitTryNext(container: string, filler: string): void {
    if (meanRadiusKm(container) === null || meanRadiusKm(filler) === null) return;
    this.panel.showEndCard(null);
    void this.commitPair(container, filler);
  }

  /** "Pour again" replays the run: reset, then re-commit the finished slider
   *  target (auto-melt untouched) so it actually pours — after a fill-it run the
   *  whole arc re-runs, not just an empty vessel. */
  private pourAgain(): void {
    this.panel.showEndCard(null);
    const replay = this.slider;
    this.resetSession();
    if (replay > 0) {
      this.panel.setSliderValue(replay);
      this.onSlider(replay);
    }
  }

  private dismissEndCard(): void {
    this.panel.showEndCard(null);
    // The filled vessel stays on stage; phase remains complete until a reset/pair change.
  }

  private showEndCard(): void {
    this.panel.showEndCard(this.buildEndCardModel());
  }

  private buildEndCardModel(): EndCardModel {
    return endCardModel(this.container, this.filler, this.comparison, this.brimAtHit);
  }

  // ---- pair commit ---------------------------------------------------------

  private async commitPair(container: string, filler: string): Promise<void> {
    this.container = container;
    this.filler = filler;
    this.comparison = buildComparison(container, filler);
    this.session = commitSession(this.session.generation);
    const gen = this.session.generation;
    this.texturesReady = false;
    this.resetPourState();
    // Synchronously kill any live grains/spill BEFORE the async texture load — the
    // update loop stops driving the pool while texturesReady is false, so without
    // this the old pair's grains would freeze visibly through the load window.
    this.compareScene.cancelTransients();

    this.panel.render(this.panelState());
    this.panel.showEndCard(null);
    this.panel.setLoading(true);
    this.compareScene.setDimmed(true);
    // Hold the vessel hidden until the new pair is fully applied — the reveal eases
    // back in from afterPairReady, so the load window never shows the outgoing map
    // or a ghost-less shell (mode entry stacks this behind the #mode-transition veil).
    this.compareScene.beginPairLoad();

    await this.compareScene.applyPair(
      this.comparison,
      container,
      filler,
      () => isStale(gen, this.session.generation),
    );
    if (isStale(gen, this.session.generation)) return; // a newer pick won

    this.texturesReady = true;
    this.panel.setLoading(false);
    this.compareScene.setDimmed(false);
    this.afterPairReady();
  }

  /** Zero the pour-session UI state (not the scene — applyPair/resetSession do that). */
  private resetPourState(): void {
    this.slider = 0;
    // The chip is the one reader of this flag that render() never repaints:
    // tell it, or a reset from a paused pour leaves ▶ standing over a running one.
    this.paused = false;
    this.panel.setPaused(false);
    this.brimTime = 0;
    this.autoMeltTimer = 0;
    this.endCardTimer = 0;
    this.brimAtHit = null;
    this.brimPileSize = 0;
    this.cardPresented = false;
    this.spilled = false;
    this.lastStatus = null;
    this.panel.setSliderValue(0);
    this.panel.showMelt(false);
  }

  /** Textures live: fire 'ready' (→ settling), set the sub-unity/normal staging, frame. */
  private afterPairReady(): void {
    // The pair is fully presented (ghost, halo, filler, mouth all applied) — ease
    // the held vessel in. resetSession lands here too with the reveal already at 1.
    this.compareScene.revealPair();
    // commitSession left the phase in 'loading'; only 'ready' leaves it.
    this.fire('ready');
    if (this.comparison.subUnity) {
      this.compareScene.showSubUnity(this.comparison);
      this.panel.setTeaser(this.teaserText());
      this.controls.maxDistance = SUB_UNITY_MAX_DISTANCE;
    } else {
      this.panel.setTeaser(null);
      this.controls.maxDistance = VC_FRAMING.maxDistance;
    }
    this.compareScene.setGhostTarget(0, this.fillerColor());
    this.frameForComparison();
  }

  private teaserText(): string {
    // "the other way round: ⟨N⟩ fit" — the count with the pair swapped.
    const swapped = buildComparison(this.filler, this.container);
    return formatCount(swapped.n);
  }

  private panelState() {
    // Sand is pourable now (the stream). Only the sub-unity teaser hides the pour
    // controls. The melt controls (Melt affordance + Auto-melt toggle) show for
    // MARBLES only — they alone pack solids at the brim and reconcile by melting.
    // Sand fills liquid-like (never packs); boulders always melt automatically
    // (no brim beat, no manual Melt), so the toggle would be inert for both.
    const pourable = !this.comparison.subUnity;
    const showMeltControls = this.comparison.regime === 'marbles';
    const intro = compareIntroModel(this.container, this.filler, this.comparison);
    const presets: { key: PresetKey; label: string }[] =
      this.comparison.regime === 'boulders'
        ? [
            { key: 'one', label: '1' },
            { key: 'half', label: 'half' },
            { key: 'fill', label: intro?.fillAction ?? 'fill it' },
          ]
        : [
            { key: '10', label: '10%' },
            { key: 'half', label: 'half' },
            { key: 'fill', label: intro?.fillAction ?? 'fill it' },
          ];
    return {
      container: this.container,
      filler: this.filler,
      comparison: this.comparison,
      pourable,
      showMeltControls,
      presets,
      intro,
    };
  }

  /** Follow the true-scale filler preview on phones without adding a 3D sprite. */
  private updateMobilePreviewLabel(): void {
    const presence = this.compareScene.previewPresence();
    if (
      viewportSize().width > MOBILE_BREAKPOINT_PX ||
      !this.texturesReady ||
      this.comparison.subUnity ||
      this.comparison.regime === 'sand' ||
      presence <= 0.12
    ) {
      this.panel.placePreviewLabel(null);
      return;
    }

    const viewport = viewportSize();
    const width = viewport.width || 1;
    const height = viewport.height || 1;
    const b = this.compareScene.previewBounds();
    this.camera.updateMatrixWorld();
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();
    const projected = this.previewLabelScratch.set(b.x, b.y, b.z).project(this.camera);
    const x = (projected.x * 0.5 + 0.5) * width;
    const y = (1 - (projected.y * 0.5 + 0.5)) * height;
    const depth = -this.previewLabelScratch.set(b.x, b.y, b.z)
      .applyMatrix4(this.camera.matrixWorldInverse).z;
    const p11 = this.camera.projectionMatrix.elements[5] || 2.7;
    const radiusPx = ((p11 * b.r) / Math.max(0.001, depth)) * (height / 2) * presence;
    const top = y - radiusPx - 7;
    const barTop = this.measuredBandTopPx > 0 ? this.measuredBandTopPx : height;
    if (top < 38 || top > barTop - 12 || x < 12 || x > width - 12) {
      this.panel.placePreviewLabel(null);
      return;
    }
    this.panel.placePreviewLabel({
      x: Math.min(width - 46, Math.max(46, x)),
      top,
      diameter: Math.max(12, radiusPx * 2),
    });
  }

  /** Reset — same pair, cheap: re-zero the sim + liquid + UI, one generation bump. */
  private resetSession(): void {
    // Inert while a pair load is in flight: declaring "ready" here would flip a
    // half-loaded scene live (or strand the loading chip). The Reset control is
    // visually disabled during the swap; the in-flight commit lands moments later.
    if (!this.texturesReady) return;
    this.session = commitSession(this.session.generation);
    this.resetPourState();
    this.panel.showEndCard(null);
    this.compareScene.resetSession(this.comparison, this.filler);
    this.texturesReady = true; // textures already live — never sit in loading
    this.afterPairReady();
  }

  // ---- framing -------------------------------------------------------------

  private frameForComparison(): void {
    this.camera.up.set(0, 1, 0);
    // A fresh frame wipes any pan (end-card X, phone-pour Y): target back on axis.
    this.cardPanX = 0;
    this.appliedPanX = 0;
    this.pourPanY = 0;
    this.appliedPanY = 0;
    this.fitScale = 1; // and the end-card fit: the camera goes back to the default
    this.appliedFitScale = 1;
    const aspect = this.camera.aspect;
    if (this.comparison.subUnity) {
      this.frameSubUnity(aspect);
      return;
    }
    this.controls.target.copy(VC_FRAMING.target);
    const top = this.compareScene.topExtentForPour(this.comparison);
    const dist =
      this.comparison.regime === 'boulders'
        ? tallSceneDistance(aspect, top, this.controls.maxDistance)
        : defaultOrbitDistance(aspect);
    // On a narrow phone the scale preview parks to the RIGHT of the vessel and clips
    // off-frame. Fit BOTH the vessel and the preview's bounding sphere horizontally.
    // Desktop (>640px) keeps the EXACT default numbers — this branch is skipped.
    if (viewportSize().width <= MOBILE_BREAKPOINT_PX && this.comparison.regime !== 'sand') {
      this.fitPreviewMobile(this.compareScene.previewBounds(), dist);
      return;
    }
    this.lastDefaultDistance = dist;
    this.camera.position.copy(orbitPose(VC_FRAMING.azimuthDeg, VC_FRAMING.elevationDeg, dist, this.controls.target));
    this.controls.update();
  }

  /**
   * Fit the vessel (sphere R=1 at origin) AND the scale preview (its bounding sphere)
   * inside [16, W−16] on a narrow phone: recenter on their SCREEN extents and pull back
   * until both clear the margin. Iterative in screen space (a one-shot framing call),
   * so it is exact under the orbit azimuth where world-x ≠ screen-x. Leaves the default
   * pose untouched if it already fits (small previews on a wide-enough phone).
   */
  private fitPreviewMobile(pb: { x: number; y: number; z: number; r: number }, startDist: number): void {
    const viewport = viewportSize();
    const W = viewport.width || 1;
    const vh = viewport.height || 1;
    const az = VC_FRAMING.azimuthDeg;
    const el = VC_FRAMING.elevationDeg;
    const ty = VC_FRAMING.target.y;
    const scratch = new THREE.Vector3();
    const margin = 18; // a hair over the ≥16px requirement, so rounding never dips under
    let dist = startDist;
    let targetX = VC_FRAMING.target.x;
    for (let iter = 0; iter < 24; iter++) {
      this.controls.target.set(targetX, ty, 0);
      this.camera.position.copy(orbitPose(az, el, dist, this.controls.target));
      this.camera.updateMatrixWorld();
      this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();
      const p11 = this.camera.projectionMatrix.elements[5] || 2.7;
      const projX = (x: number, y: number, z: number): number =>
        (scratch.set(x, y, z).project(this.camera).x * 0.5 + 0.5) * W;
      // Projected radius divides by VIEW-SPACE DEPTH (the perspective divide), not
      // the euclidean camera distance — distance ≥ depth, so distance would
      // UNDERSTATE every off-axis sphere and the loop could accept a clipped pose.
      const rPx = (r: number, x: number, y: number, z: number): number => {
        const depth = -scratch.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse).z;
        return ((p11 * r) / Math.max(0.001, depth)) * (vh / 2);
      };
      const vCx = projX(0, 0, 0);
      const vR = rPx(1, 0, 0, 0);
      const pCx = projX(pb.x, pb.y, pb.z);
      const pR = rPx(pb.r, pb.x, pb.y, pb.z);
      const left = Math.min(vCx - vR, pCx - pR);
      const right = Math.max(vCx + vR, pCx + pR);
      if (left >= margin && right <= W - margin) break;
      // Recenter the content between the margins AND ease out a touch — both run so a
      // centered-but-just-too-wide case (the 320px phone) still opens up the margin.
      const center = (left + right) / 2;
      targetX += (center - W / 2) / Math.max(vR, 1); // vR ≈ px per world unit at the vessel
      dist *= 1.04;
    }
    this.lastDefaultDistance = dist;
    this.controls.maxDistance = Math.max(this.controls.maxDistance, dist);
    this.controls.target.set(targetX, ty, 0);
    this.camera.position.copy(orbitPose(az, el, dist, this.controls.target));
    this.controls.update();
  }

  /**
   * Sub-unity staging, split by how big the filler is (fit-both fails at extreme
   * ratios — glass Earth would be a bead). r_f = n^(−1/3), the filler's studio
   * radius; the vessel is R = 1 and the filler is internally tangent at the
   * bottom pole (its top reaches 2·r_f − R).
   */
  private frameSubUnity(aspect: number): void {
    const R = 1;
    const rf = this.compareScene.subUnityRenderRf(); // the capped, actually-rendered radius
    const cy = this.compareScene.subUnityFillerCenterY(); // wedged filler centre
    const fillerTop = cy + rf;
    const vHalf = 20 * DEG2RAD; // half the 40° vertical FOV
    const hHalf = Math.atan(Math.tan(vHalf) * Math.max(aspect, 0.01));
    if (rf <= SUB_UNITY_LOOM_RF) {
      // Mild: fit both. Stack spans y ∈ [−R, fillerTop]; centre at its midpoint.
      this.controls.target.set(0, (fillerTop - R) / 2, 0);
      const halfH = (fillerTop + R) / 2 + 0.25;
      const distV = halfH / Math.tan(vHalf * 0.92);
      const distH = (rf + 0.25) / Math.tan(hHalf * 0.92); // the filler width (2·r_f) too
      const dist = Math.min(this.controls.maxDistance, Math.max(distV, distH));
      this.lastDefaultDistance = dist;
      this.camera.position.copy(orbitPose(VC_FRAMING.azimuthDeg, VC_FRAMING.elevationDeg, dist, this.controls.target));
    } else {
      // Honest loom: the GIANT owns the frame at its TRUE radius (Moon/Jupiter 40×),
      // the VESSEL shrinks to its readable/tappable floor — the smallness is the
      // story. Distance is keyed to the vessel's on-screen size (a hair above the
      // ≥90 px desktop / ≥56 px phone floor), not the giant's size.
      const target = new THREE.Vector3(0, 0.35, 0);
      this.controls.target.copy(target);
      const az = -33; // side azimuth catches the key-lit belly
      const viewport = viewportSize();
      const vhPx = Math.max(1, viewport.height);
      const floorPx = viewport.width <= MOBILE_BREAKPOINT_PX ? 60 : 96; // a hair above the 56/90 contract
      const p11 = 1 / Math.tan(vHalf); // vertical projection factor (screenR = p11·R·vh/2 / dist)
      const dist = Math.min(this.controls.maxDistance, (p11 * R * vhPx * 0.5) / floorPx);
      // Keep the camera OUTSIDE the giant: start near-level (shows the wedge
      // contact for moderate ratios) and DIP the elevation for the enormous ones
      // (a positive elevation sits the camera near a huge giant's bottom and can't
      // escape it; dipping under keeps the vessel at its floor size while clearing
      // the giant). Real pairs need only a few degrees (Moon/Jupiter exits at 5°,
      // Moon/Sun at 1°); the −24° floor is a guaranteed-outside fallback for
      // ratios beyond the catalog, never approached in practice.
      const fillerCenter = new THREE.Vector3(0, cy, 0);
      let el = 5;
      for (let i = 0; i < 60; i++) {
        if (orbitPose(az, el, dist, target).distanceTo(fillerCenter) >= rf + 0.4) break;
        el -= 1;
        if (el <= -24) { el = -24; break; }
      }
      this.lastDefaultDistance = dist;
      this.camera.position.copy(orbitPose(az, el, dist, target));
    }
    this.controls.update();
  }

  private frameInitial(): void {
    this.controls.target.copy(VC_FRAMING.target);
    this.camera.up.set(0, 1, 0);
    const dist = defaultOrbitDistance(this.camera.aspect);
    this.lastDefaultDistance = dist;
    this.camera.position.copy(orbitPose(VC_FRAMING.azimuthDeg, VC_FRAMING.elevationDeg, dist, VC_FRAMING.target));
    this.controls.update();
  }

  onResize(aspect: number): void {
    this.bandDirty = true;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.compareScene.onResize();
    // Re-fit only while the camera still sits at the default, end-card fit
    // included (a user zoom sticks).
    const current = this.camera.position.distanceTo(this.controls.target);
    if (Math.abs(current - this.lastDefaultDistance * this.appliedFitScale) < 0.05) {
      this.frameForComparison();
    }
  }

  // ---- dev bridge (DEV-only via window.__moon) -----------------------------

  private pickerActiveSlot: ChipSlot = 'container';

  devExit(): void {
    this.requestExit();
  }

  devPick(container: string, filler: string): boolean {
    if (meanRadiusKm(container) === null || meanRadiusKm(filler) === null) return false;
    void this.commitPair(container, filler);
    return true;
  }

  devSlider(f: number): boolean {
    this.panel.setSliderValue(f);
    this.onSlider(f);
    return true;
  }

  devMelt(): boolean {
    this.onMelt();
    return true;
  }

  devAutoMelt(on: boolean): boolean {
    this.onAutoMelt(on);
    return true;
  }

  devPreset(key: string): boolean {
    if (key !== '10' && key !== 'half' && key !== 'fill' && key !== 'one') return false;
    this.onPreset(key);
    return true;
  }

  devReset(): boolean {
    this.resetSession();
    return true;
  }

  /** Tap-to-skip the overflow spill (QA parity with a scene tap). */
  devSkip(): boolean {
    if (this.session.phase === 'spilling') this.fire('fill-complete');
    return this.session.phase === 'complete';
  }

  devEsc(): void {
    this.escCascade();
  }

  devEndCard(): EndCardModel | null {
    return this.panel.isEndCardShown() ? this.buildEndCardModel() : null;
  }

  devState(): CompareDevState {
    const s = this.lastStatus;
    // Projects the vessel's centre into vesselCenterScratch, read for vesselNdc.
    const vesselBox = this.vesselScreenBox();
    return {
      pair: [this.container, this.filler],
      n: this.comparison.n,
      across: this.comparison.across,
      regime: this.comparison.regime,
      subUnity: this.comparison.subUnity,
      phase: this.texturesReady ? this.session.phase : 'loading',
      texturesReady: this.texturesReady,
      fps: this.avgFps(),
      ghostMeanLum: this.compareScene.getGhostMeanLum(),
      emptyLift: this.compareScene.getEmptyLift(),
      poured: s?.poured ?? 0,
      melted: s?.melted ?? 0,
      live: s?.live ?? 0,
      asleepFrac: s?.asleepFrac ?? 1,
      fillFraction: s?.fillFraction ?? 0,
      target: sliderTargetCount(this.comparison.n, this.slider),
      slider: this.slider,
      autoMelt: this.autoMelt,
      paused: this.paused,
      pickerOpen: this.picker.isOpen(),
      endCardShown: this.panel.isEndCardShown(),
      boulderMeshes: this.compareScene.visibleBoulderMeshes(),
      mouthOpen: this.compareScene.mouthOpenAmount(),
      grainsLive: this.compareScene.grainsLive(),
      fallersLive: this.compareScene.fallersLive(),
      liquidLevelY: s?.liquidLevelY ?? 0,
      bandTopPx: this.measuredBandTopPx,
      bandCeilPx: this.measuredBandCeilPx,
      fitScale: this.appliedFitScale,
      vesselBox,
      vesselNdc: { x: this.vesselCenterScratch.x, y: this.vesselCenterScratch.y },
      frameDist: this.lastDefaultDistance,
      targetX: this.controls.target.x,
      maxDist: this.controls.maxDistance,
      starfieldPixelRatio: this.compareScene.getStarfieldPixelRatio(),
    };
  }

  devScatter(n: number): boolean {
    this.compareScene.scatter(n);
    return true;
  }

  devFreezeTime(on: boolean): boolean {
    this.compareScene.setTimeFrozen(on);
    return true;
  }

  devOrbit(azimuthDeg: number, elevationDeg = 20): boolean {
    const dist = this.camera.position.distanceTo(this.controls.target);
    this.camera.position.copy(orbitPose(azimuthDeg, elevationDeg, dist, this.controls.target));
    this.controls.update();
    return true;
  }

  private avgFps(): number {
    if (this.fpsSamples.length === 0) return 0;
    let sum = 0;
    for (const f of this.fpsSamples) sum += f;
    return sum / this.fpsSamples.length;
  }
}

/** Camera position on the orbit sphere for an azimuth/elevation/distance. */
function orbitPose(azDeg: number, elDeg: number, dist: number, target: THREE.Vector3): THREE.Vector3 {
  const az = azDeg * DEG2RAD;
  const el = elDeg * DEG2RAD;
  return new THREE.Vector3(
    dist * Math.sin(az) * Math.cos(el),
    dist * Math.sin(el),
    dist * Math.cos(az) * Math.cos(el),
  ).add(target);
}
