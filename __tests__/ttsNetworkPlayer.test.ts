import * as Speech from 'expo-speech'

import { useAudioState } from '../lib/audio/state'
import { useNetworkTTSStore } from '../lib/tts/networkSettingsStore'
import {
    appendTTSText,
    finishTTSSource,
    replayTTS,
    startTTSSession,
    stopTTS,
} from '../lib/tts/player'
import { useTTSSettingsStore } from '../lib/tts/settingsStore'
import { useTTSState } from '../lib/tts/state'

const mockClient = {
    requiresVoice: false,
    speak: jest.fn(),
    stop: jest.fn(async () => {}),
    isSpeaking: jest.fn(async () => false),
}

jest.mock('expo-speech', () => ({
    speak: jest.fn(),
    stop: jest.fn(async () => {}),
    maxSpeechInputLength: 1000,
}))
jest.mock('i18next', () => ({ t: (key: string) => key }))
jest.mock('../lib/state/logger', () => ({
    Logger: { errorToast: jest.fn(), warnToast: jest.fn(), stackTrace: jest.fn() },
}))
jest.mock('../lib/storage/mmkv', () => ({
    createMMKVStorage: () => ({ getItem: () => null, setItem: jest.fn(), removeItem: jest.fn() }),
}))
jest.mock('../lib/engine/tts', () => ({ getTTSClient: () => mockClient }))

const tick = async () => {
    for (let index = 0; index < 15; index++) await Promise.resolve()
}

beforeEach(async () => {
    await stopTTS()
    jest.clearAllMocks()
    useAudioState.setState({ session: undefined, recording: false })
    useNetworkTTSStore.setState({ provider: 'network' })
    useTTSSettingsStore.setState({
        enabled: true,
        voice: undefined,
        rate: 1.25,
        globalPlayer: true,
        keepPlayerOpen: true,
    })
})

afterEach(async () => {
    await stopTTS()
    useNetworkTTSStore.setState({ provider: 'system' })
})

test('network playback starts without a system voice and uses the configured rate', async () => {
    const id = startTTSSession({ kind: 'manual' }, { automatic: false })!
    expect(id).toBeDefined()
    appendTTSText(id, 'Hello network TTS.')
    finishTTSSource(id)
    await tick()
    expect(Speech.speak).not.toHaveBeenCalled()
    expect(mockClient.speak).toHaveBeenCalledTimes(1)
    expect(mockClient.speak.mock.calls[0][0]).toBe('Hello network TTS.')
    expect(mockClient.speak.mock.calls[0][1]).toEqual({ rate: 1.25 })
    expect(useTTSState.getState().session?.status).toBe('speaking')
    mockClient.speak.mock.calls[0][2].onDone()
    await tick()
    expect(useTTSState.getState().session).toMatchObject({
        id,
        status: 'finished',
        spokenCharacters: 'Hello network TTS.'.length,
    })
})

test('replay reuses captured network chunks and stop clears the backend', async () => {
    const id = startTTSSession({ kind: 'manual' }, { automatic: false })!
    appendTTSText(id, 'First. Second.')
    finishTTSSource(id)
    await tick()
    mockClient.speak.mock.calls[0][2].onDone()
    await tick()
    expect(mockClient.speak).toHaveBeenCalledTimes(2)
    mockClient.speak.mock.calls[1][2].onDone()
    await tick()
    expect(useTTSState.getState().session?.status).toBe('finished')

    useTTSSettingsStore.setState({ rate: 2 })
    replayTTS()
    await tick()
    expect(mockClient.speak).toHaveBeenCalledTimes(3)
    expect(mockClient.speak.mock.calls[2][0]).toBe('First.')
    expect(mockClient.speak.mock.calls[2][1]).toEqual({ rate: 1.25 })

    await stopTTS()
    expect(mockClient.stop).toHaveBeenCalled()
    expect(Speech.stop).toHaveBeenCalled()
    expect(useTTSState.getState().session).toBeUndefined()
})

test('network failure surfaces a failed session', async () => {
    const id = startTTSSession({ kind: 'manual' }, { automatic: false })!
    appendTTSText(id, 'Will fail.')
    finishTTSSource(id)
    await tick()
    mockClient.speak.mock.calls[0][2].onStopped()
    await tick()
    expect(useTTSState.getState().session).toMatchObject({ id, status: 'failed' })
})
