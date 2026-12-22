import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { useDrag } from '@use-gesture/react'
import { spring } from 'motion'
import './App.css'
import {
  StyleScopeList, InlineEmphasisBubble,
  placeCaretAtStart as placeCursorAtStart,
  placeCaretAtEnd as placeCursorAtEnd,
  splitInlineMarkup, isPlainRun,
  AxisSlider as SliderRow,
  Icon,
  ThemeSwitch,
  makeGlyphSets, parseCmapRanges, isSupported,
  nbMinus, EditableTextBlock, BlockStyleRail, Chevron, GlyphPicker, measureGlyphMetrics, enumerateCmap,
  FLATTERSATZ_DEFAULTS as FIT_DEFAULTS,
  FittingControls, fittingMode, AlignmentButtons, FittedParagraph,
  PARA_STYLE_DEFAULTS, fitOptionsFor,
  loadSpecimen, specimenChunks, SpecimenNav,
} from '../shared/index' // wm-primitives (git submodule)
// The phone's theme + zoom stack (GESTURES.md §12-13): plain scripts, imported for their
// effect -- each defines window.wmZoom / window.wmThemeStack, mounted by hand in ThemeStack.
import '../shared/src/zoomControl.js'
import '../shared/src/zoomControl.css'
import '../shared/src/dialHandle.css'
import '../shared/src/themeStack.js'
import { useIosFocusGuardRef } from './useIosFocusGuardRef'
// Lazy chunk — the ~40-component UI board only loads when the UI tab is opened
const UiPreview = lazy(() => import('../shared/src/UiKitBoard')) // wm-primitives UiKitBoard
import fontAxesData from 'virtual:font-axes'
import AXIS_REGISTRY from './axisRegistry.json'   // Google's axis registry, cached (scripts/sync-axis-registry.mjs)
import logoGif from '/public/logo.gif'
import logoGifDark from '/public/logo_darkmode.gif'
import peerAvatar from '/public/peer-richelsen.png'
import calcomIcon from '/public/calcom-icon.svg'
import calcomBanner from '/public/calcom-banner.png'
import calcomLogo from '/public/calcom-logo.svg'
import cossCalAvatar from '/public/coss-cal-avatar.jpg'
import cossUserAvatar from '/public/coss-user-avatar.jpg'

// ── Logo mode ─────────────────────────────────────────────────────────────────
// Set to true to show the client's SVG logo in the sidebar instead of the WM gif
const SHOW_CLIENT_LOGO = true

const _rawLogos = import.meta.glob('./logos/*.svg', { query: '?raw', import: 'default', eager: true })

// Logos are sized by height, never stretched to the sidebar width — a wordmark
// told to fill the width gets as tall as its aspect ratio says, which is how
// Vercel's ended up looking huge. Wordmarks (wide) sit at LOGO_HEIGHT; a mark
// that is squarish or taller than wide would be tiny at that height, so it gets
// LOGO_HEIGHT_COMPACT instead.
const LOGO_HEIGHT = 20
const LOGO_HEIGHT_COMPACT = 32
const WORDMARK_ASPECT = 2.5

function logoAspect(svg) {
  const vb = svg.match(/viewBox="\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/i)
  if (vb) return Number(vb[1]) / Number(vb[2])
  const w = svg.match(/\bwidth="([\d.]+)"/i)
  const h = svg.match(/\bheight="([\d.]+)"/i)
  return w && h ? Number(w[1]) / Number(h[1]) : WORDMARK_ASPECT
}

const CLIENT_LOGOS = Object.fromEntries(
  Object.entries(_rawLogos).map(([path, svg]) => {
    const key = path.replace('./logos/', '').replace(/\.svg$/i, '').toLowerCase()
    const clean = svg
      .replace(/<\?xml[^?]*\?>\s*/i, '')       // strip XML declaration
      .replace(/<style[\s\S]*?<\/style>/gi, '') // strip embedded styles (prevent global bleed)
      .replace(/(<svg\b[^>]*?)(\s*fill="[^"]*")?(\s*>)/i, '$1 fill="currentColor"$3') // ensure currentColor
    const aspect = logoAspect(clean)
    return [key, { svg: clean, height: aspect < WORDMARK_ASPECT ? LOGO_HEIGHT_COMPACT : LOGO_HEIGHT }]
  })
)
function fuzzyClientLogo(slug) {
  if (!slug) return null
  const n = slug.toLowerCase()
  if (CLIENT_LOGOS[n]) return CLIENT_LOGOS[n]
  const key = Object.keys(CLIENT_LOGOS).find(k => k.includes(n) || n.includes(k))
  return key ? CLIENT_LOGOS[key] : null
}
function ClientLogo({ slug, clientLabel }) {
  const logo = fuzzyClientLogo(slug)
  if (logo) return (
    <div
      className="client-logo-svg"
      style={{ '--logo-height': `${logo.height}px` }}
      dangerouslySetInnerHTML={{ __html: logo.svg }}
    />
  )
  return <span className="client-logo-text">{clientLabel}</span>
}

// ── URL route parsing ────────────────────────────────────────────────────────
// '' at wordproof.app's root, '/font-proofer' in the default (test) build: follows vite.config.js `base`.
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '')
const SLUG_REDIRECTS = { calsansui: 'calsans', calsans2: 'calsans' }
function parseRoute() {
  const params = new URLSearchParams(window.location.search)
  const routeParam = params.get('route')
  if (routeParam) {
    window.history.replaceState(null, null, routeParam)
  }
  const path = window.location.pathname.startsWith(BASE)
    ? window.location.pathname.slice(BASE.length)
    : window.location.pathname
  const segments = path.split('/').filter(Boolean)
  let [clientSlug, fontSlug] = segments
  if (fontSlug && SLUG_REDIRECTS[fontSlug]) {
    fontSlug = SLUG_REDIRECTS[fontSlug]
    window.history.replaceState(null, null, `${BASE}/${clientSlug}/${fontSlug}${window.location.hash}`)
  }
  return { clientSlug: clientSlug || null, fontSlug: fontSlug || null }
}

function toDisplayName(slug) {
  return slug.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')
}

// ── Hash ↔ mode mapping ───────────────────────────────────────────────────────
/** The live selection inside `el` as [start, end] character offsets into its text, or
 *  null when the selection is elsewhere. Return splits a paragraph block here. */
function selectionOffsets(el) {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  const r = sel.getRangeAt(0)
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null
  const at = (node, off) => {
    const pre = document.createRange(); pre.selectNodeContents(el); pre.setEnd(node, off)
    return pre.toString().length
  }
  return [at(r.startContainer, r.startOffset), at(r.endContainer, r.endOffset)]
}

const HASH_TO_MODE = { '#big': 'big', '#paragraph': 'paragraph', '#glyphs': 'glyphs', '#type-scale': 'scale', '#calcom': 'calcom', '#coss': 'coss', '#ui': 'ui', '#new-project': 'vercelNew', '#docs': 'vercelDocs', '#marketplace': 'vercelMarket', '#harvey': 'harvey' }
const MODE_TO_HASH = { big: '#big', paragraph: '#paragraph', glyphs: '#glyphs', scale: '#type-scale', calcom: '#calcom', coss: '#coss', ui: '#ui', vercelNew: '#new-project', vercelDocs: '#docs', vercelMarket: '#marketplace', harvey: '#harvey' }

// ── A/B screenshot mode ──────────────────────────────────────────────────────
// Reachable only by hash: ...#calcom#abtest is variant A (Inter), ...#calcom#abtest=b is
// variant B (Cal Sans VF at AB_CALSANS_AXES). It exists to produce two clean captures --
// the sidebar is hidden and the hash, not any persisted font or axis state, decides what
// renders. The hash is read as a raw string: it is not one well-formed fragment.
export const AB_CALSANS_AXES = { opsz: 'auto', GEOM: 25, wght: 400, YTAS: 720, SHRP: 0, ital: 0 }
const abVariantFromHash = h => !/abtest/.test(h) ? null : /abtest=b/.test(h) ? 'b' : 'a'
const abFragmentFromHash = h => (h.match(/#abtest(=b)?/) || [''])[0]
// The first '#…' token is the mode; anything after it (the abtest fragment) is not.
const modeFragment = h => '#' + (h.split('#').filter(Boolean)[0] || '')

// The axes rail starts opsz on `auto`, not on the font's fvar default. Every style
// preset here already does -- PARA_STYLE_DEFAULTS, the calcom rows, the Tailwind scale
// all set opsz:'auto' -- so the rail was the one place that pinned it, and a pinned
// opsz stops the browser deriving optical size from font-size. On Cal Sans that also
// freezes the avar2 YTAS cross-map, which only moves across opsz 8-14, so small text
// silently lost the ascender shift it is supposed to pick up. Every other axis keeps
// its shipped default.
// Axis names come from the font. The REGISTERED ones ship sentence case -- opsz is
// "Optical size" in the spec and in Cal Sans -- while this family's custom axes are
// title case ("Geometric Form", "Ascender Height"), so one row in the rail read as if
// someone else had typed it. Capitalise each word for display only, leaving the rest of
// each word as authored so acronyms and the font's own spelling survive. Not an
// override map: this app proofs arbitrary fonts, and what a font calls its own axis is
// its business.
const titleCaseAxis = name => String(name).replace(/\b[a-z]/g, c => c.toUpperCase())

function axisDefaults(axes) {
  const out = {}
  axes.forEach(a => { out[a.tag] = a.tag === 'opsz' ? 'auto' : a.defaultVal })
  return out
}

function resolveInitialMode(isCalcom, isVercel, isHarvey) {
  if (isCalcom && abVariantFromHash(window.location.hash)) return 'calcom'
  const fromHash = HASH_TO_MODE[modeFragment(window.location.hash)]
  if (fromHash === 'calcom' || fromHash === 'coss') return isCalcom ? fromHash : 'paragraph'
  if (VERCEL_MODES.has(fromHash)) return isVercel ? fromHash : 'paragraph'
  if (fromHash === 'harvey') return isHarvey ? fromHash : 'paragraph'
  // The Harvey route opens on its preview: the thread is the proof.
  return fromHash ?? (isHarvey ? 'harvey' : 'paragraph')
}

// ── Font fuzzy matching ──────────────────────────────────────────────────────
/* Cal Sans comes from the SUBMODULE, not from a copy in src/fonts. shared/ IS
   wm-primitives, and deploy.yml already advances its pointer on every
   `primitive-updated` dispatch -- so the face follows the bump with no sync step and
   no second file to go stale. src/fonts/CalSansVF.ttf was that second file: it sat at
   2.000 while the package shipped 2.001, because nothing pushes into src/fonts and
   bump-font.yml only fires on that path. */
import calSansUrl from '../shared/fonts/CalSansVF.ttf?url'
import calSansFlexUrl from '../shared/fonts/CalSansFlexVF.ttf?url'
// A route's declared set (Inter on calcom) is named in routes.config.js and resolved through
// the glob below, so a second face needs no import of its own.
import ROUTES from './routes.config.js'
import { VercelNewProjectPreview, VercelDocsPreview, VercelMarketplacePreview } from './VercelPreviews.jsx'
// Client previews that ship LOCKED (scripts/lock-preview.mjs): an encrypted .bin per preview,
// fetched only when its tab is opened and opened with the passphrase typed there. The glob
// keeps a missing file from breaking the build (a fresh lock is picked up by the dev server).
import * as ReactAll from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
const LOCKED = import.meta.glob('/src/locked/*.bin', { eager: true, query: '?url', import: 'default' })
const lockedUrl = name => Object.entries(LOCKED).find(([p]) => p.endsWith(`/${name}.bin`))?.[1] ?? null
// "WPL1" | u32 iterations | salt 16 | iv 12 | AES-256-GCM. The passphrase is the key; a wrong
// one fails GCM's tag and throws. Nothing here knows what the right one is.
async function openLocked(bytes, pass) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'WPL1') throw new Error('not a locked preview')
  const iterations = v.getUint32(4)
  if (iterations < 100000 || iterations > 5000000) throw new Error('bad iterations')
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes.subarray(8, 24), iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(24, 36) }, key, bytes.subarray(36)))
  const len = new DataView(plain.buffer).getUint32(0)
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + len)))
  const blob = plain.subarray(4 + len)
  // The module is CommonJS with React left out; it gets the app's own (one React, working hooks).
  const mod = { exports: {} }
  const deps = { react: ReactAll, 'react/jsx-runtime': jsxRuntime }
  new Function('require', 'module', 'exports', header.js)(id => deps[id], mod, mod.exports)
  return { header, blob, Preview: mod.exports[header.export] }
}
// The scenario toggle's names (the prototype's own control labels); the copy is in the lock.
const HARVEY_SCENARIOS = [{ id: 1, label: 'Long response' }, { id: 2, label: 'Thinking response' }, { id: 3, label: 'Response with suggestions' }]

// Spectral VF lives in the submodule (shared/fonts), like Cal Sans, but it is a specimen with
// an italic, so it joins the glob and is matched and paired like any file in src/fonts. A
// glob, not an import: a checkout whose shared/ predates the face still builds.
const fontModules = import.meta.glob(['/src/fonts/*.{ttf,otf,woff,woff2}', '/shared/fonts/SpectralVF*.ttf'], { eager: true, query: '?url', import: 'default' })
// A bundled file by its exact name: { url, filename }, or null.
const bundledFont = (filename) => {
  const entry = filename && Object.entries(fontModules).find(([path]) => path.endsWith('/' + filename))
  return entry ? { url: entry[1], filename } : null
}
// A declared face is in the set in the previews it lists, or everywhere when it lists none.
const inPreview = (declared, mode) => !declared.previews || declared.previews.includes(mode)

function normalize(s) {
  return s.toLowerCase().replace(/[-_\s]/g, '').replace(/var|demo|variable|display|text/g, '')
}

// ── Special built-in fonts (UI fonts, not from src/fonts/) ───────────────────
const SPECIAL_FONTS = {
  calsans: { name: 'CalSans', file: 'CalSansVF.ttf', url: calSansUrl },
  calsansflex: { name: 'CalSans Flex', file: 'CalSansFlexVF.ttf', url: calSansFlexUrl },
  switzerland2038: { name: 'Switzerland 2038', file: 'Switzerland2038-500.ttf' },
}

function matchSpecial(slug) {
  return SPECIAL_FONTS[slug.toLowerCase().replace(/[-_\s]/g, '')] || null
}

const fontNameOf = path => normalize(path.split('/').pop().replace(/\.[^.]+$/, ''))

function matchFont(slug) {
  const needle = normalize(slug)
  const entries = Object.entries(fontModules)
  if (!entries.length) return null
  const matches = entries
    .filter(([path]) => { const n = fontNameOf(path); return n.includes(needle) || needle.includes(n) })
    // Closest match wins (fewest extra chars beyond the slug), so 'geist' resolves to
    // Geist[wght] rather than GeistSerif…, and 'geistserif' resolves to the serif.
    .sort(([a], [b]) => Math.abs(fontNameOf(a).length - needle.length) - Math.abs(fontNameOf(b).length - needle.length))
  const upright = matches.find(([path]) => !/italic|oblique/i.test(path))
  const match = upright ?? matches[0] ?? null
  return match ? { url: match[1], filename: match[0].split('/').pop() } : null
}

function matchItalicFont(slug) {
  const needle = normalize(slug)
  const entries = Object.entries(fontModules)
  const matches = entries.filter(([path]) => {
    const name = normalize(path.split('/').pop().replace(/\.[^.]+$/, ''))
    return name.includes(needle) || needle.includes(name)
  })
  const italic = matches.find(([path]) => /italic|oblique/i.test(path))
  return italic ? { url: italic[1], filename: italic[0].split('/').pop() } : null
}

// ── Static family style picker ───────────────────────────────────────────────
// A static family ships one file per weight×slant (e.g. Foo-BoldItalic.ttf).
// getFamilyStyles groups the slug-matching files by weight so the UI can offer a
// "Style" dropdown; each entry pairs a roman file with its italic companion.
const WEIGHT_ORDER = ['thin', 'extralight', 'ultralight', 'light', 'book', 'regular', 'normal', 'medium', 'semibold', 'demibold', 'bold', 'extrabold', 'heavy', 'black']

function parseWeightSlant(filename) {
  const base = filename.replace(/\.[^.]+$/, '')
  const italic = /italic|oblique/i.test(base)
  let weight = (base.split(/[-_ ]/).pop() || base).replace(/italic|oblique/gi, '').trim()
  if (!weight) weight = 'Regular'
  return { weight, italic }
}

function getFamilyStyles(slug, files) {
  const needle = normalize(slug)
  // A route that names its files (routes.config.js `files`) takes exactly those, so a
  // family whose siblings share its name (Harvey Serif Text Beta 14 beside Text Beta) is
  // not pooled with them by the slug.
  const entries = Object.entries(fontModules).filter(([path]) => {
    if (files) return files.includes(path.split('/').pop())
    const n = normalize(path.split('/').pop().replace(/\.[^.]+$/, ''))
    return n.includes(needle) || needle.includes(n)
  })
  const byWeight = new Map()
  for (const [path, url] of entries) {
    const filename = path.split('/').pop()
    const { weight, italic } = parseWeightSlant(filename)
    const key = weight.toLowerCase()
    // Only recognized weight names count — this keeps variable fonts (Geist,
    // Kloten: filenames like "Geist[wght]") from being misread as a static family.
    if (!WEIGHT_ORDER.includes(key)) continue
    if (!byWeight.has(key)) byWeight.set(key, { key, label: weight, roman: null, italic: null })
    const slot = byWeight.get(key)
    if (italic) slot.italic = { url, filename }
    else slot.roman = { url, filename }
  }
  const rank = (k) => { const i = WEIGHT_ORDER.indexOf(k); return i === -1 ? 999 : i }
  return Array.from(byWeight.values()).sort((a, b) => rank(a.key) - rank(b.key))
}

function defaultStyleKey(styles) {
  return (styles.find(s => s.key === 'regular') ?? styles.find(s => s.key === 'normal' || s.key === 'book') ?? styles[Math.floor(styles.length / 2)])?.key ?? null
}

// ── Sample content ──────────────────────────────────────────────────────────
const SAMPLE_BIG = 'Hand gloves'

// Every preset is a specimen now: one authored file per work in wm-primitives, fetched
// in chunks, identical in both apps. Nothing here holds prose — the shortest sample and
// the whole novel arrive by exactly the same route, which is the point. The label is UI
// copy and stays; the text is not.
const TEXT_PRESETS = {
  'Sample': { specimen: 'sample' },
  'A Tale of Two Cities': { specimen: 'tale-of-two-cities' },
  'Staatliche Bauhaus': { specimen: 'staatliche-bauhaus' },
  'Kern King': { specimen: 'kern-king' },
}


// ── Cal.com type role model ───────────────────────────────────────────────────
// nbMinus (typographic minus for spec chips) now imported from wm-primitives.

const CALCOM_ROLE_LABELS = {
  eventHost: 'Host', eventTitle: 'Title', eventDesc: 'Desc',
  eventMeta: 'Meta', calHeader: 'Cal',   calDay: 'Day', timeSlot: 'Time',
}
// Sizes, weights and tracking are cal.com/peer's computed values (Sept 2026 capture in
// references/), not approximations: host 14/600, title 20/600, desc 16/400, meta 14/500,
// weekday 12/500 at 1.2px tracking, day 14, slot 14/500. Desc is 14, not 16: the
// first pass measured its wrapper. `face` is a ¶ level's rule: null draws in the active
// face, a face id in that one (the booking roles below too).
const DEFAULT_CALCOM_ROLES = {
  eventHost:  { size: 14, tracking: 0,      leading: 1.4286, axisOverrides: { wght: 600 }, face: null },
  eventTitle: { size: 20, tracking: 0,      leading: 1.4,  axisOverrides: { wght: 600, opsz: 'auto', GEOM: 50 }, face: null },
  eventDesc:  { size: 14, tracking: 0,      leading: 1.4286, axisOverrides: {}, face: null },
  eventMeta:  { size: 14, tracking: 0,      leading: 1.4286, axisOverrides: { wght: 500 }, face: null },
  calHeader:  { size: 12, tracking: 0.1,    leading: 1.33, axisOverrides: { wght: 500 }, face: null },
  calDay:     { size: 14, tracking: 0,      leading: 1.4286, axisOverrides: {}, face: null },
  timeSlot:   { size: 14, tracking: 0,      leading: 1,    axisOverrides: { wght: 500 }, face: null },
}

// ── Coss (booking events) type role model ────────────────────────────────────
const COSS_ROLE_LABELS = {
  navLabel: 'Nav', pageTitle: 'Title', cardTitle: 'Event',
  cardSlug: 'Slug', cardDesc: 'Desc', badge: 'Badge',
}
const DEFAULT_COSS_ROLES = {
  navLabel:  { size: 14, tracking: 0,      leading: 1.4, axisOverrides: {}, face: null },
  pageTitle: { size: 20, tracking: -0.01,  leading: 1.2, axisOverrides: { wght: 700, opsz: 'auto', GEOM: 50 }, face: null },
  cardTitle: { size: 14, tracking: 0,      leading: 1.3, axisOverrides: { wght: 500 }, face: null },
  cardSlug:  { size: 12, tracking: 0,      leading: 1.4, axisOverrides: {}, face: null },
  cardDesc:  { size: 13, tracking: 0,      leading: 1.5, axisOverrides: {}, face: null },
  badge:     { size: 11, tracking: 0,      leading: 1,   axisOverrides: {}, face: null },
}

// ── Vercel (New Project, Docs, Marketplace) type role model ─────────────────
// One set for the three screens, as Geist is one system across vercel.com. Sizes and
// tracking are measured off vercel.com/docs and /marketplace (2026-10-21); Code draws
// in Geist Mono, which the route declares (routes.config.js `roles`).
const VERCEL_MODES = new Set(['vercelNew', 'vercelDocs', 'vercelMarket'])
const VERCEL_PREVIEWS = [['vercelNew', 'add', 'New Project'], ['vercelDocs', 'book_2', 'Docs'], ['vercelMarket', 'public', 'Marketplace']]
const VERCEL_ROLE_LABELS = {
  display: 'Display', title: 'Title', heading: 'Heading', subhead: 'Subhead',
  cardTitle: 'Card', lede: 'Lede', body: 'Body', label: 'Label', button: 'Button',
  meta: 'Meta', badge: 'Badge', code: 'Code',
}
const DEFAULT_VERCEL_ROLES = {
  display:   { size: 48, tracking: -0.06, leading: 1.17, axisOverrides: { wght: 600 }, face: null },
  title:     { size: 32, tracking: -0.04, leading: 1.25, axisOverrides: { wght: 600 }, face: null },
  heading:   { size: 24, tracking: -0.04, leading: 1.33, axisOverrides: { wght: 600 }, face: null },
  subhead:   { size: 20, tracking: -0.02, leading: 1.3,  axisOverrides: { wght: 600 }, face: null },
  cardTitle: { size: 16, tracking: 0,     leading: 1.25, axisOverrides: { wght: 500 }, face: null },
  lede:      { size: 18, tracking: 0,     leading: 1.56, axisOverrides: { wght: 400 }, face: null },
  body:      { size: 16, tracking: 0,     leading: 1.7,  axisOverrides: { wght: 400 }, face: null },
  label:     { size: 14, tracking: 0,     leading: 1.43, axisOverrides: { wght: 400 }, face: null },
  button:    { size: 14, tracking: 0,     leading: 1.43, axisOverrides: { wght: 500 }, face: null },
  meta:      { size: 13, tracking: 0,     leading: 1.54, axisOverrides: { wght: 400 }, face: null },
  badge:     { size: 11, tracking: 0.02,  leading: 1.8,  axisOverrides: { wght: 500 }, face: null },
  code:      { size: 13, tracking: 0,     leading: 1.54, axisOverrides: { wght: 400 }, face: null },
}

// ── Harvey (the assistant thread) type role model ────────────────────────────
// One mode, three scenarios (HARVEY_SCENARIOS), one role set across them. Defaults are the
// client prototype's computed styles: the voice at 16/24, headings at its bold weight
// (Medium), chrome at 14/20. `weight` is a static face's style key (null = the face's
// default); a variable face takes the wght in axisOverrides. Faces: the route's font, until
// the unlock adds the locked faces and assigns them the roles its header names.
const HARVEY_ROLE_LABELS = { body: 'Body', heading: 'Heading', prompt: 'Prompt', stamp: 'Stamp', followup: 'Follow-up', ui: 'UI' }
const DEFAULT_HARVEY_ROLES = {
  body:     { size: 16, tracking: 0, leading: 1.5,       weight: null,     axisOverrides: { wght: 400 }, face: null },
  heading:  { size: 16, tracking: 0, leading: 1.5,       weight: 'medium', axisOverrides: { wght: 500 }, face: null },
  prompt:   { size: 16, tracking: 0, leading: 1.5,       weight: null,     axisOverrides: { wght: 400 }, face: null },
  stamp:    { size: 16, tracking: 0, leading: 1.5,       weight: 'medium', axisOverrides: { wght: 500 }, face: null },
  followup: { size: 16, tracking: 0, leading: 1.5,       weight: null,     axisOverrides: { wght: 400 }, face: null },
  ui:       { size: 14, tracking: 0, leading: 20 / 14,   weight: null,     axisOverrides: { wght: 400 }, face: null },
}

// ── Paragraph style model ────────────────────────────────────────────────────
// Per-block overrides (weight/italic/ss04/ss05) default to null = inherit the
// global control, mirroring how axisOverrides inherit axisValues. `face` is the same
// rule for the font itself: null draws in the active face, a face id draws in that one.
const DEFAULT_PARA_STYLES = {
  // size / leading / tracking / align / swissRag / hyphenate come from the primitive
  // (wm-primitives PARA_STYLE_DEFAULTS) -- both paragraph views show the same four
  // styles with the same numbers. What is added here is what this app draws with: the
  // family's axes, and the weight/italic/ssXX that scope to a style.
  h1: { ...PARA_STYLE_DEFAULTS.h1, axisOverrides: { wght: 700, opsz: 'auto' }, face: null, weight: null, italic: null, ss04: null, ss05: null },
  h2: { ...PARA_STYLE_DEFAULTS.h2, axisOverrides: { wght: 400, opsz: 'auto' }, face: null, weight: null, italic: null, ss04: null, ss05: null },
  h3: { ...PARA_STYLE_DEFAULTS.h3, axisOverrides: { opsz: 'auto' }, face: null, weight: null, italic: null, ss04: null, ss05: null },
  p:  { ...PARA_STYLE_DEFAULTS.p,  axisOverrides: { opsz: 'auto' }, face: null, weight: null, italic: null, ss04: null, ss05: null },
}

// Shared feature string. ss04 fires only in italic, ss05 only in roman.
function featureStr(italic, s04, s05) {
  const feats = ['"calt" 0', '"ss20" 0']
  if (s04 && italic) feats.push('"ss04" 1')
  if (s05 && !italic) feats.push('"ss05" 1')
  return feats.join(', ')
}

// ── Tailwind type scale ───────────────────────────────────────────────────────
const TAILWIND_SCALE = [
  { key: 'text-xs',   pxSize: 12,  lh: 1 / 0.75 },
  { key: 'text-sm',   pxSize: 14,  lh: 1.25 / 0.875 },
  { key: 'text-base', pxSize: 16,  lh: 1.5 },
  { key: 'text-lg',   pxSize: 18,  lh: 1.75 / 1.125 },
  { key: 'text-xl',   pxSize: 20,  lh: 1.75 / 1.25 },
  { key: 'text-2xl',  pxSize: 24,  lh: 2 / 1.5 },
  { key: 'text-3xl',  pxSize: 30,  lh: 2.25 / 1.875 },
  { key: 'text-4xl',  pxSize: 36,  lh: 2.5 / 2.25 },
  { key: 'text-5xl',  pxSize: 48,  lh: 1 },
  { key: 'text-6xl',  pxSize: 60,  lh: 1 },
  { key: 'text-7xl',  pxSize: 72,  lh: 1 },
  { key: 'text-8xl',  pxSize: 96,  lh: 1 },
  { key: 'text-9xl',  pxSize: 128, lh: 1 },
]
// xs–lg are always visible; xl–9xl are controlled by scaleMaxXl
const TAILWIND_BASE = TAILWIND_SCALE.slice(0, 4)
const TAILWIND_XL   = TAILWIND_SCALE.slice(4)

const SCALE_PAIR_TEXT = 'A wonderful serenity has taken possession of my entire soul, like these sweet mornings of spring which I enjoy with my whole heart. I am alone, and feel the charm of existence in this spot, which was created for the bliss of souls like mine.'

const DEFAULT_SCALE_AXIS_OVERRIDES = Object.fromEntries(TAILWIND_SCALE.map(s => [s.key, { opsz: 'auto' }]))

// ── Cursor utilities ─────────────────────────────────────────────────────────
// caret helpers (placeCursor* aliases) imported from wm-primitives.

// Inline semi-markup → styled React nodes: **bold**, *italic*, __underline__.
// Parsing is shared (splitInlineMarkup from wm-primitives); `italicStyle` /
// `boldStyle` are per-font CSS style objects (resolved from blockStyle) so each
// font renders its own italic/bold — variable axis or separate face alike.
function renderInline(text, italicStyle, boldStyle) {
  const toks = splitInlineMarkup(text)
  if (isPlainRun(toks)) return text
  return toks.map((t, k) =>
    t.type === 'bold' ? <strong key={k} style={boldStyle}>{t.value}</strong>
      : t.type === 'italic' ? <em key={k} style={italicStyle}>{t.value}</em>
        : t.type === 'underline' ? <u key={k}>{t.value}</u>
          : t.value)
}

// parseCmapRanges now imported from wm-primitives (shared/src/glyphset.ts).

// Base groups (Uppercase/Lowercase/Numerals/Symbols) come from the shared factory;
// Miscellaneous (spacing modifiers + dotted-circle combining marks) is Wordproof's
// own extra group, folded into "All" by makeGlyphSets.
const GLYPH_SETS = makeGlyphSets({
  'Miscellaneous': [
    ...'´¨¯˜ˆˇ˘˙˚˛˝¸',
    '◌̀', '◌́', '◌̂', '◌̃',
    '◌̄', '◌̆', '◌̇', '◌̈',
    '◌̉', '◌̊', '◌̋', '◌̌',
    '◌̛', '◌̣', '◌̤', '◌̥',
    '◌̦', '◌̧', '◌̨', '◌̩',
    '◌̮', '◌̰', '◌̱', '◌̲',
    '◌̶', '◌̸',
  ],
})

// Minimal GSUB scan: returns the set of feature tags present (e.g. 'ss04').
function gsubFeatureTags(ab) {
  try {
    const d = new DataView(ab)
    const numTables = d.getUint16(4)
    let g = 0
    for (let i = 0; i < numTables; i++) {
      const t = String.fromCharCode(d.getUint8(12+i*16), d.getUint8(13+i*16), d.getUint8(14+i*16), d.getUint8(15+i*16))
      if (t === 'GSUB') { g = d.getUint32(12+i*16+8); break }
    }
    if (!g) return []
    const flOff = g + d.getUint16(g + 6)
    const count = d.getUint16(flOff)
    const tags = []
    for (let i = 0; i < count; i++) {
      const rec = flOff + 2 + i*6
      tags.push(String.fromCharCode(d.getUint8(rec), d.getUint8(rec+1), d.getUint8(rec+2), d.getUint8(rec+3)))
    }
    return tags
  } catch { return [] }
}

// ── TTC helpers ──────────────────────────────────────────────────────────────
function parseTTCOffsets(buffer) {
  const data = new DataView(buffer)
  const numFonts = data.getUint32(8)
  return Array.from({ length: numFonts }, (_, i) => data.getUint32(12 + i * 4))
}

function getFontNameInTTC(buffer, fontOffset) {
  const data = new DataView(buffer)
  const numTables = data.getUint16(fontOffset + 4)
  let nameOff = 0
  for (let i = 0; i < numTables; i++) {
    const r = fontOffset + 12 + i * 16
    const tag = String.fromCharCode(data.getUint8(r), data.getUint8(r+1), data.getUint8(r+2), data.getUint8(r+3))
    if (tag === 'name') { nameOff = data.getUint32(r + 8); break }
  }
  if (!nameOff) return null
  const count = data.getUint16(nameOff + 2)
  const base = nameOff + data.getUint16(nameOff + 4)
  for (const targetId of [4, 1]) {
    for (let i = 0; i < count; i++) {
      const r = nameOff + 6 + i * 12
      if (data.getUint16(r + 6) !== targetId) continue
      if (data.getUint16(r) === 3 && data.getUint16(r + 2) === 1) {
        const len = data.getUint16(r + 8), off = data.getUint16(r + 10)
        return Array.from({ length: len / 2 }, (_, j) => String.fromCharCode(data.getUint16(base + off + j * 2))).join('')
      }
    }
  }
  return null
}

// nameID priority: 16 (Preferred Family) → 1 (Family) → 4 (Full Name)
function readFamilyNameFromBuffer(buffer, fontOffset = 0) {
  try {
    const data = new DataView(buffer)
    const numTables = data.getUint16(fontOffset + 4)
    let nameOff = 0
    for (let i = 0; i < numTables; i++) {
      const r = fontOffset + 12 + i * 16
      const tag = String.fromCharCode(data.getUint8(r), data.getUint8(r+1), data.getUint8(r+2), data.getUint8(r+3))
      if (tag === 'name') { nameOff = data.getUint32(r + 8); break }
    }
    if (!nameOff) return null
    const count = data.getUint16(nameOff + 2)
    const base = nameOff + data.getUint16(nameOff + 4)
    for (const targetId of [16, 1, 4]) {
      for (let i = 0; i < count; i++) {
        const r = nameOff + 6 + i * 12
        if (data.getUint16(r + 6) !== targetId) continue
        if (data.getUint16(r) === 3 && data.getUint16(r + 2) === 1) {
          const len = data.getUint16(r + 8), off = data.getUint16(r + 10)
          return Array.from({ length: len / 2 }, (_, j) => String.fromCharCode(data.getUint16(base + off + j * 2))).join('')
        }
      }
    }
  } catch {}
  return null
}

/* Is this face italic, by its own account: OS/2 fsSelection bit 0, head.macStyle bit 1,
   or a non-zero post.italicAngle. Any one says yes. The filename is not consulted --
   a pair is a pair because the fonts say so, not because someone named them well. */
function readItalicFlag(buffer, fontOffset = 0) {
  try {
    const data = new DataView(buffer)
    const numTables = data.getUint16(fontOffset + 4)
    const off = {}
    for (let i = 0; i < numTables; i++) {
      const r = fontOffset + 12 + i * 16
      off[String.fromCharCode(data.getUint8(r), data.getUint8(r+1), data.getUint8(r+2), data.getUint8(r+3))] = data.getUint32(r + 8)
    }
    if (off['OS/2'] && (data.getUint16(off['OS/2'] + 62) & 1)) return true
    if (off.head && (data.getUint16(off.head + 44) & 2)) return true
    if (off.post && data.getInt32(off.post + 4) !== 0) return true
  } catch {}
  return false
}

// The sfnt table directory as {tag: offset}. woff/woff2 compress it, so they read as empty:
// a woff2 has no family, no fvar and no weight here, and so is its own static face.
function fontTableOffsets(buffer, fontOffset = 0) {
  const off = {}
  try {
    const data = new DataView(buffer)
    const numTables = data.getUint16(fontOffset + 4)
    for (let i = 0; i < numTables; i++) {
      const r = fontOffset + 12 + i * 16
      off[String.fromCharCode(data.getUint8(r), data.getUint8(r+1), data.getUint8(r+2), data.getUint8(r+3))] = data.getUint32(r + 8)
    }
  } catch {}
  return off
}

/* The optical size a font declares for itself, in points: OS/2 version 5's lower and upper
   (stored in twips). Null when the font says nothing -- an older OS/2, or an upper of
   0xFFFF, which is the spec's "no limit" and so no evidence of a display cut. */
function readOpticalPoints(buffer, fontOffset = 0) {
  try {
    const data = new DataView(buffer)
    const os2 = fontTableOffsets(buffer, fontOffset)['OS/2']
    if (os2 && data.getUint16(os2) >= 5) {
      const lo = data.getUint16(os2 + 96), hi = data.getUint16(os2 + 98)
      if (hi !== 0xFFFF) return [lo / 20, hi / 20]
    }
  } catch {}
  return null
}

const WEIGHT_CLASS_OF_WORD = { thin: 100, extralight: 200, ultralight: 200, light: 300, book: 400, regular: 400, normal: 400, medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, heavy: 800, black: 900 }
const WEIGHT_WORD_OF_CLASS = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' }

/* usWeightClass from OS/2; when a font has no OS/2 (or a nonsense value), the weight word
   in its style name (ID 17, else 2) through the same word list the bundled families use. */
function readWeightClass(buffer, fontOffset = 0) {
  try {
    const data = new DataView(buffer)
    const os2 = fontTableOffsets(buffer, fontOffset)['OS/2']
    if (os2) {
      const w = data.getUint16(os2 + 4)
      if (w >= 1 && w <= 1000) return w
    }
    const name = readNameString(buffer, [17, 2], fontOffset)
    if (name) return WEIGHT_CLASS_OF_WORD[parseWeightSlant(name.replace(/\s+/g, '')).weight.toLowerCase()] ?? 400
  } catch {}
  return 400
}

function readNameString(buffer, ids, fontOffset = 0) {
  try {
    const data = new DataView(buffer)
    const nameOff = fontTableOffsets(buffer, fontOffset).name
    if (!nameOff) return null
    const count = data.getUint16(nameOff + 2)
    const base = nameOff + data.getUint16(nameOff + 4)
    for (const id of ids) {
      for (let i = 0; i < count; i++) {
        const r = nameOff + 6 + i * 12
        if (data.getUint16(r + 6) !== id) continue
        if (data.getUint16(r) === 3 && data.getUint16(r + 2) === 1) {
          const len = data.getUint16(r + 8), off = data.getUint16(r + 10)
          return Array.from({ length: len / 2 }, (_, j) => String.fromCharCode(data.getUint16(base + off + j * 2))).join('')
        }
      }
    }
  } catch {}
  return null
}

function readVersionFromBuffer(buffer, fontOffset = 0) {
  try {
    const data = new DataView(buffer)
    const numTables = data.getUint16(fontOffset + 4)
    let nameOff = 0
    for (let i = 0; i < numTables; i++) {
      const r = fontOffset + 12 + i * 16
      const tag = String.fromCharCode(data.getUint8(r), data.getUint8(r+1), data.getUint8(r+2), data.getUint8(r+3))
      if (tag === 'name') { nameOff = data.getUint32(r + 8); break }
    }
    if (!nameOff) return null
    const count = data.getUint16(nameOff + 2)
    const base = nameOff + data.getUint16(nameOff + 4)
    for (let i = 0; i < count; i++) {
      const r = nameOff + 6 + i * 12
      if (data.getUint16(r + 6) !== 5) continue
      if (data.getUint16(r) === 3 && data.getUint16(r + 2) === 1) {
        const len = data.getUint16(r + 8), off = data.getUint16(r + 10)
        const str = Array.from({ length: len / 2 }, (_, j) => String.fromCharCode(data.getUint16(base + off + j * 2))).join('')
        return str.replace(/^Version\s+/i, '').trim()
      }
    }
  } catch {}
  return null
}

function extractFontFromTTC(buffer, fontOffset) {
  const data = new DataView(buffer)
  const src = new Uint8Array(buffer)
  const numTables = data.getUint16(fontOffset + 4)
  const tables = Array.from({ length: numTables }, (_, i) => {
    const r = fontOffset + 12 + i * 16
    return {
      tag: String.fromCharCode(data.getUint8(r), data.getUint8(r+1), data.getUint8(r+2), data.getUint8(r+3)),
      checksum: data.getUint32(r + 4),
      offset: data.getUint32(r + 8),
      length: data.getUint32(r + 12),
    }
  })
  const headerSize = 12 + numTables * 16
  let cursor = headerSize
  const newOffsets = tables.map(t => { const o = cursor; cursor = o + ((t.length + 3) & ~3); return o })
  const out = new Uint8Array(cursor)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, data.getUint32(fontOffset))       // sfVersion
  outView.setUint16(4, numTables)
  outView.setUint16(6, data.getUint16(fontOffset + 6))   // searchRange
  outView.setUint16(8, data.getUint16(fontOffset + 8))   // entrySelector
  outView.setUint16(10, data.getUint16(fontOffset + 10)) // rangeShift
  tables.forEach((t, i) => {
    const r = 12 + i * 16
    t.tag.split('').forEach((c, j) => { out[r + j] = c.charCodeAt(0) })
    outView.setUint32(r + 4, t.checksum)
    outView.setUint32(r + 8, newOffsets[i])
    outView.setUint32(r + 12, t.length)
    out.set(src.subarray(t.offset, t.offset + t.length), newOffsets[i])
  })
  return out.buffer
}

// ── Slider row component ─────────────────────────────────────────────────────
// SliderRow now imported from wm-primitives as AxisSlider (see import above).

// ── Lock gate ────────────────────────────────────────────────────────────────
// What a locked preview's tab shows: the stage is one flat panel, a key, an underline. No
// label, no placeholder, no button, no message: Enter submits, a wrong passphrase shakes the
// line in the signal ink and clears it. The preview itself does not exist until it opens.
function LockGate({ onUnlock, ready }) {
  const [busy, setBusy] = useState(false)
  const [miss, setMiss] = useState(0)
  const inputRef = useRef(null)
  useEffect(() => { inputRef.current?.focus() }, [miss])
  const submit = async (e) => {
    e.preventDefault()
    const pass = inputRef.current?.value
    if (!pass || busy) return
    setBusy(true)
    const ok = await onUnlock(pass).catch(() => false)
    if (ok) return
    setBusy(false)
    if (inputRef.current) inputRef.current.value = ''
    setMiss(n => n + 1)
  }
  return (
    <div className="lock-gate">
      <form key={miss} className={`lock-gate-form${miss ? ' lock-gate-form--miss' : ''}`} onSubmit={submit}>
        <span className={`material-symbols-outlined lock-gate-key${busy ? ' lock-gate-key--busy' : ''}`} aria-hidden="true">key</span>
        <input ref={inputRef} className="lock-gate-input" type="password" autoComplete="off" aria-label="Password" disabled={busy} />
      </form>
      {!ready && import.meta.env.DEV && <p className="lock-gate-dev">Not locked yet: run npm run lock:harvey</p>}
    </div>
  )
}

// ── Mode button ──────────────────────────────────────────────────────────────
function ModeBtn({ active, onClick, children }) {
  return (
    <button className={`mode-btn ${active ? 'active' : ''}`} onClick={onClick}>
      {children}
    </button>
  )
}

// ── Faces ────────────────────────────────────────────────────────────────────
// What loading a font reads out of it, with nothing set: the virtual module's answer
// first (it covers every format, woff2 included), else a parse of the TTF/OTF inline.
// A woff/woff2 upload has no axes here and blocks glyph matching.
const parseAxes = async (file) => {
  let chars = null
  // Try virtual module first (covers all font formats including woff2)
  const known = fontAxesData[file.name]
  if (known) return { axes: known.axes, instances: known.instances, chars: known.chars ?? null, glyphMatchUnavailable: false }
  // Fallback: parse TTF/OTF inline (woff2 will return empty)
  try {
    const buffer = await file.arrayBuffer()
    const data = new DataView(buffer)
    const sig = data.getUint32(0)
    if (sig === 0x774F4646 || sig === 0x774F4632) return { axes: [], instances: [], chars: null, glyphMatchUnavailable: true }
    chars = parseCmapRanges(buffer)
    const numTables = data.getUint16(4)
    let fvarOffset = 0, nameOffset = 0
    for (let i = 0; i < numTables; i++) {
      const t = String.fromCharCode(data.getUint8(12+i*16), data.getUint8(13+i*16), data.getUint8(14+i*16), data.getUint8(15+i*16))
      if (t === 'fvar') fvarOffset = data.getUint32(12+i*16+8)
      if (t === 'name') nameOffset = data.getUint32(12+i*16+8)
    }
    if (!fvarOffset) return { axes: [], instances: [], chars, glyphMatchUnavailable: false }
    const getStr = (id) => {
      if (!nameOffset) return null
      const count = data.getUint16(nameOffset+2), base = nameOffset+data.getUint16(nameOffset+4)
      for (let i = 0; i < count; i++) {
        const r = nameOffset+6+i*12
        if (data.getUint16(r+6) !== id) continue
        if (data.getUint16(r) === 3 && data.getUint16(r+2) === 1) {
          const len = data.getUint16(r+8), off = data.getUint16(r+10)
          return Array.from({length:len/2}, (_,j) => String.fromCharCode(data.getUint16(base+off+j*2))).join('')
        }
      }
      return null
    }
    // A row is named from the font's own name table; a bare tag falls through the cached
    // registry (fifty-odd axes, src/axisRegistry.json) before it is shown as itself.
    const registryName = tag => AXIS_REGISTRY.axes[tag]?.name
    const axOff=data.getUint16(fvarOffset+4), axCnt=data.getUint16(fvarOffset+8), axSz=data.getUint16(fvarOffset+10)
    const instCnt=data.getUint16(fvarOffset+12), instSz=data.getUint16(fvarOffset+14)
    const tags=[], axes=[]
    for (let i=0; i<axCnt; i++) {
      const o=fvarOffset+axOff+i*axSz, tag=String.fromCharCode(data.getUint8(o),data.getUint8(o+1),data.getUint8(o+2),data.getUint8(o+3))
      tags.push(tag)
      axes.push({ tag, name: getStr(data.getUint16(o+18)) || registryName(tag) || tag, min: data.getInt32(o+4)/65536, max: data.getInt32(o+12)/65536, defaultVal: data.getInt32(o+8)/65536 })
    }
    const instStart=fvarOffset+axOff+axCnt*axSz, instances=[]
    for (let i=0; i<instCnt; i++) {
      const o=instStart+i*instSz, name=getStr(data.getUint16(o))
      if (!name) continue
      const coords={}; tags.forEach((t,j) => { coords[t]=data.getInt32(o+4+j*4)/65536 })
      instances.push({ name, coordinates: coords })
    }
    return { axes, instances, chars, glyphMatchUnavailable: false }
  } catch { return { axes: [], instances: [], chars, glyphMatchUnavailable: false } }
}

/* A FACE is one family as the proofer holds it: a variable font (its axes, one style, an
   italic companion if there is one) or a static family (no axes, a style per weight, each
   with its italic). Everything dropped at once is sorted into faces by groupFiles, and
   buildFace turns one group into a record without touching any state:
     { id, label, familyLabel, version, cssFamily, fontFace, italicFontFace, axes,
       namedInstances, opticalPoints, supportedRanges, glyphMatchUnavailable, glyphFeatures, kind,
       styles, weightFamilies, ttc, objectUrls, file, italicFile }
   A group is { family, styles: [{ key, label, weightClass, roman, italic }] }; a source
   is a File, or {url, filename} for a bundled font (the route path fetches instead of
   reads). The face's own FontFace/italicFontFace are its default style's. cssFamily is
   unique per face so two faces from one filename never collide in document.fonts. */
let faceSeq = 0
const NO_STYLES = []   // a stable empty list for "no active face / not a family"
async function buildFace(group, { baseName: baseOverride } = {}) {
  const seq = ++faceSeq
  const objectUrls = []
  const open = async (src, allowTTC) => {
    const filename = src instanceof File ? src.name : src.filename
    const buffer = src instanceof File ? await src.arrayBuffer() : await fetch(src.url).then(r => r.arrayBuffer())
    if (allowTTC && new DataView(buffer).getUint32(0) === 0x74746366) {
      const offsets = parseTTCOffsets(buffer)
      const names = offsets.map((off, i) => getFontNameInTTC(buffer, off) || `Font ${i + 1}`)
      const extracted = extractFontFromTTC(buffer, offsets[0])
      const url = URL.createObjectURL(new Blob([extracted], { type: 'font/ttf' }))
      objectUrls.push(url)
      return { src, filename, buffer, offset: offsets[0], fontBuffer: extracted, axesFile: new File([extracted], 'extracted.ttf'), url, ttc: { buffer, offsets, names } }
    }
    let url = src.url
    if (src instanceof File) { url = URL.createObjectURL(src); objectUrls.push(url) }
    return { src, filename, buffer, offset: 0, fontBuffer: buffer, axesFile: src instanceof File ? src : new File([buffer], filename), url, ttc: null }
  }
  try {
    const multi = group.styles.length >= 2
    const defKey = defaultStyleKey(group.styles)
    const defStyle = group.styles.find(s => s.key === defKey)
    const defSrc = defStyle.roman ?? defStyle.italic
    const baseName = baseOverride ?? (multi && group.family ? group.family
      : (defSrc instanceof File ? defSrc.name : defSrc.filename).replace(/\.[^/.]+$/, '').replace(/\s*[\[(].*$/g, '').trim())
    const cssFamily = `${baseName.replace(/[^a-zA-Z0-9]/g, '')}Preview${seq}` // alphanumeric only: any space/dot/dash makes FontFace.family serialize quoted, which then double-quotes in CSS and gets dropped (e.g. "GeistSerifV0.2-Regular")
    const styles = []
    let def = null   // the default style's reads: what the face's own fields are made from
    for (const st of group.styles) {
      // A style with no roman draws its italic file as its normal face, as a bundled one does.
      const primary = await open(st.roman ?? st.italic, !multi)
      const italicOpen = st.italic ? (st.roman ? await open(st.italic, false) : primary) : null
      const familyName = multi ? `${cssFamily}_${st.key}` : cssFamily
      const fontFace = await new FontFace(familyName, `url(${primary.url})`).load()
      document.fonts.add(fontFace)
      let italicFontFace = null
      if (italicOpen) {
        italicFontFace = await new FontFace(familyName, `url(${italicOpen.url})`, { style: 'italic' }).load()
        document.fonts.add(italicFontFace)
      }
      const style = {
        key: st.key, label: st.label, weightClass: st.weightClass,
        roman: st.roman ? { url: primary.url, file: primary.src instanceof File ? primary.src : null, filename: primary.filename } : null,
        italic: italicOpen ? { url: italicOpen.url, file: italicOpen.src instanceof File ? italicOpen.src : null, filename: italicOpen.filename } : null,
        fontFace, italicFontFace,
        fontName: primary.filename.replace(/\.[^/.]+$/, ''),   // what the header shows for this style
        version: readVersionFromBuffer(primary.buffer, primary.offset),
        familyName,
      }
      styles.push(style)
      if (st.key === defKey) def = { style, primary, italicOpen }
    }
    const { style: ds, primary, italicOpen } = def
    const { axes, instances, chars, glyphMatchUnavailable } = await parseAxes(primary.axesFile)
    // The family each style is registered under, for the per-level weight picker.
    const weightFamilies = multi ? Object.fromEntries(styles.map(s => [s.key, s.familyName])) : {}
    return {
      id: `face${seq}`,
      label: ds.fontName,
      familyLabel: readFamilyNameFromBuffer(primary.buffer, primary.offset) ?? baseName,
      version: ds.version,
      cssFamily,
      fontFace: ds.fontFace,
      italicFontFace: ds.italicFontFace,
      axes, namedInstances: instances,
      opticalPoints: readOpticalPoints(primary.buffer, primary.offset),
      supportedRanges: chars, glyphMatchUnavailable,
      glyphFeatures: {
        roman: gsubFeatureTags(primary.fontBuffer),
        italic: italicOpen ? gsubFeatureTags(italicOpen.fontBuffer) : [],
      },
      kind: axes.length ? 'variable' : 'static',
      styles, weightFamilies,
      ttc: primary.ttc,
      objectUrls,
      file: primary.src instanceof File ? primary.src : null,
      italicFile: italicOpen && italicOpen.src instanceof File ? italicOpen.src : null,
    }
  } catch (err) {
    objectUrls.forEach(u => URL.revokeObjectURL(u))
    throw err
  }
}

/* Of everything dropped or picked at once: one FACE per family, in the order each family
   first appears. A family is read from the fonts themselves (name ID 16, else 1), never
   from filenames; inside it a style is a weight (OS/2 usWeightClass) with its italic
   paired to its roman by readItalicFlag. So a roman/italic pair is just a family with one
   weight, and 64 statics are one face with a weight picker. A variable font is a face of
   its own even beside statics of the same family (it has axes, they do not), and a file
   with no readable family -- a woff2, a ttc -- is a face by itself. Two files of the same
   family, weight and slant are one slot: the later wins, and it says so. */
const groupFiles = async (list) => {
  const files = [...list].filter(f => /\.(ttf|otf|woff2?|ttc)$/i.test(f.name))
  const infos = await Promise.all(files.map(async f => {
    const buf = await f.arrayBuffer()
    return {
      f,
      family: (readFamilyNameFromBuffer(buf) ?? '').replace(/\s+/g, ' ').trim(),
      italic: readItalicFlag(buf),
      variable: 'fvar' in fontTableOffsets(buf),
      weightClass: readWeightClass(buf),
    }
  }))
  const groups = new Map()
  infos.forEach((info, i) => {
    const bucket = info.family ? `${info.family.toLowerCase()}|${info.variable ? 'v' : 's'}` : `#${i}`
    if (!groups.has(bucket)) groups.set(bucket, { family: info.family, slots: new Map() })
    const { slots } = groups.get(bucket)
    const slotKey = info.variable ? 'vf' : info.weightClass
    if (!slots.has(slotKey)) slots.set(slotKey, { weightClass: info.weightClass, roman: null, italic: null })
    const slot = slots.get(slotKey), side = info.italic ? 'italic' : 'roman'
    if (slot[side]) console.info(`wordproof: ${slot[side].name} and ${info.f.name} are the same family, weight and slant; loading ${info.f.name}`)
    slot[side] = info.f
  })
  return [...groups.values()].map(({ family, slots }) => ({
    family,
    styles: [...slots.values()].sort((a, b) => a.weightClass - b.weightClass).map(sl => {
      const label = WEIGHT_WORD_OF_CLASS[sl.weightClass] ?? String(sl.weightClass)
      return { key: label.toLowerCase(), label, weightClass: sl.weightClass, roman: sl.roman, italic: sl.italic }
    }),
  }))
}

/* Which face draws which ¶ level in a NEW set (a replace of two or more faces; an add never
   asks). A guess, in order of evidence, stopping at the first that splits the set into
   heading faces and text faces: the words in a face's names (Display/Headline/Poster/Title
   against Text/Book/Caption/Body), then the optical size it declares (OS/2 v5, else its
   opsz axis: a top of 36pt or more is a display cut), then weight (one face a clear step --
   200 -- heavier than every other is the heading one; a 400 beside a 500 is no evidence).
   A face the evidence is silent on takes the side the others leave. H1 gets the first
   heading face and H2 the second, or the same one; P and H3 get the first text face.
   Returns { h1, h2, h3, p } of face ids, or null when nothing splits: everything then
   inherits the active face, as it does for a set of one. */
function defaultLevels(faces) {
  const names = f => [f.familyLabel, ...f.styles.map(s => s.fontName)].join(' ')
  const weight = f => f.styles.find(s => s.key === defaultStyleKey(f.styles))?.weightClass ?? 400
  const heaviest = Math.max(...faces.map(weight))
  const clear = faces.filter(f => weight(f) === heaviest).length === 1
    && faces.every(f => weight(f) === heaviest || weight(f) <= heaviest - 200)
  const evidence = [
    f => /display|headline|poster|title/i.test(names(f)) ? 'head' : /text|book|caption|body/i.test(names(f)) ? 'text' : null,
    f => (f.opticalPoints?.[1] ?? f.axes.find(a => a.tag === 'opsz')?.max ?? 0) >= 36 ? 'head' : 'text',
    f => clear ? (weight(f) === heaviest ? 'head' : 'text') : null,
  ]
  for (const kindOf of evidence) {
    const kinds = faces.map(kindOf)
    const rest = kinds.includes('head') && !kinds.includes('text') ? 'text' : kinds.includes('text') && !kinds.includes('head') ? 'head' : null
    const sides = kinds.map(k => k ?? rest)
    if (!sides.includes('head') || !sides.includes('text')) continue
    const heads = faces.filter((f, i) => sides[i] === 'head'), text = faces.find((f, i) => sides[i] === 'text')
    return { h1: heads[0].id, h2: (heads[1] ?? heads[0]).id, h3: text.id, p: text.id }
  }
  return null
}

/* The FACE PALETTE: a tile per face in the set, each a "Rag" set in that face (the g in its
   italic, when it has one -- single storey against double is where an italic differs most),
   and a dim "+" that adds. "Rag" is the styles panel's specimen word: ascender, descender,
   round and diagonal in four characters. It sits in the stage's bottom-right corner the
   way the theme marks sit top right, and it is furniture, not a toolbar: the active face's tile is the one thing in it at full ink, every other tile and
   the "+" sit at the bottom of the ladder until pointed at.
   WHEN IT SHOWS. Two or more faces: always. One face: only while ⌥ is held, which is how
   it is found -- a route's single bundled font looks exactly as it did without it. None:
   nothing. Holding ⌥ also puts a corner mark on every tile but a lone one; the mark removes
   that face. ⌥ pressed WITH another key is a modifier being used (typing é in an edited
   paragraph), not a reach for the palette, so that hides it again.
   The "+" picker has its own input, mounted whether or not the tiles are: with one face
   the palette vanishes the moment ⌥ comes up -- which is when the picker opens -- and an
   input that unmounted with it would never hear what was picked.
   TWO MARKS ON A TILE. The pill is the font (the active face, the header's). With a scope --
   a ¶ level, a selected scale step or Cal.com / booking role -- a tile click assigns it and
   the pill stays put, so the tile the scope draws in carries a dot under it, the dock's
   "running" mark: the dot = this scope's face. A tile can be both. Nothing scoped, no dot.
   TWO LOOKS, BY CONTEXT (`look`). The STRIP is a row of small "Rag"s; the PANEL a column of
   large tiles, each a "Rag" at display size over the face's name, with a "+" tile of the
   same size under them. Same placement, same visibility, same handlers -- only the look
   changes. The route says which per preview (routes.config.js `palette`: the panel where
   switching faces is the point, cal.com/peer and booking events), so it switches with the
   mode; `?palette=panel|strip` overrides it, read once here like the route.
   THE COIN (FACES.md, step 3b). A click picks a face and the scope says where it goes; a
   drag says where. Hold a tile still for COIN_HOLD_MS, or drag it past the tap threshold,
   and the tile becomes a COIN under the pointer -- the cursor itself is hidden for the
   flight, the coin is the cursor. The coin is the PICKED tile's pill in flight, whichever
   tile it came off: ink ground, page letters -- black/white in light, white/dark in dark.
   Pull away and it divides: the tile's ground is drawn in the goo layer at the tile's place
   for the whole flight, so the neck between it and the coin stretches and breaks there.
   The tile is never an empty pill: its letters fade back in as the neck grows, from nothing
   until COIN_FADE (the disc has mostly cleared them; sooner and the coin cuts them mid-neck)
   to full at COIN_NECK, where it breaks. And while the two are one blob the coin's letters
   STRETCH along the pull, up to COIN_PULL wider at COIN_NECK, then ease back as the neck
   breaks (once per flight) -- the word warps out and leaves a copy behind. Reduced motion
   has no neck, so no stretch. Within COIN_REACH of a ¶ block a halo of the same ground appears behind it, the
   block's words invert on it as the picked tile's do, and the goo bridges coin and halo:
   that bridge is the "you will land here"; a Cal.com or booking role in reach is a block the
   same way. The chrome takes the coin too, told with dotted outlines instead of goo: a Type
   Scale row under the coin takes it whole, and the ¶
   styles button springs its panel open after COIN_SPRING_MS under the coin, and each of the
   panel's rows takes a drop on its "Rag" (inside the row, nearest wins). Released on a
   block, a role or a row, that scope is assigned the face and the coin shrinks into it; anywhere
   else it travels back and merges into its tile, and nothing changed.
   POINTER EVENTS, NEVER AN HTML5 DRAG: the window listens for dragenter/drop to take FILE
   drops, and a native drag would wake that overlay. use-gesture's filterTaps keeps a click
   a click; a hold that lifted the coin eats the click its release would otherwise fire.
   DOUBLE-CLICK is "everything to this" (onPickAll), the global pick from any view, ¶ too.
   It is two taps under COIN_HOLD_MS, so nothing lifts; the second click is the double's, not
   a pick of its own.
   Reduced motion: no goo and no spring -- the coin follows the pointer and is gone on
   release. The coin itself is FaceCoin, below. */
const PALETTE_OVERRIDE = (v => v === 'panel' || v === 'strip' ? v : null)(new URLSearchParams(window.location.search).get('palette'))
const COIN_HOLD_MS = 250    // still for this long and the tile lifts
const COIN_REACH = 40       // about a tile's width: coin centre to a block's box
const COIN_NECK = 30        // coin centre to its tile's box when the neck breaks (blur 6, both looks)
const COIN_FADE = 12        // the neck's length before the tile's letters start back (full at COIN_NECK)
const COIN_PULL = 0.35      // the coin's letters at the neck's limit: this much wider along the pull
const COIN_SIZE = 51        // the coin's diameter, --coin-size in App.css
const COIN_SPRING_MS = 300  // under the coin this long and the styles button opens its panel
const coinRect = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height })
const insideRect = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
const rectDistance = (r, x, y) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom))
// The coin centre's distance to its tile's box: the neck's length.
const neckLength = ({ left, top, width, height }, x, y) => rectDistance({ left, top, right: left + width, bottom: top + height }, x, y)
// The coin's two moves after a release, one frame loop: `at(ms)` gives { value, done }. Only
// motion's spring generator is taken (under 2 kB); its `animate` would bring ~23 kB with it.
const playCoin = (at, onUpdate, onDone) => {
  const t0 = performance.now()
  let id
  const step = (now) => { const { value, done } = at(now - t0); onUpdate(value); if (done) onDone(); else id = requestAnimationFrame(step) }
  id = requestAnimationFrame(step)
  return { stop: () => cancelAnimationFrame(id) }
}
// What the coin at (x, y) would land on, read off the page as it is: an open styles panel's
// row first (it floats over the stage), then the ¶ styles button, then the Type Scale row
// under it (chrome: inside the row), then the nearest ¶ block or Cal.com / booking role
// within reach (stage: the halo) -- never anything under an open panel.
// { el, level } | { el, step } | { el, role } | { el, spring } | null.
function coinTarget(x, y) {
  for (const el of document.querySelectorAll('.para-styles-panel [data-level]')) {
    const row = el.closest('.ssd-row')
    if (row && insideRect(row.getBoundingClientRect(), x, y)) return { el, level: el.dataset.level }
  }
  const btn = document.querySelector('[data-coin-spring]')
  if (btn && insideRect(btn.getBoundingClientRect(), x, y)) return { el: btn, spring: true }
  const panel = document.querySelector('.para-styles-panel')
  if (panel && insideRect(panel.getBoundingClientRect(), x, y)) return null
  for (const el of document.querySelectorAll('.preview-scale .scale-row[data-step]')) {
    if (insideRect(el.getBoundingClientRect(), x, y)) return { el, step: el.dataset.step }
  }
  let best = null
  for (const el of document.querySelectorAll('.preview-paragraph .para-block, .preview-area [data-role]')) {
    const r = el.getBoundingClientRect()
    const d = rectDistance(r, x, y)
    const level = el.className.match(/\bpara-block--(h1|h2|h3|p)\b/)?.[1]
    const scope = level ? { level } : el.dataset.role ? { role: el.dataset.role } : null
    if (scope && d <= COIN_REACH && (!best || d < best.d)) best = { el, ...scope, d, halo: coinRect(r) }
  }
  // A role sits on its preview's own ground, not the page's (cal.com's card is dark in either
  // theme), so its halo is the inverse of THAT: the preview root's --stage-ink, under words
  // in its --stage-page (App.css). The coin takes them too, so the goo still melts one colour.
  if (best?.role) {
    const cs = getComputedStyle(best.el)
    const ink = cs.getPropertyValue('--stage-ink').trim(), page = cs.getPropertyValue('--stage-page').trim()
    if (ink && page) best.stage = { '--coin-ground': ink, '--coin-ink': page }
  }
  return best
}
function FacePalette({ faces, look, activeFaceId, assignedId, onPick, onPickAll, onAdd, onRemove, onDropFace, onSpring }) {
  const [alt, setAlt] = useState(false)
  const inputRef = useRef(null)
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY)
    const on = () => setPhone(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  useEffect(() => {
    const down = (e) => setAlt(e.key === 'Alt')
    const up = (e) => { if (e.key === 'Alt') setAlt(false) }
    const off = () => setAlt(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', off)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', off)
    }
  }, [])

  // The coin: { face, x, y, home, target, phase: 'drag' | 'home' | 'land', broke, scale, squeeze, reduced }.
  // `broke` latches once the neck has broken this flight.
  // The ref is the truth the gesture reads; the state is what renders.
  const [coin, setCoin] = useState(null)
  const coinRef = useRef(null)
  const pressRef = useRef(null)    // { el, timer } for the press under way
  const heldRef = useRef(false)    // this press lifted a coin: its click is not a pick
  const springRef = useRef(null)
  const animRef = useRef(null)
  const update = (patch) => { coinRef.current = patch && { ...coinRef.current, ...patch }; setCoin(coinRef.current) }
  const settle = () => { animRef.current?.stop(); animRef.current = null; clearTimeout(springRef.current); springRef.current = null; update(null) }
  useEffect(() => () => { clearTimeout(pressRef.current?.timer); clearTimeout(springRef.current); animRef.current?.stop() }, [])

  const lift = (face, x, y) => {
    clearTimeout(pressRef.current.timer)
    const el = pressRef.current.el
    heldRef.current = true
    update({
      face, x, y, target: null, phase: 'drag', broke: false, scale: 1, squeeze: 1,
      home: { ...coinRect(el.getBoundingClientRect()), radius: getComputedStyle(el, '::before').borderRadius },
      reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
  }
  const move = (x, y) => {
    const target = coinTarget(x, y)
    if (target?.spring) springRef.current ??= setTimeout(onSpring, COIN_SPRING_MS)
    else { clearTimeout(springRef.current); springRef.current = null }
    update({ x, y, target, broke: coinRef.current.broke || neckLength(coinRef.current.home, x, y) >= COIN_NECK })
  }
  const release = () => {
    const c = coinRef.current
    clearTimeout(springRef.current); springRef.current = null
    // A target that names a scope (a level, a step, a role) takes the face; the button only springs.
    const drop = c.target && !c.target.spring ? c.target : null
    if (drop) onDropFace(c.face, drop)
    if (c.reduced) { update(null); return }
    if (drop) {
      // Landed: the coin (and a block's halo with it) shrinks into the target.
      update({ phase: 'land' })
      animRef.current = playCoin(ms => ({ value: 1 - Math.min(1, ms / 180) ** 2, done: ms >= 180 }), s => update({ scale: s }), settle)
    } else {
      // Missed: back to the tile on a spring, merging into it as it arrives.
      const { x, y, home } = c
      const hx = home.left + home.width / 2, hy = home.top + home.height / 2
      // Its ground narrows to the tile's height on the way, so what merges is the tile's own pill.
      const fit = Math.min(1, home.height / COIN_SIZE)
      update({ phase: 'home', target: null })
      const back = spring({ keyframes: [0, 1], visualDuration: 0.3, bounce: 0.2 })
      animRef.current = playCoin(ms => back.next(ms), t => update({ x: x + (hx - x) * t, y: y + (hy - y) * t, squeeze: 1 - (1 - fit) * t }), settle)
    }
  }
  const press = (face, e) => {
    if (e.button !== 0) return
    if (coinRef.current) settle()
    heldRef.current = false
    clearTimeout(pressRef.current?.timer)
    const el = e.currentTarget, x = e.clientX, y = e.clientY
    pressRef.current = { el, timer: setTimeout(() => { lift(face, x, y); move(x, y) }, COIN_HOLD_MS) }
  }
  const bindDrag = useDrag(({ args: [face], active, last, tap, xy: [x, y] }) => {
    if (tap) {
      // Let go without moving: a plain click, unless the hold already lifted the coin.
      clearTimeout(pressRef.current?.timer)
      if (coinRef.current?.phase === 'drag') release()
      return
    }
    if (active) {
      if (coinRef.current?.phase !== 'drag') lift(face, x, y)
      move(x, y)
    } else if (last && coinRef.current?.phase === 'drag') release()
  }, { filterTaps: true, threshold: 3, pointer: { keys: false } })

  // While a coin flies the cursor is hidden (the coin is the cursor) and, until it is let go,
  // the chrome's targets wear their dotted outlines; the one in reach steps up a rung.
  const flying = !!coin, aiming = coin?.phase === 'drag'
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('face-coin-flying', flying)
    root.classList.toggle('face-coin-aiming', aiming)
    return () => root.classList.remove('face-coin-flying', 'face-coin-aiming')
  }, [flying, aiming])
  // The target in reach is marked on the page itself: a chrome target for its solid outline
  // (until release), a block for lifting its words over its halo (until the coin is gone).
  const reach = coin?.target && (aiming || (coin.phase === 'land' && coin.target.halo)) ? coin.target : null
  const reachEl = reach?.el, reachAttr = reach?.halo ? 'data-coin-halo' : 'data-coin-reach'
  useEffect(() => {
    if (!reachEl) return
    reachEl.setAttribute(reachAttr, '')
    return () => reachEl.removeAttribute(reachAttr)
  }, [reachEl, reachAttr])
  // The tile a coin is off hands its ground to the goo for the whole flight; its letters
  // fade back in with the neck, nothing until COIN_FADE, full at COIN_NECK.
  const sourceInk = coin && !coin.reduced ? Math.min(1, Math.max(0, neckLength(coin.home, coin.x, coin.y) - COIN_FADE) / (COIN_NECK - COIN_FADE)) : 1

  const shown = faces.length >= 2 || (faces.length === 1 && alt)
  const removable = alt && faces.length >= 2
  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept=".ttf,.otf,.woff,.woff2,.ttc"
      multiple
      style={{ display: 'none' }}
      onChange={e => { const files = [...e.target.files]; e.target.value = ''; onAdd(files) }}
    />
  )
  // A phone gets the tray instead, both looks, and only at two faces: there is no ⌥ to reveal one.
  if (phone) return faces.length >= 2 && (
    <div className="face-palette-anchor">
      {fileInput}
      <FaceTray faces={faces} activeFaceId={activeFaceId} assignedId={assignedId} onPick={onPick} onPickAll={onPickAll} onAdd={() => inputRef.current?.click()} />
    </div>
  )
  return (
    <div className="face-palette-anchor">
      {fileInput}
      {/* The goo: blur every ground, then cut the blurred alpha at a steep threshold, so
          grounds that come within a blur of each other bridge and round into one. */}
      <svg className="face-coin-defs" width="0" height="0" aria-hidden="true">
        <filter id="wm-goo" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="6" />
          <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" />
        </filter>
      </svg>
      {shown && (
        <div className={`face-palette${look === 'panel' ? ' face-palette--panel' : ''}`} role="toolbar" aria-label="Faces">
          {faces.map(face => {
            const active = face.id === activeFaceId
            const assigned = face.id === assignedId
            const drag = bindDrag(face)
            const source = coin && !coin.reduced && coin.face.id === face.id
            return (
              <div key={face.id} className="face-tile-slot">
                <button
                  className={`face-tile${active ? ' active' : ''}${assigned ? ' assigned' : ''}${source ? ' face-tile--source' : ''}`}
                  style={source ? { opacity: sourceInk } : undefined}
                  aria-pressed={active}
                  title={face.familyLabel}
                  {...drag}
                  onPointerDown={e => { drag.onPointerDown(e); press(face, e) }}
                  onClick={e => { if ((heldRef.current && e.detail > 0) || e.detail > 1) return; onPick(face) }}
                  onDoubleClick={() => { if (!heldRef.current) onPickAll(face) }}
                >
                  {/* The letters are a stage: the proofed face's own metrics, not the line's. */}
                  <span className="face-tile-rag" data-nosnap style={{ fontFamily: `"${face.fontFace.family}"` }}>
                    Rag
                  </span>
                  {/* The italic is said by a mark beside the name, not by slanting the g: an
                      italic g in the specimen read as a wrong glyph, not a tell (Mark, 2026-10-07).
                      The strip says nothing -- the Roman/Italic toggle already appears for the face. */}
                  {look === 'panel' && (
                    <span className="face-tile-name">
                      {face.familyLabel}
                      {(face.italicFontFace || face.axes.some(a => a.tag === 'ital')) && <Icon name="format_italic" size={12} />}
                    </span>
                  )}
                </button>
                {removable && (
                  <button className="face-tile-remove wm-icon-btn" aria-label={`Remove ${face.familyLabel}`} title={`Remove ${face.familyLabel}`} onClick={() => onRemove(face)}>
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
            )
          })}
          <button className="face-tile face-tile--add wm-icon-btn" title="Add fonts to the set" onClick={() => inputRef.current?.click()}>
            <Icon name="add" size={look === 'panel' ? 48 : 18} />
          </button>
        </div>
      )}
      {coin && <FaceCoin coin={coin} />}
    </div>
  )
}

/* FaceCoin: the coin in flight, a full-viewport overlay in a portal, in two layers.
   The GOO layer holds GROUNDS only -- the tile's, at its place, for the whole flight; the
   coin's, at the pointer; and a halo behind the ¶ block in reach -- all the PICKED pill's
   ground (ink in light, the surface in dark), opaque and one colour, so the filter melts
   them together. It is stacked over the stage's text and under the palette (App.css): the
   palette goes groundless for the flight so its tiles' letters stand on the goo, and the
   block in reach is lifted over the goo with its words in the pill's letter colour -- white
   on black in light, the "you will land here" the bridge draws.
   The LETTERS layer is above everything, unfiltered: the coin's face, a disc of the same
   ground under the face's "Rag". Anything inside the goo is blurred and thresholded, so text
   there would melt. While the neck holds, the "Rag" is stretched along the pull -- from the
   tile's centre to the coin -- by rotate, scaleX, rotate back, so the letters widen along the
   drag whatever its direction; once it breaks the scale returns to 1 and App.css eases
   them back. */
function FaceCoin({ coin }) {
  const { face, x, y, home, target, phase, broke, scale, squeeze, reduced } = coin
  const at = { transform: `translate(${x}px, ${y}px)` }
  const pull = !reduced && !broke && phase === 'drag' ? Math.min(1, neckLength(home, x, y) / COIN_NECK) : 0
  const angle = Math.atan2(y - (home.top + home.height / 2), x - (home.left + home.width / 2))
  // The same three functions at rest (scaleX 1), so the ease back is the stretch alone and
  // not the rotation unwinding with it.
  const stretch = reduced ? undefined : { transform: `rotate(${angle}rad) scaleX(${1 + COIN_PULL * pull}) rotate(${-angle}rad)`, transition: pull ? 'none' : undefined }
  return createPortal(
    <>
      <div className={`face-coin-goo${reduced ? ' face-coin-goo--still' : ''}`} aria-hidden="true">
        {!reduced && <div className="face-coin-ground" style={{ left: home.left, top: home.top, width: home.width, height: home.height, borderRadius: home.radius }} />}
        {target?.halo && <div className="face-coin-ground face-coin-halo" style={{ ...target.halo, ...target.stage }} />}
        <div className="face-coin-at" style={at}><div className="face-coin-ground face-coin-disc" style={{ scale: scale * squeeze, ...target?.stage }} /></div>
      </div>
      <div className="face-coin-top" aria-hidden="true">
        <div className="face-coin-at" style={at}>
          <div className="face-coin-face" style={{ scale, '--coin-squeeze': squeeze, fontFamily: `"${face.fontFace.family}"`, ...target?.stage }}>
            <span className="face-coin-rag" style={stretch}>Rag</span>
          </div>
        </div>
      </div>
    </>,
    document.body,
  )
}

/* FaceTray: the palette on a phone (FACES.md, "Phones: a drawer, not a floating palette").
   A tray of the faces the link ships with, plus the same + the palette has. At ≤768px the
   stage is short and a floating palette sat on its text, so the tiles go in a tray on the
   stage's right edge, collapsed to a 5px sliver that says something is there. Hung off the
   palette's own anchor, so it sits where the palette did: bottom right of the visible stage.
   Open: a column of 51px tiles (17 units), "Rag" at the title role over the family name.
   Four collapsed looks to compare, ?tray=a|b|c|d (default d):
     A  the first 5px of each tile -- its ground and the clipped leading edge of its "Rag"
        (the letters ride 11px further left while collapsed, so an R's stem is inside the 5)
     B  a quiet-ink rail the stack's height, a page-colour dot per face, the active one full ink
     C  the tiles' grounds only, active ink, the rest faint; once per load it nudges out
     D  a side sheet: the stage's full height, 200 wide, scrimmed stage when open; shut, a 5px
        surface band whose tiles show a slice through the MIDDLE of each "Rag"'s R (measured
        per tile, below) and of the "+"'s upright
   No coin and no hold on a phone: a tap is enough.

   THE GESTURE'S PROMISE (GESTURES.md has the rail's; this is the first page-level one):
   - Opens: a drag that starts on the sliver or within 24px of the right edge beside it
     (the 5px sliver and 19px of grab zone, App.css) and goes left. The tray follows the finger; let go past a third
     of its travel and it snaps open, short of that it goes back. A tap on the sliver opens it.
   - Closes: the same drag the other way (let go past a third and it shuts), a tap on the
     stage outside it (a transparent scrim catches that tap, and only that), or a face picked.
   - Cancels: a gesture that is clearly vertical belongs to the stage's scroll (touch-action
     pan-y; the browser's pointercancel ends the drag and the tray snaps to the nearer end).
     Under 3px of movement is a tap, never a drag.
   - A tap on a face picks it (onPick, the scope rule) and the tray closes TRAY_TAP_MS later;
     a second tap inside that window is the double (onPickAll), as on desktop. The + opens
     the file picker, on the native click so iOS counts it as the user's.
   - No pointer capture is asked for (GESTURES.md §0); moves are read off the window. */
const PHONE_QUERY = '(max-width: 768px)'
// The vertical theme stack's gate (wm-primitives GESTURES.md §13): the phone layout, or any
// touch-first screen. Wider than PHONE_QUERY on purpose -- a coarse tablet gets the stack too.
const STACK_QUERY = '(max-width: 768px), (pointer: coarse)'
function useMedia(query) {
  const [on, setOn] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const f = () => setOn(mq.matches)
    f(); mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [query])
  return on
}
/* ThemeStack: the phone's theme switch -- the three marks and the zoom's mark top to bottom,
   fixed top right over the stage, no bar (wm-primitives .wm-theme-stack--vertical, G76-G81).
   It replaces the row #theme-toggle took on a phone, so the stage runs up to the tab strip.
   - rest: under the tab strip, and under the chip row in the modes that have one (data-below:
     the script rests it 6px under the lowest match), so it sits on the stage's top-right
     corner and never on a tab or a chip.
   - scroll: only the stage's (data-scroller); the Typography rail scrolling does not stow it.
   - zoom: CSS zoom on .stage-zoom, the one box round every mode's specimen, which pans
     sideways inside the stage (App.css). Its own key, so another app's zoom on the same
     origin is not this one's.
     Under 100% the box is centred: the zoom's `wm-zoom` event writes --stage-z and
     data-shrunk on it, read by App.css (the control owns its inline zoom/width/margins).
   - the faces sheet hides it (data-hidden, FaceTray) while it covers the corner.
   - the marks over what is under them: `tone` (default) senses the surface under the marks
     and flips the whole stack to the other theme's look over a surface of the other tone
     (watchStackTone). Two looks kept behind ?marks= for comparison: `halo`, a page-coloured
     blurred disc behind each mark; `blend`, mix-blend-mode: difference (Mark: it flickers
     over text as it scrolls, and loses the HDR).
   Both scripts are idempotent and destroy cleanly, so StrictMode's double mount is fine. */
const MARKS_LOOK = (v => v === 'blend' || v === 'halo' ? v : 'tone')(new URLSearchParams(window.location.search).get('marks'))

/* watchStackTone: data-tone="light" | "dark" on the stack, from the SURFACE under its marks,
   never from the theme. App.css gives the stack the light palette under light and the dark
   one under dark, so over the white cal.com hero in dark the marks are ink and the active
   one a full-ink mark; off the card, the dark look and its HDR swatch come back.
   - the surface: for each mark's centre at its REST position (the stack's translate taken
     out, so a stowed stack is sensed where it will come back), elementsFromPoint, top first;
     the first element that paints a ground -- a background-color at alpha >= .5, an <img>, a
     background-image url -- is the surface. Text paints no ground, so black display type on
     the page is the page; the faces sheet's anchor and edge strip are skipped.
   - luminance: WCAG relative luminance; a colour goes through a 1x1 canvas so oklch() and
     color-mix() read as sRGB. An image is averaged once over 8x8 (cached), when it can be read.
   - the vote: light at >= .5. Three of the four marks must agree to switch (two-two keeps the
     tone), and never more than once per 120ms, so a boundary under the stack cannot flap.
   - when: the stage's scroll, a resize, the zoom, the theme, the stage's specimen changing
     (mode), an image loading -- rAF-throttled, one sense a frame at most. */
function watchStackTone(stack) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 8
  const cx = cv.getContext('2d', { willReadFrequently: true })
  const lin = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  const lumOf = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  const colour = s => {
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = s; cx.fillRect(0, 0, 1, 1)
    const d = cx.getImageData(0, 0, 1, 1).data
    return { l: lumOf(d[0], d[1], d[2]), a: d[3] / 255 }
  }
  const imgs = new Map()   // src -> luminance | null (unreadable / transparent)
  const imageLum = img => {
    if (imgs.has(img.currentSrc || img.src)) return imgs.get(img.currentSrc || img.src)
    if (!img.complete || !img.naturalWidth) return undefined
    let l = null
    try {
      cx.clearRect(0, 0, 8, 8); cx.drawImage(img, 0, 0, 8, 8)
      const d = cx.getImageData(0, 0, 8, 8).data
      let s = 0, w = 0
      for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] / 255; s += lumOf(d[i], d[i + 1], d[i + 2]) * a; w += a }
      l = w / 64 >= 0.5 ? s / w : null
    } catch { l = null }   // cross-origin: unreadable
    imgs.set(img.currentSrc || img.src, l)
    return l
  }
  const bgImgs = new Map()   // url -> HTMLImageElement, loaded once for a background-image
  const surfaceLum = el => {
    if (el.tagName === 'IMG') { const l = imageLum(el); if (l != null) return l }
    const cs = getComputedStyle(el)
    const u = cs.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/)
    if (u) {
      let im = bgImgs.get(u[1])
      if (!im) { im = new Image(); im.onload = schedule; im.src = u[1]; bgImgs.set(u[1], im) }
      const l = imageLum(im); if (l != null) return l
    }
    const c = colour(cs.backgroundColor)
    return c.a >= 0.5 ? c.l : null
  }
  const lumAt = (x, y) => {
    for (const el of document.elementsFromPoint(x, y)) {
      if (stack.contains(el) || el.closest('.face-palette-anchor')) continue
      const l = surfaceLum(el)
      if (l != null) return l
    }
    return colour(getComputedStyle(document.body).backgroundColor).l
  }
  let tone = null, last = 0, raf = 0, later = 0
  const sense = () => {
    raf = 0
    const S = stack.getBoundingClientRect()
    const dx = S.left - stack.offsetLeft, dy = S.top - stack.offsetTop   // the translate, taken out
    const marks = stack.querySelectorAll('.wm-theme .wm-icon-btn, .wm-zoom-toggle')
    let light = 0, n = 0
    marks.forEach(m => {
      const r = m.getBoundingClientRect()
      if (!r.width) return
      n++
      if (lumAt(r.left + r.width / 2 - dx, r.top + r.height / 2 - dy) >= 0.5) light++
    })
    if (!n) return
    const want = tone == null ? (light * 2 > n ? 'light' : 'dark')
      : light >= Math.min(3, n) ? 'light' : n - light >= Math.min(3, n) ? 'dark' : tone
    if (want === tone) return
    const wait = 120 - (performance.now() - last)
    if (tone != null && wait > 0) { clearTimeout(later); later = setTimeout(schedule, wait); return }
    tone = want; last = performance.now()
    stack.dataset.tone = tone
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(sense) }
  const scroller = document.querySelector('main.preview-area')
  const stage = document.querySelector('.stage-zoom')
  const mo = new MutationObserver(schedule)
  if (stage) mo.observe(stage, { childList: true })
  scroller?.addEventListener('scroll', schedule, { passive: true })
  scroller?.addEventListener('load', schedule, true)   // an image in the stage arriving
  window.addEventListener('resize', schedule)
  document.documentElement.addEventListener('wm-theme', schedule)
  stack.addEventListener('wm-zoom', schedule)
  schedule()
  return () => {
    cancelAnimationFrame(raf); clearTimeout(later); mo.disconnect()
    scroller?.removeEventListener('scroll', schedule); scroller?.removeEventListener('load', schedule, true)
    window.removeEventListener('resize', schedule)
    document.documentElement.removeEventListener('wm-theme', schedule)
    stack.removeEventListener('wm-zoom', schedule)
    delete stack.dataset.tone
  }
}

function ThemeStack() {
  const stackRef = useRef(null)
  const zoomRef = useRef(null)
  useEffect(() => {
    const target = document.querySelector('.stage-zoom')
    const onZoom = e => {
      if (!target) return
      const z = Number(e.detail) / 100
      target.style.setProperty('--stage-z', String(z))
      target.toggleAttribute('data-shrunk', z < 1)
    }
    // before mount: the control restores the stored zoom as it mounts, and says so
    zoomRef.current.addEventListener('wm-zoom', onZoom)
    const zoom = window.wmZoom?.mount(zoomRef.current)
    const stack = window.wmThemeStack?.mount(stackRef.current)
    const unTone = MARKS_LOOK === 'tone' ? watchStackTone(stackRef.current) : null
    const el = zoomRef.current
    return () => {
      unTone?.()
      stack?.destroy(); zoom?.destroy(); el.removeEventListener('wm-zoom', onZoom)
      target?.style.removeProperty('--stage-z'); target?.removeAttribute('data-shrunk')
    }
  }, [])
  return (
    <div
      ref={stackRef}
      id="theme-stack"
      className={`wm-theme-stack wm-theme-stack--vertical marks-${MARKS_LOOK}`}
      data-hide="scroll swipe"
      data-scroller="main.preview-area"
      data-below=".mobile-tabs, .mobile-sub-bar"
    >
      <ThemeSwitch look="marks" />
      <div
        ref={zoomRef}
        className="wm-zoom wm-zoom--down"
        data-collapse=""
        data-capture=""
        data-target=".stage-zoom"
        data-key="font-proofer-zoom"
      />
    </div>
  )
}
const TRAY_TEASE = (v => v === 'a' || v === 'b' || v === 'c' ? v : 'd')(new URLSearchParams(window.location.search).get('tray'))
const TRAY_W = TRAY_TEASE === 'd' ? 200 : 160   // --tray-w in App.css: the open tray, padding included
const TRAY_PEEK = TRAY_TEASE === 'd' ? 10 : 5   // --tray-peek: what shows when it is shut
const TRAY_TILE = 51        // a tile: 17 units, the display line, over the 44px touch floor
const TRAY_GAP = 6          // between tiles, two units
const TRAY_TAP_MS = 300     // a second tap inside this is the double; the tray closes after it
const TRAY_NUDGE_AFTER = 600, TRAY_NUDGE_HOLD = 500
let trayNudged = false      // C's nudge, once per page load
function FaceTray({ faces, activeFaceId, assignedId, onPick, onPickAll, onAdd }) {
  const [open, setOpen] = useState(false)
  const [dragP, setDragP] = useState(null)    // the open fraction while a finger is down
  const [nudge, setNudge] = useState(false)
  const downRef = useRef(null)                // { open, face } at the press
  const tapRef = useRef(null)                 // { id, timer } after a face tap
  const tappedRef = useRef(false)             // the last gesture was a tap: its click may act
  const trayRef = useRef(null)
  useEffect(() => () => clearTimeout(tapRef.current?.timer), [])
  // D: each tile's letters are shifted so the 10px band cuts the R's middle: the R's advance centre, read
  // off the laid-out text (a Range over its first character, so the Ra kern is kept), minus
  // the band's own middle. Re-read whenever a "Rag" changes size -- the face loading in, a
  // size override -- since that is when the R moves.
  useLayoutEffect(() => {
    const tray = trayRef.current
    if (TRAY_TEASE !== 'd' || !tray) return
    const measure = () => {
      for (const tile of tray.querySelectorAll('.face-tray-tile')) {
        const pad = parseFloat(getComputedStyle(tile).paddingLeft)
        const rag = tile.querySelector('.face-tray-rag')
        const mark = rag ?? tile.querySelector('.wm-icon')   // the "+" is cut through its upright
        const left = mark.getBoundingClientRect().left
        let mid = mark.getBoundingClientRect().width / 2
        if (rag) {
          const r = document.createRange()
          r.setStart(rag.firstChild, 0); r.setEnd(rag.firstChild, 1)
          const b = r.getBoundingClientRect()
          mid = b.left + b.width / 2 - left
        }
        tile.style.setProperty('--rag-shift', `${(TRAY_PEEK / 2 - pad - mid).toFixed(2)}px`)
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    for (const el of tray.querySelectorAll('.face-tray-rag')) ro.observe(el)
    return () => ro.disconnect()
  }, [faces])
  useEffect(() => {
    if (TRAY_TEASE !== 'c' || trayNudged || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Latched when it fires, not when it is scheduled: StrictMode's mount-unmount-mount would spend it.
    let t = setTimeout(() => { trayNudged = true; setNudge(true); t = setTimeout(() => setNudge(false), TRAY_NUDGE_HOLD) }, TRAY_NUDGE_AFTER)
    return () => clearTimeout(t)
  }, [])

  // The theme stack (top right) is under the open sheet's corner: the host's hide (G81) while
  // the sheet is open or being dragged out, cleared on close. Never touches data-stowed.
  const covering = open || (dragP ?? 0) > 0
  useEffect(() => {
    const stack = document.getElementById('theme-stack')
    if (!stack) return
    stack.toggleAttribute('data-hidden', covering)
    return () => stack.removeAttribute('data-hidden')
  }, [covering])
  const close = () => { clearTimeout(tapRef.current?.timer); tapRef.current = null; setOpen(false) }
  const tapFace = (face) => {
    const prev = tapRef.current
    clearTimeout(prev?.timer)
    if (prev?.id === face.id) { tapRef.current = null; onPickAll(face); setOpen(false); return }
    onPick(face)
    tapRef.current = { id: face.id, timer: setTimeout(() => { tapRef.current = null; setOpen(false) }, TRAY_TAP_MS) }
  }
  const travel = TRAY_W - TRAY_PEEK
  // The finger's x travel as the open fraction; let go and it snaps past a quarter (a third
  // for a/b/c), or on a FLICK (D): leftward faster than 0.3px/ms opens whatever the distance,
  // rightward closes. Velocity is read off the last 100ms of samples, not use-gesture's, and
  // a pointercancel (use-gesture ends the drag on it as on pointerup) is a release at the
  // last real position -- its own coordinates are not the finger's.
  const samplesRef = useRef([])
  const follow = (mx, active, event) => {
    const now = performance.now(), s = samplesRef.current
    if (active) { s.push({ mx, t: now }); while (s.length > 2 && now - s[1].t > 100) s.shift() }
    else if (event?.type === 'pointercancel' && s.length) mx = s[s.length - 1].mx
    const p = Math.min(1, Math.max(0, (open ? 1 : 0) - mx / travel))
    if (active) { setDragP(p); return }
    setDragP(null)
    const v = s.length > 1 ? (s[s.length - 1].mx - s[0].mx) / Math.max(1, s[s.length - 1].t - s[0].t) : 0
    samplesRef.current = []
    const cut = TRAY_TEASE === 'd' ? 1 / 4 : 1 / 3
    if (TRAY_TEASE === 'd' && Math.abs(v) > 0.3) { setOpen(v < 0); return }
    setOpen(open ? p > 1 - cut : p > cut)
  }
  // The press is the first sample (movement 0, timed back from elapsedTime): a fast flick's
  // few moves can arrive coalesced into one event, and one sample has no speed.
  const startSamples = (elapsedTime) => [{ mx: 0, t: performance.now() - elapsedTime }]
  const bind = useDrag(({ first, tap, active, elapsedTime, movement: [mx], event }) => {
    if (first) { tappedRef.current = false; samplesRef.current = startSamples(elapsedTime) }
    if (tap) {
      tappedRef.current = true
      const { open: was, face } = downRef.current ?? {}
      if (!was) setOpen(true)
      else if (face) tapFace(face)
      return
    }
    follow(mx, active, event)
  }, { axis: 'x', filterTaps: true, pointer: { capture: false } })
  // D's edge strip (.face-tray-edge in App.css): the stage's right 34px, full height, shut
  // only, and EVERY touch that starts in it is the sheet's (touch-action: none, touchmove
  // prevented). With pan-y there, a real finger's few px of dy started WebKit's scroll, which
  // sent pointercancel, which ended the drag at a peek and it snapped back (Mark's iPhone,
  // 2026-11-08). So the strip scrolls nothing. A drag past 8px on the x axis moves the sheet;
  // a tap (under 8px, lifted inside 300ms) OPENS it, as the band does -- the strip no longer
  // hands taps through to the preview under it.
  const edgeRef = useRef(null)
  const scrimDownRef = useRef(false)
  const bindEdge = useDrag(({ first, tap, active, elapsedTime, movement: [mx], event }) => {
    if (first) { tappedRef.current = false; samplesRef.current = startSamples(elapsedTime) }
    if (tap) { if (elapsedTime < TRAY_TAP_MS) setOpen(true); return }
    follow(mx, active, event)
  }, { axis: 'x', threshold: 8, filterTaps: true, tapsThreshold: 8, pointer: { capture: false } })
  useEffect(() => {
    const el = edgeRef.current
    if (!el) return
    const stop = e => e.preventDefault()
    el.addEventListener('touchmove', stop, { passive: false })
    return () => el.removeEventListener('touchmove', stop)
  }, [open])

  const p = dragP ?? (open ? 1 : 0)
  const drag = bind()
  return (
    <>
      {TRAY_TEASE === 'd'
        // Closes only on a click whose press began on it: WebKit (and iOS's tap adjustment)
        // can land the click of the tap that OPENED the sheet a few px off the 10px band,
        // on this scrim that has just come live, and it shut again at once.
        ? <div className={`face-tray-scrim face-tray-scrim--d${open ? ' open' : ''}${dragP !== null ? ' face-tray-scrim--dragging' : ''}`} style={{ '--tray-p': p }} aria-hidden="true"
            onPointerDown={() => { scrimDownRef.current = true }}
            onClick={() => { if (scrimDownRef.current) close(); scrimDownRef.current = false }} />
        : open && <div className="face-tray-scrim" aria-hidden="true" onClick={close} />}
      {TRAY_TEASE === 'd' && !open && <div ref={edgeRef} className="face-tray-edge" aria-hidden="true" {...bindEdge()} />}
      <div
        ref={trayRef}
        className={`face-tray face-tray--${TRAY_TEASE}${open ? ' open' : ''}${dragP !== null ? ' face-tray--dragging' : ''}${nudge && !open ? ' face-tray--nudge' : ''}`}
        style={{ '--tray-p': p }}
        role="toolbar"
        aria-label="Faces"
        {...drag}
        onPointerDown={e => {
          downRef.current = { open, face: faces.find(f => f.id === e.target.closest('[data-face-id]')?.dataset.faceId) }
          drag.onPointerDown(e)
        }}
      >
        {TRAY_TEASE === 'b' && (
          <div className="face-tray-rail" aria-hidden="true">
            {faces.map((face, i) => (
              <span key={face.id} className={`face-tray-mark${face.id === activeFaceId ? ' active' : ''}`} style={{ top: TRAY_GAP / 2 + i * (TRAY_TILE + TRAY_GAP) + TRAY_TILE / 2 }} />
            ))}
          </div>
        )}
        {faces.map(face => (
          <button
            key={face.id}
            data-face-id={face.id}
            className={`face-tile face-tray-tile${face.id === activeFaceId ? ' active' : ''}${face.id === assignedId ? ' assigned' : ''}`}
            aria-pressed={face.id === activeFaceId}
            tabIndex={open ? 0 : -1}
            // Touch picks in the gesture above; this is the keyboard's (a click with no detail).
            onClick={e => { if (e.detail === 0) { onPick(face); close() } }}
          >
            {TRAY_TEASE === 'c' && <span className="face-tray-veil" aria-hidden="true" />}
            <span className="face-tile-rag face-tray-rag" data-nosnap style={{ fontFamily: `"${face.fontFace.family}"` }}>Rag</span>
            <span className="face-tile-name">
              {face.familyLabel}
              {(face.italicFontFace || face.axes.some(a => a.tag === 'ital')) && <Icon name="format_italic" size={12} />}
            </span>
          </button>
        ))}
        <button
          className="face-tile face-tile--add face-tray-tile wm-icon-btn"
          title="Add fonts to the set"
          tabIndex={open ? 0 : -1}
          onClick={e => { if (e.detail === 0 || (tappedRef.current && downRef.current?.open)) { close(); onAdd() } }}
        >
          {TRAY_TEASE === 'c' && <span className="face-tray-veil" aria-hidden="true" />}
          <Icon name="add" size={24} />
        </button>
      </div>
    </>
  )
}

// ── Main App ─────────────────────────────────────────────────────────────────
export default function App() {
  const { clientSlug, fontSlug } = parseRoute()
  const clientLabel = clientSlug ? toDisplayName(clientSlug) : null
  const isCalcom = clientSlug?.toLowerCase() === 'calcom'
  const isVercel = clientSlug?.toLowerCase() === 'vercel'
  const isHarvey = clientSlug?.toLowerCase() === 'harvey'
  // The route's own entry: the faces it ships besides its font, its palette look per
  // preview, the levels it opens with (routes.config.js).
  const routeEntry = ROUTES.find(r => r.clientSlug === clientSlug?.toLowerCase() && r.fontSlug === fontSlug?.toLowerCase())

  // Font loading
  const [fontName, setFontName] = useState(null)
  const [fontVersion, setFontVersion] = useState(null)
  const [fontFace, setFontFace] = useState(null)
  const [italicFontFace, setItalicFontFace] = useState(null)
  const [isItalic, setIsItalic] = useState(false)
  // ss04/ss05 were the ShopBop (SB Romie) stylistic-set toggles. There is no
  // app-wide UI for stylistic sets or character variants, so nothing exposes
  // these; they stay false and featureStr resolves to no features.
  const [ss04] = useState(false)
  const [ss05] = useState(false)
  // Static-family weight picker (null → default weight for the family)
  const [activeStyleKey, setActiveStyleKey] = useState(null)
  const [variationAxes, setVariationAxes] = useState([]) // [{tag, name, min, max, defaultVal}]
  const [axisValues, setAxisValues] = useState({})
  const [namedInstances, setNamedInstances] = useState([]) // [{name, coordinates: {tag: value}}]
  const [supportedRanges, setSupportedRanges] = useState(null) // [[start,end],...] cmap codepoint ranges, or null = show all
  const [glyphMatchUnavailable, setGlyphMatchUnavailable] = useState(false) // true when a compressed (woff/woff2) upload blocks glyph matching
  const [isDragging, setIsDragging] = useState(false)
  const [dragAdd, setDragAdd] = useState(false)   // ⌥ is down during the drag
  const [ttcFonts, setTtcFonts] = useState([])
  const [ttcIndex, setTtcIndex] = useState(0)
  // The set of faces (see buildFace) and which one is live. The single-font state above
  // and below -- fontFace, variationAxes, familyStyles and the rest -- is the ACTIVE face's
  // projection, written by activateFace; every reader of it stays as it was.
  const [faces, setFaces] = useState([])
  const [activeFaceId, setActiveFaceId] = useState(null)
  const facesRef = useRef([])   // the same set, for the drop handler's append-or-replace
  const activeFaceIdRef = useRef(null)   // written by activateFace; the history's snapshots read it
  const faceHistoryRef = useRef({ undo: [], redo: [] })
  const lastPickRef = useRef(null)   // { face, entry } the last tile click pushed (pickAll folds into it)
  const routeFaceRef = useRef(null)   // the route's own face, which a face leaving the set hands back to
  const declaredFacesRef = useRef([])   // [{ key, face, previews }]: the route's declared faces, for the session
  const fontObjectUrl = useRef(null)   // the active TTC member's URL, which selectTTCFont swaps and revokes
  const ttcBufferRef = useRef(null)
  const ttcOffsetsRef = useRef([])
  const fontFamilyRef = useRef('')

  // View mode
  const [fit, setFit] = useState(FIT_DEFAULTS)   // paragraph line fitting (flattersatz.js)
  // Justify is an ALIGNMENT; Swiss Rag is a rag treatment that rides on any of the
  // other three. Only one fitting mode can be live, so it is derived, never stored.
  const [mode, setMode] = useState(() => resolveInitialMode(isCalcom, isVercel, isHarvey)) // 'big' | 'paragraph' | 'glyphs' | 'scale' | 'calcom' | 'coss' | 'vercelNew' | 'vercelDocs' | 'vercelMarket' | 'harvey'
  // THE ACTIVE TAB STAYS IN VIEW. The phone's tab strip scrolls sideways (seven tabs on a
  // 377px screen), and the mode a route opens in can sit past its right edge: on the Duo's
  // closed screen Paragraph was a 2px underline stub. Centred, so a neighbour shows on each
  // side and the strip reads as scrollable both ways; block: nearest so the page (overflow
  // hidden) never jumps. After the fonts, or the strip is measured in the fallback face and
  // lands somewhere else once 'Face' arrives.
  useEffect(() => {
    let live = true
    document.fonts.ready.then(() => {
      if (!live) return
      document.querySelector('.mobile-tabs .mobile-tab.active')
        ?.scrollIntoView({ block: 'nearest', inline: 'center' })
    })
    return () => { live = false }
  }, [mode])
  const setModeRef = useRef(mode)   // the mode the set was last made for (declared faces' availability)

  // UI tab: the board fills the whole preview area, so it can pan its top row up under
  // #theme-toggle (fixed, top-right — the only thing that floats over .preview-area here).
  // Measured rather than guessed since the toggle's own size isn't this component's to
  // assume; UiKitBoard uses it to rest row 0 clear of the toggle on load, same as before
  // there was any full-height board to worry about overlapping it.
  const [uiTopInset, setUiTopInset] = useState(0)
  // The phone's theme stack replaces #theme-toggle (ThemeStack). It floats over the board,
  // as it floats over every mode, and hides on a scroll, so the board's row 0 rests at 0.
  const themeStack = useMedia(STACK_QUERY)
  useLayoutEffect(() => {
    if (mode !== 'ui') return
    const el = document.getElementById('theme-toggle')
    if (!el) { setUiTopInset(0); return }
    const measure = () => setUiTopInset(el.getBoundingClientRect().bottom + 16)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [mode, themeStack])

  // Cal.com preview state
  // A/B screenshot mode. Derived from the hash alone; re-evaluated on hashchange. The hash
  // sets the face itself (applyAbVariant): A is the Inter face, B the route's font.
  const [abVariant, setAbVariant] = useState(() => isCalcom ? abVariantFromHash(window.location.hash) : null)
  useEffect(() => {
    if (!isCalcom) return
    const onHash = () => {
      const v = abVariantFromHash(window.location.hash)
      setAbVariant(v)
      if (v) setMode('calcom')
      applyAbVariant(v)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [isCalcom])
  // Chrome hiding is scoped off the document root; the variant styles off the preview root.
  useEffect(() => {
    if (abVariant) document.documentElement.dataset.abtest = abVariant
    else delete document.documentElement.dataset.abtest
  }, [abVariant])
  const [calcomRoles, setCalcomRoles] = useState(DEFAULT_CALCOM_ROLES)
  const [activeCalcomRole, setActiveCalcomRole] = useState(null)

  // Coss (booking events) preview state
  const [cossRoles, setCossRoles] = useState(DEFAULT_COSS_ROLES)
  const [activeCossRole, setActiveCossRole] = useState(null)
  const [vercelRoles, setVercelRoles] = useState(DEFAULT_VERCEL_ROLES)
  const [activeVercelRole, setActiveVercelRole] = useState(null)
  const [harveyRoles, setHarveyRoles] = useState(DEFAULT_HARVEY_ROLES)
  const [activeHarveyRole, setActiveHarveyRole] = useState(null)
  const [harveyScenario, setHarveyScenario] = useState(1)   // 1 long, 2 thinking, 3 suggestions
  // The opened lock: { Preview, ... } for the page session, in memory only (a reload locks again).
  const [harveyLock, setHarveyLock] = useState(null)
  const harveyBinRef = useRef(null)   // the fetched .bin, so a retry does not fetch again

  // Text content
  const [bigText, setBigText] = useState(SAMPLE_BIG)
  const [blocks, setBlocks] = useState([])   // filled by the specimen load below
  // Which work is on screen and how much of it has been fetched. Null for the short
  // presets, which are just arrays. Edits to loaded blocks live in `blocks` and nowhere
  // else, so leaving the preset and coming back re-fetches clean text — a reader's
  // italics are real while they are there and gone when they return, on purpose.
  const [spec, setSpec] = useState(null)

  const withIds = (bs, offset = 0) => bs.map((b, i) => ({ ...b, id: String(Date.now() + offset + i) }))

  const PRESET_NAMES = Object.keys(TEXT_PRESETS)
  const nextPreset = () => PRESET_NAMES[(PRESET_NAMES.indexOf(activeTextPreset) + 1) % PRESET_NAMES.length]

  const selectPreset = (k) => {
    setActiveTextPreset(k)
    Object.values(blockRefs.current).forEach(el => { if (el) el.textContent = '' })
    // Back to the top: after a few "read more"s you are thousands of words down, and a
    // new work that starts where the last one left off reads as the same page.
    previewAreaRef.current?.scrollTo({ top: 0 })
    const slug = TEXT_PRESETS[k].specimen
    setSpec({ slug, loaded: 1 })
    setBlocks([])
    loadSpecimen(slug, 0).then(bs => setBlocks(withIds(bs)))
  }

  // The opening preset arrives the same way as every other one.
  useEffect(() => { selectPreset(activeTextPreset) }, [])

  const readMore = () => {
    if (!spec || spec.loaded >= specimenChunks(spec.slug)) return
    const next = spec.loaded
    setSpec(s => ({ ...s, loaded: s.loaded + 1 }))
    loadSpecimen(spec.slug, next).then(bs => setBlocks(prev => [...prev, ...withIds(bs, prev.length)]))
  }
  const [activeTextPreset, setActiveTextPreset] = useState('Sample')

  const [paraStyles, setParaStyles] = useState(DEFAULT_PARA_STYLES)

  // Paragraph styles panel
  const [paraStylesPanelOpen, setParaStylesPanelOpen] = useState(false)
  const [activeParaStyle, setActiveParaStyle] = useState(null)

  // Cal.com roles panel
  const [calcomPanelOpen, setCalcomPanelOpen] = useState(false)
  // Coss roles panel
  const [cossPanelOpen, setCossPanelOpen] = useState(false)
  const [vercelPanelOpen, setVercelPanelOpen] = useState(false)
  const [harveyPanelOpen, setHarveyPanelOpen] = useState(false)

  // Mobile sidebar collapse
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(true)
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true)

  // Measure, in PX — the column is a real width and stays put when the type grows, which
  // is the whole proof: you raise the size and watch the measure tighten. An em column
  // does the opposite (it grows with the type, so characters-per-line never moves and
  // the dial has nothing to show) and at large sizes it goes inert entirely — at 57px,
  // every measure past ~16em is wider than the pane and draws the same column.
  // This is the escape bar's job, unchanged, with a dial instead of a drag.
  const [measure, setMeasure] = useState(620)

  // How wide the pane can actually go, so the dial cannot ask for a column that will not
  // fit. 120px is a real floor: narrower than that and no face sets a line.
  const [measureMax, setMeasureMax] = useState(900)
  useEffect(() => {
    const el = previewAreaRef.current
    if (!el) return
    const read = () => {
      const w = el.clientWidth
      if (w > 0) setMeasureMax(Math.max(240, Math.round(w - 96)))
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
    // Re-run when the pane appears: on the first mount the ref is still null (or the
    // element is 0-wide), and an effect that only runs then observes nothing at all —
    // which pinned the dial's maximum to its own floor.
  }, [fontFace, mode])

  // Typography controls
  const [fontSize, setFontSize] = useState(200)
  // Big Word on a phone is sized to the stage, not to `fontSize`: bigFit is the largest
  // whole px at which the text fits the stage's width and visible height (the fit effect
  // under previewStyle). It is only the DEFAULT -- a drag on the size slider sets bigManual
  // and `fontSize` rules until ↺ or the next edit of the text. Desktop never fits.
  const phone = useMedia(PHONE_QUERY)
  const [bigFit, setBigFit] = useState(null)
  const [bigManual, setBigManual] = useState(false)
  const phoneBig = phone && mode === 'big'
  const fitsBig = phoneBig && !bigManual
  const bigSize = fitsBig && bigFit ? bigFit : fontSize
  const [letterSpacing, setLetterSpacing] = useState(0)
  const [lineHeight, setLineHeight] = useState(1.1)

  // Alignment
  const [textAlign, setTextAlign] = useState('left')
  // Fitting is per BLOCK, from its style: alignment, the rag and hyphenation are the
  // style's own. Only the H&J bands come from `fit`, which is one set per typeface.
  // There is no document-wide fitting mode any more — paragraph mode is the only mode
  // that fits anything, and every block in it answers for itself.
  // Defaults FIRST: a renamed budget (or a session held open across a rename) would
  // otherwise leave the key undefined and take the whole app down on .toFixed.
  const fitOptsFor = (type) =>
    fitOptionsFor(paraStyles[type] ?? paraStyles.p, { ...FIT_DEFAULTS, ...fit })

  // Glyph set selection
  const [activeGlyphSet, setActiveGlyphSet] = useState('All')
  // Per-style GSUB stylistic-set tags + whether the italic has the PUA glyphs
  const [glyphFeatures, setGlyphFeatures] = useState({ roman: [], italic: [] })

  // Parsed PS family name for scale label default
  const [fontFamilyLabel, setFontFamilyLabel] = useState('')

  // Scale mode state
  const [scaleMaxXl, setScaleMaxXl] = useState(9)
  const [scalePairSizes, setScalePairSizes] = useState(new Set()) // active body pair sizes
  const [scaleLabelText, setScaleLabelText] = useState('')
  const [scalePairText, setScalePairText] = useState(SCALE_PAIR_TEXT)
  const [scaleAxisOverrides, setScaleAxisOverrides] = useState(() => ({ ...DEFAULT_SCALE_AXIS_OVERRIDES }))
  // A step's face, by step key: absent or null = the active face, the ¶ levels' rule. Not a
  // field of the overrides above, whose every key is read as an axis tag.
  const [scaleFaces, setScaleFaces] = useState({})
  const [activeScaleStep, setActiveScaleStep] = useState(null)
  const [scaleStepRangeEnd, setScaleStepRangeEnd] = useState(null)
  const [extraScaleSteps, setExtraScaleSteps] = useState(new Set())
  const [scaleMultiSelectMode, setScaleMultiSelectMode] = useState(false)
  const [scaleStepsPanelOpen, setScaleStepsPanelOpen] = useState(false)

  const dragCounterRef = useRef(0)
  const fileInputRef = useRef(null)
  const uploadAddRef = useRef(false)   // the click that opened the picker held ⌥
  const previewAreaRef = useRef(null)
  const bigEditorRef = useRef(null)
  const blockRefs = useRef({})
  // Which paragraph block is being edited. Focused → contentEditable owns the raw
  // markup text; blurred → we render *italic* / **bold** as styled spans.
  const [focusedBlockId, setFocusedBlockId] = useState(null)
  const stylesPanelBtnRef = useRef(null)
  const mobileStylesBtnRef = useRef(null)
  const stylesPanelPopoverRef = useRef(null)
  const calcomPanelBtnRef = useRef(null)
  const calcomPanelPopoverRef = useRef(null)
  const cossPanelBtnRef = useRef(null)
  const cossPanelPopoverRef = useRef(null)
  const vercelPanelBtnRef = useRef(null)
  const vercelPanelPopoverRef = useRef(null)
  const harveyPanelBtnRef = useRef(null)
  const harveyPanelPopoverRef = useRef(null)
  const scaleRowRefs = useRef({})
  const scalePairRefs = useRef({})
  const scalePanelBtnRef = useRef(null)
  const scalePanelPopoverRef = useRef(null)

  const bigGuardRef = useIosFocusGuardRef()
  const bigEditorCallback = useCallback(el => {
    bigEditorRef.current = el
    bigGuardRef(el)
    if (el && !el.textContent) el.textContent = SAMPLE_BIG
  }, [bigGuardRef])
  const scaleGuardRef = useIosFocusGuardRef()   // wraps every Scale row; they come and go

  // ── Sync URL hash with active mode ───────────────────────────────────────
  useEffect(() => {
    const hash = MODE_TO_HASH[mode]
    // Keep the abtest fragment: it rides after the mode and is not a mode. Keep the query
    // too (?palette=panel), or a reload would quietly drop the look it asked for.
    if (hash) window.history.replaceState(null, null, window.location.pathname + window.location.search + hash + abFragmentFromHash(window.location.hash))
  }, [mode])

  // ── Sync scale label text with parsed PS family name ─────────────────────
  useEffect(() => {
    setScaleLabelText(fontFamilyLabel)
    Object.values(scaleRowRefs.current).forEach(el => { if (el) el.textContent = fontFamilyLabel })
  }, [fontFamilyLabel])

  // ── Auto-fit font size to preview width ────────────────────────────────────
  const autoFitSize = useCallback((fontFamily) => {
    if (window.innerWidth > 768) return
    const area = previewAreaRef.current
    if (!area) return
    const availWidth = area.clientWidth - 128
    if (!availWidth) return
    const span = document.createElement('span')
    span.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font-family:"${fontFamily}";font-size:100px`
    span.textContent = 'gloves'
    document.body.appendChild(span)
    const w = span.offsetWidth
    document.body.removeChild(span)
    if (!w) return
    setFontSize(Math.min(400, Math.max(20, Math.floor(100 * availWidth / w))))
  }, [])

  // Static-family weight list: the active face's styles (empty for single/variable fonts).
  // Bundled static families and dropped ones are the same thing once they are a face.
  const activeFace = faces.find(f => f.id === activeFaceId)
  const familyStyles = activeFace?.styles ?? NO_STYLES
  const isFamily = familyStyles.length >= 2
  const currentStyleKey = isFamily ? (activeStyleKey ?? defaultStyleKey(familyStyles)) : null

  // Per-block weight support: every family weight is registered under its own font-family
  // (roman + italic) by buildFace, so different paragraph blocks can show different weights.
  // activateFace hands the active face's map over.
  const [weightFamilies, setWeightFamilies] = useState({}) // { weightKey: cssFamilyName }

  // Picking a weight re-points the global font at that style's own faces and header.
  useEffect(() => {
    if (!isFamily) return
    const st = familyStyles.find(s => s.key === currentStyleKey) ?? familyStyles[0]
    setFontFace(st.fontFace)
    setFontName(st.fontName)
    setFontVersion(st.version)
    setItalicFontFace(st.italicFontFace)
    if (!st.italicFontFace) setIsItalic(false)
  }, [familyStyles, currentStyleKey, isFamily])

  // ── Auto-load font from URL route ──────────────────────────────────────────
  useEffect(() => {
    if (!fontSlug) return

    const special = matchSpecial(fontSlug)
    let matched, italicMatch, routeStyles = []
    if (special?.file) {
      // A `url` on the entry wins: that face is imported directly (see calSansUrl) and
      // so is not in the src/fonts glob at all.
      matched = special.url ? { url: special.url, filename: special.file } : bundledFont(special.file)
      italicMatch = null
    } else {
      // Static family: every weight is a style of one face (a family has two or more).
      const styles = getFamilyStyles(fontSlug, routeEntry?.files)
      if (styles.length >= 2) routeStyles = styles
      matched = routeEntry?.files ? bundledFont(routeEntry.files[0]) : matchFont(fontSlug)
      italicMatch = routeEntry?.files ? null : matchItalicFont(fontSlug)
    }
    if (!matched && !routeStyles.length) return

    const loadRouteFont = async () => {
      // The route's font is built as a face like a dropped one, and replaces the set.
      // Families keep one face across weights: switching style re-points the font
      // (see the style effect above) instead of loading again.
      const group = routeStyles.length
        ? { family: fontSlug, styles: routeStyles.map(st => ({ key: st.key, label: st.label, weightClass: WEIGHT_CLASS_OF_WORD[st.key] ?? 400, roman: st.roman, italic: st.italic })) }
        : { family: null, styles: [{ key: 'regular', label: 'Regular', weightClass: 400, roman: matched, italic: italicMatch }] }
      const face = await buildFace(group, { baseName: special ? special.name : routeStyles.length ? fontSlug : undefined })
      // The faces the route ships besides its font (routes.config.js): Inter on calcom, which
      // cal.com sets its UI in. Built once for the session; each is in the set only in its
      // previews (the mode effect below). A woff2's name table is not readable here, so the
      // face is named from its key, as a bundled family is from its slug.
      const declared = []
      for (const d of routeEntry?.faces ?? []) {
        // `files` is a static family: its weights and their italics, one face (Harvey Serif
        // Text Beta). `label` names a face whose own name table is empty or unreadable.
        const famStyles = d.files ? getFamilyStyles(d.key, d.files) : []
        const roman = d.files ? null : bundledFont(d.file)
        if (!roman && famStyles.length < 1) { console.warn(`wordproof: ${d.file ?? d.files} is not in src/fonts; ${d.key} is left out`); continue }
        const built = await buildFace(famStyles.length
          ? { family: d.label ?? d.key, styles: famStyles.map(st => ({ key: st.key, label: st.label, weightClass: WEIGHT_CLASS_OF_WORD[st.key] ?? 400, roman: st.roman, italic: st.italic })) }
          : { family: null, styles: [{ key: 'regular', label: 'Regular', weightClass: 400, roman, italic: bundledFont(d.italic) }] },
          { baseName: d.label ?? toDisplayName(d.key) })
        declared.push({ key: d.key, previews: d.previews ?? null, face: built })
      }
      const set = [face, ...declared.filter(d => inPreview(d, setModeRef.current)).map(d => d.face)]
      replaceFaces(set)
      routeFaceRef.current = face
      declaredFacesRef.current = declared
      // The levels the link opens with, by key, when every key names one of the route's faces;
      // one whose face is out in this preview inherits, as it would on leaving it. Not an edit.
      const byKey = { [fontSlug]: face, ...Object.fromEntries(declared.map(d => [d.key, d.face])) }
      const levels = Object.entries(routeEntry?.levels ?? {})
      // The roles it opens with go the same way (Geist Mono on Vercel's Code role).
      const roles = Object.entries(routeEntry?.roles ?? {})
      const levelsOk = levels.length && levels.every(([, k]) => byKey[k])
      const rolesOk = roles.length && roles.every(([, k]) => byKey[k])
      if (levelsOk || rolesOk) {
        const ids = list => Object.fromEntries(list.filter(([, k]) => set.includes(byKey[k])).map(([key, k]) => [key, byKey[k].id]))
        setScopeFaces({
          ...(levelsOk && { levelFaces: ids(levels) }),
          ...(rolesOk && { [isHarvey ? 'harveyFaces' : 'vercelFaces']: ids(roles) }),
        })
      }
      activateFace(face)
      applyAbVariant(abVariantFromHash(window.location.hash))
    }
    loadRouteFont().catch(console.error)
  }, [fontSlug])


  // ── Font loading ───────────────────────────────────────────────────────────
  // Loading a font and showing it are two steps. buildFace (module level) makes the face
  // record and sets nothing; activateFace is the only thing that pushes one into the
  // single-font state, so that state IS the active face. `italicFile` of old is now a
  // style's italic: the Google Fonts pair, Family-VariableFont_….ttf beside
  // Family-Italic-VariableFont_….ttf, joins its roman inside one face (groupFiles), with
  // style:'italic' on the same CSS family as the bundled families' italics.
  const activateFace = useCallback((face) => {
    setActiveFaceId(face.id)
    activeFaceIdRef.current = face.id
    fontFamilyRef.current = face.cssFamily
    // A TTC is one face whose member can be switched; selectTTCFont writes the single-font
    // state directly rather than through the set, so re-activating a TTC face restarts at member 0.
    ttcBufferRef.current = face.ttc?.buffer ?? null
    ttcOffsetsRef.current = face.ttc?.offsets ?? []
    fontObjectUrl.current = face.ttc ? face.objectUrls[0] : null
    setTtcFonts(face.ttc?.names ?? [])
    setTtcIndex(0)
    setFontFace(face.fontFace)
    setItalicFontFace(face.italicFontFace)
    setFontName(face.label)
    setFontFamilyLabel(face.familyLabel)
    setFontVersion(face.version)
    setVariationAxes(face.axes)
    setNamedInstances(face.namedInstances)
    setSupportedRanges(face.supportedRanges)
    setGlyphMatchUnavailable(face.glyphMatchUnavailable)
    setAxisValues(axisDefaults(face.axes))
    setGlyphFeatures(face.glyphFeatures)
    setWeightFamilies(face.weightFamilies)
    setActiveStyleKey(null)
    setIsItalic(false)
    // A family's own cssFamily is only a prefix; the default style's family is the one drawn.
    autoFitSize(face.fontFace.family)
  }, [autoFitSize])

  const setFaceSet = (next) => { facesRef.current = next; setFaces(next) }

  // Undo for the face actions, one history: a scoped assignment (tile click in ¶ or on a
  // selected step or role, a coin on a block, a panel row, a scale row or a role), a global
  // pick (the activate and the nulling of every scope are one entry), an add (⌥-drop, "+",
  // ⌥-click, "Drop → H2" with its assignment) and a remove. An entry is a snapshot taken
  // BEFORE the action: the set, the active face, each level's, step's and role's face.
  // A REPLACE (plain drop, plain ↺ pick) is a boundary and clears the history, because the faces
  // that left had their object URLs revoked and cannot come back. For the same reason a removed
  // face keeps its URLs until nothing in the history can bring it back (releaseFaces).
  const paraStylesRef = useRef(paraStyles)
  paraStylesRef.current = paraStyles
  const scopesRef = useRef(null)   // the steps' and roles' faces, read the same way
  scopesRef.current = { scaleFaces, calcomRoles, cossRoles, vercelRoles, harveyRoles }
  const FACE_HISTORY_CAP = 50
  const facesOf = (styles) => Object.fromEntries(Object.entries(styles).map(([k, st]) => [k, st.face]))
  const faceSnapshot = () => ({
    faces: facesRef.current,
    activeFaceId: activeFaceIdRef.current,
    levelFaces: facesOf(paraStylesRef.current),
    stepFaces: scopesRef.current.scaleFaces,
    calcomFaces: facesOf(scopesRef.current.calcomRoles),
    cossFaces: facesOf(scopesRef.current.cossRoles),
    vercelFaces: facesOf(scopesRef.current.vercelRoles),
    harveyFaces: facesOf(scopesRef.current.harveyRoles),
  })
  // Give back the URLs of any of these faces that neither the set nor an entry can reach.
  const releaseFaces = (list) => {
    const h = faceHistoryRef.current
    const live = new Set([...facesRef.current, ...[...h.undo, ...h.redo].flatMap(e => e.faces)])
    new Set(list.filter(f => !live.has(f))).forEach(f => f.objectUrls.forEach(u => URL.revokeObjectURL(u)))
  }
  const pushFaceHistory = () => {
    const h = faceHistoryRef.current
    const dropped = [...h.redo.flatMap(e => e.faces)]
    h.redo = []
    h.undo.push(faceSnapshot())
    if (h.undo.length > FACE_HISTORY_CAP) dropped.push(...h.undo.shift().faces)
    releaseFaces(dropped)
  }
  const stepFaceHistory = (from, to) => {
    const h = faceHistoryRef.current
    const snap = h[from].pop()
    if (!snap) return
    h[to].push(faceSnapshot())
    setFaceSet(snap.faces)
    setScopeFaces(snap)
    if (snap.activeFaceId !== activeFaceIdRef.current) activateFace(snap.faces.find(f => f.id === snap.activeFaceId))
  }
  // ⌘Z / ⌃Z undoes, ⇧⌘Z / ⌃Y / ⌃⇧Z redoes. A focused field (the paragraph blocks, sliders,
  // selects) keeps its own undo, and a key someone else handled is left alone.
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey) return
      const el = document.activeElement
      if (el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))) return
      const k = e.key.toLowerCase()
      const redo = (k === 'z' && e.shiftKey) || (k === 'y' && e.ctrlKey && !e.shiftKey)
      if (!redo && !(k === 'z' && !e.shiftKey)) return
      const [from, to] = redo ? ['redo', 'undo'] : ['undo', 'redo']
      if (!faceHistoryRef.current[from].length) return
      e.preventDefault()
      stepFaceHistory(from, to)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // A new set: the faces that leave it give back their object URLs, and with them the
  // history's (see above).
  const replaceFaces = (next) => {
    const h = faceHistoryRef.current
    const gone = [...facesRef.current, ...[...h.undo, ...h.redo].flatMap(e => e.faces)]
    h.undo = []; h.redo = []
    // A replace ends the route's set too: its declared faces do not come back with a mode.
    routeFaceRef.current = null
    declaredFacesRef.current = []
    setFaceSet(next)
    new Set(gone).forEach(f => f.objectUrls.forEach(u => URL.revokeObjectURL(u)))
    if (fontObjectUrl.current) URL.revokeObjectURL(fontObjectUrl.current)
  }
  // Every scope's face at once -- the levels', the steps', the roles' -- from maps of key ->
  // face id (a snapshot's), or nothing to null them all. A global pick and a new set both
  // start from here; only a scoped pick builds on it.
  const withFaces = (ids = {}) => prev => Object.fromEntries(Object.entries(prev).map(([k, st]) => [k, { ...st, face: ids[k] ?? null }]))
  const setScopeFaces = ({ levelFaces, stepFaces, calcomFaces, cossFaces, vercelFaces, harveyFaces } = {}) => {
    setParaStyles(withFaces(levelFaces))
    setScaleFaces(stepFaces ?? {})
    setCalcomRoles(withFaces(calcomFaces))
    setCossRoles(withFaces(cossFaces))
    setVercelRoles(withFaces(vercelFaces))
    setHarveyRoles(withFaces(harveyFaces))
  }
  // The A/B hash on the calcom route: A is Inter, B the route's font at AB_CALSANS_AXES,
  // each a global pick (no undo entry: the hash is not an edit). Set on load and on
  // hashchange only, so a tile picked while a variant is up still takes. A/B forces the
  // cal.com/peer preview, where Inter is in the set.
  const applyAbVariant = (v) => {
    const inter = declaredFacesRef.current.find(d => d.key === 'inter')?.face
    if (!v || !inter) return
    activateFace(v === 'a' ? inter : routeFaceRef.current)
    setScopeFaces()
    if (v === 'b') setAxisValues(AB_CALSANS_AXES)
  }
  // Adds are silent: the faces join the set and the active face stays as it is.
  const addFaces = (faceList) => { pushFaceHistory(); setFaceSet([...facesRef.current, ...faceList]) }
  // One face leaves the set. Its object URLs stay until the history can no longer restore it;
  // only a TTC member's own URL, which selectTTCFont swapped in, goes now. If it was the
  // active face, the first that remains takes over.
  // The last face is never removed: the palette offers no mark on a lone tile.
  const removeFace = (face) => {
    const rest = facesRef.current.filter(f => f !== face)
    if (!rest.length) return
    pushFaceHistory()
    setFaceSet(rest)
    unassignFaces([face])
    if (face.id === activeFaceId) {
      if (fontObjectUrl.current && !face.objectUrls.includes(fontObjectUrl.current)) URL.revokeObjectURL(fontObjectUrl.current)
      activateFace(rest[0])
    }
  }

  // A level, step or role that drew in one of these faces goes back to inheriting the active one.
  const unassignFaces = (list) => {
    const ids = new Set(list.map(f => f.id))
    const release = prev => Object.fromEntries(Object.entries(prev).map(([k, st]) => [k, ids.has(st.face) ? { ...st, face: null } : st]))
    setParaStyles(release)
    setCalcomRoles(release)
    setCossRoles(release)
    setVercelRoles(release)
    setHarveyRoles(release)
    setScaleFaces(prev => Object.fromEntries(Object.entries(prev).filter(([, id]) => !ids.has(id))))
  }
  // A declared face is in the set only in its previews (routes.config.js). Moving to a mode
  // where some are out: they leave, whatever was assigned to them inherits again, and if one
  // was the font the route's own font comes back. Those that are in again are appended, not
  // picked. A mode change is not a face action, so no undo entry -- but the history is
  // cleared whenever the declared faces' availability changes, since its snapshots hold the
  // set as it was and restoring one would bring a face back where it is out. Before paint,
  // so the face that left never draws a frame in the new mode.
  useLayoutEffect(() => {
    const declared = declaredFacesRef.current, was = setModeRef.current
    setModeRef.current = mode
    if (!declared.some(d => inPreview(d, was) !== inPreview(d, mode))) return
    const out = declared.filter(d => !inPreview(d, mode)).map(d => d.face)
    const kept = facesRef.current.filter(f => !out.includes(f))
    setFaceSet([...kept, ...declared.filter(d => inPreview(d, mode) && !kept.includes(d.face)).map(d => d.face)])
    unassignFaces(out)
    if (out.some(f => f.id === activeFaceIdRef.current)) activateFace(routeFaceRef.current)
    const h = faceHistoryRef.current
    const history = [...h.undo, ...h.redo].flatMap(e => e.faces)
    h.undo = []; h.redo = []
    releaseFaces(history)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  // Every group of a drop (or pick) becomes a face, in order. The set is replaced and the
  // first face activated -- unless `add` (⌥ held) and a face is already loaded, when they
  // are appended silently. A group that fails to load is logged and skipped.
  const loadFonts = useCallback(async (groups, add = false) => {
    const built = []
    for (const g of groups) {
      try { built.push(await buildFace(g)) } catch (err) { console.error('Font load error', err) }
    }
    if (!built.length) return
    if (add && facesRef.current.length) { addFaces(built); return built[0] }
    replaceFaces(built)
    activateFace(built[0])
    // A new set starts with no assignments but the guess, if there is one (never for an add).
    setScopeFaces({ levelFaces: built.length >= 2 ? defaultLevels(built) ?? undefined : undefined })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activateFace])

  const selectTTCFont = useCallback(async (index) => {
    try {
      const buffer = ttcBufferRef.current
      const offsets = ttcOffsetsRef.current
      if (!buffer || !offsets[index]) return
      if (fontObjectUrl.current) URL.revokeObjectURL(fontObjectUrl.current)
      const extracted = extractFontFromTTC(buffer, offsets[index])
      const url = URL.createObjectURL(new Blob([extracted], { type: 'font/ttf' }))
      fontObjectUrl.current = url
      const face = new FontFace(fontFamilyRef.current, `url(${url})`)
      const loaded = await face.load()
      document.fonts.add(loaded)
      setFontFace(loaded)
      setTtcIndex(index)
      const familyName = readFamilyNameFromBuffer(buffer, offsets[index])
      if (familyName) setFontFamilyLabel(familyName)
      setFontVersion(readVersionFromBuffer(buffer, offsets[index]))
      const { axes, instances, chars, glyphMatchUnavailable } = await parseAxes(new File([extracted], 'extracted.ttf'))
      setVariationAxes(axes)
      setNamedInstances(instances)
      setSupportedRanges(chars)
      setGlyphMatchUnavailable(glyphMatchUnavailable)
      setAxisValues(axisDefaults(axes))
    } catch (err) {
      console.error('TTC font switch error', err)
    }
  }, [])

  // ── Drop zone ──────────────────────────────────────────────────────────────
  // A drop onto H1-H3 in ¶ view names its effect on the overlay ("Drop → H2"): it is added
  // and the first new face becomes that level's. Otherwise ⌥ adds and a plain drop replaces.
  const dropLevel = mode === 'paragraph' && ['h1', 'h2', 'h3'].includes(activeParaStyle) && faces.length >= 1 ? activeParaStyle : null
  const handleDrop = useCallback((e) => {
    e.preventDefault()
    dragCounterRef.current = 0
    setIsDragging(false)
    setDragAdd(false)
    const files = e.dataTransfer.files, alt = e.altKey
    groupFiles(files).then(async g => {
      const first = await loadFonts(g, dropLevel ? true : alt)
      if (dropLevel && first) setParaStyles(prev => ({ ...prev, [dropLevel]: { ...prev[dropLevel], face: first.id } }))
    })
  }, [loadFonts, dropLevel])

  // Installed PWA, desktop Chrome/Edge: "Open With → Wordproof" on a font file hands the
  // files here (manifest file_handlers). Same path as a plain drop: they replace the set.
  useEffect(() => {
    if (!('launchQueue' in window)) return
    window.launchQueue.setConsumer(async params => {
      if (!params.files?.length) return
      const files = await Promise.all(params.files.map(h => h.getFile()))
      loadFonts(await groupFiles(files), false)
    })
  }, [loadFonts])

  // ⌥ is read off the drag itself, live: dragover repeats, and a set to the same value
  // does not render, so the overlay re-words only when ⌥ goes down or up.
  const handleDragEnter = useCallback((e) => { e.preventDefault(); dragCounterRef.current++; setIsDragging(true); setDragAdd(e.altKey) }, [])
  const handleDragOver  = useCallback((e) => { e.preventDefault(); setDragAdd(e.altKey) }, [])
  const handleDragLeave = useCallback(() => { if (--dragCounterRef.current <= 0) { dragCounterRef.current = 0; setIsDragging(false) } }, [])

  useEffect(() => {
    window.addEventListener('dragenter', handleDragEnter)
    window.addEventListener('dragover',  handleDragOver)
    window.addEventListener('dragleave', handleDragLeave)
    window.addEventListener('drop', handleDrop)
    return () => {
      window.removeEventListener('dragenter', handleDragEnter)
      window.removeEventListener('dragover',  handleDragOver)
      window.removeEventListener('dragleave', handleDragLeave)
      window.removeEventListener('drop', handleDrop)
    }
  }, [handleDragEnter, handleDragOver, handleDragLeave, handleDrop])
  // ── Font variation string ─────────────────────────────────────────────────
  // 'auto' is a sentinel, not a value: an axis parked on it is left OUT of
  // font-variation-settings so the browser can supply it. Only opsz uses this
  // (see allowAuto on the slider) — moving the slider writes a number, which
  // lands in the string below and flips font-optical-sizing to 'none'.
  //
  // Worth knowing before "fixing" the auto default: Cal Sans carries an avar
  // version 2 table that cross-maps YTAS off opsz, but only across opsz 8-14.
  // So while opsz is auto, the browser derives it from font-size and small text
  // picks up a YTAS shift that a tool pinning opsz explicitly never sees. It is
  // a default-state, sub-14px edge case, not a general mismatch — measure it
  // before changing anything here.
  const fontVariationSettings = Object.entries(axisValues)
    .filter(([, val]) => val !== 'auto')
    .map(([tag, val]) => `"${tag}" ${val}`)
    .join(', ') || 'normal'

  const fontStyle = isItalic && italicFontFace ? 'italic' : 'normal'

  // Shared feature string for the proofing text. ss04 only fires in italic, ss05
  // only in roman — matching each stylistic set's glyph coverage.
  const proofFeatureSettings = featureStr(isItalic, ss04, ss05)

  // Glyph sets for the Glyphs view — the static cmap-derived groups.
  const glyphSets = GLYPH_SETS
  const activeGlyphKey = glyphSets[activeGlyphSet] ? activeGlyphSet : 'All'

  // Live design metrics for the Glyphs picker specimen — measured off the rendered
  // instance (any uploaded font, any axis position; re-measured as axes move).
  const [glyphMetrics, setGlyphMetrics] = useState(null)
  useEffect(() => {
    if (mode !== 'glyphs' || !fontFace) return
    const m = () => { const r = measureGlyphMetrics(previewStyle.fontFamily, fontVariationSettings); if (r) setGlyphMetrics(r) }
    m()
    document.fonts?.ready.then(m).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, fontFace, currentStyleKey, fontVariationSettings])

  const previewStyle = {
    fontFamily: fontFace ? `"${fontFace.family}"` : 'serif',
    fontStyle,
    fontSize: `${bigSize}px`,
    letterSpacing: `${letterSpacing}em`,
    lineHeight: lineHeight,
    fontVariationSettings,
    fontOpticalSizing: axisValues['opsz'] === 'auto' ? 'auto' : 'none',
    fontSynthesis: 'none',
    fontFeatureSettings: proofFeatureSettings,
    textAlign,
    color: 'var(--text)',
    wordBreak: 'break-word',
    transition: 'font-variation-settings 0.15s ease',
  }

  // ── Big Word fits the phone's stage ────────────────────────────────────────
  // One probe, no search: a hidden copy of the editor (its own inline style, so face, axes,
  // tracking, leading and features all match; its own <div>/<br> children, so typed line
  // breaks count) is set unwrapped at a trial size, and the size scales by how far the
  // widest line and the total height miss the stage. Width is linear in size except where
  // opsz 'auto' redraws the glyphs, so it re-probes at the answer: at most 3 layouts, per
  // fit, never per frame. The probe sits on <body>, outside .stage-zoom, so the theme
  // stack's zoom never enters the sum. 1px of width is held back so a rounding miss can
  // never rewrap the line. Capped to the size slider's range.
  const fitBigRef = useRef(null)
  useLayoutEffect(() => {
    const stage = previewAreaRef.current
    if (!fitsBig || !fontName || !stage) { fitBigRef.current = null; return }
    const fit = () => {
      const ed = bigEditorRef.current
      if (!ed?.parentElement || !ed.textContent.trim()) return
      const pad = getComputedStyle(ed.parentElement)
      const availW = stage.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight) - 1
      const availH = stage.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom)
      if (availW <= 0 || availH <= 0) return
      const probe = ed.cloneNode(true)
      probe.removeAttribute('contenteditable')
      probe.removeAttribute('class')
      Object.assign(probe.style, {
        position: 'fixed', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none',
        width: 'max-content', whiteSpace: 'pre', transition: 'none', fontWeight: getComputedStyle(ed).fontWeight,
      })
      document.body.appendChild(probe)
      let size = 100
      for (let i = 0; i < 3; i++) {
        probe.style.fontSize = `${size}px`
        const r = probe.getBoundingClientRect()
        if (!r.width || !r.height) { probe.remove(); return }
        const next = Math.max(8, Math.min(400, Math.floor(size * Math.min(availW / r.width, availH / r.height))))
        if (next === size) break
        size = next
      }
      probe.remove()
      setBigFit(size)
    }
    fitBigRef.current = fit
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(stage)
    let live = true
    document.fonts?.ready.then(() => { if (live) fit() }).catch(() => {})
    document.fonts?.addEventListener('loadingdone', fit)
    return () => {
      live = false
      ro.disconnect()
      document.fonts?.removeEventListener('loadingdone', fit)
      fitBigRef.current = null
    }
  }, [fitsBig, fontName, fontFace, fontStyle, fontVariationSettings, letterSpacing, lineHeight, proofFeatureSettings, axisValues.opsz])

  // ── Active style for sidebar controls in paragraph/scale mode ────────────
  const effectiveParaStyle = mode === 'paragraph'
    ? (activeParaStyle ?? 'p')
    : mode === 'scale'
    ? activeParaStyle   // null unless user picks one from the dropdown
    : null

  // Weight / Roman-Italic / ss04 / ss05 scope to the selected block (P by default
  // in paragraph mode); with no block selected they edit the global control.
  const styleScope = effectiveParaStyle
  // The weight picker follows the scope's face too: in ¶ a level assigned to another face
  // lists that face's weights. Anywhere else the scope is the active face, as before.
  const scopedFace = mode === 'paragraph'
    ? (faces.find(f => f.id === paraStyles[styleScope].face) ?? activeFace)
    : activeFace
  const scopedStyles = scopedFace?.styles ?? NO_STYLES
  const scopedIsFamily = scopedStyles.length >= 2
  const scopedWeight = !styleScope ? currentStyleKey
    : scopedFace === activeFace ? (paraStyles[styleScope].weight ?? currentStyleKey)
    : (scopedStyles.find(st => st.key === paraStyles[styleScope].weight)?.key ?? defaultStyleKey(scopedStyles))
  // ── Active role for calcom mode ───────────────────────────────────────────
  const effectiveCalcomRole = mode === 'calcom' ? activeCalcomRole : null
  const effectiveCossRole = mode === 'coss' ? activeCossRole : null
  const effectiveVercelRole = VERCEL_MODES.has(mode) ? activeVercelRole : null
  const effectiveHarveyRole = mode === 'harvey' && harveyLock ? activeHarveyRole : null
  const effectiveScaleStep = mode === 'scale' ? activeScaleStep : null
  // The face the selected scope names: a ¶ level's, a selected scale step's, a selected
  // Cal.com or booking role's. Null when it inherits, or when nothing is selected.
  const scopeFaceId = mode === 'paragraph' ? paraStyles[styleScope].face
    : effectiveScaleStep ? (scaleFaces[effectiveScaleStep] ?? null)
    : effectiveCalcomRole ? calcomRoles[effectiveCalcomRole].face
    : effectiveCossRole ? cossRoles[effectiveCossRole].face
    : effectiveVercelRole ? vercelRoles[effectiveVercelRole].face
    : effectiveHarveyRole ? harveyRoles[effectiveHarveyRole].face
    : null
  // The axis sliders, named instances and Roman/Italic follow the scope's face the same way
  // (FACES.md: the sliders show the axes of whichever face the scope uses). `otherFace` is
  // that face only when it is not the active one: its sliders read the face's own defaults
  // under the scope's overrides and write the overrides alone -- axisValues are the active
  // face's and never take another face's numbers. Inherited, everything reads as before.
  // A step or a role has axes of its own and nothing else, so there only the Variable Axes
  // follow it; Roman/Italic and the instances stay a ¶ level's (`levelFace`).
  const otherFace = (f => f && f !== activeFace ? f : null)(faces.find(f => f.id === scopeFaceId))
  const levelFace = mode === 'paragraph' ? otherFace : null
  const controlAxes = otherFace ? otherFace.axes : variationAxes
  const controlBase = otherFace ? axisDefaults(otherFace.axes) : axisValues
  const levelAxes = levelFace ? levelFace.axes : variationAxes
  const controlInstances = levelFace ? levelFace.namedInstances : namedInstances
  const controlItalicFace = levelFace ? levelFace.italicFontFace : italicFontFace
  const scopedItalic = styleScope ? (paraStyles[styleScope].italic ?? isItalic) : isItalic
  const setScopedField = (field, value) =>
    setParaStyles(prev => ({ ...prev, [styleScope]: { ...prev[styleScope], [field]: value } }))
  const setScopedWeight = (v) => styleScope ? setScopedField('weight', v) : setActiveStyleKey(v)
  // A tile is "pick a face", and what that means is the scope's call. In ¶ the scope is
  // always a level (P by default); in Type Scale it is a selected step (every selected step,
  // as the axes go), in cal.com/peer and booking events a selected role. The face is assigned
  // to it and nothing else moves: not the header, not the sliders, not the active tile. With
  // nothing scoped the face becomes THE font and every earlier assignment -- levels, steps,
  // roles -- is cleared with it.
  const setRoleFace = (setRoles, role, id) => setRoles(prev => ({ ...prev, [role]: { ...prev[role], face: id } }))
  const pickFace = (face) => {
    pushFaceHistory()
    lastPickRef.current = { face, entry: faceHistoryRef.current.undo.at(-1) }
    if (mode === 'paragraph') { setScopedField('face', face.id); return }
    if (effectiveScaleStep) { setScaleFaces(prev => ({ ...prev, ...Object.fromEntries(selectedScaleSteps.map(k => [k, face.id])) })); return }
    if (effectiveCalcomRole) { setRoleFace(setCalcomRoles, effectiveCalcomRole, face.id); return }
    if (effectiveCossRole) { setRoleFace(setCossRoles, effectiveCossRole, face.id); return }
    if (effectiveVercelRole) { setRoleFace(setVercelRoles, effectiveVercelRole, face.id); return }
    if (effectiveHarveyRole) { setRoleFace(setHarveyRoles, effectiveHarveyRole, face.id); return }
    activateFace(face)
    setScopeFaces()
  }
  // A double-click is "everything to this": the global pick from any view, ¶ included, where
  // a single click only reaches the scoped level. Its first click has already pushed an entry
  // holding the state from before both, so the double folds into it: one ⌘Z undoes the pair.
  const pickAll = (face) => {
    const click = lastPickRef.current
    if (!(click?.face === face && faceHistoryRef.current.undo.at(-1) === click.entry)) pushFaceHistory()
    activateFace(face)
    setScopeFaces()
  }
  const setScopedItalic = (v) => styleScope ? setScopedField('italic', v) : setIsItalic(v)

  const selectedScaleSteps = useMemo(() => {
    if (!effectiveScaleStep) return []
    const keys = TAILWIND_SCALE.map(s => s.key)
    const rangeKeys = (() => {
      if (!scaleStepRangeEnd) return [effectiveScaleStep]
      const a = keys.indexOf(effectiveScaleStep), b = keys.indexOf(scaleStepRangeEnd)
      return keys.slice(...(a < b ? [a, b + 1] : [b, a + 1]))
    })()
    const all = new Set([...rangeKeys, ...extraScaleSteps])
    return keys.filter(k => all.has(k))
  }, [effectiveScaleStep, scaleStepRangeEnd, extraScaleSteps])

  // A role reads its face as a ¶ level does (faceReads, faceFontStyle): its own, or the
  // active one -- the route's font, Inter, or whatever was dropped. The title used to be
  // forced into CalSansBold, after an older cal.com that set the heading in fontHeading;
  // Peer's page now sets "Meeting" in Inter (font-sans), so it follows its face like every
  // other role. Inter runs opsz auto on cal.com (measured: no rule pins it), and so does
  // every face here until a role pins it.
  const roleStyle = (role) => {
    const r = calcomRoles[role] ?? calcomRoles.eventDesc
    return {
      ...faceFontStyle(faceReads(r)),
      fontSize: `${r.size}px`,
      letterSpacing: `${r.tracking}em`,
      lineHeight: r.leading,
      fontSynthesis: 'none',
      fontFeatureSettings: '"calt" 0, "liga" 0, "ss20" 0',
    }
  }

  // The booking page's title was CalSansBold whenever the radio said Inter. It follows its
  // face now; assigning the route's font to the Title role is that look.
  // Geist's own features stay on: Vercel sets it with calt and the rest at their defaults.
  const vercelRoleStyle = (role) => {
    const r = vercelRoles[role] ?? vercelRoles.body
    return {
      ...faceFontStyle(faceReads(r)),
      fontSize: `${r.size}px`,
      letterSpacing: `${r.tracking}em`,
      lineHeight: r.leading,
      fontSynthesis: 'none',
    }
  }

  // A Harvey role, and the steps off it the mock asks for (the locked module): `scale` and
  // `leading` for the chrome's 12px labels and 16px composer, `strong` for its 500 buttons
  // (a static face's next style up, a variable face's wght + 100), `plain` for the stamp
  // face at regular (the thinking line), `italic` for the spaces' monograms (the face's
  // paired italic, else a variable face's slnt). Never synthesized: a face without the
  // style draws the roman.
  const harveyRoleStyle = (role, v = {}) => {
    const r = harveyRoles[role] ?? harveyRoles.body
    const rd = faceReads(r)
    const keys = Object.keys(rd.weightFamilies)
    let key = keys.includes(r.weight) ? r.weight : keys.length ? defaultStyleKey(keys.map(k => ({ key: k }))) : null
    const merged = { ...rd.axisValues }
    const wghtAx = rd.axes.find(a => a.tag === 'wght')
    if (v.plain) {   // the thinking line: the stamp's face at the voice's regular weight
      key = keys.length ? defaultStyleKey(keys.map(k => ({ key: k }))) : null
      if (wghtAx) merged.wght = Math.max(wghtAx.min, Math.min(wghtAx.max, 400))
    }
    if (v.strong) {
      if (key) key = keys[Math.min(keys.length - 1, keys.indexOf(key) + 1)]
      else if (wghtAx) merged.wght = Math.min(wghtAx.max, (merged.wght ?? wghtAx.defaultVal) + 100)
    }
    const slnt = rd.axes.find(a => a.tag === 'slnt')
    const italic = !!v.italic && rd.hasItalic
    if (v.italic && !rd.hasItalic && slnt) merged.slnt = slnt.min
    return {
      ...faceFontStyle({ ...rd, wght: merged.wght }, merged, key),
      fontStyle: italic ? 'italic' : 'normal',
      fontSize: `${+(r.size * (v.scale ?? 1)).toFixed(2)}px`,
      letterSpacing: `${r.tracking}em`,
      lineHeight: v.leading ?? r.leading,
      fontSynthesis: 'none',
    }
  }

  // The Thread UI's lock. A wrong passphrase throws inside openLocked (GCM) and this answers
  // false; the right one adds the module's CSS, builds its faces from the decrypted bytes
  // (blob URLs into the same loader a drop uses; a woff2's axes come from the header, since
  // the browser cannot read its tables) and gives them the roles the header names.
  const unlockHarvey = async (pass) => {
    const url = lockedUrl('harvey')
    if (!url) return false
    harveyBinRef.current ??= await fetch(url, { cache: import.meta.env.DEV ? 'no-store' : 'default' })
      .then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))).then(b => new Uint8Array(b))
      .catch(() => null)
    if (!harveyBinRef.current) return false
    let lock
    try { lock = await openLocked(harveyBinRef.current, pass) } catch { return false }
    const { header, blob } = lock
    if (header.css) {
      const style = document.createElement('style')
      style.dataset.locked = 'harvey'
      style.textContent = header.css
      document.head.appendChild(style)
    }
    const source = e => {
      if (!e) return null
      fontAxesData[e.filename] = { axes: e.axes ?? [], instances: [], chars: null }
      return { url: URL.createObjectURL(new Blob([blob.subarray(e.off, e.off + e.len)], { type: e.filename.endsWith('.woff2') ? 'font/woff2' : 'font/ttf' })), filename: e.filename }
    }
    const added = []
    for (const f of header.faces ?? []) {
      const face = await buildFace({ family: null, styles: [{ key: 'regular', label: 'Regular', weightClass: 400, roman: source(f.roman), italic: source(f.italic) }] }, { baseName: f.label })
      added.push({ key: f.key, previews: null, face })
    }
    declaredFacesRef.current = [...declaredFacesRef.current, ...added]
    setFaceSet([...facesRef.current, ...added.map(d => d.face)])
    const byKey = Object.fromEntries(added.map(d => [d.key, d.face.id]))
    setHarveyRoles(prev => Object.fromEntries(Object.entries(prev).map(([k, st]) => [k, header.roles?.[k] && byKey[header.roles[k]] ? { ...st, face: byKey[header.roles[k]] } : st])))
    setHarveyLock(lock)
    return true
  }

  const cossRoleStyle = (role) => {
    const r = cossRoles[role] ?? cossRoles.cardDesc
    return {
      ...faceFontStyle(faceReads(r)),
      fontSize: `${r.size}px`,
      letterSpacing: `${r.tracking}em`,
      lineHeight: r.leading,
      fontSynthesis: 'none',
      fontFeatureSettings: '"calt" 0, "liga" 0, "ss20" 0',
    }
  }

  // ── Best letters per column ──────────────────────────────────────────────
  // The Size dial's navigable maximum, derived from the column rather than fitted to it.
  // The old rule was `48 + (80 - rightMargin) * 5`, which worked out to roughly "keep 34
  // characters on a line" at the default column — a good target reached by a constant
  // that only held for one typeface. Measure the face's own 'n' instead: the same target
  // then means the same thing in a condensed face and a wide one, and it tracks the
  // axes, because a 700-weight instance sets fewer characters than a 300.
  const TARGET_CHARS = 34

  // Advance of one 'n' at 1px of font-size. Measured off a real element: canvas silently
  // ignores font-variation-settings in Chrome, so a canvas measure would report the
  // default instance no matter where the axes are.
  const [nAdvance, setNAdvance] = useState(0.5)
  useEffect(() => {
    if (!fontFace) return
    const probe = document.createElement('span')
    probe.setAttribute('aria-hidden', 'true')
    probe.textContent = 'n'.repeat(20)          // 20 of them, so rounding is 1/20th
    Object.assign(probe.style, {
      position: 'absolute', visibility: 'hidden', whiteSpace: 'pre',
      fontFamily: `"${fontFace.family}"`, fontSize: '100px',
      fontVariationSettings: fontVariationSettings || 'normal',
      letterSpacing: '0',
    })
    document.body.appendChild(probe)
    const w = probe.getBoundingClientRect().width
    document.body.removeChild(probe)
    if (w > 0) setNAdvance(w / 20 / 100)
  }, [fontFace, fontVariationSettings])

  // Tracking widens every advance, so it belongs in the count.
  const perChar = (size) => size * nAdvance + (paraStyles.p.tracking || 0) * size
  const paraComfortableMax = Math.max(
    18,
    Math.round(measure / (TARGET_CHARS * (nAdvance + (paraStyles.p.tracking || 0)))),
  )
  // What the current column actually holds, for the readout.
  const charsPerLine = Math.max(1, Math.round(measure / perChar(paraStyles.p.size || 16)))

  // Reactively pull p size back under the cap when the column narrows.
  useEffect(() => {
    setParaStyles(prev => (prev.p.size <= paraComfortableMax
      ? prev
      : { ...prev, p: { ...prev.p, size: paraComfortableMax } }))
  }, [paraComfortableMax])

  // The scale's body column is the same measure, so its clamp follows the same number.
  const scaleBaseClampPx = useMemo(() => Math.max(8, measure / 24), [measure])

  // ── Per-block style (paragraph mode) ─────────────────────────────────────
  // What a level reads its font from -- and a scale step, a Cal.com role, a booking role:
  // anything with a `face` and `axisOverrides`. The sliders (axisValues, weightFamilies,
  // fontFace) are the active face's, so a scope assigned to another face reads that face's
  // record instead: its own axis defaults under the scope's overrides. Either way a tag the
  // face lacks is dropped (a role's GEOM on Inter); `wght` keeps the scope's weight for a
  // face with no wght axis to take as font-weight (faceFontStyle). The sliders write those
  // overrides when the scope is selected (otherFace). Inherited, or assigned to the active
  // face itself, it is all as it was.
  const faceReads = (s) => {
    const other = s.face && s.face !== activeFaceId ? faces.find(f => f.id === s.face) : null
    const axes = other ? other.axes : variationAxes
    const merged = { ...(other ? axisDefaults(other.axes) : axisValues), ...s.axisOverrides }
    const own = Object.fromEntries(Object.entries(merged).filter(([t]) => axes.some(a => a.tag === t)))
    if (!other) return { axes, weightFamilies, fontFace, hasItalic: isFamily || !!italicFontFace, weight: currentStyleKey, axisValues: own, wght: merged.wght }
    return {
      axes, weightFamilies: other.weightFamilies, fontFace: other.fontFace,
      hasItalic: other.styles.some(st => st.italicFontFace),
      weight: null,
      axisValues: own, wght: merged.wght,
    }
  }
  // The face half of a scope's style, from faceReads: the family (a static family's weight
  // when there is one), the variation string -- numbers only, 'auto' is the browser's -- and
  // opsz pinned only where the face has the axis and the scope set a number. A face with no
  // wght axis takes the scope's wght as font-weight instead: the Inter roles rode that when
  // Inter was a radio, and a static face asks the same.
  const faceFontStyle = (r, merged = r.axisValues, weight = r.weight) => {
    const has = tag => r.axes.some(a => a.tag === tag)
    return {
      fontFamily: (weight && r.weightFamilies[weight]) ? `"${r.weightFamilies[weight]}"` : (r.fontFace ? `"${r.fontFace.family}"` : 'serif'),
      fontVariationSettings: Object.entries(merged).filter(([, v]) => v !== 'auto').map(([t, v]) => `"${t}" ${v}`).join(', ') || 'normal',
      fontOpticalSizing: has('opsz') && merged.opsz !== 'auto' ? 'none' : 'auto',
      ...(!has('wght') && r.wght != null ? { fontWeight: r.wght } : {}),
    }
  }
  // A scope's own face when it is not the active one (its panel row's chip says so).
  const ownFace = (id) => id && id !== activeFaceId ? faces.find(f => f.id === id) ?? null : null

  const blockStyle = (type) => {
    const s = paraStyles[type] ?? paraStyles.p
    const r = faceReads(s)
    // Per-block weight/italic/ss resolve to the block's override, or the global control.
    const weight = s.weight ?? r.weight
    const italic = s.italic ?? isItalic
    const s04 = s.ss04 ?? ss04
    const s05 = s.ss05 ?? ss05
    return {
      ...faceFontStyle(r, r.axisValues, weight),
      fontStyle: (italic && r.hasItalic) ? 'italic' : 'normal',
      fontSize: `${s.size}px`,
      letterSpacing: `${s.tracking}em`,
      lineHeight: s.leading,
      fontSynthesis: 'none',
      fontFeatureSettings: featureStr(italic, s04, s05),
      textAlign: s.align,
      color: 'var(--text)',
      wordBreak: 'break-word',
      display: 'block',
      width: '100%',
      minHeight: '1em',
      outline: 'none',
      cursor: 'text',
      transition: 'font-variation-settings 0.15s ease',
    }
  }

  // Style for an inline *italic* / **bold** span. Resolves through the same
  // face/axis logic as blockStyle, so each deployment's font renders its own
  // italic (variable axis OR separate face) and bold (weight family OR wght).
  // Only font-varying props are set; size/leading/tracking inherit from the block.
  const inlineStyle = (type, kind) => {
    const s = paraStyles[type] ?? paraStyles.p
    const s04 = s.ss04 ?? ss04
    const s05 = s.ss05 ?? ss05
    const r = faceReads(s)
    const italic = kind === 'italic' ? true : (s.italic ?? isItalic)
    let weight = s.weight ?? r.weight
    const merged = r.axisValues
    if (kind === 'italic') {
      // Variable italic: drive the font's own axis (Cal Sans 'ital', or a 'slnt'
      // slant). Fonts whose italic is a separate face fall through to fontStyle below.
      const italAx = r.axes.find(a => a.tag === 'ital')
      const slntAx = r.axes.find(a => a.tag === 'slnt')
      if (italAx) merged.ital = italAx.max
      else if (slntAx) merged.slnt = slntAx.min
    }
    if (kind === 'bold') {
      const boldKey = Object.keys(r.weightFamilies).find(k => /bold|black|heavy|semibold|700|800|900/i.test(k))
      if (boldKey) weight = boldKey
      else {
        const wghtAx = r.axes.find(a => a.tag === 'wght')
        if (wghtAx) merged.wght = Math.min(wghtAx.max, 700)
      }
    }
    const family = (weight && r.weightFamilies[weight]) ? `"${r.weightFamilies[weight]}"` : (r.fontFace ? `"${r.fontFace.family}"` : 'serif')
    const fvs = Object.entries(merged).filter(([, v]) => v !== 'auto').map(([t, v]) => `"${t}" ${v}`).join(', ') || 'normal'
    return {
      fontFamily: family,
      fontStyle: (italic && r.hasItalic) ? 'italic' : 'normal',
      fontVariationSettings: fvs,
      fontFeatureSettings: featureStr(italic, s04, s05),
      fontSynthesis: 'none',
    }
  }

  // ── Scale mode helpers ────────────────────────────────────────────────────
  // A step reads its face as a ¶ level does: its own (scaleFaces), or the active one.
  const scaleStepStyle = (step, effectivePxSize) => {
    const r = faceReads({ face: scaleFaces[step.key], axisOverrides: scaleAxisOverrides[step.key] ?? { opsz: 'auto' } })
    return {
      ...faceFontStyle(r),
      fontStyle: (isItalic && r.hasItalic) ? 'italic' : 'normal',
      fontSize: `${effectivePxSize ?? step.pxSize}px`,
      lineHeight: step.lh,
      letterSpacing: 0,
      fontSynthesis: 'none',
      fontFeatureSettings: proofFeatureSettings,
      color: 'var(--text)',
      transition: 'font-variation-settings 0.15s ease',
    }
  }

  const visibleScaleSteps = [
    ...TAILWIND_XL.slice(0, scaleMaxXl).reverse(),
    ...[...TAILWIND_BASE].reverse(),
  ]

  // Descending (lg → xs), matching the button order in the sidebar
  const scalePairSteps = [...TAILWIND_SCALE].filter(s => scalePairSizes.has(s.key)).reverse()

  const handleScaleLabelInput = useCallback((key, e) => {
    const text = e.currentTarget.textContent
    setScaleLabelText(text)
    Object.entries(scaleRowRefs.current).forEach(([k, el]) => {
      if (k !== key && el) el.textContent = text
    })
  }, [])

  const handleScalePairInput = useCallback((key, e) => {
    const text = e.currentTarget.textContent
    setScalePairText(text)
    Object.entries(scalePairRefs.current).forEach(([k, el]) => {
      if (k !== key && el) el.textContent = text
    })
  }, [])

  const handleBlockInput = useCallback((id, e) => {
    const text = e.currentTarget.textContent
    setBlocks(prev => prev.map(b => b.id === id ? { ...b, text } : b))
  }, [])

  const handleBlockKeyDown = useCallback((id, e) => {
    if (e.key === ' ') {
      const el = blockRefs.current[id]
      const text = el?.textContent ?? ''
      const mdType = text === '#' ? 'h1' : text === '##' ? 'h2' : text === '###' ? 'h3' : null
      if (mdType) {
        e.preventDefault()
        el.textContent = ''
        setBlocks(prev => prev.map(b => b.id === id ? { ...b, type: mdType, text: '' } : b))
        requestAnimationFrame(() => { el.focus(); placeCursorAtStart(el) })
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      // Return splits the block at the caret: the text before it stays, the text after
      // it becomes a new paragraph. (It used to append an empty block and leave the
      // text whole, so a Return mid-paragraph changed nothing.) A selection is replaced
      // by the break. Shift+Return does the same -- blocks are the only line-break model
      // here; the fitter has no hard break inside a block.
      const el = blockRefs.current[id]
      const text = el?.textContent ?? ''
      const [s, end] = (el && selectionOffsets(el)) ?? [text.length, text.length]
      const head = text.slice(0, s), tail = text.slice(end)
      if (el) el.textContent = head   // the blur that follows commits this, not the whole text
      const newId = String(Date.now())
      setBlocks(prev => {
        const idx = prev.findIndex(b => b.id === id)
        const next = [...prev]
        next[idx] = { ...next[idx], text: head }
        next.splice(idx + 1, 0, { id: newId, type: 'p', text: tail })
        return next
      })
      requestAnimationFrame(() => {
        const el = blockRefs.current[newId]
        if (el) { el.focus(); placeCursorAtStart(el) }
      })
    }
    if (e.key === 'Backspace') {
      const el = blockRefs.current[id]
      if (el && !el.textContent) {
        e.preventDefault()
        setBlocks(prev => {
          if (prev.length <= 1) return prev
          const idx = prev.findIndex(b => b.id === id)
          const next = prev.filter(b => b.id !== id)
          const targetId = next[Math.max(0, idx - 1)]?.id
          requestAnimationFrame(() => {
            const targetEl = blockRefs.current[targetId]
            if (targetEl) { targetEl.focus(); placeCursorAtEnd(targetEl) }
          })
          return next
        })
      }
    }
  }, [])

  // Caret capture/restore on focus now lives inside the shared EditableTextBlock.

  // ── Close styles popover on outside click ──────────────────────────────────
  useEffect(() => {
    if (!paraStylesPanelOpen) return
    const handler = (e) => {
      if (
        stylesPanelBtnRef.current?.contains(e.target) ||
        mobileStylesBtnRef.current?.contains(e.target) ||
        stylesPanelPopoverRef.current?.contains(e.target)
      ) return
      setParaStylesPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [paraStylesPanelOpen])

  useEffect(() => {
    if (!calcomPanelOpen) return
    const handler = (e) => {
      if (
        calcomPanelBtnRef.current?.contains(e.target) ||
        calcomPanelPopoverRef.current?.contains(e.target)
      ) return
      setCalcomPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [calcomPanelOpen])

  useEffect(() => {
    if (!cossPanelOpen) return
    const handler = (e) => {
      if (
        cossPanelBtnRef.current?.contains(e.target) ||
        cossPanelPopoverRef.current?.contains(e.target)
      ) return
      setCossPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [cossPanelOpen])

  useEffect(() => {
    if (!vercelPanelOpen) return
    const handler = (e) => {
      if (
        vercelPanelBtnRef.current?.contains(e.target) ||
        vercelPanelPopoverRef.current?.contains(e.target)
      ) return
      setVercelPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [vercelPanelOpen])

  useEffect(() => {
    if (!harveyPanelOpen) return
    const handler = (e) => {
      if (
        harveyPanelBtnRef.current?.contains(e.target) ||
        harveyPanelPopoverRef.current?.contains(e.target)
      ) return
      setHarveyPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [harveyPanelOpen])

  useEffect(() => {
    if (!scaleStepsPanelOpen) return
    const handler = (e) => {
      if (
        scalePanelBtnRef.current?.contains(e.target) ||
        scalePanelPopoverRef.current?.contains(e.target)
      ) return
      setScaleStepsPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [scaleStepsPanelOpen])

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div
      className={`layout ${isDragging ? 'dragging' : ''}${themeStack ? ' has-theme-stack' : ''}`}
    >
      {themeStack ? <ThemeStack /> : <ThemeSwitch look="marks" id="theme-toggle" />}
      {/* Drop overlay */}
      {isDragging && (
        <div className="drop-overlay">
          <div className="drop-overlay-inner">
            <span className="drop-icon">↓</span>
            <span className="drop-title">{dropLevel ? `Drop → ${dropLevel.toUpperCase()}` : dragAdd && faces.length >= 1 ? 'Add to the set.' : 'Drop your font. Or two. Or the whole family.'}</span>
            <span className="drop-tip">{dropLevel ? `Added to the set and made the ${dropLevel.toUpperCase()} face. Everything else stays.` : dragAdd && faces.length >= 1 ? 'These join the faces you have. Let go of ⌥ to replace them instead.' : 'Roman and italic pair up. A folder of weights becomes one family. Different families get their own tile.'}</span>
          </div>
        </div>
      )}

      {/* Mobile tab bar */}
      <nav className="mobile-tabs">
        {isCalcom && <button className={`mobile-tab ${mode === 'calcom' ? 'active' : ''}`} onClick={() => setMode('calcom')}><Icon name="calendar_month" /> cal.com/peer</button>}
        {isCalcom && <button className={`mobile-tab ${mode === 'coss' ? 'active' : ''}`} onClick={() => setMode('coss')}><Icon name="calendar_month" /> booking events</button>}
        {isVercel && VERCEL_PREVIEWS.map(([m, icon, label]) => (
          <button key={m} className={`mobile-tab ${mode === m ? 'active' : ''}`} onClick={() => setMode(m)}><Icon name={icon} /> {label}</button>
        ))}
        {isHarvey && <button className={`mobile-tab ${mode === 'harvey' ? 'active' : ''}`} onClick={() => setMode('harvey')}><Icon name="forum" /> Thread UI</button>}
        <button className={`mobile-tab ${mode === 'big' ? 'active' : ''}`} onClick={() => setMode('big')}><Icon name="insert_text" /> Big Word</button>
        <button className={`mobile-tab ${mode === 'paragraph' ? 'active' : ''}`} onClick={() => setMode('paragraph')}><Icon name="format_paragraph" /> Paragraph</button>
        <button className={`mobile-tab ${mode === 'ui' ? 'active' : ''}`} onClick={() => setMode('ui')}><Icon name="calendar_month" /> UI</button>
        <button className={`mobile-tab ${mode === 'scale' ? 'active' : ''}`} onClick={() => setMode('scale')}><Icon name="text_fields" /> Type Scale</button>
        <button className={`mobile-tab ${mode === 'glyphs' ? 'active' : ''}`} onClick={() => setMode('glyphs')}><Icon name="grid_view" /> Glyphs</button>
      </nav>

      {/* Mobile sub-bar: context-sensitive chips */}
      {fontName && (mode === 'glyphs' || mode === 'paragraph' || mode === 'scale') && (
        <div className="mobile-sub-bar">
          {mode === 'glyphs' && Object.keys(glyphSets).map(k => (
            <button
              key={k}
              className={`mobile-sub-btn ${activeGlyphKey === k ? 'active' : ''}`}
              onClick={() => setActiveGlyphSet(k)}
            >
              {k}
            </button>
          ))}
          {mode === 'paragraph' && (['h1', 'h2', 'h3', 'p']).map(type => (
            <button
              key={type}
              /* The same marks the styles panel and the margin rail use, so a level is
                 named one way everywhere. H1/H2/H3/P as letters was a fourth spelling of
                 the four things, and the odd one out was `P` -- a capital P for a
                 paragraph, where the rest of the app draws a pilcrow. */
              className={`mobile-sub-btn mobile-sub-btn--mark ${effectiveParaStyle === type ? 'active' : ''}`}
              aria-label={type === 'p' ? 'Paragraph' : `Heading ${type[1]}`}
              title={type === 'p' ? 'Paragraph' : `Heading ${type[1]}`}
              onClick={() => setActiveParaStyle(prev => prev === type ? null : type)}
            >
              <Icon name={type === 'p' ? 'format_paragraph' : `format_h${type[1]}`} size={20}
                state={effectiveParaStyle === type ? 'active' : 'rest'} />
            </button>
          ))}
          {mode === 'paragraph' && <span className="mobile-sub-divider" />}
          {mode === 'paragraph' && Object.keys(TEXT_PRESETS).map(k => (
            <button
              key={k}
              className={`mobile-sub-btn ${activeTextPreset === k ? 'active' : ''}`}
              onClick={() => selectPreset(k)}
            >
              {k}
            </button>
          ))}
          {mode === 'scale' && (
            <button
              className={`mobile-multi-btn ${scaleMultiSelectMode ? 'active' : ''}`}
              onClick={() => setScaleMultiSelectMode(p => !p)}
              title="Select multiple steps"
            ><Icon name="forms_add_on" /></button>
          )}
          {mode === 'scale' && visibleScaleSteps.map(step => {
            const isSelected = selectedScaleSteps.includes(step.key) || activeScaleStep === step.key
            return (
              <button
                key={step.key}
                className={`mobile-sub-btn ${isSelected ? 'active' : ''}`}
                onClick={() => {
                  if (scaleMultiSelectMode) {
                    if (!activeScaleStep) {
                      setActiveScaleStep(step.key)
                    } else if (step.key === activeScaleStep) {
                      const next = new Set(extraScaleSteps)
                      if (next.size > 0) {
                        const first = [...next][0]
                        setActiveScaleStep(first)
                        next.delete(first)
                        setExtraScaleSteps(next)
                      } else {
                        setActiveScaleStep(null)
                      }
                      setScaleStepRangeEnd(null)
                    } else {
                      setExtraScaleSteps(prev => {
                        const next = new Set(prev)
                        next.has(step.key) ? next.delete(step.key) : next.add(step.key)
                        return next
                      })
                    }
                  } else {
                    setActiveScaleStep(prev => prev === step.key ? null : step.key)
                    setScaleStepRangeEnd(null)
                    setExtraScaleSteps(new Set())
                    setActiveParaStyle(null)
                  }
                }}
              >
                {scaleMultiSelectMode && <span className={`mobile-sub-radio ${isSelected ? 'selected' : ''}`} />}
                {step.key}
              </button>
            )
          })}
          {mode === 'scale' && scalePairSizes.size > 0 && <span className="mobile-sub-divider" />}
          {mode === 'scale' && ['lg', 'base', 'sm', 'xs'].map(opt => {
            const key = `text-${opt}`
            return (
              <button
                key={opt}
                className={`mobile-sub-btn ${scalePairSizes.has(key) ? 'active' : ''}`}
                onClick={() => setScalePairSizes(prev => {
                  const next = new Set(prev)
                  next.has(key) ? next.delete(key) : next.add(key)
                  return next
                })}
              >
                {key}
              </button>
            )
          })}
        </div>
      )}

      {/* Sidebar */}
      <button
        className="sidebar-bumpout"
        style={{ left: desktopSidebarOpen ? 'var(--sidebar-width)' : '0' }}
        onClick={() => setDesktopSidebarOpen(p => !p)}
        title={desktopSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
      >
        {/* The house Chevron, rotated, not arrow_back_ios_new: a chevron is a chevron
            wherever it appears, and Material's has flat ends, a steeper angle and a 20px
            opsz floor. Material keeps the SYMBOLS -- pilcrow, aligns, reset, theme -- which
            are never asked to be 6px. */}
        <Chevron dir={-1} width={12} height={7}
          className={desktopSidebarOpen ? 'chev-left' : 'chev-right'} />
      </button>
      {!mobileSidebarOpen && (
        <button className="mobile-sidebar-lift-tab" onClick={() => setMobileSidebarOpen(true)}>
          <Icon name="keyboard_arrow_up" />
        </button>
      )}
      <aside className={`sidebar${mobileSidebarOpen ? '' : ' mobile-collapsed'}${desktopSidebarOpen ? '' : ' desktop-collapsed'}`}>
        <button className="mobile-sidebar-handle" onClick={() => setMobileSidebarOpen(false)}>
          <Chevron dir={-1} width={12} height={7} />
        </button>
        {/* Logo */}
        <div className="sidebar-logo">
          {SHOW_CLIENT_LOGO && clientSlug && clientSlug !== 'wordmark' ? (
            <ClientLogo slug={clientSlug} clientLabel={clientLabel} />
          ) : (
            <>
              <img src={logoGif} alt="Logo" className="logo-gif logo-gif--dark" />
              <img src={logoGifDark} alt="Logo" className="logo-gif logo-gif--light" />
              {clientLabel && clientSlug !== 'wordmark' && <span className="client-label">{clientLabel}</span>}
            </>
          )}
        </div>

        {/* Font upload — hidden when font is pre-selected via URL */}
        {!fontSlug && (
          <div className="sidebar-section">
            <input
              ref={fileInputRef}
              type="file"
              accept=".ttf,.otf,.woff,.woff2,.ttc"
              multiple
              style={{ display: 'none' }}
              onChange={e => { const add = uploadAddRef.current; uploadAddRef.current = false; groupFiles(e.target.files).then(g => loadFonts(g, add)) }}
            />
            <button
              className="upload-btn"
              onClick={e => { uploadAddRef.current = e.altKey; fileInputRef.current?.click() }}
            >
              {fontName ? (
                <>
                  <span className="upload-icon">↺</span>
                  <span className="upload-name">{fontName}</span>
                </>
              ) : (
                <>
                  <span className="upload-icon">+</span>
                  <span>Open Font</span>
                </>
              )}
            </button>
            {!fontName && (
              <p className="upload-hint">or drag & drop a font file</p>
            )}
          </div>
        )}

        <div className="sidebar-divider sidebar-divider-before-mode" />

        {/* Mode switcher */}
        <div className="sidebar-section sidebar-mode-section">
          <div className="section-label">Preview Mode</div>
          <div className="mode-group">
            {isCalcom && (
              <div className="mode-btn-row">
                <ModeBtn active={mode === 'calcom'} onClick={() => setMode('calcom')}>
                  <Icon name="calendar_month" /> cal.com/peer
                </ModeBtn>
                {fontName && mode === 'calcom' && (
                  <button
                    ref={calcomPanelBtnRef}
                    className={`align-btn styles-toggle-btn ${calcomPanelOpen ? 'active' : ''}`}
                    title="Type roles panel"
                    onClick={() => setCalcomPanelOpen(p => !p)}
                  >
                    <Icon name="discover_tune" />
                  </button>
                )}
              </div>
            )}
            {isCalcom && (
              <div className="mode-btn-row">
                <ModeBtn active={mode === 'coss'} onClick={() => setMode('coss')}>
                  <Icon name="calendar_month" /> booking events
                </ModeBtn>
                {fontName && mode === 'coss' && (
                  <button
                    ref={cossPanelBtnRef}
                    className={`align-btn styles-toggle-btn ${cossPanelOpen ? 'active' : ''}`}
                    title="Type roles panel"
                    onClick={() => setCossPanelOpen(p => !p)}
                  >
                    <Icon name="discover_tune" />
                  </button>
                )}
              </div>
            )}
            {isVercel && VERCEL_PREVIEWS.map(([m, icon, label]) => (
              <div key={m} className="mode-btn-row">
                <ModeBtn active={mode === m} onClick={() => setMode(m)}>
                  <Icon name={icon} /> {label}
                </ModeBtn>
                {fontName && mode === m && (
                  <button
                    ref={vercelPanelBtnRef}
                    className={`align-btn styles-toggle-btn ${vercelPanelOpen ? 'active' : ''}`}
                    title="Type roles panel"
                    onClick={() => setVercelPanelOpen(p => !p)}
                  >
                    <Icon name="discover_tune" />
                  </button>
                )}
              </div>
            ))}
            {isHarvey && (
              <div className="mode-btn-row">
                <ModeBtn active={mode === 'harvey'} onClick={() => setMode('harvey')}>
                  <Icon name="forum" /> Thread UI
                </ModeBtn>
                {fontName && mode === 'harvey' && harveyLock && (
                  <button
                    ref={harveyPanelBtnRef}
                    className={`align-btn styles-toggle-btn ${harveyPanelOpen ? 'active' : ''}`}
                    title="Type roles panel"
                    onClick={() => setHarveyPanelOpen(p => !p)}
                  >
                    <Icon name="discover_tune" />
                  </button>
                )}
              </div>
            )}
            <ModeBtn active={mode === 'big'} onClick={() => setMode('big')}>
              <Icon name="insert_text" /> Big Word
            </ModeBtn>
            <div className="mode-btn-row">
              <ModeBtn active={mode === 'paragraph'} onClick={() => setMode('paragraph')}>
                <Icon name="format_paragraph" /> Paragraph
              </ModeBtn>
              {fontName && mode === 'paragraph' && (
                <button
                  ref={stylesPanelBtnRef}
                  className={`align-btn styles-toggle-btn ${paraStylesPanelOpen ? 'active' : ''}`}
                  data-coin-spring
                  title="Styles panel"
                  onClick={() => setParaStylesPanelOpen(p => !p)}
                >
                  <Icon name="discover_tune" />
                </button>
              )}
            </div>
            <ModeBtn active={mode === 'ui'} onClick={() => setMode('ui')}>
              <Icon name="calendar_month" /> UI
            </ModeBtn>
            <div className="mode-btn-row">
              <ModeBtn active={mode === 'scale'} onClick={() => setMode('scale')}>
                <Icon name="text_fields" /> Type Scale
              </ModeBtn>
              {fontName && mode === 'scale' && (
                <button
                  ref={scalePanelBtnRef}
                  className={`align-btn styles-toggle-btn ${scaleStepsPanelOpen ? 'active' : ''}`}
                  title="Scale steps panel"
                  onClick={() => setScaleStepsPanelOpen(p => !p)}
                >
                  <Icon name="discover_tune" />
                </button>
              )}
            </div>
            <ModeBtn active={mode === 'glyphs'} onClick={() => setMode('glyphs')}>
              <Icon name="grid_view" /> Glyphs
            </ModeBtn>
          </div>
        </div>

        {/* Scale mode controls */}
        {mode === 'scale' && fontName && (
          <>
            <div className="sidebar-divider" />
            <div className="sidebar-section">
              <div className="section-label">Type Scale</div>
              <div className="slider-label">
                <span className="slider-label-left">
                  <span className="slider-label-text">Max xl tier</span>
                </span>
                <input
                  className="slider-number"
                  type="number"
                  min={1}
                  max={9}
                  step={1}
                  value={scaleMaxXl}
                  onChange={e => setScaleMaxXl(Math.min(9, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                />
              </div>
              <div className="section-label" style={{ marginTop: 4 }}>Body Pairing</div>
              <div className="scale-pair-seg">
                {['lg', 'base', 'sm', 'xs'].map(opt => {
                  const key = `text-${opt}`
                  const active = scalePairSizes.has(key)
                  return (
                    <button
                      key={opt}
                      className={`scale-pair-btn ${active ? 'active' : ''}`}
                      onClick={() => setScalePairSizes(prev => {
                        const next = new Set(prev)
                        next.has(key) ? next.delete(key) : next.add(key)
                        return next
                      })}
                    >
                      {key}
                    </button>
                  )
                })}
              </div>
            </div>
          </>
        )}

        <div className="sidebar-divider" />

        {/* Harvey: the scenario first, then the scoped role's typography. The role's
            face picks its weight (a static family's styles; a variable face's wght is
            on the axes below), and size, tracking and leading are the role's own. With
            no role scoped there is nothing to set: tap a role in the thread. */}
        {mode === 'harvey' && harveyLock && (() => {
          const role = effectiveHarveyRole
          const r = role && harveyRoles[role]
          const rFace = r && (faces.find(f => f.id === r.face) ?? activeFace)
          const rStyles = rFace?.styles ?? NO_STYLES
          const rWeight = r && (rStyles.some(st => st.key === r.weight) ? r.weight : defaultStyleKey(rStyles))
          const setRole = (field, value) => setHarveyRoles(prev => ({ ...prev, [role]: { ...prev[role], [field]: value } }))
          const d = role && DEFAULT_HARVEY_ROLES[role]
          const dirty = r && (r.size !== d.size || r.tracking !== d.tracking || r.leading !== d.leading || r.weight !== d.weight)
          return (
            <div className="sidebar-section">
              <div className="roman-italic-toggle harvey-scenario" role="group" aria-label="Scenario">
                {HARVEY_SCENARIOS.map(sc => (
                  <button
                    key={sc.id}
                    className={`roman-italic-btn${harveyScenario === sc.id ? ' active' : ''}`}
                    aria-label={sc.label}
                    aria-pressed={harveyScenario === sc.id}
                    title={sc.label}
                    onClick={() => setHarveyScenario(sc.id)}
                  >{sc.id}</button>
                ))}
              </div>
              {role && (<>
                <div className="typography-header">
                  <div className="section-label">
                    Typography
                    <button className="section-label-exit" onClick={() => setActiveHarveyRole(null)} title="Back to master">
                      {HARVEY_ROLE_LABELS[role]} ×
                    </button>
                  </div>
                  <div className="align-group">
                    <button
                      className={`align-btn ${dirty ? 'active' : 'reset-clean'}`}
                      title="Reset typography"
                      style={dirty ? {} : { pointerEvents: 'none' }}
                      onClick={() => setHarveyRoles(prev => ({ ...prev, [role]: { ...prev[role], size: d.size, tracking: d.tracking, leading: d.leading, weight: d.weight } }))}
                    ><Icon name="settings_backup_restore" /></button>
                  </div>
                </div>
                {rStyles.length >= 2 && (
                  <span className="wm-select-wrap">
                    <select className="wm-select" value={rWeight ?? ''} onChange={e => setRole('weight', e.target.value)} title="Style">
                      {rStyles.map(st => <option key={st.key} value={st.key}>{st.label}</option>)}
                    </select>
                    <Chevron dir={-1} width={12} height={7} />
                  </span>
                )}
                <SliderRow variant="track" label="size" value={r.size} min={8} max={72} step={1}
                  onChange={v => setRole('size', v)} />
                <SliderRow variant="track" label="tracking" value={r.tracking} min={-0.2} max={0.5} step={0.001}
                  onChange={v => setRole('tracking', v)} display={r.tracking.toFixed(3)} />
                <SliderRow variant="track" label="leading" value={r.leading} min={0.6} max={3} step={0.01}
                  onChange={v => setRole('leading', v)} display={r.leading.toFixed(2)} />
              </>)}
            </div>
          )
        })()}

        {/* Typography controls */}
        {mode !== 'calcom' && !VERCEL_MODES.has(mode) && mode !== 'harvey' && (
        <div className="sidebar-section">
          <div className="typography-header">
            <div className="section-label">
              Typography
              {effectiveParaStyle && activeParaStyle && (
                <span className="section-label-sub">
                  {activeParaStyle === 'p' ? 'P' : activeParaStyle.toUpperCase()}
                </span>
              )}
            </div>
            {mode !== 'scale' && (
            <div className="align-group">
              {(() => {
                const isDirty = effectiveParaStyle
                  ? paraStyles[effectiveParaStyle].size !== DEFAULT_PARA_STYLES[effectiveParaStyle].size ||
                    paraStyles[effectiveParaStyle].tracking !== DEFAULT_PARA_STYLES[effectiveParaStyle].tracking ||
                    paraStyles[effectiveParaStyle].leading !== DEFAULT_PARA_STYLES[effectiveParaStyle].leading ||
                    paraStyles[effectiveParaStyle].align !== DEFAULT_PARA_STYLES[effectiveParaStyle].align ||
                    paraStyles[effectiveParaStyle].swissRag || paraStyles[effectiveParaStyle].hyphenate ||
                    paraStyles[effectiveParaStyle].face != null
                  : (phoneBig ? bigManual : fontSize !== 200) || letterSpacing !== 0 || lineHeight !== 1.1 || textAlign !== 'left'
                // Fitting counts as typography: a rag or a spent budget is a change to
                // the setting, so it lights the reset and clears with it. The rag and the
                // alignment are the STYLE's now and are counted above; the bands here are
                // the font's, and clearing them is a document-wide act either way.
                const fitDirty =
                  Object.keys(FIT_DEFAULTS).some(k => JSON.stringify(fit[k]) !== JSON.stringify(FIT_DEFAULTS[k]))
                return (
                  <button
                    className={`align-btn ${isDirty || fitDirty ? 'active' : 'reset-clean'}`}
                    title="Reset typography"
                    style={isDirty || fitDirty ? {} : { pointerEvents: 'none' }}
                    onClick={() => {
                      if (effectiveParaStyle) {
                        // The level's own face goes with its numbers (the defaults' face is
                        // null), and that is a face action, so ⌘Z can bring it back.
                        if (paraStyles[effectiveParaStyle].face != null) pushFaceHistory()
                        setParaStyles(prev => ({
                          ...prev,
                          [effectiveParaStyle]: { ...prev[effectiveParaStyle], ...DEFAULT_PARA_STYLES[effectiveParaStyle] }
                        }))
                      } else {
                        setFontSize(200)
                        setBigManual(false)
                        setLetterSpacing(0)
                        setLineHeight(1.1)
                        setTextAlign('left')
                      }
                      setFit(FIT_DEFAULTS)
                    }}
                  ><Icon name="settings_backup_restore" /></button>
                )
              })()}
              {/* In paragraph mode alignment belongs to the SELECTED style, the same as
                  its size does; everywhere else there is one block of text and one
                  alignment. */}
              <AlignmentButtons
                value={effectiveParaStyle ? paraStyles[effectiveParaStyle].align : textAlign}
                onChange={a => effectiveParaStyle ? setScopedField('align', a) : setTextAlign(a)} />
            </div>
            )}
          </div>
          {scopedIsFamily && (
            <span className="wm-select-wrap">
            <select
              className="wm-select"
              value={scopedWeight ?? ''}
              onChange={e => setScopedWeight(e.target.value)}
              title="Style"
            >
              {scopedStyles.map(s => (
                <option key={s.key} value={s.key}>{s.label}</option>
              ))}
            </select>
              {/* The HOUSE chevron, not keyboard_arrow_down: Material's has flat ends and a
      steeper angle than the stepper chevrons beside the numbers, and those are
      the ones that have to be right. See shared/src/Chevron.tsx. */}
  <Chevron dir={-1} width={12} height={7} />
            </span>
          )}
          {(controlItalicFace || levelAxes.some(a => a.tag === 'ital')) && (() => {
            const italAxis = levelAxes.find(a => a.tag === 'ital')
            // Another face's ital is the level's, like the rest of its axes.
            const setItal = v => levelFace
              ? setParaStyles(prev => ({ ...prev, [styleScope]: { ...prev[styleScope], axisOverrides: { ...prev[styleScope].axisOverrides, ital: v } } }))
              : setAxisValues(prev => ({ ...prev, ital: v }))
            return (
              <div className="roman-italic-toggle">
                <button
                  className={`roman-italic-btn${!scopedItalic ? ' active' : ''}`}
                  onClick={() => {
                    setScopedItalic(false)
                    if (italAxis) setItal(italAxis.min ?? 0)
                  }}
                >Roman</button>
                <button
                  className={`roman-italic-btn${scopedItalic ? ' active' : ''}`}
                  onClick={() => {
                    setScopedItalic(true)
                    if (italAxis) setItal(italAxis.max ?? 1)
                  }}
                >Italic</button>
              </div>
            )
          })()}
          {/* The ss04/ss05 stylistic-set toggles lived here — built for ShopBop
              (SB Romie), removed with that font. There is no app-wide UI for
              stylistic sets or character variants, so nothing is exposed here.
              The featureStr/paraStyles ss04/ss05 plumbing is still in place if
              a real one is ever built. */}
          {ttcFonts.length > 1 && (
            <span className="wm-select-wrap">
            <select
              className="wm-select"
              value={ttcIndex}
              onChange={e => selectTTCFont(Number(e.target.value))}
            >
              {ttcFonts.map((name, i) => (
                <option key={i} value={i}>{name}</option>
              ))}
            </select>
              {/* The HOUSE chevron, not keyboard_arrow_down: Material's has flat ends and a
      steeper angle than the stepper chevrons beside the numbers, and those are
      the ones that have to be right. See shared/src/Chevron.tsx. */}
  <Chevron dir={-1} width={12} height={7} />
            </span>
          )}
          {controlInstances.length > 0 && (() => {
            const currentCoords = effectiveScaleStep
              ? { ...axisValues, ...scaleAxisOverrides[effectiveScaleStep] }
              : effectiveParaStyle
              ? { ...controlBase, ...paraStyles[effectiveParaStyle].axisOverrides }
              : axisValues
            const activeInst = controlInstances.find(inst =>
              levelAxes.every(a => (currentCoords[a.tag] ?? a.defaultVal) === inst.coordinates[a.tag])
            )
            const applyInstance = (name) => {
              const inst = controlInstances.find(i => i.name === name)
              if (!inst) return
              if (effectiveScaleStep) {
                setScaleAxisOverrides(prev => {
                  const next = { ...prev }
                  selectedScaleSteps.forEach(k => { next[k] = { ...inst.coordinates } })
                  return next
                })
              } else if (effectiveParaStyle) {
                setParaStyles(prev => ({
                  ...prev,
                  [effectiveParaStyle]: { ...prev[effectiveParaStyle], axisOverrides: { ...inst.coordinates } }
                }))
              } else {
                setAxisValues({ ...inst.coordinates })
              }
            }
            return (
              <span className="wm-select-wrap">
              <select
                className="wm-select"
                value={activeInst?.name ?? ''}
                onChange={e => applyInstance(e.target.value)}
              >
                {!activeInst && <option value="" disabled>—</option>}
                {controlInstances.map(inst => (
                  <option key={inst.name} value={inst.name}>{inst.name}</option>
                ))}
              </select>
                {/* The HOUSE chevron, not keyboard_arrow_down: Material's has flat ends and a
      steeper angle than the stepper chevrons beside the numbers, and those are
      the ones that have to be right. See shared/src/Chevron.tsx. */}
  <Chevron dir={-1} width={12} height={7} />
              </span>
            )
          })()}
          {/* Size/Tracking/Leading are per-step in Type Scale, so hide them there */}
          {(mode === 'paragraph' || mode === 'scale') && (
            <SliderRow variant="track"
              label="measure"
              value={measure}
              min={120}
              max={measureMax}
              step={1}
              suffix="px"
              display={measure}
              onChange={setMeasure}
            />
          )}
          {mode !== 'scale' && (<>
          {effectiveParaStyle ? (
            <SliderRow variant="track"
              label="size"
              value={paraStyles[effectiveParaStyle].size}
              min={8}
              max={400}
              step={1}
              lockedAbove={effectiveParaStyle === 'p' ? paraComfortableMax : undefined}
              onChange={v => {
                const capped = effectiveParaStyle === 'p' ? Math.min(v, paraComfortableMax) : v
                setParaStyles(prev => ({ ...prev, [effectiveParaStyle]: { ...prev[effectiveParaStyle], size: capped } }))
              }}
            />
          ) : (
            <SliderRow variant="track"
              label="size"
              value={bigSize}
              min={8}
              max={400}
              step={1}
              onChange={v => { setFontSize(v); if (phoneBig) setBigManual(true) }}
            />
          )}
          {effectiveParaStyle ? (
            <SliderRow variant="track"
              label="tracking"
              value={paraStyles[effectiveParaStyle].tracking}
              min={-0.2}
              max={0.5}
              step={0.001}
              onChange={v => setParaStyles(prev => ({ ...prev, [effectiveParaStyle]: { ...prev[effectiveParaStyle], tracking: v } }))}
              display={paraStyles[effectiveParaStyle].tracking.toFixed(3)}
            />
          ) : (
            <SliderRow variant="track"
              label="tracking"
              value={letterSpacing}
              min={-0.2}
              max={0.5}
              step={0.001}
              onChange={setLetterSpacing}
              display={letterSpacing.toFixed(3)}
            />
          )}
          {mode === 'paragraph' && (
            <>
              <FittingControls
                value={fit}
                onChange={setFit}
                mode={fittingMode(paraStyles[effectiveParaStyle].align, paraStyles[effectiveParaStyle].swissRag)}
                swissRag={paraStyles[effectiveParaStyle].swissRag}
                onSwissRag={on => setScopedField('swissRag', on)}
                hyphenate={paraStyles[effectiveParaStyle].hyphenate}
                onHyphenate={on => setScopedField('hyphenate', on)}
                widthAxis={variationAxes.some(a => a.tag === 'wdth')}
              />
            </>
          )}
          {effectiveParaStyle ? (
            <SliderRow variant="track"
              label="leading"
              value={paraStyles[effectiveParaStyle].leading}
              min={0.6}
              max={3}
              step={0.01}
              onChange={v => setParaStyles(prev => ({ ...prev, [effectiveParaStyle]: { ...prev[effectiveParaStyle], leading: v } }))}
              display={paraStyles[effectiveParaStyle].leading.toFixed(2)}
            />
          ) : (
            <SliderRow variant="track"
              label="leading"
              value={lineHeight}
              min={0.6}
              max={3}
              step={0.01}
              onChange={setLineHeight}
              display={lineHeight.toFixed(2)}
            />
          )}
          </>)}
        </div>
        )}

        {/* Variable font axes */}
        {controlAxes.length > 0 && (
          <>
            <div className="sidebar-divider" />
            <div className="sidebar-section">
              <div className="typography-header">
                <div className={`section-label${otherFace ? ' section-label--face' : ''}`}>
                  Variable Axes
                  {/* In ¶ the level, and when the level draws in another face, whose axes these are. */}
                  {mode === 'paragraph' && (activeParaStyle || otherFace) && (
                    <span className="section-label-sub">{effectiveParaStyle === 'p' ? 'P' : effectiveParaStyle.toUpperCase()}</span>
                  )}
                  {otherFace && <span className="section-label-sub section-label-sub--face" title={otherFace.familyLabel}>{otherFace.familyLabel}</span>}
                  {effectiveScaleStep && (
                    <button className="section-label-exit" onClick={() => { setActiveScaleStep(null); setScaleStepRangeEnd(null); setExtraScaleSteps(new Set()) }}>
                      {selectedScaleSteps.length > 1 ? `${selectedScaleSteps.length} steps` : effectiveScaleStep} ×
                    </button>
                  )}
                  {mode === 'scale' && effectiveParaStyle && (
                    <button className="section-label-exit" onClick={() => setActiveParaStyle(null)}>
                      {effectiveParaStyle === 'p' ? 'Para' : effectiveParaStyle.toUpperCase()} ×
                    </button>
                  )}
                  {effectiveCalcomRole && (
                    <button className="section-label-exit" onClick={() => setActiveCalcomRole(null)} title="Back to master">
                      {CALCOM_ROLE_LABELS[effectiveCalcomRole]} ×
                    </button>
                  )}
                  {effectiveCossRole && (
                    <button className="section-label-exit" onClick={() => setActiveCossRole(null)} title="Back to master">
                      {COSS_ROLE_LABELS[effectiveCossRole]} ×
                    </button>
                  )}
                  {effectiveVercelRole && (
                    <button className="section-label-exit" onClick={() => setActiveVercelRole(null)} title="Back to master">
                      {VERCEL_ROLE_LABELS[effectiveVercelRole]} ×
                    </button>
                  )}
                  {effectiveHarveyRole && (
                    <button className="section-label-exit" onClick={() => setActiveHarveyRole(null)} title="Back to master">
                      {HARVEY_ROLE_LABELS[effectiveHarveyRole]} ×
                    </button>
                  )}
                </div>
                {(() => {
                  const axesDirty = effectiveScaleStep
                    ? JSON.stringify(scaleAxisOverrides[effectiveScaleStep]) !== JSON.stringify(DEFAULT_SCALE_AXIS_OVERRIDES[effectiveScaleStep])
                    : levelFace
                    ? levelFace.axes.some(a => (paraStyles[effectiveParaStyle].axisOverrides[a.tag] ?? controlBase[a.tag]) !== controlBase[a.tag])
                    : effectiveParaStyle
                    ? JSON.stringify(paraStyles[effectiveParaStyle].axisOverrides) !== JSON.stringify(DEFAULT_PARA_STYLES[effectiveParaStyle].axisOverrides)
                    : effectiveCalcomRole
                    ? JSON.stringify(calcomRoles[effectiveCalcomRole].axisOverrides) !== JSON.stringify(DEFAULT_CALCOM_ROLES[effectiveCalcomRole].axisOverrides)
                    : effectiveCossRole
                    ? JSON.stringify(cossRoles[effectiveCossRole].axisOverrides) !== JSON.stringify(DEFAULT_COSS_ROLES[effectiveCossRole].axisOverrides)
                    : effectiveVercelRole
                    ? JSON.stringify(vercelRoles[effectiveVercelRole].axisOverrides) !== JSON.stringify(DEFAULT_VERCEL_ROLES[effectiveVercelRole].axisOverrides)
                    : effectiveHarveyRole
                    ? JSON.stringify(harveyRoles[effectiveHarveyRole].axisOverrides) !== JSON.stringify(DEFAULT_HARVEY_ROLES[effectiveHarveyRole].axisOverrides)
                    : variationAxes.some(a => axisValues[a.tag] !== axisDefaults(variationAxes)[a.tag])
                  return (
                    <button
                      className={`align-btn ${axesDirty ? 'active' : 'reset-clean'}`}
                      title="Reset axes"
                      style={axesDirty ? {} : { pointerEvents: 'none' }}
                      onClick={() => {
                        if (effectiveScaleStep) {
                          setScaleAxisOverrides(prev => {
                            const next = { ...prev }
                            selectedScaleSteps.forEach(k => { next[k] = { ...DEFAULT_SCALE_AXIS_OVERRIDES[k] } })
                            return next
                          })
                        } else if (levelFace) {
                          // Another face's level starts from that face's defaults: nothing over them.
                          setParaStyles(prev => ({ ...prev, [effectiveParaStyle]: { ...prev[effectiveParaStyle], axisOverrides: {} } }))
                        } else if (effectiveParaStyle) {
                          setParaStyles(prev => ({
                            ...prev,
                            [effectiveParaStyle]: { ...prev[effectiveParaStyle], axisOverrides: { ...DEFAULT_PARA_STYLES[effectiveParaStyle].axisOverrides } }
                          }))
                        } else if (effectiveCalcomRole) {
                          setCalcomRoles(prev => ({
                            ...prev,
                            [effectiveCalcomRole]: { ...prev[effectiveCalcomRole], axisOverrides: { ...DEFAULT_CALCOM_ROLES[effectiveCalcomRole].axisOverrides } }
                          }))
                        } else if (effectiveCossRole) {
                          setCossRoles(prev => ({
                            ...prev,
                            [effectiveCossRole]: { ...prev[effectiveCossRole], axisOverrides: { ...DEFAULT_COSS_ROLES[effectiveCossRole].axisOverrides } }
                          }))
                        } else if (effectiveVercelRole) {
                          setVercelRoles(prev => ({
                            ...prev,
                            [effectiveVercelRole]: { ...prev[effectiveVercelRole], axisOverrides: { ...DEFAULT_VERCEL_ROLES[effectiveVercelRole].axisOverrides } }
                          }))
                        } else if (effectiveHarveyRole) {
                          setHarveyRoles(prev => ({
                            ...prev,
                            [effectiveHarveyRole]: { ...prev[effectiveHarveyRole], axisOverrides: { ...DEFAULT_HARVEY_ROLES[effectiveHarveyRole].axisOverrides } }
                          }))
                        } else {
                          // The same defaults the font loaded with (axisDefaults): opsz parked on
                          // 'auto', not the font's own default. Reset used to hand back the fvar
                          // value -- 9 for Cal Sans -- so "reset" pinned an axis the load left free.
                          setAxisValues(axisDefaults(variationAxes))
                        }
                      }}
                    ><Icon name="settings_backup_restore" /></button>
                  )
                })()}
              </div>
              {controlAxes.map(axis => {
                const val = effectiveScaleStep
                  ? (scaleAxisOverrides[effectiveScaleStep]?.[axis.tag] ?? controlBase[axis.tag] ?? axis.defaultVal)
                  : effectiveParaStyle
                  ? (paraStyles[effectiveParaStyle].axisOverrides[axis.tag] ?? controlBase[axis.tag] ?? axis.defaultVal)
                  : effectiveCalcomRole
                  ? (calcomRoles[effectiveCalcomRole].axisOverrides[axis.tag] ?? controlBase[axis.tag] ?? axis.defaultVal)
                  : effectiveCossRole
                  ? (cossRoles[effectiveCossRole].axisOverrides[axis.tag] ?? controlBase[axis.tag] ?? axis.defaultVal)
                  : effectiveVercelRole
                  ? (vercelRoles[effectiveVercelRole].axisOverrides[axis.tag] ?? controlBase[axis.tag] ?? axis.defaultVal)
                  : effectiveHarveyRole
                  ? (harveyRoles[effectiveHarveyRole].axisOverrides[axis.tag] ?? controlBase[axis.tag] ?? axis.defaultVal)
                  : (mode === 'scale' && axis.tag === 'opsz')
                  ? (() => { const v = scaleAxisOverrides[TAILWIND_SCALE[0].key]?.opsz ?? 'auto'; return TAILWIND_SCALE.every(s => (scaleAxisOverrides[s.key]?.opsz ?? 'auto') === v) ? v : 'auto' })()
                  : (axisValues[axis.tag] ?? axis.defaultVal)
                const autoOpszSize = effectiveScaleStep
                  ? (TAILWIND_SCALE.find(s => s.key === effectiveScaleStep)?.pxSize ?? fontSize)
                  : effectiveCalcomRole
                  ? calcomRoles[effectiveCalcomRole].size
                  : effectiveCossRole
                  ? cossRoles[effectiveCossRole].size
                  : effectiveVercelRole
                  ? vercelRoles[effectiveVercelRole].size
                  : effectiveHarveyRole
                  ? harveyRoles[effectiveHarveyRole].size
                  : effectiveParaStyle
                  ? paraStyles[effectiveParaStyle].size
                  : bigSize
                // What opsz auto renders: the browser takes the optical size from font-size in CSS px
                // and clamps it to the axis. Unpinning writes THAT number, not the size -- 200px on an
                // 8-45 axis is opsz 45 (wm-primitives#9).
                const autoOpszValue = Math.min(axis.max, Math.max(axis.min, autoOpszSize))
                return (
                  <SliderRow variant="track"
                    key={axis.tag}
                    label={titleCaseAxis(axis.name)}
                    tag={axis.tag}
                    value={val}
                    min={axis.min}
                    max={axis.max}
                    step={axis.tag === 'opsz' ? 0.25 : (axis.max - axis.min) > 10 ? 1 : 0.01}
                    onChange={v => {
                      if (effectiveScaleStep) {
                        setScaleAxisOverrides(prev => {
                          const next = { ...prev }
                          selectedScaleSteps.forEach(k => { next[k] = { ...next[k], [axis.tag]: v } })
                          return next
                        })
                      } else if (effectiveParaStyle) {
                        setParaStyles(prev => ({
                          ...prev,
                          [effectiveParaStyle]: { ...prev[effectiveParaStyle], axisOverrides: { ...prev[effectiveParaStyle].axisOverrides, [axis.tag]: v } }
                        }))
                      } else if (effectiveCalcomRole) {
                        setCalcomRoles(prev => ({
                          ...prev,
                          [effectiveCalcomRole]: { ...prev[effectiveCalcomRole], axisOverrides: { ...prev[effectiveCalcomRole].axisOverrides, [axis.tag]: v } }
                        }))
                      } else if (effectiveCossRole) {
                        setCossRoles(prev => ({
                          ...prev,
                          [effectiveCossRole]: { ...prev[effectiveCossRole], axisOverrides: { ...prev[effectiveCossRole].axisOverrides, [axis.tag]: v } }
                        }))
                      } else if (effectiveVercelRole) {
                        setVercelRoles(prev => ({
                          ...prev,
                          [effectiveVercelRole]: { ...prev[effectiveVercelRole], axisOverrides: { ...prev[effectiveVercelRole].axisOverrides, [axis.tag]: v } }
                        }))
                      } else if (effectiveHarveyRole) {
                        setHarveyRoles(prev => ({
                          ...prev,
                          [effectiveHarveyRole]: { ...prev[effectiveHarveyRole], axisOverrides: { ...prev[effectiveHarveyRole].axisOverrides, [axis.tag]: v } }
                        }))
                      } else if (mode === 'scale' && axis.tag === 'opsz') {
                        setScaleAxisOverrides(prev => {
                          const next = { ...prev }
                          TAILWIND_SCALE.forEach(s => { next[s.key] = { ...next[s.key], opsz: v } })
                          return next
                        })
                      } else {
                        setAxisValues(prev => ({ ...prev, [axis.tag]: v }))
                      }
                    }}
                    allowAuto={axis.tag === 'opsz'}
                    autoValue={axis.tag === 'opsz' ? autoOpszValue : undefined}
                    display={axis.tag === 'opsz' && val === 'auto' ? 'auto' : Math.round(val)}
                  />
                )
              })}
            </div>
          </>
        )}

        {/* Glyph set tabs — only shown in glyphs mode */}
        {mode === 'glyphs' && (
          <>
            <div className="sidebar-divider" />
            <div className="sidebar-section">
              <div className="section-label">Glyph Set</div>
              <div className="glyph-set-group">
                {Object.keys(glyphSets).map(k => (
                  <button
                    key={k}
                    className={`glyph-set-btn ${activeGlyphKey === k ? 'active' : ''}`}
                    onClick={() => setActiveGlyphSet(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        {/* Copyright footer */}
        <div className="sidebar-footer">
          {fontVersion && <div className="font-version">v{fontVersion}</div>}
          {clientSlug && clientSlug !== 'wordmark'
            ? `\u00A9${new Date().getFullYear()} ${clientLabel}, courtesy of WORDMARK. Please do not distribute without approval and understanding of IP holder.`
            : `\u00A9${new Date().getFullYear()} WORDMARK.`
          }
        </div>
      </aside>

      {/* Desktop preset bar — top-left of preview, paragraph mode only */}
      {fontName && mode === 'paragraph' && (
        <div className="preview-preset-bar wm-chip-row">
          {Object.keys(TEXT_PRESETS).map(k => (
            <button
              key={k}
              className={`wm-chip${activeTextPreset === k ? ' on' : ''}`}
              data-label={k}
              aria-pressed={activeTextPreset === k}
              onClick={() => selectPreset(k)}
            >
              <span>{k}</span>
            </button>
          ))}
        </div>
      )}

      {/* Main preview area */}
      {/* Inline-emphasis bubble — shared wm-primitives component; labels use the font's real italic/bold */}
      <InlineEmphasisBubble
        selector=".para-block, .scale-row-text, .scale-pair-text"
        italicLabelStyle={inlineStyle('p', 'italic')}
        boldLabelStyle={inlineStyle('p', 'bold')}
      />

      <main className="preview-area" ref={previewAreaRef}>
        {/* A tile is "pick a face"; the scope decides what that does (pickFace). A coin
            dragged off a tile names its scope itself -- a level, a scale step, a role: the
            same write as pickFace's, to the one it was dropped on. The ¶ styles button
            opens under it. */}
        <FacePalette
          faces={faces}
          look={PALETTE_OVERRIDE ?? routeEntry?.palette?.[mode] ?? 'strip'}
          activeFaceId={activeFaceId}
          assignedId={scopeFaceId}
          onPick={pickFace}
          onPickAll={pickAll}
          onAdd={files => groupFiles(files).then(g => loadFonts(g, true))}
          onRemove={removeFace}
          onDropFace={(face, { level, step, role }) => {
            pushFaceHistory()
            if (level) setParaStyles(prev => ({ ...prev, [level]: { ...prev[level], face: face.id } }))
            else if (step) setScaleFaces(prev => ({ ...prev, [step]: face.id }))
            else setRoleFace(mode === 'coss' ? setCossRoles : VERCEL_MODES.has(mode) ? setVercelRoles : mode === 'harvey' ? setHarveyRoles : setCalcomRoles, role, face.id)
          }}
          onSpring={() => setParaStylesPanelOpen(true)}
        />
        {/* .stage-zoom: the theme stack's zoom target, round every mode's specimen and
            nothing else (the face palette's anchor stays outside it). One box that never
            remounts, because zoomControl.js resolves its target once. No box on desktop
            (display: contents) -- it only becomes one under .has-theme-stack (App.css). */}
        <div className="stage-zoom">
        {!fontName && (
          <div className="empty-state">
            <img src={logoGif} alt="Logo" className="empty-logo" />
            <p className="empty-hint">Open a font file to begin proofing</p>
          </div>
        )}

        {mode === 'calcom' && (
          <CalcomPreview key={activeFaceId} roleStyle={roleStyle} activeRole={activeCalcomRole} onRoleClick={setActiveCalcomRole}
            abVariant={abVariant}
            abVars={abVariant && {
              // The variant's face is the active one (applyAbVariant): Inter for A, the route's font for B.
              '--ab-family': fontFace ? `"${fontFace.family}"` : 'sans-serif',
              // No wght here: weight rides font-weight so the cap, the pill and the toggle
              // carry the same weight in both variants instead of B's being pinned.
              '--ab-fvs': abVariant === 'a' ? 'normal' : Object.entries(AB_CALSANS_AXES).filter(([t, v]) => v !== 'auto' && t !== 'wght').map(([t, v]) => `"${t}" ${v}`).join(', '),
            }} />
        )}

        {mode === 'coss' && (
          <CossPreview key={activeFaceId} roleStyle={cossRoleStyle} activeRole={activeCossRole} onRoleClick={setActiveCossRole} />
        )}

        {fontName && VERCEL_MODES.has(mode) && (() => {
          const Preview = { vercelNew: VercelNewProjectPreview, vercelDocs: VercelDocsPreview, vercelMarket: VercelMarketplacePreview }[mode]
          return <Preview key={activeFaceId} roleStyle={vercelRoleStyle} activeRole={activeVercelRole} onRoleClick={setActiveVercelRole} />
        })()}

        {fontName && mode === 'harvey' && (
          harveyLock
            ? <harveyLock.Preview key={activeFaceId} roleStyle={harveyRoleStyle} activeRole={activeHarveyRole} onRoleClick={setActiveHarveyRole} scenario={harveyScenario} />
            : <LockGate onUnlock={unlockHarvey} ready={!!lockedUrl('harvey')} />
        )}

        {fontName && mode === 'ui' && (
          /* --ui-font is the HOST's interface face ('Face', Cal Sans) and the board's tabs,
             toggle groups and inputs read it (UiKitBoard.css) -- which is right in ReCal,
             where the board IS the house UI, and wrong here, where the board exists to
             show the uploaded face doing that job. Repointed on the wrapper so every
             word in the board is the specimen; the chrome outside keeps 'Face'. */
          <div className="preview-ui" style={{ '--ui-font': previewStyle.fontFamily }}>
            <Suspense fallback={<div className="preview-ui-loading">Loading UI kit…</div>}>
              <UiPreview
                /* only the font IDENTITY — NOT the proofing size/leading/tracking,
                   which would otherwise be inherited by the UI kit and blow up every
                   inline element's line box (the kit sets its own type sizes) */
                fontStyle={{
                  fontFamily: previewStyle.fontFamily,
                  fontVariationSettings,
                  fontFeatureSettings: proofFeatureSettings,
                  fontStyle,
                  fontOpticalSizing: previewStyle.fontOpticalSizing,
                }}
                weight={Number(axisValues.wght) || 400}
                boldWeight={Math.min(900, (Number(axisValues.wght) || 400) + 300)}
                topInset={uiTopInset}
              />
            </Suspense>
          </div>
        )}

        {fontName && mode === 'big' && (
          <div className="preview-big">
            <div
              ref={bigEditorCallback}
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              className="editable-big edit-rail"
              style={previewStyle}
              /* an edit hands the size back to the fit (phone), and re-fits now: a typed line
                 break leaves textContent as it was, so no state change would catch it */
              onInput={e => { setBigText(e.currentTarget.textContent); setBigManual(false); fitBigRef.current?.() }}
            />
          </div>
        )}

        {fontName && mode === 'paragraph' && (
          <div className="preview-paragraph" style={{ maxWidth: `${measure}px` }}>
              {blocks.map((block, i) => (
                /* The rail is a SIBLING of the editable element, not a child: anything
                   inside a contentEditable is counted by the caret helpers and is
                   typeable. The wrapper is what the rail is positioned against. */
                <div className="para-block-wrap" key={block.id}>
                {focusedBlockId === block.id && (
                  <BlockStyleRail
                    value={block.type}
                    onChange={k => {
                      setBlocks(prev => prev.map(x => x.id === block.id ? { ...x, type: k } : x))
                      requestAnimationFrame(() => blockRefs.current[block.id]?.focus())
                    }}
                  />
                )}
                <EditableTextBlock
                  value={block.text}
                  focused={focusedBlockId === block.id}
                  onFocusChange={f => setFocusedBlockId(cur => f ? block.id : (cur === block.id ? null : cur))}
                  onCommit={t => setBlocks(prev => prev.map(x => x.id === block.id ? { ...x, text: t } : x))}
                  className={`para-block para-block--${block.type} edit-rail${activeParaStyle === block.type ? ' edit-rail--target' : ''}`}
                  style={blockStyle(block.type)}
                  innerRef={el => { if (el) blockRefs.current[block.id] = el; else delete blockRefs.current[block.id] }}
                  onInput={e => handleBlockInput(block.id, e)}
                  onKeyDown={e => handleBlockKeyDown(block.id, e)}
                  render={v => {
                    const inline = renderInline(v, inlineStyle(block.type, 'italic'), inlineStyle(block.type, 'bold'))
                    // A marked-up block used to fall back to browser flow here, because a
                    // fitted line was one span and a span cannot carry italic in its
                    // middle. Lines are runs now, so emphasis and fitting coexist and the
                    // only thing that opts out is fitting being off.
                    const blockOpts = fitOptsFor(block.type)
                    if (blockOpts.mode === 'off') return inline
                    return (
                      <FittedParagraph
                        text={v}
                        opts={blockOpts}
                        indentPx={i === 0 ? fit.firstIndent : blockOpts.indent}
                        runStyle={kind => inlineStyle(block.type, kind)}
                        fallback={inline}
                      />
                    )
                  }}
                />
                </div>
              ))}
              {/* The tail of a part-loaded work fades instead of stopping dead, so the
                  cut reads as "more of this" rather than the end of the specimen. The
                  gradient is an overlay, not a mask: the text under it stays clickable
                  and editable, which a mask would have taken away. */}
              <SpecimenNav
                more={!!spec && spec.loaded < specimenChunks(spec.slug)}
                onMore={readMore}
                nextLabel={nextPreset()}
                onNext={() => selectPreset(nextPreset())}
              />
          </div>
        )}

        {fontName && mode === 'scale' && (() => {
          return (
            <div ref={scaleGuardRef} className="preview-scale" style={{ maxWidth: `${measure}px` }}>
              {visibleScaleSteps.map(step => (
                <div
                  key={step.key}
                  data-step={step.key}
                  className={`scale-row${selectedScaleSteps.includes(step.key) || activeScaleStep === step.key ? ' scale-row--selected' : ''}`}
                  onClick={() => {
                    setActiveScaleStep(k => k === step.key ? null : step.key)
                    setScaleStepRangeEnd(null)
                    setExtraScaleSteps(new Set())
                    setActiveParaStyle(null)
                  }}
                >
                  <div className="scale-row-meta">
                    <span className="scale-row-tag">
                      {step.key}
                      {scalePairSteps.length > 0 && (
                        <span className="scale-row-with">
                          {' with '}
                          {scalePairSteps.map(p => p.key).join(', ')}
                        </span>
                      )}
                    </span>
                    <span className="scale-row-px">
                      {step.pxSize}px
                      {scalePairSteps.length > 0 && (
                        <span> / {scalePairSteps.map(p => `${p.pxSize}px`).join(', ')}</span>
                      )}
                    </span>
                  </div>
                  <div
                    ref={el => {
                      if (el) {
                        scaleRowRefs.current[step.key] = el
                        if (!el.textContent) el.textContent = scaleLabelText
                      } else {
                        delete scaleRowRefs.current[step.key]
                      }
                    }}
                    contentEditable
                    suppressContentEditableWarning
                    spellCheck={false}
                    className="scale-row-text edit-rail"
                    style={scaleStepStyle(step)}
                    onInput={e => handleScaleLabelInput(step.key, e)}
                    onClick={e => e.stopPropagation()}
                  />
                  {scalePairSteps.map(pairStep => {
                    const clamped = scaleBaseClampPx != null ? Math.min(pairStep.pxSize, scaleBaseClampPx) : null
                    const effective = clamped != null && clamped < pairStep.pxSize ? clamped : null
                    return (
                      <div
                        key={pairStep.key}
                        ref={el => {
                          const refKey = `${step.key}__${pairStep.key}`
                          if (el) {
                            scalePairRefs.current[refKey] = el
                            if (!el.textContent) el.textContent = scalePairText
                          } else {
                            delete scalePairRefs.current[refKey]
                          }
                        }}
                        contentEditable
                        suppressContentEditableWarning
                        spellCheck={false}
                        className="scale-pair-text edit-rail"
                        data-pair-size={pairStep.key}
                        style={scaleStepStyle(pairStep, effective)}
                        onInput={e => handleScalePairInput(`${step.key}__${pairStep.key}`, e)}
                        onClick={e => e.stopPropagation()}
                      />
                    )
                  })}
                </div>
              ))}
            </div>
          )
        })()}

        {fontName && mode === 'glyphs' && (
          <div className="preview-glyphs">
            {glyphMatchUnavailable && (
              <div className="glyph-match-note">
                Showing every glyph in the set. To trim this to the characters this font actually contains, import an uncompressed <strong>.ttf</strong> or <strong>.otf</strong>.
              </div>
            )}
            <GlyphPicker
              groups={[{
                label: activeGlyphKey,
                // explicit cells: Miscellaneous entries are ◌-composites (multi-codepoint),
                // so the chars-string shorthand would split them; filter app-side.
                // "All" = the font's OWN cmap, fully enumerated — curated sets are
                // hand-picked subsets for quick browsing.
                cells: (activeGlyphKey === 'All' && supportedRanges
                  ? enumerateCmap(supportedRanges)
                  : glyphSets[activeGlyphKey].filter(g => isSupported(g, supportedRanges, g.charCodeAt(0) === 0x25CC))
                ).map(ch => ({ ch })),
              }]}
              fontFamily={previewStyle.fontFamily}
              fontVariationSettings={fontVariationSettings}
              fontFeatureSettings={proofFeatureSettings}
              fontOpticalSizing="none"
              metrics={glyphMetrics ?? undefined}
              names="nice"
              layout="side"
              style={{ fontStyle }}
            />
          </div>
        )}
        </div>
      </main>

      {/* Cal.com roles popover */}
      {calcomPanelOpen && mode === 'calcom' && (() => {
        const rect = calcomPanelBtnRef.current?.getBoundingClientRect()
        if (!rect) return null
        return (
          <div
            ref={calcomPanelPopoverRef}
            className="para-styles-panel"
            style={{
              top: rect.bottom + 8,
              left: rect.left,
              '--caret-x': `${rect.width / 2}px`,
            }}
          >
            {/* migrated to shared StyleScopeList (single-select); panel keeps its own
                trigger/positioning. Rows show every axis (denser than the type pickers)
                — kept as tight as the old .para-styles-row via .ssd-list--dense. */}
            <StyleScopeList
              inline
              mode="single"
              className="ssd-list--dense"
              onSelect={key => { setActiveCalcomRole(prev => prev === key ? null : key); setCalcomPanelOpen(false) }}
              rows={Object.entries(CALCOM_ROLE_LABELS).map(([key, label]) => {
                const r = calcomRoles[key]
                // The row is set in the role's face, and names it first when it is not the font.
                const rd = faceReads(r)
                const own = ownFace(r.face)
                return {
                  id: key,
                  label,
                  labelStyle: {
                    ...faceFontStyle(rd),
                    fontSize: `${Math.min(r.size, 22)}px`,
                    fontOpticalSizing: 'none',
                    fontSynthesis: 'none',
                    lineHeight: 1.3,
                  },
                  chips: [
                    ...(own ? [{ text: own.familyLabel, kind: 'local' }] : []),
                    { text: `${r.size}px`, kind: 'size' },
                    { text: nbMinus(r.tracking < 0 ? r.tracking.toFixed(2) : r.tracking.toFixed(3)), kind: 'size' }, // negative: real minus + drop a trailing zero so the char count stays equal
                    ...rd.axes.map(axis => {
                      const val = rd.axisValues[axis.tag] ?? axis.defaultVal
                      const isLocal = axis.tag in r.axisOverrides
                      return {
                        text: `${axis.tag} ${val === 'auto' ? 'A ' : nbMinus(Number.isInteger(val) ? val : val.toFixed(1))}`,
                        kind: isLocal ? 'local' : 'axis',
                      }
                    }),
                  ],
                  selected: activeCalcomRole === key,
                }
              })}
            />
          </div>
        )
      })()}

      {cossPanelOpen && mode === 'coss' && (() => {
        const rect = cossPanelBtnRef.current?.getBoundingClientRect()
        if (!rect) return null
        return (
          <div
            ref={cossPanelPopoverRef}
            className="para-styles-panel"
            style={{
              top: rect.bottom + 8,
              left: rect.left,
              '--caret-x': `${rect.width / 2}px`,
            }}
          >
            {/* migrated to shared StyleScopeList (single-select); mirrors the calcom
                role picker — every axis shown, kept tight via .ssd-list--dense. */}
            <StyleScopeList
              inline
              mode="single"
              className="ssd-list--dense"
              onSelect={key => { setActiveCossRole(prev => prev === key ? null : key); setCossPanelOpen(false) }}
              rows={Object.entries(COSS_ROLE_LABELS).map(([key, label]) => {
                const r = cossRoles[key]
                // The row is set in the role's face, and names it first when it is not the font.
                const rd = faceReads(r)
                const own = ownFace(r.face)
                return {
                  id: key,
                  label,
                  labelStyle: {
                    ...faceFontStyle(rd),
                    fontSize: `${Math.min(r.size, 22)}px`,
                    fontOpticalSizing: 'none',
                    fontSynthesis: 'none',
                    lineHeight: 1.3,
                  },
                  chips: [
                    ...(own ? [{ text: own.familyLabel, kind: 'local' }] : []),
                    { text: `${r.size}px`, kind: 'size' },
                    { text: nbMinus(r.tracking < 0 ? r.tracking.toFixed(2) : r.tracking.toFixed(3)), kind: 'size' }, // negative: real minus + drop a trailing zero so the char count stays equal
                    ...rd.axes.map(axis => {
                      const val = rd.axisValues[axis.tag] ?? axis.defaultVal
                      const isLocal = axis.tag in r.axisOverrides
                      return {
                        text: `${axis.tag} ${val === 'auto' ? 'A ' : nbMinus(Number.isInteger(val) ? val : val.toFixed(1))}`,
                        kind: isLocal ? 'local' : 'axis',
                      }
                    }),
                  ],
                  selected: activeCossRole === key,
                }
              })}
            />
          </div>
        )
      })()}

      {vercelPanelOpen && VERCEL_MODES.has(mode) && (() => {
        const rect = vercelPanelBtnRef.current?.getBoundingClientRect()
        if (!rect) return null
        return (
          <div
            ref={vercelPanelPopoverRef}
            className="para-styles-panel"
            style={{
              top: rect.bottom + 8,
              left: rect.left,
              '--caret-x': `${rect.width / 2}px`,
            }}
          >
            {/* the booking roles panel's list, over the Vercel roles */}
            <StyleScopeList
              inline
              mode="single"
              className="ssd-list--dense"
              onSelect={key => { setActiveVercelRole(prev => prev === key ? null : key); setVercelPanelOpen(false) }}
              rows={Object.entries(VERCEL_ROLE_LABELS).map(([key, label]) => {
                const r = vercelRoles[key]
                const rd = faceReads(r)
                const own = ownFace(r.face)
                return {
                  id: key,
                  label,
                  labelStyle: {
                    ...faceFontStyle(rd),
                    fontSize: `${Math.min(r.size, 22)}px`,
                    fontOpticalSizing: 'none',
                    fontSynthesis: 'none',
                    lineHeight: 1.3,
                  },
                  chips: [
                    ...(own ? [{ text: own.familyLabel, kind: 'local' }] : []),
                    { text: `${r.size}px`, kind: 'size' },
                    { text: nbMinus(r.tracking < 0 ? r.tracking.toFixed(2) : r.tracking.toFixed(3)), kind: 'size' },
                    ...rd.axes.map(axis => {
                      const val = rd.axisValues[axis.tag] ?? axis.defaultVal
                      const isLocal = axis.tag in r.axisOverrides
                      return {
                        text: `${axis.tag} ${val === 'auto' ? 'A ' : nbMinus(Number.isInteger(val) ? val : val.toFixed(1))}`,
                        kind: isLocal ? 'local' : 'axis',
                      }
                    }),
                  ],
                  selected: activeVercelRole === key,
                }
              })}
            />
          </div>
        )
      })()}

      {harveyPanelOpen && mode === 'harvey' && harveyLock && (() => {
        const rect = harveyPanelBtnRef.current?.getBoundingClientRect()
        if (!rect) return null
        return (
          <div
            ref={harveyPanelPopoverRef}
            className="para-styles-panel"
            style={{
              top: rect.bottom + 8,
              left: rect.left,
              '--caret-x': `${rect.width / 2}px`,
            }}
          >
            {/* the same list, over the Harvey roles */}
            <StyleScopeList
              inline
              mode="single"
              className="ssd-list--dense"
              onSelect={key => { setActiveHarveyRole(prev => prev === key ? null : key); setHarveyPanelOpen(false) }}
              rows={Object.entries(HARVEY_ROLE_LABELS).map(([key, label]) => {
                const r = harveyRoles[key]
                const rd = faceReads(r)
                const own = ownFace(r.face)
                return {
                  id: key,
                  label,
                  labelStyle: {
                    ...faceFontStyle(rd),
                    fontSize: `${Math.min(r.size, 22)}px`,
                    fontOpticalSizing: 'none',
                    fontSynthesis: 'none',
                    lineHeight: 1.3,
                  },
                  chips: [
                    ...(own ? [{ text: own.familyLabel, kind: 'local' }] : []),
                    { text: `${r.size}px`, kind: 'size' },
                    { text: nbMinus(r.tracking < 0 ? r.tracking.toFixed(2) : r.tracking.toFixed(3)), kind: 'size' },
                    ...rd.axes.map(axis => {
                      const val = rd.axisValues[axis.tag] ?? axis.defaultVal
                      const isLocal = axis.tag in r.axisOverrides
                      return {
                        text: `${axis.tag} ${val === 'auto' ? 'A ' : nbMinus(Number.isInteger(val) ? val : val.toFixed(1))}`,
                        kind: isLocal ? 'local' : 'axis',
                      }
                    }),
                  ],
                  selected: activeHarveyRole === key,
                }
              })}
            />
          </div>
        )
      })()}

      {/* Scale steps panel popover */}
      {scaleStepsPanelOpen && mode === 'scale' && fontName && (() => {
        const rect = scalePanelBtnRef.current?.getBoundingClientRect()
        if (!rect) return null
        return (
          <div
            ref={scalePanelPopoverRef}
            className="para-styles-panel scale-steps-panel"
            style={{ top: rect.bottom + 8, left: rect.left, '--caret-x': `${rect.width / 2}px` }}
          >
            <div className="scale-steps-header">
              <button
                className={`scale-multi-btn ${scaleMultiSelectMode ? 'active' : ''}`}
                onClick={() => setScaleMultiSelectMode(p => !p)}
                title="Select multiple steps"
              ><Icon name="forms_add_on" /></button>
            </div>
            {/* migrated to shared StyleScopeList (multi-select); keeps this panel's own
                trigger/positioning and the shift-range / multi-mode selection logic */}
            <StyleScopeList
              inline
              mode="multi"
              onSelect={(key, e) => {
                if (e.shiftKey && activeScaleStep && activeScaleStep !== key) {
                  setScaleStepRangeEnd(key)
                } else if (scaleMultiSelectMode) {
                  if (!activeScaleStep) {
                    setActiveScaleStep(key)
                  } else if (key === activeScaleStep) {
                    const next = new Set(extraScaleSteps)
                    if (next.size > 0) {
                      const first = [...next][0]
                      setActiveScaleStep(first)
                      next.delete(first)
                      setExtraScaleSteps(next)
                    } else {
                      setActiveScaleStep(null)
                    }
                    setScaleStepRangeEnd(null)
                  } else {
                    setExtraScaleSteps(prev => {
                      const next = new Set(prev)
                      next.has(key) ? next.delete(key) : next.add(key)
                      return next
                    })
                  }
                } else {
                  setActiveScaleStep(prev => prev === key ? null : key)
                  setScaleStepRangeEnd(null)
                  setExtraScaleSteps(new Set())
                  setActiveParaStyle(null)
                }
              }}
              rows={visibleScaleSteps.map(step => {
                const isActive = selectedScaleSteps.includes(step.key) || activeScaleStep === step.key
                const overrides = scaleAxisOverrides[step.key] ?? {}
                const localOverrides = Object.entries(overrides).filter(([tag]) => tag !== 'opsz' || overrides[tag] !== 'auto')
                const own = ownFace(scaleFaces[step.key])
                return {
                  id: step.key,
                  label: step.key,
                  labelStyle: { ...scaleStepStyle(step), fontSize: `${Math.min(step.pxSize, 20)}px`, lineHeight: 1.3 },
                  chips: [
                    ...(own ? [{ text: own.familyLabel, kind: 'local' }] : []),
                    { text: `${step.pxSize}px`, kind: 'size' },
                    ...localOverrides.map(([tag, val]) => ({
                      text: `${tag} ${val === 'auto' ? 'auto' : Number.isInteger(val) ? val : val.toFixed(1)}`,
                      kind: 'local',
                    })),
                  ],
                  selected: isActive,
                }
              })}
            />
          </div>
        )
      })()}

      {/* Styles popover */}
      {paraStylesPanelOpen && mode === 'paragraph' && fontName && (() => {
        const mobileRect = mobileStylesBtnRef.current?.getBoundingClientRect()
        const desktopRect = stylesPanelBtnRef.current?.getBoundingClientRect()
        const isMobile = mobileRect && mobileRect.width > 0
        const rect = isMobile ? mobileRect : desktopRect
        if (!rect) return null
        const margin = 16
        const popoverLeft = isMobile ? margin : rect.left
        const popoverRight = isMobile ? margin : undefined
        const caretX = isMobile
          ? rect.left + rect.width / 2 - margin
          : rect.width / 2
        return (
          <div
            ref={stylesPanelPopoverRef}
            className="para-styles-panel"
            style={{
              top: rect.bottom + 8,
              left: popoverLeft,
              ...(popoverRight !== undefined ? { right: popoverRight, minWidth: 'unset' } : {}),
              '--caret-x': `${caretX}px`,
            }}
          >
            {/* migrated to the shared StyleScopeList primitive (rows + chips); this
                panel keeps its own portal trigger/positioning */}
            <StyleScopeList
              inline
              mode="single"
              onSelect={type => setActiveParaStyle(prev => prev === type ? null : type)}
              rows={(['h1', 'h2', 'h3', 'p']).map(type => {
                const s = paraStyles[type]
                const r = faceReads(s)
                const fvs = Object.entries(r.axisValues).map(([t, v]) => `"${t}" ${v}`).join(', ') || 'normal'
                // A row assigned to another face says so, first among its chips.
                const own = s.face && s.face !== activeFaceId ? faces.find(f => f.id === s.face) : null
                return {
                  id: type,
                  /* The MARK names the level now -- format_h1/h2/h3, and the same pilcrow
                     the Paragraph preview mode uses -- which frees the label to stop
                     being the words "Heading 1" and become a specimen instead. */
                  icon: type === 'p' ? 'format_paragraph' : `format_h${type[1]}`,
                  /* "Rag" rather than "Heading 1": the mark beside it already says which
                     level this is, so the label is free to be a specimen -- ascender,
                     descender, round and diagonal in four characters.
                     Still CLAMPED to 22px, not set at the style's real size. Real size was
                     tried and taken back: at 57px the h1 row is taller than the other
                     three put together, so the list stops being a list of four choices and
                     becomes one big word with three footnotes. The size is already in the
                     chip, stated exactly; the specimen is here to show the FACE. */
                  /* Wrapped so a face coin can find the row's level (FacePalette). */
                  label: <span data-level={type}>Rag</span>,
                  labelStyle: {
                    fontFamily: r.fontFace ? `"${r.fontFace.family}"` : 'serif',
                    fontStyle,
                    fontSize: `${Math.min(s.size, 22)}px`,
                    fontVariationSettings: fvs,
                    fontOpticalSizing: 'none',
                    fontSynthesis: 'none',
                    lineHeight: 1.3,
                  },
                  chips: [
                    ...(own ? [{ text: own.familyLabel, kind: 'local' }] : []),
                    { text: `${s.size}px`, kind: 'size' },
                    ...Object.entries(s.axisOverrides).map(([tag, val]) => ({
                      text: `${tag} ${val === 'auto' ? 'auto' : Number.isInteger(val) ? val : val.toFixed(1)}`,
                      kind: 'axis',
                    })),
                  ],
                  /* effectiveParaStyle, not activeParaStyle: entering paragraph mode
                     already targets `p` (see the `activeParaStyle ?? 'p'` above), so the
                     panel has to say so. Highlighting the raw state left every row unlit
                     while the sidebar was quietly editing the paragraph -- the controls
                     and the picker disagreed about what was selected, and the picker was
                     the one that was wrong. */
                  selected: effectiveParaStyle === type,
                }
              })}
            />
          </div>
        )
      })()}
    </div>
  )
}

// ── Cal.com preview ───────────────────────────────────────────────────────────
function CalcomPreview({ roleStyle, activeRole, onRoleClick, abVariant = null, abVars = null }) {
  const calcomGuardRef = useIosFocusGuardRef()   // wraps the three editable lines
  const [selectedDate, setSelectedDate] = useState('18')
  const [clock, setClock] = useState('12h')

  // September 2026 as cal.com/peer rendered it (references/): today the 16th, the 18th
  // selected, the first week gone and Mon the 7th left blank, October spilling in to fill
  // the last two rows with an OCT cap on the 1st. Availability is the boxed set from the
  // capture. Keys are strings so October's 1..11 can't collide with September's.
  const AVAIL = new Set(['18','22','23','24','25','28','29','30','o1','o2','o5','o6','o7','o8','o9'])
  const cells = [
    null, '8','9','10','11','12','13',
    '14','15','16','17','18','19','20',
    '21','22','23','24','25','26','27',
    '28','29','30','o1','o2','o3','o4',
    'o5','o6','o7','o8','o9','o10','o11',
  ]
  const label = k => k && k.replace(/^o/, '')

  // Fictional: 9:00am up in five-minute steps, the count the reference column holds.
  const times = Array.from({ length: 32 }, (_, i) => {
    const m = 9 * 60 + i * 5
    const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0')
    return clock === '12h'
      ? `${h > 12 ? h - 12 : h}:${mm}${h >= 12 ? 'pm' : 'am'}`
      : `${String(h).padStart(2, '0')}:${mm}`
  })

  // Every role's element carries data-role: a face coin finds its role by it (coinTarget).
  const roleClass = (role) => activeRole === role ? 'calcom-role-highlight' : ''

  // cal.com sets available days at 500 and everything else at 300. On a variable font
  // the role's inline font-variation-settings pins wght and beats any CSS font-weight,
  // so the difference has to go into the axis: +100 / -100 off the role's weight.
  // The font clamps an axis to its range, so Cal Sans VF's muted days land at 400 -- the
  // closest it can get to a 300 -- and Inter's at its 300.
  // Set a role's weight explicitly: through the wght axis when the face has one in the
  // string (inline fvs beats CSS font-weight there), through font-weight when it does not.
  const withWght = (st, w) => {
    const fvs = st.fontVariationSettings
    if (!/"wght"/.test(fvs ?? '')) return { ...st, fontWeight: w }
    return { ...st, fontVariationSettings: fvs.replace(/"wght" \d+/, `"wght" ${w}`) }
  }
  const dayStyle = (avail) => {
    const st = roleStyle('calDay')
    // || 400: on first paint the axis values aren't populated yet and this would be NaN.
    const base = Number((st.fontVariationSettings.match(/"wght" (\d+)/) || [])[1] ?? st.fontWeight) || 400
    return withWght(st, base + (avail ? 100 : -100))
  }

  return (
    <div className="calcom-page" data-abtest={abVariant ?? undefined} style={abVars ?? undefined}>
      <div className="calcom-card">
        {/* Left panel */}
        <div className="calcom-left">
          <div className="calcom-cover">
            <div className="calcom-cover-img-wrap">
              <img src={calcomBanner} alt="" className="calcom-cover-img" />
            </div>
            <div className="calcom-avatar">
              <img src={peerAvatar} alt="Peer Richelsen" className="calcom-avatar-img" />
            </div>
          </div>
          <div ref={calcomGuardRef} className="calcom-left-body">
          <div className={`calcom-event-host ${roleClass('eventHost')}`} style={roleStyle('eventHost')} data-role="eventHost"
            contentEditable suppressContentEditableWarning
            onClick={() => onRoleClick(r => r === 'eventHost' ? null : 'eventHost')}>
            Peer Richelsen
          </div>
          <div className={`calcom-event-title ${roleClass('eventTitle')}`} style={roleStyle('eventTitle')} data-role="eventTitle"
            contentEditable suppressContentEditableWarning
            onClick={() => onRoleClick(r => r === 'eventTitle' ? null : 'eventTitle')}>
            Meeting
          </div>
          <div className={`calcom-event-desc ${roleClass('eventDesc')}`} style={roleStyle('eventDesc')} data-role="eventDesc"
            contentEditable suppressContentEditableWarning
            onClick={() => onRoleClick(r => r === 'eventDesc' ? null : 'eventDesc')}>
            A quick screen share demo or longer conversation.
          </div>
          <div className="calcom-meta">
          <div className={`calcom-meta-item ${roleClass('eventMeta')}`} style={roleStyle('eventMeta')} data-role="eventMeta"
            onClick={() => onRoleClick(r => r === 'eventMeta' ? null : 'eventMeta')}>
            <svg className="calcom-meta-icon-img" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2"/>
              <path d="m9 12 2 2 4-4"/>
            </svg>
            Requires confirmation
          </div>
          {/* A single duration is plain text on cal.com, not a chip. */}
          <div className={`calcom-meta-item ${roleClass('eventMeta')}`} style={roleStyle('eventMeta')} data-role="eventMeta"
            onClick={() => onRoleClick(r => r === 'eventMeta' ? null : 'eventMeta')}>
            <svg className="calcom-meta-icon-img" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10"/>
              <polyline points="12 6 12 12 16 14"/>
            </svg>
            15m
          </div>
          <div className={`calcom-meta-item ${roleClass('eventMeta')}`} style={roleStyle('eventMeta')} data-role="eventMeta"
            onClick={() => onRoleClick(r => r === 'eventMeta' ? null : 'eventMeta')}>
            <img src={calcomIcon} alt="" className="calcom-meta-icon-img" /> Cal Video
          </div>
          {/* The timezone row is the one meta line cal.com sets at 400, not 500. */}
          <div className={`calcom-meta-item ${roleClass('eventMeta')}`} style={withWght(roleStyle('eventMeta'), 400)} data-role="eventMeta">
            <svg className="calcom-meta-icon-img" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10"/>
              <line x1="2" y1="12" x2="22" y2="12"/>
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
            </svg>
            America/New York
          </div>
          </div>
          </div>{/* end calcom-left-body */}
        </div>

        {/* Calendar panel */}
        <div className="calcom-right">
          <div className="calcom-calendar-wrap">
            <div className="calcom-month-nav">
              <div className="calcom-month-label">
                <strong style={{...roleStyle('calHeader'), fontSize: '16px', letterSpacing: 0, textTransform: 'none'}}>September</strong>
                <span className="calcom-month-year" style={{...roleStyle('calHeader'), fontSize: '16px', letterSpacing: 0, textTransform: 'none'}}>2026</span>
              </div>
              {/* Lucide chevrons at 16px / stroke 2 in 36px buttons, as cal.com; the previous
                  month is disabled (opacity .3) because you cannot book into the past. */}
              <div className="calcom-nav-btns">
                <button className="calcom-nav-btn" disabled aria-label="Previous month">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
                </button>
                <button className="calcom-nav-btn" aria-label="Next month">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
                </button>
              </div>
            </div>
            <div className="calcom-cal-grid">
              {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d => (
                <div key={d} className={`calcom-weekday ${roleClass('calHeader')}`} style={roleStyle('calHeader')} data-role="calHeader"
                  onClick={() => onRoleClick(r => r === 'calHeader' ? null : 'calHeader')}>
                  {d}
                </div>
              ))}
              {cells.map((k, i) => (
                <div
                  key={i}
                  className={`calcom-day${k === null ? ' empty' : ''}${AVAIL.has(k) ? ' avail' : ''}${k === '16' ? ' today' : ''}${k === selectedDate ? ' selected' : ''} ${k !== null ? roleClass('calDay') : ''}`}
                  style={k !== null ? dayStyle(AVAIL.has(k)) : {}}
                  data-role={k !== null ? 'calDay' : undefined}
                  onClick={() => {
                    if (AVAIL.has(k)) setSelectedDate(k)
                    onRoleClick(r => r === 'calDay' ? null : 'calDay')
                  }}
                >
                  {k === 'o1' && <span className="calcom-month-cap">Oct</span>}
                  {/* Every October cell carries the rollover, not just the one with the cap. */}
                  {k !== null && k.startsWith('o') && <span className="calcom-tip">October</span>}
                  {label(k)}
                </div>
              ))}
            </div>
          </div>

          {/* Time slots */}
          <div className="calcom-times-wrap">
            <div className="calcom-times-head">
              <div className="calcom-time-date">
                {/* Title-case 16/600 on cal.com (text-emphasis font-semibold), not the
                    uppercase tracked weekday style the column headers use. */}
                <span className="calcom-time-dow" style={withWght({...roleStyle('calHeader'), fontSize: '16px', letterSpacing: 0, textTransform: 'none', lineHeight: 1.5}, 600)}>Fri</span>
                <span className="calcom-time-dnum" style={{...roleStyle('calHeader'), fontSize: '14px', letterSpacing: 0, textTransform: 'none'}}>{label(selectedDate)}th</span>
              </div>
              <div className="calcom-clock-toggle">
                {['12h','24h'].map(c => (
                  <button key={c} className={`calcom-clock-btn ${clock === c ? 'active' : ''}`} onClick={() => setClock(c)}>{c}</button>
                ))}
              </div>
            </div>
            <div className="calcom-time-list">
              {times.map(t => (
                <button
                  key={t}
                  className={`calcom-time-btn ${roleClass('timeSlot')}`}
                  style={roleStyle('timeSlot')} data-role="timeSlot"
                  onClick={() => onRoleClick(r => r === 'timeSlot' ? null : 'timeSlot')}
                ><span className="calcom-slot-dot" />{t}</button>
              ))}
            </div>
          </div>
        </div>
      </div>
      <img src={calcomLogo} alt="Cal.com" className="calcom-footer-logo" />
    </div>
  )
}

// ── Booking Events (coss.com) preview ────────────────────────────────────────
function CossPreview({ roleStyle, activeRole, onRoleClick }) {
  // Every role's element carries data-role, as in CalcomPreview.
  const roleClass = (role) => activeRole === role ? 'calcom-role-highlight' : ''
  const [openMenu, setOpenMenu] = useState(null)
  const [cossPage, setCossPage] = useState('eventTypes')
  const [bookingsTab, setBookingsTab] = useState('past')

  useEffect(() => {
    if (openMenu === null) return
    const handler = (e) => {
      if (!e.target.closest('.coss-ctx-menu') && !e.target.closest('.coss-icon-btn--menu')) setOpenMenu(null)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [openMenu])

  const LucideIcon = ({ children }) => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-nav-icon" aria-hidden="true">{children}</svg>
  )

  const PAGED = new Set(['eventTypes', 'bookings'])
  const handleNavClick = (key) => {
    if (PAGED.has(key)) {
      if (cossPage !== key) { setCossPage(key); return }
    }
    onRoleClick(r => r === 'navLabel' ? null : 'navLabel')
  }

  const navItems = [
    { key: 'eventTypes', label: 'Event Types', icon: (
      <LucideIcon><path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 0 1 0 10h-2"/><line x1="11" y1="12" x2="13" y2="12"/></LucideIcon>
    )},
    { key: 'bookings', label: 'Bookings', icon: (
      <LucideIcon><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></LucideIcon>
    )},
    { key: 'availability', label: 'Availability', icon: (
      <LucideIcon><path d="M12 2a10 10 0 0 1 7.38 16.75"/><path d="M12 6v6l4 2"/><path d="M2.5 8.875a10 10 0 0 0-.5 3"/><path d="M2.83 16a10 10 0 0 0 2.43 3.4"/><path d="M4.636 5.235a10 10 0 0 1 .891-.857"/><path d="M8.644 21.42a10 10 0 0 0 7.631-.38"/></LucideIcon>
    )},
    { key: 'members', label: 'Members', icon: (
      <LucideIcon><path d="M16 2v2"/><path d="M17.915 22a6 6 0 0 0-12 0"/><path d="M8 2v2"/><circle cx="12" cy="12" r="4"/><rect x="3" y="4" width="18" height="18" rx="2"/></LucideIcon>
    )},
    { key: 'teams', label: 'Teams', icon: (
      <LucideIcon><path d="M18 21a8 8 0 0 0-16 0"/><circle cx="10" cy="8" r="5"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/></LucideIcon>
    )},
    { key: 'apps', label: 'Apps', chevron: true, icon: (
      <LucideIcon><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></LucideIcon>
    )},
    { key: 'routing', label: 'Routing', icon: (
      <LucideIcon><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></LucideIcon>
    )},
    { key: 'workflows', label: 'Workflows', badge: 'Cal AI', icon: (
      <LucideIcon><rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/></LucideIcon>
    )},
    { key: 'insights', label: 'Insights', icon: (
      <LucideIcon><path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/></LucideIcon>
    )},
  ]

  const eventTypes = [
    { id: 1, title: '15 Min Meeting', slug: '/pasquale/15min',  desc: 'A quick 15 minute call to discuss anything.', duration: '15m', badges: [], enabled: true },
    { id: 2, title: '30 Min Meeting', slug: '/pasquale/30min',  desc: 'A standard 30 minute meeting for detailed discussions.', duration: '30m', badges: [], enabled: true },
    { id: 3, title: '60 Min Consultation', slug: '/pasquale/consultation', desc: 'An in-depth consultation for complex topics requiring detailed discussion and planning.', duration: '1h', badges: ['confirmation'], enabled: true },
    { id: 4, title: 'Secret Meeting', slug: '/pasquale/secret', desc: 'A private meeting only accessible via direct link.', duration: '30m', badges: ['hidden'], enabled: false },
    { id: 5, title: 'Paid Consultation', slug: '/pasquale/paid-consultation', desc: 'Premium consultation with payment required.', duration: '45m', badges: ['paid'], enabled: true },
  ]

  return (
    <div className="coss-shell">
      {/* Mobile top bar */}
      <div className="coss-mobile-bar">
        <span className="coss-mobile-wordmark">Cal.com</span>
        <div className="coss-logo-actions">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-logo-icon"><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></svg>
          <img src={cossCalAvatar} alt="" className="coss-avatar-img" />
        </div>
      </div>

      {/* Sidebar */}
      <aside className="coss-sidebar">
        <div className="coss-sidebar-top">
          <div className="coss-logo-row">
            <svg className="coss-wordmark" viewBox="0 0 1953.76354 400" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M196.05736,399.28317C84.22939,399.28317,0,312.18638,0,204.65949,0,96.77419,79.92832,8.96057,196.05736,8.96057c61.64874,0,104.30107,18.638,137.63442,61.29033l-53.76344,44.08603c-22.58066-23.65591-49.8208-35.48388-83.87098-35.48388-75.62724,0-117.20431,56.98925-117.20431,125.80645s45.51972,124.7312,117.20431,124.7312c33.69176,0,62.3656-11.82797,84.94623-35.48388l53.04661,45.87815c-31.89965,40.86022-75.62726,59.4982-137.99284,59.4982Z"/><path d="M565.59139,112.90322h72.40142v279.5699h-72.40142v-40.86022c-15.05375,29.03225-40.14336,48.3871-88.17207,48.3871-76.70252,0-137.99284-65.59141-137.99284-146.23657s61.29032-146.23656,137.99284-146.23656c47.67026,0,73.11826,19.35484,88.17207,48.3871v-43.01074ZM567.74194,253.76345c0-43.72759-30.46595-79.92832-78.4946-79.92832-46.23654,0-76.3441,36.55914-76.3441,79.92832,0,42.29392,30.10751,79.9283,76.3441,79.9283,47.67021,0,78.4946-36.55913,78.4946-79.9283Z"/><path d="M689.2473,0h72.40142v392.11471h-72.40142V0Z"/><path d="M793.90685,355.19713c0-22.93907,18.63798-42.29392,44.08603-42.29392s43.36914,19.35484,43.36914,42.29392c0,23.65591-18.27959,43.01075-43.3692,43.01075s-44.08598-19.35482-44.08598-43.01075Z"/><path d="M1158.42292,347.31184c-26.88172,32.25807-67.74192,52.68816-116.12901,52.68816-86.37995,0-149.82075-65.59141-149.82075-146.23657s63.44091-146.23656,149.82075-146.23656c46.59498,0,87.09673,19.35484,113.97845,49.82078l-55.914,46.23657c-13.97847-17.2043-32.25807-30.10753-58.06456-30.10753-46.23654,0-76.34404,36.55913-76.34404,79.9283s30.10751,79.92833,76.34404,79.92833c27.95695,0,47.31187-14.33692,61.64879-33.69176l54.48033,47.67029Z"/><path d="M1164.51616,253.76345c0-80.64516,63.44091-146.23656,149.82075-146.23656s149.82075,65.5914,149.82075,146.23656-63.44091,146.23655-149.82075,146.23655c-86.37984-.35842-149.82075-65.59138-149.82075-146.23655ZM1390.68106,253.76345c0-43.72759-30.10751-79.92832-76.34404-79.92832-46.23665-.35843-76.34415,36.2007-76.34415,79.92832,0,43.36917,30.10751,79.9283,76.34404,79.9283s76.34415-36.55913,76.34415-79.9283Z"/><path d="M1953.76354,221.50539v170.60932h-72.40148v-153.04659c0-48.3871-22.93916-69.17563-57.34767-69.17563-32.25807,0-55.19711,15.77062-55.19711,69.17563v153.04659h-72.40148v-153.04659c0-48.3871-23.29749-69.17563-57.34767-69.17563-32.25807,0-60.57346,15.77062-60.57346,69.17563v153.04659h-72.40148V112.5448h72.40148v38.70968c15.05381-30.10752,42.29386-45.1613,84.22939-45.1613,39.78497,0,73.11826,19.35484,91.39785,51.97133,18.27959-33.33333,45.1612-51.97133,93.90686-51.97133,59.49812.35843,105.73477,44.80288,105.73477,115.41221Z"/></svg>
            <div className="coss-logo-actions">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-logo-icon"><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></svg>
              <img src={cossCalAvatar} alt="" className="coss-avatar-img" />
              <img src={cossUserAvatar} alt="" className="coss-avatar-img" />
            </div>
          </div>
          <nav className="coss-nav">
            {navItems.map(item => (
              <button
                key={item.key}
                className={`coss-nav-item ${cossPage === item.key ? 'active' : ''} ${roleClass('navLabel')}`}
                style={roleStyle('navLabel')} data-role="navLabel"
                onClick={() => handleNavClick(item.key)}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.badge && (
                  <span className="coss-ai-badge">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-sparkle-icon"><path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/></svg>
                    {item.badge}
                  </span>
                )}
                {item.chevron && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-nav-chevron"><path d="m9 18 6-6-6-6"/></svg>}
              </button>
            ))}
          </nav>
        </div>
        <div className="coss-sidebar-bottom">
          {[
            { label: 'View public page',      icon: <><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></> },
            { label: 'Copy public page link', icon: <><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></> },
            { label: 'Refer and earn',        icon: <><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/></> },
            { label: 'Settings',              icon: <><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/></> },
          ].map(({ label, icon }) => (
            <button key={label} className={`coss-sidebar-link ${roleClass('navLabel')}`} style={roleStyle('navLabel')} data-role="navLabel"
              onClick={() => onRoleClick(r => r === 'navLabel' ? null : 'navLabel')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-nav-icon">{icon}</svg>
              {label}
            </button>
          ))}
        </div>
      </aside>

      {/* Main content */}
      <main className="coss-main">
        {/* ── Event Types page ── */}
        {cossPage === 'eventTypes' && (<>
        <div className="coss-page-header">
          <div>
            <div className={`coss-page-title ${roleClass('pageTitle')}`} style={roleStyle('pageTitle')} data-role="pageTitle"
              onClick={() => onRoleClick(r => r === 'pageTitle' ? null : 'pageTitle')}>
              Event Types
            </div>
            <div className={`coss-page-sub ${roleClass('cardDesc')}`} style={roleStyle('cardDesc')} data-role="cardDesc"
              onClick={() => onRoleClick(r => r === 'cardDesc' ? null : 'cardDesc')}>
              Create events to share for people to book on your calendar.
            </div>
          </div>
          <div className="coss-header-actions">
            <div className="coss-search-bar">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-search-icon"><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></svg>
            </div>
            <button className="coss-new-btn">+ New</button>
          </div>
        </div>

        <div className="coss-card-list">
          {eventTypes.map(et => (
            <div key={et.id} className={`coss-event-card${et.badges.includes('paid') ? ' coss-event-card--paid' : et.badges.includes('hidden') ? ' coss-event-card--hidden' : ''}`}>
              <div className="coss-card-left">
                <div className="coss-card-title-row">
                  <span className={`coss-card-title ${roleClass('cardTitle')}`} style={roleStyle('cardTitle')} data-role="cardTitle"
                    onClick={() => onRoleClick(r => r === 'cardTitle' ? null : 'cardTitle')}>
                    {et.title}
                  </span>
                  <span className={`coss-card-slug ${roleClass('cardSlug')}`} style={roleStyle('cardSlug')} data-role="cardSlug"
                    onClick={() => onRoleClick(r => r === 'cardSlug' ? null : 'cardSlug')}>
                    {et.slug}
                  </span>
                </div>
                <div className={`coss-card-desc ${roleClass('cardDesc')}`} style={roleStyle('cardDesc')} data-role="cardDesc"
                  onClick={() => onRoleClick(r => r === 'cardDesc' ? null : 'cardDesc')}>
                  {et.desc}
                </div>
                <div className="coss-card-badges">
                  <span className={`coss-badge coss-badge--duration ${roleClass('badge')}`} style={roleStyle('badge')} data-role="badge"
                    onClick={() => onRoleClick(r => r === 'badge' ? null : 'badge')}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-badge-icon"><path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="10"/></svg>
                    {et.duration}
                  </span>
                  {et.badges.includes('confirmation') && (
                    <span className={`coss-badge coss-badge--confirm ${roleClass('badge')}`} style={roleStyle('badge')} data-role="badge"
                      onClick={() => onRoleClick(r => r === 'badge' ? null : 'badge')}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-badge-icon"><rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/></svg>
                      Requires confirmation
                    </span>
                  )}
                  {et.badges.includes('hidden') && (
                    <span className={`coss-badge coss-badge--hidden ${roleClass('badge')}`} style={roleStyle('badge')} data-role="badge"
                      onClick={() => onRoleClick(r => r === 'badge' ? null : 'badge')}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-badge-icon"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143M2 2l20 20"/></svg>
                      Hidden
                    </span>
                  )}
                  {et.badges.includes('paid') && (
                    <span className={`coss-badge coss-badge--paid ${roleClass('badge')}`} style={roleStyle('badge')} data-role="badge"
                      onClick={() => onRoleClick(r => r === 'badge' ? null : 'badge')}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-badge-icon"><rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/></svg>
                      $99
                    </span>
                  )}
                </div>
              </div>
              <div className="coss-card-right">
                <div className={`coss-toggle ${et.enabled ? 'on' : 'off'}`}>
                  <div className="coss-toggle-thumb" />
                </div>
                <button className="coss-icon-btn">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
                <div className="coss-menu-wrap">
                  <button
                    className={`coss-icon-btn coss-icon-btn--menu ${openMenu === et.id ? 'active' : ''}`}
                    onClick={e => { e.stopPropagation(); setOpenMenu(openMenu === et.id ? null : et.id) }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
                  </button>
                  {openMenu === et.id && (
                    <div className="coss-ctx-menu">
                      <div className="coss-ctx-section">Edit event</div>
                      <button className="coss-ctx-item">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>
                        Reschedule booking
                      </button>
                      <button className="coss-ctx-item coss-ctx-item--muted">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>
                        Request reschedule
                      </button>
                      <button className="coss-ctx-item">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><path d="M20 10c0 4.418-8 12-8 12s-8-7.582-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/></svg>
                        Edit location
                      </button>
                      <button className="coss-ctx-item">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>
                        Add guests
                      </button>
                      <div className="coss-ctx-divider" />
                      <div className="coss-ctx-section">After event</div>
                      <button className="coss-ctx-item">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/></svg>
                        View recordings
                      </button>
                      <button className="coss-ctx-item">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                        View Session Details
                      </button>
                      <button className="coss-ctx-item">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                        Mark as no-show
                      </button>
                      <div className="coss-ctx-divider" />
                      <button className="coss-ctx-item coss-ctx-item--danger">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
                        Report booking
                      </button>
                      <div className="coss-ctx-divider" />
                      <button className="coss-ctx-item coss-ctx-item--danger">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-ctx-icon"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                        Cancel event
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
          <div className={`coss-no-more ${roleClass('cardDesc')}`} style={roleStyle('cardDesc')} data-role="cardDesc">
            No more results
          </div>
        </div>
        </>)}

        {/* ── Bookings page ── */}
        {cossPage === 'bookings' && (<>
        <div className="coss-page-header">
          <div>
            <div className={`coss-page-title ${roleClass('pageTitle')}`} style={roleStyle('pageTitle')} data-role="pageTitle"
              onClick={() => onRoleClick(r => r === 'pageTitle' ? null : 'pageTitle')}>
              Bookings
            </div>
            <div className={`coss-page-sub ${roleClass('cardDesc')}`} style={roleStyle('cardDesc')} data-role="cardDesc"
              onClick={() => onRoleClick(r => r === 'cardDesc' ? null : 'cardDesc')}>
              See upcoming and past events booked through your event type links.
            </div>
          </div>
        </div>
        <div className="coss-bookings-tabs-row">
          <div className="coss-bookings-tabs">
            {['Upcoming','Unconfirmed','Recurring','Past','Cancelled'].map(t => (
              <button key={t}
                className={`coss-bookings-tab ${roleClass('badge')} ${bookingsTab === t.toLowerCase() ? 'active' : ''}`}
                style={roleStyle('badge')} data-role="badge"
                onClick={() => { setBookingsTab(t.toLowerCase()); onRoleClick(r => r === 'badge' ? null : 'badge') }}>
                {t}
              </button>
            ))}
          </div>
          <button className="coss-bookings-filter-btn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="13" height="13"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/><line x1="20" y1="20" x2="20" y2="14"/><line x1="17" y1="17" x2="23" y2="17"/></svg>
            Add Filter
          </button>
        </div>
        {bookingsTab === 'upcoming' ? (
          <div className="coss-bookings-empty">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="coss-empty-icon"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>
            <div className={`coss-empty-title ${roleClass('cardTitle')}`} style={roleStyle('cardTitle')} data-role="cardTitle"
              onClick={() => onRoleClick(r => r === 'cardTitle' ? null : 'cardTitle')}>
              No upcoming bookings
            </div>
            <div className={`coss-empty-sub ${roleClass('cardDesc')}`} style={roleStyle('cardDesc')} data-role="cardDesc"
              onClick={() => onRoleClick(r => r === 'cardDesc' ? null : 'cardDesc')}>
              You have no upcoming bookings found. As soon as someone books a time with you, it will show up here.
            </div>
          </div>
        ) : (
          <div className="coss-booking-list">
            {[
              { date: 'November 25, 2025', time: '2:40 PM – 3:00 PM', title: 'Engineering Chat between Keith Williams and Pasquale Vitiello', people: 'Keith Williams and Pasquale Vitiello', platform: 'Cal Video', badge: 'Rescheduled', accent: false },
              { date: 'November 7, 2025',  time: '11:30 AM – 12:00 PM', title: 'Platform onboarding roadmap', people: 'Carina Wollheim, Jonathan Djalo and Pasquale Vitiello', platform: 'Cal Video', badge: null, accent: true },
              { date: 'November 6, 2025',  time: '3:00 PM – 3:20 PM', title: 'Engineering Chat between Keith Williams and Pasquale Vitiello', people: 'Keith Williams and Pasquale Vitiello', platform: 'Cal Video', badge: null, accent: false },
              { date: 'November 3, 2025',  time: '3:00 PM – 3:30 PM', title: '30 Min Meeting between Susan Moeller and Pasquale Vitiello', people: 'Susan Moeller and Pasquale Vitiello', platform: 'Cal Video', badge: null, accent: false },
              { date: 'October 13, 2025',  time: '3:30 PM – 4:00 PM', title: '30 Min Meeting between Pasquale Vitiello and David Borenius', people: 'Pasquale Vitiello and David Borenius', platform: 'Google Meet', badge: 'Rescheduled', accent: false },
              { date: 'October 10, 2025',  time: '5:00 PM – 5:30 PM', title: '@cossful migration', people: 'Peer Richelsen, Keith Williams and Pasquale Vitiello', platform: 'Google Meet', badge: null, accent: false, calBadge: true },
            ].map((b, i) => (
              <div key={i} className={`coss-booking-row ${b.accent ? 'accent' : ''}`}>
                <div className="coss-booking-grid">
                  {/* row 1: date | title */}
                  <div className={`coss-booking-date-label ${roleClass('cardSlug')}`} style={roleStyle('cardSlug')} data-role="cardSlug"
                    onClick={() => onRoleClick(r => r === 'cardSlug' ? null : 'cardSlug')}>
                    {b.date}
                  </div>
                  <div className={`coss-booking-title ${roleClass('cardTitle')}`} style={roleStyle('cardTitle')} data-role="cardTitle"
                    onClick={() => onRoleClick(r => r === 'cardTitle' ? null : 'cardTitle')}>
                    {b.title}
                  </div>
                  {/* row 2: time | people */}
                  <div className={`coss-booking-time ${roleClass('cardSlug')}`} style={roleStyle('cardSlug')} data-role="cardSlug"
                    onClick={() => onRoleClick(r => r === 'cardSlug' ? null : 'cardSlug')}>
                    {b.time}
                  </div>
                  <div className={`coss-booking-people ${roleClass('cardDesc')}`} style={roleStyle('cardDesc')} data-role="cardDesc"
                    onClick={() => onRoleClick(r => r === 'cardDesc' ? null : 'cardDesc')}>
                    {b.people}
                  </div>
                  {/* row 3: platform badge | status badges */}
                  <div className="coss-booking-left-badge">
                    {b.platform && (
                      <span className={`coss-badge coss-badge--platform ${roleClass('badge')}`} style={roleStyle('badge')} data-role="badge"
                        onClick={e => { e.stopPropagation(); onRoleClick(r => r === 'badge' ? null : 'badge') }}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-badge-icon"><path d="M15 10l4.553-2.069A1 1 0 0 1 21 8.82v6.361a1 1 0 0 1-1.447.894L15 14M3 8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8z"/></svg>
                        {b.platform === 'Cal Video' ? 'Join Cal Video' : `Join ${b.platform}`}
                      </span>
                    )}
                  </div>
                  <div className="coss-booking-badges">
                    {b.badge && (
                      <span className={`coss-badge coss-badge--reschedule ${roleClass('badge')}`} style={roleStyle('badge')} data-role="badge"
                        onClick={() => onRoleClick(r => r === 'badge' ? null : 'badge')}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="coss-badge-icon"><path d="M1 4v6h6"/><path d="M3.51 15a9 9 0 1 0 .49-3"/></svg>
                        {b.badge}
                      </span>
                    )}
                    {b.calBadge && (
                      <span className={`coss-badge coss-badge--cal ${roleClass('badge')}`} style={roleStyle('badge')} data-role="badge"
                        onClick={() => onRoleClick(r => r === 'badge' ? null : 'badge')}>
                        Cal.com
                      </span>
                    )}
                  </div>
                </div>
                <button className="coss-icon-btn" style={{alignSelf:'flex-start', marginTop: 2}}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
                </button>
              </div>
            ))}
          </div>
        )}
        </>)}

      </main>

      {/* Mobile bottom nav */}
      <nav className="coss-bottom-nav">
        <button className="coss-bottom-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
        </button>
        <button className="coss-bottom-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>
        </button>
        <button className="coss-bottom-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        </button>
        <button className="coss-bottom-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
        </button>
        <button className="coss-bottom-btn coss-bottom-btn--fab">+</button>
      </nav>
    </div>
  )
}

// ── Theme Toggle ──────────────────────────────────────────────────────────────
// The theme switch is the primitive now (ThemeSwitch, look="marks"): the three marks
// this file drew, over the shared engine -- one storage key, one attribute, one event.
// Placement (#theme-toggle, top-right) stays in App.css.

// ── Icons ─────────────────────────────────────────────────────────────────────





