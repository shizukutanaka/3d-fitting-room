// App bootstrap and UI wiring. All state lives in one Outfit object;
// every change flows through update() -> applyOutfit + save (local only).

import { graphicsRecovery, loadingScreen } from './loading';
import { deviceStorage } from './storage';
import * as THREE from 'three';
import { buildAvatar, FIGURES, type FigureId } from './avatar';
import {
  LEG_RATIOS,
  WORLD_SCALE_MAX,
  WORLD_SCALE_MIN,
  DEFAULT_CALIBRATION,
  alignViewpoint,
  clampCalibration,
  loadCalibration,
  medianOf,
  type ViewpointAlignment,
  saveCalibration,
  type BodyCalibration,
} from './bodyscale';
import { applyOutfit, buildWarmupItems } from './items';
import { warmUpScene, type WarmupStats } from './warmup';
import { createStage } from './scene';
import { PhotoPreview } from './photo';
import {
  LANGS,
  LANG_LABELS,
  LANG_LOCALES,
  detectLang,
  getLang,
  setLang,
  t,
  type I18nKey,
  type Lang,
} from './i18n';
import {
  ACCESSORIES,
  BOTTOM_COLORS,
  BOTTOM_STYLES,
  GLASSES,
  HATS,
  OUTER_COLORS,
  OUTER_STYLES,
  POSES,
  SHOE_COLORS,
  SHOE_STYLES,
  TOP_COLORS,
  TOP_STYLES,
  DEFAULT_OUTFIT,
  isDress,
  randomOutfit,
  sanitizeName,
  sanitizeOutfit,
  saveOutfit,
  type Outfit,
} from './outfit';
import {
  changeLooks,
  exportLooks,
  exportReadableLooks,
  LOOKS_STORAGE_KEY,
  LookComparison,
  loadLooks,
  loadLookShelf,
  lookOf,
  planLookRestore,
  sameLook,
  sameVisibleLook,
  type Look,
  type LookChange,
  type LookResult,
  type LookUndo,
  type SavedLook,
} from './looks';
import { colorName, lookSearchText, lookSegments, lookSummaryText, personHeight, personSearchText, segmentText, summaryFilter } from './lookSummary';
import {
  addEntry,
  currentEntry,
  ROSTER_STORAGE_KEY,
  RosterStore,
  renameEntry,
  restoreEntry,
  upsertCurrent,
  type Roster,
  type RosterDeletion,
  type RosterEntry,
} from './roster';
import { exportPeople, MAX_BACKUP_BYTES, planRestore } from './peopleBackup';
import {
  loadLineage,
  recordLineage,
  type LineageEvent,
  type LineageKind,
} from './lineage';
import type { ExportedFile } from './export3d';
import { ModelDownload, type ModelFormat } from './modelDownload';
import {
  BODY_PARAM_KEYS,
  CHARACTER_PARAM_SPECS,
  HEIGHT_MAX,
  HEIGHT_MIN,
  fitzpatrickLabel,
  sanitizeCharacter,
  type CharacterParams,
} from './character';
import { decodeSeed, encodeSeed } from './seed';
import { synthesizeCharacter } from './genetics';
import {
  MUTATION_STRENGTHS,
  mutationCandidates,
  type MutationStrength,
} from './mutation';
import type { LlmSettings } from './llm';
import {
  describeCommandProtocol,
  executeCommands,
  validateCommands,
  type Command,
  type ExecutionResult,
} from './commands';
import type { GeneratedImage, ImagingSettings } from './imaging';
import {
  createVrRig,
  shouldOfferWebLaunch,
  vrActionId,
  type VrLookEntry,
  type VrRig,
  type VrSupport,
} from './vr';
import { FrameDiagnostics, diagLogJson, formatDiagLines, type DiagEntry } from './diagnostics';
import { FittingRoomSound } from './sound';
import { EditHistory } from './editundo';
import { buildShareUrl, copyShareText, seedFromInput, seedFromShareUrl } from './sharelink';
import { keepVideo, pickVideoMimeType, recordVideo } from './videoexport';
import { createGpuTimer, type GpuTimer } from './gputimer';

const LANG_KEY = 'fitting-room.lang.v1';
const canvas = document.getElementById('gl') as HTMLCanvasElement;

let savedLanguage: string | null = null;
try {
  savedLanguage = deviceStorage.getItem(LANG_KEY);
} catch {
  // Site storage can be blocked even for reads.
}
setLang(detectLang(savedLanguage));
document.documentElement.lang = getLang();

const loading = loadingScreen();
function openStage() {
  try {
    return createStage(canvas);
  } catch (error) {
    loading.fail('ui.graphicsError');
    throw error;
  }
}
const stage = openStage();
// The VR rig (vr.ts) is created near the bottom, once every
// host function it calls exists; outfit changes reach it
// through update() below, null-safely until then.
let vrRig: VrRig | null = null;
// Performance diagnostics state (the logic is further down, by the
// frame loop); declared here because the VR panel reads it.
const diag = new FrameDiagnostics();
const uiSound = new FittingRoomSound(deviceStorage);
let diagShown = new URLSearchParams(location.search).has('diag');
let diagRecording = false;
let gpuTimer: GpuTimer | null | undefined;
let diagBox: { root: HTMLElement; text: HTMLElement } | null = null;
// The roster is the save system (roster.ts): the person on
// stage is the roster's current entry, and every change is
// autosaved back into that entry. The first load migrates the
// pre-roster single save, so the person a returning user had is
// the person they get — byte for byte.
const rosterStore = new RosterStore();
const { roster: initialRoster, hadSavedPerson } = rosterStore.load();
let roster = initialRoster;
let rosterDeletion: RosterDeletion | undefined;
let outfit: Outfit = decodeSeed(currentEntry(roster).seed) ?? { ...DEFAULT_OUTFIT };
const sharedPerson = decodeSeed(seedFromShareUrl(location.href));
let previousPersonId = roster.currentId;
// Only the automatically created placeholder on a fresh device is disposable.
const sharedRoster = sharedPerson && (hadSavedPerson ? restoreEntry(roster, sharedPerson) : roster);
if (sharedPerson && sharedRoster) {
  roster = sharedRoster;
  outfit = sharedPerson;
}
// Body Scale Calibration (bodyscale.ts): height, leg ratio and the
// VR world-scale trim, stored on this device only. Optional: a first
// visit enters at the default height and can calibrate later from the
// character tab (calibration dialog).
const savedCalibration = loadCalibration(deviceStorage);
let calibration: BodyCalibration =
  savedCalibration ?? (hadSavedPerson ? clampCalibration({ heightM: outfit.character.height }) : { ...DEFAULT_CALIBRATION });
if (!hadSavedPerson && !sharedPerson) outfit = { ...outfit, character: { ...outfit.character, height: calibration.heightM } };
const FIGURE_KEY = 'fittingRoom.figure.v1';
function loadFigureChoice(): FigureId {
  try {
    const v = localStorage.getItem(FIGURE_KEY);
    return (FIGURES as readonly string[]).includes(v ?? '') ? (v as FigureId) : 'a';
  } catch {
    return 'a';
  }
}
// VR viewpoint alignment (bodyscale.ts alignViewpoint). A height
// counts as entered when the user saved a calibration or a person
// before, or sets one now; otherwise the default applies and a
// standing headset height may stand in for it during a session.
// The estimate is never written to storage.
let heightEntered = savedCalibration !== null || hadSavedPerson;
let sessionHeight: number | null = null;
let viewpoint: ViewpointAlignment | null = null;
const VIEWPOINT_SAMPLES = 45;
let headsetSamples: number[] = [];
/** Put a person on stage; a session height estimate overrides
 *  the stored stature for display only. */
function showCharacter(c: CharacterParams): void {
  const shown = sessionHeight === null ? c : { ...c, height: sessionHeight };
  rig.setCharacter(shown);
  stage.setSubjectHeight(shown.height);
}
function applyViewpoint(headsetYM: number): ViewpointAlignment {
  const v = alignViewpoint(heightEntered ? calibration.heightM : null, headsetYM, stage.player.scale.y);
  viewpoint = v;
  stage.player.position.y = v.floorOffsetM;
  const next = v.source === 'estimated' ? v.heightM : null;
  if (next !== sessionHeight) {
    sessionHeight = next;
    showCharacter(outfitOnStage().character);
  }
  return v;
}
function endViewpoint(): void {
  headsetSamples = [];
  viewpoint = null;
  if (sessionHeight !== null) {
    sessionHeight = null;
    showCharacter(outfitOnStage().character);
  }
}
function setCalibration(next: Partial<BodyCalibration>): void {
  if (next.heightM !== undefined) {
    heightEntered = true;
    sessionHeight = null;
    // An entered height replaces the estimate: measure again.
    if (viewpoint) {
      viewpoint = null;
      headsetSamples = [];
    }
  }
  calibration = clampCalibration({ ...calibration, ...next });
  saveCalibration(calibration, deviceStorage);
  // The trim scales the player rig, so the room (and the person)
  // read slightly larger or smaller in the headset.
  stage.player.scale.setScalar(1 / calibration.worldScale);
}
const rig = buildAvatar(outfit.character, loadFigureChoice(), calibration.legRatio);
stage.scene.add(rig.root);
stage.player.scale.setScalar(1 / calibration.worldScale);
stage.setSubjectHeight(outfit.character.height);
applyOutfit(rig, outfit);
stage.invalidateShadows();

async function changeBody(figure: FigureId, remember = false): Promise<void> {
  const request = rig.setBody(figure, calibration.legRatio);
  try {
    await request;
  } catch {
    if (request === rig.ready) showToast(t('ui.figureSwitchError'), 5000);
    return;
  }
  if (request !== rig.ready) return;
  if (remember) {
    try {
      deviceStorage.setItem(FIGURE_KEY, figure);
    } catch {
      // Storage disabled: keep the choice for this visit.
    }
  }
  renderOptions();
}

type TabId =
  | 'looks'
  | 'tops'
  | 'outer'
  | 'bottoms'
  | 'shoes'
  | 'hat'
  | 'glasses'
  | 'accessory'
  | 'pose'
  | 'character'
  | 'llm';
// The tab order is the product's statement of what it is
// (DESIGN.md §21): the fitting comes first — saved looks, then
// the wardrobe shelves — and the person-making machinery sits
// after the pose tab, demoted from the head of the panel where
// the drift had put it. The AI connection stays last.
const TABS: Array<{ id: TabId; key: I18nKey }> = [
  { id: 'looks', key: 'cat.looks' },
  { id: 'tops', key: 'cat.tops' },
  { id: 'outer', key: 'cat.outer' },
  { id: 'bottoms', key: 'cat.bottoms' },
  { id: 'shoes', key: 'cat.shoes' },
  { id: 'hat', key: 'cat.hat' },
  { id: 'glasses', key: 'cat.glasses' },
  { id: 'accessory', key: 'cat.accessory' },
  { id: 'pose', key: 'cat.pose' },
  { id: 'character', key: 'cat.character' },
  { id: 'llm', key: 'cat.llm' },
];
let activeTab: TabId = 'looks';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let persistTimer: number | null = null;
let pendingShareHash = '';
const saveWarning = document.getElementById('save-warning')!;
const retrySave = document.getElementById('retry-save')!;

function warnBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
  event.returnValue = true;
}

function renderSaveWarning(): void {
  const status = rosterStore.status;
  saveWarning.hidden = status === 'saved';
  const review = status === 'conflict' || status === 'partial';
  retrySave.textContent = t(review ? 'ui.reviewSave' : 'ui.retrySave');
  if (review) retrySave.setAttribute('aria-haspopup', 'dialog');
  else retrySave.removeAttribute('aria-haspopup');
  const message = t(status === 'partial' ? 'ui.partialRoster' : status === 'conflict' ? 'ui.saveConflict' : 'ui.notSaved');
  const label = document.getElementById('save-warning-text')!;
  if (label.textContent !== message) label.textContent = message;
  if (status === 'saved') window.removeEventListener('beforeunload', warnBeforeLeaving);
  else window.addEventListener('beforeunload', warnBeforeLeaving);
}

function afterRosterSave(): void {
  // The legacy mirror must never advance past a failed roster write.
  saveOutfit(outfit, deviceStorage);
  if (pendingShareHash && pendingShareHash === location.hash) consumeShareLink();
}

function writeRoster(): void {
  clearRosterUndo();
  const previous = rosterStore.status;
  const status = rosterStore.save(roster);
  if (status === 'saved') afterRosterSave();
  if (previous !== status) renderSaveWarning();
}

retrySave.addEventListener('click', () => {
  if (rosterStore.status === 'conflict' || rosterStore.status === 'partial') return previewRecovery();
  persist();
  if (rosterStore.status === 'saved') showToast(t('ui.saveRecovered'));
  else if (rosterStore.status === 'blocked') showToast(t('ui.notSaved'), 5000);
});

/** Persist the current person: the legacy single-save key
 *  (outfit.ts — its autosave behavior is unchanged) and the
 *  roster's current entry, which is the same person as a seed. */
function persist(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  roster = upsertCurrent(roster, encodeSeed(outfit));
  writeRoster();
}

/** Debounced persist for continuous slider drags so dragging does not
 *  trigger two synchronous localStorage writes on every input event.
 *  Committed changes call persist() directly; pagehide flushes pending writes. */
function schedulePersist(): void {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    persist();
  }, 250);
}
function flushPendingEdits(): void {
  if (persistTimer !== null) persist();
}
window.addEventListener('pagehide', flushPendingEdits);

// ---- lineage: the on-device edit history (lineage.ts) ----
// Recorded at the identity-level event points only — a person
// is created, restored from a seed/card/history entry, blended
// (with the two parent seeds, which live only here), varied
// from one person (with the source seed, which lives only
// here), or renamed. Slider drags and outfit changes are not
// events: the history is a list of people and how they came to
// be, not a log of every gesture. Nothing recorded here is ever
// copied into a seed, a card, or an exported file.
let lineageEvents: LineageEvent[] = loadLineage(deviceStorage);

function recordEvent(
  kind: LineageKind,
  seed: string,
  extra: {
    parents?: [string, string];
    source?: string;
    strength?: MutationStrength;
  } = {},
): void {
  const event: LineageEvent = { at: Date.now(), kind, seed };
  if (extra.parents) event.parents = extra.parents;
  if (extra.source) event.source = extra.source;
  if (extra.strength) event.strength = extra.strength;
  const name = decodeSeed(seed)?.name ?? '';
  if (name) event.name = name;
  lineageEvents = recordLineage(event, deviceStorage);
}

/** Record any blends a validated command list performed, with
 *  the resulting person's seed (the lineage keeps the parents;
 *  the person and their seed keep nothing). */
function recordCommandBlends(commands: Command[], result: Outfit): void {
  for (const cmd of commands) {
    if (cmd.type === 'blend_characters') {
      recordEvent('blend', encodeSeed(result), { parents: [cmd.seedA, cmd.seedB] });
    }
  }
}

/** Record any variations a validated command list performed.
 *  The executor stays pure and reports the facts (its
 *  `mutations` list, with source and result captured where
 *  they are exact); recording them is the caller's business —
 *  the same policy as command blends above, so the two
 *  person-making commands leave the same kind of trace. */
function recordCommandMutations(exec: ExecutionResult): void {
  for (const m of exec.mutations) {
    recordEvent('mutate', m.seed, { source: m.source, strength: m.strength });
  }
}

// ---- saved looks and the before/after compare (looks.ts) ----
// Saved looks are the clothing-side save system: named
// combinations that re-dress whoever is on stage in one tap.
// prevLook is the clothing worn just before the last change —
// the fitting room's "how did the other one look?" — kept in
// memory only (it is a mirror of a moment ago, not a record).
let lookShelf = loadLookShelf(deviceStorage);
let lookUndo: LookUndo | undefined;
let prevLook: Look | null = null;
let comparison: LookComparison | null = null;
let editHistory = new EditHistory();
let characterGestureBase: string | null = null;
/** The name being typed into the save-look field, kept in module
 *  state so panel re-renders never eat it (the sdExtra pattern). */
let lookNameDraft = '';

function lookSummary(look: Look): HTMLElement {
  const summary = el('span', 'look-summary');
  for (const segment of lookSegments(look)) {
    const item = el('span', 'look-item');
    if (segment.color) {
      const dot = el('span', 'look-color');
      dot.style.backgroundColor = segment.color;
      dot.setAttribute('aria-hidden', 'true');
      item.append(dot);
    }
    item.append(segmentText(segment));
    summary.append(item);
  }
  return summary;
}

function commitLookChange(change: LookChange): LookResult['status'] {
  const result = changeLooks(change, deviceStorage);
  if (result.status === 'error') {
    showToast(t('ui.lookStorageError'), 5000);
    return result.status;
  }
  lookShelf = { looks: result.looks, incomplete: false };
  if (result.status !== 'full') lookUndo = result.undo;
  if (result.status === 'full') showToast(t('ui.looksFull'), 5000);
  if (result.status === 'changed') showToast(t('ui.lookChanged'), 5000);
  if (result.status === 'saved') {
    if (change.type === 'save') listQueries.look = '';
    showToast(t('ui.lookSaved'));
  }
  return result.status;
}

function undoControls(
  kind: 'look' | 'roster',
  label: string,
  look: Look,
  action: string,
  onUndo: () => void,
): HTMLElement {
  const row = el('div', 'seed-row list-undo');
  const name = el('strong', 'group-label', label);
  const summary = lookSummary(look);
  summary.id = `${kind}-undo-summary`;
  const button = el('button', 'chip', action);
  button.type = 'button';
  button.id = `${kind}-undo`;
  button.setAttribute('aria-label', `${action}: ${label}`);
  button.setAttribute('aria-describedby', summary.id);
  button.addEventListener('click', onUndo);
  row.append(name, button, summary);
  return row;
}

function lookUndoControls(undo: LookUndo): HTMLElement {
  const action = t(undo.type === 'delete' ? 'ui.undoDelete' : 'ui.undoLookReplace');
  return undoControls('look', undo.entry.name, undo.entry.look, action, () => {
    if (undo !== lookUndo) return;
    const result = undo.restore();
    if (result.status === 'error') return showToast(t('ui.lookStorageError'), 5000);
    lookUndo = undefined;
    if (result.status === 'saved') {
      lookShelf = { looks: result.looks, incomplete: false };
      if (!summaryFilter(listQueries.look)(lookSearchText(undo.entry.name, undo.entry.look))) listQueries.look = '';
      showToast(t('ui.lookRestored'));
    } else {
      lookShelf = loadLookShelf(deviceStorage);
      showToast(t('ui.lookChanged'), 5000);
    }
    renderOptions();
    vrRig?.refreshPanel();
    focusSavedLook(undo.entry.id);
  });
}

function onSaveLook(): void {
  const name = sanitizeName(lookNameDraft);
  if (!name) {
    showToast(t('ui.lookNameRequired'));
    return;
  }
  if (commitLookChange({ type: 'save', name, look: lookOf(outfit) }) === 'saved') lookNameDraft = '';
  renderOptions();
  vrRig?.refreshPanel();
}

function onApplyLook(id: string): void {
  const entry = lookShelf.looks.find((l) => l.id === id);
  if (!entry) return;
  update({ ...outfit, ...entry.look });
  focusSavedLook(id);
  showToast(t('ui.lookApplied'));
}

function focusSavedLook(id: string): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>('.look-apply');
  const target = Array.from(buttons).find(button => button.dataset.lookId === id);
  (target ?? document.getElementById('look-search') ?? document.getElementById('look-name'))?.focus();
}

function onDeleteLook(entry: SavedLook): void {
  if (commitLookChange({ type: 'delete', entry }) === 'error') return;
  renderOptions();
  vrRig?.refreshPanel();
}

/** Swap the current clothing with the previous look. update()
 *  records the clothing being replaced as the new prevLook, so
 *  swapping twice returns exactly where you started — the
 *  compare is a flip back and forth, not a one-way undo. */
function onSwapLook(): void {
  if (!prevLook) return;
  update({ ...outfit, ...prevLook });
  showToast(t('ui.swapped'));
}


function endCharacterGesture(): void {
  if (characterGestureBase === null) return;
  editHistory.record(characterGestureBase, encodeSeed(outfit));
  characterGestureBase = null;
  renderUndoButtons();
}

function renderUndoButtons(): void {
  const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
  const redoBtn = document.getElementById('btn-redo') as HTMLButtonElement | null;
  if (undoBtn) {
    undoBtn.textContent = t('ui.undo');
    undoBtn.disabled = !editHistory.canUndo();
  }
  if (redoBtn) {
    redoBtn.textContent = t('ui.redo');
    redoBtn.disabled = !editHistory.canRedo();
  }
}

function applyHistorySeed(seed: string): void {
  const decoded = decodeSeed(seed);
  if (!decoded) return;
  update(decoded, 'history');
  renderUndoButtons();
}

function undoEdit(): void {
  endCharacterGesture();
  const target = editHistory.undo(encodeSeed(outfit));
  if (target) applyHistorySeed(target);
  renderUndoButtons();
}

function redoEdit(): void {
  endCharacterGesture();
  const target = editHistory.redo(encodeSeed(outfit));
  if (target) applyHistorySeed(target);
  renderUndoButtons();
}

function update(next: Outfit, mode: 'edit' | 'history' | 'switch' | 'receive' | 'sync' = 'edit'): void {
  cancelLookReplacement();
  // Every state that lands in the app passes the sanitize gate —
  // including the ones arriving through the verification/agent
  // bridge — so the parameter ranges and the adult safety
  // restriction (character.ts, CUS-0779) hold on every path.
  // A committed change also ends any genetics preview: the view
  // is re-rendered from the new state below, so a previewed
  // person must not linger as if still on offer. The same holds
  // for a mutation preview, and for the restored-person notice:
  // once the state moves on, the "you just received this person"
  // moment is over.
  personPreview = null;
  mutationCands = null;
  restoredNotice = mode === 'receive';
  const sanitized = sanitizeOutfit(next);
  // Before/after: when the clothing actually changes, what was
  // worn until now becomes the previous look (character-only
  // changes and re-selecting the same item do not touch it).
  const beforeSeed = characterGestureBase ?? encodeSeed(outfit);
  characterGestureBase = null;
  const afterSeed = encodeSeed(sanitized);
  const lookChanged = !sameLook(lookOf(outfit), lookOf(sanitized));
  if (mode === 'switch' || mode === 'receive' || mode === 'sync') {
    prevLook = null;
    comparison = null;
  } else if (lookChanged) {
    prevLook = lookOf(outfit);
    comparison?.record(sanitized);
  }
  if (mode === 'edit') editHistory.record(beforeSeed, afterSeed);
  outfit = sanitized;
  if (lookChanged) uiSound.play('change');
  showCharacter(outfit.character);
  applyOutfit(rig, outfit);
  stage.invalidateShadows();
  if (mode !== 'sync') persist();
  renderOptions();
  // The VR panel shows the same state; a committed change
  // re-lays its selection highlights (a no-op cost on the flat
  // screen, where presses are discrete events anyway).
  vrRig?.refreshPanel();
}

/** Live character patch for sliders: applies and persists without
 *  re-rendering the panel, so the dragged slider is never destroyed
 *  mid-gesture. The seed readout (if visible) is refreshed in place.
 *  The patch passes through sanitizeCharacter like every other
 *  path: if a slider drag completes a minor-like body combination,
 *  the safety restriction corrects the *combination* (another
 *  parameter moves), the avatar shows the corrected figure at
 *  once, and the panel re-render on release shows the corrected
 *  slider positions — the correction is never silent. */
function patchCharacter(patch: Partial<CharacterParams>): void {
  // A slider edit likewise ends a genetics preview (the rig is
  // re-rendered from the current person below). The preview block
  // disappears at the next panel render; its apply button checks
  // personPreview before doing anything. Mutation previews and the
  // restored-person notice end the same way: a hand on a slider
  // means the person is being edited now, not received or
  // previewed.
  personPreview = null;
  mutationCands = null;
  restoredNotice = false;
  if (characterGestureBase === null) characterGestureBase = encodeSeed(outfit);
  outfit = {
    ...outfit,
    character: sanitizeCharacter({ ...outfit.character, ...patch }),
  };
  showCharacter(outfit.character);
  schedulePersist();
  const seedEl = document.getElementById('seed-value');
  if (seedEl) seedEl.textContent = encodeSeed(outfit);
}

// ---- bring-your-own-LLM (docs/LLM-CONNECT.md) ----
// Settings live only in this device's localStorage; until the
// user saves an endpoint, nothing in this section makes a network
// request. The chat log is module state so it survives the panel
// re-renders that outfit changes trigger.
let llmMod: typeof import('./llm') | null = null;
let llmSettings: LlmSettings = { endpoint: '', apiKey: '', model: '' };
let llmBusy = false;
let llmStatus: { kind: 'ok' | 'ng'; text: string } | null = null;
interface ChatEntry {
  who: 'you' | 'ai' | 'sys';
  text: string;
}
const chatLog: ChatEntry[] = [];

async function ensureLlmMod(): Promise<typeof import('./llm')> {
  if (!llmMod) {
    llmMod = await import('./llm');
    llmSettings = llmMod.loadLlmSettings(deviceStorage);
  }
  return llmMod;
}

// ---- bring-your-own image generation (docs/SD-CONNECT.md) ----
// The same pattern as the LLM connection above: the product
// ships with no endpoint and no model; settings live only in
// this device's localStorage; nothing is sent until the user
// configures their own SD server and presses a generate button.
// The generated image is held in memory together with the seed
// of the person it was generated from — downloads and cards are
// how it persists, on purpose: localStorage is the wrong size
// class for generated images, and the image is the user's
// content to keep where they like.
let imagingMod: typeof import('./imaging') | null = null;
let sdSettings: ImagingSettings = { endpoint: '', apiKey: '' };
let sdBusy = false;
let sdStatus: { kind: 'ok' | 'ng'; text: string } | null = null;
let sdExtra = '';
let sdResult: { dataUrl: string; seed: string } | null = null;

async function ensureImagingMod(): Promise<typeof import('./imaging')> {
  if (!imagingMod) {
    imagingMod = await import('./imaging');
    sdSettings = imagingMod.loadImagingSettings(deviceStorage);
  }
  return imagingMod;
}

// ---- genetics: synthesize a new person from two seeds ----
// (CHARACTER-SYSTEM.md §2.5; LEGAL-ETHICS.md judgment J-06.)
// The two inputs are seeds of fictional people — the only kind
// this app has. The synthesized person is previewed on the rig
// without touching the saved state; only "use this person"
// commits it, through update() and its sanitize gate like every
// other path. Once applied, the person is an ordinary
// character with an ordinary seed — no parentage rides on the
// person, the seed, the card, or exported files. The blend
// itself is recorded, parents included, in the on-device edit
// history only (lineage.ts; J-06's edit-history allowance —
// see DESIGN.md §19.2). The form state is module state so it
// survives panel re-renders.
let blendSeedA = '';
let blendSeedB = '';
// Only one candidate can be on stage. Neither preview changes the saved
// person until adoption; the source seeds never enter the shared outfit.
type PersonPreview =
  | { kind: 'blend'; person: Outfit; parents: [string, string] }
  | { kind: 'mutation'; person: Outfit; index: number };
let personPreview: PersonPreview | null = null;

function outfitOnStage(): Outfit {
  return personPreview?.person ?? outfit;
}

function setPersonPreview(next: PersonPreview | null): void {
  personPreview = next;
  showCharacterPreview(outfitOnStage().character);
  renderOptions();
}

/** Show a person on the rig without committing it: the preview
 *  path for a synthesized person (and, with the current person,
 *  the way a preview is taken down). */
function showCharacterPreview(c: CharacterParams): void {
  showCharacter(c);
  applyOutfit(rig, { ...outfit, character: c });
  stage.invalidateShadows();
}

function onBlendGenerate(): void {
  const pa = decodeSeed(blendSeedA);
  const pb = decodeSeed(blendSeedB);
  if (!pa || !pb) {
    showToast(t('ui.seedInvalid'));
    return;
  }
  // A fresh mix seed per press: re-rolling is the fun of it. The
  // result is fully captured by the child's own seed, so nothing
  // about the roll needs to be kept.
  const mixSeed = Math.floor(Math.random() * 0x100000000) >>> 0;
  setPersonPreview({
    kind: 'blend',
    person: candidateOutfit(synthesizeCharacter(pa.character, pb.character, mixSeed)),
    parents: [blendSeedA.trim(), blendSeedB.trim()],
  });
  showToast(t('genetics.created'));
}

// ---- identity: name, roster, history (the character tab) ----
// The name field commits on change (blur/Enter), not per
// keystroke: a rename is an identity event, recorded once.
function commitName(raw: string): void {
  const name = sanitizeName(raw);
  if (name === outfit.name) {
    renderOptions();
    return;
  }
  const next = { ...outfit, name };
  recordEvent('rename', encodeSeed(next));
  update(next);
}

function switchPerson(next: Roster, person: Outfit, received = false): void {
  // An undo from the previous slot would overwrite the newly selected one.
  if (next.currentId !== roster.currentId) editHistory = new EditHistory();
  // Receiving the same seed again must not replace the return target with itself.
  if (!restoredNotice || next.currentId !== roster.currentId) previousPersonId = roster.currentId;
  roster = next;
  renamingId = null;
  update(person, received ? 'receive' : 'switch');
  if (received) document.getElementById('shelf')!.scrollTop = 0;
}

function openPerson(
  person: Outfit,
  kind: 'receive' | 'restore' | 'create' | 'blend' | 'mutate',
  extra?: Parameters<typeof recordEvent>[2],
): boolean {
  flushPendingEdits();
  const seed = encodeSeed(person);
  const next = kind === 'create' ? addEntry(roster, seed) : restoreEntry(roster, person);
  if (!next) {
    showToast(t('ui.rosterFull'), 5000);
    return false;
  }
  recordEvent(kind === 'receive' ? 'restore' : kind, seed, extra);
  listQueries.roster = '';
  switchPerson(next, person, kind === 'receive');
  return true;
}

function onNewPerson(): void {
  openPerson(DEFAULT_OUTFIT, 'create');
}

/** Call a roster person back onto the stage. Switching people
 *  is navigation, not an edit — nothing is recorded. */
function onLoadPerson(id: string): void {
  flushPendingEdits();
  const entry = roster.entries.find((e) => e.id === id);
  if (!entry || id === roster.currentId) return;
  const decoded = decodeSeed(entry.seed);
  if (!decoded) return;
  switchPerson({ ...roster, currentId: id }, decoded);
}

function clearRosterUndo(): void {
  if (!rosterDeletion) return;
  rosterDeletion = undefined;
  document.getElementById('roster-undo')?.closest('.list-undo')?.remove();
}

function applySavedRoster(next: Roster): void {
  const switched = roster.currentId !== next.currentId;
  roster = next;
  renamingId = null;
  if (switched) {
    editHistory = new EditHistory();
    update(decodeSeed(currentEntry(next).seed)!, 'sync');
  } else {
    renderOptions();
  }
  afterRosterSave();
}

function onDeletePerson(id: string): void {
  flushPendingEdits();
  const deletion = rosterStore.deletePerson(roster, id);
  if (!deletion) return showToast(t('ui.rosterChangeFailed'), 5000);
  rosterDeletion = deletion;
  applySavedRoster(deletion.next);
}

function rosterUndoControls(deletion: RosterDeletion): HTMLElement {
  const { name, look } = describePerson(deletion.entry);
  return undoControls('roster', name, look, t('ui.undoDelete'), () => {
    flushPendingEdits();
    if (deletion !== rosterDeletion) return;
    const previous = deletion.undo(roster);
    if (!previous) return showToast(t('ui.rosterChangeFailed'), 5000);
    rosterDeletion = undefined;
    const person = decodeSeed(deletion.entry.seed)!;
    if (!summaryFilter(listQueries.roster)(personSearchText(person))) listQueries.roster = '';
    applySavedRoster(previous);
    const rows = document.querySelectorAll<HTMLButtonElement>('.roster-load');
    Array.from(rows).find(button => button.dataset.personId === deletion.entry.id)?.focus();
    showToast(t('ui.personRestored'));
  });
}

/** Rename any roster entry (not just the person on stage): the
 *  name lives in the entry's seed, so this re-issues that seed
 *  with the new name. Renaming the current person also flows
 *  through update(), keeping stage, save and roster in step. */
function commitEntryRename(id: string, raw: string): void {
  flushPendingEdits();
  const next = renameEntry(roster, id, sanitizeName(raw));
  renamingId = null;
  if (!next) {
    renderOptions();
    return;
  }
  roster = next;
  listQueries.roster = '';
  const entry = roster.entries.find((e) => e.id === id);
  if (entry) recordEvent('rename', entry.seed);
  if (id === roster.currentId && entry) {
    const decoded = decodeSeed(entry.seed);
    if (decoded) update(decoded);
    else renderOptions();
  } else {
    writeRoster();
    renderOptions();
  }
}

/** Which roster row is currently showing its rename input. */
let renamingId: string | null = null;
const listQueries = { roster: '', look: '' };
// ---- mutation: one-parent variation, offered as candidates ----
// (docs/PERSPECTIVES.md viewpoint 3, in the corrected form of
// docs/PERSPECTIVES-2.md R2-2/R2-4.) The current person is
// varied into four nearby-but-different people; each candidate
// is shown as a still captured from the stage, the picked one
// is previewed on the rig, and only "use this person" commits
// it — through update() and its sanitize gate, like every other
// path. An adopted candidate is a *new* person: they start
// unnamed (candidateOutfit clears the name — the name is the
// source person's identity anchor, not a trait), and where
// they came from is recorded only in the on-device lineage
// (lineage.ts), never in their seed or any other artifact.
let mutationStrength: MutationStrength = 'standard';
let mutationCands: {
  list: CharacterParams[];
  thumbs: string[];
  /** The strength this shelf was rolled at (the picker may
   *  have moved on since; the lineage record names the roll,
   *  not the picker). */
  strength: MutationStrength;
} | null = null;

/** A candidate as an outfit of their own: the current outfit's
 *  clothes on the candidate's person, and no name — a
 *  variation is a new person, and the name is the source
 *  person's anchor, not a trait (PERSPECTIVES-2.md R2-2).
 *  Every seed built from a candidate — the panel readout, the
 *  bridge, adoption — goes through here, so a candidate is
 *  unnamed from the first moment they can be referred to. */
function candidateOutfit(c: CharacterParams): Outfit {
  return { ...outfit, character: c, name: '' };
}

/** Capture a small still of a person from the live stage: show
 *  them, render one frame, and read the canvas back (the same
 *  readback the share card uses). The captures for a candidate
 *  shelf happen inside one synchronous block, so the stage is
 *  never painted mid-shelf — the viewer sees only the person
 *  who was on stage before, and after. */
function captureStill(c: CharacterParams): string {
  showCharacterPreview(c);
  stage.renderer.render(stage.scene, stage.camera);
  requireGraphics();
  const size = 200;
  const tmp = document.createElement('canvas');
  tmp.width = size;
  tmp.height = size;
  const ctx = tmp.getContext('2d');
  if (!ctx) return '';
  const side = Math.min(canvas.width, canvas.height);
  ctx.drawImage(
    canvas,
    (canvas.width - side) / 2,
    (canvas.height - side) / 2,
    side,
    side,
    0,
    0,
    size,
    size,
  );
  return tmp.toDataURL('image/jpeg', 0.85);
}

function onMutationGenerate(): void {
  // A fresh base seed per press: re-rolling is the fun of it.
  // The shelf itself is deterministic in the base seed, and an
  // adopted candidate is fully captured by their own seed.
  const baseSeed = Math.floor(Math.random() * 0x100000000) >>> 0;
  const list = mutationCandidates(outfit.character, baseSeed, mutationStrength);
  let thumbs: string[];
  try {
    thumbs = list.map(captureStill);
  } catch {
    // A failed readback must not leave a temporary candidate on stage.
    showCharacterPreview(outfitOnStage().character);
    showToast(t('ui.photoError'));
    return;
  }
  mutationCands = { list, thumbs, strength: mutationStrength };
  setPersonPreview(null);
  stage.renderer.render(stage.scene, stage.camera);
  showToast(t('mutation.created'));
}

function onMutationSelect(index: number): void {
  if (!mutationCands || !mutationCands.list[index]) return;
  setPersonPreview({ kind: 'mutation', index, person: candidateOutfit(mutationCands.list[index]) });
}

function onMutationApply(): void {
  if (!mutationCands || personPreview?.kind !== 'mutation') return;
  // Record the lineage before the state moves: the source is
  // the saved person, the result is the adopted
  // candidate — who starts unnamed (candidateOutfit): a new
  // person, whose name is theirs to earn. The record stays on
  // this device (lineage.ts) — the candidate's own seed
  // carries nothing about where they came from.
  const next = personPreview.person;
  const applied = openPerson(next, 'mutate', {
    source: encodeSeed(outfit),
    strength: mutationCands.strength,
  });
  if (applied) showToast(t('mutation.applied'));
}

// ---- the receiver's first action (PERSPECTIVES-2.md R2-4) ----
// Set when a person has just been restored from a share card or
// a pasted seed. The receiver's real motive is projection —
// "I want a person of my own" — so the prominent offer on the
// restored screen is not "edit this person" but "make your own
// person from this template": the restored parameters become
// the starting point, and the first thing offered is a shelf of
// variations of them. The ordinary editing path stays exactly
// where it was; only the primary/secondary order changes. The
// notice ends at the first committed change (update() and
// patchCharacter() clear it), or when the receiver dismisses
// it ("keep this person").
let restoredNotice = sharedRoster !== null;

function onMakeMine(): void {
  restoredNotice = false;
  listQueries.look = '';
  activeTab = 'character';
  renderTabs();
  // The restored person stays on stage as the template, name
  // and all — the received person in the roster keeps the
  // author's anchor, which is what makes them recognisable.
  // What does not travel is the name into the people made
  // from the template: the variations are rolled at the
  // standard strength so the receiver immediately sees what
  // *their* version could look like, and candidates are built
  // unnamed (candidateOutfit), so the receiver's person is
  // their own from the first seed that refers to them.
  mutationStrength = 'standard';
  onMutationGenerate();
}

function readSettingsForm(): LlmSettings {
  const get = (id: string) =>
    (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
  return {
    endpoint: get('llm-endpoint'),
    apiKey: get('llm-apikey'),
    model: get('llm-model'),
  };
}

async function onSaveSettings(): Promise<void> {
  const candidate = readSettingsForm();
  const llm = await ensureLlmMod();
  if (candidate.endpoint && !llm.isValidEndpoint(candidate.endpoint)) {
    llmStatus = { kind: 'ng', text: t('llm.invalidEndpoint') };
    renderOptions();
    return;
  }
  llmSettings = candidate;
  llm.saveLlmSettings(llmSettings, deviceStorage);
  llmStatus = { kind: 'ok', text: t('llm.saved') };
  renderOptions();
}

async function onTestConnection(): Promise<void> {
  const candidate = readSettingsForm();
  llmBusy = true;
  llmStatus = { kind: 'ok', text: t('llm.testing') };
  renderOptions();
  const llm = await ensureLlmMod();
  const result = await llm.testConnection(candidate);
  llmBusy = false;
  llmStatus = result.ok
    ? {
        kind: 'ok',
        text: result.models.length
          ? `${t('llm.testOk')}: ${result.models.join(', ')}`
          : t('llm.testOk'),
      }
    : { kind: 'ng', text: `${t('llm.testFail')}: ${result.error}` };
  renderOptions();
}

async function onSendChat(): Promise<void> {
  const input = document.getElementById('llm-chat-input') as HTMLInputElement | null;
  const text = input?.value.trim() ?? '';
  if (!text || llmBusy) return;
  chatLog.push({ who: 'you', text });
  if (!llmSettings.endpoint) {
    chatLog.push({ who: 'sys', text: t('llm.notConfigured') });
    renderOptions();
    return;
  }
  if (!llmSettings.model.trim()) {
    chatLog.push({ who: 'sys', text: t('llm.modelMissing') });
    renderOptions();
    return;
  }
  llmBusy = true;
  renderOptions();
  try {
    const llm = await ensureLlmMod();
    const outcome = await llm.requestCommands(llmSettings, outfit, text, getLang());
    if (outcome.reply) chatLog.push({ who: 'ai', text: outcome.reply });
    const { validation } = outcome;
    if (validation.commands.length) {
      const exec = executeCommands(validation.commands, outfit);
      recordCommandBlends(validation.commands, exec.outfit);
      recordCommandMutations(exec);
      if (validation.commands.some((c) => c.type !== 'get_state')) update(exec.outfit);
      if (exec.applied.length) {
        chatLog.push({ who: 'sys', text: `${t('llm.applied')}: ${exec.applied.join('; ')}` });
      }
      if (exec.stateRequested) {
        chatLog.push({ who: 'sys', text: JSON.stringify(outfit) });
      }
      if (exec.wantShareCard) void exportPhoto();
    }
    if (validation.rejected.length) {
      chatLog.push({
        who: 'sys',
        text: `${t('llm.rejected')}: ${validation.rejected.map((r) => r.reason).join('; ')}`,
      });
    }
  } catch (err) {
    chatLog.push({
      who: 'sys',
      text: `${t('llm.error')}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
  llmBusy = false;
  renderOptions();
}

function readSdForm(): ImagingSettings {
  const get = (id: string) =>
    (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
  return {
    endpoint: get('sd-endpoint'),
    apiKey: get('sd-auth'),
  };
}

async function onSaveSdSettings(): Promise<void> {
  const candidate = readSdForm();
  const [llm, imaging] = await Promise.all([ensureLlmMod(), ensureImagingMod()]);
  if (candidate.endpoint && !llm.isValidEndpoint(candidate.endpoint)) {
    sdStatus = { kind: 'ng', text: t('llm.invalidEndpoint') };
    renderOptions();
    return;
  }
  sdSettings = candidate;
  imaging.saveImagingSettings(sdSettings, deviceStorage);
  sdStatus = { kind: 'ok', text: t('llm.saved') };
  renderOptions();
}

async function onTestSdConnection(): Promise<void> {
  const candidate = readSdForm();
  sdBusy = true;
  sdStatus = { kind: 'ok', text: t('llm.testing') };
  renderOptions();
  const imaging = await ensureImagingMod();
  const result = await imaging.testImagingConnection(candidate);
  sdBusy = false;
  sdStatus = result.ok
    ? {
        kind: 'ok',
        text: result.models.length
          ? `${t('llm.testOk')}: ${result.models.join(', ')}`
          : t('llm.testOk'),
      }
    : { kind: 'ng', text: `${t('llm.testFail')}: ${result.error}` };
  renderOptions();
}

/** The current rendering as a PNG data URL, downscaled so the
 *  long side is at most 768px — the img2img input. Rendered
 *  fresh first, so the capture is what is on screen. */
function captureStageImage(): { dataUrl: string; width: number; height: number } {
  stage.renderer.render(stage.scene, stage.camera);
  requireGraphics();
  const scale = Math.min(1, 768 / Math.max(canvas.width, canvas.height));
  const w = Math.max(8, Math.round((canvas.width * scale) / 8) * 8);
  const h = Math.max(8, Math.round((canvas.height * scale) / 8) * 8);
  const c2 = document.createElement('canvas');
  c2.width = w;
  c2.height = h;
  const ctx = c2.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(canvas, 0, 0, w, h);
  return { dataUrl: c2.toDataURL('image/png'), width: w, height: h };
}

async function onGenerateSd(mode: 'txt2img' | 'img2img'): Promise<void> {
  if (sdBusy) return;
  if (!sdSettings.endpoint) {
    sdStatus = { kind: 'ng', text: t('sd.notConfigured') };
    renderOptions();
    return;
  }
  sdBusy = true;
  sdStatus = { kind: 'ok', text: t('sd.generating') };
  renderOptions();
  try {
    const imaging = await ensureImagingMod();
    // The user may change or dismiss a preview while the request is running.
    const depicted = outfitOnStage();
    const seed = encodeSeed(depicted);
    let generated: GeneratedImage;
    if (mode === 'img2img') {
      const shot = captureStageImage();
      const built = imaging.buildImagePrompt(depicted, { extra: sdExtra, forImg2Img: true });
      generated = await imaging.generateImg2Img(sdSettings, built, shot.dataUrl, {
        width: shot.width,
        height: shot.height,
      });
    } else {
      const built = imaging.buildImagePrompt(depicted, { extra: sdExtra });
      generated = await imaging.generateTxt2Img(sdSettings, built);
    }
    sdResult = { dataUrl: generated.dataUrl, seed };
    sdStatus = { kind: 'ok', text: t('sd.resultTitle') };
  } catch (err) {
    sdStatus = {
      kind: 'ng',
      text: `${t('llm.error')}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  sdBusy = false;
  renderOptions();
}

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  const mime = /data:([^;]+)/.exec(dataUrl.slice(0, comma))?.[1] ?? 'application/octet-stream';
  const bin = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function onDownloadSdImage(): Promise<void> {
  if (!sdResult) return;
  const { downloadBlob } = await import('./share');
  downloadBlob(dataUrlToBlob(sdResult.dataUrl), '3d-fitting-room-ai.png');
}

/** The share card for the held generated image — the same
 *  composition the card button downloads and the bridge serves. */
async function composeSdCard(): Promise<Blob | null> {
  if (!sdResult) return null;
  const result = sdResult;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('generated image could not be loaded'));
    img.src = result.dataUrl;
  });
  const depicted = decodeSeed(result.seed);
  if (!depicted) return null;
  const { composeShareCardFromImage } = await import('./share');
  return composeShareCardFromImage(img, cardOptions(depicted, result.seed));
}

async function onSdCard(): Promise<void> {
  const blob = await composeSdCard();
  if (!blob) return;
  const { downloadBlob } = await import('./share');
  downloadBlob(blob, '3d-fitting-room-card-ai.png');
  showToast(t('sd.cardSaved'));
}

function chip(label: string, selected: boolean, onClick: () => void): HTMLButtonElement {
  const b = el('button', 'chip', label) as HTMLButtonElement;
  b.type = 'button';
  b.setAttribute('aria-pressed', String(selected));
  b.addEventListener('click', onClick);
  return b;
}

function colorChoices(
  field: 'topColor' | 'outerColor' | 'bottomColor' | 'shoeColor',
  palette: readonly string[],
): HTMLElement[] {
  const selected = outfit[field];
  const label = el('span', 'group-label', `${t('ui.color')}: ${colorName(selected)}`);
  const buttons = palette.map(color => {
    const button = el('button', 'swatch');
    button.type = 'button';
    button.style.backgroundColor = color;
    button.title = colorName(color);
    button.setAttribute('aria-label', `${t('ui.color')}: ${button.title}`);
    button.setAttribute('aria-pressed', String(selected === color));
    button.addEventListener('click', () => {
      const keyboardFocus = button.matches(':focus-visible');
      update({ ...outfit, [field]: color });
      if (keyboardFocus) {
        document.querySelector<HTMLButtonElement>('.swatch[aria-pressed="true"]')?.focus();
      }
    });
    return button;
  });
  return [label, ...buttons];
}

const replaceDialog = document.getElementById('replace-dialog') as HTMLDialogElement;
const cancelReplace = document.getElementById('replace-cancel')!;
const confirmReplace = document.getElementById('replace-confirm')!;
cancelReplace.addEventListener('click', () => replaceDialog.close());

function cancelLookReplacement(): void {
  if (!replaceDialog.open) return;
  replaceDialog.close();
  showToast(t('ui.lookChanged'), 5000);
}

function replaceLookButton(entry: SavedLook): HTMLButtonElement {
  const button = el('button', 'chip look-replace', t('ui.replace'));
  button.type = 'button';
  button.disabled = sameVisibleLook(entry.look, outfit);
  button.setAttribute('aria-label', `${t('ui.replace')}: ${entry.name}`);
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', () => {
    const look = lookOf(outfit);
    document.getElementById('replace-title')!.textContent = t('ui.replaceLook');
    document.getElementById('replace-target')!.textContent = entry.name;
    document.getElementById('replace-before')!.replaceChildren(lookSummary(entry.look));
    document.getElementById('replace-current')!.textContent = t('ui.currentLook');
    document.getElementById('replace-after')!.replaceChildren(lookSummary(look));
    document.getElementById('replace-warning')!.textContent = t('ui.lookUndoHint');
    cancelReplace.textContent = t('calib.cancel');
    confirmReplace.textContent = t('ui.replace');
    confirmReplace.onclick = () => {
      if (!replaceDialog.open) return;
      replaceDialog.close();
      if (commitLookChange({ type: 'replace', entry, look }) === 'error') return;
      renderOptions();
      vrRig?.refreshPanel();
      if (lookUndo) document.getElementById('look-undo')?.focus();
      else focusSavedLook(entry.id);
    };
    replaceDialog.showModal();
  });
  return button;
}

const deleteDialog = document.getElementById('delete-dialog') as HTMLDialogElement;
const cancelDelete = document.getElementById('delete-cancel')!;
const confirmDelete = document.getElementById('delete-confirm')!;
cancelDelete.addEventListener('click', () => deleteDialog.close());

function deleteButton(kind: 'look' | 'roster', label: string, look: Look, onDelete: () => void): HTMLButtonElement {
  const button = el('button', `chip ${kind}-delete`, t('ui.delete'));
  button.type = 'button';
  button.setAttribute('aria-label', `${t('ui.delete')}: ${label}`);
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', () => {
    deleteDialog.dataset.kind = kind;
    document.getElementById('delete-title')!.textContent = t(kind === 'look' ? 'ui.deleteLook' : 'ui.deletePerson');
    document.getElementById('delete-target')!.textContent = label;
    document.getElementById('delete-summary')!.replaceChildren(lookSummary(look));
    document.getElementById('delete-warning')!.textContent = t(kind === 'look' ? 'ui.lookUndoHint' : 'ui.rosterUndoHint');
    cancelDelete.textContent = t('calib.cancel');
    confirmDelete.textContent = t('ui.delete');
    confirmDelete.onclick = () => {
      if (!deleteDialog.open) return;
      const index = Array.from(document.querySelectorAll(`.${kind}-delete`)).indexOf(button);
      deleteDialog.close();
      if (index < 0) return;
      onDelete();
      if (button.isConnected) return;
      const undo = document.getElementById(`${kind}-undo`);
      if (undo) {
        undo.focus();
        return;
      }
      // The original trigger is gone. Focus a non-destructive action nearby.
      const rows = document.querySelectorAll<HTMLButtonElement>(kind === 'look' ? '.look-apply' : '.roster-load');
      const fallback = document.getElementById(`${kind}-search`) ?? document.getElementById('look-name');
      (rows[Math.min(index, rows.length - 1)] ?? fallback)?.focus();
    };
    deleteDialog.showModal();
  });
  return button;
}

const tabs = document.getElementById('tabs')!;
const prevCategory = document.getElementById('prev-category')!;
const nextCategory = document.getElementById('next-category')!;
const tabButtons = TABS.map(({ id }) => {
  const button = el('button');
  button.type = 'button';
  button.addEventListener('click', () => selectCategory(id));
  tabs.append(button);
  return button;
});

function adjacentTab(step: number) {
  const index = TABS.findIndex(({ id }) => id === activeTab);
  return TABS[(index + step + TABS.length) % TABS.length];
}

function selectCategory(id: TabId): void {
  if (!document.getElementById('onboarding')!.hidden) dismissOnboarding();
  if (id !== 'character') listQueries.roster = '';
  if (id !== 'looks') listQueries.look = '';
  activeTab = id;
  renderTabs();
  renderOptions();
  document.getElementById('shelf')!.scrollTop = 0;
}

prevCategory.addEventListener('click', () => selectCategory(adjacentTab(-1).id));
nextCategory.addEventListener('click', () => selectCategory(adjacentTab(1).id));
tabs.addEventListener('keydown', (event) => {
  const index = tabButtons.findIndex((button) => button === event.target);
  if (index < 0) return;
  let next: number;
  switch (event.key) {
    case 'ArrowLeft': next = (index + TABS.length - 1) % TABS.length; break;
    case 'ArrowRight': next = (index + 1) % TABS.length; break;
    case 'Home': next = 0; break;
    case 'End': next = TABS.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabButtons[next].focus();
  selectCategory(TABS[next].id);
});

function revealSelectedTab(): void {
  tabs.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
new ResizeObserver(revealSelectedTab).observe(tabs);

function renderTabs(): void {
  TABS.forEach(({ id, key }, index) => {
    const button = tabButtons[index];
    button.textContent = t(key);
    button.setAttribute('aria-pressed', String(id === activeTab));
  });
  prevCategory.setAttribute('aria-label', '‹ ' + t(adjacentTab(-1).key));
  nextCategory.setAttribute('aria-label', '› ' + t(adjacentTab(1).key));
  revealSelectedTab();
}

function comparisonControls(session: LookComparison): HTMLElement {
  const row = el('div', 'seed-row comparison');
  const target = session.target(outfit);
  if (target) {
    const label = t(target.side === 'original' ? 'compare.original' : 'compare.trial');
    const swap = el('button', 'chip primary', label);
    swap.type = 'button';
    swap.id = 'compare-swap';
    swap.setAttribute('aria-label', `${label}: ${lookSummaryText(target.look)}`);
    swap.addEventListener('click', () => {
      update({ ...outfit, ...target.look });
      document.getElementById('compare-swap')?.focus();
    });
    row.append(swap);
    if (activeTab === 'looks') {
      const summary = lookSummary(target.look);
      summary.setAttribute('aria-hidden', 'true');
      row.append(summary);
    }
  } else {
    const hint = el('span', 'group-label', t('compare.hint'));
    hint.id = 'compare-hint';
    hint.tabIndex = -1;
    row.append(hint);
  }
  const end = el('button', 'chip', t('compare.end'));
  end.type = 'button';
  end.id = 'compare-end';
  end.addEventListener('click', () => {
    comparison = null;
    renderOptions();
    document.querySelector<HTMLElement>('#compare-start, #options .chip[aria-pressed="true"]')?.focus();
  });
  row.append(end);
  return row;
}

function searchResults(kind: keyof typeof listQueries, rows: { row: HTMLElement; text: string }[]): HTMLElement {
  const results = el('div', 'search-results');
  if (rows.length < 2) {
    listQueries[kind] = '';
    results.append(rows[0]?.row ?? el('p', 'llm-note', t('ui.looksEmpty')));
    return results;
  }
  const controls = el('div', 'seed-row');
  const search = el('input', 'seed-input');
  search.id = `${kind}-search`;
  search.type = 'search';
  search.autocomplete = 'off';
  search.placeholder = t(kind === 'look' ? 'ui.lookSearch' : 'ui.rosterSearch');
  search.setAttribute('aria-label', search.placeholder);
  search.value = listQueries[kind];
  const count = el('span', 'group-label');
  count.setAttribute('role', 'status');
  controls.append(search, count);
  const list = el('div', 'search-list');
  results.append(controls, list);
  const filter = () => {
    listQueries[kind] = search.value;
    const matches = summaryFilter(search.value);
    const visible = rows.filter(({ text }) => matches(text));
    count.textContent = `${visible.length} / ${rows.length}`;
    list.replaceChildren(...visible.map(({ row }) => row));
    if (!visible.length) list.append(el('p', 'llm-note', t(kind === 'look' ? 'ui.lookNoMatches' : 'ui.rosterEmpty')));
  };
  search.addEventListener('input', filter);
  filter();
  return results;
}

function lookSaveControls(): HTMLElement {
  const saveRow = el('div', 'seed-row');
  const nameInput = el('input', 'seed-input');
  nameInput.id = 'look-name';
  nameInput.type = 'text';
  nameInput.value = lookNameDraft;
  nameInput.placeholder = t('ui.lookNamePlaceholder');
  nameInput.setAttribute('aria-label', t('ui.saveLook'));
  nameInput.addEventListener('input', () => {
    lookNameDraft = nameInput.value;
  });
  nameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing && !ev.repeat) onSaveLook();
  });
  const saveBtn = chip(t('ui.saveLook'), false, onSaveLook);
  saveBtn.id = 'look-save';
  saveRow.append(nameInput, saveBtn);
  return saveRow;
}

function lookRecoveryControls(): HTMLElement {
  const block = el('div', 'restored-block');
  const message = el('p', 'restored-note', t('lookBackup.incomplete'));
  message.setAttribute('role', 'alert');
  const actions = el('div', 'seed-row');
  const { looks } = lookShelf;
  if (looks.length) {
    const label = t('lookBackup.exportReadable').replace('{n}', String(looks.length));
    const backup = el('button', 'chip', label);
    backup.type = 'button';
    backup.id = 'looks-export';
    backup.addEventListener('click', () => void downloadBackup('looks', looks));
    actions.append(backup);
  }
  const retry = el('button', 'chip', t('ui.retrySave'));
  retry.type = 'button';
  retry.id = 'looks-retry';
  retry.addEventListener('click', () => {
    lookShelf = loadLookShelf(deviceStorage);
    renderOptions();
    vrRig?.refreshPanel();
    document.getElementById(lookShelf.incomplete ? 'looks-retry' : 'look-name')?.focus();
  });
  actions.append(retry);
  block.append(message, actions);
  return block;
}

function renderOptions(): void {
  const box = document.getElementById('options')!;
  const active = document.activeElement;
  const field = active instanceof HTMLInputElement && active.matches('#roster-search, #look-search, #look-name')
    ? active : null;
  const nodes: HTMLElement[] = [];
  const key = (prefix: string, id: string) => `${prefix}.${id}` as I18nKey;

  // The restored-person notice sits above every tab's content:
  // the moment right after a restore is the receiver's entry
  // point (PERSPECTIVES.md viewpoint 2), and its primary action
  // is "make my own person from this template" (PERSPECTIVES-2
  // R2-4) — not editing the received person, which remains
  // available everywhere it always was.
  if (restoredNotice) {
    const block = el('div', 'restored-block');
    block.id = 'restored-notice';
    block.append(el('p', 'restored-note', t('restore.note')));
    const row = el('div', 'seed-row');
    const makeBtn = chip(t('restore.makeMine'), false, onMakeMine);
    makeBtn.id = 'btn-make-mine';
    makeBtn.classList.add('primary');
    const dismissBtn = chip(t('restore.dismiss'), false, () => {
      restoredNotice = false;
      renderOptions();
    });
    dismissBtn.id = 'btn-restore-dismiss';
    row.append(makeBtn, dismissBtn);
    if (previousPersonId !== roster.currentId && roster.entries.some(e => e.id === previousPersonId)) {
      const back = chip(t('restore.back'), false, () => onLoadPerson(previousPersonId));
      back.id = 'btn-restore-back';
      row.append(back);
    }
    block.append(row);
    nodes.push(block);
  }

  if (comparison && activeTab !== 'character' && activeTab !== 'llm') {
    nodes.push(comparisonControls(comparison));
  }

  if (activeTab === 'looks') {
    // The fitting room's home tab (DESIGN.md §21): what you are
    // wearing now, the looks you saved, and the one you just
    // took off. Everything here is clothing — the person is
    // never part of a look.
    const header = el('div', 'seed-row look-header');
    header.append(el('span', 'group-label', t('ui.currentLook')));
    if (!comparison) {
      const start = el('button', 'chip', t('compare.start'));
      start.type = 'button';
      start.id = 'compare-start';
      start.addEventListener('click', () => {
        comparison = new LookComparison(outfit);
        renderOptions();
        document.getElementById('compare-hint')?.focus();
      });
      header.append(start);
    }
    nodes.push(header);
    nodes.push(lookSummary(outfit));
    if (lookShelf.incomplete) nodes.push(lookRecoveryControls());
    else nodes.push(lookSaveControls(), ...backupActions('looks'));
    if (lookUndo) nodes.push(lookUndoControls(lookUndo));
    const rows = lookShelf.looks.map((entry, index) => {
      const row = el('div', 'seed-row saved-look');
      const applyBtn = chip(entry.name, false, () => onApplyLook(entry.id));
      applyBtn.classList.add('look-apply');
      applyBtn.dataset.lookId = entry.id;
      const summary = lookSummary(entry.look);
      summary.id = `look-summary-${index}`;
      const buttons = [applyBtn];
      if (!lookShelf.incomplete) {
        buttons.push(replaceLookButton(entry), deleteButton('look', entry.name, entry.look, () => onDeleteLook(entry)));
      }
      for (const button of buttons) button.setAttribute('aria-describedby', summary.id);
      row.append(...buttons, summary);
      return { row, text: lookSearchText(entry.name, entry.look) };
    });
    if (rows.length || !lookShelf.incomplete) nodes.push(searchResults('look', rows));
    if (prevLook && !comparison) {
      nodes.push(el('span', 'group-label', t('ui.prevLook')));
      nodes.push(lookSummary(prevLook));
      const swapRow = el('div', 'seed-row');
      const swapBtn = chip(t('ui.swapLook'), false, onSwapLook);
      swapBtn.id = 'look-swap';
      swapRow.append(swapBtn);
      nodes.push(swapRow);
    }
  } else if (activeTab === 'character') {
    const c = outfit.character;
    // M9: the adult/fictional principle stands at the head of the
    // character tab too — the place where a person is made.
    nodes.push(el('p', 'principle-note', t('principle.note')));
    // name: the identity anchor (PERSPECTIVES-2.md R2-1/R2-2).
    // Optional, device-local, travels inside the seed and is
    // noted on the share card as the wearer — since the
    // re-centering (DESIGN.md §21) the card's headline is the
    // outfit, not the person.
    // J-07: naming a person after a real person is prohibited
    // by the terms — upheld by the note below, not by matching.
    nodes.push(el('span', 'group-label', t('ui.name')));
    const nameRow = el('div', 'seed-row');
    const nameInput = el('input', 'seed-input');
    nameInput.id = 'person-name';
    nameInput.type = 'text';
    nameInput.defaultValue = outfit.name;
    nameInput.placeholder = t('ui.namePlaceholder');
    nameInput.setAttribute('aria-label', t('ui.name'));
    nameInput.addEventListener('change', () => commitName(nameInput.value));
    nameRow.append(nameInput);
    nodes.push(nameRow);
    nodes.push(el('p', 'llm-note', t('ui.nameNote')));

    // skin tone: continuous Fitzpatrick slider (label shows the
    // nearest roman numeral so the scale stays legible)
    const skinRow = el('div', 'slider-row');
    const skinVal = el('span', 'slider-val', fitzpatrickLabel(c.skinTone));
    const skin = el('input', 'slider');
    skin.type = 'range';
    skin.min = '0';
    skin.max = '1000';
    skin.step = '1';
    skin.value = String(Math.round(c.skinTone * 1000));
    skin.setAttribute('aria-label', t('ui.skinTone'));
    skin.addEventListener('input', () => {
      const v = Number(skin.value) / 1000;
      patchCharacter({ skinTone: v });
      skinVal.textContent = fitzpatrickLabel(v);
    });
    skin.addEventListener('change', () => renderOptions());
    skinRow.append(el('span', 'slider-label', t('ui.skinTone')), skin, skinVal);
    nodes.push(skinRow);

    // face: the phase-2 identity parameters (CHARACTER-SYSTEM.md
    // §5 phase 2, trimmed by the §5.8 audit). One generic range row
    // per parameter, driven by the specs in character.ts. Labels
    // name features only — no lineage/ethnicity wording anywhere
    // in the UI (LEGAL-ETHICS.md judgment J-01).
    const rangeRow = (
      label: string,
      value: number,
      min: number,
      max: number,
      fmt: (v: number) => string,
      apply: (v: number) => void,
    ): HTMLDivElement => {
      const row = el('div', 'slider-row');
      const val = el('span', 'slider-val', fmt(value));
      const input = el('input', 'slider');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String((max - min) / 200);
      input.value = String(value);
      input.setAttribute('aria-label', label);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        apply(v);
        val.textContent = fmt(v);
      });
      input.addEventListener('change', () => renderOptions());
      row.append(el('span', 'slider-label', label), input, val);
      return row;
    };
    // height: regenerated profile + camera/mirror follow
    const heightRow = el('div', 'slider-row');
    const cm = Math.round(c.height * 100);
    const heightVal = el('span', 'slider-val', `${cm} cm`);
    const height = el('input', 'slider');
    height.type = 'range';
    height.min = String(Math.round(HEIGHT_MIN * 100));
    height.max = String(Math.round(HEIGHT_MAX * 100));
    height.step = '1';
    height.value = String(cm);
    height.setAttribute('aria-label', t('ui.height'));
    height.addEventListener('input', () => {
      const v = Number(height.value);
      patchCharacter({ height: v / 100 });
      setCalibration({ heightM: v / 100 });
      heightVal.textContent = `${v} cm`;
    });
    height.addEventListener('change', () => renderOptions());
    heightRow.append(el('span', 'slider-label', t('ui.height')), height, heightVal);
    nodes.push(heightRow);

    // Body Scale Calibration: mannequin figure, leg ratio, VR trim
    // and the worn hems against body landmarks (bodyscale.ts).
    nodes.push(chip(t('calib.open'), false, () => openCalibrationDialog()));
    nodes.push(el('span', 'group-label', t('calib.figure')));
    for (const f of FIGURES) {
      nodes.push(
        chip(t(f === 'a' ? 'calib.figureA' : 'calib.figureB'), rig.figure() === f, () => void changeBody(f, true)),
      );
    }
    nodes.push(el('span', 'group-label', t('calib.leg')));
    for (const l of LEG_RATIOS) {
      nodes.push(
        chip(t(`calib.leg.${l}`), calibration.legRatio === l, () => {
          setCalibration({ legRatio: l });
          void changeBody(rig.figure());
        }),
      );
    }
    nodes.push(
      rangeRow(t('calib.worldScale'), calibration.worldScale, WORLD_SCALE_MIN, WORLD_SCALE_MAX, (v) => `${Math.round(v * 100)}%`, (v) =>
        setCalibration({ worldScale: v }),
      ),
    );
    const lengths = rig.garmentLengths();
    if (lengths.length) {
      nodes.push(el('span', 'group-label', t('calib.lengths')));
      for (const g of lengths) {
        const cmTxt = g.label.cm === 0 ? '±0' : `${g.label.cm > 0 ? '+' : ''}${g.label.cm}`;
        const name = t(key(g.slot, g.style));
        nodes.push(el('span', 'length-note', `${name}: ${t(`lm.${g.label.landmark}` as I18nKey)} ${cmTxt} cm`));
      }
    }

    // body: the phase-3 silhouette parameters (CHARACTER-SYSTEM.md
    // §5.8 priority 4). Same spec-driven rows as the face; labels
    // name shapes only — no gender wording (LEGAL-ETHICS.md
    // judgment J-04). Garments re-fit automatically (items.ts).
    // Combinations are fenced by the adult safety restriction in
    // sanitizeCharacter (CUS-0779 / J-02): if a drag completes a
    // minor-like combination, another slider's value is corrected
    // and this panel re-renders with it on release.
    nodes.push(el('span', 'group-label', t('ui.body')));
    for (const param of BODY_PARAM_KEYS) {
      const spec = CHARACTER_PARAM_SPECS[param];
      if (spec.kind !== 'range') continue;
      nodes.push(
        rangeRow(
          t(`body.${param}` as I18nKey),
          c[param],
          spec.min,
          spec.max,
          (v) => `${Math.round((v / spec.def) * 100)}%`,
          (v) => patchCharacter({ [param]: v } as Partial<CharacterParams>),
        ),
      );
    }

    // Face, hairstyle, hair and eye colour do not show on the
    // mannequin, so they have no controls; the values stay in the
    // seed for compatibility (DESIGN.md §26).

    // seed: this person + outfit as one short string. Copy it out,
    // or paste someone else's in — everything resolves on-device.
    nodes.push(el('span', 'group-label', t('ui.seed')));
    const seedRow = el('div', 'seed-row');
    const seedVal = el('code', 'seed-value', encodeSeed(outfitOnStage()));
    seedVal.id = 'seed-value';
    const copyBtn = chip(t('ui.copy'), false, () => void copyFromStage('seed'));
    seedRow.append(seedVal, copyBtn);
    nodes.push(seedRow);
    const applyRow = el('form', 'seed-row');
    const seedInput = el('input', 'seed-input');
    seedInput.type = 'text';
    seedInput.placeholder = t('ui.seedOrLink');
    seedInput.setAttribute('aria-label', seedInput.placeholder);
    seedInput.autocapitalize = 'off';
    seedInput.spellcheck = false;
    seedInput.autocomplete = 'off';
    const applyBtn = el('button', 'chip', t('ui.seedApply'));
    applyBtn.type = 'submit';
    applyRow.addEventListener('submit', event => {
      event.preventDefault();
      const decoded = decodeSeed(seedFromInput(seedInput.value));
      if (decoded) openPerson(decoded, 'receive');
      else showToast(t('ui.seedOrLinkInvalid'));
    });
    applyRow.append(seedInput, applyBtn);
    nodes.push(applyRow);
    const restoreFiles = el('div', 'seed-row restore-files');
    const modelLoad = el('button', 'chip', t('ui.modelLoad'));
    modelLoad.setAttribute('aria-describedby', 'model-restore-note');
    modelLoad.addEventListener('click', () => modelFileInput.click());
    const modelNote = el('p', 'llm-note', t('ui.modelNote'));
    modelNote.id = 'model-restore-note';
    restoreFiles.append(chip(t('ui.cardLoad'), false, () => cardFileInput.click()), modelLoad);
    nodes.push(restoreFiles, modelNote);
    // roster: every person kept on this device (roster.ts).
    // One tap calls a person back — the reappearance the
    // recognition loop runs on (PERSPECTIVES-2.md R2-1) is
    // only as real as this list makes it. Most recently
    // updated first; the person on stage is marked.
    nodes.push(el('span', 'group-label', t('ui.roster') + ' (' + roster.entries.length + ')'));
    nodes.push(...backupActions('people'));
    if (rosterDeletion) nodes.push(rosterUndoControls(rosterDeletion));
    const rows: { row: HTMLElement; text: string }[] = [];
    const byRecent = [...roster.entries].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const [index, entry] of byRecent.entries()) {
      const row = el('div', 'seed-row roster-row');
      const isCurrent = entry.id === roster.currentId;
      const person = isCurrent ? outfit : decodeSeed(entry.seed)!;
      const label = person.name || t('ui.unnamed');
      const height = personHeight(person);
      const summary = lookSummary(person);
      summary.id = `person-summary-${index}`;
      summary.prepend(el('span', 'look-item', height));
      if (renamingId === entry.id) {
        const input = el('input', 'seed-input');
        input.type = 'text';
        input.defaultValue = person.name;
        input.placeholder = t('ui.namePlaceholder');
        input.setAttribute('aria-label', t('ui.name'));
        input.setAttribute('aria-describedby', summary.id);
        input.addEventListener('change', () => commitEntryRename(entry.id, input.value));
        row.append(input);
      } else {
        const fullWidthParens = getLang() === 'ja' || getLang() === 'zh';
        const loadBtn = chip(
          isCurrent
            ? fullWidthParens
              ? `${label}（${t('ui.currentPerson')}）`
              : `${label} (${t('ui.currentPerson')})`
            : label,
          isCurrent,
          () => onLoadPerson(entry.id),
        );
        loadBtn.classList.add('roster-load');
        loadBtn.dataset.personId = entry.id;
        const renameBtn = chip(t('ui.rename'), false, () => {
          renamingId = entry.id;
          renderOptions();
          document.querySelector<HTMLInputElement>('.roster-row input')?.select();
        });
        renameBtn.classList.add('roster-rename');
        renameBtn.setAttribute('aria-label', `${t('ui.rename')}: ${label}`);
        const remove = deleteButton('roster', `${loadBtn.textContent} · ${height}`, person, () => onDeletePerson(entry.id));
        for (const button of [loadBtn, renameBtn, remove]) button.setAttribute('aria-describedby', summary.id);
        row.append(loadBtn, renameBtn, remove);
      }
      row.append(summary);
      rows.push({ row, text: personSearchText(person) });
    }
    nodes.push(searchResults('roster', rows));
    const newRow = el('div', 'seed-row');
    const newBtn = chip(t('ui.newPerson'), false, onNewPerson);
    newBtn.id = 'roster-new';
    newRow.append(newBtn);
    nodes.push(newRow);

    // The 3D-file export lives here, with the other "person as a
    // file" machinery: a T-posed, boned, self-describing file
    // (glTF or VRM) whose honest positioning is stated in the
    // note (docs/DESIGN.md §17).
    nodes.push(el('span', 'group-label', t('ui.export3d')));
    nodes.push(el('p', 'llm-note', t('export.note')));
    renderModelExport();
    nodes.push(exportRow, exportStatus, modelLink, modelDescription);

    // genetics: synthesize a new person from two people's seeds
    // (see the module-state block above). The result is presented
    // as what it is — a new adult person — and previewed before
    // it can be applied. Applying records the blend (parents
    // included) in the on-device history only; the new person
    // starts unnamed, like every new person.
    nodes.push(el('span', 'group-label', t('genetics.title')));
    nodes.push(el('p', 'llm-note', t('genetics.note')));
    const blendRow = (
      labelKey: I18nKey,
      id: string,
      value: string,
      set: (v: string) => void,
    ): HTMLDivElement => {
      const row = el('div', 'seed-row');
      const input = el('input', 'seed-input');
      input.id = id;
      input.type = 'text';
      input.value = value;
      input.placeholder = 'FR1-…';
      input.setAttribute('aria-label', t(labelKey));
      input.addEventListener('input', () => set(input.value));
      const useBtn = chip(t('genetics.useCurrent'), false, () => {
        set(encodeSeed(outfit));
        renderOptions();
      });
      row.append(input, useBtn);
      return row;
    };
    nodes.push(el('span', 'group-label', t('genetics.personA')));
    nodes.push(
      blendRow('genetics.personA', 'blend-seed-a', blendSeedA, (v) => {
        blendSeedA = v;
      }),
    );
    nodes.push(el('span', 'group-label', t('genetics.personB')));
    nodes.push(
      blendRow('genetics.personB', 'blend-seed-b', blendSeedB, (v) => {
        blendSeedB = v;
      }),
    );
    const genRow = el('div', 'seed-row');
    const genBtn = chip(t('genetics.generate'), false, onBlendGenerate);
    genBtn.id = 'blend-generate';
    genRow.append(genBtn);
    nodes.push(genRow);
    if (personPreview?.kind === 'blend') {
      nodes.push(el('span', 'group-label', t('genetics.result')));
      const childSeedRow = el('div', 'seed-row');
      const childSeedVal = el(
        'code',
        'seed-value',
        encodeSeed(personPreview.person),
      );
      childSeedVal.id = 'blend-child-seed';
      childSeedRow.append(childSeedVal);
      nodes.push(childSeedRow);
      const actRow = el('div', 'seed-row');
      const applyBtn = chip(t('genetics.apply'), false, () => {
        if (personPreview?.kind !== 'blend') return;
        const { person: next, parents } = personPreview;
        // The synthesized person is new: unnamed, and the blend
        // is recorded — parents included — in the on-device
        // history only (lineage.ts). The person's own seed is
        // an ordinary seed with no parentage in it.
        openPerson(next, 'blend', { parents });
      });
      applyBtn.id = 'blend-apply';
      const cancelBtn = chip(t('genetics.cancel'), false, () => setPersonPreview(null));
      cancelBtn.id = 'blend-cancel';
      actRow.append(applyBtn, cancelBtn);
      nodes.push(actRow);
    }

    // edit history: the lineage, newest first (lineage.ts).
    // Every row is a person as they stood at that event —
    // tapping one restores them, which is what "traceable"
    // means here. Blend rows name their two parents (decoded
    // from the parent seeds kept only in this history). The
    // history itself never leaves the device and is never
    // written into a card, a seed, or an exported file.
    nodes.push(el('span', 'group-label', t('ui.history')));
    nodes.push(el('p', 'llm-note', t('ui.historyNote')));
    const recent = [...lineageEvents].reverse().slice(0, 20);
    for (const ev of recent) {
      const row = el('div', 'seed-row');
      const person = decodeSeed(ev.seed);
      const label = ev.name || person?.name || t('ui.unnamed');
      const when = new Date(ev.at).toLocaleString(LANG_LOCALES[getLang()], {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      const btn = chip(
        `${when} · ${t(`history.${ev.kind}` as I18nKey)} · ${label}`,
        false,
        () => {
          const decoded = decodeSeed(ev.seed);
          if (!decoded) return;
          if (openPerson(decoded, 'restore')) showToast(t('ui.historyRestored'));
        },
      );
      btn.classList.add('history-load');
      row.append(btn);
      nodes.push(row);
      if (ev.kind === 'blend' && ev.parents) {
        const a = decodeSeed(ev.parents[0])?.name || t('ui.unnamed');
        const b = decodeSeed(ev.parents[1])?.name || t('ui.unnamed');
        nodes.push(el('p', 'llm-note', `${t('history.parents')}: ${a} × ${b}`));
      }
      if (ev.kind === 'mutate' && ev.source) {
        const s = decodeSeed(ev.source)?.name || t('ui.unnamed');
        nodes.push(el('p', 'llm-note', `${t('history.source')}: ${s}`));
      }
    }
    // mutation: one-parent variations of the current person
    // (see the module-state block above). The strength is picked
    // first, then a shelf of four candidates is rolled; each
    // candidate is a still captured from the stage, picking one
    // previews it, and adopting it starts a new person.
    nodes.push(el('span', 'group-label', t('mutation.title')));
    nodes.push(el('p', 'llm-note', t('mutation.note')));
    const strengthRow = el('div', 'seed-row');
    for (const s of MUTATION_STRENGTHS) {
      const b = chip(t(`mutation.${s}` as I18nKey), mutationStrength === s, () => {
        mutationStrength = s;
        renderOptions();
      });
      b.id = `mutation-strength-${s}`;
      strengthRow.append(b);
    }
    nodes.push(strengthRow);
    const mutGenRow = el('div', 'seed-row');
    const mutGenBtn = chip(t('mutation.generate'), false, onMutationGenerate);
    mutGenBtn.id = 'mutation-generate';
    mutGenRow.append(mutGenBtn);
    nodes.push(mutGenRow);
    if (mutationCands) {
      nodes.push(el('span', 'group-label', t('mutation.candidates')));
      const thumbsRow = el('div', 'mutation-thumbs');
      mutationCands.list.forEach((candidate, i) => {
        const b = el('button', 'mutation-thumb') as HTMLButtonElement;
        b.type = 'button';
        b.id = `mutation-candidate-${i}`;
        b.setAttribute('aria-pressed', String(personPreview?.kind === 'mutation' && personPreview.index === i));
        b.setAttribute('aria-label', `${t('mutation.candidates')} ${i + 1}`);
        const img = el('img');
        img.src = mutationCands!.thumbs[i];
        img.alt = '';
        b.append(img);
        b.addEventListener('click', () => onMutationSelect(i));
        thumbsRow.append(b);
      });
      nodes.push(thumbsRow);
      if (personPreview?.kind === 'mutation') {
        const candSeedRow = el('div', 'seed-row');
        const candSeedVal = el(
          'code',
          'seed-value',
          encodeSeed(personPreview.person),
        );
        candSeedVal.id = 'mutation-candidate-seed';
        candSeedRow.append(candSeedVal);
        nodes.push(candSeedRow);
        const actRow = el('div', 'seed-row');
        const applyBtn = chip(t('mutation.apply'), false, onMutationApply);
        applyBtn.id = 'mutation-apply';
        const cancelBtn = chip(t('mutation.cancel'), false, () => setPersonPreview(null));
        cancelBtn.id = 'mutation-cancel';
        actRow.append(applyBtn, cancelBtn);
        nodes.push(actRow);
      }
    }
  } else if (activeTab === 'tops') {
    for (const style of TOP_STYLES) {
      nodes.push(
        chip(t(key('top', style)), outfit.topStyle === style, () =>
          update({ ...outfit, topStyle: style }),
        ),
      );
    }
    nodes.push(...colorChoices('topColor', TOP_COLORS));
  } else if (activeTab === 'outer') {
    for (const style of OUTER_STYLES) {
      nodes.push(
        chip(t(style === 'none' ? 'item.none' : key('outer', style)), outfit.outerStyle === style, () =>
          update({ ...outfit, outerStyle: style }),
        ),
      );
    }
    nodes.push(...colorChoices('outerColor', OUTER_COLORS));
  } else if (activeTab === 'bottoms') {
    for (const style of BOTTOM_STYLES) {
      nodes.push(
        chip(t(style === 'none' ? 'item.none' : key('bottom', style)), outfit.bottomStyle === style, () =>
          update({ ...outfit, bottomStyle: style }),
        ),
      );
    }
    if (isDress(outfit.topStyle)) {
      // The dress rule (items.ts): a one-piece hides bottoms.
      nodes.push(el('span', 'group-label', t('ui.dressHidesBottom')));
    }
    nodes.push(...colorChoices('bottomColor', BOTTOM_COLORS));
  } else if (activeTab === 'shoes') {
    for (const style of SHOE_STYLES) {
      nodes.push(
        chip(t(key('shoe', style)), outfit.shoeStyle === style, () =>
          update({ ...outfit, shoeStyle: style }),
        ),
      );
    }
    nodes.push(...colorChoices('shoeColor', SHOE_COLORS));
  } else if (activeTab === 'hat') {
    for (const id of HATS) {
      nodes.push(
        chip(t(id === 'none' ? 'item.none' : key('hat', id)), outfit.hat === id, () =>
          update({ ...outfit, hat: id }),
        ),
      );
    }
  } else if (activeTab === 'glasses') {
    for (const id of GLASSES) {
      nodes.push(
        chip(t(id === 'none' ? 'item.none' : key('glasses', id)), outfit.glasses === id, () =>
          update({ ...outfit, glasses: id }),
        ),
      );
    }
  } else if (activeTab === 'accessory') {
    for (const id of ACCESSORIES) {
      nodes.push(
        chip(t(id === 'none' ? 'item.none' : key('accessory', id)), outfit.accessory === id, () =>
          update({ ...outfit, accessory: id }),
        ),
      );
    }
  } else if (activeTab === 'pose') {
    for (const id of POSES) {
      nodes.push(
        chip(t(key('pose', id)), outfit.pose === id, () => update({ ...outfit, pose: id })),
      );
    }
  } else if (activeTab === 'llm') {
    if (!llmMod || !imagingMod) {
      void Promise.all([ensureLlmMod(), ensureImagingMod()]).then(() => {
        if (activeTab === 'llm') renderOptions();
      });
    }
    const block = el('div', 'llm-block');
    block.append(el('span', 'group-label', t('llm.settingsTitle')));
    const formRow = (labelKey: I18nKey, id: string, value: string, placeholder: string, type = 'text') => {
      const row = el('div', 'form-row');
      const label = el('label', 'form-label', t(labelKey));
      label.htmlFor = id;
      const input = el('input', 'form-input');
      input.id = id;
      input.type = type;
      input.value = value;
      input.placeholder = placeholder;
      input.autocomplete = 'off';
      row.append(label, input);
      return row;
    };
    block.append(
      formRow('llm.endpoint', 'llm-endpoint', llmSettings.endpoint, 'http://localhost:11434/v1'),
    );
    block.append(formRow('llm.apiKey', 'llm-apikey', llmSettings.apiKey, '', 'password'));
    block.append(formRow('llm.model', 'llm-model', llmSettings.model, 'llama3.1'));
    const btnRow = el('div', 'chat-row');
    const saveBtn = chip(t('llm.save'), false, () => void onSaveSettings());
    saveBtn.id = 'llm-save';
    const testBtn = chip(t('llm.test'), false, () => void onTestConnection());
    testBtn.id = 'llm-test';
    testBtn.disabled = llmBusy;
    btnRow.append(saveBtn, testBtn);
    if (llmStatus) {
      btnRow.append(el('span', `llm-status ${llmStatus.kind}`, llmStatus.text));
    }
    block.append(btnRow);
    block.append(el('p', 'llm-note', t('llm.note')));

    block.append(el('span', 'group-label', t('llm.chatTitle')));
    const log = el('div', 'chat-log');
    log.id = 'llm-chat-log';
    for (const entry of chatLog) {
      const msg = el('div', `chat-msg ${entry.who}`);
      const who = el('span', 'who', entry.who === 'you' ? t('llm.you') : entry.who === 'ai' ? t('llm.ai') : '>');
      msg.append(who, document.createTextNode(entry.text));
      log.append(msg);
    }
    if (llmBusy) {
      const msg = el('div', 'chat-msg sys');
      msg.append(el('span', 'who', '>'), document.createTextNode(t('llm.thinking')));
      log.append(msg);
    }
    block.append(log);
    const chatRow = el('div', 'chat-row');
    const chatInput = el('input', 'form-input');
    chatInput.id = 'llm-chat-input';
    chatInput.type = 'text';
    chatInput.placeholder = t('llm.chatPlaceholder');
    chatInput.setAttribute('aria-label', t('llm.chatTitle'));
    chatInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') void onSendChat();
    });
    const sendBtn = chip(t('llm.send'), false, () => void onSendChat());
    sendBtn.id = 'llm-send';
    sendBtn.disabled = llmBusy;
    chatRow.append(chatInput, sendBtn);
    block.append(chatRow);

    // ---- image generation: the user's own SD server ----
    block.append(el('span', 'group-label', t('sd.settingsTitle')));
    block.append(
      formRow('sd.endpoint', 'sd-endpoint', sdSettings.endpoint, 'http://localhost:7860'),
    );
    block.append(formRow('sd.auth', 'sd-auth', sdSettings.apiKey, '', 'password'));
    const sdBtnRow = el('div', 'chat-row');
    const sdSaveBtn = chip(t('llm.save'), false, () => void onSaveSdSettings());
    sdSaveBtn.id = 'sd-save';
    const sdTestBtn = chip(t('llm.test'), false, () => void onTestSdConnection());
    sdTestBtn.id = 'sd-test';
    sdTestBtn.disabled = sdBusy;
    sdBtnRow.append(sdSaveBtn, sdTestBtn);
    if (sdStatus) {
      const status = el('span', `llm-status ${sdStatus.kind} sd-status`, sdStatus.text);
      sdBtnRow.append(status);
    }
    block.append(sdBtnRow);
    block.append(el('p', 'llm-note', t('sd.note')));

    block.append(el('span', 'group-label', t('sd.promptTitle')));
    const promptPreview = el('textarea', 'sd-prompt');
    promptPreview.id = 'sd-prompt-preview';
    promptPreview.readOnly = true;
    promptPreview.value = imagingMod ? imagingMod.buildImagePrompt(outfitOnStage(), { extra: sdExtra }).prompt : '';
    promptPreview.setAttribute('aria-label', t('sd.promptTitle'));
    block.append(promptPreview);
    const extraRow = el('div', 'form-row');
    const extraLabel = el('label', 'form-label', t('sd.extraLabel'));
    extraLabel.htmlFor = 'sd-extra';
    const extraInput = el('input', 'form-input');
    extraInput.id = 'sd-extra';
    extraInput.type = 'text';
    extraInput.value = sdExtra;
    extraInput.placeholder = t('sd.extraPlaceholder');
    extraInput.autocomplete = 'off';
    extraInput.addEventListener('input', () => {
      // Keep the module state (and the prompt preview) current
      // without a panel re-render, so typing never loses focus.
      sdExtra = extraInput.value;
      if (imagingMod) promptPreview.value = imagingMod.buildImagePrompt(outfitOnStage(), { extra: sdExtra }).prompt;
    });
    extraRow.append(extraLabel, extraInput);
    block.append(extraRow);
    const genRow = el('div', 'chat-row');
    const genImgBtn = chip(t('sd.fromPhoto'), false, () => void onGenerateSd('img2img'));
    genImgBtn.id = 'sd-gen-img2img';
    genImgBtn.disabled = sdBusy;
    const genTxtBtn = chip(t('sd.fromText'), false, () => void onGenerateSd('txt2img'));
    genTxtBtn.id = 'sd-gen-txt2img';
    genTxtBtn.disabled = sdBusy;
    genRow.append(genImgBtn, genTxtBtn);
    block.append(genRow);

    if (sdResult) {
      block.append(el('span', 'group-label', t('sd.resultTitle')));
      const img = el('img', 'sd-result-img');
      img.id = 'sd-result-img';
      img.src = sdResult.dataUrl;
      img.alt = t('sd.resultTitle');
      block.append(img);
      const resultRow = el('div', 'chat-row');
      const dlBtn = chip(t('sd.download'), false, () => void onDownloadSdImage());
      dlBtn.id = 'sd-download';
      const cardBtn = chip(t('sd.toCard'), false, () => void onSdCard());
      cardBtn.id = 'sd-card';
      resultRow.append(dlBtn, cardBtn);
      block.append(resultRow);
    }
    nodes.push(block);
  }
  box.replaceChildren(...nodes);
  if (field) {
    const next = document.querySelector<HTMLInputElement>(`#${field.id}`);
    next?.focus({ preventScroll: true });
    next?.setSelectionRange(field.selectionStart, field.selectionEnd);
  }
  renderUndoButtons();
}

let toastTimer = 0;
function showToast(message: string, duration = 2000): void {
  const toast = document.getElementById('toast')!;
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, duration);
}

// ---- portable backups: independent lists, shared confirmation UI ----
type BackupKind = 'looks' | 'people';
const backupDialog = document.getElementById('backup-dialog') as HTMLDialogElement;
const backupFile = document.getElementById('backup-file') as HTMLInputElement;
const backupCancel = document.getElementById('backup-cancel')!;
const backupConfirm = document.getElementById('backup-confirm') as HTMLButtonElement;
const recoveryExport = document.getElementById('recovery-export')!;
recoveryExport.addEventListener('click', () => void downloadBackup('people'));
let requestedBackup: BackupKind;

function backupActions(kind: BackupKind): HTMLElement[] {
  const isLooks = kind === 'looks';
  const prefix = isLooks ? 'looks' : 'roster';
  const backup = el('button', 'chip', t(isLooks ? 'lookBackup.export' : 'backup.export'));
  backup.id = prefix + '-export';
  backup.addEventListener('click', () => {
    if (!isLooks && rosterStore.status === 'partial') return previewRecovery();
    void downloadBackup(kind);
  });
  const restore = el('button', 'chip', t(isLooks ? 'lookBackup.import' : 'backup.import'));
  restore.id = prefix + '-import';
  restore.addEventListener('click', () => {
    requestedBackup = kind;
    backupFile.click();
  });
  if (isLooks && !lookShelf.looks.length) return [restore];
  return [backup, restore, el('p', 'llm-note', t(isLooks ? 'lookBackup.note' : 'backup.note'))];
}

backupCancel.addEventListener('click', () => backupDialog.close());
backupFile.addEventListener('change', () => {
  const file = backupFile.files?.[0];
  backupFile.value = '';
  if (file) void previewBackup(file, requestedBackup);
});

async function downloadBackup(kind: BackupKind, readableLooks?: SavedLook[]): Promise<void> {
  if (kind === 'people') flushPendingEdits();
  try {
    const text = kind === 'people' ? exportPeople(roster)
      : readableLooks ? exportReadableLooks(readableLooks) : exportLooks(deviceStorage);
    if (!text) return showToast(t('ui.looksEmpty'));
    const blob = new Blob([text], { type: 'application/json' });
    const { downloadBlob } = await import('./share');
    downloadBlob(blob, `3d-fitting-room-${kind}-${new Date().toISOString().slice(0, 10)}.json`);
  } catch {
    showToast(t(kind === 'looks' ? 'lookBackup.failed' : 'backup.failed'), 5000);
  }
}

type BackupItem = { name: string; look: Look };
type BackupReview = { capacity: number; skipped: number };

function backupSummary(message: string, skipped: number): string {
  return skipped ? t('backup.skipped').replace('{n}', String(skipped)) + ' ' + message : message;
}

function renderBackupItems(items: BackupItem[], review?: BackupReview): Set<number> {
  const list = document.getElementById('backup-items')!;
  const controls = document.getElementById('backup-selection')!;
  const all = document.getElementById('backup-all') as HTMLInputElement;
  const count = document.getElementById('backup-count')!;
  const selectable = review !== undefined && (items.length > 1 || review.skipped > 0);
  const limit = Math.min(review?.capacity ?? items.length, items.length);
  const fits = items.length <= limit;
  const preselect = fits && !review?.skipped;
  const selected = new Set<number>();
  const boxes: HTMLInputElement[] = [];
  controls.hidden = !selectable;
  all.parentElement!.hidden = !fits || items.length === 1;
  document.getElementById('backup-all-label')!.textContent = t('backup.all');
  list.hidden = items.length === 0;
  list.replaceChildren(...items.map(({ name, look }, i) => {
    const row = el('li');
    const title = el('bdi', '', name || t('ui.unnamed'));
    if (preselect) selected.add(i);
    if (selectable) {
      const label = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = preselect;
      boxes.push(box);
      label.append(box, title, lookSummary(look));
      row.append(label);
    } else {
      row.append(title, lookSummary(look));
    }
    return row;
  }));
  list.scrollTop = 0;
  backupConfirm.disabled = false;
  all.onchange = null;
  if (!selectable) return selected;

  function refresh(): void {
    selected.clear();
    boxes.forEach((box, i) => { if (box.checked) selected.add(i); });
    for (const box of boxes) box.disabled = !box.checked && selected.size === limit;
    all.checked = selected.size === items.length;
    all.indeterminate = selected.size > 0 && !all.checked;
    count.textContent = t('backup.count').replace('{n}', String(selected.size)).replace('{max}', String(limit));
    backupConfirm.disabled = !selected.size || selected.size > limit;
  }
  all.onchange = () => {
    for (const box of boxes) box.checked = all.checked;
    refresh();
  };
  for (const box of boxes) box.addEventListener('change', refresh);
  refresh();
  return selected;
}

function confirmBackup(
  kind: BackupKind | 'recovery',
  summary: string,
  items: BackupItem[],
  commit?: (selected: ReadonlySet<number>) => void,
  review?: BackupReview,
): void {
  backupDialog.dataset.kind = kind;
  const recovery = kind === 'recovery';
  const title = recovery ? t('ui.reviewSave') : t(kind === 'looks' ? 'lookBackup.import' : 'backup.import');
  document.getElementById('backup-title')!.textContent = title;
  document.getElementById('backup-summary')!.textContent =
    backupSummary(summary.replace('{n}', String(items.length)), review?.skipped ?? 0);
  const selected = renderBackupItems(items, review);
  backupCancel.textContent = t('calib.cancel');
  recoveryExport.hidden = !recovery;
  recoveryExport.textContent = t(rosterStore.status === 'partial' ? 'backup.exportTab' : 'backup.export') + ' (JSON)';
  backupConfirm.hidden = !commit;
  backupConfirm.textContent = recovery ? t('ui.saveBoth') : title;
  backupConfirm.onclick = () => {
    if (!backupDialog.open || !commit || backupConfirm.disabled) return;
    backupDialog.close();
    commit(selected);
    if (!recovery) document.getElementById(kind === 'looks' ? 'looks-import' : 'roster-import')?.focus();
  };
  backupDialog.showModal();
}

function describePerson(entry: RosterEntry) {
  const person = decodeSeed(entry.seed)!;
  return { name: `${person.name || t('ui.unnamed')} · ${personHeight(person)}`, look: lookOf(person) };
}

function previewRecovery(): void {
  flushPendingEdits();
  if (rosterStore.status === 'partial') {
    return confirmBackup('recovery', t('ui.partialBackup'), roster.entries.map(describePerson));
  }
  if (rosterStore.status !== 'conflict') return;
  const local = roster;
  const plan = rosterStore.planRecovery(local);
  if (plan.status !== 'ready') {
    const full = plan.status === 'full' ? t('backup.full').replace('{n}', String(plan.needed)) + ' ' : '';
    return confirmBackup('recovery', full + t('ui.recoveryBackup'), []);
  }
  confirmBackup('recovery', t('ui.recoveryNote'), plan.additions.map(describePerson), () => {
    if (local !== roster || persistTimer !== null) return showToast(t('ui.reviewAgain'), 5000);
    const status = plan.commit();
    if (status === 'conflict') return showToast(t('ui.reviewAgain'), 5000);
    if (status === 'blocked') return confirmBackup('recovery', t('ui.recoveryBackup'), []);
    roster = plan.next;
    clearRosterUndo();
    renamingId = null;
    listQueries.roster = '';
    afterRosterSave();
    renderSaveWarning();
    renderOptions();
    showToast(t('ui.saveRecovered'));
  });
}

async function previewBackup(file: File, kind?: BackupKind): Promise<void> {
  const invalid = t(kind === 'looks' ? 'lookBackup.invalid' : 'backup.invalid');
  if (file.size > MAX_BACKUP_BYTES) return showToast(invalid, 5000);
  let text: string;
  try {
    text = await file.text();
  } catch {
    return showToast(invalid, 5000);
  }
  if (document.querySelector('dialog[open]')) return;
  // A drop has no originating tab; accept either format there.
  if (kind !== 'people') {
    const plan = planLookRestore(text, deviceStorage);
    if (plan.status === 'error') return showToast(t('ui.lookStorageError'), 5000);
    if (plan.status === 'unchanged' || plan.status === 'full') {
      const message = plan.status === 'full' ? t('lookBackup.full')
        : t(plan.skipped ? 'backup.noNew' : 'lookBackup.unchanged');
      return showToast(backupSummary(message, plan.skipped), 5000);
    }
    if (plan.status === 'ready') {
      return confirmBackup('looks', t('lookBackup.merge'), plan.additions, selected => {
        const result = plan.commit(selected);
        if (result.status !== 'saved') {
          return showToast(t(result.status === 'changed' ? 'backup.changed' : 'ui.lookStorageError'), 5000);
        }
        lookShelf = { looks: result.looks, incomplete: false };
        lookUndo = undefined;
        listQueries.look = '';
        renderOptions();
        vrRig?.refreshPanel();
        showToast(t('lookBackup.saved'));
      }, plan);
    }
    if (kind === 'looks') return showToast(invalid, 5000);
  }

  flushPendingEdits();
  const snapshot = roster;
  const plan = planRestore(snapshot, text);
  if (plan.status === 'invalid') return showToast(t('backup.invalid'), 5000);
  if (plan.status !== 'ready') {
    const message = plan.status === 'full' ? t('ui.rosterFull')
      : t(plan.skipped ? 'backup.noNew' : 'backup.unchanged');
    return showToast(backupSummary(message, plan.skipped), 5000);
  }

  const items = plan.additions.map(describePerson);
  confirmBackup('people', t(plan.replacesStarter ? 'backup.starter' : 'backup.merge'), items, selected => {
    if (snapshot !== roster || persistTimer !== null) return showToast(t('backup.changed'), 5000);
    const next = plan.apply(selected);
    if (!next) return showToast(t('backup.changed'), 5000);
    listQueries.roster = '';
    if (next.currentId !== roster.currentId) {
      switchPerson(next, decodeSeed(currentEntry(next).seed)!);
    } else {
      roster = next;
      writeRoster();
      renderOptions();
    }
    if (rosterStore.status === 'saved') showToast(t('ui.saveRecovered'));
  }, plan);
}

// Restore only the embedded seed, never the file's geometry or external resources.
const modelFileInput = document.getElementById('model-file') as HTMLInputElement;
const cardFileInput = document.createElement('input');
cardFileInput.type = 'file';
cardFileInput.accept = 'image/png';
cardFileInput.hidden = true;
document.body.appendChild(cardFileInput);
for (const input of [cardFileInput, modelFileInput]) {
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void applyPersonFile(file, input === modelFileInput);
  });
}

async function readCard(bytes: Uint8Array): Promise<Outfit | null> {
  const { extractSeedFromPng } = await import('./cardseed');
  return decodeSeed(extractSeedFromPng(bytes));
}

let personFileRequest = 0;
async function applyPersonFile(file: File, model: boolean): Promise<void> {
  const request = ++personFileRequest;
  const original = outfitOnStage();
  let person: Outfit | null = null;
  try {
    if (model) {
      const { readModelSeed } = await import('./glb');
      person = decodeSeed(await readModelSeed(file));
    } else {
      person = await readCard(new Uint8Array(await file.arrayBuffer()));
    }
  } catch {
    // Treat unreadable files the same as missing or invalid seeds.
  }
  if (request !== personFileRequest || original !== outfitOnStage() || document.querySelector('dialog[open]')) return;
  if (!person) showToast(t(model ? 'ui.modelInvalid' : 'ui.cardInvalid'), 5000);
  else if (openPerson(person, 'receive')) showToast(t(model ? 'ui.modelRestored' : 'ui.cardRestored'));
}

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  if (document.querySelector('dialog[open]')) return;
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  if (file.name.toLowerCase().endsWith('.json')) void previewBackup(file);
  else void applyPersonFile(file, /\.(glb|vrm)$/i.test(file.name) || file.type === 'model/gltf-binary');
});

function renderSoundButton(): void {
  const btn = document.getElementById('btn-sound') as HTMLButtonElement | null;
  if (!btn) return;
  const on = uiSound.isEnabled();
  btn.textContent = t(on ? 'ui.soundOn' : 'ui.soundOff');
  btn.setAttribute('aria-pressed', String(on));
}


// ---- first-visit orientation (WORLD-CLASS M4) ----
// One small card, once per device: what to do first and what the
// photo card is for. It never blocks input and never returns after
// the first dismissal; returning users go straight to dressing.
const ONBOARDING_KEY = 'fitting-room.onboarding.v1';

function renderOnboarding(): void {
  const box = document.getElementById('onboarding');
  if (!box || !box.hidden) {
    document.getElementById('onboarding-title')!.textContent = t('onboarding.title');
    document.getElementById('onboarding-body')!.textContent = t('onboarding.body');
    document.getElementById('btn-onboarding-start')!.textContent = t('onboarding.start');
  }
}

function dismissOnboarding(): void {
  document.getElementById('onboarding')!.hidden = true;
  try {
    localStorage.setItem(ONBOARDING_KEY, 'done');
  } catch {
    // storage disabled: the card simply appears again next visit
  }
}

try {
  if (!localStorage.getItem(ONBOARDING_KEY)) document.getElementById('onboarding')!.hidden = false;
} catch {
  document.getElementById('onboarding')!.hidden = false;
}
renderOnboarding();
document.getElementById('btn-onboarding-start')!.addEventListener('click', () => {
  selectCategory('tops');
  tabs.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
});

function applyStaticTexts(): void {
  renderSaveWarning();
  document.getElementById('app-title')!.textContent = t('app.title');
  document.getElementById('stage-note')!.textContent = t('principle.short');
  document.getElementById('footer-note')!.textContent = t('footer.note');
  document.getElementById('offline-note')!.textContent = t('ui.offlineReady');
  document.getElementById('footer-principle')!.textContent = t('principle.note');
  photoButton.textContent = t('ui.savePhoto');
  previewButton.title = t('ui.lastPhoto');
  previewButton.setAttribute('aria-label', previewButton.title);
  document.getElementById('photo-title')!.textContent = previewButton.title;
  document.getElementById('btn-photo-close')!.textContent = t('ui.close');
  photoDownload.textContent = t('ui.savePhoto') + ' (PNG)';
  document.getElementById('btn-video')!.textContent = t('ui.video');
  videoPreviewButton.textContent = t('ui.lastVideo');
  document.getElementById('video-title')!.textContent = t('ui.lastVideo');
  document.getElementById('btn-video-close')!.textContent = t('ui.close');
  videoPlaybackError.textContent = t('ui.videoPlaybackError');
  videoDownload.textContent = t('ui.saveVideo');
  document.getElementById('btn-copy-link')!.textContent = t('ui.copyLink');
  document.getElementById('btn-qr-link')!.textContent = t('ui.qrLink');
  document.getElementById('qr-image')!.setAttribute('alt', t('qr.alt'));
  document.getElementById('btn-qr-close')!.textContent = t('ui.close');
  document.getElementById('btn-random')!.textContent = t('ui.random');
  document.getElementById('btn-spin')!.textContent = t('ui.spin');
  const resetView = document.getElementById('btn-reset-view')!;
  resetView.title = t('ui.resetView');
  resetView.setAttribute('aria-label', resetView.title);
  renderSoundButton();
  renderOnboarding();
  const langSelect = document.getElementById('lang-select') as HTMLSelectElement;
  if (langSelect.options.length === 0) {
    for (const lang of LANGS) {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = LANG_LABELS[lang];
      langSelect.append(opt);
    }
  }
  langSelect.value = getLang();
  document.title = `${t('app.title')}（${t('app.workingTitle')}）`;
}

function shareUrlForStage(): string {
  return buildShareUrl(location.href, encodeSeed(outfitOnStage()));
}

function cardOptions(depicted: Outfit, seed = encodeSeed(depicted)) {
  return {
    appName: t('app.title'),
    workingTitleNote: t('app.workingTitle'),
    tagline: t('app.tagline'),
    seed,
    restoreUrl: buildShareUrl(location.href, seed),
    look: lookSegments(depicted),
    name: depicted.name,
  };
}

const photoButton = document.getElementById('btn-photo') as HTMLButtonElement;
const previewButton = document.getElementById('btn-preview') as HTMLButtonElement;
const photoDialog = document.getElementById('photo-preview') as HTMLDialogElement;
const photoDownload = document.getElementById('photo-download') as HTMLAnchorElement;
const photoImage = document.getElementById('photo-image') as HTMLImageElement;
const photoThumb = document.getElementById('photo-thumb') as HTMLImageElement;
const preview = new PhotoPreview();

function requireGraphics(): void {
  if (graphics.paused || stage.renderer.getContext().isContextLost()) throw new Error(t('ui.graphicsPaused'));
}

async function composeFlatPhoto(): Promise<{ blob: Blob; description: string }> {
  const { composeShareCard } = await import('./share');
  stage.renderer.render(stage.scene, stage.camera);
  requireGraphics();
  const depicted = outfitOnStage();
  const description = lookSummaryText(depicted);
  const blob = await composeShareCard(canvas, cardOptions(depicted));
  return { blob, description };
}

async function exportPhoto(): Promise<void> {
  if (photoDialog.open) return;
  const pending = preview.capture(composeFlatPhoto);
  if (!pending) return;
  previewButton.disabled = true;
  photoButton.setAttribute('aria-busy', 'true');
  try {
    const { url, description } = await pending;
    photoImage.alt = description;
    photoThumb.src = photoImage.src = photoDownload.href = url;
    previewButton.hidden = false;
    photoDownload.click();
    uiSound.play('photo');
    showToast(t('ui.photoReady'));
  } catch {
    showToast(t('ui.photoError'));
  } finally {
    previewButton.disabled = false;
    photoButton.removeAttribute('aria-busy');
  }
}

previewButton.addEventListener('click', () => photoDialog.showModal());
photoButton.addEventListener('click', () => {
  void exportPhoto();
});

// ---- motion export (PERSPECTIVES.md viewpoint 1) ----
// A few seconds of the live turntable, with the share-link QR drawn
// into the pixels themselves. The recording is composited and encoded
// locally by MediaRecorder; nothing is uploaded and no asset or server
// is involved. Unsupported browsers keep the still-card path.
const VIDEO_SIZE = 720;

function drawVideoFrame(
  ctx: CanvasRenderingContext2D,
  qrCanvas: HTMLCanvasElement,
): void {
  const srcSide = Math.min(canvas.width, canvas.height);
  const sx = (canvas.width - srcSide) / 2;
  const sy = (canvas.height - srcSide) / 2;
  ctx.drawImage(canvas, sx, sy, srcSide, srcSide, 0, 0, VIDEO_SIZE, VIDEO_SIZE);
  const box = 148;
  const x = VIDEO_SIZE - box - 18;
  const y = VIDEO_SIZE - box - 18;
  ctx.fillStyle = 'rgba(250,246,240,0.96)';
  ctx.strokeStyle = 'rgba(51,48,42,0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, box, box, 14);
  ctx.fill();
  ctx.stroke();
  ctx.drawImage(qrCanvas, x + 10, y + 10, 128, 128);
}

const videoDialog = document.getElementById('video-dialog') as HTMLDialogElement;
const videoProgress = document.getElementById('video-progress') as HTMLProgressElement;
const videoCancel = document.getElementById('video-cancel')!;
const videoPreviewButton = document.getElementById('btn-video-preview')!;
const videoPreview = document.getElementById('video-preview') as HTMLDialogElement;
const videoPlayer = document.getElementById('video-player') as HTMLVideoElement;
const videoPlaybackError = document.getElementById('video-playback-error')!;
const videoDownload = document.getElementById('video-download') as HTMLAnchorElement;

videoPreviewButton.addEventListener('click', () => {
  videoPlaybackError.hidden = true;
  videoPlayer.hidden = false;
  videoPlayer.src = videoDownload.href;
  videoPreview.showModal();
});
videoPlayer.addEventListener('error', () => {
  videoPlayer.hidden = true;
  videoPlaybackError.hidden = false;
});
videoPreview.addEventListener('close', () => {
  videoPlayer.pause();
  videoPlayer.removeAttribute('src');
  videoPlayer.load();
});

async function prepareVideo(url: string) {
  const qr = await import('qrcode');
  const qrCanvas = document.createElement('canvas');
  await qr.toCanvas(qrCanvas, url, { errorCorrectionLevel: 'M', margin: 1, width: 128 });
  return qrCanvas;
}

async function exportMotionVideo(): Promise<void> {
  if (videoDialog.open || videoPreview.open || graphics.paused) return;
  const canRecord = typeof MediaRecorder !== 'undefined' && typeof canvas.captureStream === 'function';
  const mimeType = canRecord ? pickVideoMimeType(candidate => MediaRecorder.isTypeSupported(candidate)) : null;
  if (!mimeType) {
    showToast(t('ui.videoUnsupported'));
    return;
  }

  // Freeze the QR before any asynchronous work. A storage event or pending
  // body switch can still change the stage while the controls are inert.
  const subject = outfitOnStage();
  const url = buildShareUrl(location.href, encodeSeed(subject));
  const figure = rig.figure();
  const losses = graphics.losses;
  const unchanged = () => outfitOnStage() === subject && rig.figure() === figure && graphics.losses === losses;
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort('cancel');
  videoCancel.addEventListener('click', cancel, { signal });
  videoDialog.addEventListener('cancel', event => {
    event.preventDefault();
    cancel();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) controller.abort('hidden');
  }, { signal });
  const previousRotate = stage.controls.autoRotate;
  const previousRotateSpeed = stage.controls.autoRotateSpeed;
  try {
    document.getElementById('video-label')!.textContent = t('ui.recording');
    videoCancel.textContent = t('calib.cancel');
    videoProgress.removeAttribute('value');
    videoDialog.showModal();
    const aborted = new Promise<null>(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }));
    const qrCanvas = await Promise.race([prepareVideo(url), aborted]);
    if (!qrCanvas || !unchanged()) return;
    const composite = document.createElement('canvas');
    composite.width = composite.height = VIDEO_SIZE;
    const ctx = composite.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    stage.controls.autoRotate = true;
    stage.controls.autoRotateSpeed = 6;
    stage.renderer.render(stage.scene, stage.camera);
    const clip = await recordVideo(composite, mimeType, signal, progress => {
      if (!unchanged()) return false;
      videoProgress.value = progress;
      drawVideoFrame(ctx, qrCanvas);
      return true;
    });
    if (!clip || signal.aborted || !unchanged()) {
      if (!signal.aborted) controller.abort('interrupted');
      return;
    }
    keepVideo(videoDownload, clip);
    videoPlayer.setAttribute('aria-label', lookSummaryText(subject));
    videoPreviewButton.hidden = false;
    try {
      videoDownload.click();
    } catch {
      // Some browsers require a fresh user gesture. The preview link stays usable.
    }
    uiSound.play('photo');
    showToast(t('ui.videoReady'), 5000);
  } catch {
    showToast(t('ui.videoUnsupported'));
  } finally {
    stage.controls.autoRotate = previousRotate;
    stage.controls.autoRotateSpeed = previousRotateSpeed;
    videoDialog.close();
    if (!unchanged() || (signal.aborted && signal.reason !== 'cancel')) showToast(t('ui.videoInterrupted'), 5000);
    controller.abort();
  }
}

document.getElementById('btn-video')!.addEventListener('click', () => {
  void exportMotionVideo();
});

// ---- 3D file export (glTF / VRM) ----
// The person + outfit as a portable file that opens outside this
// app (export3d.ts): built entirely on-device from a throwaway
// T-posed rig, with the seed and the named-parameter JSON inside
// the file, so the file describes itself wherever it travels.
const modelDownload = new ModelDownload();
const exportRow = el('div', 'seed-row');
const exportStatus = el('p', 'llm-status');
exportStatus.setAttribute('role', 'status');
const modelLink = el('a', 'chip primary');
const modelDescription = el('p', 'llm-note');
modelLink.id = 'model-download';
modelDescription.id = 'model-description';
modelLink.setAttribute('aria-describedby', modelDescription.id);
function exportButton(format: ModelFormat): HTMLButtonElement {
  const button = el('button', 'chip');
  button.type = 'button';
  button.id = 'btn-export-' + format;
  button.addEventListener('click', () => void downloadExport(format));
  return button;
}
const glbButton = exportButton('glb');
const vrmButton = exportButton('vrm');
exportRow.append(glbButton, vrmButton);

function renderModelExport(): void {
  const { status, latest } = modelDownload;
  glbButton.textContent = t('ui.exportGlb');
  vrmButton.textContent = t('ui.exportVrm');
  for (const button of [glbButton, vrmButton]) {
    button.setAttribute('aria-disabled', String(status === 'building'));
  }
  exportStatus.hidden = status !== 'building' && status !== 'failed';
  exportStatus.textContent = exportStatus.hidden ? '' : t(status === 'building' ? 'export.building' : 'export.failed');
  modelLink.hidden = modelDescription.hidden = !latest;
  if (!latest) return;
  modelLink.href = latest.url;
  modelLink.download = latest.filename;
  modelLink.textContent = `${t('export.saveLatest')} (${latest.format.toUpperCase()})`;
  const person = decodeSeed(latest.seed);
  modelDescription.textContent = person ? `${person.name || t('ui.unnamed')} · ${lookSummaryText(person)}` : '';
}

async function export3dFile(format: ModelFormat): Promise<ExportedFile> {
  const depicted = outfitOnStage();
  const fig = rig.figure();
  const { legRatio } = calibration;
  const { exportGlb, exportVrm } = await import('./export3d');
  return format === 'vrm' ? exportVrm(depicted, fig, legRatio) : exportGlb(depicted, fig, legRatio);
}

async function downloadExport(format: ModelFormat): Promise<void> {
  if (modelDownload.status === 'building') return;
  const pending = modelDownload.prepare(format, () => export3dFile(format));
  renderModelExport();
  const ready = await pending;
  renderModelExport();
  if (ready) {
    try {
      modelLink.click();
    } catch {
      // The user can still save the same file with a direct click.
    }
  }
  if (ready || !exportStatus.isConnected) showToast(t(ready ? 'export.ready' : 'export.failed'), 5000);
}
const shareDialog = document.getElementById('qr-overlay') as HTMLDialogElement;
const shareText = document.getElementById('qr-url') as HTMLTextAreaElement;
const shareHint = document.getElementById('qr-hint')!;
const qrImage = document.getElementById('qr-image') as HTMLImageElement;
let shareRequest = 0;

function selectForCopy(): void {
  shareText.focus();
  shareText.select();
}

function showShareText(title: I18nKey, text: string, hint = ''): void {
  document.getElementById('qr-title')!.textContent = t(title);
  shareHint.textContent = hint;
  shareText.defaultValue = text;
  qrImage.hidden = true;
  shareDialog.showModal();
  if (hint) selectForCopy();
}

async function copyFromStage(kind: 'link' | 'seed'): Promise<void> {
  const request = ++shareRequest;
  const link = kind === 'link';
  const text = link ? shareUrlForStage() : encodeSeed(outfitOnStage());
  const copied = await copyShareText(text);
  if (request !== shareRequest) return;
  if (copied) showToast(t(link ? 'ui.linkCopied' : 'ui.seedCopied'));
  else showShareText(link ? 'ui.copyLink' : 'ui.seed', text, t('ui.copyManual'));
}

document.getElementById('btn-copy-link')!.addEventListener('click', () => void copyFromStage('link'));
document.getElementById('btn-qr-link')!.addEventListener('click', async () => {
  const request = ++shareRequest;
  const url = shareUrlForStage();
  showShareText('qr.title', url);
  try {
    const qr = await import('qrcode');
    const dataUrl = await qr.toDataURL(url, { errorCorrectionLevel: 'M', margin: 4, width: 320 });
    if (!shareDialog.open || request !== shareRequest) return;
    qrImage.src = dataUrl;
    qrImage.hidden = false;
  } catch {
    if (!shareDialog.open || request !== shareRequest) return;
    shareHint.textContent = t('qr.unavailable');
    selectForCopy();
  }
});
shareDialog.addEventListener('click', event => {
  if (event.target === shareDialog) shareDialog.close();
});
document.getElementById('btn-random')!.addEventListener('click', () => {
  // Randomize the outfit, not the person — name included.
  update({ ...randomOutfit(), character: outfit.character, name: outfit.name });
});
const spinBtn = document.getElementById('btn-spin')!;
spinBtn.addEventListener('click', () => {
  stage.controls.autoRotate = !stage.controls.autoRotate;
  spinBtn.setAttribute('aria-pressed', String(stage.controls.autoRotate));
});
document.getElementById('btn-reset-view')!.addEventListener('click', () => {
  stage.resetView();
});
document.getElementById('btn-undo')!.addEventListener('click', undoEdit);
document.getElementById('btn-redo')!.addEventListener('click', redoEdit);
document.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement && event.target.classList.contains('slider')) endCharacterGesture();
}, true);
document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  if (key === 'z' && !event.shiftKey) {
    event.preventDefault();
    undoEdit();
  } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
    event.preventDefault();
    redoEdit();
  }
});
renderUndoButtons();
document.getElementById('btn-sound')!.addEventListener('click', () => {
  uiSound.toggle();
  renderSoundButton();
  vrRig?.refreshPanel();
});
// Every flat-screen button press is a user gesture: unlock WebAudio there
// and give immediate tap feedback. Actual clothing changes add their own
// softer confirmation in update().
document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const button = target?.closest('button');
  if (button && button.id !== 'btn-sound') uiSound.play('tap');
}, true);
(document.getElementById('lang-select') as HTMLSelectElement).addEventListener('change', (e) => {
  const next = (e.target as HTMLSelectElement).value as Lang;
  setLang(next);
  listQueries.roster = listQueries.look = '';
  document.documentElement.lang = next;
  try {
    localStorage.setItem(LANG_KEY, next);
  } catch {
    // ignore: language just won't persist
  }
  applyStaticTexts();
  renderTabs();
  renderOptions();
  vrRig?.refreshPanel();
  renderVrButton();
});

// The stage can change size without a window resize (e.g. translated header).
new ResizeObserver(() => stage.resize()).observe(canvas);

// A fresh device (or one whose history starts with this
// version) opens its edit history with the person on stage:
// their creation is the first event every later event hangs
// from.
function consumeShareLink(): void {
  if (rosterStore.status === 'saved') {
    history.replaceState(null, '', location.pathname + location.search);
    pendingShareHash = '';
  } else {
    pendingShareHash = location.hash;
  }
}

if (sharedRoster) {
  recordEvent('restore', encodeSeed(outfit));
  persist();
  consumeShareLink();
} else if (!sharedPerson && lineageEvents.length === 0) {
  recordEvent('create', encodeSeed(outfit));
}

// Pasting a link into the existing tab may change only the fragment.
window.addEventListener('hashchange', () => {
  pendingShareHash = '';
  const person = decodeSeed(seedFromShareUrl(location.href));
  if (person && openPerson(person, 'receive')) consumeShareLink();
});

// A link opened in another tab adds a person there. Keep this tab's
// selection, but don't drop the new entry on the next autosave.
window.addEventListener('storage', (event) => {
  if (event.key === ROSTER_STORAGE_KEY || event.key === null) clearRosterUndo();
  const previewKey = backupDialog.dataset.kind === 'looks' ? LOOKS_STORAGE_KEY : ROSTER_STORAGE_KEY;
  if (backupDialog.open && (event.key === previewKey || event.key === null)) {
    backupDialog.close();
    showToast(t(backupDialog.dataset.kind === 'recovery' ? 'ui.reviewAgain' : 'backup.changed'), 5000);
  }
  if (event.key === LOOKS_STORAGE_KEY || event.key === null) {
    cancelLookReplacement();
    if (deleteDialog.dataset.kind === 'look') deleteDialog.close();
    lookUndo = undefined;
    lookShelf = loadLookShelf(deviceStorage);
    if (activeTab === 'looks') renderOptions();
    vrRig?.refreshPanel();
    return;
  }
  if (event.key !== ROSTER_STORAGE_KEY || !event.newValue) return;
  if (deleteDialog.dataset.kind === 'roster') deleteDialog.close();
  // A rename is still a draft until blur, even when the tab is in the background.
  const names = document.querySelectorAll<HTMLInputElement>('#person-name, .roster-row input');
  const draftName = Array.from(names).some(input => input.value !== input.defaultValue);
  if (persistTimer !== null || rosterStore.status !== 'saved' || draftName) {
    persist();
    return;
  }
  const { roster: latest } = rosterStore.load();
  if (rosterStore.status !== 'saved') {
    renderSaveWarning();
    return;
  }
  const selected = latest.entries.find(e => e.id === roster.currentId);
  if (!selected || selected.seed !== currentEntry(roster).seed) {
    // Follow a remote edit/deletion without echoing another storage event.
    roster = selected ? { ...latest, currentId: selected.id } : latest;
    editHistory = new EditHistory();
    renamingId = null;
    update(decodeSeed(currentEntry(roster).seed)!, 'sync');
    return;
  }
  roster = { ...latest, currentId: roster.currentId };
  if (activeTab === 'character' && !document.querySelector('#options input:not(#roster-search):focus')) renderOptions();
});

applyStaticTexts();
renderTabs();
renderOptions();

// ---- VR dress-up (WebXR) — the product's main act ----
// The user stands in the room (scene.ts places the player rig
// at the spawn point while presenting) and dresses the person
// from the panel beside the rack (vr.ts). Every press flows
// back into the same state paths the flat UI uses: outfit
// patches go through update() and its sanitize gate, looks are
// read from the saved-looks store, and the photo is the share
// card. Nothing about the person in VR bypasses the gates the
// flat screen lives under.

function applyStoredLook(id: string): void {
  const entry = loadLooks(deviceStorage).find(l => l.id === id);
  if (entry) update({ ...outfit, ...entry.look });
}

/** VR saves use the time as a label; deletion is on the flat looks tab. */
function saveCurrentLookFromVr(): I18nKey {
  const name = new Date().toLocaleString(LANG_LOCALES[getLang()], {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const status = commitLookChange({ type: 'save', name, look: lookOf(outfit) });
  renderOptions();
  return status === 'saved' ? 'ui.lookSaved' : status === 'full' ? 'ui.looksFull' : 'ui.lookStorageError';
}

// The VR photo: the share card, composed from a dedicated
// camera at the flat home framing (the same angle the flat
// photo shows), rendered offscreen. While presenting, three.js
// swaps any render's camera for the XR camera, so for this one
// render XR is switched off and back on inside the same frame
// callback — no headset frame is produced in between. The card
// itself is the ordinary share card (composeShareCardFromImage
// is the same composition the generated-image card uses), seed
// embedded and printed as always.
const VR_PHOTO_W = 600;
const VR_PHOTO_H = 750;
const vrPhotoTarget = new THREE.WebGLRenderTarget(VR_PHOTO_W, VR_PHOTO_H);
const vrPhotoCam = new THREE.PerspectiveCamera(40, VR_PHOTO_W / VR_PHOTO_H, 0.1, 60);
// Same layers as the main view (the mirror frame is off layer 0).
vrPhotoCam.layers.mask = stage.camera.layers.mask;
let vrPhotoRequested = false;

async function composeVrPhotoCard(): Promise<Blob> {
  requireGraphics();
  const depicted = outfitOnStage();
  const h = depicted.character.height;
  vrPhotoCam.position.set(0, h * 0.76, 3.9);
  vrPhotoCam.lookAt(0, h * 0.54, 0);
  vrPhotoCam.updateMatrixWorld();
  const renderer = stage.renderer;
  const wasXrEnabled = renderer.xr.enabled;
  if (stage.isPresenting()) renderer.xr.enabled = false;
  const prevTarget = renderer.getRenderTarget();
  renderer.setRenderTarget(vrPhotoTarget);
  renderer.render(stage.scene, vrPhotoCam);
  const pixels = new Uint8Array(VR_PHOTO_W * VR_PHOTO_H * 4);
  renderer.readRenderTargetPixels(vrPhotoTarget, 0, 0, VR_PHOTO_W, VR_PHOTO_H, pixels);
  renderer.setRenderTarget(prevTarget);
  if (stage.isPresenting()) renderer.xr.enabled = wasXrEnabled;
  requireGraphics();

  // readRenderTargetPixels is bottom-up; flip into a 2D canvas.
  const c2 = document.createElement('canvas');
  c2.width = VR_PHOTO_W;
  c2.height = VR_PHOTO_H;
  const ctx = c2.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const imgData = ctx.createImageData(VR_PHOTO_W, VR_PHOTO_H);
  const rowBytes = VR_PHOTO_W * 4;
  for (let y = 0; y < VR_PHOTO_H; y++) {
    imgData.data.set(
      pixels.subarray((VR_PHOTO_H - 1 - y) * rowBytes, (VR_PHOTO_H - y) * rowBytes),
      y * rowBytes,
    );
  }
  ctx.putImageData(imgData, 0, 0);
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('vr photo image could not be loaded'));
    img.src = c2.toDataURL('image/png');
  });
  const { composeShareCardFromImage } = await import('./share');
  return composeShareCardFromImage(img, cardOptions(depicted));
}

async function deliverVrPhoto(): Promise<void> {
  try {
    const [blob, { downloadBlob }] = await Promise.all([composeVrPhotoCard(), import('./share')]);
    downloadBlob(blob, '3d-fitting-room.png');
    showToast(t('ui.saved'));
  } catch {
    showToast(t('vr.sessionError'));
  }
}

function takeVrPhoto(): void {
  // Inside the headset the render must happen inside the frame
  // callback (the loop picks the flag up); on the flat screen
  // it can go right away.
  if (stage.isPresenting()) {
    vrPhotoRequested = true;
  } else {
    void deliverVrPhoto();
  }
}

vrRig = createVrRig(stage, {
  getOutfit: () => outfit,
  applyPatch: (patch) => update({ ...outfit, ...patch }),
  getLooks: (): VrLookEntry[] => loadLooks(deviceStorage).map((l) => ({ id: l.id, name: l.name })),
  applyLook: applyStoredLook,
  saveLook: saveCurrentLookFromVr,
  takePhoto: takeVrPhoto,
  toggleDiagnostics: () => setDiagShown(!diagShown),
  diagnosticsOn: () => diagShown,
  toggleSound: () => {
    const on = uiSound.toggle();
    renderSoundButton();
    return on;
  },
  soundOn: () => uiSound.isEnabled(),
  playTap: () => uiSound.play('tap'),
  undoEdit,
  redoEdit,
  canUndo: () => editHistory.canUndo(),
  canRedo: () => editHistory.canRedo(),
});

// The "VRで入る" entry: shown only when an immersive-vr session
// is actually available; where it is not, a note says why (the
// flat experience is untouched either way). The check is the
// platform's own — no headset is assumed, none is simulated.
let vrSupport: VrSupport = 'unknown';
let xrSession: XRSession | null = null;

function renderVrButton(): void {
  const btn = document.getElementById('btn-vr') as HTMLButtonElement | null;
  const webLaunch = document.getElementById('btn-web-launch') as HTMLAnchorElement | null;
  const note = document.getElementById('vr-note') as HTMLElement | null;
  if (btn) {
    btn.hidden = vrSupport !== 'supported';
    btn.textContent = stage.isPresenting() ? t('vr.exit') : t('vr.enter');
  }
  if (webLaunch) {
    const launchUrl = shouldOfferWebLaunch(vrSupport, window.location.href);
    webLaunch.hidden = launchUrl === null;
    if (launchUrl) {
      webLaunch.href = launchUrl;
      webLaunch.textContent = t('vr.webLaunch');
    }
  }
  if (note) {
    note.hidden = vrSupport !== 'unsupported';
    if (vrSupport === 'unsupported') note.textContent = t('vr.unsupported');
  }
}

async function initVrEntry(): Promise<void> {
  let supported = false;
  if (navigator.xr) {
    try {
      supported = await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      supported = false;
    }
  }
  vrSupport = supported ? 'supported' : 'unsupported';
  renderVrButton();
}

async function onVrButton(): Promise<void> {
  if (stage.isPresenting()) {
    try {
      await xrSession?.end();
    } catch {
      // Already ended from the headset side.
    }
    return;
  }
  if (!navigator.xr || vrSupport !== 'supported') return;
  // XR pixel-ratio discipline: the session's framebuffer is
  // created from the canvas drawing buffer when the session
  // starts, so the ratio is lowered *before* the request and
  // restored when the session ends (standalone headsets render
  // per eye at frame rate; the flat screen's up-to-2x buffer is
  // fill cost the room does not need twice).
  const prevRatio = stage.renderer.getPixelRatio();
  stage.renderer.setPixelRatio(1);
  stage.resize();
  let session: XRSession | null = null;
  try {
    session = await navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor'],
    });
    xrSession = session;
    session.addEventListener('end', () => {
      xrSession = null;
      stage.renderer.setPixelRatio(prevRatio);
      stage.resize();
      renderVrButton();
    });
    await stage.renderer.xr.setSession(session);
  } catch {
    if (session) {
      try {
        await session.end();
      } catch {
        // Nothing to end.
      }
      xrSession = null;
    }
    stage.renderer.setPixelRatio(prevRatio);
    stage.resize();
    showToast(t('vr.sessionError'));
  }
  renderVrButton();
}

document.getElementById('btn-vr')!.addEventListener('click', () => {
  void onVrButton();
});
stage.renderer.xr.addEventListener('sessionstart', renderVrButton);
stage.renderer.xr.addEventListener('sessionend', renderVrButton);
void initVrEntry();

// ---- performance diagnostics (diagnostics.ts) ----
// Recording runs whenever a VR session is presenting (a handful
// of additions per frame, one log entry per window) and whenever
// the overlay is shown; the overlay itself — the board in VR,
// the box on the flat screen, the GPU timer query — only exists
// while shown. Toggle: the panel's diagnostics chip in VR, or
// `?diag` in the URL. The log never leaves the device unless the
// user copies or saves it.

function diagBudgetMs(): number {
  if (!stage.isPresenting()) return 1000 / 60;
  const rate = (xrSession as (XRSession & { frameRate?: number }) | null)?.frameRate;
  return 1000 / (rate && rate > 0 ? rate : 72);
}

function diagJson(): string {
  return diagLogJson(diag.log(), {
    savedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    gpuTimer: gpuTimer != null,
  });
}

function renderDiag(): void {
  const lines = formatDiagLines(diag.latest());
  vrRig?.setDiagLines(diagShown && stage.isPresenting() ? lines : null);
  if (!diagShown) {
    if (diagBox) diagBox.root.hidden = true;
    return;
  }
  if (!diagBox) {
    const root = document.createElement('div');
    root.id = 'diag';
    root.style.cssText =
      'position:fixed;left:8px;bottom:8px;z-index:30;background:rgba(22,19,15,.86);color:#e8e0d0;' +
      'font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;padding:8px 10px;border-radius:8px;max-width:calc(100vw - 16px)';
    const text = document.createElement('pre');
    text.style.cssText = 'margin:0 0 6px;white-space:pre-wrap';
    const button = (label: string, onClick: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'font:inherit;margin-right:6px';
      b.addEventListener('click', onClick);
      return b;
    };
    root.append(
      text,
      button('Copy log', () => void navigator.clipboard?.writeText(diagJson()).catch(() => undefined)),
      button('Save log', () => {
        void import('./share').then(({ downloadBlob }) =>
          downloadBlob(new Blob([diagJson()], { type: 'application/json' }), 'fitting-room-diagnostics.json'),
        );
      }),
      button('Clear', () => {
        diag.clear();
        renderDiag();
      }),
      button('Hide', () => setDiagShown(false)),
    );
    document.body.append(root);
    diagBox = { root, text };
  }
  diagBox.root.hidden = false;
  diagBox.text.textContent = `${lines.join('\n')}\nlog: ${diag.log().length} entries`;
}

function setDiagShown(on: boolean): void {
  diagShown = on;
  renderDiag();
}
stage.renderer.xr.addEventListener('sessionstart', renderDiag);
stage.renderer.xr.addEventListener('sessionend', renderDiag);
if (diagShown) renderDiag();

const diagFlushContext = (): { geometries: number; textures: number; programs: number; quality: number } => {
  const info = stage.renderer.info;
  return {
    geometries: info.memory.geometries,
    textures: info.memory.textures,
    programs: info.programs?.length ?? 0,
    quality: stage.xrQualityLevel(),
  };
};

const clock = new THREE.Clock();
const gazePos = new THREE.Vector3();
const graphics = graphicsRecovery(canvas, () => {
  endCharacterGesture();
  flushPendingEdits();
  vrPhotoRequested = false;
}, () => {
  gpuTimer = undefined;
  diag.restart();
  stage.restoreLighting();
});
function loop(): void {
  if (graphics.paused) return;
  // Diagnostics: renderer.info resets per render() call by default,
  // and the mirror renders the scene again inside the main render,
  // so while recording the counters are reset once per frame here
  // and read after the frame — all passes counted.
  const recording = diagShown || stage.isPresenting();
  if (recording !== diagRecording) {
    diagRecording = recording;
    stage.renderer.info.autoReset = !recording;
    diag.restart();
  }
  let frameStart = 0;
  if (recording) {
    frameStart = performance.now();
    stage.renderer.info.reset();
    if (diagShown) {
      if (gpuTimer === undefined) gpuTimer = createGpuTimer(stage.renderer.getContext());
      gpuTimer?.begin();
    }
  }
  const tSec = clock.getElapsedTime();
  // The camera's world position is the gaze target: the
  // avatar's eyes track whoever is looking at it (see avatar.ts
  // gaze) — on the flat screen that is the orbit camera, in VR
  // it is the user's head.
  stage.camera.getWorldPosition(gazePos);
  rig.tick(tSec, gazePos);
  stage.tick(tSec);
  vrRig?.update();
  stage.renderer.render(stage.scene, stage.camera);
  graphics.frameRendered();
  // Viewpoint alignment: once per session (and again after the
  // height is changed), from the median of the first headset
  // heights. In VR three.js writes the local-floor pose to the
  // camera's local position during render.
  if (viewpoint === null && stage.renderer.xr.isPresenting) {
    const y = stage.camera.position.y;
    if (Number.isFinite(y)) headsetSamples.push(y);
    if (headsetSamples.length >= VIEWPOINT_SAMPLES) {
      applyViewpoint(medianOf(headsetSamples));
      headsetSamples = [];
    }
  }
  if (recording) {
    if (gpuTimer) {
      gpuTimer.end();
      const gpuMs = gpuTimer.poll();
      if (gpuMs !== null) diag.noteGpuMs(gpuMs);
    }
    const info = stage.renderer.info.render;
    const entry = diag.frame(
      frameStart,
      performance.now() - frameStart,
      info.calls,
      info.triangles,
      diagBudgetMs(),
      diagFlushContext,
    );
    if (entry && diagShown) renderDiag();
  }
  if (vrPhotoRequested) {
    vrPhotoRequested = false;
    void deliverVrPhoto();
  }
}
stage.renderer.setAnimationLoop(loop);
stage.renderer.xr.addEventListener('sessionend', endViewpoint);

async function prepareOffline(): Promise<void> {
  try {
    if (!('serviceWorker' in navigator)) return;
    await navigator.serviceWorker.register('./sw.js');
    const { active } = await navigator.serviceWorker.ready;
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.source === active && event.data === 'offline-ready') {
        document.getElementById('offline-note')!.hidden = false;
      }
    });
    active?.postMessage('check-offline');
  } catch {
    // Offline support is optional.
  }
}

// Verification bridge: lets headless checks (and curious users in
// devtools) drive the app and confirm rendering/export really work.
interface FittingRoomBridge {
  ready: boolean;
  /** Shader/texture warm-up result (warmup.ts); null until it ran. */
  warmup: WarmupStats | null;
  getOutfit(): Outfit;
  setOutfit(partial: Partial<Outfit>): void;
  getSeed(): string;
  setSeed(seed: string): boolean;
  /** The roster of people kept on this device (a read-only
   *  snapshot for verification: who is kept, and which entry is
   *  on stage). */
  getRoster(): Roster;
  /** The on-device edit history (a read-only snapshot). */
  getLineage(): LineageEvent[];
  /** The saved looks — named clothing combinations kept on
   *  this device (a read-only snapshot for verification). */
  getLooks(): SavedLook[];
  /** The clothing worn just before the last change (the
   *  before/after compare), or null when nothing changed yet. */
  getPrevLook(): Look | null;
  cardDataURL(): Promise<string>;
  /** Export the current person + outfit as a 3D file ('glb' or
   *  'vrm'): the bytes as a base64 data URL, plus the part count
   *  and the seed the file carries in its extras (export3d.ts). */
  export3dInfo(format: 'glb' | 'vrm'): Promise<{ dataUrl: string; parts: number; bytes: number; seed: string }>;
  /** Restore the person from a share-card PNG given as a data
   *  URL — the same code path as dropping the file on the window.
   *  Resolves true when a seed was found and applied. */
  applyCardDataURL(dataUrl: string): Promise<boolean>;
  /** Move the camera to a close-up of the face at an azimuth
   *  angle (degrees, 0 = front). Verification uses it to read the
   *  eyes and gaze; it is equally handy in devtools. */
  focusFace(angleDeg?: number): void;
  /** The agent connection point (docs/LLM-CONNECT.md): the same
   *  command protocol the LLM chat uses. Input is untrusted —
   *  every command passes validateCommands, exactly as model
   *  output does. A share_card command is reported back via
   *  wantShareCard instead of triggering a download; call
   *  cardDataURL() for the image. */
  runCommands(raw: unknown): {
    applied: string[];
    rejected: Array<{ reason: string }>;
    wantShareCard: boolean;
    outfit: Outfit;
  };
  /** The command protocol description, generated from the specs. */
  commandSpec(): string;
  /** Image-generation state for verification: whether an SD
   *  endpoint is configured, the auto-built prompt for the
   *  current person and outfit, and whether a generated image is
   *  being held (with the seed it was generated from). */
  getSdState(): {
    configured: boolean;
    prompt: string;
    hasResult: boolean;
    resultSeed: string | null;
  };
  /** The share card for the held generated image, as a data
   *  URL — the same composition the "make a card" button
   *  downloads. Null when no image is held. */
  sdCardDataURL(): Promise<string | null>;
  /** Mutation state for verification: the candidate shelf
   *  currently on offer (as seeds), the previewed candidate,
   *  whether the restored-person notice is up, and the
   *  variation events in the on-device lineage (lineage.ts) —
   *  the mutation slice of the one history. */
  getMutationState(): {
    candidateSeeds: string[];
    selectedSeed: string | null;
    restoredNotice: boolean;
    history: LineageEvent[];
  };
  /** VR state for verification: whether immersive-vr reported
   *  itself supported, whether a session is presenting, the
   *  panel's pressable buttons (by action id), where the player
   *  rig stands, and the last action the panel dispatched. A
   *  real session needs a headset — what headless checks can
   *  honestly confirm is the detection, the panel and the
   *  dispatch path, not the immersion. */
  getVrState(): {
    support: string;
    presenting: boolean;
    qualityLevel: number;
    viewportScale: number;
    panelButtons: number;
    panelActionIds: string[];
    playerPosition: [number, number, number];
    playerRotationY: number;
    lastAction: string | null;
    /** The principle note currently rendered on the panel (M9),
     *  or null when the panel is not showing it. */
    panelNote: string | null;
  };
  /** Procedural sound state for verification: mute preference and
   *  whether a user gesture has unlocked WebAudio. */
  getSoundState(): { enabled: boolean; unlocked: boolean };
  /** Session-local undo/redo state and controls (editundo.ts). */
  getUndoState(): { canUndo: boolean; canRedo: boolean };
  undoEdit(): void;
  redoEdit(): void;
  /** Press a VR panel button by its action id, through the
   *  same dispatch a controller select event uses. */
  vrPress(actionId: string): boolean;
  /** The VR photo card (the dedicated-camera composition the
   *  panel's photo button downloads) as a data URL. */
  vrPhotoDataURL(): Promise<string | null>;
  /** Draw-call measurement from the stage (scene.ts): one
   *  frame with the mirror's reflection pass and without it. */
  measureStageStats(): { withMirror: number; withoutMirror: number; triangles: number; stereo: number };
  /** Poke-through measurement (avatar.ts probeLeaks): pixels, over
   *  eight turns of the figure, of body surface that lies under worn
   *  garments (left out of normal drawing) and of base layer that
   *  lies under them (drawn), seen from the current camera; and how
   *  many body triangles the mask currently leaves out. */
  measureLeaks(): { body: number; base: number; maskedTriangles: number };
  /** VR viewpoint alignment state (bodyscale.ts alignViewpoint). */
  getViewpoint(): { entered: boolean; shownHeightM: number; playerY: number; alignment: ViewpointAlignment | null };
  /** Apply the alignment for a headset height, as the first frames
   *  of a VR session do (verification without a headset). */
  simulateHeadsetHeight(headsetYM: number): ViewpointAlignment;
  endViewpoint(): void;
  /** Shadow map redraw count and current size / filter (scene.ts). */
  shadowStats(): { updates: number; mapPx: number; soft: boolean };
  /** Compiled shader programs (verifies the warm-up: stays flat while changing clothes). */
  programCount(): number;
  /** Performance diagnostics (diagnostics.ts): overlay state and the log. */
  getDiagnostics(): { shown: boolean; log: DiagEntry[] };
  setDiagnostics(on: boolean): void;
  /** Aim the flat camera at the VR panel (evidence framing;
   *  the panel is furniture beside the rack, so the default
   *  home view does not show it). */
  viewVrPanel(): void;
}
const bridge: FittingRoomBridge = {
  ready: false,
  warmup: null,
  getOutfit: () => ({ ...outfit }),
  setOutfit: (partial) => update({ ...outfit, ...partial }),
  getSeed: () => encodeSeed(outfit),
  setSeed: (seed) => {
    const decoded = decodeSeed(seed);
    return decoded !== null && openPerson(decoded, 'restore');
  },
  getRoster: () => ({
    entries: roster.entries.map((e) => ({ ...e })),
    currentId: roster.currentId,
  }),
  getLineage: () => lineageEvents.map((e) => ({ ...e })),
  getLooks: () => lookShelf.looks.map((l) => ({ ...l, look: { ...l.look } })),
  getPrevLook: () => (prevLook ? { ...prevLook } : null),
  runCommands: (raw) => {
    const list = Array.isArray(raw)
      ? raw
      : typeof raw === 'object' && raw !== null && Array.isArray((raw as { commands?: unknown }).commands)
        ? (raw as { commands: unknown[] }).commands
        : raw;
    const validation = validateCommands(list);
    const exec = executeCommands(validation.commands, outfit);
    recordCommandBlends(validation.commands, exec.outfit);
    recordCommandMutations(exec);
    if (validation.commands.some((c) => c.type !== 'get_state')) update(exec.outfit);
    return {
      applied: exec.applied,
      rejected: validation.rejected.map((r) => ({ reason: r.reason })),
      wantShareCard: exec.wantShareCard,
      outfit: { ...outfit },
    };
  },
  commandSpec: () => describeCommandProtocol(),
  export3dInfo: async (format) => {
    const { bytes, parts, seed } = await export3dFile(format);
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return {
      dataUrl: `data:model/gltf-binary;base64,${btoa(bin)}`,
      parts,
      bytes: bytes.length,
      seed,
    };
  },
  getMutationState: () => ({
    candidateSeeds: mutationCands
      ? mutationCands.list.map((c) => encodeSeed(candidateOutfit(c)))
      : [],
    selectedSeed: personPreview?.kind === 'mutation' ? encodeSeed(personPreview.person) : null,
    restoredNotice,
    history: lineageEvents.filter((e) => e.kind === 'mutate'),
  }),
  getSdState: () => ({
    configured: Boolean(sdSettings.endpoint),
    prompt: imagingMod ? imagingMod.buildImagePrompt(outfitOnStage(), { extra: sdExtra }).prompt : '',
    hasResult: sdResult !== null,
    resultSeed: sdResult?.seed ?? null,
  }),
  sdCardDataURL: async () => {
    const blob = await composeSdCard();
    if (!blob) return null;
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  },
  cardDataURL: async () => {
    const { blob } = await composeFlatPhoto();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  },
  applyCardDataURL: async (dataUrl) => {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return false;
    try {
      const bin = atob(dataUrl.slice(comma + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const person = await readCard(bytes);
      return person !== null && openPerson(person, 'receive');
    } catch {
      return false;
    }
  },
  focusFace: (angleDeg = 0) => {
    const p = new THREE.Vector3();
    rig.head.getWorldPosition(p);
    const r = 0.62;
    const a = (angleDeg * Math.PI) / 180;
    stage.camera.position.set(p.x + Math.sin(a) * r, p.y + 0.01, p.z + Math.cos(a) * r);
    stage.controls.target.copy(p);
    stage.controls.update();
  },
  getVrState: () => ({
    support: vrSupport,
    presenting: stage.isPresenting(),
    qualityLevel: stage.xrQualityLevel(),
    viewportScale: stage.xrViewportScale(),
    panelButtons: vrRig ? vrRig.panel.targets.length : 0,
    panelActionIds: vrRig
      ? vrRig.panel.targets.map((o) => String(o.userData.actionId ?? ''))
      : [],
    playerPosition: [
      stage.player.position.x,
      stage.player.position.y,
      stage.player.position.z,
    ] as [number, number, number],
    playerRotationY: stage.player.rotation.y,
    lastAction: vrRig?.lastAction ? vrActionId(vrRig.lastAction) : null,
    panelNote: vrRig ? vrRig.panel.noteText : null,
  }),
  getSoundState: () => ({ enabled: uiSound.isEnabled(), unlocked: uiSound.isUnlocked() }),
  getUndoState: () => ({ canUndo: editHistory.canUndo(), canRedo: editHistory.canRedo() }),
  undoEdit,
  redoEdit,
  vrPress: (actionId) => (vrRig ? vrRig.press(actionId) : false),
  vrPhotoDataURL: async () => {
    const blob = await composeVrPhotoCard();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  },
  measureStageStats: () => stage.measureDrawCalls(),
  measureLeaks: () => {
    const { renderer, camera } = stage;
    const gl = renderer.getContext();
    const px = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    const yaw = rig.root.rotation.y;
    const out = { body: 0, base: 0, maskedTriangles: rig.maskedTriangles() };
    rig.probeLeaks(true);
    for (let i = 0; i < 8; i++) {
      rig.root.rotation.y = yaw + (i * Math.PI) / 4;
      renderer.render(rig.root, camera);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, px);
      for (let p = 0; p < px.length; p += 4) {
        // Magenta is flat; cyan fades across a base-layer triangle
        // that is only partly under a garment, so half counts.
        if (px[p] > 250 && px[p + 1] < 5 && px[p + 2] > 250) out.body++;
        else if (px[p] < 5 && px[p + 1] > 127 && px[p + 2] > 127) out.base++;
      }
    }
    rig.probeLeaks(false);
    rig.root.rotation.y = yaw;
    renderer.render(stage.scene, camera);
    return out;
  },
  getViewpoint: () => ({ entered: heightEntered, shownHeightM: sessionHeight ?? outfitOnStage().character.height, playerY: stage.player.position.y, alignment: viewpoint }),
  simulateHeadsetHeight: (y) => applyViewpoint(y),
  endViewpoint: () => {
    endViewpoint();
    stage.player.position.y = 0;
  },
  shadowStats: () => stage.shadowStats(),
  programCount: () => stage.renderer.info.programs?.length ?? 0,
  getDiagnostics: () => ({ shown: diagShown, log: [...diag.log()] }),
  setDiagnostics: (on) => setDiagShown(on),
  viewVrPanel: () => {
    if (vrRig) vrRig.panel.group.visible = true;
    stage.camera.position.set(0.55, 1.6, 1.85);
    stage.controls.target.set(-1.35, 1.25, -0.45);
    stage.controls.update();
  },
};
(window as unknown as { __fittingRoom: FittingRoomBridge }).__fittingRoom = bridge;
// Ready once the mannequin asset is on stage (avatar.ts loads it).
stage.watchShadowCasters(rig.root);
// ...and the wardrobe is warm (warmup.ts): every garment and
// accessory has its shader programs compiled and its textures
// uploaded behind the loading screen, so the first change of
// clothes does not hitch. A failed warm-up never blocks entry.
async function startRoom(ready: Promise<void>): Promise<void> {
  try {
    await ready;
  } catch (error) {
    console.warn('Figure load failed', error);
    const other = rig.figure() === 'a' ? 'b' : 'a';
    loading.fail('ui.figureError', {
      label: t('ui.tryFigure').replace('{figure}', t(other === 'a' ? 'calib.figureA' : 'calib.figureB')),
      run: () => {
        loading.begin();
        void startRoom(rig.setBody(other, calibration.legRatio));
      },
    });
    return;
  }
  try {
    try {
      const garments: THREE.Object3D[] = [];
      rig.root.traverse((obj) => {
        if (!(obj instanceof THREE.SkinnedMesh)) return;
        if (obj.name.startsWith('G_') || obj.parent?.name.startsWith('G_')) garments.push(obj);
      });
      const extras = buildWarmupItems(rig);
      // Pumps stand on heel posts: plain (unskinned) meshes in the
      // shoe's material, which is a program variant of its own.
      const shoe = garments.find((g) => g.name === 'G_shoesLow' || g.parent?.name === 'G_shoesLow');
      if (shoe) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.005, 0.02, 6), (shoe as THREE.Mesh).material);
        post.castShadow = true;
        extras.add(post);
      }
      bridge.warmup = await warmUpScene(stage.renderer, stage.scene, stage.camera, {
        reveal: garments,
        extras,
        extrasParent: rig.root,
      });
    } catch (err) {
      console.warn('warm-up skipped', err);
    }
    // Visibility was restored to what it was before the warm-up;
    // re-apply in case the outfit changed meanwhile.
    applyOutfit(rig, outfit);
    // The warm frames drew the shadow map from partial scenes.
    stage.invalidateShadows();
    renderOptions();
    bridge.ready = true;
    loading.finish();
    // Don't compete with startup for bandwidth while caching the other figure.
    if (import.meta.env.PROD) void prepareOffline();
    if (sharedPerson && !sharedRoster) showToast(t('ui.rosterFull'), 5000);
  } catch (error) {
    console.warn('Stage setup failed', error);
    loading.fail('ui.graphicsError');
  }
}
void startRoom(rig.ready);

// ---- Body Scale Calibration dialog (optional, from the character tab) ----
// Every field is optional; an empty height keeps the current one.
// Nothing leaves the device (bodyscale.ts storage).
function openCalibrationDialog(): void {
  const overlay = el('div', 'calib-overlay');
  const box = el('div', 'calib-dialog');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', t('calib.title'));
  const form = document.createElement('form');
  const hInput = el('input', 'calib-height') as HTMLInputElement;
  hInput.type = 'number';
  hInput.min = String(Math.round(HEIGHT_MIN * 100));
  hInput.max = String(Math.round(HEIGHT_MAX * 100));
  hInput.step = '1';
  hInput.value = String(Math.round(calibration.heightM * 100));
  hInput.setAttribute('aria-label', t('calib.height'));
  let leg = calibration.legRatio;
  const legRow = el('div', 'calib-row');
  const legChips = LEG_RATIOS.map((l) => {
    const c = chip(t(`calib.leg.${l}`), l === leg, () => {
      leg = l;
      legChips.forEach((b, i) => b.setAttribute('aria-pressed', String(LEG_RATIOS[i] === l)));
    });
    return c;
  });
  legRow.append(...legChips);
  const ws = el('input', 'slider') as HTMLInputElement;
  ws.type = 'range';
  ws.min = String(WORLD_SCALE_MIN);
  ws.max = String(WORLD_SCALE_MAX);
  ws.step = '0.01';
  ws.value = String(calibration.worldScale);
  ws.setAttribute('aria-label', t('calib.worldScale'));
  const ok = el('button', 'chip primary', t('calib.ok')) as HTMLButtonElement;
  ok.type = 'submit';
  const cancel = el('button', 'chip', t('calib.cancel')) as HTMLButtonElement;
  cancel.type = 'button';
  cancel.addEventListener('click', () => overlay.remove());
  const actions = el('div', 'calib-row');
  actions.append(ok, cancel);
  const hRow = el('label', 'calib-row');
  hRow.append(el('span', 'slider-label', t('calib.height')), hInput, el('span', 'slider-val', 'cm'));
  form.append(
    el('h2', 'calib-title', t('calib.title')),
    el('p', 'calib-intro', t('calib.intro')),
    hRow,
    el('span', 'group-label', t('calib.leg')),
    legRow,
    el('span', 'group-label', t('calib.worldScale')),
    ws,
    el('p', 'calib-hint', t('calib.worldScaleHint')),
    actions,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!hInput.reportValidity()) return;
    const h = hInput.value.trim() === '' ? calibration.heightM : Number(hInput.value) / 100;
    setCalibration({ heightM: h, legRatio: leg, worldScale: Number(ws.value) });
    patchCharacter({ height: h });
    void changeBody(rig.figure());
    overlay.remove();
  });
  box.append(form);
  overlay.append(box);
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') overlay.remove();
  });
  document.body.append(overlay);
  hInput.focus();
}
