// lockfile-heal.mjs 单元测试（离线，无网络、无 pnpm 依赖）。
// 覆盖 0.4.34 三处残留缺陷的对应面：
//  1. v11 两行布局能定位（0.4.34 正则匹配不到 → 死代码）
//  2. 自指值不再写回自指（0.4.34 条目形态下 link:${HERE} === 自指值 → 空转）
//  3. packages/snapshots 段的 `pkg@x.y.z:` 不误命中
// 另覆盖 tarball 成功态写回、local-pkgs 回退、spec 不误伤、CRLF、幂等。
// 运行：node test-lockfile-heal.mjs
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  applyHeal, chooseStableLocation, extractTarball, healDecision,
  isSelfReferential, listFilesRecursive, locateRecords,
} from './lockfile-heal.mjs'

const PKG = 'dsh-freepi-lan'
const LINK = resolve(join(mkdtempSync(join(tmpdir(), 'fp-heal-')), 'node_modules', PKG))
const PROFILE = resolve(LINK, '..', '..')
let pass = 0
let fail = 0
const fails = []

function check(name, fn) {
  try {
    fn()
    pass++
    console.log(`  [OK] ${name}`)
  } catch (e) {
    fail++
    fails.push(`${name}: ${e.message}`)
    console.log(`  [X]  ${name}: ${e.message}`)
  }
}

// 真实 v11 lockfile 片段（实验 1/2 校准；6 空格缩进记录 + 两行 specifier/version）
const V11_IMPORTER = [
  'lockfileVersion: \'9.0\'',
  '',
  'settings:',
  '  autoInstallPeers: true',
  '',
  'importers:',
  '',
  '  .:',
  '    dependencies:',
  '      dsh-freepi-lan:',
  '        specifier: file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz',
  '        version: link:node_modules/dsh-freepi-lan',
  '      dsh-narrator:',
  '        specifier: file:./local-tarballs/dsh-narrator-1.0.0.tgz',
  '        version: file:local-tarballs/dsh-narrator-1.0.0.tgz',
  '',
  'packages:',
  '',
  '  dsh-freepi-lan@file:local-tarballs/dsh-freepi-lan-0.4.34.tgz:',
  '    resolution: {integrity: sha512-XXX}',
  '',
  'snapshots:',
  '',
  '  dsh-narrator@file:local-tarballs/dsh-narrator-1.0.0.tgz: {}',
  '',
].join('\n')

check('v11 两行布局：locateRecords 命中且字段齐全', () => {
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  assert.ok(rec, '记录没找到')
  assert.equal(rec.fields.specifier.value, 'file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz')
  assert.equal(rec.fields.version.value, 'link:node_modules/dsh-freepi-lan')
  assert.equal(rec.indent, '      ')
})

check('packages/snapshots 段的 pkg@ver: key 不误命中', () => {
  const recs = locateRecords(V11_IMPORTER, 'dsh-narrator') // 该包只有 importer 记录
  assert.equal(recs.length, 1)
  assert.equal(recs[0].keyLine, 12)
})

check('isSelfReferential：条目自身与嵌套都算，其它放行', () => {
  assert.ok(isSelfReferential('link:node_modules/dsh-freepi-lan', PROFILE, LINK))
  assert.ok(isSelfReferential('link:node_modules/dsh-freepi-lan/sub', PROFILE, LINK))
  assert.ok(isSelfReferential('link:node_modules', PROFILE, LINK)) // 条目是 link 目标的祖先
  assert.ok(!isSelfReferential('link:local-pkgs/dsh-freepi-lan', PROFILE, LINK))
  assert.ok(!isSelfReferential('file:local-tarballs/dsh-freepi-lan-0.4.34.tgz', PROFILE, LINK))
  assert.ok(!isSelfReferential('0.4.34', PROFILE, LINK))
})

check('决策 A：tarball 在场 → 写回 pnpm 成功态 file: 形态', () => {
  const tgz = join(PROFILE, 'local-tarballs', `${PKG}-0.4.34.tgz`)
  mkdirSync(join(PROFILE, 'local-tarballs'), { recursive: true })
  writeFileSync(tgz, 'dummy')
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  const d = healDecision(rec.fields, resolve(PROFILE, 'elsewhere'), LINK, PROFILE, PKG)
  assert.equal(d.action, 'relink')
  assert.equal(d.via, 'tarball')
  assert.equal(d.newVersion, 'file:local-tarballs/dsh-freepi-lan-0.4.34.tgz')
  assert.equal(d.newSpecifier, 'file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz')
  rmSync(join(PROFILE, 'local-tarballs'), { recursive: true, force: true })
})

check('决策 A 不误伤：别人的 tgz（名字不含本插件名）不认', () => {
  const tgz = join(PROFILE, 'local-tarballs', 'other-pkg-1.0.0.tgz')
  mkdirSync(join(PROFILE, 'local-tarballs'), { recursive: true })
  writeFileSync(tgz, 'dummy')
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  // 我们的 tgz 不在场 + 真实目录也缺席 → 保守不动（不会把别人的 tgz 当我们的写回）
  const d = healDecision(rec.fields, join(PROFILE, 'definitely-missing'), LINK, PROFILE, PKG)
  assert.equal(d.action, 'none')
  rmSync(join(PROFILE, 'local-tarballs'), { recursive: true, force: true })
})

check('决策 B：无 tarball → 复制真实目录到 local-pkgs 并写回 link:', () => {
  const HERE = join(PROFILE, 'elsewhere-freepi')
  mkdirSync(HERE, { recursive: true })
  writeFileSync(join(HERE, 'package.json'), JSON.stringify({ name: PKG, version: '0.4.34' }))
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  const d = healDecision(rec.fields, HERE, LINK, PROFILE, PKG)
  assert.equal(d.action, 'relink')
  assert.equal(d.via, 'local-pkgs')
  assert.equal(d.newVersion, 'link:local-pkgs/dsh-freepi-lan')
  assert.ok(existsSync(join(PROFILE, 'local-pkgs', PKG, 'package.json')))
  rmSync(join(PROFILE, 'local-pkgs'), { recursive: true, force: true })
  rmSync(HERE, { recursive: true, force: true })
})

check('决策 B：specifier 也中毒（link: 自指历史残留）时一并改写为 file: 副本', () => {
  const HERE = join(PROFILE, 'elsewhere-freepi')
  mkdirSync(HERE, { recursive: true })
  writeFileSync(join(HERE, 'package.json'), JSON.stringify({ name: PKG, version: '0.4.34' }))
  const text = V11_IMPORTER.replace(
    'specifier: file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz',
    'specifier: link:node_modules/dsh-freepi-lan',
  )
  const [rec] = locateRecords(text, PKG)
  const d = healDecision(rec.fields, HERE, LINK, PROFILE, PKG)
  assert.equal(d.action, 'relink')
  assert.equal(d.newSpecifier, 'file:./local-pkgs/dsh-freepi-lan')
  rmSync(join(PROFILE, 'local-pkgs'), { recursive: true, force: true })
  rmSync(HERE, { recursive: true, force: true })
})

check('非自指 link:（指向 node_modules 之外）放行不动', () => {
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  const d = healDecision(
    { ...rec.fields, version: { line: rec.fields.version.line, value: 'link:local-pkgs/dsh-freepi-lan' } },
    resolve(PROFILE, 'elsewhere'), LINK, PROFILE, PKG,
  )
  assert.equal(d.action, 'none')
})

check(' HERE 不存在且条目缺席 → 保守不动（修复不能凭空造目录）', () => {
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  const d = healDecision(rec.fields, join(PROFILE, 'definitely-missing'), LINK, PROFILE, PKG)
  assert.equal(d.action, 'none')
})

check('applyHeal：只动 specifier/version 两行，其余字节不动', () => {
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  const d = {
    action: 'relink', via: 'tarball',
    newVersion: 'file:local-tarballs/dsh-freepi-lan-0.4.34.tgz',
    newSpecifier: 'file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz',
  }
  const out = applyHeal(V11_IMPORTER, rec, d)
  const before = V11_IMPORTER.split('\n')
  const after = out.split('\n')
  assert.equal(after.length, before.length)
  for (let i = 0; i < before.length; i++) {
    if (i === 10 || i === 11) continue
    assert.equal(after[i], before[i], `第 ${i + 1} 行被意外改动`)
  }
  assert.equal(after[11], '        version: file:local-tarballs/dsh-freepi-lan-0.4.34.tgz')
})

check('applyHeal：幂等（已是目标值时原文返回）', () => {
  const [rec] = locateRecords(V11_IMPORTER, PKG)
  const healed = applyHeal(V11_IMPORTER, rec, {
    action: 'relink', via: 'tarball',
    newVersion: 'file:local-tarballs/dsh-freepi-lan-0.4.34.tgz',
    newSpecifier: 'file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz',
  })
  assert.equal(applyHeal(healed, locateRecords(healed, PKG)[0], {
    action: 'relink', via: 'tarball',
    newVersion: 'file:local-tarballs/dsh-freepi-lan-0.4.34.tgz',
    newSpecifier: 'file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz',
  }), healed)
})

check('CRLF 文件：替换保住 \\r，不弄乱行尾', () => {
  const crlf = V11_IMPORTER.replace(/\n/g, '\r\n')
  const [rec] = locateRecords(crlf, PKG)
  const out = applyHeal(crlf, rec, {
    action: 'relink', via: 'tarball',
    newVersion: 'file:local-tarballs/dsh-freepi-lan-0.4.34.tgz',
    newSpecifier: 'file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz',
  })
  assert.ok(out.includes('version: file:local-tarballs/dsh-freepi-lan-0.4.34.tgz\r\n'))
  assert.ok(!out.includes('0.4.34.tgz\r\n        version: link:'))
})

check('extractTarball：解包真实 npm pack tgz，剥 package/ 前缀', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fp-tgz-'))
  const pkgDir = join(tmp, 'build', 'package')
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), '{"name":"x","version":"1.0.0"}')
  mkdirSync(join(pkgDir, 'lib'), { recursive: true })
  writeFileSync(join(pkgDir, 'lib', 'a.js'), 'hi')
  // 用系统 tar 造一个真实 tgz（Windows 10+ 自带 bsdtar）
  execSync(`tar -czf "${join(tmp, 'x.tgz')}" -C "${join(tmp, 'build')}" package`)
  const dest = join(tmp, 'out')
  const n = extractTarball(readFileSync(join(tmp, 'x.tgz')), dest)
  assert.ok(n >= 2, `解包条目过少：${n}`)
  assert.equal(JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8')).name, 'x')
  assert.ok(existsSync(join(dest, 'lib', 'a.js')))
  rmSync(tmp, { recursive: true, force: true })
})

check('chooseStableLocation：HERE 缺席时回退条目本体复制', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fp-stable-'))
  const profile = join(tmp, 'profile')
  const link = join(profile, 'node_modules', PKG)
  mkdirSync(link, { recursive: true })
  writeFileSync(join(link, 'package.json'), '{"name":"dsh-freepi-lan","version":"0.4.34"}')
  const got = chooseStableLocation(join(tmp, 'gone'), link, profile, PKG)
  assert.equal(resolve(got), resolve(join(profile, 'local-pkgs', PKG)))
  assert.ok(existsSync(join(got, 'package.json')))
  rmSync(tmp, { recursive: true, force: true })
})

check('listFilesRecursive（导出辅助）行为正常', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fp-ls-'))
  mkdirSync(join(tmp, 'a'), { recursive: true })
  writeFileSync(join(tmp, 'a', 'x.txt'), '1')
  writeFileSync(join(tmp, 'y.txt'), '2')
  assert.deepEqual(listFilesRecursive(tmp), ['a/x.txt', 'y.txt'])
  rmSync(tmp, { recursive: true, force: true })
})

console.log(`\n单元测试：${pass} 过，${fail} 败`)
if (fail > 0) {
  console.log(fails.map((s) => `  - ${s}`).join('\n'))
  process.exit(1)
}
