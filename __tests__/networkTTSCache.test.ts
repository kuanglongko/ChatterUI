import {
    cacheAudio,
    extensionFor,
    findCachedUri,
    getMemoryCached,
    hashKey,
    purgeOldCache,
} from '../lib/engine/tts/AudioCache'

type StoredFile = {
    uri: string
    name: string
    exists: boolean
    lastModified: number
    content?: Uint8Array
    delete: () => void
}

const mockFiles = new Map<string, StoredFile>()
const mockDirectory = { created: false }
let mockCacheTime = 1_000_000

jest.mock('expo-file-system', () => {
    const joinUri = (parts: unknown[]) =>
        parts
            .map((part) =>
                typeof part === 'string'
                    ? part
                    : part && typeof part === 'object' && 'uri' in part
                      ? String((part as { uri: string }).uri)
                      : ''
            )
            .join('/')
            .replace(/\/+/g, '/')
            .replace('file:/', 'file:///')
    class MockFile {
        uri: string
        name: string
        exists = true
        lastModified = mockCacheTime
        modificationTime = mockCacheTime
        content?: Uint8Array

        constructor(...parts: unknown[]) {
            this.uri = joinUri(parts)
            this.name = this.uri.slice(this.uri.lastIndexOf('/') + 1)
            mockFiles.set(this.uri, this)
        }

        write() {
            throw new Error('async write should not be used for playback files')
        }

        writeSync(data: Uint8Array) {
            this.content = data
            this.lastModified = mockCacheTime
        }

        delete() {
            mockFiles.delete(this.uri)
            this.exists = false
        }
    }
    class MockDirectory {
        uri: string
        constructor(...parts: unknown[]) {
            this.uri = joinUri(parts)
        }
        get exists() {
            return mockDirectory.created
        }
        create() {
            mockDirectory.created = true
        }
        list() {
            return [...mockFiles.values()].filter((file) => file.uri.startsWith(`${this.uri}/`))
        }
    }
    return {
        Paths: { cache: { uri: 'file:///cache' } },
        Directory: MockDirectory,
        File: MockFile,
    }
})

beforeEach(() => {
    mockFiles.clear()
    mockDirectory.created = false
    mockCacheTime = 1_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => mockCacheTime)
})

afterEach(() => {
    jest.restoreAllMocks()
})

test('file cache writes synchronously and is reused by key', () => {
    const data = new Uint8Array([1, 2, 3]).buffer
    const first = cacheAudio({ key: 'abc', data, contentType: 'audio/wav', mode: 'file' })
    expect(first.uri).toMatch(/abc\.wav$/)
    expect(findCachedUri('abc')).toBe(first.uri)
    expect(mockFiles.get(first.uri)?.content).toEqual(new Uint8Array([1, 2, 3]))

    const second = cacheAudio({ key: 'abc', data, contentType: 'audio/wav', mode: 'file' })
    expect(second.uri).toBe(first.uri)
    expect(mockFiles.size).toBe(1)
})

test('memory and none modes use temporary files and clean them up', () => {
    const data = new Uint8Array([4, 5]).buffer
    const none = cacheAudio({ key: 'tmp', data, contentType: 'audio/mpeg', mode: 'none' })
    expect(none.uri).toMatch(/tmp-tmp-\d+\.mp3$/)
    expect(mockFiles.has(none.uri)).toBe(true)
    none.dispose()
    expect(mockFiles.has(none.uri)).toBe(false)

    const memory = cacheAudio({ key: 'mem', data, contentType: 'audio/ogg', mode: 'memory' })
    expect(getMemoryCached('mem')?.data).toBe(data)
    expect(memory.uri).toMatch(/tmp-mem-\d+\.ogg$/)
    memory.dispose()
    expect(mockFiles.has(memory.uri)).toBe(false)
    expect(getMemoryCached('mem')?.data).toBe(data)
})

test('purge deletes expired persistent files and stale temporary files', () => {
    const data = new Uint8Array([6]).buffer
    mockCacheTime = 1_000_000
    const old = cacheAudio({ key: 'old', data, contentType: 'audio/wav', mode: 'file' })
    const staleTemp = cacheAudio({ key: 'temp', data, contentType: 'audio/wav', mode: 'none' })
    mockCacheTime = 1_000_000 + 8 * 24 * 60 * 60 * 1000
    const fresh = cacheAudio({ key: 'fresh', data, contentType: 'audio/wav', mode: 'file' })
    mockCacheTime += 2 * 60 * 60 * 1000
    purgeOldCache(7)
    expect(mockFiles.has(old.uri)).toBe(false)
    expect(mockFiles.has(fresh.uri)).toBe(true)
    expect(mockFiles.has(staleTemp.uri)).toBe(false)
})

test('cache helpers derive stable keys and extensions', () => {
    expect(hashKey('same')).toBe(hashKey('same'))
    expect(hashKey('same')).not.toBe(hashKey('other'))
    expect(extensionFor('audio/mpeg')).toBe('mp3')
    expect(extensionFor('audio/x-wav')).toBe('wav')
    expect(extensionFor('application/octet-stream')).toBe('bin')
})
