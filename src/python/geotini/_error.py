"""The error every geotini decoder raises for a string it refuses.

It has its own module so that the pure implementation and a compiled one
(geotini._native, later) raise the same class, and ``except GeotiniError``
works whichever one decoded.
"""

# The stable codes of SPEC.md section 14, the same names in every language.
CODES = (
    'TRUNCATED',
    'BAD_CHARACTER',
    'UNSUPPORTED_VERSION',
    'BAD_HEADER',
    'NON_CANONICAL',
    'CHECKSUM',
    'COUNT_TOO_LARGE',
    'OUT_OF_RANGE',
    'EMPTY_CLOSED_PATH',
    'TOO_DEEP',
    'TRAILING_DATA',
    'WRONG_TYPE',
    'LIMIT_EXCEEDED',
)


class GeotiniError(ValueError):
    """A geotini string was refused. ``code`` is one of the codes in SPEC.md section 14."""

    def __init__(self, code, message=None):
        ValueError.__init__(self, message or 'Invalid geotini string: ' + code)
        self.code = code

    def __reduce__(self):
        return (type(self), (self.code, self.args[0] if self.args else None))
