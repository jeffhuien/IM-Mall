from datetime import datetime, timedelta, timezone
from html import escape
from secrets import token_urlsafe

from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

app = FastAPI(title="Local MKSaas SSO Mock (not the real provider)")

users: dict[str, dict[str, str]] = {}
tickets: dict[str, tuple[str, datetime]] = {}


class UserSync(BaseModel):
    host_user_id: str = Field(min_length=1, max_length=120)
    display_name: str = Field(min_length=1, max_length=120)


class TicketRequest(BaseModel):
    host_user_id: str


@app.post("/mock/users")
async def sync_user(payload: UserSync):
    provider_user_id = "mock-user-" + payload.host_user_id
    users[payload.host_user_id] = {
        "provider_user_id": provider_user_id,
        "display_name": payload.display_name,
    }
    return {"provider_user_id": provider_user_id}


@app.post("/mock/sso-tickets")
async def issue_ticket(payload: TicketRequest):
    if payload.host_user_id not in users:
        raise HTTPException(status_code=404, detail="sync the user before issuing a ticket")
    ticket = token_urlsafe(24)
    tickets[ticket] = (
        payload.host_user_id,
        datetime.now(timezone.utc) + timedelta(seconds=60),
    )
    return {
        "ticket": ticket,
        "expires_in_seconds": 60,
    }


@app.get("/storefront", response_class=HTMLResponse)
async def storefront(sso_ticket: str):
    ticket_record = tickets.pop(sso_ticket, None)
    if ticket_record is None:
        raise HTTPException(status_code=401, detail="ticket is invalid or already used")
    host_user_id, expires_at = ticket_record
    if expires_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=401, detail="ticket expired")
    display_name = escape(users[host_user_id]["display_name"])
    return HTMLResponse(
        "<!doctype html><html><body><h1>Local MKSaas mock storefront</h1>"
        "<p>Signed in as " + display_name + "</p>"
        "<p>This page and its one-time ticket protocol are for learning only.</p>"
        "</body></html>",
        headers={"Cache-Control": "no-store"},
    )
