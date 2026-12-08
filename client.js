window.__ModuleLoader__.load({
  id: '@local/sticky-notes',
  factory(require) {
    'use strict'

    // The browser module table supplies React as a shared platform module: no
    // second copy, no CDN, and no JSX transform — elements are built by hand.
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement
    // The shell seeds react-dom for every client bundle; a portal mounts the
    // dialog on document.body so no plugin-page wrapper can clip or transform
    // it. Falls back to inline rendering when the seed is unavailable.
    let createPortal = null
    try {
      createPortal = require('react-dom').createPortal ?? null
    } catch {
      createPortal = null
    }

    /** Dictionary namespace owned by this plugin. */
    const NS = 'sticky-notes'
    /** Sidebar entry ids and the main-panel keys they open. */
    const PANEL_STICKY = 'sticky'
    /** Host routes owned by `index.js`; a prefix, so paths are relative to it. */
    const API = '/dsh-notes/api'
    /** Paper colors, in palette order; the Host validates against the same list. */
    const COLORS = ['yellow', 'mint', 'pink', 'blue', 'lilac', 'gray']
    /** Card geometry shared with the Host's coordinate clamp. */
    const CARD_WIDTH = 240
    const GRID = 8
    const MIN_CARD_W = 160
    const MAX_CARD_W = 480
    const MIN_CARD_H = 90
    const MAX_CARD_H = 600
    const CANVAS_LIMIT = 4000
    const CANVAS_PAD = 48
    const TITLE_LIMIT = 200
    const STICKY_BODY_LIMIT = 4000

    const zh = {
      panel_sticky: '便签',
      stickyTitle: '便签',
      stickyIntro: '双击空白处新建；拖动便签摆放，拖动边缘调整大小。',
      newSticky: '新建便签',
      empty: '还没有便签，双击画布任意位置开始。',
      loading: '正在读取…',
      retry: '重试',
      failed: '读取失败',
      noteCount: '共 {n} 张',
      justNow: '刚刚',
      minutesAgo: '{n} 分钟前',
      hoursAgo: '{n} 小时前',
      daysAgo: '{n} 天前',
      titlePlaceholder: '标题（可选）',
      bodyPlaceholder: '写点什么…',
      editSticky: '编辑便签',
      close: '关闭',
      color: '颜色',
      saveHint: '自动保存',
      color_yellow: '黄',
      color_mint: '薄荷',
      color_pink: '粉',
      color_blue: '蓝',
      color_lilac: '紫',
      color_gray: '灰',
      delete: '删除',
      untitled: '未命名',
      blank: '空白便签',
      saving: '保存中…',
      saved: '已保存',
      saveFailed: '保存失败',
      confirmDeleteTitle: '删除这张便签？',
      confirmDeleteText: '「{title}」删除后无法恢复。',
      cancel: '取消',
      deleted: '已删除',
      created: '已新建',
      edit: '编辑',
    }

    const en = {
      panel_sticky: 'Sticky notes',
      stickyTitle: 'Sticky notes',
      stickyIntro: 'Double-click the canvas to add one; drag a note to move it, drag its edge to resize.',
      newSticky: 'New note',
      empty: 'No notes yet. Double-click anywhere on the canvas to start.',
      loading: 'Reading notes…',
      retry: 'Retry',
      failed: 'Could not load notes',
      noteCount: '{n} total',
      justNow: 'just now',
      minutesAgo: '{n} min ago',
      hoursAgo: '{n} h ago',
      daysAgo: '{n} d ago',
      titlePlaceholder: 'Title (optional)',
      bodyPlaceholder: 'Write something…',
      editSticky: 'Edit note',
      close: 'Close',
      color: 'Color',
      saveHint: 'Autosave',
      color_yellow: 'Yellow',
      color_mint: 'Mint',
      color_pink: 'Pink',
      color_blue: 'Blue',
      color_lilac: 'Lilac',
      color_gray: 'Gray',
      delete: 'Delete',
      untitled: 'Untitled',
      blank: 'Blank note',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Save failed',
      confirmDeleteTitle: 'Delete this note?',
      confirmDeleteText: '"{{title}}" will be gone for good.',
      cancel: 'Cancel',
      deleted: 'Deleted',
      created: 'Created',
      edit: 'Edit',
    }

    /** Replace `{name}` placeholders in one dictionary entry. */
    function interpolate(template, vars) {
      if (vars === undefined) return template
      return template.replace(/\{(\w+)\}/g, (match, key) => (key in vars ? String(vars[key]) : match))
    }

    /** Clamp one canvas coordinate into the finite board. */
    function clampCoordinate(value) {
      return Math.min(CANVAS_LIMIT, Math.max(0, value))
    }

    function clampDimension(value, min, max) {
      return Math.min(max, Math.max(min, value))
    }

    /** Snap a rounded card dimension to the same 8px grid as positions. */
    function snapSize(value) {
      return Math.round(value / GRID) * GRID
    }

    /** Snap one coordinate to the 8px grid. */
    function snapCoordinate(value) {
      return clampCoordinate(Math.round(value / GRID) * GRID)
    }

    /** `#0007`-style number, matching the Host and the agent tool. */
    function formatNumber(no) {
      return `#${String(no).padStart(4, '0')}`
    }

    /** Short relative timestamp for cards and list rows. */
    function relativeTime(timestamp, tr) {
      const delta = Date.now() - timestamp
      if (delta < 60_000) return tr('justNow')
      const minutes = Math.floor(delta / 60_000)
      if (minutes < 60) return tr('minutesAgo', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return tr('hoursAgo', { n: hours })
      const days = Math.floor(hours / 24)
      if (days < 7) return tr('daysAgo', { n: days })
      return new Date(timestamp).toLocaleDateString()
    }

    /** Visible title of a note, with the untitled fallback. */
    function noteName(note, t) {
      return note.title.trim() === '' ? t('untitled') : note.title.trim()
    }

    /** Localized autosave status text. */
    function statusText(status, t) {
      if (status === 'saving') return t('saving')
      if (status === 'saved') return t('saved')
      if (status === 'failed') return t('saveFailed')
      return ''
    }

    /** Send one request to the Host half and unwrap its JSON envelope. */
    async function call(method, path, body) {
      const init = { method, headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const response = await fetch(API + path, init)
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(`${method} ${path} → HTTP ${response.status}`)
      }
      if (payload.ok !== true) throw new Error(payload.error ?? `HTTP ${response.status}`)
      return payload
    }

    /** Render a dialog on `<body>` when react-dom is seeded, inline otherwise. */
    function Portal({ children }) {
      return createPortal === null ? children : createPortal(children, document.body)
    }

    /** Small toast with its own dismiss timer; a second call replaces the first. */
    function useToast() {
      const [message, setMessage] = useState(null)
      const timer = useRef(null)
      const show = useCallback((text) => {
        setMessage(text)
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => setMessage(null), 2400)
      }, [])
      useEffect(() => () => {
        if (timer.current !== null) clearTimeout(timer.current)
      }, [])
      return [message, show]
    }

    /**
     * Debounced autosave for one draft object. The first render (the loaded
     * note) is intentionally not saved; every later change schedules a write.
     * @param value - draft value; a fresh object identity marks a change.
     * @param save - async writer receiving the latest draft.
     * @param delay - quiet period before writing.
     * @returns `idle | saving | saved | failed`.
     */
    function useDebouncedSave(value, save, delay = 600) {
      const [status, setStatus] = useState('idle')
      const latest = useRef(value)
      latest.current = value
      const saveRef = useRef(save)
      saveRef.current = save
      const primed = useRef(false)
      useEffect(() => {
        if (!primed.current) {
          primed.current = true
          return undefined
        }
        setStatus('saving')
        const timer = setTimeout(() => {
          Promise.resolve(saveRef.current(latest.current))
            .then(() => setStatus('saved'))
            .catch(() => setStatus('failed'))
        }, delay)
        return () => clearTimeout(timer)
      }, [value, delay])
      return status
    }

    // ---------------------------------------------------------------- icons

    /** Shared shell for the small line icons, so every glyph matches in weight. */
    function lineIcon(paths, size) {
      return h('svg', {
        width: size ?? 14,
        height: size ?? 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      }, paths.map((d, index) => h('path', {
        key: index,
        d,
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      })))
    }

    const IconPlus = ({ size }) => lineIcon(['M8 3.2v9.6', 'M3.2 8h9.6'], size)
    const IconClose = ({ size }) => lineIcon(['M4 4l8 8', 'M12 4l-8 8'], size)
    const IconEdit = ({ size }) => lineIcon(['M3.2 12.8l1-3.1 6.3-6.3 2.1 2.1-6.3 6.3-3.1 1z', 'M9.4 4.6l2.1 2.1'], size)
    const IconTrash = ({ size }) => lineIcon([
      'M3.4 5.2h9.2',
      'M6.1 5.2V3.6h3.8v1.6',
      'M4.9 5.2l.5 7c.04.6.5 1 1.1 1h2.8c.6 0 1.06-.4 1.1-1l.5-7',
    ], size)

    /** Sidebar glyph: a sheet with a folded corner and two ruled lines. */
    function StickyIcon({ size }) {
      return h('svg', {
        width: size ?? 18,
        height: size ?? 18,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('path', {
          d: 'M3 2.8h7.2l2.8 2.8v7.6a.8.8 0 0 1-.8.8H3.8a.8.8 0 0 1-.8-.8V3.6a.8.8 0 0 1 .8-.8z',
          stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M10.2 2.9v2.3h2.7',
          stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M5.2 8h4.2M5.2 10.6h3',
          stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', opacity: 0.55,
        }),
      )
    }

    // ------------------------------------------------------------ stylesheet

    /** Component-local stylesheet; static text only, so no markup can leak through. */
    const STYLE = `
.sn-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  background:
    radial-gradient(900px 320px at 8% -12%, color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent), transparent 70%),
    var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.5;
}
.sn-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 11px;
  box-sizing: border-box;
  padding: calc(var(--dsh-frame-top-clearance, 0px) + 16px) 24px 12px;
}
.sn-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--dsw-alias-border-l1));
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-brand-primary);
}
.sn-headtext {
  min-width: 0;
  flex: 1 1 200px;
}
.sn-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.sn-intro {
  margin: 2px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.sn-count {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.sn-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: none;
  box-sizing: border-box;
  padding: 7px 13px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease, transform 80ms ease;
}
.sn-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-label-secondary) 35%, var(--dsw-alias-border-l1));
}
.sn-button:active:not(:disabled) {
  transform: translateY(1px);
}
.sn-button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.sn-button:disabled {
  opacity: 0.45;
  cursor: default;
}
.sn-button[data-primary='true'] {
  border-color: transparent;
  background: linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 90%, #fff 10%), var(--dsw-alias-brand-primary));
  color: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.16);
}
.sn-button[data-primary='true']:hover:not(:disabled) {
  border-color: transparent;
  background: linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 92%, #fff 8%), var(--dsw-alias-brand-primary));
  box-shadow: 0 4px 12px color-mix(in srgb, var(--dsw-alias-brand-primary) 32%, transparent), inset 0 1px 0 rgba(255, 255, 255, 0.18);
}
.sn-button.sn-danger {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 38%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.sn-button.sn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, transparent);
}
.sn-iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: color-mix(in srgb, var(--dsw-alias-label-primary) 72%, transparent);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.sn-iconbtn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
  color: var(--dsw-alias-label-primary);
}
.sn-iconbtn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.sn-iconbtn[data-active='true'] {
  color: var(--dsw-alias-brand-primary);
}
.sn-loading, .sn-failed {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  padding: 24px;
}
.sn-spinner {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--dsw-alias-label-secondary) 28%, transparent);
  border-top-color: var(--dsw-alias-brand-primary);
  animation: sn-spin 800ms linear infinite;
}
@keyframes sn-spin { to { transform: rotate(360deg); } }

/* ---- sticky canvas ---- */

.sn-canvaswrap {
  position: relative;
  flex: 1;
  min-height: 0;
  margin: 0 24px 24px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}
.sn-canvas {
  position: absolute;
  inset: 0;
  overflow: auto;
  background-image: radial-gradient(color-mix(in srgb, var(--dsw-alias-border-l2) 70%, transparent) 1px, transparent 1px);
  background-size: 24px 24px;
  background-position: 0 0;
}
.sn-canvas[data-dragging='true'] {
  cursor: grabbing;
}
.sn-world {
  position: relative;
  min-width: 100%;
  min-height: 100%;
}
.sn-canvasempty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 75%, transparent);
  font-size: 12.5px;
  pointer-events: none;
}
.sn-card {
  position: absolute;
  width: 240px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px 12px 8px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 11%, transparent);
  border-radius: 12px;
  background: var(--sn-paper, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.07), 0 6px 18px rgba(0, 0, 0, 0.05);
  transition: box-shadow 150ms ease, transform 140ms ease;
}
.sn-card:hover {
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.09), 0 10px 26px rgba(0, 0, 0, 0.08);
}
.sn-card[data-dragging='true'] {
  cursor: grabbing;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.24), 0 3px 8px rgba(0, 0, 0, 0.12);
  transform: rotate(-0.5deg);
}
.sn-card:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.sn-card[data-color='yellow'] { --sn-paper: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 20%, var(--dsw-alias-bg-layer-1)); }
.sn-card[data-color='mint'] { --sn-paper: color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, var(--dsw-alias-bg-layer-1)); }
.sn-card[data-color='pink'] { --sn-paper: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, var(--dsw-alias-bg-layer-1)); }
.sn-card[data-color='blue'] { --sn-paper: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1)); }
.sn-card[data-color='lilac'] { --sn-paper: color-mix(in srgb, #a78bda 18%, var(--dsw-alias-bg-layer-1)); }
.sn-card[data-color='gray'] { --sn-paper: color-mix(in srgb, var(--dsw-alias-state-idle-primary) 14%, var(--dsw-alias-bg-layer-1)); }
/* Edge grips live inside the card so its rounded clip stays intact. */
.sn-resize {
  position: absolute;
  z-index: 3;
  opacity: 0;
  touch-action: none;
}
.sn-card:hover .sn-resize,
.sn-card:focus-within .sn-resize,
.sn-card[data-resizing='true'] .sn-resize {
  opacity: 1;
}
.sn-resize[data-dir='e'] {
  top: 24px;
  right: 0;
  bottom: 24px;
  width: 4px;
  cursor: ew-resize;
}
.sn-resize[data-dir='s'] {
  left: 24px;
  right: 24px;
  bottom: 0;
  height: 4px;
  cursor: ns-resize;
}
.sn-resize[data-dir='se'] {
  right: 0;
  bottom: 0;
  width: 16px;
  height: 16px;
  cursor: nwse-resize;
}
.sn-resize[data-dir='e']::after,
.sn-resize[data-dir='s']::after {
  content: '';
  position: absolute;
  border-radius: 2px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 24%, transparent);
}
.sn-resize[data-dir='e']::after {
  top: 30%;
  bottom: 30%;
  right: 2.5px;
  width: 2px;
}
.sn-resize[data-dir='s']::after {
  left: 30%;
  right: 30%;
  bottom: 2.5px;
  height: 2px;
}
.sn-resize[data-dir='se']::after {
  content: '';
  position: absolute;
  right: 4px;
  bottom: 4px;
  width: 7px;
  height: 7px;
  border-right: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent);
  border-bottom: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent);
  border-radius: 0 0 3px 0;
}
/* A pressed grip lights up, so a resize always reads as a deliberate action. */
.sn-card[data-resizing='true'] .sn-resize[data-dir='e']::after,
.sn-card[data-resizing='true'] .sn-resize[data-dir='s']::after {
  background: var(--dsw-alias-brand-primary);
}
.sn-card[data-resizing='true'] .sn-resize[data-dir='se']::after {
  border-color: var(--dsw-alias-brand-primary);
}
.sn-cardactions {
  position: absolute;
  top: 6px;
  right: 6px;
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 120ms ease;
}
.sn-card:hover .sn-cardactions,
.sn-card:focus-within .sn-cardactions {
  opacity: 1;
}
.sn-cardtitle {
  margin: 0 0 4px;
  padding-right: 58px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.sn-card[data-sized='true'] .sn-cardbody {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
}
.sn-card[data-sized='true'] .sn-cardfoot {
  margin-top: auto;
}
.sn-card[data-resizing='true'] {
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.2), 0 3px 8px rgba(0, 0, 0, 0.1);
}
.sn-cardbody {
  margin: 0;
  max-height: 320px;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12.5px;
  line-height: 1.55;
  color: color-mix(in srgb, var(--dsw-alias-label-primary) 88%, transparent);
}
.sn-cardblank {
  margin: 0;
  font-size: 12.5px;
  font-style: italic;
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 70%, transparent);
}
.sn-cardfoot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 10.5px;
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 85%, transparent);
  font-variant-numeric: tabular-nums;
}
.sn-cardno {
  margin-left: auto;
  letter-spacing: 0.02em;
}

/* ---- dialogs & toast ---- */

.sn-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  padding: 24px;
  background: rgba(0, 0, 0, 0.28);
  animation: sn-fade 120ms ease;
}
.sn-overlay-top {
  z-index: 2147483200;
}
@keyframes sn-fade { from { opacity: 0; } }
.sn-dialog {
  display: flex;
  flex-direction: column;
  width: min(560px, 100%);
  max-height: min(82vh, 760px);
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  background: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.30);
  overflow: hidden;
  animation: sn-pop 140ms ease;
}
@keyframes sn-pop { from { opacity: 0; transform: translateY(8px) scale(0.985); } }
.sn-dialoghead {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px 4px 16px;
}
.sn-dialogtitle {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  letter-spacing: 0.01em;
}
.sn-dialoghead .sn-iconbtn {
  margin-left: auto;
}
.sn-colors {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 16px 2px;
}
.sn-swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent);
  border-radius: 50%;
  background: var(--sn-swatch, var(--dsw-alias-bg-layer-2));
  cursor: pointer;
  transition: transform 120ms ease, box-shadow 120ms ease;
}
.sn-swatch:hover {
  transform: scale(1.12);
}
.sn-swatch[data-active='true'] {
  box-shadow: 0 0 0 2px var(--dsw-alias-bg-overlay), 0 0 0 3.5px var(--dsw-alias-brand-primary);
}
.sn-swatch[data-color='yellow'] { --sn-swatch: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-bg-layer-1)); }
.sn-swatch[data-color='mint'] { --sn-swatch: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-bg-layer-1)); }
.sn-swatch[data-color='pink'] { --sn-swatch: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-bg-layer-1)); }
.sn-swatch[data-color='blue'] { --sn-swatch: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-bg-layer-1)); }
.sn-swatch[data-color='lilac'] { --sn-swatch: #b9a6e6; }
.sn-swatch[data-color='gray'] { --sn-swatch: color-mix(in srgb, var(--dsw-alias-state-idle-primary) 55%, var(--dsw-alias-bg-layer-1)); }
.sn-dialogtitleinput {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 16px 8px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  outline: none;
}
.sn-dialogtitleinput::placeholder {
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 70%, transparent);
  font-weight: 500;
}
.sn-dialogbody {
  flex: 1;
  min-height: 220px;
  max-height: 52vh;
  box-sizing: border-box;
  margin: 2px 16px 12px;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 1.65;
  resize: none;
  outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.sn-dialogbody:focus {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
}
.sn-dialogbody::placeholder {
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 65%, transparent);
}
.sn-dialogfoot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px 14px;
}
.sn-status {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  min-width: 30px;
}
.sn-status[data-state='saved'] {
  color: var(--dsw-alias-state-success-primary);
}
.sn-status[data-state='failed'] {
  color: var(--dsw-alias-state-error-primary);
}
.sn-dialoghint {
  margin-right: auto;
  font-size: 11px;
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 65%, transparent);
}
.sn-confirm {
  width: min(400px, 100%);
  padding: 18px 20px 16px;
}
.sn-confirmtitle {
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 600;
}
.sn-confirmtext {
  margin: 0 0 16px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 1.6;
  word-break: break-word;
}
.sn-confirmfoot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.sn-toast {
  position: fixed;
  left: 50%;
  bottom: 32px;
  z-index: 2147483400;
  transform: translateX(-50%);
  max-width: min(520px, 80vw);
  box-sizing: border-box;
  padding: 9px 16px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 1.4;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.20);
  animation: sn-toastin 160ms ease;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@keyframes sn-toastin { from { opacity: 0; transform: translate(-50%, 6px); } }

@media (max-width: 900px) {
  .sn-intro {
    display: none;
  }
}
@media (max-width: 680px) {
  .sn-head {
    padding-left: 16px;
    padding-right: 16px;
  }
  .sn-canvaswrap {
    margin-left: 16px;
    margin-right: 16px;
  }
}
`
    const STYLE_ATTR = 'data-dsh-sticky-notes-style'

    // --------------------------------------------------------- sticky panel

    /**
     * The sticky board: a free canvas where cards keep arbitrary positions,
     * dragged with the pointer, snapped to an 8px grid, brought to front by
     * their z-index, and edited in a portal dialog.
     * @param props - `t` bound dictionary and `tr` with placeholder support.
     * @returns the sticky panel page.
     */
    function StickyView({ t, tr }) {
      const [notes, setNotes] = useState([])
      const [phase, setPhase] = useState('loading')
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [editingId, setEditingId] = useState(null)
      const [confirmId, setConfirmId] = useState(null)
      const [dragPos, setDragPos] = useState(null)
      const [draggingId, setDraggingId] = useState(null)
      const [resizePos, setResizePos] = useState(null)
      const [resizingId, setResizingId] = useState(null)
      const [sizes, setSizes] = useState({})
      const [toast, showToast] = useToast()
      const mounted = useRef(true)
      const canvasRef = useRef(null)
      const worldRef = useRef(null)
      const dragRef = useRef(null)
      const resizeRef = useRef(null)
      const cardRefs = useRef(new Map())
      const sizeObserver = useRef(null)

      const load = useCallback(async () => {
        setPhase('loading')
        setError(null)
        try {
          const payload = await call('GET', '/state')
          if (!mounted.current) return
          setNotes(payload.notes)
          setPhase('ready')
        } catch (failure) {
          if (!mounted.current) return
          setError(String(failure.message ?? failure))
          setPhase('failed')
        }
      }, [])

      useEffect(() => {
        load()
        return () => { mounted.current = false }
      }, [load])

      // Card heights decide the canvas extent; one observer reports them all.
      useEffect(() => {
        const observer = new ResizeObserver((entries) => {
          setSizes((current) => {
            const next = { ...current }
            let changed = false
            for (const entry of entries) {
              const id = entry.target.getAttribute('data-note-id')
              // Border-box height: the world must cover the card including its
              // padding, otherwise a card near the bottom edge gets clipped.
              const height = Math.ceil(
                entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height,
              )
              if (id !== null && next[id] !== height) {
                next[id] = height
                changed = true
              }
            }
            return changed ? next : current
          })
        })
        sizeObserver.current = observer
        for (const node of cardRefs.current.values()) observer.observe(node)
        return () => {
          observer.disconnect()
          sizeObserver.current = null
        }
      }, [])

      const registerCard = useCallback((id, node) => {
        const previous = cardRefs.current.get(id)
        if (previous !== undefined && previous !== node) {
          sizeObserver.current?.unobserve(previous)
          cardRefs.current.delete(id)
        }
        if (node !== null) {
          cardRefs.current.set(id, node)
          sizeObserver.current?.observe(node)
        }
      }, [])

      // Responses may arrive out of order (bring-to-front, drag, resize, editor
      // autosave). A note only replaces the one in state when it is not older.
      const mergeNote = useCallback((next) => {
        setNotes((current) => current.map((item) => (
          item.id === next.id && next.updatedAt >= item.updatedAt ? next : item
        )))
      }, [])

      const patch = useCallback(async (id, changes) => {
        const payload = await call('PATCH', `/notes/${id}`, changes)
        mergeNote(payload.note)
        return payload.note
      }, [mergeNote])

      const onNoteSaved = useCallback((note) => {
        mergeNote(note)
      }, [mergeNote])

      const maxZ = notes.reduce((top, note) => (note.z > top ? note.z : top), 0)

      const bringFront = useCallback((note) => {
        const top = notes.reduce((value, item) => (item.z > value ? item.z : value), 0)
        if (note.z >= top) return
        const z = top + 1
        setNotes((current) => current.map((item) => (item.id === note.id ? { ...item, z } : item)))
        call('PATCH', `/notes/${note.id}`, { z }).then((payload) => {
          mergeNote(payload.note)
        }).catch(() => {})
      }, [notes])

      /** Create a note at one canvas point and open its editor. */
      const createNote = async (point) => {
        setBusy(true)
        try {
          const payload = await call('POST', '/notes', { x: point.x, y: point.y })
          setNotes((current) => [...current, payload.note])
          setEditingId(payload.note.id)
          showToast(tr('created'))
        } catch (failure) {
          showToast(String(failure.message ?? failure))
        } finally {
          setBusy(false)
        }
      }

      /** Cascade for the header button: offset from the last free spot. */
      const spawnPoint = () => {
        const index = notes.length
        return {
          x: snapCoordinate(120 + (index * 32) % 480),
          y: snapCoordinate(120 + (index * 40) % 400),
        }
      }

      const onCanvasDoubleClick = (event) => {
        if (event.target.closest('.sn-card') !== null) return
        const world = worldRef.current
        if (world === null) return
        const rect = world.getBoundingClientRect()
        createNote({
          x: snapCoordinate(event.clientX - rect.left),
          y: snapCoordinate(event.clientY - rect.top),
        })
      }

      // The threshold keeps a double-click from being read as a one-pixel drag.
      const beginDrag = (event, note) => {
        if (event.button !== 0) return
        if (event.target.closest('button, input, textarea, a, .sn-resize') !== null) return
        dragRef.current = {
          id: note.id,
          startX: event.clientX,
          startY: event.clientY,
          originX: note.x,
          originY: note.y,
          x: note.x,
          y: note.y,
          moved: false,
        }
        setDragPos({ id: note.id, x: note.x, y: note.y })
        setDraggingId(note.id)
        bringFront(note)
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Pointer capture is best-effort; dragging still works without it.
        }
      }

      const moveDrag = (event) => {
        const drag = dragRef.current
        if (drag === null) return
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        if (!drag.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
        drag.moved = true
        drag.x = snapCoordinate(drag.originX + dx)
        drag.y = snapCoordinate(drag.originY + dy)
        setDragPos({ id: drag.id, x: drag.x, y: drag.y })
      }

      // Drop the locked position only if it still is the one this drag placed.
      const releaseLock = (drag) => {
        setDragPos((current) => (
          current !== null && current.id === drag.id && current.x === drag.x && current.y === drag.y
            ? null
            : current
        ))
      }

      const endDrag = (event) => {
        const drag = dragRef.current
        if (drag === null) return
        dragRef.current = null
        setDraggingId(null)
        try {
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
        } catch {
          // Releasing twice is harmless.
        }
        if (!drag.moved) {
          releaseLock(drag)
          return
        }
        if (drag.x === drag.originX && drag.y === drag.originY) {
          releaseLock(drag)
          return
        }
        // Clearing the drag position before the response arrives would render
        // the card at its old coordinates for a frame and read as a flash, so
        // the pinned position stays until the saved note replaces it.
        patch(drag.id, { x: drag.x, y: drag.y })
          .then(() => releaseLock(drag), (failure) => {
            showToast(String(failure.message ?? failure))
            releaseLock(drag)
          })
      }

      const cancelDrag = () => {
        dragRef.current = null
        setDraggingId(null)
        setDragPos(null)
      }

      // Drop a locked size only if it still is the one this resize produced.
      const releaseSizeLock = (resize) => {
        setResizePos((current) => (
          current !== null && current.id === resize.id && current.w === resize.w && current.h === resize.h
            ? null
            : current
        ))
      }

      const beginResize = (event, note) => {
        if (event.button !== 0) return
        event.stopPropagation()
        event.preventDefault()
        const dir = String(event.currentTarget.getAttribute('data-dir'))
        const card = cardRefs.current.get(note.id) ?? null
        const measured = card === null ? 0 : Math.ceil(card.getBoundingClientRect().height)
        const autoH = note.h === 0
        const height = note.h > 0 ? note.h : (measured > 0 ? measured : 160)
        resizeRef.current = {
          id: note.id,
          dir,
          note,
          startX: event.clientX,
          startY: event.clientY,
          originW: note.w,
          originH: height,
          w: note.w,
          h: dir.includes('s') ? height : note.h,
          autoH,
          moved: false,
        }
        setResizePos({ id: note.id, w: note.w, h: dir.includes('s') ? height : note.h })
        setResizingId(note.id)
        bringFront(note)
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Pointer capture is best-effort; resizing still works without it.
        }
      }

      const moveResize = (event) => {
        const resize = resizeRef.current
        if (resize === null) return
        const dx = event.clientX - resize.startX
        const dy = event.clientY - resize.startY
        if (!resize.moved) {
          if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return
          // Pressed the edge by accident and dragged across it: the user wants
          // to move the card, so hand the gesture over instead of resizing.
          if (resize.dir !== 'se') {
            const cross = resize.dir === 'e' ? Math.abs(dy) : Math.abs(dx)
            const along = resize.dir === 'e' ? Math.abs(dx) : Math.abs(dy)
            if (cross > along) {
              resizeRef.current = null
              setResizingId(null)
              setResizePos(null)
              const x = snapCoordinate(resize.note.x + dx)
              const y = snapCoordinate(resize.note.y + dy)
              dragRef.current = {
                id: resize.note.id,
                startX: resize.startX,
                startY: resize.startY,
                originX: resize.note.x,
                originY: resize.note.y,
                x,
                y,
                moved: true,
              }
              setDragPos({ id: resize.note.id, x, y })
              setDraggingId(resize.note.id)
              bringFront(resize.note)
              return
            }
          }
        }
        resize.moved = true
        if (resize.dir.includes('e')) {
          resize.w = snapSize(clampDimension(resize.originW + dx, MIN_CARD_W, MAX_CARD_W))
        }
        if (resize.dir.includes('s')) {
          resize.h = snapSize(clampDimension(resize.originH + dy, MIN_CARD_H, MAX_CARD_H))
        }
        setResizePos({ id: resize.id, w: resize.w, h: resize.h })
      }

      const endResize = (event) => {
        const resize = resizeRef.current
        if (resize === null) return
        resizeRef.current = null
        setResizingId(null)
        try {
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
        } catch {
          // Releasing twice is harmless.
        }
        const changed = resize.moved
          && (resize.w !== resize.originW || resize.h !== resize.originH)
        if (!changed) {
          releaseSizeLock(resize)
          return
        }
        // Which dimensions to persist: an east-edge drag must not pin a
        // previously automatic height.
        const changes = {}
        if (resize.dir.includes('e')) changes.w = resize.w
        if (resize.dir.includes('s')) changes.h = resize.h
        // Same pinning rule as dragging: the locked size stays until the saved
        // note arrives, so the card cannot snap back for a frame.
        patch(resize.id, changes)
          .then(() => releaseSizeLock(resize), (failure) => {
            showToast(String(failure.message ?? failure))
            releaseSizeLock(resize)
          })
      }

      const cancelResize = () => {
        resizeRef.current = null
        setResizingId(null)
        setResizePos(null)
      }

      const deleteNote = async (note) => {
        try {
          await call('DELETE', `/notes/${note.id}`)
          setNotes((current) => current.filter((item) => item.id !== note.id))
          setEditingId(null)
          setConfirmId(null)
          showToast(tr('deleted'))
        } catch (failure) {
          showToast(String(failure.message ?? failure))
        }
      }

      const editing = editingId === null ? null : (notes.find((note) => note.id === editingId) ?? null)
      const confirming = confirmId === null ? null : (notes.find((note) => note.id === confirmId) ?? null)
      // The world only needs to be as large as the furthest card; CSS keeps it
      // at least as big as the viewport without measuring it in JavaScript.
      const worldWidth = notes.reduce(
        (max, note) => Math.max(max, note.x + (note.w || CARD_WIDTH) + CANVAS_PAD),
        0,
      )
      const worldHeight = notes.reduce(
        (max, note) => Math.max(max, note.y + (note.h > 0 ? note.h : (sizes[note.id] ?? 160)) + CANVAS_PAD),
        0,
      )

      return h('div', { className: 'sn-root' },
        h('style', { [STYLE_ATTR]: '1' }, STYLE),
        h('header', { className: 'sn-head' },
          h('span', { className: 'sn-badge' }, h(StickyIcon, { size: 18 })),
          h('div', { className: 'sn-headtext' },
            h('h1', { className: 'sn-title' }, t('stickyTitle')),
            h('p', { className: 'sn-intro' }, t('stickyIntro')),
          ),
          h('span', { className: 'sn-count' }, tr('noteCount', { n: notes.length })),
          h('button', {
            type: 'button',
            className: 'sn-button',
            'data-primary': 'true',
            disabled: busy || phase !== 'ready',
            onClick: () => createNote(spawnPoint()),
          }, h(IconPlus, { size: 14 }), t('newSticky')),
        ),
        phase === 'loading'
          ? h('div', { className: 'sn-loading' }, h('span', { className: 'sn-spinner' }), t('loading'))
          : phase === 'failed'
            ? h('div', { className: 'sn-failed' },
              h('span', null, `${t('failed')}：${error ?? ''}`),
              h('button', { type: 'button', className: 'sn-button', onClick: load }, t('retry')))
            : h('div', { className: 'sn-canvaswrap' },
              h('div', {
                className: 'sn-canvas',
                ref: canvasRef,
                'data-dragging': draggingId !== null ? 'true' : undefined,
                onDoubleClick: onCanvasDoubleClick,
              },
                h('div', {
                  className: 'sn-world',
                  ref: worldRef,
                  style: {
                    width: worldWidth > 0 ? `${worldWidth}px` : undefined,
                    height: worldHeight > 0 ? `${worldHeight}px` : undefined,
                  },
                },
                  notes.map((note) => h(StickyCard, {
                    key: note.id,
                    note,
                    t,
                    tr,
                    position: dragPos !== null && dragPos.id === note.id ? dragPos : null,
                    size: resizePos !== null && resizePos.id === note.id ? resizePos : null,
                    dragging: draggingId === note.id,
                    resizing: resizingId === note.id,
                    registerCard,
                    onPointerDown: beginDrag,
                    onPointerMove: moveDrag,
                    onPointerUp: endDrag,
                    onPointerCancel: cancelDrag,
                    onResizeStart: beginResize,
                    onResizeMove: moveResize,
                    onResizeEnd: endResize,
                    onResizeCancel: cancelResize,
                    onEdit: (target) => setEditingId(target.id),
                    onDelete: (target) => setConfirmId(target.id),
                  })),
                ),
              ),
              notes.length === 0
                ? h('div', { className: 'sn-canvasempty' },
                  h(StickyIcon, { size: 28 }),
                  h('span', null, t('empty')))
                : null,
            ),
        editing === null ? null : h(EditorDialog, {
          key: editing.id,
          note: editing,
          t,
          tr,
          showToast,
          onSaved: onNoteSaved,
          onClose: () => setEditingId(null),
          onDelete: () => setConfirmId(editing.id),
        }),
        confirming === null ? null : h(ConfirmDialog, {
          title: t('confirmDeleteTitle'),
          message: tr('confirmDeleteText', { title: noteName(confirming, t) }),
          confirmLabel: t('delete'),
          cancelLabel: t('cancel'),
          onConfirm: () => deleteNote(confirming),
          onClose: () => setConfirmId(null),
        }),
        toast === null ? null : h(Toast, { message: toast }),
      )
    }

    /**
     * One sticky card. The card is the drag handle; its toolbar buttons and
     * editor live above the drag layer.
     */
    function StickyCard({
      note, t, tr, position, size, dragging, resizing, registerCard,
      onPointerDown, onPointerMove, onPointerUp, onPointerCancel,
      onResizeStart, onResizeMove, onResizeEnd, onResizeCancel,
      onEdit, onDelete,
    }) {
      const x = position === null ? note.x : position.x
      const y = position === null ? note.y : position.y
      const width = size === null ? (note.w || CARD_WIDTH) : size.w
      const lockedHeight = size === null ? note.h : size.h
      const height = lockedHeight > 0 ? lockedHeight : null
      const hasContent = note.title.trim() !== '' || note.body !== ''
      return h('article', {
        className: 'sn-card',
        'data-color': note.color,
        'data-note-id': note.id,
        'data-dragging': dragging ? 'true' : undefined,
        'data-resizing': resizing ? 'true' : undefined,
        'data-sized': height === null ? undefined : 'true',
        ref: (node) => registerCard(note.id, node),
        style: {
          left: `${x}px`,
          top: `${y}px`,
          width: `${width}px`,
          height: height === null ? undefined : `${height}px`,
          zIndex: position === null && size === null && !resizing ? note.z : 100000,
        },
        tabIndex: 0,
        role: 'button',
        'aria-label': noteName(note, t),
        onPointerDown: (event) => onPointerDown(event, note),
        onPointerMove,
        onPointerUp,
        onPointerCancel,
        onDoubleClick: () => onEdit(note),
        onKeyDown: (event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            onEdit(note)
          }
        },
      },
        h('div', { className: 'sn-cardactions' },
          h('button', {
            type: 'button',
            className: 'sn-iconbtn',
            title: t('edit'),
            'aria-label': t('edit'),
            onClick: () => onEdit(note),
          }, h(IconEdit, { size: 12 })),
          h('button', {
            type: 'button',
            className: 'sn-iconbtn',
            title: t('delete'),
            'aria-label': t('delete'),
            onClick: () => onDelete(note),
          }, h(IconTrash, { size: 12 })),
        ),
        note.title.trim() === '' ? null : h('h3', { className: 'sn-cardtitle' }, note.title),
        note.body === ''
          ? (hasContent ? null : h('p', { className: 'sn-cardblank' }, t('blank')))
          : h('p', { className: 'sn-cardbody' }, note.body),
        h('div', { className: 'sn-cardfoot' },
          h('span', null, relativeTime(note.updatedAt, tr)),
          h('span', { className: 'sn-cardno' }, formatNumber(note.no)),
        ),
        h('span', {
          className: 'sn-resize',
          'data-dir': 'e',
          onPointerDown: (event) => onResizeStart(event, note),
          onPointerMove: onResizeMove,
          onPointerUp: onResizeEnd,
          onPointerCancel: onResizeCancel,
        }),
        h('span', {
          className: 'sn-resize',
          'data-dir': 's',
          onPointerDown: (event) => onResizeStart(event, note),
          onPointerMove: onResizeMove,
          onPointerUp: onResizeEnd,
          onPointerCancel: onResizeCancel,
        }),
        h('span', {
          className: 'sn-resize',
          'data-dir': 'se',
          onPointerDown: (event) => onResizeStart(event, note),
          onPointerMove: onResizeMove,
          onPointerUp: onResizeEnd,
          onPointerCancel: onResizeCancel,
        }),
      )
    }

    /** Portal dialog that edits one sticky note; every keystroke autosaves. */
    function EditorDialog({ note, t, tr, showToast, onSaved, onClose, onDelete }) {
      const [draft, setDraft] = useState(() => ({ title: note.title, body: note.body, color: note.color }))
      const draftRef = useRef(draft)
      draftRef.current = draft
      const initialRef = useRef(JSON.stringify(draft))
      const titleRef = useRef(null)
      const status = useDebouncedSave(draft, async (value) => {
        const payload = await call('PATCH', `/notes/${note.id}`, value)
        onSaved(payload.note)
      })

      useEffect(() => {
        titleRef.current?.focus()
      }, [])

      const close = useCallback(async () => {
        const current = draftRef.current
        if (JSON.stringify(current) !== initialRef.current) {
          try {
            const payload = await call('PATCH', `/notes/${note.id}`, current)
            onSaved(payload.note)
          } catch (failure) {
            showToast(String(failure.message ?? failure))
          }
        }
        onClose()
      }, [note.id, onSaved, onClose, showToast])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            close()
          }
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [close])

      return h(Portal, null,
        h('div', {
          className: 'sn-overlay',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) close()
          },
        },
          h('div', {
            className: 'sn-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('editSticky'),
          },
            h('div', { className: 'sn-dialoghead' },
              h('span', { className: 'sn-dialogtitle' }, t('editSticky')),
              h('span', { className: 'sn-cardno' }, formatNumber(note.no)),
              h('button', {
                type: 'button',
                className: 'sn-iconbtn',
                title: t('close'),
                'aria-label': t('close'),
                onClick: close,
              }, h(IconClose, { size: 13 })),
            ),
            h('div', { className: 'sn-colors', role: 'group', 'aria-label': t('color') },
              COLORS.map((color) => h('button', {
                key: color,
                type: 'button',
                className: 'sn-swatch',
                'data-color': color,
                'data-active': draft.color === color ? 'true' : undefined,
                'aria-pressed': draft.color === color,
                title: t(`color_${color}`),
                'aria-label': t(`color_${color}`),
                onClick: () => setDraft((current) => ({ ...current, color })),
              }))),
            h('input', {
              ref: titleRef,
              className: 'sn-dialogtitleinput',
              value: draft.title,
              placeholder: t('titlePlaceholder'),
              maxLength: TITLE_LIMIT,
              onChange: (event) => { const next = event.currentTarget.value; setDraft((current) => ({ ...current, title: next })) },
            }),
            h('textarea', {
              className: 'sn-dialogbody',
              value: draft.body,
              placeholder: t('bodyPlaceholder'),
              maxLength: STICKY_BODY_LIMIT,
              spellCheck: false,
              onChange: (event) => { const next = event.currentTarget.value; setDraft((current) => ({ ...current, body: next })) },
            }),
            h('div', { className: 'sn-dialogfoot' },
              h('span', { className: 'sn-status', 'data-state': status }, statusText(status, t)),
              h('span', { className: 'sn-dialoghint' }, t('saveHint')),
              h('button', {
                type: 'button',
                className: 'sn-button sn-danger',
                onClick: onDelete,
              }, t('delete')),
              h('button', { type: 'button', className: 'sn-button', onClick: close }, t('close')),
            ),
          ),
        ),
      )
    }

    // ------------------------------------------------------ shared overlays

    /** Confirmation for destructive actions; the only modal with a danger CTA. */
    function ConfirmDialog({ title, message, confirmLabel, cancelLabel, onConfirm, onClose }) {
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [onClose])
      return h(Portal, null,
        h('div', {
          className: 'sn-overlay sn-overlay-top',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onClose()
          },
        },
          h('div', {
            className: 'sn-dialog sn-confirm',
            role: 'alertdialog',
            'aria-modal': 'true',
            'aria-label': title,
          },
            h('h2', { className: 'sn-confirmtitle' }, title),
            h('p', { className: 'sn-confirmtext' }, message),
            h('div', { className: 'sn-confirmfoot' },
              h('button', { type: 'button', className: 'sn-button', onClick: onClose }, cancelLabel),
              h('button', { type: 'button', className: 'sn-button sn-danger', onClick: onConfirm }, confirmLabel),
            ),
          ),
        ),
      )
    }

    /** Bottom-center status toast, portaled so no panel overflow can clip it. */
    function Toast({ message }) {
      return h(Portal, null, h('div', { className: 'sn-toast', role: 'status' }, message))
    }

    // ------------------------------------------------------------- register

    /**
     * Client plugin body: dictionaries, the sticky board, and the sidebar entry
     * that opens it. Every registration goes through `ctx.slots.inject`, so it
     * installs when its slot exists and disposes with this plugin.
     * @param ctx - Client plugin context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'sticky-notes: dictionaries')
      const t = ctx.locale.bind(NS)
      const tr = (key, vars) => interpolate(typeof t(key) === 'string' ? t(key) : key, vars)
      const StickyPanel = (props) => h(StickyView, { ...props, t, tr })

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_STICKY,
        locale: NS,
      }, StickyPanel))

      // Sticky notes sit directly below Automation tasks (10) and the Todo
      // board (20) in the sidebar column.
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_STICKY,
        order: 30,
        locale: NS,
        label: () => t('panel_sticky'),
      }, StickyIcon))
    }

    return { inject: ['slots', 'locale'], apply }
  },
})