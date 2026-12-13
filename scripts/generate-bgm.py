#!/usr/bin/env python3
"""
동물 달리기 3D PRO — 오리지널 배경음악 생성기
「달려라 우리 반! 운동회 테마송」 (154 BPM, D장조, 20마디 무한 루프)

하는 일
  1) numpy 로 악기를 직접 합성해 곡을 만든다 (샘플·외부 음원 없음, 전부 이 파일의 수식).
  2) 소프트 리미터로 마스터링한 뒤 ffmpeg(libmp3lame)로 96kbps 스테레오 MP3 를 만든다.
       → src/assets/animal-race-theme.mp3
  3) MP3 를 base64 data URI 로 감싼 스크립트를 만든다 (file:// · GAS 단일 파일에서도 재생).
       → src/bgm-track.js  (window.AnimalRaceCore.BGM_TRACK_DATA_URI / BGM_TRACK_META)
  4) 만든 MP3 를 다시 디코딩해서 길이·음량·루프 이음매를 검사하고 결과를 출력한다.

곡 구성 (16분음표 320칸 = 20마디)
  인트로 4마디 : 브라스 3화음 팡파레 + 팀파니풍 탐 + 스네어 롤 크레셴도
  A파트 8마디  : 디튠 슈퍼쏘우·브라스 주선율, 마림바(왼쪽)·글로켄슈필(오른쪽) 대선율
  B파트 8마디  : 후렴. 엇박 코드 스탭, 옥타브 점핑 베이스, 4비트 킥 + 스네어·박수, 16비트 하이햇
  필인         : 인트로 끝, A 끝, B 끝(= 8마디마다)에 드럼 롤

무한 루프 원리
  모든 소리를 길이 N 의 원형 버퍼에 더한다. 곡 끝을 넘는 꼬리음과 잔향은 곡 처음으로
  넘어가 쌓이므로, 파일 끝 샘플 다음에 첫 샘플이 와도 파형이 그대로 이어진다.

사용법:  python3 scripts/generate-bgm.py          (numpy 와 ffmpeg 필요)
"""

import base64
import json
import math
import os
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MP3_PATH = ROOT / "src" / "assets" / "animal-race-theme.mp3"
JS_PATH = ROOT / "src" / "bgm-track.js"

TITLE = "달려라 우리 반! 운동회 테마송"
SR = 44100
BPM = 154
BARS = 20
STEP = round(SR * 60 / BPM / 4)      # 16분음표 한 칸의 샘플 수 (정수로 맞춰 박자가 밀리지 않게)
BAR = STEP * 16
N = BAR * BARS                        # 루프 전체 샘플 수
TRANSPOSE = 2                         # 악보는 C장조로 적고 2반음 올려 D장조로 연주
BITRATE_KBPS = 96
rng = np.random.default_rng(154)      # 같은 곡이 항상 똑같이 나오도록 난수 고정

# ───────────────────────── 기본 도구 ─────────────────────────

NOTE_BASE = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def midi(name):
    """'G5', 'F#4' → MIDI 번호 (C4 = 60)."""
    pitch = NOTE_BASE[name[0]]
    rest = name[1:]
    if rest[0] == "#":
        pitch, rest = pitch + 1, rest[1:]
    return pitch + 12 * (int(rest) + 1)


def hz(m):
    return 440.0 * 2 ** ((m + TRANSPOSE - 69) / 12)


def parse(line):
    """'G5:2 E5:2 r:4' → [(midi 또는 None, 칸 수), ...]"""
    out = []
    for token in line.split():
        name, steps = token.split(":")
        out.append((None if name == "r" else midi(name), int(steps)))
    return out


def new_bus():
    return np.zeros((2, N))


def place(bus, start, sig, pan=0.0, gain=1.0):
    """원형 버퍼에 소리를 더한다. sig 는 모노(1차원) 또는 스테레오(2×n)."""
    if sig.ndim == 1:
        angle = (pan + 1) * math.pi / 4          # 등전력 패닝
        sig = np.stack([sig * math.cos(angle), sig * math.sin(angle)])
    sig = sig * gain
    start %= N
    offset, total = 0, sig.shape[1]
    while offset < total:
        chunk = min(total - offset, N - start)
        bus[:, start:start + chunk] += sig[:, offset:offset + chunk]
        offset += chunk
        start = 0


def adsr(hold, attack, decay, sustain, release):
    """hold 초 동안 누르고 release 초 동안 사라지는 음량 곡선."""
    n_hold, n_rel = max(1, int(hold * SR)), int(release * SR)
    t = np.arange(n_hold) / SR
    env = np.where(t < attack, t / max(attack, 1e-6),
                   sustain + (1 - sustain) * np.exp(-(t - attack) / max(decay, 1e-6)))
    tail = env[-1] * np.exp(-np.arange(n_rel) / (n_rel / 5.0))
    return np.concatenate([env, tail])


def saw(freq, n, phase=0.0):
    """폴리블렙 톱니파: 꺾이는 지점을 다듬어 고음에서 거친 잡음(에일리어싱)을 줄인다."""
    dt = freq / SR
    ph = (phase + dt * np.arange(n)) % 1.0
    y = 2 * ph - 1
    low = ph < dt
    x = ph[low] / dt
    y[low] -= x + x - x * x - 1
    high = ph > 1 - dt
    x = (ph[high] - 1) / dt
    y[high] -= x * x + x + x + 1
    return y


def spectral_filter(sig, low=None, high=None, order=4):
    """주파수 영역 버터워스 필터. 위상이 틀어지지 않고, 원형이라 루프 이음매를 해치지 않는다."""
    spec = np.fft.rfft(sig, axis=-1)
    f = np.fft.rfftfreq(sig.shape[-1], 1 / SR)
    f[0] = 1e-9
    gain = np.ones_like(f)
    if low:
        gain /= np.sqrt(1 + (low / f) ** (2 * order))
    if high:
        gain /= np.sqrt(1 + (f / high) ** (2 * order))
    return np.fft.irfft(spec * gain, n=sig.shape[-1], axis=-1)


def noise(seconds):
    return rng.standard_normal(int(seconds * SR))


# ───────────────────────── 악기 ─────────────────────────

def supersaw(m, steps, vel=1.0):
    """살짝씩 어긋난 톱니파 7개를 좌우로 펼친 리드. 카트 레이싱풍의 두껍고 밝은 소리."""
    hold = steps * STEP / SR * 0.92
    env = adsr(hold, 0.006, 0.12, 0.78, 0.07) * vel
    n = len(env)
    out = np.zeros((2, n))
    cents = [-19, -12, -5, 0, 6, 12, 18]
    for i, c in enumerate(cents):
        voice = saw(hz(m) * 2 ** (c / 1200), n, rng.random())
        pan = (i / (len(cents) - 1)) * 1.4 - 0.7
        angle = (pan + 1) * math.pi / 4
        weight = 1.0 if c == 0 else 0.7
        out[0] += voice * math.cos(angle) * weight
        out[1] += voice * math.sin(angle) * weight
    return out * env / 3.2


def brass(m, steps, vel=1.0):
    """배음 합성 브라스. 세게 불수록 높은 배음이 따라 올라와 '빰!' 하는 금관 느낌이 난다."""
    hold = steps * STEP / SR * 0.9
    env = adsr(hold, 0.028, 0.09, 0.8, 0.08)
    n = len(env)
    t = np.arange(n) / SR
    freq = hz(m)
    vibrato = 1 + 0.0045 * np.sin(2 * math.pi * 5.6 * t) * np.clip((t - 0.16) / 0.2, 0, 1)
    phase = 2 * math.pi * np.cumsum(freq * vibrato) / SR
    y = np.zeros(n)
    for k in range(1, min(18, int(15000 / freq)) + 1):
        y += np.sin(k * phase) / k ** 0.85 * env ** (1 + 0.42 * (k - 1) ** 0.8)
    return y * vel / 2.6


def marimba(m, vel=1.0):
    freq = hz(m)
    t = np.arange(int(0.55 * SR)) / SR
    y = (np.sin(2 * math.pi * freq * t) * np.exp(-t / 0.17)
         + 0.38 * np.sin(2 * math.pi * freq * 4.0 * t) * np.exp(-t / 0.045)
         + 0.14 * np.sin(2 * math.pi * freq * 9.2 * t) * np.exp(-t / 0.016))
    return y * np.minimum(1, t / 0.002) * vel


def glockenspiel(m, vel=1.0):
    freq = hz(m)
    t = np.arange(int(1.1 * SR)) / SR
    y = (np.sin(2 * math.pi * freq * t) * np.exp(-t / 0.42)
         + 0.42 * np.sin(2 * math.pi * freq * 2.756 * t) * np.exp(-t / 0.2)
         + 0.2 * np.sin(2 * math.pi * freq * 5.404 * t) * np.exp(-t / 0.09))
    return y * np.minimum(1, t / 0.001) * vel


def bass_note(m, steps, vel=1.0):
    hold = steps * STEP / SR * 0.86
    env = adsr(hold, 0.004, 0.16, 0.6, 0.04) * vel
    n = len(env)
    t = np.arange(n) / SR
    freq = hz(m)
    buzz = saw(freq, n) + 0.5 * (saw(freq, n) - saw(freq, n, 0.5))   # 톱니 + 사각 성분
    sub = np.sin(2 * math.pi * freq * t)
    return (0.6 * buzz + 0.55 * sub) * env


def pad_stab(notes, steps, vel=1.0):
    """짧게 끊어 치는 화음. 음마다 톱니 3개를 좌우로 벌린다."""
    hold = steps * STEP / SR * 0.62
    env = adsr(hold, 0.004, 0.08, 0.7, 0.05) * vel
    n = len(env)
    out = np.zeros((2, n))
    for j, m in enumerate(notes):
        for c, pan in ((-9, -0.8), (0, 0.0), (9, 0.8)):
            voice = saw(hz(m) * 2 ** (c / 1200), n, rng.random())
            angle = (pan * (1 if j % 2 == 0 else -1) + 1) * math.pi / 4
            out[0] += voice * math.cos(angle)
            out[1] += voice * math.sin(angle)
    return out * env / (3.0 * len(notes))


def make_kick():
    t = np.arange(int(0.3 * SR)) / SR
    freq = 47 + 125 * np.exp(-t / 0.032)
    body = np.sin(2 * math.pi * np.cumsum(freq) / SR) * np.exp(-t / 0.115)
    click = spectral_filter(noise(0.3), 1500, 7000) * np.exp(-t / 0.004) * 0.5 * np.minimum(1, t / 0.0005)
    return np.tanh((body + click) * 1.7)


def make_snare():
    t = np.arange(int(0.26 * SR)) / SR
    tone = (np.sin(2 * math.pi * 196 * t) + 0.6 * np.sin(2 * math.pi * 331 * t)) * np.exp(-t / 0.055)
    wires = spectral_filter(noise(0.26), 1400, 10500, 2) * np.exp(-t / 0.08)
    return np.tanh((0.55 * tone + 1.0 * wires) * 1.3)


def make_clap():
    t = np.arange(int(0.3 * SR)) / SR
    env = np.zeros_like(t)
    for delay in (0.0, 0.011, 0.023):               # 여러 사람이 살짝 어긋나게 치는 손뼉
        env += (t >= delay) * np.exp(-np.maximum(t - delay, 0) / 0.006)
    env += 0.75 * (t >= 0.032) * np.exp(-np.maximum(t - 0.032, 0) / 0.085)
    return spectral_filter(noise(0.3), 850, 3800, 2) * env


def make_hat(decay):
    t = np.arange(int(decay * 6 * SR)) / SR
    return spectral_filter(noise(decay * 6), 7200, None, 3) * np.exp(-t / decay)


def make_tom(base):
    t = np.arange(int(0.34 * SR)) / SR
    freq = base * (1 + 0.55 * np.exp(-t / 0.03))
    y = np.sin(2 * math.pi * np.cumsum(freq) / SR) * np.exp(-t / 0.15)
    return y + 0.12 * spectral_filter(noise(0.34), 900, 5000) * np.exp(-t / 0.012)


def make_crash():
    t = np.arange(int(1.9 * SR)) / SR
    left = spectral_filter(noise(1.9), 3600, None, 2)
    right = spectral_filter(noise(1.9), 3600, None, 2)
    return np.stack([left, right]) * np.exp(-t / 0.55) * np.minimum(1, t / 0.002)


def make_riser(steps):
    """점점 커지며 밝아지는 바람 소리. 다음 구간으로 넘어가는 기대감을 만든다."""
    n = steps * STEP
    grow = np.linspace(0, 1, n)
    dark = spectral_filter(rng.standard_normal(n), 500, 2500, 2)
    bright = spectral_filter(rng.standard_normal(n), 2500, 11000, 2)
    return (dark * (1 - grow) + bright * grow) * grow ** 2.2


# ───────────────────────── 악보 (C장조 표기) ─────────────────────────

CHORD = {"C": (0, 4, 7), "F": (5, 9, 0), "G": (7, 11, 2), "Am": (9, 0, 4), "Dm": (2, 5, 9), "Em": (4, 7, 11)}
BASS_ROOT = {"C": 36, "Dm": 38, "Em": 40, "F": 41, "G": 43, "Am": 45}

# 마디마다 [(화음, 칸 수), ...]
INTRO = [[("C", 16)], [("F", 16)], [("Dm", 16)], [("G", 16)]]
PART_A = [[("C", 16)], [("G", 16)], [("Am", 16)], [("F", 16)],
          [("C", 16)], [("G", 16)], [("F", 8), ("G", 8)], [("C", 16)]]
PART_B = [[("F", 16)], [("G", 16)], [("Em", 16)], [("Am", 16)],
          [("F", 16)], [("G", 16)], [("C", 16)], [("G", 16)]]
HARMONY = INTRO + PART_A + PART_B
A0, B0 = 4, 12                        # A파트, B파트가 시작하는 마디 번호

FANFARE = [
    "E5:3 E5:1 E5:2 G5:2 C6:8",
    "F5:3 F5:1 F5:2 A5:2 C6:4 A5:4",
    "D6:4 C6:2 A5:2 F5:4 A5:4",
    "D6:3 D6:1 D6:2 B5:2 D6:6 r:2",
]
MELODY_A = [
    "G5:2 E5:2 C5:2 E5:2 G5:3 A5:1 G5:4",
    "D5:2 B4:2 D5:2 G5:2 F5:3 E5:1 D5:4",
    "E5:2 C5:2 A4:2 C5:2 E5:3 F5:1 E5:4",
    "F5:2 A5:2 C6:4 A5:2 G5:2 F5:2 G5:2",
    "G5:2 E5:2 C5:2 E5:2 G5:3 A5:1 G5:2 C6:2",
    "B5:3 A5:1 G5:2 D5:2 G5:4 r:2 G5:2",
    "A5:2 A5:1 A5:1 C6:2 A5:2 B5:2 B5:1 B5:1 D6:2 B5:2",
    "C6:6 G5:2 E5:2 G5:2 C6:4",
]
MELODY_B = [
    "A5:3 A5:3 C6:2 C6:3 A5:3 F5:2",
    "B5:3 B5:3 D6:2 D6:4 B5:2 G5:2",
    "G5:3 G5:3 B5:2 E6:4 D6:2 B5:2",
    "C6:3 B5:3 A5:2 A5:6 r:2",
    "A5:3 A5:3 C6:2 F6:3 E6:3 C6:2",
    "D6:3 D6:3 B5:2 G5:2 A5:2 B5:2 D6:2",
    "E6:4 C6:2 G5:2 E6:3 D6:3 C6:2",
    "D6:8 r:2 G5:2 A5:2 B5:2",      # 마지막 세 음이 다시 팡파레로 이끄는 못갖춘마디
]
for lines in (FANFARE, MELODY_A, MELODY_B):
    for line in lines:
        assert sum(steps for _, steps in parse(line)) == 16, "한 마디는 16칸이어야 한다: " + line


def chord_at(bar, step):
    for name, steps in HARMONY[bar]:
        if step < steps:
            return name
        step -= steps
    raise ValueError("마디 길이 오류")


def voicing(name, low=60):
    """화음 구성음을 low 부터 한 옥타브 안에 모아 낮은 음부터 돌려준다."""
    return sorted(low + (pc - low) % 12 for pc in CHORD[name])


def tones_below(top, name, count=2):
    """맨 윗음 아래에 화음 구성음을 쌓아 3화음 팡파레를 만든다."""
    out, m = [], top - 1
    while len(out) < count:
        if m % 12 in CHORD[name]:
            out.append(m)
        m -= 1
    return out


def at(bar, step):
    return bar * BAR + step * STEP


# ───────────────────────── 편곡 ─────────────────────────

def compose():
    bus = {k: new_bus() for k in
           ("lead", "brass", "marimba", "glock", "pad", "bass", "kick", "snare", "clap", "hat", "tom", "crash", "fx")}
    kick_hits = []

    kick, snare, clap = make_kick(), make_snare(), make_clap()
    hat, open_hat, crash = make_hat(0.02), make_hat(0.085), make_crash()
    toms = [make_tom(f) for f in (196, 147, 110, 82)]       # 높은 탐 → 낮은 탐

    def hit_kick(bar, step, vel=1.0):
        place(bus["kick"], at(bar, step), kick, 0, vel)
        kick_hits.append(at(bar, step))

    def hit_snare(bar, step, vel=1.0, sub=0):
        place(bus["snare"], at(bar, step) + sub, snare, 0.06, vel)

    def roll(bar, first, last, vel_from, vel_to, double_from=None):
        """스네어 롤. double_from 칸부터는 32분음표로 쪼개서 몰아친다."""
        for step in range(first, last + 1):
            vel = vel_from + (vel_to - vel_from) * (step - first) / max(1, last - first)
            accent = 1.0 if step % 4 == 0 else 0.8
            hit_snare(bar, step, vel * accent)
            if double_from is not None and step >= double_from:
                hit_snare(bar, step, vel * 0.7, STEP // 2)

    # ── 인트로: 브라스 팡파레 ──
    for bar, line in enumerate(FANFARE):
        step = 0
        for m, steps in parse(line):
            if m is not None:
                name = chord_at(bar, step)
                place(bus["brass"], at(bar, step), brass(m, steps, 1.0), 0.0, 0.5)
                for j, lower in enumerate(tones_below(m, name)):
                    place(bus["brass"], at(bar, step), brass(lower, steps, 0.9), (-0.45, 0.45)[j], 0.42)
                place(bus["brass"], at(bar, step), brass(m - 12, steps, 0.9), 0.0, 0.3)
                place(bus["lead"], at(bar, step), supersaw(m, steps, 0.55), gain=0.5)
                place(bus["glock"], at(bar, step), glockenspiel(m + 12, 0.5), 0.5, 0.6)
                # 팡파레 리듬을 팀파니처럼 따라 치는 낮은 탐
                place(bus["tom"], at(bar, step), toms[3 if bar % 2 == 0 else 2], -0.1, 0.5 if steps < 4 else 0.75)
            step += steps
        root = BASS_ROOT[HARMONY[bar][0][0]]
        for s, steps in ((0, 6), (6, 2), (8, 8)):
            place(bus["bass"], at(bar, s), bass_note(root, steps, 0.9))
    place(bus["crash"], at(0, 0), crash, gain=1.0)
    place(bus["crash"], at(2, 0), crash, gain=0.55)
    for bar in (0, 1):
        for s in (0, 8):
            hit_kick(bar, s)
        for s in (4, 12):
            place(bus["clap"], at(bar, s), clap, -0.05, 0.7)
    for s in (0, 4, 8, 12):
        hit_kick(2, s)
        hit_kick(3, s)
    roll(2, 0, 15, 0.16, 0.5)
    roll(3, 0, 15, 0.5, 1.0, double_from=8)
    for i, s in enumerate((12, 13, 14, 15)):
        place(bus["tom"], at(3, s), toms[i], (-0.5, -0.2, 0.2, 0.5)[i], 0.85)
    place(bus["fx"], at(2, 0), make_riser(32), 0, 0.55)

    # ── A·B 공통: 주선율 ──
    for part, lines, first_bar in (("A", MELODY_A, A0), ("B", MELODY_B, B0)):
        for i, line in enumerate(lines):
            bar, step = first_bar + i, 0
            for m, steps in parse(line):
                if m is not None:
                    place(bus["lead"], at(bar, step), supersaw(m, steps, 1.0), gain=1.0)
                    if part == "A":
                        # A파트는 한 옥타브 아래 브라스가 받쳐 든든하게
                        place(bus["brass"], at(bar, step), brass(m - 12, steps, 0.85), -0.12, 0.42)
                    else:
                        # 후렴은 같은 높이 브라스 + 한 옥타브 위 글로켄슈필로 반짝이게
                        place(bus["brass"], at(bar, step), brass(m, steps, 1.0), 0.12, 0.4)
                        place(bus["glock"], at(bar, step), glockenspiel(m + 12, 0.8), 0.55, 0.8)
                step += steps

    # ── A·B 공통: 마림바 분산화음 (왼쪽) ──
    for bar in range(A0, BARS):
        for eighth in range(8):
            step = eighth * 2
            v = voicing(chord_at(bar, step), 60)
            m = [v[0], v[2], v[1], v[2], v[0] + 12, v[2], v[1], v[2]][eighth]
            accent = 1.0 if eighth % 2 else 0.72          # 엇박을 세게 쳐서 들썩이게
            place(bus["marimba"], at(bar, step), marimba(m, accent), -0.58, 1.0)
            if bar >= B0 and eighth % 2:
                place(bus["marimba"], at(bar, step + 1), marimba(m + 12, 0.45), -0.4, 1.0)

    # ── A파트: 글로켄슈필 대답 가락 (오른쪽) ──
    for i in range(8):
        bar = A0 + i
        v = voicing(chord_at(bar, 12), 84)
        if i == 6:                                         # F→G 로 바뀌는 마디는 화음을 따라 두 번
            for s, name in ((4, "F"), (12, "G")):
                w = voicing(name, 84)
                for j in range(3):
                    place(bus["glock"], at(bar, s + j), glockenspiel(w[j], 0.8), 0.6, 1.0)
            continue
        run = [v[0], v[1], v[2], v[0] + 12] if i % 2 == 0 else [v[0] + 12, v[2], v[1], v[0]]
        for j, m in enumerate(run):
            place(bus["glock"], at(bar, 12 + j), glockenspiel(m, 0.7 + 0.1 * j), 0.6, 1.0)
        if i % 2:
            place(bus["glock"], at(bar, 6), glockenspiel(v[2], 0.6), 0.6, 1.0)

    # ── 베이스 ──
    for bar in range(A0, B0):
        if len(HARMONY[bar]) == 2:
            for k, (name, _) in enumerate(HARMONY[bar]):
                root = BASS_ROOT[name]
                for j in range(4):
                    place(bus["bass"], at(bar, k * 8 + j * 2), bass_note(root + 12 * (j % 2), 2, 0.95))
            continue
        root = BASS_ROOT[HARMONY[bar][0][0]]
        pattern = [(0, 0, 2), (3, 0, 1), (4, 12, 2), (6, 0, 2), (8, 0, 2), (11, 0, 1), (12, 7, 2), (14, 12, 2)]
        for s, up, steps in pattern:
            place(bus["bass"], at(bar, s), bass_note(root + up, steps, 1.0 if s % 8 == 0 else 0.85))
    for bar in range(B0, BARS):                            # 후렴: 8분음표 옥타브 점핑
        root = BASS_ROOT[HARMONY[bar][0][0]]
        for j in range(8):
            up = 12 * (j % 2)
            if j == 7:
                up = 7                                     # 마디 끝은 5도로 다음 화음에 연결
            place(bus["bass"], at(bar, j * 2), bass_note(root + up, 2, 1.0 if j % 2 == 0 else 0.88))

    # ── 코드 스탭 ──
    for bar in range(A0, B0):                              # A파트: 2·4박 뒤쪽을 가볍게 찍는다
        for s in (6, 14):
            place(bus["pad"], at(bar, s), pad_stab(voicing(chord_at(bar, s), 60), 2, 0.8), gain=0.75)
    for bar in range(B0, BARS):                            # 후렴: 엇박마다 치는 스카풍 스탭
        for s in (2, 6, 10, 14):
            v = voicing(chord_at(bar, s), 62)
            place(bus["pad"], at(bar, s), pad_stab(v + [v[0] + 12], 2, 1.0 if s in (6, 14) else 0.85), gain=1.0)
        place(bus["pad"], at(bar, 0), pad_stab(voicing(chord_at(bar, 0), 50), 3, 0.7), gain=0.7)

    # ── 드럼 ──
    for bar in range(A0, BARS):
        chorus = bar >= B0
        last_of_section = bar in (B0 - 1, BARS - 1)
        fill_from = 8 if last_of_section else 16           # 필인이 시작되는 칸
        if chorus:
            kicks = [0, 4, 8, 12] + ([14] if bar % 2 else [])
        else:
            kicks = [0, 6, 8] + ([14] if bar % 2 else [11])
        for s in kicks:
            if s < fill_from or s in (8, 12):
                hit_kick(bar, s, 1.0 if s % 4 == 0 else 0.82)
        for s in (4, 12):
            if s < fill_from:
                hit_snare(bar, s, 1.0)
                if chorus:
                    place(bus["clap"], at(bar, s), clap, -0.08, 1.0)
        if not chorus and bar % 2 and fill_from == 16:
            hit_snare(bar, 15, 0.32)                       # 다음 마디로 미는 약한 스네어
        for s in range(16):
            if s >= fill_from:
                break
            if chorus:
                vel = (1.0, 0.42, 0.72, 0.42)[s % 4]
                place(bus["hat"], at(bar, s), hat, 0.32, vel)
                if s % 4 == 2:
                    place(bus["hat"], at(bar, s), open_hat, 0.32, 0.5)
            elif s % 2 == 0:
                place(bus["hat"], at(bar, s), hat, 0.32, 0.55 if s % 4 == 0 else 0.95)
            elif s % 4 == 3:
                place(bus["hat"], at(bar, s), hat, 0.32, 0.3)
        if last_of_section:
            # 8마디마다 드럼 롤 필인: 스네어 롤 → 탐이 높은 데서 낮은 데로 굴러 내려온다
            roll(bar, 8, 11, 0.45, 0.8)
            roll(bar, 12, 15, 0.8, 1.0, double_from=12 if bar == BARS - 1 else None)
            for i, s in enumerate((12, 13, 14, 15)):
                place(bus["tom"], at(bar, s), toms[i], (-0.5, -0.2, 0.2, 0.5)[i], 0.9)
            place(bus["fx"], at(bar, 0), make_riser(16), 0, 0.5 if bar == BARS - 1 else 0.38)
    for bar, gain in ((A0, 0.9), (A0 + 4, 0.4), (B0, 1.0), (B0 + 4, 0.55)):
        place(bus["crash"], at(bar, 0), crash, gain=gain)

    return bus, kick_hits


# ───────────────────────── 믹스 · 마스터링 ─────────────────────────

def duck_curve(kick_hits, depth, recover):
    """킥이 칠 때마다 반주를 살짝 눌렀다 놓아 킥이 또렷하게 튀어나오게 한다(사이드체인)."""
    curve = np.ones(N)
    shape = 1 - depth * np.exp(-np.arange(int(recover * 5 * SR)) / (recover * SR))
    for start in kick_hits:
        idx = (start + np.arange(len(shape))) % N
        curve[idx] = np.minimum(curve[idx], shape)
    return curve


def reverb(send):
    """짧은 강당 잔향. 원형 합성곱이라 곡 끝의 울림이 곡 처음으로 자연스럽게 넘어간다."""
    length = int(1.3 * SR)
    t = np.arange(length) / SR
    out = np.zeros_like(send)
    for ch in range(2):
        impulse = np.zeros(N)
        tail = rng.standard_normal(length) * np.exp(-t / 0.28)
        tail[: int(0.012 * SR)] = 0                         # 원음과 겹치지 않게 살짝 늦춘다
        impulse[:length] = spectral_filter(tail, 450, 7500, 2)
        impulse /= np.sqrt(np.sum(impulse ** 2))
        out[ch] = np.fft.irfft(np.fft.rfft(send[ch]) * np.fft.rfft(impulse), n=N)
    return out


def soft_limiter(mix, threshold=0.72, ceiling=0.74):
    """
    미리 보는(look-ahead) 리미터 + 부드러운 클립.
    1.5ms 조각마다 최대값을 구하고 앞뒤 조각까지 살펴 미리 음량을 낮추므로 찌그러짐 없이
    큰 봉우리만 눌린다. 마지막에 tanh 곡선으로 한 번 더 다듬고, MP3 변환 때 타악기 봉우리가 2dB 가까이 솟으므로 -2.6dBFS 에서 멈춘다.
    """
    block = 64
    blocks = N // block
    assert blocks * block == N
    peak = np.abs(mix).max(axis=0).reshape(blocks, block).max(axis=1)
    spread = peak.copy()
    for shift in range(-3, 9):                              # 앞 4.5ms 미리 보기, 뒤 12ms 유지
        spread = np.maximum(spread, np.roll(peak, shift))
    gain = np.minimum(1.0, threshold / np.maximum(spread, 1e-9))
    kernel = np.hanning(9)
    kernel /= kernel.sum()
    padded = np.concatenate([gain[-4:], gain, gain[:4]])    # 원형으로 부드럽게
    gain = np.convolve(padded, kernel, mode="valid")
    positions = (np.arange(N) - block / 2) / block
    gain = np.interp(positions, np.arange(blocks), gain, period=blocks)
    limited = mix * gain
    # 리미터를 거친 신호는 threshold 를 넘지 않으므로, threshold 가 정확히 ceiling 에 닿도록 맞춘다.
    knee = threshold * 1.12
    return np.tanh(limited / knee) / np.tanh(threshold / knee) * ceiling, gain


def mixdown(bus, kick_hits):
    duck = duck_curve(kick_hits, 0.42, 0.07)
    soft_duck = duck_curve(kick_hits, 0.2, 0.06)

    bus["lead"] = spectral_filter(bus["lead"], 180, 9500, 2)
    bus["brass"] = spectral_filter(bus["brass"], 140, 9500, 2)
    bus["pad"] = spectral_filter(bus["pad"], 260, 5200, 2) * duck
    bus["bass"] = spectral_filter(bus["bass"], 45, 1800, 2) * duck
    bus["marimba"] = spectral_filter(bus["marimba"], 200, None, 2)
    bus["glock"] = spectral_filter(bus["glock"], 700, None, 2)
    bus["crash"] = bus["crash"] * soft_duck
    bus["fx"] = bus["fx"] * soft_duck

    level = {"kick": 0.72, "snare": 0.52, "clap": 0.45, "hat": 0.24, "tom": 0.46, "crash": 0.2, "fx": 0.16,
             "bass": 0.42, "pad": 0.6, "lead": 0.56, "brass": 0.62, "marimba": 0.36, "glock": 0.2}
    dry = sum(bus[name] * gain for name, gain in level.items())
    send = (bus["lead"] * 0.16 + bus["brass"] * 0.26 + bus["marimba"] * 0.12 + bus["glock"] * 0.1
            + bus["snare"] * 0.14 + bus["clap"] * 0.16 + bus["tom"] * 0.12)
    mix = dry + reverb(send) * 1.5

    mix = spectral_filter(mix, 40, 16500, 2)
    rms = math.sqrt(float(np.mean(mix ** 2)))
    mix *= 0.2 / rms                                        # 리미터에 넣을 음량을 일정하게 맞춘다
    master, gain = soft_limiter(mix)
    return master, gain


# ───────────────────────── 파일 만들기 · 검증 ─────────────────────────

def run(cmd, data=None):
    result = subprocess.run(cmd, input=data, capture_output=True)
    if result.returncode != 0:
        sys.exit("ffmpeg 실행 실패:\n" + result.stderr.decode("utf-8", "replace")[-1500:])
    return result


def to_pcm16(master):
    dither = (rng.random(master.shape) - rng.random(master.shape)) / 32768.0   # 삼각 디더
    samples = np.clip(master + dither, -1, 1 - 1 / 32768)
    return (samples.T * 32767).round().astype("<i2").tobytes()


def encode_mp3(master):
    MP3_PATH.parent.mkdir(parents=True, exist_ok=True)
    temp = MP3_PATH.with_suffix(".tmp.mp3")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
         "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "pipe:0",
         "-c:a", "libmp3lame", "-b:a", f"{BITRATE_KBPS}k", "-compression_level", "0",
         "-ar", str(SR), "-ac", "2",
         "-map_metadata", "-1", "-id3v2_version", "0", "-write_id3v1", "0", "-write_xing", "1",
         "-f", "mp3", str(temp)], to_pcm16(master))
    os.replace(temp, MP3_PATH)                              # 다 만든 뒤에 이름을 바꿔 반쪽 파일을 남기지 않는다


def decode(path):
    raw = run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(path),
               "-f", "s16le", "-ar", str(SR), "-ac", "2", "pipe:1"]).stdout
    return np.frombuffer(raw, dtype="<i2").reshape(-1, 2).T / 32768.0


def seam_report(decoded, master):
    """
    루프 이음매 검사. 원본은 원형으로 만들어서 끝→처음이 원래 이어져 있다.
    MP3 로 바꾼 뒤에도 그런지 두 가지로 확인한다.
      1) 끝 샘플→첫 샘플의 변화량이 원본의 같은 지점(첫 박 킥의 타격)보다 커지지 않았는가
      2) 파일 양 끝 한 프레임(1152샘플)의 변환 오차가 곡 전체 평균보다 유난히 크지 않은가
    """
    jump = float(np.abs(decoded[:, 0] - decoded[:, -1]).max())
    source_jump = float(np.abs(master[:, 0] - master[:, -1]).max())
    error = decoded - master
    rms = lambda x: math.sqrt(float(np.mean(x ** 2)))
    edge = max(rms(error[:, :1152]), rms(error[:, -1152:]))
    return jump, source_jump, db(edge) - db(rms(error))


def write_js(mp3_bytes, meta):
    encoded = base64.b64encode(mp3_bytes).decode("ascii")
    text = (
        "/**\n"
        " * 동물 달리기 3D PRO — 내장 배경음악 「" + TITLE + "」\n"
        " * scripts/generate-bgm.py 가 자동으로 만든 파일이다. 직접 고치지 말고 스크립트를 다시 실행할 것.\n"
        " * MP3 를 base64 data URI 로 품고 있어서 file:// 로 열거나 GAS 단일 파일로 합쳐도 네트워크 없이 재생된다.\n"
        " *\n"
        " * 끊김 없는 반복 재생 방법 (권장)\n"
        " *   fetch(BGM_TRACK_DATA_URI) → arrayBuffer → audioContext.decodeAudioData → AudioBufferSourceNode.loop = true\n"
        " *   곡의 실제 길이는 META.loopSamples(=loopEndSec) 이다. 디코딩한 버퍼가 이보다 길면 MP3 인코더 지연이\n"
        " *   남아 있는 것이므로 loopStart = encoderDelaySamples / sampleRate, loopEnd = loopStart + loopEndSec 로 잡는다.\n"
        " *   <audio loop> 로 틀어도 재생은 되지만 MP3 특성상 반복 지점에 아주 짧은 틈이 생길 수 있다.\n"
        " */\n"
        "window.AnimalRaceCore = window.AnimalRaceCore || {};\n"
        "window.AnimalRaceCore.BGM_TRACK_DATA_URI = 'data:audio/mpeg;base64," + encoded + "';\n"
        "window.AnimalRaceCore.BGM_TRACK_META = " + json.dumps(meta, ensure_ascii=False) + ";\n"
    )
    temp = JS_PATH.with_suffix(".tmp.js")
    temp.write_text(text, encoding="utf-8")
    os.replace(temp, JS_PATH)


def db(x):
    return 20 * math.log10(max(x, 1e-9))


def main():
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg 가 필요합니다. (macOS: brew install ffmpeg)")
    seconds = N / SR
    print(f"[작곡] {BARS}마디 · {BPM}BPM · 루프 {N}샘플 = {seconds:.3f}초")
    bus, kick_hits = compose()
    master, gain = mixdown(bus, kick_hits)
    peak, rms = float(np.abs(master).max()), math.sqrt(float(np.mean(master ** 2)))
    print(f"[마스터] 최대 {db(peak):+.2f} dBFS · 평균(RMS) {db(rms):+.2f} dBFS · "
          f"리미터 최대 감쇠 {-db(float(gain.min())):.1f} dB (전체의 {100 * float(np.mean(gain < 0.999)):.0f}% 구간 동작)")
    for name, first, last in (("인트로", 0, A0), ("A파트", A0, B0), ("B파트", B0, BARS)):
        part = master[:, first * BAR:last * BAR]
        print(f"         {name} {first + 1:>2}~{last:>2}마디  평균 {db(math.sqrt(float(np.mean(part ** 2)))):+.1f} dBFS")

    encode_mp3(master)
    mp3_bytes = MP3_PATH.read_bytes()
    decoded = decode(MP3_PATH)
    extra = decoded.shape[1] - N
    clipped = int((np.abs(decoded) >= 0.999).sum())
    # 원본과 디코딩 결과가 같은 자리에 놓였는지(인코더 지연이 제대로 잘렸는지) 확인
    n = min(N, decoded.shape[1])
    match = float(np.corrcoef(master[0, :n], decoded[0, :n])[0, 1])
    print(f"[MP3] {MP3_PATH.relative_to(ROOT)} · {len(mp3_bytes):,}바이트({len(mp3_bytes) / 1024:.1f}KB) · "
          f"{BITRATE_KBPS}kbps 스테레오 {SR}Hz")
    print(f"[검증] 디코딩 길이 {decoded.shape[1]}샘플 (원본 대비 {extra:+d}) · 원본과의 일치도 {match:.4f} · "
          f"디코딩 최대 {db(float(np.abs(decoded).max())):+.2f} dBFS")
    print(f"[검증] 최대치에 닿은 샘플 {clipped}개")
    seam_ok = False
    if extra == 0:
        jump, source_jump, edge_db = seam_report(decoded, master)
        seam_ok = jump <= source_jump * 1.3 + 0.02 and edge_db < 8
        print(f"[검증] 루프 이음매 변화량 {jump:.4f} (원본 {source_jump:.4f}) · 양 끝 변환 오차 평균 대비 {edge_db:+.1f} dB → "
              + ("매끄러움" if seam_ok else "이음매가 튈 수 있음!"))

    meta = {
        "title": TITLE, "bpm": BPM, "key": "D major", "bars": BARS, "beatsPerBar": 4,
        "durationSec": round(seconds, 6), "loopStartSec": 0, "loopEndSec": round(seconds, 6),
        "loopSamples": N, "sampleRate": SR, "channels": 2, "bitrateKbps": BITRATE_KBPS,
        "encoderDelaySamples": 1105, "bytes": len(mp3_bytes),
        "sections": [
            {"name": "팡파레 인트로", "startSec": 0, "bars": A0},
            {"name": "A파트", "startSec": round(A0 * BAR / SR, 4), "bars": B0 - A0},
            {"name": "B파트 후렴", "startSec": round(B0 * BAR / SR, 4), "bars": BARS - B0},
        ],
    }
    write_js(mp3_bytes, meta)
    print(f"[JS] {JS_PATH.relative_to(ROOT)} · {JS_PATH.stat().st_size / 1024:.1f}KB (base64 data URI)")
    ok = extra == 0 and seam_ok and clipped == 0 and match > 0.9 and 300_000 <= len(mp3_bytes) <= 420_000
    print("[결과] " + ("모든 검사를 통과했습니다." if ok else "확인이 필요한 항목이 있습니다."))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
