import re
from fastapi import Header, HTTPException, status
from app.core.config import get_settings

MEDICAL_DISCLAIMER = (
    "Informational guidance only — FocusTellisense AI is not a medical device and does not "
    "provide medical diagnoses, prescriptions, or emergency safety determinations. Please consult "
    "a qualified healthcare professional for medical advice or urgent concerns."
)

LOCALIZED_DISCLAIMERS: dict[str, str] = {
    "english": MEDICAL_DISCLAIMER,
    "pidgin": (
        "Dis information na only for awareness — FocusTellisense AI no be hospital machine and e no fit "
        "diagnose sickness, prescribe medicine, or talk say emergency no dey. Abeg see qualified doctor "
        "or call emergency help if you no well."
    ),
    "yoruba": (
        "Alaye yii wa fun imo nikan — FocusTellisense AI kii se ero iwosan, ko le se ayẹwo aisan tabi "
        "pase oogun. Jọwọ ba dokita to peye sọrọ tabi pe iranlowo pajawiri ti ara rẹ ko ba ya."
    ),
    "hausa": (
        "Wannan bayani don wayar da kai ne kawai — FocusTellisense AI ba na'urar binciken asibiti ba ce, "
        "ba ta ba da magani ko tantance lafiya gaba daya. Don Allah a tuntubi kwararren likita ko a kira "
        "agajin gaggawa idan ana jin rashin lafiya."
    ),
    "igbo": (
        "Ozi a bu naani maka mmuta — FocusTellisense AI abughi ngwa ahụike, o naghi achoputa oria ma o bu "
        "enye ogwu. Biko gaa hu dokita tozuru oke ma o bu kpoo enyemaka mberede ma o buru na ahu adighi gi mma."
    ),
    "french": (
        "Information uniquement à titre indicatif — FocusTellisense AI n'est pas un dispositif médical "
        "et ne pose aucun diagnostic, ne prescrit aucun traitement et ne garantit pas votre sécurité médicale. "
        "Consultez un professionnel de santé qualifié pour tout avis médical."
    ),
}

URGENT_EMERGENCY_GUIDANCE = (
    "Potential urgent symptoms mentioned. FocusTellisense AI cannot assess medical emergencies "
    "and optical camera readings never establish medical safety. If you or someone nearby is "
    "experiencing chest pain, trouble breathing, fainting, sudden weakness, or another emergency, "
    "call your local emergency services immediately (e.g., 911, 999, or 112) or use Sentinel Safety's "
    "manual emergency workflow."
)

_DISALLOWED_OUTPUT_PATTERNS = [
    re.compile(r"\byou (?:have|definitely have|are diagnosed with)\b", re.IGNORECASE),
    re.compile(r"\bdiagnosis:\b", re.IGNORECASE),
    re.compile(r"\bprescribe\b|\btake \d+\s?mg\b", re.IGNORECASE),
    re.compile(r"\byou are medically safe\b|\bno medical emergency exists\b", re.IGNORECASE),
    re.compile(r"\bhrv\s+(?:alone\s+)?(?:proves|confirms|diagnoses)\s+(?:stress|illness|disease)\b", re.IGNORECASE),
    re.compile(r"\breplaces?\s+(?:clinical|medical)\s+(?:equipment|monitoring|ecg|devices?)\b", re.IGNORECASE),
]

_URGENT_SYMPTOM_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("chest pain or pressure", re.compile(r"\b(chest pain|chest tightness|chest pressure)\b", re.I)),
    ("difficulty breathing", re.compile(r"\b(can'?t breathe|difficulty breathing|shortness of breath|trouble breathing)\b", re.I)),
    ("fainting or collapse", re.compile(r"\b(fainting|fainted|passed out|loss of consciousness|collapsing)\b", re.I)),
    ("neurological warning signs", re.compile(r"\b(stroke|slurred speech|face drooping|weakness on one side|numbness on one side)\b", re.I)),
    ("severe crisis or self-harm", re.compile(r"\b(suicidal|kill myself|self-harm|severe bleeding)\b", re.I)),
]


def normalize_language(language: str | None) -> str:
    if not language:
        return "english"
    cleaned = language.strip().lower()
    aliases = {
        "en": "english",
        "pcm": "pidgin",
        "nigerian pidgin": "pidgin",
        "yo": "yoruba",
        "yorùbá": "yoruba",
        "ha": "hausa",
        "ig": "igbo",
        "fr": "french",
        "français": "french",
    }
    return aliases.get(cleaned, cleaned or "english")


def get_localized_disclaimer(language: str | None) -> str:
    lang = normalize_language(language)
    return LOCALIZED_DISCLAIMERS.get(lang, MEDICAL_DISCLAIMER)


def detect_urgent_symptoms(text: str) -> list[str]:
    """Deterministic guardrail scanning user input for urgent medical or safety red flags."""
    matched: list[str] = []
    for label, pattern in _URGENT_SYMPTOM_PATTERNS:
        if pattern.search(text):
            matched.append(label)
    return matched


def enforce_health_safety_text(text: str) -> str:
    """Sanitizes LLM-generated text against diagnostic or prescriptive wording."""
    cleaned = text.strip()
    for pattern in _DISALLOWED_OUTPUT_PATTERNS:
        cleaned = pattern.sub("[redacted non-diagnostic statement]", cleaned)
    return cleaned


def scrub_log_identifier(value: str | None) -> str:
    """Redacts arbitrary identifiers before diagnostic logging."""
    if not value:
        return "none"
    if len(value) <= 8:
        return "***"
    return f"{value[:4]}...{value[-4:]}"


async def require_user_context(
    x_focus_user_id: str | None = Header(default="local-default-user", alias="X-Focus-User-Id"),
    x_focus_client_token: str | None = Header(default=None, alias="X-Focus-Client-Token"),
) -> str:
    """Validates optional client token (when configured) and returns an isolated user identifier."""
    expected_token = get_settings().client_auth_token
    if expected_token and x_focus_client_token != expected_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing backend authorization token.",
        )

    user_id = (x_focus_user_id or "local-default-user").strip()
    if not user_id or len(user_id) > 128 or not re.match(r"^[a-zA-Z0-9._-]+$", user_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid X-Focus-User-Id header format.",
        )
    return user_id
