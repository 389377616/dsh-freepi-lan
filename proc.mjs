// 跨平台进程工具：判断某个 pid 是不是我们要的那个进程。
//
// 为什么不能只靠 process.kill(pid, 0)：
//   pid 会被系统复用。旧守护进程退出后，这个 pid 可能被别的程序占走，
//   单看「活着」会误判成守护进程还在，于是不再启动新的 —— 反代就彻底没了。
//
// 所以三平台各自读一份「命令行」来做身份确认：
//   Linux / Android : /proc/<pid>/cmdline（\0 分隔）
//   macOS           : ps -o command= -p <pid>
//   Windows         : wmic / PowerShell 取 CommandLine
// 全都拿不到时，退化成「端口能连上就算在岗」，宁可多起一个也不让反代缺失。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { PLATFORM, IS_WIN, IS_MAC } from './paths.mjs'

/** pid 是否存活（不做身份判断）。 */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM = 进程在，但没权限发信号，仍算活着
    return e.code === 'EPERM'
  }
}

/** 读取某个 pid 的命令行，拿不到返回空串。 */
export function processCommandLine(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return ''

  // Linux / Android / 大部分 proot 环境
  if (PLATFORM === 'linux' || PLATFORM === 'android') {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ')
    } catch { /* 继续往下试 */ }
  }

  // macOS：ps 比 sysctl 好调用
  if (IS_MAC) {
    try {
      return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
        encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch { /* 继续 */ }
  }

  // Windows：wmic 在 Win11 被移除，优先 PowerShell
  if (IS_WIN) {
    const attempts = [
      () => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
        { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }),
      () => execFileSync('wmic', ['process', 'where', `ProcessId=${pid}`, 'get', 'CommandLine', '/value'],
        { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }),
    ]
    for (const run of attempts) {
      try {
        const out = String(run() || '').trim()
        if (out !== '') return out.replace(/^CommandLine=/, '').trim()
      } catch { /* 换下一种 */ }
    }
  }

  return ''
}

/** pid 存活且命令行里含关键词。关键词为空时只判存活。 */
export function pidMatches(pid, keyword) {
  if (!pidAlive(pid)) return false
  if (!keyword) return true
  const cmd = processCommandLine(pid)
  // 读不到命令行时不做否定判断，避免把正常进程误杀/重复拉起
  if (cmd === '') return true
  return cmd.includes(keyword)
}

/** TCP 探测端口是否有人监听。 */
export function portOpen(port, host = '127.0.0.1', timeout = 1200) {
  return new Promise((resolve) => {
    const socket = connect({ port, host })
    const finish = (ok) => { socket.destroy(); resolve(ok) }
    socket.setTimeout(timeout)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}
