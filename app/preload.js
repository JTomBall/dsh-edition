/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 声明：未获原作者明确授权，仅供小范围测试交流，请勿商用或二次分发。
 *       原作者如有异议，请通过仓库 issue 联系，将立即停止分发并配合处理。
 *
 * 素材：Live2D「大肥鱼」角色模型、贴图、原角色形象版权归角色原作者
 *       （神宫凉子 / 霓虹猫_NeonNeko 等），详见《素材来源与授权说明.md》。
 *       第三方组件（Electron / Live2D Cubism / PixiJS / ws 等）各自受其许可证约束。
 * =========================================================================== */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  saveShot: (d) => ipcRenderer.invoke('pet:save-shot', d),
  setIgnore: (v) => ipcRenderer.send('pet:ignore', !!v),
  setFocusable: (v) => ipcRenderer.send('pet:set-focusable', !!v),
  dragStart: (x, y) => ipcRenderer.send('pet:dragStart', x, y),
  dragMove: (x, y) => ipcRenderer.send('pet:dragMove', x, y),
  dragEnd: () => ipcRenderer.send('pet:dragEnd'),
  quit: () => ipcRenderer.send('pet:quit'),
  appInfo: () => ipcRenderer.invoke('pet:app-info'),
  dshStatus: () => ipcRenderer.invoke('pet:dsh-status'),
  dshSetup: () => ipcRenderer.invoke('pet:dsh-setup'),
  onDshSetupEvent: (cb) => {
    const handler = (_e, data) => { cb(data); };
    ipcRenderer.on('pet:dsh-setup-event', handler);
    return () => { ipcRenderer.removeListener('pet:dsh-setup-event', handler); };
  },
  updateStatus: () => ipcRenderer.invoke('pet:update-status'),
  checkForUpdates: () => ipcRenderer.invoke('pet:update-check', { manual: true }),
  installUpdate: () => ipcRenderer.invoke('pet:update-install'),
  agentStatus: () => ipcRenderer.invoke('pet:agent-status'),
  fanList: () => ipcRenderer.invoke('pet:fan-list'),
  fanSet: (payload) => ipcRenderer.invoke('pet:fan-set', payload),
  getRender: () => ipcRenderer.invoke('pet:get-render'),
  setRender: (patch) => ipcRenderer.invoke('pet:set-render', patch),
  getCalendarConfig: () => ipcRenderer.invoke('pet:get-calendar-config'),
  setCalendarConfig: (patch) => ipcRenderer.invoke('pet:set-calendar-config', patch),
  getIcsIcon: () => ipcRenderer.invoke('pet:ics-icon'),
  onRenderChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('pet:render-changed', listener);
    return () => ipcRenderer.removeListener('pet:render-changed', listener);
  },
  agentSubscribe: () => ipcRenderer.invoke('pet:agent-subscribe'),
  agentSend: (payload) => ipcRenderer.invoke('pet:agent-send', payload),
  agentCancel: (payload) => ipcRenderer.invoke('pet:agent-cancel', payload),
  agentSessions: (payload) => ipcRenderer.invoke('pet:agent-sessions', payload),
  updateInfo: () => ipcRenderer.invoke('pet:update-info'),
  updateCheck: (payload) => ipcRenderer.invoke('pet:update-check', payload),
  updateInstall: () => ipcRenderer.invoke('pet:update-install'),
  openReleasePage: () => ipcRenderer.invoke('pet:open-release-page'),
  onUpdateEvent: (cb) => {
    const handler = (_e, data) => { cb(data); };
    ipcRenderer.on('pet:update-event', handler);
    return () => { ipcRenderer.removeListener('pet:update-event', handler); };
  },
  emotionDashboard: () => ipcRenderer.invoke('pet:emotion-dashboard'),
  getProactive: () => ipcRenderer.invoke('pet:get-proactive'),
  setProactive: (patch) => ipcRenderer.invoke('pet:set-proactive', patch),
  getScreen: () => ipcRenderer.invoke('pet:get-screen'),
  setScreen: (enabled) => ipcRenderer.invoke('pet:set-screen', !!enabled),
  agentBind: (payload) => ipcRenderer.invoke('pet:agent-bind', payload),
  agentUnbind: (payload) => ipcRenderer.invoke('pet:agent-unbind', payload),
  onAgentEvent: (cb) => {
    const handler = (_e, d) => { cb(d); };
    ipcRenderer.on('pet:agent-event', handler);
    return () => { ipcRenderer.removeListener('pet:agent-event', handler); };
  },
  onScreenLook: (cb) => {
    const handler = (_e, d) => { cb(d); };
    ipcRenderer.on('pet:screen-look', handler);
    return () => { ipcRenderer.removeListener('pet:screen-look', handler); };
  },
  onCursor: (cb) => ipcRenderer.on('pet:cursor', (_e, d) => cb(d)),
  moveStageTo: (dir) => ipcRenderer.send('pet:move-stage-to', dir),
  setModelPos: (x, y) => ipcRenderer.send('pet:set-model-pos', x, y),
  getModelPos: () => ipcRenderer.invoke('pet:get-model-pos'),
  getForm: () => ipcRenderer.invoke('pet:get-form'),
  setForm: (form) => ipcRenderer.send('pet:set-form', form),
  onFormChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, form) => callback(form);
    ipcRenderer.on('pet:form-changed', listener);
    return () => ipcRenderer.removeListener('pet:form-changed', listener);
  },
  getDragEnabled: () => ipcRenderer.invoke('pet:get-drag'),
  setDragEnabled: (enabled) => ipcRenderer.send('pet:set-drag', !!enabled),
  getModelSize: () => ipcRenderer.invoke('pet:get-model-size'),
  setModelSize: (size) => ipcRenderer.send('pet:set-model-size', size),
  getAutoStart: () => ipcRenderer.invoke('pet:get-auto-start'),
  setAutoStart: (enabled) => ipcRenderer.invoke('pet:set-auto-start', !!enabled),
  getWindowLayer: () => ipcRenderer.invoke('pet:get-window-layer'),
  getActivity: () => ipcRenderer.invoke('pet:get-activity'),
  hwmon: () => ipcRenderer.invoke('pet:hwmon'),
  hwConfigGet: () => ipcRenderer.invoke('pet:hw-config-get'),
  hwConfigSet: (patch) => ipcRenderer.invoke('pet:hw-config-set', patch),
  hwConfigReset: () => ipcRenderer.invoke('pet:hw-config-reset'),
  today: (options) => ipcRenderer.invoke('pet:today', options),
  todayAuto: (enabled) => ipcRenderer.invoke('pet:today-auto', enabled),
  reminderConfirm: (id) => ipcRenderer.invoke('pet:reminder-confirm', id),
  reminderCancel: (id) => ipcRenderer.invoke('pet:reminder-cancel', id),
  reminderUpdate: (id, text) => ipcRenderer.invoke('pet:reminder-update', id, text),
  stopwatch: (action) => ipcRenderer.invoke('pet:stopwatch', action),
  timerStart: (seconds) => ipcRenderer.invoke('pet:timer-start', seconds),
  timerCancel: () => ipcRenderer.invoke('pet:timer-cancel'),
  setActivityAwareness: (enabled) => ipcRenderer.invoke('pet:set-activity-awareness', !!enabled),
  clearActivity: () => ipcRenderer.invoke('pet:clear-activity'),
  getVoice: () => ipcRenderer.invoke('pet:get-voice'),
  setVoiceEnabled: (enabled) => ipcRenderer.invoke('pet:set-voice-enabled', !!enabled),
  synthesizeSpeech: (payload) => ipcRenderer.invoke('pet:tts-synthesize', payload),
  onActivity: (cb) => {
    const handler = (_e, snapshot) => cb(snapshot);
    ipcRenderer.on('pet:activity', handler);
    return () => { ipcRenderer.removeListener('pet:activity', handler); };
  },
  setWindowLayer: (layer) => ipcRenderer.invoke('pet:set-window-layer', layer),
  onWindowLayer: (cb) => ipcRenderer.on('pet:window-layer', (_e, layer) => cb(layer)),
  displayLayout: () => ipcRenderer.invoke('pet:display-layout'),
  onStageBounds: (cb) => {
    const handler = (_e, d) => { cb(d); };
    ipcRenderer.on('pet:stage-bounds', handler);
    return () => { ipcRenderer.removeListener('pet:stage-bounds', handler); };
  },
  beginChatLayout: (d) => ipcRenderer.invoke('pet:begin-chat-layout', d),
  endChatLayout: () => ipcRenderer.invoke('pet:end-chat-layout'),
  openEmotionWindow: (anchor) => ipcRenderer.invoke('pet:emotion-window-open', anchor),
  moveEmotionWindow: (anchor) => ipcRenderer.send('pet:emotion-window-position', anchor),
  beginEmotionWindowDrag: (point) => ipcRenderer.send('pet:emotion-window-drag-start', point),
  moveEmotionWindowDrag: (point) => ipcRenderer.send('pet:emotion-window-drag-move', point),
  endEmotionWindowDrag: () => ipcRenderer.send('pet:emotion-window-drag-end'),
  closeEmotionWindow: () => ipcRenderer.send('pet:emotion-window-close'),
  onEmotionWindowState: (cb) => {
    const handler = (_e, open) => { cb(!!open); };
    ipcRenderer.on('pet:emotion-window-state', handler);
    return () => { ipcRenderer.removeListener('pet:emotion-window-state', handler); };
  },
  onEmotionWindowOpen: (cb) => {
    const handler = () => { cb(); };
    ipcRenderer.on('pet:emotion-window-open', handler);
    return () => { ipcRenderer.removeListener('pet:emotion-window-open', handler); };
  },
  dismissEmotionWindow: () => ipcRenderer.send('pet:emotion-window-dismissed'),
  getPersonaCard: () => ipcRenderer.invoke('pet:persona-get'),
  savePersonaCard: (payload) => ipcRenderer.invoke('pet:persona-save', payload),
  addPersonaRule: (payload) => ipcRenderer.invoke('pet:persona-rule-add', payload),
  removePersonaRule: (payload) => ipcRenderer.invoke('pet:persona-rule-remove', payload),
  revisePersonaWithAi: (payload) => ipcRenderer.invoke('pet:persona-ai-revise', payload),
  rollbackPersonaCard: (payload) => ipcRenderer.invoke('pet:persona-rollback', payload),
  onPersonaUpdated: (cb) => {
    const handler = (_e, snap) => { try { cb(snap); } catch {} };
    ipcRenderer.on('pet:persona-updated', handler);
    return () => { ipcRenderer.removeListener('pet:persona-updated', handler); };
  },
  getAppleCaldav: () => ipcRenderer.invoke('pet:apple-caldav-get'),
  saveAppleCaldav: (patch) => ipcRenderer.invoke('pet:apple-caldav-save', patch),
  discoverAppleCaldav: (payload) => ipcRenderer.invoke('pet:apple-caldav-discover', payload),
  getChatArchiveInfo: () => ipcRenderer.invoke('pet:chat-archive-info'),
  archiveChatSessions: (sessions) => ipcRenderer.invoke('pet:chat-archive-save', sessions),
  openChatArchiveDir: () => ipcRenderer.invoke('pet:chat-archive-open'),
  recordChatArchiveTurn: (payload) => ipcRenderer.send('pet:chat-archive-turn', payload),
  getDshTrayState: () => ipcRenderer.invoke('pet:dsh-tray-get'),
  toggleDshTray: () => ipcRenderer.invoke('pet:dsh-tray-toggle'),
  setDshTrayAutoHide: (enabled) => ipcRenderer.invoke('pet:dsh-tray-autohide', enabled),
  onDshTrayState: (cb) => {
    const fn = (_e, st) => { try { cb(st); } catch {} };
    ipcRenderer.on('pet:dsh-tray-state', fn);
    return () => ipcRenderer.removeListener('pet:dsh-tray-state', fn);
  },
  getMobileNotify: () => ipcRenderer.invoke('pet:notify-get'),
  saveMobileNotify: (patch) => ipcRenderer.invoke('pet:notify-save', patch),
  testMobileNotify: () => ipcRenderer.invoke('pet:notify-test'),
  getMegaBackup: () => ipcRenderer.invoke('pet:mega-get'),
  saveMegaBackup: (patch) => ipcRenderer.invoke('pet:mega-save', patch),
  testMegaBackup: (payload) => ipcRenderer.invoke('pet:mega-test', payload),
  getMarketWatch: () => ipcRenderer.invoke('pet:market-get'),
  saveMarketWatch: (patch) => ipcRenderer.invoke('pet:market-save', patch),
  refreshMarketWatch: () => ipcRenderer.invoke('pet:market-refresh'),
  verifyMarketSymbol: (symbol) => ipcRenderer.invoke('pet:market-verify', symbol),
  muteMarketSymbolToday: (symbol) => ipcRenderer.invoke('pet:market-mute', symbol),
  testMarketAlert: () => ipcRenderer.invoke('pet:market-test-alert'),
  getPortfolioAndGuards: (forceFresh) => ipcRenderer.invoke('pet:portfolio-guards-get', Boolean(forceFresh)),
  getPortfolioGuards: (forceFresh) => ipcRenderer.invoke('pet:portfolio-guards-get', Boolean(forceFresh)),
  addProfitGuardDesktop: (spec) => ipcRenderer.invoke('pet:profit-guard-add', spec),
  addProfitGuard: (spec) => ipcRenderer.invoke('pet:profit-guard-add', spec),
  actionProfitGuardDesktop: (action, id, patch) => ipcRenderer.invoke('pet:profit-guard-action', { action, id, patch }),
  profitGuardAction: (payload) => ipcRenderer.invoke('pet:profit-guard-action', payload || {}),
  onMarketUpdate: (cb) => {
    const fn = (_e, snap) => { try { cb(snap); } catch {} };
    ipcRenderer.on('pet:market-update', fn);
    return () => ipcRenderer.removeListener('pet:market-update', fn);
  },
  getPetName: () => ipcRenderer.invoke('pet:name-get'),
  setPetName: (name) => ipcRenderer.invoke('pet:name-set', name),
  onPetNameChanged: (cb) => {
    const fn = (_e, payload) => { try { cb(payload); } catch {} };
    ipcRenderer.on('pet:name-changed', fn);
    return () => { ipcRenderer.removeListener('pet:name-changed', fn); };
  },
  getPriceWatch: () => ipcRenderer.invoke('pet:price-watch-get'),
  savePriceWatch: (patch) => ipcRenderer.invoke('pet:price-watch-save', patch),
  addPriceWatch: (payload) => ipcRenderer.invoke('pet:price-watch-add', payload),
  removePriceWatch: (id) => ipcRenderer.invoke('pet:price-watch-remove', id),
  refreshPriceWatch: (id) => ipcRenderer.invoke('pet:price-watch-refresh', id),
  openPriceWatchUrl: (url) => ipcRenderer.invoke('pet:price-watch-open-url', url),
  openExternal: (url) => ipcRenderer.invoke('pet:open-external', url),
  openJarvis: (tab) => ipcRenderer.invoke('pet:open-jarvis', tab || ''),
  onPriceWatchUpdate: (cb) => {
    const fn = (_e, snap) => { try { cb(snap); } catch {} };
    ipcRenderer.on('pet:price-watch-update', fn);
    return () => { ipcRenderer.removeListener('pet:price-watch-update', fn); };
  },
  getMailParcel: () => ipcRenderer.invoke('pet:mail-parcel-get'),
  saveMailParcelConfig: (patch) => ipcRenderer.invoke('pet:mail-parcel-save-config', patch),
  addGmailAccount: (payload) => ipcRenderer.invoke('pet:mail-parcel-add-account', payload),
  removeGmailAccount: (query) => ipcRenderer.invoke('pet:mail-parcel-remove-account', query),
  testGmailConnection: (query) => ipcRenderer.invoke('pet:mail-parcel-test', query || ''),
  scanGmailInbox: (opts) => ipcRenderer.invoke('pet:mail-parcel-scan', opts),
  executeMailArchive: (planId) => ipcRenderer.invoke('pet:mail-parcel-archive', planId),
  cancelMailArchive: (planId) => ipcRenderer.invoke('pet:mail-parcel-cancel-plan', planId),
  getMailPlanSnapshot: (planId) => ipcRenderer.invoke('pet:mail-parcel-plan-snapshot', planId),
  getParcelEmailSnapshot: (id) => ipcRenderer.invoke('pet:parcel-email-snapshot', id),
  addParcel: (payload) => ipcRenderer.invoke('pet:parcel-add', payload),
  refreshParcel: (id) => ipcRenderer.invoke('pet:parcel-refresh', id),
  markParcelDone: (payload) => ipcRenderer.invoke('pet:parcel-done', payload),
  removeParcel: (id) => ipcRenderer.invoke('pet:parcel-remove', id),
  locateDeliveryPhoto: (payload) => ipcRenderer.invoke('pet:parcel-photo-locate', payload),
  syncParcelToCalendar: (id) => ipcRenderer.invoke('pet:parcel-to-cal', id),
  onMailParcelUpdate: (cb) => {
    const fn = (_e, snap) => { try { cb(snap); } catch {} };
    ipcRenderer.on('pet:mail-parcel-update', fn);
    return () => { ipcRenderer.removeListener('pet:mail-parcel-update', fn); };
  },
  openGameCalendarWindow: () => ipcRenderer.invoke('pet:game-cal-open'),
  closeGameCalendarWindow: () => ipcRenderer.send('pet:game-cal-close'),
  openKabuDeskWindow: () => ipcRenderer.invoke('pet:kabu-open'),
  closeKabuDeskWindow: () => ipcRenderer.send('pet:kabu-close'),
  kabuDeskWindowAction: (act) => ipcRenderer.invoke('pet:kabu-win-act', act),
  getKabuDashboard: (env) => ipcRenderer.invoke('pet:kabu-dashboard', env),
  getKabuBoard: (payload) => ipcRenderer.invoke('pet:kabu-board', payload),
  createKabuProposal: (payload) => ipcRenderer.invoke('pet:kabu-proposal', payload),
  confirmKabuProposal: (token) => ipcRenderer.invoke('pet:kabu-confirm', token),
  cancelKabuProposal: (token) => ipcRenderer.invoke('pet:kabu-cancel', token),
  controlKabuGateway: (action) => ipcRenderer.invoke('pet:kabu-control', action),
  getKabuAdvisor: () => ipcRenderer.invoke('pet:kabu-advisor-get'),
  scanKabuAdvisor: (payload) => ipcRenderer.invoke('pet:kabu-advisor-scan', payload),
  updateKabuAdvisorConfig: (patch) => ipcRenderer.invoke('pet:kabu-advisor-config', patch),
  dismissKabuAdvice: (payload) => ipcRenderer.invoke('pet:kabu-advisor-dismiss', payload),
  draftFromKabuAdvice: (payload) => ipcRenderer.invoke('pet:kabu-advisor-draft', payload),
  getHealthFitness: () => ipcRenderer.invoke('pet:health-fitness-get'),
  logHealthWeight: (payload) => ipcRenderer.invoke('pet:health-fitness-weight', payload),
  logHealthMealText: (payload) => ipcRenderer.invoke('pet:health-fitness-meal-text', payload),
  reviseHealthMeal: (payload) => ipcRenderer.invoke('pet:health-fitness-meal-revise', payload),
  logHealthWorkout: (payload) => ipcRenderer.invoke('pet:health-fitness-workout', payload),
  checkinGymMembership: (payload) => ipcRenderer.invoke('pet:health-gyms-checkin', payload),
  getGameCalendar: () => ipcRenderer.invoke('pet:game-cal-get'),
  refreshGameCalendar: () => ipcRenderer.invoke('pet:game-cal-refresh'),
  updateGameCalendarConfig: (patch) => ipcRenderer.invoke('pet:game-cal-config', patch),
  speakGameCalendarSummary: () => ipcRenderer.invoke('pet:game-cal-speak'),
  addGameCalendarReminder: (payload) => ipcRenderer.invoke('pet:game-cal-remind-add', payload),
  getGameDaily: () => ipcRenderer.invoke('pet:game-daily-get'),
  toggleGameDaily: (gameId) => ipcRenderer.invoke('pet:game-daily-toggle', gameId),
  markAllGameDaily: () => ipcRenderer.invoke('pet:game-daily-all-done'),
  setGameMonthlyPass: (payload) => ipcRenderer.invoke('pet:game-daily-mp', payload),
  setGameBattlePass: (payload) => ipcRenderer.invoke('pet:game-daily-bp', payload),
  onGameDailyUpdate: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('pet:game-daily-update', fn);
    return () => ipcRenderer.removeListener('pet:game-daily-update', fn);
  },
  onGameCalendarUpdate: (cb) => {
    const fn = (_e, snap) => { try { cb(snap); } catch {} };
    ipcRenderer.on('pet:game-cal-update', fn);
    return () => { ipcRenderer.removeListener('pet:game-cal-update', fn); };
  },
  onGameCalendarAlert: (cb) => {
    const fn = (_e, payload) => { try { cb(payload); } catch {} };
    ipcRenderer.on('pet:game-cal-alert', fn);
    return () => { ipcRenderer.removeListener('pet:game-cal-alert', fn); };
  },
});
