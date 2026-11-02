"""Logging setup.

Log business IDs, stages and durations only; never passwords, session tokens,
SSO tickets or full message bodies.
"""

import logging


def configure_logging(level: str) -> None:
    logging.basicConfig(
        level=level,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
