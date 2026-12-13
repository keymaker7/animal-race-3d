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
  for (const fn of ['analyzeFrame', 'reset', 'createDirector', 'createPresenterTimer', 'filterRemainingTeams'])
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
  assert.match(result.commentary, /1등은 토끼/);
  assert.match(result.commentary, /토끼가 첫 번째로 발표/);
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
