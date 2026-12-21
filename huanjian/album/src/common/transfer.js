// 环间相册 · 手机→手环 传输协议（手环端）
//
// 协议（手机把 JPEG 切成 base64 分片，逐帧发 JSON 字符串）：
//   {v:1,k:'begin',name:'a.jpg',size:123456,total:9,w:212,h:377,title:'春日樱花',id:'x1'}
//   {v:1,k:'chunk',seq:0,data:'<base64>'}
//   {v:1,k:'end'}
//   {v:1,k:'abort'}
// 手环回执：
//   {v:1,k:'ready',name:'a.jpg',seq:-1}
//   {v:1,k:'ack',seq:n,got:bytes}   分片已落盘
//   {v:1,k:'done',name:'a.jpg',bytes:n}
//   {v:1,k:'err',code:'...'}
//   {v:1,k:'hello',st:'ready'}  连接建立后主动打招呼
//   {v:1,k:'pong',t:n}          应答手机的 ping
//
// 这样设计的原因：
// 1) interconnect 的 send 只保证「一帧一条消息」，不保证 ffi 能收 Buffer，
//    全部走 UTF-8 字符串最稳；base64 膨胀 33%，手环蓝牙带宽够用。
// 2) 每片落盘后回 ack，手机按 ack 推进，蓝牙抖动重发不会写坏文件。
// 3) 先写 <name>.part，校验 size 通过才 rename 成正式 JPEG，
//    半截文件永远不会被相册扫到。

export const PROTO_V = 1
// Vela 各固件对「应用私有目录」的写法不统一，真机上哪一个能写要探测。
// internal://app 是官方私有目录；files/cache 是部分固件才认的别名。
export const DIR_BASES = ['internal://app', 'internal://files', 'internal://cache']
export const ALBUM_DIR = DIR_BASES[0]
export const PART_SUFFIX = '.part'
export const PROBE_MARK = '_wprobe'

// 当前实际可写的根。ensureDir 探测成功后改成能写的那一个，全模块共用。
let dirBase = ALBUM_DIR
// 探针成功一次就记住：每张重探要白等几轮超时，手机 4 s 等不到 ready 就当丢帧整张重发。
let dirOk = false

export function albumDir() { return dirBase }
// 只给冒烟测试用：清掉探针缓存，让每条用例都从「没探过」开始
export function resetDirCache() { dirOk = false; dirBase = ALBUM_DIR }
// 读到 index.json 的根就是真照片所在的根，钉死它
export function setBase(b) { if (b) dirBase = b }
export function indexUri() { return dirBase + '/index.json' }
export function partUri(name) { return dirBase + '/' + name + PART_SUFFIX }
export function fileUri(name) { return dirBase + '/' + name }

// 真机报错只有一句 write-throw，看不出到底哪一步炸的：
// 把同步异常原文截断塞进 err.code，手机日志里能直接看到原因。
function why(e) {
  let m = ''
  try {
    m = (e && (e.message || e.msg)) || String(e || '')
  } catch (x) {
    m = ''
  }
  m = String(m).replace(/[^A-Za-z0-9 ._:\/-]/g, '').substring(0, 42)
  return m ? ':' + m : ''
}

// base64 -> Uint8Array（手环端没有 atob，自己实现）
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const REV = (function () {
  const t = {}
  for (let i = 0; i < B64.length; i++) t[B64.charAt(i)] = i
  return t
})()

export function b64decode(str) {
  const s = String(str || '')
  let len = s.length
  while (len > 0 && s.charAt(len - 1) === '=') len--
  const out = new Uint8Array(Math.floor(len * 3 / 4) + 2)
  let o = 0
  let buf = 0
  let bits = 0
  for (let i = 0; i < len; i++) {
    const v = REV[s.charAt(i)]
    if (v === undefined) continue
    buf = (buf << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[o++] = (buf >> bits) & 0xff
    }
  }
  return out.subarray(0, o)
}

export function b64encode(bytes) {
  const a = bytes || []
  let out = ''
  for (let i = 0; i < a.length; i += 3) {
    const b0 = a[i] & 0xff
    const b1 = i + 1 < a.length ? (a[i + 1] & 0xff) : 0
    const b2 = i + 2 < a.length ? (a[i + 2] & 0xff) : 0
    const n = (b0 << 16) | (b1 << 8) | b2
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
    out += i + 1 < a.length ? B64.charAt((n >> 6) & 63) : '='
    out += i + 2 < a.length ? B64.charAt(n & 63) : '='
  }
  return out
}

// 只接受纯文件名，挡掉 ../ 之类的路径穿越
export function safeName(name) {
  let n = String(name || '').replace(/\\/g, '/')
  const cut = n.lastIndexOf('/')
  if (cut >= 0) n = n.substring(cut + 1)
  n = n.replace(/[^A-Za-z0-9._-]/g, '_')
  if (!n || n === '.' || n === '..') return ''
  if (n.length > 64) n = n.substring(n.length - 64)
  return n
}

// 解析一帧；非法返回 null
export function parseFrame(raw) {
  let o = raw
  if (typeof o === 'string') {
    try {
      o = JSON.parse(o)
    } catch (e) {
      return null
    }
  } else if (o && typeof o === 'object' && o.k === undefined && o.v === undefined &&
             o.data !== undefined && typeof o.data === 'string') {
    // 少数版本 interconnect 会把整帧包一层 {data:'...'}，也可能直接给对象。
    // 必须先确认外层没有 k/v：chunk 帧自身就带 data（base64），不能当成包装层。
    try {
      o = JSON.parse(o.data)
    } catch (e) {
      return null
    }
  }
  if (!o || typeof o !== 'object') return null
  if (parseInt(o.v, 10) !== PROTO_V) return null
  const k = String(o.k || '')
  if (!k) return null
  return o
}

// 统一写盘入口。真机上 writeArrayBuffer 有三类炸法：
//   a) 同时给 position 和 append → 同步 throw（1.0.7 的 write-throw 就是这个）
//   b) buffer 只收 ArrayBuffer，给 Uint8Array → 同步 throw 或 fail
//   c) success/fail 回调根本不回来 → 只能靠超时往下试
// 所以这里按「绝对 position → 不带位置 → Uint8Array → append」逐级退化，
// 每一步都带 900ms 超时，回调只认第一次，避免迟到的回调打乱状态。
export function writeRaw(f, uri, buf, at, cb, ms) {
  const LIMIT = ms || 900
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)
  const tries = [
    { name: 'pos-ab', opt: { uri: uri, buffer: ab, position: at } },
    { name: 'plain-ab', opt: { uri: uri, buffer: ab } },
    { name: 'pos-u8', opt: { uri: uri, buffer: buf, position: at } },
    { name: 'plain-u8', opt: { uri: uri, buffer: buf } },
    // 少数固件把二进制入参字段命名为 data，而不是 buffer
    { name: 'data-ab', opt: { uri: uri, data: ab, position: at } },
    { name: 'data-plain', opt: { uri: uri, data: ab } }
  ]
  if (at > 0) tries.push({ name: 'append-u8', opt: { uri: uri, buffer: buf, append: true } })
  let i = 0
  let settled = false
  let timer = null
  function step(errPrev) {
    if (settled) return
    if (i >= tries.length) {
      settled = true
      if (timer) { try { clearTimeout(timer) } catch (e) {} }
      cb(false, errPrev || '')
      return
    }
    const t = tries[i++]
    const o = { uri: t.opt.uri }
    if (t.opt.buffer !== undefined) o.buffer = t.opt.buffer
    if (t.opt.data !== undefined) o.data = t.opt.data
    if (t.opt.position !== undefined) o.position = t.opt.position
    if (t.opt.append !== undefined) o.append = t.opt.append
    let called = false
    o.success = function () {
      if (called || settled) return
      called = true
      settled = true
      if (timer) { try { clearTimeout(timer) } catch (e) {} }
      cb(true, t.name)
    }
    o.fail = function (e) {
      if (called || settled) return
      called = true
      step(t.name + why(e))
    }
    if (timer) { try { clearTimeout(timer) } catch (e) {} }
    timer = setTimeout(function () {
      if (called || settled) return
      called = true
      step(t.name + ':timeout')
    }, LIMIT)
    try {
      f.writeArrayBuffer(o)
    } catch (e) {
      if (called || settled) return
      called = true
      step(t.name + why(e))
    }
  }
  step('')
}

// 写一个字节探针，确认「这个根目录 + 这套 writeArrayBuffer 入参」真能落盘。
// 之前失败在 internal://app/album 这个子目录上：目录建不出来（mkdir 的 recursive
// 在部分固件不支持），writeArrayBuffer 直接同步抛异常，报错只剩一句 write-throw。
// 现在改成：不建子目录，直接写根目录，并且对多套入参逐级退化。
export function ensureDir(f, cb, info) {
  const report = info || function () {}
  if (!f || typeof f.writeArrayBuffer !== 'function') {
    report('no-write-api')
    cb(dirBase)
    return
  }
  // 已经探通过：每张都重探要多花几轮 500 ms 超时，手机 4 s 等不到 ready 就当丢帧整张重发。
  if (dirOk) {
    report('cached-' + dirBase.replace('internal://', ''))
    cb(dirBase)
    return
  }
  const bases = DIR_BASES.slice(0)
  // 当前根优先，少绕一圈
  for (let i = 0; i < bases.length; i++) {
    if (bases[i] === dirBase) {
      bases.splice(i, 1)
      bases.unshift(dirBase)
      break
    }
  }
  let bi = 0
  function nextBase() {
    if (bi >= bases.length) {
      report('probe-fail')
      cb(dirBase)
      return
    }
    const base = bases[bi++]
    const uri = base + '/' + PROBE_MARK + PART_SUFFIX
    writeRaw(f, uri, new Uint8Array([7]), false, function (ok, err) {
      if (!ok) {
        report('probe-' + base.replace('internal://', '') + err)
        nextBase()
        return
      }
      dirBase = base
      dirOk = true
      try {
        f.delete({ uri: uri, success() {}, fail() {} })
      } catch (e) {}
      report('ok-' + base.replace('internal://', ''))
      cb(base)
    }, 500)
  }
  nextBase()
}

// 传输会话：与页面解耦，file/send 由外部注入，方便单测
export function createSession(opts) {
  const file = opts.file
  const reply = opts.reply || function () {}
  const onDone = opts.onDone || function () {}
  const onError = opts.onError || function () {}

  let cur = null
  let pendingEnd = false
  // 刚收完的那张：end 帧被蓝牙重复投递时按 done 再回一次，不报 no-session
  let lastDone = null
  let lastAt = 0
  // end 先到、分片还在蓝牙路上：给 1.2 s 补片窗口，超时才算真的字节不符
  let endTimer = null

  function fail(code) {
    cur = null
    pendingEnd = false
    if (endTimer) { try { clearTimeout(endTimer) } catch (e) {} }
    endTimer = null
    reply({ v: PROTO_V, k: 'err', code: code })
    onError(code)
    return false
  }

  function ready(name, dup) {
    const o = { v: PROTO_V, k: 'ready', name: name, seq: -1 }
    if (dup) o.dup = 1
    reply(o)
  }

  function begin(o) {
    const name = safeName(o.name)
    if (!name) return fail('bad-name')
    const size = parseInt(o.size, 10)
    if (!(size > 0) || size > 4 * 1024 * 1024) return fail('bad-size')
    // 同名 begin 重发（手机没收到 ready 会重来一次）：已有进度的会话不能重置，
    // 否则后面的 seq 全部错位 → bad-seq → 会话被清 → no-session。这里原样回 ready。
    if (cur && cur.name === name && cur.got > 0) {
      ready(name, 1)
      return true
    }
    // 新 begin：上一张已 done 或残局，直接开始，不沿用旧状态
    lastDone = null
    const total = parseInt(o.total, 10)
    if (!(total > 0) || total > 4096) return fail('bad-total')
    pendingEnd = false
    cur = {
      name: name,
      size: size,
      total: total,
      seq: 0,
      got: 0,
      w: parseInt(o.w, 10) || 212,
      h: parseInt(o.h, 10) || 283,
      title: String(o.title || '').substring(0, 24),
      id: String(o.id || '').substring(0, 32),
      acked: {},
      ready: false,
      wseq: -1
    }
    // 整份 JPEG 同时留在内存里：手环上 writeArrayBuffer 一旦不可用，
    // 只要内存里攒齐了全部分片，还能在 end 时用别的路径整份写盘，不至于白传一遍。
    try {
      cur.mem = new Uint8Array(size)
    } catch (e) {
      return fail('no-body:' + why(e).substring(1))
    }
    const s0 = cur
    // 顺序很重要：先探测可写根，再清同名的半截文件，最后才回 ready。
    // 手机等到 ready 才发第一片，所以 ready 之后目录和老半截文件一定都已处理完。
    ensureDir(file, function (base) {
      if (cur !== s0) return
      s0.base = base
      const done = function () {
        if (cur !== s0) return
        s0.ready = true
        ready(name, 0)
        if (pendingEnd) {
          pendingEnd = false
          end()
        }
      }
      try {
        file.delete({
          uri: base + '/' + name + PART_SUFFIX,
          success: done,
          fail: done
        })
      } catch (e) {
        done()
      }
    }, function (tag) {
      if (cur !== s0) return
      s0.probe = tag
    })
    return true
  }

  function chunk(o) {
    if (!cur) {
      // 上一张刚 done，蓝牙把旧分片又投递了一次：回幂等 ack。
      // 手机端 ackedSeq 只前进不回退，这条 ack 会被忽略，不会打乱新一张的进度。
      if (lastDone && Date.now() - lastAt < 30000) {
        const q = parseInt(o.seq, 10)
        reply({ v: PROTO_V, k: 'ack', seq: q >= 0 ? q : 0, got: lastDone.bytes, dup: 1 })
        return true
      }
      return fail('no-session')
    }
    const seq = parseInt(o.seq, 10)
    if (!(seq >= 0)) return fail('bad-seq')
    // 还没 ready 就来了 chunk：不回 err（err 会把会话打死 → 又是 no-session），
    // 静默丢掉即可，手机 12 秒超时后重发同一片，那时 ready 早已发出。
    if (!cur.ready) return true
    // 上一片还在写盘。这一片不论是不是重发，现在都不能回 ack ——
    // acked[] 记的是「已落盘」的字节数，写盘回调没来就回 ack 等于骗手机。
    // 静默丢掉：写盘成功时自然会回这条 seq 的 ack，手机要么收到、要么超时重发。
    if (cur.wseq >= 0) return true
    // 蓝牙上丢的常常是「回执」而不是「数据」：手机等不到 ack 会把同一 seq 重发。
    // 旧逻辑这里直接 bad-seq 把会话打死，重发一次就变成 no-session。
    // 现在同 seq 重发只补回 ack，不动已落盘内容，手机能顺着往下走。
    // 走这条分支必然是「已经写完并回过的 seq」（wseq 门闩在上面），所以回的是真值。
    if (seq < cur.seq) {
      const prev = cur.acked[seq]
      reply({ v: PROTO_V, k: 'ack', seq: seq, got: prev === undefined ? cur.got : prev, dup: 1 })
      return true
    }
    if (seq !== cur.seq) return fail('bad-seq')
    const bytes = b64decode(o.data)
    if (!bytes.length) return fail('empty-chunk')
    if (cur.got + bytes.length > cur.size) return fail('overflow')
    const at = cur.got
    const s = cur
    if (!s.mem || s.mem.length !== s.size) s.mem = new Uint8Array(s.size)
    s.mem.set(bytes, at)
    s.got += bytes.length
    s.seq += 1
    s.acked[seq] = at + bytes.length
    const s1 = s
    // 分片不再逐片写盘：Vela 上 writeArrayBuffer 在子目录/append 上会同步抛异常，
    // 逐片写就把失败点前移到第 0 片，整条链全断。改成内存攒齐、end 时一次整份写盘：
    // 只有一次 writeArrayBuffer，位置恒为 0，不涉及 append，入参退化空间最大。
    reply({ v: PROTO_V, k: 'ack', seq: seq, got: at + bytes.length })
    if (pendingEnd) end()
    return true
  }

  // end：整份一次写盘。位置恒为 0、绝不用 append，失败逐级退化，
  // 四条路全挂才 dump 成 .part 并明确报错（err.code 带原因，手机日志能看见）。
  function end(fromFrame) {
    // end 被重复投递：上一张刚 done，原样再回一次，别把会话打死
    if (!cur && lastDone && Date.now() - lastAt < 30000) {
      reply(lastDone)
      return true
    }
    if (!cur) return fail('no-session')
    // 还没 ready（探测可写根/清半截还没做完）：挂起，done 里再收尾
    if (!cur.ready) {
      pendingEnd = true
      return true
    }
    // 已经 ready 但字节没补齐：可能是 end 抢跑（最后一片还在路上），也可能真的对不上。
    // 给 1.2 s 补片窗口；到点还没补齐才判 size-mismatch，不能无限挂起。
    if (cur.got < cur.size) {
      // ready 刚回来、手机还没开始灌片：这不是字节不符，静静等分片，别起计时器
      if (!fromFrame) {
        pendingEnd = true
        return true
      }
      const s2 = cur
      pendingEnd = true
      if (endTimer) { try { clearTimeout(endTimer) } catch (e) {} }
      endTimer = setTimeout(function () {
        endTimer = null
        if (cur !== s2 || s2.got >= s2.size) return
        cur = null
        pendingEnd = false
        reply({ v: PROTO_V, k: 'err', code: 'size-mismatch', got: s2.got, size: s2.size })
        onError('size-mismatch')
      }, 1200)
      return true
    }
    if (endTimer) { try { clearTimeout(endTimer) } catch (e) {} }
    endTimer = null
    const c = cur
    // 先把会话摘掉再写盘：写盘要几百毫秒，这期间手机可能已经发下一张 begin，
    // 让 begin 正常建新会话，别被这边 finish 里的清理动作误伤。
    cur = null
    pendingEnd = false
    const body = c.mem && c.mem.length === c.size ? c.mem : null
    if (!body) {
      reply({ v: PROTO_V, k: 'err', code: 'no-body' })
      onError('no-body')
      return false
    }
    const base = c.base || dirBase
    writeRaw(file, base + '/' + c.name + PART_SUFFIX, body, 0, function (ok, tag) {
      if (!ok) {
        dirOk = false
        const code = 'write-throw:' + (tag || 'unknown')
        reply({ v: PROTO_V, k: 'err', code: code })
        onError(code)
        return
      }
      finish(c, base, tag)
    }, 2500)
    return true
  }

  function finish(c, base, tag) {
    const part = base + '/' + c.name + PART_SUFFIX
    const dst = base + '/' + c.name
    const emit = function () {
      const done = { v: PROTO_V, k: 'done', name: c.name, bytes: c.got }
      lastDone = done
      lastAt = Date.now()
      reply(done)
      onDone({ name: c.name, size: c.got, w: c.w, h: c.h, title: c.title, id: c.id, base: base, how: tag })
      // 内存里那份整图已经落盘，立刻释放，别占着几百 KB
      c.mem = null
    }
    // move 也可能不支持：失败就退化成「直接写正式文件名」，反正字节已经完整了。
    let moved = false
    const mt = setTimeout(function () {
      if (moved) return
      moved = true
      copyToName(c, base, part, dst, emit)
    }, 2000)
    const okMove = function () {
      if (moved) return
      moved = true
      clearTimeout(mt)
      emit()
    }
    const badMove = function () {
      if (moved) return
      moved = true
      clearTimeout(mt)
      copyToName(c, base, part, dst, emit)
    }
    try {
      file.move({
        srcUri: part,
        dstUri: dst,
        success: okMove,
        fail: badMove
      })
    } catch (e) {
      badMove()
    }
  }

  function copyToName(c, base, part, dst, emit) {
    writeRaw(file, dst, c.mem, 0, function (ok, tag) {
      if (!ok) {
        const code = 'finalize-' + (tag || 'unknown')
        reply({ v: PROTO_V, k: 'err', code: code })
        onError(code)
        return
      }
      try {
        file.delete({ uri: part, success() {}, fail() {} })
      } catch (e) {}
      emit()
    }, 2000)
  }

  function handle(raw) {
    const o = parseFrame(raw)
    if (!o) return false
    if (o.k === 'begin') return begin(o)
    if (o.k === 'chunk') return chunk(o)
    if (o.k === 'end') return end(true)
    if (o.k === 'abort') {
      const n = cur ? cur.name : ''
      const nb = cur && cur.base ? cur.base : dirBase
      cur = null
      pendingEnd = false
      lastDone = null
      if (n) {
        try {
          file.delete({ uri: nb + '/' + n + PART_SUFFIX, success() {}, fail() {} })
        } catch (e) {}
      }
      reply({ v: PROTO_V, k: 'aborted' })
      return true
    }
    if (o.k === 'ping') {
      reply({ v: PROTO_V, k: 'pong', t: o.t || 0 })
      return true
    }
    return false
  }

  return {
    handle: handle,
    state: function () {
      return cur
    }
  }
}

// 把目录里的 JPEG 拼成相册清单：内置在前，传入的在后
export function mergeAlbum(builtin, local) {
  const base = builtin || []
  const out = []
  for (let i = 0; i < base.length; i++) out.push(base[i])
  const extra = local || []
  for (let i = 0; i < extra.length; i++) {
    const p = extra[i]
    if (!p || !p.src) continue
    out.push(p)
  }
  return out
}