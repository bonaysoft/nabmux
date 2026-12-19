import { z } from 'zod'
import { privateTrackerFetch } from './network'
import { count, expires, name, type ShareDetails, summarize } from './share-details'

const origin = 'https://cloud.189.cn'
const id = z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()])
const success = z.object({
  res_code: z.literal(0),
  errorCode: z.undefined().optional(),
  success: z.literal(true).optional(),
  expireTime: z.number().refine((time) => time === 0 || time > Date.now()),
})
const metadata = success.extend({
  shareId: id,
  fileId: id,
  fileName: z.unknown().optional(),
  fileSize: z.unknown().optional(),
  isFolder: z.boolean(),
  shareMode: z.number().int(),
  reviewStatus: z.literal(1),
  needAccessCode: z.union([z.literal(0), z.literal(1)]),
  accessCode: z.string().optional(),
})
const PAGE = 100
const MAX_FOLDER_REQUESTS = 6
const entries = z.array(z.object({ id, size: z.unknown().optional() })).optional()
const directory = success.extend({
  fileListAO: z.object({ count: z.number().int().positive(), fileList: entries, folderList: entries }),
})

export async function tianyiListing(code: string, pwd: string, signal: AbortSignal): Promise<ShareDetails | false> {
  async function request(action: string, params: Record<string, string>) {
    const url = new URL(`/api/open/share/${action}.action`, origin)
    url.search = new URLSearchParams(params).toString()
    const response = await privateTrackerFetch(origin, url.href, {
      signal,
      credentials: 'omit',
      headers: { accept: 'application/json;charset=UTF-8', referer: `${origin}/t/${code}`, 'sign-type': '1' },
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return null
    }
    return response.json()
  }

  try {
    const info = metadata.parse(
      await request('getShareInfoByCodeV2', { shareCode: pwd ? `${code}（访问码：${pwd}）` : code }),
    )
    if (info.needAccessCode && (!pwd || info.accessCode !== pwd)) return false
    const list = async (fileId: string, isFolder: boolean) =>
      directory.parse(
        await request('listShareDir', {
          shareId: String(info.shareId),
          fileId,
          shareMode: String(info.shareMode),
          isFolder: String(isFolder),
          accessCode: pwd,
          pageNum: '1',
          pageSize: String(PAGE),
        }),
      )
    const { fileListAO, expireTime } = await list(String(info.fileId), info.isFolder)
    const { fileList = [], folderList = [] } = fileListAO
    if (!fileList.length && !folderList.length) return false
    const expiresAt = expires(info.expireTime || expireTime)
    const shareName = name(info.fileName)
    if (!info.isFolder) return { shareName, expiresAt, shareKind: 'file', files: 1, size: count(info.fileSize) }
    let budget = MAX_FOLDER_REQUESTS
    let complete = true
    const sizes: unknown[] = []
    const walk = async (ao: typeof fileListAO) => {
      const { fileList: files = [], folderList: folders = [] } = ao
      if (ao.count !== files.length + folders.length) complete = false
      for (const file of files) sizes.push(file.size)
      for (const folder of folders) {
        if (!complete) return
        if (budget-- <= 0) {
          complete = false
          return
        }
        try {
          await walk((await list(String(folder.id), true)).fileListAO)
        } catch {
          complete = false
        }
      }
    }
    await walk(fileListAO)
    const totals = complete
      ? summarize(
          sizes.map((size) => ({ folder: false, size })),
          sizes.length,
        )
      : {}
    return { shareName, expiresAt, shareKind: 'folder', size: totals.size, files: totals.files }
  } catch {
    return false
  }
}
