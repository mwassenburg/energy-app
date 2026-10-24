"""Melding naar hetzelfde ntfy-kanaal als de bronbewaking (app/api/cron/refresh.ts).

Topic staat in ALERT_NTFY_TOPIC; zonder topic wordt alleen gelogd. Faalt nooit: een melding die
niet aankomt mag de run niet extra laten struikelen.
"""
from __future__ import annotations

import logging
import os
import urllib.parse
import urllib.request

log = logging.getLogger(__name__)


def alert(title: str, message: str, priority: str = "high", tags: str = "warning") -> bool:
    log.warning("[melding] %s: %s", title, message)
    topic = os.environ.get("ALERT_NTFY_TOPIC")
    if not topic:
        return False
    url = f"https://ntfy.sh/{urllib.parse.quote(topic)}"
    req = urllib.request.Request(
        url,
        data=message.encode("utf-8"),
        headers={"Title": title, "Priority": priority, "Tags": tags},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:  # noqa: S310
            return 200 <= r.status < 300
    except Exception as e:  # noqa: BLE001
        log.warning("[melding] ntfy mislukt: %s", e)
        return False
