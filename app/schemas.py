"""Request schemas for Rampart's JSON API."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ApiModel(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)


class TransferCreate(ApiModel):
    account_id: str = Field(min_length=1, max_length=80)
    recipient_name: str = Field(min_length=1, max_length=120)
    recipient_ref: str = Field(min_length=3, max_length=160)
    amount_cents: int = Field(gt=0, le=5_000_000)
    device_id: str = Field(min_length=1, max_length=100)
    note: str = Field(default="", max_length=280)

    @field_validator("recipient_name", "recipient_ref", "device_id")
    @classmethod
    def reject_control_characters(cls, value: str) -> str:
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("Control characters are not allowed.")
        return value


class NoteCreate(ApiModel):
    author: str = Field(default="Analyst", max_length=80)
    body: str = Field(min_length=1, max_length=1000)


class ResolveRequest(ApiModel):
    action: Literal["approve", "decline", "fraud"]
    reviewer: str = Field(default="Analyst", max_length=80)
    note: str = Field(default="", max_length=1000)


class ReleaseHoldRequest(ApiModel):
    actor: str = Field(default="Analyst", max_length=80)
    note: str = Field(min_length=4, max_length=500)
