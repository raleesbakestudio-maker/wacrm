import { describe, expect, it } from 'vitest'
import { addAdParams, saveAdReferral, tagAdLinks } from './ad-attribution'

const ID = '120250623538110016'

describe('addAdParams', () => {
  it('adds only ad_id to the crm short link', () => {
    expect(addAdParams('Pay: https://crm.raleesbakestudio.com/49bot\nHurry', ID)).toBe(
      `Pay: https://crm.raleesbakestudio.com/49bot?ad_id=${ID}\nHurry`,
    )
  })
  it('adds source, campaign and ad_id to a landing page', () => {
    expect(addAdParams('https://class.raleesbakestudio.com/s/49bakingclass1212.', ID)).toBe(
      `https://class.raleesbakestudio.com/s/49bakingclass1212?utm_source=whatsapp&utm_campaign=chatbot&ad_id=${ID}.`,
    )
  })
  it('keeps an existing source and never doubles ad_id', () => {
    const tagged = addAdParams('https://class.raleesbakestudio.com/s/a?utm_source=whatsapp&utm_campaign=staff', ID)
    expect(tagged).toBe(`https://class.raleesbakestudio.com/s/a?utm_source=whatsapp&utm_campaign=staff&ad_id=${ID}`)
    expect(addAdParams(tagged, ID)).toBe(tagged)
  })
  it('keeps WhatsApp bold marks outside the link and underscores inside it', () => {
    expect(addAdParams('*https://crm.raleesbakestudio.com/a_b*', ID)).toBe(
      `*https://crm.raleesbakestudio.com/a_b?ad_id=${ID}*`,
    )
  })
  it('leaves other sites alone', () => {
    const other = 'https://chat.whatsapp.com/abc https://example.com/raleesbakestudio.com/'
    expect(addAdParams(other, ID)).toBe(other)
  })
})

describe('message length', () => {
  const withValue = {
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const k of ['select', 'eq', 'order']) q[k] = () => q
      q.limit = async () => ({ data: table === 'custom_fields' ? [{ id: 'f' }] : [] })
      q.maybeSingle = async () => ({ data: { value: `${ID}|${new Date().toISOString()}` } })
      return q
    },
  } as never
  const link = 'https://crm.raleesbakestudio.com/49bot'

  it('tags a short message', async () => {
    expect(await tagAdLinks(withValue, 'a', 'c', link)).toBe(`${link}?ad_id=${ID}`)
  })
  it('leaves a message alone when tagging would pass the caption limit', async () => {
    const long = `${'x'.repeat(1020 - link.length)} ${link}`
    expect(await tagAdLinks(withValue, 'a', 'c', long)).toBe(long)
  })
})

describe('tracking never blocks a message', () => {
  const link = 'https://crm.raleesbakestudio.com/49bot'
  const broken = { from: () => { throw new Error('db down') } } as never
  const hanging = {
    from: () => {
      const q: Record<string, unknown> = {}
      for (const k of ['select', 'eq', 'order']) q[k] = () => q
      q.limit = () => new Promise(() => {})
      return q
    },
  } as never

  it('returns the text unchanged when the database fails', async () => {
    expect(await tagAdLinks(broken, 'a', 'c', link)).toBe(link)
    await saveAdReferral(broken, 'a', 'u', 'c', { source_type: 'ad', source_id: ID })
  })
  it('gives up after the time limit when the database hangs', async () => {
    expect(await tagAdLinks(hanging, 'a', 'c', link)).toBe(link)
  })
})
