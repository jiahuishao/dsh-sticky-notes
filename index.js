/**
 * Sticky notes — Host half.
 *
 * Two responsibilities, both registered inside `apply` so the loader can
 * dispose them:
 *
 * 1. Own the durable notes: one storage domain (`notes`) opened through
 *    `ctx.storageDomain`, so records live in `$DSH_HOME/storages/` and survive
 *    restarts and upgrades. A sticky note carries canvas coordinates and a
 *    paper color, both edited from the board.
 * 2. Answer the browser half: a small same-origin JSON API on `ctx.webServer`
 *    under `/dsh-notes/api`, plus one model-facing tool (`sticky_note`) over
 *    the same records.
 *
 * The package intentionally imports NOTHING from `@deepseek-ai/*`: an installed
 * bundle resolves bare specifiers from the profile, which holds no DSH packages.
 * Everything the domain facility needs from a spec is `{ name, version, tables }`
 * where each table carries a `valueSchema` with a `parse(value)` that throws on
 * an invalid record, so the spec below is declared by hand. Keeping the
 * dependency at zero also keeps this working across DSH upgrades.
 */

/** Storage domain identity; also the backend unit name, hence the name regex. */
const DOMAIN_NAME = 'notes'
/** Domain format version, stamped into the durable unit on every write. */
const DOMAIN_VERSION = 1
/** Single table holding every note. */
const TABLE = 'notes'
/** API prefix owned by this plugin; the Client half hard-codes the same value. */
const API_PATH = '/dsh-notes/api'
/** Upper bound for one request body: a note is small, a megabyte is a mistake. */
const MAX_BODY_BYTES = 256 * 1024
/** Paper colors a note can use. */
const COLORS = ['yellow', 'mint', 'pink', 'blue', 'lilac', 'gray']
/** Hard limits shared with the panel and the tool. */
const TITLE_LIMIT = 200
const BODY_LIMIT = 4000
/** Sticky coordinates are clamped to a finite canvas so a note cannot be lost. */
const CANVAS_LIMIT = 4000
/** Card size bounds; a fixed height of 0 keeps the card growing with its content. */
const DEFAULT_WIDTH = 240
const MIN_WIDTH = 160
const MAX_WIDTH = 480
const MIN_HEIGHT = 90
const MAX_HEIGHT = 600

/** A request the Client half got wrong; `status` becomes the HTTP status code. */
class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Validate the domain's global singleton and return its normalized form.
 *
 * The global slot holds the notes-wide high-water mark, so a deleted note never
 * frees its number. Missing or `null` means "no global written yet".
 * @param raw - the decoded global as read from the medium.
 * @returns the normalized global value.
 */
function parseMeta(raw) {
  if (raw === null || raw === undefined) return { nextNo: 1 }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('notes metadata must be an object')
  }
  const nextNo = raw.nextNo
  if (typeof nextNo !== 'number' || !Number.isInteger(nextNo) || nextNo < 1) {
    throw new Error("field 'nextNo' must be a positive integer")
  }
  return { nextNo }
}

/**
 * Validate one stored note and return its normalized form.
 *
 * This is the domain's `valueSchema.parse`: the storage facility calls it for
 * every record at `open` and rejects the whole domain when it throws. Reads are
 * therefore typed by construction, and a hand-edited storage file fails loud
 * instead of reaching the UI half-parsed. Optional fields get defaults so a
 * note written by an older build still opens.
 * @param raw - the decoded record as read from the medium.
 * @returns the normalized record.
 */
function parseNote(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('a note record must be an object')
  }
  const record = raw
  if (typeof record.id !== 'string' || record.id === '') {
    throw new Error("field 'id' must be a non-empty string")
  }
  if (typeof record.title !== 'string') {
    throw new Error("field 'title' must be a string")
  }
  if (typeof record.body !== 'string') {
    throw new Error("field 'body' must be a string")
  }
  if (!COLORS.includes(record.color)) {
    throw new Error(`field 'color' must be one of ${COLORS.join(', ')}`)
  }
  if (typeof record.x !== 'number' || !Number.isFinite(record.x)) {
    throw new Error("field 'x' must be a finite number")
  }
  if (typeof record.y !== 'number' || !Number.isFinite(record.y)) {
    throw new Error("field 'y' must be a finite number")
  }
  if (typeof record.z !== 'number' || !Number.isFinite(record.z)) {
    throw new Error("field 'z' must be a finite number")
  }
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) {
    throw new Error("field 'createdAt' must be a finite number")
  }
  return {
    id: record.id,
    no: typeof record.no === 'number' && Number.isInteger(record.no) && record.no > 0 ? record.no : 0,
    title: record.title,
    body: record.body,
    color: record.color,
    x: clampCoordinate(record.x),
    y: clampCoordinate(record.y),
    w: sizeOr(record.w, DEFAULT_WIDTH, MIN_WIDTH, MAX_WIDTH),
    h: record.h === 0 ? 0 : sizeOr(record.h, 0, MIN_HEIGHT, MAX_HEIGHT),
    z: record.z,
    createdAt: record.createdAt,
    updatedAt: typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : record.createdAt,
  }
}

/**
 * The domain declaration, in the shape `ctx.storageDomain.open` consumes.
 * @see {@link parseNote} for the per-table schema.
 */
const domainSpec = {
  name: DOMAIN_NAME,
  version: DOMAIN_VERSION,
  tables: {
    [TABLE]: { valueSchema: { parse: parseNote } },
  },
  // The notes-wide number high-water mark lives in the domain's global slot,
  // so it is written atomically with the table and survives reloads.
  global: { schema: { parse: parseMeta }, initial: { nextNo: 1 } },
}

/** Serialized creation tail: two creates must not read the same number. */
let createTail = Promise.resolve()

/** Required storage capabilities. */
export const inject = ['storageDomain', 'tools']

/**
 * Host plugin body: open the domain, publish the notes API, publish the tool.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  let domain
  let failure

  // Opening is asynchronous while the durable medium is read and validated.
  // Every request awaits this promise, so a slow medium delays the first
  // response instead of answering from a half-loaded notes file.
  const ready = ctx.storageDomain.open(domainSpec).then(async (opened) => {
    await ensureNumbers(opened)
    domain = opened
  }).catch((error) => {
    failure = error
    ctx.logger?.error?.(`sticky-notes: opening domain '${DOMAIN_NAME}' failed: ${String(error?.message ?? error)}`)
  })

  // The caller owns the domain handle; close it when this plugin unloads so a
  // reload re-opens the medium instead of hitting `already-open`.
  ctx.effect(() => async () => {
    await ready
    await domain?.close()
  }, 'sticky-notes: storage domain')

  // One model-facing surface over the same storage the panel writes: the agent
  // quotes a number and reads or changes that note. Parameters are
  // hand-validated because plugins cannot import `defineTool`.
  ctx.effect(() => ctx.tools.register({
    name: 'sticky_note',
    description: 'Read and change the sticky notes shared with the Sticky notes panel. '
      + 'Notes are quoted by the number shown in the panel: pass action "get" with number (7 or #0007). '
      + 'Use "list" to see notes, "search" to find text in titles and bodies, '
      + '"create" to add a note (it may carry x/y canvas coordinates), '
      + '"append" to add a line to an existing note, and "update" or "delete" to change one.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'search', 'create', 'append', 'update', 'delete'],
          description: 'Operation: list notes, get one note, search notes, create a note, append a line to a note, update a note, or delete a note.',
        },
        number: {
          type: 'integer',
          description: 'Note number (7 means #0007). Required for get, append, update and delete.',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive text to look for in titles and bodies. Required for search; optional for list.',
        },
        title: {
          type: 'string',
          description: 'Note title. Optional on create and update.',
        },
        body: {
          type: 'string',
          description: 'Note body. Replaces the whole body on create/update; limited to 4000 characters.',
        },
        text: {
          type: 'string',
          description: 'Line to append to the note body. Required for append.',
        },
        color: {
          type: 'string',
          enum: COLORS,
          description: 'Paper color of a sticky note.',
        },
        x: {
          type: 'number',
          description: 'Canvas x coordinate for a sticky note, in pixels (0-4000).',
        },
        y: {
          type: 'number',
          description: 'Canvas y coordinate for a sticky note, in pixels (0-4000).',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          text: { type: 'string' },
        },
        required: ['ok', 'text'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    async execute(args) {
      await ready
      if (failure !== undefined) throw new Error('notes storage is unavailable')
      const input = typeof args === 'object' && args !== null ? args : {}
      const action = input.action

      if (action === 'list' || action === 'search') {
        const query = typeof input.query === 'string' ? input.query.trim() : ''
        if (action === 'search' && query === '') throw new Error('query is required for search')
        const notes = listNotes(domain)
          .filter((note) => query === '' || matchesQuery(note, query))
          .sort((a, b) => a.no - b.no)
        if (notes.length === 0) {
          return { ok: true, text: action === 'search' ? 'No note matches that search.' : 'There are no sticky notes.' }
        }
        return { ok: true, text: notes.map(noteLine).join('\n') }
      }

      if (action === 'create') {
        const title = typeof input.title === 'string' ? input.title.trim() : ''
        const body = typeof input.body === 'string' ? input.body : ''
        if (title === '' && body.trim() === '') {
          throw new Error('a note needs a title or a body')
        }
        const note = await createNote(domain, {
          title,
          body,
          color: input.color,
          x: input.x,
          y: input.y,
        })
        return { ok: true, text: `Created ${formatNumber(note.no)} ${displayTitle(note)}` }
      }

      if (action === 'get' || action === 'append' || action === 'update' || action === 'delete') {
        const number = typeof input.number === 'number' ? input.number : Number.NaN
        if (!Number.isInteger(number) || number <= 0) {
          throw new Error(`number (an integer such as 7 for #0007) is required for ${action}`)
        }
        const note = findNote(domain, String(number))

        if (action === 'get') return { ok: true, text: noteDetails(note) }

        if (action === 'append') {
          const text = typeof input.text === 'string' ? input.text : ''
          if (text.trim() === '') throw new Error('text is required for append')
          const next = await patchNote(domain, note.id, { body: `${note.body}\n${text}` })
          return { ok: true, text: `Appended to ${formatNumber(next.no)} ${displayTitle(next)}` }
        }

        if (action === 'update') {
          const next = await patchNote(domain, note.id, {
            title: input.title,
            body: input.body,
            color: input.color,
            x: input.x,
            y: input.y,
          })
          return { ok: true, text: `Updated ${formatNumber(next.no)} ${displayTitle(next)}` }
        }

        await domain.table(TABLE).delete(note.id)
        return { ok: true, text: `Deleted ${formatNumber(note.no)} ${displayTitle(note)}` }
      }

      throw new Error(`unknown action ${JSON.stringify(action)}; expected list, get, search, create, append, update or delete`)
    },
  }), 'sticky-notes: agent tools')

  /**
   * Answer one request on the notes API.
   * @param req - the incoming request.
   * @param res - the response to own to completion.
   */
  const handler = async (req, res) => {
    // The page is served from this same origin and carries its own auth cookie;
    // this guard keeps other local pages from driving the API through a browser.
    if (!isSameOrigin(req)) return json(res, 403, { ok: false, error: 'cross-origin request refused' })

    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    const route = url.pathname.slice(API_PATH.length).replace(/\/+$/, '')

    try {
      await ready
      if (failure !== undefined) throw new HttpError(503, 'notes storage is unavailable')

      if (route === '' || route === '/state') {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'use GET')
        return json(res, 200, { ok: true, notes: listNotes(domain) }, req.method === 'HEAD')
      }

      if (route === '/notes') {
        if (req.method !== 'POST') throw new HttpError(405, 'use POST')
        const body = await readJson(req)
        const note = await createNote(domain, body)
        return json(res, 201, { ok: true, note })
      }

      const match = /^\/notes\/([^/]+)$/.exec(route)
      if (match !== null) {
        const ref = decodeURIComponent(match[1])
        if (req.method === 'GET' || req.method === 'HEAD') {
          return json(res, 200, { ok: true, note: findNote(domain, ref) }, req.method === 'HEAD')
        }
        if (req.method === 'PATCH') {
          const body = await readJson(req)
          return json(res, 200, { ok: true, note: await patchNote(domain, findNote(domain, ref).id, body) })
        }
        if (req.method === 'DELETE') {
          const removed = await domain.table(TABLE).delete(findNote(domain, ref).id)
          if (!removed) throw new HttpError(404, 'no such note')
          return json(res, 200, { ok: true })
        }
        throw new HttpError(405, 'use GET, PATCH or DELETE')
      }

      throw new HttpError(404, 'no such route')
    } catch (error) {
      if (error instanceof HttpError) return json(res, error.status, { ok: false, error: error.message })
      if (error?.code === 'missing-key') return json(res, 404, { ok: false, error: 'no such note' })
      ctx.logger?.error?.(`sticky-notes: ${req.method} ${url.pathname} failed: ${String(error?.stack ?? error)}`)
      return json(res, 500, { ok: false, error: String(error?.message ?? error) })
    }
  }

  // A headless profile has no browser carrier: the notes still open, the API
  // simply has no listener. Bind through `ctx.inject` rather than a one-time
  // `ctx.get`: the Web app may replace its `webServer` service after a restart,
  // and a captured instance would keep answering on the dead server.
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer
    webCtx.effect(() => webServer.register({ kind: 'prefix', path: API_PATH, handler }),
      'sticky-notes: notes api')
  })
}

/** True when the request comes from the page's own origin. */
function isSameOrigin(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  const host = req.headers.host
  if (host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** Decode one JSON request body, refusing an oversized one. */
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'request body is too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (size === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new HttpError(400, 'request body must be JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** Write one JSON response. */
function json(res, status, body, headOnly = false) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(payload)),
  })
  res.end(headOnly ? undefined : payload)
}

/** Validate a paper color. */
function validateColor(value) {
  if (!COLORS.includes(value)) throw new HttpError(400, `color must be one of ${COLORS.join(', ')}`)
  return value
}

/** Clamp one canvas coordinate into the finite board. */
function clampCoordinate(value) {
  return Math.min(CANVAS_LIMIT, Math.max(0, value))
}

/** Normalize a supplied coordinate, or use the fallback when omitted. */
function coordinateOr(value, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, 'x and y must be finite numbers')
  }
  return clampCoordinate(value)
}

/** Clamp a card dimension into its allowed range, rounded to whole pixels. */
function sizeOr(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.round(Math.min(max, Math.max(min, value)))
}

/** Normalize a supplied z-index, or use the fallback when omitted. */
function numberOr(value, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new HttpError(400, 'z must be a non-negative finite number')
  }
  return value
}

/** Validate a note body against the limit. */
function noteBody(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'body must be a string')
  if (value.length > BODY_LIMIT) throw new HttpError(400, `a note body is limited to ${BODY_LIMIT} characters`)
  return value
}

/** `#0007`-style note number, the form the panel and the agent both quote. */
function formatNumber(no) {
  return `#${String(no).padStart(4, '0')}`
}

/** Title shown when a note has none yet. */
function displayTitle(note) {
  return note.title.trim() === '' ? '(untitled)' : note.title.trim()
}

/** One-line body excerpt for tool listings. */
function excerpt(text, limit) {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

/** One tool-list line: number, title, body excerpt. */
function noteLine(note) {
  const head = `${formatNumber(note.no)} ${displayTitle(note)}`
  const body = excerpt(note.body, 80)
  return body === '' ? head : `${head} — ${body}`
}

/** Full tool view of one note. */
function noteDetails(note) {
  const lines = [
    `${formatNumber(note.no)} ${displayTitle(note)}`,
    `created: ${new Date(note.createdAt).toISOString()}`,
    `updated: ${new Date(note.updatedAt).toISOString()}`,
    `position: ${note.x}, ${note.y}`,
    `size: ${note.w} x ${note.h > 0 ? note.h : 'auto'}`,
    '',
    note.body === '' ? '(no body)' : note.body,
  ]
  return lines.join('\n')
}

/** Case-insensitive substring match over title and body. */
function matchesQuery(note, query) {
  const needle = query.toLowerCase()
  return note.title.toLowerCase().includes(needle)
    || note.body.toLowerCase().includes(needle)
}

/** Every note currently stored, in insertion order. */
function listNotes(domain) {
  const notes = []
  for (const [, note] of domain.table(TABLE).entries()) notes.push(note)
  return notes
}

/** Highest number issued so far, 0 when the table is empty. */
function maxNumber(domain) {
  let max = 0
  for (const [, note] of domain.table(TABLE).entries()) {
    if (note.no > max) max = note.no
  }
  return max
}

/** Resolve a route reference: a bare number (or `#number`) selects by number, anything else by id. */
function findNote(domain, ref) {
  const table = domain.table(TABLE)
  const numbered = /^#?(\d{1,9})$/.exec(ref)
  if (numbered !== null) {
    const no = Number(numbered[1])
    for (const [, note] of table.entries()) {
      if (note.no === no) return note
    }
    throw new HttpError(404, `no note numbered #${String(no).padStart(4, '0')}`)
  }
  const note = table.get(ref)
  if (note === undefined) throw new HttpError(404, 'no such note')
  return note
}

/**
 * Give the counter to notes written before numbering existed, then move the
 * high-water mark past every stored number. Runs once per domain open, before
 * the first request is served, so the visible panel is always numbered.
 * @param domain - the freshly opened domain.
 */
async function ensureNumbers(domain) {
  const table = domain.table(TABLE)
  const notes = listNotes(domain)
  const unnumbered = notes.filter((note) => note.no === 0).sort((a, b) => a.createdAt - b.createdAt)
  let next = Math.max(maxNumber(domain) + 1, domain.global.get().nextNo)
  for (const note of unnumbered) {
    const numbered = { ...note, no: next++ }
    await table.put(numbered.id, numbered)
  }
  if (domain.global.get().nextNo < next) await domain.global.set({ nextNo: next })
}

/**
 * Create one note from a request body. Creations are serialized so that two
 * near-simultaneous requests cannot read the same counter value: the number is
 * allocated, stored with the note, and only then raises the global counter.
 * @param domain - the opened domain.
 * @param body - decoded JSON body.
 * @returns the stored note.
 */
function createNote(domain, body) {
  const run = createTail.then(() => createNoteNow(domain, body), () => createNoteNow(domain, body))
  createTail = run.then(() => undefined, () => undefined)
  return run
}

/**
 * Allocate the next number and store one note. Callers must hold the
 * `createTail` slot.
 * @param domain - the opened domain.
 * @param body - decoded JSON body.
 * @returns the stored note.
 */
async function createNoteNow(domain, body) {
  const input = typeof body === 'object' && body !== null ? body : {}
  const now = Date.now()
  // The counter is authoritative; the stored maximum is a safety net for a
  // global lost by a hand-edited file.
  const no = Math.max(domain.global.get().nextNo, maxNumber(domain) + 1)
  // Empty notes are legal: the panel creates one and opens its editor. The
  // tool refuses empty input separately so the agent cannot litter the board.
  const note = {
    id: `note-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    no,
    title: typeof input.title === 'string' ? input.title.slice(0, TITLE_LIMIT) : '',
    body: input.body === undefined ? '' : noteBody(input.body),
    color: input.color === undefined ? 'yellow' : validateColor(input.color),
    x: coordinateOr(input.x, 120 + (no * 24) % 240),
    y: coordinateOr(input.y, 120 + (no * 40) % 400),
    w: sizeOr(input.w, DEFAULT_WIDTH, MIN_WIDTH, MAX_WIDTH),
    h: input.h === 0 ? 0 : sizeOr(input.h, 0, MIN_HEIGHT, MAX_HEIGHT),
    z: numberOr(input.z, no),
    createdAt: now,
    updatedAt: now,
  }
  await domain.table(TABLE).put(note.id, note)
  await domain.global.set({ nextNo: no + 1 })
  return note
}

/**
 * Apply a partial update to one note. The domain's `update` is one atomic
 * read-modify-write on its write chain, so two windows editing the same note
 * cannot lose an edit.
 * @param domain - the opened domain.
 * @param id - note key.
 * @param body - decoded JSON body with any of title/body/color/x/y/z.
 * @returns the stored note.
 */
function patchNote(domain, id, body) {
  const input = typeof body === 'object' && body !== null ? body : {}
  return domain.table(TABLE).update(id, (current) => {
    const next = { ...current, updatedAt: Date.now() }
    if (typeof input.title === 'string') next.title = input.title.slice(0, TITLE_LIMIT)
    if (typeof input.body === 'string') next.body = noteBody(input.body)
    if (input.color !== undefined) next.color = validateColor(input.color)
    if (input.x !== undefined) next.x = coordinateOr(input.x, next.x)
    if (input.y !== undefined) next.y = coordinateOr(input.y, next.y)
    if (input.w !== undefined) next.w = sizeOr(input.w, next.w, MIN_WIDTH, MAX_WIDTH)
    if (input.h !== undefined) next.h = input.h === 0 ? 0 : sizeOr(input.h, next.h, MIN_HEIGHT, MAX_HEIGHT)
    if (input.z !== undefined) next.z = numberOr(input.z, next.z)
    return next
  })
}