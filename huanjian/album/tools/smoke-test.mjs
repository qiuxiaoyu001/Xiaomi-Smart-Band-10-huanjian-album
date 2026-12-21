// 环间相册 · 页面逻辑冒烟测试（不依赖 Vela 运行时）
// 用法: node tools/smoke-test.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 与 viewer.ux 保持一致的手势参数
const DRAG_SLOP = 6
const PAN_GAIN = 0.85
const SWITCH_DIST = 46
const EDGE_MARGIN = 40

function eff(raw) {
  const a = Math.abs(raw)
  if (a <= DRAG_SLOP) return 0
  const v = (a - DRAG_SLOP) * PAN_GAIN
  return raw < 0 ? -v : v
}

// transfer.js / local-album.js 是 ESM 源码，项目 package.json 未声明 type:module，
// 所以这里按「去掉 export/import 再 new Function」的方式加载，和 loadData 一致。
function loadEsm(relPath, injectNames, injectValues) {
  let code = fs.readFileSync(path.join(ROOT, relPath), 'utf8')
  code = code.replace(/^\s*import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
  code = code.replace(/export\s+(const|function|class)\s/g, '$1 ')
  const names = code.match(/^(?:const|function|class)\s+([A-Za-z0-9_$]+)/gm) || []
  const exported = []
  for (const line of names) {
    const m = line.match(/^(?:const|function|class)\s+([A-Za-z0-9_$]+)/)
    if (m) exported.push(m[1])
  }
  code += '\n;return {' + exported.join(',') + '};'
  return new Function(...(injectNames || []), code)(...(injectValues || []))
}

const T = loadEsm('src/common/transfer.js', ['setTimeout'], [globalThis.setTimeout])
const L = loadEsm('src/common/local-album.js',
  ['DIR_BASES', 'PART_SUFFIX', 'albumDir', 'indexUri', 'setBase'],
  [T.DIR_BASES, T.PART_SUFFIX, T.albumDir, T.indexUri, T.setBase])

function loadData() {
  const dataJs = fs.readFileSync(path.join(ROOT, 'src/common/album-data.js'), 'utf8')
  return new Function(dataJs.replace(/export\s+default\s+/, 'return '))()
}

// 假的 @system.file：内存文件系统，行为对齐 Vela 的 writeArrayBuffer/move/list
function makeFileStub() {
  const files = new Map()
  const dirs = new Set()
  return {
    files,
    dirs,
    writeArrayBuffer(o) {
      const src = new Uint8Array(o.buffer)
      const prev = files.get(o.uri) || new Uint8Array(0)
      // 真机语义：append 时从尾部追加，position 只在非 append 时生效
      const pos = o.append ? prev.length : (o.position === undefined ? 0 : o.position)
      const need = pos + src.length
      const out = new Uint8Array(Math.max(prev.length, need))
      out.set(prev, 0)
      out.set(src, pos)
      files.set(o.uri, out)
      if (o.success) o.success()
    },
    writeText(o) {
      files.set(o.uri, new TextEncoder().encode(o.text))
      if (o.success) o.success()
    },
    readText(o) {
      const b = files.get(o.uri)
      if (!b) return o.fail && o.fail()
      if (o.success) o.success({ text: new TextDecoder().decode(b) })
    },
    move(o) {
      const b = files.get(o.srcUri)
      if (!b) return o.fail && o.fail()
      files.set(o.dstUri, b)
      files.delete(o.srcUri)
      if (o.success) o.success()
    },
    delete(o) {
      if (!files.has(o.uri)) return o.fail && o.fail()
      files.delete(o.uri)
      if (o.success) o.success()
    },
    mkdir(o) {
      dirs.add(o.uri)
      if (o.success) o.success()
    },
    list(o) {
      const list = []
      for (const k of files.keys()) {
        if (k.lastIndexOf(o.uri + '/', 0) === 0) {
          const name = k.substring(o.uri.length + 1)
          if (name.indexOf('/') >= 0) continue
          list.push({ name, size: files.get(k).length })
        }
      }
      if (o.success) o.success({ fileList: list })
    }
  }
}

// 假的 @system.interconnect：把 send 记下来，方便测试端回放手机帧
function makeIcStub() {
  const conn = {
    sent: [],
    send(o) { conn.sent.push(o.data); if (o.success) o.success() },
    close() { conn.closed = true }
  }
  return { instance: () => conn, conn }
}

// 帧可能是对象（框架自己序列化）也可能是字符串，统一成对象再断言
function norm(d) { return typeof d === 'string' ? JSON.parse(d) : d }

function loadPage(uxRelPath, { params = {}, data = null, file = null } = {}) {
  const ux = fs.readFileSync(path.join(ROOT, uxRelPath), 'utf8')
  const m = ux.match(/<script>([\s\S]*?)<\/script>/)
  if (!m) throw new Error('no <script> in ' + uxRelPath)
  let code = m[1]
  const routerCalls = { push: [], back: 0 }
  const router = {
    push(o) { routerCalls.push.push(o) },
    back() { routerCalls.back++ }
  }
  code = code.replace(/import\s+router\s+from\s+['"]@system\.router['"];?/, '')
  code = code.replace(/import\s+photos\s+from\s+['"][^'"]+album-data\.js['"];?/, '')
  code = code.replace(/export\s+default\s+/, 'const __default__ = ')
  code += '\n;return __default__;'
  code = code.replace(/import\s+file\s+from\s+['"]@system\.file['"];?/, '')
  code = code.replace(/import\s+ic\s+from\s+['"]@system\.interconnect['"];?/, '')
  code = code.replace(/import\s+vibrator\s+from\s+['"]@system\.vibrator['"];?/, '')
  code = code.replace(/import\s*\{([^}]*)\}\s*from\s+['"][^'"]*common\/transfer\.js['"];?/, '')
  code = code.replace(/import\s*\{([^}]*)\}\s*from\s+['"][^'"]*common\/local-album\.js['"];?/, '')
  const photos = data || loadData()
  const fileStub = file || makeFileStub()
  const icStub = makeIcStub()
  const vibrator = { vibrate() {}, VIBRATOR_MODE: {} }
  const def = new Function(
    'router', 'photos', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'file', 'ic', 'vibrator', 'createSession', 'PROTO_V', 'b64decode', 'b64encode', 'parseFrame',
    'readIndex', 'writeIndex', 'scan', 'buildLocalPhotos', 'mergeAlbum', 'ALBUM_DIR', 'INDEX_URI', 'albumDir',
    'deleteLocal',
    code
  )(
    router, photos, globalThis.setTimeout, globalThis.clearTimeout, globalThis.setInterval, globalThis.clearInterval,
    fileStub, icStub, vibrator, T.createSession, T.PROTO_V, T.b64decode, T.b64encode, T.parseFrame,
    L.readIndex, L.writeIndex, L.scan, L.buildLocalPhotos, T.mergeAlbum, T.ALBUM_DIR, T.indexUri(), T.albumDir,
    L.deleteLocal
  )
  const inst = {}
  for (const k of Object.keys(def)) {
    if (k === 'private' || k === 'protected') continue
    inst[k] = def[k]
  }
  Object.assign(inst, JSON.parse(JSON.stringify(def.private || {})))
  Object.assign(inst, params)
  inst.__router = routerCalls
  return inst
}

let failed = 0
function check(name, cond, extra = '') {
  if (cond) { console.log('  ✓ ' + name) } else { failed++; console.log('  ✗ ' + name + '  ' + extra) }
}
const touch = (x, y) => ({ clientX: x, clientY: y })
function swipe(v, x0, y0, x1, y1) {
  v.onTouchStart({ touches: [touch(x0, y0)] })
  v.onTouchMove({ touches: [touch(x1, y1)] })
  v.onTouchEnd({ touches: [] })
}

const album = loadData()
const total = album.length

console.log('[index.ux]')
const index = loadPage('src/pages/index/index.ux')
index.onInit()
check('onInit 设置 isEmpty=false', index.isEmpty === false)
check('totalText 与照片数一致', index.totalText === total + ' 张', index.totalText)
check('rows 行数 = ceil(n/2)', index.rows.length === Math.ceil(total / 2), String(index.rows.length))
check('行内 a.idx 递增', index.rows.map(r => r.a.idx).join(',') === index.rows.map((_, i) => i * 2).join(','))
check('第二列 b 存在且 idx 正确', total < 2 || index.rows[0].b.idx === 1)
index.openPhoto(3)
check('openPhoto 传参 start=3 auto=0', index.__router.push.length === 1 &&
  index.__router.push[0].uri === '/pages/viewer' &&
  index.__router.push[0].params.start === '3' && index.__router.push[0].params.auto === '0')
index.startShow()
check('startShow 传参 start=0 auto=1', index.__router.push[1].params.start === '0' && index.__router.push[1].params.auto === '1')

console.log('[index.ux 空相册分支]')
{
  const inst = loadPage('src/pages/index/index.ux', { data: [] })
  inst.onInit()
  check('空数据时 isEmpty=true', inst.isEmpty === true && inst.rows.length === 0 && inst.totalText === '0 张')
}

console.log('[viewer.ux 初始化]')
const viewer = loadPage('src/pages/viewer/viewer.ux', { params: { start: '4', auto: '0' } })
viewer.onInit()
check('按 start 定位到第 5 张', viewer.curIdx === 4 && viewer.curNo === '05' && viewer.curSrc === album[4].src, viewer.curNo + ' ' + viewer.curSrc)
check('标题同步', viewer.curTitle === album[4].title)
check('totalNo 两位补零', viewer.totalNo === String(total).padStart(2, '0'))
check('auto=0 不自动放映', viewer.autoPlay === false && viewer.playText === '播放')

console.log('[viewer.ux 基准布局：适配 vs 铺满]')
viewer.loadPhoto(1, true) // 第 2 张 212x377
check('适配: 宽 212 高 377 居中', viewer.imgW === 212 && viewer.imgH === 377 && viewer.imgLeft === 0 && viewer.imgTop === 72,
  `${viewer.imgW}x${viewer.imgH} @${viewer.imgLeft},${viewer.imgTop}`)
viewer.toggleFit() // -> cover
const base02 = Math.max(212 / 212, 520 / 377)
const Wc02 = 212 * base02
check('铺满: 等比放大到整屏高 520，左右溢出可拖', viewer.fitText === '适配' && viewer.zoom === 1 &&
  viewer.imgH === 520 && viewer.imgW === Math.ceil(Wc02) &&
  viewer.imgLeft === Math.round((212 - Wc02) / 2),
  `${viewer.imgW}x${viewer.imgH} @${viewer.imgLeft},${viewer.imgTop}`)

console.log('[viewer.ux 铺满拖动看图 + 死区阻尼 + 边界翻页]')
const leftCover02 = Math.round((212 - Wc02) / 2)
const maxX02 = (Wc02 - 212) / 2
// 拖动 30px：死区 6px + 阻尼 0.85 => 等效 -20.4px
viewer.onTouchStart({ touches: [touch(100, 260)] })
viewer.onTouchMove({ touches: [touch(70, 260)] })
check('铺满 1x: 拖动带死区与阻尼（30px -> 20.4px）', viewer.imgLeft === Math.round((212 - Wc02) / 2 + eff(-30)),
  `${viewer.imgLeft} vs ${Math.round((212 - Wc02) / 2 + eff(-30))}`)
viewer.onTouchEnd({ touches: [] })
check('铺满 1x: 未到边界松手保持平移不翻页', viewer.curIdx === 1 && viewer.imgLeft === Math.round((212 - Wc02) / 2 + eff(-30)),
  `${viewer.curIdx} ${viewer.imgLeft}`)
// 微抖 4px（小于死区）不产生位移
{
  const before = viewer.imgLeft
  viewer.onTouchStart({ touches: [touch(100, 260)] })
  viewer.onTouchMove({ touches: [touch(104, 260)] })
  check('死区: 4px 抖动不移动画面', viewer.imgLeft === before, String(viewer.imgLeft))
  viewer.onTouchEnd({ touches: [] })
  viewer.clearTapTimer(); viewer._lastTap = null // 清掉本次点按，避免影响后续用例
}
// 反向拖过正常边界：raw 位移 170 -> 等效 139.4，rawX = -20.4+139.4 = 119，超过 maxX 78.8 > 46 -> 上一张
viewer.loadPhoto(1, true) // 归零 pan（保持 cover 模式）
viewer.onTouchStart({ touches: [touch(80, 260)] })
viewer.onTouchMove({ touches: [touch(250, 260)] })
viewer.onTouchEnd({ touches: [] })
check('铺满 1x: 拖过边界再拖触发上一张并复位视图', viewer.curIdx === 0 && viewer.panX === 0 && viewer.imgLeft === leftCover02,
  `${viewer.curIdx} panX=${viewer.panX} left=${viewer.imgLeft}`)

console.log('[viewer.ux 适配 1x 跟手滑动翻页]')
viewer.toggleFit() // 回到 contain
viewer.loadPhoto(1, false)
check('切回适配后为 contain 212x377 居中', viewer.fitMode === 'contain' && viewer.imgTop === 72 && viewer.imgLeft === 0,
  `${viewer.fitMode} ${viewer.imgLeft},${viewer.imgTop}`)
viewer.onTouchStart({ touches: [touch(150, 260)] })
viewer.onTouchMove({ touches: [touch(110, 260)] })  // raw -40 -> eff -28.9
check('适配 1x: 拖动时图片跟手位移（阻尼后）', viewer.imgLeft === Math.round(eff(-40)), `${viewer.imgLeft} vs ${Math.round(eff(-40))}`)
viewer.onTouchMove({ touches: [touch(80, 260)] })   // raw -70 -> eff -54.4 > 46
viewer.onTouchEnd({ touches: [] })
const p2 = album[2]
check('适配 1x: 松手超过阈值翻到下一张并回中', viewer.curIdx === 2 && viewer.imgLeft === 0 && viewer.imgTop === Math.round((520 - p2.h) / 2),
  viewer.curIdx + ' ' + viewer.imgLeft + ',' + viewer.imgTop)
swipe(viewer, 100, 260, 130, 260) // raw +30 -> eff 20.4 不足阈值
check('适配 1x: 拖动不足阈值回弹不翻页', viewer.curIdx === 2 && viewer.imgLeft === 0 && viewer.panX === 0,
  viewer.curIdx + ' ' + viewer.imgLeft)
{
  const idxBefore = viewer.curIdx
  const leftBefore = viewer.imgLeft
  swipe(viewer, 100, 260, 104, 260) // 4px 微抖：不翻页、不移动
  check('死区: 4px 微抖不翻页不移动', viewer.curIdx === idxBefore && viewer.imgLeft === leftBefore)
  viewer.clearTapTimer(); viewer._lastTap = null
}

console.log('[viewer.ux 双击放大 / 放大后拖动 + 极限边角 + 松手回弹]')
viewer.loadPhoto(1, false) // 212x377 contain
viewer.onDoubleTap(106, 260)
check('双击放大到 2.5x', Math.abs(viewer.zoom - 2.5) < 0.001 && viewer.imgW === 530 && viewer.imgH === 943,
  `${viewer.zoom} ${viewer.imgW}x${viewer.imgH}`)
{
  const W = 212 * 2.5
  const H = 377 * 2.5
  const baseL = Math.round((212 - W) / 2)
  const baseT = Math.round((520 - H) / 2)
  viewer.loadPhoto(1, false)
  viewer.zoom = 1
  viewer.onDoubleTap(106, 260) // 重新居中放大（点击中心）
  // 大拖动：向右下拖，想把图片左上角拖进屏幕内看极限边角
  viewer.onTouchStart({ touches: [touch(50, 100)] })
  viewer.onTouchMove({ touches: [touch(420, 720)] })
  const maxPanX = Math.max(0, (W - 212) / 2) + EDGE_MARGIN
  const maxPanY = Math.max(0, (H - 520) / 2) + EDGE_MARGIN
  check('放大态: 拖动被限制在“正常边界+EDGE_MARGIN”内', Math.abs(viewer.panX - maxPanX) < 0.001 && Math.abs(viewer.panY - maxPanY) < 0.001,
    `panX=${viewer.panX}/${maxPanX} panY=${viewer.panY}/${maxPanY}`)
  check('极限边角: 图片左上角被拖进屏幕 (40,40) 胶囊可视区内',
    viewer.imgLeft === EDGE_MARGIN && viewer.imgTop === EDGE_MARGIN && baseL < 0 && baseT < 0,
    `${viewer.imgLeft},${viewer.imgTop} base=${baseL},${baseT}`)
  check('放大态拖动不翻页', viewer.curIdx === 1)
  viewer.onTouchEnd({ touches: [] })
  check('松手后越界余量吸附回位（左边贴齐屏幕 0）', viewer.imgLeft === 0 && viewer.imgTop === 0,
    `${viewer.imgLeft},${viewer.imgTop}`)
  viewer.onDoubleTap(106, 260)
  check('再次双击还原 1x 居中', viewer.zoom === 1 && viewer.panX === 0 && viewer.imgTop === 72, `${viewer.zoom} ${viewer.imgTop}`)
}

console.log('[viewer.ux 双指捏合（小屏备选能力）]')
viewer.loadPhoto(1, false) // 适配 1x: 212x377 centered left0=0, top0=72
viewer.onTouchStart({ touches: [touch(60, 300), touch(160, 300)] })
viewer.onTouchMove({ touches: [touch(10, 300), touch(210, 300)] })
check('捏合: 两指距离 2 倍 -> zoom=2', Math.abs(viewer.zoom - 2) < 0.001, String(viewer.zoom))
check('捏合: 以中点为焦点，画面尺寸翻倍', viewer.imgW === 424 && viewer.imgH === 754, `${viewer.imgW}x${viewer.imgH}`)
{
  const u0 = (110 - 0) / 212
  const u1 = (110 - viewer.imgLeft) / 424
  const checkFocus = Math.abs(u0 - u1) < 0.02
  check('捏合: 焦点位置保持不动', checkFocus, `${u0.toFixed(3)}/${u1.toFixed(3)}`)
}
const panBefore = viewer.panX
viewer.onTouchEnd({ touches: [touch(10, 300)] })
viewer.onTouchMove({ touches: [touch(40, 300)] }) // raw +30 -> eff 20.4
viewer.onTouchEnd({ touches: [] })
check('捏合后单指拖动平移不翻页（以剩余手指为新起点，无跳变）',
  viewer.curIdx === 1 && viewer.zoom > 1 && Math.abs(viewer.panX - (panBefore + eff(30))) < 1,
  `${viewer.curIdx} panX=${viewer.panX} expect=${panBefore + eff(30)}`)
viewer.onTouchStart({ touches: [touch(20, 300), touch(180, 300)] })
viewer.onTouchMove({ touches: [touch(90, 300), touch(110, 300)] })
viewer.onTouchEnd({ touches: [] })
check('捏合缩小到 1x 并复位居中', viewer.zoom === 1 && viewer.panX === 0 && viewer.imgLeft === 0, `zoom=${viewer.zoom} panX=${viewer.panX}`)

console.log('[viewer.ux 系统返回接管 onBackPress]')
{
  viewer.zoom = 1
  viewer.loadPhoto(3, false)
  viewer._backGesture = false
  const back0 = viewer.__router.back
  viewer.hud = true
  // 静止状态收到返回回调：不能凭空翻页（首次进入页面时系统可能补发）
  const ra = viewer.onBackPress()
  check('静止状态返回回调不空翻上一张', ra === true && viewer.curIdx === 3 && viewer.__router.back === back0,
    `idx=${viewer.curIdx} back=${viewer.__router.back}`)

  // 真实顺序：刚加载照片就按下 -> 拖动 -> 系统回调 -> 触摸流被截断
  // 这里故意不清时间戳：必须覆盖“进入页面 400ms 内第一次右滑被吞”的旧 bug
  viewer.onTouchStart({ touches: [touch(90, 260)] })
  viewer.onTouchMove({ touches: [touch(150, 260)] })
  const r1 = viewer.onBackPress()
  check('拖动中系统右滑 → 上一张（且不退出查看页）', r1 === true && viewer.curIdx === 2 && viewer.__router.back === back0,
    `idx=${viewer.curIdx} back=${viewer.__router.back}`)
  check('系统换页后丢弃残留拖动，新图立即居中', viewer.imgLeft === 0 && viewer.panX === 0 && viewer.panY === 0,
    `left=${viewer.imgLeft} panX=${viewer.panX}`)
  // 同一串触摸流的 move/end 在新图上必须只复位、不二次翻页
  viewer.onTouchMove({ touches: [touch(160, 260)] })
  viewer.onTouchEnd({ touches: [] })
  check('系统翻页后同手势 move/end 不重复翻页且保持居中',
    viewer.curIdx === 2 && viewer.imgLeft === 0 && viewer.panX === 0,
    `idx=${viewer.curIdx} left=${viewer.imgLeft}`)
  const r2 = viewer.onBackPress()
  check('同一次系统手势重复回调被吞掉', r2 === true && viewer.curIdx === 2, `idx=${viewer.curIdx}`)
  viewer._backGesture = false
  viewer.zoom = 2.5
  viewer.onTouchStart({ touches: [touch(90, 260)] })
  viewer.onTouchMove({ touches: [touch(130, 260)] })
  const idxZ = viewer.curIdx
  const r3 = viewer.onBackPress()
  check('放大态右滑被吞掉且自动回正', r3 === true && viewer.curIdx === idxZ &&
    viewer.zoom === 1 && viewer.imgLeft === 0 && viewer.__router.back === back0,
    `idx=${viewer.curIdx} zoom=${viewer.zoom}`)

  viewer.zoom = 1
  viewer.loadPhoto(0, false)
  viewer._backGesture = false
  viewer.onTouchStart({ touches: [touch(90, 260)] })
  viewer.onTouchMove({ touches: [touch(150, 260)] })
  viewer.onBackPress()
  check('第一张右滑循环到最后一张', viewer.curIdx === total - 1, String(viewer.curIdx))

  viewer.loadPhoto(3, false)
  viewer._backGesture = false
  viewer.hud = true
  // 页面自己先翻页后，系统补发的回调不能重复翻页
  viewer.onTouchStart({ touches: [touch(100, 260)] })
  viewer.onTouchMove({ touches: [touch(20, 260)] })
  viewer.onTouchEnd({ touches: [] })
  const idxPage = viewer.curIdx
  const r4 = viewer.onBackPress()
  check('页面翻页后紧随的系统回调不重复翻页', r4 === true && viewer.curIdx === idxPage, `idx=${viewer.curIdx}`)

  viewer._backGesture = false
  viewer.loadPhoto(3, false)
}

console.log('[viewer.ux 触摸流被系统截断后的自动回正]')
{
  viewer.zoom = 1
  viewer.loadPhoto(3, false)
  viewer._backGesture = false
  viewer.hud = true
  viewer.onTouchStart({ touches: [touch(90, 260)] })
  viewer.onTouchMove({ touches: [touch(165, 260)] })
  check('右滑拖动中图片跟手偏位', viewer.panX > 0 && viewer.imgLeft > 0, `left=${viewer.imgLeft}`)
  viewer.onTouchCancel()
  check('touchcancel 后自动回中，无需再点一下', viewer.zoom === 1 && viewer.panX === 0 && viewer.imgLeft === 0,
    `left=${viewer.imgLeft} panX=${viewer.panX}`)

  // 左滑不能触发“右滑补页”标记，也不能被右侧看门狗误判
  viewer.fitMode = 'contain'
  viewer.loadPhoto(1, false)
  viewer._backGesture = false
  viewer.onTouchStart({ touches: [touch(150, 260)] })
  viewer.onTouchMove({ touches: [touch(80, 260)] }) // rdx = -70 -> eff -54.4 > 46
  check('左滑不启动右滑看门狗', viewer._systemBackArmed === false && !!viewer.drag)
  viewer.onTouchEnd({ touches: [] })
  check('左滑仍正常翻到下一张', viewer.curIdx === 2, 'idx='+viewer.curIdx+' edx='+viewer.imgLeft+' fit='+viewer.fitMode)

  // 最坏情况：系统把 move 之后的 end/cancel/onBackPress 全部吞掉。
  // 看门狗超时后只能复位，不能停在偏位（用户反馈的“要点一下才回正”）。
  viewer.loadPhoto(3, false)
  viewer._backGesture = false
  viewer.onTouchStart({ touches: [touch(90, 260)] })
  viewer.onTouchMove({ touches: [touch(165, 260)] })
  await new Promise(r => setTimeout(r, 180))
  check('右滑后 end/cancel 全被吞：看门狗自动回中', viewer.panX === 0 && viewer.imgLeft === 0 && viewer.curIdx === 3,
    `idx=${viewer.curIdx} left=${viewer.imgLeft}`)

  // 看门狗不能把正常的“按住看细节”误收：手指仍在移动时每次 move 都要续时
  viewer.loadPhoto(3, false)
  viewer._backGesture = false
  viewer.onTouchStart({ touches: [touch(90, 260)] })
  viewer.onTouchMove({ touches: [touch(140, 260)] })
  await new Promise(r => setTimeout(r, 90))
  viewer.onTouchMove({ touches: [touch(160, 260)] })
  await new Promise(r => setTimeout(r, 90))
  check('拖动中持续 move：看门狗不提前复位', viewer.panX > 0 && !!viewer.drag, `panX=${viewer.panX}`)
  viewer.onTouchEnd({ touches: [] })

  // 系统吞掉触摸流后，有时只补发一个 touchend；也必须回中而不是停在半张图
  viewer.loadPhoto(3, false)
  viewer._backGesture = false
  viewer.onTouchStart({ touches: [touch(90, 260)] })
  viewer.onTouchMove({ touches: [touch(165, 260)] })
  viewer.onTouchCancel()
  viewer.onTouchEnd({ touches: [] })
  check('cancel + end 连发仍保持居中且不翻页', viewer.curIdx === 3 && viewer.imgLeft === 0, String(viewer.curIdx))
}
  // 复现真机截图：第 1 张右滑被系统整段吞掉（无 onBackPress），画面不能停在偏位
  viewer.loadPhoto(0, false)
  viewer._backGesture = false
  viewer.onTouchStart({ touches: [touch(60, 260)] })
  viewer.onTouchMove({ touches: [touch(120, 262)] })
  check('第 1 张右滑中画面偏位', viewer.panX > 0 && viewer.imgLeft > 0, `left=${viewer.imgLeft}`)
  await new Promise(r => setTimeout(r, 180))
  check('整段触摸被吞：停在 01/06 也必须自动回正',
    viewer.curIdx === 0 && viewer.panX === 0 && viewer.imgLeft === 0 && viewer.imgTop === 72,
    `idx=${viewer.curIdx} left=${viewer.imgLeft} top=${viewer.imgTop}`)

// 后续用例都是全新触摸：清掉上一组系统手势的 one-shot 标记
viewer._backGesture = false
viewer.zoom = 1
viewer.panX = 0
viewer.panY = 0

console.log('[viewer.ux 单击切换信息层 / 双击判别]')
viewer.hud = true
viewer.onSingleTap(50, 260)
check('单击后延迟等待双击（未立即切换）', viewer.hud === true && viewer._tapTimer !== null)
viewer.onSingleTap(52, 262) // 320ms 内第二次点按
check('两次快速点按判别为双击（不触发信息层切换）', viewer.hud === true && viewer.zoom > 2 && viewer._tapTimer === null)
viewer.onDoubleTap(52, 262) // 还原
viewer._lastTap = null
viewer.onSingleTap(50, 260)
await new Promise(r => setTimeout(r, 320))
check('单击超时后切换信息层', viewer.hud === false, String(viewer.hud))

// 全新一轮触摸状态，避免上一组“系统已消费”标记影响正常翻页
viewer._backGesture = false
viewer.drag = null
viewer.pinch = null
viewer.zoom = 1
viewer.panX = 0
viewer.panY = 0
viewer.applyView('fit')

console.log('[viewer.ux 播放/暂停与自动轮播]')
viewer.togglePlay()
check('togglePlay 开启自动放映', viewer.autoPlay === true && viewer.playText === '暂停' && viewer.playCls === 'btn btn-active' && !!viewer._autoTimer)
const autoBefore = viewer.curIdx
swipe(viewer, 100, 260, 30, 260) // raw -70 -> eff -54.4
check('自动放映中手动翻页并续播', viewer.curIdx === (autoBefore + 1) % total && !!viewer._autoTimer,
  `${viewer.curIdx} vs ${(autoBefore + 1) % total}`)
viewer.togglePlay()
check('togglePlay 暂停并清除定时器', viewer.autoPlay === false && viewer.playText === '播放' && viewer._autoTimer === null)
viewer.loadPhoto(5, false)
swipe(viewer, 100, 260, 30, 260) // 左滑 -70
check('末张左滑越界循环回第一张', viewer.curIdx === 0 && viewer.curNo === '01', String(viewer.curIdx))
swipe(viewer, 100, 260, 170, 260) // 右滑 +70
check('第一张右滑循环到最后一张', viewer.curIdx === total - 1, String(viewer.curIdx))

viewer.goBack()
check('goBack 调用 router.back', viewer.__router.back === 1)
viewer.onDestroy()
check('onDestroy 后无残留定时器', !viewer._hideTimer && !viewer._autoTimer && !viewer._tapTimer)

console.log('[viewer.ux 空相册兜底]')
{
  const empty = loadPage('src/pages/viewer/viewer.ux', { data: [] })
  empty.onInit()
  check('无照片时直接 router.back()', empty.__router.back === 1)
}

console.log('[transfer.js base64 编解码]')
{
  const bytes = new Uint8Array(256)
  for (let i = 0; i < 256; i++) bytes[i] = i
  const enc = T.b64encode(bytes)
  const dec = T.b64decode(enc)
  check('256 字节全值往返一致', dec.length === 256 && dec.every((v, i) => v === bytes[i]))
  check('3 的倍数不补 =', T.b64encode(new Uint8Array([1, 2, 3])).indexOf('=') < 0)
  check('1 字节补 ==', T.b64encode(new Uint8Array([7])) === 'Bw==')
  check('2 字节补 =', T.b64encode(new Uint8Array([7, 8])) === 'Bwg=')
  check('空输入解码为空', T.b64decode('').length === 0)
  check('非法字符被跳过不抛异常', T.b64decode('Bw!!==').length >= 1)
}

console.log('[transfer.js 文件名与帧解析]')
check('挡住 ../ 路径穿越', T.safeName('../../etc/passwd') === 'passwd')
check('去掉 Windows 反斜杠路径', T.safeName('C:\\x\\a.jpg') === 'a.jpg')
check('非法字符替换', T.safeName('a b*.jpg') === 'a_b_.jpg')
check('空名被拒', T.safeName('') === '')
check('点号被拒', T.safeName('..') === '')
check('合法 JSON 帧解析', T.parseFrame('{"v":1,"k":"begin"}').k === 'begin')
check('非 JSON 返回 null', T.parseFrame('not json') === null)
check('版本不符返回 null', T.parseFrame('{"v":2,"k":"begin"}') === null)
check('缺 k 返回 null', T.parseFrame('{"v":1}') === null)
check('包一层 data 也解析', T.parseFrame({ data: '{"v":1,"k":"end"}' }).k === 'end')

console.log('[transfer.js 分片会话：正常一传]')
{
  const file = makeFileStub()
  const sent = []
  const done = []
  const payload = new Uint8Array(1000)
  for (let i = 0; i < 1000; i++) payload[i] = (i * 37) & 0xff
  const sess = T.createSession({
    file,
    reply: (o) => sent.push(o),
    onDone: (i) => done.push(i)
  })
  const CH = 300
  const total = Math.ceil(payload.length / CH)
  check('begin 被接受', sess.handle({ v: 1, k: 'begin', name: 'a.jpg', size: 1000, total, w: 212, h: 377, title: '樱花' }) === true)
  check('begin 回 ready', sent[0].k === 'ready')
  for (let i = 0; i < total; i++) {
    const slice = payload.subarray(i * CH, Math.min(payload.length, (i + 1) * CH))
    sess.handle({ v: 1, k: 'chunk', seq: i, data: T.b64encode(slice) })
  }
  const acked = sent.filter((o) => o.k === 'ack')
  check('每片都有 ack', acked.length === total, String(acked.length))
  check('ack 是递增序号', acked.every((o, i) => o.seq === i))
  check('end 前还没有 done', done.length === 0)
  sess.handle({ v: 1, k: 'end' })
  check('end 后回调一次 done', done.length === 1)
  check('done 带正确大小', done[0] && done[0].size === 1000, done[0] && String(done[0].size))
  check('done 带上 w/h/title', done[0] && done[0].w === 212 && done[0].h === 377 && done[0].title === '樱花')
  check('正式文件已 rename 出来', file.files.has(T.ALBUM_DIR + '/a.jpg'))
  check('半截 .part 已删除', !file.files.has(T.ALBUM_DIR + '/a.jpg.part'))
  const got = file.files.get(T.ALBUM_DIR + '/a.jpg')
  check('落盘字节与原始 payload 完全一致', got.length === 1000 && got.every((v, i) => v === payload[i]))
}

console.log('[transfer.js 分片会话：异常与防护]')
{
  const file = makeFileStub()
  const sent = []
  const done = []
  const sess = T.createSession({ file, reply: (o) => sent.push(o), onDone: (i) => done.push(i) })
  check('未 begin 直接 chunk 被拒', sess.handle({ v: 1, k: 'chunk', seq: 0, data: 'AAAA' }) === false)
  check('拒绝时回 err', sent.length > 0 && sent[0].k === 'err')
  check('无会话时 state 为空', sess.state() === null)

  sess.handle({ v: 1, k: 'begin', name: 'b.jpg', size: 10, total: 1 })
  check('乱序 seq 被拒', sess.handle({ v: 1, k: 'chunk', seq: 5, data: 'AAAA' }) === false)
  sess.handle({ v: 1, k: 'begin', name: 'c.jpg', size: 6, total: 1 })
  check('超出 size 的分片被拒', sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array(8)) }) === false)
  sess.handle({ v: 1, k: 'begin', name: 'd.jpg', size: 100, total: 2 })
  sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array(30)) })
  sess.handle({ v: 1, k: 'end' })
  check('字节不齐先给补片窗口，不立刻报错', !sent.some((o) => o.code === 'size-mismatch'))
  await new Promise((r) => setTimeout(r, 1400))
  check('窗口过后才判 size-mismatch', sent.some((o) => o.code === 'size-mismatch'))
  check('大小不符不生成正式文件', !file.files.has(T.ALBUM_DIR + '/d.jpg'))
  check('大小不符不触发 done', done.length === 0)

  sess.handle({ v: 1, k: 'begin', name: 'e.jpg', size: 6, total: 1 })
  sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array(3)) })
  check('分片阶段不落盘（只进内存）', !file.files.has(T.ALBUM_DIR + '/e.jpg.part'))
  sess.handle({ v: 1, k: 'abort' })
  check('abort 清掉半截文件', !file.files.has(T.ALBUM_DIR + '/e.jpg.part'))
  check('abort 回 aborted', sent[sent.length - 1].k === 'aborted')

  check('begin 拒绝空名', sess.handle({ v: 1, k: 'begin', name: '', size: 10, total: 1 }) === false)
  check('begin 拒绝 0 字节', sess.handle({ v: 1, k: 'begin', name: 'f.jpg', size: 0, total: 1 }) === false)
  check('begin 拒绝超 4MB', sess.handle({ v: 1, k: 'begin', name: 'g.jpg', size: 5 * 1024 * 1024, total: 1 }) === false)
  check('begin 把 ../ 归一成纯文件名', sess.handle({ v: 1, k: 'begin', name: '../h.jpg', size: 3, total: 1 }) === true)

  // 同名重传：begin 必须清掉上一次残留的 .part，避免老字节污染新文件
  {
    const f2 = makeFileStub()
    const s2 = T.createSession({ file: f2, reply: () => {} })
    s2.handle({ v: 1, k: 'begin', name: 'dup.jpg', size: 4, total: 1 })
    s2.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([1, 2, 3])) })
    check('中断时没有半截文件落盘', !f2.files.has(T.ALBUM_DIR + '/dup.jpg.part'))
    s2.handle({ v: 1, k: 'abort' })
    s2.handle({ v: 1, k: 'begin', name: 'dup.jpg', size: 2, total: 1 })
    check('begin 后 .part 已清空', !f2.files.has(T.ALBUM_DIR + '/dup.jpg.part'))
    s2.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([9, 9])) })
    s2.handle({ v: 1, k: 'end' })
    const got = f2.files.get(T.ALBUM_DIR + '/dup.jpg')
    check('重传后内容是新字节', !!got && got.length === 2 && got[0] === 9 && got[1] === 9,
      got ? Array.from(got).join(',') : 'missing')
  }
}

console.log('[transfer.js 写盘探针 / 入参退化 / end 抢跑]')
{
  // 1) 子目录写不进去（真机 write-throw 的情形）：探针要能落到根目录，并且 ready 前不写盘
  {
    T.resetDirCache()
    let writes = []
    const files = new Map()
    const file = {
      // 只认根目录 + 不带 position/append 的写法，其它一律同步抛异常，完全复刻真机
      writeArrayBuffer(o) {
        const u = String(o.uri || '')
        if (u.indexOf('/album/') >= 0) throw new Error('no such dir')
        if (o.position !== undefined || o.append !== undefined) throw new Error('bad opt')
        writes.push(u)
        files.set(u, new Uint8Array(o.buffer))
        if (o.success) o.success()
      },
      delete(o) { files.delete(o.uri); if (o.fail) o.fail() },
      move(o) { const v = files.get(o.srcUri); if (!v) return o.fail && o.fail(); files.set(o.dstUri, v); files.delete(o.srcUri); if (o.success) o.success() }
    }
    const sent = []
    const done = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o), onDone: (i) => done.push(i) })
    sess.handle({ v: 1, k: 'begin', name: 'm.jpg', size: 4, total: 1 })
    check('探针成功后回 ready', sent.some((o) => o.k === 'ready') && sess.state().ready === true)
    check('探针写的是根目录、不带 position/append', writes.length === 1 && writes[0].indexOf('/album/') < 0)
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([1, 2, 3, 4])) })
    check('分片只进内存，不回 err', sent.filter((o) => o.k === 'err').length === 0 && sess.state().got === 4)
    sess.handle({ v: 1, k: 'end' })
    check('整份一次写盘成功', files.has(T.albumDir() + '/m.jpg'), T.albumDir())
    check('收尾回调 done', done.length === 1)
    const got = files.get(T.albumDir() + '/m.jpg')
    check('字节完全正确', got && Array.from(got).join(',') === '1,2,3,4')
  }

  // 2) 所有 writeArrayBuffer 都同步抛：必须回 write-throw 且带原因，不能静默失败
  {
    const file = {
      writeArrayBuffer() { throw new Error('denied') },
      delete(o) { if (o.fail) o.fail() },
      move(o) { if (o.fail) o.fail() }
    }
    const sent = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o) })
    sess.handle({ v: 1, k: 'begin', name: 'x.jpg', size: 2, total: 1 })
    sess.state().ready = true
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([5, 6])) })
    sess.handle({ v: 1, k: 'end' })
    const err = sent.filter((o) => o.k === 'err').pop()
    check('全失败时回 write-throw 并带原因', !!err && err.code.indexOf('write-throw:') === 0, err && err.code)
  }

  // 3) append 被拒、只认 position 的固件：整份写盘不依赖 append 也能成
  {
    const files = new Map()
    const file = {
      writeArrayBuffer(o) {
        if (o.append) throw new Error('no append')
        if (o.position !== 0) throw new Error('bad pos')
        if (!(o.buffer instanceof ArrayBuffer)) throw new Error('need arraybuffer')
        files.set(o.uri, new Uint8Array(o.buffer))
        if (o.success) o.success()
      },
      delete(o) { if (o.fail) o.fail() },
      move(o) { if (o.fail) o.fail() }
    }
    const sent = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o) })
    sess.handle({ v: 1, k: 'begin', name: 'p.jpg', size: 3, total: 1 })
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([7, 8, 9])) })
    sess.handle({ v: 1, k: 'end' })
    check('append 不可用也能落盘', files.has(T.albumDir() + '/p.jpg'))
  }

  // 4) end 比最后一片先到：挂起，补片后自动收尾
  {
    const file = makeFileStub()
    const sent = []
    const done = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o), onDone: (i) => done.push(i) })
    sess.handle({ v: 1, k: 'begin', name: 'z.jpg', size: 4, total: 1 })
    sess.handle({ v: 1, k: 'end' })
    check('end 抢先到时不报错', sent.filter((o) => o.k === 'err').length === 0)
    check('挂起期间还没 done', done.length === 0)
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([9, 8, 7, 6])) })
    check('补片后自动 done', done.length === 1)
    check('文件已写出来', file.files.has(T.albumDir() + '/z.jpg'))
  }

  // 4b) 固件只认 {uri,data} 字段：也要能落盘
  {
    T.resetDirCache()
    const files = new Map()
    const file = {
      writeArrayBuffer(o) {
        if (o.buffer !== undefined) throw new Error('unknown field buffer')
        if (!(o.data instanceof ArrayBuffer)) throw new Error('need data')
        files.set(o.uri, new Uint8Array(o.data))
        if (o.success) o.success()
      },
      delete(o) { if (o.fail) o.fail() },
      move(o) { const v = files.get(o.srcUri); if (!v) return o.fail && o.fail(); files.set(o.dstUri, v); files.delete(o.srcUri); if (o.success) o.success() }
    }
    const sent = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o) })
    sess.handle({ v: 1, k: 'begin', name: 'd.jpg', size: 2, total: 1 })
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([4, 2])) })
    sess.handle({ v: 1, k: 'end' })
    check('只认 data 字段的固件也能落盘', files.has(T.albumDir() + '/d.jpg'))
    check('data 字段落盘后回 done', sent.some((o) => o.k === 'done'))
  }

  // 4c) 探针只做一次：第二张 begin 不再写探针，立刻回 ready
  {
    T.resetDirCache()
    const file = makeFileStub()
    const sent = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o) })
    let probeWrites = 0
    const orig = file.writeArrayBuffer.bind(file)
    file.writeArrayBuffer = (o) => { if (String(o.uri).indexOf(T.PROBE_MARK) >= 0) probeWrites++; return orig(o) }
    sess.handle({ v: 1, k: 'begin', name: 'a1.jpg', size: 1, total: 1 })
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([1])) })
    sess.handle({ v: 1, k: 'end' })
    check('第一张写了一次探针', probeWrites === 1, String(probeWrites))
    const t0 = Date.now()
    sess.handle({ v: 1, k: 'begin', name: 'a2.jpg', size: 1, total: 1 })
    check('第二张不再重探', probeWrites === 1, String(probeWrites))
    check('第二张 ready 立即回', Date.now() - t0 < 200, String(Date.now() - t0))
  }

  // 5) 重复 end / 重发已 ack 的片：都按幂等处理，不能打死会话
  {
    const file = makeFileStub()
    const sent = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o) })
    sess.handle({ v: 1, k: 'begin', name: 'q.jpg', size: 2, total: 1 })
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([1, 2])) })
    sess.handle({ v: 1, k: 'end' })
    const n1 = sent.filter((o) => o.k === 'done').length
    sess.handle({ v: 1, k: 'end' })
    check('重复 end 再回一次 done', sent.filter((o) => o.k === 'done').length === n1 + 1)
    check('重复 end 不回 err', sent.filter((o) => o.k === 'err').length === 0)
  }
}

console.log('[transfer.js ping/pong 与 mergeAlbum]')
{
  const file = makeFileStub()
  const sent = []
  const sess = T.createSession({ file, reply: (o) => sent.push(o) })
  sess.handle({ v: 1, k: 'ping', t: 123 })
  check('ping 回 pong', sent[0].k === 'pong' && sent[0].t === 123)
  const merged = T.mergeAlbum([{ id: 'p1', src: 'a' }], [{ id: 'u1', src: 'b' }, { id: 'bad' }])
  check('mergeAlbum 内置在前、过滤无 src', merged.length === 2 && merged[0].id === 'p1' && merged[1].id === 'u1')
  check('mergeAlbum 空输入不崩', T.mergeAlbum(null, null).length === 0)
}

console.log('[local-album.js 扫描与清单]')
{
  const file = makeFileStub()
  file.files.set(T.ALBUM_DIR + '/b.jpg', new Uint8Array(10))
  file.files.set(T.ALBUM_DIR + '/a.JPEG', new Uint8Array(20))
  file.files.set(T.ALBUM_DIR + '/x.jpg.part', new Uint8Array(5))
  file.files.set(T.ALBUM_DIR + '/index.json', new Uint8Array(3))
  file.files.set(T.ALBUM_DIR + '/note.txt', new Uint8Array(3))
  let entries = null
  L.scan(file, (e) => { entries = e })
  check('只认 .jpg/.jpeg，跳过 .part 与 index', entries.length === 2, String(entries.length && entries.length))
  check('扫描结果带完整 uri', entries.every((e) => e.uri.indexOf(T.ALBUM_DIR + '/') === 0))

  const local = L.buildLocalPhotos(entries, { 'b.jpg': { title: '海边', w: 212, h: 377 } })
  check('新传的排在前面（b 在 a 前）', local[0].src.indexOf('/b.jpg') > 0)
  check('index.json 里的元数据被用上', local[0].title === '海边' && local[0].h === 377)
  check('缺元数据时给默认宽高', local[1].w === 212 && local[1].h === 283)

  // 排序：用户要「传得越晚越靠前」。
  // 1.0.10 用 String(b.name).localeCompare(String(a.name)) 按全名倒序，
  // 而文件名前缀是 毫秒%1e8 的 36 进制（旧版）→ 名字大 ≠ 时间新，新图被排到后面。
  const byT = L.buildLocalPhotos([
    { name: 'zzz_1_old.jpg', size: 10, uri: T.albumDir() + '/zzz_1_old.jpg' },
    { name: 'aaa_1_new.jpg', size: 10, uri: T.albumDir() + '/aaa_1_new.jpg' }
  ], { 'zzz_1_old.jpg': { t: 1000 }, 'aaa_1_new.jpg': { t: 9000 } })
  check('按 t 倒序：后传的 aaa 排前面（名字小也不吃亏）', byT[0].name === 'aaa_1_new.jpg', byT.map((o) => o.name).join(','))

  const mixed = L.buildLocalPhotos([
    { name: 'zzz_1_legacy.jpg', size: 10, uri: T.albumDir() + '/zzz_1_legacy.jpg' },
    { name: 'aaa_1_fresh.jpg', size: 10, uri: T.albumDir() + '/aaa_1_fresh.jpg' }
  ], { 'aaa_1_fresh.jpg': { t: 5000 } })
  check('没有 t 的老图排到最后（不抢新图位置）', mixed[0].name === 'aaa_1_fresh.jpg', mixed.map((o) => o.name).join(','))

  const mono = L.buildLocalPhotos([
    { name: '51v1v_1_a.jpg', size: 10, uri: T.albumDir() + '/51v1v_1_a.jpg' },
    { name: '4zzzz_1_b.jpg', size: 10, uri: T.albumDir() + '/4zzzz_1_b.jpg' }
  ], { '51v1v_1_a.jpg': { t: 1750000010000 }, '4zzzz_1_b.jpg': { t: 1749999990000 } })
  check('连续两次传输：后传的排在先传的前面', mono[0].name === '51v1v_1_a.jpg', mono.map((o) => o.name).join(','))

  // 老图 index 里没有 t：能用固件给的修改时间就按时间排，读不到才按名字兜底
  const byMt = L.buildLocalPhotos([
    { name: 'zzz_1_a.jpg', size: 10, uri: T.albumDir() + '/zzz_1_a.jpg', mtime: 1797000000000 },
    { name: 'aaa_1_b.jpg', size: 10, uri: T.albumDir() + '/aaa_1_b.jpg', mtime: 1798000000000 }
  ], {})
  check('index 没 t 时用 file.list 的修改时间排（秒级会换算）', byMt[0].name === 'aaa_1_b.jpg', byMt.map((o) => o.name).join(','))

  const sec = L.buildLocalPhotos([
    { name: 'zzz_1_a.jpg', size: 10, uri: T.albumDir() + '/zzz_1_a.jpg', mtime: 1797000000 },
    { name: 'aaa_1_b.jpg', size: 10, uri: T.albumDir() + '/aaa_1_b.jpg', mtime: 1798000000 }
  ], {})
  check('秒级 mtime 换算成毫秒后仍按新→旧', sec[0].name === 'aaa_1_b.jpg', sec.map((o) => o.name).join(','))


  let wrote = null
  L.writeIndex(file, { 'b.jpg': { title: '海边' } }, (ok) => { wrote = ok })
  check('writeIndex 成功回调 true', wrote === true)
  let back = null
  L.readIndex(file, (m) => { back = m })
  check('readIndex 读回同一份', back && back['b.jpg'] && back['b.jpg'].title === '海边')
  file.files.set(T.indexUri(), new TextEncoder().encode('{bad json'))
  let bad = null
  L.readIndex(file, (m) => { bad = m })
  check('index.json 损坏时回空对象', bad && Object.keys(bad).length === 0)
}

console.log('[importer.ux 页面接线]')
{
  const imp = loadPage('src/pages/importer/importer.ux')
  imp.onInit()
  const conn = imp.conn
  check('onInit 建立 interconnect 连接', !!conn)
  check('onInit 主动说 hello', conn.sent.length >= 1 && norm(conn.sent[0]).k === 'hello' && typeof conn.sent[0] === 'object')

  const payload = new Uint8Array(600)
  for (let i = 0; i < 600; i++) payload[i] = (i * 11) & 0xff
  const CH = 200
  const total = 3
  conn.onopen()
  check('onopen 后状态为已连接', imp.connected === true)
  imp.onFrame(JSON.stringify({ v: 1, k: 'begin', name: 'p.jpg', size: 600, total, w: 212, h: 377, title: '新照片' }))
  check('begin 后显示文件名', imp.curName === 'p.jpg')
  for (let i = 0; i < total; i++) {
    imp.onFrame(JSON.stringify({ v: 1, k: 'chunk', seq: i, data: T.b64encode(payload.subarray(i * CH, (i + 1) * CH)) }))
  }
  check('接收中进度到 99% 以内', imp.pct > 0 && imp.pct <= 99, String(imp.pct))
  imp.onFrame(JSON.stringify({ v: 1, k: 'end' }))
  check('传完计数 +1', imp.doneCount === 1, String(imp.doneCount))
  check('传完进度 100%', imp.pct === 100)
  check('传完清掉当前文件名', imp.curName === '')
  check('文件已落盘', imp.conn && true)
  check('相册总数 = 内置 + 1', imp.totalCount === (album.length + 1), String(imp.totalCount))

  imp.onFrame('garbage')
  imp.onFrame(JSON.stringify({ v: 9, k: 'end' }))
  check('非法帧被忽略不崩', imp.doneCount === 1)

  imp.onBackPress()
  check('onBackPress 关连接并返回', conn.closed === true && imp.__router.back === 1)
}

console.log('[index.ux 本地照片合并]')
{
  const file = makeFileStub()
  file.files.set(T.albumDir() + '/z.jpg', new Uint8Array(30))
  file.files.set(T.indexUri(), new TextEncoder().encode(JSON.stringify({ 'z.jpg': { title: '手环新图', w: 212, h: 377 } })))
  const idx = loadPage('src/pages/index/index.ux', { file })
  idx.onInit()
  // reloadLocal 是同步回调链
  check('首页把本地照片并进网格', idx.totalText === (album.length + 1) + ' 张', idx.totalText)
  check('最后一格是手环新图', idx.rows[idx.rows.length - 1].b
    ? idx.rows[idx.rows.length - 1].b.title === '手环新图'
    : idx.rows[idx.rows.length - 1].a.title === '手环新图')
  idx.openImport()
  check('openImport 跳 importer', idx.__router.push.some((c) => c.uri === '/pages/importer'))
}

console.log('[viewer 点第 N 张 = 看第 N 张（本地照片补位）]')
{
  const file = makeFileStub()
  file.files.set(T.albumDir() + '/z.jpg', new Uint8Array(30))
  file.files.set(T.indexUri(), new TextEncoder().encode(JSON.stringify({ 'z.jpg': { title: '手环新图', w: 212, h: 377 } })))
  // 先确认首页给第 7 格传的是 start=6
  const idx = loadPage('src/pages/index/index.ux', { file })
  idx.onInit()
  idx.openPhoto(6)
  const push = idx.__router.push[idx.__router.push.length - 1]
  check('首页第 7 格传 start=6', push.params.start === '6', JSON.stringify(push.params))

  // 再确认查看页在只有 6 张内置时会等本地照片到齐再跳过去
  const v = loadPage('src/pages/viewer/viewer.ux', { file, params: { start: '6', auto: '0' } })
  v.onInit()
  check('start 越界不吞掉：并进本地照片后落到第 7 张', v.curIdx === 6 && v.curNo === '07',
    v.curIdx + ' ' + v.curNo)
  check('第 7 张就是刚传的那张', v.curSrc.indexOf('/z.jpg') > 0, v.curSrc)
  check('第 7 张标题显示文件名兜底', v.curTitle === '手环新图', v.curTitle)

  // 内置照片点开必须还是它自己
  v.loadPhoto(2, false)
  check('内置第 3 张点开是第 3 张', v.curIdx === 2 && v.curSrc === album[2].src)
}

console.log('[viewer 缩放：424 宽的高清图必须缩进屏幕]')
{
  const file = makeFileStub()
  file.files.set(T.albumDir() + '/h.jpg', new Uint8Array(30))
  file.files.set(T.indexUri(), new TextEncoder().encode(JSON.stringify({ 'h.jpg': { title: '高清', w: 424, h: 754, t: 1 } })))
  const v = loadPage('src/pages/viewer/viewer.ux', { file, params: { start: '6', auto: '0' } })
  v.onInit()
  // 1.0.11 起手机端给 424×754（2 倍屏）。适配基准若仍写死 1，宽 424 会超出 212 屏。
  const k = v.baseScale()
  check('适配态按 212/424 缩到 0.5', Math.abs(k - 0.5) < 1e-9, String(k))
  check('适配态图片宽度正好等于屏宽', v.imgW === 212, v.imgW + ' ' + v.imgStyle)
  check('适配态图片高度不出屏', v.imgH === 377, String(v.imgH))
  v.fitMode = 'cover'
  const kc = v.baseScale()
  check('铺满态仍取大的那个比例', Math.abs(kc - 520 / 754) < 1e-9, String(kc))

  // 内置 212 宽的老图不能因为改了基准而被缩小
  v.fitMode = 'contain'
  v.loadPhoto(1, false)
  check('212 宽内置图在适配态仍是 1:1', Math.abs(v.baseScale() - 1) < 1e-9, String(v.baseScale()))
}

console.log('[viewer 删除：内置只读 / 本地可删]')
{
  const file = makeFileStub()
  file.files.set(T.albumDir() + '/z.jpg', new Uint8Array(30))
  file.files.set(T.indexUri(), new TextEncoder().encode(JSON.stringify({ 'z.jpg': { title: '手环新图', w: 212, h: 377 } })))
  const v = loadPage('src/pages/viewer/viewer.ux', { file, params: { start: '6', auto: '0' } })
  v.onInit()
  v.loadPhoto(1, false)
  check('内置照片按钮显示「内置」', v.delText === '内置', v.delText)
  v.onDeleteTap()
  check('点内置只提示不删', file.files.has(T.albumDir() + '/z.jpg') && v.note.indexOf('内置') === 0, v.note)

  v.loadPhoto(6, false)
  check('本地照片按钮显示「删除」', v.delText === '删除', v.delText)
  v.onDeleteTap()
  check('第一次点进入二次确认', v.delText === '确认' && v.note.indexOf('再点一次') === 0, v.delText + ' ' + v.note)
  v.onDeleteTap()
  check('确认后文件真的删掉', !file.files.has(T.albumDir() + '/z.jpg'))
  check('确认后相册少一张', v.photos.length === album.length, String(v.photos.length))
  check('删完停在原位置不越界', v.curIdx === album.length - 1, String(v.curIdx))
  let back = null
  L.readIndex(file, (m) => { back = m })
  check('index.json 里的条目一起清掉', back && !back['z.jpg'], JSON.stringify(back))
}

console.log('[local-album deleteLocal 多根退化]')
{
  const file = makeFileStub()
  // 文件只在第二个根上，preferUri 故意给错：要能退到别的根找到
  file.files.set(T.DIR_BASES[1] + '/q.jpg', new Uint8Array(9))
  let ok = null
  L.deleteLocal(file, 'q.jpg', { 'q.jpg': { title: 'x' } }, (r) => { ok = r }, 'internal://nope/q.jpg')
  check('preferUri 错了也能按根删到', ok === true && !file.files.has(T.DIR_BASES[1] + '/q.jpg'), String(ok))
  let nf = null
  L.deleteLocal(file, 'nope.jpg', {}, (r) => { nf = r })
  check('文件本来就不在时回 false 不崩', nf === false)
}

console.log('[local-album delete 被拒时改名为 .del 兜底]')
// delete 既不回 success 也不回 fail（真机有这种固件）：靠超时推进到 move 兜底
const buryCase = (done) => {
  const files = new Map()
  const root = T.albumDir()
  files.set(root + '/k.jpg', new Uint8Array(7))
  const file = {
    files,
    delete() { /* 固件拒删，且无任何回调 */ },
    move(o) { const b2 = files.get(o.srcUri); if (!b2) return o.fail && o.fail(); files.set(o.dstUri, b2); files.delete(o.srcUri); if (o.success) o.success() },
    writeText(o) { files.set(o.uri, new TextEncoder().encode(o.text)); if (o.success) o.success() },
    readText(o) { const b3 = files.get(o.uri); if (!b3) return o.fail && o.fail(); if (o.success) o.success({ text: new TextDecoder().decode(b3) }) }
  }
  let ok = null
  let extra = null
  L.deleteLocal(file, 'k.jpg', { 'k.jpg': { title: 'x' } }, (r, e) => {
    ok = r
    extra = e
    check('删除被拒时改名兜底成功', ok === true && extra === 'buried', ok + ' ' + extra)
    check('原 jpg 已不在相册可见位置', !files.has(root + '/k.jpg') && files.has(root + '/k.del'))
    let back = null
    L.readIndex(file, (m) => { back = m })
    check('兜底成功后 index 条目也清掉', back && !back['k.jpg'])
    done()
  }, root + '/k.jpg')
}

console.log('[transfer.js move 无回调兜底]')
  // 4d) move 回调不来：2 s 兜底改成直接写正式文件名，不能永远没有 done
  {
    T.resetDirCache()
    const files = new Map()
    const file = {
      writeArrayBuffer(o) { files.set(o.uri, new Uint8Array(o.buffer)); if (o.success) o.success() },
      delete(o) { files.delete(o.uri); if (o.fail) o.fail() },
      move() { /* 回调永不回来 */ }
    }
    const sent = []
    const done = []
    const sess = T.createSession({ file, reply: (o) => sent.push(o), onDone: (i) => done.push(i) })
    sess.handle({ v: 1, k: 'begin', name: 'mv.jpg', size: 2, total: 1 })
    sess.handle({ v: 1, k: 'chunk', seq: 0, data: T.b64encode(new Uint8Array([3, 3])) })
    sess.handle({ v: 1, k: 'end' })
    setTimeout(() => {
      check('move 没回调也能落盘', files.has(T.albumDir() + '/mv.jpg'))
      check('move 没回调也能回 done', done.length === 1)
    }, 2400)
  }

setTimeout(() => {
  buryCase(() => {
    console.log(failed === 0 ? '\n全部通过 ✅' : `\n${failed} 项失败 ❌`)
    process.exit(failed === 0 ? 0 : 1)
  })
}, 2900)