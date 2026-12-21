// 本地相册：扫描应用私有目录下收到的 JPEG，合成清单
// 只依赖注入的 file 对象，方便测试。
//
// 1.0.8 起照片直接落在可写根目录（internal://app 等），不再建 album 子目录：
// 子目录在部分固件上建不出来，writeArrayBuffer 会同步抛异常（write-throw）。
// 所以扫描要覆盖所有候选根，读索引也逐个试。
import { DIR_BASES, PART_SUFFIX, albumDir, indexUri, setBase } from './transfer.js'

// Vela 的 file.list 回调里条目字段不完全统一，这里做兼容取值
function entryName(it) {
  if (!it) return ''
  let n = it.name || it.fileName || it.title || ''
  // 部分固件 list 只回 uri，不带 name：从路径尾部取。
  if (!n) {
    const u = String(it.uri || it.path || '')
    const cut = u.lastIndexOf('/')
    n = cut >= 0 ? u.substring(cut + 1) : u
  }
  return String(n || '')
}

function why(e) {
  if (!e) return 'err'
  try {
    return String(e.message || e.code || e)
  } catch (x) {
    return 'err'
  }
}

function isJpeg(n) {
  const s = String(n || '').toLowerCase()
  return s.length > 4 && (s.lastIndexOf('.jpg') === s.length - 4 || s.lastIndexOf('.jpeg') === s.length - 5)
}

// 候选根：当前可写根优先，其余作为历史数据兼容
function bases() {
  const cur = albumDir()
  const out = [cur]
  for (let i = 0; i < DIR_BASES.length; i++) {
    if (DIR_BASES[i] !== cur) out.push(DIR_BASES[i])
  }
  return out
}

// 读 index.json：手机传图时会把宽高/标题一起带来。逐个根试，第一个读到的赢。
export function readIndex(file, cb) {
  const list = bases()
  let i = 0
  function next() {
    if (i >= list.length) { cb({}); return }
    const uri = list[i++] + '/index.json'
    let settled = false
    const stop = function (map) {
      if (settled) return
      settled = true
      cb(map || {})
    }
    try {
      file.readText({
        uri: uri,
        success(res) {
          // index.json 在哪，照片就在哪：把当前可写根钉在这一根上，
          // 否则下次 writeIndex / deleteLocal 会写到别的根去。
          setBase(list[i - 1])
          const txt = (res && res.text) || ''
          let o = null
          try {
            o = JSON.parse(txt)
          } catch (e) {
            o = null
          }
          // 文件在、但内容坏了：明确回空对象，不能拿别的根的历史索引顶替
          stop(o && typeof o === 'object' ? o : {})
        },
        fail() {
          next()
        }
      })
    } catch (e) {
      next()
    }
  }
  next()
}

export function writeIndex(file, map, cb) {
  const body = JSON.stringify(map || {})
  const list = bases()
  let i = 0
  function next() {
    if (i >= list.length) {
      if (cb) cb(false)
      return
    }
    const base = list[i++]
    let settled = false
    const ok = function () {
      if (settled) return
      settled = true
      setBase(base)
      if (cb) cb(true)
    }
    try {
      file.writeText({
        uri: base + '/index.json',
        text: body,
        success: ok,
        fail: next
      })
    } catch (e) {
      next()
    }
  }
  next()
}

// 扫描所有候选根 -> [{name,size,uri}]，跳过 .part 和索引文件
export function scan(file, cb) {
  const list = bases()
  const out = []
  const seen = {}
  let i = 0
  function next() {
    if (i >= list.length) { cb(out); return }
    const base = list[i++]
    let settled = false
    const stop = function (arr) {
      if (settled) return
      settled = true
      if (arr && arr.length) {
        for (let k = 0; k < arr.length; k++) {
          const n = arr[k].name
          if (seen[n]) continue
          seen[n] = 1
          out.push(arr[k])
        }
      }
      next()
    }
    try {
      file.list({
        uri: base,
        success(res) {
          const arr = (res && (res.fileList || res.files || res.list)) ||
            (Array.isArray(res) ? res : [])


          const got = []
          for (let k = 0; k < arr.length; k++) {
            const it = arr[k]
            const n = entryName(it)
            if (!n || !isJpeg(n)) continue
            if (n.lastIndexOf(PART_SUFFIX) >= 0) continue
            got.push({
              name: n,
              size: parseInt(it.size || it.length, 10) || 0,
              uri: base + '/' + n,
              mtime: it.mtime || it.lastModified || it.lastModifiedTime || it.time || 0
            })
          }
          stop(got)
        },
        fail() {
          stop([])
        }
      })
    } catch (e) {
      stop([])
    }
  }
  next()
}

// 一张本地照片的「到手时间」（毫秒）：只认 index.json 里的 t。
// 1.0.9 起 importer 每收完一张就写 t: Date.now()，所以正常数据一定有。
// 为什么不拿文件名前缀凑时间：旧手机端写的是 毫秒 % 1e8 的 36 进制（27.8 小时回绕一次），
// 从取模值反推真实时刻必然有 ±13.9 小时的不确定性，宁可当成「没有时间」排到最后，
// 也不能凭空把老图排到新图前面。
function entryTime(m, e) {
  const t0 = parseInt(m && m.t, 10)
  if (t0 > 0) return t0
  // 备用：部分固件的 file.list 会带修改时间。字段名各版本不统一，能读就读；
  // 秒级时间戳（<1e12）换算成毫秒。读不到就返回 0（排到最后），绝不拿名字瞎猜。
  if (!e) return 0
  let v = parseInt(e.mtime || e.lastModified || e.lastModifiedTime || e.time, 10)
  if (!(v > 0)) return 0
  if (v < 1e12) v = v * 1000
  return v
}

// 目录扫描结果 + index.json -> 相册条目（新传的排在最前面，符合「刚传的想看」）
export function buildLocalPhotos(entries, meta) {
  const map = meta || {}
  // 真机实证：internal://app 上 file.list 有时回空（目录可见但枚举不出来），
  // 而 writeArrayBuffer 落盘、readText 读 index 都是好的。所以清单以 index.json 为准：
  // list 里有的并进来，list 漏了的用 index 的 key 补出来，两边按文件名去重。
  const list = (entries || []).slice(0)
  const have = {}
  for (let i = 0; i < list.length; i++) have[list[i].name] = 1
  for (const name in map) {
    if (!Object.prototype.hasOwnProperty.call(map, name)) continue
    if (!isJpeg(name)) continue
    if (have[name]) continue
    have[name] = 1
    list.push({
      name: name,
      size: parseInt(map[name] && map[name].size, 10) || 0,
      uri: albumDir() + '/' + name
    })
  }
  const out = []
  // 按传输时间正序：先传的在前、后传的在后；没有时间戳的老图排最前。
  // 1.0.10 是 String(b.name).localeCompare(String(a.name)) 一把梭按名字倒序，
  // 而名字前缀不是单调时间 → 真机上「传得越晚越靠后」。
  const sorted = list.slice(0).sort(function (a, b) {
    const ta = entryTime(map[a.name], a)
    const tb = entryTime(map[b.name], b)
    if (ta !== tb) return ta - tb
    return String(a.name).localeCompare(String(b.name))
  })
  const used = {}
  const incomplete = []
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i]
    if (used[e.name]) continue
    const m = map[e.name] || {}
    const title = String(m.title || '')
    const gm = title.match(/T(\d)x(\d)/)
    const om = title.match(/O(\d+)/)
    const ov = om ? parseInt(om[1], 10) : 0
    const nm = String(e.name).match(/^(.*)_([a-y])\.jpe?g$/i)
    if (nm && !gm) {
      // 没索引/没标题的孤儿条带（传输中途重启留下的）：直接清理，不进相册
      used[e.name] = 1
      if (incomplete.indexOf(e.name) < 0) incomplete.push(e.name)
      continue
    }
    if (gm && nm) {
      // 切片高清图：同 base 的 _a.. 条带合成一张，列表只出一个入口
      const cols = parseInt(gm[1], 10), rows = parseInt(gm[2], 10)
      const tiles = []
      let W = 0, H = 0
      for (let k = 0; k < cols * rows; k++) {
        const tn = nm[1] + '_' + String.fromCharCode(97 + k) + '.jpg'
        const te = sorted.find(function (x) { return x.name === tn })
        // 缺块不能 break：缺口后面的条带也要收进来，
        // 否则它们既不进 incomplete 也不标 used，会成孤儿单张冒出来，
        // 后续轮次还可能把同一组重复报进 incomplete。
        if (!te) continue
        const tm = map[tn] || {}
        const tw = parseInt(tm.w, 10) || 212, th = parseInt(tm.h, 10) || 283
        tiles.push({ src: te.uri, name: tn, w: tw, h: th, col: k % cols, row: Math.floor(k / cols), ov: ov })
        if (k < cols) W += tw - (k > 0 ? ov : 0)
        if (k % cols === 0) H += th - (k > 0 ? ov : 0)
      }
      let complete = tiles.length === cols * rows
      for (let k = 0; complete && k < tiles.length; k++) {
        if (used[tiles[k].name]) complete = false
      }
      if (!complete) {
        // 传输失败/中断的图不保存：同 base 现存条带全部交给首页清理删除，
        // 全部标 used 且 incomplete 去重，一组只报一次、清一轮就完。
        for (let k = 0; k < tiles.length; k++) {
          if (!used[tiles[k].name] && incomplete.indexOf(tiles[k].name) < 0) {
            incomplete.push(tiles[k].name)
          }
          used[tiles[k].name] = 1
        }
        // 触发本组的这块若不在预期条带内（如后缀超出 cols×rows），也要一并清理，
        // 不能既不进相册也不进 incomplete 成孤儿。
        if (!used[e.name] && incomplete.indexOf(e.name) < 0) incomplete.push(e.name)
        used[e.name] = 1
        continue
      }
      if (complete) {
        for (let k = 0; k < tiles.length; k++) used[tiles[k].name] = 1
        out.push({
          id: 'u' + e.name, no: '',
          title: title.replace(/\s*T\d+x\d+(O\d+)?/, '').substring(0, 24),
          src: tiles[0].src, thumb: tiles[0].src, name: e.name,
          w: W, h: H, tiles: tiles, cols: cols, rows: rows
        })
        continue
      }
    }
    out.push({
      id: 'u' + e.name,
      no: '',
      title: title.substring(0, 24),
      src: e.uri,
      thumb: e.uri,
      name: e.name,
      w: parseInt(m.w, 10) || 212,
      h: parseInt(m.h, 10) || 283
    })
  }
  out.incomplete = incomplete
  return out
}

// 删除一张手环本地照片：文件可能落在任一候选根，逐个试，删掉即赢。
// preferUri 是相册条目自带的 src（最准），失败再退化为 各根/文件名。
export function deleteLocal(file, name, meta, cb, preferUri) {
  const tries = []
  if (preferUri) tries.push(String(preferUri))
  const cand = bases()
  for (let i = 0; i < cand.length; i++) {
    const u = cand[i] + '/' + name
    if (tries.indexOf(u) < 0) tries.push(u)
  }
  let i = 0
  // index 里去掉这条：文件删不掉、但清单里必须先消失，否则首页会把它补回来
  function forget(okFlag, extra) {
    const m = Object.assign({}, meta || {})
    delete m[name]
    writeIndex(file, m, function () {
      if (cb) cb(okFlag, extra)
    })
  }
  function ok() {
    forget(true)
  }
  // 真机兜底：delete 被固件拒时，改名为 .del（扫描只认 .jpg，等于从相册消失）。
  // 注意：改名失败时不能清 index —— 否则文件还在、清单没了，下次扫描又冒出来。
  function bury(lastErr) {
    let j = 0
    function tryOne() {
      if (j >= tries.length) {
        if (cb) cb(false, lastErr || 'no-file')
        return
      }
      const src = tries[j++]
      const slug = String(src).replace(/\.jpe?g$/i, '')
      let settled = false
      // move 回调在部分固件上根本不回来（1.0.8 已踩过），2 s 兜底
      const timer = setTimeout(function () {
        if (settled) return
        settled = true
        tryOne()
      }, 1500)
      const done = function (okFlag, extra) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (okFlag) {
          forget(true, extra)
        } else {
          tryOne()
        }
      }
      try {
        file.move({
          srcUri: src,
          dstUri: slug + '.del',
          success() { done(true, 'buried') },
          fail() { done(false) }
        })
      } catch (e) {
        done(false)
      }
    }
    tryOne()
  }
  function next(lastErr) {
    if (i >= tries.length) {
      bury(lastErr)
      return
    }
    const uri = tries[i++]
    let settled = false
    // 部分固件 delete 既不回调 success 也不回调 fail，必须给每次尝试上超时
    const timer = setTimeout(function () {
      if (settled) return
      settled = true
      next('delete-timeout')
    }, 700)
    const done = function () {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ok()
    }
    const bad = function (e) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      next((e && (e.message || e.code)) || 'fail')
    }
    try {
      file.delete({
        uri: uri,
        success: done,
        fail: bad
      })
    } catch (e) {
      bad(why(e))
    }
  }
  next()
}
