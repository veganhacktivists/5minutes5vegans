import { test as base, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

const LANGUAGES = ['en', 'de', 'es', 'fr', 'it', 'nl', 'pt']

// Any uncaught error, Content-Security-Policy violation or failed request to
// the site itself fails the test. Other hosts' failures (X avatars, fonts) are
// left out, since CI can't vouch for them.
const test = base.extend({
    problems: [async ({ page, baseURL }, use) => {
        const problems = []
        page.on('pageerror', (error) => problems.push(error.message))
        page.on('console', (message) => {
            if (message.text().includes('Content Security Policy')) problems.push(message.text())
        })
        page.on('response', (response) => {
            if (response.url().startsWith(baseURL) && response.status() >= 400) {
                problems.push(`${response.status()} ${response.url()}`)
            }
        })

        await use(problems)

        expect(problems).toEqual([])
    }, { auto: true }],
})

async function openMessages(page, isMobile) {
    await page.goto('/en')
    await expect(page.locator('.verbiage-link').first()).toBeAttached()
    // Phones open on the feed
    if (isMobile) await page.locator('.swiper-pagination-bullet').first().click()
}

async function signInToOwnMessages(page, isMobile) {
    // Seeded by database/seeds/BrowserTestUserSeeder.php
    await page.goto('/en/login')
    await page.locator('input[name=email]').fill('browser-test@example.com')
    await page.locator('input[name=password]').fill('password')
    await page.locator('button[type=submit]').click()
    await expect(page.locator('.verbiage-link').first()).toBeAttached()

    if (isMobile) await page.locator('.swiper-pagination-bullet').first().click()
    await page.getByRole('button', { name: 'Your own' }).click()
}

async function expectNoSidewaysScroll(page) {
    const overflow = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth - window.innerWidth,
        pager: document.querySelector('.swiper-container')?.scrollLeft ?? 0,
    }))
    expect(overflow).toEqual({ page: 0, pager: 0 })
}

for (const lang of LANGUAGES) {
    test(`the ${lang} page loads its topics`, async ({ page }) => {
        await page.goto(`/${lang}`)

        await expect(page.locator('.verbiage-link')).not.toHaveCount(0)
        await expectNoSidewaysScroll(page)
    })
}

test('a topic gives a reply that fits on X, and Reword changes it', async ({ page, isMobile }) => {
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link').nth(10).click()

    const box = page.locator('.verbiage-msg textarea')
    await expect(box).not.toHaveValue('')
    expect(parseInt(await page.locator('.cc-count').innerText(), 10)).toBeGreaterThanOrEqual(0)

    const first = await box.inputValue()
    await page.locator('.reword-btn').click()
    await expect(box).not.toHaveValue(first)
})

test('every ready-made topic has its icon, level with the others in its row', async ({ page, isMobile }) => {
    await openMessages(page, isMobile)

    const icons = await page.locator('.verbiage-link').evaluateAll((tiles) => tiles.map((tile) => {
        const icon = tile.querySelector('.topic-icon svg')
        return { row: Math.round(tile.getBoundingClientRect().top), top: icon && Math.round(icon.getBoundingClientRect().top) }
    }))
    expect(icons.length).toBeGreaterThan(0)
    expect(icons.filter((icon) => icon.top === null)).toEqual([])

    // However many lines a label takes, the icons in a row line up
    const rows = Map.groupBy(icons, (icon) => icon.row)
    for (const [row, tiles] of rows) expect(new Set(tiles.map((tile) => tile.top)).size, `row at ${row}px`).toBe(1)
})

test('Copy puts the reply on the clipboard', async ({ page, context, isMobile }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link').nth(3).click()

    const reply = await page.locator('.verbiage-msg textarea').inputValue()
    await page.locator('.copy-btn').click()

    await expect(page.locator('.copy-btn')).toContainText('Copied!')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(reply)
})

test('when the Clipboard API is refused, Copy falls back to the older way', async ({ page, isMobile }) => {
    await page.addInitScript(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error('Denied'))
    })
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link').nth(3).click()
    await page.locator('.copy-btn').click()

    await expect(page.locator('.copy-btn')).toContainText('Copied!')
})

test('if copying fails, the reply stays put with a note to copy it by hand', async ({ page, isMobile }) => {
    await page.addInitScript(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error('Denied'))
        document.execCommand = () => false
    })
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link').nth(3).click()
    await page.locator('.copy-btn').click()

    await expect(page.locator('.copy-hint')).toContainText("Couldn't copy")
    await expect(page.locator('.copy-btn')).not.toContainText('Copied!')
    await expect(page.locator('.verbiage-msg textarea')).toBeVisible()
})

test('switching language swaps the page in place, with the timer and the chosen topic kept', async ({ page, isMobile }) => {
    await page.clock.install()
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link', { hasText: 'I Love Cheese' }).click()
    await page.clock.fastForward('01:30')

    // Set on this page: gone if it reloads. And whether the topics ever show as loading.
    await page.evaluate(() => {
        window.samePage = true
        window.sawLoading = false
        new MutationObserver(() => {
            if (document.querySelector('app')?.textContent.includes(window.lang.loading)) window.sawLoading = true
        }).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    const english = await page.title()

    // Phones keep the flags on the feed
    if (isMobile) await page.locator('.swiper-pagination-bullet').nth(1).click()
    await page.locator('.lang-switch a[hreflang="de"]:visible').click()
    await page.waitForURL(/\/de/)

    await expect(page.locator('html')).toHaveAttribute('lang', 'de')
    await expect(page).not.toHaveTitle(english)
    await expect(page.locator('.lang-switch a[aria-current="page"]')).toHaveAttribute('hreflang', 'de')
    await expect(page.locator('.timer-display .minutes:visible')).toHaveText('03')
    await expect(page.locator('.verbiage-link.active')).toHaveText('Ich liebe Käse')
    await expect(page.locator('.verbiage-msg textarea')).not.toHaveValue('')
    if (isMobile) {
        await expect(page.locator('#reply-dock .verbiage-msg')).toBeVisible()
        await expect(page.locator('.swiper-pagination-bullet').first()).toHaveText('Nachrichten')
    }
    expect(await page.evaluate(() => [window.samePage, window.sawLoading])).toEqual([true, false])

    // Back switches back, still without a reload
    await page.goBack()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('.verbiage-link.active')).toHaveText('I Love Cheese')
    expect(await page.evaluate(() => window.samePage)).toBe(true)
})

test('if the page can\'t be fetched to swap in, switching language loads it, keeping the timer and the chosen topic', async ({ page, isMobile }) => {
    // Only the switch's own request fails, not the page load it falls back to
    await page.route(/\/de$/, (route) => (route.request().resourceType() === 'fetch' ? route.abort() : route.continue()))

    // On every page, once the markup is parsed and before scripts run: whether the
    // timer's digits are hidden, and then every value scripts set the minutes to
    await page.addInitScript(() => {
        window.minutesSet = []
        let parsed = false
        new MutationObserver((mutations) => {
            if (!parsed) return
            for (const mutation of mutations) {
                const minutes = mutation.target.closest?.('.timer-display .minutes') ?? mutation.target.parentElement?.closest('.timer-display .minutes')
                if (minutes) window.minutesSet.push(minutes.textContent)
            }
        }).observe(document, { subtree: true, childList: true, characterData: true })
        document.addEventListener('readystatechange', () => {
            if (document.readyState !== 'interactive') return
            parsed = true
            const minutes = document.querySelector('.timer-display .minutes')
            window.hiddenBeforeScripts = minutes && getComputedStyle(minutes).visibility === 'hidden'
        })
    })
    await page.clock.install()
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link', { hasText: 'I Love Cheese' }).click()

    await page.clock.fastForward('01:30')
    // Phones keep the flags on the feed
    if (isMobile) await page.locator('.swiper-pagination-bullet').nth(1).click()
    await page.locator('.lang-switch a[hreflang="de"]:visible').click()
    await page.waitForURL(/\/de/)

    await expect(page.locator('.timer-display .minutes:visible')).toHaveText('03')
    expect(await page.evaluate(() => window.minutesSet)).not.toContain('05')
    expect(await page.evaluate(() => window.hiddenBeforeScripts)).toBe(true)
    await expect(page.locator('.verbiage-link.active')).toHaveText('Ich liebe Käse')
    await expect(page.locator('.verbiage-msg textarea')).not.toHaveValue('')
    // As after a tap, a phone shows the reply under the pager
    if (isMobile) await expect(page.locator('#reply-dock .verbiage-msg')).toBeVisible()

    // A plain reload starts afresh. The clock keeps running, so it may already say 04.
    await page.reload()
    await expect(page.locator('.timer-display .minutes:visible')).toHaveText(/^0[45]$/)
    expect(await page.evaluate(() => window.hiddenBeforeScripts)).toBe(false)
    await expect(page.locator('.verbiage-link.active')).toHaveCount(0)
})

test('a second switch before the topics load still keeps the chosen topic', async ({ page, isMobile }) => {
    await openMessages(page, isMobile)
    // I Love Cheese, fourth in every language
    await page.locator('.verbiage-link').nth(3).click()
    if (isMobile) await page.locator('.swiper-pagination-bullet').nth(1).click()

    // Hold the German topics back, so the next flag is clicked before they arrive
    await page.route('**/de/tweets', () => {})
    await page.locator('.lang-switch a[hreflang="de"]:visible').click()
    await page.waitForURL(/\/de/)
    await page.locator('.lang-switch a[hreflang="fr"]:visible').click()
    await page.waitForURL(/\/fr/)

    await expect(page.locator('.verbiage-link').nth(3)).toHaveClass(/active/)
})

test('on a phone, picking a topic keeps everything on screen and Copy moves on to the feed', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phones only')
    await openMessages(page, isMobile)

    await page.locator('.verbiage-link').nth(12).click()
    await expectNoSidewaysScroll(page)
    const box = await page.locator('.verbiage-msg').boundingBox()
    const width = page.viewportSize().width
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)

    await page.locator('.copy-btn').click()
    await expect.poll(() => page.evaluate(() => window.mySwiper.activeIndex)).toBe(1)
    await expectNoSidewaysScroll(page)
})

test('the feed shows posts with how old they are', async ({ page }) => {
    await page.goto('/en')

    const time = page.locator('.timeline .card time').first()
    await expect(time).toHaveText(/ago|now|yesterday/)
})

test('with no posts in a language, the message sits in the middle of the feed', async ({ page, isMobile }) => {
    // Wide enough for the two-column feed
    if (!isMobile) await page.setViewportSize({ width: 1700, height: 900 })
    await page.goto('/de')

    // The test data has posts in every language, so swap them for the empty state
    const timeline = page.locator('.timeline')
    await timeline.evaluate((el) => {
        el.innerHTML = '<div class="empty"><p>No recent posts in this language. Check back later.</p><a href="#" class="btn btn-primary">See English posts</a></div>'
    })

    const middle = (box) => box.x + box.width / 2
    expect(Math.abs(middle(await page.locator('.timeline .empty').boundingBox()) - middle(await timeline.boundingBox()))).toBeLessThan(1)
    expect(await timeline.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

const xButton = (page) => page.locator('.platform-toggle').getByRole('button', { name: 'X', exact: true })
const blueskyButton = (page) => page.locator('.platform-toggle').getByRole('button', { name: 'Bluesky' })
const cards = (page, platform) => page.locator(`.timeline .card[data-platform="${platform}"]`)

test('the feed starts on X posts only', async ({ page }) => {
    await page.goto('/en')

    await expect(xButton(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(blueskyButton(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(cards(page, 'x').first()).toBeVisible()
    await expect(cards(page, 'bluesky').first()).toBeHidden()
})

test('choosing Bluesky shows only Bluesky posts, and the choice survives a reload', async ({ page }) => {
    await page.goto('/en')

    await blueskyButton(page).click()
    await expect(blueskyButton(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(xButton(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(cards(page, 'bluesky').first()).toBeVisible()
    await expect(cards(page, 'x').first()).toBeHidden()

    // Chosen from the first paint, not after the page has drawn it
    await page.reload()
    await expect(page.locator('html')).toHaveClass(/hide-x/)
    await expect(blueskyButton(page)).toHaveAttribute('aria-pressed', 'true')

    await xButton(page).click()
    await expect(cards(page, 'x').first()).toBeVisible()
    await expect(cards(page, 'bluesky').first()).toBeHidden()
})

test('choosing the platform already shown changes nothing', async ({ page }) => {
    await page.goto('/en')

    await xButton(page).click()
    await expect(xButton(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(cards(page, 'x').first()).toBeVisible()
    await expect(cards(page, 'bluesky').first()).toBeHidden()
})

test('the platform choice holds after a language switch', async ({ page, isMobile }) => {
    await page.goto('/en')
    await blueskyButton(page).click()
    // Gone if the page reloads, which would set the choice from storage instead
    await page.evaluate(() => { window.samePage = true })

    await page.locator('.lang-switch a[hreflang="de"]:visible').click()
    await page.waitForURL(/\/de/)
    expect(await page.evaluate(() => window.samePage)).toBe(true)

    await expect(blueskyButton(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(cards(page, 'x').first()).toBeHidden()
    await expect(cards(page, 'bluesky').first()).toBeVisible()
})

test('with no posts from the chosen platform, the feed says so', async ({ page }) => {
    await page.goto('/en')
    await cards(page, 'bluesky').evaluateAll((all) => all.forEach((card) => card.remove()))

    await blueskyButton(page).click()

    await expect(page.locator('.platform-empty:visible')).toHaveText('No recent Bluesky posts in this language.')
    await xButton(page).click()
    await expect(page.locator('.platform-empty:visible')).toHaveCount(0)
})

test('on Bluesky, dismissing the intro moves to the first Bluesky post', async ({ page }) => {
    await page.goto('/en')
    // The sample posts are random, so put an X post first
    await page.locator('.timeline').evaluate((timeline) => {
        timeline.querySelector('.card').before(timeline.querySelector('.card[data-platform="x"]'))
    })
    await blueskyButton(page).click()

    await page.locator('.feed-intro').getByRole('button', { name: 'Got it' }).click()
    await expect(cards(page, 'bluesky').first()).toBeFocused()
})

test('a stored choice that makes no sense shows X', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('platform', 'mastodon'))
    await page.goto('/en')

    await expect(xButton(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(cards(page, 'x').first()).toBeVisible()
    await expect(cards(page, 'bluesky').first()).toBeHidden()
})

test('the register page loads, reCAPTCHA included', async ({ page }) => {
    await page.goto('/en/register')

    await expect(page.locator('input[name=password_confirmation]')).toBeVisible()
})

test('the login page loads', async ({ page }) => {
    await page.goto('/en/login')

    await expect(page.locator('input[type=email]')).toBeVisible()
    await expect(page.locator('a[href="https://veganhacktivists.org/privacy-policy"]')).toBeAttached()
})

test('copying and rewording are counted in Umami, without anything about the visitor', async ({ page, isMobile }) => {
    await page.addInitScript(() => {
        window.umami = { track: (event, data) => (window.events ||= []).push([event, data]) }
    })
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link').nth(3).click()
    const topic = (await page.locator('.verbiage-link').nth(3).innerText()).trim()

    await page.locator('.reword-btn').click()
    await page.locator('.copy-btn').click()

    await expect.poll(() => page.evaluate(() => window.events)).toEqual([
        ['Reword', { lang: 'en', topic }],
        ['Copy reply', { lang: 'en', topic, kind: 'ready-made' }],
    ])
})

test('on a phone, the pager works from the keyboard', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phones only')
    await page.goto('/en')
    const [messages, feed] = [page.locator('.swiper-pagination-bullet').first(), page.locator('.swiper-pagination-bullet').last()]
    await expect(feed).toHaveAttribute('aria-pressed', 'true')

    await messages.focus()
    await page.keyboard.press('Enter')

    await expect.poll(() => page.evaluate(() => window.mySwiper.activeIndex)).toBe(0)
    await expect(messages).toHaveAttribute('aria-pressed', 'true')
    await expect(feed).toHaveAttribute('aria-pressed', 'false')
})

test('a signed-in volunteer can pick an icon for their own message', async ({ page, isMobile }) => {
    // The icon lists normally come from GitHub. A stub keeps the test offline,
    // and the browser still checks the Content-Security-Policy before asking.
    await page.route('https://raw.githubusercontent.com/iconify/icon-sets/**', (route) => route.fulfill({
        json: { icons: { leaf: { body: '<path d="M0 0h1v1H0z"/>' } }, width: 512, height: 512 },
    }))

    await signInToOwnMessages(page, isMobile)
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.locator('#icon-select').click()

    await expect(page.locator('.icon-element').first()).toBeVisible()
})

test('clicking Save or Delete twice sends one request', async ({ page, isMobile }) => {
    const sent = []
    await page.route('**/verbiage/**', async (route) => {
        sent.push(route.request().method())
        await new Promise((resolve) => setTimeout(resolve, 300))
        await route.continue()
    })
    page.on('dialog', (dialog) => dialog.accept())
    await signInToOwnMessages(page, isMobile)

    // Both clicks land before the page can redraw
    const clickTwice = (name) => page.getByRole('button', { name, exact: true }).evaluate((button) => {
        button.click()
        button.click()
    })

    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.locator('.verbiage-msg textarea').fill('Hello')
    await clickTwice('Save')
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled()
    expect(sent).toEqual(['POST'])

    await clickTwice('Delete')
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New', exact: true })).toBeEnabled()
    expect(sent).toEqual(['POST', 'DELETE'])
})

test('cancelling a new message leaves the box empty', async ({ page, isMobile }) => {
    await signInToOwnMessages(page, isMobile)
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.locator('.verbiage-msg textarea').fill('Half a thought')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()

    await expect(page.locator('.verbiage-msg textarea')).toHaveValue('')
    await expect(page.locator('.cc-count')).toContainText('280')
    await expect(page.locator('.copy-btn')).toBeDisabled()
})

test('on a phone, the inactive pager tab keeps its outline', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phones only')
    await page.goto('/en')

    const messages = page.locator('.swiper-pagination-bullet').first()
    await expect(messages).not.toHaveClass(/swiper-pagination-bullet-active/)
    expect(await messages.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('2px')
})

test('on a phone, rewording straight after copying keeps the box open', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phones only')
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link').nth(12).click()

    await page.locator('.copy-btn').click()
    await page.locator('.reword-btn').click()
    await page.waitForTimeout(1600)

    await expect(page.locator('.verbiage-msg textarea')).toBeVisible()
    expect(await page.evaluate(() => window.mySwiper.activeIndex)).toBe(0)
})

test('the reply box survives a phone turning into a wider screen', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phones only')
    await openMessages(page, isMobile)
    await page.locator('.verbiage-link').nth(12).click()
    await expect(page.locator('.verbiage-msg textarea')).toBeVisible()

    await page.setViewportSize({ width: 1024, height: 800 })

    await expect(page.locator('.verbiage-msg')).toHaveCount(1)
    await expect(page.locator('#reply-dock .verbiage-msg')).toHaveCount(0)
    await expect(page.locator('.verbiage-msg textarea')).toBeVisible()
})

// The same cases pin the PHP check that every reply fits, in TweetContentTest
const X_LENGTHS = JSON.parse(readFileSync(new URL('../fixtures/x-length.json', import.meta.url)))

test('the character counter allows for Bluesky when a long link makes it the tighter fit', async ({ page, isMobile }) => {
    test.skip(isMobile, 'one size is enough')
    await page.goto('/en')
    const box = page.locator('.verbiage-msg textarea')

    // X counts the link as 23 (6 left). Bluesky counts its host and path, 62 here (13 over).
    const host = `www.${'a'.repeat(50)}.org`
    await box.fill(`${'a'.repeat(250)} https://${host}/abc`)
    await box.press('End')
    expect(parseInt(await page.locator('.cc-count').innerText(), 10)).toBe(300 - (251 + host.length + 4))
})

test('the character counter counts the way X does', async ({ page, isMobile }) => {
    test.skip(isMobile, 'one size is enough')
    await page.goto('/en')
    const box = page.locator('.verbiage-msg textarea')

    for (const { text, length, why } of X_LENGTHS) {
        await box.fill(text)
        await box.press('End')
        expect(parseInt(await page.locator('.cc-count').innerText(), 10), `${text}: ${why}`).toBe(280 - length)
    }
})

// WCAG AA: small text needs 4.5:1 against what's behind it
async function contrast(locator) {
    return locator.evaluate((el) => {
        const channels = (colour) => colour.match(/[\d.]+/g).slice(0, 3).map(Number)
        const luminance = (colour) => {
            const [r, g, b] = channels(colour).map((v) => {
                v /= 255
                return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
            })
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        let node = el
        let background = 'rgb(255, 255, 255)'
        while (node) {
            const colour = getComputedStyle(node).backgroundColor
            if (colour && !colour.startsWith('rgba(0, 0, 0, 0)') && colour !== 'transparent') {
                background = colour
                break
            }
            node = node.parentElement
        }
        const [light, dark] = [luminance(getComputedStyle(el).color), luminance(background)].sort((a, b) => b - a)
        return (light + 0.05) / (dark + 0.05)
    })
}

test('small text on the feed is readable', async ({ page }) => {
    await page.goto('/en')

    for (const selector of ['.minutes-left:visible', '.cc-count', '.timeline .card .reply-on-x', '.timeline .card .reply-on-bluesky', '.timeline .card time', '.feed-intro-how', '.platform-toggle-label', '.platform-toggle button[aria-pressed="false"]']) {
        expect(await contrast(page.locator(selector).first()), selector).toBeGreaterThanOrEqual(4.5)
    }
})

test('the timer\'s digits sit centred over "minutes left", with the restart arrow beside them', async ({ page }) => {
    // German has the longest label
    await page.goto('/de')

    const minutes = await page.locator('.timer-display:visible .minutes').boundingBox()
    const seconds = await page.locator('.timer-display:visible .seconds').boundingBox()
    const label = await page.locator('.minutes-left:visible').boundingBox()
    const arrow = await page.locator('.timer-reset-link:visible').boundingBox()

    expect(Math.abs((minutes.x + seconds.x + seconds.width) / 2 - (label.x + label.width / 2))).toBeLessThan(1)
    expect(arrow.x).toBeGreaterThan(seconds.x + seconds.width)
})

test('on a phone, the footer has no empty space under it', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phones only')
    await page.goto('/en')

    const padding = await page.locator('.swiper-slide.scrollable .footer').evaluate((footer) => {
        const style = getComputedStyle(footer)
        return [style.paddingTop, style.paddingBottom]
    })
    expect(padding[1]).toBe(padding[0])
})

test('the Ready-made/Your own toggle and the links are centred when they wrap, and spread out when they fit', async ({ page, isMobile }) => {
    const layout = async () => {
        const [menu, toggle, links] = await Promise.all(['.verbiage-menu', '.verbiage-toggle', '.account-links'].map((selector) => page.locator(selector).first().boundingBox()))
        const middle = menu.x + menu.width / 2
        return {
            wrapped: links.y > toggle.y + toggle.height / 2,
            toggleOffCentre: Math.abs(toggle.x + toggle.width / 2 - middle),
            linksOffCentre: Math.abs(links.x + links.width / 2 - middle),
            toggleFromLeft: toggle.x - menu.x,
            linksFromRight: menu.x + menu.width - links.x - links.width,
        }
    }

    // A phone, or a desktop where the left column is narrow: they wrap
    if (!isMobile) await page.setViewportSize({ width: 900, height: 900 })
    await openMessages(page, isMobile)
    await expect.poll(async () => (await layout()).toggleOffCentre).toBeLessThan(1)
    let now = await layout()
    expect(now.wrapped).toBe(true)
    expect(now.linksOffCentre).toBeLessThan(1)

    if (isMobile) return
    // Wide enough for one line: the toggle on the left, the links on the right
    await page.setViewportSize({ width: 1400, height: 900 })
    await expect.poll(async () => (await layout()).toggleFromLeft).toBeLessThan(1)
    now = await layout()
    expect(now.wrapped).toBe(false)
    expect(now.linksFromRight).toBeLessThan(1)
})

// Posts open on X; the tally tests only need the click
async function openPostsWithoutLeaving(page) {
    await page.locator('.timeline .card').evaluateAll((cards) => cards.forEach((card) => card.addEventListener('click', (event) => event.preventDefault())))
}

test('when the five minutes are up, it says how many posts you opened', async ({ page }) => {
    await page.clock.install()
    await page.goto('/en')
    await openPostsWithoutLeaving(page)

    // The text, as a click on a video's controls plays it and opens nothing
    const posts = page.locator('.timeline .card:visible .body')
    await posts.nth(0).click()
    await posts.nth(1).click()
    // The same post again counts once
    await posts.nth(0).click()

    await page.clock.fastForward('05:02')
    const tally = page.locator('.timer-tally:visible')
    await expect(tally).toHaveText('You opened 2 posts. Thank you!')

    // Starting again starts the count again, and a run with none opened says nothing
    await page.locator('.timer-restart:visible').click()
    await page.clock.fastForward('05:02')
    await expect(page.locator('.timer-complete:visible')).toContainText("Time's up!")
    await expect(tally).toHaveCount(0)
})

for (const [how, blockFetch] of [['in place', false], ['by loading the page', true]]) {
    test(`the opened-post count carries across a language switch ${how}`, async ({ page, isMobile }) => {
        test.skip(isMobile, 'one size is enough')
        if (blockFetch) await page.route(/\/de$/, (route) => (route.request().resourceType() === 'fetch' ? route.abort() : route.continue()))
        await page.clock.install()
        await page.goto('/en')
        await openPostsWithoutLeaving(page)

        await page.locator('.timeline .card:visible .body').first().click()
        await page.locator('.lang-switch a[hreflang="de"]:visible').click()
        await page.waitForURL(/\/de/)
        await page.clock.fastForward('05:02')

        await expect(page.locator('.timer-tally:visible')).toHaveText('Du hast 1 Post geöffnet. Danke!')
    })
}

test('the timer restart is big enough to tap', async ({ page }) => {
    await page.goto('/en')

    const box = await page.locator('.timer-reset-link:visible').boundingBox()
    expect(box.width).toBeGreaterThanOrEqual(24)
    expect(box.height).toBeGreaterThanOrEqual(24)
})

test('the feed shows one heading, the site name', async ({ page }) => {
    await page.goto('/en')

    const headings = page.locator('h1:visible')
    await expect(headings).toHaveCount(1)
    await expect(headings.locator('img')).toHaveAttribute('alt', '5 Minutes 5 Vegans')
})

test('first-time visitors see what the feed is for, until they dismiss it', async ({ page }) => {
    await page.goto('/en')

    const intro = page.locator('.feed-intro')
    await expect(intro).toBeVisible()
    await expect(intro).toContainText('thinking about going vegan')

    await intro.getByRole('button', { name: 'How does it work?' }).click()
    await expect(page.locator('#how-it-works')).toBeVisible()
    await page.locator('#how-it-works .btn-close').click()
    await expect(page.locator('#how-it-works')).toBeHidden()

    await intro.getByRole('button', { name: 'Got it' }).click()
    await expect(intro).toBeHidden()
    await expect(page.locator('.timeline .card:visible').first()).toBeFocused()

    // Hidden from the first paint, not after the page has drawn it
    await page.reload()
    await expect(page.locator('html')).toHaveClass(/intro-dismissed/)
    await expect(intro).toBeHidden()
})

test('icons and fonts come from the site itself', async ({ page }) => {
    const elsewhere = []
    page.on('request', (request) => {
        if (/cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com/.test(request.url())) elsewhere.push(request.url())
    })
    await page.goto('/en')
    await page.evaluate(() => document.fonts.ready)

    const icon = page.locator('.timer-reset-link:visible i')
    expect(await icon.evaluate((el) => getComputedStyle(el, '::before').fontFamily)).toContain('Font Awesome 6 Free')
    expect(await page.evaluate(() => [...document.fonts].some((font) => font.family.includes('Font Awesome 6 Free') && font.status === 'loaded'))).toBe(true)
    for (const family of ['PT Sans', 'Rajdhani']) {
        expect(await page.evaluate((family) => [...document.fonts].some((font) => font.family.includes(family) && font.status === 'loaded'), family), family).toBe(true)
    }
    expect(elsewhere).toEqual([])
})

test('in dark mode, small text on the feed is still readable', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto('/en')

    for (const selector of ['.minutes-left:visible', '.cc-count', '.timeline .card .reply-on-x', '.timeline .card .reply-on-bluesky', '.timeline .card time', '.feed-intro-how', '.platform-toggle-label', '.platform-toggle button[aria-pressed="false"]', '.donate-button:visible']) {
        expect(await contrast(page.locator(selector).first()), selector).toBeGreaterThanOrEqual(4.5)
    }
})

test('dark mode uses the dark palette and the light logo', async ({ page }) => {
    await page.goto('/en')
    expect(await page.locator('h1:visible img').evaluate((img) => img.currentSrc)).not.toContain('logo-dark')

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.reload()
    expect(await page.locator('#feed').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(23, 35, 31)')
    expect(await page.locator('.timeline .card').first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(36, 52, 48)')
    expect(await page.locator('h1:visible img').evaluate((img) => img.currentSrc)).toContain('logo-dark.svg')
})

