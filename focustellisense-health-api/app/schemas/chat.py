from typing import Literal
from pydantic import BaseModel, Field
from app.schemas.health import HealthReference
from app.schemas.measurements import MeasurementItem, MeasurementSummary


class ChatMessage(BaseModel):
    message_id: str
    conversation_id: str
    role: Literal["user", "assistant"]
    content: str
    created_at: str
    urgent_warning: str | None = None
    references: list[HealthReference] = Field(default_factory=list)
    used_measurements: list[MeasurementItem] = Field(default_factory=list)


class CreateConversationRequest(BaseModel):
    title: str = Field(default="Health AI Conversation", min_length=1, max_length=120)
    session_id: str | None = Field(default=None, max_length=128)


class ConversationSummary(BaseModel):
    conversation_id: str
    user_id: str
    title: str
    session_id: str | None = None
    created_at: str
    updated_at: str
    message_count: int = 0


class ConversationDetail(ConversationSummary):
    messages: list[ChatMessage] = Field(default_factory=list)


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=2, max_length=1500)
    conversation_id: str | None = Field(default=None, max_length=128)
    ai_sharing_consented: bool = False
    preferred_language: str = Field(default="english", max_length=40)
    session_summary: MeasurementSummary | None = None


class ChatResponse(BaseModel):
    conversation_id: str
    user_message: ChatMessage
    assistant_message: ChatMessage
    urgent_warning: str | None = None
    used_measurements: list[MeasurementItem] = Field(default_factory=list)
    limitations: str
    questions_for_doctor: list[str]
    references: list[HealthReference]
    disclaimer: str
    preferred_language: str
    model_used: str
