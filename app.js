var APP_VERSION = '1.66';

  // 組織圖縮放範圍：下限要夠小，手機才塞得下整棵樹。
  // 展開／收合造成重建時，用它把捲動位置原封不動放回去。
  var orgKeepScroll = null;
  // 只有搜尋／從總覽指定人員時才需要把節點捲進畫面。
  var orgFocusRequested = false;
  var ORG_ZOOM_MIN = 0.2;
  var ORG_ZOOM_MAX = 1.6;
  var CRM_CACHE_TTL = 600000; // 10 分鐘；App 內的新增修改都會各自清掉對應快取
  var PERSON_PAGE_SIZE = 60;
  var searchDebounceTimer = null;

  var state = {
    appName: '緯宸安麗日記',
    // 行程頁：看的是第幾週（0 = 本週），以及這週撈到的項目。
    scheduleWeekOffset: 0,
    scheduleItems: [],
    // 手上這批是哪一週的。同一週就不用再跟後端要一次。
    scheduleLoadedWeek: '',
    people: [],
    waters: [],
    settings: [],
    settingsLoadedAt: 0,
    options: {
      identityTypes: ['未加入', '直銷商', '生活會員'],
      personStatuses: ['觀望中', '經營中', '暫停', '流失'],
      personCategories: ['陌建', '重點跟進', '家人', '教室朋友'],
      waterProducts: ['eSpring', 'eSpring Pro'],
      waterStatuses: ['使用中', '即將更換'],
      relationTypes: ['朋友', '家人', '客戶介紹', '合作夥伴', '同事', '其他']
    },
    query: '',
    filter: '全部',
    identityFilter: '全部',
    abcFilter: '全部',
    waterFilter: '全部',
    mapMode: '整合',
    mapSearchQuery: '',
    // 有地址但沒座標的那些：要不要把名單攤開來
    mapShowMissing: false,
    // 上次定位跑完，哪幾筆 Google 查不到。只有數字的話你不知道要去改誰。
    mapGeocodeFailed: null,
    leafletMap: null,
    leafletLoading: false,
    mapMarkers: {},
    orgExpanded: {},
    orgSelectedPersonId: '',
    orgSearchQuery: '',
    orgZoom: 1,
    longMonth: '',
    // 0 代表「使用者還沒選過」，第一次進長客儀表板才會跳到今天。
    longDay: 0,
    batchMode: false,
    batchSelected: {},
    longDashboard: null,
    longDashboardCache: {},
    longTab: 'daily',
    longCustomerFilter: '全部',
    crmCache: {},
    crmCacheTimes: {},
    crmRequestTokens: {},
    networkCache: {},
    networkCacheTimes: {},
    networkRequestTokens: {},
    waterImageCache: {},
    waterImageCacheTimes: {},
    waterImageSummary: {},
    waterImageSummaryLoadedAt: 0,
    waterImageExpanded: {},
    graphCache: {},
    graphCacheTimes: {},
    previewPersonId: '',
    graphFocusPersonId: '',
    graphPendingPersonId: '',
    currentPersonDetailId: '',
    personDetailTab: 'overview',
    handbookTab: 'own',
    handbookSectionTab: 'todo',
    handbookTimeline: null,
    handbookTimelineLoadedAt: 0,
    handbookTimelineQuery: '',
    eventBoard: null,
    personEventsCache: {},
    personEventsCacheTimes: {},
    crmBundleLoadedAt: 0,
    crmBundle: null,
    formDirty: false,
    personSort: 'default',
    personListLimit: PERSON_PAGE_SIZE,
    mentionContext: null,
    personSwipe: null
  };

  document.addEventListener('DOMContentLoaded', initApp);

  /*************************************************
   * 返回鍵：手機的返回鍵原本會直接離開 App，改成回上一頁。
   * GAS 跑在沙箱 iframe 裡，history 有可能被擋，所以全部包 try/catch，
   * 失敗就安靜退回原本的行為，不要讓 App 壞掉。
   *************************************************/
  var viewStack = [];
  var replayingView = false;
  var viewMemory = {};
  var viewRestoreToken = 0;
  var restoringScroll = false;
  var skipEditorHistoryPop = false;
  var viewStateKeys = ['query','filter','identityFilter','abcFilter','personSort','personListLimit','waterFilter','mapMode','mapSearchQuery','personDetailTab','handbookTab','handbookSectionTab','handbookTimelineQuery','longMonth','longDay','longTab','longCustomerFilter'];

  function viewKey(entry) { return entry.name + ':' + JSON.stringify(entry.args || []); }
  function rememberView() {
    var entry = viewStack[viewStack.length - 1];
    if (!entry || replayingView) return;
    var values = {};
    viewStateKeys.forEach(function(key) { values[key] = state[key]; });
    viewMemory[viewKey(entry)] = { y: window.scrollY || 0, values: values };
  }
  function restoreViewPosition(entry) {
    var saved = viewMemory[viewKey(entry)], token = ++viewRestoreToken;
    if (!saved || !window.requestAnimationFrame) return;
    var started = Date.now();
    function restore() {
      if (token !== viewRestoreToken) return;
      restoringScroll = true;
      window.scrollTo(0, saved.y);
      if (Date.now() - started < 1800 && document.documentElement.scrollHeight - window.innerHeight < saved.y) window.requestAnimationFrame(restore);
      else window.requestAnimationFrame(function() { restoringScroll = false; });
    }
    window.requestAnimationFrame(restore);
  }
  function refreshCurrentView(fallback, args) {
    rememberView();
    var entry = viewStack[viewStack.length - 1];
    if (!entry) return window[fallback].apply(null, args || []);
    viewStack.pop();
    replayView(entry);
  }

  document.addEventListener('click', rememberView, true);
  document.addEventListener('input', rememberView, true);
  try {
    window.addEventListener('scroll', function() {
      var entry = viewStack[viewStack.length - 1];
      if (!restoringScroll && entry && viewMemory[viewKey(entry)]) viewMemory[viewKey(entry)].y = window.scrollY || 0;
    }, { passive: true });
    ['wheel','touchstart'].forEach(function(type) { window.addEventListener(type, function() { viewRestoreToken++; restoringScroll = false; }, { passive: true }); });
  } catch (error) {}

  function recordView(name, args) {
    if (replayingView) {
      viewStack.push({ name: name, args: args || [] });
      return;
    }

    var last = viewStack[viewStack.length - 1];

    // 同一頁重畫（例如切分頁、重新整理清單）不要疊一層。
    if (last && last.name === name && String(last.args) === String(args || [])) {
      last.args = args || [];
      restoreViewPosition(last);
      return;
    }

    viewStack.push({ name: name, args: args || [] });
    restoreViewPosition(viewStack[viewStack.length - 1]);

    try {
      window.history.pushState({ depth: viewStack.length }, '');
    } catch (error) {}
  }

  function replayView(entry) {
    var fn = window[entry.name];
    if (typeof fn !== 'function') return;

    replayingView = true;
    var saved = viewMemory[viewKey(entry)];
    if (saved) Object.keys(saved.values).forEach(function(key) { state[key] = saved.values[key]; });

    try {
      fn.apply(null, entry.args);
    } finally {
      replayingView = false;
      restoreViewPosition(entry);
    }
  }

  try {
    window.addEventListener('popstate', function() {
      if (typeof isVoiceActive === 'function' && isVoiceActive()) {
        cancelMic();
        try { window.history.pushState({ view: 'voice-cancel' }, ''); } catch (e) {}
        return;
      }
      if (skipEditorHistoryPop) { skipEditorHistoryPop = false; return; }
      saveVisibleDrafts();
      var editor = document.getElementById('recordEditor');
      if (editor) {
        if (editor.querySelector('form').dataset.busy === 'true') { window.history.forward(); return; }
        closeRecordEditor(false, true); return;
      }
      closeAppDialog();
      closeMenu();

      // 只剩首頁就不攔，讓瀏覽器照原本的行為走。
      if (viewStack.length <= 1) return;

      viewStack.pop();
      var previous = viewStack.pop();
      if (previous) replayView(previous);
    });
  } catch (error) {}

  // Drafts remain on this device; identity fields and selected files are never restored.
  var FORM_DRAFT_PREFIX = 'weichen-amway:draft:v1:';
  var FORM_DRAFT_TTL = 7 * 24 * 60 * 60 * 1000;
  var fullFormViews = ['renderPersonForm','renderCustomerBackgroundForm','renderNewSetting','editSetting'];
  function beginFullForm(name, args) {
    saveVisibleDrafts(); rememberView(); recordView(name, args);
  }
  function returnFromForm(fallback, args) {
    saveVisibleDrafts(); state.formDirty = false;
    var entry = viewStack[viewStack.length - 1];
    if (entry && fullFormViews.indexOf(entry.name) >= 0 && viewStack.length > 1) {
      var depth = viewStack.length;
      viewStack.pop(); var previous = viewStack.pop(); replayView(previous);
      try {
        if (window.history.state && window.history.state.depth === depth) { skipEditorHistoryPop = true; window.history.back(); }
      } catch (error) { skipEditorHistoryPop = false; }
    } else if (fallback) window[fallback].apply(null, args || []);
  }
  function finishPageForm(form, fallback, args) {
    completeFormDraft(form);
    if (form.isConnected === false) return;
    returnFromForm(fallback, args);
  }
  var draftIdentities = {
    submitPersonForm: ['personId'], submitFollowupForm: ['followupId','originalPersonId'],
    submitQuickFollowupForm: ['personId'], submitWaterForm: ['waterId','ownerId'],
    submitCustomerBackgroundForm: ['personId'], submitSettingForm: ['settingId','type'],
    submitRelationEditorForm: ['relationId','focusPersonId'], submitEventForm: ['eventId'], submitPersonInviteDialog: [], submitPersonNoteForm: ['personId']
  };
  function draftFields(form) {
    return Array.prototype.filter.call(form.elements, function(el) {
      return el.name && !/^(file|password|submit|button)$/.test(el.type) &&
        (el.type !== 'hidden' || /^(method|resultStatus|followupDate)$/.test(el.name));
    });
  }
  function readDraftValues(form) {
    return draftFields(form).map(function(el) {
      return { name: el.name, value: el.value, checked: /^(checkbox|radio)$/.test(el.type) ? el.checked : null };
    });
  }
  function applyDraftValues(form, values) {
    var fields = draftFields(form), used = [];
    values.forEach(function(item) {
      var index = fields.findIndex(function(el, i) { return used.indexOf(i) < 0 && el.name === item.name && (item.checked === null || el.value === item.value); });
      if (index < 0) return;
      used.push(index);
      var el = fields[index];
      if (item.checked !== null) el.checked = Boolean(item.checked);
      else if (el.tagName !== 'SELECT' || Array.prototype.some.call(el.options, function(option) { return option.value === item.value; })) el.value = item.value;
    });
  }
  function draftMessage(form, text) {
    var box = form.querySelector('.form-draft-status');
    if (!box) return;
    box.querySelector('span').textContent = text;
    // 有話要說的時候才把整塊顯示出來。
    box.classList.toggle('is-quiet', !text);
  }
  function saveFormDraft(form) {
    if (!form || !form.draftKey || form.draftDone || form.draftConflict) return false;
    var values = readDraftValues(form);
    if (JSON.stringify(values) === form.draftBaseline && !form.draftSavedWaterId && !form.dataset.createdEventId) {
      try { localStorage.removeItem(form.draftKey); } catch (error) { return false; }
      return true;
    }
    try {
      localStorage.setItem(form.draftKey, JSON.stringify({ at: Date.now(), baseline: form.draftBaseline, values: values, savedWaterId: form.draftSavedWaterId || '', createdEventId: form.dataset.createdEventId || '', pendingInviteDetails: form.pendingInviteDetails || null, inviteDrafts: form.inviteDrafts || null }));
      draftMessage(form, '草稿已保留在此瀏覽器（7 天）' + (form.elements.waterImages ? '；照片須重新選取' : ''));
      return true;
    } catch (error) { draftMessage(form, '無法保留草稿，離開前請先儲存'); return false; }
  }
  function saveVisibleDrafts() {
    if (!document.querySelectorAll) return;
    document.querySelectorAll('form').forEach(saveFormDraft);
  }
  function completeFormDraft(form) {
    if (!form) return;
    form.draftDone = true;
    try { if (form.draftKey) localStorage.removeItem(form.draftKey); } catch (error) {}
    state.formDirty = false;
  }
  function bindFormDraft(form) {
    if (form.draftKey) return;
    var action = (form.getAttribute('onsubmit') || '').match(/^\s*(\w+)\(/);
    var identities = action && draftIdentities[action[1]];
    if (!identities || !draftFields(form).length) return;
    if (action[1] === 'submitPersonInviteDialog' && form.dataset.draftReady !== 'true') return;
    var key = action[1] + ':' + identities.map(function(name) { var el = form.elements.namedItem(name); return el ? el.value : ''; }).join(':');
    if (action[1] === 'submitPersonInviteDialog') key += form.dataset.draftIdentity;
    form.draftKey = FORM_DRAFT_PREFIX + key;
    form.draftBaseline = (form.dataset.draftTouched && form.initialDraftBaseline) || JSON.stringify(readDraftValues(form));
    if (form.closest('#app') && fullFormViews.indexOf((viewStack[viewStack.length - 1] || {}).name) >= 0) {
      var app = document.getElementById('app');
      app.querySelectorAll('.back-button,form > .form-actions button[type="button"]').forEach(function(button) {
        if (button.classList.contains('back-button') || button.textContent.trim() === '取消') button.setAttribute('onclick', 'leaveForm(\'renderHome\')');
      });
    }
    var box = document.createElement('div');
    // 還沒有草稿就不要出現。本來是綁表單時就無條件顯示，
    // 等於每次開表單都先跟你說一句你不需要知道的話。
    box.className = 'form-draft-status is-quiet';
    box.innerHTML = '<span role="status"></span><button type="button">清除草稿</button>';
    form.appendChild(box);
    box.querySelector('button').onclick = function() {
      showConfirm('清除這份草稿並還原表單？已儲存的紀錄不會刪除。', function() {
        try { localStorage.removeItem(form.draftKey); } catch (error) {}
        applyDraftValues(form, JSON.parse(form.draftBaseline));
        if (action[1] === 'submitPersonInviteDialog' && !form.dataset.createdEventId) {
          form.previousEventChoice = undefined; form.inviteDrafts = {};
          updatePersonInviteChoice(form.elements.eventId);
        }
        form.draftConflict = false;
        var restore = box.querySelector('.draft-restore'); if (restore) restore.remove();
        draftMessage(form, '草稿已清除'); state.formDirty = false;
      }, { confirmText: '清除草稿' });
    };
    try {
      var saved = JSON.parse(localStorage.getItem(form.draftKey) || 'null');
      if (saved && (Date.now() - saved.at > FORM_DRAFT_TTL || !Array.isArray(saved.values))) { localStorage.removeItem(form.draftKey); saved = null; }
      if (saved) {
        var restore = function() {
          if (action[1] === 'submitPersonInviteDialog') {
            var chosen = saved.values.find(function(item) { return item.name === 'eventId'; });
            if (chosen && chosen.value && !Array.prototype.some.call(form.elements.eventId.options, function(option) { return option.value === chosen.value; }) && !saved.createdEventId) {
              draftMessage(form, '草稿的活動已不存在，請清除草稿後重新登記'); return;
            }
            applyDraftValues(form, saved.values);
            form.previousEventChoice = undefined;
            form.inviteDrafts = saved.inviteDrafts || {};
            updatePersonInviteChoice(form.elements.eventId);
          }
          applyDraftValues(form, saved.values);
          if (saved.savedWaterId && form.elements.waterId) {
            form.elements.waterId.value = saved.savedWaterId;
            form.draftSavedWaterId = saved.savedWaterId;
          }
          if (saved.createdEventId) {
            form.dataset.createdEventId = saved.createdEventId;
            form.pendingInviteDetails = saved.pendingInviteDetails;
            form.querySelectorAll('input,select,textarea').forEach(function(el) { el.disabled = true; });
            var submit = form.querySelector('[type="submit"]'); if (submit) submit.textContent = '重試登記邀約';
          }
          form.draftConflict = false; state.formDirty = true;
          form.querySelectorAll('.quick-pill').forEach(function(button) { button.classList.toggle('active', button.dataset.method === form.elements.method.value); });
          draftMessage(form, '已還原草稿' + (form.elements.waterImages ? '；照片須重新選取' : ''));
        };
        if (saved.baseline === form.draftBaseline && !form.dataset.draftTouched) restore();
        else {
          form.draftConflict = true;
          draftMessage(form, '有舊草稿，資料已變動。可還原草稿或清除');
          var button = document.createElement('button'); button.type = 'button'; button.className = 'draft-restore'; button.textContent = '還原草稿';
          button.onclick = function() { restore(); button.remove(); }; box.appendChild(button);
        }
      }
    } catch (error) { draftMessage(form, '無法讀取草稿，請於離開前儲存'); }
    form.addEventListener('input', function() { saveFormDraft(form); });
    form.addEventListener('change', function() { saveFormDraft(form); });
  }
  document.addEventListener('DOMContentLoaded', function() {
    if (typeof MutationObserver === 'undefined') return;
    var observer = new MutationObserver(function() {
      document.querySelectorAll('form[onsubmit]').forEach(bindFormDraft);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.querySelectorAll('form[onsubmit]').forEach(bindFormDraft);
    // Prune only our own expired drafts, never other application storage.
    try {
      Object.keys(localStorage).filter(function(key) { return key.indexOf(FORM_DRAFT_PREFIX) === 0; }).forEach(function(key) {
        try { var saved = JSON.parse(localStorage.getItem(key)); if (!saved || Date.now() - saved.at > FORM_DRAFT_TTL) localStorage.removeItem(key); } catch (error) { localStorage.removeItem(key); }
      });
    } catch (error) {}
  });
  document.addEventListener('click', saveVisibleDrafts, true);
  try { window.addEventListener('pagehide', saveVisibleDrafts); } catch (error) {}

  function mountRecordEditor(html, title) {
    if (document.getElementById('recordEditor')) return;
    rememberView();
    var layer = document.createElement('div'), content = document.createElement('div');
    content.innerHTML = html;
    layer.id = 'recordEditor'; layer.className = 'record-editor-layer';
    layer.returnFocus = document.activeElement;
    layer.innerHTML = '<div class="inline-dialog-backdrop" onclick="closeRecordEditor()"></div><section class="record-editor" role="dialog" aria-modal="true" aria-labelledby="recordEditorTitle"><div class="drawer-head"><h2 id="recordEditorTitle">' + escapeHtml(title) + '</h2><button class="drawer-close" type="button" aria-label="關閉" onclick="closeRecordEditor()">×</button></div></section>';
    var panel = layer.querySelector('section'), form = content.querySelector('form');
    panel.appendChild(form);
    var danger = content.querySelector('.danger-zone'); if (danger) panel.appendChild(danger);
    form.querySelectorAll('.form-actions button[type="button"]').forEach(function(button) { button.setAttribute('onclick', 'closeRecordEditor()'); });
    var app = document.getElementById('app'); if (app) app.inert = true;
    layer.addEventListener('keydown', function(event) {
      if (event.key === 'Escape') { event.preventDefault(); closeRecordEditor(); }
      if (event.key !== 'Tab') return;
      var nodes = Array.prototype.filter.call(layer.querySelectorAll('button,input,select,textarea,a[href]'), function(el) { return !el.disabled && el.getClientRects().length; });
      var first = nodes[0], last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    document.body.appendChild(layer);
    try { window.history.pushState({ recordEditor: true, depth: viewStack.length }, ''); layer.editorHistory = true; } catch (error) {}
    bindFormDraft(form);
    layer.querySelector('.drawer-close').focus();
  }
  function closeRecordEditor(force, fromHistory) {
    var layer = document.getElementById('recordEditor'); if (!layer) return;
    var form = layer.querySelector('form');
    if (!force && form.dataset.busy === 'true') return;
    var close = function() {
      layer.remove(); var app = document.getElementById('app'); if (app) app.inert = false;
      if (layer.returnFocus && layer.returnFocus.isConnected) layer.returnFocus.focus({ preventScroll: true });
      state.formDirty = false;
      if (layer.editorHistory && !fromHistory) {
        try { skipEditorHistoryPop = true; window.history.back(); } catch (error) { skipEditorHistoryPop = false; }
      }
    };
    if (!force && !saveFormDraft(form)) return showConfirm('草稿無法保留，仍要離開？', close);
    close();
  }
  function finishRecordEdit(form, fallback, args) {
    completeFormDraft(form);
    if (form.isConnected === false) return;
    closeRecordEditor(true);
    refreshCurrentView(fallback, args);
  }

  var initialLoadingState = {
    percent: 0,
    timer: null
  };

  var WEB_AUTH_STORAGE_KEY = 'weichen-amway:auth:v1';

  function isExternalWebMode() {
    return typeof window !== 'undefined' && Boolean(window.WEB_APP_CONFIG && window.WEB_APP_CONFIG.apiUrl);
  }

  function getAuthSession() {
    try {
      var store = getSnapshotStorage();
      var saved = JSON.parse((store && store.getItem(WEB_AUTH_STORAGE_KEY)) || 'null');
      if (!saved || !saved.sessionToken || !saved.user || !saved.user.email) return null;
      return saved;
    } catch (error) {
      return null;
    }
  }

  function saveAuthSession(session) {
    try {
      var store = getSnapshotStorage();
      if (store) store.setItem(WEB_AUTH_STORAGE_KEY, JSON.stringify(session));
    } catch (error) {}
  }

  function clearAuthSession(clearDataSnapshot) {
    try {
      var store = getSnapshotStorage();
      if (store) {
        store.removeItem(WEB_AUTH_STORAGE_KEY);
        if (clearDataSnapshot) store.removeItem(SESSION_SNAPSHOT_KEY);
      }
      if (clearDataSnapshot && typeof sessionStorage !== 'undefined' && sessionStorage) {
        sessionStorage.removeItem(LEGACY_SESSION_SNAPSHOT_KEY);
      }
    } catch (error) {}
  }

  function logoutWebApp() {
    clearAuthSession(true);
    state.people = [];
    state.waters = [];
    state.crmBundle = null;
    state.crmBundleLoadedAt = 0;
    state.crmCache = {};
    viewStack = [];
    renderAuthGate('您已登出。');
  }

  function renderAuthGate(errorMessage, busyText) {
    var app = document.getElementById('app');
    if (!app) return;

    app.innerHTML = '' +
      '<div class="auth-gate">' +
        '<section class="auth-card">' +
          '<img class="auth-icon" src="./icon-192.png" alt="緯宸安麗日記">' +
          '<h1 class="auth-title">' + escapeHtml(state.appName || '緯宸安麗日記') + '</h1>' +
          '<p class="auth-subtitle">請使用已加入試算表「白名單」的 Google 帳號登入。</p>' +
          (busyText ? '<div class="auth-status">' + escapeHtml(busyText) + '</div>' : '') +
          (errorMessage ? '<div class="auth-error" role="alert">' + escapeHtml(errorMessage) + '</div>' : '') +
          '<div id="googleSignInSlot" class="auth-google-slot"></div>' +
          '<div class="auth-footnote">版本 ' + escapeHtml(APP_VERSION) + ' · 安全白名單驗證</div>' +
        '</section>' +
      '</div>';

    if (!busyText) initGoogleSignInButton(0);
  }

  function initGoogleSignInButton(attempt) {
    var slot = document.getElementById('googleSignInSlot');
    if (!slot) return;
    var cfg = (typeof window !== 'undefined' && window.WEB_APP_CONFIG) || {};
    if (!cfg.googleClientId) {
      slot.innerHTML = '<div class="auth-error">尚未設定 Google OAuth Client ID。</div>';
      return;
    }

    if (typeof window === 'undefined' || !window.google || !window.google.accounts || !window.google.accounts.id) {
      if ((attempt || 0) < 40) {
        setTimeout(function() { initGoogleSignInButton((attempt || 0) + 1); }, 150);
      } else {
        slot.innerHTML = '<div class="auth-error">Google 登入元件載入逾時，請重新整理頁面。</div>';
      }
      return;
    }

    try {
      window.google.accounts.id.initialize({
        client_id: cfg.googleClientId,
        callback: handleGoogleCredentialResponse,
        auto_select: false
      });
      slot.innerHTML = '';
      window.google.accounts.id.renderButton(slot, {
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        width: 268,
        locale: 'zh_TW'
      });
    } catch (error) {
      slot.innerHTML = '<div class="auth-error">無法初始化 Google 登入按鈕，請稍後重試。</div>';
    }
  }

  function handleGoogleCredentialResponse(response) {
    var idToken = response && response.credential;
    if (!idToken) {
      renderAuthGate('未取得 Google 登入憑證，請再試一次。');
      return;
    }

    renderAuthGate('', '正在驗證白名單權限...');
    callWebApi('authGoogle', [idToken], function(result) {
      saveAuthSession(result);
      initApp();
    }, function(error) {
      renderAuthGate((error && error.message) || '登入驗證失敗，請確認帳號是否在白名單內。');
    }, true);
  }

  function callWebApi(method, args, onSuccess, onFailure, skipAuthToken) {
    var cfg = (typeof window !== 'undefined' && window.WEB_APP_CONFIG) || {};
    var session = skipAuthToken ? null : getAuthSession();
    var payload = {
      method: method,
      args: args || [],
      sessionToken: session ? session.sessionToken : ''
    };

    fetch(cfg.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    })
      .then(function(res) { return res.text(); })
      .then(function(text) {
        var json;
        try {
          json = JSON.parse(text);
        } catch (parseErr) {
          throw new Error('伺服器回應格式異常，請確認 GAS 部署權限已設為「所有人（含匿名）」並重新整理。');
        }
        if (!json || !json.ok) {
          var err = new Error((json && json.error) || '資料請求失敗');
          err.code = (json && json.code) || 'ERROR';
          if (!skipAuthToken && (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN')) {
            clearAuthSession(true);
            renderAuthGate(err.message);
            return;
          }
          if (typeof onFailure === 'function') onFailure(err);
          return;
        }
        if (session && (json.user || json.sessionToken)) {
          if (json.user) session.user = Object.assign({}, session.user, json.user);
          if (json.sessionToken) session.sessionToken = json.sessionToken;
          saveAuthSession(session);
        }
        if (typeof onSuccess === 'function') onSuccess(json.data);
      })
      .catch(function(error) {
        if (typeof onFailure === 'function') onFailure(error);
      });
  }

  function initApp() {
    if (isExternalWebMode() && !getAuthSession()) {
      renderAuthGate();
      return;
    }
    startInitialLoadingProgress();
    var restored = restoreSessionSnapshot();
    var initialRevision = coreDataRevision;
    if (restored) renderHome();

    serverRun(false)
      .withSuccessHandler(function(data) {
        if (restored && initialRevision !== coreDataRevision) return completeInitialLoadingProgress(function() {});
        state.appName = data.appName || state.appName;
        state.people = data.people || [];
        state.waters = data.waters || [];
        state.options = data.options || state.options;
        if (data.settings) {state.settings=data.settings;state.settingsLoadedAt=Date.now();}
        saveSessionSnapshot();
        if (state.crmBundle) applyCrmBundle(state.crmBundle);
        completeInitialLoadingProgress(function() {
          if (!restored) renderHome();
          else if (document.getElementById('personList')) refreshHomeInPlace();
          loadCrmBundle();
        });
      })
      .withFailureHandler(function(error) {
        failInitialLoadingProgress();
        if (restored) showToast('目前顯示上次資料，連線失敗，請稍後重新整理');
        else handleError(error);
      })
      .getInitialData();
    loadCrmBundle();
  }

  // 原本放 sessionStorage（5 分鐘過期），關掉分頁或隔天重開就要乾等 GAS 冷啟動。
  // 改成放 localStorage（保留 7 天），開啟時先秒出上次名單，背景照樣每次向試算表拉最新資料。
  var SESSION_SNAPSHOT_KEY = 'weichen-amway:initial:v2';
  var LEGACY_SESSION_SNAPSHOT_KEY = 'weichen-amway:initial:v1';
  var SESSION_SNAPSHOT_TTL = 7 * 86400000;

  function getSnapshotStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (error) {}
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
    } catch (error) {}
    return null;
  }

  function saveSessionSnapshot() {
    try {
      var store = getSnapshotStorage();
      if (!store) return;
      store.setItem(SESSION_SNAPSHOT_KEY, JSON.stringify({
        version: APP_VERSION,
        time: Date.now(),
        appName: state.appName,
        people: state.people,
        waters: state.waters,
        options: state.options
      }));
      if (typeof sessionStorage !== 'undefined' && sessionStorage && store !== sessionStorage) {
        sessionStorage.removeItem(LEGACY_SESSION_SNAPSHOT_KEY);
      }
    } catch (error) {}
  }

  function restoreSessionSnapshot() {
    try {
      var store = getSnapshotStorage();
      var raw = store ? store.getItem(SESSION_SNAPSHOT_KEY) : null;
      if (!raw && typeof sessionStorage !== 'undefined' && sessionStorage) {
        raw = sessionStorage.getItem(LEGACY_SESSION_SNAPSHOT_KEY);
      }
      var saved = JSON.parse(raw || 'null');
      if (!saved || !saved.time || Date.now() - saved.time > SESSION_SNAPSHOT_TTL || !Array.isArray(saved.people) || !Array.isArray(saved.waters)) return false;
      state.appName = saved.appName || state.appName;
      state.people = saved.people; state.waters = saved.waters; state.options = saved.options || state.options;
      return true;
    } catch (error) { return false; }
  }

  // 快取秒開後，若使用者已經在搜尋框打字或往下滑，整頁 renderHome() 會吃掉焦點與注音選字，
  // 改成只局部重畫資料區塊。
  function refreshHomeInPlace() {
    refreshTodoCard();
    var chips = document.querySelector('.chips');
    if (chips) chips.outerHTML = renderPersonFilterChips();
    var summary = document.querySelector('.summary-grid');
    if (summary) summary.outerHTML = renderSummary(getSummary());
    refreshPersonList();
    refreshBatchBar();
  }

  function startInitialLoadingProgress() {
    initialLoadingState.percent = 8;
    updateInitialLoadingProgress(8, '前端已啟動，正在讀取試算表...');

    if (initialLoadingState.timer) {
      clearInterval(initialLoadingState.timer);
    }

    var card = document.querySelector('.loading-card');
    if (card) card.classList.add('indeterminate');
  }

  function completeInitialLoadingProgress(callback) {
    if (initialLoadingState.timer) {
      clearInterval(initialLoadingState.timer);
      initialLoadingState.timer = null;
    }

    updateInitialLoadingProgress(100, '完成');
    callback();
  }

  function failInitialLoadingProgress() {
    if (initialLoadingState.timer) {
      clearInterval(initialLoadingState.timer);
      initialLoadingState.timer = null;
    }

    updateInitialLoadingProgress(100, '讀取失敗');
  }

  function updateInitialLoadingProgress(percent, label) {
    var safePercent = Math.max(0, Math.min(100, Math.round(percent || 0)));
    var textEl = document.getElementById('initialLoadingText');
    var percentEl = document.getElementById('initialLoadingPercent');
    var barEl = document.getElementById('initialLoadingBar');

    if (textEl) textEl.textContent = label || '正在整理資料...';
    if (percentEl) percentEl.textContent = safePercent + '%';
    if (barEl) barEl.style.width = safePercent + '%';
  }

  var progressState = {
    active: {},
    count: 0,
    nextId: 1,
    percent: 0,
    timer: null,
    hideTimer: null,
    showTimers: {},
    label: ''
  };

  function serverRun(options) {
    var successHandler = function() {};
    var failureHandler = handleActionError;
    var proxy = null;

    proxy = new Proxy({}, {
      get: function(target, prop) {
        if (prop === 'withSuccessHandler') {
          return function(handler) {
            successHandler = typeof handler === 'function' ? handler : successHandler;
            return proxy;
          };
        }

        if (prop === 'withFailureHandler') {
          return function(handler) {
            failureHandler = typeof handler === 'function' ? handler : failureHandler;
            return proxy;
          };
        }

        return function() {
          var args = Array.prototype.slice.call(arguments);
          if (/^(saveCustomerBackgroundForWeb|saveFollowupForWeb|updateFollowupForWeb)$/.test(prop) && args[0]) {
            args[0] = Object.assign({}, args[0], {returnPatch:true});
          }
          if (prop === 'deleteFollowupForWeb') args[2] = true;
          var requestStarted = Date.now();
          var runOptions = normalizeServerRunOptions(options, prop);
          var progressId = startOperationProgress(runOptions.label, runOptions);
          var handleSuccess = function(result) {
            completeOperationProgress(progressId);
            recordRequestTiming(prop, requestStarted, true);
            var crmWrite = /^(saveCustomerBackgroundForWeb|saveFollowupForWeb|updateFollowupForWeb|deleteFollowupForWeb|saveEventForWeb|deleteEventForWeb|deleteEventInviteForWeb|toggleEventInviteForWeb|updateEventInviteForWeb|savePerson|deletePersonForWeb)$/.test(prop);
            if (result && result.crmPatch) result = applyCrmPatch(result);
            else if (crmWrite) invalidateCrmBundle();
            if (/^(savePerson|saveWater|saveCustomerBackgroundForWeb|saveFollowupForWeb|updateFollowupForWeb|saveSettingItem)$/.test(prop)) state.formDirty = false;
            if (/^(savePerson|savePersonNoteForWeb|deletePersonForWeb|saveWater|deleteWaterForWeb|saveSettingItem|saveQuickSettingForWeb|deleteSettingItem|importPeopleFromSheetForWeb|batchUpdatePeopleForWeb|runFullSetupForWeb)$/.test(prop)) coreDataRevision += 1;
            successHandler(result);
            if (/^(save|update|delete|import|batch|runFullSetup)/.test(prop)) saveSessionSnapshot();
          };
          var handleFailure = function(error) {
            failOperationProgress(progressId);
            recordRequestTiming(prop, requestStarted, false);
            failureHandler(error);
          };

          if (isExternalWebMode()) {
            callWebApi(prop, args, handleSuccess, handleFailure, false);
            return;
          }

          var runner = google.script.run
            .withSuccessHandler(handleSuccess)
            .withFailureHandler(handleFailure);

          return runner[prop].apply(runner, args);
        };
      }
    });

    return proxy;
  }

  var requestTimings = [];
  var coreDataRevision = 0;
  function recordRequestTiming(method, started, success) {
    requestTimings.push({method:method,ms:Date.now()-started,success:success});
    if (requestTimings.length > 60) requestTimings.shift();
  }

  function sortFollowups(items) {
    return items.sort(function(a,b) { return String(b.followupDate || '').localeCompare(String(a.followupDate || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  }

  // Apply confirmed writes to each cached view; never report a failed write as saved.
  function applyCrmPatch(result) {
    var patch = result.crmPatch, item = patch.followup, old = patch.previous;
    var id = item ? item.followupId : patch.deletedFollowupId;
    crmRevision += 1;
    var ownerId = patch.focusPersonId || result.personId;
    if (!state.crmCache[ownerId]) state.crmCache[ownerId] = {personId:ownerId,background:{},followups:[],mentions:[],eventInvites:[],_needsRefresh:true};
    var tagged = item ? extractTaggedPeople(item.content).map(function(p) { return String(p.personId); }) : [];
    Object.keys(state.crmCache).forEach(function(personId) {
      var profile = state.crmCache[personId];
      if (patch.background && personId === String(patch.background.personId)) profile.background = patch.background;
      if (id) ['followups','mentions'].forEach(function(key) {
        var list = profile[key] || [];
        var contained = list.some(function(entry) { return entry.followupId === id; });
        var include = item && (key === 'followups' ? String(item.personId) === personId : String(item.personId) !== personId && tagged.indexOf(personId) >= 0);
        if (contained && list.length >= 20) profile._needsRefresh = true;
        list = list.filter(function(entry) { return entry.followupId !== id; });
        if (include) list.push(item);
        profile[key] = sortFollowups(list).slice(0,20);
      });
    });
    if (state.crmBundle) {
      if (patch.background) state.crmBundle.backgrounds[patch.background.personId] = patch.background;
      Object.keys(state.crmCache).forEach(function(personId) {
        state.crmBundle.followupsByPerson[personId] = state.crmCache[personId].followups;
        state.crmBundle.mentionsByPerson[personId] = state.crmCache[personId].mentions;
      });
    }
    if (id && state.handbookTimeline) {
      var timeline = state.handbookTimeline;
      var contained = timeline.items.some(function(entry) { return entry.followupId === id; });
      var incomplete = timeline.total > timeline.items.length;
      timeline.items = timeline.items.filter(function(entry) { return entry.followupId !== id; });
      if (item) timeline.items.push(item);
      timeline.items = sortFollowups(timeline.items).slice(0,300);
      timeline.total = Math.max(0, timeline.total + (item && !old ? 1 : patch.deletedFollowupId ? -1 : 0));
      if (incomplete && contained) state.handbookTimelineLoadedAt = 0;
      if (state.crmBundle) state.crmBundle.timeline = timeline;
    }
    refreshTodoCard();
    var profile = state.crmCache[ownerId];
    if (patch.deletedFollowupId) return Object.assign({},result,{profile:profile,patchApplied:true});
    return profile;
  }

  function normalizeServerRunOptions(options, methodName) {
    var config = {};

    if (typeof options === 'string') {
      config.label = options;
      config.progress = 'blocking';
    } else if (options === false) {
      config.progress = 'none';
    } else if (options && typeof options === 'object') {
      config = Object.assign({}, options);
    }

    if (!config.progress) {
      config.progress = shouldBlockForServerMethod(methodName) ? 'blocking' : 'none';
    }

    if (!config.label) {
      config.label = config.progress === 'blocking' ? '資料處理中...' : '背景更新中...';
    }

    if (!config.delayMs && config.progress === 'delayed') {
      config.delayMs = 700;
    }

    return config;
  }

  function shouldBlockForServerMethod(methodName) {
    return /^(save|delete|import|clear|prepare|run|reset|refreshAllLocations)/.test(String(methodName || ''));
  }

  function startOperationProgress(label, options) {
    options = options || {};
    if (options.progress === 'none') return '';

    var id = 'progress-' + progressState.nextId++;
    var progressLabel = label || '\u8cc7\u6599\u8655\u7406\u4e2d...';

    clearTimeout(progressState.hideTimer);
    progressState.active[id] = progressLabel;
    progressState.label = progressLabel;

    if (options.progress === 'delayed') {
      progressState.showTimers[id] = setTimeout(function() {
        delete progressState.showTimers[id];
        if (!progressState.active[id]) return;
        activateOperationProgress(id, progressLabel);
      }, options.delayMs || 700);
    } else {
      activateOperationProgress(id, progressLabel);
    }

    return id;
  }

  function activateOperationProgress(id, progressLabel) {
    if (!progressState.active[id]) return;

    progressState.count += 1;

    if (progressState.count === 1) {
      progressState.percent = 8;
      ensureOperationProgressOverlay();
      setOperationProgress(progressState.percent, progressLabel);
    } else {
      setOperationProgress(Math.max(progressState.percent, 12), progressLabel);
    }
  }

  function completeOperationProgress(id) {
    endOperationProgress(id, true);
  }

  function failOperationProgress(id) {
    endOperationProgress(id, false);
  }

  function endOperationProgress(id, success) {
    if (!id) return;
    if (!progressState.active[id]) return;

    if (progressState.showTimers[id]) {
      clearTimeout(progressState.showTimers[id]);
      delete progressState.showTimers[id];
      delete progressState.active[id];
      return;
    }

    delete progressState.active[id];
    progressState.count = Math.max(0, progressState.count - 1);

    if (progressState.count > 0) {
      var remainingLabels = Object.keys(progressState.active).map(function(key) {
        return progressState.active[key];
      });
      setOperationProgress(Math.min(progressState.percent, 92), remainingLabels[0] || progressState.label);
      return;
    }

    clearInterval(progressState.timer);
    progressState.timer = null;
    setOperationProgress(100, success ? '\u5b8c\u6210' : '\u8655\u7406\u5931\u6557');

    progressState.hideTimer = setTimeout(function() {
      var overlay = document.getElementById('operationProgressOverlay');
      if (overlay) overlay.classList.add('hidden');
      progressState.percent = 0;
      progressState.label = '';
    }, success ? 0 : 250);
  }

  function advanceOperationProgress() {
    if (!progressState.count) return;

    var cap = progressState.count > 1 ? 94 : 88;
    if (progressState.percent >= cap) return;

    var step = Math.max(1, Math.ceil((cap - progressState.percent) * 0.08));
    progressState.percent = Math.min(cap, progressState.percent + step);
    setOperationProgress(progressState.percent, progressState.label);
  }

  function ensureOperationProgressOverlay() {
    var overlay = document.getElementById('operationProgressOverlay');
    if (overlay) {
      overlay.classList.remove('hidden');
      return overlay;
    }

    overlay = document.createElement('div');
    overlay.id = 'operationProgressOverlay';
    overlay.className = 'operation-progress-overlay';
    overlay.innerHTML =
      '<div class="operation-progress-panel" role="status" aria-live="polite">' +
        '<div class="operation-progress-label" id="operationProgressLabel"></div>' +
        '<div class="operation-progress-percent" id="operationProgressPercent">0%</div>' +
        '<div class="operation-progress-track">' +
          '<div class="operation-progress-bar" id="operationProgressBar"></div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(overlay);
    return overlay;
  }

  function setOperationProgress(percent, label) {
    ensureOperationProgressOverlay();
    progressState.percent = Math.max(0, Math.min(100, Math.round(percent)));
    progressState.label = label || progressState.label || '\u8cc7\u6599\u8655\u7406\u4e2d...';

    var labelEl = document.getElementById('operationProgressLabel');
    var percentEl = document.getElementById('operationProgressPercent');
    var barEl = document.getElementById('operationProgressBar');

    if (labelEl) labelEl.textContent = progressState.label;
    if (percentEl) percentEl.textContent = progressState.percent + '%';
    if (barEl) barEl.style.width = progressState.percent + '%';
  }

  function handleError(error) {
    var message = error && error.message ? error.message : String(error);

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        '<div class="error-card">發生錯誤：' + escapeHtml(message) + '</div>' +
        '<div class="card-actions"><button class="btn secondary full" onclick="renderHome()">返回首頁</button></div>' +
      '</main>';
  }

  // 系統主動擋下來的操作（例如資料還在使用中不能刪），訊息要留在畫面上讓人看完，
  // 不能用 1.8 秒就消失的 toast。
  function handleBlockedActionError(error) {
    showAlert(error && error.message ? error.message : String(error));
  }

  function handleActionError(error) {
    var message = error && error.message ? error.message : String(error);
    showErrorToast('發生錯誤：' + message);
  }

  function refreshState(result) {
    result = result || {};

    state.people = result.people || state.people;
    state.waters = result.waters || state.waters;
    state.options = result.options || state.options;
    state.settings = result.settings || state.settings;
    if (result.settings) state.settingsLoadedAt = Date.now();

    if (result.deletedPersonId) {
      removePersonFromState(result.deletedPersonId);
    }

    if (result.deletedWaterId) {
      removeWaterFromState(result.deletedWaterId);
    }

    if (result.deletedFollowupId && !result.patchApplied) {
      clearCrmCache();
    }

    if (!result.people && result.person) {
      upsertPersonInState(result.person);
      delete state.crmCache[result.person.personId];
      delete state.crmCacheTimes[result.person.personId];

      if (result.nameChanged) {
        syncRelatedNamesInState(result.person);
      }
    }

    if (!result.waters && result.water) {
      upsertWaterInState(result.water);
      state.waterImageSummaryLoadedAt = 0;
    }

    if (result.profile && result.profile.personId) {
      state.crmCache[result.profile.personId] = result.profile;
      state.crmCacheTimes[result.profile.personId] = Date.now();
    }

    if (result.network && result.network.person && result.network.person.personId) {
      state.networkCache[result.network.person.personId] = result.network;
      state.networkCacheTimes[result.network.person.personId] = Date.now();
    }

    if (result.graph && result.graph.centerId) {
      state.graphCache[result.graph.centerId] = result.graph;
      state.graphCacheTimes[result.graph.centerId] = Date.now();
    }
  }

  function removePersonFromState(personId) {
    var targetId = String(personId || '');
    state.people = state.people.filter(function(item) {
      return String(item.personId || '') !== targetId;
    });
    delete state.crmCache[targetId];
    delete state.crmCacheTimes[targetId];
    delete state.networkCache[targetId];
    delete state.networkCacheTimes[targetId];
    delete state.graphCache[targetId];
    delete state.graphCacheTimes[targetId];
  }

  function removeWaterFromState(waterId) {
    var targetId = String(waterId || '');
    state.waters = state.waters.filter(function(item) {
      return String(item.waterId || '') !== targetId;
    });
    delete state.waterImageCache[targetId];
    delete state.waterImageCacheTimes[targetId];
    delete state.waterImageSummary[targetId];
    state.waterImageSummaryLoadedAt = 0;
  }

  function clearCrmCache() {
    state.crmCache = {};
    state.crmCacheTimes = {};
  }

  function upsertPersonInState(person) {
    if (!person || !person.personId) return;

    var index = state.people.findIndex(function(item) {
      return item.personId === person.personId;
    });

    if (index >= 0) {
      state.people[index] = Object.assign({}, state.people[index], person);
    } else {
      state.people.push(person);
    }
  }

  function upsertWaterInState(water) {
    if (!water || !water.waterId) return;

    var index = state.waters.findIndex(function(item) {
      return item.waterId === water.waterId;
    });

    if (index >= 0) {
      state.waters[index] = Object.assign({}, state.waters[index], water);
    } else {
      state.waters.push(water);
    }
  }

  function syncRelatedNamesInState(person) {
    if (!person || !person.personId) return;

    state.people.forEach(function(item) {
      if (item.sponsorId === person.personId) {
        item.sponsorName = person.name;
      }
    });

    state.waters.forEach(function(item) {
      if (item.ownerId === person.personId) {
        item.ownerName = person.name;
      }
    });
  }

  function renderTopBar(subtitle) {
    return '' +
      '<div class="top-bar">' +
        '<button type="button" class="top-home-button" onclick="closeMenu(); renderHome()" aria-label="返回首頁">' +
          '<h1 class="app-title">' + escapeHtml(state.appName) + '</h1>' +
          '<div class="app-subtitle">' + escapeHtml(subtitle || '人員資料整理與事業經營名冊') + '</div>' +
        '</button>' +
        '<button class="hamburger-btn" onclick="toggleMenu()">☰</button>' +
      '</div>' +
      '<div id="menuBackdrop" class="menu-backdrop hidden" onclick="closeMenu()"></div>' +
      '<div id="menuPanel" class="menu-panel hidden">' +
        '<div class="menu-header">' +
          '<div class="menu-title">功能選單</div>' +
          '<button class="menu-close" onclick="closeMenu()">×</button>' +
        '</div>' +
        '<button class="menu-item" onclick="closeMenu(); renderOrganization();">組織架構</button>' +
        '<button class="menu-item" onclick="closeMenu(); renderRelationshipGraphPage();">關係網</button>' +
        '<button class="menu-item" onclick="closeMenu(); renderSchedulePage();">行程</button>' +
        '<button class="menu-item" onclick="closeMenu(); renderEventPage();">活動特惠</button>' +
        '<button class="menu-item" onclick="closeMenu(); renderSettingsPage();">設定</button>' +
        renderMenuAccountBlock() +
        '<div class="app-version">版本 ' + escapeHtml(APP_VERSION) + '</div>' +
      '</div>';
  }

  function renderMenuAccountBlock() {
    if (!isExternalWebMode()) return '';
    var session = getAuthSession();
    if (!session || !session.user) return '';
    var roleLabel = session.user.role === 'viewer' ? '檢視者' : '管理員';
    return '<div class="menu-account">' +
      '<div class="menu-account-info">' +
        '<strong>' + escapeHtml(session.user.name || session.user.email) + '</strong>' +
        '<span>' + escapeHtml(session.user.email) + ' · ' + roleLabel + '</span>' +
      '</div>' +
      '<button type="button" class="menu-logout-btn" onclick="closeMenu(); logoutWebApp();">登出</button>' +
    '</div>';
  }

  function toggleMenu() {
    var panel = document.getElementById('menuPanel');
    if (!panel) return;

    var backdrop = document.getElementById('menuBackdrop');

    if (panel.classList.contains('hidden')) {
      panel.classList.remove('hidden');
      if (backdrop) backdrop.classList.remove('hidden');
    } else {
      closeMenu();
    }
  }

  function closeMenu() {
    var panel = document.getElementById('menuPanel');
    var backdrop = document.getElementById('menuBackdrop');

    if (panel) panel.classList.add('hidden');
    if (backdrop) backdrop.classList.add('hidden');
  }

  function renderHome() {
    recordView('renderHome', []);
    document.getElementById('app').innerHTML =
      '<main class="app-shell' + (state.batchMode ? ' has-batch-bar' : '') + '">' +
        renderTopBar('人員資料整理與事業經營名冊') +

        renderTodoCard() +

        '<section>' +
          '<div class="search-box">' +
            '<input class="search-input" type="search" placeholder="搜尋姓名、安麗編號、電話、推薦人…" value="' + escapeHtml(state.query) + '" oninput="handleSearchInput(this.value)">' +
          '</div>' +

          renderPersonFilterChips() +
          renderAbcFilterBar() +
          renderSummary(getSummary()) +
        '</section>' +

        '<section>' +
          '<div id="personListHead" class="list-head">' +
            '<div class="section-title">人員名單<span id="personListCount" class="section-count">（' + getFilteredPeople().length + ' 位）</span></div>' +
            '<div class="list-head-tools">' +
              renderBatchToggleButton() +
              renderPersonSortSelect() +
            '</div>' +
          '</div>' +
          '<div id="personList" class="person-list">' + renderPersonListContent() + '</div>' +
        '</section>' +

        (state.batchMode
          ? ''
          : '<button class="person-add-fab" onclick="renderPersonForm()" aria-label="新增人員" title="新增人員">＋</button>') +
        renderBatchBar() +
        renderBottomNav('home') +
      '</main>';
  }

  /*************************************************
   * 今日焦點：把「該做什麼」直接算出來放首頁
   *************************************************/

  function getTodoSummary() {
    var todayText = formatDateText(new Date());
    var weekText = formatDateText(new Date(Date.now() + 7 * 86400000));

    var waterDue = [];
    var waterOverdue = [];

    state.waters.forEach(function(water) {
      var info = getComputedWaterInfo(water);
      if (info.daysLeft === null || info.daysLeft === undefined) return;
      if (info.daysLeft < 0) waterOverdue.push(water);
      else if (info.daysLeft <= 30) waterDue.push(water);
    });

    // 每個人只留最近一筆有「下次跟進日期」的紀錄。
    var followupMap = {};
    var bundle = state.crmBundle || {};
    var byPerson = bundle.followupsByPerson || {};

    Object.keys(byPerson).forEach(function(personId) {
      (byPerson[personId] || []).forEach(function(item) {
        var next = String(item.nextDate || '').trim();
        if (!next) return;
        if (!followupMap[personId]) {
          followupMap[personId] = { personId: personId, nextDate: next, content: item.content || '' };
        }
      });
    });

    // 已經邀約但還沒登記結果的（活動未過期才算待辦）。
    var pendingInviteList = [];
    var eventMap = {};

    (bundle.events || []).forEach(function(event) {
      eventMap[String(event.eventId)] = event;
    });

    Object.keys(bundle.invitesByPerson || {}).forEach(function(personId) {
      (bundle.invitesByPerson[personId] || []).forEach(function(invite) {
        var event = eventMap[String(invite.eventId)];
        if (!event || event.expired) return;
        if (String(invite.resultStatus || '未登記') !== '未登記') return;
        // 只數數量的話，使用者看到「1 筆」卻不知道是誰。
        // 名字和活動名稱本來就在資料裡，順手帶出來。
        var person = state.people.find(function(p) { return p.personId === personId; });
        pendingInviteList.push({
          personId: personId,
          name: (person && person.name) || invite.name || '未命名',
          eventId: invite.eventId,
          eventName: invite.eventName || (event && event.name) || '活動',
          inviteId: invite.inviteId || ''
        });
      });
    });

    // 同一個活動的排在一起，一次登記一批比較順。
    pendingInviteList.sort(function(a, b) {
      return String(a.eventName).localeCompare(String(b.eventName));
    });

    return {
      ready: Boolean(state.crmBundleLoadedAt),
      waterDue: waterDue,
      waterOverdue: waterOverdue,
      nextActions: countNextActions(),
      pendingInvites: pendingInviteList.length,
      pendingInviteList: pendingInviteList
    };
  }

  function renderTodoCard() {
    var todo = getTodoSummary();
    var rows = [];
    if (crmBundleError) {
      rows.push('<button class="btn secondary full" onclick="loadCrmBundle(true)">待辦更新失敗，點此重試</button>');
    } else if (!todo.ready) {
      rows.push('<div class="note-box">正在更新待辦資料…</div>');
    }

    if (todo.waterOverdue.length) {
      rows.push(todoRow('urgent', '濾心已逾期', todo.waterOverdue.length + ' 台', 'goWaterFilter(\'即將更換\')'));
    }

    if (todo.waterDue.length) {
      rows.push(todoRow('warn', '30 天內要換濾心', todo.waterDue.length + ' 台', 'goWaterFilter(\'即將更換\')'));
    }

    // 原本這裡是看「下次跟進日期」算逾期／一週內。日期欄位已經拿掉，
    // 再留著只會顯示舊資料，愈久愈不準，所以改成數還沒做的下回事項。
    if (todo.nextActions) {
      rows.push(todoRow('warn', '下回要做的事', todo.nextActions + ' 件',
        'renderHandbookPage()'));
    }

    if (todo.pendingInvites) {
      rows.push(todoRow('info', '邀約還沒登記結果', todo.pendingInvites + ' 筆',
        'renderPendingInvites()'));
    }

    if (!rows.length) {
      return '' +
        '<section class="todo-card">' +
          '<div class="todo-head">今日焦點</div>' +
          '<div class="todo-clear">' +
            (todo.ready ? '目前沒有待辦，濾心和跟進都在進度上。' : '正在整理待辦...') +
          '</div>' +
        '</section>';
    }

    return '' +
      '<section class="todo-card">' +
        '<div class="todo-head">今日焦點</div>' +
        '<div class="todo-list">' + rows.join('') + '</div>' +
      '</section>';
  }

  // 首頁「今日焦點」直接共用 collectNextActions()，確保已打勾／打叉的不會繼續算進待辦，
  // 日期排序與浮出舊待辦的規則也跟手帳頁完全一致。
  function countNextActions() {
    return collectNextActions().length;
  }

  // 每個人只留最新一筆還寫著「下回要做什麼」的手帳。
  // 同一個人的舊事項通常已經做過了，全部列出來反而看不出該做什麼。
  function collectNextActions() {
    var bundle = state.crmBundle || {};
    var byPerson = bundle.followupsByPerson || {};
    var list = [];

    Object.keys(byPerson).forEach(function(personId) {
      var rows = (byPerson[personId] || []).slice();
      // 手帳本來就由新到舊，但別假設——自己照日期排一次。
      rows.sort(function(a, b) {
        return String(b.followupDate || '').localeCompare(String(a.followupDate || ''));
      });

      for (var i = 0; i < rows.length; i += 1) {
        var action = String(rows[i].nextAction || '').trim();
        if (!action) continue;
        // 打過勾或叉就代表處理完了，不要再佔首頁。
        // 手帳裡還是留著，而且看得到當初是做成還是沒做成。
        if (String(rows[i].nextActionStatus || '').trim()) continue;
        var person = state.people.find(function(p) { return p.personId === personId; });
        list.push({
          personId: personId,
          name: (person && person.name) || rows[i].name || '未命名',
          action: action,
          followupDate: rows[i].followupDate || '',
          followupId: rows[i].followupId || ''
        });
        return;
      }
    });

    // 最近寫下的排前面：剛談完的事情通常最急。
    list.sort(function(a, b) {
      return String(b.followupDate || '').localeCompare(String(a.followupDate || ''));
    });
    return list;
  }

  // 處理過的「下回要做」。打勾的是成就，打叉的也要留著——
  // 不然按下去就人間蒸發，你會不敢按。
  var DONE_BOARD_LIMIT = 20;

  function collectHandledNextActions() {
    var byPerson = (state.crmBundle || {}).followupsByPerson || {};
    var list = [];

    Object.keys(byPerson).forEach(function(personId) {
      var person = state.people.find(function(p) { return p.personId === personId; });

      (byPerson[personId] || []).forEach(function(row) {
        var action = String(row.nextAction || '').trim();
        var status = String(row.nextActionStatus || '').trim();
        if (!action || !status) return;

        list.push({
          personId: personId,
          name: (person && person.name) || row.name || '未命名',
          action: action,
          status: status,
          followupDate: row.followupDate || '',
          followupId: row.followupId || ''
        });
      });
    });

    list.sort(function(a, b) {
      return String(b.followupDate || '').localeCompare(String(a.followupDate || ''));
    });

    return list;
  }

  function renderDoneBoard() {
    if (!state.crmBundleLoadedAt) return '';

    var items = collectHandledNextActions();
    if (!items.length) return '';

    var doneCount = items.filter(function(item) {
      return item.status === 'done';
    }).length;

    return '<details class="info-card done-board-section">' +
        '<summary class="done-board-summary">' +
          '<span class="done-board-summary-left">' +
            '<span class="info-title" style="margin:0;">已完成</span>' +
            '<span class="done-board-count">' + doneCount + '</span>' +
          '</span>' +
          '<span class="done-board-chevron" aria-hidden="true">▾</span>' +
        '</summary>' +
        '<div class="detail-subtitle done-board-hint">按 ↩ 可放回待辦</div>' +
        '<div id="doneBoard" class="done-board">' +
          items.slice(0, DONE_BOARD_LIMIT).map(function(item) {
            return '<div class="done-row is-' + item.status + '">' +
                '<span class="done-mark">' + (item.status === 'done' ? '✓' : '✕') + '</span>' +
                '<button type="button" class="done-open"' +
                  ' onclick="renderPersonDetail(\'' + escapeJs(item.personId) + '\')">' +
                  '<span class="done-name">' + escapeHtml(item.name) + '</span>' +
                  '<span class="done-text">' + escapeHtml(item.action) + '</span>' +
                  (item.followupDate
                    ? '<span class="done-date">記於 ' + escapeHtml(item.followupDate) + '</span>'
                    : '') +
                '</button>' +
                '<button type="button" class="done-undo" aria-label="放回待辦" title="放回待辦"' +
                  ' onclick="markNextAction(\'' + escapeJs(item.followupId) + '\', \'\')">↩</button>' +
              '</div>';
          }).join('') +
          (items.length > DONE_BOARD_LIMIT
            ? '<div class="note-box">共 ' + items.length + ' 件，先顯示最近 ' +
                DONE_BOARD_LIMIT + ' 件。</div>'
            : '') +
        '</div>' +
      '</details>';
  }

  // 手帳卡片上的「下回要做什麼」。這是使用者最需要一眼看到的東西，
  // 所以獨立一行，不要塞進下面那排小標籤裡。
  function renderNextActionLine(item) {
    var action = String((item && item.nextAction) || '').trim();
    if (!action) return '';

    var status = String((item && item.nextActionStatus) || '').trim();

    return '<div class="next-action-line' + (status ? ' is-' + status : '') + '">' +
        '<span class="next-action-label">下回要做</span>' +
        '<span class="next-action-text">' + escapeHtml(action) +
          (status === 'done' ? '<b class="next-action-state">已完成</b>' : '') +
          (status === 'undone' ? '<b class="next-action-state">沒做成</b>' : '') +
        '</span>' +
        // 在這裡也能改，首頁按錯了不用去翻試算表。
        renderNextActionMarks(item && item.followupId, status) +
      '</div>';
  }

  function renderNextActionBoard() {
    if (!state.crmBundleLoadedAt) {
      return '<div class="profile-empty">正在讀取跟進資料…</div>';
    }

    var items = collectNextActions();
    if (!items.length) {
      return '<div class="profile-empty">還沒有人記著下回要做什麼。' +
        '寫手帳時填一句，這裡就會列出來。</div>';
    }

    // 按鈕不能包按鈕，所以卡片本身改成 div，
    // 裡面一顆「開那個人」加兩顆標記鍵。
    return '<div class="next-action-board">' + items.map(function(item) {
      return '<div class="next-action-card">' +
          '<button type="button" class="next-action-open" ' +
            'onclick="renderPersonDetail(\'' + escapeJs(item.personId) + '\')">' +
            '<span class="next-action-name">' + escapeHtml(item.name) + '</span>' +
            '<span class="next-action-text">' + escapeHtml(item.action) + '</span>' +
            (item.followupDate
              ? '<span class="next-action-date">記於 ' + escapeHtml(item.followupDate) + '</span>'
              : '') +
          '</button>' +
          renderNextActionMarks(item.followupId, '') +
        '</div>';
    }).join('') + '</div>';
  }

  // 勾＝做到了，叉＝沒做成（改期、對方沒空）。兩個都算處理過，
  // 卡片就會離開首頁。再按一次同一顆可以取消，按錯不會沒救。
  function renderNextActionMarks(followupId, status) {
    if (!followupId) return '';
    var current = String(status || '').trim();

    function mark(value, symbol, label) {
      return '<button type="button" class="next-action-mark is-' + value +
          (current === value ? ' is-on' : '') + '"' +
          ' aria-label="' + escapeHtml(label) + '"' +
          ' aria-pressed="' + (current === value ? 'true' : 'false') + '"' +
          ' title="' + escapeHtml(label) + '"' +
          ' onclick="markNextAction(\'' + escapeJs(followupId) + '\', \'' +
            (current === value ? '' : value) + '\')">' + symbol + '</button>';
    }

    return '<div class="next-action-marks">' +
        mark('done', '✓', '標記完成') +
        mark('undone', '✕', '標記沒做成') +
      '</div>';
  }

  function markNextAction(followupId, status) {
    if (!followupId) return;

    showToast(status === 'done' ? '標記完成...'
      : status === 'undone' ? '標記沒做成...' : '取消標記...');

    serverRun()
      .withSuccessHandler(function(profile) {
        // 只重畫有變的那一塊。整頁重來會閃，而且會把捲動位置弄掉。
        var board = document.getElementById('nextActionBoard');
        if (board) board.innerHTML = renderNextActionBoard();
        refreshHandbookTodoCount();

        // 待辦少一件、已完成多一件，兩塊都要跟著動。
        var doneSlot = document.getElementById('doneBoardSlot');
        if (doneSlot) {
          var prevDoneDetails = doneSlot.querySelector('details.done-board-section');
          var wasDoneOpen = !!(prevDoneDetails && prevDoneDetails.open);
          doneSlot.innerHTML = renderDoneBoard();
          if (wasDoneOpen) {
            var nextDoneDetails = doneSlot.querySelector('details.done-board-section');
            if (nextDoneDetails) nextDoneDetails.open = true;
          }
        }

        // 手帳「全部紀錄」分頁開著時，也要同步更新卡片上的標記狀態。
        var timelineBox = document.getElementById('handbookTimelineBox');
        if (timelineBox) timelineBox.innerHTML = renderHandbookTimelineList();

        // 人在某個人的手帳頁按的話，那一則也要跟著更新。
        if (document.getElementById('followupBox') && state.currentPersonDetailId) {
          var cached = state.crmCache[state.currentPersonDetailId];
          if (cached) renderFollowupBox(cached);
          else if (profile && profile.personId) renderFollowupBox(profile);
        }

        // applyCrmPatch 對沒開過的人只會留下剛剛那一筆，
        // 排一次背景重載把快取校正回來。不擋畫面。
        invalidateCrmBundle();

        showToast(status === 'done' ? '已標記完成'
          : status === 'undone' ? '已記下沒做成' : '已取消標記');
      })
      .withFailureHandler(handleActionError)
      .setNextActionStatusForWeb(followupId, status);
  }

  // 哪些人邀了還沒登記結果。直接列出是誰、哪個活動，
  // 點一下就開登記——不要再把人丟到活動列表自己翻。
  function renderPendingInvites() {
    recordView('renderPendingInvites', []);
    var items = getTodoSummary().pendingInviteList || [];

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('邀約還沒登記結果') +
        '<div class="back-row"><button class="back-button" onclick="renderHome()">＜ 返回名單</button></div>' +
        (items.length
          ? '<section class="info-card">' +
              '<div class="detail-subtitle">點一下登記他來了沒。</div>' +
              items.map(function(item) {
                return '<button type="button" class="pending-invite"' +
                    ' onclick="openPersonInviteDialog(\'' + escapeJs(item.personId) +
                    '\', \'' + escapeJs(item.eventId) + '\', \'' +
                    escapeJs(item.inviteId) + '\')">' +
                    '<span class="pending-invite-name">' + escapeHtml(item.name) + '</span>' +
                    '<span class="pending-invite-event">' + escapeHtml(item.eventName) + '</span>' +
                  '</button>';
              }).join('') +
            '</section>'
          : renderEmpty('邀約都登記完了。')) +
        renderBottomNav('home') +
      '</main>';
  }

  function todoRow(level, label, value, action) {
    return '' +
      '<button type="button" class="todo-row ' + level + '" onclick="' + action + '">' +
        '<span class="todo-label">' + escapeHtml(label) + '</span>' +
        '<span class="todo-value">' + escapeHtml(value) + '</span>' +
      '</button>';
  }

  function goWaterFilter(filter) {
    state.waterFilter = filter || '全部';
    renderWaterPage();
  }

  /*************************************************
   * 批次編輯：一次改一群人的身分或標籤
   *************************************************/

  function renderBatchToggleButton() {
    return '<button class="list-batch-btn' + (state.batchMode ? ' is-on' : '') + '" onclick="togglePersonBatchMode()">' +
      (state.batchMode ? '完成' : '批次') +
    '</button>';
  }

  function togglePersonBatchMode() {
    state.batchMode = !state.batchMode;
    state.batchSelected = {};
    renderHome();
  }

  function getBatchSelectedIds() {
    return Object.keys(state.batchSelected || {}).filter(function(id) {
      return state.batchSelected[id];
    });
  }

  // 只動到被點的那張卡片和底下那條，不重畫整份名單，不然幾百人會頓。
  function togglePersonPick(personId) {
    if (!state.batchMode || !personId) return;

    if (state.batchSelected[personId]) delete state.batchSelected[personId];
    else state.batchSelected[personId] = true;

    var card = document.getElementById('personCard-' + personId);

    if (card) {
      var picked = Boolean(state.batchSelected[personId]);
      card.classList.toggle('is-picked', picked);
      var mark = card.querySelector('.person-pick');
      if (mark) mark.textContent = picked ? '✓' : '';
    }

    refreshBatchBar();
  }

  function selectAllVisiblePeople() {
    var people = sortPeopleList(getFilteredPeople());

    // 已經全選就當成取消全選。
    if (getBatchSelectedIds().length >= people.length) state.batchSelected = {};
    else people.forEach(function(person) { state.batchSelected[person.personId] = true; });

    refreshPersonList();
    refreshBatchBar();
  }

  function clearBatchSelection() {
    state.batchSelected = {};
    refreshPersonList();
    refreshBatchBar();
  }

  function refreshBatchBar() {
    var bar = document.getElementById('batchBar');
    if (bar) bar.outerHTML = renderBatchBar();
  }

  function renderBatchBar() {
    if (!state.batchMode) return '';

    var count = getBatchSelectedIds().length;
    var total = getFilteredPeople().length;

    return '' +
      '<div id="batchBar" class="batch-bar">' +
        '<div class="batch-bar-head">' +
          '<strong>' + (count ? '已選 ' + count + ' 位' : '點一下卡片來選人') + '</strong>' +
          '<div class="batch-bar-links">' +
            '<button type="button" onclick="selectAllVisiblePeople()">' +
              (total && count >= total ? '取消全選' : '全選這 ' + total + ' 位') +
            '</button>' +
            (count ? '<button type="button" onclick="clearBatchSelection()">清除</button>' : '') +
            // 一定要有出口。上面那顆「完成」在名單頂端，而這條 bar 是固定
            // 蓋在畫面下方的，人捲到中間時根本看不到它。
            '<button type="button" class="batch-bar-close" aria-label="結束批次選取"' +
              ' title="結束批次選取" onclick="togglePersonBatchMode()">×</button>' +
          '</div>' +
        '</div>' +
        '<div class="batch-bar-actions">' +
          '<button type="button" class="btn secondary" ' + (count ? '' : 'disabled ') + 'onclick="openBatchEditor(\'identity\')">改身分</button>' +
          '<button type="button" class="btn secondary" ' + (count ? '' : 'disabled ') + 'onclick="openBatchEditor(\'abc\')">設等級</button>' +
          '<button type="button" class="btn secondary" ' + (count ? '' : 'disabled ') + 'onclick="openBatchEditor(\'add\')">加標籤</button>' +
          '<button type="button" class="btn secondary" ' + (count ? '' : 'disabled ') + 'onclick="openBatchEditor(\'remove\')">移除標籤</button>' +
        '</div>' +
        // 上面三顆是改他們的資料，這兩顆是記下發生過的事，分開排免得按錯。
        '<div class="batch-bar-actions batch-bar-record">' +
          '<button type="button" class="btn primary" ' + (count ? '' : 'disabled ') + 'onclick="openBatchFollowupForm()">記一筆跟進</button>' +
          '<button type="button" class="btn primary" ' + (count ? '' : 'disabled ') + 'onclick="openBatchInvitePicker()">登記邀約</button>' +
        '</div>' +
      '</div>';
  }

  // 三種操作共用同一個挑選面板，差在選項來源和送出時塞哪個欄位。
  function openBatchEditor(mode) {
    var ids = getBatchSelectedIds();
    if (!ids.length) return;

    var options;

    if (mode === 'identity') {
      options = (state.options.identityTypes || []).slice();
    } else if (mode === 'abc') {
      options = ['A 級', 'B 級', 'C 級', '清除等級'];
    } else if (mode === 'remove') {
      // 只列出選到的人身上真的有的標籤，免得按了沒反應。
      var used = {};
      ids.forEach(function(id) {
        var person = state.people.find(function(p) { return p.personId === id; });
        if (person) splitCategories(person.categories).forEach(function(tag) { used[tag] = true; });
      });
      options = Object.keys(used).sort();
    } else {
      options = (state.options.personCategories || []).slice();
    }

    if (!options.length) {
      showAlert(mode === 'remove'
        ? '選到的人身上沒有任何標籤可以移除。'
        : '目前沒有可用的選項，請先到設定新增。');
      return;
    }

    var titles = {
      identity: '把這 ' + ids.length + ' 位的身分改成：',
      abc: '把這 ' + ids.length + ' 位的名單等級設為：',
      add: '幫這 ' + ids.length + ' 位加上標籤：',
      remove: '從這 ' + ids.length + ' 位身上移除標籤：'
    };

    showChoiceDialog(titles[mode], options, function(choice) {
      applyBatchEdit(mode, choice, ids);
    });
  }

  /*************************************************
   * A：批次記一筆跟進
   *
   * 使用者：「像今天過中秋節 我有一個一個發問候」
   * 發完就結束、沒有回覆要追的事情用這個。
   *************************************************/

  function openBatchFollowupForm() {
    var ids = getBatchSelectedIds();
    if (!ids.length) return;

    mountRecordEditor(
      '<form class="form-card" onsubmit="submitBatchFollowupForm(event)">' +
        '<div class="note-box">會幫選到的 ' + ids.length + ' 位各記一筆一樣的跟進紀錄。</div>' +
        dateField('日期', 'followupDate', getTodayText()) +
        selectField('跟進方式', 'method', 'LINE',
          ['LINE', '電話', '見面', '活動', '訊息', '其他']) +
        textareaField('跟進內容', 'content', '') +
        selectField('結果狀態', 'resultStatus', '觀望',
          ['有興趣', '觀望', '下次再約', '已購買', '拒絕', '其他']) +
        '<div class="form-actions">' +
          '<button type="button" class="btn secondary" onclick="closeRecordEditor()">取消</button>' +
          '<button type="submit" class="btn primary">記下來</button>' +
        '</div>' +
      '</form>',
      '批次記跟進');
  }

  function submitBatchFollowupForm(event) {
    event.preventDefault();

    var form = event.target;
    var data = new FormData(form);
    var content = String(data.get('content') || '').trim();

    if (!content) {
      showToast('請輸入跟進內容');
      return;
    }

    var ids = getBatchSelectedIds();
    if (!ids.length) {
      showToast('沒有選到人');
      return;
    }

    setFormBusy(form, true, '記錄中...');

    serverRun()
      .withSuccessHandler(function(result) {
        finishBatchRecord(result);
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .batchAddFollowupsForWeb(ids, {
        followupDate: data.get('followupDate') || getTodayText(),
        method: data.get('method') || 'LINE',
        content: content,
        resultStatus: data.get('resultStatus') || '觀望'
      });
  }

  /*************************************************
   * B：批次登記邀約
   *
   * 邀了之後還要追他來不來的事情用這個。
   *************************************************/

  function openBatchInvitePicker() {
    var ids = getBatchSelectedIds();
    if (!ids.length) return;

    var events = ((state.crmBundle || {}).events || []).slice();
    if (!events.length) {
      showAlert('目前還沒有任何活動。請先到活動頁建立一個，再回來批次登記。');
      return;
    }

    // 新的排前面，通常要登記的就是剛建的那個。
    events.sort(function(a, b) {
      return String(b.startDate || '').localeCompare(String(a.startDate || ''));
    });

    var labels = events.map(function(item) {
      return (item.name || '未命名') +
        (item.startDate ? '　' + item.startDate : '') +
        '　' + (item.type || '活動');
    });

    showChoiceDialog('把這 ' + ids.length + ' 位登記到哪個活動？', labels, function(choice) {
      var picked = events[labels.indexOf(choice)];
      if (!picked) return;
      applyBatchInvite(picked, ids);
    });
  }

  function applyBatchInvite(event, ids) {
    showConfirm('確定要把選到的 ' + ids.length + ' 位登記到「' + event.name + '」嗎？' +
      '結果會先留成「未登記」，之後再一個一個標。', function() {
      serverRun('登記中...')
        .withSuccessHandler(function(result) {
          finishBatchRecord(result);
        })
        .withFailureHandler(handleBlockedActionError)
        .batchAddEventInvitesForWeb(event.eventId, ids);
    }, { confirmText: '確定登記' });
  }

  // 兩個批次動作收尾一樣：關掉表單、清掉選取、重載 CRM 資料。
  // 跟進和邀約都在 crmBundle 裡，不清的話畫面上看不到剛記的東西。
  function finishBatchRecord(result) {
    closeRecordEditor(true);
    state.crmBundle = null;
    state.crmBundleLoadedAt = 0;
    state.crmCache = {};
    state.crmCacheTimes = {};
    state.batchSelected = {};
    state.batchMode = false;
    renderHome();
    showAlert((result && result.message) || '已完成');
    loadCrmBundle();
  }

  function applyBatchEdit(mode, choice, ids) {
    var changes = {};
    var verb;

    if (mode === 'identity') {
      changes.identityType = choice;
      verb = '身分改成「' + choice + '」';
    } else if (mode === 'abc') {
      var gradeMap = { 'A 級': 'A', 'B 級': 'B', 'C 級': 'C', '清除等級': '' };
      var mapped = Object.prototype.hasOwnProperty.call(gradeMap, choice) ? gradeMap[choice] : '';
      changes.abcGrade = mapped;
      verb = mapped ? '名單等級設為「' + mapped + ' 級」' : '清除名單等級';
    } else if (mode === 'add') {
      changes.addCategories = [choice];
      verb = '加上標籤「' + choice + '」';
    } else {
      changes.removeCategories = [choice];
      verb = '移除標籤「' + choice + '」';
    }

    showConfirm('確定要把選到的 ' + ids.length + ' 位' + verb + '嗎？', function() {
      serverRun('批次修改中...')
        .withSuccessHandler(function(result) {
          refreshState(result);
          state.crmBundle = null;
          state.crmBundleLoadedAt = 0;
          state.batchSelected = {};
          renderHome();
          showAlert(result.message || '已完成批次修改');
          loadCrmBundle();
        })
        .withFailureHandler(handleBlockedActionError)
        .batchUpdatePeopleForWeb(ids, changes);
    }, { confirmText: '確定修改' });
  }

  function renderPersonSortSelect() {
    var options = [
      { key: 'default', label: '預設順序' },
      { key: 'abc', label: '依 ABC 等級' },
      { key: 'name', label: '姓名' },
      { key: 'sponsor', label: '推薦人' },
      { key: 'updated', label: '最近更新' },
      { key: 'joined', label: '加入日期' }
    ];

    return '<select class="list-sort-select" onchange="setPersonSort(this.value)">' +
      options.map(function(option) {
        return '<option value="' + option.key + '"' +
          (state.personSort === option.key ? ' selected' : '') + '>' +
          escapeHtml(option.label) +
        '</option>';
      }).join('') +
    '</select>';
  }

  function setPersonSort(value) {
    state.personSort = value || 'default';
    state.personListLimit = PERSON_PAGE_SIZE;
    refreshPersonList();
  }

  function sortPeopleList(people) {
    var sort = state.personSort || 'default';
    if (sort === 'default') return people;

    var sorted = people.slice();

    if (sort === 'abc') {
      var rank = { A: 1, B: 2, C: 3 };
      sorted.sort(function(a, b) {
        var ra = rank[String(a.abcGrade || '').trim().toUpperCase()] || 9;
        var rb = rank[String(b.abcGrade || '').trim().toUpperCase()] || 9;
        if (ra !== rb) return ra - rb;
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant');
      });
    } else if (sort === 'name') {
      sorted.sort(function(a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant');
      });
    } else if (sort === 'sponsor') {
      sorted.sort(function(a, b) {
        var sa = String(a.sponsorName || '').trim();
        var sb = String(b.sponsorName || '').trim();

        // 沒有推薦人的集中排在最後，不要夾在中間。
        if (!sa !== !sb) return sa ? -1 : 1;

        var bySponsor = sa.localeCompare(sb, 'zh-Hant');
        if (bySponsor !== 0) return bySponsor;

        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant');
      });
    } else if (sort === 'updated') {
      sorted.sort(function(a, b) {
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
    } else if (sort === 'joined') {
      sorted.sort(function(a, b) {
        return String(b.joinedDate || '').localeCompare(String(a.joinedDate || ''));
      });
    }

    return sorted;
  }

  function personSponsorKey(person) {
    return String((person && person.sponsorName) || '').trim();
  }

  // 依推薦人排序時，同一位推薦人的人員之間插入一條分組標題，比純排序更好讀。
  function renderPersonRows(list, allPeople, previousSponsor) {
    var waterCounts = waterCountByOwner();

    if ((state.personSort || 'default') !== 'sponsor') {
      return list.map(function(person) {
        return renderPersonCard(person, waterCounts);
      }).join('');
    }

    var counts = {};
    allPeople.forEach(function(person) {
      var key = personSponsorKey(person);
      counts[key] = (counts[key] || 0) + 1;
    });

    var last = previousSponsor;
    var html = '';

    list.forEach(function(person) {
      var key = personSponsorKey(person);

      if (key !== last) {
        last = key;
        html += '<div class="person-group-head">' +
          '<strong>' + (key ? '推薦人：' + escapeHtml(key) : '沒有推薦人') + '</strong>' +
          '<span>' + counts[key] + ' 位</span>' +
        '</div>';
      }

      html += renderPersonCard(person, waterCounts);
    });

    return html;
  }

  function renderPersonListContent() {
    var people = sortPeopleList(getFilteredPeople());

    if (!people.length) {
      return renderEmpty('目前沒有符合條件的人員資料。');
    }

    var limit = state.personListLimit || PERSON_PAGE_SIZE;
    var shown = people.slice(0, limit);
    var rest = people.length - shown.length;

    return renderPersonRows(shown, people, null) +
      (rest > 0
        ? '<div id="personLoadMore" class="card-actions"><button class="btn secondary full" onclick="showMorePeople()">再顯示 ' +
            Math.min(rest, PERSON_PAGE_SIZE) + ' 位（還有 ' + rest + ' 位）</button></div>'
        : '');
  }

  function showMorePeople() {
    clearTimeout(searchDebounceTimer);
    var list = document.getElementById('personList');
    var more = document.getElementById('personLoadMore');
    if (!list || !more) return;
    var people = sortPeopleList(getFilteredPeople());
    var start = state.personListLimit || PERSON_PAGE_SIZE;
    state.personListLimit = start + PERSON_PAGE_SIZE;
    more.remove();
    var previousSponsor = start > 0 ? personSponsorKey(people[start - 1]) : null;
    list.insertAdjacentHTML('beforeend', renderPersonRows(people.slice(start, state.personListLimit), people, previousSponsor));
    var rest = people.length - state.personListLimit;
    if (rest > 0) list.insertAdjacentHTML('beforeend', '<div id="personLoadMore" class="card-actions"><button class="btn secondary full" onclick="showMorePeople()">再顯示 ' + Math.min(rest, PERSON_PAGE_SIZE) + ' 位（還有 ' + rest + ' 位）</button></div>');
  }

  function refreshPersonList() {
    var personList = document.getElementById('personList');
    if (personList) personList.innerHTML = renderPersonListContent();
    var countEl = document.getElementById('personListCount');
    if (countEl) countEl.textContent = '（' + getFilteredPeople().length + ' 位）';
  }

  // 打字時每按一鍵就重畫整份名單會很頓，停下來才篩選。
  function handleSearchInput(value) {
    state.query = value || '';
    state.personListLimit = PERSON_PAGE_SIZE;

    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(refreshPersonList, 200);
  }

  // 把符合搜尋的字highlight起來。
  function highlightMatch(text) {
    var value = String(text || '');
    var query = normalizeText(state.query);

    if (!query) return escapeHtml(value);

    var index = normalizeText(value).indexOf(query);
    if (index < 0) return escapeHtml(value);

    return escapeHtml(value.slice(0, index)) +
      '<mark class="search-hit">' + escapeHtml(value.slice(index, index + query.length)) + '</mark>' +
      escapeHtml(value.slice(index + query.length));
  }

  function setIdentityFilter(identity, scrollToList) {
    var target = identity || '全部';
    if (target !== '全部' && state.identityFilter === target) {
      state.identityFilter = '全部';
    } else {
      state.identityFilter = target;
    }
    state.personListLimit = PERSON_PAGE_SIZE;
    var summary = document.querySelector('.summary-grid');
    if (summary) summary.outerHTML = renderSummary(getSummary());
    refreshPersonList();
    if (state.batchMode && typeof refreshBatchBar === 'function') refreshBatchBar();
    if (scrollToList) {
      var head = document.getElementById('personListHead');
      if (head && typeof head.scrollIntoView === 'function') {
        head.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  function renderSummary(summary) {
    var activeId = state.identityFilter || '全部';
    return '' +
      '<div class="summary-grid">' +
        '<button type="button" class="summary-card is-action' + (activeId === '全部' ? ' is-selected' : '') + '" onclick="setIdentityFilter(\'全部\', true)">' +
          '<div class="summary-number">' + summary.total + '</div>' +
          '<div class="summary-label">全部人員</div>' +
        '</button>' +
        '<button type="button" class="summary-card is-action' + (activeId === '直銷商' ? ' is-selected' : '') + '" onclick="setIdentityFilter(\'直銷商\', true)">' +
          '<div class="summary-number">' + summary.distributor + '</div>' +
          '<div class="summary-label">直銷商</div>' +
        '</button>' +
        '<button type="button" class="summary-card is-action' + (activeId === '未加入' ? ' is-selected' : '') + '" onclick="setIdentityFilter(\'未加入\', true)">' +
          '<div class="summary-number">' + summary.unjoined + '</div>' +
          '<div class="summary-label">未加入</div>' +
        '</button>' +
        '<button type="button" class="summary-card is-action is-link" onclick="renderWaterPage()">' +
          '<div class="summary-number">' + summary.water + '</div>' +
          '<div class="summary-label">淨水器紀錄 ›</div>' +
        '</button>' +
      '</div>';
  }

  function renderAbcBadge(grade) {
    var g = String(grade || '').trim().toUpperCase();
    if (g !== 'A' && g !== 'B' && g !== 'C') return '';
    return '<span class="abc-badge is-' + g.toLowerCase() + '" title="名單等級 ' + g + ' 級">' + g + '</span>';
  }

  function setAbcFilter(value) {
    var target = value || '全部';
    if (target !== '全部' && state.abcFilter === target) {
      state.abcFilter = '全部';
    } else {
      state.abcFilter = target;
    }
    state.personListLimit = PERSON_PAGE_SIZE;
    var bar = document.getElementById('abcFilterBar');
    if (bar) bar.outerHTML = renderAbcFilterBar();
    refreshPersonList();
    if (state.batchMode && typeof refreshBatchBar === 'function') refreshBatchBar();
  }

  function renderAbcFilterBar() {
    var counts = { A: 0, B: 0, C: 0, none: 0 };
    (state.people || []).forEach(function(p) {
      var g = String(p.abcGrade || '').trim().toUpperCase();
      if (g === 'A' || g === 'B' || g === 'C') counts[g] += 1;
      else counts.none += 1;
    });
    var active = state.abcFilter || '全部';
    var items = [
      { key: '全部', label: '不限', count: 0, cls: '' },
      { key: 'A', label: 'A', count: counts.A, cls: ' is-a' },
      { key: 'B', label: 'B', count: counts.B, cls: ' is-b' },
      { key: 'C', label: 'C', count: counts.C, cls: ' is-c' },
      { key: '未分級', label: '未分級', count: 0, cls: '' }
    ];
    return '<div id="abcFilterBar" class="abc-segmented" role="tablist" aria-label="名單等級篩選">' +
      items.map(function(item) {
        return '<button type="button" class="abc-seg-btn' + item.cls + (active === item.key ? ' active' : '') + '" onclick="setAbcFilter(\'' + escapeJs(item.key) + '\')">' +
          '<span>' + escapeHtml(item.label) + '</span>' +
          (item.count ? '<em class="abc-seg-count">' + item.count + '</em>' : '') +
        '</button>';
      }).join('') +
    '</div>';
  }

  function renderPersonFilterChips() {
    var filters = ['全部'].concat(state.options.personCategories || []);

    return '<div class="chips">' + filters.map(function(filter) {
      var active = state.filter === filter ? ' active' : '';

      return '<button class="chip' + active + '" onclick="setFilter(\'' + escapeJs(filter) + '\')">' +
        escapeHtml(filter) +
      '</button>';
    }).join('') + '</div>';
  }

  function renderPersonCard(person, waterCounts) {
    var waterCount = waterCounts && typeof waterCounts === 'object'
      ? (waterCounts[person.personId] || 0)
      : getWatersByOwner(person.personId).length;
    var amwayDisplay = getAmwayDisplay(person);
    var categories = splitCategories(person.categories);

    var batch = state.batchMode;
    var picked = batch && Boolean(state.batchSelected[person.personId]);

    return '' +
      '<article class="person-card' + (batch ? ' person-card-batch' : '') + (picked ? ' is-picked' : '') + '"' +
        (batch ? ' id="personCard-' + escapeHtml(person.personId) + '" onclick="togglePersonPick(\'' + escapeJs(person.personId) + '\')"' : '') + '>' +
        (batch ? '<span class="person-pick" aria-hidden="true">' + (picked ? '✓' : '') + '</span>' : '') +
        '<div class="person-name">' +
          renderAbcBadge(person.abcGrade) +
          (batch
            ? highlightMatch(person.name || '未命名')
            : renderPersonInlineLink(person.personId, person.name, highlightMatch(person.name || '未命名'))) +
          '<span>｜' + highlightMatch(amwayDisplay) + '</span>' +
        '</div>' +
        // 最近有沒有聯絡在詳細資料裡查得到，卡片上放分類比較有用。
        '<div class="person-meta">' +
          escapeHtml(person.identityType || '未分類') + '｜' +
          (categories.length
            ? '<span class="person-categories">' + escapeHtml(categories.join('、')) + '</span>'
            : '<span class="person-categories none">未分類</span>') +
        '</div>' +

        '<div class="tag-row">' +
          (person.address ? '<span class="tag green">' + escapeHtml(person.address) + '</span>' : '') +
          (person.sponsorName ? '<span class="tag tea">推薦人：' + renderSponsorLink(person) + '</span>' : '') +
          (waterCount ? '<span class="tag blue">💧 ' + waterCount + ' 台</span>' : '') +
        '</div>' +

        (batch
          ? ''
          : '<div class="card-actions">' +
              '<button class="btn primary" onclick="renderPersonDetail(\'' + escapeJs(person.personId) + '\')">查看資料</button>' +
            '</div>') +
      '</article>';
  }

  function renderPersonDetail(personId) {
    var person = state.people.find(function(p) {
      return p.personId === personId;
    });

    if (!person) {
      handleError(new Error('找不到此人員資料'));
      return;
    }

    recordView('renderPersonDetail', [person.personId]);
    state.currentPersonDetailId = person.personId;
    state.personDetailTab = state.personDetailTab || 'overview';

    var waters = getWatersByOwner(person.personId);
    var mapUrl = buildMapUrl(person.address);
    var amwayDisplay = getAmwayDisplay(person);
    var categories = splitCategories(person.categories);

    document.getElementById('app').innerHTML =
      '<main class="app-shell person-detail-shell" ontouchstart="handlePersonDetailTouchStart(event)" ontouchend="handlePersonDetailTouchEnd(event)">' +
        renderTopBar('人員資料') +

        '<div class="back-row">' +
          '<button class="back-button" onclick="renderHome()">＜ 返回</button>' +
        '</div>' +

        '<section class="detail-title-card has-ai-copy">' +
          '<div class="detail-title-main">' +
            '<div class="detail-name">' + renderAbcBadge(person.abcGrade) + escapeHtml(person.name) + '</div>' +
            '<div class="detail-subtitle">' +
              escapeHtml(amwayDisplay) + '｜' + escapeHtml(person.identityType || '未分類') + '｜' + renderPersonActivity(person) +
            '</div>' +
            (person.address ? '<div class="detail-subtitle">' + escapeHtml(person.address) + '</div>' : '') +
          '</div>' +
          '<button type="button" class="ai-copy-btn" title="複製這位夥伴的摘要"' +
            ' aria-label="複製這位夥伴的摘要，可以貼到 AI 問答"' +
            ' onclick="copyPersonAiSummary(\'' + escapeJs(person.personId) + '\')">' +
            '<svg viewBox="0 0 100 100" aria-hidden="true">' +
            '<defs><linearGradient id="aiStarFill" x1="0" y1="0" x2="1" y2="1">' +
              '<stop offset="0" stop-color="#8A9B87"></stop>' +
              '<stop offset="1" stop-color="#4E5D4C"></stop>' +
            '</linearGradient></defs>' +
            '<path d="M44 12 Q48 40 74 44 Q48 48 44 76 Q40 48 14 44 Q40 40 44 12 Z" fill="url(#aiStarFill)"></path>' +
            '<path d="M76 58 Q78 72 90 74 Q78 76 76 90 Q74 76 62 74 Q74 72 76 58 Z" fill="#C9B7A5"></path>' +
            '<path d="M78 14 Q79 22 87 23 Q79 24 78 32 Q77 24 69 23 Q77 22 78 14 Z" fill="#C9B7A5"></path>' +
          '</svg>' +
          '</button>' +
        '</section>' +

        renderPersonDetailTabs(state.personDetailTab) +
        renderPersonDetailTabContent(person, waters, mapUrl, amwayDisplay, categories) +

        renderBottomNav('home') +
      '</main>';

    if (state.personDetailTab === 'overview' || state.personDetailTab === 'handbook') loadCustomerProfile(person.personId);

    if (state.personDetailTab === 'event') loadPersonEvents(person.personId);
  }

  /*************************************************
   * 夥伴摘要：把散在各分頁的東西串成一段可以貼給 AI 的文字
   *
   * 使用者在 Gemini 有一個關於夥伴的問答，本來每次都要自己重打。
   * 資料全部來自 state.crmBundle（開 App 時一次撈完的），
   * 有編輯過的人再優先用 state.crmCache（那份比較新）。
   *************************************************/

  // 最多帶幾筆跟進。全帶的話，互動多的人會長到貼不動。
  var AI_SUMMARY_FOLLOWUP_LIMIT = 8;
  var AI_SUMMARY_MENTION_LIMIT = 3;
  // 後端 getCrmBundleForWeb 每個人最多塞 20 筆跟進。撞到這個數字時，
  // 「共 20 筆」其實可能是 35 筆——所以撞到就不要講總數。
  var CRM_BUNDLE_PERSON_LIMIT = 20;

  // 區塊之間空一行，不然貼出來整片黏在一起讀不動。
  function aiSummarySection(title, lines) {
    var kept = (lines || []).filter(function(line) {
      return String(line || '').trim();
    });
    if (!kept.length) return '';
    return '\n\n— ' + title + ' —\n' + kept.join('\n');
  }

  // 欄位值裡的換行壓成一行。背景欄常常是三四行，不壓的話
  // 「家庭：…」的第二行看起來會像是下一欄「工作：…」的內容。
  function aiSummaryInline(value) {
    // 跟進內容裡 @ 人會存成 [[P0102|紀安妮]]。畫面上 renderTaggedText
    // 會轉成名字，複製出去當然也要轉——不然貼到 AI 是一串它看不懂的標記。
    var text = String(value || '').replace(
      /\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g,
      function(whole, target, label) { return label || target; });

    return text.split(/\r?\n/).map(function(part) {
      return part.trim();
    }).filter(Boolean).join('；');
  }

  function buildPersonAiSummary(personId) {
    var person = state.people.filter(function(item) {
      return item.personId === personId;
    })[0];
    if (!person) return '';

    var cached = state.crmCache[personId] || {};
    var bundle = state.crmBundle || {};
    var background = cached.background ||
      (bundle.backgrounds || {})[personId] || {};
    var followups = cached.followups ||
      (bundle.followupsByPerson || {})[personId] || [];
    var mentions = cached.mentions ||
      (bundle.mentionsByPerson || {})[personId] || [];
    var invites = cached.eventInvites ||
      (bundle.invitesByPerson || {})[personId] || [];
    var schedules = (bundle.schedulesByPerson || {})[personId] || [];
    var waters = getWatersByOwner(personId);

    var text = '以下是我一位安麗夥伴的資料，請依據這些內容回答我接下來的問題。\n' +
      '資料中的健康與生活狀況是我自己的觀察紀錄，不是醫療診斷。\n\n' +
      '【' + person.name + '】\n';

    var identity = [
      getAmwayDisplay(person),
      person.identityType || '未分類',
      person.orgLevel ? '第 ' + person.orgLevel + ' 層' : '',
      person.status || '',
      splitCategories(person.categories).join('、')
    ].filter(Boolean).join('｜');
    text += identity + '\n';

    if (person.sponsorName) text += '推薦人：' + person.sponsorName + '\n';
    if (person.phone) text += '電話：' + person.phone + '\n';

    // 地址沒填的話，淨水器那筆通常有——順便讓使用者看到資料缺在哪。
    if (person.address) {
      text += '住：' + person.address + '\n';
    } else {
      var fromWater = waters.filter(function(water) { return water.address; })[0];
      text += '住：人員資料未填' +
        (fromWater ? '（淨水器登記在 ' + fromWater.address + '）' : '') + '\n';
    }

    if (person.joinedDate) text += '加入日期：' + person.joinedDate + '\n';
    if (person.note) text += '備註：' + person.note + '\n';

    text += aiSummarySection('背景', [
      background.familyBackground ? '家庭：' + aiSummaryInline(background.familyBackground) : '',
      background.workStatus ? '工作：' + aiSummaryInline(background.workStatus) : '',
      background.healthStatus ? '健康：' + aiSummaryInline(background.healthStatus) : '',
      background.relationshipStatus ? '人脈：' + aiSummaryInline(background.relationshipStatus) : '',
      background.needsPainPoints ? '需求與痛點：' + aiSummaryInline(background.needsPainPoints) : '',
      background.importantNotes ? '重要提醒：' + aiSummaryInline(background.importantNotes) : ''
    ]);

    if (followups.length) {
      var shown = followups.slice(0, AI_SUMMARY_FOLLOWUP_LIMIT);
      // bundle 每個人最多只帶 20 筆（CODE.gs 的 limit），
      // 撞到上限時我們並不知道真正有幾筆，就不要印一個會騙人的數字。
      var capped = followups.length >= CRM_BUNDLE_PERSON_LIMIT;
      // 畫面上這個分頁叫「手帳」，標題就寫手帳。
      // 本來寫「最近跟進」，使用者對不起來，以為手帳沒被複製到。
      var heading = capped
        ? '他的手帳（跟進紀錄，列出最近 ' + shown.length + ' 筆）'
        : '他的手帳（跟進紀錄，共 ' + followups.length + ' 筆' +
            (followups.length > shown.length ? '，列出最近 ' + shown.length + ' 筆' : '') + '）';
      text += aiSummarySection(heading,
        shown.map(function(item) {
          var line = (item.followupDate || '') +
            (item.method ? ' ' + item.method : '') + '：' +
            aiSummaryInline(item.content);
          if (item.resultStatus) line += ' → ' + item.resultStatus;
          if (item.nextAction) {
            // 不標的話 AI 會一直提醒你去做已經做完的事。
            var mark = item.nextActionStatus === 'done' ? '（已完成）'
              : item.nextActionStatus === 'undone' ? '（沒做成）' : '';
            line += '\n　下回要做：' + aiSummaryInline(item.nextAction) + mark;
          }
          return line;
        }));
    }

    if (mentions.length) {
      text += aiSummarySection('被提及（別人的手帳裡提到他）',
        mentions.slice(0, AI_SUMMARY_MENTION_LIMIT).map(function(item) {
          return (item.followupDate || '') +
            (item.name ? ' 來自 ' + item.name + ' 的手帳' : '') + '：' +
            aiSummaryInline(item.content);
        }));
    }

    if (invites.length) {
      text += aiSummarySection('活動邀約', invites.map(function(item) {
        return (item.eventName || '') + '：' + (item.resultStatus || '未登記') +
          (item.note ? '（' + item.note + '）' : '');
      }));
    }

    if (schedules.length) {
      text += aiSummarySection('排定的行程', schedules.map(function(item) {
        return (item.date || '') + ' ' + (item.slot || '') + '　' + (item.title || '') +
          (item.note ? '（' + item.note + '）' : '') +
          (item.status === 'done' ? '　已完成' : '');
      }));
    }

    if (waters.length) {
      text += aiSummarySection('淨水器', waters.map(function(water) {
        var info = getComputedWaterInfo(water);
        return (water.productType || '淨水器') +
          (water.address ? '｜' + water.address : '') +
          '｜' + (info.status || '') +
          (info.nextDate ? '｜下次更換 ' + info.nextDate : '');
      }));
    }

    // 沒有資料的區塊會整段消失，接縫處容易多出空行，最後統一收乾淨。
    return text.replace(/\n{3,}/g, '\n\n').trim();
  }

  function copyPersonAiSummary(personId) {
    // bundle 還在路上時複製出來會缺一大半，講清楚比給半套好。
    if (!state.crmBundleLoadedAt && !state.crmCache[personId]) {
      showToast('資料還在載入，等一下再按');
      return;
    }

    var text = buildPersonAiSummary(personId);
    if (!text) {
      showToast('找不到這個人的資料');
      return;
    }

    var done = function() { showToast('已複製，可以貼到 AI 問答'); };
    var fallback = function() {
      var box = document.createElement('textarea');
      box.value = text;
      document.body.appendChild(box);
      box.select();
      var copied = document.execCommand('copy');
      box.remove();
      if (copied) done(); else showAlert(text);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  function getPersonDetailSequence() {
    var filtered = getFilteredPeople();
    var currentId = state.currentPersonDetailId;

    if (filtered.some(function(person) { return person.personId === currentId; })) {
      return filtered;
    }

    return state.people || [];
  }

  function navigatePersonDetail(direction) {
    var list = getPersonDetailSequence();
    if (!list.length || !state.currentPersonDetailId) return;

    var index = list.findIndex(function(person) {
      return person.personId === state.currentPersonDetailId;
    });

    if (index < 0) return;

    var nextIndex = index + direction;
    if (nextIndex < 0) nextIndex = list.length - 1;
    if (nextIndex >= list.length) nextIndex = 0;

    if (!list[nextIndex] || list[nextIndex].personId === state.currentPersonDetailId) return;

    renderPersonDetail(list[nextIndex].personId);
  }

  function isSwipeIgnoredTarget(target) {
    return Boolean(target && target.closest && target.closest('button, a, input, select, textarea, .quick-followup-drawer, .menu-panel'));
  }

  function handlePersonDetailTouchStart(event) {
    if (!event.touches || !event.touches.length || isSwipeIgnoredTarget(event.target)) {
      state.personSwipe = null;
      return;
    }

    state.personSwipe = {
      x: event.touches[0].clientX,
      y: event.touches[0].clientY,
      time: Date.now()
    };
  }

  function handlePersonDetailTouchEnd(event) {
    var start = state.personSwipe;
    state.personSwipe = null;

    if (!start || !event.changedTouches || !event.changedTouches.length || isSwipeIgnoredTarget(event.target)) return;

    var end = event.changedTouches[0];
    var dx = end.clientX - start.x;
    var dy = end.clientY - start.y;

    if (Math.abs(dx) < 72 || Math.abs(dx) < Math.abs(dy) * 1.4 || Date.now() - start.time > 900) return;

    navigatePersonDetail(dx < 0 ? 1 : -1);
  }

  function setPersonDetailTab(tab, personId) {
    state.personDetailTab = tab || 'overview';
    if (state.personDetailTab === 'handbook') {
      state.handbookTab = state.handbookTab || 'own';
    }
    renderPersonDetail(personId || state.currentPersonDetailId);
  }

  function renderPersonDetailTabs(activeTab) {
    var tabs = [
      { key: 'overview', label: '總覽' },
      { key: 'handbook', label: '手帳' },
      { key: 'water', label: '淨水器' },
      { key: 'event', label: '活動' }
    ];

    return '<nav class="person-detail-tabs">' + tabs.map(function(tab) {
      return '<button type="button" class="person-detail-tab ' + (activeTab === tab.key ? 'active' : '') + '" onclick="setPersonDetailTab(\'' + tab.key + '\')">' + escapeHtml(tab.label) + '</button>';
    }).join('') + '</nav>';
  }

  function renderPersonDetailTabContent(person, waters, mapUrl, amwayDisplay, categories) {
    if (state.personDetailTab === 'handbook') {
      return renderPersonHandbookTab(person);
    }

    if (state.personDetailTab === 'event') {
      return renderPersonEventTab(person);
    }

    if (state.personDetailTab === 'water') {
      return renderPersonWaterTab(person, waters);
    }

    return renderPersonOverviewTab(person, mapUrl, amwayDisplay, categories);
  }

  function renderPersonOverviewTab(person, mapUrl, amwayDisplay, categories) {
    return '' +
        '<div class="person-context-actions"><button type="button" class="btn primary" onclick="openQuickFollowupDrawer(\''+escapeJs(person.personId)+'\')">＋ 記一筆</button><button type="button" class="btn secondary" onclick="renderPersonForm(\''+escapeJs(person.personId)+'\')">編輯資料</button></div>' +
        '<section class="info-card">' +
          '<div class="info-title">基本資料</div>' +
          infoRow('姓名', person.name) +
          infoRow('安麗編號', amwayDisplay) +
          infoRow('電話', person.phone) +
          infoRow('身分', person.identityType) +
          infoRow('名單等級', person.abcGrade ? renderAbcBadge(person.abcGrade) + ' ' + escapeHtml(person.abcGrade) + ' 級名單' : '未分級', Boolean(person.abcGrade)) +
          infoRow('最近聯絡', renderPersonActivityDetail(person), true) +
          infoRow('個人分類', categories.length ? categories.join('、') : '') +
        '</section>' +

        '<section class="info-card">' +
          '<div class="info-title">推薦資料</div>' +
          infoRow('推薦人', person.sponsorId ? renderPersonInlineLink(person.sponsorId, person.sponsorName || '未命名') : person.sponsorName, Boolean(person.sponsorId)) +
          infoRow('加入日期', person.joinedDate) +
        '</section>' +

        '<section class="info-card">' +
          '<div class="info-title">地址</div>' +
          infoRow('地址', person.address) +
          (mapUrl ? '<div class="card-actions"><a class="btn primary full" href="' + mapUrl + '" target="_blank">開啟導航</a></div>' : '') +
        '</section>' +

        renderPersonScheduleCard(person.personId) +

        '<section class="profile-section">' +
          '<div id="customerBackgroundHeading">' + renderProfileSectionHeading('客戶背景', '新增', "renderCustomerBackgroundForm('" + escapeJs(person.personId) + "')") + '</div>' +
          '<div id="customerBackgroundBox" class="profile-section-content profile-empty">讀取中...</div>' +
        '</section>' +

        '<section class="profile-section event-overview-section">' +
          renderPersonEventHeading(person.personId, '活動 / 特惠') +
          '<div id="eventMiniBox" class="event-mini-box">讀取中...</div>' +
        '</section>' +

        '<section class="profile-section">' +
          renderProfileSectionHeading('備註', person.note ? '編輯' : '新增', "openPersonNoteEditor('" + escapeJs(person.personId) + "')") +
          '<div class="profile-section-content ' + (person.note ? 'profile-note' : 'profile-empty') + '">' + escapeHtml(person.note || '尚未填寫備註。') + '</div>' +
        '</section>' +

        '<div class="card-actions">' +
          '<button class="btn secondary full" onclick="renderPersonForm(\'' + escapeJs(person.personId) + '\')">編輯資料</button>' +
        '</div>';
  }

  // 這個人接下來被排在哪幾格。只列今天以後的——
  // 過去的排程屬於歷史，手帳才是記錄發生過什麼的地方。
  function renderPersonScheduleCard(personId) {
    var bundle = state.crmBundle || {};
    var items = (bundle.schedulesByPerson || {})[personId] || [];

    // 卡片永遠在。只在有資料時才顯示的話，「還沒排」會跟
    // 「沒有這個功能」長得一樣，而且永遠排不了第一筆。
    return '<section class="profile-section person-sched">' +
        renderProfileSectionHeading('排定的行程', '新增',
          "openScheduleForPerson('" + escapeJs(personId) + "')") +
        (items.length ? '' : '<div class="profile-empty">還沒排行程。</div>') +
        items.map(function(item) {
          var mark = item.status === 'done' ? '✓' : (item.status === 'undone' ? '✕' : '');
          // 點自己的行程就直接改那一筆。跳去「那一格」的清單
          // 會離開這個人，而且還要再點一次才進得去。
          return '<button type="button" class="person-sched-row' +
              (item.status ? ' is-' + item.status : '') + '"' +
              ' onclick="openScheduleEditor(\'' + escapeJs(item.date) + '\', \'' +
              escapeJs(item.slot) + '\', \'' + escapeJs(item.scheduleId) + '\')">' +
              '<span class="person-sched-when">' +
                escapeHtml(formatScheduleWhen(item.date)) + ' ' + escapeHtml(item.slot) +
              '</span>' +
              '<span class="person-sched-what">' +
                (mark ? '<span class="person-sched-mark">' + mark + '</span>' : '') +
                escapeHtml(item.title) +
              '</span>' +
              (item.note
                ? '<span class="person-sched-note">' + escapeHtml(item.note) + '</span>'
                : '') +
            '</button>';
        }).join('') +
      '</section>';
  }

  // 從人員頁排一件事：日期預設今天，對象先填好。
  function openScheduleForPerson(personId) {
    openScheduleEditor(getTodayText(), '晚上', '', personId);
  }

  // 「10/1（三）」。年份同一年就不寫，手機上省一行。
  function formatScheduleWhen(dateText) {
    var parts = String(dateText || '').split('-');
    if (parts.length !== 3) return dateText || '';
    var date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var text = Number(parts[1]) + '/' + Number(parts[2]) +
      '（' + SCHEDULE_WEEKDAYS[date.getDay()] + '）';
    return date.getFullYear() === new Date().getFullYear()
      ? text : parts[0] + ' ' + text;
  }

  function renderPersonHandbookTab(person) {
    return '' +
      '<section class="info-card crm-card handbook-card">' +
        '<div class="info-title">手帳</div>' +
        '<div class="detail-subtitle">跟進紀錄與 @ 提及都會整理在這裡。</div>' +
        '<div class="card-actions">' +
          '<button type="button" class="btn primary" onclick="openQuickFollowupDrawer(\'' + escapeJs(person.personId) + '\')">快速記一筆</button>' +
        '</div>' +
        '<div id="followupBox" class="note-box">讀取中...</div>' +
      '</section>';
  }

  function renderPersonWaterTab(person, waters) {
    return '' +
      '<section class="info-card">' +
        '<div class="info-title">淨水器</div>' +
        (waters.length ? waters.map(renderWaterSummaryItem).join('') : '<div class="note-box">尚無淨水器紀錄</div>') +
        '<div class="card-actions">' +
          '<button class="btn secondary" onclick="renderWaterForm(\'\', \'' + escapeJs(person.personId) + '\')">新增淨水器</button>' +
        '</div>' +
      '</section>';
  }

  function renderPersonInlineLink(personId, name, labelHtml) {
    if (!personId) return labelHtml || escapeHtml(name || '');

    return '<button type="button" class="person-link" onclick="renderPersonDetail(\'' + escapeJs(personId) + '\')">' +
      (labelHtml || escapeHtml(name || '未命名')) +
    '</button>';
  }

  function renderSponsorLink(person) {
    if (!person || !person.sponsorId) return escapeHtml(person && person.sponsorName ? person.sponsorName : '');
    return renderPersonInlineLink(person.sponsorId, person.sponsorName || '未命名');
  }

  function renderRelationshipGraphPage(personId) {
    personId = personId || state.graphFocusPersonId || state.currentPersonDetailId || (state.people[0] && state.people[0].personId) || '';

    var person = state.people.find(function(item) {
      return item.personId === personId;
    });

    if (!person) {
      handleError(new Error('找不到圖譜中心人員'));
      return;
    }

    state.graphFocusPersonId = personId;

    document.getElementById('app').innerHTML =
      '<main class="app-shell graph-page-shell app-transition">' +
        renderTopBar('關係圖譜') +
        '<div class="back-row"><button class="back-button" onclick="renderHome()">＜ 返回名單</button></div>' +
        '<section class="detail-title-card compact">' +
          '<div class="detail-name">' + escapeHtml(person.name || '未命名') + '</div>' +
          '<div class="detail-subtitle">只看關係，不在這裡修改資料。</div>' +
        '</section>' +
        '<section class="settings-card graph-switch-card">' +
          '<div class="info-title">選擇中心人物</div>' +
          personPickerField('中心人物', 'graphCenterId', personId, '') +
          '<div class="card-actions">' +
            '<button class="btn primary full" onclick="switchRelationshipGraphCenter()">查看此人的關係網</button>' +
          '</div>' +
        '</section>' +
        '<section class="info-card graph-card">' +
          '<div id="relationshipGraphBox">' + renderRelationshipGraph(state.graphCache[personId], personId) + '</div>' +
        '</section>' +
        renderBottomNav('home') +
      '</main>';

    if (state.graphCache[personId] && Date.now() - (state.graphCacheTimes[personId] || 0) < 180000) {
      return;
    }

    serverRun()
      .withSuccessHandler(function(graph) {
        if (state.graphFocusPersonId !== personId) return;
        state.graphCache[personId] = graph || {};
        state.graphCacheTimes[personId] = Date.now();
        var box = document.getElementById('relationshipGraphBox');
        if (box) box.innerHTML = renderRelationshipGraph(graph, personId);
      })
      .withFailureHandler(function(error) {
        var box = document.getElementById('relationshipGraphBox');
        if (box) box.innerHTML = '<div class="error-card">圖譜讀取失敗：' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>';
      })
      .getRelationshipGraphForWeb(personId);
  }

  function switchRelationshipGraphCenter() {
    var select = document.querySelector('select[name="graphCenterId"]');
    if (!select || !select.value) return;
    renderRelationshipGraphPage(select.value);
  }

  function renderRelationshipGraph(graph, centerId) {
    if (!graph || !graph.nodes) {
      return '<div class="graph-loading">讀取圖譜中...</div>';
    }

    var layout = buildRelationshipGraphLayout(graph.nodes || [], graph.edges || [], centerId || graph.centerId);

    return '' +
      '<div class="relationship-graph" style="height:' + layout.height + 'px;">' +
        '<svg class="relationship-link-layer" viewBox="0 0 ' + layout.width + ' ' + layout.height + '">' +
          layout.edges.map(function(edge) {
            return '<line x1="' + edge.x1 + '" y1="' + edge.y1 + '" x2="' + edge.x2 + '" y2="' + edge.y2 + '"></line>';
          }).join('') +
        '</svg>' +
        layout.nodes.map(function(node) {
          return '' +
            '<button class="relationship-node ' + escapeHtml(node.role || '') + '" style="left:' + (node.x - 42) + 'px;top:' + (node.y - 42) + 'px;" onclick="renderPersonDetail(\'' + escapeJs(node.id) + '\')">' +
              '<span>' + escapeHtml(shortNodeName(node.name || '未命名')) + '</span>' +
              '<strong>' + escapeHtml(node.name || '未命名') + '</strong>' +
              '<em>' + escapeHtml(node.role === 'center' ? '中心' : node.identityType || '') + '</em>' +
            '</button>';
        }).join('') +
      '</div>' +
      '<div class="relation-list graph-edge-list">' +
        ((graph.edges || []).length ? (graph.edges || []).map(function(edge) {
          var from = findGraphNode(graph.nodes, edge.from);
          var to = findGraphNode(graph.nodes, edge.to);
          return '' +
            '<div class="relation-row">' +
              '<div>' +
                '<div class="relation-label">' + escapeHtml(edge.type || '關係') + '</div>' +
                '<div class="person-meta">' + escapeHtml(from ? from.name : edge.from) + ' ↔ ' + escapeHtml(to ? to.name : edge.to) + '</div>' +
                (edge.note ? '<div class="person-meta">' + escapeHtml(edge.note) + '</div>' : '') +
              '</div>' +
            '</div>';
        }).join('') : '<div class="small-empty">目前沒有圖譜連線。</div>') +
      '</div>';
  }

  function buildRelationshipGraphLayout(nodes, edges, centerId) {
    var width = 520;
    var height = Math.max(360, 220 + Math.ceil(Math.max(nodes.length - 1, 0) / 6) * 90);
    var centerX = width / 2;
    var centerY = Math.min(165, height / 2);
    var radius = Math.min(190, Math.max(118, 70 + nodes.length * 7));
    var placed = [];
    var map = {};
    var outer = nodes.filter(function(node) { return node.id !== centerId; });

    nodes.forEach(function(node) {
      var copy = copyObject(node);

      if (node.id === centerId) {
        copy.x = centerX;
        copy.y = centerY;
      } else {
        var index = outer.findIndex(function(item) { return item.id === node.id; });
        var angle = -Math.PI / 2 + (Math.PI * 2 * index / Math.max(outer.length, 1));
        copy.x = centerX + Math.cos(angle) * radius;
        copy.y = centerY + Math.sin(angle) * radius;
      }

      placed.push(copy);
      map[copy.id] = copy;
    });

    return {
      width: width,
      height: height,
      nodes: placed,
      edges: (edges || []).map(function(edge) {
        var from = map[edge.from];
        var to = map[edge.to];
        if (!from || !to) return null;
        return {
          x1: from.x,
          y1: from.y,
          x2: to.x,
          y2: to.y
        };
      }).filter(Boolean)
    };
  }

  function findGraphNode(nodes, id) {
    return (nodes || []).find(function(node) {
      return String(node.id) === String(id);
    });
  }


  // 開 App 後在背景一次抓完所有人的 CRM 資料，之後切人就不用再連伺服器。
  var crmRevision = 0;
  var crmBundleLoading = false;
  var crmBundleError = false;
  var crmRefreshTimer = null;

  function refreshTodoCard() {
    var card = document.querySelector('.todo-card');
    if (card) card.outerHTML = renderTodoCard();
  }

  function invalidateCrmBundle() {
    crmRevision += 1;
    state.crmBundleLoadedAt = 0;
    state.handbookTimeline = null;
    clearTimeout(crmRefreshTimer);
    crmRefreshTimer = setTimeout(function() { loadCrmBundle(); }, 300);
  }

  document.addEventListener('visibilitychange', function() {
    if (!document.hidden) loadCrmBundle();
  });

  function loadCrmBundle(force) {
    if (crmBundleLoading) return;
    if (!force && state.crmBundleLoadedAt && Date.now() - state.crmBundleLoadedAt < CRM_CACHE_TTL) return;
    crmBundleLoading = true;
    crmBundleError = false;
    var revision = crmRevision;
    var startedAt = Date.now();
    serverRun(false)
      .withSuccessHandler(function(bundle) {
        crmBundleLoading = false;
        if (revision !== crmRevision) { loadCrmBundle(true); return; }
        applyCrmBundle(bundle, startedAt);
        clearTimeout(crmRefreshTimer);
        crmRefreshTimer = setTimeout(function() {
          if (!document.hidden) loadCrmBundle();
        }, CRM_CACHE_TTL + 20);

        // 待辦與活躍度都是靠整包資料算的，載完要把首頁補上。
        var todoCard = document.querySelector('.todo-card');
        if (todoCard) todoCard.outerHTML = renderTodoCard();
        if (document.getElementById('personList')) refreshPersonList();

        // 灌完快取後，如果正停在某個人的頁面就直接重畫一次。
        if (state.currentPersonDetailId) {
          var profile = state.crmCache[state.currentPersonDetailId];
          if (profile) {
            renderCustomerBackgroundBox(profile);
            renderFollowupBox(profile);
            renderEventMiniBox(profile);
          }

          var events = state.personEventsCache[state.currentPersonDetailId];
          if (events && state.personDetailTab === 'event') renderPersonEventBox(events);
        }
      })
      .withFailureHandler(function() {
        crmBundleLoading = false;
        if (revision !== crmRevision) { loadCrmBundle(true); return; }
        crmBundleError = true;
        refreshTodoCard();
        if (state.currentPersonDetailId && (state.personDetailTab === 'overview' || state.personDetailTab === 'handbook')) loadCustomerProfile(state.currentPersonDetailId, true);
      })
      .getCrmBundleForWeb();
  }

  function applyCrmBundle(bundle, startedAt) {
    if (!bundle) return;

    var now = Date.now();
    var backgrounds = bundle.backgrounds || {};
    var followups = bundle.followupsByPerson || {};
    var mentions = bundle.mentionsByPerson || {};
    var invites = bundle.invitesByPerson || {};
    var events = bundle.events || [];

    state.crmBundle = bundle;
    state.crmBundleLoadedAt = now;
    if (bundle.timeline) {
      state.handbookTimeline = bundle.timeline;
      state.handbookTimelineLoadedAt = now;
      var timelineBox = document.getElementById('handbookTimelineBox');
      if (timelineBox) timelineBox.innerHTML = renderHandbookTimelineList();
    }

    // 手帳頁如果正開著，資料載完要把「下回要做的事」重畫一次，
    // 不然它會一直停在「正在讀取跟進資料…」。
    var board = document.getElementById('nextActionBoard');
    if (board) board.innerHTML = renderNextActionBoard();
    var doneSlot = document.getElementById('doneBoardSlot');
    if (doneSlot) doneSlot.innerHTML = renderDoneBoard();
    refreshHandbookTodoCount();

    // 人員頁的「排定的行程」也是從這個 bundle 來的。
    // 剛排完一件事就回到人員頁時，bundle 還在路上，
    // 不補畫的話那一筆不會出現，使用者會以為沒存進去。
    var sched = document.querySelector('.person-sched');
    if (sched && state.currentPersonDetailId) {
      sched.outerHTML = renderPersonScheduleCard(state.currentPersonDetailId);
    }

    state.people.forEach(function(person) {
      var id = person.personId;
      if (!id) return;

      if (!startedAt || (state.crmCacheTimes[id] || 0) <= startedAt) {
      state.crmCache[id] = {
        success: true,
        personId: id,
        name: person.name,
        background: backgrounds[id] || { personId: id },
        followups: followups[id] || [],
        mentions: mentions[id] || [],
        eventInvites: invites[id] || []
      };
      state.crmCacheTimes[id] = now;
      }
      if (startedAt && (state.personEventsCacheTimes[id] || 0) > startedAt) return;

      var invitedMap = {};
      (invites[id] || []).forEach(function(item) {
        invitedMap[String(item.eventId)] = item;
      });

      state.personEventsCache[id] = {
        success: true,
        personId: id,
        name: person.name,
        events: events.map(function(event) {
          var invite = invitedMap[String(event.eventId)] || null;

          return {
            eventId: event.eventId,
            type: event.type,
            name: event.name,
            startDate: event.startDate,
            endDate: event.endDate,
            note: event.note,
            expired: event.expired,
            resultOptions: event.resultOptions,
            invited: Boolean(invite),
            resultStatus: invite ? invite.resultStatus : '',
            inviteNote: invite ? invite.note : ''
          };
        })
      };
      state.personEventsCacheTimes[id] = now;
    });
  }

  var profileLoads = {};
  function loadCustomerProfile(personId, forceReload) {
    if (!personId) return;

    var cached = state.crmCache[personId];
    var cacheAge = Date.now() - (state.crmCacheTimes[personId] || 0);

    if (cached && !forceReload) {
      renderCustomerBackgroundBox(cached);
      renderFollowupBox(cached);
      renderEventMiniBox(cached);

      if (cacheAge < CRM_CACHE_TTL && !cached._needsRefresh) {
        return;
      }
    } else {
      var bg = document.getElementById('customerBackgroundBox');
      var fu = document.getElementById('followupBox');
      if (bg) bg.innerHTML = '<div class="note-box">讀取中...</div>';
      if (fu) fu.innerHTML = '<div class="note-box">讀取中...</div>';
    }

    if (profileLoads[personId] || (crmBundleLoading && !forceReload)) return;
    profileLoads[personId] = true;

    var token = String(Date.now()) + '-' + Math.random();
    state.crmRequestTokens[personId] = token;
    var requestRevision = crmRevision;

    var slowTimer = window.setTimeout(function() {
      if (state.currentPersonDetailId !== personId) return;
      if (state.crmRequestTokens[personId] !== token) return;
      renderCustomerProfileSlowNotice(personId, Boolean(cached));
    }, 6000);

    serverRun()
      .withSuccessHandler(function(profile) {
        delete profileLoads[personId];
        window.clearTimeout(slowTimer);
        if (requestRevision !== crmRevision) {
          if (state.currentPersonDetailId === personId) loadCustomerProfile(personId, true);
          return;
        }
        if (state.crmRequestTokens[personId] !== token) return;

        state.crmCache[personId] = profile || { personId: personId, background: {}, followups: [] };
        state.crmCacheTimes[personId] = Date.now();
        if (state.currentPersonDetailId !== personId) return;
        renderCustomerBackgroundBox(state.crmCache[personId]);
        renderFollowupBox(state.crmCache[personId]);
        renderEventMiniBox(state.crmCache[personId]);
      })
      .withFailureHandler(function(error) {
        delete profileLoads[personId];
        window.clearTimeout(slowTimer);
        if (state.currentPersonDetailId !== personId) return;

        var message = error && error.message ? error.message : String(error);
        var bg = document.getElementById('customerBackgroundBox');
        var fu = document.getElementById('followupBox');
        var retry = '<div class="card-actions"><button class="btn secondary" onclick="loadCustomerProfile(\'' + escapeJs(personId) + '\', true)">重新讀取</button></div>';
        if (bg && !cached) bg.innerHTML = '<div class="error-card">讀取客戶背景失敗：' + escapeHtml(message) + '</div>' + retry;
        if (fu && !cached) fu.innerHTML = '<div class="error-card">讀取跟進紀錄失敗：' + escapeHtml(message) + '</div>' + retry;
        if (cached) showToast('CRM 更新失敗，已保留快取資料');
      })
      .getCustomerProfileForWeb(personId);
  }

  function renderCustomerProfileSlowNotice(personId, hasCache) {
    var retry = '<div class="card-actions"><button class="btn secondary" onclick="loadCustomerProfile(\'' + escapeJs(personId) + '\', true)">重新讀取</button></div>';
    var message = hasCache
      ? '<div class="note-box">正在背景更新資料，畫面先顯示上次讀取內容。</div>'
      : '<div class="note-box">讀取比較久，可以先看其他資料，或點重新讀取。</div>';

    var bg = document.getElementById('customerBackgroundBox');
    var fu = document.getElementById('followupBox');

    if (bg && !hasCache) bg.innerHTML = message + retry;
    if (fu && !hasCache) fu.innerHTML = message + retry;
    if (hasCache) showToast('CRM 仍在背景更新中');
  }


  function renderEventMiniBox(profile) {
    var box = document.getElementById('eventMiniBox');
    if (!box) return;

    var invites = (profile && profile.eventInvites) || [];

    if (!invites.length) {
      box.innerHTML = '<div class="event-mini-empty">還沒有邀約紀錄。</div>';
      return;
    }

    box.innerHTML = '' +
      (invites.length > 1 ? '<div class="event-mini-summary">' + invites.length + ' 筆邀約</div>' : '') +
      '<div class="event-mini-list">' +
        invites.map(function(item) {
          return '' +
            '<button type="button" class="event-mini-chip" onclick="openPersonInviteDialog(\'' + escapeJs((profile && profile.personId) || state.currentPersonDetailId) + '\',\'' + escapeJs(item.eventId) + '\')" title="修改登記">' +
              '<span class="event-mini-top"><strong title="' + escapeHtml(item.eventName || '未命名') + '">' + escapeHtml(item.eventName || '未命名') + '</strong>' +
              '<span class="event-mini-status ' + getEventMiniClass(item.resultStatus) + '">' + escapeHtml(item.resultStatus || '未登記') + '</span></span>' +
              ((shortEventDate(item.updatedAt) || item.note) ? '<span class="event-mini-subline">' +
                (shortEventDate(item.updatedAt) ? '<span class="event-mini-date">更新 ' + escapeHtml(shortEventDate(item.updatedAt)) + '</span>' : '') +
                (item.note ? '<span class="event-mini-note" title="' + escapeHtml(item.note) + '">' + escapeHtml(item.note) + '</span>' : '') +
              '</span>' : '') +
            '</button>';
        }).join('') +
      '</div>';
  }

  function getEventMiniClass(status) {
    if (status === '考慮中') return 'considering';
    if (status === '不參加' || status === '拒絕') return 'declined';
    if (status === '參加' || status === '有來' || status === '有買') return 'done';
    if (status === '要參加但沒來' || status === '沒來' || status === '沒買') return 'missed';
    return '';
  }

  function shortEventDate(value) {
    var match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? match[2] + '/' + match[3] : '';
  }

  function renderCustomerBackgroundBox(profile) {
    var box = document.getElementById('customerBackgroundBox');
    if (!box) return;

    var bg = profile.background || {};
    var hasAny = bg.familyBackground || bg.workStatus || bg.healthStatus || bg.relationshipStatus || bg.needsPainPoints || bg.importantNotes;
    var heading = document.getElementById('customerBackgroundHeading');
    if (heading) heading.innerHTML = renderProfileSectionHeading('客戶背景', hasAny ? '編輯' : '新增', "renderCustomerBackgroundForm('" + escapeJs(profile.personId) + "')");
    box.className = 'profile-section-content';

    box.innerHTML = '' +
      (hasAny ?
        '<div class="crm-summary-list">' +
          crmLine('家庭背景', bg.familyBackground) +
          crmLine('工作 / 經濟狀況', bg.workStatus) +
          crmLine('健康 / 生活狀況', bg.healthStatus) +
          crmLine('關係 / 人脈狀況', bg.relationshipStatus) +
          crmLine('需求與痛點', bg.needsPainPoints) +
          crmLine('重要提醒', bg.importantNotes) +
        '</div>' :
        '<div class="profile-empty">尚未建立客戶背景。</div>');
  }

  function crmLine(label, value) {
    if (!value) return '';
    return '<div class="crm-line"><div class="info-label">' + escapeHtml(label) + '</div><div class="note-box">' + escapeHtml(value) + '</div></div>';
  }

  function renderFollowupBox(profile) {
    var box = document.getElementById('followupBox');
    if (!box) return;

    var followups = profile.followups || [];
    var mentions = profile.mentions || [];
    var active = state.handbookTab || 'own';
    var list = active === 'mentions' ? mentions : followups;

    box.innerHTML = '' +
      renderHandbookTabs(active, followups.length, mentions.length, profile.personId) +
      '<div class="journal-list">' +
        (list.length ? list.map(function(item) {
          return renderFollowupItem(item, { mention: active === 'mentions' });
        }).join('') : '<div class="note-box">' + (active === 'mentions' ? '目前沒有其他紀錄提到這個人。' : '尚無跟進紀錄。') + '</div>') +
      '</div>' +
      '<div class="card-actions"><button class="btn primary" onclick="renderFollowupForm(\'' + escapeJs(profile.personId) + '\')">新增跟進紀錄</button></div>';
  }

  function renderHandbookTabs(active, followupCount, mentionCount, personId) {
    return '' +
      '<div class="handbook-tabs">' +
        '<button type="button" class="handbook-tab ' + (active === 'own' ? 'active' : '') + '" onclick="setHandbookTab(\'own\', \'' + escapeJs(personId) + '\')">他的手帳 <span>' + followupCount + '</span></button>' +
        '<button type="button" class="handbook-tab ' + (active === 'mentions' ? 'active' : '') + '" onclick="setHandbookTab(\'mentions\', \'' + escapeJs(personId) + '\')">被提及 <span>' + mentionCount + '</span></button>' +
      '</div>';
  }

  function setHandbookTab(tab, personId) {
    state.handbookTab = tab || 'own';
    var profile = state.crmCache[personId] || { personId: personId, background: {}, followups: [], mentions: [] };
    renderFollowupBox(profile);
  }

  function renderFollowupItem(item, options) {
    options = options || {};
    var taggedPeople = extractTaggedPeople(item.content || '');
    var ownerPersonId = item.personId || state.currentPersonDetailId;
    var focusPersonId = options.mention ? state.currentPersonDetailId : ownerPersonId;

    return '' +
      '<div class="followup-item journal-entry">' +
        '<div class="settings-name">' + escapeHtml(item.followupDate || '未填日期') + '｜' + escapeHtml(item.method || '跟進') + '</div>' +
        (options.mention && item.personId ? '<div class="journal-source">來自 ' + renderPersonInlineLink(item.personId, item.name || '未命名') + ' 的手帳</div>' : '') +
        '<div class="note-box journal-content">' + renderTaggedText(item.content || '') + '</div>' +
        renderNextActionLine(item) +
        '<div class="tag-row">' +
          (item.resultStatus ? '<span class="tag blue">' + escapeHtml(item.resultStatus) + '</span>' : '') +
          (item.nextDate ? '<span class="tag yellow">下次：' + escapeHtml(item.nextDate + (item.nextTime ? ' ' + item.nextTime : '')) + '</span>' : '') +
          (item.calendarEventId ? '<span class="tag green">已加日曆</span>' : '') +
        '</div>' +
        (taggedPeople.length ? '<div class="mention-chip-row">' + taggedPeople.map(function(person) {
          return renderMentionChip(person);
        }).join('') + '</div>' : '') +
        '<div class="card-actions journal-actions">' +
          '<button type="button" class="btn secondary" onclick="renderFollowupForm(\'' + escapeJs(ownerPersonId) + '\', \'' + escapeJs(item.followupId || '') + '\')">編輯</button>' +
          '<button type="button" class="btn danger" onclick="deleteFollowupFromItem(\'' + escapeJs(item.followupId || '') + '\', \'' + escapeJs(focusPersonId) + '\')">刪除</button>' +
        '</div>' +
      '</div>';
  }

  function deleteFollowupFromItem(followupId, personId) {
    if (!followupId) return handleActionError(new Error('缺少手帳編號'));

    showConfirm('確定要刪除這則手帳嗎？', function() {
      showToast('正在刪除手帳...');

      serverRun()
        .withSuccessHandler(function(result) {
          refreshState(result);
          showToast(result.message || '手帳已刪除');
          refreshCurrentView('renderPersonDetail', [personId || state.currentPersonDetailId]);
        })
        .withFailureHandler(handleActionError)
        .deleteFollowupForWeb(followupId, personId || state.currentPersonDetailId);
    }, { danger: true, confirmText: '刪除' });
  }

  function renderTaggedText(value) {
    var text = String(value || '');
    var pattern = /\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g;
    var result = '';
    var lastIndex = 0;
    var match;

    while ((match = pattern.exec(text)) !== null) {
      result += escapeHtml(text.slice(lastIndex, match.index));

      var target = match[1] || '';
      var alias = match[2] || target;
      var person = findPersonByTagTarget(target);

      if (person) {
        result += '<button type="button" class="person-link mention-link" onclick="renderPersonDetail(\'' + escapeJs(person.personId) + '\')">@' + escapeHtml(alias || person.name || '未命名') + '</button>';
      } else {
        result += '<span class="mention-text">@' + escapeHtml(alias) + '</span>';
      }

      lastIndex = pattern.lastIndex;
    }

    result += escapeHtml(text.slice(lastIndex));
    return result.replace(/\n/g, '<br>');
  }

  function extractTaggedPeople(value) {
    var text = String(value || '');
    var pattern = /\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g;
    var people = [];
    var seen = {};
    var match;

    while ((match = pattern.exec(text)) !== null) {
      var person = findPersonByTagTarget(match[1] || '');
      if (person && !seen[person.personId]) {
        seen[person.personId] = true;
        people.push(person);
      }
    }

    return people;
  }

  function renderMentionChip(person) {
    return '<button type="button" class="mention-chip" onclick="renderPersonDetail(\'' + escapeJs(person.personId) + '\')">@' + escapeHtml(person.name || '未命名') + '</button>';
  }

  function findPersonByTagTarget(target) {
    var key = String(target || '').trim();
    if (!key) return null;

    var byId = state.people.find(function(person) {
      return String(person.personId || '') === key;
    });
    if (byId) return byId;

    var matches = state.people.filter(function(person) {
      return String(person.name || '').trim() === key;
    });

    return matches.length === 1 ? matches[0] : null;
  }

  function renderCustomerBackgroundForm(personId) {
    beginFullForm('renderCustomerBackgroundForm', [personId]);
    var requestRevision = crmRevision;
    var person = state.people.find(function(p) { return p.personId === personId; });
    if (!person) return handleError(new Error('找不到此人員資料'));

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('客戶背景') +
        '<div class="back-row"><button class="back-button" onclick="renderPersonDetail(\'' + escapeJs(personId) + '\')">＜ 返回</button></div>' +
        '<div class="form-title">客戶背景｜' + escapeHtml(person.name) + '</div>' +
        '<form class="form-card" onsubmit="submitCustomerBackgroundForm(event)">' +
          '<input type="hidden" name="personId" value="' + escapeHtml(personId) + '">' +
          '<div id="backgroundFormFields" data-person-id="'+escapeHtml(personId)+'"><div class="note-box">讀取中...</div></div>' +
          '<div class="form-actions">' +
            '<button type="button" class="btn secondary" onclick="renderPersonDetail(\'' + escapeJs(personId) + '\')">取消</button>' +
            '<button type="submit" class="btn primary">儲存背景</button>' +
          '</div>' +
        '</form>' +
        renderBottomNav('home') +
      '</main>';

    if (state.crmCache[personId]) {
      fillCustomerBackgroundForm(state.crmCache[personId]);
      if (Date.now() - (state.crmCacheTimes[personId] || 0) < CRM_CACHE_TTL && !state.crmCache[personId]._needsRefresh) return;
    }

    serverRun()
      .withSuccessHandler(function(profile) {
        if (requestRevision !== crmRevision) return;
        if (profile && profile.personId) {
          state.crmCache[profile.personId] = profile;
          state.crmCacheTimes[profile.personId] = Date.now();
        }
        var fields = document.getElementById('backgroundFormFields');
        if (fields && fields.dataset.personId === personId && !fields.querySelector('textarea')) fillCustomerBackgroundForm(profile);
      })
      .withFailureHandler(handleActionError)
      .getCustomerProfileForWeb(personId);
  }

  function fillCustomerBackgroundForm(profile) {
    var bg = (profile && profile.background) || {};
    var box = document.getElementById('backgroundFormFields');
    if (!box) return;

    box.innerHTML = '' +
      textareaField('家庭背景', 'familyBackground', bg.familyBackground) +
      textareaField('工作 / 經濟狀況', 'workStatus', bg.workStatus) +
      textareaField('健康 / 生活狀況', 'healthStatus', bg.healthStatus) +
      textareaField('關係 / 人脈狀況', 'relationshipStatus', bg.relationshipStatus) +
      textareaField('需求與痛點', 'needsPainPoints', bg.needsPainPoints) +
      textareaField('重要提醒', 'importantNotes', bg.importantNotes);
  }

  function submitCustomerBackgroundForm(event) {
    event.preventDefault();
    var form = event.target;
    setFormBusy(form, true, '儲存中...');
    var data = new FormData(form);
    var background = {
      personId: data.get('personId') || '',
      familyBackground: data.get('familyBackground') || '',
      workStatus: data.get('workStatus') || '',
      healthStatus: data.get('healthStatus') || '',
      relationshipStatus: data.get('relationshipStatus') || '',
      needsPainPoints: data.get('needsPainPoints') || '',
      importantNotes: data.get('importantNotes') || ''
    };

    serverRun()
      .withSuccessHandler(function(profile) {
        if (profile && profile.personId) {
          state.crmCache[profile.personId] = profile;
          state.crmCacheTimes[profile.personId] = Date.now();
        }
        showToast('客戶背景已儲存');
        finishPageForm(form, 'renderPersonDetail', [profile.personId]);
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .saveCustomerBackgroundForWeb(background);
  }

  function renderFollowupForm(personId, followupId) {
    followupId = followupId || '';
    var followup = followupId ? findFollowupInCache(followupId) : null;
    var selectedPersonId = (followup && followup.personId) || personId;
    var person = state.people.find(function(p) { return p.personId === selectedPersonId; });
    if (!person) return handleError(new Error('找不到此人員資料'));

    if (followupId && !followup) {
      showToast('找不到這則手帳，請重新讀取後再試一次');
      return renderPersonDetail(personId || state.currentPersonDetailId);
    }

    var isEditing = Boolean(followupId);
    var today = new Date();
    var todayText = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');

    var html =
      '<main class="app-shell">' +
        renderTopBar(isEditing ? '編輯手帳' : '新增跟進紀錄') +
        '<div class="back-row"><button class="back-button" onclick="renderPersonDetail(\'' + escapeJs(personId || selectedPersonId) + '\')">＜ 返回</button></div>' +
        '<div class="form-title">' + (isEditing ? '編輯手帳｜' : '新增跟進｜') + escapeHtml(person.name) + '</div>' +
        '<form class="form-card" onsubmit="submitFollowupForm(event)">' +
          '<input type="hidden" name="followupId" value="' + escapeHtml(followupId) + '">' +
          '<input type="hidden" name="originalPersonId" value="' + escapeHtml(personId || selectedPersonId) + '">' +
          (isEditing ? personPickerField('這則手帳屬於誰', 'personId', selectedPersonId, '') : '<input type="hidden" name="personId" value="' + escapeHtml(selectedPersonId) + '">') +
          dateField('跟進日期', 'followupDate', (followup && followup.followupDate) || todayText) +
          selectField('跟進方式', 'method', (followup && followup.method) || 'LINE', ['LINE', '電話', '見面', '活動', '訊息', '其他']) +
          renderFollowupContentField((followup && followup.content) || '') +
          selectField('結果狀態', 'resultStatus', (followup && followup.resultStatus) || '觀望', ['有興趣', '觀望', '下次再約', '已購買', '拒絕', '其他']) +
          '<div class="form-section-title">下回要做什麼</div>' +
          '<div class="field"><label>下回要做什麼</label>' +
            '<textarea name="nextAction" rows="2" placeholder="例如：11月約爬羊稠山、先問他要不要試喝">' +
            escapeHtml((followup && followup.nextAction) || '') + '</textarea></div>' +
          (isEditing && followup.calendarEventId ? '<div class="note-box">這則紀錄以前建立過 Google 日曆事件，那個事件還在，不會被動到。</div>' : '') +
          '<div class="form-actions">' +
            '<button type="button" class="btn secondary" onclick="renderPersonDetail(\'' + escapeJs(personId || selectedPersonId) + '\')">取消</button>' +
            '<button type="submit" class="btn primary">' + (isEditing ? '更新手帳' : '儲存跟進') + '</button>' +
          '</div>' +
        '</form>' +
        renderBottomNav('home') +
      '</main>';
    mountRecordEditor(html, (isEditing ? '編輯手帳｜' : '新增跟進｜') + person.name);
  }

  function openQuickFollowupDrawer(personId) {
    closeQuickFollowupDrawer();
    if (document.getElementById('quickFollowupDrawer')) return;

    var person = state.people.find(function(item) {
      return item.personId === personId;
    });
    if (!person) return handleActionError(new Error('找不到此人員資料'));

    var drawer = document.createElement('div');
    drawer.id = 'quickFollowupDrawer';
    drawer.className = 'quick-followup-layer';
    drawer.innerHTML =
      '<div class="quick-followup-backdrop" onclick="closeQuickFollowupDrawer()"></div>' +
      '<section class="quick-followup-drawer" role="dialog" aria-modal="true" aria-label="快速新增手帳">' +
        '<div class="drawer-handle"></div>' +
        '<div class="drawer-head">' +
          '<div>' +
            '<div class="drawer-eyebrow">快速手帳</div>' +
            '<div class="drawer-title">' + escapeHtml(person.name || '未命名') + '</div>' +
          '</div>' +
          '<button type="button" class="drawer-close" onclick="closeQuickFollowupDrawer()">×</button>' +
        '</div>' +
        '<form onsubmit="submitQuickFollowupForm(event)">' +
          '<input type="hidden" name="personId" value="' + escapeHtml(person.personId) + '">' +
          '<input type="hidden" name="followupDate" value="' + escapeHtml(getTodayText()) + '">' +
          '<input type="hidden" name="method" value="LINE">' +
          '<input type="hidden" name="resultStatus" value="觀望">' +
          '<div class="field compact-field">' +
            '<label>內容</label>' +
            '<textarea id="followupContentInput" name="content" autocomplete="off" placeholder="快速記下重點，也可以輸入 @ 標記別人" oninput="handleMentionInput(event)" onkeyup="handleMentionInput(event)" onblur="scheduleHideMentionSuggestions()" required></textarea>' +
            '<div id="mentionSuggestBox" class="mention-suggest hidden"></div>' +
          '</div>' +
          '<div class="quick-followup-options">' +
            '<button type="button" class="quick-pill active" data-method="LINE" onclick="setQuickFollowupMethod(this)">LINE</button>' +
            '<button type="button" class="quick-pill" data-method="電話" onclick="setQuickFollowupMethod(this)">電話</button>' +
            '<button type="button" class="quick-pill" data-method="見面" onclick="setQuickFollowupMethod(this)">見面</button>' +
            '<button type="button" class="quick-pill" data-method="活動" onclick="setQuickFollowupMethod(this)">活動</button>' +
          '</div>' +
          '<div class="form-actions drawer-actions">' +
            '<button type="button" class="btn secondary" onclick="expandQuickFollowup(\'' + escapeJs(person.personId) + '\')">完整表單</button>' +
            '<button type="submit" class="btn primary">儲存手帳</button>' +
          '</div>' +
        '</form>' +
      '</section>';

    document.body.appendChild(drawer);

    window.setTimeout(function() {
      var input = document.getElementById('followupContentInput');
      if (input) input.focus();
    }, 80);
  }

  function closeQuickFollowupDrawer() {
    var drawer = document.getElementById('quickFollowupDrawer');
    if (drawer) {
      var form = drawer.querySelector('form');
      if (form.dataset.busy === 'true' && !form.draftDone) return;
      if (!form.draftDone && !saveFormDraft(form)) {
        showConfirm('草稿無法保留，仍要離開？', function() { drawer.remove(); hideMentionSuggestions(); }); return;
      }
      drawer.remove();
    }
    hideMentionSuggestions();
  }

  function expandQuickFollowup(personId) {
    var drawer = document.getElementById('quickFollowupDrawer');
    var data = new FormData(drawer.querySelector('form'));
    completeFormDraft(drawer.querySelector('form'));
    closeQuickFollowupDrawer();renderFollowupForm(personId);
    var input = document.getElementById('followupContentInput');
    input.value = data.get('content') || '';
    input.form.elements.method.value = data.get('method') || 'LINE';
    saveFormDraft(input.form);
    state.formDirty = Boolean(input.value);input.focus();
  }

  function setQuickFollowupMethod(button) {
    if (!button) return;

    var drawer = document.getElementById('quickFollowupDrawer');
    if (!drawer) return;

    var methodInput = drawer.querySelector('input[name="method"]');
    if (methodInput) methodInput.value = button.dataset.method || 'LINE';

    Array.prototype.forEach.call(drawer.querySelectorAll('.quick-pill'), function(item) {
      item.classList.toggle('active', item === button);
    });
    saveFormDraft(drawer.querySelector('form'));
  }

  function submitQuickFollowupForm(event) {
    event.preventDefault();

    var form = event.target;
    setFormBusy(form, true, '儲存中...');

    var data = new FormData(form);
    var followup = {
      personId: data.get('personId') || '',
      followupDate: data.get('followupDate') || getTodayText(),
      method: data.get('method') || 'LINE',
      content: data.get('content') || '',
      resultStatus: data.get('resultStatus') || '觀望',
      nextDate: '',
      nextTime: '',
      nextAction: '',
      addToCalendar: false
    };

    serverRun()
      .withSuccessHandler(function(profile) {
        if (profile && profile.personId) {
          state.crmCache[profile.personId] = profile;
          state.crmCacheTimes[profile.personId] = Date.now();
        }
        completeFormDraft(form);
        closeQuickFollowupDrawer();
        showToast('手帳已儲存');
        refreshCurrentView('renderPersonDetail', [(profile && profile.personId) || followup.personId]);
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .saveFollowupForWeb(followup);
  }

  function findFollowupInCache(followupId) {
    var targetId = String(followupId || '');
    var found = null;

    Object.keys(state.crmCache || {}).some(function(personId) {
      var profile = state.crmCache[personId] || {};
      var list = (profile.followups || []).concat(profile.mentions || []);

      found = list.find(function(item) {
        return String(item.followupId || '') === targetId;
      }) || null;

      return Boolean(found);
    });

    return found || ((state.handbookTimeline && state.handbookTimeline.items) || []).find(function(item) { return String(item.followupId) === targetId; }) || null;
  }

  function renderFollowupContentField(value) {
    return '' +
      '<div class="field mention-field">' +
        '<label>跟進內容</label>' +
        '<textarea id="followupContentInput" name="content" autocomplete="off" oninput="handleMentionInput(event)" onkeyup="handleMentionInput(event)" onblur="scheduleHideMentionSuggestions()">' + escapeHtml(value || '') + '</textarea>' +
        '<div class="mention-help">輸入 @ 搜尋人員，點選後會插入可連結的人名。</div>' +
        '<div id="mentionSuggestBox" class="mention-suggest hidden"></div>' +
      '</div>';
  }

  function handleMentionInput(event) {
    var input = event && event.target ? event.target : document.getElementById('followupContentInput');
    if (!input) return;

    var value = input.value || '';
    var cursor = input.selectionStart || 0;
    var beforeCursor = value.slice(0, cursor);
    var atIndex = beforeCursor.lastIndexOf('@');

    if (atIndex < 0) {
      hideMentionSuggestions();
      return;
    }

    var query = beforeCursor.slice(atIndex + 1);
    if (/[\s\[\]\(\){}<>]/.test(query) || query.length > 30) {
      hideMentionSuggestions();
      return;
    }

    state.mentionContext = {
      inputId: input.id,
      start: atIndex,
      end: cursor,
      query: query
    };

    renderMentionSuggestions(query);
  }

  function renderMentionSuggestions(query) {
    var box = document.getElementById('mentionSuggestBox');
    if (!box) return;

    var q = normalizeText(query);
    var results = state.people.filter(function(person) {
      var name = person.name || '';
      return !q || normalizeText(name).indexOf(q) >= 0;
    }).slice(0, 8);

    if (!results.length) {
      box.classList.remove('hidden');
      box.innerHTML = '<div class="mention-empty">找不到符合的人員</div>';
      return;
    }

    box.classList.remove('hidden');
    box.innerHTML = results.map(function(person) {
      return '' +
        '<button type="button" class="mention-option" onmousedown="event.preventDefault()" onclick="insertMention(\'' + escapeJs(person.personId) + '\')">' +
          '<span class="mention-avatar">' + escapeHtml(getInitials(person.name || '?')) + '</span>' +
          '<span><strong>' + escapeHtml(person.name || '未命名') + '</strong><small>' + escapeHtml(getAmwayDisplay(person)) + '</small></span>' +
        '</button>';
    }).join('');
  }

  function insertMention(personId) {
    var person = state.people.find(function(item) {
      return item.personId === personId;
    });
    if (!person) return;

    var context = state.mentionContext || {};
    var input = document.getElementById(context.inputId || 'followupContentInput');
    if (!input) return;

    var value = input.value || '';
    var start = typeof context.start === 'number' ? context.start : (input.selectionStart || value.length);
    var end = typeof context.end === 'number' ? context.end : (input.selectionEnd || value.length);
    var token = '[[' + person.personId + '|' + (person.name || '未命名') + ']] ';

    input.value = value.slice(0, start) + token + value.slice(end);
    input.focus();
    input.setSelectionRange(start + token.length, start + token.length);
    saveFormDraft(input.form);
    hideMentionSuggestions();
  }

  function scheduleHideMentionSuggestions() {
    window.setTimeout(hideMentionSuggestions, 160);
  }

  function hideMentionSuggestions() {
    var box = document.getElementById('mentionSuggestBox');
    if (box) {
      box.classList.add('hidden');
      box.innerHTML = '';
    }
    state.mentionContext = null;
  }

  function submitFollowupForm(event) {
    event.preventDefault();
    var form = event.target;
    setFormBusy(form, true, '儲存中...');
    var data = new FormData(form);
    var followup = {
      followupId: data.get('followupId') || '',
      personId: data.get('personId') || '',
      followupDate: data.get('followupDate') || '',
      method: data.get('method') || '',
      content: data.get('content') || '',
      resultStatus: data.get('resultStatus') || '',
      // 日期欄位已從表單拿掉，這裡不送；後端會沿用舊值，不會洗掉以前填的。
      nextAction: data.get('nextAction') || '',
      addToCalendar: false
    };
    var originalPersonId = data.get('originalPersonId') || followup.personId;
    var isEditing = Boolean(followup.followupId);

    serverRun()
      .withSuccessHandler(function(profile) {
        if (profile && profile.personId) {
          state.crmCache[profile.personId] = profile;
          state.crmCacheTimes[profile.personId] = Date.now();
        }
        if (originalPersonId && profile && originalPersonId !== profile.personId) {
          delete state.crmCache[originalPersonId];
          delete state.crmCacheTimes[originalPersonId];
        }
        showToast(isEditing ? '手帳已更新' : (profile && profile.followups && profile.followups[0] && profile.followups[0].calendarEventId ? '跟進已儲存並加入日曆' : '跟進紀錄已儲存'));
        finishRecordEdit(form, 'renderPersonDetail', [profile.personId]);
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      [isEditing ? 'updateFollowupForWeb' : 'saveFollowupForWeb'](followup);
  }

  function renderWaterSummaryItem(water) {
    var info = getComputedWaterInfo(water);

    return '' +
      '<div class="water-summary-item">' +
        '<div class="water-title">' + escapeHtml(water.productType) + '</div>' +
        '<div class="water-meta">' + renderComputedWaterStatus(water) + '</div>' +
        '<div class="tag-row">' +
          (water.lastReplaceDate ? '<span class="tag tea">本次更換：' + escapeHtml(water.lastReplaceDate) + '</span>' : '') +
          (info.nextDate ? '<span class="tag yellow">下次更換：' + escapeHtml(info.nextDate) + '</span>' : '') +
          (info.timeText ? '<span class="tag blue">' + escapeHtml(info.timeText) + '</span>' : '') +
          (water.address ? '<span class="tag green">' + escapeHtml(water.address) + '</span>' : '') +
        '</div>' +
        '<div class="card-actions">' +
          '<button class="btn secondary" onclick="renderWaterForm(\'' + escapeJs(water.waterId) + '\')">編輯</button>' +
          '<button class="btn danger" onclick="deleteWaterRecord(\'' + escapeJs(water.waterId) + '\', \'' + escapeJs(water.ownerId || state.currentPersonDetailId || '') + '\')">刪除</button>' +
        '</div>' +
      '</div>';
  }

  function infoRow(label, value, isHtml) {
    return '' +
      '<div class="info-row">' +
        '<div class="info-label">' + escapeHtml(label) + '</div>' +
        '<div class="info-value">' + (isHtml ? value : escapeHtml(value || '未填寫')) + '</div>' +
      '</div>';
  }

  function renderPersonForm(personId) {
    beginFullForm('renderPersonForm', [personId || '']);
    personId = personId || '';

    var isEditing = Boolean(personId);

    var person = isEditing
      ? state.people.find(function(p) { return p.personId === personId; })
      : createEmptyPerson();

    if (isEditing && !person) {
      handleError(new Error('找不到要編輯的人員'));
      return;
    }

    state.formDirty = false;

    var backAction = isEditing
      ? "leaveForm('renderPersonDetail', '" + escapeJs(personId) + "')"
      : "leaveForm('renderHome')";

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar(isEditing ? '編輯人員' : '新增人員') +

        '<div class="back-row">' +
          '<button class="back-button" onclick="' + backAction + '">＜ 返回</button>' +
        '</div>' +

        '<div class="form-title">' + (isEditing ? '編輯人員' : '新增人員') + '</div>' +

        '<form class="form-card" onsubmit="submitPersonForm(event)">' +
          '<input type="hidden" name="personId" value="' + escapeHtml(person.personId || '') + '">' +

          '<div class="form-section-title">基本資料</div>' +
          textField('姓名', 'name', person.name, true) +
          textField('安麗編號', 'amwayId', person.amwayId) +
          textField('電話', 'phone', person.phone) +

          '<div class="form-section-title">身分狀態</div>' +
          selectField('身分', 'identityType', person.identityType, state.options.identityTypes) +
          abcGradeField(person.abcGrade) +

          '<div class="form-section-title">個人分類</div>' +
          categoryCheckboxes(person.categories) +

          '<div class="form-section-title">推薦資料</div>' +
          sponsorSelectField(person.sponsorId, person.personId) +
          dateField('加入日期', 'joinedDate', person.joinedDate) +

          '<div class="form-section-title">地址</div>' +
          textField('地址', 'address', person.address) +

          '<div class="form-section-title">備註</div>' +
          textareaField('備註', 'note', person.note) +

        '<div class="form-actions">' +
          '<button type="button" class="btn secondary" onclick="' + backAction + '">取消</button>' +
          '<button type="submit" class="btn primary">儲存人員</button>' +
        '</div>' +
      '</form>' +

        (isEditing ? renderPersonDangerZone(person.personId) : '') +
        (isEditing ? renderRelationEditorShell(person.personId) : '') +

        renderBottomNav('add') +
      '</main>';

    if (isEditing) {
      loadRelationEditor(person.personId);
    }
  }

  function renderPersonDangerZone(personId) {
    return '' +
      '<section class="form-card danger-zone">' +
        '<div class="form-section-title">危險操作</div>' +
        '<div class="note-box">只有完全沒有下線、手帳、淨水器、被 @ 提及或自訂關係的人員才可以刪除。正式資料建議改成「流失」或「暫停」。</div>' +
        '<div class="form-actions">' +
          '<button type="button" class="btn danger full" onclick="deletePersonFromForm(\'' + escapeJs(personId) + '\')">刪除人員</button>' +
        '</div>' +
      '</section>';
  }

  function deletePersonFromForm(personId) {
    var person = state.people.find(function(item) {
      return item.personId === personId;
    });
    var name = person && person.name ? person.name : '這位人員';

    showConfirm('確定要刪除「' + name + '」嗎？如果已有關聯資料，系統會阻擋刪除。', function() {
      showToast('正在刪除人員...');

      serverRun()
        .withSuccessHandler(function(result) {
          refreshState(result);
          showToast(result.message || '人員已刪除');
          renderHome();
        })
        .withFailureHandler(handleBlockedActionError)
        .deletePersonForWeb(personId);
    }, { danger: true, confirmText: '刪除' });
  }

  function abcGradeField(currentValue) {
    var current = String(currentValue || '').trim().toUpperCase();
    var choices = [
      { value: '', label: '未分級', cls: '' },
      { value: 'A', label: 'A 級', cls: ' is-a' },
      { value: 'B', label: 'B 級', cls: ' is-b' },
      { value: 'C', label: 'C 級', cls: ' is-c' }
    ];
    return '' +
      '<div class="field">' +
        '<label>名單等級（ABC 列名單）</label>' +
        '<div class="abc-radio-group">' +
          choices.map(function(item) {
            var checked = current === item.value ? ' checked' : '';
            return '<label class="abc-radio-pill' + item.cls + '">' +
              '<input type="radio" name="abcGrade" value="' + escapeHtml(item.value) + '"' + checked + '>' +
              '<span>' + escapeHtml(item.label) + '</span>' +
            '</label>';
          }).join('') +
        '</div>' +
      '</div>';
  }

  function submitPersonForm(event) {
    event.preventDefault();

    var form = event.target;
    setFormBusy(form, true, '儲存中...');

    var data = new FormData(form);
    var selectedCategories = data.getAll('categories').join(',');

    var person = {
      personId: data.get('personId') || '',
      amwayId: data.get('amwayId') || '',
      name: data.get('name') || '',
      phone: data.get('phone') || '',
      identityType: data.get('identityType') || '',
      abcGrade: data.get('abcGrade') || '',
      // 狀態欄已移除；不送這個欄位，後端會保留既有的舊值。
      sponsorId: data.get('sponsorId') || '',
      joinedDate: data.get('joinedDate') || '',
      address: data.get('address') || '',
      note: data.get('note') || '',
      categories: selectedCategories
    };

    showToast('儲存中...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        showToast(result.message || '儲存完成');
        finishPageForm(form, 'renderPersonDetail', [result.person.personId]);
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .savePerson(person);
  }

  function renderRelationEditorShell(personId) {
    return '' +
      '<section class="form-card relation-editor-card">' +
        '<details>' +
          '<summary>人際關係</summary>' +
          '<div id="relationEditorBox" class="note-box">讀取中...</div>' +
        '</details>' +
      '</section>';
  }

  function loadRelationEditor(personId) {
    if (!personId) return;

    var box = document.getElementById('relationEditorBox');
    var cached = state.networkCache[personId];

    if (cached) {
      if (box) box.innerHTML = renderRelationEditorBox(personId, cached);
      if (Date.now() - (state.networkCacheTimes[personId] || 0) < 180000) return;
    } else if (box) {
      box.innerHTML = '<div class="note-box">讀取人際關係...</div>';
    }

    serverRun()
      .withSuccessHandler(function(network) {
        state.networkCache[personId] = network || {};
        state.networkCacheTimes[personId] = Date.now();
        var target = document.getElementById('relationEditorBox');
        if (target) target.innerHTML = renderRelationEditorBox(personId, state.networkCache[personId]);
      })
      .withFailureHandler(function(error) {
        var target = document.getElementById('relationEditorBox');
        if (target) target.innerHTML = '<div class="error-card">人際關係讀取失敗：' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>';
      })
      .getPersonNetworkForWeb(personId);
  }

  function renderRelationEditorBox(personId, network) {
    network = network || {};
    var relations = network.relations || [];

    return '' +
      '<div class="relation-editor-list">' +
        (relations.length ? relations.map(function(item) {
          return renderEditableRelationRow(personId, item);
        }).join('') : '<div class="small-empty">尚無自訂人際關係。</div>') +
      '</div>' +
      '<div class="form-section-title">新增關係</div>' +
      '<form class="embedded-relation-form" onsubmit="submitRelationEditorForm(event)">' +
        '<input type="hidden" name="focusPersonId" value="' + escapeHtml(personId) + '">' +
        '<input type="hidden" name="personAId" value="' + escapeHtml(personId) + '">' +
        personPickerField('對象', 'personBId', '', personId) +
        selectField('關係類型', 'relationType', '', state.options.relationTypes || ['其他']) +
        textareaField('備註', 'note', '') +
        '<div class="form-actions">' +
          '<button type="submit" class="btn primary full">新增關係</button>' +
        '</div>' +
      '</form>';
  }

  function renderEditableRelationRow(personId, item) {
    var related = item.relatedPerson || { personId: item.relatedPersonId, name: item.relatedName };

    return '' +
      '<form class="editable-relation-row" onsubmit="submitRelationEditorForm(event)">' +
        '<input type="hidden" name="focusPersonId" value="' + escapeHtml(personId) + '">' +
        '<input type="hidden" name="relationId" value="' + escapeHtml(item.relationId || '') + '">' +
        '<input type="hidden" name="personAId" value="' + escapeHtml(personId) + '">' +
        '<input type="hidden" name="personBId" value="' + escapeHtml(related.personId || item.relatedPersonId || '') + '">' +
        '<div class="relation-editor-head">' +
          '<div>' +
            '<div class="relation-label">關係對象</div>' +
            '<div class="relation-name">' + renderPersonInlineLink(related.personId, related.name || item.relatedName || '未命名') + '</div>' +
          '</div>' +
          '<button type="button" class="btn danger" onclick="deleteRelationFromEditor(\'' + escapeJs(item.relationId) + '\', \'' + escapeJs(personId) + '\')">刪除</button>' +
        '</div>' +
        selectField('關係類型', 'relationType', item.relationType || '', state.options.relationTypes || ['其他']) +
        textareaField('備註', 'note', item.note || '') +
        '<div class="form-actions">' +
          '<button type="submit" class="btn secondary full">更新關係</button>' +
        '</div>' +
      '</form>';
  }

  function submitRelationEditorForm(event) {
    event.preventDefault();

    var form = event.target;
    var data = new FormData(form);
    var focusPersonId = data.get('focusPersonId') || data.get('personAId') || '';

    var relation = {
      relationId: data.get('relationId') || '',
      personAId: data.get('personAId') || '',
      personBId: data.get('personBId') || '',
      relationType: data.get('relationType') || '',
      note: data.get('note') || ''
    };

    setFormBusy(form, true, '儲存中...');
    showToast('正在儲存關係...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        state.graphCache = {};
        state.graphCacheTimes = {};
        delete state.networkCacheTimes[focusPersonId];
        if (result.network && result.network.person && result.network.person.personId) {
          state.networkCache[result.network.person.personId] = result.network;
          state.networkCacheTimes[result.network.person.personId] = Date.now();
        }
        showToast(result.message || '關係已儲存');
        completeFormDraft(form);
        loadRelationEditor(focusPersonId);
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .savePersonRelationForWeb(relation);
  }

  function deleteRelationFromEditor(relationId, focusPersonId) {
    showConfirm('確定要刪除這段自訂關係嗎？', function() {
      showToast('正在刪除關係...');

      serverRun()
        .withSuccessHandler(function(result) {
          refreshState(result);
          state.graphCache = {};
          state.graphCacheTimes = {};
          delete state.networkCacheTimes[focusPersonId];
          if (result.network && result.network.person && result.network.person.personId) {
            state.networkCache[result.network.person.personId] = result.network;
            state.networkCacheTimes[result.network.person.personId] = Date.now();
          }
          showToast(result.message || '關係已刪除');
          loadRelationEditor(focusPersonId);
        })
        .withFailureHandler(handleActionError)
        .deletePersonRelationForWeb(relationId, focusPersonId);
    }, { danger: true, confirmText: '刪除' });
  }

  function renderOrganization() {
    recordView('renderOrganization', []);
    // 下次進全螢幕組織圖時重新自動縮放一次。
    state.orgFitDone = false;
    var joinedPeople = state.people.filter(isJoinedPerson);
    var unjoinedPeople = state.people.filter(function(person) {
      return !isJoinedPerson(person);
    });

    var roots = buildOrgTree(joinedPeople);
    var summary = getOrganizationSummary(roots, joinedPeople, unjoinedPeople);

    document.getElementById('app').innerHTML =
      '<main class="app-shell org-summary-shell">' +
        renderTopBar('組織架構') +

        '<section class="org-hero-card">' +
          '<div>' +
            '<div class="org-kicker">推薦樹總覽</div>' +
            '<div class="org-hero-title">組織架構</div>' +
            '<div class="org-hero-subtitle">先看摘要，需要細節再進入全螢幕互動組織圖。</div>' +
          '</div>' +
          '<button class="btn primary" onclick="renderOrgFullscreen()">查看互動式組織圖</button>' +
        '</section>' +

        '<section class="org-summary-grid">' +
          orgStatCard('正式組織', joinedPeople.length) +
          orgStatCard('第一層', summary.firstLayerCount) +
          orgStatCard('最大支線', summary.largestBranchText) +
          orgStatCard('未加入', unjoinedPeople.length) +
        '</section>' +

        '<section class="settings-card org-quick-search-card">' +
          '<div class="info-title">快速尋找人員</div>' +
          '<input class="search-input" type="search" placeholder="搜尋姓名、安麗編號、推薦人…" oninput="handleOrgSummarySearch(this.value)">' +
          '<div id="orgSummarySearchResults" class="org-search-results"></div>' +
        '</section>' +

        '<section class="settings-card settings-group">' +
          '<div class="info-title">第一層支線</div>' +
          (roots.length ? roots.map(renderOrgRootSummary).join('') : renderEmpty('目前沒有正式組織資料。')) +
        '</section>' +

        (unjoinedPeople.length ? renderUnjoinedSection(unjoinedPeople) : '') +

        renderBottomNav('home') +
      '</main>';
  }

  function orgStatCard(label, value) {
    return '' +
      '<div class="org-stat-card">' +
        '<div class="org-stat-number">' + escapeHtml(String(value)) + '</div>' +
        '<div class="org-stat-label">' + escapeHtml(label) + '</div>' +
      '</div>';
  }

  function getOrganizationSummary(roots, joinedPeople, unjoinedPeople) {
    var largest = null;
    roots.forEach(function(root) {
      var total = countDescendants(root);
      if (!largest || total > largest.total) {
        largest = { name: root.name, total: total };
      }
    });

    return {
      firstLayerCount: roots.reduce(function(sum, root) { return sum + (root.children ? root.children.length : 0); }, 0),
      largestBranchText: largest ? largest.name + ' ' + largest.total + '人' : '0人'
    };
  }

  function renderOrgRootSummary(root) {
    var directCount = root.children ? root.children.length : 0;
    var totalCount = countDescendants(root);

    return '' +
      '<div class="org-branch-row">' +
        '<div>' +
          '<div class="settings-name">' + escapeHtml(root.name) + '｜' + escapeHtml(getAmwayDisplay(root)) + '</div>' +
          '<div class="person-meta">直屬 ' + directCount + ' 人｜組織 ' + totalCount + ' 人</div>' +
        '</div>' +
        '<button class="btn secondary" onclick="focusOrgFromSummary(\'' + escapeJs(root.personId) + '\')">查看</button>' +
      '</div>';
  }

  function handleOrgSummarySearch(value) {
    var box = document.getElementById('orgSummarySearchResults');
    if (!box) return;

    var query = normalizeText(value);
    if (!query) {
      box.innerHTML = '';
      return;
    }

    var results = searchOrgPeople(query).slice(0, 8);
    box.innerHTML = results.length
      ? results.map(function(person) {
          return '' +
            '<button class="org-search-result" onclick="focusOrgFromSummary(\'' + escapeJs(person.personId) + '\')">' +
              '<strong>' + escapeHtml(person.name) + '</strong>' +
              '<span>' + escapeHtml(getAmwayDisplay(person)) + (person.sponsorName ? '｜推薦人：' + escapeHtml(person.sponsorName) : '') + '</span>' +
            '</button>';
        }).join('')
      : '<div class="empty-card small-empty">找不到符合的人員。</div>';
  }

  function focusOrgFromSummary(personId) {
    orgFocusRequested = true;
    state.orgSelectedPersonId = personId || '';
    expandOrgPath(personId);
    renderOrgFullscreen(personId);
  }

  function renderUnjoinedSection(unjoinedPeople) {
    return '' +
      '<section class="info-card">' +
        '<details>' +
          '<summary class="info-title" style="cursor:pointer;">▶ 未加入 / 觀察名單 ' + unjoinedPeople.length + ' 人</summary>' +

          '<div class="person-list" style="margin-top: 12px;">' +
            unjoinedPeople.map(function(person) {
              return '' +
                '<article class="person-card">' +
                  '<div class="person-name">' + escapeHtml(person.name) + '｜未加入</div>' +
                  // 跟主要人員卡片一致：灰色列放分類，最近聯絡到詳細資料裡看。
                  '<div class="person-meta">' +
                    escapeHtml(person.identityType || '未分類') + '｜' +
                    (function () {
                      var cats = splitCategories(person.categories);
                      return cats.length
                        ? '<span class="person-categories">' + escapeHtml(cats.join('、')) + '</span>'
                        : '<span class="person-categories none">未分類</span>';
                    })() +
                  '</div>' +

                  '<div class="tag-row">' +
                    (person.address ? '<span class="tag green">' + escapeHtml(person.address) + '</span>' : '') +
                    (person.sponsorName ? '<span class="tag tea">推薦人：' + escapeHtml(person.sponsorName) + '</span>' : '') +
                  '</div>' +

                  '<div class="card-actions">' +
                    '<button class="btn secondary" onclick="renderPersonDetail(\'' + escapeJs(person.personId) + '\')">查看資料</button>' +
                  '</div>' +
                '</article>';
            }).join('') +
          '</div>' +
        '</details>' +
      '</section>';
  }

  function buildOrgTree(peopleList) {
    peopleList = peopleList || state.people;

    var nodes = peopleList.map(function(person) {
      var node = copyObject(person);
      node.children = [];
      return node;
    });

    var idMap = {};

    nodes.forEach(function(node) {
      idMap[node.personId] = node;
    });

    var roots = [];

    nodes.forEach(function(node) {
      var parent = idMap[node.sponsorId];

      if (parent && parent.personId !== node.personId) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    });

    return roots;
  }

  function renderOrgNode(node, depth) {
    var directCount = node.children.length;
    var totalCount = countDescendants(node);
    var waters = getWatersByOwner(node.personId);
    var amwayDisplay = getAmwayDisplay(node);

    return '' +
      '<div class="tree-node" style="--depth:' + Math.min(depth, 6) + '">' +
        '<div class="tree-card ' + (depth === 0 ? 'level-root' : '') + '">' +
          '<div class="tree-name">' + escapeHtml(node.name) + '｜' + escapeHtml(amwayDisplay) + ' ' + (waters.length ? '💧' : '') + '</div>' +
          '<div class="tree-meta">' +
            '第 ' + (depth + 1) + ' 層｜' + escapeHtml(node.identityType || '未分類') + '｜' + renderPersonActivity(node) +
          '</div>' +

          '<div class="tag-row">' +
            (node.address ? '<span class="tag green">' + escapeHtml(node.address) + '</span>' : '') +
            (node.sponsorName ? '<span class="tag tea">推薦人：' + escapeHtml(node.sponsorName) + '</span>' : '') +
            (directCount ? '<span class="tag blue">直屬 ' + directCount + ' 人</span>' : '') +
            (totalCount ? '<span class="tag yellow">組織 ' + totalCount + ' 人</span>' : '') +
          '</div>' +

          '<div class="card-actions">' +
            '<button class="btn secondary" onclick="renderPersonDetail(\'' + escapeJs(node.personId) + '\')">查看資料</button>' +
          '</div>' +
        '</div>' +

        (node.children.length ? node.children.map(function(child) { return renderOrgNode(child, depth + 1); }).join('') : '') +
      '</div>';
  }

  function countDescendants(node) {
    if (!node.children || !node.children.length) return 0;

    return node.children.reduce(function(sum, child) {
      return sum + 1 + countDescendants(child);
    }, 0);
  }


  function renderOrgFullscreen(focusPersonId) {
    focusPersonId = focusPersonId || state.orgSelectedPersonId || '';

    var joinedPeople = state.people.filter(isJoinedPerson);
    var roots = buildOrgTree(joinedPeople);

    if (!Object.keys(state.orgExpanded || {}).length) {
      roots.forEach(function(root) {
        state.orgExpanded[root.personId] = true;
      });
    }

    if (focusPersonId) {
      state.orgSelectedPersonId = focusPersonId;
      expandOrgPath(focusPersonId);
    }

    var layout = buildOrgChartLayout(roots);
    // 直接把目前縮放寫進 HTML，元素一生出來就是正確大小，
    // 不會先以未縮放狀態出現、再過場一次（那就是使用者看到的「滑一下」）。
    var renderZoom = state.orgZoom || 1;
    var selectedPerson = state.people.find(function(person) {
      return person.personId === state.orgSelectedPersonId;
    });

    document.getElementById('app').innerHTML =
      '<main class="org-fullscreen-page">' +
        '<header class="org-fullscreen-header">' +
          '<button class="org-back-btn" onclick="renderOrganization()">返回</button>' +
          '<div class="org-fullscreen-title">互動式組織圖</div>' +
          '<div class="org-zoom-controls">' +
            '<button onclick="changeOrgZoom(-0.1)" aria-label="縮小">－</button>' +
            '<button id="orgZoomLabel" onclick="fitOrgZoom()" title="適合螢幕">100%</button>' +
            '<button onclick="changeOrgZoom(0.1)" aria-label="放大">＋</button>' +
          '</div>' +
        '</header>' +

        '<section class="org-fullscreen-tools">' +
          '<input id="orgFullscreenSearchInput" class="search-input" type="search" value="' + escapeHtml(state.orgSearchQuery || '') + '" placeholder="搜尋姓名、安麗編號、推薦人…" oninput="handleOrgFullscreenSearch(this.value)">' +
          '<div id="orgFullscreenSearchResults" class="org-search-results floating"></div>' +
        '</section>' +

        '<section id="orgCanvasViewport" class="org-canvas-viewport">' +
          // 外層 sizer 撐出「縮放後」的尺寸，否則縮小時右側會留下一大片空白可以捲。
          '<div id="orgCanvasSizer" class="org-canvas-sizer" style="width:' + Math.round(layout.width * renderZoom) + 'px;height:' + Math.round(layout.height * renderZoom) + 'px;">' +
            '<div id="orgCanvasInner" class="org-canvas-inner" style="width:' + layout.width + 'px;height:' + layout.height + 'px;transform:scale(' + renderZoom + ');">' +
              renderOrgChartSvg(layout) +
              layout.nodes.map(renderOrgChartNode).join('') +
            '</div>' +
          '</div>' +
        '</section>' +

        renderOrgSelectedPanel(selectedPerson) +
      '</main>';

    state.orgLayoutSize = { width: layout.width, height: layout.height };

    if (state.orgSearchQuery) {
      handleOrgFullscreenSearch(state.orgSearchQuery);
    }

    // 以下全部同步完成，中間不留任何一格空檔，畫面才不會先跳掉再回來。
    if (orgKeepScroll) {
      var keepVp = document.getElementById('orgCanvasViewport');
      if (keepVp) {
        keepVp.scrollLeft = orgKeepScroll.left;
        keepVp.scrollTop = orgKeepScroll.top;
      }
      orgKeepScroll = null;
    } else if (!state.orgZoomTouched && !state.orgFitDone) {
      // 第一次進來自動縮到看得見全貌；借用無過場樣式，避免看到縮放動畫。
      var innerEl = document.getElementById('orgCanvasInner');
      if (innerEl) innerEl.classList.add('is-pinching');
      fitOrgZoom(true);
      if (innerEl) {
        void innerEl.offsetWidth;
        innerEl.classList.remove('is-pinching');
      }
    }

    bindOrgPinch();

    if (focusPersonId && !state.orgFitDone) {
      setTimeout(function() { scrollToOrgNode(focusPersonId); }, 60);
    } else if (focusPersonId && orgFocusRequested) {
      orgFocusRequested = false;
      setTimeout(function() { scrollToOrgNode(focusPersonId); }, 60);
    }
  }

  function getOrgFitZoom() {
    var vp = document.getElementById('orgCanvasViewport');
    var size = state.orgLayoutSize;
    if (!vp || !size || !size.width || !size.height) return 1;

    var fit = Math.min((vp.clientWidth - 16) / size.width, (vp.clientHeight - 16) / size.height);
    if (!isFinite(fit) || fit <= 0) return 1;

    return Math.max(ORG_ZOOM_MIN, Math.min(1, Math.round(fit * 100) / 100));
  }

  // 只改 transform 與 sizer 尺寸，不重建整頁，捲動位置才不會跳掉。
  function applyOrgZoom() {
    var inner = document.getElementById('orgCanvasInner');
    var sizer = document.getElementById('orgCanvasSizer');
    var size = state.orgLayoutSize;
    if (!inner || !sizer || !size) return;

    var z = state.orgZoom || 1;
    inner.style.transform = 'scale(' + z + ')';
    sizer.style.width = Math.round(size.width * z) + 'px';
    sizer.style.height = Math.round(size.height * z) + 'px';

    var label = document.getElementById('orgZoomLabel');
    if (label) label.textContent = Math.round(z * 100) + '%';
  }

  function fitOrgZoom(auto) {
    state.orgZoom = getOrgFitZoom();
    state.orgFitDone = true;
    if (!auto) state.orgZoomTouched = true;
    applyOrgZoom();

    var vp = document.getElementById('orgCanvasViewport');
    if (vp) { vp.scrollLeft = 0; vp.scrollTop = 0; }
  }

  // 以指定的錨點縮放（預設畫面中心），縮完視線還停在原本看的地方。
  function setOrgZoom(next, anchor) {
    var vp = document.getElementById('orgCanvasViewport');
    var z0 = state.orgZoom || 1;
    var z1 = Math.max(ORG_ZOOM_MIN, Math.min(ORG_ZOOM_MAX, Math.round(next * 100) / 100));

    state.orgZoomTouched = true;

    if (!vp || z1 === z0) { state.orgZoom = z1; applyOrgZoom(); return; }

    var ax = anchor && anchor.x !== undefined ? anchor.x : vp.clientWidth / 2;
    var ay = anchor && anchor.y !== undefined ? anchor.y : vp.clientHeight / 2;
    var cx = (vp.scrollLeft + ax) / z0;
    var cy = (vp.scrollTop + ay) / z0;

    state.orgZoom = z1;
    applyOrgZoom();

    vp.scrollLeft = cx * z1 - ax;
    vp.scrollTop = cy * z1 - ay;
  }

  // 雙指縮放。單指仍走瀏覽器原生捲動，不自己接管平移。
  function bindOrgPinch() {
    var vp = document.getElementById('orgCanvasViewport');
    if (!vp || vp.getAttribute('data-pinch') === '1') return;
    vp.setAttribute('data-pinch', '1');

    var start = null;
    var spread = function(touches) {
      var dx = touches[0].clientX - touches[1].clientX;
      var dy = touches[0].clientY - touches[1].clientY;
      return Math.sqrt(dx * dx + dy * dy);
    };

    vp.addEventListener('touchstart', function(event) {
      if (!event.touches || event.touches.length !== 2) { start = null; return; }

      var box = vp.getBoundingClientRect();
      start = {
        spread: spread(event.touches),
        zoom: state.orgZoom || 1,
        x: (event.touches[0].clientX + event.touches[1].clientX) / 2 - box.left,
        y: (event.touches[0].clientY + event.touches[1].clientY) / 2 - box.top
      };

      var inner = document.getElementById('orgCanvasInner');
      if (inner) inner.classList.add('is-pinching');
    }, { passive: true });

    vp.addEventListener('touchmove', function(event) {
      if (!start || !event.touches || event.touches.length !== 2) return;

      event.preventDefault();
      var ratio = spread(event.touches) / (start.spread || 1);
      setOrgZoom(start.zoom * ratio, { x: start.x, y: start.y });
    }, { passive: false });

    var end = function() {
      start = null;
      var inner = document.getElementById('orgCanvasInner');
      if (inner) inner.classList.remove('is-pinching');
    };

    vp.addEventListener('touchend', end, { passive: true });
    vp.addEventListener('touchcancel', end, { passive: true });
  }

  function buildOrgChartLayout(roots) {
    var visibleRoots = roots || [];
    var nodeWidth = 112;
    var nodeGap = 36;
    var rootGap = 70;
    var levelGap = 126;
    var top = 56;
    var left = 70;
    var nodes = [];
    var edges = [];
    var maxDepth = 0;

    function visibleChildren(node, depth) {
      if (!node.children || !node.children.length) return [];
      if (state.orgExpanded[node.personId]) return node.children;
      return [];
    }

    function measure(node, depth) {
      var children = visibleChildren(node, depth);
      if (!children.length) {
        node._layoutWidth = nodeWidth;
        return node._layoutWidth;
      }

      var childrenWidth = children.reduce(function(sum, child, index) {
        return sum + measure(child, depth + 1) + (index ? nodeGap : 0);
      }, 0);

      node._layoutWidth = Math.max(nodeWidth, childrenWidth);
      return node._layoutWidth;
    }

    function place(node, depth, startX, parent) {
      var x = startX + node._layoutWidth / 2;
      var y = top + depth * levelGap;
      var children = visibleChildren(node, depth);

      maxDepth = Math.max(maxDepth, depth);

      nodes.push({ person: node, x: x, y: y, depth: depth, hasChildren: Boolean(node.children && node.children.length), visibleChildCount: children.length });

      if (parent) {
        edges.push({ x1: parent.x, y1: parent.y + 36, x2: x, y2: y - 36 });
      }

      if (children.length) {
        var totalChildrenWidth = children.reduce(function(sum, child, index) {
          return sum + child._layoutWidth + (index ? nodeGap : 0);
        }, 0);
        var childStart = x - totalChildrenWidth / 2;

        children.forEach(function(child, index) {
          place(child, depth + 1, childStart, { x: x, y: y });
          childStart += child._layoutWidth + nodeGap;
        });
      }
    }

    var cursor = left;
    visibleRoots.forEach(function(root, index) {
      measure(root, 0);
      if (index) cursor += rootGap;
      place(root, 0, cursor, null);
      cursor += root._layoutWidth;
    });

    return {
      nodes: nodes,
      edges: edges,
      width: Math.max(720, Math.ceil(cursor + left)),
      height: Math.max(520, top + (maxDepth + 1) * levelGap + 140)
    };
  }

  function renderOrgChartSvg(layout) {
    return '' +
      '<svg class="org-link-layer" width="' + layout.width + '" height="' + layout.height + '" viewBox="0 0 ' + layout.width + ' ' + layout.height + '">' +
        layout.edges.map(function(edge) {
          return '<path d="M' + edge.x1 + ' ' + edge.y1 + ' C ' + edge.x1 + ' ' + (edge.y1 + 42) + ', ' + edge.x2 + ' ' + (edge.y2 - 42) + ', ' + edge.x2 + ' ' + edge.y2 + '" />';
        }).join('') +
      '</svg>';
  }

  function renderOrgChartNode(node) {
    var person = node.person;
    var totalCount = countDescendants(person);
    var directCount = person.children ? person.children.length : 0;
    var isSelected = state.orgSelectedPersonId === person.personId;
    var isExpanded = Boolean(state.orgExpanded[person.personId]);
    var collapsedCount = node.hasChildren && !isExpanded ? directCount : 0;

    return '' +
      '<button id="org-node-' + escapeHtml(person.personId) + '" class="org-chart-node depth-' + Math.min(node.depth, 5) + (isSelected ? ' selected' : '') + '" style="left:' + (node.x - 42) + 'px;top:' + (node.y - 42) + 'px;" onclick="selectOrgNode(\'' + escapeJs(person.personId) + '\')">' +
        '<span class="org-node-circle">' + escapeHtml(shortNodeName(person.name)) + '</span>' +
        '<span class="org-node-name">' + escapeHtml(person.name) + '</span>' +
        '<span class="org-node-meta">' + (node.depth + 1) + '代' + (totalCount ? '｜' + totalCount + '人' : '') + '</span>' +
        (collapsedCount ? '<span class="org-collapse-badge">+' + collapsedCount + '</span>' : '') +
      '</button>';
  }

  function renderOrgSelectedPanel(person) {
    if (!person) {
      return '<aside class="org-node-panel muted">點選節點可查看摘要，並展開或收合下線。</aside>';
    }

    var node = findOrgNodeById(person.personId);
    var directCount = node && node.children ? node.children.length : 0;
    var totalCount = node ? countDescendants(node) : 0;
    var isExpanded = Boolean(state.orgExpanded[person.personId]);

    return '' +
      '<aside class="org-node-panel">' +
        '<div class="org-panel-name">' + escapeHtml(person.name) + '｜' + escapeHtml(getAmwayDisplay(person)) + '</div>' +
        '<div class="org-panel-meta">推薦人：' + escapeHtml(person.sponsorName || '無') + '</div>' +
        '<div class="tag-row">' +
          '<span class="tag blue">直屬 ' + directCount + ' 人</span>' +
          '<span class="tag yellow">組織 ' + totalCount + ' 人</span>' +
          (getWatersByOwner(person.personId).length ? '<span class="tag green">淨水器 ' + getWatersByOwner(person.personId).length + ' 台</span>' : '') +
        '</div>' +
        '<div class="card-actions">' +
          (directCount ? '<button class="btn secondary" onclick="toggleOrgNode(\'' + escapeJs(person.personId) + '\')">' + (isExpanded ? '收合下線' : '展開下線') + '</button>' : '') +
          '<button class="btn primary" onclick="renderPersonDetail(\'' + escapeJs(person.personId) + '\')">查看資料</button>' +
        '</div>' +
      '</aside>';
  }

  // 點一下＝選取＋展開／收合下線。
  // 重建畫面時保留目前縮放「與捲動位置」，在哪裡點就留在哪裡，不自動置中。
  function selectOrgNode(personId) {
    state.orgSelectedPersonId = personId;

    var node = findOrgNodeById(personId);
    if (node && node.children && node.children.length) {
      state.orgExpanded[personId] = !state.orgExpanded[personId];
    }

    var viewport = document.getElementById('orgCanvasViewport');
    orgKeepScroll = viewport
      ? { left: viewport.scrollLeft, top: viewport.scrollTop }
      : null;

    renderOrgFullscreen();
  }

  function toggleOrgNode(personId) {
    state.orgSelectedPersonId = personId;
    state.orgExpanded[personId] = !state.orgExpanded[personId];

    var viewport = document.getElementById('orgCanvasViewport');
    orgKeepScroll = viewport
      ? { left: viewport.scrollLeft, top: viewport.scrollTop }
      : null;

    renderOrgFullscreen();
  }

  function changeOrgZoom(delta) {
    setOrgZoom((state.orgZoom || 1) + delta);
  }


  function handleOrgFullscreenSearch(value) {
    state.orgSearchQuery = value || '';
    var box = document.getElementById('orgFullscreenSearchResults');
    if (!box) return;

    var query = normalizeText(value);
    if (!query) {
      box.innerHTML = '';
      return;
    }

    var results = searchOrgPeople(query).slice(0, 10);
    box.innerHTML = results.length
      ? results.map(function(person) {
          return '' +
            '<button class="org-search-result" onclick="focusOrgNode(\'' + escapeJs(person.personId) + '\')">' +
              '<strong>' + escapeHtml(person.name) + '</strong>' +
              '<span>' + escapeHtml(getAmwayDisplay(person)) + (person.sponsorName ? '｜推薦人：' + escapeHtml(person.sponsorName) : '') + '</span>' +
            '</button>';
        }).join('')
      : '<div class="empty-card small-empty">找不到符合的人員。</div>';
  }

  function searchOrgPeople(query) {
    query = normalizeText(query);
    return state.people.filter(function(person) {
      if (!isJoinedPerson(person)) return false;
      var target = [person.name, person.amwayId, getAmwayDisplay(person), person.sponsorName, person.identityType, person.status].map(normalizeText).join(' ');
      return target.indexOf(query) !== -1;
    });
  }

  function focusOrgNode(personId) {
    orgFocusRequested = true;
    state.orgSelectedPersonId = personId || '';
    expandOrgPath(personId);
    renderOrgFullscreen(personId);
  }

  function expandOrgPath(personId) {
    var map = {};
    state.people.forEach(function(person) {
      map[person.personId] = person;
    });

    var current = map[personId];
    var guard = 0;
    while (current && current.sponsorId && map[current.sponsorId] && guard < 100) {
      state.orgExpanded[current.sponsorId] = true;
      current = map[current.sponsorId];
      guard += 1;
    }
  }

  function findOrgNodeById(personId) {
    var joinedPeople = state.people.filter(isJoinedPerson);
    var roots = buildOrgTree(joinedPeople);
    var found = null;

    function walk(node) {
      if (!node || found) return;
      if (node.personId === personId) {
        found = node;
        return;
      }
      (node.children || []).forEach(walk);
    }

    roots.forEach(walk);
    return found;
  }

  function scrollToOrgNode(personId) {
    var element = document.getElementById('org-node-' + personId);
    if (element && element.scrollIntoView) {
      element.scrollIntoView({ block: 'center', inline: 'center' });
    }
  }

  function shortNodeName(name) {
    name = String(name || '').trim();
    if (!name) return '?';
    if (name.length <= 2) return name;
    return name.slice(-2);
  }

  /*************************************************
   * 活動與特惠邀約
   *************************************************/

  function renderProfileSectionHeading(title, label, action) {
    return '<div class="profile-section-heading"><h2>' + escapeHtml(title) + '</h2>' +
      '<button type="button" class="profile-section-action" aria-label="' + escapeHtml(label + title) + '" onclick="' + escapeHtml(action) + '">' +
      (label === '新增' ? '<span aria-hidden="true">＋</span>' : '') + escapeHtml(label) + '</button></div>';
  }
  function renderPersonEventHeading(personId, title) {
    return renderProfileSectionHeading(title, '新增', "openPersonInviteDialog('" + escapeJs(personId) + "')");
  }
  function openPersonNoteEditor(personId) {
    var person = state.people.find(function(item) { return item.personId === personId; });
    if (!person) return showToast('找不到此人員');
    mountRecordEditor('<form class="form-card" onsubmit="submitPersonNoteForm(event)">' +
      '<input type="hidden" name="personId" value="' + escapeHtml(personId) + '">' +
      '<input type="hidden" name="previousNote" value="' + escapeHtml(person.note || '') + '">' +
      '<div class="field"><label for="personNoteInput">備註</label><textarea id="personNoteInput" name="note" rows="8" maxlength="20000">' + escapeHtml(person.note || '') + '</textarea></div>' +
      '<div class="form-actions"><button type="button" class="btn secondary">取消</button><button type="submit" class="btn primary">儲存備註</button></div></form>', '備註｜' + person.name);
  }
  function submitPersonNoteForm(event) {
    event.preventDefault();
    var form = event.target, data = new FormData(form);
    setFormBusy(form, true, '儲存中...');
    serverRun(false).withSuccessHandler(function(result) {
      var person = state.people.find(function(item) { return item.personId === result.personId; });
      if (person) { person.note = result.note; person.updatedAt = result.updatedAt; }
      showToast('備註已儲存');
      finishRecordEdit(form, 'renderPersonDetail', [result.personId]);
    }).withFailureHandler(function(error) { setFormBusy(form, false); handleActionError(error); }).savePersonNoteForWeb({personId:data.get('personId'), note:data.get('note') || '', previousNote:data.get('previousNote') || ''});
  }

  function openPersonInviteDialog(personId, selectedEventId, selectedInviteId) {
    var person = state.people.find(function(item) { return item.personId === personId; });
    if (!person) return;
    var cached = state.personEventsCache[personId];
    var events = cached ? cached.events : null;
    var exactInvite = selectedInviteId && state.eventBoard && (state.eventBoard.invites || []).find(function(item) { return item.inviteId === selectedInviteId; });
    function exactEvents(items) {
      return (items || []).map(function(item) {
        return exactInvite && item.eventId === selectedEventId ? Object.assign({}, item, { resultStatus: exactInvite.resultStatus, inviteNote: exactInvite.note }) : item;
      });
    }
    if (events) events = exactEvents(events);
    if (selectedEventId && events && !events.some(function(item) { return item.eventId === selectedEventId; })) events = null;
    openInlineDialog((selectedEventId ? '修改登記｜' : '新增邀約｜') + person.name,
      '<form id="personInviteForm" onsubmit="submitPersonInviteDialog(event,\'' + escapeJs(personId) + '\')">' +
        '<div class="field"><label for="inviteEventChoice">活動 / 特惠</label><select id="inviteEventChoice" name="eventId" onchange="updatePersonInviteChoice(this)">' +
          personInviteOptions(events) + '</select></div>' +
        '<div id="inviteChoicesStatus" role="status"></div>' +
        '<div id="newInviteEventFields">' +
          selectField('類型', 'type', '活動', ['活動', '特惠']) +
          textField('名稱', 'name', '', true) +
          '<details><summary>日期與說明</summary>' +
            dateField('開始日期', 'startDate', '') + dateField('結束日期', 'endDate', '') +
            textareaField('說明', 'note', '') + '</details>' +
        '</div>' +
        '<div class="field"><label for="inviteResultStatus">登記狀態</label><select id="inviteResultStatus" name="resultStatus"></select></div>' +
        '<div class="field"><label for="inviteResponseNote">對方回覆 / 備註</label><textarea id="inviteResponseNote" name="inviteNote" rows="2"></textarea></div>' +
        '<div id="personInviteError" role="alert"></div>' +
        '<div class="form-actions"><button type="button" class="btn secondary" onclick="closeInlineDialog()">取消</button>' +
          '<button type="submit" class="btn primary" id="personInviteSubmit">建立並登記邀約</button></div>' +
      '</form>');
    var layer = document.getElementById('inlineDialog');
    layer.inviteOverride = exactInvite;
    layer.querySelector('form').dataset.draftIdentity = personId + ':' + (selectedInviteId || selectedEventId || 'new');
    layer.querySelector('form').dataset.editingInviteId = selectedInviteId || '';
    layer.querySelector('form').dataset.editingEventId = selectedEventId || '';
    layer.dataset.protectDraft = 'true';
    layer.addEventListener('input', function() { layer.dataset.dirty = 'true'; layer.querySelector('form').dataset.draftTouched = 'true'; });
    layer.addEventListener('change', function() { layer.dataset.dirty = 'true'; layer.querySelector('form').dataset.draftTouched = 'true'; });
    layer.querySelector('[name="type"]').addEventListener('change', function() { updateInviteResultOptions(this.value); });
    var choice = document.getElementById('inviteEventChoice');
    if (selectedEventId && events) choice.value = selectedEventId;
    layer.dataset.pendingEventId = selectedEventId && !events ? selectedEventId : '';
    updatePersonInviteChoice(choice);
    choice.form.initialDraftBaseline = JSON.stringify(readDraftValues(choice.form));
    if (events) { choice.form.dataset.draftReady = 'true'; bindFormDraft(choice.form); }
    if (layer.dataset.pendingEventId) document.getElementById('personInviteSubmit').disabled = true;
    if (events) document.getElementById('inviteEventChoice').focus();
    else {
      document.getElementById('inviteChoicesStatus').textContent = '正在讀取已有活動…';
      serverRun(false).withSuccessHandler(function(result) {
        if (!layer.isConnected) return;
        state.personEventsCache[personId] = result;
        state.personEventsCacheTimes[personId] = Date.now();
        var select = layer.querySelector('#inviteEventChoice');
        var selected = layer.dataset.pendingEventId || select.value;
        select.innerHTML = personInviteOptions(exactEvents(result.events));
        select.value = selected;
        if (selected && select.value !== selected) {
          layer.querySelector('#inviteChoicesStatus').textContent = '這個活動已不存在，請重新選擇。';
          layer.querySelector('#personInviteSubmit').disabled = true;
          layer.dataset.pendingEventId = '';
          return;
        }
        if (layer.dataset.pendingEventId) {
          layer.dataset.pendingEventId = '';
          updatePersonInviteChoice(select);
          layer.querySelector('#personInviteSubmit').disabled = false;
        }
        layer.querySelector('#inviteChoicesStatus').textContent = '';
        select.form.dataset.draftReady = 'true'; bindFormDraft(select.form);
        if (select.form.dataset.draftTouched) saveFormDraft(select.form);
      }).withFailureHandler(function() {
        if (!layer.isConnected) return;
        layer.querySelector('#inviteChoicesStatus').innerHTML = '已有活動讀取失敗。<button type="button" class="btn secondary" onclick="retryPersonInviteChoices(\'' + escapeJs(personId) + '\',this)">重試</button>';
      }).getPersonEventsForWeb(personId);
    }
  }

  function personInviteOptions(events) {
    return '<option value="">＋ 建立新的活動 / 特惠</option>' + (events || []).map(function(item) {
      return '<option value="' + escapeHtml(item.eventId) + '" data-type="' + escapeHtml(item.type || '活動') + '" data-status="' + escapeHtml(item.resultStatus || '未登記') + '" data-note="' + escapeHtml(item.inviteNote || '') + '">' + escapeHtml(item.name) +
        (item.expired ? '（已過期）' : '') + (item.invited ? '（已邀約）' : '') + '</option>';
    }).join('');
  }

  function retryPersonInviteChoices(personId, button) {
    var layer = button.closest('#inlineDialog');
    setButtonBusy(button, true, '讀取中…');
    serverRun(false).withSuccessHandler(function(result) {
      if (!layer.isConnected) return;
      state.personEventsCache[personId] = result;
      state.personEventsCacheTimes[personId] = Date.now();
      var select = layer.querySelector('#inviteEventChoice'), selected = layer.dataset.pendingEventId || select.value;
      select.innerHTML = personInviteOptions((result.events || []).map(function(item) {
        var override = layer.inviteOverride;
        return override && item.eventId === override.eventId ? Object.assign({}, item, {resultStatus: override.resultStatus, inviteNote: override.note}) : item;
      })); select.value = selected;
      if (selected && select.value !== selected) {
        layer.querySelector('#inviteChoicesStatus').textContent = '這個活動已不存在，請重新選擇。';
        layer.querySelector('#personInviteSubmit').disabled = true;
        layer.dataset.pendingEventId = '';
        return;
      }
      if (layer.dataset.pendingEventId) {
        layer.dataset.pendingEventId = '';
        updatePersonInviteChoice(select);
        layer.querySelector('#personInviteSubmit').disabled = false;
      }
      layer.querySelector('#inviteChoicesStatus').textContent = '';
      select.form.dataset.draftReady = 'true'; bindFormDraft(select.form);
    }).withFailureHandler(function() {
      if (layer.isConnected) setButtonBusy(button, false);
    }).getPersonEventsForWeb(personId);
  }

  function updatePersonInviteChoice(select) {
    var form = select.form;
    var drafts = form.inviteDrafts || (form.inviteDrafts = {});
    if (form.previousEventChoice !== undefined) {
      drafts[form.previousEventChoice] = { status: document.getElementById('inviteResultStatus').value, note: document.getElementById('inviteResponseNote').value };
    }
    var fields = document.getElementById('newInviteEventFields');
    var creating = !select.value;
    fields.hidden = !creating;
    Array.prototype.forEach.call(fields.querySelectorAll('input,select,textarea'), function(input) { input.disabled = !creating; });
    var option = select.options[select.selectedIndex];
    var draft = drafts[select.value];
    updateInviteResultOptions(creating ? form.elements.type.value : option.dataset.type, draft ? draft.status : (creating ? '未登記' : option.dataset.status));
    document.getElementById('inviteResponseNote').value = draft ? draft.note : (creating ? '' : option.dataset.note || '');
    form.previousEventChoice = select.value;
    document.getElementById('personInviteSubmit').textContent = creating ? '建立並儲存登記' : '儲存登記';
    document.getElementById('personInviteSubmit').disabled = false;
  }

  function updateInviteResultOptions(type, selected) {
    var input = document.getElementById('inviteResultStatus');
    var value = selected === undefined ? input.value : selected;
    var options = type === '特惠' ? ['未登記', '考慮中', '要買', '不買', '有買', '沒買', '拒絕'] : ['未登記', '參加', '不參加', '考慮中', '要參加但沒來'];
    input.innerHTML = options.map(function(status) { return '<option value="' + escapeHtml(status) + '">' + escapeHtml(status) + '</option>'; }).join('');
    input.value = options.indexOf(value) >= 0 ? value : '未登記';
  }

  function submitPersonInviteDialog(event, personId) {
    event.preventDefault();
    var form = event.target, layer = form.closest('#inlineDialog');
    if (layer.dataset.saving === 'true') return;
    var data = new FormData(form), eventId = form.dataset.createdEventId || data.get('eventId');
    var details = form.pendingInviteDetails || { resultStatus: data.get('resultStatus') || '未登記', note: data.get('inviteNote') || '' };
    if (form.dataset.editingInviteId && form.dataset.editingEventId === eventId) details.inviteId = form.dataset.editingInviteId;
    var item = { type: data.get('type'), name: String(data.get('name') || '').trim(), startDate: data.get('startDate'), endDate: data.get('endDate'), note: data.get('note') };
    var errorBox = layer.querySelector('#personInviteError');
    if (!eventId && !item.name) { errorBox.textContent = '請輸入名稱'; return; }
    errorBox.textContent = '';
    layer.dataset.saving = 'true';
    setFormBusy(form, true, '儲存中…');
    var inputs = Array.prototype.filter.call(form.querySelectorAll('input,select,textarea'), function(input) { return !input.disabled; });
    inputs.forEach(function(input) { input.disabled = true; });
    function failed(error) {
      layer.dataset.saving = 'false';
      setFormBusy(form, false);
      inputs.forEach(function(input) { input.disabled = false; });
      if (form.dataset.createdEventId) {
        inputs.forEach(function(input) { input.disabled = true; });
        errorBox.textContent = '活動已建立，邀約尚未完成。請按重試，不會重複建立活動。' + (error.message || String(error));
        layer.querySelector('#personInviteSubmit').textContent = '重試登記邀約';
      } else errorBox.textContent = error.message || String(error);
    }
    function invite(id) {
      serverRun(false).withSuccessHandler(function(result) {
        applyPersonInviteResult(result);
        completeFormDraft(form);
        layer.dataset.saving = 'false'; layer.dataset.dirty = 'false';
        closeInlineDialog();
        showToast(result.message || '已登記邀約');
        if (document.getElementById('eventListBox')) loadEventBoard();
      }).withFailureHandler(failed).toggleEventInviteForWeb(id, personId, true, details);
    }
    if (eventId) invite(eventId);
    else serverRun(false).withSuccessHandler(function(result) {
      state.eventBoard = result;
      state.personEventsCache = {}; state.personEventsCacheTimes = {};
      form.dataset.createdEventId = result.savedEventId;
      form.pendingInviteDetails = details;
      saveFormDraft(form);
      if (!result.savedEventId) { failed(new Error('請更新後端程式後再試。')); return; }
      invite(result.savedEventId);
    }).withFailureHandler(failed).saveEventForWeb(item);
  }

  function applyPersonInviteResult(result) {
    var personId = result.personId;
    state.personEventsCache[personId] = result;
    state.personEventsCacheTimes[personId] = Date.now();
    state.eventBoard = null;
    var invites = (result.events || []).filter(function(item) { return item.invited; }).map(function(item) {
      return { eventId: item.eventId, eventName: item.name, personId: personId, resultStatus: item.resultStatus, note: item.inviteNote };
    });
    if (state.crmCache[personId]) state.crmCache[personId].eventInvites = invites;
    if (state.currentPersonDetailId !== personId) return;
    renderEventMiniBox({ eventInvites: invites });
    renderPersonEventBox(result);
  }

  function renderEventPage(editingEventId) {
    recordView('renderEventPage', []);
    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('活動與特惠') +

        '<div class="back-row">' +
          '<button class="back-button" onclick="renderHome()">＜ 返回</button>' +
        '</div>' +

        '<section class="detail-title-card">' +
          '<div class="detail-name">活動與特惠</div>' +
          '<div class="detail-subtitle">建立後就能在每個人的「活動」分頁勾選邀約。過期的不會自動刪除，請自己刪。</div>' +
        '</section>' +

        '<div id="eventFormBox">' + renderEventForm(null) + '</div>' +
        '<section id="eventListBox">' + renderEventList() + '</section>' +

        renderBottomNav('home') +
      '</main>';

    loadEventBoard(editingEventId);
  }

  function loadEventBoard(editingEventId, forceReload) {
    var cacheAge = Date.now() - (state.eventBoardLoadedAt || 0);
    var hasCache = Boolean(state.eventBoard);

    if (hasCache && !forceReload) {
      if (editingEventId) startEditEvent(editingEventId);

      // 十分鐘內直接用快取，跟其他頁面一致；活動的新增／修改／刪除都會各自清掉快取。
      if (cacheAge < CRM_CACHE_TTL) return;
    }

    // 已經有內容可看時就靜默背景更新，不要蓋上進度層。
    serverRun(hasCache ? false : undefined)
      .withSuccessHandler(function(result) {
        state.eventBoard = result || { events: [], invites: [] };
        state.eventBoardLoadedAt = Date.now();

        var listBox = document.getElementById('eventListBox');
        if (listBox) refreshEventListInPlace();

        if (editingEventId) startEditEvent(editingEventId);
      })
      .withFailureHandler(function(error) {
        var listBox = document.getElementById('eventListBox');
        if (!listBox) return;

        listBox.innerHTML =
          '<div class="error-card">活動讀取失敗：' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>' +
          '<div class="card-actions"><button class="btn secondary" onclick="loadEventBoard(\'\', true)">重新讀取</button></div>';
      })
      .getEventBoardForWeb();
  }

  function renderEventForm(item) {
    item = item || { eventId: '', type: '活動', name: '', startDate: '', endDate: '', note: '' };

    return '' +
      '<form class="form-card" onsubmit="submitEventForm(event)">' +
        '<input type="hidden" name="eventId" value="' + escapeHtml(item.eventId || '') + '">' +
        '<div class="form-section-title">' + (item.eventId ? '編輯' : '新增活動 / 特惠') + '</div>' +
        selectField('類型', 'type', item.type || '活動', ['活動', '特惠']) +
        textField('名稱', 'name', item.name, true) +
        dateField('開始日期', 'startDate', item.startDate) +
        dateField('結束日期', 'endDate', item.endDate) +
        textareaField('說明', 'note', item.note) +
        '<div class="form-actions">' +
          (item.eventId ? '<button type="button" class="btn secondary" onclick="cancelEditEvent()">取消編輯</button>' : '') +
          '<button type="submit" class="btn primary">' + (item.eventId ? '更新' : '建立') + '</button>' +
        '</div>' +
      '</form>';
  }

  function startEditEvent(eventId) {
    var item = findBoardEvent(eventId);
    if (!item) return;

    var box = document.getElementById('eventFormBox');
    if (box) box.innerHTML = renderEventForm(item);
  }

  function cancelEditEvent() {
    var box = document.getElementById('eventFormBox');
    if (box) box.innerHTML = renderEventForm(null);
  }

  function findBoardEvent(eventId) {
    var events = (state.eventBoard && state.eventBoard.events) || [];

    return events.find(function(item) {
      return String(item.eventId) === String(eventId);
    }) || null;
  }

  function submitEventForm(event) {
    event.preventDefault();

    var form = event.target;
    setFormBusy(form, true, '儲存中...');

    var data = new FormData(form);
    var item = {
      eventId: data.get('eventId') || '',
      type: data.get('type') || '活動',
      name: data.get('name') || '',
      startDate: data.get('startDate') || '',
      endDate: data.get('endDate') || '',
      note: data.get('note') || ''
    };

    serverRun()
      .withSuccessHandler(function(result) {
        state.eventBoard = result;
        state.eventBoardLoadedAt = Date.now();
        state.personEventsCache = {};
        state.personEventsCacheTimes = {};
        showToast(result.message || '已儲存');
        completeFormDraft(form);

        var formBox = document.getElementById('eventFormBox');
        if (formBox) formBox.innerHTML = renderEventForm(null);

        var listBox = document.getElementById('eventListBox');
        if (listBox) listBox.innerHTML = renderEventList();
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .saveEventForWeb(item);
  }

  function deleteEvent(eventId) {
    var item = findBoardEvent(eventId);
    var name = item ? item.name : '';
    var invited = item ? Number(item.invitedCount || 0) : 0;

    var message = invited
      ? '確定要刪除「' + name + '」嗎？連同 ' + invited + ' 筆邀約紀錄一起刪除，無法復原。'
      : '確定要刪除「' + name + '」嗎？';

    showConfirm(message, function() {
      showToast('正在刪除...');

      serverRun()
        .withSuccessHandler(function(result) {
          state.eventBoard = result;
        state.eventBoardLoadedAt = Date.now();
          state.personEventsCache = {};
          state.personEventsCacheTimes = {};
          showToast(result.message || '已刪除');

          var listBox = document.getElementById('eventListBox');
          if (listBox) listBox.innerHTML = renderEventList();
        })
        .withFailureHandler(handleActionError)
        .deleteEventForWeb(eventId);
    }, { danger: true, confirmText: '刪除' });
  }

  function renderEventList() {
    if (!state.eventBoard) {
      return '<div class="empty-card">正在讀取活動...</div>';
    }

    var events = state.eventBoard.events || [];

    if (!events.length) {
      return renderEmpty('還沒有建立任何活動或特惠。');
    }

    var active = events.filter(function(item) { return !item.expired; });
    var expired = events.filter(function(item) { return item.expired; });

    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="info-title">進行中 ' + active.length + ' 項</div>' +
        (active.length ? active.map(renderEventCard).join('') : '<div class="note-box">目前沒有進行中的活動或特惠。</div>') +
      '</section>' +
      (expired.length ?
        '<section class="settings-card settings-group">' +
          '<div class="info-title">已過期 ' + expired.length + ' 項</div>' +
          '<div class="note-box">過期的不會自動刪除，確認不需要了再自己刪。</div>' +
          expired.map(renderEventCard).join('') +
        '</section>' : '');
  }

  function refreshEventListInPlace() {
    var box = document.getElementById('eventListBox');
    if (!box) return;
    var openIds = Array.prototype.map.call(box.querySelectorAll('details[data-event-id][open]'), function(el) { return el.dataset.eventId; });
    box.innerHTML = renderEventList();
    Array.prototype.forEach.call(box.querySelectorAll('details[data-event-id]'), function(el) { el.open = openIds.indexOf(el.dataset.eventId) >= 0; });
  }

  function deleteSingleEventInvite(inviteId, button) {
    var item = ((state.eventBoard && state.eventBoard.invites) || []).find(function(invite) { return invite.inviteId === inviteId; });
    if (!item) return;
    showConfirm('刪除「' + (item.name || '此人員') + '」在「' + (item.eventName || '此活動') + '」的這筆邀約？只移除本筆登記，不會刪除人員、活動或其他人的紀錄。', function() {
      setButtonBusy(button, true, '刪除中…');
      serverRun(false).withSuccessHandler(function(result) {
        state.eventBoard = result;
        state.eventBoardLoadedAt = Date.now();
        var personId = result.personId || item.personId;
        var remaining = (result.invites || []).filter(function(invite) { return invite.personId === personId; });
        if (state.crmCache[personId]) state.crmCache[personId].eventInvites = remaining;
        delete state.personEventsCache[personId];
        delete state.personEventsCacheTimes[personId];
        refreshEventListInPlace();
        if (state.currentPersonDetailId === personId) {
          renderEventMiniBox({personId: personId, eventInvites: remaining});
          if (document.getElementById('personEventBox')) loadPersonEvents(personId, true);
        }
        showToast(result.message || '已刪除這筆邀約');
      }).withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      }).deleteEventInviteForWeb(inviteId);
    }, {danger: true, confirmText: '刪除這筆邀約'});
  }

  // 登記狀態的標準順序，跟登記時看到的選項一致。
  function eventResultOptionsFor(type) {
    return type === '特惠'
      ? ['未登記', '考慮中', '要買', '不買', '有買', '沒買', '拒絕']
      : ['未登記', '參加', '不參加', '考慮中', '要參加但沒來'];
  }

  // 名單依狀態分群（順序同登記選項），同狀態內再依姓名，避免混在一起難看。
  function sortInviteesByStatus(invites, type) {
    var order = eventResultOptionsFor(type);
    var rank = function(status) {
      var index = order.indexOf(String(status || '未登記'));
      return index < 0 ? order.length : index;
    };

    return invites.slice().sort(function(a, b) {
      var byStatus = rank(a.resultStatus) - rank(b.resultStatus);
      if (byStatus !== 0) return byStatus;

      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant');
    });
  }

  function renderEventCard(item) {
    var invitees = sortInviteesByStatus(
      ((state.eventBoard && state.eventBoard.invites) || []).filter(function(invite) {
        return String(invite.eventId) === String(item.eventId);
      }),
      item.type
    );

    return '' +
      '<div class="event-card">' +
        '<div class="settings-name">' + escapeHtml(item.name) + '</div>' +
        '<div class="tag-row">' +
          '<span class="tag ' + (item.type === '特惠' ? 'yellow' : 'blue') + '">' + escapeHtml(item.type || '活動') + '</span>' +
          (item.startDate || item.endDate ? '<span class="tag tea">' + escapeHtml((item.startDate || '') + (item.endDate ? ' ～ ' + item.endDate : '')) + '</span>' : '') +
          (item.expired ? '<span class="tag tea">已過期</span>' : '') +
          '<span class="tag green">邀約 ' + Number(item.invitedCount || 0) + ' 人</span>' +
          (Number(item.doneCount || 0) ? '<span class="tag green">' + (item.type === '特惠' ? '有買 ' : '參加 ') + item.doneCount + '</span>' : '') +
          (Number(item.missedCount || 0) ? '<span class="tag yellow">' + (item.type === '特惠' ? '沒買 ' : '要參加但沒來 ') + item.missedCount + '</span>' : '') +
          (Number(item.declinedCount || 0) ? '<span class="tag tea">' + (item.type === '特惠' ? '拒絕 ' : '不參加 ') + item.declinedCount + '</span>' : '') +
        '</div>' +
        (item.note ? '<div class="person-meta">' + escapeHtml(item.note) + '</div>' : '') +
        (invitees.length ?
          '<details class="event-invitee-list" data-event-id="' + escapeHtml(item.eventId) + '">' +
            '<summary>看邀約名單 ' + invitees.length + ' 人</summary>' +
            invitees.map(function(invite) {
              return '' +
                '<div class="event-invitee-row">' +
                  renderPersonInlineLink(invite.personId, invite.name || '未命名') +
                  '<span class="person-meta">' + escapeHtml(invite.resultStatus || '未登記') + (invite.note ? '｜' + escapeHtml(invite.note) : '') + '</span>' +
                  '<div class="event-invitee-actions">' +
                    '<button type="button" class="btn secondary" onclick="openPersonInviteDialog(\'' + escapeJs(invite.personId) + '\',\'' + escapeJs(item.eventId) + '\',\'' + escapeJs(invite.inviteId) + '\')">修改登記</button>' +
                    '<button type="button" class="btn danger" onclick="deleteSingleEventInvite(\'' + escapeJs(invite.inviteId) + '\',this)">刪除邀約</button>' +
                  '</div>' +
                '</div>';
            }).join('') +
          '</details>' : '') +
        '<div class="card-actions">' +
          '<button class="btn secondary" onclick="startEditEvent(\'' + escapeJs(item.eventId) + '\')">編輯</button>' +
          '<button class="btn danger" onclick="deleteEvent(\'' + escapeJs(item.eventId) + '\')">刪除整個活動／特惠</button>' +
        '</div>' +
      '</div>';
  }

  function renderPersonEventTab(person) {
    var cached = state.personEventsCache[person.personId];

    return '' +
      '<section class="info-card crm-card">' +
        renderPersonEventHeading(person.personId, '活動與特惠') +
        '<div class="detail-subtitle">打勾代表已經邀約過，勾了之後可以登記結果。</div>' +
        '<div id="personEventBox" class="note-box">' +
          (cached ? renderPersonEventContent(cached) : '讀取中...') +
        '</div>' +
      '</section>';
  }

  function loadPersonEvents(personId, forceReload) {
    if (!personId) return;

    var cached = state.personEventsCache[personId];
    var cacheAge = Date.now() - (state.personEventsCacheTimes[personId] || 0);

    if (cached && !forceReload) {
      renderPersonEventBox(cached);

      // 兩分鐘內切回這個分頁就直接用快取，不再打伺服器。
      if (cacheAge < CRM_CACHE_TTL) return;
    }

    serverRun()
      .withSuccessHandler(function(result) {
        state.personEventsCache[personId] = result || { personId: personId, events: [] };
        state.personEventsCacheTimes[personId] = Date.now();
        if (state.currentPersonDetailId !== personId) return;
        renderPersonEventBox(state.personEventsCache[personId]);
      })
      .withFailureHandler(function(error) {
        var box = document.getElementById('personEventBox');
        if (!box) return;

        box.innerHTML =
          '<div class="error-card">活動讀取失敗：' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>' +
          '<div class="card-actions"><button class="btn secondary" onclick="loadPersonEvents(\'' + escapeJs(personId) + '\', true)">重新讀取</button></div>';
      })
      .getPersonEventsForWeb(personId);
  }

  function renderPersonEventBox(data) {
    var box = document.getElementById('personEventBox');
    if (!box) return;

    box.innerHTML = renderPersonEventContent(data);
  }

  function renderPersonEventContent(data) {
    var personId = (data && data.personId) || state.currentPersonDetailId;
    var events = (data && data.events) || [];

    if (!events.length) {
      return '<div class="note-box">還沒有建立活動或特惠。</div>';
    }

    var active = events.filter(function(item) { return !item.expired; });
    var expired = events.filter(function(item) { return item.expired; });

    return '' +
      (active.length
        ? active.map(function(item) { return renderPersonEventRow(personId, item); }).join('')
        : '<div class="note-box">目前沒有進行中的活動或特惠。</div>') +
      (expired.length
        ? '<details class="event-expired-group">' +
            '<summary>已過期 ' + expired.length + ' 項</summary>' +
            expired.map(function(item) { return renderPersonEventRow(personId, item); }).join('') +
          '</details>'
        : '');
  }

  function renderPersonEventRow(personId, item) {
    var options = item.resultOptions || (item.type === '特惠' ? ['未登記', '考慮中', '要買', '不買', '有買', '沒買', '拒絕'] : ['未登記', '參加', '不參加', '考慮中', '要參加但沒來']);
    var current = item.resultStatus || '未登記';

    return '' +
      '<div class="event-invite-row' + (item.invited ? ' invited' : '') + '" id="evrow-' + escapeHtml(item.eventId) + '">' +
        '<label class="checkbox-chip event-invite-check">' +
          '<input type="checkbox" ' + (item.invited ? 'checked' : '') + ' onchange="toggleEventInvite(\'' + escapeJs(item.eventId) + '\', \'' + escapeJs(personId) + '\', this.checked)">' +
          escapeHtml(item.name) +
        '</label>' +
        '<div class="tag-row">' +
          '<span class="tag ' + (item.type === '特惠' ? 'yellow' : 'blue') + '">' + escapeHtml(item.type || '活動') + '</span>' +
          (item.endDate ? '<span class="tag tea">至 ' + escapeHtml(item.endDate) + '</span>' : '') +
          (item.expired ? '<span class="tag tea">已過期</span>' : '') +
        '</div>' +
        (item.note ? '<div class="person-meta">' + escapeHtml(item.note) + '</div>' : '') +
        (item.invited ?
          '<div class="event-invite-result">' +
            '<div class="chips" data-picked="' + escapeHtml(current) + '">' +
              options.map(function(option) {
                return '<button type="button" class="chip ' + (current === option ? 'active' : '') + '" onclick="pickEventResult(this, \'' + escapeJs(option) + '\')">' + escapeHtml(option) + '</button>';
              }).join('') +
            '</div>' +
            '<input class="search-input event-invite-note" type="text" value="' + escapeHtml(item.inviteNote || '') + '" placeholder="他的反應（例如：說要考慮、當天有事、直接拒絕）">' +
            '<div class="card-actions">' +
              '<button type="button" class="btn primary event-invite-save" onclick="submitEventInvite(\'' + escapeJs(item.eventId) + '\', \'' + escapeJs(personId) + '\')">儲存登記</button>' +
            '</div>' +
          '</div>' : '') +
      '</div>';
  }

  // 選結果只改畫面，不打伺服器；按「儲存登記」才送出一次。
  function pickEventResult(button, option) {
    var group = button.parentNode;
    if (!group) return;

    Array.prototype.forEach.call(group.querySelectorAll('.chip'), function(chip) {
      chip.classList.remove('active');
    });

    button.classList.add('active');
    group.setAttribute('data-picked', option);
  }

  function submitEventInvite(eventId, personId) {
    var row = document.getElementById('evrow-' + eventId);
    if (!row) return;

    var group = row.querySelector('.chips');
    var noteInput = row.querySelector('.event-invite-note');
    var button = row.querySelector('.event-invite-save');

    var status = group ? (group.getAttribute('data-picked') || '未登記') : '未登記';
    var note = noteInput ? noteInput.value : '';

    setButtonBusy(button, true, '儲存中...');

    serverRun(false)
      .withSuccessHandler(function(result) {
        state.personEventsCache[personId] = result;
        state.personEventsCacheTimes[personId] = Date.now();
        state.eventBoard = null;
        setButtonBusy(button, false);
        showToast(result.message || '已儲存');
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .updateEventInviteForWeb(eventId, personId, status, note);
  }

  function toggleEventInvite(eventId, personId, checked) {
    showToast(checked ? '登記邀約中...' : '取消邀約中...');

    serverRun()
      .withSuccessHandler(function(result) {
        state.personEventsCache[personId] = result;
        state.personEventsCacheTimes[personId] = Date.now();
        state.eventBoard = null;
        showToast(result.message || '已更新');
        renderPersonEventBox(result);
      })
      .withFailureHandler(function(error) {
        handleActionError(error);
        loadPersonEvents(personId, true);
      })
      .toggleEventInviteForWeb(eventId, personId, checked);
  }

  /*************************************************
   * 行程：七天三時段
   *************************************************/

  var SCHEDULE_SLOTS = ['早上', '下午', '晚上'];
  var SCHEDULE_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

  function scheduleWeekStart(offsetWeeks) {
    var base = new Date();
    base.setHours(0, 0, 0, 0);
    // 以星期一為一週的開始。台灣的行事曆習慣，而且週末排在一起比較好看。
    var weekday = (base.getDay() + 6) % 7;
    base.setDate(base.getDate() - weekday + (offsetWeeks || 0) * 7);
    return base;
  }

  function scheduleDateText(date) {
    var month = date.getMonth() + 1;
    var day = date.getDate();
    return date.getFullYear() + '-' +
      (month < 10 ? '0' : '') + month + '-' +
      (day < 10 ? '0' : '') + day;
  }

  function renderSchedulePage() {
    recordView('renderSchedulePage', []);
    var start = scheduleWeekStart(state.scheduleWeekOffset || 0);
    var startText = scheduleDateText(start);

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('行程') +
        '<div class="back-row"><button class="back-button" onclick="renderHome()">＜ 返回名單</button></div>' +

        '<section class="info-card">' +
          '<div class="schedule-nav">' +
            '<button type="button" class="btn secondary" onclick="moveScheduleWeek(-1)">＜ 上週</button>' +
            '<div class="schedule-range" id="scheduleRange">' +
              escapeHtml(scheduleRangeText(start)) +
            '</div>' +
            '<button type="button" class="btn secondary" onclick="moveScheduleWeek(1)">下週 ＞</button>' +
          '</div>' +
          (state.scheduleWeekOffset
            ? '<button type="button" class="btn secondary full" onclick="moveScheduleWeek(0, true)">回到本週</button>'
            : '') +
        '</section>' +

        '<section id="scheduleGrid" class="schedule-grid">' +
          (state.scheduleLoadedWeek === startText
            ? ''
            : '<div class="empty-card">正在讀取行程...</div>') +
        '</section>' +

        renderBottomNav('') +
      '</main>';

    // 同一週的資料已經在手上就直接畫。存完行程回來時資料早就是對的，
    // 再抓一次只是讓人多看一次「正在讀取行程...」。
    if (state.scheduleLoadedWeek === startText) renderScheduleGrid(startText);
    else loadSchedule(startText);
  }

  function scheduleRangeText(start) {
    var end = new Date(start.getTime());
    end.setDate(end.getDate() + 6);
    return (start.getMonth() + 1) + '/' + start.getDate() + ' – ' +
           (end.getMonth() + 1) + '/' + end.getDate();
  }

  function moveScheduleWeek(step, reset) {
    state.scheduleWeekOffset = reset ? 0 : (state.scheduleWeekOffset || 0) + step;
    renderSchedulePage();
  }

  function loadSchedule(startText) {
    serverRun()
      .withSuccessHandler(function(result) {
        state.scheduleItems = (result && result.items) || [];
        state.scheduleLoadedWeek = startText;
        renderScheduleGrid(startText);
      })
      .withFailureHandler(function(error) {
        document.getElementById('scheduleGrid').innerHTML =
          '<div class="error-card">讀取行程失敗：' + escapeHtml(errorMessage(error)) + '</div>';
      })
      .readScheduleForWeb(startText, 7);
  }

  function renderScheduleGrid(startText) {
    var box = document.getElementById('scheduleGrid');
    if (!box) return;

    var byKey = {};
    (state.scheduleItems || []).forEach(function(item) {
      var key = item.date + '|' + item.slot;
      if (!byKey[key]) byKey[key] = [];
      byKey[key].push(item);
    });

    var todayText = getTodayText();
    var start = new Date(startText.slice(0, 4), Number(startText.slice(5, 7)) - 1,
                         startText.slice(8, 10));

    // 表頭只寫一次，不要每天都重複三個「早午晚」——
    // 重複七次會吃掉整整一個畫面的高度。
    var html = '<div class="week-row week-head">' +
        '<div class="week-daycell"></div>' +
        SCHEDULE_SLOTS.map(function(slot) {
          return '<div class="week-slot-name">' + slot + '</div>';
        }).join('') +
      '</div>';

    for (var i = 0; i < 7; i += 1) {
      var day = new Date(start.getTime());
      day.setDate(day.getDate() + i);
      var dateText = scheduleDateText(day);
      var isToday = dateText === todayText;
      var isWeekend = day.getDay() === 0 || day.getDay() === 6;

      html += '<div class="week-row' + (isToday ? ' is-today' : '') +
          (isWeekend ? ' is-weekend' : '') + '">' +
          '<div class="week-daycell">' +
            '<span class="week-weekday">' + SCHEDULE_WEEKDAYS[day.getDay()] + '</span>' +
            '<span class="week-date">' + (day.getMonth() + 1) + '/' + day.getDate() + '</span>' +
          '</div>' +
          SCHEDULE_SLOTS.map(function(slot) {
            return renderScheduleCell(dateText, slot, byKey[dateText + '|' + slot] || []);
          }).join('') +
        '</div>';
    }

    box.innerHTML = html;
  }

  function renderScheduleCell(dateText, slot, items) {
    var onclick = ' onclick="openScheduleCell(\'' + escapeJs(dateText) + '\', \'' +
      escapeJs(slot) + '\')"';

    if (!items.length) {
      // 空格不放「＋」。21 個加號是噪音，整格可以點就夠了。
      return '<button type="button" class="week-cell is-empty"' + onclick +
        ' aria-label="' + escapeHtml(dateText + ' ' + slot + ' 排一件事') + '"></button>';
    }

    var first = items[0];
    var mark = first.status === 'done' ? '✓' : (first.status === 'undone' ? '✕' : '');

    return '<button type="button" class="week-cell has-items' +
        (first.status ? ' is-' + first.status : '') + '"' + onclick + '>' +
        '<span class="week-cell-title">' +
          (mark ? '<span class="week-cell-mark">' + mark + '</span>' : '') +
          escapeHtml(first.title) +
        '</span>' +
        (first.personName
          ? '<span class="week-cell-person">' + escapeHtml(first.personName) + '</span>'
          : '') +
        (items.length > 1
          ? '<span class="week-cell-more">+' + (items.length - 1) + '</span>'
          : '') +
      '</button>';
  }

  // 空格直接開新增；已經有東西就先列出來讓你挑要改哪一件。
  function openScheduleCell(dateText, slot) {
    var items = (state.scheduleItems || []).filter(function(item) {
      return item.date === dateText && item.slot === slot;
    });

    if (!items.length) {
      openScheduleEditor(dateText, slot, '');
      return;
    }

    // 這是一份清單，不是表單。mountRecordEditor 只會撈 <form>，
    // 走那條路的話整頁會是空的——所以用一般頁面渲染。
    recordView('openScheduleCell', [dateText, slot]);
    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('這一格') +
        '<div class="back-row"><button class="back-button" onclick="renderSchedulePage()">＜ 返回</button></div>' +
        '<div class="form-title">' + escapeHtml(dateText) + '　' + escapeHtml(slot) + '</div>' +
        '<section class="info-card">' +
          items.map(function(item) {
            var mark = item.status === 'done' ? '✓ 完成'
              : (item.status === 'undone' ? '✕ 沒做成' : '');
            return '<button type="button" class="cell-item' +
                (item.status ? ' is-' + item.status : '') + '"' +
                ' onclick="openScheduleEditor(\'' + escapeJs(dateText) + '\', \'' +
                escapeJs(slot) + '\', \'' + escapeJs(item.scheduleId) + '\')">' +
                '<span class="cell-item-title">' + escapeHtml(item.title) + '</span>' +
                (item.personName
                  ? '<span class="cell-item-person">' + escapeHtml(item.personName) + '</span>'
                  : '') +
                (item.note
                  ? '<span class="cell-item-note">' + escapeHtml(item.note) + '</span>'
                  : '') +
                (mark ? '<span class="cell-item-mark">' + mark + '</span>' : '') +
              '</button>';
          }).join('') +
          '<button type="button" class="btn primary full" onclick="openScheduleEditor(\'' +
            escapeJs(dateText) + '\', \'' + escapeJs(slot) + '\', \'\')">＋ 再排一件</button>' +
        '</section>' +
        renderBottomNav('') +
      '</main>';
  }

  function openScheduleEditor(dateText, slot, scheduleId, presetPersonId) {
    var existing = (state.scheduleItems || []).filter(function(item) {
      return item.scheduleId === scheduleId;
    })[0];

    // 從人員頁進來時 state.scheduleItems 是別週的，找不到那一筆，
    // 所以也去 bundle 裡撈一次。
    if (!existing && scheduleId) {
      var byPerson = (state.crmBundle || {}).schedulesByPerson || {};
      Object.keys(byPerson).forEach(function(key) {
        byPerson[key].forEach(function(item) {
          if (item.scheduleId === scheduleId) existing = item;
        });
      });
    }

    if (existing) {
      dateText = existing.date;
      slot = existing.slot;
    }

    // 從哪個人的頁面進來的就回哪裡去。存完被丟到週表，
    // 但你根本還在看那個人——那是另一個 UX 問題。
    var backTo = presetPersonId || (existing && existing.personId
      && state.currentPersonDetailId === existing.personId
      ? existing.personId : '');

    var html =
      '<main class="app-shell">' +
        renderTopBar(existing ? '改行程' : '排一件事') +
        '<div class="back-row"><button class="back-button" onclick="' +
          (backTo ? 'renderPersonDetail(\'' + escapeJs(backTo) + '\')' : 'renderSchedulePage()') +
          '">＜ 返回</button></div>' +
        '<form class="form-card" onsubmit="submitScheduleForm(event)">' +
          '<input type="hidden" name="backTo" value="' + escapeHtml(backTo) + '">' +
          '<input type="hidden" name="scheduleId" value="' +
            escapeHtml(existing ? existing.scheduleId : '') + '">' +
          // 日期與時段本來是隱藏欄位，從人員頁新增時根本填不了。
          // 改成可編輯之後，從格子點進去也能直接改期，不用刪掉重排。
          dateField('哪一天', 'date', dateText) +
          renderScheduleSlotField(slot) +
          '<div class="field"><label>要做什麼</label>' +
            '<input type="text" name="title" maxlength="200" required' +
              ' placeholder="例如：跟美萍見面" value="' +
              escapeHtml(existing ? existing.title : '') + '"></div>' +
          // 選人是這張表唯一贏過一般行事曆的地方，但不強迫填。
          personSearchField('跟誰（可以不填）', 'personId',
                            existing ? existing.personId : (presetPersonId || ''),
                            '', '沒有特定對象') +
          '<div class="field"><label>備註（要跟他幹嘛）</label>' +
            '<textarea name="note" rows="2" maxlength="500"' +
              ' placeholder="例如：帶試用包過去、問她上次那個問題">' +
              escapeHtml(existing ? (existing.note || '') : '') + '</textarea></div>' +
          // 跟叮嚀卡同一套：完成／沒做成，兩個都可以不選。
          renderScheduleStatusField(existing ? (existing.status || '') : '') +
          '<div class="form-actions">' +
            '<button type="button" class="btn secondary" onclick="' +
              (backTo ? 'renderPersonDetail(\'' + escapeJs(backTo) + '\')' : 'renderSchedulePage()') +
              '">取消</button>' +
            '<button type="submit" class="btn primary">儲存</button>' +
          '</div>' +
        '</form>' +
        // 刪除一定要放在 form 外面的 .danger-zone。
        // mountRecordEditor 會把 .form-actions 裡的 type="button"
        // onclick 全部改寫成關閉視窗，放裡面等於按了什麼都不會發生。
        (existing
          ? '<section class="form-card danger-zone">' +
              '<div class="form-actions">' +
                '<button type="button" class="btn danger full" onclick="deleteScheduleItem(\'' +
                  escapeJs(existing.scheduleId) + '\', \'' + escapeJs(backTo) + '\')">' +
                  '刪除這筆行程</button>' +
              '</div>' +
            '</section>'
          : '') +
        renderBottomNav('') +
      '</main>';

    mountRecordEditor(html, existing ? '改行程' : '排一件事');
  }

  function renderScheduleSlotField(slot) {
    return '<div class="field"><label>時段</label>' +
      '<input type="hidden" name="slot" value="' + escapeHtml(slot) + '">' +
      '<div class="sched-status-row">' +
        SCHEDULE_SLOTS.map(function(name) {
          return '<button type="button" class="sched-slot' +
            (name === slot ? ' is-on' : '') + '"' +
            ' onclick="pickScheduleSlot(this, \'' + escapeJs(name) + '\')">' +
            escapeHtml(name) + '</button>';
        }).join('') +
      '</div></div>';
  }

  // 時段一定要有一個，所以不像完成狀態那樣可以取消。
  function pickScheduleSlot(button, value) {
    var field = button.closest('.field');
    field.querySelector('input[type="hidden"]').value = value;
    field.querySelectorAll('.sched-slot').forEach(function(item) {
      item.classList.toggle('is-on', item === button);
    });
  }

  // 已經選了又想取消時，再點一次同一顆就清掉——
  // 不然一旦選了就只能在完成／沒做成之間二選一，回不到「還沒決定」。
  function renderScheduleStatusField(status) {
    return '<div class="field"><label>做了嗎</label>' +
      '<input type="hidden" name="status" value="' + escapeHtml(status) + '">' +
      '<div class="sched-status-row">' +
        '<button type="button" class="sched-status done' +
          (status === 'done' ? ' is-on' : '') + '"' +
          ' onclick="toggleScheduleStatus(this, \'done\')">✓ 完成</button>' +
        '<button type="button" class="sched-status undone' +
          (status === 'undone' ? ' is-on' : '') + '"' +
          ' onclick="toggleScheduleStatus(this, \'undone\')">✕ 沒做成</button>' +
      '</div></div>';
  }

  function toggleScheduleStatus(button, value) {
    var field = button.closest('.field');
    var hidden = field.querySelector('input[type="hidden"]');
    var next = hidden.value === value ? '' : value;
    hidden.value = next;
    field.querySelectorAll('.sched-status').forEach(function(item) {
      item.classList.toggle('is-on',
        next && item.classList.contains(next));
    });
  }

  function submitScheduleForm(event) {
    event.preventDefault();
    var form = event.target;
    setFormBusy(form, true, '儲存中...');
    var data = new FormData(form);

    var backTo = data.get('backTo') || '';

    serverRun()
      .withSuccessHandler(function(result) {
        showToast('行程已儲存');
        // 後端已經把存好的那一筆回傳了，直接更新本地就好。
        // 原本是重抓整包 crmBundle（所有人的跟進、背景、活動、邀約）
        // 再讓行程頁又去抓一次週表——進去新增再出來要等兩趟。
        applyScheduleChange(result && result.item, null);
        if (backTo) finishRecordEdit(form, 'renderPersonDetail', [backTo]);
        else finishRecordEdit(form, 'renderSchedulePage', []);
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .saveScheduleForWeb({
        scheduleId: data.get('scheduleId') || '',
        date: data.get('date') || '',
        slot: data.get('slot') || '',
        title: data.get('title') || '',
        personId: data.get('personId') || '',
        note: data.get('note') || '',
        status: data.get('status') || ''
      });
  }

  // 存檔或刪除之後，直接改本地的兩份資料：
  //   state.scheduleItems        → 週表在用
  //   crmBundle.schedulesByPerson → 人員頁在用
  // 這樣就不必為了看到新的那一筆而重抓整包。
  function applyScheduleChange(item, removedId) {
    var id = removedId || (item && item.scheduleId);
    if (!id) return;

    // 先把舊的那一筆從兩邊都拿掉
    state.scheduleItems = (state.scheduleItems || []).filter(function(row) {
      return row.scheduleId !== id;
    });

    var bundle = state.crmBundle || (state.crmBundle = {});
    var byPerson = bundle.schedulesByPerson || (bundle.schedulesByPerson = {});
    Object.keys(byPerson).forEach(function(key) {
      byPerson[key] = byPerson[key].filter(function(row) {
        return row.scheduleId !== id;
      });
      if (!byPerson[key].length) delete byPerson[key];
    });

    if (!item) return;

    // 週表只放正在看的那一週，別週的存進去只會讓格子多出不該有的東西。
    var start = scheduleDateText(scheduleWeekStart(state.scheduleWeekOffset || 0));
    var end = new Date(start.slice(0, 4), Number(start.slice(5, 7)) - 1,
                       Number(start.slice(8, 10)) + 7);
    if (item.date >= start && item.date < scheduleDateText(end)) {
      state.scheduleItems.push(item);
    }

    // 人員頁只看今天以後的，跟後端的規則一致。
    if (item.personId && item.date >= getTodayText()) {
      if (!byPerson[item.personId]) byPerson[item.personId] = [];
      byPerson[item.personId].push(item);
      byPerson[item.personId].sort(function(a, b) {
        return String(a.date).localeCompare(String(b.date));
      });
    }
  }

  function deleteScheduleItem(scheduleId, backTo) {
    showConfirm('確定要刪除這筆行程嗎？', function() {
      showToast('正在刪除...');
      serverRun()
        .withSuccessHandler(function() {
          showToast('行程已刪除');
          applyScheduleChange(null, scheduleId);
          if (backTo) renderPersonDetail(backTo);
          else renderSchedulePage();
        })
        .withFailureHandler(handleActionError)
        .deleteScheduleForWeb(scheduleId);
    });
  }

  function refreshHandbookTodoCount() {
    var badge = document.getElementById('handbookTodoCount');
    if (!badge) return;
    var count = countNextActions();
    badge.textContent = count > 0 ? String(count) : '';
    badge.hidden = count <= 0;
  }

  function setHandbookSectionTab(tab) {
    state.handbookSectionTab = tab === 'timeline' ? 'timeline' : 'todo';
    var toolbar = document.getElementById('handbookToolbar');
    if (toolbar) {
      toolbar.querySelectorAll('.handbook-tab-btn').forEach(function(btn) {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === state.handbookSectionTab);
      });
    }
    var body = document.getElementById('handbookSectionBody');
    if (body) body.innerHTML = renderHandbookSectionBody();
    if (state.handbookSectionTab === 'timeline') loadHandbookTimeline();
  }

  function renderHandbookSectionBody() {
    var tab = state.handbookSectionTab === 'timeline' ? 'timeline' : 'todo';
    if (tab === 'timeline') {
      return '' +
        '<section class="handbook-search-bar">' +
          '<input class="search-input" type="search" value="' + escapeHtml(state.handbookTimelineQuery || '') + '" placeholder="搜尋姓名、內容、跟進方式…" oninput="handleHandbookTimelineSearch(this.value)">' +
        '</section>' +
        '<section id="handbookTimelineBox" class="journal-list">' +
          renderHandbookTimelineList() +
        '</section>';
    }

    return '' +
      '<section class="info-card next-action-section">' +
        '<div class="info-title">下回要做的事</div>' +
        '<div id="nextActionBoard">' + renderNextActionBoard() + '</div>' +
      '</section>' +
      '<div id="doneBoardSlot">' + renderDoneBoard() + '</div>';
  }

  function renderHandbookPage(tab) {
    if (tab === 'todo' || tab === 'timeline') {
      state.handbookSectionTab = tab;
    }
    var activeTab = state.handbookSectionTab === 'timeline' ? 'timeline' : 'todo';
    var todoCount = countNextActions();
    recordView('renderHandbookPage', []);
    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('手帳') +

        '<section id="handbookToolbar" class="handbook-toolbar">' +
          '<div class="handbook-tabs" role="tablist" aria-label="手帳檢視切換">' +
            '<button type="button" class="handbook-tab-btn' + (activeTab === 'todo' ? ' active' : '') + '" data-tab="todo" onclick="setHandbookSectionTab(\'todo\')">' +
              '待辦' +
              '<span id="handbookTodoCount" class="handbook-tab-badge"' + (todoCount > 0 ? '' : ' hidden') + '>' + (todoCount > 0 ? todoCount : '') + '</span>' +
            '</button>' +
            '<button type="button" class="handbook-tab-btn' + (activeTab === 'timeline' ? ' active' : '') + '" data-tab="timeline" onclick="setHandbookSectionTab(\'timeline\')">全部紀錄</button>' +
          '</div>' +
          '<button type="button" class="btn primary handbook-add-btn" onclick="openHandbookPersonPicker()">＋ 新增</button>' +
        '</section>' +

        renderVoiceCaptureCard() +

        '<div id="handbookSectionBody">' +
          renderHandbookSectionBody() +
        '</div>' +

        renderBottomNav('handbook') +
      '</main>';

    loadHandbookTimeline();
  }

  var handbookLoading = false;
  function loadHandbookTimeline(force) {
    if (handbookLoading || (!force && crmBundleLoading)) return;
    if (!force && state.handbookTimeline && Date.now() - state.handbookTimelineLoadedAt < CRM_CACHE_TTL) return;
    handbookLoading = true;
    var revision = crmRevision;
    serverRun()
      .withSuccessHandler(function(result) {
        handbookLoading = false;
        if (revision !== crmRevision) return loadHandbookTimeline(true);
        state.handbookTimeline = result || { items: [], total: 0 };
        state.handbookTimelineLoadedAt = Date.now();
        var box = document.getElementById('handbookTimelineBox');
        if (box) box.innerHTML = renderHandbookTimelineList();
      })
      .withFailureHandler(function(error) {
        handbookLoading = false;
        var box = document.getElementById('handbookTimelineBox');
        if (!box) return;

        box.innerHTML =
          '<div class="error-card">手帳讀取失敗：' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>' +
          '<div class="card-actions"><button class="btn secondary" onclick="loadHandbookTimeline()">重新讀取</button></div>';
      })
      .getHandbookTimelineForWeb(300);
  }

  function openHandbookPersonPicker() {
    openInlineDialog('新增手帳', '<label for="handbookPersonSearch">姓名</label><input id="handbookPersonSearch" type="search" autocomplete="off" oninput="filterHandbookPeople(this.value)"><div id="handbookPeopleResults" class="quick-person-results"></div>');
    filterHandbookPeople('');
    document.getElementById('handbookPersonSearch').focus();
  }
  function filterHandbookPeople(query) {
    var q = normalizeText(query);
    var list = state.people.filter(function(person) { return !q || normalizeText(person.name).indexOf(q) >= 0; }).slice(0,30);
    document.getElementById('handbookPeopleResults').innerHTML = list.map(function(person) {
      return '<button type="button" class="quick-person-result" onclick="closeInlineDialog(); openQuickFollowupDrawer(\''+escapeJs(person.personId)+'\')">'+escapeHtml(person.name)+'<small>'+escapeHtml(person.amwayId || person.personId)+'</small></button>';
    }).join('') || '<div class="small-empty">找不到符合的姓名</div>';
  }

  function handleHandbookTimelineSearch(value) {
    state.handbookTimelineQuery = value || '';

    var box = document.getElementById('handbookTimelineBox');
    if (box) box.innerHTML = renderHandbookTimelineList();
  }

  function getHandbookTimelineItems() {
    var items = (state.handbookTimeline && state.handbookTimeline.items) || [];
    var query = normalizeText(state.handbookTimelineQuery);

    if (!query) return items;

    return items.filter(function(item) {
      var owner = state.people.find(function(person) {
        return person.personId === item.personId;
      });

      var target = [
        owner ? owner.name : item.name,
        item.content,
        item.method,
        item.resultStatus,
        item.followupDate
      ].map(normalizeText).join(' ');

      return target.indexOf(query) !== -1;
    });
  }

  function renderHandbookTimelineList() {
    if (!state.handbookTimeline) {
      return '<div class="empty-card">正在讀取手帳...</div>';
    }

    var items = getHandbookTimelineItems();

    if (!items.length) {
      return renderEmpty(state.handbookTimelineQuery ? '找不到符合的手帳紀錄。' : '目前還沒有任何手帳紀錄。');
    }

    var total = Number(state.handbookTimeline.total || 0);
    var loaded = (state.handbookTimeline.items || []).length;
    var more = !state.handbookTimelineQuery && total > loaded
      ? '<div class="note-box">共 ' + total + ' 則，先顯示最近 ' + loaded + ' 則。</div>'
      : '';

    return items.map(renderHandbookTimelineItem).join('') + more;
  }

  function renderHandbookTimelineItem(item) {
    var owner = state.people.find(function(person) {
      return person.personId === item.personId;
    });
    var ownerName = owner ? owner.name : (item.name || '未命名');
    var tagsHtml =
      (item.resultStatus ? '<span class="tag blue">' + escapeHtml(item.resultStatus) + '</span>' : '') +
      (item.nextDate ? '<span class="tag yellow">下次：' + escapeHtml(item.nextDate + (item.nextTime ? ' ' + item.nextTime : '')) + '</span>' : '') +
      (item.calendarEventId ? '<span class="tag green">已加日曆</span>' : '');

    return '' +
      '<div class="followup-item journal-entry is-slim">' +
        '<div class="journal-head">' +
          '<div class="journal-head-main">' +
            renderPersonInlineLink(item.personId, ownerName) +
            '<span class="journal-meta">' + escapeHtml(item.followupDate || '未填日期') + ' · ' + escapeHtml(item.method || '跟進') + '</span>' +
          '</div>' +
          '<div class="journal-mini-actions">' +
            '<button type="button" class="journal-mini-btn" onclick="renderFollowupForm(\'' + escapeJs(item.personId) + '\',\'' + escapeJs(item.followupId) + '\')">編輯</button>' +
            '<button type="button" class="journal-mini-btn is-danger" onclick="deleteFollowupFromItem(\'' + escapeJs(item.followupId) + '\',\'' + escapeJs(item.personId) + '\')">刪除</button>' +
          '</div>' +
        '</div>' +
        '<div class="journal-content-body">' + renderTaggedText(item.content || '') + '</div>' +
        renderNextActionLine(item) +
        (tagsHtml ? '<div class="tag-row">' + tagsHtml + '</div>' : '') +
      '</div>';
  }

  function openPersonHandbook(personId) {
    state.personDetailTab = 'handbook';
    state.handbookTab = 'own';
    renderPersonDetail(personId);
  }

  function renderWaterPage() {
    recordView('renderWaterPage', []);
    var waters = getFilteredWaters();
    var filterNames = ['全部'].concat(state.options.waterProducts || [], ['即將更換']);

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('淨水器更換追蹤') +

        '<section class="detail-title-card">' +
          '<div class="detail-name">淨水器</div>' +
          '<div class="detail-subtitle">eSpring / eSpring Pro 更換追蹤</div>' +
        '</section>' +

        '<div class="chips">' +
          filterNames.map(function(filter) {
            return '<button class="chip ' + (state.waterFilter === filter ? 'active' : '') + '" onclick="setWaterFilter(\'' + escapeJs(filter) + '\')">' + escapeHtml(filter) + '</button>';
          }).join('') +
        '</div>' +

        '<div class="card-actions">' +
          '<button class="btn primary full" onclick="renderWaterForm()">新增淨水器</button>' +
        '</div>' +

        '<section>' +
          '<div class="section-title">淨水器紀錄</div>' +
          '<div id="waterList" class="water-list">' +
            (waters.length ? waters.map(renderWaterCard).join('') : renderEmpty('目前沒有符合條件的淨水器紀錄。')) +
          '</div>' +
        '</section>' +

        renderBottomNav('water') +
      '</main>';

    loadWaterImageSummary();
  }

  function renderWaterCard(water) {
    var mapUrl = buildMapUrl(water.address);
    var info = getComputedWaterInfo(water);
    var imageSummary = state.waterImageSummary[water.waterId];

    return '' +
      '<article class="water-card">' +
        renderWaterCardImagePreview(water, imageSummary) +
        '<div class="water-title">' + escapeHtml(water.productType) + '｜' + escapeHtml(water.ownerName) + '</div>' +
        '<div class="water-meta">' + renderComputedWaterStatus(water) + '</div>' +

        '<div class="tag-row">' +
          (water.lastReplaceDate ? '<span class="tag tea">本次更換：' + escapeHtml(water.lastReplaceDate) + '</span>' : '') +
          (info.nextDate ? '<span class="tag yellow">下次更換：' + escapeHtml(info.nextDate) + '</span>' : '') +
          (info.timeText ? '<span class="tag blue">' + escapeHtml(info.timeText) + '</span>' : '') +
          (water.address ? '<span class="tag green">' + escapeHtml(water.address) + '</span>' : '') +
        '</div>' +

        '<div class="card-actions">' +
          '<button class="btn secondary" onclick="renderWaterForm(\'' + escapeJs(water.waterId) + '\')">編輯</button>' +
          '<button class="btn danger" onclick="deleteWaterRecord(\'' + escapeJs(water.waterId) + '\')">刪除</button>' +
          (mapUrl ? '<a class="btn primary" href="' + mapUrl + '" target="_blank">導航</a>' : '') +
        '</div>' +
      '</article>';
  }

  function renderWaterCardImagePreviewLegacy(water, imageSummary) {
    if (!imageSummary || !imageSummary.first || !imageSummary.first.fileId) return '';

    var image = imageSummary.first;
    var thumbUrl = 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(image.fileId) + '&sz=w640';

    return '' +
      '<a class="water-card-photo" href="' + escapeHtml(image.fileUrl || '#') + '" target="_blank">' +
        '<img src="' + escapeHtml(thumbUrl) + '" alt="' + escapeHtml(image.fileName || '淨水器圖片') + '">' +
        (imageSummary.count > 1 ? '<span>' + imageSummary.count + ' 張</span>' : '') +
      '</a>';
  }

  function renderWaterCardImagePreview(water, imageSummary) {
    if (!imageSummary || !imageSummary.count) return '';

    var waterId = water.waterId || '';
    var expanded = Boolean(state.waterImageExpanded[waterId]);
    var images = imageSummary.items && imageSummary.items.length
      ? imageSummary.items
      : (imageSummary.first ? [imageSummary.first] : []);

    return '' +
      '<div class="water-card-images">' +
        '<button type="button" class="water-image-toggle" onclick="toggleWaterImages(\'' + escapeJs(waterId) + '\')">' +
          (expanded ? '隱藏圖片' : '顯示圖片') +
          '<span>' + escapeHtml(String(imageSummary.count)) + '</span>' +
        '</button>' +
        (expanded
          ? '<div class="water-card-thumbs">' +
              images.map(renderWaterThumbButton).join('') +
              (imageSummary.count > images.length ? '<div class="water-thumbs-note">還有 ' + escapeHtml(String(imageSummary.count - images.length)) + ' 張可到編輯查看</div>' : '') +
            '</div>'
          : '') +
      '</div>';
  }

  function renderWaterThumbButton(image) {
    var thumbUrl = getWaterThumbnailUrl(image.fileId, 260);

    return '' +
      '<button type="button" class="water-card-thumb" onclick="openWaterImageViewer(\'' + escapeJs(image.fileId || '') + '\', \'' + escapeJs(image.fileUrl || '') + '\', \'' + escapeJs(image.fileName || '淨水器圖片') + '\')">' +
        (thumbUrl ? '<img src="' + escapeHtml(thumbUrl) + '" alt="' + escapeHtml(image.fileName || '淨水器圖片') + '">' : '<span>圖片</span>') +
      '</button>';
  }

  function getWaterThumbnailUrl(fileId, size) {
    if (!fileId) return '';
    return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(fileId) + '&sz=w' + (size || 320);
  }

  function toggleWaterImages(waterId) {
    state.waterImageExpanded[waterId] = !state.waterImageExpanded[waterId];

    var list = document.getElementById('waterList');
    if (!list) return;

    var waters = getFilteredWaters();
    list.innerHTML = waters.length
      ? waters.map(renderWaterCard).join('')
      : renderEmpty('目前沒有符合條件的淨水器紀錄。');
  }

  function openWaterImageViewer(fileId, fileUrl, fileName) {
    closeWaterImageViewer();

    var imageUrl = getWaterThumbnailUrl(fileId, 1200) || fileUrl || '';
    if (!imageUrl) return;

    document.body.insertAdjacentHTML('beforeend', '' +
      '<div class="water-image-viewer-overlay" onclick="if (event.target === this) closeWaterImageViewer()">' +
        '<section class="water-image-viewer">' +
          '<div class="water-image-viewer-bar">' +
            '<strong>' + escapeHtml(fileName || '淨水器圖片') + '</strong>' +
            '<button type="button" onclick="closeWaterImageViewer()">關閉</button>' +
          '</div>' +
          '<img src="' + escapeHtml(imageUrl) + '" alt="' + escapeHtml(fileName || '淨水器圖片') + '">' +
          (fileUrl ? '<a href="' + escapeHtml(fileUrl) + '" target="_blank">開啟原圖</a>' : '') +
        '</section>' +
      '</div>');
  }

  function closeWaterImageViewer() {
    var viewer = document.querySelector('.water-image-viewer-overlay');
    if (viewer) viewer.remove();
  }

  function loadWaterImageSummary() {
    if (state.waterImageSummaryLoadedAt && Date.now() - state.waterImageSummaryLoadedAt < 300000) {
      return;
    }

    serverRun()
      .withSuccessHandler(function(summary) {
        state.waterImageSummary = summary || {};
        state.waterImageSummaryLoadedAt = Date.now();
        var list = document.getElementById('waterList');
        if (!list) return;

        var waters = getFilteredWaters();
        list.innerHTML = waters.length
          ? waters.map(renderWaterCard).join('')
          : renderEmpty('目前沒有符合條件的淨水器紀錄。');
      })
      .withFailureHandler(function() {})
      .getWaterImageSummaryForWeb();
  }

  function renderWaterForm(waterId, defaultOwnerId) {
    state.formDirty = false;
    waterId = waterId || '';
    defaultOwnerId = defaultOwnerId || '';

    var isEditing = Boolean(waterId);

    var water = isEditing
      ? state.waters.find(function(w) { return w.waterId === waterId; })
      : createEmptyWater(defaultOwnerId);

    if (isEditing && !water) {
      handleError(new Error('找不到要編輯的淨水器紀錄'));
      return;
    }

    var html =
      '<main class="app-shell">' +
        renderTopBar(isEditing ? '編輯淨水器' : '新增淨水器') +

        '<div class="back-row">' +
          '<button class="back-button" onclick="leaveForm(\'renderWaterPage\')">＜ 返回</button>' +
        '</div>' +

        '<div class="form-title">' + (isEditing ? '編輯淨水器' : '新增淨水器') + '</div>' +

        '<form class="form-card" onsubmit="submitWaterForm(event)">' +
          '<input type="hidden" name="waterId" value="' + escapeHtml(water.waterId || '') + '">' +

          '<div class="form-section-title">擁有人</div>' +
          ownerSelectField(water.ownerId) +

          '<div class="form-section-title">淨水器資料</div>' +
          selectField('產品型號', 'productType', water.productType, state.options.waterProducts) +
          '<div class="field">' +
            '<label>地址</label>' +
            '<input type="text" id="waterAddressInput" name="address"' +
              ' value="' + escapeHtml(water.address || '') + '"' +
              ' data-autofill="' + escapeHtml(water.address || '') + '"' +
              ' oninput="updateWaterAddressHint()">' +
            '<div id="waterAddressHint" class="field-hint"></div>' +
          '</div>' +
          '<label class="water-address-sync" id="waterAddressSyncBox" hidden>' +
            '<input type="checkbox" name="applyAddressToOwner" value="1">' +
            '<span id="waterAddressSyncLabel">一併存成擁有人的個人地址</span>' +
          '</label>' +
          dateField('本次更換日期', 'lastReplaceDate', water.lastReplaceDate) +

          '<div class="form-section-title">備註</div>' +
          textareaField('備註', 'note', water.note) +

          '<div class="form-section-title">圖片</div>' +
          '<div class="field">' +
            '<label>上傳圖片</label>' +
            '<input type="file" name="waterImages" accept="image/*" multiple>' +
          '</div>' +
          (isEditing ? '<div id="waterImageBox" class="water-image-box">讀取圖片中...</div>' : '<div class="note-box">儲存後會上傳圖片。</div>') +

          '<div class="form-actions">' +
            '<button type="button" class="btn secondary" onclick="leaveForm(\'renderWaterPage\')">取消</button>' +
            '<button type="submit" class="btn primary">儲存淨水器</button>' +
          '</div>' +
        '</form>' +

        (isEditing ? renderWaterDangerZone(water.waterId, water.ownerId) : '') +
        renderBottomNav('water') +
      '</main>';

    mountRecordEditor(html, isEditing ? '編輯淨水器' : '新增淨水器');
    updateWaterAddressHint();

    if (isEditing) {
      loadWaterImages(water.waterId);
    }
  }

  // 選了擁有人就把他的地址帶進來。只有在地址欄還空著、
  // 或裡面放的就是上一個人帶進來的值時才覆蓋——你自己打過的字不能動。
  function onWaterOwnerPicked(personId) {
    var input = document.getElementById('waterAddressInput');
    if (!input) return;

    var owner = state.people.filter(function(person) {
      return person.personId === personId;
    })[0];

    var current = String(input.value || '').trim();
    var autofilled = String(input.getAttribute('data-autofill') || '').trim();

    if (owner && owner.address && (!current || current === autofilled)) {
      input.value = owner.address;
      input.setAttribute('data-autofill', owner.address);
      // 程式改的值不會自己觸發 input 事件，草稿那邊收不到。
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    updateWaterAddressHint();
  }

  function updateWaterAddressHint() {
    var input = document.getElementById('waterAddressInput');
    var hint = document.getElementById('waterAddressHint');
    var syncBox = document.getElementById('waterAddressSyncBox');
    if (!input || !hint || !syncBox) return;

    var syncInput = syncBox.querySelector('input[type="checkbox"]');
    var picker = document.querySelector('.person-picker[data-picker="ownerId"]');
    var ownerId = picker ? picker.querySelector('input[type="hidden"]').value : '';
    var owner = state.people.filter(function(person) {
      return person.personId === ownerId;
    })[0];
    var address = String(input.value || '').trim();

    function hideSync() {
      syncBox.hidden = true;
      syncInput.checked = false;
      syncBox.removeAttribute('data-shown');
    }

    if (!owner) {
      hint.textContent = '';
      hideSync();
      return;
    }

    if (!owner.address) {
      hint.textContent = owner.name + ' 的個人資料還沒有地址。';

      if (!address) {
        hideSync();
        return;
      }

      document.getElementById('waterAddressSyncLabel').textContent =
        '一併存成 ' + owner.name + ' 的個人地址';
      syncBox.hidden = false;
      // 第一次出現時預設勾起來：他本來就沒地址，補上去不會蓋掉任何東西。
      // 之後你自己取消勾選就不要再幫他勾回去。
      if (!syncBox.getAttribute('data-shown')) {
        syncInput.checked = true;
        syncBox.setAttribute('data-shown', '1');
      }
      return;
    }

    hideSync();

    if (!address) {
      hint.textContent = '留空會自動用 ' + owner.name + ' 的地址：' + owner.address;
      return;
    }

    hint.textContent = normalizeAddressKey(address) === normalizeAddressKey(owner.address)
      ? '和 ' + owner.name + ' 的個人地址相同。'
      : '和 ' + owner.name + ' 的個人地址不同（' + owner.address + '）。代裝或另一個地點就維持這樣。';
  }

  function renderWaterDangerZone(waterId, ownerId) {
    return '' +
      '<section class="form-card danger-zone">' +
        '<div class="form-section-title">危險操作</div>' +
        '<div class="note-box">刪除淨水器會一併清理這筆紀錄的圖片索引，並嘗試將圖片移到 Google Drive 垃圾桶。</div>' +
        '<div class="form-actions">' +
          '<button type="button" class="btn danger full" onclick="deleteWaterRecord(\'' + escapeJs(waterId) + '\', \'' + escapeJs(ownerId || '') + '\')">刪除淨水器</button>' +
        '</div>' +
      '</section>';
  }

  function deleteWaterRecord(waterId, returnPersonId) {
    if (!waterId) return handleActionError(new Error('缺少淨水器編號'));

    showConfirm('確定要刪除這筆淨水器紀錄嗎？相關圖片紀錄也會一起清理。', function() {
      showToast('正在刪除淨水器...');

      serverRun()
        .withSuccessHandler(function(result) {
          refreshState(result);
          showToast(result.message || '淨水器已刪除');

          var editor = document.getElementById('recordEditor');
          if (editor) completeFormDraft(editor.querySelector('form'));
          closeRecordEditor(true);
          refreshCurrentView('renderWaterPage');
        })
        .withFailureHandler(handleBlockedActionError)
        .deleteWaterForWeb(waterId);
    }, { danger: true, confirmText: '刪除' });
  }

  function submitWaterForm(event) {
    event.preventDefault();

    var form = event.target;
    setFormBusy(form, true, '儲存中...');

    var data = new FormData(form);
    var lastReplaceDate = data.get('lastReplaceDate') || '';
    var computed = getComputedWaterInfo({ lastReplaceDate: lastReplaceDate });

    var water = {
      waterId: data.get('waterId') || '',
      ownerId: data.get('ownerId') || '',
      productType: data.get('productType') || '',
      address: data.get('address') || '',
      lastReplaceDate: lastReplaceDate,
      nextReplaceDate: computed.nextDate || '',
      status: computed.status,
      note: data.get('note') || ''
    };

    // 只有那個人本來就沒地址時前端才會顯示這個勾選，後端還會再擋一次。
    var applyAddressToOwner = Boolean(data.get('applyAddressToOwner'));

    showToast('儲存中...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        state.waterImageSummaryLoadedAt = 0;
        var savedWaterId = result && result.water ? result.water.waterId : water.waterId;
        // A photo failure must retry the saved record, not create a second purifier.
        form.elements.waterId.value = savedWaterId;
        form.draftSavedWaterId = savedWaterId;
        saveFormDraft(form);
        var files = Array.prototype.slice.call(form.querySelector('input[name="waterImages"]').files || []);

        if (!files.length) {
          showToast(result.message || '儲存完成');
          finishRecordEdit(form, 'renderWaterPage');
          return;
        }

        showToast('正在上傳圖片...');
        readImageFilesAsData(files)
          .then(function(images) {
            serverRun()
              .withSuccessHandler(function(uploadResult) {
                state.waterImageCache[savedWaterId] = uploadResult.images || [];
                state.waterImageCacheTimes[savedWaterId] = Date.now();
                state.waterImageSummaryLoadedAt = 0;
                showToast(uploadResult.message || '圖片已上傳');
                finishRecordEdit(form, 'renderWaterPage');
              })
              .withFailureHandler(function(error) {
                setFormBusy(form, false);
                handleActionError(error);
              })
              .saveWaterImagesForWeb(savedWaterId, images);
          })
          .catch(function(error) {
            setFormBusy(form, false);
            handleActionError(error);
          });
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .saveWater(water, applyAddressToOwner);
  }

  function loadWaterImages(waterId) {
    if (!waterId) return;

    var box = document.getElementById('waterImageBox');
    var cached = state.waterImageCache[waterId];

    if (cached) {
      if (box) box.innerHTML = renderWaterImages(cached);
      if (Date.now() - (state.waterImageCacheTimes[waterId] || 0) < 300000) return;
    } else if (box) {
      box.innerHTML = '讀取圖片中...';
    }

    serverRun()
      .withSuccessHandler(function(images) {
        state.waterImageCache[waterId] = images || [];
        state.waterImageCacheTimes[waterId] = Date.now();
        var target = box && box.isConnected ? box : null;
        if (target) target.innerHTML = renderWaterImages(images || []);
      })
      .withFailureHandler(function(error) {
        var target = box && box.isConnected ? box : null;
        if (target) target.innerHTML = '<div class="error-card">圖片讀取失敗：' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>';
      })
      .getWaterImagesForWeb(waterId);
  }

  function renderWaterImages(images) {
    if (!images || !images.length) {
      return '<div class="small-empty">尚未上傳圖片。</div>';
    }

    return '' +
      '<div class="water-image-grid">' +
        images.map(function(image) {
          var thumbUrl = getWaterThumbnailUrl(image.fileId, 240);
          return '' +
            '<button type="button" class="water-image-item" onclick="openWaterImageViewer(\'' + escapeJs(image.fileId || '') + '\', \'' + escapeJs(image.fileUrl || '') + '\', \'' + escapeJs(image.fileName || '淨水器圖片') + '\')">' +
              (thumbUrl ? '<img src="' + escapeHtml(thumbUrl) + '" alt="' + escapeHtml(image.fileName || '淨水器圖片') + '">' : '<span>圖片</span>') +
              '<strong>' + escapeHtml(image.fileName || '淨水器圖片') + '</strong>' +
            '</button>';
        }).join('') +
      '</div>';
  }

  // 手機原圖動輒 3-8MB，轉成 base64 還會再脹三分之一，很容易傳不上去。
  // 先在瀏覽器縮到長邊 1600px 再轉 JPEG，檔案通常只剩十分之一。
  function readImageFilesAsData(files) {
    return Promise.all(files.map(function(file) {
      return compressImageFile(file, 1600, 0.82);
    }));
  }

  function readFileAsDataUrl(file) {
    return new Promise(function(resolve, reject) {
      var reader = new FileReader();

      reader.onload = function() {
        resolve({
          name: file.name || '',
          mimeType: file.type || '',
          dataUrl: reader.result || ''
        });
      };

      reader.onerror = function() {
        reject(new Error('圖片讀取失敗：' + (file.name || '未命名圖片')));
      };

      reader.readAsDataURL(file);
    });
  }

  function compressImageFile(file, maxSize, quality) {
    // HEIC/HEIF 瀏覽器多半解不開，直接原樣送出交給後端處理。
    if (!/^image\//i.test(file.type || '') || /heic|heif/i.test(file.type || '')) {
      return readFileAsDataUrl(file);
    }

    return readFileAsDataUrl(file).then(function(original) {
      return new Promise(function(resolve) {
        var image = new Image();

        image.onload = function() {
          try {
            var longest = Math.max(image.width, image.height);
            var scale = longest > maxSize ? maxSize / longest : 1;
            var width = Math.max(1, Math.round(image.width * scale));
            var height = Math.max(1, Math.round(image.height * scale));

            var canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            canvas.getContext('2d').drawImage(image, 0, 0, width, height);

            var dataUrl = canvas.toDataURL('image/jpeg', quality);

            // 壓完反而更大就用原檔（例如本來就很小的圖）。
            if (!dataUrl || dataUrl.length >= String(original.dataUrl || '').length) {
              resolve(original);
              return;
            }

            resolve({
              name: replaceImageExtension(original.name, '.jpg'),
              mimeType: 'image/jpeg',
              dataUrl: dataUrl
            });
          } catch (error) {
            resolve(original);
          }
        };

        image.onerror = function() {
          resolve(original);
        };

        image.src = original.dataUrl;
      });
    });
  }

  function replaceImageExtension(name, extension) {
    var text = String(name || '').trim() || '圖片';
    return text.replace(/\.[A-Za-z0-9]{2,6}$/, '') + extension;
  }

  function getMapModeCounts() {
    var allPeopleLocated = state.people.filter(function(p) { return p.address && p.latitude && p.longitude; });
    var downlineLocated = allPeopleLocated.filter(isJoinedPerson);
    var watersLocated = state.waters.filter(function(w) { return w.address && w.latitude && w.longitude; });
    var ownerLocatedMap = {};
    allPeopleLocated.forEach(function(p) { ownerLocatedMap[p.personId] = true; });
    var standaloneWaters = watersLocated.filter(function(w) { return !w.ownerId || !ownerLocatedMap[w.ownerId]; });
    return {
      '整合': allPeopleLocated.length + standaloneWaters.length,
      '下線': downlineLocated.length,
      '淨水器': watersLocated.length
    };
  }

  function renderMapPage() {
    recordView('renderMapPage', []);
    var modes = ['整合', '下線', '淨水器'];
    var counts = getMapModeCounts();

    document.getElementById('app').innerHTML =
      '<main class="app-shell map-page-shell">' +
        renderTopBar('經營地圖') +

        '<div class="map-mode-row map-mode-bar">' +
          '<div class="chips map-mode-chips">' +
            modes.map(function(mode) {
              var n = counts[mode] || 0;
              return '<button class="chip ' + (state.mapMode === mode ? 'active' : '') + '" onclick="setMapMode(\'' + escapeJs(mode) + '\')">' +
                escapeHtml(mode) + '<span class="chip-count">' + n + '</span>' +
              '</button>';
            }).join('') +
          '</div>' +
          '<button id="refreshLocationBtn" class="map-refresh-btn" onclick="refreshLocationsFromMap()">↻ 定位</button>' +
        '</div>' +

        '<section class="map-search-card">' +
          '<input id="mapSearchInput" class="search-input" type="search" value="' + escapeHtml(state.mapSearchQuery || '') + '" placeholder="搜尋姓名、編號、地址…" oninput="handleMapSearchInput(this.value)">' +
          '<div id="mapSearchResults" class="map-search-results"></div>' +
        '</section>' +

        renderMapMissingCard() +

        '<div class="map-stage-wrap">' +
          '<div id="leafletMapSlot" class="map-box map-box-large">' +
            '<div class="empty-card">地圖載入中...</div>' +
          '</div>' +
          '<button type="button" class="map-fit-btn" title="回到全台總覽" aria-label="回到全台總覽" onclick="fitMapToAllBounds()">⌖ 全覽</button>' +
        '</div>' +

        renderBottomNav('map') +
      '</main>';

    setTimeout(function() {
      ensureLeafletLoaded(initLeafletMap);
      if (state.mapSearchQuery) handleMapSearchInput(state.mapSearchQuery);
    }, 200);
  }

  // 有地址、卻沒有座標的那些。地圖只畫得出有座標的，
  // 這些人就這樣從畫面上消失了，本來完全沒有任何提示。
  function getMapMissingItems() {
    return getRawMapItems().filter(function(item) {
      return !item.latitude || !item.longitude;
    });
  }

  function renderMapMissingCard() {
    var missing = getMapMissingItems();
    var failed = state.mapGeocodeFailed || null;
    var failedCount = failed ? (failed.people || []).length + (failed.waters || []).length : 0;

    if (!missing.length && !failedCount) return '';

    var body = '';

    if (state.mapShowMissing) {
      body += '<div class="map-missing-list">' +
        missing.map(function(item) {
          return '<div class="map-missing-row">' +
              '<div>' +
                '<strong>' + escapeHtml(item.title) + '</strong>' +
                '<span>' + escapeHtml(item.address || '') + '</span>' +
              '</div>' +
              (item.type === 'person'
                ? '<button class="btn secondary" onclick="renderPersonDetail(\'' + escapeJs(item.id) + '\')">查看</button>'
                : '<button class="btn secondary" onclick="renderWaterForm(\'' + escapeJs(item.id) + '\')">查看</button>') +
            '</div>';
        }).join('') +
      '</div>';

      if (failedCount) {
        body += '<div class="map-missing-failed">' +
            '<strong>上次定位查不到這幾筆地址</strong>' +
            (failed.people || []).concat(failed.waters || []).map(function(item) {
              return '<div>' + escapeHtml(item.name || '未命名') + '：' +
                escapeHtml(item.address || '') + '</div>';
            }).join('') +
            '<div class="map-missing-hint">多半是地址少了縣市、或有錯字。改完再按一次定位。</div>' +
          '</div>';
      }
    }

    return '<section class="map-missing-card">' +
        '<div class="map-missing-head">' +
          '<span>有 ' + missing.length + ' 筆填了地址但還沒定位，地圖上看不到。</span>' +
          '<button class="link-button" onclick="toggleMapMissing()">' +
            (state.mapShowMissing ? '收合' : '列出來') + '</button>' +
        '</div>' +
        body +
      '</section>';
  }

  function toggleMapMissing() {
    state.mapShowMissing = !state.mapShowMissing;
    renderMapPage();
  }

  function refreshLocationsFromMap() {
    var button = document.getElementById('refreshLocationBtn');
    setButtonBusy(button, true, '定位中...');
    showToast('正在重新定位地址...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        // 哪幾筆查不到要留著。只講「失敗 3 筆」你沒辦法知道要去改誰。
        state.mapGeocodeFailed = result.failed || null;
        var failedCount = result.failed
          ? (result.failed.people || []).length + (result.failed.waters || []).length
          : 0;
        if (failedCount) state.mapShowMissing = true;
        showToast(result.message || '定位完成');
        renderMapPage();
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .refreshAllLocationsForWeb();
  }


  function handleMapSearchInput(value) {
    state.mapSearchQuery = value || '';
    var box = document.getElementById('mapSearchResults');
    if (!box) return;

    var query = normalizeText(value);
    if (!query) {
      box.innerHTML = '';
      return;
    }

    var results = getRawMapItems().filter(function(item) {
      var target = [item.title, item.address, item.extra, item.statusText].map(normalizeText).join(' ');
      return target.indexOf(query) !== -1;
    }).slice(0, 8);

    box.innerHTML = results.length
      ? results.map(function(item) {
          return '' +
            '<button class="map-search-result" onclick="focusMapItem(\'' + escapeJs(item.type) + '\', \'' + escapeJs(item.id) + '\', \'' + escapeJs(normalizeAddressKey(item.address)) + '\')">' +
              '<strong>' + escapeHtml(item.title) + '</strong>' +
              '<span>' + escapeHtml(item.address || '') + '</span>' +
            '</button>';
        }).join('')
      : '<div class="empty-card small-empty">找不到符合的地圖資料。</div>';
  }

  function focusMapItem(type, id, addressKey) {
    var items = getMapItems();
    var target = items.find(function(item) {
      return item.id === id || (item.relatedWaters || []).some(function(water) { return water.id === id; });
    });

    if (!target) {
      target = items.find(function(item) {
        if (item.type !== 'group') return false;
        if (String(item.id) === String(addressKey)) return true;
        return (item.children || []).some(function(child) {
          return child.id === id || (child.relatedWaters || []).some(function(water) { return water.id === id; }) || normalizeAddressKey(child.address) === addressKey;
        });
      });
    }

    if (!target || !state.leafletMap) {
      showToast('找不到可定位的標記');
      return;
    }

    var lat = Number(target.latitude);
    var lng = Number(target.longitude);
    if (!lat || !lng) {
      showToast('這筆資料尚未定位');
      return;
    }

    state.leafletMap.setView([lat, lng], Math.max(state.leafletMap.getZoom(), 15), { animate: true });

    setTimeout(function() {
      var marker = state.mapMarkers[target.id];
      if (marker) marker.openPopup();
    }, 260);
  }

  function ensureLeafletLoaded(callback) {
    if (window.L) {
      callback();
      return;
    }

    if (state.leafletLoading) {
      setTimeout(function() {
        ensureLeafletLoaded(callback);
      }, 300);
      return;
    }

    state.leafletLoading = true;

    var existingCss = document.getElementById('leafletCss');
    if (!existingCss) {
      var link = document.createElement('link');
      link.id = 'leafletCss';
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }

    var script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';

    script.onload = function() {
      state.leafletLoading = false;
      callback();
    };

    script.onerror = function() {
      state.leafletLoading = false;
      var box = document.getElementById('leafletMapSlot');
      if (box) {
        box.innerHTML = '<div class="empty-card">地圖套件載入失敗，但名單與導航功能仍可使用。</div>';
      }
    };

    document.body.appendChild(script);
  }

  // 地圖本體保存在一個常駐的 DOM 節點上，換頁時搬過去即可，
  // 不用每次 remove 再重建（重建會重抓圖磚、重畫所有標記）。
  var mapHostEl = null;
  var mapMarkerLayer = null;
  var mapDrawItems = [];
  var mapLastBounds = [];
  var mapZoomBound = false;

  function fitMapToAllBounds() {
    if (!state.leafletMap) return;
    if (mapLastBounds && mapLastBounds.length) {
      state.leafletMap.fitBounds(mapLastBounds, { padding: [30, 30], maxZoom: 13 });
    } else {
      state.leafletMap.setView([23.7, 121.0], 7);
    }
  }

  function initLeafletMap() {
    var slot = document.getElementById('leafletMapSlot');
    if (!slot) return;

    if (!window.L) {
      slot.innerHTML = '<div class="empty-card">地圖套件尚未載入。</div>';
      return;
    }

    if (!mapHostEl) {
      mapHostEl = document.createElement('div');
      mapHostEl.id = 'leafletMap';
      mapHostEl.className = 'map-host';
    }

    if (mapHostEl.parentNode !== slot) {
      slot.innerHTML = '';
      slot.appendChild(mapHostEl);
    }

    if (!state.leafletMap) {
      state.leafletMap = L.map(mapHostEl, {
        center: [23.7, 121.0],
        zoom: 7,
        scrollWheelZoom: true,
        zoomAnimation: false,
        fadeAnimation: false,
        markerZoomAnimation: false
      });

      var tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        maxNativeZoom: 19,
        updateWhenIdle: true,
        updateWhenZooming: false,
        keepBuffer: 2,
        attribution: '© OpenStreetMap contributors'
      }).addTo(state.leafletMap);

      tileLayer.on('loading', function() {
        if (mapHostEl) mapHostEl.classList.add('map-loading');
      });

      tileLayer.on('load', function() {
        if (mapHostEl) mapHostEl.classList.remove('map-loading');
      });

      mapMarkerLayer = L.layerGroup().addTo(state.leafletMap);

      // 彈窗內捲動與滑動事件不能冒泡到底圖，否則滾輪會變成縮放地圖、手指上下滑會變成拖曳地圖。
      state.leafletMap.on('popupopen', function(event) {
        var el = event && event.popup && event.popup.getElement && event.popup.getElement();
        if (!el || el._scrollBound) return;
        el._scrollBound = true;
        if (window.L && L.DomEvent) {
          L.DomEvent.disableScrollPropagation(el);
          L.DomEvent.disableClickPropagation(el);
        }
        ['touchstart', 'touchmove', 'pointerdown'].forEach(function(type) {
          el.addEventListener(type, function(e) { e.stopPropagation(); }, { passive: true });
        });
      });
    }

    state.mapMarkers = {};

    mapDrawItems = getMapItems().filter(function(item) {
      return item.latitude && item.longitude;
    });

    var bounds = [];
    mapDrawItems.forEach(function(item) {
      var lat = Number(item.latitude);
      var lng = Number(item.longitude);
      if (!lat || !lng) return;
      bounds.push([lat, lng]);
    });

    mapLastBounds = bounds;
    if (bounds.length) {
      state.leafletMap.fitBounds(bounds, {
        padding: [30, 30],
        maxZoom: 13
      });
    }

    var markers = mapMarkerLayer;
    var items = mapDrawItems;
    function drawMarkers() {
      markers.clearLayers(); state.mapMarkers = {};
      items = mapDrawItems;
      var groups = {};
      items.forEach(function(item) {
        var point = state.leafletMap.project([Number(item.latitude),Number(item.longitude)],state.leafletMap.getZoom());
        var key = Math.floor(point.x / 48)+':'+Math.floor(point.y / 48);
        (groups[key] || (groups[key]=[])).push(item);
      });
      Object.keys(groups).forEach(function(key) {
        var members=groups[key], first=members[0];
        var children=[];
        members.forEach(function(member){ children=children.concat(member.children || [member]); });
        var displayed = combineMapOwnerItems(children);
        var item=members.length === 1 ? first : (displayed.length === 1 ? displayed[0] : {type:'group',id:'nearby:'+key,nearby:true,children:displayed,latitude:first.latitude,longitude:first.longitude});
        var icon=getMapIconConfig(item);
        var marker=L.marker([Number(item.latitude),Number(item.longitude)],{icon:L.divIcon(Object.assign({className:''},icon))})
          .addTo(markers).bindPopup(renderMapPopupHtml(item),{
            maxWidth: 320,
            minWidth: 272,
            autoPanPaddingTopLeft: [14, 16],
            autoPanPaddingBottomRight: [14, 24]
          });
        members.concat(children).forEach(function(member){state.mapMarkers[member.id]=marker;(member.relatedWaters || []).forEach(function(water){state.mapMarkers[water.id]=marker;});});
      });
    }
    drawMarkers();

    if (!mapZoomBound) {
      state.leafletMap.on('zoomend', drawMarkers);
      mapZoomBound = true;
    }

    scheduleMapResize();
  }

  function scheduleMapResize() {
    [100, 350, 900, 1600].forEach(function(delay) {
      setTimeout(function() {
        if (state.leafletMap) {
          state.leafletMap.invalidateSize(true);
        }
      }, delay);
    });
  }



  function getMapIconConfig(item) {
    var html = getMapPinHtml(item);

    if (item.type === 'group') {
      return {
        html: html,
        iconSize: [42, 42],
        iconAnchor: [21, 21],
        popupAnchor: [0, -18]
      };
    }

    return {
      html: html,
      iconSize: [36, 36],
      iconAnchor: [18, 34],
      popupAnchor: [0, -30]
    };
  }

  function getMapPinHtml(item) {
    if (item.type === 'group') {
      var count = item.children ? item.children.length : 2;
      return '<div class="map-pin map-pin-group"><span>' + escapeHtml(String(count)) + '</span></div>';
    }

    if (item.type === 'water') {
      return '<div class="map-pin map-pin-water'+(item.statusText === '即將更換' ? ' map-pin-urgent' : '')+'"><span>水</span></div>';
    }

    if (item.type === 'person' && item.extra) {
      return '<div class="map-pin map-pin-mixed"><span>水</span></div>';
    }

    return '<div class="map-pin map-pin-person"><span>人</span></div>';
  }

  function splitMapPopupTitle(titleText) {
    var cleaned = String(titleText || '').replace(/\s*💧\s*$/, '').trim();
    var parts = cleaned.split('｜');
    return {
      main: parts[0] || cleaned || '未命名',
      sub: parts.slice(1).join('｜').trim()
    };
  }

  function renderMapPopupHeaderTitle(item) {
    var info = splitMapPopupTitle(item && item.title);
    var prefix = item && item.type === 'water' ? '💧 ' : '';
    return '<div class="map-popup-name-row">' +
      '<strong class="map-popup-name">' + prefix + escapeHtml(info.main) + '</strong>' +
      (info.sub ? '<span class="map-popup-badge">' + escapeHtml(info.sub) + '</span>' : '') +
    '</div>';
  }

  function getMapPopupDisplayExtra(item) {
    var extra = String((item && item.extra) || '').trim();
    if (!extra) return '';
    // 底下已經把每一台淨水器獨立列出來時，不再重複寫一行「淨水器 1 台」。
    if (item && item.relatedWaters && item.relatedWaters.length && /^淨水器\s*\d+\s*台$/.test(extra)) {
      return '';
    }
    return extra;
  }

  function renderMapPopupHtml(item) {
    var stopBubble = ' onwheel="event.stopPropagation()" ontouchstart="event.stopPropagation()" ontouchmove="event.stopPropagation()"';

    if (item.type === 'group') {
      var children = item.children || [];
      var canScroll = children.length > 2;
      return '<div class="map-popup-shell is-group"' + stopBubble + '>' +
        '<div class="map-popup-head">' +
          '<div class="map-popup-title-row">' +
            '<div class="map-popup-title">' + (item.nearby ? '附近' : '同地址') + ' ' + children.length + ' 筆資料</div>' +
            (canScroll ? '<span class="map-popup-scroll-hint">上下滑動</span>' : '') +
          '</div>' +
          (!item.nearby && item.address ? '<div class="map-popup-address">' + escapeHtml(item.address) + '</div>' : '') +
        '</div>' +
        '<div class="map-popup-body">' +
          '<div class="map-popup-list">' +
            children.map(function(child) {
              return renderMapPopupChild(child, Boolean(item.nearby));
            }).join('') +
          '</div>' +
        '</div>' +
        (!item.nearby && item.address
          ? '<div class="map-popup-footer">' +
              '<a class="map-popup-btn primary full" target="_blank" href="' + buildMapUrl(item.address) + '">開啟導航</a>' +
            '</div>'
          : '') +
      '</div>';
    }

    var singleWaters = renderMapRelatedWaters(item);
    var singleExtra = getMapPopupDisplayExtra(item);
    var metaParts = [];
    if (item.type === 'water' && item.statusText) metaParts.push(item.statusText);
    if (singleExtra) metaParts.push(singleExtra);

    return '<div class="map-popup-shell is-single"' + stopBubble + '>' +
      '<div class="map-popup-head' + (singleWaters ? '' : ' no-border') + '">' +
        renderMapPopupHeaderTitle(item) +
        (item.address ? '<div class="map-popup-address">' + escapeHtml(item.address) + '</div>' : '') +
        (metaParts.length ? '<div class="map-popup-meta">' + escapeHtml(metaParts.join(' · ')) + '</div>' : '') +
      '</div>' +
      (singleWaters ? '<div class="map-popup-body">' + singleWaters + '</div>' : '') +
      '<div class="map-popup-footer">' +
        renderMapPopupAction(item, 'secondary') +
        (item.address ? '<a class="map-popup-btn primary" target="_blank" href="' + buildMapUrl(item.address) + '">開啟導航</a>' : '') +
      '</div>' +
    '</div>';
  }

  function renderMapPopupChild(item, showAddress) {
    var extra = getMapPopupDisplayExtra(item);
    var subLines = [];
    if (item.type === 'water' && item.statusText) subLines.push(escapeHtml(item.statusText));
    if (extra) subLines.push(escapeHtml(extra));

    return '' +
      '<div class="map-popup-item">' +
        '<div class="map-popup-item-top">' +
          '<div class="map-popup-item-main">' +
            renderMapPopupHeaderTitle(item) +
            (subLines.length ? '<div class="map-popup-meta">' + subLines.join(' · ') + '</div>' : '') +
            (showAddress && item.address
              ? '<div class="map-popup-subaddr">' +
                  '<span>' + escapeHtml(item.address) + '</span>' +
                  '<a class="map-popup-inline-nav" target="_blank" href="' + buildMapUrl(item.address) + '">導航 ↗</a>' +
                '</div>'
              : '') +
          '</div>' +
          '<div class="map-popup-item-side">' +
            renderMapPopupAction(item, 'primary') +
          '</div>' +
        '</div>' +
        renderMapRelatedWaters(item) +
      '</div>';
  }

  function renderMapPopupAction(item, variant) {
    var cls = 'map-popup-btn' + (variant ? ' ' + variant : '');
    if (item.type === 'person') {
      return '<button type="button" class="' + cls + '" onclick="renderPersonDetail(\'' + escapeJs(item.id) + '\')">個人資料</button>';
    }

    if (item.type === 'water') {
      return '<button type="button" class="' + cls + '" onclick="renderWaterForm(\'' + escapeJs(item.id) + '\')">濾心紀錄</button>';
    }

    return '';
  }

  function renderMapRelatedWaters(item) {
    var list = item.relatedWaters || [];
    if (!list.length) return '';

    return '<div class="map-linked-waters">' + list.map(function(water) {
      var diffAddr = water.address && normalizeAddressKey(water.address) !== normalizeAddressKey(item.address);
      var isUrgent = water.statusText === '即將更換';
      var statusBadge = water.statusText
        ? '<span class="map-water-status' + (isUrgent ? ' is-urgent' : '') + '">' + escapeHtml(water.statusText) + '</span>'
        : '';

      return '<div class="map-linked-water">' +
        '<div class="map-linked-water-row">' +
          '<div class="map-linked-water-info">' +
            '<div class="map-linked-water-title">' +
              '<strong>💧 ' + escapeHtml(water.productType || '淨水器') + '</strong>' +
              statusBadge +
            '</div>' +
            (water.extra ? '<div class="map-linked-water-sub">' + escapeHtml(water.extra) + '</div>' : '') +
            (diffAddr ? '<div class="map-linked-water-sub">安裝地址：' + escapeHtml(water.address) + '</div>' : '') +
          '</div>' +
          '<div class="map-linked-water-btns">' +
            renderMapPopupAction(water, 'water') +
            (diffAddr ? '<a class="map-popup-btn water-nav" target="_blank" href="' + buildMapUrl(water.address) + '">導航</a>' : '') +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';
  }

  function renderMapCard(item) {
    var mapUrl = buildMapUrl(item.address);

    return '' +
      '<article class="map-card ' + (item.type === 'group' ? 'group-card' : '') + '">' +
        '<div class="map-title">' + escapeHtml(item.title) + '</div>' +
        '<div class="map-meta">' + (item.statusHtml || '') + '</div>' +

        '<div class="tag-row">' +
          (item.address ? '<span class="tag green">' + escapeHtml(item.address) + '</span>' : '') +
          (item.extra ? '<span class="tag tea">' + escapeHtml(item.extra) + '</span>' : '') +
          (!item.latitude || !item.longitude ? '<span class="tag yellow">尚未定位</span>' : '') +
        '</div>' +

        (item.type === 'group' ? renderMapGroupChildren(item) : '') +
        renderMapRelatedWaters(item) +

        '<div class="card-actions">' +
          (item.type === 'person' ? '<button class="btn secondary" onclick="renderPersonDetail(\'' + escapeJs(item.id) + '\')">查看資料</button>' : '') +
          (item.type === 'water' ? '<button class="btn secondary" onclick="renderWaterForm(\'' + escapeJs(item.id) + '\')">查看紀錄</button>' : '') +
          (mapUrl ? '<a class="btn primary" href="' + mapUrl + '" target="_blank">導航</a>' : '') +
        '</div>' +
      '</article>';
  }

  function renderMapGroupChildren(item) {
    return '' +
      '<div class="map-group-list">' +
        item.children.map(function(child) {
          return '' +
            '<div class="map-group-item">' +
              '<div>' +
                '<strong>' + escapeHtml(child.title) + '</strong>' +
                '<div class="person-meta">' + (child.statusHtml || '') + (child.extra ? '｜' + escapeHtml(child.extra) : '') + '</div>' +
                renderMapRelatedWaters(child) +
              '</div>' +
              '<div class="card-actions" style="margin-top:0;">' +
                (child.type === 'person' ? '<button class="btn secondary" onclick="renderPersonDetail(\'' + escapeJs(child.id) + '\')">查看</button>' : '') +
                (child.type === 'water' ? '<button class="btn secondary" onclick="renderWaterForm(\'' + escapeJs(child.id) + '\')">查看</button>' : '') +
              '</div>' +
            '</div>';
        }).join('') +
      '</div>';
  }

  function getMapItems() {
    return mergeMapItemsByAddress(getRawMapItems());
  }

  // 每個人各掃一次 state.waters 是人數×淨水器數，搜尋框每打一個字就跑一遍。
  // 先建一張表，之後都是查表。
  function waterCountByOwner() {
    var counts = {};
    state.waters.forEach(function(water) {
      var owner = water.ownerId;
      if (!owner) return;
      counts[owner] = (counts[owner] || 0) + 1;
    });
    return counts;
  }

  // 直屬下線人數：推薦人是他的有幾個。
  function directDownlineCount(people) {
    var counts = {};
    people.forEach(function(person) {
      var sponsor = person.sponsorId;
      if (!sponsor || sponsor === person.personId) return;
      counts[sponsor] = (counts[sponsor] || 0) + 1;
    });
    return counts;
  }

  function getRawMapItems() {
    var items = [];

    if (state.mapMode === '整合' || state.mapMode === '下線') {
      var downline = state.mapMode === '下線';

      // 下線就是組織成員：有安麗編號的才算，跟組織圖同一個判斷。
      // 本來這裡不分模式全部都推，所以「下線」跟「整合」看到的人一模一樣。
      var people = downline ? state.people.filter(isJoinedPerson) : state.people;
      var waterCounts = downline ? null : waterCountByOwner();
      var downlineCounts = downline ? directDownlineCount(people) : null;

      people.forEach(function(person) {
        if (!person.address) return;

        var waterCount = downline ? 0 : (waterCounts[person.personId] || 0);
        var directCount = downline ? (downlineCounts[person.personId] || 0) : 0;

        items.push({
          type: 'person',
          id: person.personId,
          title: person.name + '｜' + getAmwayDisplay(person) + (waterCount ? ' 💧' : ''),
          markerIcon: waterCount ? '📍💧' : '📍',
          address: person.address,
          latitude: person.latitude,
          longitude: person.longitude,
          extra: downline
            ? (directCount ? '直屬 ' + directCount + ' 人' : '')
            : (waterCount ? '淨水器 ' + waterCount + ' 台' : ''),
          statusText: person.status || '',
          statusHtml: renderPersonActivity(person)
        });
      });
    }

    if (state.mapMode === '整合' || state.mapMode === '淨水器') {
      state.waters.forEach(function(water) {
        if (!water.address) return;

        var info = getComputedWaterInfo(water);

        items.push({
          type: 'water',
          id: water.waterId,
          ownerId: water.ownerId,
          productType: water.productType,
          title: water.productType + '｜' + water.ownerName,
          markerIcon: '💧',
          address: water.address,
          latitude: water.latitude,
          longitude: water.longitude,
          extra: info.nextDate ? '下次更換：' + info.nextDate : '',
          statusText: info.status,
          statusHtml: renderComputedWaterStatus(water)
        });
      });
    }

    return items;
  }

  // Consolidate presentation only: separate installation locations still keep their map coordinates.
  function combineMapOwnerItems(items) {
    if (state.mapMode !== '整合') return items;
    var owners = {};
    items.forEach(function(item) {
      if (item.type === 'person') owners[item.id] = Object.assign({}, item, {relatedWaters: (item.relatedWaters || []).slice()});
    });
    items.forEach(function(item) {
      var owner = item.type === 'water' && owners[item.ownerId];
      if (owner && !owner.relatedWaters.some(function(water) { return water.id === item.id; })) {
        owner.relatedWaters.push(item);
        if ((!owner.latitude || !owner.longitude) && item.latitude && item.longitude && normalizeAddressKey(owner.address) === normalizeAddressKey(item.address)) {
          owner.latitude = item.latitude; owner.longitude = item.longitude;
        }
      }
    });
    return items.filter(function(item) { return !(item.type === 'water' && owners[item.ownerId]); }).map(function(item) {
      return item.type === 'person' ? owners[item.id] : item;
    });
  }

  function mergeMapItemsByAddress(items) {
    var groups = {};
    var order = [];

    items.forEach(function(item) {
      var key = normalizeAddressKey(item.address);

      if (!groups[key]) {
        groups[key] = [];
        order.push(key);
      }

      groups[key].push(item);
    });

    return order.map(function(key) {
      var list = combineMapOwnerItems(groups[key]);
      if (list.length === 1) return list[0];

      var coordinateSource = list.find(function(item) {
        return item.latitude && item.longitude;
      }) || list[0];
      var waterCount = list.filter(function(item) { return item.type === 'water'; }).length;
      var personCount = list.filter(function(item) { return item.type === 'person'; }).length;

      return {
        type: 'group',
        id: key,
        title: '同地址 ' + list.length + ' 筆資料',
        markerIcon: waterCount && personCount ? '📍💧' : (waterCount ? '💧' : '📍'),
        address: list[0].address,
        latitude: coordinateSource.latitude,
        longitude: coordinateSource.longitude,
        extra: (personCount ? '人員 ' + personCount + ' 筆' : '') + (personCount && waterCount ? '｜' : '') + (waterCount ? '淨水器 ' + waterCount + ' 筆' : ''),
        statusText: list.map(function(item) { return item.title; }).join('、'),
        statusHtml: '<span class="status-pill status-blue">📍 已合併</span>',
        children: list
      };
    });
  }

  function normalizeAddressKey(address) {
    return String(address || '')
      .replace(/台/g, '臺')
      .replace(/\s+/g, '')
      .replace(/[，,。\.]/g, '')
      .trim();
  }


  /*************************************************
   * 長客計畫
   *************************************************/

  function getLongDashboardCacheKey(monthText) {
    return monthText || getCurrentMonthValue();
  }

  function cacheLongDashboard(result) {
    if (!result || !result.monthText) return;
    state.longDashboardCache[getLongDashboardCacheKey(result.monthText)] = result;
  }

  function renderLongCustomerPage() {
    recordView('renderLongCustomerPage');
    if (!state.longMonth) {
      state.longMonth = getCurrentMonthValue();
    }

    // longDay 為 0 代表還沒選過：當月跳到今天，其他月份從 1 號開始。
    if (!state.longDay) {
      state.longDay = getCurrentDayForMonth(state.longMonth);
    }

    var cacheKey = getLongDashboardCacheKey(state.longMonth);
    var cached = state.longDashboardCache[cacheKey];

    if (cached) {
      state.longDashboard = cached;
      renderLongCustomerPageWithData();
      return;
    }

    document.getElementById('app').innerHTML =
      '<main class="app-shell long-page-shell">' +
        renderTopBar('長客計畫儀表板') +
        '<section class="detail-title-card long-hero-card compact">' +
          '<div class="detail-name">長客計畫</div>' +
          '<div class="detail-subtitle">第一次讀取這個月份，正在整理資料...</div>' +
        '</section>' +
        renderEmpty('正在讀取長客資料...之後切回這個月份會直接使用快取，按右上角 ↻ 才會強制重讀。') +
        renderBottomNav('long') +
      '</main>';

    serverRun()
      .withSuccessHandler(function(result) {
        state.longDashboard = result || null;
        cacheLongDashboard(result);
        if (state.longDashboard && state.longDashboard.monthText) {
          state.longMonth = state.longDashboard.monthText;
        }
        if (state.longDashboard && state.longDashboard.daysInMonth) {
          state.longDay = Math.min(Number(state.longDay || 1), Number(state.longDashboard.daysInMonth || 31));
          state.longDay = Math.max(1, state.longDay);
        }
        renderLongCustomerPageWithData();
      })
      .withFailureHandler(handleError)
      .getLongCustomerDashboardForWeb(state.longMonth);
  }

  function renderLongCustomerPageWithData() {
    var dashboard = state.longDashboard || {
      monthText: state.longMonth || getCurrentMonthValue(),
      daysInMonth: 31,
      monthlyRecords: [],
      anomalies: [],
      sponsorOptions: []
    };

    var day = Math.min(Math.max(Number(state.longDay || 1), 1), Number(dashboard.daysInMonth || 31));
    state.longDay = day;

    document.getElementById('app').innerHTML =
      '<main class="app-shell long-page-shell">' +
        renderTopBar('長客計畫儀表板') +

        '<section class="long-control-card clean-dashboard-card">' +
          '<div class="long-control-head">' +
            '<div>' +
              '<div class="long-kicker">LONG CUSTOMER PLAN</div>' +
              '<div class="long-title">長客計畫儀表板</div>' +
              '<div class="long-subtitle">' +
                (dashboard.lastSyncedAt ? '最後同步：' + escapeHtml(dashboard.lastSyncedAt) + '｜' : '') +
                '每人扣款日、金額與潛力名單即時統計' +
              '</div>' +
            '</div>' +
            '<button id="longRefreshBtn" class="btn secondary long-refresh-btn" title="更新最新長客狀態" onclick="refreshLongCustomerDashboard()">↻ 更新狀態</button>' +
          '</div>' +

          '<div class="long-filter-grid">' +
            '<div class="field compact-field">' +
              '<label>月份</label>' +
              '<input class="long-month-input" type="month" value="' + escapeHtml(dashboard.monthText || state.longMonth || getCurrentMonthValue()) + '" onchange="changeLongMonth(this.value)">' +
            '</div>' +
            '<div class="field compact-field">' +
              '<label>客戶</label>' +
              renderLongCustomerSelect() +
            '</div>' +
          '</div>' +

          '<div class="long-slider-wrap">' +
            '<div class="long-current-date">查看日期：<strong id="longCurrentDayLabel">' + (dashboard.month || '') + '月' + day + '日</strong></div>' +
            '<div class="long-range-text" id="longRangeLabel">統計區間：' + (dashboard.month || '') + '月1日 ～ ' + (dashboard.month || '') + '月' + day + '日</div>' +
            '<div class="long-slider-label compact-label">' +
              '<span>1日</span>' +
              '<span>' + escapeHtml(dashboard.daysInMonth || 31) + '日</span>' +
            '</div>' +
            '<input id="longDaySlider" class="long-day-slider" type="range" min="1" max="' + escapeHtml(dashboard.daysInMonth || 31) + '" value="' + escapeHtml(day) + '" oninput="handleLongDayInput(this.value)">' +
          '</div>' +

          ((dashboard.anomalies || []).length ? '<div class="long-alert" onclick="setLongTab(\'anomaly\')">有 ' + (dashboard.anomalies || []).length + ' 筆資料需要檢查</div>' : '') +
        '</section>' +

        '<section id="longSummaryGrid" class="summary-grid long-summary-grid"></section>' +

        renderLongTabs() +
        '<section id="longAnalysisContent"></section>' +

        renderBottomNav('long') +
      '</main>';

    updateLongCustomerView();
  }

  // 選單列出當月實際有長客扣款的客戶。看某個人買了什麼，不需要先知道他的推薦人是誰。
  function renderLongCustomerSelect() {
    var value = state.longCustomerFilter || '全部';
    var dashboard = state.longDashboard || {};
    var names = {};

    (dashboard.monthlyRecords || []).forEach(function(record) {
      var name = String(record.name || '').trim();
      if (name) names[name] = true;
    });

    var list = ['全部'].concat(
      Object.keys(names).sort(function(a, b) { return a.localeCompare(b, 'zh-Hant'); })
    );

    if (value !== '全部' && list.indexOf(value) < 0) list.push(value);

    return '<select class="long-sponsor-select" onchange="changeLongCustomerFilter(this.value)">' +
      list.map(function(item) {
        return '<option value="' + escapeHtml(item) + '" ' + (value === item ? 'selected' : '') + '>' + escapeHtml(item) + '</option>';
      }).join('') +
    '</select>';
  }

  function renderLongTabs() {
    var potentialCount = ((state.longDashboard || {}).potentials || []).length;
    var historyCount = ((state.longDashboard || {}).historyMonths || []).length;
    var tabs = [
      { key: 'daily', label: '當日明細' },
      { key: 'customer', label: '客戶' },
      { key: 'potential', label: potentialCount ? '潛力名單 ' + potentialCount : '潛力名單' },
      { key: 'timeline', label: historyCount ? '月份時間軸' : '月份時間軸' },
      { key: 'sponsor', label: '推薦人' },
      { key: 'product', label: '產品' },
      { key: 'category', label: '類別' },
      { key: 'phase', label: '期數' },
      { key: 'anomaly', label: '異常' }
    ];

    return '<div class="chips long-tabs">' + tabs.map(function(tab) {
      return '<button class="chip ' + (state.longTab === tab.key ? 'active' : '') + '" onclick="setLongTab(\'' + tab.key + '\')">' + escapeHtml(tab.label) + '</button>';
    }).join('') + '</div>';
  }

  function prepareLongCustomerSheets() {
    showToast('正在檢查長客資料表...');

    serverRun()
      .withSuccessHandler(function(result) {
        showToast(result.message || '長客資料表已檢查完成');
      })
      .withFailureHandler(handleActionError)
      .prepareLongCustomerSheetsForWeb();
  }

  function refreshLongCustomerDashboard() {
    var button = document.getElementById('longRefreshBtn');
    setButtonBusy(button, true, '↻');
    showToast('正在重新讀取長客資料...');

    delete state.longDashboardCache[getLongDashboardCacheKey(state.longMonth || getCurrentMonthValue())];

    serverRun()
      .withSuccessHandler(function(result) {
        state.longDashboard = result || state.longDashboard;
        cacheLongDashboard(result);
        if (result && result.monthText) state.longMonth = result.monthText;
        if (result && result.daysInMonth) state.longDay = Math.min(Number(state.longDay || 1), Number(result.daysInMonth));
        showToast(result.message || '長客儀表板已更新');
        renderLongCustomerPageWithData();
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .refreshLongCustomerDashboardForWeb(state.longMonth || getCurrentMonthValue());
  }

  function changeLongMonth(value) {
    state.longMonth = value || getCurrentMonthValue();
    state.longDay = getCurrentDayForMonth(state.longMonth);
    renderLongCustomerPage();
  }

  function changeLongCustomerFilter(value) {
    state.longCustomerFilter = value || '全部';
    updateLongCustomerView();
  }

  function handleLongDayInput(value) {
    state.longDay = Number(value || 1);
    updateLongCustomerView();
  }

  function setLongTab(tab) {
    state.longTab = tab || 'daily';
    var tabWrap = document.querySelector('.long-tabs');
    if (tabWrap) tabWrap.outerHTML = renderLongTabs();
    updateLongCustomerView();
  }

  function updateLongCustomerView() {
    var dashboard = state.longDashboard || {};
    var stats = computeLongStats();
    var label = document.getElementById('longCurrentDayLabel');
    var rangeLabel = document.getElementById('longRangeLabel');
    var summary = document.getElementById('longSummaryGrid');
    var content = document.getElementById('longAnalysisContent');

    if (label) {
      label.textContent = (dashboard.month || '') + '月' + state.longDay + '日';
    }

    if (rangeLabel) {
      rangeLabel.textContent = '統計區間：' + (dashboard.month || '') + '月1日 ～ ' + (dashboard.month || '') + '月' + state.longDay + '日';
    }

    if (summary) {
      summary.innerHTML = renderLongSummary(stats);
    }

    if (content) {
      content.innerHTML = renderLongAnalysis(stats);
    }
  }

  function computeLongStats() {
    var dashboard = state.longDashboard || {};
    var allRecords = dashboard.monthlyRecords || [];
    var customerFilter = state.longCustomerFilter || '全部';
    var records = allRecords.filter(function(record) {
      return customerFilter === '全部' || String(record.name || '') === customerFilter;
    });
    var day = Number(state.longDay || 1);
    var dailyRecords = records.filter(function(record) {
      return Number(record.effectiveDay || 0) === day;
    });
    var cumulativeRecords = records.filter(function(record) {
      return Number(record.effectiveDay || 0) <= day;
    });
    var anomalies = (dashboard.anomalies || []).filter(function(item) {
      return customerFilter === '全部' || String(item.name || '') === customerFilter;
    });

    return {
      day: day,
      dailyRecords: dailyRecords,
      cumulativeRecords: cumulativeRecords,
      monthlyRecords: records,
      dailySales: sumLongAmount(dailyRecords),
      cumulativeSales: sumLongAmount(cumulativeRecords),
      monthlySales: sumLongAmount(records),
      dailyItemCount: dailyRecords.length,
      cumulativeItemCount: cumulativeRecords.length,
      monthlyItemCount: records.length,
      sponsorRanking: buildLongRanking(records, 'sponsorName'),
      productRanking: buildLongRanking(records, 'productName'),
      categoryRanking: buildLongRanking(records, 'category'),
      phaseStats: buildLongPhaseStats(records),
      anomalies: anomalies,
      orderCount: records.length,
      priceCount: dashboard.priceCount || 0,
      customerFilter: customerFilter
    };
  }

  function renderLongSummary(stats) {
    var potentials = (state.longDashboard || {}).potentials || [];
    var topCount = potentials.filter(function(item) { return item.isTopPotential; }).length;
    var fourthCard = stats.anomalies.length
      ? renderLongSummaryCard('異常資料', String(stats.anomalies.length), '需要檢查', 'anomaly')
      : renderLongSummaryCard('潛力名單', String(potentials.length), topCount ? '⭐ ' + topCount + ' 筆高潛力' : '可開發對象', 'potential');

    return '' +
      renderLongSummaryCard('當日業績', formatCurrency(stats.dailySales), stats.dailyItemCount + ' 筆扣款', 'daily') +
      renderLongSummaryCard('本月累計', formatCurrency(stats.cumulativeSales), '累計 ' + stats.cumulativeItemCount + ' 筆', 'customer') +
      renderLongSummaryCard('本月總業績', formatCurrency(stats.monthlySales), '本月 ' + stats.monthlyItemCount + ' 筆', 'customer') +
      fourthCard;
  }

  function renderLongSummaryCard(label, number, subtext, targetTab) {
    return '' +
      '<div class="summary-card long-summary-card' + (targetTab ? ' is-clickable' : '') + '"' +
        (targetTab ? ' onclick="setLongTab(\'' + targetTab + '\')"' : '') + '>' +
        '<div class="summary-number">' + escapeHtml(number) + '</div>' +
        '<div class="summary-label">' + escapeHtml(label) + '</div>' +
        '<div class="long-card-subtext">' + escapeHtml(subtext || '') + '</div>' +
      '</div>';
  }

  function renderLongAnalysis(stats) {
    if (state.longTab === 'customer') {
      return renderLongCustomerCard(stats);
    }

    if (state.longTab === 'potential') {
      return renderLongPotentialCard();
    }

    if (state.longTab === 'timeline') {
      return renderLongTimelineCard();
    }

    if (state.longTab === 'sponsor') {
      return renderLongRankingCard('推薦人排行', stats.sponsorRanking, '本月長客業績', 'sponsor');
    }

    if (state.longTab === 'product') {
      return renderLongRankingCard('產品排行', stats.productRanking, '本月產品業績', 'product');
    }

    if (state.longTab === 'category') {
      return renderLongRankingCard('類別分析', stats.categoryRanking, '本月類別業績', 'category');
    }

    if (state.longTab === 'phase') {
      return renderLongPhaseCard(stats.phaseStats);
    }

    if (state.longTab === 'anomaly') {
      return renderLongAnomalyCard(stats.anomalies);
    }

    return renderLongDailyCard(stats);
  }

  function renderLongDailyCard(stats) {
    return '' +
      '<section class="settings-card long-list-card">' +
        '<div class="info-title">' + escapeHtml(state.longDay) + ' 日扣款明細</div>' +
        (stats.dailyRecords.length ? stats.dailyRecords.map(renderLongRecordItem).join('') : '<div class="note-box">這一天沒有長客扣款紀錄。</div>') +
      '</section>';
  }

  function renderLongRecordItem(record) {
    var periodText = record.currentPeriod || record.period || '-';
    return '' +
      '<div class="long-record-item">' +
        '<div>' +
          '<div class="settings-name">' + escapeHtml(record.name || '未命名') + '｜' + escapeHtml(record.productName || '未填產品') + '</div>' +
          '<div class="person-meta">推薦人：' + escapeHtml(record.sponsorName || '未填') + '｜目前第 ' + escapeHtml(periodText) + ' 期｜扣款日 ' + escapeHtml(record.effectiveDay || record.paymentDay || '') + ' 日</div>' +
          '<div class="tag-row">' +
            (record.category ? '<span class="tag green">' + escapeHtml(record.category) + '</span>' : '') +
            (record.createdDate ? '<span class="tag tea">建立：' + escapeHtml(record.createdDate) + '</span>' : '') +
          '</div>' +
        '</div>' +
        '<div class="long-record-amount">' + escapeHtml(formatCurrency(record.unitPrice || 0)) + '</div>' +
      '</div>';
  }

  // 展開／收合明細用的 key，避免不同分頁同名互相影響。
  function longDetailKey(scope, label) {
    return scope + '::' + String(label || '');
  }

  function toggleLongDetail(key) {
    state.longExpanded = state.longExpanded || {};
    state.longExpanded[key] = !state.longExpanded[key];
    updateLongCustomerView();
  }

  // 單筆長客明細：誰、買什麼、第幾期、幾號扣、多少錢。
  function renderLongDetailRows(records) {
    if (!records || !records.length) return '<div class="note-box">沒有明細。</div>';

    var sorted = records.slice().sort(function(a, b) {
      return Number(a.effectiveDay || 0) - Number(b.effectiveDay || 0) ||
        String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant');
    });

    return '<div class="long-detail-list">' + sorted.map(function(record) {
      var period = record.currentPeriod || record.period || '-';

      return '' +
        '<div class="long-detail-row">' +
          '<div>' +
            '<div class="long-detail-name">' + escapeHtml(record.name || '未命名') + '｜' + escapeHtml(record.productName || '未填產品') + '</div>' +
            '<div class="person-meta">' +
              '第 ' + escapeHtml(String(period)) + ' 期・' +
              escapeHtml(String(record.effectiveDay || record.paymentDay || '')) + ' 日扣款' +
              (record.sponsorName ? '・推薦人 ' + escapeHtml(record.sponsorName) : '') +
              (record.category ? '・' + escapeHtml(record.category) : '') +
            '</div>' +
          '</div>' +
          '<div class="long-detail-amount">' + escapeHtml(formatCurrency(record.unitPrice || 0)) + '</div>' +
        '</div>';
    }).join('') + '</div>';
  }

  function renderLongRankingCard(title, rows, subtitle, scope) {
    state.longExpanded = state.longExpanded || {};

    return '' +
      '<section class="settings-card long-list-card">' +
        '<div class="info-title">' + escapeHtml(title) + '</div>' +
        '<div class="note-box">' + escapeHtml(subtitle || '') + '（點任一列可展開品項明細）</div>' +
        (rows.length ? rows.map(function(row, index) {
          var key = longDetailKey(scope || title, row.label);
          var open = Boolean(state.longExpanded[key]);

          return '' +
            '<button type="button" class="long-rank-row' + (open ? ' open' : '') + '" onclick="toggleLongDetail(\'' + escapeJs(key) + '\')">' +
              '<div class="long-rank-index">' + (index + 1) + '</div>' +
              '<div class="long-rank-main">' +
                '<div class="settings-name">' + escapeHtml(row.label || '未分類') + '</div>' +
                '<div class="person-meta">' + row.count + ' 筆｜' + row.peopleCount + ' 位</div>' +
              '</div>' +
              '<div class="long-rank-amount">' + escapeHtml(formatCurrency(row.amount)) + '</div>' +
              '<span class="long-rank-caret">' + (open ? '▾' : '▸') + '</span>' +
            '</button>' +
            (open ? renderLongDetailRows(row.records) : '');
        }).join('') : '<div class="note-box">目前沒有可分析資料。</div>') +
      '</section>';
  }

  // 客戶分頁：列出這個月所有買長客的人，可搜尋、可展開看買了什麼。
  function buildLongPersonList(records) {
    var map = {};

    records.forEach(function(record) {
      var key = String(record.name || '未命名').trim() || '未命名';

      if (!map[key]) {
        map[key] = { name: key, sponsorName: record.sponsorName || '', amount: 0, records: [] };
      }

      map[key].amount += Number(record.unitPrice || 0);
      map[key].records.push(record);
      if (!map[key].sponsorName && record.sponsorName) map[key].sponsorName = record.sponsorName;
    });

    return Object.keys(map)
      .map(function(key) { return map[key]; })
      .sort(function(a, b) { return a.name.localeCompare(b.name, 'zh-Hant'); });
  }

  function handleLongCustomerSearch(value) {
    state.longCustomerQuery = value || '';
    var box = document.getElementById('longCustomerListBox');
    if (box) box.innerHTML = renderLongCustomerRows();
  }

  function renderLongCustomerRows() {
    var stats = computeLongStats();
    var people = buildLongPersonList(stats.monthlyRecords || []);
    var query = normalizeText(state.longCustomerQuery);

    if (query) {
      people = people.filter(function(person) {
        var target = [person.name, person.sponsorName].concat(
          person.records.map(function(r) { return r.productName; })
        ).map(normalizeText).join(' ');
        return target.indexOf(query) !== -1;
      });
    }

    if (!people.length) {
      return '<div class="note-box">' + (query ? '找不到符合的客戶。' : '這個月沒有長客扣款紀錄。') + '</div>';
    }

    state.longExpanded = state.longExpanded || {};

    return people.map(function(person) {
      var key = longDetailKey('customer', person.name);
      var open = Boolean(state.longExpanded[key]);

      return '' +
        '<button type="button" class="long-rank-row' + (open ? ' open' : '') + '" onclick="toggleLongDetail(\'' + escapeJs(key) + '\')">' +
          '<div class="long-rank-main">' +
            '<div class="settings-name">' + escapeHtml(person.name) + '</div>' +
            '<div class="person-meta">' +
              person.records.length + ' 項' +
              (person.sponsorName ? '・推薦人 ' + escapeHtml(person.sponsorName) : '') +
            '</div>' +
          '</div>' +
          '<div class="long-rank-amount">' + escapeHtml(formatCurrency(person.amount)) + '</div>' +
          '<span class="long-rank-caret">' + (open ? '▾' : '▸') + '</span>' +
        '</button>' +
        (open ? renderLongDetailRows(person.records) : '');
    }).join('');
  }

  function handleLongPotentialSearch(value) {
    state.longPotentialQuery = value || '';
    var box = document.getElementById('longPotentialListBox');
    if (box) box.innerHTML = renderLongPotentialRows();
  }

  function toggleLongPotentialTopOnly() {
    state.longPotentialTopOnly = !state.longPotentialTopOnly;
    var box = document.getElementById('longAnalysisContent');
    if (box) box.innerHTML = renderLongPotentialCard();
  }

  function renderLongPotentialRows() {
    var list = ((state.longDashboard || {}).potentials || []).slice();
    var query = normalizeText(state.longPotentialQuery);
    var topOnly = Boolean(state.longPotentialTopOnly);

    if (topOnly) {
      list = list.filter(function(item) { return item.isTopPotential; });
    }

    if (query) {
      list = list.filter(function(item) {
        var target = [item.name, item.sponsorName, item.productName, item.amwayId, (item.tags || []).join(' ')].map(normalizeText).join(' ');
        return target.indexOf(query) !== -1;
      });
    }

    if (!list.length) {
      return '<div class="note-box">' + (query || topOnly ? '沒有符合篩選條件的潛力對象。' : '目前尚無潛力名單資料。') + '</div>';
    }

    // 三項條件全達標的高潛力對象排最前面
    list.sort(function(a, b) {
      if (Boolean(b.isTopPotential) !== Boolean(a.isTopPotential)) return b.isTopPotential ? 1 : -1;
      return Number(a.level || 99) - Number(b.level || 99);
    });

    return list.map(function(item) {
      var tags = (item.tags || []).map(function(tag) {
        return '<span class="long-potential-tag">' + escapeHtml(tag) + '</span>';
      }).join('');
      var telHref = item.phone ? 'tel:' + String(item.phone).replace(/[^0-9+]/g, '') : '';

      return '<article class="long-potential-item' + (item.isTopPotential ? ' is-top' : '') + '">' +
        '<div class="long-potential-head">' +
          '<div class="long-potential-name-wrap">' +
            '<strong>' + (item.isTopPotential ? '⭐ ' : '') + escapeHtml(item.name || '未命名') + '</strong>' +
            (item.amwayId ? '<span class="long-potential-id">' + escapeHtml(item.amwayId) + '</span>' : '') +
            (item.isTopPotential ? '<span class="long-potential-star">三項全達標</span>' : '') +
          '</div>' +
          (telHref ? '<a class="long-potential-call" href="' + escapeHtml(telHref) + '">📞 ' + escapeHtml(item.phone) + '</a>' : '') +
        '</div>' +
        '<div class="long-potential-meta">推薦人：' + escapeHtml(item.sponsorName || '未填') + (item.level ? ' · 第 ' + escapeHtml(item.level) + ' 層' : '') + '</div>' +
        '<div class="long-potential-product">潛力產品：<strong>' + escapeHtml(item.productName || '未填') + '</strong></div>' +
        (tags ? '<div class="long-potential-tags">' + tags + '</div>' : '') +
      '</article>';
    }).join('');
  }

  function setLongTimelineFilter(mode) {
    state.longTimelineFilter = mode || 'all';
    var box = document.getElementById('longAnalysisContent');
    if (box) box.innerHTML = renderLongTimelineCard();
  }

  function renderLongTimelineGroup(title, kind, people) {
    if (!people || !people.length) return '';
    return '<div class="lt-group is-' + kind + '">' +
      '<div class="lt-group-head">' + escapeHtml(title) + '（' + people.length + ' 人）</div>' +
      '<div class="lt-people">' +
        people.map(function(person) {
          var items = person.items || [];
          return '<div class="lt-person">' +
            '<div class="lt-person-top">' +
              '<strong>' + escapeHtml(person.name) + '</strong>' +
              (person.sponsorName ? '<span class="lt-person-sponsor">上線：' + escapeHtml(person.sponsorName) + '</span>' : '') +
              '<span class="lt-person-count">' + (kind === 'add' ? '+' : '-') + items.length + ' 筆</span>' +
            '</div>' +
            '<div class="lt-products">' +
              items.map(function(it) {
                return '<span class="lt-product-chip">' + escapeHtml(it.productName || '長客項目') + '</span>';
              }).join('') +
            '</div>' +
          '</div>';
        }).join('') +
      '</div>' +
    '</div>';
  }

  function renderLongTimelineCard() {
    var months = (state.longDashboard || {}).historyMonths || [];
    var filter = state.longTimelineFilter || 'all';

    var filterBar = '<div class="lt-filter-row">' +
      '<button type="button" class="chip' + (filter === 'all' ? ' active' : '') + '" onclick="setLongTimelineFilter(\'all\')">全部變動</button>' +
      '<button type="button" class="chip' + (filter === 'add' ? ' active' : '') + '" onclick="setLongTimelineFilter(\'add\')">＋ 只看新增</button>' +
      '<button type="button" class="chip' + (filter === 'remove' ? ' active' : '') + '" onclick="setLongTimelineFilter(\'remove\')">－ 只看減少</button>' +
    '</div>';

    if (!months.length) {
      return '<section class="settings-card long-list-card">' +
        '<div class="info-title">長客月份時間軸</div>' +
        '<div class="note-box">目前尚無月份變動紀錄，每次更新最新長客資料時會自動記錄該月多了誰、少了誰。</div>' +
      '</section>';
    }

    var timelineHtml = months.map(function(m, index) {
      var side = index % 2 === 0 ? 'right' : 'left';
      var showAdd = filter !== 'remove';
      var showRemove = filter !== 'add';
      var netText = m.netChange > 0 ? '淨 +' + m.netChange : (m.netChange < 0 ? '淨 ' + m.netChange : '持平');
      var netClass = m.netChange > 0 ? 'is-up' : (m.netChange < 0 ? 'is-down' : 'is-flat');

      var bodyHtml = (showAdd ? renderLongTimelineGroup('＋ 本月新增', 'add', m.addedPeople) : '') +
        (showRemove ? renderLongTimelineGroup('－ 本月減少', 'remove', m.removedPeople) : '');

      if (!bodyHtml) {
        bodyHtml = '<div class="lt-empty-note">這個月沒有此類別的變動。</div>';
      }

      return '<div class="lt-row is-' + side + '">' +
        '<div class="lt-spine-col">' +
          '<div class="lt-node">' +
            '<span class="lt-node-month">' + escapeHtml(m.monthLabel || m.month) + '</span>' +
            '<span class="lt-node-year">' + escapeHtml(m.yearLabel || '') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="lt-branch">' +
          '<div class="lt-stem" aria-hidden="true"></div>' +
          '<article class="lt-card">' +
            '<div class="lt-card-head">' +
              '<div class="lt-card-badges">' +
                '<span class="lt-pill is-add">＋ 新增 ' + m.addedCount + ' 筆</span>' +
                '<span class="lt-pill is-remove">－ 減少 ' + m.removedCount + ' 筆</span>' +
                '<span class="lt-pill ' + netClass + '">' + netText + '</span>' +
              '</div>' +
              (m.recordedAt ? '<div class="lt-recorded-at">更新日：' + escapeHtml(m.recordedAt) + '</div>' : '') +
            '</div>' +
            bodyHtml +
          '</article>' +
        '</div>' +
      '</div>';
    }).join('');

    return '<section class="settings-card long-list-card lt-section">' +
      '<div class="info-title">長客月份時間軸</div>' +
      '<div class="note-box">依月份記錄每次同步時「多了誰、少了誰」，方便追蹤團隊長客留存與成長趨勢。</div>' +
      filterBar +
      '<div class="lt-track">' + timelineHtml + '</div>' +
    '</section>';
  }

  function renderLongPotentialCard() {
    var list = (state.longDashboard || {}).potentials || [];
    var topCount = list.filter(function(item) { return item.isTopPotential; }).length;
    var peopleMap = {};
    list.forEach(function(item) { if (item.name) peopleMap[item.name] = true; });
    var peopleCount = Object.keys(peopleMap).length;

    return '' +
      '<section class="settings-card long-list-card">' +
        '<div class="long-potential-title-row">' +
          '<div class="info-title">長客潛力名單</div>' +
          '<button type="button" class="chip' + (state.longPotentialTopOnly ? ' active' : '') + '" onclick="toggleLongPotentialTopOnly()">⭐ 只看三項全達標 (' + topCount + ')</button>' +
        '</div>' +
        '<div class="note-box">目前共 ' + peopleCount + ' 位夥伴、' + list.length + ' 筆潛力產品（⭐ ' + topCount + ' 筆三項購買條件全達標，最適合優先邀請加入長客）。</div>' +
        '<input class="search-input" type="search" value="' + escapeHtml(state.longPotentialQuery || '') + '" placeholder="搜尋對象姓名、推薦人、潛力產品…" oninput="handleLongPotentialSearch(this.value)">' +
        '<div id="longPotentialListBox" class="long-potential-list">' + renderLongPotentialRows() + '</div>' +
      '</section>';
  }

  function renderLongCustomerCard(stats) {
    var people = buildLongPersonList(stats.monthlyRecords || []);

    return '' +
      '<section class="settings-card long-list-card">' +
        '<div class="info-title">長客客戶名單</div>' +
        '<div class="note-box">這個月有 ' + people.length + ' 位客戶、共 ' +
          (stats.monthlyRecords || []).length + ' 筆長客項目。點名字可展開看買了什麼。</div>' +
        '<input class="search-input" type="search" value="' + escapeHtml(state.longCustomerQuery || '') + '" placeholder="搜尋客戶姓名、產品、推薦人…" oninput="handleLongCustomerSearch(this.value)">' +
        '<div id="longCustomerListBox">' + renderLongCustomerRows() + '</div>' +
      '</section>';
  }

  function renderLongPhaseCard(rows) {
    return '' +
      '<section class="settings-card long-list-card">' +
        '<div class="info-title">期數結構</div>' +
        '<div class="note-box">期數會依照長客期數基準月份自動往後 +1。</div>' +
        (rows.length ? rows.map(function(row) {
          return '' +
            '<div class="long-rank-row compact">' +
              '<div class="long-rank-main">' +
                '<div class="settings-name">' + escapeHtml(row.label) + '</div>' +
                '<div class="person-meta">' + row.count + ' 筆長客項目</div>' +
              '</div>' +
              '<div class="long-rank-amount">' + escapeHtml(formatCurrency(row.amount)) + '</div>' +
            '</div>';
        }).join('') : '<div class="note-box">尚無期數資料。</div>') +
      '</section>';
  }

  function renderLongAnomalyCard(anomalies) {
    return '' +
      '<section class="settings-card long-list-card">' +
        '<div class="info-title">異常資料</div>' +
        (anomalies.length ? anomalies.map(function(item) {
          return '' +
            '<div class="long-anomaly-item">' +
              '<div class="settings-name">' + escapeHtml(item.type || '異常') + '</div>' +
              '<div class="person-meta">' + escapeHtml(item.message || '') + '</div>' +
            '</div>';
        }).join('') : '<div class="note-box">目前沒有異常資料。</div>') +
      '</section>';
  }

  function sumLongAmount(records) {
    return records.reduce(function(sum, record) {
      return sum + Number(record.unitPrice || 0);
    }, 0);
  }

  function buildLongRanking(records, key) {
    var map = {};

    records.forEach(function(record) {
      var label = String(record[key] || '未分類').trim() || '未分類';
      if (!map[label]) {
        map[label] = { label: label, amount: 0, count: 0, people: {}, records: [] };
      }
      map[label].amount += Number(record.unitPrice || 0);
      map[label].count += 1;
      map[label].records.push(record);
      if (record.name) map[label].people[record.name] = true;
    });

    return Object.keys(map).map(function(label) {
      return {
        label: label,
        amount: map[label].amount,
        count: map[label].count,
        peopleCount: Object.keys(map[label].people).length,
        records: map[label].records
      };
    }).sort(function(a, b) {
      return b.amount - a.amount;
    });
  }

  function buildLongPhaseStats(records) {
    var groups = {
      first: { label: '第 1 期', amount: 0, count: 0 },
      early: { label: '第 2～3 期', amount: 0, count: 0 },
      mid: { label: '第 4～5 期', amount: 0, count: 0 },
      stable: { label: '第 6 期以上', amount: 0, count: 0 },
      unknown: { label: '未填期數', amount: 0, count: 0 }
    };

    records.forEach(function(record) {
      var period = Number(record.currentPeriod || record.period || 0);
      var group = groups.unknown;

      if (period === 1) group = groups.first;
      else if (period >= 2 && period <= 3) group = groups.early;
      else if (period >= 4 && period <= 5) group = groups.mid;
      else if (period >= 6) group = groups.stable;

      group.amount += Number(record.unitPrice || 0);
      group.count += 1;
    });

    return [groups.first, groups.early, groups.mid, groups.stable, groups.unknown].filter(function(row) {
      return row.count > 0;
    });
  }

  function getCurrentMonthValue() {
    var today = new Date();
    return today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0');
  }

  function getCurrentDayForMonth(monthText) {
    var today = new Date();
    var currentMonth = getCurrentMonthValue();
    if (monthText === currentMonth) return today.getDate();
    return 1;
  }

  function formatCurrency(value) {
    var number = Number(value || 0);
    return '$' + Math.round(number).toLocaleString('zh-TW');
  }

  function renderSettingsPage() {
    if (state.settingsLoadedAt && Date.now() - state.settingsLoadedAt < CRM_CACHE_TTL) return renderSettingsPageWithData();
    if (state.settings && state.settings.length) {
      renderSettingsPageWithData();
    } else {
      document.getElementById('app').innerHTML =
        '<main class="app-shell">' +
          renderTopBar('設定') +
          '<section class="detail-title-card">' +
            '<div class="detail-name">設定</div>' +
            '<div class="detail-subtitle">正在載入設定，畫面會自動補上。</div>' +
          '</section>' +
          renderEmpty('設定資料讀取中...') +
          renderBottomNav('home') +
        '</main>';
    }

    serverRun()
      .withSuccessHandler(function(settings) {
        state.settings = settings || [];
        state.settingsLoadedAt = Date.now();
        renderSettingsPageWithData();
      })
      .withFailureHandler(handleError)
      .getSettings();
  }

  function renderSettingsPageWithData() {
    recordView('renderSettingsPage', []);
    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('設定') +

        '<section class="detail-title-card">' +
          '<div class="detail-name">設定</div>' +
          '<div class="detail-subtitle">可自訂白名單、身分、個人分類、淨水器產品與關係類型</div>' +
        '</section>' +

        renderWhitelistToolsCard() +
        renderVoiceAiSettingsCard() +
        renderSystemToolsCard() +
        renderSystemCleanupCard() +
        renderImportToolsCard() +
        renderLongCustomerToolsCard() +
        renderSettingsForm() +

        renderSettingsGroup('身分') +
        renderSettingsGroup('分類') +
        renderSettingsGroup('淨水器產品') +
        renderSettingsGroup('關係類型') +

        renderBottomNav('home') +
      '</main>';
  }

  function renderWhitelistToolsCard() {
    var session = getAuthSession();
    if (isExternalWebMode() && session && session.user && session.user.role === 'viewer') {
      return '';
    }

    if (!state.whitelistLoaded && !state.whitelistLoading) {
      loadWhitelistForSettings();
    }

    var list = state.whitelistItems || [];
    var rowsHtml = !state.whitelistLoaded
      ? '<div class="note-box">正在讀取白名單...</div>'
      : (list.length
          ? list.map(function(item) {
              var isOwner = Boolean(item.isOwner);
              var isViewer = item.role === '檢視者';
              return '<div class="wl-row' + (item.enabled ? '' : ' is-disabled') + '">' +
                '<div class="wl-info">' +
                  '<div class="wl-email">' +
                    '<strong>' + escapeHtml(item.email) + '</strong>' +
                    (isOwner ? '<span class="wl-badge is-owner">擁有者</span>' : '') +
                    '<span class="wl-badge' + (isViewer ? ' is-viewer' : ' is-admin') + '">' + escapeHtml(item.role || '管理員') + '</span>' +
                    (!item.enabled ? '<span class="wl-badge is-off">已停用</span>' : '') +
                  '</div>' +
                  (item.name ? '<div class="wl-name">' + escapeHtml(item.name) + '</div>' : '') +
                '</div>' +
                (isOwner
                  ? ''
                  : '<div class="wl-actions">' +
                      '<button type="button" class="wl-btn" onclick="toggleWhitelistRole(\'' + escapeJs(item.email) + '\')">' + (isViewer ? '改管理員' : '改檢視者') + '</button>' +
                      '<button type="button" class="wl-btn" onclick="toggleWhitelistEnabled(\'' + escapeJs(item.email) + '\')">' + (item.enabled ? '停用' : '啟用') + '</button>' +
                      '<button type="button" class="wl-btn is-danger" onclick="removeWhitelistEmail(\'' + escapeJs(item.email) + '\')">刪除</button>' +
                    '</div>') +
              '</div>';
            }).join('')
          : '<div class="note-box">尚無白名單資料。</div>');

    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="info-title">登入白名單管理</div>' +
        '<div class="note-box">直接在這裡新增或停用允許登入的 Google 帳號；停用後對方立刻被踢出。</div>' +
        '<div id="whitelistListBox" class="wl-list">' + rowsHtml + '</div>' +
        '<div class="wl-add-form">' +
          '<div class="field compact-field"><label>Google Email</label><input id="wlNewEmail" type="email" placeholder="example@gmail.com"></div>' +
          '<div class="wl-add-grid">' +
            '<div class="field compact-field"><label>姓名備註</label><input id="wlNewName" type="text" placeholder="例如：小幫手"></div>' +
            '<div class="field compact-field"><label>權限</label><select id="wlNewRole"><option value="管理員">管理員（可看可改）</option><option value="檢視者">檢視者（只能看）</option></select></div>' +
          '</div>' +
          '<button id="wlAddBtn" type="button" class="btn primary full" onclick="addWhitelistEmail()">＋ 新增白名單帳號</button>' +
        '</div>' +
      '</section>';
  }

  function loadWhitelistForSettings() {
    state.whitelistLoading = true;
    serverRun(false)
      .withSuccessHandler(function(result) {
        state.whitelistLoading = false;
        state.whitelistLoaded = true;
        state.whitelistItems = (result && result.items) || [];
        if (document.getElementById('whitelistListBox')) renderSettingsPageWithData();
      })
      .withFailureHandler(function() {
        state.whitelistLoading = false;
      })
      .getWhitelistForWeb();
  }

  function addWhitelistEmail() {
    var emailEl = document.getElementById('wlNewEmail');
    var nameEl = document.getElementById('wlNewName');
    var roleEl = document.getElementById('wlNewRole');
    var btn = document.getElementById('wlAddBtn');
    var email = String((emailEl && emailEl.value) || '').trim();
    if (!email || email.indexOf('@') < 1) {
      showAlert('請填寫正確的 Google Email。');
      return;
    }

    setButtonBusy(btn, true, '新增中...');
    serverRun()
      .withSuccessHandler(function(result) {
        state.whitelistLoaded = true;
        state.whitelistItems = (result && result.items) || [];
        showToast((result && result.message) || '已新增白名單');
        renderSettingsPageWithData();
      })
      .withFailureHandler(function(err) {
        setButtonBusy(btn, false);
        handleActionError(err);
      })
      .saveWhitelistItemForWeb({
        email: email,
        name: String((nameEl && nameEl.value) || '').trim(),
        role: (roleEl && roleEl.value) || '管理員',
        enabled: true
      });
  }

  function toggleWhitelistRole(email) {
    var target = (state.whitelistItems || []).find(function(i) { return i.email === email; });
    if (!target) return;
    var nextRole = target.role === '檢視者' ? '管理員' : '檢視者';
    showToast('更新權限中...');
    serverRun()
      .withSuccessHandler(function(result) {
        state.whitelistItems = (result && result.items) || [];
        showToast('已改為「' + nextRole + '」');
        renderSettingsPageWithData();
      })
      .withFailureHandler(handleActionError)
      .saveWhitelistItemForWeb({ email: target.email, name: target.name, role: nextRole, enabled: target.enabled });
  }

  function toggleWhitelistEnabled(email) {
    var target = (state.whitelistItems || []).find(function(i) { return i.email === email; });
    if (!target) return;
    var nextEnabled = !target.enabled;
    showToast(nextEnabled ? '啟用中...' : '停用中...');
    serverRun()
      .withSuccessHandler(function(result) {
        state.whitelistItems = (result && result.items) || [];
        showToast(nextEnabled ? '已重新啟用' : '已停用，對方下次操作將自動登出');
        renderSettingsPageWithData();
      })
      .withFailureHandler(handleActionError)
      .saveWhitelistItemForWeb({ email: target.email, name: target.name, role: target.role, enabled: nextEnabled });
  }

  function removeWhitelistEmail(email) {
    showConfirm('確定要將「' + email + '」從白名單移除嗎？移除後將無法再登入。', function() {
      serverRun('移除中...')
        .withSuccessHandler(function(result) {
          state.whitelistItems = (result && result.items) || [];
          showToast((result && result.message) || '已移除');
          renderSettingsPageWithData();
        })
        .withFailureHandler(handleActionError)
        .deleteWhitelistItemForWeb(email);
    }, { confirmText: '確定移除' });
  }

  function copyLongSyncBookmarklet() {
    var code = "javascript:(function(){var s=document.createElement('script');s.onerror=function(){alert('同步腳本載入失敗，請檢查網路');};s.src='https://binnu1025.github.io/weichen-amway-app/sync-long.js?t='+Date.now();document.body.appendChild(s);})();";
    copyTextToClipboard(code, '已複製書籤網址！請在 Chrome 新增書籤，把網址貼上並命名「同步長客」。');
  }

  function copyLongSyncToken() {
    var session = getAuthSession();
    if (!session || !session.sessionToken) {
      showAlert('請先由正式網頁（GitHub Pages）登入後再複製同步金鑰。');
      return;
    }
    copyTextToClipboard(session.sessionToken, '已複製個人同步金鑰！第一次點「同步長客」書籤時貼上即可（只需貼一次）。');
  }

  function copyTextToClipboard(text, okMessage) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function() {
        showToast(okMessage || '已複製');
      }).catch(function() {
        fallbackCopyText(text, okMessage);
      });
      return;
    }
    fallbackCopyText(text, okMessage);
  }

  function fallbackCopyText(text, okMessage) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast(okMessage || '已複製'); } catch (e) { showAlert('請手動複製：\n' + text); }
    document.body.removeChild(ta);
  }

  /*************************************************
   * 語音紀錄 ＋ 免費 Gemini AI 解析（雙軌制：Web Speech API + 16kHz WAV 備援）
   * 直接沿用 AI記事 在 vivo X100 PWA 實測穩定的模型與避坑規則。
   *************************************************/
  var VOICE_LS_PREFIX = 'weichen-amway:voice:';
  var DEFAULT_AI_FAST = 'gemini-3.5-flash-lite';
  var DEFAULT_AI_MAIN = 'gemini-3.8-flash';
  var AI_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash'];
  var AI_THINK_MODES = { budget: { thinkingBudget: 0 }, level: { thinkingLevel: 'minimal' }, none: null };

  var voiceSr = null;
  var voiceSrCancelled = false;
  var voiceSrBaseText = '';
  var voiceRec = null;
  var voiceBusy = false;
  var voiceDrafts = [];
  var voiceAiCfg = null;

  function voiceLsGet(key, fallback) {
    try {
      var store = getSnapshotStorage();
      var raw = store ? store.getItem(VOICE_LS_PREFIX + key) : null;
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function voiceLsSet(key, val) {
    try {
      var store = getSnapshotStorage();
      if (store) store.setItem(VOICE_LS_PREFIX + key, JSON.stringify(val));
    } catch (e) {}
  }

  function isVoiceActive() {
    return Boolean(voiceSr || voiceRec);
  }

  function cleanModelName(m, dflt) {
    var s = String(m || '').trim();
    if (!s || /^gemini-(1\.|2\.0|2\.5)/i.test(s)) return dflt;
    return s;
  }

  function getAiTodayStr() {
    return formatDateText(new Date());
  }

  function getAiCount() {
    var c = voiceLsGet('aiCount', { date: getAiTodayStr(), count: 0 });
    return c && c.date === getAiTodayStr() ? (Number(c.count) || 0) : 0;
  }

  function bumpAiCount() {
    var next = { date: getAiTodayStr(), count: getAiCount() + 1 };
    voiceLsSet('aiCount', next);
    var el = document.getElementById('aiUsageText');
    if (el) el.textContent = '今日已用 AI：' + next.count + ' 次';
  }

  function getQuotaOutMap() {
    return voiceLsGet('quotaOut', {}) || {};
  }

  function markQuota(model, body) {
    var perDay = /PerDay|per.?day/i.test(String(body || ''));
    var until;
    if (perDay) {
      var d = new Date();
      d.setHours(16, 0, 0, 0);
      if (d <= new Date()) d.setDate(d.getDate() + 1);
      until = d.getTime();
    } else {
      var m = String(body || '').match(/"retryDelay"\s*:\s*"(\d+)/);
      until = Date.now() + ((m ? Number(m[1]) : 60) + 2) * 1000;
    }
    var q = getQuotaOutMap();
    q[model] = { until: until, perDay: perDay };
    voiceLsSet('quotaOut', q);
  }

  function quotaOk(model) {
    var q = getQuotaOutMap()[model];
    return !q || q.until < Date.now();
  }

  function quotaMsg() {
    var q = getQuotaOutMap();
    var list = Object.keys(q).filter(function(m) { return q[m] && q[m].until > Date.now(); });
    if (!list.length) return 'Gemini 免費額度暫時用完，請過一分鐘再試';
    var soon = Math.min.apply(null, list.map(function(m) { return q[m].until; }));
    var anyMin = list.some(function(m) { return !q[m].perDay; });
    if (anyMin) return 'Gemini 每分鐘次數用完了，約 ' + Math.max(1, Math.ceil((soon - Date.now()) / 1000)) + ' 秒後再試';
    var t = new Date(soon);
    var pad2 = function(n) { return String(n).padStart(2, '0'); };
    return '今天的 Gemini 免費次數已用完，' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ' 後會恢復。';
  }

  function loadVoiceAiConfig(force) {
    if (!force && voiceAiCfg && voiceAiCfg.key) return Promise.resolve(voiceAiCfg);
    var cached = voiceLsGet('aiCfg', null);
    if (!force && cached && cached.key) {
      voiceAiCfg = cached;
      return Promise.resolve(voiceAiCfg);
    }
    return new Promise(function(resolve) {
      serverRun(false)
        .withSuccessHandler(function(c) {
          if (c && c.key) {
            voiceAiCfg = {
              hasKey: true,
              key: c.key,
              model: cleanModelName(c.model, DEFAULT_AI_MAIN),
              fastModel: cleanModelName(c.fastModel, DEFAULT_AI_FAST),
              think: Object.assign({}, (cached && cached.think) || {}, c.think || {})
            };
            voiceLsSet('aiCfg', voiceAiCfg);
          } else {
            voiceAiCfg = { hasKey: false, key: '', model: DEFAULT_AI_MAIN, fastModel: DEFAULT_AI_FAST, think: {} };
            voiceLsSet('aiCfg', voiceAiCfg);
          }
          resolve(voiceAiCfg);
        })
        .withFailureHandler(function() {
          resolve(voiceAiCfg || cached || null);
        })
        .getAiConfigForWeb();
    });
  }

  function feedback(kind) {
    var mode = voiceLsGet('feedback', 'vibrate');
    if (mode === 'vibrate' && navigator.vibrate) {
      try { navigator.vibrate(kind === 'start' ? 25 : [18, 60, 18]); } catch (e) {}
    }
    if (mode === 'soft') {
      try {
        var AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        var ctx = new AudioCtx();
        var notes = kind === 'start' ? [523.25, 659.25] : [659.25, 523.25];
        notes.forEach(function(f, i) {
          var o = ctx.createOscillator();
          var g = ctx.createGain();
          var t = ctx.currentTime + i * 0.09;
          o.type = 'sine';
          o.frequency.value = f;
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(0.05, t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
          o.connect(g);
          g.connect(ctx.destination);
          o.start(t);
          o.stop(t + 0.24);
        });
        setTimeout(function() { try { ctx.close(); } catch (e) {} }, 600);
      } catch (e) {}
    }
  }

  function setMic(mode, hint) {
    var btn = document.getElementById('micBtn');
    var cancelBtn = document.getElementById('micCancelBtn');
    var liveEl = document.getElementById('micLive');
    var hintEl = document.getElementById('micHint');
    var levelEl = document.getElementById('micLevel');
    if (btn) {
      btn.classList.toggle('is-recording', mode === 'rec');
      btn.classList.toggle('is-busy', mode === 'busy');
      btn.textContent = mode === 'rec' ? '■ 停止' : (mode === 'busy' ? '解析中…' : '🎤 語音');
    }
    if (levelEl) levelEl.style.transform = 'scale(1)';
    if (cancelBtn) cancelBtn.hidden = mode !== 'rec';
    if (liveEl && mode !== 'rec') {
      liveEl.hidden = true;
      liveEl.textContent = '';
    }
    if (hintEl) {
      hintEl.textContent = hint || (
        mode === 'rec' ? '聆聽中…說完會自動結束，點「取消」可放棄'
          : mode === 'busy' ? '免費 Gemini AI 整理中…'
          : '點「🎤 語音」說話，或直接打一句話交給 AI 整理成手帳／行程'
      );
    }
  }

  function cancelMic() {
    if (voiceSr) {
      voiceSrCancelled = true;
      try { voiceSr.abort(); } catch (e) {}
      voiceSr = null;
      var inp = document.getElementById('voiceTextInput');
      if (inp) inp.value = voiceSrBaseText;
      setMic('idle', '已取消語音輸入');
      return;
    }
    if (voiceRec) stopRecording(true);
  }

  function toggleMic() {
    if (voiceBusy) return;
    if (voiceSr) { try { voiceSr.stop(); } catch (e) {} return; }
    if (voiceRec) { stopRecording(false); return; }

    var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      toggleRecording();
      return;
    }

    var r = new SpeechRec();
    r.lang = 'zh-TW';
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;

    var inp = document.getElementById('voiceTextInput');
    voiceSrBaseText = inp ? inp.value.trim() : '';
    voiceSrCancelled = false;
    var text = '';
    var err = '';

    r.onstart = function() {
      feedback('start');
      setMic('rec', '請說…說完會自動結束');
    };
    r.onresult = function(e) {
      if (voiceSrCancelled) return;
      var fin = '';
      var mid = '';
      for (var i = 0; i < e.results.length; i += 1) {
        if (e.results[i].isFinal) fin += e.results[i][0].transcript;
        else mid += e.results[i][0].transcript;
      }
      text = (fin + mid).trim();
      var combined = voiceSrBaseText ? (voiceSrBaseText + ' ' + text).trim() : text;
      var inputEl = document.getElementById('voiceTextInput');
      if (inputEl) inputEl.value = combined;
      var liveEl = document.getElementById('micLive');
      if (liveEl) {
        liveEl.hidden = !text;
        liveEl.textContent = text;
      }
      var hintEl = document.getElementById('micHint');
      if (hintEl) hintEl.textContent = '辨識中…點右側「取消」可放棄';
    };
    r.onerror = function(e) {
      if (voiceSrCancelled) return;
      var map = {
        'not-allowed': '請允許麥克風權限後再試一次',
        'service-not-allowed': '請允許麥克風權限後再試一次',
        'no-speech': '沒有聽到聲音，再試一次',
        'network': '語音轉文字需要網路，請改用打字',
        'audio-capture': '無法開啟麥克風',
        'aborted': ''
      };
      err = Object.prototype.hasOwnProperty.call(map, e.error) ? map[e.error] : ('語音辨識失敗（' + e.error + '）');
    };
    r.onend = function() {
      voiceSr = null;
      var inputEl = document.getElementById('voiceTextInput');
      if (voiceSrCancelled) {
        voiceSrCancelled = false;
        if (inputEl) inputEl.value = voiceSrBaseText;
        setMic('idle', '已取消語音輸入');
        return;
      }
      feedback('stop');
      var combined = voiceSrBaseText ? (voiceSrBaseText + ' ' + text).trim() : text;
      if (!err && text) {
        if (voiceLsGet('voiceAutoSubmit', true)) {
          if (inputEl) inputEl.value = combined;
          setMic('idle');
          submitVoiceInput({ text: combined });
        } else {
          if (inputEl) {
            inputEl.value = combined;
            inputEl.focus();
            try { inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length); } catch (e) {}
          }
          setMic('idle', '已填入輸入框，改好字再按「AI 解析」');
        }
      } else {
        setMic('idle', err || '沒有聽到聲音，再試一次');
      }
    };

    voiceSr = r;
    try {
      r.start();
    } catch (e) {
      voiceSr = null;
      setMic('idle', '無法啟動語音辨識');
    }
  }

  function toggleRecording() {
    if (voiceBusy) return;
    if (voiceRec) { stopRecording(false); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('這個瀏覽器不支援錄音，請直接打字');
      return;
    }

    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(function(stream) {
      feedback('start');
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      var ctx = new AudioCtx();
      var src = ctx.createMediaStreamSource(stream);
      var proc = ctx.createScriptProcessor(4096, 1, 1);
      var r = {
        stream: stream, ctx: ctx, src: src, proc: proc,
        chunks: [], rate: ctx.sampleRate, total: 0, silent: 0, spoke: false, noise: 0, frames: 0
      };
      voiceRec = r;
      proc.onaudioprocess = function(e) {
        if (voiceRec !== r) return;
        var d = e.inputBuffer.getChannelData(0);
        r.chunks.push(new Float32Array(d));
        var sum = 0;
        for (var i = 0; i < d.length; i += 1) sum += d[i] * d[i];
        var rms = Math.sqrt(sum / d.length);
        var ms = d.length / r.rate * 1000;
        r.total += ms;
        r.frames += 1;
        if (r.frames <= 3) r.noise = Math.min(0.03, Math.max(r.noise, rms));
        var th = Math.max(0.012, r.noise * 2.5);
        if (rms > th) { r.spoke = true; r.silent = 0; }
        else r.silent += ms;
        var levelEl = document.getElementById('micLevel');
        if (levelEl) levelEl.style.transform = 'scale(' + (1 + Math.min(rms / th, 4) * 0.12).toFixed(2) + ')';
        if ((r.spoke && r.silent > 1000) || r.total > 30000 || (!r.spoke && r.total > 7000)) {
          stopRecording(false);
        }
      };
      src.connect(proc);
      proc.connect(ctx.destination);
      setMic('rec', '錄音中（備援模式）…說完靜音 1 秒會自動停止');
    }).catch(function(e) {
      setMic('idle', e && e.name === 'NotAllowedError' ? '請允許麥克風權限後再試一次' : '無法開啟麥克風');
    });
  }

  function stopRecording(cancelled) {
    var r = voiceRec;
    if (!r) return;
    voiceRec = null;
    try { r.proc.disconnect(); r.src.disconnect(); } catch (e) {}
    try { r.stream.getTracks().forEach(function(t) { t.stop(); }); } catch (e) {}
    try { r.ctx.close(); } catch (e) {}
    if (cancelled) {
      setMic('idle', '已取消錄音');
      return;
    }
    feedback('stop');
    if (!r.spoke || r.total < 500) {
      setMic('idle', '沒有聽到聲音，再試一次');
      return;
    }
    var tail = Math.floor(Math.max(0, r.silent - 300) / 1000 * r.rate / 4096);
    if (tail > 0) r.chunks.splice(r.chunks.length - tail, tail);
    var wav = encodeWav(r.chunks, r.rate, 16000);
    var fr = new FileReader();
    fr.onload = function() {
      var b64 = String(fr.result || '').split(',')[1] || '';
      if (b64) submitVoiceInput({ audio: b64, mimeType: 'audio/wav' });
    };
    fr.readAsDataURL(wav);
  }

  function encodeWav(chunks, inRate, outRate) {
    var len = chunks.reduce(function(n, c) { return n + c.length; }, 0);
    var all = new Float32Array(len);
    var off = 0;
    chunks.forEach(function(c) { all.set(c, off); off += c.length; });
    var ratio = inRate / outRate;
    var outLen = Math.floor(len / ratio);
    var buf = new ArrayBuffer(44 + outLen * 2);
    var v = new DataView(buf);
    var str = function(o, s) { for (var i = 0; i < s.length; i += 1) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + outLen * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, outLen * 2, true);
    for (var i = 0; i < outLen; i += 1) {
      var a = Math.floor(i * ratio);
      var b = Math.min(len, Math.floor((i + 1) * ratio));
      var s = 0;
      for (var j = a; j < b; j += 1) s += all[j];
      var x = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function buildVoiceAiPrompt(text, isAudio) {
    var now = new Date();
    var week = ['日', '一', '二', '三', '四', '五', '六'];
    var pad2 = function(n) { return String(n).padStart(2, '0'); };
    var names = (state.people || []).map(function(p) { return p.name; }).filter(Boolean).slice(0, 150);
    return [
      '你是繁體中文「緯宸安麗日記」CRM 語音紀錄助理。把使用者的' + (isAudio ? '錄音' : '輸入') + '內容拆解成一或多筆資料，只輸出純 JSON。',
      '現在時間：' + getAiTodayStr() + ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + '（星期' + week[now.getDay()] + '，台灣時區）。',
      names.length ? '現有夥伴名單（請優先比對正確同音姓名）：' + names.join('、') : '',
      '',
      '輸出格式：{"transcript":"' + (isAudio ? '錄音的逐字稿（繁體中文）' : '') + '","items":[...],"message":"無法解析時給使用者的簡短說明，否則空字串"}',
      '手帳跟進：{"type":"followup","personName":"對象姓名或空字串","followupDate":"YYYY-MM-DD","method":"見面|電話|LINE|活動|其他","content":"重點跟進內容","nextAction":"下回要做什麼或空字串"}',
      '排定行程：{"type":"schedule","date":"YYYY-MM-DD","slot":"早上|下午|晚上","title":"要做什麼（有時間可放開頭如 15:00 約喝咖啡）","personName":"對象姓名或空字串","note":"補充或空字串"}',
      '',
      '規則：',
      '- 已經發生過的聯絡、聊天、拜訪、換濾心、關心等 → followup；沒提日期用今天；有提到下次要做的事填進 nextAction。',
      '- 未來約定好的碰面、會議、換濾心預約、聚餐等 → schedule；相對日期（明天、後天、週五、下週三）換算成 YYYY-MM-DD；時段只能是 早上、下午、晚上。',
      '- 一句話同時包含「剛剛聊了什麼」與「約好未來哪天見面」時，請拆成一筆 followup 與一筆 schedule。',
      '- 涉及健康或保健品分享時，忠實記錄為對方的想法或分享內容，不可寫成醫療診斷或療效保證。',
      '- 完全無法理解時 items 為空陣列並在 message 簡短說明。',
      '',
      isAudio ? '使用者的錄音在附件。' : '使用者說：' + text
    ].filter(Boolean).join('\n');
  }

  function matchPersonIdByName(name) {
    var target = normalizeText(name);
    if (!target) return '';
    var exact = (state.people || []).find(function(p) { return normalizeText(p.name) === target; });
    if (exact) return exact.personId;
    var partial = (state.people || []).find(function(p) {
      var pn = normalizeText(p.name);
      return pn && (pn.indexOf(target) !== -1 || target.indexOf(pn) !== -1);
    });
    return partial ? partial.personId : '';
  }

  function normalizeClientVoiceItem(it) {
    if (!it || typeof it !== 'object') return null;
    var todayStr = getAiTodayStr();
    var fixDate = function(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim()) ? String(s).trim() : todayStr; };
    var personName = String(it.personName || '').trim();
    var personId = matchPersonIdByName(personName);
    if (it.type === 'schedule') {
      var rs = String(it.slot || '').trim();
      var slot = (rs === '早上' || rs === '上午' || rs === '早') ? '早上' : (rs === '晚上' || rs === '晚') ? '晚上' : '下午';
      var title = String(it.title || '').trim();
      if (!title) return null;
      return { type: 'schedule', date: fixDate(it.date), slot: slot, title: title, personId: personId, personName: personName, note: String(it.note || '').trim() };
    }
    var methods = ['見面', '電話', 'LINE', '活動', '其他'];
    var rm = String(it.method || '').trim();
    var method = methods.indexOf(rm) >= 0 ? rm : (/line|訊息/i.test(rm) ? 'LINE' : (/電|通話/i.test(rm) ? '電話' : (/會|場|活動/i.test(rm) ? '活動' : '見面')));
    var content = String(it.content || '').trim();
    if (!content) return null;
    return { type: 'followup', personId: personId, personName: personName, followupDate: fixDate(it.followupDate || it.date), method: method, content: content, nextAction: String(it.nextAction || '').trim() };
  }

  async function streamModel(model, parts, onText) {
    var known = voiceAiCfg && voiceAiCfg.think && voiceAiCfg.think[model];
    var order = known ? [known].concat(['level', 'none', 'budget'].filter(function(x) { return x !== known; })) : ['level', 'none', 'budget'];

    for (var i = 0; i < order.length; i += 1) {
      var gen = { responseMimeType: 'application/json', temperature: 0.1, maxOutputTokens: 1024 };
      if (AI_THINK_MODES[order[i]]) gen.thinkingConfig = AI_THINK_MODES[order[i]];
      var ctrl = new AbortController();
      var timer = setTimeout(function() { ctrl.abort(); }, 20000);
      var res;
      try {
        res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': voiceAiCfg.key },
          body: JSON.stringify({ contents: [{ role: 'user', parts: parts }], generationConfig: gen }),
          signal: ctrl.signal
        });
      } catch (e) {
        clearTimeout(timer);
        throw new Error(e && e.name === 'AbortError' ? 'AI 回應逾時，請稍後再試' : '網路連線失敗');
      }
      if (!res.ok) {
        clearTimeout(timer);
        var body = await res.text();
        if (res.status === 400 && order[i] !== 'none' && i < order.length - 1) {
          if (known && i === 0 && voiceAiCfg.think) {
            delete voiceAiCfg.think[model];
            voiceLsSet('aiCfg', voiceAiCfg);
          }
          continue;
        }
        var errMsg = body;
        try { errMsg = JSON.parse(body).error.message; } catch (e) {}
        var err = new Error(String(errMsg || '').slice(0, 200));
        err.status = res.status;
        err.body = body;
        throw err;
      }

      if (!known || i > 0) {
        voiceAiCfg.think = voiceAiCfg.think || {};
        voiceAiCfg.think[model] = order[i];
        voiceLsSet('aiCfg', voiceAiCfg);
      }

      var reader = res.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      var text = '';
      var consumeLine = function(line) {
        line = line.trim();
        if (line.indexOf('data:') !== 0) return;
        try {
          var j = JSON.parse(line.slice(5));
          var ps = (((j.candidates || [])[0] || {}).content || {}).parts || [];
          text += ps.filter(function(p) { return !p.thought; }).map(function(p) { return p.text || ''; }).join('');
          if (onText) onText(text);
        } catch (e) {}
      };
      try {
        while (true) {
          var chunk = await reader.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          var nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            consumeLine(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
          }
        }
        buf += dec.decode();
        if (buf.trim()) buf.split('\n').forEach(consumeLine);
      } finally {
        clearTimeout(timer);
      }
      return text;
    }
  }

  async function directParse(payload) {
    var isAudio = Boolean(payload.audio);
    var parts = [{ text: buildVoiceAiPrompt(payload.text || '', isAudio) }];
    if (isAudio) parts.push({ inline_data: { mime_type: payload.mimeType || 'audio/wav', data: payload.audio } });

    var onText = function(t) {
      var m = t.match(/"transcript"\s*:\s*"((?:[^"\\]|\\.)*)/);
      if (m && m[1]) {
        var hintEl = document.getElementById('micHint');
        if (hintEl) hintEl.textContent = '聽到：' + m[1].replace(/\\(.)/g, '$1');
      }
    };

    var fast = cleanModelName(voiceAiCfg.fastModel, DEFAULT_AI_FAST);
    var main = cleanModelName(voiceAiCfg.model, DEFAULT_AI_MAIN);
    var order = voiceLsGet('aiSpeed', 'fast') === 'accurate'
      ? [main, fast].concat(AI_FALLBACKS)
      : [fast, main].concat(AI_FALLBACKS);
    order = order.filter(function(m, i) { return m && order.indexOf(m) === i; });
    var usable = order.filter(quotaOk);
    if (!usable.length) throw new Error(quotaMsg());

    for (var i = 0; i < usable.length; i += 1) {
      var model = usable[i];
      try {
        var raw = await streamModel(model, parts, onText);
        var j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
        var items = (Array.isArray(j) ? j : (j.items || [])).map(normalizeClientVoiceItem).filter(Boolean);
        bumpAiCount();
        return {
          text: payload.text || String(j.transcript || '').trim(),
          items: items,
          model: model,
          message: items.length ? '' : (j.message || '聽不太懂，可以換個說法嗎？')
        };
      } catch (err) {
        if (err && err.status === 429) {
          markQuota(model, err.body || err.message);
          if (i < usable.length - 1) continue;
          throw new Error(quotaMsg());
        }
        if (err && err.status === 404 && i < usable.length - 1) continue;
        throw err;
      }
    }
    throw new Error('AI 解析失敗，請稍後再試');
  }

  async function submitVoiceInput(payload) {
    if (voiceBusy) return;
    var p = payload || {};
    if (!p.text && !p.audio) {
      var inp = document.getElementById('voiceTextInput');
      p.text = inp ? inp.value.trim() : '';
    }
    if (!p.text && !p.audio) {
      showToast('請先說話或輸入內容');
      return;
    }

    voiceBusy = true;
    setMic('busy', p.audio ? '正在用免費 Gemini 聽寫與整理…' : '正在用免費 Gemini AI 整理…');

    try {
      var cfg = await loadVoiceAiConfig(false);
      var result;
      if (cfg && cfg.key && typeof fetch === 'function') {
        result = await directParse(p);
      } else {
        result = await new Promise(function(resolve, reject) {
          serverRun(false)
            .withSuccessHandler(function(r) {
              if (r && Array.isArray(r.items)) {
                r.items = r.items.map(normalizeClientVoiceItem).filter(Boolean);
              }
              bumpAiCount();
              resolve(r);
            })
            .withFailureHandler(reject)
            .parseVoiceNoteForWeb({
              text: p.text || '',
              audio: p.audio || '',
              mimeType: p.mimeType || 'audio/wav',
              speed: voiceLsGet('aiSpeed', 'fast'),
              peopleNames: (state.people || []).map(function(x) { return x.name; }).filter(Boolean).slice(0, 150)
            });
        });
      }

      if (result && result.text) {
        var inputEl = document.getElementById('voiceTextInput');
        if (inputEl) inputEl.value = result.text;
      }

      if (result && result.items && result.items.length) {
        voiceDrafts = result.items;
        renderVoiceDraftsSlot();
        setMic('idle', '已解析 ' + result.items.length + ' 筆（' + (result.model || 'Gemini') + '），確認無誤後點存入');
      } else {
        setMic('idle', (result && result.message) || '聽不太懂，請換個說法或補充對象與內容');
      }
    } catch (err) {
      var msg = (err && err.message) || 'AI 解析失敗';
      setMic('idle', msg);
      if (/尚未設定 Gemini 金鑰/.test(msg)) {
        showAlert('尚未設定免費 Gemini API 金鑰。\n請到右上角 ☰ →「設定」→「語音與免費 Gemini AI 設定」貼上您的金鑰。');
      } else {
        showToast(msg);
      }
    } finally {
      voiceBusy = false;
    }
  }

  function renderVoiceCaptureCard() {
    var session = getAuthSession();
    if (isExternalWebMode() && session && session.user && session.user.role === 'viewer') {
      return '';
    }
    return '' +
      '<section class="info-card voice-capture-card">' +
        '<div class="voice-head">' +
          '<div>' +
            '<div class="info-title" style="margin:0;">🎤 語音快記</div>' +
            '<div class="detail-subtitle" style="margin-top:2px;">說一句話，免費 Gemini AI 自動拆成手帳或行程</div>' +
          '</div>' +
          '<div class="voice-mic-wrap">' +
            '<span id="micLevel" class="mic-level-ring" aria-hidden="true"></span>' +
            '<button id="micBtn" type="button" class="btn primary voice-mic-btn" onclick="toggleMic()">🎤 語音</button>' +
            '<button id="micCancelBtn" type="button" class="btn secondary voice-cancel-btn" hidden onclick="cancelMic()">取消</button>' +
          '</div>' +
        '</div>' +
        '<div id="micLive" class="mic-live" hidden></div>' +
        '<div id="micHint" class="voice-hint">點「🎤 語音」說話，或直接打一句話交給 AI 整理成手帳／行程</div>' +
        '<div class="voice-input-row">' +
          '<textarea id="voiceTextInput" class="voice-textarea" rows="2" placeholder="例：昨天跟呂廣仁見面聊淨水器，下週三下午約換濾心"></textarea>' +
          '<button type="button" class="btn secondary voice-parse-btn" onclick="submitVoiceInput()">AI 解析</button>' +
        '</div>' +
        '<div id="voiceDraftsSlot">' + renderVoiceDraftsHtml() + '</div>' +
      '</section>';
  }

  function renderVoiceDraftsSlot() {
    var slot = document.getElementById('voiceDraftsSlot');
    if (slot) slot.innerHTML = renderVoiceDraftsHtml();
  }

  function renderVoicePersonOptions(selectedId) {
    var sorted = (state.people || []).slice().sort(function(a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant');
    });
    return '<option value="">（請選擇對象）</option>' + sorted.map(function(p) {
      return '<option value="' + escapeHtml(p.personId) + '"' + (p.personId === selectedId ? ' selected' : '') + '>' +
        escapeHtml(p.name + (p.amwayId ? '｜' + p.amwayId : '')) +
      '</option>';
    }).join('');
  }

  function updateVoiceDraftField(idx, field, value) {
    if (!voiceDrafts[idx]) return;
    voiceDrafts[idx][field] = value;
    if (field === 'personId') {
      var p = (state.people || []).find(function(x) { return x.personId === value; });
      voiceDrafts[idx].personName = p ? p.name : '';
    }
  }

  function removeVoiceDraft(idx) {
    voiceDrafts.splice(idx, 1);
    renderVoiceDraftsSlot();
  }

  function saveVoiceDraft(idx) {
    var item = voiceDrafts[idx];
    if (!item) return;

    if (item.type === 'schedule') {
      if (!item.title) { showAlert('請填寫行程要做什麼。'); return; }
      serverRun('儲存行程中...')
        .withSuccessHandler(function() {
          voiceDrafts.splice(idx, 1);
          renderVoiceDraftsSlot();
          invalidateCrmBundle();
          showToast('已存入排定行程');
        })
        .withFailureHandler(handleActionError)
        .saveScheduleForWeb({
          date: item.date,
          slot: item.slot,
          title: item.title,
          personId: item.personId || '',
          personName: item.personName || '',
          note: item.note || ''
        });
      return;
    }

    if (!item.personId) {
      showAlert('請先選擇這筆手帳對應的夥伴對象。');
      return;
    }
    if (!item.content) {
      showAlert('請填寫跟進內容。');
      return;
    }
    serverRun('儲存手帳中...')
      .withSuccessHandler(function() {
        voiceDrafts.splice(idx, 1);
        renderVoiceDraftsSlot();
        invalidateCrmBundle();
        showToast('已存入跟進手帳');
        var board = document.getElementById('nextActionBoard');
        if (board) board.innerHTML = renderNextActionBoard();
        refreshHandbookTodoCount();
      })
      .withFailureHandler(handleActionError)
      .saveFollowupForWeb({
        personId: item.personId,
        followupDate: item.followupDate,
        method: item.method || '見面',
        content: item.content,
        nextAction: item.nextAction || ''
      });
  }

  function renderVoiceDraftsHtml() {
    if (!voiceDrafts.length) return '';
    return '<div class="voice-drafts">' +
      voiceDrafts.map(function(item, idx) {
        if (item.type === 'schedule') {
          return '<div class="voice-draft-card is-schedule">' +
            '<div class="voice-draft-head">' +
              '<span class="voice-draft-badge is-schedule">📅 排定行程</span>' +
              '<button type="button" class="wl-btn is-danger" onclick="removeVoiceDraft(' + idx + ')">移除</button>' +
            '</div>' +
            '<div class="voice-draft-grid">' +
              '<input type="date" value="' + escapeHtml(item.date) + '" onchange="updateVoiceDraftField(' + idx + ',\'date\',this.value)">' +
              '<select onchange="updateVoiceDraftField(' + idx + ',\'slot\',this.value)">' +
                ['早上', '下午', '晚上'].map(function(s) {
                  return '<option value="' + s + '"' + (item.slot === s ? ' selected' : '') + '>' + s + '</option>';
                }).join('') +
              '</select>' +
            '</div>' +
            '<input type="text" value="' + escapeHtml(item.title) + '" placeholder="要做什麼" oninput="updateVoiceDraftField(' + idx + ',\'title\',this.value)">' +
            '<select onchange="updateVoiceDraftField(' + idx + ',\'personId\',this.value)">' + renderVoicePersonOptions(item.personId) + '</select>' +
            '<button type="button" class="btn primary full" onclick="saveVoiceDraft(' + idx + ')">✓ 確認存入行程</button>' +
          '</div>';
        }

        return '<div class="voice-draft-card is-followup">' +
          '<div class="voice-draft-head">' +
            '<span class="voice-draft-badge is-followup">📝 跟進手帳</span>' +
            '<button type="button" class="wl-btn is-danger" onclick="removeVoiceDraft(' + idx + ')">移除</button>' +
          '</div>' +
          '<div class="voice-draft-grid">' +
            '<select onchange="updateVoiceDraftField(' + idx + ',\'personId\',this.value)">' + renderVoicePersonOptions(item.personId) + '</select>' +
            '<select onchange="updateVoiceDraftField(' + idx + ',\'method\',this.value)">' +
              ['見面', '電話', 'LINE', '活動', '其他'].map(function(m) {
                return '<option value="' + m + '"' + (item.method === m ? ' selected' : '') + '>' + m + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<input type="date" value="' + escapeHtml(item.followupDate) + '" onchange="updateVoiceDraftField(' + idx + ',\'followupDate\',this.value)">' +
          '<textarea rows="2" placeholder="跟進內容" oninput="updateVoiceDraftField(' + idx + ',\'content\',this.value)">' + escapeHtml(item.content) + '</textarea>' +
          '<input type="text" value="' + escapeHtml(item.nextAction || '') + '" placeholder="下回要做什麼（選填）" oninput="updateVoiceDraftField(' + idx + ',\'nextAction\',this.value)">' +
          '<button type="button" class="btn primary full" onclick="saveVoiceDraft(' + idx + ')">✓ 確認存入手帳</button>' +
        '</div>';
      }).join('') +
    '</div>';
  }

  function renderVoiceAiSettingsCard() {
    var session = getAuthSession();
    if (isExternalWebMode() && session && session.user && session.user.role === 'viewer') {
      return '';
    }
    var cached = voiceAiCfg || voiceLsGet('aiCfg', null);
    if (!state.aiConfigChecked) {
      state.aiConfigChecked = true;
      loadVoiceAiConfig(true).then(function() {
        if (document.getElementById('aiKeyStatusText')) renderSettingsPageWithData();
      });
    }
    var hasKey = Boolean(cached && cached.hasKey);
    var autoSubmit = voiceLsGet('voiceAutoSubmit', true);
    var fbMode = voiceLsGet('feedback', 'vibrate');
    var speed = voiceLsGet('aiSpeed', 'fast');

    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="info-title">語音紀錄與免費 Gemini AI</div>' +
        '<div id="aiKeyStatusText" class="note-box">' +
          '狀態：' + (hasKey ? '✅ 已設定 Gemini 免費金鑰' : '尚未設定金鑰（僅存於您的 Apps Script 屬性，不進 Git）') +
          '<br><span id="aiUsageText">今日已用 AI：' + getAiCount() + ' 次</span>' +
        '</div>' +
        '<div class="wl-add-form">' +
          '<div class="field compact-field">' +
            '<label>Gemini API 金鑰（免費額度，可至 Google AI Studio 申請）</label>' +
            '<input id="geminiKeyInput" type="password" autocomplete="off" placeholder="' + (hasKey ? '已設定（如需更換請貼上新金鑰）' : '貼上 AIza... 金鑰') + '">' +
          '</div>' +
          '<div class="card-actions">' +
            '<button id="saveGeminiKeyBtn" type="button" class="btn primary full" onclick="saveGeminiKeyFromSettings()">儲存 Gemini 金鑰</button>' +
            (hasKey ? '<button type="button" class="btn secondary" onclick="clearGeminiKeyFromSettings()">清除金鑰</button>' : '') +
          '</div>' +
          '<div class="wl-add-grid">' +
            '<div class="field compact-field">' +
              '<label>說完語音後</label>' +
              '<select onchange="voiceLsSet(\'voiceAutoSubmit\', this.value === \'auto\'); showToast(\'已更新語音結束行為\');">' +
                '<option value="auto"' + (autoSubmit ? ' selected' : '') + '>自動送出 AI 解析（預設）</option>' +
                '<option value="edit"' + (!autoSubmit ? ' selected' : '') + '>先停在輸入框讓我改字</option>' +
              '</select>' +
            '</div>' +
            '<div class="field compact-field">' +
              '<label>開始／結束回饋</label>' +
              '<select onchange="voiceLsSet(\'feedback\', this.value); feedback(\'start\');">' +
                '<option value="vibrate"' + (fbMode === 'vibrate' ? ' selected' : '') + '>震動回饋（預設）</option>' +
                '<option value="soft"' + (fbMode === 'soft' ? ' selected' : '') + '>輕柔提示音</option>' +
                '<option value="off"' + (fbMode === 'off' ? ' selected' : '') + '>關閉</option>' +
              '</select>' +
            '</div>' +
          '</div>' +
          '<div class="field compact-field">' +
            '<label>Gemini 免費模型速度</label>' +
            '<select onchange="voiceLsSet(\'aiSpeed\', this.value); showToast(\'已更新模型偏好\');">' +
              '<option value="fast"' + (speed === 'fast' ? ' selected' : '') + '>快速模式（gemini-3.5-flash-lite 優先）</option>' +
              '<option value="accurate"' + (speed === 'accurate' ? ' selected' : '') + '>精準模式（gemini-3.8-flash 優先）</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
      '</section>';
  }

  function saveGeminiKeyFromSettings() {
    var inp = document.getElementById('geminiKeyInput');
    var btn = document.getElementById('saveGeminiKeyBtn');
    var key = String((inp && inp.value) || '').trim();
    if (!key) {
      showAlert('請先貼上 Gemini API 金鑰。');
      return;
    }
    setButtonBusy(btn, true, '儲存中...');
    serverRun()
      .withSuccessHandler(function(res) {
        if (inp) inp.value = '';
        voiceAiCfg = null;
        loadVoiceAiConfig(true).then(function() {
          showToast((res && res.message) || '已儲存 Gemini 金鑰');
          renderSettingsPageWithData();
        });
      })
      .withFailureHandler(function(err) {
        setButtonBusy(btn, false);
        handleActionError(err);
      })
      .saveAiConfigForWeb({ key: key });
  }

  function clearGeminiKeyFromSettings() {
    showConfirm('確定要清除已儲存的 Gemini API 金鑰嗎？', function() {
      serverRun('清除中...')
        .withSuccessHandler(function() {
          voiceAiCfg = null;
          voiceLsSet('aiCfg', null);
          showToast('已清除 Gemini 金鑰');
          renderSettingsPageWithData();
        })
        .withFailureHandler(handleActionError)
        .saveAiConfigForWeb({ clearKey: true });
    }, { confirmText: '確定清除' });
  }

  function renderSystemToolsCard() {
    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="info-title">系統整理</div>' +
        '<div class="note-box">修改程式或欄位後，可以按這裡重新檢查表格、清除舊驗證、套用下拉選單與格式，不會清空資料。</div>' +
        '<div class="card-actions">' +
          '<button id="fullSetupBtn" class="btn primary full" onclick="runFullSetup()">系統整理 / 重新套用格式</button>' +
          '<button id="settingsRefreshLocationBtn" class="btn secondary full" onclick="refreshLocationsFromSettings()">重新定位地址</button>' +
        '</div>' +
      '</section>';
  }

  // 一次性整理：把舊的身分／狀態結構換成新的三種身分 + 標籤，
  // 並且把試算表的設定列與下拉選單一起收乾淨。
  function renderSystemCleanupCard() {
    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="info-title">整理成新的身分結構</div>' +
        '<div class="note-box">' +
          '把試算表裡的舊資料一次換成新結構：' +
          '<br>・重點/新跟進對象 → 身分「未加入」＋標籤「重點跟進」' +
          '<br>・陌建跟進中 → 身分「未加入」＋標籤「陌建」' +
          '<br>・協助者 → 身分「未加入」＋標籤「教室朋友」' +
          '<br>・直銷商 → 不變' +
          '<br>・清空整欄「狀態」，並把該欄在試算表隱藏起來' +
          '<br>・刪掉設定表裡的狀態列，以及已經沒人在用的舊身分' +
          '<br>・重新套用試算表的下拉選單，舊選項才會真的消失' +
          '<br><strong>會修改試算表資料，執行前請先備份。</strong>' +
        '</div>' +
        '<div class="card-actions">' +
          '<button id="cleanupPreviewBtn" class="btn secondary full" onclick="previewSystemCleanup(false)">預覽會怎麼改</button>' +
        '</div>' +
        '<div id="cleanupResultBox"></div>' +
      '</section>';
  }

  function previewSystemCleanup(includeCustomers) {
    var button = document.getElementById('cleanupPreviewBtn');
    setButtonBusy(button, true, '檢查中...');

    serverRun()
      .withSuccessHandler(function(result) {
        setButtonBusy(button, false);
        renderSystemCleanupPreview(result);
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .previewSystemCleanupForWeb(Boolean(includeCustomers));
  }

  function renderSystemCleanupPreview(result) {
    var box = document.getElementById('cleanupResultBox');
    if (!box) return;

    if (!result || !result.peopleChanged) {
      box.innerHTML = '<div class="note-box">沒有需要整理的資料，試算表已經是新結構了。</div>';
      return;
    }

    var rows = (result.identityRows || []).map(function(row) {
      return '<div class="cleanup-row">' +
        '<span>' + escapeHtml(row.from) + ' → ' + escapeHtml(row.to) +
        '　＋標籤「' + escapeHtml(row.tag) + '」</span>' +
        '<strong>' + row.count + ' 位</strong>' +
      '</div>';
    }).join('');

    var optional = (result.optionalRows || []).map(function(row) {
      return escapeHtml(row.from) + ' ' + row.count + ' 位';
    }).join('、');

    var statusRows = (result.statusBreakdown || []).map(function(row) {
      return '<div class="cleanup-row"><span>' + escapeHtml(row.status) + '</span><strong>' + row.count + ' 位</strong></div>';
    }).join('');

    var removeNames = (result.settingsToRemove || []).map(function(item) {
      return escapeHtml(item.type + '「' + item.name + '」');
    });

    var addNames = (result.settingsToAdd || []).map(function(item) {
      return escapeHtml(item.type + '「' + item.name + '」');
    });

    box.innerHTML = '' +
      '<div class="note-box"><strong>身分／標籤會改的有 ' + result.identityChanged + ' 位</strong>（全部 ' + result.peopleTotal + ' 位）</div>' +

      (rows ? '<div class="cleanup-breakdown">' + rows + '</div>' : '') +

      (result.statusTotal
        ? '<div class="note-box">狀態欄會清空 ' + result.statusTotal + ' 筆，整欄在試算表隱藏起來：</div>' +
          '<div class="cleanup-breakdown">' + statusRows + '</div>'
        : '') +

      (result.redundantTagCount
        ? '<div class="note-box">另外會移除 ' + result.redundantTagCount + ' 位身上重複的「未加入」標籤（身分已經有這個值了）。</div>'
        : '') +

      (addNames.length ? '<div class="note-box">設定表會新增：' + addNames.join('、') + '</div>' : '') +
      (removeNames.length ? '<div class="note-box">設定表會刪除 ' + removeNames.length + ' 列：' + removeNames.join('、') + '</div>' : '') +

      '<div class="note-box">整理後身分只會剩下：<strong>' +
        (result.finalIdentities || []).map(escapeHtml).join('、') +
      '</strong></div>' +

      (optional && !result.includeCustomers
        ? '<div class="note-box">' +
            '依你之前的指示，<strong>' + optional + '</strong> 維持原樣不動，所以這兩個選項還會留在下拉選單裡。' +
            '要連它們一起改成「未加入」的話，按下面第二顆。' +
          '</div>'
        : '') +

      '<div class="card-actions">' +
        '<button id="cleanupRunBtn" class="btn danger full" onclick="runSystemCleanup(' +
          (result.includeCustomers ? 'true' : 'false') + ')">確認開始整理</button>' +
        (optional && !result.includeCustomers
          ? '<button class="btn secondary full" onclick="previewSystemCleanup(true)">改成連 ' + optional + ' 一起整理</button>'
          : '') +
      '</div>';
  }

  function runSystemCleanup(includeCustomers) {
    showConfirm('確定要整理嗎？這會直接修改試算表的身分、分類與狀態欄，並刪除設定表的資料列，無法復原，請確認你已經備份。', function() {
      var button = document.getElementById('cleanupRunBtn');
      setButtonBusy(button, true, '整理中...');

      serverRun('整理中...')
        .withSuccessHandler(function(result) {
          refreshState(result);
          state.crmBundle = null;
          state.crmBundleLoadedAt = 0;
          showAlert(result.message || '整理完成');
          renderSettingsPageWithData();
          loadCrmBundle();
        })
        .withFailureHandler(function(error) {
          setButtonBusy(button, false);
          handleBlockedActionError(error);
        })
        .runSystemCleanupForWeb(Boolean(includeCustomers));
    }, { danger: true, confirmText: '開始整理' });
  }

  function renderImportToolsCard() {
    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="info-title">資料匯入</div>' +
        '<div class="note-box">把 Excel 貼到「客戶名單」工作表，欄位固定為：代數｜直銷商編號｜姓名｜推薦人。匯入後會寫進正式人員總表，不會自動清空原始貼上的資料。</div>' +
        '<div class="card-actions">' +
          '<button id="prepareImportBtn" class="btn secondary full" onclick="prepareImportPeopleSheet()">建立 / 檢查客戶名單表</button>' +
          '<button id="importPeopleBtn" class="btn primary full" onclick="importPeopleFromSheet()">匯入客戶名單</button>' +
          '<button id="clearImportBtn" class="btn danger full" onclick="clearImportPeopleSheet()">清空客戶名單匯入區</button>' +
        '</div>' +
      '</section>';
  }



  function renderLongCustomerToolsCard() {
    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="info-title">長客資料</div>' +
        '<div class="note-box">長客訂購紀錄只需要：姓名｜推薦人｜產品｜期數｜扣款日｜建立日期。價格由長客產品價格表即時計算。</div>' +
        '<div class="card-actions">' +
          '<button id="prepareLongTableBtn" class="btn secondary full" onclick="prepareLongCustomerSheetsFromSettings()">建立 / 檢查長客資料表</button>' +
          '<button id="resetLongBaseBtn" class="btn secondary full" onclick="resetLongPeriodBaseMonth()">期數基準設為本月</button>' +
          '<button type="button" class="btn primary full" onclick="copyLongSyncBookmarklet()">複製手機「同步長客」書籤網址</button>' +
          '<button type="button" class="btn secondary full" onclick="copyLongSyncToken()">複製個人同步金鑰（首次設定用）</button>' +
        '</div>' +
      '</section>';
  }

  function prepareLongCustomerSheetsFromSettings() {
    var button = document.getElementById('prepareLongTableBtn');
    setButtonBusy(button, true, '檢查中...');
    showToast('正在檢查長客資料表...');

    serverRun()
      .withSuccessHandler(function(result) {
        showToast(result.message || '長客資料表已檢查完成');
        state.longDashboardCache = {};
        renderSettingsPageWithData();
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .prepareLongCustomerSheetsForWeb();
  }

  function resetLongPeriodBaseMonth() {
    showConfirm('確定要把長客期數基準設為本月嗎？之後看下個月，畫面期數會自動 +1。', function() {
      var button = document.getElementById('resetLongBaseBtn');
      setButtonBusy(button, true, '設定中...');
      showToast('正在設定期數基準...');

      serverRun()
        .withSuccessHandler(function(result) {
          showToast(result.message || '期數基準已設定');
          state.longDashboardCache = {};
          renderSettingsPageWithData();
        })
        .withFailureHandler(function(error) {
          setButtonBusy(button, false);
          handleActionError(error);
        })
        .resetLongCustomerPeriodBaseMonthForWeb();
    });
  }
  function prepareImportPeopleSheet() {
    var button = document.getElementById('prepareImportBtn');
    setButtonBusy(button, true, '檢查中...');
    showToast('正在檢查客戶名單表...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        showToast(result.message || '客戶名單表已檢查完成');
        renderSettingsPageWithData();
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .prepareImportPeopleSheetForWeb();
  }

  function importPeopleFromSheet() {
    var button = document.getElementById('importPeopleBtn');
    setButtonBusy(button, true, '匯入中...');
    showToast('正在匯入客戶名單...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        showToast(result.message || '客戶名單匯入完成');
        state.crmCache = {};
        state.crmCacheTimes = {};
        state.networkCache = {};
        state.networkCacheTimes = {};
        state.graphCache = {};
        state.graphCacheTimes = {};
        showAlert(result.message || '客戶名單匯入完成');
        renderSettingsPageWithData();
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .importPeopleFromSheetForWeb();
  }

  function clearImportPeopleSheet() {
    showConfirm('確定要清空「客戶名單」第 2 列以下的匯入資料嗎？正式人員總表不會被清空。', function() {
      var button = document.getElementById('clearImportBtn');
      setButtonBusy(button, true, '清空中...');
      showToast('正在清空客戶名單匯入區...');

      serverRun()
        .withSuccessHandler(function(result) {
          refreshState(result);
          showToast(result.message || '客戶名單匯入區已清空');
          renderSettingsPageWithData();
        })
        .withFailureHandler(function(error) {
          setButtonBusy(button, false);
          handleActionError(error);
        })
        .clearImportPeopleSheetForWeb();
    }, { danger: true, confirmText: '清空' });
  }

  function runFullSetup() {
    var button = document.getElementById('fullSetupBtn');
    setButtonBusy(button, true, '整理中...');
    showToast('系統整理中...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        showToast(result.message || '系統整理完成');
        state.crmCache = {};
        state.crmCacheTimes = {};
        state.networkCache = {};
        state.networkCacheTimes = {};
        state.graphCache = {};
        state.graphCacheTimes = {};
        state.longDashboardCache = {};
        renderSettingsPageWithData();
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .runFullSetupForWeb();
  }

  function refreshLocationsFromSettings() {
    var button = document.getElementById('settingsRefreshLocationBtn');
    setButtonBusy(button, true, '定位中...');
    showToast('正在重新定位地址...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        showToast(result.message || '定位完成');
        renderSettingsPageWithData();
      })
      .withFailureHandler(function(error) {
        setButtonBusy(button, false);
        handleActionError(error);
      })
      .refreshAllLocationsForWeb();
  }

  function renderSettingsForm(item) {
    item = item || {
      settingId: '',
      type: '身分',
      name: '',
      enabled: '是',
      sortOrder: ''
    };

    return '' +
      '<form class="form-card" onsubmit="submitSettingForm(event)">' +
        '<input type="hidden" name="settingId" value="' + escapeHtml(item.settingId || '') + '">' +

        '<div class="form-section-title">' + (item.settingId ? '編輯設定' : '新增設定') + '</div>' +

        selectField('設定類型', 'type', item.type, ['身分', '分類', '淨水器產品', '關係類型']) +
        textField('名稱', 'name', item.name, true) +
        selectField('啟用', 'enabled', item.enabled || '是', ['是', '否']) +
        textField('排序', 'sortOrder', item.sortOrder) +

        '<div class="form-actions">' +
          '<button type="button" class="btn secondary" onclick="renderSettingsPageWithData()">取消</button>' +
          '<button type="submit" class="btn primary">' + (item.settingId ? '更新設定' : '新增設定') + '</button>' +
        '</div>' +
      '</form>';
  }

  function renderNewSetting(type) {
    type = type || '身分';
    beginFullForm('renderNewSetting', [type]);

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('新增設定') +

        '<div class="back-row">' +
          '<button class="back-button" onclick="renderSettingsPageWithData()">‹ 返回</button>' +
        '</div>' +

        renderSettingsForm({
          settingId: '',
          type: type,
          name: '',
          enabled: '是',
          sortOrder: getNextSettingSortOrder(type)
        }) +
        renderBottomNav('home') +
      '</main>';
  }

  function getNextSettingSortOrder(type) {
    var maxOrder = 0;

    (state.settings || []).forEach(function(item) {
      if (item.type !== type) return;
      var order = parseInt(item.sortOrder, 10);
      if (!isNaN(order) && order > maxOrder) maxOrder = order;
    });

    return String(maxOrder + 1);
  }

  function renderSettingsGroup(type) {
    var list = (state.settings || []).filter(function(item) {
      return item.type === type;
    });

    return '' +
      '<section class="settings-card settings-group">' +
        '<div class="settings-group-header">' +
          '<div class="info-title">' + escapeHtml(getSettingTypeLabel(type)) + '管理</div>' +
          '<button type="button" class="btn secondary mini" onclick="renderNewSetting(\'' + escapeJs(type) + '\')">新增</button>' +
        '</div>' +

        (list.length ? list.map(function(item) {
          return '' +
            '<div class="settings-item">' +
              '<div>' +
                '<div class="settings-name">' + escapeHtml(item.name) + '</div>' +
                '<div class="person-meta">' + (item.enabled === '否' ? '停用' : '啟用') + '｜排序 ' + escapeHtml(item.sortOrder || '') + '</div>' +
              '</div>' +
              '<div class="card-actions" style="margin-top:0;">' +
                '<button class="btn secondary" onclick="editSetting(\'' + escapeJs(item.settingId) + '\')">編輯</button>' +
                '<button class="btn danger" onclick="deleteSetting(\'' + escapeJs(item.settingId) + '\')">刪除</button>' +
              '</div>' +
            '</div>';
        }).join('') : '<div class="note-box">尚無設定</div>') +
      '</section>';
  }

  function getSettingTypeLabel(type) {
    if (type === '分類') return '個人分類';
    if (type === '關係類型') return '關係';
    return type;
  }

  function editSetting(settingId) {
    beginFullForm('editSetting', [settingId]);
    var item = (state.settings || []).find(function(x) {
      return x.settingId === settingId;
    });

    if (!item) return;

    document.getElementById('app').innerHTML =
      '<main class="app-shell">' +
        renderTopBar('編輯設定') +

        '<div class="back-row">' +
          '<button class="back-button" onclick="renderSettingsPageWithData()">＜ 返回</button>' +
        '</div>' +

        renderSettingsForm(item) +
        renderBottomNav('home') +
      '</main>';
  }

  function submitSettingForm(event) {
    event.preventDefault();

    var form = event.target;
    setFormBusy(form, true, '儲存中...');

    var data = new FormData(form);

    var item = {
      settingId: data.get('settingId') || '',
      type: data.get('type') || '',
      name: data.get('name') || '',
      enabled: data.get('enabled') || '是',
      sortOrder: data.get('sortOrder') || ''
    };

    showToast('儲存中...');

    serverRun()
      .withSuccessHandler(function(result) {
        refreshState(result);
        state.settings = result.settings || state.settings;
        showToast(result.message || '設定已儲存');
        finishPageForm(form, 'renderSettingsPage');
      })
      .withFailureHandler(function(error) {
        setFormBusy(form, false);
        handleActionError(error);
      })
      .saveSettingItem(item);
  }

  function deleteSetting(settingId) {
    showConfirm('確定要刪除這個設定嗎？既有紀錄會保留原本的文字，新資料不再提供這個選項。', function() {
      showToast('處理中...');

      serverRun()
        .withSuccessHandler(function(result) {
          refreshState(result);
          state.settings = result.settings || [];
          showToast(result.message || '已刪除');
          renderSettingsPageWithData();
        })
        .withFailureHandler(handleBlockedActionError)
        .deleteSettingItem(settingId);
    }, { danger: true, confirmText: '刪除' });
  }

  function renderBottomNav(active) {
    var items = [
      { key: 'home', label: '名單', action: 'renderHome()' },
      { key: 'map', label: '地圖', action: 'renderMapPage()' },
      { key: 'water', label: '淨水器', action: 'renderWaterPage()' },
      { key: 'handbook', label: '手帳', action: 'renderHandbookPage()' },
      { key: 'long', label: '長客', action: 'renderLongCustomerPage()' },
      { key: 'reminder', label: '叮嚀卡', action: 'renderReminderPage()' }
    ];

    return '<nav class="bottom-nav">' + items.map(function(item) {
      return '<button class="nav-item ' +
        (active === item.key ? 'active' : '') +
        '" onclick="' +
        item.action +
        '">' +
        item.label +
        '</button>';
    }).join('') + '</nav>';
  }

  function textField(label, name, value, required) {
    return '' +
      '<div class="field">' +
        '<label>' + escapeHtml(label) + '</label>' +
        '<input type="text" name="' + escapeHtml(name) + '" value="' + escapeHtml(value || '') + '" ' + (required ? 'required' : '') + '>' +
      '</div>';
  }

  function dateField(label, name, value) {
    return '' +
      '<div class="field">' +
        '<label>' + escapeHtml(label) + '</label>' +
        '<input type="date" name="' + escapeHtml(name) + '" value="' + escapeHtml(value || '') + '">' +
      '</div>';
  }

  function selectField(label, name, value, options) {
    options = (options || []).slice();
    if (value && options.indexOf(value) === -1) options.unshift(value);

    var currentValue = value || options[0] || '';
    var settingType = {identityType:'身分',status:'狀態',productType:'淨水器產品',relationType:'關係類型'}[name];

    return '' +
      '<div class="field">' +
        '<div class="field-label-row"><label>' + escapeHtml(label) + '</label>' +
          (settingType ? inlineSettingButton(settingType) : '') + '</div>' +
        '<select name="' + escapeHtml(name) + '">' +
          options.map(function(option) {
            return '<option value="' + escapeHtml(option) + '" ' + (option === currentValue ? 'selected' : '') + '>' + escapeHtml(option) + '</option>';
          }).join('') +
        '</select>' +
      '</div>';
  }

  function categoryCheckboxes(currentCategories) {
    var selected = splitCategories(currentCategories);

    return '' +
      '<div class="category-options"><div class="checkbox-grid">' +
        (state.options.personCategories || []).concat(selected.filter(function(value) { return (state.options.personCategories || []).indexOf(value) === -1; })).map(function(category) {
          var checked = selected.indexOf(category) !== -1 ? 'checked' : '';

          return '' +
            '<label class="checkbox-chip">' +
              '<input type="checkbox" name="categories" value="' + escapeHtml(category) + '" ' + checked + '>' +
              escapeHtml(category) +
            '</label>';
        }).join('') +
      '</div>' + inlineSettingButton('分類') + '</div>';
  }

  function inlineSettingButton(type) {
    return '<button type="button" class="inline-add" title="新增'+escapeHtml(type)+'" aria-label="新增'+escapeHtml(type)+'" onclick="openQuickSetting(\''+escapeJs(type)+'\',this)">＋</button>';
  }
  var inlineDialogReturnFocus = null;
  var quickSettingTarget = null;
  function openInlineDialog(title, content) {
    closeInlineDialog();
    inlineDialogReturnFocus = document.activeElement;
    var layer = document.createElement('div');
    layer.id = 'inlineDialog'; layer.className = 'inline-dialog-layer';
    layer.innerHTML = '<div class="inline-dialog-backdrop" onclick="closeInlineDialog()"></div><section class="inline-dialog" role="dialog" aria-modal="true" aria-labelledby="inlineDialogTitle"><div class="drawer-head"><h2 id="inlineDialogTitle">'+escapeHtml(title)+'</h2><button type="button" class="drawer-close" aria-label="關閉" onclick="closeInlineDialog()">×</button></div>'+content+'</section>';
    layer.addEventListener('keydown', function(event) {
      if (event.key === 'Escape') { event.preventDefault(); closeInlineDialog(); }
      if (event.key !== 'Tab') return;
      var nodes = Array.prototype.filter.call(layer.querySelectorAll('button,input,select,textarea,[tabindex="0"]'),function(el) { return !el.disabled && el.getClientRects().length; });
      var first=nodes[0], last=nodes[nodes.length-1];
      if (event.shiftKey && document.activeElement === first) {event.preventDefault();last.focus();}
      else if (!event.shiftKey && document.activeElement === last) {event.preventDefault();first.focus();}
    });
    document.body.appendChild(layer);
  }
  function closeInlineDialog() {
    var layer = document.getElementById('inlineDialog');
    if (layer && layer.dataset.saving === 'true') return;
    if (layer && saveFormDraft(layer.querySelector('form'))) layer.dataset.dirty = 'false';
    if (layer && layer.dataset.protectDraft === 'true' && layer.dataset.dirty === 'true') {
      showConfirm('放棄尚未儲存的邀約內容？', function() { layer.dataset.dirty = 'false'; closeInlineDialog(); }, { confirmText: '放棄變更', danger: true });
      return;
    }
    if (layer) layer.remove();
    if (inlineDialogReturnFocus && inlineDialogReturnFocus.isConnected) inlineDialogReturnFocus.focus();
    inlineDialogReturnFocus = null;
  }
  function openQuickSetting(type, button) {
    quickSettingTarget = button.closest('.field, .category-options');
    openInlineDialog('新增'+getSettingTypeLabel(type), '<form onsubmit="submitQuickSetting(event,\''+escapeJs(type)+'\')"><label for="quickSettingName">名稱</label><input id="quickSettingName" name="name" required maxlength="100" autocomplete="off"><div id="quickSettingError" role="alert"></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeInlineDialog()">取消</button><button type="submit" class="btn primary">新增並選取</button></div></form>');
    document.getElementById('quickSettingName').focus();
  }
  function submitQuickSetting(event, type) {
    event.preventDefault();
    var form=event.target, name=form.elements.name.value.trim(), target=quickSettingTarget;
    if (!name) return;
    var layer=document.getElementById('inlineDialog');
    layer.dataset.saving='true';
    setFormBusy(form,true,'儲存中...');
    serverRun(false).withSuccessHandler(function(result) {
      refreshState(result);
      if (target && target.isConnected) {
        if (type === '分類') {
          var chosen=Array.prototype.map.call(target.querySelectorAll('input:checked'),function(el){return el.value;});
          if(chosen.indexOf(result.name)<0)chosen.push(result.name);
          target.outerHTML=categoryCheckboxes(chosen.join(','));
        } else {
          var select=target.querySelector('select');
          var key={'身分':'identityTypes','狀態':'personStatuses','淨水器產品':'waterProducts','關係類型':'relationTypes'}[type];
          var options=(state.options[key] || []).slice();
          if(options.indexOf(result.name)<0)options.push(result.name);
          select.innerHTML=options.map(function(value){return '<option value="'+escapeHtml(value)+'">'+escapeHtml(value)+'</option>';}).join('');
          select.value=result.name;
        }
        state.formDirty=true;
      }
      layer.dataset.saving='false';closeInlineDialog();showToast('已新增並選取「'+result.name+'」');
    }).withFailureHandler(function(error) {
      layer.dataset.saving='false';setFormBusy(form,false);
      document.getElementById('quickSettingError').textContent=error.message || String(error);
    }).saveQuickSettingForWeb(type,name);
  }

  function sponsorSelectField(selectedSponsorId, currentPersonId) {
    return personSearchField('推薦人', 'sponsorId', selectedSponsorId,
                             currentPersonId, '無 / 最上層');
  }

  function ownerSelectField(selectedOwnerId) {
    return personSearchField('擁有人', 'ownerId', selectedOwnerId, '', '請選擇擁有人',
      'onWaterOwnerPicked');
  }

  /*************************************************
   * 選人：打字搜尋，不要一直滑
   *************************************************/

  // 一次最多列幾個。列太多等於沒篩選，手機上還是要滑。
  var PERSON_PICKER_LIMIT = 8;

  // onPick：選完／清掉之後要呼叫的全域函式名稱。用字串是因為這個元件
  // 每次都是整段 HTML 重畫，掛不住函式參考。
  function personSearchField(label, name, selectedId, excludeId, emptyLabel, onPick) {
    var chosen = state.people.filter(function(person) {
      return person.personId === selectedId;
    })[0];

    return '' +
      '<div class="field person-picker" data-picker="' + escapeHtml(name) + '"' +
        (excludeId ? ' data-exclude="' + escapeHtml(excludeId) + '"' : '') +
        (onPick ? ' data-on-pick="' + escapeHtml(onPick) + '"' : '') + '>' +
        '<label>' + escapeHtml(label) + '</label>' +
        '<input type="hidden" name="' + escapeHtml(name) + '" value="' +
          escapeHtml(selectedId || '') + '">' +
        '<div class="person-picker-chosen">' +
          renderPickerChosen(chosen, emptyLabel) +
        '</div>' +
        '<input type="search" class="person-picker-search" autocomplete="off"' +
          ' placeholder="打字找人：姓名、電話、安麗編號"' +
          ' oninput="filterPersonPicker(this)" onfocus="filterPersonPicker(this)">' +
        '<div class="person-picker-list"></div>' +
      '</div>';
  }

  function renderPickerChosen(person, emptyLabel) {
    if (!person) {
      return '<span class="person-picker-empty">' +
        escapeHtml(emptyLabel || '尚未選擇') + '</span>';
    }
    return '<span class="person-picker-tag">' +
        escapeHtml(getPersonOptionLabel(person)) +
        '<button type="button" class="person-picker-clear"' +
          ' onclick="clearPersonPicker(this)" aria-label="清除">×</button>' +
      '</span>';
  }

  // 姓名、電話、安麗編號、身分、分類都能搜。
  // 使用者不一定記得名字怎麼寫，但通常記得其中一個。
  function personMatchesQuery(person, query) {
    if (!query) return true;
    var hay = [person.name, person.phone, person.amwayId,
               person.identityType, person.categories]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.indexOf(query) !== -1;
  }

  function filterPersonPicker(input) {
    var box = input.closest('.person-picker');
    if (!box) return;

    var query = String(input.value || '').trim().toLowerCase();
    var exclude = box.getAttribute('data-exclude') || '';
    var list = box.querySelector('.person-picker-list');

    var matches = state.people.filter(function(person) {
      if (exclude && person.personId === exclude) return false;
      return personMatchesQuery(person, query);
    });

    var total = matches.length;
    var shown = matches.slice(0, PERSON_PICKER_LIMIT);

    if (!total) {
      list.innerHTML = '<div class="person-picker-none">找不到符合的人</div>';
      return;
    }

    list.innerHTML = shown.map(function(person) {
      return '<button type="button" class="person-picker-option"' +
          ' onclick="choosePersonPicker(this, \'' + escapeJs(person.personId) + '\')">' +
          escapeHtml(getPersonOptionLabel(person)) +
        '</button>';
    }).join('') +
    // 還有更多沒列出來時要講，不然使用者會以為只有這幾個。
    (total > shown.length
      ? '<div class="person-picker-more">還有 ' + (total - shown.length) +
        ' 個，多打幾個字縮小範圍</div>'
      : '');
  }

  function choosePersonPicker(button, personId) {
    var box = button.closest('.person-picker');
    if (!box) return;

    var person = state.people.filter(function(item) {
      return item.personId === personId;
    })[0];

    box.querySelector('input[type="hidden"]').value = personId;
    box.querySelector('.person-picker-chosen').innerHTML = renderPickerChosen(person);
    box.querySelector('.person-picker-search').value = '';
    box.querySelector('.person-picker-list').innerHTML = '';
    firePersonPickerHook(box, personId);
  }

  function clearPersonPicker(button) {
    var box = button.closest('.person-picker');
    if (!box) return;

    box.querySelector('input[type="hidden"]').value = '';
    box.querySelector('.person-picker-chosen').innerHTML = renderPickerChosen(null);
    box.querySelector('.person-picker-list').innerHTML = '';
    firePersonPickerHook(box, '');
  }

  function firePersonPickerHook(box, personId) {
    var name = box.getAttribute('data-on-pick');
    if (name && typeof window[name] === 'function') window[name](personId, box);
  }

  function personPickerField(label, name, selectedPersonId, disabledPersonId) {
    return personSearchField(label, name, selectedPersonId, disabledPersonId, '請選擇人員');
  }

  function textareaField(label, name, value) {
    return '' +
      '<div class="field">' +
        '<label>' + escapeHtml(label) + '</label>' +
        '<textarea name="' + escapeHtml(name) + '">' + escapeHtml(value || '') + '</textarea>' +
      '</div>';
  }

  function renderEmpty(message) {
    return '<div class="empty-card">' + escapeHtml(message) + '</div>';
  }

  function setFilter(filter) {
    state.filter = filter || '全部';
    renderHome();
  }

  function setWaterFilter(filter) {
    state.waterFilter = filter || '全部';
    renderWaterPage();
  }

  function setMapMode(mode) {
    state.mapMode = mode || '整合';
    state.mapSearchQuery = '';
    renderMapPage();
  }

  function getFilteredPeople() {
    var query = normalizeText(state.query);

    return state.people.filter(function(person) {
      var categories = splitCategories(person.categories);
      var matchFilter = state.filter === '全部' || categories.indexOf(state.filter) !== -1;
      var matchIdentity = !state.identityFilter || state.identityFilter === '全部' || person.identityType === state.identityFilter;
      var grade = String(person.abcGrade || '').trim().toUpperCase();
      var matchAbc = !state.abcFilter || state.abcFilter === '全部'
        ? true
        : (state.abcFilter === '未分級' ? !grade : grade === state.abcFilter);

      var searchTarget = [
        person.name,
        person.amwayId,
        getAmwayDisplay(person),
        person.phone,
        person.sponsorName,
        person.address,
        person.categories,
        grade ? (grade + '級 ' + grade + '名單') : ''
      ].map(normalizeText).join(' ');

      var matchQuery = !query || searchTarget.indexOf(query) !== -1;

      return matchFilter && matchIdentity && matchAbc && matchQuery;
    });
  }

  function getFilteredWaters() {
    return state.waters.filter(function(water) {
      if (state.waterFilter === '全部') return true;

      if ((state.options.waterProducts || []).indexOf(state.waterFilter) !== -1) {
        return water.productType === state.waterFilter;
      }

      var info = getComputedWaterInfo(water);
      return info.status === state.waterFilter;
    });
  }

  function getSummary() {
    return {
      total: state.people.length,
      // 兩個數字要用同一套標準。原本「直銷商」看身分欄位、
      // 「未加入」看安麗編號有沒有填，所以名單上明明有未加入的人，
      // 這裡卻顯示 0——因為那些人的編號欄不是空的。
      // 名單卡片顯示的也是身分，統一用身分才對得起來。
      distributor: state.people.filter(function(p) { return p.identityType === '直銷商'; }).length,
      unjoined: state.people.filter(function(p) { return p.identityType === '未加入'; }).length,
      water: state.waters.length
    };
  }

  function getWatersByOwner(ownerId) {
    return state.waters.filter(function(water) {
      return water.ownerId === ownerId;
    });
  }

  function createEmptyPerson() {
    return {
      personId: '',
      amwayId: '',
      name: '',
      phone: '',
      identityType: state.options.identityTypes[0] || '',
      status: state.options.personStatuses[0] || '',
      sponsorName: '',
      sponsorId: '',
      joinedDate: '',
      address: '',
      note: '',
      orgLevel: '',
      categories: '',
      abcGrade: ''
    };
  }

  function createEmptyWater(defaultOwnerId) {
    defaultOwnerId = defaultOwnerId || '';

    var owner = state.people.find(function(p) {
      return p.personId === defaultOwnerId;
    });

    return {
      waterId: '',
      ownerId: defaultOwnerId,
      ownerName: owner ? owner.name : '',
      productType: state.options.waterProducts[0] || 'eSpring',
      address: owner ? owner.address : '',
      lastReplaceDate: '',
      nextReplaceDate: '',
      status: '使用中',
      note: ''
    };
  }

  function buildMapUrl(address) {
    if (!address) return '';
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address);
  }

  function getAmwayDisplay(person) {
    var amwayId = String(person.amwayId || '').trim();

    if (!amwayId) return '未加入';

    return amwayId;
  }

  function getPersonOptionLabel(person) {
    return (person.name || '未命名') + '｜' + getAmwayDisplay(person);
  }

  function isJoinedPerson(person) {
    var amwayId = String(person.amwayId || '').trim();

    return Boolean(amwayId);
  }

  function splitCategories(value) {
    return String(value || '')
      .split(',')
      .map(function(item) {
        return item.trim();
      })
      .filter(Boolean);
  }

  // 活躍度改由手帳最後一筆自動推算，不再要求使用者手動維護「狀態」。
  // 手填的狀態半年後一定會過期，日期是事實、永遠正確。
  function getPersonLastContactDate(person) {
    var bundle = state.crmBundle;
    if (!bundle || !person || !person.personId) return '';

    var list = (bundle.followupsByPerson || {})[person.personId] || [];
    var latest = '';

    list.forEach(function(item) {
      var date = String(item.followupDate || '').trim();
      if (date && date > latest) latest = date;
    });

    return latest;
  }

  function getPersonActivityInfo(person) {
    if (!state.crmBundle) return null;

    var last = getPersonLastContactDate(person);
    if (!last) return { icon: '⚪', className: 'status-gray', label: '還沒聯絡過', days: null };

    var lastDate = parseDateText(last);
    if (!lastDate) return { icon: '⚪', className: 'status-gray', label: '還沒聯絡過', days: null };

    var days = Math.max(0, -getDaysUntil(lastDate));

    if (days <= 30) return { icon: '🟢', className: 'status-green', label: '最近聯絡', days: days };
    if (days <= 90) return { icon: '🟡', className: 'status-yellow', label: '一陣子沒聯絡', days: days };

    return { icon: '🔴', className: 'status-red', label: '很久沒聯絡', days: days };
  }

  function renderPersonActivity(person) {
    var info = getPersonActivityInfo(person);
    if (!info) return '';

    return '<span class="status-pill ' + info.className + '">' + info.icon + ' ' + escapeHtml(info.label) + '</span>';
  }

  function renderPersonActivityDetail(person) {
    var info = getPersonActivityInfo(person);
    if (!info) return '讀取中...';

    var last = getPersonLastContactDate(person);

    return '<span class="status-pill ' + info.className + '">' + info.icon + ' ' + escapeHtml(info.label) + '</span>' +
      (last ? '<span class="activity-sub">最後一筆手帳：' + escapeHtml(last) +
        (info.days !== null ? '（' + info.days + ' 天前）' : '') + '</span>' : '');
  }

  function renderPersonStatus(status) {
    var value = status || '未設定';
    var info = getPersonStatusInfo(value);

    return '<span class="status-pill ' + info.className + '">' + info.icon + ' ' + escapeHtml(value) + '</span>';
  }

  function renderComputedWaterStatus(water) {
    var info = getComputedWaterInfo(water);
    var statusInfo = getWaterStatusInfo(info.status);

    return '<span class="status-pill ' + statusInfo.className + '">' +
      statusInfo.icon +
      ' ' +
      escapeHtml(info.status) +
    '</span>';
  }

  var PERSON_STATUS_STYLES = {
    '經營中': { icon: '🟢', className: 'status-green' },
    '愛用者': { icon: '🔴', className: 'status-red' },
    '觀望中': { icon: '🟡', className: 'status-yellow' },
    '暫停': { icon: '⚪', className: 'status-gray' },
    '流失': { icon: '⚫', className: 'status-dark' }
  };

  var PERSON_STATUS_PALETTE = [
    { icon: '🔵', className: 'status-blue' },
    { icon: '🟣', className: 'status-purple' },
    { icon: '🟠', className: 'status-orange' },
    { icon: '🟢', className: 'status-green' },
    { icon: '🟡', className: 'status-yellow' }
  ];

  function getPersonStatusInfo(status) {
    if (PERSON_STATUS_STYLES[status]) return PERSON_STATUS_STYLES[status];
    if (!status || status === '未設定') return { icon: '⚪', className: 'status-gray' };

    // 自訂狀態沒有預設對應時，依名稱固定分配一個顏色，不要全部變灰。
    var text = String(status);
    var sum = 0;

    for (var i = 0; i < text.length; i += 1) {
      sum += text.charCodeAt(i);
    }

    return PERSON_STATUS_PALETTE[sum % PERSON_STATUS_PALETTE.length];
  }

  function getWaterStatusInfo(status) {
    if (status === '使用中') return { icon: '🟢', className: 'status-green' };
    if (status === '即將更換') return { icon: '🟠', className: 'status-yellow' };

    return { icon: '⚪', className: 'status-gray' };
  }

  function getComputedWaterInfo(water) {
    var lastDate = parseDateText(water.lastReplaceDate);

    if (!lastDate) {
      return {
        status: water.status || '使用中',
        nextDate: water.nextReplaceDate || '',
        daysLeft: null,
        timeText: ''
      };
    }

    var nextDateObj = addOneYear(lastDate);
    var nextDateText = formatDateText(nextDateObj);
    var daysLeft = getDaysUntil(nextDateObj);

    var status = '使用中';

    if (daysLeft <= 30) {
      status = '即將更換';
    }

    return {
      status: status,
      nextDate: nextDateText,
      daysLeft: daysLeft,
      timeText: formatRemainingTime(daysLeft)
    };
  }

  function formatRemainingTime(daysLeft) {
    if (daysLeft === null || daysLeft === undefined) return '';

    if (daysLeft < 0) {
      var overdueDays = Math.abs(daysLeft);

      if (overdueDays <= 30) {
        return '已超過 ' + overdueDays + ' 天';
      }

      return '已超過約 ' + formatMonthYearText(overdueDays);
    }

    if (daysLeft <= 30) {
      return '剩 ' + daysLeft + ' 天';
    }

    return '約 ' + formatMonthYearText(daysLeft);
  }

  function formatMonthYearText(days) {
    var months = Math.max(1, Math.round(days / 30));

    if (months < 12) {
      return months + ' 個月';
    }

    var years = Math.floor(months / 12);
    var restMonths = months % 12;

    if (restMonths === 0) {
      return years + ' 年';
    }

    return years + ' 年 ' + restMonths + ' 個月';
  }

  function parseDateText(value) {
    if (!value) return null;

    var text = String(value).trim();
    var parts = text.split('-');

    if (parts.length !== 3) return null;

    var year = Number(parts[0]);
    var month = Number(parts[1]);
    var day = Number(parts[2]);

    if (!year || !month || !day) return null;

    return new Date(year, month - 1, day);
  }

  function addOneYear(date) {
    return new Date(date.getFullYear() + 1, date.getMonth(), date.getDate());
  }

  function formatDateText(date) {
    var year = date.getFullYear();
    var month = String(date.getMonth() + 1).padStart(2, '0');
    var day = String(date.getDate()).padStart(2, '0');

    return year + '-' + month + '-' + day;
  }

  function getDaysUntil(targetDate) {
    var today = new Date();
    var todayOnly = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    var targetOnly = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());

    var diff = targetOnly.getTime() - todayOnly.getTime();

    return Math.ceil(diff / 86400000);
  }

  function normalizeText(value) {
    return String(value || '').trim().toLowerCase();
  }

  function getTodayText() {
    var today = new Date();
    return today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  }

  function getInitials(value) {
    var text = String(value || '').trim();
    if (!text) return '?';
    return text.slice(Math.max(0, text.length - 2));
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // 值會被放進 onclick="..." 這種 HTML 屬性裡的 JS 字串，
  // 所以除了 JS 逸出，還要做 HTML 逸出，否則一個雙引號就會把屬性打斷。
  function escapeJs(value) {
    return String(value || '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r?\n/g, '\\n')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function copyObject(obj) {
    var result = {};

    Object.keys(obj || {}).forEach(function(key) {
      result[key] = obj[key];
    });

    return result;
  }

  function setFormBusy(form, busy, busyText) {
    if (!form) return;
    form.dataset.busy = busy ? 'true' : 'false';
    form.inert = Boolean(busy);
    if (busy) saveFormDraft(form);

    Array.prototype.forEach.call(form.querySelectorAll('button'), function(button) {
      if (button.type === 'submit') {
        setButtonBusy(button, busy, busyText);
        return;
      }

      // 圖示按鈕（＋）或小按鈕（清除草稿）塞不下「處理中...」，
      // 文字會一個字一行溢出按鈕外，所以只停用、不改文字。
      button.disabled = Boolean(busy);
    });
  }

  function setButtonBusy(button, busy, busyText) {
    if (!button) return;

    if (busy) {
      if (!button.dataset.originalText) {
        button.dataset.originalText = button.textContent;
      }
      button.disabled = true;
      button.textContent = busyText || '處理中...';
      return;
    }

    button.disabled = false;
    if (button.dataset.originalText) {
      button.textContent = button.dataset.originalText;
      delete button.dataset.originalText;
    }
  }

  // 自訂對話框：瀏覽器原生 confirm/alert 會被強制標上 googleusercontent 的網域，很醜。
  // 這裡全部改用自己畫的視窗，標題固定「緯宸安麗日記」。
  function showAppDialog(options) {
    closeAppDialog();

    var opts = options || {};
    var layer = document.createElement('div');

    layer.id = 'appDialogLayer';
    layer.className = 'app-dialog-layer';
    layer.innerHTML =
      '<div class="app-dialog-backdrop"></div>' +
      '<section class="app-dialog" role="alertdialog" aria-modal="true" aria-label="緯宸安麗日記">' +
        '<div class="app-dialog-title">緯宸安麗日記</div>' +
        '<div class="app-dialog-message">' + escapeHtml(opts.message || '') + '</div>' +
        '<div class="app-dialog-actions">' +
          (opts.cancel ? '<button type="button" class="btn secondary" id="appDialogCancel">取消</button>' : '') +
          '<button type="button" class="btn ' + (opts.danger ? 'danger' : 'primary') + '" id="appDialogConfirm">' +
            escapeHtml(opts.confirmText || '確定') +
          '</button>' +
        '</div>' +
      '</section>';

    document.body.appendChild(layer);

    var confirmButton = document.getElementById('appDialogConfirm');
    var cancelButton = document.getElementById('appDialogCancel');
    var backdrop = layer.querySelector('.app-dialog-backdrop');

    function dismiss() {
      closeAppDialog();
      if (typeof opts.onCancel === 'function') opts.onCancel();
    }

    if (confirmButton) {
      confirmButton.onclick = function() {
        closeAppDialog();
        if (typeof opts.onConfirm === 'function') opts.onConfirm();
      };
      window.setTimeout(function() { confirmButton.focus(); }, 30);
    }

    if (cancelButton) cancelButton.onclick = dismiss;
    if (backdrop) backdrop.onclick = dismiss;
  }

  function closeAppDialog() {
    var layer = document.getElementById('appDialogLayer');
    if (layer) layer.remove();
  }

  function showConfirm(message, onConfirm, options) {
    options = options || {};

    showAppDialog({
      message: message,
      cancel: true,
      danger: options.danger,
      confirmText: options.confirmText,
      onConfirm: onConfirm
    });
  }

  function showAlert(message, onClose) {
    showAppDialog({ message: message, cancel: false, onConfirm: onClose });
  }

  // 從一串選項挑一個。沿用同一個視窗外框，把訊息區換成一排按鈕。
  function showChoiceDialog(message, options, onPick) {
    // 選項本身就是動作，底下只留一顆「取消」。
    showAppDialog({ message: message, cancel: false, confirmText: '取消', onConfirm: null });

    var dialog = document.querySelector('#appDialogLayer .app-dialog');
    var actions = document.querySelector('#appDialogLayer .app-dialog-actions');
    if (!dialog || !actions) return;

    var list = document.createElement('div');
    list.className = 'app-dialog-choices';

    (options || []).forEach(function(option) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = option;
      button.onclick = function() {
        closeAppDialog();
        if (typeof onPick === 'function') onPick(option);
      };
      list.appendChild(button);
    });

    dialog.insertBefore(list, actions);

    // 上面那排就是選項，下面只留「取消」。
    var confirmButton = document.getElementById('appDialogConfirm');
    if (confirmButton) {
      confirmButton.className = 'btn secondary';
      confirmButton.onclick = closeAppDialog;
    }
  }

  // 表單改到一半就離開會整個不見，先問一下。
  function markFormDirty(event) {
    var target = event && event.target;
    if (!target || !target.closest) return;
    if (target.closest('.form-card')) state.formDirty = true;
  }

  document.addEventListener('input', markFormDirty);
  document.addEventListener('change', markFormDirty);
  document.addEventListener('click', function(event) {
    if (!state.formDirty || !document.querySelector('#app form.form-card')) return;
    var target=event.target.closest('button[onclick],a[onclick]');
    if (!target || target.closest('#appDialogLayer,#inlineDialog')) return;
    var action=target.getAttribute('onclick') || '';
    if (!/^\s*(renderHome|renderMapPage|renderWaterPage|renderHandbookPage|renderLongCustomerPage|renderReminderPage|renderPersonDetail|renderSettingsPage)\(/.test(action)) return;
    var form = document.querySelector('#app form.form-card');
    if (form && saveFormDraft(form)) { state.formDirty = false; return; }
    event.preventDefault();event.stopImmediatePropagation();
    showConfirm('尚未儲存，要離開這份表單嗎？', function() {state.formDirty=false;target.click();});
  },true);

  function leaveForm(name, arg) {
    var go = function() {
      state.formDirty = false;
      var current = viewStack[viewStack.length - 1];
      if (current && fullFormViews.indexOf(current.name) >= 0) return returnFromForm(name, arg === undefined ? [] : [arg]);
      var fn = window[name];
      if (typeof fn === 'function') {
        if (arg === undefined) fn();
        else fn(arg);
      }
    };

    saveVisibleDrafts();
    var form = document.querySelector('#app form');
    if (!state.formDirty || (form && saveFormDraft(form))) return go();

    showConfirm('這一頁還有沒儲存的修改，確定要離開嗎？', go, {
      danger: true,
      confirmText: '離開不儲存'
    });
  }

  var toastTimer = null;

  function showToast(message, type) {
    var oldToast = document.querySelector('.toast');

    if (oldToast) oldToast.remove();

    var toast = document.createElement('div');
    toast.className = 'toast' + (type ? ' toast-' + type : '');
    toast.textContent = message;

    document.body.appendChild(toast);

    clearTimeout(toastTimer);

    // 錯誤留久一點，才來得及看完。
    toastTimer = setTimeout(function() {
      toast.remove();
    }, type === 'error' ? 3200 : 1800);
  }

  function showErrorToast(message) {
    showToast(message, 'error');
  }
  var reminderCard = null;
  var reminderEditing = false;
  var reminderSavedDates = [];
  var reminderMonthCache = {};
  var reminderHasDraft = false;
  var reminderBusy = false;
  var reminderLoadToken = 0;
  var reminderDraftTimer = null;
  var reminderAnimateNextDraw = false;
  function reminderKey(date) { return 'amway-reminder-v1:' + date; }
  function reminderDraft() {
    if (!reminderCard || !reminderEditing) return;
    reminderHasDraft = true;
    try { localStorage.setItem(reminderKey(reminderCard.date), JSON.stringify(reminderCard));
      var el=document.getElementById('reminderSaveState');if(el)el.textContent='草稿已存於此瀏覽器';
    } catch(e) {var el=document.getElementById('reminderSaveState');if(el)el.textContent='瀏覽器無法保存草稿，請按儲存';}
  }
  function reminderRocDate(date) {
    var d=new Date(date+'T12:00:00+08:00');return (d.getFullYear()-1911)+'.'+String(d.getMonth()+1).padStart(2,'0')+'.'+String(d.getDate()).padStart(2,'0')+'（'+['日','一','二','三','四','五','六'][d.getDay()]+'）';
  }
  function cacheReminderMonth(date,result) {
    reminderSavedDates=result.dates||reminderSavedDates;
    reminderMonthCache[date.slice(0,7)]={cards:result.monthCards||{},priorCard:result.priorCard||null};
  }
  function reminderCardFromCache(date) {
    var month=reminderMonthCache[date.slice(0,7)];
    if(!month)return null;
    if(month.cards[date])return JSON.parse(JSON.stringify(month.cards[date]));
    var previousDate=formatDateText(new Date(new Date(date+'T12:00:00+08:00').getTime()-86400000));
    var previous=month.cards[previousDate] || (month.priorCard && month.priorCard.date===previousDate ? month.priorCard : null);
    var earlier=Object.keys(month.cards).filter(function(key){return key<date;}).sort().pop();
    var latest=earlier ? month.cards[earlier] : month.priorCard;
    return {date:date,gratitude:'',completed:'',goals:latest ? latest.goals||'' : '',today:previous ? (previous.tasks||[]).map(function(t){return {id:t.id,text:t.text,time:t.time||'',done:false,tentative:!!t.tentative};}) : [],tasks:[],updatedAt:''};
  }
  function selectReminderDate(date) {
    var cached=reminderCardFromCache(date);
    if(!cached){loadReminderMonth(date);return;}
    reminderLoadToken+=1;
    reminderCard=cached;
    reminderHasDraft=false;
    try {var draft=JSON.parse(localStorage.getItem(reminderKey(date))||'null');if(draft && draft.updatedAt===reminderCard.updatedAt){reminderCard=draft;reminderHasDraft=true;}}catch(e){}
    drawReminderCard();
  }
  function loadReminderMonth(date) {
    if(reminderMonthCache[date.slice(0,7)]){selectReminderDate(date);return;}
    var calendar=document.querySelector('.reminder-calendar');
    if(calendar)calendar.classList.add('loading');
    var token=++reminderLoadToken;
    serverRun(false).withSuccessHandler(function(result){
      if(token!==reminderLoadToken)return;
      cacheReminderMonth(date,result);
      selectReminderDate(date);
    }).withFailureHandler(function(error){
      if(calendar)calendar.classList.remove('loading');
      showToast('月份讀取失敗，請再試一次','error');
    }).getReminderCardForWeb(date);
  }
  function renderReminderPage(date) {
    date=date||formatDateText(new Date());
    if(reminderBusy){showToast('正在儲存，請稍候');return;}
    reminderAnimateNextDraw = !document.querySelector('.reminder-shell');
    reminderDraft();
    reminderEditing = false;
    recordView('renderReminderPage',[date]);
    if(reminderMonthCache[date.slice(0,7)]){selectReminderDate(date);return;}
    var token=++reminderLoadToken;
    document.getElementById('app').innerHTML='<main class="app-shell reminder-shell">'+renderTopBar('留一點時間，記下今天的美好')+'<div class="reminder-opening" role="status" aria-live="polite"><div class="reminder-opening-book" aria-hidden="true"><span class="reminder-opening-back"></span><span class="reminder-opening-paper"></span><span class="reminder-opening-cover"><small>緯宸安麗日記</small><b>叮嚀卡</b><em>每天留下一頁給自己</em></span></div><strong>正在翻開叮嚀卡…</strong></div>'+renderBottomNav('reminder')+'</main>';
    serverRun(false).withSuccessHandler(function(result){
      if(token!==reminderLoadToken || !document.querySelector('.reminder-shell'))return;
      cacheReminderMonth(date,result);
      selectReminderDate(date);
    }).withFailureHandler(function(error){if(token!==reminderLoadToken)return;document.querySelector('.reminder-shell').innerHTML=renderTopBar('叮嚀卡')+'<div class="error-card">'+escapeHtml(error.message||error)+'</div><button class="btn secondary" onclick="renderReminderPage(\''+date+'\')">重試</button>'+renderBottomNav('reminder');}).getReminderCardForWeb(date);
  }
  function reminderTextArea(key,label,placeholder) {
    return '<label class="reminder-label" for="reminder-'+key+'">'+label+'</label><textarea id="reminder-'+key+'" data-reminder-field="'+key+'" placeholder="'+placeholder+'" rows="4">'+escapeHtml(reminderCard[key]||'')+'</textarea>';
  }
  function reminderCalendarHtml(date) {
    var selected=new Date(date+'T12:00:00+08:00');
    var year=selected.getFullYear(),month=selected.getMonth();
    var first=new Date(year,month,1),last=new Date(year,month+1,0);
    var cells=[],i;
    for(i=0;i<first.getDay();i++)cells.push('<span class="reminder-day empty"></span>');
    for(i=1;i<=last.getDate();i++){
      var value=year+'-'+String(month+1).padStart(2,'0')+'-'+String(i).padStart(2,'0');
      var has=reminderSavedDates.indexOf(value)!==-1;
      cells.push('<button class="reminder-day'+(value===date?' selected':'')+(has?' has-card':'')+'" onclick="selectReminderDate(\''+value+'\')"><span>'+i+'</span>'+(has?'<i></i>':'')+'</button>');
    }
    var previous=formatDateText(new Date(year,month-1,1));
    var next=formatDateText(new Date(year,month+1,1));
    return '<section class="reminder-calendar"><div class="reminder-calendar-head"><button onclick="loadReminderMonth(\''+previous+'\')" aria-label="上個月">‹</button><strong>'+year+' 年 '+(month+1)+' 月</strong><button onclick="loadReminderMonth(\''+next+'\')" aria-label="下個月">›</button></div><div class="reminder-week"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div><div class="reminder-days">'+cells.join('')+'</div></section>';
  }
  function reminderHasContent() {
    var c=reminderCard||{};
    return Boolean(c.updatedAt || c.gratitude || c.completed || c.goals || (c.today||[]).length || (c.tasks||[]).length || reminderHasDraft);
  }
  function reminderCleanDisplayLine(value) {
    var text=String(value||'').trim();
    for(var i=0;i<3;i++)text=text.replace(/^(?:✅|🔺|✓)\s*/,'').replace(/^\d+\s*[.、．)）]+\s*/,'');
    return text.trim();
  }
  function reminderTextLines(value) {
    return String(value||'').split('\n').map(reminderCleanDisplayLine).filter(Boolean);
  }
  // 舊卡片只有 done 沒有 status，讀的時候補上，才不會整批變成「還沒交代」。
  function reminderStatusOf(t) {
    if(!t)return '';
    if(t.status==='done'||t.status==='undone')return t.status;
    return t.done?'done':'';
  }
  function reminderTodayLine(t) {
    var note=String(t.note||'').trim();
    return (t.time?t.time+' ':'')+t.text+(note?'（'+note+'）':'');
  }
  function reminderResultSection(kind,icon,title,items,numbered) {
    var body=items.length
      ? items.map(function(item,index){return '<div class="reminder-result-line">'+(numbered?'<b>'+String(index+1).padStart(2,'0')+'</b>':'<i>◆</i>')+'<span>'+escapeHtml(item)+'</span></div>';}).join('')
      : '<div class="reminder-result-none">尚未填寫</div>';
    return '<section class="reminder-result-block '+kind+'"><div class="reminder-result-title"><span>'+icon+'</span><h3>'+title+'</h3></div><div class="reminder-result-list">'+body+'</div></section>';
  }
  function reminderResultData() {
    var c=reminderCard||{};
    // 完成與未完成都要看得到，備註跟著各自的項目走。
    var todayItems=c.today||[];
    var completed=todayItems.filter(function(t){return reminderStatusOf(t)==='done';}).map(reminderTodayLine).concat(reminderTextLines(c.completed)).map(reminderCleanDisplayLine).filter(Boolean);
    var unfinished=todayItems.filter(function(t){return reminderStatusOf(t)==='undone';}).map(reminderTodayLine).map(reminderCleanDisplayLine).filter(Boolean);
    var tasks=(c.tasks||[]).map(function(t){return (t.tentative?'有可能 ':'')+(t.time?t.time+' ':'')+reminderCleanDisplayLine(t.text);}).filter(Boolean);
    return {gratitude:reminderTextLines(c.gratitude),completed:completed,unfinished:unfinished,tasks:tasks,goals:reminderTextLines(c.goals)};
  }
  function drawReminderCard() {
    var c=reminderCard;
    reminderEditing=false;
    var animateOpening=reminderAnimateNextDraw;
    reminderAnimateNextDraw=false;
    var data=reminderResultData();
    var result=reminderHasContent()
      ? '<section class="reminder-result"><div class="reminder-result-head"><div><small>DAILY REMINDER</small><strong>'+reminderRocDate(c.date)+'</strong><span>叮嚀卡</span></div><em>'+(reminderHasDraft?'草稿':'已儲存')+'</em></div><div class="reminder-result-grid">'+
          reminderResultSection('gratitude','♡','我對今天充滿感恩',data.gratitude,false)+
          reminderResultSection('completed','✓','今天我完成了',data.completed,true)+
          (data.unfinished.length?reminderResultSection('unfinished','✕','今天沒完成的',data.unfinished,true):'')+
          reminderResultSection('tomorrow','→','明天一定要做的事',data.tasks,true)+
          reminderResultSection('goals','☆','每天提醒自己的目標',data.goals,true)+
        '</div></section>'
      : '<section class="reminder-empty"><strong>'+reminderRocDate(c.date)+'</strong><p>這一天還沒有叮嚀卡。</p></section>';
    document.getElementById('app').innerHTML='<main class="app-shell reminder-shell">'+renderTopBar('每天留下簡短的一頁')+
      '<div class="reminder-book-stage'+(animateOpening?' is-opening':'')+'">'+reminderCalendarHtml(c.date)+result+
      '<div class="reminder-result-actions"><button class="btn secondary" onclick="copyReminderCard()"'+(reminderHasContent()?'':' disabled')+'>複製文字</button><button class="btn primary" onclick="openReminderEditor()">'+(reminderHasContent()?'編輯叮嚀卡':'新增叮嚀卡')+'</button></div>'+
      (animateOpening?'<span class="reminder-turning-page" aria-hidden="true"><small>緯宸安麗日記</small><b>叮嚀卡</b><em>每天留下一頁給自己</em></span>':'')+'</div>'+renderBottomNav('reminder')+'</main>';
  }
  function openReminderEditor(){reminderEditing=true;drawReminderEditor();}
  function closeReminderEditor(){reminderEditing=false;drawReminderCard();}
  function drawReminderEditor() {
    var c=reminderCard;
    document.getElementById('app').innerHTML='<main class="app-shell reminder-shell">'+renderTopBar('把日子過成自己喜歡的模樣')+
      '<section class="reminder-hero"><div class="reminder-eyebrow">MY DAILY NOTE · 每日一頁</div><div class="reminder-title-row"><h2>今日叮嚀<span>給努力生活的自己</span></h2><span class="reminder-sun" aria-hidden="true">☀</span></div><div class="reminder-date-row"><strong>'+reminderRocDate(c.date)+'</strong><input aria-label="選擇叮嚀卡日期" type="date" value="'+c.date+'" onchange="renderReminderPage(this.value)"></div></section>'+
      '<button type="button" class="btn secondary mini" onclick="closeReminderEditor()">返回結果</button>' +
      '<div id="reminderEditor"><section class="reminder-section gratitude"><div class="reminder-section-head"><span class="reminder-number">01</span><h3>今天，值得感恩的事</h3></div>'+reminderTextArea('gratitude','記住那些微小而美好的時刻','今天有什麼人、什麼事，讓你心裡暖暖的？')+'</section>'+
      '<section class="reminder-section"><div class="reminder-section-head"><span class="reminder-number">02</span><h3>我今天完成了</h3></div><p class="reminder-help">昨日計畫會帶到這裡，完成後打個勾。</p><div class="reminder-today">'+(c.today||[]).map(function(t,i){var st=reminderStatusOf(t);return '<div class="reminder-today-item'+(st?' is-'+st:'')+'"><div class="reminder-today-text"><b>'+escapeHtml(t.time||'彈性安排')+'</b>'+escapeHtml((t.tentative?'待確認 · ':'')+t.text)+'</div><div class="reminder-status-row"><label class="reminder-radio done"><input type="radio" name="today-'+i+'" data-today-status="'+i+'" value="done" '+(st==='done'?'checked':'')+'>完成</label><label class="reminder-radio undone"><input type="radio" name="today-'+i+'" data-today-status="'+i+'" value="undone" '+(st==='undone'?'checked':'')+'>未完成</label></div><input class="reminder-note" aria-label="備註" data-today-note="'+i+'" value="'+escapeHtml(t.note||'')+'" placeholder="想備註什麼？沒完成的原因、進行到哪裡…"></div>';}).join('')+'</div>'+reminderTextArea('completed','還完成了哪些事？','記下今天的進步，一件也很值得。')+'</section>'+
      '<section class="reminder-section"><div class="reminder-section-head"><span class="reminder-number">03</span><h3>明天，我一定要做</h3></div><p class="reminder-help">儲存時會自動同步到 Google 日曆（有填時間 1 小時、未設時間為全天）。</p><div class="reminder-plans">'+(c.tasks||[]).map(renderReminderTask).join('')+'</div><button type="button" class="reminder-add" onclick="addReminderTask()">＋ 加一件明日計畫</button></section>'+
      '<section class="reminder-section reminder-goals"><div class="reminder-section-head"><span class="reminder-number">04</span><h3>每天醒來，記得我的目標</h3></div>'+reminderTextArea('goals','讓每一天，都朝想去的方向靠近','一行一個目標，新的一天會自動帶入。')+'</section></div>'+
      '<div class="reminder-footer"><span id="reminderSaveState">'+(c.updatedAt?'已載入 · 編輯後請儲存':'寫下今天的第一筆紀錄')+'</span><div><button class="btn secondary" onclick="copyReminderCard()">複製文字</button><button id="reminderSaveButton" class="btn primary" onclick="saveReminderCard()">儲存叮嚀卡</button></div></div><div id="reminderWarnings" role="status"></div>'+renderBottomNav('reminder')+'</main>';
  }
  function renderReminderTask(t,i,all) {
    var total=(all||[]).length||1;
    return '<div class="reminder-plan"><div class="reminder-plan-top"><span class="reminder-plan-label">PLAN '+String(i+1).padStart(2,'0')+(t.calendarEventId?'<span class="reminder-cal-badge">📅 已同步</span>':'')+'</span><div class="reminder-plan-tools"><button type="button" aria-label="往上移" class="reminder-move" onclick="moveReminderTask('+i+',-1)"'+(i===0?' disabled':'')+'>↑</button><button type="button" aria-label="往下移" class="reminder-move" onclick="moveReminderTask('+i+',1)"'+(i===total-1?' disabled':'')+'>↓</button><button type="button" aria-label="移除計畫" class="reminder-remove" onclick="removeReminderTask('+i+')">移除</button></div></div><input aria-label="計畫內容" data-task-index="'+i+'" data-task-field="text" value="'+escapeHtml(t.text||'')+'" placeholder="明天想完成什麼？"><div class="reminder-plan-options"><label>時間（可不填）<input type="hidden" data-task-index="'+i+'" data-task-field="time" value="'+escapeHtml(t.time||'')+'"><button type="button" class="time-button'+(t.time?' has-value':'')+'" aria-label="選擇開始時間" onclick="openClockPicker(this)">'+escapeHtml(t.time||'未設定')+'<span class="time-button-icon" aria-hidden="true">🕐</span></button></label><label class="reminder-tentative"><input type="checkbox" data-task-index="'+i+'" data-task-field="tentative" '+(t.tentative?'checked':'')+'>待確認</label></div></div>';
  }
  document.addEventListener('input',function(event){
    var el=event.target;if(!reminderCard || !el.closest('#reminderEditor') || reminderBusy)return;
    var field=el.getAttribute('data-reminder-field');
    if(field)reminderCard[field]=el.value;
    var i=el.getAttribute('data-task-index');if(i!==null){var key=el.getAttribute('data-task-field');reminderCard.tasks[Number(i)][key]=el.type==='checkbox'?el.checked:el.value;}
    var today=el.getAttribute('data-today-index');if(today!==null)reminderCard.today[Number(today)].done=el.checked;
    var todayStatus=el.getAttribute('data-today-status');
    if(todayStatus!==null&&el.checked){
      var item=reminderCard.today[Number(todayStatus)];
      item.status=el.value;
      item.done=el.value==='done';   // done 同步，其他讀取的地方才不會壞
    }
    var todayNote=el.getAttribute('data-today-note');if(todayNote!==null)reminderCard.today[Number(todayNote)].note=el.value;
    reminderDraft();
  });
  /*************************************************
   * 時鐘盤面（24 小時制）
   *
   * <input type="time"> 顯示 12 還是 24 小時制是瀏覽器語系決定的，
   * 網頁沒有屬性可以指定，所以自己做一個。
   *************************************************/

  var clockTarget = null;     // 正在編輯哪一個隱藏欄位
  var clockHour = 9;
  var clockMinute = 0;
  var clockMode = 'hour';     // hour | minute

  function openClockPicker(button) {
    var label = button.closest('label');
    clockTarget = label && label.querySelector('input[type="hidden"]');
    if (!clockTarget) return;

    var parts = String(clockTarget.value || '').split(':');
    clockHour = Math.min(23, Math.max(0, Number(parts[0]) || 9));
    clockMinute = Math.min(59, Math.max(0, Number(parts[1]) || 0));
    clockMode = 'hour';

    var layer = document.createElement('div');
    layer.id = 'clockLayer';
    layer.className = 'clock-layer';
    layer.innerHTML =
      '<div class="clock-backdrop" onclick="closeClockPicker()"></div>' +
      '<section class="clock-dialog" role="dialog" aria-modal="true" aria-label="選擇時間">' +
        '<div class="clock-readout">' +
          '<button type="button" class="clock-part" data-part="hour" onclick="setClockMode(\'hour\')"></button>' +
          '<span class="clock-colon">:</span>' +
          '<button type="button" class="clock-part" data-part="minute" onclick="setClockMode(\'minute\')"></button>' +
        '</div>' +
        '<div class="clock-hint"></div>' +
        '<div class="clock-dial" id="clockDial"></div>' +
        '<div class="clock-actions">' +
          '<button type="button" class="btn secondary" onclick="clearClockPicker()">清除</button>' +
          '<button type="button" class="btn secondary" onclick="closeClockPicker()">取消</button>' +
          '<button type="button" class="btn primary" onclick="applyClockPicker()">確定</button>' +
        '</div>' +
      '</section>';
    document.body.appendChild(layer);
    drawClock();

    layer.addEventListener('keydown', function(event) {
      if (event.key === 'Escape') { event.preventDefault(); closeClockPicker(); }
    });
  }

  function setClockMode(mode) {
    clockMode = mode;
    drawClock();
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function drawClock() {
    var layer = document.getElementById('clockLayer');
    if (!layer) return;

    layer.querySelector('[data-part="hour"]').textContent = pad2(clockHour);
    layer.querySelector('[data-part="minute"]').textContent = pad2(clockMinute);
    layer.querySelector('[data-part="hour"]').classList.toggle('is-on', clockMode === 'hour');
    layer.querySelector('[data-part="minute"]').classList.toggle('is-on', clockMode === 'minute');
    layer.querySelector('.clock-hint').textContent =
      clockMode === 'hour' ? '選小時（外圈白天、內圈晚上）' : '選分鐘';

    var dial = document.getElementById('clockDial');
    dial.innerHTML = clockMode === 'hour' ? clockHourMarks() : clockMinuteMarks();
  }

  // 盤面半徑。外圈放 1-12，內圈放 13-23 與 00——
  // 24 個數字擠在同一圈的話，手指點不準。
  var CLOCK_SIZE = 248;
  var CLOCK_OUTER = 98;
  var CLOCK_INNER = 62;

  function clockMark(value, label, radius, angleIndex, total, selected, extraClass) {
    var angle = (angleIndex / total) * 2 * Math.PI - Math.PI / 2;
    var x = CLOCK_SIZE / 2 + radius * Math.cos(angle);
    var y = CLOCK_SIZE / 2 + radius * Math.sin(angle);
    return '<button type="button" class="clock-mark' + (extraClass ? ' ' + extraClass : '') +
        (selected ? ' is-on' : '') + '"' +
        ' style="left:' + x.toFixed(1) + 'px;top:' + y.toFixed(1) + 'px"' +
        ' onclick="pickClock(' + value + ')">' + label + '</button>';
  }

  function clockHourMarks() {
    var html = '';
    // 外圈 1-12（12 放在正上方）
    for (var h = 1; h <= 12; h += 1) {
      html += clockMark(h === 12 ? 12 : h, pad2(h), CLOCK_OUTER, h % 12, 12,
                        clockHour === (h === 12 ? 12 : h), '');
    }
    // 內圈 13-23 與 00（00 放在正上方）
    for (var k = 13; k <= 24; k += 1) {
      var value = k === 24 ? 0 : k;
      html += clockMark(value, pad2(value), CLOCK_INNER, k % 12, 12,
                        clockHour === value, 'is-inner');
    }
    return html;
  }

  function clockMinuteMarks() {
    var html = '';
    for (var m = 0; m < 60; m += 5) {
      html += clockMark(m, pad2(m), CLOCK_OUTER, m / 5, 12, clockMinute === m, '');
    }
    return html;
  }

  function pickClock(value) {
    if (clockMode === 'hour') {
      clockHour = value;
      // 選完小時自動跳到分鐘，少按一次。
      clockMode = 'minute';
    } else {
      clockMinute = value;
    }
    drawClock();
  }

  function applyClockPicker() {
    if (clockTarget) writeClockValue(pad2(clockHour) + ':' + pad2(clockMinute));
    closeClockPicker();
  }

  function clearClockPicker() {
    if (clockTarget) writeClockValue('');
    closeClockPicker();
  }

  // 隱藏欄位改值不會自己觸發事件，要手動派發，
  // 叮嚀卡那個委派監聽才收得到。
  function writeClockValue(value) {
    clockTarget.value = value;
    clockTarget.dispatchEvent(new Event('input', { bubbles: true }));

    var button = clockTarget.parentNode.querySelector('.time-button');
    if (button) {
      button.classList.toggle('has-value', Boolean(value));
      button.innerHTML = escapeHtml(value || '未設定') +
        '<span class="time-button-icon" aria-hidden="true">🕐</span>';
    }
  }

  function closeClockPicker() {
    var layer = document.getElementById('clockLayer');
    if (layer) layer.remove();
    clockTarget = null;
  }

  function addReminderTask(){if(reminderBusy)return;reminderCard.tasks.push({id:'t'+Date.now().toString(36)+Math.random().toString(36).slice(2,8),text:'',time:'',tentative:false});reminderDraft();drawReminderEditor();var inputs=document.querySelectorAll('[data-task-field="text"]');if(inputs.length)inputs[inputs.length-1].focus();}
  function removeReminderTask(i){
    if(reminderBusy)return;var t=reminderCard.tasks[i];
    reminderCard.tasks.splice(i,1);reminderDraft();drawReminderEditor();
  }
  // 往上或往下搬一格。整段會重畫，所以只要動陣列就好。
  function moveReminderTask(i,delta){
    if(reminderBusy)return;
    var list=reminderCard.tasks||[];
    var to=i+delta;
    if(to<0||to>=list.length)return;
    list.splice(to,0,list.splice(i,1)[0]);
    reminderDraft();drawReminderEditor();
  }
  function saveReminderCard(){
    if(reminderBusy)return;
    if(reminderCard.tasks.some(function(t){return !String(t.text||'').trim();})){showToast('請填寫計畫內容，或移除空白計畫');return;}
    reminderBusy=true;
    document.querySelectorAll('#reminderEditor input,#reminderEditor textarea,#reminderEditor button,.reminder-date-row input').forEach(function(el){el.disabled=true;});
    setButtonBusy(document.getElementById('reminderSaveButton'),true,'儲存中…');
    var date=reminderCard.date;
    serverRun(false).withSuccessHandler(function(result){
      reminderBusy=false;reminderCard=result.card;reminderEditing=false;reminderHasDraft=false;
      if(reminderSavedDates.indexOf(date)===-1)reminderSavedDates.push(date);
      if(reminderMonthCache[date.slice(0,7)])reminderMonthCache[date.slice(0,7)].cards[date]=JSON.parse(JSON.stringify(result.card));
      var ymParts=date.slice(0,7).split('-');
      var nextMonthDate=new Date(Number(ymParts[0]),Number(ymParts[1]),1);
      var nextMonth=nextMonthDate.getFullYear()+'-'+String(nextMonthDate.getMonth()+1).padStart(2,'0');
      if(reminderMonthCache[nextMonth]&&(!reminderMonthCache[nextMonth].priorCard||reminderMonthCache[nextMonth].priorCard.date<=date)){
        reminderMonthCache[nextMonth].priorCard=JSON.parse(JSON.stringify(result.card));
      }
      try{localStorage.removeItem(reminderKey(date));}catch(e){}
      if(document.querySelector('.reminder-shell'))drawReminderCard();
      var sync = result && result.calendarSync;
      if (sync && sync.warnings && sync.warnings.length) {
        showAlert('叮嚀卡已儲存，但部分日曆同步異常：\n' + sync.warnings.join('\n'));
      } else if (sync && (sync.created || sync.updated || sync.deleted)) {
        showToast('叮嚀卡已儲存並同步 Google 日曆');
      } else {
        showToast('叮嚀卡已儲存');
      }
    }).withFailureHandler(function(error){reminderBusy=false;if(document.querySelector('.reminder-shell'))drawReminderEditor();reminderDraft();showAlert(error.message||String(error));}).saveReminderCardForWeb(reminderCard);
  }
  function reminderPlainText(){
    var c=reminderCard,data=reminderResultData();
    return reminderRocDate(c.date)+' 叮嚀卡\n\n✏️我對今天充滿感恩：\n'+data.gratitude.map(function(line){return '🔺'+line;}).join('\n')+'\n\n✏️今天我完成了：\n'+data.completed.map(function(line,i){return '✅'+(i+1)+'.）'+line;}).join('\n')+(data.unfinished.length?'\n\n✏️今天沒完成的：\n'+data.unfinished.map(function(line,i){return '❌'+(i+1)+'.）'+line;}).join('\n'):'')+'\n\n✏️我明天一定要做的事：\n'+data.tasks.map(function(line,i){return (i+1)+'.）'+line;}).join('\n')+'\n\n✏️每天早上起床的時候，就提醒自己，我的目標是：\n'+data.goals.map(function(line,i){return (i+1)+'.'+line;}).join('\n');
  }
  function copyReminderCard(){
    var text=reminderPlainText();
    var fallback=function(){var box=document.createElement('textarea');box.value=text;document.body.appendChild(box);box.select();var ok=document.execCommand('copy');box.remove();if(ok)showToast('已複製，可以貼到 LINE');else showAlert(text);};
    if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).then(function(){showToast('已複製，可以貼到 LINE');}).catch(fallback);else fallback();
  }
