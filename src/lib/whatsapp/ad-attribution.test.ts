import { describe, expect, it } from 'vitest'
import { addAdParams } from './ad-attribution'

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
