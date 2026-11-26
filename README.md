# FocusTellisense AI

**Stay aware. Stay in control.**

FocusTellisense AI is a camera-only desktop physiological monitoring and AI-assisted wellbeing platform. Every physiological measurement and derived analytical indicator is obtained strictly from the smartphone/webcam SmartSpectra optical pipeline alone—with **zero** external sensors, wearables, ECG leads, finger clips, or skin-contact electrodes.

## Four Camera-Based Monitoring Categories

### Category 1: Cardiovascular Monitoring (Direct Camera rPPG)

- **Metric**: Heart rate / pulse rate in `bpm` (`Metrics.cardio.pulseRate`).
- **Displays**: Live current reading, `HH:MM:SS` capture timestamp, intra-session real-time trend graph, signal confidence percentage, and SmartSpectra stability indicator.
- **Acquisition**: Obtained directly from SmartSpectra optical rPPG (`cardioMetrics`: `PULSE_RATE`, `ARTERIAL_PRESSURE_TRACE`, `HRV`).

### Category 2: Respiratory Monitoring (Direct Camera Signal)

- **Metric**: Breathing rate in `br/min` (`Metrics.breathing.rate`).
- **Displays**: Live current reading, `HH:MM:SS` capture timestamp, intra-session real-time trend graph, signal confidence percentage, and stability indicator.
- **Acquisition**: Obtained directly from SmartSpectra chest/facial respiratory motion analysis (`breathingMetrics`).

### Category 3: Heart Rate Variability · HRV Monitoring (Camera-Derived RMSSD)

- **Metric**: Root Mean Square of Successive Differences (`RMSSD`) in milliseconds (`ms`).
- **How HRV Is Obtained & Validated**:
  1. **SmartSpectra Native HRV (`smartspectra_native`)**: Used with highest priority whenever `@smartspectra/node-sdk`'s native `HrvStatsCalculator` emits a `valid` sample (`confidence >= 50%` over its `60.0s` peak window; MonitoringContext waits up to `75s` max wall-clock time alongside `400ms` end-of-session `accumulatedMetrics` flush so native HRV can finalize alongside camera warmup).
  2. **Camera Pulse-Wave IBI Fallback (`pulse_wave_ibi`)**: When SmartSpectra's `arterialPressureTrace` pulse wave is flowing at `>= 19.5 Hz` (`confidence >= 40%`), FocusTellisense extracts beat-to-beat systolic peak timings via moving-average detrending, 3-tap smoothing, and 3-point parabolic sub-millisecond peak interpolation in `pulseAnalysis.ts`.
  3. **Strict Artifact & Quality Rejection**: Intervals outside `[300 ms, 1500 ms]` (`40–200 bpm`), jumps exceeding `25%` of median NN interval, gaps `> 120 ms`, low-cadence (`< 19.5 Hz`) or flat waveforms, and traces deviating by `> 10 bpm` from SmartSpectra's own `pulseRate` are rejected. At least `15s` / `10` clean interval pairs are required for a preliminary `calibrating` reading, and `>= 25s` / `18` pairs / `>= 65%` interval retention / `>= 50%` confidence are required for `valid`.
  4. **Never Computed From Average BPM**: HRV is never approximated from average heart rate, and remains explicitly **Unavailable** (never `0` or fabricated) when clean beat-to-beat intervals are insufficient.

### Category 4: Pulse Signal & Physiological Trend Analysis (Derived Analytics)

Instead of electrodermal activity (EDA), Category 4 analyzes the quality and temporal patterns of the existing camera pulse signal. These are **technical signal analytics and trend indicators—not standalone clinical measurements or diagnoses**:

- **Pulse Signal Quality (`%`)**: Mean optical confidence across captured `arterialPressureTrace` samples (or active metric confidences).
- **Signal Stability (`%`)**: Continuity and stable-sample ratio accounting for optical trace interruptions/gaps.
- **Measurement Consistency (`%`)**: Intra-session dispersion score (coefficient-of-variation normalized) across recent heart-rate samples.
- **Heart Rate & HRV Trends**: Intra-session direction (`rising`, `steady`, `easing`, `insufficient`, or `unavailable`) plus optional cross-session baseline comparison **only when opt-in Measurement History consent is enabled**.

## Camera-Unsupported & Excluded Measurements

FocusTellisense AI enforces strict scientific accuracy over metric count:

- **No EDA (Electrodermal Activity)**: A standard optical camera cannot measure electrical skin conductance; EDA is explicitly excluded.
- **No Blood Pressure, Body Temperature, Blood Glucose, or SpO2**: Smartphone/webcam video alone does not provide validated support for these modalities here. They are neither requested nor estimated/fabricated by UI code or AI prompts.
- **Unavailable ≠ Zero**: Any missing or unverified camera metric is tracked and passed to AI context explicitly as `unavailable`, never as `0`.

## Gemini Health Assistant & Safety Guardrails

Supported by the FastAPI backend (`focustellisense-health-api/`), Health AI integrates Gemini (with curated RAG fallback covering AHA, WHO, NHS, and SmartSpectra documentation):

- **Structured 4-Category Context**: Receives consented valid/calibrating readings, capture timestamps, derivation method (`smartspectra_native` vs `pulse_wave_ibi`), Category 4 `signal_analytics`, explicit unavailable flags, and consented multi-session historical averages.
- **What Health AI Can Explain**: Individual readings, HRV/RMSSD physiology, interactions across heart rate, breathing rate, and HRV, signal-quality limits, historical baseline shifts (when history consent is on), and why unsupported camera metrics are unavailable.
- **Safety Boundaries**: Health AI must never diagnose conditions, prescribe treatments, claim HRV independently proves stress or illness, interpret low-confidence (`calibrating` / `insufficient`) readings as reliable, treat general resting reference ranges (`60–100 bpm`, `12–20 br/min`) as definitive personal health thresholds, or claim camera sensing replaces clinical equipment. Mentions of urgent symptoms (chest pain, difficulty breathing, fainting, neurological red flags) trigger immediate emergency care guidance.

## Core Desktop Features

- **FocusSense**: Focus session timer with live pulse, breathing, and HRV status awareness.
- **Sentinel Safety**: Personal check-ins and manual emergency action workflow (separate from physiological sensing).
- **Privacy Centre & Opt-In History**: Separate default-`false` toggles for persistent measurement history, external Health AI data sharing, and automatic post-session explanations; development simulation data is strictly tagged `development_simulation` and excluded from live history and AI session explanations.
- **Daily Wellbeing Reminders**: Electron main-process local scheduler (default `13:00`) that never auto-activates the camera.

## Technology Stack

- Electron 44 (TypeScript + Vite 8)
- React 19 & TypeScript 5.9
- Presage SmartSpectra Node SDK (`@smartspectra/node-sdk` `v3.5.0-rc.5`)
- Python 3.12+ / FastAPI / Pydantic / SQLAlchemy (`focustellisense-health-api/`)

## Getting Started

### System Requirements

- **Node.js**: `>= 20.12.0` (Node 22/24 recommended for `--experimental-strip-types` test runner)
- **npm**: `>= 10.0.0`
- **Python**: `3.12+` with `focustellisense-health-api/requirements.txt`

### Running & Testing

```bash
# Install desktop dependencies & run verification
npm install
npm run lint
npm run typecheck
npm test
npm run build

# Run Python Health AI backend tests
cd focustellisense-health-api
PYTHONPATH=. pytest -v
```

### Environment Configuration

Copy `.env.example` to `.env` in root (`SMARTSPECTRA_API_KEY=...`) and in `focustellisense-health-api/` (`GEMINI_API_KEY=...`). API keys stay isolated from renderer code.

## Privacy & Medical-Safety Limitations

- Camera access starts only on explicit user action, prevents duplicate sensor sessions, and stops hardware media tracks plus SDK instances immediately when ended or unmounted.
- FocusTellisense AI is an informational wellbeing and optical signal awareness platform, **not** a medical device or clinical diagnostic instrument.
