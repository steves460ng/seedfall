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
  check(await page.locator('#items .item', { hasText: '웨이브' }).count() === 0, '웨이브 모드는 메뉴에서 숨김');
  await page.screenshot({ path: resolve(out, 'title.png') });

  const gen = await page.evaluate((SEEDS) => {
    const { generate, hashStr } = window.__sf; let MW = 55; const bad = [];
    // held: 가진 열쇠 색 집합 (true면 모든 잠긴 문 통과)
    // back=true: 거꾸로 탐색 (그 칸에서 시작점까지 걸어올 수 있는 칸들)
    const reach = (M, held, back, noTrap) => {
      MW = M.w; const seen = new Uint8Array(M.w * M.h), q = [], s = Math.floor(M.start.y) * MW + Math.floor(M.start.x); seen[s] = 1; q.push(s);
      while (q.length) { const u = q.pop(), ux = u % MW, uy = (u / MW) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const v = (uy + dy) * MW + ux + dx;
          if (seen[v] || M.solid[v] || (noTrap && M.trap[v])) continue; const d = M.door[v];
          if (d >= 0 && M.doors[d].locked && held !== true && !held.has(M.doors[d].color)) continue; if ((back ? M.fh[u] - M.fh[v] : M.fh[v] - M.fh[u]) > .6) continue; seen[v] = 1; q.push(v); } }
      return seen; };
    const at = o => Math.floor(o.y) * MW + Math.floor(o.x);
    let enemies = 0; const lockN = {}, dropN = {}, trapN = {}, darkN = {};
    for (let k = 0; k < SEEDS; k++) {
      const fl = 1 + k % 16, M = generate(hashStr('CI' + k + ':' + fl), fl, k % 2 === 0), tag = `seed CI${k} floor ${fl}`;
      const r2 = reach(M, true), keys = M.items.filter(i => i.kind === 'key');
      const want = { 1: 1, 2: 2, 3: 3 }[fl >= 6 ? 3 : fl >= 3 ? 2 : 1];
      lockN[fl] = keys.length;
      const colors = new Set(keys.map(k => k.color)), doorColors = new Set(M.doors.filter(d => d.locked).map(d => d.color));
      if (keys.length !== want || colors.size !== want) bad.push(tag + `: 열쇠 ${keys.length}개 (기대 ${want})`);
      if ([...doorColors].sort().join() !== [...colors].sort().join()) bad.push(tag + ': 잠긴 문 색과 열쇠 색 불일치');
      // 열쇠 없이 출발해 닿는 열쇠를 줍고 다시 탐색 → 모든 열쇠를 모을 수 있어야 한다
      const held = new Set(); let r1;
      for (;;) { r1 = reach(M, held); const n = held.size; for (const k of keys) if (r1[at(k)]) held.add(k.color); if (held.size === n) break; }
      if (held.size !== colors.size) bad.push(tag + ': 열쇠를 다 모을 수 없음');
      // 일방통행 낙하로 갇히지 않는다: 열쇠를 모으는 단계마다, 갈 수 있는 칸에서는 시작점으로 돌아올 수 있어야 한다
      { const h = new Set(); for (;;) { const f = reach(M, h), b = reach(M, h, true);
          for (let i = 0; i < f.length; i++) if (f[i] && !b[i]) { bad.push(tag + `: 낙하 후 갇힘 (${i % M.w},${(i / M.w) | 0})`); break; }
          const n = h.size; for (const k of keys) if (f[at(k)]) h.add(k.color); if (h.size === n) break; } }
      (dropN[fl] ||= []).push(M.drops);
      // 꺼지는 바닥은 늘 피해 갈 수 있다: 트랩 칸을 막힌 칸으로 쳐도 열쇠를 다 모으고 출구와 모든 아이템에 닿는다
      { const h = new Set(); let f; for (;;) { f = reach(M, h, false, true); const n = h.size; for (const k of keys) if (f[at(k)]) h.add(k.color); if (h.size === n) break; }
        if (h.size !== colors.size || !f[at(M.exit)]) bad.push(tag + ': 트랩을 밟아야만 진행 가능');
        for (const it of M.items) if (!f[at(it)]) bad.push(tag + ': 트랩을 밟아야 닿는 아이템 ' + it.kind);
        if (M.trap[at(M.start)]) bad.push(tag + ': 시작점에 트랩'); }
      (trapN[fl] ||= []).push(M.traps); (darkN[fl] ||= []).push(M.nodes.filter(n => n.dark).length);
      if (fl === 1 && (M.traps || M.nodes.some(n => n.dark))) bad.push(tag + ': 1층에 트랩/정전');
      if (!r1[at(M.exit)]) bad.push(tag + ': 출구에 못 감');
      // 어느 열쇠 하나라도 없으면 출구에 닿을 수 없다 (루프로 잠긴 문 우회 금지)
      for (const c of colors) if (reach(M, new Set([...colors].filter(x => x !== c)))[at(M.exit)]) bad.push(tag + ': 잠긴 문 우회 가능 (색 ' + c + ')');
      for (const it of M.items) if (!r2[at(it)]) bad.push(tag + ': 아이템 ' + it.kind + ' 못 감');
      for (const e of M.enemies) if (M.solid[at(e)]) bad.push(tag + ': 벽 속 적');
      if (k % 2 === 0 && !M.items.some(i => i.kind === 'shotgun')) bad.push(tag + ': 샷건 누락');
      enemies += M.enemies.length;
    }
    const sig = M => [M.solid.join(''), JSON.stringify(M.items), JSON.stringify(M.enemies)].join('|');
    // 같은 시드를 여러 번 반복 생성해도 매번 같아야 한다 (한두 번 비교로는 잡히지 않는 비결정성이 있었다)
    let same = true;
    for (let k = 0; k < 30 && same; k++) { const h = hashStr('DET:' + k), fl = 1 + k % 12, a = sig(generate(h, fl, true));
      for (let i = 0; i < 40; i++) if (sig(generate(h, fl, true)) !== a) { same = false; break; } }
    const diff = sig(generate(hashStr('DET:1'), 1, true)) !== sig(generate(hashStr('DET:2'), 1, true));
    const rooms = f => { let n = 0; for (let k = 0; k < 40; k++) n += generate(hashStr('ROOMS' + k), f, false).nodes.length; return n / 40; };
    const roomsBy = [1, 5, 10, 15].map(rooms);
    return { bad, same, diff, avgEnemies: enemies / SEEDS, roomsBy, lockN, dropN: Object.fromEntries(Object.entries(dropN).map(([f, a]) => [f, a.reduce((x, y) => x + y, 0) / a.length])),
      trapN: Object.fromEntries(Object.entries(trapN).map(([f, a]) => [f, a.reduce((x, y) => x + y, 0) / a.length])),
      darkN: Object.fromEntries(Object.entries(darkN).map(([f, a]) => [f, a.reduce((x, y) => x + y, 0) / a.length])) };
  }, SEEDS);
  check(gen.bad.length === 0, `생성기 불변식 ${SEEDS}개 시드 (실패 ${gen.bad.length})`);
  gen.bad.slice(0, 10).forEach(b => console.log('   - ' + b));
  check(gen.same, '같은 시드 → 같은 맵 (결정성)');
  check(gen.dropN[1] === 0 && gen.dropN[2] > .5 && gen.dropN[8] > 1.5, `층별 평균 일방통행 낙하 수 (1층 ${gen.dropN[1]} · 2층 ${gen.dropN[2].toFixed(1)} · 5층 ${gen.dropN[5].toFixed(1)} · 8층 ${gen.dropN[8].toFixed(1)})`);
  check(gen.trapN[2] > .8 && gen.trapN[10] > 2.5, `층별 평균 꺼지는 바닥 (2층 ${gen.trapN[2].toFixed(1)} · 6층 ${gen.trapN[6].toFixed(1)} · 10층 ${gen.trapN[10].toFixed(1)})`);
  check(gen.darkN[3] > .8 && gen.darkN[11] > 2.5, `층별 평균 정전 방 (3층 ${gen.darkN[3].toFixed(1)} · 7층 ${gen.darkN[7].toFixed(1)} · 11층 ${gen.darkN[11].toFixed(1)})`);
  check(gen.lockN[1] === 1 && gen.lockN[3] === 2 && gen.lockN[6] === 3, `층별 열쇠 수 (1층 ${gen.lockN[1]} · 3층 ${gen.lockN[3]} · 6층 ${gen.lockN[6]})`);
  check(gen.diff, '다른 시드 → 다른 맵');
  check(gen.roomsBy.every((v, i) => i === 0 || v > gen.roomsBy[i - 1]), `층이 깊을수록 방이 많다 (1·5·10·15층: ${gen.roomsBy.map(v => v.toFixed(1)).join(' · ')})`);
  check(gen.avgEnemies > 2 && gen.avgEnemies < 13, `층당 평균 적 수 ${gen.avgEnemies.toFixed(1)} (2~13, 적은 드물게)`);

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
  // 난이도: 같은 시드면 맵은 같고, 쉬울수록 적이 적고 받는 피해가 작다
  check(await page.locator('#items .item', { hasText: '난이도' }).count() > 0, '메뉴에 난이도 항목');
  const dres = await page.evaluate(() => {
    const sf = window.__sf, r = {};
    for (const d of [0, 2, 4]) { sf.S.diff = d; sf.startRun('DIFFTEST');
      const hp0 = sf.P.hp; sf.P.hp = 100;
      r[d] = { n: sf.ents.length, solid: sf.level.solid.join(''), diff: sf.run.diff, hp: sf.ents.map(e => e.hp).reduce((a, b) => a + b, 0) / Math.max(1, sf.ents.length) }; }
    sf.S.diff = 2; return r; });
  check(dres[0].solid === dres[2].solid && dres[2].solid === dres[4].solid, '난이도가 달라도 같은 시드 = 같은 맵');
  check(dres[0].n < dres[2].n && dres[2].n === dres[4].n, `난이도별 적 수 (아주 쉬움 ${dres[0].n} < 보통 ${dres[2].n} = 악몽 ${dres[4].n})`);
  check(dres[0].hp < dres[2].hp && dres[2].hp < dres[4].hp, '난이도별 적 체력 배율');
  // 엔딩층: 난이도 범위 안에서 시드로 정해진다. 엔딩층 출구 → 탈출 화면 → 계속 올라가기(끝없는 위)에서 적이 세진다
  const goals = await page.evaluate(() => { const sf = window.__sf, r = {}, G = [[10, 14], [13, 18], [16, 24], [22, 30], [28, 36]]; let ok = true;
    for (let d = 0; d < 5; d++) { const seen = new Set(); for (let k = 0; k < 40; k++) { sf.S.diff = d; sf.startRun('G' + k); const g = sf.run.goal; seen.add(g);
        if (g < G[d][0] || g > G[d][1]) ok = false; sf.startRun('G' + k); if (sf.run.goal !== g) ok = false; } r[d] = seen.size; }
    sf.S.diff = 2; return { ok, r }; });
  check(goals.ok && Object.values(goals.r).every(n => n > 2), `엔딩층: 난이도 범위 안, 같은 시드면 같은 층, 시드마다 다양 (${Object.values(goals.r).join('·')}가지)`);
  await page.evaluate(() => { const sf = window.__sf; sf.S.diff = 2; sf.startRun('GOALTEST'); });
  await page.waitForTimeout(200);
  const mawHp1 = await page.evaluate(() => window.__sf.FOE.maw.hp);
  await page.evaluate(() => { const sf = window.__sf; sf.run.floor = sf.run.goal; sf.P.x = sf.level.exit.x; sf.P.y = sf.level.exit.y; });
  await page.waitForTimeout(200);
  check(await page.evaluate(() => window.__sf.state) === 'clear' && (await page.locator('#mtitle').textContent()) === 'ESCAPED', '엔딩층 출구 → 탈출 화면');
  await page.screenshot({ path: resolve(out, 'clear.png') });
  await page.keyboard.press('Enter'); await page.waitForTimeout(300);
  const deep = await page.evaluate(() => { const sf = window.__sf, m = sf.ents.filter(e => e.type === 'maw');
    return { st: sf.state, floor: sf.run.floor, goal: sf.run.goal, endless: sf.run.endless, maw: m.length ? m[0].hp : null }; });
  check(deep.st === 'play' && deep.floor === deep.goal + 1 && deep.endless, `계속 올라가기 → 무한 모드 (${deep.goal}층 → ${deep.floor}층)`);
  check(deep.maw === null || deep.maw > mawHp1, `무한 모드 적 강화 (maw 체력 ${mawHp1} → ${deep.maw})`);
  await page.evaluate(() => { const sf = window.__sf; sf.P.x = sf.level.exit.x; sf.P.y = sf.level.exit.y; });
  await page.waitForTimeout(200);
  check(await page.evaluate(() => window.__sf.state === 'play' && window.__sf.run.floor === window.__sf.run.goal + 2), '무한 모드에선 클리어 화면 없이 계속');
  // 웨이브 모드: 대형이 움직이고, 다 잡으면 다음 웨이브, 침공당하면 목숨이 준다
  await page.evaluate(() => { window.__sf.S.diff = 2; window.__sf.S.map = 0; window.__sf.startArena(); });
  await page.waitForTimeout(300);
  const w0 = await page.evaluate(() => { const sf = window.__sf; return { st: sf.state, n: sf.ents.length, total: sf.wave.total, x: sf.ents[0].x, lives: sf.run.lives, wave: sf.run.wave }; });
  check(w0.st === 'play' && w0.wave === 1 && w0.n === w0.total && w0.n >= 18, `웨이브 모드 시작 (적 ${w0.n}마리, 목숨 ${w0.lives})`);
  await page.waitForTimeout(800);
  const x1 = await page.evaluate(() => window.__sf.ents[0].x);
  check(Math.abs(x1 - w0.x) > 0.3, `대형이 행진한다 (${(x1 - w0.x).toFixed(2)} 타일)`);
  await page.screenshot({ path: resolve(out, 'wave.png') });
  const sc0 = await page.evaluate(() => window.__sf.run.score);
  await page.evaluate(() => { const sf = window.__sf; sf.P.yaw = 0; sf.P.y = 18; for (const e of sf.ents) e.hp = 1; sf.P.x = sf.ents.find(e => e.form).x; });
  await page.keyboard.down('ControlLeft'); await page.waitForTimeout(250); await page.keyboard.up('ControlLeft');
  check(await page.evaluate(() => window.__sf.run.score) > sc0, '웨이브 모드: 적을 맞히면 점수');
  await page.evaluate(() => { for (const e of window.__sf.ents) if (e.type !== 'bonus') e.st = 'dead'; });
  // 클리어 후 다음 웨이브까지 게임 시간 2.2초: CI는 프레임이 느려 고정 대기로는 모자랄 수 있다
  await page.waitForFunction(() => window.__sf.run.wave === 2 && window.__sf.ents.length > 0, null, { timeout: 15000 }).catch(() => {});
  check(await page.evaluate(() => window.__sf.run.wave) === 2, '웨이브 클리어 → 다음 웨이브');
  const lv = await page.evaluate(() => window.__sf.run.lives);
  await page.evaluate(() => { window.__sf.wave.oy = 20; });
  // CI 러너는 프레임이 느려 고정 시간 대기로는 게임 시간이 모자랄 수 있다: 목숨이 바뀔 때까지 기다린다
  await page.waitForFunction(lv => window.__sf.run.lives !== lv, lv, { timeout: 5000 }).catch(() => {});
  check(await page.evaluate(() => window.__sf.run.lives) === lv - 1, '침공당하면 목숨 -1');
  await page.evaluate(() => { window.__sf.run.lives = 1; window.__sf.P.inv = 0; window.__sf.wave.oy = 20; });
  await page.waitForTimeout(1600);
  check(await page.evaluate(() => window.__sf.state) === 'dead' && (await page.locator('#stats').textContent()).includes('점수'), '목숨 0 → 게임 오버, 점수 표시');
  await page.evaluate(() => { window.__sf.S.map = 1; window.__sf.startRun('AFTERWAVE'); });
  // 지도 사용 설정을 끄면 Tab으로 지도가 열리지 않는다
  await page.evaluate(() => { window.__sf.S.map = 0; window.__sf.startRun('MAPOFF'); });
  await page.waitForTimeout(300);
  await page.keyboard.press('Tab'); await page.waitForTimeout(200);
  check(!(await page.evaluate(() => window.__sf.showMap)), '지도 사용 끔: Tab으로 지도 안 열림');
  await page.evaluate(() => { window.__sf.S.map = 1; });
  await page.keyboard.press('Tab'); await page.waitForTimeout(200);
  check(await page.evaluate(() => window.__sf.showMap), '지도 사용 켬: Tab으로 지도 열림');
  // 일방통행 낙하: 높은 복도 끝에서 걸어 나가면 떨어지고, 아래에선 다시 못 올라간다
  await page.keyboard.press('Tab');
  await page.evaluate(() => { const sf = window.__sf; sf.S.diff = 2; sf.startRun('DROPS'); sf.P.x = sf.level.exit.x; sf.P.y = sf.level.exit.y; });
  await page.waitForTimeout(300);
  const ledge = await page.evaluate(() => { const sf = window.__sf, L = sf.level, W = L.w;
    for (let i = 0; i < L.solid.length; i++) { if (L.solid[i] || L.room[i] >= 0 || L.fh[i] < .8) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const j = i + dx + dy * W;
        if (!L.solid[j] && L.room[j] >= 0 && L.fh[i] - L.fh[j] > .6) { sf.ents.forEach(e => { e.hp = 0; e.st = 'dead'; });
          Object.assign(sf.P, { x: i % W + .5 - dx * 1.2, y: ((i / W) | 0) + .5 - dy * 1.2, z: L.fh[i], vz: 0, yaw: Math.atan2(-dx, -dy) });
          return { floor: sf.run.floor, z: L.fh[i] }; } } } return null; });
  check(ledge && ledge.floor === 2, `2층에 낙하 지점 (${ledge && ledge.z.toFixed(2)} 높이)`);
  if (ledge) {
    await page.keyboard.down('KeyW');
    await page.waitForFunction(() => window.__sf.P.z < .05, null, { timeout: 5000 }).catch(() => {});   // 느린 CI에서도 착지할 때까지
    await page.keyboard.up('KeyW');
    const z1 = await page.evaluate(() => window.__sf.P.z);
    await page.evaluate(() => { window.__sf.P.yaw += Math.PI; });
    const back0 = await page.evaluate(() => ({ x: window.__sf.P.x, y: window.__sf.P.y }));
    await page.keyboard.down('KeyW');
    await page.waitForFunction(b => Math.hypot(window.__sf.P.x - b.x, window.__sf.P.y - b.y) > 1.5, back0, { timeout: 5000 }).catch(() => {});   // 벽까지 걸어가게
    await page.waitForTimeout(400); await page.keyboard.up('KeyW');
    const z2 = await page.evaluate(() => window.__sf.P.z);
    check(z1 < .1 && z2 < .1, `낙하 후 되돌아 못 올라감 (높이 ${ledge.z.toFixed(2)} → ${z1.toFixed(2)} → 다시 걸어도 ${z2.toFixed(2)})`);
  }

  // 꺼지는 바닥: 3층에서 트랩을 밟고 서 있으면 2층으로 떨어지고, 2층 첫 구역에 선다
  await page.evaluate(() => { const sf = window.__sf; sf.S.diff = 2; sf.startRun('TRAPS'); for (let k = 0; k < 2; k++) { sf.P.x = sf.level.exit.x; sf.P.y = sf.level.exit.y; } });
  await page.waitForFunction(() => window.__sf.run.floor === 2, null, { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => { const sf = window.__sf; sf.P.x = sf.level.exit.x; sf.P.y = sf.level.exit.y; });
  await page.waitForFunction(() => window.__sf.run.floor === 3, null, { timeout: 5000 }).catch(() => {});
  const trap = await page.evaluate(() => { const sf = window.__sf, L = sf.level; sf.ents.forEach(e => { e.hp = 0; e.st = 'dead'; });
    const i = L.trap.indexOf(1); if (i < 0) return null; Object.assign(sf.P, { x: i % L.w + .5, y: ((i / L.w) | 0) + .5, z: L.fh[i], vz: 0 }); return { floor: sf.run.floor }; });
  check(trap && trap.floor === 3, '3층에 꺼지는 바닥');
  if (trap) {
    await page.waitForFunction(() => window.__sf.run.floor === 2, null, { timeout: 5000 }).catch(() => {});
    const fell = await page.evaluate(() => { const sf = window.__sf, L = sf.level, r = L.room[Math.floor(sf.P.y) * L.w + Math.floor(sf.P.x)];
      return { floor: sf.run.floor, falls: sf.run.falls, st: sf.state, zone: r >= 0 ? L.nodes[r].zone : -1 }; });
    check(fell.floor === 2 && fell.falls === 1 && fell.st === 'play' && fell.zone === 0, `트랩 → 아래층(2층) 첫 구역으로 떨어짐 (${fell.floor}층, 구역 ${fell.zone})`);
  }
  // 정전 방: 안에 들어서면 시야(안개)가 좁아지고, 나오면 돌아온다
  await page.evaluate(() => { const sf = window.__sf; sf.startRun('DARKS'); sf.run.floor = 3; sf.P.x = sf.level.exit.x; sf.P.y = sf.level.exit.y; });
  await page.waitForFunction(() => window.__sf.run.floor === 4, null, { timeout: 5000 }).catch(() => {});
  const dn = await page.evaluate(() => { const sf = window.__sf, L = sf.level, n = L.nodes.find(n => n.dark); sf.ents.forEach(e => { e.hp = 0; e.st = 'dead'; });
    if (!n) return null; Object.assign(sf.P, { x: n.cx + 1, y: n.cy + 1, z: L.fh[(n.cy + 1) * L.w + n.cx + 1], vz: 0 }); return { x: L.start.x, y: L.start.y }; });
  check(!!dn, '4층에 정전 방');
  if (dn) {
    // 들어선 직후 .7초는 형광등이 깜빡여 안개가 4↔21을 오간다: 깜빡임이 끝나고 어두워진 뒤를 본다
    await page.waitForFunction(() => window.__sf.P.darkT <= 0 && window.__sf.fog < 6, null, { timeout: 5000 }).catch(() => {});
    const f1 = await page.evaluate(() => window.__sf.fog);
    await page.evaluate(d => { const P = window.__sf.P; P.x = d.x; P.y = d.y; }, dn);
    await page.waitForFunction(() => window.__sf.fog > 18, null, { timeout: 5000 }).catch(() => {});
    const f2 = await page.evaluate(() => window.__sf.fog);
    check(f1 < 6 && f2 > 18, `정전 방에서 시야 축소 (${f1.toFixed(1)}) → 나오면 복귀 (${f2.toFixed(1)})`);
  }

  // 방 표시: F로 지금 방에 표시, 같은 방에서 다시 누르면 지움, 복도에선 안 됨. 지도엔 표시한 방만
  await page.evaluate(() => { const sf = window.__sf; sf.S.diff = 2; sf.S.map = 1; sf.debug = false; sf.startRun('MARKS'); sf.ents.forEach(e => { e.hp = 0; e.st = 'dead'; }); });
  await page.waitForTimeout(200);
  await page.keyboard.press('KeyF'); await page.waitForTimeout(150);
  const m1 = await page.evaluate(() => Object.keys(window.__sf.run.marks[1]).length);
  await page.keyboard.press('Tab'); await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(out, 'marked-map.png') });
  await page.keyboard.press('Tab');
  await page.keyboard.press('KeyF'); await page.waitForTimeout(150);
  const m2 = await page.evaluate(() => Object.keys(window.__sf.run.marks[1]).length);
  const m3 = await page.evaluate(() => { const sf = window.__sf, L = sf.level; let i = 0; while (L.solid[i] || L.room[i] >= 0) i++;
    sf.P.x = i % L.w + .5; sf.P.y = ((i / L.w) | 0) + .5; return true; });
  await page.keyboard.press('KeyF'); await page.waitForTimeout(150);
  const m4 = await page.evaluate(() => Object.keys(window.__sf.run.marks[1]).length);
  check(m1 === 1 && m2 === 0 && m4 === 0, `방 표시: 표시 ${m1} → 다시 누르면 ${m2} → 복도에선 ${m4}`);
  // 지침: 시간이 지나면 체력이 줄고, 0이 되면 지쳐 쓰러진다
  await page.evaluate(() => { const sf = window.__sf; sf.startRun('TIRED'); sf.ents.forEach(e => { e.hp = 0; e.st = 'dead'; }); sf.P.hp = 100; });
  await page.evaluate(() => { window.__sf.P.tired = .9; });
  await page.waitForFunction(() => window.__sf.P.hp < 100, null, { timeout: 10000 }).catch(() => {});
  const hpT = await page.evaluate(() => window.__sf.P.hp);
  await page.evaluate(() => { window.__sf.P.hp = 1; window.__sf.P.tired = .99; });
  await page.waitForFunction(() => window.__sf.state === 'dead', null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const deadTxt = await page.locator('#stats').textContent();
  check(hpT < 100 && /지쳐 쓰러졌다/.test(deadTxt), `지침으로 체력 감소 (100 → ${hpT}), 0이면 지쳐 쓰러짐`);
  await page.screenshot({ path: resolve(out, 'tired.png') });

  // 저장: 층에 들어설 때 자동 저장 → 새로 열면 이어하기. 죽으면 저장이 지워진다
  await page.evaluate(() => { const sf = window.__sf; sf.S.diff = 2; sf.startRun('SAVETEST'); sf.ents.forEach(e => { e.hp = 0; e.st = 'dead'; }); sf.P.hp = 77; sf.P.x = sf.level.exit.x; sf.P.y = sf.level.exit.y; });
  await page.waitForFunction(() => window.__sf.run.floor === 2, null, { timeout: 5000 }).catch(() => {});
  await page.reload();
  await page.waitForFunction(() => window.__sf && window.__sf.state === 'title', null, { timeout: 15000 });
  const contLab = await page.locator('#items .item').first().textContent();
  await page.keyboard.press('Enter'); await page.waitForTimeout(500);
  const resumed = await page.evaluate(() => { const sf = window.__sf; return { st: sf.state, floor: sf.run.floor, seed: sf.run.seed, hp: sf.P.hp }; });
  check(/이어하기 · 2층/.test(contLab) && resumed.st === 'play' && resumed.floor === 2 && resumed.seed === 'SAVETEST' && resumed.hp >= 76,
    `이어하기: 저장된 층에서 재개 (${resumed.seed} ${resumed.floor}층, 체력 ${resumed.hp})`);
  // 새로고침 악용 방지: 주운 아이템·체력·위치가 계속 저장돼서 새로고침해도 되돌아가지 않는다
  const before = await page.evaluate(async () => { const sf = window.__sf; sf.P.hp = 50;
    const it = sf.level.items.map((t, i) => ({ ...t, i })).find(t => t.kind !== 'key');
    sf.P.x = it.x; sf.P.y = it.y; return { i: it.i, kind: it.kind }; });
  await page.waitForFunction(i => window.__sf.run.got[2].includes(i), before.i, { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => { const sf = window.__sf; sf.P.hp = 40; sf.P.x += .3; });
  await page.waitForTimeout(1500);
  const saved = await page.evaluate(() => { const P = window.__sf.P; return { hp: P.hp, x: P.x, y: P.y }; });
  await page.reload();
  await page.waitForFunction(() => window.__sf && window.__sf.state === 'title', null, { timeout: 15000 });
  await page.keyboard.press('Enter'); await page.waitForTimeout(500);
  const again = await page.evaluate(i => { const sf = window.__sf; return { hp: sf.P.hp, x: sf.P.x, y: sf.P.y, got: sf.items.find(t => t.i === i).got }; }, before.i);
  check(again.got && again.hp <= saved.hp && again.hp >= saved.hp - 2 && Math.hypot(again.x - saved.x, again.y - saved.y) < .5,
    `새로고침해도 그대로 (${before.kind} 주움 ${again.got}, 체력 ${saved.hp} → ${again.hp}, 위치 차 ${Math.hypot(again.x - saved.x, again.y - saved.y).toFixed(2)})`);
  await page.evaluate(() => { const sf = window.__sf; sf.P.hp = 1; sf.P.tired = .99; });
  await page.waitForFunction(() => window.__sf.state === 'dead', null, { timeout: 5000 }).catch(() => {});
  await page.reload();
  await page.waitForFunction(() => window.__sf && window.__sf.state === 'title', null, { timeout: 15000 });
  check(await page.locator('#items .item', { hasText: '이어하기' }).count() === 0, '죽으면 저장이 지워져 이어하기가 없다');

  // ---- 모바일: 터치 조작 + 외부 게임패드 ----
  const mctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await mctx.route('https://cdn.jsdelivr.net/npm/three@*/build/three.module.js',
    r => r.fulfill({ path: resolve(root, 'node_modules/three/build/three.module.js'), contentType: 'application/javascript' }));
  await mctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  // 가짜 블루투스 패드: window.__fakePad.connected=true 로 연결
  await mctx.addInitScript(() => {
    const fp = window.__fakePad = { connected: false, id: 'Fake BT Pad', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false })) };
    navigator.getGamepads = () => [fp.connected ? fp : null];
  });
  const m = await mctx.newPage();
  m.on('pageerror', e => errors.push('mobile: ' + e));
  m.on('console', x => { if (x.type() === 'error' && !/Failed to load resource/.test(x.text())) errors.push('mobile: ' + x.text()); });
  await m.goto('file://' + resolve(root, 'index.html'));
  await m.waitForFunction(() => window.__sf && window.__sf.state === 'title', null, { timeout: 15000 });
  await m.screenshot({ path: resolve(out, 'mobile-title.png') });
  await m.locator('#items .item').first().tap();
  await m.waitForTimeout(1800);
  check(await m.evaluate(() => window.__sf.state) === 'play', '모바일: 탭으로 새 런 시작');
  check(await m.locator('#touch').isVisible(), '모바일: 터치 컨트롤 표시');
  check(await m.locator('#touch .mark').isVisible(), '모바일: MARK 버튼 표시');
  const cdp = await mctx.newCDPSession(m);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const pos = () => m.evaluate(() => { const { P } = window.__sf; return { x: P.x, y: P.y, yaw: P.yaw, b: P.ammo.b }; });
  // 왼쪽 조이스틱을 위로 밀어 전진
  let p0 = await pos();
  await touch('touchStart', [{ x: 150, y: 260, id: 1 }]);
  for (let i = 1; i <= 5; i++) await touch('touchMove', [{ x: 150, y: 260 - i * 12, id: 1 }]);
  await m.waitForTimeout(600);
  let p1 = await pos();
  check(Math.hypot(p1.x - p0.x, p1.y - p0.y) > 0.3, `모바일: 조이스틱으로 이동 (${Math.hypot(p1.x - p0.x, p1.y - p0.y).toFixed(2)} 타일)`);
  await m.screenshot({ path: resolve(out, 'mobile-play.png') });
  // 조이스틱을 누른 채 오른쪽 드래그로 회전 (멀티터치)
  await touch('touchStart', [{ x: 150, y: 200, id: 1 }, { x: 520, y: 150, id: 2 }]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x: 150, y: 200, id: 1 }, { x: 520 - i * 20, y: 150, id: 2 }]);
  await touch('touchEnd', []);
  await m.waitForTimeout(100);
  p1 = await pos();
  check(Math.abs(p1.yaw - p0.yaw) > 0.2, `모바일: 드래그로 회전 (${(p1.yaw - p0.yaw).toFixed(2)} rad)`);
  // FIRE 버튼
  const fb = await m.locator('#touch .fire').boundingBox();
  await touch('touchStart', [{ x: fb.x + fb.width / 2, y: fb.y + fb.height / 2, id: 3 }]);
  await m.waitForTimeout(400);
  await touch('touchEnd', []);
  const p2 = await pos();
  check(p2.b < p1.b, `모바일: FIRE 버튼으로 사격 (총알 ${p1.b} → ${p2.b})`);
  // 일시정지 버튼 → 메뉴, 계속하기
  const pb = await m.locator('#touch .tpause').boundingBox();
  await touch('touchStart', [{ x: pb.x + 20, y: pb.y + 20, id: 4 }]); await touch('touchEnd', []);
  await m.waitForTimeout(150);
  check(await m.evaluate(() => window.__sf.state) === 'pause', '모바일: II 버튼으로 일시정지');
  await m.locator('#items .item').first().tap(); await m.waitForTimeout(150);
  check(await m.evaluate(() => window.__sf.state) === 'play', '모바일: 탭으로 계속하기');
  // 설정에서 조이스틱 좌우 = 회전(둠식)으로 바꾸고 조이스틱 오른쪽 → 제자리 회전
  await touch('touchStart', [{ x: pb.x + 20, y: pb.y + 20, id: 6 }]); await touch('touchEnd', []);
  await m.waitForTimeout(150);
  const row = m.locator('#items .item', { hasText: '조이스틱 좌우' });
  await row.locator('.arr').last().tap();
  check((await row.textContent()).includes('회전'), '모바일: 설정에서 조이스틱 모드를 회전으로');
  await m.locator('#items .item').first().tap(); await m.waitForTimeout(150);
  p0 = await pos();
  await touch('touchStart', [{ x: 150, y: 260, id: 7 }]);
  for (let i = 1; i <= 5; i++) await touch('touchMove', [{ x: 150 + i * 12, y: 260, id: 7 }]);
  await m.waitForTimeout(500);
  await touch('touchEnd', []);
  p1 = await pos();
  check(p1.yaw - p0.yaw < -0.5 && Math.hypot(p1.x - p0.x, p1.y - p0.y) < 0.2, `모바일 둠식: 조이스틱 오른쪽 = 오른쪽 회전 (${(p1.yaw - p0.yaw).toFixed(2)} rad, 이동 ${Math.hypot(p1.x - p0.x, p1.y - p0.y).toFixed(2)})`);
  p0 = p1;
  await touch('touchStart', [{ x: 150, y: 260, id: 8 }]);
  for (let i = 1; i <= 5; i++) await touch('touchMove', [{ x: 150, y: 260 - i * 12, id: 8 }]);
  await m.waitForTimeout(500);
  await touch('touchEnd', []);
  p1 = await pos();
  check(Math.hypot(p1.x - p0.x, p1.y - p0.y) > 0.3, '모바일 둠식: 조이스틱 위 = 전진');
  // 외부 패드 연결 → 스틱 입력 시 터치 UI 숨김, 패드로 이동
  await m.evaluate(() => { const { P, level } = window.__sf; P.x = level.start.x; P.y = level.start.y; P.yaw = level.start.yaw; P.vx = P.vy = 0; });   // 벽을 보고 있지 않게
  p0 = await pos();
  await m.evaluate(() => { window.__fakePad.connected = true; window.__fakePad.axes[1] = -1; });
  await m.waitForTimeout(500);
  await m.evaluate(() => { window.__fakePad.axes[1] = 0; });
  p1 = await pos();
  check(Math.hypot(p1.x - p0.x, p1.y - p0.y) > 0.3, '모바일: 외부 패드로 이동');
  check(!(await m.locator('#touch').isVisible()), '모바일: 패드 사용 중 터치 UI 숨김');
  await touch('touchStart', [{ x: 600, y: 120, id: 5 }]); await touch('touchEnd', []);
  await m.waitForTimeout(100);
  check(await m.locator('#touch').isVisible(), '모바일: 화면을 만지면 터치 UI 복귀');
  // 모바일: 시드 칸을 탭해 입력하고 엔터로 시작 (탭하자마자 포커스가 풀리던 버그)
  await m.goto('file://' + resolve(root, 'index.html'));
  await m.waitForFunction(() => window.__sf && window.__sf.state === 'title', null, { timeout: 15000 });
  await m.locator('#items input').tap(); await m.waitForTimeout(100);
  await m.keyboard.type('TOUCHSEED'); await m.keyboard.press('Enter'); await m.waitForTimeout(400);
  check(await m.evaluate(() => window.__sf.state === 'play' && window.__sf.run.seed === 'TOUCHSEED'), '모바일: 시드 칸 탭 → 입력 → 엔터로 시작');
  await mctx.close();

  check(errors.length === 0, `콘솔/페이지 에러 없음 (${errors.length})`);
  errors.slice(0, 10).forEach(e => console.log('   - ' + e));
} catch (e) {
  check(false, '예외: ' + e.message);
} finally {
  await browser.close();
}
console.log(failures.length ? `\n실패 ${failures.length}건` : '\n모두 통과');
process.exit(failures.length ? 1 : 0);
