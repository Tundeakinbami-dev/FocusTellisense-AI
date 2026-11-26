from app.schemas.health import HealthReference

# Curated, non-diagnostic physiological reference knowledge base for RAG
# Grounded in public-health guidance from AHA, NHS, WHO, and SmartSpectra optical limitations.
_HEALTH_KNOWLEDGE_BASE: list[dict[str, object]] = [
    {
        "topic_id": "heart_rate_basics",
        "title": "Target & Resting Heart Rates",
        "keywords": {"heart", "pulse", "bpm", "rate", "cardio", "beats", "change", "exercise", "stress", "compare"},
        "summary": (
            "Heart rate (pulse) is the number of times your heart beats per minute (bpm) as it pumps "
            "oxygen-rich blood through your body. According to the American Heart Association (AHA) and NHS, "
            "a typical adult resting heart rate usually falls between 60 and 100 beats per minute (bpm). "
            "Lower resting rates can be common in well-conditioned individuals, while activity, caffeine, "
            "hydration, stress, fever, posture, sleep, and medications naturally shift heart rate throughout the day."
        ),
        "source_note": "American Heart Association (AHA) & NHS Guidance · Non-diagnostic",
    },
    {
        "topic_id": "breathing_rate_basics",
        "title": "Adult Respiratory Rate Reference",
        "keywords": {"breath", "breathing", "respiratory", "respiration", "br/min", "inhale", "exhale", "change"},
        "summary": (
            "Breathing rate (respiratory rate) is the number of breaths (inhalation and exhalation cycles) "
            "you take per minute (br/min). WHO and NHS clinical reference materials describe normal adult "
            "resting respiratory rates as typically 12 to 20 br/min. Anxiety, exertion, posture shifts, "
            "talking, or camera framing of the upper chest can cause temporary changes or optical tracking noise."
        ),
        "source_note": "World Health Organization (WHO) & NHS Reference · Non-diagnostic",
    },
    {
        "topic_id": "hrv_rmssd_basics",
        "title": "Heart Rate Variability (HRV · RMSSD) Explained",
        "keywords": {"hrv", "rmssd", "variability", "nervous", "parasympathetic", "recovery", "difference"},
        "summary": (
            "Heart Rate Variability (HRV) — here measured as RMSSD in milliseconds — captures beat-to-beat "
            "timing variation between consecutive heartbeats, unlike average heart rate (beats per minute). "
            "Higher short-term variability can reflect calmer autonomic recovery at rest, whereas sleep, "
            "posture, breathing depth, movement, or everyday stressors shift it dynamically. HRV alone never proves stress or illness."
        ),
        "source_note": "Cardiovascular Autonomic Physiology Reference · Non-diagnostic",
    },
    {
        "topic_id": "pulse_signal_quality_trends",
        "title": "Pulse Signal Quality & Physiological Trend Analysis",
        "keywords": {"signal", "pulse", "waveform", "stability", "consistency", "trend", "trends", "category", "analysis", "analytics"},
        "summary": (
            "Pulse Signal & Trend Analysis evaluates optical signal confidence, trace stability, intra-session "
            "measurement consistency, and session-to-session heart-rate or HRV direction from the existing "
            "camera pulse wave. These are derived technical quality and pattern indicators, not standalone medical measurements."
        ),
        "source_note": "FocusTellisense Signal Quality Methodology · Non-diagnostic",
    },
    {
        "topic_id": "camera_unsupported_metrics",
        "title": "What Smartphone Camera Sensing Cannot Measure",
        "keywords": {"eda", "electrodermal", "sweat", "conductance", "pressure", "bp", "temperature", "fever", "glucose", "sugar", "spo2", "oxygen", "saturation", "cannot", "measure", "unsupported"},
        "summary": (
            "An ordinary smartphone or webcam camera cannot measure electrodermal activity (EDA, which requires "
            "electrical skin conductance sensors), blood pressure, body temperature, blood glucose, or SpO2 "
            "(unless specialized validated hardware/SDK support exists). FocusTellisense treats unsupported or missing metrics as unavailable, never zero."
        ),
        "source_note": "FocusTellisense Camera-Only Scope & Sensor Boundaries",
    },
    {
        "topic_id": "optical_rppg_limitations",
        "title": "Optical Camera Sensing (rPPG) Limitations",
        "keywords": {"camera", "confidence", "quality", "stable", "lighting", "motion", "accuracy", "limit", "session"},
        "summary": (
            "SmartSpectra uses camera-based remote photoplethysmography (rPPG) to infer facial perfusion "
            "and chest-motion waveforms. Dim room lighting, head motion, speech, or brief 30–60s windows "
            "lower confidence scores. Optical estimates are informational wellness signals, not clinical ECG."
        ),
        "source_note": "SmartSpectra Optical Sensing Model Guidelines",
    },
    {
        "topic_id": "doctor_discussion_guide",
        "title": "Preparing Questions for a Healthcare Professional",
        "keywords": {"doctor", "clinician", "physician", "medical", "ask", "checkup", "concern", "symptom"},
        "summary": (
            "NHS and WHO patient guidance recommends sharing symptom context (dizziness, breathlessness, "
            "chest discomfort), sleep/medication changes, and repeated measurements across days rather than "
            "relying on a single brief wellness reading when consulting a clinician."
        ),
        "source_note": "NHS & WHO Patient Self-Care Literacy Guidance",
    },
]


def retrieve_health_references(
    query: str, measurement_types: list[str] | None = None, limit: int = 3
) -> list[HealthReference]:
    """Retrieves relevant curated health reference articles using keyword + metric-type scoring."""
    tokens = {tok.strip(".,?!:;()[]\"'").lower() for tok in query.split() if tok.strip()}
    if measurement_types:
        for mtype in measurement_types:
            tokens.update(mtype.lower().replace("_", " ").split())

    scored: list[tuple[int, dict[str, object]]] = []
    for entry in _HEALTH_KNOWLEDGE_BASE:
        keywords = entry["keywords"]
        assert isinstance(keywords, set)
        overlap = len(tokens & keywords)
        if entry["topic_id"] == "optical_rppg_limitations" and measurement_types:
            overlap += 1
        scored.append((overlap, entry))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    positive = [pair for pair in scored if pair[0] > 0]
    selected = [pair[1] for pair in positive[:limit]]

    return [
        HealthReference(
            topic_id=str(item["topic_id"]),
            title=str(item["title"]),
            summary=str(item["summary"]),
            source_note=str(item["source_note"]),
        )
        for item in selected
    ]
