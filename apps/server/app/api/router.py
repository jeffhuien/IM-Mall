"""Aggregate module routers under the /api prefix.

Each domain module exposes its own APIRouter in app/modules/<name>/router.py
and is included here once it has endpoints.
"""

from fastapi import APIRouter

from app.modules.operations.router import router as operations_router

api_router = APIRouter(prefix="/api")
api_router.include_router(operations_router)
