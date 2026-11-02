"""Case for docs/learning/08 and docs/learning/10: host user sync and local MKSaas SSO handoff."""

from datetime import datetime, timezone

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_session
from app.config import settings
from app.models import ExternalUserMapping, UserSyncJob


router = APIRouter(prefix="/api/mall", tags=["mksaas-integration"])


@router.post("/launch")
async def launch_demo_mall(
    request: Request,
    x_demo_user: str = Header(default="alice", alias="X-Demo-User"),
    session: AsyncSession = Depends(get_session),
):
    client: httpx.AsyncClient = request.app.state.http
    base_url = settings.mksaas_mock_base_url.rstrip("/")
    sync_job = UserSyncJob(host_user_id=x_demo_user, status="running", attempt=1)
    session.add(sync_job)
    await session.commit()
    try:
        user_response = await client.post(
            base_url + "/mock/users",
            json={"host_user_id": x_demo_user, "display_name": x_demo_user.title()},
        )
        user_response.raise_for_status()
        provider_user_id = user_response.json()["provider_user_id"]
        ticket_response = await client.post(
            base_url + "/mock/sso-tickets",
            json={"host_user_id": x_demo_user},
        )
        ticket_response.raise_for_status()
        launch = ticket_response.json()
    except (httpx.HTTPError, KeyError) as exc:
        sync_job.status = "failed"
        sync_job.last_error = type(exc).__name__
        await session.commit()
        raise HTTPException(status_code=502, detail="MKSaas mock is unavailable") from exc

    mapping = await session.get(ExternalUserMapping, x_demo_user)
    if mapping is None:
        session.add(
            ExternalUserMapping(
                host_user_id=x_demo_user,
                provider_user_id=provider_user_id,
            )
        )
    else:
        mapping.provider_user_id = provider_user_id
        mapping.synced_at = datetime.now(timezone.utc)
    sync_job.status = "succeeded"
    sync_job.last_error = None
    await session.commit()

    iframe_url = (
        settings.mksaas_mock_public_url.rstrip("/")
        + "/storefront?sso_ticket="
        + launch["ticket"]
    )
    return {"iframe_url": iframe_url, "sso": "local mock only"}
