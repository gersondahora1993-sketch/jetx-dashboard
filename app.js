let rounds = [];
let mainChart = null;
let distributionChart = null;
let candleChart = null;
let timingChart = null;
let simChart = null;
let currentChartView = 'line';
let currentCandleGroup = 5;
let RTP = 97;
let pendingImport = null;
const MAX_CSV_FILE_SIZE = 10 * 1024 * 1024;
let filteredRounds = [];
let filterNotice = '';
let activeFilter = { type: 'all', start: '', end: '' };
const FILTER_TYPES = ['all', '10', '50', '100', '500', '1000', '24h', '6h', '1h', 'custom'];
const TIME_FILTER_HOURS = { '24h': 24, '6h': 6, '1h': 1 };
let volatilityChart = null;
let currentVolWindow = 50;
const VOL_WINDOWS = ['10', '25', '50', '100'];
const COMP_WINDOWS = ['10', '25', '50', '100', '500', '1000', '1h', '6h', '24h', 'custom', 'all'];
let acfChart = null;
let currentAcfLag = 20;
const ACF_LAGS = ['5', '10', '20', '30'];
let currentAcfMode = 'multiplicadores'; // 'multiplicadores' ou 'retornos'

// B5: Funções seguras para Math.max/min sem spread operator
function safeMax(arr) {
    if (!arr || arr.length === 0) return -Infinity;
    let m = -Infinity;
    for (let i = 0; i < arr.length; i++) {
        if (arr[i] > m) m = arr[i];
    }
    return m;
}

function safeMin(arr) {
    if (!arr || arr.length === 0) return Infinity;
    let m = Infinity;
    for (let i = 0; i < arr.length; i++) {
        if (arr[i] < m) m = arr[i];
    }
    return m;
}

// B2: Plugin Chart.js para desenhar candlesticks (OHLC) no canvas
const candlePlugin = {
    id: 'candlestick',
    afterDatasetsDraw(chart) {
        const ctx = chart.ctx;
        const meta = chart.getDatasetMeta(0);
        if (!meta || !meta.data || meta.data.length === 0) return;

        const dataset = chart.data.datasets[0];
        if (!dataset || !dataset.data) return;

        for (let i = 0; i < meta.data.length; i++) {
            const raw = dataset.data[i];
            if (!raw || typeof raw.o === 'undefined') continue;

            const { o, h, l, c } = raw;
            const metaItem = meta.data[i];
            const x = metaItem.x;
            const yScale = chart.scales.y;

            const yO = yScale.getPixelForValue(o);
            const yH = yScale.getPixelForValue(h);
            const yL = yScale.getPixelForValue(l);
            const yC = yScale.getPixelForValue(c);

            const isBull = c >= o;
            const bodyColor = isBull ? 'rgba(0, 230, 118, 0.85)' : 'rgba(255, 82, 82, 0.85)';
            const wickColor = isBull ? 'rgba(0, 230, 118, 0.5)' : 'rgba(255, 82, 82, 0.5)';

            const bodyWidth = Math.max(metaItem.width || 6, 3);
            const wickWidth = Math.max(1, bodyWidth * 0.15);

            // Sombra inferior (low até bottom do corpo)
            ctx.save();
            ctx.fillStyle = wickColor;
            ctx.fillRect(x - wickWidth / 2, Math.max(yO, yC), wickWidth, yL - Math.max(yO, yC));

            // Corpo da vela (open a close)
            ctx.fillStyle = bodyColor;
            const bodyTop = Math.min(yO, yC);
            const bodyHeight = Math.max(Math.abs(yO - yC), 1);
            ctx.fillRect(x - bodyWidth / 2, bodyTop, bodyWidth, bodyHeight);

            // Sombra superior (top do corpo até high)
            ctx.fillStyle = wickColor;
            ctx.fillRect(x - wickWidth / 2, yH, wickWidth, Math.min(yO, yC) - yH);
            ctx.restore();
        }
    }
};

// Registrar plugin de candlesticks com Chart.js
if (typeof Chart !== 'undefined') {
    Chart.register(candlePlugin);
}

function init() {
    loadFromStorage();
    loadSettingsPrefs();
    syncFilterControls();
    initImportHandlers();
    initCharts();
    updateAll();
    calcBankroll();
}

// === Toast Notifications ===
var toastCounter = 0;

function showToast(message, type) {
    type = type || 'info';
    var container = document.getElementById('toastContainer');
    if (!container) return;
    var icons = { success: '\u2713', error: '\u2715', warning: '\u26A0', info: '\u2139' };
    var toast = document.createElement('div');
    toast.className = 'toast ' + type;
    toast.innerHTML = '<span class="toast-icon">' + (icons[type] || '') + '</span><span class="toast-text">' + message + '</span>';
    container.appendChild(toast);
    setTimeout(function() {
        toast.classList.add('removing');
        setTimeout(function() { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 300);
    }, 3500);
}

// === Input Validation ===
function parseCrashValue(raw) {
    if (raw === null || raw === undefined) return NaN;
    var str = String(raw).trim();
    if (str === '') return NaN;
    var normalized = str.replace(',', '.');
    return Number(normalized);
}

function validateCrashValue(raw) {
    var num = parseCrashValue(raw);
    if (isNaN(num)) return { valid: false, error: 'Valor nao e um numero valido' };
    if (!isFinite(num)) return { valid: false, error: 'Valor e infinito' };
    if (num < 1) return { valid: false, error: 'Minimo e 1.00x' };
    if (num > 25000) return { valid: false, error: 'Maximo e 25.000x' };
    return { valid: true, value: Math.round(num * 100) / 100 };
}

// === CSV Import ===
function normalizeHeaderName(value) {
    return String(value || '').trim().toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
}

function stripCSVValue(value) {
    var str = String(value || '').trim();
    if (str.length >= 2 && str.charAt(0) === '"' && str.charAt(str.length - 1) === '"') {
        str = str.slice(1, -1).replace(/""/g, '"');
    }
    return str.trim();
}

function isBrazilianDecimalOnly(line) {
    return /^[-+]?\d+,\d+$/.test(stripCSVValue(line));
}

function splitDelimitedLine(line, delimiter) {
    if (!delimiter) return [stripCSVValue(line)];
    if (delimiter === 'whitespace') return line.trim().split(/\t+|\s{2,}/).map(stripCSVValue);
    if (delimiter === '\t' && line.indexOf('\t') === -1 && /\s{2,}/.test(line)) return line.trim().split(/\s{2,}/).map(stripCSVValue);

    var cells = [];
    var current = '';
    var inQuotes = false;
    for (var i = 0; i < line.length; i++) {
        var ch = line.charAt(i);
        if (ch === '"') {
            if (inQuotes && line.charAt(i + 1) === '"') {
                current += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === delimiter && !inQuotes) {
            cells.push(stripCSVValue(current));
            current = '';
        } else {
            current += ch;
        }
    }
    cells.push(stripCSVValue(current));

    if (delimiter === ',' && cells.length === 3 && looksLikeTimestamp(cells[0]) && /^\d+$/.test(cells[1]) && /^\d+$/.test(cells[2])) {
        return [cells[0], cells[1] + ',' + cells[2]];
    }
    return cells;
}

function detectCSVDelimiter(text) {
    var lines = text.split(/\r?\n/).map(function(line) { return line.trim(); }).filter(Boolean).slice(0, 20);
    for (var i = 0; i < lines.length; i++) if (lines[i].indexOf(';') !== -1) return ';';
    for (var j = 0; j < lines.length; j++) if (lines[j].indexOf('\t') !== -1) return '\t';
    for (var k = 0; k < lines.length; k++) {
        if (lines[k].indexOf(',') !== -1 && !isBrazilianDecimalOnly(lines[k])) return ',';
    }
    for (var w = 0; w < lines.length; w++) if (/\s{2,}/.test(lines[w])) return 'whitespace';
    return null;
}

function looksLikeTimestamp(value) {
    var str = stripCSVValue(value);
    if (!str) return false;
    return /\d{4}-\d{2}-\d{2}/.test(str) || /\d{2}\/\d{2}\/\d{4}/.test(str) || /\d{2}:\d{2}/.test(str);
}

function parseTimestampValue(raw) {
    var str = stripCSVValue(raw);
    if (!str) return { valid: false, time: null };
    var candidates = [str];
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(str)) candidates.push(str.replace(/\s+/, 'T'));
    for (var i = 0; i < candidates.length; i++) {
        var d = new Date(candidates[i]);
        if (!isNaN(d.getTime())) return { valid: true, time: d.toISOString() };
    }
    return { valid: false, time: null };
}

function findCSVColumns(headerCells) {
    var valueNames = { value: true, valor: true, multiplicador: true, multiplier: true, crash: true };
    var timeNames = { time: true, timestamp: true, horario: true, hora: true, data: true, date: true, datetime: true };
    var valueIndex = -1;
    var timeIndex = -1;
    for (var i = 0; i < headerCells.length; i++) {
        var name = normalizeHeaderName(headerCells[i]);
        if (valueIndex === -1 && valueNames[name]) valueIndex = i;
        if (timeIndex === -1 && timeNames[name]) timeIndex = i;
    }
    return { valueIndex: valueIndex, timeIndex: timeIndex };
}

function hasCSVHeader(line, delimiter) {
    var cells = splitDelimitedLine(line, delimiter);
    var cols = findCSVColumns(cells);
    if (cols.valueIndex !== -1 || cols.timeIndex !== -1) return true;
    var joined = cells.join(' ').toLowerCase();
    return /[a-zA-Z]/.test(joined) && cells.every(function(cell) { return !validateCrashValue(cell).valid; });
}

function inferCSVRow(cells, columns) {
    var valueIndex = columns && columns.valueIndex >= 0 ? columns.valueIndex : -1;
    var timeIndex = columns && columns.timeIndex >= 0 ? columns.timeIndex : -1;

    if (valueIndex === -1) {
        for (var i = 0; i < cells.length; i++) {
            if (validateCrashValue(cells[i]).valid) { valueIndex = i; break; }
        }
    }
    if (timeIndex === -1) {
        for (var j = 0; j < cells.length; j++) {
            if (j !== valueIndex && cells[j] && looksLikeTimestamp(cells[j])) { timeIndex = j; break; }
        }
    }
    return {
        valueRaw: valueIndex >= 0 ? cells[valueIndex] : '',
        timeRaw: timeIndex >= 0 ? cells[timeIndex] : ''
    };
}

function countImportDuplicates(newRounds) {
    var seen = {};
    var duplicates = 0;
    for (var i = 0; i < rounds.length; i++) {
        if (rounds[i].time) seen[rounds[i].time + '|' + rounds[i].value] = true;
    }
    for (var j = 0; j < newRounds.length; j++) {
        if (!newRounds[j].time) continue;
        var key = newRounds[j].time + '|' + newRounds[j].value;
        if (seen[key]) duplicates++;
        else seen[key] = true;
    }
    return duplicates;
}

function parseCSVText(text) {
    var clean = String(text || '').replace(/^\uFEFF/, '');
    var delimiter = detectCSVDelimiter(clean);
    var allLines = clean.split(/\r?\n/);
    var lines = allLines.map(function(line) { return line.trim(); }).filter(Boolean);
    var summary = {
        totalRecords: 0,
        validCount: 0,
        invalidCount: 0,
        timestampInvalidCount: 0,
        withTimestamp: 0,
        withoutTimestamp: 0,
        duplicateCount: 0,
        lineCount: lines.length,
        hasHeader: false,
        delimiter: delimiter || 'single',
        newRounds: []
    };

    if (lines.length === 0) return summary;

    summary.hasHeader = hasCSVHeader(lines[0], delimiter);
    var columns = summary.hasHeader ? findCSVColumns(splitDelimitedLine(lines[0], delimiter)) : null;

    for (var i = summary.hasHeader ? 1 : 0; i < lines.length; i++) {
        var cells = splitDelimitedLine(lines[i], delimiter);
        summary.totalRecords++;
        var row = inferCSVRow(cells, columns);
        var valueResult = validateCrashValue(row.valueRaw);
        if (!valueResult.valid) {
            summary.invalidCount++;
            continue;
        }

        var round = { value: valueResult.value };
        if (row.timeRaw) {
            var parsedTime = parseTimestampValue(row.timeRaw);
            if (parsedTime.valid) {
                round.time = parsedTime.time;
                summary.withTimestamp++;
            } else {
                summary.timestampInvalidCount++;
                summary.withoutTimestamp++;
            }
        } else {
            summary.withoutTimestamp++;
        }
        summary.validCount++;
        summary.newRounds.push(round);
    }

    summary.duplicateCount = countImportDuplicates(summary.newRounds);
    return summary;
}

// === Delete Confirm Modal ===
var _pendingDeleteIndex = -1;

function showConfirmModal(title, message, buttonText, callback) {
    var modal = document.getElementById('confirmModal');
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    var actionBtn = document.getElementById('confirmAction');
    actionBtn.textContent = buttonText;
    modal.style.display = 'flex';
    actionBtn.onclick = function() {
        modal.style.display = 'none';
        if (callback) callback();
    };
}

function closeConfirmModal() {
    var modal = document.getElementById('confirmModal');
    modal.style.display = 'none';
    _pendingDeleteIndex = -1;
}

function requestDeleteRound(index) {
    _pendingDeleteIndex = index;
    showConfirmModal(
        'Excluir Rodada',
        'Tem certeza que deseja excluir esta rodada?',
        'Excluir',
        function() { deleteRound(_pendingDeleteIndex); showToast('Rodada excluida. Desfazer disponivel.', 'success'); }
    );
}

// === Settings Persistence ===
function saveSettingsPrefs() {
    try {
        var prefs = {
            bankroll: document.getElementById('bankroll').value,
            betAmount: document.getElementById('betAmount').value,
            autoCashout: document.getElementById('autoCashout').value,
            simRounds: document.getElementById('simRounds').value,
            brTotal: document.getElementById('brTotal').value,
            brRisk: document.getElementById('brRisk').value,
            chartView: currentChartView,
            candleGroup: currentCandleGroup,
            settingRTP: document.getElementById('settingRTP').value,
            filterType: activeFilter.type,
            filterStart: activeFilter.start,
            filterEnd: activeFilter.end,
            volatilityWindow: String(currentVolWindow),
            comparisonWindowA: document.getElementById('compWindowA') ? document.getElementById('compWindowA').value : '50',
            comparisonWindowB: document.getElementById('compWindowB') ? document.getElementById('compWindowB').value : '500',
            acfMaxLag: String(currentAcfLag)
        };
        localStorage.setItem('jetxSettings', JSON.stringify(prefs));
    } catch (e) {}
}

function loadSettingsPrefs() {
    try {
        var saved = localStorage.getItem('jetxSettings');
        if (!saved) return;
        var prefs = JSON.parse(saved);
        if (prefs.bankroll) document.getElementById('bankroll').value = prefs.bankroll;
        if (prefs.betAmount) document.getElementById('betAmount').value = prefs.betAmount;
        if (prefs.autoCashout) document.getElementById('autoCashout').value = prefs.autoCashout;
        if (prefs.simRounds) document.getElementById('simRounds').value = prefs.simRounds;
        if (prefs.brTotal) document.getElementById('brTotal').value = prefs.brTotal;
        if (prefs.brRisk) document.getElementById('brRisk').value = prefs.brRisk;
        if (prefs.settingRTP) document.getElementById('settingRTP').value = prefs.settingRTP;
        if (prefs.chartView) {
            currentChartView = prefs.chartView;
            document.querySelectorAll('.chart-card .tab-btn').forEach(function(b) {
                b.classList.toggle('active', b.getAttribute('onclick') && b.getAttribute('onclick').indexOf("'" + prefs.chartView + "'") !== -1);
            });
        }
        if (prefs.candleGroup) {
            currentCandleGroup = parseInt(prefs.candleGroup);
            document.querySelectorAll('#candleGroupBtns .tab-btn').forEach(function(b) {
                b.classList.toggle('active', b.getAttribute('onclick') && b.getAttribute('onclick').indexOf(String(prefs.candleGroup)) !== -1);
            });
        }
        if (typeof prefs.filterType !== 'undefined') {
            activeFilter.type = isValidFilterType(prefs.filterType) ? prefs.filterType : 'all';
        }
        if (prefs.filterStart) activeFilter.start = prefs.filterStart;
        if (prefs.filterEnd) activeFilter.end = prefs.filterEnd;
        if (activeFilter.type === 'custom') {
            var fs = new Date(activeFilter.start).getTime();
            var fe = new Date(activeFilter.end).getTime();
            if (isNaN(fs) || isNaN(fe) || fs > fe) {
                activeFilter = { type: 'all', start: '', end: '' };
            }
        }
        if (prefs.volatilityWindow !== undefined) {
            currentVolWindow = VOL_WINDOWS.indexOf(prefs.volatilityWindow) !== -1 ? parseInt(prefs.volatilityWindow) : 50;
        }
        var compA = document.getElementById('compWindowA');
        var compB = document.getElementById('compWindowB');
        if (prefs.comparisonWindowA !== undefined && compA && COMP_WINDOWS.indexOf(prefs.comparisonWindowA) !== -1) compA.value = prefs.comparisonWindowA;
        if (prefs.comparisonWindowB !== undefined && compB && COMP_WINDOWS.indexOf(prefs.comparisonWindowB) !== -1) compB.value = prefs.comparisonWindowB;
        if (prefs.acfMaxLag !== undefined) {
            currentAcfLag = ACF_LAGS.indexOf(prefs.acfMaxLag) !== -1 ? parseInt(prefs.acfMaxLag) : 20;
            var acfSel = document.getElementById('acfMaxLag');
            if (acfSel) acfSel.value = String(currentAcfLag);
        }
        if (compA) {
            var volBtns = document.querySelectorAll('#volWindowBtns .tab-btn');
            volBtns.forEach(function(b) {
                b.classList.toggle('active', b.getAttribute('onclick') && b.getAttribute('onclick').indexOf("'" + currentVolWindow + "'") !== -1);
            });
        }
    } catch (e) {}
}

// === Period Filter ===
function filterTimeOf(r) { return r.time ? new Date(r.time).getTime() : NaN; }

function filterCompareByTime(a, b) {
    var ta = filterTimeOf(a);
    var tb = filterTimeOf(b);
    return (isNaN(ta) ? 0 : ta) - (isNaN(tb) ? 0 : tb);
}

function isValidFilterType(t) { return FILTER_TYPES.indexOf(t) !== -1; }

function computeFilteredRounds() {
    filterNotice = '';
    if (!isValidFilterType(activeFilter.type)) activeFilter.type = 'all';
    var out = [];
    var i, r, t;

    if (activeFilter.type === 'all') {
        for (i = 0; i < rounds.length; i++) {
            r = rounds[i];
            out.push({ value: r.value, time: r.time, origIdx: i });
        }
    } else if (TIME_FILTER_HOURS[activeFilter.type]) {
        var hasTs = false;
        for (i = 0; i < rounds.length; i++) { if (rounds[i].time) { hasTs = true; break; } }
        if (!hasTs) {
            filterNotice = 'requires-time';
        } else {
            var cutoff = Date.now() - TIME_FILTER_HOURS[activeFilter.type] * 3600000;
            for (i = 0; i < rounds.length; i++) {
                r = rounds[i];
                t = filterTimeOf(r);
                if (!isNaN(t) && t >= cutoff) out.push({ value: r.value, time: r.time, origIdx: i });
            }
            if (out.length === 0) filterNotice = 'empty-period';
        }
    } else if (activeFilter.type === 'custom') {
        var s = new Date(activeFilter.start).getTime();
        var e = new Date(activeFilter.end).getTime();
        if (isNaN(s) || isNaN(e) || s > e) {
            activeFilter.type = 'all';
            activeFilter.start = '';
            activeFilter.end = '';
            return computeFilteredRounds();
        }
        var matched = false;
        for (i = 0; i < rounds.length; i++) {
            r = rounds[i];
            t = filterTimeOf(r);
            if (!isNaN(t) && t >= s && t <= e) {
                out.push({ value: r.value, time: r.time, origIdx: i });
                matched = true;
            }
        }
        if (!matched) filterNotice = 'empty-period';
    } else {
        var n = parseInt(activeFilter.type);
        var src = rounds;
        var tsCount = 0;
        for (i = 0; i < rounds.length; i++) { if (rounds[i].time) tsCount++; }
        if (tsCount > 0 && tsCount >= rounds.length * 0.5) src = rounds.slice().sort(filterCompareByTime);
        var idxMap = new Map();
        for (i = 0; i < rounds.length; i++) idxMap.set(rounds[i], i);
        var start = Math.max(0, src.length - n);
        for (i = start; i < src.length; i++) {
            r = src[i];
            out.push({ value: r.value, time: r.time, origIdx: idxMap.get(r) });
        }
    }

    filteredRounds = out;
    return out;
}

function formatFilterDateTime(value) {
    var d = new Date(value);
    if (isNaN(d.getTime())) return '--';
    var pad = function(x) { return (x < 10 ? '0' : '') + x; };
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function describeActiveFilter() {
    var f = activeFilter;
    if (f.type === 'all') return 'Todas';
    if (TIME_FILTER_HOURS[f.type]) return 'Ultimas ' + TIME_FILTER_HOURS[f.type] + ' horas';
    if (f.type === 'custom' && f.start && f.end) return formatFilterDateTime(f.start) + ' \u2192 ' + formatFilterDateTime(f.end);
    var n = parseInt(f.type);
    if (n) return 'Ultimas ' + n;
    return 'Todas';
}

function updateFilterUI() {
    var badge = document.getElementById('headerCount');
    if (badge) badge.textContent = filteredRounds.length === rounds.length ? rounds.length + ' rodadas' : filteredRounds.length + ' / ' + rounds.length + ' rodadas';
    var label = document.getElementById('activeFilterLabel');
    if (label) label.textContent = 'Filtro: ' + describeActiveFilter();
}

function onFilterChange(val) {
    var box = document.getElementById('customFilterBox');
    if (box) box.style.display = val === 'custom' ? 'flex' : 'none';
    if (val === 'custom') { saveSettingsPrefs(); return; }
    activeFilter = { type: val, start: '', end: '' };
    saveSettingsPrefs();
    refreshFilterView();
}

function applyCustomFilter() {
    var s = document.getElementById('filterStart').value;
    var e = document.getElementById('filterEnd').value;
    if (!s || !e) { showToast('Informe data inicial e final', 'warning'); return; }
    if (new Date(s).getTime() > new Date(e).getTime()) { showToast('Data inicial deve ser anterior a final', 'error'); return; }
    activeFilter = { type: 'custom', start: s, end: e };
    saveSettingsPrefs();
    refreshFilterView();
}

function clearCustomFilter() {
    document.getElementById('filterStart').value = '';
    document.getElementById('filterEnd').value = '';
    activeFilter = { type: 'all', start: '', end: '' };
    var sel = document.getElementById('filterSelect');
    if (sel) sel.value = 'all';
    var box = document.getElementById('customFilterBox');
    if (box) box.style.display = 'none';
    saveSettingsPrefs();
    refreshFilterView();
}

function refreshFilterView() {
    updateAll();
    if (filterNotice === 'requires-time') showToast('Este filtro requer rodadas com horario.', 'warning');
    else if (filterNotice === 'empty-period') showToast('Nenhuma rodada encontrada neste periodo.', 'info');
}

function syncFilterControls() {
    var sel = document.getElementById('filterSelect');
    if (sel && isValidFilterType(activeFilter.type)) sel.value = activeFilter.type;
    var box = document.getElementById('customFilterBox');
    if (box) box.style.display = activeFilter.type === 'custom' ? 'flex' : 'none';
    if (activeFilter.start) document.getElementById('filterStart').value = activeFilter.start;
    if (activeFilter.end) document.getElementById('filterEnd').value = activeFilter.end;
}

// === Undo (ultima acao reversivel) ===
let undoState = null;

function createUndoSnapshot(description, undoMessage) {
    undoState = {
        rounds: rounds.map(function(r) { return { value: r.value, time: r.time }; }),
        description: description,
        undoMessage: undoMessage || (description + ' desfeita.')
    };
    updateUndoButton();
}

function updateUndoButton() {
    var btn = document.getElementById('undoBtn');
    if (!btn) return;
    btn.disabled = !undoState;
    btn.title = undoState ? 'Desfazer: ' + undoState.description : 'Nada para desfazer';
}

function performUndo() {
    if (!undoState) return;
    var message = undoState.undoMessage;
    rounds = undoState.rounds;
    undoState = null;
    updateUndoButton();
    updateAll();
    showToast(message, 'success');
}

// === Estatisticas (funcoes puras) ===
// Definicoes: media aritmetica; mediana padrao; VARIANCIA POPULACIONAL (divisao por N);
// desvio-padrao = raiz da variancia populacional; percentis por interpolacao linear
// (rank = p/100 * (n-1)) em todas as partes do sistema.
function calculatePercentile(sortedValues, p) {
    if (!sortedValues || sortedValues.length === 0) return NaN;
    if (sortedValues.length === 1) return sortedValues[0];
    var rank = (p / 100) * (sortedValues.length - 1);
    var lo = Math.floor(rank);
    var hi = Math.ceil(rank);
    if (lo === hi) return sortedValues[lo];
    return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (rank - lo);
}

function calculateStatistics(values) {
    if (!values || values.length === 0) {
        return { count: 0, mean: NaN, median: NaN, variance: NaN, stdDev: NaN, cv: NaN, min: NaN, max: NaN, p10: NaN, p25: NaN, p50: NaN, p75: NaN, p90: NaN, p95: NaN };
    }
    var n = values.length;
    var sum = 0;
    for (var i = 0; i < n; i++) sum += values[i];
    var mean = sum / n;
    var sumSqDiff = 0;
    for (var j = 0; j < n; j++) { var d = values[j] - mean; sumSqDiff += d * d; }
    var variance = sumSqDiff / n;
    var stdDev = Math.sqrt(variance);
    var sorted = values.slice().sort(function(a, b) { return a - b; });
    return {
        count: n,
        mean: mean,
        median: calculatePercentile(sorted, 50),
        variance: variance,
        stdDev: stdDev,
        cv: mean !== 0 ? stdDev / mean : NaN,
        min: sorted[0],
        max: sorted[n - 1],
        p10: calculatePercentile(sorted, 10),
        p25: calculatePercentile(sorted, 25),
        p50: calculatePercentile(sorted, 50),
        p75: calculatePercentile(sorted, 75),
        p90: calculatePercentile(sorted, 90),
        p95: calculatePercentile(sorted, 95)
    };
}

function calculateThresholdRates(values) {
    var out = {};
    var thresholds = ['1.5', '2', '3', '5', '10'];
    if (!values || values.length === 0) {
        thresholds.forEach(function(t) { out[t] = NaN; });
        return out;
    }
    thresholds.forEach(function(t) {
        var th = parseFloat(t);
        var count = 0;
        for (var i = 0; i < values.length; i++) if (values[i] >= th) count++;
        out[t] = count / values.length * 100;
    });
    return out;
}

function calculateLogReturns(filteredRounds) {
    if (!filteredRounds || filteredRounds.length < 2) return [];
    var returns = [];
    for (var i = 1; i < filteredRounds.length; i++) {
        var xPrev = filteredRounds[i - 1].value;
        var xCurr = filteredRounds[i].value;
        if (xPrev > 0 && xCurr > 0) {
            var r = Math.log(xCurr / xPrev);
            if (isFinite(r)) returns.push(r);
        }
    }
    return returns;
}

function calculateReturnMetrics(values) {
    if (!values || values.length === 0) {
        return {
            quantity: 0,
            mean: '--',
            median: '--',
            stdDev: '--',
            min: '--',
            max: '--',
            p5: '--',
            p25: '--',
            p50: '--',
            p75: '--',
            p95: '--',
            posCount: 0,
            negCount: 0,
            zeroCount: 0,
            positiveRatio: '--',
            negativeRatio: '--',
            zeroRatio: '--'
        };
    }
    var n = values.length;
    var sum = 0;
    for (var i = 0; i < n; i++) sum += values[i];
    var mean = sum / n;
    var sorted = values.slice().sort(function(a, b) { return a - b; });
    var min = sorted[0];
    var max = sorted[n - 1];
    // median
    var median;
    if (n % 2 === 0) {
        median = (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    } else {
        median = sorted[Math.floor(n / 2)];
    }
    // stdDev populacional
    var sumSqDiff = 0;
    for (var j = 0; j < n; j++) {
        var d = values[j] - mean;
        sumSqDiff += d * d;
    }
    var stdDev = Math.sqrt(sumSqDiff / n);
    // percentis via interpolacao linear: rank = p/100 * (n-1)
    var p5 = calculatePercentile(sorted, 5);
    var p25 = calculatePercentile(sorted, 25);
    var p50 = calculatePercentile(sorted, 50);
    var p75 = calculatePercentile(sorted, 75);
    var p95 = calculatePercentile(sorted, 95);
    // contagens
    var posCount = 0, negCount = 0, zeroCount = 0;
    for (var k = 0; k < n; k++) {
        if (values[k] > 0) posCount++;
        else if (values[k] < 0) negCount++;
        else zeroCount++;
    }
    var positiveRatio = n > 0 ? posCount / n : '--';
    var negativeRatio = n > 0 ? negCount / n : '--';
    var zeroRatio = n > 0 ? zeroCount / n : '--';
    // skew (opcional, somente se numerical safe)
    var skew = '--';
    // usando a definicao de skew = (mean - median) / stdDev quando seguro
    if (isFinite(stdDev) && stdDev > 0 && isFinite(mean)) {
        skew = (mean - median) / stdDev;
        if (!isFinite(skew)) skew = '--';
    }
    return {
        quantity: n,
        mean: formatNumberSafe(mean),
        median: formatNumberSafe(median),
        stdDev: formatNumberSafe(stdDev),
        min: formatNumberSafe(min),
        max: formatNumberSafe(max),
        p5: formatNumberSafe(p5),
        p25: formatNumberSafe(p25),
        p50: formatNumberSafe(p50),
        p75: formatNumberSafe(p75),
        p95: formatNumberSafe(p95),
        posCount: posCount,
        negCount: negCount,
        zeroCount: zeroCount,
        positiveRatio: formatNumberSafe(positiveRatio),
        negativeRatio: formatNumberSafe(negativeRatio),
        zeroRatio: formatNumberSafe(zeroRatio),
        skew: skew
    };
}
function formatNumberSafe(n) {
    if (!isFinite(n)) return '--';
    return n.toFixed(4);
}
function calculateStreakMetrics(values) {
    var maxLow = 0, maxHigh = 0, low = 0, high = 0;
    for (var i = 0; i < values.length; i++) {
        if (values[i] < 2) { low++; high = 0; }
        else { low = 0; high = values[i] >= 3 ? high + 1 : 0; }
        if (low > maxLow) maxLow = low;
        if (high > maxHigh) maxHigh = high;
    }
    return { maxLow: maxLow, maxHigh: maxHigh };
}
function sampleSizeLabel(n) {
    if (n < 10) return { label: 'amostra muito pequena', cls: 'ss-tiny' };
    if (n < 30) return { label: 'amostra pequena', cls: 'ss-small' };
    return { label: 'amostra disponivel', cls: 'ss-ok' };
}

// Volatilidade movel O(n): soma e soma dos quadrados em janela deslizante.
// Variancia populacional na janela (mesma definicao do modulo).
function calculateMovingVolatility(values, windowSize) {
    var out = [];
    if (!values || windowSize <= 0 || values.length < windowSize) return out;
    var sum = 0, sumSq = 0;
    for (var i = 0; i < values.length; i++) {
        var v = values[i];
        sum += v;
        sumSq += v * v;
        if (i >= windowSize) {
            var old = values[i - windowSize];
            sum -= old;
            sumSq -= old * old;
        }
        if (i >= windowSize - 1) {
            var mean = sum / windowSize;
            var variance = Math.max(0, sumSq / windowSize - mean * mean);
            out.push({ index: i, std: Math.sqrt(variance) });
        }
    }
    return out;
}

function resolveWindowList(type) {
    var i, r, t;
    if (type === 'custom') {
        var s = new Date(activeFilter.start).getTime();
        var e = new Date(activeFilter.end).getTime();
        if (isNaN(s) || isNaN(e) || s > e) return rounds.slice();
        var picked = [];
        for (i = 0; i < rounds.length; i++) {
            r = rounds[i]; t = filterTimeOf(r);
            if (!isNaN(t) && t >= s && t <= e) picked.push(r);
        }
        return picked;
    }
    if (TIME_FILTER_HOURS[type]) {
        var cutoff = Date.now() - TIME_FILTER_HOURS[type] * 3600000;
        var inWindow = [];
        for (i = 0; i < rounds.length; i++) {
            r = rounds[i]; t = filterTimeOf(r);
            if (!isNaN(t) && t >= cutoff) inWindow.push(r);
        }
        return inWindow;
    }
    if (type !== 'all') {
        var n = parseInt(type);
        if (n > 0) {
            var src = rounds;
            var tsCount = 0;
            for (i = 0; i < rounds.length; i++) { if (rounds[i].time) tsCount++; }
            if (tsCount > 0 && tsCount >= rounds.length * 0.5) src = rounds.slice().sort(filterCompareByTime);
            return src.slice(Math.max(0, src.length - n));
        }
    }
    return rounds.slice();
}

function compareWindowMetrics(roundsList) {
    var vals = roundsList.map(function(r) { return r.value; });
    return {
        count: vals.length,
        stats: calculateStatistics(vals),
        rates: calculateThresholdRates(vals),
        streaks: calculateStreakMetrics(vals),
        hasTs: roundsList.some(function(r) { return !!r.time; })
    };
}

function compareDatasets(listA, listB) {
    var a = compareWindowMetrics(listA);
    var b = compareWindowMetrics(listB);
    var diffs = {};
    ['1.5', '2', '3', '5', '10'].forEach(function(k) {
        diffs[k] = a.rates[k] - b.rates[k];
    });
    return { a: a, b: b, diffs: diffs };
}

function calculateHourlyStats(roundsList) {
    var buckets = {};
    for (var i = 0; i < roundsList.length; i++) {
        var r = roundsList[i];
        if (!r.time) continue;
        var h = new Date(r.time).getHours();
        if (!buckets[h]) buckets[h] = [];
        buckets[h].push(r.value);
    }
    var hours = Object.keys(buckets).map(Number).sort(function(a, b) { return a - b; });
    return hours.map(function(h) {
        var st = calculateStatistics(buckets[h]);
        return { hour: h, count: st.count, mean: st.mean, median: st.median, stdDev: st.stdDev };
    });
}

// Implementacao unica do merge horario A/B — usada pela UI (Comparacao) e pelo export analitico.
function mergeHourlyStats(listA, listB) {
    var mapA = {}, mapB = {}, union = {};
    calculateHourlyStats(listA).forEach(function(h) { mapA[h.hour] = h; union[h.hour] = true; });
    calculateHourlyStats(listB).forEach(function(h) { mapB[h.hour] = h; union[h.hour] = true; });
    var hours = Object.keys(union).map(Number).sort(function(x, y) { return x - y; });
    return { mapA: mapA, mapB: mapB, hours: hours };
}

function fmtNum(x, digits) {
    return isFinite(x) ? x.toFixed(digits === undefined ? 2 : digits) : '--';
}

// === Autocorrelacao (funcoes puras) ===
// Formula ACF(k) = Σ[(x_t - mean)(x_{t-k} - mean)] / Σ[(x_t - mean)^2]
// Media unica da serie inteira. Calculo O(n*k) sem sort por lag.
function acfInterpretation(acf) {
    if (acf === null || !isFinite(acf)) return 'Indefinida \u2014 vari\u00e2ncia zero';
    var a = Math.abs(acf);
    if (a < 0.10) return 'depend\u00eancia linear muito baixa';
    if (a < 0.30) return 'depend\u00eancia linear baixa';
    if (a < 0.50) return 'depend\u00eancia linear moderada';
    return 'depend\u00eancia linear elevada';
}

function calculateAutocorrelation(values, maxLag) {
    var n = values ? values.length : 0;
    if (n < 2) {
        return { n: n, mean: NaN, variance: NaN, maxLag: maxLag, values: [], referenceBand: NaN, valid: false, reason: 'Necess\u00e1rio: 2 rodadas' };
    }
    var sum = 0; for (var i = 0; i < n; i++) sum += values[i];
    var mean = sum / n;
    var denom = 0; for (var j = 0; j < n; j++) { var d = values[j] - mean; denom += d * d; }
    if (denom === 0) {
        var vals = [];
        var eff = Math.min(maxLag, n - 1);
        for (var k = 1; k <= eff; k++) vals.push({ lag: k, acf: null, interpretation: 'Indefinida \u2014 vari\u00e2ncia zero' });
        return { n: n, mean: mean, variance: 0, maxLag: maxLag, values: vals, referenceBand: NaN, valid: false, reason: 'Indefinida \u2014 vari\u00e2ncia zero' };
    }
    var out = [];
    var limit = Math.min(maxLag, n - 1);
    for (var k2 = 1; k2 <= limit; k2++) {
        var num = 0;
        for (var t = k2; t < n; t++) num += (values[t] - mean) * (values[t - k2] - mean);
        var acf = num / denom;
        out.push({ lag: k2, acf: acf, interpretation: acfInterpretation(acf) });
    }
    return { n: n, mean: mean, variance: denom / n, maxLag: maxLag, values: out, referenceBand: 1.96 / Math.sqrt(n), valid: true, reason: '' };
}

// === Modulo Volatilidade (UI) ===
function updateVolatilityModule() {
    var vals = filteredRounds.map(function(r) { return r.value; });
    var st = calculateStatistics(vals);

    document.getElementById('volMean').textContent = fmtNum(st.mean);
    document.getElementById('volMedian').textContent = fmtNum(st.median);
    document.getElementById('volStd').textContent = fmtNum(st.stdDev);
    document.getElementById('volVar').textContent = fmtNum(st.variance);
    document.getElementById('volCV').textContent = isFinite(st.cv) ? (st.cv * 100).toFixed(1) + '%' : '--';
    document.getElementById('volMin').textContent = fmtNum(st.min);
    document.getElementById('volMax').textContent = fmtNum(st.max);
    document.getElementById('volP10').textContent = fmtNum(st.p10);
    document.getElementById('volP25').textContent = fmtNum(st.p25);
    document.getElementById('volP50').textContent = fmtNum(st.p50);
    document.getElementById('volP75').textContent = fmtNum(st.p75);
    document.getElementById('volP90').textContent = fmtNum(st.p90);
    document.getElementById('volP95').textContent = fmtNum(st.p95);

    [10, 25, 50, 100].forEach(function(w) {
        var box = document.getElementById('mvBox' + w);
        if (!box) return;
        var mv = calculateMovingVolatility(vals, w);
        var valEl = box.querySelector('b');
        if (mv.length > 0) {
            box.classList.remove('insufficient');
            valEl.textContent = mv[mv.length - 1].std.toFixed(3);
            valEl.title = 'Desvio-padrao movel atual (janela ' + w + ')';
        } else {
            box.classList.add('insufficient');
            valEl.textContent = 'Necessario: ' + w + ' rodadas';
            valEl.title = '';
        }
    });

    var chip = document.getElementById('volSampleChip');
    if (chip) {
        var ss = sampleSizeLabel(vals.length);
        chip.textContent = ss.label;
        chip.className = 'ss-chip ' + ss.cls;
    }
}

function updateVolatilityChart() {
    if (!volatilityChart) return;
    var vals = filteredRounds.map(function(r) { return r.value; });
    var mv = calculateMovingVolatility(vals, currentVolWindow);

    if (mv.length === 0) {
        volatilityChart.data.labels = [];
        volatilityChart.data.datasets[0].data = [];
        volatilityChart.update();
        return;
    }

    var tsCount = 0;
    for (var i = 0; i < filteredRounds.length; i++) { if (filteredRounds[i].time) tsCount++; }
    var useTime = tsCount >= filteredRounds.length * 0.5;

    volatilityChart.data.labels = mv.map(function(pt) {
        if (useTime) {
            var r = filteredRounds[pt.index];
            var d = new Date(r.time);
            var pad = function(x) { return (x < 10 ? '0' : '') + x; };
            return pad(d.getHours()) + ':' + pad(d.getMinutes());
        }
        return '#' + (pt.index + 1);
    });
    volatilityChart.data.datasets[0].data = mv.map(function(pt) { return pt.std; });
    volatilityChart.update();
}

function setVolWindow(val, btn) {
    currentVolWindow = parseInt(val);
    btn.parentElement.querySelectorAll('.tab-btn').forEach(function(b) { b.classList.remove('active'); });
    btn.classList.add('active');
    updateVolatilityChart();
    saveSettingsPrefs();
}

// === Modulo Comparacao (UI) ===
function renderComparison() {
    var wrap = document.getElementById('comparisonContent');
    if (!wrap) return;

    var typeA = document.getElementById('compWindowA').value;
    var typeB = document.getElementById('compWindowB').value;
    var cmp = compareDatasets(resolveWindowList(typeA), resolveWindowList(typeB));

    function cell(x, d) { return '<td>' + fmtNum(x, d === undefined ? 2 : d) + '</td>'; }

    function rateRow(label, key) {
        var av = cmp.a.rates[key], bv = cmp.b.rates[key], diff = cmp.diffs[key];
        var diffCls = !isFinite(diff) || Math.abs(diff) < 0.05 ? 'diff-zero' : diff > 0 ? 'diff-pos' : 'diff-neg';
        var sign = isFinite(diff) && diff > 0 ? '+' : '';
        return '<tr><td>' + label + '</td>' +
            '<td>' + (isFinite(av) ? av.toFixed(1) + '%' : '--') + '</td>' +
            '<td>' + (isFinite(bv) ? bv.toFixed(1) + '%' : '--') + '</td>' +
            '<td class="' + diffCls + '">' + (isFinite(diff) ? sign + diff.toFixed(1) + ' pp' : '--') + '</td></tr>';
    }

    function statRow(label, pick, d) {
        return '<tr><td>' + label + '</td>' + cell(pick(cmp.a), d) + cell(pick(cmp.b), d) + '<td class="diff-zero">--</td></tr>';
    }

    var html = '<div style="padding:10px 20px 6px"><table class="compare-table"><thead><tr>' +
        '<th>Metrica</th><th>Janela A (' + cmp.a.count + ')</th><th>Janela B (' + cmp.b.count + ')</th><th>Diferenca</th></tr></thead><tbody>';

    html += statRow('Media', function(w) { return w.stats.mean; });
    html += statRow('Mediana', function(w) { return w.stats.median; });
    html += statRow('Desvio-padrao', function(w) { return w.stats.stdDev; });
    html += statRow('Minimo', function(w) { return w.stats.min; });
    html += statRow('Maximo', function(w) { return w.stats.max; });
    html += statRow('P25', function(w) { return w.stats.p25; });
    html += statRow('P75', function(w) { return w.stats.p75; });
    html += statRow('P90', function(w) { return w.stats.p90; });
    html += rateRow('% &ge; 1.5x', '1.5');
    html += rateRow('% &ge; 2x', '2');
    html += rateRow('% &ge; 3x', '3');
    html += rateRow('% &ge; 5x', '5');
    html += rateRow('% &ge; 10x', '10');
    html += statRow('Maior streak baixo (&lt;2x)', function(w) { return w.streaks.maxLow; }, 0);
    html += statRow('Maior streak alto (&ge;3x)', function(w) { return w.streaks.maxHigh; }, 0);
    html += '</tbody></table>';

    html += '<div class="ss-chip" style="display:inline-block;margin-top:8px">' + sampleSizeLabel(cmp.a.count).label + ' (A) &bull; ' + sampleSizeLabel(cmp.b.count).label + ' (B)</div>';
    html += '</div>';

    if (cmp.a.hasTs && cmp.b.hasTs) {
        var merged = mergeHourlyStats(resolveWindowList(typeA), resolveWindowList(typeB));
        var mapA = merged.mapA;
        var mapB = merged.mapB;
        var hourKeys = merged.hours;

        html += '<div class="hourly-block"><h4>Comparacao temporal por hora (estatistica descritiva)</h4>';
        html += '<table class="compare-table"><thead><tr><th>Hora</th><th>Qtd A</th><th>Qtd B</th><th>Media A</th><th>Media B</th><th>Mediana A</th><th>Mediana B</th><th>Desvio A</th><th>Desvio B</th></tr></thead><tbody>';
        var bestMean = null;
        hourKeys.forEach(function(h) {
            var ra = mapA[h], rb = mapB[h];
            html += '<tr><td>' + h + 'h</td>' +
                '<td>' + (ra ? ra.count : '--') + '</td><td>' + (rb ? rb.count : '--') + '</td>' +
                cell(ra ? ra.mean : NaN) + cell(rb ? rb.mean : NaN) +
                cell(ra ? ra.median : NaN) + cell(rb ? rb.median : NaN) +
                cell(ra ? ra.stdDev : NaN) + cell(rb ? rb.stdDev : NaN) + '</tr>';
            if (ra && isFinite(ra.mean) && (bestMean === null || ra.mean > bestMean.mean)) bestMean = { hour: h, mean: ra.mean, kind: 'A' };
            if (rb && isFinite(rb.mean) && (bestMean === null || rb.mean > bestMean.mean)) bestMean = { hour: h, mean: rb.mean, kind: 'B' };
        });
        html += '</tbody></table>';
        if (bestMean) {
            html += '<p class="module-note" style="margin:8px 0 0">Maior media observada: ' + bestMean.mean.toFixed(2) + 'x as ' + bestMean.hour + 'h (janela ' + bestMean.kind + '). Maior dispersao observada indicada pelo desvio-padrao por hora.</p>';
        }
        html += '</div>';
    } else {
        html += '<p class="module-note" style="margin:8px 20px">Comparacao temporal indisponivel: ambas as janelas precisam de rodadas com horario.</p>';
    }

    wrap.innerHTML = html;
}

function onComparisonChange() {
    saveSettingsPrefs();
    renderComparison();
}

// === Autocorrelacao (UI) ===
function updateAutocorrelationModule(mode) {
    mode = mode || currentAcfMode;
    var vals, title, labelPrefix;
    if (mode === 'retornos') {
        vals = calculateLogReturns(filteredRounds);
        title = 'Autocorrela\u00e7\u00e3o dos Retornos Logar\u00edtmicos';
        labelPrefix = 'Retornos';
    } else {
        vals = filteredRounds.map(function(r) { return r.value; });
        title = 'Autocorrela\u00e7\u00e3o dos Multiplicadores';
        labelPrefix = 'Multiplicadores';
    }
    var res = calculateAutocorrelation(vals, currentAcfLag);
    var summaryEl = document.getElementById('acfSummary');
    var tableWrap = document.getElementById('acfTableWrap');
    var noteEl = document.getElementById('acfGlobalNote');
    var titleEl = document.getElementById('acfTitle');
    if (!summaryEl || !tableWrap) return;

    var ss = sampleSizeLabel(vals.length);
    summaryEl.innerHTML = '<div class="ss-chip ' + ss.cls + '" style="display:inline-block;margin-bottom:6px">' + ss.label + '</div>' +
        '<span style="font-size:12px;color:var(--text-secondary);margin-left:8px">' + labelPrefix + ' analisados: ' + res.n +
        ' \u00b7 Lags calculados: ' + res.values.length + ' \u00b7 Refer\u00eancia aproximada de \u00b11.96/\u221an = \u00b1' + (isFinite(res.referenceBand) ? res.referenceBand.toFixed(3) : '--') + '</span>';
    if (titleEl) titleEl.textContent = title;

    if (!res.valid) {
        var needed = res.reason.indexOf('2 rodadas') !== -1 ? 'Necess\u00e1rio: 2 rodadas' : res.reason;
        // Se n>=2 mas variancia zero
        if (res.n >= 2 && res.variance === 0) {
            tableWrap.innerHTML = '<table class="compare-table"><thead><tr><th>Lag</th><th>ACF</th><th>Interpreta\u00e7\u00e3o</th></tr></thead><tbody>' +
                res.values.map(function(v){ return '<tr><td>' + v.lag + '</td><td>--</td><td>' + v.interpretation + '</td></tr>'; }).join('') + '</tbody></table>';
            noteEl.textContent = 'Os lags calculados apresentam vari\u00e2ncia zero na amostra; autocorrela\u00e7\u00e3o indefinida. Isso descreve a amostra analisada e n\u00e3o permite inferir comportamento futuro.';
        } else {
            tableWrap.innerHTML = '<div style="padding:8px;color:var(--text-muted);font-size:13px">' + needed + '</div>';
            // Ainda mostrar lag faltante se n>=2 mas lag>=n
            if (res.n >= 2 && res.values.length < currentAcfLag) {
                tableWrap.innerHTML += '<div style="padding:4px 8px;color:var(--text-muted);font-size:11px">Lags ' + (res.values.length + 1) + '–' + currentAcfLag + ': Necess\u00e1rio: ' + (res.values.length + 2) + '+ rodadas</div>';
            }
            noteEl.textContent = res.n < 10 ? 'Amostra muito pequena para interpreta\u00e7\u00e3o.' : '';
        }
        // Mesmo quando invalido, popular resumo de maiores se houver valores?
        updateAcfChart(mode);
        return;
    }

    // Tabela
    var rows = res.values.map(function(v){
        var acfStr = (v.acf >= 0 ? '+' : '') + v.acf.toFixed(3);
        return '<tr><td>' + v.lag + '</td><td>' + acfStr + '</td><td>' + v.interpretation + ' observada</td></tr>';
    }).join('');
    if (res.values.length < currentAcfLag) {
        rows += '<tr><td colspan="3" style="color:var(--text-muted);font-size:11px">Lags ' + (res.values.length + 1) + '–' + currentAcfLag + ': Necess\u00e1rio: ' + (res.values.length + 2) + '+ rodadas</td></tr>';
    }
    tableWrap.innerHTML = '<table class="compare-table"><thead><tr><th>Lag</th><th>ACF</th><th>Interpreta\u00e7\u00e3o</th></tr></thead><tbody>' + rows + '</tbody></table>';

    // Resumo maiores
    var maxPos = null, maxNeg = null;
    res.values.forEach(function(v){
        if (!isFinite(v.acf)) return;
        if (maxPos === null || v.acf > maxPos.acf) maxPos = v;
        if (maxNeg === null || v.acf < maxNeg.acf) maxNeg = v;
    });
    var summaryNote = labelPrefix + ' analisados: ' + res.n + ' \u00b7 Lags calculados: ' + res.values.length;
    if (maxPos) summaryNote += ' \u00b7 Maior ACF positiva: ' + (maxPos.acf >= 0 ? '+' : '') + maxPos.acf.toFixed(3) + ' (lag ' + maxPos.lag + ')';
    if (maxNeg) summaryNote += ' \u00b7 Maior ACF negativa: ' + maxNeg.acf.toFixed(3) + ' (lag ' + maxNeg.lag + ')';
    summaryEl.innerHTML = '<div class="ss-chip ' + ss.cls + '" style="display:inline-block;margin-bottom:6px">' + ss.label + '</div>' +
        '<div style="font-size:12px;color:var(--text-secondary)">' + summaryNote + '</div>' +
        '<div style="font-size:12px;color:var(--text-secondary)">Refer\u00eancia aproximada de \u00b11.96/\u221an = \u00b1' + res.referenceBand.toFixed(3) + '</div>';

    // Nota global descritiva
    var anyElevated = res.values.some(function(v){ return isFinite(v.acf) && Math.abs(v.acf) >= 0.30; });
    if (!anyElevated) noteEl.textContent = 'Os lags calculados apresentam baixa depend\u00eancia linear observada.';
    else noteEl.textContent = 'Foram observadas autocorrela\u00e7\u00f5es diferentes de zero em alguns lags. Isso descreve a amostra analisada e n\u00e3o permite inferir comportamento futuro.';

    updateAcfChart(mode);
}

function updateAcfChart(mode) {
    mode = mode || currentAcfMode;
    var vals;
    if (mode === 'retornos') {
        vals = calculateLogReturns(filteredRounds);
    } else {
        vals = filteredRounds.map(function(r) { return r.value; });
    }
    var res = calculateAutocorrelation(vals, currentAcfLag);
    if (!acfChart) return;
    if (!res.valid || res.values.length === 0) {
        acfChart.data.labels = [];
        acfChart.data.datasets.forEach(function(ds){ ds.data = []; });
        acfChart.update();
        return;
    }
    acfChart.data.labels = res.values.map(function(v){ return v.lag; });
    acfChart.data.datasets[0].data = res.values.map(function(v){ return v.acf; });
    var band = res.referenceBand;
    acfChart.data.datasets[1].data = res.values.map(function(){ return band; });
    acfChart.data.datasets[2].data = res.values.map(function(){ return -band; });
    acfChart.update();
}

function setAcfLag(val) {
    currentAcfLag = parseInt(val);
    saveSettingsPrefs();
    updateAutocorrelationModule();
}

function setAcfMode(mode) {
    currentAcfMode = mode;
    saveSettingsPrefs();
    updateAutocorrelationModule();
}

// === Relatorios analiticos (CSV) ===
function csvEscape(v) {
    var s = String(v);
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
}

function csvRow(cells) {
    return cells.map(csvEscape).join(',');
}

function buildReportFileName(kind) {
    var d = new Date().toISOString().slice(0, 10);
    return ('jetx-' + kind + '-' + d + '.csv').replace(/[^\w.\-]/g, '-');
}

function describeWindowType(type) {
    if (type === 'all') return 'Historico completo';
    if (TIME_FILTER_HOURS[type]) return 'Ultimas ' + TIME_FILTER_HOURS[type] + 'h';
    if (type === 'custom') return 'Periodo personalizado';
    var n = parseInt(type);
    return n ? 'Ultimas ' + n : type;
}

function listTimeBounds(list) {
    var minT = null, maxT = null;
    for (var i = 0; i < list.length; i++) {
        if (!list[i].time) continue;
        var t = new Date(list[i].time).getTime();
        if (isNaN(t)) continue;
        if (minT === null || t < minT) minT = t;
        if (maxT === null || t > maxT) maxT = t;
    }
    if (minT === null) return { hasTs: false, start: '', end: '' };
    return { hasTs: true, start: new Date(minT).toISOString(), end: new Date(maxT).toISOString() };
}

function ppDiff(diff) {
    if (!isFinite(diff)) return '--';
    return (diff > 0 ? '+' : '') + diff.toFixed(2) + ' pp';
}

// Retorna string CSV com BOM ou null quando nao ha dados suficientes
function buildComparisonReportCsv(listA, nameA, listB, nameB) {
    if (!listA || !listB || listA.length === 0 || listB.length === 0) return null;
    var cmp = compareDatasets(listA, listB);
    var boundsA = listTimeBounds(listA);
    var boundsB = listTimeBounds(listB);

    var lines = ['\uFEFF' + csvRow(['Categoria', 'Metrica', 'Janela A', 'Janela B', 'Diferenca'])];
    lines.push(csvRow(['Janela', 'Nome', nameA, nameB, '']));
    lines.push(csvRow(['Janela', 'Quantidade', cmp.a.count, cmp.b.count, cmp.b.count - cmp.a.count]));
    lines.push(csvRow(['Janela', 'Inicio', boundsA.hasTs ? boundsA.start : 'sem timestamp', boundsB.hasTs ? boundsB.start : 'sem timestamp', '']));
    lines.push(csvRow(['Janela', 'Fim', boundsA.hasTs ? boundsA.end : 'sem timestamp', boundsB.hasTs ? boundsB.end : 'sem timestamp', '']));
    lines.push(csvRow(['Janela', 'Timezone', boundsA.hasTs ? 'UTC' : '--', boundsB.hasTs ? 'UTC' : '--', '']));

    function statLine(cat, label, av, bv, d) {
        lines.push(csvRow([cat, label, fmtNum(av, d), fmtNum(bv, d), isFinite(av) && isFinite(bv) ? (bv - av > 0 ? '+' : '') + (bv - av).toFixed(d === undefined ? 2 : d) : '--']));
    }
    statLine('Resumo', 'Media', cmp.a.stats.mean, cmp.b.stats.mean);
    statLine('Resumo', 'Mediana', cmp.a.stats.median, cmp.b.stats.median);
    statLine('Resumo', 'Desvio-padrao', cmp.a.stats.stdDev, cmp.b.stats.stdDev);
    statLine('Resumo', 'CV (%)', cmp.a.stats.cv * 100, cmp.b.stats.cv * 100, 1);
    statLine('Resumo', 'Minimo', cmp.a.stats.min, cmp.b.stats.min);
    statLine('Resumo', 'Maximo', cmp.a.stats.max, cmp.b.stats.max);
    statLine('Resumo', 'P25', cmp.a.stats.p25, cmp.b.stats.p25);
    statLine('Resumo', 'P75', cmp.a.stats.p75, cmp.b.stats.p75);
    statLine('Resumo', 'P90', cmp.a.stats.p90, cmp.b.stats.p90);

    ['1.5', '2', '3', '5', '10'].forEach(function(k) {
        lines.push(csvRow(['Distribuicao', '% >= ' + k + 'x',
            isFinite(cmp.a.rates[k]) ? cmp.a.rates[k].toFixed(1) + '%' : '--',
            isFinite(cmp.b.rates[k]) ? cmp.b.rates[k].toFixed(1) + '%' : '--',
            ppDiff(cmp.diffs[k])]));
    });

    lines.push(csvRow(['Sequencias', 'Maior streak baixo (<2x)', cmp.a.streaks.maxLow, cmp.b.streaks.maxLow, Math.abs(cmp.b.streaks.maxLow - cmp.a.streaks.maxLow)]));
    lines.push(csvRow(['Sequencias', 'Maior streak alto (>=3x)', cmp.a.streaks.maxHigh, cmp.b.streaks.maxHigh, Math.abs(cmp.b.streaks.maxHigh - cmp.a.streaks.maxHigh)]));

    return lines.join('\r\n');
}

function buildVolatilityReportCsv(values, windowSize, timestamps) {
    if (!values || values.length === 0) return null;
    var st = calculateStatistics(values);
    var lines = ['\uFEFF' + csvRow(['Tipo', 'Indice', 'Timestamp', 'Janela', 'DesvioPadrao'])];
    lines.push(csvRow(['Resumo', 'Quantidade', st.count, '', '']));
    lines.push(csvRow(['Resumo', 'Media', fmtNum(st.mean), '', '']));
    lines.push(csvRow(['Resumo', 'Mediana', fmtNum(st.median), '', '']));
    lines.push(csvRow(['Resumo', 'Variancia', fmtNum(st.variance), '', '']));
    lines.push(csvRow(['Resumo', 'Desvio-padrao', fmtNum(st.stdDev), '', '']));
    lines.push(csvRow(['Resumo', 'CV (%)', isFinite(st.cv) ? (st.cv * 100).toFixed(1) : '--', '', '']));
    lines.push(csvRow(['Resumo', 'Minimo', fmtNum(st.min), '', '']));
    lines.push(csvRow(['Resumo', 'Maximo', fmtNum(st.max), '', '']));
    ['10', '25', '50', '75', '90', '95'].forEach(function(p) {
        var key = 'p' + p;
        lines.push(csvRow(['Resumo', 'P' + p, fmtNum(st[key]), '', '']));
    });
    lines.push(csvRow(['Resumo', 'Timezone', timestamps && timestamps.some(Boolean) ? 'UTC' : '--', '', '']));

    var mv = calculateMovingVolatility(values, windowSize);
    for (var i = 0; i < mv.length; i++) {
        var ts = timestamps && timestamps[mv[i].index] ? timestamps[mv[i].index] : '';
        lines.push(csvRow(['MovingVolatility', mv[i].index, ts, windowSize, mv[i].std.toFixed(4)]));
    }
    return lines.join('\r\n');
}

function buildFullAnalyticReportCsv(totalCount, analyzedList, filterDesc, compListA, nameA, compListB, nameB) {
    if (!analyzedList || analyzedList.length === 0) return null;
    var vals = analyzedList.map(function(r) { return r.value; });
    var st = calculateStatistics(vals);
    var rates = calculateThresholdRates(vals);
    var streaks = calculateStreakMetrics(vals);
    var hasTs = analyzedList.some(function(r) { return !!r.time; });

    var lines = ['\uFEFF' + csvRow(['Secao', 'Categoria', 'Metrica', 'ValorA', 'ValorB', 'Diferenca'])];

    lines.push(csvRow(['CONTEXTO', 'Dataset', 'Historico total', totalCount, '', '']));
    lines.push(csvRow(['CONTEXTO', 'Dataset', 'Dados analisados', vals.length, '', '']));
    lines.push(csvRow(['CONTEXTO', 'Dataset', 'Filtro', filterDesc, '', '']));
    lines.push(csvRow(['CONTEXTO', 'Dataset', 'Timezone', hasTs ? 'UTC' : '--', '', '']));

    lines.push(csvRow(['KPI', 'Estatistica', 'Media', fmtNum(st.mean), '', '']));
    lines.push(csvRow(['KPI', 'Estatistica', 'Mediana', fmtNum(st.median), '', '']));
    lines.push(csvRow(['KPI', 'Estatistica', 'Desvio-padrao', fmtNum(st.stdDev), '', '']));
    lines.push(csvRow(['KPI', 'Estatistica', 'CV (%)', isFinite(st.cv) ? (st.cv * 100).toFixed(1) : '--', '', '']));
    lines.push(csvRow(['KPI', 'Estatistica', 'Minimo', fmtNum(st.min), '', '']));
    lines.push(csvRow(['KPI', 'Estatistica', 'Maximo', fmtNum(st.max), '', '']));

    var bins = [
        ['1.0-1.5x', 1, 1.5], ['1.5-2x', 1.5, 2], ['2-3x', 2, 3], ['3-5x', 3, 5],
        ['5-10x', 5, 10], ['10-25x', 10, 25], ['25-50x', 25, 50], ['50-100x', 50, 100], ['100x+', 100, Infinity]
    ];
    bins.forEach(function(b) {
        var count = 0;
        for (var i = 0; i < vals.length; i++) if (vals[i] >= b[1] && vals[i] < b[2]) count++;
        lines.push(csvRow(['DISTRIBUICAO', 'Faixa', b[0], count, (count / vals.length * 100).toFixed(1) + '%', '']));
    });

    ['1.5', '2', '3', '5', '10'].forEach(function(k) {
        var observed = rates[k];
        var theoretical = (RTP / 100) / parseFloat(k) * 100;
        lines.push(csvRow(['PROBABILIDADES', '% >= ' + k + 'x', 'Observada vs teorica',
            isFinite(observed) ? observed.toFixed(1) + '%' : '--',
            theoretical.toFixed(1) + '%',
            isFinite(observed) ? ((observed - theoretical > 0 ? '+' : '') + (observed - theoretical).toFixed(1)) + ' pp' : '--']));
    });

    lines.push(csvRow(['STREAKS', 'Sequencias', 'Maior streak baixo (<2x)', streaks.maxLow, '', '']));
    lines.push(csvRow(['STREAKS', 'Sequencias', 'Maior streak alto (>=3x)', streaks.maxHigh, '', '']));

    var mvLast = calculateMovingVolatility(vals, currentVolWindow);
    lines.push(csvRow(['VOLATILIDADE', 'Janela movel atual', String(currentVolWindow),
        mvLast.length ? mvLast[mvLast.length - 1].std.toFixed(4) : 'insuficiente', '', '']));
    lines.push(csvRow(['VOLATILIDADE', 'Amostra', sampleSizeLabel(vals.length).label, vals.length, '', '']));

    if (compListA && compListB && compListA.length > 0 && compListB.length > 0) {
        var cmp = compareDatasets(compListA, compListB);
        lines.push(csvRow(['COMPARACAO', nameA + ' vs ' + nameB, 'Quantidade', cmp.a.count, cmp.b.count, cmp.b.count - cmp.a.count]));
        lines.push(csvRow(['COMPARACAO', nameA + ' vs ' + nameB, 'Media', fmtNum(cmp.a.stats.mean), fmtNum(cmp.b.stats.mean), (cmp.b.stats.mean - cmp.a.stats.mean > 0 ? '+' : '') + (cmp.b.stats.mean - cmp.a.stats.mean).toFixed(2)]));
        ['2', '5', '10'].forEach(function(k) {
            lines.push(csvRow(['COMPARACAO', nameA + ' vs ' + nameB, '% >= ' + k + 'x',
                cmp.a.rates[k].toFixed(1) + '%', cmp.b.rates[k].toFixed(1) + '%', ppDiff(cmp.diffs[k])]));
        });

        var bothTs = compListA.some(function(r) { return !!r.time; }) && compListB.some(function(r) { return !!r.time; });
        if (!bothTs) {
            lines.push(csvRow(['HORARIO', 'Status', 'Disponibilidade', 'Sem timestamps', '', '']));
        } else {
            var mh = mergeHourlyStats(compListA, compListB);
            var pad2 = function(x) { return (x < 10 ? '0' : '') + x; };
            mh.hours.forEach(function(h) {
                var ra = mh.mapA[h], rb = mh.mapB[h];
                var cat = 'Hora ' + pad2(h);
                lines.push(csvRow(['HORARIO', cat, 'Quantidade', ra ? ra.count : '--', rb ? rb.count : '--', ra && rb ? rb.count - ra.count : '--']));
                lines.push(csvRow(['HORARIO', cat, 'Media', ra ? fmtNum(ra.mean) : '--', rb ? fmtNum(rb.mean) : '--',
                    ra && rb ? (rb.mean - ra.mean > 0 ? '+' : '') + (rb.mean - ra.mean).toFixed(2) : '--']));
                lines.push(csvRow(['HORARIO', cat, 'Mediana', ra ? fmtNum(ra.median) : '--', rb ? fmtNum(rb.median) : '--',
                    ra && rb ? (rb.median - ra.median > 0 ? '+' : '') + (rb.median - ra.median).toFixed(2) : '--']));
                lines.push(csvRow(['HORARIO', cat, 'Desvio Padrao', ra ? fmtNum(ra.stdDev) : '--', rb ? fmtNum(rb.stdDev) : '--',
                    ra && rb ? (rb.stdDev - ra.stdDev > 0 ? '+' : '') + (rb.stdDev - ra.stdDev).toFixed(2) : '--']));
            });
        }
    }

    // AUTOCORRELACAO - usa filteredRounds (analisadas) e currentAcfLag
    var acfVals = vals;
    var acfRes = calculateAutocorrelation(acfVals, currentAcfLag);
    if (!acfRes.valid) {
        lines.push(csvRow(['AUTOCORRELACAO', 'Status', acfRes.reason || 'Indispon\u00edvel', '', '', '']));
        if (acfRes.values && acfRes.values.length > 0) {
            acfRes.values.forEach(function(v){
                var acfStr = v.acf === null ? '--' : (v.acf >= 0 ? '+' : '') + v.acf.toFixed(3);
                lines.push(csvRow(['AUTOCORRELACAO', 'Lag ' + v.lag, 'ACF', acfStr, v.interpretation, '']));
            });
        }
        if (acfRes.n >= 2 && acfRes.values.length < currentAcfLag) {
            for (var k2 = acfRes.values.length + 1; k2 <= currentAcfLag; k2++) {
                lines.push(csvRow(['AUTOCORRELACAO', 'Lag ' + k2, 'ACF', 'Necess\u00e1rio: ' + (k2 + 1) + ' rodadas', '', '']));
            }
        }
    } else {
        lines.push(csvRow(['AUTOCORRELACAO', 'Resumo', 'Rodadas', acfRes.n, '', '']));
        lines.push(csvRow(['AUTOCORRELACAO', 'Resumo', 'Lag m\u00e1ximo', acfRes.maxLag, '', '']));
        lines.push(csvRow(['AUTOCORRELACAO', 'Resumo', 'Banda de refer\u00eancia', '\u00b1' + acfRes.referenceBand.toFixed(4), '', '']));
        var maxPos = null, maxNeg = null;
        acfRes.values.forEach(function(v){
            if (!isFinite(v.acf)) return;
            if (maxPos === null || v.acf > maxPos.acf) maxPos = v;
            if (maxNeg === null || v.acf < maxNeg.acf) maxNeg = v;
        });
        if (maxPos) lines.push(csvRow(['AUTOCORRELACAO', 'Resumo', 'Maior ACF positiva', (maxPos.acf >= 0 ? '+' : '') + maxPos.acf.toFixed(3), 'Lag ' + maxPos.lag, '']));
        if (maxNeg) lines.push(csvRow(['AUTOCORRELACAO', 'Resumo', 'Maior ACF negativa', maxNeg.acf.toFixed(3), 'Lag ' + maxNeg.lag, '']));
        acfRes.values.forEach(function(v){
            var acfStr2 = (v.acf >= 0 ? '+' : '') + v.acf.toFixed(3);
            lines.push(csvRow(['AUTOCORRELACAO', 'Lag ' + v.lag, 'ACF', acfStr2, v.interpretation, '']));
        });
        if (acfRes.values.length < currentAcfLag) {
            for (var k3 = acfRes.values.length + 1; k3 <= currentAcfLag; k3++) {
                lines.push(csvRow(['AUTOCORRELACAO', 'Lag ' + k3, 'ACF', 'Necess\u00e1rio: ' + (k3 + 1) + ' rodadas', '', '']));
            }
        }
    }

    // AUTOCORRELACAO DOS RETORNOS LOGARITMICOS
    var logReturnsVals = calculateLogReturns(analyzedList);
    var acfReturnsRes = calculateAutocorrelation(logReturnsVals, currentAcfLag);
    if (!acfReturnsRes.valid) {
        lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Status', acfReturnsRes.reason || 'Indispon\u00edvel', '', '', '']));
        if (acfReturnsRes.values && acfReturnsRes.values.length > 0) {
            acfReturnsRes.values.forEach(function(v){
                var acfStr = v.acf === null ? '--' : (v.acf >= 0 ? '+' : '') + v.acf.toFixed(3);
                lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Lag ' + v.lag, 'ACF', acfStr, v.interpretation, '']));
            });
        }
        if (acfReturnsRes.n >= 2 && acfReturnsRes.values.length < currentAcfLag) {
            for (var k4 = acfReturnsRes.values.length + 1; k4 <= currentAcfLag; k4++) {
                lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Lag ' + k4, 'ACF', 'Necess\u00e1rio: ' + (k4 + 1) + ' rodadas', '', '']));
            }
        }
    } else {
        lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Resumo', 'Retornos', acfReturnsRes.n, '', '']));
        lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Resumo', 'Lag m\u00e1ximo', acfReturnsRes.maxLag, '', '']));
        lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Resumo', 'Banda de refer\u00eancia', '\u00b1' + acfReturnsRes.referenceBand.toFixed(4), '', '']));
        var maxPos = null, maxNeg = null;
        acfReturnsRes.values.forEach(function(v){
            if (!isFinite(v.acf)) return;
            if (maxPos === null || v.acf > maxPos.acf) maxPos = v;
            if (maxNeg === null || v.acf < maxNeg.acf) maxNeg = v;
        });
        if (maxPos) lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Resumo', 'Maior ACF positiva', (maxPos.acf >= 0 ? '+' : '') + maxPos.acf.toFixed(3), 'Lag ' + maxPos.lag, '']));
        if (maxNeg) lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Resumo', 'Maior ACF negativa', maxNeg.acf.toFixed(3), 'Lag ' + maxNeg.lag, '']));
        acfReturnsRes.values.forEach(function(v){
            var acfStr2 = (v.acf >= 0 ? '+' : '') + v.acf.toFixed(3);
            lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Lag ' + v.lag, 'ACF', acfStr2, v.interpretation, '']));
        });
        if (acfReturnsRes.values.length < currentAcfLag) {
            for (var k4 = acfReturnsRes.values.length + 1; k4 <= currentAcfLag; k4++) {
                lines.push(csvRow(['AUTOCORRELACAO_RETORNOS', 'Lag ' + k4, 'ACF', 'Necess\u00e1rio: ' + (k4 + 1) + ' rodadas', '', '']));
            }
        }
    }

    return lines.join('\r\n');
}

function exportComparisonReport() {
    var typeA = document.getElementById('compWindowA').value;
    var typeB = document.getElementById('compWindowB').value;
    var listA = resolveWindowList(typeA);
    var listB = resolveWindowList(typeB);
    var csv = buildComparisonReportCsv(listA, describeWindowType(typeA), listB, describeWindowType(typeB));
    if (!csv) { showToast('Dados insuficientes para exportar este relatorio.', 'warning'); return; }
    downloadCsv(csv, buildReportFileName('comparacao'), 'Relatorio de comparacao exportado.');
}

function exportVolatilityReport() {
    var vals = filteredRounds.map(function(r) { return r.value; });
    if (vals.length === 0) { showToast('Dados insuficientes para exportar este relatorio.', 'warning'); return; }
    var times = filteredRounds.map(function(r) { return r.time || ''; });
    var csv = buildVolatilityReportCsv(vals, currentVolWindow, times);
    if (!csv) { showToast('Dados insuficientes para exportar este relatorio.', 'warning'); return; }
    downloadCsv(csv, buildReportFileName('volatilidade'), 'Relatorio de volatilidade exportado.');
}

function exportAnalyticReport() {
    if (filteredRounds.length === 0) { showToast('Dados insuficientes para exportar este relatorio.', 'warning'); return; }
    var typeA = document.getElementById('compWindowA').value;
    var typeB = document.getElementById('compWindowB').value;
    var csv = buildFullAnalyticReportCsv(rounds.length, filteredRounds, describeActiveFilter(),
        resolveWindowList(typeA), describeWindowType(typeA), resolveWindowList(typeB), describeWindowType(typeB));
    if (!csv) { showToast('Dados insuficientes para exportar este relatorio.', 'warning'); return; }
    downloadCsv(csv, buildReportFileName('relatorio-analitico'), 'Relatorio analitico exportado.');
}

// === Storage ===
function loadFromStorage() {
    try {
        const saved = localStorage.getItem('jetx_rounds');
        if (saved) rounds = JSON.parse(saved);
        const savedRTP = localStorage.getItem('jetx_rtp');
        if (savedRTP) RTP = parseFloat(savedRTP);
    } catch (e) {
        rounds = [];
    }
}

function saveToStorage() {
    try {
        localStorage.setItem('jetx_rounds', JSON.stringify(rounds));
        localStorage.setItem('jetx_rtp', RTP.toString());
    } catch (e) {}
}

function initCharts() {
    Chart.defaults.color = '#8896ab';
    Chart.defaults.borderColor = 'rgba(42, 53, 72, 0.5)';
    Chart.defaults.font.family = "'Inter', sans-serif";

    const mainCtx = document.getElementById('mainChart').getContext('2d');
    mainChart = new Chart(mainCtx, {
        type: 'line',
        data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderColor: [], pointBackgroundColor: [], pointBorderColor: [], pointRadius: 3, borderWidth: 2, tension: 0.3, fill: false }] },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { mode: 'index', intersect: false, backgroundColor: '#1a2332', borderColor: '#2a3548', borderWidth: 1, titleFont: { weight: 600 }, bodyFont: { family: "'JetBrains Mono', monospace" }, callbacks: { label: function(ctx) { const d = ctx.raw; if (d && typeof d.o !== 'undefined') return `O:${d.o.toFixed(2)} H:${d.h.toFixed(2)} L:${d.l.toFixed(2)} C:${d.c.toFixed(2)}`; return (typeof d === 'number' ? d.toFixed(2) + 'x' : d); } } } },
            scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 20, font: { size: 10 } } }, y: { grid: { color: 'rgba(42,53,72,0.3)' }, ticks: { font: { family: "'JetBrains Mono', monospace", size: 10 }, callback: function(v) { return v + 'x'; } } } },
            interaction: { mode: 'nearest', axis: 'x', intersect: false }
        }
    });

    const distCtx = document.getElementById('distributionChart').getContext('2d');
    distributionChart = new Chart(distCtx, {
        type: 'bar',
        data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderRadius: 4, barPercentage: 0.8 }] },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: { x: { grid: { display: false }, ticks: { font: { size: 9 } } }, y: { grid: { color: 'rgba(42,53,72,0.3)' }, ticks: { font: { size: 10 } } } }
        }
    });

    const candleCtx = document.getElementById('candleChart').getContext('2d');
    candleChart = new Chart(candleCtx, {
        type: 'bar',
        data: { labels: [], datasets: [
            { label: 'Corpo', data: [], backgroundColor: [], borderRadius: 2, barPercentage: 0.6, base: [] },
            { label: 'Sombra Superior', data: [], backgroundColor: [], borderWidth: 0, barPercentage: 0.15 },
            { label: 'Sombra Inferior', data: [], backgroundColor: [], borderWidth: 0, barPercentage: 0.15 }
        ] },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { callbacks: { label: function(ctx) { const d = ctx.raw; if (typeof d === 'object' && d !== null && typeof d.o !== 'undefined') return `O:${d.o.toFixed(2)} H:${d.h.toFixed(2)} L:${d.l.toFixed(2)} C:${d.c.toFixed(2)}`; return d; } } } },
            scales: { x: { stacked: true, grid: { display: false }, ticks: { font: { size: 9 } } }, y: { grid: { color: 'rgba(42,53,72,0.3)' }, ticks: { font: { family: "'JetBrains Mono', monospace", size: 10 }, callback: function(v) { return v + 'x'; } } } }
        }
    });

    const timingCtx = document.getElementById('timingChart').getContext('2d');
    timingChart = new Chart(timingCtx, {
        type: 'line',
        data: { labels: [], datasets: [{ data: [], borderColor: '#0096FF', backgroundColor: 'rgba(0,150,255,0.1)', fill: true, tension: 0.3, pointRadius: 2, borderWidth: 2 }] },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 10, font: { size: 9 } } }, y: { grid: { color: 'rgba(42,53,72,0.3)' }, ticks: { font: { family: "'JetBrains Mono', monospace", size: 10 }, callback: function(v) { return v + 's'; } }, title: { display: true, text: 'Intervalo (s)', font: { size: 10 } } } }
        }
    });

    const volCtx = document.getElementById('volatilityChart').getContext('2d');
    volatilityChart = new Chart(volCtx, {
        type: 'line',
        data: { labels: [], datasets: [{ data: [], borderColor: '#ab47bc', backgroundColor: 'rgba(171,71,188,0.1)', fill: true, tension: 0.3, pointRadius: 0, borderWidth: 2 }] },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { mode: 'index', intersect: false } },
            scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 12, font: { size: 9 } } }, y: { grid: { color: 'rgba(42,53,72,0.3)' }, ticks: { font: { size: 10 } }, title: { display: true, text: 'Desvio-padrao movel', font: { size: 10 } } } }
        }
    });

    const acfCtx = document.getElementById('acfChart').getContext('2d');
    acfChart = new Chart(acfCtx, {
        type: 'bar',
        data: {
            labels: [],
            datasets: [
                { label: 'ACF', data: [], backgroundColor: 'rgba(68,138,255,0.7)', borderColor: '#448aff', borderWidth: 1 },
                { label: 'limite aproximado de refer\u00eancia', data: [], type: 'line', borderColor: 'rgba(255,145,0,0.6)', borderDash: [4, 4], pointRadius: 0, borderWidth: 1, fill: false },
                { label: 'limite aproximado de refer\u00eancia', data: [], type: 'line', borderColor: 'rgba(255,145,0,0.6)', borderDash: [4, 4], pointRadius: 0, borderWidth: 1, fill: false }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { display: false }, ticks: { font: { size: 9 } }, title: { display: true, text: 'Lag', font: { size: 10 } } },
                y: { grid: { color: 'rgba(42,53,72,0.3)' }, ticks: { font: { size: 10 } }, title: { display: true, text: 'Autocorrela\u00e7\u00e3o', font: { size: 10 } } }
            }
        }
    });
}

function updateAll() {
    computeFilteredRounds();
    updateFilterUI();
    updateKPIs();
    updateMainChart();
    updateDistribution();
    updateCandleChart();
    updateTiming();
    updatePatterns();
    updateProbability();
    updateStreaks();
    // Distribuição de Retornos Logarítmicos
    var logReturns = calculateLogReturns(filteredRounds);
    var returnMetrics = calculateReturnMetrics(logReturns);
    updateReturnDistributionUI(returnMetrics);
    updateTable();
    updateHeatmap();
    updateVolatilityModule();
    updateVolatilityChart();
    renderComparison();
    updateAutocorrelationModule(currentAcfMode);
    saveToStorage();
}

function updateKPIs() {
    if (filteredRounds.length === 0) {
        ['kpiAvg','kpiMedian','kpiMax','kpiMin','kpiTotal','kpiProb10'].forEach(function(id) {
            document.getElementById(id).textContent = id === 'kpiTotal' ? '0' : '0.00x';
        });
        var emptyTrend = document.getElementById('kpiAvgTrend');
        if (emptyTrend) { emptyTrend.textContent = '+0%'; emptyTrend.className = 'kpi-trend up'; }
        return;
    }
    var vals = filteredRounds.map(function(r) { return r.value; });
    var avg = vals.reduce(function(a, b) { return a + b; }, 0) / vals.length;
    var sorted = vals.slice().sort(function(a, b) { return a - b; });
    var median = sorted.length % 2 === 0 ? (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2 : sorted[Math.floor(sorted.length / 2)];
    var max = safeMax(vals);
    var min = safeMin(vals);
    var prob10 = (vals.filter(function(v) { return v >= 10; }).length / vals.length * 100);

    document.getElementById('kpiAvg').textContent = avg.toFixed(2) + 'x';
    document.getElementById('kpiMedian').textContent = median.toFixed(2) + 'x';
    document.getElementById('kpiMax').textContent = max.toFixed(2) + 'x';
    document.getElementById('kpiMin').textContent = min.toFixed(2) + 'x';
    document.getElementById('kpiTotal').textContent = filteredRounds.length;
    document.getElementById('kpiProb10').textContent = prob10.toFixed(1) + '%';

    // FIX Trend NaN: só calcula quando ambas as fatias têm dados
    if (filteredRounds.length > 10) {
        var recent10Avg = vals.slice(-10).reduce(function(a, b) { return a + b; }, 0) / 10;
        var oldSlice = vals.slice(-20, -10);
        var trend = document.getElementById('kpiAvgTrend');
        if (oldSlice.length > 0) {
            var old10Avg = oldSlice.reduce(function(a, b) { return a + b; }, 0) / oldSlice.length;
            if (old10Avg > 0) {
                var pct = ((recent10Avg / old10Avg - 1) * 100);
                if (recent10Avg > old10Avg) {
                    trend.textContent = '↑ +' + pct.toFixed(1) + '%';
                    trend.className = 'kpi-trend up';
                } else {
                    trend.textContent = '↓ ' + pct.toFixed(1) + '%';
                    trend.className = 'kpi-trend down';
                }
            } else {
                trend.textContent = '+0%';
                trend.className = 'kpi-trend up';
            }
        } else {
            trend.textContent = '+0%';
            trend.className = 'kpi-trend up';
        }
    } else {
        var resetTrend = document.getElementById('kpiAvgTrend');
        if (resetTrend) { resetTrend.textContent = '+0%'; resetTrend.className = 'kpi-trend up'; }
    }
}

function updateMainChart() {
    var labels = filteredRounds.map(function(r, i) { return '#' + (i + 1); });
    var data = filteredRounds.map(function(r) { return r.value; });
    var avg = data.length > 0 ? data.reduce(function(a, b) { return a + b; }, 0) / data.length : 0;

    var pointColors = data.map(function(v) {
        if (v >= 10) return '#ffd740';
        if (v >= avg) return '#00e676';
        return '#ff5252';
    });

    var bgColors = data.map(function(v) {
        if (v >= avg) return 'rgba(0, 230, 118, 0.3)';
        return 'rgba(255, 82, 82, 0.3)';
    });

    if (currentChartView === 'candle') {
        // B2: Modo candle usa plugin customizado com dados OHLC
        var candleData = buildCandleData(filteredRounds, 1);
        mainChart.config.type = 'bar';
        mainChart.data.labels = candleData.map(function(c, i) { return '#' + (i + 1); });
        mainChart.data.datasets = [{
            data: candleData.map(function(c) { return { o: c.o, h: c.h, l: c.l, c: c.c }; }),
            backgroundColor: candleData.map(function(c) {
                return c.c >= c.o ? 'rgba(0, 230, 118, 0.6)' : 'rgba(255, 82, 82, 0.6)';
            }),
            borderColor: candleData.map(function(c) {
                return c.c >= c.o ? '#00e676' : '#ff5252';
            }),
            borderWidth: 1, borderRadius: 0, barPercentage: 0.6, base: candleData.map(function() { return 0; })
        }];
        mainChart.options.scales.x.stacked = false;
        mainChart.options.scales.y.stacked = false;
        mainChart.options.plugins.candlestick = true;
    } else if (currentChartView === 'bar') {
        mainChart.config.type = 'bar';
        mainChart.data.labels = labels;
        mainChart.data.datasets = [{
            data: data,
            backgroundColor: bgColors,
            borderColor: pointColors,
            borderWidth: 1, borderRadius: 3, barPercentage: 0.8
        }];
        mainChart.options.scales.x.stacked = false;
        mainChart.options.scales.y.stacked = false;
        mainChart.options.plugins.candlestick = false;
    } else {
        mainChart.config.type = 'line';
        mainChart.data.labels = labels;
        mainChart.data.datasets = [{
            data: data,
            borderColor: '#0096FF',
            backgroundColor: 'rgba(0, 150, 255, 0.05)',
            pointBackgroundColor: pointColors,
            pointBorderColor: pointColors,
            pointRadius: 3, borderWidth: 2, tension: 0.3, fill: true
        }];
        mainChart.options.scales.x.stacked = false;
        mainChart.options.scales.y.stacked = false;
        mainChart.options.plugins.candlestick = false;
    }
    mainChart.update();
}

function updateDistribution() {
    var bins = [
        { label: '1.0-1.5x', min: 1, max: 1.5 },
        { label: '1.5-2x', min: 1.5, max: 2 },
        { label: '2-3x', min: 2, max: 3 },
        { label: '3-5x', min: 3, max: 5 },
        { label: '5-10x', min: 5, max: 10 },
        { label: '10-25x', min: 10, max: 25 },
        { label: '25-50x', min: 25, max: 50 },
        { label: '50-100x', min: 50, max: 100 },
        { label: '100x+', min: 100, max: Infinity }
    ];

    var counts = bins.map(function(b) { return filteredRounds.filter(function(r) { return r.value >= b.min && r.value < b.max; }).length; });
    var colors = ['#ff5252', '#ff7043', '#ffa726', '#ffca28', '#66bb6a', '#26c6da', '#42a5f5', '#ab47bc', '#ffd740'];

    distributionChart.data.labels = bins.map(function(b) { return b.label; });
    distributionChart.data.datasets[0].data = counts;
    distributionChart.data.datasets[0].backgroundColor = colors;
    distributionChart.update();
}

// B3: buildCandleData — agrupamento temporal real com timestamps, fallback por rodadas
function buildCandleData(data, groupMinutes) {
    if (data.length === 0) return [];
    var candles = [];

    // Determinar se temos timestamps suficientes para agrupamento temporal
    var tsCount = 0;
    for (var t = 0; t < data.length; t++) {
        if (data[t].time) tsCount++;
    }

    if (tsCount >= data.length * 0.5) {
        // B3: Agrupamento temporal real — ordenar e agrupar por janela de tempo
        var indexed = data.map(function(r, i) { return { value: r.value, time: r.time, origIdx: i }; });
        indexed.sort(function(a, b) {
            var ta = a.time ? new Date(a.time).getTime() : 0;
            var tb = b.time ? new Date(b.time).getTime() : 0;
            return ta - tb;
        });

        var groupMs = groupMinutes * 60 * 1000;
        var startTime = indexed[0].time ? new Date(indexed[0].time).getTime() : 0;
        var buckets = {};

        for (var i = 0; i < indexed.length; i++) {
            var item = indexed[i];
            if (!item.time) {
                // Sem timestamp: agrupar como rodada individual
                var key = 'no-ts-' + item.origIdx;
                buckets[key] = [item.value];
                continue;
            }
            var itemTime = new Date(item.time).getTime();
            var bucketIndex = Math.floor((itemTime - startTime) / groupMs);
            var key = 'ts-' + bucketIndex;
            if (!buckets[key]) buckets[key] = [];
            buckets[key].push(item.value);
        }

        var bucketKeys = Object.keys(buckets).sort();
        for (var k = 0; k < bucketKeys.length; k++) {
            var vals = buckets[bucketKeys[k]];
            if (vals.length === 0) continue;
            candles.push({
                o: vals[0],
                h: safeMax(vals),
                l: safeMin(vals),
                c: vals[vals.length - 1]
            });
        }
    } else {
        // B3 fallback: agrupamento por sequência de rodadas (sem timestamps)
        var bucket = [];
        for (var j = 0; j < data.length; j++) {
            bucket.push(data[j].value);
            if (bucket.length >= groupMinutes) {
                candles.push({
                    o: bucket[0],
                    h: safeMax(bucket),
                    l: safeMin(bucket),
                    c: bucket[bucket.length - 1]
                });
                bucket = [];
            }
        }
        if (bucket.length > 0) {
            candles.push({
                o: bucket[0],
                h: safeMax(bucket),
                l: safeMin(bucket),
                c: bucket[bucket.length - 1]
            });
        }
    }

    return candles;
}

function updateCandleChart() {
    var candles = buildCandleData(filteredRounds, currentCandleGroup);
    if (candles.length === 0) {
        candleChart.data.labels = [];
        candleChart.data.datasets.forEach(function(ds) { ds.data = []; ds.base = []; });
        candleChart.update();
        return;
    }

    var labels = candles.map(function(c, i) {
        var start = i * currentCandleGroup;
        return (start + 1) + '-' + Math.min(start + currentCandleGroup, filteredRounds.length);
    });

    var bodies = candles.map(function(c) { return { o: c.o, h: c.h, l: c.l, c: c.c }; });
    var bodyColors = candles.map(function(c) {
        return c.c >= c.o ? 'rgba(0, 230, 118, 0.7)' : 'rgba(255, 82, 82, 0.7)';
    });

    // B5: safeMax/safeMin para corpos das velas
    var upperWick = candles.map(function(c) { return c.h - Math.max(c.o, c.c); });
    var lowerWick = candles.map(function(c) { return Math.min(c.o, c.c) - c.l; });
    var wickBase = candles.map(function(c) { return Math.min(c.o, c.c); });

    candleChart.data.labels = labels;
    candleChart.data.datasets[0].data = bodies;
    candleChart.data.datasets[0].backgroundColor = bodyColors;
    candleChart.data.datasets[0].base = candles.map(function() { return 0; });
    candleChart.data.datasets[1].data = upperWick;
    candleChart.data.datasets[1].backgroundColor = bodyColors;
    candleChart.data.datasets[1].base = candles.map(function(c) { return Math.max(c.o, c.c); });
    candleChart.data.datasets[2].data = lowerWick;
    candleChart.data.datasets[2].backgroundColor = bodyColors;
    candleChart.data.datasets[2].base = wickBase;

    candleChart.update();
}

function updateTiming() {
    // FIX: Guard para dados insuficientes
    if (filteredRounds.length < 2) {
        document.getElementById('timingAvg').textContent = '--';
        document.getElementById('timingLast').textContent = '--';
        document.getElementById('timingRate').textContent = '--';
        document.getElementById('timingPeak').textContent = '--';
        timingChart.data.labels = [];
        timingChart.data.datasets[0].data = [];
        timingChart.update();
        return;
    }

    // FIX: Ordenar rounds por timestamp antes de calcular intervalos
    var sortedRounds = filteredRounds.slice().sort(function(a, b) {
        var ta = a.time ? new Date(a.time).getTime() : 0;
        var tb = b.time ? new Date(b.time).getTime() : 0;
        return ta - tb;
    });

    var intervals = [];
    for (var i = 1; i < sortedRounds.length; i++) {
        var t1 = sortedRounds[i - 1].time ? new Date(sortedRounds[i - 1].time).getTime() : null;
        var t2 = sortedRounds[i].time ? new Date(sortedRounds[i].time).getTime() : null;
        if (t1 && t2) {
            var diff = (t2 - t1) / 1000;
            // FIX: Ignorar intervalos negativos ou zero
            if (diff > 0) intervals.push(diff);
        }
    }

    if (intervals.length > 0) {
        var avgInterval = intervals.reduce(function(a, b) { return a + b; }, 0) / intervals.length;
        var lastInterval = intervals[intervals.length - 1];
        var rate = avgInterval > 0 ? (3600 / avgInterval).toFixed(1) : '--';

        document.getElementById('timingAvg').textContent = formatInterval(avgInterval);
        document.getElementById('timingLast').textContent = formatInterval(lastInterval);
        document.getElementById('timingRate').textContent = rate + '/h';

        var hourCounts = {};
        filteredRounds.forEach(function(r) {
            if (r.time) {
                var h = new Date(r.time).getHours();
                hourCounts[h] = (hourCounts[h] || 0) + 1;
            }
        });
        var hourEntries = Object.entries(hourCounts);
        hourEntries.sort(function(a, b) { return b[1] - a[1]; });
        var peakHour = hourEntries[0];
        document.getElementById('timingPeak').textContent = peakHour ? peakHour[0] + 'h (' + peakHour[1] + ')' : '--';

        timingChart.data.labels = intervals.map(function(_, i) { return '#' + (i + 2); });
        timingChart.data.datasets[0].data = intervals;
        timingChart.update();
    }
}

function formatInterval(seconds) {
    if (seconds < 60) return seconds.toFixed(1) + 's';
    if (seconds < 3600) return (seconds / 60).toFixed(1) + 'min';
    return (seconds / 3600).toFixed(1) + 'h';
}

function updatePatterns() {
    var list = document.getElementById('patternList');
    if (filteredRounds.length < 5) {
        list.innerHTML = '<div class="pattern-empty">Adicione pelo menos 5 rodadas para detectar padrões</div>';
        return;
    }

    var vals = filteredRounds.map(function(r) { return r.value; });
    var patterns = [];
    var avg = vals.reduce(function(a, b) { return a + b; }, 0) / vals.length;

    var recent5 = vals.slice(-5);
    var recent5Avg = recent5.reduce(function(a, b) { return a + b; }, 0) / 5;
    if (recent5Avg > avg * 1.3) {
        patterns.push({ icon: '📈', text: '<strong>Tendência de alta:</strong> Últimas 5 rodadas (' + recent5Avg.toFixed(2) + 'x) estão ' + (((recent5Avg / avg) - 1) * 100).toFixed(0) + '% acima da média', type: 'hot' });
    } else if (recent5Avg < avg * 0.7) {
        patterns.push({ icon: '📉', text: '<strong>Tendência de baixa:</strong> Últimas 5 rodadas (' + recent5Avg.toFixed(2) + 'x) estão ' + ((1 - recent5Avg / avg) * 100).toFixed(0) + '% abaixo da média', type: 'cold' });
    }

    var lowStreak = 0;
    for (var i = vals.length - 1; i >= 0; i--) {
        if (vals[i] < 2) lowStreak++;
        else break;
    }
    if (lowStreak >= 3) {
        patterns.push({ icon: '❄️', text: '<strong>' + lowStreak + ' crashes baixos seguidos</strong> (&lt;2x) — possível momento de alta', type: 'cold' });
    }

    var highStreak = 0;
    for (var j = vals.length - 1; j >= 0; j--) {
        if (vals[j] >= 3) highStreak++;
        else break;
    }
    if (highStreak >= 3) {
        patterns.push({ icon: '🔥', text: '<strong>' + highStreak + ' crashes altos seguidos</strong> (≥3x) — momento quente', type: 'hot' });
    }

    var last10 = vals.slice(-10);
    var aboveAvgCount = last10.filter(function(v) { return v >= avg; }).length;
    if (aboveAvgCount >= 7) {
        patterns.push({ icon: '💪', text: '<strong>' + aboveAvgCount + '/10</strong> últimas rodadas acima da média', type: 'hot' });
    } else if (aboveAvgCount <= 3) {
        patterns.push({ icon: '⚠️', text: '<strong>' + aboveAvgCount + '/10</strong> últimas rodadas acima da média — momento fraco', type: 'warn' });
    }

    var megaHits = vals.filter(function(v) { return v >= 10; }).length;
    if (megaHits > 0) {
        var lastMegaIdx = -1;
        for (var m = vals.length - 1; m >= 0; m--) {
            if (vals[m] >= 10) { lastMegaIdx = m; break; }
        }
        var roundsSinceMega = vals.length - 1 - lastMegaIdx;
        if (roundsSinceMega > 20) {
            patterns.push({ icon: '⏳', text: '<strong>' + roundsSinceMega + ' rodadas desde último 10x+</strong> — média histórica sugere proximidade', type: 'warn' });
        }
    }

    // B5: desvio padrão sem Math.max
    var stdDev = Math.sqrt(vals.reduce(function(sum, v) { return sum + Math.pow(v - avg, 2); }, 0) / vals.length);
    if (stdDev > avg * 0.8) {
        patterns.push({ icon: '📊', text: '<strong>Alta volatilidade:</strong> Desvio padrão (' + stdDev.toFixed(2) + ') é ' + ((stdDev / avg) * 100).toFixed(0) + '% da média', type: 'warn' });
    }

    if (filteredRounds.length >= 10) {
        var firstHalf = vals.slice(0, Math.floor(vals.length / 2));
        var secondHalf = vals.slice(Math.floor(vals.length / 2));
        var firstAvg = firstHalf.reduce(function(a, b) { return a + b; }, 0) / firstHalf.length;
        var secondAvg = secondHalf.reduce(function(a, b) { return a + b; }, 0) / secondHalf.length;
        var diffPct = ((secondAvg / firstAvg - 1) * 100);
        if (Math.abs(diffPct) > 15) {
            var dir = diffPct > 0 ? '↑ aumentou' : '↓ diminuiu';
            patterns.push({ icon: '🔄', text: '<strong>Troca de ciclo:</strong> Média ' + dir + ' ' + Math.abs(diffPct).toFixed(0) + '% na segunda metade', type: 'warn' });
        }
    }

    if (patterns.length === 0) {
        patterns.push({ icon: '🔍', text: 'Nenhum padrão forte detectado — mercado neutro', type: '' });
    }

    list.innerHTML = patterns.map(function(p) {
        return '<div class="pattern-item ' + p.type + '">' +
            '<span class="pattern-icon">' + p.icon + '</span>' +
            '<span class="pattern-text">' + p.text + '</span>' +
            '</div>';
    }).join('');
}

function updateProbability() {
    var total = filteredRounds.length;
    if (total === 0) {
        [1.5, 2, 3, 5, 10, 25, 50, 100].forEach(function(m) {
            var id = 'prob' + String(m).replace('.', '');
            document.getElementById(id).style.width = '0%';
            document.getElementById(id + 'Val').textContent = '0%';
        });
        return;
    }

    var thresholds = [
        { m: 1.5, id: 'prob15' },
        { m: 2, id: 'prob2' },
        { m: 3, id: 'prob3' },
        { m: 5, id: 'prob5' },
        { m: 10, id: 'prob10' },
        { m: 25, id: 'prob25' },
        { m: 50, id: 'prob50' },
        { m: 100, id: 'prob100' }
    ];

    var vals = filteredRounds.map(function(r) { return r.value; });
    thresholds.forEach(function(t) {
        var count = vals.filter(function(v) { return v >= t.m; }).length;
        var pct = (count / total * 100);
        var theoreticalPct = (RTP / 100) / t.m * 100;
        document.getElementById(t.id).style.width = Math.min(pct, 100) + '%';
        document.getElementById(t.id + 'Val').textContent = pct.toFixed(1) + '% (teórica: ' + theoreticalPct.toFixed(1) + '%)';
    });
}

function updateStreaks() {
    if (filteredRounds.length === 0) {
        ['streakLow', 'streakHigh', 'streakCurrent', 'streakType', 'crashLow15', 'crashMid', 'crashHigh', 'crashMega'].forEach(function(id) {
            document.getElementById(id).textContent = id === 'streakType' ? '--' : '0';
        });
        return;
    }

    var vals = filteredRounds.map(function(r) { return r.value; });
    var maxLow = 0, maxHigh = 0;

    // Semantica alinhada a calculateStreakMetrics: baixa < 2x, alta >= 3x;
    // valores 2x-3x (media) zeram ambas as sequencias.
    function classifyStreak(v) {
        if (v < 2) return 'low';
        if (v >= 3) return 'high';
        return 'mid';
    }

    var low = 0, high = 0;
    for (var i = 0; i < vals.length; i++) {
        var c = classifyStreak(vals[i]);
        if (c === 'low') { low++; high = 0; }
        else if (c === 'high') { high++; low = 0; }
        else { low = 0; high = 0; }
        if (low > maxLow) maxLow = low;
        if (high > maxHigh) maxHigh = high;
    }

    var currentType = classifyStreak(vals[vals.length - 1]);
    var currentStreak = currentType === 'mid' ? 0 : 1;
    for (var j = vals.length - 2; j >= 0; j--) {
        var type2 = classifyStreak(vals[j]);
        if (currentType !== 'mid' && type2 === currentType) currentStreak++;
        else break;
    }

    document.getElementById('streakLow').textContent = maxLow;
    document.getElementById('streakHigh').textContent = maxHigh;
    document.getElementById('streakCurrent').textContent = currentStreak;
    var typeEl = document.getElementById('streakType');
    if (currentType === 'low') { typeEl.textContent = '🔽 Baixa'; typeEl.style.color = 'var(--red)'; }
    else if (currentType === 'high') { typeEl.textContent = '🔼 Alta'; typeEl.style.color = 'var(--green)'; }
    else { typeEl.textContent = '— Neutra'; typeEl.style.color = 'var(--text-muted)'; }

    document.getElementById('crashLow15').textContent = vals.filter(function(v) { return v < 1.5; }).length;
    document.getElementById('crashMid').textContent = vals.filter(function(v) { return v >= 1.5 && v < 3; }).length;
    document.getElementById('crashHigh').textContent = vals.filter(function(v) { return v >= 3 && v < 10; }).length;
    document.getElementById('crashMega').textContent = vals.filter(function(v) { return v >= 10; }).length;
}

function updateTable() {
    var tbody = document.getElementById('roundsTableBody');

    if (filteredRounds.length === 0) {
        var emptyMsg = filterNotice === 'requires-time' ? 'Este filtro requer rodadas com horário.' :
            filterNotice === 'empty-period' ? 'Nenhuma rodada encontrada neste período.' :
            'Adicione rodadas para começar';
        tbody.innerHTML = '<tr><td colspan="6" class="table-empty-msg">' + emptyMsg + '</td></tr>';
        return;
    }

    var display = filteredRounds.slice(-50).reverse();

    // FIX: Ordenar rounds filtrados por timestamp para cálculo correto de intervalos
    var sortedForInterval = filteredRounds.slice().sort(filterCompareByTime);
    var sortedIndexMap = {};
    for (var s = 0; s < sortedForInterval.length; s++) {
        sortedIndexMap[sortedForInterval[s].origIdx] = s;
    }

    tbody.innerHTML = display.map(function(r) {
        var actualIdx = r.origIdx;
        var crashClass = r.value >= 100 ? 'crash-mega' : r.value >= 10 ? 'crash-mega' : r.value >= 3 ? 'crash-high' : r.value >= 1.5 ? 'crash-mid' : 'crash-low';
        var timeStr = r.time ? new Date(r.time).toLocaleTimeString('pt-BR') : '--';

        // FIX: Calcular intervalo usando rounds ordenados cronologicamente
        var interval = '--';
        var sortedIdx = sortedIndexMap[actualIdx];
        if (typeof sortedIdx !== 'undefined' && sortedIdx > 0) {
            var prev = sortedForInterval[sortedIdx - 1];
            if (prev.time && r.time) {
                var diff = (new Date(r.time).getTime() - new Date(prev.time).getTime()) / 1000;
                if (diff > 0) interval = formatInterval(diff);
            }
        }

        return '<tr>' +
            '<td>' + (actualIdx + 1) + '</td>' +
            '<td>' + timeStr + '</td>' +
            '<td class="crash-cell ' + crashClass + '">' + r.value.toFixed(2) + 'x</td>' +
            '<td class="' + (r.value >= 2 ? 'result-win' : 'result-loss') + '">' + (r.value >= 2 ? 'WIN' : 'LOSS') + '</td>' +
            '<td>' + interval + '</td>' +
            '<td><button class="btn-delete" onclick="requestDeleteRound(' + actualIdx + ')" title="Remover">✕</button></td>' +
            '</tr>';
    }).join('');
}

function updateHeatmap() {
    var wrapper = document.getElementById('heatmapWrapper');
    var hoursWithData = {};

    filteredRounds.forEach(function(r) {
        if (r.time) {
            var h = new Date(r.time).getHours();
            if (!hoursWithData[h]) hoursWithData[h] = [];
            hoursWithData[h].push(r.value);
        }
    });

    if (Object.keys(hoursWithData).length === 0) {
        wrapper.innerHTML = '<div class="heatmap-placeholder">Adicione rodadas com horários para ver o heatmap</div>';
        return;
    }

    var allAvgs = [];
    for (var h = 0; h < 24; h++) {
        if (hoursWithData[h]) {
            allAvgs.push(hoursWithData[h].reduce(function(a, b) { return a + b; }, 0) / hoursWithData[h].length);
        }
    }
    var globalAvg = allAvgs.length > 0 ? allAvgs.reduce(function(a, b) { return a + b; }, 0) / allAvgs.length : 2;

    var html = '<div class="heatmap-grid">';
    for (var h2 = 0; h2 < 24; h2++) {
        if (hoursWithData[h2]) {
            var avg = hoursWithData[h2].reduce(function(a, b) { return a + b; }, 0) / hoursWithData[h2].length;
            var ratio = avg / globalAvg;
            var bg, color;
            if (ratio > 1.3) { bg = 'rgba(0, 230, 118, 0.7)'; color = '#000'; }
            else if (ratio > 1.1) { bg = 'rgba(0, 230, 118, 0.35)'; color = '#fff'; }
            else if (ratio > 0.9) { bg = 'rgba(100, 100, 120, 0.3)'; color = '#aaa'; }
            else if (ratio > 0.7) { bg = 'rgba(255, 82, 82, 0.35)'; color = '#fff'; }
            else { bg = 'rgba(255, 82, 82, 0.7)'; color = '#fff'; }
            html += '<div class="heatmap-cell" style="background:' + bg + ';color:' + color + '" title="' + h2 + 'h: média ' + avg.toFixed(2) + 'x (' + hoursWithData[h2].length + ' rodadas)">' + avg.toFixed(1) + '</div>';
        } else {
            html += '<div class="heatmap-cell" style="background:rgba(42,53,72,0.3);color:var(--text-muted)" title="' + h2 + 'h: sem dados">--</div>';
        }
    }
    html += '</div><div class="heatmap-labels">';
    for (var h3 = 0; h3 < 24; h3++) html += '<div class="heatmap-label">' + h3 + 'h</div>';
    html += '</div>';
    wrapper.innerHTML = html;
}

function addRound(value, time) {
    var result = validateCrashValue(value);
    if (!result.valid) {
        showToast(result.error, 'error');
        return false;
    }
    rounds.push({ value: result.value, time: time || new Date().toISOString() });
    updateAll();
    return true;
}

function addRoundFromModal() {
    var val = document.getElementById('newCrashValue').value;
    var time = document.getElementById('newCrashTime').value;
    if (!val) { showToast('Informe o valor do crash', 'warning'); return; }
    var ok = addRound(val, time ? new Date(time).toISOString() : undefined);
    if (ok) {
        document.getElementById('newCrashValue').value = '';
        document.getElementById('newCrashTime').value = '';
        closeAddRoundModal();
        showToast('Rodada adicionada com sucesso', 'success');
    }
}

// B4: Otimizacao - validacao em lote, append unico, updateAll() uma vez
function addBatchRounds() {
    var text = document.getElementById('batchValues').value;
    var rawValues = text.split(/[\n,;\s]+/).map(function(v) { return v.trim(); }).filter(function(v) { return v.length > 0; });

    if (rawValues.length === 0) {
        closeBatchModal();
        showToast('Nenhum valor informado', 'warning');
        return;
    }

    var newRounds = [];
    var skipped = 0;
    var now = new Date().toISOString();

    for (var i = 0; i < rawValues.length; i++) {
        var result = validateCrashValue(rawValues[i]);
        if (!result.valid) {
            skipped++;
            continue;
        }
        newRounds.push({ value: result.value, time: now });
    }

    if (newRounds.length > 0) {
        createUndoSnapshot('Adicao em lote de ' + newRounds.length + ' rodadas', 'Adicao em lote desfeita.');
        rounds = rounds.concat(newRounds);
        rounds.sort(function(a, b) {
            var ta = a.time ? new Date(a.time).getTime() : 0;
            var tb = b.time ? new Date(b.time).getTime() : 0;
            return ta - tb;
        });
    }

    document.getElementById('batchValues').value = '';
    closeBatchModal();
    updateAll();

    if (newRounds.length > 0 && skipped > 0) {
        showToast(newRounds.length + ' rodada(s) adicionada(s), ' + skipped + ' valor(es) invalido(s) ignorado(s) • Desfazer disponivel', 'warning');
    } else if (newRounds.length > 0) {
        showToast(newRounds.length + ' rodada(s) adicionada(s) com sucesso. Desfazer disponivel.', 'success');
    } else {
        showToast('Nenhum valor valido encontrado', 'error');
    }
}

function deleteRound(index) {
    if (index < 0 || index >= rounds.length) return;
    createUndoSnapshot('Exclusao de rodada', 'Exclusao desfeita.');
    rounds.splice(index, 1);
    updateAll();
}

function clearAllRounds() {
    if (rounds.length === 0) return;
    showConfirmModal(
        'Limpar Historico',
        'Tem certeza que deseja apagar todas as ' + rounds.length + ' rodadas? Esta acao nao pode ser desfeita.',
        'Limpar Tudo',
        function() {
            createUndoSnapshot('Limpar historico', 'Historico restaurado.');
            rounds = [];
            updateAll();
            showToast('Historico limpo. Desfazer disponivel.', 'success');
        }
    );
}

function setChartView(view, btn) {
    currentChartView = view;
    document.querySelectorAll('.chart-card .tab-btn').forEach(function(b) { b.classList.remove('active'); });
    btn.classList.add('active');
    updateMainChart();
    saveSettingsPrefs();
}

function setCandleGroup(minutes, btn) {
    currentCandleGroup = parseInt(minutes);
    btn.parentElement.querySelectorAll('.tab-btn').forEach(function(b) { b.classList.remove('active'); });
    btn.classList.add('active');
    updateCandleChart();
    saveSettingsPrefs();
}

function setQuickValue(val) {
    var result = validateCrashValue(val);
    if (result.valid) {
        document.getElementById('newCrashValue').value = result.value;
    }
}

function openAddRoundModal() { document.getElementById('addRoundModal').classList.add('active'); setTimeout(function() { document.getElementById('newCrashValue').focus(); }, 100); }
function closeAddRoundModal() { document.getElementById('addRoundModal').classList.remove('active'); }
function openBatchModal() { closeSettings(); document.getElementById('batchModal').classList.add('active'); }
function closeBatchModal() { document.getElementById('batchModal').classList.remove('active'); }
function openSettings() { document.getElementById('settingsModal').classList.add('active'); }
function closeSettings() { document.getElementById('settingsModal').classList.remove('active'); }

function initImportHandlers() {
    var dropzone = document.getElementById('importDropzone');
    var input = document.getElementById('importFileInput');
    if (!dropzone || !input) return;

    dropzone.addEventListener('click', function() { input.click(); });
    input.addEventListener('change', function() {
        if (input.files && input.files[0]) handleImportFile(input.files[0]);
    });
    dropzone.addEventListener('dragover', function(e) {
        e.preventDefault();
        dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', function() { dropzone.classList.remove('drag-over'); });
    dropzone.addEventListener('drop', function(e) {
        e.preventDefault();
        dropzone.classList.remove('drag-over');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) handleImportFile(e.dataTransfer.files[0]);
    });
}

function openImportModal() {
    pendingImport = null;
    document.getElementById('importFileInput').value = '';
    document.getElementById('importFileInfo').style.display = 'none';
    document.getElementById('importPreview').style.display = 'none';
    document.getElementById('importConfirmBtn').disabled = true;
    document.getElementById('importModal').classList.add('active');
}

function closeImportModal() {
    pendingImport = null;
    document.getElementById('importModal').classList.remove('active');
}

function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function setImportStatus(message) {
    var dropzone = document.getElementById('importDropzone');
    var sub = dropzone ? dropzone.querySelector('.import-dropzone-sub') : null;
    if (sub) sub.textContent = message || 'ou clique para selecionar';
}

function handleImportFile(file) {
    if (!file) return;
    if (file.size > MAX_CSV_FILE_SIZE) {
        showToast('Arquivo muito grande. Limite: ' + formatFileSize(MAX_CSV_FILE_SIZE), 'error');
        return;
    }

    setImportStatus('Processando arquivo...');
    document.getElementById('importConfirmBtn').disabled = true;

    var reader = new FileReader();
    reader.onload = function(e) {
        try {
            var text = e.target.result || '';
            var summary = parseCSVText(text);
            pendingImport = summary;

            document.getElementById('importFileInfo').style.display = 'block';
            document.getElementById('importFileName').textContent = file.name;
            document.getElementById('importFileSize').textContent = formatFileSize(file.size);
            document.getElementById('importLineCount').textContent = summary.lineCount;

            document.getElementById('importPreview').style.display = 'block';
            document.getElementById('importTotal').textContent = summary.totalRecords;
            document.getElementById('importValid').textContent = summary.validCount;
            document.getElementById('importInvalid').textContent = summary.invalidCount + (summary.timestampInvalidCount ? ' + ' + summary.timestampInvalidCount + ' timestamp(s) invalido(s)' : '');
            document.getElementById('importWillAdd').textContent = summary.newRounds.length;
            document.getElementById('importWithTs').textContent = summary.withTimestamp;
            document.getElementById('importWithoutTs').textContent = summary.withoutTimestamp;
            document.getElementById('importDuplicates').textContent = summary.duplicateCount;
            document.getElementById('importDuplicatesRow').style.display = summary.duplicateCount > 0 ? 'flex' : 'none';
            document.getElementById('importConfirmBtn').disabled = summary.newRounds.length === 0;

            setImportStatus(summary.newRounds.length > 0 ? 'Arquivo pronto para importacao' : 'Nenhum registro valido encontrado');
            if (summary.newRounds.length === 0) showToast('CSV sem registros validos', 'error');
        } catch (err) {
            pendingImport = null;
            setImportStatus('ou clique para selecionar');
            showToast('Nao foi possivel processar o CSV', 'error');
        }
    };
    reader.onerror = function() {
        pendingImport = null;
        setImportStatus('ou clique para selecionar');
        showToast('Erro ao ler o arquivo', 'error');
    };
    reader.readAsText(file, 'UTF-8');
}

function confirmImport() {
    if (!pendingImport || pendingImport.newRounds.length === 0) {
        showToast('Nenhum registro valido para importar', 'warning');
        return;
    }

    createUndoSnapshot('Importacao de ' + pendingImport.newRounds.length + ' rodadas', 'Importacao desfeita.');
    rounds = rounds.concat(pendingImport.newRounds);
    rounds.sort(function(a, b) {
        var ta = a.time ? new Date(a.time).getTime() : 0;
        var tb = b.time ? new Date(b.time).getTime() : 0;
        return ta - tb;
    });

    var imported = pendingImport.newRounds.length;
    var invalid = pendingImport.invalidCount;
    var dups = pendingImport.duplicateCount;
    updateAll();
    closeImportModal();

    if (invalid > 0 || dups > 0) {
        showToast(imported + ' importadas • ' + invalid + ' invalidas • ' + dups + ' possiveis duplicatas • Desfazer disponivel', 'warning');
    } else {
        showToast('Importacao concluida. Desfazer disponivel.', 'success');
    }
}

function saveSettings() {
    RTP = parseFloat(document.getElementById('settingRTP').value) || 97;
    saveToStorage();
    saveSettingsPrefs();
    updateAll();
    closeSettings();
    showToast('Configuracoes salvas', 'success');
}

function buildRoundsCsv(data) {
    var csv = ['\uFEFF' + 'Horário,Crash'];
    data.forEach(function(r) { csv.push((r.time || '') + ',' + r.value); });
    return csv.join('\r\n');
}

function downloadCsv(csvText, filename, successMsg) {
    var blob = new Blob([csvText], { type: 'text/csv' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
    showToast(successMsg, 'success');
}

function exportData() {
    downloadCsv(buildRoundsCsv(rounds), 'jetx_analysis_' + new Date().toISOString().slice(0, 10) + '.csv', 'CSV exportado com sucesso');
}

function exportFilteredData() {
    if (filteredRounds.length === 0) { showToast('Nenhuma rodada filtrada para exportar', 'warning'); return; }
    var label = describeActiveFilter().replace(/[^\w]+/g, '-').toLowerCase();
    downloadCsv(buildRoundsCsv(filteredRounds), 'jetx_filtrado_' + label + '.csv', filteredRounds.length + ' rodadas filtradas exportadas');
}

// B1: Correção do cálculo de bankroll com martingale progressivo
function calcBankroll() {
    var total = parseFloat(document.getElementById('brTotal').value) || 1000;
    var riskPct = parseFloat(document.getElementById('brRisk').value) || 2;
    var betRec = total * (riskPct / 100);

    // Martingale 3 níveis: aposta + 2x + 4x
    var martingale3x = betRec + betRec * 2 + betRec * 4;
    document.getElementById('brBetRec').textContent = 'R$ ' + betRec.toFixed(2);
    document.getElementById('brMartingale').textContent = 'R$ ' + martingale3x.toFixed(2);

    // Cálculo correto: quantas perdas progressivas o bankroll suporta
    // Fórmula: rodada 1 perde A, rodada 2 perde 2A, rodada 3 perde 4A, ...
    // Perda cumulativa após N rodadas = A * (2^N - 1)
    var maxRounds = 0;
    var currentBet = betRec;
    var cumulativeLoss = 0;

    while (cumulativeLoss + currentBet <= total) {
        cumulativeLoss += currentBet;
        maxRounds++;
        currentBet = betRec * Math.pow(2, maxRounds);
    }

    document.getElementById('brMaxRounds').textContent = maxRounds > 0 ? maxRounds + ' rodadas' : '1';
    saveSettingsPrefs();
}

function runSimulation() {
    var bankroll = parseFloat(document.getElementById('bankroll').value) || 1000;
    var bet = parseFloat(document.getElementById('betAmount').value) || 10;
    var cashout = parseFloat(document.getElementById('autoCashout').value) || 1.5;
    var numRounds = parseInt(document.getElementById('simRounds').value) || 100;
    saveSettingsPrefs();

    var balance = bankroll;
    var maxBalance = bankroll;
    var maxDrawdown = 0;
    var history = [balance];

    for (var i = 0; i < numRounds; i++) {
        var crashPoint = generateCrashPoint();
        if (crashPoint >= cashout) {
            balance += bet * (cashout - 1);
        } else {
            balance -= bet;
        }
        if (balance > maxBalance) maxBalance = balance;
        var dd = (maxBalance - balance) / maxBalance * 100;
        if (dd > maxDrawdown) maxDrawdown = dd;
        history.push(balance);
    }

    var profit = balance - bankroll;
    var roi = (profit / bankroll * 100);

    document.getElementById('simResult').textContent = 'R$ ' + balance.toFixed(2);
    document.getElementById('simResult').style.color = profit >= 0 ? 'var(--green)' : 'var(--red)';
    document.getElementById('simProfit').textContent = 'R$ ' + profit.toFixed(2);
    document.getElementById('simProfit').style.color = profit >= 0 ? 'var(--green)' : 'var(--red)';
    document.getElementById('simROI').textContent = roi.toFixed(1) + '%';
    document.getElementById('simROI').style.color = roi >= 0 ? 'var(--green)' : 'var(--red)';
    document.getElementById('simDrawdown').textContent = maxDrawdown.toFixed(1) + '%';

    if (simChart) simChart.destroy();
    var ctx = document.getElementById('simChart').getContext('2d');
    simChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: history.map(function(_, i) { return i; }),
            datasets: [{
                data: history,
                borderColor: profit >= 0 ? '#00e676' : '#ff5252',
                backgroundColor: profit >= 0 ? 'rgba(0, 230, 118, 0.05)' : 'rgba(255, 82, 82, 0.05)',
                fill: true, tension: 0.3, pointRadius: 0, borderWidth: 2
            }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: { x: { display: false }, y: { grid: { color: 'rgba(42,53,72,0.3)' }, ticks: { font: { family: "'JetBrains Mono'", size: 10 }, callback: function(v) { return 'R$' + v.toFixed(0); } } } }
        }
    });
}

function generateCrashPoint() {
    var e = Math.pow(2, 32);
    var h = Math.floor(Math.random() * e);
    var houseEdge = 1 - (RTP / 100);
    if (h % 33 === 0) return 1.0;
    return Math.max(1.0, (1 / (1 - h / e)) * (1 - houseEdge));
}

document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        closeAddRoundModal();
        closeBatchModal();
        closeImportModal();
        closeSettings();
        closeConfirmModal();
    }
    if (e.key === 'n' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        openAddRoundModal();
    }
});

function updateReturnDistributionUI(metrics) {
    var container = document.getElementById('returnDistribution');
    if (!container) return;
    var quantity = metrics.quantity;
    var mean = metrics.mean;
    var median = metrics.median;
    var stdDev = metrics.stdDev;
    var min = metrics.min;
    var max = metrics.max;
    var p5 = metrics.p5;
    var p25 = metrics.p25;
    var p50 = metrics.p50;
    var p75 = metrics.p75;
    var p95 = metrics.p95;
    var posCount = metrics.posCount;
    var negCount = metrics.negCount;
    var zeroCount = metrics.zeroCount;
    var positiveRatio = metrics.positiveRatio;
    var negativeRatio = metrics.negativeRatio;
    var zeroRatio = metrics.zeroRatio;
    var skew = metrics.skew;

    if (quantity === 0 || quantity === '--') {
        container.innerHTML = '<div class="pattern-empty">Nenhuma rodada filtrada para calcular retornos</div>';
        return;
    }

    var html = '<div class="return-distribution-card">';
    html += '<h4>Distribuição de Retornos Logarítmicos</h4>';
    html += '<p>ln(x_t / x_(t-1)) para rounds filtrados</p>';
    html += '<div class="return-stats">';

    // Resumo estatístico
    html += '<div class="stat-row">';
    html += '<span>Quantidade:</span> <span>' + quantity + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>Média:</span> <span>' + mean + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>Mediana:</span> <span>' + median + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>Desvio-padrão:</span> <span>' + stdDev + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>Mínimo:</span> <span>' + min + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>Máximo:</span> <span>' + max + '</span>';
    html += '</div>';

    // Percentis
    html += '<div class="stat-row">';
    html += '<span>P5:</span> <span>' + p5 + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>P25:</span> <span>' + p25 + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>P50:</span> <span>' + p50 + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>P75:</span> <span>' + p75 + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>P95:</span> <span>' + p95 + '</span>';
    html += '</div>';

    // Proporções
    html += '<div class="stat-row">';
    html += '<span>Positivos:</span> <span>' + positiveRatio + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>Negativos:</span> <span>' + negativeRatio + '</span>';
    html += '</div>';
    html += '<div class="stat-row">';
    html += '<span>Zeros:</span> <span>' + zeroRatio + '</span>';
    html += '</div>';

    // Assimetria (opcional)
    html += '<div class="stat-row">';
    html += '<span>Assimetria:</span> <span>' + skew + '</span>';
    html += '</div>';

    html += '</div>';

// Histograma simplificado (usando Chart.js existente se disponível)
// Procurar canvas de retorno na DOM
    var returnCanvas = document.getElementById('returnHistogram');
    if (returnCanvas) {
        var ctx = returnCanvas.getContext('2d');
        // Destruir gráfico existente se houver
        if (window.returnDistributionChart) {
            window.returnDistributionChart.destroy();
        }
        // Criar novo gráfico com faixas simples
        var data = logReturns || [];
        var histogramData = {
            labels: ['Negativo', 'Próximo de zero', 'Positivo'],
            datasets: [{
                data: [
                    data.filter(function(r) { return r < 0; }).length,
                    data.filter(function(r) { return r >= 0 && r <= 0.5; }).length,
                    data.filter(function(r) { return r > 0.5; }).length
                ],
                backgroundColor: ['#ff5252', '#ffe066', '#66bb6a']
            }]
        };
        window.returnDistributionChart = new Chart(ctx, {
            type: 'bar',
            data: histogramData,
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { y: { beginAtZero: true } }
            }
        });
    }

    container.innerHTML = html;
}

init();
