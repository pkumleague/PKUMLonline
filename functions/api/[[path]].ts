// Cloudflare Pages Functions catch-all for /api/*
// Route B: all database access is server-side via D1.
// The frontend talks to these endpoints through src/lib/supabase.ts,
// which keeps the existing page code's Supabase-like API surface.
//
// @ts-nocheck - intentionally untyped: wrangler/esbuild strips types and D1
// type declarations are not needed in the Astro tsconfig.

import { validatePenalty } from '../../src/lib/penalties'
import roster from '../../data/current_roster.json'
import teams from '../../data/teams.json'
import { commitStandings, readStandings } from '../../src/lib/serverStandings'
import { standingsSeason } from '../../src/lib/standingsSnapshot'
import { editConflict, editVersion, guardedDatabase } from '../../src/lib/editGuard'

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS })
}

function error(message, status = 400) {
  return json({ error: { message } }, status)
}

async function readBody(request) {
  try {
    const text = await request.text()
    return text ? JSON.parse(text) : {}
  } catch {
    return {}
  }
}

function parseJson(value, fallback = null) {
  if (value == null || value === '') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function toJson(value) {
  return value == null ? null : JSON.stringify(value)
}

function gameFromRow(row) {
  if (!row) return row
  return { ...row, seats: parseJson(row.seats, []) }
}

function roundFromRow(row) {
  if (!row) return row
  return {
    ...row,
    riichi: parseJson(row.riichi, [false, false, false, false]),
    tsumo_points: parseJson(row.tsumo_points, null),
    tenpai: parseJson(row.tenpai, null),
    override: parseJson(row.override, null),
  }
}

function unarrangedFromRow(row) {
  if (!row) return row
  return { ...row, seats: parseJson(row.seats, []) }
}

function sameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function validDraftGames(games) {
  if (!Array.isArray(games)) return false
  const ids = new Set()
  return games.every((game) => {
    if (!game || !game.id || !game.season || !game.stage || !game.date || !Array.isArray(game.seats) || game.seats.length !== 4) return false
    if (ids.has(game.id)) return false
    ids.add(game.id)
    return true
  })
}

function validDraftUnarranged(games) {
  if (!Array.isArray(games)) return false
  const keys = new Set()
  return games.every((game) => {
    if (!game || !game.id || !game.season || !game.stage || !Number.isInteger(Number(game.seq)) || Number(game.seq) < 1 || !Array.isArray(game.seats) || game.seats.length !== 4) return false
    const key = `${game.season}__${game.stage}__${game.seq}`
    if (keys.has(key)) return false
    keys.add(key)
    return true
  })
}

function scheduleFieldsChanged(base, draft) {
  return ['season', 'stage', 'date', 'time', 'round', 'live_status', 'seats']
    .some((field) => !sameJson(base[field], draft[field]))
}

function newId() {
  return crypto.randomUUID()
}

function randomToken() {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function toHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return toHex(digest)
}

async function hashPassword(password) {
  const salt = new Uint8Array(16)
  crypto.getRandomValues(salt)
  const iterations = 100000
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256,
  )
  return `pbkdf2$${iterations}$${toHex(salt)}$${toHex(bits)}`
}

async function verifyPassword(password, stored) {
  if (!stored) return false
  const [scheme, iterStr, saltHex, hashHex] = String(stored).split('$')
  if (scheme !== 'pbkdf2') return false
  const iterations = Number(iterStr) || 100000
  const salt = Uint8Array.from(saltHex.match(/.{2}/g) || [], (h) => parseInt(h, 16))
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256,
  )
  const actual = toHex(bits)
  if (actual.length !== hashHex.length) return false
  let diff = 0
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ hashHex.charCodeAt(i)
  return diff === 0
}

function bearerToken(request) {
  const header = request.headers.get('Authorization') || ''
  return header.startsWith('Bearer ') ? header.slice(7) : null
}

async function getAuth(env, request) {
  const token = bearerToken(request)
  if (!token) return null
  const tokenHash = await sha256Hex(token)
  const row = await env.DB.prepare(
    `select p.*, s.expires_at
     from sessions s
     join profiles p on p.id = s.user_id
     where s.token_hash = ?1 and s.expires_at > datetime('now')
     limit 1`,
  )
    .bind(tokenHash)
    .first()
  if (!row) return null
  return {
    token,
    tokenHash,
    user: { id: row.id, email: row.email },
    profile: {
      id: row.id,
      email: row.email,
      role: row.role,
      team: row.team ?? null,
      display_name: row.display_name ?? null,
    },
  }
}

function sessionPayload(auth) {
  if (!auth) return { session: null }
  return {
    session: {
      access_token: auth.token,
      user: auth.user,
      profile: auth.profile,
    },
  }
}

async function requireRole(env, request, roles, message = 'forbidden') {
  const auth = await getAuth(env, request)
  if (!auth) return { auth: null, response: error('未登录或会话已过期', 401) }
  if (!roles.includes(auth.profile.role)) return { auth, response: error(message, 403) }
  return { auth, response: null }
}

async function listPenalties(env) {
  const rows = await allRows(env.DB.prepare("select id, season, stage, date, target_type, team, player, amount, reason, (select version from edit_versions where resource = 'penalties' and record_id = penalties.id) as edit_version from penalties order by date desc, created_at desc, id"))
  return json({ data: rows })
}

async function savePenalty(env, request, id = null) {
  const { auth, response } = await requireRole(env, request, id ? ['admin'] : ['admin', 'referee'])
  if (response) return response
  const body = await readBody(request)
  const validation = validatePenalty(body)
  if (validation) return error(validation)
  if (!teams.teams.some((team) => team.name === body.team)) return error('队伍不存在')
  if (body.target_type === 'player' && !roster.teams.some((team) => team.name === body.team && team.roster.includes(body.player))) return error('选手不属于该队伍')
  const values = [body.season, body.stage, body.date, body.target_type, body.team, body.target_type === 'player' ? body.player : null, body.amount, body.reason.trim()]
  if (id) {
    const existing = await env.DB.prepare('select id from penalties where id = ?1').bind(id).first()
    if (!existing) return error('判罚记录不存在', 404)
    await commitStandings(env.DB, [env.DB.prepare("update penalties set season = ?1, stage = ?2, date = ?3, target_type = ?4, team = ?5, player = ?6, amount = ?7, reason = ?8, updated_by = ?9, updated_at = datetime('now') where id = ?10")
      .bind(...values, auth.user.id, id)], { penaltyId: id, penalty: { ...body, id } })
  } else {
    id = crypto.randomUUID()
    await commitStandings(env.DB, [env.DB.prepare('insert into penalties (season, stage, date, target_type, team, player, amount, reason, created_by, updated_by, id) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)')
      .bind(...values, auth.user.id, auth.user.id, id)], { penaltyId: id, penalty: { ...body, id } })
  }
  return json({ data: { id } })
}

async function getGameRow(env, id) {
  return env.DB.prepare("select *, (select version from edit_versions where resource = 'games' and record_id = games.id) as edit_version from games where id = ?1").bind(id).first()
}

async function getRoundRow(env, id) {
  return env.DB.prepare('select * from rounds where id = ?1').bind(id).first()
}

async function allRows(stmt) {
  const res = await stmt.all()
  return res.results ?? []
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

async function handleAuthLogin(env, request) {
  const body = await readBody(request)
  const email = String(body.email || '').trim().toLowerCase()
  const password = String(body.password || '')
  if (!email || !password) return error('请输入邮箱和密码', 400)

  const profile = await env.DB.prepare('select * from profiles where email = ?1').bind(email).first()
  if (!profile) return error('邮箱或密码错误', 401)
  const ok = await verifyPassword(password, profile.password_hash)
  if (!ok) return error('邮箱或密码错误', 401)

  const token = randomToken()
  const tokenHash = await sha256Hex(token)
  await env.DB.prepare(
    "insert into sessions (token_hash, user_id, expires_at) values (?1, ?2, datetime('now', '+30 days'))",
  )
    .bind(tokenHash, profile.id)
    .run()

  return json({
    session: {
      access_token: token,
      user: { id: profile.id, email: profile.email },
      profile: {
        id: profile.id,
        email: profile.email,
        role: profile.role,
        team: profile.team ?? null,
        display_name: profile.display_name ?? null,
      },
    },
  })
}

async function handleAuthLogout(env, request) {
  const token = bearerToken(request)
  if (token) {
    const tokenHash = await sha256Hex(token)
    await env.DB.prepare('delete from sessions where token_hash = ?1').bind(tokenHash).run()
  }
  return json({ ok: true })
}

async function handleAuthMe(env, request) {
  const auth = await getAuth(env, request)
  return json(sessionPayload(auth))
}

// ---------------------------------------------------------------------------
// Public reads
// ---------------------------------------------------------------------------

async function listGames(env) {
  const rows = await allRows(env.DB.prepare("select *, (select version from edit_versions where resource = 'games' and record_id = games.id) as edit_version from games order by date asc"))
  return json({ data: rows.map(gameFromRow) })
}

async function getGame(env, id) {
  const row = await getGameRow(env, id)
  if (!row) return error('game not found', 404)
  return json({ data: gameFromRow(row) })
}

async function listAnnouncements(env) {
  const rows = await allRows(env.DB.prepare('select * from announcements order by date desc'))
  return json({ data: rows })
}

async function getAnnouncement(env, id) {
  const row = await env.DB.prepare('select * from announcements where id = ?1').bind(id).first()
  if (!row) return error('announcement not found', 404)
  return json({ data: row })
}

async function listUnarranged(env) {
  const rows = await allRows(env.DB.prepare("select *, (select version from edit_versions where resource = 'unarranged' and record_id = unarranged_games.id) as edit_version from unarranged_games order by seq asc"))
  return json({ data: rows.map(unarrangedFromRow) })
}

async function getUnarranged(env, id) {
  const row = await env.DB.prepare("select *, (select version from edit_versions where resource = 'unarranged' and record_id = unarranged_games.id) as edit_version from unarranged_games where id = ?1").bind(id).first()
  if (!row) return error('unarranged game not found', 404)
  return json({ data: unarrangedFromRow(row) })
}

async function listRounds(env, request, gameId) {
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  const auth = await getAuth(env, request)
  const role = auth?.profile.role ?? null
  if (game.status !== 'finished' && role !== 'admin' && role !== 'referee') {
    return error('forbidden', 403)
  }
  const rows = await allRows(
    env.DB.prepare('select * from rounds where game_id = ?1 order by "order" asc').bind(gameId),
  )
  return json({ data: rows.map(roundFromRow) })
}

async function getLiveState(env, gameId) {
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  const row = await env.DB.prepare('select state, revision, updated_at from live_states where game_id = ?1')
    .bind(gameId)
    .first()
  if (!row) return json({ data: null, revision: 0 })
  return json({ data: parseJson(row.state, null), revision: Number(row.revision), updated_at: row.updated_at })
}

async function updateLiveState(env, request, gameId) {
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  const auth = await getAuth(env, request)
  const role = auth?.profile.role ?? null
  const canWrite = game.status === 'upcoming' && (role === 'admin' || role === 'referee')
  if (!canWrite) return error('forbidden', 403)

  const body = await readBody(request)
  const state = body.state ?? body
  const baseRevision = Number(body.baseRevision)
  if (!state || typeof state !== 'object') return error('state is required')
  if (String(state.gameId ?? gameId) !== gameId) return error('state gameId mismatch')
  if (!Number.isInteger(baseRevision) || baseRevision < 0) return error('baseRevision must be a non-negative integer')

  let saved = null
  if (baseRevision === 0) {
    saved = await env.DB.prepare(
      `insert into live_states (game_id, state, revision, updated_at)
       values (?1, ?2, 1, datetime('now'))
       on conflict(game_id) do nothing
       returning revision, updated_at`,
    )
      .bind(gameId, toJson(state))
      .first()
    if (saved) await env.DB.prepare('delete from live_source_acks where game_id = ?1').bind(gameId).run()
  } else {
    saved = await env.DB.prepare(
      `update live_states
       set state = ?2, revision = revision + 1, updated_at = datetime('now')
       where game_id = ?1 and revision = ?3
       returning revision, updated_at`,
    )
      .bind(gameId, toJson(state), baseRevision)
      .first()
  }

  if (!saved) {
    const current = await env.DB.prepare('select state, revision, updated_at from live_states where game_id = ?1').bind(gameId).first()
    const currentState = parseJson(current?.state, null)
    if (state.publishId && currentState?.publishId === state.publishId) {
      return json({ ok: true, revision: Number(current.revision), updated_at: current.updated_at, duplicate: true })
    }
    return json({ error: { message: 'live state conflict', currentRevision: Number(current?.revision ?? 0) } }, 409)
  }
  return json({ ok: true, revision: Number(saved.revision), updated_at: saved.updated_at })
}

async function acknowledgeLiveState(env, request, gameId) {
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  const body = await readBody(request)
  const sourceId = String(body.sourceId ?? 'main')
  const revision = Number(body.revision)
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(sourceId)) return error('invalid sourceId')
  if (!Number.isInteger(revision) || revision < 1) return error('invalid revision')
  const current = await env.DB.prepare('select revision from live_states where game_id = ?1').bind(gameId).first()
  if (!current || revision > Number(current.revision)) return error('unknown revision', 409)
  await env.DB.prepare(
    `insert into live_source_acks (game_id, source_id, revision, last_seen_at)
     values (?1, ?2, ?3, datetime('now'))
     on conflict(game_id, source_id) do update
     set revision = max(live_source_acks.revision, excluded.revision), last_seen_at = excluded.last_seen_at`,
  )
    .bind(gameId, sourceId, revision)
    .run()
  return json({ ok: true })
}

async function getLiveAcknowledgement(env, request, gameId) {
  const { response } = await requireRole(env, request, ['admin', 'referee'])
  if (response) return response
  const sourceId = new URL(request.url).searchParams.get('sourceId') ?? 'main'
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(sourceId)) return error('invalid sourceId')
  const row = await env.DB.prepare(
    `select revision, last_seen_at,
            max(0, unixepoch('now') - unixepoch(last_seen_at)) as age_seconds
     from live_source_acks where game_id = ?1 and source_id = ?2`,
  )
    .bind(gameId, sourceId)
    .first()
  return json({
    data: row ? {
      revision: Number(row.revision),
      lastSeenAt: row.last_seen_at,
      ageSeconds: Number(row.age_seconds),
    } : null,
  })
}

// ---------------------------------------------------------------------------
// Admin writes: announcements / games / unarranged
// ---------------------------------------------------------------------------

async function createAnnouncement(env, request) {
  const { auth, response } = await requireRole(env, request, ['admin'], '仅管理员可管理公告')
  if (response) return response
  const body = await readBody(request)
  const date = String(body.date || '')
  const title = String(body.title || '')
  const category = String(body.category || '公告')
  const text = String(body.body || '')
  if (!date || !title) return error('date and title are required')
  const id = newId()
  await env.DB.prepare(
    'insert into announcements (id, date, title, category, body) values (?1, ?2, ?3, ?4, ?5)',
  )
    .bind(id, date, title, category, text)
    .run()
  return json({ data: { id, date, title, category, body: text } })
}

async function updateAnnouncement(env, request, id) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理公告')
  if (response) return response
  const body = await readBody(request)
  const existing = await env.DB.prepare('select * from announcements where id = ?1').bind(id).first()
  if (!existing) return error('announcement not found', 404)
  const date = body.date !== undefined ? String(body.date) : existing.date
  const title = body.title !== undefined ? String(body.title) : existing.title
  const category = body.category !== undefined ? String(body.category) : existing.category
  const text = body.body !== undefined ? String(body.body) : existing.body
  await env.DB.prepare(
    'update announcements set date = ?1, title = ?2, category = ?3, body = ?4 where id = ?5',
  )
    .bind(date, title, category, text, id)
    .run()
  return json({ data: { id, date, title, category, body: text } })
}

async function deleteAnnouncement(env, request, id) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理公告')
  if (response) return response
  await env.DB.prepare('delete from announcements where id = ?1').bind(id).run()
  return json({ ok: true })
}

async function createGame(env, request) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理赛程')
  if (response) return response
  const body = await readBody(request)
  const season = String(body.season || '')
  const stage = String(body.stage || '')
  const date = String(body.date || '')
  const time = body.time != null && body.time !== '' ? String(body.time) : null
  const round = body.round != null && body.round !== '' ? String(body.round) : null
  const liveStatus = body.live_status != null && body.live_status !== '' ? String(body.live_status) : null
  const seats = Array.isArray(body.seats) ? body.seats : []
  if (!season || !stage || !date || seats.length !== 4) return error('invalid game payload')
  const id = newId()
  await env.DB.prepare(
    `insert into games (id, season, stage, date, time, round, status, live_status, seats)
     values (?1, ?2, ?3, ?4, ?5, ?6, 'upcoming', ?7, ?8)`,
  )
    .bind(id, season, stage, date, time, round, liveStatus, toJson(seats))
    .run()
  return json({ data: { id } })
}

async function updateGame(env, request, id) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理赛程')
  if (response) return response
  const body = await readBody(request)
  const existing = await getGameRow(env, id)
  if (!existing) return error('game not found', 404)
  const season = body.season !== undefined ? String(body.season) : existing.season
  const stage = body.stage !== undefined ? String(body.stage) : existing.stage
  const date = body.date !== undefined ? String(body.date) : existing.date
  const time = body.time !== undefined ? (body.time == null || body.time === '' ? null : String(body.time)) : existing.time
  const round = body.round !== undefined ? (body.round == null || body.round === '' ? null : String(body.round)) : existing.round
  const liveStatus = body.live_status !== undefined ? (body.live_status == null || body.live_status === '' ? null : String(body.live_status)) : existing.live_status
  const seats = body.seats !== undefined ? (Array.isArray(body.seats) ? toJson(body.seats) : existing.seats) : existing.seats
  const statement = env.DB.prepare(
    `update games set season = ?1, stage = ?2, date = ?3, time = ?4, round = ?5,
     live_status = ?6, seats = ?7 where id = ?8`,
  )
    .bind(season, stage, date, time, round, liveStatus, seats, id)
  await commitStandings(env.DB, [statement], { gameId: id, game: { season, stage, date, time, round, live_status: liveStatus, seats } })
  return json({ ok: true })
}

async function deleteGame(env, request, id) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理赛程')
  if (response) return response
  // Explicitly delete child rounds first (do not rely on SQLite FK cascade).
  const statements = [
    env.DB.prepare('delete from live_states where game_id = ?1').bind(id),
    env.DB.prepare('delete from rounds where game_id = ?1').bind(id),
    env.DB.prepare('delete from games where id = ?1').bind(id),
  ]
  await commitStandings(env.DB, statements, { gameId: id })
  return json({ ok: true })
}

async function createUnarranged(env, request) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理未安排赛程')
  if (response) return response
  const body = await readBody(request)
  const season = String(body.season || '')
  const stage = String(body.stage || '常规赛')
  const seq = Number(body.seq)
  const seats = Array.isArray(body.seats) ? body.seats : []
  if (!season || !stage || !Number.isInteger(seq) || seq < 1 || seats.length !== 4) return error('invalid unarranged payload')
  const duplicate = await env.DB.prepare(
    'select id from unarranged_games where season = ?1 and stage = ?2 and seq = ?3',
  )
    .bind(season, stage, seq)
    .first()
  if (duplicate) return error('该赛季该阶段序号已存在', 400)
  const id = newId()
  await env.DB.prepare(
    'insert into unarranged_games (id, season, stage, seq, seats) values (?1, ?2, ?3, ?4, ?5)',
  )
    .bind(id, season, stage, seq, toJson(seats))
    .run()
  return json({ data: { id } })
}

async function updateUnarranged(env, request, id) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理未安排赛程')
  if (response) return response
  const body = await readBody(request)
  const existing = await env.DB.prepare('select * from unarranged_games where id = ?1').bind(id).first()
  if (!existing) return error('unarranged game not found', 404)
  const season = body.season !== undefined ? String(body.season) : existing.season
  const stage = body.stage !== undefined ? String(body.stage) : existing.stage
  const seq = body.seq !== undefined ? Number(body.seq) : existing.seq
  if (!Number.isInteger(seq) || seq < 1) return error('序号须为正整数')
  const seats = body.seats !== undefined ? toJson(body.seats) : existing.seats
  const duplicate = await env.DB.prepare(
    'select id from unarranged_games where season = ?1 and stage = ?2 and seq = ?3 and id <> ?4',
  )
    .bind(season, stage, seq, id)
    .first()
  if (duplicate) return error('该赛季该阶段序号已存在', 400)
  await env.DB.prepare(
    'update unarranged_games set season = ?1, stage = ?2, seq = ?3, seats = ?4 where id = ?5',
  )
    .bind(season, stage, seq, seats, id)
    .run()
  return json({ ok: true })
}

async function deleteUnarranged(env, request, id) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理未安排赛程')
  if (response) return response
  await env.DB.prepare('delete from unarranged_games where id = ?1').bind(id).run()
  return json({ ok: true })
}

async function currentSchedule(env) {
  const [games, unarranged] = await Promise.all([
    allRows(env.DB.prepare('select * from games order by date asc')),
    allRows(env.DB.prepare('select * from unarranged_games order by seq asc')),
  ])
  return {
    games: games.map(gameFromRow),
    unarranged: unarranged.map(unarrangedFromRow),
  }
}

async function scheduleDraftState(env) {
  const row = await env.DB.prepare('select * from schedule_draft_state where id = 1').first()
  if (row) {
    const baseGames = parseJson(row.base_games, [])
    const games = parseJson(row.draft_games, [])
    const baseUnarranged = parseJson(row.base_unarranged, [])
    const unarranged = parseJson(row.draft_unarranged, [])
    if (!sameJson(baseGames, games) || !sameJson(baseUnarranged, unarranged)) {
      return { hasChanges: true, baseGames, games, baseUnarranged, unarranged, updatedAt: row.updated_at }
    }
  }
  const current = await currentSchedule(env)
  return { hasChanges: false, baseGames: current.games, games: current.games, baseUnarranged: current.unarranged, unarranged: current.unarranged, updatedAt: null }
}

async function getScheduleDraft(env, request) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理赛程草稿')
  if (response) return response
  const draft = await scheduleDraftState(env)
  return json({ data: { hasChanges: draft.hasChanges, games: draft.games, unarranged: draft.unarranged, updatedAt: draft.updatedAt } })
}

async function saveScheduleDraft(env, request) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理赛程草稿')
  if (response) return response
  const body = await readBody(request)
  const games = body.games
  const unarranged = body.unarranged
  if (!validDraftGames(games) || !validDraftUnarranged(unarranged)) return error('invalid schedule draft', 400)

  const current = await scheduleDraftState(env)
  if (sameJson(current.baseGames, games) && sameJson(current.baseUnarranged, unarranged)) {
    await env.DB.prepare('delete from schedule_draft_state where id = 1').run()
    return json({ ok: true })
  }
  await env.DB.prepare(
    `insert into schedule_draft_state (id, base_games, draft_games, base_unarranged, draft_unarranged, updated_at)
     values (1, ?1, ?2, ?3, ?4, datetime('now'))
     on conflict(id) do update set draft_games = excluded.draft_games, draft_unarranged = excluded.draft_unarranged, updated_at = excluded.updated_at`,
  )
    .bind(toJson(current.baseGames), toJson(games), toJson(current.baseUnarranged), toJson(unarranged))
    .run()
  return json({ ok: true })
}

async function discardScheduleDraft(env, request) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理赛程草稿')
  if (response) return response
  await env.DB.prepare('delete from schedule_draft_state where id = 1').run()
  return json({ ok: true })
}

async function publishScheduleDraft(env, request) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可管理赛程草稿')
  if (response) return response
  const draft = await scheduleDraftState(env)
  if (!draft.hasChanges) return json({ ok: true })

  const live = await currentSchedule(env)
  const baseGames = new Map(draft.baseGames.map((game) => [game.id, game]))
  const draftGames = new Map(draft.games.map((game) => [game.id, game]))
  const liveGames = new Map(live.games.map((game) => [game.id, game]))
  const statements = []
  const standingsChanges = []

  for (const [id, game] of draftGames) {
    const base = baseGames.get(id)
    const liveGame = liveGames.get(id)
    if (!base && !liveGame) {
      statements.push(
        env.DB.prepare(
          `insert into games (id, season, stage, date, time, round, status, live_status, seats)
           values (?1, ?2, ?3, ?4, ?5, ?6, 'upcoming', ?7, ?8)`,
        ).bind(id, game.season, game.stage, game.date, game.time ?? null, game.round ?? null, game.live_status ?? null, toJson(game.seats)),
      )
      continue
    }
    if (!base || !liveGame || !scheduleFieldsChanged(base, game)) continue
    const seats = sameJson(base.seats, game.seats) ? liveGame.seats : game.seats
    standingsChanges.push({ id, patch: { season: game.season, stage: game.stage, date: game.date,
      time: game.time ?? null, round: game.round ?? null, live_status: game.live_status ?? null, seats } })
    statements.push(
      env.DB.prepare(
        `update games set season = ?1, stage = ?2, date = ?3, time = ?4, round = ?5,
         live_status = ?6, seats = ?7 where id = ?8`,
      ).bind(game.season, game.stage, game.date, game.time ?? null, game.round ?? null, game.live_status ?? null, toJson(seats), id),
    )
  }

  for (const [id, base] of baseGames) {
    if (draftGames.has(id)) continue
    const liveGame = liveGames.get(id)
    if (!liveGame) continue
    if (liveGame.status !== base.status) return error('有赛果已实时更新，请刷新赛程草稿后再发布', 409)
    standingsChanges.push({ id })
    statements.push(
      env.DB.prepare('delete from live_states where game_id = ?1').bind(id),
      env.DB.prepare('delete from rounds where game_id = ?1').bind(id),
      env.DB.prepare('delete from games where id = ?1').bind(id),
    )
  }

  statements.push(env.DB.prepare('delete from unarranged_games'))
  for (const game of draft.unarranged) {
    statements.push(
      env.DB.prepare('insert into unarranged_games (id, season, stage, seq, seats) values (?1, ?2, ?3, ?4, ?5)')
        .bind(game.id, game.season, game.stage, Number(game.seq), toJson(game.seats)),
    )
  }
  statements.push(env.DB.prepare('delete from schedule_draft_state where id = 1'))
  await commitStandings(env.DB, statements, { games: standingsChanges })
  return json({ ok: true })
}

async function arrangeUnarranged(env, request, id) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可安排赛程')
  if (response) return response
  const body = await readBody(request)
  const template = await env.DB.prepare('select * from unarranged_games where id = ?1').bind(id).first()
  if (!template) return error('unarranged game not found', 404)
  const date = String(body.date || '')
  if (!date) return error('date is required')
  const gameId = newId()
  await env.DB.batch([
    env.DB.prepare(
      `insert into games (id, season, stage, date, time, round, status, live_status, seats)
       values (?1, ?2, ?3, ?4, ?5, ?6, 'upcoming', ?7, ?8)`,
    )
      .bind(
        gameId,
        template.season,
        template.stage,
        date,
        body.time && body.time !== '' ? String(body.time) : null,
        body.round && body.round !== '' ? String(body.round) : null,
        body.live_status && body.live_status !== '' ? String(body.live_status) : null,
        template.seats,
      ),
    env.DB.prepare('delete from unarranged_games where id = ?1').bind(id),
  ])
  return json({ data: { id: gameId } })
}

// ---------------------------------------------------------------------------
// Rounds + match/captain operations
// ---------------------------------------------------------------------------

async function upsertRound(env, request, gameId) {
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  const auth = await getAuth(env, request)
  const role = auth?.profile.role ?? null
  const canWrite =
    role === 'admin' || (role === 'referee' && game.status === 'upcoming')
  if (!canWrite) return error('forbidden', 403)

  const body = await readBody(request)
  const round = body.round || body
  const order = Number(round.order)
  if (!Number.isInteger(order) || order < 1) return error('order is required')

  const existing = await env.DB.prepare(
    'select id from rounds where game_id = ?1 and "order" = ?2',
  )
    .bind(gameId, order)
    .first()
  if (existing) {
    // Partial upsert: only update fields that are present in the payload.
    // This is important for the result page's "save overrides" call, which sends
    // only { game_id, order, override, riichi } and must not wipe win_type etc.
    const updates = []
    const values = []
    if (round.win_type !== undefined) { updates.push('win_type = ?'); values.push(round.win_type) }
    if (round.riichi !== undefined) { updates.push('riichi = ?'); values.push(toJson(round.riichi)) }
    if (round.ron_winner !== undefined) { updates.push('ron_winner = ?'); values.push(round.ron_winner) }
    if (round.ron_loser !== undefined) { updates.push('ron_loser = ?'); values.push(round.ron_loser) }
    if (round.ron_points !== undefined) { updates.push('ron_points = ?'); values.push(round.ron_points) }
    if (round.tsumo_winner !== undefined) { updates.push('tsumo_winner = ?'); values.push(round.tsumo_winner) }
    if (round.tsumo_points !== undefined) { updates.push('tsumo_points = ?'); values.push(toJson(round.tsumo_points)) }
    if (round.tenpai !== undefined) { updates.push('tenpai = ?'); values.push(toJson(round.tenpai)) }
    if (round.override !== undefined) { updates.push('override = ?'); values.push(toJson(round.override)) }
    if (updates.length === 0) return json({ ok: true })
    values.push(gameId, order)
    await env.DB.prepare(
      `update rounds set ${updates.join(', ')} where game_id = ? and "order" = ?`,
    )
      .bind(...values)
      .run()
  } else {
    const id = round.id || newId()
    const winType = round.win_type ?? null
    const riichi = toJson(round.riichi ?? [false, false, false, false])
    const tsumoPoints = toJson(round.tsumo_points ?? null)
    const tenpai = toJson(round.tenpai ?? null)
    const override = toJson(round.override ?? null)
    await env.DB.prepare(
      `insert into rounds (id, game_id, "order", win_type, riichi, ron_winner, ron_loser,
       ron_points, tsumo_winner, tsumo_points, tenpai, override)
       values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    )
      .bind(
        id,
        gameId,
        order,
        winType,
        riichi,
        round.ron_winner ?? null,
        round.ron_loser ?? null,
        round.ron_points ?? null,
        round.tsumo_winner ?? null,
        tsumoPoints,
        tenpai,
        override,
      )
      .run()
  }
  return json({ ok: true })
}

async function updateRoundById(env, request, roundId) {
  const existing = await getRoundRow(env, roundId)
  if (!existing) return error('round not found', 404)
  const game = await getGameRow(env, existing.game_id)
  if (!game) return error('game not found', 404)
  const auth = await getAuth(env, request)
  const role = auth?.profile.role ?? null
  const canWrite = role === 'admin' || (role === 'referee' && game.status === 'upcoming')
  if (!canWrite) return error('forbidden', 403)

  const body = await readBody(request)
  const order = body.order !== undefined ? Number(body.order) : existing.order
  const update = []
  const values = []
  if (body.order !== undefined) { update.push('"order" = ?'); values.push(order) }
  if (body.win_type !== undefined) { update.push('win_type = ?'); values.push(body.win_type) }
  if (body.riichi !== undefined) { update.push('riichi = ?'); values.push(toJson(body.riichi)) }
  if (body.ron_winner !== undefined) { update.push('ron_winner = ?'); values.push(body.ron_winner) }
  if (body.ron_loser !== undefined) { update.push('ron_loser = ?'); values.push(body.ron_loser) }
  if (body.ron_points !== undefined) { update.push('ron_points = ?'); values.push(body.ron_points) }
  if (body.tsumo_winner !== undefined) { update.push('tsumo_winner = ?'); values.push(body.tsumo_winner) }
  if (body.tsumo_points !== undefined) { update.push('tsumo_points = ?'); values.push(toJson(body.tsumo_points)) }
  if (body.tenpai !== undefined) { update.push('tenpai = ?'); values.push(toJson(body.tenpai)) }
  if (body.override !== undefined) { update.push('override = ?'); values.push(toJson(body.override)) }
  if (update.length === 0) return json({ ok: true })
  values.push(roundId)
  await env.DB.prepare(`update rounds set ${update.join(', ')} where id = ?`).bind(...values).run()
  return json({ ok: true })
}

async function deleteRounds(env, request, gameId) {
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  const auth = await getAuth(env, request)
  const role = auth?.profile.role ?? null
  const canWrite = role === 'admin' || (role === 'referee' && game.status === 'upcoming')
  if (!canWrite) return error('forbidden', 403)

  const url = new URL(request.url)
  const after = url.searchParams.get('after')
  const winTypeNull = url.searchParams.get('winType') === 'null'
  if (after !== null) {
    const order = Number(after)
    if (!Number.isInteger(order)) return error('invalid after')
    await env.DB.prepare('delete from rounds where game_id = ?1 and "order" > ?2')
      .bind(gameId, order)
      .run()
    return json({ ok: true })
  }
  if (winTypeNull) {
    await env.DB.prepare('delete from rounds where game_id = ?1 and win_type is null')
      .bind(gameId)
      .run()
    return json({ ok: true })
  }
  return error('missing delete filter')
}

async function fillPlayers(env, request, gameId) {
  const { response } = await requireRole(env, request, ['admin', 'referee'], '仅管理员/裁判可批量填选手')
  if (response) return response
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  if (game.status !== 'upcoming') return error('game already finished')
  const body = await readBody(request)
  const inputSeats = Array.isArray(body.seats) ? body.seats : []
  if (inputSeats.length !== 4) return error('seats must be 4')
  const oldSeats = parseJson(game.seats, [])
  if (oldSeats.length !== 4) return error('game seats must be 4')
  const newSeats = oldSeats.map((old, i) => {
    const input = inputSeats[i] || {}
    if (old.seat !== input.seat || old.team !== input.team) {
      throw new Error(`seat ${i} does not match original game seats`)
    }
    return { ...old, player: input.player ?? null }
  })
  await commitStandings(env.DB, [env.DB.prepare('update games set seats = ?1 where id = ?2')
    .bind(toJson(newSeats), gameId)], { gameId, game: { seats: toJson(newSeats) } })
  return json({ data: newSeats })
}

async function assignPlayer(env, request, gameId) {
  const { auth, response } = await requireRole(env, request, ['captain', 'admin'], 'forbidden')
  if (response) return response
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  if (game.status !== 'upcoming') return error('game already finished')
  const body = await readBody(request)
  const player = String(body.player || '')
  if (!player) return error('player required')
  const seats = parseJson(game.seats, [])
  if (seats.length !== 4) return error('game seats must be 4')
  const role = auth.profile.role
  let idx = -1
  if (role === 'captain') {
    idx = seats.findIndex((s) => s.team === auth.profile.team)
  } else {
    idx = 0 // matches the old admin branch of assign_player RPC
  }
  if (idx < 0) return error('no assignable seat')
  const newSeats = seats.map((s, i) => (i === idx ? { ...s, player } : s))
  await commitStandings(env.DB, [env.DB.prepare('update games set seats = ?1 where id = ?2')
    .bind(toJson(newSeats), gameId)], { gameId, game: { seats: toJson(newSeats) } })
  return json({ data: newSeats })
}

async function finishGame(env, request, gameId) {
  const { auth, response } = await requireRole(env, request, ['referee', 'admin'], 'forbidden')
  if (response) return response
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  if (Number(request.headers.get('If-Match')) !== game.edit_version) throw editConflict()
  if (game.status !== 'upcoming' && auth.profile.role !== 'admin') return error('仅管理员可修改已提交赛果', 403)
  const body = await readBody(request)
  const inputSeats = Array.isArray(body.seats) ? body.seats : []
  if (inputSeats.length !== 4) return error('seats must be 4')
  const oldSeats = parseJson(game.seats, [])
  if (oldSeats.length !== 4) return error('game seats must be 4')

  let sum = 0
  const ranks = []
  const newSeats = oldSeats.map((old, i) => {
    const input = inputSeats[i] || {}
    if (
      old.seat !== input.seat ||
      old.team !== input.team ||
      old.player !== input.player ||
      old.player == null ||
      input.player == null ||
      input.rank == null ||
      input.points == null
    ) {
      throw new Error(`seat ${i} does not match original game seats or is incomplete`)
    }
    const points = Number(input.points)
    const rank = Number(input.rank)
    if (!Number.isFinite(points) || !Number.isInteger(rank)) throw new Error(`seat ${i} invalid data`)
    sum += points
    ranks.push(rank)
    return {
      seat: old.seat,
      team: old.team,
      player: old.player,
      rank,
      points,
      pt: input.pt !== undefined ? Number(input.pt) : old.pt,
    }
  })
  if (sum !== 100000) return error(`points total must be 100000, got ${sum}`)
  if (ranks.some((r) => r < 1 || r > 4)) return error('rank out of range')

  await commitStandings(env.DB, [
    env.DB.prepare("update games set seats = ?1, status = 'finished' where id = ?2")
      .bind(toJson(newSeats), gameId),
    env.DB.prepare('delete from live_states where game_id = ?1').bind(gameId),
    env.DB.prepare('delete from live_source_acks where game_id = ?1').bind(gameId),
  ], { gameId, game: { seats: toJson(newSeats), status: 'finished' } })
  return json({ data: newSeats })
}

async function unfinishGame(env, request, gameId) {
  const { response } = await requireRole(env, request, ['admin'], '仅管理员可退回赛果')
  if (response) return response
  const game = await getGameRow(env, gameId)
  if (!game) return error('game not found', 404)
  await commitStandings(env.DB, [env.DB.prepare("update games set status = 'upcoming' where id = ?1").bind(gameId)], { gameId })
  return json({ ok: true })
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

async function routeRequest(context) {
  const { request, env } = context
  const url = new URL(request.url)
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean)
  const method = request.method.toUpperCase()

  try {
    if (parts[0] === 'standings' && parts[1] === 'rebuild' && method === 'POST') {
      const { response } = await requireRole(env, request, ['admin'], '仅管理员可重新计算积分榜')
      if (response) return response
      await commitStandings(env.DB)
      return json({ ok: true })
    }
    if (parts[0] === 'standings' && parts.length === 1 && method === 'GET') {
      if (url.searchParams.get('season') !== standingsSeason) return error('暂仅提供当前赛季积分榜', 400)
      return json({ data: await readStandings(env.DB) })
    }
    // auth
    if (parts[0] === 'auth' && method === 'POST' && parts[1] === 'login') return handleAuthLogin(env, request)
    if (parts[0] === 'auth' && method === 'POST' && parts[1] === 'logout') return handleAuthLogout(env, request)
    if (parts[0] === 'auth' && method === 'GET' && parts[1] === 'me') return handleAuthMe(env, request)

    // announcements
    if (parts[0] === 'announcements' && parts.length === 1 && method === 'GET') return listAnnouncements(env)
    if (parts[0] === 'announcements' && parts.length === 1 && method === 'POST') return createAnnouncement(env, request)
    if (parts[0] === 'announcements' && parts.length === 2 && method === 'GET') return getAnnouncement(env, parts[1])
    if (parts[0] === 'announcements' && parts.length === 2 && method === 'PUT') return updateAnnouncement(env, request, parts[1])
    if (parts[0] === 'announcements' && parts.length === 2 && method === 'DELETE') return deleteAnnouncement(env, request, parts[1])

    if (parts[0] === 'penalties' && parts.length === 1 && method === 'GET') return listPenalties(env)
    if (parts[0] === 'penalties' && parts.length === 1 && method === 'POST') return await savePenalty(env, request)
    if (parts[0] === 'penalties' && parts.length === 2 && method === 'PUT') return await savePenalty(env, request, parts[1])

    // schedule draft
    if (parts[0] === 'schedule-draft' && parts.length === 1 && method === 'GET') return getScheduleDraft(env, request)
    if (parts[0] === 'schedule-draft' && parts.length === 1 && method === 'PUT') return saveScheduleDraft(env, request)
    if (parts[0] === 'schedule-draft' && parts[1] === 'publish' && method === 'POST') return await publishScheduleDraft(env, request)
    if (parts[0] === 'schedule-draft' && parts[1] === 'discard' && method === 'POST') return discardScheduleDraft(env, request)

    // unarranged
    if (parts[0] === 'unarranged' && parts.length === 1 && method === 'GET') return listUnarranged(env)
    if (parts[0] === 'unarranged' && parts.length === 1 && method === 'POST') return createUnarranged(env, request)
    if (parts[0] === 'unarranged' && parts.length === 2 && method === 'GET') return getUnarranged(env, parts[1])
    if (parts[0] === 'unarranged' && parts.length === 2 && method === 'PUT') return updateUnarranged(env, request, parts[1])
    if (parts[0] === 'unarranged' && parts.length === 2 && method === 'DELETE') return deleteUnarranged(env, request, parts[1])
    if (parts[0] === 'unarranged' && parts[1] === 'arrange') {
      // not used directly by frontend (shim routes to /unarranged/:id/arrange)
      return error('not found', 404)
    }
    if (parts[0] === 'unarranged' && parts.length === 3 && parts[2] === 'arrange' && method === 'POST') {
      return arrangeUnarranged(env, request, parts[1])
    }

    // games
    if (parts[0] === 'games' && parts.length === 1 && method === 'GET') return listGames(env)
    if (parts[0] === 'games' && parts.length === 1 && method === 'POST') return createGame(env, request)
    if (parts[0] === 'games' && parts.length === 2 && method === 'GET') return getGame(env, parts[1])
    if (parts[0] === 'games' && parts.length === 2 && method === 'PUT') return await updateGame(env, request, parts[1])
    if (parts[0] === 'games' && parts.length === 2 && method === 'DELETE') return await deleteGame(env, request, parts[1])

    // game-scoped rounds and match actions
    if (parts[0] === 'games' && parts.length === 3) {
      const gameId = decodeURIComponent(parts[1])
      if (parts[2] === 'live-state') {
        if (method === 'GET') return getLiveState(env, gameId)
        if (method === 'PUT') return updateLiveState(env, request, gameId)
      }
      if (parts[2] === 'live-ack') {
        if (method === 'GET') return getLiveAcknowledgement(env, request, gameId)
        if (method === 'POST') return acknowledgeLiveState(env, request, gameId)
      }
      if (parts[2] === 'rounds') {
        if (method === 'GET') return listRounds(env, request, gameId)
        if (method === 'PUT') return upsertRound(env, request, gameId)
        if (method === 'DELETE') return deleteRounds(env, request, gameId)
      }
      if (parts[2] === 'fill-players' && method === 'POST') return await fillPlayers(env, request, gameId)
      if (parts[2] === 'assign' && method === 'POST') return await assignPlayer(env, request, gameId)
      if (parts[2] === 'finish' && method === 'POST') return await finishGame(env, request, gameId)
      if (parts[2] === 'unfinish' && method === 'POST') return await unfinishGame(env, request, gameId)
    }

    // round by id
    if (parts[0] === 'rounds' && parts.length === 2 && method === 'PUT') {
      return updateRoundById(env, request, decodeURIComponent(parts[1]))
    }

    return error('not found', 404)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return error(message, e?.status ?? 400)
  }
}

export async function onRequest(context) {
  const { request, env } = context
  const parts = new URL(request.url).pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean)
  let resource = null
  let id = null
  if (parts[0] === 'schedule-draft') { resource = 'schedule'; id = 'main' }
  else if (['games', 'penalties', 'unarranged'].includes(parts[0]) && parts[1] && !['live-state', 'live-ack'].includes(parts[2])) {
    resource = parts[0]; id = decodeURIComponent(parts[1])
  } else if (parts[0] === 'rounds' && parts[1]) {
    const round = await getRoundRow(env, decodeURIComponent(parts[1]))
    if (round) { resource = 'games'; id = round.game_id }
  }
  try {
    const before = resource ? await editVersion(env.DB, resource, id) : null
    const writing = !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    if (resource && writing && await getAuth(env, request)) {
      const expected = request.headers.get('If-Match')
      if (expected === null || !/^\d+$/.test(expected) || Number(expected) !== before) throw editConflict()
    }
    const guarded = resource && writing ? guardedDatabase(env.DB, resource, id, request.headers.get('If-Match')) : null
    const response = await routeRequest({ ...context, env: guarded ? { ...env, DB: guarded } : env })
    if (response.ok && resource) response.headers.set('X-Edit-Version', String(guarded?.committedVersion ?? before))
    return response
  } catch (e) {
    return error(e instanceof Error ? e.message : String(e), e?.status ?? 400)
  }
}
