"""Request/response schemas used in the docs/learning/01 and docs/learning/02 cases."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class MessageCreate(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=120)
    client_message_id: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=4000)


class MessageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    conversation_id: str
    sender_id: str
    client_message_id: str
    body: str
    created_at: datetime


class ConversationCreate(BaseModel):
    type: Literal["DIRECT", "GROUP"] = "DIRECT"
    title: str | None = Field(default=None, max_length=120)
    member_ids: list[str] = Field(min_length=1, max_length=50)
