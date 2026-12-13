/* VaiNaOrdem - logica de importacao, agrupamento e otimizacao (sem dependencias de UI).
   Funciona no WebView (window.Rota) e em node (module.exports) para testes. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Rota = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function norm(s) {
    return String(s == null ? '' : s).trim().toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  var ALIASES = {
    sequence: ['sequence', 'sequencia', 'seq'],
    stop: ['stop', 'parada'],
    code: ['spx tn', 'codigo', 'code', 'tracking', 'rastreio', 'tn'],
    address: ['destination address', 'endereco', 'address', 'destination'],
    bairro: ['bairro', 'district', 'neighborhood'],
    city: ['city', 'cidade'],
    cep: ['zipcode/postal code', 'zipcode', 'postal code', 'cep'],
    lat: ['latitude', 'lat'],
    lon: ['longitude', 'lon', 'lng', 'long']
  };

  function findColumns(header) {
    var cols = {};
    var normalized = header.map(norm);
    Object.keys(ALIASES).forEach(function (key) {
      for (var i = 0; i < normalized.length; i++) {
        if (ALIASES[key].indexOf(normalized[i]) >= 0) { cols[key] = i; break; }
      }
    });
    return cols;
  }

  function toNumber(v) {
    if (v == null || v === '' || v === '-') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var text = String(v).trim().replace(/\s/g, '');
    // Estrito: "22 graus" e "-22.4.5" nao viram coordenada parcial.
    if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(text)) return null;
    var n = Number(text.replace(',', '.'));
    return isFinite(n) ? n : null;
  }

  function normalizeStopLabel(v) {
    var text = clean(v);
    if (/^[+-]?\d+$/.test(text)) return String(parseInt(text, 10));
    return text;
  }

  function validPoint(p) {
    return !!p && typeof p.lat === 'number' && typeof p.lon === 'number' &&
      isFinite(p.lat) && isFinite(p.lon) &&
      Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 &&
      !(p.lat === 0 && p.lon === 0);
  }

  /* CSV brasileiro (separador ; e decimal com virgula) sem deixar o
     SheetJS transformar -22,37 em -2237. Tambem aceita virgula como
     separador, aspas e CRLF. Retorna linhas de strings. */
  function parseCsv(text) {
    var src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    var firstLine = src.split(/\r?\n/, 1)[0] || '';
    var semi = (firstLine.match(/;/g) || []).length;
    var comma = (firstLine.match(/,/g) || []).length;
    var delim = semi >= comma ? ';' : ',';
    var rows = [], row = [], field = '', quoted = false;
    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else quoted = false;
        } else field += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === delim) {
        row.push(field); field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i++;
        row.push(field); field = '';
        rows.push(row); row = [];
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  function clean(v) {
    var s = String(v == null ? '' : v).trim();
    return s === '-' ? '' : s;
  }

  function observacaoDoEndereco(address) {
    var parts = String(address || '').split(',');
    if (parts.length > 2) return parts.slice(2).join(',').trim();
    return '';
  }

  /* Endereco completo normalizado para agrupar: minusculas, sem acento,
     pontuacao vira espaco. Dois pacotes so ficam no mesmo ponto de entrega
     se o endereco completo (com apartamento/casa/loja) for o mesmo. */
  var ADDRESS_ALIASES = {
    r: 'rua', rua: 'rua', av: 'avenida', avenida: 'avenida',
    rod: 'rodovia', rodovia: 'rodovia', estr: 'estrada', estrada: 'estrada',
    trav: 'travessa', travessa: 'travessa', pca: 'praca', praca: 'praca',
    apto: 'apto', apartamento: 'apto', apt: 'apto', ap: 'apto'
  };
  function normAddress(address) {
    var tokens = norm(address).replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
      .filter(Boolean);
    var out = [];
    tokens.forEach(function (token) {
      var joined = token.match(/^(apto|apartamento|apt|ap|casa|loja|bloco|lote|sala)(\d+[a-z]?)$/);
      if (joined) {
        out.push(ADDRESS_ALIASES[joined[1]] || joined[1]);
        out.push(joined[2].replace(/^0+(?=\d)/, ''));
        return;
      }
      token = ADDRESS_ALIASES[token] || token;
      if (/^\d+$/.test(token)) token = token.replace(/^0+(?=\d)/, '');
      out.push(token);
    });
    return out.join(' ');
  }

  function hashStr(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  /* Unidade extraida do endereco: "Apto 204", "Casa 9", "Loja 4",
     "Bloco 2", "Lote 7", "Sala 101" (combina se houver mais de uma,
     ex.: "Bloco 2 · Apto 204"). Retorna '' se nao identificar. */
  var UNIT_PATTERNS = [
    { re: /\b(?:apto|apartamento|apt|ap)\.?\s*(\d+[a-z]?)/i, label: 'Apto' },
    { re: /\bcasa\s*(\d+[a-z]?)/i, label: 'Casa' },
    { re: /\bloja\s*(\d+[a-z]?)/i, label: 'Loja' },
    { re: /\b(?:bloco|bl)\.?\s*([a-z0-9]+)/i, label: 'Bloco' },
    { re: /\blote\s*([a-z0-9]+)/i, label: 'Lote' },
    { re: /\bsala\s*(\d+[a-z]?)/i, label: 'Sala' }
  ];
  function unitLabel(address) {
    var text = norm(address);
    var found = [];
    UNIT_PATTERNS.forEach(function (p) {
      var m = text.match(p.re);
      if (m) {
        var num = m[1].replace(/^0+(?=\d)/, '');
        found.push({ at: m.index, text: p.label + ' ' + num.toUpperCase() });
      }
    });
    found.sort(function (a, b) { return a.at - b.at; });
    return found.map(function (f) { return f.text; }).join(' · ');
  }

  /* Chave do local fisico: coordenada arredondada (~1 m). Pontos com a
     mesma chave sao o mesmo predio/portao. */
  function locationKey(point) {
    return point.lat.toFixed(5) + ',' + point.lon.toFixed(5);
  }

  /* rows: array de arrays, primeira linha = cabecalho.
     Retorna { stops, totalPacotes, problems } ou lanca Error com mensagem clara. */
  var MAX_IMPORT_ROWS = 5000;

  function parseRows(rows) {
    if (!rows || !rows.length) throw new Error('A planilha está vazia.');
    if (rows.length > MAX_IMPORT_ROWS + 1) {
      throw new Error('Planilha grande demais: ' + (rows.length - 1) +
        ' linhas (limite de ' + MAX_IMPORT_ROWS + '). Divida a rota e importe em partes.');
    }
    var header = rows[0] || [];
    var cols = findColumns(header);
    var missing = [];
    if (cols.address == null) missing.push('Destination Address');
    if (cols.lat == null) missing.push('Latitude');
    if (cols.lon == null) missing.push('Longitude');
    if (missing.length) {
      throw new Error('Não encontrei as colunas ' + missing.join(', ') +
        ' na planilha. Colunas encontradas: ' + header.filter(Boolean).join(' | '));
    }

    var packages = [];
    var problems = [];
    var totalPlanilha = 0;
    var seenExact = {};
    var seenCode = {};
    for (var r = 1; r < rows.length; r++) {
      var row = rows[r] || [];
      var isEmpty = row.every(function (c) { return c == null || String(c).trim() === ''; });
      if (isEmpty) continue;
      totalPlanilha++;
      var address = clean(row[cols.address]);
      var code = cols.code != null ? clean(row[cols.code]) : '';
      var lat = toNumber(row[cols.lat]);
      var lon = toNumber(row[cols.lon]);
      var problem = function (motivo, tipo) {
        problems.push({
          linha: r + 1, codigo: code, endereco: address,
          motivo: motivo, tipo: tipo || 'excluido'
        });
      };
      if (!address) {
        problem('endereço vazio');
        continue;
      }
      if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        problem('sem coordenada válida');
        continue;
      }
      if (lat === 0 && lon === 0) {
        problem('coordenada 0,0 (provável erro de geocodificação)');
        continue;
      }
      // Faixa brasileira invertida: latitude com cara de longitude e vice-versa.
      if (lat >= -74 && lat <= -32 && lon >= -34 && lon <= 6) {
        problem('latitude/longitude provavelmente trocadas');
        continue;
      }
      var sequence = cols.sequence != null ? normalizeStopLabel(row[cols.sequence]) : '';
      var stop = cols.stop != null ? normalizeStopLabel(row[cols.stop]) : '';
      var exactKey = [sequence, stop, code, normAddress(address), lat, lon].join('|');
      if (seenExact[exactKey]) {
        problem('pacote duplicado (mesma linha da ' + seenExact[exactKey] + ')', 'alerta');
      } else {
        seenExact[exactKey] = r + 1;
      }
      if (code) {
        if (seenCode[code] && seenCode[code] !== r + 1) {
          problem('código duplicado (também na linha ' + seenCode[code] + ')', 'alerta');
        } else {
          seenCode[code] = r + 1;
        }
      }
      packages.push({
        linha: r + 1,
        sequence: sequence,
        stop: stop,
        code: code,
        address: address,
        bairro: cols.bairro != null ? clean(row[cols.bairro]) : '',
        city: cols.city != null ? clean(row[cols.city]) : '',
        cep: cols.cep != null ? clean(row[cols.cep]) : '',
        lat: lat, lon: lon
      });
    }
    if (!packages.length) {
      throw new Error('Nenhuma entrega válida encontrada na planilha' +
        (problems.length ? ' (' + problems.length + ' linha(s) com problema).' : '.'));
    }
    // Ponto muito longe do agrupamento principal: entra na rota, mas
    // fica marcado para revisão em vez de ser aceito calado.
    if (packages.length >= 5) {
      var lats = packages.map(function (p) { return p.lat; }).sort(function (a, b) { return a - b; });
      var lons = packages.map(function (p) { return p.lon; }).sort(function (a, b) { return a - b; });
      var center = {
        lat: lats[Math.floor(lats.length / 2)],
        lon: lons[Math.floor(lons.length / 2)]
      };
      packages.forEach(function (p) {
        var d = haversineKm(center, p);
        if (d > 75) {
          problems.push({
            linha: p.linha, codigo: p.code, endereco: p.address,
            motivo: 'coordenada a ' + Math.round(d) + ' km do restante da rota, confira',
            tipo: 'alerta'
          });
        }
      });
    }
    var stops = groupStops(packages);
    stops.forEach(function (s) {
      if (!s.coordinateConflict) return;
      s.packages.forEach(function (p) {
        problems.push({
          linha: p.linha, codigo: p.code, endereco: p.address,
          motivo: 'mesmo Stop/endereço com coordenadas divergentes, ponto separado para revisão',
          tipo: 'alerta'
        });
      });
    });
    var stopLabels = {};
    packages.forEach(function (p) { if (p.stop !== '') stopLabels[p.stop] = true; });
    return {
      stops: stops,
      totalPacotes: packages.length,
      totalPlanilha: totalPlanilha,
      totalStops: Object.keys(stopLabels).length,
      problems: problems
    };
  }

  /* Agrupa pacotes em PONTOS DE ENTREGA: Stop + endereco completo
     normalizado (com apartamento/casa/loja). Um Stop com varios
     apartamentos vira varios pontos (Stop 18A, 18B, 18C...), cada um
     com sua unidade; pacotes so ficam juntos se o endereco completo
     for identico. Pacote sem Stop continua ponto proprio. */
  function subLabelSuffix(idx) {
    var suffix = '';
    var n = idx;
    do {
      suffix = String.fromCharCode(65 + (n % 26)) + suffix;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return suffix;
  }

  function groupStops(packages) {
    var byKey = {};
    var stops = [];
    packages.forEach(function (p) {
      p.stop = normalizeStopLabel(p.stop);
      var hasStop = p.stop !== '';
      var addrKey = normAddress(p.address);
      var baseKey = hasStop ? 'pt:' + p.stop + ':' + hashStr(addrKey) : 'sem:' + p.linha;
      var candidates = byKey[baseKey] || (byKey[baseKey] = []);
      // Mesmo Stop+endereço, mas coordenada divergente (>150 m): não funde
      // num ponto médio inexistente; separa e marca conflito.
      var stop = null;
      for (var ci = 0; ci < candidates.length; ci++) {
        if (haversineKm(candidates[ci].packages[0], p) <= 0.15) {
          stop = candidates[ci];
          break;
        }
      }
      var key = baseKey;
      if (!stop) {
        if (candidates.length) {
          key = baseKey + '#' + (candidates.length + 1);
          candidates.forEach(function (c) { c.coordinateConflict = true; });
        }
        var num = hasStop ? toNumber(p.stop) : null;
        stop = {
          id: key,
          stopLabel: hasStop ? p.stop : null,
          stopNum: num,
          semSequencia: !hasStop,
          subLabel: null,
          unitLabel: unitLabel(p.address),
          packages: [],
          lat: 0, lon: 0,
          address: p.address, bairro: p.bairro, city: p.city, cep: p.cep,
          codes: [], observacoes: [], sequences: []
        };
        if (candidates.length) stop.coordinateConflict = true;
        candidates.push(stop);
        stops.push(stop);
      }
      stop.packages.push(p);
      if (p.code) stop.codes.push(p.code);
      if (p.sequence) stop.sequences.push(p.sequence);
      var obs = observacaoDoEndereco(p.address);
      if (obs && stop.observacoes.indexOf(obs) < 0) stop.observacoes.push(obs);
    });
    stops.forEach(function (s) {
      var lats = s.packages.map(function (p) { return p.lat; }).sort(function (a, b) { return a - b; });
      var lons = s.packages.map(function (p) { return p.lon; }).sort(function (a, b) { return a - b; });
      var mid = Math.floor(s.packages.length / 2);
      s.lat = s.packages.length % 2 ? lats[mid] : (lats[mid - 1] + lats[mid]) / 2;
      s.lon = s.packages.length % 2 ? lons[mid] : (lons[mid - 1] + lons[mid]) / 2;
      s.locationKey = locationKey(s);
      // endereco mais comum entre os pacotes do ponto (variacoes de grafia)
      var freq = {};
      s.packages.forEach(function (p) { freq[p.address] = (freq[p.address] || 0) + 1; });
      s.address = Object.keys(freq).sort(function (a, b) { return freq[b] - freq[a]; })[0];
      if (!s.unitLabel) s.unitLabel = unitLabel(s.address);
    });
    function minSequence(s) {
      var nums = s.packages.map(function (p) { return toNumber(p.sequence); })
        .filter(function (n) { return n != null; });
      return nums.length ? Math.min.apply(null, nums) : Infinity;
    }
    // ordem original da planilha: Stops numerados em ordem; dentro do Stop,
    // pontos pela menor Sequence; sem sequencia no fim
    stops.sort(function (a, b) {
      if (a.semSequencia && b.semSequencia) return a.packages[0].linha - b.packages[0].linha;
      if (a.semSequencia) return 1;
      if (b.semSequencia) return -1;
      if (a.stopNum != null && b.stopNum != null && a.stopNum !== b.stopNum) {
        return a.stopNum - b.stopNum;
      }
      var cmp = String(a.stopLabel).localeCompare(String(b.stopLabel));
      if (cmp) return cmp;
      var sa = minSequence(a), sb = minSequence(b);
      if (sa !== sb) return sa - sb;
      return a.packages[0].linha - b.packages[0].linha;
    });
    // subidentificacao estavel dentro do Stop: 18A, 18B, 18C (so quando o
    // Stop tem mais de um ponto; na ordem das Sequences)
    var perStop = {};
    stops.forEach(function (s) {
      if (!s.semSequencia) perStop[s.stopLabel] = (perStop[s.stopLabel] || 0) + 1;
    });
    var seen = {};
    stops.forEach(function (s, i) {
      s.ordemOriginal = i;
      if (!s.semSequencia && perStop[s.stopLabel] > 1) {
        var idx = seen[s.stopLabel] || 0;
        seen[s.stopLabel] = idx + 1;
        s.subLabel = s.stopLabel + subLabelSuffix(idx);
      }
    });
    return stops;
  }


  /* ---------- enderecos digitados (sem planilha) ---------- */
  var MAX_MANUAL = 100; // teto tecnico de enderecos digitados por rota

  /* Um endereco por linha. Aceita lista colada do WhatsApp ou do papel,
     com numeracao ou marcador na frente de cada linha. */
  function parseManualAddresses(text) {
    return String(text == null ? '' : text).split(/\r?\n/)
      .map(function (line) {
        return line.trim()
          .replace(/^[-*\u2022]\s+/, '')
          .replace(/^\d+\s*[.)-]\s+/, '')
          .trim();
      })
      .filter(Boolean)
      .slice(0, MAX_MANUAL);
  }

  /* Monta paradas no mesmo formato da planilha a partir de enderecos ja
     localizados ({address, lat, lon, bairro, city, cep}). Endereco igual
     no mesmo ponto vira uma parada com mais de um pacote. Item sem
     coordenada valida vira problema e nao trava os demais. */
  function buildManualStops(entries) {
    var stops = [], byKey = {}, problems = [], total = 0;
    (Array.isArray(entries) ? entries : []).slice(0, MAX_MANUAL)
      .forEach(function (e, i) {
        var address = clean(e && e.address);
        var point = { lat: e && e.lat, lon: e && e.lon };
        if (!address || !validPoint(point)) {
          problems.push({
            linha: i + 1, codigo: '', endereco: address,
            motivo: !address ? 'endereço vazio' : 'endereço não localizado',
            tipo: 'excluido'
          });
          return;
        }
        total++;
        var key = 'manual:' + hashStr(normAddress(address) + '|' + locationKey(point));
        var stop = byKey[key];
        if (!stop) {
          stop = {
            id: key, stopLabel: null, stopNum: null, semSequencia: true,
            manual: true, subLabel: null, unitLabel: unitLabel(address),
            packages: [], lat: point.lat, lon: point.lon,
            address: address, bairro: clean(e.bairro), city: clean(e.city),
            cep: clean(e.cep), codes: [], observacoes: [], sequences: [],
            ordemOriginal: stops.length, locationKey: locationKey(point)
          };
          var obs = observacaoDoEndereco(address);
          if (obs) stop.observacoes.push(obs);
          byKey[key] = stop;
          stops.push(stop);
        }
        stop.packages.push({
          linha: i + 1, sequence: '', stop: '', code: '', address: address,
          bairro: stop.bairro, city: stop.city, cep: stop.cep,
          lat: point.lat, lon: point.lon
        });
      });
    return { stops: stops, totalPacotes: total, problems: problems };
  }

  /* Resposta do OpenStreetMap Nominatim: primeiro resultado valido. */
  function parseGeocodeResults(data) {
    if (!Array.isArray(data)) return null;
    for (var i = 0; i < data.length; i++) {
      var r = data[i] || {};
      var lat = toNumber(r.lat), lon = toNumber(r.lon);
      if (!validPoint({ lat: lat, lon: lon })) continue;
      var a = r.address || {};
      return {
        lat: lat, lon: lon,
        displayName: clean(r.display_name),
        bairro: clean(a.suburb || a.neighbourhood || a.city_district),
        city: clean(a.city || a.town || a.village || a.municipality),
        cep: clean(a.postcode)
      };
    }
    return null;
  }


  /* Resposta do Photon (busca do OpenStreetMap): primeiro resultado
     valido. Rua sem numero exato volta como ponto da rua, e o nome
     exibido mostra isso para a pessoa conferir antes de otimizar. */
  function parsePhotonResults(data) {
    var features = data && Array.isArray(data.features) ? data.features : [];
    for (var i = 0; i < features.length; i++) {
      var f = features[i] || {};
      var coords = f.geometry && f.geometry.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      var lat = toNumber(coords[1]), lon = toNumber(coords[0]);
      if (!validPoint({ lat: lat, lon: lon })) continue;
      var p = f.properties || {};
      var street = clean(p.street || p.name);
      var line1 = street + (p.housenumber ? ', ' + clean(p.housenumber) : '');
      var display = [line1, clean(p.district), clean(p.city),
        clean(p.state)].filter(Boolean).join(', ');
      return {
        lat: lat, lon: lon,
        displayName: display || clean(p.name),
        bairro: clean(p.district),
        city: clean(p.city),
        cep: clean(p.postcode)
      };
    }
    return null;
  }

  /* Rascunho de enderecos digitados salvo no aparelho. */
  function sanitizeManualDraft(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.slice(0, MAX_MANUAL).forEach(function (e, i) {
      if (!e || typeof e !== 'object') return;
      var address = clean(e.address).slice(0, 240);
      if (!address) return;
      var ok = validPoint(e) && e.status === 'ok';
      out.push({
        id: typeof e.id === 'string' && e.id ? e.id.slice(0, 40) : 'manual-' + i,
        address: address,
        lat: ok ? e.lat : null,
        lon: ok ? e.lon : null,
        displayName: ok ? clean(e.displayName).slice(0, 240) : '',
        bairro: ok ? clean(e.bairro) : '',
        city: ok ? clean(e.city) : '',
        cep: ok ? clean(e.cep) : '',
        status: ok ? 'ok' : (e.status === 'erro' ? 'erro' : 'pendente'),
        error: !ok && e.status === 'erro'
          ? (clean(e.error).slice(0, 160) ||
            'Endereço não localizado. Confira e tente de novo.')
          : ''
      });
    });
    return out;
  }

  /* Migra o estado salvo por versoes <= 1.3 (paradas agrupadas so por Stop,
     id "stop:X") para pontos de entrega separados por unidade,
     preservando progresso: Stop antigo entregue = todos os seus pontos
     entregues; pendente = pontos pendentes, na mesma posicao da ordem.
     Retorna null se o estado ja estiver no formato novo. */
  function migrateGroupedState(state) {
    if (!state || !Array.isArray(state.stops)) return null;
    var old = state.stops.some(function (s) {
      return s && typeof s.id === 'string' && s.id.indexOf('stop:') === 0;
    });
    if (!old) return null;
    var allPackages = [];
    var oldByPackageLine = {};
    state.stops.forEach(function (s) {
      (s.packages || []).forEach(function (p) {
        allPackages.push(p);
        oldByPackageLine[p.linha] = s.id;
      });
    });
    if (!allPackages.length) return null;
    var points = groupStops(allPackages);
    var pointById = {};
    points.forEach(function (s) { pointById[s.id] = s; });
    var oldStatus = state.status || {};
    var oldDeliveredAt = state.deliveredAt || {};
    var status = {}, deliveredAt = {};
    points.forEach(function (s) {
      var oldId = oldByPackageLine[s.packages[0].linha];
      if (oldId && oldStatus[oldId]) {
        status[s.id] = true;
        if (oldDeliveredAt[oldId]) deliveredAt[s.id] = oldDeliveredAt[oldId];
      }
    });
    // expande a ordem antiga: cada Stop antigo vira seus pontos em sequencia
    var pointsByOldId = {};
    points.forEach(function (s) {
      var oldId = oldByPackageLine[s.packages[0].linha];
      if (!pointsByOldId[oldId]) pointsByOldId[oldId] = [];
      pointsByOldId[oldId].push(s.id);
    });
    var order = [];
    (state.order || []).forEach(function (oldId) {
      (pointsByOldId[oldId] || []).forEach(function (id) {
        if (order.indexOf(id) < 0) order.push(id);
      });
    });
    points.forEach(function (s) { if (order.indexOf(s.id) < 0) order.push(s.id); });
    // mantem o invariante: pendentes primeiro, entregues no fim
    order = order.filter(function (id) { return !status[id]; })
      .concat(order.filter(function (id) { return status[id]; }));
    return { stops: points, order: order, status: status, deliveredAt: deliveredAt };
  }

  function haversineKm(a, b) {
    if (!validPoint(a) || !validPoint(b)) return 0;
    var R = 6371;
    var p1 = a.lat * Math.PI / 180, p2 = b.lat * Math.PI / 180;
    var dp = p2 - p1, dl = (b.lon - a.lon) * Math.PI / 180;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  /* Matriz de distancias (km). points[0] = partida, points[1..n] = paradas. */
  function haversineMatrix(points) {
    return points.map(function (a) {
      return points.map(function (b) { return haversineKm(a, b); });
    });
  }

  /* Mesmo local fisico (mesmo predio/portao): coordenada igual ou a ate
     25 m. Nesses casos nao faz sentido reabrir o Maps/Waze. */
  function sameLocation(a, b) {
    if (!a || !b) return false;
    if (locationKey(a) === locationKey(b)) return true;
    return haversineKm(a, b) <= 0.025;
  }

  /* Reagrupa uma ordem (indices 0-based em stops) para os pontos do mesmo
     local ficarem consecutivos, na posicao da primeira ocorrencia e, dentro
     do local, na ordem original da planilha (unidade/Sequence). */
  function groupByLocation(order, stops) {
    var result = [];
    var placed = {};
    order.forEach(function (idx) {
      if (placed[idx]) return;
      var cluster = order.filter(function (j) {
        return !placed[j] && sameLocation(stops[idx], stops[j]);
      });
      cluster.sort(function (a, b) {
        return (stops[a].ordemOriginal || 0) - (stops[b].ordemOriginal || 0);
      });
      cluster.forEach(function (j) { placed[j] = true; result.push(j); });
    });
    return result;
  }

  /* Custo de uma ordem (indices 0-based das paradas) a partir da partida
     (indice 0 da matriz). Se endIdx for informado, soma o trecho final
     da ultima parada ate o ponto de chegada fixo (indice endIdx da matriz,
     normalmente n+1). Serve para distancia (km) e duracao (segundos). */
  function orderCost(order, dist, endIdx) {
    if (!order.length) return endIdx != null ? dist[0][endIdx] : 0;
    var cost = dist[0][order[0] + 1];
    for (var i = 0; i + 1 < order.length; i++) cost += dist[order[i] + 1][order[i + 1] + 1];
    if (endIdx != null) cost += dist[order[order.length - 1] + 1][endIdx];
    return cost;
  }

  function nearestNeighbor(dist, firstIdx, nStops) {
    var n = nStops != null ? nStops : dist.length - 1;
    var visited = new Array(n).fill(false);
    var order = [];
    var current = 0; // partida
    if (firstIdx != null && firstIdx >= 0 && firstIdx < n) {
      order.push(firstIdx); visited[firstIdx] = true; current = firstIdx + 1;
    }
    while (order.length < n) {
      var best = -1, bestD = Infinity;
      for (var i = 0; i < n; i++) {
        if (visited[i]) continue;
        var d = dist[current][i + 1];
        if (d < bestD) { bestD = d; best = i; }
      }
      order.push(best); visited[best] = true; current = best + 1;
    }
    return order;
  }

  /* Melhoria local segura para matriz assimetrica (mao unica): inverter
     um trecho muda tambem as arestas internas, entao o delta recalcula
     o trecho inteiro nos dois sentidos. So aceita melhoria real. */
  function twoOpt(order, dist, endIdx) {
    var n = order.length;
    if (n < 2) return order.slice();
    var route = order.slice();
    var guard = 0;
    var improved = true;
    while (improved && guard++ < 100) {
      improved = false;
      var bestDelta = -1e-9, bestI = -1, bestJ = -1;
      for (var i = 0; i < n - 1; i++) {
        var prev = i === 0 ? 0 : route[i - 1] + 1;
        for (var j = i + 1; j < n; j++) {
          var next = j + 1 < n ? route[j + 1] + 1 : endIdx;
          var before = dist[prev][route[i] + 1] +
            (next != null ? dist[route[j] + 1][next] : 0);
          var after = dist[prev][route[j] + 1] +
            (next != null ? dist[route[i] + 1][next] : 0);
          for (var k = i; k < j; k++) {
            before += dist[route[k] + 1][route[k + 1] + 1];
            after += dist[route[k + 1] + 1][route[k] + 1];
          }
          var delta = after - before;
          if (delta < bestDelta) {
            bestDelta = delta; bestI = i; bestJ = j;
          }
        }
      }
      if (bestI >= 0) {
        var seg = route.slice(bestI, bestJ + 1).reverse();
        route = route.slice(0, bestI).concat(seg, route.slice(bestJ + 1));
        improved = true;
      }
    }
    return route;
  }

  /* Otimiza: multi-start + melhoria local, preservando TODOS os
     candidatos sem refinamento (inclusive a ordem de entrada) na
     comparacao final -> nunca pior que a ordem recebida. */
  function optimize(dist, originalOrder, opts) {
    opts = opts || {};
    var endIdx = opts.endIdx != null ? opts.endIdx : null;
    var n = endIdx != null ? dist.length - 2 : dist.length - 1;
    if (n <= 0) return { order: [], costKm: endIdx != null ? dist[0][endIdx] : 0 };
    if (n === 1) return { order: [0], costKm: orderCost([0], dist, endIdx) };
    var candidates = [];
    if (originalOrder && originalOrder.length === n) candidates.push(originalOrder.slice());
    candidates.push(nearestNeighbor(dist, null, n));
    var starts = Math.min(n, Math.max(5, Math.floor(2400 / n)));
    for (var s = 0; s < starts; s++) {
      var idx = Math.floor(s * n / starts);
      candidates.push(nearestNeighbor(dist, idx, n));
    }
    var scored = candidates.map(function (cand) {
      return { order: cand, cost: orderCost(cand, dist, endIdx) };
    }).sort(function (a, b) { return a.cost - b.cost; });
    var best = scored[0].order, bestCost = scored[0].cost;
    // Refina os melhores candidatos (e sempre o primeiro, que e a ordem
    // de entrada quando ela foi fornecida).
    var refine = scored.slice(0, Math.min(6, scored.length));
    if (originalOrder && originalOrder.length === n &&
        !refine.some(function (r) { return r.order === candidates[0]; })) {
      refine.push({ order: candidates[0], cost: orderCost(candidates[0], dist, endIdx) });
    }
    refine.forEach(function (entry) {
      var refined = twoOpt(entry.order, dist, endIdx);
      var cost = orderCost(refined, dist, endIdx);
      if (cost < bestCost) { bestCost = cost; best = refined; }
    });
    return { order: best, costKm: bestCost };
  }

  /* Previsao de termino (item 6). Entrada:
       now: timestamp atual (ms)
       remainingStops: paradas que faltam
       startedAt: timestamp do inicio da rota (ms) ou null
       deliveryTimes: timestamps das entregas ja feitas (ms, qualquer ordem)
       travelSecondsRemaining: deslocamento restante estimado (OSRM) ou null
       defaultStopMinutes: tempo padrao por parada (atendimento) p/ estimativa inicial
     Com >= 2 entregas registradas, usa o ritmo observado (intervalo medio
     entre entregas, que ja inclui deslocamento + atendimento).
     Antes disso, estima deslocamento + tempo padrao por parada.
     Retorna { etaMs, minutesRemaining, avgMinutesPerStop, pacePerHour, basis }
     basis: 'ritmo' | 'estimativa' | 'concluida'. */
  function estimateFinish(input) {
    var now = input.now;
    var remaining = Math.max(0, input.remainingStops || 0);
    var defaultStop = input.defaultStopMinutes > 0 && input.defaultStopMinutes <= 30
      ? input.defaultStopMinutes : 3;
    if (remaining === 0) {
      return { etaMs: now, minutesRemaining: 0, avgMinutesPerStop: null, pacePerHour: null, basis: 'concluida' };
    }
    var times = (input.deliveryTimes || []).filter(function (t) {
      return typeof t === 'number' && isFinite(t) && t > 0 && t <= now + 60000;
    }).sort(function (a, b) { return a - b; });
    var intervalsMin = [];
    for (var i = 0; i + 1 < times.length; i++) {
      intervalsMin.push((times[i + 1] - times[i]) / 60000);
    }
    // O primeiro intervalo (importacao -> 1a entrega) inclui carregamento;
    // so entra se ainda nao ha intervalos entre entregas suficientes.
    if (intervalsMin.length < 2 && input.startedAt && times.length &&
        times[0] > input.startedAt) {
      intervalsMin.unshift((times[0] - input.startedAt) / 60000);
    }
    intervalsMin = intervalsMin.filter(function (m) { return m > 0.2 && m < 240; })
      .slice(-8);
    var travelMin = input.travelSecondsRemaining != null &&
      isFinite(input.travelSecondsRemaining) && input.travelSecondsRemaining >= 0
      ? input.travelSecondsRemaining / 60 : null;
    if (times.length >= 2 && intervalsMin.length >= 2) {
      var sorted = intervalsMin.slice().sort(function (a, b) { return a - b; });
      var mid = Math.floor(sorted.length / 2);
      var median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      // Limites plausiveis: pausa longa nao explode a previsao e o ritmo
      // nunca promete terminar antes do deslocamento restante conhecido.
      var avg = Math.min(45, Math.max(1, median));
      var mins = avg * remaining;
      if (travelMin != null) mins = Math.max(mins, travelMin);
      return {
        etaMs: now + mins * 60000,
        minutesRemaining: mins,
        avgMinutesPerStop: avg,
        pacePerHour: 60 / avg,
        basis: 'ritmo'
      };
    }
    var est = (travelMin != null ? travelMin : remaining * 4) + remaining * defaultStop;
    return {
      etaMs: now + est * 60000,
      minutesRemaining: est,
      avgMinutesPerStop: intervalsMin.length ? Math.min(45, intervalsMin[0]) : null,
      pacePerHour: intervalsMin.length ? 60 / Math.max(1, Math.min(45, intervalsMin[0])) : null,
      basis: 'estimativa'
    };
  }


  /* Resumo do fim do dia: so dado real do estado.
     Entrada: estado da rota (stops, status, deliveredAt, startedAt) e now.
     Tempo e ritmo so existem com inicio registrado e plausivel (ate 24 h);
     sem isso voltam null e a tela nao mostra numero inventado. */
  function summarizeDay(state, now) {
    var stops = state && Array.isArray(state.stops) ? state.stops : [];
    var status = (state && state.status) || {};
    var deliveredAt = (state && state.deliveredAt) || {};
    var out = {
      totalStops: stops.length, deliveredStops: 0, pendingStops: 0,
      totalPackages: 0, deliveredPackages: 0, pendingPackages: 0,
      complete: false, percent: 0,
      startedAt: null, finishedAt: null, elapsedMs: null,
      pacePerHour: null, avgMinutesPerStop: null
    };
    var lastDelivery = null;
    stops.forEach(function (s) {
      var pkgs = Array.isArray(s.packages) ? s.packages.length : 0;
      out.totalPackages += pkgs;
      if (status[s.id]) {
        out.deliveredStops++; out.deliveredPackages += pkgs;
        var t = deliveredAt[s.id];
        if (typeof t === 'number' && isFinite(t) && t > 0 &&
            (lastDelivery == null || t > lastDelivery)) lastDelivery = t;
      } else {
        out.pendingStops++; out.pendingPackages += pkgs;
      }
    });
    out.complete = out.totalStops > 0 && out.pendingStops === 0;
    out.percent = out.totalStops
      ? Math.round(out.deliveredStops * 100 / out.totalStops) : 0;
    if (out.complete) out.finishedAt = lastDelivery;
    var start = state && typeof state.startedAt === 'number' &&
      isFinite(state.startedAt) && state.startedAt > 0 ? state.startedAt : null;
    var end = out.complete && lastDelivery ? lastDelivery : now;
    if (start && typeof end === 'number' && isFinite(end) && end >= start &&
        end - start <= 24 * 60 * 60 * 1000) {
      out.startedAt = start;
      out.elapsedMs = end - start;
      if (out.deliveredStops > 0 && out.elapsedMs >= 60000) {
        out.pacePerHour = out.deliveredStops / (out.elapsedMs / 3600000);
        out.avgMinutesPerStop = out.elapsedMs / 60000 / out.deliveredStops;
      }
    }
    return out;
  }

  function fmtDuration(ms) {
    if (ms == null || !isFinite(ms) || ms < 0) return null;
    var min = Math.round(ms / 60000);
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60), m = min % 60;
    return h + 'h' + (m ? String(m).padStart(2, '0') : '');
  }

  /* Linhas do card compartilhavel: rotulo e valor, na ordem de leitura.
     Linha sem dado real nao entra. etaLabel e opcional (previsao). */
  function summaryCardLines(summary, etaLabel) {
    var lines = [
      { label: summary.deliveredStops === 1 ? 'parada entregue' : 'paradas entregues',
        value: String(summary.deliveredStops) },
      { label: summary.deliveredPackages === 1 ? 'pacote entregue' : 'pacotes entregues',
        value: String(summary.deliveredPackages) }
    ];
    var dur = fmtDuration(summary.elapsedMs);
    if (dur) lines.push({ label: summary.complete ? 'tempo de rota' : 'tempo até agora', value: dur });
    if (summary.pacePerHour != null) {
      lines.push({ label: 'ritmo', value: summary.pacePerHour.toFixed(1).replace('.', ',') + '/h' });
    }
    if (summary.pendingStops > 0) {
      lines.push({ label: summary.pendingStops === 1 ? 'parada faltando' : 'paradas faltando',
        value: String(summary.pendingStops) });
    }
    if (etaLabel) lines.push({ label: 'previsão de término', value: etaLabel });
    return lines;
  }

  /* ---------- impressao (item 2 da 1.4) ---------- */
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* HTML limpo para imprimir / salvar em PDF pelo sistema.
     input: { dateLabel, summary (texto), first: 'rota'|'carregamento',
              routeItems: [...], loadingItems: [...] }
     item: { pos, stopText, sequences, codes, address, bairroCityCep,
             observacoes, packages, done }
     So a lista pedida vai no documento, em preto e branco, com
     caixinha para marcar a mao. */
  function buildPrintHtml(input) {
    function itemHtml(it) {
      var meta = [];
      if (it.sequences && it.sequences.length) meta.push('Seq. ' + it.sequences.join(', '));
      if (it.codes && it.codes.length) meta.push(it.codes.join(' · '));
      if (it.packages) meta.push(it.packages + (it.packages > 1 ? ' pacotes' : ' pacote'));
      return '<li class="item' + (it.done ? ' done' : '') + '">' +
        '<span class="box">' + (it.done ? '☑' : '☐') + '</span>' +
        '<span class="pos">' + escHtml(it.pos) + '</span>' +
        '<span class="body">' +
          '<span class="line1"><strong>' + escHtml(it.stopText) + '</strong>' +
          (meta.length ? ' <span class="meta">' + escHtml(meta.join(' · ')) + '</span>' : '') +
          '</span>' +
          '<span class="addr">' + escHtml(it.address) + '</span>' +
          (it.bairroCityCep
            ? '<span class="sub">' + escHtml(it.bairroCityCep) + '</span>' : '') +
          (it.observacoes && it.observacoes.length
            ? '<span class="obs">⚠ ' + escHtml(it.observacoes.join(' · ')) + '</span>' : '') +
        '</span></li>';
    }
    function sectionHtml(title, subtitle, items) {
      return '<section><h2>' + escHtml(title) + '</h2>' +
        (subtitle ? '<p class="subtitle">' + escHtml(subtitle) + '</p>' : '') +
        (items.length
          ? '<ol class="list">' + items.map(itemHtml).join('') + '</ol>'
          : '<p class="subtitle">Nada pendente.</p>') +
        '</section>';
    }
    var rota = sectionHtml('Rota na ordem',
      'Ordem de entrega, do primeiro ao último ponto. Marque a caixinha ao entregar.',
      input.routeItems || []);
    var carga = sectionHtml('Ordem de carregamento',
      'Ordem de colocar no veículo: o primeiro item vai pro fundo do baú e o último fica por cima, pronto pra primeira entrega.',
      input.loadingItems || []);
    // So a folha pedida: nao expor a rota inteira em duplicidade no PDF.
    var sections = input.first === 'carregamento' ? carga : rota;
    return '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">' +
      '<title>VaiNaOrdem: rota</title><style>' +
      '@page{margin:12mm}' +
      'body{font-family:sans-serif;color:#000;background:#fff;margin:0;font-size:12pt}' +
      'h1{font-size:18pt;margin:0 0 2mm;color:#171321}' +
      'h1 .ordem{color:#5B2CBE}' +
      '.brandmark{display:inline-block;vertical-align:-1.2mm;margin-right:2.5mm}' +
      '.summary{font-size:10.5pt;color:#333;margin:0 0 5mm}' +
      'h2{font-size:14pt;margin:0 0 1mm;border-bottom:1.5pt solid #5B2CBE;padding-bottom:1mm}' +
      '.subtitle{font-size:10pt;color:#333;margin:1mm 0 4mm}' +
      '.list{list-style:none;margin:0;padding:0}' +
      '.item{display:flex;gap:3mm;padding:2.2mm 0;border-bottom:.5pt solid #bbb;' +
      'page-break-inside:avoid}' +
      '.box{font-size:15pt;line-height:1.1}' +
      '.pos{font-weight:bold;font-size:13pt;min-width:9mm;text-align:center;' +
      'border:1pt solid #000;border-radius:50%;height:8mm;line-height:8mm}' +
      '.body{flex:1}.line1{display:block;font-size:12pt}' +
      '.meta{font-size:10pt;color:#333;font-family:monospace}' +
      '.addr{display:block;font-size:12pt;margin-top:.5mm}' +
      '.sub{display:block;font-size:10.5pt;color:#333}' +
      '.obs{display:block;font-size:10.5pt;font-weight:bold;margin-top:.5mm}' +
      '.done{opacity:.45}.pagebreak{page-break-after:always}' +
      '@media print{body{margin:0}.item{border-bottom:.5pt solid #999}}' +
      '</style></head><body>' +
      '<h1><svg class="brandmark" width="8mm" height="8mm" viewBox="0 0 1024 1024">' +
      '<rect width="1024" height="1024" rx="225" fill="#5B2CBE"/>' +
      '<path d="M235 250 L500 790 L790 235" fill="none" stroke="#fff" stroke-width="118" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="790" cy="235" r="112" fill="#A3E635" stroke="#5B2CBE" stroke-width="22"/>' +
      '<path d="M738 237 L776 277 L848 187" fill="none" stroke="#171321" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      'VaiNa<span class="ordem">Ordem</span>: ' + escHtml(input.dateLabel || '') + '</h1>' +
      '<p class="summary">' + escHtml(input.summary || '') + '</p>' +
      sections +
      '</body></html>';
  }

  function repairOrder(stops, order, status) {
    var known = {};
    (stops || []).forEach(function (s) { if (s && s.id) known[s.id] = true; });
    var seen = {}, repaired = [];
    (Array.isArray(order) ? order : []).forEach(function (id) {
      if (known[id] && !seen[id]) { seen[id] = true; repaired.push(id); }
    });
    (stops || []).forEach(function (s) {
      if (s && s.id && !seen[s.id]) { seen[s.id] = true; repaired.push(s.id); }
    });
    status = status || {};
    return repaired.filter(function (id) { return !status[id]; })
      .concat(repaired.filter(function (id) { return status[id]; }));
  }

  function validMatrix(matrix, matrixIds, stops) {
    if (!Array.isArray(matrix) || !Array.isArray(matrixIds)) return false;
    var known = {};
    (stops || []).forEach(function (s) { known[s.id] = true; });
    var seen = {};
    for (var i = 0; i < matrixIds.length; i++) {
      if (!known[matrixIds[i]] || seen[matrixIds[i]]) return false;
      seen[matrixIds[i]] = true;
    }
    if (matrix.length !== matrixIds.length + 1 &&
        matrix.length !== matrixIds.length + 2) return false;
    return matrix.every(function (row) {
      return Array.isArray(row) && row.length === matrix.length &&
        row.every(function (v) {
          return typeof v === 'number' && isFinite(v) && v >= 0;
        });
    });
  }

  /* Valida/repara estado salvo. Retorna { state, recovered } ou
     { state: null, recovered: true } se irrecuperavel. Nunca lanca. */
  function validateState(raw) {
    try {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.stops)) {
        return { state: null, recovered: !!raw };
      }
      var recovered = false;
      var seenIds = {};
      var stops = [];
      raw.stops.forEach(function (s) {
        if (!s || typeof s.id !== 'string' || seenIds[s.id] ||
            !Array.isArray(s.packages) || !s.packages.length ||
            !validPoint(s)) {
          recovered = true;
          return;
        }
        seenIds[s.id] = true;
        s.stopLabel = s.semSequencia ? null : normalizeStopLabel(s.stopLabel);
        s.packages = s.packages.filter(function (p) {
          return p && typeof p === 'object';
        });
        if (!s.packages.length) { recovered = true; return; }
        s.address = clean(s.address);
        s.bairro = clean(s.bairro); s.city = clean(s.city); s.cep = clean(s.cep);
        s.codes = Array.isArray(s.codes) ? s.codes.map(clean).filter(Boolean) : [];
        s.observacoes = Array.isArray(s.observacoes)
          ? s.observacoes.map(clean).filter(Boolean) : [];
        s.sequences = Array.isArray(s.sequences)
          ? s.sequences.map(clean).filter(Boolean) : [];
        s.manual = s.manual === true;
        s.subLabel = typeof s.subLabel === 'string' ? s.subLabel : null;
        s.unitLabel = typeof s.unitLabel === 'string' ? s.unitLabel : unitLabel(s.address);
        s.locationKey = locationKey(s);
        if (typeof s.ordemOriginal !== 'number' || !isFinite(s.ordemOriginal)) {
          s.ordemOriginal = stops.length;
        }
        stops.push(s);
      });
      if (!stops.length) return { state: null, recovered: true };
      var known = {};
      stops.forEach(function (s) { known[s.id] = true; });
      var status = {}, deliveredAt = {};
      Object.keys(raw.status || {}).forEach(function (id) {
        if (known[id] && raw.status[id]) status[id] = true;
        else if (!known[id]) recovered = true;
      });
      Object.keys(raw.deliveredAt || {}).forEach(function (id) {
        var t = raw.deliveredAt[id];
        if (known[id] && typeof t === 'number' && isFinite(t) && t > 0) {
          deliveredAt[id] = t;
        }
      });
      var order = repairOrder(stops, raw.order, status);
      if (!Array.isArray(raw.order) || order.length !== raw.order.length ||
          order.some(function (id, i) { return id !== raw.order[i]; })) {
        recovered = true;
      }
      var matrix = raw.matrix, durations = raw.durations, matrixIds = raw.matrixIds;
      if (!validMatrix(matrix, matrixIds, stops)) {
        if (matrix != null) recovered = true;
        matrix = null; durations = null; matrixIds = null;
      } else if (durations != null &&
          !(Array.isArray(durations) && durations.length === matrix.length &&
            durations.every(function (row) {
              return Array.isArray(row) && row.length === matrix.length &&
                row.every(function (v) {
                  return typeof v === 'number' && isFinite(v) && v >= 0;
                });
            }))) {
        durations = null;
        recovered = true;
      }
      var labels = {};
      stops.forEach(function (s) { if (!s.semSequencia) labels[s.stopLabel] = true; });
      var problems = Array.isArray(raw.problems) ? raw.problems
        .filter(function (p) { return p && typeof p === 'object'; })
        .map(function (p) {
          return {
            linha: typeof p.linha === 'number' ? p.linha : null,
            codigo: clean(p.codigo), endereco: clean(p.endereco),
            motivo: clean(p.motivo) || 'problema na importação',
            tipo: p.tipo === 'alerta' ? 'alerta' : 'excluido'
          };
        }) : [];
      var totalPacotes = stops.reduce(function (a, s) { return a + s.packages.length; }, 0);
      var source = raw.source === 'manual' ? 'manual' : 'planilha';
      var state = {
        source: source,
        stops: stops,
        order: order,
        status: status,
        deliveredAt: deliveredAt,
        // Rota antiga sem registro de inicio fica sem inicio: o resumo
        // mostra so o que sabe, sem inventar horario nem tempo.
        startedAt: typeof raw.startedAt === 'number' && isFinite(raw.startedAt) &&
          raw.startedAt > 0 ? raw.startedAt : null,
        rev: typeof raw.rev === 'number' && isFinite(raw.rev) ? raw.rev : 0,
        method: raw.method === 'ruas' || raw.method === 'linha-reta' ? raw.method : null,
        startLabel: typeof raw.startLabel === 'string' ? raw.startLabel : null,
        startPoint: validPoint(raw.startPoint)
          ? { lat: raw.startPoint.lat, lon: raw.startPoint.lon } : null,
        matrix: matrix,
        matrixIds: matrixIds,
        durations: durations,
        fileName: typeof raw.fileName === 'string' ? raw.fileName : '',
        problems: problems,
        totalPacotes: totalPacotes,
        totalPlanilha: typeof raw.totalPlanilha === 'number' &&
          raw.totalPlanilha >= totalPacotes ? raw.totalPlanilha : totalPacotes,
        totalStops: source === 'manual' ? stops.length : Object.keys(labels).length,
        importedAt: typeof raw.importedAt === 'string' ? raw.importedAt : null
      };
      return { state: state, recovered: recovered };
    } catch (e) {
      return { state: null, recovered: true };
    }
  }


  function sanitizeSettings(raw) {
    var out = {
      navPref: 'maps', overlayEnabled: false, startFixed: null, endFixed: null,
      useFixedStart: true, defaultStopMinutes: 3, soundEnabled: false,
      theme: 'auto'
    };
    if (!raw || typeof raw !== 'object') return out;
    if (raw.navPref === 'waze' || raw.navPref === 'maps') out.navPref = raw.navPref;
    out.overlayEnabled = raw.overlayEnabled === true;
    out.useFixedStart = raw.useFixedStart !== false;
    out.soundEnabled = raw.soundEnabled === true;
    if (raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'auto') {
      out.theme = raw.theme;
    }
    if (typeof raw.defaultStopMinutes === 'number' &&
        isFinite(raw.defaultStopMinutes) &&
        raw.defaultStopMinutes > 0 && raw.defaultStopMinutes <= 30) {
      out.defaultStopMinutes = raw.defaultStopMinutes;
    }
    ['startFixed', 'endFixed'].forEach(function (key) {
      var p = raw[key];
      if (validPoint(p)) {
        out[key] = {
          lat: p.lat, lon: p.lon,
          label: typeof p.label === 'string' ? p.label.slice(0, 160) : 'ponto fixo',
          address: typeof p.address === 'string' ? clean(p.address).slice(0, 240) : '',
          source: ['endereco', 'localizacao', 'coordenadas'].indexOf(p.source) >= 0
            ? p.source : ''
        };
      }
    });
    return out;
  }

  return {
    parseRows: parseRows,
    parseCsv: parseCsv,
    parseManualAddresses: parseManualAddresses,
    buildManualStops: buildManualStops,
    parseGeocodeResults: parseGeocodeResults,
    parsePhotonResults: parsePhotonResults,
    sanitizeManualDraft: sanitizeManualDraft,
    validateState: validateState,
    sanitizeSettings: sanitizeSettings,
    repairOrder: repairOrder,
    validPoint: validPoint,
    groupStops: groupStops,
    migrateGroupedState: migrateGroupedState,
    normAddress: normAddress,
    unitLabel: unitLabel,
    locationKey: locationKey,
    sameLocation: sameLocation,
    groupByLocation: groupByLocation,
    buildPrintHtml: buildPrintHtml,
    haversineKm: haversineKm,
    haversineMatrix: haversineMatrix,
    orderCost: orderCost,
    optimize: optimize,
    estimateFinish: estimateFinish,
    summarizeDay: summarizeDay,
    fmtDuration: fmtDuration,
    summaryCardLines: summaryCardLines,
    MAX_MANUAL: MAX_MANUAL,
    observacaoDoEndereco: observacaoDoEndereco
  };
});
