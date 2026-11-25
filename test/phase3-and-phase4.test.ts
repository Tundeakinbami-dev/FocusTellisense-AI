import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  explainCompletedSession,
  normalizeBackendUrl,
  saveAuthorizedSession
} from '../src/renderer/src/services/healthApi.ts'
import { DEFAULT_CONSENT_PREFERENCES } from '../src/renderer/src/types/settings.ts'
import { buildSessionSummary } from '../src/renderer/src/services/sessionManager.ts'

describe('Phase 4: Health AI Client Security & Consent Gates', () => {
  it('defaults all consent preferences to false', () => {
    assert.equal(DEFAULT_CONSENT_PREFERENCES.aiSharingConsented, false)
    assert.equal(DEFAULT_CONSENT_PREFERENCES.autoExplainEnabled, false)
    assert.equal(DEFAULT_CONSENT_PREFERENCES.historyEnabled, false)
  })

  it('allows HTTPS and loopback URLs while rejecting insecure non-local URLs', () => {
    assert.equal(
      normalizeBackendUrl('https://api.focustellisense.ai/v1'),
      'https://api.focustellisense.ai'
    )
    assert.equal(normalizeBackendUrl('http://127.0.0.1:8000/'), 'http://127.0.0.1:8000')
    assert.equal(normalizeBackendUrl('http://localhost:8000'), 'http://localhost:8000')
    assert.equal(normalizeBackendUrl('http://remote-server.example.com'), 'http://127.0.0.1:8000')
    assert.equal(normalizeBackendUrl('javascript:alert(1)'), 'http://127.0.0.1:8000')
  })

  it('blocks session explanation without AI consent or without valid live data', async () => {
    const startMs = Date.UTC(2026, 10, 25, 9, 0, 0)
    const validSummary = buildSessionSummary({
      sessionId: 'sess-ok',
      startedAtMs: startMs,
      endedAtMs: startMs + 45_000,
      readings: {
        breathingRate: { value: 14.2, confidence: 88, stable: true },
        pulseRate: { value: 72.0, confidence: 90, stable: true },
        hrv: { value: 44.0, confidence: 85, stable: true }
      },
      source: 'smartspectra_live'
    })

    await assert.rejects(
      () =>
        explainCompletedSession({
          baseUrl: 'http://127.0.0.1:8000',
          aiSharingConsented: false,
          sessionSummary: validSummary
        }),
      /AI data-sharing consent is disabled/
    )

    const simSummary = buildSessionSummary({
      sessionId: 'sess-sim',
      startedAtMs: startMs,
      endedAtMs: startMs + 45_000,
      readings: {
        breathingRate: { value: 14.2, confidence: 95, stable: true },
        pulseRate: { value: 72.0, confidence: 95, stable: true },
        hrv: { value: 44.0, confidence: 92, stable: true }
      },
      source: 'development_simulation'
    })

    await assert.rejects(
      () =>
        explainCompletedSession({
          baseUrl: 'http://127.0.0.1:8000',
          aiSharingConsented: true,
          sessionSummary: simSummary
        }),
      /insufficient or simulated data/
    )

    await assert.rejects(
      () =>
        saveAuthorizedSession({
          baseUrl: 'http://127.0.0.1:8000',
          historyEnabled: false,
          sessionSummary: validSummary
        }),
      /Measurement history is opt-in and currently disabled/
    )
  })
})
