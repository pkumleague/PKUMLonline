import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function response(data: unknown, version?: number, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json', ...(version !== undefined ? { 'X-Edit-Version': String(version) } : {}),
  } })
}

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('localStorage', { getItem: () => 'token' })
})
afterEach(() => vi.unstubAllGlobals())

describe('编辑版本客户端', () => {
  it('读取记录版本并随写入发送，自己的保存结果推进版本；逐局修改沿用对局版本', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ data: [{ id: 'g', edit_version: 4 }] }))
      .mockResolvedValueOnce(response({ data: [] }, 5))
      .mockResolvedValueOnce(response({ data: [{ id: 'r', game_id: 'g' }] }, 5))
      .mockResolvedValueOnce(response({ ok: true }, 6))
      .mockResolvedValueOnce(response({ data: [] }, 7))
    vi.stubGlobal('fetch', fetch)
    const { supabase } = await import('./supabase')
    await supabase.from('games').select('*').eq('id', 'g').single()
    await supabase.rpc('fill_players', { p_game_id: 'g', p_seats: [] })
    expect(fetch.mock.calls[1][1].headers['If-Match']).toBe('4')
    await supabase.from('rounds').select('*').eq('game_id', 'g')
    await supabase.from('rounds').update({ order: 2 }).eq('id', 'r')
    expect(fetch.mock.calls[3][1].headers['If-Match']).toBe('5')
    await supabase.rpc('finish_game', { p_game_id: 'g', p_seats: [] })
    expect(fetch.mock.calls[4][1].headers['If-Match']).toBe('6')
  })

  it('冲突显示红色提醒，保留旧版本并禁止刷新前继续提交，不自动重试', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ data: [{ id: 'p', edit_version: 2 }] }))
      .mockResolvedValueOnce(response({ error: { message: '本次未保存，请刷新' } }, 3, 409))
    vi.stubGlobal('fetch', fetch)
    const notice = { id: '', style: { cssText: '' }, textContent: '', setAttribute: vi.fn() }
    let attached = false
    const prepend = vi.fn(() => { attached = true })
    vi.stubGlobal('document', { getElementById: () => attached ? notice : null, createElement: () => notice, body: { prepend } })
    const { supabase } = await import('./supabase')
    await supabase.from('penalties').select('*')
    const failed = await supabase.from('penalties').update({ amount: -20 }).eq('id', 'p')
    expect(failed.error.message).toContain('本次未保存')
    expect(notice.style.cssText).toContain('#b91c1c')
    expect(notice.setAttribute).toHaveBeenCalledWith('role', 'alert')
    expect((await supabase.from('penalties').update({ amount: -30 }).eq('id', 'p')).error).not.toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(prepend).toHaveBeenCalledTimes(1)
  })
})
