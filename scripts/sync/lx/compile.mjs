import crypto from 'node:crypto'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { lxQualities, renderTemplate } from '../../../shared/lx.ts'

export const QUALITY_MIN_KBPS = { '128k': 80, '320k': 180, flac: 400, flac24bit: 600 }
export const SUPPORTED_PLATFORMS = ['wy', 'tx', 'kw', 'kg']
const EVENTS = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' }
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
const MAX_BODY = 1024 * 1024

const track = (platform, extra) => ({
  source: platform,
  albumName: '',
  albumId: '0',
  types: [],
  _types: {},
  typeUrl: {},
  ...extra,
})

export const PROBES = {
  wy: {
    a: track('wy', {
      songmid: '186016',
      id: 186016,
      name: '晴天',
      singer: '周杰伦',
      albumName: '叶惠美',
      albumId: '',
      interval: '04:29',
      _interval: 269,
    }),
    b: track('wy', {
      songmid: '185809',
      id: 185809,
      name: '彩虹',
      singer: '周杰伦',
      albumName: '我很忙',
      albumId: '',
      interval: '04:23',
      _interval: 263,
    }),
  },
  tx: {
    a: track('tx', {
      songmid: '0039MnYb0qxYhV',
      id: '0039MnYb0qxYhV',
      strMediaMid: '0039MnYb0qxYhV',
      name: '晴天',
      singer: '周杰伦',
      albumName: '叶惠美',
      albumId: '',
      interval: '04:29',
      _interval: 269,
    }),
    b: track('tx', {
      songmid: '003aAYrm3GE0Ac',
      id: '003aAYrm3GE0Ac',
      strMediaMid: '003aAYrm3GE0Ac',
      name: '稻香',
      singer: '周杰伦',
      albumName: '魔杰座',
      albumId: '',
      interval: '03:43',
      _interval: 223,
    }),
  },
  kw: {
    a: track('kw', {
      songmid: '51685512',
      id: 51685512,
      name: '晴天',
      singer: '周杰伦',
      albumName: '叶惠美',
      albumId: '',
      interval: '04:29',
      _interval: 269,
    }),
    b: track('kw', {
      songmid: '184110',
      id: 184110,
      name: '孤勇者',
      singer: '陈奕迅',
      albumName: '英雄联盟双城之战',
      albumId: '',
      interval: '04:16',
      _interval: 256,
    }),
  },
  kg: {
    a: track('kg', {
      hash: 'b3a52a7a958bf0aed0ebfba2e9a818b7',
      songmid: '20505418',
      id: '20505418',
      name: '晴天',
      singer: '周杰伦',
      albumName: '叶惠美',
      albumId: '966846',
      interval: '04:29',
      _interval: 269,
      _types: {
        '128k': { hash: 'b3a52a7a958bf0aed0ebfba2e9a818b7' },
        '320k': { hash: '1b56126a8a03924f1dd066259c095cbc' },
        flac: { hash: '0a69169202de95aaf24a9944ccf0730d' },
      },
    }),
    b: track('kg', {
      hash: '8909e1809908cd8e3bf6cf85d98b93f0',
      songmid: '332453',
      id: '332453',
      name: '稻香',
      singer: '周杰伦',
      albumName: '魔杰座',
      albumId: '960399',
      interval: '03:43',
      _interval: 223,
      _types: {
        '128k': { hash: '8909e1809908cd8e3bf6cf85d98b93f0' },
        '320k': { hash: '21ac928e1d68ec3632ef2cae68718201' },
        flac: { hash: '36ab2c542af54578efd376a4e2c57c1f' },
      },
    }),
  },
}
export function parseMetadata(text) {
  const head = (text.match(/\/\*[\s\S]*?\*\//) || [''])[0]
  const pick = (key) => head.match(new RegExp('@' + key + '\\s+([^\\r\\n*]+)'))?.[1]?.trim() ?? ''
  return {
    name: pick('name'),
    description: pick('description'),
    version: pick('version'),
    author: pick('author'),
    homepage: pick('homepage'),
  }
}

function makeUtils() {
  return {
    crypto: {
      aesEncrypt(buffer, mode, key, iv) {
        let useMode = mode
        let useIv = iv
        if (/ecb/i.test(mode)) {
          useMode = 'aes-128-ecb'
          useIv = null
        }
        const cipher = crypto.createCipheriv(useMode, key, useIv)
        return Buffer.concat([cipher.update(buffer), cipher.final()])
      },
      rsaEncrypt(buffer, key) {
        const padded = Buffer.concat([Buffer.alloc(128 - buffer.length), buffer])
        return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, padded)
      },
      randomBytes(size) {
        return crypto.randomBytes(size)
      },
      md5(str) {
        return crypto.createHash('md5').update(str).digest('hex')
      },
    },
    buffer: {
      from(...args) {
        return Buffer.from(...args)
      },
      bufToString(buf, format) {
        return Buffer.from(buf, 'binary').toString(format)
      },
    },
    zlib: {
      inflate(buf) {
        return new Promise((resolve, reject) =>
          zlib.inflate(buf, (error, data) => (error ? reject(new Error(error.message)) : resolve(data))),
        )
      },
      deflate(data) {
        return new Promise((resolve, reject) =>
          zlib.deflate(data, (error, buf) => (error ? reject(new Error(error.message)) : resolve(buf))),
        )
      },
    },
  }
}

export function createSession(scriptText, { fetchImpl = fetch } = {}) {
  const requests = []
  const logs = []
  const state = { requestHandler: null, inited: null, initResolve: null }
  const initPromise = new Promise((resolve) => {
    state.initResolve = resolve
  })
  const log = (...args) => {
    if (logs.length < 200) logs.push(args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  }
  function request(url, options, callback) {
    options = options ?? {}
    const method = String(options.method ?? 'get').toUpperCase()
    const headers = { ...(options.headers ?? {}) }
    let body
    if (options.body !== undefined && options.body !== null) {
      body = typeof options.body === 'string' || Buffer.isBuffer(options.body) ? options.body : JSON.stringify(options.body)
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'
    } else if (options.form && typeof options.form === 'object') {
      body = new URLSearchParams(options.form).toString()
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type'))
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
    }
    const record = {
      url: String(url),
      method,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])),
      body: body === undefined ? undefined : String(body).slice(0, MAX_BODY),
      status: null,
      location: '',
      bodyJson: undefined,
      bodyText: '',
      error: null,
    }
    requests.push(record)
    const timeout = Math.min(Number(options.timeout) > 0 ? Number(options.timeout) : 30000, 12000)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeout)
    let settled = false
    const finish = (error, response, parsed) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) record.error = error.message || String(error)
      else {
        record.status = response.statusCode
        record.location = response.headers.location ?? ''
      }
      try {
        callback.call(null, error || null, response || null, parsed)
      } catch (callbackError) {
        log('callback error', callbackError.message)
      }
    }
    ;(async () => {
      try {
        const response = await fetchImpl(record.url, {
          method,
          headers,
          body,
          redirect: 'follow',
          signal: controller.signal,
        })
        const buffer = Buffer.from(await response.arrayBuffer())
        const raw = buffer.toString('utf8')
        let parsed = raw
        try {
          parsed = JSON.parse(raw)
        } catch {}
        const responseHeaders = {}
        response.headers.forEach((value, key) => {
          responseHeaders[key.toLowerCase()] = value
        })
        record.bodyText = raw.slice(0, MAX_BODY)
        record.bodyJson = parsed
        finish(
          null,
          { statusCode: response.status, statusMessage: response.statusText, headers: responseHeaders, bytes: buffer.length, raw, body: parsed },
          parsed,
        )
      } catch (error) {
        finish(new Error(error?.name === 'AbortError' ? 'request timeout' : error?.cause?.message || error?.message || String(error)), null, null)
      }
    })()
    return () => {
      try {
        controller.abort(new Error('aborted'))
      } catch {}
    }
  }
  const lx = {
    EVENT_NAMES: EVENTS,
    request,
    send(eventName, data) {
      if (eventName === EVENTS.inited) {
        state.inited = data
        state.initResolve?.()
        return Promise.resolve()
      }
      if (eventName === EVENTS.updateAlert) return Promise.resolve()
      return Promise.reject(new Error('unsupported event ' + eventName))
    },
    on(eventName, handler) {
      if (eventName === EVENTS.request) {
        state.requestHandler = handler
        return Promise.resolve()
      }
      return Promise.reject(new Error('unsupported event ' + eventName))
    },
    utils: makeUtils(),
    currentScriptInfo: Object.assign({ rawScript: scriptText }, parseMetadata(scriptText)),
    version: '2.0.0',
    env: 'desktop',
  }
  const sandbox = {
    lx,
    console: {
      log: (...args) => log('[log]', ...args),
      warn: (...args) => log('[warn]', ...args),
      error: (...args) => log('[err]', ...args),
      info: (...args) => log('[info]', ...args),
      debug: (...args) => log('[debug]', ...args),
      group: () => {},
      groupEnd: () => {},
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    structuredClone,
    AbortController,
    AbortSignal,
    crypto: globalThis.crypto,
    process: { env: {}, platform: 'win32', version: 'v22.0.0' },
  }
  sandbox.globalThis = sandbox
  const context = vm.createContext(sandbox)
  vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis; globalThis.document = { currentScript: null };', context)
  let loadError = null
  try {
    vm.runInContext(scriptText, context, { filename: 'lx-source.js', timeout: 20000 })
  } catch (error) {
    loadError = String(error)
  }
  return {
    logs,
    requests,
    state,
    loadError,
    meta: lx.currentScriptInfo,
    async init(timeoutMs = 4000) {
      if (loadError) return false
      await Promise.race([initPromise, new Promise((resolve) => setTimeout(resolve, timeoutMs))])
      return !!state.inited
    },
    async resolve(platform, quality, musicInfo, timeoutMs = 12000) {
      const marker = requests.length
      if (!state.requestHandler) return { error: 'no-request-handler', requests: [] }
      try {
        const result = Promise.resolve(
          state.requestHandler({ source: platform, action: 'musicUrl', info: { type: quality, musicInfo } }),
        )
        const url = await Promise.race([
          result,
          new Promise((_, reject) => setTimeout(() => reject(new Error('harness-timeout')), timeoutMs)),
        ])
        return { url: typeof url === 'string' ? url : String(url ?? ''), requests: requests.slice(marker) }
      } catch (error) {
        return { error: error?.message || String(error), requests: requests.slice(marker) }
      }
    },
  }
}

function flatten(value, prefix = '', out = {}) {
  if (value === null || value === undefined) return out
  if (Array.isArray(value)) {
    value.forEach((item, index) => flatten(item, prefix ? `${prefix}.${index}` : String(index), out))
    return out
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) flatten(item, prefix ? `${prefix}.${key}` : key, out)
    return out
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    out[prefix] = String(value)
  }
  return out
}

function leafValues(value, prefix = '', out = []) {
  if (value === null || value === undefined) return out
  if (Array.isArray(value)) {
    value.forEach((item, index) => leafValues(item, prefix ? `${prefix}.${index}` : String(index), out))
    return out
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) leafValues(item, prefix ? `${prefix}.${key}` : key, out)
    return out
  }
  if (typeof value === 'string' || typeof value === 'number') out.push({ path: prefix, value: String(value) })
  return out
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const PLACEHOLDER = /\{\{[^{}]+\}\}/

function buildReplacements(entries) {
  const seen = new Set()
  const items = []
  for (const entry of entries) {
    if (!entry.value || entry.value.length < 2 || seen.has(entry.value)) continue
    seen.add(entry.value)
    items.push(entry)
  }
  items.sort((a, b) => b.value.length - a.value.length)
  const map = new Map(items.map((item) => [item.value, item.placeholder]))
  const pattern = items.length ? new RegExp(items.map((item) => escapeRegExp(item.value)).join('|'), 'g') : null
  return { map, pattern }
}

function candidatesFor(value) {
  const out = [{ value, placeholder: '' }]
  const encoded = encodeURIComponent(value)
  if (encoded !== value) out.push({ value: encoded, placeholder: '' })
  const plus = encoded.replaceAll('%20', '+')
  if (plus !== encoded && plus !== value) out.push({ value: plus, placeholder: '' })
  return out
}

function inputEntries(probe, fields) {
  const entries = []
  const flat = flatten(probe)
  for (const field of fields) {
    const value = flat[field]
    if (value === undefined) continue
    for (const candidate of candidatesFor(String(value))) {
      entries.push({
        value: candidate.value,
        placeholder: `{{${field}${candidate.value === String(value) ? '' : '|url'}}}`,
      })
    }
  }
  return entries
}

function substitute(text, entries) {
  if (typeof text !== 'string' || !text) return text
  const { map, pattern } = buildReplacements(entries)
  if (!pattern) return text
  return text.replace(pattern, (match) => map.get(match) ?? match)
}

function responseEntries(requests, upto, exclude = '') {
  const entries = []
  for (let index = 0; index < upto; index++) {
    const response = requests[index]
    const body = response.bodyJson
    if (body !== undefined) {
      for (const leaf of leafValues(body)) {
        if (leaf.value.length < 4 || leaf.value.length > 512) continue
        if (/[\r\n\t]/.test(leaf.value)) continue
        if (exclude.includes(leaf.value)) continue
        for (const candidate of candidatesFor(leaf.value)) {
          if (exclude.includes(candidate.value)) continue
          entries.push({
            value: candidate.value,
            placeholder: `{{s${index}:${leaf.path}${candidate.value === leaf.value ? '' : '|url'}}}`,
          })
        }
      }
    }
    if (response.location && response.location.length >= 4 && response.location.length <= 512) {
      if (exclude.includes(response.location)) continue
      for (const candidate of candidatesFor(response.location)) {
        if (exclude.includes(candidate.value)) continue
        entries.push({
          value: candidate.value,
          placeholder: `{{s${index}:location${candidate.value === response.location ? '' : '|url'}}}`,
        })
      }
    }
  }
  return entries.filter((entry) => !PLACEHOLDER.test(entry.value))
}

function charsetOf(token) {
  if (/^[0-9a-f]+$/.test(token)) return 'h'
  if (/^[0-9A-F]+$/.test(token)) return 'H'
  if (/^[a-z0-9]+$/.test(token)) return 'l'
  if (/^[A-Z0-9]+$/.test(token)) return 'u'
  if (/^[a-zA-Z0-9]+$/.test(token)) return 'm'
  return null
}

function timestampPlaceholder(token) {
  if (!/^\d{10}$|^\d{13}$/.test(token)) return null
  const now = Date.now()
  if (token.length === 13) {
    const value = Number(token)
    return value > now - 2 * 86400000 && value < now + 2 * 86400000 ? '{{timestamp}}' : null
  }
  const value = Number(token)
  const seconds = Math.floor(now / 1000)
  return value > seconds - 2 * 86400 && value < seconds + 2 * 86400 ? '{{timestamp:s}}' : null
}

function normalizePair(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return null
  const encodedNames = new Set()
  const canonical = (value) =>
    value
      .replace(/\{\{([^{}|]+)\|url\}\}/g, (_match, name) => {
        encodedNames.add(name)
        return `{{${name}}}`
      })
      .replace(/\b\d{10,13}\b/g, (token) => timestampPlaceholder(token) ?? token)
  const left = canonical(a)
  const right = canonical(b)
  const finish = (value) => {
    let out = value
    for (const name of encodedNames) out = out.split(`{{${name}}}`).join(`{{${name}|url}}`)
    return out
  }
  if (left === right) return finish(left)
  const tokensA = left.match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g) ?? []
  const tokensB = right.match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g) ?? []
  if (tokensA.length !== tokensB.length) return null
  const out = []
  for (let i = 0; i < tokensA.length; i++) {
    const left = tokensA[i]
    const right = tokensB[i]
    if (left === right) {
      out.push(left)
      continue
    }
    if (!/^[A-Za-z0-9]+$/.test(left) || !/^[A-Za-z0-9]+$/.test(right)) return null
    if (left.length !== right.length) return null
    const charset = charsetOf(left)
    if (!charset) return null
    out.push(`{{random:${left.length}:${charset}}}`)
  }
  return finish(out.join(''))
}

function normalizeStep(a, b) {
  if (a.method !== b.method) return null
  const url = normalizePair(a.url, b.url)
  if (!url) return null
  const headerNamesA = Object.keys(a.headers).sort()
  const headerNamesB = Object.keys(b.headers).sort()
  if (headerNamesA.join('\n') !== headerNamesB.join('\n')) return null
  const headers = {}
  for (const name of headerNamesA) {
    const value = normalizePair(a.headers[name], b.headers[name])
    if (!value) return null
    if (value) headers[name] = value
  }
  const bodyA = a.body ?? undefined
  const bodyB = b.body ?? undefined
  if ((bodyA === undefined) !== (bodyB === undefined)) return null
  const body = bodyA === undefined ? undefined : normalizePair(bodyA, bodyB)
  if (bodyA !== undefined && !body) return null
  return { method: a.method, url, ...(Object.keys(headers).length ? { headers } : {}), ...(body ? { body } : {}) }
}

function findAudioSource(requests, url) {
  for (let index = requests.length - 1; index >= 0; index--) {
    const request = requests[index]
    const body = request.bodyJson
    if (body !== undefined) {
      for (const leaf of leafValues(body)) {
        if (leaf.value === url) return { index, path: leaf.path }
      }
    }
    if (request.location && request.location === url) return { index, path: 'location' }
  }
  return null
}

function templateFromUrl(urlA, urlB, requestsA, requestsB, upto, fields, probeA, probeB) {
  const responsesA = responseEntries(requestsA, upto, urlB)
  const responsesB = responseEntries(requestsB, upto, urlA)
  const inputsA = inputEntries(probeA, fields)
  const inputsB = inputEntries(probeB, fields)
  const left = substitute(substitute(urlA, responsesA), inputsA)
  const right = substitute(substitute(urlB, responsesB), inputsB)
  return normalizePair(left, right)
}

function remapSteps(steps, needed) {
  const order = [...needed].sort((a, b) => a - b)
  const indexMap = new Map(order.map((original, index) => [original, index]))
  const remap = (value) =>
    value.replace(/\{\{s(\d+):/g, (match, index) => {
      const mapped = indexMap.get(Number(index))
      return mapped === undefined ? match : `{{s${mapped}:`
    })
  const mapped = order.map((original) => {
    const step = steps[original]
    return {
      method: step.method,
      url: remap(step.url),
      ...(step.headers && Object.keys(step.headers).length
        ? { headers: Object.fromEntries(Object.entries(step.headers).map(([k, v]) => [k, remap(v)])) }
        : {}),
      ...(step.body ? { body: remap(step.body) } : {}),
    }
  })
  return { steps: mapped, remap }
}

function collectDependencies(step) {
  const dependencies = new Set()
  const scan = (value) => {
    if (typeof value !== 'string') return
    for (const match of value.matchAll(/\{\{s(\d+):/g)) dependencies.add(Number(match[1]))
  }
  scan(step.url)
  if (step.headers) for (const value of Object.values(step.headers)) scan(value)
  scan(step.body)
  return dependencies
}

function buildTemplates(platform, quality, probeA, probeB, runA, runB) {
  if (!runA.url || !runB.url) return null
  const fields = Object.keys(flatten(probeA))
  const sourceA = findAudioSource(runA.requests, runA.url)
  const sourceB = findAudioSource(runB.requests, runB.url)
  if (Boolean(sourceA) !== Boolean(sourceB)) return null
  let needed = []
  let audio = null
  if (sourceA) {
    if (sourceA.index !== sourceB.index) return null
    const last = Math.max(sourceA.index, 0)
    const stepCount = Math.min(runA.requests.length, runB.requests.length)
    const templates = []
    for (let index = 0; index <= last && index < stepCount; index++) {
      const stepA = runA.requests[index]
      const stepB = runB.requests[index]
      if (stepA.method !== stepB.method) return null
      const otherA = JSON.stringify([stepB.url, stepB.headers, stepB.body])
      const otherB = JSON.stringify([stepA.url, stepA.headers, stepA.body])
      const responsesA = responseEntries(runA.requests, index, otherA)
      const responsesB = responseEntries(runB.requests, index, otherB)
      const inputsA = inputEntries(probeA, fields)
      const inputsB = inputEntries(probeB, fields)
      const render = (step, responses, inputs) => ({
        method: step.method,
        url: substitute(substitute(step.url, responses), inputs),
        headers: Object.fromEntries(
          Object.entries(step.headers ?? {}).map(([key, value]) => [
            key,
            substitute(substitute(String(value), responses), inputs),
          ]),
        ),
        body: step.body === undefined ? undefined : substitute(substitute(step.body, responses), inputs),
      })
      const normalized = normalizeStep(render(stepA, responsesA, inputsA), render(stepB, responsesB, inputsB))
      if (!normalized) return null
      templates.push(normalized)
    }
    needed = new Set([sourceA.index])
    let changed = true
    while (changed) {
      changed = false
      for (const index of [...needed]) {
        for (const dependency of collectDependencies(templates[index])) {
          if (!needed.has(dependency)) {
            needed.add(dependency)
            changed = true
          }
        }
      }
    }
    const audioTemplate = templateFromUrl(
      runA.url,
      runB.url,
      runA.requests,
      runB.requests,
      last + 1,
      fields,
      probeA,
      probeB,
    )
    if (!audioTemplate) return null
    const remapped = remapSteps(templates, needed)
    audio = remapped.remap(audioTemplate)
    return { platform, quality, steps: remapped.steps, audio }
  }
  const audioTemplate = templateFromUrl(runA.url, runB.url, runA.requests, runB.requests, 0, fields, probeA, probeB)
  if (!audioTemplate) return null
  return { platform, quality, steps: [], audio: audioTemplate }
}

function detectAudio(prefix) {
  const magic = Buffer.from(prefix).toString('latin1')
  if (magic.startsWith('OggS')) return ['ogg', 'audio/ogg']
  if (magic.startsWith('fLaC')) return ['flac', 'audio/flac']
  if (magic.startsWith('RIFF') && magic.slice(8, 12) === 'WAVE') return ['wav', 'audio/wav']
  if (magic.slice(4, 8) === 'ftyp') return ['m4a', 'audio/mp4']
  if (magic.startsWith('ID3') || (prefix[0] === 0xff && (prefix[1] & 0xe6) === 0xe2)) return ['mp3', 'audio/mpeg']
  return null
}

function parseUrl(value) {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

export async function validateAudio(url, { quality, durationMs, headers = {}, fetchImpl = fetch }) {
  let current = parseUrl(url)
  if (!current) throw Error('invalid audio URL')
  const hosts = [current.hostname]
  for (let hop = 0; hop < 5; hop++) {
    if (!['https:', 'http:'].includes(current.protocol) || current.username || current.password)
      throw Error('invalid audio URL')
    const response = await fetchImpl(current.href, {
      headers: { Range: 'bytes=0-16383', 'User-Agent': USER_AGENT, ...headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    })
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined)
      current = new URL(location, current)
      hosts.push(current.hostname)
      continue
    }
    if (![200, 206].includes(response.status)) {
      await response.body?.cancel().catch(() => undefined)
      throw Error('audio HTTP ' + response.status)
    }
    const mime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
    const total = Number(
      response.status === 206
        ? response.headers.get('content-range')?.match(/^bytes \d+-\d+\/(\d+)$/)?.[1]
        : response.headers.get('content-length'),
    )
    const prefix = new Uint8Array(await response.arrayBuffer()).subarray(0, 16)
    if (!/^(audio\/|application\/(ogg|octet-stream)$)/.test(mime))
      throw Error('not audio: ' + mime)
    const format = detectAudio(prefix)
    if (!format) throw Error('unknown audio format')
    if (!Number.isSafeInteger(total) || total <= 0) throw Error('missing length')
    const seconds = durationMs && durationMs > 0 ? durationMs / 1000 : 0
    if (seconds > 0) {
      const kbps = (total * 8) / seconds / 1000
      const minimum = QUALITY_MIN_KBPS[quality] ?? QUALITY_MIN_KBPS['128k']
      if (kbps < minimum) throw Error(`bitrate too low: ${kbps.toFixed(1)}kbps < ${minimum}`)
    }
    if (seconds > 15 && total < 64 * 1024) throw Error('audio too short')
    return {
      finalUrl: current.href,
      extension: format[0],
      contentType: format[1],
      contentLength: total,
      hosts: [...new Set(hosts)].sort(),
    }
  }
  throw Error('too many redirects')
}

export function templateVariablesFromProbe(probe, quality) {
  const flat = flatten(probe)
  const vars = { ...flat, quality }
  return vars
}

export async function replayRule(rule, vars, { fetchImpl = fetch, audioHeaders = {} } = {}) {
  const steps = []
  for (const step of rule.steps) {
    const url = renderTemplate(step.url, vars, steps)
    if (!/^https?:\/\//.test(url)) throw Error('invalid step URL: ' + url)
    const headers = Object.fromEntries(
      Object.entries(step.headers ?? {}).map(([key, value]) => [key, renderTemplate(value, vars, steps)]),
    )
    const body = step.body === undefined ? undefined : renderTemplate(step.body, vars, steps)
    const response = await fetchImpl(url, {
      method: step.method,
      headers,
      body,
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    })
    const text = await response.text()
    let parsed = text
    try {
      parsed = JSON.parse(text)
    } catch {}
    if (response.status < 200 || response.status >= 400) throw Error(`step HTTP ${response.status}`)
    steps.push({
      body: parsed,
      text,
      status: response.status,
      location: response.headers.get('location') ?? '',
    })
  }
  const audioUrl = renderTemplate(rule.audio, vars, steps)
  if (!/^https?:\/\//.test(audioUrl)) throw Error('invalid audio template: ' + audioUrl)
  const audio = await validateAudio(audioUrl, {
    quality: rule.quality,
    durationMs: Number(vars._interval ?? 0) * 1000 || undefined,
    headers: audioHeaders,
    fetchImpl,
  })
  const hosts = [
    ...new Set([
      ...rule.steps.map((step) => parseUrl(step.url)?.hostname).filter(Boolean),
      ...audio.hosts,
    ]),
  ]
  return { url: audioUrl, audio, hosts }
}

export async function deriveRule({ scriptText, platform, quality, probes = PROBES[platform], fetchImpl = fetch, timeoutMs = 12000 }) {
  if (!probes) return { rejected: 'no-probe' }
  const run = async (musicInfo) => {
    const session = createSession(scriptText, { fetchImpl })
    if (!(await session.init(5000))) return { rejected: 'init-failed' }
    const result = await session.resolve(platform, quality, musicInfo, timeoutMs)
    if (result.error || !result.url) return { rejected: result.error || 'no-url' }
    return { url: result.url, requests: session.requests.slice() }
  }
  const runA = await run(probes.a)
  if (runA.rejected) return { rejected: 'probe-a: ' + runA.rejected }
  const runB = await run(probes.b)
  if (runB.rejected) return { rejected: 'probe-b: ' + runB.rejected }
  const rule = buildTemplates(platform, quality, probes.a, probes.b, runA, runB)
  if (!rule) return { rejected: 'not-declarative' }
  try {
    const verifyA = await replayRule(rule, templateVariablesFromProbe(probes.a, quality), { fetchImpl })
    const verifyB = await replayRule(rule, templateVariablesFromProbe(probes.b, quality), { fetchImpl })
    const hosts = [...new Set([...verifyA.hosts, ...verifyB.hosts])].sort()
    return { rule: { ...rule, audioHeaders: undefined }, hosts }
  } catch (error) {
    return { rejected: 'verify: ' + (error?.message || String(error)) }
  }
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let index = 0
  async function worker() {
    while (index < items.length) {
      const current = index++
      results[current] = await fn(items[current])
    }
  }
  const workers = []
  for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(worker())
  await Promise.all(workers)
  return results
}

export async function compileSource({ scriptText, id, meta, revision, fetchImpl = fetch, timeoutMs = 12000 }) {
  const session = createSession(scriptText, { fetchImpl })
  const inited = await session.init(5000)
  if (!inited) return { id, meta, rules: [], hosts: [], rejected: ['init-failed'] }
  const declared = session.state.inited?.sources ?? {}
  const tasks = []
  for (const platform of SUPPORTED_PLATFORMS) {
    const source = declared[platform]
    if (!source) continue
    const qualities = (source.qualitys ?? source.qualities ?? []).filter((quality) => lxQualities.includes(quality))
    for (const quality of qualities) tasks.push({ platform, quality })
  }
  const outcomes = await mapLimit(tasks, 4, async ({ platform, quality }) => ({
    platform,
    quality,
    ...(await deriveRule({ scriptText, platform, quality, fetchImpl, timeoutMs })),
  }))
  const rules = []
  const hosts = new Set()
  const rejected = []
  for (const outcome of outcomes) {
    if (outcome.rule) {
      rules.push(outcome.rule)
      for (const host of outcome.hosts) hosts.add(host)
    } else if (
      outcome.rejected &&
      !outcome.rejected.startsWith('probe-a:') &&
      !outcome.rejected.startsWith('probe-b:')
    ) {
      rejected.push(`${outcome.platform}/${outcome.quality}: ${outcome.rejected}`)
    }
  }
  const order = ['wy', 'tx', 'kw', 'kg', 'mg']
  rules.sort(
    (a, b) =>
      order.indexOf(a.platform) - order.indexOf(b.platform) ||
      lxQualities.indexOf(a.quality) - lxQualities.indexOf(b.quality),
  )
  return { id, meta, revision, rules, hosts: [...hosts].sort(), rejected }
}

