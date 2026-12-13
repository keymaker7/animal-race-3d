#!/usr/bin/env node
/**
 * 동물 달리기 3D PRO — 단일 파일 번들러
 *
 * index.html 이 불러오는 CSS 1개와 JS 8개를 한 HTML 안에 그대로 넣어
 *   1) gas/Index.html + gas/Code.gs          (Google Apps Script 배포용)
 *   2) dist/animal-race-3d-single.html        (오프라인·USB 단일 파일 배포용)
 * 을 만든다. 외부 네트워크가 막힌 교실에서도 파일 하나로 열리게 하는 것이 목적이다.
 *
 * 사용법
 *   node scripts/build-gas.mjs            실제 빌드
 *   node scripts/build-gas.mjs --check    검사만 하고 파일은 쓰지 않는다
 *   node scripts/build-gas.mjs --root <폴더>   다른 폴더를 프로젝트 루트로 삼는다(모의 테스트용)
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');

export const STYLE_FILE = 'src/styles.css';
// 인라인 순서 = 실행 순서. TEAM_SPEC.md 의 스크립트 로드 순서와 같아야 한다.
export const SCRIPT_FILES = [
  'src/vendor/three.min.js',
  'src/storage-bridge.js',
  'src/race-engine.js',
  'src/bgm-track.js',        // 내장 배경음악(base64). audio-engine 이 읽으므로 반드시 그 앞에 둔다
  'src/audio-engine.js',
  'src/classroom-director.js',
  'src/scene-3d.js',
  'src/ui-app.js'
];
export const OUTPUTS = {
  gasHtml: 'gas/Index.html',
  gasCode: 'gas/Code.gs',
  single: 'dist/animal-race-3d-single.html'
};

export class BuildError extends Error {}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// src="src/x.js", src="./src/x.js", src="src/x.js?v=3" 을 모두 같은 파일로 본다.
const refPattern = rel => `["'](?:\\.\\/)?${escapeRegExp(rel)}(?:\\?[^"']*)?["']`;
const scriptTagRe = rel => new RegExp(`<script\\b[^>]*\\bsrc=${refPattern(rel)}[^>]*>\\s*<\\/script\\s*>`, 'gi');
const styleTagRe = rel => new RegExp(`<link\\b[^>]*\\bhref=${refPattern(rel)}[^>]*>`, 'gi');

function checkSyntax(code, label) {
  try {
    new vm.Script(code, { filename: label });
  } catch (error) {
    throw new BuildError(`${label} 문법 오류: ${error.message}`);
  }
}

/**
 * HTML 의 <script> 안에 넣어도 안전하게 바꾼다.
 *  - "</script" 가 문자열·주석 안에 있어도 브라우저는 거기서 스크립트를 끝내 버린다.
 *  - "<!--" 뒤에 "<script" 가 나오면 진짜 닫는 태그를 무시하는 상태에 빠진다.
 * 둘 다 역슬래시 하나를 끼워 넣으면 문자열·정규식·주석 안에서는 뜻이 변하지 않는다.
 * 드물게 코드 자체(a<!--b)에 쓰였다면 뜻이 달라지므로 바꾼 뒤 문법을 다시 검사한다.
 */
export function escapeInlineScript(code, label = '스크립트') {
  checkSyntax(code, label);
  const safe = code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
  if (safe !== code) checkSyntax(safe, label + ' (인라인 변환 후)');
  return safe;
}
export function escapeInlineStyle(css) {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * 순수 함수: 문자열만 받아 번들 HTML 과 경고 목록을 돌려준다.
 * @param {{ html: string, css: string, scripts: { rel: string, code: string }[], styleRel?: string }} input
 */
export function bundleHtml({ html, css, scripts, styleRel = STYLE_FILE }) {
  const warnings = [];
  let out = html.replace(/^﻿/, '');

  // 태그가 정확히 하나씩, 정해진 순서로 있는지 먼저 확인한다.
  const styleHits = out.match(styleTagRe(styleRel)) || [];
  if (styleHits.length !== 1) {
    throw new BuildError(`index.html 에 ${styleRel} 을(를) 불러오는 <link> 태그가 ${styleHits.length}개입니다 (1개여야 합니다).`);
  }
  let lastAt = -1;
  for (const { rel } of scripts) {
    const hits = [...out.matchAll(scriptTagRe(rel))];
    if (hits.length !== 1) {
      throw new BuildError(`index.html 에 ${rel} 을(를) 불러오는 <script> 태그가 ${hits.length}개입니다 (1개여야 합니다).`);
    }
    if (/\btype=["']module["']/i.test(hits[0][0])) {
      throw new BuildError(`${rel} 태그가 type="module" 입니다. 단일 파일 번들은 일반 스크립트만 지원합니다.`);
    }
    if (hits[0].index < lastAt) {
      throw new BuildError(`index.html 의 스크립트 순서가 다릅니다: ${rel} 이(가) 앞 파일보다 먼저 나옵니다.`);
    }
    lastAt = hits[0].index;
  }

  // 치환값을 함수로 넘겨야 코드 안의 "$&", "$1" 같은 글자가 치환 패턴으로 해석되지 않는다.
  out = out.replace(styleTagRe(styleRel), () => `<style>\n/* === ${styleRel} === */\n${escapeInlineStyle(css)}\n</style>`);
  for (const { rel, code } of scripts) {
    const safe = escapeInlineScript(code.replace(/^﻿/, ''), rel);
    out = out.replace(scriptTagRe(rel), () => `<script>\n/* === ${rel} === */\n${safe}\n</script>`);
  }

  // 인라인하고 남은 것 점검
  const local = out.match(/<(?:script|link|img|audio|video|source)\b[^>]*\b(?:src|href)=["'](?:\.\/)?src\/[^"']+["'][^>]*>/gi) || [];
  if (local.length) {
    throw new BuildError('인라인되지 않은 로컬 파일 참조가 남아 있습니다 (단일 파일에서는 열리지 않습니다):\n  ' + local.join('\n  '));
  }
  const remote = out.match(/<(?:script|link)\b[^>]*\b(?:src|href)=["'](?:https?:)?\/\/[^"']+["'][^>]*>/gi) || [];
  for (const tag of remote) warnings.push('외부 주소를 불러오는 태그가 있습니다 (학교 방화벽에서 막힐 수 있음): ' + tag);

  return { html: out, warnings };
}

function readText(root, rel) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, 'utf8');
}
// 쓰다가 중단돼도 반쯤 쓰인 파일이 남지 않도록 임시 파일에 쓴 뒤 이름을 바꾼다.
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.tmp-' + process.pid;
  fs.writeFileSync(temp, text, 'utf8');
  fs.renameSync(temp, file);
}

/**
 * @param {{ root?: string, check?: boolean }} options
 * @returns {{ html: string, warnings: string[], sizes: { rel: string, bytes: number }[], written: string[] }}
 */
export function build({ root = DEFAULT_ROOT, check = false } = {}) {
  const needed = ['index.html', 'Code.gs', STYLE_FILE, ...SCRIPT_FILES];
  const texts = Object.fromEntries(needed.map(rel => [rel, readText(root, rel)]));
  const missing = needed.filter(rel => texts[rel] === null);
  if (missing.length) throw new BuildError('필수 파일이 없습니다:\n  ' + missing.join('\n  '));
  const empty = needed.filter(rel => !texts[rel].trim());
  if (empty.length) throw new BuildError('내용이 비어 있는 파일이 있습니다:\n  ' + empty.join('\n  '));

  const { html, warnings } = bundleHtml({
    html: texts['index.html'],
    css: texts[STYLE_FILE],
    scripts: SCRIPT_FILES.map(rel => ({ rel, code: texts[rel] }))
  });

  if (!/createHtmlOutputFromFile\(\s*['"]Index['"]\s*\)/.test(texts['Code.gs'])) {
    warnings.push("Code.gs 가 createHtmlOutputFromFile('Index') 로 Index.html 을 내보내지 않습니다. 배포 전에 확인하세요.");
  }

  const sizes = [STYLE_FILE, ...SCRIPT_FILES].map(rel => ({ rel, bytes: Buffer.byteLength(texts[rel], 'utf8') }));
  const written = [];
  if (!check) {
    writeAtomic(path.join(root, OUTPUTS.gasHtml), html);
    writeAtomic(path.join(root, OUTPUTS.gasCode), texts['Code.gs']);
    writeAtomic(path.join(root, OUTPUTS.single), html);
    written.push(OUTPUTS.gasHtml, OUTPUTS.gasCode, OUTPUTS.single);
  }
  return { html, warnings, sizes, written };
}

function main(argv) {
  let root = DEFAULT_ROOT;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') check = true;
    else if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('사용법: node scripts/build-gas.mjs [--check] [--root <폴더>]');
      return 0;
    } else {
      console.error(`[빌드 오류] 알 수 없는 옵션: ${argv[i]}`);
      return 1;
    }
  }
  try {
    const { html, warnings, sizes, written } = build({ root, check });
    const kb = bytes => (bytes / 1024).toFixed(1).padStart(8) + ' KB';
    for (const { rel, bytes } of sizes) console.log(`  ${kb(bytes)}  ${rel}`);
    console.log(`  ${kb(Buffer.byteLength(html, 'utf8'))}  합계 (번들 HTML)`);
    for (const w of warnings) console.warn('[경고] ' + w);
    console.log(check
      ? '[검사 완료] 번들을 만들 수 있습니다. (--check 라서 파일은 쓰지 않았습니다)'
      : '[빌드 완료] ' + written.join(', '));
    return 0;
  } catch (error) {
    if (!(error instanceof BuildError)) throw error;
    console.error('[빌드 오류] ' + error.message);
    return 1;
  }
}

// 직접 실행했을 때만 빌드한다. 테스트에서 import 하면 함수만 가져간다.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
