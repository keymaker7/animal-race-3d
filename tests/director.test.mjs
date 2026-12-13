// 교실 중계 디렉터 단위 테스트: 카메라 큐 판정, 중계 멘트, 발표 진행 상태머신
// 실행: node --test tests/engine.test.mjs tests/director.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

const read = name => readFileSync(new URL('../src/' + name + '.js', import.meta.url), 'utf8');
const directorSource = read('classroom-director');
const plain = value => JSON.parse(JSON.stringify(value));

// 브라우저와 같은 조건(window 전역, 타이머 함수 없음)으로 모듈만 올린다.
function bootDirector() {
  const window = {};
  runInNewContext(directorSource, { window });
  return window.AnimalRaceCore.director;
}
// 엔진까지 함께 올려 실제 경주 스냅샷으로 검증할 때 쓴다.
function bootWithEngine() {
  const local = new Map();
  const window = { crypto: webcrypto, localStorage: { getItem: k => local.get(k), setItem: (k, v) => local.set(k, v) } };
  runInNewContext(['storage-bridge', 'race-engine', 'audio-engine'].map(read).join('\n') + '\n' + directorSource, { window });
  return window.AnimalRaceCore;
}

const NAMES = ['1모둠', '토끼', '번개', '무지개'];
// progress 배열로 스냅샷을 만든다. done 은 완주 순위(1부터) 배열.
function snap(elapsedMs, progress, extra = {}) {
  const finish = extra.finish || [];
  const racers = progress.map((p, idx) => ({
    idx, name: NAMES[idx], ani: idx, emoji: '🐰', animal: '토끼', progress: p,
    liveRank: 0, done: finish[idx] != null, finishRank: finish[idx] ?? null,
    activeEffect: extra.effects?.[idx] ?? null
  }));
  const top = Math.max(...progress);
  return { elapsedMs, overallProgress: top, photoFinishActive: Boolean(extra.photo),
    finalLapActive: top >= 0.78, racers };
}

test('디렉터는 DOM 없이 등록되고 여섯 가지 카메라 큐만 쓴다', () => {
  const d = bootDirector();
  assert.deepEqual(plain(d.CAMERA_CUES),
    ['start_sweep', 'wide_pack', 'duel_focus', 'leader_chase', 'photo_finish', 'podium']);
  for (const fn of ['analyzeFrame', 'reset', 'createDirector', 'createPresenterTimer', 'createReplayRecorder', 'filterRemainingTeams'])
    assert.equal(typeof d[fn], 'function', fn);
  assert.doesNotMatch(directorSource, /document\.|\.style\b|querySelector|classList/, 'DOM/CSS 조작이 없어야 한다');
});

test('빈 스냅샷과 깨진 입력에도 죽지 않는다', () => {
  const d = bootDirector().createDirector();
  for (const bad of [undefined, null, {}, { racers: [] }, { racers: [null] }]) {
    const out = d.analyzeFrame(bad);
    assert.equal(out.recommendedCamera, 'wide_pack');
    assert.equal(out.commentary, '');
    assert.equal(out.leader, null);
  }
});

test('출발 직후에는 start_sweep 과 출발 멘트를 낸다', () => {
  const d = bootDirector().createDirector();
  const out = d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  assert.equal(out.recommendedCamera, 'start_sweep');
  assert.equal(out.phase, 'start');
  assert.equal(out.commentaryKind, 'start');
  assert.equal(out.isNewCommentary, true);
  assert.equal(out.speechPriority, 'high');
  assert.match(out.commentary, /출발|시작/);
  // 같은 상황이 이어지면 멘트를 되풀이하지 않는다
  const again = d.analyzeFrame(snap(100, [0.01, 0.01, 0.01, 0.01]));
  assert.equal(again.isNewCommentary, false);
  assert.equal(again.speech, null);
  assert.equal(again.commentaryId, out.commentaryId);
});

test('간격에 따라 wide_pack · duel_focus · leader_chase 를 고른다', () => {
  const core = bootDirector();
  const wide = core.createDirector();
  wide.analyzeFrame(snap(0, [0, 0, 0, 0]));
  assert.equal(wide.analyzeFrame(snap(2000, [0.36, 0.30, 0.25, 0.2])).recommendedCamera, 'wide_pack');

  const duel = core.createDirector();
  duel.analyzeFrame(snap(0, [0, 0, 0, 0]));
  const close = duel.analyzeFrame(snap(2000, [0.36, 0.35, 0.25, 0.2]));
  assert.equal(close.recommendedCamera, 'duel_focus');
  assert.equal(close.isDuel, true);
  assert.deepEqual(plain(close.focusIdx), [0, 1]);
  assert.ok(Math.abs(close.gap - 0.01) < 1e-9);

  const chase = core.createDirector();
  chase.analyzeFrame(snap(0, [0, 0, 0, 0]));
  const far = chase.analyzeFrame(snap(2000, [0.5, 0.3, 0.25, 0.2]));
  assert.equal(far.recommendedCamera, 'leader_chase');
  assert.equal(far.isRunaway, true);
  assert.deepEqual(plain(far.focusIdx), [0]);
});

test('역전을 감지해 즉시 duel_focus 로 넘기고 두 팀 이름으로 중계한다', () => {
  const d = bootDirector().createDirector();
  d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  const before = d.analyzeFrame(snap(2000, [0.5, 0.3, 0.2, 0.1]));
  assert.equal(before.recommendedCamera, 'leader_chase');
  assert.equal(before.leadChanged, false);

  // 유지 시간(900ms)이 지나지 않았어도 역전은 곧바로 잡는다
  const flip = d.analyzeFrame(snap(2300, [0.52, 0.6, 0.2, 0.1]));
  assert.equal(flip.leadChanged, true);
  assert.equal(flip.leadChanges, 1);
  assert.equal(flip.leader.idx, 1);
  assert.equal(flip.recommendedCamera, 'duel_focus');
  assert.equal(flip.commentaryKind, 'leadChange');
  assert.match(flip.commentary, /토끼/);
  assert.match(flip.commentary, /1모둠을/, '받침 있는 이름에는 을');
  assert.match(flip.commentary, /토끼가/, '받침 없는 이름에는 가');

  // 역전 직후 1.5초 동안은 간격이 벌어져도 두 주자를 계속 잡는다
  assert.equal(d.analyzeFrame(snap(3000, [0.55, 0.7, 0.2, 0.1])).recommendedCamera, 'duel_focus');
  assert.equal(d.analyzeFrame(snap(4200, [0.56, 0.74, 0.2, 0.1])).recommendedCamera, 'leader_chase');
});

test('출발 구간의 자리바꿈은 역전으로 세지 않는다', () => {
  const d = bootDirector().createDirector();
  d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  d.analyzeFrame(snap(200, [0.02, 0.01, 0, 0]));
  const out = d.analyzeFrame(snap(400, [0.03, 0.05, 0, 0]));
  assert.equal(out.leadChanged, false);
  assert.equal(out.leadChanges, 0);
});

test('접전 경계에서 카메라 큐가 깜빡이지 않는다', () => {
  const d = bootDirector().createDirector();
  d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  const cues = [];
  // 간격이 0.03 ↔ 0.04 로 매 프레임 흔들려도 접전 판정은 유지된다
  for (let i = 0; i < 60; i++) {
    const gap = i % 2 ? 0.03 : 0.04;
    cues.push(d.analyzeFrame(snap(2000 + i * 16, [0.4, 0.4 - gap, 0.2, 0.1])).recommendedCamera);
  }
  assert.equal(new Set(cues).size, 1);
  assert.equal(cues[0], 'duel_focus');
});

test('일반 큐는 최소 유지 시간이 지나야 바뀐다', () => {
  const d = bootDirector().createDirector();
  d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  assert.equal(d.analyzeFrame(snap(2000, [0.36, 0.30, 0.2, 0.1])).recommendedCamera, 'wide_pack');
  assert.equal(d.analyzeFrame(snap(2300, [0.5, 0.3, 0.2, 0.1])).recommendedCamera, 'wide_pack', '300ms 뒤에는 아직 유지');
  assert.equal(d.analyzeFrame(snap(2950, [0.5, 0.3, 0.2, 0.1])).recommendedCamera, 'leader_chase');
});

test('포토피니시 → 골인 → 시상대 순서로 큐와 멘트가 이어진다', () => {
  const d = bootDirector().createDirector();
  d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  d.analyzeFrame(snap(4000, [0.7, 0.69, 0.5, 0.4]));

  const photo = d.analyzeFrame(snap(7000, [0.9, 0.89, 0.8, 0.7], { photo: true }));
  assert.equal(photo.recommendedCamera, 'photo_finish');
  assert.equal(photo.phase, 'photo');
  assert.equal(photo.commentaryKind, 'photo');
  assert.equal(photo.speechPriority, 'high');
  assert.deepEqual(plain(photo.focusIdx), [0, 1]);

  const goal = d.analyzeFrame(snap(8000, [1, 0.97, 0.9, 0.8], { finish: [1] }));
  assert.equal(goal.recommendedCamera, 'photo_finish');
  assert.equal(goal.phase, 'finish');
  assert.equal(goal.commentaryKind, 'firstFinish');
  assert.match(goal.commentary, /1모둠/);
  assert.equal(goal.finishedCount, 1);
  assert.deepEqual(plain(goal.focusIdx), [1, 2], '첫 골인 뒤에는 남은 순위 싸움을 비춘다');

  // 전원 완주 프레임은 한 번뿐이므로 직전 멘트 유지 시간과 무관하게 바로 나와야 한다
  const end = d.analyzeFrame(snap(8200, [1, 1, 1, 1], { finish: [1, 2, 3, 4] }));
  assert.equal(end.recommendedCamera, 'podium');
  assert.equal(end.sceneCameraMode, 'finish');
  assert.equal(end.phase, 'done');
  assert.equal(end.commentaryKind, 'done');
  assert.deepEqual(plain(end.standings), [0, 1, 2, 3]);
});

test('완주자는 확정 순위대로 줄을 세운다', () => {
  const d = bootDirector().createDirector();
  // 모두 progress 1 이지만 완주 순위는 3번 레인이 1등
  const out = d.analyzeFrame(snap(9000, [1, 1, 1, 1], { finish: [3, 2, 4, 1] }));
  assert.deepEqual(plain(out.standings), [3, 1, 0, 2]);
  assert.equal(out.leader.name, '무지개');
});

test('돌발 이벤트는 새로 시작될 때 한 번만 중계한다', () => {
  const d = bootDirector().createDirector();
  d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  const hit = d.analyzeFrame(snap(2500, [0.4, 0.33, 0.2, 0.1], { effects: { 2: 'slip' } }));
  assert.equal(hit.commentaryKind, 'slip');
  assert.match(hit.commentary, /번개/);
  const same = d.analyzeFrame(snap(2600, [0.41, 0.34, 0.2, 0.1], { effects: { 2: 'slip' } }));
  assert.equal(same.isNewCommentary, false);
});

test('시간이 되돌아가면 새 경주로 보고 상태를 비운다', () => {
  const d = bootDirector().createDirector();
  d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  d.analyzeFrame(snap(2000, [0.5, 0.3, 0.2, 0.1]));
  d.analyzeFrame(snap(2300, [0.52, 0.6, 0.2, 0.1]));
  const fresh = d.analyzeFrame(snap(0, [0, 0, 0, 0]));
  assert.equal(fresh.leadChanges, 0);
  assert.equal(fresh.recommendedCamera, 'start_sweep');
  assert.equal(fresh.commentaryKind, 'start');
});

test('같은 스냅샷 열에는 항상 같은 결과를 낸다(난수 없음)', () => {
  const core = bootDirector();
  const frames = [];
  for (let i = 0; i <= 100; i++) {
    const t = i / 100;
    frames.push(snap(i * 80, [t, Math.min(1, t * 0.9 + 0.08 * Math.sin(i / 6)), t * 0.8, t * 0.7]));
  }
  const run = () => { const d = core.createDirector(); return frames.map(f => plain(d.analyzeFrame(f))); };
  assert.deepEqual(run(), run());
});

test('실제 경주 엔진과 붙여도 큐가 유효하고 시상대로 끝난다', () => {
  const core = bootWithEngine();
  for (const durationMode of ['fast', 'normal', 'drama']) {
    for (let round = 0; round < 8; round++) {
      const d = core.director.createDirector();
      const cues = [], lines = new Set();
      let last, leadEvents = 0;
      const session = core.createRaceSession({
        groups: Array.from({ length: 6 }, (_, i) => ({ name: (i + 1) + '모둠', ani: i })),
        durationMode,
        onLeadChange: () => { leadEvents++; },
        onTick: snapshot => {
          last = d.analyzeFrame(snapshot);
          cues.push(last.recommendedCamera);
          if (last.isNewCommentary) lines.add(last.commentary);
          assert.ok(core.director.CAMERA_CUES.includes(last.recommendedCamera));
          assert.equal(typeof last.commentary, 'string');
          assert.doesNotMatch(last.commentary, /\{|\}|undefined|null/, '빈칸이 남은 멘트: ' + last.commentary);
        }
      });
      for (let i = 0; i < 4000 && cues.at(-1) !== 'podium'; i++) session.stepManual(1000 / 60);
      assert.equal(cues[0], 'start_sweep');
      assert.equal(cues.at(-1), 'podium');
      assert.equal(last.commentaryKind, 'done');
      assert.equal(last.finishedCount, 6);
      assert.ok(cues.includes('photo_finish'), '결승 구간 큐가 있어야 한다');
      assert.ok(lines.size >= 4, '중계 멘트가 충분히 다양해야 한다: ' + lines.size);
      assert.equal(last.leadChanges, leadEvents, '엔진의 역전 통지 횟수와 같아야 한다');
      // 초당 60프레임 기준으로 큐 전환이 지나치게 잦지 않은지 확인
      const switches = cues.filter((c, i) => i && c !== cues[i - 1]).length;
      assert.ok(switches <= cues.length / 20, '카메라 전환이 너무 잦다: ' + switches + '/' + cues.length);
    }
  }
});

test('조사와 결과 요약 문장을 올바르게 만든다', () => {
  const d = bootDirector();
  assert.equal(d.josa('1모둠', '이/가'), '1모둠이');
  assert.equal(d.josa('토끼', '이/가'), '토끼가');
  assert.equal(d.josa('번개', '을/를'), '번개를');
  assert.equal(d.josa('독수리팀', '과/와'), '독수리팀과');
  assert.equal(d.josa('3', '이/가'), '3이');
  assert.equal(d.josa('2', '이/가'), '2가');
  const result = d.describeResult([{ rank: 1, name: '토끼' }, { rank: 2, name: '번개' }, { rank: 3, name: '1모둠' }]);
  assert.equal(result.commentary, '🏆 1등 토끼! 첫 발표 주인공!');
  assert.match(result.speech, /1등은 토끼/);
  assert.match(result.speech, /2등 번개, 3등 1모둠/);
  assert.match(result.speech, /토끼가 첫 번째로 발표/);
  assert.doesNotMatch(result.speech, /🏆/);
  assert.deepEqual(plain(d.describeResult([])), { commentary: '', speech: '' });
  assert.equal(d.toSceneCameraMode('duel_focus'), 'chase');
  assert.equal(d.toSceneCameraMode('없는큐'), 'wide');
});

/* ---------- 발표 진행 타이머 ---------- */

const ORDER = [
  { rank: 1, name: '토끼', ani: 0 }, { rank: 2, name: '번개', ani: 3 },
  { rank: 3, name: '1모둠', ani: 5 }, { rank: 4, name: '무지개', ani: 7 }
];
// 가짜 시계와 가짜 setInterval 로 시간을 손으로 넘긴다.
function harness(extra = {}) {
  let clock = 1_000_000;
  const ticks = [], finishes = [], intervals = new Map();
  let nextId = 1;
  const timer = bootDirector().createPresenterTimer({
    now: () => clock,
    setInterval: (fn, ms) => { intervals.set(nextId, { fn, ms }); return nextId++; },
    clearInterval: id => intervals.delete(id),
    onTick: state => ticks.push(plain(state)),
    onFinish: state => finishes.push(plain(state)),
    teams: ORDER,
    ...extra
  });
  // ms 만큼 시간을 흘리며 등록된 주기 함수를 실제처럼 호출한다
  function advance(ms) {
    const end = clock + ms;
    while (clock < end) {
      clock = Math.min(end, clock + 200);
      for (const { fn } of [...intervals.values()]) fn();
    }
  }
  return { timer, ticks, finishes, intervals, advance };
}

test('타이머: 시작 → 흐름 → 종료를 정확히 한 번 알린다', () => {
  const { timer, ticks, finishes, intervals, advance } = harness();
  assert.equal(timer.getState().status, 'idle');
  assert.equal(timer.getState().remainingSec, 120, '기본 발표 시간은 2분');

  timer.start(60);
  assert.equal(timer.getState().status, 'running');
  assert.equal(intervals.size, 1);
  advance(30_000);
  const mid = timer.getState();
  assert.equal(mid.remainingSec, 30);
  assert.ok(Math.abs(mid.progress - 0.5) < 1e-9);
  assert.equal(mid.warning, false);

  advance(21_000);
  assert.equal(timer.getState().remainingSec, 9);
  assert.equal(timer.getState().warning, true, '10초 이하에서는 경고');

  advance(20_000);
  const end = timer.getState();
  assert.equal(end.status, 'finished');
  assert.equal(end.remainingMs, 0);
  assert.equal(finishes.length, 1, '종료 알림은 한 번만');
  assert.equal(intervals.size, 0, '끝나면 주기 호출을 정리한다');
  assert.equal(ticks.at(-1).status, 'finished');
  assert.equal(finishes[0].speaker.name, '토끼');
});

test('타이머: 일시정지 동안은 시간이 흐르지 않고 이어서 달린다', () => {
  const { timer, finishes, intervals, advance } = harness();
  timer.start(60);
  advance(10_000);
  timer.pause();
  assert.equal(timer.getState().status, 'paused');
  assert.equal(intervals.size, 0);
  advance(600_000);
  assert.equal(timer.getState().remainingSec, 50);
  assert.equal(finishes.length, 0);
  timer.resume();
  advance(49_000);
  assert.equal(timer.getState().status, 'running');
  advance(1_000);
  assert.equal(timer.getState().status, 'finished');
  // 상태에 맞지 않는 호출은 조용히 무시한다
  timer.pause(); timer.resume();
  assert.equal(timer.getState().status, 'finished');
  assert.equal(finishes.length, 1);
});

test('타이머: +30초는 달리는 중·멈춤·종료 뒤 모두 동작한다', () => {
  const { timer, finishes, advance } = harness();
  timer.start(60);
  advance(50_000);
  timer.addSeconds(30);
  assert.equal(timer.getState().remainingSec, 40);
  assert.equal(timer.getState().totalMs, 90_000);

  timer.pause();
  timer.addSeconds(30);
  assert.equal(timer.getState().remainingSec, 70);
  assert.equal(timer.getState().status, 'paused');
  assert.ok(timer.getState().progress >= 0 && timer.getState().progress <= 1);

  timer.resume();
  advance(70_000);
  assert.equal(finishes.length, 1);
  // 끝난 뒤 +30초는 연장전으로 곧바로 이어 달린다
  timer.addSeconds(30);
  assert.equal(timer.getState().status, 'running');
  assert.equal(timer.getState().remainingSec, 30);
  advance(30_000);
  assert.equal(finishes.length, 2);
});

test('타이머: 준비 상태에서 +30초 하면 고른 시간에 더해진다', () => {
  const { timer, advance } = harness({ defaultSec: 60 });
  timer.addSeconds(30);
  assert.equal(timer.getState().remainingSec, 90);
  timer.resume();
  assert.equal(timer.getState().status, 'running');
  advance(90_000);
  assert.equal(timer.getState().status, 'finished');
});

test('타이머: reset 과 인자 없는 start 는 마지막으로 고른 시간을 쓴다', () => {
  const { timer, advance } = harness();
  timer.start(180);
  advance(100_000);
  timer.reset();
  assert.equal(timer.getState().status, 'idle');
  assert.equal(timer.getState().remainingSec, 180);
  timer.start();
  assert.equal(timer.getState().remainingSec, 180);
  // 잘못된 시간은 무시한다
  timer.reset();
  timer.start(0); timer.start(-5); timer.start('abc');
  assert.equal(timer.getState().status, 'idle');
});

test('타이머: ui-app 의 버튼 호출 순서 그대로 동작한다', () => {
  const { timer, finishes, advance } = harness();
  // "시작/일시정지/계속/다시 시작" 버튼 하나가 상태에 따라 하는 일 (ui-app.js 와 같은 분기)
  const toggle = () => {
    const state = timer.getState();
    if (state.status === 'running') timer.pause();
    else if (state.status === 'finished') timer.start(state.presetSec);
    else timer.resume();
  };
  toggle();                                   // 준비 → 시작 (기본 2분)
  assert.equal(timer.getState().status, 'running');
  assert.equal(timer.getState().remainingSec, 120);
  advance(20_000);
  toggle();                                   // 일시정지
  assert.equal(timer.getState().status, 'paused');
  toggle();                                   // 계속
  advance(100_000);
  assert.equal(timer.getState().status, 'finished');
  assert.equal(finishes.length, 1);
  toggle();                                   // 다시 시작
  assert.equal(timer.getState().remainingSec, 120);
  timer.reset();                              // 초기화 후에도 시작 버튼이 먹어야 한다
  toggle();
  assert.equal(timer.getState().status, 'running');
  timer.nextSpeaker();                        // 다음 팀으로 넘긴 뒤에도 마찬가지
  assert.equal(timer.getState().status, 'idle');
  toggle();
  assert.equal(timer.getState().status, 'running');
});

test('타이머: 주기 함수 없이 tick() 수동 호출만으로도 동작한다', () => {
  let clock = 0, done = 0;
  // setInterval 이 없는 환경(vm 컨텍스트) 그대로 만든다
  const timer = bootDirector().createPresenterTimer({ now: () => clock, onFinish: () => done++ });
  timer.start(1);
  clock = 500;
  assert.equal(timer.tick().status, 'running');
  clock = 1000;
  assert.equal(timer.tick().status, 'finished');
  timer.tick(); timer.tick();
  assert.equal(done, 1);
});

test('발표 진행: nextSpeaker 는 완료 표시 후 다음 팀으로 넘기고 타이머를 되돌린다', () => {
  const { timer, advance } = harness();
  assert.equal(timer.getState().speaker.name, '토끼');
  timer.start(60);
  advance(20_000);
  const next = timer.nextSpeaker();
  assert.equal(next.name, '번개');
  const state = timer.getState();
  assert.equal(state.status, 'idle');
  assert.equal(state.remainingSec, 60);
  assert.equal(state.doneCount, 1);
  assert.equal(state.speakerIndex, 1);

  assert.equal(timer.nextSpeaker().name, '1모둠');
  assert.equal(timer.nextSpeaker().name, '무지개');
  assert.equal(timer.nextSpeaker(), null, '모두 끝나면 null');
  assert.equal(timer.getState().allDone, true);
  assert.equal(timer.nextSpeaker(), null);
});

test('발표 진행: 건너뛴 팀은 끝에서 다시 돌아온다', () => {
  const { timer } = harness();
  timer.setSpeaker('1모둠');           // 3번째 팀부터 발표
  assert.equal(timer.nextSpeaker().name, '무지개');
  assert.equal(timer.nextSpeaker().name, '토끼', '앞쪽에 남은 팀으로 돌아간다');
  assert.equal(timer.nextSpeaker().name, '번개');
  assert.equal(timer.nextSpeaker(), null);
});

test('발표 진행: 남은 팀 필터는 완료 팀과 1등 팀을 뺀다', () => {
  const { timer } = harness();
  const names = list => plain(list).map(t => t.name);
  assert.deepEqual(names(timer.getRemainingTeams()), ['번개', '1모둠', '무지개'], '1등은 기본으로 제외');
  assert.deepEqual(names(timer.getRemainingTeams({ excludeFirst: false })), ['토끼', '번개', '1모둠', '무지개']);

  timer.markDone('1모둠');
  assert.deepEqual(names(timer.getRemainingTeams()), ['번개', '무지개']);
  assert.equal(timer.getState().speaker.name, '토끼', '다른 팀을 체크해도 현재 발표 팀은 그대로');
  timer.markDone('1모둠', false);
  assert.deepEqual(names(timer.getRemainingTeams()), ['번개', '1모둠', '무지개']);

  // 재경주에 바로 넣을 수 있도록 동물 번호가 남아 있어야 한다
  assert.deepEqual(plain(timer.getRemainingTeams()).map(t => t.ani), [3, 5, 7]);
  // 돌려준 목록을 고쳐도 내부 상태는 변하지 않는다
  timer.getRemainingTeams()[0].done = true;
  assert.equal(timer.getRemainingTeams().length, 3);
});

test('발표 진행: 순위가 뒤섞인 결과도 순위순으로 정리한다', () => {
  const d = bootDirector();
  const shuffled = [ORDER[2], ORDER[0], ORDER[3], ORDER[1]];
  assert.deepEqual(plain(d.filterRemainingTeams(shuffled)).map(t => t.name), ['번개', '1모둠', '무지개']);
  // 엔진의 finalOrder 처럼 finishRank 만 있어도 된다
  const engineLike = [{ finishRank: 2, name: 'B', done: true }, { finishRank: 1, name: 'A' }, { finishRank: 3, name: 'C' }];
  assert.deepEqual(plain(d.filterRemainingTeams(engineLike)).map(t => t.name), ['C']);
  assert.deepEqual(plain(d.filterRemainingTeams(null)), []);

  const { timer } = harness({ teams: [] });
  assert.equal(timer.getState().speaker, null);
  assert.equal(timer.nextSpeaker(), null);
  timer.setTeams(shuffled);
  assert.equal(timer.getState().speaker.name, '토끼');
  assert.deepEqual(plain(timer.getTeams()).map(t => t.rank), [1, 2, 3, 4]);
});

/* ---------- 중계 문장 길이 (한 줄 전광판) ---------- */

const chars = text => Array.from(text).length;
// 한 경주에서 나올 수 있는 모든 종류의 멘트를 끌어내는 스냅샷 열
function everyKindOfFrame(names) {
  const make = (ms, progress, extra = {}) => {
    const s = snap(ms, progress, extra);
    s.racers.forEach((r, i) => { r.name = names[i]; });
    return s;
  };
  const frames = [make(0, [0, 0, 0, 0])];
  let t = 1500;
  const push = (progress, extra) => { frames.push(make(t, progress, extra)); t += 1500; };
  for (let round = 0; round < 4; round++) {
    push([0.30, 0.20, 0.1, 0.1]);                                  // 상황 멘트
    push([0.31, 0.40, 0.1, 0.1]);                                  // 역전
    push([0.45, 0.41, 0.1, 0.1]);                                  // 재역전
    push([0.46, 0.455, 0.1, 0.1]);                                 // 접전
    push([0.60, 0.46, 0.1, 0.1]);                                  // 독주
    for (const fx of ['boost', 'slip', 'sleep', 'rest', 'spurt']) push([0.61, 0.47, 0.1, 0.1], { effects: { 0: fx } }), push([0.61, 0.47, 0.1, 0.1]);
  }
  push([0.80, 0.79, 0.5, 0.4]);                                    // 막판
  t += 2000; push([0.90, 0.89, 0.8, 0.7], { photo: true });        // 포토피니시
  push([1, 0.97, 0.9, 0.8], { finish: [1] });                      // 1등 골인
  push([1, 1, 1, 1], { finish: [1, 2, 3, 4] });                    // 전원 완주
  return frames;
}

test('중계 문장은 이름 길이와 상관없이 한 줄(30자)을 넘지 않는다', () => {
  const core = bootDirector();
  assert.equal(core.MAX_COMMENTARY_LENGTH, 30);
  const rosters = {
    '보통': ['1모둠', '토끼', '번개', '무지개'],
    '여섯 글자': ['독수리오형제', '무지개반짝이', '번개돌이팀팀', '해님달님별님'],
    '입력 한도 24자': ['가'.repeat(24), '나다'.repeat(12), 'ABCDEFGHIJKLMNOPQRSTUVWX', '🐰'.repeat(24)],
    '빈 이름과 공백': ['', ' ', '\t', 'ㅋ']
  };
  for (const [label, names] of Object.entries(rosters)) {
    const d = core.createDirector();
    const kinds = new Set(), seen = [];
    for (const frame of everyKindOfFrame(names)) {
      const out = d.analyzeFrame(frame);
      if (!out.isNewCommentary) continue;
      kinds.add(out.commentaryKind);
      seen.push(out.commentary);
      assert.ok(chars(out.commentary) <= 30, `[${label}] ${chars(out.commentary)}자: ${out.commentary}`);
      assert.ok(chars(out.commentary) >= 3, `[${label}] 너무 짧다: ${out.commentary}`);
      assert.doesNotMatch(out.commentary, /\n|\{|\}|undefined/);
    }
    for (const kind of ['start', 'leadChange', 'duel', 'runaway', 'finalLap', 'photo', 'firstFinish', 'done',
      'boost', 'slip', 'sleep', 'rest', 'spurt', 'idle']) assert.ok(kinds.has(kind), `[${label}] ${kind} 멘트가 나오지 않았다`);
    assert.ok(chars(core.describeResult(names.map((name, i) => ({ rank: i + 1, name }))).commentary) <= 30);
  }
});

test('보통 길이 이름은 줄이지 않고 두 팀 이름을 모두 보여 준다', () => {
  const d = bootDirector().createDirector();
  const lines = [];
  for (const frame of everyKindOfFrame(['독수리오형제', '무지개반짝이', '번개돌이팀팀', '해님달님별님'])) {
    const out = d.analyzeFrame(frame);
    if (out.isNewCommentary) lines.push(out.commentary);
  }
  assert.ok(lines.every(line => !line.includes('…')), '6글자 이름은 말줄임 없이 들어가야 한다');
  assert.ok(lines.some(line => line.includes('독수리오형제') && line.includes('무지개반짝이')));
  // 긴 이름은 먼저 이름 하나짜리 문장으로 바꿔 보고, 그래도 넘칠 때만 말줄임표로 줄인다.
  // 줄였을 때 조사는 화면에 보이는 마지막 글자("사")의 받침을 따른다. (잘린 끝 글자는 받침 있는 "벅")
  const longName = '가나다라마바사아자차카타파하거너더러머버서어저벅';
  assert.equal(chars(longName), 24);
  const long = bootDirector().createDirector();
  const texts = everyKindOfFrame([longName, '달', '별', '해'])
    .map(f => long.analyzeFrame(f)).filter(o => o.isNewCommentary).map(o => o.commentary);
  assert.ok(texts.every(text => chars(text) <= 30));
  assert.ok(texts.includes('선두 ' + longName + '!'), '이름 하나짜리 문장에는 줄이지 않고 넣는다');
  assert.ok(texts.includes('골인! 가나다라마바사…가 1등입니다!'), texts.slice(-4).join(' | '));
  assert.ok(texts.includes('전원 완주! 오늘의 1등은 가나다라마바사…!'), texts.slice(-4).join(' | '));
});

test('실제 경주에서도 모든 중계 문장이 한 줄에 들어간다', () => {
  const core = bootWithEngine();
  for (const names of [['1모둠', '2모둠', '3모둠', '4모둠', '5모둠', '6모둠'],
    ['해님 모둠', '달님 모둠', '별님 모둠', '무지개 모둠', '번개 모둠', '독수리 오형제 모둠']]) {
    for (let round = 0; round < 6; round++) {
      const d = core.director.createDirector();
      let longest = 0, done = false;
      const session = core.createRaceSession({
        groups: names.map((name, ani) => ({ name, ani })), durationMode: 'drama', eventRate: 'high',
        onTick: s => { longest = Math.max(longest, chars(d.analyzeFrame(s).commentary)); },
        onComplete: () => { done = true; }
      });
      for (let i = 0; i < 4000 && !done; i++) session.stepManual(1000 / 60);
      assert.ok(done);
      assert.ok(longest <= 30, '최장 ' + longest + '자');
    }
  }
});

/* ---------- 경주 다시보기 ---------- */

// 실제 엔진으로 한 경주를 돌리며 기록한다. hz 는 화면 주사율.
function recordRace(core, { hz = 60, teams = 6, durationMode = 'normal', recorder } = {}) {
  const rec = recorder || core.director.createReplayRecorder();
  const ticks = [];
  let final = null, leadEvents = 0;
  const session = core.createRaceSession({
    groups: Array.from({ length: teams }, (_, i) => ({ name: (i + 1) + '모둠', ani: i })),
    durationMode,
    onTick: s => { ticks.push(plain(s)); rec.recordTick(s); },
    onEvent: e => rec.recordEvent(e),
    onLeadChange: r => { leadEvents++; rec.recordEvent(r, 'leadChange'); },
    onRacerFinish: (r, rank) => rec.recordEvent({ ...r, timeMs: r.finishMs }, 'finish'),
    onComplete: order => { final = plain(order); }
  });
  for (let i = 0; i < 20000 && !final; i++) session.stepManual(1000 / hz);
  return { replay: rec.finalize(), ticks, final, leadEvents, rec };
}

test('리플레이: 기록한 경주의 길이·주자·사건을 그대로 담는다', () => {
  const core = bootWithEngine();
  const { replay, ticks, final, leadEvents } = recordRace(core);
  assert.equal(replay.durationMs, ticks.at(-1).elapsedMs);
  assert.equal(replay.racers.length, 6);
  assert.deepEqual(plain(replay.racers[2]), { idx: 2, name: '3모둠', ani: 2, emoji: ticks[0].racers[2].emoji, animal: ticks[0].racers[2].animal });
  assert.ok(replay.frames.length > 50 && replay.frames.length <= ticks.length);
  assert.ok(replay.frames.every((f, i) => i === 0 || f.timeMs > replay.frames[i - 1].timeMs), '키프레임은 시간순');
  // 사건: 시간순이고, 골인 6건과 역전이 빠짐없이 들어 있다
  assert.ok(replay.events.every((e, i) => i === 0 || e.timeMs >= replay.events[i - 1].timeMs));
  assert.equal(replay.events.filter(e => e.type === 'finish').length, 6);
  assert.equal(replay.events.filter(e => e.type === 'leadChange').length, leadEvents);
  assert.equal(replay.leadChanges.length, leadEvents, '틱에서 찾은 역전 수가 엔진 통지와 같다');
  for (const e of replay.events) {
    assert.ok(e.timeMs >= 0 && e.timeMs <= replay.durationMs + 1e-6);
    assert.equal(typeof e.name, 'string');
    assert.ok(e.name.endsWith('모둠'));
  }
  // 마지막 장면은 엔진의 최종 순위와 같다
  const end = replay.sampleAt(replay.durationMs);
  assert.deepEqual(end.racers.slice().sort((a, b) => a.finishRank - b.finishRank).map(r => r.idx), final.map(r => r.idx));
  assert.ok(end.racers.every(r => r.done && r.progress === 1));
});

test('리플레이: sampleAt 은 엔진 스냅샷과 같은 모양을 돌려준다', () => {
  const core = bootWithEngine();
  const { replay, ticks } = recordRace(core);
  const s = replay.sampleAt(replay.durationMs / 2);
  assert.equal(s.replay, true);
  assert.deepEqual(Object.keys(ticks[0].racers[0]).sort(), Object.keys(plain(s.racers[0])).sort(), '주자 필드가 엔진과 같다');
  for (const key of ['elapsedMs', 'overallProgress', 'photoFinishActive', 'finalLapActive', 'leader', 'racers'])
    assert.ok(key in s, key);
  assert.deepEqual(s.racers.map(r => r.idx), [0, 1, 2, 3, 4, 5], '레인 순서 유지');
  assert.deepEqual(s.racers.map(r => r.liveRank).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6], '순위는 1~N 이 한 번씩');
  assert.equal(s.leader.liveRank, 1);
  assert.equal(s.overallProgress, Math.max(...s.racers.map(r => r.progress)));
  // 디렉터에 그대로 넣어 다시보기 중계와 카메라 큐를 만들 수 있다
  const d = core.director.createDirector();
  const cue = d.analyzeFrame(s);
  assert.ok(core.director.CAMERA_CUES.includes(cue.recommendedCamera));
});

test('리플레이: 기록된 시각에서는 원래 위치를 그대로 재현한다', () => {
  const core = bootWithEngine();
  // 간격 0 으로 모든 틱을 키프레임으로 남기면 원본과 완전히 같아야 한다
  const exact = recordRace(core, { recorder: core.director.createReplayRecorder({ minIntervalMs: 0 }) });
  assert.equal(exact.replay.frames.length, exact.ticks.length);
  for (const tick of exact.ticks.filter((_, i) => i % 7 === 0)) {
    const s = exact.replay.sampleAt(tick.elapsedMs);
    tick.racers.forEach((r, i) => {
      assert.equal(s.racers[i].progress, r.progress);
      assert.equal(s.racers[i].done, r.done);
      assert.equal(s.racers[i].finishRank, r.finishRank);
      assert.equal(s.racers[i].activeEffect, r.activeEffect);
    });
    assert.equal(s.photoFinishActive, tick.photoFinishActive);
  }
  // 기본 설정(30ms 간격으로 솎아 냄)에서도 원본 틱과의 위치 오차는 아주 작다
  const thinned = recordRace(core);
  assert.ok(thinned.replay.frames.length < thinned.ticks.length * 0.7, '키프레임을 솎아 내야 한다');
  let worst = 0;
  for (const tick of thinned.ticks) {
    const s = thinned.replay.sampleAt(tick.elapsedMs);
    tick.racers.forEach((r, i) => { worst = Math.max(worst, Math.abs(s.racers[i].progress - r.progress)); });
  }
  assert.ok(worst < 0.004, '최대 위치 오차 ' + worst);
});

test('리플레이: 두 키프레임 사이는 선형 보간한다', () => {
  const rec = bootDirector().createReplayRecorder({ minIntervalMs: 0 });
  rec.recordTick(snap(0, [0, 0, 0, 0]));
  rec.recordTick(snap(1000, [0.2, 0.1, 0.4, 0]));
  rec.recordTick(snap(2000, [0.6, 0.5, 0.5, 0.1], { effects: { 1: 'boost' } }));
  const replay = rec.finalize();
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + ' ≠ ' + b);
  const quarter = replay.sampleAt(250);
  [0.05, 0.025, 0.1, 0].forEach((p, i) => near(quarter.racers[i].progress, p));
  assert.equal(quarter.elapsedMs, 250);
  const mid = replay.sampleAt(1500);
  [0.4, 0.3, 0.45, 0.05].forEach((p, i) => near(mid.racers[i].progress, p));
  // 순위는 보간된 위치로 다시 매긴다: 1500ms 에는 2번 레인(0.45)이 선두
  assert.deepEqual(mid.racers.map(r => r.liveRank), [2, 3, 1, 4]);
  assert.equal(mid.leader.idx, 2);
  // 이펙트 같은 상태 값은 앞 키프레임 것을 유지하다가 다음 키프레임에서 바뀐다
  assert.equal(replay.sampleAt(1999).racers[1].activeEffect, null);
  assert.equal(replay.sampleAt(2000).racers[1].activeEffect, 'boost');
});

test('리플레이: 0.5배속 120fps 로 재생해도 끊김 없이 부드럽다', () => {
  const core = bootWithEngine();
  for (const hz of [60, 120]) {
    const { replay } = recordRace(core, { hz });
    const dt = 1000 / 120 * 0.5;                 // 화면 한 프레임마다 다시보기 시각은 약 4.17ms 전진
    let prev = replay.sampleAt(0), biggest = 0, frozen = 0, moving = 0;
    for (let t = dt; t <= replay.durationMs; t += dt) {
      const s = replay.sampleAt(t);
      s.racers.forEach((r, i) => {
        const step = r.progress - prev.racers[i].progress;
        assert.ok(step >= -1e-12, '뒤로 가면 안 된다: ' + step);
        biggest = Math.max(biggest, step);
        // 달리는 중인 주자가 화면 프레임 사이에 멈춰 있으면(계단 현상) 센다
        if (!r.done && r.progress > 0.1 && r.progress < 0.85 && !r.activeEffect) { moving++; if (step === 0) frozen++; }
      });
      prev = s;
    }
    assert.ok(biggest < 0.004, hz + 'Hz 기록: 한 프레임 최대 이동 ' + biggest);
    assert.ok(frozen / moving < 0.2, hz + 'Hz 기록: 멈춘 프레임 비율 ' + (frozen / moving).toFixed(3));
  }
});

test('리플레이: 범위를 벗어난 시각은 처음과 끝으로 맞춘다', () => {
  const core = bootWithEngine();
  const { replay } = recordRace(core, { teams: 3, durationMode: 'fast' });
  const first = replay.sampleAt(0), last = replay.sampleAt(replay.durationMs);
  assert.deepEqual(plain(replay.sampleAt(-500).racers), plain(first.racers));
  assert.deepEqual(plain(replay.sampleAt(replay.durationMs + 9999).racers), plain(last.racers));
  assert.equal(replay.sampleAt(replay.durationMs + 9999).elapsedMs, replay.durationMs);
  assert.deepEqual(plain(replay.sampleAt(NaN).racers), plain(first.racers));
  assert.deepEqual(plain(replay.sampleAt('abc').racers), plain(first.racers));
  // 아무 시각이나 찍어도(탐색) 앞뒤 순서와 무관하게 같은 결과가 나온다
  const times = [replay.durationMs * 0.9, 10, replay.durationMs * 0.33, replay.durationMs * 0.9];
  const shots = times.map(t => plain(replay.sampleAt(t)));
  assert.deepEqual(shots[0], shots[3]);
  assert.ok(shots[2].overallProgress > shots[1].overallProgress && shots[0].overallProgress > shots[2].overallProgress);
});

test('리플레이: 골인 순간은 솎아 내지 않고 정확히 남긴다', () => {
  const core = bootWithEngine();
  const { replay, ticks } = recordRace(core, { recorder: core.director.createReplayRecorder({ minIntervalMs: 250 }) });
  assert.ok(replay.frames.length < ticks.length / 4);
  for (let lane = 0; lane < 6; lane++) {
    const finishedAt = ticks.find(t => t.racers[lane].done).elapsedMs;
    assert.equal(replay.sampleAt(finishedAt).racers[lane].done, true);
    assert.equal(replay.sampleAt(finishedAt - 0.001).racers[lane].done, false, '골인 직전에는 아직 달리는 중');
    assert.ok(replay.sampleAt(finishedAt - 0.001).racers[lane].progress > 0.97, '골인 직전 위치가 결승선 바로 앞');
  }
  assert.equal(replay.durationMs, ticks.at(-1).elapsedMs, '마지막 틱은 간격과 무관하게 남는다');
});

test('리플레이: 하이라이트는 가장 결승선 가까이서 일어난 역전이다', () => {
  const rec = bootDirector().createReplayRecorder({ minIntervalMs: 0 });
  rec.recordTick(snap(0, [0, 0, 0, 0]));
  rec.recordTick(snap(1000, [0.20, 0.15, 0.1, 0.1]));
  rec.recordTick(snap(2000, [0.30, 0.35, 0.1, 0.1]));     // 이른 역전 (35%)
  rec.recordTick(snap(4000, [0.60, 0.55, 0.1, 0.1]));     // 재역전 (60%)
  rec.recordTick(snap(5000, [0.70, 0.74, 0.1, 0.1]));     // 가장 늦은 역전 (74%)
  rec.recordTick(snap(7000, [0.99, 1, 0.5, 0.5], { finish: [null, 1] }));
  rec.recordTick(snap(7500, [1, 1, 0.6, 0.6], { finish: [2, 1] }));
  const replay = rec.finalize();
  assert.equal(replay.leadChanges.length, 3);
  assert.equal(replay.highlight.kind, 'leadChange');
  assert.equal(replay.highlightMs, 5000);
  assert.equal(replay.highlight.idx, 1);
  assert.equal(replay.highlight.fromIdx, 0);
  assert.equal(replay.highlightStartMs, 3800);
});

test('리플레이: 중반 이후 역전이 없으면 82% 막판 승부처가 하이라이트다', () => {
  const core = bootDirector();
  const rec = core.createReplayRecorder({ minIntervalMs: 0 });
  rec.recordTick(snap(0, [0, 0, 0, 0]));
  rec.recordTick(snap(1000, [0.10, 0.15, 0.1, 0.1]));
  rec.recordTick(snap(1500, [0.25, 0.20, 0.1, 0.1]));     // 초반 역전(25%)은 하이라이트로 치지 않는다
  rec.recordTick(snap(4000, [0.72, 0.5, 0.3, 0.2]));
  rec.recordTick(snap(5000, [0.92, 0.6, 0.4, 0.3]));      // 4000~5000 사이에 82% 통과
  rec.recordTick(snap(6000, [1, 0.8, 0.5, 0.4], { finish: [1] }));
  const replay = rec.finalize();
  assert.equal(replay.highlight.kind, 'finalSprint');
  assert.ok(Math.abs(replay.highlightMs - 4500) < 1e-9, '82% 를 넘는 순간을 보간해서 찾는다: ' + replay.highlightMs);
  assert.equal(replay.highlight.idx, 0);
  assert.ok(Math.abs(replay.sampleAt(replay.highlightMs).overallProgress - 0.82) < 1e-9);
  // 실제 경주에서도 하이라이트는 항상 경주 시간 안에 있다
  const full = bootWithEngine();
  for (let i = 0; i < 10; i++) {
    const { replay: r } = recordRace(full, { durationMode: i % 2 ? 'fast' : 'drama' });
    assert.ok(r.highlightMs > 0 && r.highlightMs < r.durationMs);
    assert.ok(r.highlightStartMs >= 0 && r.highlightStartMs <= r.highlightMs);
    assert.ok(['leadChange', 'finalSprint'].includes(r.highlight.kind));
    assert.ok(r.sampleAt(r.highlightMs).overallProgress >= 0.45);
  }
});

test('리플레이: 빈 기록·잘못된 입력·마감 후 호출을 안전하게 다룬다', () => {
  const core = bootDirector();
  const empty = core.createReplayRecorder().finalize();
  assert.equal(empty.durationMs, 0);
  assert.deepEqual(plain(empty.frames), []);
  assert.deepEqual(plain(empty.events), []);
  assert.equal(empty.highlightMs, 0);
  assert.equal(empty.sampleAt(100), null);

  const rec = core.createReplayRecorder({ minIntervalMs: 0 });
  for (const bad of [null, undefined, {}, { racers: [] }]) assert.equal(rec.recordTick(bad), false);
  assert.equal(rec.recordEvent(null), false);
  assert.equal(rec.recordTick(snap(100, [0.1, 0, 0, 0])), true);
  assert.equal(rec.recordTick(snap(100, [0.5, 0, 0, 0])), false, '같은 시각의 틱은 버린다');
  assert.equal(rec.recordTick(snap(50, [0.5, 0, 0, 0])), false, '시간이 거꾸로 간 틱은 버린다');
  rec.recordEvent({ type: 'boost', idx: 2 });                 // 시각이 없으면 가장 최근 틱의 시각
  rec.recordEvent({ type: 'slip', idx: 9, elapsedMs: 40 });   // 없는 레인이어도 죽지 않는다
  const replay = rec.finalize();
  assert.equal(replay.frames.length, 1);
  assert.deepEqual(plain(replay.events).map(e => [e.type, e.timeMs, e.name]), [['slip', 40, ''], ['boost', 100, '번개']]);
  assert.equal(rec.recordTick(snap(200, [0.2, 0, 0, 0])), false, '마감 뒤에는 기록하지 않는다');
  assert.equal(rec.finalize(), replay, '다시 마감해도 같은 결과');
  // 돌려받은 프레임 배열을 고쳐도 재생 결과는 변하지 않는다
  replay.frames[0].progress[0] = 0.9;
  assert.equal(replay.sampleAt(100).racers[0].progress, 0.1);
  // reset 하면 새 경주를 처음부터 기록한다
  rec.reset();
  assert.equal(rec.getFrameCount(), 0);
  assert.equal(rec.recordTick(snap(0, [0, 0, 0, 0])), true);
});
