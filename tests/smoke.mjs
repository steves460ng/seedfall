// Seedfall 스모크 테스트: 페이지 로드, 맵 생성기 불변식, 결정성, 간단한 플레이
// 실행: npm test  (로컬 Chromium을 쓰려면 CHROMIUM_PATH=/path/to/chrome npm test)
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'tests/output');
mkdirSync(out, { recursive: true });
const SEEDS = Number(process.env.SEEDS || 300);

const failures = [];
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) failures.push(what); };

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 650 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

// CDN의 three.js는 package.json에 고정한 같은 버전의 로컬 사본으로 대체한다 (네트워크 없이도 재현 가능)
await page.route('https://cdn.jsdelivr.net/npm/three@*/build/three.module.js',
  r => r.fulfill({ path: resolve(root, 'node_modules/three/build/three.module.js'), contentType: 'application/javascript' }));
await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());

try {
  await page.goto('file://' + resolve(root, 'index.html'));
  await page.waitForFunction(() => window.__sf && window.__sf.state === 'title', null, { timeout: 15000 });
  check(true, '페이지 로드, 타이틀 화면');
  await page.screenshot({ path: resolve(out, 'title.png') });

  const gen = await page.evaluate((SEEDS) => {
    const { generate, hashStr } = window.__sf; const MW = 55, MH = 55; const bad = [];
    const reach = (M, allowLocked) => {
      const seen = new Uint8Array(MW * MH), q = [], s = Math.floor(M.start.y) * MW + Math.floor(M.start.x); seen[s] = 1; q.push(s);
      while (q.length) { const u = q.pop(), ux = u % MW, uy = (u / MW) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const v = (uy + dy) * MW + ux + dx;
          if (seen[v] || M.solid[v]) continue; const d = M.door[v];
          if (d >= 0 && M.doors[d].locked && !allowLocked) continue; if (M.fh[v] - M.fh[u] > .6) continue; seen[v] = 1; q.push(v); } }
      return seen; };
    const at = o => Math.floor(o.y) * MW + Math.floor(o.x);
    let enemies = 0;
    for (let k = 0; k < SEEDS; k++) {
      const fl = 1 + k % 8, M = generate(hashStr('CI' + k + ':' + fl), fl, k % 2 === 0), tag = `seed CI${k} floor ${fl}`;
      const r1 = reach(M, false), r2 = reach(M, true), key = M.items.find(i => i.kind === 'key');
      if (!key) bad.push(tag + ': 열쇠 없음');
      else if (!r1[at(key)]) bad.push(tag + ': 열쇠에 못 감');
      if (r1[at(M.exit)]) bad.push(tag + ': 잠긴 문 우회 가능');
      if (!r2[at(M.exit)]) bad.push(tag + ': 출구에 못 감');
      for (const it of M.items) if (!r2[at(it)]) bad.push(tag + ': 아이템 ' + it.kind + ' 못 감');
      for (const e of M.enemies) if (M.solid[at(e)]) bad.push(tag + ': 벽 속 적');
      if (k % 2 === 0 && !M.items.some(i => i.kind === 'shotgun')) bad.push(tag + ': 샷건 누락');
      enemies += M.enemies.length;
    }
    const sig = M => [M.solid.join(''), JSON.stringify(M.items), JSON.stringify(M.enemies)].join('|');
    const same = sig(generate(hashStr('DET:1'), 1, true)) === sig(generate(hashStr('DET:1'), 1, true));
    const diff = sig(generate(hashStr('DET:1'), 1, true)) !== sig(generate(hashStr('DET:2'), 1, true));
    return { bad, same, diff, avgEnemies: enemies / SEEDS };
  }, SEEDS);
  check(gen.bad.length === 0, `생성기 불변식 ${SEEDS}개 시드 (실패 ${gen.bad.length})`);
  gen.bad.slice(0, 10).forEach(b => console.log('   - ' + b));
  check(gen.same, '같은 시드 → 같은 맵 (결정성)');
  check(gen.diff, '다른 시드 → 다른 맵');
  check(gen.avgEnemies > 5 && gen.avgEnemies < 45, `층당 평균 적 수 ${gen.avgEnemies.toFixed(1)} (5~45)`);

  await page.keyboard.press('Enter');
  await page.waitForTimeout(1800);
  check(await page.evaluate(() => window.__sf.state) === 'play', '새 런 시작 → play 상태');
  await page.keyboard.down('KeyW'); await page.waitForTimeout(600); await page.keyboard.up('KeyW');
  const moved = await page.evaluate(() => { const { P, level } = window.__sf; return Math.hypot(P.x - level.start.x, P.y - level.start.y); });
  check(moved > 0.3, `W 입력으로 이동 (${moved.toFixed(2)} 타일)`);
  const ammo0 = await page.evaluate(() => window.__sf.P.ammo.b);
  await page.keyboard.down('ControlLeft'); await page.waitForTimeout(400); await page.keyboard.up('ControlLeft');
  const ammo1 = await page.evaluate(() => window.__sf.P.ammo.b);
  check(ammo1 < ammo0, `Ctrl 입력으로 사격 (총알 ${ammo0} → ${ammo1})`);
  await page.screenshot({ path: resolve(out, 'play.png') });
  await page.keyboard.press('Tab'); await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(out, 'map.png') });
  check(errors.length === 0, `콘솔/페이지 에러 없음 (${errors.length})`);
  errors.slice(0, 10).forEach(e => console.log('   - ' + e));
} catch (e) {
  check(false, '예외: ' + e.message);
} finally {
  await browser.close();
}
console.log(failures.length ? `\n실패 ${failures.length}건` : '\n모두 통과');
process.exit(failures.length ? 1 : 0);
