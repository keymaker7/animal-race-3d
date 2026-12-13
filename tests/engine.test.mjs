import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { setImmediate as settle } from 'node:timers/promises';

const scripts = ['storage-bridge', 'race-engine', 'audio-engine']
  .map(name => readFileSync(new URL('../src/' + name + '.js', import.meta.url), 'utf8')).join('\n');
const plain = value => JSON.parse(JSON.stringify(value));
function boot(extra = {}) {
  const local = new Map();
  const window = {
    crypto: webcrypto, atob,
    localStorage: { getItem: k => local.get(k), setItem: (k, v) => local.set(k, v) },
    ...extra
  };
  runInNewContext(scripts, { window });
  return window.AnimalRaceCore;
}

// 같은 난수열을 각 주사율에 재생한다. 분포 검증은 별도로 실제 난수를 사용한다.
function seeded(seed) {
  return { getRandomValues(words) {
    for (let i = 0; i < words.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      words[i] = seed >>> 0;
    }
    return words;
  } };
}
const teams = Array.from({ length: 12 }, (_, ani) => ({ name: (ani + 1) + '모둠', ani }));
test('동물 24종, 테마 4종, 돌발 이벤트 8종과 동물 중복 방지', () => {
  const core = boot();
  assert.equal(core.ANIMALS.length, 24);
  assert.equal(core.ANIMALS[15].name, '원숭이');
  assert.equal(core.ANIMALS[23].name, '돌고래');
  assert.equal(core.THEMES.length, 4);
  assert.equal(core.EVENTS.length, 8);
  assert.deepEqual([...core.pickUniqueAnimals(24)].sort((a, b) => a - b), Array.from({ length: 24 }, (_, i) => i));
});

function simulate(durationMode, hz, duration) {
  const { createRaceSession } = boot({ crypto: seeded(19283) });
  const events = [], arrivals = [], samples = [];
  let completed, last, changes = 0, photos = 0, slowFrames = 0, frames = 0;
  const session = createRaceSession({
    groups: teams, durationMode, eventRate: 'high',
    onTick(snapshot) {
      if (last) snapshot.racers.forEach((r, i) => assert.ok(r.progress >= last.racers[i].progress));
      last = snapshot;
    },
    onLeadChange() { changes++; },
    onEvent({ racer, event, elapsedMs }) { events.push([racer.idx, event.type, elapsedMs]); },
    onPhotoFinishStart(leaders) {
      photos++;
      assert.ok(leaders[0].progress >= .88 && leaders[0].progress < .99);
      assert.ok(leaders[0].progress - leaders[1].progress <= .05);
    },
    onRacerFinish(racer, rank) {
      assert.equal(rank, arrivals.length + 1);
      assert.equal(racer.finishRank, rank);
      assert.ok(racer.done && racer.progress === 1);
      assert.ok(Math.abs(frames * 1000 / hz - racer.finishMs) <= 1000 / hz + 1e-6);
      arrivals.push([racer.idx, racer.finishMs]);
    },
    onComplete(order) {
      assert.equal(completed, undefined);
      completed = order;
    }
  });
  session.start();
  while (session.isRunning() && frames < 20 * hz) {
    frames++;
    const snapshot = session.stepManual(1000 / hz);
    assert.equal(snapshot, last);
    assert.equal(snapshot.leader.liveRank, 1);
    if (snapshot.photoFinishActive) {
      assert.ok(snapshot.overallProgress >= .88 && snapshot.overallProgress < .99);
      assert.equal(snapshot.timeScale, .55);
      assert.ok(snapshot.finalLapActive);
      slowFrames++;
    }
    if (frames % (hz / 10) === 0) {
      assert.deepEqual([...snapshot.racers].map(r => r.liveRank).sort((a, b) => a - b), teams.map((_, i) => i + 1));
      samples.push([...snapshot.racers].map((r, i) => {
        assert.equal(r.idx, i);
        assert.ok(r.progress >= 0 && r.progress <= 1);
        return r.progress.toFixed(8);
      }));
    }
  }
  assert.equal(session.isRunning(), false);
  assert.equal(arrivals.length, teams.length);
  assert.equal(arrivals[0][1], duration);
  for (let i = 1; i < arrivals.length; i++) {
    const gap = arrivals[i][1] - arrivals[i - 1][1];
    assert.ok(gap >= 180 && gap <= 360);
  }
  assert.deepEqual([...completed].map(r => [r.idx, r.finishMs]), arrivals);
  assert.equal(last.elapsedMs, arrivals.at(-1)[1]);
  assert.ok(events.length && changes);
  if (duration >= 8000) assert.equal(photos, 1);
  assert.ok(photos <= 1);
  assert.equal(Boolean(slowFrames), Boolean(photos));
  assert.equal(session.stepManual(1000), last);
  return { arrivals, events, photos, samples };
}

for (const [mode, duration] of [['fast', 5000], ['normal', 8000], ['drama', 13000]]) {
  test(mode + ' 모드에서 60·120·240Hz별 위치, 이벤트, 완주 시각이 일치한다', () => {
    const reference = simulate(mode, 60, duration);
    for (const hz of [120, 240]) assert.deepEqual(simulate(mode, hz, duration), reference);
  });
}

test('실시간 경주에서 지연된 프레임, 응원, 중단 및 일괄 결승 통과를 처리한다', () => {
  let now = 512, frame, canceled, finished = 0;
  const { createRaceSession } = boot({
    performance: { now: () => now },
    requestAnimationFrame(fn) { frame = fn; return 7; },
    cancelAnimationFrame(id) { canceled = id; }
  });
  const snapshots = [];
  const options = { groups: teams, durationMs: 6400,
    onTick(s) { snapshots.push(s); }, onRacerFinish() { finished++; } };
  const session = createRaceSession(options);
  session.start();
  now += 2000;
  frame();
  assert.equal(snapshots.at(-1).elapsedMs, 2000);
  session.triggerCheer();
  now += 10;
  frame();
  assert.ok(snapshots.at(-1).racers.some(r => r.activeEffect === 'spurt'));
  session.stop();
  assert.equal(canceled, 7);
  frame();
  assert.equal(snapshots.length, 2);
  const replay = createRaceSession(options);
  replay.start();
  now += 20000;
  frame();
  assert.equal(finished, teams.length);
  assert.equal(replay.isRunning(), false);
});

test('셔플 10,000회에서 6팀의 각 순위별 카이제곱 통계를 검증한다', t => {
  const { shuffleArray } = boot();
  const original = Object.freeze([0, 1, 2, 3, 4, 5]);
  const counts = original.map(() => original.map(() => 0));
  for (let trial = 0; trial < 10000; trial++) {
    const result = shuffleArray(original);
    assert.equal(new Set(result).size, original.length);
    result.forEach((team, rank) => counts[rank][team]++);
  }
  const expected = 10000 / original.length;
  const chi = counts.map(row => row.reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0));
  t.diagnostic('순위별 카이제곱(자유도 5) ' + chi.map(n => n.toFixed(2)).join(', '));
  // 정상 난수의 우연한 실패를 피하면서 지속적인 편향을 감지한다.
  for (const score of chi) assert.ok(score < 48);
});

test('나머지 편향이 생기는 난수는 다시 뽑는다', () => {
  const words = [0xffffffff, 2, 1];
  const core = boot({ crypto: { getRandomValues(a) { a[0] = words.shift(); return a; } } });
  assert.deepEqual([...core.shuffleArray([0, 1, 2])], [0, 1, 2]);
  assert.equal(words.length, 0);
});

// 구글 앱스 스크립트의 요청별 성공·실패 처리기를 모사한다.
function mockGas(modern = true) {
  const calls = [];
  const methods = ['loadGroups', 'saveGroups', 'saveResult'];
  if (modern) methods.push('loadAppState', 'savePresets');
  function runner(success, failure) {
    const r = {
      withSuccessHandler: fn => runner(fn, failure),
      withFailureHandler: fn => runner(success, fn)
    };
    for (const name of methods) {
      r[name] = value => calls.push({ name, value: value === undefined ? value : plain(value), success, failure });
    }
    return r;
  }
  const { storage } = boot({ google: { script: { run: runner() } } });
  return { storage, calls };
}

test('동기 부팅 직후 편집을 시작하면 지연된 서버 응답이 덮어쓰지 않는다', async () => {
  const { storage: s, calls } = mockGas();
  let callbacks = 0;
  const initial = s.init(() => callbacks++);
  assert.equal(initial.source, 'default');
  assert.equal(s.getSyncStatus(), 'syncing');
  assert.equal(calls[0].name, 'loadAppState');
  s.markDirty();
  calls[0].success({ groups: teams, presets: [] });
  await settle();
  assert.equal(callbacks, 0);
  assert.deepEqual(s.getGroups(), initial.groups);
  assert.equal(s.getSyncStatus(), 'synced');
});

test('서버 병합, 즉시 로컬 재부팅, 저장 순서와 실패 상태를 검증한다', async () => {
  const { storage: s, calls } = mockGas();
  let merged;
  const groups = teams.slice(8);
  s.init(data => { merged = data; });
  calls[0].success({ groups, presets: [{ id: 'p', name: '과학', groups }] });
  await settle();
  assert.deepEqual(plain(merged.groups), groups);
  assert.equal(s.getPresets()[0].name, '과학');
  s.saveSettings({ theme: 'snow', ttsOn: false });
  const cached = s.init();
  assert.equal(cached.source, 'local');
  assert.equal(cached.settings.theme, 'snow');
  assert.equal(cached.settings.ttsOn, false);
  assert.deepEqual(plain(cached.groups), groups);
  s.saveGroups(teams.slice(0, 2));
  s.saveGroups(teams.slice(3, 7));
  calls[1].success({ groups: teams });
  assert.equal(calls[2].name, 'saveGroups');
  assert.equal(calls.length, 3);
  calls[2].success(true);
  await settle();
  assert.deepEqual(calls[3].value, teams.slice(3, 7));
  calls[3].failure(new Error('연결 끊김'));
  await settle();
  assert.equal(s.getSyncStatus(), 'error');
  assert.deepEqual(plain(s.getGroups()), teams.slice(3, 7));
  s.saveGroups(groups);
  calls[4].success(true);
  await settle();
  assert.equal(s.getSyncStatus(), 'synced');
});

test('구버전 서버로 전환하면 이름 배열을 읽고 쓴다', async () => {
  for (const modern of [true, false]) {
    const { storage: s, calls } = mockGas(modern);
    s.init();
    if (modern) {
      calls[0].failure(new Error('지원하지 않는 함수'));
      await settle();
    }
    assert.equal(calls.at(-1).name, 'loadGroups');
    calls.at(-1).success(['하늘', '바다']);
    await settle();
    assert.equal(s.getGroups()[1].name, '바다');
    s.saveGroups(teams.slice(0, 2));
    assert.deepEqual(calls.at(-1).value, ['1모둠', '2모둠']);
    calls.at(-1).success(true);
    await settle();
  }
});

test('명단 일괄 입력에서 공백, 빈 항목, 여러 구분자, 12팀 제한을 처리한다', () => {
  const { storage: s } = boot();
  const groups = s.parseBulkNames('  해 달, 별 \r\n\t 은하\t, ,구름；바람、산，강;꽃');
  assert.deepEqual([...groups].map(g => g.name), ['해 달', '별', '은하', '구름', '바람', '산', '강', '꽃']);
  assert.equal(s.parseBulkNames(' , \t\n').length, 0);
  const many = s.parseBulkNames(Array.from({ length: 20 }, (_, i) => i + 1).join('\n'));
  assert.equal(many.length, 12);
  assert.equal(new Set(many.map(g => g.ani)).size, 12);
  assert.ok(many.every(g => g.ani >= 0 && g.ani < 24));
});

test('프리셋 여섯 개, 같은 이름 갱신 및 삭제, 최근 기록 30건과 내보내기', () => {
  const { storage: s } = boot();
  s.init();
  for (let i = 1; i <= 6; i++) assert.ok(s.savePreset(i + '반', teams));
  assert.equal(s.savePreset('7반', teams), false);
  const first = s.getPresets()[0];
  assert.equal(s.savePreset('1반', teams.slice(0, 2)).id, first.id);
  assert.equal(s.getPresets().length, 6);
  s.deletePreset(first.id);
  assert.equal(s.getPresets().length, 5);
  const order = [{ rank: 2, name: '=우리', animal: '토끼', emoji: '🐰' },
    { rank: 1, name: '달,"별"', animal: '수달', emoji: '🦦' }];
  for (let i = 0; i < 32; i++) s.addHistory(order, { i });
  assert.equal(s.init().history.length, 30);
  assert.equal(s.getHistory()[0].meta.i, 31);
  assert.equal(s.getHistory().at(-1).meta.i, 2);
  const csv = s.exportHistoryCsv();
  assert.match(csv, /"달,""별"""/);
  assert.match(csv, /"'=우리"/);
  assert.equal(csv.split('\r\n').length, 61);
  assert.match(s.formatResultText(order), /발표 순서\n1번째.*수달.*\n2번째.*토끼/);
  s.clearHistory();
  assert.equal(s.init().history.length, 0);
});

test('프리셋과 발표 순서를 각각 서버로 전달한다', async () => {
  const { storage: s, calls } = mockGas();
  s.init();
  calls[0].success({});
  await settle();
  const slot = s.savePreset('6학년', teams);
  s.addHistory([{ rank: 1, name: '하늘', animal: '토끼', emoji: '🐰' }]);
  assert.deepEqual(calls.slice(1).map(c => c.name), ['savePresets', 'saveResult']);
  assert.equal(calls[1].value[0].id, slot.id);
  assert.equal(calls[2].value[0].name, '하늘');
  calls[1].success(true);
  calls[2].success(true);
  await settle();
  s.deletePreset(slot.id);
  assert.deepEqual(calls[3].value, []);
  calls[3].success(true);
  await settle();
  assert.equal(s.getSyncStatus(), 'synced');
});

function audioRig(extra = {}) {
  const notes = [], drums = [];
  let tick, context;
  function parameter() {
    return { setValueAtTime(value) { this.value = value; },
      linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  }
  function source(events) {
    return { frequency: parameter(), connect() {}, start(time) { events.push({ time, type: this.type }); }, stop() {} };
  }
  class AudioContext {
    constructor() {
      context = this;
      this.currentTime = 0;
      this.state = 'suspended';
      this.sampleRate = 44100;
    }
    resume() { this.state = 'running'; }
    createOscillator() { return source(notes); }
    createGain() { return { gain: parameter(), connect() {}, disconnect() {} }; }
    createBufferSource() { return source(drums); }
    createBuffer(_, length) { return { getChannelData: () => new Float32Array(length) }; }
    createBiquadFilter() { return { frequency: parameter(), connect() {} }; }
  }
  const { audio } = boot({ AudioContext,
    setInterval(fn) { tick = fn; return 1; },
    clearInterval() { tick = null; }, ...extra });
  function advance(seconds) {
    for (let i = 0; i < Math.round(seconds * 40); i++) {
      context.currentTime += .025;
      tick?.();
    }
  }
  return { audio, notes, drums, advance };
}

test('신스 리듬과 베이스, 마지막 구간 1.22배 가속, 정지와 13종 효과음', () => {
  const { audio, notes, drums, advance } = audioRig();
  assert.ok(audio.unlock());
  audio.setConfig({ bgmMode: 'synth' });
  audio.startBgm();
  advance(2);
  const kicks = () => notes.filter(n => n.type === 'sine').map(n => n.time);
  const before = kicks();
  assert.ok(notes.some(n => n.type === 'square') && notes.some(n => n.type === 'triangle'));
  assert.ok(drums.length > 0);
  audio.setFinalLap(true);
  advance(2);
  const after = kicks();
  const ratio = (before[1] - before[0]) / (after.at(-1) - after.at(-2));
  assert.ok(Math.abs(ratio - 1.22) < 1e-6);
  audio.stopBgm();
  const stopped = notes.length;
  advance(1);
  assert.equal(stopped, notes.length);
  for (const type of ['countdown', 'start', 'boost', 'slip', 'sleep', 'rest', 'overtake',
    'photofinish', 'cheer', 'finish', 'fanfare', 'timerEnd', 'click']) {
    const count = notes.length;
    audio.playSfx(type);
    assert.ok(notes.length > count, type);
  }
  audio.setConfig({ sfxOn: false, bgmMode: 'off' });
  const muted = notes.length;
  audio.playSfx('finish');
  audio.startBgm();
  advance(1);
  assert.equal(notes.length, muted);
});

test('유튜브가 차단되면 내장 음악으로 전환하고, 정지 후에는 재생하지 않는다', async () => {
  const scripts = [];
  const { audio, notes } = audioRig({
    document: { createElement: () => ({}), head: { appendChild(el) { scripts.push(el); } } },
    setTimeout, clearTimeout
  });
  audio.setConfig({ bgmMode: 'youtube' });
  assert.equal(scripts.length, 0);
  audio.startBgm();
  scripts[0].onerror();
  await settle();
  assert.ok(notes.length > 0);
  audio.stopBgm();
  const count = notes.length;
  audio.startBgm();
  audio.stopBgm();
  scripts[1].onerror();
  await settle();
  assert.equal(notes.length, count);
});

test('한국어 중계는 대기 한 건만 유지하며 높은 우선순위가 취소한 발화를 되살리지 않는다', () => {
  const spoken = [];
  let cancellations = 0;
  const { audio } = boot({
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: {
      getVoices: () => [{ lang: 'en-US' }, { lang: 'ko-KR', localService: true }],
      speak(line) { spoken.push(line); }, cancel() { cancellations++; }
    }
  });
  audio.say('출발');
  audio.say('토끼');
  audio.say('거북이');
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].voice.lang, 'ko-KR');
  spoken[0].onend();
  assert.equal(spoken[1].text, '거북이');
  audio.say('역전');
  audio.say('일등', { priority: 'high' });
  assert.equal(cancellations, 1);
  spoken[1].onend();
  spoken[2].onend();
  audio.setConfig({ ttsOn: false });
  audio.say('다음');
  assert.deepEqual(spoken.map(s => s.text), ['출발', '거북이', '일등']);
});

test('5초 모드에서 접전일 때만 88%부터 한 번 감속하며 응원은 결과를 바꾸지 않는다', () => {
  for (const word of [0, 180]) {
    const { createRaceSession } = boot({ crypto: { getRandomValues(a) { a.fill(word); return a; } } });
    const options = { groups: teams.slice(0, 2), durationMode: 'fast' };
    let photos = 0;
    const race = createRaceSession({ ...options, onPhotoFinishStart() { photos++; } });
    const close = word === 0;
    const start = close ? 4175 : 4400;
    assert.equal(race.stepManual(start - 1).photoFinishActive, false);
    race.triggerCheer();
    const at = race.stepManual(1);
    assert.equal(at.overallProgress, .88);
    assert.equal(at.photoFinishActive, close);
    const later = race.stepManual(100);
    const speed = (later.overallProgress - at.overallProgress) * 50;
    assert.ok(Math.abs(speed - (close ? .55 : 1)) < 1e-9);
    assert.equal(race.stepManual(500).photoFinishActive, false);
    assert.deepEqual(race.stepManual(5000), createRaceSession(options).stepManual(10000));
    assert.equal(photos, Number(close));
  }
});

test('로컬 저장소가 차단되어도 현재 탭에서 편집하고 경주를 준비할 수 있다', () => {
  const blocked = () => { throw new Error('저장 차단'); };
  const { storage: s } = boot({ localStorage: { getItem: blocked, setItem: blocked } });
  assert.equal(s.init().source, 'default');
  s.saveGroups(teams);
  s.saveSettings({ theme: 'beach' });
  assert.equal(s.getSyncStatus(), 'error');
  assert.equal(s.getSettings().theme, 'beach');
  assert.deepEqual(plain(s.getGroups()), teams);
});

test('기본 테마송은 내장 MP3를 한 번 디코딩하고 루프 및 막판 1.14배를 적용한다', async () => {
  const sources = [], urls = [], decoded = [];
  class AudioContext {
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    async decodeAudioData(bytes) {
      decoded.push([...new Uint8Array(bytes)]);
      return { duration: 10.06 };
    }
    createBufferSource() {
      const source = {
        playbackRate: {}, connect() {}, disconnect() {},
        start(_, offset) { this.offset = offset; },
        stop() { this.stopped = true; }
      };
      sources.push(source);
      return source;
    }
  }
  const core = boot({ AudioContext, fetch: async url => {
    urls.push(url);
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  } });
  core.BGM_TRACK_DATA_URI = 'data:audio/mpeg;base64,AP+A';
  core.BGM_TRACK_META = { loopEndSec: 10, encoderDelaySamples: 1105, sampleRate: 44100 };
  const { audio, storage } = core;
  assert.equal(storage.init().settings.bgmMode, 'song');
  assert.equal(audio.getConfig().bgmMode, 'song');
  audio.startBgm();
  audio.stopBgm();
  await settle();
  assert.equal(sources.length, 0);
  audio.startBgm();
  await settle();
  assert.deepEqual(urls, []);
  assert.deepEqual(decoded, [[0, 255, 128]]);
  const [source] = sources;
  assert.equal(source.loop, true);
  assert.equal(source.offset, 1105 / 44100);
  assert.equal(source.loopEnd, source.offset + 10);
  assert.equal(source.playbackRate.value, 1);
  audio.setFinalLap(true);
  assert.equal(source.playbackRate.value, 1.14);
  audio.setFinalLap(false);
  assert.equal(source.playbackRate.value, 1);
  audio.setConfig({ bgmOn: false });
  assert.equal(source.stopped, true);
});

test('테마송 디코딩 실패 시 로컬 MP3를 오디오 요소로 반복 재생하고 중지한다', async () => {
  let player;
  class AudioContext {
    createGain() { return { gain: {}, connect() {} }; }
    async decodeAudioData() { throw new Error('디코딩 실패'); }
  }
  class Audio {
    constructor(url) { player = this; this.src = url; }
    play() { this.playing = true; }
    pause() { this.playing = false; }
  }
  const { audio } = boot({ Audio, AudioContext,
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }) });
  audio.startBgm();
  audio.setFinalLap(true);
  await settle();
  assert.equal(player.src, 'src/assets/animal-race-theme.mp3');
  assert.ok(player.playing && player.loop);
  assert.equal(player.playbackRate, 1.14);
  audio.stopBgm();
  assert.equal(player.playing, false);
});

test('다시보기는 역순 탐색해도 전 프레임의 순위·돌발 효과·자막·카메라를 보존한다', () => {
  const core = boot({crypto: seeded(42)});
  const tape = core.createRaceReplay(), frames = [], events = [];
  let final;
  const session = core.createRaceSession({
    groups: teams, durationMode: 'fast', eventRate: 'high',
    onEvent({event, idx, elapsedMs}) {
      const item = {type: event.type, idx, elapsedMs};
      events.push(item);
      tape.addEvent(item);
    },
    onTick(snapshot) {
      const caption = snapshot.leader.name + ' 선두!';
      const camera = snapshot.photoFinishActive ? 'photo_finish' : 'leader_chase';
      tape.record(snapshot, {caption, camera});
      frames.push({snapshot, caption, camera});
    },
    onComplete(order) { final = order; }
  });
  assert.equal(tape.sample(0), null);
  while (!final) session.stepManual(16);
  assert.equal(tape.durationMs, final.at(-1).finishMs);
  assert.equal(tape.sample(0).snapshot.overallProgress, 0);
  assert.ok(Math.abs(tape.sample(tape.highlightMs).snapshot.overallProgress - .78) < 1e-9);
  assert.ok(events.length > 1);
  assert.deepEqual([...tape.eventsBetween(0, tape.durationMs)], events);
  assert.deepEqual([...tape.eventsBetween(events[0].elapsedMs, events[1].elapsedMs)], [events[1]]);
  const end = tape.sample(tape.durationMs + 1).snapshot;
  assert.deepEqual([...end.racers].sort((a,b) => a.liveRank-b.liveRank).map(r => r.idx), [...final].map(r => r.idx));
  for (const {snapshot, caption, camera} of frames.reverse()) {
    const frame = tape.sample(snapshot.elapsedMs);
    assert.deepEqual(frame.snapshot, snapshot);
    assert.equal(frame.caption, caption);
    assert.equal(frame.camera, camera);
  }
});

test('다시보기는 0.5배속 중간 위치를 보간하고 다음 틱의 골인과 자막을 앞당기지 않는다', () => {
  const tape = boot().createRaceReplay();
  for (const [elapsedMs, progress] of [[0,0], [100,.9], [200,1]]) {
    const leader = {idx:0, progress, done:progress===1, activeEffect:progress===.9?'boost':null};
    tape.record({elapsedMs, overallProgress:progress, racers:[leader], leader,
      timeScale: progress === .9 ? .55 : 1}, {caption:progress===1?'골인!':'달려요!'});
  }
  const middle = tape.sample(150);
  assert.equal(middle.snapshot.leader.progress, .95);
  assert.equal(middle.snapshot.leader.done, false);
  assert.equal(middle.snapshot.leader.activeEffect, 'boost');
  assert.equal(middle.caption, '달려요!');
  assert.equal(middle.motionMs, 127.5);
  assert.equal(tape.sample(200).caption, '골인!');
  assert.equal(tape.sample(100).snapshot.leader.progress, .9);
});

test('이전 음원 설정을 한 번만 이전하고 명단과 이후의 음소거 선택을 보존한다', () => {
  let saved = JSON.stringify({
    settings: {bgmMode: 'synth', bgmOn: false, theme: 'snow', ttsOn: false},
    groups: teams, presets: [{id: 'a', name: '우리 반', groups: teams}],
    history: [{order: teams}]
  });
  let writes = 0;
  const localStorage = {
    getItem() { return saved; },
    setItem(key, data) { assert.equal(key, 'animal-race-pro.v1'); writes++; saved = data; }
  };
  const {storage} = boot({localStorage});
  const first = storage.init();
  assert.equal(first.settings.bgmMode, 'song');
  assert.equal(first.settings.bgmOn, true);
  assert.equal(first.settings.theme, 'snow');
  assert.equal(first.settings.ttsOn, false);
  assert.deepEqual(plain(first.groups), teams);
  assert.equal(first.presets[0].name, '우리 반');
  assert.equal(first.history.length, 1);
  assert.equal(JSON.parse(saved).bgmMigrated, 'v2');
  assert.equal(writes, 1);
  storage.saveSettings({bgmOn:false, bgmMode:'synth'});
  const next = boot({localStorage}).storage.init();
  assert.equal(next.settings.bgmMode, 'synth');
  assert.equal(next.settings.bgmOn, false);
  assert.equal(writes, 2);
});

function phoneAudioRig() {
  const sources = [], players = [], decoded = [], alarms = new Map();
  const audioSession = {type:'ambient'};
  let context, spoken;
  class AudioContext {
    constructor() {
      context = this;
      this.state = 'suspended';
      this.sampleRate = 48000;
      this.resumes = 0;
    }
    resume() {
      this.resumes++;
      if (!this.blocked) this.state = 'running';
      return Promise.resolve();
    }
    createBuffer(channels, length, rate) { return {channels, length, rate}; }
    createGain() { return {gain:{}, connect() {}, disconnect() {}}; }
    createBufferSource() {
      const source = {playbackRate:{}, connect(out) { this.out = out; }, disconnect() {},
        start() { this.started = true; }, stop() { this.stopped = true; }};
      sources.push(source);
      return source;
    }
    decodeAudioData(bytes, success) {
      decoded.push([...new Uint8Array(bytes)]);
      queueMicrotask(() => success({duration:31}));
    }
  }
  class Audio {
    constructor(src) { this.src = src; this.attempts = []; players.push(this); }
    play() { this.attempts.push(this.muted); this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  const core = boot({webkitAudioContext: AudioContext, Audio, navigator:{audioSession},
    SpeechSynthesisUtterance: class {},
    speechSynthesis:{speak(line) { spoken = line; }},
    setTimeout(fn) { alarms.set(fn, fn); return fn; },
    clearTimeout(fn) { alarms.delete(fn); }});
  core.BGM_TRACK_DATA_URI = 'data:audio/mpeg;base64,AQID';
  return {audio:core.audio, audioSession, sources, players, decoded, alarms,
    get ctx() { return context; }, get voice() { return spoken; }};
}

test('첫 탭에서 세션·무음 버퍼·구형 디코더·오디오 요소를 준비하고 출발 때 한 번 재생한다', async () => {
  const phone = phoneAudioRig();
  const {audio, audioSession, sources, players, decoded} = phone;
  audio.unlock();
  audio.primeBgm();
  audio.unlock();
  assert.equal(audioSession.type, 'playback');
  assert.deepEqual(decoded, [[1,2,3]]);
  assert.equal(sources.length, 2);
  assert.equal(sources[0].buffer.length, 1);
  assert.equal(sources[0].started, true);
  assert.equal(sources[1].loop, true);
  assert.equal(sources[1].out.gain.value, .0001);
  assert.equal(players.length, 1);
  assert.equal(players[0].playsInline, true);
  assert.deepEqual(players[0].attempts, [true]);
  await settle();
  assert.equal(players[0].paused, true);
  phone.ctx.state = 'interrupted';
  phone.ctx.onstatechange();
  assert.equal(phone.ctx.state, 'running');
  audio.say('하나');
  phone.ctx.state = 'suspended';
  phone.voice.onend();
  assert.equal(phone.ctx.state, 'running');
  audioSession.type = 'ambient';
  audio.startBgm();
  await settle();
  assert.equal(audioSession.type, 'playback');
  assert.equal(sources[1].stopped, true);
  assert.equal(sources.length, 3);
  assert.equal(sources[2].buffer.duration, 31);
  assert.equal(sources[2].loop, true);
  assert.equal(players[0].paused, true);
  audio.stopBgm();
  assert.equal(sources[2].stopped, true);
  audio.primeBgm();
  audio.stopBgm();
  assert.equal(sources.at(-1).stopped, true);
  assert.equal(players.length, 1);
  assert.equal(decoded.length, 1);
});

test('중단이 풀리지 않으면 예열한 요소로 전환하고 늦은 복구가 다음 경주에 끼어들지 않는다', async () => {
  const phone = phoneAudioRig();
  const {audio, players, sources, alarms} = phone;
  audio.primeBgm();
  await settle();
  audio.startBgm();
  await settle();
  phone.ctx.blocked = true;
  phone.ctx.state = 'interrupted';
  phone.ctx.onstatechange();
  const [recover] = alarms.keys();
  assert.equal(alarms.size, 1);
  recover();
  assert.equal(sources.at(-1).stopped, true);
  assert.equal(players.length, 1);
  assert.deepEqual(players[0].attempts, [true, false]);
  audio.setFinalLap(true);
  assert.equal(players[0].playbackRate, 1.14);
  audio.stopBgm();
  assert.equal(players[0].paused, true);
  audio.startBgm();
  await settle();
  const late = [...alarms.keys()].at(-1);
  audio.stopBgm();
  late();
  assert.equal(players[0].attempts.length, 2);
});

test('세션 쓰기 불가·웹 오디오 미지원 시에도 같은 요소를 재사용하고 재생 거절 후 탭에서 복구한다', async () => {
  const players = [];
  class Audio {
    constructor() { players.push(this); this.calls = 0; }
    play() {
      this.calls++;
      if (this.calls === 2) return Promise.reject({name:'NotAllowedError'});
      this.paused = false;
      return Promise.resolve();
    }
    pause() { this.paused = true; }
  }
  const {audio} = boot({Audio, navigator:{audioSession:{set type(value) { throw new Error(value); }}}});
  audio.primeBgm();
  await settle();
  assert.equal(players[0].paused, true);
  audio.startBgm();
  await settle();
  audio.unlock();
  await settle();
  assert.equal(players[0].paused, false);
  assert.equal(players[0].muted, false);
  assert.equal(players[0].calls, 3);
  assert.equal(players.length, 1);
  audio.stopBgm();
  assert.equal(players[0].paused, true);
});

test('늦게 완료한 무음 예열은 이미 재생 중인 대체 음원을 멈추지 않는다', async () => {
  let complete, player;
  class Audio {
    constructor() { player = this; }
    play() {
      this.paused = false;
      if (this.muted) return new Promise(resolve => { complete = resolve; });
    }
    pause() { this.paused = true; }
  }
  const {audio} = boot({Audio});
  audio.primeBgm();
  audio.startBgm();
  complete();
  await settle();
  assert.equal(player.paused, false);
  assert.equal(player.muted, false);
  audio.stopBgm();
  assert.equal(player.paused, true);
});
