# 🐾 동물 달리기 3D PRO — 우리 반 발표 순서 스튜디오

초등 교실 전자칠판·태블릿·모바일 어디서나 재미있고 공정하게 모둠/개인 발표 순서를 정하고, 발표 타이머까지 한 화면에서 진행할 수 있는 **풀 3D 동물 달리기 웹앱**입니다.

- **Netlify 라이브 바로가기**: [https://animal-race-3d.netlify.app](https://animal-race-3d.netlify.app)
- **GitHub Pages 미러**: [https://keymaker7.github.io/animal-race-3d/](https://keymaker7.github.io/animal-race-3d/)
- **오프라인 단일 HTML 다운로드**: [`dist/animal-race-3d-single.html`](https://animal-race-3d.netlify.app/dist/animal-race-3d-single.html) (인터넷 없는 교실에서도 파일 하나만 열면 100% 작동)

## ✨ 주요 기능

- **풀 3D 스타디움 & 24종 입체 동물 캐릭터 (`Three.js`)**: 토끼, 거북이, 여우, 호랑이, 수달, 카피바라, 공룡 등 24종 3D 캐릭터 애니메이션 (구형 PC WebGL 비활성 환경에서는 자동으로 2.5D 캔버스 모드로 전환)
- **4종 3D 월드 테마**: `🌿 초원 운동장`, `🏖️ 여름 해변`, `🌌 우주 스타디움`, `❄️ 눈꽃 트랙`
- **6종 AI 디렉터 방송 카메라**: 출발 패닝 · 전체 조망 · 역전 접전 클로즈업 · 선두 추격 · 포토피니시 슬로우모션 · 3D 시상대 (마우스 드래그 회전 및 수동 카메라 전환 지원)
- **수학적 공정성 & 주사율 독립 물리 엔진**: `crypto.getRandomValues` 기반 Fisher-Yates 균등 추첨(`1/N`) 및 `performance.now()` 시간 정규화로 60Hz 전자칠판과 120Hz 기기에서 동일한 경주 시간(`5초`/`8초`/`13초`) 보장
- **방화벽 무관 자체 Web Audio 사운드**: 학교 네트워크에서 유튜브가 차단되어도 작동하는 내장 멀티채널 아케이드 신스 BGM(막판 가속 포함) + 13종 효과음 + 한국어 음성중계(TTS)
- **교실 맞춤 편의 도구**:
  - 2~12팀 자유 구성, `4모둠`·`5모둠`·`6모둠`·`8모둠` 원클릭 세팅, 명단 일괄 붙여넣기, 학급 저장함(6슬롯)
  - **🎤 발표 진행 도우미**: 결과 화면 내장 `1분`·`2분`·`3분`·`+30초` 발표 카운트다운 타이머, 완료 체크, 미발표 팀만 재경주
  - 알림장용 결과 텍스트 복사 및 경주 기록장 CSV 내보내기
- **Google Apps Script 연동 지원**: `gas/Code.gs` + `gas/Index.html`로 구글 시트(`모둠`, `기록`, `프리셋`) 백엔드와도 호환됩니다.

## ⌨️ 단축키
- `Space`: 경주 중 실시간 응원 폭죽
- `F`: 전자칠판 전체화면 전환

## 🧪 로컬 실행 및 테스트

```bash
# 단위 테스트 (44개 항목)
node --test tests/*.test.mjs

# 단일 파일(dist/) 및 GAS 배포본(gas/) 빌드
node scripts/build-gas.mjs
```
