'use strict';

/* ==========================================================================
   1. STATE
   ========================================================================== */
const USERS_STORAGE_KEY = 'bunk_budget_battle_users_v1';
const SESSION_STORAGE_KEY = 'bunk_budget_battle_session_v1';
const USER_DATA_PREFIX = 'bunk_budget_battle_data_v1_';
const DEFAULT_REQUIRED_PCT = 75;
const MAX_CLASSES_VALUE = 9999;

const state = {
  currentUser: null, // { normalized: string, displayName: string }
  authMode: 'login', // 'login' | 'signup'
  subjects: [],
  requiredPct: DEFAULT_REQUIRED_PCT,
  sortBy: 'risk',
  editingId: null,
  newlyAddedId: null,
  lastActionEffect: null, // { id, type: 'attended' | 'bunked' }
  whatIfInputs: {} // { [subjectId]: number }
};

/* ==========================================================================
   2. STORAGE & AUTH HELPERS
   ========================================================================== */
function getUserDataKey(normalizedUsername) {
  return USER_DATA_PREFIX + normalizedUsername;
}

function loadUsersMap() {
  try {
    const raw = localStorage.getItem(USERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('Could not load users from localStorage:', err);
    return {};
  }
}

function saveUsersMap(users) {
  try {
    localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
    return true;
  } catch (err) {
    console.warn('Could not save users to localStorage:', err);
    return false;
  }
}

function saveSessionUsername(normalizedUsername) {
  try {
    if (normalizedUsername) {
      localStorage.setItem(SESSION_STORAGE_KEY, normalizedUsername);
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch (err) {
    console.warn('Could not update session in localStorage:', err);
  }
}

function loadSessionUsername() {
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY) || '';
  } catch (err) {
    console.warn('Could not read session from localStorage:', err);
    return '';
  }
}

function fallbackSaltedHash(input) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'fb_' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

async function hashPassword(password, salt) {
  const material = `${salt}:${password}`;
  try {
    if (window.crypto && window.crypto.subtle && typeof TextEncoder !== 'undefined') {
      const bytes = new TextEncoder().encode(material);
      const digest = await window.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch (err) {
    // Fall back to deterministic JS hash if Web Crypto is restricted
  }
  return fallbackSaltedHash(material);
}

function saveStateToStorage() {
  if (!state.currentUser) return;
  try {
    const payload = {
      subjects: state.subjects,
      requiredPct: state.requiredPct,
      sortBy: state.sortBy
    };
    localStorage.setItem(getUserDataKey(state.currentUser.normalized), JSON.stringify(payload));
  } catch (err) {
    // Graceful fallback if localStorage is unavailable or full
    console.warn('Could not save to localStorage:', err);
  }
}

function loadStateFromStorage() {
  if (!state.currentUser) return false;
  try {
    const raw = localStorage.getItem(getUserDataKey(state.currentUser.normalized));
    if (!raw) return false;
    const parsed = JSON.parse(raw);

    state.requiredPct = DEFAULT_REQUIRED_PCT;
    state.sortBy = 'risk';
    state.subjects = [];

    if (typeof parsed.requiredPct === 'number' && parsed.requiredPct >= 50 && parsed.requiredPct <= 100) {
      state.requiredPct = Math.round(parsed.requiredPct);
    }
    if (['risk', 'safest', 'name'].includes(parsed.sortBy)) {
      state.sortBy = parsed.sortBy;
    }
    if (Array.isArray(parsed.subjects)) {
      state.subjects = parsed.subjects
        .filter((item) =>
          item &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          Number.isInteger(item.attended) &&
          Number.isInteger(item.total) &&
          item.attended >= 0 &&
          item.total >= 1 &&
          item.attended <= item.total &&
          item.total <= MAX_CLASSES_VALUE
        )
        .map((item) => ({
          id: item.id,
          name: item.name.slice(0, 30),
          attended: item.attended,
          total: item.total
        }));
    }
    return true;
  } catch (err) {
    console.warn('Could not load from localStorage:', err);
    return false;
  }
}

/* ==========================================================================
   3. MATHS FUNCTIONS (Pure functions)
   ========================================================================== */
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function calculatePercentage(attended, total) {
  if (total <= 0) return 0;
  return (attended / total) * 100;
}

function calculateSafeBunks(attended, total, requiredFraction) {
  if (requiredFraction >= 1) {
    return 0;
  }
  return Math.max(0, Math.floor(attended / requiredFraction - total + 1e-9));
}

function calculateClassesNeeded(attended, total, requiredFraction) {
  const percentage = calculatePercentage(attended, total);
  if (percentage + 1e-9 >= requiredFraction * 100) {
    return 0;
  }
  if (requiredFraction >= 1) {
    return Infinity;
  }
  return Math.max(0, Math.ceil((requiredFraction * total - attended) / (1 - requiredFraction) - 1e-9));
}

function calculateWhatIfPercentage(attended, total, extraBunks) {
  const newTotal = total + extraBunks;
  if (newTotal <= 0) return 0;
  return (attended / newTotal) * 100;
}

/* ==========================================================================
   4. TIER LOGIC
   ========================================================================== */
const TIERS = [
  { key: 'legend', label: 'LEGEND', emoji: '👑', className: 'tier-legend', rank: 0 },
  { key: 'safe', label: 'SAFE', emoji: '😎', className: 'tier-safe', rank: 1 },
  { key: 'comfortable', label: 'COMFORTABLE', emoji: '🙂', className: 'tier-comfortable', rank: 2 },
  { key: 'thin-ice', label: 'THIN ICE', emoji: '😬', className: 'tier-thin-ice', rank: 3 },
  { key: 'danger', label: 'DANGER ZONE', emoji: '⚠️', className: 'tier-danger', rank: 4 },
  { key: 'critical', label: 'CRITICAL CONDITION', emoji: '🚨', className: 'tier-critical', rank: 5 },
  { key: 'flatlined', label: 'FLATLINED', emoji: '💀', className: 'tier-flatlined', rank: 6 }
];

function getTier(percentage, requiredPct) {
  const diff = Math.round((percentage - requiredPct) * 1e6) / 1e6;
  if (diff >= 15) return TIERS[0];
  if (diff >= 8) return TIERS[1];
  if (diff >= 3) return TIERS[2];
  if (diff >= 0) return TIERS[3];
  if (diff >= -5) return TIERS[4];
  if (diff >= -15) return TIERS[5];
  return TIERS[6];
}

/* ==========================================================================
   5. MESSAGES (3 per tier, 21 total)
   ========================================================================== */
const TIER_MESSAGES = {
  legend: [
    '{subject} is a fortress. Bunk with pride.',
    '{subject} has legendary buffer. You could skip class in your sleep.',
    '{subject} is practically a flex at this point. Enjoy the extra sleep.'
  ],
  safe: [
    '{subject} is looking cozy. Your alarm can hit snooze once or twice.',
    '{subject} is cruising comfortably. Keep that chill energy.',
    '{subject} is well padded. Future you says thanks.'
  ],
  comfortable: [
    '{subject} is in a comfy spot. Just do not get overconfident.',
    '{subject} has breathing room. Spend your bunks wisely.',
    '{subject} is steady and healthy. Keep showing up now and then.'
  ],
  'thin-ice': [
    '{subject} is on thin ice. One more bunk and it cracks.',
    '{subject} is walking a tightrope. Put the snooze button down.',
    '{subject} has zero wiggle room left. Show up or suffer.'
  ],
  danger: [
    '{subject} is entering dangerous territory. Time to pack your bag.',
    '{subject} is slipping fast. Cancel your next nap plan.',
    '{subject} needs a comeback tour starting next lecture.'
  ],
  critical: [
    "{subject}: critical condition. Please attend a class before it's too late.",
    '{subject} is on life support. Only attendance can save it now.',
    '{subject} sirens are blaring. Front row seat, starting today.'
  ],
  flatlined: [
    '{subject} has flatlined. Hold a small funeral for your attendance.',
    '{subject} is officially in the abyss. Send prayers and extra notes.',
    '{subject} has left the chat. Time for a miracle streak.'
  ]
};

function pickTierMessage(tierKey, subjectName) {
  const pool = TIER_MESSAGES[tierKey] || TIER_MESSAGES.safe;
  const template = pool[Math.floor(Math.random() * pool.length)];
  return template.replace('{subject}', subjectName);
}

/* ==========================================================================
   6. DOM REFERENCES & HELPERS
   ========================================================================== */
const els = {
  authView: document.getElementById('auth-view'),
  dashboardView: document.getElementById('dashboard-view'),
  tabLogin: document.getElementById('tab-login'),
  tabSignup: document.getElementById('tab-signup'),
  authForm: document.getElementById('auth-form'),
  authUsernameInput: document.getElementById('auth-username'),
  authPasswordInput: document.getElementById('auth-password'),
  authConfirmInput: document.getElementById('auth-confirm-password'),
  confirmPasswordGroup: document.getElementById('confirm-password-group'),
  togglePasswordBtn: document.getElementById('toggle-password-btn'),
  authSubmitBtn: document.getElementById('auth-submit-btn'),
  authUsernameError: document.getElementById('auth-username-error'),
  authPasswordError: document.getElementById('auth-password-error'),
  authConfirmError: document.getElementById('auth-confirm-error'),
  authGeneralError: document.getElementById('auth-general-error'),
  currentUsernameDisplay: document.getElementById('current-username-display'),
  logoutBtn: document.getElementById('logout-btn'),

  screenFlash: document.getElementById('screen-flash'),
  toastContainer: document.getElementById('toast-container'),
  requiredPctInput: document.getElementById('required-pct-input'),
  requiredPctError: document.getElementById('required-pct-error'),

  survivalScore: document.getElementById('survival-score'),
  overallAttendance: document.getElementById('overall-attendance'),
  overallTotals: document.getElementById('overall-totals'),
  countSafe: document.getElementById('count-safe'),
  countDanger: document.getElementById('count-danger'),
  countCritical: document.getElementById('count-critical'),
  overallHeadline: document.getElementById('overall-headline'),
  shareBtn: document.getElementById('share-btn'),

  subjectForm: document.getElementById('subject-form'),
  subjectNameInput: document.getElementById('subject-name'),
  classesAttendedInput: document.getElementById('classes-attended'),
  classesTotalInput: document.getElementById('classes-total'),
  nameHint: document.getElementById('name-hint'),
  nameError: document.getElementById('name-error'),
  attendedError: document.getElementById('attended-error'),
  totalError: document.getElementById('total-error'),

  loadDemoBtn: document.getElementById('load-demo-btn'),
  clearAllBtn: document.getElementById('clear-all-btn'),
  clearConfirmBar: document.getElementById('clear-confirm-bar'),
  confirmClearYes: document.getElementById('confirm-clear-yes'),
  confirmClearNo: document.getElementById('confirm-clear-no'),
  sortSelect: document.getElementById('sort-select'),

  emptyState: document.getElementById('empty-state'),
  emptyAddBtn: document.getElementById('empty-add-btn'),
  emptyDemoBtn: document.getElementById('empty-demo-btn'),
  subjectsGrid: document.getElementById('subjects-grid'),

  shareModal: document.getElementById('share-modal'),
  closeModalBtn: document.getElementById('close-modal-btn'),
  shareScoreNum: document.getElementById('share-score-num'),
  shareOverallPct: document.getElementById('share-overall-pct'),
  shareRiskSubject: document.getElementById('share-risk-subject'),
  shareRiskMsg: document.getElementById('share-risk-msg'),
  copyShareBtn: document.getElementById('copy-share-btn'),
  copyFeedback: document.getElementById('copy-feedback')
};

function generateId() {
  return 'sub_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function computeSubjectMetrics(subject) {
  const requiredFraction = state.requiredPct / 100;
  const percentage = calculatePercentage(subject.attended, subject.total);
  const safeBunks = calculateSafeBunks(subject.attended, subject.total, requiredFraction);
  const classesNeeded = calculateClassesNeeded(subject.attended, subject.total, requiredFraction);
  const tier = getTier(percentage, state.requiredPct);
  const diff = percentage - state.requiredPct;
  return { percentage, safeBunks, classesNeeded, tier, diff };
}

function getSortedSubjects() {
  const list = state.subjects.map((subject) => ({
    subject,
    metrics: computeSubjectMetrics(subject)
  }));

  if (state.sortBy === 'safest') {
    list.sort((a, b) => b.metrics.diff - a.metrics.diff || a.subject.name.localeCompare(b.subject.name));
  } else if (state.sortBy === 'name') {
    list.sort((a, b) => a.subject.name.localeCompare(b.subject.name));
  } else {
    // Most at risk first
    list.sort((a, b) => a.metrics.diff - b.metrics.diff || a.subject.name.localeCompare(b.subject.name));
  }

  return list;
}

function getOverallSummary() {
  const totalSubjects = state.subjects.length;
  if (totalSubjects === 0) {
    return {
      totalAttended: 0,
      totalClasses: 0,
      overallPct: 0,
      survivalScore: 0,
      safeCount: 0,
      dangerCount: 0,
      criticalCount: 0,
      headline: 'Add subjects to start tracking your survival odds.',
      mostAtRisk: null
    };
  }

  let totalAttended = 0;
  let totalClasses = 0;
  let healthSum = 0;
  let safeCount = 0;
  let dangerCount = 0;
  let criticalCount = 0;
  let mostAtRisk = null;

  state.subjects.forEach((subject) => {
    const metrics = computeSubjectMetrics(subject);
    totalAttended += subject.attended;
    totalClasses += subject.total;
    healthSum += clamp(metrics.percentage, 0, 100);

    if (metrics.tier.rank <= 3) {
      safeCount += 1;
    } else if (metrics.tier.rank === 4) {
      dangerCount += 1;
    } else {
      criticalCount += 1;
    }

    if (!mostAtRisk || metrics.diff < mostAtRisk.metrics.diff) {
      mostAtRisk = { subject, metrics };
    }
  });

  const overallPct = calculatePercentage(totalAttended, totalClasses);
  const survivalScore = Math.round(healthSum / totalSubjects);

  let headline;
  if (criticalCount > 0) {
    headline = `${criticalCount} ${criticalCount === 1 ? 'subject' : 'subjects'} in critical condition. Time to become a good student.`;
  } else if (dangerCount > 0) {
    headline = `${dangerCount} ${dangerCount === 1 ? 'subject is' : 'subjects are'} in the danger zone. Protect your streak!`;
  } else if (safeCount === totalSubjects && overallPct >= state.requiredPct + 10) {
    headline = 'All subjects safe and thriving. Your bunk budget is looking stacked.';
  } else {
    headline = 'Holding the line! Keep an eye on subjects sitting near the edge.';
  }

  return {
    totalAttended,
    totalClasses,
    overallPct,
    survivalScore,
    safeCount,
    dangerCount,
    criticalCount,
    headline,
    mostAtRisk
  };
}

/* ==========================================================================
   7. ANIMATIONS & WOW MOMENT EFFECTS
   ========================================================================== */
function animateCountUp(element, targetValue, durationMs, formatter) {
  if (prefersReducedMotion()) {
    element.textContent = formatter(targetValue);
    return;
  }

  const startTime = performance.now();
  function tick(now) {
    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / durationMs);
    // Ease out cubic
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = targetValue * eased;
    element.textContent = formatter(current);
    if (progress < 1) {
      requestAnimationFrame(tick);
    } else {
      element.textContent = formatter(targetValue);
    }
  }
  element.textContent = formatter(0);
  requestAnimationFrame(tick);
}

function triggerScreenRedFlash() {
  if (prefersReducedMotion()) return;
  els.screenFlash.classList.remove('active');
  // Force reflow so repeating the animation works reliably
  void els.screenFlash.offsetWidth;
  els.screenFlash.classList.add('active');
}

function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');

  const text = document.createElement('span');
  text.textContent = message;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'icon-btn';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => {
    toast.remove();
  });

  toast.appendChild(text);
  toast.appendChild(closeBtn);
  els.toastContainer.appendChild(toast);

  setTimeout(() => {
    if (toast.isConnected) {
      toast.remove();
    }
  }, 5000);
}

/* ==========================================================================
   8. RENDERING
   ========================================================================== */
function renderOverallPanel(summary) {
  els.survivalScore.textContent = String(summary.survivalScore);
  els.overallAttendance.textContent = `${summary.overallPct.toFixed(1)}%`;
  els.overallTotals.textContent = `${summary.totalAttended} / ${summary.totalClasses} classes`;
  els.countSafe.textContent = String(summary.safeCount);
  els.countDanger.textContent = String(summary.dangerCount);
  els.countCritical.textContent = String(summary.criticalCount);
  els.overallHeadline.textContent = summary.headline;
  els.shareBtn.disabled = state.subjects.length === 0;
}

function updateWhatIfDisplay(subject, metrics, whatIfValue, resultEl) {
  const x = Number.isInteger(whatIfValue) && whatIfValue >= 0 ? whatIfValue : 0;
  const predictedPct = calculateWhatIfPercentage(subject.attended, subject.total, x);
  const predictedTier = getTier(predictedPct, state.requiredPct);

  resultEl.textContent = '';
  resultEl.className = 'whatif-result';

  if (x > 0 && predictedTier.rank > metrics.tier.rank) {
    resultEl.classList.add('whatif-warning');
    resultEl.textContent = `Predicted: ${predictedPct.toFixed(1)}% — That bunk would drop you to ${predictedTier.label}.`;
  } else {
    resultEl.textContent = `Predicted: ${predictedPct.toFixed(1)}% (${predictedTier.emoji} ${predictedTier.label}).`;
  }
}

function buildSubjectCard(entry, previousFillPct) {
  const { subject, metrics } = entry;
  const isNew = state.newlyAddedId === subject.id;
  const isEditing = state.editingId === subject.id;
  const clampedPct = clamp(metrics.percentage, 0, 100);

  const card = document.createElement('article');
  card.className = `subject-card ${metrics.tier.className}`;
  card.dataset.id = subject.id;

  if (isNew) {
    card.classList.add('card-entering');
  } else if (metrics.tier.key === 'flatlined' && !isEditing) {
    card.classList.add('card-shake-once');
  } else if (metrics.tier.rank >= 4) {
    card.classList.add('card-at-risk');
  }

  if (state.lastActionEffect && state.lastActionEffect.id === subject.id) {
    card.classList.add(
      state.lastActionEffect.type === 'attended' ? 'flash-attended' : 'flash-bunked'
    );
  }

  // Header
  const header = document.createElement('div');
  header.className = 'card-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'card-title-wrap';

  const emoji = document.createElement('span');
  emoji.className = 'card-emoji';
  emoji.setAttribute('aria-hidden', 'true');
  emoji.textContent = metrics.tier.emoji;

  const title = document.createElement('h3');
  title.className = 'card-title';
  title.textContent = subject.name;

  titleWrap.appendChild(emoji);
  titleWrap.appendChild(title);

  const badge = document.createElement('span');
  badge.className = 'tier-badge';
  badge.textContent = metrics.tier.label;

  header.appendChild(titleWrap);
  header.appendChild(badge);
  card.appendChild(header);

  // Metrics row
  const metricsRow = document.createElement('div');
  metricsRow.className = 'card-metrics';

  const pctEl = document.createElement('span');
  pctEl.className = 'card-percentage';
  pctEl.textContent = `${metrics.percentage.toFixed(1)}%`;

  const fractionEl = document.createElement('span');
  fractionEl.className = 'card-fraction';
  fractionEl.textContent = `Attended ${subject.attended} / ${subject.total} classes`;

  metricsRow.appendChild(pctEl);
  metricsRow.appendChild(fractionEl);
  card.appendChild(metricsRow);

  // Health Bar with Required % Marker
  const barWrapper = document.createElement('div');
  barWrapper.className = 'health-bar-wrapper';

  const barTrack = document.createElement('div');
  barTrack.className = 'health-bar-track';
  barTrack.setAttribute('role', 'progressbar');
  barTrack.setAttribute('aria-label', `${subject.name} attendance health`);
  barTrack.setAttribute('aria-valuemin', '0');
  barTrack.setAttribute('aria-valuemax', '100');
  barTrack.setAttribute('aria-valuenow', metrics.percentage.toFixed(1));

  const barFill = document.createElement('div');
  barFill.className = 'health-bar-fill';
  const startWidth = isNew ? 0 : (previousFillPct !== undefined ? previousFillPct : clampedPct);
  barFill.style.width = `${startWidth}%`;
  barFill.dataset.targetWidth = String(clampedPct);

  const marker = document.createElement('div');
  marker.className = 'target-marker';
  marker.style.left = `${clamp(state.requiredPct, 0, 100)}%`;

  const markerLabel = document.createElement('span');
  markerLabel.className = 'target-marker-label';
  markerLabel.textContent = `${state.requiredPct}%`;
  marker.appendChild(markerLabel);

  barTrack.appendChild(barFill);
  barTrack.appendChild(marker);
  barWrapper.appendChild(barTrack);
  card.appendChild(barWrapper);

  // Animate health bar fill & percentage count-up
  if (isNew) {
    animateCountUp(pctEl, metrics.percentage, 800, (v) => `${v.toFixed(1)}%`);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        barFill.style.width = `${clampedPct}%`;
      });
    });
  } else if (previousFillPct !== undefined && previousFillPct !== clampedPct) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        barFill.style.width = `${clampedPct}%`;
      });
    });
  } else {
    barFill.style.width = `${clampedPct}%`;
  }

  // Highlighted Bunk / Recovery Box
  const budgetBox = document.createElement('div');
  budgetBox.className = 'budget-box';
  if (metrics.safeBunks > 0) {
    budgetBox.classList.add('budget-safe');
    budgetBox.textContent = `You can bunk ${metrics.safeBunks} more ${metrics.safeBunks === 1 ? 'class' : 'classes'} safely`;
  } else if (metrics.percentage + 1e-9 >= state.requiredPct) {
    budgetBox.classList.add('budget-edge');
    budgetBox.textContent = 'Zero bunks left. Do not even think about it.';
  } else if (metrics.classesNeeded === Infinity) {
    budgetBox.classList.add('budget-recover');
    budgetBox.textContent = 'Impossible to recover at 100% required.';
  } else {
    budgetBox.classList.add('budget-recover');
    budgetBox.textContent = `Attend the next ${metrics.classesNeeded} ${metrics.classesNeeded === 1 ? 'class' : 'classes'} in a row to recover`;
  }
  card.appendChild(budgetBox);

  // Funny status message
  const msgEl = document.createElement('p');
  msgEl.className = 'card-message';
  msgEl.textContent = pickTierMessage(metrics.tier.key, subject.name);
  card.appendChild(msgEl);

  // Inline Edit Mode OR Action Buttons
  if (isEditing) {
    const editForm = buildInlineEditForm(subject);
    card.appendChild(editForm);
  } else {
    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const attendBtn = document.createElement('button');
    attendBtn.type = 'button';
    attendBtn.className = 'btn btn-sm btn-attended';
    attendBtn.textContent = '+ Attended';
    attendBtn.addEventListener('click', () => handleQuickUpdate(subject.id, 'attended'));

    const bunkBtn = document.createElement('button');
    bunkBtn.type = 'button';
    bunkBtn.className = 'btn btn-sm btn-bunked';
    bunkBtn.textContent = '+ Bunked';
    bunkBtn.addEventListener('click', () => handleQuickUpdate(subject.id, 'bunked'));

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-sm btn-secondary';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => {
      state.editingId = subject.id;
      render();
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-sm btn-danger-outline';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', () => handleDeleteSubject(subject.id));

    actions.appendChild(attendBtn);
    actions.appendChild(bunkBtn);
    actions.appendChild(editBtn);
    actions.appendChild(deleteBtn);
    card.appendChild(actions);
  }

  // "What If" Simulator
  const whatIfBox = document.createElement('div');
  whatIfBox.className = 'whatif-box';

  const whatIfRow = document.createElement('div');
  whatIfRow.className = 'whatif-row';

  const whatIfInputId = `whatif-${subject.id}`;
  const labelBefore = document.createElement('label');
  labelBefore.setAttribute('for', whatIfInputId);
  labelBefore.textContent = 'If I bunk the next';

  const whatIfInput = document.createElement('input');
  whatIfInput.id = whatIfInputId;
  whatIfInput.type = 'number';
  whatIfInput.className = 'whatif-input';
  whatIfInput.min = '0';
  whatIfInput.max = '999';
  whatIfInput.step = '1';
  whatIfInput.inputMode = 'numeric';
  const savedWhatIf = state.whatIfInputs[subject.id] !== undefined ? state.whatIfInputs[subject.id] : 1;
  whatIfInput.value = String(savedWhatIf);

  const labelAfter = document.createElement('span');
  labelAfter.textContent = 'classes:';

  const whatIfResult = document.createElement('p');
  whatIfResult.className = 'whatif-result';

  whatIfInput.addEventListener('input', () => {
    const parsed = parseInt(whatIfInput.value, 10);
    const val = Number.isNaN(parsed) || parsed < 0 ? 0 : Math.min(999, parsed);
    state.whatIfInputs[subject.id] = val;
    updateWhatIfDisplay(subject, metrics, val, whatIfResult);
  });

  whatIfRow.appendChild(labelBefore);
  whatIfRow.appendChild(whatIfInput);
  whatIfRow.appendChild(labelAfter);
  whatIfBox.appendChild(whatIfRow);
  whatIfBox.appendChild(whatIfResult);
  updateWhatIfDisplay(subject, metrics, savedWhatIf, whatIfResult);
  card.appendChild(whatIfBox);

  return card;
}

function buildInlineEditForm(subject) {
  const form = document.createElement('form');
  form.className = 'edit-form';
  form.noValidate = true;

  const nameField = document.createElement('div');
  nameField.className = 'edit-field';
  const nameLabel = document.createElement('label');
  const nameId = `edit-name-${subject.id}`;
  nameLabel.setAttribute('for', nameId);
  nameLabel.textContent = 'Subject Name';
  const nameInput = document.createElement('input');
  nameInput.id = nameId;
  nameInput.type = 'text';
  nameInput.maxLength = 30;
  nameInput.value = subject.name;
  nameField.appendChild(nameLabel);
  nameField.appendChild(nameInput);

  const row = document.createElement('div');
  row.className = 'edit-row';

  const attField = document.createElement('div');
  attField.className = 'edit-field';
  const attLabel = document.createElement('label');
  const attId = `edit-att-${subject.id}`;
  attLabel.setAttribute('for', attId);
  attLabel.textContent = 'Attended';
  const attInput = document.createElement('input');
  attInput.id = attId;
  attInput.type = 'number';
  attInput.min = '0';
  attInput.max = String(MAX_CLASSES_VALUE);
  attInput.step = '1';
  attInput.value = String(subject.attended);
  attField.appendChild(attLabel);
  attField.appendChild(attInput);

  const totField = document.createElement('div');
  totField.className = 'edit-field';
  const totLabel = document.createElement('label');
  const totId = `edit-tot-${subject.id}`;
  totLabel.setAttribute('for', totId);
  totLabel.textContent = 'Total Held';
  const totInput = document.createElement('input');
  totInput.id = totId;
  totInput.type = 'number';
  totInput.min = '1';
  totInput.max = String(MAX_CLASSES_VALUE);
  totInput.step = '1';
  totInput.value = String(subject.total);
  totField.appendChild(totLabel);
  totField.appendChild(totInput);

  row.appendChild(attField);
  row.appendChild(totField);

  const errorEl = document.createElement('p');
  errorEl.className = 'field-error';
  errorEl.setAttribute('role', 'alert');

  const actions = document.createElement('div');
  actions.className = 'edit-actions';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-sm btn-primary';
  saveBtn.textContent = 'Save';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-sm btn-secondary';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => {
    state.editingId = null;
    render();
  });

  actions.appendChild(saveBtn);
  actions.appendChild(cancelBtn);

  form.appendChild(nameField);
  form.appendChild(row);
  form.appendChild(errorEl);
  form.appendChild(actions);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const validation = validateSubjectInputs(
      nameInput.value,
      attInput.value,
      totInput.value,
      attInput.validity.badInput,
      totInput.validity.badInput
    );
    if (!validation.valid) {
      errorEl.textContent =
        validation.errors.name || validation.errors.attended || validation.errors.total;
      return;
    }

    const idx = state.subjects.findIndex((s) => s.id === subject.id);
    if (idx !== -1) {
      state.subjects[idx] = {
        ...state.subjects[idx],
        name: validation.values.name,
        attended: validation.values.attended,
        total: validation.values.total
      };
    }
    state.editingId = null;
    saveStateToStorage();
    render();
  });

  return form;
}

function render() {
  // Capture previous card positions & bar widths for smooth transitions
  const prevRects = new Map();
  const prevBarWidths = new Map();
  Array.from(els.subjectsGrid.children).forEach((cardEl) => {
    const id = cardEl.dataset.id;
    if (!id) return;
    prevRects.set(id, cardEl.getBoundingClientRect());
    const fillEl = cardEl.querySelector('.health-bar-fill');
    if (fillEl && fillEl.dataset.targetWidth !== undefined) {
      prevBarWidths.set(id, parseFloat(fillEl.dataset.targetWidth));
    }
  });

  // Sync control inputs with state
  if (document.activeElement !== els.requiredPctInput) {
    els.requiredPctInput.value = String(state.requiredPct);
  }
  els.sortSelect.value = state.sortBy;

  const summary = getOverallSummary();
  renderOverallPanel(summary);

  const hasSubjects = state.subjects.length > 0;
  els.emptyState.classList.toggle('hidden', hasSubjects);
  els.clearAllBtn.disabled = !hasSubjects;
  if (!hasSubjects) {
    els.clearConfirmBar.classList.add('hidden');
  }

  // Rebuild grid from state
  els.subjectsGrid.textContent = '';
  const sorted = getSortedSubjects();
  sorted.forEach((entry) => {
    const prevFill = prevBarWidths.get(entry.subject.id);
    const card = buildSubjectCard(entry, prevFill);
    els.subjectsGrid.appendChild(card);
  });

  // FLIP animation when cards change order
  if (!prefersReducedMotion() && prevRects.size > 0) {
    Array.from(els.subjectsGrid.children).forEach((cardEl) => {
      const id = cardEl.dataset.id;
      const oldRect = prevRects.get(id);
      if (!oldRect || id === state.newlyAddedId) return;
      const newRect = cardEl.getBoundingClientRect();
      const dx = oldRect.left - newRect.left;
      const dy = oldRect.top - newRect.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        cardEl.style.transition = 'none';
        cardEl.style.transform = `translate(${dx}px, ${dy}px)`;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            cardEl.style.transition = 'transform 350ms cubic-bezier(0.22, 1, 0.36, 1)';
            cardEl.style.transform = '';
          });
        });
      }
    });
  }

  // Clear one-shot animation flags after render
  state.newlyAddedId = null;
  state.lastActionEffect = null;
}

/* ==========================================================================
   9. VALIDATION & EVENT HANDLERS
   ========================================================================== */
function parseStrictInteger(raw) {
  const trimmed = String(raw).trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  if (!/^-?\d+$/.test(trimmed)) return { ok: false, reason: 'not_integer' };
  return { ok: true, value: parseInt(trimmed, 10) };
}

function validateSubjectInputs(nameRaw, attendedRaw, totalRaw, attendedBadInput, totalBadInput) {
  const errors = { name: '', attended: '', total: '' };
  const name = String(nameRaw).trim();

  if (!name) {
    errors.name = 'Please enter a subject name.';
  } else if (name.length > 30) {
    errors.name = 'Subject name must be 30 characters or fewer.';
  }

  let attendedVal = null;
  if (attendedBadInput) {
    errors.attended = 'Enter whole numbers only (no decimals).';
  } else {
    const parsedAtt = parseStrictInteger(attendedRaw);
    if (!parsedAtt.ok) {
      errors.attended =
        parsedAtt.reason === 'empty'
          ? 'Enter classes attended.'
          : 'Enter whole numbers only (no decimals).';
    } else if (parsedAtt.value < 0) {
      errors.attended = 'Classes attended cannot be negative.';
    } else if (parsedAtt.value > MAX_CLASSES_VALUE) {
      errors.attended = `Maximum allowed value is ${MAX_CLASSES_VALUE}.`;
    } else {
      attendedVal = parsedAtt.value;
    }
  }

  let totalVal = null;
  if (totalBadInput) {
    errors.total = 'Enter whole numbers only (no decimals).';
  } else {
    const parsedTot = parseStrictInteger(totalRaw);
    if (!parsedTot.ok) {
      errors.total =
        parsedTot.reason === 'empty'
          ? 'Enter total classes held.'
          : 'Enter whole numbers only (no decimals).';
    } else if (parsedTot.value < 1) {
      errors.total = 'Total classes held must be at least 1.';
    } else if (parsedTot.value > MAX_CLASSES_VALUE) {
      errors.total = `Maximum allowed value is ${MAX_CLASSES_VALUE}.`;
    } else {
      totalVal = parsedTot.value;
    }
  }

  if (attendedVal !== null && totalVal !== null && attendedVal > totalVal) {
    errors.attended = "You can't attend more classes than were held. Nice try.";
  }

  const valid = !errors.name && !errors.attended && !errors.total;
  return {
    valid,
    errors,
    values: valid ? { name, attended: attendedVal, total: totalVal } : null
  };
}

function showFormErrors(errors) {
  els.nameError.textContent = errors.name;
  els.attendedError.textContent = errors.attended;
  els.totalError.textContent = errors.total;

  els.subjectNameInput.classList.toggle('input-invalid', Boolean(errors.name));
  els.classesAttendedInput.classList.toggle('input-invalid', Boolean(errors.attended));
  els.classesTotalInput.classList.toggle('input-invalid', Boolean(errors.total));
}

function updateDuplicateNameHint() {
  const candidate = els.subjectNameInput.value.trim().toLowerCase();
  if (!candidate) {
    els.nameHint.textContent = '';
    return;
  }
  const exists = state.subjects.some((s) => s.name.trim().toLowerCase() === candidate);
  els.nameHint.textContent = exists ? 'You already have a subject with this name.' : '';
}

function handleAddSubject(event) {
  event.preventDefault();

  const validation = validateSubjectInputs(
    els.subjectNameInput.value,
    els.classesAttendedInput.value,
    els.classesTotalInput.value,
    els.classesAttendedInput.validity.badInput,
    els.classesTotalInput.validity.badInput
  );

  showFormErrors(validation.errors);
  if (!validation.valid) return;

  const newSubject = {
    id: generateId(),
    name: validation.values.name,
    attended: validation.values.attended,
    total: validation.values.total
  };

  state.subjects.push(newSubject);
  state.newlyAddedId = newSubject.id;
  saveStateToStorage();

  const metrics = computeSubjectMetrics(newSubject);
  if (metrics.tier.key === 'critical' || metrics.tier.key === 'flatlined') {
    triggerScreenRedFlash();
    showToast(`${metrics.tier.emoji} ${pickTierMessage(metrics.tier.key, newSubject.name)}`);
  }

  els.subjectForm.reset();
  els.nameHint.textContent = '';
  showFormErrors({ name: '', attended: '', total: '' });
  render();
}

function handleQuickUpdate(subjectId, actionType) {
  const subject = state.subjects.find((s) => s.id === subjectId);
  if (!subject) return;

  if (subject.total >= MAX_CLASSES_VALUE) {
    showToast(`⚠️ ${subject.name} reached the ${MAX_CLASSES_VALUE} class limit.`);
    return;
  }

  if (actionType === 'attended') {
    subject.attended += 1;
    subject.total += 1;
  } else {
    subject.total += 1;
  }

  state.lastActionEffect = { id: subjectId, type: actionType };
  saveStateToStorage();
  render();
}

function handleDeleteSubject(subjectId) {
  state.subjects = state.subjects.filter((s) => s.id !== subjectId);
  delete state.whatIfInputs[subjectId];
  if (state.editingId === subjectId) {
    state.editingId = null;
  }
  saveStateToStorage();
  render();
}

function createDemoSubjects() {
  return [
    { id: generateId(), name: 'Maths', attended: 12, total: 20 },
    { id: generateId(), name: 'Data Structures', attended: 18, total: 20 },
    { id: generateId(), name: 'Physics', attended: 15, total: 20 },
    { id: generateId(), name: 'Digital Electronics', attended: 16, total: 22 },
    { id: generateId(), name: 'English', attended: 38, total: 40 }
  ];
}

function handleLoadDemoData() {
  state.subjects = createDemoSubjects();
  state.editingId = null;
  state.whatIfInputs = {};
  els.clearConfirmBar.classList.add('hidden');
  saveStateToStorage();
  updateDuplicateNameHint();
  render();
}

function handleRequiredPctChange() {
  const raw = els.requiredPctInput.value;
  if (els.requiredPctInput.validity.badInput) {
    els.requiredPctError.textContent = 'Enter a whole number between 50 and 100.';
    els.requiredPctInput.classList.add('input-invalid');
    return;
  }
  const parsed = parseStrictInteger(raw);
  if (!parsed.ok || parsed.value < 50 || parsed.value > 100) {
    els.requiredPctError.textContent = 'Required % must be a whole number from 50 to 100.';
    els.requiredPctInput.classList.add('input-invalid');
    return;
  }

  els.requiredPctError.textContent = '';
  els.requiredPctInput.classList.remove('input-invalid');
  state.requiredPct = parsed.value;
  saveStateToStorage();
  render();
}

function openShareModal() {
  const summary = getOverallSummary();
  if (!summary.mostAtRisk) return;

  els.shareScoreNum.textContent = String(summary.survivalScore);
  els.shareOverallPct.textContent = `Overall Attendance: ${summary.overallPct.toFixed(1)}% (Target: ${state.requiredPct}%)`;
  els.shareRiskSubject.textContent = `${summary.mostAtRisk.metrics.tier.emoji} ${summary.mostAtRisk.subject.name} (${summary.mostAtRisk.metrics.percentage.toFixed(1)}%)`;
  els.shareRiskMsg.textContent = pickTierMessage(
    summary.mostAtRisk.metrics.tier.key,
    summary.mostAtRisk.subject.name
  );
  els.copyFeedback.textContent = '';

  els.shareModal.classList.remove('hidden');
  els.closeModalBtn.focus();
}

function closeShareModal() {
  els.shareModal.classList.add('hidden');
  els.shareBtn.focus();
}

function copyShareSummary() {
  const summaryText =
    `🛡️ Bunk Budget Battle Report\n` +
    `Survival Score: ${els.shareScoreNum.textContent}/100\n` +
    `${els.shareOverallPct.textContent}\n` +
    `Most At-Risk: ${els.shareRiskSubject.textContent}\n` +
    `"${els.shareRiskMsg.textContent}"\n` +
    `Made with Bunk Budget Battle`;

  const onCopied = () => {
    els.copyFeedback.textContent = 'Copied to clipboard!';
  };

  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(summaryText).then(onCopied).catch(() => {
      fallbackCopyText(summaryText, onCopied);
    });
  } else {
    fallbackCopyText(summaryText, onCopied);
  }
}

function fallbackCopyText(text, onSuccess) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
    onSuccess();
  } catch (err) {
    els.copyFeedback.textContent = 'Copy failed. Select and copy manually.';
  }
  textarea.remove();
}

function setAuthErrors(errors) {
  els.authUsernameError.textContent = errors.username || '';
  els.authPasswordError.textContent = errors.password || '';
  els.authConfirmError.textContent = errors.confirm || '';
  els.authGeneralError.textContent = errors.general || '';

  els.authUsernameInput.classList.toggle('input-invalid', Boolean(errors.username));
  els.authPasswordInput.classList.toggle('input-invalid', Boolean(errors.password));
  els.authConfirmInput.classList.toggle('input-invalid', Boolean(errors.confirm));
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isSignup = mode === 'signup';

  els.tabLogin.classList.toggle('active', !isSignup);
  els.tabLogin.setAttribute('aria-selected', String(!isSignup));
  els.tabSignup.classList.toggle('active', isSignup);
  els.tabSignup.setAttribute('aria-selected', String(isSignup));

  els.confirmPasswordGroup.classList.toggle('hidden', !isSignup);
  els.authPasswordInput.setAttribute('autocomplete', isSignup ? 'new-password' : 'current-password');
  els.authSubmitBtn.textContent = isSignup ? '⚔️ Create Account' : '🔑 Log In';
  setAuthErrors({});
}

function updateViewVisibility() {
  const isLoggedIn = Boolean(state.currentUser);
  els.authView.classList.toggle('hidden', isLoggedIn);
  els.dashboardView.classList.toggle('hidden', !isLoggedIn);
  if (isLoggedIn) {
    els.currentUsernameDisplay.textContent = state.currentUser.displayName;
  }
}

function enterLoggedInSession(userRecord) {
  state.currentUser = {
    normalized: userRecord.normalized,
    displayName: userRecord.displayName
  };
  state.editingId = null;
  state.newlyAddedId = null;
  state.lastActionEffect = null;
  state.whatIfInputs = {};
  state.requiredPct = DEFAULT_REQUIRED_PCT;
  state.sortBy = 'risk';
  state.subjects = [];

  saveSessionUsername(userRecord.normalized);
  const hasSavedData = loadStateFromStorage();
  if (!hasSavedData) {
    state.subjects = createDemoSubjects();
    saveStateToStorage();
  }

  els.authForm.reset();
  els.authPasswordInput.type = 'password';
  els.authConfirmInput.type = 'password';
  els.togglePasswordBtn.setAttribute('aria-pressed', 'false');
  els.togglePasswordBtn.setAttribute('aria-label', 'Show password');
  setAuthErrors({});
  updateViewVisibility();
  render();
}

function handleLogout() {
  saveSessionUsername('');
  state.currentUser = null;
  state.subjects = [];
  state.editingId = null;
  state.newlyAddedId = null;
  state.lastActionEffect = null;
  state.whatIfInputs = {};
  state.requiredPct = DEFAULT_REQUIRED_PCT;
  state.sortBy = 'risk';
  els.clearConfirmBar.classList.add('hidden');
  els.shareModal.classList.add('hidden');
  els.authForm.reset();
  els.authPasswordInput.type = 'password';
  els.authConfirmInput.type = 'password';
  els.togglePasswordBtn.setAttribute('aria-pressed', 'false');
  els.togglePasswordBtn.setAttribute('aria-label', 'Show password');
  setAuthMode('login');
  updateViewVisibility();
  els.authUsernameInput.focus();
}

async function handleAuthSubmit(event) {
  event.preventDefault();

  const rawUsername = els.authUsernameInput.value.trim();
  const normalized = rawUsername.toLowerCase();
  const password = els.authPasswordInput.value;
  const confirmPassword = els.authConfirmInput.value;

  const errors = {};
  if (!rawUsername) {
    errors.username = 'Please enter a username.';
  } else if (!/^[a-zA-Z0-9_-]{3,24}$/.test(rawUsername)) {
    errors.username = 'Use 3-24 characters (letters, numbers, _ or -).';
  }

  if (!password) {
    errors.password = 'Please enter a password.';
  } else if (password.length < 4) {
    errors.password = 'Password must be at least 4 characters.';
  }

  if (state.authMode === 'signup' && password && confirmPassword !== password) {
    errors.confirm = 'Passwords do not match.';
  }

  if (errors.username || errors.password || errors.confirm) {
    setAuthErrors(errors);
    return;
  }

  els.authSubmitBtn.disabled = true;
  try {
    const users = loadUsersMap();

    if (state.authMode === 'signup') {
      if (users[normalized]) {
        setAuthErrors({ username: 'That username is already taken. Try logging in instead.' });
        return;
      }

      const salt = generateId();
      const passwordHash = await hashPassword(password, salt);
      const newUser = {
        normalized,
        displayName: rawUsername,
        salt,
        passwordHash
      };
      users[normalized] = newUser;
      saveUsersMap(users);
      enterLoggedInSession(newUser);
      showToast(`🛡️ Welcome, ${newUser.displayName}! Your survival board is ready.`);
    } else {
      const existing = users[normalized];
      if (!existing) {
        setAuthErrors({
          general: 'Invalid username or password. New here? Switch to Create Account.'
        });
        return;
      }

      const attemptHash = await hashPassword(password, existing.salt);
      if (attemptHash !== existing.passwordHash) {
        setAuthErrors({
          general: 'Invalid username or password. Please check your password and try again.'
        });
        return;
      }

      enterLoggedInSession(existing);
    }
  } finally {
    els.authSubmitBtn.disabled = false;
  }
}

function bindEvents() {
  els.tabLogin.addEventListener('click', () => setAuthMode('login'));
  els.tabSignup.addEventListener('click', () => setAuthMode('signup'));
  els.authForm.addEventListener('submit', handleAuthSubmit);
  els.logoutBtn.addEventListener('click', handleLogout);

  els.togglePasswordBtn.addEventListener('click', () => {
    const showing = els.authPasswordInput.type === 'text';
    const nextType = showing ? 'password' : 'text';
    els.authPasswordInput.type = nextType;
    els.authConfirmInput.type = nextType;
    els.togglePasswordBtn.setAttribute('aria-pressed', String(!showing));
    els.togglePasswordBtn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  });

  els.authUsernameInput.addEventListener('input', () => {
    if (els.authUsernameError.textContent || els.authGeneralError.textContent) {
      setAuthErrors({ password: els.authPasswordError.textContent, confirm: els.authConfirmError.textContent });
    }
  });
  els.authPasswordInput.addEventListener('input', () => {
    if (els.authPasswordError.textContent || els.authGeneralError.textContent) {
      setAuthErrors({ username: els.authUsernameError.textContent, confirm: els.authConfirmError.textContent });
    }
  });
  els.authConfirmInput.addEventListener('input', () => {
    if (els.authConfirmError.textContent) {
      setAuthErrors({
        username: els.authUsernameError.textContent,
        password: els.authPasswordError.textContent,
        general: els.authGeneralError.textContent
      });
    }
  });

  els.subjectForm.addEventListener('submit', handleAddSubject);

  els.subjectNameInput.addEventListener('input', () => {
    updateDuplicateNameHint();
    if (els.nameError.textContent) {
      els.nameError.textContent = '';
      els.subjectNameInput.classList.remove('input-invalid');
    }
  });

  els.classesAttendedInput.addEventListener('input', () => {
    if (els.attendedError.textContent) {
      els.attendedError.textContent = '';
      els.classesAttendedInput.classList.remove('input-invalid');
    }
  });

  els.classesTotalInput.addEventListener('input', () => {
    if (els.totalError.textContent) {
      els.totalError.textContent = '';
      els.classesTotalInput.classList.remove('input-invalid');
    }
  });

  els.requiredPctInput.addEventListener('input', handleRequiredPctChange);

  els.loadDemoBtn.addEventListener('click', handleLoadDemoData);
  els.emptyDemoBtn.addEventListener('click', handleLoadDemoData);
  els.emptyAddBtn.addEventListener('click', () => {
    if (typeof els.subjectNameInput.scrollIntoView === 'function') {
      els.subjectNameInput.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center'
      });
    }
    els.subjectNameInput.focus();
  });

  els.clearAllBtn.addEventListener('click', () => {
    if (state.subjects.length === 0) return;
    els.clearConfirmBar.classList.remove('hidden');
  });

  els.confirmClearNo.addEventListener('click', () => {
    els.clearConfirmBar.classList.add('hidden');
  });

  els.confirmClearYes.addEventListener('click', () => {
    state.subjects = [];
    state.editingId = null;
    state.whatIfInputs = {};
    els.clearConfirmBar.classList.add('hidden');
    saveStateToStorage();
    updateDuplicateNameHint();
    render();
  });

  els.sortSelect.addEventListener('change', () => {
    state.sortBy = els.sortSelect.value;
    saveStateToStorage();
    render();
  });

  els.shareBtn.addEventListener('click', openShareModal);
  els.closeModalBtn.addEventListener('click', closeShareModal);
  els.copyShareBtn.addEventListener('click', copyShareSummary);

  els.shareModal.addEventListener('click', (e) => {
    if (e.target === els.shareModal) {
      closeShareModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.shareModal.classList.contains('hidden')) {
      closeShareModal();
    }
  });
}

/* ==========================================================================
   10. TESTS
   ========================================================================== */
function runTests() {
  const cases = [
    { name: 'A=18, T=20, R=0.75', A: 18, T: 20, R: 0.75, pct: '90.0', safeBunks: 4, classesNeeded: 0 },
    { name: 'A=15, T=20, R=0.75', A: 15, T: 20, R: 0.75, pct: '75.0', safeBunks: 0, classesNeeded: 0 },
    { name: 'A=12, T=20, R=0.75', A: 12, T: 20, R: 0.75, pct: '60.0', safeBunks: 0, classesNeeded: 12 },
    { name: 'A=30, T=40, R=0.75', A: 30, T: 40, R: 0.75, pct: '75.0', safeBunks: 0, classesNeeded: 0 },
    { name: 'A=0, T=10, R=0.75', A: 0, T: 10, R: 0.75, pct: '0.0', safeBunks: 0, classesNeeded: 30 },
    { name: 'A=19, T=20, R=1.00 (guard)', A: 19, T: 20, R: 1, pct: '95.0', safeBunks: 0, classesNeeded: Infinity }
  ];

  let allPassed = true;
  cases.forEach((tc) => {
    const pct = calculatePercentage(tc.A, tc.T).toFixed(1);
    const safeBunks = calculateSafeBunks(tc.A, tc.T, tc.R);
    const classesNeeded = calculateClassesNeeded(tc.A, tc.T, tc.R);
    const passed = pct === tc.pct && safeBunks === tc.safeBunks && classesNeeded === tc.classesNeeded;

    if (!passed) allPassed = false;
    console.log(
      `[${passed ? 'PASS' : 'FAIL'}] ${tc.name} -> ${pct}%, safeBunks=${safeBunks}, classesNeeded=${classesNeeded}`
    );
  });

  return allPassed;
}

/* ==========================================================================
   11. INIT
   ========================================================================== */
function init() {
  runTests();
  bindEvents();
  setAuthMode('login');

  const activeUsername = loadSessionUsername();
  const users = loadUsersMap();
  if (activeUsername && users[activeUsername]) {
    enterLoggedInSession(users[activeUsername]);
  } else {
    updateViewVisibility();
  }
}

init();
