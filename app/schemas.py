"""Request schemas for Rampart's JSON API."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _reject_control_chars(value: str, *, allow_whitespace: bool = False) -> str:
    allowed = ("\n", "\r", "\t") if allow_whitespace else ()
    if any((ord(char) < 32 and char not in allowed) or ord(char) == 127 for char in value):
        raise ValueError("Control characters are not allowed.")
    return value


class ApiModel(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)


class TransferCreate(ApiModel):
    account_id: str = Field(min_length=1, max_length=80)
    recipient_name: str = Field(min_length=1, max_length=120)
    recipient_ref: str = Field(min_length=3, max_length=160)
    amount_cents: int = Field(gt=0, le=5_000_000)
    device_id: str = Field(min_length=1, max_length=100)
    note: str = Field(default="", max_length=280)

    @field_validator("account_id", "recipient_name", "recipient_ref", "device_id")
    @classmethod
    def reject_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value)

    @field_validator("note")
    @classmethod
    def reject_note_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value, allow_whitespace=True)


class NoteCreate(ApiModel):
    author: str = Field(default="Analyst", max_length=80)
    body: str = Field(min_length=1, max_length=1000)

    @field_validator("author")
    @classmethod
    def reject_author_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value)

    @field_validator("body")
    @classmethod
    def reject_body_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value, allow_whitespace=True)


class ResolveRequest(ApiModel):
    action: Literal["approve", "decline", "fraud"]
    reviewer: str = Field(default="Analyst", max_length=80)
    note: str = Field(default="", max_length=1000)

    @field_validator("reviewer")
    @classmethod
    def reject_reviewer_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value)

    @field_validator("note")
    @classmethod
    def reject_note_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value, allow_whitespace=True)


class ReleaseHoldRequest(ApiModel):
    actor: str = Field(default="Analyst", max_length=80)
    note: str = Field(min_length=4, max_length=500)

    @field_validator("actor")
    @classmethod
    def reject_actor_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value)

    @field_validator("note")
    @classmethod
    def reject_note_control_characters(cls, value: str) -> str:
        return _reject_control_chars(value, allow_whitespace=True)
