// pnpm lockfile 自指声明的解析与修复（纯函数 + 极简 tar 解包，可离线单测）。
// guard.mjs 调用；无第三方依赖。
//
// 背景（Android dsh-go web profile，2027-01-01 现场）：nodeLinker=hoisted 的
// profile 里本插件以 file: tgz / link: 目录形态安装，升级/卸载中断会把
// pnpm-lock.yaml importer 记录的 version 锁在半路，最毒的形态是
// `version: link:node_modules/dsh-freepi-lan`——指向 importer 的 node_modules
// 条目自身。此后任何 headless install 读到它，建链阶段 target == 链接路径自身
// → `Symlink path is the same as the target path` → lockfile 不更新 → 整个
// profile 的 add / remove / update 全部死锁（实测 2027-01-01，pnpm 11.28.5）。
// 0.4.34 的 healLockfile 是死代码：正则按「key 行下一行就是 link: 值」写，
// pnpm v11 importer 是 specifier/version 两行布局，永远匹配不上；就算匹配上，
// 从 node_modules 内真实目录启动的 guard 写回 `link:${HERE}` 也恰好等于自指值
// 本身（空转修复）。
//
// 修复策略（实测校准过的写回值，全部落在 node_modules 之外）：
//  A. specifier 指向本插件 tgz 且 tgz 文件还在 → version 直接写成 pnpm 自己的
//     成功态 `file:<tgz 相对路径>`（实验：hoisted 下 file: tgz 安装成功的
//     lockfile version 就是这个形态，无自指），pnpm 无需任何特殊处理；
//  B. 否则把插件真实目录（或 node_modules 条目本体）复制到
//     <profile>/local-pkgs/<pkg>，version 写 `link:local-pkgs/<pkg>`；
//     specifier 仅在自身也解析进条目内部（必然中毒）时改写为 file: 形态。
import { gunzipSync } from 'node:zlib'
import { cpSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * 在 lockfile 文本里定位本插件的 importer 记录。
 *
 * 真实布局（pnpm v9/v11，实测）：
 *   importers:
 *
 *     .:
 *       dependencies:
 *         dsh-freepi-lan:
 *           specifier: file:./local-tarballs/...tgz
 *           version: link:node_modules/dsh-freepi-lan
 * key 行有缩进（root importer 下 6 空格），后面跟着 specifier/version 两行。
 * packages / snapshots 段的同名 key 都带 @版本后缀（`  dsh-freepi-lan@1.0.0:`），
 * 不会撞上；其它包的依赖清单是「key: 值」单行内联形态，也不会撞上。
 * 已知边界：pnpm workspace 的嵌套 importer 记录与 root importer 形态相同，
 * 无法用缩进区分——本插件只守护 dsh profile（从不使用 workspace），可接受；
 * 相对路径基准一律按 profile 目录（root importer）计算。
 * 返回所有命中记录（含字段行号），一个都没有返回 []。
 */
export function locateRecords(text, pkg) {
  const keyRe = new RegExp(`^(\\s+)${escapeRe(pkg)}:\\s*$`)
  const lines = text.split('\n')
  const found = []
  for (let i = 0; i < lines.length; i++) {
    const m = keyRe.exec(lines[i])
    if (!m) continue
    let j = i + 1
    while (j < lines.length && lines[j].trim() === '') j++
    if (j >= lines.length) continue
    const first = lines[j]
    const childIndent = first.slice(0, first.length - first.trimStart().length)
    if (childIndent.length <= m[1].length) continue // 子行必须更深
    const fields = {}
    let k = j
    for (; k < lines.length; k++) {
      const line = lines[k]
      if (line.trim() === '') break
      const ind = line.slice(0, line.length - line.trimStart().length)
      if (ind.length < childIndent.length) break
      if (ind.length > childIndent.length) continue // 嵌套段跳过
      const idx = line.indexOf(':')
      if (idx < 0) break
      const name = line.slice(0, idx).trim()
      if (!(name in fields)) fields[name] = { line: k, value: line.slice(idx + 1).trim() }
    }
    found.push({ keyLine: i, indent: m[1], childIndent, fields })
  }
  return found
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 版本值是否自指/嵌套：link: 目标落在 node_modules 条目自身或与其互相嵌套。 */
export function isSelfReferential(value, base, LINK) {
  if (typeof value !== 'string' || !value.startsWith('link:')) return false
  const raw = value.slice(5).trim()
  if (raw === '') return false
  const target = isAbsolute(raw) ? resolve(raw) : resolve(join(base, raw))
  const linkAbs = resolve(LINK)
  return target === linkAbs ||
    target.startsWith(linkAbs + sep) ||
    linkAbs.startsWith(target + sep)
}

/**
 * 修复决策。返回 { action: 'none', reason } 或
 * { action: 'relink', newVersion, newSpecifier, via, reason }。
 * via: 'tarball'（写回 pnpm 成功态 file: 形态）| 'local-pkgs'（复制稳定副本）。
 */
export function healDecision(fields, HERE, LINK, PROFILE_DIR, PKG, localDirName = 'local-pkgs') {
  const version = fields.version?.value ?? ''
  if (!isSelfReferential(version, PROFILE_DIR, LINK)) {
    return { action: 'none', reason: 'version 非 link: 或目标不在条目自身/内部，放行' }
  }
  const base = resolve(PROFILE_DIR) // root importer 的相对路径基准
  const linkAbs = resolve(LINK)
  const spec = fields.specifier?.value ?? ''

  // 路径 A：specifier 指向本插件 tgz 且文件在场 → 写回 pnpm 成功态。
  if (spec.startsWith('file:')) {
    const rel = spec.slice(5).trim()
    const tarball = isAbsolute(rel) ? resolve(rel) : resolve(join(base, rel))
    const name = tarball.split(/[\\/]/).pop() || ''
    const stem = name.replace(/\.tgz$/i, '')
    const looksOurs = stem === PKG || stem.startsWith(`${PKG}-`)
    if (looksOurs) {
      try { if (statSync(tarball).isFile()) {
        const relPosix = relative(base, tarball).split(sep).join('/')
        return {
          action: 'relink',
          via: 'tarball',
          newVersion: `file:${relPosix}`,
          newSpecifier: spec,
          reason: `version 自指（${version}），写回 pnpm 成功态 file:${relPosix}`,
        }
      } } catch { /* tgz 不在场，走 B */ }
    }
  }

  // 路径 B：复制稳定副本到 local-pkgs（node_modules 之外），写回 link:。
  const stable = chooseStableLocation(HERE, LINK, base, PKG, localDirName)
  if (!stable) return { action: 'none', reason: 'tgz 不在场且无可复制的真实目录，保守不动' }
  const rel = relative(base, stable).split(sep).join('/')
  // specifier 默认尊重原样（package.json 是市场/用户的领地）；仅当 specifier 自己
  // 也解析进条目内部（历史 link: 自指回写残留，pnpm 重装必然原路中毒）时一并改写。
  const specPath = spec.startsWith('file:') || spec.startsWith('link:')
    ? (isAbsolute(spec.slice(5)) ? resolve(spec.slice(5)) : resolve(join(base, spec.slice(5))))
    : null
  const specPoison = specPath !== null &&
    (specPath === linkAbs || specPath.startsWith(linkAbs + sep) || linkAbs.startsWith(specPath + sep))
  return {
    action: 'relink',
    via: 'local-pkgs',
    newVersion: `link:${rel}`,
    newSpecifier: specPoison ? `file:./${rel}` : spec,
    reason: `version 自指（${version}），改指稳定目录 local-pkgs`,
  }
}

/**
 * 稳定位置（node_modules 之外）：优先复用已存在的 local-pkgs 副本；
 * 没有就从 HERE（若与条目不同）或 node_modules 条目本体复制一份。
 * 都不可用返回 null。复制排除 .uninstall-requested（墓碑不跟副本走）。
 */
export function chooseStableLocation(HERE, LINK, PROFILE_DIR, PKG, localDirName = 'local-pkgs') {
  const target = join(PROFILE_DIR, localDirName, PKG)
  try { if (statSync(target).isDirectory()) return target } catch { /* 不在位 */ }

  const sources = [HERE, LINK]
    .map((dir) => resolve(dir))
    .filter((dir, i, list) => list.indexOf(dir) === i) // HERE===LINK 时只试一次
  for (const src of sources) {
    try {
      if (!statSync(src).isDirectory()) continue
      mkdirSync(join(PROFILE_DIR, localDirName), { recursive: true })
      cpSync(src, target, {
        recursive: true,
        force: true,
        // 源可能是 junction / symlink（Windows junction 条目、dsh-go 的 symlink
        // 条目）：默认 cpSync 会试图「重建链接」而 EPERM，必须解引用复制内容。
        dereference: true,
        filter: (file) => !file.endsWith('.uninstall-requested'),
      })
      // 复制结果必须像回事，否则当失败处理（防半截副本祸害后续 link: 声明）
      if (!statSync(join(target, 'package.json')).isFile()) throw new Error('copy incomplete')
      return target
    } catch { /* 源不可读/复制失败，试下一个 */ }
  }
  return null
}

/**
 * 把决策写进文本：只动 specifier / version 两个字段的行，保持原有缩进与
 * 其它行字节级不动（lockfile 是 pnpm 的地盘，动得越少越安全）。
 * 值已是目标值时跳过（幂等）；保留行尾 \r（CRLF 不弄乱）。
 */
export function applyHeal(text, location, decision) {
  if (location === null || decision.action !== 'relink') return text
  const lines = text.split('\n')
  const patch = [
    ['specifier', decision.newSpecifier],
    ['version', decision.newVersion],
  ]
  let touched = false
  for (const [name, value] of patch) {
    const field = location.fields[name]
    if (!field || field.value === value) continue
    const ind = location.childIndent ?? location.indent ?? '' // 字段行缩进 ≠ key 行缩进
    const re = new RegExp(`^(${escapeRe(ind)}${name}:\\s*)([^\\r\\n]*)(\\r?)$`)
    const line = lines[field.line]
    if (re.test(line)) {
      lines[field.line] = line.replace(re, (_m, p1, _p2, p3) => p1 + value + p3)
      touched = true
    }
  }
  return touched ? lines.join('\n') : text
}

/* ── 极简 .tgz 解包（tarball 恢复路径用）───────────────────── */

/**
 * 把 npm pack 产出的 .tgz 解到 destDir（自动剥掉根目录 package/ 前缀）。
 * @param tgzBuf readFileSync(tgzPath) 读入的原始字节。
 * 只认常规文件/目录；GNU longname（L）与 pax（x/g）头按规范跳过或取 path 覆盖。
 * 任何解不开的情况抛错，由调用方兜底。
 */
export function extractTarball(tgzBuf, destDir) {
  const buf = gunzipSync(tgzBuf)
  const entries = []
  let off = 0
  let longName = null
  let paxPath = null
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512)
    if (header.every((b) => b === 0)) { off += 512; continue } // 两段全零块 = 结束
    const nameField = longName ?? paxPath ?? readCString(header, 0, 100)
    const size = parseInt(readCString(header, 124, 12).replace(/[^0-9]/g, ''), 8) || 0
    const type = String.fromCharCode(header[156] || 48)
    const body = buf.subarray(off + 512, off + 512 + size)
    off += 512 + Math.ceil(size / 512) * 512
    if (type === 'L') { longName = readCString(body, 0, body.length); paxPath = null; continue }
    if (type === 'x' || type === 'g') {
      longName = null
      const m = /(?:^|\n)\d+ path=([^\n]*)/.exec(body.toString('utf8'))
      paxPath = type === 'x' && m ? m[1] : null
      continue
    }
    longName = null
    paxPath = null
    if (type !== '0' && type !== '\0' && type !== '5') continue // 硬链/软链/设备等跳过
    const clean = normalizeEntryPath(nameField)
    if (!clean) continue
    entries.push({ path: clean, dir: type === '5', body })
  }
  for (const e of entries) {
    const dest = join(destDir, e.path)
    if (e.dir) { mkdirSync(dest, { recursive: true }); continue }
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, e.body)
  }
  return entries.length
}

function readCString(buf, start, max) {
  let end = start
  const limit = Math.min(start + max, buf.length)
  while (end < limit && buf[end] !== 0) end++
  return buf.subarray(start, end).toString('utf8').replace(/\r?\n$/, '')
}

/** 剥掉 tgz 的根目录（npm pack 统一是 package/），拒绝路径穿越。 */
function normalizeEntryPath(raw) {
  const p = String(raw).replace(/\\/g, '/')
  const parts = p.split('/').filter((s) => s !== '' && s !== '.')
  if (parts[0] === 'package') parts.shift()
  else if (parts[0] === '..' || /^[a-zA-Z]:/.test(parts[0] || '')) return null
  if (parts.length === 0) return null
  if (parts.includes('..')) return null
  return parts.join('/')
}

/** 列目录（测试用辅助）：递归展平相对路径。 */
export function listFilesRecursive(dir, prefix = '') {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    try {
      if (statSync(full).isDirectory()) out.push(...listFilesRecursive(full, rel))
      else out.push(rel)
    } catch { /* 忽略不可读 */ }
  }
  return out.sort()
}
