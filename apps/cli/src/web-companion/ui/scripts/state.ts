export const WEB_COMPANION_SCRIPT_STATE = `(() => {
  'use strict';

  // Extract token from URL fragment and immediately scrub it from the address bar.
  let bearerToken = '';
  const rawHash = window.location.hash || '';
  if (rawHash.length > 1) {
    const hashParams = new URLSearchParams(rawHash.slice(1));
    const fragmentToken = hashParams.get('token');
    if (fragmentToken) bearerToken = fragmentToken.trim();
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {}
  }

  const MAX_UPLOAD_IMAGE_BYTES = 2 * 1024 * 1024;
  const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

  const els = {
    workspace: document.getElementById('workspace-label'),
    modelBadge: document.getElementById('model-badge'),
    modeSelect: document.getElementById('mode-select'),
    sandbox: document.getElementById('sandbox-badge'),
    connDot: document.getElementById('conn-dot'),
    connText: document.getElementById('conn-text'),
    cancelBtn: document.getElementById('cancel-btn'),
    logoutBtn: document.getElementById('logout-btn'),
    newSessionBtn: document.getElementById('new-session-btn'),
    sessionList: document.getElementById('session-list'),
    modelSelect: document.getElementById('model-select'),
    effortRow: document.getElementById('effort-row'),
    effortSelect: document.getElementById('effort-select'),
    fastModeBtn: document.getElementById('fast-mode-btn'),
    compactBtn: document.getElementById('compact-btn'),
    authBanner: document.getElementById('auth-banner'),
    folderTrustBanner: document.getElementById('folder-trust-banner'),
    trustFolderSession: document.getElementById('trust-folder-session'),
    trustFolderAlways: document.getElementById('trust-folder-always'),
    tokenInput: document.getElementById('token-input'),
    tokenApplyBtn: document.getElementById('token-apply-btn'),
    messages: document.getElementById('messages'),
    attachmentBar: document.getElementById('attachment-bar'),
    imageFileInput: document.getElementById('image-file-input'),
    voiceBtn: document.getElementById('voice-btn'),
    attachBtn: document.getElementById('attach-btn'),
    promptInput: document.getElementById('prompt-input'),
    sendBtn: document.getElementById('send-btn'),
    usageLabel: document.getElementById('usage-label'),
    tabActions: document.getElementById('tab-actions'),
    tabPlan: document.getElementById('tab-plan'),
    tabTasks: document.getElementById('tab-tasks'),
    tabDiff: document.getElementById('tab-diff'),
    panelActions: document.getElementById('panel-actions'),
    panelPlan: document.getElementById('panel-plan'),
    panelTasks: document.getElementById('panel-tasks'),
    panelDiff: document.getElementById('panel-diff'),
    actionCount: document.getElementById('action-count'),
    mobileActionCount: document.getElementById('mobile-action-count'),
    actionsList: document.getElementById('actions-list'),
    planContent: document.getElementById('plan-content'),
    tasksCount: document.getElementById('tasks-count'),
    tasksSummary: document.getElementById('tasks-summary'),
    tasksContent: document.getElementById('tasks-content'),
    refreshTasksBtn: document.getElementById('refresh-tasks-btn'),
    diffBaseSelect: document.getElementById('diff-base-select'),
    diffSummary: document.getElementById('diff-summary'),
    diffContent: document.getElementById('diff-content'),
    refreshDiffBtn: document.getElementById('refresh-diff-btn'),
    paneSessions: document.getElementById('pane-sessions'),
    paneChat: document.getElementById('pane-chat'),
    paneInspector: document.getElementById('pane-inspector'),
    mobileNavSessions: document.getElementById('mobile-nav-sessions'),
    mobileNavChat: document.getElementById('mobile-nav-chat'),
    mobileNavInspector: document.getElementById('mobile-nav-inspector'),
  };

  const state = {
    needsFolderTrust: false,
    trustPending: false,
    authenticated: false,
    sessionId: null,
    busy: false,
    fastMode: false,
    fastModeSupported: false,
    sessions: [],
    models: [],
    activeModelId: null,
    reasoningEffort: null,
    attachments: [],
    pendingPermissions: new Map(),
    pendingQuestions: new Map(),
    pendingPlanApproval: null,
    plan: null,
    planProposal: null,
    backgroundTasks: [],
    subagents: [],
    inFlightPermissions: new Set(),
    inFlightQuestions: new Set(),
    inFlightPlanApproval: false,
    seenClientMessageIds: new Set(),
    streamBubble: null,
    currentTextEl: null,
    currentTextRaw: '',
    currentReasoningPre: null,
    currentReasoningDetails: null,
    toolCards: new Map(),
    sseAbort: null,
    reconnectTimer: null,
    reconnectAttempt: 0,
    hasConnectedOnce: false,
    lastEventId: null,
    countdownTimer: null,
    activeTab: 'actions',
    voiceTranscribing: false,
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function makeClientId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function setConnectionState(kind, label) {
    els.connDot.className = 'dot ' + kind;
    els.connText.textContent = label;
  }

  function showAuthBanner(show) {
    els.authBanner.classList.toggle('visible', show);
    els.folderTrustBanner.classList.toggle('visible', state.authenticated && state.needsFolderTrust);
    els.logoutBtn.classList.toggle('hidden', !state.authenticated);
  }

  function syncActionButtons() {
    const disabled = state.busy || !state.authenticated;
    els.cancelBtn.disabled = !state.busy || !state.authenticated;
    els.sendBtn.disabled = disabled;
    els.newSessionBtn.disabled = disabled;
    els.attachBtn.disabled = disabled;
    if (els.voiceBtn && !state.voiceTranscribing) els.voiceBtn.disabled = !state.authenticated;
    els.modeSelect.disabled = !state.authenticated;
    els.folderTrustBanner.classList.toggle('visible', state.authenticated && state.needsFolderTrust);
    els.trustFolderSession.disabled = disabled || state.trustPending;
    els.trustFolderAlways.disabled = disabled || state.trustPending;
    els.modelSelect.disabled = disabled || !state.models.length;
    els.effortSelect.disabled = disabled || els.effortSelect.options.length <= 1;
    els.fastModeBtn.disabled = disabled || !state.fastModeSupported;
    els.compactBtn.disabled = disabled || !state.sessionId;
    els.logoutBtn.classList.toggle('hidden', !state.authenticated);
  }

  function selectMobileView(view) {
    els.paneSessions.classList.toggle('mobile-active', view === 'sessions');
    els.paneChat.classList.toggle('mobile-active', view === 'chat');
    els.paneInspector.classList.toggle('mobile-active', view === 'inspector');
    els.mobileNavSessions.classList.toggle('active', view === 'sessions');
    els.mobileNavChat.classList.toggle('active', view === 'chat');
    els.mobileNavInspector.classList.toggle('active', view === 'inspector');
  }

  function selectTab(name) {
    state.activeTab = name;
    els.tabActions.classList.toggle('active', name === 'actions');
    els.tabPlan.classList.toggle('active', name === 'plan');
    els.tabTasks.classList.toggle('active', name === 'tasks');
    els.tabDiff.classList.toggle('active', name === 'diff');
    els.panelActions.classList.toggle('active', name === 'actions');
    els.panelPlan.classList.toggle('active', name === 'plan');
    els.panelTasks.classList.toggle('active', name === 'tasks');
    els.panelDiff.classList.toggle('active', name === 'diff');
    if (name === 'diff') void loadDiff();
    if (name === 'tasks') void loadTasks();
  }`;
