from pydantic import BaseModel, Field
from app.schemas.measurements import MeasurementSummary


class SessionCreateRequest(BaseModel):
    session_summary: MeasurementSummary


class SessionRecord(BaseModel):
    session_id: str
    started_at: str
    ended_at: str
    duration_seconds: int
    source: str
    has_valid_measurements: bool
    summary: MeasurementSummary
    created_at: str


class UserSettingsSchema(BaseModel):
    history_enabled: bool = False
    ai_sharing_consented: bool = False
    auto_explain_enabled: bool = False
    preferred_language: str = Field(default="english", max_length=40)
    reminder_enabled: bool = True
    reminder_time: str = Field(default="13:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
