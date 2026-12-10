/* reebooks web app: window.BK, the one place the interface talks to the server.
 *
 *   BK.start()        GET /api/auth/me, then the live stream. Resolves 'signin' | 'owner' | 'ready'.
 *   selectors         synchronous, over the state the server last sent (bank accounts, buckets, chart, rules...).
 *   BK.act()          POST /api/actions as one undo step. Nothing is applied here first: the server's answer and its
 *                     events are the only truth, so the interface never shows a value the server has not confirmed.
 *   BK.on(fn)         fn(evt), evt.type: 'change' | 'transactions' | 'connection' | 'session'.
 *
 * Every state load comes from a { type: 'resync' } event: the stream sends one first on every (re)connect.
 */
(function () {
  'use strict';

  var BK = (window.BK = {});
  var ACCOUNT_KEY = 'reebooks:account';   // which bank account this device shows: per device, never on the server
  var LABEL_MAX = 120;                    // what the server accepts as an undo label

  // Browser storage is not always there (private windows block it, and reading it then throws). Probe once; without it
  // the preferences live in memory for the session.
  var store = (function () {
    var memory = {};
    var persistent;
    try {
      localStorage.setItem('reebooks:probe', '1');
      localStorage.removeItem('reebooks:probe');
      persistent = true;
    } catch (blocked) {
      persistent = false;
    }
    return {
      get: function (key) { return persistent ? localStorage.getItem(key) : (key in memory ? memory[key] : null); },
      set: function (key, value) { if (persistent) localStorage.setItem(key, String(value)); else memory[key] = String(value); },
      remove: function (key) { if (persistent) localStorage.removeItem(key); else delete memory[key]; }
    };
  })();
  BK.store = store;

  BK.esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  // ───────────────────────── talking to the server ─────────────────────────

  /** A request the server refused (status >= 400), or that never reached it (status 0). message is for people. */
  function ApiError(status, message, body) {
    var err = new Error(message);
    err.name = 'ApiError';
    err.status = status;
    err.body = body;
    return err;
  }

  /** The JSON of an answer. A body that is not JSON is the server's bug, and says so. */
  function readJson(text, status, what) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (bad) {
      throw ApiError(status, 'The server answered ' + what + ' with something that is not JSON (status ' + status + ').', null);
    }
  }

  /**
   * One request to the server. Resolves with the JSON answer; rejects with an ApiError carrying the server's own
   * sentence. A 401 while signed in means the session ended: the app is told once.
   */
  function api(method, path, body) {
    var init = { method: method, credentials: 'same-origin', headers: { accept: 'application/json' } };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return fetch(path, init).then(function (res) {
      return res.text().then(function (text) {
        var json = readJson(text, res.status, method + ' ' + path);
        if (res.ok) return json;
        if (!json || typeof json.error !== 'string') {
          throw ApiError(res.status, 'The server answered ' + res.status + ' to ' + method + ' ' + path + ' without saying why.', json);
        }
        if (res.status === 401 && (S || ready)) sessionEnded();
        throw ApiError(res.status, json.error, json);
      });
    }, function (netErr) {
      // fetch rejects only when the request never got an answer: the server or the network is down.
      if (!(netErr instanceof TypeError)) throw netErr;
      if (S) connectionLost();
      throw ApiError(0, 'The connection to reebooks was lost, so that did not go through.', null);
    });
  }
  BK.request = api;

  /**
   * A multipart upload: files (each sent in the field `field`) and text fields. Returns { promise, abort }; onProgress
   * gets whole percents.
   */
  BK.upload = function (path, field, files, fields, onProgress) {
    var xhr = new XMLHttpRequest();
    var form = new FormData();
    Object.keys(fields || {}).forEach(function (k) { form.append(k, fields[k]); });
    files.forEach(function (f) { form.append(field, f, f.name); });
    var promise = new Promise(function (resolve, reject) {
      xhr.open('POST', path);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable && e.total > 0) onProgress(Math.round((e.loaded / e.total) * 100));
        };
      }
      xhr.onload = function () {
        var json;
        try { json = readJson(xhr.responseText, xhr.status, 'POST ' + path); } catch (err) { reject(err); return; }
        if (xhr.status >= 200 && xhr.status < 300) { resolve(json); return; }
        if (xhr.status === 401 && (S || ready)) sessionEnded();
        if (!json || typeof json.error !== 'string') {
          reject(ApiError(xhr.status, 'The server answered ' + xhr.status + ' to the upload without saying why.', json));
          return;
        }
        reject(ApiError(xhr.status, json.error, json));
      };
      // A failed upload is not taken as the connection going: the file may be unreadable. The live stream says when
      // the connection itself is lost.
      xhr.onerror = function () {
        reject(ApiError(0, 'The file did not go: the connection failed, or the file could not be read.', null));
      };
      xhr.onabort = function () { reject(ApiError(0, 'The upload was stopped.', null)); };
      xhr.send(form);
    });
    return { promise: promise, abort: function () { xhr.abort(); } };
  };

  // ───────────────────────── state ─────────────────────────

  var S = null;            // the signed-in state, or null before sign-in and after it ends
  var listeners = [];
  var stream = null;       // the EventSource
  var conn = 'ok';         // 'ok' | 'lost' | 'reconnecting' | 'back'
  var connTimer = null;
  var retryTimer = null;
  var ready = null;        // { resolve, reject } while BK.start waits for the first state
  var session = 0;         // goes up when a sign-in begins or ends: an answer for an earlier one is dropped
  var chain = Promise.resolve();   // steps (actions, undo, redo) go to the server one at a time, in order

  function emit(evt) { listeners.slice().forEach(function (fn) { fn(evt); }); }
  BK.on = function (fn) { listeners.push(fn); };

  function load() {
    var mine = session;
    api('GET', '/api/state').then(function (snap) {
      if (mine !== session) return;
      S = snap;
      if (ready) { var r = ready; ready = null; r.resolve('ready'); }
      emit({ type: 'change', resync: true });
    }, function (err) {
      if (mine !== session) return;
      if (err.status === 0 || err.status === 401) return;   // handled by api(): reconnecting, or signed out
      if (ready) { var r = ready; ready = null; r.reject(err); return; }
      emit({ type: 'error', message: err.message });
    });
  }

  /** One ServerEvent onto the state. Lists are whole: they replace what is held. */
  function applyEvent(e) {
    switch (e.type) {
      case 'resync': load(); return;
      case 'bankAccounts': S.bankAccounts = e.bankAccounts; break;
      case 'buckets': S.buckets = e.buckets; break;
      case 'chart': S.chart = e.chart; break;
      case 'rules': S.rules = e.rules; break;
      case 'counts': S.counts = e.counts; break;
      case 'undo': S.undoLabel = e.label; S.redoLabel = e.redoLabel; break;
      case 'transactions': emit({ type: 'transactions', ids: e.ids }); break;
      default: throw new Error('reebooks: the server sent an event of a type this app does not know: ' + e.type);
    }
  }
  function applyEvents(events) {
    if (!S) return;
    events.forEach(applyEvent);
    emit({ type: 'change' });
  }

  function setConnection(state) {
    if (conn === state) return;
    conn = state;
    clearTimeout(connTimer);
    if (state === 'back') connTimer = setTimeout(function () { conn = 'ok'; emit({ type: 'connection' }); }, 4000);
    emit({ type: 'connection' });
  }
  /** 'ok' | 'lost' | 'reconnecting' | 'back' (a short while after it returns). */
  BK.connection = function () { return conn; };

  function openStream() {
    var es = new EventSource('/api/events');
    stream = es;
    es.onopen = function () { if (conn !== 'ok') setConnection('back'); };
    es.onmessage = function (m) {
      if (stream !== es) return;
      var e = JSON.parse(m.data);
      if (e.type === 'resync') { load(); return; }
      if (!S) return;   // the first resync's state is still on its way; it will hold this change too
      applyEvents([e]);
    };
    es.onerror = function () {
      if (stream !== es) return;
      if (es.readyState === EventSource.CONNECTING) { setConnection('reconnecting'); return; }
      connectionLost();
    };
  }

  /** A request got no answer, or the stream closed for good: say so, drop the stream, and keep trying. */
  function connectionLost() {
    if (conn !== 'reconnecting') setConnection('lost');
    if (stream) { stream.close(); stream = null; }
    retryLater();
  }
  function retryLater() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () {
      if (!S && !ready) return;
      setConnection('reconnecting');
      api('GET', '/api/auth/me').then(function () { openStream(); }, function (err) {
        if (err.status === 401 || err.status === 0) return;
        setConnection('lost');
        retryLater();
      });
    }, 3000);
  }
  function closeStream() {
    clearTimeout(retryTimer);
    if (stream) { stream.close(); stream = null; }
  }
  function reset() {
    closeStream();
    session++;
    S = null;
    chain = Promise.resolve();
    conn = 'ok';
    clearTimeout(connTimer);
  }
  function sessionEnded() {
    reset();
    if (ready) { var r = ready; ready = null; r.resolve('signin'); return; }
    emit({ type: 'session', state: 'ended' });
  }

  // ───────────────────────── signing in ─────────────────────────

  BK.start = function () {
    return api('GET', '/api/auth/me').then(function (me) {
      if (me.needsOwner === true) return 'owner';
      return begin();
    }, function (err) {
      if (err.status === 401) return 'signin';
      throw err;
    });
  };
  function begin() {
    session++;
    return new Promise(function (resolve, reject) {
      ready = { resolve: resolve, reject: reject };
      openStream();
    });
  }
  /**
   * Sign in. Resolves 'code' when the login has two-step sign-in on and no code was given (sign in again with one),
   * otherwise as BK.start does.
   */
  BK.signIn = function (email, password, code) {
    var body = { email: email, password: password };
    if (code !== undefined) body.code = code;
    return api('POST', '/api/auth/login', body).then(function (res) {
      return res.needsCode === true ? 'code' : begin();
    });
  };
  BK.createOwner = function (claim, name, email, password) {
    return api('POST', '/api/auth/owner', { claim: claim, name: name, email: email, password: password }).then(begin);
  };
  BK.signOut = function () {
    return api('POST', '/api/auth/logout').then(reset);
  };
  /** Change the login's password. Every other sign-in of this login ends; this one stays. Resolves { signedOut }. */
  BK.changePassword = function (current, next) {
    return api('POST', '/api/auth/password', { currentPassword: current, newPassword: next });
  };
  /** Change the login's name and sign-in email. Resolves the user as it is now. */
  BK.changeProfile = function (current, name, email) {
    return api('PATCH', '/api/auth/me', { currentPassword: current, name: name, email: email }).then(function (user) {
      S.user = user;
      emit({ type: 'change' });
      return user;
    });
  };
  /** A new secret for an authenticator app, not stored until BK.twoStepOn: { secret, uri }. */
  BK.twoStepSecret = function () { return api('POST', '/api/auth/two-step/secret'); };
  /** Turn two-step sign-in on. Resolves the recovery codes, which are never given out again. */
  BK.twoStepOn = function (current, secret, code) {
    return api('POST', '/api/auth/two-step', { currentPassword: current, secret: secret, code: code }).then(function (res) {
      S.user = Object.assign({}, S.user, { twoStep: { recoveryCodesLeft: res.recoveryCodes.length } });
      emit({ type: 'change' });
      return res.recoveryCodes;
    });
  };
  /** Turn two-step sign-in off with the password and an app or recovery code. */
  BK.twoStepOff = function (current, code) {
    return api('DELETE', '/api/auth/two-step', { currentPassword: current, code: code }).then(function (user) {
      S.user = user;
      emit({ type: 'change' });
      return user;
    });
  };

  // ───────────────────────── selectors ─────────────────────────

  BK.ready = function () { return S !== null; };
  BK.user = function () { return S.user; };
  BK.accounts = function () { return S.bankAccounts; };
  /** The bank account in view on this device: the one chosen here, else the first. null when there is none. */
  BK.account = function () {
    var list = S.bankAccounts;
    if (!list.length) return null;
    var id = store.get(ACCOUNT_KEY);
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0];
  };
  BK.setAccount = function (id) {
    BK.accountById(id);
    store.set(ACCOUNT_KEY, id);
    emit({ type: 'change' });
  };
  BK.accountOrNull = function (id) {
    for (var i = 0; i < S.bankAccounts.length; i++) if (S.bankAccounts[i].id === id) return S.bankAccounts[i];
    return null;
  };
  BK.accountById = function (id) {
    var a = BK.accountOrNull(id);
    if (!a) throw new Error('reebooks: no bank account with id ' + id);
    return a;
  };
  BK.buckets = function () { return S.buckets; };
  BK.bucketOrNull = function (id) {
    for (var i = 0; i < S.buckets.length; i++) if (S.buckets[i].id === id) return S.buckets[i];
    return null;
  };
  BK.bucket = function (id) {
    var b = BK.bucketOrNull(id);
    if (!b) throw new Error('reebooks: no bucket with id ' + id);
    return b;
  };
  BK.chart = function () { return S.chart; };
  BK.chartAccount = function (id) {
    for (var i = 0; i < S.chart.length; i++) if (S.chart[i].id === id) return S.chart[i];
    throw new Error('reebooks: no chart account with id ' + id);
  };
  BK.rules = function () { return S.rules; };
  BK.ruleOrNull = function (id) {
    for (var i = 0; i < S.rules.length; i++) if (S.rules[i].id === id) return S.rules[i];
    return null;
  };
  BK.counts = function () { return S.counts; };
  BK.undoLabel = function () { return S.undoLabel; };
  BK.redoLabel = function () { return S.redoLabel; };

  // ───────────────────────── steps ─────────────────────────

  function clip(label) { return label.length > LABEL_MAX ? label.slice(0, LABEL_MAX - 1) + '…' : label; }

  /** Queue a request behind the steps already on their way, so they reach the server in the order they were made. */
  function inOrder(fn) {
    var mine = session;
    var p = chain.then(function () {
      if (mine !== session) throw ApiError(0, 'The sign-in ended before that was sent.', null);
      return fn();
    });
    chain = p.then(function () {}, function () {});
    return p;
  }

  /** Actions as one undo step labelled label. place: where the app was, given back by undo and redo. */
  BK.act = function (label, place, actions) {
    return inOrder(function () {
      return api('POST', '/api/actions', { label: clip(label), place: place, actions: actions }).then(function (res) {
        applyEvents(res.events);
        return res;
      });
    });
  };
  BK.undo = function () {
    return inOrder(function () {
      return api('POST', '/api/undo').then(function (res) { applyEvents(res.events); return res; });
    });
  };
  BK.redo = function () {
    return inOrder(function () {
      return api('POST', '/api/redo').then(function (res) { applyEvents(res.events); return res; });
    });
  };
  /** A change that is not an undo step (bank accounts, imports, files), sent in order with the steps. */
  BK.send = function (method, path, body) {
    return inOrder(function () { return api(method, path, body); });
  };
  /** A new id for a rule. */
  BK.newId = function () { return crypto.randomUUID(); };
})();
