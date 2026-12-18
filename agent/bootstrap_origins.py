"""Optional HTTPS origins for a private build of one controller.

The public source has no preset endpoints. Set this tuple before packaging
to enable automatic selection and failover. Never load origins from the
enrollment token, a URL, command arguments or an environment variable.
"""

TRUSTED_ORIGINS = ()
