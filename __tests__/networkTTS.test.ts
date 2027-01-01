import { fetch as expoFetch } from 'expo/fetch'

import {
    cacheAudio,
    findCachedUri,
    getMemoryCached,
    purgeOldCache,
} from '../lib/engine/tts/AudioCache'
import { AudioPlayer } from '../lib/engine/tts/AudioPlayer'
import { buildAudioRequest, fetchAudio } from '../lib/engine/tts/fetchAudio'
import { NetworkTTSClient } from '../lib/engine/tts/NetworkTTSClient'
import { defaultNetworkTTSConfig, parseNetworkTTSConfig } from '../lib/engine/tts/NetworkTTSConfig'
import { resolveSpeed, substituteTemplate } from '../lib/engine/tts/resolveTemplate'

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }))
jest.mock('../lib/engine/tts/AudioPlayer', () => ({
    AudioPlayer: jest.fn().mockImplementation(() => ({
        play: jest.fn(async () => {}),
        stop: jest.fn(async () => {}),
    })),
}))
jest.mock('../lib/engine/tts/AudioCache', () => ({
    hashKey: jest.fn((value: string) => `key:${value}`),
    cacheAudio: jest.fn(({ key }: { key: string }) => ({
        uri: `file:///${key}.wav`,
        dispose: jest.fn(),
    })),
    findCachedUri: jest.fn(() => null),
    getMemoryCached: jest.fn(() => null),
    purgeOldCache: jest.fn(),
}))
jest.mock('i18next', () => ({ t: (key: string) => key }))
jest.mock('../lib/state/logger', () => ({
    Logger: { errorToast: jest.fn(), error: jest.fn(), stackTrace: jest.fn() },
}))

const response = (body: number[], status = 200, contentType = 'audio/wav') =>
    ({
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (name: string) => (name === 'content-type' ? contentType : null) },
        arrayBuffer: async () => new Uint8Array(body).buffer,
        text: async () => '',
    }) as unknown as Awaited<ReturnType<typeof expoFetch>>

const flush = async () => {
    for (let index = 0; index < 12; index++) await Promise.resolve()
}

beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(findCachedUri).mockReturnValue(null)
    jest.mocked(getMemoryCached).mockReturnValue(null)
})

test('custom speed unit maps 1x to the configured unit and keeps high multipliers', () => {
    expect(resolveSpeed(1, 1, 'custom', 10)).toBe('10')
    expect(resolveSpeed(1.5, 1, 'custom', 10)).toBe('15')
    expect(resolveSpeed(2, 1, 'custom', 10)).toBe('20')
    expect(resolveSpeed(1.2, 1, 'raw')).toBe('1.2')
    expect(resolveSpeed(1.2, 1, 'percent')).toBe('120%')
})

test('URL preview stays readable while real requests encode placeholders', () => {
    const config = parseNetworkTTSConfig({
        urlTemplate: 'https://tts.example/speak?text={{text}}&speed={{speed}}',
        params: ['voice=alloy'],
        speedFormat: 'custom',
        customSpeedValue: 10,
    })
    const real = buildAudioRequest(config, 'hello world', 1.5)
    expect(real.url).toBe('https://tts.example/speak?text=hello%20world&speed=15&voice=alloy')
    const readable = buildAudioRequest(config, 'hello world', 1.5, { encodeUrl: false })
    expect(readable.url).toBe('https://tts.example/speak?text=hello world&speed=15&voice=alloy')
})

test('POST JSON keeps text unencoded in the body and rejects missing placeholders', () => {
    const config = parseNetworkTTSConfig({
        urlTemplate: 'https://tts.example/synthesize',
        method: 'POST',
        paramLocation: 'json',
        params: ['text={{text}}', 'voice=alloy'],
        headers: ['Authorization: Bearer secret'],
    })
    const request = buildAudioRequest(config, '你好 world', 1)
    expect(request.method).toBe('POST')
    expect(request.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(request.body!)).toEqual({ text: '你好 world', voice: 'alloy' })

    const invalid = parseNetworkTTSConfig({ urlTemplate: 'https://tts.example/speak' })
    expect(() => buildAudioRequest(invalid, 'hi')).toThrow('{{text}}')
})

test('POST form and query locations send params in the selected place', () => {
    const formConfig = parseNetworkTTSConfig({
        urlTemplate: 'https://tts.example/synthesize',
        method: 'POST',
        paramLocation: 'form',
        params: ['text={{text}}', 'voice=alloy'],
    })
    const form = buildAudioRequest(formConfig, 'hello world', 1)
    expect(form.url).toBe('https://tts.example/synthesize')
    expect(form.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(form.body).toBe('text=hello+world&voice=alloy')

    const queryConfig = parseNetworkTTSConfig({
        urlTemplate: 'https://tts.example/synthesize',
        method: 'POST',
        paramLocation: 'query',
        params: ['text={{text}}', 'voice=alloy'],
    })
    const query = buildAudioRequest(queryConfig, 'hello world', 1)
    expect(query.url).toBe('https://tts.example/synthesize?text=hello+world&voice=alloy')
    expect(query.body).toBeUndefined()
})

test('url response mode downloads the JSON-referenced audio', async () => {
    const jsonResponse = {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'content-type' ? 'application/json' : null) },
        arrayBuffer: async () =>
            new TextEncoder().encode(JSON.stringify({ url: '/audio/voice.wav' })).buffer,
        text: async () => '',
    } as unknown as Awaited<ReturnType<typeof expoFetch>>
    jest.mocked(expoFetch)
        .mockResolvedValueOnce(jsonResponse)
        .mockResolvedValueOnce(response([7, 8]))
    const config = parseNetworkTTSConfig({
        urlTemplate: 'https://tts.example/synthesize?text={{text}}',
        method: 'GET',
        responseMode: 'url',
        urlField: 'url',
        audioContentType: 'audio/wav',
        cacheMode: 'none',
    })
    const result = await fetchAudio(buildAudioRequest(config, 'hello', 1), config)
    expect(expoFetch).toHaveBeenNthCalledWith(
        1,
        'https://tts.example/synthesize?text=hello',
        expect.objectContaining({ method: 'GET' })
    )
    expect(expoFetch).toHaveBeenNthCalledWith(
        2,
        'https://tts.example/audio/voice.wav',
        expect.objectContaining({ headers: expect.objectContaining({ Accept: 'audio/wav' }) })
    )
    expect(result.sourceUrl).toBe('https://tts.example/audio/voice.wav')
    expect(Array.from(new Uint8Array(result.data))).toEqual([7, 8])
})

test('unknown template variables fail as configuration errors', () => {
    expect(() =>
        substituteTemplate(
            'https://tts.example/{{missing}}',
            { text: 'x', speed: '1', params: {} },
            true
        )
    ).toThrow('{{missing}}')
})

test('invalid persisted config falls back to safe defaults', () => {
    expect(parseNetworkTTSConfig({ timeoutMs: 1 })).toEqual(defaultNetworkTTSConfig)
    expect(parseNetworkTTSConfig(undefined)).toEqual(defaultNetworkTTSConfig)
})

test('fetchAudio normalizes HTTP failures and returns binary audio', async () => {
    jest.mocked(expoFetch).mockResolvedValueOnce(response([1, 2, 3]))
    const config = parseNetworkTTSConfig({ cacheMode: 'none' })
    const request = buildAudioRequest(config, 'hello', 1)
    const result = await fetchAudio(request, config)
    expect(Array.from(new Uint8Array(result.data))).toEqual([1, 2, 3])
    expect(result.contentType).toBe('audio/wav')

    jest.mocked(expoFetch).mockResolvedValueOnce(response([], 500, 'text/plain'))
    await expect(fetchAudio(request, config)).rejects.toMatchObject({ code: 'HTTP_STATUS' })
})

test('network client plays audio, reuses file cache and reports completion', async () => {
    const config = parseNetworkTTSConfig({ cacheMode: 'file', maxCharsPerRequest: 500 })
    jest.mocked(expoFetch).mockResolvedValue(response([1, 2]))
    const client = new NetworkTTSClient(config)
    const onDone = jest.fn()
    const onStopped = jest.fn()
    client.speak('Hello.', { rate: 1.5 }, { onDone, onStopped })
    await flush()
    expect(expoFetch).toHaveBeenCalledTimes(1)
    const fetchInit = jest.mocked(expoFetch).mock.calls[0][1] as RequestInit
    expect(fetchInit.method).toBe('GET')
    expect(String(jest.mocked(expoFetch).mock.calls[0][0])).toContain('speed=1.5')
    expect(cacheAudio).toHaveBeenCalled()
    const player = jest.mocked(AudioPlayer).mock.results[0].value
    expect(player.play).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onStopped).not.toHaveBeenCalled()

    jest.mocked(findCachedUri).mockReturnValue('file:///cached.wav')
    jest.mocked(expoFetch).mockClear()
    client.speak('Cached.', { rate: 1 }, { onDone })
    await flush()
    expect(expoFetch).not.toHaveBeenCalled()
    expect(player.play).toHaveBeenCalledWith('file:///cached.wav')
    expect(purgeOldCache).toHaveBeenCalled()
})

test('POST TTS requests use distinct cache keys for different text bodies', async () => {
    const config = parseNetworkTTSConfig({
        urlTemplate: 'https://tts.example/synthesize',
        method: 'POST',
        paramLocation: 'json',
        params: ['text={{text}}', 'voice=alloy'],
    })
    jest.mocked(expoFetch).mockResolvedValue(response([1, 2]))
    const client = new NetworkTTSClient(config)
    client.speak('First body', { rate: 1 })
    await flush()
    client.speak('Second body', { rate: 1 })
    await flush()
    const calls = jest.mocked(cacheAudio).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0][0].key).not.toBe(calls[1][0].key)
    expect(calls[0][0].key).toContain('First body')
    expect(calls[1][0].key).toContain('Second body')
})

test('network client stop cancels queued speech and aborts the active request', async () => {
    const config = parseNetworkTTSConfig({ cacheMode: 'none' })
    jest.mocked(expoFetch).mockImplementation(
        (_url, init) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
            }) as ReturnType<typeof expoFetch>
    )
    const client = new NetworkTTSClient(config)
    const onDone = jest.fn()
    const onStopped = jest.fn()
    client.speak('Slow request.', { rate: 1 }, { onDone, onStopped })
    await flush()
    await client.stop()
    await flush()
    expect(onDone).not.toHaveBeenCalled()
    expect(onStopped).not.toHaveBeenCalled()
    expect(await client.isSpeaking()).toBe(false)
})
