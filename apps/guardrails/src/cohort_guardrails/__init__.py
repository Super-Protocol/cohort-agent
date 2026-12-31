"""The `guardrails` container of a Cohort Agent node (ADR-010 §8).

NeMo Guardrails runs here and nowhere else. It is the one Python process in this
application and it holds no keys, reaches no network and reads no records: it
runs the input and the output rails of the configuration the privacy officer
signed, and it reaches a model only through the node's loopback relay, which is
what actually talks to the Confidential Router over the pinned channel.
"""

__all__ = ["CohortNodeRelay", "PROVIDER_NAME"]

from .relay import PROVIDER_NAME, CohortNodeRelay
