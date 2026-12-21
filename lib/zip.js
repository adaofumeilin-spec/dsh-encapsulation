/**
 * 零依赖 ZIP 读写 —— 只依赖 node:zlib。
 *
 * 为什么需要它：`lib/platform.js` 原本在 Linux 上把 zip 交给外部 `unzip`，
 * 但干净的 Ubuntu / Debian / Alpine 默认都没有 unzip，跨平台导入封包会直接崩。
 * 用 Node 自带能力解压就没有这个外部依赖了。
 *
 * 支持范围（足够覆盖封包场景）：
 * - 压缩方法 0（store）与 8（deflate），这是 zip 里 99% 的情形
 * - 中央目录遍历，不信 local header 里的同名信息之外的假设
 * - 路径穿越防护：拒绝绝对路径、`..`、盘符，落点必须仍在目标目录内
 *
 * **不支持** ZIP64（>4 GB 或 >65535 个条目）。封包是几百 KB 级，
 * 真遇到会抛明确错误，而不是悄悄解出半个包。
 *
 * @module dsh-encapsulation/zip
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, sep } from 'node:path'

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_EOCD = 0x06054b50

const METHOD_STORE = 0
const METHOD_DEFLATE = 8

/** CRC32 查表，懒初始化（只有 createZip 用到）。 */
let crcTable = null
function crc32(buf) {
  if (crcTable === null) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * 从尾部找 EOCD 记录。它固定 22 字节，后面可能跟着最长 65535 字节的注释，
 * 所以从末尾往前最多扫 65557 字节。
 */
function findEOCD(buf) {
  const minStart = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minStart; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i
  }
  return -1
}

/**
 * 把 zip 内的相对路径安全地拼到目标目录下。
 * 拒绝：绝对路径、路径穿越、Windows 盘符、NUL 字节。
 * @throws 路径非法时抛错，调用方据此拒绝整个包。
 */
function safeResolve(destDir, entryName) {
  if (entryName.includes('\0')) throw new Error(`zip 条目名含 NUL：${JSON.stringify(entryName)}`)
  const unified = entryName.replace(/\\/g, '/')
  if (/^[a-zA-Z]:/.test(unified) || unified.startsWith('/')) {
    throw new Error(`zip 条目是绝对路径，拒绝解压：${entryName}`)
  }
  const target = normalize(join(destDir, unified))
  const root = normalize(destDir).replace(/[/\\]+$/, '')
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`zip 条目越界，拒绝解压：${entryName}`)
  }
  return target
}

/** 从文件句柄读满 length 字节（handle.read 可能短读）。 */
async function readExact(handle, length, position) {
  const buf = Buffer.alloc(length)
  let done = 0
  while (done < length) {
    const { bytesRead } = await handle.read(buf, done, length - done, position + done)
    if (bytesRead <= 0) break
    done += bytesRead
  }
  if (done < length) throw new Error('不是有效的 zip：文件被截断')
  return buf
}

/**
 * 列出 zip 中央目录里的全部条目名（不读条目内容，内存只占中央目录大小）。
 *
 * 为什么需要它：`verifyPack()` 以前用外部 `tar -tf` 列 zip 条目——Windows 的 bsdtar 能列 zip，
 * 而 Linux 的 GNU tar 不支持 zip，于是 Linux 上校验主 Harness 备份会一律报「tar -tf 失败」。
 * 用 node 自己的中央目录解析后，校验不再依赖平台自带的 tar 是否支持 zip。
 *
 * @param zipPath - zip 文件路径。
 * @returns 条目名数组（目录条目保留尾部 `/`）。
 */
export async function listZipEntries(zipPath) {
  const handle = await open(zipPath, 'r')
  try {
    const info = await handle.stat()
    if (info.size < 22) throw new Error('不是有效的 zip：文件太小')
    const tailLen = Math.min(info.size, 65557)
    const tail = await readExact(handle, tailLen, info.size - tailLen)
    const eocd = findEOCD(tail)
    if (eocd < 0) throw new Error('不是有效的 zip：找不到中央目录结尾（EOCD）')

    const total = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    if (cdOffset === 0xffffffff || total === 0xffff) {
      throw new Error('该 zip 使用了 ZIP64 扩展，当前读取器不支持')
    }
    if (cdOffset + cdSize > info.size) throw new Error('不是有效的 zip：中央目录越界')

    const cd = await readExact(handle, cdSize, cdOffset)
    const names = []
    let p = 0
    for (let i = 0; i < total; i += 1) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CENTRAL) {
        throw new Error(`不是有效的 zip：第 ${i + 1} 个中央目录项损坏`)
      }
      const nameLen = cd.readUInt16LE(p + 28)
      const extraLen = cd.readUInt16LE(p + 30)
      const commentLen = cd.readUInt16LE(p + 32)
      if (p + 46 + nameLen > cd.length) throw new Error(`不是有效的 zip：第 ${i + 1} 个中央目录项名称越界`)
      names.push(cd.toString('utf8', p + 46, p + 46 + nameLen))
      p += 46 + nameLen + extraLen + commentLen
    }
    return names
  } finally {
    await handle.close()
  }
}

/**
 * 解压 zip 到目标目录。
 *
 * @param zipPath - zip 文件绝对路径。
 * @param destDir - 解压目标目录，不存在会被创建。
 * @returns 解出的条目数。
 */
export async function extractZip(zipPath, destDir) {
  const buf = await readFile(zipPath)
  const eocd = findEOCD(buf)
  if (eocd < 0) throw new Error('不是有效的 zip：找不到中央目录结尾（EOCD）')

  const total = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)

  if (cdOffset === 0xffffffff || total === 0xffff) {
    throw new Error('该 zip 使用了 ZIP64 扩展，当前解压器不支持')
  }
  if (cdOffset + cdSize > buf.length) throw new Error('不是有效的 zip：中央目录越界')

  await mkdir(destDir, { recursive: true })

  let p = cdOffset
  let written = 0

  for (let i = 0; i < total; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CENTRAL) {
      throw new Error(`不是有效的 zip：第 ${i + 1} 个中央目录项损坏`)
    }

    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new Error(`不是有效的 zip：条目「${name}」的本地头损坏`)
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > buf.length) throw new Error(`不是有效的 zip：条目「${name}」数据越界`)

    const raw = buf.subarray(dataStart, dataEnd)
    let data
    if (method === METHOD_STORE) {
      data = raw
    } else if (method === METHOD_DEFLATE) {
      data = inflateRawSync(raw)
    } else {
      throw new Error(`条目「${name}」使用了不支持的压缩方法 ${method}（只支持 store/deflate）`)
    }

    // 目录条目以 / 结尾，建目录即可。
    if (name.endsWith('/')) {
      await mkdir(safeResolve(destDir, name), { recursive: true })
    } else {
      const target = safeResolve(destDir, name)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data)
      written += 1
    }

    p += 46 + nameLen + extraLen + commentLen
  }

  return written
}

/**
 * 生成一个 zip，用于测试和小包。
 *
 * @param entries - `{ name, data }[]`，data 为 Buffer/string。
 * @param options.deflate - true 则用 deflate 压缩（默认 store，不压缩）。
 *   deflate 分支是为了覆盖真实场景：Windows/macOS 的 bsdtar 导出封包时用 deflate。
 * @returns zip 文件内容。
 */
export function createZip(entries, { deflate = false } = {}) {
  const locals = []
  const centrals = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8')
    const crc = crc32(data)
    const isDir = entry.name.endsWith('/')

    const useDeflate = deflate && !isDir && data.length > 0
    const body = useDeflate ? deflateRawSync(data) : isDir ? Buffer.alloc(0) : data
    const method = useDeflate ? METHOD_DEFLATE : METHOD_STORE

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(20, 4)                 // version needed
    local.writeUInt16LE(0x0800, 6)             // flags: UTF-8 名
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)                 // time
    local.writeUInt16LE(0, 12)                 // date
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)                 // extra len
    nameBuf.copy(local, 30)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(SIG_CENTRAL, 0)
    central.writeUInt16LE(20, 4)               // version made by
    central.writeUInt16LE(20, 6)               // version needed
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)               // extra
    central.writeUInt16LE(0, 32)               // comment
    central.writeUInt16LE(0, 34)               // disk
    central.writeUInt16LE(0, 36)               // internal attrs
    central.writeUInt32LE(isDir ? 0x10 : 0, 38) // external attrs
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)

    locals.push(local, body)
    centrals.push(central)
    offset += local.length + body.length
  }

  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(SIG_EOCD, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, cd, eocd])
}
