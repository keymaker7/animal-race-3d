/**
 * 동물 달리기 PRO — 교실용 발표 순서 정하기 & 발표 진행 스튜디오
 * Google Apps Script + Google Sheets 백엔드 (기존 시트 100% 하위 호환 + 프리셋/기록 확장)
 *
 * 배포: 확장프로그램 > Apps Script > 배포 > 새 배포 > '웹 앱'
 *       실행: 나 / 액세스: 모든 사용자
 */

const SHEET_GROUPS = '모둠';     // 마지막 입력한 모둠 이름 및 동물 저장
const SHEET_HISTORY = '기록';    // 경주 결과(발표 순서) 로그
const SHEET_PRESETS = '프리셋';  // 반별/수업별 모둠 프리셋 슬롯

// 웹 앱 진입점 — 전자칠판 및 모바일 최적화 viewport 포함
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('동물 달리기 PRO')
    .addMetaTag(
      'viewport',
      'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover'
    );
}

// 시트 핸들을 얻는다 (없으면 헤더와 함께 자동 생성)
function getSheet_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (headers && headers.length) sh.appendRow(headers);
  }
  return sh;
}

// [하위 호환] 마지막으로 저장된 모둠 이름 목록을 불러온다
function loadGroups() {
  const sh = getSheet_(SHEET_GROUPS, ['모둠이름', '동물번호']);
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const vals = sh.getRange(2, 1, lastRow - 1, 1).getValues();
  return vals.map(function(r) { return String(r[0]).trim(); }).filter(Boolean);
}

// [PRO 확장] 모둠 이름 + 동물 번호 + 프리셋 + 최근 기록을 한 번에 불러온다
function loadAppState() {
  const groupSheet = getSheet_(SHEET_GROUPS, ['모둠이름', '동물번호']);
  const groups = [];
  const gLast = groupSheet.getLastRow();
  if (gLast >= 2) {
    const cols = Math.min(2, Math.max(1, groupSheet.getLastColumn()));
    const rows = groupSheet.getRange(2, 1, gLast - 1, cols).getValues();
    rows.forEach(function(r, idx) {
      const name = String(r[0] || '').trim();
      if (!name) return;
      const ani = (cols >= 2 && r[1] !== '' && !isNaN(Number(r[1]))) ? Number(r[1]) : idx;
      groups.push({ name: name, ani: ani });
    });
  }

  const presetSheet = getSheet_(SHEET_PRESETS, ['슬롯ID', '프리셋이름', '데이터JSON', '수정일시']);
  const presets = [];
  const pLast = presetSheet.getLastRow();
  if (pLast >= 2) {
    const pRows = presetSheet.getRange(2, 1, pLast - 1, 4).getValues();
    pRows.forEach(function(r) {
      const id = String(r[0] || '').trim();
      const title = String(r[1] || '').trim();
      if (!id || !title) return;
      try {
        const parsed = JSON.parse(String(r[2] || '[]'));
        presets.push({ id: id, name: title, groups: parsed, updatedAt: String(r[3] || '') });
      } catch (e) {}
    });
  }

  return { groups: groups, presets: presets };
}

// [하위 호환 + 확장] 현재 모둠 목록을 저장한다 (문자열 배열 또는 {name, ani} 객체 배열 모두 허용)
function saveGroups(items) {
  const sh = getSheet_(SHEET_GROUPS, ['모둠이름', '동물번호']);
  const rows = (items || [])
    .map(function(item, idx) {
      if (item && typeof item === 'object') {
        const nm = String(item.name || '').trim();
        const ani = isNaN(Number(item.ani)) ? idx : Number(item.ani);
        return nm ? [nm, ani] : null;
      }
      const nm2 = String(item || '').trim();
      return nm2 ? [nm2, idx] : null;
    })
    .filter(Boolean);

  // 빈 배열로 기존 데이터를 실수로 날리는 현상 방지
  if (!rows.length) return false;

  sh.clearContents();
  sh.appendRow(['모둠이름', '동물번호']);
  sh.getRange(2, 1, rows.length, 2).setValues(rows);
  return true;
}

// [PRO 확장] 학급 프리셋 목록 전체 저장
function savePresets(presets) {
  const sh = getSheet_(SHEET_PRESETS, ['슬롯ID', '프리셋이름', '데이터JSON', '수정일시']);
  sh.clearContents();
  sh.appendRow(['슬롯ID', '프리셋이름', '데이터JSON', '수정일시']);
  const tz = Session.getScriptTimeZone();
  const now = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm');
  const rows = (presets || [])
    .slice(0, 10)
    .map(function(p, i) {
      if (!p || !p.name) return null;
      return [
        String(p.id || ('preset_' + (i + 1))),
        String(p.name).trim(),
        JSON.stringify(p.groups || []),
        String(p.updatedAt || now)
      ];
    })
    .filter(Boolean);
  if (rows.length) sh.getRange(2, 1, rows.length, 4).setValues(rows);
  return true;
}

// 경주 결과(발표 순서)를 기록 시트에 남긴다
function saveResult(order) {
  const sh = getSheet_(SHEET_HISTORY, ['일시', '발표 순서']);
  const tz = Session.getScriptTimeZone();
  const now = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm');
  const summary = (order || [])
    .map(function(o) { return o.rank + '.' + o.name + '(' + o.animal + ')'; })
    .join('  →  ');
  if (!summary) return false;
  sh.appendRow([now, summary]);
  return true;
}
