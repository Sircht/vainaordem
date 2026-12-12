/* VaiNaOrdem - UI */
(function () {
  'use strict';
  var LS_KEY = 'vainaordem-state-v1';
  var LS_SETTINGS = 'vainaordem-settings-v1';
  var state = null; // rota atual (ver importFile)
  var settings = {
    navPref: 'maps',            // 'maps' | 'waze'
    overlayEnabled: false,      // botao flutuante sobre Maps/Waze
    startFixed: null,           // {lat, lon, label}
    endFixed: null,             // {lat, lon, label}
    useFixedStart: true,
    defaultStopMinutes: 3,
    soundEnabled: false,        // som de confirmacao (desligado por padrao)
    theme: 'auto'               // 'auto' | 'light' | 'dark'
  };
  var history = [];
  var tab = 'proxima';
  var expandedId = null;
  var busy = false;
  var routeNote = null; // aviso extra (ex.: mesmo local) no toast da otimizacao
  var animateNext = false; // anima a entrada do proximo cartao (entregue/pular)
  var opGen = 0; // token de geracao: invalida respostas assincronas antigas
  var loadWarning = null;
  var saveWarningAt = 0;
  function bumpGen() { opGen++; return opGen; }

  var $ = function (id) { return document.getElementById(id); };
  var bridge = window.AndroidBridge || null;

  /* ---------- aparencia (modo escuro 1.9) ---------- */
  var darkQuery = window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    var dark = settings.theme === 'dark' ||
      (settings.theme !== 'light' && darkQuery && darkQuery.matches);
    if (document.documentElement) {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    }
    try {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (!meta) {
        meta = document.createElement('meta');
        meta.setAttribute('name', 'theme-color');
        document.head.appendChild(meta);
      }
      meta.setAttribute('content', dark ? '#14101F' : '#5B2CBE');
    } catch (e) {}
    if (bridge && bridge.setTheme) {
      try { bridge.setTheme(dark); } catch (e) {}
    }
  }
  if (darkQuery) {
    var onSystemTheme = function () {
      if (settings.theme === 'auto') applyTheme();
    };
    if (darkQuery.addEventListener) darkQuery.addEventListener('change', onSystemTheme);
    else if (darkQuery.addListener) darkQuery.addListener(onSystemTheme);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtKm(km) {
    if (km == null || !isFinite(km)) return '—';
    return km < 10 ? km.toFixed(1).replace('.', ',') + ' km' : Math.round(km) + ' km';
  }
  function fmtHora(ms) {
    var d = new Date(ms);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  /* Toast unico. Com {undo:true} mostra "Desfazer" por alguns segundos —
     e assim que o Desfazer vive agora, sem botao permanente na tela. */
  var toastUndoActive = false;
  function toast(msg, opts) {
    opts = opts || {};
    var t = $('toast');
    $('toastMsg').textContent = msg;
    toastUndoActive = !!opts.undo;
    t.classList.toggle('with-undo', toastUndoActive);
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () {
      t.classList.remove('show');
      t.classList.remove('with-undo');
      toastUndoActive = false;
    }, opts.duration || (opts.undo ? 6000 : 3400));
  }
  /* Aviso de fim de otimizacao: nao rouba o toast "Entregue ✓ / Desfazer"
     que acabou de aparecer; so acrescenta o aviso de mesmo local, se houver. */
  function optimizeToast(msg) {
    if (toastUndoActive) {
      if (routeNote) {
        var cur = $('toastMsg').textContent;
        toast(cur + ' ' + routeNote, { undo: true });
      }
      routeNote = null;
      return;
    }
    toast(msg + (routeNote ? ' ' + routeNote : ''));
    routeNote = null;
  }
  /* Identidade sonora Rota V (1.8): marimba quente + brilho cristal
     discreto na nota final; o motivo sobe ate o check, confirmacao
     calma e recompensadora, nunca alarme. Sintese leve, sem arquivos.
     Som opcional em Ajustes (desligado por padrao); vibracao sempre. */
  var SOUND_NOTES = {
    entregue: [[587.33, 0, 0.50, 0.16, 0], [880.00, 0.105, 0.75, 0.20, 1]],
    pular:    [[659.25, 0, 0.40, 0.11, 0], [493.88, 0.12, 0.55, 0.10, 0]],
    desfazer: [[880.00, 0, 0.35, 0.10, 0], [587.33, 0.09, 0.50, 0.12, 0]],
    completa: [[440.00, 0, 0.60, 0.13, 0], [659.25, 0.14, 0.60, 0.15, 0],
               [880.00, 0.28, 0.75, 0.18, 0], [1108.73, 0.44, 0.95, 0.16, 1]],
    erro:     [[220.00, 0, 0.50, 0.12, 0], [196.00, 0.14, 0.60, 0.10, 0]]
  };
  var VIBRATE_PATTERNS = {
    entregue: [55], pular: [35], desfazer: [35],
    completa: [45, 90, 45], erro: [140]
  };
  function feedback(kind) {
    kind = SOUND_NOTES[kind] ? kind : 'entregue';
    try {
      var pattern = VIBRATE_PATTERNS[kind];
      if (bridge && bridge.vibrate) {
        // Ponte nativa e one-shot: agenda os toques do padrao.
        var delay = 0;
        pattern.forEach(function (ms, i) {
          if (i % 2 === 0) {
            (function (d, m) {
              if (d) setTimeout(function () { bridge.vibrate(m); }, d);
              else bridge.vibrate(m);
            })(delay, ms);
          }
          delay += ms;
        });
      } else if (navigator.vibrate) {
        navigator.vibrate(pattern.length === 1 ? pattern[0] : pattern);
      }
    } catch (e) {}
    if (!settings.soundEnabled) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      var ctx = feedback._ctx || (feedback._ctx = new AC());
      if (ctx.state === 'suspended') ctx.resume();
      if (!feedback._bus) {
        // Barramento: lowpass macio + compressor (sem clipping) e uma
        // caudinha curta de delay filtrado, cara de sala pequena.
        var master = ctx.createGain(); master.gain.value = 0.9;
        var comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -18; comp.ratio.value = 6;
        var lp = ctx.createBiquadFilter();
        lp.type = 'lowpass'; lp.frequency.value = 5200; lp.Q.value = 0.4;
        master.connect(lp); lp.connect(comp); comp.connect(ctx.destination);
        var delayNode = ctx.createDelay(0.5); delayNode.delayTime.value = 0.11;
        var fb = ctx.createGain(); fb.gain.value = 0.18;
        var wet = ctx.createGain(); wet.gain.value = 0.12;
        var dlp = ctx.createBiquadFilter();
        dlp.type = 'lowpass'; dlp.frequency.value = 2400;
        master.connect(delayNode); delayNode.connect(dlp);
        dlp.connect(fb); fb.connect(delayNode);
        dlp.connect(wet); wet.connect(lp);
        feedback._bus = master;
      }
      var t0 = ctx.currentTime + 0.01;
      SOUND_NOTES[kind].forEach(function (n) {
        var freq = n[0], start = t0 + n[1], dur = n[2], vol = n[3], bright = n[4];
        // Fundamental + harmonicos suaves que apagam rapido (marimba).
        [[1, 1, 1], [2, 0.32, 0.45], [3.01, 0.10, 0.25]].forEach(function (h) {
          var osc = ctx.createOscillator(), g = ctx.createGain();
          osc.type = 'sine'; osc.frequency.value = freq * h[0];
          var peak = vol * h[1], end = start + dur * h[2];
          g.gain.setValueAtTime(0.0001, start);
          g.gain.exponentialRampToValueAtTime(peak, start + 0.008);
          g.gain.exponentialRampToValueAtTime(0.0001, end);
          osc.connect(g); g.connect(feedback._bus);
          osc.start(start); osc.stop(end + 0.05);
        });
        if (bright) {
          // Brilho cristal discreto uma oitava acima, so na nota final.
          var oscB = ctx.createOscillator(), gB = ctx.createGain();
          oscB.type = 'sine'; oscB.frequency.value = freq * 2;
          gB.gain.setValueAtTime(0.0001, start + 0.02);
          gB.gain.exponentialRampToValueAtTime(vol * 0.22, start + 0.035);
          gB.gain.exponentialRampToValueAtTime(0.0001, start + dur * 0.7);
          oscB.connect(gB); gB.connect(feedback._bus);
          oscB.start(start + 0.02); oscB.stop(start + dur * 0.7 + 0.05);
        }
      });
    } catch (e) {}
  }

  /* ---------- persistencia + espelho nativo ---------- */
  function warnSaveFailure() {
    var now = Date.now();
    if (now - saveWarningAt < 30000) return;
    saveWarningAt = now;
    toast('⚠ Não consegui salvar o progresso neste aparelho. Libere espaço e tente de novo.',
      { duration: 9000 });
  }
  function persistState() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      // Sem espaco: tenta salvar sem a matriz (o progresso importa mais).
      try {
        var slim = Object.assign({}, state, {
          matrix: null, matrixIds: null, durations: null
        });
        localStorage.setItem(LS_KEY, JSON.stringify(slim));
        toast('⚠ Pouco espaço no aparelho: progresso salvo.',
          { duration: 9000 });
        return true;
      } catch (e2) {
        warnSaveFailure();
        return false;
      }
    }
  }
  function save() {
    if (state) {
      ensureOrderInvariant();
      state.rev = (state.rev || 0) + 1;
    }
    persistState();
    mirrorToNative();
  }
  function saveSettings() {
    settings = Rota.sanitizeSettings(settings);
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); }
    catch (e) { warnSaveFailure(); }
    mirrorToNative();
  }
  /* Espelha o estado necessario para a camada nativa agir com o app em
     segundo plano (botao flutuante): ordem, status, paradas resumidas,
     preferencias e pontos fixos. */
  function mirrorToNative() {
    if (!bridge || !bridge.syncState) return;
    try {
      bridge.syncState(JSON.stringify({
        rev: state ? (state.rev || 0) : 0,
        hasRoute: !!state,
        order: state ? state.order : [],
        status: state ? state.status : {},
        deliveredAt: state ? (state.deliveredAt || {}) : {},
        startedAt: state ? (state.startedAt || null) : null,
        method: state ? state.method : null,
        startPoint: state ? state.startPoint : null,
        startLabel: state ? state.startLabel : null,
        stops: state ? state.stops.map(function (s) {
          return {
            id: s.id, lat: s.lat, lon: s.lon, address: s.address,
            bairro: s.bairro, stopLabel: s.stopLabel,
            subLabel: s.subLabel || null, unitLabel: s.unitLabel || '',
            semSequencia: !!s.semSequencia, sequences: s.sequences || [],
            ordemOriginal: s.ordemOriginal
          };
        }) : [],
        settings: settings
      }));
    } catch (e) { /* ponte indisponivel: segue so no WebView */ }
  }
  /* Aplica mudancas feitas pela camada nativa (entrega pelo flutuante +
     reotimizacao) quando o app volta ao primeiro plano. */
  function pullNativeState() {
    if (!bridge || !bridge.getNativeState || !state) return;
    try {
      var raw = bridge.getNativeState();
      if (!raw) return;
      var n = JSON.parse(raw);
      if (!n || !(n.rev > (state.rev || 0))) return;
      // O flutuante pode ter agido sobre o espelho antigo (paradas agrupadas
      // por Stop, id "stop:X") se a rota era da 1.3: expande para os pontos
      // separados por unidade antes de aplicar.
      var known = {};
      state.stops.forEach(function (s) { known[s.id] = true; });
      var expandId = function (id) {
        if (known[id]) return [id];
        if (typeof id === 'string' && id.indexOf('stop:') === 0) {
          var label = id.slice(5);
          return state.stops.filter(function (s) {
            return !s.semSequencia && s.stopLabel === label;
          }).map(function (s) { return s.id; });
        }
        return [];
      };
      if (Array.isArray(n.order)) {
        var expanded = [];
        n.order.forEach(function (id) {
          expandId(id).forEach(function (pid) {
            if (expanded.indexOf(pid) < 0) expanded.push(pid);
          });
        });
        state.stops.forEach(function (s) {
          if (expanded.indexOf(s.id) < 0) expanded.push(s.id);
        });
        if (expanded.length === state.stops.length) state.order = expanded;
      }
      if (n.status) {
        var status = {};
        Object.keys(n.status).forEach(function (id) {
          if (n.status[id]) expandId(id).forEach(function (pid) { status[pid] = true; });
        });
        state.status = status;
      }
      if (n.deliveredAt) {
        var deliveredAt = {};
        Object.keys(n.deliveredAt).forEach(function (id) {
          expandId(id).forEach(function (pid) { deliveredAt[pid] = n.deliveredAt[id]; });
        });
        state.deliveredAt = deliveredAt;
      }
      // ordem final: pendentes primeiro, entregues no fim
      state.order = pendingIds().concat(deliveredIds());
      if (n.method) state.method = n.method;
      if (n.startPoint) state.startPoint = n.startPoint;
      if (n.startLabel) state.startLabel = n.startLabel;
      if (n.matrix && n.matrixIds) {
        state.matrix = n.matrix; state.matrixIds = n.matrixIds;
        state.durations = n.durations || null;
      }
      state.rev = n.rev;
      var checked = Rota.validateState(state);
      if (!checked.state) return;
      state = checked.state;
      bumpGen();
      history = [];
      persistState();
      render();
      if (!pendingIds().length) toast('Rota concluída. Todas as paradas entregues!');
      else toast('Atualizado pelo botão flutuante.');
    } catch (e) { /* ignora */ }
  }

  function load() {
    try {
      var rawS = localStorage.getItem(LS_SETTINGS);
      if (rawS) settings = Rota.sanitizeSettings(JSON.parse(rawS));
    } catch (e) {
      settings = Rota.sanitizeSettings(null);
      loadWarning = 'Ajustes salvos estavam inválidos e foram restaurados.';
    }
    applyTheme();
    var rawState = null;
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) rawState = JSON.parse(raw);
    } catch (e) {
      loadWarning = 'A rota salva estava corrompida e foi descartada. Importe a planilha de novo.';
      try { localStorage.removeItem(LS_KEY); } catch (e2) {}
      return;
    }
    if (!rawState) return;
    // Migracao 1.3 (agrupado por Stop) antes da validacao completa.
    try {
      var migrated = Rota.migrateGroupedState(rawState);
      if (migrated) {
        rawState.stops = migrated.stops;
        rawState.order = migrated.order;
        rawState.status = migrated.status;
        rawState.deliveredAt = migrated.deliveredAt;
        rawState.matrix = null; rawState.matrixIds = null; rawState.durations = null;
        rawState.rev = (rawState.rev || 0) + 1;
      }
    } catch (e) { /* validacao abaixo decide */ }
    var checked = Rota.validateState(rawState);
    if (!checked.state) {
      state = null;
      loadWarning = 'A rota salva estava inválida e foi descartada. Importe a planilha de novo.';
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      return;
    }
    state = checked.state;
    if (!state.startPoint) {
      var first = state.stops.find(function (st) { return !state.status[st.id]; }) ||
        state.stops[0];
      if (first) {
        state.startPoint = { lat: first.lat, lon: first.lon };
        state.startLabel = state.startLabel || 'última entrega';
      }
    }
    if (checked.recovered) {
      loadWarning = 'Recuperei a rota salva e corrigi dados inválidos.';
      persistState();
    }
  }

  function stopById(id) {
    return state.stops.find(function (s) { return s.id === id; });
  }
  function pendingIds() {
    return state.order.filter(function (id) { return !state.status[id]; });
  }
  function deliveredIds() {
    return state.order.filter(function (id) { return state.status[id]; });
  }
  function ensureOrderInvariant() {
    if (!state) return;
    state.order = Rota.repairOrder(state.stops, state.order, state.status || {});
  }
  function snapshot() {
    history.push(JSON.stringify({
      order: state.order, status: state.status,
      deliveredAt: state.deliveredAt || {},
      matrix: state.matrix, matrixIds: state.matrixIds,
      durations: state.durations, method: state.method,
      startPoint: state.startPoint, startLabel: state.startLabel
    }));
    if (history.length > 60) history.shift();
  }

  /* Distancia/duracao restantes pela ultima matriz (rua ou linha reta),
     incluindo o trecho final ate a chegada fixa, se houver. */
  function remainingTotals() {
    if (!state) return { km: null, seconds: null };
    var pend = pendingIds();
    var end = settings.endFixed;
    if (!pend.length) return { km: 0, seconds: 0 };
    if (state.matrix && state.matrixIds &&
        state.matrix.length === state.matrixIds.length + (end ? 2 : 1)) {
      var idx = {};
      state.matrixIds.forEach(function (id, i) { idx[id] = i + 1; });
      var endIdx = end ? state.matrix.length - 1 : null;
      var matrixHasEnd = end && state.matrixIds.length === state.matrix.length - 2;
      if (pend.every(function (id) { return idx[id] != null; })) {
        var orderIdx = pend.map(function (id) { return idx[id] - 1; });
        // orderCost espera indices 0-based das paradas da matriz; aqui as
        // paradas da matriz sao matrixIds, entao remapeia:
        var km = state.matrix[0][idx[pend[0]]];
        for (var i = 0; i + 1 < pend.length; i++) km += state.matrix[idx[pend[i]]][idx[pend[i + 1]]];
        if (matrixHasEnd) km += state.matrix[idx[pend[pend.length - 1]]][endIdx];
        else if (end) km += Rota.haversineKm(stopById(pend[pend.length - 1]), end);
        var seconds = null;
        if (state.durations) {
          seconds = state.durations[0][idx[pend[0]]];
          for (var j = 0; j + 1 < pend.length; j++) seconds += state.durations[idx[pend[j]]][idx[pend[j + 1]]];
          if (matrixHasEnd) seconds += state.durations[idx[pend[pend.length - 1]]][endIdx];
        }
        return { km: km, seconds: seconds };
      }
    }
    var pendStops = pend.map(stopById).filter(Boolean);
    var pts = (Rota.validPoint(state.startPoint) ? [state.startPoint] : [])
      .concat(pendStops);
    if (end) pts.push(end);
    var km2 = 0;
    for (var k = 0; k + 1 < pts.length; k++) km2 += Rota.haversineKm(pts[k], pts[k + 1]);
    return { km: isFinite(km2) ? km2 : null, seconds: null };
  }

  /* ---------- otimizacao ---------- */
  function osrmMatrix(points) {
    var coords = points.map(function (p) { return p.lon + ',' + p.lat; }).join(';');
    var url = 'https://router.project-osrm.org/table/v1/driving/' + coords +
      '?annotations=distance,duration';
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 15000) : null;
    return fetch(url, ctrl ? { signal: ctrl.signal } : undefined)
      .then(function (r) { if (!r.ok) throw new Error('OSRM ' + r.status); return r.json(); })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        var m = points.length;
        var validMatrix = function (mat) {
          return Array.isArray(mat) && mat.length === m && mat.every(function (row) {
            return Array.isArray(row) && row.length === m && row.every(function (v, j) {
              return v != null && isFinite(v) && v >= 0;
            });
          });
        };
        if (!data || data.code !== 'Ok' || !validMatrix(data.distances)) {
          throw new Error('OSRM sem matriz válida (trecho inalcançável ou resposta parcial)');
        }
        return {
          dist: data.distances.map(function (row) {
            return row.map(function (v) { return v / 1000; });
          }),
          durations: validMatrix(data.durations) ? data.durations : null
        };
      })
      .catch(function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  /* Otimiza as pendentes a partir de startPoint, terminando na chegada
     fixa (se houver). pinnedLastIds (bloco pulado) ficam por ultimo,
     consecutivos. Respostas de geracao antiga sao descartadas. */
  function optimizePending(startPoint, startLabel, pinnedLastIds) {
    var gen = opGen;
    var pinned = Array.isArray(pinnedLastIds)
      ? pinnedLastIds.slice()
      : (pinnedLastIds ? [pinnedLastIds] : []);
    var pend = pendingIds().filter(function (id) { return pinned.indexOf(id) < 0; });
    if (!pend.length && !pinned.length) { render(); return Promise.resolve(0); }
    if (!Rota.validPoint(startPoint)) {
      var d = defaultStart();
      startPoint = d.point; startLabel = d.label;
    }
    var stops = pend.map(stopById);
    var end = settings.endFixed;
    var points = [startPoint].concat(stops);
    if (end) points.push({ lat: end.lat, lon: end.lon });
    var endIdx = end ? points.length - 1 : null;
    var originalOrder = stops.map(function (st, i) { return i; })
      .sort(function (a, b) { return stops[a].ordemOriginal - stops[b].ordemOriginal; });
    var currentOrder = pend.map(function (id, i) { return i; });

    function apply(matrix, durations, method) {
      if (gen !== opGen || !state) return null;
      var res = Rota.optimize(matrix, originalOrder, { endIdx: endIdx });
      var curCost = Rota.orderCost(currentOrder, matrix, endIdx);
      var orderIdx = res.costKm <= curCost ? res.order : currentOrder;
      orderIdx = Rota.groupByLocation(orderIdx, stops);
      var hereIdx = orderIdx.findIndex(function (i) {
        return Rota.sameLocation(startPoint, stops[i]);
      });
      if (hereIdx > 0) {
        var cluster = orderIdx.filter(function (i) {
          return Rota.sameLocation(stops[orderIdx[hereIdx]], stops[i]);
        });
        orderIdx = cluster.concat(orderIdx.filter(function (i) {
          return cluster.indexOf(i) < 0;
        }));
      }
      var newPending = orderIdx.map(function (i) { return pend[i]; }).concat(pinned);
      state.order = newPending.concat(deliveredIds());
      ensureOrderInvariant();
      state.method = method;
      state.startPoint = startPoint;
      state.startLabel = startLabel;
      state.matrix = matrix;
      state.durations = durations;
      state.matrixIds = pend.slice();
      save(); render();
      return remainingTotals().km;
    }

    function fallback(reason) {
      if (gen !== opGen || !state) return;
      setBusy(false);
      // Nao degradar silenciosamente uma rota boa por ruas: se a matriz
      // anterior cobre as pendentes, mantem ordem/metodo e avisa.
      var covers = state.method === 'ruas' && state.matrix && state.matrixIds &&
        pend.every(function (id) { return state.matrixIds.indexOf(id) >= 0; });
      if (covers) {
        state.order = pend.concat(pinned, deliveredIds());
        ensureOrderInvariant();
        state.startPoint = startPoint;
        state.startLabel = startLabel;
        save(); render();
        optimizeToast('Sem conexão: mantive a ordem anterior.');
        return;
      }
      var km = apply(Rota.haversineMatrix(points), null, 'linha-reta');
      if (km != null) {
        optimizeToast((reason || 'Sem conexão') +
          ': ordem pela distância direta (' + fmtKm(km) + ').');
      }
    }

    if (points.length > 100) {
      fallback('Muitas paradas de uma vez');
      return Promise.resolve(remainingTotals().km);
    }
    setBusy(true, 'Montando a melhor ordem…');
    return osrmMatrix(points)
      .then(function (m) {
        if (gen !== opGen) return;
        setBusy(false);
        var km = apply(m.dist, m.durations, 'ruas');
        if (km != null) {
          optimizeToast('Ordem pelas ruas: ' + fmtKm(km) + ' restantes.');
        }
      })
      .catch(function () { fallback(); });
  }

  function getLocation(timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) return reject(new Error('sem GPS'));
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          resolve({
            lat: pos.coords.latitude, lon: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            timestamp: pos.timestamp || Date.now()
          });
        },
        function (err) { reject(err); },
        { enableHighAccuracy: true, timeout: timeoutMs || 8000, maximumAge: 0 }
      );
    });
  }

  function defaultStart() {
    var first = state.stops.find(function (s) { return !s.semSequencia; }) || state.stops[0];
    return { point: { lat: first.lat, lon: first.lon }, label: 'primeira parada da planilha' };
  }

  /* Reotimiza do GPS atual; se o GPS falhar ou estiver impreciso demais,
     usa fallbackPoint (ex.: a parada que acabou de entregar). */
  function optimizeFromGps(pinnedLastIds, fallbackPoint, fallbackLabel) {
    var gen = opGen;
    setBusy(true, 'Pegando sua localização…');
    return getLocation(8000)
      .then(function (point) {
        if (gen !== opGen) return;
        setBusy(false);
        var ageMs = Date.now() - (point.timestamp || 0);
        var imprecise = (point.accuracy != null && point.accuracy > 150) || ageMs > 30000;
        if (imprecise) {
          if (fallbackPoint && Rota.validPoint(fallbackPoint)) {
            toast('Localização fraca agora; seguindo a partir de ' + fallbackLabel + '.');
            return optimizePending(fallbackPoint, fallbackLabel, pinnedLastIds);
          }
          var d = defaultStart();
          toast('Localização fraca agora; seguindo da ' + d.label + '.');
          return optimizePending(d.point, d.label, pinnedLastIds);
        }
        return optimizePending({ lat: point.lat, lon: point.lon }, 'sua localização', pinnedLastIds);
      })
      .catch(function () {
        if (gen !== opGen) return;
        setBusy(false);
        if (fallbackPoint && Rota.validPoint(fallbackPoint)) {
          return optimizePending(fallbackPoint, fallbackLabel, pinnedLastIds);
        }
        var d = defaultStart();
        toast('Sem sua localização agora; seguindo da ' + d.label + '.');
        return optimizePending(d.point, d.label, pinnedLastIds);
      });
  }

  function initialOptimize() {
    if (settings.startFixed && settings.useFixedStart) {
      return optimizePending(
        { lat: settings.startFixed.lat, lon: settings.startFixed.lon },
        settings.startFixed.label || 'partida fixa', null);
    }
    return optimizeFromGps(null, settings.startFixed
      ? { lat: settings.startFixed.lat, lon: settings.startFixed.lon } : null,
      settings.startFixed ? (settings.startFixed.label || 'partida fixa') : null);
  }

  /* ---------- importacao ---------- */
  var MAX_IMPORT_BYTES = 20 * 1024 * 1024;
  function importData(name, buf) {
    if (buf && buf.byteLength > MAX_IMPORT_BYTES) {
      alert('Arquivo grande demais (limite de 20 MB). Confira se é a planilha de entregas.');
      return;
    }
    if (state && (deliveredIds().length > 0 || pendingIds().length > 0)) {
      if (!confirm('Importar "' + name + '" e substituir a rota atual?')) return;
    }
    bumpGen();
    setBusy(true, 'Lendo a planilha…');
    try {
      var rows;
      var isCsv = /\.csv$/i.test(name || '');
      var bytes = new Uint8Array(buf);
      var looksZip = bytes.length > 2 && bytes[0] === 0x50 && bytes[1] === 0x4B;
      if (isCsv || !looksZip) {
        // CSV (inclusive brasileiro com ; e virgula decimal) vai pelo
        // parser proprio; o SheetJS destruiria as coordenadas.
        var text = new TextDecoder('utf-8').decode(buf);
        if (/\.xlsx?$/i.test(name || '') && !looksZip) {
          throw new Error('O arquivo não parece uma planilha .xlsx válida.');
        }
        rows = Rota.parseCsv(text);
      } else {
        var wb = XLSX.read(bytes, { type: 'array' });
        var sheet = wb.Sheets[wb.SheetNames[0]];
        rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
      }
      var parsed = Rota.parseRows(rows);
      var first = parsed.stops.find(function (st) { return !st.semSequencia; }) ||
        parsed.stops[0];
      var provisional = settings.startFixed && settings.useFixedStart
        ? { lat: settings.startFixed.lat, lon: settings.startFixed.lon }
        : { lat: first.lat, lon: first.lon };
      state = {
        stops: parsed.stops,
        order: parsed.stops.map(function (st) { return st.id; }),
        status: {},
        deliveredAt: {},
        startedAt: Date.now(),
        rev: 0,
        method: null,
        startLabel: settings.startFixed && settings.useFixedStart
          ? (settings.startFixed.label || 'partida fixa')
          : 'primeira parada da planilha',
        startPoint: provisional,
        matrix: null, matrixIds: null, durations: null,
        fileName: name,
        problems: parsed.problems,
        totalPacotes: parsed.totalPacotes,
        totalPlanilha: parsed.totalPlanilha,
        totalStops: parsed.totalStops,
        importedAt: new Date().toISOString()
      };
      history = [];
      tab = 'proxima';
      ensureOrderInvariant();
      save(); render();
      setBusy(false);
      var excluded = parsed.problems.filter(function (p) { return p.tipo !== 'alerta'; }).length;
      var alerts = parsed.problems.length - excluded;
      var msg = (excluded
        ? parsed.totalPacotes + ' de ' + parsed.totalPlanilha + ' pacotes importados'
        : parsed.totalPacotes + ' pacotes') +
        ' em ' + parsed.stops.length + ' paradas (' +
        parsed.totalStops + ' Stops da planilha).';
      if (parsed.problems.length) {
        msg += ' ⚠ ' + parsed.problems.length + ' item(ns) para revisar na tela da rota.';
      }
      toast(msg, { duration: parsed.problems.length ? 8000 : 3400 });
      feedback(excluded ? 'erro' : 'entregue');
      initialOptimize();
    } catch (err) {
      setBusy(false);
      feedback('erro');
      alert('Não consegui importar essa planilha.\n\n' + (err && err.message ? err.message : err));
    }
  }
  function importFile(file) {
    file.arrayBuffer().then(function (buf) { importData(file.name, buf); })
      .catch(function (err) { alert('Não consegui ler o arquivo.\n\n' + err); });
  }
  /* Planilha aberta de fora (WhatsApp/Arquivos/Drive): a camada nativa
     entrega nome + conteudo em base64 pela ponte. */
  function checkPendingImport() {
    if (!bridge || !bridge.consumePendingImport) return;
    try {
      var raw = bridge.consumePendingImport();
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || !data.base64) return;
      var bin = atob(data.base64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      importData(data.name || 'planilha.xlsx', bytes.buffer);
    } catch (e) { /* ignora */ }
  }
  window.__onNativeImport = checkPendingImport;
  window.__onNativeState = pullNativeState;

  /* "Stop 18A · Apto 204" / "Stop 7" / "sem sequência" */
  function pointLabel(s) {
    if (!s) return '';
    var base = s.semSequencia ? 'sem sequência' : 'Stop ' + (s.subLabel || s.stopLabel);
    return s.unitLabel ? base + ' · ' + s.unitLabel : base;
  }

  /* Linha unica "Depois:" no rodape do cartao da proxima entrega. */
  function depoisText(current, next) {
    if (!next) return 'Última entrega da rota 🎉';
    if (Rota.sameLocation(current, next)) {
      return 'Depois: ' + (next.unitLabel || pointLabel(next)) + ' · mesmo prédio';
    }
    var street = String(next.address || '').split(',')[0].trim();
    var km = Rota.haversineKm(current, next);
    return 'Depois: ' + pointLabel(next) + (street ? ' · ' + street : '') +
      ' (' + fmtKm(km) + ')';
  }

  /* ---------- acoes ---------- */
  function markDelivered(id) {
    bumpGen();
    snapshot();
    state.status[id] = true;
    state.deliveredAt = state.deliveredAt || {};
    state.deliveredAt[id] = Date.now();
    state.order = pendingIds().concat(deliveredIds());
    ensureOrderInvariant();
    animateNext = true;
    save(); render();
    feedback(pendingIds().length ? 'entregue' : 'completa');
    if (!pendingIds().length) {
      toast('Rota concluída. Todas as entregas feitas! 🎉', { undo: true });
      return;
    }
    toast('Entregue ✓', { undo: true });
    var here = stopById(id);
    var sameLocalPending = pendingIds().filter(function (pid) {
      return Rota.sameLocation(here, stopById(pid));
    });
    if (sameLocalPending.length) {
      // Mesmo predio: nao refaz GPS/matriz; unidades do local vem primeiro.
      var rest = pendingIds().filter(function (pid) {
        return sameLocalPending.indexOf(pid) < 0;
      });
      state.order = sameLocalPending.concat(rest, deliveredIds());
      ensureOrderInvariant();
      state.startPoint = { lat: here.lat, lon: here.lon };
      state.startLabel = 'última entrega';
      save(); render();
      routeNote = 'Mesmo local: próximo é ' + pointLabel(stopById(sameLocalPending[0])) +
        ' — outra unidade, sem precisar navegar.';
      optimizeToast('');
      return;
    }
    routeNote = null;
    optimizeFromGps(null, { lat: here.lat, lon: here.lon }, 'última entrega');
  }
  function skip(id) {
    bumpGen();
    snapshot();
    var target = stopById(id);
    // Pula o bloco inteiro do mesmo local (portaria/predio fechado nao
    // deve mandar tentar outra unidade agora e voltar depois).
    var block = pendingIds().filter(function (pid) {
      return pid === id || Rota.sameLocation(target, stopById(pid));
    });
    var pend = pendingIds().filter(function (pid) { return block.indexOf(pid) < 0; });
    state.order = pend.concat(block, deliveredIds());
    ensureOrderInvariant();
    animateNext = true;
    save(); render();
    feedback('pular');
    toast(block.length > 1
      ? 'Mesmo local pulado (' + block.length + ' entregas) — vai pro fim da rota.'
      : 'Pulado — vai pro fim da rota.', { undo: true });
    optimizeFromGps(block, { lat: target.lat, lon: target.lon }, 'local pulado');
  }
  function undo() {
    var prev = history.pop();
    if (!prev) { toast('Nada para desfazer.'); return; }
    bumpGen();
    var s = JSON.parse(prev);
    state.order = s.order; state.status = s.status;
    state.deliveredAt = s.deliveredAt || {};
    state.matrix = s.matrix || null;
    state.matrixIds = s.matrixIds || null;
    state.durations = s.durations || null;
    state.method = s.method || null;
    state.startPoint = s.startPoint || state.startPoint;
    state.startLabel = s.startLabel || state.startLabel;
    ensureOrderInvariant();
    animateNext = true;
    save(); render();
    feedback('desfazer');
    toast('Ação desfeita.');
  }
  function clearAll() {
    if (!confirm('Apagar tudo deste aparelho: rota, progresso e locais fixos ' +
        '(começo/fim, ex.: casa/galpão)?')) return;
    bumpGen();
    state = null; history = [];
    settings.startFixed = null;
    settings.endFixed = null;
    try {
      localStorage.removeItem(LS_KEY);
      localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
    } catch (e) { warnSaveFailure(); }
    mirrorToNative();
    render();
    toast('Dados apagados, incluindo os locais fixos.');
  }

  function setBusy(on, msg) {
    busy = on;
    var bar = $('busy');
    bar.textContent = msg || '';
    bar.classList.toggle('show', !!on);
  }

  /* ---------- tempo e ritmo (item 6) ---------- */
  function paceInfo() {
    var totals = remainingTotals();
    var est = Rota.estimateFinish({
      now: Date.now(),
      remainingStops: pendingIds().length,
      startedAt: state.startedAt || null,
      deliveryTimes: Object.keys(state.deliveredAt || {}).map(function (k) {
        return state.deliveredAt[k];
      }),
      travelSecondsRemaining: totals.seconds,
      defaultStopMinutes: settings.defaultStopMinutes
    });
    return { totals: totals, est: est };
  }
  function paceText() {
    var info = paceInfo();
    var est = info.est;
    if (est.basis === 'concluida') return '';
    var parts = [];
    if (est.avgMinutesPerStop != null) {
      parts.push('média ' + est.avgMinutesPerStop.toFixed(1).replace('.', ',') + ' min/parada');
    }
    if (est.pacePerHour != null) {
      parts.push('ritmo ' + est.pacePerHour.toFixed(1).replace('.', ',') + ' entregas/h');
    }
    // A previsao de termino vive na linha de progresso do topo; aqui fica
    // so o detalhe (media/ritmo), sem repetir o mesmo numero em dois lugares.
    if (!parts.length) {
      parts.push('a previsão usa o tempo padrão por parada até haver entregas suficientes');
    }
    return '⏱ ' + parts.join(' · ');
  }

  /* ---------- render ---------- */
  function mapsUrl(s) {
    return 'https://www.google.com/maps/dir/?api=1&destination=' + s.lat + ',' + s.lon + '&travelmode=driving';
  }
  function wazeUrl(s) {
    return 'https://waze.com/ul?ll=' + s.lat + ',' + s.lon + '&navigate=yes';
  }

  function stopCard(s, position, opts) {
    opts = opts || {};
    var done = !!state.status[s.id];
    var badges = '';
    if (done) badges += '<span class="badge ok">entregue</span>';

    var seqs = s.packages.map(function (p) { return p.sequence; }).filter(Boolean);
    var planilhaTxt = s.semSequencia
      ? 'Parada na planilha: sem sequência'
      : 'Parada na planilha: Stop ' + (s.subLabel || s.stopLabel);
    if (s.unitLabel) planilhaTxt += ' · ' + s.unitLabel;
    if (seqs.length) planilhaTxt += ' · Seq. ' + seqs.join(', ');
    var rotaTxt = opts.routePosition
      ? '<span class="rotapos">' + opts.routePosition + 'ª entrega da rota</span>' : '';
    var planilha = '<div class="planilha">📋 ' + esc(planilhaTxt) + rotaTxt + '</div>';
    if (opts.sameLocal && !done) {
      badges += '<span class="badge warn">mesmo local — próximo apartamento/unidade, sem navegar</span>';
    }

    var obs = s.observacoes.length
      ? '<div class="obs">⚠ ' + s.observacoes.map(esc).join(' · ') + '</div>' : '';
    var pkgs = '<div class="pkgs">' + s.packages.map(function (p) {
      var parts = ['Seq. ' + (p.sequence || '—')];
      if (p.code) parts.push(p.code);
      return '<div class="pkgrow">' + parts.map(esc).join(' · ') + '</div>';
    }).join('') + '</div>';
    var nav = done ? '' :
      '<div class="navrow">' +
        '<a class="btn maps" data-nav="maps" href="' + mapsUrl(s) + '">Google Maps' +
          (settings.navPref === 'maps' ? ' ★' : '') + '</a>' +
        '<a class="btn waze" data-nav="waze" href="' + wazeUrl(s) + '">Waze' +
          (settings.navPref === 'waze' ? ' ★' : '') + '</a>' +
      '</div>';
    var actions = '';
    if (opts.actions && !done) {
      actions = '<div class="navrow">' +
        '<button class="btn primary" data-act="deliver" data-id="' + esc(s.id) + '">✓ Entregue</button>' +
        '<button class="btn ghost" data-act="skip" data-id="' + esc(s.id) + '">Pular</button>' +
      '</div>';
    }
    return '<article class="card' + (done ? ' done' : '') + (opts.enter ? ' enter' : '') + '">' +
      '<div class="cardhead"><div class="pos">' + position + '</div>' +
      '<div class="cardtitle"><div class="addr">' + esc(s.address) + '</div>' +
      '<div class="sub">' + esc([s.bairro, s.city, s.cep].filter(Boolean).join(' · ')) + '</div></div>' +
      '<div class="pkg">' + s.packages.length + '<small>pacote' + (s.packages.length > 1 ? 's' : '') + '</small></div></div>' +
      planilha + badges + obs + pkgs + nav + actions +
      (opts.depois ? '<div class="depois">' + esc(opts.depois) + '</div>' : '') +
    '</article>';
  }

  function overlayStatus() {
    if (!bridge || !bridge.overlayStatus) return { supported: false, permission: false };
    try { return JSON.parse(bridge.overlayStatus()); }
    catch (e) { return { supported: false, permission: false }; }
  }

  function fixedPointText(p) {
    if (!p) return 'não definido';
    return (p.label || 'local fixo') + ' (' + p.lat.toFixed(5) + ', ' + p.lon.toFixed(5) + ')';
  }

  function settingsHtml() {
    var ov = overlayStatus();
    var overlayBlock;
    if (!ov.supported) {
      overlayBlock = '<p class="hint">Botão flutuante: só no app Android.</p>';
    } else if (!ov.permission) {
      overlayBlock =
        '<p class="hint">Fica sobre o Maps/Waze: você toca em “✓ Entregue → próxima” ' +
        'sem voltar pro VaiNaOrdem. O Android pede a permissão de ' +
        '<strong>desenhar sobre outros apps</strong>.</p>' +
        '<button class="btn small" id="overlayPermBtn">Permitir botão flutuante</button>';
    } else {
      overlayBlock =
        '<p class="hint">Aparece ao sair do app com uma rota ativa. Toque marca entregue e ' +
        'já abre a próxima parada — outra unidade no mesmo prédio só atualiza o botão, sem ' +
        'reabrir a navegação. Arraste pra mover; toque longo abre o VaiNaOrdem.</p>' +
        '<button class="btn small ' + (settings.overlayEnabled ? 'danger' : '') + '" id="overlayToggleBtn">' +
        (settings.overlayEnabled ? 'Desativar botão flutuante' : 'Ativar botão flutuante') + '</button>';
    }
    // navegacao preferida mora junto do flutuante (e quem a usa)
    overlayBlock += '<p class="hint" style="margin-top:14px">' +
      (ov.supported
        ? 'O botão flutuante abre a próxima parada em:'
        : 'Navegação preferida (★ no cartão da entrega):') +
      '</p><div class="navrow">' +
      '<button class="btn small maps" data-setnav="maps">Google Maps' + (settings.navPref === 'maps' ? ' ★' : '') + '</button>' +
      '<button class="btn small waze" data-setnav="waze">Waze' + (settings.navPref === 'waze' ? ' ★' : '') + '</button>' +
      '</div>';

    var paceDetail = state && pendingIds().length
      ? '<p class="hint">' + esc(paceText()) + '</p>' : '';

    return '<h2 class="section">Botão flutuante</h2>' +
      '<article class="card">' + overlayBlock + '</article>' +

      '<h2 class="section">Onde começo / onde termino</h2>' +
      '<article class="card">' +
        '<p class="hint"><strong>Começo:</strong> ' + esc(fixedPointText(settings.startFixed)) + '<br>' +
        '<strong>Fim:</strong> ' + esc(fixedPointText(settings.endFixed)) + '</p>' +
        '<div class="navrow">' +
          '<button class="btn small ghost" data-fixed="start-here">Começo = onde estou</button>' +
          '<button class="btn small ghost" data-fixed="end-here">Fim = onde estou</button>' +
        '</div>' +
        '<div class="navrow">' +
          '<button class="btn small ghost" data-fixed="start-clear">Limpar começo</button>' +
          '<button class="btn small ghost" data-fixed="end-clear">Limpar fim</button>' +
        '</div>' +
        '<label class="check"><input type="checkbox" id="useFixedStart" ' +
          (settings.useFixedStart ? 'checked' : '') + '> Começar do local fixo ao importar ' +
          '(senão, da sua localização)</label>' +
        '<p class="hint">Com chegada fixa, a rota termina nela.</p>' +
        '<details class="advanced"><summary>Opções avançadas</summary>' +
          '<div class="manual">' +
            '<input id="manualLat" inputmode="decimal" placeholder="Latitude (ex.: -22.3700)">' +
            '<input id="manualLon" inputmode="decimal" placeholder="Longitude (ex.: -41.7800)">' +
          '</div>' +
          '<div class="navrow">' +
            '<button class="btn small ghost" data-fixed="start-manual">Salvar como começo</button>' +
            '<button class="btn small ghost" data-fixed="end-manual">Salvar como fim</button>' +
          '</div>' +
          '<p class="hint">Tempo padrão por parada, usado na previsão antes de medir seu ritmo:</p>' +
          '<div class="manual"><input id="stopMinutes" type="number" min="0" max="30" step="0.5" value="' +
            esc(settings.defaultStopMinutes) + '"><span class="unit">min/parada</span></div>' +
          '<button class="btn small ghost" id="stopMinutesBtn">Salvar</button>' +
        '</details>' +
      '</article>' +

      '<h2 class="section">Imprimir</h2>' +
      '<article class="card">' +
      '<div class="navrow">' +
        '<button class="btn small" data-print="rota">🖨 Rota na ordem</button>' +
        '<button class="btn small" data-print="carregamento">🖨 Carregamento</button>' +
      '</div>' +
      '<p class="hint" style="margin-top:10px">Impressora ou PDF pelo sistema, com ' +
      'caixinhas pra marcar à mão. Só a folha pedida é impressa.</p></article>' +

      '<h2 class="section">Aparência e som</h2>' +
      '<article class="card">' +
        '<div class="seg" role="group" aria-label="Aparência">' +
          '<button data-theme-set="auto"' + (settings.theme === 'auto' ? ' class="active"' : '') + '>Automático</button>' +
          '<button data-theme-set="light"' + (settings.theme === 'light' ? ' class="active"' : '') + '>Claro</button>' +
          '<button data-theme-set="dark"' + (settings.theme === 'dark' ? ' class="active"' : '') + '>Escuro</button>' +
        '</div>' +
        '<label class="check"><input type="checkbox" id="soundToggle" ' +
          (settings.soundEnabled ? 'checked' : '') + '> Som de confirmação ao entregar, pular e concluir</label>' +
        paceDetail +
      '</article>' +

      '<h2 class="section">Sobre</h2>' +
      '<article class="card">' +
        '<p class="hint">VaiNaOrdem · sua planilha vira rota. Você só entrega.</p>' +
        '<nav class="aboutlinks" aria-label="Links oficiais" style="justify-content:flex-start;margin-top:4px">' +
          '<a href="links.html">Todos os links</a>' +
          '<a href="https://github.com/Sircht/vainaordem/releases/latest">APK Android</a>' +
          '<a href="https://github.com/Sircht/vainaordem">GitHub</a>' +
          '<a href="https://www.instagram.com/vainaordem/">Instagram</a>' +
        '</nav>' +
      '</article>' +

      (state
        ? '<button class="btn small ghost" id="importBtn2" style="width:100%;margin-top:18px">' +
            'Importar outra planilha</button>' +
          '<button class="danger-link" id="clearBtn">Apagar tudo (rota e locais fixos)</button>'
        : '');
  }

  function problemsHtml() {
    if (!state || !state.problems || !state.problems.length) return '';
    var items = state.problems.map(function (p) {
      var head = [];
      if (p.linha) head.push('Linha ' + p.linha);
      if (p.codigo) head.push(p.codigo);
      return '<div class="pkgrow">' +
        (head.length ? '<strong>' + esc(head.join(' · ')) + '</strong> — ' : '') +
        esc(p.motivo) +
        (p.endereco ? '<br>' + esc(p.endereco) : '') + '</div>';
    }).join('');
    return '<details class="problems"><summary>⚠ ' + state.problems.length +
      ' item(ns) para revisar da importação</summary>' +
      '<div class="pkgs">' + items + '</div></details>';
  }

  function render() {
    var has = !!state;
    $('empty').style.display = has || tab === 'ajustes' ? 'none' : 'block';
    $('main').style.display = has || tab === 'ajustes' ? 'block' : 'none';
    $('tabs').style.display = 'flex';
    document.querySelectorAll('#tabs button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    if (!has) {
      $('progressStrip').classList.remove('show');
      $('view').innerHTML = tab === 'ajustes' ? settingsHtml() : '';
      bindSettings();
      return;
    }

    var pend = pendingIds(), done = deliveredIds();
    // Linha unica de progresso: absorve resumo + metodo + ritmo + km.
    var totals = remainingTotals();
    var info = paceInfo();
    var progressTxt;
    if (!pend.length) {
      progressTxt = done.length + ' de ' + state.stops.length + ' · rota concluída 🎉';
    } else {
      progressTxt = done.length + ' de ' + state.stops.length +
        ' · faltam ' + fmtKm(totals.km) +
        ' · acaba ~' + fmtHora(info.est.etaMs) +
        (state.method === 'linha-reta' ? ' · ordem direta' : '');
    }
    $('progressText').textContent = progressTxt;
    $('progressStrip').classList.add('show');
    var pct = state.stops.length ? Math.round(done.length * 100 / state.stops.length) : 0;
    $('progress').style.width = pct + '%';

    var view = $('view');
    if (tab === 'proxima') {
      if (!pend.length) {
        view.innerHTML = '<div class="finished">🎉<h2>Rota concluída!</h2><p>Todas as ' +
          state.stops.length + ' entregas foram feitas.</p></div>';
      } else {
        var current = stopById(pend[0]);
        var next = pend[1] ? stopById(pend[1]) : null;
        var sameLocalNow = done.map(stopById).some(function (s) {
          return Rota.sameLocation(s, current);
        });
        view.innerHTML = problemsHtml() +
          '<h2 class="section">Próxima entrega</h2>' +
          stopCard(current, done.length + 1, {
            actions: true, routePosition: done.length + 1, sameLocal: sameLocalNow,
            enter: animateNext, depois: depoisText(current, next)
          });
        animateNext = false;
      }
    } else if (tab === 'paradas') {
      var html = '<h2 class="section">Paradas na ordem (' + pend.length + ' restantes)</h2>';
      pend.forEach(function (id, i) {
        var s = stopById(id);
        var prev = i > 0 ? stopById(pend[i - 1]) : null;
        html += stopCard(s, done.length + i + 1, {
          actions: expandedId === id, routePosition: done.length + i + 1,
          sameLocal: prev ? Rota.sameLocation(prev, s) : false
        });
        html += '<button class="expand" data-act="expand" data-id="' + esc(id) + '">' +
          (expandedId === id ? 'Fechar ações' : 'Entregue / Pular…') + '</button>';
      });
      if (done.length) {
        html += '<h2 class="section">Já entregues (' + done.length + ')</h2>';
        done.forEach(function (id) { html += stopCard(stopById(id), '✓', {}); });
      }
      view.innerHTML = html;
    } else if (tab === 'carregamento') {
      var rev = pend.slice().reverse();
      var h = '<h2 class="section">Ordem de carregamento</h2>' +
        '<p class="hint">Coloque no veículo nesta ordem: a última entrega entra primeiro (fundo do baú) e a primeira fica por cima.</p>';
      rev.forEach(function (id, i) {
        h += stopCard(stopById(id), i + 1, { routePosition: done.length + (pend.length - i) });
      });
      view.innerHTML = h || '<p class="hint">Nada para carregar.</p>';
    } else if (tab === 'ajustes') {
      view.innerHTML = problemsHtml() + settingsHtml();
      bindSettings();
    }
    window.scrollTo(0, 0);
  }

  /* ---------- imprimir (item 2 da 1.4) ---------- */
  function printItem(s, pos) {
    return {
      pos: pos,
      stopText: pointLabel(s),
      sequences: s.packages.map(function (p) { return p.sequence; }).filter(Boolean),
      codes: s.codes || [],
      address: s.address,
      bairroCityCep: [s.bairro, s.city, s.cep].filter(Boolean).join(' · '),
      observacoes: s.observacoes || [],
      packages: s.packages.length,
      done: !!state.status[s.id]
    };
  }
  function printRoute(kind) {
    if (!state) { toast('Importe uma planilha antes de imprimir.'); return; }
    var pend = pendingIds(), done = deliveredIds();
    var totals = remainingTotals();
    var info = paceInfo();
    var summary = (state.totalPlanilha > state.totalPacotes
        ? state.totalPacotes + ' de ' + state.totalPlanilha + ' pacotes importados'
        : state.totalPacotes + ' pacotes') +
      ' · ' + state.stops.length + ' paradas · ' +
      (state.totalStops || 0) + ' Stops da planilha · ' + pend.length + ' restantes · ' +
      fmtKm(totals.km) + ' restantes' +
      (info.est.basis !== 'concluida'
        ? ' · previsão de término às ' + fmtHora(info.est.etaMs) + ' (estimativa)' : '');
    var routeItems = pend.map(function (id, i) {
      return printItem(stopById(id), done.length + i + 1);
    });
    var loadingItems = pend.slice().reverse().map(function (id, i) {
      return printItem(stopById(id), i + 1);
    });
    var now = new Date();
    var dateLabel = ('0' + now.getDate()).slice(-2) + '/' +
      ('0' + (now.getMonth() + 1)).slice(-2) + '/' + now.getFullYear() +
      ' ' + fmtHora(now.getTime());
    var html = Rota.buildPrintHtml({
      dateLabel: dateLabel,
      summary: summary,
      first: kind === 'carregamento' ? 'carregamento' : 'rota',
      routeItems: routeItems,
      loadingItems: loadingItems
    });
    if (bridge && bridge.printHtml) {
      bridge.printHtml(html, 'VaiNaOrdem — ' +
        (kind === 'carregamento' ? 'carregamento' : 'rota') + ' ' + dateLabel);
    } else {
      // Web: a folha vai isolada num iframe (CSS proprio, P&B) e o
      // navegador imprime/salva em PDF. Sem popup, sem poluir a tela.
      var frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
      document.body.appendChild(frame);
      var cleanup = function () {
        setTimeout(function () { frame.remove(); }, 500);
      };
      frame.onload = function () {
        try {
          frame.contentWindow.addEventListener('afterprint', cleanup);
          frame.contentWindow.focus();
          frame.contentWindow.print();
          setTimeout(cleanup, 60000); // rede de seguranca
        } catch (e) {
          cleanup();
          toast('Não consegui abrir a impressão neste navegador.');
        }
      };
      frame.srcdoc = html;
    }
  }

  /* ---------- ajustes ---------- */
  function bindSettings() {
    var permBtn = $('overlayPermBtn');
    if (permBtn) permBtn.addEventListener('click', function () {
      if (bridge && bridge.requestOverlayPermission) bridge.requestOverlayPermission();
    });
    var toggleBtn = $('overlayToggleBtn');
    if (toggleBtn) toggleBtn.addEventListener('click', function () {
      settings.overlayEnabled = !settings.overlayEnabled;
      saveSettings();
      if (bridge && bridge.setOverlayEnabled) bridge.setOverlayEnabled(settings.overlayEnabled);
      toast(settings.overlayEnabled
        ? 'Botão flutuante ativado. Ele aparece ao sair do app com rota ativa.'
        : 'Botão flutuante desativado.');
      render();
    });
    document.querySelectorAll('[data-setnav]').forEach(function (b) {
      b.addEventListener('click', function () {
        settings.navPref = b.dataset.setnav;
        saveSettings(); render();
      });
    });
    document.querySelectorAll('[data-fixed]').forEach(function (b) {
      b.addEventListener('click', function () { fixedAction(b.dataset.fixed); });
    });
    var useFixed = $('useFixedStart');
    if (useFixed) useFixed.addEventListener('change', function () {
      bumpGen();
      settings.useFixedStart = useFixed.checked;
      saveSettings();
    });
    var soundToggle = $('soundToggle');
    if (soundToggle) soundToggle.addEventListener('change', function () {
      settings.soundEnabled = soundToggle.checked;
      saveSettings();
      if (settings.soundEnabled) feedback('entregue'); // previa
    });
    document.querySelectorAll('[data-theme-set]').forEach(function (b) {
      b.addEventListener('click', function () {
        settings.theme = b.dataset.themeSet;
        saveSettings();
        applyTheme();
        render();
      });
    });
    var importBtn2 = $('importBtn2');
    if (importBtn2) importBtn2.addEventListener('click', function () { $('fileInput').click(); });
    var clearBtn = $('clearBtn');
    if (clearBtn) clearBtn.addEventListener('click', clearAll);
    var smBtn = $('stopMinutesBtn');
    if (smBtn) smBtn.addEventListener('click', function () {
      var v = parseFloat($('stopMinutes').value);
      if (isFinite(v) && v > 0 && v <= 30) {
        settings.defaultStopMinutes = v;
        saveSettings(); render();
        toast('Tempo por parada salvo: ' + v + ' min.');
      }
    });
  }

  function fixedAction(kind) {
    bumpGen();
    function done(msg, optimizeFrom) {
      saveSettings(); render(); toast(msg);
      if (state && pendingIds().length && optimizeFrom) {
        optimizePending(optimizeFrom.point, optimizeFrom.label, null);
      }
    }
    var currentStart = function () {
      return {
        point: state.startPoint || defaultStart().point,
        label: state.startLabel || 'onde você está'
      };
    };
    if (kind === 'start-clear') {
      settings.startFixed = null;
      return done('Partida fixa limpa.', null);
    }
    if (kind === 'end-clear') {
      settings.endFixed = null;
      return done('Chegada fixa limpa.', state ? currentStart() : null);
    }
    if (kind === 'start-manual' || kind === 'end-manual') {
      var parseCoord = function (v) {
        var text = String(v || '').trim().replace(/\s/g, '');
        if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(text)) return null;
        return Number(text.replace(',', '.'));
      };
      var lat = parseCoord($('manualLat').value);
      var lon = parseCoord($('manualLon').value);
      var point = { lat: lat, lon: lon, label: kind === 'start-manual' ? 'partida fixa' : 'chegada fixa' };
      if (!Rota.validPoint(point)) {
        toast('Coordenadas inválidas.');
        return;
      }
      if (kind === 'start-manual') {
        settings.startFixed = point;
        return done('Local salvo.', settings.useFixedStart
          ? { point: point, label: point.label } : null);
      }
      settings.endFixed = point;
      return done('Local salvo.', state ? currentStart() : null);
    }
    setBusy(true, 'Pegando sua localização…');
    var gen = opGen;
    getLocation(8000).then(function (p) {
      if (gen !== opGen) return;
      setBusy(false);
      var ageMs = Date.now() - (p.timestamp || 0);
      if ((p.accuracy != null && p.accuracy > 150) || ageMs > 30000) {
        toast('Localização fraca agora; local não salvo.');
        return;
      }
      var point = {
        lat: p.lat, lon: p.lon,
        label: kind === 'start-here' ? 'partida fixa' : 'chegada fixa'
      };
      if (kind === 'start-here') {
        settings.startFixed = point;
        done('Partida fixa salva onde você está.', settings.useFixedStart
          ? { point: point, label: point.label } : null);
      } else {
        settings.endFixed = point;
        done('Chegada fixa salva onde você está.', state ? currentStart() : null);
      }
    }).catch(function () {
      if (gen !== opGen) return;
      setBusy(false);
      toast('Não consegui sua localização agora.');
    });
  }

  /* ---------- eventos ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    load();
    render();
    if (loadWarning) toast(loadWarning, { duration: 9000 });
    mirrorToNative();
    checkPendingImport();
    pullNativeState();

    $('fileInput').addEventListener('change', function (ev) {
      var f = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (f) importFile(f);
    });
    $('importBtn').addEventListener('click', function () { $('fileInput').click(); });
    $('reoptBtn').addEventListener('click', function () {
      if (state && !busy) {
        bumpGen();
        optimizeFromGps(null, state.startPoint, state.startLabel || 'onde você está');
      }
    });
    $('toastUndo').addEventListener('click', function () {
      $('toast').classList.remove('show', 'with-undo');
      toastUndoActive = false;
      undo();
    });
    document.querySelectorAll('#tabs button').forEach(function (b) {
      b.addEventListener('click', function () { tab = b.dataset.tab; render(); });
    });
    $('view').addEventListener('click', function (ev) {
      var printBtn = ev.target.closest('[data-print]');
      if (printBtn) { printRoute(printBtn.dataset.print); return; }
      var nav = ev.target.closest('[data-nav]');
      if (nav) {
        // lembra o app de navegacao usado (padrao do flutuante)
        if (settings.navPref !== nav.dataset.nav) {
          settings.navPref = nav.dataset.nav;
          saveSettings();
        }
        return; // deixa o link abrir (a camada nativa intercepta)
      }
      var btn = ev.target.closest('[data-act]');
      if (!btn || busy) return;
      var id = btn.dataset.id;
      if (btn.dataset.act === 'deliver') markDelivered(id);
      else if (btn.dataset.act === 'skip') skip(id);
      else if (btn.dataset.act === 'expand') { expandedId = expandedId === id ? null : id; render(); }
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
      document.addEventListener(ev, function (e) {
        e.preventDefault();
        document.body.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      document.addEventListener(ev, function (e) {
        e.preventDefault();
        if (ev === 'drop' || e.relatedTarget === null) {
          document.body.classList.remove('dragover');
        }
      });
    });
    document.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) importFile(f);
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { pullNativeState(); checkPendingImport(); if (tab === 'ajustes') render(); }
    });
    window.addEventListener('focus', function () { pullNativeState(); });
  });
})();
