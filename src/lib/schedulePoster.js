// Drawing routines and embedded logo ported from E:/pkumlArrangePic/poster-tool/index.html.
// Keep the original SVG coordinates so single-date exports match the standalone tool.
import teams from '../../data/teams.json'
import { rawScoreOf, rankPointsForScores, competitionRanks } from './aggregate'
import { round1 } from './standings'

const SEATS = ['东', '南', '西', '北']
const FONT = '"PingFang SC","Microsoft YaHei","Hiragino Sans GB",system-ui,-apple-system,sans-serif'
const LOGO_SRC = 'data:image/png;base64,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'
const LIGHT_NAME = { '樱花': 1, '雷电': 1, '赤坂': 1, '凤凰': 1, 'AB': 1 }
const num = (value) => Math.round(value * 100) / 100
const int = (value) => Number(String(value ?? '').match(/\d+/)?.[0] ?? 0)
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])

function teamColor(name) {
  return teams.teams.find((team) => team.name === name)?.color ?? '#9ca3af'
}
function isLightColor(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
  if (!match) return false
  const n = parseInt(match[1], 16)
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255) > 0.45
}
function teamText(name) {
  return LIGHT_NAME[name] || isLightColor(teamColor(name)) ? '#1f2328' : '#ffffff'
}
function deriveSeats(seats) {
  const list = (seats || []).slice(0, 4)
  while (list.length < 4) list.push({ team: '', name: '', score: 0 })
  const scores = list.map((seat) => Number(seat.score) || 0)
  const rp = rankPointsForScores(scores)
  const ranks = competitionRanks(scores)
  return list.map((seat, i) => ({
    team: seat.team || '', name: seat.name || '', score: Number(seat.score) || 0,
    rank: ranks[i], raw: rawScoreOf(scores[i]), rp: rp[i],
    pt: round1(rawScoreOf(scores[i]) + rp[i]),
  }))
}

function buildDateImage(items, mode) {
  const state = { mode }
  const sortedItems = () => items
  function cfg() {
    const W = 960
    const padX = 44
    const padY = 40
    const cols = 1
    const colGap = 0
    const colW = (W - padX * 2 - colGap * (cols - 1)) / cols
    // 竖版画布缩至 960 宽，但内容保持原 1080 竖版的视觉尺寸。
    const portraitContentW = 1080 - 44 * 2
    const s = portraitContentW / 1000
    const sh = 1
    const P = function (n) { return num(n * s) }
    const Hh = function (n) { return num(n * sh) }
  
    const m = {
      W: W, padX: padX, padY: padY, cols: cols, colGap: colGap, colW: colW, s: s,
      radius: P(10),
      headerH: Hh(82), fTitle: Hh(36),
      titleBase: Hh(46), logoH: Hh(64), logoY: Hh(10),
      metaW: P(330), metaGap: P(18), timeW: P(76), liveW: P(96), schCardGap: P(10), cardGap: P(14), rowGap: P(26), resRowGap: 0,
      fStage: P(18), fTime: P(18), fLive: P(18), fSeat: P(12), fTeam: P(22),
      resBlockW: P(780), resPadX: P(20), resPadTop: P(8), resPadBottom: 0, resTitleH: P(28.8), resTitleGap: P(12),
      fResTitle: P(18), fResTeam: P(14), fResSeat: P(11), fResName: P(18), fResScore: P(18), fResRank: P(12),
    }
    m.schCardW = P(108)                    // 与官网 .future-seat 同尺寸
    m.schCardH = m.schCardW / 1.618
    m.resCardW = (m.resBlockW - 2 * m.resPadX - 3 * P(12)) / 4
    m.resCardH = P(103)
    m.resCardGap = P(12)
    m.resBlockH = m.resPadTop + m.resTitleH + m.resTitleGap + m.resCardH + m.resTitleGap + m.resPadBottom
    m.contentTop = padY + m.headerH
    return m
  }
  
  /* ============================================================
     SVG 拼装
     ============================================================ */
  function svgOpen(W, H) {
    return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
      + 'width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">'
      + '<style>text{font-family:' + FONT + ';}</style>'
      + '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#ffffff"/>'
  }
  function textSvg(str, x, y, o) {
    o = o || {}
    const a = ['x="' + num(x) + '"', 'y="' + num(y) + '"', 'font-size="' + num(o.size || 16) + '"']
    if (o.weight) a.push('font-weight="' + o.weight + '"')
    a.push('fill="' + (o.fill || '#1a1a1a') + '"')
    if (o.anchor) a.push('text-anchor="' + o.anchor + '"')
    if (o.opacity != null && o.opacity !== 1) a.push('opacity="' + o.opacity + '"')
    return '<text ' + a.join(' ') + '>' + esc(str) + '</text>'
  }
  function textCenter(str, cx, cy, o) {
    o = o || {}
    const merged = { anchor: 'middle' }
    for (const k in o) merged[k] = o[k]
    return textSvg(str, cx, cy + (merged.size || 16) * 0.35, merged)
  }
  function rectSvg(x, y, w, h, fill, rx, stroke) {
    let s = '<rect x="' + num(x) + '" y="' + num(y) + '" width="' + num(w) + '" height="' + num(h) + '"'
      + ' rx="' + num(rx) + '" fill="' + fill + '"'
    if (stroke) s += ' stroke="' + stroke + '" stroke-width="1"'
    return s + '/>'
  }
  
  // 一行赛程：左侧 时间/阶段/半庄号/直播，右侧 4 张官网同款队伍卡（不写选手）
  function svgScheduleRow(it, x, y, m) {
    const p = []
    const cw = m.schCardW, ch = m.schCardH
    const cy = y + ch / 2
    const roundTxt = it.roundNo ? '第' + it.roundNo + '半庄' : ''
    const rest = [it.stage, roundTxt].filter(Boolean).join(' ')
  
    if (it.time) p.push(textCenter(it.time, x + m.timeW / 2, cy, { size: m.fTime, fill: '#1a1a1a' }))
    if (rest) p.push(textSvg('·  ' + rest, x + m.timeW, cy + m.fStage * 0.35, { size: m.fStage, weight: 600, fill: '#1a1a1a' }))
  
    if (it.live) {
      const bw = m.liveW
      const bh = num(m.fLive * 2.1)
      const bx = x + m.metaW - bw
      const by = cy - bh / 2
      const col = it.live === '直播' ? ['#e8f5ec', '#116423'] : ['#f0f1f2', '#8a8a8a']
      p.push(rectSvg(bx, by, bw, bh, col[0], bh / 2))
      p.push(textCenter(it.live, bx + bw / 2, by + bh / 2, { size: m.fLive, weight: 700, fill: col[1] }))
    }
  
    let cx = x + m.metaW + m.metaGap
    for (let i = 0; i < 4; i++) {
      const team = (it.teams && it.teams[i]) || ''
      const bg = team ? teamColor(team) : '#f1f1f1'
      const fg = team ? teamText(team) : '#b0b0b0'
      p.push(rectSvg(cx, y, cw, ch, bg, m.radius, '#cccccc'))
      p.push(textCenter(SEATS[i], cx + cw / 2, y + ch * 0.27, { size: m.fSeat, weight: 700, fill: fg, opacity: 0.6 }))
      p.push(textCenter(team || '待定', cx + cw / 2, y + ch * 0.63, { size: m.fTeam, weight: 700, fill: fg }))
      cx += cw + m.schCardGap
    }
    return p.join('')
  }
  
  // 一场赛果：严格对应官网 .game-card / .game-player 的尺寸与排版
  function svgResultBlock(it, x, y, m) {
    const p = []
    const bw = m.resBlockW
    const bx = x + (m.colW - bw) / 2
  
    const roundTxt = it.roundNo ? '第' + it.roundNo + '半庄' : ''
    const title = [it.stage, roundTxt].filter(Boolean).join(' ')
    const titleY = y + m.resPadTop
    p.push('<line x1="' + num(bx + m.resPadX + m.s * 2) + '" y1="' + num(titleY + m.s * 2) + '" x2="' + num(bx + m.resPadX + m.s * 2) + '" y2="' + num(titleY + m.resTitleH - m.s * 2) + '" stroke="#116423" stroke-width="' + num(m.s * 4) + '"/>')
    p.push(textSvg(title, bx + m.resPadX + m.s * 10, titleY + m.fResTitle, { size: m.fResTitle, weight: 700 }))
  
    const seats = deriveSeats(it.seats)
    const cardY = titleY + m.resTitleH + m.resTitleGap
    const cw = m.resCardW, ch = m.resCardH
    let cx = bx + m.resPadX
    for (let i = 0; i < 4; i++) {
      const s = seats[i]
      const bg = s.team ? teamColor(s.team) : '#f1f1f1'
      const fg = s.team ? teamText(s.team) : '#b0b0b0'
      p.push(rectSvg(cx, cardY, cw, ch, bg, m.radius, '#cccccc'))
      p.push(textSvg(s.team || '待定', cx + m.s * 8, cardY + m.s * 6 + m.fResTeam, { size: m.fResTeam, weight: 700, fill: fg, opacity: 0.9 }))
      p.push(textCenter(SEATS[i], cx + cw / 2, cardY + ch * 0.17, { size: m.fResSeat, weight: 700, fill: fg, opacity: 0.85 }))
      p.push(textCenter(s.name || '—', cx + cw / 2, cardY + ch * 0.37, { size: m.fResName, weight: 700, fill: fg }))
      p.push(textCenter(String(s.score), cx + cw / 2, cardY + ch * 0.61, { size: m.fResScore, weight: 700, fill: fg }))
      p.push(textCenter(s.rank + '位', cx + cw / 2, cardY + ch * 0.83, { size: m.fResRank, weight: 700, fill: fg, opacity: 0.9 }))
      cx += cw + m.resCardGap
    }
    return p.join('')
  }
  
  /* ============================================================
     生成整幅 SVG
     ============================================================ */
  function buildImage() {
    const m = cfg()
    const mode = state.mode
    const items = sortedItems()
    const rowH = mode === 'schedule' ? m.schCardH : m.resBlockH
    const rowGap = mode === 'schedule' ? m.rowGap : m.resRowGap
  
    if (items.length === 0) {
      const W = m.W, H = Math.round(m.contentTop + m.s * 150)
      const svg = svgOpen(W, H)
        + '<text x="' + W / 2 + '" y="' + (H / 2) + '" text-anchor="middle" font-size="' + Math.round(22 * (W / 1080)) + '" fill="#c0c0c0">还没有内容，先在左边添加吧</text>'
        + '</svg>'
      return { svg: svg, W: W, H: H }
    }
  
    // 位置计算
    const pos = []
    let y = m.contentTop + m.s * 8
    let maxBottom = m.contentTop
    if (m.cols === 1) {
      items.forEach(function (it) {
        pos.push({ kind: 'item', it: it, x: m.padX, y: y })
        maxBottom = Math.max(maxBottom, y + rowH)
        y += rowH + rowGap
      })
    } else {
      let col = 0
      items.forEach(function (it) {
        const x = m.padX + col * (m.colW + m.colGap)
        pos.push({ kind: 'item', it: it, x: x, y: y })
        maxBottom = Math.max(maxBottom, y + rowH)
        col++
        if (col >= m.cols) { col = 0; y += rowH + rowGap }
      })
    }
    const H = Math.ceil(maxBottom + m.padY)
  
    // 页眉
    const titleDate = items.find(function (i) { return i.date })?.date || ''
    const big = mode === 'schedule'
      ? 'PKUML ' + (titleDate ? titleDate + ' ' : '') + '赛程预告'
      : 'PKUML ' + (titleDate ? titleDate + ' ' : '') + '赛果'
  
    const p = [svgOpen(m.W, H)]
    p.push(textSvg(big, m.padX, m.padY + m.titleBase, { size: m.fTitle, weight: 800 }))
    const lh = m.logoH
    p.push('<image x="' + num(m.W - m.padX - lh) + '" y="' + num(m.padY + m.logoY) + '" width="' + num(lh) + '" height="' + num(lh) + '"'
      + ' xlink:href="' + LOGO_SRC + '" href="' + LOGO_SRC + '" preserveAspectRatio="xMidYMid meet"/>')
    p.push('<line x1="' + num(m.padX) + '" y1="' + num(m.contentTop - 1) + '" x2="' + num(m.W - m.padX) + '" y2="' + num(m.contentTop - 1) + '" stroke="#e8e8e8" stroke-width="1"/>')
  
    // 内容
    pos.forEach(function (o) {
      if (mode === 'schedule') {
        p.push(svgScheduleRow(o.it, o.x, o.y, m))
      } else {
        p.push(svgResultBlock(o.it, o.x, o.y, m))
      }
    })
    p.push('</svg>')
    return { svg: p.join(''), W: m.W, H: H }
  }
  
  
  return buildImage()
}

/** Generate the original poster layout, with one full date header for each date. */
export function buildSchedulePoster(games, mode) {
  if (!['schedule', 'result'].includes(mode)) throw new Error('不支持的导出类型')
  if (!games.length) throw new Error('请先选择要导出的记录')
  const items = games.map((game) => {
    const storedSeats = game.seats ?? []
    const seats = SEATS.map((seat, i) => storedSeats.find((item) => item.seat === seat) ?? storedSeats[i] ?? {})
    return {
      stage: game.stage ?? '', roundNo: int(game.round), date: game.date ?? '',
      time: game.time ?? '', live: game.live_status ?? '',
      teams: seats.map((seat) => seat.team ?? ''),
      seats: seats.map((seat) => ({ team: seat.team ?? '', name: seat.player ?? seat.name ?? '', score: Number(seat.points ?? 0) })),
    }
  }).sort((a, b) => a.date.localeCompare(b.date) || a.roundNo - b.roundNo)
  const dates = new Map()
  for (const item of items) {
    if (!dates.has(item.date)) dates.set(item.date, [])
    dates.get(item.date).push(item)
  }
  const images = [...dates.values()].map((group) => buildDateImage(group, mode))
  if (images.length === 1) return images[0]
  const W = images[0].W
  let H = 0
  const groups = images.map((image) => {
    const content = image.svg.slice(image.svg.indexOf('>') + 1, image.svg.lastIndexOf('</svg>'))
    const group = '<g transform="translate(0 ' + H + ')">' + content + '</g>'
    H += image.H
    return group
  })
  return {
    W, H,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + groups.join('') + '</svg>',
  }
}

/** Rasterize entirely in the browser; the SVG includes every image asset. */
export async function posterPng(image) {
  const width = Math.round(image.W * 2), height = Math.round(image.H * 2)
  if (width > 16000 || height > 16000 || width * height > 100000000) {
    throw new Error('图片过大，请减少勾选数量后分批导出')
  }
  await document.fonts.ready
  const url = URL.createObjectURL(new Blob([image.svg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = new Image()
    await new Promise((resolve, reject) => {
      img.onload = resolve
      img.onerror = () => reject(new Error('SVG 渲染失败'))
      img.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建图片画布')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('PNG 导出失败')
    return blob
  } finally {
    URL.revokeObjectURL(url)
  }
}

