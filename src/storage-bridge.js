(function (root) {
  'use strict';
  const core = root.AnimalRaceCore ||= {};
  const KEY = 'animal-race-pro.v1';
  const BGM_VERSION = 'v2';
  const defaults = {
    theme: 'meadow', durationMode: 'normal', eventRate: 'normal',
    bgmMode: 'song', bgmOn: true, sfxOn: true, ttsOn: true
  };
  const choices = {
    theme: ['meadow', 'beach', 'space', 'snow'],
    durationMode: ['fast', 'normal', 'drama'],
    eventRate: ['low', 'normal', 'high'],
    bgmMode: ['song', 'synth', 'youtube', 'off']
  };
  const copy = data => JSON.parse(JSON.stringify(data));
  const server = () => root.google?.script?.run;
  let state, dirty = false, generation = 0, status = 'local', localError = false;
  let legacy = false;
  const pending = new Map();
  const failures = new Set();

  function settingsOf(input) {
    const settings = { ...defaults };
    for (const key of Object.keys(defaults)) {
      const value = input?.[key];
      if (choices[key] ? choices[key].includes(value) : typeof value === 'boolean') settings[key] = value;
    }
    return settings;
  }

  function groupsOf(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(g => typeof g === 'string' || typeof g?.name === 'string')
      .slice(0, 12).map((g, i) => {
        const name = (typeof g === 'string' ? g : g.name).trim() || (i + 1) + '모둠';
        const ani = Number.isInteger(g.ani) && g.ani >= 0 && g.ani < 24 ? g.ani : i;
        return { name, ani };
      });
  }

  function presetsOf(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(p => p?.id && typeof p.name === 'string')
      .map(p => ({ id: String(p.id), name: p.name.trim(), groups: groupsOf(p.groups),
        updatedAt: String(p.updatedAt || '') }))
      .filter(p => p.name && p.groups.length >= 2).slice(0, 6);
  }

  function readLocal() {
    let saved;
    try {
      saved = JSON.parse(root.localStorage?.getItem(KEY) || 'null');
    } catch (error) {
      localError = !(error instanceof SyntaxError);
    }
    const groups = groupsOf(saved?.groups);
    const settings = settingsOf(saved?.settings);
    const migrate = saved && typeof saved === 'object' && !saved.bgmMigrated;
    // 이전에 저장된 음원 선택만 한 번 교체하고, 이후 사용자가 고른 음원과 음소거는 보존한다.
    if (migrate) Object.assign(settings, { bgmMode: 'song', bgmOn: true });
    state = {
      groups: groups.length >= 2 ? groups : groupsOf(['1모둠', '2모둠', '3모둠', '4모둠', '5모둠']),
      settings, bgmMigrated: saved?.bgmMigrated || BGM_VERSION,
      presets: presetsOf(saved?.presets),
      history: Array.isArray(saved?.history)
        ? saved.history.filter(h => Array.isArray(h?.order) && h.order.every(r => r?.name)).slice(0, 30) : []
    };
    if (migrate) persist();
    return saved && typeof saved === 'object' ? 'local' : 'default';
  }

  function persist() {
    try {
      root.localStorage?.setItem(KEY, JSON.stringify(state));
      localError = false;
    } catch {
      // 저장 공간이 부족하거나 차단된 경우에도 현재 탭에서는 계속 사용할 수 있다.
      localError = true;
    }
  }

  function call(method, ...args) {
    return new Promise((resolve, reject) => {
      const runner = server().withSuccessHandler(resolve).withFailureHandler(reject);
      runner[method](...args);
    });
  }

  async function loadRemote() {
    if (!legacy) {
      try {
        const data = await call('loadAppState');
        if (data && typeof data === 'object') return data;
      } catch (error) {
        if (!server()?.loadGroups) throw error;
      }
    }
    const groups = await call('loadGroups');
    if (!Array.isArray(groups)) throw new Error('서버 명단을 읽지 못했습니다.');
    return { groups, legacy: true };
  }

  function init(onRemoteSync) {
    const version = ++generation;
    dirty = false;
    localError = false;
    const source = readLocal();
    const initial = { ...copy(state), source };
    const runner = server();
    status = runner ? 'syncing' : 'local';
    legacy = typeof runner?.loadAppState !== 'function';
    if (runner) {
      loadRemote().then(data => {
        if (version !== generation) return;
        status = 'synced';
        legacy = Boolean(data.legacy);
        if (dirty || pending.size) return;
        const groups = groupsOf(data.groups);
        if (groups.length >= 2) {
          // 구버전 시트에는 동물 열이 없으므로 같은 명단의 로컬 선택을 유지한다.
          if (legacy) groups.forEach((g, i) => {
            if (state.groups[i]?.name === g.name) g.ani = state.groups[i].ani;
          });
          state.groups = groups;
        }
        if (Array.isArray(data.presets)) state.presets = presetsOf(data.presets);
        persist();
        onRemoteSync?.({ ...copy(state), source: 'remote' });
      }, () => {
        if (version === generation) status = 'error';
      });
    }
    return initial;
  }

  // 같은 시트로 보내는 쓰기는 순서대로 실행한다. 결과 기록은 한 건도 합치지 않는다.
  function saveRemote(method, value) {
    if (!server() || (method === 'savePresets' && !server().savePresets)) return;
    const payload = copy(value);
    // 시트에 직접 기록되는 이름은 수식으로 실행되지 않게 텍스트로 보낸다.
    if (method === 'saveGroups' || method === 'savePresets') {
      for (const row of payload) {
        if (row.name.startsWith('=')) row.name = "'" + row.name;
      }
    }
    const write = async () => {
      try {
        const arg = method === 'saveGroups' && legacy ? payload.map(g => g.name) : payload;
        if (await call(method, arg) === false) throw new Error('서버 저장 실패');
        failures.delete(method);
      } catch {
        failures.add(method);
      }
    };
    const task = pending.has(method) ? pending.get(method).then(write) : write();
    pending.set(method, task);
    task.then(() => {
      if (pending.get(method) === task) pending.delete(method);
    });
  }

  function getSyncStatus() {
    if (localError || failures.size) return 'error';
    return pending.size ? 'syncing' : status;
  }
  function markDirty() { dirty = true; }
  function commit(method, data) {
    markDirty();
    persist();
    if (method) saveRemote(method, data);
  }
  function saveGroups(input) {
    const groups = groupsOf(input);
    if (groups.length < 2) return false;
    state.groups = groups;
    commit('saveGroups', groups);
    return true;
  }
  function saveSettings(partial) {
    state.settings = settingsOf({ ...state.settings, ...partial });
    commit();
    return copy(state.settings);
  }

  function parseBulkNames(rawText) {
    const names = String(rawText ?? '').split(/[\r\n\t,;，、；]+/u)
      .map(s => s.trim()).filter(Boolean).slice(0, 12);
    const animals = core.pickUniqueAnimals(names.length);
    return names.map((name, i) => ({ name, ani: animals[i] }));
  }

  function savePreset(slotName, input) {
    const name = String(slotName ?? '').trim();
    const groups = groupsOf(input);
    const existing = state.presets.find(p => p.name === name);
    if (!name || groups.length < 2 || (!existing && state.presets.length >= 6)) return false;
    const slot = existing || { id: 'preset_' + (root.crypto || globalThis.crypto)
      .getRandomValues(new Uint32Array(2)).join('_') };
    Object.assign(slot, { name, groups, updatedAt: new Date().toISOString() });
    if (!existing) state.presets.push(slot);
    commit('savePresets', state.presets);
    return copy(slot);
  }

  function deletePreset(slotId) {
    const i = state.presets.findIndex(p => p.id === String(slotId));
    if (i < 0) return false;
    state.presets.splice(i, 1);
    commit('savePresets', state.presets);
    return true;
  }

  function normalizeOrder(order) {
    return order.map((r, i) => ({
      rank: r.rank ?? r.finishRank ?? i + 1, name: String(r.name),
      animal: String(r.animal ?? ''), emoji: String(r.emoji ?? '')
    })).sort((a, b) => a.rank - b.rank);
  }
  function addHistory(order, meta = {}) {
    if (!Array.isArray(order) || !order.length) return false;
    const ts = Date.now();
    const entry = { ts, date: new Date(ts).toISOString(), order: normalizeOrder(order), meta: copy(meta) };
    state.history.unshift(entry);
    state.history = state.history.slice(0, 30);
    commit('saveResult', entry.order);
    return copy(entry);
  }
  function clearHistory() {
    state.history = [];
    commit();
  }
  function csvCell(value) {
    // 스프레드시트에서 모둠 이름이 수식으로 해석되지 않도록 보호한다.
    const text = String(value ?? '');
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  }
  function exportHistoryCsv() {
    const rows = [['일시', '경주', '발표 순서', '모둠 이름', '동물', '이모지', '테마', '시간 모드']];
    state.history.forEach(({ date, order, meta }, i) => {
      for (const r of order) rows.push([date, i + 1, r.rank, r.name, r.animal, r.emoji, meta?.theme, meta?.durationMode]);
    });
    return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  }
  function formatResultText(order) {
    return ['🏁 동물 달리기 발표 순서', ...normalizeOrder(order).map(r =>
      r.rank + '번째  ' + r.name + (r.animal ? ' (' + r.emoji + r.animal + ')' : ''))].join('\n');
  }

  core.storage = {
    init, markDirty, getSyncStatus, parseBulkNames, saveGroups, saveSettings,
    savePreset, deletePreset, addHistory, clearHistory, exportHistoryCsv, formatResultText,
    getGroups: () => copy(state.groups), getSettings: () => copy(state.settings),
    getPresets: () => copy(state.presets), getHistory: () => copy(state.history)
  };
})(typeof window === 'undefined' ? globalThis : window);
